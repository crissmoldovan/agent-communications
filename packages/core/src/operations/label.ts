import {
  ACT_KINDS,
  type AccountLabelLook,
  type ActKind,
  AGENT_LABEL_WORDS,
  type AgentLabelRule,
  type AgentLabelSettings,
  type AgentLabelWord,
  accountLabelLook,
  accountLabelReadable,
  agentLabelOf,
  classifyAgentLabelChange,
  DEFAULT_AGENT_LABEL_WORD,
  type IdentityQuery,
  isAgentLabelWord,
  isSlackStyle,
  LABEL_PARTS,
  type LabelAccountSettings,
  type LabelPart,
  type LabelShow,
  labelPhrase,
  labelShowOf,
  labelValuesOf,
  MAIL_CONVERSATION_PATTERN as MAIL_CONVERSATION,
  type MessageIdentity,
  newLabelIconProblem,
  readAgentLabelSettings,
  resolveIdentity,
  SLACK_CONVERSATION_PATTERN as SLACK_CONVERSATION,
  type SlackStyle,
  slackAgentAppOf,
  slackStyleOf,
} from '../agent-label.ts';
import type { GatedChange } from '../change-flow.ts';
import type { ChangeRequest, ChangeSurface } from '../changes.ts';
import { channelLabel, isChannel } from '../channel-servers.ts';
import {
  agentLabelRuleText,
  type Config,
  type ConnectedAccount,
  connectedAccounts,
  slackAccountIds,
} from '../config.ts';
import type { Core } from '../core.ts';
import { CommsError } from '../errors.ts';
import { formerNameRefusal } from '../names.ts';

/**
 * Labelling what an agent sends (design 2026-10-15-agent-label, L5 and L6): `agentcomms label` and `comms_label`, one
 * operation each way — `labelReport` shows, `labelChange` changes.
 *
 * Showing asks nobody: the word, the name, every rule, and for each account and each kind of message who it will appear
 * to come from. A change goes through the one change flow (`gatedChange`): one that could leave a message unlabelled,
 * or that changes how the label looks — a `me` rule added, an `agent` rule removed, a new word, name or Slack icon — is
 * a loosening `classifyChange` lists, shown to the person with the phrase recipients will see, or the identity each
 * affected kind will now have, and applied only with their approval; a tightening applies at once.
 *
 * A Slack workspace's style (the owner's decision, 2026-10-17) is one more change of the same kind: `labelled` trades
 * Slack's own APP tag for words in the message, so it waits; `app`, the default, applies at once. Like an icon, it is
 * recorded by the account's id, so it follows a rename and never reaches another account.
 *
 * The label's icon and the name once (L7, L8; the owner's decision, 2026-11-16) are two more: `labelIcon`, one emoji
 * that leads the label on every channel, and `repeatName`, per Slack workspace, whether what an agent posts there as
 * the person carries the name — Slack shows it beside the post already. A change that only adds to the label — an icon
 * where there was none, the name repeated again — applies at once; one taken away or changed waits, as a word does.
 *
 * Which parts of the label show (L9, 2026-11-17) — the name, the word, the icon — by default, and for one account: `show`.
 * The word or the icon switched off waits, since it takes a mark away, and an account left with neither goes out as the
 * person; turning one on, and the name either way, applies at once. `repeatName` is the name's switch for one Slack
 * workspace, written where `show` writes it.
 *
 * The settings are read as every channel reads them (`agentLabelOf`), so a value this release cannot read counts as the
 * stricter one; a change writes only the field it is about, and keeps every other key of `agentLabel` as it was.
 */

/**
 * The conversation grammar a rule's `--conversation` is checked against here — a Slack channel, DM or person, or an
 * address or `@domain` — by the names the desktop app's grammar test reads them by. The patterns themselves are
 * `agent-label.ts`'s: these are those, not copies.
 */
export { MAIL_CONVERSATION, SLACK_CONVERSATION };

/** Who an agent's message appears to come from, as a person reads it. */
const AS_AGENT = 'as your agent';
const AS_YOU = 'as you, with no label';

/**
 * The channels whose sends are labelled, the kinds of act each has, and what a rule's conversation is there. A channel
 * not listed labels nothing through these tools — WhatsApp only drafts a link the person sends (§2) — so a rule for one
 * of its accounts is refused rather than kept to do nothing.
 */
const LABELLED: Readonly<Record<string, { kinds: readonly ActKind[]; conversation: 'slack' | 'mail' }>> = Object.freeze(
  {
    slack: { kinds: ['post', 'reply', 'reaction', 'edit', 'file'], conversation: 'slack' },
    gmail: { kinds: ['send', 'reply'], conversation: 'mail' },
    resend: { kinds: ['send', 'reply'], conversation: 'mail' },
  },
);

/**
 * The longest a phrase made with the name setting may be: a Slack `username`'s 80 characters, the shortest limit of
 * any channel (L2), so the setting works wherever a channel falls back to it. A channel's own name is held to its own
 * limit when it prepares.
 */
const NAME_SETTING_LIMIT = 80;

export interface LabelKindView {
  kind: ActKind;
  identity: MessageIdentity;
  /**
   * `rule` when a rule decided it, `default` when none did, `switches` when the account's label shows neither the word
   * nor an icon (L9), so an agent's message there goes out as the person.
   */
  source: 'rule' | 'default' | 'switches';
  /** The rule that decided it, in words. */
  rule?: string;
  /** What recipients see: the phrase, or that it is sent as the person. */
  appearsAs: string;
}

export interface LabelAccountView {
  account: string;
  platform: string;
  /** "Slack", "Gmail" — or the platform as written, for one this release does not know. */
  channel: string;
  /**
   * The phrase made with the name setting, for where this channel has no name of its own for the person; null when
   * no name is set, and a message there is then refused until one is.
   */
  phrase: string | null;
  /** Who each kind of message appears to come from, account-wide. Empty for a channel that labels nothing. */
  kinds: LabelKindView[];
  /** Rules for one conversation of this account, in words: they decide there, over `kinds`. */
  conversations: string[];
  /** Slack only: the icon of the app's posts — the agent emoji, or the person's Slack photo until one is set. */
  icon?: { emoji: string } | { photo: true };
  /**
   * Slack only: how an agent's messages look there — `app`, the default, as the app with Slack's APP tag where it can
   * post; `labelled`, every one as the person, labelled in its words.
   */
  style?: SlackStyle;
  /**
   * Slack only: whether the workspace's agent app can act from this machine — `send` mode, with its bot user recorded.
   * False, and every agent message there goes out as the person, whatever the style: `note` says why.
   */
  appRoute?: boolean;
  /**
   * Slack only (L8): whether what an agent posts there as the person carries the name in its label. False, and it is
   * the icon and the word only — Slack shows the name beside the post already. The app's own posts keep it either way.
   */
  repeatName?: boolean;
  /** L9, on an account whose channel is labelled: which parts of the label show there — its own switch, else the default's. */
  show?: LabelShow;
  /**
   * L9: the values in force here, shown or not: the name (its own, else the name setting; null where the channel's own
   * name is used), the word, and the icon (null for none).
   */
  values?: { name: string | null; word: AgentLabelWord; icon: string | null };
  /** L9: what this account sets for itself — each part's switch and value; what it leaves out follows the defaults. */
  own?: LabelAccountSettings;
  /**
   * L9 (2026-11-18): whether the account has a label of its own — a record in `agentLabel.accounts`, made by `custom` or
   * by any switch or value of its own, or a Slack workspace's name once or emoji from before L9. False: it follows the
   * defaults whole. Only `reset` takes it away.
   */
  custom?: boolean;
  /** L9: false when its label shows neither the word nor an icon, so every agent message there goes out as you. */
  labelled?: boolean;
  /** L9: the label as this account sends it, made here from the switches and values in force, for a screen's preview. */
  look?: LabelLookView;
  /** Why `kinds` is empty, or what limits it. */
  note?: string;
}

/**
 * L9: one account's label as it goes out — the same words every channel makes, for a screen that shows it rather than
 * making its own. The channel's own name for the person, which only the channel knows, stands in them as `yourName`.
 */
export interface LabelLookView {
  /**
   * A mail's From name, or the words that begin what goes out as the person in Slack: `🤖 <your name in Slack> (agent)`.
   * Null where the label shows neither the word nor an icon, and every agent message there goes out as the person.
   */
  phrase: string | null;
  /**
   * The words that stand for the channel's own name for the person in `phrase` and `app.phrase` — `<your name in Slack>`
   * — where that is the name: the name shows, and the account has none of its own. Absent otherwise.
   */
  yourName?: string;
  /**
   * Slack, where its agent app posts there (its style is `app`, and the app can post from this machine): the app post's
   * name, and its picture — an emoji by its Slack name, or null for the person's own photo.
   */
  app?: { phrase: string; picture: string | null };
}

export interface LabelRuleView {
  rule: AgentLabelRule;
  text: string;
  /** False when it names no account connected now — renamed or removed — so it matches nothing (Review focus 2). */
  matches: boolean;
}

export interface LabelReport {
  word: AgentLabelWord;
  /** The words there are to choose from (L2). */
  words: readonly AgentLabelWord[];
  name: string | null;
  /** The emoji that leads the label on every channel (L7), or null for none. */
  icon: string | null;
  /** L9: which parts of the label show on an account that sets none of its own. */
  show: LabelShow;
  rules: LabelRuleView[];
  accounts: LabelAccountView[];
  /** Stored settings this release could not read, and so ignored: each counts as the stricter value. */
  ignored: string[];
}

/** A rule as a caller gives it: checked and normalised before it is planned. */
export interface LabelRuleInput {
  account: string;
  conversation?: string | undefined;
  kinds?: readonly string[] | undefined;
  as: string;
}

/** One change: `agentcomms label word twin` is `{ word: 'twin' }`, as `comms_label` takes it. */
export type LabelChangeRequest =
  | { word: string }
  | { name: string | null }
  | { addRule: LabelRuleInput }
  | { removeRule: LabelRuleInput }
  | { icon: { account: string; emoji: string | null } }
  | { style: { account: string; style: string } }
  /** L7: one emoji that leads the label, or null for none — `agentcomms label --icon <emoji|none>`. */
  | { labelIcon: string | null }
  /** L8: one Slack workspace's name once — `agentcomms label --repeat-name on|off --account <account>`. */
  | { repeatName: { account: string; on: boolean } }
  /**
   * L9: which parts of the label show — `agentcomms label show <part> on|off|default … [--account <account>]`. With no
   * account, the defaults, where null is on; with one, that account, where null follows the defaults.
   */
  | { show: LabelShowRequest }
  /**
   * L9: one account's own values — `agentcomms label word|name|--icon … --account <account>`: its name, its word, its
   * icon, each null to follow the defaults again.
   */
  | { values: LabelValuesRequest }
  /** L9: one account back to the defaults, every switch and value — `agentcomms label show reset --account <account>`. */
  | { reset: { account: string } }
  /**
   * L9 (2026-11-18): one account given a label of its own, which follows the defaults part by part until it is changed —
   * `agentcomms label custom <account>`. It changes nothing that goes out, so it applies at once; `reset` takes it away.
   */
  | { custom: { account: string } };

/** L9: one account's own values a `values` change sets: each text, or null to follow the defaults again. */
export interface LabelValuesRequest {
  account: string;
  name?: string | null | undefined;
  word?: string | null | undefined;
  icon?: string | null | undefined;
}

