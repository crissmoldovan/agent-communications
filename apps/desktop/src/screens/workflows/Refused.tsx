/**
 * Refused at approval (design 2026-11-06-workspaces WS20, WS32, WS33, WS38; boards `WorkflowRefused`,
 * `WorkflowRefusedWorktree`): before the approval is prepared, the person's own `workflow check` says what of the workflow
 * reaches outside its workspace, by kind and step. Each reason is drawn with its step, a line in plain words and what fixes
 * it, right there: enable an AI account here or use one that is, connect Linear here, create a project from the folder or
 * allow it, or take a plain folder out of a worktree's route. Nothing is approved here, and nothing else is changed: a fix
 * to the draft is the person's, and saved and approved as ever.
 */
import { AlertDialog, Button, Chip } from '@cueplusplus/ui';
import { type ReactNode, useState } from 'react';
import { useBridge } from '../../bridge-context.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import { AI_ACCOUNT_IDS, type AiAccountId, errorMessage } from '../../ipc.ts';
import { isObject, type JsonObject, setJudge } from '../../rule-editor/model.ts';
import { aiEnabledIn } from '../../tenants.ts';
import type { RuleCheckProblemV1, RuleCheckResultV1 } from '../../workflows/types.ts';
import {
  aiAccountOfStep,
  asksAJudge,
  judgeAccountOf,
  stepName,
  takeOutOfRoute,
  withJudgeAt,
  workInProjectFolder,
  worktreesOnFolders,
} from '../../workflows/wall-fixes.ts';
import type { JudgeChoice } from '../events/RuleVisual.tsx';
import { AI_ACCOUNT_WORDS } from '../tenant/ai-account-words.ts';
import { useFolderOffer, useProjectsList } from '../tenant/FolderOffer.tsx';
import { FOLDER_COPY } from '../tenant/folder-words.ts';
import { ConnectLinearDialog } from '../tenant/LinearPage.tsx';
import { useTenantView } from '../tenant/TenantProvider.tsx';
import { useAiAccountList } from '../tenant/use-ai-accounts.ts';

export const REFUSED_COPY = {
  title: 'This workflow can’t be approved',
  wallLead: 'A workflow can only use what is in its own workspace.',
  close: 'Close',
  aiLine: (name: string, where: string) => `It runs on ${name}, which isn’t enabled in ${where}.`,
  enable: (name: string, where: string) => `Enable ${name} in ${where}`,
  enabled: (name: string, where: string) => `${name} can now be used in ${where}.`,
  instead: (name: string) => `Use ${name} instead`,
  nowRuns: (name: string) => `This step now runs on ${name}.`,
  noLinear: (where: string) => `There is no Linear connection in ${where}, so it can’t add an issue.`,
  connectHere: 'Connect one here…',
  connected: (name: string, where: string) => `${name} connected in ${where}.`,
  worktree: (route: string, names: string) =>
    `${route} can choose ${names}, which ${names.includes(' and ') ? 'are plain folders' : 'is a plain folder'}. A workflow can’t make a worktree there, because that needs a GitHub checkout.`,
  worktreeUnchecked: (route: string) =>
    `The projects could not be read, so it can’t be checked here whether ${route} can choose a plain folder. A worktree needs a GitHub checkout: approval checks this again.`,
  takeOut: (names: string, route: string) => `Take ${names} out of ${route}`,
  takenOut: (route: string) => `${route} no longer chooses a plain folder.`,
  projectFolderInstead: 'Work in the project’s folder instead',
  dropped:
    'The worktree step is gone. The session starts in the project’s folder, and in a plain folder it asks before acting.',
} as const;

/** One wall reason from `workflow check`: the person's words, its closed kind and the step. */
export type WallProblem = RuleCheckProblemV1;

/** The wall's reasons in a `workflow check` answer: the person's own, never an agent's. */
export function wallProblemsOf(check: RuleCheckResultV1 | null): WallProblem[] {
  return (check?.problems ?? []).filter((problem) => problem.code === 'WALL_CROSSED');
}

const known = (id: string | null): id is AiAccountId =>
  id !== null && (AI_ACCOUNT_IDS as readonly string[]).includes(id);
