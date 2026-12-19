/**
 * An agent's turn as Claude at work (0.37 round 4, design 2026-10-30 §2), drawn as the owner's reference draws one —
 * text first, in the turn's own flow, with no card or panel round the agent's words — from cue-ui's elements:
 *
 * - **the turn opens with one quiet line** (`WorkCollapse`): "Working for 42s, 3 tool calls so far" while it runs, open;
 *   "Worked for 1m 26s and made 7 tool calls" once it is done, folded, so the turn shows only its final words. Opened, it
 *   shows everything it did on the way, in order;
 * - **its thinking**, collapsed (`ReasoningPanel`): "Thinking" while it streams, "Thought for 6s" once it has;
 * - **its words on the way** as plain paragraphs, inline code in mono; the words still coming in, word by word
 *   (`StreamingText`);
 * - **its look-ups**, in plain words (`tools.ts`), never as code: a run of them one after another is one muted line that
 *   opens (`ToolGroup`, inline: "Looked things up in rgc/slack", its count beside it), into one short line per look-up —
 *   an icon, "Searched rgc/slack for "deploy" from @david", its result on the right ("14 messages · newest yesterday").
 *   A look-up alone is that line by itself. Opened, a look-up shows what it was asked, the tool's id small, and what it
 *   returned as outside text: every sender value in its envelope, shown as written and never followed;
 * - **while it runs**, the transcript's foot says what it is doing now (`TailStatus`), one row for the whole
 *   transcript: the look-up under way, its thinking, or its stage, and how long it has been.
 *
 * What the model and the tools wrote is text everywhere here: no markdown, links, images or HTML (workflows design
 * §10.4). Open states are this file's, kept by each part's id, so a part stays open as the turn grows.
 */
import { Spinner } from '@cueplusplus/ui';
import {
  ReasoningPanel,
  type ReasoningStep,
  StreamingText,
  TailStatus,
  ToolGroup,
  WorkCollapse,
} from '@cueplusplus/ui/elements';
import {
  ChevronRight,
  CircleCheck,
  Contact,
  Hash,
  Inbox,
  type LucideIcon,
  Mail,
  MessagesSquare,
  Search,
  Shrink,
  Tag,
  Users,
  Workflow,
  Wrench,
  X,
} from 'lucide-react';
import { useState } from 'react';
import { COPY } from '../../../copy.ts';
import { splitEnvelopes } from '../../../envelope.ts';
import { WORK_COPY } from './copy.ts';
import { type ActivityLine, clockWords, elapsedWords, lineWords, type WorkPart } from './frames.ts';
import { lookupAccount, lookupAccounts, lookupWords, summaryWords, toolId } from './tools.ts';

type ToolPart = Extract<WorkPart, { kind: 'tool' }>;
type ThinkingPart = Extract<WorkPart, { kind: 'thinking' }>;

