/**
 * The settings of what is selected on the canvas (workflows design §11.3, the prototype's settings panel): a step's
 * own controls, one part per kind, its label, its Events (one tick per Appendix W event, all off), where it comes
 * from and goes on to, what the checks found, and Remove; a gate box's, the rule editor's own controls for when it
 * starts, which messages, its judge and what it keeps (`RuleVisual`); and with nothing selected, the workflow's.
 *
 * Each control writes back only the field it is for (`applyStep`); a field with no control here is left exactly as it
 * was, with one quiet Edit in Text (`AsText`). A deliver step's settings edit its target, so Save makes that target a new
 * version (`save.ts`). Everything the workflow's author wrote is shown in a field or as text, never as markup.
 */
import {
  Button,
  Chip,
  Field,
  FieldError,
  FieldLabel,
  IconButton,
  Input,
  Inspector,
  Link,
  SegmentedControl,
  Select,
  Switch,
  Textarea,
  Toggle,
} from '@cueplusplus/ui';
import { X } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import type { AccountNames } from '../../account-aliases.ts';
import { useBridge } from '../../bridge-context.tsx';
import { InfoPopover } from '../../components/InfoPopover.tsx';
import { LoadingLine } from '../../components/Loading.tsx';
import { RowMenu } from '../../components/RowMenu.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import type { LinearState } from '../../integrations.ts';
import { useNavigate } from '../../navigation.tsx';
import { copyOf, isObject, type Json, type JsonObject, TESTS, targetsIn } from '../../rule-editor/model.ts';
import { aiEnabledIn } from '../../tenants.ts';
import {
  applyConnect,
  applyDelete,
  applyDisconnect,
  applyStep,
  BRANCHES,
  connectRefusal,
  flowOfDocument,
  GATE,
  gateParts,
  OUT,
  partsText,
  stepOutcomeWords,
  stepSentence,
  stepTitle,
  targetOf,
} from '../../workflows/canvas.ts';
import { type DesignerProblem, editsOutsideRunWorktree, needsClaudeStream } from '../../workflows/checks.ts';
import type { WorkflowCaseInputV1 } from '../../workflows/conversation-types.ts';
import { CONNECT_COPY, SETTINGS_COPY as COPY, GATE_TITLES, outcomeWords, STEP_TITLES } from '../../workflows/copy.ts';
import {
  type FlowStep,
  isEventSegment,
  outcomesOf,
  STANDARD_STEP_EVENTS,
  STEP_KINDS,
  type StepKind,
  TEAM_CANDIDATES_MAX,
  teamOutcome,
} from '../../workflows/flow.ts';
import { mappedPointers, WAIT_DEFAULTS } from '../../workflows/palette.ts';
import {
  DAY,
  eventNames,
  HOUR,
  MINUTE,
  setEventNames,
  spanWords,
  tickEvent,
  ticksOf,
} from '../../workflows/settings.ts';
import { type ProjectV1, readProjects } from '../../workflows/types.ts';
import {
  routeCandidateOf,
  stepName,
  takeOutOfRoute,
  workInProjectFolder,
  worktreeRoute,
  worktreesOnFolders,
} from '../../workflows/wall-fixes.ts';
import {
  AsText,
  DryRunAction,
  Judge,
  type JudgeChoice,
  Kept,
  QueueAction,
  type VisualContext,
  When,
  Which,
} from '../events/RuleVisual.tsx';
import { FolderOffer } from '../tenant/FolderOffer.tsx';
import { useAiAccountList } from '../tenant/use-ai-accounts.ts';
import { EventTicks, tickedOf } from './EventTicks.tsx';
import { LinearPreview } from './LinearPreview.tsx';
import { LinearChangeSettings, LinearStep, useWorkspaceConnections } from './LinearStep.tsx';
import { REFUSED_COPY } from './Refused.tsx';
import { StepWords } from './StepWords.tsx';
import { stepIcon } from './step-look.tsx';
import { TemplateField } from './TemplateField.tsx';
import { WorkflowSettings } from './WorkflowSettings.tsx';

/** What a step's settings know beside the document. */
export interface SettingsContext {
  readonly names: AccountNames;
  /** An account list that may name more is still being read. */
  readonly namesLoading?: boolean;
  readonly judges: readonly JudgeChoice[];
  /** The judges are still being read: until they are, none is said to be missing. */
  readonly judgesLoading?: boolean;
  /** A judge's whole document, read with `judge show` when it is not yet; null when it cannot be read. */
  readonly readJudge: (choice: JudgeChoice) => Promise<JsonObject | null>;
  readonly linear: LinearState | null;
  /** The workflow's workspace, as far as the app can say: an Add an issue step's connections are that workspace's. */
  readonly tenant?: string | null;
  readonly webhooks: readonly JsonObject[];
  /** The rule editor's own context, for the gate's boxes. */
  readonly visual: VisualContext;
  readonly onEditAsText: () => void;
  /**
   * Claude Stream is off (design 2026-11-19-no-claude-stream-for-now §4): a delivery into a session found by its folder is
   * not offered the sessions it would type into. Native sessions (design 2026-11-21 §5) took the rest over: a wait on a
   * session's turn or its coming free, and a delivery to the session the steps found, are offered as ever.
   */
  readonly streamOff?: boolean;
  /**
   * The workflow's kept real examples (design 2026-11-22-describe-linear §9): a Linear step's settings show the issue one
   * would make. None given, none is shown.
   */
  readonly examples?: readonly WorkflowCaseInputV1[];
}

type Change = (step: JsonObject) => JsonObject;

const SPANS = [15 * MINUTE, 30 * MINUTE, HOUR, 2 * HOUR, 4 * HOUR, 12 * HOUR, DAY, 3 * DAY] as const;

function SpanSelect({ label, value, onValue }: { label: string; value: number; onValue: (ms: number) => void }) {
  const offered = SPANS.some((each) => each === value) ? [...SPANS] : [...SPANS, value].sort((a, b) => a - b);
  return (
    <Select
      aria-label={label}
      value={String(value)}
      items={offered.map((each) => ({ value: String(each), label: spanWords(each) }))}
      onValueChange={(chosen) => chosen !== null && onValue(Number(chosen))}
    />
  );
}

/**
 * A label and its control, stacked, as the prototype's settings draw them; with `info`, its ⓘ beside the label, and
 * `invalid`, the label in the warning's colour, as a field that needs fixing is marked (board `native-sessions.html`).
 */
function Row({
  label,
  children,
  info,
  invalid = false,
}: {
  label: string;
  children: ReactNode;
  info?: ReactNode;
  invalid?: boolean;
}) {
  return (
    <div
      data-invalid={invalid || undefined}
      className="flex flex-col gap-(--cue-space-1) border-border border-t pt-(--cue-space-2)"
    >
      <span
        className={`flex items-center gap-(--cue-space-1) font-medium text-(length:--cue-text-label) ${invalid ? 'text-warn' : 'text-fg-subtle'}`}
      >
        {label}
        {info}
      </span>
      <div className="flex min-w-0 flex-wrap items-center gap-(--cue-space-2)">{children}</div>
    </div>
  );
}

/** Every step of the flow, by id. */
function stepsOf(document: JsonObject): [string, JsonObject][] {
  const steps = flowOfDocument(document).flow.steps as unknown as Record<string, Json>;
  return Object.entries(steps ?? {}).flatMap(([id, step]) =>
    isObject(step) ? [[id, step] as [string, JsonObject]] : [],
  );
}

/** The ids of the steps of `kinds`, or of the deliver steps whose target is of `targetKind`. */
function idsOf(document: JsonObject, take: (step: JsonObject) => boolean): string[] {
  return stepsOf(document)
    .filter(([, step]) => take(step))
    .map(([id]) => id);
}

/** A choice among some steps, each by its title (W1: never its id), and where two share one, what it does after it. */
function StepChoice({
  label,
  ids,
  value,
  onValue,
  document,
}: {
  label: string;
  ids: readonly string[];
  value: string;
  onValue: (id: string) => void;
  document: JsonObject;
}) {
  const steps = Object.fromEntries(stepsOf(document));
  const titleOf = (id: string) => (steps[id] === undefined ? id : stepTitle(document, steps[id]));
  const all = [...ids, ...(value !== '' && !ids.includes(value) ? [value] : [])];
  const items = all.map((id) => {
    const title = titleOf(id);
    const twice = all.filter((each) => titleOf(each) === title).length > 1;
    return { value: id, label: twice ? `${title} — ${partsText(stepSentence(document, id))}` : title };
  });
  return (
    <Select
      aria-label={label}
      value={value === '' ? null : value}
      placeholder={label}
      disabled={items.length === 0}
      items={items}
      onValueChange={(id) => id !== null && onValue(id)}
    />
  );
}

