/**
 * The workflow editor's title row (0.37 round 3, the owner's second look: "the top header is problematic … things
 * overlapping badly"), above the editor's toolbar, so the workflow's name never shares a row with the tools:
 *
 * - **Back** to where the editor was opened from — the list, or the workflow's own page — as its arrow alone, so the
 *   workflow's name is not said twice beside its title ("← client-asks  Edit client-asks"); where it goes is its name
 *   for a screen reader, and its tooltip;
 * - **the workflow's name**, the editor's heading, cut short with an ellipsis when the row is narrow and never drawn
 *   under anything; cut, it can be focused, and the whole name shows on hover and on focus;
 * - **the page's help** beside the name (`PageHelp`, the 0.37 layout §1), which holds what the canvas once said under
 *   it;
 * - **the problems**, as a count that opens a list whose every line selects what it is about, and **the version**
 *   (each chip on one line) — all beside the name in a wide row; in a narrow one, the problems beside the name and the
 *   version's chips beneath it;
 * - **Cancel, Save draft and Review and approve…** at the row's end. Below the narrowest room the name needs, they go
 *   to a line of their own rather than over it.
 */
import { Button, IconButton, Popover, Tooltip } from '@cueplusplus/ui';
import { ArrowLeft, TriangleAlert } from 'lucide-react';
import { type ReactNode, type RefObject, useEffect, useRef, useState } from 'react';
import type { AccountNames } from '../../account-aliases.ts';
import { PageHelp, type PageHelpContent } from '../../components/PageHelp.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import type { RulePart } from '../../events-rules.ts';
import { EDITOR_LAYOUT_COPY } from '../../workflows/copy.ts';
import { Sentence } from '../events/parts.tsx';

/** One thing to fix before the workflow can be saved: what it is about (a step, or the workflow), in words. */
export interface EditorProblem {
  readonly stepId: string | null;
  /** What it is about, in words: the step's title, never its id (W1). */
  readonly where?: string;
  readonly message?: string;
  readonly parts?: readonly RulePart[];
}

/**
 * The editor's help (the 0.37 layout §1): what the canvas said in a line under it until round 3 — orange steps, how
 * to connect them, React Flow — with how to use the editor, in plain words.
 */
export const WORKFLOW_EDITOR_HELP: PageHelpContent = {
  title: 'Drawing a workflow',
  what: [
    'Here you draw what a workflow does: what starts it, which messages it takes, then each step, with an arrow from each of its outcomes to the step that comes next. Nothing you draw runs until you approve it.',
    'Orange steps act outside Agent Comms, and each is listed when you approve. Drawn with React Flow.',
  ],
  steps: [
    'Add a step from the steps on the left: drag it onto the canvas, or press it.',
    'Drag from an outcome to a step to connect them, or choose where it goes in the step’s properties on the right.',
    'Top to bottom or Left to right, in the toolbar, turns every workflow’s graph: each step takes its arrow in on its top and sends its outcomes out of its bottom, or in on its left and out of its right.',
    'Select a step to change it on the right. With nothing selected, the right shows the workflow’s own settings.',
    'Describe it… drafts the steps from your words. Test runs messages through the workflow, with nothing sent.',
    'Save draft keeps a new version, as the status bar at the foot says: nothing runs, and the version that is on keeps running, until you approve it. Review and approve… shows what it will do, and switches it on once you approve.',
  ],
  sections: [
    {
      heading: 'Workflow settings',
      lines: [
        'With nothing selected, the right shows the settings of the whole workflow: its limits, where its events are named, what starts it, and a dry run.',
        'A straight line becomes a workflow with steps once you add a step or a branch: its next version, approved like any other.',
        'Started by another workflow: its own messages still pass its own trigger and judge.',
      ],
    },
  ],
};

