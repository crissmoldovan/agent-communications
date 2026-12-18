import { LOCAL_SYSTEM_ONE_PATH } from '../domain/judge-setup.ts';
import { JUDGE_KIND_LOCAL_ENDPOINT } from '../domain/lifecycle.ts';
import {
  type JudgeTransportCall,
  type JudgeTransportResult,
  type PreparedJudgeTransportRequest,
  prepareJudgeTransportRequest,
} from './judge-transport.ts';
import { type LocalModelState, readLocalModelStatus } from './local-model-status.ts';

/** How long a model its server said is on this Mac is believed before a judging call asks again: ten minutes. */
export const LOCAL_MODEL_READY_MS = 600_000;

/**
 * Before a case's fields go to a local judge (keys review, finding 5). Approval asks the server once, so a server that was
 * down then, or that starts passing a plain name on after it, would never be asked again; every judging call asks first,
 * and a model the server says it runs elsewhere is sent nothing.
 *
 * - **What is kept:** only `ready`, per address and model, for `LOCAL_MODEL_READY_MS`, in this process's memory and
 *   nowhere else. A refusal and every other answer are asked again the next time.
 * - **A server that cannot be asked** is not refused, as at approval: it is sent what it was sent before.
 * - **At the same moment,** calls for one address and model wait on one read rather than each asking.
 */
export class LocalModelCheck {
  readonly #read: typeof readLocalModelStatus;
  readonly #now: () => number;
  /** When each address and model was last said to be ready. */
  readonly #ready = new Map<string, number>();
  /** A read under way, by address and model. */
  readonly #asking = new Map<string, Promise<LocalModelState>>();

  constructor(
    input: {
      readonly read?: typeof readLocalModelStatus | undefined;
      readonly now?: (() => number) | undefined;
    } = {},
  ) {
    this.#read = input.read ?? readLocalModelStatus;
    this.#now = input.now ?? Date.now;
  }

  /** Whether a local judge may be sent a case's fields: false only when its server says it runs the model elsewhere. */
  async staysHere(judge: { readonly endpoint: string; readonly model: string }): Promise<boolean> {
    const address = judge.endpoint.endsWith(LOCAL_SYSTEM_ONE_PATH)
      ? judge.endpoint.slice(0, -LOCAL_SYSTEM_ONE_PATH.length)
      : judge.endpoint;
    const key = `${address} ${judge.model}`;
    const since = this.#ready.get(key);
    const now = this.#now();
    if (since !== undefined && now >= since && now - since < LOCAL_MODEL_READY_MS) return true;
    this.#ready.delete(key);
    let asking = this.#asking.get(key);
    if (asking === undefined) {
      asking = this.#ask(address, judge.model)
        .then((state) => {
          if (state === 'ready') this.#ready.set(key, this.#now());
          return state;
        })
        .finally(() => this.#asking.delete(key));
      this.#asking.set(key, asking);
    }
    return (await asking) !== 'model-remote';
  }

  async #ask(address: string, model: string): Promise<LocalModelState> {
    try {
      return (await this.#read({ url: address, model })).state;
    } catch {
      // The status read refuses a word before it connects; that, like a server that says nothing readable, asks nothing.
      return 'unrecognised';
    }
  }
}

/** The owner process's one: every judging call in it shares what its local servers said. */
export const LOCAL_MODEL_CHECK: LocalModelCheck = new LocalModelCheck();

/**
 * A judging call's request as `prepareJudgeTransportRequest` makes it, and for a local judge `LocalModelCheck` first. One
 * whose server runs its model elsewhere is refused as the transport refuses a cloud model's name, before any reservation
 * or I/O, so each caller fails it as it fails any refused request: a gate's judge closes as no-match, a flow's step fails
 * and a judge test says refused, and the server is put no question.
 */
export async function prepareJudgeRequestHere(
  call: JudgeTransportCall,
  check: Pick<LocalModelCheck, 'staysHere'> = LOCAL_MODEL_CHECK,
): Promise<PreparedJudgeTransportRequest | JudgeTransportResult> {
  const prepared = prepareJudgeTransportRequest(call);
  if ('kind' in prepared || call.judge.kind !== JUDGE_KIND_LOCAL_ENDPOINT) return prepared;
  return (await check.staysHere(call.judge))
    ? prepared
    : { kind: 'refused', code: 'ADAPTER_REFERENCE_BLOCKED', preIo: true };
}