const aiName = (id: string): string => (known(id) ? AI_ACCOUNT_WORDS[id].short : id);

/** `a`, `a and b`, `a, b and c`. */
function joined(words: readonly string[]): string {
  return words.length <= 1 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
}

interface ReasonProps {
  problem: WallProblem;
  document: JsonObject;
  tenant: string | null;
  where: string;
  judges: readonly JudgeChoice[];
  readJudge: (choice: JudgeChoice) => Promise<JsonObject | null>;
  onDocument: (next: JsonObject) => void;
  onSelect: (stepId: string | null) => void;
}

/** One reason's row: the step it is about, its line, then what fixes it, or what was done. */
function ReasonRow({
  stepId,
  step,
  line,
  actions,
  said,
  problem,
  below,
}: {
  stepId: string | null;
  step: string;
  line: string;
  actions?: ReactNode;
  said?: string | null;
  problem?: string | null;
  below?: ReactNode;
}) {
  return (
    <li
      data-reason={stepId ?? 'start'}
      className="flex flex-col gap-(--cue-space-2) rounded-control bg-surface-2 p-(--cue-space-3)"
    >
      <div className="flex flex-wrap items-start gap-(--cue-space-2)">
        <Chip tone="warn" variant="tinted">
          <UntrustedText text={step} />
        </Chip>
        <span data-slot="reason-line" className="min-w-0 flex-1 text-fg">
          <UntrustedText text={line} />
        </span>
      </div>
      {said == null ? (
        actions == null ? null : (
          <div className="flex flex-wrap justify-end gap-(--cue-space-2)">{actions}</div>
        )
      ) : (
        <p role="status" className="text-ok">
          <UntrustedText text={said} />
        </p>
      )}
      {problem == null ? null : (
        <p role="alert" className="text-danger">
          <UntrustedText text={problem} />
        </p>
      )}
      {below}
    </li>
  );
}

/** A folder a step names: the one read, said as Approve says it, with the step's own offer (WS33). */
function FolderReason({ problem, document, tenant, where, onSelect }: ReasonProps) {
  const step =
    problem.stepId === null
      ? null
      : isObject(document.flow) && isObject(document.flow.steps)
        ? document.flow.steps[problem.stepId]
        : null;
  const folder = isObject(step) && isObject(step.in) && typeof step.in.folder === 'string' ? step.in.folder : '';
  const offer = useFolderOffer(folder, folder === '' ? null : tenant);
  const facts = offer.facts;
  const choose = (
    <Button size="sm" variant="ghost" onClick={() => onSelect(problem.stepId)}>
      <UntrustedText text={FOLDER_COPY.chooseProject(where)} />
    </Button>
  );
  const kind = facts?.offer ?? null;
  const actions =
    facts === null || facts.passes ? null : kind === 'create' ? (
      <Button size="sm" variant="primary" onClick={offer.create}>
        {FOLDER_COPY.createFromFolder}
      </Button>
    ) : kind === 'inside' ? (
      <>
        <Button size="sm" variant="ghost" onClick={offer.justThisFolder}>
          {FOLDER_COPY.justThisFolder}
        </Button>
        <Button size="sm" variant="primary" onClick={offer.createFromCheckout}>
          {FOLDER_COPY.createFromCheckout}
        </Button>
      </>
    ) : kind === 'allow' ? (
      <>
        {choose}
        <Button size="sm" variant="primary" loading={offer.busy} onClick={offer.allow}>
          {FOLDER_COPY.allow}
        </Button>
      </>
    ) : (
      choose
    );
  return (
    <ReasonRow
      stepId={problem.stepId}
      step={stepName(document, problem.stepId)}
      line={facts?.named ?? problem.message}
      actions={actions}
      said={offer.said}
      problem={offer.problem}
      below={offer.sheet}
    />
  );
}

