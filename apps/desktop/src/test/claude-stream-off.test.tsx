/*
 * No Claude Stream, for now (design 2026-11-19-no-claude-stream-for-now): how the app learns Claude Stream is off — the
 * relay's problem in `integration show agent-sessions` — and what it then says and offers: the reason in one short line
 * where it arrives as data (a dead letter, a step, `sessions list`), the event service's own words on a refusal, which
 * comes back as `BAD_DATA` with the reason only in details the app's envelope drops, and in the designer a mark on each
 * step that still needs it: since native sessions (design 2026-11-21), only a delivery to a session found by its folder.
 * Start, Find, the waits on a session and a delivery to the session the steps found are offered again. Every answer is
 * made up in the shapes the CLI gives; nothing reaches a relay.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeAll, describe, expect, it } from 'vitest';
import { CLAUDE_STREAM_COPY, CLAUDE_STREAM_OFF, readSaysOff } from '../claude-stream.ts';
import { lastAnswer } from '../events-deliveries.ts';
import { readAgentSessions, sessionRoots } from '../integrations.ts';
import type { Call } from '../ipc.ts';
import { blocking, draftChecks } from '../rule-editor/checks.ts';
import type { JsonObject } from '../rule-editor/model.ts';
import { WORKFLOW_MENU_COPY } from '../screens/workflows/WorkflowMenu.tsx';
import { designerChecks, needsClaudeStream, SESSION_CHECK_COPY } from '../workflows/checks.ts';
import { dropItem, NEEDS_CLAUDE_STREAM, PALETTE_GROUPS, paletteGroups } from '../workflows/palette.ts';
import { prepareReview } from '../workflows/save.ts';
import { createFakeBridge, failed, ok } from './fake-bridge.ts';
import deliveries from './fixtures/events-deliveries.v032.json';
import shows from './fixtures/events-rule-show.v032.json';
import rules from './fixtures/events-rules.v032.json';
import { renderApp } from './render.tsx';
import { DESIGNER_SLOW, OWNER, openDesigner, polyfillCanvas, select, workflowService } from './workflow-bridge.ts';

beforeAll(polyfillCanvas);

/** `integration show agent-sessions` while Claude Stream is off: its shape kept, the relay not read. */
const STREAM_OFF = {
  integration: 'agent-sessions',
  settings: { relayHome: null, relayPort: null, allowedFolders: ['/example/home/work'] },
  relay: {
    found: false,
    home: null,
    source: null,
    url: null,
    ready: false,
    version: null,
    allowedRoots: null,
    problem: CLAUDE_STREAM_OFF,
    addFoldersLink: null,
  },
  waiting: 0,
};

/**
 * The event service's refusal when a workflow that needs Claude Stream is approved or turned on, as the CLI gives it:
 * `BAD_DATA`, the reason (`CLAUDE_STREAM_OFF`) only in its details, which the app's envelope does not carry.
 */
const REFUSED =
  "the step start starts a session through Claude Stream, which isn't used: send the work to a lane instead";

/** The owner's example's steps, by id. */
const STEPS = (OWNER as { flow: { steps: Record<string, JsonObject> } }).flow.steps;
/** Its session steps: native sessions' now (design 2026-11-21 §5), none of them through Claude Stream. */
const SESSION_STEPS = ['another', 'find', 'free', 'give', 'start', 'wait'];