/** The mapped fields as a condition reads them (`/fields/…`), from the workflow's mapping. */
const fieldsOf = (document: JsonObject) => mappedPointers(document).map((pointer) => `/fields${pointer}`);

function ConditionPart({ step, document, change, onEditAsText }: PartProps) {
  const when = isObject(step.when) ? step.when : {};
  const leaf = typeof when.path === 'string' && typeof when.op === 'string' && when.path.startsWith('/fields/');
  if (!leaf || !TESTS.some((test) => test.op === when.op)) return <AsText onEditAsText={onEditAsText} />;
  const fields = fieldsOf(document);
  const path = when.path as string;
  const op = when.op as string;
  const items = [...fields, ...(fields.includes(path) ? [] : [path])].map((each) => ({
    value: each,
    label: each.slice('/fields/'.length).replaceAll('/', '.'),
  }));
  const set = (next: JsonObject) => change((before) => ({ ...before, when: next }));
  const valued = op !== 'exists' && op !== 'in' && op !== 'gt' && op !== 'gte' && op !== 'lt' && op !== 'lte';
  return (
    <>
      <Row label={COPY.condition.field}>
        <Select
          aria-label={COPY.condition.field}
          value={path}
          items={items}
          onValueChange={(chosen) => chosen !== null && set({ ...when, path: chosen })}
        />
        <Select
          aria-label={COPY.condition.test}
          value={op}
          items={TESTS.map((test) => ({ value: test.op, label: test.words }))}
          onValueChange={(chosen) =>
            chosen !== null &&
            set(
              chosen === 'exists'
                ? { path, op: chosen }
                : chosen === 'domainIs'
                  ? {
                      path,
                      op: chosen,
                      value: typeof when.value === 'string' ? when.value : '',
                      includeSubdomains: true,
                    }
                  : { path, op: chosen, value: typeof when.value === 'string' ? when.value : '', caseSensitive: false },
            )
          }
        />
      </Row>
      {valued ? (
        <Row label={COPY.condition.value}>
          <Input
            aria-label={COPY.condition.value}
            className="min-w-40 flex-1"
            value={typeof when.value === 'string' ? when.value : String(when.value ?? '')}
            onValueChange={(value: string) => set({ ...when, value })}
          />
        </Row>
      ) : null}
    </>
  );
}

/** A judge's settings, as a judge step's `ask` or a route's `judge` holds them. */
function AskPart({
  ask,
  document,
  context,
  onAsk,
}: {
  ask: JsonObject;
  document: JsonObject;
  context: SettingsContext;
  onAsk: (ask: JsonObject) => void;
}) {
  const [reading, setReading] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const judge = isObject(ask.judge) ? ask.judge : null;
  const chosen = judge === null ? null : `${String(judge.judgeId)}@${String(judge.version)}`;
  const items = context.judges.map((each) => ({
    value: `${each.judgeId}@${each.version}`,
    label: `${each.judgeId}, version ${each.version}`,
  }));
  const inputs = Array.isArray(ask.inputs) ? ask.inputs.filter((each): each is string => typeof each === 'string') : [];
  const threshold = typeof ask.threshold === 'number' ? ask.threshold : 0.7;
  return (
    <>
      <Row label={COPY.judge.judge}>
        {items.length === 0 && context.judgesLoading === true ? (
          <LoadingLine wide />
        ) : items.length === 0 ? (
          <span className="text-fg-muted">{COPY.judge.noJudges}</span>
        ) : (
          <Select
            aria-label={COPY.judge.judge}
            value={chosen}
            placeholder={COPY.judge.none}
            disabled={reading}
            items={[
              ...items,
              ...(chosen !== null && !items.some((item) => item.value === chosen)
                ? [{ value: chosen, label: chosen }]
                : []),
            ]}
            onValueChange={async (key) => {
              const choice = context.judges.find((each) => `${each.judgeId}@${each.version}` === key);
              if (choice === undefined) return;
              setReading(true);
              setProblem(null);
              const read = await context.readJudge(choice).finally(() => setReading(false));
              if (read === null) setProblem('That judge’s details could not be read.');
              else onAsk({ ...ask, judge: read });
            }}
          />
        )}
        {problem === null ? null : <span className="text-danger">{problem}</span>}
      </Row>
      <Row label={COPY.judge.question}>
        <Textarea
          aria-label={COPY.judge.question}
          className="w-full"
          rows={2}
          value={typeof ask.question === 'string' ? ask.question : ''}
          onChange={(event) => onAsk({ ...ask, question: event.target.value })}
        />
      </Row>
      <Row label={COPY.judge.looksAt}>
        {mappedPointers(document).map((pointer) => (
          <Toggle
            key={pointer}
            size="sm"
            pressed={inputs.includes(pointer)}
            onPressedChange={(pressed: boolean) =>
              onAsk({ ...ask, inputs: pressed ? [...inputs, pointer] : inputs.filter((each) => each !== pointer) })
            }
          >
            {pointer.slice(1).replaceAll('/', '.')}
          </Toggle>
        ))}
      </Row>
      <Row label={COPY.judge.yesAt}>
        <Input
          aria-label={COPY.judge.yesAt}
          className="w-20"
          inputMode="decimal"
          value={String(threshold)}
          onValueChange={(value: string) => {
            const number = Number(value);
            if (/^(?:0(?:\.\d{1,2})?|1(?:\.0{1,2})?)$/u.test(value) && number >= 0 && number <= 1)
              onAsk({ ...ask, threshold: number });
          }}
        />
      </Row>
      <Row label={COPY.judge.unsure}>
        <SegmentedControl
          indicator
          aria-label={COPY.judge.unsure}
          size="sm"
          value={ask.onUncertain === 'hold' ? 'hold' : 'no-match'}
          items={[
            { value: 'no-match', label: COPY.judge.unsureWords['no-match'] },
            { value: 'hold', label: COPY.judge.unsureWords.hold },
          ]}
          onValueChange={(value) => onAsk({ ...ask, onUncertain: value })}
        />
      </Row>
    </>
  );
}

function JudgePart({ step, document, change, context }: PartProps) {
  const ask = isObject(step.ask) ? step.ask : {};
  return (
    <AskPart
      ask={ask}
      document={document}
      context={context}
      onAsk={(next) => change((before) => ({ ...before, ask: next }))}
    />
  );
}

/**
 * The projects the event service knows (`projects list`), read when a route's settings open: `loading` until it answers,
 * null when it can't be read.
 */
function useProjects(): ProjectV1[] | null | 'loading' {
  const bridge = useBridge();
  const [projects, setProjects] = useState<ProjectV1[] | null | 'loading'>('loading');
  useEffect(() => {
    let live = true;
    void bridge
      .cli({ kind: 'eventsProjectsList' })
      .then((result) => {
        if (!live) return;
        if (result.status !== 'ok') {
          setProjects(null);
          return;
        }
        try {
          setProjects(readProjects(result.data).projects);
        } catch {
          setProjects(null);
        }
      })
      .catch(() => {
        if (live) setProjects(null);
      });
    return () => {
      live = false;
    };
  }, [bridge]);
  return projects;
}

function RoutePart({ step, document, change, context }: PartProps) {
  const listed = useProjects();
  const candidates = Array.isArray(step.candidates) ? step.candidates.filter(isObject) : [];
  const chosen = new Set(candidates.map((candidate) => candidate.projectId));
  const by = Array.isArray(step.by) ? step.by.join(' ') : 'hints';
  // A project of the workflow's own workspace (WS19): the wall refuses another's. One chosen already stays, to take out.
  const projects =
    listed === null || listed === 'loading'
      ? null
      : listed.filter(
          (project) =>
            context.tenant == null ||
            project.tenant === undefined ||
            project.tenant === context.tenant ||
            chosen.has(project.projectId),
        );
  // Its checkouts, or a folder project's folders (WS38): a candidate with no folder would leave nothing to work in.
  const candidate = (project: ProjectV1): JsonObject => routeCandidateOf(project);
  return (
    <>
      <Row label={COPY.route.projects}>
        {listed === 'loading' ? (
          <LoadingLine wide />
        ) : projects === null ? (
          // A list that could not be read says so: never that there is no project.
          <span role="alert" className="text-danger">
            {COPY.route.projectsUnreadable}
          </span>
        ) : projects.length === 0 ? (
          <span className="text-fg-muted">{COPY.route.noProjects}</span>
        ) : (
          projects.map((project) => (
            <Toggle
              key={project.projectId}
              size="sm"
              pressed={chosen.has(project.projectId)}
              onPressedChange={(pressed: boolean) =>
                change((before) => ({
                  ...before,
                  candidates: pressed
                    ? [...candidates, candidate(project)]
                    : candidates.filter((each) => each.projectId !== project.projectId),
                }))
              }
            >
              <UntrustedText text={project.name} />
            </Toggle>
          ))
        )}
      </Row>
      <Row label={COPY.route.by}>
        <SegmentedControl
          indicator
          aria-label={COPY.route.by}
          size="sm"
          value={by}
          items={(['hints', 'hints judge', 'judge'] as const).map((value) => ({
            value,
            label: COPY.route.byWords[value],
          }))}
          onValueChange={(value) =>
            change((before) => {
              const next: JsonObject = { ...before, by: value.split(' ') };
              if (value === 'hints') delete next.judge;
              else if (!isObject(next.judge)) next.judge = stepDefaultsAsk(document);
              return next;
            })
          }
        />
      </Row>
      {by === 'hints' ? null : (
        <AskPart
          ask={isObject(step.judge) ? step.judge : {}}
          document={document}
          context={context}
          onAsk={(judge) => change((before) => ({ ...before, judge }))}
        />
      )}
    </>
  );
}

