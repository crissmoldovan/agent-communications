/**
 * A run on its version's canvas (workflows design §11.2; the screens rework, board `workflow-run.html`): React Flow
 * through cue-ui's Flow parts, read only. Each box is cue-ui's `NodeCard`, its frame the run's state — lit where the run
 * went, ringed where it is now or failed, dimmed where it did not go — and each wire a `SignalEdge`, lit along the taken
 * path and live into the step the run is at now. A box says what the step is (its kind's title) and, quieter, its own
 * words: never its id (W1). The step the run is at, or failed at, carries a small badge above its corner. Nothing on it
 * can be moved, wired or deleted: it draws what happened. Pressing a box selects that step for the page beside it.
 *
 * It opens at a readable zoom on the path the run took (L7), never shrunk to the whole graph; the rest is a scroll away.
 * It reads the way every graph in the app does (`direction.ts`); it is laid out and opened again whenever that changes,
 * with the places the person kept for that direction.
 *
 * A step's label is the workflow author's text and its line the app's words; nothing a sender wrote is drawn.
 */
import '@xyflow/react/dist/style.css';
import '@cueplusplus/ui/flow.css';
import {
  FlowBackground,
  FlowControls,
  type FlowNodeState,
  NodeCard,
  NodeHandle,
  useFlowTheme,
} from '@cueplusplus/ui/flow';
import { type Node, type NodeProps, ReactFlow, ReactFlowProvider, useReactFlow, type Viewport } from '@xyflow/react';
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { AccountNames } from '../../account-aliases.ts';
import { aliasOf } from '../../account-aliases.ts';
import { useBridge } from '../../bridge-context.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import { judgeLine, watches, whatsKept, whichMessages } from '../../events-rules.ts';
import type { JsonObject } from '../../rule-editor/model.ts';
import { type GateBox, IN, OUT, type Positions, partsText, type StepBox } from '../../workflows/canvas.ts';
import { useGraphDirection } from '../../workflows/direction.ts';
import type { LayoutDirection } from '../../workflows/layout.ts';
import { readPositions } from '../../workflows/positions.ts';
import { type RunBox, type RunContext, type RunMark, runGraph } from '../../workflows/run-graph.ts';
import type { RunShowResultV1 } from '../../workflows/types.ts';
import { Sentence } from '../events/parts.tsx';
import { openingView } from './Designer.tsx';
import { BoxContext, FILLED, inSide, OutcomeFoot, outSide } from './StepNode.tsx';

export const RUN_GRAPH_COPY = {
  canvas: 'The run, drawn on its version',
  marks: {
    taken: 'Taken',
    now: 'Now',
    failed: 'Failed',
    'not-taken': 'Not taken',
    'not-yet': 'Not yet',
  } satisfies Record<RunMark, string>,
} as const;

/** Each mark as a box's frame says it: lit where the run went, dimmed where it did not. */
const FRAME: Readonly<Record<RunMark, FlowNodeState>> = {
  taken: 'live',
  now: 'live',
  failed: 'live',
  'not-taken': 'disabled',
  'not-yet': 'idle',
};

/** Each box's run mark, the step selected, and the badge the step the run stands at carries. */
const Marks = createContext<{
  marks: ReadonlyMap<string, RunBox>;
  selected: string | null;
  badge: { stepId: string; words: string } | null;
}>({ marks: new Map(), selected: null, badge: null });