describe('Claude Stream off, without the screen', () => {
  it('is learned from the relay’s problem: no relay roots and no link then, whatever else it says', () => {
    const read = readAgentSessions({
      ...STREAM_OFF,
      // Said anyway: never taken while the switch is off.
      relay: {
        ...STREAM_OFF.relay,
        allowedRoots: ['/example/home'],
        addFoldersLink: 'claude-stream-pilot://working-folders/add',
      },
    });
    expect(read).toMatchObject({ streamOff: true, ready: false, allowedRoots: [], addFoldersLink: null, waiting: 0 });
    expect(sessionRoots(read as NonNullable<typeof read>)).toEqual({ roots: ['/example/home/work'], relay: false });
    // A relay that is ready is not off.
    const ready = readAgentSessions({ ...STREAM_OFF, relay: { found: true, ready: true, problem: null } });
    expect(ready?.streamOff).toBe(false);
  });

  it('a dead letter and a session list with the reason as data say it in one short line, never the code', () => {
    expect(lastAnswer({ lastErrorCode: CLAUDE_STREAM_OFF, lastStatus: null, targetKind: 'session' })).toBe(
      CLAUDE_STREAM_COPY.off,
    );
    expect(readSaysOff(ok({ relay: { ready: false, problem: CLAUDE_STREAM_OFF }, sessions: [], more: false }))).toBe(
      true,
    );
    // A refused relay read (`session events`, `session show`) is `CONFIG`, its reason not carried: not read as off.
    expect(
      readSaysOff(failed('CONFIG', "Claude Stream isn't used: work goes to your sessions through their lanes")),
    ).toBe(false);
    expect(readSaysOff(ok({ relay: { ready: false, problem: 'RELAY_NOT_FOUND' }, sessions: [], more: false }))).toBe(
      false,
    );
  });

  it('a refusal for it keeps the event service’s own words, which say what to do instead', async () => {
    const bridge = { cli: async () => failed('BAD_DATA', REFUSED), revokePreview: async () => ok(null) };
    expect(await prepareReview(bridge, 'client-asks', 4)).toEqual({ ok: false, problem: REFUSED });
  });

  it('the one step that needs it: delivering into a session found by its folder; the native session steps do not', () => {
    const document = OWNER as JsonObject;
    // Start, Find, the waits on a session and the delivery to the session the steps found are native sessions' now.
    for (const id of SESSION_STEPS) expect(needsClaudeStream(document, STEPS[id] as JsonObject), id).toBe(false);
    expect(designerChecks(document, { streamOff: true }).some((problem) => problem.stream === true)).toBe(false);
    const give = { kind: 'deliver', target: { targetId: 'to-session', version: 1 } };
    const withTarget = (find: JsonObject) =>
      ({
        ...document,
        targets: [{ targetId: 'to-session', version: 1, kind: 'session', find }],
        flow: {
          ...(document.flow as JsonObject),
          steps: { ...(STEPS as JsonObject), give: { ...give, next: { otherwise: 'wait' } } },
        },
      }) as JsonObject;
    // A session target found by a lane: its item stays with the lane, for the session bound to it.
    expect(needsClaudeStream(withTarget({ lane: 'acme' }), give)).toBe(false);
    expect(needsClaudeStream(withTarget({ flow: true }), give)).toBe(false);
    // By its folder it still goes through Claude Stream: marked, and only with the switch off.
    const byFolder = withTarget({ folder: '/example/home/work/acme-site' });
    expect(needsClaudeStream(byFolder, give)).toBe(true);
    expect(designerChecks(byFolder).some((problem) => problem.stream === true)).toBe(false);
    const marked = designerChecks(byFolder, { streamOff: true }).filter((problem) => problem.stream === true);
    expect(marked.map((problem) => problem.stepId)).toEqual(['give']);
    expect(new Set(marked.map((problem) => problem.message))).toEqual(new Set([CLAUDE_STREAM_COPY.needs]));
  });

  it('the rule editor blocks a session found by its folder, as approval would refuse it; one a lane’s session takes is fine', () => {
    const sessions = readAgentSessions(STREAM_OFF);
    const checksFor = (find: JsonObject) =>
      draftChecks(
        {
          source: { channel: 'gmail', accountIds: ['acme/gmail'] },
          targets: [{ targetId: 'to-session', version: 1, kind: 'session', find, ifNone: 'queue-only' }],
        },
        { accounts: new Map(), lanes: ['acme'], linear: null, sessions, home: '/example/home' },
      ).filter((check) => check.tone !== 'ok');
    const text = (check: { parts: { text: string }[] }) => check.parts.map((part) => part.text).join('');
    const byFolder = checksFor({ folder: '/example/home/work/site' });
    const needs = byFolder.filter((check) => text(check) === CLAUDE_STREAM_COPY.needs);
    expect(needs).toHaveLength(1);
    expect(blocking(needs)).toBe(true);
    expect(byFolder.map(text).join(' ')).not.toMatch(/claude-stream/u);
    expect(checksFor({ lane: 'acme' }).map(text)).not.toContain(CLAUDE_STREAM_COPY.needs);
    // One that starts its own session when none takes the match is a native session's (design 2026-11-21 §5.1): it
    // needs no Claude Stream. Edit files there blocks, as approval refuses it: no worktree a run makes.
    const starting = (mode: string) =>
      draftChecks(
        {
          source: { channel: 'gmail', accountIds: ['acme/gmail'] },
          targets: [
            {
              targetId: 'to-session',
              version: 1,
              kind: 'session',
              find: { folder: '/example/home/work/site' },
              ifNone: 'start',
              mode,
            },
          ],
        },
        { accounts: new Map(), lanes: ['acme'], linear: null, sessions, home: '/example/home' },
      )
        .filter((check) => check.tone === 'error')
        .map(text);
    expect(starting('plan')).toEqual([]);
    expect(starting('manual')).toEqual([]);
    expect(starting('acceptEdits')).toEqual([SESSION_CHECK_COPY.editNeedsWorktree]);
  });

  it('the palette offers the session steps again, and a drag that names one adds it', () => {
    expect(paletteGroups(false)).toBe(PALETTE_GROUPS);
    expect(NEEDS_CLAUDE_STREAM.size).toBe(0);
    const offered = paletteGroups(true).flatMap((group) => group.items.map((each) => each.id));
    for (const id of ['find-session', 'find-thread', 'start-session', 'deliver-session', 'wait-turn', 'wait-free'])
      expect(offered).toContain(id);
    const document = OWNER as JsonObject;
    const context = { takenTargetIds: new Set<string>(), webhooks: [] };
    const dropped = dropItem(document, 'start-session', { ...context, streamOff: true });
    if (dropped === null) throw new Error('Start a session was not added');
    // It starts in the worktree the run makes, never a folder of its own (design 2026-11-21 §2).
    const steps = (dropped.document.flow as { steps: Record<string, JsonObject> }).steps;
    expect(steps[dropped.stepId]?.in).toEqual({ worktree: 'tree' });
    expect(dropItem(document, 'wait-time', { ...context, streamOff: true })).not.toBeNull();
  });
});

