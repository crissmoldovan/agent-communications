/**
 * How agents sign, as the app draws it (screens rework design 2026-11-16, §6a; label design 2026-10-15, L1, L7, L8):
 * the label's phrase, `🤖 Jo Example (agent)`, with its icon leading it and the name left out where Slack shows it beside
 * the message already; what an icon may be, checked as core checks it before anything is asked; and each account's
 * look, made from core's `label` report and the accounts' own lists, for the preview and the approve card's Now → After.
 *
 * Nothing here makes markup. A name, a Slack workspace's name and an address are the person's or the provider's text: a
 * screen shows them as untrusted text.
 */
import type { LabelAccountView, LabelLook, LabelPartName, LabelReport } from './cli-types.ts';
import { refusedInSearchText } from './grammar.ts';

/**
 * The longest a phrase may be, in code points: a Slack `username`'s 80 characters, the shortest limit of every channel
 * the label goes out on (L2; core's `NAME_SETTING_LIMIT`). A phrase longer is refused, never cut.
 */
export const LABEL_LIMIT = 80;

export const LABEL_LOOK_COPY = {
  /** What an icon that is not one emoji says (L7): plain words, the field's error. */
  iconEmpty: 'Choose an emoji, or None.',
  iconHidden: 'That holds a hidden character. Choose an emoji from the list.',
  iconNotOne: 'Use one emoji: no letters, numbers, spaces or flags.',
  /** What a phrase too long for a platform says: refused, never cut (L7). */
  tooLong: (length: number) =>
    `The tag would be ${length} characters, and Slack takes ${LABEL_LIMIT}. Use a shorter name, or no icon: nothing is cut.`,
  yourSlackName: 'Your Slack name',
  yourGmailName: 'Your Gmail name',
  yourAddress: 'your address',
  asApp: 'As the app',
  asYou: 'As you, tagged',
} as const;

/** VS16, which asks for an emoji's colour form, and ZWJ, which joins emoji into one: the only joiners an icon holds. */
const EMOJI_JOINERS: ReadonlySet<number> = new Set([0xfe0f, 0x200d]);
/** One pictograph, in its colour form or not, with a skin tone or not (core's `ICON_ELEMENT`). */
const ICON_ELEMENT = '\\p{Extended_Pictographic}\\u{FE0F}?[\\u{1F3FB}-\\u{1F3FF}]?';
/** One pictograph, or several joined by ZWJ into one emoji (core's `ICON_PATTERN`). */
const ICON_PATTERN = new RegExp(`^${ICON_ELEMENT}(?:\\u{200D}${ICON_ELEMENT})*$`, 'u');
/** The longest emoji an icon may be, in code points (core's `ICON_CODE_POINTS`). */
const ICON_CODE_POINTS = 12;
const CONTROL_OR_FORMAT = /[\p{Cc}\p{Cf}]/u;

/**
 * Why `value` cannot be the label's icon, in plain words, or null when it can (L7): exactly one emoji — one grapheme of
 * `\p{Extended_Pictographic}`, each with an optional VS16 and skin tone, joined by ZWJ — with no letter, digit, space,
 * flag, keycap, or hidden or control character but those two joiners. Core checks the same again (`labelIconProblem`),
 * and the app's allow-list too.
 */
export function iconProblem(value: string): string | null {
  if (value === '') return LABEL_LOOK_COPY.iconEmpty;
  const points = [...value];
  for (const char of points) {
    const code = char.codePointAt(0) ?? 0;
    if (EMOJI_JOINERS.has(code)) continue;
    if (CONTROL_OR_FORMAT.test(char) || refusedInSearchText(char)) return LABEL_LOOK_COPY.iconHidden;
  }
  if (points.length > ICON_CODE_POINTS) return LABEL_LOOK_COPY.iconNotOne;
  if (/\p{Cn}/u.test(value) || !ICON_PATTERN.test(value)) return LABEL_LOOK_COPY.iconNotOne;
  if ([...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(value)].length !== 1) {
    return LABEL_LOOK_COPY.iconNotOne;
  }
  return null;
}

/**
 * The label's phrase (L1, L7, L8): `🤖 Jo Example (agent)`; `🤖 (agent)` with no name, where Slack shows it beside the
 * message already; `Jo Example (agent)` with no icon. A name that already begins with the icon is not led by it twice.
 */
export function phraseOf(name: string | null, word: string, icon: string | null): string {
  const lead = icon === null ? '' : `${icon} `;
  if (name === null) return `${lead}(${word})`;
  // A name that already ends with the word is not labelled twice (L1), as one that begins with the icon is not led twice.
  const suffix = ` (${word})`;
  const bare = name.endsWith(suffix) ? name.slice(0, -suffix.length) : name;
  const led = icon === null || bare.startsWith(lead) ? bare : `${lead}${bare}`;
  return `${led}${suffix}`;
}

/** How long a phrase is, as the platforms count it: in code points. */
export function phraseLength(phrase: string): number {
  return [...phrase].length;
}

