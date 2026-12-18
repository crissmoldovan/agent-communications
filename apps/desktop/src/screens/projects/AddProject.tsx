/**
 * Add a project, as a journey (screens rework design 2026-11-16, J1; board `projects.html` Add, Already a project, No
 * folder, All workspaces). In All, among two or more workspaces, it asks which first. Then: does it have its own folder?
 * Choose its folder… opens this Mac's folder dialog (`pick_folder`, WS38) and the folder is read — what it is to the
 * workspace (`project folder`) and what git says it holds (`project scan` rooted at it, `folder-git.ts`) — and only what
 * that leaves open is asked: its name for a new one; for a folder of a project already here, whether to add it to that
 * project (in place of a folder that moved) or open it; inside a checkout, the checkout or just this folder; and for one
 * that can't be a project, why, with Allow this folder where that changes it. Start without a folder asks only the name,
 * and shows the folder Agent Comms will keep for it, `~/Agent Comms/Projects/<id>` (Rust's `project_home_folder`).
 *
 * It ends where the project now lives: its page, beside the list. Nothing is made until the last step's button.
 *
 * Opened with a folder already chosen (`folder`: Activity's Make it a project…, board `activity-1117.html`), it starts at
 * that folder's step — after the workspace, where it asks which — the folder read and ticked, its name the folder's.
 */
import { Button, Field, FieldError, FieldLabel, Input, Spinner } from '@cueplusplus/ui';
import { Folder, Plus } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { useBridge } from '../../bridge-context.tsx';
import { type JourneyDone, JourneyShell } from '../../components/Journey.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import { useAppData } from '../../data.tsx';
import { supports } from '../../gates.ts';
import { isProjectId } from '../../grammar.ts';
import { errorMessage } from '../../ipc.ts';
import { folderPathWords, shownFolder } from '../../lanes.ts';
import { type ProjectFolderV1, type ProjectV1, readProjectFolder } from '../../workflows/types.ts';
import { OptionCard, Question, SaidLine } from '../agents-parts.tsx';
import { useProjectFolder } from '../tenant/FolderOffer.tsx';
import { FOLDER_COPY, type FolderWordsContext, folderFacts, folderName } from '../tenant/folder-words.ts';
import { TenantMark } from '../tenant/Switcher.tsx';
import { useTenantView } from '../tenant/TenantProvider.tsx';
import { shortRepo, useFolderGit } from './folder-git.ts';
import { keptFolderShown, keptParentOf } from './kept-folder.ts';
import { projectDocument, projectIdOf } from './shared.tsx';

export const ADD_PROJECT_COPY = {
  title: 'Add a project',
  /** The title where the workspace is known from where the person is, and not asked (N14 2). */
  titleIn: (workspace: string) => `Add a project to ${workspace}`,
  workspace: 'Which workspace is it in?',
  projects: (n: number) => (n === 1 ? '1 project' : `${n} projects`),
  ownFolder: 'Does it have its own folder?',
  choose: 'Choose its folder…',
  chooseSub: 'A checkout of a GitHub repository, or any folder',
  none: 'Start without a folder',
  noneSub: 'Agent Comms keeps one for it',
  withoutFolder: 'Without a folder',
  folderStep: 'Its folder',
  workspaceStep: 'Workspace',
  // What the folder chosen is, after its path on the step's ticked line.
  repository: (repo: string, branch: string | null) =>
    branch === null ? `GitHub ${shortRepo(repo)}` : `GitHub ${shortRepo(repo)} · ${branch}`,
  worktree: (repo: string) => `GitHub ${shortRepo(repo)} · a worktree`,
  plainFolder: 'A folder',
  // What is left to ask.
  name: 'Name',
  nameQuestion: 'What should it be called?',
  itsFolder: (folder: string) => `Its folder: ${folder}`,
  id: 'Its id',
  idWrong: 'Lowercase letters, digits and -, at most 64.',
  idTaken: 'Another project has this id.',
  already: (name: string) => `That’s ${name}’s repository`,
  inProject: (name: string) => `That folder is in ${name}`,
  addTo: (name: string) => `Add this folder to ${name}`,
  inPlaceOf: (folder: string) => `In place of ${folder}, which moved`,
  another: 'Another of its folders',
  fixes: 'Fixes Needs you',
  open: (name: string) => `Open ${name}`,
  addNothing: 'Add nothing',
  inside: (repo: string) => `It’s inside a checkout of ${shortRepo(repo)}`,
  useCheckout: 'Use the checkout',
  justThis: 'Just this folder',
  cannot: 'This folder can’t be a project',
  chooseAnother: 'Choose another folder…',
  allowKept: (folder: string) => `Allow ${folder}`,
  unsafe: (key: string, scope: string) =>
    `Its repository’s own config names a program git would run (${key}, ${scope}). Move it to your global git config (~/.gitconfig), or remove it, then choose the folder again.`,
  onlyCheckout: 'Only a checkout of a GitHub repository can be a project with this event service.',
  // The buttons at the foot.
  add: 'Add the project',
  addFolder: 'Add the folder',
  openIt: 'Open it',
  cancel: 'Cancel',
  back: 'Back',
  continue: 'Continue',
  unreadable: 'The project could not be added.',
  folderUnreadable: 'What this folder is couldn’t be read.',
} as const;

