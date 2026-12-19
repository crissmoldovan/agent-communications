import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { type ScreenPartGroup, ScreenParts, useScreenPart } from '../components/ScreenParts.tsx';
import { askFor, type Destination, NavigationProvider, useNavigate } from '../navigation.tsx';

const GROUPS: ScreenPartGroup[] = [
  {
    parts: [
      { id: 'general', name: 'General' },
      { id: 'appearance', name: 'Appearance', hint: 'Soft' },
    ],
  },
  {
    caption: 'Automations',
    parts: [
      { id: 'event-service', name: 'Event service', dot: 'ok', hint: 'On', hintTone: 'ok' },
      { id: 'taking', name: 'Taking messages', count: 2, countTone: 'warn' },
    ],
  },
  {
    parts: [
      {
        id: 'search',
        name: 'Search on this Mac',
        kids: [
          { id: 's-keep', name: 'Accounts it keeps' },
          { id: 's-long', name: 'How long' },
        ],
      },
    ],
  },
];
const IDS = GROUPS.flatMap((group) => group.parts.map((part) => part.id));

function Board() {
  const { part, pick } = useScreenPart({ key: 'test-settings', parts: IDS, fallback: 'general', screen: 'settings' });
  const navigate = useNavigate();
  return (
    <>
      <button type="button" onClick={() => navigate?.({ screen: 'settings', section: 'search' })}>
        Go to Search
      </button>
      <ScreenParts label="Settings' parts" groups={GROUPS} current={part} onPick={pick}>
        <h2>{part}</h2>
      </ScreenParts>
    </>
  );
}

function Host() {
  const [screenShown, setScreenShown] = useState<string>('settings');
  return (
    <NavigationProvider onScreen={setScreenShown}>
      <p>on {screenShown}</p>
      <Board />
    </NavigationProvider>
  );
}

afterEach(() => {
  localStorage.clear();
});

describe('a screen with parts (sub-navigation design)', () => {
  it('shows one part at a time, marks the chosen one, and lists a long part’s sections only while it is open', () => {
    render(<Host />);
    const rail = screen.getByRole('navigation', { name: "Settings' parts" });
    expect(screen.getByRole('heading', { name: 'general' })).toBeTruthy();
    expect(within(rail).getByRole('button', { name: 'General' }).getAttribute('aria-current')).toBe('page');
    expect(within(rail).queryByRole('button', { name: 'Accounts it keeps' })).toBeNull();
    fireEvent.click(within(rail).getByRole('button', { name: /Search on this Mac/ }));
    expect(screen.getByRole('heading', { name: 'search' })).toBeTruthy();
    expect(within(rail).getByRole('button', { name: 'Accounts it keeps' })).toBeTruthy();
    expect(
      within(rail)
        .getByRole('button', { name: /General/ })
        .getAttribute('aria-current'),
    ).toBeNull();
  });

  it('says how each part stands: a word, a count, a group’s caption', () => {
    render(<Host />);
    const rail = screen.getByRole('navigation', { name: "Settings' parts" });
    expect(within(rail).getByRole('button', { name: /Appearance\s*Soft/ })).toBeTruthy();
    expect(within(rail).getByRole('button', { name: /Taking messages\s*2/ })).toBeTruthy();
    expect(within(rail).getByText('Automations')).toBeTruthy();
  });

  it('opens on the part the person left it on', () => {
    const first = render(<Host />);
    fireEvent.click(screen.getByRole('button', { name: /Appearance/ }));
    first.unmount();
    render(<Host />);
    expect(screen.getByRole('heading', { name: 'appearance' })).toBeTruthy();
  });

  it('falls back to the first part when the one remembered is not shown', () => {
    localStorage.setItem('agent-comms.parts.v1', JSON.stringify({ 'test-settings': 'gone' }));
    render(<Host />);
    expect(screen.getByRole('heading', { name: 'general' })).toBeTruthy();
  });

  it('opens the part a link asked for before the screen opened', () => {
    askFor({ screen: 'settings', section: 'event-service' } satisfies Destination);
    render(<Host />);
    expect(screen.getByRole('heading', { name: 'event-service' })).toBeTruthy();
  });

  it('opens the part a link asks for while the screen is already open', () => {
    render(<Host />);
    expect(screen.getByRole('heading', { name: 'general' })).toBeTruthy();
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Go to Search' }));
    });
    expect(screen.getByRole('heading', { name: 'search' })).toBeTruthy();
  });

  it('never folds into a menu: the rail stands beside the part, whatever the page’s width (the owner, 2026-11-18)', () => {
    render(<Host />);
    expect(document.querySelector('[data-section-menu]')).toBeNull();
    expect(screen.queryByRole('button', { name: /Section/ })).toBeNull();
    const rail = screen.getByRole('navigation', { name: "Settings' parts" });
    const column = rail.closest('[data-screen-parts-rail]') as HTMLElement;
    // Nothing hides it by a width: no breakpoint on it, and it sits before the part, on one row.
    expect(column.className).not.toMatch(/(^|\s)hidden(\s|$)|@min-/);
    expect(column.nextElementSibling?.getAttribute('data-part-shown')).toBe('general');
  });

  it('draws an item’s mark, a quiet count, a state as a dot said with its name, and an action that is never shown', () => {
    const Mark = () => <span data-testid="mark" />;
    const picked: string[] = [];
    const groups: ScreenPartGroup[] = [
      { parts: [{ id: 'setup', name: 'Set up', count: 2, countTone: 'warn' }] },
      {
        caption: 'Accounts',
        loading: true,
        parts: [
          { id: 'add', name: 'Add an account…', action: true },
          { id: 'a', name: 'a-long-name@example.com', tip: 'a-long-name@example.com', icon: Mark },
          { id: 'b', name: 'b@example.com', state: { tone: 'warn', words: 'Sign in again' } },
        ],
      },
    ];
    render(
      <ScreenParts label="Parts" groups={groups} current="a" onPick={(id) => picked.push(id)} quietCounts>
        <p>shown</p>
      </ScreenParts>,
    );
    const rail = screen.getByRole('navigation', { name: 'Parts' });
    // Its actions come last in its group, after the placeholders of what is still being read.
    expect(
      within(rail)
        .getAllByRole('button')
        .map((button) => button.getAttribute('data-part')),
    ).toEqual(['setup', 'a', 'b', 'add']);
    const loading = rail.querySelector('[data-slot="rail-loading"]') as HTMLElement;
    const add = rail.querySelector('[data-part="add"]') as HTMLElement;
    expect(loading.compareDocumentPosition(add) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // A count is a number, with no ground of its own.
    const count = rail.querySelector('[data-part="setup"] [data-slot="part-count"]');
    expect(count?.textContent).toBe('2');
    // A state is a dot at the end, its words said with the name and shown on hover.
    const b = within(rail).getByRole('button', { name: /^b@example\.com\s*Sign in again$/ });
    expect(b.querySelector('[data-slot="part-state"]')?.getAttribute('data-tone')).toBe('warn');
    expect(b.getAttribute('title')).toBe('Sign in again');
    // A name the rail may cut is whole on hover; its mark is drawn before it.
    const a = rail.querySelector('[data-part="a"]') as HTMLElement;
    expect(a.getAttribute('title')).toBe('a-long-name@example.com');
    expect(within(a).getByTestId('mark')).toBeTruthy();
    // An action does what it does, and is never marked as the part shown.
    fireEvent.click(add);
    expect(picked).toEqual(['add']);
    expect(add.getAttribute('aria-current')).toBeNull();
    expect(a.getAttribute('aria-current')).toBe('page');
  });
});
