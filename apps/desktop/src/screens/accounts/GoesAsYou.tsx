/**
 * Goes as you, on a Slack account's Agents tab (screens rework design 2026-11-16, S2; board `workspace-settings.html`
 * Accounts · Slack · Agents): whether agents' reactions, and their replies, go out as the person, with no tag. Each is a
 * label rule (`label rule add|remove --as me`), the one home of what Your agents' exceptions were. Each switch changes the
 * page's one draft (`components/DraftKit.tsx`, the owner's decision of 2026-11-18): turning one on is a loosening core
 * prepares and the page's set approves; turning one off takes each rule that sends it as the person away, at once.
 */
import { Row, Switch } from '@cueplusplus/ui';
import { type ReactNode, useState } from 'react';
import type { LabelReport, LabelRule } from '../../cli-types.ts';
import { DraftMark, type DraftOp, onOff, useDraftPart } from '../../components/DraftKit.tsx';
import { LoadingRows } from '../../components/Loading.tsx';
import { ScreenState } from '../../components/ScreenState.tsx';
import { type Loadable, useAppData } from '../../data.tsx';
import { supports } from '../../gates.ts';
import type { Call } from '../../ipc.ts';
import type { Read } from '../Agent.tsx';
import { TenantGroup } from '../tenant/TenantRow.tsx';

export const GOES_AS_YOU_COPY = {
  title: 'Goes as you',
  kinds: {
    reaction: { label: 'Reactions go as you', plural: 'Reactions' },
    reply: { label: 'Replies go as you', plural: 'Replies' },
  },
} as const;

type Kind = keyof typeof GOES_AS_YOU_COPY.kinds;

/** A read's value, its rows' skeleton while it is read, or what went wrong. */
function Pending<T>({ value, children }: { value: Loadable<T>; children: (value: T) => ReactNode }) {
  if (value.state === 'loading') return <LoadingRows rows={2} />;
  if (value.state !== 'ready') return <ScreenState value={value}>{() => null}</ScreenState>;
  return <>{children(value.value)}</>;
}
const KINDS: readonly Kind[] = ['reaction', 'reply'];

/** The rules that send `kind` on `account` as the person, account-wide: one for it, or one for every kind. */
function rulesFor(report: LabelReport, account: string, kind: Kind): LabelRule[] {
  return report.rules.flatMap((each) => {
    const rule = each.rule;
    if (rule === undefined || rule.account !== account || rule.as !== 'me' || rule.conversation !== undefined)
      return [];
    return rule.kinds === undefined || rule.kinds.includes(kind) ? [rule] : [];
  });
}

/** What the draft holds for each kind: on, or off, where it differs from what is saved. */
type GoesDraft = Readonly<Partial<Record<Kind, boolean>>>;

/** What the draft comes to: each kind turned on, one rule core prepares; each turned off, each of its rules taken away. */
function goesOps(report: LabelReport, account: string, drafted: GoesDraft): DraftOp[] {
  return KINDS.flatMap((kind): DraftOp[] => {
    const rules = rulesFor(report, account, kind);
    const on = drafted[kind];
    if (on === undefined || on === rules.length > 0) return [];
    const row = {
      id: `goes:${kind}`,
      group: 'goes',
      groupTitle: GOES_AS_YOU_COPY.title,
      title: GOES_AS_YOU_COPY.kinds[kind].label,
      now: onOff(!on),
      after: onOff(on),
      waits: on,
    };
    if (on) {
      const call: Extract<Call, { kind: 'labelRuleAdd' }> = { kind: 'labelRuleAdd', account, as: 'me', kinds: kind };
      return [
        {
          id: `goes:${kind}`,
          rows: [row],
          prepare: call,
          answer: (approvalId) => ({ ...call, appApproval: approvalId }),
        },
      ];
    }
    // Taking the tag back only takes away: each rule that sends it as the person goes, at once.
    return rules.map((rule, index) => ({
      id: `goes:${kind}:${index}`,
      rows: index === 0 ? [row] : [],
      prepare: {
        kind: 'labelRuleRemove',
        account: rule.account,
        as: 'me',
        ...(rule.kinds === undefined ? {} : { kinds: rule.kinds.join(',') }),
      },
    }));
  });
}

export function GoesAsYouPart({ account, read }: { account: string; read: Read<LabelReport> }) {
  const { installation } = useAppData();
  const version = installation.state === 'ready' ? installation.value.version : null;
  const canChange = supports(version, 'labelChanges');
  const [drafted, setDrafted] = useState<GoesDraft>({});
  useDraftPart('goes', {
    order: 30,
    ops: read.result.state === 'ready' ? goesOps(read.result.value, account, drafted) : [],
    discard: () => setDrafted({}),
    reload: read.reload,
  });
  return (
    <TenantGroup title={GOES_AS_YOU_COPY.title}>
      <Pending value={read.result}>
        {(report) => (
          <ul aria-label={GOES_AS_YOU_COPY.title} className="m-0 flex list-none flex-col p-0">
            {KINDS.map((kind) => {
              const words = GOES_AS_YOU_COPY.kinds[kind];
              const saved = rulesFor(report, account, kind).length > 0;
              const on = drafted[kind] ?? saved;
              return (
                <li key={kind} data-goes-as-you={kind}>
                  <Row className="items-center gap-(--cue-space-4)">
                    <span className="min-w-0 flex-1 font-medium text-fg">{words.label}</span>
                    {on === saved ? null : <DraftMark />}
                    <Switch
                      aria-label={words.label}
                      checked={on}
                      disabled={!canChange}
                      onCheckedChange={(next: boolean) =>
                        setDrafted((now) => {
                          const { [kind]: _dropped, ...rest } = now;
                          return next === saved ? rest : { ...rest, [kind]: next };
                        })
                      }
                    />
                  </Row>
                </li>
              );
            })}
          </ul>
        )}
      </Pending>
    </TenantGroup>
  );
}
