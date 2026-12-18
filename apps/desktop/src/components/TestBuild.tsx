import { Tooltip, useSidebar } from '@cueplusplus/ui';
import { FlaskRound } from 'lucide-react';
import { builtTime, DEV_BUILD_COPY, profileFolder, splitCommit, TEST_BUILD_COPY } from '../app-build.ts';
import type { AppBuild, Folders } from '../ipc.ts';

/** A moment the build was made, short, with the exact instant kept in `dateTime`; one it cannot read, as its text. */
function Built({ at }: { at: string }) {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return <>{at}</>;
  return <time dateTime={date.toISOString()}>{builtTime(at)}</time>;
}

/**
 * The band across the top of a test build's window (spec §3.7): TEST BUILD, the branch and commit it was built from,
 * when, and that it uses the test profile. It is the window's top, so it drags the window as the header does; on
 * macOS it leaves the traffic lights their room.
 */
export function TestBuildBand({ build, mac }: { build: AppBuild; mac: boolean }) {
  const { commit, branch } = splitCommit(build.commit);
  const details = [branch, commit].filter((part): part is string => part !== null);
  return (
    <div
      role="note"
      aria-label={TEST_BUILD_COPY.band}
      data-tauri-drag-region=""
      className={`flex shrink-0 select-none flex-wrap items-center gap-x-(--cue-space-2) bg-warn px-(--cue-space-4) py-(--cue-space-2) font-medium text-(length:--cue-text-ui) text-warn-fg [-webkit-app-region:drag] [app-region:drag] ${mac ? 'min-h-7 ps-20' : ''}`}
    >
      <strong className="font-semibold tracking-wide">{TEST_BUILD_COPY.heading}</strong>
      {details.map((part) => (
        <span key={part}>{` · ${part}`}</span>
      ))}
      {build.builtAt === null ? null : (
        <span>
          {' · built '}
          <Built at={build.builtAt} />
        </span>
      )}
      <span>{` · ${TEST_BUILD_COPY.profileLine}`}</span>
    </div>
  );
}

/**
 * The band across the top of a dev build's window (0.37 round 4): DEV BUILD, the commit it was built from, when, and that
 * it runs on the person's real accounts and is no release. Where the test band is and drawn as it is, in the danger
 * tone rather than the test build's warn, so the two are never taken for each other, nor either for a release.
 */
export function DevBuildBand({ build, mac }: { build: AppBuild; mac: boolean }) {
  const { commit, branch } = splitCommit(build.commit);
  const details = [commit, branch].filter((part): part is string => part !== null);
  return (
    <div
      role="note"
      aria-label={DEV_BUILD_COPY.band}
      data-slot="dev-build-band"
      data-tauri-drag-region=""
      className={`flex shrink-0 select-none flex-wrap items-center gap-x-(--cue-space-2) bg-danger px-(--cue-space-4) py-(--cue-space-2) font-medium text-(length:--cue-text-ui) text-danger-fg [-webkit-app-region:drag] [app-region:drag] ${mac ? 'min-h-7 ps-20' : ''}`}
    >
      <strong className="font-semibold tracking-wide">{DEV_BUILD_COPY.heading}</strong>
      {details.map((part) => (
        <span key={part}>{` · ${part}`}</span>
      ))}
      {build.builtAt === null ? null : (
        <span>
          {' · built '}
          <Built at={build.builtAt} />
        </span>
      )}
      <span>{` · ${DEV_BUILD_COPY.accountsLine}`}</span>
    </div>
  );
}

/**
 * The test profile's folder, at the sidebar's foot (spec §3.7), from the folders the app's calls pin.
 *
 * Folded to the icon rail (the workflow editor's, 0.37 round 3), its words would wrap down the rail's foot, which read
 * as what kept the rail from folding (the owner's third look: "the bottom text called 'Test profile' doesn't allow it
 * to collapse fully"). There it is a flask instead, in the test build's orange, a square as the sections are: it
 * is named Test profile for a screen reader, and says so with its folder on hover and on focus, as a folded section
 * says its name. It is a button so a keyboard reaches it, as cue-ui's InfoTip is, and does nothing when pressed. Where
 * the sidebar shows its sections' names, and in the narrow window's drawer, the words are back.
 */
export function TestProfile({ folders, home }: { folders: Folders; home: string | null | undefined }) {
  const { collapsed } = useSidebar();
  const folder = profileFolder(folders, home);
  if (collapsed)
    return (
      <Tooltip.Root>
        <Tooltip.Trigger
          data-slot="test-profile"
          aria-label={TEST_BUILD_COPY.profile}
          // A square as each section is in the rail, so the flask stands on the sections' icons' axis.
          className="flex size-control-md cursor-default items-center justify-center rounded-control text-warn outline-none hover:bg-surface-2 focus-visible:outline-solid focus-visible:outline-[length:var(--cue-style-focus-width,var(--cue-focus-ring))] focus-visible:outline-(--cue-focus) focus-visible:-outline-offset-1"
        >
          <FlaskRound aria-hidden="true" className="size-(--cue-icon-md)" />
        </Tooltip.Trigger>
        <Tooltip.Content side="right">
          <span className="block">{TEST_BUILD_COPY.profile}</span>
          <span className="block break-all font-mono">{folder}</span>
        </Tooltip.Content>
      </Tooltip.Root>
    );
  return (
    <div data-slot="test-profile" className="flex flex-col gap-(--cue-space-1) px-(--cue-space-3) pt-(--cue-space-2)">
      <span className="text-(length:--cue-text-ui) text-fg-subtle">{TEST_BUILD_COPY.profile}</span>
      <span className="break-all font-mono text-(length:--cue-text-ui) text-fg">{folder}</span>
    </div>
  );
}
