/**
 * The shapes 0.37.0's third test round shares between the event service, the CLI, Rust and the window (design
 * 2026-10-29-describe-test-bench §1.5, §1.8, §1.11, §2, §3, §4): Describe it as a conversation, test cases, real
 * examples and a simpler version. Types only: each reader that checks one at the window's edge lives beside its use.
 * Every string a model or a sender wrote is outside text wherever it is shown.
 *
 * Round 4 (design 2026-10-30-describe-agent §2, §3.4, §3.5) adds the agent at work: the accounts a conversation may
 * look things up in (`lookups`), the frames of its words and look-ups (`DescribeFrameV2`, `ToolSummaryV1`), and the
 * test cases an answer proposes (`cases`). They mirror `packages/events-daemon/src/domain/describe-brief.ts` and
 * `tool-summary.ts`.
 *
 * Describe it, with Linear (design 2026-11-22-describe-linear §5.2, §5.3) adds a question's `pick` mark — a question
 * whose answer is the Linear teams the person ticks — and the answers turn's `linear` part: what the app read of each
 * team ticked, Linear's names inside it outside text wherever they are shown.
 */
import type { JsonDocument } from '../ipc.ts';
import type { FlowTestResultV1, RuleCheckResultV1 } from './types.ts';

/** Linear's own six types of workflow state, in the order an issue moves through them (design 2026-11-22 §4.1). */
export const LINEAR_STATE_TYPES = ['triage', 'backlog', 'unstarted', 'started', 'completed', 'canceled'] as const;
export type LinearStateType = (typeof LINEAR_STATE_TYPES)[number];

/** One team the person ticked, as the answers turn hands it to Describe (§5.2): ids beside Linear's names. */
export interface DescribeLinearTeamV1 {
  readonly connection: {
    readonly id: string;
    /** The person's name for the connection. */
    readonly label: string;
    /** The Linear workspace, by its id and its name. */
    readonly organization: { readonly id: string; readonly name: string };
  };
  readonly team: { readonly id: string; readonly key: string; readonly name: string };
  /** False when it could not be read, or was trimmed to fit (§5.2): its lists are then empty. */
  readonly read: boolean;
  readonly states: readonly { readonly id: string; readonly name: string; readonly type: LinearStateType }[];
  readonly projects: readonly { readonly id: string; readonly name: string }[];
  readonly labels: readonly { readonly id: string; readonly name: string }[];
  /** Its active members, by name: never an address. */
  readonly people: readonly { readonly id: string; readonly name: string }[];
  /** How many of each were left out: past the bounds, or trimmed. */
  readonly more: {
    readonly states: number;
    readonly projects: number;
    readonly labels: number;
    readonly people: number;
  };
}

/** The answers turn's `linear` part (§5.2): the teams ticked for the pick question it answers, 1 to 8. */
export interface DescribeLinearPartV1 {
  readonly questionId: string;
  readonly teams: readonly DescribeLinearTeamV1[];
}

/** One thing the person said in a Describe it conversation, in order (§1.2): the CLI sends what the model hasn't had. */
export type DescribeTurnV2 =
  | {
      readonly kind: 'answers';
      readonly answers: readonly {
        readonly questionId: string;
        readonly question: string;
        readonly answer: string;
        /** Typed into "Something else": the person's own words. A picked choice is not. */
        readonly typed: boolean;
      }[];
      /** What the app read of the Linear teams the person ticked for a pick question (§5.2); left out otherwise. */
      readonly linear?: DescribeLinearPartV1;
    }
  | { readonly kind: 'message'; readonly text: string; readonly about: string | null }
  /** The examples the person let their Claude read (§3.4), at most 10. */
  | { readonly kind: 'examples'; readonly examples: readonly CaseMessageV1[] };

