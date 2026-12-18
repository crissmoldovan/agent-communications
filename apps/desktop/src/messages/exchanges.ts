/**
 * A conversation's exchanges (the owner, 2026-11-13: "somehow we need to identify chunks of those threads… there's one
 * request and then the response, and then later another one comes in"; board `2026-11-13-conversations`, By exchange),
 * pure: no model, only the times and the replies that are known. Nothing here reads a message's words.
 *
 * In time order, each message joins:
 * - the exchange of a message it is a known reply to, however late it comes and whichever exchange that is (the owner:
 *   "They may come back later, but in between, I may have asked another question");
 * - else the open exchange — the one the message before it is in — when less than three hours passed since that one;
 * - else it starts an exchange of its own, which is then the open one.
 *
 * A known reply is one of:
 * - **a Slack message in a thread:** the event service keeps its thread as `<channel>/<ts of the thread's first
 *   message>`, which is not the message's own id;
 * - **a Slack post an agent made in a thread:** its activity line names the message it went under (`thread`);
 * - **a Gmail message an agent sent as a reply:** its send's line names the draft it sent, and the draft's line names the
 *   message it answers (`replyTo`);
 * - **a Slack acknowledgement that replied:** one line listed under the message and under the reply, a later ts.
 */
import { ackLineKey, type JoinedMessage, postThreadOf, replyDraftOf, SLACK_POSTS, slackTsValue } from './join.ts';
import { isSent } from './list.ts';
import { type ActivityItems, type ItemLine, type Millis, slackParts } from './read.ts';

/** How long with no message ends an exchange: three hours. */
export const EXCHANGE_GAP_MS = 3 * 60 * 60 * 1000;

/** The item ids each item is a known reply to, by its own id. */
export type KnownReplies = ReadonlyMap<string, readonly string[]>;

const ok = (line: ItemLine) => line.outcome === 'ok';

function add(map: Map<string, string[]>, from: string, to: string): void {
  if (from === to) return;
  const list = map.get(from);
  if (list === undefined) map.set(from, [to]);
  else if (!list.includes(to)) list.push(to);
}

/**
 * The replies what agents did makes known, worked out once for the activity read: for each item, the items it answers.
 * Ids only — never anything a message says.
 */
export function knownReplies(activity: ActivityItems): KnownReplies {
  const replies = new Map<string, string[]>();
  // The message each reply draft answers, by the draft.
  const answers = new Map<string, string>();
  // One acknowledgement is one line, listed under each item it names.
  const acks = new Map<string, ItemLine[]>();
  for (const [itemId, lines] of activity) {
    for (const line of lines) {
      if (SLACK_POSTS.has(line.operation) && ok(line)) {
        const parent = postThreadOf(line);
        if (parent !== null) add(replies, itemId, parent);
      }
      if (line.replyTo !== null && line.channel === 'gmail') {
        const answered = line.replyTo.messageId;
        const draft = replyDraftOf(line);
        if (draft !== answered) answers.set(draft, answered);
      }
      if (line.operation === 'slack.ack') {
        const key = ackLineKey(line);
        acks.set(key, [...(acks.get(key) ?? []), line]);
      }
    }
  }
  // A sent reply: its send names the draft it sent, and the draft answers a message.
  for (const [itemId, lines] of activity) {
    for (const line of lines) {
      if (line.operation !== 'gmail.send.execute' || !ok(line) || line.draftId === null) continue;
      const answered = answers.get(line.draftId);
      if (answered !== undefined && itemId !== line.draftId) add(replies, itemId, answered);
    }
  }
  // An acknowledgement that replied: the earliest item it is listed under is the message, the later its reply.
  for (const lines of acks.values()) {
    const ids = [...new Set(lines.map((line) => line.itemId))].sort((a, b) => slackTsValue(a) - slackTsValue(b));
    const [first, ...later] = ids;
    if (first === undefined) continue;
    const together = ids.every((id) => slackParts(id)?.channelId === slackParts(first)?.channelId);
    const act = lines.find((line) => line.act !== null)?.act ?? null;
    const replied = act === null ? together && later.length > 0 : act === 'reply';
    if (replied && together) for (const id of later) add(replies, id, first);
  }
  return replies;
}

/** The items `message` is a known reply to: by its event's Slack thread, and by what agents did (`replies`). */
export function repliesOf(message: JoinedMessage, replies: KnownReplies = new Map()): readonly string[] {
  const own = message.sourceId;
  if (own === null) return [];
  const found = [...(replies.get(own) ?? [])];
  const thread = message.channel === 'slack' ? (message.event?.thread ?? null) : null;
  if (thread !== null && thread !== own && slackParts(thread) !== null && !found.includes(thread)) found.push(thread);
  return found;
}

/** One exchange of a conversation. */
export interface Exchange {
  /** `exchange:<its first message's key>`. */
  readonly key: string;
  /** Its messages, oldest first. */
  readonly messages: readonly JoinedMessage[];
  /** What started it: its first message that came in, or — when the person or an agent wrote first — its first. */
  readonly first: JoinedMessage;
  /** Its newest message. */
  readonly latest: JoinedMessage;
  /** When its first and its newest message came. */
  readonly from: Millis;
  readonly to: Millis;
}

/**
 * `messages` — one conversation's — in exchanges, newest first, each one's messages oldest first. `repliesTo` gives the
 * items a message is a known reply to (`repliesOf`); none by default, so only the times decide.
 */
export function exchangesOf(
  messages: readonly JoinedMessage[],
  repliesTo: (message: JoinedMessage) => readonly string[] = () => [],
  gap: number = EXCHANGE_GAP_MS,
): Exchange[] {
  const ordered = [...messages].sort((a, b) => a.at - b.at || a.key.localeCompare(b.key));
  const groups: JoinedMessage[][] = [];
  // The exchange each message placed so far is in, by its id.
  const placed = new Map<string, number>();
  let previous: { at: Millis; group: number } | null = null;
  for (const message of ordered) {
    const answered = repliesTo(message).flatMap((id) => {
      const group = placed.get(id);
      return group === undefined ? [] : [group];
    });
    let group: number;
    if (answered.length > 0) group = Math.max(...answered);
    else if (previous !== null && message.at - previous.at < gap) group = previous.group;
    else {
      groups.push([]);
      group = groups.length - 1;
    }
    groups[group]?.push(message);
    if (message.sourceId !== null) placed.set(message.sourceId, group);
    previous = { at: message.at, group };
  }
  return groups
    .map((group): Exchange => {
      const first = group[0] as JoinedMessage;
      const latest = group.at(-1) as JoinedMessage;
      return {
        key: `exchange:${first.key}`,
        messages: group,
        first: group.find((message) => !isSent(message)) ?? first,
        latest,
        from: first.at,
        to: latest.at,
      };
    })
    .reverse();
}
