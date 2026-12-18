import { fireEvent, render, screen, within } from '@testing-library/react';
import { MessagesSquare } from 'lucide-react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { APPROVE_CARD_COPY, ApproveCard } from '../components/ApproveCard.tsx';
import { InfoPopover } from '../components/InfoPopover.tsx';
import { JOURNEY_COPY, JourneyShell } from '../components/Journey.tsx';
import { ChoiceMenu, FilterMenu, ListControls, ListIconButton, ListSearch } from '../components/ListHeader.tsx';
import { DETAIL_TABS_MOST, DetailHeader, type DetailTabList, DetailTabs } from '../components/ListItems.tsx';
import { MenuButton } from '../components/MenuButton.tsx';
import { DetailSkeleton, PageEmpty, PageError, RowsSkeleton } from '../components/PageStates.tsx';
import { SESSION_AREA_COPY, SESSION_AREA_FEW, SessionArea, type SessionLine } from '../components/SessionArea.tsx';
import { COPY } from '../copy.ts';

/*
 * The shared parts of the screens rework (design 2026-11-16, §5): the list header's one row (L2), the detail header and
 * its tabs (L3), the ⓘ (I1), the page's empty and error states and skeletons (L6), the journey shell (J1), the approve
 * card (J2) and the session area (L5a). Made-up names only.
 */

const RefreshIcon = () => <svg aria-hidden="true" />;

function Header({ onAsk = () => undefined }: { onAsk?: (words: string) => void }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  return (
    <ListControls
      searching={open}
      search={
        <ListSearch
          label="Search these messages"
          placeholder="Search"
          value={draft}
          onValueChange={setDraft}
          onSubmit={onAsk}
          open={open}
          onOpenChange={setOpen}
        />
      }
    >
      <ChoiceMenu
        where={[
          { choices: [{ id: 'all', label: 'All messages', count: 16 }] },
          { caption: 'Account', choices: [{ id: 'acme-slack', label: 'Acme (Slack)', count: 7 }] },
        ]}
        whereCurrent="all"
        onWhere={() => undefined}
        show={[
          { id: 'all', label: 'Everything' },
          { id: 'waiting', label: 'Waiting for you', count: 1, warn: true },
        ]}
        showCurrent="all"
        onShow={() => undefined}
        count={16}
      />
      <ListIconButton label="Group into threads" icon={RefreshIcon} pressed />
      <ListIconButton label="Read again" icon={RefreshIcon} />
    </ListControls>
  );
}