/** What Describe it is asked, on stdin (§1.2, §1.11): the first words, everything since, and the session to resume. */
export interface DescribeRequestV2 {
  readonly v: 2;
  /** The person's first description, 1 to 4,000 characters, always sent. */
  readonly words: string;
  /** Everything since the first words, oldest first; the CLI sends only what the session hasn't had. */
  readonly turns: readonly DescribeTurnV2[];
  /** The current draft, on every turn that has one: the CLI restores an earlier turn's placeholders from it. */
  readonly draft: string | JsonDocument | null;
  /** The Claude session to resume (claude-cli only), or null to start one. */
  readonly session: string | null;
  /**
   * The accounts the person's own Claude may look things up in (round 4 §3.5), by name — `rgc/slack`, `cue/gmail`, 1 to
   * 64 of them — or null for no look-ups: a key provider, or every account turned off. Left out, it is null, as round
   * 3's window sends it; the CLI gives tools only to claude-cli with accounts named.
   */
  readonly lookups?: { readonly accounts: readonly string[] } | null;
}

/** A question, one at a time (§1.5, §1.6). */
export interface DescribeQuestionV2 {
  readonly id: string;
  readonly step: string | null;
  readonly question: string;
  readonly why: string;
  readonly choices: readonly { readonly label: string; readonly detail: string }[];
  readonly case: DescribeCaseV1 | null;
  /**
   * What the question asks the person to pick in the app (§5.3): `linear-teams`, the Linear teams the issues go to —
   * the app lists them, and its choices may be none — or null for a question like any other. At most one per answer.
   */
  readonly pick: 'linear-teams' | null;
}

/**
 * A scenario the agent wants decided (§1.8): played out on the draft as the question shows. A proposed case says what it
 * should do (owner feedback 2026-11-04); a question's case, and one from before, says nothing, and is played out for it.
 */
export interface DescribeCaseV1 {
  readonly name: string;
  readonly message: CaseMessageV1;
  readonly answers: Readonly<Record<string, string>>;
  readonly expect?: CaseExpectV1 | null;
}

/** `workflow describe`'s result, version 2 (§1.5): version 1's fields, and the conversation's. */
export interface WorkflowDescribeResultV2 {
  readonly v: 2;
  readonly text: string;
  readonly notes: readonly { readonly step: string; readonly words: string }[];
  readonly unnoted: readonly string[];
  readonly say: string;
  readonly questions: readonly DescribeQuestionV2[];
  readonly highlight: readonly string[];
  readonly parse: {
    readonly ok: boolean;
    readonly errors: readonly { readonly line: number; readonly column: number; readonly message: string }[];
  };
  readonly check: RuleCheckResultV1 | null;
  readonly model: { readonly provider: 'claude-cli' | 'openrouter' | 'anthropic'; readonly model: string | null };
  /** The Claude session this turn ran in (claude-cli), to resume next turn and to open in Claude. */
  readonly session: { readonly id: string; readonly folder: string } | null;
  /** How many repair turns it took (§1.4), 0 to 2. */
  readonly repairs: number;
  /**
   * The test cases the agent proposes with this draft (round 4 §3.4), at most 8, each read as a question's case is. A
   * round 4 CLI always sends it; optional here only while the window's reader of round 3 does not yet keep it.
   */
  readonly cases?: readonly DescribeCaseV1[];
}

/** One line of `workflow describe --progress ndjson` before its result (§1.11). */
export type DescribeFrameV1 =
  | {
      readonly frame: 'stage';
      readonly stage: 'reading' | 'names' | 'writing' | 'checking' | 'repairing' | 'asking' | 'waiting-provider';
      readonly detail?: string;
    }
  | { readonly frame: 'writing'; readonly chars: number }
  | { readonly frame: 'thinking'; readonly text: string }
  | { readonly frame: 'session'; readonly id: string; readonly folder: string }
  | { readonly frame: 'result'; readonly result: WorkflowDescribeResultV2 };