/** The title: the workspace it goes in, where that is not asked. */
export function useAddProjectTitle(): string {
  const { view, tenants, supported } = useTenantView();
  const fixed = view.kind === 'one' ? view.word : tenants.length === 1 ? (tenants[0]?.word ?? null) : null;
  const label = tenants.find((each) => each.word === fixed)?.label;
  return supported && label !== undefined ? ADD_PROJECT_COPY.titleIn(label) : ADD_PROJECT_COPY.title;
}

/** What the folder chosen is, as far as making a project of it goes. */
type Found =
  | { readonly kind: 'none' }
  | { readonly kind: 'reading' }
  | { readonly kind: 'error'; readonly message: string }
  | {
      readonly kind: 'repo';
      readonly repo: string;
      readonly folderKind: 'checkout' | 'worktree';
      readonly branch: string | null;
    }
  | { readonly kind: 'folder' }
  | { readonly kind: 'in-project'; readonly projectId: string }
  | { readonly kind: 'moved'; readonly projectId: string; readonly was: string }
  | { readonly kind: 'inside'; readonly checkout: string; readonly repo: string }
  | { readonly kind: 'unsafe'; readonly key: string; readonly scope: string }
  | { readonly kind: 'cannot'; readonly say: string; readonly allow: boolean };

type Step = 'ws' | 'own' | 'folder' | 'kept';

/** Where Start without a folder stopped: the folder made for it can't be a project's yet, why, and whether Allow helps. */
interface Stopped {
  readonly folder: string;
  readonly say: string;
  readonly allow: boolean;
}

/** What `project folder` says of a folder Start without a folder can make a folder project of. */
const KEPT_PASSES: ReadonlySet<string> = new Set(['plain', 'checkout', 'inside-checkout']);

/** What a journey ends in: a project added, or an existing one changed or opened; with what it came to, in a line. */
export interface AddEnded {
  readonly projectId: string;
  readonly said: string | null;
}

