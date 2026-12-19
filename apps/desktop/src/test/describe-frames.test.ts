/*
 * Frames, version 2, and a look-up in plain words (0.37 test round 4, design 2026-10-30 §2, §3.2): the window reads
 * the CLI's new frames at its edge — the agent's words, each look-up and its result — bounded, and passes over one it
 * does not know; a turn's work keeps them in order; every allowed tool has words of its own, built from its input, and
 * a result is said from its summary. The panes' widths are kept in this window's storage, and a storage that refuses
 * is no error. Pure; nothing runs.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applyWork,
  CONTENT_MAX,
  clockWords,
  finishWork,
  readFrame,
  type WorkPart,
} from '../screens/workflows/conversation/frames.ts';
import { readDescribeV2 } from '../screens/workflows/conversation/read-describe-v2.ts';
import {
  KNOWN_TOOLS,
  lookupTitle,
  lookupWords,
  queryWords,
  summaryWords,
  toolId,
  whenWords,
} from '../screens/workflows/conversation/tools.ts';
import { lookupsFor } from '../screens/workflows/conversation/use-conversation.ts';
import type { ToolSummaryV1 } from '../workflows/conversation-types.ts';
import { readPaneWidth, writePaneWidth } from '../workflows/pane-widths.ts';
import v037 from './fixtures/workflow-describe.v037.json';

/** The allow-list of spec §3.2, as written there. */
const ALLOWED = [
  'slack_workspaces_list',
  'slack_workspace_show',
  'slack_channels',
  'slack_people',
  'slack_search',
  'slack_read',
  'slack_thread',
  'gmail_inboxes_list',
  'gmail_inbox_show',
  'gmail_labels_list',
  'gmail_contacts_search',
  'gmail_search',
  'gmail_message_get',
  'gmail_thread_get',
  'events_catalogue_list',
  'events_catalogue_show',
  'events_sources_list',
  'events_source_show',
  'events_rules_list',
  'events_rule_show',
  'events_targets_list',
  'events_judges_list',
  'events_judge_show',
  'events_judge_kinds_list',
  'events_workflow_events_list',
  'events_workflow_events_show',
  'events_rule_check',
  'events_rule_test',
  'events_rule_simplify',
  'comms_channels_available',
  'comms_orgs_list',
];

