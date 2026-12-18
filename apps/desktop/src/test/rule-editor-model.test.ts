// @vitest-environment node
/*
 * The rule editor's model (0.33.0): the text the app shows is the event package's own, and round-trips every rule the
 * app reads; each section writes back only what it has a control for; a changed target becomes its id's next version;
 * an applied suggestion goes in only where its part still holds what Analyse read; and what leaves this Mac is said
 * for each place a rule's fields go.
 */
import { describe, expect, it } from 'vitest';
import { insideAny, readAgentSessions, readLinear } from '../integrations.ts';
import { applySuggestions, readAnalyse } from '../rule-editor/analyse.ts';
import {
  canonical,
  type JsonObject,
  setConversation,
  setJudge,
  setTargets,
  setWhich,
  whenView,
  whichView,
} from '../rule-editor/model.ts';
import { knownTargets, readActivation, targetSteps, whatLeaves, withStoredTargets } from '../rule-editor/submit.ts';
import { parseRuleText, printRuleText } from '../rule-text.ts';
import analyse from './fixtures/events-rule-analyse.v033.json';
import approval from './fixtures/events-rule-approval.v033.json';
import shows from './fixtures/events-rule-show.v032.json';
import sessions from './fixtures/integration-show-agent-sessions.v033.json';
import linear from './fixtures/integration-show-linear.connected.v033.json';

const documents = Object.values(shows as Record<string, { document: JsonObject }[]>).flatMap((versions) =>
  versions.map((version) => version.document),
);
const invoices = (shows as Record<string, { document: JsonObject }[]>).invoices?.[1]?.document as JsonObject;

const text = (lines: { text: string }[][]) => lines.map((line) => line.map((part) => part.text).join(''));

