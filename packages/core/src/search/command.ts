import { type AppOriginCheck, gatedChangeAtTerminal } from '../change-flow.ts';
import type { OutputOptions } from '../cli-runtime.ts';
import { writeResult } from '../cli-runtime.ts';
import type { Core } from '../core.ts';
import { CommsError } from '../errors.ts';
import { wholeNumber } from '../numbers.ts';
import {
  refuseSearchToAgents,
  type SearchAddResult,
  type SearchAkaName,
  type SearchAkaRequest,
  type SearchApartPair,
  type SearchApartRequest,
  type SearchDeleteResult,
  type SearchFillResult,
  type SearchPersonView,
  type SearchProfileView,
  type SearchQueryResult,
  type SearchSettingsRequest,
  type SearchSettingsResult,
  type SearchStatus,
  searchAdd,
  searchAka,
  searchApart,
  searchDeleteEverything,
  searchFill,
  searchIndex,
  searchLabel,
  searchLink,
  searchPeople,
  searchPerson,
  searchQuery,
  searchRebuild,
  searchSettingsChange,
  searchShow,
  searchStatus,
  searchUnlink,
} from '../operations/search.ts';
import { FILL_GIVE_UP_AFTER, FILL_MAX_MESSAGES } from './fill.ts';
import type { IndexRunResult, SearchDeps } from './indexer.ts';

/**
 * `agentcomms search …` (design 2026-10-26-local-search §8): the person's commands for Search on this machine. Each is
 * an operation in `operations/search.ts`, the same one the desktop app's allow-listed call runs; none has an MCP tool
 * (each is an exception row in `capabilities.json`). The refusals — inside an MCP server, under an agent's marker — are
 * the operations' own, so no surface can forget them.
 */

export { SEARCH_OPTIONS } from './options.ts';

export const SEARCH_USAGE: string =
  'usage: search status|query|people|person|show|index|rebuild|link|unlink|label|add|aka|apart|on|off|accounts add|remove|model set|none|fill|delete';

/** The longest `search add` request read from stdin: twenty identities are far shorter. */
const ADD_REQUEST_MAX_BYTES = 64 * 1024;

export interface SearchCommandValues {
  readonly person?: string | undefined;
  readonly until?: string | undefined;
  readonly budget?: string | undefined;
  readonly direction?: string | undefined;
  readonly all?: boolean | undefined;
  readonly confirm?: boolean | undefined;
  readonly since?: string | undefined;
  readonly limit?: string | undefined;
  readonly channel?: string | undefined;
  readonly account?: string | undefined;
  readonly workspace?: string | undefined;
  readonly add?: string | undefined;
  readonly remove?: string | undefined;
  readonly hide?: string | undefined;
  readonly show?: string | undefined;
  readonly why?: string | undefined;
  readonly forget?: boolean | undefined;
  readonly list?: boolean | undefined;
  readonly 'forget-apart'?: boolean | undefined;
}

export interface SearchCommandContext {
  readonly core: Core;
  /** Every positional word, `search` first. */
  readonly positionals: readonly string[];
  readonly values: SearchCommandValues;
  /** Every `--account` given, in order: `query` takes several. */
  readonly accounts: readonly string[];
  readonly output: OutputOptions & { platform: NodeJS.Platform };
  readonly env: NodeJS.ProcessEnv;
  readonly approval: {
    channel: string;
    approvalId: string | undefined;
    env: NodeJS.ProcessEnv;
    output: OutputOptions & { platform: NodeJS.Platform };
    appOrigin?: AppOriginCheck | undefined;
  };
  readonly appApproval: string | undefined;
  readonly usage: (message: string) => CommsError;
  readonly deps?: SearchDeps | undefined;
  /** `search fill --confirm`'s check that a person is at this terminal or the app started it (`assertPersonOrigin`). */
  readonly attest?: ((what: string) => Promise<void>) | undefined;
  /** Where `search add -` reads its request: the process's own unless a test brings one. */
  readonly stdin?: NodeJS.ReadableStream | undefined;
}