/** L9: the parts a `show` change sets, and the account it is for: the defaults when there is none. */
export interface LabelShowRequest {
  account?: string | undefined;
  name?: boolean | null | undefined;
  word?: boolean | null | undefined;
  icon?: boolean | null | undefined;
}

export type LabelChangeKind =
  | 'word'
  | 'name'
  | 'addRule'
  | 'removeRule'
  | 'icon'
  | 'style'
  | 'labelIcon'
  | 'repeatName'
  | 'show'
  | 'values'
  | 'reset'
  | 'custom';

export const LABEL_CHANGE_KINDS: readonly LabelChangeKind[] = Object.freeze([
  'word',
  'name',
  'addRule',
  'removeRule',
  'icon',
  'style',
  'labelIcon',
  'repeatName',
  'show',
  'values',
  'reset',
  'custom',
]);

export interface LabelChangeResult extends LabelReport {
  change: LabelChangeKind;
  /** False when the settings already said this, and nothing was written. */
  changed: boolean;
  /** Why nothing was written, or what else the change did — a rule it replaced. Null when there is nothing to add. */
  note: string | null;
}

/** The label settings as they stand, and who each kind of message on each account will appear to come from. */
export async function labelReport(core: Core): Promise<LabelReport> {
  return reportOf(await core.config.load());
}

/**
 * One change to the label settings, as a change the flow asks for or applies: see the top of this file.
 *
 * What a request says on its own is checked here, before anything is read; what depends on the accounts is checked
 * when the change is planned, on both calls, so a claim for an account that has gone since is refused.
 */
export function labelChange(
  core: Core,
  request: LabelChangeRequest,
  surface: ChangeSurface,
): GatedChange<LabelChangeResult> {
  const asked = checkedRequest(request);
  // What waits, once what applies at once beside it is written: the whole request, but for a mixed `show` (L9).
  let change: CheckedChange = asked;
  let planned: { changes: boolean; note: string | null; target: Target | null } | null = null;
  return {
    plan: async (given) => {
      let config = given;
      let doneAtOnce: string[] = [];
      change = asked;
      const split = asked.kind === 'show' || asked.kind === 'values' ? splitParts(given, asked) : null;
      if (split !== null) {
        /*
         * L9: a `show` or `values` change that only adds with one part — switched on, an icon where there was none, the
         * name switched either way — beside one that waits: what only adds
         * applies at once, as every tightening does, even beside a change that waits — written before the rest is
         * planned, without consent, so the store refuses it if it loosens after all. The preview says it is done. A
         * claim finds it done already, writes nothing, and says the same line, which its approval binds.
         */
        const ahead = planChange(config, split.atOnce);
        if (ahead.changes) {
          config = await writeChange(core, split.atOnce, ahead.target, undefined, surface);
        }
        doneAtOnce = [ahead.summary];
        change = split.waits;
      }
      const outcome = planChange(config, change);
      planned = { changes: outcome.changes, note: outcome.note, target: outcome.target };
      const after = outcome.changes ? outcome.edit(config) : config;
      // The phrase or the identities, only for a change that waits: a tightening has nothing to show, and an effect
      // would make it wait.
      const loosens =
        classifyAgentLabelChange(agentLabelOf(config), agentLabelOf(after), slackAccountIds(config, after)).length > 0;
      return {
        ...(outcome.target?.kind === 'mail' ? { inbox: outcome.target.name } : {}),
        ...(outcome.target?.kind === 'channel' ? { account: outcome.target.name } : {}),
        before: config,
        after,
        summary: doneAtOnce.length > 0 ? `${outcome.summary}; what only adds was applied at once` : outcome.summary,
        effects: loosens ? effectsOf(config, after, change) : [],
        ...(loosens && doneAtOnce.length > 0 ? { doneAtOnce } : {}),
      } satisfies ChangeRequest;
    },
    apply: async (consent) => {
      if (planned === null) throw new CommsError('UNEXPECTED', 'the label was changed before it was planned');
      const { note, target } = planned;
      if (!planned.changes) return { change: change.kind, changed: false, note, ...reportOf(await core.config.load()) };
      const written = await writeChange(core, change, target, consent, surface);
      return { change: change.kind, changed: true, note, ...reportOf(written) };
    },
  };
}

/** A change that sets some of an account's or the defaults' parts: its switches, or its own values (L9). */
type PartsChange = Extract<CheckedChange, { kind: 'show' | 'values' }>;

/**
 * L9: a `show` or `values` request split into what applies at once — a part switched on, the name switched either way,
 * an icon where there was none — and what waits — the word or the icon switched off, a new name or word, an icon taken
 * away or changed. Null unless it holds some of each: then the request is one change, applied at once or waiting whole.
 * Each part is its own field, so each is judged alone.
 */
function splitParts<C extends PartsChange>(config: Config, change: C): { atOnce: C; waits: C } | null {
  const atOnce: Record<string, unknown> = {};
  const waits: Record<string, unknown> = {};
  for (const part of LABEL_PARTS) {
    if (!Object.hasOwn(change.parts, part)) continue;
    const value = (change.parts as Record<string, unknown>)[part];
    const alone = planChange(config, { ...change, parts: { [part]: value } } as C);
    const after = alone.changes ? alone.edit(config) : config;
    if (classifyAgentLabelChange(agentLabelOf(config), agentLabelOf(after), slackAccountIds(config, after)).length > 0)
      waits[part] = value;
    else atOnce[part] = value;
  }
  if (Object.keys(atOnce).length === 0 || Object.keys(waits).length === 0) return null;
  return { atOnce: { ...change, parts: atOnce } as C, waits: { ...change, parts: waits } as C };
}

/**
 * One change written, made again from the configuration read inside the store's lock: whatever else moved meanwhile
 * stays as it is, and a loosening that is no longer the one approved is the store's to refuse. Audited.
 */
async function writeChange(
  core: Core,
  change: CheckedChange,
  target: Target | null,
  consent: Parameters<GatedChange<unknown>['apply']>[0],
  surface: ChangeSurface,
): Promise<Config> {
  const written = await core.config.update(
    (config) => {
      const again = planChange(config, change);
      /*
       * The workspace by its id, as the approval binds it. The values the store compares name a workspace as the
       * person knows it, and the change looks the workspace up by that name: if the name came to mean another
       * account between the claim and this write — the approved one removed, another renamed to its name — the
       * style, icon or rule would land on that other account, and the store would see the same names. Refused.
       */
      if ((again.target?.id ?? null) !== (target?.id ?? null)) {
        const name = target?.name ?? again.target?.name ?? 'that account';
        throw new CommsError(
          'LOOSENING_REFUSED',
          `this is not the change that was approved: ${name} is another account now`,
          {
            hint: 'The configuration changed after the approval was given. Nothing was written. Prepare the change again and ask again.',
            details: { paths: [SETTING_PATHS[change.kind]] },
          },
        );
      }
      return again.edit(config);
    },
    { ...(consent ? { consent } : {}) },
  );
  await core.audit.append({
    inboxId: target?.id ?? '',
    ...(target ? { alias: target.name } : {}),
    operation: AUDIT_OPERATIONS[change.kind],
    outcome: 'ok',
    surface,
    reason: auditReason(change),
  });
  return written;
}

// ── The request ────────────────────────────────────────────────────────────────────────────────────────────────────

type CheckedChange =
  | { kind: 'word'; word: AgentLabelWord }
  | { kind: 'name'; name: string | null }
  | { kind: 'addRule'; rule: AgentLabelRule }
  | { kind: 'removeRule'; rule: AgentLabelRule }
  | { kind: 'icon'; account: string; emoji: string | null }
  | { kind: 'style'; account: string; style: SlackStyle }
  | { kind: 'labelIcon'; icon: string | null }
  | { kind: 'repeatName'; account: string; on: boolean }
  | { kind: 'show'; account: string | undefined; parts: Partial<Record<LabelPart, boolean | null>> }
  | { kind: 'values'; account: string; parts: Partial<Record<LabelPart, string | null>> }
  | { kind: 'reset'; account: string }
  | { kind: 'custom'; account: string };

/** The setting each change writes, as `classifyChange` names it. */
const SETTING_PATHS: Readonly<Record<LabelChangeKind, string>> = {
  word: 'agentLabel.word',
  name: 'agentLabel.name',
  addRule: 'agentLabel.rules',
  removeRule: 'agentLabel.rules',
  icon: 'agentLabel.slackIcons',
  style: 'agentLabel.slackStyles',
  labelIcon: 'agentLabel.icon',
  repeatName: 'agentLabel.accounts',
  show: 'agentLabel.accounts',
  values: 'agentLabel.accounts',
  reset: 'agentLabel.accounts',
  custom: 'agentLabel.accounts',
};

const AUDIT_OPERATIONS: Readonly<Record<LabelChangeKind, string>> = {
  word: 'label.word',
  name: 'label.name',
  addRule: 'label.rule.add',
  removeRule: 'label.rule.remove',
  icon: 'label.icon',
  style: 'label.style',
  labelIcon: 'label.labelIcon',
  repeatName: 'label.repeatName',
  show: 'label.show',
  values: 'label.values',
  reset: 'label.reset',
  custom: 'label.custom',
};

function auditReason(change: CheckedChange): string {
  switch (change.kind) {
    case 'word':
      return change.word;
    case 'name':
      return change.name === null ? 'cleared' : change.name;
    case 'addRule':
    case 'removeRule':
      return agentLabelRuleText(change.rule);
    case 'icon':
      return change.emoji ?? 'cleared';
    case 'style':
      return change.style;
    case 'labelIcon':
      return change.icon ?? 'cleared';
    case 'repeatName':
      return change.on ? 'on' : 'off';
    case 'show':
      return `${change.account ?? 'defaults'}: ${partsWords(change.parts, change.account !== undefined)}`;
    case 'values':
      return `${change.account}: ${valuesWords(change.parts)}`;
    case 'reset':
      return `${change.account}: as the defaults`;
    case 'custom':
      return `${change.account}: a label of its own`;
  }
}

/** An account's own values a change sets, in words: `the word twin, the icon as the defaults`. */
function valuesWords(parts: Partial<Record<LabelPart, string | null>>): string {
  return LABEL_PARTS.filter((part) => Object.hasOwn(parts, part))
    .map((part) => `the ${part} ${parts[part] ?? 'as the defaults'}`)
    .join(', ');
}

/** The parts a `show` change sets, in words: `word off, icon as the defaults`. */
function partsWords(parts: Partial<Record<LabelPart, boolean | null>>, account: boolean): string {
  return LABEL_PARTS.filter((part) => Object.hasOwn(parts, part))
    .map((part) => {
      const value = parts[part];
      return `${part} ${value === null ? (account ? 'as the defaults' : 'on') : value ? 'on' : 'off'}`;
    })
    .join(', ');
}

