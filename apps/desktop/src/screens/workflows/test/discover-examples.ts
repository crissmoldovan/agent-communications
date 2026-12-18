/**
 * Discover's messages kept as the workflow's test cases (hand-over design 2026-11-22 §6, plan X3): each message a
 * finding of Discover workflows was found from, read again in full from its channel and kept with where it came from,
 * and what it should do proposed from what the person did — until the person confirms it.
 *
 * - **When:** in the editor that owns the cases, so it happens with the Test pane closed, once the draft's trigger reads:
 *   an event type, and at least one step, so the empty workflow Describe it starts from is not taken for a draft. Once
 *   per seed and trigger channel; a run that fails waits, and tries again when the draft changes.
 * - **Which:** the seed's examples of the trigger's channel, newest first, none whose message is a case already, and no
 *   more than the 200 cases a workflow holds.
 * - **Read fresh:** `readMessageText`, at most three at a time, never a read the window kept and never Discover's copy
 *   (`preview`): a message that can't be read is not kept.
 * - **Proposed, never "doesn't start":** every one was answered where the trigger watches, so each is run on the draft —
 *   in batches, as every case run — and its end proposed (`proposed: true`). One the draft doesn't start on, or one the
 *   person didn't act on that nothing in the draft tells apart, is flagged and not kept: a case must say what it does.
 *
 * Nothing here is sent anywhere: the reads are the person's own, read-only, and the runs send nothing, start nothing and
 * write nothing. A message's words are a sender's, kept only as a case's text, shown only as outside text.
 *
 * **A kept finding made into a workflow** (kept findings design 2026-11-23 §9): the workflow's first save marks the
 * finding made (`workflow finding made`), which hides it from the list and find; a Describe it cancelled marks nothing.
 * Its record stays while its examples wait: opening the saved workflow again, after a restart too, reads the made
 * finding (`useMadeFinding`) and keeps its examples that are not cases yet, as above. Once none waits — each a case, or
 * dropped (of another channel than the trigger's, past the 200, or refused at the first save) — the app removes it
 * (`workflow finding remove`), and its record goes.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { type AccountNames, aliasOf } from '../../../account-aliases.ts';
import { useBridge } from '../../../bridge-context.tsx';
import { splitEnvelopes } from '../../../envelope.ts';
import { isAccountName, isPlainValue } from '../../../grammar.ts';
import type { Bridge, Call, KeptFindingRowV1 } from '../../../ipc.ts';
import { slackParts } from '../../../messages/read.ts';
import {
  type MessageText,
  MOST_AT_ONCE,
  readMessageText,
  type TextTarget,
  type TextWhy,
} from '../../../messages/text.ts';
import { canonical, type JsonObject } from '../../../rule-editor/model.ts';
import type { CaseExpectV1, CaseResultV1, WorkflowCaseInputV1 } from '../../../workflows/conversation-types.ts';
import type { DiscoverExampleV1, DiscoverSeedV1 } from '../../../workflows/discover-writeup-types.ts';
import { useTenantView } from '../../tenant/TenantProvider.tsx';
import { keptListRows, readKeptList, readKeptShow } from '../found/read-kept.ts';
import { seedOfKept } from '../found/seed-of-kept.ts';
import { EXAMPLES_COPY } from './copy.ts';
import { CASE_BOUNDS, channelOf, endStepOf, eventTypeOf, GATE_ANSWER, stepIdsInOrder } from './model.ts';
import type { PickedExample } from './RealExamples.tsx';
import { runnable } from './review-line.ts';
import { runBatched } from './run-batched.ts';
import { slackWords } from './search-hits.ts';
import type { CaseRow, Cases } from './use-cases.ts';

/** Why an example is not kept until the person sets what it should do. */
export type DiscoverFlag = 'doesnt-start' | 'nothing-tells-apart';

