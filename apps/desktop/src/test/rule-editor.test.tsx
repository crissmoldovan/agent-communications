/*
 * Editing a rule in the app (0.33.0, design 2026-10-26-rules-that-act-0330 §3.1–§3.2): Edit… and New rule… open the
 * editor; its visual and text modes edit one canonical document, kept in step; the text is checked as the person
 * types; and Review and approve… stores the version and prepares its activation, but nothing is approved until the
 * person types the rule's name and presses Approve and switch on. Every answer is a fixture written to the spec, the
 * activation's from what a real owner printed.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AccountName } from '../account-aliases.ts';
import { BridgeProvider } from '../bridge-context.tsx';
import type { Call } from '../ipc.ts';
import type { JsonObject } from '../rule-editor/model.ts';
import { type VisualContext, When } from '../screens/events/RuleVisual.tsx';
import { createFakeBridge, type FakeBridge } from './fake-bridge.ts';
import { renderApp } from './render.tsx';
import { APPROVAL, DIGEST, editorBridge, JUDGE_SHOWS } from './rule-editor-bridge.ts';

// The app attests the person in the app only on macOS; elsewhere the review offers Approve in Terminal. These tests run
// as macOS unless one says otherwise.
const platform = vi.hoisted(() => ({ mac: true }));
vi.mock('../platform.ts', () => ({ isMac: () => platform.mac }));
afterEach(() => {
  platform.mac = true;
});

async function openRulesTab(): Promise<void> {
  // Workflows is a screen of its own (0.37 test round 3, spec §5.2): it opens at its list, with no tab to press.
  await screen.findByRole('heading', { level: 1, name: 'Workflows' });
}

async function card(id: string): Promise<HTMLElement> {
  return waitFor(() => {
    const found = document.querySelector<HTMLElement>(`[data-rule="${id}"]`);
    if (found === null) throw new Error(`no card for ${id}`);
    return found;
  });
}

/** Opens invoices' page, then Edit…, and gives the editor's region. */
async function editInvoices(): Promise<HTMLElement> {
  await openRulesTab();
  fireEvent.click(await card('invoices'));
  const page = await screen.findByRole('region', { name: 'Workflow invoices' });
  fireEvent.click(await within(page).findByRole('button', { name: 'Edit…' }));
  return screen.findByRole('region', { name: 'Edit invoices' });
}

function mode(editor: HTMLElement, name: 'Visual' | 'Text' | 'Advanced: JSON'): void {
  fireEvent.click(within(within(editor).getByRole('group', { name: 'Edit as' })).getByRole('button', { name }));
}

const textArea = (editor: HTMLElement) =>
  within(editor).getByRole('textbox', { name: 'The workflow as text' }) as HTMLTextAreaElement;

const fieldValue = (editor: HTMLElement, name: string) =>
  (within(editor).getByRole('textbox', { name }) as HTMLInputElement | HTMLTextAreaElement).value;

