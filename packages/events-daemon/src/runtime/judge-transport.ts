import type net from 'node:net';
import type tls from 'node:tls';
import {
  isCloudModelName,
  type JudgeRoute,
  type JudgeRouteProvider,
  type JudgeSubscriptionProvider,
  judgeRouteFor,
  judgeRouteHold,
} from '../domain/judge-routes.ts';
import {
  type HostedJudgeKind,
  isHostedJudgeKind,
  type JUDGE_KIND_LOCAL_ENDPOINT,
  JUDGE_KIND_TYPESAFE,
} from '../domain/lifecycle.ts';
import { readHttpResponse } from '../network/http-response.ts';
import { validateLocalEndpoint } from '../network/local-endpoint.ts';
import {
  addressSetDigest,
  connectPinnedTcp,
  connectPinnedTls,
  type PinnedConnection,
  type PinnedTcpOptions,
  type PinnedTlsOptions,
  preparePinnedConnection,
  requestBytesForPinnedConnection,
} from '../network/pinned-connection.ts';
import type { AddressResolver } from '../network/resolver.ts';
import {
  buildJudgeWireRequest,
  JUDGE_MAX_REQUEST_BYTES,
  JUDGE_MAX_RESPONSE_BYTES,
  type JudgeTransportRefusalCode,
  type JudgeTransportResult,
  type JudgeWireAdapter,
  parseJudgeResponse,
} from './judge-adapters.ts';

export type { JudgeTransportResult } from './judge-adapters.ts';
export { buildJudgeWireRequest, parseJudgeResponse } from './judge-adapters.ts';

const HOSTED_SYSTEM_ONE: JudgeWireAdapter = JUDGE_KIND_TYPESAFE;
const OLLAMA_SYSTEM_ONE_PATH = '/v1/systemone';
const JUDGE_ATTEMPT_DEADLINE_MS = 20_000;

export type JudgeTransportPhase = 'dns' | 'tcp' | 'tls' | 'write';

type LocalJudgeBase = {
  readonly judgeId: string;
  readonly version: number;
  readonly kind: typeof JUDGE_KIND_LOCAL_ENDPOINT;
  readonly provider: string;
  readonly model: string;
  readonly endpoint: string;
  readonly approvedAddressSet: readonly string[];
  readonly promptTemplate: string;
};

/**
 * A hosted judge: its provider, model and endpoint are one row of the routes table, or nothing is sent. A judge on the
 * person's own subscription names no row, so this transport refuses it: only its own runner runs it.
 */
interface HostedTransportJudge {
  readonly judgeId: string;
  readonly version: number;
  readonly kind: HostedJudgeKind;
  readonly provider: JudgeRouteProvider | JudgeSubscriptionProvider;
  readonly model: string;
  readonly endpoint: string;
  readonly promptTemplate: string;
  readonly protocol: 'noul';
}

export type TransportJudge =
  | HostedTransportJudge
  | (LocalJudgeBase & { readonly protocol: 'noul' })
  | (LocalJudgeBase & { readonly protocol: 'json-score'; readonly scorePointer: string });

/** The material and immutable generation identity read together from the hosted judge's current secret slot. */
export interface HostedJudgeCredential {
  readonly generation: number;
  readonly material: string;
}

export interface JudgeTransportCall {
  readonly judge: TransportJudge;
  readonly state: string;
  readonly questionName: string;
  readonly instructions: string;
  readonly maxInputTokens: number;
  readonly maxOutputTokens: number;
  /** B3 supplies this at the hosted boundary only; it is never persisted or returned. */
  readonly hostedApiKey?: HostedJudgeCredential | undefined;
}

export interface JudgeTransportHooks {
  readonly beforeGate?: ((phase: JudgeTransportPhase) => Promise<void>) | undefined;
  /**
   * Synchronous and physically adjacent to the DNS/TCP/TLS/write action. The transport-supplied assertion belongs
   * inside the gate immediately before its durable I/O transition. It returns nothing: a gate that returns a value,
   * a promise above all, has not finished deciding and refuses the phase.
   */
  readonly finalGate: (phase: JudgeTransportPhase, assertBeforeTransition?: () => void) => undefined;
  /** A coordinator may serialize once for admission and pass those exact bytes to the sealed writer. */
  readonly preparedRequest?: PreparedJudgeTransportRequest | undefined;
}

