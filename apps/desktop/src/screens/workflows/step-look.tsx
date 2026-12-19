/**
 * How a step is marked wherever it is named beside a canvas (screens rework design 2026-11-16; boards `designer.html`,
 * `workflow-run.html`, `workflow-review.html`): its kind's small icon, the same one the palette shows, so a step reads as
 * one thing on the canvas, in a run's steps and in the properties. And the context a canvas that is only drawn needs: the
 * accounts' names, and nothing to edit with.
 */
import {
  Bell,
  Clock,
  Columns2,
  FilePlus2,
  FileSearch,
  FolderGit2,
  FolderSearch,
  Hourglass,
  Inbox,
  type LucideIcon,
  MessageSquareText,
  PencilLine,
  Play,
  Radio,
  Scale,
  Search,
  Send,
  Split,
  SquareCheck,
  TimerReset,
  Users,
  Webhook,
} from 'lucide-react';
import type { AccountNames } from '../../account-aliases.ts';
import { isObject, type JsonObject } from '../../rule-editor/model.ts';
import { flowOfDocument, targetOf } from '../../workflows/canvas.ts';
import type { DesignerContext } from './Designer.tsx';

/** A step's kind as its icon: a deliver step by what it delivers to, a wait by what it waits for. */
export function stepIcon(document: JsonObject, stepId: string): LucideIcon {
  const steps = flowOfDocument(document).flow.steps as unknown as Readonly<Record<string, unknown>> | undefined;
  const step = isObject(steps?.[stepId] as never) ? (steps?.[stepId] as JsonObject) : null;
  switch (step?.kind) {
    case 'condition':
      return Split;
    case 'judge':
      return Scale;
    case 'route':
      return FolderSearch;
    case 'team':
      return Users;
    case 'find-issue':
      return FileSearch;
    case 'split':
      return Columns2;
    case 'find-session':
      return Search;
    case 'start-session':
      return Play;
    case 'worktree':
      return FolderGit2;
    case 'notify':
      return Bell;
    case 'raise':
      return Radio;
    case 'wait': {
      const waits = isObject(step.for) ? Object.keys(step.for)[0] : undefined;
      return waits === 'turnEnd' ? Hourglass : waits === 'sessionIdle' ? TimerReset : Clock;
    }
    case 'deliver': {
      const target = targetOf(document, step);
      switch (target?.kind) {
        case 'linear':
          return FilePlus2;
        case 'linear-change': {
          const state = isObject(target.state) ? target.state.type : null;
          if (state === 'completed' || state === 'canceled') return SquareCheck;
          return Object.hasOwn(target, 'comment') ? MessageSquareText : PencilLine;
        }
        case 'webhook':
          return Webhook;
        case 'queue':
          return Inbox;
        default:
          return Send;
      }
    }
    default:
      return Send;
  }
}

/** A step's icon, drawn at the size a pane's head shows it. */
export function StepIcon({ document, stepId }: { document: JsonObject; stepId: string }) {
  const Icon = stepIcon(document, stepId);
  return <Icon aria-hidden="true" className="size-(--cue-icon-sm)" />;
}

/** What a canvas that is only drawn needs: the accounts' names, and nothing to edit with. */
export function viewOnlyContext(names: AccountNames): DesignerContext {
  const none = () => undefined;
  return {
    names,
    takenTargetIds: new Set(),
    webhooks: [],
    judges: [],
    readJudge: async () => null,
    linear: null,
    onEditAsText: none,
    visual: {
      names,
      judges: [],
      onChooseJudge: none,
      judgeReading: false,
      judgeProblem: null,
      linear: null,
      takenTargetIds: new Set(),
      onEditAsText: none,
      onIntegrations: null,
    },
  };
}
