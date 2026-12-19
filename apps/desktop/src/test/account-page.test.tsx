import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { APPROVE_CARD_COPY } from '../components/ApproveCard.tsx';
import { DRAFT_COPY } from '../components/DraftKit.tsx';
import { PAGE_HELP_COPY } from '../components/PageHelp.tsx';
import { TAKING_COPY, TAKING_ROW_COPY } from '../components/TakingSettings.tsx';
import type { Call, CliResult, Installation } from '../ipc.ts';
import { type Destination, NavigationProvider, useNavigate } from '../navigation.tsx';
import { ACCOUNTS_COPY } from '../screens/Accounts.tsx';
import { ACCOUNT_PAGE_COPY, accountHelp, TitleName } from '../screens/accounts/AccountPage.tsx';
import { AGENTS_HERE_COPY } from '../screens/accounts/AgentsHere.tsx';
import { GOES_AS_YOU_COPY } from '../screens/accounts/GoesAsYou.tsx';
import { createFakeBridge, EXAMPLE_INSTALLATION, type FakeBridge, failed, ok } from './fake-bridge.ts';
import behaviour from './fixtures/behaviour.json';
import label from './fixtures/label.populated.json';
import standingList from './fixtures/standing-list.json';
import takingFixture from './fixtures/taking.json';
import { renderApp } from './render.tsx';

// Core takes the app's own approval only where the app is attested (macOS). These tests run as macOS unless one says
// otherwise.
const platform = vi.hoisted(() => ({ mac: true }));
vi.mock('../platform.ts', () => ({ isMac: () => platform.mac }));
afterEach(() => {
  platform.mac = true;
});

const SLOW = { timeout: 30_000 };
const ID = 'ap_0123456789ABCDEFGHJKMNPQRS';
const OTHER_ID = 'ap_ABCDEFGHJKMNPQRSTVWXYZ0123';
/** A distinct approval for each change of a set. */
const IDS = [
  'ap_0123456789ABCDEFGHJKMNPQR1',
  'ap_0123456789ABCDEFGHJKMNPQR2',
  'ap_0123456789ABCDEFGHJKMNPQR3',
  'ap_0123456789ABCDEFGHJKMNPQR4',
] as const;

/** What core previews for a loosening, with a tag that must stay text. */
const PREVIEW = 'Let an agent only post, reply, reaction in example/slack\n<b>more</b>';

const pending = (approvalId = ID): CliResult => ({
  status: 'approvalPending',
  approvalId,
  preview: PREVIEW,
  expiresAt: null,
});

type Answers = Partial<Record<Call['kind'], (call: Call) => CliResult>>;

/** Core at `version` (0.34.0 by default, the first that takes the app's approval here), answering `answers` its way. */
function bridgeAt(version = '0.34.0', answers: Answers = {}): FakeBridge {
  const installation: Installation = { ...EXAMPLE_INSTALLATION, version };
  const base = createFakeBridge({ installation: async () => installation }, { taking: takingFixture });
  return createFakeBridge({
    installation: async () => installation,
    cli: async (call) => answers[call.kind]?.(call) ?? base.cli(call),
  });
}

/** The calls of one kind the screen made, in order. */
function asked<K extends Call['kind']>(bridge: FakeBridge, kind: K): Extract<Call, { kind: K }>[] {
  return bridge.calls
    .filter((call) => call.command === 'cli' && (call.args as Call).kind === kind)
    .map((call) => call.args as Extract<Call, { kind: K }>);
}

/** A link from another screen: one button that asks for `to`. */
function AskFor({ to }: { to: Destination }) {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => navigate?.(to)}>
      Ask
    </button>
  );
}

/** An account's row in Workspace → Accounts (N14), by its name for agents. */
async function rowOf(account: string): Promise<HTMLElement> {
  const list = await screen.findByRole('region', { name: ACCOUNTS_COPY.list });
  return waitFor(() => {
    const found = list.querySelector<HTMLElement>(`[data-account="${account}"] button`);
    if (found === null) throw new Error(`no row for ${account}`);
    return found;
  });
}

/** Opens an account's page from its row in Workspace → Accounts, as a person would: it shows beside the list. */
async function openAccount(bridge: FakeBridge, account: string): Promise<HTMLElement> {
  renderApp(bridge, { screen: 'workspace' });
  fireEvent.click(await rowOf(account));
  return screen.findByRole('region', { name: account });
}

/** The page's parts (board `Account`): tabs under its name, since the workspace's rail is the screen's one rail. */
function rail(): HTMLElement {
  return screen.getByRole('tablist', { name: ACCOUNT_PAGE_COPY.rail });
}

/**
 * The tab each section of the page is under (screens rework design §6): About · Agents · Taking · Look. What agents may
 * do, the conversations or people, and the replies approved in advance are Agents' sections.
 */
function tabOf(title: string): string {
  if (
    ([AGENTS_HERE_COPY.may, AGENTS_HERE_COPY.conversations, AGENTS_HERE_COPY.people, AGENTS_HERE_COPY.advance] as const)
      .map(String)
      .includes(title)
  )
    return ACCOUNT_PAGE_COPY.agents;
  if (title === GOES_AS_YOU_COPY.title) return ACCOUNT_PAGE_COPY.agents;
  if (title === AGENTS_HERE_COPY.look) return ACCOUNT_PAGE_COPY.lookTab;
  return title;
}

