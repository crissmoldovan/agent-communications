/**
 * How agents sign's draft (the owner, 2026-11-18: "I make the changes and then a banner says 'Apply your changes'"):
 * every switch, a value kept with ✓, Add custom, Remove custom and Posts change this, and nothing else, until the
 * person approves the whole set in one review (`Draft.tsx`). The rows, the previews and the banner read the label as
 * the draft would leave it; the changes are what the draft holds that differs from what core says is saved, as core's
 * `label apply` takes them (label design L10). A change that comes to what is saved again is no change: it is not
 * counted, and nothing is sent for it.
 *
 * Nothing here makes markup or talks to core.
 */
import type { LabelAccountView, LabelPartName, LabelReport } from '../../cli-types.ts';
import type { LabelBatchChange, LabelWord } from '../../ipc.ts';
import {
  accountStates,
  defaultStates,
  isCustomLabel,
  lookWords,
  TAG_PARTS,
  type TagPartState,
  type TagStates,
  tagWords,
} from '../../label-look.ts';

/** One part's edit: its switch, its value, or both. On an account, null follows the defaults again. */
export interface PartEdit {
  readonly on?: boolean | null;
  readonly value?: string | null;
}

/** What the draft holds for the defaults or one account. */
export interface ScopeEdit {
  readonly parts?: Partial<Record<LabelPartName, PartEdit>>;
  /** An account given a tag of its own (true), or put back on the default (false). */
  readonly custom?: boolean;
  /** A Slack workspace's Posts: as the app, or as the person, tagged. */
  readonly style?: 'app' | 'labelled';
}

/** The draft, by scope: `DEFAULTS`, or an account's name. */
export type LabelDraft = Readonly<Record<string, ScopeEdit>>;

/** The defaults' scope in the draft: no account is called this. */
export const DEFAULTS = ':defaults';

/** The draft with one part of one scope edited, the rest as it was. */
export function withPartEdit(draft: LabelDraft, scope: string, part: LabelPartName, edit: PartEdit): LabelDraft {
  const held = draft[scope] ?? {};
  return {
    ...draft,
    [scope]: {
      ...held,
      ...(scope === DEFAULTS ? {} : { custom: true }),
      parts: { ...held.parts, [part]: { ...held.parts?.[part], ...edit } },
    },
  };
}

/** The draft without one part's edit of one scope. */
function withoutPartEdit(draft: LabelDraft, scope: string, part: LabelPartName): LabelDraft {
  const held = draft[scope];
  if (held?.parts?.[part] === undefined) return draft;
  const { [part]: _dropped, ...parts } = held.parts;
  return { ...draft, [scope]: { ...held, parts } };
}

/**
 * The draft with one account given a tag of its own, or put back on the default: put back, whatever it held is dropped,
 * since Remove custom takes the account's every switch and value away.
 */
export function withCustom(draft: LabelDraft, account: string, custom: boolean): LabelDraft {
  return { ...draft, [account]: custom ? { ...draft[account], custom: true } : { custom: false } };
}

/** The draft with a Slack workspace's Posts chosen. */
export function withStyle(draft: LabelDraft, account: string, style: 'app' | 'labelled'): LabelDraft {
  return { ...draft, [account]: { ...draft[account], style } };
}

/** The defaults' parts, as the draft would leave them. */
export function draftDefaults(report: LabelReport, draft: LabelDraft): TagStates {
  const saved = defaultStates(report);
  const edits = draft[DEFAULTS]?.parts ?? {};
  const part = (name: LabelPartName): TagPartState => {
    const edit = edits[name];
    return {
      ...saved[name],
      ...(typeof edit?.on === 'boolean' ? { on: edit.on } : {}),
      ...(typeof edit?.value === 'string' ? { value: edit.value } : {}),
    };
  };
  return { name: part('name'), word: part('word'), icon: part('icon') };
}

