import type net from 'node:net';
import { CommsError } from '@agentcomms/core';
import type { CanonicalFullRuleDocument } from '../domain/activation-documents.ts';
import { flowJudgeDocuments } from '../domain/flow.ts';
import {
  LOCAL_SYSTEM_ONE_PATH,
  type LocalSetupEndpoint,
  localSetupEndpoint,
  localSetupModel,
} from '../domain/judge-setup.ts';
import { type CanonicalJudgeDocument, canonicalJudge } from '../domain/judges.ts';
import { JUDGE_KIND_LOCAL_ENDPOINT } from '../domain/lifecycle.ts';
import { readHttpResponse } from '../network/http-response.ts';
import {
  addressSetDigest,
  connectPinnedTcp,
  getRequestBytesForPinnedConnection,
  openPinnedConnection,
  PinnedResponseError,
  preparePinnedConnection,
  streamPinnedResponseTo,
} from '../network/pinned-connection.ts';

/**
 * Whether a local model server is there (0.37, the owner on 2026-11-06: "this has a dependency on ollama but i see no
 * indication is installed or not"). A read for the person, of Ollama's two read routes and nothing else: `GET
 * /api/version` and `GET /api/tags`, as https://docs.ollama.com/api-reference/get-version and
 * https://docs.ollama.com/api/tags give them, read 2026-11-06 (the record is
 * docs/superpowers/plans/2026-11-06-system-one-judges-provider-record.md).
 *
 * - **Where:** the literal loopback address `judge setup` accepts, through the pinned connection the judge itself uses,
 *   with its one approved address. No name is looked up and no redirect followed.
 * - **What it sends:** two bodyless GETs. No prompt, no question and no message, so it can be called for anything.
 * - **What it believes:** whatever answers is untrusted. Each answer is bounded in size and time, and all that comes out
 *   of it is a closed word and a release's three numbers. No text the server sent reaches a result.
 * - **Who asks:** the person, in the app or at their terminal, a workflow's approval, a judge's add and update, and every
 *   judging call before a case's fields go to a local judge (`local-judge-check.ts`). It is no MCP tool: a tool would let
 *   an agent map this machine's loopback ports, since what answers and what does not shows which ports hold a service. An
 *   approval or an add that an agent prepares only ever refuses a model the server says runs elsewhere, so it shows no
 *   more than that.
 * - **What it says nothing about:** whether the Mac can run the model. Ollama publishes no memory figures.
 */

/** Ollama's first release that runs decision models (https://docs.ollama.com/capabilities/decision, read 2026-11-06). */
export const LOCAL_DECISION_MINIMUM_VERSION = '0.35.0';

/** Both reads together. A person is waiting on this, and a healthy server on this Mac answers at once. */
const LOCAL_STATUS_DEADLINE_MS = 2_500;
/** Enough for a few thousand models in `/api/tags`, and no more than a person's screen should wait to parse. */
const LOCAL_STATUS_MAX_RESPONSE_BYTES = 1_048_576;
/** A release, with an optional suffix. A value outside this is not shown, and the server is `unrecognised`. */
const VERSION = /^([0-9]{1,6})\.([0-9]{1,6})\.([0-9]{1,6})(?:[-+][0-9A-Za-z.-]{1,40})?$/u;

export type LocalModelState =
  /** Nothing answered at the address, in time. */
  | 'nothing-answering'
  /** Something answered, and it does not read as Ollama: it may be another server the app cannot look inside. */
  | 'unrecognised'
  /** Ollama answered, older than the version decision models need, and its models were read: none runs elsewhere. */
  | 'too-old'
  /** Ollama answered, and does not have the model. */
  | 'model-missing'
  /** Ollama lists the model, as one it runs somewhere else: its questions would leave this Mac. */
  | 'model-remote'
  /** Ollama is new enough and has the model on this Mac. */
  | 'ready';

export interface LocalModelStatusV1 {
  readonly state: LocalModelState;
  /** The address as the judge would use it: `http://127.0.0.1:<port>` or `http://[::1]:<port>`. */
  readonly address: string;
  readonly model: string;
  /** Ollama's release, as its three numbers alone: a suffix is the server's own text and never reaches a result. */
  readonly version: string | null;
  readonly minimumVersion: string;
}

/** A release's three numbers, or null when it is not of the closed form. Any suffix is left behind here. */
function release(version: string): readonly [number, number, number] | null {
  const parts = VERSION.exec(version);
  return parts === null ? null : [Number(parts[1]), Number(parts[2]), Number(parts[3])];
}

/** Compared by those numbers alone: `0.35.0-rc1` and `0.35.1+build` are 0.35.0 and 0.35.1. */
function releaseAtLeast(have: readonly number[], want: readonly number[]): boolean {
  for (const [part, wanted] of want.entries()) {
    const difference = (have[part] ?? 0) - wanted;
    if (difference !== 0) return difference > 0;
  }
  return true;
}