describe('Claude Stream off, on a workflow’s page', () => {
  it('Turn on… refused for it says so on the workflow’s page, in the event service’s words, never a code', async () => {
    const answers = createFakeBridge(
      {},
      {
        eventsRules: rules,
        eventsRuleShow: (call: Call) =>
          (shows as Record<string, unknown[]>)[(call as Extract<Call, { kind: 'eventsRuleShow' }>).ruleId] ?? [],
        eventsDeliveries: deliveries,
        integrationShow: STREAM_OFF,
      },
    );
    const bridge = createFakeBridge({
      cli: async (call: Call) => (call.kind === 'eventsRuleEnable' ? failed('BAD_DATA', REFUSED) : answers.cli(call)),
    });
    renderApp(bridge, { screen: 'workflows' });
    // newsletters is off: its menu offers Turn on….
    const card = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-rule="newsletters"]');
      if (found === null) throw new Error('no card yet');
      return found;
    });
    fireEvent.click(card);
    const page = await screen.findByRole('region', { name: 'Workflow newsletters' });
    fireEvent.click(await within(page).findByRole('button', { name: WORKFLOW_MENU_COPY.more('newsletters') }));
    fireEvent.click(await screen.findByRole('menuitem', { name: WORKFLOW_MENU_COPY.turnOn }));
    await waitFor(() => expect(page.textContent).toContain(REFUSED));
    expect(page.textContent).not.toContain('BAD_DATA');
    expect(page.textContent).not.toContain(CLAUDE_STREAM_OFF);
    expect(
      bridge.calls.filter((each) => each.command === 'cli' && (each.args as Call).kind === 'eventsApprovalView'),
    ).toEqual([]);
  });
});

describe('Claude Stream off, in the designer', () => {
  const offService = () => workflowService(undefined, { integrationShow: STREAM_OFF });

  it(
    'the palette offers the session steps again, none is marked, and Review and approve is on',
    DESIGNER_SLOW,
    async () => {
      renderApp(offService().bridge, { screen: 'workflows' });
      const editor = await openDesigner('client-asks');
      const palette = within(editor).getByRole('complementary', { name: 'Steps' });
      for (const id of ['find-session', 'find-thread', 'start-session', 'deliver-session', 'wait-turn', 'wait-free'])
        await waitFor(() => expect(palette.querySelector(`[data-palette="${id}"]`), id).not.toBeNull());
      // No session step carries the step-problem mark.
      for (const id of SESSION_STEPS)
        expect(editor.querySelector(`[data-step="${id}"] [data-slot="step-problems"]`), id).toBeNull();
      // A wait is offered a session's turn and its coming free.
      const wait = await select(editor, 'wait');
      const waitsFor = within(wait).getByRole('group', { name: 'Waits for' });
      expect(
        within(waitsFor)
          .getAllByRole('button')
          .map((each) => each.textContent),
      ).toEqual(['A turn to end', 'A session to be free', 'A time']);
      // A delivery to the session the steps found is offered those steps.
      const give = await select(editor, 'give');
      expect(within(give).getByRole('button', { name: 'find' })).toBeTruthy();
      fireEvent.change(within(give).getByRole('textbox', { name: 'Label' }), { target: { value: 'Hand it over' } });
      const button = (name: string) => within(editor).getByRole('button', { name }) as HTMLButtonElement;
      await waitFor(() => expect(button('Save draft').disabled).toBe(false));
      expect(button('Review and approve…').disabled).toBe(false);
    },
  );
});
