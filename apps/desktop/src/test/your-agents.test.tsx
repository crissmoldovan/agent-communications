import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { LabelAccountView, LabelReport } from '../cli-types.ts';
import { APPROVE_CARD_COPY } from '../components/ApproveCard.tsx';
import type { Call, CliResult, Installation } from '../ipc.ts';
import {
  accountStates,
  defaultStates,
  iconProblem,
  LABEL_LOOK_COPY,
  lookWords,
  phraseOf,
  signsTagged,
  TAG_ICONS,
  type TagStates,
  tagWords,
  withPart,
} from '../label-look.ts';
import { askFor } from '../navigation.tsx';
import { SETTINGS_COPY } from '../screens/Settings.tsx';
import { DRAFT_COPY } from '../screens/sign/Draft.tsx';
import { describeAccount, describeDefaults } from '../screens/sign/describe.ts';
import { DEFAULTS, draftChanges, withCustom, withPartEdit, withStyle } from '../screens/sign/draft.ts';
import { nameProblem, partEdit, TAG_ROWS_COPY } from '../screens/sign/TagRows.tsx';
import { goesAsYouOf, YOUR_AGENTS_COPY, YOUR_AGENTS_HELP } from '../screens/YourAgents.tsx';
import { createFakeBridge, EXAMPLE_INSTALLATION, type FakeBridge, type Fixture, failed, ok } from './fake-bridge.ts';
import { renderApp } from './render.tsx';

/*
 * Settings → Your agents → How agents sign (boards `settings.html` #inline…, #sign-…; label design L9; the owner's
 * default-and-custom of 18 Nov): Default's rows and its one preview; then Custom, the accounts with a tag of their own,
 * added one by one, and the one chosen beside the list — `[switch] Name|Word|Icon <value> [Default] Change…` — edited in
 * place into one draft, its banner, the way-out question, and the review that approves the whole set once (the owner's
 * of 18 Nov). Against the fake bridge, with made-up names: nothing posts or sends.
 */

const SLOW = { timeout: 30_000 };
const ID = 'ap_0123456789ABCDEFGHJKMNPQRS';
const AT_0370: Installation = { ...EXAMPLE_INSTALLATION, version: '0.37.0' };

const ON = { name: true, word: true, icon: true };

/** One account's line in core's report, every part on, its look as core makes it. */
function account(
  name: string,
  platform: 'gmail' | 'slack' | 'resend',
  more: Partial<LabelAccountView> & { phrase?: string | null } = {},
): LabelAccountView {
  const channel = platform === 'gmail' ? 'Gmail' : platform === 'slack' ? 'Slack' : 'Resend';
  const yourName = `<your name in ${channel}>`;
  const phrase = more.phrase === undefined ? `🤖 ${yourName} (agent)` : more.phrase;
  const kinds = (platform === 'slack' ? ['post', 'reply', 'reaction'] : ['send', 'reply']).map((kind) => ({
    kind,
    identity: 'agent' as const,
    source: 'default' as const,
    appearsAs: `as your agent: ${phrase}`,
  }));
  return {
    account: name,
    platform,
    channel,
    phrase: 'Jo Example (agent)',
    kinds,
    conversations: [],
    ...(platform === 'slack' ? { style: 'app' as const, appRoute: true, repeatName: true } : {}),
    show: ON,
    values: { name: 'Jo Example', word: 'agent', icon: '🤖' },
    own: {},
    custom: false,
    labelled: true,
    look: {
      phrase,
      ...(phrase?.includes(yourName) ? { yourName } : {}),
      ...(platform === 'slack' && phrase !== null ? { app: { phrase, picture: null } } : {}),
    },
    ...more,
  };
}

/**
 * The label at core 0.37.0: Jo Example, agent, 🤖, every part on by default; acme/gmail following the defaults; acme/slack
 * posting as the app; north/gmail custom, with its own word, twin; home/gmail custom, with neither the word nor the icon,
 * so it goes as you.
 */
function report(): LabelReport {
  return {
    word: 'agent',
    words: ['agent', 'assistant', 'twin', 'minion', 'bot', 'fake', 'AI'],
    name: 'Jo Example',
    icon: '🤖',
    show: ON,
    rules: [
      {
        rule: { account: 'acme/slack', kinds: ['reaction'], as: 'me' },
        text: 'acme/slack reactions: me',
        matches: true,
      },
      {
        rule: { account: 'acme/slack', conversation: 'D0123ABCD', kinds: ['reply'], as: 'me' },
        text: 'acme/slack in D0123ABCD: me',
        matches: true,
      },
    ],
    accounts: [
      account('acme/gmail', 'gmail'),
      account('acme/slack', 'slack', {
        kinds: [
          { kind: 'post', identity: 'agent', source: 'default', appearsAs: '' },
          { kind: 'reaction', identity: 'me', source: 'rule', appearsAs: 'as you, with no label' },
        ],
      }),
      account('north/gmail', 'gmail', {
        values: { name: 'Jo Example', word: 'twin', icon: '🤖' },
        own: { word: { value: 'twin' } },
        custom: true,
        phrase: '🤖 <your name in Gmail> (twin)',
      }),
      account('home/gmail', 'gmail', {
        show: { name: true, word: false, icon: false },
        own: { word: { on: false }, icon: { on: false } },
        custom: true,
        labelled: false,
        phrase: null,
        kinds: [
          { kind: 'send', identity: 'me', source: 'switches', appearsAs: 'as you, with no label' },
          { kind: 'reply', identity: 'me', source: 'switches', appearsAs: 'as you, with no label' },
        ],
      }),
      {
        account: 'acme/whatsapp',
        platform: 'whatsapp',
        channel: 'WhatsApp',
        phrase: null,
        kinds: [],
        conversations: [],
        note: 'It sends nothing through these tools, so nothing it does is labelled.',
      },
    ],
    ignored: [],
  };
}

/** The report with `names` custom too: each an account with a tag of its own, following the default. */
function customIn(names: readonly string[], base: LabelReport = report()): LabelReport {
  return {
    ...base,
    accounts: base.accounts.map((each) => (names.includes(each.account) ? { ...each, custom: true } : each)),
  };
}

/** Two workspaces, and Personal: the mail and Slack accounts placed in them. */
const TENANTS = [
  {
    word: 'acme',
    label: 'Acme Studio',
    implied: false,
    hasProfile: false,
    accounts: [
      { name: 'acme/gmail', id: 'ibx_ACME', platform: 'gmail' },
      { name: 'acme/slack', id: 'acc_ACME', platform: 'slack' },
    ],
    jobs: {},
  },
  {
    word: 'north',
    label: 'Northwind',
    implied: false,
    hasProfile: false,
    accounts: [{ name: 'north/gmail', id: 'ibx_NORTH', platform: 'gmail' }],
    jobs: {},
  },
  {
    word: 'personal',
    label: 'Personal',
    implied: true,
    hasProfile: false,
    accounts: [{ name: 'home/gmail', id: 'ibx_HOME', platform: 'gmail' }],
    jobs: {},
  },
];

/** The accounts' own lists: the mailboxes' addresses, and the Slack workspace's name and Jo's name in it. */
const ACCOUNTS = (call: Call) => {
  const product = (call as Extract<Call, { kind: 'accounts' }>).product;
  if (product === 'gmail') {
    return [
      { alias: 'acme/gmail', email: 'jo@acme.example', health: 'ok' },
      { alias: 'north/gmail', email: 'orders@north.example', health: 'ok' },
      { alias: 'home/gmail', email: 'jo@home.example', health: 'ok' },
    ];
  }
  if (product === 'slack') return [{ alias: 'acme/slack', workspaceName: 'Acme', mode: 'send', you: 'Jo Lopez' }];
  return { accounts: [] };
};

function pending(approvalId = ID, preview = 'Change the agent label\n<img src=x onerror=alert(1)>'): CliResult {
  return { status: 'approvalPending', approvalId, preview, expiresAt: '2026-11-17T23:10:00.000Z' };
}

