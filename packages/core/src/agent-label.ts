/**
 * Labelling what an agent sends (design 2026-10-15-agent-label): the phrase `<name> (<word>)` — led by an emoji when
 * one is set, and without the name where Slack shows it already (L7, L8) — who a message appears to come from, and
 * which setting changes loosen that. Pure: nothing here reads the configuration or talks to a channel, so every channel
 * decides the same way from the same settings.
 */
import { isDangerous } from './chars.ts';
import { CommsError } from './errors.ts';

/** L2: the words a label may use, exactly as written. Adding one is a code change with its own review. */
export const AGENT_LABEL_WORDS: readonly ['agent', 'assistant', 'twin', 'minion', 'bot', 'fake', 'AI'] = Object.freeze([
  'agent',
  'assistant',
  'twin',
  'minion',
  'bot',
  'fake',
  'AI',
] as const);
export type AgentLabelWord = (typeof AGENT_LABEL_WORDS)[number];
export const DEFAULT_AGENT_LABEL_WORD: AgentLabelWord = 'agent';

/** L3: `agent` is labelled; `me` goes out as the person, unlabelled. */
export type MessageIdentity = 'agent' | 'me';

/** L4: the kinds of act a rule may name. Slack posts, replies, reacts, edits and shares files; mail sends and replies. */
export const ACT_KINDS: readonly ['post', 'reply', 'reaction', 'edit', 'file', 'send'] = Object.freeze([
  'post',
  'reply',
  'reaction',
  'edit',
  'file',
  'send',
] as const);
export type ActKind = (typeof ACT_KINDS)[number];

/**
 * L4's conversation grammar, which the behaviour rules (design 2026-10-19-agent-behaviour-rules, B3) take as well: a
 * Slack channel or DM (`C…`, `G…`, `D…`), or a person (`U…`, or `W…` on Enterprise Grid)…
 */
