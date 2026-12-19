import type net from 'node:net';
import type tls from 'node:tls';
import {
  ANALYSE_CALL_DEADLINE_MS,
  ANALYSE_MAX_REQUEST_BYTES,
  ANALYSE_MAX_RESPONSE_BYTES,
  type AnalyseCallRefusal,
  type AnalyseRoute,
  type AnalyseWireRequest,
  readAnalyseResponse,
  refusalForStatus,
} from '../domain/analyse-model.ts';
import { AddressPolicyError } from '../network/address-policy.ts';
import { readHttpResponse } from '../network/http-response.ts';
import {
  connectPinnedTcp,
  connectPinnedTls,
  type PinnedConnection,
  type PinnedTcpOptions,
  type PinnedTlsOptions,
  preparePinnedConnection,
  requestBytesForPinnedConnection,
} from '../network/pinned-connection.ts';
import type { AddressResolver } from '../network/resolver.ts';

/**
 * Analyse's one network path to its model (0.33.0 design §3.3), on the judges' pattern: the request's exact bytes are
 * built and bounded before any DNS lookup; the provider's fixed hostname resolves through the pinned, global-only path
 * that admits Analyse's two endpoints and nothing else; TCP and TLS go to the vetted address with the certificate
 * checked for that hostname; the response is read under a byte ceiling and one deadline for the whole call; nothing
 * follows a redirect, and there is no other socket, agent or proxy. A refusal is a closed word, never provider text.
 */

export type AnalyseCallResult =
  | { readonly kind: 'answer'; readonly text: string }
  | { readonly kind: 'refused'; readonly code: AnalyseCallRefusal };

export interface AnalyseTransportClock {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface AnalyseTransportOptions {
  readonly resolver?: AddressResolver | undefined;
  readonly tcpConnect?: ((options: PinnedTcpOptions) => Promise<net.Socket>) | undefined;
  readonly tlsConnect?: ((options: PinnedTlsOptions) => Promise<tls.TLSSocket>) | undefined;
  readonly clock?: AnalyseTransportClock | undefined;
  readonly deadlineMs?: number | undefined;
  /**
   * Whose call this is, for the pinned path: Analyse's (the default), or a rule's `generate` context part
   * (`session-context`, 0.33.0 §3.6). Each admits the same two model endpoints, and only them.
   */
  readonly hostedPurpose?: 'analyse' | 'session-context' | undefined;
}

class DeadlineExceeded extends Error {}
class ResponseTooLarge extends Error {}

const systemClock: AnalyseTransportClock = {
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

/** The request's exact bytes, from the fixed endpoint alone, so they are bounded before anything is resolved. */
export function analyseRequestBytes(route: AnalyseRoute, request: AnalyseWireRequest): Buffer {
  const url = new URL(route.endpoint);
  const connection: PinnedConnection = {
    url,
    hostname: url.hostname,
    address: url.hostname,
    port: 443,
    useTls: true,
    hostHeader: url.hostname,
    tls: { rejectUnauthorized: true, servername: url.hostname, certificateHost: url.hostname },
  };
  return requestBytesForPinnedConnection(connection, 'POST', request.body, request.headers);
}

/** Reads one response under the byte ceiling, until it is complete or the peer closes; the socket is the caller's. */
function readBounded(
  socket: net.Socket | tls.TLSSocket,
  signal: AbortSignal,
): Promise<{ readonly status: number; readonly body: Buffer } | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const settle = (work: () => void) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      work();
    };
    const onAbort = () => settle(() => reject(new DeadlineExceeded()));
    const check = (closed: boolean) => {
      const read = readHttpResponse(Buffer.concat(chunks), closed);
      if (read === 'incomplete') return;
      settle(() => resolve(read));
    };
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
    socket.on('data', (chunk: Buffer) => {
      if (settled) return;
      total += chunk.byteLength;
      if (total > ANALYSE_MAX_RESPONSE_BYTES) {
        settle(() => reject(new ResponseTooLarge()));
        return;
      }
      chunks.push(Buffer.from(chunk));
      check(false);
    });
    socket.once('end', () => check(true));
    socket.once('close', () => check(true));
    socket.once('error', (error: Error) => settle(() => reject(error)));
  });
}

