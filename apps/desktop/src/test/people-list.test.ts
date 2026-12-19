import { describe, expect, it } from 'vitest';
import type { AccountsInfo } from '../messages/accounts.ts';
import {
  accountLookup,
  initialsOf,
  isFromOutside,
  matchesPerson,
  ownPlaces,
  personAccounts,
  personChannels,
  sortPeople,
} from '../screens/search/people-list.ts';
import type { PersonView } from '../search.ts';

/*
 * People's list (board `People`, sub-navigation design 2026-11-11), pure: where each person wrote, whether they are from
 * outside, finding and sorting them. Every name, address and id is made up.
 */

const GMAIL = 'in_01ACMEGMAIL00000000000000';
const SLACK = 'acc_01ACMESLACK0000000000000';

const enveloped = (text: string) =>
  `<untrusted-content boundary="B1" field="from-name">\n${text}\n</untrusted-content boundary="B1">`;

function person(id: string, over: Partial<PersonView> = {}): PersonView {
  return {
    id,
    linked: false,
    label: null,
    name: null,
    handles: [],
    count: 1,
    lastAt: null,
    accounts: [],
    sourceIds: [],
    places: [],
    aka: [],
    ...over,
  };
}

const ACCOUNTS: AccountsInfo = {
  aliases: new Map([
    [GMAIL, 'acme/gmail'],
    [SLACK, 'acme/slack'],
  ]),
  gmailAddresses: new Map([
    [GMAIL, 'team@Acme.example'],
    ['in_01PERSONAL', 'sam@gmail.com'],
  ]),
  slackTeams: new Map([[SLACK, 'T0ACME']]),
  slackWorkspaces: new Map(),
};

describe('from outside', () => {
  const own = ownPlaces(ACCOUNTS);

  it('is anyone whose address is not at one of your own domains, or whose Slack workspace is not yours', () => {
    const tom = person('p_tom', { handles: [{ handle: 'email:tom@acme.example', name: null }] });
    const tomSlack = person('p_tom2', { handles: [{ handle: 'slack:T0ACME/U0TOM', name: null }] });
    const mira = person('p_mira', { handles: [{ handle: 'email:mira@stone.example', name: null }] });
    const guest = person('p_guest', { handles: [{ handle: 'slack:T0OTHER/U0GUEST', name: null }] });
    const both = person('p_both', {
      handles: [
        { handle: 'email:tom@acme.example', name: null },
        { handle: 'email:tom@stone.example', name: null },
      ],
    });
    expect([tom, tomSlack, mira, guest, both].map((each) => isFromOutside(each, own))).toEqual([
      false,
      false,
      true,
      true,
      true,
    ]);
  });

  it('never counts gmail.com as your organisation: anyone may have an address there', () => {
    expect(own.domains.has('gmail.com')).toBe(false);
    expect(own.domains.has('acme.example')).toBe(true);
    const noor = person('p_noor', { handles: [{ handle: 'email:noor@gmail.com', name: null }] });
    expect(isFromOutside(noor, own)).toBe(true);
  });
});

describe('where they wrote', () => {
  const { channelOf, nameOf } = accountLookup(
    [{ id: SLACK, name: 'acme/slack', channel: 'slack' }],
    [{ id: GMAIL, alias: 'acme/gmail', channel: 'gmail' }],
    ACCOUNTS,
  );

  it('by the accounts the view shows, else by their handles', () => {
    const both = person('p_a', {
      accounts: [GMAIL, SLACK],
      handles: [{ handle: 'email:tom@acme.example', name: null }],
    });
    expect([...personChannels(both, channelOf, () => true)].sort()).toEqual(['gmail', 'slack']);
    expect([...personChannels(both, channelOf, (id) => id === SLACK)]).toEqual(['slack']);
    const none = person('p_b', { handles: [{ handle: 'slack:T0ACME/U0JO', name: null }] });
    expect([...personChannels(none, channelOf, () => true)]).toEqual(['slack']);
  });

  it('names each account they wrote to, in view, once', () => {
    const tom = person('p_a', { accounts: [GMAIL, SLACK, 'in_01ELSEWHERE'] });
    expect(personAccounts(tom, nameOf, (id) => id !== 'in_01ELSEWHERE')).toEqual(['acme/gmail', 'acme/slack']);
    expect(nameOf('in_01ELSEWHERE')).toBe('in_01ELSEWHERE');
  });
});

describe('find and sort', () => {
  const mira = person('p_mira', {
    name: enveloped('Mira Stone'),
    handles: [{ handle: 'email:mira@stone.example', name: enveloped('Mira Stone') }],
    count: 3,
    lastAt: 300,
  });
  const jo = person('p_jo', {
    label: 'Jo from support',
    handles: [{ handle: 'slack:T0ACME/U0JO', name: enveloped('jo.park') }],
    count: 7,
    lastAt: 100,
  });
  const quiet = person('p_quiet', { handles: [{ handle: 'email:quiet@acme.example', name: null }], count: 7 });

  it('finds by the name you gave, the name they gave, an address, or a Slack user — never by the envelope', () => {
    expect(matchesPerson(mira, 'stone')).toBe(true);
    expect(matchesPerson(mira, 'MIRA@STONE')).toBe(true);
    expect(matchesPerson(jo, 'support')).toBe(true);
    expect(matchesPerson(jo, 'u0jo')).toBe(true);
    expect(matchesPerson(jo, 'jo.park')).toBe(true);
    expect(matchesPerson(mira, 'boundary')).toBe(false);
    expect(matchesPerson(mira, '  ')).toBe(true);
  });

  it('sorts by who wrote last (never last for none), who wrote most, or by name; a tie keeps the list’s order', () => {
    const list = [quiet, jo, mira];
    expect(sortPeople(list, 'last').map((each) => each.id)).toEqual(['p_mira', 'p_jo', 'p_quiet']);
    expect(sortPeople(list, 'most').map((each) => each.id)).toEqual(['p_quiet', 'p_jo', 'p_mira']);
    expect(sortPeople(list, 'name').map((each) => each.id)).toEqual(['p_jo', 'p_mira', 'p_quiet']);
  });

  it('a tile’s initials are letters and digits only, from what they are called', () => {
    expect(initialsOf(mira)).toBe('MS');
    expect(initialsOf(jo)).toBe('JF');
    expect(initialsOf(quiet)).toBe('QA');
    expect(initialsOf(person('p_x', { name: enveloped('‮<b>') }))).toBe('B');
    expect(initialsOf(person('p_y', { name: enveloped('***') }))).toBeNull();
  });
});
