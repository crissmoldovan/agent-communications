import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { SCREEN_PARTS_COPY, ScreenParts } from '../components/ScreenParts.tsx';
import { FRAME_MIN_PX, MIN_WINDOW_PX, Workspace, WorkspaceHost } from '../components/Workspace.tsx';
import { RAIL_COPY } from '../Shell.tsx';
import { SETTINGS_COPY } from '../screens/Settings.tsx';
import { readPaneWidth } from '../workflows/pane-widths.ts';
import { createFakeBridge } from './fake-bridge.ts';
import { renderApp } from './render.tsx';
import { DESIGNER_SLOW, openDesigner, workflowService } from './workflow-bridge.ts';

/*
 * The shell's two sidebars (the owner, 2026-11-13): a long screen's rail of parts is a column of its own against the
 * sidebar, the window's height, outside the page's margins; and the sidebar and that rail are each resizable while
 * they show their names, the width kept for next time. Against the fake bridge, with made-up names only. One rem is 16
 * pixels here, as the test document has no font size of its own.
 */

const SLOW = { timeout: 30_000 };

const shell = () => document.querySelector('[data-slot="app-shell"]') as HTMLElement;
const column = () => document.querySelector('[data-slot="screen-rail"]') as HTMLElement;
const scroller = () => document.querySelector('[data-slot="app-shell-scroller"]') as HTMLElement;

afterEach(() => {
  window.localStorage.clear();
});

describe("a long screen's rail", () => {
  it(
    'is a column of its own beside the page, not in it, with a seam that resizes it and keeps its width',
    SLOW,
    async () => {
      renderApp(createFakeBridge(), { screen: 'settings' });
      const rail = await screen.findByRole('navigation', { name: SETTINGS_COPY.rail });
      expect(column().contains(rail)).toBe(true);
      expect(scroller().contains(rail)).toBe(false);
      // It never folds and never hides, whatever the width (the owner, 2026-11-18): no breakpoint on it.
      const drawn = column().querySelector('[data-screen-parts-rail]') as HTMLElement;
      expect(drawn.className).not.toMatch(/(^|\s)hidden(\s|$)|@min-/);
      // Its own scroller, the column's height: no sticky rail in a page.
      expect(rail.className).not.toContain('sticky');

      const seam = within(column()).getByRole('separator', { name: SCREEN_PARTS_COPY.resize(SETTINGS_COPY.rail) });
      expect(seam.getAttribute('aria-valuenow')).toBe('212');
      expect(seam.getAttribute('aria-valuemin')).toBe('180');
      expect(seam.getAttribute('aria-valuemax')).toBe('352');
      fireEvent.keyDown(seam, { key: 'ArrowRight' });
      await waitFor(() => expect(seam.getAttribute('aria-valuenow')).toBe('228'));
      // As left, narrowed only where the work area has less room than a list and its detail need beside it.
      expect((rail.parentElement as HTMLElement).style.width).toContain(', 228px,');
      expect(readPaneWidth('parts')).toBe(228);
    },
  );

  it('opens at the width it was left at, on every screen with one', SLOW, async () => {
    window.localStorage.setItem('agentcomms.workflow-panes.v1', JSON.stringify({ parts: 300 }));
    renderApp(createFakeBridge(), { screen: 'settings' });
    const rail = await screen.findByRole('navigation', { name: SETTINGS_COPY.rail });
    expect((rail.parentElement as HTMLElement).style.width).toContain(', 300px,');
  });

  it('stands in the page, with no seam, where a screen is drawn on its own', () => {
    render(
      <ScreenParts
        label="Example parts"
        groups={[{ parts: [{ id: 'one', name: 'One' }] }]}
        current="one"
        onPick={() => {}}
      >
        <p>The part</p>
      </ScreenParts>,
    );
    const rail = screen.getByRole('navigation', { name: 'Example parts' });
    expect(rail.closest('[data-screen-parts]')).not.toBeNull();
    expect(screen.queryByRole('separator')).toBeNull();
  });

  it("while a workspace is open, shows the workspace's own rail and not the page's behind it", () => {
    const parts = (label: string) => (
      <ScreenParts label={label} groups={[{ parts: [{ id: 'one', name: 'One' }] }]} current="one" onPick={() => {}}>
        <p>{label}</p>
      </ScreenParts>
    );
    const { rerender } = render(<WorkspaceHost page="settings">{parts('Page parts')}</WorkspaceHost>);
    expect(within(column()).getByRole('navigation', { name: 'Page parts' })).toBeTruthy();
    rerender(
      <WorkspaceHost page="settings">
        {parts('Page parts')}
        <Workspace kind="page">{parts('Workspace parts')}</Workspace>
      </WorkspaceHost>,
    );
    expect(within(column()).getByRole('navigation', { name: 'Workspace parts' })).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Page parts' })).toBeNull();
  });
});