/** What a look-up's result is counted in (round 4 §2): the things the allow-listed tools return lists of. */
export type ToolSummaryNoun =
  | 'messages'
  | 'threads'
  | 'people'
  | 'channels'
  | 'workspaces'
  | 'inboxes'
  | 'labels'
  | 'events'
  | 'sources'
  | 'workflows'
  | 'versions'
  | 'targets'
  | 'judges'
  | 'kinds'
  | 'schemas'
  | 'problems'
  | 'steps'
  | 'proposals'
  | 'organisations';

/** A look-up's result in numbers (round 4 §2), for its card before it is opened: "14 messages, newest yesterday". */
export type ToolSummaryV1 =
  | {
      readonly kind: 'counted';
      /** What it holds, by what it is — `{ messages: 14 }`, `{ threads: 1, messages: 6 }` — and only what it holds. */
      readonly counts: Readonly<Partial<Record<ToolSummaryNoun, number>>>;
      /** The newest and the oldest message in it, ISO 8601; null when it holds no dated message. */
      readonly newest: string | null;
      readonly oldest: string | null;
      /** False when the tool said more remain (a page left, an inbox that failed); null when it says nothing of it. */
      readonly complete: boolean | null;
      /** The result's size, in bytes of UTF-8: more than `content`'s when that was cut at 16 KiB. */
      readonly size: number;
    }
  /** A refusal: the tool's own closed code (`USAGE`, `NOT_FOUND`, …) when it gave one; Claude's own refusal has none. */
  | { readonly kind: 'error'; readonly code: string | null; readonly size: number }
  /** A result of no shape the CLI knows: its size alone. */
  | { readonly kind: 'other'; readonly size: number };

/**
 * `workflow describe --progress ndjson`'s lines in round 4 (§2): version 1's, unchanged, and the agent at work. A
 * reader that knows only version 1 passes the new ones over.
 */
export type DescribeFrameV2 =
  | DescribeFrameV1
  /** The agent's own words as they stream, plain text, at most 2,000 characters a frame; never its answer's JSON. */
  | { readonly frame: 'text'; readonly text: string }
  /**
   * A look-up starts: Claude's id for it, the tool as the gateway names it (`slack_search`; any other as Claude names
   * it, `mcp__…`), and its arguments — the model's, bounded, every string plain text.
   */
  | {
      readonly frame: 'tool';
      readonly id: string;
      readonly name: string;
      readonly input: Readonly<Record<string, unknown>>;
    }
  /**
   * What it found, by the same id: whether it succeeded, the CLI's summary, and the result as the tool returned it —
   * every sender value inside its untrusted-content envelope — at most 16 KiB, or null when it held no text or the
   * turn had shown 1 MiB of results already. Shown only when the card is opened, as outside text.
   */
  | {
      readonly frame: 'tool-result';
      readonly id: string;
      readonly ok: boolean;
      readonly summary: ToolSummaryV1;
      readonly content: string | null;
    };

/** The fields a case can set (§2.1); the rest come from the trigger's catalogue example. */
export interface CaseMessageV1 {
  readonly type: string;
  readonly from: string;
  readonly where: string | null;
  readonly subject: string | null;
  readonly text: string;
  readonly attachments: readonly string[];
  readonly account: string | null;
}

/**
 * What a case should do (§2.1). `proposed` (hand-over design 2026-11-22 §6): it came from what the person did and is
 * not confirmed yet; That's right, or changing it in the case form, clears it. A run compares it as usual.
 */
export type CaseExpectV1 =
  | { readonly kind: 'not-started'; readonly proposed?: true }
  | { readonly kind: 'ends-at'; readonly step: string; readonly through: readonly string[]; readonly proposed?: true };

/**
 * Where a case came from (§2.1). A real one kept from a finding of Discover workflows says so (`from`, hand-over §6);
 * Find real examples' never does.
 */
export type CaseSourceV1 =
  | { readonly kind: 'written' }
  | { readonly kind: 'conversation' }
  | {
      readonly kind: 'real';
      readonly channel: 'gmail' | 'slack';
      readonly account: string;
      readonly sourceId: string;
      readonly at: string;
      readonly from?: 'discover';
    };

