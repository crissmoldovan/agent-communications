import type { FlowDocumentV1, FlowStep } from '@agentcomms/events';
import type { CanonicalFullRuleDocument } from '../../domain/activation-documents.ts';
import { EventDomainError } from '../../domain/lifecycle.ts';
import { type ClaudeStreamSwitch, isInside } from '../agent-sessions.ts';
import type { FlowActivationCheck } from './contracts.ts';

/** What a step does through Claude Stream, in the words of its refusal; null for a step that needs none of it. */
function throughClaudeStream(step: FlowStep): string | null {
  if (step.kind === 'start-session') return 'starts a session';
  if (step.kind === 'find-session') return 'finds a session';
  if (step.kind === 'wait' && 'turnEnd' in step.for) return "waits for a session's turn to end";
  if (step.kind === 'wait' && 'sessionIdle' in step.for) return 'waits for a session to be free';
  return null;
}

/**
 * What only Claude Stream can do, refused while its switch is off (no Claude Stream for now, design 2026-11-19 §4):
 * Start a session, Find a session, a Wait for a session's turn to end or for it to be free, and a session target found
 * by anything but a lane — by its folder, or the session a flow found. `CLAUDE_STREAM_OFF`, naming the first. The owner
 * asks it when a version is approved or turned on, and never of a derived tightening of the version already on, which
 * only narrows what was approved (`ActivationRuntime.prepareRule`). A session target found by a lane stays allowed: its
 * item waits in that lane for the session bound to it.
 *
 * With native sessions (design 2026-11-21) Start, Find and Wait are Agent Comms' own, and so are two session targets:
 * the session a flow found, and — in a workflow without a flow — one found by its folder that starts one when none is
 * (`ifNone: start`, §5.1), which passes Start a session's checks. A folder target that never starts one would only ever
 * reach a session someone else runs there, which only Claude Stream could type into: still refused, as is a folder target
 * in a flow, whose sessions its own Start a session step starts.
 */
export function assertNeedsNoClaudeStream(
  rule: CanonicalFullRuleDocument,
  options: { readonly native?: boolean } = {},
): void {
  const flow = (rule as { readonly flow?: FlowDocumentV1 }).flow;
  for (const [stepId, step] of Object.entries(flow?.steps ?? {})) {
    // With native sessions (design 2026-11-21 §5), Start, Find and Wait are Agent Comms' own: no Claude Stream.
    const what = options.native === true ? null : throughClaudeStream(step);
    if (what !== null)
      throw new EventDomainError(
        'CLAUDE_STREAM_OFF',
        `the step ${stepId} ${what} through Claude Stream, which isn't used: hand the work to a lane instead`,
      );
  }
  for (const target of rule.targets) {
    if (target.kind !== 'session' || 'lane' in target.find) continue;
    // The session a flow found is one Agent Comms started, or one the person runs through its lane.
    if (options.native === true && 'flow' in target.find) continue;
    // One it starts itself, outside a flow, as Start a session would (§5.1).
    if (options.native === true && flow === undefined && 'folder' in target.find && target.ifNone === 'start') continue;
    throw new EventDomainError(
      'CLAUDE_STREAM_OFF',
      'folder' in target.find
        ? `the session target ${target.targetId} is found by its folder, which needs Claude Stream: find it by lane instead`
        : `the session target ${target.targetId} is the session the flow found, which needs Claude Stream: deliver to a lane instead`,
    );
  }
}

/**
 * A start-session step's `{ folder }` place, checked at activation as the step checks it again when it runs (workflows
 * design §6.3): inside the folders the person allowed — the relay's allowed roots only while Claude Stream is on —
 * outside Agent Comms' own folders, and not the home folder itself; and a find-session step's `{ folder }`, never the
 * home folder or Agent Comms'. A session target's folder is held to the same at activation (`agent-sessions.ts`
 * `assertActivation`); a project's folders were checked when the person added them, and a worktree's root is checked
 * when the step makes it. While Claude Stream is off no start step runs, so its folder is not weighed against the
 * roots: `assertNeedsNoClaudeStream` refuses it when a version is approved, and a derived tightening of one already on
 * is not held back by roots that no longer count. The home-folder and kept-out rules stand either way.
 */
export function startFolderCheck(sessions: {
  sessionRoots(): Promise<readonly string[]>;
  deniedFolders(): readonly string[];
  sessionFolderProblem(folder: string): Promise<'home' | 'agent-comms' | null>;
  /** Claude Stream's switch: `on` when left out. */
  claudeStream?: (() => ClaudeStreamSwitch) | undefined;
}): FlowActivationCheck {
  return async (rule) => {
    const flow = (rule as { readonly flow?: FlowDocumentV1 }).flow;
    if (flow === undefined) return;
    // A find step's folder is never the home folder, or one of Agent Comms' own, either: no session there is sent to
    // (security review of discover projects §7, finding 3). Its folder need not be inside the roots: it starts nothing.
    for (const [stepId, step] of Object.entries(flow.steps)) {
      if (step.kind !== 'find-session' || !('folder' in step.in)) continue;
      const problem = await sessions.sessionFolderProblem(step.in.folder);
      if (problem !== null)
        throw new EventDomainError(
          'VERSION_DOCUMENT_INVALID',
          problem === 'home'
            ? `the step ${stepId} looks for a session in ${step.in.folder}, your home folder itself, where no session is sent to`
            : `the step ${stepId} looks for a session in ${step.in.folder}, which is or holds a folder no session works in: Agent Comms' own, your Downloads, Claude's or Codex's, or the relay's home`,
        );
    }
    const folders = Object.entries(flow.steps).flatMap(([stepId, step]) =>
      step.kind === 'start-session' && 'folder' in step.in ? [{ stepId, folder: step.in.folder }] : [],
    );
    if (folders.length === 0) return;
    const denied = sessions.deniedFolders();
    const weighed = sessions.claudeStream?.() !== 'off';
    const roots = weighed ? await sessions.sessionRoots() : [];
    for (const { stepId, folder } of folders) {
      const problem = await sessions.sessionFolderProblem(folder);
      if (problem !== null)
        throw new EventDomainError(
          'VERSION_DOCUMENT_INVALID',
          problem === 'home'
            ? `the step ${stepId} starts a session in ${folder}, your home folder itself, where no session is started`
            : `the step ${stepId} starts a session in ${folder}, which is or holds a folder no session works in: Agent Comms' own, your Downloads, Claude's or Codex's, or the relay's home`,
        );
      if (denied.some((own) => isInside(folder, own) || isInside(own, folder)))
        throw new EventDomainError(
          'VERSION_DOCUMENT_INVALID',
          `the step ${stepId} starts a session in ${folder}, one of Agent Comms' own folders, which no session works in`,
        );
      if (!weighed) continue;
      if (roots.length === 0)
        throw new EventDomainError(
          'VERSION_DOCUMENT_INVALID',
          `the step ${stepId}'s folder ${folder} cannot be checked: the relay does not say its allowed roots, and none is set: add its root in Settings → Integrations → Agent sessions (integration set agent-sessions --allow-folder)`,
        );
      if (!roots.some((root) => isInside(folder, root)))
        throw new EventDomainError(
          'VERSION_DOCUMENT_INVALID',
          `the step ${stepId} starts a session in ${folder}, which is not inside the relay's allowed roots`,
        );
    }
  };
}
