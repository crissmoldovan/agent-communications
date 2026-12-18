/*
 * People by name, not by Slack id (owner feedback 2026-10-30): Describe it's draft said "Check whether /author/userId is
 * 'U0EXAMPLE1'", and the cases it suggested "From U0EXAMPLE1 in D0EXAMPLE1". The names are the People list's.
 */
import { act, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { BridgeProvider } from '../bridge-context.tsx';
import { AppDataProvider } from '../data.tsx';
import type { Call } from '../ipc.ts';
import {
  namedId,
  PeopleNamesContext,
  PeopleNamesProvider,
  PersonOr,
  PlaceOr,
  peopleNames,
  personName,
  placeWords,
  SenderOr,
  SLACK_NAMES_DEBOUNCE_MS,
  slackPeopleNames,
  withSlackNames,
} from '../people-names.tsx';
import type { JsonObject } from '../rule-editor/model.ts';
import { StepWords } from '../screens/workflows/StepWords.tsx';
import { partsText, stepSentence } from '../workflows/canvas.ts';
import { createFakeBridge, type FakeBridge, type Fixture } from './fake-bridge.ts';
import { REMINDERS } from './workflow-bridge.ts';

const PEOPLE = {
  people: [
    {
      id: 'p1',
      linked: false,
      label: null,
      name: 'Mira D.',
      handles: [
        { handle: 'slack:T0EXAMPLE/U0EXAMPLE1', name: 'Mira Dale' },
        { handle: 'email:david@example.com', name: 'Mira' },
      ],
      count: 4,
      lastAt: null,
    },
    {
      id: 'p2',
      linked: true,
      label: 'Sam (ops)',
      name: 'Sam',
      handles: [{ handle: 'slack:T0EXAMPLE/U0EXAMPLE2', name: 'sam' }],
      count: 1,
      lastAt: null,
    },
  ],
};

describe('people by name', () => {
  it("names each Slack user by the person's own label, else the name they wrote under; an address is not a Slack id", () => {
    const names = peopleNames(PEOPLE);
    expect(personName(names, 'U0EXAMPLE1')).toBe('Mira Dale');
    expect(personName(names, 'U0EXAMPLE2')).toBe('Sam (ops)');
    expect(personName(names, 'mira@example.com')).toBeNull();
    // An id the People list does not hold, or anything that is not a Slack id, stays as it is.
    expect(personName(names, 'U0NOBODY00')).toBeNull();
    expect(personName(names, 'deploy')).toBeNull();
    // A list it cannot read names no one.
    expect(peopleNames({ nope: true }).size).toBe(0);
  });

  it('a direct message is said in words; a channel stays as written', () => {
    expect(placeWords('D0EXAMPLE1')).toBe('a direct message');
    expect(placeWords('#deploys')).toBe('#deploys');
    expect(placeWords('C0123ABCD')).toBe('C0123ABCD');
  });

  it('a condition on who wrote it says the field in words, not its pointer', () => {
    const document = JSON.parse(JSON.stringify(REMINDERS)) as JsonObject & {
      flow: { start: string; steps: Record<string, unknown> };
    };
    document.flow.steps['from-mira'] = {
      kind: 'condition',
      when: { path: '/fields/author/userId', op: 'equals', value: 'U0EXAMPLE1' },
      next: { yes: document.flow.start, no: document.flow.start },
    };
    const parts = stepSentence(document, 'from-mira');
    expect(partsText(parts)).not.toContain('/author/userId');
    // A field the catalogue gives no label (the owner's Slack draft said "/author/userId") is named in words here.
    document.flow.steps['by-user'] = {
      kind: 'condition',
      when: { path: '/fields/user', op: 'equals', value: 'U0EXAMPLE1' },
      next: { yes: document.flow.start, no: document.flow.start },
    };
    expect(partsText(stepSentence(document, 'by-user'))).toContain('who wrote it');
    expect(partsText(stepSentence(document, 'by-user'))).not.toContain('/user');
    // Drawn without the People list (no provider), the id stays an id: nothing is guessed.
    render(<StepWords parts={parts} names={new Map()} />);
    expect(screen.getByText(/U0EXAMPLE1/)).toBeTruthy();
  });
});
describe('a case names its Slack sender and place by name (owner feedback 2026-11-06)', () => {
  const plain = (text: string): ReactNode => <span data-part="case-words">{text}</span>;
  const withPeople = (node: ReactNode) => (
    <PeopleNamesContext.Provider value={peopleNames(PEOPLE)}>{node}</PeopleNamesContext.Provider>
  );

  it('reads `Name <id>` as the name and the id; an address or a bare word is not one', () => {
    expect(namedId('Mira <U0EXAMPLE1>')).toEqual({ name: 'Mira', id: 'U0EXAMPLE1' });
    expect(namedId('#deploys <C0EXAMPLE1>')).toEqual({ name: '#deploys', id: 'C0EXAMPLE1' });
    expect(namedId('<D0EXAMPLE1>')).toEqual({ name: null, id: 'D0EXAMPLE1' });
    expect(namedId('Mira <mira@example.com>')).toBeNull();
    expect(namedId('Mira')).toBeNull();
  });

  it("says the People list's name for the id, the case's words on hover, and never the id", () => {
    render(withPeople(<SenderOr text="Mira <U0EXAMPLE1>" render={plain} />));
    const person = screen.getByText('Mira Dale');
    expect(person.closest('[data-part="person"]')?.getAttribute('title')).toBe('Mira <U0EXAMPLE1>');
    expect(screen.queryByText(/U0EXAMPLE1/)).toBeNull();
  });

  it('says the name the case gave where the People list does not know the id (Search off)', () => {
    render(<SenderOr text="Mira <U0EXAMPLE1>" render={plain} />);
    expect(screen.getByText('Mira').closest('[data-part="person"]')?.getAttribute('title')).toBe('Mira <U0EXAMPLE1>');
    expect(screen.queryByText(/U0EXAMPLE1/)).toBeNull();
  });

  it('keeps an address, and an id no one named, as written', () => {
    const { unmount } = render(<SenderOr text="Mira <mira@example.com>" render={plain} />);
    expect(screen.getByText('Mira <mira@example.com>')).toBeTruthy();
    unmount();
    render(<SenderOr text="U0NOBODY00" render={plain} />);
    expect(screen.getByText('U0NOBODY00')).toBeTruthy();
  });

  it("says a place by its channel name, or as a direct message, the case's words on hover", () => {
    const { unmount } = render(<PlaceOr text="#deploys <C0EXAMPLE1>" render={plain} />);
    expect(screen.getByText('#deploys').closest('[title]')?.getAttribute('title')).toBe('#deploys <C0EXAMPLE1>');
    expect(screen.queryByText(/C0EXAMPLE1/)).toBeNull();
    unmount();
    const second = render(<PlaceOr text="<D0EXAMPLE1>" render={plain} />);
    expect(screen.getByText('a direct message')).toBeTruthy();
    second.unmount();
    render(<PlaceOr text="#deploys" render={plain} />);
    expect(screen.getByText('#deploys')).toBeTruthy();
  });
});

/*
 * Names straight from Slack (owner feedback 2026-11-06, approved): with Search off the People list names nobody, so the
 * provider asks Slack's `people --ids` for the ids shown under it, once, and keeps the answers in memory only.
 */
describe('names straight from Slack', () => {
  /** A condition on who wrote it, as a workflow's step says it: `value` is the id it compares with. */
  function condition(value: string) {
    const document = JSON.parse(JSON.stringify(REMINDERS)) as JsonObject & {
      flow: { start: string; steps: Record<string, unknown> };
    };
    document.flow.steps['by-user'] = {
      kind: 'condition',
      when: { path: '/fields/user', op: 'equals', value },
      next: { yes: document.flow.start, no: document.flow.start },
    };
    return stepSentence(document, 'by-user');
  }

  const plain = (text: string): ReactNode => <span data-part="case-words">{text}</span>;

  /** Slack's `people --ids --json` for the ids asked, from these made-up people; anyone else is left out, as Slack does. */
  const slackKnows =
    (people: Record<string, Record<string, unknown>>): Fixture =>
    (call: Call) => ({
      people: (call as Extract<Call, { kind: 'slackPeople' }>).ids.flatMap((id) =>
        people[id] === undefined ? [] : [{ id, isBot: false, deleted: false, isStranger: false, ...people[id] }],
      ),
      complete: true,
    });

  const field = (text: string) => ({ text, truncated: false, tokensNeutralised: 0 });

  const SLACK = {
    U0EXAMPLE1: { displayName: field('Mira Dale'), realName: field('Mira D.') },
    U0EXAMPLE2: { realName: field('Sam Ortiz') },
  };

  function under(bridge: FakeBridge, node: ReactNode) {
    return render(
      <BridgeProvider bridge={bridge}>
        <AppDataProvider>
          <PeopleNamesProvider>{node}</PeopleNamesProvider>
        </AppDataProvider>
      </BridgeProvider>,
    );
  }

  const asked = (bridge: FakeBridge) =>
    bridge.calls.flatMap((call) =>
      call.command === 'cli' && (call.args as Call).kind === 'slackPeople'
        ? [call.args as Extract<Call, { kind: 'slackPeople' }>]
        : [],
    );

  /** Long enough for the provider's short wait, and its calls, to have been made. */
  const settle = () =>
    act(async () => {
      await new Promise((done) => setTimeout(done, SLACK_NAMES_DEBOUNCE_MS * 5));
    });

  it("asks Slack once for the ids shown, and says them by name in a workflow's condition and a case's sender", async () => {
    const bridge = createFakeBridge({}, { slackPeople: slackKnows(SLACK) });
    const view = under(
      bridge,
      <>
        <StepWords parts={condition('U0EXAMPLE1')} names={new Map()} />
        <SenderOr text="Sam <U0EXAMPLE2>" render={plain} />
      </>,
    );
    // Slack's display name, over its real name and the id; its real name where it gave no display name, over the
    // name the case gave.
    const mira = await screen.findByText('Mira Dale');
    expect(mira.closest('[data-part="person"]')?.getAttribute('title')).toBe('U0EXAMPLE1');
    const sam = await screen.findByText('Sam Ortiz');
    expect(sam.closest('[data-part="person"]')?.getAttribute('title')).toBe('Sam <U0EXAMPLE2>');
    expect(view.container.textContent).not.toMatch(/U0EXAMPLE[12]|Mira D\.|^Sam$/u);
    // One call, for both ids, to the workspace the app knows (`workspace list`'s alias).
    expect(asked(bridge)).toEqual([
      { kind: 'slackPeople', workspace: 'example/slack', ids: ['U0EXAMPLE1', 'U0EXAMPLE2'] },
    ]);

    // Kept for the app's session: shown again, nothing is asked again.
    view.unmount();
    under(bridge, <StepWords parts={condition('U0EXAMPLE1')} names={new Map()} />);
    expect(await screen.findByText('Mira Dale')).toBeTruthy();
    await settle();
    expect(asked(bridge)).toHaveLength(1);
  });

  it('an id no workspace knows stays an id, and is never asked about again', async () => {
    const bridge = createFakeBridge({}, { slackPeople: slackKnows(SLACK) });
    const view = under(bridge, <PersonOr text="U0NOBODY00" fallback={<span>U0NOBODY00</span>} />);
    await waitFor(() => expect(asked(bridge)).toHaveLength(1));
    await settle();
    expect(screen.getByText('U0NOBODY00')).toBeTruthy();
    expect(view.container.querySelector('[data-part="person"]')).toBeNull();
    view.unmount();
    under(bridge, <PersonOr text="U0NOBODY00" fallback={<span>U0NOBODY00</span>} />);
    await settle();
    expect(screen.getByText('U0NOBODY00')).toBeTruthy();
    expect(asked(bridge)).toHaveLength(1);
  });

  it('asks nothing when nothing shown is a Slack user id', async () => {
    const bridge = createFakeBridge({}, { slackPeople: slackKnows(SLACK) });
    under(
      bridge,
      <>
        <StepWords parts={condition('deploy')} names={new Map()} />
        <SenderOr text="Mira <mira@example.com>" render={plain} />
        <PersonOr text="C0EXAMPLE1" fallback={<span>C0EXAMPLE1</span>} />
      </>,
    );
    await settle();
    expect(asked(bridge)).toEqual([]);
    // Not even the workspaces: there was nothing to ask them.
    expect(bridge.calls.filter((call) => call.command === 'cli' && (call.args as Call).kind === 'accounts')).toEqual(
      [],
    );
  });

  it("the People list's name wins over Slack's, and an id it names is not asked about", async () => {
    const bridge = createFakeBridge(
      {},
      {
        searchPeople: PEOPLE,
        slackPeople: slackKnows({ ...SLACK, U0EXAMPLE1: { displayName: field('mira-from-slack') } }),
      },
    );
    const view = under(
      bridge,
      <>
        <PersonOr text="U0EXAMPLE1" fallback={<span>U0EXAMPLE1</span>} />
        <PersonOr text="U0EXAMPLE2" fallback={<span>U0EXAMPLE2</span>} />
      </>,
    );
    // U0EXAMPLE2 is Sam (ops) in the People list as well: only an id it does not name would be asked.
    expect(await screen.findByText('Mira Dale')).toBeTruthy();
    expect(await screen.findByText('Sam (ops)')).toBeTruthy();
    await settle();
    expect(view.container.textContent).not.toContain('mira-from-slack');
    expect(asked(bridge)).toEqual([]);

    // An id the People list does not name is asked about alone, and Slack's name shown for it.
    view.unmount();
    under(
      bridge,
      <>
        <PersonOr text="U0EXAMPLE1" fallback={<span>U0EXAMPLE1</span>} />
        <PersonOr text="U0EXAMPLE3" fallback={<span>U0EXAMPLE3</span>} />
      </>,
    );
    await waitFor(() => expect(asked(bridge)).toHaveLength(1));
    expect(asked(bridge)[0]?.ids).toEqual(['U0EXAMPLE3']);
    // Where both name an id, as when Slack answered before the People list did, the People list's is said.
    const both = withSlackNames(
      peopleNames(PEOPLE),
      new Map([
        ['U0EXAMPLE1', 'mira-from-slack'],
        ['U0EXAMPLE3', 'Ana'],
      ]),
    );
    expect(personName(both, 'U0EXAMPLE1')).toBe('Mira Dale');
    expect(personName(both, 'U0EXAMPLE3')).toBe('Ana');
  });

  it('a name with markup in it is shown as the text it is, never as markup', async () => {
    const hostile = '<img src=x onerror="alert(1)"><b>Ana</b>';
    const bridge = createFakeBridge({}, { slackPeople: slackKnows({ U0EXAMPLE4: { displayName: field(hostile) } }) });
    const view = under(bridge, <SenderOr text="Ana <U0EXAMPLE4>" render={plain} />);
    const shown = await screen.findByText(hostile);
    expect(shown.closest('[data-part="person"]')).not.toBeNull();
    expect(view.container.querySelector('img, b')).toBeNull();
  });

  it("reads the CLI's people defensively: a field's text or a bare string, an envelope unwrapped, only ids asked", () => {
    const enveloped =
      '<untrusted-content boundary="b0" field="displayName">\nMira Dale\n</untrusted-content boundary="b0">';
    const names = slackPeopleNames(
      {
        people: [
          { id: 'U0EXAMPLE1', displayName: { text: enveloped } },
          { id: 'U0EXAMPLE2', displayName: { text: '   ' }, realName: 'Sam Ortiz' },
          { id: 'U0EXAMPLE3', displayName: { text: 'Not asked' } },
          { id: 'U0EXAMPLE5', displayName: 7, realName: null },
          { id: 7, displayName: { text: 'No id' } },
          'nobody',
        ],
      },
      new Set(['U0EXAMPLE1', 'U0EXAMPLE2', 'U0EXAMPLE5', '7']),
    );
    expect([...names]).toEqual([
      ['U0EXAMPLE1', 'Mira Dale'],
      ['U0EXAMPLE2', 'Sam Ortiz'],
    ]);
    expect(slackPeopleNames({ nope: true }, new Set(['U0EXAMPLE1'])).size).toBe(0);
    expect(slackPeopleNames(null, new Set(['U0EXAMPLE1'])).size).toBe(0);
  });
});