/** Where keeping the seed's examples stands. */
export type DiscoverKeep =
  /** No seed, or one with no examples. */
  | { readonly kind: 'none' }
  /** The draft's trigger doesn't read yet, or a run couldn't be made: kept once it reads. */
  | { readonly kind: 'waiting' }
  | { readonly kind: 'keeping'; readonly done: number; readonly of: number }
  | {
      readonly kind: 'kept';
      readonly kept: number;
      /** The ones whose message couldn't be read again, by the example's id, with why. */
      readonly unread: readonly { readonly id: string; readonly why: TextWhy }[];
      readonly flagged: readonly {
        readonly example: DiscoverExampleV1;
        readonly input: WorkflowCaseInputV1;
        readonly flag: DiscoverFlag;
      }[];
      /** The ones not kept because the workflow would pass its 200 cases. */
      readonly over: number;
    };

/** What the editor holds of Discover's examples: where keeping stands, Try again, and what Describe it may be offered. */
export interface DiscoverExamples {
  readonly state: DiscoverKeep;
  /** Reads the ones that couldn't be read, again, fresh. */
  readonly retry: () => void;
  /** The kept ones the person acted on, newest first, at most 10: offered to Describe it, read only after a yes. */
  readonly offer: readonly PickedExample[];
}

/** The most of them offered to Describe it at once (§6), as the examples a turn takes. */
export const DISCOVER_OFFER_MOST = 10;
/** The most steps a case passes through on its way to its end (the event service's `CASE_LIMITS.through`). */
const THROUGH_MOST = 32;
/** A Gmail message's id, as Rust checks it (`messages/text.ts`). */
const GMAIL_ID = /^[0-9A-Za-z_-]{1,128}$/u;

const NONE: DiscoverKeep = { kind: 'none' };
const WAITING: DiscoverKeep = { kind: 'waiting' };

// ── The case a message makes ───────────────────────────────────────────────────────────────────────────────────

/** `text` cut to `most` characters, by code point. */
function cut(text: string, most: number): string {
  const chars = [...text];
  return chars.length > most ? chars.slice(0, most).join('') : text;
}

/** `text` cut to `most` characters with an ellipsis where it was cut. */
function cutWithEllipsis(text: string, most: number): string {
  const chars = [...text];
  return chars.length > most ? `${chars.slice(0, most - 1).join('')}…` : text;
}

/** An envelope's content: what is inside it, or, where the CLI gave none, the text as it came. */
function unwrapped(enveloped: string): string {
  const parts = splitEnvelopes(enveloped);
  const inside = parts.filter((part) => part.kind === 'outside');
  return (inside.length > 0 ? inside : parts).map((part) => part.text).join('\n');
}

/** `name <id>`, the name cut so the whole fits `most`; `<id>` alone for no name. */
function named(name: string, id: string, most: number): string {
  const room = most - id.length - 3;
  const shown = cut(name.replace(/\s+/gu, ' ').trim(), Math.max(0, room));
  return shown === '' ? `<${id}>` : `${shown} <${id}>`;
}

/**
 * The test case one of Discover's messages makes, from its fresh read (§6 step 3): its own words (Slack's without the
 * CLI's own sections), Slack's author and place by their ids as a case's run matches them (`Name <U…>`, `#name <C…>`,
 * `<D…>`), Gmail's sender and subject as the read gives them, the item's files, and where it came from. What it should
 * do is `proposeFor`'s to say: until then it says nothing it could pass for.
 */
