import { type AccountConfig, type Config, type InboxConfig, narrowestAccountMode } from './config.ts';
import { MIN_UNCLAIMED_MINUTES, takingAccountsOf } from './taking.ts';

/**
 * A configuration at its strictest (design 2026-11-20-backups-before-updates §4, decision of the fourth review round):
 * what `backup restore --settings` writes when it repairs a `config.json` that was missing, or did not load. What the
 * configuration here said before is not known, so nothing the backup holds is taken as the person's word for this
 * machine: every setting `classifyChange` judges a loosening is set to the strictest value it can hold, and the person
 * loosens each again through the usual gated change.
 *
 * `STRICTEST_KNOBS` names every one, as `classifyChange` names its path, with what it is set to — the spec lists the
 * same. Three kinds of setting are kept as the backup holds them, each for a reason it gives: one whose stricter value
 * would delete what is kept (Activity's days, Search's accounts and model, with recording and Search off), one that
 * names where things are rather than what is allowed (the secret store), and one any change to which waits for the
 * person, so that the value as it is is the strictest (the label's word, name and icons).
 */
export interface StrictestKnob {
  /** The setting, as `classifyChange` names it: `<name>` is an inbox's or an account's, `<connection>` a connection's label. */
  readonly path: string;
  /** What a strictest repair leaves it at. */
  readonly strictest: string;
}

