import { PageShell, type PageShellProps } from '@cueplusplus/ui';
import { type ReactNode, useCallback, useContext, useId, useMemo, useState } from 'react';
import { LoadingRows } from '../components/Loading.tsx';
import { PageHelp, type PageHelpContent } from '../components/PageHelp.tsx';
import { PartHeading } from '../components/PartHeading.tsx';
import { ServiceBanner } from '../components/ServiceBanner.tsx';
import { keptContext } from '../kept-context.ts';
import { useTenantView } from './tenant/TenantProvider.tsx';

/**
 * How wide a screen's content gets — one rule for every page (0.37 test round 3, spec §5.4): `full` fills the window,
 * for lists, tables, cards and canvases; `reading` caps text and forms at a readable measure (cue-ui's reading column,
 * `--cue-measure-narrow`), for Settings, Updates and a single item's detail. Neither is ever centred: every page starts
 * at the left, under its title.
 */
export type ScreenWidth = 'full' | 'reading';

/**
 * PageShell centres its column (`mx-auto`); a page here never is, so its margin is pinned to the left, which
 * cue-ui's class merge keeps over its own.
 */
const NOT_CENTRED = 'mx-0';

/** The body's classes at each width: the whole width, or the reading measure, from the left. */
const BODY: Readonly<Record<ScreenWidth, string>> = {
  full: 'flex w-full min-w-0 flex-col',
  reading: 'flex w-full min-w-0 max-w-(--cue-measure-narrow) flex-col',
};

/*
 * The help button sits in PageShell's header, as its actions, right after the title rather than at the far end: the
 * header is told to start its row there, and the title's column to take only what its words need. It stays out of the
 * `<h1>`, so the heading is named by the page's title alone. A screen's own actions — New workflow…, Add project… —
 * take the rest of that row and sit at its far end (owner feedback 2026-10-30: the button under the title wasted a row).
 * A page that draws its own header with `PageFrame` — one account's, with its trail above its title — uses it too.
 */
export const HELP_BESIDE_TITLE = [
  '[&>[data-slot=page-shell-header]]:justify-start',
  '[&>[data-slot=page-shell-header]]:items-center',
  '[&>[data-slot=page-shell-header]]:gap-(--cue-space-2)',
  '[&>[data-slot=page-shell-header]>:first-child]:min-w-0',
  '[&>[data-slot=page-shell-header]>[data-slot=page-shell-actions]]:flex-1',
].join(' ');

/**
 * Tighter than PageShell's own rhythm (owner feedback 2026-10-30, "the whole header part is wasting a lot of space"):
 * less above the title, and less between the title and the page.
 */
const COMPACT = 'pt-(--cue-space-5) gap-(--cue-space-4)';

/**
 * Whether a screen that filters by the workspace chosen can't say yet what is in it: a workspace is chosen, and the
 * workspaces are still being read, so no row is known to be its own (owner feedback 2026-11-08, "no loading states").
 */
export function useViewSettling(): boolean {
  const { view, status } = useTenantView();
  return view.kind === 'one' && status === 'loading';
}

/**
 * A screen's body, for a screen that filters by the workspace chosen (`filtered`): while the view is settling, placeholder
 * rows stand where its content will go, and the content waits, out of sight, with its reads already out — so no empty
 * state or count of 0 is said of a workspace whose rows are only not known yet. Any other body is drawn as it is.
 */
function FilteredBody({
  filtered,
  workspaces = false,
  children,
}: {
  filtered: boolean;
  workspaces?: boolean;
  children: ReactNode;
}) {
  const { status } = useTenantView();
  const viewSettling = useViewSettling();
  // A body that names each workspace (`workspaces`) waits for the list in All too.
  const settling = (filtered && viewSettling) || (workspaces && status === 'loading');
  if (!filtered && !workspaces) return <>{children}</>;
  return (
    <>
      {settling ? <LoadingRows /> : null}
      <div data-slot="filtered-content" hidden={settling || undefined} className={settling ? 'hidden' : 'contents'}>
        {children}
      </div>
    </>
  );
}

/**
 * A page at the width rule: PageShell's header and gutters, never centred, its body at `width` (`data-width` says
 * which). For a page that draws its own header — a single item's detail, with Back above its title — as `ScreenFrame`
 * is for a screen's.
 */