export function AddProject({
  open,
  known,
  home,
  folder: chosen,
  onAllowed,
  onClose,
  onEnded,
}: {
  open: boolean;
  known: readonly ProjectV1[];
  home: string | null;
  /** The folder already chosen, a full path a read gave: the journey starts at its step, named after it. */
  folder?: string | undefined;
  /** The folders a session may work in were added to: the caller reads them again. */
  onAllowed?: () => void;
  onClose: () => void;
  /** It ended where the project lives: the caller opens it, reads the list again, and says what came of it. */
  onEnded: (ended: AddEnded) => Promise<void>;
}) {
  const bridge = useBridge();
  const { view, tenants, supported } = useTenantView();
  const title = useAddProjectTitle();
  // Which workspace it goes in (N14 2): the one in view, or the only one; asked only in All, among two or more.
  const fixed = view.kind === 'one' ? view.word : tenants.length === 1 ? (tenants[0]?.word ?? null) : null;
  const asks = supported && fixed === null && tenants.length > 1;
  // The folder chosen before the journey opened, until the person chooses another (Change, Back).
  const [preset, setPreset] = useState<string | null>(chosen ?? null);
  const [step, setStep] = useState<Step>(asks ? 'ws' : chosen === undefined ? 'own' : 'folder');
  const [picked, setPicked] = useState<string | null>(null);
  const into = fixed ?? picked;
  const [path, setPath] = useState(chosen ?? '');
  const [just, setJust] = useState(false);
  const [name, setName] = useState(chosen === undefined ? '' : folderName(chosen));
  const [id, setId] = useState<string | null>(null);
  const [choice, setChoice] = useState<'add' | 'open'>('add');
  const [stopped, setStopped] = useState<Stopped | null>(null);
  const [busy, setBusy] = useState(false);
  const [allowing, setAllowing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  // What the folder is to the workspace (WS33, WS38), where the event service can say it; and for a checkout, what git
  // says of it. An event service from before workspaces is asked only git, and takes only a checkout.
  const { eventsVersion } = useAppData();
  const asksFolder =
    supported &&
    eventsVersion !== 'absent' &&
    eventsVersion.state === 'ready' &&
    supports(eventsVersion.value, 'tenants');
  const folderRead = useProjectFolder(asksFolder ? path : '', asksFolder ? into : null);
  const read = folderRead.read;
  const asked = read.state === 'ready' ? read.asked : null;
  const state = read.state === 'ready' ? read.value : null;
  const gitFolder = asksFolder
    ? state?.state === 'checkout' && state.repo !== null
      ? asked
      : null
    : path === ''
      ? null
      : path;
  const git = useFolderGit(gitFolder);
  const intoTenant = tenants.find((each) => each.word === into) ?? null;
  const nameOf = (projectId: string) => known.find((each) => each.projectId === projectId)?.name ?? projectId;
  const wordsFor = (shown: string): FolderWordsContext => ({
    shown,
    here: intoTenant?.label ?? into ?? '',
    labelOf: (word) => tenants.find((each) => each.word === word)?.label ?? word,
    nameOf,
    showFolder: (folder) => shownFolder(folder, home),
  });

  const found = ((): Found => {
    if (path === '') return { kind: 'none' };
    if (!asksFolder) {
      if (git.state === 'none' || git.state === 'loading') return { kind: 'reading' };
      if (git.state === 'error') return { kind: 'error', message: git.message };
      if (git.unsafe !== null) return { kind: 'unsafe', ...git.unsafe };
      if (git.repo !== null && git.kind !== null)
        return { kind: 'repo', repo: git.repo, folderKind: git.kind, branch: git.branch };
      return { kind: 'cannot', say: ADD_PROJECT_COPY.onlyCheckout, allow: false };
    }
    if (read.state === 'none' || read.state === 'loading') return { kind: 'reading' };
    if (read.state === 'error') return { kind: 'error', message: read.message };
    const value = read.value;
    if (value.state === 'in-project') return { kind: 'in-project', projectId: value.projectId };
    if (value.state === 'moved') return { kind: 'moved', projectId: value.projectId, was: value.folder };
    if (value.state === 'checkout') {
      if (value.repo === null) return { kind: 'folder' };
      if (git.state === 'none' || git.state === 'loading') return { kind: 'reading' };
      if (git.state === 'ready' && git.unsafe !== null) return { kind: 'unsafe', ...git.unsafe };
      return git.state === 'ready' && git.repo === value.repo && git.kind !== null
        ? { kind: 'repo', repo: value.repo, folderKind: git.kind, branch: git.branch }
        : { kind: 'repo', repo: value.repo, folderKind: 'checkout', branch: null };
    }
    if (value.state === 'plain') return { kind: 'folder' };
    if (value.state === 'inside-checkout')
      return just ? { kind: 'folder' } : { kind: 'inside', checkout: value.checkout, repo: value.repo };
    const facts = folderFacts(value, wordsFor(shownFolder(path, home)));
    return { kind: 'cannot', say: facts.say, allow: facts.offer === 'allow' };
  })();

  const target = asksFolder ? (asked ?? path) : path;
  // A checkout of a repository one of this workspace's projects already has: add it there rather than a second project.
  const sameRepo =
    found.kind === 'repo'
      ? known.find(
          (project) =>
            project.repo === found.repo &&
            (!supported || project.tenant === into) &&
            !project.folders.some((folder) => folder.folder === target),
        )
      : undefined;
  const existing =
    found.kind === 'moved'
      ? known.find((project) => project.projectId === found.projectId)
      : found.kind === 'in-project'
        ? known.find((project) => project.projectId === found.projectId)
        : sameRepo;
  const kept = step === 'kept';
  const makes = kept || ((found.kind === 'repo' || found.kind === 'folder') && sameRepo === undefined);
  const defaultName =
    found.kind === 'repo' ? (found.repo.split('/').at(-1) ?? '') : found.kind === 'folder' ? folderName(target) : '';
  const shownName = name === '' && !kept ? defaultName : name;
  const shownId = id ?? projectIdOf(shownName);
  const idWrong = !isProjectId(shownId);
  const idTaken = known.some((project) => project.projectId === shownId);
  // Its id comes from its name; it is asked for only where that one can't be taken.
  const asksId = id !== null || (shownName.trim() !== '' && (idWrong || idTaken));
  const named = shownName.trim() !== '' && !idWrong && !idTaken;
  const ready = (!supported || into !== null) && named && makes;

  const order: Step[] = asks ? ['ws', 'own', 'folder'] : ['own', 'folder'];
  const at = order.indexOf(step === 'kept' ? 'folder' : step) + 1;

  const reset = () => {
    setPath('');
    setJust(false);
    setName('');
    setId(null);
    setChoice('add');
    setStopped(null);
    setProblem(null);
  };
  const toStep = (next: Step) => {
    if (next === 'ws' || next === 'own') reset();
    if (next === 'own') setPreset(null);
    setStep(next);
  };
  /** On from which workspace: to the folder chosen before, where there is one, else to whether it has its own. */
  const afterWorkspace = () => {
    if (preset === null) {
      setStep('own');
      return;
    }
    reset();
    setPath(preset);
    setName(folderName(preset));
    setStep('folder');
  };
  const chooseFolder = async () => {
    setProblem(null);
    try {
      const chosen = await bridge.pickFolder();
      if (chosen === null) return;
      reset();
      setPath(chosen);
      setStep('folder');
    } catch (error) {
      setProblem(errorMessage(error));
    }
  };
  const allowFolder = async (folder: string) => {
    setAllowing(true);
    setProblem(null);
    try {
      const result = await bridge.cli({ kind: 'integrationAllowFolder', folder });
      if (result.status !== 'ok') {
        setProblem(result.status === 'failed' ? result.message : ADD_PROJECT_COPY.folderUnreadable);
        return false;
      }
      onAllowed?.();
      return true;
    } catch (error) {
      setProblem(errorMessage(error));
      return false;
    } finally {
      setAllowing(false);
    }
  };

  /** `project add -` with its one folder, and the journey ends at it. */
  const addWith = async (folder: ProjectFolderV1, repo: string | null) => {
    const result = await bridge.cli({
      kind: 'eventsProjectAdd',
      // The workspace it belongs to (WS19): the event service refuses an add with none when there are several.
      ...(supported && into !== null ? { tenant: into } : {}),
      document: projectDocument({
        projectId: shownId,
        name: shownName.trim(),
        repo,
        profile: '',
        hints: { senderDomains: [], slackConversations: [], people: [] },
        folders: [folder],
      }),
    });
    if (result.status !== 'ok') {
      setProblem(result.status === 'failed' ? result.message : ADD_PROJECT_COPY.unreadable);
      return;
    }
    await onEnded({ projectId: shownId, said: `Added ${shownName.trim()}.` });
  };

  /** Start without a folder: its folder made where Agent Comms keeps them, checked as any folder is, then added. */
  const addKept = async () => {
    if (into === null) return;
    const folder = await bridge.projectHomeFolder(shownId);
    const checked = await bridge.cli({ kind: 'eventsProjectFolder', path: folder, tenant: into });
    if (checked.status !== 'ok') {
      setProblem(checked.status === 'failed' ? checked.message : ADD_PROJECT_COPY.folderUnreadable);
      return;
    }
    let value: ReturnType<typeof readProjectFolder>;
    try {
      value = readProjectFolder(checked.data);
    } catch {
      setProblem(ADD_PROJECT_COPY.folderUnreadable);
      return;
    }
    if (!KEPT_PASSES.has(value.state)) {
      const facts = folderFacts(value, wordsFor(shownFolder(folder, home)));
      setStopped({ folder, say: facts.say, allow: facts.offer === 'allow' });
      return;
    }
    await addWith({ folder, kind: 'folder', defaultBranch: null, worktreeRoot: null }, null);
  };

  const add = async () => {
    if (!ready) return;
    setBusy(true);
    setProblem(null);
    setStopped(null);
    try {
      if (kept) await addKept();
      else if (found.kind === 'repo')
        await addWith(
          {
            folder: target,
            kind: found.folderKind,
            defaultBranch: found.folderKind === 'checkout' ? found.branch : null,
            worktreeRoot: null,
          },
          found.repo,
        );
      else if (found.kind === 'folder')
        await addWith({ folder: target, kind: 'folder', defaultBranch: null, worktreeRoot: null }, null);
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  /** A folder of a project here: added to it (in place of the one that moved), or the project opened as it is. */
  const toExisting = async () => {
    if (existing === undefined) return;
    if (choice === 'open' || found.kind === 'in-project') {
      await onEnded({ projectId: existing.projectId, said: null });
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      const entry: ProjectFolderV1 =
        found.kind === 'moved'
          ? {
              ...(existing.folders.find((folder) => folder.folder === found.was) ?? {
                kind: 'folder',
                defaultBranch: null,
                worktreeRoot: null,
              }),
              folder: target,
            }
          : found.kind === 'repo'
            ? {
                folder: target,
                kind: found.folderKind,
                defaultBranch: found.folderKind === 'checkout' ? found.branch : null,
                worktreeRoot: null,
              }
            : { folder: target, kind: 'folder', defaultBranch: null, worktreeRoot: null };
      const folders =
        found.kind === 'moved'
          ? existing.folders.map((folder) => (folder.folder === found.was ? entry : folder))
          : [...existing.folders, entry];
      const result = await bridge.cli({
        kind: 'eventsProjectUpdate',
        document: projectDocument({ ...existing, folders }),
      });
      if (result.status !== 'ok') {
        setProblem(result.status === 'failed' ? result.message : ADD_PROJECT_COPY.unreadable);
        return;
      }
      await onEnded({
        projectId: existing.projectId,
        said: `${existing.name} now uses ${shownFolder(target, home)}.`,
      });
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  /** Allow, where Start without a folder stopped: the folder holding every kept one, so one allowing covers them all. */
  const allowKept = async () => {
    if (stopped === null) return;
    if (await allowFolder(keptParentOf(stopped.folder))) await add();
  };

  // The steps answered, ticked above the question.
  const done: JourneyDone[] = [];
  if (asks && into !== null && step !== 'ws')
    done.push({
      id: 'ws',
      label: ADD_PROJECT_COPY.workspaceStep,
      value: <UntrustedText text={intoTenant?.label ?? into} />,
      onChange: () => toStep('ws'),
      bare: true,
    });
  if (step === 'kept')
    done.push({
      id: 'own',
      label: ADD_PROJECT_COPY.folderStep,
      value: ADD_PROJECT_COPY.withoutFolder,
      onChange: () => toStep('own'),
      bare: true,
    });
  if (step === 'folder' && path !== '')
    done.push({
      id: 'own',
      label: ADD_PROJECT_COPY.folderStep,
      value: (
        <UntrustedText
          text={[
            folderPathWords(shownFolder(target, home)),
            foundWords(found) ?? (existing?.repo == null ? null : ADD_PROJECT_COPY.repository(existing.repo, null)),
          ]
            .filter(Boolean)
            .join(' · ')}
        />
      ),
      onChange: () => toStep('own'),
      bare: true,
    });

  let question: ReactNode = null;
  let actions: ReactNode = null;
  const back = (
    <Button variant="secondary" disabled={busy} onClick={() => toStep(asks ? (step === 'own' ? 'ws' : 'own') : 'own')}>
      {ADD_PROJECT_COPY.back}
    </Button>
  );
  const chooseAgain = (
    <Button variant="secondary" disabled={busy} onClick={() => void chooseFolder()}>
      {ADD_PROJECT_COPY.chooseAnother}
    </Button>
  );
  const nameField = (
    <div className="flex flex-col gap-(--cue-space-3)">
      <Field name="project-name">
        <FieldLabel>{ADD_PROJECT_COPY.name}</FieldLabel>
        <Input
          value={shownName}
          autoComplete="off"
          onValueChange={(value: string) => {
            setName(value);
            setStopped(null);
          }}
        />
      </Field>
      {asksId ? (
        <Field name="project-id" invalid={idWrong || idTaken}>
          <FieldLabel>{ADD_PROJECT_COPY.id}</FieldLabel>
          <Input
            value={shownId}
            spellCheck={false}
            autoComplete="off"
            onValueChange={(value: string) => {
              setId(value);
              setStopped(null);
            }}
          />
          <FieldError
            issues={
              idWrong ? [{ message: ADD_PROJECT_COPY.idWrong }] : idTaken ? [{ message: ADD_PROJECT_COPY.idTaken }] : []
            }
          />
        </Field>
      ) : null}
    </div>
  );
  const addButton = (
    <Button variant="primary" loading={busy} disabled={!ready || allowing} onClick={() => void add()}>
      {ADD_PROJECT_COPY.add}
    </Button>
  );

  if (step === 'ws') {
    question = (
      <Question title={ADD_PROJECT_COPY.workspace}>
        <div role="radiogroup" aria-label={ADD_PROJECT_COPY.workspace} className="flex flex-col gap-(--cue-space-2)">
          {tenants.map((tenant) => (
            <OptionCard
              key={tenant.word}
              checked={picked === tenant.word}
              icon={<TenantMark tenant={tenant} />}
              title={<UntrustedText text={tenant.label} />}
              sub={ADD_PROJECT_COPY.projects(known.filter((project) => project.tenant === tenant.word).length)}
              onPick={() => setPicked(tenant.word)}
            />
          ))}
        </div>
      </Question>
    );
    actions = (
      <>
        <Button variant="secondary" onClick={onClose}>
          {ADD_PROJECT_COPY.cancel}
        </Button>
        <Button variant="primary" disabled={picked === null} onClick={afterWorkspace}>
          {ADD_PROJECT_COPY.continue}
        </Button>
      </>
    );
  } else if (step === 'own') {
    question = (
      <Question title={ADD_PROJECT_COPY.ownFolder}>
        <div className="flex flex-col gap-(--cue-space-2)">
          <OptionCard
            icon={<Folder className="size-icon-sm" />}
            title={ADD_PROJECT_COPY.choose}
            sub={ADD_PROJECT_COPY.chooseSub}
            onPick={() => void chooseFolder()}
          />
          {asksFolder ? (
            <OptionCard
              icon={<Plus className="size-icon-sm" />}
              title={ADD_PROJECT_COPY.none}
              sub={ADD_PROJECT_COPY.noneSub}
              onPick={() => {
                reset();
                setStep('kept');
              }}
            />
          ) : null}
        </div>
      </Question>
    );
    actions = asks ? (
      back
    ) : (
      <Button variant="secondary" onClick={onClose}>
        {ADD_PROJECT_COPY.cancel}
      </Button>
    );
  } else if (step === 'kept') {
    question = (
      <Question title={ADD_PROJECT_COPY.nameQuestion}>
        {nameField}
        {shownName.trim() === '' || !named ? null : (
          <span data-slot="kept-folder" className="text-(length:--cue-text-ui) text-fg-muted">
            {ADD_PROJECT_COPY.itsFolder(keptFolderShown(shownId))}
          </span>
        )}
        {stopped === null ? null : (
          <div className="flex flex-col items-start gap-(--cue-space-2)">
            <span role="status" data-folder-state="cannot" className="text-(length:--cue-text-ui) text-warn">
              <UntrustedText text={stopped.say} />
            </span>
            {stopped.allow ? (
              <Button size="sm" variant="secondary" loading={allowing} onClick={() => void allowKept()}>
                {ADD_PROJECT_COPY.allowKept(shownFolder(keptParentOf(stopped.folder), home))}
              </Button>
            ) : null}
          </div>
        )}
      </Question>
    );
    actions = (
      <>
        {back}
        {addButton}
      </>
    );
  } else if (found.kind === 'reading' || found.kind === 'none') {
    question = (
      <span role="status" className="flex items-center gap-(--cue-space-2) text-fg-muted">
        <Spinner size="sm" label={FOLDER_COPY.checking} />
        {FOLDER_COPY.checking}
      </span>
    );
    actions = back;
  } else if (found.kind === 'error' || found.kind === 'unsafe' || found.kind === 'cannot') {
    const why =
      found.kind === 'error'
        ? found.message
        : found.kind === 'unsafe'
          ? ADD_PROJECT_COPY.unsafe(found.key, found.scope)
          : found.say;
    question = (
      <Question title={found.kind === 'error' ? ADD_PROJECT_COPY.folderUnreadable : ADD_PROJECT_COPY.cannot}>
        <p role="status" data-folder-state={found.kind} className="m-0 text-(length:--cue-text-body) text-fg">
          <UntrustedText text={why} />
        </p>
      </Question>
    );
    actions = (
      <>
        {back}
        {found.kind === 'cannot' && found.allow && asked !== null ? (
          <Button
            variant="secondary"
            loading={allowing}
            onClick={() =>
              void allowFolder(asked).then((allowed) => {
                if (allowed) folderRead.reload();
              })
            }
          >
            {FOLDER_COPY.allow}
          </Button>
        ) : null}
        {chooseAgain}
      </>
    );
  } else if (found.kind === 'inside') {
    question = (
      <Question title={<UntrustedText text={ADD_PROJECT_COPY.inside(found.repo)} />}>
        <div
          role="radiogroup"
          aria-label={ADD_PROJECT_COPY.inside(found.repo)}
          className="flex flex-col gap-(--cue-space-2)"
        >
          <OptionCard
            checked={false}
            title={ADD_PROJECT_COPY.useCheckout}
            sub={<UntrustedText text={shownFolder(found.checkout, home)} />}
            onPick={() => {
              const checkout = found.checkout;
              reset();
              setPath(checkout);
            }}
          />
          <OptionCard
            checked={false}
            title={ADD_PROJECT_COPY.justThis}
            sub={<UntrustedText text={shownFolder(target, home)} />}
            onPick={() => setJust(true)}
          />
        </div>
      </Question>
    );
    actions = back;
  } else if (
    existing !== undefined &&
    (found.kind === 'moved' || found.kind === 'in-project' || sameRepo !== undefined)
  ) {
    const projectName = existing.name;
    if (found.kind === 'in-project') {
      question = <Question title={<UntrustedText text={ADD_PROJECT_COPY.inProject(projectName)} />} />;
      actions = (
        <>
          {back}
          <Button variant="primary" onClick={() => void toExisting()}>
            {ADD_PROJECT_COPY.openIt}
          </Button>
        </>
      );
    } else {
      question = (
        <Question title={<UntrustedText text={ADD_PROJECT_COPY.already(projectName)} />}>
          <div
            role="radiogroup"
            aria-label={ADD_PROJECT_COPY.already(projectName)}
            className="flex flex-col gap-(--cue-space-2)"
          >
            <OptionCard
              checked={choice === 'add'}
              title={<UntrustedText text={ADD_PROJECT_COPY.addTo(projectName)} />}
              sub={
                found.kind === 'moved' ? (
                  <UntrustedText text={ADD_PROJECT_COPY.inPlaceOf(shownFolder(found.was, home))} />
                ) : (
                  ADD_PROJECT_COPY.another
                )
              }
              tag={found.kind === 'moved' ? ADD_PROJECT_COPY.fixes : undefined}
              onPick={() => setChoice('add')}
            />
            <OptionCard
              checked={choice === 'open'}
              title={<UntrustedText text={ADD_PROJECT_COPY.open(projectName)} />}
              sub={ADD_PROJECT_COPY.addNothing}
              onPick={() => setChoice('open')}
            />
          </div>
        </Question>
      );
      actions = (
        <>
          {back}
          <Button variant="primary" loading={busy} onClick={() => void toExisting()}>
            {choice === 'open' ? ADD_PROJECT_COPY.openIt : ADD_PROJECT_COPY.addFolder}
          </Button>
        </>
      );
    }
  } else {
    question = <Question title={ADD_PROJECT_COPY.nameQuestion}>{nameField}</Question>;
    actions = (
      <>
        {back}
        {addButton}
      </>
    );
  }

  return (
    <JourneyShell
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={title}
      step={at}
      of={order.length}
      done={done}
      actions={actions}
    >
      <section aria-label={title} data-slot="add-project" className="flex min-w-0 flex-col gap-(--cue-space-3)">
        {question}
        <SaidLine said={problem === null ? null : { ok: false, text: <UntrustedText text={problem} /> }} />
      </section>
    </JourneyShell>
  );
}

/** What a folder chosen is, after its path on the step's ticked line: its repository and branch, or A folder. */
function foundWords(found: Found): string | null {
  switch (found.kind) {
    case 'repo':
      return found.folderKind === 'worktree'
        ? ADD_PROJECT_COPY.worktree(found.repo)
        : ADD_PROJECT_COPY.repository(found.repo, found.branch);
    case 'folder':
      return ADD_PROJECT_COPY.plainFolder;
    default:
      return null;
  }
}