describe('frames, version 2', () => {
  it('reads the agent’s words, a look-up and its result, bounded', () => {
    expect(readFrame({ frame: 'text', text: 'x'.repeat(5000) })).toEqual({ frame: 'text', text: 'x'.repeat(2000) });
    expect(
      readFrame({ frame: 'tool', id: 't1', name: 'mcp__agentcomms__slack_read', input: { channel: 'C1' } }),
    ).toEqual({ frame: 'tool', id: 't1', name: 'mcp__agentcomms__slack_read', input: { channel: 'C1' } });
    const result = readFrame({
      frame: 'tool-result',
      id: 't1',
      ok: true,
      summary: {
        kind: 'counted',
        counts: { messages: 3, threads: -1, secrets: 2, people: 'x' },
        newest: '2026-10-29T10:00:00Z',
        oldest: 'not a date',
        complete: false,
        size: 12,
      },
      content: 'y'.repeat(CONTENT_MAX + 10),
    });
    // Only the CLI's own nouns, each a count; a date that is not one is none.
    expect(result).toEqual({
      frame: 'tool-result',
      id: 't1',
      ok: true,
      summary: {
        kind: 'counted',
        counts: { messages: 3 },
        newest: '2026-10-29T10:00:00Z',
        oldest: null,
        complete: false,
        size: 12,
      },
      content: 'y'.repeat(CONTENT_MAX),
    });
    // A refusal keeps a closed code and nothing else; a kind it does not know is `other`, its size alone.
    const refusal = (summary: unknown) =>
      readFrame({ frame: 'tool-result', id: 't', ok: false, summary, content: null });
    expect(refusal({ kind: 'error', code: 'NOT_FOUND', size: 4 })).toMatchObject({
      summary: { kind: 'error', code: 'NOT_FOUND', size: 4 },
    });
    expect(refusal({ kind: 'error', code: 'rm -rf /' })).toMatchObject({
      summary: { kind: 'error', code: null, size: 0 },
    });
    expect(refusal({ kind: 'secrets' })).toMatchObject({ summary: { kind: 'other', size: 0 } });
  });

  it('passes over a frame that is not one, never an error', () => {
    for (const raw of [
      { frame: 'tool', id: '', name: 'x', input: {} },
      { frame: 'tool', id: 't', name: 'x', input: [] },
      { frame: 'tool', id: 't', name: 'x'.repeat(300), input: {} },
      { frame: 'tool-result', id: 't', ok: 'yes' },
      { frame: 'text', text: 7 },
      { frame: 'something-new' },
      null,
      'text',
    ])
      expect(readFrame(raw), JSON.stringify(raw)).toBeNull();
  });

  it('a look-up’s input keeps its own keys, a `__proto__` among them, as data', () => {
    const frame = readFrame(JSON.parse('{"frame":"tool","id":"t","name":"slack_read","input":{"__proto__":{"x":1}}}'));
    expect(frame?.frame).toBe('tool');
    const input = (frame as { input: Record<string, unknown> }).input;
    expect(Object.keys(input)).toEqual(['__proto__']);
    expect(({} as Record<string, unknown>).x).toBeUndefined();
  });

  it('keeps the work in order: thinking joined, a look-up’s input given again replaced, its result attached', () => {
    let work: WorkPart[] = [];
    work = applyWork(work, { frame: 'thinking', text: 'First ' }, 1);
    work = applyWork(work, { frame: 'thinking', text: 'thought.' }, 2);
    work = applyWork(work, { frame: 'tool', id: 't1', name: 'slack_search', input: { query: 'a' } }, 3);
    work = applyWork(work, { frame: 'tool', id: 't1', name: 'slack_search', input: { query: 'ab' } }, 4);
    work = applyWork(work, { frame: 'text', text: 'Found ' }, 5);
    work = applyWork(work, { frame: 'text', text: 'it.' }, 6);
    work = applyWork(
      work,
      {
        frame: 'tool-result',
        id: 't1',
        ok: true,
        summary: { kind: 'counted', counts: { messages: 2 }, newest: null, oldest: null, complete: null, size: 1 },
        content: 'c',
      },
      7,
    );
    work = applyWork(work, { frame: 'tool', id: 't2', name: 'slack_read', input: {} }, 8);
    expect(work.map((part) => part.kind)).toEqual(['thinking', 'tool', 'text', 'tool']);
    expect(work[0]).toMatchObject({ text: 'First thought.', startedAt: 1, endedAt: 3 });
    expect(work[1]).toMatchObject({ input: { query: 'ab' }, endedAt: 7, result: { ok: true, content: 'c' } });
    expect(work[2]).toMatchObject({ text: 'Found it.' });
    // The turn ends with a look-up unanswered: it ended, with no result.
    const done = finishWork(work, 9);
    expect(done[3]).toMatchObject({ endedAt: 9, result: null });
  });

  it('a result reads the cases it proposes, at most eight, dropping one that is not a case', () => {
    const kase = {
      name: 'Sam asks',
      message: {
        type: 'slack.message.posted',
        from: 'Sam',
        where: null,
        subject: null,
        text: 'Hi',
        attachments: [],
        account: null,
      },
      answers: {},
    };
    const read = readDescribeV2({ ...v037, cases: [kase, { name: 'broken' }, ...Array(10).fill(kase)] });
    expect(read.cases).toHaveLength(8);
    // One that doesn't say what it should do says nothing (owner feedback 2026-11-04).
    expect(read.cases?.[0]).toEqual({ ...kase, expect: null });
    // What it should do is read as a kept case's: not start, or end at a step; anything else is nothing.
    const said = (expect: unknown) => readDescribeV2({ ...v037, cases: [{ ...kase, expect }] }).cases?.[0]?.expect;
    expect(said({ kind: 'not-started' })).toEqual({ kind: 'not-started' });
    expect(said({ kind: 'ends-at', step: 'tell', through: ['wait'] })).toEqual({
      kind: 'ends-at',
      step: 'tell',
      through: ['wait'],
    });
    expect(said({ kind: 'ends-at', step: 7, through: [] })).toBeNull();
    expect(said('it should start')).toBeNull();
    // A result from before round 4 proposes none.
    expect(readDescribeV2(v037).cases).toEqual([]);
  });

  it('says how long, as a clock', () => {
    expect(clockWords(42_000)).toBe('0:42');
    expect(clockWords(725_000)).toBe('12:05');
  });
});

