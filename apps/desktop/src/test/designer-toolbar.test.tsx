/*
 * The designer's toolbar and its palette as the boards draw them (screens rework 2026-11-16, boards `designer.html` and
 * `workflow-tools.html`): which way the graph reads is its two arrows alone, each named for a screen reader; and the
 * palette folds to icons while the side pane holds the test cases or the suggestions, unfolding when it is back on the
 * properties. A run's toolbar keeps the switch's words. Every answer is a fixture.
 */
import { fireEvent, waitFor, within } from '@testing-library/react';
import { beforeAll, describe, expect, it } from 'vitest';
import { DIRECTION_COPY } from '../screens/workflows/DirectionSwitch.tsx';
import { TEST_COPY } from '../screens/workflows/test/copy.ts';
import { SUGGEST_COPY } from '../screens/workflows/Views.tsx';
import { EDITOR_LAYOUT_COPY } from '../workflows/copy.ts';
import { renderApp } from './render.tsx';
import { DESIGNER_SLOW, openDesigner, polyfillCanvas, workflowService } from './workflow-bridge.ts';

beforeAll(polyfillCanvas);

const toolbar = (editor: HTMLElement) => within(editor).getByRole('toolbar', { name: EDITOR_LAYOUT_COPY.toolbar });

describe('the designer’s toolbar and palette', () => {
  it('draws which way the graph reads as its arrows alone, each named', DESIGNER_SLOW, async () => {
    renderApp(workflowService().bridge, { screen: 'workflows' });
    const editor = await openDesigner('client-asks');
    const group = within(toolbar(editor)).getByRole('group', { name: DIRECTION_COPY.label });
    for (const words of [DIRECTION_COPY.down, DIRECTION_COPY.right]) {
      const button = within(group).getByRole('button', { name: words });
      // Its name is only for a screen reader: nothing of it is drawn beside the arrow.
      const said = [...button.querySelectorAll('span')].filter(
        (span) => span.textContent === words && !span.classList.contains('sr-only'),
      );
      expect(said, words).toEqual([]);
      expect(button.querySelector('.sr-only')?.textContent).toBe(words);
      expect(button.querySelector('svg')).not.toBeNull();
    }
  });

  it('folds the palette while Test or Suggest… holds the side pane, and unfolds it after', DESIGNER_SLOW, async () => {
    renderApp(workflowService().bridge, { screen: 'workflows' });
    const editor = await openDesigner('client-asks');
    const steps = within(editor).getByRole('complementary', { name: 'Steps' });
    expect(steps.dataset.folded).toBeUndefined();
    const test = within(toolbar(editor)).getByRole('button', { name: TEST_COPY.test });
    fireEvent.click(test);
    await waitFor(() => expect(steps.dataset.folded).toBe('true'));
    // The person may unfold it while the pane is open; their choice holds until the pane closes.
    fireEvent.click(within(steps).getByRole('button', { name: 'Show the steps with their names' }));
    await waitFor(() => expect(steps.dataset.folded).toBeUndefined());
    fireEvent.click(test);
    await waitFor(() => expect(test.getAttribute('aria-pressed')).toBe('false'));
    expect(steps.dataset.folded).toBeUndefined();
    fireEvent.click(within(toolbar(editor)).getByRole('button', { name: SUGGEST_COPY.open }));
    await waitFor(() => expect(steps.dataset.folded).toBe('true'));
  });
});
