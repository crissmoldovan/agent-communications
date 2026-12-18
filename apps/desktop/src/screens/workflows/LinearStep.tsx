/**
 * The connection an Add an issue step goes through (design 2026-11-06-workspaces WS5, WS26; boards `WorkflowIssueNone`,
 * `WorkflowIssueOne`, `WorkflowIssueStep`): with none in the workspace it offers to connect one, with one it is chosen, and
 * with several the person chooses, and the choice is written to the target. The step's team then comes from that connection.
 *
 * A stored target that names none keeps its bytes until the person changes it: at approval and at use it resolves by its
 * team (WS26), and opening a step changes nothing. An older event service has no connections, and the step is as it was.
 *
 * With a connection, the issue is mapped from the message field by field (design 2026-11-22-describe-linear §8.1, board
 * `issue`): its team, project, status, priority by rule, labels, assignee, due date, title and description. Opening the
 * step reads its team (`useTeamRead`), so each list is the team's own, and a value the team no longer has is marked on
 * its field ("Gone from ACME", board `stale`). A change of the issue (§8.2, board `change`) moves it to one of the
 * team's started, completed or canceled statuses, grouped, and may set its priority and assignee. Every name Linear's
 * admins chose is shown as outside text; a field written here leaves every other one exactly as it was.
 */
import { Button, Input, Link, Radio, RadioGroup, Select, Toggle } from '@cueplusplus/ui';
import { type ReactNode, useEffect, useState } from 'react';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import type { LinearState } from '../../integrations.ts';
import type { LinearTeamShowV1 } from '../../ipc.ts';
import { useNavigate } from '../../navigation.tsx';
import { copyOf, isObject, type Json, type JsonObject, TESTS } from '../../rule-editor/model.ts';
import { linearView, setLinear } from '../../rule-editor/targets.ts';
import type { LinearConnectionView } from '../../tenants.ts';
import { SETTINGS_COPY } from '../../workflows/copy.ts';
import { type GoneField, goneOf } from '../../workflows/linear-gone.ts';
import { mappedPointers } from '../../workflows/palette.ts';
import { AsText, LinearAction } from '../events/RuleVisual.tsx';
import { ConnectLinearDialog, LINEAR_COPY, useLinearConnections, useLinearSuggestions } from '../tenant/LinearPage.tsx';
import { useTenantView } from '../tenant/TenantProvider.tsx';
import { useTeamRead } from './linear-reads.tsx';
import { TemplateField } from './TemplateField.tsx';

export const LINEAR_STEP_COPY = {
  connection: 'Linear connection',
  none: (where: string) => `There is no Linear connection in ${where}, so this step can’t add an issue.`,
  connectHere: 'Connect one here…',
  only: (where: string) => `Chosen, because it is the only one in ${where}.`,
  choose: (count: number, where: string) => `${count === 2 ? 'Two' : count} are connected in ${where}, so choose one.`,
  chosen: (count: number, where: string) => `${count === 2 ? 'Two' : count} are connected in ${where}.`,
  manage: (where: string) => `Manage ${where}’s Linear connections ›`,
  line: (organization: string) => `Linear workspace ${organization}`,
} as const;

/** The target with this connection named, and any team or labels it can't use taken off. */
function naming(target: JsonObject, connection: LinearConnectionView): JsonObject {
  const next: JsonObject = {
    ...target,
    connection: { id: connection.id, organization: connection.organizationId ?? '' },
  };
  const team = isObject(target.team) && typeof target.team.id === 'string' ? target.team.id : '';
  if (team !== '' && !(connection.teams ?? []).some((each) => each.id === team)) {
    next.team = { id: '', key: '' };
    next.labels = [];
  }
  return next;
}

function namedIn(target: JsonObject): string | null {
  return isObject(target.connection) && typeof target.connection.id === 'string' ? target.connection.id : null;
}

const L = SETTINGS_COPY.linear;

