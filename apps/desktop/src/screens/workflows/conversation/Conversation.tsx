/**
 * Describe it as a conversation (0.37 round 3 §1.1, §1.3, §1.7, §1.12; round 4, design 2026-10-30 §1.1, §2): the
 * person and the agent, turn by turn, as Claude's own chats draw one —
 *
 * - **the transcript** (cue-ui's `MessageList`): one centred column, text first. It follows the newest turn, and lets
 *   go when the person scrolls up to read, offering a way back to the latest;
 * - **the person's message** in a quiet filled box with a small label, and under it, on the right, a copy button and
 *   its time (the owner's reference: a turn in their Blocks session);
 * - **the agent's turn** with no box round it, as Claude at work (`Work.tsx`): one quiet line, "Worked for 1m 26s",
 *   that folds away everything it did on the way, then its reply (`Reply.tsx`): its final words, what its draft
 *   changed, what is left to fix, and its questions, one at a time, inside the turn that asks them; under a finished
 *   turn, a copy button and its time;
 * - **the test cases it suggests last** (owner feedback 2026-11-03: "this example should be at the very last, after
 *   the workflow is completed and defined"): the newest proposal, offered under the conversation's last turn once the
 *   workflow is finished — that turn asks nothing, and its draft reads and checks. Until then one quiet line says they
 *   are coming; once kept, what became of them stays in the turn that proposed them;
 * - **while a turn runs**, one line at the transcript's foot says what it is doing and for how long, and **Stop** takes
 *   Send's place in the composer; the conversation's ⋯, in the page's header row, holds **Open in Claude** (the command
 *   that opens the session in the person's terminal, to read, with no tools) and the session's id;
 * - **before anything is said** on a saved workflow, what it may look things up in and who drafts it (`LookupChoice`);
 * - **a composer** at the foot (`Composer`), "Tell it what to change…", with a "Talking about: <step> ×" chip when a
 *   step is picked, and under it, small, who drafts and what it may look things up in.
 *
 * It is drawn two ways: as the page (`full`), a centred column, while a new workflow has no draft to show yet; and as
 * the left pane beside the canvas (`pane`) once it has one, or when Describe it opens on a saved workflow.
 *
 * Everything the model and its tools wrote — its words, thinking, look-ups, questions, the cases it proposes — is
 * outside text: shown as text, never as markup. The step the person picks on the draft is the topic, and the steps the
 * agent's reply names are buttons that select them on the canvas.
 */
import { AlertDialog, Button, Chip, Composer, DropdownMenu, IconButton, MessageList } from '@cueplusplus/ui';
import { Copy, Ellipsis, X } from 'lucide-react';
import { type ReactNode, useEffect, useId, useState } from 'react';
import type { AccountNames } from '../../../account-aliases.ts';
import { useBridge } from '../../../bridge-context.tsx';
import { OutsideText, SenderWords } from '../../../components/OutsideText.tsx';
import { UntrustedText } from '../../../components/UntrustedText.tsx';
import type { JsonObject } from '../../../rule-editor/model.ts';
import { stepSentence } from '../../../workflows/canvas.ts';
import type { DescribeCaseV1 } from '../../../workflows/conversation-types.ts';
import { Problem } from '../../events/parts.tsx';
import { DESCRIBE_COPY } from '../Describe.tsx';
import { StepWords } from '../StepWords.tsx';
import { CONVERSATION_COPY as COPY, REPLY_COPY, START_COPY, WRITEUP_COPY } from './copy.ts';
import { isSessionId } from './frames.ts';
import { ProposedCases, Replied } from './Reply.tsx';
import { type LookupAccount, LookupChoice } from './Start.tsx';
import { type Conversation, type SentAnswer, stepIdsOf, type TurnEntry, WORDS_MAX } from './use-conversation.ts';
import { AgentWork, Words, WorkTail } from './Work.tsx';
import type { WriteupEntry } from './writeup-words.ts';

