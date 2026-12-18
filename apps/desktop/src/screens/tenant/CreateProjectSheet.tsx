/**
 * Create a project from this folder (design 2026-11-06-workspaces WS33, WS38; board `WorkflowLooseSheet`): made on the spot,
 * from the step or Approve, without leaving the workflow, whose draft stays open behind the sheet. The folder is filled in,
 * the name starts as the folder's and can be changed, the repository is the checkout's when it has a GitHub one, and the
 * workspace is the workflow's, shown and fixed, because of the wall. Profile and hints start empty.
 *
 * It is the person's own act, as every project act is: `project add` through the app, whose CLI side refuses an MCP
 * server's process and an agent's shell.
 */
import { Button, Field, FieldLabel, Input, Sheet } from '@cueplusplus/ui';
import { useState } from 'react';
import { useBridge } from '../../bridge-context.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import { COPY } from '../../copy.ts';
import { errorMessage } from '../../ipc.ts';
import type { TenantViewV1 } from '../../tenants.ts';
import type { ProjectFolderV1 } from '../../workflows/types.ts';
import { projectDocument, projectIdOf } from '../projects/shared.tsx';
import { FOLDER_COPY, folderName } from './folder-words.ts';
import { TenantChoice, TenantMark } from './Switcher.tsx';

export const CREATE_PROJECT_COPY = {
  fromFolder: FOLDER_COPY.createFromFolder,
  fromCheckout: FOLDER_COPY.createFromCheckout,
  folder: 'Folder',
  repository: 'Repository',
  repositoryLine: 'This checkout’s repository on GitHub.',
  name: 'Name',
  workspace: 'Workspace',
  fixed: 'Fixed: a workflow’s project is always in its own workspace.',
  plain: FOLDER_COPY.plainLimits,
  create: 'Create project',
  created: (name: string, where: string, folder: string) => `Project ${name} created in ${where}, from ${folder}.`,
  unreadable: 'The project could not be made: its answer could not be read.',
} as const;

/** The event service's refusal of a checkout that is a worktree (`#checkFolders`): the same folder is offered as one. */
const IS_A_WORKTREE = /is a worktree, not a checkout/u;

export function CreateProjectSheet({
  folder,
  shown,
  repo,
  asCheckout,
  tenant,
  onClose,
  onCreated,
}: {
  /** The folder, whole, as `project add` takes it. */
  folder: string;
  /** The same, as the person sees it. */
  shown: string;
  /** The checkout's GitHub repository; null for a folder project. */
  repo: string | null;
  /** Made from the checkout a folder sits in, rather than the folder. */
  asCheckout: boolean;
  /** The workflow's workspace: the project's, fixed. */
  tenant: TenantViewV1;
  onClose: () => void;
  /** Called with its name once it is made; the caller says so, and reads the folder again. */
  onCreated: (name: string) => void;
}) {
  const bridge = useBridge();
  const [name, setName] = useState(folderName(folder));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const C = CREATE_PROJECT_COPY;
  const shownName = name.trim();
  const id = projectIdOf(shownName);

  const add = async (kind: ProjectFolderV1['kind']): Promise<'made' | 'worktree' | 'refused'> => {
    const result = await bridge.cli({
      kind: 'eventsProjectAdd',
      tenant: tenant.word,
      document: projectDocument({
        projectId: id,
        name: shownName,
        repo,
        profile: '',
        hints: { senderDomains: [], slackConversations: [], people: [] },
        folders: [{ folder, kind, defaultBranch: null, worktreeRoot: null }],
      }),
    });
    if (result.status === 'ok') return 'made';
    if (kind === 'checkout' && result.status === 'failed' && IS_A_WORKTREE.test(result.message)) return 'worktree';
    setProblem(result.status === 'failed' ? result.message : C.unreadable);
    return 'refused';
  };

  const create = async () => {
    if (shownName === '' || id === '') return;
    setBusy(true);
    setProblem(null);
    try {
      let made = await add(repo === null ? 'folder' : 'checkout');
      // A GitHub worktree in no project is offered the same way as a checkout: it is made as the worktree it is.
      if (made === 'worktree') made = await add('worktree');
      if (made === 'made') onCreated(shownName);
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Sheet.Content side="right" closeLabel={COPY.cancel}>
        <Sheet.Title>{asCheckout ? C.fromCheckout : C.fromFolder}</Sheet.Title>
        <div className="flex flex-col gap-(--cue-space-1)">
          <span className="font-medium text-fg">{C.folder}</span>
          <span data-slot="sheet-folder" className="break-all font-mono text-fg">
            <UntrustedText text={shown} />
          </span>
        </div>
        {repo === null ? null : (
          <div className="flex flex-col gap-(--cue-space-1)">
            <span className="font-medium text-fg">{C.repository}</span>
            <span data-slot="sheet-repo" className="text-fg">
              <UntrustedText text={repo} />
            </span>
            <span className="text-(length:--cue-text-label) text-fg-muted">{C.repositoryLine}</span>
          </div>
        )}
        <Field name="new-project-name">
          <FieldLabel>{C.name}</FieldLabel>
          <Input value={name} autoComplete="off" onValueChange={(value: string) => setName(value)} />
        </Field>
        <div className="flex flex-col gap-(--cue-space-1)">
          <span className="font-medium text-fg">{C.workspace}</span>
          <span data-slot="sheet-workspace" className="flex items-center gap-(--cue-space-2) text-fg">
            <TenantMark tenant={tenant} />
            <TenantChoice tenant={tenant} />
          </span>
          <span className="text-(length:--cue-text-label) text-fg-muted">{C.fixed}</span>
        </div>
        {repo === null ? <p className="text-fg-muted">{C.plain}</p> : null}
        {problem === null ? null : (
          <p role="alert" className="text-danger">
            <UntrustedText text={problem} />
          </p>
        )}
        <Sheet.Footer>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            {COPY.cancel}
          </Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={shownName === '' || id === ''}
            onClick={() => void create()}
          >
            {C.create}
          </Button>
        </Sheet.Footer>
      </Sheet.Content>
    </Sheet.Root>
  );
}