/** This workspace's Linear connections, with their teams; null while they are read, or where the app can't say. */
export function useWorkspaceConnections(tenant: string | null | undefined): LinearConnectionView[] | null {
  const { tenants, supported } = useTenantView();
  const here = supported && tenant != null ? (tenants.find((each) => each.word === tenant) ?? null) : null;
  const { connections } = useLinearConnections({ off: here === null });
  return connections === null || here === null ? null : connections.filter((each) => each.tenant === here.word);
}

/**
 * One of the step's fields (board `issue`): its label, "read from <team>" where its list is the team's, its control, and
 * when its value is gone from Linear, the label in the warning's colour and what is gone under it.
 */
function Part({
  label,
  from,
  gone,
  slot,
  children,
}: {
  label: string;
  from?: string | null;
  gone?: string | null;
  slot: string;
  children: ReactNode;
}) {
  const marked = gone != null;
  return (
    <div
      data-slot={slot}
      data-gone={marked || undefined}
      className="flex flex-col gap-(--cue-space-1) border-border border-t pt-(--cue-space-2)"
    >
      <span className="flex items-center gap-(--cue-space-2) text-(length:--cue-text-label)">
        <span className={`font-medium ${marked ? 'text-warn' : 'text-fg-subtle'}`}>{label}</span>
        {from == null ? null : (
          <span className="ml-auto text-fg-muted">
            <UntrustedText text={from} />
          </span>
        )}
      </span>
      <div className="flex min-w-0 flex-wrap items-center gap-(--cue-space-2)">{children}</div>
      {marked ? (
        <span data-slot="gone" className="text-(length:--cue-text-label) text-warn">
          <UntrustedText text={gone} />
        </span>
      ) : null}
    </div>
  );
}

const named = (value: Json | undefined): { id: string; name: string } | null =>
  isObject(value) && typeof value.id === 'string' && value.id !== ''
    ? { id: value.id, name: typeof value.name === 'string' ? value.name : value.id }
    : null;

/** A copy of `target` with `key` set to `value`, or taken out when `value` is undefined: every other field kept. */
function withSlot(target: JsonObject, key: string, value: Json | undefined): JsonObject {
  const next = copyOf(target);
  if (value === undefined) delete next[key];
  else next[key] = value;
  return next;
}

/** What a gone value says on its field: the value's name for a list of several, else the team it is gone from. */
function goneWords(target: JsonObject, read: LinearTeamShowV1 | null, field: GoneField, key: string): string | null {
  const gone = goneOf(target, read).filter((part) => part.field === field);
  if (gone.length === 0) return null;
  return field === 'labels' ? gone.map((part) => L.goneNamed(part.name, key)).join(' · ') : L.gone(key);
}

/** The read's list, or none while it is not read. */
const listOf = <T,>(read: LinearTeamShowV1 | null, list: (read: LinearTeamShowV1) => T[] | null): T[] =>
  read === null ? [] : (list(read) ?? []);

/** A select's items: the list's, and the value chosen when the list no longer has it (to see it, and choose again). */
function withChosen(items: { value: string; label: string }[], chosen: { id: string; name: string } | null) {
  return chosen === null || items.some((item) => item.value === chosen.id)
    ? items
    : [...items, { value: chosen.id, label: chosen.name }];
}

/** The team's people a step may assign, active ones by name; never an address. */
const people = (read: LinearTeamShowV1 | null) => listOf(read, (got) => got.members).filter((each) => each.active);

const ME = '\u0000me';
const NOBODY = '\u0000nobody';
const LEAVE = '\u0000leave';

/** An assignee as a select's value: me, nobody, or a person by id. */
function assigneeValue(assignee: Json | undefined): string {
  if (assignee === 'me') return ME;
  if (assignee === null) return NOBODY;
  return named(assignee)?.id ?? NOBODY;
}

