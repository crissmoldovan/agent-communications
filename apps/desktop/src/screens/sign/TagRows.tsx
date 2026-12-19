/**
 * The tag's rows (boards `settings.html` #inline…, #sign-…, `workspace-settings.html` #acc-agents…; the shared logic in
 * `tag-switches.js`; label design L9): one row per part of the tag — `[switch] Name|Word|Icon <value> [Default] Change…`
 * — the same for the defaults, for the account chosen in How agents sign, and for an account's Agents part.
 *
 * Change… edits the row in place: a text field for the name, one sideways strip of the words, the same strip of icons;
 * ✓ and ✕ at the row's end, Enter and Escape; one row edits at a time, and the row never grows taller. An account's row
 * follows the defaults (muted, Default) until it is given its own switch or value; choosing the defaults' value again
 * follows them again.
 *
 * A switch, and ✓, change only the draft (`Draft.tsx`, the owner's of 2026-11-18): the row shows what the draft would
 * leave, marked Changed where that is not what is saved, and nothing goes to core until the banner's Review and approve.
 * ✕ cancels the row's edit and nothing else.
 */
import { Button, Chip, computeScrollEdges, edgeFadeMask, Input, type ScrollEdges, Switch } from '@cueplusplus/ui';
import { Check, X } from 'lucide-react';
import {
  createContext,
  type KeyboardEvent,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { LabelPartName } from '../../cli-types.ts';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import { LABEL_WORDS } from '../../ipc.ts';
import { iconProblem, LABEL_LIMIT, phraseLength, TAG_ICONS, TAG_PARTS, type TagStates } from '../../label-look.ts';
import { useLabelDraft } from './Draft.tsx';
import { DEFAULTS, partChanged } from './draft.ts';

export const TAG_ROWS_COPY = {
  /** The tag's ⓘ (board: "The tag ⓘ", "Tag ⓘ"): what it is and what its switches do — never a line on the page (T3). */
  info: [
    'The tag leads what agents send for you: an icon, your name and a word. An account uses the default tag until you make it custom; its rows then say Default while they follow it.',
    'A tag keeps the word or the icon. With neither, the account goes as you, once you approve it.',
    'Changes wait until you review and approve them together. Switching the word or the icon off, or a new name, word or icon, needs your approval; the rest applies with them.',
  ] as readonly string[],
  part: { name: 'Name', word: 'Word', icon: 'Icon' } as Record<LabelPartName, string>,
  change: 'Change…',
  keep: 'Keep',
  cancel: 'Cancel',
  default: 'Default',
  notSet: 'Not set',
  none: 'None',
  /** How agents sign's Custom (2026-11-18): an account with a tag of its own, and the ways in and out. */
  addCustom: 'Add custom',
  makeCustom: 'Make custom',
  removeCustom: 'Remove custom',
  usesDefault: 'Uses the default',
  custom: 'Custom',
  /** A row, a list entry or a control whose drafted value is not what is saved. */
  changed: 'Changed',
  approve: 'Approve',
  exact: 'Exact change',
  now: 'Now',
  after: 'After',
  /** What a switch is called, for a screen reader: `Word · every account`, `Word · acme/gmail`. */
  switchName: (part: string, who: string) => `${part} · ${who}`,
  everyAccount: 'every account',
  /** The approve step's titles and its one line (board `tag-switches.js`, `describe`). */
  set: (part: string, value: string) => `${part}: ${value}`,
  toDefault: (part: string) => `${part}: the default`,
  off: (part: string, where: string) => `No ${part} on ${where}`,
  goesAsYou: (who: string) => `${who} goes as you`,
  goAsYou: (count: number) => `${accounts(count)} ${count === 1 ? 'goes' : 'go'} as you`,
  follows: (who: string) => `${who} uses the default`,
  madeCustom: (who: string) => `${who} gets its own tag`,
  postsAsYou: (who: string) => `${who} posts as you`,
  forAccounts: (count: number) => `For ${accounts(count)}`,
  recipients: 'Recipients can’t tell an agent wrote it',
  nameEmpty: 'Type a name.',
  nameBad: 'A name can’t hold ( ) < > " @ , ; : \\ or a line break.',
  tooLong: (length: number) =>
    `The tag would be ${length} characters, and Slack takes ${LABEL_LIMIT}. Use a shorter name: nothing is cut.`,
  notChanged: (message: string) => `Nothing was changed: ${message}`,
  voided: 'That approval had lapsed, so the change was prepared again.',
} as const;

/** `1 account`, `9 accounts`. */
function accounts(count: number): string {
  return `${count} ${count === 1 ? 'account' : 'accounts'}`;
}

/** What a row's change is, for the page that words its approve step. */
export type TagChange =
  | { readonly kind: 'switch'; readonly part: LabelPartName; readonly on: boolean }
  | { readonly kind: 'value'; readonly part: LabelPartName; readonly value: string }
  | { readonly kind: 'default'; readonly part: LabelPartName }
  | { readonly kind: 'reset' }
  | { readonly kind: 'posts' };

/** The approve step's words (board: a title, at most one line, Now → After). Core's preview is its Exact change. */
export interface StepWords {
  readonly title: string;
  readonly line?: string | undefined;
  /** The line warns: the account goes as you. */
  readonly warn?: boolean | undefined;
  readonly now: string;
  readonly after: string;
}

interface TagEdit {
  /** The row being edited, and what is chosen in it so far. */
  readonly editing: { readonly key: string; readonly draft: string } | null;
  begin(key: string, draft: string): void;
  draft(value: string): void;
  close(): void;
  /** What is wrong with what was typed in a row. */
  readonly refused: { readonly key: string; readonly text: string } | null;
  refuse(key: string, text: string): void;
}

const TagEditContext = createContext<TagEdit | null>(null);

function useTagEdit(): TagEdit {
  const edit = useContext(TagEditContext);
  if (edit === null) throw new Error('the tag’s rows need a TagEditProvider');
  return edit;
}

/** One editing row for every set of rows under it (board: "one row edits at a time"). */
export function TagEditProvider({ children }: { children: ReactNode }) {
  const [editing, setEditing] = useState<TagEdit['editing']>(null);
  const [refused, setRefused] = useState<TagEdit['refused']>(null);
  const value = useMemo<TagEdit>(
    () => ({
      editing,
      begin: (key, draft) => {
        setRefused(null);
        setEditing({ key, draft });
      },
      draft: (draft) => setEditing((now) => (now === null ? now : { ...now, draft })),
      close: () => {
        setEditing(null);
        setRefused(null);
      },
      refused,
      refuse: (key, text) => setRefused({ key, text }),
    }),
    [editing, refused],
  );
  return <TagEditContext.Provider value={value}>{children}</TagEditContext.Provider>;
}

/** Whose rows they are: the defaults, or one account (`account`), named for a screen reader as `who`. */
export interface TagScope {
  readonly account?: string | undefined;
  readonly who: string;
}

/** A row's key in the page's one editing and waiting state. */
export function tagKey(scope: TagScope, part: string): string {
  return `${scope.account ?? ':defaults'}|${part}`;
}

/**
 * What a row's change does to the draft: the defaults' switch or value as chosen; an account's switch moved to where the
 * defaults' is, or a value of its own set to the defaults', follows them again (null).
 */
export function partEdit(
  scope: TagScope,
  change: { readonly kind: 'switch'; readonly on: boolean } | { readonly kind: 'value'; readonly value: string },
  part: LabelPartName,
  states: TagStates,
  defaults: TagStates,
): { on?: boolean | null; value?: string | null } {
  if (change.kind === 'switch') {
    if (scope.account === undefined) return { on: change.on };
    return { on: change.on === defaults[part].on ? null : change.on };
  }
  if (scope.account === undefined) return { value: change.value };
  return { value: states[part].ownValue && change.value === defaults[part].value ? null : change.value };
}

/** Why a typed name can't be the label's, in words, or null (L2; core checks it again). */
export function nameProblem(name: string): string | null {
  if (name === '') return TAG_ROWS_COPY.nameEmpty;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: a name may hold no control character.
  if (/[()<>"@,;:\\\u0000-\u001f\u007f]/u.test(name)) return TAG_ROWS_COPY.nameBad;
  return null;
}

/**
 * The rows of one tag: the defaults' or one account's, as the draft would leave them (`states`), each marked Changed
 * where that is not what is saved (`saved`). `defaults` are the parts an account's row follows; `parts`, the rows shown.
 */
export function TagRows({
  scope,
  states,
  saved,
  defaults,
  words,
  standIn,
  parts = TAG_PARTS,
}: {
  scope: TagScope;
  states: TagStates;
  /** The parts as core says they are now: what Changed is measured from. Null for an account not custom yet. */
  saved: TagStates | null;
  defaults: TagStates;
  words: readonly string[];
  /** What the Name row says where no name is set: the channel's own name for the person, in words. */
  standIn: string;
  parts?: readonly LabelPartName[];
}) {
  return (
    <ul
      data-slot="tag-rows"
      data-scope={scope.account ?? 'defaults'}
      className="m-0 flex min-w-0 list-none flex-col p-0"
    >
      {parts.map((part, index) => (
        <TagRow
          key={part}
          scope={scope}
          part={part}
          first={index === 0}
          states={states}
          changed={saved === null ? !states[part].follows : partChanged(saved[part], states[part])}
          defaults={defaults}
          words={words}
          standIn={standIn}
        />
      ))}
    </ul>
  );
}

function TagRow({
  scope,
  part,
  first,
  states,
  changed,
  defaults,
  words,
  standIn,
}: {
  scope: TagScope;
  part: LabelPartName;
  first: boolean;
  states: TagStates;
  changed: boolean;
  defaults: TagStates;
  words: readonly string[];
  standIn: string;
}) {
  const edit = useTagEdit();
  const labelDraft = useLabelDraft();
  const key = tagKey(scope, part);
  const state = states[part];
  const editing = edit.editing?.key === key ? edit.editing : null;
  const refused = edit.refused?.key === key ? edit.refused : null;
  const term = TAG_ROWS_COPY.part[part];
  const canChange = labelDraft.canChange;

  // Into the draft only: nothing goes to core until the set is reviewed and approved.
  const send = (
    change: { readonly kind: 'switch'; readonly on: boolean } | { readonly kind: 'value'; readonly value: string },
  ) => {
    labelDraft.setPart(scope.account ?? DEFAULTS, part, partEdit(scope, change, part, states, defaults));
    edit.close();
  };

  const keep = () => {
    if (editing === null) return;
    const value = part === 'name' ? editing.draft.trim() : editing.draft;
    if (part === 'name') {
      const wrong = nameProblem(value);
      if (wrong !== null) {
        edit.refuse(key, wrong);
        return;
      }
      // The name setting's tag must fit Slack's 80 characters, icon and word included: refused, never cut (L2, L7).
      const length = phraseLength(
        [states.icon.on ? states.icon.value : null, value, states.word.on ? `(${states.word.value})` : null]
          .filter(Boolean)
          .join(' '),
      );
      if (length > LABEL_LIMIT) {
        edit.refuse(key, TAG_ROWS_COPY.tooLong(length));
        return;
      }
    }
    // Nothing chosen from the strip yet: nothing to keep.
    if (value === '') {
      edit.close();
      return;
    }
    if (part === 'icon' && iconProblem(value) !== null) {
      edit.refuse(key, iconProblem(value) ?? '');
      return;
    }
    if (value === state.value) {
      edit.close();
      return;
    }
    send({ kind: 'value', value });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (editing === null) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      keep();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      edit.close();
    }
  };

  const muted = state.follows || !state.on || state.value === null;
  const shown = state.value ?? (part === 'name' ? standIn : TAG_ROWS_COPY.none);

  return (
    <li
      data-slot="tag-row"
      data-part={part}
      data-editing={editing === null ? undefined : ''}
      data-changed={changed ? '' : undefined}
      className={`flex min-w-0 flex-col ${first ? '' : 'border-border border-t'}`}
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: Enter keeps and Escape cancels the row being edited. */}
      <div
        onKeyDown={onKeyDown}
        className={`-mx-(--cue-space-2) flex min-h-control-lg min-w-0 items-center py-(--cue-space-2) gap-(--cue-space-3) rounded-control px-(--cue-space-2) ${
          editing === null ? '' : 'bg-surface-2'
        }`}
      >
        <span className="flex shrink-0 items-center">
          <Switch
            size="md"
            aria-label={TAG_ROWS_COPY.switchName(term, scope.who)}
            checked={state.on}
            disabled={!canChange}
            onCheckedChange={(on: boolean) => send({ kind: 'switch', on })}
          />
        </span>
        <span className="w-11 shrink-0 text-(length:--cue-text-ui) text-fg-subtle">{term}</span>
        {editing === null ? (
          <span data-slot="tag-value" className="flex min-w-0 flex-1 items-center gap-(--cue-space-2)">
            <span
              title={shown}
              className={`min-w-0 truncate text-(length:--cue-text-body) [&_*]:whitespace-nowrap ${muted ? 'text-fg-subtle' : 'text-fg'}`}
            >
              <UntrustedText text={shown} />
            </span>
            {state.follows ? (
              <Chip data-slot="tag-default" variant="tag" className="shrink-0">
                {TAG_ROWS_COPY.default}
              </Chip>
            ) : null}
            {changed ? <ChangedMark /> : null}
          </span>
        ) : part === 'name' ? (
          <NameField draft={editing.draft} onDraft={edit.draft} />
        ) : (
          <Strip
            label={term}
            large={part === 'icon'}
            choices={part === 'word' ? wordChoices(words) : iconChoices(state.value)}
            chosen={editing.draft}
            onChoose={edit.draft}
          />
        )}
        {editing === null ? (
          canChange ? (
            <Button
              size="sm"
              variant="secondary"
              data-slot="tag-change"
              className="shrink-0"
              onClick={() => edit.begin(key, state.value ?? '')}
            >
              {TAG_ROWS_COPY.change}
              <span className="sr-only">
                {' '}
                {term} · {scope.who}
              </span>
            </Button>
          ) : null
        ) : (
          <span className="flex shrink-0 items-center gap-(--cue-space-1)">
            <Button
              size="sm"
              variant="primary"
              data-slot="tag-keep"
              aria-label={TAG_ROWS_COPY.keep}
              title={`${TAG_ROWS_COPY.keep} · Enter`}
              className="size-control-sm px-0"
              onClick={keep}
            >
              <Check aria-hidden="true" className="size-icon-sm" />
            </Button>
            <Button
              size="sm"
              variant="secondary"
              data-slot="tag-cancel"
              aria-label={TAG_ROWS_COPY.cancel}
              title={`${TAG_ROWS_COPY.cancel} · Esc`}
              className="size-control-sm px-0"
              onClick={edit.close}
            >
              <X aria-hidden="true" className="size-icon-sm" />
            </Button>
          </span>
        )}
      </div>
      {refused === null ? null : (
        <p role="alert" data-slot="tag-problem" className="m-0 pb-(--cue-space-2) pl-14 text-danger">
          <UntrustedText text={refused.text} />
        </p>
      )}
    </li>
  );
}

/** The word strip's choices: core's words, in its order. */
function wordChoices(words: readonly string[]): readonly { value: string; label: string }[] {
  const known = words.length > 0 ? words : LABEL_WORDS;
  return known.map((word) => ({ value: word, label: word }));
}

/** The icon strip's choices: the board's sixteen, after the icon in force where it is another. */
function iconChoices(current: string | null): readonly { value: string; label: string }[] {
  const icons = current === null || TAG_ICONS.includes(current) ? TAG_ICONS : [current, ...TAG_ICONS];
  return icons.map((icon) => ({ value: icon, label: icon }));
}

/** The name, typed in place: the caret at its end. */
function NameField({ draft, onDraft }: { draft: string; onDraft: (value: string) => void }) {
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const input = field.current;
    if (input === null) return;
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }, []);
  return (
    <span className="flex min-w-0 flex-1">
      <Input
        ref={field}
        size="sm"
        autoComplete="off"
        aria-label={TAG_ROWS_COPY.part.name}
        data-slot="tag-name-field"
        className="w-full"
        value={draft}
        onValueChange={(value: string) => onDraft(value)}
      />
    </span>
  );
}