/** Taking's tab, and its part. */
async function takingPart(page: HTMLElement): Promise<HTMLElement> {
  fireEvent.click(within(rail()).getByRole('tab', { name: new RegExp(`^${ACCOUNT_PAGE_COPY.takingTab}`) }));
  return within(page).findByRole('region', { name: TAKING_COPY.title });
}

/** The page's banner, while its draft holds changes not applied, and its count. */
const bar = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-slot="draft-bar"]');
const barCount = () => bar()?.querySelector('[data-slot="draft-count"]')?.textContent ?? null;

/** Review and approve: the dialog, once open. */
async function review(): Promise<HTMLElement> {
  fireEvent.click(within(bar() as HTMLElement).getByRole('button', { name: DRAFT_COPY.review }));
  return screen.findByRole('dialog', { name: DRAFT_COPY.reviewTitle });
}

/** What the review lists: each change's group, title, Now, After and whether it waits. */
function reviewed(dialog: HTMLElement): (string | null | undefined | boolean)[][] {
  return Array.from(dialog.querySelectorAll<HTMLElement>('[data-slot="review-change"]')).map((each) => [
    each.closest<HTMLElement>('[data-slot="review-group"]')?.dataset.scope,
    each.querySelector('[data-slot="review-title"]')?.textContent,
    each.querySelector('[data-slot="review-now"]')?.textContent,
    each.querySelector('[data-slot="review-after"]')?.textContent,
    each.hasAttribute('data-waits'),
  ]);
}

/** Opens the tab a section of the page is under, and finds the section by its title: only that tab is shown. */
async function part(page: HTMLElement, title: string): Promise<HTMLElement> {
  fireEvent.click(within(rail()).getByRole('tab', { name: new RegExp(`^${tabOf(title)}`) }));
  return within(page).findByRole('region', { name: title });
}

describe('an account’s name at its page’s head', () => {
  it('keeps an address’s name and its @-domain whole, each a part a line may break between', () => {
    render(<TitleName text="partnerships.team@northwind-example.com" />);
    const name = document.querySelector('[data-slot="title-name"]') as HTMLElement;
    expect(name.textContent).toBe('partnerships.team@northwind-example.com');
    expect([...name.children].map((part) => part.textContent)).toEqual([
      'partnerships.team',
      '',
      '@northwind-example.com',
    ]);
    expect(name.querySelector('wbr')).not.toBeNull();
  });

  it('leaves any other name to wrap at its spaces', () => {
    render(<TitleName text="Acme Team" />);
    expect(document.querySelector('[data-slot="title-name"]')).toBeNull();
    expect(screen.getByText('Acme Team')).toBeTruthy();
  });
});

