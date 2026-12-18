/*
 * The issue a Linear step would make, from a real example (design 2026-11-22-describe-linear §9; plan Track A4; board
 * `workflows-describe-linear.html`, state issue): one kept example run through the draft inline — kept nowhere, judged
 * by nobody — with the answers that lead to the step, and every part of the issue it would make shown, the description
 * as plain text. All made up; nothing reaches Linear or a model.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { BridgeProvider } from '../bridge-context.tsx';
import type { Call } from '../ipc.ts';
import type { JsonObject } from '../rule-editor/model.ts';
import { LINEAR_PREVIEW_COPY, LinearPreview } from '../screens/workflows/LinearPreview.tsx';
import type { WorkflowCaseInputV1 } from '../workflows/conversation-types.ts';
import { createFakeBridge, type FakeBridge } from './fake-bridge.ts';
import flow from './fixtures/describe-linear-flow.json';

const FIND = { timeout: 25_000 };
const DOCUMENT = flow as unknown as JsonObject;

const example = (name: string, from: string, text: string): WorkflowCaseInputV1 => ({
  name,
  message: {
    type: 'slack.message.posted',
    from,
    where: '#support',
    subject: null,
    text,
    attachments: [],
    account: null,
  },
  answers: { find: 'found' },
  realJudges: false,
  expect: { kind: 'not-started' },
  source: {
    kind: 'real',
    channel: 'slack',
    account: 'acme/slack',
    sourceId: `C0123/${name}`,
    at: '2026-11-17T10:42:00Z',
  },
});

const JO = example('jo', 'Jo', 'Checkout shows a blank page on Safari. **Urgent**, the launch is Friday.');
const KIM = example('kim', 'Kim', 'The invoice PDF has last month’s address on it.');
const OFF = example('off', 'Lee', 'Lunch?');

const ISSUE = (title: string, description: string) => ({
  title,
  description,
  team: 'ACME',
  project: 'Website',
  state: 'Triage',
  priority: { value: 1, rule: 0 },
  labels: ['Bug', 'Client'],
  assignee: 'Sam',
  due: '2026-11-24',
});

/** A cases run that makes Jo's and Kim's issues, and does not start for Lee's lunch. */
function service(): FakeBridge {
  return createFakeBridge(
    {},
    {
      eventsWorkflowCasesRun: (call: Call) => {
        const { request } = call as Extract<Call, { kind: 'eventsWorkflowCasesRun' }>;
        const kase = request.cases?.[0];
        const started = kase?.name !== 'off';
        return {
          results: [
            {
              caseId: null,
              name: kase?.name ?? '',
              ranOn: { version: null, digest: 'a'.repeat(64) },
              started,
              path: started ? ['find', 'pick', 'issue-acme'] : [],
              steps: started
                ? [
                    {
                      stepId: 'issue-acme',
                      kind: 'deliver',
                      outcome: 'done',
                      would: [{ text: 'would make an issue in ACME', kind: 'plain' }],
                      issue: ISSUE(
                        kase?.name === 'jo' ? 'Jo reports a bug' : 'Kim reports a bug',
                        `From ${kase?.message.from}, in #support (Slack)\n\n${kase?.message.text}`,
                      ),
                      events: [],
                    },
                  ]
                : [],
              passed: true,
              wentWrongAt: null,
              error: null,
              realJudgeCalls: 0,
            },
          ],
          passed: 1,
          failed: 0,
          realJudgeCalls: 0,
        };
      },
    },
  );
}

const runs = (bridge: FakeBridge) =>
  bridge.calls
    .filter((call) => call.command === 'cli' && (call.args as Call).kind === 'eventsWorkflowCasesRun')
    .map((call) => call.args as Extract<Call, { kind: 'eventsWorkflowCasesRun' }>);

function preview(examples: readonly WorkflowCaseInputV1[], bridge = service()) {
  render(
    <BridgeProvider bridge={bridge}>
      <LinearPreview document={DOCUMENT} stepId="issue-acme" examples={examples} />
    </BridgeProvider>,
  );
  return { bridge, root: () => screen.getByRole('region', { name: LINEAR_PREVIEW_COPY.region }) };
}