export function caseOfExample(example: DiscoverExampleV1, text: MessageText, type: string): WorkflowCaseInputV1 {
  const words = cut(example.channel === 'slack' ? slackWords(text.text) : unwrapped(text.text), CASE_BOUNDS.text);
  const who = text.name ?? example.who ?? '';
  let from: string;
  let where: string | null;
  let subject: string | null;
  if (example.channel === 'slack') {
    from = example.userId === null ? cut(who, CASE_BOUNDS.from) : named(who, example.userId, CASE_BOUNDS.from);
    const place = example.where.replace(/^#/u, '');
    where =
      example.channelId === null
        ? cut(example.where, CASE_BOUNDS.where) || null
        : example.channelId.startsWith('D')
          ? `<${example.channelId}>`
          : named(place === '' ? '' : `#${place}`, example.channelId, CASE_BOUNDS.where);
    subject = null;
  } else {
    const address = text.address;
    from = cut(
      address === null ? who : text.name === null ? address : `${text.name.replace(/[<>]/gu, '')} <${address}>`,
      CASE_BOUNDS.from,
    );
    where = null;
    subject = text.subject === null ? null : cut(text.subject, CASE_BOUNDS.subject);
  }
  const first =
    words
      .split('\n')
      .map((line) => line.replace(/\s+/gu, ' ').trim())
      .find((line) => line !== '') ??
    subject ??
    '';
  const name = cutWithEllipsis(
    [who.replace(/\s+/gu, ' ').trim() || EXAMPLES_COPY.unknownSender, first].filter(Boolean).join(' · '),
    CASE_BOUNDS.name,
  );
  return {
    name,
    message: {
      type,
      from,
      where,
      subject,
      text: words,
      attachments: example.files
        .map((file) => cut(file, CASE_BOUNDS.attachmentName))
        .filter((file) => file !== '')
        .slice(0, CASE_BOUNDS.attachments),
      account: example.account,
    },
    answers: {},
    realJudges: false,
    expect: { kind: 'ends-at', step: '', through: [] },
    source: {
      kind: 'real',
      channel: example.channel,
      account: example.account,
      sourceId: example.sourceId,
      at: example.at,
      from: 'discover',
    },
  };
}

// ── What it should do ──────────────────────────────────────────────────────────────────────────────────────────

/** What a flagged one expects until the person sets it: where a new case would end, never "doesn't start". */
function unset(document: JsonObject): CaseExpectV1 {
  return { kind: 'ends-at', step: endStepOf(document) ?? '', through: [] };
}

/** The end `result` reached, proposed: its last step, passing the ones before it. Null for a run with no step. */
function endOf(result: CaseResultV1): CaseExpectV1 | null {
  const end = result.path.at(-1);
  if (end === undefined) return null;
  return { kind: 'ends-at', step: end, through: result.path.slice(0, -1).slice(0, THROUGH_MOST), proposed: true };
}

/**
 * What one of Discover's examples should do, proposed from what the person did (§6 step 4), run on `document` by `run`
 * — never "doesn't start", since each was answered where the trigger watches:
 *
 * - acted on, or not known: run as it is (every judge `yes`, every outside step its first outcome). It ends somewhere:
 *   that end, passing the path before it. It doesn't start: flagged **Doesn't start**, a draft bug.
 * - not acted on: run as it is. A condition already answered `no` on the way: that end. Otherwise the first judge on
 *   its path is answered `no` — kept in the case — and it runs again: that end. With neither: flagged **Nothing tells
 *   these apart**. The workflow's own judge before the steps is never the one: answering it `no` would be not starting.
 *
 * `input` is the case its fresh read makes (`caseOfExample`). A run that can't be made rejects, and nothing is proposed.
 */
export async function proposeFor(
  example: DiscoverExampleV1,
  document: JsonObject,
  run: (inputs: readonly WorkflowCaseInputV1[]) => Promise<readonly CaseResultV1[]>,
  input: WorkflowCaseInputV1,
): Promise<{ input: WorkflowCaseInputV1 } | { flag: DiscoverFlag; input: WorkflowCaseInputV1 }> {
  const end = endStepOf(document);
  // What a run is told to expect only so it can be run: what it reaches is what is proposed.
  const probe = (answers: Readonly<Record<string, string>>): WorkflowCaseInputV1 => ({
    ...input,
    answers,
    expect: end === null ? { kind: 'not-started' } : { kind: 'ends-at', step: end, through: [] },
  });
  const flagged = (flag: DiscoverFlag) => ({ flag, input: { ...input, expect: unset(document) } });
  const once = async (answers: Readonly<Record<string, string>>): Promise<CaseResultV1> => {
    const [result] = await run([probe(answers)]);
    if (result === undefined) throw new Error('the run gave no result');
    if (result.error !== null) throw new Error(result.error);
    return result;
  };
  const proposed = (result: CaseResultV1, answers: Readonly<Record<string, string>>) => {
    const expect = endOf(result);
    return expect === null ? flagged('nothing-tells-apart') : { input: { ...input, answers, expect } };
  };

  const first = await once({});
  if (!first.started) return flagged('doesnt-start');
  if (example.acted !== false) return proposed(first, {});
  if (first.steps.some((step) => step.kind === 'condition' && step.outcome === 'no')) return proposed(first, {});
  const judge = first.steps.find((step) => step.kind === 'judge' && step.stepId !== GATE_ANSWER);
  if (judge === undefined) return flagged('nothing-tells-apart');
  const answers = Object.fromEntries([[judge.stepId, 'no']]) as Readonly<Record<string, string>>;
  const second = await once(answers);
  if (!second.started) return flagged('doesnt-start');
  return proposed(second, answers);
}

// ── Runs, together ─────────────────────────────────────────────────────────────────────────────────────────────

/**
 * One `run` for many proposals at once: the runs asked for together go to the event service together, in batches
 * (`runBatched`), inline on `document` and kept nowhere. A run that couldn't be made, or came back with an error,
 * rejects.
 */
function runsTogether(
  bridge: Bridge,
  document: JsonObject,
): (inputs: readonly WorkflowCaseInputV1[]) => Promise<readonly CaseResultV1[]> {
  const tried = runnable(document);
  const call = (cases: readonly WorkflowCaseInputV1[] | null): Call => ({
    kind: 'eventsWorkflowCasesRun',
    ruleId: null,
    request: { document: tried, caseIds: null, cases: cases ?? [], realJudges: false, keep: false },
  });
  let waiting: {
    inputs: readonly WorkflowCaseInputV1[];
    resolve: (results: readonly CaseResultV1[]) => void;
    reject: (error: Error) => void;
  }[] = [];
  const flush = async () => {
    const asked = waiting;
    waiting = [];
    const { results, problem } = await runBatched(
      bridge,
      call,
      asked.flatMap((each, at) => each.inputs.map((input, index) => ({ key: `${at}:${index}`, input, caseId: null }))),
    );
    asked.forEach((each, at) => {
      const found = each.inputs.map((_input, index) => results.get(`${at}:${index}`));
      const wrong = found.find((result) => result === undefined || result.error !== null);
      if (wrong === undefined) each.resolve(found as CaseResultV1[]);
      else each.reject(new Error(wrong?.error ?? problem ?? 'the run could not be made'));
    });
  };
  return (inputs) =>
    new Promise((resolve, reject) => {
      // Every proposal asks before the first is sent: they are gathered until the next turn of the event loop.
      if (waiting.length === 0) setTimeout(() => void flush(), 0);
      waiting.push({ inputs, resolve, reject });
    });
}

/** `items` through `each`, at most `most` at a time, each one's outcome in their order. */
async function atMost<T, R>(items: readonly T[], most: number, each: (item: T) => Promise<R>): Promise<R[]> {
  const outcomes: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const at = next;
      next += 1;
      outcomes[at] = await each(items[at] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(most, items.length) }, worker));
  return outcomes;
}