/** What one account's parts follow: the defaults as the draft would leave them, its name the channel's own for you. */
export function draftFollowing(report: LabelReport, draft: LabelDraft, yourName: string | null): TagStates {
  const defaults = draftDefaults(report, draft);
  return { ...defaults, name: { ...defaults.name, value: yourName ?? defaults.name.value } };
}

/** Whether the account has a tag of its own, as the draft would leave it. */
export function draftCustom(view: LabelAccountView, draft: LabelDraft): boolean {
  return draft[view.account]?.custom ?? isCustomLabel(view);
}

/** A Slack workspace's style, as the draft would leave it. */
export function draftStyle(view: LabelAccountView, draft: LabelDraft): 'app' | 'labelled' | undefined {
  return draft[view.account]?.style ?? view.style;
}

/**
 * One account's parts as the draft would leave them: its own switch and value where the draft gives one, following the
 * drafted defaults where the draft says to follow them, or where it follows them already and the defaults' part is
 * drafted; else as core says it is now. Null where core says nothing of the parts (an older core).
 */
export function draftAccount(
  report: LabelReport,
  view: LabelAccountView,
  yourName: string | null,
  draft: LabelDraft,
): TagStates | null {
  const saved = accountStates(report, view, yourName);
  if (saved === null) return null;
  const scope = draft[view.account];
  const removed = scope?.custom === false;
  const defaultsEdits = draft[DEFAULTS]?.parts ?? {};
  const following = draftFollowing(report, draft, yourName);
  const part = (name: LabelPartName): TagPartState => {
    const own = view.own?.[name] ?? {};
    const edit: PartEdit | undefined = removed ? { on: null, value: null } : scope?.parts?.[name];
    const switched = edit !== undefined && Object.hasOwn(edit, 'on');
    const valued = edit !== undefined && Object.hasOwn(edit, 'value');
    const ownOn = switched ? (edit?.on ?? undefined) : own.on;
    const ownValue = valued ? (edit?.value ?? undefined) : own.value;
    const on =
      ownOn !== undefined
        ? ownOn
        : switched || typeof defaultsEdits[name]?.on === 'boolean'
          ? following[name].on
          : saved[name].on;
    const value =
      ownValue !== undefined
        ? ownValue
        : valued || typeof defaultsEdits[name]?.value === 'string'
          ? following[name].value
          : saved[name].value;
    return { on, value, follows: ownOn === undefined && ownValue === undefined, ownValue: ownValue !== undefined };
  };
  return { name: part('name'), word: part('word'), icon: part('icon') };
}

/** Whether a row's part reads otherwise than what is saved: its switch, its value, or whether it follows the default. */
export function partChanged(saved: TagPartState, now: TagPartState): boolean {
  return saved.on !== now.on || saved.value !== now.value || saved.follows !== now.follows;
}

/** One change the draft holds, for whom, as core's `label apply` takes it. */
export interface DraftChange {
  /** `DEFAULTS`, or the account. */
  readonly scope: string;
  readonly batch: LabelBatchChange;
}

/** The value change of one part: the defaults' own command, or the account's. */
function valueChange(scope: string, part: LabelPartName, value: string): LabelBatchChange {
  if (scope === DEFAULTS) {
    if (part === 'name') return { change: 'name', name: value };
    if (part === 'word') return { change: 'word', word: value as LabelWord };
    return { change: 'icon', icon: value };
  }
  if (part === 'name') return { change: 'accountName', account: scope, name: value };
  if (part === 'word') return { change: 'accountWord', account: scope, word: value as LabelWord };
  return { change: 'accountIcon', account: scope, icon: value };
}

/**
 * Every change the draft holds against what is saved, in the screen's order — Default first, then each account as core
 * lists them, each one's custom or reset first, then its parts in the rows' order, then its Posts. An account put back
 * on the default is its reset alone; an account that is not custom, saved or drafted, has nothing else.
 */
