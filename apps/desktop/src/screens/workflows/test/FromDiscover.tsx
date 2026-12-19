/**
 * Test cases' From Discover group (hand-over design 2026-11-22 §7; board `workflows-discover-handover.html`, states
 * `cases`, `cases-info`, `case`, `ran`, `gone`): first in the Test pane, the cases kept from the messages a finding of
 * Discover workflows was found from, then the ones flagged — not kept until the person sets what they should do.
 *
 * - **Its line:** where keeping stands ("Keeping 7 of 11…", "Kept once the draft's trigger reads"), or what the cases
 *   come to: "3 of 10 confirmed", or after a run "10 pass · 1 gone"; with the ones that couldn't be read, and Try again,
 *   and the ones over the 200 a workflow holds. Its ⓘ says the rest.
 * - **A row:** who and their first words, and when; what it should do, "· from what you did" while proposed; its
 *   result, Gone, or its flag.
 * - **The detail:** the message, what the person did (while the write-up is here and said so), what it should do with
 *   That's right and Change while proposed, where it came from with Open in Slack or Gmail, Run it; Set… for a flagged
 *   one, and Forget it for one gone at its source.
 *
 * Every word of a message, a name or a place is a sender's, and every word of the write-up a model's: shown only as
 * outside text, never as markup.
 */
import { Button, Spinner } from '@cueplusplus/ui';
import { ExternalLink } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { type AccountNames, aliasOf } from '../../../account-aliases.ts';
import { useBridge } from '../../../bridge-context.tsx';
import { InfoPopover } from '../../../components/InfoPopover.tsx';
import { ListItem, ListItems, RowLines, StatusMark } from '../../../components/ListItems.tsx';
import { SenderWords } from '../../../components/OutsideText.tsx';
import { RowMenu } from '../../../components/RowMenu.tsx';
import { errorMessage } from '../../../ipc.ts';
import type { AccountsInfo } from '../../../messages/accounts.ts';
import { isObject, type JsonObject } from '../../../rule-editor/model.ts';
import { stepTitle } from '../../../workflows/canvas.ts';
import type { CaseExpectV1, CaseResultV1, WorkflowCaseInputV1 } from '../../../workflows/conversation-types.ts';
import type { DiscoverSeedV1 } from '../../../workflows/discover-writeup-types.ts';
import { Problem } from '../../events/parts.tsx';
import { sourceLink } from '../../MessageStory.tsx';
import { DISCOVER_CASES_COPY as COPY, TEST_COPY } from './copy.ts';
import type { DiscoverExamples, DiscoverKeep } from './discover-examples.ts';
import { verdictOf } from './model.ts';
import { Words } from './parts.tsx';
import type { CaseRow } from './use-cases.ts';

type Flagged = Extract<DiscoverKeep, { kind: 'kept' }>['flagged'][number];

/** What the Test pane holds of Discover's examples: the editor's keeping, and the seed it keeps from. */
export interface DiscoverInPane {
  readonly examples: DiscoverExamples;
  readonly seed: DiscoverSeedV1 | null;
}

/** A case kept from one of Discover's messages. */
export function fromDiscover(row: CaseRow): boolean {
  return row.input.source.kind === 'real' && row.input.source.from === 'discover';
}

/** What a case should do, cleared of "proposed": the person said it is right, or set it themselves. */
export function confirmed(expect: CaseExpectV1): CaseExpectV1 {
  if (expect.kind === 'not-started') return { kind: 'not-started' };
  return { kind: 'ends-at', step: expect.step, through: expect.through };
}

/** The names the app has for its accounts, as a link into Gmail or Slack takes them. */
export function accountsFor(names: AccountNames): AccountsInfo {
  const aliases = new Map<string, string>();
  const gmailAddresses = new Map<string, string>();
  const slackTeams = new Map<string, string>();
  for (const [id, name] of names) {
    aliases.set(id, name.alias);
    if (name.email !== null) gmailAddresses.set(id, name.email);
    if (name.team !== null) slackTeams.set(id, name.team);
  }
  return { aliases, gmailAddresses, slackTeams, slackWorkspaces: new Map() };
}