function refused(code: AnalyseCallRefusal): AnalyseCallResult {
  return { kind: 'refused', code };
}

export class AnalyseTransport {
  readonly #resolver: AddressResolver | undefined;
  readonly #tcpConnect: (options: PinnedTcpOptions) => Promise<net.Socket>;
  readonly #tlsConnect: (options: PinnedTlsOptions) => Promise<tls.TLSSocket>;
  readonly #clock: AnalyseTransportClock;
  readonly #deadlineMs: number;
  readonly #hostedPurpose: 'analyse' | 'session-context';

  constructor(options: AnalyseTransportOptions = {}) {
    this.#resolver = options.resolver;
    this.#tcpConnect = options.tcpConnect ?? connectPinnedTcp;
    this.#tlsConnect = options.tlsConnect ?? connectPinnedTls;
    this.#clock = options.clock ?? systemClock;
    this.#deadlineMs = options.deadlineMs ?? ANALYSE_CALL_DEADLINE_MS;
    this.#hostedPurpose = options.hostedPurpose ?? 'analyse';
  }

  /** One call: the prepared request to the route's fixed endpoint, and the model's text or a closed refusal. */
  async call(route: AnalyseRoute, request: AnalyseWireRequest, signal?: AbortSignal): Promise<AnalyseCallResult> {
    const bytes = analyseRequestBytes(route, request);
    if (bytes.byteLength > ANALYSE_MAX_REQUEST_BYTES) return refused('REQUEST_TOO_LARGE');
    const deadline = new AbortController();
    const timer = this.#clock.setTimeout(() => deadline.abort(new DeadlineExceeded()), this.#deadlineMs);
    // The person who asked going away (the control request's own signal) ends the call as its deadline does.
    const onGone = () => deadline.abort(new DeadlineExceeded());
    if (signal?.aborted === true) onGone();
    else signal?.addEventListener('abort', onGone, { once: true });
    let socket: net.Socket | tls.TLSSocket | undefined;
    try {
      const connection = await preparePinnedConnection({
        url: route.endpoint,
        addressMode: 'global-only',
        hostedPurpose: this.#hostedPurpose,
        signal: deadline.signal,
        ...(this.#resolver === undefined ? {} : { resolver: this.#resolver }),
      });
      if (deadline.signal.aborted) throw new DeadlineExceeded();
      const tcp = await this.#tcpConnect({ host: connection.address, port: connection.port, signal: deadline.signal });
      socket = tcp;
      if (deadline.signal.aborted) throw new DeadlineExceeded();
      socket = await this.#tlsConnect({ socket: tcp, ...connection.tls, signal: deadline.signal });
      if (deadline.signal.aborted) throw new DeadlineExceeded();
      const response = readBounded(socket, deadline.signal);
      socket.write(bytes);
      const read = await response;
      if (read === null) return refused('RESPONSE_MALFORMED');
      if (read.status < 200 || read.status > 299) return refused(refusalForStatus(read.status));
      const answer = readAnalyseResponse(route.provider, read.body);
      return 'refused' in answer ? refused(answer.refused) : { kind: 'answer', text: answer.text };
    } catch (error) {
      if (error instanceof DeadlineExceeded || deadline.signal.aborted) return refused('NETWORK_DEADLINE_EXCEEDED');
      if (error instanceof ResponseTooLarge) return refused('RESPONSE_TOO_LARGE');
      if (error instanceof AddressPolicyError) return refused('NETWORK_FENCE_REFUSED');
      return refused('NETWORK_FAILURE');
    } finally {
      this.#clock.clearTimeout(timer);
      signal?.removeEventListener('abort', onGone);
      socket?.destroy();
    }
  }
}