/** Text as its parts: plain, and `inline code` in backticks, which shows in mono. Nothing else is read. */
export function codeSegments(text: string): { text: string; mono?: boolean }[] {
  return text
    .split(/(`[^`\n]+`)/u)
    .filter((part) => part !== '')
    .map((part) =>
      part.length > 2 && part.startsWith('`') && part.endsWith('`')
        ? { text: part.slice(1, -1), mono: true }
        : { text: part },
    );
}

/** The agent's words, settled: a paragraph per blank line, inline code in mono, and nothing read as markup. */
export function Words({ text }: { text: string }) {
  const paragraphs = text
    .split(/\n\s*\n/u)
    .map((each) => each.trim())
    .filter((each) => each !== '');
  return (
    <div data-slot="agent-words" className="flex flex-col gap-(--cue-space-2) text-fg">
      {paragraphs.map((paragraph, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the paragraphs come in the text's order and never move.
        <p key={index} className="whitespace-pre-wrap break-words">
          {codeSegments(paragraph).map((part, at) =>
            part.mono === true ? (
              // biome-ignore lint/suspicious/noArrayIndexKey: as above.
              <code key={at} className="rounded-control bg-surface-2 px-(--cue-space-1) font-mono">
                {part.text}
              </code>
            ) : (
              // biome-ignore lint/suspicious/noArrayIndexKey: as above.
              <span key={at}>{part.text}</span>
            ),
          )}
        </p>
      ))}
    </div>
  );
}

/** The words while they stream: the newest coming in, word by word. */
function Streaming({ text }: { text: string }) {
  const segments = codeSegments(text.replace(/\s+/gu, ' '));
  const count = segments.reduce((total, part) => total + part.text.split(' ').length, 0);
  return (
    <StreamingText
      data-slot="agent-words-streaming"
      segments={segments}
      count={count}
      streaming
      className="min-h-0 max-w-none text-fg"
    />
  );
}

/** Thinking as `ReasoningPanel`'s steps: a step a paragraph, its first sentence its title. */
export function thinkingSteps(text: string): ReasoningStep[] {
  return text
    .split(/\n\s*\n/u)
    .map((each) => each.trim())
    .filter((each) => each !== '')
    .map((paragraph, index) => {
      const sentence = /^.{1,90}?[.!?:](?=\s|$)/u.exec(paragraph)?.[0] ?? '';
      const title = sentence === '' ? paragraph.slice(0, 60) : sentence;
      const body = paragraph.slice(title.length).trim();
      // A step's title is its key: two the same are told apart by their place.
      return { title: `${title}${'​'.repeat(index)}`, body };
    });
}

/** How long, as a word: "6s", "1m 12s". */
function spentWords(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m${seconds % 60 === 0 ? '' : ` ${seconds % 60}s`}`;
}

function Thinking({
  part,
  now,
  open,
  onOpen,
}: {
  part: ThinkingPart;
  now: number;
  open: boolean;
  onOpen: (open: boolean) => void;
}) {
  const live = part.endedAt === null;
  const steps = thinkingSteps(part.text);
  return (
    <div data-slot="agent-thinking" data-state={live ? 'live' : 'done'}>
      <ReasoningPanel
        steps={steps}
        visibleSteps={steps.length}
        streaming={live}
        open={open}
        onOpenChange={onOpen}
        restingLabel={WORK_COPY.thought(spentWords((part.endedAt ?? now) - part.startedAt))}
        {...(live ? { elapsed: spentWords(now - part.startedAt) } : {})}
        className="max-w-none"
      />
    </div>
  );
}

/** A look-up's state, as the elements draw it. */
function stateOf(part: ToolPart): 'running' | 'done' | 'failed' {
  if (part.result === null) return part.endedAt === null ? 'running' : 'failed';
  return part.result.ok ? 'done' : 'failed';
}

/** A look-up's result, in words, for its line. */
function resultWords(part: ToolPart, now: number, chosen: readonly string[] | null): string {
  // Under way, how long it has taken (board `describe.html`: "Listing acme/slack's channels 0:03").
  if (part.result === null) return part.endedAt === null ? clockWords(now - part.startedAt) : WORK_COPY.unanswered;
  if (!part.result.ok || part.result.summary.kind === 'error') return refusedWhy(part, chosen);
  return summaryWords(part.result.summary, now);
}

/**
 * Why a look-up was refused, in words (security review L3): the account it named was not one the person chose, or the
 * tool's own closed code said what was wrong; never "looked things up" for a look-up that looked at nothing.
 */
function refusedWhy(part: ToolPart, chosen: readonly string[] | null): string {
  if (outsideChosen(part, chosen) !== null) return WORK_COPY.notChosen;
  const code = part.result?.summary.kind === 'error' ? part.result.summary.code : null;
  if (code === 'NOT_FOUND') return WORK_COPY.notFound;
  if (code === 'USAGE') return WORK_COPY.askedWrong;
  return WORK_COPY.failed;
}

/** The first account a look-up named that the turn was not let look in, or null. */
function outsideChosen(part: ToolPart, chosen: readonly string[] | null): string | null {
  return lookupAccounts(part.input).find((account) => chosen === null || !chosen.includes(account)) ?? null;
}

/** Whether a look-up was refused: it answered, and not with what it looked up. */
const refused = (part: ToolPart) => part.result !== null && (!part.result.ok || part.result.summary.kind === 'error');

/** Each look-up's icon, by what it does: a search, a person, a channel, a mailbox, a workflow. */
function iconOf(name: string): LucideIcon {
  const id = toolId(name);
  if (id.endsWith('_search') && id !== 'gmail_contacts_search') return Search;
  if (id === 'gmail_contacts_search') return Contact;
  if (id === 'slack_people') return Users;
  if (id === 'slack_channels') return Hash;
  if (id === 'slack_read' || id === 'slack_thread') return MessagesSquare;
  if (id === 'gmail_message_get' || id === 'gmail_thread_get') return Mail;
  if (id === 'gmail_labels_list') return Tag;
  if (id.startsWith('gmail_inbox') || id.startsWith('slack_workspace')) return Inbox;
  if (id === 'events_rule_check' || id === 'events_rule_test') return CircleCheck;
  if (id === 'events_rule_simplify') return Shrink;
  if (id.startsWith('events_')) return Workflow;
  return Wrench;
}

/**
 * One look-up as one short line: its icon, what it did in words, and its result on the right. Pressed, it opens to
 * what it was asked — the tool's id small, then each field — and what it returned, as outside text.
 */
export function Lookup({
  part,
  now,
  open,
  onOpen,
  chosen = null,
}: {
  part: ToolPart;
  now: number;
  open: boolean;
  onOpen: (open: boolean) => void;
  /** The accounts the turn was let look in: a look-up refused for another says so. */
  chosen?: readonly string[] | null;
}) {
  const words = lookupWords(part.name, part.input);
  const state = refused(part) ? 'failed' : stateOf(part);
  const Icon = iconOf(part.name);
  const content = part.result?.content ?? null;
  const result = resultWords(part, now, chosen);
  // A refused look-up names the account it could not look in: one not chosen first, else the one it named.
  const account = outsideChosen(part, chosen) ?? lookupAccount(part.input);
  return (
    <div data-slot="lookup" data-tool={toolId(part.name)} data-state={state} className="flex min-w-0 flex-col">
      <button
        type="button"
        aria-expanded={open}
        // The tool's id, for whoever wants it, as the line's tooltip only: the line says what it did in words.
        title={toolId(part.name)}
        onClick={() => onOpen(!open)}
        className="group/lookup flex min-h-control-sm min-w-0 items-center gap-(--cue-space-2) rounded-control px-(--cue-space-1) text-left text-(length:--cue-text-ui) hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-(--cue-focus)"
      >
        <Icon aria-hidden="true" className="size-(--cue-icon-sm) shrink-0 text-fg-subtle" />
        <span data-slot="lookup-title" className="min-w-0 flex-1 truncate text-fg-muted group-hover/lookup:text-fg">
          {refused(part)
            ? account === null
              ? WORK_COPY.couldNot
              : WORK_COPY.couldNotIn(account)
            : `${state === 'running' ? words.active : words.done}${words.target === '' ? '' : ` ${words.target}`}`}
        </span>
        <span data-slot="lookup-result" className="shrink-0 text-(length:--cue-text-label) text-fg-subtle tabular-nums">
          {result}
        </span>
        {state === 'running' ? (
          <Spinner size="sm" label={WORK_COPY.lookingNow} />
        ) : state === 'failed' ? (
          <X aria-label={WORK_COPY.failedMark} className="size-(--cue-icon-sm) shrink-0 text-danger" />
        ) : null}
        <ChevronRight
          aria-hidden="true"
          className={`size-(--cue-icon-sm) shrink-0 text-fg-subtle transition-transform motion-reduce:transition-none ${open ? 'rotate-90' : ''}`}
        />
      </button>
      {open ? (
        <section
          aria-label={WORK_COPY.returned}
          data-slot="lookup-open"
          className="flex flex-col gap-(--cue-space-1) py-(--cue-space-1) ps-(--cue-space-6)"
        >
          {content === null || content === '' ? (
            <p className="text-(length:--cue-text-label) text-fg-subtle">{WORK_COPY.nothingShown}</p>
          ) : (
            <div data-slot="lookup-content" className="flex flex-col gap-(--cue-space-1)">
              <p data-slot="lookup-outside" className="text-(length:--cue-text-label) text-fg-subtle">
                {WORK_COPY.fromOutside}
              </p>
              <ResultText text={content} />
            </div>
          )}
        </section>
      ) : null}
    </div>
  );
}

/**
 * What a look-up returned, as quote lines: what the CLI wrote round it (a sender's id, a channel) muted, and each value
 * a sender wrote — inside its untrusted-content envelope — as plain text, never read as markup. One label over the
 * whole result says it is from outside; each value says so to a screen reader and on hover, with no badge of its own.
 */
function ResultText({ text }: { text: string }) {
  return (
    <p
      data-slot="lookup-text"
      className="max-h-72 overflow-y-auto whitespace-pre-wrap break-words border-border border-s-2 ps-(--cue-space-3) text-(length:--cue-text-label) text-fg-muted"
    >
      {splitEnvelopes(text).map((part, index) =>
        part.kind === 'outside' ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: the parts come in the text's order and never move.
          <span key={index} data-slot="from-outside" title={COPY.fromOutside} className="text-fg">
            <span className="sr-only">{`${COPY.fromOutside}: `}</span>
            {part.text}
          </span>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: as above.
          <span key={index}>{part.text}</span>
        ),
      )}
    </p>
  );
}

