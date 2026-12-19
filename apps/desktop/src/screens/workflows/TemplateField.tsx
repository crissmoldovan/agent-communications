/**
 * A template's field (screens rework 2026-11-16, W1; board `designer.html`: "[Sender's name] asks about [Project]   +
 * Insert"): the text as its author wrote it, and each `{{…}}` slot as a chip with its name — never the slot's braces —
 * with + Insert to add one where the caret is. The template is kept byte for byte: what the field writes back is the
 * text typed and each chip's slot exactly as it was (`templateParts`), and a field nobody touched writes nothing.
 *
 * It is an editable box (`contenteditable`), drawn from the template only when the template changes from outside — a
 * new step selected, Undo — and never while the person types, so the caret stays where it is. A chip is one piece: the
 * caret goes round it and Backspace takes it out whole. Paste is plain text. A title is one line: Enter adds nothing.
 * Everything in it is text: the template is the workflow author's, and a chip's name is the app's own words.
 */
import { DropdownMenu } from '@cueplusplus/ui';
import { type ClipboardEvent, type KeyboardEvent, useLayoutEffect, useMemo, useRef } from 'react';
import type { JsonObject } from '../../rule-editor/model.ts';
import { templateParts, templateSlots } from '../../workflows/canvas.ts';

export const TEMPLATE_COPY = {
  insert: '+ Insert',
  insertLabel: (field: string) => `Insert a part of the message into ${field}`,
} as const;

/** The chips' look: the accent's soft ground and its colour, small, as the board's `au-tok`. */
const CHIP =
  'mx-px inline-block cursor-default select-all rounded-[5px] bg-(--cue-accent-soft) px-(--cue-space-1) text-(length:--cue-text-label) text-accent whitespace-nowrap align-baseline';

/** A chip for one slot: its name to read, its slot to write back. */
function chipNode(owner: Document, raw: string, name: string, words: string | null): HTMLElement {
  const chip = owner.createElement('span');
  chip.setAttribute('contenteditable', 'false');
  chip.dataset.template = raw;
  chip.dataset.slot = 'template-chip';
  chip.className = CHIP;
  chip.textContent = name;
  if (words !== null) chip.title = words;
  return chip;
}

/** The template the box holds: each text as typed, each chip as its slot, a line break as a new line. */
export function templateOf(box: Node): string {
  let out = '';
  const children = [...box.childNodes];
  children.forEach((node, index) => {
    if (node.nodeType === Node.TEXT_NODE) {
      out += node.textContent ?? '';
      return;
    }
    if (!(node instanceof HTMLElement)) return;
    const raw = node.dataset.template;
    if (raw !== undefined) out += raw;
    // The line break a browser keeps at the end of an editable box is no line of the person's.
    else if (node.tagName === 'BR') out += index === children.length - 1 ? '' : '\n';
    else {
      // A line a browser wrapped in a block of its own.
      const inner = templateOf(node);
      out += `${out === '' || out.endsWith('\n') ? '' : '\n'}${inner}`;
    }
  });
  return out;
}

