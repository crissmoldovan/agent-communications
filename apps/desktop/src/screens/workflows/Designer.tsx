/**
 * The workflow designer (workflows design §11.3, the approved prototype's WorkflowDesigner; the 0.37 layout §3): React
 * Flow through cue-ui's Flow parts, over the one document the editor holds. In the editor it is three panes: the
 * palette down the left, the canvas filling the rest, and the side pane down the right, each scrolling on its own. A
 * step dragged from the palette is dropped where the pointer is (`screenToFlowPosition`), with a fresh id, its kind's
 * defaults and no arrows; pressed, it is added beside the last column. A wire is drawn from an outcome's handle to a
 * step's input, and only where `connectionAllowed` — the event service's own check — lets it: no cycle, no second arrow
 * from one outcome, no two branches of a split meeting. Deleting a step turns each arrow into it into `end`.
 *
 * The two side panes are resized by their seams (cue-ui's `PaneSeam`, which needs no other package), each kept above
 * its minimum, and the palette folds to icons — by itself while the side pane holds the test cases or the suggestions
 * (board `workflow-tools.html`). A narrower window folds the palette first; narrower still, the side pane is a sheet
 * from the right, which opens when a step is selected.
 *
 * Every change is a pure function of the document (`workflows/canvas.ts`), handed up through `onChange`. Where the
 * boxes sit is the app's own, kept in its settings by workflow id (`positions.ts`): a drag never changes the
 * document, so moving a box makes no new version.
 *
 * While Describe it is open (0.37 round 4, design 2026-10-30 §1.1) the conversation is the left pane in the palette's
 * place (`leading`), from 320 pixels, about a third of the editor, with its own seam; the canvas is in the middle, and
 * the side pane — the inspector — is there only while a step is selected (`sideWhen: 'selected'`), or while it holds
 * the test cases or a simpler version. The round-3 Now | Draft split stays reachable as the canvas's `center`. Each
 * pane's width is remembered in this window's storage (`pane-widths.ts`).
 *
 * Every canvas reads the way the person chose for the whole app (`workflows/direction.ts`, the owner's word of
 * 2026-11-04): top to bottom, the default, or left to right. The switch is in the editor's toolbar; changing it lays the
 * flow out again at once, with the places the person kept for that direction, and opens it again.
 *
 * The view a canvas opens on is one its boxes can be read at (the owner's second look at 0.37: a flow fitted to a
 * narrow canvas was drawn so small that no box could be read). A flow that fits at full size or a little less is shown
 * whole and centred; a larger one opens at the least readable size from its start — the trigger, at the top, or at the
 * left when it reads across — and the rest is a scroll away, as the canvas pans on a scroll. The view follows the flow
 * — fitted again when the canvas changes size, or the flow does — until the person takes the canvas over: pans it,
 * zooms it, drags a box or drops one where the pointer is. The fit button still shows the whole flow, however small. A canvas that is an overview (the
 * graph in Approve…) shows the whole flow, never larger than full size. A step selected from outside the canvas — the
 * problems list, a reply in Describe it — that is out of view is brought into it, at the zoom the canvas has.
 *
 * A workflow with no steps yet says so on its canvas, in place of the checks' own lines (`noSteps`).
 *
 * React Flow and its stylesheets load only with this chunk: the Events screen opens the designer lazily.
 */
import '@xyflow/react/dist/style.css';
import '@cueplusplus/ui/flow.css';
import { Button, PaneSeam, Sheet } from '@cueplusplus/ui';
import { FlowBackground, FlowControls, useFlowTheme } from '@cueplusplus/ui/flow';
import {
  applyEdgeChanges,
  applyNodeChanges,
  type Connection,
  type EdgeChange,
  Panel as FlowPanel,
  type NodeChange,
  ReactFlow,
  ReactFlowProvider,
  type Rect,
  useReactFlow,
  type Viewport,
} from '@xyflow/react';
import { PanelRight } from 'lucide-react';
import {
  type DragEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useBridge } from '../../bridge-context.tsx';