/** Reads one example's message again, fresh, in its account by name; why not, for one the app can't name or key. */
function readExample(bridge: Bridge, example: DiscoverExampleV1) {
  const { channel, accountName: account, sourceId: id } = example;
  if (!isAccountName(account)) return Promise.resolve({ state: 'failed', why: 'not-set-up' } as const);
  const keyed = channel === 'gmail' ? isPlainValue(id) && GMAIL_ID.test(id) : slackParts(id) !== null;
  if (!keyed) return Promise.resolve({ state: 'failed', why: 'not-found' } as const);
  return readMessageText(bridge, { key: `${channel}:${example.account}:${id}`, channel, account, id });
}

// ── The hook ───────────────────────────────────────────────────────────────────────────────────────────────────

/** Whether the draft's trigger reads: an event type, and a step for a case to end at. */
function triggerReads(document: JsonObject): boolean {
  return eventTypeOf(document) !== '' && stepIdsInOrder(document).length > 0;
}

/** The kept cases' messages, by where each came from. */
function sourcesOf(cases: Cases): Set<string> {
  return new Set(cases.rows.flatMap((row) => (row.input.source.kind === 'real' ? [row.input.source.sourceId] : [])));
}

export function useDiscoverExamples(input: {
  readonly seed: DiscoverSeedV1 | null;
  readonly document: JsonObject;
  readonly cases: Cases;
}): DiscoverExamples {
  const { seed, document, cases } = input;
  const bridge = useBridge();
  const hasExamples = seed !== null && seed.examples.length > 0;
  const [state, setState] = useState<DiscoverKeep>(hasExamples ? WAITING : NONE);
  // The newest of each, for work that outlives the render it started in.
  const casesNow = useRef(cases);
  casesNow.current = cases;
  const documentNow = useRef(document);
  documentNow.current = document;
  const stateNow = useRef(state);
  stateNow.current = state;
  // What was kept already: for which seed and trigger channel; whether keeping is under way; the ones not read.
  const keptFor = useRef<{ seed: DiscoverSeedV1; channel: string } | null>(null);
  const busy = useRef(false);
  const unread = useRef<readonly DiscoverExampleV1[]>([]);
  const live = useRef(true);
  useEffect(
    () => () => {
      live.current = false;
    },
    [],
  );

  const show = useCallback((next: DiscoverKeep) => {
    if (live.current) setState(next);
  }, []);

  /** Keeps `only` of the seed's examples (all of them, for null): read, proposed, run and added. */
  const keep = useCallback(
    async (kept: DiscoverSeedV1, only: readonly DiscoverExampleV1[] | null) => {
      busy.current = true;
      const draft = documentNow.current;
      const channel = channelOf(draft) ?? '';
      const type = eventTypeOf(draft);
      const before = stateNow.current;
      const have = sourcesOf(casesNow.current);
      const seen = new Set<string>();
      const fitting = (only ?? kept.examples).filter((example) => {
        if (example.channel !== channel || have.has(example.sourceId) || seen.has(example.sourceId)) return false;
        seen.add(example.sourceId);
        return true;
      });
      const room = Math.max(0, CASE_BOUNDS.perWorkflow - casesNow.current.rows.length);
      const chosen = fitting.slice(0, room);
      const over = (only === null ? 0 : before.kind === 'kept' ? before.over : 0) + (fitting.length - chosen.length);
      let done = 0;
      const tick = () => {
        done += 1;
        show({ kind: 'keeping', done, of: chosen.length });
      };
      show({ kind: 'keeping', done, of: chosen.length });

      // Each message read again, fresh, at most three at a time.
      const read = await atMost(chosen, MOST_AT_ONCE, async (example) => {
        const outcome = await readExample(bridge, example);
        if (outcome.state === 'failed') tick();
        return { example, outcome };
      });
      // What each should do, every run asked together.
      const run = runsTogether(bridge, draft);
      const settled = await Promise.allSettled(
        read.map(async ({ example, outcome }) => {
          if (outcome.state !== 'read') return null;
          const proposal = await proposeFor(example, draft, run, caseOfExample(example, outcome.text, type));
          tick();
          return { example, proposal };
        }),
      );
      if (settled.some((each) => each.status === 'rejected')) {
        // A run that couldn't be made: nothing is kept, and it is tried again when the draft changes.
        busy.current = false;
        show(WAITING);
        return;
      }
      let added = 0;
      const flagged: Extract<DiscoverKeep, { kind: 'kept' }>['flagged'][number][] = [];
      for (const each of settled) {
        const made = each.status === 'fulfilled' ? each.value : null;
        if (made === null) continue;
        if ('flag' in made.proposal)
          flagged.push({ example: made.example, input: made.proposal.input, flag: made.proposal.flag });
        else if ((await casesNow.current.add(made.proposal.input)) !== 'failed') added += 1;
      }
      const missed = read.filter(({ outcome }) => outcome.state === 'failed');
      unread.current = missed.map(({ example }) => example);
      keptFor.current = { seed: kept, channel };
      busy.current = false;
      const earlier = only !== null && before.kind === 'kept' ? before : null;
      show({
        kind: 'kept',
        kept: (earlier?.kept ?? 0) + added,
        unread: missed.map(({ example, outcome }) => ({
          id: example.id,
          why: outcome.state === 'failed' ? outcome.why : 'other',
        })),
        flagged: [...(earlier?.flagged ?? []), ...flagged],
        over,
      });
    },
    [bridge, show],
  );

  const documentKey = useMemo(() => canonical(document), [document]);
  const reads = triggerReads(document);
  const channel = channelOf(document) ?? '';
  const casesState = cases.state;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a changed draft is a reason to look again; `cases` is read now.
  useEffect(() => {
    if (seed === null || seed.examples.length === 0) {
      show(NONE);
      return;
    }
    const now = casesNow.current;
    // The cases there already are read first, so none is kept twice.
    if (now.state === 'idle') {
      now.open();
      return;
    }
    if (now.state !== 'ready' || busy.current) return;
    if (keptFor.current?.seed === seed && keptFor.current.channel === channel) return;
    if (!reads) {
      show(WAITING);
      return;
    }
    void keep(seed, null);
  }, [seed, documentKey, reads, channel, casesState, keep, show]);

  const retry = useCallback(() => {
    if (seed === null || busy.current || unread.current.length === 0) return;
    void keep(seed, unread.current);
  }, [keep, seed]);

  const rows = cases.rows;
  const offer = useMemo((): readonly PickedExample[] => {
    if (seed === null) return [];
    const acted = new Map(seed.examples.map((example) => [example.sourceId, example.acted]));
    return rows
      .flatMap((row) => {
        const { source } = row.input;
        return source.kind === 'real' &&
          source.from === 'discover' &&
          acted.has(source.sourceId) &&
          acted.get(source.sourceId) !== false
          ? [{ at: Date.parse(source.at), example: { message: row.input.message, sourceId: source.sourceId } }]
          : [];
      })
      .sort((one, other) => other.at - one.at)
      .slice(0, DISCOVER_OFFER_MOST)
      .map((each) => each.example);
  }, [rows, seed]);

  return { state, retry, offer };
}

