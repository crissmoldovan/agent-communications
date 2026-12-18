/**
 * How agents sign against the mock (board `settings.html`'s and `workspace-settings.html`'s model, made-up names): three
 * workspaces, Gmail, Slack and Resend accounts, and core's label report with each account's switches, values and look.
 */

export const FOLDERS = {
  configDir: '/example/home/.config/agent-communications',
  stateDir: '/example/home/.config/agent-communications/state',
  dataDir: '/example/home/.local/share/agent-communications',
  secretsDir: '/example/home/.config/agent-communications/secrets',
};

export const APPROVAL = 'ap_0123456789ABCDEFGHJKMNPQRS';

const ON = { name: true, word: true, icon: true };

type Platform = 'gmail' | 'slack' | 'resend';

/** One account's line in the label report. */
function account(
  name: string,
  platform: Platform,
  more: {
    show?: Partial<typeof ON>;
    word?: string;
    icon?: string | null;
    ownName?: string;
    own?: Record<string, unknown>;
    /** A tag of its own with nothing set yet (Add custom); one that sets anything is custom already. */
    custom?: boolean;
    style?: 'app' | 'labelled';
    me?: string[];
  } = {},
) {
  const show = { ...ON, ...more.show };
  const icon = more.icon === undefined ? '🤖' : more.icon;
  const word = more.word ?? 'agent';
  const labelled = show.word || (show.icon && icon !== null);
  const channel = platform === 'gmail' ? 'Gmail' : platform === 'slack' ? 'Slack' : 'Resend';
  const yourName = `<your name in ${channel}>`;
  const named = show.name ? (more.ownName ?? (platform === 'slack' ? yourName : 'Ana Example')) : null;
  const phrase = labelled
    ? [show.icon ? icon : null, named, show.word ? `(${word})` : null].filter(Boolean).join(' ')
    : null;
  const kinds = (platform === 'slack' ? ['post', 'reply', 'reaction', 'edit', 'file'] : ['send', 'reply']).map(
    (kind) => {
      const me = !labelled || (more.me ?? []).includes(kind);
      return {
        kind,
        identity: me ? 'me' : 'agent',
        source: !labelled ? 'switches' : me ? 'rule' : 'default',
        appearsAs: me ? 'as you, with no label' : `as your agent: ${phrase}`,
      };
    },
  );
  return {
    account: name,
    platform,
    channel,
    phrase,
    kinds,
    conversations: [],
    ...(platform === 'slack' ? { style: more.style ?? 'app', appRoute: true, repeatName: show.name } : {}),
    show,
    values: { name: more.ownName ?? 'Ana Example', word, icon },
    own: more.own ?? {},
    custom: more.custom ?? Object.keys(more.own ?? {}).length > 0,
    labelled,
    look: {
      phrase,
      ...(show.name && more.ownName === undefined && platform === 'slack' ? { yourName } : {}),
      ...(platform === 'slack' && (more.style ?? 'app') === 'app' && phrase !== null
        ? { app: { phrase, picture: null } }
        : {}),
    },
  };
}

export const LABEL = {
  word: 'agent',
  words: ['agent', 'assistant', 'twin', 'minion', 'bot', 'fake', 'AI'],
  name: 'Ana Example',
  icon: '🤖',
  show: ON,
  rules: [
    { rule: { account: 'acme/slack', kinds: ['reaction'], as: 'me' }, text: 'acme/slack reaction: me', matches: true },
    { rule: { account: 'northwind/slack', kinds: ['reaction'], as: 'me' }, text: 'northwind/slack: me', matches: true },
    {
      rule: { account: 'northwind/slack', conversation: 'D0NOORHALE', kinds: ['reply'], as: 'me' },
      text: 'northwind/slack in D0NOORHALE: me',
      matches: true,
    },
  ],
  accounts: [
    account('acme/gmail', 'gmail', { custom: true }),
    account('acme/gmail-billing', 'gmail'),
    account('acme/gmail-support', 'gmail'),
    account('acme/resend', 'resend'),
    account('acme/slack', 'slack', { me: ['reaction'] }),
    account('northwind/gmail-orders', 'gmail', { word: 'assistant', own: { word: { value: 'assistant' } } }),
    account('northwind/gmail', 'gmail'),
    account('northwind/slack', 'slack', {
      show: { name: false },
      style: 'labelled',
      own: { name: { on: false } },
      me: ['reaction'],
    }),
    account('personal/gmail', 'gmail', { show: { word: false }, own: { word: { on: false } } }),
    account('personal/gmail-receipts', 'gmail', {
      show: { word: false, icon: false },
      own: { word: { on: false }, icon: { on: false } },
    }),
  ],
  ignored: [],
};