/**
 * Which team? (design 2026-11-22-describe-linear §6.1, board `team`): the teams it chooses among, each by its key and its
 * connection with the person's own words for what it is for — all its judge is asked about, never a Linear name — then
 * the judge. A team added gets its outcome from its key (`teamOutcome`), so each has its own arrow; taken out, its
 * arrow goes with it. The teams are this workspace's connections' allowed ones, at most eight.
 */
function TeamPart({ step, document, change, context }: PartProps) {
  const connections = useWorkspaceConnections(context.tenant);
  const candidates = Array.isArray(step.candidates) ? step.candidates.filter(isObject) : [];
  const teamOf = (candidate: JsonObject) => (isObject(candidate.team) ? candidate.team : {});
  const connectionOf = (candidate: JsonObject) => (isObject(candidate.connection) ? candidate.connection : {});
  const connectionName = (id: Json | undefined) =>
    connections?.find((each) => each.id === id)?.name ?? (typeof id === 'string' ? id : '');
  const offered = (connections ?? []).flatMap((connection) =>
    (connection.teams ?? [])
      .filter((team) => !candidates.some((candidate) => teamOf(candidate).id === team.id))
      .map((team) => ({ connection, team })),
  );
  const add = (value: string | null) => {
    const found = offered.find(({ connection, team }) => `${connection.id}/${team.id}` === value);
    if (found === undefined) return;
    change((before) => {
      const list = Array.isArray(before.candidates) ? before.candidates.filter(isObject) : [];
      if (list.length >= TEAM_CANDIDATES_MAX) return before;
      const outcome = teamOutcome(found.team.key, new Set(list.map((each) => String(each.outcome))));
      return {
        ...before,
        candidates: [
          ...list,
          {
            outcome,
            connection: { id: found.connection.id, organization: found.connection.organizationId ?? '' },
            team: { id: found.team.id, key: found.team.key },
            about: '',
          },
        ],
      };
    });
  };
  const takeOut = (outcome: string) =>
    change((before) => {
      const next: JsonObject = isObject(before.next) ? { ...before.next } : {};
      delete next[outcome];
      const list = Array.isArray(before.candidates) ? before.candidates.filter(isObject) : [];
      return { ...before, candidates: list.filter((each) => each.outcome !== outcome), next };
    });
  const setAbout = (outcome: string, about: string) =>
    change((before) => ({
      ...before,
      candidates: (Array.isArray(before.candidates) ? before.candidates.filter(isObject) : []).map((each) =>
        each.outcome === outcome ? { ...each, about } : each,
      ),
    }));
  return (
    <>
      <Row label={COPY.team.teams}>
        <div data-slot="team-candidates" className="flex w-full min-w-0 flex-col gap-(--cue-space-2)">
          {candidates.map((candidate) => {
            const outcome = String(candidate.outcome);
            const key = String(teamOf(candidate).key ?? '');
            return (
              <div
                key={outcome}
                data-team={key}
                data-outcome={outcome}
                className="flex flex-col gap-(--cue-space-1) rounded-control border border-border bg-bg p-(--cue-space-2)"
              >
                <div className="flex min-w-0 items-center gap-(--cue-space-2)">
                  <span className="min-w-0 flex-1 truncate font-medium text-fg">
                    <UntrustedText text={COPY.team.teamOf(key, connectionName(connectionOf(candidate).id))} />
                  </span>
                  <IconButton
                    size="sm"
                    variant="ghost"
                    icon={X}
                    aria-label={COPY.team.takeOut(key)}
                    title={COPY.team.takeOut(key)}
                    onClick={() => takeOut(outcome)}
                  />
                </div>
                <Input
                  aria-label={COPY.team.about(key)}
                  value={typeof candidate.about === 'string' ? candidate.about : ''}
                  onValueChange={(about: string) => setAbout(outcome, about)}
                />
              </div>
            );
          })}
          {connections === null ? (
            <LoadingLine wide />
          ) : offered.length === 0 ? (
            candidates.length === 0 ? (
              <span className="text-fg-muted">{COPY.team.noTeams}</span>
            ) : null
          ) : (
            <Select
              aria-label={COPY.team.add}
              value={null}
              placeholder={COPY.team.add}
              disabled={candidates.length >= TEAM_CANDIDATES_MAX}
              items={offered.map(({ connection, team }) => ({
                value: `${connection.id}/${team.id}`,
                label: COPY.team.teamOf(team.key, connection.name),
              }))}
              onValueChange={add}
            />
          )}
        </div>
      </Row>
      <AskPart
        ask={isObject(step.judge) ? step.judge : {}}
        document={document}
        context={context}
        onAsk={(judge) => change((before) => ({ ...before, judge }))}
      />
    </>
  );
}

/**
 * Find the thread's issue (§6.2, board `later`): the Linear connection and team it looks in, of this workspace, and how
 * far back an issue an earlier run made for this conversation is taken: 1 to 90 days.
 */
function FindIssuePart({ step, change, context }: PartProps) {
  const connections = useWorkspaceConnections(context.tenant);
  const place = isObject(step.in) ? step.in : {};
  const connection = isObject(place.connection) ? place.connection : {};
  const team = isObject(place.team) ? place.team : {};
  const chosen =
    typeof connection.id === 'string' && connection.id !== '' && typeof team.id === 'string' && team.id !== ''
      ? `${connection.id}/${team.id}`
      : null;
  const teams = (connections ?? []).flatMap((each) =>
    (each.teams ?? []).map((one) => ({ connection: each, team: one, value: `${each.id}/${one.id}` })),
  );
  const items = teams.map(({ connection: each, team: one, value }) => ({
    value,
    label: COPY.team.teamOf(one.key, each.name),
  }));
  if (chosen !== null && !items.some((item) => item.value === chosen))
    items.push({ value: chosen, label: String(team.key ?? team.id) });
  const days = typeof step.withinDays === 'number' ? step.withinDays : 90;
  const offered = [1, 7, 14, 30, 60, 90];
  return (
    <>
      <Row label={COPY.findIssue.linear}>
        <Select
          aria-label={COPY.findIssue.linear}
          value={chosen}
          placeholder={COPY.findIssue.choose}
          disabled={items.length === 0}
          items={items}
          onValueChange={(value) => {
            const found = teams.find((each) => each.value === value);
            if (found === undefined) return;
            change((before) => ({
              ...before,
              in: {
                connection: { id: found.connection.id, organization: found.connection.organizationId ?? '' },
                team: { id: found.team.id, key: found.team.key },
              },
            }));
          }}
        />
      </Row>
      <Row label={COPY.findIssue.within}>
        <Select
          aria-label={COPY.findIssue.within}
          value={String(days)}
          items={[...offered, ...(offered.includes(days) ? [] : [days])]
            .sort((a, b) => a - b)
            .map((each) => ({ value: String(each), label: COPY.findIssue.days(each) }))}
          onValueChange={(value) => value !== null && change((before) => ({ ...before, withinDays: Number(value) }))}
        />
      </Row>
    </>
  );
}

/** A new judge's settings for a route that asks one: the judge step's defaults, looking at what the workflow keeps. */
function stepDefaultsAsk(document: JsonObject): JsonObject {
  return {
    question: '',
    inputs: mappedPointers(document),
    threshold: 0.7,
    onUncertain: 'no-match',
    callsPerRollingHour: 60,
    inputTokensPerRolling30Days: 1_000_000,
    concurrency: 1,
    maxInputTokens: 2000,
    maxOutputTokens: 64,
  };
}

type PlaceKind = 'project' | 'worktree' | 'folder' | 'lane' | 'thread';

/**
 * Where a session is found or started, as one choice (board `native-sessions.html`, `#step`, `#find`): the project each
 * Which project? step chose, the worktree each Make a worktree step made, and for Find a session a folder, a lane or this
 * conversation too. A Start a session works only in a project or a worktree this run makes (design 2026-11-21 §2): a
 * folder or a lane it already names is shown, never offered.
 */
