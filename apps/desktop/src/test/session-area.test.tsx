import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SESSION_AREA_COPY,
  SESSION_AREA_ENDED_FEW,
  SessionArea,
  type SessionLine,
} from '../components/SessionArea.tsx';
import { readRelayEvents, readSessionLines, readTranscript, relaySessionFor } from '../session-reads.ts';

/*
 * The session area's states (screens rework design §10, L5a; board `active-work.html`) and how the app reads a session
 * read's answer: only closed words and our own keys, and a text only when it is the CLI's envelope.
 */

afterEach(cleanup);

const lines: SessionLine[] = Array.from({ length: 8 }, (_, index) => ({
  key: `l${index}`,
  kind: index === 0 ? 'asked' : index % 2 === 1 ? 'did' : 'said',
  text: `Line ${index + 1}`,
  running: index === 7,
}));

describe('the session area', () => {
  it('while its lines are read: placeholders, and no Live', () => {
    render(<SessionArea who="Claude Code" state={{ tone: 'accent', words: 'Working' }} working loading lines={[]} />);
    const area = screen.getByRole('region', { name: SESSION_AREA_COPY.label });
    expect(within(area).getByRole('status', { name: SESSION_AREA_COPY.reading })).toBeTruthy();
    expect(within(area).queryByText(SESSION_AREA_COPY.live)).toBeNull();
  });

  it('a read that failed says so in one line, with Try again', () => {
    const retry = vi.fn();
    render(
      <SessionArea
        who="Claude Code"
        working
        lines={lines}
        failed={{ message: 'the relay could not be reached', onRetry: retry }}
      />,
    );
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain(SESSION_AREA_COPY.unread);
    expect(alert.textContent).toContain('the relay could not be reached');
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(retry).toHaveBeenCalledOnce();
    expect(screen.queryByText('Line 8')).toBeNull();
    expect(screen.queryByText(SESSION_AREA_COPY.live)).toBeNull();
  });

  it('once ended: when and what it said last first, then its last three lines, and nothing running', () => {
    render(
      <SessionArea
        who="Claude Code"
        state={{ tone: 'neutral', words: 'Ended' }}
        lines={lines}
        total={lines.length}
        onShowAll={() => undefined}
        ended="Ended 3:09 AM · “Drafted the reply”"
      />,
    );
    const items = screen.getAllByRole('listitem');
    expect(items[0]?.dataset.kind).toBe('ended');
    expect(items[0]?.textContent).toBe('Ended 3:09 AM · “Drafted the reply”');
    expect(items).toHaveLength(SESSION_AREA_ENDED_FEW + 1);
    expect(items.some((item) => item.dataset.running !== undefined)).toBe(false);
    expect(screen.getByText(SESSION_AREA_COPY.showAll(8))).toBeTruthy();
  });

  it('what it was asked after ›, what it said, what it ran after a dot — the running one only while it works', () => {
    render(<SessionArea who="Claude Code" working lines={lines.slice(-3)} />);
    const items = screen.getAllByRole('listitem');
    expect(items.map((item) => item.dataset.kind)).toEqual(['did', 'said', 'did']);
    expect(items[2]?.dataset.running).toBe('');
    expect(within(screen.getByRole('region')).getByText(SESSION_AREA_COPY.live)).toBeTruthy();
  });
});

describe('reading a session read’s answer', () => {
  const envelope = (text: string) =>
    `<untrusted-content boundary="b0" field="session-said">\n${text}\n</untrusted-content boundary="b0">`;

  it('keeps closed words and the reader’s keys, and a text only when it is an envelope', () => {
    expect(
      readSessionLines([
        { key: 'said-1', at: '2026-11-16T03:00:00.000Z', kind: 'said', text: envelope('Hello') },
        { key: 'did-2', at: null, kind: 'did', verb: 'ran', text: '<b>bare</b>', running: true },
        { key: 'x-3', at: null, kind: 'shouted', text: envelope('no') },
        { key: '<script>', at: null, kind: 'said', text: envelope('no') },
        { key: 'did-4', at: null, kind: 'did', verb: 'deleted-everything', failed: 'yes' },
      ]),
    ).toEqual([
      {
        key: 'said-1',
        at: Date.parse('2026-11-16T03:00:00.000Z'),
        kind: 'said',
        verb: null,
        text: envelope('Hello'),
        partial: false,
        failed: false,
        running: false,
        outcome: null,
      },
      {
        key: 'did-2',
        at: null,
        kind: 'did',
        verb: 'ran',
        text: null,
        partial: false,
        failed: false,
        running: true,
        outcome: null,
      },
      {
        key: 'did-4',
        at: null,
        kind: 'did',
        verb: null,
        text: null,
        partial: false,
        failed: false,
        running: false,
        outcome: null,
      },
    ]);
    expect(readSessionLines('nope')).toBeNull();
  });

  it('finds the relay session by the Claude Code session id, and opens only a Claude Code link a transcript gave', () => {
    const id = '0f8b6c2e-4d1a-4b7e-9c3f-2a5d8e1f6b70';
    const relay = 'sess_0f8fad5b-d9cb-469f-a165-70867728950e';
    expect(relaySessionFor({ sessions: [{ session: relay, nativeSession: id }] }, id.toUpperCase())).toBe(relay);
    expect(relaySessionFor({ sessions: [{ session: '../x', nativeSession: id }] }, id)).toBeNull();
    expect(relaySessionFor({ sessions: [{ session: relay, nativeSession: 'other' }] }, id)).toBeNull();
    expect(readTranscript({ found: false, lines: [] })).toBeNull();
    expect(readTranscript({ found: true, lines: [], open: 'https://example.com/' })?.open).toBeNull();
    expect(readTranscript({ found: true, lines: [], open: 'claude-cli://open?cwd=%2Fx&q=y' })?.open).toBe(
      'claude-cli://open?cwd=%2Fx&q=y',
    );
    const events = readRelayEvents({
      session: { state: 'busy', provider: 'claude' },
      turn: null,
      lines: [],
      partial: false,
    });
    expect(events?.busy).toBe(true);
    expect(events?.open).toBeNull();
  });
});