export interface JudgeTransportClock {
  now(): number;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface JudgeTransportOptions {
  readonly resolver?: AddressResolver | undefined;
  readonly tcpConnect?: ((options: PinnedTcpOptions) => Promise<net.Socket>) | undefined;
  readonly tlsConnect?: ((options: PinnedTlsOptions) => Promise<tls.TLSSocket>) | undefined;
  readonly clock?: JudgeTransportClock | undefined;
}

export interface PreparedJudgeTransportRequest {
  readonly adapter: JudgeWireAdapter;
  /** A hosted request's row of the routes table, whose terms its answer is read by. */
  readonly route: JudgeRoute | null;
  readonly endpoint: URL;
  /** Non-null for every hosted request, so each adjacent transport gate can revalidate the exact secret generation. */
  readonly hostedKeyGeneration: number | null;
  /** The exact protocol body lets the coordinator prove that it reserved the stricter full request. */
  readonly body: Buffer;
  readonly request: Buffer;
}

class DeadlineExceeded extends Error {}
class ResponseTooLarge extends Error {}
class FenceRefused extends Error {}

const systemClock: JudgeTransportClock = {
  now: () => Date.now(),
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

function assertBeforeDeadline(deadline: number, clock: JudgeTransportClock): void {
  if (clock.now() >= deadline) throw new DeadlineExceeded();
}

/** Every sealed refusal carries its conservative I/O boundary explicitly. */
function refused(code: JudgeTransportRefusalCode, preIo: boolean): JudgeTransportResult {
  return { kind: 'refused', code, preIo };
}

function positiveInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0;
}

/** One closed byte ceiling guards both freshly prepared and coordinator-supplied request bytes. */
function requestWithinLimit(request: Uint8Array): boolean {
  return request.byteLength <= JUDGE_MAX_REQUEST_BYTES;
}

function isHosted(judge: TransportJudge): judge is HostedTransportJudge {
  return isHostedJudgeKind(judge.kind);
}

/** The routes table's row for a hosted judge, or null: the only way a hosted request is ever written. */
function hostedRoute(judge: TransportJudge): JudgeRoute | null {
  if (!isHosted(judge) || judge.protocol !== 'noul') return null;
  const route = judgeRouteFor(judge.provider, judge.model, judge.endpoint);
  return route === undefined || route.kind !== judge.kind ? null : route;
}

function adapterFor(call: JudgeTransportCall): JudgeWireAdapter | null {
  if (isHosted(call.judge)) {
    const route = hostedRoute(call.judge);
    if (route === null) return null;
    return route.wire === 'decisions' ? 'decisions' : HOSTED_SYSTEM_ONE;
  }
  // J3: any System One server on the approved loopback address, whatever the judge calls it. Never a cloud model: its
  // request would leave this machine through that server, while every screen says nothing does.
  if (call.judge.protocol !== 'noul' || isCloudModelName(call.judge.model)) return null;
  let endpoint: ReturnType<typeof validateLocalEndpoint>;
  try {
    endpoint = validateLocalEndpoint(call.judge.endpoint, call.judge.approvedAddressSet);
  } catch {
    return null;
  }
  return endpoint.url.pathname === OLLAMA_SYSTEM_ONE_PATH && endpoint.url.search === '' ? 'ollama' : null;
}

/** The body of one complete 2xx answer, read strictly; anything else is a failed call, and never a judge's answer. */
function responseBody(bytes: Buffer): Buffer | null {
  const read = readHttpResponse(bytes, true);
  if (read === null || read === 'incomplete') return null;
  return read.status < 200 || read.status > 299 ? null : read.body;
}

/** Builds the exact B2 request bytes before DNS so the byte and token ceilings cannot open a socket. */
function requestBytesForEndpoint(url: URL, body: Uint8Array, headers: Readonly<Record<string, string>>): Buffer {
  const hostname =
    url.hostname.startsWith('[') && url.hostname.endsWith(']') ? url.hostname.slice(1, -1) : url.hostname;
  const useTls = url.protocol === 'https:';
  const port = url.port === '' ? (useTls ? 443 : 80) : Number(url.port);
  const defaultPort = useTls ? 443 : 80;
  const host = hostname.includes(':') ? `[${hostname}]` : hostname;
  const connection: PinnedConnection = {
    url,
    hostname,
    address: hostname,
    port,
    useTls,
    hostHeader: port === defaultPort ? host : `${host}:${port}`,
    tls: { rejectUnauthorized: true, certificateHost: hostname },
  };
  return requestBytesForPinnedConnection(connection, 'POST', body, headers);
}

/**
 * Produces exactly the bytes that the transport limits and writes.  The coordinator calls this before reserving so
 * admission cannot underestimate the request line or its closed header set; execute consumes the same prepared value.
 */
export function prepareJudgeTransportRequest(
  call: JudgeTransportCall,
): PreparedJudgeTransportRequest | JudgeTransportResult {
  const adapter = adapterFor(call);
  if (adapter === null) return refused('ADAPTER_REFERENCE_BLOCKED', true);
  const route = hostedRoute(call.judge);
  if (!positiveInteger(call.maxInputTokens) || !positiveInteger(call.maxOutputTokens))
    return refused('MALFORMED_RESPONSE', true);
  let wire: ReturnType<typeof buildJudgeWireRequest>;
  try {
    if (
      isHosted(call.judge) &&
      (call.hostedApiKey === undefined ||
        !positiveInteger(call.hostedApiKey.generation) ||
        call.hostedApiKey.material.length === 0)
    )
      return refused('ADAPTER_REFERENCE_BLOCKED', true);
    wire = buildJudgeWireRequest({
      adapter,
      model: call.judge.model,
      state: call.state,
      questionName: call.questionName,
      instructions: call.instructions,
      ...(route === null ? {} : { hold: judgeRouteHold(route) }),
      ...(call.hostedApiKey === undefined ? {} : { hostedApiKey: call.hostedApiKey.material }),
    });
  } catch {
    return refused('ADAPTER_REFERENCE_BLOCKED', true);
  }
  let endpoint: URL;
  try {
    endpoint = isHosted(call.judge)
      ? new URL(call.judge.endpoint)
      : validateLocalEndpoint(call.judge.endpoint, call.judge.approvedAddressSet).url;
  } catch {
    return refused('ADAPTER_REFERENCE_BLOCKED', true);
  }
  const request = requestBytesForEndpoint(endpoint, wire.body, wire.headers);
  if (!requestWithinLimit(request)) return refused('REQUEST_TOO_LARGE', true);
  return {
    adapter,
    route,
    endpoint,
    hostedKeyGeneration: call.hostedApiKey?.generation ?? null,
    body: wire.body,
    request,
  };
}

function boundedResponse(socket: net.Socket | tls.TLSSocket): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      const body = responseBody(Buffer.concat(chunks));
      if (body === null) reject(new Error('the judge peer did not return one 2xx HTTP response'));
      else resolve(body);
    };
    socket.once('error', (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
    socket.on('data', (chunk: Buffer) => {
      if (settled) return;
      total += chunk.byteLength;
      if (total > JUDGE_MAX_RESPONSE_BYTES) {
        settled = true;
        socket.destroy();
        reject(new ResponseTooLarge());
        return;
      }
      chunks.push(Buffer.from(chunk));
    });
    socket.once('end', finish);
  });
}