export const STRICTEST_KNOBS: readonly StrictestKnob[] = Object.freeze([
  { path: 'defaults.sendPolicy', strictest: 'never' },
  { path: 'defaults.changePolicy', strictest: 'confirm' },
  { path: 'defaults.riskEscalation', strictest: 'true' },
  { path: 'defaults.updates', strictest: 'auto (and defaults.updateCheck on)' },
  { path: 'defaults.sendCaps', strictest: '0 an hour, 0 a day' },
  { path: 'defaults.attachRoots', strictest: 'none' },
  { path: 'defaults.attachDeny', strictest: 'kept: taking an entry away loosens, and there is none to add' },
  { path: 'defaults.downloadsDir', strictest: "unset: the built-in folder under Agent Comms' own state" },
  { path: 'defaults.confirm.elicitationClients', strictest: 'none' },
  { path: 'inboxes.<name>.sendPolicy', strictest: 'never' },
  { path: 'inboxes.<name>.changePolicy', strictest: 'confirm' },
  { path: 'inboxes.<name>.internalDomains', strictest: 'none' },
  { path: 'accounts.<name>.sendPolicy', strictest: 'never' },
  { path: 'accounts.<name>.changePolicy', strictest: 'confirm' },
  {
    path: 'accounts.<name>.mode',
    strictest: "the platform's narrowest: read on Slack; a word on a platform this release cannot describe is kept",
  },
  {
    path: 'secrets.store',
    strictest: 'kept: it names where the secrets are, and moving them is secrets migrate, never a repair',
  },
  { path: 'agentLabel.rules', strictest: 'no rule that sends as the person; the rules that label are kept' },
  { path: 'agentLabel.show', strictest: 'every part on' },
  { path: 'agentLabel.accounts', strictest: "every account's parts on; their own words and icons kept" },
  { path: 'agentLabel.slackStyles', strictest: "app: Slack's own APP tag, for every workspace" },
  {
    path: 'agentLabel.word, agentLabel.name, agentLabel.icon, agentLabel.slackIcons',
    strictest: 'kept: any change to them waits for the person, so as they are is the strictest',
  },
  { path: 'behaviour.rules', strictest: 'every connected account allows nothing' },
  { path: 'activity.record', strictest: 'off' },
  {
    path: 'activity.retentionDays',
    strictest: 'kept: fewer days would delete the log; with recording off it grows no more',
  },
  { path: 'search.enabled', strictest: 'off' },
  {
    path: 'search.accounts, search.model',
    strictest: 'kept: taking one out deletes what Search kept of it; with Search off nothing is kept or sent',
  },
  { path: 'taking.<name>.required', strictest: 'true' },
  { path: 'taking.<name>.acknowledge', strictest: 'nothing' },
  { path: 'taking.<name>.unclaimed.afterMinutes', strictest: `${MIN_UNCLAIMED_MINUTES}` },
  { path: 'taking.<name>.unclaimed.notify', strictest: 'true' },
  { path: 'aiAccounts.<id>', strictest: 'none enabled' },
  { path: 'connections[<connection>]', strictest: 'every connection cut off: added again, it has a new key' },
]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The label (L5–L9) at its strictest: every part shows, nothing goes as the person, every workspace posts as the app. */
function strictestLabel(stored: unknown): unknown {
  if (stored === undefined) return undefined;
  // A label this release cannot read may read as no label at all: the built-in label, which marks everything, instead.
  if (!isRecord(stored)) return undefined;
  const { show: _show, repeatName: _repeatName, slackStyles: _slackStyles, rules, accounts, ...kept } = stored;
  const label: Record<string, unknown> = { ...kept };
  if (Array.isArray(rules)) {
    label.rules = rules.filter((rule) => isRecord(rule) && rule.as === 'agent');
  }
  if (isRecord(accounts)) {
    label.accounts = Object.fromEntries(
      Object.entries(accounts).map(([id, own]) => {
        if (!isRecord(own)) return [id, {}];
        return [
          id,
          Object.fromEntries(
            Object.entries(own).map(([part, setting]) => {
              if (!isRecord(setting)) return [part, {}];
              const { on: _on, ...value } = setting;
              return [part, value];
            }),
          ),
        ];
      }),
    );
  }
  return label;
}

function strictestInbox(inbox: InboxConfig): InboxConfig {
  return { ...inbox, sendPolicy: 'never', changePolicy: 'confirm', internalDomains: [] };
}

function strictestAccount(account: AccountConfig): AccountConfig {
  const narrowest = narrowestAccountMode(account.platform);
  return {
    ...account,
    sendPolicy: 'never',
    changePolicy: 'confirm',
    ...(narrowest === undefined ? {} : { mode: narrowest }),
  };
}

/** Every connection cut off (single-server design §6.2): one cut off serves nothing, and is never served again. */
function strictestConnections(stored: unknown, at: string): unknown {
  if (!isRecord(stored)) return stored;
  return Object.fromEntries(
    Object.entries(stored).map(([id, record]) => [
      id,
      isRecord(record) && (record.revokedAt === null || record.revokedAt === undefined)
        ? { ...record, revokedAt: at }
        : record,
    ]),
  );
}

/** `config` with every setting in `STRICTEST_KNOBS` at its strictest; nothing else changed. */
export function strictestConfig<C extends Config>(config: C, now: Date): C {
  const inboxes = Object.fromEntries(
    Object.entries(config.inboxes).map(([name, inbox]) => [name, strictestInbox(inbox)]),
  );
  const accounts = Object.fromEntries(
    Object.entries(config.accounts).map(([name, account]) => [name, strictestAccount(account)]),
  );
  const { downloadsDir: _downloads, ...defaults } = config.defaults;
  const strict: Config = {
    ...config,
    inboxes,
    accounts,
    defaults: {
      ...defaults,
      sendPolicy: 'never',
      changePolicy: 'confirm',
      riskEscalation: true,
      sendCaps: { ...config.defaults.sendCaps, perHour: 0, perDay: 0 },
      attachRoots: [],
      confirm: { ...config.defaults.confirm, elicitationClients: [] },
      updates: 'auto',
      updateCheck: 'on',
    },
    // Every account it connects allows nothing (B3): a rule per account, at the account's level, with no act.
    behaviour: {
      rules: [
        ...Object.entries(inboxes).map(([name, inbox]) => ({ account: name, accountId: inbox.id, acts: [] })),
        ...Object.entries(accounts).map(([name, account]) => ({ account: name, accountId: account.id, acts: [] })),
      ],
    },
    taking: {
      accounts: takingAccountsOf({ inboxes, accounts }).map((account) => ({
        accountId: account.id,
        account: account.account,
        required: true,
        acknowledge: 'nothing',
        unclaimed: { afterMinutes: MIN_UNCLAIMED_MINUTES, notify: true },
      })),
    },
    aiAccounts: {},
  };
  // Recording and Search off, and nothing else of theirs moved: a block this release cannot read already reads as off,
  // and as keeping the most, so it stays as it is — rewritten, it could read as fewer days, and delete.
  if (config.activity === undefined) strict.activity = { record: 'off' };
  else if (isRecord(config.activity)) strict.activity = { ...config.activity, record: 'off' };
  if (isRecord(config.search)) strict.search = { ...config.search, enabled: 'off' };
  const label = strictestLabel(config.agentLabel);
  if (label === undefined) delete strict.agentLabel;
  else strict.agentLabel = label;
  if (config.connections !== undefined)
    strict.connections = strictestConnections(config.connections, now.toISOString());
  return strict as C;
}
