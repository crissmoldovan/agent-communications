/*
 * Review and approve, for a version that starts a native session (design 2026-11-21 §8, §9.2; board
 * `native-sessions.html`, `#approve`, `#approve-refused`). What leaves this Mac has Claude Code's row for the session the
 * steps found or started, given its context through Agent Comms, and no word of Claude Stream; The session it starts
 * gives the approval view's own lines, as the event service built them. A version the event service refuses for a
 * native session's reason opens the same page with Approve off and the refusal in its place, with its fix: nothing was
 * prepared, so nothing is viewed or revoked. Every answer is a fixture; no session starts.
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Call } from '../ipc.ts';
import type { JsonObject } from '../rule-editor/model.ts';
import { whatLeaves } from '../rule-editor/submit.ts';
import { NATIVE_REFUSAL_COPY, NATIVE_REFUSAL_SERVICE_WORDS } from '../workflows/native-refusals.ts';
import { failed } from './fake-bridge.ts';
import { renderApp } from './render.tsx';
import { APPROVAL, DIGEST } from './rule-editor-bridge.ts';
import {
  DESIGNER_SLOW,
  OWNER,
  openDesigner,
  openEvents,
  polyfillCanvas,
  select,
  workflowService,
} from './workflow-bridge.ts';

// The app attests the person in the app only on macOS; these tests run as macOS.
const platform = vi.hoisted(() => ({ mac: true }));
vi.mock('../platform.ts', () => ({ isMac: () => platform.mac }));
afterEach(() => {
  platform.mac = true;
});

beforeAll(polyfillCanvas);

const words = (lines: ReturnType<typeof whatLeaves>) => lines.map((line) => line.map((part) => part.text).join(''));

/** client-asks with one change — find raises busy — sent for review; the page, once it is drawn. */
async function review(service: ReturnType<typeof workflowService>): Promise<HTMLElement> {
  renderApp(service.bridge, { screen: 'workflows' });
  const editor = await openDesigner('client-asks');
  const settings = await select(editor, 'find');
  openEvents(settings);
  fireEvent.click(settings.querySelector('[data-event="busy"]') as HTMLElement);
  const approve = within(editor).getByRole('button', { name: 'Review and approve…' }) as HTMLButtonElement;
  await waitFor(() => expect(approve.disabled).toBe(false));
  fireEvent.click(approve);
  return screen.findByRole('region', { name: 'Approve version 6 of client-asks' }, { timeout: 15_000 });
}

/** The service, refusing every activation with the event service's message for `reason`, said of `at`. */
function refusing(reason: keyof typeof NATIVE_REFUSAL_SERVICE_WORDS, at = 'client-asks') {
  return refusingWith(`${at}: ${NATIVE_REFUSAL_SERVICE_WORDS[reason]}`);
}

/** The service, refusing every activation with `message`. */
function refusingWith(message: string) {
  const service = workflowService();
  const answer = service.bridge.cli;
  service.bridge.cli = async (call: Call) =>
    call.kind === 'eventsRuleEnable' ? failed('BAD_DATA', message) : answer(call);
  return service;
}

const cliCalls = (service: ReturnType<typeof workflowService>, kind: Call['kind']) =>
  service.bridge.calls.filter((each) => each.command === 'cli' && (each.args as Call).kind === kind);

describe('What leaves this Mac: Claude Code’s row', () => {
  it('the session the steps found or started is Claude Code on this Mac, given its context through Agent Comms', () => {
    const all = words(whatLeaves(OWNER as JsonObject));
    expect(all).toContain(
      'Claude Code on this Mac: the context below, read through Agent Comms, in the session the steps found or started.',
    );
    expect(all).toContain('While the session is busy, the match waits for it, and goes when its turn ends.');
    expect(all.some((line) => line.startsWith('Context part 1: '))).toBe(true);
    // Claude Stream is not used: no journal of its, and no folder the session is started in.
    expect(all.join('\n')).not.toMatch(/claude-stream|a coding agent there|one is started in that folder/u);
  });
});

