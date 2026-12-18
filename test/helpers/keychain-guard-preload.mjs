import { guardKeychain } from './loopback-seal-preload.mjs';

/*
 * The keychain guard alone (2026-11-21), for a package's test run that cannot take the loopback seal: Slack's sign-in
 * listens on `localhost`, which the seal refuses to look up. The guard is the one in `loopback-seal-preload.mjs` —
 * importing that file arms nothing, as it arms only a process with itself on its own command line — and it is armed
 * here the same way: only in a process started with this file on its own command line (`process.execArgv`, which no
 * environment variable writes). Nothing outside `test/helpers` reads it, and no published package carries it.
 */
if (process.execArgv.some((argument) => argument.includes('keychain-guard-preload.mjs'))) guardKeychain();