function checkedRequest(request: LabelChangeRequest): CheckedChange {
  const given = LABEL_CHANGE_KINDS.filter(
    (kind) => typeof request === 'object' && request !== null && Object.hasOwn(request, kind),
  );
  if (given.length !== 1) {
    throw new CommsError(
      'USAGE',
      given.length === 0
        ? 'name the change: a word, a name, the label’s icon, what the label shows, an account’s own label, a rule to add or remove, or a Slack icon, style or name once'
        : `one change at a time: this asks for ${given.join(' and ')}`,
      { hint: 'Each change is shown, and approved when it loosens the label, on its own.' },
    );
  }
  const values = request as Record<string, unknown>;
  const [kind] = given as [LabelChangeKind];
  switch (kind) {
    case 'word':
      return { kind, word: checkedWord(values.word) };
    case 'name':
      return { kind, name: values.name === null ? null : checkedName(values.name) };
    case 'addRule':
    case 'removeRule':
      return { kind, rule: checkedRule(values[kind]) };
    case 'icon': {
      const icon = values.icon as { account?: unknown; emoji?: unknown } | null | undefined;
      if (typeof icon?.account !== 'string' || icon.account === '') {
        throw new CommsError('USAGE', 'name the Slack account the icon is for');
      }
      return { kind, account: icon.account, emoji: icon.emoji === null ? null : checkedEmoji(icon.emoji) };
    }
    case 'style': {
      const style = values.style as { account?: unknown; style?: unknown } | null | undefined;
      if (typeof style?.account !== 'string' || style.account === '') {
        throw new CommsError('USAGE', 'name the Slack workspace the style is for');
      }
      if (!isSlackStyle(style.style)) {
        throw new CommsError(
          'USAGE',
          `a Slack workspace's style is app or labelled${style.style === undefined ? '' : `, not ${JSON.stringify(style.style)}`}`,
          {
            hint: '`app`, the default: the app posts where it can, with Slack’s APP tag. `labelled`: every agent message goes out as the person, labelled in its words.',
          },
        );
      }
      return { kind, account: style.account, style: style.style };
    }
    case 'labelIcon':
      return { kind, icon: values.labelIcon === null ? null : checkedIcon(values.labelIcon) };
    case 'repeatName': {
      const repeat = values.repeatName as { account?: unknown; on?: unknown } | null | undefined;
      if (typeof repeat?.account !== 'string' || repeat.account === '') {
        throw new CommsError('USAGE', 'name the Slack workspace whose posts as you should repeat your name, or not');
      }
      if (typeof repeat.on !== 'boolean') {
        throw new CommsError('USAGE', 'say whether the label repeats your name there: on or off', {
          hint: '`on`, the default: what an agent posts as you carries your name in its label. `off`: the icon and the word only — Slack shows your name beside it already.',
        });
      }
      return { kind, account: repeat.account, on: repeat.on };
    }
    case 'show':
      return checkedShow(values.show);
    case 'values':
      return checkedValues(values.values);
    case 'reset': {
      const reset = values.reset as { account?: unknown } | null | undefined;
      if (typeof reset?.account !== 'string' || reset.account === '') {
        throw new CommsError('USAGE', 'name the account to put back to the defaults');
      }
      return { kind: 'reset', account: reset.account };
    }
    case 'custom': {
      const custom = values.custom as { account?: unknown } | null | undefined;
      if (typeof custom?.account !== 'string' || custom.account === '') {
        throw new CommsError('USAGE', 'name the account to give a label of its own');
      }
      return { kind: 'custom', account: custom.account };
    }
  }
}

/**
 * L9: a `values` change — one account, and at least one of its name, word and icon, each checked as the defaults' are,
 * or null to follow the defaults again. An icon may also be a Slack emoji by its name; the plan refuses that for any
 * account but a Slack workspace's.
 */
function checkedValues(value: unknown): CheckedChange {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new CommsError('USAGE', 'name the account, and its name, word or icon');
  }
  const given = value as Record<string, unknown>;
  const stray = Object.keys(given).filter(
    (key) => key !== 'account' && !(LABEL_PARTS as readonly string[]).includes(key),
  );
  if (stray.length > 0) {
    throw new CommsError(
      'USAGE',
      `the label has no part called ${stray.map((key) => JSON.stringify(key)).join(', ')}`,
      {
        hint: 'Its parts are name, word and icon.',
      },
    );
  }
  if (typeof given.account !== 'string' || given.account === '') {
    throw new CommsError('USAGE', 'name the account its own values are for: organisation/platform', {
      hint: 'The defaults are `label word`, `label name` and `label --icon` without --account.',
    });
  }
  const parts: Partial<Record<LabelPart, string | null>> = {};
  if (given.name !== undefined) parts.name = given.name === null ? null : checkedName(given.name);
  if (given.word !== undefined) parts.word = given.word === null ? null : checkedWord(given.word);
  if (given.icon !== undefined) {
    parts.icon =
      given.icon === null
        ? null
        : typeof given.icon === 'string' && SLACK_EMOJI_NAME_FORM.test(given.icon)
          ? given.icon
          : checkedIcon(given.icon);
  }
  if (Object.keys(parts).length === 0) {
    throw new CommsError('USAGE', 'say which of the account’s own values to set: its name, word or icon');
  }
  return { kind: 'values', account: given.account, parts };
}

/** A Slack emoji by its name, `:jo-agent:`, as an icon of a Slack workspace's own. */
const SLACK_EMOJI_NAME_FORM = /^:[a-z0-9_+'-]{1,100}:$/u;

/** L9: a `show` change — one account or the defaults, and at least one part, each true, false or null. */
function checkedShow(value: unknown): CheckedChange {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new CommsError('USAGE', 'say which parts of the label show: name, word or icon, each on or off');
  }
  const given = value as Record<string, unknown>;
  const stray = Object.keys(given).filter(
    (key) => key !== 'account' && !(LABEL_PARTS as readonly string[]).includes(key),
  );
  if (stray.length > 0) {
    throw new CommsError(
      'USAGE',
      `the label has no part called ${stray.map((key) => JSON.stringify(key)).join(', ')}`,
      {
        hint: 'Its parts are name, word and icon.',
      },
    );
  }
  const { account } = given;
  if (account !== undefined && (typeof account !== 'string' || account === '')) {
    throw new CommsError('USAGE', 'name the account by its name, or leave it out for the defaults');
  }
  const parts: Partial<Record<LabelPart, boolean | null>> = {};
  for (const part of LABEL_PARTS) {
    const switched = given[part];
    if (switched === undefined) continue;
    if (switched !== true && switched !== false && switched !== null) {
      throw new CommsError('USAGE', `say whether the label shows the ${part}: on or off`, {
        hint: 'true for on, false for off, or null to follow the defaults again on an account.',
      });
    }
    parts[part] = switched;
  }
  if (Object.keys(parts).length === 0) {
    throw new CommsError('USAGE', 'say which parts of the label show: name, word or icon, each on or off');
  }
  return { kind: 'show', account: account as string | undefined, parts };
}

/** One emoji, as the contract reads an icon back (L7): the only form written. */
function checkedIcon(icon: unknown): string {
  // Set from now on, an icon also has to show as an emoji (after review): a stored one is read as before.
  const problem = newLabelIconProblem(icon);
  if (problem === undefined) return icon as string;
  throw new CommsError('USAGE', `${problem}: the label's icon is one emoji`, {
    hint: 'Give one emoji, such as 🤖 — no letters, digits or spaces — or none to take it away.',
  });
}

function checkedWord(word: unknown): AgentLabelWord {
  if (isAgentLabelWord(word)) return word;
  throw new CommsError('USAGE', `${JSON.stringify(word)} is not one of the label's words`, {
    hint: `Choose one of: ${AGENT_LABEL_WORDS.join(', ')}, written exactly so.`,
  });
}

/** A name the contract can label and read back, with no word of its own: the word is added after it. */
function checkedName(name: unknown): string {
  if (typeof name !== 'string') throw new CommsError('USAGE', 'the name is text: your name, as people know it');
  // The contract's own rules, in its own words: empty, a space at either end, a forbidden or a hidden character.
  labelPhrase(name, DEFAULT_AGENT_LABEL_WORD, Number.POSITIVE_INFINITY);
  // What `labelPhrase` takes and the reader would not: a name that ends with a word in parentheses already.
  if (readAgentLabelSettings({ name }).name !== name) {
    throw new CommsError('USAGE', 'the name holds a parenthesis or one of <>"@,;:\\', {
      hint: 'Give the name alone: the word is added after it, in parentheses.',
    });
  }
  return name;
}

function checkedEmoji(emoji: unknown): string {
  // The contract reads an icon back only in this form, so it is the only form written.
  if (typeof emoji === 'string' && readAgentLabelSettings({ slackIcons: { x: emoji } }).slackIcons?.x === emoji) {
    return emoji;
  }
  throw new CommsError('USAGE', `${JSON.stringify(emoji)} is not a Slack emoji name`, {
    hint: 'Write the name between colons, in lower case, as Slack shows it: :jo-agent:.',
  });
}

function checkedRule(value: unknown): AgentLabelRule {
  const given = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  const { account, conversation, kinds } = given;
  if (typeof account !== 'string' || account === '') {
    throw new CommsError('USAGE', 'a rule names the account it is for: organisation/platform');
  }
  if (given.as !== 'agent' && given.as !== 'me') {
    throw new CommsError(
      'USAGE',
      `a rule says who a message appears to come from: agent or me, not ${String(given.as)}`,
    );
  }
  const rule: { account: string; conversation?: string; kinds?: ActKind[]; as: MessageIdentity } = {
    account,
    as: given.as,
  };
  if (conversation !== undefined) {
    if (typeof conversation !== 'string' || conversation.trim() === '') {
      throw new CommsError('USAGE', 'a conversation is a Slack channel or person id, an address, or @domain');
    }
    // A mail rule is matched in lower case; kept that way, two spellings of one address are one rule.
    rule.conversation = conversation.includes('@') ? conversation.toLowerCase() : conversation;
  }
  if (kinds !== undefined) {
    if (!Array.isArray(kinds) || kinds.length === 0) {
      throw new CommsError('USAGE', 'name the kinds a rule is for, or leave kinds out for every kind', {
        hint: `The kinds are: ${ACT_KINDS.join(', ')}.`,
      });
    }
    const unknown = kinds.filter((kind) => !(ACT_KINDS as readonly unknown[]).includes(kind));
    if (unknown.length > 0) {
      throw new CommsError(
        'USAGE',
        `not a kind of message: ${unknown.map((kind) => JSON.stringify(kind)).join(', ')}`,
        {
          hint: `The kinds are: ${ACT_KINDS.join(', ')}.`,
        },
      );
    }
    // Each once, in the list's order: the same rule is written the same way however it was asked for.
    rule.kinds = ACT_KINDS.filter((kind) => kinds.includes(kind));
  }
  return rule;
}

// ── Planning ───────────────────────────────────────────────────────────────────────────────────────────────────────

interface Target {
  kind: ConnectedAccount['kind'];
  name: string;
  id: string;
}

interface Plan {
  changes: boolean;
  note: string | null;
  target: Target | null;
  summary: string;
  edit: (config: Config) => Config;
}

/** The stored `agentLabel`, as an object whose other keys a change keeps. */
function stored(config: Config): Record<string, unknown> {
  const raw = config.agentLabel;
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? { ...(raw as Record<string, unknown>) } : {};
}

/** `config` with `agentLabel` made by `make` from what is stored, and nothing else touched. */
function withStored(make: (label: Record<string, unknown>) => Record<string, unknown>): (config: Config) => Config {
  return (config) => {
    const label = make(stored(config));
    const next = structuredClone(config);
    if (Object.keys(label).length === 0) delete next.agentLabel;
    else next.agentLabel = label;
    return next;
  };
}

