import { describe, expect, it } from 'vitest';
import queueTargetSource from '../../../../packages/events-daemon/src/domain/queue-target.ts?raw';
import { judgeWords, openableLink, type QueueJudge, queueLink, readQueueCounts, readQueueList } from '../queue.ts';
import { QUEUE_COUNTS, QUEUE_LISTS } from './fake-bridge.ts';
import queueLinks from './fixtures/queue-links.json';

/*
 * The event service's queue, as the app reads it (design 2026-10-25-action-queue §4.5, §8): its list and counts, what a
 * judge said in a few words, and the links it opens. Active work's Waiting for you shows them (the Queue folded into it,
 * screens rework design 2026-11-16); its screen is tested in `active-work.test.tsx`.
 */

/** The ids of the open fixture's items, newest first. */
const OPEN = QUEUE_LISTS.open.items.map((item) => item.id);

const judge = (given: Partial<QueueJudge>): QueueJudge => ({
  state: 'answered',
  id: null,
  kind: null,
  model: null,
  question: null,
  answer: null,
  confidence: null,
  uncalibrated: false,
  ...given,
});

describe('the queue’s words and links', () => {
  it('judgeWords says each answer in a few words', () => {
    expect(judgeWords(judge({ kind: 'typesafe', answer: 'yes', confidence: 0.86 }))).toBe('Jev: yes, 86%');
    expect(judgeWords(judge({ kind: 'typesafe', answer: 'no', confidence: 0.9 }))).toBe('Jev: no, 90%');
    expect(judgeWords(judge({ kind: 'laya', answer: 'yes', confidence: 0.5 }))).toBe('Laya: yes, 50%');
    expect(judgeWords(judge({ kind: 'local-endpoint', answer: 'no', confidence: 2.345, uncalibrated: true }))).toBe(
      'Local model: no, 2.35, uncalibrated',
    );
    expect(judgeWords(judge({ kind: 'typesafe', answer: 'yes' }))).toBe('Jev: yes');
    expect(judgeWords(judge({ kind: 'typesafe' }))).toBe('Jev answered');
    expect(judgeWords(judge({ kind: 'something-new', id: 'my-judge', answer: 'yes', confidence: 0.7 }))).toBe(
      'my-judge: yes, 70%',
    );
    expect(judgeWords(judge({ state: 'expired', kind: 'typesafe', answer: 'yes', confidence: 0.86 }))).toBe(
      'Answer not kept',
    );
    expect(judgeWords(judge({ state: 'released' }))).toBe('You let it through');
    expect(judgeWords(judge({ state: 'none' }))).toBeNull();
  });

  it('queueLink opens exactly the links the event service makes, and nothing else on their hosts', () => {
    // The same file Rust's `links::queue_link` is tested against (`links.rs`).
    expect(queueLinks.opens.length).toBeGreaterThanOrEqual(10);
    for (const { kind, url } of queueLinks.opens) {
      expect(queueLink(url), url).toBe(true);
      expect(openableLink({ kind: kind as 'gmail' | 'slack', url }), url).toEqual({
        label: kind === 'gmail' ? 'Open in Gmail' : 'Open in Slack',
        url,
      });
    }
    expect(queueLinks.refused.length).toBeGreaterThanOrEqual(40);
    for (const url of queueLinks.refused) {
      expect(queueLink(url), url).toBe(false);
      expect(openableLink({ kind: 'gmail', url }), url).toBeNull();
      expect(openableLink({ kind: 'slack', url }), url).toBeNull();
    }
    for (const url of [
      'https://mail.google.com/mail/?view=cm&body=hello%20there&to=someone%40example.com',
      'https://example.slack.com/signout',
      'https://app.slack.com/admin',
    ]) {
      expect(queueLinks.refused, url).toContain(url);
    }
    // A link of one kind on the other's host is none.
    expect(openableLink({ kind: 'slack', url: 'https://mail.google.com/mail/u/0/#all/x' })).toBeNull();
    expect(openableLink({ kind: 'gmail', url: 'https://app.slack.com/client/T1/C1' })).toBeNull();
    expect(openableLink(null)).toBeNull();
  });

  it("the shapes are the event service's own: its id patterns and its two URL templates", () => {
    // Read from its source, as grammar.test.ts reads core's: a change there fails here, and the allow-list follows it.
    const source = queueTargetSource;
    expect(queueLinks.producer).toHaveLength(7);
    for (const line of queueLinks.producer) {
      expect(source, line).toContain(line);
    }
    // Every link those templates write from ids their patterns take opens.
    const gmail = (account: string | undefined, id: string) =>
      `https://mail.google.com/mail/${account === undefined ? 'u/0/' : `?authuser=${encodeURIComponent(account)}`}#all/${encodeURIComponent(id)}`;
    for (const account of [undefined, 'someone@example.com', 'first.last+tag@example.co.uk', "o'brien@example.com"]) {
      for (const id of ['1', '18c2f0a1b2c3d4e5', 'a-b_C', 'Z'.repeat(128)]) {
        expect(queueLink(gmail(account, id)), gmail(account, id)).toBe(true);
      }
    }
    for (const [team, channel, ts] of [
      ['T0123ABCD', 'C0123ABCD', undefined],
      ['E0123', 'G0123ABCD', '1792921860.000100'],
      ['T1', 'D2', '0.000000'],
      ['T'.repeat(32), 'C'.repeat(32), '1.123456'],
    ] as const) {
      const base = `https://app.slack.com/client/${team}/${channel}`;
      const url = ts === undefined ? base : `${base}/thread/${channel}-${ts}`;
      expect(queueLink(url), url).toBe(true);
    }
  });
});

describe('reading the queue', () => {
  it("reads the contract's list and counts, and keeps nothing it cannot read", () => {
    const read = readQueueList(QUEUE_LISTS.open);
    expect(read?.items.map((item) => item.id)).toEqual(OPEN);
    expect(read?.items.every((item) => item.actionable)).toBe(true);
    expect(read?.items[0]?.judge).toEqual({
      state: 'answered',
      id: 'jev',
      kind: 'typesafe',
      model: 'jev-1',
      question: 'Does this message ask me to do something?',
      answer: 'yes',
      confidence: 0.86,
      uncalibrated: false,
    });
    expect(readQueueList({ items: 'no' })).toBeNull();
    expect(readQueueList(null)).toBeNull();
    const odd = readQueueList({
      items: [
        { id: 'qi_01JBH7Z3K90000000000000001', state: 'open', arrivedAt: '2026-10-25T09:40:00.000Z' },
        { id: 'not an id', state: 'open', arrivedAt: '2026-10-25T09:40:00.000Z' },
        { id: 'qi_01JBH7Z3K90000000000000002', state: 'snoozed', arrivedAt: '2026-10-25T09:40:00.000Z' },
        { id: 'qi_01JBH7Z3K90000000000000003', state: 'open' },
        'nothing',
      ],
      more: 'yes',
    });
    expect(odd?.items.map((item) => [item.id, item.actionable])).toEqual([
      ['qi_01JBH7Z3K90000000000000001', true],
      ['not an id', false],
    ]);
    expect(odd?.more).toBe(false);
    expect(odd?.items[0]?.judge.state).toBe('none');
    expect(odd?.items[0]?.link).toBeNull();
    expect(readQueueCounts(QUEUE_COUNTS)).toEqual(QUEUE_COUNTS);
    expect(readQueueCounts({ open: 1, done: 0 })).toBeNull();
    expect(readQueueCounts({ open: -1, done: 0, dismissed: 0 })).toBeNull();
  });
});