/** A case's time, as a row says it: "20 Oct, 10:12". */
function timeWords(at: string): string {
  const date = new Date(at);
  return Number.isNaN(date.getTime())
    ? ''
    : date.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

/** Where a case should end, in the board's words: "Ends at Reply in the thread", "· answered no" where it was. */
function shouldWords(document: JsonObject, input: WorkflowCaseInputV1): string {
  const { expect } = input;
  if (expect.kind === 'not-started') return TEST_COPY.shouldNotStart;
  const steps = (isObject(document.flow) && isObject(document.flow.steps) ? document.flow.steps : {}) as Record<
    string,
    JsonObject
  >;
  const end = COPY.endsAt(stepTitle(document, steps[expect.step]));
  return input.answers[expect.step] === 'no' ? `${end} · ${COPY.answeredNo}` : end;
}

/** A case's channel, for the words of Gone and Open in. */
const channelOf = (input: WorkflowCaseInputV1): 'gmail' | 'slack' =>
  input.source.kind === 'real' ? input.source.channel : 'slack';

/** A case's mark on its row: Gone, too big, its last run, or not run. */
function markOf(
  row: CaseRow,
  result: CaseResultV1 | null,
  tooBig: boolean,
  gone: boolean,
): { tone: 'ok' | 'danger' | 'warn' | 'neutral'; words: string; verdict: string } {
  if (gone) return { tone: 'neutral', words: COPY.goneFrom[channelOf(row.input)], verdict: 'gone' };
  if (tooBig) return { tone: 'warn', words: TEST_COPY.tooBig, verdict: 'error' };
  if (result === null) return { tone: 'neutral', words: 'Not run', verdict: 'not-run' };
  const verdict = verdictOf(result);
  return verdict === 'passes'
    ? { tone: 'ok', words: 'Passes', verdict }
    : verdict === 'fails'
      ? { tone: 'danger', words: 'Fails', verdict }
      : { tone: 'warn', words: 'Couldn’t run', verdict };
}

/** The group's line: where keeping stands, or what the cases come to, with the ones flagged. */
function groupLine(
  state: DiscoverKeep,
  rows: readonly CaseRow[],
  flagged: readonly Flagged[],
  results: ReadonlyMap<string, CaseResultV1>,
  tooBig: ReadonlySet<string>,
  gone: ReadonlySet<string>,
): { spinning: boolean; words: string } {
  if (state.kind === 'keeping') return { spinning: true, words: COPY.keeping(state.done, state.of) };
  if (state.kind === 'waiting') return { spinning: false, words: COPY.waiting };
  const parts: string[] = [];
  if (rows.length > 0) {
    const ran = rows.every((row) => results.has(row.key) || tooBig.has(row.key));
    if (ran) {
      const verdicts = rows.flatMap((row) => {
        const result = results.get(row.key);
        return result === undefined ? [] : [verdictOf(result)];
      });
      const passed = verdicts.filter((verdict) => verdict === 'passes').length;
      const failed = verdicts.length - passed;
      const goneCount = rows.filter((row) => gone.has(row.key)).length;
      parts.push(COPY.pass(passed));
      if (failed > 0) parts.push(COPY.fail(failed));
      if (goneCount > 0) parts.push(COPY.gone(goneCount));
    } else {
      parts.push(COPY.confirmed(rows.filter((row) => row.input.expect.proposed !== true).length, rows.length));
    }
  }
  for (const flag of ['doesnt-start', 'nothing-tells-apart'] as const) {
    const count = flagged.filter((each) => each.flag === flag).length;
    if (count > 0) parts.push(COPY.flaggedCount[flag](count));
  }
  return { spinning: false, words: parts.join(' · ') };
}

/** Whether the group has anything to show. */
export function groupShown(
  discover: DiscoverInPane | undefined,
  rows: readonly CaseRow[],
  flagged: readonly Flagged[],
): boolean {
  const state = discover?.examples.state ?? { kind: 'none' };
  return (
    rows.length > 0 ||
    flagged.length > 0 ||
    state.kind === 'waiting' ||
    state.kind === 'keeping' ||
    (state.kind === 'kept' && (state.unread.length > 0 || state.over > 0))
  );
}

/** The flagged ones still to set: one the person set since is a case, and listed as one. */
export function flaggedOf(discover: DiscoverInPane | undefined, rows: readonly CaseRow[]): readonly Flagged[] {
  const state = discover?.examples.state;
  if (state?.kind !== 'kept') return [];
  const kept = new Set(rows.flatMap((row) => (row.input.source.kind === 'real' ? [row.input.source.sourceId] : [])));
  return state.flagged.filter((each) => !kept.has(each.example.sourceId));
}

/** The group, first in the Test pane: its line and ⓘ, then its rows, kept ones newest first, then the flagged ones. */
export function FromDiscoverGroup({
  discover,
  rows,
  flagged,
  results,
  tooBig,
  gone,
  document,
  current,
  onOpen,
  onOpenFlagged,
}: {
  discover: DiscoverInPane | undefined;
  rows: readonly CaseRow[];
  flagged: readonly Flagged[];
  results: ReadonlyMap<string, CaseResultV1>;
  tooBig: ReadonlySet<string>;
  gone: ReadonlySet<string>;
  document: JsonObject;
  /** The row open: a case's key, or a flagged one's `flag:<sourceId>`. */
  current: string | null;
  onOpen: (key: string) => void;
  onOpenFlagged: (sourceId: string) => void;
}) {
  const state = discover?.examples.state ?? ({ kind: 'none' } as const);
  const line = groupLine(state, rows, flagged, results, tooBig, gone);
  const newest = [...rows].sort((one, other) => Date.parse(sourceAt(other)) - Date.parse(sourceAt(one)));
  return (
    <section aria-label={COPY.title} data-slot="from-discover" className="flex flex-col gap-(--cue-space-2)">
      <header className="flex flex-wrap items-center gap-(--cue-space-2) text-(length:--cue-text-label)">
        <h4 className="m-0 font-semibold text-fg">{COPY.title}</h4>
        <span data-slot="from-discover-line" className="flex items-center gap-(--cue-space-1) text-fg-muted">
          {line.spinning ? <Spinner size="sm" label={line.words} /> : null}
          {line.words}
        </span>
        <InfoPopover term={COPY.title} label={COPY.infoLabel} sentences={COPY.info} />
      </header>
      {state.kind === 'kept' && state.unread.length > 0 ? (
        <p data-slot="from-discover-unread" className="m-0 flex items-center gap-(--cue-space-2) text-fg-muted">
          {COPY.unread(state.unread.length)}
          <Button size="sm" variant="ghost" onClick={() => discover?.examples.retry()}>
            {COPY.tryAgain}
          </Button>
        </p>
      ) : null}
      {state.kind === 'kept' && state.over > 0 ? (
        <p data-slot="from-discover-over" className="m-0 text-fg-muted">
          {COPY.over(state.over)}
        </p>
      ) : null}
      {newest.length + flagged.length === 0 ? null : (
        // The list scrolls inside the pane, and the detail sits under it.
        <div className="max-h-[40vh] overflow-auto">
          <ListItems label={COPY.title}>
            {newest.map((row) => {
              const result = results.get(row.key) ?? null;
              const mark = markOf(row, result, tooBig.has(row.key), gone.has(row.key));
              const at = row.input.source.kind === 'real' ? row.input.source.at : '';
              return (
                <ListItem
                  key={row.key}
                  current={current === row.key}
                  onOpen={() => onOpen(row.key)}
                  data-case={row.key}
                >
                  <RowLines
                    title={
                      <span data-slot="case-name">
                        <Words text={row.input.name} outside />
                      </span>
                    }
                    when={timeWords(at)}
                    meta={
                      <span data-slot="case-expect">
                        {shouldWords(document, row.input)}
                        {row.input.expect.proposed === true ? (
                          <span
                            data-slot="case-proposed"
                            className="text-fg-subtle"
                          >{` · ${COPY.fromWhatYouDid}`}</span>
                        ) : null}
                      </span>
                    }
                    status={
                      <span data-slot="case-mark" data-verdict={mark.verdict}>
                        <StatusMark tone={mark.tone}>{mark.words}</StatusMark>
                      </span>
                    }
                  />
                </ListItem>
              );
            })}
            {flagged.map((each) => {
              const key = `flag:${each.example.sourceId}`;
              return (
                <ListItem
                  key={key}
                  current={current === key}
                  onOpen={() => onOpenFlagged(each.example.sourceId)}
                  data-flagged={each.flag}
                >
                  <RowLines
                    title={
                      <span data-slot="case-name">
                        <Words text={each.input.name} outside />
                      </span>
                    }
                    when={timeWords(each.example.at)}
                    meta={<span data-slot="case-expect">{COPY.notKept}</span>}
                    status={
                      <span data-slot="case-mark" data-verdict="flagged">
                        <StatusMark tone="warn">{COPY.flag[each.flag]}</StatusMark>
                      </span>
                    }
                  />
                </ListItem>
              );
            })}
          </ListItems>
        </div>
      )}
    </section>
  );
}

const sourceAt = (row: CaseRow) => (row.input.source.kind === 'real' ? row.input.source.at : '');

/** A section of the detail: its small heading, then what it holds. */
function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-(--cue-space-1)">
      <h4 className="m-0 font-normal text-(length:--cue-text-ui) text-fg-muted">{title}</h4>
      {children}
    </section>
  );
}

