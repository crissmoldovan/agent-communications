/**
 * An account's details (design 2026-11-10-account-names, board `AccountIdentity`'s "An account's details"): a click on
 * its name opens them in a side sheet. Who it is signed in as, and how; its name for agents, which renaming never
 * changes; when it was checked; and Rename…, inline, with the way back to who it is once it is renamed.
 *
 * Renaming is the person's own (A4): core's `account name`, which the app runs as the person and an agent has no tool
 * for. It passes who the account is now, so the name never follows the account to another identity (A3).
 */
import { Button, Field, FieldError, FieldLabel, Input, Link, Sheet } from '@cueplusplus/ui';
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { useBridge } from '../../bridge-context.tsx';
import { Fact, Facts } from '../../components/Facts.tsx';
import type { RowMenuItem } from '../../components/RowMenu.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import { type Call, errorMessage } from '../../ipc.ts';
import { TenantTile } from '../tenant/TenantRow.tsx';
import { type AccountNamesValue, useAccountNames } from './account-names.tsx';
import {
  type AccountFacts,
  checkedWords,
  labelProblem,
  passableIdentity,
  resetWords,
  type ShownName,
  shownName,
  signedInLines,
} from './shown-name.ts';

export const DETAILS_COPY = {
  title: 'Details',
  close: 'Close',
  details: 'Details',
  rename: 'Rename…',
  save: 'Save',
  cancel: 'Cancel',
  nameLabel: 'Name shown for this account',
  nameForAgents: 'Name for agents',
  nameForAgentsNote: 'What agents and the Terminal command call it. Renaming doesn’t change it.',
  checked: 'Checked',
  notChecked: 'Not yet',
  detailsFor: (name: string) => `Details for ${name}`,
  renamed: (name: string, agent: string) => `Renamed to ${name}. Agents still call it ${agent}.`,
  namedAgain: (name: string, agent: string) => `Named ${name} again. Agents still call it ${agent}.`,
  needsUpdate: 'Renaming comes with the next Agent Comms update.',
  notDone: 'That didn’t go through, so its name is as it was.',
} as const;

/** The account a sheet is about: who it is, its tile, its name for agents, and when it was last read. */
export interface DetailsTarget {
  facts: AccountFacts;
  tile: string;
  /** Its name for agents: `cue/gmail`, a connection's id, an AI account's word. */
  agentName: string;
  checkedAt: Date | null;
}

/**
 * An account's shown name, its name as a row shows it (pressing it opens the details), the row menu's Details and
 * Rename…, and the sheet itself, while it is open.
 */
export function useAccountDetails(target: DetailsTarget): {
  shown: ShownName;
  nameButton: ReactNode;
  menu: RowMenuItem[];
  open: (edit: boolean) => void;
  sheet: ReactNode;
} {
  const names = useAccountNames();
  const shown = shownName(target.facts, names.entries);
  const [opened, setOpened] = useState<{ edit: boolean } | null>(null);
  const open = (edit: boolean) => setOpened({ edit: edit && names.canRename });
  const nameButton = (
    <Link
      variant="plain"
      render={<button type="button" />}
      onClick={() => open(false)}
      aria-label={DETAILS_COPY.detailsFor(shown.name)}
      data-shown-name=""
      className="max-w-full truncate text-left font-medium text-fg"
    >
      <UntrustedText text={shown.name} />
    </Link>
  );
  const menu: RowMenuItem[] = [
    { label: DETAILS_COPY.details, onSelect: () => open(false) },
    ...(names.canRename ? [{ label: DETAILS_COPY.rename, onSelect: () => open(true) }] : []),
  ];
  const sheet =
    opened === null ? null : (
      <DetailsSheet
        target={target}
        shown={shown}
        names={names}
        startEditing={opened.edit}
        onClose={() => setOpened(null)}
      />
    );
  return { shown, nameButton, menu, open, sheet };
}