function PlacePart({ step, document, change, finds, context }: PartProps & { finds: boolean }) {
  const place = isObject(step.in) ? step.in : {};
  const kind = (Object.keys(place)[0] ?? 'project') as PlaceKind;
  const value = (key: string) => (typeof place[key] === 'string' ? (place[key] as string) : '');
  const titles = new Map(otherSteps(document, null).map((each) => [each.value, each.label]));
  const byStep = (of: 'project' | 'worktree', ids: readonly string[]) => {
    const words = of === 'project' ? COPY.place.inProject : COPY.place.inWorktree;
    const fallback = STEP_TITLES[of === 'project' ? 'route' : 'worktree'];
    const all = [...ids, ...(kind === of && !ids.includes(value(of)) ? [value(of)] : [])];
    // With no such step yet, the one choice it would be: chosen, it names none until one is added.
    return (all.length === 0 ? [''] : all).map((id) => ({
      value: `${of}:${id}`,
      label: words(id === '' ? fallback : (titles.get(id) ?? id)),
    }));
  };
  const others: PlaceKind[] = finds ? ['folder', 'lane', 'thread'] : kind === 'folder' || kind === 'lane' ? [kind] : [];
  const items = [
    ...byStep(
      'project',
      idsOf(document, (each) => each.kind === 'route'),
    ),
    ...byStep(
      'worktree',
      idsOf(document, (each) => each.kind === 'worktree'),
    ),
    ...others.map((each) => ({ value: each, label: COPY.place.words[each] })),
  ];
  const chosen = kind === 'project' || kind === 'worktree' ? `${kind}:${value(kind)}` : kind;
  const provider = step.provider === 'codex' ? 'codex' : 'claude';
  const setPlace = (next: JsonObject) =>
    change((before) => ({ ...before, in: next, ...(Object.hasOwn(next, 'thread') ? { provider: 'claude' } : {}) }));
  return (
    <>
      <Row
        label={COPY.place.where}
        info={
          finds ? undefined : (
            <InfoPopover term={COPY.place.whereInfo.term} sentences={COPY.place.whereInfo.sentences} />
          )
        }
      >
        {/* One choice, never a strip that scrolls sideways (board `designer.html`). */}
        <Select
          aria-label={COPY.place.where}
          value={chosen}
          items={items}
          onValueChange={(picked) => {
            if (picked === null || picked === chosen) return;
            const [of, id = ''] = picked.split(/:(.*)/su);
            if (of === 'thread') setPlace({ thread: true });
            else if (of === 'project' || of === 'worktree') setPlace({ [of]: id });
            else setPlace({ [of as string]: '' });
          }}
        />
      </Row>
      {kind === 'folder' || kind === 'lane' ? (
        <Row label={COPY.place[kind]}>
          <Input
            aria-label={COPY.place[kind]}
            className="min-w-40 flex-1"
            spellCheck={false}
            value={value(kind)}
            onValueChange={(text: string) => setPlace({ [kind]: text })}
          />
          {kind === 'folder' ? (
            // What the folder is to the workflow's workspace, and what to do about it, right here (WS33).
            <div className="w-full">
              <FolderOffer
                folder={value('folder')}
                tenant={context.tenant ?? null}
                onUseFolder={(folder) => setPlace({ folder })}
              />
            </div>
          ) : null}
        </Row>
      ) : kind === 'thread' ? (
        <p className="text-(length:--cue-text-label) text-fg-muted">{COPY.place.threadBody}</p>
      ) : null}
      <Row label={COPY.place.with}>
        {/* Claude Code, the one choice in 0.37 (design 2026-11-21 §9.1): Codex is shown only where a step names it. */}
        <Select
          aria-label={COPY.place.with}
          value={provider}
          items={[
            { value: 'claude', label: COPY.place.providers.claude },
            ...(provider === 'codex' ? [{ value: 'codex', label: COPY.place.providers.codex, disabled: true }] : []),
          ]}
          onValueChange={(picked) => picked === 'claude' && change((before) => ({ ...before, provider: 'claude' }))}
        />
      </Row>
    </>
  );
}

function FindPart(props: PartProps) {
  const { step, change } = props;
  return (
    <>
      <PlacePart {...props} finds />
      <Row label={COPY.place.onlyIdle}>
        <Switch
          aria-label={COPY.place.onlyIdle}
          checked={step.only === 'idle'}
          onCheckedChange={(on: boolean) =>
            change((before) => {
              const next = { ...before };
              if (on) next.only = 'idle';
              else delete next.only;
              return next;
            })
          }
        />
      </Row>
    </>
  );
}

/**
 * The AI account a started session runs on (design 2026-11-21 §9.1): Claude, with who it is signed in as once this run
 * of the app has asked, AI accounts › beside it, and Not enabled here when the workflow's workspace may not use it.
 */
function RunsOn({ tenant }: { tenant: string | null }) {
  const navigate = useNavigate();
  const { accounts } = useAiAccountList({ check: 'once' });
  const claude = accounts?.find((account) => account.id === 'claude');
  const identity = claude?.identity ?? null;
  const email = identity !== null && 'email' in identity ? identity.email : null;
  const off = claude !== undefined && tenant !== null && !aiEnabledIn(claude, tenant);
  return (
    <Row label={COPY.place.runsOn}>
      <span data-slot="runs-on" className="min-w-0 truncate text-fg">
        <UntrustedText text={email === null ? COPY.place.claude : `${COPY.place.claude} · ${email}`} />
      </span>
      {off ? (
        <Chip tone="warn" data-slot="runs-on-off">
          {COPY.place.notEnabled}
        </Chip>
      ) : null}
      {navigate === null ? null : (
        <Link
          href="#ai-accounts"
          className="ml-auto text-(length:--cue-text-label)"
          onClick={(event) => {
            event.preventDefault();
            navigate({ screen: 'ai-accounts' });
          }}
        >
          {COPY.place.aiAccounts}
        </Link>
      )}
    </Row>
  );
}

/** The modes in the board's order: what it may do on its own, least first. */
const MODES = ['plan', 'manual', 'acceptEdits'] as const;

function StartPart(props: PartProps) {
  const { step, change, context } = props;
  // Edit files where no Make a worktree step of this run made the worktree (W6): the field is marked, and the step's
  // To fix says so, which keeps Save off (`#step-fix`).
  const wrong = editsOutsideRunWorktree(step);
  return (
    <>
      <PlacePart {...props} finds={false} />
      <RunsOn tenant={context.tenant ?? null} />
      <Row
        label={COPY.place.mode}
        invalid={wrong}
        info={
          <InfoPopover
            term={COPY.place.mayInfo.term}
            label={COPY.place.mayInfo.label}
            sentences={COPY.place.mayInfo.sentences}
          />
        }
      >
        <SegmentedControl
          indicator
          aria-label={COPY.place.mode}
          aria-invalid={wrong || undefined}
          size="sm"
          {...(wrong ? { className: 'border-warn' } : {})}
          value={typeof step.mode === 'string' ? step.mode : 'manual'}
          items={MODES.map((value) => ({ value, label: COPY.place.modes[value] }))}
          onValueChange={(mode) => change((before) => ({ ...before, mode }))}
        />
      </Row>
    </>
  );
}

/**
 * A worktree needs a GitHub checkout (WS38): a worktree step whose route can choose a plain folder is refused at approval,
 * so the step says so first, in Task 5.1's words, with both ways out.
 */
function WorktreeOnFolder({ stepId, document, onDocument }: Pick<PartProps, 'stepId' | 'document' | 'onDocument'>) {
  const projects = useProjects();
  if (projects === null) {
    // A list that could not be read says so: never that its route chooses no plain folder.
    const routed = worktreeRoute(document, stepId);
    return routed === null ? null : (
      <p data-slot="worktree-unchecked" role="status" className="text-fg-muted">
        <UntrustedText text={REFUSED_COPY.worktreeUnchecked(stepName(document, routed.routeId))} />
      </p>
    );
  }
  const found =
    worktreesOnFolders(document, projects === 'loading' ? [] : projects).find((each) => each.worktreeId === stepId) ??
    null;
  if (found === null) return null;
  const route = stepName(document, found.routeId);
  const names = found.folders.map((each) => each.name);
  const named = names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
  return (
    <div
      data-slot="worktree-on-folder"
      className="flex flex-col gap-(--cue-space-2) rounded-control bg-warn-subtle p-(--cue-space-3)"
    >
      <p className="text-fg">
        <UntrustedText text={REFUSED_COPY.worktree(route, named)} />
      </p>
      <div className="flex flex-wrap gap-(--cue-space-2)">
        <Button
          size="sm"
          variant="primary"
          onClick={() =>
            onDocument(
              takeOutOfRoute(
                document,
                found.routeId,
                found.folders.map((each) => each.projectId),
              ),
            )
          }
        >
          <UntrustedText text={REFUSED_COPY.takeOut(named, route)} />
        </Button>
        <Button size="sm" variant="secondary" onClick={() => onDocument(workInProjectFolder(document, stepId))}>
          {REFUSED_COPY.projectFolderInstead}
        </Button>
      </div>
    </div>
  );
}

