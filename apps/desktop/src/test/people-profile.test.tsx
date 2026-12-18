/*
 * A person's page as a profile (discover people design §7; board `people-discover.html`, `#profile`, `#profile-aka`,
 * `#profile-separate`, `#profile-join`, `#profile-menu`): identities by provider with where each was seen, Also known as,
 * Join with… and Separate, and the pairs kept apart with Forget — from core's `search person` in its 0.37.0 shape, and
 * from an older core's handles alone. Every name, address and id is made up; nothing reaches a CLI.
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { Call, CliResult, Installation } from '../ipc.ts';
import { PEOPLE_COPY } from '../screens/search/copy.ts';
import { PEOPLE_LIST_COPY } from '../screens/search/People.tsx';
import { PROFILE_COPY } from '../screens/search/ProfileParts.tsx';
import { TENANT_VIEW_KEY } from '../tenants.ts';
import { createFakeBridge, EXAMPLE_INSTALLATION, type FakeBridge, failed, ok } from './fake-bridge.ts';
import statusOn from './fixtures/search-status.on.json';
import { renderApp } from './render.tsx';

const SLOW = { timeout: 60_000 };
const MAILBOX = 'ibx_ACMEMAIL00000001';
const SLACK_ACCOUNT = 'acc_ACMESLACK0000001';
const LINEAR_ID = 'lnc_acmelinear000001';
const ORG = '0e1f2a3b-4c5d-4e6f-8a9b-0c1d2e3f4a5b';
const DANA_LINEAR = '11111111-2222-4333-8444-555555555555';
const DANA = 'p_0DANA000000000000000000000';
const NOOR = 'p_0N00R000000000000000000000';
const IDS = /U0DANA|T0ACME|0e1f2a3b|11111111-|lnc_|ibx_|acc_|p_0/;

let boundary = 0;
const env = (text: string) => {
  boundary += 1;
  return `<untrusted-content boundary="P${boundary}" field="from-name">\n${text}\n</untrusted-content boundary="P${boundary}">`;
};

const HANDLES = [
  { handle: 'email:dana.reyes@harbor.example', name: env('D. Reyes') },
  { handle: 'email:dana.reyes@pinemail.example', name: null },
  { handle: 'slack:T0ACME/U0DANA', name: env('Dana') },
  { handle: `linear:${ORG}/${DANA_LINEAR}`, name: env('Dana Reyes') },
];

const PERSON = {
  id: DANA,
  linked: true,
  label: 'Dana Reyes',
  name: env('Dana Reyes'),
  handles: HANDLES,
  count: 9,
  lastAt: 1792928400000,
  accounts: [MAILBOX],
  places: [MAILBOX, SLACK_ACCOUNT, LINEAR_ID],
  sourceIds: [],
  identities: [
    {
      handle: HANDLES[0]?.handle,
      provider: 'mail',
      workspace: null,
      name: HANDLES[0]?.name,
      seenIn: [{ place: MAILBOX, count: 9, lastAt: 1792928400000 }],
    },
    {
      handle: HANDLES[1]?.handle,
      provider: 'mail',
      workspace: null,
      name: null,
      seenIn: [{ place: MAILBOX, count: 2, lastAt: null }],
    },
    {
      handle: HANDLES[2]?.handle,
      provider: 'slack',
      workspace: 'T0ACME',
      name: HANDLES[2]?.name,
      seenIn: [{ place: SLACK_ACCOUNT, count: 3, lastAt: null }],
    },
    {
      handle: HANDLES[3]?.handle,
      provider: 'linear',
      workspace: ORG,
      name: HANDLES[3]?.name,
      seenIn: [{ place: LINEAR_ID, count: 2, lastAt: null }],
    },
  ],
  aka: [
    { name: env('Dana'), from: 'slack', hidden: false },
    { name: env('Dana Reyes'), from: 'linear', hidden: false },
    { name: env('D. Reyes'), from: 'mail', hidden: false },
    { name: env('Dee'), from: 'slack', hidden: true },
    { name: 'Dana R.', from: 'you', hidden: false },
  ],
  // Shown as an answer shows an odd handle, enveloped; matched and forgotten by the keys core stores.
  apart: [
    {
      a: env('email:dana.reyes@harbor.example'),
      b: 'email:kofi@pinemail.example',
      aKey: 'email:dana.reyes@harbor.example',
      bKey: 'email:kofi@pinemail.example',
      why: 'not-them',
      at: 1792928400000,
    },
  ],
};

const NOOR_LISTED = {
  id: NOOR,
  linked: false,
  label: null,
  name: env('Noor Hale'),
  handles: [{ handle: 'email:noor@harbor.example', name: env('Noor Hale') }],
  count: 3,
  lastAt: 1792900000000,
  accounts: [MAILBOX],
  places: [MAILBOX],
  aka: ['Noor'],
  sourceIds: [],
};

function profileBridge(
  version = '0.37.0',
  answers: Partial<Record<Call['kind'], (call: Call) => CliResult | Promise<CliResult>>> = {},
): FakeBridge {
  const installation: Installation = { ...EXAMPLE_INSTALLATION, version };
  const { identities: _identities, aka: _aka, apart: _apart, places: _places, ...older } = PERSON;
  const person = version === '0.37.0' ? PERSON : older;
  const fixtures = {
    version,
    tenantsList: [],
    searchStatus: statusOn,
    searchPeople: { people: [{ ...PERSON, aka: ['Dana', 'Dana Reyes', 'D. Reyes', 'Dana R.'] }, NOOR_LISTED] },
    searchPerson: { person, messages: [], more: false },
    searchIndex: { ran: true, busy: false, taken: 0, embedded: 0, pending: 0, pruned: 0, model: null, stopped: false },
    approvalsFinished: [],
    searchAka: (call: Call) => ({ person: (call as Extract<Call, { kind: 'searchAka' }>).personId, aka: PERSON.aka }),
    searchApart: { pairs: [] },
    searchUnlink: { handle: 'slack:T0ACME/U0DANA', person: 'p_0NEW0000000000000000000000', from: DANA },
    searchLink: { person: DANA, joined: NOOR, handles: [] },
    eventsLinearList: {
      connections: [{ id: LINEAR_ID, name: 'Acme', tenant: 'acme', organization: 'Acme', organizationId: ORG }],
    },
    accounts: (call: Call) =>
      (call as Extract<Call, { kind: 'accounts' }>).product === 'gmail'
        ? [{ alias: 'acme/gmail', id: MAILBOX, email: 'ana@acme.example' }]
        : (call as Extract<Call, { kind: 'accounts' }>).product === 'slack'
          ? [
              {
                alias: 'acme/slack',
                accountId: SLACK_ACCOUNT,
                workspaceId: 'T0ACME',
                workspaceName: 'Acme',
                mode: 'read',
                emails: true,
              },
            ]
          : [],
  };
  const base = createFakeBridge({ installation: async () => installation }, fixtures);
  return createFakeBridge(
    {
      installation: async () => installation,
      cli: async (call: Call) => (await answers[call.kind]?.(call)) ?? base.cli(call),
    },
    fixtures,
  );
}

const callsOf = <K extends Call['kind']>(bridge: FakeBridge, kind: K): Extract<Call, { kind: K }>[] =>
  bridge.calls
    .filter((call) => call.command === 'cli' && (call.args as Call).kind === kind)
    .map((call) => call.args as Extract<Call, { kind: K }>);

const page = (): HTMLElement => {
  const found = document.querySelector<HTMLElement>('[data-slot="person-page"]');
  if (found === null) throw new Error('no person page');
  return found;
};

/** People, with Dana's page open. */
async function openDana(bridge: FakeBridge): Promise<HTMLElement> {
  renderApp(bridge, { screen: 'people' });
  const row = await waitFor(() => {
    const found = document.querySelector<HTMLElement>(`li[data-person="${DANA}"]`);
    if (found === null) throw new Error('no Dana');
    return found;
  });
  fireEvent.click(within(row).getByRole('button'));
  await waitFor(() => expect(page().querySelectorAll('li[data-identity]').length).toBe(4));
  return page();
}