/** A bridge at 0.37.0 whose `cli` answers `answer(call)` when it gives one, and from the fixtures otherwise. */
function bridgeAt(
  answer: (call: Call) => CliResult | undefined = () => undefined,
  fixtures: Partial<Record<Call['kind'], Fixture>> = {},
  installation: Installation = AT_0370,
): FakeBridge {
  const all = { label: report(), tenantsList: TENANTS, accounts: ACCOUNTS, ...fixtures } as Partial<
    Record<Call['kind'], Fixture>
  >;
  const plain = createFakeBridge({}, all);
  return createFakeBridge(
    { installation: async () => installation, cli: async (call) => answer(call) ?? plain.cli(call) },
    all,
  );
}

function cliCalls(bridge: FakeBridge, kind: Call['kind']): Call[] {
  return bridge.calls
    .filter((call) => call.command === 'cli' && (call.args as Call).kind === kind)
    .map((call) => call.args as Call);
}

function labelCalls(bridge: FakeBridge): Call[] {
  return bridge.calls
    .filter((call) => call.command === 'cli' && /^label[A-Z]/.test((call.args as Call).kind))
    .map((call) => call.args as Call);
}

/** How agents sign, once the label is read and a custom account is chosen (`panel`). */
async function signing(panel = true): Promise<void> {
  await screen.findByRole('region', { name: YOUR_AGENTS_COPY.default }, SLOW);
  await screen.findByRole('region', { name: new RegExp(`^${YOUR_AGENTS_COPY.custom}`) }, SLOW);
  if (panel) await waitFor(() => expect(document.querySelector('[data-slot="sign-panel"]')).not.toBeNull());
}

/** The custom list: each account, by workspace, its line, how it signs, and whether it goes as you. */
function customList(): [
  string | null | undefined,
  string | undefined,
  string | null | undefined,
  string | null | undefined,
  boolean,
][] {
  return Array.from(document.querySelectorAll<HTMLElement>('[data-slot="sign-list"] li[data-account]')).map((each) => [
    each.closest('[data-workspace]')?.getAttribute('data-workspace'),
    each.dataset.account,
    each.querySelector('[data-slot="sign-account"]')?.textContent,
    each.querySelector('[data-slot="sign-how"]')?.textContent,
    each.querySelector('[data-slot="status-mark"]') !== null,
  ]);
}

/** Custom's count, as its heading says it. */
const customCount = () => document.querySelector('[data-slot="sign-custom"] [data-slot="sign-count"]')?.textContent;

/** One set of rows: the defaults' (`defaults`), or an account's. */
function rows(scope: string): HTMLElement {
  const found = document.querySelector<HTMLElement>(`[data-slot="tag-rows"][data-scope="${scope}"]`);
  if (found === null) throw new Error(`no rows for ${scope}`);
  return found;
}

/** One part's row in a set of rows. */
function row(scope: string, part: string): HTMLElement {
  const found = rows(scope).querySelector<HTMLElement>(`[data-part="${part}"]`);
  if (found === null) throw new Error(`no ${part} row for ${scope}`);
  return found;
}

/** What a set of rows reads: each part, its switch, its value and whether it says Default. */
function readRows(scope: string): [string, boolean, string, boolean][] {
  return Array.from(rows(scope).querySelectorAll<HTMLElement>('[data-slot="tag-row"]')).map((each) => [
    each.dataset.part ?? '',
    each.querySelector('[role="switch"]')?.getAttribute('aria-checked') === 'true',
    each.querySelector('[data-slot="tag-value"] span')?.textContent ?? '',
    each.querySelector('[data-slot="tag-default"]') !== null,
  ]);
}

/** Opens a row's Change…. */
function change(scope: string, part: string): void {
  fireEvent.click(within(row(scope, part)).getByRole('button', { name: /^Change…/ }));
}

/** Chooses an account beside the list. */
async function choose(name: string): Promise<void> {
  const button = document.querySelector<HTMLElement>(`[data-slot="sign-list"] li[data-account="${name}"] button`);
  if (button === null) throw new Error(`no row for ${name}`);
  fireEvent.click(button);
  await waitFor(() =>
    expect(document.querySelector('[data-slot="sign-panel"]')?.getAttribute('data-account')).toBe(name),
  );
}

/** The chosen custom account's preview. */
const preview = (): HTMLElement => {
  const found = document.querySelector<HTMLElement>('[data-slot="sign-panel"] [data-slot="sign-preview"]');
  if (found === null) throw new Error('no preview beside the list');
  return found;
};

/** Default's one preview. */
const defaultPreview = (): HTMLElement => {
  const found = document.querySelector<HTMLElement>('[data-slot="sign-default-preview"]');
  if (found === null) throw new Error('no default preview');
  return found;
};

/** The banner, while the draft holds changes not applied. */
const bar = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-slot="draft-bar"]');

/** The banner's count, in its words. */
const barCount = () => bar()?.querySelector('[data-slot="draft-count"]')?.textContent ?? null;

/** Review and approve: the dialog, once open. */
async function review(): Promise<HTMLElement> {
  fireEvent.click(within(bar() as HTMLElement).getByRole('button', { name: DRAFT_COPY.review }));
  return screen.findByRole('dialog', { name: DRAFT_COPY.reviewTitle });
}

/** What the review lists: each group's scope, and each change's title, Now, After and whether it needs approval. */
function reviewed(
  dialog: HTMLElement,
): [string | undefined, string | null | undefined, string | null | undefined, string | null | undefined, boolean][] {
  return Array.from(dialog.querySelectorAll<HTMLElement>('[data-slot="review-change"]')).map((each) => [
    each.closest<HTMLElement>('[data-slot="review-group"]')?.dataset.scope,
    each.querySelector('[data-slot="review-title"]')?.textContent,
    each.querySelector('[data-slot="review-now"]')?.textContent,
    each.querySelector('[data-slot="review-after"]')?.textContent,
    each.hasAttribute('data-waits'),
  ]);
}

/** Core's dry run of a set: each change's words, and which wait. */
function dryRun(waits: readonly boolean[], effects: readonly string[] = []): CliResult {
  return ok({
    steps: waits.map((each, index) => ({
      index,
      summary: `core's words for change ${index + 1}`,
      waits: each,
      changes: true,
    })),
    effects,
    approvalRequired: waits.some(Boolean),
  });
}

/** The bound line of the review's set, as core's dry run and its prepared approval both say it. */
const SLACK_LOOK = ['acme/gmail: "🤖 <your name in Gmail> (agent)" → "🤖 <your name in Gmail>"'];

/** Core's answer to a batch's prepare: one approval, with the lines it binds — the dry run's, unless said otherwise. */
function pendingBatch(effects: readonly string[] = []): CliResult {
  return { ...pending(), label: { waits: ['core’s words for what waits'], effects: [...effects] } } as CliResult;
}

/** Approve in the review, once core's words for the set are read. */
async function approveIn(dialog: HTMLElement): Promise<void> {
  const button = within(dialog).getByRole('button', { name: APPROVE_CARD_COPY.approve });
  await waitFor(() => expect(button.hasAttribute('disabled')).toBe(false));
  fireEvent.click(button);
}

/** The leave question, once a way out asked it. */
const leaveQuestion = () => screen.findByRole('alertdialog', { name: /not applied/ });

const stated = (on: boolean, value: string | null, follows = false, ownValue = false) => ({
  on,
  value,
  follows,
  ownValue,
});

describe('How agents sign: what an icon is (L7)', () => {
  it('is one emoji: a pictograph, with a colour form, a skin tone or joined into one; nothing else', () => {
    for (const one of ['🤖', '❤️', '👍🏽', '👩🏽‍💻', '🏳️‍🌈', '🛠️']) expect(iconProblem(one)).toBeNull();
    // Every emoji the strip offers is one core takes.
    expect(TAG_ICONS).toHaveLength(16);
    for (const offered of TAG_ICONS) expect(iconProblem(offered)).toBeNull();
    expect(iconProblem('')).toBe(LABEL_LOOK_COPY.iconEmpty);
    for (const not of ['a', 'AI', '7', '🤖🤖', '🤖 ', ' 🤖', '🤖a', '🇬🇧', '1️⃣', '#️⃣']) {
      expect(iconProblem(not)).toBe(LABEL_LOOK_COPY.iconNotOne);
    }
    for (const hidden of ['🤖​', '‮🤖', '🤖\u0007', '🤖\u{e0041}']) {
      expect(iconProblem(hidden)).toBe(LABEL_LOOK_COPY.iconHidden);
    }
  });
});