import { isObject, type JsonObject } from '../../rule-editor/model.ts';
import {
  applyConnect,
  applyDelete,
  applyDisconnect,
  type CanvasEdge,
  type CanvasNode,
  connectable,
  type Lit,
  moveNode,
  type Positions,
  toGraph,
} from '../../workflows/canvas.ts';
import { type DesignerProblem, designerChecks, problemsByStep } from '../../workflows/checks.ts';
import type { StepMark } from '../../workflows/compare.ts';
import { EDITOR_LAYOUT_COPY } from '../../workflows/copy.ts';
import { useGraphDirection } from '../../workflows/direction.ts';
import { fitView, focusView, openingAlong } from '../../workflows/fit.ts';
import type { LayoutDirection } from '../../workflows/layout.ts';
import { type DropContext, dropItem, PALETTE_MIME } from '../../workflows/palette.ts';
import { type Pane, readPaneWidth, remPx, writePaneWidth } from '../../workflows/pane-widths.ts';
import { readPositions, writePositions } from '../../workflows/positions.ts';
import { useLinearReads } from './linear-reads.tsx';
import { Palette } from './Palette.tsx';
import { BoxContext, GateNode, StepNode } from './StepNode.tsx';
import { type SettingsContext, SettingsPanel } from './StepSettings.tsx';

/** The box types the canvas draws: stable, as React Flow asks. */
const NODE_TYPES = { step: StepNode, gate: GateNode } as const;

/** The places kept for one way the canvas reads. */
interface Kept {
  readonly direction: LayoutDirection;
  readonly positions: Positions;
}

const NO_POSITIONS: Positions = {};

export const DESIGNER_COPY = {
  canvas: 'The workflow, drawn',
  leading: 'The conversation',
  resizeLeading: 'Resize the conversation',
  dimmed: 'The canvas shows the last text that read.',
  positionsNotKept: 'Where the boxes are could not be kept on this Mac. The workflow itself is unchanged.',
} as const;

/** What the designer knows beside the document, for its palette and each step's settings. */
export interface DesignerContext extends DropContext, SettingsContext {}

/** What the side pane holds for what is selected: its properties, or the panel the editor has open there instead. */
export type SidePane = (
  selected: string | null,
  problems: readonly DesignerProblem[],
  select: (id: string | null) => void,
) => ReactNode;

export interface DesignerProps {
  document: JsonObject;
  onChange: (next: JsonObject) => void;
  context: DesignerContext;
  /**
   * The editor's three panes — palette, canvas and side pane — rather than the canvas alone (Approve…, the text's
   * canvas). The side pane holds `side`, or the properties of what is selected.
   */
  workspace?: boolean;
  side?: SidePane;
  /** Whether the side pane shows something without a selection (Test, Describe it): a narrow window opens its sheet. */
  sideHolds?: boolean;
  /** The most the side pane is, in rems, whatever its seam was set to: Describe it's in a narrow window. */
  sideMost?: number;
  /** A narrow window's sheet was closed: what it held is put away. */
  onSideClosed?: () => void;
  /** The box selected, when the editor holds it; the designer holds its own otherwise. */
  selected?: string | null;
  onSelect?: (id: string | null) => void;
  /** The canvas grows to the height it is given, rather than its own. */
  fill?: boolean;
  /** Drawn, not edited: no drag, no wire, no selection. The text view's canvas is also dimmed while it has a mistake. */
  readOnly?: boolean;
  dimmed?: boolean;
  /** Laid out afresh, every kept place ignored: Approve… draws the graph so (W20, Q13). */
  fresh?: boolean;
  /** A test case's run (or a case played out): the path it took, drawn live. */
  lit?: Lit | null;
  /** The split canvas's marks on each step (0.37 round 3 §1.1), by step id. */
  marks?: ReadonlyMap<string, StepMark> | null;
  /** In the editor's three panes, what is drawn in the canvas's place, with no palette: the split canvas. */
  center?: ReactNode;
  /**
   * In the editor's panes, what is drawn in the palette's place, in a pane of its own with its seam: the conversation
   * (round 4 §1.1). The palette is then reached from the toolbar.
   */
  leading?: ReactNode;
  /** What the leading pane is called, for a screen reader and its seam. */
  leadingLabel?: string;
  /** Whether the side pane is always there, or only while a step is selected or it holds a panel (round 4 §1.1). */
  sideWhen?: 'always' | 'selected';
  /** A box pressed on a canvas that is only drawn: the split canvas's pick, where nothing is selected. */
  onPick?: (id: string) => void;
  /** What the canvas is called, for a screen reader: two canvases side by side are told apart. */
  label?: string;
  /** In the editor's three panes, what is said above the canvas: a test case's strip (0.37 round 3 §2.5). */
  strip?: ReactNode;
  /** The canvas opens on the whole flow, never larger than full size, rather than at a size its boxes can be read at. */
  overview?: boolean;
  /**
   * Fitted to its pane (round 4, beside Describe it's conversation): the whole flow whenever it or the pane changes, and
   * a step selected brought into view (`workflows/fit.ts`).
   */
  fit?: boolean;
}