export function draftChanges(
  report: LabelReport,
  draft: LabelDraft,
  yourName: (view: LabelAccountView) => string | null,
): DraftChange[] {
  const changes: DraftChange[] = [];
  const savedDefaults = defaultStates(report);
  const defaultsEdits = draft[DEFAULTS]?.parts ?? {};
  for (const part of TAG_PARTS) {
    const edit = defaultsEdits[part];
    if (typeof edit?.on === 'boolean' && edit.on !== savedDefaults[part].on) {
      changes.push({ scope: DEFAULTS, batch: { change: 'show', part, to: edit.on ? 'on' : 'off' } });
    }
    if (typeof edit?.value === 'string' && edit.value !== savedDefaults[part].value) {
      changes.push({ scope: DEFAULTS, batch: valueChange(DEFAULTS, part, edit.value) });
    }
  }
  for (const view of report.accounts) {
    const scope = draft[view.account];
    if (scope === undefined) continue;
    const account = view.account;
    const saved = isCustomLabel(view);
    const custom = scope.custom ?? saved;
    if (!custom) {
      if (saved) changes.push({ scope: account, batch: { change: 'reset', account } });
      continue;
    }
    if (!saved) changes.push({ scope: account, batch: { change: 'custom', account } });
    const after = draftAccount(report, view, yourName(view), draft);
    for (const part of TAG_PARTS) {
      const edit = scope.parts?.[part];
      if (edit === undefined) continue;
      const own = view.own?.[part] ?? {};
      // What the edit itself moves, beside what the drafted defaults move: a part from before L9 (a Slack workspace's
      // name once, its emoji) reads as its own without being stored as one.
      const bare = draftAccount(report, view, yourName(view), withoutPartEdit(draft, account, part));
      const moved = (field: 'on' | 'value') =>
        bare !== null && after !== null && bare[part][field] !== after[part][field];
      if (Object.hasOwn(edit, 'on') && ((edit.on ?? undefined) !== own.on || moved('on'))) {
        const to = edit.on === null || edit.on === undefined ? 'default' : edit.on ? 'on' : 'off';
        changes.push({ scope: account, batch: { change: 'show', part, to, account } });
      }
      if (Object.hasOwn(edit, 'value') && ((edit.value ?? undefined) !== own.value || moved('value'))) {
        changes.push({
          scope: account,
          batch:
            typeof edit.value === 'string'
              ? valueChange(account, part, edit.value)
              : { change: 'accountDefault', account, part },
        });
      }
    }
    if (scope.style !== undefined && view.style !== undefined && scope.style !== view.style) {
      changes.push({ scope: account, batch: { change: 'style', account, style: scope.style } });
    }
  }
  return changes;
}

/**
 * An account's label as it goes out: core's look while the draft leaves it as saved; where the draft changes it — its
 * parts, the defaults it follows, its Posts — the tag as the rows would leave it. The exact words are core's, in the
 * review's Exact change.
 */
export function draftedLook(
  view: LabelAccountView,
  saved: TagStates | null,
  states: TagStates | null,
  name: string,
  draft: LabelDraft,
): { phrase: string | null; appName: string | null } {
  const style = draftStyle(view, draft);
  const moved =
    style !== view.style ||
    (saved !== null && states !== null && TAG_PARTS.some((part) => partChanged(saved[part], states[part]))) ||
    (saved === null && states !== null) ||
    (draft[DEFAULTS]?.parts !== undefined && Object.keys(draft[DEFAULTS]?.parts ?? {}).length > 0);
  if (!moved || states === null) {
    const look = view.look;
    const phrase = look?.phrase == null ? null : lookWords(look.phrase, look, name);
    const app = look?.app;
    return { phrase, appName: app === undefined || look === undefined ? null : lookWords(app.phrase, look, name) };
  }
  const phrase = tagWords(states);
  const appPosts = view.platform === 'slack' && style === 'app' && view.appRoute !== false;
  return { phrase, appName: appPosts && phrase !== null ? phrase : null };
}