/** The assignee a select's value writes: `me`, null, or `{ id, name }` with the approved name (§8.1). */
function assigneeOf(value: string, read: LinearTeamShowV1 | null, before: Json | undefined): Json {
  if (value === ME) return 'me';
  if (value === NOBODY) return null;
  const person = people(read).find((each) => each.id === value) ?? named(before);
  return person === null ? null : { id: person.id, name: person.name };
}

/** The days a due date may be after the issue is made, as offered. */
const DUE_DAYS = [1, 2, 3, 5, 7, 14, 30] as const;

/** A leaf condition on a mapped field, as a priority rule's `when` (§8.1): one the rule's row can show. */
function ruleLeaf(when: Json | undefined): { path: string; op: string; value: string } | null {
  if (!isObject(when) || typeof when.path !== 'string' || typeof when.op !== 'string') return null;
  if (!when.path.startsWith('/fields/') || !TESTS.some((test) => test.op === when.op)) return null;
  return { path: when.path, op: when.op, value: typeof when.value === 'string' ? when.value : '' };
}

/** The leaf a rule's row writes: as a condition step's, with the test's own fields (case, subdomains). */
function leafOf(path: string, op: string, value: string): JsonObject {
  if (op === 'exists') return { path, op };
  if (op === 'domainIs') return { path, op, value, includeSubdomains: true };
  return { path, op, value, caseSensitive: false };
}

const priorityItems = L.priorities.map((word, value) => ({ value: String(value), label: word }));

/**
 * Priority (§8.1, board `issue`): at most four rules, each a priority when a kept field says something, checked in
 * order, and what it is otherwise. With no rule and None otherwise, the slot is left out, and Linear's own default holds.
 */
function PriorityRules({
  document,
  target,
  onTarget,
}: {
  document: JsonObject;
  target: JsonObject;
  onTarget: (next: JsonObject) => void;
}) {
  const priority = isObject(target.priority) ? target.priority : null;
  const rules = Array.isArray(priority?.rules) ? priority.rules.filter(isObject) : [];
  const otherwise = typeof priority?.otherwise === 'number' ? priority.otherwise : 0;
  const fields = mappedPointers(document).map((pointer) => `/fields${pointer}`);
  const write = (nextRules: JsonObject[], nextOtherwise: number) =>
    onTarget(
      withSlot(
        target,
        'priority',
        nextRules.length === 0 && nextOtherwise === 0 ? undefined : { rules: nextRules, otherwise: nextOtherwise },
      ),
    );
  const setRule = (at: number, rule: JsonObject) =>
    write(
      rules.map((each, index) => (index === at ? rule : each)),
      otherwise,
    );
  return (
    <div data-slot="priority-rules" className="flex w-full flex-col gap-(--cue-space-1)">
      {rules.map((rule, at) => {
        const n = at + 1;
        const leaf = ruleLeaf(rule.when);
        const value = typeof rule.value === 'number' ? rule.value : 0;
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: a rule is its place in the order the event service checks.
          <div key={at} data-rule={at} className="flex flex-wrap items-center gap-(--cue-space-1)">
            <Select
              aria-label={L.ruleValue(n)}
              size="sm"
              value={String(value)}
              items={priorityItems}
              onValueChange={(chosen) => chosen !== null && setRule(at, { ...rule, value: Number(chosen) })}
            />
            <span className="text-fg-muted">{L.when}</span>
            {leaf === null ? (
              <span className="text-fg-muted">…</span>
            ) : (
              <>
                <Select
                  aria-label={L.ruleField(n)}
                  size="sm"
                  value={leaf.path}
                  items={[...fields, ...(fields.includes(leaf.path) ? [] : [leaf.path])].map((each) => ({
                    value: each,
                    label: each.slice('/fields/'.length).replaceAll('/', '.'),
                  }))}
                  onValueChange={(chosen) =>
                    chosen !== null && setRule(at, { ...rule, when: leafOf(chosen, leaf.op, leaf.value) })
                  }
                />
                <Select
                  aria-label={L.ruleTest(n)}
                  size="sm"
                  value={leaf.op}
                  items={TESTS.map((test) => ({ value: test.op, label: test.words }))}
                  onValueChange={(chosen) =>
                    chosen !== null && setRule(at, { ...rule, when: leafOf(leaf.path, chosen, leaf.value) })
                  }
                />
                {leaf.op === 'exists' ? null : (
                  <Input
                    aria-label={L.ruleWords(n)}
                    className="w-28"
                    value={leaf.value}
                    onValueChange={(words: string) => setRule(at, { ...rule, when: leafOf(leaf.path, leaf.op, words) })}
                  />
                )}
              </>
            )}
            <Button
              size="sm"
              variant="ghost"
              aria-label={L.takeOutRule(n)}
              title={L.takeOutRule(n)}
              onClick={() =>
                write(
                  rules.filter((_, index) => index !== at),
                  otherwise,
                )
              }
            >
              ×
            </Button>
          </div>
        );
      })}
      <div className="flex flex-wrap items-center gap-(--cue-space-1)">
        <Select
          aria-label={L.otherwiseLabel}
          size="sm"
          value={String(otherwise)}
          items={priorityItems}
          onValueChange={(chosen) => chosen !== null && write(rules, Number(chosen))}
        />
        <span className="text-fg-muted">{rules.length === 0 ? '' : L.otherwise}</span>
      </div>
      <Button
        size="sm"
        variant="ghost"
        className="-ml-(--cue-space-2) self-start text-accent"
        disabled={rules.length >= 4}
        onClick={() =>
          write([...rules, { when: leafOf(fields[0] ?? '/fields/text', 'contains', ''), value: 1 }], otherwise)
        }
      >
        {L.addRule}
      </Button>
    </div>
  );
}

