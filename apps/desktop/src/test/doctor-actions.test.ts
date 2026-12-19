import { describe, expect, it } from 'vitest';
import { doctorActionCall, doctorActions } from '../doctor-actions.ts';

/*
 * Doctor's fixes as actions (screens rework §9): the report's `actions`, read strictly into the app's own calls. Every
 * account is made up.
 */

describe('doctorActions', () => {
  it('reads each action the doctors write, in order, as the call it is', () => {
    expect(
      doctorActions({
        name: 'background update job',
        fix: 'Set it up again with …, or forget it with ….',
        actions: [
          { kind: 'updateBackgroundJob', on: true },
          { kind: 'updateBackgroundJob', on: false },
        ],
      }),
    ).toEqual([
      { kind: 'updateBackgroundJob', on: true },
      { kind: 'updateBackgroundJob', on: false },
    ]);
    expect(doctorActions({ name: 'update check', actions: [{ kind: 'update' }] })).toEqual([{ kind: 'update' }]);
    expect(
      doctorActions({
        id: 'scopes',
        actions: [{ kind: 'signInStart', channel: 'slack', account: 'acme/slack', again: true, mode: 'send' }],
      }),
    ).toEqual([{ kind: 'signInStart', channel: 'slack', account: 'acme/slack', again: true, mode: 'send' }]);
    expect(
      doctorActions({
        id: 'inbox-token',
        actions: [{ kind: 'signInStart', channel: 'gmail', account: 'acme/gmail', again: true }],
      }),
    ).toEqual([{ kind: 'signInStart', channel: 'gmail', account: 'acme/gmail', again: true }]);
  });

  it('a check with no actions, or none the app knows, offers nothing', () => {
    expect(doctorActions({ name: 'config', fix: 'Fix or restore config.json.' })).toEqual([]);
    expect(doctorActions(null)).toEqual([]);
    expect(doctorActions({ actions: 'update' })).toEqual([]);
    for (const action of [
      { kind: 'mcpInstall', client: 'claude-code', server: 'gmail' },
      { kind: 'update', force: true },
      { kind: 'updateBackgroundJob', on: 'on' },
      { kind: 'updateBackgroundJob' },
      { kind: 'signInStart', channel: 'resend', account: 'acme/resend', again: true },
      { kind: 'signInStart', channel: 'gmail', account: 'acme/gmail', again: false },
      { kind: 'signInStart', channel: 'gmail', account: 'acme/gmail', again: true, mode: 'send' },
      { kind: 'signInStart', channel: 'slack', account: 'acme/slack', again: true, mode: 'admin' },
      { kind: 'signInStart', channel: 'slack', account: 7, again: true },
      { kind: 'signInStart', channel: 'slack', account: 'acme/slack', again: true, appApproval: 'ap_x' },
      'update',
      [],
    ]) {
      expect(doctorActionCall(action), JSON.stringify(action)).toBeNull();
    }
    expect(doctorActions({ actions: [{ kind: 'update' }, { kind: 'unknown' }] })).toEqual([{ kind: 'update' }]);
  });
});