// ── The kept finding a workflow is made from ───────────────────────────────────────────────────────────────────

/**
 * Whether none of `seed`'s examples waits any more (§9): it has none; or keeping is done, every one read, and each one
 * flagged has been set since, and is a case. One that is not a case and is neither is dropped: of another channel than
 * the trigger's, past the 200 cases, or refused when the held cases were stored.
 */
export function noneWaits(seed: DiscoverSeedV1, state: DiscoverKeep, rows: readonly CaseRow[]): boolean {
  if (seed.examples.length === 0) return true;
  if (state.kind !== 'kept' || state.unread.length > 0) return false;
  const kept = new Set(rows.flatMap((row) => (row.input.source.kind === 'real' ? [row.input.source.sourceId] : [])));
  return state.flagged.every((each) => kept.has(each.example.sourceId));
}

/**
 * A saved workflow's made finding, read when it opens (§9): the workspace's kept findings, the one made into `ruleId`,
 * and it opened — its seed given to `onFound` with the workspace it is kept in. Nothing while `on` is false, without a
 * workspace, or when none was made into it; a read that fails gives nothing.
 */
export function useMadeFinding(input: {
  readonly on: boolean;
  readonly workspace: string | null;
  readonly ruleId: string;
  readonly onFound: (seed: DiscoverSeedV1, workspace: string) => void;
}): void {
  const { on, workspace, ruleId } = input;
  const bridge = useBridge();
  // The examples name their accounts as the pane's do, so each message can be read again (kept findings §9): read once
  // the workspaces are, or a workflow opened as the app starts would find its examples' accounts unknown and drop them.
  const view = useTenantView();
  const accounts = useRef<readonly { id: string; name: string }[]>([]);
  accounts.current = view.tenants.flatMap((tenant) => tenant.accounts);
  const named = view.status !== 'loading';
  const found = useRef(input.onFound);
  found.current = input.onFound;
  useEffect(() => {
    if (!on || workspace === null || !named) return;
    let live = true;
    void (async () => {
      try {
        // What Workflows' list beside it read, when that holds the made one (show checks it is still there); else read,
        // joining the list's read if it is out.
        const madeIn = (rows: readonly KeptFindingRowV1[] | null) => rows?.find((row) => row.made === ruleId);
        const made =
          madeIn(keptListRows(bridge, workspace)) ?? madeIn(await readKeptList(bridge, workspace, { join: true }));
        if (!live || made === undefined) return;
        const shown = await bridge.cli({ kind: 'workflowFindingShow', workspace, id: made.id });
        const read = shown.status === 'ok' ? readKeptShow(shown.data) : null;
        if (!live || read?.kind !== 'finding') return;
        found.current(seedOfKept(read.finding, read.finding.writeup, accounts.current), workspace);
      } catch {
        // An event service that can't answer keeps the finding for the next time the workflow opens.
      }
    })();
    return () => {
      live = false;
    };
  }, [bridge, on, workspace, ruleId, named]);
}