function WorktreePart({ step, stepId, document, change, onDocument }: PartProps) {
  const routes = idsOf(document, (each) => each.kind === 'route');
  const base = isObject(step.base) && typeof step.base.branch === 'string' ? step.base.branch : null;
  return (
    <>
      <WorktreeOnFolder stepId={stepId} document={document} onDocument={onDocument} />
      <Row label={COPY.worktree.project}>
        <StepChoice
          document={document}
          label={COPY.worktree.project}
          ids={routes}
          value={typeof step.project === 'string' ? step.project : ''}
          onValue={(project) => change((before) => ({ ...before, project }))}
        />
      </Row>
      <Row label={COPY.worktree.branch}>
        <Input
          aria-label={COPY.worktree.branch}
          className="min-w-40 flex-1 font-mono"
          spellCheck={false}
          value={typeof step.branch === 'string' ? step.branch : ''}
          onValueChange={(branch: string) => change((before) => ({ ...before, branch }))}
        />
      </Row>
      <Row label={COPY.worktree.from}>
        <Input
          aria-label={COPY.worktree.from}
          placeholder={COPY.worktree.fromDefault}
          className="min-w-40 flex-1 font-mono"
          spellCheck={false}
          value={base ?? ''}
          onValueChange={(branch: string) =>
            change((before) => ({ ...before, base: branch.trim() === '' ? 'default' : { branch: branch.trim() } }))
          }
        />
      </Row>
      <Row label={COPY.worktree.cleanup}>
        <SegmentedControl
          indicator
          aria-label={COPY.worktree.cleanup}
          size="sm"
          value={step.cleanup === 'remove-if-clean' ? 'remove-if-clean' : 'keep'}
          items={(['keep', 'remove-if-clean'] as const).map((value) => ({
            value,
            label: COPY.worktree.cleanupWords[value],
          }))}
          onValueChange={(cleanup) => change((before) => ({ ...before, cleanup }))}
        />
      </Row>
    </>
  );
}

/**
 * The connection a change's team is read through: its own, else its issue's — the create step's target's, or the find's.
 */
function changeConnection(document: JsonObject, target: JsonObject, issue: string | null): string | null {
  const own = isObject(target.connection) && typeof target.connection.id === 'string' ? target.connection.id : null;
  if (own !== null && own !== '') return own;
  const source = issue === null ? undefined : stepsOf(document).find(([id]) => id === issue)?.[1];
  const from = source?.kind === 'find-issue' ? source.in : source === undefined ? null : targetOf(document, source);
  const connection = isObject(from) && isObject(from.connection) ? from.connection.id : null;
  return typeof connection === 'string' && connection !== '' ? connection : null;
}

/** The document with the target step `stepId` delivers to changed by `onTarget`; its version is Save's to make. */
function changeTargetOf(document: JsonObject, step: JsonObject, next: JsonObject): JsonObject {
  const target = targetOf(document, step);
  if (target === null) return document;
  return {
    ...document,
    targets: targetsIn(document).map((each) => (each === target ? next : each)),
  };
}

function DeliverPart({ stepId, step, document, change, onDocument, context }: PartProps) {
  const target = targetOf(document, step);
  const kind = typeof target?.kind === 'string' ? target.kind : null;
  const onTarget = (next: JsonObject) => onDocument(changeTargetOf(document, step, next));
  const webhooks = context.webhooks;
  const sessions = idsOf(document, (each) => each.kind === 'find-session' || each.kind === 'start-session').filter(
    (id) => id !== stepId,
  );
  // The issue a change acts on (§6.2): one a Create an issue of this run made, or one Find the thread's issue found.
  const issues = idsOf(
    document,
    (each) => each.kind === 'find-issue' || (each.kind === 'deliver' && targetOf(document, each)?.kind === 'linear'),
  );
  const steps = Object.fromEntries(stepsOf(document));
  const to = isObject(step.to) ? step.to : {};
  const toSession = Array.isArray(to.session)
    ? to.session.filter((each): each is string => typeof each === 'string')
    : [];
  const report = Array.isArray(step.report)
    ? step.report.filter((each): each is string => typeof each === 'string')
    : [];
  if (target === null) {
    if (webhooks.length === 0) return <p className="text-fg-muted">{COPY.deliver.noWebhooks}</p>;
    return (
      <Row label={COPY.deliver.webhook}>
        <Select
          aria-label={COPY.deliver.webhook}
          value={null}
          placeholder={COPY.deliver.noTarget}
          items={webhooks.map((each) => ({
            value: `${String(each.targetId)}@${String(each.version)}`,
            label: `${String(each.targetId)}, version ${String(each.version)}`,
          }))}
          onValueChange={(key) => {
            const chosen = webhooks.find((each) => `${String(each.targetId)}@${String(each.version)}` === key);
            if (chosen === undefined) return;
            const known = targetsIn(document).some(
              (each) => each.targetId === chosen.targetId && each.version === chosen.version,
            );
            const withTarget = known ? document : { ...document, targets: [...targetsIn(document), copyOf(chosen)] };
            onDocument(
              applyStep(withTarget, stepId, (before) => ({
                ...before,
                target: { targetId: chosen.targetId as string, version: chosen.version as number },
              })),
            );
          }}
        />
      </Row>
    );
  }
  return (
    <>
      {/* Its target's id and version are not shown (W1): what it does is said by its fields, and Review lists it. */}
      {kind === 'queue' ? (
        <QueueAction target={target} onTarget={onTarget} />
      ) : kind === 'dry-run' ? (
        <DryRunAction target={target} onTarget={onTarget} />
      ) : kind === 'linear' ? (
        <>
          <LinearStep
            document={document}
            target={target}
            tenant={context.tenant ?? null}
            linear={context.linear}
            onTarget={onTarget}
            onEditAsText={context.onEditAsText}
          />
          <LinearPreview document={document} stepId={stepId} examples={context.examples ?? []} />
        </>
      ) : kind === 'session' && context.streamOff === true && needsClaudeStream(document, step) ? (
        // Off, nothing is typed into a session found by its folder (§4): its sessions and what it reports are not
        // offered; the step is marked Needs Claude Stream, and its text stays as it was.
        <AsText onEditAsText={context.onEditAsText} />
      ) : kind === 'session' ? (
        <>
          <Row label={COPY.deliver.sessions}>
            {sessions.map((id) => (
              <Toggle
                key={id}
                size="sm"
                pressed={toSession.includes(id)}
                onPressedChange={(pressed: boolean) =>
                  change((before) => {
                    const next = pressed ? [...toSession, id] : toSession.filter((each) => each !== id);
                    const changed: JsonObject = { ...before };
                    if (next.length === 0) delete changed.to;
                    else changed.to = { session: next };
                    return changed;
                  })
                }
              >
                {id}
              </Toggle>
            ))}
          </Row>
          <Row label={COPY.deliver.report}>
            {(['done', 'needs-the-person', 'not-mine', 'blocked'] as const).map((word) => (
              <Toggle
                key={word}
                size="sm"
                pressed={report.includes(word)}
                onPressedChange={(pressed: boolean) =>
                  change((before) => {
                    const next = pressed ? [...report, word] : report.filter((each) => each !== word);
                    const changed: JsonObject = { ...before };
                    if (next.length === 0) delete changed.report;
                    else changed.report = [...next].sort();
                    return changed;
                  })
                }
              >
                {COPY.deliver.reportWords[word]}
              </Toggle>
            ))}
          </Row>
          <AsText onEditAsText={context.onEditAsText} />
        </>
      ) : kind === 'linear-change' ? (
        <>
          <Row label={COPY.linear.issue}>
            <Select
              aria-label={COPY.linear.issue}
              value={typeof to.issue === 'string' && to.issue !== '' ? to.issue : null}
              placeholder={COPY.linear.issue}
              disabled={issues.length === 0}
              items={issues.map((id) => {
                const title = steps[id] === undefined ? id : stepTitle(document, steps[id]);
                return {
                  value: id,
                  label: steps[id]?.kind === 'find-issue' ? COPY.linear.found(title) : title,
                };
              })}
              onValueChange={(issue) => {
                if (issue === null) return;
                // The change acts in the team its issue is in, through the same connection (§6.2's pairing).
                const source = steps[issue];
                const from =
                  source?.kind === 'find-issue'
                    ? isObject(source.in)
                      ? source.in
                      : null
                    : source === undefined
                      ? null
                      : targetOf(document, source);
                let next = applyStep(document, stepId, (before) => ({ ...before, to: { issue } }));
                if (from !== null && isObject(from.team))
                  next = changeTargetOf(next, step, {
                    ...target,
                    team: { ...from.team },
                    ...(isObject(from.connection) ? { connection: { ...from.connection } } : {}),
                  });
                onDocument(next);
              }}
            />
          </Row>
          <LinearChangeSettings
            target={target}
            connection={changeConnection(document, target, typeof to.issue === 'string' ? to.issue : null)}
            onTarget={onTarget}
          />
          {isObject(target.comment) ? (
            <Row label={COPY.deliver.comment}>
              <TemplateField
                multiline
                label={COPY.deliver.comment}
                document={document}
                value={typeof target.comment.text === 'string' ? target.comment.text : ''}
                onValue={(text) => onTarget({ ...target, comment: { text } })}
              />
            </Row>
          ) : null}
          <AsText onEditAsText={context.onEditAsText} />
        </>
      ) : (
        <AsText onEditAsText={context.onEditAsText} />
      )}
    </>
  );
}

