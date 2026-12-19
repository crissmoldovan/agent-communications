/**
 * The reads Workflows and Deliveries share (owner feedback 0.32.0, §3.4, §3.5): `rules list`, then `rule show` for each
 * rule the allow-list can name, `deliveries list`, and the account lists that turn ids into aliases. Each is read when
 * the screen opens and again when the event service starts or stops running; the rules again after Turn off or Remove,
 * the deliveries after Try now or Stop trying. Also where each screen's page is open.
 *
 * From 0.36.0 `runs list` too, once (workflows design §11.2): the newest runs of every workflow, for each card's runs
 * this week and last run, and for a delivery's run. A run's page opens over Workflows, from a workflow's Runs or a
 * message's story (`openRunVia`), and over Deliveries, from a delivery.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { type AccountNames, useAccountNamesRead } from '../../account-aliases.ts';
import { useBridge } from '../../bridge-context.tsx';
import { type Loadable, useAppData } from '../../data.tsx';
import { type DeliveryRow, readDeliveries } from '../../events-deliveries.ts';
import { type RuleRow, type RuleVersionView, readRuleShow, readRulesList } from '../../events-rules.ts';
import { supports } from '../../gates.ts';
import { failedLoadable, keptWhenSlow, SLOW_AGAIN_MS, useCall } from '../../hooks/use-call.ts';
import { useReloadOnServiceTurn } from '../../hooks/use-reload-on-return.ts';
import type { CliResult } from '../../ipc.ts';
import { takeDestination, useNavigate } from '../../navigation.tsx';
import { DELIVERIES_LIST as DELIVERIES, RULES_LIST as RULES, RUNS_LIST as RUNS } from '../../screen-reads.ts';
import { loadedEmptyWhenDown } from '../../service-down.ts';
import { type RunListEntryV1, readRunsList } from '../../workflows/types.ts';
import type { EditTarget } from './RuleEditor.tsx';

/** What a list says when its answer is not one the app can read. */
export const UNREADABLE_LIST = 'The list could not be read.';
/** What a rule's versions say when theirs is not. */
export const UNREADABLE_RULE = "This workflow's details could not be read.";

/** How many `rule show` reads run at once: each starts the events CLI, so a long list is read a few at a time. */
const AT_ONCE = 4;

export interface EventsLists {
  rules: Loadable<RuleRow[]>;
  /** Each openable rule's versions, by id, as `rule show` read them; a rule not read yet is loading. */
  versions: ReadonlyMap<string, Loadable<RuleVersionView[]>>;
  deliveries: Loadable<DeliveryRow[]>;
  /** The newest runs of every workflow (0.36.0), or `off` where the event service has no workflows. */
  runs: Loadable<RunListEntryV1[]> | 'off';
  names: AccountNames;
  /** A channel's account list that may name more is still being read. */
  namesLoading?: boolean;
  reloadRules(): Promise<void>;
  reloadDeliveries(): Promise<void>;
}

/** A read whose answer is read again by `read`: its error, or what `read` made of it, or that it could not be read. */
function shaped<T>(result: Loadable<unknown>, read: (value: unknown) => T | null, unreadable: string): Loadable<T> {
  if (result.state !== 'ready') return result;
  const value = read(result.value);
  return value === null ? { state: 'error', message: unreadable } : { state: 'ready', value };
}

function versionsOf(result: CliResult): Loadable<RuleVersionView[]> {
  if (result.status === 'failed') return { state: 'error', message: result.message, code: result.code };
  if (result.status !== 'ok') return { state: 'error', message: UNREADABLE_RULE };
  const versions = readRuleShow(result.data);
  return versions === null ? { state: 'error', message: UNREADABLE_RULE } : { state: 'ready', value: versions };
}

/**
 * The lists, every one by default; `rules` reads only the workflows, their versions and the account names, for a part
 * that says which accounts are watched (Settings → Event service, 0.37 test round 3): its deliveries and runs stay
 * loading, and nothing asks for them.
 */