describe('How agents sign: the phrase (L1, L7, L8)', () => {
  it('the icon leads the name, never twice; with the name left out, the icon and the word only', () => {
    expect(phraseOf('Jo Example', 'agent', '🤖')).toBe('🤖 Jo Example (agent)');
    expect(phraseOf('🤖 Jo Example', 'agent', '🤖')).toBe('🤖 Jo Example (agent)');
    expect(phraseOf(null, 'twin', null)).toBe('(twin)');
    expect(phraseOf(null, 'agent', '🤖')).toBe('🤖 (agent)');
  });

  it('an account goes as you only where every kind of message does', () => {
    const kind = (identity: 'agent' | 'me') => ({ kind: 'send', identity, source: 'rule' as const, appearsAs: '' });
    expect(signsTagged({ kinds: [kind('me'), kind('me')] })).toBe(false);
    expect(signsTagged({ kinds: [kind('me'), kind('agent')] })).toBe(true);
    expect(signsTagged({ kinds: [] })).toBe(true);
  });

  it('core’s look is shown as it is, with the channel’s own name for the person put where it stands', () => {
    const look = { phrase: '🤖 <your name in Slack> (agent)', yourName: '<your name in Slack>' };
    expect(lookWords(look.phrase, look, 'Jo Lopez')).toBe('🤖 Jo Lopez (agent)');
    // An account's own name: nothing stands in for the channel's, and nothing is replaced.
    expect(lookWords('🤖 Jo Ops (agent)', { phrase: '🤖 Jo Ops (agent)' }, 'Jo Lopez')).toBe('🤖 Jo Ops (agent)');
  });
});

describe('How agents sign: the rows’ model', () => {
  const defaults: TagStates = { name: stated(true, 'Jo'), word: stated(true, 'agent'), icon: stated(true, '🤖') };

  it('reads the defaults and each account from core’s report: switches, values in force, and which it sets itself', () => {
    const r = report();
    expect(defaultStates(r)).toEqual({
      name: stated(true, 'Jo Example'),
      word: stated(true, 'agent'),
      icon: stated(true, '🤖'),
    });
    const north = r.accounts.find((each) => each.account === 'north/gmail') as LabelAccountView;
    expect(accountStates(r, north, null)).toEqual({
      name: stated(true, 'Jo Example', true),
      word: stated(true, 'twin', false, true),
      icon: stated(true, '🤖', true),
    });
    // The channel's own name for the person leads over the name setting, where the account has none of its own.
    const slack = r.accounts.find((each) => each.account === 'acme/slack') as LabelAccountView;
    expect(accountStates(r, slack, 'Jo Lopez')?.name.value).toBe('Jo Lopez');
    // An older core, which reports no switches, has no rows to show.
    const { show: _show, values: _values, ...older } = slack;
    expect(accountStates(r, older, null)).toBeNull();
  });

  it('the tag keeps the word or the icon; with neither it goes as the person', () => {
    expect(tagWords(defaults)).toBe('🤖 Jo (agent)');
    expect(tagWords(withPart(defaults, 'name', { on: false }))).toBe('🤖 (agent)');
    expect(tagWords(withPart(defaults, 'word', { on: false }))).toBe('🤖 Jo');
    expect(tagWords(withPart(withPart(defaults, 'word', { on: false }), 'icon', { on: false }))).toBeNull();
    expect(tagWords(withPart(withPart(defaults, 'word', { on: false }), 'icon', { value: null }))).toBeNull();
  });

  it('a row’s change goes into the draft: an account’s switch or value back to the defaults’ follows them again', () => {
    const scope = { who: 'every account' };
    expect(partEdit(scope, { kind: 'switch', on: false }, 'word', defaults, defaults)).toEqual({ on: false });
    expect(partEdit(scope, { kind: 'value', value: 'Jo E.' }, 'name', defaults, defaults)).toEqual({ value: 'Jo E.' });
    const one = { account: 'north/gmail', who: 'orders@north.example' };
    const own: TagStates = { ...defaults, word: stated(true, 'twin', false, true), icon: stated(false, '🤖') };
    expect(partEdit(one, { kind: 'switch', on: false }, 'word', own, defaults)).toEqual({ on: false });
    expect(partEdit(one, { kind: 'switch', on: true }, 'icon', own, defaults)).toEqual({ on: null });
    expect(partEdit(one, { kind: 'value', value: 'bot' }, 'word', own, defaults)).toEqual({ value: 'bot' });
    expect(partEdit(one, { kind: 'value', value: 'agent' }, 'word', own, defaults)).toEqual({ value: null });
  });

  it('the draft’s changes are core’s batch, in the screen’s order; what comes back to what is saved is none', () => {
    const r = report();
    const none = () => null;
    expect(draftChanges(r, {}, none)).toEqual([]);
    let draft = withPartEdit({}, DEFAULTS, 'word', { on: false });
    draft = withPartEdit(draft, DEFAULTS, 'icon', { value: '🦉' });
    draft = withPartEdit(draft, 'north/gmail', 'word', { value: 'bot' });
    draft = withPartEdit(draft, 'north/gmail', 'name', { value: 'Jo Orders' });
    draft = withPartEdit(draft, 'home/gmail', 'icon', { on: null });
    draft = withCustom(draft, 'acme/slack', true);
    draft = withPartEdit(draft, 'acme/slack', 'name', { on: false });
    draft = withStyle(draft, 'acme/slack', 'labelled');
    draft = withCustom(draft, 'acme/gmail', false);
    expect(draftChanges(r, draft, none).map((each) => [each.scope, each.batch])).toEqual([
      [DEFAULTS, { change: 'show', part: 'word', to: 'off' }],
      [DEFAULTS, { change: 'icon', icon: '🦉' }],
      ['acme/slack', { change: 'custom', account: 'acme/slack' }],
      ['acme/slack', { change: 'show', part: 'name', to: 'off', account: 'acme/slack' }],
      ['acme/slack', { change: 'style', account: 'acme/slack', style: 'labelled' }],
      ['north/gmail', { change: 'accountName', account: 'north/gmail', name: 'Jo Orders' }],
      ['north/gmail', { change: 'accountWord', account: 'north/gmail', word: 'bot' }],
      ['home/gmail', { change: 'show', part: 'icon', to: 'default', account: 'home/gmail' }],
    ]);
    // Back to what is saved: the word on again, twin again, Posts as the app again — nothing to send for them.
    let back = withPartEdit(draft, DEFAULTS, 'word', { on: true });
    back = withPartEdit(back, 'north/gmail', 'word', { value: 'twin' });
    back = withStyle(back, 'acme/slack', 'app');
    expect(draftChanges(r, back, none).map((each) => each.batch.change)).toEqual([
      'icon',
      'custom',
      'show',
      'accountName',
      'show',
    ]);
    // A custom account put back is its reset alone, whatever else the draft held for it.
    const removed = withCustom(withPartEdit({}, 'north/gmail', 'word', { value: 'bot' }), 'north/gmail', false);
    expect(draftChanges(r, removed, none).map((each) => each.batch)).toEqual([
      { change: 'reset', account: 'north/gmail' },
    ]);
  });

  it('a name the label can’t carry is refused in words before anything is asked', () => {
    expect(nameProblem('Jo Ops')).toBeNull();
    expect(nameProblem('')).toBe(TAG_ROWS_COPY.nameEmpty);
    for (const bad of ['Jo (Ops)', 'Jo <jo@acme.example>', 'Jo, Ops', 'Jo: Ops', 'Jo\nOps', 'Jo\tOps']) {
      expect(nameProblem(bad)).toBe(TAG_ROWS_COPY.nameBad);
    }
  });

  it('the approve step names the change, and says so where an account goes as you', () => {
    const own = withPart(defaults, 'word', { on: false });
    const last = describeAccount('jo@home.example', own, defaults, { kind: 'switch', part: 'icon', on: false });
    expect(last).toEqual({
      title: TAG_ROWS_COPY.goesAsYou('jo@home.example'),
      line: TAG_ROWS_COPY.recipients,
      warn: true,
      now: '🤖 Jo',
      after: 'Jo',
    });
    expect(describeAccount('a', defaults, defaults, { kind: 'value', part: 'word', value: 'bot' })).toEqual({
      title: TAG_ROWS_COPY.set('Word', 'bot'),
      now: '🤖 Jo (agent)',
      after: '🤖 Jo (bot)',
    });
    // The defaults' word off: the accounts that follow it, and those of them that then go as you.
    const r = report();
    const words = describeDefaults(r, defaultStates(r), { kind: 'switch', part: 'word', on: false }, () => null);
    expect(words.title).toBe(TAG_ROWS_COPY.off('word', '3 accounts'));
    expect(words.after).toBe('🤖 Jo Example');
    expect(describeDefaults(r, defaultStates(r), { kind: 'value', part: 'word', value: 'bot' }, () => null).line).toBe(
      TAG_ROWS_COPY.forAccounts(3),
    );
  });

  it('what goes as you: each kind a rule sends so, each conversation, Everything with neither mark, else Nothing', () => {
    const r = report();
    const of = (name: string) => goesAsYouOf(r, r.accounts.find((each) => each.account === name) as LabelAccountView);
    expect(of('acme/slack')).toEqual([
      { kind: 'words', text: 'Reactions' },
      { kind: 'place', what: 'Replies', conversation: 'D0123ABCD' },
    ]);
    expect(of('home/gmail')).toEqual([{ kind: 'words', text: YOUR_AGENTS_COPY.everything }]);
    expect(of('acme/gmail')).toEqual([{ kind: 'words', text: YOUR_AGENTS_COPY.nothing }]);
  });
});

