/*
 * Plain words for a step (0.37 round 3, plan UA1, spec §1.9): every box on the canvas is titled with what its step
 * does — `describeStep`'s sentence, the event service's own words — and its id small beneath; the properties and the
 * test cases name a step the same way. What a sentence quotes from the author (or a model's draft) is outside text, never markup,
 * and a draft step the sentence cannot say yet is its kind's name. Every answer is a fixture.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeAll, describe, expect, it } from 'vitest';
import type { JsonObject } from '../rule-editor/model.ts';
import { partsText, stepSentence } from '../workflows/canvas.ts';
import { describeStep } from '../workflows/flow.ts';
import { casesService } from './cases-bridge.ts';
import { renderApp } from './render.tsx';
import {
  box,
  DESIGNER_SLOW,
  OWNER,
  openDesigner,
  polyfillCanvas,
  REMINDERS,
  select,
  workflowService,
} from './workflow-bridge.ts';

beforeAll(polyfillCanvas);

const said = (document: Record<string, unknown>, stepId: string) =>
  describeStep(document as unknown as Parameters<typeof describeStep>[0], stepId)
    .map((part) => part.text)
    .join('');

describe('plain words for a step', () => {
  it('stepSentence is describeStep, and a step it cannot say yet is its kind’s name', () => {
    expect(partsText(stepSentence(REMINDERS as JsonObject, 'wait'))).toBe('Wait 1 hour, up to 1 hour');
    expect(partsText(stepSentence(OWNER as JsonObject, 'route'))).toBe(said(OWNER, 'route'));
    // A judge the person has only just dropped has no question yet: its kind's name says more than half a sentence.
    const dropped = JSON.parse(JSON.stringify(REMINDERS)) as JsonObject & { flow: { steps: Record<string, unknown> } };
    dropped.flow.steps.judge = { kind: 'judge', next: {} };
    expect(stepSentence(dropped, 'judge')).toEqual([{ text: 'Ask a judge', kind: 'plain' }]);
    // A step the flow does not hold is its id.
    expect(stepSentence(REMINDERS as JsonObject, 'nowhere')).toEqual([{ text: 'nowhere', kind: 'value' }]);
  });

  it('every box is titled with what it is, its sentence quieter beneath, never its id', DESIGNER_SLOW, async () => {
    renderApp(workflowService().bridge, { screen: 'workflows' });
    const editor = await openDesigner('client-asks');
    for (const stepId of Object.keys((OWNER.flow as { steps: Record<string, unknown> }).steps)) {
      const drawn = await box(editor, stepId);
      const words = drawn.querySelector<HTMLElement>('[data-slot="step-sentence"]');
      const sentence = partsText(stepSentence(OWNER as JsonObject, stepId));
      expect(words?.textContent, stepId).toBe(sentence);
      // The whole sentence on hover, as two lines may cut it.
      expect(words?.parentElement?.getAttribute('title'), stepId).toBe(sentence);
      expect(drawn.querySelector('[data-slot="step-id"]'), stepId).toBeNull();
      // No template and no other step's id in what a box says (W1).
      expect(sentence, stepId).not.toMatch(/\{\{/u);
    }
    expect((await box(editor, 'find')).querySelector('[data-slot="step-title"]')?.textContent).toBe('Find a session');
  });

  it('a sentence names a step by its title and a template in words', () => {
    // describeStep names the project step by its id, and the title quotes templates: the app says both in words.
    expect(said(OWNER, 'find')).toContain('route');
    expect(partsText(stepSentence(OWNER as JsonObject, 'find'))).toContain('the project Which project? chose');
    expect(partsText(stepSentence(OWNER as JsonObject, 'issue'))).toContain(
      "the author's name asks about the project from Which project?",
    );
  });

  it('the properties and the test cases name a step by its title', DESIGNER_SLOW, async () => {
    renderApp(casesService().bridge, { screen: 'workflows' });
    const editor = await openDesigner('reminders');
    const settings = await select(editor, 'wait');
    expect(within(settings).getByRole('heading', { level: 3 }).textContent).toBe('Wait for a time');
    expect(settings.getAttribute('aria-label')).toBe('Wait for a time');
    expect(settings.textContent).toContain('Wait 1 hour, up to 1 hour');
    // Goes on to lists the other steps by their titles.
    fireEvent.click(within(settings).getByRole('combobox', { name: 'elapsed goes to' }));
    expect(await screen.findByRole('option', { name: 'Notify me' })).toBeTruthy();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
    // The test cases name the steps by what they do: where a new case should end.
    fireEvent.click(within(editor).getByRole('button', { name: 'Test' }));
    const testing = await within(editor).findByRole('region', { name: 'Test cases' });
    fireEvent.click(within(testing).getByRole('button', { name: 'New case' }));
    const form = await within(editor).findByRole('region', { name: 'New case' });
    expect(within(form).getByRole('combobox', { name: 'The step it should end at' }).textContent).toBe(
      "Tell you 'Time to look at it again'",
    );
  });

  it('what a sentence quotes is outside text, never markup', DESIGNER_SLOW, async () => {
    const marked = JSON.parse(JSON.stringify(REMINDERS)) as Record<string, unknown> & {
      flow: { steps: { tell: { text: string } } };
    };
    marked.flow.steps.tell.text = 'Look at <b>this</b> again';
    renderApp(workflowService([OWNER, marked]).bridge, { screen: 'workflows' });
    const editor = await openDesigner('reminders');
    const drawn = await box(editor, 'tell');
    const quoted = drawn.querySelector('[data-slot="step-sentence"] [data-part="untrusted"]');
    expect(quoted?.textContent).toBe('Look at <b>this</b> again');
    expect(drawn.querySelector('b')).toBeNull();
  });
});
