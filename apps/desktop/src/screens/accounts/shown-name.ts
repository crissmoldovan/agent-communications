/**
 * Accounts named by who they are (design 2026-11-10-account-names, board `AccountIdentity`): what an account is shown
 * as on the person's screens, for every kind of account, in one place. Its default is who the account is (§3): an
 * email, a Slack workspace and the person's Slack name, a sending domain, which WhatsApp, how a subscription is signed
 * in. A name the person gave it applies only while the account still is the identity it was given for (A3). Its name
 * for agents (`cue/gmail`, a connection's id, an AI account's word) never changes, and is said beside it.
 *
 * Everything here that came from a provider, Slack or Linear is their text: a screen shows it as untrusted text.
 */
import { isPlainValue, refusedInSearchText } from '../../grammar.ts';
import { type AiAccountId, NAMED_ACCOUNT_KINDS, type NamedAccountKind } from '../../ipc.ts';
import type { AiIdentity, LinearConnectionView } from '../../tenants.ts';
import { AI_ACCOUNT_WORDS } from '../tenant/ai-account-words.ts';

/** The most characters a shown name has, as core keeps one (§4). */
export const ACCOUNT_LABEL_MAX = 60;

export const SHOWN_NAME_COPY = {
  gmail: 'Gmail',
  slack: 'Slack',
  resend: 'Resend',
  whatsapp: 'WhatsApp',
  claudeCode: 'Claude Code',
  codex: 'Codex',
  linearWorkspace: (organization: string) => (organization === '' ? 'Linear' : `Linear workspace ${organization}`),
  slackAs: (workspace: string, you: string) => `${workspace} · as ${you}`,
  sendingOnly: 'Resend · sending-only key',
  more: (first: string, others: number) => (others === 0 ? first : `${first} +${others}`),
  whatsappMac: 'WhatsApp for Mac',
  whatsappBusiness: 'WhatsApp Business',
  codexChatgpt: 'Codex · ChatGPT account',
  codexApiKey: 'Codex · API key',
  signedInAs: 'Signed in as',
  organisation: 'Organisation',
  plan: 'Plan',
  signIn: 'Sign-in',
  linearWorkspaceTerm: 'Linear workspace',
  inSlack: (you: string, workspace: string) => `${you}, in the ${workspace} Slack`,
  theSlack: (workspace: string) => `The ${workspace} Slack`,
  sendingDomain: (domains: readonly string[]) =>
    domains.length === 1
      ? `A key for the sending domain ${domains[0]}`
      : `A key for the sending domains ${joinWords(domains)}`,
  sendingOnlyKey: 'A sending-only key, so Resend can’t say its domain.',
  numberUnknown: (app: string) => `${app}. Its own number isn’t known.`,
  claudeSignIn: 'Claude Code’s own, on this Mac',
  codexSignIn: 'Codex’s own, on this Mac',
  chatgptAccount: 'A ChatGPT account. Codex doesn’t say which.',
  apiKeyAccount: 'An API key. Codex doesn’t say whose.',
  otherAccount: 'Codex doesn’t say which account.',
  aKey: (name: string) => `${/^[AEIOU]/u.test(name) ? 'An' : 'A'} ${name} key. A key doesn’t say whose account it is.`,
  resetEmail: 'Use the email as the name again',
  resetDefault: 'Use the default name again',
  giveName: 'Give it a name.',
  tooLong: `A name is at most ${ACCOUNT_LABEL_MAX} characters.`,
  noDash: 'A name can’t start with a dash.',
  noHidden: 'A name can’t hold line breaks or invisible characters.',
} as const;