describe('the sidebar', () => {
  it('is resized by the seam at its edge while it shows the names, and keeps its width', SLOW, async () => {
    renderApp(createFakeBridge(), { screen: 'settings' });
    const seam = await screen.findByRole('separator', { name: RAIL_COPY.resize });
    expect(seam.getAttribute('aria-valuenow')).toBe('224');
    // None in a narrow window's drawer; the seam is the column's edge, so the column draws none of its own.
    expect(seam.className).toContain('max-md:hidden');
    expect(screen.getByRole('navigation', { name: 'Sections' }).className).toContain('border-r-0');
    fireEvent.keyDown(seam, { key: 'ArrowRight' });
    await waitFor(() => expect(shell().style.getPropertyValue('--cue-nav-width')).toBe('240px'));
    expect(readPaneWidth('sections')).toBe(240);
  });

  it('opens at the width it was left at', SLOW, async () => {
    window.localStorage.setItem('agentcomms.workflow-panes.v1', JSON.stringify({ sections: 280 }));
    renderApp(createFakeBridge(), { screen: 'settings' });
    await screen.findByRole('navigation', { name: 'Sections' });
    expect(shell().style.getPropertyValue('--cue-nav-width')).toBe('280px');
  });

  it('folds to icons on any screen by its own button, keeps that, and unfolds again', SLOW, async () => {
    const sections = () => screen.getByRole('navigation', { name: 'Sections' });
    const folded = () => sections().closest('[data-collapsed]') !== null || sections().hasAttribute('data-collapsed');
    const first = renderApp(createFakeBridge(), { screen: 'settings' });
    await screen.findByRole('navigation', { name: 'Sections' });
    expect(folded()).toBe(false);
    const fold = screen.getByRole('button', { name: RAIL_COPY.collapse });
    expect(fold.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(fold);
    await waitFor(() => expect(folded()).toBe(true));
    // Folded, there is nothing to drag, and each section still says its name.
    expect(screen.queryByRole('separator', { name: RAIL_COPY.resize })).toBeNull();
    expect(within(sections()).getByRole('button', { name: /^Settings/ })).toBeTruthy();
    expect(window.localStorage.getItem('agent-comms.nav-rail')).toBe('icons');
    first.unmount();
    // Opened again, the app keeps it folded, and the same button shows the names again.
    renderApp(createFakeBridge(), { screen: 'overview' });
    await screen.findByRole('navigation', { name: 'Sections' });
    await waitFor(() => expect(folded()).toBe(true));
    fireEvent.click(screen.getByRole('button', { name: RAIL_COPY.expand }));
    await waitFor(() => expect(folded()).toBe(false));
    expect(window.localStorage.getItem('agent-comms.nav-rail')).toBe('names');
  });

  it(
    'never folds by itself, whatever the window’s width: only the person folds it (the owner, 2026-11-18)',
    SLOW,
    async () => {
      const sections = () => screen.getByRole('navigation', { name: 'Sections' });
      const folded = () => sections().closest('[data-collapsed]') !== null || sections().hasAttribute('data-collapsed');
      const original = HTMLElement.prototype.getBoundingClientRect;
      const box = (width: number) =>
        ({ width, height: 780, top: 0, left: 0, right: width, bottom: 780, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
      // The window at its least, the work area what the sidebar's names leave.
      HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
        if (this.dataset.slot === 'app-shell-body') return box(MIN_WINDOW_PX);
        if (this.dataset.slot === 'screen-host') return box(MIN_WINDOW_PX - FRAME_MIN_PX.sections - FRAME_MIN_PX.seam);
        return original.call(this);
      };
      try {
        renderApp(createFakeBridge(), { screen: 'settings' });
        const rail = await screen.findByRole('navigation', { name: SETTINGS_COPY.rail });
        expect(column().contains(rail)).toBe(true);
        expect(folded()).toBe(false);
        expect(screen.getByRole('button', { name: RAIL_COPY.collapse })).toBeTruthy();
        expect(window.localStorage.getItem('agent-comms.nav-rail')).toBeNull();
      } finally {
        HTMLElement.prototype.getBoundingClientRect = original;
      }
    },
  );

  it('has no seam while the editor folds it to icons', DESIGNER_SLOW, async () => {
    renderApp(workflowService().bridge, { screen: 'workflows' });
    expect(await screen.findByRole('separator', { name: RAIL_COPY.resize })).toBeTruthy();
    await openDesigner('reminders');
    await waitFor(() => expect(screen.queryByRole('separator', { name: RAIL_COPY.resize })).toBeNull());
  });
});