/** A `search add` request from stdin, as JSON: at most 64 KiB, and something there. */
async function addRequestFrom(stdin: NodeJS.ReadableStream): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stdin) {
    const bytes = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : Buffer.from(chunk as Uint8Array);
    total += bytes.byteLength;
    if (total > ADD_REQUEST_MAX_BYTES) throw new CommsError('USAGE', 'a search add request on stdin is at most 64 KiB');
    chunks.push(bytes);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (text.trim() === '')
    throw new CommsError('USAGE', 'search add - reads its request on stdin, as JSON, and none came');
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new CommsError('USAGE', 'the search add request on stdin is not JSON');
  }
}

/** Runs one `search` command and writes its result. */
export async function runSearchCommand(context: SearchCommandContext): Promise<void> {
  const { core, positionals, values, output, env, usage } = context;
  const [, sub, ...words] = positionals;
  const options = { env, ...(context.deps === undefined ? {} : { deps: context.deps }) };
  const given = (
    [
      ['person', values.person],
      ['until', values.until],
      ['budget', values.budget],
      ['direction', values.direction],
      ['all', values.all === true ? true : undefined],
      ['confirm', values.confirm === true ? true : undefined],
      ['since', values.since],
      ['limit', values.limit],
      ['channel', values.channel],
      ['account', context.accounts.length > 0 ? context.accounts : undefined],
      ['workspace', values.workspace],
      ['add', values.add],
      ['remove', values.remove],
      ['hide', values.hide],
      ['show', values.show],
      ['why', values.why],
      ['forget', values.forget === true ? true : undefined],
      ['list', values.list === true ? true : undefined],
      ['forget-apart', values['forget-apart'] === true ? true : undefined],
    ] as const
  )
    .filter(([, value]) => value !== undefined)
    .map(([flag]) => flag);
  const taking = (taken: readonly string[]) => {
    const wrong = given.filter((flag) => !taken.includes(flag));
    if (wrong.length > 0) throw usage(`the search ${sub ?? ''} command takes no --${wrong.join(', --')}`);
  };
  const limit = (max: number) => wholeNumber(values.limit, { name: '--limit', min: 1, max });
  const budget = () => wholeNumber(values.budget, { name: '--budget', min: 0, max: 600 });
  const change = async (request: SearchSettingsRequest, rerun: readonly string[]) => {
    const result = await gatedChangeAtTerminal(core, searchSettingsChange(core, request, 'cli', options), {
      ...context.approval,
      rerun: ['search', ...rerun],
      ...(context.appApproval === undefined ? {} : { appApproval: context.appApproval }),
    });
    writeResult(result, output, renderSettingsChange);
  };
  switch (sub) {
    case 'status': {
      if (words.length > 0) throw usage('usage: search status');
      taking([]);
      writeResult(await searchStatus(core, options), output, renderStatus);
      return;
    }
    case 'query': {
      taking(['person', 'account', 'channel', 'since', 'until', 'direction', 'limit']);
      if (words.length === 0) {
        throw usage(
          'usage: search query <words…> [--person <id>] [--account <name>]… [--channel gmail|slack] [--since <when>] [--until <when>] [--direction in|out|any] [--limit <n>]',
        );
      }
      const result = await searchQuery(
        core,
        {
          text: words.join(' '),
          ...(values.person === undefined ? {} : { person: values.person }),
          ...(context.accounts.length === 0 ? {} : { accounts: context.accounts }),
          ...(values.channel === undefined ? {} : { channel: values.channel }),
          ...(values.since === undefined ? {} : { since: values.since }),
          ...(values.until === undefined ? {} : { until: values.until }),
          ...(values.direction === undefined ? {} : { direction: values.direction }),
          ...(values.limit === undefined ? {} : { limit: limit(50) }),
        },
        options,
      );
      writeResult(result, output, renderQuery);
      return;
    }
    case 'people': {
      if (words.length > 0) throw usage('usage: search people [--since <when>]');
      taking(['since']);
      writeResult(
        await searchPeople(core, values.since === undefined ? {} : { since: values.since }, options),
        output,
        (result) => renderPeople(result.people),
      );
      return;
    }
    case 'person': {
      if (words.length !== 1) throw usage('usage: search person <id> [--since <when>] [--limit <n>]');
      taking(['since', 'limit']);
      const result = await searchPerson(
        core,
        words[0] as string,
        {
          ...(values.since === undefined ? {} : { since: values.since }),
          ...(values.limit === undefined ? {} : { limit: limit(200) }),
        },
        options,
      );
      writeResult(result, output, (shown) =>
        [
          renderPeople([shown.person]),
          ...renderProfile(shown.person),
          '',
          ...shown.messages.map(
            (message) =>
              `${new Date(message.at).toISOString()}  ${message.account.alias}  ${message.sourceId}\n${message.line}`,
          ),
          ...(shown.more ? ['', 'more: ask with a later --since or a larger --limit'] : []),
        ].join('\n'),
      );
      return;
    }
    case 'show': {
      if (words.length !== 1) throw usage('usage: search show <sourceId>');
      taking([]);
      const { message } = await searchShow(core, words[0] as string, options);
      writeResult({ message }, output, () =>
        [
          `${message.sourceId}  ${message.account.alias}  ${new Date(message.at).toISOString()}  ${message.direction}`,
          ...(message.from === null ? [] : [`from ${message.from}`]),
          ...(message.subject === null ? [] : [`subject ${message.subject}`]),
          message.text,
          ...message.answeredBy.map(
            (answer) => `answered by ${answer.sourceId} at ${new Date(answer.at).toISOString()}`,
          ),
        ].join('\n'),
      );
      return;
    }
    case 'index':
    case 'rebuild': {
      if (words.length > 0) throw usage(`usage: search ${sub} [--budget <seconds>]`);
      taking(['budget']);
      const seconds = budget();
      const request = seconds === undefined ? {} : { budgetSeconds: seconds };
      writeResult(
        sub === 'index' ? await searchIndex(core, request, options) : await searchRebuild(core, request, options),
        output,
        renderIndexRun,
      );
      return;
    }
    case 'link': {
      if (words.length !== 2) throw usage('usage: search link <person> <person> [--forget-apart]');
      taking(['forget-apart']);
      const result = await searchLink(core, words[0] as string, words[1] as string, {
        ...options,
        ...(values['forget-apart'] === true ? { forgetApart: true } : {}),
      });
      writeResult(result, output, (linked) => `${linked.joined} is now ${linked.person}: ${linked.handles.join(', ')}`);
      return;
    }
    case 'unlink': {
      if (words.length !== 1) throw usage('usage: search unlink <handle>');
      taking([]);
      const result = await searchUnlink(core, words[0] as string, options);
      writeResult(
        result,
        output,
        (unlinked) => `${unlinked.handle} is now ${unlinked.person}, apart from ${unlinked.from}`,
      );
      return;
    }
    case 'label': {
      if (words.length < 2) throw usage('usage: search label <person> <name>');
      taking([]);
      const result = await searchLabel(core, words[0] as string, words.slice(1).join(' '), options);
      writeResult(result, output, (labelled) => `${labelled.person} is ${labelled.label}`);
      return;
    }
    case 'add': {
      const addUsage = 'usage: search add - --workspace <word> (the request on stdin, as JSON)';
      if (words.length !== 1 || words[0] !== '-' || values.workspace === undefined) throw usage(addUsage);
      taking(['workspace']);
      // Refused before stdin is read: an agent's request is never taken in.
      refuseSearchToAgents(env, 'keep a person in Search on this machine');
      const request = await addRequestFrom(context.stdin ?? process.stdin);
      // The workspace is named once, here: a request that names one too is refused rather than chosen between.
      if (request !== null && typeof request === 'object' && Object.hasOwn(request, 'workspace')) {
        throw usage('the workspace is named with --workspace, not in the request');
      }
      const whole =
        request !== null && typeof request === 'object' && !Array.isArray(request)
          ? { ...request, workspace: values.workspace }
          : request;
      const result = await searchAdd(core, whole as Parameters<typeof searchAdd>[1], options);
      writeResult(result, output, renderAdd);
      return;
    }
    case 'aka': {
      if (words.length !== 1) {
        throw usage('usage: search aka <person> [--add <name> | --remove <name> | --hide <name> | --show <name>]');
      }
      taking(['add', 'remove', 'hide', 'show']);
      const person = words[0] as string;
      const changes = (['add', 'remove', 'hide', 'show'] as const).filter((key) => values[key] !== undefined);
      if (changes.length > 1) throw usage('one change at a time: --add, --remove, --hide or --show');
      const change = changes[0];
      const request: SearchAkaRequest =
        change === undefined ? { person } : ({ person, [change]: values[change] as string } as SearchAkaRequest);
      writeResult(await searchAka(core, request, options), output, (result) => renderAka(result.aka));
      return;
    }
    case 'apart': {
      const usageLine =
        'usage: search apart <handle> <handle> [--why not-them|separated] | search apart --forget <handle> <handle> | search apart --list [--person <id>]';
      let request: SearchApartRequest;
      if (values.list === true) {
        if (words.length > 0) throw usage(usageLine);
        taking(['list', 'person']);
        request = values.person === undefined ? { list: true } : { list: true, person: values.person };
      } else {
        if (words.length !== 2) throw usage(usageLine);
        const [a, b] = words as [string, string];
        if (values.forget === true) {
          taking(['forget']);
          request = { a, b, forget: true };
        } else {
          taking(['why']);
          const why = values.why ?? 'not-them';
          if (why !== 'not-them' && why !== 'separated') throw usage('--why is not-them or separated');
          request = { a, b, why };
        }
      }
      writeResult(await searchApart(core, request, options), output, (result) => renderPairs(result.pairs));
      return;
    }
    case 'on':
    case 'off': {
      if (words.length > 0) throw usage(`usage: search ${sub}`);
      taking([]);
      await change({ enabled: sub }, [sub]);
      return;
    }
    case 'accounts': {
      // `add` takes one account or several (0.37.0): several are one change, with one approval for all of them.
      const [action, ...aliases] = words;
      const [alias] = aliases;
      if (
        (action !== 'add' && action !== 'remove') ||
        alias === undefined ||
        (action === 'remove' && aliases.length > 1)
      ) {
        throw usage('usage: search accounts add <account>… | search accounts remove <account>');
      }
      taking([]);
      await change({ account: aliases.length === 1 ? alias : aliases, include: action === 'add' }, [
        'accounts',
        action,
        ...aliases,
      ]);
      return;
    }
    case 'model': {
      const [action, address, name, ...extra] = words;
      taking([]);
      if (action === 'none' && address === undefined) {
        await change({ model: null }, ['model', 'none']);
        return;
      }
      if (action !== 'set' || address === undefined || extra.length > 0) {
        throw usage('usage: search model set <address> [<model>] | search model none');
      }
      await change({ model: { address, ...(name === undefined ? {} : { name }) } }, [
        'model',
        'set',
        address,
        ...(name === undefined ? [] : [name]),
      ]);
      return;
    }
    case 'fill': {
      if (words.length > 0) throw usage('usage: search fill [--since <when>] [--confirm [--limit <n>]]');
      taking(['since', 'confirm', 'limit']);
      if (values.limit !== undefined && values.confirm !== true) {
        throw usage('--limit says how many reads a fill makes, so it goes with --confirm');
      }
      const result = await searchFill(
        core,
        {
          ...(values.since === undefined ? {} : { since: values.since }),
          ...(values.confirm === true ? { confirm: true } : {}),
          ...(values.limit === undefined ? {} : { limit: limit(50) }),
        },
        'cli',
        { ...options, ...(context.attest === undefined ? {} : { attest: context.attest }) },
      );
      writeResult(result, output, renderFill);
      return;
    }
    case 'delete': {
      if (words.length > 0) throw usage('usage: search delete --all --confirm');
      taking(['all', 'confirm']);
      const result = await searchDeleteEverything(core, { all: values.all, confirm: values.confirm }, 'cli', options);
      writeResult(result, output, renderDelete);
      return;
    }
    default:
      throw usage(SEARCH_USAGE);
  }
}