async function beforeDeadline<T>(
  work: Promise<T>,
  deadline: number,
  clock: JudgeTransportClock,
  disposeLate?: (value: T) => void,
): Promise<T> {
  try {
    assertBeforeDeadline(deadline, clock);
  } catch (error) {
    work.then(
      (late) => disposeLate?.(late),
      () => undefined,
    );
    throw error;
  }
  const remaining = deadline - clock.now();
  let timedOut = false;
  let handle: unknown;
  try {
    const result = await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        handle = clock.setTimeout(() => {
          timedOut = true;
          reject(new DeadlineExceeded());
        }, remaining);
      }),
    ]);
    try {
      assertBeforeDeadline(deadline, clock);
    } catch (error) {
      try {
        disposeLate?.(result);
      } catch {
        // Cleanup failure cannot turn an elapsed attempt into a usable socket or hide the deadline refusal.
      }
      throw error;
    }
    return result;
  } finally {
    if (handle !== undefined) clock.clearTimeout(handle);
    if (timedOut)
      work.then(
        (late) => disposeLate?.(late),
        () => undefined,
      );
  }
}

/**
 * Data-only transport foundation. It has no owner, operation or registration path; Task 7 supplies authority and
 * settlement. The only network route is B2's resolver → pinned TCP → pinned TLS → synchronous raw write sequence.
 */
export class JudgeTransport {
  readonly #resolver: AddressResolver | undefined;
  readonly #tcpConnect: (options: PinnedTcpOptions) => Promise<net.Socket>;
  readonly #tlsConnect: (options: PinnedTlsOptions) => Promise<tls.TLSSocket>;
  readonly #clock: JudgeTransportClock;

  constructor(options: JudgeTransportOptions = {}) {
    this.#resolver = options.resolver;
    this.#tcpConnect = options.tcpConnect ?? connectPinnedTcp;
    this.#tlsConnect = options.tlsConnect ?? connectPinnedTls;
    this.#clock = options.clock ?? systemClock;
  }

