/**
 * The hand-over from Discover workflows to Describe it (design 2026-11-22-discover-handover, plan step 0): the write-up
 * request and answer as the event service's `workflow discover writeup -` speaks them, an example kept as a test case,
 * and the seed New workflow opens with. Pinned here before the tracks start, so each builds against the same shapes.
 */
import type {
  ActivityWriteKind,
  AnalyseProvider,
  WorkflowDiscoverAuthorV1,
  WorkflowDiscoverFactV1,
  WorkflowDiscoverGroupV1,
  WorkflowDiscoverItemV1,
} from '../ipc.ts';

/** The write-up's parts, in the order the page and the first message show them (spec §4). */
export const WRITEUP_PARTS = ['starts', 'who', 'often', 'did', 'different', 'needs', 'open'] as const;
export type WriteupPart = (typeof WRITEUP_PARTS)[number];

/** What an "It would need" line is about (spec §4). */
export const WRITEUP_NEED_KINDS = ['slack', 'gmail', 'linear', 'approval', 'session', 'other'] as const;
export type WriteupNeedKind = (typeof WRITEUP_NEED_KINDS)[number];

/** `workflow discover writeup -`'s stdin: one finding, in Discover's item, fact and author shapes (spec §4). */
export interface WorkflowWriteupRequestV1 {
  workspace: string;
  provider?: AnalyseProvider;
  finding: { title: string; you: string; words: string };
  group: WorkflowDiscoverGroupV1;
  authors: WorkflowDiscoverAuthorV1[];
  /** At most 50: the finding's own, newest first. */
  items: WorkflowDiscoverItemV1[];
  /** At most 60: the finding's own. */
  facts: WorkflowDiscoverFactV1[];
}

/** A line's count, made by the event service from the ids it sent: messages or sessions, never both. */
export interface WriteupCountV1 {
  n: number;
  of: number;
  kind: 'messages' | 'sessions';
}

/** One line of the write-up: its words enveloped (`writeup-line`), and its count or none. */
export interface WriteupLineV1 {
  text: string;
  count: WriteupCountV1 | null;
}

/** An "It would need" line, with what it is about. */
export interface WriteupNeedV1 extends WriteupLineV1 {
  need: WriteupNeedKind;
}

/** What the person did with one message: acted or not, and in a few words where it differed (`writeup-did`). */
export interface WriteupExampleV1 {
  id: string;
  acted: boolean;
  did: string | null;
}

/** The write-up the event service answers. */
export interface WorkflowWriteupV1 {
  parts: {
    starts: WriteupLineV1[];
    who: WriteupLineV1[];
    often: WriteupLineV1[];
    did: WriteupLineV1[];
    different: WriteupLineV1[];
    needs: WriteupNeedV1[];
    open: WriteupLineV1[];
  };
  examples: WriteupExampleV1[];
  /** Set when the answer was cut and asked again with the newest half: how many messages it used. */
  newest: number | null;
}

export type WorkflowWriteupFailureV1 = 'ANSWER_REFUSED' | 'TIMEOUT' | 'PROVIDER' | 'LIMIT';

/** What `workflow discover writeup -` answers. */
export type WorkflowWriteupResultV1 =
  | { kind: 'writeup'; provider: AnalyseProvider; writeup: WorkflowWriteupV1 }
  | { kind: 'no-account' }
  | { kind: 'failed'; code: WorkflowWriteupFailureV1 };

/** One of the finding's answered messages, to keep as a test case (spec §6). Its real ids stay in the app. */
export interface DiscoverExampleV1 {
  /** The `i…` id the write-up request minted for it. */
  readonly id: string;
  readonly channel: 'slack' | 'gmail';
  /** The account's id. */
  readonly account: string;
  /** The account's name, for `gmailRead` and `slackThread`. */
  readonly accountName: string;
  /** The answered message's key: a Gmail message id, or `<channel>/<ts>`. */
  readonly sourceId: string;
  readonly at: string;
  /** Who wrote it, plain. */
  readonly who: string | null;
  /** Slack: the author's `U…`/`W…` id. */
  readonly userId: string | null;
  /** Slack: the conversation's `C…`/`G…`/`D…` id. */
  readonly channelId: string | null;
  /** Where, plain. */
  readonly where: string;
  /** Discover's copy, plain, at most 200: shown on What was seen only, never kept as a case's text. */
  readonly preview: string;
  /** Its file names, at most 10. */
  readonly files: readonly string[];
  /** From the write-up: whether the person acted on it; null without one. */
  readonly acted: boolean | null;
  /** From the write-up, enveloped: what the person did, only where it differed. */
  readonly did: string | null;
}

/** One past-session act of the finding: what a session did, never what it said (spec §6). */
export interface DiscoverActV1 {
  readonly at: string;
  readonly kind: ActivityWriteKind;
  readonly project: string | null;
  readonly where: string;
}

/** What Make it a workflow… opens New workflow with (spec §5, §6). */
export interface DiscoverSeedV1 {
  /** The finding's, enveloped. */
  readonly title: string;
  /** The finding's, enveloped: someone else's until the person edits them. */
  readonly words: string;
  /** Where it came from, enveloped ("#support"). */
  readonly place: string;
  /** The AI that found it, by its short name ("Claude"). */
  readonly by: string;
  /** The finding's items and facts. */
  readonly count: number;
  /** The Discover run's span, in days: 7, 30 or 90. */
  readonly span: number;
  readonly last: string | null;
  /** The write-up request, kept for Try again; null when none could be built. */
  readonly request: WorkflowWriteupRequestV1 | null;
  readonly writeup: WorkflowWriteupV1 | null;
  readonly writeupFailed: WorkflowWriteupFailureV1 | 'no-account' | null;
  /** Newest first, at most `EXAMPLES_MOST`. */
  readonly examples: readonly DiscoverExampleV1[];
  readonly acts: readonly DiscoverActV1[];
  /** The kept finding it came from (kept findings design 2026-11-23 §9), so its first save marks it made. */
  readonly findingId?: string | null;
  /** What the person wrote in Describe it before Use what was seen (design §10): theirs, shown as You wrote. */
  readonly typed?: string | null;
}

/** The most of a finding's messages kept as test cases. */
export const EXAMPLES_MOST = 50;

/** Describe it's first words, at most (`DESCRIBE_LIMITS.words`). */
export const WRITEUP_WORDS_MOST = 4000;