export function PageFrame({
  width = 'full',
  className,
  filtered = false,
  children,
  ...shell
}: Omit<PageShellProps, 'width'> & {
  width?: ScreenWidth;
  /** The page filters by the workspace chosen: it says it is loading until the view can say what is in it. */
  filtered?: boolean;
}) {
  return (
    <PageShell
      {...shell}
      width="full"
      data-width={width}
      className={className === undefined ? `${COMPACT} ${NOT_CENTRED}` : `${className} ${COMPACT} ${NOT_CENTRED}`}
    >
      <div data-slot="page-body" className={`${BODY[width]} gap-(--cue-space-6)`}>
        <FilteredBody filtered={filtered}>{children}</FilteredBody>
      </div>
    </PageShell>
  );
}

/** A screen's heading as `ScreenFrame` draws it: its title (with its mark), its help, a note and its actions. */
export interface ScreenHead {
  readonly title: ReactNode;
  readonly help: ReactNode;
  /** Icon buttons right after the help, beside the title (Messages' Ask about past messages). */
  readonly beside: ReactNode;
  readonly note: ReactNode;
  readonly actions: ReactNode;
}

const ScreenHeadContext = keptContext<{ readonly head: ScreenHead; readonly claim: () => () => void } | null>(
  'ScreenHead',
  null,
);

/**
 * The screen's heading, for a list beside its detail to draw at the list's top (the owner, 2026-11-14: the workspace's
 * header was "pushed into the selected account header"); `claim` takes it from the page while the list draws it.
 */
export function useScreenHead(): { readonly head: ScreenHead; readonly claim: () => () => void } | null {
  return useContext(ScreenHeadContext);
}

/**
 * A part of the page that has taken the screen's heading for itself (a rail that carries the title at its top): inside
 * it, nothing else takes the heading again, so a list beside its detail in a part draws no second title.
 */
export function HeadTaken({ taken, children }: { taken: boolean; children: ReactNode }) {
  // Always the one provider, its value switched, so what is inside is never drawn again from scratch as it changes.
  const head = useContext(ScreenHeadContext);
  return <ScreenHeadContext.Provider value={taken ? null : head}>{children}</ScreenHeadContext.Provider>;
}

const AsPartContext = keptContext('AsPart', false);

/**
 * A screen drawn as a part of another (screens rework design 2026-11-16, §4: Your agents, Updates and Doctor are
 * Settings' parts now): inside it, its `ScreenFrame` is the part's heading and body rather than a page of its own, and a
 * rail of its own parts (`ScreenParts`) is tabs at its top, never a second rail beside the screen's.
 */
export function AsPart({ children }: { children: ReactNode }) {
  return <AsPartContext.Provider value>{children}</AsPartContext.Provider>;
}

/** Whether this is drawn as a part of another screen (`AsPart`). */
export function useAsPart(): boolean {
  return useContext(AsPartContext);
}

/**
 * A screen's frame: its title as the page's one heading, the page's help beside it (0.37 design §1), the event
 * service's banner for a screen that needs it (0.37 test round 3, spec §5.3), and its body, at the screen's width.
 */