describe('an account’s page: its parts', () => {
  it(
    'opens from its row on About, its parts as tabs, a switch per act as the rules say, beside the list',
    SLOW,
    async () => {
      const bridge = bridgeAt();
      const page = await openAccount(bridge, 'example/slack');
      // About first, as the board has it: what the row had, the mode and the label style, and its name for agents.
      expect(
        within(rail())
          .getByRole('tab', { name: /^About/ })
          .getAttribute('aria-selected'),
      ).toBe('true');
      const about = within(page).getByRole('region', { name: 'About' });
      expect(within(about).getByText('send')).toBeTruthy();
      expect(within(about).getAllByText('example/slack').length).toBeGreaterThan(0);
      // Its name for agents is About's, said once: no line under the title says it again (screen text design T4).
      expect(page.querySelector('[data-slot="name-for-agents"]')).toBeNull();
      // The switch between About and Agents here has gone: the tabs list the parts.
      expect(within(page).queryByRole('button', { name: 'Agents here' })).toBeNull();
      // At most four tabs (L3): About · Agents · Taking · Look; Taking only where core has a line for it.
      expect(
        within(rail())
          .getAllByRole('tab')
          .map((tab) => tab.textContent),
      ).toEqual([ACCOUNT_PAGE_COPY.about, ACCOUNT_PAGE_COPY.agents, ACCOUNT_PAGE_COPY.lookTab]);
      // One part at a time.
      expect(within(page).queryByRole('region', { name: AGENTS_HERE_COPY.may })).toBeNull();
      const may = await part(page, AGENTS_HERE_COPY.may);
      expect(within(page).queryByRole('region', { name: 'About' })).toBeNull();
      const on = (name: string) => within(may).getByRole('switch', { name }).getAttribute('aria-checked');
      await waitFor(() => expect(on('Reply')).toBe('true'));
      expect(on('React')).toBe('true');
      for (const off of ['Post', 'Edit', 'Delete', 'Share files']) expect(on(off)).toBe('false');
      // Each switch is its act's name; what the act is, is the help's (screen text design T1).
      expect(within(may).queryByText('Answer in a thread')).toBeNull();
      expect(accountHelp('slack').sections?.[0]?.lines).toContain('Reply: Answer in a thread.');
      // No line of its own for any conversation.
      const over = await part(page, AGENTS_HERE_COPY.conversations);
      expect(within(over).getByText(AGENTS_HERE_COPY.noConversations('example/slack'))).toBeTruthy();
      // The list stays beside it: another row opens that account in its place.
      fireEvent.click(await rowOf('example/gmail'));
      expect(await screen.findByRole('region', { name: 'example/gmail' })).toBeTruthy();
      expect(screen.queryByRole('region', { name: 'example/slack' })).toBeNull();
    },
  );

  it(
    'What agents may do, Goes as you, Look and Taking change one draft: nothing is sent, the banner counts every tab',
    SLOW,
    async () => {
      const bridge = bridgeAt('0.36.0');
      const page = await openAccount(bridge, 'example/slack');
      const may = await part(page, AGENTS_HERE_COPY.may);
      await waitFor(() => expect(within(may).getByRole('switch', { name: 'Post' })).toBeTruthy());
      fireEvent.click(within(may).getByRole('switch', { name: 'Post' }));
      fireEvent.click(within(may).getByRole('switch', { name: 'React' }));
      expect(within(may).getByRole('switch', { name: 'Post' }).getAttribute('aria-checked')).toBe('true');
      expect(may.querySelectorAll('[data-slot="draft-changed"]')).toHaveLength(2);
      const goes = await part(page, GOES_AS_YOU_COPY.title);
      fireEvent.click(await within(goes).findByRole('switch', { name: GOES_AS_YOU_COPY.kinds.reaction.label }));
      // Another tab is no way out: the page's one draft holds them all.
      const look = await part(page, AGENTS_HERE_COPY.look);
      fireEvent.click(await within(look).findByRole('radio', { name: /^As you, tagged/ }));
      const taking = await takingPart(page);
      fireEvent.click(await within(taking).findByRole('switch', { name: TAKING_COPY.must }));
      await waitFor(() => expect(barCount()).toBe(DRAFT_COPY.notApplied(5)));
      expect(document.querySelector('[data-slot="draft-leave"]')).toBeNull();
      for (const kind of ['behaviourAllow', 'behaviourClear', 'labelRuleAdd', 'labelStyle', 'takingChange'] as const)
        expect(asked(bridge, kind)).toEqual([]);
      // Back to what is saved is no change.
      fireEvent.click(within(taking).getByRole('switch', { name: TAKING_COPY.must }));
      await waitFor(() => expect(barCount()).toBe(DRAFT_COPY.notApplied(4)));
      // Discard empties it, and nothing was sent.
      fireEvent.click(within(bar() as HTMLElement).getByRole('button', { name: DRAFT_COPY.discard }));
      await waitFor(() => expect(bar()).toBeNull());
      expect(asked(bridge, 'approvalSetAnswer')).toEqual([]);
    },
  );

  it(
    'Review and approve lists every change; Approve prepares each, then answers every one that waits in one set',
    SLOW,
    async () => {
      const answered = (call: Call) => (call as { appApproval?: string }).appApproval !== undefined;
      const bridge = bridgeAt('0.36.0', {
        behaviourAllow: (call) =>
          (call as Extract<Call, { kind: 'behaviourAllow' }>).acts === 'reply'
            ? ok({ ...behaviour, changed: true, note: null })
            : pending(IDS[0]),
        behaviourAllowApproved: () => ok({ ...behaviour, changed: true, note: null }),
        labelRuleAdd: (call) => (answered(call) ? ok(label) : pending(IDS[1])),
        labelStyle: () => pending(IDS[2]),
        labelStyleApproved: () => ok({ ...label, change: 'style', changed: true, note: null }),
        takingChange: (call) =>
          answered(call) ? ok({ ...takingFixture, changed: true, note: null }) : pending(IDS[3]),
      });
      const page = await openAccount(bridge, 'example/slack');
      const may = await part(page, AGENTS_HERE_COPY.may);
      await waitFor(() => expect(within(may).getByRole('switch', { name: 'Post' })).toBeTruthy());
      fireEvent.click(within(may).getByRole('switch', { name: 'Post' }));
      fireEvent.click(within(may).getByRole('switch', { name: 'React' }));
      const goes = await part(page, GOES_AS_YOU_COPY.title);
      fireEvent.click(await within(goes).findByRole('switch', { name: GOES_AS_YOU_COPY.kinds.reaction.label }));
      const look = await part(page, AGENTS_HERE_COPY.look);
      fireEvent.click(await within(look).findByRole('radio', { name: /^As you, tagged/ }));
      const taking = await takingPart(page);
      fireEvent.click(await within(taking).findByRole('switch', { name: TAKING_COPY.must }));
      await waitFor(() => expect(barCount()).toBe(DRAFT_COPY.notApplied(5)));
      const dialog = await review();
      expect(reviewed(dialog)).toEqual([
        ['may', 'React', 'On', 'Off', false],
        ['may', 'Post', 'Off', 'On', true],
        ['goes', GOES_AS_YOU_COPY.kinds.reaction.label, 'Off', 'On', true],
        ['look', AGENTS_HERE_COPY.look, AGENTS_HERE_COPY.asApp, AGENTS_HERE_COPY.asYou, true],
        ['taking', TAKING_COPY.must, TAKING_ROW_COPY.required, TAKING_ROW_COPY.notRequired, true],
      ]);
      fireEvent.click(within(dialog).getByRole('button', { name: APPROVE_CARD_COPY.approve }));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: DRAFT_COPY.reviewTitle })).toBeNull());
      // What only takes away applied as it was prepared; the four that wait were answered once, together.
      expect(asked(bridge, 'behaviourAllow')).toEqual([
        { kind: 'behaviourAllow', account: 'example/slack', acts: 'reply' },
        { kind: 'behaviourAllow', account: 'example/slack', acts: 'post,reply' },
      ]);
      expect(asked(bridge, 'approvalSetAnswer')).toEqual([
        {
          kind: 'approvalSetAnswer',
          answers: [
            {
              kind: 'behaviourAllowApproved',
              account: 'example/slack',
              acts: 'post,reply',
              approvalId: IDS[0],
            },
            { kind: 'labelRuleAdd', account: 'example/slack', as: 'me', kinds: 'reaction', appApproval: IDS[1] },
            { kind: 'labelStyleApproved', account: 'example/slack', style: 'labelled', approvalId: IDS[2] },
            {
              kind: 'takingChange',
              account: 'example/slack',
              change: { setting: 'require', on: false },
              appApproval: IDS[3],
            },
          ],
        },
      ]);
      expect(await screen.findByText(DRAFT_COPY.applied)).toBeTruthy();
      await waitFor(() => expect(bar()).toBeNull());
      expect(bridge.calls.map((call) => call.command)).not.toContain('openInTerminal');
      expect(bridge.calls.map((call) => call.command)).not.toContain('revokePreview');
    },
  );

  it('a set that only takes away asks nobody: each applies as it is sent, and no set is answered', SLOW, async () => {
    const asMe = {
      ...label,
      rules: [{ rule: { account: 'example/slack', as: 'me', kinds: ['reply'] }, text: 'x', matches: true }],
    };
    const bridge = bridgeAt('0.36.0', {
      label: () => ok(asMe),
      behaviourAllow: () => ok({ ...behaviour, changed: true, note: null }),
      labelRuleRemove: () => ok(label),
    });
    const page = await openAccount(bridge, 'example/slack');
    const may = await part(page, AGENTS_HERE_COPY.may);
    await waitFor(() => expect(within(may).getByRole('switch', { name: 'React' })).toBeTruthy());
    fireEvent.click(within(may).getByRole('switch', { name: 'React' }));
    const goes = await part(page, GOES_AS_YOU_COPY.title);
    const replies = await within(goes).findByRole('switch', { name: GOES_AS_YOU_COPY.kinds.reply.label });
    await waitFor(() => expect(replies.getAttribute('aria-checked')).toBe('true'));
    fireEvent.click(replies);
    await waitFor(() => expect(barCount()).toBe(DRAFT_COPY.notApplied(2)));
    const dialog = await review();
    expect(reviewed(dialog).map((each) => each[4])).toEqual([false, false]);
    fireEvent.click(within(dialog).getByRole('button', { name: APPROVE_CARD_COPY.approve }));
    expect(await screen.findByText(DRAFT_COPY.applied)).toBeTruthy();
    expect(asked(bridge, 'behaviourAllow')).toEqual([
      { kind: 'behaviourAllow', account: 'example/slack', acts: 'reply' },
    ]);
    expect(asked(bridge, 'labelRuleRemove')).toEqual([
      { kind: 'labelRuleRemove', account: 'example/slack', as: 'me', kinds: 'reply' },
    ]);
    expect(asked(bridge, 'approvalSetAnswer')).toEqual([]);
  });

  it(
    'one that fails stops the set: the rest is taken back, named in the review, and stays in the draft',
    SLOW,
    async () => {
      let allowed: string[] = ['reply', 'reaction'];
      const read = () => ({
        ...behaviour,
        accounts: behaviour.accounts.map((each) => (each.account === 'example/slack' ? { ...each, allowed } : each)),
      });
      const bridge = bridgeAt('0.36.0', {
        behaviour: () => ok(read()),
        behaviourAllow: () => pending(IDS[0]),
        behaviourAllowApproved: () => {
          allowed = ['post', 'reply', 'reaction'];
          return ok({ ...read(), changed: true, note: null });
        },
        labelStyle: () => pending(IDS[1]),
        labelStyleApproved: () => failed('APPROVAL_VOID', 'that approval was prepared for another change', null, 10),
      });
      const page = await openAccount(bridge, 'example/slack');
      const may = await part(page, AGENTS_HERE_COPY.may);
      await waitFor(() => expect(within(may).getByRole('switch', { name: 'Post' })).toBeTruthy());
      fireEvent.click(within(may).getByRole('switch', { name: 'Post' }));
      const look = await part(page, AGENTS_HERE_COPY.look);
      fireEvent.click(await within(look).findByRole('radio', { name: /^As you, tagged/ }));
      await waitFor(() => expect(barCount()).toBe(DRAFT_COPY.notApplied(2)));
      const dialog = await review();
      fireEvent.click(within(dialog).getByRole('button', { name: APPROVE_CARD_COPY.approve }));
      await waitFor(() => expect(within(dialog).getByRole('alert').textContent).toContain('another change'));
      // The one that failed is named; its approval is taken back; what applied left the draft.
      expect(dialog.querySelector('[data-failed]')?.getAttribute('data-change')).toBe('look');
      expect(bridge.calls.filter((call) => call.command === 'revokePreview').map((call) => call.args)).toEqual([
        IDS[1],
      ]);
      await waitFor(() => expect(barCount()).toBe(DRAFT_COPY.notApplied(1)));
      expect(asked(bridge, 'approvalSetAnswer')).toHaveLength(1);
    },
  );

  /** A set's words too long for one prompt, as Rust says it: nothing answered, and how many, from the first, fit. */
  const tooLong = (fits: number): CliResult =>
    ok({
      answered: 0,
      results: [],
      fits,
      failed: { index: fits, code: 'APP_SET_TOO_LONG', message: 'too much to name in one macOS prompt', hint: null },
    });

  /** Post, as you tagged, and acting without taking: three changes that wait, each its own approval. */
  async function threeThatWait(bridge: FakeBridge): Promise<void> {
    const page = await openAccount(bridge, 'example/slack');
    const may = await part(page, AGENTS_HERE_COPY.may);
    await waitFor(() => expect(within(may).getByRole('switch', { name: 'Post' })).toBeTruthy());
    fireEvent.click(within(may).getByRole('switch', { name: 'Post' }));
    const look = await part(page, AGENTS_HERE_COPY.look);
    fireEvent.click(await within(look).findByRole('radio', { name: /^As you, tagged/ }));
    const taking = await takingPart(page);
    fireEvent.click(await within(taking).findByRole('switch', { name: TAKING_COPY.must }));
    await waitFor(() => expect(barCount()).toBe(DRAFT_COPY.notApplied(3)));
  }

  /** Core's answers for those three: each prepared, waiting, then `approved` once answered. */
  const loosening = (approved: () => CliResult): Answers => ({
    behaviourAllow: () => pending(IDS[0]),
    behaviourAllowApproved: approved,
    labelStyle: () => pending(IDS[1]),
    labelStyleApproved: approved,
    takingChange: (call: Call) =>
      (call as { appApproval?: string }).appApproval === undefined ? pending(IDS[2]) : approved(),
  });

  /** How many answers each set held, in the order they were sent. */
  const setSizes = (bridge: FakeBridge) => asked(bridge, 'approvalSetAnswer').map((call) => call.answers.length);

  /** Rust's own answer for the set, as the fake bridge gives it: no answer of the test's. */
  const asRust = undefined as unknown as CliResult;

  it(
    'words too long for one prompt are split into the fewest sets that fit, each its own prompt, in order',
    SLOW,
    async () => {
      const bridge = bridgeAt('0.36.0', {
        ...loosening(() => ok({ changed: true, note: null })),
        // Rust names every change whole within one prompt's length: two of these fit, three don't.
        approvalSetAnswer: (call) =>
          (call as Extract<Call, { kind: 'approvalSetAnswer' }>).answers.length > 2 ? tooLong(2) : asRust,
      });
      await threeThatWait(bridge);
      const dialog = await review();
      fireEvent.click(within(dialog).getByRole('button', { name: APPROVE_CARD_COPY.approve }));
      expect(await screen.findByText(DRAFT_COPY.applied)).toBeTruthy();
      // Asked once for all three (refused, nothing asked), then two prompts: the two that fit, then the third.
      expect(setSizes(bridge)).toEqual([3, 2, 1]);
      expect(asked(bridge, 'approvalSetAnswer').at(-1)?.answers).toEqual([
        {
          kind: 'takingChange',
          account: 'example/slack',
          change: { setting: 'require', on: false },
          appApproval: IDS[2],
        },
      ]);
      expect(bridge.calls.map((call) => call.command)).not.toContain('revokePreview');
    },
  );

  it(
    'a set not approved stops there: the sets after it are not asked, and what is left stays in the draft',
    SLOW,
    async () => {
      let prompts = 0;
      const bridge = bridgeAt('0.36.0', {
        ...loosening(() => ok({ changed: true, note: null })),
        approvalSetAnswer: (call) => {
          if ((call as Extract<Call, { kind: 'approvalSetAnswer' }>).answers.length > 1) return tooLong(1);
          // The first prompt is approved; the second is cancelled at macOS's prompt.
          prompts += 1;
          return prompts === 1 ? asRust : failed('APP_NOT_CONFIRMED', 'Not approved: macOS didn’t confirm it was you.');
        },
      });
      await threeThatWait(bridge);
      const dialog = await review();
      fireEvent.click(within(dialog).getByRole('button', { name: APPROVE_CARD_COPY.approve }));
      await waitFor(() => expect(within(dialog).getByRole('alert').textContent).toContain('macOS didn’t confirm'));
      expect(setSizes(bridge)).toEqual([3, 1, 2, 1]);
      // The two not answered are taken back; nothing more is asked; the review stays, and the draft with it.
      expect(bridge.calls.filter((call) => call.command === 'revokePreview').map((call) => call.args)).toEqual([
        IDS[1],
        IDS[2],
      ]);
      expect(prompts).toBe(2);
      expect(screen.getByRole('dialog', { name: DRAFT_COPY.reviewTitle })).toBeTruthy();
      expect(bar()).not.toBeNull();
    },
  );

  it('a change whose own words never fit one prompt is approved in Terminal; the rest in the app', SLOW, async () => {
    const bridge = bridgeAt('0.36.0', {
      ...loosening(() => ok({ changed: true, note: null })),
      // What agents may do comes first, and its words alone are too long for a prompt.
      approvalSetAnswer: (call) =>
        (call as Extract<Call, { kind: 'approvalSetAnswer' }>).answers[0]?.kind === 'behaviourAllowApproved'
          ? tooLong(0)
          : asRust,
    });
    await threeThatWait(bridge);
    const dialog = await review();
    fireEvent.click(within(dialog).getByRole('button', { name: APPROVE_CARD_COPY.approve }));
    fireEvent.click(await within(dialog).findByRole('button', { name: DRAFT_COPY.approveInTerminal }));
    await waitFor(() =>
      expect(bridge.calls.filter((call) => call.command === 'openInTerminal').map((call) => call.args)).toEqual([
        {
          kind: 'change',
          call: { kind: 'behaviourAllow', account: 'example/slack', acts: 'post,reply,reaction' },
          revoke: IDS[0],
        },
      ]),
    );
    // The other two were approved in the app, in one prompt.
    expect(setSizes(bridge)).toEqual([3, 2]);
    expect(asked(bridge, 'behaviourAllowApproved')).toEqual([]);
  });

  it(
    'leaving the page with changes not applied asks first: Stay keeps them, Discard and leave goes',
    SLOW,
    async () => {
      const bridge = bridgeAt('0.36.0');
      const page = await openAccount(bridge, 'example/slack');
      const may = await part(page, AGENTS_HERE_COPY.may);
      await waitFor(() => expect(within(may).getByRole('switch', { name: 'Post' })).toBeTruthy());
      fireEvent.click(within(may).getByRole('switch', { name: 'Post' }));
      await waitFor(() => expect(barCount()).toBe(DRAFT_COPY.notApplied(1)));
      fireEvent.click(await rowOf('example/gmail'));
      const question = await screen.findByRole('alertdialog');
      expect(question.textContent).toContain(DRAFT_COPY.leaveTitle(1));
      fireEvent.click(within(question).getByRole('button', { name: DRAFT_COPY.stay }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      expect(screen.getByRole('region', { name: 'example/slack' })).toBeTruthy();
      expect(barCount()).toBe(DRAFT_COPY.notApplied(1));
      fireEvent.click(await rowOf('example/gmail'));
      fireEvent.click(
        within(await screen.findByRole('alertdialog')).getByRole('button', { name: DRAFT_COPY.discardAndLeave }),
      );
      expect(await screen.findByRole('region', { name: 'example/gmail' })).toBeTruthy();
      expect(bar()).toBeNull();
      expect(asked(bridge, 'behaviourAllow')).toEqual([]);
    },
  );

  it('on Windows or Linux, nothing attests the app: each change that waits is approved in Terminal', SLOW, async () => {
    platform.mac = false;
    const bridge = bridgeAt('0.36.0', {
      behaviourAllow: () => pending(),
      // Rust refuses a set where nothing attests the app.
      approvalSetAnswer: () => {
        throw { code: 'APP_REFUSED', message: 'on Windows and Linux each change is approved in Terminal' };
      },
    });
    const page = await openAccount(bridge, 'example/slack');
    const may = await part(page, AGENTS_HERE_COPY.may);
    await waitFor(() => expect(within(may).getByRole('switch', { name: 'Post' })).toBeTruthy());
    fireEvent.click(within(may).getByRole('switch', { name: 'Post' }));
    const dialog = await review();
    fireEvent.click(within(dialog).getByRole('button', { name: APPROVE_CARD_COPY.approve }));
    fireEvent.click(await within(dialog).findByRole('button', { name: DRAFT_COPY.approveInTerminal }));
    await waitFor(() =>
      expect(bridge.calls).toContainEqual({
        command: 'openInTerminal',
        args: {
          kind: 'change',
          call: { kind: 'behaviourAllow', account: 'example/slack', acts: 'post,reply,reaction' },
          revoke: ID,
        },
      }),
    );
    expect(asked(bridge, 'behaviourAllowApproved')).toEqual([]);
  });

  it('Look has no name switch of its own: its tagged preview follows the account’s Name row', SLOW, async () => {
    // Core 0.37.0's report, the name left out of what goes as the person here (the Name row off, L9).
    const bridge = bridgeAt('0.34.0', {
      label: () =>
        ok({
          ...label,
          icon: '🤖',
          accounts: label.accounts.map((each) => (each.platform === 'slack' ? { ...each, repeatName: false } : each)),
        }),
    });
    const page = await openAccount(bridge, 'example/slack');
    const look = await part(page, AGENTS_HERE_COPY.look);
    await waitFor(() => expect(look.querySelector('[data-slot="look-you-tag"]')?.textContent).toBe('🤖 (agent):'));
    // The app's own post keeps the name, with the icon leading it.
    expect(look.querySelector('[data-slot="look-app-name"]')?.textContent).toBe('🤖 Jo Example (agent)');
    // Its two looks are its only controls: no switch, and nothing here changes the name.
    expect(within(look).queryAllByRole('switch')).toEqual([]);
    expect(look.querySelector('[data-slot="repeat-name"]')).toBeNull();
    expect(within(look).getAllByRole('radio')).toHaveLength(2);
    expect(asked(bridge, 'labelRepeatName')).toEqual([]);
  });

  it('a mail account’s page has no Look tab: mail keeps the name in its From line', SLOW, async () => {
    const bridge = bridgeAt('0.34.0', {
      label: () =>
        ok({ ...label, icon: '🤖', accounts: label.accounts.map((each) => ({ ...each, repeatName: true })) }),
    });
    const page = await openAccount(bridge, 'example/gmail');
    await within(page).findByRole('tab', { name: /^About/ });
    expect(within(rail()).queryByRole('tab', { name: /^Look/ })).toBeNull();
    expect(asked(bridge, 'labelRepeatName')).toEqual([]);
  });

  it('replies approved in advance: this workspace’s live ones, each ended at once, or all of them', SLOW, async () => {
    const bridge = bridgeAt('0.34.0', {
      standingRevoke: () => ok(standingList),
      standingOff: () => ok({ ...standingList, partial: ['One record could not be written down.'] }),
    });
    const page = await openAccount(bridge, 'example/slack');
    const advance = await part(page, AGENTS_HERE_COPY.advance);
    const list = await within(advance).findByRole('list', { name: AGENTS_HERE_COPY.advance });
    // The active one, in #general; the ended one is not listed.
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    expect(within(list).getByText('In #general')).toBeTruthy();
    expect(within(list).getByText('a :white_check_mark: reaction')).toBeTruthy();
    expect(within(list).getByText("“Thanks, I'll take a look.”")).toBeTruthy();
    fireEvent.click(within(list).getByRole('button', { name: /^End the replies approved in advance/ }));
    expect(await within(advance).findByText(/^Ended at once\. In #general, agents ask you/)).toBeTruthy();
    expect(asked(bridge, 'standingRevoke')).toEqual([{ kind: 'standingRevoke', id: 'ap_5S6T7V8W9X0Y1Z2A3B4C5D6E7F' }]);
    fireEvent.click(within(advance).getByRole('button', { name: AGENTS_HERE_COPY.endAll }));
    expect(
      await within(advance).findByText(/^Ended at once: no replies are approved in advance in example\/slack now\./),
    ).toBeTruthy();
    expect(within(advance).getByText(/One record could not be written down\./)).toBeTruthy();
    expect(asked(bridge, 'standingOff')).toHaveLength(1);
    // Making one stays at the terminal: nothing here prepares one.
    expect(bridge.calls.map((call) => call.command)).not.toContain('openInTerminal');
  });

  it('End all asks first where it reaches other workspaces, and Keep them ends nothing', SLOW, async () => {
    const [first] = standingList.approvals;
    const withOther = {
      ...standingList,
      approvals: [...standingList.approvals, { ...first, id: OTHER_ID, workspace: 'other/slack' }],
    };
    const bridge = bridgeAt('0.34.0', { standingList: () => ok(withOther), standingOff: () => ok(withOther) });
    const page = await openAccount(bridge, 'example/slack');
    const advance = await part(page, AGENTS_HERE_COPY.advance);
    await within(advance).findByRole('list', { name: AGENTS_HERE_COPY.advance });
    // No line under the part says how far End all reaches: it asks when it is pressed (screen text design T6).
    expect(advance.textContent).not.toContain(AGENTS_HERE_COPY.endAllElsewhere(1));
    fireEvent.click(within(advance).getByRole('button', { name: AGENTS_HERE_COPY.endAll }));
    const dialog = await screen.findByRole('dialog', { name: AGENTS_HERE_COPY.endAllTitle });
    expect(within(dialog).getByText(AGENTS_HERE_COPY.endAllElsewhere(1))).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: AGENTS_HERE_COPY.keepThem }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(asked(bridge, 'standingOff')).toEqual([]);
    fireEvent.click(within(advance).getByRole('button', { name: AGENTS_HERE_COPY.endAll }));
    const again = await screen.findByRole('dialog', { name: AGENTS_HERE_COPY.endAllTitle });
    fireEvent.click(within(again).getByRole('button', { name: AGENTS_HERE_COPY.endAll }));
    await waitFor(() => expect(asked(bridge, 'standingOff')).toHaveLength(1));
    expect(
      await within(advance).findByText(/^Ended at once: no replies are approved in advance on this computer now/),
    ).toBeTruthy();
  });

  it('Gmail’s people and domains: each line, Remove… as core decides, and Add… checked first', SLOW, async () => {
    const bridge = bridgeAt('0.34.0', {
      behaviourClear: () => pending(),
      behaviourAllow: () => ok({ ...behaviour, changed: true, note: null }),
    });
    const page = await openAccount(bridge, 'example/gmail');
    // Mail has no Look, and no replies approved in advance.
    expect(within(rail()).queryByRole('tab', { name: /^Look/ })).toBeNull();
    expect(within(page).queryByRole('region', { name: AGENTS_HERE_COPY.advance })).toBeNull();
    const may = await part(page, AGENTS_HERE_COPY.may);
    expect(await within(may).findByRole('switch', { name: 'Send' })).toBeTruthy();
    expect(within(may).getByRole('switch', { name: 'Send' }).getAttribute('aria-checked')).toBe('true');
    const people = await part(page, AGENTS_HERE_COPY.people);
    expect(await within(people).findByText('Never: no new mail, and no replies, to anyone there')).toBeTruthy();
    fireEvent.click(within(people).getByRole('button', { name: 'Remove the line for @example.com' }));
    expect(
      await within(people).findByRole('region', { name: 'Remove the line for @example.com? Approve it' }),
    ).toBeTruthy();
    expect(asked(bridge, 'behaviourClear')).toEqual([
      { kind: 'behaviourClear', account: 'example/gmail', conversation: '@example.com' },
    ]);
    fireEvent.click(within(people).getByRole('button', { name: AGENTS_HERE_COPY.addPerson }));
    const form = within(people).getByRole('form', { name: 'Add a person or domain' });
    // How a line applies is the help's, not a hint under the form (screen text design T1).
    expect(form.textContent).not.toContain(AGENTS_HERE_COPY.addMailHint);
    expect(accountHelp('gmail').steps.join(' ')).toContain(AGENTS_HERE_COPY.addMailHint);
    fireEvent.change(within(form).getByRole('textbox'), { target: { value: 'not an address' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    expect(await within(form).findByText(AGENTS_HERE_COPY.whoProblem)).toBeTruthy();
    expect(asked(bridge, 'behaviourAllow')).toEqual([]);
    fireEvent.change(within(form).getByRole('textbox'), { target: { value: 'jo@client.test' } });
    fireEvent.click(within(form).getByRole('checkbox', { name: 'Reply' }));
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    expect(
      await within(people).findByText(
        'Added at once, because it allows no more than the rest of example/gmail: for jo@client.test, agents may reply.',
      ),
    ).toBeTruthy();
    expect(asked(bridge, 'behaviourAllow')).toEqual([
      { kind: 'behaviourAllow', account: 'example/gmail', acts: 'reply', conversation: 'jo@client.test' },
    ]);
  });

  it('WhatsApp’s page has About alone, and no tabs: it only drafts', SLOW, async () => {
    const bridge = bridgeAt();
    const page = await openAccount(bridge, 'example/whatsapp');
    expect(screen.queryByRole('tablist', { name: ACCOUNT_PAGE_COPY.rail })).toBeNull();
    expect(within(page).queryByRole('region', { name: AGENTS_HERE_COPY.may })).toBeNull();
    expect(within(page).getByRole('region', { name: 'About' })).toBeTruthy();
    expect(within(page).getByText('readable')).toBeTruthy();
  });

  it('its info button lists the parts, as the board’s does', SLOW, async () => {
    const bridge = bridgeAt();
    const page = await openAccount(bridge, 'example/slack');
    fireEvent.click(within(page).getByRole('button', { name: ACCOUNT_PAGE_COPY.helpLabel }));
    const sheet = await screen.findByRole('dialog', { name: ACCOUNT_PAGE_COPY.helpTitle });
    const parts = within(sheet).getByRole('region', { name: PAGE_HELP_COPY.parts });
    expect(
      within(parts)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(accountHelp('slack').parts);
    expect(accountHelp('slack').parts).toHaveLength(4);
    expect(accountHelp('gmail').parts).toHaveLength(3);
    // How a part's changes apply is the sheet's to say, not a line under the part.
    expect(within(sheet).getByText(new RegExp(AGENTS_HERE_COPY.mayIntro))).toBeTruthy();
    fireEvent.keyDown(sheet, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await part(page, AGENTS_HERE_COPY.may);
    expect(within(page).queryByText(AGENTS_HERE_COPY.mayIntro)).toBeNull();
  });

  it('opens on the part the person left it on, and a link opens a part while the page is open', SLOW, async () => {
    const bridge = bridgeAt();
    const first = await openAccount(bridge, 'example/slack');
    await part(first, AGENTS_HERE_COPY.look);
    fireEvent.click(await rowOf('example/gmail'));
    await screen.findByRole('region', { name: 'example/gmail' });
    fireEvent.click(await rowOf('example/slack'));
    const page = await screen.findByRole('region', { name: 'example/slack' });
    expect(within(page).getByRole('region', { name: AGENTS_HERE_COPY.look })).toBeTruthy();
    const asker = render(
      <NavigationProvider onScreen={() => undefined}>
        <AskFor to={{ screen: 'accounts', account: 'example/slack', part: 'advance' }} />
      </NavigationProvider>,
    );
    fireEvent.click(asker.getByRole('button', { name: 'Ask' }));
    asker.unmount();
    expect(await within(page).findByRole('region', { name: AGENTS_HERE_COPY.advance })).toBeTruthy();
  });

  it('another screen opens an account’s page by its name, at the part it asks for', SLOW, async () => {
    const bridge = bridgeAt();
    renderApp(bridge, { screen: 'overview' });
    const navigation = await screen.findByRole('navigation', { name: 'Sections' });
    const asker = render(
      <NavigationProvider onScreen={() => undefined}>
        <AskFor to={{ screen: 'accounts', account: 'example/slack', part: 'may' }} />
      </NavigationProvider>,
    );
    fireEvent.click(asker.getByRole('button', { name: 'Ask' }));
    asker.unmount();
    // Accounts has no row of its own (N14): the account opens in the workspace's settings, behind the cog.
    expect(within(navigation).queryByRole('button', { name: /^Accounts/ })).toBeNull();
    fireEvent.click(navigation.querySelector('[data-slot="workspace-cog"]') as HTMLElement);
    const page = await screen.findByRole('region', { name: 'example/slack' });
    expect(await within(page).findByRole('region', { name: AGENTS_HERE_COPY.may })).toBeTruthy();
    // Its row in the list beside it is the one marked open.
    expect((await rowOf('example/slack')).getAttribute('aria-current')).toBe('true');
  });
});