/** A label to set or not; one the team no longer has stays, to take off. */
function LabelToggles({
  target,
  read,
  onTarget,
}: {
  target: JsonObject;
  read: LinearTeamShowV1 | null;
  onTarget: (next: JsonObject) => void;
}) {
  const chosen = Array.isArray(target.labels)
    ? target.labels.flatMap((label) => (named(label) === null ? [] : [named(label) as { id: string; name: string }]))
    : [];
  const listed = listOf(read, (got) => got.labels);
  const all = [...listed, ...chosen.filter((label) => !listed.some((each) => each.id === label.id))];
  if (all.length === 0) return <span className="text-fg-muted">{L.noLabels}</span>;
  return (
    <>
      {all.map((label) => (
        <Toggle
          key={label.id}
          size="sm"
          pressed={chosen.some((each) => each.id === label.id)}
          onPressedChange={(pressed: boolean) => {
            const next = pressed ? [...chosen, label] : chosen.filter((each) => each.id !== label.id);
            // As the Linear target keeps them: each once, sorted by id.
            onTarget(
              withSlot(
                target,
                'labels',
                [...next].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).map((each) => ({ ...each })),
              ),
            );
          }}
        >
          <UntrustedText text={label.name} />
        </Toggle>
      ))}
    </>
  );
}

/**
 * Create a Linear issue, mapped from the message (§8.1, board `issue`, `stale`): the team, then its project, status,
 * priority rules, labels, assignee and due date from what the team was read to have, then the title and description.
 */