/** A case as it is added or updated: no ids, times or result (§2.4). */
export interface WorkflowCaseInputV1 {
  readonly name: string;
  readonly message: CaseMessageV1;
  readonly answers: Readonly<Record<string, string>>;
  readonly realJudges: boolean;
  readonly expect: CaseExpectV1;
  readonly source: CaseSourceV1;
}

/** A kept case (§2.1, §2.2). */
export interface WorkflowCaseV1 extends WorkflowCaseInputV1 {
  readonly id: string;
  readonly ruleId: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly last: CaseResultV1 | null;
}

/** One case's run (§2.3). A case given inline has `caseId` null. */
export interface CaseResultV1 {
  readonly caseId: string | null;
  readonly name: string;
  readonly ranOn: { readonly version: number | null; readonly digest: string };
  readonly started: boolean;
  readonly path: readonly string[];
  readonly steps: FlowTestResultV1['steps'];
  readonly passed: boolean;
  readonly wentWrongAt: string | null;
  readonly error: string | null;
  readonly realJudgeCalls: number;
  /** For a case its trigger didn't take: the trigger's clauses its message missed (owner feedback 2026-11-04). */
  readonly unmet?: readonly unknown[];
}

/**
 * `workflow cases run [<workflow>] -`'s stdin (§2.3, §2.4): the document to run on (null: the workflow's latest
 * version), and the kept cases to run (null: all) or cases given inline (an unsaved workflow, a simpler version's check).
 */
export interface CasesRunRequestV1 {
  readonly document: JsonDocument | null;
  readonly caseIds: readonly string[] | null;
  readonly cases: readonly WorkflowCaseInputV1[] | null;
  readonly realJudges: boolean;
  /** Whether each kept case's `last` is written: false for a simpler version's check. */
  readonly keep: boolean;
}

/** `workflow cases run`'s answer. */
export interface CasesRunResultV1 {
  readonly results: readonly CaseResultV1[];
  readonly passed: number;
  readonly failed: number;
  readonly realJudgeCalls: number;
}

/** A real message that might be an example (§3.2). */
export interface ExampleCandidateV1 {
  readonly message: CaseMessageV1;
  readonly source: Extract<CaseSourceV1, { kind: 'real' }>;
  readonly kind: 'might-start' | 'close';
}

/** A Gmail or Slack search hit the window hands `workflow examples --classify -` (§3.5). */
export interface ExampleHitV1 {
  readonly message: CaseMessageV1;
  readonly source: Extract<CaseSourceV1, { kind: 'real' }>;
}

/** `workflow examples -`'s stdin (§3.5): the document whose trigger is looked for, and what to look through. */
export interface ExamplesRequestV1 {
  readonly document: JsonDocument;
  readonly words: string | null;
  /** A span like `90d`. */
  readonly since: string;
  readonly limit: number;
  /** Hits from the channels' own search, to classify; null: the event service's own record. */
  readonly hits: readonly ExampleHitV1[] | null;
}

/** `workflow examples`'s answer: newest first, the ones that might start it first, at most `limit`. */
export interface ExamplesResultV1 {
  readonly candidates: readonly ExampleCandidateV1[];
  /** What was looked through, in words: "the messages the event service saw for rgc/slack in the last 90 days". */
  readonly looked: string;
}

/** One change a simpler version makes (§4.1). */
export interface SimplifyProposalV1 {
  readonly id: string;
  readonly rule: 'unreachable' | 'decides-nothing' | 'repeated' | 'one-branch-split';
  readonly steps: readonly string[];
  readonly why: string;
  readonly document: JsonDocument;
}

/** `workflow simplify -`'s answer (§4.3): each change alone, and all of them at once. */
export interface SimplifyResultV1 {
  readonly proposals: readonly SimplifyProposalV1[];
  readonly all: JsonDocument | null;
}