function DetailsSheet({
  target,
  shown,
  names,
  startEditing,
  onClose,
}: {
  target: DetailsTarget;
  shown: ShownName;
  names: AccountNamesValue;
  startEditing: boolean;
  onClose: () => void;
}) {
  const bridge = useBridge();
  const [editing, setEditing] = useState(startEditing);
  const [value, setValue] = useState(shown.name);
  const [issue, setIssue] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!editing) return;
    field.current?.focus();
    field.current?.select();
  }, [editing]);
  const { kind, id } = target.facts;

  /** Runs a change to the name; says what went wrong, or reads the names again. */
  const run = async (call: Call): Promise<boolean> => {
    setBusy(true);
    setProblem(null);
    setSaid(null);
    try {
      const result = await bridge.cli(call);
      if (result.status === 'ok') {
        await names.reload();
        return true;
      }
      setProblem(
        result.status === 'failed' ? [result.message, result.hint].filter(Boolean).join(' ') : DETAILS_COPY.notDone,
      );
      return false;
    } catch (error) {
      setProblem(errorMessage(error));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const reset = async () => {
    if (await run({ kind: 'accountNameReset', accountKind: kind, id })) {
      setEditing(false);
      setSaid(DETAILS_COPY.namedAgain(shown.defaultName, target.agentName));
    }
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    const label = value.trim();
    const wrong = labelProblem(label);
    setIssue(wrong);
    if (wrong !== null) return;
    if (label === shown.name) {
      setEditing(false);
      return;
    }
    // Its own identity as its name is no name of the person's: it goes back to who it is.
    if (label === shown.defaultName) {
      if (shown.renamed) await reset();
      else setEditing(false);
      return;
    }
    const identity = passableIdentity(shown.identity);
    const call: Call = {
      kind: 'accountName',
      accountKind: kind,
      id,
      label,
      ...(identity === null ? {} : { identity }),
    };
    if (await run(call)) {
      setEditing(false);
      setSaid(DETAILS_COPY.renamed(label, target.agentName));
    }
  };

  const lines = signedInLines(target.facts);
  return (
    <Sheet.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Sheet.Content side="right" closeLabel={DETAILS_COPY.close}>
        <Sheet.Title>{DETAILS_COPY.title}</Sheet.Title>
        <div className="flex items-start gap-(--cue-space-3)" data-slot="account-details">
          <TenantTile>{target.tile}</TenantTile>
          <div className="flex min-w-0 flex-1 flex-col gap-(--cue-space-1)">
            {editing ? (
              <form
                noValidate
                onSubmit={(event) => void save(event)}
                className="flex flex-wrap items-start gap-(--cue-space-2)"
              >
                <Field name="shown-name" invalid={issue !== null} className="min-w-44 flex-1">
                  <FieldLabel className="sr-only">{DETAILS_COPY.nameLabel}</FieldLabel>
                  <Input
                    ref={field}
                    size="sm"
                    value={value}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(event) => {
                      setValue(event.target.value);
                      setIssue(null);
                    }}
                  />
                  <FieldError issues={issue === null ? [] : [{ message: issue }]} />
                </Field>
                <Button type="submit" size="sm" variant="primary" loading={busy}>
                  {DETAILS_COPY.save}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    setEditing(false);
                    setIssue(null);
                    setValue(shown.name);
                  }}
                >
                  {DETAILS_COPY.cancel}
                </Button>
              </form>
            ) : (
              <span className="break-words font-semibold text-(length:--cue-text-title) text-fg">
                <UntrustedText text={shown.name} />
              </span>
            )}
            <span className="break-words text-(length:--cue-text-label) text-fg-muted">
              <UntrustedText text={shown.sub} />
            </span>
          </div>
          {editing || !names.canRename ? null : (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setValue(shown.name);
                setSaid(null);
                setEditing(true);
              }}
            >
              {DETAILS_COPY.rename}
            </Button>
          )}
        </div>
        <Facts>
          {lines.map((line) => (
            <Fact key={line.term} name={line.term}>
              <UntrustedText text={line.value} />
            </Fact>
          ))}
          <Fact name={DETAILS_COPY.nameForAgents}>
            <span className="flex flex-col gap-(--cue-space-1)">
              <span className="font-mono">
                <UntrustedText text={target.agentName} />
              </span>
              <span className="text-(length:--cue-text-label) text-fg-muted">{DETAILS_COPY.nameForAgentsNote}</span>
            </span>
          </Fact>
          <Fact name={DETAILS_COPY.checked}>
            {target.checkedAt === null ? DETAILS_COPY.notChecked : checkedWords(target.checkedAt)}
          </Fact>
        </Facts>
        {names.needsUpdate ? <p className="text-fg-muted">{DETAILS_COPY.needsUpdate}</p> : null}
        {said === null ? null : (
          <p role="status" className="text-fg-muted">
            <UntrustedText text={said} />
          </p>
        )}
        {problem === null ? null : (
          <p role="alert" className="text-danger">
            <UntrustedText text={problem} />
          </p>
        )}
        {shown.renamed && names.canRename && !editing ? (
          <Sheet.Footer>
            <Button variant="secondary" loading={busy} onClick={() => void reset()}>
              {resetWords(shown)}
            </Button>
          </Sheet.Footer>
        ) : null}
      </Sheet.Content>
    </Sheet.Root>
  );
}