/** The accounts a run of look-ups was about, said once: "in rgc/slack", "in rgc/slack and cue/gmail". */
function accountsWords(parts: readonly ToolPart[]): string {
  // Only the accounts it did look in (security review L3): a refused look-up looked at nothing.
  const accounts = [...new Set(parts.flatMap((part) => (refused(part) ? [] : lookupAccounts(part.input))))];
  if (accounts.length === 0) return '';
  const last = accounts.at(-1) ?? '';
  return ` in ${accounts.length === 1 ? last : `${accounts.slice(0, -1).join(', ')} and ${last}`}`;
}

/** A run of look-ups, one after another: one muted line, its count beside it, that opens to a line for each. */
function Lookups({
  parts,
  now,
  isOpen,
  onOpen,
  chosen,
}: {
  parts: readonly ToolPart[];
  now: number;
  isOpen: (key: string) => boolean;
  onOpen: (key: string, open: boolean) => void;
  chosen: readonly string[] | null;
}) {
  const running = parts.some((part) => stateOf(part) === 'running');
  // A run that looked at nothing — every look-up refused — says so, never that it looked things up (L3).
  const label = running
    ? `${WORK_COPY.lookingUp}${accountsWords(parts)}`
    : parts.every(refused)
      ? WORK_COPY.couldNotAny
      : `${WORK_COPY.lookedUp}${accountsWords(parts)}`;
  const key = `group:${parts[0]?.id ?? 0}`;
  const byId = new Map(parts.map((part) => [String(part.id), part]));
  return (
    <div data-slot="lookups" data-count={parts.length} className="text-fg-muted">
      <ToolGroup
        variant="inline"
        label={label}
        open={isOpen(key)}
        onOpenChange={(open) => onOpen(key, open)}
        tools={parts.map((part) => {
          const words = lookupWords(part.name, part.input);
          return {
            id: String(part.id),
            name: words.active,
            target: words.target,
            state: refused(part) ? 'failed' : stateOf(part),
          };
        })}
        renderTool={(tool) => {
          const part = byId.get(tool.id);
          return part === undefined ? null : (
            <div className="ps-(--cue-space-5)">
              <Lookup
                part={part}
                now={now}
                open={isOpen(`tool:${part.id}`)}
                onOpen={(open) => onOpen(`tool:${part.id}`, open)}
                chosen={chosen}
              />
            </div>
          );
        }}
      />
    </div>
  );
}