describe('the list header (L2)', () => {
  it('is one row of controls that never wrap, the icons never shrinking, and only the menu giving way', () => {
    render(<Header />);
    const row = document.querySelector('[data-slot="list-controls"]') as HTMLElement;
    expect(row.className).toContain('flex-nowrap');
    expect(row.className).toContain('h-control-sm');
    const icons = row.querySelectorAll('[data-slot="list-icon"]');
    // The search's icon, then the two of the row's own: at most two besides the search.
    expect(icons.length).toBe(3);
    for (const icon of icons) expect(icon.className).toContain('shrink-0');
    const menu = row.querySelector('[data-slot="menu-button"]') as HTMLElement;
    expect(menu.className).toContain('min-w-0');
    expect(menu.querySelector('[data-slot="menu-button-label"]')?.className).toContain('truncate');
  });

  it('labels the menu by its place alone while it shows everything, with its count', () => {
    render(<Header />);
    const menu = document.querySelector('[data-slot="menu-button"]') as HTMLElement;
    expect(menu.querySelector('[data-slot="menu-button-label"]')?.textContent).toBe('All messages');
    expect(menu.querySelector('[data-slot="menu-button-count"]')?.textContent).toBe('16');
  });

  it('labels it by the place and the view when a view is chosen, and picks either from one menu', async () => {
    const where = vi.fn();
    const show = vi.fn();
    render(
      <ChoiceMenu
        where={[
          { choices: [{ id: 'all', label: 'All messages', count: 16 }] },
          { caption: 'Account', choices: [{ id: 'acme-slack', label: 'Acme (Slack)', count: 7 }] },
        ]}
        whereCurrent="acme-slack"
        onWhere={where}
        show={[
          { id: 'all', label: 'Everything' },
          { id: 'handled', label: 'Handled by an agent', count: 2 },
        ]}
        showCurrent="handled"
        onShow={show}
        count={2}
      />,
    );
    const menu = document.querySelector('[data-slot="menu-button"]') as HTMLElement;
    expect(menu.querySelector('[data-slot="menu-button-label"]')?.textContent).toBe(
      'Acme (Slack) · Handled by an agent',
    );
    fireEvent.click(menu);
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: /All messages/ }));
    expect(where).toHaveBeenCalledWith('all');
    fireEvent.click(menu);
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: /Everything/ }));
    expect(show).toHaveBeenCalledWith('all');
  });

  it('opens the search over the row, hiding the other controls, and closes it with its ×', () => {
    const asked: string[] = [];
    render(<Header onAsk={(words) => asked.push(words)} />);
    fireEvent.click(screen.getByRole('button', { name: 'Search these messages' }));
    const row = document.querySelector('[data-slot="list-controls"]') as HTMLElement;
    expect(row.hasAttribute('data-searching')).toBe(true);
    expect(row.querySelector('[data-slot="menu-button"]')).toBeNull();
    const field = screen.getByRole('searchbox', { name: 'Search these messages' });
    fireEvent.change(field, { target: { value: 'invoice' } });
    fireEvent.submit(field.closest('form') as HTMLFormElement);
    expect(asked).toEqual(['invoice']);
    fireEvent.click(screen.getByRole('button', { name: 'Clear the search' }));
    expect(asked.at(-1)).toBe('');
    expect(row.querySelector('[data-slot="menu-button"]')).not.toBeNull();
  });

  it('dots the filter icon while a filter is set', () => {
    const { rerender } = render(
      <FilterMenu groups={[{ items: [{ id: 'flagged', label: 'Flagged' }] }]} onPick={() => undefined} set={false} />,
    );
    expect(screen.getByRole('button', { name: 'Filters' }).hasAttribute('data-dot')).toBe(false);
    rerender(
      <FilterMenu
        groups={[{ items: [{ id: 'flagged', label: 'Flagged', checked: true }] }]}
        onPick={() => undefined}
        set
      />,
    );
    expect(screen.getByRole('button', { name: 'Filters, some set' }).hasAttribute('data-dot')).toBe(true);
  });

  it('is a menu button for sort too, its icon square and named', async () => {
    const picked = vi.fn();
    render(
      <MenuButton
        icon={RefreshIcon}
        ariaLabel="Sort"
        groups={[
          {
            caption: 'Sort',
            items: [
              { id: 'recent', label: 'Most recent', checked: true },
              { id: 'name', label: 'Name' },
            ],
          },
        ]}
        onPick={picked}
      />,
    );
    const button = screen.getByRole('button', { name: 'Sort' });
    expect(button.className).toContain('shrink-0');
    fireEvent.click(button);
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: 'Name' }));
    expect(picked).toHaveBeenCalledWith('name');
  });
});