/** Where a case came from, in a line: its place, its account and its time. */
function FromLine({ input, names }: { input: WorkflowCaseInputV1; names: AccountNames }) {
  const { message, source } = input;
  // The place without the id a case's run matches it by; Gmail's sender without the address.
  const place =
    source.kind === 'real' && source.channel === 'slack'
      ? (message.where ?? '').replace(/\s*<[^<>\s]+>\s*$/u, '')
      : message.from.replace(/\s*<[^<>]*>\s*$/u, '');
  const account = message.account === null ? null : aliasOf(names, message.account);
  const at = source.kind === 'real' ? timeWords(source.at) : '';
  return (
    <span data-slot="case-from" className="text-fg">
      {place === '' ? null : (
        <>
          <Words text={place} outside />
          {' · '}
        </>
      )}
      {[account, at].filter(Boolean).join(' · ')}
    </span>
  );
}

/** One of Discover's kept cases, pressed: its message, what was done, what it should do, where it came from. */
export function DiscoverCasePage({
  row,
  busy,
  gone,
  seed,
  document,
  names,
  onConfirm,
  onChange,
  onRun,
  onForget,
  onRemove,
}: {
  row: CaseRow;
  busy: boolean;
  gone: boolean;
  seed: DiscoverSeedV1 | null;
  document: JsonObject;
  names: AccountNames;
  onConfirm: () => Promise<boolean>;
  onChange: () => void;
  onRun: () => void;
  onForget: () => void;
  onRemove: () => void;
}) {
  const bridge = useBridge();
  const [confirming, setConfirming] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const { input } = row;
  const { source } = input;
  const channel = channelOf(input);
  const did =
    source.kind === 'real' ? (seed?.examples.find((each) => each.sourceId === source.sourceId)?.did ?? null) : null;
  const link =
    source.kind === 'real' && !gone
      ? sourceLink(source.channel, source.account, source.sourceId, accountsFor(names))
      : null;
  const proposed = input.expect.proposed === true;
  return (
    <section
      aria-label={COPY.detail}
      data-slot="discover-case"
      className="flex flex-col gap-(--cue-space-3) border-border border-t pt-(--cue-space-3)"
    >
      <h3 className="sr-only">
        <Words text={input.name} outside />
      </h3>
      <Part title={COPY.message}>
        {gone ? (
          <p data-slot="case-gone" className="m-0 text-fg-muted">
            {COPY.deleted[channel]}
          </p>
        ) : null}
        <p data-slot="case-text" className="m-0 text-fg">
          <SenderWords text={input.message.text === '' ? TEST_COPY.noText : input.message.text} />
        </p>
      </Part>
      {did === null ? null : (
        <Part title={COPY.whatYouDid}>
          <p data-slot="case-did" className="m-0 text-fg">
            <SenderWords text={did} />
          </p>
        </Part>
      )}
      <Part title={COPY.itShould}>
        <p data-slot="case-should" className="m-0 text-fg">
          {shouldWords(document, input)}
        </p>
        {proposed ? (
          <p data-slot="case-not-confirmed" className="m-0 text-fg-muted">
            {COPY.notConfirmed}
          </p>
        ) : null}
      </Part>
      <Part title={COPY.from}>
        <span className="flex flex-wrap items-center gap-(--cue-space-2)">
          <FromLine input={input} names={names} />
          {link === null ? null : (
            <Button
              size="sm"
              variant="ghost"
              icon={ExternalLink}
              onClick={() => {
                setProblem(null);
                bridge.openLink(link.url).catch((error: unknown) => setProblem(errorMessage(error)));
              }}
            >
              {link.label}
            </Button>
          )}
        </span>
      </Part>
      {problem === null ? null : <Problem message={problem} />}
      <div className="flex flex-wrap items-center gap-(--cue-space-2)">
        {proposed && !gone ? (
          <>
            <Button
              size="sm"
              variant="primary"
              loading={confirming}
              onClick={() => {
                setConfirming(true);
                void onConfirm().finally(() => setConfirming(false));
              }}
            >
              {COPY.thatsRight}
            </Button>
            <Button size="sm" variant="secondary" disabled={confirming} onClick={onChange}>
              {COPY.change}
            </Button>
          </>
        ) : null}
        <Button size="sm" variant="secondary" loading={busy} onClick={onRun}>
          {COPY.runIt}
        </Button>
        {gone ? (
          <Button size="sm" variant="secondary" onClick={onForget}>
            {COPY.forget}
          </Button>
        ) : null}
        <span className="ml-auto">
          <RowMenu
            always
            label={TEST_COPY.caseMenu}
            items={[{ label: TEST_COPY.remove, danger: true, onSelect: onRemove }]}
          />
        </span>
      </div>
    </section>
  );
}