export function useEventsLists(scope: 'all' | 'rules' = 'all'): EventsLists {
  const bridge = useBridge();
  const rulesCall = useCall<unknown>(RULES);
  useReloadOnServiceTurn(rulesCall.reload);
  const deliveriesCall = useCall<unknown>(scope === 'all' ? DELIVERIES : null);
  useReloadOnServiceTurn(deliveriesCall.reload);
  const { eventsVersion } = useAppData();
  const withRuns =
    scope === 'all' &&
    eventsVersion !== 'absent' &&
    eventsVersion.state === 'ready' &&
    supports(eventsVersion.value, 'workflows');
  const runsCall = useCall<unknown>(withRuns ? RUNS : null);
  useReloadOnServiceTurn(runsCall.reload);
  const { names, loading: namesLoading } = useAccountNamesRead();
  // A list the event service couldn't give because it isn't running is empty under the screen's banner (0.37 test
  // round 3, spec §5.3), never the CLI's own words.
  const runs = useMemo((): Loadable<RunListEntryV1[]> | 'off' => {
    if (!withRuns) return 'off';
    const result = loadedEmptyWhenDown(runsCall.result, { runs: [] });
    if (result.state !== 'ready') return result;
    try {
      return { state: 'ready', value: readRunsList(result.value).runs };
    } catch {
      return { state: 'error', message: UNREADABLE_LIST };
    }
  }, [withRuns, runsCall.result]);
  const rules = useMemo(
    () => shaped(loadedEmptyWhenDown(rulesCall.result, []), readRulesList, UNREADABLE_LIST),
    [rulesCall.result],
  );
  const deliveries = useMemo(
    () => shaped(loadedEmptyWhenDown(deliveriesCall.result, []), readDeliveries, UNREADABLE_LIST),
    [deliveriesCall.result],
  );

  // Each read of the list reads every rule's versions again; an answer to an earlier read is dropped. A rule's read that
  // ran out of time keeps what it had and is made again every `SLOW_AGAIN_MS`, as `useCall`'s are (owner feedback
  // 2026-11-03: on a Mac short of memory a card said in red that the launcher did not answer, and stayed so).
  const [versions, setVersions] = useState<ReadonlyMap<string, Loadable<RuleVersionView[]>>>(new Map());
  const asked = useRef(0);
  useEffect(() => {
    if (rules.state !== 'ready') return;
    const ask = ++asked.current;
    let gone = false;
    let again: ReturnType<typeof setTimeout> | undefined;
    const readAll = (ids: readonly string[]) => {
      const queue = [...ids];
      const slow: string[] = [];
      const show = async () => {
        for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
          let read: Loadable<RuleVersionView[]>;
          try {
            read = versionsOf(await bridge.cli({ kind: 'eventsRuleShow', ruleId: id }));
          } catch (error) {
            read = failedLoadable(error);
          }
          if (gone || ask !== asked.current) return;
          if (read.state === 'error' && read.code === 'APP_TIMEOUT') slow.push(id);
          const shown = id;
          setVersions((before) => new Map(before).set(shown, keptWhenSlow(before.get(shown) ?? read, read)));
        }
      };
      void Promise.all(Array.from({ length: Math.min(AT_ONCE, ids.length) }, show)).then(() => {
        if (slow.length > 0 && !gone && ask === asked.current) again = setTimeout(() => readAll(slow), SLOW_AGAIN_MS);
      });
    };
    readAll(rules.value.filter((rule) => rule.openable).map((rule) => rule.id));
    return () => {
      gone = true;
      clearTimeout(again);
    };
  }, [bridge, rules]);

  return {
    rules,
    versions,
    deliveries,
    runs,
    names,
    namesLoading,
    reloadRules: rulesCall.reload,
    reloadDeliveries: deliveriesCall.reload,
  };
}

/**
 * Which page of a screen is open, and the moves from it (0.37 test round 3, spec §5.2): on Workflows a workflow's page,
 * the editor and a run's page; on Deliveries a delivery's page, one workflow's deliveries and a run's page. A move to a
 * page of the other screen opens that screen there, as the tabs of one Events screen once did.
 */