/** Why a phrase cannot go out, or null when it fits every platform (L7: refused, never cut). */
export function tooLong(phrase: string): string | null {
  const length = phraseLength(phrase);
  return length > LABEL_LIMIT ? LABEL_LOOK_COPY.tooLong(length) : null;
}

/** What the label is made of: the name setting, the word and the icon, as core's report says them. */
export interface LabelParts {
  readonly name: string | null;
  readonly word: string;
  readonly icon: string | null;
}

/** The parts the report holds; an older core says nothing of an icon, which is none. */
export function partsOf(report: LabelReport): LabelParts {
  return { name: report.name, word: report.word, icon: report.icon ?? null };
}

/**
 * Whether agents sign with the tag in an account (How agents sign, 2026-11-17): Not tagged only where every kind of
 * message goes as the person, with no label; an exception for some kinds leaves the account tagged.
 */
export function signsTagged(account: Pick<LabelReport['accounts'][number], 'kinds'>): boolean {
  return account.kinds.length === 0 || account.kinds.some((kind) => kind.identity === 'agent');
}

// ── How agents sign's rows (L9; boards `settings.html#inline`, `workspace-settings.html#acc-agents`) ─────────────────

/** The parts of the tag, in the rows' order. */
export const TAG_PARTS: readonly LabelPartName[] = ['name', 'word', 'icon'];

/** The icons the Icon row's strip offers (board `tag-switches.js`), in its order: each one emoji that shows as one. */
export const TAG_ICONS: readonly string[] = [
  '🤖',
  '✨',
  '🦾',
  '🧠',
  '🛠️',
  '📨',
  '🦉',
  '🐝',
  '🪄',
  '⚡',
  '🔧',
  '🧩',
  '📎',
  '🛰️',
  '🐙',
  '🌱',
];

/** One part of the defaults' tag or of one account's, as its row shows it. */
export interface TagPartState {
  /** Its switch, in force. */
  readonly on: boolean;
  /** Its value, in force: the name, the word, the icon; null where none is set. */
  readonly value: string | null;
  /** An account's part with no switch or value of its own: it follows the defaults (the row says Default). */
  readonly follows: boolean;
  /** An account's part with a value of its own. */
  readonly ownValue: boolean;
}

export type TagStates = Readonly<Record<LabelPartName, TagPartState>>;

/** The defaults' parts, as core's report says them; an older core says nothing of the switches, which are on. */
export function defaultStates(report: LabelReport): TagStates {
  const on = (part: LabelPartName) => report.show?.[part] ?? true;
  const state = (part: LabelPartName, value: string | null): TagPartState => ({
    on: on(part),
    value,
    follows: false,
    ownValue: false,
  });
  return {
    name: state('name', report.name),
    word: state('word', report.word),
    icon: state('icon', report.icon ?? null),
  };
}

/**
 * One account's parts, from its line in core's report: its switches and values in force, and which it sets itself. Its
 * name, where it has none of its own, is the channel's own name for the person (`yourName`), else the name setting —
 * as the channels make it (L1, L9).
 */
export function accountStates(report: LabelReport, view: LabelAccountView, yourName: string | null): TagStates | null {
  if (view.show === undefined || view.values === undefined) return null;
  const own = view.own ?? {};
  const state = (part: LabelPartName, value: string | null): TagPartState => ({
    on: view.show?.[part] ?? true,
    value,
    follows: own[part] === undefined,
    ownValue: own[part]?.value !== undefined,
  });
  const ownName = own.name?.value;
  return {
    name: state('name', ownName ?? yourName ?? report.name),
    word: state('word', view.values.word),
    icon: state('icon', view.values.icon),
  };
}

/**
 * The tag as a person reads it, for the approve step's Now and After (board `tag-switches.js`, `tag`): the icon, the
 * name and the word, each where it shows — or null where it shows neither the word nor an icon, and goes as the person.
 * The exact words core will use are its preview's, under Exact change.
 */
export function tagWords(states: TagStates): string | null {
  const icon = states.icon.on && states.icon.value !== null ? states.icon.value : null;
  if (!states.word.on && icon === null) return null;
  return [icon, states.name.on ? states.name.value : null, states.word.on ? `(${states.word.value ?? 'agent'})` : null]
    .filter((part): part is string => part !== null && part !== '')
    .join(' ');
}

/**
 * Whether an account has a tag of its own (How agents sign's Custom, 2026-11-18): core's `custom` — a record of its own,
 * made by `label custom` or by any switch or value of its own — or, from an older core that does not say, anything it
 * sets itself.
 */
export function isCustomLabel(view: Pick<LabelAccountView, 'custom' | 'own'>): boolean {
  return view.custom ?? Object.keys(view.own ?? {}).length > 0;
}

/** `states` with one part changed. */
export function withPart(states: TagStates, part: LabelPartName, change: Partial<TagPartState>): TagStates {
  return { ...states, [part]: { ...states[part], ...change } };
}

/** Core's phrase for an account, with the channel's own name for the person put where it stands (`look.yourName`). */
export function lookWords(phrase: string, look: LabelLook, yourName: string): string {
  return look.yourName === undefined ? phrase : phrase.split(look.yourName).join(yourName);
}