/** A judge or a session on an AI account not enabled here (WS10, WS11): enable it here, or use one that is. */
function AiReason({ problem, document, tenant, where, judges, readJudge, onDocument }: ReasonProps) {
  const bridge = useBridge();
  const { accounts } = useAiAccountList();
  const account = aiAccountOfStep(document, problem.stepId);
  // What it said, and the line it said it under: a judge changed here changes the draft the line is read from.
  const [done, setDone] = useState<{ line: string; said: string } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const name = account === null ? null : aiName(account);
  const line = name === null ? problem.message : REFUSED_COPY.aiLine(name, where);
  const enabledHere = (id: string | null) =>
    tenant !== null &&
    id !== null &&
    aiEnabledIn(
      accounts?.find((each) => each.id === id),
      tenant,
    );
  // Another judge, on an account this workspace may use: the board's fallback, never a subscription judging can't use.
  const fallback = asksAJudge(document, problem.stepId)
    ? (judges.find((choice) => {
        const its = judgeAccountOf({ kind: choice.kind, provider: choice.provider });
        return its !== null && its !== account && its !== 'claude' && enabledHere(its);
      }) ?? null)
    : null;
  const fallbackAccount =
    fallback === null ? null : judgeAccountOf({ kind: fallback.kind, provider: fallback.provider });
  const enable = async () => {
    if (!known(account) || tenant === null || name === null) return;
    setBusy(true);
    setFailed(null);
    try {
      const result = await bridge.cli({ kind: 'eventsAiEnable', account, tenants: [tenant] });
      if (result.status !== 'ok') setFailed(result.status === 'failed' ? result.message : REFUSED_COPY.title);
      else setDone({ line, said: REFUSED_COPY.enabled(name, where) });
    } catch (error) {
      setFailed(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };
  const switchJudge = async () => {
    if (fallback === null || fallbackAccount === null) return;
    const judge = await readJudge(fallback);
    if (judge === null) return;
    setDone({ line, said: REFUSED_COPY.nowRuns(aiName(fallbackAccount)) });
    onDocument(problem.stepId === null ? setJudge(document, judge) : withJudgeAt(document, problem.stepId, judge));
  };
  return (
    <ReasonRow
      stepId={problem.stepId}
      step={stepName(document, problem.stepId)}
      line={done?.line ?? line}
      said={done?.said ?? null}
      problem={failed}
      actions={
        <>
          {fallback === null || fallbackAccount === null ? null : (
            <Button size="sm" variant="ghost" onClick={() => void switchJudge()}>
              {REFUSED_COPY.instead(aiName(fallbackAccount))}
            </Button>
          )}
          {!known(account) || name === null || tenant === null ? null : (
            <Button size="sm" variant="primary" loading={busy} onClick={() => void enable()}>
              <UntrustedText text={REFUSED_COPY.enable(name, where)} />
            </Button>
          )}
        </>
      }
    />
  );
}

/** An Add an issue step with no Linear connection here (WS25, WS26): connect one here, in this workspace. */
function LinearReason({ problem, document, tenant, where }: ReasonProps) {
  const { tenants } = useTenantView();
  const [connecting, setConnecting] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  return (
    <ReasonRow
      stepId={problem.stepId}
      step={stepName(document, problem.stepId)}
      line={REFUSED_COPY.noLinear(where)}
      said={said}
      actions={
        tenant === null ? null : (
          <Button size="sm" variant="primary" onClick={() => setConnecting(true)}>
            {REFUSED_COPY.connectHere}
          </Button>
        )
      }
      below={
        connecting ? (
          <ConnectLinearDialog
            tenants={tenants}
            into={tenant}
            fixed
            onClose={() => setConnecting(false)}
            onConnected={(_connection, label) => {
              setConnecting(false);
              setSaid(REFUSED_COPY.connected(label, where));
            }}
          />
        ) : null
      }
    />
  );
}

/**
 * A step that reaches a project: a worktree whose route can choose a plain folder (WS38, Task 5.1's words), with both ways
 * out; any other, the step chosen so the person can choose a project of this workspace.
 */
function ProjectReason({ problem, document, where, onDocument, onSelect }: ReasonProps) {
  const { projects } = useProjectsList();
  // Once a way out is taken, the row keeps what it said: the draft it was about has changed under it.
  const [done, setDone] = useState<{ line: string; said: string } | null>(null);
  const plain = worktreesOnFolders(document, projects ?? []).find((each) => each.worktreeId === problem.stepId) ?? null;
  if (done !== null)
    return (
      <ReasonRow stepId={problem.stepId} step={stepName(document, problem.stepId)} line={done.line} said={done.said} />
    );
  if (plain === null)
    return (
      <ReasonRow
        stepId={problem.stepId}
        step={stepName(document, problem.stepId)}
        line={problem.message}
        actions={
          <Button size="sm" variant="ghost" onClick={() => onSelect(problem.stepId)}>
            <UntrustedText text={FOLDER_COPY.chooseProject(where)} />
          </Button>
        }
      />
    );
  const route = stepName(document, plain.routeId);
  const names = joined(plain.folders.map((each) => each.name));
  const line = REFUSED_COPY.worktree(route, names);
  return (
    <ReasonRow
      stepId={problem.stepId}
      step={stepName(document, problem.stepId)}
      line={line}
      actions={
        <>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setDone({ line, said: REFUSED_COPY.dropped });
              onDocument(workInProjectFolder(document, plain.worktreeId));
            }}
          >
            {REFUSED_COPY.projectFolderInstead}
          </Button>
          <Button
            size="sm"
            variant="primary"
            onClick={() => {
              onDocument(
                takeOutOfRoute(
                  document,
                  plain.routeId,
                  plain.folders.map((each) => each.projectId),
                ),
              );
              setDone({ line, said: REFUSED_COPY.takenOut(route) });
            }}
          >
            <UntrustedText text={REFUSED_COPY.takeOut(names, route)} />
          </Button>
        </>
      }
    />
  );
}