function planChange(config: Config, change: CheckedChange): Plan {
  const settings = agentLabelOf(config);
  const raw = stored(config);
  switch (change.kind) {
    case 'word': {
      const { word } = change;
      const already =
        (settings.word ?? DEFAULT_AGENT_LABEL_WORD) === word && (raw.word === undefined || raw.word === word);
      // The name the setting holds, with this word and the icon, still has to fit every channel it fills in for.
      if (settings.name !== undefined) labelPhrase(settings.name, word, NAME_SETTING_LIMIT, { icon: settings.icon });
      return {
        changes: !already,
        note: already ? `The word is ${word} already. Nothing was changed.` : null,
        target: null,
        summary: `Label what an agent sends with the word "${word}"`,
        edit: withStored((label) => ({ ...label, word })),
      };
    }
    case 'name': {
      const { name } = change;
      if (name !== null) {
        labelPhrase(name, settings.word ?? DEFAULT_AGENT_LABEL_WORD, NAME_SETTING_LIMIT, { icon: settings.icon });
      }
      const already = name === null ? raw.name === undefined : raw.name === name;
      return {
        changes: !already,
        note: already
          ? name === null
            ? 'No name is set. Nothing was changed.'
            : `The name is ${name} already. Nothing was changed.`
          : null,
        target: null,
        summary:
          name === null
            ? 'Clear the name in the agent label'
            : `Label what an agent sends with the name "${name}", where a channel has none of its own for you`,
        edit: withStored(({ name: _cleared, ...label }) => (name === null ? label : { ...label, name })),
      };
    }
    case 'addRule': {
      const { rule } = change;
      const account = connectedAccount(config, rule.account);
      checkRuleFits(rule, account);
      const rules = readableRules(config);
      const same = rules.filter((held) => sameScope(held, rule));
      const already = same.length === 1 && same[0]?.as === rule.as;
      const replaced = same.filter((held) => held.as !== rule.as);
      return {
        changes: !already,
        note: already
          ? 'That rule is there already. Nothing was changed.'
          : replaced.length > 0
            ? `It replaced ${replaced.map(agentLabelRuleText).join(', ')}: one scope has one rule.`
            : null,
        target: targetOf(account),
        summary: `Send ${scopeText(rule)} ${rule.as === 'me' ? AS_YOU : `${AS_AGENT}, labelled`}`,
        // The account's id goes with the rule, so an account connected later under this name never inherits it.
        edit: withStored((label) => ({
          ...label,
          rules: [
            ...readableRules(config).filter((held) => !sameScope(held, rule)),
            { ...rule, accountId: account.id },
          ],
        })),
      };
    }
    case 'removeRule': {
      const { rule } = change;
      const rules = readableRules(config);
      if (!rules.some((held) => sameRule(held, rule))) {
        throw new CommsError('NOT_FOUND', `there is no label rule ${agentLabelRuleText(rule)}`, {
          hint:
            rules.length > 0
              ? `The rules are: ${rules.map(agentLabelRuleText).join('; ')}. Give one as it is listed.`
              : 'There are no rules.',
        });
      }
      const account = connectedAccounts(config).find((entry) => entry.alias === rule.account);
      return {
        changes: true,
        note: null,
        target: account === undefined ? null : targetOf(account),
        summary: `Remove the label rule ${agentLabelRuleText(rule)}`,
        edit: withStored((label) => {
          const kept = readableRules(config).filter((held) => !sameRule(held, rule));
          const { rules: _removed, ...rest } = label;
          return kept.length > 0 ? { ...rest, rules: kept } : rest;
        }),
      };
    }
    case 'icon': {
      const account = connectedAccount(config, change.account);
      if (account.platform !== 'slack') {
        throw new CommsError(
          'USAGE',
          `${account.alias} is not a Slack workspace: only the app's Slack posts have an icon`,
        );
      }
      const icons = (typeof raw.slackIcons === 'object' && raw.slackIcons !== null ? raw.slackIcons : {}) as Record<
        string,
        unknown
      >;
      const { emoji } = change;
      const already = emoji === null ? !Object.hasOwn(icons, account.id) : icons[account.id] === emoji;
      return {
        changes: !already,
        note: already
          ? emoji === null
            ? 'No agent emoji is set for it. Nothing was changed.'
            : `Its agent emoji is ${emoji} already. Nothing was changed.`
          : null,
        target: targetOf(account),
        summary:
          emoji === null
            ? `Show your Slack photo as the icon of the agent's posts in ${account.alias}`
            : `Show ${emoji} as the icon of the agent's posts in ${account.alias}`,
        edit: withStored((label) => {
          const next = {
            ...(typeof label.slackIcons === 'object' && label.slackIcons !== null ? label.slackIcons : {}),
          } as Record<string, unknown>;
          if (emoji === null) delete next[account.id];
          else next[account.id] = emoji;
          const { slackIcons: _icons, ...rest } = label;
          return Object.keys(next).length > 0 ? { ...rest, slackIcons: next } : rest;
        }),
      };
    }
    case 'style': {
      const account = connectedAccount(config, change.account);
      if (account.platform !== 'slack') {
        throw new CommsError(
          'USAGE',
          `${account.alias} is not a Slack workspace: only an agent's Slack messages have a style`,
        );
      }
      const styles = storedRecord(raw.slackStyles);
      const held = Object.hasOwn(styles, account.id) ? styles[account.id] : undefined;
      const { style } = change;
      // `app` is the default, so it is kept as nothing at all; a value this release cannot read is written over.
      const already = style === 'app' ? held === undefined || held === 'app' : held === 'labelled';
      return {
        changes: !already,
        note: already ? `Its style is ${style} already. Nothing was changed.` : null,
        target: targetOf(account),
        summary:
          style === 'labelled'
            ? `Post every agent message in ${account.alias} as you, labelled in its words, in place of the app with Slack’s APP tag`
            : `Post agent messages in ${account.alias} as the app, with Slack’s APP tag, where it can post, and as you, labelled, elsewhere`,
        edit: withStored((label) => {
          const next = storedRecord(label.slackStyles);
          if (style === 'app') delete next[account.id];
          else next[account.id] = style;
          const { slackStyles: _styles, ...rest } = label;
          return Object.keys(next).length > 0 ? { ...rest, slackStyles: next } : rest;
        }),
      };
    }
    case 'labelIcon': {
      const { icon } = change;
      // The name the setting holds, led by the icon, still has to fit every channel it fills in for: refused, not cut.
      if (icon !== null && settings.name !== undefined) {
        labelPhrase(settings.name, settings.word ?? DEFAULT_AGENT_LABEL_WORD, NAME_SETTING_LIMIT, { icon });
      }
      const already = icon === null ? raw.icon === undefined : raw.icon === icon;
      return {
        changes: !already,
        note: already
          ? icon === null
            ? 'No icon leads the label. Nothing was changed.'
            : `The label begins with ${icon} already. Nothing was changed.`
          : null,
        target: null,
        summary:
          icon === null
            ? 'Take the emoji away from the front of the agent label'
            : `Begin the agent label with ${icon}, before your name and the word`,
        edit: withStored(({ icon: _icon, ...label }) => (icon === null ? label : { ...label, icon })),
      };
    }
    case 'repeatName': {
      const account = connectedAccount(config, change.account);
      if (account.platform !== 'slack') {
        const mail = Object.hasOwn(LABELLED, account.platform) && LABELLED[account.platform]?.conversation === 'mail';
        throw new CommsError(
          'USAGE',
          mail
            ? `${account.alias} is a mail account: --repeat-name is Slack's switch, for where Slack shows your name beside the post`
            : `${account.alias} is not a Slack workspace: only Slack shows your name beside what an agent posts as you`,
          {
            hint: mail
              ? `To leave your name out of its From line, use \`label show name off --account ${account.alias}\`.`
              : 'Name a Slack workspace: the switch leaves your name out only of what an agent posts as you there.',
          },
        );
      }
      // The name's switch for this workspace (L9): written where `show` writes it, and judged as the name is.
      const { on } = change;
      const plan = planShow(config, account, { name: on });
      return {
        ...plan,
        note: plan.changes
          ? null
          : `Your name is ${on ? 'repeated' : 'left out'} in ${account.alias} already. Nothing was changed.`,
        summary: on
          ? `Put your name back in the label of what an agent sends from ${account.alias}`
          : `Leave your name out of the label of what an agent sends from ${account.alias}: Slack shows it beside what goes out as you already`,
      };
    }
    case 'show':
      return planShow(
        config,
        change.account === undefined ? undefined : labelledAccount(config, change.account),
        change.parts,
      );
    case 'values':
      return planValues(config, change);
    case 'reset':
      return planReset(config, change.account);
    case 'custom':
      return planCustom(config, change.account);
  }
}

/** An account a label change is for (L9): connected now, by its current name, and one whose sends are labelled. */
function labelledAccount(config: Config, name: string): ConnectedAccount {
  const account = connectedAccount(config, name);
  if (!Object.hasOwn(LABELLED, account.platform)) {
    throw new CommsError('USAGE', `${account.alias} sends nothing through these tools, so it has no label to change`);
  }
  return account;
}

/**
 * `label` with one account's stored label made by `make`, from what is stored for it. An entry left with nothing stays
 * where it was stored — the account keeps a label of its own, which follows the defaults (2026-11-18) — unless `drop`,
 * as `reset` asks; one that was not stored is not made. A record left with no entry is taken away.
 */
function withAccount(
  label: Record<string, unknown>,
  id: string,
  make: (entry: Record<string, Record<string, unknown>>) => void,
  drop = false,
): Record<string, unknown> {
  const accounts = storedRecord(label.accounts);
  const kept = Object.hasOwn(accounts, id);
  const held = storedRecord(kept ? accounts[id] : undefined);
  const entry: Record<string, Record<string, unknown>> = {};
  for (const part of LABEL_PARTS) {
    if (Object.hasOwn(held, part)) entry[part] = storedRecord(held[part]);
  }
  make(entry);
  for (const part of LABEL_PARTS) {
    if (Object.hasOwn(entry, part) && Object.keys(entry[part] ?? {}).length === 0) delete entry[part];
  }
  if (Object.keys(entry).length > 0 || (kept && !drop)) accounts[id] = entry;
  else delete accounts[id];
  const { accounts: _accounts, ...rest } = label;
  return Object.keys(accounts).length > 0 ? { ...rest, accounts } : rest;
}

/** `label` without one id's entry in one of its records — `repeatName`, `slackIcons` — and without the record if empty. */
function withoutEntry(label: Record<string, unknown>, key: string, id: string): Record<string, unknown> {
  if (label[key] === undefined) return label;
  const record = storedRecord(label[key]);
  delete record[id];
  const { [key]: _record, ...rest } = label;
  return Object.keys(record).length > 0 ? { ...rest, [key]: record } : rest;
}

/**
 * L9: one account's own values — its name, its word, its icon — each checked as the defaults' are, and the phrase the
 * name setting makes with them still has to fit every channel it fills in for. A Slack emoji by its name is an icon of
 * a Slack workspace's own only. Null takes the account's own away, so it follows the defaults again.
 */