/** A flagged one, pressed: its message, why it isn't kept, where it came from, and Set…. */
export function FlaggedPage({ flagged, names, onSet }: { flagged: Flagged; names: AccountNames; onSet: () => void }) {
  const { input, flag } = flagged;
  return (
    <section
      aria-label={COPY.detail}
      data-slot="discover-flagged"
      className="flex flex-col gap-(--cue-space-3) border-border border-t pt-(--cue-space-3)"
    >
      <h3 className="sr-only">
        <Words text={input.name} outside />
      </h3>
      <Part title={COPY.message}>
        <p data-slot="case-text" className="m-0 text-fg">
          <SenderWords text={input.message.text === '' ? TEST_COPY.noText : input.message.text} />
        </p>
      </Part>
      {flagged.example.did === null ? null : (
        <Part title={COPY.whatYouDid}>
          <p data-slot="case-did" className="m-0 text-fg">
            <SenderWords text={flagged.example.did} />
          </p>
        </Part>
      )}
      <Part title={COPY.itShould}>
        <p data-slot="case-should" className="m-0 text-fg">
          {COPY.notSet}
        </p>
        <p data-slot="case-flag-why" className="m-0 text-fg-muted">
          {COPY.why[flag]}
        </p>
      </Part>
      <Part title={COPY.from}>
        <FromLine input={input} names={names} />
      </Part>
      <div className="flex flex-wrap items-center gap-(--cue-space-2)">
        <Button size="sm" variant="primary" onClick={onSet}>
          {COPY.set}
        </Button>
      </div>
    </section>
  );
}