export function ScreenFrame({
  title,
  mark,
  help,
  helpOpen,
  actions,
  beside,
  note,
  width = 'full',
  service,
  filtered = false,
  workspaces = false,
  children,
}: {
  title: string;
  /** Drawn before the title, in its heading's row: a workspace's tile. Hidden from a screen reader, as its title says it. */
  mark?: ReactNode;
  /** What the info button beside the title opens: what the page is for and how to use it. */
  help?: PageHelpContent | undefined;
  /** The help's sheet, opened by the screen as well as by its button: People's Why so few? opens it. */
  helpOpen?: { readonly open: boolean; readonly onOpenChange: (open: boolean) => void } | undefined;
  /** The screen's own actions, at the far end of the title's row: its primary one last. */
  actions?: ReactNode;
  /**
   * Icon buttons right after the help, beside the title (the owner, 2026-11-14: "Ask about past messages should be like
   * an icon next to the messages"), each named for a screen reader and on hover.
   */
  beside?: ReactNode;
  /** A quiet line beside the title, after its help: how the page stands, as Doctor's summary says it. */
  note?: ReactNode;
  width?: ScreenWidth;
  /**
   * For a screen that needs the event service, what follows for it while the service isn't running, said after "so"
   * (`BANNER_COPY.consequences`): the banner above the body says it. A screen that doesn't need it gives none.
   */
  service?: string | undefined;
  /** The screen filters by the workspace chosen: it says it is loading until the view can say what is in it. */
  filtered?: boolean;
  /** The screen names the workspaces themselves: it says it is loading until they are read, in All too. */
  workspaces?: boolean;
  children?: ReactNode;
}) {
  const shownTitle =
    mark === undefined ? (
      title
    ) : (
      <span className="flex items-center gap-(--cue-space-2)">
        {mark}
        {title}
      </span>
    );
  // The help's sheet stays open while its button moves between the page's header and a list's top (a list that turns
  // out empty gives the heading back to the page): the frame keeps whether it is open, not the button.
  const [ownHelpOpen, setOwnHelpOpen] = useState(false);
  const helpButton =
    help === undefined ? null : (
      <PageHelp
        title={title}
        help={help}
        open={helpOpen?.open ?? ownHelpOpen}
        onOpenChange={(next) => {
          setOwnHelpOpen(next);
          helpOpen?.onOpenChange(next);
        }}
      />
    );
  const besideTitle =
    beside == null ? null : (
      <div data-slot="screen-beside" className="flex items-center gap-(--cue-space-1)">
        {beside}
      </div>
    );
  const noteLine =
    note == null ? null : (
      <div data-slot="screen-note" className="min-w-0 text-(length:--cue-text-ui) text-fg-muted">
        {note}
      </div>
    );
  const actionsRow =
    actions == null ? null : (
      <div data-slot="screen-actions" className="ml-auto flex flex-wrap items-center gap-(--cue-space-2)">
        {actions}
      </div>
    );
  // A list beside its detail draws the heading at its top while it shows (`ListDetail`): the page then has none.
  const [claimed, setClaimed] = useState(0);
  const claim = useCallback(() => {
    setClaimed((count) => count + 1);
    return () => setClaimed((count) => count - 1);
  }, []);
  const head = useMemo(
    () => ({
      head: { title: shownTitle, help: helpButton, beside: besideTitle, note: noteLine, actions: actionsRow },
      claim,
    }),
    [shownTitle, helpButton, besideTitle, noteLine, actionsRow, claim],
  );
  const inPage = claimed === 0;
  const hasExtras = help !== undefined || actions != null || note != null || beside != null;
  const asPart = useAsPart();
  const partId = useId();
  if (asPart) {
    // A part of another screen: its title is the part's heading, under the screen's own, and its body the part's.
    return (
      <section
        aria-labelledby={partId}
        data-slot="screen-part"
        data-width={width}
        className={`${BODY[width]} gap-(--cue-space-4)`}
      >
        <PartHeading
          id={partId}
          title={shownTitle}
          help={
            helpButton === null && besideTitle === null && noteLine === null ? undefined : (
              <>
                {helpButton}
                {besideTitle}
                {noteLine}
              </>
            )
          }
          actions={actions}
        />
        {service === undefined ? null : <ServiceBanner consequence={service} />}
        <FilteredBody filtered={filtered} workspaces={workspaces}>
          {children}
        </FilteredBody>
      </section>
    );
  }
  return (
    <PageShell
      {...(inPage ? { title: shownTitle } : {})}
      width="full"
      data-width={width}
      data-head={inPage ? undefined : 'list'}
      actions={
        inPage && hasExtras ? (
          <>
            {helpButton}
            {besideTitle}
            {noteLine}
            {actionsRow}
          </>
        ) : undefined
      }
      className={inPage && hasExtras ? `${HELP_BESIDE_TITLE} ${COMPACT} ${NOT_CENTRED}` : `${COMPACT} ${NOT_CENTRED}`}
    >
      <div data-slot="page-body" className={`${BODY[width]} gap-(--cue-space-4)`}>
        {service === undefined ? null : <ServiceBanner consequence={service} />}
        <ScreenHeadContext.Provider value={head}>
          <FilteredBody filtered={filtered} workspaces={workspaces}>
            {children}
          </FilteredBody>
        </ScreenHeadContext.Provider>
      </div>
    </PageShell>
  );
}