/** `a`, `a and b`, `a, b and c`. */
function joinWords(words: readonly string[]): string {
  if (words.length <= 1) return words[0] ?? '';
  return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

/** One name the person gave an account, as core's `account names` lists it (§4). */
export interface AccountNameEntry {
  kind: NamedAccountKind;
  /** The account's name for agents. */
  id: string;
  label: string;
  /** Who the account was when it was named; null for one with no identity, which keeps its name by id. */
  identity: string | null;
}

const KINDS: ReadonlySet<string> = new Set(NAMED_ACCOUNT_KINDS);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** `account names --json`, read; an entry this app can't read is passed over, and an answer that is no list is null. */
export function readAccountNames(value: unknown): AccountNameEntry[] | null {
  if (!isRecord(value) || !Array.isArray(value.names)) return null;
  return value.names.flatMap((each): AccountNameEntry[] => {
    if (!isRecord(each)) return [];
    const { kind, id, label, identity } = each;
    if (typeof kind !== 'string' || !KINDS.has(kind) || typeof id !== 'string' || typeof label !== 'string') return [];
    if (label.trim() === '') return [];
    return [{ kind: kind as NamedAccountKind, id, label, identity: typeof identity === 'string' ? identity : null }];
  });
}

/** What the app has read of who an account is, for each kind. A field an older release doesn't send is null. */
export type AccountFacts =
  | { kind: 'gmail'; id: string; email: string }
  | { kind: 'slack'; id: string; workspace: string | null; you: string | null }
  | {
      kind: 'resend';
      id: string;
      domains: readonly string[] | null;
      keyAccess: 'full' | 'sending' | null;
    }
  | { kind: 'whatsapp'; id: string; app: 'mac' | 'business' | null }
  | {
      kind: 'linear';
      id: string;
      /** What the connection was called when it was added: what it shows as when its key's owner isn't known. */
      connectionName: string;
      organization: string;
      viewer: { email: string; name: string } | null;
    }
  | { kind: 'ai'; id: AiAccountId; identity: AiIdentity | null };

/** Who a Linear connection is, as its shown name reads it: whose key it is, in which Linear workspace. */
export function linearFacts(connection: LinearConnectionView): AccountFacts {
  return {
    kind: 'linear',
    id: connection.id,
    connectionName: connection.name,
    organization: connection.organization,
    viewer: connection.viewer,
  };
}

/** Who an account is, and what it is: the parts the shown name is made from. */
interface Identity {
  /** The identity string: the default shown name, and what a name is kept for. Null when it isn't known. */
  identity: string | null;
  /** What it shows as by default when its identity isn't known. */
  fallback: string;
  /** Whether its identity is an email: its reset then says so. */
  email: boolean;
  /** The line under its name while it isn't renamed: what kind of account it is. */
  kindLine: string;
  /** Said after its identity under a renamed name: the Linear workspace. */
  after: string | null;
}

const nonEmpty = (value: string | null | undefined): string | null =>
  value === null || value === undefined || value.trim() === '' ? null : value;

function identityOf(facts: AccountFacts): Identity {
  switch (facts.kind) {
    case 'gmail': {
      const email = nonEmpty(facts.email);
      return {
        identity: email,
        fallback: facts.id,
        email: email !== null,
        kindLine: SHOWN_NAME_COPY.gmail,
        after: null,
      };
    }
    case 'slack': {
      const workspace = nonEmpty(facts.workspace);
      const you = nonEmpty(facts.you);
      return {
        identity: workspace !== null && you !== null ? SHOWN_NAME_COPY.slackAs(workspace, you) : null,
        fallback: workspace ?? facts.id,
        email: false,
        kindLine: SHOWN_NAME_COPY.slack,
        after: null,
      };
    }
    case 'resend': {
      const domains = (facts.domains ?? []).filter((domain) => domain.trim() !== '');
      const identity =
        facts.keyAccess === 'sending'
          ? SHOWN_NAME_COPY.sendingOnly
          : domains.length > 0
            ? SHOWN_NAME_COPY.more(domains[0] as string, domains.length - 1)
            : null;
      return { identity, fallback: facts.id, email: false, kindLine: SHOWN_NAME_COPY.resend, after: null };
    }
    case 'whatsapp':
      return {
        identity:
          facts.app === 'mac'
            ? SHOWN_NAME_COPY.whatsappMac
            : facts.app === 'business'
              ? SHOWN_NAME_COPY.whatsappBusiness
              : null,
        fallback: facts.id,
        email: false,
        kindLine: SHOWN_NAME_COPY.whatsapp,
        after: null,
      };
    case 'linear': {
      const email = nonEmpty(facts.viewer?.email);
      const workspace = SHOWN_NAME_COPY.linearWorkspace(facts.organization);
      return {
        identity: email,
        fallback: nonEmpty(facts.connectionName) ?? facts.id,
        email: email !== null,
        kindLine: workspace,
        after: workspace,
      };
    }
    case 'ai':
      return aiIdentityOf(facts.id, facts.identity);
  }
}

function aiIdentityOf(id: AiAccountId, identity: AiIdentity | null): Identity {
  const words = AI_ACCOUNT_WORDS[id];
  if (id === 'claude') {
    const email = identity !== null && 'email' in identity ? nonEmpty(identity.email) : null;
    return {
      identity: email,
      fallback: words.name,
      email: email !== null,
      kindLine: SHOWN_NAME_COPY.claudeCode,
      after: null,
    };
  }
  if (id === 'codex') {
    const via = identity !== null && 'via' in identity ? identity.via : null;
    return {
      identity:
        via === 'chatgpt' ? SHOWN_NAME_COPY.codexChatgpt : via === 'api-key' ? SHOWN_NAME_COPY.codexApiKey : null,
      fallback: words.name,
      email: false,
      kindLine: SHOWN_NAME_COPY.codex,
      after: null,
    };
  }
  // A key says nobody's account, and a model here is this Mac's: each is named after what it is.
  return { identity: null, fallback: words.name, email: false, kindLine: words.sub, after: null };
}

/** The name the person gave an account that still applies to it (A3): one kept for its identity, or for none. */
export function labelFor(
  entries: readonly AccountNameEntry[],
  kind: NamedAccountKind,
  id: string,
  identity: string | null,
): string | null {
  const entry = entries.find((each) => each.kind === kind && each.id === id);
  if (entry === undefined) return null;
  if (entry.identity === null) return entry.label;
  return identity !== null && entry.identity === identity ? entry.label : null;
}

/** What a screen shows of an account: its name, the line under it, and what renaming it needs. */
export interface ShownName {
  /** The name shown: the person's, or who it is. */
  name: string;
  /** The line under it: what kind of account it is, or, once renamed, who it is. */
  sub: string;
  /** Who it is, as a name is kept for it; null when that isn't known. */
  identity: string | null;
  /** What it shows as with no name of the person's. */
  defaultName: string;
  /** The person's name for it, when one applies. */
  label: string | null;
  renamed: boolean;
  /** Whether its default is an email. */
  email: boolean;
}

/** An account's shown name, from who it is and the names the person gave (§3, A2, A3). */
export function shownName(facts: AccountFacts, entries: readonly AccountNameEntry[]): ShownName {
  const known = identityOf(facts);
  const defaultName = known.identity ?? known.fallback;
  const label = labelFor(entries, facts.kind, facts.id, known.identity);
  const renamed = label !== null;
  return {
    name: label ?? defaultName,
    sub: renamed ? (known.after === null ? defaultName : `${defaultName} · ${known.after}`) : known.kindLine,
    identity: known.identity,
    defaultName,
    label,
    renamed,
    email: known.email,
  };
}

/** What a renamed account's details offer to go back with (A2). */
export function resetWords(shown: Pick<ShownName, 'email'>): string {
  return shown.email ? SHOWN_NAME_COPY.resetEmail : SHOWN_NAME_COPY.resetDefault;
}

/** One line of an account's details: what it is, and what it says. */
export interface DetailLine {
  term: string;
  value: string;
}

/** Who an account is signed in as, and how, for its details: only what the app read, never a guess (A5). */
export function signedInLines(facts: AccountFacts): DetailLine[] {
  const signedInAs = (value: string): DetailLine => ({ term: SHOWN_NAME_COPY.signedInAs, value });
  switch (facts.kind) {
    case 'gmail': {
      const email = nonEmpty(facts.email);
      return email === null ? [] : [signedInAs(email)];
    }
    case 'slack': {
      const workspace = nonEmpty(facts.workspace);
      const you = nonEmpty(facts.you);
      if (workspace === null) return [];
      return [signedInAs(you === null ? SHOWN_NAME_COPY.theSlack(workspace) : SHOWN_NAME_COPY.inSlack(you, workspace))];
    }
    case 'resend': {
      if (facts.keyAccess === 'sending') return [signedInAs(SHOWN_NAME_COPY.sendingOnlyKey)];
      const domains = (facts.domains ?? []).filter((domain) => domain.trim() !== '');
      return domains.length === 0 ? [] : [signedInAs(SHOWN_NAME_COPY.sendingDomain(domains))];
    }
    case 'whatsapp':
      return facts.app === null
        ? []
        : [
            signedInAs(
              SHOWN_NAME_COPY.numberUnknown(
                facts.app === 'mac' ? SHOWN_NAME_COPY.whatsappMac : SHOWN_NAME_COPY.whatsappBusiness,
              ),
            ),
          ];
    case 'linear': {
      const email = nonEmpty(facts.viewer?.email);
      return [
        ...(email === null ? [] : [signedInAs(email)]),
        ...(nonEmpty(facts.organization) === null
          ? []
          : [{ term: SHOWN_NAME_COPY.linearWorkspaceTerm, value: facts.organization }]),
      ];
    }
    case 'ai': {
      const { id, identity } = facts;
      if (id === 'claude') {
        const lines: DetailLine[] = [];
        if (identity !== null && 'email' in identity) {
          lines.push(signedInAs(identity.email));
          const organisation = nonEmpty(identity.organisation);
          if (organisation !== null) lines.push({ term: SHOWN_NAME_COPY.organisation, value: organisation });
          const plan = nonEmpty(identity.plan);
          if (plan !== null) lines.push({ term: SHOWN_NAME_COPY.plan, value: plan });
        }
        lines.push({ term: SHOWN_NAME_COPY.signIn, value: SHOWN_NAME_COPY.claudeSignIn });
        return lines;
      }
      if (id === 'codex') {
        const via = identity !== null && 'via' in identity ? identity.via : null;
        return [
          ...(via === null
            ? []
            : [
                signedInAs(
                  via === 'chatgpt'
                    ? SHOWN_NAME_COPY.chatgptAccount
                    : via === 'api-key'
                      ? SHOWN_NAME_COPY.apiKeyAccount
                      : SHOWN_NAME_COPY.otherAccount,
                ),
              ]),
          { term: SHOWN_NAME_COPY.signIn, value: SHOWN_NAME_COPY.codexSignIn },
        ];
      }
      if (id === 'ollama') return [];
      return [signedInAs(SHOWN_NAME_COPY.aKey(AI_ACCOUNT_WORDS[id].name))];
    }
  }
}

/**
 * Why a name can't be kept, in a sentence, or null when it can: 1 to 60 characters once trimmed, not starting with a
 * dash, and none of the characters core refuses (a line break, a control, an invisible or bidi character).
 */
export function labelProblem(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed === '') return SHOWN_NAME_COPY.giveName;
  const chars = [...trimmed];
  if (chars.length > ACCOUNT_LABEL_MAX) return SHOWN_NAME_COPY.tooLong;
  if (trimmed.startsWith('-')) return SHOWN_NAME_COPY.noDash;
  if (chars.some(refusedInSearchText) || /[\p{Cc}\p{Cf}]/u.test(trimmed)) return SHOWN_NAME_COPY.noHidden;
  return null;
}

/** An identity Rust passes on (plain text, no space at either end), or null: a name is then kept by id alone. */
export function passableIdentity(identity: string | null): string | null {
  return identity !== null && identity.trim() === identity && isPlainValue(identity) ? identity : null;
}

/** "Today at 09:14", "Yesterday at 18:40", or the date and time: when an account was last checked. */
export function checkedWords(at: Date, now: Date = new Date()): string {
  const time = at.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  const day = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((day(now) - day(at)) / 86_400_000);
  if (days === 0) return `Today at ${time}`;
  if (days === 1) return `Yesterday at ${time}`;
  return at.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}