describe('the detail header (L3)', () => {
  it('puts the actions on the title’s row and the state on the quiet line as a dot and a word', () => {
    render(
      <DetailHeader
        title="Can you send the March invoice?"
        meta="Gmail · ana@acme.example"
        facts={['Nov 16, 3:05 AM']}
        state={{ tone: 'ok', words: 'Replied' }}
        actions={<button type="button">Open in Gmail</button>}
        aside={<a href="#story">Open in Active work</a>}
      />,
    );
    const title = screen.getByRole('heading', { name: 'Can you send the March invoice?' });
    expect(title.className).toContain('line-clamp-2');
    // The action shares the title's row.
    expect(title.parentElement?.contains(screen.getByRole('button', { name: 'Open in Gmail' }))).toBe(true);
    const meta = document.querySelector('[data-slot="detail-meta"]') as HTMLElement;
    expect(meta.textContent).toContain('Gmail · ana@acme.example');
    expect(meta.textContent).toContain('Nov 16, 3:05 AM');
    const state = meta.querySelector('[data-slot="status-mark"]') as HTMLElement;
    expect(state.textContent).toBe('Replied');
    expect(state.dataset.tone).toBe('ok');
    expect(meta.querySelector('[data-slot="detail-aside"]')?.textContent).toBe('Open in Active work');
  });

  it('carries at most four tabs, and refuses a fifth', () => {
    const four: DetailTabList = [
      { id: 'overview', name: 'Overview' },
      { id: 'runs', name: 'Runs', dot: 'warn' },
      { id: 'versions', name: 'Versions' },
      { id: 'tests', name: 'Tests' },
    ];
    const picked = vi.fn();
    render(<DetailTabs label="client-asks" tabs={four} current="overview" onPick={picked} />);
    const tabs = within(screen.getByRole('tablist', { name: 'client-asks' })).getAllByRole('tab');
    expect(tabs).toHaveLength(DETAIL_TABS_MOST);
    expect(tabs[0]?.getAttribute('aria-selected')).toBe('true');
    fireEvent.click(tabs[1] as HTMLElement);
    expect(picked).toHaveBeenCalledWith('runs');
    const five = [...four, { id: 'more', name: 'More' }] as unknown as DetailTabList;
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(() => render(<DetailTabs label="too many" tabs={five} current="overview" onPick={picked} />)).toThrow();
    quiet.mockRestore();
  });
});

describe('the ⓘ (I1)', () => {
  it('opens two or three plain sentences about a term, never more', async () => {
    render(
      <InfoPopover
        term="Lane"
        sentences={[
          'A lane is a named line of work, like billing.',
          'A session bound to it takes what comes into it.',
          'Messages from Northwind can go to the lane northwind.',
          'A fourth sentence never shows.',
        ]}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'About Lane' }));
    expect(await screen.findByText('A lane is a named line of work, like billing.')).toBeTruthy();
    expect(screen.queryByText('A fourth sentence never shows.')).toBeNull();
  });
});

describe('the page’s states (L6)', () => {
  it('has one empty state with the actions that start things', () => {
    render(
      <PageEmpty
        icon={MessagesSquare}
        title="No messages yet"
        actions={
          <>
            <button type="button">Watch an account…</button>
            <button type="button">Make a workflow…</button>
          </>
        }
      />,
    );
    expect(screen.getByRole('heading', { name: 'No messages yet' })).toBeTruthy();
    expect(screen.getAllByRole('button')).toHaveLength(2);
  });

  it('has one error state with Try again', () => {
    const retry = vi.fn();
    render(<PageError title="Workflows couldn’t be read" reason="The event service didn’t answer." onRetry={retry} />);
    expect(screen.getByRole('alert').textContent).toContain('The event service didn’t answer.');
    fireEvent.click(screen.getByRole('button', { name: COPY.tryAgain }));
    expect(retry).toHaveBeenCalledOnce();
  });

  it('stands skeletons in the shape of the rows and the item, each said once as loading', () => {
    render(
      <>
        <RowsSkeleton rows={5} />
        <DetailSkeleton />
      </>,
    );
    expect(screen.getAllByRole('status')).toHaveLength(2);
    const rows = document.querySelector('[data-slot="rows-skeleton"]') as HTMLElement;
    expect(rows.children).toHaveLength(5);
  });
});