export const SLACK_CONVERSATION_PATTERN: RegExp = /^[CGDUW][A-Z0-9]{2,}$/u;
/** …or an address, or `@domain` for every address there. */
export const MAIL_CONVERSATION_PATTERN: RegExp = /^(?:[^\s@<>(),;:"\\]+)?@[^\s@<>(),;:"\\]+$/u;

/** L4: a rule names an account, optionally a conversation and kinds, and gives the identity. */
export interface AgentLabelRule {
  readonly account: string;
  /**
   * The account's stable id (`ibx_…`, `acc_…`) when the rule was added. A rule that carries one matches only that
   * account, so an account connected later under a removed account's name never inherits its rules.
   */
  readonly accountId?: string;
  /** Slack: a channel or DM id (`C…`, `G…`, `D…`) or a person (`U…`). Mail: an address or `@domain`. */
  readonly conversation?: string;
  readonly kinds?: readonly ActKind[];
  readonly as: MessageIdentity;
}

/**
 * How an `agent` act looks in one Slack workspace (the owner's decision, 2026-10-17): `app`, the default, posts as the
 * app where S2 says it can, with Slack's APP tag, and labelled as the person elsewhere; `labelled` posts every one as
 * the person, labelled as S3's fallback is, even where the app could post. Slack's APP tag cannot be hidden or renamed,
 * so this is the person's choice between that tag and words in the message.
 */
export const SLACK_STYLES: readonly ['app', 'labelled'] = Object.freeze(['app', 'labelled'] as const);
export type SlackStyle = (typeof SLACK_STYLES)[number];
export const DEFAULT_SLACK_STYLE: SlackStyle = 'app';

/** L5: `config.json`'s `agentLabel`. Every field may be absent: absent means the word `agent` and no rules. */
export interface AgentLabelSettings {
  readonly word?: AgentLabelWord;
  readonly name?: string;
  readonly rules?: readonly AgentLabelRule[];
  /** S4: a Slack account id's agent emoji, `:name:`. */
  readonly slackIcons?: Readonly<Record<string, string>>;
  /** A Slack account id's style; a workspace with none is `app`. */
  readonly slackStyles?: Readonly<Record<string, SlackStyle>>;
  /** L7 (2026-11-16): one emoji that leads the phrase, `🤖 Jo Example (agent)`, on every channel; absent for none. */
  readonly icon?: string;
  /**
   * L8 (2026-11-16): a Slack account id whose posts made as the person leave the name out of the label — Slack shows
   * it beside them already — so the label is the icon and the word only. Only `false` is kept: absent repeats the name.
   */
  readonly repeatName?: Readonly<Record<string, false>>;
  /**
   * L9 (2026-11-17): which parts of the label show by default — the name, the word, the icon. A part left out is on.
   */
  readonly show?: LabelPartSwitches;
  /**
   * L9: one account's own label, by its stable id: each part's switch and its own value — a name, a word, an icon. What
   * an account leaves out follows the defaults, part by part. Kept by id, as `slackIcons` is, so it follows a rename and
   * never reaches another account.
   */
  readonly accounts?: Readonly<Record<string, LabelAccountSettings>>;
}

/** L9: the three parts of the label a person may switch off. */
export const LABEL_PARTS: readonly ['name', 'word', 'icon'] = Object.freeze(['name', 'word', 'icon'] as const);
export type LabelPart = (typeof LABEL_PARTS)[number];
/** L9: which parts show by default, as stored: a part left out is on. */
export type LabelPartSwitches = { readonly [P in LabelPart]?: boolean };
/** L9: which parts show for one account, each settled. */
export type LabelShow = { readonly [P in LabelPart]: boolean };
/** L9: one part of one account's label, as stored — whether it shows, and its own value. Each left out follows the defaults. */
export interface LabelAccountPart<V extends string = string> {
  readonly on?: boolean;
  readonly value?: V;
}
/** L9: one account's own label: the name, the word and the icon, each with its switch and its own value. */
export interface LabelAccountSettings {
  readonly name?: LabelAccountPart;
  readonly word?: LabelAccountPart<AgentLabelWord>;
  readonly icon?: LabelAccountPart;
}

/** What a channel knows about one act when it asks who it appears to come from. */
export interface IdentityQuery {
  readonly account: string;
  /** The account's stable id. A rule that recorded an id matches only a query that carries the same one. */
  readonly accountId?: string | undefined;
  readonly kind: ActKind;
  /** L3 step 1: what the person told the agent, passed to the prepare as `as`. */
  readonly requested?: MessageIdentity | undefined;
  /**
   * The account's platform (`slack`, `gmail`, `resend`): where a Slack account's own emoji counts as its icon (L9). Left
   * out, only the default icon does.
   */
  readonly platform?: string | undefined;
  readonly slack?: { readonly channel: string; readonly dmWith?: string | undefined } | undefined;
  readonly mail?: { readonly recipients: readonly string[] } | undefined;
}

export interface IdentityDecision {
  readonly identity: MessageIdentity;
  /**
   * What decided it: the message's `as`, a rule, the default — or `switches` (L9), an `agent` act on an account whose
   * label shows neither the word nor an icon, which goes out as the person, unlabelled.
   */
  readonly source: 'message' | 'rule' | 'default' | 'switches';
  readonly rule?: AgentLabelRule;
}

/** L2's characters a name may not hold: parentheses would fake a second label, the rest break an address header. */
const FORBIDDEN_NAME_CHARACTERS = /[()<>"@,;:\\]/u;

export function isAgentLabelWord(value: unknown): value is AgentLabelWord {
  return typeof value === 'string' && (AGENT_LABEL_WORDS as readonly string[]).includes(value);
}

export function isSlackStyle(value: unknown): value is SlackStyle {
  return typeof value === 'string' && (SLACK_STYLES as readonly string[]).includes(value);
}

/** A Slack workspace's style, by its account id: `app` unless `labelled` is recorded for it. */
export function slackStyleOf(settings: AgentLabelSettings | undefined, accountId: string): SlackStyle {
  const styles = settings?.slackStyles;
  return styles !== undefined && Object.hasOwn(styles, accountId) && styles[accountId] === 'labelled'
    ? 'labelled'
    : DEFAULT_SLACK_STYLE;
}

/** A Slack user id, as a bot user's is recorded: `U…`, or `W…` on Enterprise Grid. */
const SLACK_BOT_USER = /^[UW][A-Z0-9]{2,39}$/;

/** The bot user a Slack workspace's agent app posts as, from its account record, or undefined when none is recorded. */
export function slackBotUserIdOf(account: unknown): string | undefined {
  const value = (account as { botUserId?: unknown } | undefined)?.botUserId;
  return typeof value === 'string' && SLACK_BOT_USER.test(value) ? value : undefined;
}

/**
 * Why a Slack workspace with no app route takes the labelled fallback: one signed in before the agent app or connected
 * by an organisation with none, or one connected to read. Fixed strings: Slack binds them into an approval.
 */
export function slackNoAppReason(mode: string | undefined): string {
  return mode === 'send'
    ? "this workspace's app has no bot token on this machine yet"
    : 'this workspace is connected to read';
}

/** Why a workspace whose app's bot token Slack refused takes the fallback (CUE-493), until another is pasted. */
export const SLACK_REVOKED_APP_REASON = "this workspace's app token was revoked, and no new one is on this machine yet";

/**
 * Whether a Slack workspace's agent app can act from this machine, read from its account record as Slack's gate reads
 * it (design 2026-10-15 S1 and S2): in `send` mode with the app's bot user recorded, it posts and reacts as the app
 * where it can; otherwise every agent act goes out as the person — labelled when it has words — for the reason given.
 *
 * One reading, for the gate that routes an act and the label report that says how it will look: two readings would let
 * the report promise the app where the route never takes it. A token recorded and then unreadable from the keychain is
 * not seen here; the route says so at the act.
 */
export function slackAgentAppOf(account: unknown): { readonly botUserId: string } | { readonly reason: string } {
  const record = (typeof account === 'object' && account !== null ? account : {}) as {
    mode?: unknown;
    tier?: unknown;
    appTokenRevoked?: unknown;
  };
  const mode =
    typeof record.mode === 'string' ? record.mode : typeof record.tier === 'string' ? record.tier : undefined;
  const botUserId = mode === 'send' ? slackBotUserIdOf(account) : undefined;
  if (botUserId !== undefined) return { botUserId };
  const revoked = record.appTokenRevoked as { at?: unknown } | undefined;
  const wasRevoked = typeof revoked?.at === 'string' && Number.isFinite(Date.parse(revoked.at));
  return { reason: mode === 'send' && wasRevoked ? SLACK_REVOKED_APP_REASON : slackNoAppReason(mode) };
}

/** Why a name cannot be labelled, or undefined when it can. */
function nameProblem(name: string): string | undefined {
  if (name.length === 0) return 'the name is empty';
  if (name.trim() !== name) return 'the name starts or ends with a space';
  if (FORBIDDEN_NAME_CHARACTERS.test(name)) return 'the name holds a parenthesis or one of <>"@,;:\\';
  // A tab or a line break is a control character too, though the shared table lets text keep them: a name has none.
  if (/[\t\n\v\f\r\u0085\u2028\u2029]/u.test(name)) return 'the name holds a tab or a line break';
  for (const char of name)
    if (isDangerous(char.codePointAt(0) ?? 0)) return 'the name holds a hidden or control character';
  return undefined;
}

/** VS16, which asks for an emoji's colour form, and ZWJ, which joins emoji into one: the only joiners an icon holds. */
const EMOJI_JOINERS: ReadonlySet<number> = new Set([0xfe0f, 0x200d]);
/** One pictograph, in its colour form or not, with a skin tone or not. */
const ICON_ELEMENT = '\\p{Extended_Pictographic}\\u{FE0F}?[\\u{1F3FB}-\\u{1F3FF}]?';
/** L7: one pictograph, or several joined by ZWJ into one emoji — `🤖`, `❤️`, `👩🏽‍💻`, `🏳️‍🌈`. */
const ICON_PATTERN = new RegExp(`^${ICON_ELEMENT}(?:\\u{200D}${ICON_ELEMENT})*$`, 'u');
/** The longest emoji an icon may be, in code points: a ZWJ sequence of two people with skin tones is ten. */
const ICON_CODE_POINTS = 12;

/**
 * Why a value cannot be the label's icon, or undefined when it can (L7). It is exactly one emoji: one grapheme cluster
 * of `\p{Extended_Pictographic}`, each with an optional VS16 and skin tone, joined by ZWJ — no letter, digit, space,
 * flag, keycap, tag, or hidden or control character but those two joiners (the core's `isDangerous`), and no code
 * point this release does not know, which nobody could see.
 */
export function labelIconProblem(value: unknown): string | undefined {
  if (typeof value !== 'string' || value === '') return 'the icon is empty';
  const points = [...value];
  if (points.length > ICON_CODE_POINTS) return 'the icon is longer than one emoji';
  for (const char of points) {
    const code = char.codePointAt(0) ?? 0;
    if (!EMOJI_JOINERS.has(code) && isDangerous(code)) return 'the icon holds a hidden or control character';
  }
  if (/\p{Cn}/u.test(value)) return 'the icon holds a character this release does not know';
  if (!ICON_PATTERN.test(value)) return 'the icon is not one emoji';
  if ([...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(value)].length !== 1) {
    return 'the icon is not one emoji';
  }
  return undefined;
}

/**
 * Whether an icon shows as an emoji wherever it is read (L9, after review): its first character draws as one by itself
 * (`\p{Emoji_Presentation}`), or asks to with VS16. A symbol such as ™, ©, ✔ or ↔ can draw as plain text, where it marks
 * nothing; an emoji by its Slack name is the workspace's image, not this check's.
 */
export function iconShowsAsEmoji(icon: string): boolean {
  const [first, second] = [...icon];
  return first !== undefined && (/^\p{Emoji_Presentation}$/u.test(first) || second === '\u{FE0F}');
}

/**
 * Why a value cannot be set as an icon from now on, or undefined when it can (L9, after review): one emoji, as
 * `labelIconProblem` reads one, that also shows as an emoji (`iconShowsAsEmoji`). An icon stored before this keeps being
 * read, and leads the label while the word is on.
 */
export function newLabelIconProblem(value: unknown): string | undefined {
  const problem = labelIconProblem(value);
  if (problem !== undefined) return problem;
  return iconShowsAsEmoji(value as string)
    ? undefined
    : 'the icon is a symbol that can show as plain text, not as an emoji';
}

/**
 * Whether an icon alone marks a label (L9, after review): with the word off, only an icon that shows as an emoji does.
 * An emoji by its Slack name does not — its image is the workspace's to change — nor does a symbol that reads as text.
 */
export function iconMarksAlone(icon: string | undefined): boolean {
  return (
    icon !== undefined && !SLACK_EMOJI_NAME.test(icon) && labelIconProblem(icon) === undefined && iconShowsAsEmoji(icon)
  );
}

/** Whether a value is one emoji the label can lead with (L7). */
export function isLabelIcon(value: unknown): value is string {
  return labelIconProblem(value) === undefined;
}

/** How a phrase looks beyond the name and the word (L7, L9). */
export interface LabelLook {
  /**
   * What leads it: one emoji, `🤖 Jo Example (agent)` — or, in the words of a Slack message only, where Slack draws it,
   * a Slack account's own emoji by its name, `:jo-agent:` (L9).
   */
  readonly icon?: string | undefined;
  /**
   * L9: the label's mark is beside these words, not in them — an app post's `username`, beside Slack's APP tag and the
   * account's emoji as its picture — so the words may be the name alone. Never empty.
   */
  readonly markBeside?: boolean | undefined;
}

/** A Slack emoji by its name, `:jo-agent:`, as `slackIcons` holds one. */
const SLACK_EMOJI_NAME = /^:[a-z0-9_+'-]{1,100}:$/u;

/**
 * L1: `<name> (<word>)`, refused rather than cut short when it does not fit `limit` characters — the one function every
 * channel makes its label with.
 *
 * L7: with an icon, it leads the phrase — `🤖 <name> (<word>)` — and counts toward the limit, so a name that fitted may
 * no longer: refused, never cut. A name that already begins with the icon is not given it twice, as one that already
 * ends with the word is not labelled twice.
 *
 * L8, L9: `name` null is the label with no name — `🤖 (<word>)`, or `(<word>)` with no icon. `word` null is the label
 * with no word — `🤖 <name>`, or `🤖` alone. A label keeps the word or the icon: one with neither is refused, since it
 * would read as the person's own words — unless its mark is beside it (`markBeside`), and then it is the name alone.
 */
export function labelPhrase(
  name: string | null,
  word: AgentLabelWord | null,
  limit: number,
  look: LabelLook = {},
): string {
  const { icon } = look;
  if (icon !== undefined && !SLACK_EMOJI_NAME.test(icon)) {
    const problem = labelIconProblem(icon);
    if (problem !== undefined) throw new CommsError('USAGE', `the label cannot be made: ${problem}`);
  }
  if (word !== null && !isAgentLabelWord(word)) {
    throw new CommsError('USAGE', `the label cannot be made: ${JSON.stringify(word)} is not one of the label's words`);
  }
  if (word === null && !iconMarksAlone(icon) && look.markBeside !== true) {
    throw new CommsError(
      'USAGE',
      'the label cannot be made: it shows neither the word nor an icon that marks it alone',
      {
        hint: 'Turn the word or the icon back on with `label show word on` or `label show icon on`, or set an icon with `label --icon`.',
        details: { reason: 'label-unmarked' },
      },
    );
  }
  const suffix = word === null ? '' : ` (${word})`;
  let phrase: string;
  if (name === null) {
    phrase = [...(icon === undefined ? [] : [icon]), ...(word === null ? [] : [`(${word})`])].join(' ');
  } else {
    const bare = suffix !== '' && name.endsWith(suffix) ? name.slice(0, -suffix.length) : name;
    const problem = nameProblem(bare);
    if (problem !== undefined) throw new CommsError('USAGE', `the label cannot be made: ${problem}`);
    // With the word off the icon always leads, even a name that begins with it: the label differs from the name.
    const led = icon === undefined || (word !== null && bare.startsWith(`${icon} `)) ? bare : `${icon} ${bare}`;
    phrase = `${led}${suffix}`;
  }
  if (phrase === '') {
    throw new CommsError('USAGE', 'the label cannot be made: it would show nothing — no name, no word and no icon', {
      hint: 'Turn the name or the word back on with `label show name on` or `label show word on`.',
      details: { reason: 'label-empty' },
    });
  }
  if ([...phrase].length > limit)
    throw new CommsError('USAGE', `the label "${phrase}" is longer than this platform's ${limit} characters`, {
      hint:
        icon === undefined
          ? 'Set a shorter name with `label name`.'
          : 'Set a shorter name with `label name`, or take the icon away with `label --icon none`.',
    });
  return phrase;
}

/** L9: one account's own label as read, or none. */
function ownLabel(
  settings: AgentLabelSettings | undefined,
  accountId: string | undefined,
): LabelAccountSettings | undefined {
  const accounts = settings?.accounts;
  return accountId !== undefined && accounts !== undefined && Object.hasOwn(accounts, accountId)
    ? accounts[accountId]
    : undefined;
}

/**
 * L9: which parts of the label show for one account — its own switch, else the default's, else on. A Slack workspace
 * whose name was left out before L9 (`repeatName`, L8) reads as its name off, until its own `name` switch says else;
 * that switch was Slack's alone, so it is read for a Slack workspace only, and mail never reads it (L8).
 */
export function labelShowOf(
  settings: AgentLabelSettings | undefined,
  accountId: string | undefined,
  platform?: string | undefined,
): LabelShow {
  const own = ownLabel(settings, accountId);
  const legacy = settings?.repeatName;
  const nameLeftOut =
    platform === 'slack' &&
    accountId !== undefined &&
    legacy !== undefined &&
    Object.hasOwn(legacy, accountId) &&
    legacy[accountId] === false;
  const part = (which: LabelPart): boolean =>
    own?.[which]?.on ?? (which === 'name' && nameLeftOut ? false : undefined) ?? settings?.show?.[which] ?? true;
  return { name: part('name'), word: part('word'), icon: part('icon') };
}

/** L9: one account's values in force, shown or not: each its own where it has one, else the default's. */
export interface LabelValues {
  /** The account's own name, else the name setting; undefined where neither is set, and the channel's own name is used. */
  readonly name: string | undefined;
  /** Whether `name` is the account's own, which leads over the channel's own name for the person. */
  readonly ownName: boolean;
  readonly word: AgentLabelWord;
  /**
   * What leads the words: the account's own icon, else — for a Slack workspace — its emoji from before L9
   * (`slackIcons`), else the default icon (L7); undefined where none is set.
   */
  readonly icon: string | undefined;
}

/**
 * L9: one account's values in force. Read without a platform, a Slack workspace's emoji from before L9 is not read: the
 * classifier judges `slackIcons` on its own, as it always has.
 */
export function labelValuesOf(
  settings: AgentLabelSettings | undefined,
  accountId: string | undefined,
  platform?: string | undefined,
): LabelValues {
  const own = ownLabel(settings, accountId);
  const legacyEmoji =
    platform === 'slack' &&
    accountId !== undefined &&
    settings?.slackIcons !== undefined &&
    Object.hasOwn(settings.slackIcons, accountId)
      ? settings.slackIcons[accountId]
      : undefined;
  // A Slack emoji by its name draws only in Slack's words: on any other channel it is no icon of the account's own.
  const ownIcon = own?.icon?.value;
  const icon =
    ownIcon !== undefined && SLACK_EMOJI_NAME.test(ownIcon) && platform !== undefined && platform !== 'slack'
      ? undefined
      : ownIcon;
  return {
    name: own?.name?.value ?? settings?.name,
    ownName: own?.name?.value !== undefined,
    word: own?.word?.value ?? settings?.word ?? DEFAULT_AGENT_LABEL_WORD,
    icon: icon ?? legacyEmoji ?? settings?.icon,
  };
}

/** L9: how one account's label looks, from the switches and the values in force. */
export interface AccountLabelLook {
  readonly show: LabelShow;
  /**
   * The account's own name, which leads over the channel's own name for the person; undefined where it has none, and
   * the channel's own name is used, else the name setting (L1).
   */
  readonly name: string | undefined;
  /** The word, or null when it is off. */
  readonly word: AgentLabelWord | null;
  /**
   * What leads the words, or undefined when the icon is off or none is set: the account's own icon, a Slack account's
   * emoji from before L9 (`slackIcons`), else the default icon (L7).
   */
  readonly icon: string | undefined;
  /** False when the label shows neither the word nor an icon: every agent act there goes out as the person. */
  readonly labelled: boolean;
}

/** L9: the look of one account's label: what `labelPhrase` is given for it on every channel. */
export function accountLabelLook(
  settings: AgentLabelSettings | undefined,
  account: { readonly id?: string | undefined; readonly platform?: string | undefined },
): AccountLabelLook {
  const show = labelShowOf(settings, account.id, account.platform);
  const values = labelValuesOf(settings, account.id, account.platform);
  const word = show.word ? values.word : null;
  const icon = show.icon ? values.icon : undefined;
  return {
    show,
    name: values.ownName ? values.name : undefined,
    word,
    icon,
    labelled: word !== null || iconMarksAlone(icon),
  };
}

/**
 * L8, L9: whether a Slack workspace's label carries the name — yes unless its `name` switch, or the default's, is off.
 * Before L9 this was its `repeatName` alone, which still reads as its name off.
 */
export function repeatsName(settings: AgentLabelSettings | undefined, accountId: string): boolean {
  return labelShowOf(settings, accountId, 'slack').name;
}

/** S3: the context line above a labelled fallback message. */
export function fallbackLabelLine(phrase: string): string {
  return `Sent by ${phrase}`;
}

/** S3: what a labelled fallback's `text` begins with, so its notification carries the label too. */
export function fallbackTextPrefix(phrase: string): string {
  return `${phrase}: `;
}

/** Every label word, each escaped for a pattern, as one alternation. */
const LABEL_WORDS_PATTERN = AGENT_LABEL_WORDS.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
/**
 * `<name> (<word>)`: a name holds no parenthesis or line break (`nameProblem`), so the first `(` is the word's. An icon
 * before the name is part of what comes before it (L7), and a label with no name — `🤖 (<word>)`, or `(<word>)` alone
 * (L8) — is one too.
 */
const LABEL_PATTERN = `(?:[^()\\n]{1,160} )?\\((?:${LABEL_WORDS_PATTERN})\\)`;
/**
 * L9: a label with no word — one emoji, or a Slack emoji by its name, then the name or nothing: `🤖 Jo Example`, `🤖`,
 * `:jo-agent: Jo Example`. A name holds no colon (`nameProblem`), so the first `: ` after it ends the label.
 */
const ICON_LABEL_PATTERN = `(?:${ICON_ELEMENT}(?:\\u{200D}${ICON_ELEMENT})*|:[a-z0-9_+'-]{1,100}:)(?: [^()\\n:]{1,160})?`;
/** What a labelled fallback's text begins with (`fallbackTextPrefix`), or one with no words (`fallbackLabelLine`). */
const LABELLED_START = new RegExp(
  `^\\s*(?:(?:${LABEL_PATTERN}|${ICON_LABEL_PATTERN}): |Sent by (?:${LABEL_PATTERN}|${ICON_LABEL_PATTERN})(?:$|\\s))`,
  'iu',
);

/**
 * Whether `text` begins as a labelled fallback's does — `<name> (<word>): `, or `Sent by <name> (<word>)` for one with
 * no words — for any of the label words, in any case (design 2026-10-19-standing-approvals, S4, the lead's call after
 * review). Such a message was posted as a person by an agent, this product's or another person's: never the person's
 * own words, and never another person's to acknowledge. `&amp;` is how Slack writes a name's `&`, and passes.
 *
 * L9: a label with no word is one too — `🤖 <name>: `, `🤖: `, `:jo-agent: <name>: `. So is a person's own message that
 * begins with one emoji and a colon after a few words: read as made by a machine, it is only acknowledged less.
 */
export function beginsAsAgentLabelled(text: string): boolean {
  return LABELLED_START.test(text);
}

/** L3's sentence for an unlabelled message, the first line of its preview. */
export const UNLABELLED_PREVIEW_LINE = 'Sent as you, with no label: it will look as if you wrote it yourself';

function addressMatches(pattern: string, address: string): boolean {
  const want = pattern.toLowerCase();
  const got = address.toLowerCase();
  return want.startsWith('@') ? got.endsWith(want) && got.indexOf('@') === got.length - want.length : got === want;
}

function ruleMatches(rule: AgentLabelRule, query: IdentityQuery): boolean {
  if (rule.account !== query.account) return false;
  if (rule.accountId !== undefined && rule.accountId !== query.accountId) return false;
  if (rule.kinds !== undefined && !rule.kinds.includes(query.kind)) return false;
  if (rule.conversation === undefined) return true;
  if (query.slack !== undefined)
    return rule.conversation === query.slack.channel || rule.conversation === query.slack.dmWith;
  if (query.mail !== undefined) {
    const conversation = rule.conversation;
    return (
      query.mail.recipients.length > 0 &&
      query.mail.recipients.every((address) => addressMatches(conversation, address))
    );
  }
  return false;
}

/** L4: conversation and kinds, then conversation, then kinds, then the bare account rule. */
function specificity(rule: AgentLabelRule): number {
  return (rule.conversation === undefined ? 0 : 2) + (rule.kinds === undefined ? 0 : 1);
}

/**
 * L3: the message, then the most specific matching rule (`agent` winning a tie), then the default `agent`.
 *
 * L9: an account whose label shows neither the word nor an icon has no label to give: there, what a rule or the default
 * makes `agent` goes out as the person, unlabelled — `me`, from `switches` — and its preview says so. A message that
 * asks for `agent` there is refused: the person asked for this one to be labelled, and it cannot be.
 */
export function resolveIdentity(settings: AgentLabelSettings | undefined, query: IdentityQuery): IdentityDecision {
  const labelled = accountLabelLook(settings, { id: query.accountId, platform: query.platform }).labelled;
  if (query.requested === 'agent' && !labelled) {
    throw new CommsError(
      'USAGE',
      `${query.account}'s label shows neither the word nor an icon, so this message cannot be labelled as your agent's`,
      {
        hint: `Turn the word or the icon back on for it with \`label show word on --account ${query.account}\`, or send it as you with as: "me" if the person said so.`,
        details: { reason: 'label-switched-off' },
      },
    );
  }
  if (query.requested !== undefined) return { identity: query.requested, source: 'message' };
  let best: AgentLabelRule | undefined;
  for (const rule of settings?.rules ?? []) {
    if (!ruleMatches(rule, query)) continue;
    if (
      best === undefined ||
      specificity(rule) > specificity(best) ||
      (specificity(rule) === specificity(best) && rule.as === 'agent')
    )
      best = rule;
  }
  const decided: IdentityDecision =
    best === undefined ? { identity: 'agent', source: 'default' } : { identity: best.as, source: 'rule', rule: best };
  if (decided.identity === 'agent' && !labelled) {
    return { identity: 'me', source: 'switches', ...(decided.rule ? { rule: decided.rule } : {}) };
  }
  return decided;
}

export interface AgentLabelLoosening {
  readonly path:
    | 'agentLabel.word'
    | 'agentLabel.name'
    | 'agentLabel.rules'
    | 'agentLabel.slackIcons'
    | 'agentLabel.slackStyles'
    | 'agentLabel.icon'
    | 'agentLabel.show'
    | 'agentLabel.accounts';
  readonly was: unknown;
  readonly now: unknown;
}

const ruleKey = (rule: AgentLabelRule): string =>
  JSON.stringify([
    rule.account,
    rule.accountId ?? null,
    rule.conversation ?? null,
    rule.kinds === undefined ? null : [...rule.kinds].sort(),
    rule.as,
  ]);

/**
 * L5: the changes that need the person's confirmation — anything that could leave a message unlabelled or change how
 * the label looks. Adding an `agent` rule or removing a `me` rule tightens, and is not listed. A Slack workspace moved
 * from `app` to `labelled` trades Slack's own APP tag, which no one can fake, for words in the message, so it waits;
 * moved back to `app`, it tightens. Its values are each moved workspace's style, before and after.
 *
 * The icon and the name once (L7, L8; the owner's decision, 2026-11-16), judged as the word is — by the values in
 * force, so writing down what is already so changes nothing — with one difference the owner chose: a change that only
 * adds to the label applies at once. An icon added where there was none keeps the name and the word and adds a mark,
 * so it tightens; one taken away, or changed for another, changes how the label looks, as a new word does, and waits.
 *
 * The parts' switches (L9, 2026-11-17), judged by the switches in force on each side, for the defaults and for each
 * account that has its own: turning the word or the icon off waits, since it takes a mark away — an account left with
 * neither goes out as the person, unlabelled. So does an account set back to follow defaults whose word or icon is off.
 * Turning one on, and the name on or off, applies at once: the name is never the mark. The switch is judged, not the
 * icon behind it, so an icon switched off while none is set still waits. The name once (L8, `repeatName`) is the name's
 * switch for a Slack workspace, read so, and judged as the name is. Values: each moved part, `on` or `off`.
 */
export function classifyAgentLabelChange(
  before: AgentLabelSettings | undefined,
  after: AgentLabelSettings | undefined,
  /**
   * The ids of the Slack workspaces connected on either side (L9, after review): where the app posts, the name is the
   * only word that says whose agent it is, so the name switched off there waits. Left out, none is known.
   */
  slackAccounts: Iterable<string> = [],
): AgentLabelLoosening[] {
  const changes: AgentLabelLoosening[] = [];
  const wordBefore = before?.word ?? DEFAULT_AGENT_LABEL_WORD;
  const wordAfter = after?.word ?? DEFAULT_AGENT_LABEL_WORD;
  if (wordBefore !== wordAfter) changes.push({ path: 'agentLabel.word', was: wordBefore, now: wordAfter });
  if ((before?.name ?? null) !== (after?.name ?? null))
    changes.push({ path: 'agentLabel.name', was: before?.name, now: after?.name });
  const rulesBefore = new Map((before?.rules ?? []).map((rule) => [ruleKey(rule), rule] as const));
  const rulesAfter = new Map((after?.rules ?? []).map((rule) => [ruleKey(rule), rule] as const));
  const meAdded = [...rulesAfter].some(([key, rule]) => rule.as === 'me' && !rulesBefore.has(key));
  const agentRemoved = [...rulesBefore].some(([key, rule]) => rule.as === 'agent' && !rulesAfter.has(key));
  if (meAdded || agentRemoved)
    changes.push({ path: 'agentLabel.rules', was: before?.rules ?? [], now: after?.rules ?? [] });
  if (JSON.stringify(sorted(before?.slackIcons)) !== JSON.stringify(sorted(after?.slackIcons)))
    changes.push({ path: 'agentLabel.slackIcons', was: before?.slackIcons ?? {}, now: after?.slackIcons ?? {} });
  const slack = new Set(slackAccounts);
  const styled = [...new Set([...Object.keys(before?.slackStyles ?? {}), ...Object.keys(after?.slackStyles ?? {})])]
    .filter((id) => slackStyleOf(before, id) !== slackStyleOf(after, id))
    .sort();
  // Back to the app with its name off (after review): the app's posts would then carry no word of whose agent it is.
  if (
    styled.some(
      (id) => slackStyleOf(after, id) === 'labelled' || (slack.has(id) && !labelShowOf(after, id, 'slack').name),
    )
  ) {
    changes.push({
      path: 'agentLabel.slackStyles',
      was: Object.fromEntries(styled.map((id) => [id, slackStyleOf(before, id)])),
      now: Object.fromEntries(styled.map((id) => [id, slackStyleOf(after, id)])),
    });
  }
  if (before?.icon !== undefined && before.icon !== after?.icon) {
    changes.push({ path: 'agentLabel.icon', was: before.icon, now: after?.icon });
  }
  const defaults = movedParts(labelShowOf(before, undefined), labelShowOf(after, undefined));
  if (defaults.marksOff) changes.push({ path: 'agentLabel.show', was: defaults.was, now: defaults.now });
  const pictured = [...Object.keys(before?.slackIcons ?? {}), ...Object.keys(after?.slackIcons ?? {})];
  const own = new Set([...Object.keys(before?.accounts ?? {}), ...Object.keys(after?.accounts ?? {}), ...pictured]);
  const moved = [...own]
    .sort()
    .map((id) => [id, movedAccount(before, after, id, slack.has(id))] as const)
    .filter(([, account]) => account.was.length > 0);
  // A Slack workspace with nothing of its own follows the defaults: only its name, the app post's attribution, is its.
  for (const id of [...slack].filter((each) => !own.has(each)).sort()) {
    if (nameLeavesAppPosts(before, after, id)) moved.push([id, { loosens: true, was: ['name on'], now: ['name off'] }]);
  }
  if (moved.some(([, account]) => account.loosens)) {
    changes.push({
      path: 'agentLabel.accounts',
      was: Object.fromEntries(moved.map(([id, account]) => [id, account.was.join(', ')])),
      now: Object.fromEntries(moved.map(([id, account]) => [id, account.now.join(', ')])),
    });
  }
  return changes;
}

/**
 * L9: what moves for one account, by the switches and the values in force on each side — so an account set back to
 * the defaults is judged by what it then shows. It loosens when the word or the icon goes off, when the name or the word
 * changes, or when the icon is taken away or changed; an icon where there was none, and any part on, only add. Each
 * moved thing in words, `word off`, `the word is twin`, before and after.
 */
function movedAccount(
  before: AgentLabelSettings | undefined,
  after: AgentLabelSettings | undefined,
  id: string,
  slack: boolean,
): { loosens: boolean; was: string[]; now: string[] } {
  // A Slack workspace's name once before L9 is its name's switch; read so for one known to be Slack.
  const platform = slack ? 'slack' : undefined;
  const [showFrom, showTo] = [labelShowOf(before, id, platform), labelShowOf(after, id, platform)];
  const switches = movedParts(showFrom, showTo);
  // Read as a Slack workspace's are, its emoji from before L9 included: an icon of its own that takes that emoji's place
  // changes the icon. The strictest reading, for an account of any channel.
  const [from, to] = [labelValuesOf(before, id, 'slack'), labelValuesOf(after, id, 'slack')];
  const was = Object.entries(switches.was).map(([part, value]) => `${part} ${value}`);
  const now = Object.entries(switches.now).map(([part, value]) => `${part} ${value}`);
  const said = (value: string | undefined) => value ?? 'not set';
  // An icon that moved only with the workspace's emoji from before L9 is that setting's change, judged on its own.
  const legacy = (settings: AgentLabelSettings | undefined) =>
    settings?.slackIcons !== undefined && Object.hasOwn(settings.slackIcons, id) ? settings.slackIcons[id] : undefined;
  const ownIcon = (settings: AgentLabelSettings | undefined) =>
    settings?.accounts !== undefined && Object.hasOwn(settings.accounts, id)
      ? settings.accounts[id]?.icon?.value
      : undefined;
  const byLegacy = legacy(before) !== legacy(after) && ownIcon(before) === ownIcon(after);
  for (const part of LABEL_PARTS) {
    if (from[part] === to[part] || (part === 'icon' && byLegacy)) continue;
    was.push(`the ${part} is ${said(from[part])}`);
    now.push(`the ${part} is ${said(to[part])}`);
  }
  const iconTo = byLegacy ? from.icon : to.icon;
  /*
   * After review: an emoji by its Slack name is the app post's picture, so any change to one — set, changed, taken away,
   * or switched on or off — waits, as `slackIcons` always has. The name is the only word an app post's readers see of
   * whose agent it is, so a Slack workspace whose agent posts as the app (`app` style) waits for its name off. And an
   * account that stops being marked — the word off and no icon that marks alone (`iconMarksAlone`) — waits.
   */
  const picture = (show: LabelShow, icon: string | undefined) =>
    show.icon && icon !== undefined && SLACK_EMOJI_NAME.test(icon) ? icon : undefined;
  const named = (icon: string | undefined) => icon !== undefined && SLACK_EMOJI_NAME.test(icon);
  const marked = (show: LabelShow, icon: string | undefined) => show.word || (show.icon && iconMarksAlone(icon));
  const loosens =
    switches.marksOff ||
    from.name !== to.name ||
    from.word !== to.word ||
    (from.icon !== undefined && from.icon !== iconTo) ||
    (from.icon !== iconTo && (named(from.icon) || named(iconTo))) ||
    picture(showFrom, from.icon) !== picture(showTo, iconTo) ||
    (slack && nameLeavesAppPosts(before, after, id)) ||
    (marked(showFrom, from.icon) && !marked(showTo, iconTo));
  return { loosens, was, now };
}

/**
 * After review: whether a Slack workspace's name goes off where its agent posts as the app (`app` style) — the only word
 * an app post's readers see of whose agent it is.
 */
function nameLeavesAppPosts(
  before: AgentLabelSettings | undefined,
  after: AgentLabelSettings | undefined,
  id: string,
): boolean {
  return (
    labelShowOf(before, id, 'slack').name && !labelShowOf(after, id, 'slack').name && slackStyleOf(after, id) === 'app'
  );
}

/** The parts two sets of switches differ in, each `on` or `off`, and whether the word or the icon went off (L9). */
function movedParts(
  before: LabelShow,
  after: LabelShow,
): { moved: boolean; marksOff: boolean; was: Record<string, 'on' | 'off'>; now: Record<string, 'on' | 'off'> } {
  const parts = LABEL_PARTS.filter((part) => before[part] !== after[part]);
  const said = (show: LabelShow) => Object.fromEntries(parts.map((part) => [part, show[part] ? 'on' : 'off'] as const));
  return {
    moved: parts.length > 0,
    marksOff: (before.word && !after.word) || (before.icon && !after.icon),
    was: said(before),
    now: said(after),
  };
}

function sorted(record: Readonly<Record<string, string>> | undefined): [string, string][] {
  return Object.entries(record ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

function isRule(value: unknown): value is AgentLabelRule {
  if (typeof value !== 'object' || value === null) return false;
  const rule = value as Record<string, unknown>;
  if (typeof rule.account !== 'string' || rule.account.length === 0) return false;
  if (rule.as !== 'agent' && rule.as !== 'me') return false;
  if (rule.accountId !== undefined && (typeof rule.accountId !== 'string' || rule.accountId.length === 0)) return false;
  if (rule.conversation !== undefined && (typeof rule.conversation !== 'string' || rule.conversation.length === 0))
    return false;
  if (
    rule.kinds !== undefined &&
    !(
      Array.isArray(rule.kinds) &&
      rule.kinds.length > 0 &&
      rule.kinds.every((kind) => (ACT_KINDS as readonly unknown[]).includes(kind))
    )
  )
    return false;
  return true;
}

/**
 * The stored `agentLabel`, read so that a bad value can only tighten. An unknown word reads as `agent`, an invalid
 * name as no name, and a rule list with any invalid rule is ignored whole: dropping one `agent` rule could leave a
 * broader `me` rule in charge. A malformed icon entry is dropped, falling back to the plain photo. A Slack style that is
 * neither `app` nor `labelled` is dropped too, so that workspace is `app`: the stronger disclosure.
 *
 * An icon that is not one emoji (L7) is no icon: the label keeps the name and the word, and nothing a reader could not
 * see leads it. A workspace's name-once entry that is not `false` (L8) is dropped, so its name is repeated: the
 * stronger disclosure.
 *
 * The parts' switches (L9) read toward on, the stronger disclosure: in the defaults, anything but `false` is on. An
 * account's label with anything this release cannot read — a switch neither `true` nor `false`, a value it cannot use,
 * an entry that is not an object — reads as every part on, with the defaults' values. A record of accounts that cannot be
 * read at all cannot say which account holds what, so every part reads on everywhere, the defaults' too.
 */
export function readAgentLabelSettings(raw: unknown): AgentLabelSettings {
  if (typeof raw !== 'object' || raw === null) return {};
  const stored = raw as Record<string, unknown>;
  const settings: {
    word?: AgentLabelWord;
    name?: string;
    rules?: AgentLabelRule[];
    slackIcons?: Record<string, string>;
    slackStyles?: Record<string, SlackStyle>;
    icon?: string;
    repeatName?: Record<string, false>;
    show?: LabelPartSwitches;
    accounts?: Record<string, LabelAccountSettings>;
  } = {};
  if (isLabelIcon(stored.icon)) settings.icon = stored.icon;
  const accounts = stored.accounts;
  const accountsReadable = accounts === undefined || isPlainRecord(accounts);
  if (accountsReadable && isPlainRecord(stored.show)) {
    const off = LABEL_PARTS.filter((part) => (stored.show as Record<string, unknown>)[part] === false);
    if (off.length > 0) settings.show = Object.fromEntries(off.map((part) => [part, false]));
  }
  if (isPlainRecord(accounts)) {
    const read = Object.entries(accounts).map(([id, entry]) => [id, readAccountLabel(entry)] as const);
    const kept = read.filter((entry): entry is [string, LabelAccountSettings] => entry[1] !== undefined);
    if (kept.length > 0) settings.accounts = Object.fromEntries(kept);
  }
  if (typeof stored.repeatName === 'object' && stored.repeatName !== null && !Array.isArray(stored.repeatName)) {
    const off = Object.entries(stored.repeatName as Record<string, unknown>).filter(
      (entry): entry is [string, false] => entry[1] === false,
    );
    if (off.length > 0) settings.repeatName = Object.fromEntries(off);
  }
  if (isAgentLabelWord(stored.word)) settings.word = stored.word;
  if (typeof stored.name === 'string' && nameProblem(stored.name) === undefined) settings.name = stored.name;
  if (Array.isArray(stored.rules) && stored.rules.every(isRule))
    settings.rules = stored.rules.map((rule) => ({ ...rule }));
  if (typeof stored.slackIcons === 'object' && stored.slackIcons !== null) {
    const icons = Object.entries(stored.slackIcons as Record<string, unknown>).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string' && SLACK_EMOJI_NAME.test(entry[1]),
    );
    if (icons.length > 0) settings.slackIcons = Object.fromEntries(icons);
  }
  if (typeof stored.slackStyles === 'object' && stored.slackStyles !== null && !Array.isArray(stored.slackStyles)) {
    const styles = Object.entries(stored.slackStyles as Record<string, unknown>).filter(
      (entry): entry is [string, SlackStyle] => isSlackStyle(entry[1]),
    );
    if (styles.length > 0) settings.slackStyles = Object.fromEntries(styles);
  }
  return settings;
}

/** L9: an account's label that cannot be read whole: every part shown, with the defaults' values. */
const EVERY_PART_SHOWN: LabelAccountSettings = Object.freeze({
  name: Object.freeze({ on: true }),
  word: Object.freeze({ on: true }),
  icon: Object.freeze({ on: true }),
});

/** Whether a stored value is one an account's part may hold: a name the label can use, a word on the list, one icon. */
export function labelValueProblem(part: LabelPart, value: unknown): string | undefined {
  if (typeof value !== 'string') return `the ${part} is not text`;
  if (part === 'name') return nameProblem(value);
  if (part === 'word')
    return isAgentLabelWord(value) ? undefined : `${JSON.stringify(value)} is not one of the label's words`;
  return SLACK_EMOJI_NAME.test(value) ? undefined : labelIconProblem(value);
}

/**
 * L9: one account's own label as stored, read toward on: a part whose switch is neither `true` nor `false`, or whose
 * value cannot be used, or an entry that is not an object, makes the whole account read as every part shown with the
 * defaults' values — never the looser reading of the rest of it. Undefined for an entry that sets nothing.
 */
function readAccountLabel(entry: unknown): LabelAccountSettings | undefined {
  if (!isPlainRecord(entry)) return EVERY_PART_SHOWN;
  const read: { name?: LabelAccountPart; word?: LabelAccountPart<AgentLabelWord>; icon?: LabelAccountPart } = {};
  for (const part of LABEL_PARTS) {
    const held = entry[part];
    if (held === undefined) continue;
    if (!isPlainRecord(held)) return EVERY_PART_SHOWN;
    const one: { on?: boolean; value?: string } = {};
    if (held.on !== undefined) {
      if (typeof held.on !== 'boolean') return EVERY_PART_SHOWN;
      one.on = held.on;
    }
    if (held.value !== undefined) {
      if (labelValueProblem(part, held.value) !== undefined) return EVERY_PART_SHOWN;
      one.value = held.value as string;
    }
    if (Object.keys(one).length > 0) (read as Record<string, LabelAccountPart>)[part] = one;
  }
  return Object.keys(read).length > 0 ? read : undefined;
}

/** L9: whether one account's stored label can be read whole: false where it reads as every part shown. */
export function accountLabelReadable(entry: unknown): boolean {
  return readAccountLabel(entry) !== EVERY_PART_SHOWN;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The person's label settings from a loaded configuration, read as `readAgentLabelSettings` reads them. */
export function agentLabelOf(config: { readonly agentLabel?: unknown }): AgentLabelSettings {
  return readAgentLabelSettings(config.agentLabel);
}
