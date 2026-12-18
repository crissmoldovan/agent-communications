/**
 * A connection's parts as live switches (screens rework design 2026-11-16, board `tools.html` Parts): Agent Comms itself
 * first, always on and never a switch the person turns; then every other part a connection can have (`channels --json`,
 * D20), each with what it lets agents do. A part that is on and has accounts here is kept to every one or to one (D12:
 * one or all, never some), in one row under it: the accounts of the workspace in view, and the others folded behind
 * Other workspaces; Gmail, the one part with a read-only switch, can be kept to reading. Each change is the caller's to
 * apply — added up while a connection is made, sent at once on a connection's page — and what waits on a change (the
 * approve card) shows under its part (`below`).
 */
import { Checkbox, Radio, RadioGroup, Switch } from '@cueplusplus/ui';
import { ChevronRight } from 'lucide-react';
import { type ReactNode, useId, useState } from 'react';
import {
  type AccountChoice,
  accountsOf,
  CORE_PART,
  hasReadOnly,
  PART_WORDS,
  type PartChoice,
  type PartSetting,
  type PartSettings,
} from '../../mcp-connections.ts';
import { useTenantView } from '../tenant/TenantProvider.tsx';
import { PARTS_COPY } from './copy.ts';

/** The radio value for "every account": no account's name is this, since a name has a `/` in it. */
const EVERY = 'every';

export function PartsEditor({
  choices,
  accounts,
  settings,
  disabled,
  onChange,
  below,
}: {
  choices: readonly PartChoice[];
  accounts: readonly AccountChoice[];
  settings: PartSettings;
  disabled: boolean;
  onChange: (server: string, setting: PartSetting) => void;
  /** Under a part: what waits on its change, as the approve card. */
  below?: ((server: string) => ReactNode) | undefined;
}) {
  return (
    <fieldset
      aria-label={PARTS_COPY.partsLabel}
      data-slot="parts-editor"
      className="m-0 flex min-w-0 flex-col border-0 p-0"
    >
      <CorePart included={settings[CORE_PART]?.on !== false} />
      {choices
        .filter((choice) => choice.server !== CORE_PART)
        .map((choice) => (
          <div key={choice.server} className="flex min-w-0 flex-col">
            <OnePart
              choice={choice}
              accounts={accountsOf(choice.server, accounts)}
              setting={settings[choice.server] ?? { on: false, account: null, readOnly: false }}
              disabled={disabled}
              onChange={(setting) => onChange(choice.server, setting)}
            />
            {below?.(choice.server) ?? null}
          </div>
        ))}
    </fieldset>
  );
}

const ROW = 'flex min-w-0 flex-col gap-(--cue-space-2) border-border border-t py-(--cue-space-3)';

/** Agent Comms itself: a switch that is on and cannot be turned, or, when the connection has none, one that is off. */
function CorePart({ included }: { included: boolean }) {
  const id = useId();
  return (
    <div data-part={CORE_PART} className={ROW}>
      <div className="flex min-w-0 items-center gap-(--cue-space-3)">
        <span className="flex min-w-0 flex-1 flex-col">
          <span id={id} className="font-medium text-(length:--cue-text-body) text-fg">
            {PARTS_COPY.coreName}
          </span>
          <span className="text-(length:--cue-text-ui) text-fg-muted">{PARTS_COPY.coreLine}</span>
        </span>
        <Switch aria-label={PARTS_COPY.coreLabel} checked={included} disabled />
      </div>
    </div>
  );
}

function OnePart({
  choice,
  accounts,
  setting,
  disabled,
  onChange,
}: {
  choice: PartChoice;
  accounts: readonly string[];
  setting: PartSetting;
  disabled: boolean;
  onChange: (setting: PartSetting) => void;
}) {
  const id = useId();
  const words = PART_WORDS[choice.server];
  const { current } = useTenantView();
  const [others, setOthers] = useState(false);
  // An account it is kept to that is no longer here is still offered, so the radio says what is true.
  const offered =
    setting.account === null || accounts.includes(setting.account) ? accounts : [...accounts, setting.account];
  // The workspace in view's accounts first; the rest folded, unless the one it is kept to is among them.
  const here = current === null ? null : new Set(current.accounts.map((account) => account.name));
  const near = here === null ? offered : offered.filter((account) => here.has(account));
  const far = here === null ? [] : offered.filter((account) => !here.has(account));
  const showFar = others || (setting.account !== null && far.includes(setting.account));
  return (
    <div data-part={choice.server} className={ROW}>
      <div className="flex min-w-0 items-center gap-(--cue-space-3)">
        <span className="flex min-w-0 flex-1 flex-col">
          <span id={id} className="font-medium text-(length:--cue-text-body) text-fg">
            {choice.name}
          </span>
          {words === undefined ? null : (
            <span className="text-(length:--cue-text-ui) text-fg-muted">{words.purpose}</span>
          )}
        </span>
        <Switch
          aria-labelledby={id}
          checked={setting.on}
          disabled={disabled}
          onCheckedChange={(on) =>
            onChange({ on, account: on ? setting.account : null, readOnly: on && setting.readOnly })
          }
        />
      </div>
      {!setting.on || choice.kind === 'service' ? null : offered.length === 0 ? (
        <span className="text-(length:--cue-text-ui) text-fg-subtle">{PARTS_COPY.noAccounts}</span>
      ) : (
        <div className="flex min-w-0 flex-wrap items-center gap-x-(--cue-space-5) gap-y-(--cue-space-2) text-(length:--cue-text-ui)">
          <RadioGroup
            aria-label={PARTS_COPY.accountsLabel(choice.name)}
            value={setting.account ?? EVERY}
            disabled={disabled}
            className="flex flex-row flex-wrap items-center gap-x-(--cue-space-5) gap-y-(--cue-space-2)"
            onValueChange={(value) => {
              const account = value === EVERY ? null : String(value);
              if (account === setting.account) return;
              onChange({ ...setting, account });
            }}
          >
            <Radio value={EVERY} label={PARTS_COPY.every} />
            {[...near, ...(showFar ? far : [])].map((account) => (
              <Radio key={account} value={account} label={PARTS_COPY.only(account)} />
            ))}
          </RadioGroup>
          {hasReadOnly(choice.server) ? (
            <Checkbox
              label={PARTS_COPY.readOnly}
              checked={setting.readOnly}
              disabled={disabled}
              onCheckedChange={(checked) => onChange({ ...setting, readOnly: checked === true })}
            />
          ) : null}
          {far.length === 0 || showFar ? null : (
            <button
              type="button"
              onClick={() => setOthers(true)}
              className="inline-flex cursor-pointer items-center gap-(--cue-space-1) border-0 bg-transparent p-0 font-medium text-(length:--cue-text-ui) text-accent hover:underline"
            >
              {PARTS_COPY.otherWorkspaces(far.length)}
              <ChevronRight aria-hidden="true" className="size-3.5" />
            </button>
          )}
        </div>
      )}
    </div>
  );
}