/** Any other reason: the event service's own words for the person, and what fixes it, in a line. */
function PlainReason({ problem, document }: ReasonProps) {
  // A fix that names a command keeps only its words: the app prints no command (CONTRIBUTING, "Telling a person what to run").
  const fix = problem.fix?.split(': ')[0] ?? null;
  return (
    <ReasonRow
      stepId={problem.stepId}
      step={stepName(document, problem.stepId)}
      line={fix === null ? problem.message : `${problem.message} ${fix}.`}
    />
  );
}

export function RefusedDialog({
  document,
  problems,
  tenant,
  judges,
  readJudge,
  onDocument,
  onSelect,
  onClose,
}: {
  /** The draft the check read, which a fix changes. */
  document: JsonObject;
  problems: readonly WallProblem[];
  /** The workflow's workspace, as far as the app can say. */
  tenant: string | null;
  judges: readonly JudgeChoice[];
  readJudge: (choice: JudgeChoice) => Promise<JsonObject | null>;
  onDocument: (next: JsonObject) => void;
  /** The step chosen on the canvas, closing this, for the person to change it there. */
  onSelect: (stepId: string | null) => void;
  onClose: () => void;
}) {
  const { tenants } = useTenantView();
  const where = tenants.find((each) => each.word === tenant)?.label ?? tenant ?? '';
  // A fix changes the draft the next reason reads: each reads the latest.
  const [draft, setDraft] = useState(document);
  const change = (next: JsonObject) => {
    setDraft(next);
    onDocument(next);
  };
  return (
    <AlertDialog.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <AlertDialog.Content>
        <AlertDialog.Title>{REFUSED_COPY.title}</AlertDialog.Title>
        <AlertDialog.Description>{REFUSED_COPY.wallLead}</AlertDialog.Description>
        <ul className="flex flex-col gap-(--cue-space-2)">
          {problems.map((problem, index) => {
            const props: ReasonProps = {
              problem,
              document: draft,
              tenant,
              where,
              judges,
              readJudge,
              onDocument: change,
              onSelect: (stepId) => {
                onClose();
                onSelect(stepId);
              },
            };
            const key = `${problem.kind ?? ''}:${problem.stepId ?? ''}:${index}`;
            switch (problem.kind) {
              case 'folder':
                return <FolderReason key={key} {...props} />;
              case 'ai-account':
                return <AiReason key={key} {...props} />;
              case 'linear':
                return <LinearReason key={key} {...props} />;
              case 'project':
                return <ProjectReason key={key} {...props} />;
              default:
                return <PlainReason key={key} {...props} />;
            }
          })}
        </ul>
        <AlertDialog.Footer>
          <AlertDialog.Cancel>{REFUSED_COPY.close}</AlertDialog.Cancel>
        </AlertDialog.Footer>
      </AlertDialog.Content>
    </AlertDialog.Root>
  );
}
