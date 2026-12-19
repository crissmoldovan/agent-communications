import { CommsError, parseOrganisation } from '@agentcomms/core';
import { ANALYSE_CHOICES_IN_WORDS, type AnalyseChoice, isAnalyseChoice } from './analyse-model.ts';
import type { WorkflowDiscoverStep } from './workflow-discover.ts';
import type { WorkflowWriteup, WorkflowWriteupResult } from './workflow-discover-writeup.ts';

/*
 * Kept findings (kept findings design 2026-11-23): what Discover workflows found, kept by the event service, sealed, until
 * made into a workflow or removed with Not useful. These are the wire's shapes the four tracks build against (plan
 * 2026-11-23-kept-findings, Task 0). Every text marked enveloped is someone else's words, or derived from them by the AI
 * that found it, and travels inside the untrusted-content envelope.
 */

/** A kept finding's id: `fnd_` and 16 random hex. */
export const KEPT_FINDING_ID: RegExp = /^fnd_[0-9a-f]{16}$/;

/** The design's §4 bounds, and how long a removed finding waits for Undo before it is deleted. */
export const KEPT_LIMITS: {
  readonly itemsPerFinding: 50;
  readonly itemKeys: 2000;
  readonly perWorkspace: 500;
  readonly shownToModel: 20;
  readonly purgeMs: 30_000;
} = Object.freeze({
  itemsPerFinding: 50,
  itemKeys: 2000,
  perWorkspace: 500,
  shownToModel: 20,
  purgeMs: 30_000,
} as const);

/** A row's mark, until it is opened: found by this run, found again, or neither. */
export type KeptMark = 'new' | 'again' | null;

/**
 * What a test case needs to read an item's message again and match a trigger (design §5): the channel's message id
 * (Slack ts, Gmail message id), the Slack author's `U…` id or null, and the attachment names (enveloped when read). Never
 * sent to a model, never shown.
 */
export interface KeptItemRef {
  readonly sourceId: string;
  readonly userId: string | null;
  readonly files: readonly string[];
}

/** One row of the list (`workflow findings list`): no examples. */
export interface KeptFindingRowV1 {
  readonly id: string;
  /** Enveloped. */
  readonly title: string;
  readonly source: 'slack' | 'mail' | 'sessions';
  /** The group's name. Enveloped. */
  readonly place: string;
  /** Distinct messages and session acts seen across runs. */
  readonly count: number;
  /** The newest message or act's time. */
  readonly last: string | null;
  readonly firstFoundAt: string;
  readonly foundAt: string;
  readonly mark: KeptMark;
  /** The workflow made from it (design §9), or null. */
  readonly made: string | null;
}

/** One example message of a kept finding. Every text enveloped. */
export interface KeptExampleV1 {
  readonly channel: 'slack' | 'mail';
  readonly account: string;
  readonly ref: KeptItemRef;
  readonly place: string;
  readonly author: string | null;
  readonly at: string;
  readonly answered: string | null;
  readonly did: string;
}

/** A kept finding, opened (`workflow finding show`). */
export interface KeptFindingV1 extends KeptFindingRowV1 {
  /** Enveloped. */
  readonly you: string;
  /** Enveloped. */
  readonly words: string;
  readonly steps: readonly WorkflowDiscoverStep[];
  /** Names enveloped. */
  readonly from: readonly { readonly name: string; readonly bot: boolean }[];
  readonly provider: AnalyseChoice | null;
  readonly writeup: WorkflowWriteup | null;
  readonly examples: readonly KeptExampleV1[];
}

export interface KeptFindingsListRequest {
  readonly workspace: string;
}

export interface KeptFindingRequest {
  readonly workspace: string;
  readonly id: string;
}

export interface KeptFindingWriteupRequest extends KeptFindingRequest {
  readonly provider?: AnalyseChoice;
}

export interface KeptFindingMadeRequest extends KeptFindingRequest {
  readonly ruleId: string;
}

export type KeptFindingsListResult = { readonly kind: 'findings'; readonly findings: readonly KeptFindingRowV1[] };

export type KeptFindingShowResult =
  | { readonly kind: 'finding'; readonly finding: KeptFindingV1 }
  | { readonly kind: 'missing' };

export type KeptFindingWriteupResult = WorkflowWriteupResult | { readonly kind: 'missing' };

/** Remove, restore and made: `changed` is false when there was nothing to change. */
export type KeptFindingChangeResult =
  | { readonly kind: 'done'; readonly id: string; readonly changed: boolean }
  | { readonly kind: 'missing' };

/** Find's words, at most 500 characters. */
export const WORKFLOW_FIND_MAX_WORDS: number = 500;

export interface WorkflowFindRequest {
  readonly workspace: string;
  readonly words: string;
}

