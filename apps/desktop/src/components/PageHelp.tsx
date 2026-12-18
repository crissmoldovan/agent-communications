/**
 * A page's help (0.37 design §1, the owner's first test round): an info button beside the page's title, in the same
 * place on every screen, that opens a sheet from the right saying what the page is for, how to use it in a few short
 * steps, and, where there is one, where to read more. The page itself keeps only what it needs to be used: the
 * paragraph that explained it lives here.
 *
 * Escape and the sheet's close button end it, and focus goes back to the button (Base UI's dialog, under `Sheet`).
 * Learn more opens in the browser through `open_link`, so it names only a page that allow-list takes (`links.rs`).
 */
import { IconButton, Link, Sheet } from '@cueplusplus/ui';
import { Info } from 'lucide-react';
import { type ReactNode, useContext, useId, useState } from 'react';
import { useBridge } from '../bridge-context.tsx';
import { errorMessage } from '../ipc.ts';
import { keptContext } from '../kept-context.ts';
import { UntrustedText } from './UntrustedText.tsx';

export const PAGE_HELP_COPY = {
  open: 'About this page',
  what: 'What this page is for',
  parts: 'The parts',
  how: 'How to use it',
  more: 'Learn more',
  close: 'Close',
} as const;

/**
 * A part of a page's help under its own heading (sub-navigation design 2026-11-11: Messages' Threads, People's Why the
 * list is short): after How to use it, or with `first`, before it.
 */
export interface PageHelpSection {
  readonly heading: string;
  readonly lines: readonly string[];
  readonly first?: boolean | undefined;
}

/** What one page's help says. */
export interface PageHelpContent {
  /** The sheet's heading, where it is not the page's title: a tab's name, on a page whose help is the tab's. */
  readonly title?: string | undefined;
  /** What the page is for: a sentence or two, each a paragraph. */
  readonly what: readonly string[];
  /**
   * A page with parts (sub-navigation design N9): each part, in its rail's order, with what it holds, as the boards'
   * sheets list them under "The parts".
   */
  readonly parts?: readonly string[] | undefined;
  /** How to use it: a few short steps, in order. */
  readonly steps: readonly string[];
  /** The steps' heading, where it is not "How to use it": "The parts", on a screen whose help lists its parts. */
  readonly stepsTitle?: string | undefined;
  /** What else a page's board says under a heading of its own. */
  readonly sections?: readonly PageHelpSection[] | undefined;
  /** More, each under a heading of its own after the steps, as a board's sheet has them: Dry run, Changing it. */
  readonly notes?: readonly { readonly title: string; readonly body: ReactNode }[] | undefined;
  /** Where to read more: a page `open_link` opens (`links.rs`, `may_open`), and the words of its link. */
  readonly more?: { readonly label: string; readonly url: string } | undefined;
}

/** One headed part of the sheet. */
function HelpSection({ section }: { section: PageHelpSection }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-(--cue-space-2)">
      <h3 id={id} className="font-semibold text-fg">
        {section.heading}
      </h3>
      {section.lines.map((line) => (
        <p key={line} className="text-fg-muted">
          {line}
        </p>
      ))}
    </section>
  );
}

const CloseHelp = keptContext<() => void>('CloseHelp', () => undefined);

/** Closes the sheet a note's link stands in, before the link takes the person elsewhere on the page or the app. */
export function useCloseHelp(): () => void {
  return useContext(CloseHelp);
}

/**
 * The info button and the sheet it opens. `title` is the page's name, the sheet's heading; `label` names the button where
 * it stands on something that is not a page, as the adoption sheet's does. With `open`, the page opens it too, as
 * People's Why so few? does.
 */