function LinearIssueSettings({
  document,
  target,
  connection,
  onTarget,
  onEditAsText,
}: {
  document: JsonObject;
  target: JsonObject;
  connection: LinearConnectionView;
  onTarget: (next: JsonObject) => void;
  onEditAsText: () => void;
}) {
  const view = linearView(target);
  const got = useTeamRead(connection.id, view === null || view.teamId === '' ? null : view.teamId);
  if (view === null) return <AsText onEditAsText={onEditAsText} />;
  const read = got?.state === 'read' ? got.read : null;
  const key = view.teamKey;
  const from = read === null || key === '' ? null : L.readFrom(key);
  const teams = connection.teams ?? [];
  const project = named(target.project);
  const state = named(target.state);
  const assignee = target.assignee;
  const due = isObject(target.due) && typeof target.due.afterDays === 'number' ? target.due.afterDays : null;
  return (
    <>
      <Part label={L.team} slot="linear-team">
        <Select
          aria-label={L.team}
          value={view.teamId === '' ? null : view.teamId}
          placeholder={L.team}
          disabled={teams.length === 0}
          items={withChosen(
            teams.map((team) => ({ value: team.id, label: `${team.key} · ${team.name}` })),
            view.teamId === '' ? null : { id: view.teamId, name: view.teamKey || view.teamId },
          )}
          onValueChange={(id) => {
            const team = teams.find((each) => each.id === id);
            if (team === undefined || team.id === view.teamId) return;
            // Another team's lists: its project, status, labels and person go with the old one.
            let next = setLinear(target, { ...view, teamId: team.id, teamKey: team.key, labels: [] });
            for (const slot of ['project', 'state']) next = withSlot(next, slot, undefined);
            if (named(next.assignee) !== null) next = withSlot(next, 'assignee', null);
            onTarget(next);
          }}
        />
      </Part>
      <Part label={L.project} slot="linear-project" from={from} gone={goneWords(target, read, 'project', key)}>
        <Select
          aria-label={L.project}
          value={project?.id ?? ''}
          items={withChosen(
            [
              { value: '', label: L.noProject },
              ...listOf(read, (r) => r.projects).map((each) => ({ value: each.id, label: each.name })),
            ],
            project,
          )}
          onValueChange={(id) => {
            if (id === null) return;
            const chosen = listOf(read, (r) => r.projects).find((each) => each.id === id);
            if (id === '') onTarget(withSlot(target, 'project', undefined));
            else if (chosen !== undefined) onTarget(withSlot(target, 'project', { id: chosen.id, name: chosen.name }));
          }}
        />
      </Part>
      <Part label={L.status} slot="linear-status" from={from} gone={goneWords(target, read, 'state', key)}>
        <Select
          aria-label={L.status}
          value={state?.id ?? ''}
          items={withChosen(
            [
              { value: '', label: L.linearsDefault },
              ...listOf(read, (r) => r.states).map((each) => ({ value: each.id, label: each.name })),
            ],
            state,
          )}
          onValueChange={(id) => {
            if (id === null) return;
            const chosen = listOf(read, (r) => r.states).find((each) => each.id === id);
            if (id === '') onTarget(withSlot(target, 'state', undefined));
            else if (chosen !== undefined)
              onTarget(withSlot(target, 'state', { id: chosen.id, name: chosen.name, type: chosen.type }));
          }}
        />
      </Part>
      <Part label={L.priority} slot="linear-priority">
        <PriorityRules document={document} target={target} onTarget={onTarget} />
      </Part>
      <Part label={L.labels} slot="linear-labels" from={from} gone={goneWords(target, read, 'labels', key)}>
        {view.labels === null ? (
          <AsText onEditAsText={onEditAsText} />
        ) : (
          <LabelToggles target={target} read={read} onTarget={onTarget} />
        )}
      </Part>
      <Part label={L.assignee} slot="linear-assignee" from={from} gone={goneWords(target, read, 'assignee', key)}>
        <Select
          aria-label={L.assignee}
          value={assigneeValue(assignee)}
          items={withChosen(
            [
              { value: ME, label: L.me },
              { value: NOBODY, label: L.nobody },
              ...people(read).map((each) => ({ value: each.id, label: each.name })),
            ],
            named(assignee),
          )}
          onValueChange={(value) =>
            value !== null && onTarget(withSlot(target, 'assignee', assigneeOf(value, read, assignee)))
          }
        />
      </Part>
      <Part label={L.due} slot="linear-due">
        <Select
          aria-label={L.due}
          value={due === null ? '' : String(due)}
          items={[
            { value: '', label: L.noDue },
            ...[...DUE_DAYS, ...(due === null || (DUE_DAYS as readonly number[]).includes(due) ? [] : [due])]
              .sort((a, b) => a - b)
              .map((days) => ({ value: String(days), label: L.dueAfter(days) })),
          ]}
          onValueChange={(value) =>
            value !== null && onTarget(withSlot(target, 'due', value === '' ? undefined : { afterDays: Number(value) }))
          }
        />
      </Part>
      <Part label={L.title} slot="linear-title">
        {view.title?.kind === 'text' ? (
          <TemplateField
            label={L.title}
            document={document}
            value={view.title.text}
            onValue={(text) => onTarget(setLinear(target, { ...view, title: { kind: 'text', text } }))}
          />
        ) : (
          <AsText onEditAsText={onEditAsText} />
        )}
      </Part>
      <Part label={L.description} slot="linear-description">
        {view.description?.kind === 'text' ? (
          <TemplateField
            multiline
            label={L.description}
            document={document}
            value={view.description.text}
            onValue={(text) => onTarget(setLinear(target, { ...view, description: { kind: 'text', text } }))}
          />
        ) : (
          <AsText onEditAsText={onEditAsText} />
        )}
      </Part>
    </>
  );
}

