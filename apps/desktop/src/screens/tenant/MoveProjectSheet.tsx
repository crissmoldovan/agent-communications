/**
 * Move a project to another workspace (design 2026-11-06-workspaces WS24; board `ProjectMove`, in WS24's words): a project
 * has no sign-in or key, so the person may move one. The workflows that name it stay where they are and stop, as the wall
 * lets no workflow reach another workspace's project: the sheet lists them first, and it applies at once. Its worktrees and
 * hints go with it. Nothing else moves: workflows are copied, and targets and subscribers are made again.
 */
import { Button, Chip, Sheet } from '@cueplusplus/ui';
import { useEffect, useState } from 'react';
import { useBridge } from '../../bridge-context.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import { COPY } from '../../copy.ts';
import { errorMessage } from '../../ipc.ts';
import type { TenantViewV1 } from '../../tenants.ts';
import { type ProjectV1, readProjectUses } from '../../workflows/types.ts';
import { joinWords, TAKE_OUT_COPY } from './TakeOutSheet.tsx';

export const MOVE_PROJECT_COPY = {
  menu: 'Move to another workspace…',
  title: (name: string) => `Move ${name} to another workspace?`,
  to: 'Move it to',
  stops: (name: string, from: string) => `Moving ${name} stops the workflows in ${from} that use it.`,
  line: (name: string) => `It starts its sessions in ${name}.`,
  nothing: (from: string) => `No workflow in ${from} uses this project, so nothing stops.`,
  keep: (from: string) => `Keep it in ${from}`,
  move: 'Move it',
  moveStop: (count: number) => `Move it, and stop ${count === 1 ? '1 workflow' : `${count} workflows`}`,
  moved: (name: string, to: string) => `${name} is now in ${to}.`,
  movedStopped: (name: string, to: string, flows: readonly string[]) =>
    `${name} is now in ${to}. ${joinWords(flows)} stopped.`,
  couldNotList: TAKE_OUT_COPY.couldNotList,
  unreadable: 'The answer could not be read.',
} as const;

type Uses = { state: 'loading' } | { state: 'error' } | { state: 'ready'; workflows: readonly string[] };

export function MoveProjectSheet({
  project,
  tenants,
  onClose,
  onMoved,
}: {
  project: ProjectV1;
  tenants: readonly TenantViewV1[];
  onClose: () => void;
  /** Called with what to say once it has moved. */
  onMoved: (said: string) => void;
}) {
  const bridge = useBridge();
  const from = tenants.find((each) => each.word === project.tenant) ?? null;
  const fromLabel = from?.label ?? project.tenant ?? '';
  const others = tenants.filter((each) => each.word !== project.tenant);
  const [chosen, setChosen] = useState<string | null>(null);
  const to = others.find((each) => each.word === chosen) ?? others[0] ?? null;
  const [uses, setUses] = useState<Uses>({ state: 'loading' });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const C = MOVE_PROJECT_COPY;

  useEffect(() => {
    let live = true;
    void bridge
      .cli({ kind: 'eventsProjectUses', projectId: project.projectId })
      .then((result) => {
        if (!live) return;
        try {
          if (result.status !== 'ok') throw new Error('refused');
          setUses({ state: 'ready', workflows: readProjectUses(result.data).workflows.map((each) => each.ruleId) });
        } catch {
          setUses({ state: 'error' });
        }
      })
      .catch(() => {
        if (live) setUses({ state: 'error' });
      });
    return () => {
      live = false;
    };
  }, [bridge, project.projectId]);

  const flows = uses.state === 'ready' ? [...new Set(uses.workflows)] : [];
  const move = async () => {
    if (to === null || uses.state !== 'ready') return;
    setBusy(true);
    setProblem(null);
    try {
      const result = await bridge.cli({ kind: 'eventsProjectMove', projectId: project.projectId, tenant: to.word });
      if (result.status !== 'ok') {
        setProblem(result.status === 'failed' ? result.message : C.unreadable);
        return;
      }
      onMoved(flows.length === 0 ? C.moved(project.name, to.label) : C.movedStopped(project.name, to.label, flows));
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
        <Sheet.Title>
          <UntrustedText text={C.title(project.name)} />
        </Sheet.Title>
        {/* With one other workspace there is nothing to choose: it says where, as a fact (N14). */}
        {others.length < 2 ? (
          <p className="text-fg">
            <span className="font-medium">{C.to}</span> <UntrustedText text={to?.label ?? ''} />
          </p>
        ) : (
          <div className="flex flex-col gap-(--cue-space-2)">
            <span id="move-project-to" className="font-medium text-fg">
              {C.to}
            </span>
            <div role="radiogroup" aria-labelledby="move-project-to" className="flex flex-wrap gap-(--cue-space-2)">
              {others.map((each) => (
                <Button
                  key={each.word}
                  role="radio"
                  aria-checked={to?.word === each.word}
                  variant={to?.word === each.word ? 'primary' : 'secondary'}
                  size="sm"
                  onClick={() => setChosen(each.word)}
                >
                  <UntrustedText text={each.label} />
                </Button>
              ))}
            </div>
          </div>
        )}
        {uses.state === 'loading' ? null : uses.state === 'error' ? (
          <p role="alert" className="text-danger">
            {C.couldNotList}
          </p>
        ) : flows.length === 0 ? (
          <p className="text-fg-muted">
            <UntrustedText text={C.nothing(fromLabel)} />
          </p>
        ) : (
          <>
            <h3 className="font-semibold text-fg">{TAKE_OUT_COPY.stop}</h3>
            <ul aria-label={TAKE_OUT_COPY.stop} className="flex flex-col gap-(--cue-space-3)">
              {flows.map((flow) => (
                <li key={flow} className="flex items-start gap-(--cue-space-2)" data-stopping={flow}>
                  <Chip tone="warn" variant="tinted">
                    {TAKE_OUT_COPY.stops}
                  </Chip>
                  <span className="flex min-w-0 flex-col">
                    <span className="font-medium text-fg">
                      <UntrustedText text={flow} />
                    </span>
                    <span className="text-(length:--cue-text-label) text-fg-muted">
                      <UntrustedText text={C.line(project.name)} />
                    </span>
                  </span>
                </li>
              ))}
            </ul>
            <p className="text-fg-muted">
              <UntrustedText text={C.stops(project.name, fromLabel)} />
            </p>
          </>
        )}
        {problem === null ? null : (
          <p role="alert" className="text-danger">
            <UntrustedText text={problem} />
          </p>
        )}
        <Sheet.Footer>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            <UntrustedText text={C.keep(fromLabel)} />
          </Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={to === null || uses.state !== 'ready'}
            onClick={() => void move()}
          >
            {flows.length === 0 ? C.move : C.moveStop(flows.length)}
          </Button>
        </Sheet.Footer>
      </Sheet.Content>
    </Sheet.Root>
  );
}