/** Whether a run is a run of look-ups. */
const isRun = (run: WorkPart | ActivityLine | readonly ToolPart[]): run is readonly ToolPart[] => Array.isArray(run);

/**
 * The work as it is drawn: while the turn runs, each look-up a line of its own as it comes (board `describe.html`,
 * Working); once it is done, a run of look-ups one after another is one line that opens to them.
 */
function runsOf(
  work: readonly (WorkPart | ActivityLine)[],
  live = false,
): (WorkPart | ActivityLine | readonly ToolPart[])[] {
  if (live) return [...work];
  const runs: (WorkPart | ActivityLine | ToolPart[])[] = [];
  for (const part of work) {
    const last = runs.at(-1);
    const tool = 'kind' in part && part.kind === 'tool';
    if (tool && Array.isArray(last)) last.push(part);
    else runs.push(tool ? [part] : part);
  }
  return runs.map((run) => (Array.isArray(run) && run.length === 1 ? (run[0] as ToolPart) : run));
}

/** The stages and the work, in the order they began; the work alone, in its own order, when none is kept. */
function inOrder(
  work: readonly WorkPart[],
  lines: readonly ActivityLine[],
  order: readonly string[] | undefined,
): (WorkPart | ActivityLine)[] {
  if (order === undefined) return [...work];
  const parts = new Map(work.map((part) => [`p${part.id}`, part]));
  const stages = new Map(lines.map((line) => [`l${line.id}`, line]));
  return order.flatMap((key) => parts.get(key) ?? stages.get(key) ?? []);
}