/** What the editor tells the made finding: a save stored the workflow under `ruleId`. */
export interface FindingMade {
  readonly saved: (ruleId: string) => void;
}

/**
 * The kept finding `seed` came from, made into the workflow and then removed (§9): `saved` after each save marks it made
 * once — the first save, or the next one when the event service couldn't be reached — and once it is made and none of
 * its examples waits, it is removed. `made` says it was made already: the seed was read from a saved workflow's made
 * finding. Never anything for a seed with no finding, without a workspace, or while `on` is false; a Describe it that
 * is never saved marks nothing.
 */
export function useFindingMade(input: {
  readonly on: boolean;
  readonly seed: DiscoverSeedV1 | null;
  readonly workspace: string | null;
  readonly made: boolean;
  readonly examples: DiscoverExamples;
  readonly cases: Cases;
}): FindingMade {
  const { on, seed, workspace, made, examples, cases } = input;
  const bridge = useBridge();
  const findingId = seed?.findingId ?? null;
  // The findings marked made here, the one being marked, and the ones removed or asked to be.
  const [marked, setMarked] = useState<ReadonlySet<string>>(new Set());
  const markedNow = useRef(marked);
  const marking = useRef<string | null>(null);
  const removed = useRef(new Set<string>());
  const now = useRef({ on, findingId, workspace });
  now.current = { on, findingId, workspace };

  const saved = useCallback(
    (ruleId: string) => {
      const { on: here, findingId: id, workspace: word } = now.current;
      if (!here || id === null || word === null || markedNow.current.has(id) || marking.current === id) return;
      marking.current = id;
      void bridge
        .cli({ kind: 'workflowFindingMade', workspace: word, id, ruleId })
        .then(
          (answer) => {
            const data = answer.status === 'ok' ? answer.data : null;
            const kind = typeof data === 'object' && data !== null ? (data as { kind?: unknown }).kind : null;
            // Missing: removed meanwhile, or never kept here, so there is nothing left to remove either. Anything else,
            // and the next save asks again.
            if (kind === 'done' || kind === 'missing') {
              markedNow.current = new Set([...markedNow.current, id]);
              setMarked(markedNow.current);
            }
            if (kind === 'missing') removed.current.add(id);
          },
          () => undefined,
        )
        .finally(() => {
          if (marking.current === id) marking.current = null;
        });
    },
    [bridge],
  );

  const isMade = findingId !== null && (made || marked.has(findingId));
  const settled = seed !== null && noneWaits(seed, examples.state, cases.rows);
  useEffect(() => {
    if (!on || !isMade || !settled || findingId === null || workspace === null) return;
    if (removed.current.has(findingId)) return;
    removed.current.add(findingId);
    void bridge.cli({ kind: 'workflowFindingRemove', workspace, id: findingId }).then(
      (answer) => {
        // One the event service couldn't remove is asked again when something changes.
        if (answer.status !== 'ok') removed.current.delete(findingId);
      },
      () => removed.current.delete(findingId),
    );
  }, [bridge, on, isMade, settled, findingId, workspace]);

  return { saved };
}