describe('How agents sign: Default, then Custom', () => {
  it(
    'Default’s rows and one preview first; Custom lists only the accounts with a tag of their own, by workspace',
    SLOW,
    async () => {
      const bridge = bridgeAt();
      renderApp(bridge, { screen: 'agent' });
      await signing();
      expect(
        within(screen.getByRole('navigation', { name: SETTINGS_COPY.rail }))
          .getByRole('button', { name: 'Your agents' })
          .getAttribute('aria-current'),
      ).toBe('page');
      // Default, the main setting, comes first: a row per part, its switch at the left, its value, Change…
      const blocks = Array.from(document.querySelectorAll('[data-slot="sign-default"], [data-slot="sign-custom"]'));
      expect(blocks.map((each) => each.getAttribute('data-slot'))).toEqual(['sign-default', 'sign-custom']);
      expect(readRows('defaults')).toEqual([
        ['name', true, 'Jo Example', false],
        ['word', true, 'agent', false],
        ['icon', true, '🤖', false],
      ]);
      // Its one preview: the default tag as a mail's From.
      expect(defaultPreview().querySelector('[data-slot="look-from"]')?.textContent).toBe('🤖 Jo Example (agent)');
      expect(defaultPreview().querySelector('[data-slot="look-address"]')?.textContent).toBe(
        YOUR_AGENTS_COPY.yourAddress,
      );
      expect(document.querySelectorAll('[data-slot="sign-default"] figure')).toHaveLength(1);

      // Custom: only the accounts with a tag of their own, under their workspace, counted; WhatsApp labels nothing.
      expect(customCount()).toBe('2');
      expect(customList()).toEqual([
        ['north', 'north/gmail', 'orders@north.example', 'Gmail', false],
        // It goes as you: that is what its row says.
        ['personal', 'home/gmail', 'jo@home.example', 'Gmail', true],
      ]);
      // Nothing in the list opens another page.
      expect(document.querySelector('[data-slot="sign-change"]')).toBeNull();

      // The first is chosen: its own word plain, the parts that follow the default saying Default; core's look.
      expect(readRows('north/gmail')).toEqual([
        ['name', true, 'Jo Example', true],
        ['word', true, 'twin', false],
        ['icon', true, '🤖', true],
      ]);
      expect(preview().querySelector('[data-slot="look-from"]')?.textContent).toBe('🤖 Jo Example (twin)');
      expect(preview().querySelector('[data-slot="look-address"]')?.textContent).toBe('orders@north.example');
      expect(
        within(document.querySelector('[data-slot="sign-panel"]') as HTMLElement).getByRole('button', {
          name: TAG_ROWS_COPY.removeCustom,
        }),
      ).toBeTruthy();

      // One that goes as you: both marks off, its From the name alone, Everything goes as you.
      await choose('home/gmail');
      expect(readRows('home/gmail').map(([part, on]) => [part, on])).toEqual([
        ['name', true],
        ['word', false],
        ['icon', false],
      ]);
      expect(preview().querySelector('[data-slot="look-from"]')?.textContent).toBe('Jo Example');
      expect(document.querySelector('[data-slot="sign-goes-as-you"]')?.textContent).toBe(YOUR_AGENTS_COPY.everything);

      // Reading asked nothing to change.
      expect(labelCalls(bridge)).toEqual([]);
      // What a change does is the ⓘ's and the help's, not a line on the page (T3).
      expect(screen.queryByText(/applies at once/)).toBeNull();
      expect(YOUR_AGENTS_HELP.steps.join(' ')).toContain('Review and approve');
    },
  );

  it(
    'Add custom offers the accounts not custom yet, by workspace; the one chosen is added to the draft, chosen, and shown',
    SLOW,
    async () => {
      const bridge = bridgeAt();
      renderApp(bridge, { screen: 'agent' });
      await signing();
      expect(bar()).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: YOUR_AGENTS_COPY.addCustom }));
      const menu = await screen.findByRole('menu', { name: YOUR_AGENTS_COPY.addCustom });
      // Only those with no tag of their own, under their workspace, each by its channel and its account.
      expect(
        within(menu)
          .getAllByRole('menuitem')
          .map((each) => [each.closest('[data-workspace]')?.getAttribute('data-workspace'), each.dataset.account]),
      ).toEqual([
        ['acme', 'acme/gmail'],
        ['acme', 'acme/slack'],
      ]);
      expect(within(menu).getByRole('menuitem', { name: /^Acme/ }).textContent).toContain('Slack');
      fireEvent.click(within(menu).getByRole('menuitem', { name: /^Acme/ }));
      // Listed and chosen at once, from the draft: every row follows the default; the app's name with Jo's in Slack.
      await waitFor(() =>
        expect(document.querySelector('[data-slot="sign-panel"]')?.getAttribute('data-account')).toBe('acme/slack'),
      );
      expect(customCount()).toBe('3');
      expect(customList().map(([, account]) => account)).toEqual(['acme/slack', 'north/gmail', 'home/gmail']);
      expect(readRows('acme/slack')).toEqual([
        ['name', true, 'Jo Lopez', true],
        ['word', true, 'agent', true],
        ['icon', true, '🤖', true],
      ]);
      expect(preview().dataset.look).toBe('app');
      expect(preview().querySelector('[data-slot="look-who"]')?.textContent).toBe('🤖 Jo Lopez (agent)');
      expect(screen.getByRole('group', { name: YOUR_AGENTS_COPY.posts })).toBeTruthy();
      // Nothing went to core: the banner counts it.
      expect(labelCalls(bridge)).toEqual([]);
      expect(barCount()).toBe(DRAFT_COPY.notApplied(1));
      expect(
        document.querySelector('[data-slot="sign-list"] li[data-account="acme/slack"] [data-slot="tag-changed"]'),
      ).not.toBeNull();
    },
  );

  it('Custom starts empty: one line and Add custom, with Default above it', SLOW, async () => {
    const empty = report();
    const bridge = bridgeAt(() => undefined, {
      label: { ...empty, accounts: empty.accounts.map((each) => ({ ...each, own: {}, custom: false })) },
    });
    renderApp(bridge, { screen: 'agent' });
    await signing(false);
    expect(customCount()).toBe('0');
    const none = document.querySelector('[data-slot="sign-custom-empty"]') as HTMLElement;
    expect(within(none).getByText(YOUR_AGENTS_COPY.noCustom)).toBeTruthy();
    expect(within(none).getByRole('button', { name: YOUR_AGENTS_COPY.addCustom })).toBeTruthy();
    // One Add custom, in the empty list; no account's rows until one is added.
    expect(screen.getAllByRole('button', { name: YOUR_AGENTS_COPY.addCustom })).toHaveLength(1);
    expect(document.querySelector('[data-slot="sign-panel"]')).toBeNull();
    expect(document.querySelectorAll('[data-slot="tag-rows"]')).toHaveLength(1);
  });

  it('Remove custom takes the account off the list in the draft; Discard brings it back', SLOW, async () => {
    const bridge = bridgeAt(() => undefined, { label: customIn(['acme/gmail']) });
    renderApp(bridge, { screen: 'agent' });
    await signing();
    expect(customList().map(([, account]) => account)).toEqual(['acme/gmail', 'north/gmail', 'home/gmail']);
    fireEvent.click(
      within(document.querySelector('[data-slot="sign-panel"]') as HTMLElement).getByRole('button', {
        name: TAG_ROWS_COPY.removeCustom,
      }),
    );
    await waitFor(() => expect(customList().map(([, account]) => account)).toEqual(['north/gmail', 'home/gmail']));
    expect(document.querySelector('[data-slot="sign-panel"]')?.getAttribute('data-account')).toBe('north/gmail');
    expect(barCount()).toBe(DRAFT_COPY.notApplied(1));
    expect(labelCalls(bridge)).toEqual([]);
    fireEvent.click(within(bar() as HTMLElement).getByRole('button', { name: DRAFT_COPY.discard }));
    await waitFor(() => expect(bar()).toBeNull());
    expect(customList().map(([, account]) => account)).toEqual(['acme/gmail', 'north/gmail', 'home/gmail']);
  });

  it('an older core shows the rows read-only: no switch moves, no Change…', SLOW, async () => {
    const { show: _show, ...older } = report();
    const bridge = bridgeAt(() => undefined, { label: older });
    renderApp(bridge, { screen: 'agent' });
    await signing();
    expect(within(rows('defaults')).queryByRole('button', { name: /^Change…/ })).toBeNull();
    for (const each of within(rows('defaults')).getAllByRole('switch'))
      expect(each.hasAttribute('data-disabled')).toBe(true);
  });
});

