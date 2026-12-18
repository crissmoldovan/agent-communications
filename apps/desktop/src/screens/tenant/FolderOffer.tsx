/**
 * The person's offer for a folder (design 2026-11-06-workspaces WS32, WS33, WS38; boards `WorkflowLooseFolder`,
 * `WorkflowFolder*`, `WorkflowLooseSheet`): a workflow's session folder must be in one of its workspace's projects, so a step
 * that names one that isn't says why, from one read, `project folder <path> --workspace <word>`, and offers what can be done
 * right there — create a project from the folder or its checkout, or allow the folder first — without leaving the workflow.
 * A folder that can't be a project says why, and offers nothing. Approve shows the same answer, in its own words.
 *
 * The read is the person's: it names projects and workspaces, which an agent never reads. Nothing here decides anything:
 * the wall is the event service's, at approval and at use.
 */
import { Button, Toggle } from '@cueplusplus/ui';
import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import { useBridge } from '../../bridge-context.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import { useAppData } from '../../data.tsx';
import { supports } from '../../gates.ts';
import { errorMessage } from '../../ipc.ts';
import { shownFolder } from '../../lanes.ts';
import type { TenantViewV1 } from '../../tenants.ts';
import { type ProjectFolderStateV1, type ProjectV1, readProjectFolder, readProjects } from '../../workflows/types.ts';
import { CREATE_PROJECT_COPY, CreateProjectSheet } from './CreateProjectSheet.tsx';
import { FOLDER_COPY, type FolderFacts, folderFacts, folderToAsk } from './folder-words.ts';
import { useTenantView } from './TenantProvider.tsx';

/** What the one read says, as a screen holds it. */
export type FolderRead =
  | { state: 'none' }
  | { state: 'loading' }
  | { state: 'error'; message: string }
  | { state: 'ready'; value: ProjectFolderStateV1; asked: string | null };

/** How long typing waits before the folder is asked about, so a path typed letter by letter is asked once. */
const SETTLE_MS = 300;

