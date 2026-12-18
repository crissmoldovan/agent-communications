/**
 * A workflow's Versions tab (screens rework design 2026-11-16, board `workflows.html`): each version as a calm row (L4) —
 * its number, when it ran, what changed in it by each step's title, and how it stands — newest first. A row opens the
 * version in the editor's frame (L7). It reads each version's flow, so it loads with the designer's code, lazily.
 */
import { useId } from 'react';
import { ListItem, ListItems, RowLines, StatusMark } from '../../../components/ListItems.tsx';
import { UntrustedText } from '../../../components/UntrustedText.tsx';
import type { RuleVersionView } from '../../../events-rules.ts';
import type { JsonObject } from '../../../rule-editor/model.ts';
import { PAGE_WORDS, versionState, versionWhen } from './facts.ts';
import { PARTS_COPY } from './Parts.tsx';
import { versionChange } from './words.ts';

/** A workflow's versions, newest first, as rows; a row opens the version in the editor's frame. */
export function VersionRows({
  versions,
  onOpen,
}: {
  versions: readonly RuleVersionView[];
  onOpen: (version: number) => void;
}) {
  const id = useId();
  const newestFirst = [...versions].sort((a, b) => b.version - a.version);
  return (
    <section aria-labelledby={id} data-slot="workflow-versions" className="flex flex-col">
      <h3 id={id} className="sr-only">
        {PARTS_COPY.versions}
      </h3>
      <ListItems label={PARTS_COPY.versions}>
        {newestFirst.map((version) => {
          const before = versions.filter((each) => each.version < version.version).at(-1) ?? null;
          const state = versionState(version);
          return (
            <ListItem
              key={version.version}
              current={false}
              onOpen={() => onOpen(version.version)}
              data-version={String(version.version)}
            >
              <RowLines
                title={PAGE_WORDS.versionTitle(version.version)}
                when={versionWhen(version)}
                meta={
                  <UntrustedText
                    text={versionChange(
                      (before?.document as JsonObject | null | undefined) ?? null,
                      (version.document as JsonObject | null) ?? null,
                    )}
                  />
                }
                status={<StatusMark tone={state.tone}>{state.words}</StatusMark>}
              />
            </ListItem>
          );
        })}
      </ListItems>
    </section>
  );
}
