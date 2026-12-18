/*
 * The workflow's settings beside the canvas as the board draws them (screens rework 2026-11-16, board `designer.html`,
 * L5, W2): When, Which messages, Ask a judge and What's kept are plain sections under a hairline, numbered 1 to 4 with
 * none skipped, never boxed cards; a part with no control says nothing about itself, only Edit in Text; and a field
 * that "is there" is a condition the visual editor reads and writes back exactly. The rule editor shares the sections.
 * Every answer is a fixture.
 */
import { fireEvent, waitFor, within } from '@testing-library/react';
import { beforeAll, describe, expect, it } from 'vitest';
import { type JsonObject, setWhich, whichView } from '../rule-editor/model.ts';
import { renderApp } from './render.tsx';
import { DESIGNER_SLOW, OWNER, openDesigner, polyfillCanvas, REMINDERS, workflowService } from './workflow-bridge.ts';

beforeAll(polyfillCanvas);

/** The side pane of the designer, with nothing selected: the workflow's own settings. */
async function workflowSettings(ruleId = 'client-asks', workflows?: readonly Record<string, unknown>[]) {
  const service = workflowService(workflows);
  renderApp(service.bridge, { screen: 'workflows' });
  const editor = await openDesigner(ruleId);
  const settings = await waitFor(() => {
    const found = editor.querySelector<HTMLElement>('[data-settings="workflow"]');
    if (found === null) throw new Error('no settings yet');
    return found;
  });
  return { service, editor, settings };
}

describe('the workflow’s settings, as plain sections', () => {
  it(
    'numbers its sections 1 to 4, none boxed, and says nothing of a part it has no control for',
    DESIGNER_SLOW,
    async () => {
      const { settings } = await workflowSettings();
      const sections = [...settings.querySelectorAll<HTMLElement>('[data-slot="rule-section"]')];
      expect(sections.map((each) => each.querySelector('h3')?.textContent)).toEqual([
        'When',
        'Which messages',
        'Ask a judge',
        "What's kept, and the limit",
      ]);
      // Numbered as the board does, with none skipped (the audit found 1, 2, 3, 5), the number quiet beside the title.
      expect(sections.map((each) => each.querySelector('[aria-hidden="true"]')?.textContent)).toEqual([
        '1',
        '2',
        '3',
        '4',
      ]);
      // Plain sections (L5): a hairline between them, no card's frame, ground or padding round any of them.
      for (const section of sections) {
        expect(section.className).not.toMatch(/\brounded/);
        expect(section.className).not.toMatch(/\bbg-/);
        expect(section.querySelector('[data-slot="panel"], .cue-panel')).toBeNull();
      }
      // The limits that follow are a plain section too.
      const limits = settings.querySelector<HTMLElement>('[data-slot="workflow-limits"]');
      expect(limits?.className).not.toMatch(/\brounded|\bbg-/);
      // No "Edited as text" and no line explaining it (W2): Slack's channel has no control here, so Edit in Text alone.
      expect(settings.textContent).not.toContain('Edited as text');
      expect(settings.textContent).not.toContain('This part has no control here');
      const asText = [...settings.querySelectorAll<HTMLElement>('[data-slot="edited-as-text"]')];
      expect(asText.length).toBeGreaterThan(0);
      for (const each of asText) expect(each.textContent).toBe('Edit in Text');
    },
  );

  it('reads "the text is there" as a line it has controls for, and writes it back exactly', DESIGNER_SLOW, async () => {
    // The model: the owner's condition is one line, and writing it back changes nothing.
    const owner = OWNER as JsonObject;
    const view = whichView(owner);
    expect(view).toEqual({ match: 'all', lines: [{ path: '/text', op: 'exists', value: '' }] });
    expect(setWhich(owner, view ?? { match: 'all', lines: [] }).condition).toEqual({ path: '/text', op: 'exists' });
    // A test of something but "is there" keeps its value; "is there" takes none.
    expect(
      setWhich(owner, {
        match: 'any',
        lines: [
          { path: '/text', op: 'exists', value: 'left over' },
          { path: '/subject', op: 'contains', value: 'invoice' },
        ],
      }).condition,
    ).toEqual({
      any: [
        { path: '/text', op: 'exists' },
        { path: '/subject', op: 'contains', value: 'invoice', caseSensitive: false },
      ],
    });
    // On screen: Which messages has its controls, and no value to type for "is there".
    const { settings } = await workflowSettings();
    const which = within(settings).getByRole('region', { name: 'Which messages' });
    expect(which.querySelector('[data-slot="edited-as-text"]')).toBeNull();
    expect(within(which).getByRole('combobox', { name: 'Test 1' }).textContent).toContain('is there');
    expect(within(which).queryByRole('textbox', { name: 'Value 1' })).toBeNull();
  });

  it('a second line added beside "is there" is typed into, and the first keeps no value', DESIGNER_SLOW, async () => {
    const { editor, settings } = await workflowSettings('reminders', [OWNER, REMINDERS]);
    const which = within(settings).getByRole('region', { name: 'Which messages' });
    fireEvent.click(within(which).getByRole('button', { name: '+ Add a condition' }));
    const value = await within(which).findByRole('textbox', { name: 'Value 2' });
    fireEvent.change(value, { target: { value: 'reminder' } });
    fireEvent.click(within(editor).getByRole('button', { name: 'JSON' }));
    const json = await within(editor).findByRole('region', { name: 'Advanced: JSON' });
    const shown = JSON.parse(json.querySelector('[data-slot="rule-json"]')?.textContent ?? '{}') as {
      condition?: unknown;
    };
    expect(shown.condition).toEqual({
      any: [
        { path: '/text', op: 'exists' },
        { path: '/subject', op: 'contains', value: 'reminder', caseSensitive: false },
      ],
    });
  });
});
