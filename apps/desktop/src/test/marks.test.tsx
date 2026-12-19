import { Tabs } from '@cueplusplus/ui';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { ACCOUNT_PAGE_COPY } from '../screens/accounts/AccountPage.tsx';
import { RuleJsonPane, RuleTextPane } from '../screens/events/RuleText.tsx';
import { ACTIVITY_INSTALLATION, createFakeBridge } from './fake-bridge.ts';
import { renderApp } from './render.tsx';

/*
 * cue-ui 0.34.0's gliding marks and swipeable tabs (cue-ui-79, cue-ui-80), in the rendered app: each page's tab strip
 * draws the gliding indicator and swipes, the sidebar and a segmented control draw one gliding mark once measured, a
 * sideways swipe over a panel moves to the next tab, and what moves sideways itself inside a panel is left to itself
 * (`marks-source.test.ts` holds the source to the same).
 */

/**
 * The screens whose tab strips are the page's own: none now. Events' went with its tabs (0.37 test round 3, spec §5.2),
 * Accounts' channels with Accounts' screen (N14), Approvals' with the list beside the approval, and the Queue's when it
 * folded into Active work (screens rework L1, L2): what each shows is a choice of its list's one menu. An account's
 * page has its parts as tabs, beside Workspace's list.
 */
describe('the marks and the swipe, in the rendered app', () => {
  it('an account’s page: its tab strip draws the gliding indicator, and its tabs swipe', async () => {
    renderApp(createFakeBridge(), { screen: 'workspace' });
    const list = await screen.findByRole('region', { name: 'Accounts' });
    const row = await waitFor(() => {
      const found = list.querySelector<HTMLElement>('[data-account="example/slack"] button');
      if (found === null) throw new Error('no row');
      return found;
    });
    fireEvent.click(row);
    const strip = await screen.findByRole('tablist', { name: ACCOUNT_PAGE_COPY.rail });
    expect(strip.querySelectorAll('[data-slot="tabs-indicator"]')).toHaveLength(1);
    expect(strip.closest('[data-slot="tabs"]')?.hasAttribute('data-swipe')).toBe(true);
  });

  describe('once measured', () => {
    // jsdom lays nothing out, and a mark is drawn only once its item has a size: give every element one, its box and
    // its client rect alike, so the mark's scale (rect over box) is one.
    const BOX = 40;
    const sized = {
      offsetWidth: { configurable: true, get: () => BOX },
      offsetHeight: { configurable: true, get: () => BOX },
      getBoundingClientRect: { configurable: true, value: () => new DOMRect(0, 0, BOX, BOX) },
    } satisfies Record<string, PropertyDescriptor>;
    const original = Object.fromEntries(
      Object.keys(sized).map((key) => [key, Object.getOwnPropertyDescriptor(HTMLElement.prototype, key)]),
    );
    const restore = () => {
      for (const key of Object.keys(sized)) {
        const descriptor = original[key];
        if (descriptor === undefined) Reflect.deleteProperty(HTMLElement.prototype, key);
        else Object.defineProperty(HTMLElement.prototype, key, descriptor);
      }
    };
    afterEach(restore);

    it("the sidebar's ground and a segmented control's fill are each one gliding mark", async () => {
      Object.defineProperties(HTMLElement.prototype, sized);
      renderApp(createFakeBridge({ installation: async () => ACTIVITY_INSTALLATION }), { screen: 'activity' });
      // Activity's Group by (board `activity-1117.html`): its range is a menu now.
      const grouping = await screen.findByRole('group', { name: 'Group by' });
      await waitFor(() =>
        expect(grouping.querySelectorAll('[data-slot="segmented-control-indicator"]')).toHaveLength(1),
      );
      const sections = within(screen.getByRole('navigation', { name: 'Sections' }));
      expect(sections.getByRole('button', { name: /^Activity/ }).hasAttribute('data-active')).toBe(true);
      expect(document.querySelectorAll('[data-slot="sidebar-indicator"]').length).toBeGreaterThan(0);
    });
  });
});

/** Two tabs that swipe, the first panel holding `children` beside a line of its own. */
function Swiping({ children }: { children: ReactNode }) {
  return (
    <Tabs.Root swipe defaultValue="first">
      <Tabs.List aria-label="Views">
        <Tabs.Tab value="first">First</Tabs.Tab>
        <Tabs.Tab value="second">Second</Tabs.Tab>
        <Tabs.Indicator />
      </Tabs.List>
      <Tabs.Panel value="first">
        <p>Beside it</p>
        {children}
      </Tabs.Panel>
      <Tabs.Panel value="second">The second view</Tabs.Panel>
    </Tabs.Root>
  );
}

const selected = () => screen.getByRole('tab', { selected: true }).textContent;

describe("the rule editor's panes are left to themselves", () => {
  it("a swipe over the rule's JSON, which scrolls sideways, stays with it", () => {
    render(
      <Swiping>
        <RuleJsonPane document={{ kind: 'rule', when: { channel: 'slack' } }} />
      </Swiping>,
    );
    const json = document.querySelector('[data-slot="rule-json"]');
    expect(json?.getAttribute('data-tabs-swipe')).toBe('ignore');
    fireEvent.wheel(json as Element, { deltaX: 60, deltaY: 0 });
    expect(selected()).toBe('First');
  });

  it("a swipe over the text editor's bar stays with the editor, where one over the panel beside it moves on", () => {
    const first = render(
      <Swiping>
        <RuleTextPane text="when slack" onText={() => undefined} />
      </Swiping>,
    );
    const editor = screen.getByRole('textbox').closest('[data-slot="panel"]');
    expect(editor?.getAttribute('data-tabs-swipe')).toBe('ignore');
    // The bar is not a field, so only the mark keeps the gesture from the tabs.
    fireEvent.wheel(editor?.querySelector('p') as Element, { deltaX: 60, deltaY: 0 });
    expect(selected()).toBe('First');
    first.unmount();

    render(
      <Swiping>
        <RuleTextPane text="when slack" onText={() => undefined} />
      </Swiping>,
    );
    fireEvent.wheel(screen.getByText('Beside it'), { deltaX: 60, deltaY: 0 });
    expect(selected()).toBe('Second');
  });
});
