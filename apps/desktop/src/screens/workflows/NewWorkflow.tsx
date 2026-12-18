/**
 * New workflow… and Duplicate… (workflows design §11.2; 0.37 round 4, design 2026-10-30 §1.1; owner feedback
 * 2026-10-30):
 *
 * - **New workflow…**, at the end of the screen's title row, opens the start page at once — "Describe your workflow",
 *   or "Start from scratch instead" for an empty canvas — with no name asked: "Name it later" is the default, and the
 *   name is asked when it is first saved (`NameDialog`). Until then the editor holds it under a stand-in
 *   (`newWorkflowId`), never stored.
 * - **Duplicate…**, in a workflow's More menu, names the copy first — offered as `<name>-copy` — which it keeps for
 *   good, then opens the designer on it.
 *
 * Nothing is stored until the person saves it, and nothing runs until they approve it.
 */
import {
  Button,
  Dialog,
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  Input,
  SegmentedControl,
} from '@cueplusplus/ui';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { ListIconButton } from '../../components/ListHeader.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import { COPY } from '../../copy.ts';
import { isRuleId } from '../../grammar.ts';
import type { DiscoverSeedV1 } from '../../workflows/discover-writeup-types.ts';
import { useTenantView } from '../tenant/TenantProvider.tsx';

export const NEW_WORKFLOW_COPY = {
  newWorkflow: 'New workflow…',
  title: 'New workflow',
  duplicate: 'Duplicate…',
  duplicateTitle: (source: string) => `Duplicate ${source}`,
  duplicateAction: 'Duplicate',
  name: 'Name',
  /** Under the name field: what a name may be. Said once, so the dialog itself says nothing more. */
  nameHint: 'Letters, digits and . _ : @ -. It can’t change later.',
  taken: 'A workflow has this name already.',
  wrong: 'Use letters, digits and . _ : @ - only, starting with a letter or a digit.',
  /** Asked first in All, which acts on nothing (workspaces design §12). */
  whichWorkspace: 'Which workspace is it for?',
  whichBody: 'A workflow can only use what is in its own workspace.',
  go: 'Start',
  /** Asked at the first save of a workflow not named yet. */
  nameTitle: 'Name this workflow',
  save: 'Save',
} as const;

/**
 * Where a new workflow starts: the person's words, an empty canvas, a copy of another, or a finding of Discover workflows
 * (design 2026-11-22 §7): Describe it with the finding's words and its messages as test cases.
 */
export type NewStart = 'words' | 'empty' | { copy: string } | { discover: DiscoverSeedV1 };

/** A stand-in name for a workflow not named yet: `new-workflow`, or `new-workflow-2` and on when that is taken. */
export function newWorkflowId(taken: ReadonlySet<string>): string {
  if (!taken.has('new-workflow')) return 'new-workflow';
  for (let n = 2; ; n += 1) if (!taken.has(`new-workflow-${n}`)) return `new-workflow-${n}`;
}

/** A workflow's name, checked: null when it can be used, or why not, in words. */
function nameProblem(name: string, taken: ReadonlySet<string>): string | null {
  if (name === '') return null;
  if (!isRuleId(name)) return NEW_WORKFLOW_COPY.wrong;
  return taken.has(name) ? NEW_WORKFLOW_COPY.taken : null;
}

/** The name field: what a name may be, and why the one typed can't be used. */
function NameField({
  name,
  onName,
  taken,
}: {
  name: string;
  onName: (name: string) => void;
  taken: ReadonlySet<string>;
}) {
  const problem = nameProblem(name.trim(), taken);
  return (
    <Field name="workflow-name" invalid={problem !== null}>
      <FieldLabel>{NEW_WORKFLOW_COPY.name}</FieldLabel>
      <Input value={name} spellCheck={false} autoComplete="off" onValueChange={(value: string) => onName(value)} />
      <FieldDescription>{NEW_WORKFLOW_COPY.nameHint}</FieldDescription>
      <FieldError issues={problem === null ? [] : [{ message: problem }]} />
    </Field>
  );
}

/**
 * New workflow…, at the end of the screen's title row (owner feedback 2026-10-30). It is for the workspace shown; in All,
 * which acts on nothing, it first asks which (design 2026-11-06-workspaces §12). The answer goes with the open draft, and
 * nothing keeps it: once the draft names an account, that account says (WS18). An older core has no workspaces to ask about.
 */