function WaitPart({ step, document, change }: PartProps) {
  const waitsFor = isObject(step.for) ? step.for : {};
  const kind = (Object.keys(waitsFor)[0] ?? 'time') as 'turnEnd' | 'sessionIdle' | 'time';
  // A session's turn and its coming free are native sessions' (design 2026-11-21 §5.4): offered with Claude Stream off.
  const offered = ['turnEnd', 'sessionIdle', 'time'] as const;
  const turns = idsOf(document, (each) => each.kind === 'deliver' && targetOf(document, each)?.kind === 'session');
  const finds = idsOf(document, (each) => each.kind === 'find-session');
  const timeout = typeof step.timeoutMs === 'number' ? step.timeoutMs : WAIT_DEFAULTS[kind];
  const time =
    isObject(waitsFor.time) && typeof waitsFor.time.afterMs === 'number' ? waitsFor.time.afterMs : WAIT_DEFAULTS.time;
  return (
    <>
      <Row label={COPY.wait.for}>
        <SegmentedControl
          indicator
          aria-label={COPY.wait.for}
          size="sm"
          value={kind}
          items={offered.map((value) => ({
            value,
            label: COPY.wait.forWords[value],
          }))}
          onValueChange={(chosen) =>
            change((before) => {
              const next = chosen as typeof kind;
              const target =
                next === 'turnEnd' ? (turns.at(-1) ?? '') : next === 'sessionIdle' ? (finds.at(-1) ?? '') : null;
              // Its arrows name the outcomes of what it waited for before: only `otherwise` goes with it.
              const arrows = isObject(before.next) ? before.next : {};
              return {
                ...before,
                for: target === null ? { time: { afterMs: WAIT_DEFAULTS.time } } : { [next]: target },
                timeoutMs: WAIT_DEFAULTS[next],
                next: arrows.otherwise === undefined ? {} : { otherwise: arrows.otherwise },
              };
            })
          }
        />
      </Row>
      {kind === 'turnEnd' ? (
        <Row label={COPY.wait.turnOf}>
          <StepChoice
            document={document}
            label={COPY.wait.turnOf}
            ids={turns}
            value={typeof waitsFor.turnEnd === 'string' ? waitsFor.turnEnd : ''}
            onValue={(id) => change((before) => ({ ...before, for: { turnEnd: id } }))}
          />
        </Row>
      ) : kind === 'sessionIdle' ? (
        <Row label={COPY.wait.sessionOf}>
          <StepChoice
            document={document}
            label={COPY.wait.sessionOf}
            ids={finds}
            value={typeof waitsFor.sessionIdle === 'string' ? waitsFor.sessionIdle : ''}
            onValue={(id) => change((before) => ({ ...before, for: { sessionIdle: id } }))}
          />
        </Row>
      ) : (
        <Row label={COPY.wait.after}>
          <SpanSelect
            label={COPY.wait.after}
            value={time}
            onValue={(afterMs) => change((before) => ({ ...before, for: { time: { afterMs } } }))}
          />
        </Row>
      )}
      <Row label={COPY.wait.atMost}>
        <SpanSelect
          label={COPY.wait.atMost}
          value={timeout}
          onValue={(timeoutMs) => change((before) => ({ ...before, timeoutMs }))}
        />
      </Row>
    </>
  );
}

function NotifyPart({ step, document, change }: PartProps) {
  return (
    <Row label={COPY.notify.text}>
      {/* Its slots as chips, in words (W1): "A message for [Project] needs you". */}
      <TemplateField
        multiline
        label={COPY.notify.text}
        document={document}
        value={typeof step.text === 'string' ? step.text : ''}
        onValue={(text) => change((before) => ({ ...before, text }))}
      />
    </Row>
  );
}

function RaisePart({ step, document, change }: PartProps) {
  const name = typeof step.name === 'string' ? step.name : '';
  const wrong = name !== '' && (!isEventSegment(name) || (STANDARD_STEP_EVENTS as readonly string[]).includes(name));
  const fields = Array.isArray(step.fields)
    ? step.fields.filter((each): each is string => typeof each === 'string')
    : [];
  return (
    <>
      <Field name="raise-name" invalid={wrong}>
        <FieldLabel>{COPY.raise.name}</FieldLabel>
        <Input
          value={name}
          spellCheck={false}
          onValueChange={(value: string) => change((before) => ({ ...before, name: value.trim() }))}
        />
        <FieldError issues={wrong ? [{ message: COPY.raise.nameWrong }] : []} />
      </Field>
      <Row label={COPY.raise.fields}>
        {mappedPointers(document).map((pointer) => (
          <Toggle
            key={pointer}
            size="sm"
            pressed={fields.includes(pointer)}
            onPressedChange={(pressed: boolean) =>
              change((before) => {
                const next = pressed ? [...fields, pointer] : fields.filter((each) => each !== pointer);
                const changed: JsonObject = { ...before };
                if (next.length === 0) delete changed.fields;
                else changed.fields = next;
                return changed;
              })
            }
          >
            {pointer.slice(1).replaceAll('/', '.')}
          </Toggle>
        ))}
      </Row>
    </>
  );
}

function SplitPart({ step }: PartProps) {
  const branches = Array.isArray(step.branches)
    ? step.branches.filter((each): each is string => typeof each === 'string')
    : [];
  return (
    <Row label={COPY.split.branches}>
      {branches.map((branch) => (
        <Chip key={branch} tone="neutral">
          <UntrustedText text={branch} />
        </Chip>
      ))}
    </Row>
  );
}

interface PartProps {
  readonly stepId: string;
  readonly step: JsonObject;
  readonly document: JsonObject;
  readonly change: (change: Change) => void;
  readonly onDocument: (next: JsonObject) => void;
  readonly context: SettingsContext;
  readonly onEditAsText: () => void;
}

const PARTS: Readonly<Record<StepKind, (props: PartProps) => ReactNode>> = {
  condition: ConditionPart,
  judge: JudgePart,
  route: RoutePart,
  team: TeamPart,
  'find-session': FindPart,
  'find-issue': FindIssuePart,
  'start-session': StartPart,
  worktree: WorktreePart,
  deliver: DeliverPart,
  wait: WaitPart,
  notify: NotifyPart,
  split: SplitPart,
  raise: RaisePart,
};

const ACTS: ReadonlySet<string> = new Set(['deliver', 'start-session', 'worktree', 'raise']);

const isStepKind = (value: unknown): value is StepKind => (STEP_KINDS as readonly unknown[]).includes(value);

/** Where a step's wires come from, each a button that selects that step. */
function ComesFrom({
  document,
  stepId,
  onSelect,
}: {
  document: JsonObject;
  stepId: string;
  onSelect: (id: string) => void;
}) {
  // Each by its title and the outcome that leads here (board `designer.html`: "Create a Linear issue, when done").
  const ins = stepsOf(document).flatMap(([id, each]) => {
    const title = stepTitle(document, each);
    if (each.kind === 'split')
      return Array.isArray(each.branches) && each.branches.includes(stepId) ? [{ id, words: title }] : [];
    const next = isObject(each.next) ? each.next : {};
    return Object.entries(next).flatMap(([outcome, to]) =>
      to === stepId
        ? [
            {
              id,
              words:
                outcome === 'otherwise'
                  ? title
                  : COPY.fromOutcome(
                      title,
                      each.kind === 'team' ? stepOutcomeWords(each, outcome) : goesOnWords(outcome),
                    ),
            },
          ]
        : [],
    );
  });
  const flow = flowOfDocument(document).flow;
  const fromGate = flow.start === stepId;
  return (
    <Row label={COPY.comesFrom}>
      {ins.length === 0 && !fromGate ? <span className="text-fg-muted">{COPY.nothingYet}</span> : null}
      {fromGate ? <span className="text-fg">{GATE_TITLES.keep}</span> : null}
      {ins.map((wire) => (
        <Button
          key={`${wire.id}:${wire.words}`}
          size="sm"
          variant="ghost"
          className="-ml-(--cue-space-2) justify-start text-accent"
          onClick={() => onSelect(wire.id)}
        >
          <UntrustedText text={wire.words} />
        </Button>
      ))}
    </Row>
  );
}