function planValues(config: Config, change: Extract<CheckedChange, { kind: 'values' }>): Plan {
  const account = labelledAccount(config, change.account);
  const { parts } = change;
  if (typeof parts.icon === 'string' && SLACK_EMOJI_NAME_FORM.test(parts.icon) && account.platform !== 'slack') {
    throw new CommsError('USAGE', `${account.alias} is not a Slack workspace: only Slack draws an emoji by its name`, {
      hint: 'Give one emoji, such as 🤖.',
    });
  }
  const edit = withStored((label) =>
    withAccount(label, account.id, (entry) => {
      for (const part of LABEL_PARTS) {
        if (!Object.hasOwn(parts, part)) continue;
        const value = parts[part];
        const held = entry[part] ?? {};
        if (value === null || value === undefined) delete held.value;
        else held.value = value;
        entry[part] = held;
      }
    }),
  );
  const after = agentLabelOf(edit(config));
  // What the account's own values make with the name setting has to fit, as the defaults' do: refused, not cut.
  const look = accountLabelLook(after, { id: account.id, platform: account.platform });
  const values = labelValuesOf(after, account.id, account.platform);
  if (values.name !== undefined && (look.word !== null || look.icon !== undefined)) {
    labelPhrase(values.name, look.word, NAME_SETTING_LIMIT, { icon: look.icon });
  }
  const already = canonical(stored(config)) === canonical(stored(edit(config)));
  return {
    changes: !already,
    note: already ? `${account.alias}'s label says that already. Nothing was changed.` : null,
    target: targetOf(account),
    summary: `The agent label on ${account.alias}: ${valuesWords(parts)}`,
    edit,
  };
}

/**
 * L9: one account back to the defaults — its switches and values, its name once before L9 (`repeatName`) and, for a
 * Slack workspace, its emoji from before L9 (`slackIcons`), which is its icon — judged by what it shows after.
 */
function planReset(config: Config, name: string): Plan {
  const account = labelledAccount(config, name);
  const edit = withStored((label) =>
    withoutEntry(
      withoutEntry(
        withAccount(
          label,
          account.id,
          (entry) => {
            for (const part of LABEL_PARTS) delete entry[part];
          },
          true,
        ),
        'repeatName',
        account.id,
      ),
      'slackIcons',
      account.id,
    ),
  );
  const already = canonical(stored(config)) === canonical(stored(edit(config)));
  return {
    changes: !already,
    note: already ? `${account.alias}'s label follows the defaults already. Nothing was changed.` : null,
    target: targetOf(account),
    summary: `The agent label on ${account.alias}: as the defaults, every part`,
    edit,
  };
}

/**
 * L9 (2026-11-18): one account given a label of its own — an empty record in `agentLabel.accounts`, which follows the
 * defaults part by part until one is changed, so a screen can list it before anything is set. It changes nothing that
 * goes out, so the store finds nothing to approve and it applies at once. An account with a record already is left so.
 */
function planCustom(config: Config, name: string): Plan {
  const account = labelledAccount(config, name);
  const edit = withStored((label) => {
    const accounts = storedRecord(label.accounts);
    if (!Object.hasOwn(accounts, account.id)) accounts[account.id] = {};
    return { ...label, accounts };
  });
  const already = canonical(stored(config)) === canonical(stored(edit(config)));
  return {
    changes: !already,
    note: already ? `${account.alias} has a label of its own already. Nothing was changed.` : null,
    target: targetOf(account),
    summary: `The agent label on ${account.alias}: its own, following the defaults until it is changed`,
    edit,
  };
}

/**
 * L9: which parts of the label show — by default, or on one account by its id. In the defaults, on is kept as nothing
 * at all; on an account, on and off are kept as said, so a later default never moves them, and null follows the
 * defaults again. The account's name once (`repeatName`, L8) is the name's switch before L9: setting its name here
 * takes it away, so one switch says it.
 */
function planShow(
  config: Config,
  account: ConnectedAccount | undefined,
  parts: Partial<Record<LabelPart, boolean | null>>,
): Plan {
  const edit = withStored((label) => {
    if (account === undefined) {
      const show = storedRecord(label.show);
      for (const part of LABEL_PARTS) {
        if (!Object.hasOwn(parts, part)) continue;
        if (parts[part] === false) show[part] = false;
        else delete show[part];
      }
      const { show: _show, ...rest } = label;
      return Object.keys(show).length > 0 ? { ...rest, show } : rest;
    }
    const next = withAccount(label, account.id, (entry) => {
      for (const part of LABEL_PARTS) {
        if (!Object.hasOwn(parts, part)) continue;
        const value = parts[part];
        const held = entry[part] ?? {};
        if (value === null || value === undefined) delete held.on;
        else held.on = value;
        entry[part] = held;
      }
    });
    // The name once before L9 is this switch: setting the account's name takes it away, so one switch says it.
    return Object.hasOwn(parts, 'name') ? withoutEntry(next, 'repeatName', account.id) : next;
  });
  const already = canonical(stored(config)) === canonical(stored(edit(config)));
  const where = account === undefined ? 'by default' : `on ${account.alias}`;
  return {
    changes: !already,
    note: already ? `The agent label shows that ${where} already. Nothing was changed.` : null,
    target: account === undefined ? null : targetOf(account),
    summary: `What the agent label shows ${where}: ${partsWords(parts, account !== undefined)}`,
    edit,
  };
}

/** A value as JSON with every object's keys in order, so two records that hold the same compare the same. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, held: unknown) =>
    typeof held === 'object' && held !== null && !Array.isArray(held)
      ? Object.fromEntries(
          Object.entries(held as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
        )
      : held,
  );
}

/** A record the stored `agentLabel` holds, as a copy a change may write to: empty when it holds none, or no record. */
function storedRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? { ...(value as Record<string, unknown>) }
    : {};
}

/** The account a rule or an icon is for: connected now, by its current name — a former one is refused with it. */
function connectedAccount(config: Config, name: string): ConnectedAccount {
  const found = connectedAccounts(config).filter((entry) => entry.alias === name);
  if (found.length > 1) {
    throw new CommsError('CONFIG', `"${name}" names both a mailbox and an account`, {
      hint: 'Rename one of them first.',
    });
  }
  if (found[0] !== undefined) return found[0];
  const renamed = formerNameRefusal(config, 'account', name) ?? formerNameRefusal(config, 'inbox', name);
  if (renamed) throw renamed;
  const known = connectedAccounts(config).map((entry) => entry.alias);
  throw new CommsError('NOT_FOUND', `no mailbox or account is called "${name}"`, {
    hint: known.length > 0 ? `They are: ${known.join(', ')}.` : 'Nothing is connected yet.',
  });
}

function targetOf(account: ConnectedAccount): Target {
  return { kind: account.kind, name: account.alias, id: account.id };
}

/** What a rule names has to be something the account it is for can do: its kinds, and its kind of conversation. */
function checkRuleFits(rule: AgentLabelRule, account: ConnectedAccount): void {
  const acts = Object.hasOwn(LABELLED, account.platform) ? LABELLED[account.platform] : undefined;
  if (acts === undefined) {
    throw new CommsError('USAGE', `${account.alias} sends nothing through these tools, so there is nothing to label`);
  }
  const wrong = (rule.kinds ?? []).filter((kind) => !acts.kinds.includes(kind));
  if (wrong.length > 0) {
    throw new CommsError('USAGE', `${account.alias} does not ${wrong.join(' or ')}`, {
      hint: `Its kinds of message are: ${acts.kinds.join(', ')}.`,
    });
  }
  if (rule.conversation === undefined) return;
  if (acts.conversation === 'slack' && !SLACK_CONVERSATION.test(rule.conversation)) {
    throw new CommsError('USAGE', `${JSON.stringify(rule.conversation)} is not a Slack conversation`, {
      hint: 'Give a channel or DM id (C…, G…, D…), or a person (U…) for your DMs with them — as Slack shows it, not a name.',
    });
  }
  if (acts.conversation === 'mail' && !MAIL_CONVERSATION.test(rule.conversation)) {
    throw new CommsError('USAGE', `${JSON.stringify(rule.conversation)} is not an address or @domain`, {
      hint: 'Give an address, or @domain for everyone there: it matches a message when every recipient matches.',
    });
  }
}

/**
 * The rules as they are read, for a change to them. A stored list this release cannot read is read as no rules — and a
 * change written from that would drop it. So it is refused instead: written by a later release, or by hand.
 */
function readableRules(config: Config): AgentLabelRule[] {
  const raw = stored(config).rules;
  const rules = agentLabelOf(config).rules;
  if (raw !== undefined && rules === undefined) {
    throw new CommsError('CONFIG', 'the label rules in the configuration cannot be read by this release', {
      hint: 'They are ignored, so every message is labelled. Update agent-communications, or correct agentLabel.rules in config.json.',
    });
  }
  return [...(rules ?? [])];
}

const kindsKey = (rule: AgentLabelRule): string => (rule.kinds === undefined ? '*' : [...rule.kinds].sort().join(','));
const conversationKey = (rule: AgentLabelRule): string =>
  rule.conversation === undefined
    ? ''
    : rule.conversation.includes('@')
      ? rule.conversation.toLowerCase()
      : rule.conversation;

/** The same account, conversation and kinds — whichever identity each gives. */
function sameScope(a: AgentLabelRule, b: AgentLabelRule): boolean {
  return a.account === b.account && conversationKey(a) === conversationKey(b) && kindsKey(a) === kindsKey(b);
}

function sameRule(a: AgentLabelRule, b: AgentLabelRule): boolean {
  return sameScope(a, b) && a.as === b.as;
}

function scopeText(rule: AgentLabelRule): string {
  const kinds = rule.kinds === undefined ? 'every kind of message' : rule.kinds.join(' and ');
  return `${kinds} from ${rule.account}${rule.conversation === undefined ? '' : ` in ${rule.conversation}`}`;
}

// ── What a person reads ────────────────────────────────────────────────────────────────────────────────────────────

function channelOf(platform: string): string {
  return isChannel(platform) ? channelLabel(platform) : platform;
}

/** One account's look (L9): the switches in force for it, and its icon — a Slack workspace's own emoji first. */
function lookFor(settings: AgentLabelSettings, account: ConnectedAccount): AccountLabelLook {
  return accountLabelLook(settings, { id: account.id, platform: account.platform });
}

/** The look settings alone give, with no account: the defaults' switches, and the default icon. */
function defaultLook(settings: AgentLabelSettings): AccountLabelLook {
  return accountLabelLook(settings, {});
}

/**
 * What leads an app post's name in a Slack workspace (S4, L9): the default icon, while the account's icon shows. Its
 * own emoji is the post's picture, beside the name: Slack shows an emoji's name in a post's name as plain text.
 */
function appIconOf(settings: AgentLabelSettings, look: AccountLabelLook): string | undefined {
  if (!look.show.icon) return undefined;
  return look.icon !== undefined && SLACK_EMOJI_NAME_FORM.test(look.icon) ? settings.icon : look.icon;
}

/**
 * The phrase made with the name setting and the account's look, or null when it needs a name and none is set, or it
 * cannot be made. With the name off it needs none: it is the icon and the word alone.
 */
function settingPhrase(settings: AgentLabelSettings, look: AccountLabelLook): string | null {
  if (!look.labelled) return null;
  const name = look.name ?? settings.name;
  if (look.show.name && name === undefined) return null;
  try {
    return labelPhrase(look.show.name ? (name ?? null) : null, look.word, NAME_SETTING_LIMIT, {
      icon: look.icon,
    });
  } catch {
    return null;
  }
}

/**
 * The phrase as a person reads it, the channel's own name for them as a placeholder: `🤖 <your name in Slack> (agent)`
 * — without each part the account's look leaves out (L8, L9).
 */
function phraseShown(look: AccountLabelLook, channel: string, icon: string | undefined = look.icon): string {
  return [
    ...(icon === undefined ? [] : [icon]),
    ...(look.show.name ? [look.name ?? `<your name in ${channel}>`] : []),
    ...(look.word === null ? [] : [`(${look.word})`]),
  ].join(' ');
}

