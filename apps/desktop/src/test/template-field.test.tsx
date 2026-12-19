/*
 * A template's field (screens rework 2026-11-16, W1; board `designer.html`): its slots as chips with their names, never
 * `{{…}}`, the author's text between them, and the template written back byte for byte — unchanged until the person
 * changes it, a chip kept as its slot, one inserted where the caret is. Everything in it is text.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { JsonObject } from '../rule-editor/model.ts';
import { TemplateField, templateOf } from '../screens/workflows/TemplateField.tsx';
import { templateParts, templateSlots, templateWords } from '../workflows/canvas.ts';
import { OWNER } from './workflow-bridge.ts';

const TITLE = '{{author.name}} asks about {{steps.route.project}}';

function field(value: string, document: JsonObject = OWNER as JsonObject, multiline = false) {
  const written: string[] = [];
  const view = render(
    <TemplateField
      label="Title"
      document={document}
      value={value}
      multiline={multiline}
      onValue={(next) => written.push(next)}
    />,
  );
  return { written, view, box: screen.getByRole('textbox', { name: 'Title' }) };
}

describe('a template in parts', () => {
  it('names each slot, keeps the text, and gives back exactly the template it read', () => {
    const owner = OWNER as JsonObject;
    const parts = templateParts(owner, TITLE);
    expect(parts).toEqual([
      { kind: 'slot', raw: '{{author.name}}', name: "Author's name", words: "the author's name" },
      { kind: 'text', text: ' asks about ' },
      { kind: 'slot', raw: '{{steps.route.project}}', name: 'Project', words: 'the project from Which project?' },
    ]);
    expect(parts.map((part) => (part.kind === 'text' ? part.text : part.raw)).join('')).toBe(TITLE);
    // A slot the app cannot name keeps its own words on its chip, without its braces; the sentence keeps it whole.
    expect(templateParts(owner, 'Ref {{ ticket.ref }}!')).toEqual([
      { kind: 'text', text: 'Ref ' },
      { kind: 'slot', raw: '{{ ticket.ref }}', name: 'ticket.ref', words: null },
      { kind: 'text', text: '!' },
    ]);
    expect(templateWords(owner, TITLE)).toBe("the author's name asks about the project from Which project?");
  });

  it('offers the fields the workflow keeps and what its steps give, each as the slot it writes', () => {
    const slots = templateSlots(OWNER as JsonObject);
    expect(slots.map((slot) => slot.raw)).toEqual(
      expect.arrayContaining([
        '{{author.name}}',
        '{{text}}',
        '{{steps.route.project}}',
        '{{steps.issue.identifier}}',
        '{{steps.issue.url}}',
        '{{steps.wait.summary}}',
        '{{steps.tree.branch}}',
      ]),
    );
    expect(slots.find((slot) => slot.raw === '{{text}}')?.name).toBe('Text');
    // A straight line, with no flow of its own, offers only the fields it keeps.
    const { flow: _flow, ...straight } = OWNER as JsonObject;
    expect(templateSlots(straight as JsonObject).map((slot) => slot.raw)).toEqual(['{{author.name}}', '{{text}}']);
  });
});

describe('the field', () => {
  it('shows chips by name, no braces anywhere, and writes nothing until it is changed', () => {
    const { box, written } = field(TITLE);
    expect(box.textContent).toBe("Author's name asks about Project");
    expect(box.textContent).not.toContain('{{');
    const chips = [...box.querySelectorAll<HTMLElement>('[data-slot="template-chip"]')];
    expect(chips.map((chip) => chip.textContent)).toEqual(["Author's name", 'Project']);
    expect(chips.map((chip) => chip.getAttribute('contenteditable'))).toEqual(['false', 'false']);
    expect(chips[1]?.title).toBe('the project from Which project?');
    fireEvent.blur(box);
    expect(written).toEqual([]);
  });

  it('writes the text typed and each chip as its slot; a chip taken out is gone from the template', () => {
    const { box, written } = field(TITLE);
    const words = [...box.childNodes].find((node) => node.nodeType === Node.TEXT_NODE) as Text;
    words.data = ' wants a change in ';
    fireEvent.input(box);
    expect(written.at(-1)).toBe('{{author.name}} wants a change in {{steps.route.project}}');
    box.querySelector('[data-template="{{author.name}}"]')?.remove();
    fireEvent.input(box);
    expect(written.at(-1)).toBe(' wants a change in {{steps.route.project}}');
  });

  it('+ Insert adds a chip where nothing was, and its slot to the template', async () => {
    const { box, written } = field('New ask: ');
    fireEvent.click(screen.getByRole('button', { name: 'Insert a part of the message into Title' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Text' }));
    await waitFor(() => expect(written.at(-1)).toBe('New ask: {{text}}'));
    expect(box.textContent).toBe('New ask: Text');
  });

  it('a title is one line; a description keeps its lines', () => {
    const one = field('A {{text}}');
    one.box.append(document.createElement('br'), document.createTextNode('next'));
    fireEvent.input(one.box);
    expect(one.written.at(-1)).toBe('A {{text}} next');
    one.view.unmount();
    const many = field('A {{text}}', OWNER as JsonObject, true);
    many.box.append(document.createElement('br'), document.createTextNode('next'));
    fireEvent.input(many.box);
    expect(many.written.at(-1)).toBe('A {{text}}\nnext');
    // The line break a browser keeps at the end of an editable box is no line of the person's.
    const trailing = document.createElement('div');
    trailing.append(document.createTextNode('x'), document.createElement('br'));
    expect(templateOf(trailing)).toBe('x');
  });

  it('draws a template from outside again, but never one it wrote', () => {
    const { box, written, view } = field(TITLE);
    const words = [...box.childNodes].find((node) => node.nodeType === Node.TEXT_NODE) as Text;
    words.data = ' about ';
    fireEvent.input(box);
    const typed = written.at(-1) ?? '';
    view.rerender(
      <TemplateField label="Title" document={OWNER as JsonObject} value={typed} onValue={() => undefined} />,
    );
    // The same text node: the caret the person had is where it was.
    expect(box.contains(words)).toBe(true);
    view.rerender(
      <TemplateField label="Title" document={OWNER as JsonObject} value="{{text}}" onValue={() => undefined} />,
    );
    expect(box.textContent).toBe('Text');
  });
});