  async execute(call: JudgeTransportCall, hooks: JudgeTransportHooks): Promise<JudgeTransportResult> {
    if (hooks === undefined || typeof hooks.finalGate !== 'function') return refused('NETWORK_FENCE_REFUSED', true);
    const prepared = hooks.preparedRequest ?? prepareJudgeTransportRequest(call);
    if ('kind' in prepared) return prepared;
    if (!positiveInteger(call.maxInputTokens) || !positiveInteger(call.maxOutputTokens))
      return refused('MALFORMED_RESPONSE', true);
    if (prepared.request.byteLength > call.maxInputTokens) return refused('INPUT_TOKEN_LIMIT_EXCEEDED', true);
    if (!requestWithinLimit(prepared.request)) return refused('REQUEST_TOO_LARGE', true);
    const { adapter, route, endpoint, request } = prepared;

    const deadline = this.#clock.now() + JUDGE_ATTEMPT_DEADLINE_MS;
    let socket: net.Socket | tls.TLSSocket | undefined;
    let enteredIo = false;
    try {
      await this.#beforeGate(hooks, 'dns');
      this.#finalGate(hooks, 'dns', deadline);
      // A literal local endpoint reaches this preparation without DNS. Hosted judges use a hostname, so resolving it
      // is the first physical action and any later refusal is conservatively post-I/O.
      enteredIo = isHosted(call.judge);
      // The gate's commit can carry it past the deadline: the clock is read once more, with nothing between this and
      // the action. A refusal here is post-I/O when the gate committed the attempt in flight, and settles as one.
      assertBeforeDeadline(deadline, this.#clock);
      const connection = await beforeDeadline(
        preparePinnedConnection(
          isHosted(call.judge)
            ? {
                url: endpoint,
                addressMode: 'global-only',
                ...(this.#resolver === undefined ? {} : { resolver: this.#resolver }),
              }
            : {
                url: endpoint,
                approvedAddressSet: call.judge.approvedAddressSet,
                approvedAddressSetDigest: addressSetDigest(call.judge.approvedAddressSet),
                ...(this.#resolver === undefined ? {} : { resolver: this.#resolver }),
              },
        ),
        deadline,
        this.#clock,
      );
      assertBeforeDeadline(deadline, this.#clock);

      await this.#beforeGate(hooks, 'tcp');
      this.#finalGate(hooks, 'tcp', deadline);
      enteredIo = true;
      assertBeforeDeadline(deadline, this.#clock);
      const tcp = await beforeDeadline(
        this.#tcpConnect({ host: connection.address, port: connection.port }),
        deadline,
        this.#clock,
        (late) => late.destroy(),
      );
      assertBeforeDeadline(deadline, this.#clock);
      socket = tcp;
      if (connection.useTls) {
        await this.#beforeGate(hooks, 'tls');
        this.#finalGate(hooks, 'tls', deadline);
        assertBeforeDeadline(deadline, this.#clock);
        socket = await beforeDeadline(
          this.#tlsConnect({ socket: tcp, ...connection.tls }),
          deadline,
          this.#clock,
          (late) => late.destroy(),
        );
        assertBeforeDeadline(deadline, this.#clock);
      }

      await this.#beforeGate(hooks, 'write');
      this.#finalGate(hooks, 'write', deadline);
      assertBeforeDeadline(deadline, this.#clock);
      socket.write(request);
      const response = boundedResponse(socket);
      const body = await beforeDeadline(response, deadline, this.#clock);
      return parseJudgeResponse({
        adapter,
        ...(route === null ? {} : { route, model: call.judge.model }),
        protocol:
          call.judge.protocol === 'json-score'
            ? { protocol: 'json-score', scorePointer: call.judge.scorePointer }
            : { protocol: 'noul' },
        questionName: call.questionName,
        response: body,
        maxOutputTokens: call.maxOutputTokens,
      });
    } catch (error) {
      if (error instanceof DeadlineExceeded) return refused('NETWORK_DEADLINE_EXCEEDED', !enteredIo);
      if (error instanceof ResponseTooLarge) return refused('RESPONSE_TOO_LARGE', !enteredIo);
      if (error instanceof FenceRefused) return refused('NETWORK_FENCE_REFUSED', !enteredIo);
      return refused('NETWORK_FAILURE', !enteredIo);
    } finally {
      socket?.destroy();
    }
  }

  async #beforeGate(hooks: JudgeTransportHooks, phase: JudgeTransportPhase): Promise<void> {
    try {
      if (hooks.beforeGate !== undefined) await hooks.beforeGate(phase);
    } catch {
      throw new FenceRefused();
    }
  }

  /**
   * The deadline is checked after the awaited preparation and again inside the durable production gate immediately
   * before its state transition. No await may be inserted between this gate and the physical B2 network action.
   */
  #finalGate(hooks: JudgeTransportHooks, phase: JudgeTransportPhase, deadline: number): void {
    assertBeforeDeadline(deadline, this.#clock);
    let decision: unknown;
    try {
      decision = hooks.finalGate(phase, () => assertBeforeDeadline(deadline, this.#clock));
    } catch (error) {
      if (error instanceof DeadlineExceeded) throw error;
      throw new FenceRefused();
    }
    if (decision !== undefined) {
      if (typeof (decision as { then?: unknown } | null)?.then === 'function')
        Promise.resolve(decision).catch(() => undefined);
      throw new FenceRefused();
    }
  }
}