/** A word single-quoted for a POSIX shell: a `'` in it closes the quote, is escaped, and opens it again. */
function quoted(word: string): string {
  return `'${word.replaceAll("'", `'\\''`)}'`;
}

/**
 * The flags Open in Claude passes besides `--resume`: those of every Describe it turn (`CLAUDE_CLI_FLAGS` in the CLI's
 * `domain/claude-cli.ts`) that make sense for a person looking at the conversation — `--safe-mode` (none of their
 * CLAUDE.md, hooks, plugins or MCP servers), `--tools ""` (no tool at all), and `--strict-mcp-config` with an empty
 * `--mcp-config` (no MCP server, whatever is configured elsewhere). The session holds examples written by other people
 * and the model's own text, so it is never opened with more than it ran with (M2). Print mode and its stream flags, and
 * `--permission-prompts none`, are a turn's own and stay out.
 */
const OPEN_FLAGS = ['--safe-mode', '--tools', '', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}'] as const;

/** A control character, which no folder pasted into a terminal may carry. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it finds.
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/u;

/**
 * The command that opens a session in Claude, in its folder (§1.2), with no tools as Describe it ran it (M2): `cd` into
 * the folder, then `claude --resume` with the session's id and the pinned flags; the folder, the id and each flag's
 * value single-quoted for a POSIX shell. Null — no command is offered — unless the id is a UUID (L7) and the folder has
 * no control character in it.
 */
export function openInClaudeCommand(session: { id: string; folder: string }): string | null {
  if (!isSessionId(session.id) || CONTROL.test(session.folder)) return null;
  return `cd ${quoted(session.folder)} && claude --resume ${quoted(session.id)} ${OPEN_FLAGS.map((flag) =>
    flag.startsWith('--') ? flag : quoted(flag),
  ).join(' ')}`;
}

/** The time now, a second at a time while `ticking`: the line under way says how long it has been. */
function useNow(ticking: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [ticking]);
  return now;
}

const WHEN = new Intl.DateTimeFormat('en-GB', { dateStyle: 'short', timeStyle: 'short' });

/** Under a message: a button that copies its words, and when it was said. */
function Meta({ text, at, end }: { text: string | null; at: number | null; end: boolean }) {
  const bridge = useBridge();
  const [copied, setCopied] = useState(false);
  return (
    <div
      data-slot="message-meta"
      className={`flex items-center gap-(--cue-space-1) text-(length:--cue-text-label) text-fg-subtle ${end ? 'justify-end' : ''}`}
    >
      {text === null || text === '' ? null : (
        <IconButton
          size="sm"
          variant="ghost"
          icon={Copy}
          aria-label={copied ? COPY.copiedWords : COPY.copyWords}
          title={copied ? COPY.copiedWords : COPY.copyWords}
          onClick={() =>
            bridge.copyText(text).then(
              () => setCopied(true),
              () => setCopied(false),
            )
          }
        />
      )}
      {at === null ? null : <time dateTime={new Date(at).toISOString()}>{WHEN.format(at)}</time>}
    </div>
  );
}

/**
 * The person's own box: a quiet filled one. A small label over it says whose words they are, except over their own
 * message, which the box alone says (board `describe.html`); a screen reader still hears it.
 */
function PersonBox({
  label,
  children,
  slot,
  quiet = false,
  writeup = false,
}: {
  label: string;
  children: ReactNode;
  slot: string;
  quiet?: boolean;
  /** It is the write-up Describe it started from (hand-over §5). */
  writeup?: boolean;
}) {
  return (
    <div
      data-slot={slot}
      {...(writeup ? { 'data-writeup': '' } : {})}
      className="flex flex-col gap-(--cue-space-1) rounded-surface bg-surface-2 px-(--cue-space-4) py-(--cue-space-3)"
    >
      <span className={quiet ? 'sr-only' : 'text-(length:--cue-text-label) text-fg-muted'}>{label}</span>
      <div className="text-fg">{children}</div>
    </div>
  );
}

/**
 * What the person said: their message, with the step it was about, and under it a copy button and its time. Words
 * Discover wrote that they did not edit are marked From Discover, and stay someone else's (discover workflows §7).
 */
function Said({
  text,
  about,
  at,
  document,
  names,
  discover = false,
}: {
  text: string;
  about: string | null;
  at: number;
  document: JsonObject;
  names: AccountNames;
  discover?: boolean;
}) {
  return (
    <div className="flex flex-col gap-(--cue-space-1)">
      <PersonBox label={COPY.you} slot="person-message" quiet>
        {about === null ? null : (
          <span className="block text-(length:--cue-text-label) text-fg-muted">
            {`${COPY.about}: `}
            <StepWords parts={stepSentence(document, about)} names={names} />
          </span>
        )}
        {discover ? (
          <span data-slot="from-discover" className="flex flex-col items-start gap-(--cue-space-1)">
            <Chip tone="accent" variant="tinted">
              {START_COPY.fromDiscover}
            </Chip>
            <SenderWords text={text} />
          </span>
        ) : (
          <UntrustedText text={text} />
        )}
      </PersonBox>
      <Meta text={text} at={at} end />
    </div>
  );
}

/**
 * Describe it's first message from a write-up (hand-over §5; board `#describe`, `#describe-open`): folded, From Discover
 * · What was seen · the title, then "7 parts · 11 examples"; unfolded, a part a row. The model's lines are someone
 * else's words; a part the person changed is marked Yours, its lines their own. What the person wrote before Use what was
 * seen (kept findings design 2026-11-23 §10) is the first row, You wrote, theirs.
 */
function WriteupSaid({ writeup, at }: { writeup: WriteupEntry; at: number }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col gap-(--cue-space-1)">
      <PersonBox label={COPY.you} slot="person-message" quiet writeup>
        <span className="flex flex-col items-start gap-(--cue-space-2)">
          <span className="flex flex-wrap items-center gap-(--cue-space-2)">
            <Chip tone="accent" variant="tinted" data-slot="from-discover">
              {START_COPY.fromDiscover}
            </Chip>
            <span className="font-semibold text-fg">{WRITEUP_COPY.heading}</span>
            <span data-slot="writeup-title" className="text-(length:--cue-text-ui) text-fg-muted">
              <SenderWords text={writeup.title} />
            </span>
          </span>
          {!open ? null : (
            <dl
              data-slot="writeup-rows"
              className="m-0 grid w-full grid-cols-[7rem_minmax(0,1fr)] gap-x-(--cue-space-3) gap-y-(--cue-space-1) text-(length:--cue-text-ui)"
            >
              {[
                ...(writeup.typed === null
                  ? []
                  : [
                      <div key="typed" data-slot="writeup-row" className="contents">
                        <dt className="text-fg-subtle">{WRITEUP_COPY.youWrote}</dt>
                        <dd data-slot="writeup-typed" className="m-0 min-w-0 whitespace-pre-wrap break-words text-fg">
                          {writeup.typed}
                        </dd>
                      </div>,
                    ]),
                ...writeup.parts.map((part) => (
                  <div key={part.label} data-slot="writeup-row" className="contents">
                    <dt className="flex flex-wrap items-start gap-(--cue-space-1) text-fg-subtle">
                      <span>{part.label}</span>
                      {part.yours ? (
                        <Chip tone="accent" variant="tinted">
                          {WRITEUP_COPY.yours}
                        </Chip>
                      ) : null}
                    </dt>
                    <dd className="m-0 min-w-0 text-fg">
                      {part.yours ? (
                        <UntrustedText text={part.lines.join(' · ')} />
                      ) : (
                        <SenderWords text={part.lines.join(' · ')} />
                      )}
                    </dd>
                  </div>
                )),
                <div key="examples" data-slot="writeup-row" className="contents">
                  <dt className="text-fg-subtle">{WRITEUP_COPY.examplesLabel}</dt>
                  <dd className="m-0 min-w-0 text-fg">{WRITEUP_COPY.examplesLine(writeup.examples)}</dd>
                </div>,
              ]}
            </dl>
          )}
          <button
            type="button"
            data-slot="writeup-fold"
            aria-expanded={open}
            onClick={() => setOpen((was) => !was)}
            className="cursor-pointer border-0 bg-transparent p-0 text-(length:--cue-text-label) text-fg-muted hover:text-fg"
          >
            {open ? WRITEUP_COPY.fold : WRITEUP_COPY.folded(writeup.parts.length, writeup.examples)}
          </button>
        </span>
      </PersonBox>
      <Meta text={null} at={at} end />
    </div>
  );
}