// ── Gone at its source ─────────────────────────────────────────────────────────────────────────────────────────

/**
 * Which of the kept Discover messages are gone at their source (hand-over design §7), each read again fresh at most once
 * per app session — one record a bridge, as the app has one bridge a session — and at most three at a time. A read
 * answering gone (exit 66) or not found marks it; any other failure marks nothing. What a read gives is not kept: only
 * whether it was there.
 */
class GoneBook {
  readonly #bridge: Bridge;
  readonly #checked = new Map<string, 'reading' | 'there' | 'gone'>();
  readonly #queue: TextTarget[] = [];
  readonly #listeners = new Set<() => void>();
  #running = 0;
  #version = 0;

  constructor(bridge: Bridge) {
    this.#bridge = bridge;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** A number that changes whenever a read comes back, for React to know when to look again. */
  readonly version = (): number => this.#version;

  gone(key: string): boolean {
    return this.#checked.get(key) === 'gone';
  }

  /** Reads `target` once this session: nothing when it was checked, or is being. */
  check(target: TextTarget): void {
    if (this.#checked.has(target.key)) return;
    this.#checked.set(target.key, 'reading');
    this.#queue.push(target);
    this.#next();
  }

  #next(): void {
    while (this.#running < MOST_AT_ONCE) {
      const target = this.#queue.shift();
      if (target === undefined) return;
      this.#running += 1;
      void readMessageText(this.#bridge, target).then((outcome) => {
        const gone = outcome.state === 'failed' && (outcome.why === 'gone' || outcome.why === 'not-found');
        this.#checked.set(target.key, gone ? 'gone' : 'there');
        this.#running -= 1;
        this.#version += 1;
        for (const listener of this.#listeners) listener();
        this.#next();
      });
    }
  }
}

const GONE_BOOKS = new WeakMap<Bridge, GoneBook>();

function goneBookOf(bridge: Bridge): GoneBook {
  let book = GONE_BOOKS.get(bridge);
  if (book === undefined) {
    book = new GoneBook(bridge);
    GONE_BOOKS.set(bridge, book);
  }
  return book;
}

/** Where a kept Discover case's message is read from: its channel, its account by name, its id; null where it can't be. */
function goneTarget(row: CaseRow, names: AccountNames): TextTarget | null {
  const { source } = row.input;
  if (source.kind !== 'real' || source.from !== 'discover') return null;
  const account = aliasOf(names, source.account);
  if (!isAccountName(account)) return null;
  const { channel, sourceId: id } = source;
  const keyed = channel === 'gmail' ? isPlainValue(id) && GMAIL_ID.test(id) : slackParts(id) !== null;
  return keyed ? { key: `${channel}:${source.account}:${id}`, channel, account, id } : null;
}

/** The keys of the kept Discover cases whose message is gone at its source: read when the pane shows them. */
export function useGone(rows: readonly CaseRow[], names: AccountNames): ReadonlySet<string> {
  const bridge = useBridge();
  const book = goneBookOf(bridge);
  const version = useSyncExternalStore(book.subscribe, book.version);
  const targets = useMemo(
    () =>
      rows.flatMap((row) => {
        const target = goneTarget(row, names);
        return target === null ? [] : [{ key: row.key, target }];
      }),
    [rows, names],
  );
  useEffect(() => {
    for (const { target } of targets) book.check(target);
  }, [book, targets]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a read come back is a reason to look again.
  return useMemo(
    () => new Set(targets.filter(({ target }) => book.gone(target.key)).map(({ key }) => key)),
    [book, targets, version],
  );
}