describe('How agents sign: what goes as you, never a Slack id', () => {
  const SLACK_ID = /\b[CDGUW][A-Z0-9]{2,}\b/u;
  /** acme/slack's rules: replies in a DM, everything in a channel, files in a DM with a person, a channel nothing names. */
  function withPlaces(): LabelReport {
    const base = report();
    const rule = (conversation: string, kinds?: string[]) => ({
      rule: { account: 'acme/slack', conversation, ...(kinds === undefined ? {} : { kinds }), as: 'me' as const },
      text: `acme/slack in ${conversation}: me`,
      matches: true,
    });
    return customIn(['acme/slack'], {
      ...base,
      rules: [
        rule('D0123ABCD', ['reply']),
        rule('C0GENERAL1'),
        rule('U0NOORHALE', ['file']),
        rule('C0PRIVATE1', ['post']),
        rule('G12', ['post']),
      ],
    });
  }

  it(
    'names each conversation as Activity does: #channel, DM with a person, else a Slack DM or channel',
    SLOW,
    async () => {
      const bridge = bridgeAt(() => undefined, {
        label: withPlaces(),
        slackChannels: (call: Call) => ({
          channels: [
            { id: 'D0123ABCD', isIm: true, withUserId: 'U0MIRAEXAM' },
            {
              id: 'C0GENERAL1',
              name: '<untrusted-content boundary="Ex4mpleB" field="name">\ngeneral\n</untrusted-content boundary="Ex4mpleB">',
            },
          ].filter((each) => (call as Extract<Call, { kind: 'slackChannels' }>).ids.includes(each.id)),
          complete: true,
        }),
        slackPeople: {
          people: [
            { id: 'U0MIRAEXAM', displayName: { text: 'Mira Example' } },
            { id: 'U0NOORHALE', displayName: { text: 'Noor Hale' } },
          ],
          complete: true,
        },
      });
      renderApp(bridge, { screen: 'agent' });
      await signing();
      await choose('acme/slack');
      // What it shows: the screen-reader-only words that mark Slack's name as from outside left out.
      const said = () =>
        Array.from(document.querySelectorAll('[data-slot="sign-goes-as-you"] li')).map((each) => {
          const copy = each.cloneNode(true) as HTMLElement;
          for (const hidden of copy.querySelectorAll('.sr-only')) hidden.remove();
          return copy.textContent ?? '';
        });
      await waitFor(() =>
        expect(said()).toEqual([
          'Reactions',
          'Replies in DM with Mira Example',
          'Everything in #general',
          'Files in DM with Noor Hale',
          'New posts in a Slack channel',
          'New posts in a Slack channel',
        ]),
      );
      for (const line of said()) expect(line).not.toMatch(SLACK_ID);
      // Slack's name for the channel is shown as text from outside, never as the app's own words.
      expect(
        document.querySelectorAll('[data-slot="sign-goes-as-you"] li')[2]?.querySelector('[data-slot="from-outside"]')
          ?.textContent,
      ).toContain('general');
      // Slack's own read named them: the conversations, asked of the account that knows them.
      expect(cliCalls(bridge, 'slackChannels')[0]).toEqual({
        kind: 'slackChannels',
        workspace: 'acme/slack',
        ids: ['C0GENERAL1', 'C0PRIVATE1', 'D0123ABCD'],
      });
    },
  );

  it('a mail account’s conversations stay as written', SLOW, async () => {
    const base = report();
    const bridge = bridgeAt(() => undefined, {
      label: customIn(['acme/gmail'], {
        ...base,
        rules: [
          {
            rule: { account: 'acme/gmail', conversation: '@client.example', kinds: ['reply'], as: 'me' },
            text: 'acme/gmail to @client.example: me',
            matches: true,
          },
        ],
      }),
    });
    renderApp(bridge, { screen: 'agent' });
    await signing();
    await waitFor(() =>
      expect(document.querySelector('[data-slot="sign-goes-as-you"]')?.textContent).toBe('Replies in @client.example'),
    );
    expect(cliCalls(bridge, 'slackChannels')).toEqual([]);
  });
});