export interface EventsNav {
  /** The screen these pages are on. */
  screen: 'workflows' | 'deliveries';
  /** The rule whose page is open, or null for the list of rules. */
  rule: string | null;
  /**
   * The part of its page a link asked for with the rule (sub-navigation design), read once as the screen mounts: the
   * page opens there rather than where the person left a workflow.
   */
  partAsked: string | null;
  openRule(id: string | null): void;
  /** The rule being edited, or the new one being written (0.33.0); null when the editor is closed. */
  editing: EditTarget | null;
  edit(target: EditTarget | null): void;
  /** The delivery whose page is open, or null for the list of deliveries. */
  delivery: string | null;
  openDelivery(id: string | null): void;
  /** The rule the deliveries are narrowed to, or null for every rule's. */
  deliveriesOf: string | null;
  /** The tab of Deliveries a link asked for (sub-navigation design), read once as the screen mounts. */
  tabAsked: 'delivered' | 'who' | null;
  showDeliveriesOf(ruleId: string | null): void;
  /** The run whose page is open over this screen (0.36.0), or null. */
  run: string | null;
  openRun(id: string | null): void;
}

/**
 * Where `screen`'s pages stand: first where another screen asked it to open (a delivery's workflow, a workflow's
 * deliveries, a message's run), read once as it mounts; then each move. A move to the other screen's page goes through
 * `navigate`, and does nothing where the screen was shown without the shell.
 */
export function useEventsNav(screen: 'workflows' | 'deliveries'): EventsNav {
  const navigate = useNavigate();
  const [asked] = useState(() => takeDestination(screen));
  const toWorkflows = asked?.screen === 'workflows' ? asked : null;
  const toDeliveries = asked?.screen === 'deliveries' ? asked : null;
  const [rule, setRule] = useState<string | null>(toWorkflows?.rule ?? null);
  const partAsked = toWorkflows?.rule === undefined ? null : (toWorkflows.part ?? null);
  const tabAsked = toDeliveries?.tab ?? null;
  const [editing, setEditing] = useState<EditTarget | null>(null);
  const [delivery, setDelivery] = useState<string | null>(toDeliveries?.delivery ?? null);
  const [deliveriesOf, setDeliveriesOf] = useState<string | null>(toDeliveries?.rule ?? null);
  const [run, setRun] = useState<string | null>(toWorkflows?.run ?? null);
  const onWorkflows = screen === 'workflows';
  const openRule = useCallback(
    (id: string | null) => {
      if (onWorkflows) setRule(id);
      else if (id !== null) navigate?.({ screen: 'workflows', rule: id });
    },
    [onWorkflows, navigate],
  );
  const edit = useCallback(
    (target: EditTarget | null) => {
      if (onWorkflows) setEditing(target);
    },
    [onWorkflows],
  );
  const openDelivery = useCallback(
    (id: string | null) => {
      if (!onWorkflows) setDelivery(id);
      else if (id !== null) navigate?.({ screen: 'deliveries', delivery: id });
    },
    [onWorkflows, navigate],
  );
  const showDeliveriesOf = useCallback(
    (ruleId: string | null) => {
      if (onWorkflows) {
        if (ruleId !== null) navigate?.({ screen: 'deliveries', rule: ruleId });
        return;
      }
      setDeliveriesOf(ruleId);
      setDelivery(null);
    },
    [onWorkflows, navigate],
  );
  const openRun = useCallback((id: string | null) => setRun(id), []);
  return {
    screen,
    rule,
    partAsked,
    openRule,
    editing,
    edit,
    delivery,
    openDelivery,
    deliveriesOf,
    tabAsked,
    showDeliveriesOf,
    run,
    openRun,
  };
}

/** A rule's versions, once read; null while they are not. */
export function readVersions(lists: EventsLists, ruleId: string): RuleVersionView[] | null {
  const read = lists.versions.get(ruleId);
  return read?.state === 'ready' ? read.value : null;
}