/** The answers the person sent: each question, and what they said or picked. */
function Answered({ answers, at }: { answers: readonly SentAnswer[]; at: number }) {
  return (
    <div className="flex flex-col gap-(--cue-space-1)">
      <PersonBox label={COPY.yourAnswers} slot="person-answers">
        <ul className="flex flex-col gap-(--cue-space-2)">
          {answers.map((answer) => (
            <li key={answer.questionId} className="flex flex-col">
              <span className="text-(length:--cue-text-label) text-fg-muted">
                <OutsideText text={answer.question} />
              </span>
              <span>
                <OutsideText text={answer.answer} />
              </span>
            </li>
          ))}
        </ul>
      </PersonBox>
      <Meta text={null} at={at} end />
    </div>
  );
}

/** Whether `turn` finished the workflow: it answered, asks nothing, and its draft is in the editor, reads and checks. */
function finishes(turn: TurnEntry): boolean {
  const reply = turn.reply;
  if (turn.state === 'running' || turn.state === 'stopping' || reply === null || reply.proposal === true) return false;
  const { result } = reply;
  return (
    reply.drafted && result.questions.length === 0 && result.parse.ok && (result.check === null || result.check.ok)
  );
}

/**
 * One agent turn, with no box round it: its work under one quiet line, then its reply, the cases it proposes and its
 * questions — or why it ended early — and, once it is done, a copy button and its time.
 */
