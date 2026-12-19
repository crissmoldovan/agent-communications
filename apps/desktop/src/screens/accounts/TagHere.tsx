/**
 * The account's tag, at the top of its Agents part (board `workspace-settings.html` #acc-agents…; label design L9; the
 * owner's default-and-custom of 18 Nov), under "Tag ⓘ" and the account's tag. An account that uses the default says so
 * on one quiet row, with Make custom; a custom one has the same three rows as Settings → Your agents → How agents sign
 * shows for it — `[switch] Name|Word|Icon <value> [Default] Change…`, edited in place — and Remove custom. Each changes
 * the part's draft only (`sign/Draft.tsx`): its banner counts what is not applied, and Review and approve applies it
 * all at once, as there.
 */
import { Button, Chip } from '@cueplusplus/ui';
import { useBridge } from '../../bridge-context.tsx';
import type { LabelAccountView, LabelReport, WorkspaceView } from '../../cli-types.ts';
import { InfoPopover } from '../../components/InfoPopover.tsx';
import { LoadingRows } from '../../components/Loading.tsx';
import { ScreenState } from '../../components/ScreenState.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import { useAppData } from '../../data.tsx';
import { supports } from '../../gates.ts';
import { keptReading } from '../../hooks/use-call.ts';
import { LABEL_WORDS } from '../../ipc.ts';
import { accountStates, LABEL_LOOK_COPY } from '../../label-look.ts';
import { accountsRead } from '../../screen-reads.ts';
import type { Read } from '../Agent.tsx';
import { DraftBar, LabelDraftProvider, useLabelDraft } from '../sign/Draft.tsx';
import { draftAccount, draftCustom, draftedLook, draftFollowing } from '../sign/draft.ts';
import { TAG_ROWS_COPY, TagEditProvider, TagRows } from '../sign/TagRows.tsx';

export const TAG_HERE_COPY = {
  title: 'Tag',
  goesAsYou: 'Goes as you',
} as const;

/** The account's tag: its rows, once core's label is read. Nothing where its channel labels nothing. */
export function TagPart({ account, who, read }: { account: string; who: string; read: Read<LabelReport> }) {
  const { installation } = useAppData();
  const version = installation.state === 'ready' ? installation.value.version : null;
  // The person's name in Slack, as the Accounts list read it: kept, not read again.
  const kept = keptReading<WorkspaceView[]>(useBridge(), accountsRead('slack'))?.result;
  const value = read.result;
  if (value.state === 'loading') return <LoadingRows rows={3} />;
  if (value.state !== 'ready') return <ScreenState value={value}>{() => null}</ScreenState>;
  const view = value.value.accounts.find((each) => each.account === account);
  if (view?.show === undefined) return null;
  const yourName = (each: LabelAccountView) =>
    each.platform === 'slack' && kept?.state === 'ready' && Array.isArray(kept.value)
      ? (kept.value.find((one) => one.alias === each.account)?.you ?? null)
      : null;
  return (
    <LabelDraftProvider
      report={value.value}
      reload={read.reload}
      canChange={supports(version, 'labelChanges') && value.value.show !== undefined}
      yourName={yourName}
      who={(each) => (each.account === account ? who : each.account)}
    >
      <TagEditProvider>
        <TagSection account={account} who={who} report={value.value} />
      </TagEditProvider>
    </LabelDraftProvider>
  );
}

function TagSection({ account, who, report }: { account: string; who: string; report: LabelReport }) {
  const view = report.accounts.find((each) => each.account === account);
  const labelDraft = useLabelDraft();
  const { draft } = labelDraft;
  if (view === undefined) return null;
  const you = labelDraft.yourName(view);
  const name =
    you ??
    report.name ??
    (view.platform === 'slack'
      ? LABEL_LOOK_COPY.yourSlackName
      : view.platform === 'gmail'
        ? LABEL_LOOK_COPY.yourGmailName
        : 'Your name');
  const saved = accountStates(report, view, you);
  const states = draftAccount(report, view, you, draft);
  if (states === null) return null;
  const following = draftFollowing(report, draft, you);
  const scope = { account, who };
  const custom = draftCustom(view, draft);
  // Only a core that says which accounts have a tag of their own makes one.
  const canMake = labelDraft.canChange && view.custom !== undefined;
  const { phrase } = draftedLook(view, saved, custom ? states : saved, name, draft);
  return (
    <section
      aria-label={TAG_HERE_COPY.title}
      data-slot="account-tag"
      className="flex min-w-0 flex-col gap-(--cue-space-2)"
    >
      {labelDraft.hosted ? null : <DraftBar />}
      <div className="flex min-h-control-lg min-w-0 flex-wrap items-center gap-(--cue-space-2) px-(--cue-space-1)">
        <h2 className="m-0 font-semibold text-(length:--cue-text-ui) text-fg">{TAG_HERE_COPY.title}</h2>
        <InfoPopover term={TAG_HERE_COPY.title} sentences={TAG_ROWS_COPY.info} />
        <span data-slot="tag-chip" className="flex min-w-0">
          {phrase === null ? (
            <Chip tone="warn" variant="tinted">
              {TAG_HERE_COPY.goesAsYou}
            </Chip>
          ) : (
            <Chip variant="tinted" className="min-w-0 max-w-full [&>*]:truncate">
              <UntrustedText text={phrase} />
            </Chip>
          )}
        </span>
        {custom && labelDraft.canChange ? (
          <Button
            size="sm"
            variant="ghost"
            data-slot="remove-custom"
            className="ml-auto shrink-0"
            onClick={() => labelDraft.setCustom(account, false)}
          >
            {TAG_ROWS_COPY.removeCustom}
          </Button>
        ) : null}
      </div>
      {custom ? (
        <div className="px-(--cue-space-1)">
          <TagRows
            scope={scope}
            states={states}
            saved={view.custom === false ? null : saved}
            defaults={following}
            words={report.words ?? [...LABEL_WORDS]}
            standIn={name}
          />
        </div>
      ) : (
        <div
          data-slot="uses-default"
          className="flex min-h-control-lg min-w-0 items-center gap-(--cue-space-3) px-(--cue-space-1)"
        >
          <span className="min-w-0 flex-1 text-(length:--cue-text-ui) text-fg-subtle">{TAG_ROWS_COPY.usesDefault}</span>
          {canMake ? (
            <Button
              size="sm"
              variant="secondary"
              data-slot="make-custom"
              className="shrink-0"
              onClick={() => labelDraft.setCustom(account, true)}
            >
              {TAG_ROWS_COPY.makeCustom}
            </Button>
          ) : null}
        </div>
      )}
    </section>
  );
}