/** What an agent's message reads as on a channel: its own name for the person, else the name setting's phrase. */
function agentPhrase(settings: AgentLabelSettings, look: AccountLabelLook, platform: string, icon = look.icon): string {
  const own = phraseShown(look, channelOf(platform), icon);
  if (!look.show.name || look.name !== undefined) return own;
  const phrase = settingPhrase(settings, { ...look, icon });
  return phrase === null ? own : `${own}, or ${phrase} where it has none`;
}

/**
 * What an `agent` act of one kind looks like to the people who get it, as the channel's own route sends it.
 *
 * In a Slack workspace (design 2026-10-15 §3, S2, S5 and S6; the owner's decision, 2026-10-17):
 *
 * - `labelled`: every post, reply and file goes out as the person, its words beginning with the label — even where the
 *   app could post — and a reaction is made as the person with no label, since it carries no words;
 * - `app`, the default: a reaction is the app's where the app can post, and the person's, unlabelled, elsewhere. Posts,
 *   replies and files carry the phrase either way — as the app's name where it posts, at the start of the words where
 *   it does not — and are said as everywhere else;
 * - a workspace whose app cannot act from this machine (`slackAgentAppOf`: no agent app, connected to read, signed in
 *   before the app, its token revoked) takes the labelled route for every one, whatever the style: the route never acts
 *   as the app without its bot user;
 * - an edit, whatever the style, is made by whoever posted the message: the person's own as them, its new words
 *   labelled, and one the app posted as the app — which only its bot token can change;
 * - what it shows is the account's look (L8, L9): the name, the word and the icon each where its switch is on; the
 *   workspace's own emoji leads what goes out as the person, and is the app post's picture.
 */
function agentAppearance(settings: AgentLabelSettings, account: ConnectedAccount, kind: ActKind): string {
  const look = lookFor(settings, account);
  if (account.platform !== 'slack') return `${AS_AGENT}: ${agentPhrase(settings, look, account.platform)}`;
  const phrase = settingPhrase(settings, look);
  const named =
    phrase === null || !look.show.name || look.name !== undefined
      ? ''
      : `, or "${phrase}:" where Slack has no name for you`;
  const own = `"${phraseShown(look, 'Slack')}:"`;
  const app = account.kind === 'channel' && 'botUserId' in slackAgentAppOf(account.account);
  if (kind === 'edit') {
    return `an edit of your own message goes out as you, its new words beginning ${own}${named}; ${
      app
        ? 'an edit of a message the app posted stays the app’s'
        : 'a message the app posted cannot be edited from here until its app can post again'
    }`;
  }
  if (!app || slackStyleOf(settings, account.id) === 'labelled') {
    if (kind === 'reaction') return `${AS_YOU}: a reaction carries no words`;
    return `as you, beginning ${own} in its words and its notification, with no APP tag${named}`;
  }
  if (kind === 'reaction') {
    return `as the app where it can post, which shows it is your agent; elsewhere ${AS_YOU}: a reaction carries no words`;
  }
  // Where the app cannot post — a direct message, a room it is not in — the person posts it, as the look says.
  const appIcon = appIconOf(settings, look);
  const asApp = phraseShown(look, 'Slack', appIcon);
  const elsewhere = asApp === phraseShown(look, 'Slack') ? '' : `; where the app cannot post, as you, beginning ${own}`;
  return `${AS_AGENT}: ${agentPhrase(settings, look, account.platform, appIcon)}${elsewhere}`;
}

/** Why a Slack workspace's agent app cannot act from this machine, as its account view notes it; null when it can. */
function noAppNote(account: ConnectedAccount): string | null {
  if (account.platform !== 'slack' || account.kind !== 'channel') return null;
  const app = slackAgentAppOf(account.account);
  if ('botUserId' in app) return null;
  return `Its agent app cannot post from this machine — ${app.reason} — so every agent message goes out as you, labelled in its words, and every reaction as you, with no label.`;
}

function queryFor(account: ConnectedAccount, kind: ActKind, conversation?: string): IdentityQuery {
  const base = { account: account.alias, accountId: account.id, platform: account.platform, kind };
  if (conversation === undefined) return base;
  const mail = Object.hasOwn(LABELLED, account.platform) && LABELLED[account.platform]?.conversation === 'mail';
  return mail
    ? { ...base, mail: { recipients: [conversation] } }
    : { ...base, slack: { channel: conversation, dmWith: conversation } };
}

function reportOf(config: Config): LabelReport {
  const settings = agentLabelOf(config);
  const raw = stored(config);
  const word = settings.word ?? DEFAULT_AGENT_LABEL_WORD;
  const accounts = connectedAccounts(config);
  const rules = settings.rules ?? [];
  const ignored = [
    ...(raw.word !== undefined && settings.word === undefined
      ? [`word: ${JSON.stringify(raw.word)} is not a word on the list, so the word is agent`]
      : []),
    ...(raw.name !== undefined && settings.name === undefined
      ? ['name: it cannot be used in a label, so none is set']
      : []),
    ...(raw.rules !== undefined && settings.rules === undefined
      ? ['rules: one of them cannot be read, so no rule applies']
      : []),
    ...unreadStyles(raw.slackStyles, accounts),
    ...(raw.icon !== undefined && settings.icon === undefined
      ? ['icon: it is not one emoji, so no icon leads the label']
      : []),
    ...unreadRepeats(raw.repeatName, accounts),
    ...unreadSwitches(raw.show, raw.accounts, accounts),
  ];
  return {
    word,
    words: AGENT_LABEL_WORDS,
    name: settings.name ?? null,
    icon: settings.icon ?? null,
    show: labelShowOf(settings, undefined),
    rules: rules.map((rule) => ({
      rule,
      text: agentLabelRuleText(rule),
      matches: accounts.some(
        (account) => account.alias === rule.account && (rule.accountId === undefined || rule.accountId === account.id),
      ),
    })),
    accounts: accounts.map((account) => accountView(account, settings, storedRecord(raw.accounts))),
    ignored,
  };
}

/** The stored Slack styles this release cannot read, each said with the style it counts as: `app`. */
function unreadStyles(raw: unknown, accounts: readonly ConnectedAccount[]): string[] {
  if (raw === undefined) return [];
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return ['slackStyles: it cannot be read, so every Slack workspace’s style is app'];
  }
  return Object.entries(raw as Record<string, unknown>)
    .filter(([, style]) => !isSlackStyle(style))
    .map(([id, style]) => {
      const name = accounts.find((account) => account.id === id)?.alias ?? id;
      return `slackStyles: ${name} has ${JSON.stringify(style)}, which is not app or labelled, so its style is app`;
    });
}

/** The stored name-once switches this release cannot read, each said with what it counts as: the name repeated. */
function unreadRepeats(raw: unknown, accounts: readonly ConnectedAccount[]): string[] {
  if (raw === undefined) return [];
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return ['repeatName: it cannot be read, so every Slack workspace’s label repeats your name'];
  }
  return Object.entries(raw as Record<string, unknown>)
    .filter(([, value]) => value !== false && value !== true)
    .map(([id]) => {
      const name = accounts.find((account) => account.id === id)?.alias ?? id;
      return `repeatName: ${name} has a value that is not off, so its label repeats your name`;
    });
}

/** The stored parts' switches this release cannot read (L9), each said with what it counts as: the part shown. */
function unreadSwitches(show: unknown, raw: unknown, accounts: readonly ConnectedAccount[]): string[] {
  const record = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);
  const unread = (value: unknown) => value !== undefined && value !== true && value !== false;
  if (raw !== undefined && !record(raw)) {
    return [
      'accounts: it cannot be read, so every part of the label shows on every account, whatever the defaults say',
    ];
  }
  const said: string[] = [];
  if (show !== undefined && !record(show)) said.push('show: it cannot be read, so every part of the label shows');
  if (record(show)) {
    for (const part of LABEL_PARTS) {
      if (unread(show[part])) said.push(`show: the ${part} is neither on nor off, so it shows`);
    }
  }
  for (const [id, entry] of Object.entries(record(raw) ? raw : {})) {
    if (accountLabelReadable(entry)) continue;
    const name = accounts.find((account) => account.id === id)?.alias ?? id;
    said.push(`accounts: ${name} cannot be read whole, so every part of its label shows, with the defaults`);
  }
  return said;
}

/**
 * What an account sets for itself (L9): each part's switch and value, with a Slack workspace's name once before L9 as
 * its name's switch, and its emoji before L9 as its icon, where its own say nothing.
 */
function ownLabelOf(settings: AgentLabelSettings, account: ConnectedAccount): LabelAccountSettings {
  const { id } = account;
  const entry = settings.accounts !== undefined && Object.hasOwn(settings.accounts, id) ? settings.accounts[id] : {};
  const slack = account.platform === 'slack';
  const nameLeftOut =
    slack &&
    settings.repeatName !== undefined &&
    Object.hasOwn(settings.repeatName, id) &&
    settings.repeatName[id] === false;
  const emoji =
    slack && settings.slackIcons !== undefined && Object.hasOwn(settings.slackIcons, id)
      ? settings.slackIcons[id]
      : undefined;
  const name = { ...(nameLeftOut ? { on: false } : {}), ...entry?.name };
  const icon = { ...(emoji === undefined ? {} : { value: emoji }), ...entry?.icon };
  return {
    ...(Object.keys(name).length > 0 ? { name } : {}),
    ...(entry?.word === undefined ? {} : { word: entry.word }),
    ...(Object.keys(icon).length > 0 ? { icon } : {}),
  };
}

function valuesView(values: ReturnType<typeof labelValuesOf>): {
  name: string | null;
  word: AgentLabelWord;
  icon: string | null;
} {
  return { name: values.name ?? null, word: values.word, icon: values.icon ?? null };
}

function accountView(
  account: ConnectedAccount,
  settings: AgentLabelSettings,
  records: Readonly<Record<string, unknown>>,
): LabelAccountView {
  const acts = Object.hasOwn(LABELLED, account.platform) ? LABELLED[account.platform] : undefined;
  const look = lookFor(settings, account);
  const own = ownLabelOf(settings, account);
  const kinds = (acts?.kinds ?? []).map((kind): LabelKindView => {
    const decided = resolveIdentity(settings, queryFor(account, kind));
    return {
      kind,
      identity: decided.identity,
      source: decided.source === 'rule' || decided.source === 'switches' ? decided.source : 'default',
      ...(decided.rule ? { rule: agentLabelRuleText(decided.rule) } : {}),
      appearsAs: decided.identity === 'me' ? AS_YOU : agentAppearance(settings, account, kind),
    };
  });
  // A Slack workspace's app posts show its icon as their picture where it is an emoji by its name (S4, L9).
  const emoji = look.icon !== undefined && SLACK_EMOJI_NAME_FORM.test(look.icon) ? look.icon : undefined;
  const noApp = noAppNote(account);
  return {
    account: account.alias,
    platform: account.platform,
    channel: channelOf(account.platform),
    phrase: settingPhrase(settings, look),
    kinds,
    conversations: (settings.rules ?? [])
      .filter((rule) => rule.account === account.alias && rule.conversation !== undefined)
      .map(agentLabelRuleText),
    ...(account.platform === 'slack'
      ? {
          icon: emoji === undefined ? { photo: true as const } : { emoji },
          style: slackStyleOf(settings, account.id),
          appRoute: noApp === null,
          repeatName: look.show.name,
        }
      : {}),
    ...(acts === undefined
      ? {}
      : {
          show: look.show,
          values: valuesView(labelValuesOf(settings, account.id, account.platform)),
          own,
          custom: Object.hasOwn(records, account.id) || Object.keys(own).length > 0,
          labelled: look.labelled,
          look: lookView(settings, account, look),
        }),
    ...(acts === undefined
      ? { note: 'It sends nothing through these tools, so nothing it does is labelled.' }
      : !look.labelled
        ? {
            note: 'Its label shows neither the word nor an icon, so every agent message there goes out as you, with no label.',
          }
        : noApp !== null
          ? { note: noApp }
          : {}),
  };
}

