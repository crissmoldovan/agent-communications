import { canonicalJson } from '@agentcomms/core';
import { getPointer, type JsonValue, parsePointer } from '@agentcomms/events';
import type { JudgeRoute } from '../domain/judge-routes.ts';
import { JUDGE_KIND_TYPESAFE } from '../domain/lifecycle.ts';

export const JUDGE_MAX_REQUEST_BYTES = 65_536;
export const JUDGE_MAX_RESPONSE_BYTES = 65_536;

/** A hosted route's request on System One, a local server's, or a hosted route's on Decisions (J4). */
export type JudgeWireAdapter = typeof JUDGE_KIND_TYPESAFE | 'ollama' | 'decisions';
export type JudgeResponseAdapter = JudgeWireAdapter | 'generic-json-score';

export interface JudgeAdapterReference {
  readonly url: string;
  readonly readAt: '2026-10-10';
}

export interface JudgeAdapterReferences {
  readonly typesafe: Readonly<{
    readonly quickstart: JudgeAdapterReference;
    readonly models: JudgeAdapterReference;
  }>;
  readonly ollama: JudgeAdapterReference;
}

/** Every network-capable adapter has one dated published reference from the Phase E provider record. */
export const JUDGE_ADAPTER_REFERENCES: JudgeAdapterReferences = {
  typesafe: {
    quickstart: {
      url: 'https://docs.typesafe.ai/introduction/quickstart',
      readAt: '2026-10-10',
    },
    models: {
      url: 'https://docs.typesafe.ai/models',
      readAt: '2026-10-10',
    },
  },
  ollama: {
    url: 'https://docs.ollama.com/capabilities/decision',
    readAt: '2026-10-10',
  },
};

export type JudgeTransportRefusalCode =
  | 'ADAPTER_REFERENCE_BLOCKED'
  | 'INPUT_TOKEN_LIMIT_EXCEEDED'
  | 'REQUEST_TOO_LARGE'
  | 'RESPONSE_TOO_LARGE'
  | 'OUTPUT_TOKEN_LIMIT_EXCEEDED'
  | 'MALFORMED_RESPONSE'
  | 'NETWORK_FENCE_REFUSED'
  | 'NETWORK_FAILURE'
  | 'NETWORK_DEADLINE_EXCEEDED';

export interface JudgeUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export type JudgeTransportResult =
  | {
      readonly kind: 'answer';
      readonly value: number;
      readonly valueLabel: 'probability' | 'uncalibrated-score';
      readonly usage: JudgeUsage;
    }
  | {
      readonly kind: 'refused';
      readonly code: JudgeTransportRefusalCode;
      /**
       * Closed settlement signal for the coordinator. `true` proves that this attempt made no DNS lookup, TCP
       * connection, TLS handshake, or request-byte write; `false` means a physical network action may have occurred
       * and its reservation must be charged conservatively.
       */
      readonly preIo: boolean;
    };

export interface JudgeWireRequestInput {
  readonly adapter: JudgeWireAdapter;
  /** The field that holds a gateway route to one company, sent as it stands (`judgeRouteHold`). */
  readonly hold?: Readonly<Record<string, unknown>> | undefined;
  readonly model: string;
  readonly state: string;
  readonly questionName: string;
  readonly instructions: string;
  readonly hostedApiKey?: string | undefined;
}

export interface JudgeWireRequest {
  readonly body: Buffer;
  readonly headers: Readonly<Record<string, string>>;
}

export interface JudgeResponseInput {
  readonly adapter: JudgeResponseAdapter;
  /** A hosted route's own terms for its answer; a local server has none. */
  readonly route?: JudgeRoute | undefined;
  /** The model asked for, which a route that echoes it must name. */
  readonly model?: string | undefined;
  readonly protocol: { readonly protocol: 'noul' } | { readonly protocol: 'json-score'; readonly scorePointer: string };
  readonly questionName: string;
  readonly response: Uint8Array;
  readonly maxOutputTokens: number;
}