/** One bodyless GET over the pinned connection. Anything short of a complete answer inside the deadline throws. */
export async function exchange(
  endpoint: LocalSetupEndpoint,
  path: '/api/version' | '/api/tags',
  signal: AbortSignal,
): Promise<{ readonly status: number; readonly body: Buffer } | null> {
  const url = new URL(path, endpoint.endpoint);
  const connection = await preparePinnedConnection({
    url,
    approvedAddressSet: [endpoint.address],
    approvedAddressSetDigest: addressSetDigest([endpoint.address]),
    signal,
  });
  let socket: net.Socket | undefined;
  try {
    socket = (await openPinnedConnection(connection, {
      tcpConnect: (options) => connectPinnedTcp({ ...options, signal }),
    })) as net.Socket;
    const chunks: Buffer[] = [];
    await streamPinnedResponseTo(
      socket,
      getRequestBytesForPinnedConnection(connection, { Accept: 'application/json' }),
      {
        maxBytes: LOCAL_STATUS_MAX_RESPONSE_BYTES,
        signal,
        onChunk: (chunk) => {
          chunks.push(chunk);
        },
      },
    );
    const read = readHttpResponse(Buffer.concat(chunks), true);
    return read === 'incomplete' ? null : read;
  } finally {
    socket?.destroy();
  }
}

/** The answer's JSON, when it was a 2xx; the bytes are not trusted to be either. */
export function answerJson(read: { readonly status: number; readonly body: Buffer } | null): unknown {
  if (read === null || read.status < 200 || read.status > 299) return null;
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(read.body));
  } catch {
    return null;
  }
}

function field(value: unknown, name: string): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  return Object.hasOwn(value, name) ? (value as Record<string, unknown>)[name] : undefined;
}

/** `nimble` and `nimble:latest` name one model: Ollama adds the tag when a name has none. */
function tagged(name: string): string {
  return name.slice(name.lastIndexOf('/') + 1).includes(':') ? name : `${name}:latest`;
}

function present(value: unknown): boolean {
  return value !== undefined && value !== null && value !== '' && value !== false;
}

/** What `/api/tags` says of one model. An entry naming a remote host runs somewhere else; a cloud name never gets here. */
export function modelState(tags: unknown, model: string): LocalModelState {
  const models = field(tags, 'models');
  if (!Array.isArray(models)) return 'unrecognised';
  const wanted = tagged(model);
  const entries = models.filter((entry) =>
    [field(entry, 'name'), field(entry, 'model')].some((name) => typeof name === 'string' && tagged(name) === wanted),
  );
  if (entries.length === 0) return 'model-missing';
  const remote = entries.some((entry) => present(field(entry, 'remote_model')) || present(field(entry, 'remote_host')));
  return remote ? 'model-remote' : 'ready';
}

/** Reads what the address has to say. A refused word is a usage error, as `judge setup` gives it; nothing ran. */
export async function readLocalModelStatus(input: {
  readonly url: unknown;
  readonly model?: unknown;
}): Promise<LocalModelStatusV1> {
  const endpoint = localSetupEndpoint(input.url);
  const model = localSetupModel(input.model);
  const base = {
    address: endpoint.endpoint.slice(0, -LOCAL_SYSTEM_ONE_PATH.length),
    model,
    minimumVersion: LOCAL_DECISION_MINIMUM_VERSION,
  };
  const signal = AbortSignal.timeout(LOCAL_STATUS_DEADLINE_MS);
  let answer: Awaited<ReturnType<typeof exchange>>;
  try {
    answer = await exchange(endpoint, '/api/version', signal);
  } catch (error) {
    // More than an answer can hold is still something there; a refusal or the deadline is not.
    const tooMuch = error instanceof PinnedResponseError && error.code === 'NETWORK_RESPONSE_TOO_LARGE';
    return { ...base, state: tooMuch ? 'unrecognised' : 'nothing-answering', version: null };
  }
  const said = field(answerJson(answer), 'version');
  const numbers = typeof said === 'string' ? release(said) : null;
  const minimum = release(LOCAL_DECISION_MINIMUM_VERSION);
  if (numbers === null || minimum === null) return { ...base, state: 'unrecognised', version: null };
  const version = numbers.join('.');
  const tooOld = !releaseAtLeast(numbers, minimum);
  // Its models are read however old it is. An old server can pass a model on as well as a new one can, and what leaves this
  // Mac matters more than whether the server is new enough.
  let models: LocalModelState;
  try {
    models = modelState(answerJson(await exchange(endpoint, '/api/tags', signal)), model);
  } catch {
    // It answered a moment ago, so this is not "nothing there": the app cannot say more about the model.
    models = 'unrecognised';
  }
  // Too old only once its models were read: a list that can't be read says nothing of where the model runs, and too-old is
  // read everywhere as asked and here, so setup and both approval views would say nothing leaves this Mac (keys review, 5).
  const modelsRead = models !== 'unrecognised';
  return { ...base, state: tooOld && modelsRead && models !== 'model-remote' ? 'too-old' : models, version };
}