/** A promise that settles when the test says. */
function held(): { promise: Promise<void>; release: () => void } {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

afterEach(() => {
  cleanup();
  localStorage.clear();
});

/** Someone else who gave the same name: the same-name card asks about them. */
const DANA_TWO = {
  id: 'p_0DANA2000000000000000000000',
  linked: false,
  label: null,
  name: env('Dana Reyes'),
  handles: [{ handle: 'email:dana@elsewhere.example', name: env('Dana Reyes') }],
  count: 1,
  lastAt: 1792800000000,
  accounts: [MAILBOX],
  places: [MAILBOX],
  aka: [],
  sourceIds: [],
};
const LISTED = { people: [{ ...PERSON, aka: ['Dana', 'Dana Reyes', 'D. Reyes', 'Dana R.'] }, NOOR_LISTED] };

describe('a person is a profile (discover people design §7)', () => {
  it(
    'identities by provider (`#profile`): Mail, Slack, Linear, each where it was seen and how much; never an id',
    SLOW,
    async () => {
      const root = await openDana(profileBridge());
      const lines = [...root.querySelectorAll<HTMLElement>('li[data-identity]')];
      expect(lines.map((line) => line.getAttribute('data-identity'))).toEqual(['mail', 'mail', 'slack', 'linear']);
      expect(lines.map((line) => line.textContent)).toEqual([
        'Maildana.reyes@harbor.exampleana@acme.example · 9 messages',
        'dana.reyes@pinemail.exampleana@acme.example · 2 messages',
        'Slack@From outside: DanaAcme · 3 conversations',
        'LinearFrom outside: Dana ReyesAcme · 2 issues',
      ]);
      expect(root.textContent).not.toMatch(IDS);
      // The quiet line of handles, and Same person as… in ⋯, are gone: Identities and Join with… replace them.
      expect(root.querySelector('[data-slot="person-handles"]')).toBeNull();
      fireEvent.click(within(root).getByRole('button', { name: PEOPLE_LIST_COPY.more }));
      const items = (await screen.findAllByRole('menuitem')).map((item) => item.textContent);
      expect(items).toEqual([PEOPLE_LIST_COPY.keptApart(1), PEOPLE_LIST_COPY.copyId]);
      expect(document.body.textContent).not.toContain('Same person as…');
      expect(within(root).getByRole('button', { name: PROFILE_COPY.joinWith })).toBeTruthy();
    },
  );

  it(
    'Also known as (`#profile-aka`): a provider’s From outside, the person’s own plain; + Add; × hides or removes',
    SLOW,
    async () => {
      const bridge = profileBridge();
      const root = await openDana(bridge);
      const aka = root.querySelector<HTMLElement>('[data-slot="profile-aka"]') as HTMLElement;
      const chips = [...aka.querySelectorAll<HTMLElement>('[data-aka]')];
      // The hidden one is left out.
      expect(chips.map((chip) => chip.getAttribute('data-aka'))).toEqual(['slack', 'linear', 'mail', 'you']);
      expect(chips[0]?.querySelector('[data-slot="sender-words"]')).not.toBeNull();
      expect(chips[3]?.querySelector('[data-slot="sender-words"]')).toBeNull();
      // What it means is behind its ⓘ.
      expect(aka.textContent).not.toContain(PROFILE_COPY.akaInfo[0]);
      fireEvent.click(within(aka).getByRole('button', { name: PROFILE_COPY.akaAbout }));
      expect(await screen.findByText(PROFILE_COPY.akaInfo[0])).toBeTruthy();
      // + Add: the person's own name for them, checked as a label is.
      fireEvent.click(within(aka).getByRole('button', { name: PROFILE_COPY.add }));
      const field = within(aka).getByRole('textbox', { name: PROFILE_COPY.another });
      fireEvent.change(field, { target: { value: 'Da‮vid' } });
      fireEvent.click(within(aka).getByRole('button', { name: PROFILE_COPY.addName }));
      expect(await within(aka).findByText(PEOPLE_COPY.nameRefused)).toBeTruthy();
      expect(callsOf(bridge, 'searchAka')).toEqual([]);
      fireEvent.change(field, { target: { value: 'Dana from Harbor' } });
      fireEvent.click(within(aka).getByRole('button', { name: PROFILE_COPY.addName }));
      await waitFor(() =>
        expect(callsOf(bridge, 'searchAka')).toEqual([{ kind: 'searchAka', personId: DANA, add: 'Dana from Harbor' }]),
      );
      // ×: a provider's name is hidden, the person's own removed.
      fireEvent.click(await within(aka).findByRole('button', { name: PROFILE_COPY.remove('Dana') }));
      await waitFor(() =>
        expect(callsOf(bridge, 'searchAka').at(-1)).toEqual({ kind: 'searchAka', personId: DANA, hide: 'Dana' }),
      );
      fireEvent.click(await within(aka).findByRole('button', { name: PROFILE_COPY.remove('Dana R.') }));
      await waitFor(() =>
        expect(callsOf(bridge, 'searchAka').at(-1)).toEqual({ kind: 'searchAka', personId: DANA, remove: 'Dana R.' }),
      );
    },
  );

  it(
    'an identity’s ⋯ separates it at once (`#profile-separate`); Join with… joins someone else (`#profile-join`)',
    SLOW,
    async () => {
      const bridge = profileBridge();
      const root = await openDana(bridge);
      const slack = root.querySelector<HTMLElement>('li[data-identity="slack"]') as HTMLElement;
      fireEvent.click(within(slack).getByRole('button', { name: PROFILE_COPY.moreFor('@Dana') }));
      fireEvent.click(await screen.findByRole('menuitem', { name: PROFILE_COPY.separate }));
      await waitFor(() =>
        expect(callsOf(bridge, 'searchUnlink')).toEqual([{ kind: 'searchUnlink', handle: 'slack:T0ACME/U0DANA' }]),
      );
      expect(await within(page()).findByText(PEOPLE_COPY.separated)).toBeTruthy();
      fireEvent.click(within(page()).getByRole('button', { name: PROFILE_COPY.joinWith }));
      const list = await screen.findByRole('listbox', { name: PROFILE_COPY.joinWithLabel });
      fireEvent.change(screen.getByRole('textbox', { name: PROFILE_COPY.searchPeople }), { target: { value: 'noor' } });
      const options = within(list).getAllByRole('option');
      expect(options).toHaveLength(1);
      expect(options[0]?.textContent).not.toMatch(IDS);
      fireEvent.click(options[0] as HTMLElement);
      await waitFor(() =>
        expect(callsOf(bridge, 'searchLink')).toEqual([{ kind: 'searchLink', personId: DANA, otherId: NOOR }]),
      );
    },
  );

  it('⋯ → Kept apart (`#profile-menu`): each pair in words, with Forget', SLOW, async () => {
    const bridge = profileBridge();
    const root = await openDana(bridge);
    fireEvent.click(within(root).getByRole('button', { name: PEOPLE_LIST_COPY.more }));
    fireEvent.click(await screen.findByRole('menuitem', { name: PEOPLE_LIST_COPY.keptApart(1) }));
    const dialog = await screen.findByRole('dialog');
    const pair = dialog.querySelector<HTMLElement>('[data-slot="apart-pair"]') as HTMLElement;
    expect(pair.textContent).toContain('dana.reyes@harbor.example');
    expect(pair.textContent).toContain('kofi@pinemail.example');
    expect(pair.textContent).toContain(PEOPLE_LIST_COPY.apartWhy['not-them']);
    fireEvent.click(within(pair).getByRole('button', { name: /^Forget / }));
    await waitFor(() =>
      expect(callsOf(bridge, 'searchApart')).toEqual([
        {
          kind: 'searchApart',
          a: 'email:dana.reyes@harbor.example',
          b: 'email:kofi@pinemail.example',
          forget: true,
        },
      ]),
    );
  });

  it('from an older core: the handles as identities, and no Also known as or Kept apart', SLOW, async () => {
    const root = await openDana(profileBridge('0.36.0'));
    expect(root.querySelector('[data-slot="profile-aka"]')).toBeNull();
    expect(root.textContent).not.toMatch(IDS);
    fireEvent.click(within(root).getByRole('button', { name: PEOPLE_LIST_COPY.more }));
    expect((await screen.findAllByRole('menuitem')).map((item) => item.textContent)).toEqual([PEOPLE_LIST_COPY.copyId]);
  });

  it(
    'Join with… someone kept apart asks first, and joins anyway only on the person’s yes (the security review)',
    SLOW,
    async () => {
      const bridge = profileBridge('0.37.0', {
        searchLink: (call) =>
          'forgetApart' in call && call.forgetApart === true
            ? ok({ person: DANA, joined: NOOR, handles: [] })
            : failed('KEPT_APART', 'These two have 1 pair kept apart.'),
      });
      const root = await openDana(bridge);
      fireEvent.click(within(root).getByRole('button', { name: PROFILE_COPY.joinWith }));
      const list = await screen.findByRole('listbox', { name: PROFILE_COPY.joinWithLabel });
      fireEvent.click(within(list).getAllByRole('option')[0] as HTMLElement);
      const ask = await screen.findByRole('alertdialog');
      expect(ask.textContent).toContain(PEOPLE_LIST_COPY.keptApartAsk);
      // The refusal is asked about, not shown as a failure.
      expect(page().textContent).not.toContain('These two have 1 pair kept apart.');
      expect(callsOf(bridge, 'searchLink')).toEqual([{ kind: 'searchLink', personId: DANA, otherId: NOOR }]);
      fireEvent.click(within(ask).getByRole('button', { name: PEOPLE_LIST_COPY.joinAnyway }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      expect(callsOf(bridge, 'searchLink')).toEqual([
        { kind: 'searchLink', personId: DANA, otherId: NOOR },
        { kind: 'searchLink', personId: DANA, otherId: NOOR, forgetApart: true },
      ]);
      expect(await within(page()).findByText(PEOPLE_COPY.joined)).toBeTruthy();
    },
  );

  it('the same-name card’s Join them asks first too, and Not them is written before the card goes', SLOW, async () => {
    const writing = held();
    // The other Dana, as `search person` reads her: an odd address shown enveloped, and the key core stores for it.
    const ODD = 'email:dana.r@elsewhere.example';
    const TWO_PROFILE = {
      person: {
        ...DANA_TWO,
        identities: [
          {
            handle: 'email:dana@elsewhere.example',
            key: 'email:dana@elsewhere.example',
            provider: 'mail',
            workspace: null,
            name: null,
            seenIn: [],
          },
          {
            handle: env('email:Dana.R@Elsewhere.example'),
            key: ODD,
            provider: 'mail',
            workspace: null,
            name: null,
            seenIn: [],
          },
        ],
        aka: [],
        apart: [],
      },
      messages: [],
      more: false,
    };
    const bridge = profileBridge('0.37.0', {
      searchPeople: () => ok({ people: [...LISTED.people, DANA_TWO] }),
      searchPerson: (call) =>
        (call as Extract<Call, { kind: 'searchPerson' }>).personId === DANA_TWO.id
          ? ok(TWO_PROFILE)
          : ok({ person: PERSON, messages: [], more: false }),
      searchLink: () => failed('KEPT_APART', 'These two have 1 pair kept apart.'),
      searchApart: async () => {
        await writing.promise;
        return ok({ pairs: [] });
      },
    });
    const root = await openDana(bridge);
    const card = await waitFor(() => {
      const found = root.querySelector<HTMLElement>('[data-slot="same-name"]');
      if (found === null) throw new Error('no card');
      return found;
    });
    fireEvent.click(within(card).getByRole('button', { name: PEOPLE_LIST_COPY.joinThem }));
    const ask = await screen.findByRole('alertdialog');
    fireEvent.click(within(ask).getByRole('button', { name: PEOPLE_LIST_COPY.cancel }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(callsOf(bridge, 'searchLink')).toHaveLength(1);
    // Not them: every pair of their handles kept apart first, the button busy meanwhile; then the card goes.
    fireEvent.click(within(card).getByRole('button', { name: PEOPLE_LIST_COPY.notThem }));
    const busy = within(card).getByRole('button', { name: PEOPLE_LIST_COPY.notThem });
    await waitFor(() => expect(busy.getAttribute('aria-busy')).toBe('true'));
    expect(page().querySelector('[data-slot="same-name"]')).not.toBeNull();
    writing.release();
    await waitFor(() => expect(page().querySelector('[data-slot="same-name"]')).toBeNull());
    // Hers read with `search person` first, by the keys core stores: the odd address is paired too.
    expect(callsOf(bridge, 'searchPerson').some((call) => call.personId === DANA_TWO.id)).toBe(true);
    const theirs = ['email:dana@elsewhere.example', ODD];
    expect(callsOf(bridge, 'searchApart')).toEqual(
      PERSON.identities.flatMap((each) =>
        theirs.map((other) => {
          const mine = each.handle as string;
          return {
            kind: 'searchApart',
            a: mine < other ? mine : other,
            b: mine < other ? other : mine,
            why: 'not-them',
          };
        }),
      ),
    );
  });

  it('Separate names the handle as core stores it, never the shown words', SLOW, async () => {
    const odd = env('email:Dana.Reyes@PineMail.example');
    const bridge = profileBridge('0.37.0', {
      searchPerson: () =>
        ok({
          person: {
            ...PERSON,
            identities: PERSON.identities.map((each, at) =>
              at === 1 ? { ...each, handle: odd, key: 'email:dana.reyes@pinemail.example' } : each,
            ),
          },
          messages: [],
          more: false,
        }),
    });
    const root = await openDana(bridge);
    const lines = [...root.querySelectorAll<HTMLElement>('li[data-identity="mail"]')];
    fireEvent.click(within(lines[1] as HTMLElement).getByRole('button', { name: /^More for / }));
    fireEvent.click(await screen.findByRole('menuitem', { name: PROFILE_COPY.separate }));
    await waitFor(() =>
      expect(callsOf(bridge, 'searchUnlink')).toEqual([
        { kind: 'searchUnlink', handle: 'email:dana.reyes@pinemail.example' },
      ]),
    );
  });

  it('someone shows under a workspace where they were seen, a message kept there or not (§8, T4)', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    const SEEN_IN_LINEAR = { ...NOOR_LISTED, id: 'p_0KAT0000000000000000000000', accounts: [], places: [LINEAR_ID] };
    const ELSEWHERE = {
      ...NOOR_LISTED,
      id: 'p_0NEW0000000000000000000000',
      accounts: [],
      places: ['ibx_NORTHWIND000001'],
    };
    const bridge = profileBridge('0.37.0', {
      tenantsList: () =>
        ok([
          {
            word: 'acme',
            label: 'Acme Studio',
            implied: false,
            hasProfile: false,
            accounts: [
              { name: 'acme/gmail', id: MAILBOX, platform: 'gmail' },
              { name: 'acme/slack', id: SLACK_ACCOUNT, platform: 'slack' },
            ],
            jobs: {},
          },
          {
            word: 'northwind',
            label: 'Northwind',
            implied: false,
            hasProfile: false,
            accounts: [{ name: 'northwind/gmail', id: 'ibx_NORTHWIND000001', platform: 'gmail' }],
            jobs: {},
          },
        ]),
      searchPeople: () => ok({ people: [...LISTED.people, SEEN_IN_LINEAR, ELSEWHERE] }),
    });
    renderApp(bridge, { screen: 'people' });
    await waitFor(() => expect(document.querySelector(`li[data-person="${SEEN_IN_LINEAR.id}"]`)).not.toBeNull());
    expect(document.querySelector(`li[data-person="${DANA}"]`)).not.toBeNull();
    expect(document.querySelector(`li[data-person="${ELSEWHERE.id}"]`)).toBeNull();
  });
});