describe('Review and approve, for a version that starts a session (#approve)', () => {
  it(
    'shows Claude Code’s row, and the approval view’s own lines under The session it starts',
    DESIGNER_SLOW,
    async () => {
      const lines = [
        'Claude Code, on your Claude subscription (jo@example.com). Runs unattended on your subscription.',
        'In a fresh worktree of acme-site this run makes, under ~/work/acme-site-wt: committed files only.',
        'On Claude Code 2.1.311.',
      ];
      const service: ReturnType<typeof workflowService> = workflowService(undefined, {
        eventsApprovalView: () => ({
          kind: 'READY',
          approvalId: APPROVAL,
          digest: DIGEST,
          preview: {
            documentVersion: 1,
            kind: 'rule',
            rule: service.stored.filter((each) => each.kind === 'eventsRuleUpdate').at(-1)?.document,
          },
          nativeSessions: { steps: [{ step: 'start', lines }] },
          pendingTargetSelectors: [],
          challenge: { approvalId: APPROVAL, digest: DIGEST, expiresAt: 1793001434137 },
        }),
      });
      const page = await review(service);
      const leaves = page.querySelector<HTMLElement>('[data-slot="review-leaves"]') as HTMLElement;
      expect(leaves.textContent).toContain('Claude Code on this Mac');
      const part = page.querySelector<HTMLElement>('[data-slot="review-session"]') as HTMLElement;
      expect(within(part).getByRole('heading', { name: 'The session it starts' })).toBeTruthy();
      expect([...part.querySelectorAll('li')].map((line) => line.textContent)).toEqual(lines);
      // Approve is offered, as for any version.
      expect(page.querySelector('[data-slot="review-refused"]')).toBeNull();
      expect(within(page).getByRole('textbox', { name: 'Type client-asks to approve' })).toBeTruthy();
    },
  );
});

