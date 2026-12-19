/**
 * An older version of a workflow, in the editor's frame (screens rework design 2026-11-16, L7; board `workflows.html`,
 * "An older version opened"): the versions down the left, this one marked; its canvas at a readable zoom, the steps that
 * differ from the version that is on marked while Compare is pressed; and down the right, those steps, and the one picked
 * as each version says it. Restore as a draft… opens the designer on it as the next version, which runs only once it is
 * approved. Nothing here changes the workflow.
 */
import { Button, Toggle } from '@cueplusplus/ui';
import { useMemo, useState } from 'react';
import type { AccountNames } from '../../../account-aliases.ts';
import { ListItem, ListItems, RowLines } from '../../../components/ListItems.tsx';
import { UntrustedText } from '../../../components/UntrustedText.tsx';
import { currentVersion, type RuleVersionView } from '../../../events-rules.ts';
import type { JsonObject } from '../../../rule-editor/model.ts';
import { stepSentence } from '../../../workflows/canvas.ts';
import { compareDrafts, stepMarks } from '../../../workflows/compare.ts';
import { Designer } from '../Designer.tsx';
import { EditorFrame, StepHead } from '../EditorFrame.tsx';
import { StepWords } from '../StepWords.tsx';
import { StepIcon, viewOnlyContext } from '../step-look.tsx';
import { PAGE_WORDS, versionState, versionWhen } from './facts.ts';
import { stepsThatDiffer } from './words.ts';

export const OLD_VERSION_COPY = {
  title: (ruleId: string, version: number) => `${ruleId} · version ${version}`,
  back: (ruleId: string) => `Back to ${ruleId}`,
  versions: 'Versions',
  differs: 'What differs',
  compare: (version: number) => `Compare with version ${version}`,
  restore: 'Restore as a draft…',
  canvas: (version: number) => `Version ${version}, drawn`,
  on: (when: string) => `on ${when}`,
} as const;