function text(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function nonNegativeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function exactObject(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const found = Object.keys(value).sort();
  const expected = [...keys].sort();
  return found.length === expected.length && found.every((key, index) => key === expected[index]);
}

function refusal(code: JudgeTransportRefusalCode): JudgeTransportResult {
  // Response parsing is reached only after the sealed transport has written its request. Keeping standalone parser
  // refusals conservative also makes the shared result contract total.
  return { kind: 'refused', code, preIo: false };
}

/** The wire's own fields, and any others this route's record lists; what is missing or anything else is malformed. */
function fieldsOf(
  value: unknown,
  wire: readonly string[],
  extras: readonly string[],
): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  return wire.every((key) => keys.includes(key)) && keys.every((key) => wire.includes(key) || extras.includes(key));
}

function usageOf(value: unknown, input: JudgeResponseInput): JudgeUsage | JudgeTransportResult {
  if (!fieldsOf(value, ['input_tokens', 'output_tokens'], input.route?.usageExtras ?? []))
    return refusal('MALFORMED_RESPONSE');
  if (!nonNegativeInteger(value.input_tokens) || !nonNegativeInteger(value.output_tokens))
    return refusal('MALFORMED_RESPONSE');
  if (value.output_tokens > input.maxOutputTokens) return refusal('OUTPUT_TOKEN_LIMIT_EXCEEDED');
  return { inputTokens: value.input_tokens, outputTokens: value.output_tokens };
}

function nested(value: unknown, name: string): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  return Object.hasOwn(value, name) ? (value as Record<string, unknown>)[name] : undefined;
}

/** A gateway that says another company answered, or another model, has not answered what was approved. */
function answeredAsApproved(parsed: Record<string, unknown>, input: JudgeResponseInput): boolean {
  const route = input.route;
  if (route === undefined) return true;
  if (route.modelEchoed && parsed.model !== input.model) return false;
  if (route.answeredBy === null) return true;
  const said =
    route.answeredBy.where === 'routing'
      ? nested(nested(nested(parsed.provider_metadata, 'gateway'), 'routing'), 'finalProvider')
      : parsed.provider;
  if (said === undefined && route.answeredBy.where === 'provider') return true;
  return typeof said === 'string' && said.toLowerCase() === route.answeredBy.company.toLowerCase();
}

function noulResponse(input: JudgeResponseInput, parsed: unknown): JudgeTransportResult {
  if (!fieldsOf(parsed, ['answers', 'model', 'usage'], input.route?.answerExtras ?? []) || !text(parsed.model))
    return refusal('MALFORMED_RESPONSE');
  if (!answeredAsApproved(parsed, input)) return refusal('MALFORMED_RESPONSE');
  if (!exactObject(parsed.answers, [input.questionName])) return refusal('MALFORMED_RESPONSE');
  const answer = parsed.answers[input.questionName];
  if (!exactObject(answer, ['type', 'noul']) || answer.type !== 'noul') return refusal('MALFORMED_RESPONSE');
  if (typeof answer.noul !== 'number' || !Number.isFinite(answer.noul) || answer.noul < 0 || answer.noul > 1)
    return refusal('MALFORMED_RESPONSE');
  const usage = usageOf(parsed.usage, input);
  if ('kind' in usage) return usage;
  return { kind: 'answer', value: answer.noul, valueLabel: 'probability', usage };
}

/**
 * J4's Decisions answer: one predicate for the one question asked. A `refusal` is the model declining, which is no
 * answer at all: malformed, so no-match, the judge degraded and the reason recorded, never a probability of nought.
 */
function decisionsResponse(input: JudgeResponseInput, parsed: unknown): JudgeTransportResult {
  if (!fieldsOf(parsed, ['answers', 'model', 'usage'], input.route?.answerExtras ?? []) || !text(parsed.model))
    return refusal('MALFORMED_RESPONSE');
  if (!answeredAsApproved(parsed, input)) return refusal('MALFORMED_RESPONSE');
  if (!Array.isArray(parsed.answers) || parsed.answers.length !== 1) return refusal('MALFORMED_RESPONSE');
  const answer: unknown = parsed.answers[0];
  if (!exactObject(answer, ['type', 'name', 'probability'])) return refusal('MALFORMED_RESPONSE');
  if (answer.type !== 'predicate' || answer.name !== input.questionName) return refusal('MALFORMED_RESPONSE');
  const { probability } = answer;
  if (typeof probability !== 'number' || !Number.isFinite(probability) || probability < 0 || probability > 1)
    return refusal('MALFORMED_RESPONSE');
  const usage = usageOf(parsed.usage, input);
  if ('kind' in usage) return usage;
  return { kind: 'answer', value: probability, valueLabel: 'probability', usage };
}

