/**
 * What Discover kept, read at the edge (kept findings design 2026-11-23 §8–§11): `workflow findings list`, `workflow
 * finding show` and `workflow finding writeup`, each in the event service's shapes, anything of another shape left out.
 * The one reader of each: Workflows' list, a found one's page, Describe it's card and Use what was seen, and a saved
 * workflow's made finding all read them here. Every text in them stays enveloped, as it came, for the screens to show as
 * someone else's words.
 *
 * The list is read through the readings the screens keep (`readKept`), so the screen that reads it again — the editor
 * beside Workflows' list, Describe it's card — joins a read already out, or finds what the list read.
 */
import type { Loadable } from '../../../data.tsx';
import { keptReading, readKept } from '../../../hooks/use-call.ts';
import {
  ANALYSE_PROVIDERS,
  type Bridge,
  type KeptExampleV1,
  type KeptFindingRowV1,
  type KeptFindingShowV1,
  type KeptFindingsCall,
  type KeptMarkV1,
  WORKFLOW_DISCOVER_STEPS,
  type WorkflowDiscoverStep,
} from '../../../ipc.ts';
import type { WorkflowWriteupResultV1, WorkflowWriteupV1 } from '../../../workflows/discover-writeup-types.ts';
import { KEPT_FINDING_ID, readWorkflowWriteup } from '../discover/discover-workflows-model.ts';

const SOURCES = ['slack', 'mail', 'sessions'] as const;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((each): each is string => typeof each === 'string') : [];

/** One row as `workflow findings list` answers it; null for anything of another shape. */
export function readKeptRow(raw: unknown): KeptFindingRowV1 | null {
  if (!isRecord(raw)) return null;
  const id = text(raw.id);
  const title = text(raw.title);
  const place = text(raw.place);
  const source = SOURCES.find((each) => each === raw.source);
  const firstFoundAt = text(raw.firstFoundAt);
  const foundAt = text(raw.foundAt);
  const count = raw.count;
  const mark: KeptMarkV1 | undefined =
    raw.mark === 'new' || raw.mark === 'again' || raw.mark === null ? raw.mark : undefined;
  if (
    id === null ||
    !KEPT_FINDING_ID.test(id) ||
    title === null ||
    place === null ||
    source === undefined ||
    firstFoundAt === null ||
    foundAt === null ||
    typeof count !== 'number' ||
    !Number.isSafeInteger(count) ||
    count < 0 ||
    mark === undefined ||
    !(raw.last === null || typeof raw.last === 'string') ||
    !(raw.made === null || typeof raw.made === 'string')
  )
    return null;
  return { id, title, source, place, count, last: raw.last, firstFoundAt, foundAt, mark, made: raw.made };
}

/** `workflow findings list`'s rows, made ones too; null when it is not one. A row that doesn't read is left out. */
export function readKeptRows(value: unknown): KeptFindingRowV1[] | null {
  if (!isRecord(value) || value.kind !== 'findings' || !Array.isArray(value.findings)) return null;
  return value.findings.flatMap((raw) => {
    const row = readKeptRow(raw);
    return row === null ? [] : [row];
  });
}

/** A kept write-up, as `workflow discover writeup` would answer its parts; null for anything of another shape. */
function writeupOf(value: unknown): WorkflowWriteupV1 | null {
  if (!isRecord(value)) return null;
  // Its provider is only what the reader checks: a kept write-up is read with any.
  const read = readWorkflowWriteup({ kind: 'writeup', provider: ANALYSE_PROVIDERS[0], writeup: value });
  return read?.kind === 'writeup' ? read.writeup : null;
}

/** One example message; null for one of another shape. */
function exampleOf(raw: unknown): KeptExampleV1 | null {
  if (!isRecord(raw) || !isRecord(raw.ref)) return null;
  const channel = raw.channel === 'slack' || raw.channel === 'mail' ? raw.channel : null;
  const account = text(raw.account);
  const place = text(raw.place);
  const at = text(raw.at);
  const did = text(raw.did);
  const sourceId = text(raw.ref.sourceId);
  if (channel === null || account === null || place === null || at === null || did === null || sourceId === null)
    return null;
  return {
    channel,
    account,
    ref: { sourceId, userId: text(raw.ref.userId), files: strings(raw.ref.files) },
    place,
    author: text(raw.author),
    at,
    answered: text(raw.answered),
    did,
  };
}

/** `workflow finding show`'s answer: the finding, or missing; null when it is not one. */
export function readKeptShow(value: unknown): KeptFindingShowV1 | null {
  if (!isRecord(value)) return null;
  if (value.kind === 'missing') return { kind: 'missing' };
  if (value.kind !== 'finding' || !isRecord(value.finding)) return null;
  const raw = value.finding;
  const row = readKeptRow(raw);
  const you = text(raw.you);
  const words = text(raw.words);
  if (row === null || you === null || words === null) return null;
  return {
    kind: 'finding',
    finding: {
      ...row,
      you,
      words,
      steps: strings(raw.steps).filter((step): step is WorkflowDiscoverStep =>
        (WORKFLOW_DISCOVER_STEPS as readonly string[]).includes(step),
      ),
      from: (Array.isArray(raw.from) ? raw.from : []).flatMap((each) =>
        isRecord(each) && typeof each.name === 'string' ? [{ name: each.name, bot: each.bot === true }] : [],
      ),
      provider: ANALYSE_PROVIDERS.find((each) => each === raw.provider) ?? null,
      writeup: writeupOf(raw.writeup),
      examples: (Array.isArray(raw.examples) ? raw.examples : []).flatMap((each) => {
        const example = exampleOf(each);
        return example === null ? [] : [example];
      }),
    },
  };
}

/** `workflow finding writeup`'s answer: the write-up, no account, a failure, or missing; null when it is not one. */
export function readKeptWriteup(value: unknown): WorkflowWriteupResultV1 | { kind: 'missing' } | null {
  if (isRecord(value) && value.kind === 'missing') return { kind: 'missing' };
  return readWorkflowWriteup(value);
}

/** `workflow findings list` for `workspace`: the one call every reader of the list makes, so they meet. */
export function keptListCall(workspace: string): Extract<KeptFindingsCall, { kind: 'workflowFindingsList' }> {
  return { kind: 'workflowFindingsList', workspace };
}

/**
 * `workspace`'s kept findings, made ones too, read through the readings the screens keep: with `join`, a read already
 * out for it is joined (a screen opening); without, it is read anew (after a change). Null when it can't be read.
 */
export async function readKeptList(
  bridge: Bridge,
  workspace: string,
  options: { join: boolean },
): Promise<KeptFindingRowV1[] | null> {
  const read: Loadable<unknown> = await readKept<unknown>(bridge, keptListCall(workspace), options);
  return read.state === 'ready' ? readKeptRows(read.value) : null;
}

/** What the last reading of `workspace`'s kept findings in this run said, read; null when none is kept. */
export function keptListRows(bridge: Bridge, workspace: string): KeptFindingRowV1[] | null {
  const kept = keptReading<unknown>(bridge, keptListCall(workspace));
  return kept === null || kept.result.state !== 'ready' ? null : readKeptRows(kept.result.value);
}
