import { fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { LIST_DETAIL_COPY, ListDetail, ListTree, type ListTreeItem } from '../components/ListDetail.tsx';
import { ScreenParts } from '../components/ScreenParts.tsx';
import { WorkspaceHost } from '../components/Workspace.tsx';
import { readPaneWidth } from '../workflows/pane-widths.ts';

/*
 * A list and its detail side by side (the owner, 2026-11-13): the list a column of its own after the screen's rail, the
 * item opened beside it in the page; one at a time outside the shell. Made-up names only.
 */

afterEach(() => {
  window.localStorage.clear();
});

const ITEMS: readonly ListTreeItem[] = [
  {
    key: 'thread:sam',
    name: 'Sam',
    row: <span>Sam</span>,
    kids: [
      { key: 'exchange:1', name: 'Monday', row: <span>Monday</span>, kids: [{ key: 'm:1', name: 'Hi', row: 'Hi' }] },
    ],
  },
  { key: 'm:2', name: 'Lone note', row: <span>Lone note</span> },
];

function Lists({ inShell }: { inShell: boolean }) {
  const [open, setOpen] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const body = (
    <ScreenParts
      label="Places"
      groups={[{ parts: [{ id: 'all', name: 'All' }] }]}
      current="all"
      onPick={() => {}}
      loading
    >
      <ListDetail
        label="Notes"
        header={<input aria-label="Search notes" />}
        detail={open === null ? null : <p>Opened {open}</p>}
        placeholder={<p>Pick a note</p>}
        onBack={() => setOpen(null)}
      >
        <ListTree
          label="Notes"
          items={ITEMS}
          open={open}
          expanded={expanded}
          onOpen={setOpen}
          onToggle={(key) =>
            setExpanded((before) => {
              const next = new Set(before);
              if (next.has(key)) next.delete(key);
              else next.add(key);
              return next;
            })
          }
        />
      </ListDetail>
    </ScreenParts>
  );
  return inShell ? <WorkspaceHost>{body}</WorkspaceHost> : body;
}

describe('a list and its detail', () => {
  it('in the shell: the list is its own column after the rail, and what opens shows beside it', () => {
    render(<Lists inShell />);
    const column = document.querySelector('[data-slot="screen-list"]') as HTMLElement;
    const list = within(column).getByRole('region', { name: 'Notes' });
    expect(within(list).getByRole('textbox', { name: 'Search notes' })).toBeTruthy();
    expect(screen.getByText('Pick a note')).toBeTruthy();
    expect(column.contains(screen.getByText('Pick a note'))).toBe(false);
    // The rail draws placeholder rows while more parts are read.
    const rail = document.querySelector('[data-slot="screen-rail"]') as HTMLElement;
    expect(within(rail).getByRole('status').getAttribute('data-slot')).toBe('rail-loading');

    // A thread's kids show under it; opening one marks it, and the list stays.
    const tree = within(list).getByRole('tree', { name: 'Notes' });
    fireEvent.click(within(tree).getByRole('button', { name: LIST_DETAIL_COPY.expand('Sam') }));
    fireEvent.click(within(tree).getByRole('button', { name: LIST_DETAIL_COPY.expand('Monday') }));
    fireEvent.click(within(tree).getByRole('button', { name: 'Hi' }));
    expect(screen.getByText('Opened m:1')).toBeTruthy();
    expect(screen.queryByText('Pick a note')).toBeNull();
    const opened = tree.querySelector('[data-tree-key="m:1"]') as HTMLElement;
    expect(opened.getAttribute('aria-selected')).toBe('true');
    expect(opened.getAttribute('aria-level')).toBe('3');
    expect(within(tree).getByRole('button', { name: 'Hi' }).getAttribute('aria-current')).toBe('true');
    expect(column.contains(tree)).toBe(true);

    // Its width is the person's to drag, kept for every list screen.
    const seam = within(column).getByRole('separator', { name: LIST_DETAIL_COPY.resize('Notes') });
    fireEvent.keyDown(seam, { key: 'ArrowRight' });
    expect(readPaneWidth('list')).toBeGreaterThan(0);
  });

  it('outside the shell: one at a time, with a way back to the list', () => {
    render(<Lists inShell={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Lone note' }));
    expect(screen.getByText('Opened m:2')).toBeTruthy();
    expect(screen.queryByRole('tree')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: LIST_DETAIL_COPY.back }));
    expect(screen.getByRole('tree', { name: 'Notes' })).toBeTruthy();
  });
});