describe('the issue it would make, from a real example (§9)', () => {
  it('runs one example inline, kept nowhere and judged by nobody, with the answers that lead to the step', async () => {
    const { bridge } = preview([JO, KIM]);
    await waitFor(() => expect(runs(bridge)).toHaveLength(1), FIND);
    const [call] = runs(bridge);
    expect(call?.ruleId).toBeNull();
    expect(call?.request.document).toEqual(DOCUMENT);
    expect(call?.request.caseIds).toBeNull();
    expect(call?.request.keep).toBe(false);
    expect(call?.request.realJudges).toBe(false);
    expect(call?.request.cases).toHaveLength(1);
    // From the start: the find finds none (its otherwise leads on), then Which team? answers ACME.
    expect(call?.request.cases?.[0]).toEqual({ ...JO, answers: { find: 'none', pick: 'acme' }, realJudges: false });
  });

  it('shows every part of the issue, and the description exactly as Linear would get it, as plain text', async () => {
    const { root } = preview([JO, KIM]);
    const title = await waitFor(() => {
      const found = root().querySelector('[data-slot="preview-title"]');
      if (found === null) throw new Error('not yet');
      return found;
    }, FIND);
    expect(title.textContent).toBe('Jo reports a bug');
    expect(root().querySelector('[data-slot="preview-where"]')?.textContent).toBe('ACME · Website');
    const meta = root().querySelector('[data-slot="preview-meta"]')?.textContent ?? '';
    for (const part of ['Triage', 'Urgent', 'Bug', 'Client', 'Sam', LINEAR_PREVIEW_COPY.due('2026-11-24')])
      expect(meta).toContain(part);
    const body = root().querySelector('[data-slot="preview-description"]') as HTMLElement;
    expect(body.textContent).toBe(`From Jo, in #support (Slack)\n\n${JO.message.text}`);
    // Never rendered as Markdown.
    expect(body.querySelector('strong, b, em, a')).toBeNull();
    expect(body.textContent).toContain('**Urgent**');
    // The example it came from, by its sender's words.
    expect(root().querySelector('[data-slot="preview-example"]')?.textContent).toContain(JO.message.text);
    // Made here: nothing is sent to Linear, said behind its ⓘ.
    expect(within(root()).getByRole('button', { name: `About ${LINEAR_PREVIEW_COPY.from}` })).toBeTruthy();
  });

  it('‹ › moves between the examples, each run in turn', async () => {
    const { root, bridge } = preview([JO, KIM]);
    await waitFor(
      () => expect(root().querySelector('[data-slot="preview-title"]')?.textContent).toBe('Jo reports a bug'),
      FIND,
    );
    expect(root().textContent).toContain(LINEAR_PREVIEW_COPY.of(1, 2));
    await act(async () => fireEvent.click(within(root()).getByRole('button', { name: LINEAR_PREVIEW_COPY.next })));
    await waitFor(
      () => expect(root().querySelector('[data-slot="preview-title"]')?.textContent).toBe('Kim reports a bug'),
      FIND,
    );
    expect(root().textContent).toContain(LINEAR_PREVIEW_COPY.of(2, 2));
    expect(runs(bridge).map((call) => call.request.cases?.[0]?.name)).toEqual(['jo', 'kim']);
    await act(async () => fireEvent.click(within(root()).getByRole('button', { name: LINEAR_PREVIEW_COPY.previous })));
    await waitFor(() => expect(root().textContent).toContain(LINEAR_PREVIEW_COPY.of(1, 2)), FIND);
  });

  it('an example its trigger wouldn’t take says so, in place of an issue', async () => {
    const { root } = preview([OFF]);
    await waitFor(() => expect(root().textContent).toContain(LINEAR_PREVIEW_COPY.notStarted), FIND);
    expect(root().querySelector('[data-slot="preview-title"]')).toBeNull();
  });

  it('with no example kept, there is nothing to show', () => {
    const { bridge } = preview([]);
    expect(screen.queryByRole('region', { name: LINEAR_PREVIEW_COPY.region })).toBeNull();
    expect(runs(bridge)).toEqual([]);
  });
});