/** The statuses a change may move an issue to (§8.2): started, completed and canceled, grouped, in Linear's order. */
export function changeStateItems(
  read: LinearTeamShowV1 | null,
): { value: string; label: string; disabled?: boolean }[] {
  const states = listOf(read, (got) => got.states);
  return (['started', 'completed', 'canceled'] as const).flatMap((type) => {
    const ofType = states.filter((each) => each.type === type).sort((a, b) => a.position - b.position);
    return ofType.length === 0
      ? []
      : [
          { value: `\u0000${type}`, label: L.states[type], disabled: true },
          ...ofType.map((each) => ({ value: each.id, label: each.name })),
        ];
  });
}

/**
 * Update the issue (§8.2, board `change`): its status from the team's started, completed and canceled ones, its
 * priority and its assignee, each left as it is unless chosen. The issue, the comment and the labels are the step's.
 */
export function LinearChangeSettings({
  target,
  connection,
  onTarget,
}: {
  target: JsonObject;
  /** The connection its issue was made or found through; null where the app can't say, and its lists aren't read. */
  connection: string | null;
  onTarget: (next: JsonObject) => void;
}) {
  const team =
    isObject(target.team) && typeof target.team.id === 'string' && target.team.id !== '' ? target.team.id : null;
  const key = isObject(target.team) && typeof target.team.key === 'string' ? target.team.key : '';
  const got = useTeamRead(connection, team);
  const read = got?.state === 'read' ? got.read : null;
  const from = read === null || key === '' ? null : L.readFrom(key);
  const state = named(target.state);
  return (
    <>
      <Part label={L.status} slot="linear-status" from={from} gone={goneWords(target, read, 'state', key)}>
        <Select
          aria-label={L.status}
          value={state?.id ?? LEAVE}
          items={withChosen([{ value: LEAVE, label: L.leave }, ...changeStateItems(read)], state)}
          onValueChange={(id) => {
            if (id === null) return;
            const chosen = listOf(read, (r) => r.states).find((each) => each.id === id);
            if (id === LEAVE) onTarget(withSlot(target, 'state', undefined));
            else if (chosen !== undefined)
              onTarget(withSlot(target, 'state', { id: chosen.id, name: chosen.name, type: chosen.type }));
          }}
        />
      </Part>
      <Part label={L.assignee} slot="linear-assignee" from={from} gone={goneWords(target, read, 'assignee', key)}>
        <Select
          aria-label={L.assignee}
          value={target.assignee === undefined ? LEAVE : assigneeValue(target.assignee)}
          items={withChosen(
            [
              { value: LEAVE, label: L.leave },
              { value: ME, label: L.me },
              { value: NOBODY, label: L.nobody },
              ...people(read).map((each) => ({ value: each.id, label: each.name })),
            ],
            named(target.assignee),
          )}
          onValueChange={(value) =>
            value !== null &&
            onTarget(
              withSlot(target, 'assignee', value === LEAVE ? undefined : assigneeOf(value, read, target.assignee)),
            )
          }
        />
      </Part>
      <Part label={L.priority} slot="linear-priority">
        <Select
          aria-label={L.priority}
          value={typeof target.priority === 'number' ? String(target.priority) : LEAVE}
          items={[{ value: LEAVE, label: L.leave }, ...priorityItems]}
          onValueChange={(value) =>
            value !== null && onTarget(withSlot(target, 'priority', value === LEAVE ? undefined : Number(value)))
          }
        />
      </Part>
    </>
  );
}