/** Why find matched words only (design §7). */
export type FindNote = 'no-model' | 'not-local' | 'not-running';

/** One match: `near` is the cosine in meaning mode, null in words mode. */
export interface FindHitV1 {
  readonly id: string;
  readonly near: number | null;
}

export type WorkflowFindResult = {
  readonly kind: 'found';
  readonly mode: 'meaning' | 'words';
  readonly note: FindNote | null;
  readonly workflows: readonly FindHitV1[];
  readonly findings: readonly FindHitV1[];
};

/**
 * The envelope field each kept text leaves in, beside Discover's own three (`discover-title`, `-you`, `-words`) and the
 * write-up's (`writeup-line`, `writeup-did`): the group's name, a message's author and text, what the person wrote back,
 * an attachment's name, and the name of someone a finding came from.
 */
export const KEPT_TEXT_FIELDS: Readonly<{
  readonly place: 'kept-place';
  readonly author: 'kept-author';
  readonly answered: 'kept-answered';
  readonly did: 'kept-did';
  readonly file: 'kept-file';
  readonly from: 'kept-from';
}> = Object.freeze({
  place: 'kept-place',
  author: 'kept-author',
  answered: 'kept-answered',
  did: 'kept-did',
  file: 'kept-file',
  from: 'kept-from',
} as const);

/** A workflow's id, as a test case names one (`runtime/workflow/cases.ts`' `WORKFLOW_ID`). */
const RULE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;

function usage(message: string): never {
  throw new CommsError('USAGE', message);
}

/** Exactly these keys, each present (optional ones may be left out), and no other. */
function closed(
  value: unknown,
  required: readonly string[],
  optional: readonly string[],
  what: string,
): Readonly<Record<string, unknown>> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) usage(`${what} is one JSON object`);
  const object = value as Readonly<Record<string, unknown>>;
  for (const key of Object.keys(object))
    if (!required.includes(key) && !optional.includes(key)) usage(`${what} takes no ${key.slice(0, 40)}`);
  for (const key of required) if (!Object.hasOwn(object, key)) usage(`${what} needs its ${key}`);
  return object;
}

function workspaceWord(value: unknown): string {
  if (typeof value !== 'string' || parseOrganisation(value) === null) usage('a workspace is named by its word');
  return value;
}

function findingId(value: unknown): string {
  if (typeof value !== 'string' || !KEPT_FINDING_ID.test(value)) usage('a kept finding is named by its fnd_ id');
  return value;
}

/** `workflow findings list`: the workspace's word, and nothing else. */
export function parseKeptFindingsListRequest(value: unknown): KeptFindingsListRequest {
  const object = closed(value, ['workspace'], [], 'a findings list request');
  return { workspace: workspaceWord(object.workspace) };
}

/** `workflow finding show`, `remove` and `restore`: the workspace's word and the finding's id. */
export function parseKeptFindingRequest(value: unknown): KeptFindingRequest {
  const object = closed(value, ['workspace', 'id'], [], 'a finding request');
  return { workspace: workspaceWord(object.workspace), id: findingId(object.id) };
}

/** `workflow finding writeup`: the workspace, the finding, and Run on when the person picked one. */
export function parseKeptFindingWriteupRequest(value: unknown): KeptFindingWriteupRequest {
  const object = closed(value, ['workspace', 'id'], ['provider'], 'a finding write-up request');
  if (object.provider !== undefined && !isAnalyseChoice(object.provider))
    usage(`Run on is ${ANALYSE_CHOICES_IN_WORDS}`);
  return {
    workspace: workspaceWord(object.workspace),
    id: findingId(object.id),
    ...(object.provider === undefined ? {} : { provider: object.provider as AnalyseChoice }),
  };
}

/** `workflow finding made`: the workspace, the finding, and the workflow made from it. */
export function parseKeptFindingMadeRequest(value: unknown): KeptFindingMadeRequest {
  const object = closed(value, ['workspace', 'id', 'ruleId'], [], 'a finding made request');
  if (typeof object.ruleId !== 'string' || !RULE_ID.test(object.ruleId))
    usage('a workflow id is letters, digits and . _ : -');
  return { workspace: workspaceWord(object.workspace), id: findingId(object.id), ruleId: object.ruleId };
}

/** `workflow find -`: the workspace and the words, at most 500 characters. */
export function parseWorkflowFindRequest(value: unknown): WorkflowFindRequest {
  const object = closed(value, ['workspace', 'words'], [], 'a find request');
  if (typeof object.words !== 'string' || [...object.words].length > WORKFLOW_FIND_MAX_WORDS)
    usage(`find's words are at most ${WORKFLOW_FIND_MAX_WORDS} characters`);
  return { workspace: workspaceWord(object.workspace), words: object.words };
}
