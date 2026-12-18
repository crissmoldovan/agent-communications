/**
 * What a change to the tag's rows says in its approve step (board `tag-switches.js`, `describe`): a short title, at most
 * one line, and the tag Now → After as a person reads it. Core's own words, which are what is approved, are the step's
 * Exact change; these only summarise them.
 */
import type { LabelAccountView, LabelPartName, LabelReport } from '../../cli-types.ts';
import { accountStates, type TagStates, tagWords, withPart } from '../../label-look.ts';
import { type StepWords, TAG_ROWS_COPY, type TagChange } from './TagRows.tsx';

type RowChange = Exclude<TagChange, { kind: 'posts' }>;

/** The tag with `change` made: a part switched, a value set, a part or every part back to the defaults (`following`). */
export function afterChange(states: TagStates, following: TagStates, change: RowChange): TagStates {
  switch (change.kind) {
    case 'switch':
      return withPart(states, change.part, { on: change.on });
    case 'value':
      return withPart(states, change.part, { value: change.value });
    case 'default':
      return withPart(states, change.part, { value: following[change.part].value });
    case 'reset':
      return following;
  }
}

/** The tag in words, or the name alone where it goes as the person. */
function read(states: TagStates): string {
  return tagWords(states) ?? states.name.value ?? '';
}

/** A part's name, with a capital: Name, Word, Icon. */
const term = (part: LabelPartName) => TAG_ROWS_COPY.part[part];

/** A part's name as a sentence has it: the name, the word, the icon. */
const lower = (part: LabelPartName) => TAG_ROWS_COPY.part[part].toLowerCase();

/** One account's change: what it does to that account's tag, and whether the account then goes as you. */
export function describeAccount(who: string, states: TagStates, following: TagStates, change: RowChange): StepWords {
  const after = afterChange(states, following, change);
  const now = read(states);
  const then = read(after);
  if (tagWords(states) !== null && tagWords(after) === null) {
    return { title: TAG_ROWS_COPY.goesAsYou(who), line: TAG_ROWS_COPY.recipients, warn: true, now, after: then };
  }
  const title =
    change.kind === 'switch'
      ? change.on
        ? TAG_ROWS_COPY.set(term(change.part), 'on')
        : TAG_ROWS_COPY.off(lower(change.part), who)
      : change.kind === 'value'
        ? TAG_ROWS_COPY.set(term(change.part), change.value)
        : change.kind === 'default'
          ? TAG_ROWS_COPY.toDefault(term(change.part))
          : TAG_ROWS_COPY.follows(who);
  return { title, now, after: then };
}

/** The accounts that follow the defaults for `part`, each with its tag: those the change reaches. */
function following(
  report: LabelReport,
  part: LabelPartName,
  value: boolean,
  yourName: (view: LabelAccountView) => string | null,
): TagStates[] {
  return report.accounts.flatMap((view) => {
    const own = view.own?.[part];
    const reached = value ? own?.value === undefined : own?.on === undefined;
    const states = reached ? accountStates(report, view, yourName(view)) : null;
    return states === null ? [] : [states];
  });
}

/** A change to the defaults: what it does to the defaults' tag, and to the accounts that follow them. */
export function describeDefaults(
  report: LabelReport,
  defaults: TagStates,
  change: RowChange,
  yourName: (view: LabelAccountView) => string | null,
): StepWords {
  const now = read(defaults);
  if (change.kind === 'value') {
    const reached = following(report, change.part, true, yourName).length;
    return {
      title: TAG_ROWS_COPY.set(term(change.part), change.value),
      line: TAG_ROWS_COPY.forAccounts(reached),
      now,
      after: read(withPart(defaults, change.part, { value: change.value })),
    };
  }
  if (change.kind !== 'switch') return { title: TAG_ROWS_COPY.follows(TAG_ROWS_COPY.everyAccount), now, after: now };
  const after = read(withPart(defaults, change.part, { on: change.on }));
  if (change.on) return { title: TAG_ROWS_COPY.set(term(change.part), 'on'), now, after };
  const reached = following(report, change.part, false, yourName);
  const goes = reached.filter(
    (states) => tagWords(states) !== null && tagWords(withPart(states, change.part, { on: false })) === null,
  ).length;
  if (reached.length > 0 && goes === reached.length) {
    return { title: TAG_ROWS_COPY.goAsYou(goes), line: TAG_ROWS_COPY.recipients, warn: true, now, after };
  }
  return {
    title: TAG_ROWS_COPY.off(lower(change.part), `${reached.length} ${reached.length === 1 ? 'account' : 'accounts'}`),
    ...(goes > 0 ? { line: TAG_ROWS_COPY.goAsYou(goes), warn: true } : {}),
    now,
    after,
  };
}

/** An account given a tag of its own (Add custom, Make custom): core applies it at once, so these words are never shown. */
export function describeCustom(who: string): StepWords {
  return { title: TAG_ROWS_COPY.madeCustom(who), now: TAG_ROWS_COPY.default, after: TAG_ROWS_COPY.custom };
}

/** A Slack workspace moved to post as the person, tagged: it trades Slack's APP tag for the tag in its words. */
export function describePosts(who: string, phrase: string | null, name: string): StepWords {
  const tag = phrase ?? name;
  return { title: TAG_ROWS_COPY.postsAsYou(who), now: `${tag} · APP`, after: `${name} · “${tag}: …”` };
}
