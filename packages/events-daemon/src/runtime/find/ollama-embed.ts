import type net from 'node:net';
import { CommsError, type SearchModelProfile, searchModelProfile } from '@agentcomms/core';
import { isCloudModelName } from '../../domain/judge-routes.ts';
import { type LocalSetupEndpoint, localSetupEndpoint } from '../../domain/judge-setup.ts';
import { readHttpResponse } from '../../network/http-response.ts';
import {
  addressSetDigest,
  connectPinnedTcp,
  openPinnedConnection,
  preparePinnedConnection,
  requestBytesForPinnedConnection,
  streamPinnedResponseTo,
} from '../../network/pinned-connection.ts';
import { answerJson, exchange, modelState } from '../local-model-status.ts';
import type { Embedder, EmbedderState } from './types.ts';

/*
 * Find's local model (kept findings design 2026-11-23 §7): the model the person set for Search (`search.model`), asked
 * by the event service itself, over its own pinned loopback connection — never core's `OllamaClient`.
 *
 * - **Which model:** one on Search's reviewed list, by its name or another of its names; a cloud name, or one Ollama
 *   lists as run elsewhere (`remote_model`, `remote_host`), is never asked anything. Search being on or off makes no
 *   difference: the model sees only find's words and the documents, on this Mac.
 * - **Where:** the literal loopback address `judge setup` accepts, refused before any connection otherwise, through the
 *   pinned connection with its one approved address. No name is looked up and no redirect followed.
 * - **Whether it is there:** `/api/tags` lists the model, as a local one, as core Search's `check()` reads it, with the
 *   status read's own reading of the list (`modelState`). Ollama's version is not asked: the 0.35.0 minimum is for
 *   decision models.
 * - **Vectors:** `POST /api/embed` with the profile's query or document format, `truncate`, a ten-minute keep-alive and
 *   the profile's size when it asks for one, as core Search embeds; each answer checked to be one vector of that size per
 *   text and scaled to length 1. Bounded in time and bytes; anything else is refused.
 */

/** The model's state: a person is typing, and a healthy server on this Mac answers at once. */
const STATE_DEADLINE_MS = 2_500;
/** One batch of vectors. Find answers by words long before this; the batch still lands for the next find. */
const EMBED_DEADLINE_MS = 60_000;
/** Enough for one vector of 1024 numbers as Ollama writes them, several times over. */
const BYTES_PER_VECTOR = 65_536;

function unavailable(message: string, cause?: unknown): CommsError {
  return new CommsError('PROVIDER_UNAVAILABLE', message, cause === undefined ? {} : { cause });
}

/** One POST of a JSON body to `/api/embed` over the pinned connection, inside the deadline and the byte ceiling. */
async function post(
  endpoint: LocalSetupEndpoint,
  body: Buffer,
  maxBytes: number,
): Promise<{ readonly status: number; readonly body: Buffer } | null> {
  const signal = AbortSignal.timeout(EMBED_DEADLINE_MS);
  const connection = await preparePinnedConnection({
    url: new URL('/api/embed', endpoint.endpoint),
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
      requestBytesForPinnedConnection(connection, 'POST', body, {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      }),
      {
        maxBytes,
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

/** The first `dimensions` of a vector the server sent, scaled to length 1; anything else is refused. */
function unitVector(raw: unknown, dimensions: number): Float32Array {
  if (!Array.isArray(raw) || raw.length < dimensions) {
    throw unavailable(`the local model server sent a vector that is not ${dimensions} long`);
  }
  const vector = new Float32Array(dimensions);
  let sum = 0;
  for (let index = 0; index < dimensions; index += 1) {
    const value: unknown = raw[index];
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw unavailable('the local model server sent a vector that is not numbers');
    }
    vector[index] = value;
    sum += value * value;
  }
  const length = Math.sqrt(sum);
  if (length === 0 || !Number.isFinite(length)) throw unavailable('the local model server sent an empty vector');
  for (let index = 0; index < dimensions; index += 1) vector[index] = (vector[index] ?? 0) / length;
  return vector;
}

function embeddingsOf(answer: unknown): unknown {
  if (typeof answer !== 'object' || answer === null || Array.isArray(answer)) return undefined;
  return Object.hasOwn(answer, 'embeddings') ? (answer as Record<string, unknown>).embeddings : undefined;
}

/** The embedder of one profile, asking the server for it by the name the server lists it under. */
function localEmbedder(endpoint: LocalSetupEndpoint, profile: SearchModelProfile, listed: string): Embedder {
  return {
    model: profile.name,
    async embed(texts, role) {
      if (texts.length === 0) return [];
      const input = texts.map((text) => (role === 'query' ? profile.query(text) : profile.document(undefined, text)));
      const body = Buffer.from(
        JSON.stringify({
          model: listed,
          input,
          truncate: true,
          keep_alive: '10m',
          ...(profile.asksDimensions ? { dimensions: profile.dimensions } : {}),
        }),
        'utf8',
      );
      let read: Awaited<ReturnType<typeof post>>;
      try {
        read = await post(endpoint, body, BYTES_PER_VECTOR * (texts.length + 1));
      } catch (error) {
        throw unavailable('the local model server could not make vectors', error);
      }
      if (read === null || read.status !== 200) {
        throw unavailable(`the local model server answered ${read?.status ?? 'nothing readable'} to /api/embed`);
      }
      const embeddings = embeddingsOf(answerJson(read));
      if (!Array.isArray(embeddings) || embeddings.length !== texts.length) {
        throw unavailable('the local model server did not send one vector for each text');
      }
      return embeddings.map((raw) => unitVector(raw, profile.dimensions));
    },
  };
}

/**
 * Find's model, ready, or words only and why: no model set, or one off the reviewed list (`no-model`); a cloud model or
 * one the server runs elsewhere (`not-local`); anything else (`not-running`). An address off this Mac is refused, as a
 * usage error, before any connection.
 */
export async function localEmbedderState(input: {
  readonly url: string | null;
  readonly model: string | null;
}): Promise<EmbedderState> {
  if (input.url === null || input.model === null) return { kind: 'words', note: 'no-model' };
  if (isCloudModelName(input.model)) return { kind: 'words', note: 'not-local' };
  const profile = searchModelProfile(input.model);
  if (profile === undefined) return { kind: 'words', note: 'no-model' };
  const endpoint = localSetupEndpoint(input.url);
  let tags: unknown;
  try {
    tags = answerJson(await exchange(endpoint, '/api/tags', AbortSignal.timeout(STATE_DEADLINE_MS)));
  } catch {
    return { kind: 'words', note: 'not-running' };
  }
  const states = [profile.name, ...profile.aliases].map((name) => ({ name, state: modelState(tags, name) }));
  if (states.some(({ state }) => state === 'model-remote')) return { kind: 'words', note: 'not-local' };
  const listed = states.find(({ state }) => state === 'ready');
  if (listed === undefined) return { kind: 'words', note: 'not-running' };
  return { kind: 'ready', embedder: localEmbedder(endpoint, profile, listed.name) };
}