/** An outcome, as "Goes on to" and "Comes from" say it: in words of its own where it has them, else a wire's. */
const goesOnWords = (outcome: string): string => COPY.whenWords[outcome] ?? outcomeWords(outcome);

/**
 * An outcome's row in "Goes on to", by its step (board `team`, `later`): a Which team? step's team by its key, and its
 * none and unsure in words of their own; a find of the thread's issue's none; any other "When it's <outcome>".
 */
function goesOnLabel(step: JsonObject, outcome: string): string {
  if (step.kind === 'team') {
    if (outcome === 'none') return COPY.team.none;
    if (outcome === 'unsure') return COPY.team.unsure;
    if (outcome !== 'otherwise') return stepOutcomeWords(step, outcome);
  }
  if (step.kind === 'find-issue' && outcome === 'none') return COPY.findIssue.none;
  return outcome === 'otherwise' ? COPY.otherwiseLabel : COPY.whenOutcome(goesOnWords(outcome));
}

/** The value "Goes to" gives an outcome that no arrow leaves. */
const NOWHERE = '';

/**
 * Every step but `stepId`, as a "Goes on to" offers them: by its title (screens rework, W1: never its id), and where two
 * share a title, with what it does after it.
 */
function otherSteps(document: JsonObject, stepId: string | null): { value: string; label: string }[] {
  const all = stepsOf(document);
  const titles = all.map(([, step]) => stepTitle(document, step));
  return all
    .filter(([id]) => id !== stepId)
    .map(([id, step]) => {
      const title = stepTitle(document, step);
      const twice = titles.filter((each) => each === title).length > 1;
      return { value: id, label: twice ? `${title} — ${partsText(stepSentence(document, id))}` : title };
    });
}

/**
 * Goes to (the 0.37 layout §3): each outcome of a step, with a choice of the step it leads to — the single-pointer way
 * to wire an arrow. A choice is made exactly as a drag makes it, by `applyConnect` after the arrow it replaces is
 * taken off, so it refuses what a drag could not draw, and says why. "Stops here" takes the arrow off, as deleting a
 * wire does. A split's branches are listed, each taken off on its own, and another added the same way.
 */
function GoesTo({
  document,
  stepId,
  step,
  onChange,
  onSelect,
}: {
  document: JsonObject;
  stepId: string;
  step: JsonObject;
  onChange: (next: JsonObject) => void;
  onSelect: (id: string) => void;
}) {
  const [refused, setRefused] = useState<{ outcome: string; why: string } | null>(null);
  // A refusal is about the document it was given: any change, here or elsewhere, puts it away.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the document is what the refusal was about.
  useEffect(() => setRefused(null), [document]);
  const choices = otherSteps(document, stepId);
  const wire = (outcome: string, from: string | null, to: string) => {
    const base = from === null ? document : applyDisconnect(document, stepId, outcome, from);
    const next = applyConnect(base, stepId, outcome, to);
    if (next === null) {
      const why = connectRefusal(base, stepId, outcome, to);
      setRefused({ outcome, why: why === null ? CONNECT_COPY['no-step'] : CONNECT_COPY[why] });
      return;
    }
    onChange(next);
  };
  const refusal = (outcome: string) =>
    refused?.outcome === outcome ? (
      <p role="alert" data-slot="goes-to-refused" className="text-(length:--cue-text-label) text-danger">
        {refused.why}
      </p>
    ) : null;

  if (step.kind === 'split') {
    const branches = Array.isArray(step.branches)
      ? step.branches.filter((each): each is string => typeof each === 'string')
      : [];
    return (
      <Inspector.Section label={COPY.goesTo} data-slot="goes-to">
        {branches.map((branch) => (
          <div key={branch} data-goes-to={BRANCHES} className="flex items-center gap-(--cue-space-2)">
            <Button size="sm" variant="ghost" onClick={() => onSelect(branch)}>
              <UntrustedText text={branch} />
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="ml-auto"
              onClick={() => onChange(applyDisconnect(document, stepId, BRANCHES, branch))}
            >
              {COPY.removeBranch(branch)}
            </Button>
          </div>
        ))}
        <Inspector.Row label={COPY.addBranch}>
          <Select
            aria-label={COPY.addBranch}
            value={null}
            placeholder={COPY.addBranch}
            items={choices.filter((choice) => !branches.includes(choice.value))}
            onValueChange={(to) => to !== null && wire(BRANCHES, null, to)}
          />
        </Inspector.Row>
        {refusal(BRANCHES)}
      </Inspector.Section>
    );
  }

  const next = isObject(step.next) ? step.next : {};
  const outcomes = isStepKind(step.kind) ? [...outcomesOf(step as unknown as FlowStep), 'otherwise'] : ['otherwise'];
  const leadsTo = (outcome: string) => {
    const to = next[outcome];
    return typeof to === 'string' && to !== 'end' ? to : null;
  };
  const otherwise = leadsTo('otherwise');
  return (
    <Inspector.Section label={COPY.goesTo} data-slot="goes-to">
      {outcomes.map((outcome) => {
        const to = leadsTo(outcome);
        const nowhere = outcome !== 'otherwise' && otherwise !== null ? COPY.asOtherwise : COPY.stopsHere;
        const items = [
          { value: NOWHERE, label: nowhere },
          ...choices,
          ...(to !== null && !choices.some((choice) => choice.value === to) ? [{ value: to, label: to }] : []),
        ];
        return (
          // Its label above its control (board `designer.html`), never beside it in a narrow pane.
          <div key={outcome} data-goes-to={outcome} className="flex flex-col gap-(--cue-space-1)">
            <span className="text-(length:--cue-text-ui) text-fg-muted">
              <UntrustedText text={goesOnLabel(step, outcome)} />
            </span>
            <Select
              aria-label={COPY.goesToLabel(
                step.kind === 'team' ? stepOutcomeWords(step, outcome) : goesOnWords(outcome),
              )}
              value={to ?? NOWHERE}
              items={items}
              onValueChange={(chosen) => {
                if (chosen === null || chosen === (to ?? NOWHERE)) return;
                if (chosen === NOWHERE) {
                  if (to !== null) onChange(applyDisconnect(document, stepId, outcome, to));
                  return;
                }
                wire(outcome, to, chosen);
              }}
            />
            {refusal(outcome)}
          </div>
        );
      })}
    </Inspector.Section>
  );
}

function LabelField({ step, change }: { step: JsonObject; change: (change: Change) => void }) {
  const label = typeof step.label === 'string' ? step.label : '';
  const wrong = [...label].length > 60 || /[\r\n]/u.test(label);
  return (
    <Field name="step-label" invalid={wrong}>
      <FieldLabel>{COPY.label}</FieldLabel>
      <Input
        value={label}
        onValueChange={(value: string) =>
          change((before) => {
            const next = { ...before };
            if (value === '') delete next.label;
            else next.label = value;
            return next;
          })
        }
      />
      <FieldError issues={wrong ? [{ message: COPY.labelWrong }] : []} />
    </Field>
  );
}