export function PageHelp({
  title,
  help,
  label,
  open,
  onOpenChange,
}: {
  title: string;
  help: PageHelpContent;
  label?: string | undefined;
  open?: boolean | undefined;
  onOpenChange?: ((open: boolean) => void) | undefined;
}) {
  const bridge = useBridge();
  const [problem, setProblem] = useState<string | null>(null);
  const [ownOpen, setOwnOpen] = useState(false);
  const id = useId();
  const { more, parts = [], notes = [] } = help;
  const sections = help.sections ?? [];
  const shown = open ?? ownOpen;
  const setShown = (next: boolean) => {
    setOwnOpen(next);
    onOpenChange?.(next);
  };
  return (
    <Sheet.Root
      open={shown}
      onOpenChange={(next: boolean) => {
        setProblem(null);
        setShown(next);
      }}
    >
      <Sheet.Trigger render={<IconButton aria-label={label ?? PAGE_HELP_COPY.open} icon={Info} size="sm" />} />
      <Sheet.Content side="right" closeLabel={PAGE_HELP_COPY.close}>
        <Sheet.Title>{help.title ?? title}</Sheet.Title>
        <section aria-labelledby={`${id}-what`} className="flex flex-col gap-(--cue-space-2)">
          <h3 id={`${id}-what`} className="font-semibold text-fg">
            {PAGE_HELP_COPY.what}
          </h3>
          {help.what.map((line) => (
            <p key={line} className="text-fg-muted">
              {line}
            </p>
          ))}
        </section>
        {parts.length === 0 ? null : (
          <section aria-labelledby={`${id}-parts`} className="flex flex-col gap-(--cue-space-2)">
            <h3 id={`${id}-parts`} className="font-semibold text-fg">
              {PAGE_HELP_COPY.parts}
            </h3>
            <ol className="flex list-decimal flex-col gap-(--cue-space-2) ps-(--cue-space-5) text-fg-muted">
              {parts.map((part) => (
                <li key={part}>{part}</li>
              ))}
            </ol>
          </section>
        )}
        {sections
          .filter((section) => section.first === true)
          .map((section) => (
            <HelpSection key={section.heading} section={section} />
          ))}
        {help.steps.length === 0 ? null : (
          <section aria-labelledby={`${id}-how`} className="flex flex-col gap-(--cue-space-2)">
            <h3 id={`${id}-how`} className="font-semibold text-fg">
              {help.stepsTitle ?? PAGE_HELP_COPY.how}
            </h3>
            <ol className="flex list-decimal flex-col gap-(--cue-space-2) ps-(--cue-space-5) text-fg-muted">
              {help.steps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
          </section>
        )}
        {sections
          .filter((section) => section.first !== true)
          .map((section) => (
            <HelpSection key={section.heading} section={section} />
          ))}
        <CloseHelp.Provider value={() => setShown(false)}>
          {notes.map((note, index) => (
            <section
              key={note.title}
              aria-labelledby={`${id}-note-${index}`}
              className="flex flex-col gap-(--cue-space-2)"
            >
              <h3 id={`${id}-note-${index}`} className="font-semibold text-fg">
                {note.title}
              </h3>
              {typeof note.body === 'string' ? <p className="text-fg-muted">{note.body}</p> : note.body}
            </section>
          ))}
        </CloseHelp.Provider>
        {more === undefined ? null : (
          <section aria-labelledby={`${id}-more`} className="flex flex-col gap-(--cue-space-2)">
            <h3 id={`${id}-more`} className="font-semibold text-fg">
              {PAGE_HELP_COPY.more}
            </h3>
            <p>
              <Link
                href={more.url}
                external
                onClick={(event) => {
                  // The window never leaves the app: the page opens in the browser, through `open_link`.
                  event.preventDefault();
                  setProblem(null);
                  bridge.openLink(more.url).catch((error: unknown) => setProblem(errorMessage(error)));
                }}
              >
                {more.label}
              </Link>
            </p>
            {problem === null ? null : (
              <p role="alert" className="text-danger">
                <UntrustedText text={problem} />
              </p>
            )}
          </section>
        )}
      </Sheet.Content>
    </Sheet.Root>
  );
}

/**
 * A sub-page's own heading, with its help beside it, as a page's title has its own (0.37 design §1): Add a project,
 * Add a subscriber, Add a connection.
 */
export function SubPageTitle({ title, help }: { title: string; help: PageHelpContent }) {
  return (
    <div className="flex items-center gap-(--cue-space-2)">
      <h2 className="font-semibold text-(length:--cue-text-title) text-fg">{title}</h2>
      <PageHelp title={title} help={help} />
    </div>
  );
}