export function LinearStep({
  document,
  target,
  tenant,
  linear,
  onTarget,
  onEditAsText,
}: {
  /** The workflow, which names its title's and description's slots. */
  document: JsonObject;
  target: JsonObject;
  /** The workflow's workspace, as far as the app can say; null where it can't, and the step is as it was. */
  tenant: string | null;
  /** What the one old key sees, for an event service before connections. */
  linear: LinearState | null;
  onTarget: (next: JsonObject) => void;
  onEditAsText: () => void;
}) {
  const navigate = useNavigate();
  const { tenants, supported, choose, openSection } = useTenantView();
  const here = supported && tenant !== null ? (tenants.find((each) => each.word === tenant) ?? null) : null;
  const { connections, reload } = useLinearConnections({ off: here === null });
  const profiles = useLinearSuggestions(here === null ? [] : [here]);
  const { suggests } = profiles;
  const [connecting, setConnecting] = useState(false);
  // An app connection whose renewal Linear refused, approved again here, in place (Linear app connect D8, board
  // `step-needs`).
  const [approving, setApproving] = useState<LinearConnectionView | null>(null);
  const inHere = connections === null || here === null ? null : connections.filter((each) => each.tenant === here.word);
  const named = namedIn(target);
  const chosen = inHere?.find((each) => each.id === named) ?? (inHere?.length === 1 ? inHere[0] : undefined) ?? null;
  const fresh = linearView(target)?.teamId === '';
  const only = inHere?.length === 1 ? (inHere[0] ?? null) : null;
  // The only one, on a new step: written in, as `target add` does (WS26). A stored target is left as it is.
  useEffect(() => {
    if (only !== null && only.organizationId !== null && fresh && named !== only.id) onTarget(naming(target, only));
  }, [only, fresh, named, target, onTarget]);
  if (inHere === null || here === null)
    return (
      <LinearAction
        document={document}
        target={target}
        linear={linear}
        onTarget={onTarget}
        onEditAsText={onEditAsText}
      />
    );
  const where = here.label;
  return (
    <>
      <div data-slot="linear-connection" className="flex flex-col gap-(--cue-space-2)">
        <span id="linear-connection" className="font-medium text-fg">
          {LINEAR_STEP_COPY.connection}
        </span>
        {inHere.length === 0 ? (
          <div data-slot="linear-none" className="flex flex-col items-start gap-(--cue-space-2)">
            <p className="text-fg-muted">
              <UntrustedText text={LINEAR_STEP_COPY.none(where)} />
            </p>
            <Button size="sm" variant="primary" onClick={() => setConnecting(true)}>
              {LINEAR_STEP_COPY.connectHere}
            </Button>
          </div>
        ) : null}
        {only !== null ? (
          <div data-slot="linear-only" className="flex flex-col gap-(--cue-space-1)">
            <span className="font-medium text-fg">
              <UntrustedText text={only.name} />
            </span>
            <span className="text-(length:--cue-text-label) text-fg-muted">
              <UntrustedText text={LINEAR_STEP_COPY.line(only.organization)} />
            </span>
          </div>
        ) : null}
        {inHere.length > 1 ? (
          <div data-slot="linear-choice" className="flex flex-col gap-(--cue-space-2)">
            <span className="text-(length:--cue-text-label) text-fg-muted">
              <UntrustedText
                text={
                  chosen === null
                    ? LINEAR_STEP_COPY.choose(inHere.length, where)
                    : LINEAR_STEP_COPY.chosen(inHere.length, where)
                }
              />
            </span>
            <RadioGroup
              aria-labelledby="linear-connection"
              value={chosen?.id ?? ''}
              onValueChange={(value) => {
                const picked = inHere.find((each) => each.id === value);
                if (picked !== undefined) onTarget(naming(target, picked));
              }}
            >
              {inHere.map((each) => (
                <Radio
                  key={each.id}
                  value={each.id}
                  label={
                    <span className="flex flex-col">
                      <span className="font-medium text-fg">
                        <UntrustedText text={each.name} />
                      </span>
                      <span className="text-(length:--cue-text-label) text-fg-muted">
                        <UntrustedText text={LINEAR_STEP_COPY.line(each.organization)} />
                      </span>
                    </span>
                  }
                />
              ))}
            </RadioGroup>
          </div>
        ) : null}
        {chosen !== null && chosen.authState === 'needs-approval' ? (
          <div data-slot="linear-needs-approval" className="flex flex-col items-start gap-(--cue-space-2)">
            <div
              role="status"
              className="flex w-full flex-col gap-(--cue-space-1) rounded-surface bg-(--cue-warn-soft) px-(--cue-space-3) py-(--cue-space-2)"
            >
              <span className="font-medium text-warn">{LINEAR_COPY.needsApproval}</span>
              <span className="text-fg">
                <UntrustedText text={chosen.name} />
              </span>
            </div>
            <Button size="sm" variant="primary" onClick={() => setApproving(chosen)}>
              {LINEAR_COPY.approveInLinear}
            </Button>
          </div>
        ) : null}
        {/* With none, Connect Linear here is the way on, in place: no link out of the workflow (owner, 2026-11-26).
            The link opens the workflow's own workspace, never the one last shown. */}
        {navigate === null || inHere.length === 0 ? null : (
          <Link
            href="#linear"
            onClick={(event) => {
              event.preventDefault();
              choose({ kind: 'one', word: here.word });
              openSection({ kind: 'linear' });
              navigate({ screen: 'workspace' });
            }}
          >
            <UntrustedText text={LINEAR_STEP_COPY.manage(where)} />
          </Link>
        )}
      </div>
      {chosen === null ? null : (
        <LinearIssueSettings
          document={document}
          target={target}
          connection={chosen}
          onTarget={(next) => {
            // A person's own edit of a stored target names what they see, so a later change can't move it.
            onTarget(namedIn(next) === chosen.id || chosen.organizationId === null ? next : naming(next, chosen));
          }}
          onEditAsText={onEditAsText}
        />
      )}
      {approving === null ? null : (
        <ConnectLinearDialog
          tenants={tenants}
          into={approving.tenant}
          fixed
          again={approving}
          onClose={() => setApproving(null)}
          onConnected={() => {
            setApproving(null);
            void reload();
          }}
        />
      )}
      {connecting ? (
        <ConnectLinearDialog
          tenants={tenants}
          into={here.word}
          fixed
          suggests={suggests}
          profiles={profiles}
          onClose={() => setConnecting(false)}
          onConnected={() => {
            setConnecting(false);
            void reload();
          }}
        />
      ) : null}
    </>
  );
}