function Turn({
  turn,
  last,
  now,
  document,
  names,
  onTopic,
  onRetry,
  canRetry,
  questions,
  proposed,
}: {
  turn: TurnEntry;
  last: boolean;
  now: number;
  document: JsonObject;
  names: AccountNames;
  onTopic: (stepId: string) => void;
  onRetry: () => void;
  /** Whether it can be sent again now: not while the person is asked again about real examples (L1). */
  canRetry: boolean;
  /** Its questions, while it is the conversation's last word. */
  questions: ReactNode;
  /** The cases it proposes, with the way to keep them. */
  proposed: ReactNode;
}) {
  const live = turn.state === 'running' || turn.state === 'stopping';
  // Its final words: its reply's, or — with none — the last words it said on the way.
  const said = turn.reply?.result.say || (live ? '' : (turn.work.findLast((part) => part.kind === 'text')?.text ?? ''));
  return (
    <article
      aria-label={COPY.agent[turn.provider]}
      data-slot="agent-turn"
      data-turn-state={turn.state}
      className="flex flex-col gap-(--cue-space-3) leading-(--cue-leading-ui)"
    >
      <AgentWork
        work={turn.work}
        lines={turn.lines}
        order={turn.order}
        live={live}
        startedAt={turn.startedAt}
        endedAt={turn.endedAt}
        now={now}
        chosen={turn.lookups}
      />
      {turn.reply === null ? null : <Replied reply={turn.reply} document={document} names={names} onTopic={onTopic} />}
      {turn.reply === null && said !== '' ? <Words text={said} /> : null}
      {turn.kept === null ? null : (
        <p role="status" className="text-(length:--cue-text-label) text-fg-muted">
          {turn.kept}
        </p>
      )}
      {/* Its questions, when it asks any, before the cases it suggests: one primary action at a time. */}
      {questions == null ? proposed : null}
      {turn.ended === null ? null : (
        <div className="flex flex-col items-start gap-(--cue-space-2)">
          {turn.state === 'failed' ? (
            <Problem message={turn.ended} />
          ) : (
            <p role="status" data-slot="turn-ended" className="text-fg">
              {turn.ended}
            </p>
          )}
          {turn.state === 'failed' && last ? (
            <Button size="sm" variant="secondary" disabled={!canRetry} onClick={onRetry}>
              {COPY.again}
            </Button>
          ) : null}
        </div>
      )}
      {questions}
      {questions == null ? null : proposed}
      {live ? null : <Meta text={said} at={turn.endedAt} end={false} />}
    </article>
  );
}

/**
 * The conversation's menu: **Open in Claude**, which copies the command that opens the session in the person's terminal
 * to read, with no tools, and says what it opens; the session's id; **Start a new conversation**; and **Forget this
 * conversation** (round 4, security review L7), which asks first, in one line, and then removes the session — with what
 * it read — from Claude's history on this Mac. In the page's one header row, whether the conversation is the page or
 * sits beside its draft (board `describe.html`).
 */