// ── At a terminal ──────────────────────────────────────────────────────────────────────────────────────────────

function counted(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

function renderStatus(status: SearchStatus): string {
  return [
    `search      ${status.on ? 'on' : 'off'}`,
    `accounts    ${status.accounts.length === 0 ? 'none' : status.accounts.map((account) => account.alias).join(', ')}`,
    `kept        ${counted(status.kept.messages, 'message')} (${status.kept.asked} asked, ${status.kept.answered} answered), ${counted(status.kept.people, 'person')}, ${Math.round(status.kept.bytes / 1024)} KiB${status.kept.oldestDay === null ? '' : `, from ${status.kept.oldestDay}`}`,
    `waiting     ${counted(status.kept.waiting, 'capture')}`,
    `for         ${counted(status.retentionDays, 'day')}, as Activity keeps them`,
    `words       ${status.words === 'ready' ? 'ready' : 'needs Node 22.18 or newer'}`,
    `model       ${status.model === null ? 'none: words only' : `${status.model.name} at ${status.model.address}: ${status.model.state} — ${status.model.detail}`}`,
    `backups     ${status.backups}`,
    `FileVault   ${status.diskEncryption}`,
    `key         ${status.key}, in the ${status.keyStore === 'keychain' ? 'system keychain' : 'secrets folder'}`,
    `folder      ${status.folder}`,
    ...status.notes.map((note) => `note        ${note}`),
    ...status.problems.map((problem) => `problem     ${problem}`),
  ].join('\n');
}

function renderQuery(result: SearchQueryResult): string {
  const head = `${result.mode === 'hybrid' ? 'By words and by meaning' : 'By words'}, on this machine: ${counted(result.hits.length, 'message')} of ${result.looked} looked through, in ${result.ms} ms${result.pending > 0 ? `; ${result.pending} not yet searchable by meaning` : ''}${result.modelNote === null ? '' : ` (${result.modelNote})`}`;
  return [
    head,
    ...result.hits.map((hit) =>
      [
        '',
        `${new Date(hit.at).toISOString()}  ${hit.account.alias}  ${hit.sourceId}${hit.person === null ? '' : `  ${hit.person.id}`}${hit.flags.length > 0 ? `  [${hit.flags.join(', ')}]` : ''}`,
        ...(hit.from === null ? [] : [hit.from]),
        hit.line,
        hit.excerpt,
        ...hit.answeredBy.map((answer) => `answered by ${answer.sourceId}`),
      ].join('\n'),
    ),
  ].join('\n');
}

function renderPeople(people: readonly Omit<SearchPersonView, 'aka'>[]): string {
  if (people.length === 0) return 'no one yet';
  return people
    .map((person) =>
      [
        `${person.id}${person.label === null ? '' : `  ${person.label}`}  ${counted(person.count, 'message')}${person.lastAt === null ? '' : `, last ${new Date(person.lastAt).toISOString()}`}${person.linked ? '  (joined by you)' : ''}`,
        ...person.handles.map((handle) => `  ${handle.handle}${handle.name === null ? '' : `\n${handle.name}`}`),
      ].join('\n'),
    )
    .join('\n\n');
}

const PROVIDERS: Readonly<Record<string, string>> = { mail: 'Mail', slack: 'Slack', linear: 'Linear', you: 'you' };

/** A profile's parts after `search people`'s lines: identities, where each was seen, Also known as, pairs kept apart. */
function renderProfile(person: SearchProfileView): string[] {
  return [
    ...(person.identities.length === 0 ? [] : ['', 'identities']),
    ...person.identities.map(
      (identity) =>
        `  ${PROVIDERS[identity.provider] ?? identity.provider}  ${identity.handle}${identity.seenIn.length === 0 ? '' : `  seen in ${identity.seenIn.map((place) => `${place.place} ${place.count}`).join(', ')}`}`,
    ),
    ...(person.aka.length === 0 ? [] : ['', 'also known as', renderAka(person.aka)]),
    ...(person.apart.length === 0 ? [] : ['', 'kept apart', renderPairs(person.apart)]),
  ];
}

function renderAka(aka: readonly SearchAkaName[]): string {
  if (aka.length === 0) return 'no other name';
  return aka
    .map((entry) => `  ${PROVIDERS[entry.from] ?? entry.from}${entry.hidden ? ' (hidden)' : ''}\n${entry.name}`)
    .join('\n');
}

function renderPairs(pairs: readonly SearchApartPair[]): string {
  if (pairs.length === 0) return 'nothing is kept apart';
  return pairs
    .map(
      (pair) =>
        `  ${pair.a}  ${pair.b}  ${pair.why === 'not-them' ? 'not them' : 'separated'}, ${new Date(pair.at).toISOString()}`,
    )
    .join('\n');
}

function renderAdd(result: SearchAddResult): string {
  const added = result.added.length === 0 ? '' : ` ${result.added.join(', ')}`;
  const already = result.already.length === 0 ? '' : `; already theirs: ${result.already.join(', ')}`;
  return `${result.created ? 'Kept a new person' : 'Added to'} ${result.person}:${added || ' nothing new'}${already}`;
}

function renderIndexRun(run: IndexRunResult): string {
  if (run.busy) return 'Another index run is going: nothing was done here.';
  if (!run.ran) return 'Search has never been on here: nothing to index.';
  return [
    `Taken ${counted(run.taken, 'capture')}: ${run.inserted} new, ${run.replaced} replaced, ${run.unchanged} already kept, ${run.refused} not kept.`,
    `Pruned ${counted(run.pruned, 'message')}. Made ${counted(run.embedded, 'vector')}; ${run.pending} still to make.`,
    ...(run.model === null ? [] : [`Model: ${run.model.state} — ${run.model.detail}.`]),
    ...(run.stopped ? ['Stopped: everything is being deleted.'] : []),
  ].join('\n');
}

function renderSettingsChange(result: SearchSettingsResult): string {
  const now = `Search is ${result.on ? 'on' : 'off'}, for ${result.accounts.length === 0 ? 'no account' : result.accounts.map((account) => account.alias).join(', ')}, ${result.model === null ? 'by words only' : `with ${result.model.name} at ${result.model.address}`}.`;
  const deleted = result.deleted > 0 ? ` ${counted(result.deleted, 'kept message')} deleted.` : '';
  const next = result.next === null ? '' : ` If this machine does not have the model yet: ${result.next}`;
  return result.changed ? `${now}${deleted}${next}` : `Already so: nothing was changed. ${now}`;
}

const WAITS: Readonly<Record<string, string>> = {
  'sign-in': 'needs signing in again',
  busy: 'asked to wait',
  unavailable: 'could not be reached',
  'not-installed': 'is not installed here',
  'not-kept': 'was read, but Search could not keep it',
  failed: 'could not be read',
};

function renderFill(result: SearchFillResult): string {
  const days = counted(result.days, 'day');
  const accounts = result.accounts.map((account) => `${account.alias} ${account.messages}`).join(', ');
  const run = result.run;
  const did =
    run === null
      ? []
      : [
          `Read again ${counted(run.read, 'message')}${run.gone > 0 ? `; ${run.gone} no longer there` : ''}${run.failed > 0 ? `; ${run.failed} given up after ${FILL_GIVE_UP_AFTER} tries` : ''}.`,
          ...run.waiting.map(
            (wait) => `${wait.alias} ${WAITS[wait.reason] ?? 'waits'}: its messages wait for the next run.`,
          ),
        ];
  const capped = result.capped ? [`Only the newest ${FILL_MAX_MESSAGES} messages agents read are read again.`] : [];
  const problems = result.problems.map((problem) => `Note: ${problem}.`);
  const said = (() => {
    switch (result.state) {
      case 'off':
        return ['Search on this machine is off, so there is nothing to fill.'];
      case 'nothing':
        return run === null || run.read + run.gone + run.failed === 0
          ? [`Agents read no message in the past ${days} that Search does not keep already: there is nothing to fill.`]
          : [
              ...did,
              `Nothing is left from the past ${days}. Only a fill of the whole 30 days is the one fill, and marks it done.`,
            ];
      case 'filled':
        return run === null ? ['Already filled from the past 30 days.'] : [`Filled from the past ${days}.`, ...did];
      default:
        return run === null
          ? [
              `Fill from the past ${days}: each message agents read, read again from Gmail or Slack and kept — ${counted(result.messages, 'message')} (${accounts}).`,
              'Nothing is read until you add --confirm.',
            ]
          : [
              ...did,
              `${counted(result.messages, 'message')} still to read (${accounts}): add --confirm again to go on.`,
            ];
    }
  })();
  return [...said, ...capped, ...problems].join('\n');
}

function renderDelete(result: SearchDeleteResult): string {
  const backups =
    result.backupsDeleted > 0 ? ` ${counted(result.backupsDeleted, 'backup')} taken before updates went too.` : '';
  return `Deleted everything Search kept: ${counted(result.files, 'file')} in ${result.folder}${result.keyDeleted ? ', and its key' : ''}.${backups} Nothing in Slack or Gmail was touched.`;
}