export function TemplateField({
  value,
  onValue,
  label,
  document,
  multiline = false,
}: {
  value: string;
  onValue: (next: string) => void;
  /** What the field is, for a screen reader: "Title". */
  label: string;
  /** The workflow, which names each slot and says what may be inserted. */
  document: JsonObject;
  /** A description or a notice: Enter starts a new line. A title is one line. */
  multiline?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  // The template the box was last drawn from, or last wrote: a template from outside is drawn again, never one typed.
  const drawn = useRef<string | null>(null);
  // Where the caret was in the box when + Insert was pressed, so the chip goes there.
  const caret = useRef<Range | null>(null);
  const slots = useMemo(() => templateSlots(document), [document]);

  useLayoutEffect(() => {
    const element = box.current;
    if (element === null || value === drawn.current) return;
    drawn.current = value;
    const owner = element.ownerDocument;
    element.replaceChildren(
      ...templateParts(document, value).map((part) =>
        part.kind === 'text' ? owner.createTextNode(part.text) : chipNode(owner, part.raw, part.name, part.words),
      ),
    );
  }, [document, value]);

  const write = () => {
    const element = box.current;
    if (element === null) return;
    const next = multiline ? templateOf(element) : templateOf(element).replaceAll('\n', ' ');
    if (next === drawn.current) return;
    drawn.current = next;
    onValue(next);
  };

  /** Keeps where the caret is, when it is in this box. */
  const keepCaret = () => {
    const element = box.current;
    const selection = element?.ownerDocument.getSelection();
    const range =
      selection !== null && selection !== undefined && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
    caret.current = range !== null && element?.contains(range.startContainer) === true ? range.cloneRange() : null;
  };

  const insert = (raw: string) => {
    const element = box.current;
    const slot = slots.find((each) => each.raw === raw);
    if (element === null || slot === undefined) return;
    const chip = chipNode(element.ownerDocument, slot.raw, slot.name, slot.words);
    const range = caret.current;
    if (range !== null && element.contains(range.startContainer)) {
      range.deleteContents();
      range.insertNode(chip);
    } else element.append(chip);
    caret.current = null;
    write();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Enter' && !multiline) event.preventDefault();
  };

  const onPaste = (event: ClipboardEvent<HTMLDivElement>) => {
    // Plain text only: no markup from anywhere reaches the box.
    event.preventDefault();
    const text = event.clipboardData.getData('text/plain');
    const pasted = multiline ? text : text.replaceAll(/[\r\n]+/gu, ' ');
    const selection = box.current?.ownerDocument.getSelection();
    if (selection === null || selection === undefined || selection.rangeCount === 0) return;
    const range = selection.getRangeAt(0);
    range.deleteContents();
    const node = box.current?.ownerDocument.createTextNode(pasted);
    if (node === undefined) return;
    range.insertNode(node);
    range.setStartAfter(node);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    write();
  };

  return (
    <div
      data-slot="template-field"
      className="flex w-full min-w-0 items-start gap-(--cue-space-2) rounded-control border border-border bg-surface px-(--cue-space-2) py-(--cue-space-1) focus-within:border-accent"
    >
      {/* biome-ignore lint/a11y/useSemanticElements: a template's chips are not a plain input's or a textarea's text. */}
      <div
        ref={box}
        role="textbox"
        tabIndex={0}
        aria-label={label}
        aria-multiline={multiline}
        contentEditable
        suppressContentEditableWarning
        spellCheck={false}
        onInput={write}
        onBlur={write}
        onKeyDown={onKeyDown}
        onKeyUp={keepCaret}
        onMouseUp={keepCaret}
        onPaste={onPaste}
        className={`min-w-0 flex-1 whitespace-pre-wrap break-words text-(length:--cue-text-body) text-fg leading-relaxed outline-none ${multiline ? 'min-h-14' : ''}`}
      />
      {slots.length === 0 ? null : (
        <DropdownMenu.Root>
          <DropdownMenu.Trigger
            render={
              <button
                type="button"
                aria-label={TEMPLATE_COPY.insertLabel(label)}
                onPointerDown={keepCaret}
                className="shrink-0 cursor-pointer border-0 bg-transparent p-0 py-(--cue-space-1) text-(length:--cue-text-label) text-accent hover:underline"
              >
                {TEMPLATE_COPY.insert}
              </button>
            }
          />
          <DropdownMenu.Content align="end">
            {slots.map((slot) => (
              <DropdownMenu.Item key={slot.raw} onClick={() => insert(slot.raw)} title={slot.words}>
                {/* Two of one name (two projects chosen) are told apart by their words. */}
                {slots.filter((each) => each.name === slot.name).length > 1
                  ? slot.words.charAt(0).toUpperCase() + slot.words.slice(1)
                  : slot.name}
              </DropdownMenu.Item>
            ))}
          </DropdownMenu.Content>
        </DropdownMenu.Root>
      )}
    </div>
  );
}
