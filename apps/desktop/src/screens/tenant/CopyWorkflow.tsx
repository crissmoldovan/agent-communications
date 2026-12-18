/**
 * Copy to another workspace… (design 2026-11-06-workspaces WS23): a workflow never moves, as its workspace is its trigger
 * account's, and a copy opens the editor on an unsaved draft for another workspace. Nothing is stored until the person saves
 * it, with an account of that workspace, and the first workflow runs on until they remove it.
 */
import { Button, Dialog } from '@cueplusplus/ui';
import { useState } from 'react';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import { COPY } from '../../copy.ts';
import type { TenantViewV1 } from '../../tenants.ts';

export const COPY_WORKFLOW_COPY = {
  menu: 'Copy to another workspace…',
  title: (source: string) => `Copy ${source} to another workspace`,
  bodyFrom: (from: string) => `This makes a draft there. The workflow in ${from} stays as it is.`,
  body: 'This makes a draft there. The workflow stays as it is.',
  to: 'Copy it to',
  leftOutFrom: (from: string) =>
    `Steps that use ${from}’s accounts or projects are left for you to fill in. The draft can’t run until you approve it.`,
  leftOut:
    'Steps that use its accounts or projects are left for you to fill in. The draft can’t run until you approve it.',
  action: (to: string) => `Make a draft in ${to}`,
  needsAccount: (to: string) => `Choose an account of ${to} for this draft before saving it.`,
  draftFor: (to: string) => `A draft for ${to}. Only its accounts are offered here.`,
  // What the copy blanked (WS23's `leftOut`): by where it was and what kind of id, never the id itself.
  leftOutList: (items: string) => `Left out for you to fill in: ${items}.`,
  leftOutKinds: {
    account: 'an account',
    'slack-conversation': 'a Slack conversation',
    'slack-person': 'a Slack person',
    'whatsapp-chat': 'a WhatsApp chat',
  } as Readonly<Record<string, string>>,
  leftOutIn: (what: string, where: string) => `${what} in ${where}`,
  leftOutWhere: { condition: 'which messages it takes', mapping: 'what it keeps', workflow: 'the workflow' },
} as const;

/**
 * What a copy left out, in a line (WS23): each blanked value by the kind of id it was and where it sat, a step by its name,
 * so the person knows what to fill in before Save. Empty when nothing was blanked.
 */
export function leftOutWords(
  leftOut: readonly { at: string; kind: string }[],
  nameOf: (stepId: string) => string,
): string | null {
  if (leftOut.length === 0) return null;
  const C = COPY_WORKFLOW_COPY;
  const decoded = (part: string) => part.replaceAll('~1', '/').replaceAll('~0', '~');
  const places = leftOut.map(({ at, kind }) => {
    const [, first, second, step] = at.split('/');
    const where =
      first === 'condition'
        ? C.leftOutWhere.condition
        : first === 'mapping'
          ? C.leftOutWhere.mapping
          : first === 'flow' && second === 'steps' && step !== undefined
            ? nameOf(decoded(step))
            : C.leftOutWhere.workflow;
    return C.leftOutIn(C.leftOutKinds[kind] ?? kind, where);
  });
  const unique = [...new Set(places)];
  const listed = unique.length <= 1 ? (unique[0] ?? '') : `${unique.slice(0, -1).join(', ')} and ${unique.at(-1)}`;
  return C.leftOutList(listed);
}

/** The one workspace these accounts belong to, among those listed; null when they span two or are none's. */
export function workspaceOfAccounts(
  tenants: readonly TenantViewV1[],
  accountIds: readonly string[],
): TenantViewV1 | null {
  const of = new Set(
    accountIds.map((id) => tenants.find((each) => each.accounts.some((account) => account.id === id))),
  );
  if (of.size !== 1) return null;
  const [only] = of;
  return only ?? null;
}

export function CopyWorkflow({
  source,
  from,
  tenants,
  onClose,
  onDraft,
}: {
  /** The workflow copied; null when the dialog is closed. */
  source: string | null;
  /** The workspace it is in, when it says one. */
  from: TenantViewV1 | null;
  tenants: readonly TenantViewV1[];
  onClose: () => void;
  /** The workspace the draft is for. */
  onDraft: (word: string) => void;
}) {
  const others = tenants.filter((each) => each.word !== from?.word);
  const [chosen, setChosen] = useState<string | null>(null);
  const to = others.find((each) => each.word === chosen) ?? others[0] ?? null;
  const C = COPY_WORKFLOW_COPY;
  return (
    <Dialog.Root open={source !== null} onOpenChange={(next) => (next ? undefined : onClose())}>
      <Dialog.Content width="sm" showCloseButton={false}>
        <Dialog.Title>{source === null ? C.menu : C.title(source)}</Dialog.Title>
        <Dialog.Description>{from === null ? C.body : C.bodyFrom(from.label)}</Dialog.Description>
        {/* With one other workspace there is nothing to choose: the button names it (N14). */}
        {others.length < 2 ? null : (
          <div role="radiogroup" aria-label={C.to} className="flex flex-wrap gap-(--cue-space-2)">
            {others.map((each) => (
              <Button
                key={each.word}
                role="radio"
                aria-checked={to?.word === each.word}
                variant={to?.word === each.word ? 'primary' : 'secondary'}
                size="sm"
                onClick={() => setChosen(each.word)}
              >
                <UntrustedText text={each.label} />
              </Button>
            ))}
          </div>
        )}
        <p className="text-fg-muted">{from === null ? C.leftOut : C.leftOutFrom(from.label)}</p>
        <Dialog.Footer>
          <Button variant="ghost" onClick={onClose}>
            {COPY.cancel}
          </Button>
          <Button
            variant="primary"
            disabled={to === null}
            onClick={() => {
              if (to === null) return;
              onClose();
              onDraft(to.word);
            }}
          >
            {C.action(to?.label ?? '')}
          </Button>
        </Dialog.Footer>
      </Dialog.Content>
    </Dialog.Root>
  );
}