/** Whether `ref`'s text is cut short: wider than the room it is given. False until measured, and in jsdom. */
function useCut(ref: RefObject<HTMLElement | null>, text: string): boolean {
  const [cut, setCut] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new name is measured again, though only the element is read.
  useEffect(() => {
    const element = ref.current;
    if (element === null) return;
    const measure = () => setCut(element.scrollWidth > element.clientWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, text]);
  return cut;
}

/** The workflow's name, the editor's heading: whole, or cut short with its whole name on hover and on focus. */
function Name({ text }: { text: string }) {
  // The trigger is typed as the button it draws by default; here it draws the heading, which is all the ref reads.
  const heading = useRef<HTMLButtonElement>(null);
  const cut = useCut(heading, text);
  return (
    <Tooltip.Root disabled={!cut}>
      {/* The trigger's own props win over its element's, so the heading's are given to the trigger. */}
      <Tooltip.Trigger
        ref={heading}
        render={(props) => <h2 {...props} />}
        data-slot="editor-name"
        data-cut={cut ? 'true' : undefined}
        // Cut short, the name can be focused, so a keyboard reaches its whole text as a pointer does.
        tabIndex={cut ? 0 : undefined}
        className="min-w-0 truncate rounded-control font-semibold **:whitespace-nowrap text-(length:--cue-text-emphasis) text-fg focus-visible:outline-solid focus-visible:outline-[length:var(--cue-style-focus-width,var(--cue-focus-ring))] focus-visible:outline-(--cue-focus) focus-visible:outline-offset-1"
      >
        <UntrustedText text={text} />
      </Tooltip.Trigger>
      <Tooltip.Content>
        <UntrustedText text={text} />
      </Tooltip.Content>
    </Tooltip.Root>
  );
}

export interface EditorTitleProps {
  /** The editor's title — "Edit client-asks" — its heading. */
  title: string;
  back: { label: string; onBack: () => void };
  /** The version's chips: the draft or saved one, and the one that is on. */
  chips: ReactNode;
  problems: readonly EditorProblem[];
  problemsOpen: boolean;
  onProblemsOpen: (open: boolean) => void;
  /** A problem chosen from the list: its step selected, or the workflow's settings. */
  onPick: (problem: EditorProblem) => void;
  /** What the problems list is headed with: what is left to fix. */
  heading: string;
  names: AccountNames;
  /** Cancel, Save draft and Review and approve…. */
  actions: ReactNode;
  /** The page's help beside the name: the editor's, by default; none beside Describe it (board `describe.html`). */
  help?: PageHelpContent | null;
}

export function EditorTitle({
  title,
  back,
  chips,
  problems,
  problemsOpen,
  onProblemsOpen,
  onPick,
  heading,
  names,
  actions,
  help = WORKFLOW_EDITOR_HELP,
}: EditorTitleProps) {
  return (
    <div
      data-slot="editor-title"
      className="@container shrink-0 border-border border-b bg-surface-1 px-(--cue-space-3) py-(--cue-space-2)"
    >
      <div className="flex flex-wrap items-center gap-x-(--cue-space-4) gap-y-(--cue-space-2)">
        {/* The name's side: never narrower than the name and its chips need, or the actions go below it. */}
        <div className="flex min-w-[min(100%,18rem)] flex-1 basis-0 items-center gap-(--cue-space-2)">
          <Tooltip.Root>
            <Tooltip.Trigger
              render={
                <IconButton
                  size="sm"
                  icon={ArrowLeft}
                  aria-label={back.label}
                  className="shrink-0"
                  onClick={back.onBack}
                />
              }
            />
            <Tooltip.Content side="bottom">
              <UntrustedText text={back.label} />
            </Tooltip.Content>
          </Tooltip.Root>
          {/*
           * A narrow row: the name, its help and the problems on one line, the version's chips on the next. A wide one:
           * all on one line, the version first after the name. A name too long for its line is cut short.
           */}
          <div className="flex min-w-0 flex-1 flex-col gap-(--cue-space-1) @4xl:flex-row @4xl:items-center @4xl:gap-(--cue-space-3)">
            {/* The first line in a narrow row; in a wide one its parts join the row's (`contents`). */}
            <div className="flex min-w-0 items-center gap-(--cue-space-3) @4xl:contents">
              <div className="flex min-w-0 items-center gap-(--cue-space-1)">
                <Name text={title} />
                {help === null ? null : (
                  <span className="shrink-0">
                    <PageHelp title={title} help={help} />
                  </span>
                )}
              </div>
              <div data-slot="editor-problems" className="flex shrink-0 items-center @4xl:order-last">
                {/* Only when there is something to fix (board `designer.html`): no "Nothing to fix" (W2). */}
                {problems.length === 0 ? null : (
                  <Popover.Root open={problemsOpen} onOpenChange={onProblemsOpen}>
                    <Popover.Trigger
                      render={
                        <Button
                          size="sm"
                          variant="secondary"
                          icon={TriangleAlert}
                          data-slot="problems"
                          className="text-warn"
                        >
                          {EDITOR_LAYOUT_COPY.problems(problems.length)}
                        </Button>
                      }
                    />
                    <Popover.Content side="bottom" align="start">
                      <Popover.Title className="font-normal text-(length:--cue-text-ui) text-fg-muted">
                        {heading}
                      </Popover.Title>
                      <ul className="m-0 flex list-none flex-col gap-(--cue-space-1) p-0">
                        {problems.map((problem, index) => (
                          // biome-ignore lint/suspicious/noArrayIndexKey: the checks come in a fixed order for one document.
                          <li key={index}>
                            <button
                              type="button"
                              data-problem={problem.stepId ?? 'workflow'}
                              className="flex w-full items-start gap-(--cue-space-2) rounded-control border-0 bg-transparent px-(--cue-space-2) py-(--cue-space-1) text-left hover:bg-surface-2"
                              onClick={() => onPick(problem)}
                            >
                              <span aria-hidden="true" className="mt-2 size-1.5 shrink-0 rounded-full bg-warn" />
                              <span className="text-fg">
                                <UntrustedText text={`${problem.where ?? EDITOR_LAYOUT_COPY.theWorkflow}: `} />
                                {problem.parts === undefined ? (
                                  <UntrustedText text={problem.message ?? ''} />
                                ) : (
                                  <Sentence parts={[...problem.parts]} names={names} />
                                )}
                              </span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    </Popover.Content>
                  </Popover.Root>
                )}
              </div>
            </div>
            <div
              data-slot="editor-state"
              className="flex min-w-0 items-center gap-(--cue-space-2) whitespace-nowrap text-(length:--cue-text-ui) text-fg-muted"
            >
              {chips}
            </div>
          </div>
        </div>
        <div data-slot="editor-actions" className="ml-auto flex shrink-0 items-center gap-(--cue-space-2)">
          {actions}
        </div>
      </div>
    </div>
  );
}