/** A stage, as a quiet one-line row: muted once done, a little brighter with its time while under way. */
function StageRow({ line, now }: { line: ActivityLine; now: number }) {
  const live = line.endedAt === null;
  return (
    <p
      data-line={line.stage}
      data-state={live ? 'live' : 'done'}
      className={`flex items-baseline gap-(--cue-space-2) text-(length:--cue-text-ui) ${live ? 'text-fg-muted' : 'text-fg-subtle'}`}
    >
      <span>{lineWords(line)}</span>
      {live ? (
        <span data-slot="elapsed" className="text-fg-subtle tabular-nums">
          {elapsedWords(now - line.startedAt)}
        </span>
      ) : null}
    </p>
  );
}

/** The stages the agent's own work stands for, once there is some: reading, the names, and writing its answer. */
const STOOD_FOR_BY_WORK: ReadonlySet<ActivityLine['stage']> = new Set(['reading', 'names', 'writing']);

/** The words of the turn's work, done: its look-ups counted. */
export function workCount(work: readonly WorkPart[]): number {
  return work.filter((part) => part.kind === 'tool').length;
}

export interface AgentWorkProps {
  readonly work: readonly WorkPart[];
  /** Its stages, as quiet one-line rows: "Reading your description", "Checking the draft". */
  readonly lines?: readonly ActivityLine[];
  /** The stages and the work in the order they began (`l<id>`, `p<id>`); without it, the work alone. */
  readonly order?: readonly string[];
  /** Whether the turn is still running: its work is drawn as it comes, and folds once it is done. */
  readonly live: boolean;
  readonly startedAt: number;
  readonly endedAt: number | null;
  readonly now: number;
  /** The accounts the turn was let look in (round 4 §3.5): a look-up refused for another says so. */
  readonly chosen?: readonly string[] | null;
}

/**
 * A turn's work: drawn as it comes while the turn runs; once it is done, folded under one quiet line — "Worked for 42s
 * · 4 steps" — so the turn shows only its final words, which the person opens and folds.
 */