describe('A version the event service refuses (#approve-refused)', () => {
  it(
    'a version of Claude Code not checked: Approve off, the refusal in its place, and Agent sessions › to fix it',
    DESIGNER_SLOW,
    async () => {
      const service = refusing('PROGRAM_VERSION_NOT_CHECKED');
      const page = await review(service);
      const refused = within(page).getByRole('alert');
      expect(refused.getAttribute('data-slot')).toBe('review-refused');
      expect(refused.textContent).toContain(NATIVE_REFUSAL_COPY.titles.PROGRAM_VERSION_NOT_CHECKED);
      // Nothing to approve: the name can't be typed, and Approve stays off.
      expect(
        (within(page).getByRole('textbox', { name: 'Type client-asks to approve' }) as HTMLInputElement).disabled,
      ).toBe(true);
      expect((within(page).getByRole('button', { name: 'Approve and switch on' }) as HTMLButtonElement).disabled).toBe(
        true,
      );
      // The rest of the review is there, with no session lines: no approval view was read, and nothing to revoke.
      expect(page.querySelector('[data-slot="review-leaves"]')?.textContent).toContain('Claude Code on this Mac');
      expect(page.querySelector('[data-slot="review-session"]')).toBeNull();
      expect(cliCalls(service, 'eventsApprovalView')).toEqual([]);
      fireEvent.click(within(refused).getByRole('button', { name: NATIVE_REFUSAL_COPY.fixes['agent-sessions'] }));
      expect(await screen.findByRole('region', { name: 'Integrations' }, { timeout: 15_000 })).toBeTruthy();
      expect(service.bridge.calls.filter((each) => each.command === 'revokePreview')).toEqual([]);
      // The event service's own words and its code never show.
      expect(document.body.textContent).not.toContain(NATIVE_REFUSAL_SERVICE_WORDS.PROGRAM_VERSION_NOT_CHECKED);
      expect(document.body.textContent).not.toContain('BAD_DATA');
    },
  );

  it('Claude not enabled in the workspace: AI accounts › fixes it', DESIGNER_SLOW, async () => {
    const page = await review(refusing('AI_ACCOUNT_NOT_ENABLED'));
    const refused = within(page).getByRole('alert');
    expect(refused.textContent).toContain(NATIVE_REFUSAL_COPY.titles.AI_ACCOUNT_NOT_ENABLED);
    expect(within(refused).getByRole('button', { name: NATIVE_REFUSAL_COPY.fixes['ai-accounts'] })).toBeTruthy();
  });

  it('a refusal of the draft itself goes back to editing, at the step it names', DESIGNER_SLOW, async () => {
    const page = await review(refusing('ACCEPT_EDITS_OUTSIDE_RUN_WORKTREE', 'start'));
    const refused = within(page).getByRole('alert');
    expect(refused.textContent).toContain(NATIVE_REFUSAL_COPY.titles.ACCEPT_EDITS_OUTSIDE_RUN_WORKTREE);
    fireEvent.click(within(refused).getByRole('button', { name: NATIVE_REFUSAL_COPY.fixes.edit }));
    const editor = await screen.findByRole('region', { name: 'Edit client-asks' });
    await waitFor(() => expect(editor.querySelector('[data-settings="start"]')).not.toBeNull());
    expect(screen.queryByRole('region', { name: 'Approve version 6 of client-asks' })).toBeNull();
  });

  it(
    'Claude Code on this Mac but in a folder it won’t trust: its own words, never Not on this Mac, with why behind ⓘ',
    DESIGNER_SLOW,
    async () => {
      const page = await review(refusing('PROGRAM_UNTRUSTED'));
      const refused = within(page).getByRole('alert');
      expect(refused.getAttribute('data-reason')).toBe('PROGRAM_UNTRUSTED');
      expect(refused.textContent).toContain(NATIVE_REFUSAL_COPY.titles.PROGRAM_UNTRUSTED);
      expect(refused.textContent).not.toContain(NATIVE_REFUSAL_COPY.titles.PROGRAM_UNAVAILABLE);
      expect(within(refused).getByRole('button', { name: NATIVE_REFUSAL_COPY.why })).toBeTruthy();
      expect(within(refused).getByRole('button', { name: NATIVE_REFUSAL_COPY.fixes['agent-sessions'] })).toBeTruthy();
    },
  );

  it(
    'a session target’s folder outside the folders a session may work in: short words, and Agent sessions › to allow one',
    DESIGNER_SLOW,
    async () => {
      const page = await review(
        refusingWith("the session folder /example/home/elsewhere is not inside the relay's allowed roots"),
      );
      const refused = within(page).getByRole('alert');
      expect(refused.getAttribute('data-reason')).toBe('OUTSIDE_ALLOWED_ROOTS');
      expect(refused.textContent).toContain(NATIVE_REFUSAL_COPY.titles.OUTSIDE_ALLOWED_ROOTS);
      expect(refused.textContent).not.toContain('relay');
      fireEvent.click(within(refused).getByRole('button', { name: NATIVE_REFUSAL_COPY.fixes['agent-sessions'] }));
      expect(await screen.findByRole('region', { name: 'Integrations' }, { timeout: 15_000 })).toBeTruthy();
    },
  );

  it(
    'the home folder, a kept folder and a linked instruction file each say so shortly, and go back to editing',
    DESIGNER_SLOW,
    async () => {
      for (const [reason, message] of [
        [
          'SESSION_FOLDER_HOME',
          'the session folder /example/home is your home folder itself, which no session is started in or sent to',
        ],
        [
          'AGENT_COMMS_FOLDER',
          "the session folder /example/home/Downloads is, or holds, a folder no session works in: Agent Comms' own, your Downloads, Claude's or Codex's, or the relay's home",
        ],
        ['INSTRUCTIONS_LINK', 'start: an instruction file in acme-site is a link, or is reached through one'],
      ] as const) {
        const page = await review(refusingWith(message));
        const refused = within(page).getByRole('alert');
        expect(refused.getAttribute('data-reason')).toBe(reason);
        expect(refused.textContent).toContain(NATIVE_REFUSAL_COPY.titles[reason]);
        expect(refused.textContent).not.toContain(message);
        expect(within(refused).getByRole('button', { name: NATIVE_REFUSAL_COPY.fixes.edit })).toBeTruthy();
        cleanup();
      }
    },
  );

  it('Back leaves it, revoking nothing', DESIGNER_SLOW, async () => {
    const service = refusing('SESSIONS_OFF');
    const page = await review(service);
    expect(within(page).getByRole('alert').textContent).toContain(NATIVE_REFUSAL_COPY.titles.SESSIONS_OFF);
    fireEvent.click(within(page).getByRole('button', { name: 'Back to editing' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Approve version 6 of client-asks' })).toBeNull());
    expect(service.bridge.calls.filter((each) => each.command === 'revokePreview')).toEqual([]);
  });
});