describe('a look-up in plain words', () => {
  it('every tool of the allow-list has words of its own, never its id', () => {
    expect([...KNOWN_TOOLS].sort()).toEqual([...ALLOWED].sort());
    for (const name of ALLOWED) {
      const words = lookupWords(`mcp__agentcomms__${name}`, { workspace: 'acme/slack', inbox: 'acme/gmail' });
      expect(words.done, name).not.toBe('Used');
      expect(`${words.done} ${words.target}`, name).not.toContain(name);
    }
    // One it does not know is said by its id.
    expect(lookupTitle('mcp__other__delete_everything', {})).toBe('Used delete_everything');
  });

  it('builds its words from the input: the account, the query, the channel', () => {
    expect(lookupTitle('mcp__agentcomms__slack_search', { workspace: 'rgc/slack', query: 'deploy from:@david' })).toBe(
      'Searched rgc/slack for "deploy" from @david',
    );
    expect(lookupTitle('slack_people', { workspace: 'rgc/slack' })).toBe('Listed the people in rgc/slack');
    expect(lookupTitle('slack_people', { workspace: 'rgc/slack' }, true)).toBe('Listing the people in rgc/slack');
    expect(lookupTitle('slack_thread', { workspace: 'rgc/slack', channel: 'C0123' })).toBe(
      'Read a thread in C0123 in rgc/slack',
    );
    expect(lookupTitle('gmail_contacts_search', { query: 'David', inboxes: ['cue/gmail'] })).toBe(
      'Looked up "David" in cue/gmail',
    );
    expect(lookupTitle('events_rule_show', { ruleId: 'client-asks' })).toBe('Read the workflow client-asks');
    expect(queryWords('label:clients subject:zip  has:attachment')).toBe(
      '"has:attachment" labelled clients subject zip',
    );
    // A value the model gave is cut short, on one line.
    expect(lookupTitle('slack_read', { channel: `C\n${'x'.repeat(200)}` }).length).toBeLessThan(80);
  });

  it('names a tool by its id, with or without the MCP server’s prefix', () => {
    expect(toolId('mcp__agentcomms__gmail_search')).toBe('gmail_search');
    expect(toolId('slack_search')).toBe('slack_search');
  });

  it('says a result from its summary: a count, how long ago the newest was, and when more remain', () => {
    const now = new Date('2026-10-30T12:00:00').getTime();
    const counted = (counts: Record<string, number>, fields: Record<string, unknown> = {}) =>
      ({ kind: 'counted', counts, newest: null, oldest: null, complete: null, size: 10, ...fields }) as ToolSummaryV1;
    expect(summaryWords(counted({ messages: 14 }, { newest: '2026-10-29T09:00:00' }), now)).toBe(
      '14 messages · newest yesterday',
    );
    expect(summaryWords(counted({ threads: 1, messages: 6 }), now)).toBe('1 thread · 6 messages');
    expect(summaryWords(counted({ people: 1 }), now)).toBe('1 person');
    expect(summaryWords(counted({ messages: 20 }, { complete: false }), now)).toBe('20 messages · more not shown');
    expect(summaryWords(counted({ messages: 0 }), now)).toBe('Nothing found');
    expect(summaryWords(counted({ problems: 0 }), now)).toBe('No problems');
    expect(summaryWords({ kind: 'error', code: 'NOT_FOUND', size: 3 }, now)).toBe('It couldn’t look this up');
    expect(summaryWords({ kind: 'other', size: 3 }, now)).toBe('Done');
    expect(whenWords('2026-10-27T09:00:00', now)).toBe('3 days ago');
    expect(whenWords('2026-10-01T09:00:00', now)).toBe('1 Oct');
    expect(whenWords('not a date', now)).toBeNull();
  });
});

describe('what a turn may look things up in', () => {
  it('the accounts left on, with your Claude only; null for none', () => {
    expect(lookupsFor('claude-cli', ['a/slack', 'b/gmail'], ['b/gmail'])).toEqual({ accounts: ['a/slack'] });
    expect(lookupsFor('claude-cli', ['a/slack'], ['a/slack'])).toBeNull();
    expect(lookupsFor('claude-cli', [], [])).toBeNull();
    expect(lookupsFor('openrouter', ['a/slack'], [])).toBeNull();
    expect(lookupsFor('anthropic', ['a/slack'], [])).toBeNull();
  });
});

describe('the panes’ widths', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    try {
      globalThis.localStorage?.clear();
    } catch {
      // Nothing kept.
    }
  });

  it('are kept and read back; a width that is not one is not', () => {
    writePaneWidth('conversation', 412.4);
    expect(readPaneWidth('conversation')).toBe(412);
    expect(readPaneWidth('inspector')).toBeNull();
    writePaneWidth('inspector', Number.NaN);
    expect(readPaneWidth('inspector')).toBeNull();
    globalThis.localStorage.setItem('agentcomms.workflow-panes.v1', '{"palette":"wide","inspector":300}');
    expect(readPaneWidth('palette')).toBeNull();
    expect(readPaneWidth('inspector')).toBe(300);
    globalThis.localStorage.setItem('agentcomms.workflow-panes.v1', 'not json');
    expect(readPaneWidth('inspector')).toBeNull();
  });

  it('a storage that refuses keeps nothing and says nothing', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('refused');
      },
      setItem: () => {
        throw new Error('refused');
      },
    });
    expect(() => writePaneWidth('conversation', 400)).not.toThrow();
    expect(readPaneWidth('conversation')).toBeNull();
  });
});
