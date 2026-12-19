import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import * as nodeModule from 'node:module';
import net from 'node:net';
import tls from 'node:tls';

// `registerHooks` arrived in Node 22.15. A named import of it fails to link on an older Node before anything here runs,
// so the old-Node legs (22.12.0), whose children refuse below the service's floor, read it as an optional property.
const { syncBuiltinESMExports } = nodeModule;
const registerHooks = typeof nodeModule.registerHooks === 'function' ? nodeModule.registerHooks : null;

const MARKER = Symbol.for('agentcomms.events.loopback-seal.preloaded.v1');
const attempts = [];
const ownPreload = process.execArgv.some((argument) => argument.includes('loopback-seal-preload.mjs'));

function isLiteralLoopback(host) {
  const value = String(host)
    .replace(/^\[|\]$/g, '')
    .toLowerCase();
  return value === '127.0.0.1' || value === '::1';
}

function refused(what, target) {
  attempts.push({ what, target: String(target) });
  throw new Error(`loopback seal refused ${what} to ${target}`);
}

function socketDestination(args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const second = Array.isArray(args[0]) ? args[0][1] : args[1];
  if (first !== null && typeof first === 'object') {
    if (typeof first.path === 'string') return { path: first.path };
    if (first.socket !== undefined) return { path: 'already-vetted socket' };
    return { host: first.host ?? first.hostname ?? 'localhost' };
  }
  if (typeof first === 'number' || /^\d+$/.test(String(first)))
    return { host: typeof second === 'string' ? second : 'localhost' };
  return { path: String(first) };
}

function assertSocket(args, what) {
  const destination = socketDestination(args);
  if (destination.path === undefined && !isLiteralLoopback(destination.host)) refused(what, destination.host);
}