export function AgentWork({
  work,
  lines: allLines = [],
  order,
  live,
  startedAt,
  endedAt,
  now,
  chosen = null,
}: AgentWorkProps) {
  // With the agent's own work to show, the stages it stands for are not shown beside it (owner feedback 2026-10-30:
  // "Read your description", "Writing the draft" read as made up next to what the session really did). The event
  // service's own steps stay: checking the draft, fixing it, asking, waiting on a provider.
  const lines = work.length === 0 ? allLines : allLines.filter((line) => !STOOD_FOR_BY_WORK.has(line.stage));
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set());
  // Null until the person opens or folds it: open while it runs, folded once it is done.
  const [shown, setShown] = useState<boolean | null>(null);
  const isOpen = (key: string) => opened.has(key);
  const onOpen = (key: string, open: boolean) =>
    setOpened((before) => {
      const next = new Set(before);
      if (open) next.add(key);
      else next.delete(key);
      return next;
    });
  const last = work.at(-1);
  const parts = runsOf(inOrder(work, lines, order), live).map((run) => {
    if (isRun(run))
      return (
        <Lookups key={`run:${run[0]?.id}`} parts={run} now={now} isOpen={isOpen} onOpen={onOpen} chosen={chosen} />
      );
    if (!('kind' in run))
      // A stage is under way only while it is the last thing that began: once Claude moved on, it was done.
      return (
        <StageRow
          key={`line:${run.id}`}
          line={live && order?.at(-1) === `l${run.id}` ? run : { ...run, endedAt: run.endedAt ?? now }}
          now={now}
        />
      );
    const part = run as WorkPart;
    if (part.kind === 'tool')
      return (
        <Lookup
          key={part.id}
          part={part}
          now={now}
          open={isOpen(`tool:${part.id}`)}
          onOpen={(open) => onOpen(`tool:${part.id}`, open)}
          chosen={chosen}
        />
      );
    if (part.kind === 'thinking')
      return (
        <Thinking
          key={part.id}
          part={part}
          now={now}
          open={isOpen(`thinking:${part.id}`)}
          onOpen={(open) => onOpen(`thinking:${part.id}`, open)}
        />
      );
    return live && part === last ? (
      <Streaming key={part.id} text={part.text} />
    ) : (
      <Words key={part.id} text={part.text} />
    );
  });
  // While it works, its work is drawn as it comes, with no line over it: the transcript's foot says how long.
  if (live)
    return parts.length === 0 ? null : (
      <div data-slot="agent-work" data-live="true" className="flex flex-col gap-(--cue-space-3)">
        {parts}
      </div>
    );
  // A turn done with nothing on the way has nothing to fold.
  if (work.length === 0 && lines.length === 0) return null;
  const open = shown ?? false;
  const steps = workCount(work);
  return (
    <div
      data-slot="agent-work"
      data-folded={open ? 'false' : 'true'}
      className="border-border border-b pb-(--cue-space-2)"
    >
      <WorkCollapse
        label={WORK_COPY.worked(spentWords(Math.max(0, (endedAt ?? now) - startedAt)), steps)}
        open={open}
        onOpenChange={setShown}
      >
        {parts.length === 0 ? undefined : (
          <div className="flex flex-col gap-(--cue-space-3) pt-(--cue-space-1)">{parts}</div>
        )}
      </WorkCollapse>
    </div>
  );
}

/** What the turn is doing now, as the transcript's foot says it: a look-up, its thinking, or its stage. */
export function tailAction(
  work: readonly WorkPart[],
  lines: readonly ActivityLine[],
  stopping: boolean,
  order?: readonly string[],
): string {
  if (stopping) return WORK_COPY.stopping;
  const tool = work.findLast(
    (part): part is ToolPart => part.kind === 'tool' && part.result === null && part.endedAt === null,
  );
  if (tool !== undefined) {
    const words = lookupWords(tool.name, tool.input);
    return `${[words.active, words.target].filter((each) => each !== '').join(' ')}…`;
  }
  // What began last says what it is doing: a stage, its thinking, or its words.
  const latest = order?.at(-1);
  const line = latest?.startsWith('l') ? lines.find((each) => `l${each.id}` === latest) : undefined;
  if (line !== undefined && line.endedAt === null) return lineWords(line);
  const last = work.at(-1);
  if (last?.kind === 'thinking' && last.endedAt === null) return WORK_COPY.thinking;
  if (last?.kind === 'text') return WORK_COPY.writing;
  if (order === undefined) {
    const live = lines.findLast((each) => each.endedAt === null);
    if (live !== undefined) return lineWords(live);
  }
  return WORK_COPY.working;
}

/** The transcript's foot while a turn runs: what it is doing, and for how long. One per transcript. */
export function WorkTail({
  work,
  lines,
  order,
  stopping,
  startedAt,
  now,
}: {
  work: readonly WorkPart[];
  lines: readonly ActivityLine[];
  order?: readonly string[];
  stopping: boolean;
  startedAt: number;
  now: number;
}) {
  return (
    <div data-slot="work-tail">
      <TailStatus action={tailAction(work, lines, stopping, order)} detail={clockWords(now - startedAt)} />
    </div>
  );
}