/** A step's settings. */
function StepPanel({
  document,
  stepId,
  problems,
  onChange,
  onSelect,
  context,
}: {
  document: JsonObject;
  stepId: string;
  problems: readonly DesignerProblem[];
  onChange: (next: JsonObject) => void;
  onSelect: (id: string | null) => void;
  context: SettingsContext;
}) {
  const step = stepsOf(document).find(([id]) => id === stepId)?.[1];
  if (step === undefined) return null;
  const kind = typeof step.kind === 'string' && Object.hasOwn(PARTS, step.kind) ? (step.kind as StepKind) : null;
  const change = (how: Change) => onChange(applyStep(document, stepId, how));
  const Part = kind === null ? null : PARTS[kind];
  const naming = eventNames(document, context.names);
  const words = ticksOf(document, step);
  const mine = problems.filter((problem) => problem.stepId === stepId);
  // The step's own name heads it, its sentence one quiet line (screens rework, board `designer.html`): never its id.
  const sentence = stepSentence(document, stepId);
  const title = stepTitle(document, step);
  const acts = kind !== null && ACTS.has(kind);
  const Icon = stepIcon(document, stepId);
  return (
    <section aria-label={title} className="flex flex-col gap-(--cue-space-3)" data-settings={stepId}>
      <div data-slot="step-head" className="flex min-w-0 items-start gap-(--cue-space-3)">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-control bg-(--cue-accent-soft) text-accent">
          <Icon aria-hidden="true" className="size-(--cue-icon-sm)" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-(--cue-space-1)">
          <h3 className="m-0 font-semibold text-(length:--cue-text-emphasis) text-fg">
            {title}
            {acts ? (
              <span title={COPY.acts} className="ml-(--cue-space-1) font-normal text-fg-muted">
                <span aria-hidden="true">↗</span>
                <span className="sr-only">{COPY.acts}</span>
              </span>
            ) : null}
          </h3>
          <p title={partsText(sentence)} className="m-0 line-clamp-2 text-(length:--cue-text-ui) text-fg-muted">
            <StepWords parts={sentence} names={context.names} />
          </p>
        </div>
        <RowMenu
          always
          label={COPY.stepMenu(title)}
          items={[
            {
              label: COPY.remove,
              danger: true,
              onSelect: () => {
                onChange(applyDelete(document, stepId));
                onSelect(null);
              },
            },
          ]}
        />
      </div>
      {mine.length === 0 ? null : (
        <section aria-label={COPY.toFix} className="flex flex-col gap-(--cue-space-1)">
          {mine.map((problem, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the checks come in a fixed order for one document.
            <p key={index} className="m-0 flex items-start gap-(--cue-space-2) text-warn">
              <span aria-hidden="true" className="mt-2 size-1.5 shrink-0 rounded-full bg-warn" />
              <UntrustedText text={problem.message} />
            </p>
          ))}
        </section>
      )}
      <LabelField step={step} change={change} />
      {Part === null ? (
        <AsText onEditAsText={context.onEditAsText} />
      ) : (
        <Part
          stepId={stepId}
          step={step}
          document={document}
          change={change}
          onDocument={onChange}
          context={context}
          onEditAsText={context.onEditAsText}
        />
      )}
      <GoesTo document={document} stepId={stepId} step={step} onChange={onChange} onSelect={onSelect} />
      <ComesFrom document={document} stepId={stepId} onSelect={onSelect} />
      {words.length === 0 ? null : (
        <RaisesFold count={tickedOf(step).length}>
          <EventTicks
            stepId={stepId}
            words={words}
            ticked={tickedOf(step)}
            naming={naming}
            onTick={(word, on, names) => {
              const next = tickEvent(document, stepId, word, on, names);
              if (next !== null) onChange(next);
            }}
          />
        </RaisesFold>
      )}
    </section>
  );
}

/** "Raises 2 events ›" (board `designer.html`): the events a step raises, folded until it is opened. */
function RaisesFold({ count, children }: { count: number; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div data-slot="raises" className="flex flex-col gap-(--cue-space-2)">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex cursor-pointer items-center gap-(--cue-space-1) border-0 bg-transparent p-0 text-left text-(length:--cue-text-ui) text-fg-muted hover:text-fg"
      >
        <span aria-hidden="true">{open ? '▾' : '›'}</span>
        {COPY.raises(count)}
      </button>
      {open ? children : null}
    </div>
  );
}

/**
 * The first step, from the gate's last box (the 0.37 layout §3): chosen while nothing starts the steps, as the gate's
 * one arrow is drawn; once it is, it is shown and selects that step. The gate's arrow is not one a person takes off.
 */
function StartsAt({
  document,
  names,
  onChange,
  onSelect,
}: {
  document: JsonObject;
  names: AccountNames;
  onChange: (next: JsonObject) => void;
  onSelect: (id: string | null) => void;
}) {
  const flow = flowOfDocument(document).flow;
  const start = typeof flow.start === 'string' && flow.start !== '' ? flow.start : null;
  const [refused, setRefused] = useState<string | null>(null);
  const last = GATE[gateParts(document).at(-1) ?? 'keep'];
  return (
    <Inspector.Section label={COPY.goesTo} data-slot="goes-to">
      <Inspector.Row label={COPY.startsAt}>
        {start !== null ? (
          // The first step as the canvas names it (round 3, the owner's second look): what it does, its id small
          // beneath; pressing it selects it.
          <button
            type="button"
            data-slot="starts-at"
            className="flex w-full min-w-0 flex-col items-start gap-(--cue-space-1) rounded-control px-(--cue-space-2) py-(--cue-space-1) text-left hover:bg-surface-2"
            onClick={() => onSelect(start)}
          >
            <span className="font-medium text-fg">
              {stepTitle(document, (flow.steps as unknown as Record<string, JsonObject>)[start])}
            </span>
            <span className="line-clamp-2 text-(length:--cue-text-label) text-fg-muted">
              <StepWords parts={stepSentence(document, start)} names={names} />
            </span>
          </button>
        ) : (
          <Select
            aria-label={COPY.startsAt}
            value={null}
            placeholder={COPY.notStarted}
            items={otherSteps(document, null)}
            onValueChange={(to) => {
              if (to === null) return;
              const next = applyConnect(document, last, OUT, to);
              const why = next === null ? connectRefusal(document, last, OUT, to) : null;
              if (next !== null) onChange(next);
              else setRefused(CONNECT_COPY[why ?? 'no-step']);
            }}
          />
        )}
      </Inspector.Row>
      {refused === null ? null : (
        <p role="alert" data-slot="goes-to-refused" className="text-(length:--cue-text-label) text-danger">
          {refused}
        </p>
      )}
    </Inspector.Section>
  );
}

/** A gate box's settings: the rule editor's own controls for that part of the workflow, and from its last, the start. */
function GatePanel({
  document,
  gate,
  onChange,
  onSelect,
  context,
}: {
  document: JsonObject;
  gate: string;
  onChange: (next: JsonObject) => void;
  onSelect: (id: string | null) => void;
  context: SettingsContext;
}) {
  const visual = context.visual;
  const part =
    gate === GATE.trigger ? (
      <When document={document} onChange={onChange} context={visual} />
    ) : gate === GATE.condition ? (
      <Which document={document} onChange={onChange} context={visual} />
    ) : gate === GATE.judge ? (
      <Judge document={document} onChange={onChange} context={visual} />
    ) : (
      <Kept document={document} onChange={onChange} context={visual} number={4} />
    );
  const last = GATE[gateParts(document).at(-1) ?? 'keep'];
  return (
    <div data-settings={gate} className="flex flex-col gap-(--cue-space-3)">
      {part}
      {gate === last ? (
        <StartsAt document={document} names={context.names} onChange={onChange} onSelect={onSelect} />
      ) : null}
    </div>
  );
}

/**
 * The settings of what is selected: a step's, a gate box's, or with nothing selected the workflow's own — what starts
 * it, which messages, its judge and what it keeps (the gate's boxes, as the rule editor sets them), then its limits,
 * its events' names, its chain and its dry run.
 */
export function SettingsPanel({
  document,
  selected,
  problems,
  onChange,
  onSelect,
  context,
}: {
  document: JsonObject;
  selected: string | null;
  problems: readonly DesignerProblem[];
  onChange: (next: JsonObject) => void;
  onSelect: (id: string | null) => void;
  context: SettingsContext;
}) {
  if (selected?.startsWith('gate:'))
    return <GatePanel document={document} gate={selected} onChange={onChange} onSelect={onSelect} context={context} />;
  if (selected !== null && stepsOf(document).some(([id]) => id === selected))
    return (
      <StepPanel
        document={document}
        stepId={selected}
        problems={problems}
        onChange={onChange}
        onSelect={onSelect}
        context={context}
      />
    );
  const visual = context.visual;
  const name = typeof document.ruleId === 'string' ? document.ruleId : null;
  return (
    <div data-settings="workflow" className="flex flex-col gap-(--cue-space-3)">
      {/* With nothing selected, the workflow's own (board `designer.html`): its name at the head's end. */}
      <div data-slot="workflow-head" className="flex min-w-0 items-baseline gap-(--cue-space-2)">
        <h3 className="m-0 font-semibold text-(length:--cue-text-emphasis) text-fg">{COPY.theWorkflow}</h3>
        {name === null ? null : (
          <span className="ml-auto min-w-0 truncate text-(length:--cue-text-ui) text-fg-muted">
            <UntrustedText text={name} />
          </span>
        )}
      </div>
      <When document={document} onChange={onChange} context={visual} />
      <Which document={document} onChange={onChange} context={visual} />
      <Judge document={document} onChange={onChange} context={visual} />
      {/* Fourth here: the workflow's steps do what the rule editor's Then do does (board `designer.html`). */}
      <Kept document={document} onChange={onChange} context={visual} number={4} />
      <StartsAt document={document} names={context.names} onChange={onChange} onSelect={onSelect} />
      <WorkflowSettings
        document={document}
        problems={problems}
        onChange={onChange}
        names={context.names}
        onNames={(names) => onChange(setEventNames(document, names))}
      />
    </div>
  );
}