function jsonScoreResponse(input: JudgeResponseInput, parsed: unknown): JudgeTransportResult {
  if (input.protocol.protocol !== 'json-score') return refusal('MALFORMED_RESPONSE');
  const pointer = parsePointer(input.protocol.scorePointer);
  if (!pointer.ok || pointer.value.length === 0 || pointer.value.includes('*')) return refusal('MALFORMED_RESPONSE');
  let score: ReturnType<typeof getPointer>;
  try {
    score = getPointer(parsed as JsonValue, input.protocol.scorePointer);
  } catch {
    return refusal('MALFORMED_RESPONSE');
  }
  if (
    !score.found ||
    typeof score.value !== 'number' ||
    !Number.isFinite(score.value) ||
    score.value < 0 ||
    score.value > 1
  )
    return refusal('MALFORMED_RESPONSE');
  const outputTokens = input.response.byteLength;
  if (outputTokens > input.maxOutputTokens) return refusal('OUTPUT_TOKEN_LIMIT_EXCEEDED');
  return {
    kind: 'answer',
    value: score.value,
    valueLabel: 'uncalibrated-score',
    usage: { inputTokens: 0, outputTokens },
  };
}

/** Parses only one documented native Noul answer or a closed generic score pointer; all other output is data-free refusal. */
export function parseJudgeResponse(input: JudgeResponseInput): JudgeTransportResult {
  if (!nonNegativeInteger(input.maxOutputTokens)) return refusal('MALFORMED_RESPONSE');
  if (input.response.byteLength > JUDGE_MAX_RESPONSE_BYTES) return refusal('RESPONSE_TOO_LARGE');
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(input.response));
  } catch {
    return refusal('MALFORMED_RESPONSE');
  }
  if (input.adapter === 'decisions') return decisionsResponse(input, parsed);
  if (input.protocol.protocol === 'noul') return noulResponse(input, parsed);
  return jsonScoreResponse(input, parsed);
}

/** A hosted request's two headers: exactly these, with the key on one line. */
function hostedHeaders(key: string | undefined): Readonly<Record<string, string>> {
  if (!text(key)) throw new TypeError('the hosted adapter needs its boundary key');
  if (/[\r\n]/u.test(key)) throw new TypeError('the hosted adapter needs a single-line boundary key');
  return { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
}

/** The judge envelope as one JSON object: its own object, or any other value under `state`. */
function decisionsData(state: string): Readonly<Record<string, unknown>> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(state);
  } catch {
    return { state };
  }
  return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : { state: parsed };
}

/**
 * Decisions (J4): the approved fields as one `input_json` part, which the model reads as data rather than as messages,
 * and one predicate question.
 */
function decisionsBody(input: JudgeWireRequestInput): Buffer {
  return Buffer.from(
    canonicalJson({
      ...input.hold,
      input: [{ role: 'user', content: [{ type: 'input_json', data: decisionsData(input.state) }] }],
      model: input.model,
      questions: [{ type: 'predicate', name: input.questionName, instructions: input.instructions }],
    }),
    'utf8',
  );
}

/** Builds the dated, published request shapes, and only them. No caller can add a header or a generation control. */
export function buildJudgeWireRequest(input: JudgeWireRequestInput): JudgeWireRequest {
  if (!text(input.model) || !text(input.state) || !text(input.questionName) || !text(input.instructions))
    throw new TypeError('a documented System One request needs non-empty model, state, question name and instructions');
  if (input.adapter === 'decisions') return { body: decisionsBody(input), headers: hostedHeaders(input.hostedApiKey) };
  const questions = Object.create(null) as Record<string, { readonly type: 'noul'; readonly instructions: string }>;
  questions[input.questionName] = { type: 'noul', instructions: input.instructions };
  const body = Buffer.from(canonicalJson({ ...input.hold, model: input.model, questions, state: input.state }), 'utf8');
  if (input.adapter === JUDGE_KIND_TYPESAFE) return { body, headers: hostedHeaders(input.hostedApiKey) };
  return { body, headers: { 'Content-Type': 'application/json' } };
}
