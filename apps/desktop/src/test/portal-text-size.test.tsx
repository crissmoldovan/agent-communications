import { readFileSync } from 'node:fs';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { BridgeProvider } from '../bridge-context.tsx';
import { PAGE_HELP_COPY, PageHelp } from '../components/PageHelp.tsx';
import { createFakeBridge } from './fake-bridge.ts';

/*
 * The app's text size in its overlays. The shell sets it on its own frame, and cue-ui draws every sheet, dialog and menu
 * in a `[data-cue-portal]` container on <body>, outside that frame: the stylesheet gives the container the same size.
 * Here the portal and the rule are checked; e2e/overview.spec.ts measures a help panel's body in a browser, where the
 * stylesheet is applied.
 */

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

describe('the app’s text size, in a sheet outside the shell', () => {
  it('a page’s help opens in cue-ui’s portal on <body>, not under the shell', async () => {
    render(
      <BridgeProvider bridge={createFakeBridge()}>
        <main data-slot="app-shell">
          <PageHelp title="Overview" help={{ what: ['What the page is for.'], steps: ['One step.'] }} />
        </main>
      </BridgeProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: PAGE_HELP_COPY.open }));
    const sheet = await screen.findByRole('dialog', { name: 'Overview' });
    const portal = sheet.closest('[data-cue-portal]');
    expect(portal).not.toBeNull();
    expect(portal?.parentElement).toBe(document.body);
    expect(sheet.closest('[data-slot="app-shell"]')).toBeNull();
  });

  it('the stylesheet gives that portal the size the shell’s frame sets', () => {
    const frame = /<AppShell\.Root\s+className=\{([^\n]*)\}/u.exec(read('../Shell.tsx'))?.[1] ?? '';
    const sizes = [...frame.matchAll(/text-\(length:(--cue-text-[a-z]+)\)/gu)].map((match) => match[1]);
    expect(new Set(sizes)).toEqual(new Set(['--cue-text-body']));
    expect(read('../styles.css')).toMatch(/\[data-cue-portal\]\s*\{\s*font-size:\s*var\(--cue-text-body\);\s*\}/u);
  });
});