export function NewWorkflowButton({
  onNew,
  label,
  name,
  variant = 'primary',
  icon = true,
  iconOnly = false,
}: {
  onNew: (tenant?: string) => void;
  /** Its words, where not New workflow… (the list header's "New", an empty page's "Describe it…"). */
  label?: string | undefined;
  /** Its name for a screen reader, where its words are shorter: it holds them (New → New workflow…). */
  name?: string | undefined;
  variant?: 'primary' | 'secondary' | undefined;
  /** The + before its words. */
  icon?: boolean;
  /** A + icon alone, as Discover's, named on hover (a head's; the owner, 2026-11-23: no filled button on a head). */
  iconOnly?: boolean;
}) {
  const { view, tenants, status } = useTenantView();
  const [asking, setAsking] = useState(false);
  const [word, setWord] = useState<string | null>(null);
  const press = () => {
    if (status !== 'ready') onNew();
    else if (view.kind === 'one') onNew(view.word);
    else if (tenants.length === 1) onNew(tenants[0]?.word);
    else setAsking(true);
  };
  return (
    <>
      {iconOnly ? (
        <ListIconButton label={name ?? label ?? NEW_WORKFLOW_COPY.newWorkflow} icon={Plus} onClick={press} />
      ) : (
        <Button
          size="sm"
          variant={variant}
          {...(icon ? { icon: Plus } : {})}
          {...(name === undefined ? {} : { 'aria-label': name })}
          onClick={press}
        >
          {label ?? NEW_WORKFLOW_COPY.newWorkflow}
        </Button>
      )}
      <Dialog.Root open={asking} onOpenChange={setAsking}>
        <Dialog.Content width="sm" showCloseButton={false}>
          <Dialog.Title>{NEW_WORKFLOW_COPY.whichWorkspace}</Dialog.Title>
          <Dialog.Description>{NEW_WORKFLOW_COPY.whichBody}</Dialog.Description>
          <SegmentedControl
            indicator
            aria-label={NEW_WORKFLOW_COPY.whichWorkspace}
            size="sm"
            items={tenants.map((tenant) => ({
              value: tenant.word,
              label: <UntrustedText text={tenant.label} />,
            }))}
            value={word ?? ''}
            onValueChange={setWord}
          />
          <Dialog.Footer>
            <Button variant="ghost" onClick={() => setAsking(false)}>
              {COPY.cancel}
            </Button>
            <Button
              variant="primary"
              disabled={word === null}
              onClick={() => {
                setAsking(false);
                if (word !== null) onNew(word);
              }}
            >
              {NEW_WORKFLOW_COPY.go}
            </Button>
          </Dialog.Footer>
        </Dialog.Content>
      </Dialog.Root>
    </>
  );
}

/** The copy's name offered first: `<name>-copy`, or `<name>-copy-2` and on when that is taken. */
export function copyName(source: string, taken: ReadonlySet<string>): string {
  const first = `${source}-copy`;
  if (!taken.has(first) && isRuleId(first)) return first;
  for (let n = 2; n < 1000; n += 1) {
    const next = `${source}-copy-${n}`;
    if (!taken.has(next) && isRuleId(next)) return next;
  }
  return '';
}

/**
 * Duplicate…, from a workflow's More menu (owner feedback 2026-10-30, in place of Copy a workflow… on the page): the
 * copy's name, offered as `<name>-copy`, which it keeps for good; then the designer opens on the copy. Open while
 * `source` names a workflow.
 */
export function DuplicateWorkflow({
  source,
  taken,
  onClose,
  onStart,
}: {
  source: string | null;
  taken: ReadonlySet<string>;
  onClose: () => void;
  /** The copy's name, and the workflow it copies. */
  onStart: (ruleId: string, from: NewStart) => void;
}) {
  const [name, setName] = useState('');
  const [was, setWas] = useState<string | null>(null);
  // Each time it opens, it starts from the name offered for that workflow.
  if (source !== was) {
    setWas(source);
    if (source !== null) setName(copyName(source, taken));
  }
  const id = name.trim();
  const ready = source !== null && id !== '' && nameProblem(id, taken) === null;
  const C = NEW_WORKFLOW_COPY;
  return (
    <Dialog.Root open={source !== null} onOpenChange={(next) => (next ? undefined : onClose())}>
      <Dialog.Content width="sm" showCloseButton={false}>
        <Dialog.Title>{source === null ? C.duplicate : C.duplicateTitle(source)}</Dialog.Title>
        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault();
            if (!ready || source === null) return;
            onClose();
            onStart(id, { copy: source });
          }}
        >
          <NameField name={name} onName={setName} taken={taken} />
          <Dialog.Footer>
            <Button variant="ghost" onClick={onClose}>
              {COPY.cancel}
            </Button>
            <Button type="submit" variant="primary" disabled={!ready}>
              {C.duplicateAction}
            </Button>
          </Dialog.Footer>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  );
}

/**
 * The name asked at a workflow's first save, when it has none yet (round 4 §1.1): offered as the draft calls itself
 * when that name can be used. Save names it and goes on with the save; Cancel saves nothing.
 */
export function NameDialog({
  open,
  suggested,
  taken,
  onName,
}: {
  open: boolean;
  suggested: string;
  taken: ReadonlySet<string>;
  /** The name chosen, or null for Cancel. */
  onName: (name: string | null) => void;
}) {
  const [name, setName] = useState(suggested);
  const [was, setWas] = useState(open);
  // Each time it opens, it starts from the name suggested then.
  if (open !== was) {
    setWas(open);
    if (open) setName(suggested);
  }
  const id = name.trim();
  const ready = id !== '' && nameProblem(id, taken) === null;
  return (
    <Dialog.Root open={open} onOpenChange={(next) => (next ? undefined : onName(null))}>
      <Dialog.Content width="sm" showCloseButton={false}>
        <Dialog.Title>{NEW_WORKFLOW_COPY.nameTitle}</Dialog.Title>
        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault();
            if (ready) onName(id);
          }}
        >
          <NameField name={name} onName={setName} taken={taken} />
          <Dialog.Footer>
            <Button variant="ghost" onClick={() => onName(null)}>
              {COPY.cancel}
            </Button>
            <Button type="submit" variant="primary" disabled={!ready}>
              {NEW_WORKFLOW_COPY.save}
            </Button>
          </Dialog.Footer>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  );
}
