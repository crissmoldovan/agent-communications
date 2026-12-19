/**
 * Accounts named by who they are (design 2026-11-10-account-names §4, A1 to A4). Every account keeps its name for agents
 * (`cue/gmail`, a Linear connection's id, an AI account's id), and may have a **shown name** the person gave it, for
 * their own screens only. `config.json` keeps them beside the workspaces, Mac-wide, as `accountNames: { "<kind>:<id>":
 * { label, identity? } }`, a key the schemas do not name, so every release sharing the file keeps it through its writes,
 * as it keeps `tenants`.
 *
 * `identity` is who the account was when the person named it (A3): its email, its Slack workspace and name, its sending
 * domains. A shown name applies only while the account still is that identity, which the app checks against what the
 * channel reports now; an account with no identity, an API key, keeps its name by id alone.
 *
 * Read only through here. Nothing here throws on what the file holds: an entry that cannot be read reads as no name,
 * as the person never gave one. Only `withAccountName`, a write, refuses: it does not put its own value over one this
 * release cannot read, which may be a later release's.
 */
import { isDangerous } from './chars.ts';
import type { Config } from './config.ts';
import { CommsError } from './errors.ts';

/** The kinds of account a shown name is for: each channel's, a Linear connection, and an AI account. */
export const ACCOUNT_NAME_KINDS = ['gmail', 'slack', 'resend', 'whatsapp', 'linear', 'ai'] as const;
export type AccountNameKind = (typeof ACCOUNT_NAME_KINDS)[number];

/** How long a shown name may be, in characters, after trimming. */
export const ACCOUNT_LABEL_MAX = 60;
/** How long the identity a name was given for may be: an email is at most 254; a Slack one names two things. */
const IDENTITY_MAX = 256;
/**
 * The name for agents an entry is kept by: an account's name (`cue/gmail`, or a plain one in an older file), a Linear
 * connection's id, an AI account's id. Never a space, a colon or anything a terminal or a prompt acts on.
 */
const ACCOUNT_ID = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/u;

/** One shown name, as both the command and the app read it. `identity` is absent for an account with none. */
export interface AccountNameV1 {
  kind: AccountNameKind;
  id: string;
  label: string;
  identity?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Whether text holds a control character (a tab and a line break among them) or a bidirectional or invisible one. */
function hasUnsafeCharacter(text: string): boolean {
  return [...text].some((char) => {
    const codePoint = char.codePointAt(0) ?? 0;
    return codePoint === 0x09 || codePoint === 0x0a || isDangerous(codePoint);
  });
}

/** Why `kind` names no kind of account, or null when it does. */
export function accountNameKindProblem(kind: string): string | null {
  return (ACCOUNT_NAME_KINDS as readonly string[]).includes(kind)
    ? null
    : `"${kind.slice(0, 32)}" is not a kind of account: use ${ACCOUNT_NAME_KINDS.slice(0, -1).join(', ')} or ${ACCOUNT_NAME_KINDS.at(-1)}`;
}

/** Why `id` cannot be an account's name for agents, or null when it can. */
export function accountNameIdProblem(id: string): string | null {
  return ACCOUNT_ID.test(id)
    ? null
    : 'an account is named by its name for agents — cue/gmail, a Linear connection’s id or an AI account’s id — with no spaces';
}

/** Why `raw` cannot be a shown name, or null when it can: 1 to 60 characters after trimming, each one safe to show. */
export function accountLabelProblem(raw: string): string | null {
  const label = raw.trim();
  if (label === '') return 'a name needs some words in it';
  if ([...label].length > ACCOUNT_LABEL_MAX) return `a name is at most ${ACCOUNT_LABEL_MAX} characters`;
  if (hasUnsafeCharacter(label)) return 'a name can’t hold control, line-break or bidirectional formatting characters';
  return null;
}

/** Why `raw` cannot be the identity a name was given for, or null when it can. */
export function accountIdentityProblem(raw: string): string | null {
  const identity = raw.trim();
  if (identity === '') return 'an identity needs some words in it: leave --identity out for an account with none';
  if ([...identity].length > IDENTITY_MAX) return `an identity is at most ${IDENTITY_MAX} characters`;
  if (hasUnsafeCharacter(identity)) {
    return 'an identity can’t hold control, line-break or bidirectional formatting characters';
  }
  return null;
}

/** The key one account's entry is kept under. */
export function accountNameKey(kind: AccountNameKind, id: string): string {
  return `${kind}:${id}`;
}

/** One entry as what it says, or null when any part of it cannot be read. */
function entryOf(key: string, value: unknown): AccountNameV1 | null {
  const at = key.indexOf(':');
  if (at === -1 || !isRecord(value)) return null;
  const kind = key.slice(0, at);
  const id = key.slice(at + 1);
  if (accountNameKindProblem(kind) !== null || accountNameIdProblem(id) !== null) return null;
  const { label, identity } = value;
  if (typeof label !== 'string' || accountLabelProblem(label) !== null) return null;
  if (identity !== undefined && (typeof identity !== 'string' || accountIdentityProblem(identity) !== null))
    return null;
  return {
    kind: kind as AccountNameKind,
    id,
    label: label.trim(),
    ...(identity === undefined ? {} : { identity: identity.trim() }),
  };
}

/** Every shown name the file holds that can be read, by kind and then by id. An unreadable `accountNames` holds none. */
export function readAccountNames(config: Config): AccountNameV1[] {
  const stored = config.accountNames;
  if (!isRecord(stored)) return [];
  const kindOrder = (kind: AccountNameKind) => ACCOUNT_NAME_KINDS.indexOf(kind);
  return Object.entries(stored)
    .flatMap(([key, value]) => entryOf(key, value) ?? [])
    .sort((a, b) => kindOrder(a.kind) - kindOrder(b.kind) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** The shown name of one account, when the file holds one that can be read. */
export function accountNameOf(config: Config, kind: AccountNameKind, id: string): AccountNameV1 | undefined {
  return readAccountNames(config).find((entry) => entry.kind === kind && entry.id === id);
}

function unreadable(path: string): CommsError {
  return new CommsError('CONFIG', `${path} in config.json cannot be read, so nothing is written over it`, {
    hint: 'Correct it, or remove it. If a later release wrote it, update agent-communications.',
  });
}

/**
 * `config` with this account's shown name set, or taken out with null, and everything else the file holds as it was. The
 * caller has checked the kind, the id, the label and the identity. A name given with no identity holds none, whatever
 * the entry it replaces held: it was given for the account by id. A write, so it refuses rather than reading what it
 * cannot read as nothing and overwriting it.
 */
export function withAccountName<C extends Config>(
  config: C,
  kind: AccountNameKind,
  id: string,
  name: { label: string; identity?: string | undefined } | null,
): C {
  const stored = config.accountNames ?? {};
  if (!isRecord(stored)) throw unreadable('accountNames');
  const key = accountNameKey(kind, id);
  const existing = Object.hasOwn(stored, key) ? stored[key] : undefined;
  if (name === null) {
    if (existing === undefined) return config;
    const { [key]: _removed, ...rest } = stored;
    return { ...config, accountNames: rest };
  }
  if (existing !== undefined && !isRecord(existing)) throw unreadable(`accountNames["${key}"]`);
  const { label: _label, identity: _identity, ...kept } = existing ?? {};
  const entry = {
    ...kept,
    label: name.label.trim(),
    ...(name.identity === undefined ? {} : { identity: name.identity.trim() }),
  };
  return { ...config, accountNames: { ...stored, [key]: entry } };
}