function RunStepNode({ id, data }: NodeProps<Node<StepBox, 'step'>>) {
  const { marks, selected, badge } = useContext(Marks);
  const box = marks.get(id) ?? { mark: 'not-yet' as const, line: null };
  const ringed = box.mark === 'now' || box.mark === 'failed';
  return (
    <>
      {badge?.stepId !== id ? null : (
        <span
          data-slot="run-badge"
          className={`pointer-events-none absolute right-(--cue-space-2) bottom-full mb-(--cue-space-1) rounded-full border px-(--cue-space-2) text-(length:--cue-text-label) ${box.mark === 'failed' ? 'border-danger text-danger' : 'border-warn text-warn'} bg-bg`}
        >
          {badge.words}
        </span>
      )}
      <NodeCard
        tone={data.tone}
        state={id === selected ? 'selected' : FRAME[box.mark]}
        data-step={data.stepId}
        data-run={box.mark}
        className={`flex h-full w-full flex-col ${FILLED} font-sans text-(length:--cue-text-body) ${box.mark === 'not-taken' || box.mark === 'not-yet' ? 'opacity-60' : ''} ${ringed ? `ring-2 ${box.mark === 'failed' ? 'ring-danger' : 'ring-warn'}` : ''}`}
        header={<span className="min-w-0 flex-1 truncate font-semibold text-fg">{data.title}</span>}
      >
        <NodeHandle type="target" position={inSide(data.direction)} id={IN} tone="muted" />
        <div className="flex min-h-0 flex-1 flex-col gap-(--cue-space-1) overflow-hidden px-(--cue-space-3) py-(--cue-space-1) text-(length:--cue-text-ui) text-fg-muted">
          {data.label === null ? (
            <span className="line-clamp-2">{partsText(data.sentence)}</span>
          ) : (
            <span className="truncate">
              <UntrustedText text={data.label} />
            </span>
          )}
        </div>
        {data.direction === 'right' ? (
          data.handles.map((handle) => (
            <NodeHandle
              key={handle.id}
              type="source"
              position={outSide(data.direction)}
              id={handle.id}
              tone="muted"
              aria-label={handle.words}
            />
          ))
        ) : (
          <OutcomeFoot handles={data.handles} tone={() => 'muted'} />
        )}
      </NodeCard>
    </>
  );
}

function RunGateNode({ id, data }: NodeProps<Node<GateBox, 'gate'>>) {
  const { document, names } = useContext(BoxContext);
  const { selected } = useContext(Marks);
  const line =
    data.part === 'trigger'
      ? watches(document, (id) => aliasOf(names, id))
      : data.part === 'condition'
        ? whichMessages(document)
        : data.part === 'judge'
          ? judgeLine(document)
          : whatsKept(document);
  return (
    <NodeCard
      tone={data.tone}
      state={id === selected ? 'selected' : 'live'}
      data-gate={data.part}
      className="flex h-full w-full flex-col font-sans text-(length:--cue-text-body)"
      header={<span className="truncate font-semibold text-fg">{data.title}</span>}
    >
      {data.part === 'trigger' ? null : (
        <NodeHandle type="target" position={inSide(data.direction)} id={IN} tone="muted" />
      )}
      <div className="flex min-h-0 flex-1 flex-col px-(--cue-space-3) py-(--cue-space-1) text-(length:--cue-text-ui) text-fg-muted">
        <span className="line-clamp-2">
          <Sentence parts={line.main} names={names} />
        </span>
      </div>
      <NodeHandle type="source" position={outSide(data.direction)} id={OUT} tone="accent" />
    </NodeCard>
  );
}

const NODE_TYPES = { step: RunStepNode, gate: RunGateNode } as const;

const NO_POSITIONS: Positions = {};

/** The run's canvas opens no smaller than this, on the path it took (L7): its boxes stay readable. */
const READABLE = { minZoom: 0.75, maxZoom: 1, padding: 0.08 } as const;

export interface RunGraphProps {
  document: JsonObject;
  run: RunShowResultV1;
  context: RunContext;
  /** The step selected beside the canvas: its box is ringed. */
  selected?: string | null;
  /** A box pressed: that step is selected. */
  onPick?: ((stepId: string) => void) | undefined;
  /** The badge over the step the run stands at: "now · 1 ahead", "failed". */
  badge?: { stepId: string; words: string } | null;
  /** The accounts' names, for what the gate's boxes say. */
  names: AccountNames;
}

export function RunGraph(props: RunGraphProps) {
  return (
    <ReactFlowProvider>
      <RunCanvas {...props} />
    </ReactFlowProvider>
  );
}

/** A box's rectangle, in the flow's own units. */
function boxOf(node: { position: { x: number; y: number }; width?: number | undefined; height?: number | undefined }) {
  return { x: node.position.x, y: node.position.y, width: node.width ?? 0, height: node.height ?? 0 };
}

/**
 * Where the run's canvas opens (L7): the path it took whole, when it fits at a readable zoom; else at that zoom with
 * the step the run stands at near the canvas's far edge — the steps that led to it before it — never past the path's
 * start.
 */