/**
 * One sideways strip of chips, one of them chosen (board `.ts-strip`): it scrolls, never wraps, so the row keeps its
 * height. The chosen chip is brought into view and focused; the arrow keys move the choice.
 */
function Strip({
  label,
  choices,
  chosen,
  onChoose,
  large,
}: {
  label: string;
  choices: readonly { value: string; label: string }[];
  chosen: string;
  onChoose: (value: string) => void;
  large: boolean;
}) {
  const strip = useRef<HTMLDivElement>(null);
  const focused = useRef(false);
  const [edges, setEdges] = useState<ScrollEdges>({ start: false, end: false });
  const measure = () => {
    const host = strip.current;
    if (host === null) return;
    const next = computeScrollEdges(host.scrollLeft, host.scrollWidth, host.clientWidth);
    setEdges((now) => (now.start === next.start && now.end === next.end ? now : next));
  };
  useLayoutEffect(() => {
    const host = strip.current;
    const on = host?.querySelector<HTMLButtonElement>('[aria-checked="true"]');
    if (host === null || host === undefined) return;
    if (on !== null && on !== undefined) {
      host.scrollLeft = Math.max(0, on.offsetLeft - host.offsetLeft - (host.clientWidth - on.offsetWidth) / 2);
      if (!focused.current) {
        focused.current = true;
        on.focus({ preventScroll: true });
      }
    }
    measure();
  });
  const mask = edgeFadeMask(edges);
  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const at = choices.findIndex((choice) => choice.value === chosen);
    const next = choices[Math.min(choices.length - 1, Math.max(0, at + step))];
    if (next === undefined) return;
    onChoose(next.value);
    requestAnimationFrame(() =>
      strip.current?.querySelector<HTMLButtonElement>(`[data-choice="${CSS.escape(next.value)}"]`)?.focus(),
    );
  };
  return (
    <div
      ref={strip}
      role="radiogroup"
      aria-label={label}
      data-slot="tag-strip"
      onKeyDown={move}
      onScroll={measure}
      style={mask === undefined ? undefined : { maskImage: mask, WebkitMaskImage: mask }}
      className="flex min-w-0 flex-1 flex-nowrap items-center gap-(--cue-space-2) overflow-x-auto px-px [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      {choices.map((choice) => {
        const on = choice.value === chosen;
        return (
          // biome-ignore lint/a11y/useSemanticElements: one chip of a strip's choices, as the board draws it.
          <button
            key={choice.value}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={choice.label}
            tabIndex={on ? 0 : -1}
            data-choice={choice.value}
            onClick={() => onChoose(choice.value)}
            className={`flex h-control-sm shrink-0 cursor-pointer items-center justify-center rounded-full border px-(--cue-space-3) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus ${
              large ? 'text-(length:--cue-text-body)' : 'text-(length:--cue-text-ui)'
            } ${on ? 'border-accent bg-(--cue-accent-soft) font-medium text-accent' : 'border-border bg-bg text-fg-muted hover:border-accent'}`}
          >
            {large ? <span aria-hidden="true">{choice.value}</span> : choice.label}
          </button>
        );
      })}
    </div>
  );
}

/** A quiet mark beside what the draft changed and is not applied yet: a dot and the word, never a stripe. */
export function ChangedMark() {
  return (
    <span
      data-slot="tag-changed"
      className="inline-flex shrink-0 items-center gap-(--cue-space-1) text-(length:--cue-text-label) text-warn"
    >
      <span aria-hidden="true" className="size-[0.375rem] shrink-0 rounded-full bg-warn" />
      {TAG_ROWS_COPY.changed}
    </span>
  );
}
