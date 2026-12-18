import { describe, expect, it } from 'vitest';
import type { Call, CliResult } from '../ipc.ts';
import { runSignIn } from '../sign-in.ts';
import { createFakeBridge, failed, ok } from './fake-bridge.ts';

/*
 * Gmail and Slack sign-in from the app (screens rework §9): the start, the link opened, and the finish asked again
 * while nobody has finished, against a fake bridge. Every account is made up.
 */

const GOOGLE_LINK =
  'https://accounts.google.com/o/oauth2/v2/auth?client_id=123-example.apps.googleusercontent.com&redirect_uri=http%3A%2F%2F127.0.0.1%3A51234%2F&state=s';
const FLOW = 'fl_AAAAAAAAAAAAAAAAAAAAAA';
const STARTED = { flowId: FLOW, authUrl: GOOGLE_LINK, expiresAt: '2026-11-16T10:10:00.000Z', redirectUri: 'x' };
const SIGNED_IN = { alias: 'acme/gmail', inbox: { email: 'ana@acme.example' } };
const WAITING = failed('APPROVAL_PENDING', 'nobody has finished signing in yet', 'Open the link…', 10);

/** A bridge whose `cli` answers each call in turn from `answers`, recording each call and each link opened. */
function scripted(answers: CliResult[]) {
  const asked: Call[] = [];
  const opened: string[] = [];
  const bridge = createFakeBridge({
    async cli(call) {
      asked.push(call);
      const next = answers.shift();
      if (next === undefined) throw new Error(`no answer for ${call.kind}`);
      return next;
    },
    async openLink(url) {
      opened.push(url);
    },
  });
  return { bridge, asked, opened };
}

describe('runSignIn', () => {
  it('starts, opens the link the start gave, and finishes once the browser has come back', async () => {
    const { bridge, asked, opened } = scripted([ok(STARTED), WAITING, WAITING, ok(SIGNED_IN)]);
    const links: string[] = [];
    const outcome = await runSignIn(
      bridge,
      { channel: 'gmail', account: 'acme/gmail', again: false },
      { onLink: (link) => links.push(link.expiresAt), now: () => Date.parse('2026-11-16T10:00:00.000Z') },
    );
    expect(outcome).toEqual({ state: 'signed-in', account: SIGNED_IN });
    expect(opened).toEqual([GOOGLE_LINK]);
    expect(links).toEqual([STARTED.expiresAt]);
    expect(asked).toEqual([
      { kind: 'signInStart', channel: 'gmail', account: 'acme/gmail', again: false },
      ...Array.from({ length: 3 }, () => ({
        kind: 'signInFinish',
        channel: 'gmail',
        account: 'acme/gmail',
        again: false,
        flowId: FLOW,
      })),
    ]);
  });

  it('hands a widening start back as its approval, and carries the approval on the next start', async () => {
    const pending: CliResult = {
      status: 'approvalPending',
      approvalId: 'ap_01JAPPROVAL0000000000000000',
      preview: 'Let acme/slack do more: read → send',
      expiresAt: null,
    };
    const first = scripted([pending]);
    const outcome = await runSignIn(first.bridge, {
      channel: 'slack',
      account: 'acme/slack',
      again: false,
      mode: 'send',
    });
    expect(outcome).toEqual({
      state: 'approval',
      approvalId: 'ap_01JAPPROVAL0000000000000000',
      preview: 'Let acme/slack do more: read → send',
      expiresAt: null,
    });
    expect(first.opened).toEqual([]);

    const second = scripted([ok({ ...STARTED, flowId: 'sfl_AAAAAAAAAAAAAAAAAAAAAA' }), ok({ alias: 'acme/slack' })]);
    await runSignIn(second.bridge, {
      channel: 'slack',
      account: 'acme/slack',
      again: false,
      mode: 'send',
      appApproval: 'ap_01JAPPROVAL0000000000000000',
    });
    expect(second.asked[0]).toEqual({
      kind: 'signInStart',
      channel: 'slack',
      account: 'acme/slack',
      again: false,
      mode: 'send',
      appApproval: 'ap_01JAPPROVAL0000000000000000',
    });
    expect(second.asked[1]).toMatchObject({ kind: 'signInFinish', flowId: 'sfl_AAAAAAAAAAAAAAAAAAAAAA' });
  });

  it('moves a Slack workspace to send with its mode, and finishes that sign-in as one again', async () => {
    const { bridge, asked } = scripted([
      ok({ ...STARTED, flowId: 'sfl_AAAAAAAAAAAAAAAAAAAAAA' }),
      ok({ alias: 'acme/slack' }),
    ]);
    const outcome = await runSignIn(bridge, {
      channel: 'slack',
      account: 'acme/slack',
      again: false,
      mode: 'send',
      via: 'mode',
      appApproval: 'ap_01JAPPROVAL0000000000000000',
    });
    expect(outcome.state).toBe('signed-in');
    expect(asked).toEqual([
      { kind: 'slackModeSet', account: 'acme/slack', mode: 'send', appApproval: 'ap_01JAPPROVAL0000000000000000' },
      {
        kind: 'signInFinish',
        channel: 'slack',
        account: 'acme/slack',
        again: true,
        flowId: 'sfl_AAAAAAAAAAAAAAAAAAAAAA',
      },
    ]);
  });

  it('stops asking once the sign-in has ended, or when the screen stops it', async () => {
    let clock = Date.parse('2026-11-16T10:09:00.000Z');
    const expiring = scripted([ok(STARTED), WAITING, WAITING]);
    const ended = await runSignIn(
      expiring.bridge,
      { channel: 'gmail', account: 'acme/gmail', again: true },
      {
        now: () => {
          clock += 40_000;
          return clock;
        },
      },
    );
    expect(ended).toEqual({ state: 'ended', why: 'expired' });

    const stop = new AbortController();
    const stopped = scripted([ok(STARTED)]);
    const bridge = {
      ...stopped.bridge,
      async openLink(url: string) {
        stopped.opened.push(url);
        stop.abort();
      },
    };
    expect(
      await runSignIn(bridge, { channel: 'gmail', account: 'acme/gmail', again: false }, { signal: stop.signal }),
    ).toEqual({ state: 'ended', why: 'stopped' });
    expect(stopped.asked.map((call) => call.kind)).toEqual(['signInStart']);
  });

  it("says the channel's refusal as it is, and a start with no link as unreadable", async () => {
    const refused = scripted([failed('CONFIG', 'no OAuth client is set up', 'Add one with client add.', 78)]);
    expect(await runSignIn(refused.bridge, { channel: 'gmail', account: 'acme/gmail', again: false })).toEqual({
      state: 'failed',
      code: 'CONFIG',
      message: 'no OAuth client is set up',
      hint: 'Add one with client add.',
    });
    const odd = scripted([ok({ flowId: FLOW })]);
    expect(await runSignIn(odd.bridge, { channel: 'gmail', account: 'acme/gmail', again: false })).toMatchObject({
      state: 'failed',
      code: 'APP_UNREADABLE_OUTPUT',
    });
    expect(odd.opened).toEqual([]);
    const linkRefused = createFakeBridge({
      async cli() {
        return ok(STARTED);
      },
      async openLink() {
        throw { code: 'APP_REFUSED', message: 'the app opens only …' };
      },
    });
    expect(await runSignIn(linkRefused, { channel: 'gmail', account: 'acme/gmail', again: false })).toEqual({
      state: 'failed',
      code: 'APP_REFUSED',
      message: 'the app opens only …',
      hint: null,
    });
  });
});