/**
 * How an account's agent messages read, as a person compares them before and after a change (L7, L8, L9): mail by its
 * From name; Slack by the app's name where the app posts there, and by what begins the words of what goes out as the
 * person; and, where the label shows neither the word nor an icon, as the person with no label.
 */
function lookOf(settings: AgentLabelSettings, account: ConnectedAccount): string {
  const look = lookFor(settings, account);
  if (!look.labelled) return AS_YOU;
  const channel = channelOf(account.platform);
  if (account.platform !== 'slack') return `From "${phraseShown(look, channel)}"`;
  const asYou = `as you, beginning "${phraseShown(look, channel)}:"`;
  const app =
    account.kind === 'channel' &&
    'botUserId' in slackAgentAppOf(account.account) &&
    slackStyleOf(settings, account.id) === 'app';
  // The app post's picture too (after review): an emoji by its Slack name, or the person's own photo.
  const picture = look.icon !== undefined && SLACK_EMOJI_NAME_FORM.test(look.icon) ? look.icon : 'your Slack photo';
  return app
    ? `as the app "${phraseShown(look, channel, appIconOf(settings, look))}" beside ${picture}, elsewhere ${asYou}`
    : asYou;
}

/**
 * One account's label as it goes out (L9), for the report: the words `lookOf` compares, apart — what goes out as the
 * person or a mail's From name, and in a Slack workspace whose app posts there, the app post's name and its picture.
 */
function lookView(settings: AgentLabelSettings, account: ConnectedAccount, look: AccountLabelLook): LabelLookView {
  if (!look.labelled) return { phrase: null };
  const channel = channelOf(account.platform);
  const yourName = look.show.name && look.name === undefined ? { yourName: `<your name in ${channel}>` } : {};
  const app =
    account.platform === 'slack' &&
    account.kind === 'channel' &&
    'botUserId' in slackAgentAppOf(account.account) &&
    slackStyleOf(settings, account.id) === 'app';
  return {
    phrase: phraseShown(look, channel),
    ...yourName,
    ...(app
      ? {
          app: {
            phrase: phraseShown(look, channel, appIconOf(settings, look)),
            picture: look.icon !== undefined && SLACK_EMOJI_NAME_FORM.test(look.icon) ? look.icon : null,
          },
        }
      : {}),
  };
}

/** Each labelled account's look now → after, for those it moves; one line for none when nothing is connected. */
function looksMoved(before: Config, after: Config): string[] {
  const was = agentLabelOf(before);
  const now = agentLabelOf(after);
  const labelled = connectedAccounts(after).filter((account) => Object.hasOwn(LABELLED, account.platform));
  if (labelled.length === 0) {
    const [from, to] = [defaultLook(was), defaultLook(now)];
    const said = (look: AccountLabelLook) => (look.labelled ? `"${phraseShown(look, 'it')}"` : AS_YOU);
    return [`Every channel: ${said(from)} → ${said(to)}`];
  }
  const lines = labelled
    .map((account) => [account, lookOf(was, account), lookOf(now, account)] as const)
    .filter(([, from, to]) => from !== to)
    .map(([account, from, to]) => `${account.alias}: ${from} → ${to}`);
  return lines.length > 0 ? lines : ['No account connected now changes how its label looks'];
}

/**
 * What a change that waits will do, one plain line each, for the preview — deterministic from the configuration, so
 * the claim makes the same lines and binds them: the phrase on each account for a word or a name, the identity each
 * affected kind will now have for a rule, the icon for an icon, and each account's look now → after for the label's
 * icon, a workspace's name once, or what the label shows.
 */
function effectsOf(before: Config, after: Config, change: CheckedChange): string[] {
  const was = agentLabelOf(before);
  const now = agentLabelOf(after);
  switch (change.kind) {
    case 'word':
    case 'name': {
      const labelled = connectedAccounts(after).filter((account) => Object.hasOwn(LABELLED, account.platform));
      const line = (where: string, channel: string, look: AccountLabelLook) => {
        if (!look.labelled) return `${where}: ${AS_YOU} — its label shows neither the word nor an icon`;
        const fallback = settingPhrase(now, look);
        if (!look.show.name) return `${where}: ${phraseShown(look, channel)}`;
        return fallback === null
          ? `${where}: ${phraseShown(look, channel)}; where ${channel} has no name for you, nothing is sent until a name is set`
          : `${where}: ${phraseShown(look, channel)}, or ${fallback} where ${channel} has no name for you`;
      };
      return labelled.length > 0
        ? labelled.map((account) => line(account.alias, channelOf(account.platform), lookFor(now, account)))
        : [line('Every channel', 'it', defaultLook(now))];
    }
    case 'addRule':
    case 'removeRule': {
      const { rule } = change;
      const account = connectedAccounts(after).find((entry) => entry.alias === rule.account);
      const acts = account && Object.hasOwn(LABELLED, account.platform) ? LABELLED[account.platform] : undefined;
      if (account === undefined || acts === undefined) {
        return [`${rule.account} is connected to nothing now, so no message changes who it appears to come from`];
      }
      const where = rule.conversation === undefined ? account.alias : `${account.alias} in ${rule.conversation}`;
      const lines = (rule.kinds ?? acts.kinds).flatMap((kind) => {
        const from = resolveIdentity(was, queryFor(account, kind, rule.conversation)).identity;
        const to = resolveIdentity(now, queryFor(account, kind, rule.conversation)).identity;
        if (from === to) return [];
        const said = (identity: MessageIdentity) => (identity === 'me' ? AS_YOU : AS_AGENT);
        return [`${where}, ${kind}: ${said(from)} → ${said(to)}`];
      });
      return lines.length > 0 ? lines : [`${where}: no kind of message changes who it appears to come from`];
    }
    case 'icon': {
      const account = connectedAccounts(after).find((entry) => entry.alias === change.account);
      const where = account?.alias ?? change.account;
      return [
        change.emoji === null
          ? `${where}: the app's posts will show your Slack photo as their icon`
          : `${where}: the app's posts will show ${change.emoji} as their icon, once it is uploaded to the workspace's emoji`,
        ...(account === undefined ? [] : looksMoved(before, after).filter((line) => line.startsWith(`${where}: `))),
      ];
    }
    case 'style': {
      const account = connectedAccounts(after).find((entry) => entry.alias === change.account);
      const where = account?.alias ?? change.account;
      const look = account === undefined ? defaultLook(now) : lookFor(now, account);
      return change.style === 'labelled'
        ? [
            `${where}: every post, reply and file an agent sends goes out as you, beginning "${phraseShown(look, 'Slack')}:" in its words and its notification — even where the app could post, with no APP tag`,
            `${where}: reactions an agent adds are made as you, with no label: a reaction carries no words`,
          ]
        : [
            `${where}: an agent's messages go out as the app, with Slack's APP tag, where it can post, and as you, labelled, elsewhere`,
          ];
    }
    case 'labelIcon':
    case 'show':
    case 'values':
    case 'reset':
    case 'custom':
      return looksMoved(before, after);
    case 'repeatName': {
      const account = connectedAccounts(after).find((entry) => entry.alias === change.account);
      if (account === undefined) return [`${change.account} is connected to nothing now, so no message changes`];
      return [`${account.alias}: ${lookOf(was, account)} → ${lookOf(now, account)}`];
    }
  }
}

// ── Several changes, one review (L10, 2026-11-18) ──────────────────────────────────────────────────────────────────

/**
 * The kinds a batch takes: what How agents sign's draft holds — the defaults' word, name, icon and switches, and each
 * account's switches, values, custom record, reset and a Slack workspace's style. A rule, a Slack app icon and the name
 * once go on their own, as they did.
 */
export const LABEL_APPLY_KINDS: readonly LabelChangeKind[] = Object.freeze([
  'word',
  'name',
  'labelIcon',
  'show',
  'values',
  'reset',
  'custom',
  'style',
]);

/** The most changes one batch holds: more than any screen's draft, few enough to read in one preview. */
export const LABEL_APPLY_LIMIT = 64;

/** Several label changes, reviewed and approved as one: `agentcomms label apply …` and `comms_label` with `apply`. */
export interface LabelApplyRequest {
  changes: readonly LabelChangeRequest[];
}

/** One change of a batch, as its preview and its result say it. */
export interface LabelApplyStep {
  /** Its place in the request, from 0. */
  index: number;
  change: LabelChangeKind;
  /** The account it is for, by its name; null for the defaults. */
  account: string | null;
  /** What it does, in core's words. */
  summary: string;
  /** It waits for the person's yes. False: it only adds, and applies at once — before the rest, when some waits. */
  waits: boolean;
  /** False when the settings already say this. */
  changes: boolean;
}

/** What a batch would do, read without writing anything: each change, and what the approval would bind. */
export interface LabelApplyPreview {
  steps: LabelApplyStep[];
  /** Each account's look now → after, and each change that waits, one plain line each; empty when nothing waits. */
  effects: string[];
  /** Some change waits for the person's yes: the batch is approved once, as one. */
  approvalRequired: boolean;
}

export interface LabelApplyResult extends LabelReport {
  change: 'apply';
  /** False when the settings already said all of it, and nothing was written. */
  changed: boolean;
  steps: LabelApplyStep[];
}

/** One part of a batch, judged and written on its own: a `show` or `values` change split by part. */
interface BatchUnit {
  index: number;
  change: CheckedChange;
  /** What it writes, so two units that write one thing are refused: `<account>|show|word`, `defaults|value|name`. */
  key: string;
}

/** A unit as planned against one configuration: its plan, and whether it loosens the label alone. */
interface JudgedUnit {
  unit: BatchUnit;
  plan: Plan;
  loosens: boolean;
}

/** A batch planned: what applies at once, what waits, and the configuration after each. */
interface BatchPlan {
  atOnce: JudgedUnit[];
  waits: JudgedUnit[];
  /** The configuration with what applies at once written. */
  middle: Config;
  /** And with what waits written too. */
  after: Config;
}

/**
 * The changes of a batch, each checked as one change is (`checkedRequest`), and the units it writes: refused whole if
 * any is not a change a batch takes, or if two write the same thing — a part's switch or value, an account's style, or
 * an account's reset beside anything else of it — since the order they would go in is not what anyone reviewed.
 */