export function ConversationMenu({
  talk,
  accounts = [],
  workspace = null,
}: {
  talk: Conversation;
  /** What it may look things up in, each a switch (board `describe.html`: "It may read, in Acme Studio"). */
  accounts?: readonly LookupAccount[];
  /** The workspace those accounts are this one's of, by its name. */
  workspace?: string | null;
}) {
  const bridge = useBridge();
  const [copied, setCopied] = useState<string | null>(null);
  const [forgetting, setForgetting] = useState(false);
  const forget = () => {
    setForgetting(false);
    void talk.forget().then(({ words }) => setCopied(words));
  };
  // The command Open in Claude copies: none for a session it could not be built from.
  const command = talk.session === null ? null : openInClaudeCommand(talk.session);
  const openNote = useId();
  const openInClaude = () => {
    if (command === null) return;
    bridge.copyText(command).then(
      () => setCopied(COPY.copied),
      () => setCopied(COPY.notCopied),
    );
  };
  return (
    <>
      {copied === null ? null : (
        <p role="status" className="min-w-0 truncate text-(length:--cue-text-label) text-fg-muted" title={copied}>
          {copied}
        </p>
      )}
      <DropdownMenu.Root>
        <DropdownMenu.Trigger render={<IconButton size="sm" icon={Ellipsis} aria-label={COPY.menu} />} />
        <DropdownMenu.Content align="end">
          {talk.session === null || command === null ? null : (
            <DropdownMenu.Group>
              <DropdownMenu.Label>
                <UntrustedText text={COPY.session(talk.session.id)} />
              </DropdownMenu.Label>
              <DropdownMenu.Item onClick={openInClaude} aria-describedby={openNote}>
                {COPY.openInClaude}
              </DropdownMenu.Item>
              <p
                id={openNote}
                data-slot="open-in-claude-note"
                className="max-w-64 px-(--cue-space-2) pb-(--cue-space-1) text-(length:--cue-text-label) text-fg-muted"
              >
                {COPY.openInClaudeNote}
              </p>
            </DropdownMenu.Group>
          )}
          {/* What it may read, with your Claude only: each account a switch for this conversation (the audit, S2). */}
          {talk.provider !== 'claude-cli' || accounts.length === 0 ? null : (
            <DropdownMenu.Group data-slot="may-read">
              <DropdownMenu.Label>
                <UntrustedText text={COPY.mayRead(workspace)} />
              </DropdownMenu.Label>
              {accounts.map((account) => (
                <DropdownMenu.CheckboxItem
                  key={account.alias}
                  data-looks-in={account.alias}
                  checked={!talk.lookupsOff.includes(account.alias)}
                  disabled={talk.running}
                  onCheckedChange={(checked: boolean) => talk.setLookup(account.alias, checked)}
                >
                  {account.alias}
                </DropdownMenu.CheckboxItem>
              ))}
            </DropdownMenu.Group>
          )}
          <DropdownMenu.Item disabled={talk.turns.length === 0} onClick={talk.startOver}>
            {COPY.startOver}
          </DropdownMenu.Item>
          <DropdownMenu.Item
            tone="danger"
            disabled={talk.session === null || talk.running}
            onClick={() => setForgetting(true)}
          >
            {COPY.forget}
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Root>
      <AlertDialog.Root open={forgetting} onOpenChange={setForgetting}>
        <AlertDialog.Content>
          <AlertDialog.Title>{COPY.forgetTitle}</AlertDialog.Title>
          <AlertDialog.Description>{COPY.forgetBody}</AlertDialog.Description>
          <AlertDialog.Footer>
            <AlertDialog.Cancel>{COPY.keepIt}</AlertDialog.Cancel>
            <AlertDialog.Action tone="danger" onClick={forget}>
              {COPY.forgetConfirm}
            </AlertDialog.Action>
          </AlertDialog.Footer>
        </AlertDialog.Content>
      </AlertDialog.Root>
    </>
  );
}