describe('the journey shell (J1)', () => {
  it('says the step, ticks the steps done with Change, and shows only the open question', () => {
    const change = vi.fn();
    render(
      <JourneyShell
        open
        onOpenChange={() => undefined}
        title="Change the name agents sign with"
        step={2}
        of={2}
        done={[{ id: 'name', label: 'Name', value: 'Ana E.', onChange: change }]}
        actions={<button type="button">Approve</button>}
      >
        <p>Approve: agents sign as “Ana E. (agent)”</p>
      </JourneyShell>,
    );
    expect(screen.getByText(JOURNEY_COPY.step(2, 2))).toBeTruthy();
    expect(screen.getByText('Name: Ana E.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: JOURNEY_COPY.changeStep('Name') }));
    expect(change).toHaveBeenCalledOnce();
  });

  it('ends where the thing now lives', () => {
    render(
      <JourneyShell
        open
        onOpenChange={() => undefined}
        title="Connect Linear · Acme Studio"
        step={3}
        of={3}
        end={<p>Linear is connected.</p>}
      >
        <p>Paste a Linear key</p>
      </JourneyShell>,
    );
    expect(screen.getByText('Linear is connected.')).toBeTruthy();
    expect(screen.queryByText('Paste a Linear key')).toBeNull();
    expect(screen.queryByText(JOURNEY_COPY.step(3, 3))).toBeNull();
  });
});

describe('the approve card (J2)', () => {
  it('says what changes in plain lines, folds the exact change, and ends Cancel · Approve', () => {
    const approve = vi.fn();
    const cancel = vi.fn();
    render(
      <ApproveCard
        what="stop updates on this Mac"
        lines={[{ term: 'Updates', value: 'Every 14 days', after: 'Never' }]}
        exact="updates: every-14-days → never"
        onCancel={cancel}
        onApprove={approve}
      />,
    );
    expect(screen.getByRole('heading', { name: 'Approve: stop updates on this Mac' })).toBeTruthy();
    const exact = document.querySelector('[data-slot="approve-exact"]') as HTMLDetailsElement;
    expect(exact.open).toBe(false);
    expect(exact.querySelector('summary')?.textContent).toBe(APPROVE_CARD_COPY.exact);
    const buttons = within(screen.getByRole('region', { name: /Approve:/ })).getAllByRole('button');
    expect(buttons.map((button) => button.textContent)).toEqual(['Cancel', 'Approve']);
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(approve).toHaveBeenCalledOnce();
  });

  it('says what agents could then do, as plain lines', () => {
    render(
      <ApproveCard
        what="add billing-tool to Claude Code"
        agentsCould={['read and search mail in ana@acme.example', 'work through the Queue']}
        onCancel={() => undefined}
        onApprove={() => undefined}
        approveLabel="Approve and add"
      />,
    );
    expect(screen.getByText(APPROVE_CARD_COPY.agentsCould)).toBeTruthy();
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
  });

  it('waits for the tick when a question comes first', () => {
    render(
      <ApproveCard
        what="send this reply"
        question={{
          line: 'This session is working on Northwind, but the reply would go from ana@acme.example.',
          tick: 'Send it from ana@acme.example anyway',
        }}
        onCancel={() => undefined}
        onApprove={() => undefined}
      />,
    );
    const approve = screen.getByRole('button', { name: 'Approve' }) as HTMLButtonElement;
    expect(approve.disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Send it from ana@acme.example anyway' }));
    expect(approve.disabled).toBe(false);
  });
});

describe('the session area (L5a)', () => {
  const lines: SessionLine[] = Array.from({ length: 12 }, (_, index) => ({
    key: `l${index}`,
    kind: index % 2 === 0 ? 'did' : 'said',
    text: `Line ${index + 1}`,
  }));

  it('is one contained area with Open session at its top, showing the last few lines', () => {
    const open = vi.fn();
    render(
      <SessionArea
        who="Claude Code · ~/work/acme-site · lane david"
        state={{ tone: 'accent', words: 'Working' }}
        lines={lines}
        working
        total={lines.length}
        onShowAll={() => undefined}
        onOpen={open}
      />,
    );
    const area = screen.getByRole('region', { name: SESSION_AREA_COPY.label });
    expect(area.className).toContain('rounded-surface');
    expect(within(area).getAllByRole('listitem')).toHaveLength(SESSION_AREA_FEW);
    expect(within(area).getByText('Line 12')).toBeTruthy();
    expect(within(area).queryByText('Line 1')).toBeNull();
    fireEvent.click(within(area).getByRole('button', { name: SESSION_AREA_COPY.open }));
    expect(open).toHaveBeenCalledOnce();
    expect(within(area).getByText(SESSION_AREA_COPY.showAll(12))).toBeTruthy();
  });

  it('says so when no session has it', () => {
    render(
      <SessionArea
        empty="No session yet · waiting in lane crew"
        actions={<button type="button">Give to a session…</button>}
      />,
    );
    expect(screen.getByText('No session yet · waiting in lane crew')).toBeTruthy();
    expect(screen.queryByRole('button', { name: SESSION_AREA_COPY.open })).toBeNull();
  });
});