export function runOpening(
  reached: readonly { position: { x: number; y: number }; width?: number | undefined; height?: number | undefined }[],
  at: { position: { x: number; y: number }; width?: number | undefined; height?: number | undefined } | null,
  width: number,
  height: number,
  direction: LayoutDirection,
): Viewport {
  const left = Math.min(...reached.map((node) => node.position.x));
  const top = Math.min(...reached.map((node) => node.position.y));
  const right = Math.max(...reached.map((node) => node.position.x + (node.width ?? 0)));
  const bottom = Math.max(...reached.map((node) => node.position.y + (node.height ?? 0)));
  const bounds = { x: left, y: top, width: right - left, height: bottom - top };
  const margin = 24;
  const fits = Math.min(
    (width - 2 * margin) / Math.max(1, bounds.width),
    (height - 2 * margin) / Math.max(1, bounds.height),
  );
  if (fits >= READABLE.minZoom || at === null)
    return openingView(bounds, width, height, READABLE.minZoom, null, direction);
  const zoom = READABLE.minZoom;
  const box = boxOf(at);
  if (direction === 'right') {
    const x = Math.min(margin - bounds.x * zoom, width - margin - (box.x + box.width) * zoom);
    return { x, y: height / 2 - (box.y + box.height / 2) * zoom, zoom };
  }
  const y = Math.min(margin - bounds.y * zoom, height - margin - (box.y + box.height) * zoom);
  return { x: width / 2 - (box.x + box.width / 2) * zoom, y, zoom };
}

function RunCanvas({ document, run, context, selected = null, onPick, badge = null, names }: RunGraphProps) {
  const bridge = useBridge();
  const flow = useReactFlow();
  const { nodeStyles: _nodeStyles, ...flowTheme } = useFlowTheme();
  const [direction] = useGraphDirection();
  // Where the person put the boxes in the designer, read the way the graph reads now, so the run reads as the workflow
  // they drew; none until they are read for this direction.
  const [kept, setKept] = useState<{ direction: LayoutDirection; positions: Positions } | null>(null);
  useEffect(() => {
    let live = true;
    void readPositions(bridge, run.ruleId, direction).then((read) => {
      if (live) setKept({ direction, positions: read });
    });
    return () => {
      live = false;
    };
  }, [bridge, direction, run.ruleId]);
  const positions = kept !== null && kept.direction === direction ? kept.positions : NO_POSITIONS;
  const graph = useMemo(
    () => runGraph(document, run, positions, context, direction),
    [document, run, positions, context, direction],
  );
  const shown = useMemo(() => ({ marks: graph.marks, selected, badge }), [graph.marks, selected, badge]);
  const boxes = useMemo(() => ({ document, names }), [document, names]);
  // The path it took, and the step it stands at: what the canvas opens on, at a readable zoom (L7).
  const ground = useRef<HTMLDivElement>(null);
  const open = () => {
    const element = ground.current;
    const reached = graph.nodes.filter((node) => {
      const mark = graph.marks.get(node.id)?.mark;
      return mark === 'taken' || mark === 'now' || mark === 'failed';
    });
    const at = graph.nodes.find((node) => node.id === (badge?.stepId ?? reached.at(-1)?.id)) ?? null;
    if (element === null || element.clientWidth === 0 || reached.length === 0) {
      void flow.fitView(READABLE);
      return;
    }
    void flow.setViewport(runOpening(reached, at, element.clientWidth, element.clientHeight, direction));
  };
  return (
    <section aria-label={RUN_GRAPH_COPY.canvas} className="flex min-h-0 flex-1 flex-col">
      <div
        ref={ground}
        data-slot="run-canvas"
        data-direction={direction}
        data-tabs-swipe="ignore"
        className="min-h-0 flex-1 overflow-hidden rounded-surface border border-border bg-bg"
      >
        <BoxContext.Provider value={boxes}>
          <Marks.Provider value={shown}>
            <ReactFlow
              // Drawn afresh, and opened again, when the way it reads changes: each box's handles move to other edges.
              key={direction}
              {...flowTheme}
              aria-label={RUN_GRAPH_COPY.canvas}
              nodes={graph.nodes}
              edges={graph.edges}
              nodeTypes={NODE_TYPES}
              nodesDraggable={false}
              nodesConnectable={false}
              elementsSelectable={false}
              deleteKeyCode={null}
              onBeforeDelete={async () => false}
              {...(onPick === undefined
                ? {}
                : {
                    onNodeClick: (_: unknown, node: { id: string }) =>
                      node.id === 'gate:keep' ? undefined : onPick(node.id),
                  })}
              proOptions={{ hideAttribution: true }}
              onInit={open}
              panOnScroll
              minZoom={0.2}
            >
              <FlowBackground />
              <FlowControls showInteractive={false} />
            </ReactFlow>
          </Marks.Provider>
        </BoxContext.Provider>
      </div>
    </section>
  );
}
