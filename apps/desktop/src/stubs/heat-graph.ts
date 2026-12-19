/**
 * A stand-in for `heat-graph`, which the app does not install (0.37 test round 4, design 2026-10-30 §2).
 *
 * cue-ui's elements barrel (`@cueplusplus/ui/elements`) statically imports every element, and one of them,
 * `ActivityGraph`, imports its optional peer `heat-graph` at the top of its module. The conversation's pieces —
 * `ToolGroup`, `ToolCall`, `ReasoningPanel`, `WorkCollapse`, `TailStatus`, `StreamingText` — come only through that
 * barrel, so without this the barrel cannot load. The app never renders `ActivityGraph`: these are the names
 * `activity-graph.js` reads, and drawing any of them throws, so a screen that came to render it fails loudly in its
 * tests rather than drawing an empty graph (`elements-barrel.test.tsx` holds both, and that no source names it).
 *
 * `vite.config.ts` points `heat-graph` here, for the build and for the tests. This file goes when cue-ui stops importing
 * optional peers from the barrel.
 */

/** The words a render of `ActivityGraph` fails with. */
export const NOT_DRAWN = 'ActivityGraph is not drawn in this app: heat-graph is a stand-in (src/stubs/heat-graph.ts).';

/** Never drawn: `ActivityGraph` has no place in this app. */
function NotDrawn(): never {
  throw new Error(NOT_DRAWN);
}

export const Root = NotDrawn;
export const DayLabels = NotDrawn;
export const Grid = NotDrawn;
export const Cell = NotDrawn;
export const DAY_SHORT: readonly string[] = ['', '', '', '', '', '', ''];