function requestDestination(args) {
  const first = args[0];
  const second = args[1];
  if (first instanceof URL) return { host: first.hostname };
  if (typeof first === 'string' && /^https?:\/\//i.test(first)) return { host: new URL(first).hostname };
  const options =
    first !== null && typeof first === 'object' ? first : second !== null && typeof second === 'object' ? second : {};
  if (typeof options.socketPath === 'string') return { path: options.socketPath };
  return { host: options.hostname ?? options.host ?? 'localhost' };
}

function assertRequest(args, what) {
  const destination = requestDestination(args);
  if (destination.path === undefined && !isLiteralLoopback(destination.host)) refused(what, destination.host);
}

function patchLookup(target, promiseTarget = false) {
  const lookup = target.lookup;
  if (typeof lookup !== 'function') return;
  target.lookup = promiseTarget
    ? async function sealedPromiseLookup(hostname, ...rest) {
        if (!isLiteralLoopback(hostname)) refused('DNS lookup', hostname);
        return lookup.call(this, hostname, ...rest);
      }
    : function sealedLookup(hostname, ...rest) {
        if (!isLiteralLoopback(hostname)) refused('DNS lookup', hostname);
        return lookup.call(this, hostname, ...rest);
      };
}

function patchLookupService(target, promiseTarget = false) {
  const lookupService = target.lookupService;
  if (typeof lookupService !== 'function') return;
  target.lookupService = promiseTarget
    ? async function sealedPromiseLookupService(hostname, ...rest) {
        if (!isLiteralLoopback(hostname)) refused('DNS lookup service', hostname);
        return lookupService.call(this, hostname, ...rest);
      }
    : function sealedLookupService(hostname, ...rest) {
        if (!isLiteralLoopback(hostname)) refused('DNS lookup service', hostname);
        return lookupService.call(this, hostname, ...rest);
      };
}

function patchResolverMethods(target, promiseTarget = false) {
  for (const name of Object.getOwnPropertyNames(target)) {
    if (name !== 'reverse' && name !== 'resolve' && !name.startsWith('resolve')) continue;
    const original = target[name];
    if (typeof original !== 'function') continue;
    Object.defineProperty(target, name, {
      configurable: true,
      writable: true,
      value: promiseTarget
        ? async function sealedPromiseResolver(hostname, ...rest) {
            refused('DNS resolution', hostname);
            return original.call(this, hostname, ...rest);
          }
        : function sealedResolver(hostname, ...rest) {
            refused('DNS resolution', hostname);
            return original.call(this, hostname, ...rest);
          },
    });
  }
}

function patchRequest(module, label) {
  for (const name of ['request', 'get']) {
    const original = module[name];
    module[name] = function sealedRequest(...args) {
      assertRequest(args, `${label}.${name}`);
      return original.apply(this, args);
    };
  }
}

function install() {
  if (globalThis[MARKER] === true) return;
  Object.defineProperty(globalThis, MARKER, { value: true });
  patchLookup(dns);
  patchLookup(dns.promises, true);
  patchLookupService(dns);
  patchLookupService(dns.promises, true);
  patchResolverMethods(dns);
  patchResolverMethods(dns.promises, true);
  patchResolverMethods(dns.Resolver.prototype);
  patchResolverMethods(dns.promises.Resolver.prototype, true);
  const socketConnect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function sealedSocketConnect(...args) {
    assertSocket(args, 'socket connection');
    return socketConnect.apply(this, args);
  };
  for (const name of ['connect', 'createConnection']) {
    const original = net[name];
    net[name] = function sealedNetConnect(...args) {
      assertSocket(args, 'socket connection');
      return original.apply(this, args);
    };
  }
  const tlsConnect = tls.connect;
  tls.connect = function sealedTlsConnect(...args) {
    assertSocket(args, 'TLS connection');
    return tlsConnect.apply(this, args);
  };
  patchRequest(http, 'http');
  patchRequest(https, 'https');
  syncBuiltinESMExports();
}

/*
 * The real-home guard (the second look at 0.33.0): a test that started the event service without a temporary home
 * read the person's claude-stream relay token into memory. Under this preload, core's `homeForDiscovery` refuses the
 * account's own home wherever user state is looked for, and counts each refusal; a process that caught one and went
 * on still fails here, at exit. HOME itself is left alone, so a test's own temporary home is what it says.
 */
const REAL_HOME_ATTEMPTS = Symbol.for('agentcomms.test.real-home-attempts.v1');

function guardRealHome() {
  process.env.AGENTCOMMS_TEST_NO_REAL_HOME = '1';
  process.on('exit', () => {
    const attempts = globalThis[REAL_HOME_ATTEMPTS];
    if (!Array.isArray(attempts) || attempts.length === 0) return;
    process.stderr.write(
      `real-home guard: this process looked for ${[...new Set(attempts)].join('; ')} in the account's real home folder; give the test a temporary home\n`,
    );
    const [first] = globalThis[Symbol.for('agentcomms.test.real-home-stacks.v1')] ?? [];
    if (typeof first === 'string') process.stderr.write(`real-home guard: the first was\n${first}\n`);
    process.exitCode = 1;
  });
}

/*
 * The keychain guard (2026-11-20): the event service's tests had written 185 master keys, and three other items, into
 * the person's real login Keychain. An event service whose database has chosen no secret store opens the system
 * keychain, its default, and a test that started one without choosing the file store wrote its key there.
 *
 * Everything in this repository reaches the system keychain through `@napi-rs/keyring`: core's `loadKeyringModule`
 * imports it, and every keychain store is made over what that returns. Under this preload the import resolves to a
 * stand-in instead of the native module. Its entries refuse as they are made — before any call could reach the
 * keychain — saying a test must use the file secret store or a stub keyring, and each refusal is counted; a process
 * that caught one and went on still fails here, at exit. A store a test hands in (a stub keyring, a memory store, the
 * file store) never imports the module, so it is untouched. The URL keeps the real module's path, with a query, so a
 * test that traces what a run loaded still sees the keyring as loaded.
 *
 * Production cannot trip it: no package reads a variable, a file or a setting for it, and nothing outside this file
 * changes. The hook is registered only in a process started with this file, or `keychain-guard-preload.mjs`, on its
 * own command line (each reads `process.execArgv`, which no environment variable writes), and both are under
 * `test/helpers`, which no published package carries. Anyone able to put `--import` on a Node command line can already run any code in it.
 */
const KEYCHAIN_ATTEMPTS = Symbol.for('agentcomms.test.keychain-attempts.v1');
const KEYCHAIN_STACKS = Symbol.for('agentcomms.test.keychain-stacks.v1');
/** The query a stand-in's URL ends with: what the load hook answers with the stand-in's source. */
const REFUSED_KEYRING = 'agentcomms-test-refused-keyring';
/** The native keyring, by name — the package, a path inside it, or its per-platform binary package — or by where it is. */
const KEYRING_SPECIFIER = /^@napi-rs\/keyring(?:-[^/]+)?(?:\/|$)/u;
const KEYRING_URL = /\/node_modules\/@napi-rs\/keyring(?:-[^/]+)?\//u;

/** The stand-in: the native module's exports, every one of them refusing. */
const REFUSING_KEYRING = `
const attempts = (globalThis[Symbol.for(${JSON.stringify(KEYCHAIN_ATTEMPTS.description)})] ??= []);
const stacks = (globalThis[Symbol.for(${JSON.stringify(KEYCHAIN_STACKS.description)})] ??= []);
function refuse(what) {
  const error = new Error(
    'keychain guard: under test, ' + what + ' would have reached the system keychain: tests must use the file secret store or a stub keyring',
  );
  attempts.push(what);
  stacks.push(error.stack ?? what);
  throw error;
}
export const refusedByTestPreload = true;
export class AsyncEntry {
  constructor(service) {
    refuse('a keychain entry for ' + JSON.stringify(String(service)));
  }
}
export class Entry {
  constructor(service) {
    refuse('a keychain entry for ' + JSON.stringify(String(service)));
  }
}
export function findCredentials(service) {
  return refuse('the keychain credentials of ' + JSON.stringify(String(service)));
}
export async function findCredentialsAsync(service) {
  return refuse('the keychain credentials of ' + JSON.stringify(String(service)));
}
export default { refusedByTestPreload, AsyncEntry, Entry, findCredentials, findCredentialsAsync };
`;

/** Set once the guard is armed in this process, so that it is never registered twice (`keychain-guard-preload.mjs`). */
const KEYCHAIN_ARMED = Symbol.for('agentcomms.test.keychain-guard.armed.v1');

/**
 * Arms the keychain guard in this process. Called here for a process with this file on its own command line, and by
 * `keychain-guard-preload.mjs` for one with that file on its own: a test run that cannot take the loopback seal (Slack's,
 * whose sign-in listens on `localhost`) keeps the guard alone (2026-11-21).
 */
export function guardKeychain() {
  if (globalThis[KEYCHAIN_ARMED] === true) return;
  Object.defineProperty(globalThis, KEYCHAIN_ARMED, { value: true });
  // Below Node 22.15 nothing can stand in for the keyring module; those runs are the old-Node legs, which reach no
  // keychain.
  if (registerHooks === null) return;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      // Resolved first: a machine without the module keeps the same refusal production gives it.
      const resolved = nextResolve(specifier, context);
      if (!KEYRING_SPECIFIER.test(specifier) && !KEYRING_URL.test(resolved.url)) return resolved;
      return {
        url: `${resolved.url.split('?')[0]}?${REFUSED_KEYRING}`,
        format: 'module',
        shortCircuit: true,
      };
    },
    load(url, context, nextLoad) {
      if (!url.endsWith(`?${REFUSED_KEYRING}`)) return nextLoad(url, context);
      return { format: 'module', source: REFUSING_KEYRING, shortCircuit: true };
    },
  });
  process.on('exit', () => {
    const attempts = globalThis[KEYCHAIN_ATTEMPTS];
    if (!Array.isArray(attempts) || attempts.length === 0) return;
    process.stderr.write(
      `keychain guard: this process asked for ${[...new Set(attempts)].join('; ')} in the system keychain; tests must use the file secret store or a stub keyring\n`,
    );
    const [first] = globalThis[KEYCHAIN_STACKS] ?? [];
    if (typeof first === 'string') process.stderr.write(`keychain guard: the first was\n${first}\n`);
    process.exitCode = 1;
  });
}

if (ownPreload) {
  install();
  guardRealHome();
  guardKeychain();
}

export function assertLoopbackSeal() {
  if (globalThis[MARKER] !== true) throw new Error('loopback seal preload is required before network-capable imports');
}

export function loopbackSealAttempts() {
  return attempts;
}
