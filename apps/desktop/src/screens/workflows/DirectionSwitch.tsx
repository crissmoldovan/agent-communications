/**
 * The switch for which way a workflow's graph reads (the owner's word, 2026-11-04: "a switch to display the workflow in
 * the graph horizontally or vertically"): top to bottom — each box's input on its top, its outputs on its bottom — or
 * left to right — its input on its left, its outputs on its right. One choice for the whole app (`direction.ts`), so
 * the designer, the canvas beside Describe it and a run's graph each read as it was last set, wherever it was set. It
 * sits in the banner across the top of the screen it is on, never under the canvas.
 */
import { SegmentedControl } from '@cueplusplus/ui';
import { ArrowDown, ArrowRight } from 'lucide-react';
import { useGraphDirection } from '../../workflows/direction.ts';

export const DIRECTION_COPY = {
  label: 'Which way the graph reads',
  down: 'Top to bottom',
  right: 'Left to right',
} as const;

/** A segment's name: said, or — the switch drawn as its arrows alone — read only by a screen reader. */
const named = (words: string, said: boolean) => (said ? words : <span className="sr-only">{words}</span>);

/**
 * The switch. In the designer's toolbar it is its two arrows alone (board `designer.html`), each named for a screen
 * reader; a run's toolbar, with room for them, says its words too (board `workflow-run.html`).
 */
export function DirectionSwitch({
  disabled = false,
  className,
  words = false,
}: {
  disabled?: boolean;
  className?: string;
  /** Each arrow's words beside it; without, the arrows alone. */
  words?: boolean;
}) {
  const [direction, setDirection] = useGraphDirection();
  return (
    <SegmentedControl
      indicator
      aria-label={DIRECTION_COPY.label}
      size="sm"
      {...(className === undefined ? {} : { className })}
      value={direction}
      items={[
        { value: 'down', label: named(DIRECTION_COPY.down, words), icon: ArrowDown, disabled },
        { value: 'right', label: named(DIRECTION_COPY.right, words), icon: ArrowRight, disabled },
      ]}
      onValueChange={(value) => setDirection(value === 'right' ? 'right' : 'down')}
    />
  );
}
