/**
 * A workflow stopped at the wall (design 2026-11-06-workspaces WS22; board `Workflows`, `Workspace`): its running version
 * reaches something outside its workspace, so it stops, and comes back the moment the gap is fixed, with nothing renewed.
 * The list says what stopped it, by kind and step, and the fix: for an AI account not enabled here, Enable it here, then
 * "Back on. It picks up the next message." Where its fix is on another page of the app, the line has a button that goes
 * there: Linear's page for a Linear team no connection here holds; the workflow itself, See why ›, for a folder or a
 * project, whose fix is made at its step (boards `Workspace`, `WorkflowRefused`). Any other kind keeps its words alone:
 * the app has no place that fixes it. One that only waits for this Mac to move over to workspaces says so, and that it
 * starts again by itself.
 */
import { Button } from '@cueplusplus/ui';
import { useState } from 'react';
import { useBridge } from '../../bridge-context.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import type { RuleStoppedV1 } from '../../events-rules.ts';
import { AI_ACCOUNT_IDS, type AiAccountId, errorMessage } from '../../ipc.ts';
import type { JsonObject } from '../../rule-editor/model.ts';
import { aiAccountOfStep } from '../../workflows/wall-fixes.ts';
import { AI_ACCOUNT_WORDS } from '../tenant/ai-account-words.ts';

export const STOPPED_COPY = {
  chip: 'Stopped',
  waitingChip: 'Waiting',
  filter: 'Stopped',
  /** What Waiting means: its chip's hover. */
  waiting:
    'It waits until this Mac has moved over to workspaces, and nothing goes out meanwhile. It starts again by itself once that is done.',
  backOn: 'Back on. It picks up the next message.',
  enableHere: 'Enable it here',
  openLinear: 'Open Linear ›',
  seeWhy: 'See why ›',
  aiAccount: (name: string, where: string) => `Stopped: ${name} isn’t enabled in ${where}.`,
  why: {
    'ai-account': (where: string) => `Stopped: an AI account it uses isn’t enabled in ${where}.`,
    folder: (where: string) =>
      `Stopped: a folder it works in isn’t in a project in ${where}. Open it, and create the project from its step.`,
    project: (where: string) => `Stopped: a project it uses isn’t in ${where} any more, or its folder has moved.`,
    lane: (where: string) => `Stopped: a lane it uses isn’t carried in ${where}.`,
    target: (where: string) => `Stopped: what it delivers to isn’t in ${where}.`,
    subscriber: (where: string) => `Stopped: a subscriber it delivers to isn’t in ${where}.`,
    linear: (where: string) =>
      `Stopped: no Linear connection in ${where} holds its team. Connect one on the Linear page.`,
    chain: () => 'Stopped: it starts from a workflow of another workspace.',
    'trigger-accounts': () => 'Stopped: its accounts aren’t all in one workspace.',
  } as Readonly<Record<string, (where: string) => string>>,
  other: 'Stopped: it reaches something outside its workspace.',
} as const;

const known = (id: string | null): id is AiAccountId =>
  id !== null && (AI_ACCOUNT_IDS as readonly string[]).includes(id);

/** What stopped it, in a line, and its fix where the app can make it here. */
export function StoppedLine({
  stopped,
  document,
  tenant,
  where,
  onFixed,
  onLinear,
  onOpen,
}: {
  stopped: RuleStoppedV1;
  /** Its running version's document, when read: it says which AI account a step uses. */
  document: JsonObject | null;
  /** Its workspace's word and label, from its trigger accounts. */
  tenant: string | null;
  where: string;
  /** The fix was made: the list is read again, and says whether it is back on. */
  onFixed: () => void;
  /** Goes to Linear's page; absent where the app can't go there. */
  onLinear?: (() => void) | undefined;
  /** Opens the workflow where its steps are changed; absent where it can't be opened. */
  onOpen?: (() => void) | undefined;
}) {
  const bridge = useBridge();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // One that only waits for this Mac to move over says so in its chip, Waiting, and its hover (screen text design, T2).
  if (stopped.waitsForAdoption) return null;
  const account = stopped.kind === 'ai-account' && document !== null ? aiAccountOfStep(document, stopped.step) : null;
  const line =
    known(account) && where !== ''
      ? STOPPED_COPY.aiAccount(AI_ACCOUNT_WORDS[account].short, where)
      : (STOPPED_COPY.why[stopped.kind]?.(where === '' ? 'its workspace' : where) ?? STOPPED_COPY.other);
  const enable = async () => {
    if (!known(account) || tenant === null) return;
    setBusy(true);
    setProblem(null);
    try {
      const result = await bridge.cli({ kind: 'eventsAiEnable', account, tenants: [tenant] });
      if (result.status !== 'ok') setProblem(result.status === 'failed' ? result.message : STOPPED_COPY.other);
      else onFixed();
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };
  // Where the fix is elsewhere in the app, the way there; null for a kind no page fixes.
  const goTo =
    stopped.kind === 'linear' && onLinear !== undefined
      ? { label: STOPPED_COPY.openLinear, go: onLinear }
      : (stopped.kind === 'folder' || stopped.kind === 'project') && onOpen !== undefined
        ? { label: STOPPED_COPY.seeWhy, go: onOpen }
        : null;
  return (
    <div data-slot="rule-stopped" className="flex flex-wrap items-center gap-(--cue-space-2)">
      <p className="min-w-0 flex-1 text-warn">
        <UntrustedText text={line} />
      </p>
      {known(account) && tenant !== null ? (
        <Button size="sm" variant="primary" loading={busy} onClick={() => void enable()}>
          {STOPPED_COPY.enableHere}
        </Button>
      ) : goTo === null ? null : (
        <Button size="sm" variant="secondary" onClick={goTo.go}>
          {goTo.label}
        </Button>
      )}
      {problem === null ? null : (
        <p role="alert" className="w-full text-danger">
          <UntrustedText text={problem} />
        </p>
      )}
    </div>
  );
}