function checkedApply(request: LabelApplyRequest): { checked: CheckedChange[]; units: BatchUnit[] } {
  const changes = (request as { changes?: unknown } | null | undefined)?.changes;
  if (!Array.isArray(changes) || changes.length === 0) {
    throw new CommsError('USAGE', 'name the changes to apply: one or more', {
      hint: 'Each is one change as `comms_label` takes it alone — `{ "show": { "word": false } }`, `{ "custom": { "account": "acme/slack" } }` — or, at the CLI, one word each: `label apply show.word=off acme/slack:custom`.',
    });
  }
  if (changes.length > LABEL_APPLY_LIMIT) {
    throw new CommsError('USAGE', `at most ${LABEL_APPLY_LIMIT} changes go in one batch, not ${changes.length}`);
  }
  const checked = changes.map((one, index) => {
    let change: CheckedChange;
    try {
      change = checkedRequest(one as LabelChangeRequest);
    } catch (error) {
      if (!(error instanceof CommsError)) throw error;
      throw new CommsError(error.code, `change ${index + 1}: ${error.message}`, {
        ...(error.hint === undefined ? {} : { hint: error.hint }),
      });
    }
    if (!LABEL_APPLY_KINDS.includes(change.kind)) {
      throw new CommsError('USAGE', `change ${index + 1}: a ${change.kind} change goes on its own, not in a batch`, {
        hint: 'A batch holds the defaults’ word, name, icon and switches, and each account’s switches, values, custom, reset and Slack style.',
      });
    }
    return change;
  });
  const units = checked.flatMap((change, index): BatchUnit[] => {
    switch (change.kind) {
      case 'show':
      case 'values': {
        const where = change.kind === 'show' ? (change.account ?? ':defaults') : change.account;
        const field = change.kind === 'show' ? 'show' : 'value';
        return LABEL_PARTS.filter((part) => Object.hasOwn(change.parts, part)).map((part) => ({
          index,
          change: { ...change, parts: { [part]: (change.parts as Record<string, unknown>)[part] } } as CheckedChange,
          key: `${where}|${field}|${part}`,
        }));
      }
      case 'word':
      case 'name':
        return [{ index, change, key: `:defaults|value|${change.kind}` }];
      case 'labelIcon':
        return [{ index, change, key: ':defaults|value|icon' }];
      case 'reset':
        return [{ index, change, key: `${change.account}|*` }];
      case 'custom':
        return [{ index, change, key: `${change.account}|custom` }];
      case 'style':
        return [{ index, change, key: `${change.account}|style` }];
      default:
        return [];
    }
  });
  const keys = new Map<string, number>();
  for (const unit of units) {
    const account = unit.key.slice(0, unit.key.indexOf('|'));
    const clash =
      keys.get(unit.key) ??
      (unit.key.endsWith('|*')
        ? [...keys.entries()].find(([key]) => key.startsWith(`${account}|`))?.[1]
        : keys.get(`${account}|*`));
    if (clash !== undefined) {
      throw new CommsError(
        'USAGE',
        `changes ${clash + 1} and ${unit.index + 1} both change ${account === ':defaults' ? 'the defaults' : account}'s ${unit.key.endsWith('|*') || keys.has(`${account}|*`) ? 'label' : unit.key.slice(unit.key.indexOf('|') + 1).replace('|', ' ')}`,
        { hint: 'Each thing is changed once in a batch: say what it ends as, once.' },
      );
    }
    keys.set(unit.key, unit.index);
  }
  return { checked, units };
}

/** Whether `after` loosens the label against `before`, as the change flow judges a change that waits. */
function loosensLabel(before: Config, after: Config): boolean {
  return classifyAgentLabelChange(agentLabelOf(before), agentLabelOf(after), slackAccountIds(before, after)).length > 0;
}

/** `config` with each unit written in turn, each planned against what the last left. */
function composed(config: Config, units: readonly BatchUnit[]): Config {
  let next = config;
  for (const unit of units) {
    const plan = planChange(next, unit.change);
    if (plan.changes) next = plan.edit(next);
  }
  return next;
}

/**
 * A batch planned against `config`, writing nothing. Each unit is judged alone against it, as one change is: one that
 * only adds applies at once, one that loosens waits. If what only adds would loosen once written together, all of it
 * waits; if what waits would not loosen once written together, all of it applies at once.
 */
function planBatch(config: Config, units: readonly BatchUnit[]): BatchPlan {
  const judged = units.map((unit): JudgedUnit => {
    const plan = planChange(config, unit.change);
    return { unit, plan, loosens: plan.changes && loosensLabel(config, plan.edit(config)) };
  });
  let atOnce = judged.filter((each) => !each.loosens);
  let waits = judged.filter((each) => each.loosens);
  let middle = composed(
    config,
    atOnce.map((each) => each.unit),
  );
  // Always: parts that only add alone can loosen together (a Slack workspace's name off, then back to the app).
  if (loosensLabel(config, middle)) {
    atOnce = [];
    waits = judged;
    middle = config;
  }
  const after = composed(
    middle,
    waits.map((each) => each.unit),
  );
  if (waits.length > 0 && !loosensLabel(middle, after)) {
    return { atOnce: judged, waits: [], middle: after, after };
  }
  return { atOnce, waits, middle, after };
}

/** Each change of a batch as its preview and result say it, from the configuration it was planned against. */
function stepsOf(config: Config, checked: readonly CheckedChange[], batch: BatchPlan): LabelApplyStep[] {
  return checked.map((change, index) => {
    const plan = planChange(config, change);
    const named = (change as { account?: unknown }).account;
    const account = typeof named === 'string' ? named : null;
    return {
      index,
      change: change.kind,
      account,
      summary: plan.summary,
      waits: batch.waits.some((each) => each.unit.index === index),
      changes: plan.changes,
    };
  });
}

/**
 * What the approval of a batch binds, one plain line each: each change that waits, in core's words, then each account's
 * look now → after; and for a Slack workspace moved to `labelled`, what that trades — deterministic from the
 * configuration, so the claim makes the same lines.
 */
function batchEffects(batch: BatchPlan): string[] {
  if (batch.waits.length === 0) return [];
  const styles = batch.waits.flatMap((each) =>
    each.unit.change.kind === 'style' ? effectsOf(batch.middle, batch.after, each.unit.change) : [],
  );
  return [...batch.waits.map((each) => each.plan.summary), ...styles, ...looksMoved(batch.middle, batch.after)];
}

/** The one line about a batch, in the preview. */
function batchSummary(count: number): string {
  return `Change how agents sign: ${count === 1 ? 'one change' : `${count} changes`}, reviewed together`;
}

/**
 * Several units written in one write, each made again from the configuration read inside the store's lock, its account
 * by the id it was planned for — refused whole, with nothing written, if a name has come to mean another account since
 * (as `writeChange` refuses one change). Audited, one line each.
 */
async function writeUnits(
  core: Core,
  judged: readonly JudgedUnit[],
  consent: Parameters<GatedChange<unknown>['apply']>[0],
  surface: ChangeSurface,
): Promise<Config> {
  const written = await core.config.update(
    (config) => {
      let next = config;
      for (const { unit, plan } of judged) {
        const again = planChange(next, unit.change);
        if ((again.target?.id ?? null) !== (plan.target?.id ?? null)) {
          const name = plan.target?.name ?? again.target?.name ?? 'that account';
          throw new CommsError(
            'LOOSENING_REFUSED',
            `this is not the change that was approved: ${name} is another account now`,
            {
              hint: 'The configuration changed after the approval was given. Nothing was written. Review the changes again and approve them again.',
              details: { paths: [SETTING_PATHS[unit.change.kind]] },
            },
          );
        }
        if (again.changes) next = again.edit(next);
      }
      return next;
    },
    { ...(consent ? { consent } : {}) },
  );
  for (const { unit, plan } of judged) {
    await core.audit.append({
      inboxId: plan.target?.id ?? '',
      ...(plan.target ? { alias: plan.target.name } : {}),
      operation: AUDIT_OPERATIONS[unit.change.kind],
      outcome: 'ok',
      surface,
      reason: `${auditReason(unit.change)} (one of ${judged.length} reviewed together)`,
    });
  }
  return written;
}

/**
 * What a batch would do, read without writing anything or preparing an approval: each change in core's words, whether
 * it waits for the person's yes or applies at once, and the lines its approval would bind. The desktop app's review
 * shows this before the person approves (L10).
 */
export async function labelApplyPreview(core: Core, request: LabelApplyRequest): Promise<LabelApplyPreview> {
  const { checked, units } = checkedApply(request);
  const config = await core.config.load();
  const batch = planBatch(config, units);
  return {
    steps: stepsOf(config, checked, batch),
    effects: batchEffects(batch),
    approvalRequired: batch.waits.length > 0,
  };
}

/**
 * Several label changes as one change the flow asks for or applies (L10): what only adds applies at once, even beside
 * what waits — written before the rest is planned, as `labelChange` writes a mixed `show`, and listed in the preview as
 * done — and what waits is shown and approved once, together: one preview, one approval, bound to the exact set. The
 * binding is the change's digest: every setting the waiting changes write, each one's words and each account's look
 * now → after, and what was applied at once — so a claim for any other set is refused, and nothing of it is written.
 * A batch with nothing that waits applies at once, whole, and asks nobody.
 */
export function labelApply(
  core: Core,
  request: LabelApplyRequest,
  surface: ChangeSurface,
): GatedChange<LabelApplyResult> {
  const { checked, units } = checkedApply(request);
  let planned: { batch: BatchPlan; steps: LabelApplyStep[] } | null = null;
  return {
    plan: async (given, context) => {
      let config = given;
      let batch = planBatch(config, units);
      const steps = stepsOf(config, checked, batch);
      let doneAtOnce: string[] = [];
      if (batch.waits.length > 0 && batch.atOnce.length > 0) {
        // What only adds is written now, without consent, so the store refuses it if it loosens after all; a claim
        // finds it written, and says the same lines, which its approval binds. A claim writes nothing here: a set other
        // than the one approved moves other settings, so its approval is refused before anything is written.
        doneAtOnce = batch.atOnce.map((each) => each.plan.summary);
        if (context?.claiming !== true && canonical(stored(config)) !== canonical(stored(batch.middle))) {
          config = await writeUnits(core, batch.atOnce, undefined, surface);
          batch = planBatch(config, units);
        }
      }
      planned = { batch, steps };
      const waiting = batch.waits.length > 0;
      return {
        before: config,
        after: batch.after,
        summary: `${batchSummary(checked.length)}${doneAtOnce.length > 0 ? '; what only adds was applied at once' : ''}`,
        effects: batchEffects(batch),
        ...(waiting && doneAtOnce.length > 0 ? { doneAtOnce } : {}),
      } satisfies ChangeRequest;
    },
    // For the app, which answers the approval in the app: every part that waits, and the lines the approval binds, in
    // core's words — the macOS prompt names each part (`label.rs`), and the review is compared with what was prepared.
    pendingDetails: () => ({
      labelWaits: planned === null ? [] : planned.batch.waits.map((each) => each.plan.summary),
      labelEffects: planned === null ? [] : batchEffects(planned.batch),
    }),
    apply: async (consent) => {
      if (planned === null) throw new CommsError('UNEXPECTED', 'the label was changed before it was planned');
      const { batch, steps } = planned;
      // With what waits, what only adds goes in the same write: written already at the prepare, it changes nothing.
      const writing = batch.waits.length > 0 ? [...batch.atOnce, ...batch.waits] : batch.atOnce;
      const config = await core.config.load();
      const moves =
        canonical(stored(config)) !==
        canonical(
          stored(
            composed(
              config,
              writing.map((each) => each.unit),
            ),
          ),
        );
      const written = moves ? await writeUnits(core, writing, consent, surface) : config;
      return {
        change: 'apply',
        changed: moves || steps.some((step) => step.changes),
        steps,
        ...reportOf(written),
      };
    },
  };
}
