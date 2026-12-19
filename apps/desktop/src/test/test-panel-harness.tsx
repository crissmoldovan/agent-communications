/**
 * The Test panel on its own, for tests that need its rows and pages but not the whole designer: the panel over
 * `useCases`, on a fake bridge, with the accounts a test names. Nothing runs; every answer is the fake's.
 */
import { render } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { AccountName, AccountNames } from '../account-aliases.ts';
import { BridgeProvider } from '../bridge-context.tsx';
import type { Bridge } from '../ipc.ts';
import type { JsonObject } from '../rule-editor/model.ts';
import { TestPanel, type TestPanelProps } from '../screens/workflows/test/TestPanel.tsx';
import { type Cases, useCases } from '../screens/workflows/test/use-cases.ts';

/** Acme's made-up accounts: a Slack workspace and a Gmail mailbox, by id. */
export const ACME_NAMES: AccountNames = new Map<string, AccountName>([
  ['acc_slack_acme', { alias: 'acme/slack', email: null, team: 'T0EXAMPLE', channel: 'slack' }],
  ['acc_gmail_acme', { alias: 'acme/gmail', email: 'ana@acme.example', team: null, channel: 'gmail' }],
]);

/** The cases the panel showed last, for a test to act on as the editor would. */
export interface Shown {
  cases: Cases | null;
}

/**
 * Renders the Test panel for `ruleId`'s cases on `document`; `extra` gives the props a test adds, from the cases the
 * panel holds, and `around` what it is drawn inside.
 */
export function renderTestPanel(
  bridge: Bridge,
  document: JsonObject,
  options: {
    ruleId?: string;
    saved?: boolean;
    names?: AccountNames;
    extra?: (cases: Cases) => Partial<TestPanelProps>;
    around?: (cases: Cases, panel: ReactNode) => ReactNode;
  } = {},
) {
  const shown: Shown = { cases: null };
  function Harness() {
    const cases = useCases({ ruleId: options.ruleId ?? 'reminders', saved: options.saved ?? true });
    shown.cases = cases;
    const panel = (
      <TestPanel
        cases={cases}
        document={document}
        names={options.names ?? ACME_NAMES}
        onLight={NOTHING}
        onAskDescribe={null}
        onClose={NOTHING}
        {...options.extra?.(cases)}
      />
    );
    return <>{options.around === undefined ? panel : options.around(cases, panel)}</>;
  }
  const rendered = render(
    <BridgeProvider bridge={bridge}>
      <Harness />
    </BridgeProvider>,
  );
  return { ...rendered, shown };
}

function NOTHING(): void {}