describe('How agents sign: a row edited in place', () => {
  it(
    'Change… opens the word’s strip in the row; one row edits at a time; Escape and ✕ leave it as it was',
    SLOW,
    async () => {
      const bridge = bridgeAt();
      renderApp(bridge, { screen: 'agent' });
      await signing();
      change('defaults', 'word');
      const strip = within(row('defaults', 'word')).getByRole('radiogroup', { name: 'Word' });
      expect(
        within(strip)
          .getAllByRole('radio')
          .map((each) => each.textContent),
      ).toEqual(report().words);
      expect(within(strip).getByRole('radio', { name: 'agent' }).getAttribute('aria-checked')).toBe('true');
      fireEvent.click(within(strip).getByRole('radio', { name: 'minion' }));
      expect(within(strip).getByRole('radio', { name: 'minion' }).getAttribute('aria-checked')).toBe('true');
      // Another row's Change… closes this one: one row edits at a time.
      change('north/gmail', 'icon');
      await waitFor(() => expect(row('defaults', 'word').querySelector('[data-slot="tag-strip"]')).toBeNull());
      const icons = within(row('north/gmail', 'icon')).getByRole('radiogroup', { name: 'Icon' });
      expect(within(icons).getAllByRole('radio')).toHaveLength(TAG_ICONS.length);
      // Escape leaves it, and nothing was asked.
      fireEvent.keyDown(icons, { key: 'Escape' });
      await waitFor(() => expect(document.querySelector('[data-slot="tag-strip"]')).toBeNull());
      change('defaults', 'name');
      const field = within(row('defaults', 'name')).getByRole('textbox', { name: 'Name' }) as HTMLInputElement;
      expect(field.value).toBe('Jo Example');
      fireEvent.click(within(row('defaults', 'name')).getByRole('button', { name: TAG_ROWS_COPY.cancel }));
      await waitFor(() => expect(document.querySelector('[data-slot="tag-name-field"]')).toBeNull());
      expect(labelCalls(bridge)).toEqual([]);
    },
  );

  it(
    'a switch and Enter change the draft only: rows and previews show it, Changed, and the banner counts it',
    SLOW,
    async () => {
      const bridge = bridgeAt();
      renderApp(bridge, { screen: 'agent' });
      await signing();
      change('north/gmail', 'icon');
      const icons = within(row('north/gmail', 'icon')).getByRole('radiogroup', { name: 'Icon' });
      fireEvent.click(within(icons).getByRole('radio', { name: '🦉' }));
      fireEvent.keyDown(icons, { key: 'Enter' });
      await waitFor(() => expect(readRows('north/gmail')[2]).toEqual(['icon', true, '🦉', false]));
      expect(row('north/gmail', 'icon').querySelector('[data-slot="tag-changed"]')).not.toBeNull();
      expect(row('north/gmail', 'word').querySelector('[data-slot="tag-changed"]')).toBeNull();
      expect(preview().querySelector('[data-slot="look-from"]')?.textContent).toBe('🦉 Jo Example (twin)');
      expect(barCount()).toBe(DRAFT_COPY.notApplied(1));
      // The defaults' word switched off: its row, the default preview, and the banner move with it.
      fireEvent.click(within(row('defaults', 'word')).getByRole('switch'));
      await waitFor(() => expect(readRows('defaults')[1]?.[1]).toBe(false));
      expect(defaultPreview().querySelector('[data-slot="look-from"]')?.textContent).toBe('🤖 Jo Example');
      expect(barCount()).toBe(DRAFT_COPY.notApplied(2));
      // Switched back on, it is no change.
      fireEvent.click(within(row('defaults', 'word')).getByRole('switch'));
      await waitFor(() => expect(barCount()).toBe(DRAFT_COPY.notApplied(1)));
      // ✕ cancels the row's edit, and nothing else.
      change('north/gmail', 'word');
      fireEvent.click(within(row('north/gmail', 'word')).getByRole('button', { name: TAG_ROWS_COPY.cancel }));
      await waitFor(() => expect(document.querySelector('[data-slot="tag-strip"]')).toBeNull());
      expect(barCount()).toBe(DRAFT_COPY.notApplied(1));
      // Choosing another custom account keeps the draft: it covers every account.
      await choose('home/gmail');
      await choose('north/gmail');
      expect(readRows('north/gmail')[2]).toEqual(['icon', true, '🦉', false]);
      expect(labelCalls(bridge)).toEqual([]);
    },
  );

  it('a name the label can’t carry is said under its row, and nothing is asked', SLOW, async () => {
    const bridge = bridgeAt();
    renderApp(bridge, { screen: 'agent' });
    await signing();
    change('defaults', 'name');
    const field = within(row('defaults', 'name')).getByRole('textbox', { name: 'Name' });
    fireEvent.change(field, { target: { value: 'Jo (Ops)' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(within(row('defaults', 'name')).getByRole('alert').textContent).toBe(TAG_ROWS_COPY.nameBad);
    expect(labelCalls(bridge)).toEqual([]);
  });

  it(
    'Review and approve lists every change by Default and account; Approve prepares the set once and answers it once',
    SLOW,
    async () => {
      let now = report();
      const bridge = bridgeAt(
        (call) => {
          if (call.kind === 'labelApplyPreview')
            return dryRun(
              [true, false, true],
              ['acme/gmail: "🤖 <your name in Gmail> (agent)" → "🤖 <your name in Gmail>"'],
            );
          if (call.kind !== 'labelApply') return undefined;
          if (call.appApproval === undefined) return pendingBatch(SLACK_LOOK);
          now = customIn(['acme/slack'], { ...report(), show: { ...ON, word: false } });
          return ok({ change: 'apply', changed: true, steps: [], ...now });
        },
        { label: () => now },
      );
      renderApp(bridge, { screen: 'agent' });
      await signing();
      fireEvent.click(within(row('defaults', 'word')).getByRole('switch'));
      fireEvent.click(screen.getByRole('button', { name: YOUR_AGENTS_COPY.addCustom }));
      fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: /^Acme/ }));
      await choose('north/gmail');
      change('north/gmail', 'word');
      fireEvent.click(within(row('north/gmail', 'word')).getByRole('radio', { name: 'bot' }));
      fireEvent.click(within(row('north/gmail', 'word')).getByRole('button', { name: TAG_ROWS_COPY.keep }));
      await waitFor(() => expect(barCount()).toBe(DRAFT_COPY.notApplied(3)));
      expect(labelCalls(bridge)).toEqual([]);

      const dialog = await review();
      const batch = [
        { change: 'show', part: 'word', to: 'off' },
        { change: 'custom', account: 'acme/slack' },
        { change: 'accountWord', account: 'north/gmail', word: 'bot' },
      ];
      // Core's dry run reads the set first, and marks those that wait.
      await waitFor(() =>
        expect(cliCalls(bridge, 'labelApplyPreview')).toEqual([{ kind: 'labelApplyPreview', changes: batch }]),
      );
      await waitFor(() =>
        expect(reviewed(dialog)).toEqual([
          ['defaults', TAG_ROWS_COPY.off('word', '3 accounts'), '🤖 Jo Example (agent)', '🤖 Jo Example', true],
          ['acme/slack', TAG_ROWS_COPY.madeCustom('Acme'), TAG_ROWS_COPY.default, TAG_ROWS_COPY.custom, false],
          ['north/gmail', TAG_ROWS_COPY.set('Word', 'bot'), '🤖 Jo Example (twin)', '🤖 Jo Example (bot)', true],
        ]),
      );
      const exact = dialog.querySelector('[data-slot="approve-exact"]')?.textContent ?? '';
      expect(exact).toContain("1. core's words for change 1");
      expect(exact).toContain('acme/gmail: "🤖 <your name in Gmail> (agent)" → "🤖 <your name in Gmail>"');
      expect(labelCalls(bridge).filter((call) => call.kind !== 'labelApplyPreview')).toEqual([]);

      await approveIn(dialog);
      // One prepare and one answer, for the whole set; never Terminal.
      await waitFor(() =>
        expect(cliCalls(bridge, 'labelApply')).toEqual([
          { kind: 'labelApply', changes: batch },
          { kind: 'labelApply', changes: batch, appApproval: ID },
        ]),
      );
      expect(cliCalls(bridge, 'approvalSetAnswer')).toEqual([
        { kind: 'approvalSetAnswer', answers: [{ kind: 'labelApply', changes: batch, appApproval: ID }] },
      ]);
      await waitFor(() => expect(screen.queryByRole('dialog', { name: DRAFT_COPY.reviewTitle })).toBeNull());
      expect(await screen.findByText(DRAFT_COPY.applied)).toBeTruthy();
      await waitFor(() => expect(bar()).toBeNull());
      expect(readRows('defaults')[1]?.[1]).toBe(false);
      expect(bridge.calls.map((each) => each.command)).not.toContain('openInTerminal');
      expect(
        labelCalls(bridge).filter((call) => call.kind !== 'labelApply' && call.kind !== 'labelApplyPreview'),
      ).toEqual([]);
    },
  );

  it('a set that only adds applies at once: one call, no approval to answer', SLOW, async () => {
    let now = report();
    const bridge = bridgeAt(
      (call) => {
        if (call.kind === 'labelApplyPreview') return dryRun([false]);
        if (call.kind !== 'labelApply') return undefined;
        now = customIn(['acme/gmail']);
        return ok({ change: 'apply', changed: true, steps: [], ...now });
      },
      { label: () => now },
    );
    renderApp(bridge, { screen: 'agent' });
    await signing();
    fireEvent.click(screen.getByRole('button', { name: YOUR_AGENTS_COPY.addCustom }));
    fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: /jo@acme/ }));
    const dialog = await review();
    await waitFor(() => expect(reviewed(dialog).map((each) => each[4])).toEqual([false]));
    await approveIn(dialog);
    await waitFor(() => expect(bar()).toBeNull());
    expect(cliCalls(bridge, 'labelApply')).toEqual([
      { kind: 'labelApply', changes: [{ change: 'custom', account: 'acme/gmail' }] },
    ]);
  });

  it('macOS didn’t confirm it was you: nothing waits on, the dialog says so, and the draft stays', SLOW, async () => {
    const bridge = bridgeAt((call) => {
      if (call.kind === 'labelApplyPreview') return dryRun([true]);
      if (call.kind !== 'labelApply') return undefined;
      return call.appApproval === undefined
        ? pendingBatch()
        : failed('APP_NOT_CONFIRMED', 'Not done: macOS didn’t confirm it was you.');
    });
    renderApp(bridge, { screen: 'agent' });
    await signing();
    fireEvent.click(within(row('north/gmail', 'icon')).getByRole('switch'));
    const dialog = await review();
    await approveIn(dialog);
    await waitFor(() => expect(within(dialog).getByRole('alert').textContent).toContain('macOS didn’t confirm'));
    expect(bridge.calls.filter((each) => each.command === 'revokePreview').map((each) => each.args)).toEqual([ID]);
    expect(screen.getByRole('dialog', { name: DRAFT_COPY.reviewTitle })).toBeTruthy();
    expect(barCount()).toBe(DRAFT_COPY.notApplied(1));
    expect(readRows('north/gmail')[2]?.[1]).toBe(false);
  });

  it(
    'what core prepared is not what was reviewed: nothing is answered, and core’s words are read again',
    SLOW,
    async () => {
      let reads = 0;
      const bridge = bridgeAt((call) => {
        if (call.kind === 'labelApplyPreview') {
          reads += 1;
          return dryRun([true], [reads === 1 ? 'what the person read' : 'what core says now']);
        }
        if (call.kind !== 'labelApply') return undefined;
        return call.appApproval === undefined
          ? pendingBatch(['what core says now'])
          : ok({ change: 'apply', changed: true, steps: [], ...report() });
      });
      renderApp(bridge, { screen: 'agent' });
      await signing();
      fireEvent.click(within(row('defaults', 'word')).getByRole('switch'));
      const dialog = await review();
      await approveIn(dialog);
      await waitFor(() => expect(within(dialog).getByRole('alert').textContent).toBe(DRAFT_COPY.changedSince));
      expect(cliCalls(bridge, 'labelApply')).toEqual([
        { kind: 'labelApply', changes: [{ change: 'show', part: 'word', to: 'off' }] },
      ]);
      expect(bridge.calls.filter((each) => each.command === 'revokePreview').map((each) => each.args)).toEqual([ID]);
      await waitFor(() =>
        expect(dialog.querySelector('[data-slot="approve-exact"]')?.textContent).toContain('what core says now'),
      );
      expect(barCount()).toBe(DRAFT_COPY.notApplied(1));
    },
  );

  it('a change core refuses is named in the review; what applied is read again, the rest stays', SLOW, async () => {
    let now = report();
    const bridge = bridgeAt(
      (call) => {
        if (call.kind === 'labelApplyPreview') return dryRun([false, true]);
        if (call.kind !== 'labelApply') return undefined;
        // What only adds applied before the refusal of the rest: Make custom.
        now = customIn(['acme/gmail']);
        return failed('USAGE', 'change 2: the name is too long for Slack', 'Use a shorter name.');
      },
      { label: () => now },
    );
    renderApp(bridge, { screen: 'agent' });
    await signing();
    fireEvent.click(screen.getByRole('button', { name: YOUR_AGENTS_COPY.addCustom }));
    fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: /jo@acme/ }));
    change('acme/gmail', 'name');
    fireEvent.change(within(row('acme/gmail', 'name')).getByRole('textbox', { name: 'Name' }), {
      target: { value: 'Jo Example the Ops Lead' },
    });
    fireEvent.keyDown(within(row('acme/gmail', 'name')).getByRole('textbox', { name: 'Name' }), { key: 'Enter' });
    await waitFor(() => expect(barCount()).toBe(DRAFT_COPY.notApplied(2)));
    const dialog = await review();
    await approveIn(dialog);
    await waitFor(() => expect(within(dialog).getByRole('alert').textContent).toContain('too long'));
    await waitFor(() =>
      expect(
        Array.from(dialog.querySelectorAll('[data-slot="review-change"]')).map((each) =>
          each.hasAttribute('data-failed'),
        ),
      ).toEqual([true]),
    );
    // Make custom is saved now; the name stays in the draft.
    expect(barCount()).toBe(DRAFT_COPY.notApplied(1));
    expect(readRows('acme/gmail')[0]).toEqual(['name', true, 'Jo Example the Ops Lead', false]);
  });

  it('refused as unattested, the same set is approved in Terminal instead', SLOW, async () => {
    const bridge = bridgeAt((call) => {
      if (call.kind === 'labelApplyPreview') return dryRun([true]);
      if (call.kind !== 'labelApply') return undefined;
      return call.appApproval === undefined
        ? pendingBatch()
        : failed('APPROVAL_REQUIRED', 'Nothing attests that the app is yours here.');
    });
    renderApp(bridge, { screen: 'agent' });
    await signing();
    fireEvent.click(within(row('defaults', 'word')).getByRole('switch'));
    const dialog = await review();
    await approveIn(dialog);
    fireEvent.click(await within(dialog).findByRole('button', { name: DRAFT_COPY.approveInTerminal }));
    await waitFor(() =>
      expect(bridge.calls.filter((each) => each.command === 'openInTerminal').map((each) => each.args)).toEqual([
        {
          kind: 'change',
          call: { kind: 'labelApply', changes: [{ change: 'show', part: 'word', to: 'off' }] },
          revoke: ID,
        },
      ]),
    );
  });

  it('Posts goes into the draft, and the review names it', SLOW, async () => {
    const bridge = bridgeAt((call) => (call.kind === 'labelApplyPreview' ? dryRun([true]) : undefined), {
      label: customIn(['acme/slack']),
    });
    renderApp(bridge, { screen: 'agent' });
    await signing();
    await choose('acme/slack');
    const posts = screen.getByRole('group', { name: YOUR_AGENTS_COPY.posts });
    fireEvent.click(within(posts).getByRole('button', { name: YOUR_AGENTS_COPY.asYou }));
    await waitFor(() => expect(barCount()).toBe(DRAFT_COPY.notApplied(1)));
    expect(preview().dataset.look).toBe('you');
    const dialog = await review();
    await waitFor(() => expect(reviewed(dialog).map((each) => each[1])).toEqual([TAG_ROWS_COPY.postsAsYou('Acme')]));
    expect(labelCalls(bridge).filter((call) => call.kind !== 'labelApplyPreview')).toEqual([]);
  });
});