const TENANTS = [
  {
    word: 'acme',
    label: 'Acme Studio',
    implied: false,
    hasProfile: true,
    accounts: [
      { name: 'acme/gmail', id: 'ibx_AAAAAAAAAAAAAAAA', platform: 'gmail' },
      { name: 'acme/gmail-billing', id: 'ibx_BBBBBBBBBBBBBBBB', platform: 'gmail' },
      { name: 'acme/gmail-support', id: 'ibx_CCCCCCCCCCCCCCCC', platform: 'gmail' },
      { name: 'acme/resend', id: 'acc_DDDDDDDDDDDDDDDD', platform: 'resend' },
      { name: 'acme/slack', id: 'acc_EEEEEEEEEEEEEEEE', platform: 'slack' },
    ],
    jobs: {},
  },
  {
    word: 'northwind',
    label: 'Northwind',
    implied: false,
    hasProfile: false,
    accounts: [
      { name: 'northwind/gmail-orders', id: 'ibx_FFFFFFFFFFFFFFFF', platform: 'gmail' },
      { name: 'northwind/gmail', id: 'ibx_GGGGGGGGGGGGGGGG', platform: 'gmail' },
      { name: 'northwind/slack', id: 'acc_HHHHHHHHHHHHHHHH', platform: 'slack' },
    ],
    jobs: {},
  },
  {
    word: 'personal',
    label: 'Personal',
    implied: true,
    hasProfile: false,
    accounts: [
      { name: 'personal/gmail', id: 'ibx_JJJJJJJJJJJJJJJJ', platform: 'gmail' },
      { name: 'personal/gmail-receipts', id: 'ibx_KKKKKKKKKKKKKKKK', platform: 'gmail' },
    ],
    jobs: {},
  },
];

const inbox = (alias: string, email: string) => ({
  alias,
  email,
  sendPolicy: 'chat',
  sendPolicyInherited: true,
  changePolicy: 'chat',
  changePolicyInherited: true,
  health: 'ok',
});

/** Everything installed at 0.37.0, the workspaces, the accounts, and the label; `cliResults` for a change's answer. */
export function signScenario(cliResults: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    installation: {
      installed: true,
      version: '0.37.0',
      present: ['core', 'gmail', 'slack', 'resend', 'events-daemon'],
      folders: FOLDERS,
      problem: null,
    },
    take_deep_link: null,
    revoke_preview: { status: 'ok', exit: 0, data: { approvalId: APPROVAL, state: 'revoked' } },
    cli: {
      approvalsPending: [],
      updateStatus: {
        level: 'auto',
        set: 'auto',
        by: 'default',
        cap: null,
        pausedUntil: null,
        lastChecked: null,
        latest: null,
        running: '0.37.0',
        security: null,
        lastError: null,
        job: { state: 'not-set-up', where: null, installedAt: null, lastRun: null, working: null },
      },
      standingList: { approvals: [] },
      eventsStatus: { owner: 'not-running' },
      doctor: { core: { ok: true, checks: [] } },
      tenantsList: TENANTS,
      label: LABEL,
      behaviour: { rules: [], unreadable: [], accounts: [] },
      accounts: {
        gmail: [
          inbox('acme/gmail', 'ana@acme.example'),
          inbox('acme/gmail-billing', 'billing-and-accounts-receivable@acme.example'),
          inbox('acme/gmail-support', 'support@acme.example'),
          inbox('northwind/gmail-orders', 'orders@northwind.example'),
          inbox('northwind/gmail', 'ana@northwind.example'),
          inbox('personal/gmail', 'ana@home.example'),
          inbox('personal/gmail-receipts', 'receipts@home.example'),
        ],
        slack: [
          { alias: 'acme/slack', workspaceName: 'Acme', mode: 'send', you: 'Ana Example' },
          { alias: 'northwind/slack', workspaceName: 'Northwind', mode: 'send', you: 'Ana Example' },
        ],
        resend: { accounts: [{ name: 'acme/resend', mode: 'send' }] },
      },
    },
    cliResults,
  };
}

/** Core's answer to a change that waits: its preview and the approval the app prepared. */
export function waiting(preview: string): Record<string, unknown> {
  return { status: 'approvalPending', approvalId: APPROVAL, preview, expiresAt: '2026-11-17T23:10:00.000Z' };
}