/** The canvas, and in the editor the palette and the side pane beside it. */
export function Designer(props: DesignerProps) {
  return (
    <ReactFlowProvider>
      <DesignerCanvas {...props} />
    </ReactFlowProvider>
  );
}

/** The panes' widths, in rems: what each starts at, and the least and most a seam leaves it. */
const PALETTE_REM = { start: 13, min: 10, max: 22 } as const;
const SIDE_REM = { start: 22, min: 18, max: 40 } as const;
/** The conversation's pane: at least 320 pixels, about a third of the editor, and never so wide the canvas can't fit. */
const LEADING = { min: 320, share: 0.34, canvasMin: 320 } as const;
/** The inspector's start beside the conversation, in rems: about 300 pixels (the prototype's board 3). */
const INSPECTOR_REM = 19;
/** Below this width of the editor, in rems, the palette is folded to icons; below the next, the side pane is a sheet. */
const FOLD_BELOW_REM = 62;
const SHEET_BELOW_REM = 46;

/**
 * The view a canvas opens on: the space kept round the flow, in pixels, and the least and most it is zoomed. At
 * three-quarters, a box's body text is still about ten pixels high. An overview's least is the canvas's own.
 */
const OPENING = { margin: 24, readable: 0.75, overview: 0.2, most: 1 } as const;
/** The fit button's: the whole flow, never larger than full size. */
const WHOLE = { padding: 0.1, maxZoom: 1 } as const;

/** The box round every box of the flow, in its own units; null with no box. */
/** A box's rectangle, in the flow's own units. */
function boxOf(node: CanvasNode): Rect {
  return { x: node.position.x, y: node.position.y, width: node.width ?? 0, height: node.height ?? 0 };
}

/** Where the flow starts: the first box, the trigger's or, with no gate, the first step's; null with none. */
function startOf(nodes: readonly CanvasNode[]): Rect | null {
  const first = nodes[0];
  return first === undefined ? null : boxOf(first);
}