/** The event service's projects, read once where a folder is offered, for their names and the projects to choose. */
export function useProjectsList(on = true): { projects: ProjectV1[] | null; reload: () => void } {
  const bridge = useBridge();
  const [projects, setProjects] = useState<ProjectV1[] | null>(null);
  const [turn, setTurn] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `turn` reads the list again.
  useEffect(() => {
    if (!on) return;
    let live = true;
    void bridge
      .cli({ kind: 'eventsProjectsList' })
      .then((result) => {
        if (!live || result.status !== 'ok') return;
        try {
          setProjects(readProjects(result.data).projects);
        } catch {
          setProjects(null);
        }
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [bridge, on, turn]);
  return { projects, reload: useCallback(() => setTurn((at) => at + 1), []) };
}

/** `project folder` for what a step names, in a workspace: none until there is a folder and a workspace to ask about. */
export function useProjectFolder(typed: string, tenant: string | null): { read: FolderRead; reload: () => void } {
  const bridge = useBridge();
  const { installation, eventsVersion } = useAppData();
  const home = installation.state === 'ready' ? (installation.value.home ?? null) : null;
  const able =
    eventsVersion !== 'absent' && eventsVersion.state === 'ready' && supports(eventsVersion.value, 'tenants');
  const [read, setRead] = useState<FolderRead>({ state: 'none' });
  const [turn, setTurn] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `turn` asks again, after a project is made or a folder allowed.
  useEffect(() => {
    const asking = able && tenant !== null ? folderToAsk(typed, home) : null;
    if (asking === null || tenant === null) {
      setRead({ state: 'none' });
      return;
    }
    if ('answer' in asking) {
      setRead({ state: 'ready', value: asking.answer, asked: null });
      return;
    }
    let live = true;
    setRead({ state: 'loading' });
    const timer = setTimeout(() => {
      void bridge
        .cli({ kind: 'eventsProjectFolder', path: asking.ask, tenant })
        .then((result) => {
          if (!live) return;
          if (result.status !== 'ok') {
            setRead({ state: 'error', message: result.status === 'failed' ? result.message : FOLDER_COPY.unreadable });
            return;
          }
          try {
            setRead({ state: 'ready', value: readProjectFolder(result.data), asked: asking.ask });
          } catch {
            setRead({ state: 'error', message: FOLDER_COPY.unreadable });
          }
        })
        .catch((error: unknown) => {
          if (live) setRead({ state: 'error', message: errorMessage(error) });
        });
    }, SETTLE_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [able, bridge, home, tenant, typed, turn]);
  return { read, reload: useCallback(() => setTurn((at) => at + 1), []) };
}

/** A folder's answer, its words, what can be done about it, and the sheet that does it. */
export interface FolderOfferState {
  read: FolderRead;
  facts: FolderFacts | null;
  /** The workspace asked about, once it is one the app lists. */
  here: TenantViewV1 | null;
  /** The folder as the person sees it. */
  shown: string;
  said: string | null;
  problem: string | null;
  busy: boolean;
  create: () => void;
  createFromCheckout: () => void;
  justThisFolder: () => void;
  allow: () => void;
  /** The sheet, while it is open. */
  sheet: ReactNode;
  /** The workspace's projects, by name, for the person to choose instead. */
  projects: ProjectV1[];
}

/** The one read and its actions, for the step and for Approve alike. */
export function useFolderOffer(typed: string, tenant: string | null, onChanged?: () => void): FolderOfferState {
  const bridge = useBridge();
  const { installation } = useAppData();
  const home = installation.state === 'ready' ? (installation.value.home ?? null) : null;
  const { tenants } = useTenantView();
  const { read, reload } = useProjectFolder(typed, tenant);
  const { projects, reload: reloadProjects } = useProjectsList(read.state !== 'none');
  const here = tenants.find((each) => each.word === tenant) ?? null;
  const [sheet, setSheet] = useState<{ folder: string; repo: string | null; asCheckout: boolean } | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const show = useCallback((folder: string) => shownFolder(folder, home), [home]);
  const shown = show(typed.trim());
  const facts = useMemo(() => {
    if (read.state !== 'ready') return null;
    const nameOf = (id: string) => projects?.find((each) => each.projectId === id)?.name ?? id;
    const labelOf = (word: string) => tenants.find((each) => each.word === word)?.label ?? word;
    return folderFacts(read.value, {
      shown,
      here: here?.label ?? tenant ?? '',
      labelOf,
      nameOf,
      showFolder: show,
    });
  }, [read, projects, tenants, here, tenant, shown, show]);
  const asked = read.state === 'ready' ? read.asked : null;
  const changed = () => {
    reload();
    reloadProjects();
    onChanged?.();
  };
  const allow = () => {
    if (asked === null) return;
    setBusy(true);
    setProblem(null);
    void bridge
      .cli({ kind: 'integrationAllowFolder', folder: asked })
      .then((result) => {
        if (result.status !== 'ok') {
          setProblem(result.status === 'failed' ? result.message : FOLDER_COPY.unreadable);
          return;
        }
        setSaid(FOLDER_COPY.allowed(shown));
        changed();
      })
      .catch((error: unknown) => setProblem(errorMessage(error)))
      .finally(() => setBusy(false));
  };
  const inHere = (projects ?? []).filter((project) => project.tenant === tenant);
  return {
    read,
    facts,
    here,
    shown,
    said,
    problem,
    busy,
    create: () => asked !== null && setSheet({ folder: asked, repo: facts?.repo ?? null, asCheckout: false }),
    createFromCheckout: () =>
      facts?.checkout != null && setSheet({ folder: facts.checkout, repo: facts.repo, asCheckout: true }),
    justThisFolder: () => asked !== null && setSheet({ folder: asked, repo: null, asCheckout: false }),
    allow,
    projects: inHere,
    sheet:
      sheet === null || here === null ? null : (
        <CreateProjectSheet
          folder={sheet.folder}
          shown={show(sheet.folder)}
          repo={sheet.repo}
          asCheckout={sheet.asCheckout}
          tenant={here}
          onClose={() => setSheet(null)}
          onCreated={(name) => {
            setSheet(null);
            setSaid(CREATE_PROJECT_COPY.created(name, here.label, show(sheet.folder)));
            changed();
          }}
        />
      ),
  };
}

/** The buttons a folder's answer offers, in the boards' order: the main one last. */
export function FolderActions({ offer }: { offer: FolderOfferState }) {
  const kind = offer.facts?.offer ?? null;
  if (kind === null) return null;
  return (
    <div className="flex flex-wrap gap-(--cue-space-2)">
      {kind === 'create' ? (
        <Button size="sm" variant="primary" onClick={offer.create}>
          {FOLDER_COPY.createFromFolder}
        </Button>
      ) : kind === 'inside' ? (
        <>
          <Button size="sm" variant="primary" onClick={offer.createFromCheckout}>
            {FOLDER_COPY.createFromCheckout}
          </Button>
          <Button size="sm" variant="secondary" onClick={offer.justThisFolder}>
            {FOLDER_COPY.justThisFolder}
          </Button>
        </>
      ) : (
        <Button size="sm" variant="primary" loading={offer.busy} onClick={offer.allow}>
          {FOLDER_COPY.allow}
        </Button>
      )}
    </div>
  );
}

/**
 * The step's own view (board `WorkflowLooseFolder`): under the folder, why it can't be used yet and what to do, then the
 * workspace's projects to choose instead. A folder in one of them shows nothing more: it passes.
 */
export function FolderOffer({
  folder,
  tenant,
  onUseFolder,
}: {
  folder: string;
  tenant: string | null;
  /** The step's folder set to one of the workspace's projects' folders. */
  onUseFolder: (folder: string) => void;
}) {
  const offer = useFolderOffer(folder, tenant);
  const { read, facts } = offer;
  if (tenant === null || read.state === 'none') return null;
  return (
    <div data-slot="folder-offer" className="flex flex-col gap-(--cue-space-2)">
      {read.state === 'loading' ? (
        <span className="text-(length:--cue-text-label) text-fg-muted">{FOLDER_COPY.checking}</span>
      ) : read.state === 'error' ? (
        <p className="text-fg-muted">
          <UntrustedText text={read.message} />
        </p>
      ) : facts === null || facts.passes ? null : (
        <div
          data-folder-state={read.value.state}
          className="flex flex-col gap-(--cue-space-2) rounded-control bg-warn-subtle p-(--cue-space-3)"
        >
          <p className="text-fg">
            <UntrustedText text={facts.say} />
          </p>
          <FolderActions offer={offer} />
        </div>
      )}
      {offer.said === null ? null : (
        <p role="status" className="text-ok">
          <UntrustedText text={offer.said} />
        </p>
      )}
      {offer.problem === null ? null : (
        <p role="alert" className="text-danger">
          <UntrustedText text={offer.problem} />
        </p>
      )}
      {offer.projects.length === 0 || offer.here === null ? null : (
        <fieldset className="flex flex-col gap-(--cue-space-1)">
          <legend className="text-(length:--cue-text-label) text-fg-muted">
            <UntrustedText text={FOLDER_COPY.orProject(offer.here.label)} />
          </legend>
          <div className="flex flex-wrap gap-(--cue-space-1)">
            {offer.projects.map((project) => {
              const first = project.folders.find((each) => each.kind !== 'worktree')?.folder ?? null;
              return first === null ? null : (
                <Toggle
                  key={project.projectId}
                  size="sm"
                  pressed={read.state === 'ready' && facts?.passes === true && folder.trim() === first}
                  onPressedChange={() => onUseFolder(first)}
                >
                  <UntrustedText text={project.name} />
                </Toggle>
              );
            })}
          </div>
        </fieldset>
      )}
      {offer.sheet}
    </div>
  );
}
