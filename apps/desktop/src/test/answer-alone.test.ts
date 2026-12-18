import { afterEach, describe, expect, it, vi } from 'vitest';
import { aloneResult, answersApproval, type Call, type CliResult, tauriBridge } from '../ipc.ts';

/*
 * Security review of the set call (MED): on a Mac Rust answers no change the app prepared alone — each goes through the
 * set path, behind its own macOS prompt naming it in core's words. The window's one way to Rust, `tauriBridge.cli`, sends
 * every such answer as a set of one there, and gives each caller back what the one answer came to; off a Mac it goes as
 * it is, and core offers the terminal.
 */

const { invoke, platform } = vi.hoisted(() => ({
  invoke: vi.fn(async (..._args: unknown[]): Promise<unknown> => undefined),
  platform: { mac: true },
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke, Channel: class {} }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));
vi.mock('../platform.ts', () => ({ isMac: () => platform.mac }));

afterEach(() => {
  platform.mac = true;
  invoke.mockReset();
});

const ID = 'ap_0123456789ABCDEFGHJKMNPQRS';
const DIGEST = '0f'.repeat(32);

const ANSWERS: Call[] = [
  { kind: 'behaviourAllowApproved', account: 'example/gmail', acts: 'send', approvalId: ID },
  { kind: 'searchOn', appApproval: ID },
  { kind: 'takingChange', account: 'example/slack', change: { setting: 'require', on: false }, appApproval: ID },
  { kind: 'updateLevelApproved', level: 'never', approvalId: ID },
  { kind: 'mcpInstallApproved', client: 'codex', server: 'gmail', approvalId: ID },
  { kind: 'labelApply', changes: [{ change: 'show', part: 'word', to: 'off' }], appApproval: ID },
  // An event service activation the app prepared (0.37.0): a workflow's, watching switched on, a subscription.
  { kind: 'eventsRuleApprove', approvalId: ID, digest: DIGEST },
  { kind: 'eventsCollectionApprove', approvalId: ID, digest: DIGEST },
  { kind: 'eventsSubscriberApprove', approvalId: ID, digest: DIGEST },
];

describe('an answer to a change the app prepared', () => {
  it('is one, by its kind or its appApproval; preparing it, or a read, is not', () => {
    for (const answer of ANSWERS) expect(answersApproval(answer), answer.kind).toBe(true);
    for (const other of [
      { kind: 'searchOn' },
      { kind: 'behaviourAllow', account: 'example/gmail', acts: 'send' },
      { kind: 'labelApplyPreview', changes: [] },
      { kind: 'approvalsPending' },
      // Preparing an activation, or reading its preview, answers nothing.
      { kind: 'eventsRuleEnable', ruleId: 'invoices', version: 3 },
      { kind: 'eventsEnableAll' },
      { kind: 'eventsApprovalView', approvalId: ID, digest: DIGEST },
    ] as Call[])
      expect(answersApproval(other), other.kind).toBe(false);
  });

  it('on a Mac goes to Rust only as a set of one, and comes back as that one answer came to', async () => {
    invoke.mockResolvedValue({
      status: 'ok',
      exit: 0,
      data: { answered: 1, results: [{ changed: true }], failed: null },
    } satisfies CliResult);
    for (const answer of ANSWERS) {
      invoke.mockClear();
      const result = await tauriBridge.cli(answer);
      expect(invoke.mock.calls, answer.kind).toEqual([
        ['cli', { call: { kind: 'approvalSetAnswer', answers: [answer] } }],
      ]);
      expect(result).toEqual({ status: 'ok', exit: 0, data: { changed: true } });
    }
    // Anything else goes as it is.
    invoke.mockClear();
    await tauriBridge.cli({ kind: 'searchOn' });
    expect(invoke.mock.calls).toEqual([['cli', { call: { kind: 'searchOn' } }]]);
  });

  it('off a Mac goes as it is, and core offers the terminal', async () => {
    platform.mac = false;
    invoke.mockResolvedValue({ status: 'ok', exit: 0, data: null });
    await tauriBridge.cli(ANSWERS[0] as Call);
    expect(invoke.mock.calls).toEqual([['cli', { call: ANSWERS[0] }]]);
  });

  it('a set of one not applied is that answer refused: declined, or too long for a prompt, which offers the terminal', () => {
    const refused = (code: string): CliResult => ({
      status: 'ok',
      exit: 0,
      data: { answered: 0, results: [], fits: 0, failed: { index: 0, code, message: 'why', hint: null } },
    });
    expect(aloneResult(refused('APP_SET_TOO_LONG'))).toEqual({
      status: 'failed',
      exit: -1,
      code: 'APP_SET_TOO_LONG',
      message: 'why',
      hint: null,
    });
    const declined: CliResult = {
      status: 'failed',
      exit: -1,
      code: 'APP_NOT_CONFIRMED',
      message: 'Not approved',
      hint: null,
    };
    expect(aloneResult(declined)).toEqual(declined);
    expect(aloneResult({ status: 'ok', exit: 0, data: { answered: 0, results: [], failed: null } }).status).toBe(
      'failed',
    );
  });
});