export function OldVersion({
  ruleId,
  versions,
  version: opened,
  names,
  onBack,
  onRestore,
}: {
  ruleId: string;
  versions: readonly RuleVersionView[];
  version: number;
  names: AccountNames;
  onBack: () => void;
  /** Restore as a draft…, where the event service has the designer. */
  onRestore?: ((version: number) => void) | undefined;
}) {
  const [shownVersion, setShownVersion] = useState(opened);
  const [comparing, setComparing] = useState(true);
  const [picked, setPicked] = useState<string | null>(null);
  const shown = versions.find((each) => each.version === shownVersion) ?? null;
  const on = currentVersion(versions);
  const document = (shown?.document as JsonObject | null | undefined) ?? null;
  const onDocument = (on?.document as JsonObject | null | undefined) ?? null;
  // The version on is compared with nothing: it is itself.
  const against = on !== null && on.version !== shownVersion && onDocument !== null ? on : null;
  const differs = useMemo(
    () => (document === null || against === null || onDocument === null ? [] : stepsThatDiffer(document, onDocument)),
    [document, against, onDocument],
  );
  const marks = useMemo(
    () =>
      !comparing || document === null || onDocument === null || against === null
        ? null
        : stepMarks(compareDrafts(onDocument, document), null),
    [comparing, document, onDocument, against],
  );
  const selected = picked ?? differs[0]?.stepId ?? null;
  const pick = differs.find((each) => each.stepId === selected) ?? null;
  const state = shown === null ? null : versionState(shown);
  const when = shown === null ? null : versionWhen(shown);
  const newestFirst = [...versions].sort((a, b) => b.version - a.version);

  return (
    <EditorFrame
      slot="version"
      label={OLD_VERSION_COPY.title(ruleId, shownVersion)}
      back={{ label: OLD_VERSION_COPY.back(ruleId), onBack }}
      title={OLD_VERSION_COPY.title(ruleId, shownVersion)}
      state={state}
      facts={when === null ? [] : [OLD_VERSION_COPY.on(when)]}
      actions={
        <>
          {against === null ? null : (
            <Toggle size="sm" pressed={comparing} onPressedChange={setComparing} data-slot="compare">
              {OLD_VERSION_COPY.compare(against.version)}
            </Toggle>
          )}
          {onRestore === undefined || shown === null || shown.state === 'active' ? null : (
            <Button size="sm" onClick={() => onRestore(shownVersion)}>
              {OLD_VERSION_COPY.restore}
            </Button>
          )}
        </>
      }
      leftLabel={OLD_VERSION_COPY.versions}
      left={
        <ListItems label={OLD_VERSION_COPY.versions}>
          {newestFirst.map((each) => (
            <ListItem
              key={each.version}
              current={each.version === shownVersion}
              onOpen={() => {
                setShownVersion(each.version);
                setPicked(null);
              }}
              data-version={String(each.version)}
            >
              <RowLines
                title={PAGE_WORDS.versionTitle(each.version)}
                when={versionWhen(each)}
                meta={versionState(each).words}
              />
            </ListItem>
          ))}
        </ListItems>
      }
      center={
        document === null ? null : (
          <Designer
            key={shownVersion}
            fill
            readOnly
            document={document}
            onChange={() => undefined}
            context={viewOnlyContext(names)}
            label={OLD_VERSION_COPY.canvas(shownVersion)}
            marks={marks}
            onPick={(id) => setPicked(differs.some((each) => each.stepId === id) ? id : picked)}
          />
        )
      }
      rightLabel={OLD_VERSION_COPY.differs}
      right={
        against === null ? (
          <p className="m-0 text-fg-muted">{PAGE_WORDS.versionState.active}</p>
        ) : (
          <>
            <h3 className="m-0 font-semibold text-(length:--cue-text-body) text-fg">
              {differs.length === 0
                ? PAGE_WORDS.sameAs(against.version)
                : PAGE_WORDS.differ(differs.length, against.version)}
            </h3>
            {differs.length === 0 ? null : (
              <ListItems label={OLD_VERSION_COPY.differs}>
                {differs.map((each) => (
                  <ListItem
                    key={each.stepId}
                    current={each.stepId === selected}
                    onOpen={() => setPicked(each.stepId)}
                    data-differs={each.stepId}
                  >
                    <RowLines title={<UntrustedText text={each.title} />} meta={each.what} />
                  </ListItem>
                ))}
              </ListItems>
            )}
            {pick === null || document === null || onDocument === null ? null : (
              <div
                data-slot="step-before-after"
                className="flex flex-col gap-(--cue-space-3) border-border border-t pt-(--cue-space-3)"
              >
                <StepHead
                  icon={
                    <StepIcon
                      document={pick.what === PAGE_WORDS.its.added ? onDocument : document}
                      stepId={pick.stepId}
                    />
                  }
                  title={pick.title}
                  sentence={null}
                />
                <dl className="m-0 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-(--cue-space-3) gap-y-(--cue-space-2) rounded-control bg-surface-2 p-(--cue-space-3) text-(length:--cue-text-ui)">
                  <dt className="text-fg-muted">{PAGE_WORDS.versionTitle(shownVersion)}</dt>
                  <dd className="m-0 min-w-0 text-fg-muted line-through">
                    {pick.what === PAGE_WORDS.its.added ? (
                      '–'
                    ) : (
                      <StepWords parts={stepSentence(document, pick.stepId)} names={names} />
                    )}
                  </dd>
                  <dt className="text-fg-muted">{PAGE_WORDS.versionTitle(against.version)}</dt>
                  <dd className="m-0 min-w-0 text-fg">
                    {pick.what === PAGE_WORDS.its.removed ? (
                      '–'
                    ) : (
                      <StepWords parts={stepSentence(onDocument, pick.stepId)} names={names} />
                    )}
                  </dd>
                </dl>
              </div>
            )}
          </>
        )
      }
    />
  );
}