function boundsOf(nodes: readonly CanvasNode[]): Rect | null {
  if (nodes.length === 0) return null;
  const left = Math.min(...nodes.map((node) => node.position.x));
  const top = Math.min(...nodes.map((node) => node.position.y));
  const right = Math.max(...nodes.map((node) => node.position.x + (node.width ?? 0)));
  const bottom = Math.max(...nodes.map((node) => node.position.y + (node.height ?? 0)));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * The view of `bounds` (the flow's boxes, in its own units) in a canvas `width` by `height` pixels: as large as fits, up
 * to full size, but never under `least`. Along each way it fits, the flow is centred. Read down (`direction`, the
 * default), one that does not fit starts at its top, where the trigger is, and — one too wide as well — with `start`
 * (the trigger's box) in the middle across. Read across, the mirror: it starts at its left, and — one too tall as well
 * — with the trigger in the middle down.
 */
export function openingView(
  bounds: Rect,
  width: number,
  height: number,
  least: number = OPENING.readable,
  start: Rect | null = null,
  direction: LayoutDirection = 'down',
): Viewport {
  const room = { width: Math.max(1, width - 2 * OPENING.margin), height: Math.max(1, height - 2 * OPENING.margin) };
  const fits = Math.min(room.width / Math.max(1, bounds.width), room.height / Math.max(1, bounds.height));
  const zoom = Math.min(OPENING.most, Math.max(least, fits));
  const across = openingAlong(
    { from: bounds.x, size: bounds.width },
    width,
    zoom,
    OPENING.margin,
    direction === 'down' && start !== null ? { from: start.x, size: start.width } : null,
  );
  const down = openingAlong(
    { from: bounds.y, size: bounds.height },
    height,
    zoom,
    OPENING.margin,
    direction === 'right' && start !== null ? { from: start.y, size: start.height } : null,
  );
  return { x: across, y: down, zoom };
}

/** The width of `ref`'s element as the window lays it out, in rems; null until it is measured (and in jsdom). */
function useWidthRem(ref: RefObject<HTMLElement | null>): number | null {
  const [width, setWidth] = useState<number | null>(null);
  useEffect(() => {
    const element = ref.current;
    if (element === null || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      const measured = entries[0]?.contentRect.width;
      if (typeof measured === 'number' && measured > 0) setWidth(measured / remPx());
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

function DesignerCanvas({
  document,
  onChange,
  context,
  workspace = false,
  side,
  sideHolds = false,
  sideMost,
  onSideClosed,
  selected: heldSelected,
  onSelect,
  fill = false,
  readOnly = false,
  dimmed = false,
  fresh = false,
  lit = null,
  marks = null,
  center,
  leading,
  leadingLabel = DESIGNER_COPY.leading,
  sideWhen = 'always',
  onPick,
  label = DESIGNER_COPY.canvas,
  strip,
  overview = false,
  fit = false,
}: DesignerProps) {
  const bridge = useBridge();
  const flow = useReactFlow();
  const { nodeStyles: _nodeStyles, ...flowTheme } = useFlowTheme();
  const [direction] = useGraphDirection();
  const ruleId = typeof document.ruleId === 'string' ? document.ruleId : null;
  // The places the person kept, for the way the canvas reads: each direction keeps its own (`positions.ts`), and none
  // is drawn until those for this one are read.
  const [held, setHeld] = useState<Kept>({ direction, positions: NO_POSITIONS });
  const positions = held.direction === direction ? held.positions : NO_POSITIONS;
  const [positionsProblem, setPositionsProblem] = useState(false);
  const [ownSelected, setOwnSelected] = useState<string | null>(null);
  const selected = heldSelected === undefined ? ownSelected : heldSelected;
  const setSelected = useCallback(
    (id: string | null) => {
      if (onSelect === undefined) setOwnSelected(id);
      else onSelect(id);
    },
    [onSelect],
  );
  const kept = useRef<Kept>({ direction, positions: NO_POSITIONS });
  /** The places kept for the way the canvas reads now: none while they are being read. */
  const keptNow = useCallback(
    (): Positions => (kept.current.direction === direction ? kept.current.positions : NO_POSITIONS),
    [direction],
  );
  // The canvas's ground, which the opening view is fitted to, and whether the person has taken the view over.
  const ground = useRef<HTMLDivElement>(null);
  const moved = useRef(false);
  const takeOver = useCallback(() => {
    moved.current = true;
  }, []);
  // The way it reads changed: the flow is laid out again, so the view is the opening's again, whatever was done to it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: run when the direction changes, though only the ref is written.
  useEffect(() => {
    moved.current = false;
  }, [direction]);

  useEffect(() => {
    if (ruleId === null || fresh) return;
    let live = true;
    void readPositions(bridge, ruleId, direction).then((read) => {
      if (!live) return;
      kept.current = { direction, positions: read };
      setHeld({ direction, positions: read });
    });
    return () => {
      live = false;
    };
  }, [bridge, direction, fresh, ruleId]);

  const keep = useCallback(
    (next: Positions) => {
      kept.current = { direction, positions: next };
      setHeld({ direction, positions: next });
      if (ruleId === null) return;
      writePositions(bridge, ruleId, direction, next).then(
        () => setPositionsProblem(false),
        () => setPositionsProblem(true),
      );
    },
    [bridge, direction, ruleId],
  );

  const streamOff = context.streamOff === true;
  // A Linear step's value its team no longer has, once the editor read that team (design 2026-11-22-describe-linear §12).
  const linear = useLinearReads()?.reads ?? null;
  const problems = useMemo(() => designerChecks(document, { streamOff, linear }), [document, streamOff, linear]);
  // Fitted to its pane (round 4, beside the conversation): the pane's size, watched, decides the view the flow is shown
  // at (`workflows/fit.ts`).
  const [pane, setPane] = useState<{ width: number; height: number } | null>(null);
  useEffect(() => {
    const element = ground.current;
    if (!fit || element === null) return;
    const measure = () => {
      const { clientWidth: width, clientHeight: height } = element;
      if (width > 0 && height > 0)
        setPane((before) => (before?.width === width && before.height === height ? before : { width, height }));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [fit]);
  // Top to bottom (the owner's word, 2026-11-03), or left to right, as the person chose for every canvas (2026-11-04).
  const graph = useMemo(
    () => toGraph(document, positions, { problems: problemsByStep(problems), selected, lit, marks, direction }),
    [document, positions, problems, selected, lit, marks, direction],
  );

  // React Flow measures each box and moves it while it is dragged: its own copy of the boxes and wires carries that,
  // and is drawn again from the document whenever the document or the kept places change.
  const [nodes, setNodes] = useState<CanvasNode[]>(graph.nodes);
  const [edges, setEdges] = useState<CanvasEdge[]>(graph.edges);
  useEffect(() => {
    setNodes((before) => {
      const measured = new Map(before.map((node) => [node.id, node.measured]));
      return graph.nodes.map((node) => {
        const was = measured.get(node.id);
        return was === undefined ? node : ({ ...node, measured: was } as CanvasNode);
      });
    });
    setEdges(graph.edges);
  }, [graph]);

  const onNodesChange = useCallback(
    (changes: NodeChange<CanvasNode>[]) => {
      setNodes((current) => applyNodeChanges(changes, current));
      for (const change of changes) if (change.type === 'select' && change.selected) setSelected(change.id);
      const dropped = changes.filter(
        (change): change is Extract<NodeChange<CanvasNode>, { type: 'position' }> =>
          change.type === 'position' && change.dragging === false && change.position !== undefined,
      );
      if (dropped.length > 0)
        keep(dropped.reduce((next, change) => moveNode(next, change.id, change.position ?? { x: 0, y: 0 }), keptNow()));
    },
    [keep, keptNow, setSelected],
  );

  const onEdgesChange = useCallback((changes: EdgeChange<CanvasEdge>[]) => {
    setEdges((current) => applyEdgeChanges(changes, current));
  }, []);

  const isValidConnection = useCallback(
    (connection: CanvasEdge | Connection) =>
      connectable(document, connection.source, connection.sourceHandle ?? '', connection.target),
    [document],
  );

  const onConnect = useCallback(
    (connection: Connection) => {
      const next = applyConnect(document, connection.source, connection.sourceHandle ?? '', connection.target);
      if (next !== null) onChange(next);
    },
    [document, onChange],
  );

  // React Flow removes nothing itself: a step is deleted from the document, and a wire is taken off its outcome.
  const onBeforeDelete = useCallback(
    async ({ nodes: gone, edges: cut }: { nodes: CanvasNode[]; edges: CanvasEdge[] }) => {
      const steps = gone.filter((node) => node.type === 'step').map((node) => node.id);
      let next = steps.reduce(applyDelete, document);
      for (const edge of cut)
        if (!steps.includes(edge.source) && !steps.includes(edge.target) && !edge.source.startsWith('gate:'))
          next = applyDisconnect(next, edge.source, edge.sourceHandle ?? '', edge.target);
      if (next !== document) onChange(next);
      if (selected !== null && steps.includes(selected)) setSelected(null);
      return false;
    },
    [document, onChange, selected, setSelected],
  );

  const add = useCallback(
    (id: string, at?: { x: number; y: number }) => {
      const dropped = dropItem(document, id, context);
      if (dropped === null) return;
      onChange(dropped.document);
      if (at !== undefined) keep(moveNode(keptNow(), dropped.stepId, at));
      setSelected(dropped.stepId);
    },
    [context, document, keep, keptNow, onChange, setSelected],
  );

  const onDragOver = useCallback((event: DragEvent) => {
    if (!event.dataTransfer.types.includes(PALETTE_MIME)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  }, []);

  const onDrop = useCallback(
    (event: DragEvent) => {
      const id = event.dataTransfer.getData(PALETTE_MIME);
      if (id === '') return;
      event.preventDefault();
      // A step put where the pointer is: the view stays where the person is working, rather than following the flow.
      takeOver();
      add(id, flow.screenToFlowPosition({ x: event.clientX, y: event.clientY }));
    },
    [add, flow, takeOver],
  );

  // The editor's frame: how wide it is decides whether the palette folds and whether the side pane is a sheet.
  const frame = useRef<HTMLDivElement>(null);
  const width = useWidthRem(frame);
  const narrow = width !== null && width < SHEET_BELOW_REM;
  const [folded, setFolded] = useState<boolean | null>(null);
  // A pane opened beside the canvas — the test cases, the suggestions — folds the palette to icons (board
  // `workflow-tools.html`); the person's own fold or unfold holds until that pane closes or another opens.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a pane opening or closing is what clears the choice.
  useEffect(() => setFolded(null), [sideHolds]);
  const isFolded = folded ?? (sideHolds || (width !== null && width < FOLD_BELOW_REM));
  const rem = remPx();
  // Each pane opens at the width it was left at, where this window kept one, and keeps the width it is left at.
  const widthOf = (pane: Pane, start: number) => readPaneWidth(pane) ?? start;
  const [paletteWidth, setPaletteWidthNow] = useState(() => widthOf('palette', PALETTE_REM.start * rem));
  const [sideWidth, setSideWidthNow] = useState(() =>
    leading === undefined ? SIDE_REM.start * rem : widthOf('inspector', INSPECTOR_REM * rem),
  );
  const [leadingWidth, setLeadingWidthNow] = useState<number | null>(() => readPaneWidth('conversation'));
  const setPaletteWidth = (width: number) => {
    setPaletteWidthNow(width);
    writePaneWidth('palette', width);
  };
  const setSideWidth = (width: number) => {
    setSideWidthNow(width);
    // The side pane beside the palette is the designer's own, whose width is not kept; beside the conversation it is
    // the inspector's.
    if (leading !== undefined) writePaneWidth('inspector', width);
  };
  const setLeadingWidth = (width: number) => {
    setLeadingWidthNow(width);
    writePaneWidth('conversation', width);
  };
  // The side pane's widest, and its width now: never past a cap the editor puts on it.
  const sideMax = Math.max(SIDE_REM.min, Math.min(SIDE_REM.max, sideMost ?? SIDE_REM.max)) * rem;
  const sideMin = (leading === undefined ? SIDE_REM.min : Math.min(SIDE_REM.min, INSPECTOR_REM - 3)) * rem;
  const sideShown = Math.max(sideMin, Math.min(sideWidth, sideMax));
  // Whether the side pane is there: always beside the palette; beside the conversation only with a selection or a
  // panel of its own (round 4 §1.1).
  const sideOpen = sideWhen === 'always' || selected !== null || sideHolds;
  // The conversation's pane: about a third of the editor until the person sets it, never under 320 pixels, and never so
  // wide the canvas (and the inspector, when it is there) can't fit beside it.
  const framePx = width === null ? null : width * rem;
  const leadingMax =
    framePx === null ? 1200 : Math.max(LEADING.min, framePx - LEADING.canvasMin - (sideOpen ? sideShown : 0));
  const leadingShown = Math.max(
    LEADING.min,
    Math.min(leadingWidth ?? (framePx === null ? 24 * rem : framePx * LEADING.share), leadingMax),
  );
  const [sheetOpen, setSheetOpen] = useState(false);
  // In a narrow window the sheet opens on a selection, and with what the editor opened there.
  useEffect(() => {
    if (narrow && (selected !== null || sideHolds)) setSheetOpen(true);
  }, [narrow, selected, sideHolds]);

  // The view the canvas opens on, fitted again as the canvas or the flow changes until the person takes it over.
  // Kept by its numbers, so a change that moves no box (a selection, a mark) fits nothing again.
  const measured = boundsOf(graph.nodes);
  const boundsKey = measured === null ? '' : [measured.x, measured.y, measured.width, measured.height].join(' ');
  const bounds = useMemo((): Rect | null => {
    const [x = 0, y = 0, width = 0, height = 0] = boundsKey.split(' ').map(Number);
    return boundsKey === '' ? null : { x, y, width, height };
  }, [boundsKey]);
  // The latest boxes, read rather than watched.
  const latest = useRef(graph.nodes);
  latest.current = graph.nodes;
  // The step selected, read rather than watched: the opening view brings it into view.
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const showOpening = useCallback(() => {
    const element = ground.current;
    // Fitted to its pane, the view is the fit's (below).
    if (fit || moved.current || element === null || bounds === null) return;
    const { clientWidth: width, clientHeight: height } = element;
    if (width === 0 || height === 0) return;
    const opening = openingView(
      bounds,
      width,
      height,
      overview ? OPENING.overview : OPENING.readable,
      startOf(latest.current),
      direction,
    );
    // A step selected before the canvas could be seen — the change the review opens on (board `workflow-review.html`)
    // — is brought into the view the canvas opens on, as one selected later is.
    const focus =
      selectedRef.current === null ? undefined : latest.current.find((each) => each.id === selectedRef.current);
    void flow.setViewport(focus === undefined ? opening : focusView(boxOf(focus), opening, width, height));
  }, [bounds, direction, fit, flow, overview]);
  useEffect(() => {
    showOpening();
    const element = ground.current;
    if (element === null || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => showOpening());
    observer.observe(element);
    return () => observer.disconnect();
  }, [showOpening]);
  // A step selected that is out of view is brought into it, centred, never past full size.
  useEffect(() => {
    const element = ground.current;
    const node = selected === null ? undefined : latest.current.find((each) => each.id === selected);
    // An unmeasured canvas (before its first layout) has no view to bring anything into.
    if (element === null || node === undefined || element.clientWidth === 0) return;
    const view = flow.getViewport();
    const next = focusView(boxOf(node), view, element.clientWidth, element.clientHeight);
    if (next !== view) void flow.setViewport(next);
  }, [flow, selected]);
  // Fitted to its pane: the whole flow when a draft lands or changes and when the pane changes size — or, below the
  // readable floor, the step selected, centred.
  useEffect(() => {
    if (!fit || pane === null || bounds === null) return;
    const focus = latest.current.find((each) => each.id === selectedRef.current);
    void flow.setViewport(
      fitView(
        bounds,
        pane.width,
        pane.height,
        focus === undefined ? null : boxOf(focus),
        startOf(latest.current),
        direction,
      ),
    );
  }, [bounds, direction, fit, flow, pane]);
  // No steps yet in a workflow being drawn: the canvas says how to add one (the checks' own lines wait for one).
  const flowSteps = isObject(document.flow) && isObject(document.flow.steps) ? document.flow.steps : null;
  const empty = workspace && !readOnly && flowSteps !== null && Object.keys(flowSteps).length === 0;

  const canvas = (
    <div
      ref={ground}
      data-slot="workflow-canvas"
      data-direction={direction}
      data-tabs-swipe="ignore"
      className={`${fill ? 'min-h-0 flex-1' : 'h-144'} overflow-hidden rounded-surface border border-border bg-bg ${dimmed ? 'opacity-50' : ''}`}
    >
      <BoxContext.Provider value={{ document, names: context.names }}>
        <ReactFlow<CanvasNode, CanvasEdge>
          // Drawn afresh when the way it reads changes: every box's handles move to other edges, and React Flow
          // measures where they are only as a box is first drawn or changes size.
          key={direction}
          {...flowTheme}
          aria-label={label}
          nodes={nodes}
          edges={edges}
          nodeTypes={NODE_TYPES}
          {...(readOnly
            ? { onBeforeDelete: async () => false }
            : { onNodesChange, onEdgesChange, onConnect, onBeforeDelete, onDragOver, onDrop })}
          isValidConnection={isValidConnection}
          onPaneClick={() => setSelected(null)}
          {...(onPick === undefined ? {} : { onNodeClick: (_: unknown, node: CanvasNode) => onPick(node.id) })}
          nodesDraggable={!readOnly}
          nodesConnectable={!readOnly}
          elementsSelectable={!readOnly}
          deleteKeyCode={readOnly ? null : ['Backspace', 'Delete']}
          proOptions={{ hideAttribution: true }}
          onInit={showOpening}
          onMoveStart={(event) => {
            // A pan or a zoom of the person's own carries its event; the view this canvas sets itself carries none.
            if (event !== null) takeOver();
          }}
          onNodeDragStart={takeOver}
          panOnScroll
          minZoom={OPENING.overview}
        >
          <FlowBackground />
          <FlowControls
            showInteractive={!readOnly}
            fitViewOptions={WHOLE}
            onFitView={takeOver}
            onZoomIn={takeOver}
            onZoomOut={takeOver}
          />
          {empty ? (
            <FlowPanel position="top-center">
              <p
                data-slot="no-steps"
                className="w-max max-w-80 rounded-surface border border-border bg-surface-1 px-(--cue-space-3) py-(--cue-space-2) text-fg-muted"
              >
                {EDITOR_LAYOUT_COPY.noSteps}
              </p>
            </FlowPanel>
          ) : null}
          {workspace && narrow && !sheetOpen ? (
            <FlowPanel position="top-right">
              <Button size="sm" variant="secondary" icon={PanelRight} onClick={() => setSheetOpen(true)}>
                {EDITOR_LAYOUT_COPY.openProperties}
              </Button>
            </FlowPanel>
          ) : null}
        </ReactFlow>
      </BoxContext.Provider>
    </div>
  );

  if (!workspace)
    return (
      <section aria-label={label} className={`flex flex-col gap-(--cue-space-2) ${fill ? 'min-h-0 flex-1' : ''}`}>
        {canvas}
        {dimmed ? <p className="text-(length:--cue-text-label) text-fg-muted">{DESIGNER_COPY.dimmed}</p> : null}
      </section>
    );

  const sideContent =
    side === undefined ? (
      <SettingsPanel
        document={document}
        selected={selected}
        problems={problems}
        onChange={onChange}
        onSelect={setSelected}
        context={context}
      />
    ) : (
      side(selected, problems, setSelected)
    );

  return (
    <div ref={frame} data-slot="workflow-panes" className="flex min-h-0 min-w-0 flex-1">
      {leading === undefined ? null : (
        <>
          <section
            aria-label={leadingLabel}
            data-slot="workflow-leading"
            style={{ width: leadingShown }}
            className="flex min-h-0 shrink-0 flex-col bg-surface-1"
          >
            {leading}
          </section>
          <PaneSeam
            label={DESIGNER_COPY.resizeLeading}
            min={LEADING.min}
            max={leadingMax}
            value={leadingShown}
            onValueChange={setLeadingWidth}
          />
        </>
      )}
      {center === undefined ? (
        <>
          {leading !== undefined ? null : (
            <Palette
              streamOff={streamOff}
              onAdd={(id) => add(id)}
              disabled={readOnly}
              folded={isFolded}
              onFold={(next) => setFolded(next)}
              width={isFolded ? null : paletteWidth}
            />
          )}
          {isFolded || leading !== undefined ? null : (
            <PaneSeam
              label={EDITOR_LAYOUT_COPY.resizeSteps}
              min={PALETTE_REM.min * rem}
              max={PALETTE_REM.max * rem}
              value={paletteWidth}
              onValueChange={setPaletteWidth}
            />
          )}
          <section
            aria-label={label}
            className="flex min-h-0 min-w-0 flex-1 flex-col gap-(--cue-space-2) p-(--cue-space-3)"
          >
            {strip}
            {canvas}
            {positionsProblem ? (
              <p className="shrink-0 text-(length:--cue-text-label) text-warn">{DESIGNER_COPY.positionsNotKept}</p>
            ) : null}
          </section>
        </>
      ) : (
        center
      )}
      {narrow ? (
        <Sheet.Root
          open={sheetOpen}
          onOpenChange={(open) => {
            setSheetOpen(open);
            if (!open) {
              setSelected(null);
              onSideClosed?.();
            }
          }}
        >
          <Sheet.Content side="right" keepMounted>
            <Sheet.Title>{EDITOR_LAYOUT_COPY.properties}</Sheet.Title>
            <div data-slot="workflow-side" className="flex flex-col gap-(--cue-space-3)">
              {sideContent}
            </div>
          </Sheet.Content>
        </Sheet.Root>
      ) : !sideOpen ? null : (
        <>
          <PaneSeam
            label={EDITOR_LAYOUT_COPY.resizeProperties}
            edge="end"
            min={sideMin}
            max={sideMax}
            value={sideShown}
            onValueChange={setSideWidth}
          />
          <aside
            aria-label={EDITOR_LAYOUT_COPY.properties}
            data-slot="workflow-side"
            style={{ width: sideShown }}
            className="flex min-h-0 shrink-0 flex-col gap-(--cue-space-3) overflow-y-auto bg-surface-1 p-(--cue-space-3)"
          >
            {sideContent}
          </aside>
        </>
      )}
    </div>
  );
}