export interface ConversationProps {
  talk: Conversation;
  document: JsonObject;
  names: AccountNames;
  /** The step the person is talking about: the canvas's selection while Describe it is open (§1.7). */
  topic: string | null;
  onTopic: (stepId: string | null) => void;
  /** The question card, while the agent asks (§1.6). */
  questions?: ReactNode;
  /**
   * Words put in the composer for the person to send or change — a failed test case to fix (§2.5) — each time its
   * key changes. Nothing is sent until they send it.
   */
  prefill?: { readonly key: number; readonly text: string } | null;
  /** The page (a centred column) or the pane beside the canvas. */
  layout?: 'full' | 'pane';
  /** What it may look things up in, offered before anything is said (round 4 §3.5). */
  accounts?: readonly LookupAccount[];
  /** The accounts are still being read: until they are, none is said to be connected or not. */
  accountsLoading?: boolean;
  /**
   * Keeps the test cases a turn proposed (round 4 §3.4), run on `draft` for where each should end. Without it, no
   * proposed case is offered to keep.
   */
  keepProposed?: (turnId: number, kases: readonly DescribeCaseV1[], draft: JsonObject) => Promise<void>;
}

export function ConversationPanel({
  talk,
  document,
  names,
  topic,
  onTopic,
  questions,
  prefill = null,
  layout = 'pane',
  accounts = [],
  accountsLoading = false,
  keepProposed,
}: ConversationProps) {
  const [text, setText] = useState('');
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new key is what puts the words in again.
  useEffect(() => {
    if (prefill !== null) setText(prefill.text);
  }, [prefill?.key]);
  const now = useNow(talk.running);
  const tooLong = [...text].length > WORDS_MAX;
  const stopping = talk.turns.some((entry) => entry.kind === 'turn' && entry.state === 'stopping');
  // A step is a topic only while the draft holds it: the gate's boxes and a removed step are not.
  const about = topic !== null && stepIdsOf(document).includes(topic) ? topic : null;
  const lastTurn = talk.turns.findLast((entry) => entry.kind === 'turn');
  const lastAnswered = talk.turns.findLast((entry) => entry.kind === 'turn' && entry.reply !== null);
  // The test cases it suggests: the newest turn's that proposed any, offered last, once the workflow is finished.
  const proposing = talk.turns.findLast(
    (entry): entry is TurnEntry =>
      entry.kind === 'turn' &&
      entry.reply !== null &&
      entry.reply.drafted &&
      (entry.reply.result.cases ?? []).length > 0,
  );
  const lastEntry = talk.turns.at(-1);
  const finished =
    lastEntry?.kind === 'turn' && finishes(lastEntry) && talk.question === null && talk.examplesAsk === null;
  const proposedFor = (entry: TurnEntry): ReactNode => {
    if (keepProposed === undefined) return null;
    if (entry.proposedKept !== null)
      return (
        <p role="status" data-slot="proposed-kept" className="text-(length:--cue-text-label) text-fg-muted">
          {entry.proposedKept}
        </p>
      );
    const live = entry.state === 'running' || entry.state === 'stopping';
    if (entry !== lastEntry || live || proposing === undefined || proposing.proposedKept !== null) return null;
    const kases = proposing.reply?.result.cases ?? [];
    if (!finished)
      return (
        <p data-slot="proposed-later" className="text-(length:--cue-text-label) text-fg-muted">
          {REPLY_COPY.proposedLater(kases.length)}
        </p>
      );
    return (
      <ProposedCases
        kases={kases}
        document={document}
        names={names}
        onKeep={(chosen, draft) => keepProposed(proposing.id, chosen, draft)}
      />
    );
  };
  const running =
    lastTurn !== undefined && (lastTurn.state === 'running' || lastTurn.state === 'stopping') ? lastTurn : null;

  // Nothing is sent while the person is asked again whether real examples may go to the provider chosen now (L1).
  const asking = talk.examplesAsk !== null;
  const send = (value: string) => {
    if ([...value].length > WORDS_MAX || talk.running || asking) return;
    talk.send({ kind: 'message', text: value, about });
    setText('');
  };

  // The page is one centred column, as the owner's reference draws it; the pane fills its width.
  const column = layout === 'full' ? 'mx-auto w-full max-w-160' : 'w-full';
  const rows: ReactNode[] = [];
  if (talk.offer && talk.turns.length === 0)
    rows.push(
      <div key="carry-on" className={column}>
        <div className="flex flex-col items-start gap-(--cue-space-2)">
          <p className="text-fg">{COPY.carryOnLine}</p>
          <Button size="sm" variant="primary" onClick={talk.carryOn}>
            {COPY.carryOn}
          </Button>
        </div>
      </div>,
    );
  // Before anything has answered, and not while a turn runs: what it may look in, and who drafts (a failed first turn
  // can be sent again on another provider).
  if (!talk.started && !talk.running)
    rows.push(
      <div key="before" data-slot="describe-before" className={`${column} flex flex-col gap-(--cue-space-3)`}>
        <p className="text-fg">{DESCRIBE_COPY.lead}</p>
        <LookupChoice talk={talk} accounts={accounts} loading={accountsLoading} />
      </div>,
    );
  for (const entry of talk.turns)
    rows.push(
      <div key={entry.id} className={`${column} flex flex-col`}>
        {entry.kind === 'person' && entry.writeup !== undefined ? (
          <WriteupSaid writeup={entry.writeup} at={entry.at} />
        ) : entry.kind === 'person' ? (
          <Said
            text={entry.text}
            about={entry.about}
            at={entry.at}
            document={document}
            names={names}
            discover={entry.discover === true}
          />
        ) : entry.kind === 'answers' ? (
          <Answered answers={entry.answers} at={entry.at} />
        ) : entry.kind === 'examples' ? (
          <PersonBox label={COPY.you} slot="person-examples">
            {COPY.examples(entry.count)}
          </PersonBox>
        ) : (
          <Turn
            turn={entry}
            last={entry === lastTurn}
            now={now}
            document={document}
            names={names}
            onTopic={onTopic}
            onRetry={talk.retry}
            canRetry={talk.examplesAsk === null}
            questions={entry === lastAnswered && entry === talk.turns.at(-1) ? questions : null}
            proposed={proposedFor(entry)}
          />
        )}
      </div>,
    );
  // The questions of a turn that is no longer the last word are not drawn; an offer about examples still is.
  if (lastAnswered === undefined || lastAnswered !== talk.turns.at(-1))
    if (questions !== undefined && questions !== null)
      rows.push(
        <div key="questions" className={column}>
          {questions}
        </div>,
      );
  // The foot says what it is doing only while no look-up line, under way with its own time, says it (the audit).
  const lookingNow =
    running?.work.some((part) => part.kind === 'tool' && part.result === null && part.endedAt === null) === true;
  if (running !== null && !lookingNow)
    rows.push(
      <div key="tail" className={column}>
        <WorkTail
          work={running.work}
          lines={running.lines}
          order={running.order}
          stopping={running.state === 'stopping'}
          startedAt={running.startedAt}
          now={now}
        />
      </div>,
    );

  return (
    <section
      aria-label={DESCRIBE_COPY.title}
      data-slot="conversation"
      data-layout={layout}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      {/* No header of its own: the page's one header row says what it is, holds its ⋯ and the way back (board
          `describe.html`). */}
      <MessageList
        aria-label={COPY.transcript}
        jumpLabel={COPY.jump}
        emptyLabel={COPY.empty}
        data-slot="conversation-transcript"
        className="flex-1 text-(length:--cue-text-body)"
      >
        {rows}
      </MessageList>
      <footer className={`flex shrink-0 flex-col gap-(--cue-space-2) px-(--cue-space-3) pb-(--cue-space-3) ${column}`}>
        {about === null ? null : (
          <div
            data-slot="talking-about"
            className="flex min-w-0 items-center gap-(--cue-space-1) self-start rounded-control border border-border bg-surface-2 ps-(--cue-space-2) text-(length:--cue-text-label) text-fg"
          >
            <span className="shrink-0 text-fg-muted">{COPY.talkingAbout}</span>
            <span className="min-w-0 truncate">
              <StepWords parts={stepSentence(document, about)} names={names} />
            </span>
            <IconButton size="sm" icon={X} aria-label={COPY.stopTalking} onClick={() => onTopic(null)} />
          </div>
        )}
        <Composer
          aria-label={COPY.message}
          placeholder={talk.running ? COPY.busy : talk.words === null ? COPY.first : COPY.next}
          value={text}
          onValueChange={setText}
          onSend={send}
          disabled={talk.running || asking}
          // While a turn runs, Stop takes Send's place, as Cursor's composer does; it is never disabled.
          busy={talk.running}
          onStop={stopping ? () => undefined : talk.stop}
          stopLabel={stopping ? COPY.stopping : COPY.stop}
          sendLabel={COPY.send}
          {...(tooLong ? { hint: <span className="text-warn">{COPY.tooLong}</span> } : {})}
        />
      </footer>
    </section>
  );
}