/**
 * The refusal of a model the server runs elsewhere, at `judge setup`, at a judge's add and update, and at a workflow's
 * approval. Its name is the document's.
 */
export function localModelRemote(model: string): CommsError {
  return new CommsError(
    'CONFIG',
    `the server runs ${model} somewhere else, not on this machine, so what a workflow asks it would leave this machine: name a model downloaded here`,
    { details: { reason: 'LOCAL_MODEL_REMOTE' } },
  );
}

/** What the server says of each local judge a workflow asks: the gate's and every flow step's, each address and model once. */
function askLocalJudges(
  rule: Pick<CanonicalFullRuleDocument, 'agentic' | 'flow'>,
  read: typeof readLocalModelStatus,
): Promise<readonly { readonly address: string; readonly model: string; readonly state: LocalModelState }[]> {
  return askJudges([...(rule.agentic === undefined ? [] : [rule.agentic.judge]), ...flowJudgeDocuments(rule)], read);
}

/** What the server says of each of these judges that is a local one, each address and model once. */
async function askJudges(
  judges: readonly CanonicalJudgeDocument[],
  read: typeof readLocalModelStatus,
): Promise<readonly { readonly address: string; readonly model: string; readonly state: LocalModelState }[]> {
  const asks = new Map<string, { readonly address: string; readonly model: string }>();
  for (const judge of judges) {
    if (judge.kind !== JUDGE_KIND_LOCAL_ENDPOINT || !judge.endpoint.endsWith(LOCAL_SYSTEM_ONE_PATH)) continue;
    const address = judge.endpoint.slice(0, -LOCAL_SYSTEM_ONE_PATH.length);
    asks.set(`${address} ${judge.model}`, { address, model: judge.model });
  }
  // At the same time, so the wait is one status read's deadline however many judges there are.
  return Promise.all(
    [...asks.values()].map(async ({ address, model }) => {
      try {
        return { address, model, state: (await read({ url: address, model })).state };
      } catch {
        return { address, model, state: 'unrecognised' as const };
      }
    }),
  );
}

/**
 * At a workflow's approval, beside its other checks (keys review, finding 5). A local judge is described as staying on this
 * Mac, and a plain name can be a model the server runs elsewhere, so the server is asked, and that is refused. A server that
 * cannot be asked doesn't stop the approval: `localJudgesNotChecked` is what the person reads about that.
 */
export async function assertLocalJudgesStayHere(
  rule: Pick<CanonicalFullRuleDocument, 'agentic' | 'flow'>,
  read: typeof readLocalModelStatus = readLocalModelStatus,
): Promise<void> {
  const remote = (await askLocalJudges(rule, read)).find(({ state }) => state === 'model-remote');
  if (remote !== undefined) throw localModelRemote(remote.model);
}

/**
 * At a judge's add and update (keys review, finding 5), as at judge setup and approval: a local judge's model is asked of
 * its server, and one the server runs elsewhere is refused with setup's own words. Adding a judge sends nothing, but a
 * workflow that names it would, so it is stopped here, before it is stored. A server that cannot be asked doesn't stop the
 * add, as it doesn't stop setup or approval; approval asks again. A document that is no judge is left to the version
 * store, which refuses it in its own words.
 */
export async function assertLocalJudgeDocumentStaysHere(
  document: unknown,
  read: typeof readLocalModelStatus = readLocalModelStatus,
): Promise<void> {
  let judge: CanonicalJudgeDocument;
  try {
    judge = canonicalJudge(document);
  } catch {
    return;
  }
  const remote = (await askJudges([judge], read)).find(({ state }) => state === 'model-remote');
  if (remote !== undefined) throw localModelRemote(remote.model);
}

/** The local judges whose server said nothing this can read, so nothing checked where their model runs. */
export async function localJudgesNotChecked(
  rule: Pick<CanonicalFullRuleDocument, 'agentic' | 'flow'>,
  read: typeof readLocalModelStatus = readLocalModelStatus,
): Promise<readonly { readonly address: string; readonly model: string }[]> {
  return (await askLocalJudges(rule, read)).flatMap(({ address, model, state }) =>
    state === 'nothing-answering' || state === 'unrecognised' ? [{ address, model }] : [],
  );
}