describe('the rule editor model', () => {
  it('prints and parses every rule the app reads, exactly, with the event package’s own language', () => {
    expect(documents.length).toBeGreaterThan(5);
    for (const document of documents) {
      const parsed = parseRuleText(printRuleText(document));
      expect(parsed.ok, String(document.ruleId)).toBe(true);
      if (parsed.ok) expect(canonical(parsed.doc)).toBe(canonical(document));
    }
  });

  it('reads the sections it has controls for, and leaves the rest as text', () => {
    expect(whichView(invoices)).toEqual({
      match: 'any',
      lines: [
        { path: '/subject', op: 'contains', value: 'invoice' },
        { path: '/subject', op: 'contains', value: 'payment' },
      ],
    });
    expect(whenView(invoices)).toMatchObject({
      channel: 'gmail',
      accountId: 'in_01EXAMPLE0000000000000000',
      asText: false,
    });
    // A case-sensitive test, a `not`, and a number have no control: edited as text.
    for (const condition of [
      { path: '/subject', op: 'contains', value: 'x', caseSensitive: true },
      { not: { path: '/subject', op: 'exists' } },
      { path: '/size', op: 'gt', value: 3 },
    ])
      expect(whichView({ ...invoices, condition } as JsonObject), JSON.stringify(condition)).toBeNull();
    // One line written back is that line; two are any or all of them.
    const one = setWhich(invoices, { match: 'all', lines: [{ path: '/subject', op: 'equals', value: 'Hi' }] });
    expect(one.condition).toEqual({ path: '/subject', op: 'equals', value: 'Hi', caseSensitive: false });
    expect(canonical({ ...one, condition: invoices.condition })).toBe(canonical(invoices));
  });

  it('a Slack source watching one conversation, or none yet, is picked by name; several are edited as text', () => {
    const slack = (options?: JsonObject): JsonObject => ({
      ...invoices,
      event: { type: 'slack.message.posted', version: 1 },
      source: { channel: 'slack', accountIds: ['acc_ACME'], ...(options === undefined ? {} : { options }) },
    });
    const one = slack({ channel: 'slack', conversations: ['C0CLIENTA1'] });
    expect(whenView(one)).toMatchObject({ channel: 'slack', slack: { chosen: 'C0CLIENTA1' }, asText: false });
    expect(whenView(slack({ channel: 'slack', conversations: [] }))).toMatchObject({
      slack: { chosen: null },
      asText: false,
    });
    expect(whenView(slack())).toMatchObject({ slack: { chosen: null }, asText: false });
    for (const options of [
      { channel: 'slack', conversations: ['C0CLIENTA1', 'C0LAUNCH01'] },
      { channel: 'slack', conversations: ['C0CLIENTA1'], since: 'today' },
      { channel: 'slack', conversations: [7] },
    ] as JsonObject[])
      expect(whenView(slack(options)), JSON.stringify(options)).toMatchObject({ slack: null, asText: true });
    // A pick writes the one conversation, and nothing else of the document changes.
    const picked = setConversation(one, 'C0LAUNCH01');
    expect((picked.source as JsonObject).options).toEqual({ channel: 'slack', conversations: ['C0LAUNCH01'] });
    expect(canonical({ ...picked, source: one.source })).toBe(canonical(one));
    expect((one.source as JsonObject).options).toEqual({ channel: 'slack', conversations: ['C0CLIENTA1'] });
    // Gmail's when is read as it was.
    expect(whenView(invoices).slack).toBeNull();
  });

  it('a judge turned off takes its copy from judges too; a queue target brings its retention', () => {
    const none = setJudge(invoices, null);
    expect(none.agentic).toBeUndefined();
    expect(none.judges).toEqual([]);
    const back = setJudge(none, (invoices.agentic as JsonObject).judge as JsonObject);
    expect((back.agentic as JsonObject).threshold).toBe(0.7);
    expect(back.judges).toEqual([(invoices.agentic as JsonObject).judge]);
    const noQueue = setTargets(invoices, [{ targetId: 'log', version: 1, kind: 'dry-run', retentionMs: 3_600_000 }]);
    expect((noQueue.retention as JsonObject).queueMs).toBeUndefined();
    const queued = setTargets(noQueue, [{ targetId: 'q', version: 1, kind: 'queue', retentionMs: 86_400_000 }]);
    expect((queued.retention as JsonObject).queueMs).toBe(86_400_000);
  });

  it('stores a changed target as its next version, a new one at its own, and an unchanged one not at all', () => {
    const known = knownTargets(documents);
    const versions = new Map([
      ['billing-queue', 1],
      ['ci-hook', 1],
    ]);
    expect(targetSteps(invoices, known, versions)).toEqual([]);
    const target = (invoices.targets as JsonObject[])[0] as JsonObject;
    const changed = {
      ...invoices,
      targets: [
        { ...target, lane: { name: 'accounts' } },
        { targetId: 'inv-log', version: 1, kind: 'dry-run', retentionMs: 3_600_000 },
      ],
    };
    const steps = targetSteps(changed, known, versions);
    expect(steps.map((step) => [step.index, step.call, step.document.version])).toEqual([
      [0, 'eventsTargetUpdate', 2],
      [1, 'eventsTargetAdd', 1],
    ]);
    const stored = withStoredTargets(changed, new Map([[0, { ...target, version: 2, show: 'summary' }]]));
    expect((stored.targets as JsonObject[])[0]).toMatchObject({ version: 2 });
    expect(readActivation(approval.ruleEnable)).toEqual({
      approvalId: approval.ruleEnable.approvalId,
      digest: approval.ruleEnable.binding.digest,
    });
    expect(readActivation({ approvalId: 'ap_x', binding: { digest: 'short' } })).toBeNull();
  });

  it('applies a suggestion only where its part still holds what Analyse read, the rule text parts through the text', () => {
    const read = readAnalyse(analyse);
    expect(read?.model).toMatchObject({ provider: 'openrouter', name: 'OpenRouter', ran: true, noKey: ['anthropic'] });
    expect(read?.counts.domains).toHaveLength(2);
    const suggestions = read?.suggestions ?? [];
    expect(suggestions.map((each) => each.part)).toEqual(['condition', 'judge.threshold', 'judge.question', 'general']);
    const { document, notApplied } = applySuggestions(invoices, suggestions.slice(0, 3));
    expect(notApplied).toEqual([]);
    const agentic = document.agentic as JsonObject;
    expect(agentic.question).toBe('Is the sender asking me to pay them, or to send them an invoice?');
    expect(agentic.threshold).toBe(0.79);
    expect(document.condition).toEqual({
      all: [
        {
          any: [
            { path: '/subject', op: 'contains', value: 'invoice', caseSensitive: false },
            { path: '/subject', op: 'contains', value: 'payment', caseSensitive: false },
          ],
        },
        { not: { path: '/from/address', op: 'domainIs', value: 'bank.example', includeSubdomains: false } },
      ],
    });
    // Nothing else of the rule moved.
    expect(canonical({ ...document, condition: invoices.condition, agentic: invoices.agentic })).toBe(
      canonical(invoices),
    );
    // A part that no longer holds its before is left, and given back; a note is never applied.
    const stale = applySuggestions(invoices, [
      { part: 'judge.question', before: 'x', after: 'y', why: '', evidence: {} },
      {
        part: 'judge.threshold',
        before: 'yes at 0.5, if unsure drop',
        after: 'yes at 0.6, if unsure drop',
        why: '',
        evidence: {},
      },
      { part: 'linear.title', before: 'a', after: 'b', why: '', evidence: { targetId: 'no-such-target' } },
      { part: 'general', before: null, after: null, why: 'note', evidence: {} },
    ]);
    expect(stale.notApplied).toHaveLength(4);
    expect(canonical(stale.document)).toBe(canonical(invoices));
  });

  it('applies a judge step’s question and bar into that step, and nothing else of a step', () => {
    // A branched workflow: the top's judge, and a judge step with a question and a bar of its own.
    const ask = { ...(invoices.agentic as JsonObject), question: 'Is it about a bill?', threshold: 0.6 };
    const branched: JsonObject = {
      ...invoices,
      flow: {
        flowVersion: 1,
        start: 'judge-billing',
        steps: {
          'judge-billing': { kind: 'judge', ask, next: { yes: 'gate-check' } },
          'gate-check': { kind: 'condition', when: { path: '/subject', op: 'exists' }, next: {} },
        },
        limits: {},
      },
    };
    const read = readAnalyse({
      suggestions: [
        {
          part: 'judge.question',
          step: 'judge-billing',
          before: 'Is it about a bill?',
          after: 'Is it a bill to pay?',
          why: 'w',
          evidence: { by: 'model' },
        },
        {
          part: 'judge.threshold',
          step: 'judge-billing',
          before: 'yes at 0.6, if unsure drop',
          after: 'yes at 0.8, if unsure drop',
          why: 'w',
          evidence: { by: 'counts' },
        },
        {
          part: 'general',
          step: 'gate-check',
          before: null,
          after: null,
          why: 'Always yes.',
          evidence: { by: 'counts' },
        },
        // A step the app can't name is no step: never taken for the top's.
        { part: 'judge.question', step: 'Not A Step', before: 'x', after: 'y', why: 'w', evidence: {} },
        { part: 'judge.question', step: 7, before: 'x', after: 'y', why: 'w', evidence: {} },
      ],
      model: {},
      counts: {},
    });
    const suggestions = read?.suggestions ?? [];
    expect(suggestions.map((each) => [each.part, each.step])).toEqual([
      ['judge.question', 'judge-billing'],
      ['judge.threshold', 'judge-billing'],
      ['general', 'gate-check'],
    ]);
    const { document, notApplied } = applySuggestions(branched, suggestions.slice(0, 2));
    expect(notApplied).toEqual([]);
    const steps = (document.flow as { steps: Record<string, { ask?: JsonObject }> }).steps;
    expect(steps['judge-billing']?.ask?.question).toBe('Is it a bill to pay?');
    expect(steps['judge-billing']?.ask?.threshold).toBe(0.8);
    // The top's judge, and everything else, as it was; the document given is not touched.
    expect(document.agentic).toEqual(invoices.agentic);
    expect(canonical({ ...document, flow: branched.flow })).toBe(canonical(branched));
    expect(
      ((branched.flow as JsonObject).steps as Record<string, { ask: JsonObject }>)['judge-billing']?.ask.question,
    ).toBe('Is it about a bill?');
    // Not applied: a step gone, a step no longer a judge, a part changed since, a bar that changes more than the bar,
    // and any other part of a step.
    const step = (part: string, at: string, before: string, after: string) => ({
      part,
      step: at,
      before,
      after,
      why: '',
      evidence: {},
    });
    const refused = applySuggestions(branched, [
      step('judge.question', 'no-such-step', 'Is it about a bill?', 'y'),
      step('judge.question', 'gate-check', 'Is it about a bill?', 'y'),
      step('judge.question', 'judge-billing', 'Something else?', 'y'),
      step('judge.threshold', 'judge-billing', 'yes at 0.5, if unsure drop', 'yes at 0.8, if unsure drop'),
      step('judge.threshold', 'judge-billing', 'yes at 0.6, if unsure drop', 'yes at 0.8, if unsure hold'),
      step('condition', 'gate-check', 'if subject exists', 'if subject contains "bill"'),
    ]);
    expect(refused.notApplied).toHaveLength(6);
    expect(canonical(refused.document)).toBe(canonical(branched));
  });

  it('says what leaves this Mac for a hosted judge, Linear and a session, and nothing for the dry-run log', () => {
    expect(text(whatLeaves(invoices))).toEqual([
      'To judge them: the subject and the first 300 characters of matching mail go to OpenRouter (openrouter.ai), which passes it to TypeSafe.',
      'What is kept there could not be read. That company’s own terms apply.',
    ]);
    const acting = {
      ...invoices,
      agentic: undefined,
      targets: [
        {
          targetId: 'l',
          version: 1,
          kind: 'linear',
          team: { id: 't', key: 'CUE' },
          title: '{{subject}}',
          labels: [],
          assignee: 'me',
        },
        {
          targetId: 's',
          version: 1,
          kind: 'session',
          find: { folder: '/example/home/work/acme' },
          ifNone: 'start',
          provider: 'claude',
          ifBusy: 'queue',
          context: [{ file: '/example/home/work/acme/HOW.md' }],
        },
      ],
    } as unknown as JsonObject;
    const lines = text(whatLeaves(acting));
    expect(lines.slice(0, 5)).toEqual([
      'An issue is added in Linear (api.linear.app), with your Linear key, in team CUE, id t.',
      "Its title: {{subject}}, where {{subject}} is the message's subject",
      'Its description: ',
      'It has no labels.',
      "It is assigned to the Linear key's own user.",
    ]);
    expect(lines.slice(5)).toEqual([
      'the sender, the subject, the first 300 characters and a link to the message and the context below go to a Claude Code session in a fresh worktree of the project /example/home/work/acme is in, on this Mac: it only reads: whatever it would ask you first is refused, and listed when its turn ends.',
      "Claude Code keeps what the session is given, the sender's words included, in the session's own conversation on this Mac, until you delete it or Claude Code's own cleanup removes it; Agent Comms' retention does not reach it.",
      'A session it started takes a later match of the same thread from the same verified sender; any other match starts a new one.',
      'While the session is busy, the match waits for it, and goes when its turn ends.',
      'Context part 1: the file /example/home/work/acme/HOW.md, read when the match is passed on (at most 64 KB).',
    ]);
    const quiet = {
      ...invoices,
      agentic: undefined,
      targets: [{ targetId: 'd', version: 1, kind: 'dry-run', retentionMs: 1 }],
    } as unknown as JsonObject;
    expect(text(whatLeaves(quiet))).toEqual(['Nothing leaves this Mac.']);
  });

  it('reads Integrations, and tells a folder inside the relay’s from one outside it', () => {
    expect(readLinear(linear)).toMatchObject({ connected: true, workspace: 'Example Co', usedBy: null });
    expect(readLinear({ connected: true, workspace: { name: 'Old shape' }, teams: [] })?.workspace).toBe('Old shape');
    expect(readLinear({ connected: 'yes' })).toBeNull();
    const relay = readAgentSessions(sessions);
    expect(relay).toMatchObject({
      relayHome: null,
      ready: true,
      source: 'default',
      allowedRoots: ['/example/home/work'],
      allowedFolders: ['/example/home/notes'],
      waiting: 2,
    });
    expect(readAgentSessions({ home: '/example/home' })).toBeNull();
    const roots = ['/example/home/work'];
    expect(insideAny('/example/home/work/acme', roots, null)).toBe(true);
    expect(insideAny('~/work/acme/notes.md', roots, '/example/home')).toBe(true);
    expect(insideAny('/example/home/workshop', roots, null)).toBe(false);
    expect(insideAny('/example/home/work/../secrets', roots, null)).toBe(false);
    expect(insideAny('work/acme', roots, null)).toBe(false);
  });
});