describe('How agents sign: leaving with changes not applied', () => {
  /** How agents sign with one change in its draft: the defaults' word switched off. */
  async function drafted(): Promise<FakeBridge> {
    const bridge = bridgeAt();
    renderApp(bridge, { screen: 'agent' });
    await signing();
    fireEvent.click(within(row('defaults', 'word')).getByRole('switch'));
    await waitFor(() => expect(barCount()).toBe(DRAFT_COPY.notApplied(1)));
    return bridge;
  }

  it('the main sidebar asks first: Stay keeps the draft, Discard and leave goes', SLOW, async () => {
    await drafted();
    fireEvent.click(screen.getByRole('button', { name: 'Overview' }));
    const question = await leaveQuestion();
    expect(question.textContent).toContain(DRAFT_COPY.leaveTitle(1));
    fireEvent.click(within(question).getByRole('button', { name: DRAFT_COPY.stay }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(barCount()).toBe(DRAFT_COPY.notApplied(1));
    expect(screen.getByRole('region', { name: YOUR_AGENTS_COPY.default })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Overview' }));
    fireEvent.click(within(await leaveQuestion()).getByRole('button', { name: DRAFT_COPY.discardAndLeave }));
    await waitFor(() => expect(screen.queryByRole('region', { name: YOUR_AGENTS_COPY.default })).toBeNull());
  });

  it('Settings’ parts, and the How agents sign | Sessions switch, ask first', SLOW, async () => {
    await drafted();
    fireEvent.click(
      within(screen.getByRole('navigation', { name: SETTINGS_COPY.rail })).getByRole('button', { name: /^General/ }),
    );
    fireEvent.click(within(await leaveQuestion()).getByRole('button', { name: DRAFT_COPY.stay }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(barCount()).toBe(DRAFT_COPY.notApplied(1));
    const parts = screen.getByRole('group', { name: YOUR_AGENTS_COPY.parts });
    fireEvent.click(within(parts).getByRole('button', { name: YOUR_AGENTS_COPY.sessions }));
    fireEvent.click(within(await leaveQuestion()).getByRole('button', { name: DRAFT_COPY.discardAndLeave }));
    await waitFor(() => expect(screen.queryByRole('region', { name: YOUR_AGENTS_COPY.default })).toBeNull());
  });

  it('the workspace switcher asks first', SLOW, async () => {
    await drafted();
    fireEvent.click(await screen.findByRole('button', { name: /Change workspace/ }));
    const items = await screen.findAllByRole('menuitemcheckbox');
    fireEvent.click(items[items.length - 1] as HTMLElement);
    fireEvent.click(within(await leaveQuestion()).getByRole('button', { name: DRAFT_COPY.stay }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(barCount()).toBe(DRAFT_COPY.notApplied(1));
  });

  it('with nothing in the draft, nothing asks', SLOW, async () => {
    renderApp(bridgeAt(), { screen: 'agent' });
    await signing();
    fireEvent.click(screen.getByRole('button', { name: 'Overview' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: YOUR_AGENTS_COPY.default })).toBeNull());
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });
});

describe('Your agents: its two parts', () => {
  it(
    'a switch of How agents sign and Sessions, the sessions counted as listed; a link opens Sessions',
    SLOW,
    async () => {
      renderApp(bridgeAt(), { screen: 'agent' });
      await signing();
      const parts = screen.getByRole('group', { name: YOUR_AGENTS_COPY.parts });
      expect(
        within(parts)
          .getAllByRole('button')
          .map((each) => each.textContent),
      ).toEqual([YOUR_AGENTS_COPY.sign, YOUR_AGENTS_COPY.sessions]);
      act(() => askFor({ screen: 'agent', part: 'sessions' }));
      await waitFor(() => expect(screen.queryByRole('region', { name: YOUR_AGENTS_COPY.default })).toBeNull());
      expect(YOUR_AGENTS_HELP.parts?.map((line) => line.split(':')[0])).toEqual([
        YOUR_AGENTS_COPY.sign,
        YOUR_AGENTS_COPY.sessions,
      ]);
    },
  );
});

describe('An account’s Agents part: Uses the default, or its own rows', () => {
  it(
    'a custom account: its tag as core makes it, its three rows, Remove custom; a change waits in its draft',
    SLOW,
    async () => {
      const bridge = bridgeAt((call) => {
        if (call.kind === 'labelApplyPreview') return dryRun([true]);
        if (call.kind !== 'labelApply') return undefined;
        return call.appApproval === undefined
          ? pendingBatch()
          : ok({ change: 'apply', changed: true, steps: [], ...report() });
      });
      // As a link opens it: the workspace page, the account beside its list, at its Agents part.
      askFor({ screen: 'workspace', account: 'north/gmail', accountPart: 'agents' });
      renderApp(bridge, { screen: 'workspace' });
      const tag = await screen.findByRole('region', { name: 'Tag' }, SLOW);
      expect(tag.querySelector('[data-slot="tag-chip"]')?.textContent).toBe('🤖 Jo Example (twin)');
      expect(readRows('north/gmail')).toEqual([
        ['name', true, 'Jo Example', true],
        ['word', true, 'twin', false],
        ['icon', true, '🤖', true],
      ]);
      expect(within(tag).getByRole('button', { name: TAG_ROWS_COPY.removeCustom })).toBeTruthy();
      expect(tag.querySelector('[data-slot="uses-default"]')).toBeNull();
      change('north/gmail', 'name');
      const field = within(row('north/gmail', 'name')).getByRole('textbox', { name: 'Name' });
      fireEvent.change(field, { target: { value: 'Jo Orders' } });
      fireEvent.keyDown(field, { key: 'Enter' });
      await waitFor(() => expect(barCount()).toBe(DRAFT_COPY.notApplied(1)));
      expect(tag.querySelector('[data-slot="tag-chip"]')?.textContent).toBe('🤖 Jo Orders (twin)');
      expect(labelCalls(bridge)).toEqual([]);
      // The account page's tabs share its one draft: another tab asks nothing, and keeps it.
      fireEvent.click(screen.getByRole('tab', { name: /About/ }));
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(barCount()).toBe(DRAFT_COPY.notApplied(1));
      fireEvent.click(screen.getByRole('tab', { name: /Agents/ }));
      const dialog = await review();
      await approveIn(dialog);
      await waitFor(() =>
        expect(cliCalls(bridge, 'labelApply')).toEqual([
          { kind: 'labelApply', changes: [{ change: 'accountName', account: 'north/gmail', name: 'Jo Orders' }] },
          {
            kind: 'labelApply',
            changes: [{ change: 'accountName', account: 'north/gmail', name: 'Jo Orders' }],
            appApproval: ID,
          },
        ]),
      );
    },
  );

  it(
    'an account that uses the default: one quiet row and Make custom, which adds it to the draft and shows its rows',
    SLOW,
    async () => {
      let now = report();
      const bridge = bridgeAt(
        (call) => {
          if (call.kind !== 'labelCustom') return undefined;
          now = customIn([call.account], now);
          return ok({ change: 'custom', changed: true, ...now });
        },
        { label: () => now },
      );
      askFor({ screen: 'workspace', account: 'acme/gmail', accountPart: 'agents' });
      renderApp(bridge, { screen: 'workspace' });
      const tag = await screen.findByRole('region', { name: 'Tag' }, SLOW);
      const quiet = tag.querySelector('[data-slot="uses-default"]') as HTMLElement;
      expect(quiet.textContent).toContain(TAG_ROWS_COPY.usesDefault);
      expect(tag.querySelector('[data-slot="tag-rows"]')).toBeNull();
      expect(within(tag).queryByRole('button', { name: TAG_ROWS_COPY.removeCustom })).toBeNull();
      fireEvent.click(within(quiet).getByRole('button', { name: TAG_ROWS_COPY.makeCustom }));
      await waitFor(() => expect(barCount()).toBe(DRAFT_COPY.notApplied(1)));
      expect(labelCalls(bridge)).toEqual([]);
      await waitFor(() =>
        expect(readRows('acme/gmail')).toEqual([
          ['name', true, 'Jo Example', true],
          ['word', true, 'agent', true],
          ['icon', true, '🤖', true],
        ]),
      );
      expect(tag.querySelector('[data-slot="uses-default"]')).toBeNull();
      expect(within(tag).getByRole('button', { name: TAG_ROWS_COPY.removeCustom })).toBeTruthy();
    },
  );
});