describe('the rule editor', () => {
  it('Edit… opens the next version in five sections, each read from the document, with the rule in plain words', async () => {
    const service = editorBridge();
    renderApp(service.bridge, { screen: 'workflows' });
    const editor = await editInvoices();
    expect(within(editor).getByText('Version 3, not saved')).toBeTruthy();
    for (const section of ['When', 'Which messages', 'Ask a judge', 'Then do', "What's kept, and the limit"])
      expect(within(editor).getByRole('region', { name: section }), section).toBeTruthy();
    // Which messages: any of the two subject lines the document holds.
    expect(fieldValue(editor, 'Value 1')).toBe('invoice');
    expect(fieldValue(editor, 'Value 2')).toBe('payment');
    // The judge's question, as its author wrote it, in a field — never as markup.
    expect(fieldValue(editor, 'Question')).toBe('Is this asking me to pay or send something?');
    expect(within(editor).getByRole('switch', { name: 'Ask a judge' }).getAttribute('aria-checked')).toBe('true');
    // Then do: the Queue, lane billing; and the five ways to add an action, a webhook's left for later.
    const queue = editor.querySelector<HTMLElement>('[data-action="queue"]');
    expect(queue).not.toBeNull();
    expect((within(queue as HTMLElement).getByRole('textbox', { name: 'Lane' }) as HTMLInputElement).value).toBe(
      'billing',
    );
    const then = within(editor).getByRole('region', { name: 'Then do' });
    expect((within(then).getByRole('button', { name: 'Webhook' }) as HTMLButtonElement).disabled).toBe(true);
    for (const kind of ['Queue', 'Agent session', 'Linear issue', 'Dry-run log'])
      expect((within(then).getByRole('button', { name: kind }) as HTMLButtonElement).disabled, kind).toBe(false);
    // The plain words beside it say the same rule.
    const words = within(editor).getByRole('region', { name: 'In plain words' });
    expect(words.textContent).toContain('The subject contains invoice or payment');
    expect(words.textContent).toContain('Queue, lane billing');
    expect(editor.textContent).toContain(
      'Saving makes version 3. Version 2 keeps running until you approve version 3.',
    );
    // Nothing was stored or prepared by opening it.
    for (const kind of ['eventsRuleUpdate', 'eventsRuleEnable', 'eventsRuleApprove', 'eventsTargetUpdate'] as const)
      expect(service.calls(kind), kind).toEqual([]);
  });

  it('keeps the visual and text modes on one document, and shows its canonical JSON read-only', async () => {
    const service = editorBridge();
    renderApp(service.bridge, { screen: 'workflows' });
    const editor = await editInvoices();
    fireEvent.change(within(editor).getByRole('textbox', { name: 'Value 2' }), { target: { value: 'receipt' } });
    mode(editor, 'Text');
    const text = await waitFor(() => textArea(editor));
    expect(text.value).toContain('subject contains "receipt"');
    expect(text.value).toMatch(/^workflow invoices, version 3$/m);
    // An edit to the text is the visual editor's too.
    fireEvent.change(text, { target: { value: text.value.replace('"receipt"', '"refund"') } });
    mode(editor, 'Visual');
    await waitFor(() => expect(fieldValue(editor, 'Value 2')).toBe('refund'));
    mode(editor, 'Advanced: JSON');
    const json = await within(editor).findByRole('region', { name: 'Advanced: JSON' });
    expect(json.textContent).toContain('"value": "refund"');
    expect(within(json).queryByRole('textbox')).toBeNull();
    // And back, unchanged by looking.
    mode(editor, 'Visual');
    await waitFor(() => expect(fieldValue(editor, 'Value 1')).toBe('invoice'));
  });

  it('checks the text as it is typed: a mistake by line and column holds Visual and the review', async () => {
    const service = editorBridge();
    renderApp(service.bridge, { screen: 'workflows' });
    const editor = await editInvoices();
    mode(editor, 'Text');
    const text = await waitFor(() => textArea(editor));
    fireEvent.change(text, { target: { value: text.value.replace(/^then$/m, 'thne') } });
    const checks = await within(editor).findByRole('region', { name: 'Checks, as you type' });
    await waitFor(() =>
      expect(checks.textContent).toMatch(/Line \d+, column 1: unknown keyword "thne"; did you mean "then"\?/),
    );
    expect(checks.querySelectorAll('[data-check="error"]').length).toBeGreaterThan(0);
    const group = within(editor).getByRole('group', { name: 'Edit as' });
    expect((within(group).getByRole('button', { name: 'Visual' }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(editor).getByRole('button', { name: 'Review and approve…' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    // Fixed, it reads again: the checks say what they understood.
    fireEvent.change(text, { target: { value: text.value.replace(/^thne$/m, 'then') } });
    await waitFor(() =>
      expect(checks.textContent).toContain('Understood: 1 account, 2 conditions, a judge and 1 action.'),
    );
    expect(checks.textContent).toContain('billing is a lane that exists.');
    expect((within(group).getByRole('button', { name: 'Visual' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('checks an account this Mac lacks, a new lane, Linear not connected and a file a session may not read', async () => {
    const service = editorBridge({ linear: 'disconnected' });
    renderApp(service.bridge, { screen: 'workflows' });
    const editor = await editInvoices();
    const then = within(editor).getByRole('region', { name: 'Then do' });
    fireEvent.change(within(then).getByRole('textbox', { name: 'Lane' }), { target: { value: 'newlane' } });
    fireEvent.click(within(then).getByRole('button', { name: 'Linear issue' }));
    const linear = await waitFor(() => {
      const found = editor.querySelector<HTMLElement>('[data-action="linear"]');
      if (found === null) throw new Error('no Linear card');
      return found;
    });
    expect(within(linear).getByText("Linear isn't connected")).toBeTruthy();
    fireEvent.click(within(then).getByRole('button', { name: 'Agent session' }));
    const session = await waitFor(() => {
      const found = editor.querySelector<HTMLElement>('[data-action="session"]');
      if (found === null) throw new Error('no session card');
      return found;
    });
    fireEvent.change(within(session).getByRole('textbox', { name: 'Folder' }), {
      target: { value: '/example/home/work/acme' },
    });
    fireEvent.click(within(session).getByRole('button', { name: 'A file' }));
    fireEvent.change(await within(session).findByRole('textbox', { name: 'Path 2' }), {
      target: { value: '/example/elsewhere/notes.md' },
    });
    mode(editor, 'Text');
    const text = await waitFor(() => textArea(editor));
    fireEvent.change(text, {
      target: { value: text.value.replace('in_01EXAMPLE0000000000000000', 'in_01EXAMPLE0000000000000077') },
    });
    const checks = await within(editor).findByRole('region', { name: 'Checks, as you type' });
    await waitFor(() => expect(checks.textContent).toContain('This Mac has no account in_01EXAMPLE0000000000000077.'));
    expect(checks.textContent).toContain('newlane is a new lane');
    expect(checks.textContent).toContain("Linear isn't connected. Connect it before you approve.");
    expect(within(checks).getByRole('link', { name: 'Connect it' })).toBeTruthy();
    expect(checks.textContent).toContain(
      'The file /example/elsewhere/notes.md is outside the folders a session may be given.',
    );
    // The folder is inside the relay's own: no word about it.
    expect(checks.textContent).not.toContain('The folder /example/home/work/acme');
    // A new Linear issue names no team yet: that is a mistake, and the review waits for it.
    expect(checks.textContent).toContain('Choose the Linear team.');
    // The author's words are boxed as theirs.
    expect([...checks.querySelectorAll('[data-part="untrusted"]')].map((each) => each.textContent)).toContain(
      'newlane',
    );
  });

  it('a part with no control is edited as text and left as it was', async () => {
    const service = editorBridge();
    renderApp(service.bridge, { screen: 'workflows' });
    const editor = await editInvoices();
    mode(editor, 'Text');
    const text = await waitFor(() => textArea(editor));
    // A `not` around the two subject lines: the visual editor has no control for it.
    fireEvent.change(text, {
      target: {
        value: text.value.replace(
          /match any\n {2}subject contains "invoice"\n {2}subject contains "payment"/,
          'match not any\n  subject contains "invoice"\n  subject contains "payment"',
        ),
      },
    });
    mode(editor, 'Visual');
    const which = await within(editor).findByRole('region', { name: 'Which messages' });
    expect(which.querySelector('[data-slot="edited-as-text"]')).not.toBeNull();
    expect(within(which).queryByRole('textbox')).toBeNull();
    // Editing another section keeps it exactly.
    fireEvent.change(within(editor).getByRole('textbox', { name: 'Question' }), { target: { value: 'Is it a bill?' } });
    mode(editor, 'Text');
    await waitFor(() => expect(textArea(editor).value).toContain('match not any'));
    expect(textArea(editor).value).toContain('question "Is it a bill?"');
  });

  it('nothing is approved until the person types the name and presses Approve; Back revokes; Approve switches it on', async () => {
    const service = editorBridge();
    renderApp(service.bridge, { screen: 'workflows' });
    let editor = await editInvoices();
    fireEvent.change(within(editor).getByRole('textbox', { name: 'Value 2' }), { target: { value: 'receipt' } });
    fireEvent.click(within(editor).getByRole('button', { name: 'Review and approve…' }));
    let dialog = await screen.findByRole('dialog', { name: 'Approve version 3 of invoices' });
    // Stored on stdin's way, in order: the versions there are, the rule's next version, its activation and preview.
    expect(service.calls('eventsTargetsList').length).toBeGreaterThan(0);
    expect(service.calls('eventsTargetUpdate')).toEqual([]);
    const [update] = service.calls('eventsRuleUpdate') as Extract<Call, { kind: 'eventsRuleUpdate' }>[];
    expect(update?.document.version).toBe(3);
    expect(JSON.stringify(update?.document)).toContain('"receipt"');
    expect(service.calls('eventsRuleEnable')).toEqual([{ kind: 'eventsRuleEnable', ruleId: 'invoices', version: 3 }]);
    expect(service.calls('eventsApprovalView')).toEqual([
      { kind: 'eventsApprovalView', approvalId: APPROVAL, digest: DIGEST },
    ]);
    expect(service.calls('eventsRuleApprove')).toEqual([]);
    // The preview: what changes, and what leaves this Mac, from the activation's own document.
    expect(within(dialog).getByText('Version 2 keeps running until you approve.')).toBeTruthy();
    const changes = within(dialog).getByRole('region', { name: 'What changes' });
    expect(changes.textContent).toContain('The subject contains invoice or receipt');
    expect(changes.textContent).not.toContain('Queue, lane billing');
    const leaves = within(dialog).getByRole('region', { name: 'What leaves this Mac:' });
    expect(leaves.textContent).toContain('the subject and the first 300 characters of matching mail go to OpenRouter');
    expect(dialog.textContent).toContain(DIGEST);
    const approve = within(dialog).getByRole('button', { name: 'Approve and switch on' }) as HTMLButtonElement;
    expect(approve.disabled).toBe(true);
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Type invoices to approve' }), {
      target: { value: 'invoice' },
    });
    expect(approve.disabled).toBe(true);
    fireEvent.click(approve);
    expect(service.calls('eventsRuleApprove')).toEqual([]);
    // Back: the approval is revoked, nothing is switched on, and the editor stays.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Back' }));
    await waitFor(() =>
      expect(service.bridge.calls.filter((each) => each.command === 'revokePreview').map((each) => each.args)).toEqual([
        APPROVAL,
      ]),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    editor = await screen.findByRole('region', { name: 'Edit invoices' });
    expect(editor.textContent).toContain('Not approved: the new version was not switched on.');
    expect(service.calls('eventsRuleApprove')).toEqual([]);

    // Again, and this time the person approves.
    fireEvent.click(within(editor).getByRole('button', { name: 'Review and approve…' }));
    dialog = await screen.findByRole('dialog', { name: /^Approve version \d+ of invoices$/ });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Type invoices to approve' }), {
      target: { value: 'invoices' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Approve and switch on' }));
    await waitFor(() =>
      expect(service.calls('eventsRuleApprove')).toEqual([
        { kind: 'eventsRuleApprove', approvalId: APPROVAL, digest: DIGEST },
      ]),
    );
    // The editor closes on the rule's page; the approval it answered is not revoked.
    expect(await screen.findByRole('region', { name: 'Workflow invoices' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Edit invoices' })).toBeNull();
    expect(service.bridge.calls.filter((each) => each.command === 'revokePreview')).toHaveLength(1);
  });

  it('on Windows and Linux the review offers Approve in Terminal: the terminal takes the challenge, the app none', async () => {
    platform.mac = false;
    const service = editorBridge();
    renderApp(service.bridge, { screen: 'workflows' });
    const editor = await editInvoices();
    fireEvent.change(within(editor).getByRole('textbox', { name: 'Value 2' }), { target: { value: 'receipt' } });
    fireEvent.click(within(editor).getByRole('button', { name: 'Review and approve…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Approve version 3 of invoices' });
    // The same preview; no name to type and no in-app press.
    expect(within(dialog).getByRole('region', { name: 'What changes' })).toBeTruthy();
    expect(within(dialog).queryByRole('textbox', { name: 'Type invoices to approve' })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Approve and switch on' })).toBeNull();
    expect(dialog.textContent).toContain('you approve it in a terminal: it shows this preview again');
    const terminal = () => service.bridge.calls.filter((each) => each.command === 'openInTerminal');
    expect(terminal()).toEqual([]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Approve in Terminal' }));
    await waitFor(() =>
      expect(terminal().map((each) => each.args)).toEqual([{ kind: 'ruleApprove', approvalId: APPROVAL }]),
    );
    expect(await within(dialog).findByText(/^Finish in the terminal: type the challenge it shows\./u)).toBeTruthy();
    expect(service.calls('eventsRuleApprove')).toEqual([]);
    // Done leaves it to the terminal: nothing is revoked, and the rule's page reads it again.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Done' }));
    expect(await screen.findByRole('region', { name: 'Workflow invoices' })).toBeTruthy();
    expect(service.bridge.calls.filter((each) => each.command === 'revokePreview')).toEqual([]);
    expect(service.calls('eventsRuleApprove')).toEqual([]);
  });

  it('on macOS, an approval the event service refuses as unattested is offered at the terminal instead', async () => {
    const service = editorBridge();
    // The event service's refusal of an approval from a process it cannot attest as the person's app.
    const cli = service.bridge.cli.bind(service.bridge);
    service.bridge.cli = async (call) =>
      call.kind === 'eventsRuleApprove'
        ? {
            status: 'failed',
            exit: 77,
            code: 'APPROVAL_REQUIRED',
            message: 'the app could not be attested as yours on this computer',
            hint: null,
          }
        : cli(call);
    renderApp(service.bridge, { screen: 'workflows' });
    const editor = await editInvoices();
    fireEvent.change(within(editor).getByRole('textbox', { name: 'Value 2' }), { target: { value: 'receipt' } });
    fireEvent.click(within(editor).getByRole('button', { name: 'Review and approve…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Approve version 3 of invoices' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Type invoices to approve' }), {
      target: { value: 'invoices' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Approve and switch on' }));
    expect(await within(dialog).findByRole('button', { name: 'Approve in Terminal' })).toBeTruthy();
    expect(dialog.textContent).toContain('It was not switched on: the app could not be attested as yours');
    expect(within(dialog).queryByRole('button', { name: 'Approve and switch on' })).toBeNull();
    // Back still revokes it.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Back' }));
    await waitFor(() =>
      expect(service.bridge.calls.filter((each) => each.command === 'revokePreview').map((each) => each.args)).toEqual([
        APPROVAL,
      ]),
    );
  });

  it('on macOS, the review waits for the macOS prompt: declined, nothing is switched on and it can be approved again', async () => {
    const service = editorBridge();
    // Rust's answer to the set of one the bridge sends (`approval_set.rs`): macOS did not confirm it was the person,
    // then, pressed again, its refusal as too long for one prompt (a name that does not fit).
    const answers: ((value: unknown) => void)[] = [];
    const cli = service.bridge.cli.bind(service.bridge);
    service.bridge.cli = (call) =>
      call.kind === 'eventsRuleApprove'
        ? new Promise((resolve) => answers.push(resolve as (value: unknown) => void))
        : cli(call);
    renderApp(service.bridge, { screen: 'workflows' });
    const editor = await editInvoices();
    fireEvent.change(within(editor).getByRole('textbox', { name: 'Value 2' }), { target: { value: 'receipt' } });
    fireEvent.click(within(editor).getByRole('button', { name: 'Review and approve…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Approve version 3 of invoices' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Type invoices to approve' }), {
      target: { value: 'invoices' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Approve and switch on' }));
    // While macOS asks, the review says so.
    expect(await within(dialog).findByText('Confirm it’s you in the macOS prompt…')).toBeTruthy();
    answers.shift()?.({
      status: 'failed',
      exit: -1,
      code: 'APP_NOT_CONFIRMED',
      message: "Not approved: macOS didn't confirm it was you.",
      hint: null,
    });
    expect((await within(dialog).findByRole('alert')).textContent).toBe(
      "Not approved: macOS didn't confirm it was you.",
    );
    expect(within(dialog).queryByText('Confirm it’s you in the macOS prompt…')).toBeNull();
    // Nothing was revoked: Approve is there again.
    expect(service.bridge.calls.filter((each) => each.command === 'revokePreview')).toEqual([]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Approve and switch on' }));
    await waitFor(() => expect(answers.length).toBe(1));
    answers.shift()?.({
      status: 'failed',
      exit: -1,
      code: 'APP_SET_TOO_LONG',
      message: 'too much to name in one macOS prompt: approve fewer at a time',
      hint: null,
    });
    // Too long to name in one prompt: the terminal's, where it is approved with its challenge.
    expect(await within(dialog).findByRole('button', { name: 'Approve in Terminal' })).toBeTruthy();
    expect(service.bridge.calls.filter((each) => each.command === 'revokePreview')).toEqual([]);
  });

  it('a changed target becomes its next version, and the rule carries the copy the event service stored', async () => {
    const service = editorBridge();
    renderApp(service.bridge, { screen: 'workflows' });
    const editor = await editInvoices();
    const then = within(editor).getByRole('region', { name: 'Then do' });
    fireEvent.change(within(then).getByRole('textbox', { name: 'Lane' }), { target: { value: 'accounts' } });
    fireEvent.click(within(editor).getByRole('button', { name: 'Review and approve…' }));
    await screen.findByRole('dialog', { name: 'Approve version 3 of invoices' });
    const [target] = service.calls('eventsTargetUpdate') as Extract<Call, { kind: 'eventsTargetUpdate' }>[];
    expect(target?.document).toMatchObject({ targetId: 'billing-queue', version: 2, lane: { name: 'accounts' } });
    const [update] = service.calls('eventsRuleUpdate') as Extract<Call, { kind: 'eventsRuleUpdate' }>[];
    const targets = (update?.document.targets ?? []) as unknown[];
    expect(targets[0]).toEqual(service.stored[0]?.document);
  });

  it('New rule… names the rule, then writes version 1 with a new target of its own', async () => {
    const service = editorBridge();
    renderApp(service.bridge, { screen: 'workflows' });
    await openRulesTab();
    fireEvent.click(await screen.findByRole('button', { name: 'New workflow…' }));
    const naming = await screen.findByRole('dialog', { name: 'New workflow' });
    // The name's hint says the whole rule, once (screen audit 2026-11-16: it was cut at the first "." of ". _ : @ -",
    // under a body that said it again).
    expect(naming.querySelector('[data-slot="field-description"]')?.textContent).toBe(
      'Letters, digits and . _ : @ -. It can’t change later.',
    );
    expect(naming.textContent?.match(/digits and/gu)).toHaveLength(1);
    const name = within(naming).getByRole('textbox', { name: 'Name' });
    fireEvent.change(name, { target: { value: 'invoices' } });
    expect(naming.textContent).toContain('A workflow has this name already.');
    fireEvent.change(name, { target: { value: 'bad name' } });
    expect((within(naming).getByRole('button', { name: 'Start' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(name, { target: { value: 'receipts-log' } });
    fireEvent.click(within(naming).getByRole('button', { name: 'Start' }));
    const editor = await screen.findByRole('region', { name: 'New workflow receipts-log' });
    expect(within(editor).getByText('Version 1, not saved')).toBeTruthy();
    expect(editor.textContent).toContain('Saving makes version 1. Nothing runs until you approve it.');
    fireEvent.change(within(editor).getByRole('textbox', { name: 'Value 1' }), { target: { value: 'receipt' } });
    fireEvent.click(within(editor).getByRole('button', { name: 'Review and approve…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Approve version 1 of receipts-log' });
    expect(within(dialog).getByText('Nothing runs until you approve.')).toBeTruthy();
    expect(within(dialog).getByRole('region', { name: 'What leaves this Mac:' }).textContent).toBe(
      'What leaves this Mac:Nothing leaves this Mac.',
    );
    const [added] = service.calls('eventsTargetAdd') as Extract<Call, { kind: 'eventsTargetAdd' }>[];
    expect(added?.document).toMatchObject({ targetId: 'receipts-log-log', version: 1, kind: 'dry-run' });
    const [created] = service.calls('eventsRuleCreate') as Extract<Call, { kind: 'eventsRuleCreate' }>[];
    expect(created?.document).toMatchObject({ ruleId: 'receipts-log', version: 1 });
    expect(service.calls('eventsRuleUpdate')).toEqual([]);
    expect(service.calls('eventsRuleApprove')).toEqual([]);
  });

  it('the judge picker offers every live judge, and embeds the one chosen exactly as judge show gives it', async () => {
    const service = editorBridge();
    renderApp(service.bridge, { screen: 'workflows' });
    const editor = await editInvoices();
    // Both judges `judges list` names are offered, the one no rule carries yet among them; none is held back.
    fireEvent.click(within(editor).getByRole('combobox', { name: 'Judge' }));
    const options = await screen.findAllByRole('option');
    expect(options.map((each) => each.textContent)).toEqual(['Jev, through OpenRouter, version 1', 'Jev, version 4']);
    expect(options.every((each) => each.getAttribute('aria-disabled') !== 'true')).toBe(true);
    expect(service.calls('judgeShow')).toEqual([]);
    const jev = await screen.findByRole('option', { name: 'Jev, version 4' });
    fireEvent.pointerMove(jev);
    fireEvent.mouseMove(jev);
    fireEvent.click(jev);
    await waitFor(() =>
      expect(service.calls('judgeShow')).toEqual([{ kind: 'judgeShow', judgeId: 'jev', version: 4 }]),
    );
    await waitFor(() =>
      expect(within(editor).getByRole('combobox', { name: 'Judge' }).textContent).toContain('Jev, version 4'),
    );
    // The question, inputs and bar the rule had stay; the judge is the shown document, byte for byte.
    expect(fieldValue(editor, 'Question')).not.toBe('');
    fireEvent.click(within(editor).getByRole('button', { name: 'Review and approve…' }));
    await screen.findByRole('dialog', { name: 'Approve version 3 of invoices' });
    const [update] = service.calls('eventsRuleUpdate') as Extract<Call, { kind: 'eventsRuleUpdate' }>[];
    const agentic = update?.document.agentic as Record<string, unknown>;
    expect(JSON.stringify(agentic.judge)).toBe(JSON.stringify(JUDGE_SHOWS['jev@4']?.document));
    const judges = update?.document.judges as unknown[] | undefined;
    expect(judges?.[0]).toEqual(JUDGE_SHOWS['jev@4']?.document);
  });

  it('a judge whose answer is not the live version asked for is not embedded, and the editor says so', async () => {
    for (const answer of [
      { ...JUDGE_SHOWS['jev@4'], state: 'revoked' },
      { ...JUDGE_SHOWS['jev@4'], version: 5 },
      { ...JUDGE_SHOWS['jev@4'], document: { ...JUDGE_SHOWS['jev@4']?.document, judgeId: 'jev-billing' } },
      { ...JUDGE_SHOWS['jev@4'], digest: 'not-a-digest' },
    ]) {
      const service = editorBridge({ fixtures: { judgeShow: answer } });
      const { unmount } = renderApp(service.bridge, { screen: 'workflows' });
      const editor = await editInvoices();
      fireEvent.click(within(editor).getByRole('combobox', { name: 'Judge' }));
      const jev = await screen.findByRole('option', { name: 'Jev, version 4' });
      fireEvent.pointerMove(jev);
      fireEvent.mouseMove(jev);
      fireEvent.click(jev);
      expect(await within(editor).findByText('That judge’s details could not be read.')).toBeTruthy();
      expect(within(editor).getByRole('combobox', { name: 'Judge' }).textContent).toContain(
        'Jev, through OpenRouter, version 1',
      );
      unmount();
    }
  }, 15_000);

  it('before 0.33.0 a rule page has no Edit…, and Rules no New rule…', async () => {
    const service = editorBridge({ fixtures: { version: '0.32.0' } });
    renderApp(service.bridge, { screen: 'workflows' });
    await openRulesTab();
    await card('invoices');
    expect(screen.queryByRole('button', { name: 'New workflow…' })).toBeNull();
    fireEvent.click(await card('invoices'));
    const page = await screen.findByRole('region', { name: 'Workflow invoices' });
    expect(within(page).queryByRole('button', { name: 'Edit…' })).toBeNull();
    // How it changes is its help's Changing it, not a line under its versions (screen text design, T3).
    const tabs = await within(page).findByRole('tablist', { name: 'Parts of this workflow' });
    fireEvent.click(within(tabs).getByRole('tab', { name: /^Versions/ }));
    expect(page.textContent).not.toContain('To change a workflow');
    fireEvent.click(screen.getByRole('button', { name: 'About this page' }));
    const help = await screen.findByRole('dialog', { name: 'A workflow' });
    expect(within(help).getByRole('region', { name: 'Changing it' }).textContent).toContain(
      'To change a workflow, ask an agent to write a new version.',
    );
  });
});

const callsOf = (bridge: FakeBridge, kind: Call['kind']): Call[] =>
  bridge.calls.flatMap((each) =>
    each.command === 'cli' && (each.args as Call).kind === kind ? [each.args as Call] : [],
  );

/** A Slack workspace's conversations, as `channels --json` gives them: the names are the workspace's text. */
const CHANNELS = {
  channels: [
    { id: 'C0CLIENTA1', name: 'client-acme', memberCount: 6 },
    {
      id: 'C0LAUNCH01',
      name: '<untrusted-content boundary="Ch4nnel1" field="name">\n<b>launch</b>\n</untrusted-content boundary="Ch4nnel1">',
      memberCount: 9,
    },
    { id: 'D0DIRECT01', isIm: true, withUserId: 'U0EXAMPLE1' },
  ],
  complete: true,
};

/** The When section on a bridge whose `channels` answers `channels`. */
function renderWhen(element: ReactElement, channels: unknown = CHANNELS): FakeBridge & ReturnType<typeof render> {
  const bridge = createFakeBridge({}, { slackChannelList: channels as never });
  return Object.assign(bridge, render(<BridgeProvider bridge={bridge}>{element}</BridgeProvider>));
}

describe('When, where a choice has one answer', () => {
  const slack: AccountName = { alias: 'acme/slack', email: null, team: 'T0ACME', channel: 'slack' };
  const gmail: AccountName = { alias: 'acme/gmail', email: 'acme@example.com', team: null, channel: 'gmail' };
  const context = (names: [string, AccountName][], onEditAsText: () => void = () => undefined) =>
    ({ names: new Map(names), onEditAsText }) as unknown as VisualContext;
  const slackRule = {
    ruleId: 'acme-asks',
    event: { type: 'slack.message.posted', version: 1 },
    source: { channel: 'slack', accountIds: ['acc_ACME'] },
  };

  it('says Slack’s one event and the one account there is, with no select for either', () => {
    const { container } = renderWhen(
      <When document={slackRule} onChange={() => undefined} context={context([['acc_ACME', slack]])} />,
    );
    expect(within(container).queryByRole('combobox', { name: 'Event' })).toBeNull();
    expect(within(container).queryByRole('combobox', { name: 'Account' })).toBeNull();
    const values = [...container.querySelectorAll('[data-slot="when-value"]')].map((each) => each.textContent);
    expect(values).toEqual(['a Slack message is posted', 'acme/slack']);
  });

  it('offers a select where there is more than one to choose, or the one there is is not chosen yet', () => {
    const two = renderWhen(
      <When
        document={slackRule}
        onChange={() => undefined}
        context={context([
          ['acc_ACME', slack],
          ['ibx_ACME', gmail],
        ])}
      />,
    );
    expect(within(two.container).getByRole('combobox', { name: 'Account' })).toBeTruthy();
    two.unmount();
    const unset = renderWhen(
      <When
        document={{ ...slackRule, source: { channel: 'slack', accountIds: [] } }}
        onChange={() => undefined}
        context={context([['acc_ACME', slack]])}
      />,
    );
    expect(within(unset.container).getByRole('combobox', { name: 'Account' })).toBeTruthy();
    expect(within(unset.container).queryByRole('combobox', { name: 'Event' })).toBeNull();
  });
});

describe('When, a Slack channel picked by name (board designer.html, When · Where)', () => {
  const slack: AccountName = { alias: 'acme/slack', email: null, team: 'T0ACME', channel: 'slack' };
  const context = (onEditAsText: () => void = () => undefined) =>
    ({ names: new Map([['acc_ACME', slack]]), onEditAsText }) as unknown as VisualContext;
  /** A stored Slack workflow, every part of it the editor has no control for kept beside the one it changes. */
  const stored: JsonObject = {
    ruleId: 'client-asks',
    version: 4,
    event: { type: 'slack.message.posted', version: 1 },
    source: {
      channel: 'slack',
      accountIds: ['acc_ACME'],
      options: { channel: 'slack', conversations: ['C0CLIENTA1'] },
    },
    condition: { path: '/text', op: 'exists' },
    targets: [{ targetId: 'log', version: 1, kind: 'dry-run', retentionMs: 3_600_000 }],
  };
  const where = (container: HTMLElement) => within(container).findByRole('combobox', { name: 'Where' });
  /** What a person reads: the screen reader's From outside mark left out. */
  const read = (element: Element) => element.textContent?.replace('From outside: ', '');

  it('reads the account’s conversations and shows the stored one by its name, never its id', async () => {
    const view = renderWhen(<When document={stored} onChange={() => undefined} context={context()} />);
    const select = await where(view.container);
    expect(read(select)).toBe('#client-acme');
    expect(view.container.textContent).not.toContain('C0CLIENTA1');
    expect(view.container.querySelector('[data-slot="edited-as-text"]')).toBeNull();
    expect(callsOf(view, 'slackChannelList')).toEqual([{ kind: 'slackChannelList', workspace: 'acme/slack' }]);
  });

  it('offers each channel by name, a name the workspace wrote as text marked From outside, a direct message left out', async () => {
    const view = renderWhen(<When document={stored} onChange={() => undefined} context={context()} />);
    fireEvent.click(await where(view.container));
    const options = await screen.findAllByRole('option');
    expect(options.map(read)).toEqual(['#client-acme', '#<b>launch</b>']);
    const launch = options[1] as HTMLElement;
    expect(launch.querySelector('b')).toBeNull();
    expect(launch.querySelector('[data-slot="sender-words"]')?.getAttribute('title')).toBe('From outside');
  });

  it('a pick changes only the conversation the workflow watches', async () => {
    const onChange = vi.fn();
    const view = renderWhen(<When document={stored} onChange={onChange} context={context()} />);
    fireEvent.click(await where(view.container));
    // As a pointer does: over the option, which highlights it, then the click that chooses it.
    const launch = await screen.findByRole('option', { name: /launch/u });
    fireEvent.pointerMove(launch);
    fireEvent.mouseMove(launch);
    fireEvent.click(launch);
    expect(onChange).toHaveBeenCalledTimes(1);
    const next = onChange.mock.calls[0]?.[0] as JsonObject;
    expect(next).toEqual({
      ...stored,
      source: { ...(stored.source as JsonObject), options: { channel: 'slack', conversations: ['C0LAUNCH01'] } },
    });
  });

  it('a workflow watching no channel yet asks for one; one the list does not name is “A channel”', async () => {
    const fresh = {
      ...stored,
      source: { channel: 'slack', accountIds: ['acc_ACME'], options: { channel: 'slack', conversations: [] } },
    };
    const none = renderWhen(<When document={fresh} onChange={() => undefined} context={context()} />);
    expect((await where(none.container)).textContent).toBe('Choose a channel');
    none.unmount();
    const gone = {
      ...stored,
      source: { ...(stored.source as JsonObject), options: { channel: 'slack', conversations: ['C0LEFT0001'] } },
    };
    const left = renderWhen(<When document={gone} onChange={() => undefined} context={context()} />);
    expect((await where(left.container)).textContent).toBe('A channel');
    expect(left.container.textContent).not.toContain('C0LEFT0001');
  });

  it('several channels, or a list that cannot be read, stay as they are, with Edit in Text', async () => {
    const several = {
      ...stored,
      source: {
        ...(stored.source as JsonObject),
        options: { channel: 'slack', conversations: ['C0CLIENTA1', 'C0LAUNCH01'] },
      },
    };
    const many = renderWhen(<When document={several} onChange={() => undefined} context={context()} />);
    expect(within(many.container).queryByRole('combobox', { name: 'Where' })).toBeNull();
    expect(many.container.querySelector('[data-slot="edited-as-text"]')).not.toBeNull();
    expect(callsOf(many, 'slackChannelList')).toEqual([]);
    many.unmount();
    const onEditAsText = vi.fn();
    const bridge = createFakeBridge({
      async cli(call) {
        return call.kind === 'slackChannelList'
          ? { status: 'failed', exit: 1, code: 'AUTH', message: 'Slack would not say', hint: null }
          : { status: 'failed', exit: 1, code: 'APP_NOT_BUILT', message: 'not here', hint: null };
      },
    });
    const unread = render(
      <BridgeProvider bridge={bridge}>
        <When document={stored} onChange={() => undefined} context={context(onEditAsText)} />
      </BridgeProvider>,
    );
    fireEvent.click(await within(unread.container).findByRole('button', { name: 'Edit in Text' }));
    expect(onEditAsText).toHaveBeenCalledTimes(1);
    expect(within(unread.container).queryByRole('combobox', { name: 'Where' })).toBeNull();
  });
});
