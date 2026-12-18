import {
  type CliHandoffs,
  commandText,
  describeFenceReport,
  describeSize,
  escapeForDisplay,
  handoffText,
  isCommand,
  paint,
  sizeOf,
  stripInvisible,
  truncateDisplay,
} from '@agentcomms/core';
import type { SlackDraft } from '../compose/drafts.ts';
import { handoffsSentence } from '../handoffs.ts';
import { appManifestUrl, chosenPortSentence, renderManifest } from '../manifest.ts';
import type { DeletedMessage, EditedMessage } from '../operations/amend.ts';
import type { AppCreated, AppUpdated } from '../operations/app.ts';
import type { AppUpdateNeeded, PolicyResult } from '../operations/changes.ts';
import type { ConversationPeopleResult } from '../operations/conversation-people.ts';
import type { DoctorResult } from '../operations/doctor.ts';
import type { DeletedDraft, DraftView } from '../operations/drafts.ts';
import type { FileDownloadQuestion, FileDownloadResult } from '../operations/files.ts';
import type { AgentIconResult } from '../operations/icon.ts';
import type { AgentManifestResult, ManifestResult } from '../operations/manifest.ts';
import type { ModeReport } from '../operations/mode.ts';
import type {
  ChannelsResult,
  FilesResult,
  HistoryResult,
  PeopleResult,
  ReadRow,
  SearchResult,
  ThreadResult,
} from '../operations/read.ts';
import type { PostedFiles, PostedMessage } from '../operations/send.ts';
import type { StartedSignIn } from '../operations/signin.ts';
import type { RemovedWorkspace, WorkspaceView } from '../operations/workspaces.ts';
import type { YourThreadsResult } from '../operations/your-threads.ts';

/**
 * Turning results into something to read at a terminal.
 *
 * Every string a workspace controls has already been neutralised by the operation that produced it, and
 * `stripInvisible` removes escape sequences, lone carriage returns and zero-width characters — so none of that
 * is this layer's job. What is left to do here is the part `stripInvisible` deliberately does not do.
 */

/**
 * One value, safe to put in a row.
 *
 * `stripInvisible` keeps tab and newline on purpose: they are legitimate in a message body, which is what it was
 * written for. They are not legitimate in a table cell. A workspace named `"Acme\nchannels:history, chat:write"`
 * would otherwise print a second line that looks exactly like the scopes row beneath it, in a list whose whole
 * job is to say what each workspace is allowed to do.
 *
 * Bounded for the same reason: a five-hundred-character name is not an attack, but it is a row nobody can read.
 */
function cell(value: string, width = 40): string {
  const { text } = stripInvisible(value);
  const flat = text.replace(/[\t\n]+/g, ' ').trim();
  return flat.length > width ? `${flat.slice(0, width - 1)}…` : flat;
}

/**
 * The workspaces connected. With none, how to connect one: this installation's own commands, located (`handoffs`), or
 * the tool from a chat and why there is no command here.
 */
export function renderWorkspaces(workspaces: readonly WorkspaceView[], color: boolean, handoffs: CliHandoffs): string {
  if (workspaces.length === 0) {
    return [
      'No workspace connected yet.',
      '',
      handoffsSentence(
        [
          handoffs.own(['workspace', 'add', '<organisation>/slack']),
          handoffs.own(['manifest', '--port', '51234']),
          handoffs.own(['workspace', 'add', '<name>', '--client-id', '<id>', '--port', '51234']),
        ],
        ([profile, manifest, own]) =>
          `With an organisation profile: ${profile}\nWith your own app: create it with ${manifest}, then connect with ${own}.`,
        'Connect one with slack_workspace_add from a chat.',
        commandText,
      ),
    ].join('\n');
  }
  return workspaces
    .map((workspace) => {
      const name = workspace.workspaceName ? ` — ${cell(workspace.workspaceName)}` : '';
      return `${paint(color, 'bold', workspace.alias)}${name}\n  ${workspace.mode} · ${workspace.workspaceId} · ${
        workspace.grantedScopes.length
      } scopes · ${appRoute(workspace)}`;
    })
    .join('\n');
}

export function renderWorkspace(workspace: WorkspaceView, color: boolean): string {
  const rows: [string, string][] = [
    ['workspace', `${workspace.workspaceId}${workspace.workspaceName ? ` (${cell(workspace.workspaceName)})` : ''}`],
    ['acting as', workspace.you ? `${cell(workspace.you)} (${workspace.userId})` : workspace.userId],
    ['access', workspace.mode],
    ['via', appRoute(workspace)],
    ['scopes', workspace.grantedScopes.join(', ')],
    // Whether Slack gives this workspace's people with their emails (`users:read.email`): off until it signs in again.
    ['emails', workspace.emails ? 'on' : 'off'],
    ['connected', workspace.createdAt],
  ];
  if (workspace.oauthClientId) {
    rows.push(['slack app', `${workspace.appId ?? 'unknown'} (client ${workspace.oauthClientId})`]);
  }
  const width = Math.max(...rows.map(([label]) => label.length));
  return [
    paint(color, 'bold', workspace.alias),
    ...rows.map(([label, value]) => `  ${label.padEnd(width)}  ${value}`),
  ].join('\n');
}

function appRoute(workspace: WorkspaceView): string {
  if (!workspace.organisation || !workspace.profileApp) return 'through your own app';
  const owner = workspace.organisationLabel
    ? cell(workspace.organisationLabel, 64)
    : `the ${cell(workspace.organisation)} organisation`;
  return `through ${owner}'s ${workspace.profileApp} app`;
}

/**
 * What was connected, said only once the exchange has happened.
 *
 * The browser page deliberately cannot name the account — at that moment nothing has been exchanged. This can,
 * and it is the only place that should: naming the workspace and the person is what turns a sign-in somebody
 * clicked through into one they can check.
 */
export function renderConnected(
  workspace: WorkspaceView,
  reauth: boolean,
  color: boolean,
  handoffs: CliHandoffs,
): string {
  const what = workspace.workspaceName
    ? `${cell(workspace.workspaceName)} (${workspace.workspaceId})`
    : workspace.workspaceId;
  return [
    `${paint(color, 'green', '✓')} ${reauth ? 'Re-authorised' : 'Connected'} "${workspace.alias}" — ${what}, as ${workspace.you ? `${cell(workspace.you)} (${workspace.userId})` : workspace.userId}.`,
    '',
    renderWorkspace(workspace, color),
    ...(workspace.emailsReason ? ['', noEmailsSentence(workspace, handoffs)] : []),
    ...(workspace.committedBeforeAbort ? ['', 'The sign-in was saved before the interrupt took effect.'] : []),
    '',
    paint(
      color,
      'dim',
      handoffsSentence(
        [handoffs.own(['doctor'])],
        ([doctor]) => `Access is "${workspace.mode}". Check everything with: ${doctor}`,
        `Access is "${workspace.mode}". Check everything with slack_doctor from a chat.`,
        commandText,
      ),
    ),
  ].join('\n');
}

/**
 * Why a sign-in came back without people's emails, and what brings them (Discover people design §4). The sign-in is
 * saved either way: the workspace reads and posts as before.
 *
 * - A person's own app: Slack grants only what the app declares, so its manifest is saved with the scope first — on that
 *   app's own page, from `manifest --workspace`, or `app update` with a configuration token — then it signs in again.
 *   Both build the manifest for that workspace's app as it is: PKCE on for an app that signs in with PKCE, and off for
 *   one that signs in with its client secret, whose sign-in brings back the app's bot token only while PKCE stays off.
 *   The sign-in again goes the same way it always does, with the client secret this machine keeps for that app.
 * - An organisation's app: its administrator adds the scope once, for everyone; then it signs in again. Nothing to edit
 *   here.
 */
function noEmailsSentence(workspace: WorkspaceView, handoffs: CliHandoffs): string {
  const mode = workspace.mode === 'send' ? 'send' : 'read';
  const again = handoffs.own(['workspace', 'reauth', workspace.alias]);
  if (workspace.emailsReason === 'ORGANISATION_APP') {
    return handoffsSentence(
      [again],
      ([reauth]) =>
        `Slack gave no emails: the organisation's app does not ask for them yet. Its administrator adds users:read.email to it once, for everyone; then sign in again with ${reauth}.`,
      "Slack gave no emails: the organisation's app does not ask for them yet. Its administrator adds users:read.email to it once, for everyone; then sign in again with slack_workspace_reauth from a chat.",
    );
  }
  const page = workspace.appId ? appManifestUrl(workspace.appId) : 'https://api.slack.com/apps';
  return handoffsSentence(
    [
      handoffs.own(['manifest', '--workspace', workspace.alias, '--mode', mode]),
      handoffs.own(['app', 'update', workspace.alias, '--mode', mode]),
      again,
    ],
    ([manifest, update, reauth]) =>
      `Slack gave no emails: the app's manifest does not ask for users:read.email yet. Replace it at ${page} with ${manifest}, and save (or run ${update} with an app configuration token); then sign in again with ${reauth}.`,
    `Slack gave no emails: the app's manifest does not ask for users:read.email yet. Replace it at ${page} with the manifest slack_manifest prints for this workspace, and save; then sign in again with slack_workspace_reauth from a chat.`,
  );
}

/**
 * Removal says what it did *not* do.
 *
 * Disconnecting here leaves the app installed in the workspace, and somebody who believes otherwise stops
 * looking. Uninstalling it for them is not this command's to do: `apps.uninstall` is refused by the transport
 * precisely because an agent quietly removing an app for a whole workspace is not a local change.
 */
export function renderRemoved(removed: RemovedWorkspace, handoffs: CliHandoffs): string {
  // What retries the cleanup: this installation's doctor, located, or with none here, the tool and why not.
  const doctor = handoffs.own(['doctor']);
  const retry = isCommand(doctor) ? handoffText(doctor) : 'slack_doctor (from a chat)';
  const why = isCommand(doctor) ? [] : [doctor.message];
  const cleanup = removed.cleanup.flatMap((entry) => [
    `Old credential for ${entry.workspace}: ${entry.tokens.map((token) => `${token.kind} ${token.status} (deadline ${token.deadline})`).join('; ')}.`,
    ...(entry.cleaned
      ? ['The old credential bundle was cleaned up.']
      : entry.issue
        ? [`The pending revocation ledger entry remains for ${retry} to retry: ${entry.issue.message}.`]
        : [`The old credential bundle remains for ${retry} to retry.`]),
  ]);
  if (cleanup.length > 0) cleanup.push(...why);
  return [
    `Disconnected "${removed.alias}" from this machine. The stored credential is gone.`,
    ...cleanup,
    '',
    'The Slack app is still installed in your workspace. Remove it there through Slack’s own app settings —',
    'nothing here will do that for you.',
  ].join('\n');
}

/**
 * One value of a draft, in a row: escaped as the preview escapes it, never stripped as {@link cell} strips.
 *
 * A draft is the person's own outgoing text, so it is shown the way `renderChannelPreview` shows it — every hidden
 * character made visible as `<U+XXXX>` — and not the way a workspace's words are. Stripping was right for what Slack
 * sent and wrong here: `1\u200b0\u202e00` printed as `1000` in `draft show`, while `post prepare` printed the same
 * draft with both marks in it, so the draft was not shown as what it would post.
 */
function draftCell(value: string, width: number): string {
  return truncateDisplay(value, width);
}

/**
 * One draft as it would be posted: `draft show`.
 *
 * Its text is the payload's, decoded — what the channel would read — and never the words the file keeps as typed,
 * which nothing posts. Escaped as the preview's body is (see {@link draftCell}). A draft whose file was changed outside
 * agent-slack says so under it.
 */
export function renderDraft(draft: DraftView, color: boolean): string {
  const lines = [
    `${draft.draftId}  ${draftCell(draft.channel, 30)}${draft.threadTs ? ` (thread ${draftCell(draft.threadTs, 30)})` : ''}`,
    '',
    escapeForDisplay(draft.text ?? ''),
  ];
  // Each file as the preview will list it, less the hash: which file, how large, and where it is read from.
  if (draft.files !== undefined && draft.files.length > 0) {
    lines.push('');
    for (const file of draft.files) {
      lines.push(`file: ${draftCell(file.name, 80)} · ${describeSize(file.size)} · from ${draftCell(file.path, 200)}`);
    }
  }
  if (draft.problem) {
    lines.push(
      '',
      paint(color, 'yellow', `${draft.problem.message}.`),
      `Shown above is what it would post. ${draft.problem.hint}`,
    );
  }
  return lines.join('\n');
}

/**
 * The drafts held for a workspace, one line each: `draft list`.
 *
 * Each as it would be posted, as `draft show` gives it. One the gate refuses is on its own line with the gate's
 * words, and nothing of what the file holds — neither half is what would post.
 */
export function renderDrafts(drafts: readonly DraftView[], color: boolean): string {
  if (drafts.length === 0) return 'No drafts.';
  return drafts
    .map((draft) => {
      const head = `${draft.draftId}  ${draftCell(draft.channel, 30)}`;
      if (draft.text === undefined) {
        return `${head}  ${paint(color, 'yellow', cell(draft.problem?.message ?? 'cannot be posted', 200))}`;
      }
      const changed = draft.problem
        ? paint(color, 'yellow', '  · changed outside agent-communications; shown as it would post')
        : '';
      const count = draft.files?.length ?? 0;
      const files = count === 0 ? '' : paint(color, 'dim', `  · ${count} file${count === 1 ? '' : 's'}`);
      return `${head}  ${draftCell(draft.text, 60)}${files}${changed}${history(draft, color)}`;
    })
    .join('\n');
}

/**
 * What the approval records read say of a draft's current revision, after its line (design 2026-10-05 §D9): each
 * finding in its exact words, one for each content digest it was prepared with. Nothing when they say nothing.
 */
function history(draft: DraftView, color: boolean): string {
  return (draft.unsent ?? [])
    .map(
      (entry) => `\n    ${paint(color, entry.status === 'unsent' ? 'yellow' : 'dim', `this revision: ${entry.said}`)}`,
    )
    .join('');
}

/** "Preview it with: <post prepare>", located; with no command here, the tool from a chat and why. */
function previewIt(draft: SlackDraft, workspace: string, handoffs: CliHandoffs): string {
  return handoffsSentence(
    [handoffs.own(['post', 'prepare', '--workspace', workspace, '--draft', draft.draftId])],
    ([command]) => `Preview it with: ${command}`,
    `Preview it with slack_post_prepare from a chat, draftId ${draft.draftId}.`,
    commandText,
  );
}

/** What `draft create` wrote, and what to run next: nothing has gone anywhere yet. */
export function renderCreatedDraft(draft: SlackDraft, workspace: string, handoffs: CliHandoffs): string {
  const count = draft.files?.length ?? 0;
  const files = count === 0 ? '' : ` with ${count} file${count === 1 ? '' : 's'}`;
  return `Draft ${draft.draftId}${files}. Nothing has reached Slack.\n${previewIt(draft, workspace, handoffs)}`;
}

/** What `draft update` saved: a new revision, which no approval made before it covers. */
export function renderUpdatedDraft(draft: SlackDraft, workspace: string, handoffs: CliHandoffs): string {
  const count = draft.files?.length ?? 0;
  return [
    `Draft ${draft.draftId} saved${count === 0 ? '' : ` with ${count} file${count === 1 ? '' : 's'}`}, as a new revision: any approval it had no longer holds.`,
    previewIt(draft, workspace, handoffs),
  ].join('\n');
}

/**
 * What `post send` posted.
 *
 * A post of text alone is the one line it always was. A post with files says how many and where, and the message's ts
 * — or, when Slack had not attached the files to a message yet, that the ts is not known, in the words of the result's
 * own note — and then each file as Slack now has it: its id there, its name, its size and the hash that was sent.
 *
 * A note on a post with a ts is said after it: a record of the post that could not be written is something the person
 * at the terminal has to hear, and `--json` is not the only way they read this. A post with no note reads as it did.
 */
export function renderPosted(posted: PostedMessage | PostedFiles): string {
  const sentence = (note: string) => `${note.charAt(0).toUpperCase()}${note.slice(1)}.`;
  const after = posted.note === undefined ? '' : ` ${sentence(posted.note)}`;
  if (!('files' in posted)) {
    // No ts from Slack: the note says so ("sent; the provider returned no id"), and no ts is made up for the line.
    return posted.ts === undefined
      ? `Posted to ${posted.channel}.${after}`
      : `Posted to ${posted.channel} at ${posted.ts}.${after}`;
  }
  const count = `${posted.files.length} file${posted.files.length === 1 ? '' : 's'}`;
  const head =
    posted.ts === null
      ? `Posted ${count} to ${posted.channel}. ${sentence(posted.note ?? 'Slack did not say which message holds them')}`
      : `Posted ${count} to ${posted.channel} at ${posted.ts}.${after}`;
  return [
    head,
    ...posted.files.map(
      (file) => `  ${file.id}  ${truncateDisplay(file.name, 80)} · ${describeSize(file.size)} · sha256 ${file.sha256}`,
    ),
  ].join('\n');
}

/** What `edit send` and `delete send` did: the message, and anything else true of it, as `renderPosted` says it. */
export function renderChanged(done: EditedMessage | DeletedMessage, act: 'edit' | 'delete'): string {
  const after =
    done.note === undefined
      ? ''
      : ` ${done.note.charAt(0).toUpperCase()}${done.note.slice(1)}${/[.!?]$/.test(done.note) ? '' : '.'}`;
  const head = `${act === 'edit' ? 'Edited' : 'Deleted'} the message at ${done.ts} in ${done.channel}.${after}`;
  // An edit that changed the files says which the message has now, by id and name, as `post send` lists a post's.
  const files = 'files' in done ? done.files : undefined;
  if (files === undefined) return head;
  if (files.length === 0) return `${head}\n  It has no files now.`;
  return [head, ...files.map((file) => `  ${file.id}  ${truncateDisplay(file.name, 80)}`)].join('\n');
}

/** What `draft delete` removed — and, for a draft nobody could read, that what it said is gone unseen. */
export function renderDeletedDraft(deleted: DeletedDraft): string {
  if (!deleted.unreadable) return `Deleted ${deleted.draftId}.`;
  return deleted.workspaceConfirmed
    ? `Deleted ${deleted.draftId}. It could not be read, so what it said was never shown and is gone now.`
    : `Deleted ${deleted.draftId}. It could not be read and did not say which workspace it belonged to, so it was removed on its id alone; what it said is gone.`;
}

const FAILED: { text: string; colour: Parameters<typeof paint>[1] } = { text: 'fail', colour: 'red' };

const MARKS: Record<string, { text: string; colour: Parameters<typeof paint>[1] }> = {
  ok: { text: 'ok  ', colour: 'green' },
  // Dim, not yellow: this is "nobody looked", and a diagnostic that warns on every healthy install is one people
  // stop reading.
  unknown: { text: '?   ', colour: 'dim' },
  warn: { text: 'warn', colour: 'yellow' },
  fail: FAILED,
};

export function renderDoctor(result: DoctorResult, color: boolean): string {
  const lines = result.checks.map((check) => {
    const mark = MARKS[check.status] ?? FAILED;
    const fix = check.fix
      ? `\n${check.fix
          .split('\n')
          .map((line) => `      ${paint(color, 'dim', `fix: ${line}`)}`)
          .join('\n')}`
      : '';
    return `${paint(color, mark.colour, mark.text)}  ${check.title}: ${check.detail}${fix}`;
  });
  const { ok, unknown, warn, fail } = result.summary;
  const counts = [`${ok} ok`, unknown > 0 ? `${unknown} not checked` : '', `${warn} to look at`, `${fail} broken`]
    .filter(Boolean)
    .join(' · ');
  lines.push('', counts);
  return lines.join('\n');
}

/**
 * The link, and what to do with it.
 *
 * The URL goes on its own line with nothing wrapped around it: a URL broken across two lines by a terminal is a
 * URL that does not paste. `--finish` is printed only for the detached form, because the interactive one is
 * already waiting and telling somebody to run a second command would send them to a flow this process has
 * claimed.
 */
export function renderSignInStarted(
  started: StartedSignIn,
  reauth: boolean,
  color: boolean,
  handoffs: CliHandoffs,
): string {
  const lines = [
    paint(color, 'bold', `${reauth ? 'Re-authorise' : 'Connect'} ${started.alias} (${started.mode})`),
    '',
    'Open this and approve it in Slack:',
    '',
    `  ${started.authUrl}`,
    '',
    `It expires at ${started.expiresAt}.`,
  ];
  if (!started.listener) {
    lines.push(
      '',
      handoffsSentence(
        [handoffs.own(['workspace', ...(reauth ? ['reauth', started.alias] : ['add']), '--finish', started.flowId])],
        ([command]) => `Then finish it with:\n  ${command}`,
        `Then finish it with slack_workspace_finish from a chat, flowId ${started.flowId}.`,
        commandText,
      ),
    );
  } else {
    lines.push('', paint(color, 'dim', 'Waiting for the browser…'));
  }
  return lines.join('\n');
}

/**
 * How to make the Slack app, with the port already in it.
 *
 * The port is the step people get wrong: Slack matches redirect URLs exactly, so a manifest made with one port
 * and a sign-in run with another fails at the redirect with a message about the redirect URI and no hint that two
 * numbers had to match. Printing the exact next command, port included, is the fix.
 */
/** A workspace's mode, what its recorded grant can do, and what moving it either way takes. */
export function renderMode(report: ModeReport, color: boolean): string {
  const lines = [
    `${paint(color, 'bold', report.alias)} is connected in ${paint(color, 'bold', report.mode)} mode.`,
    report.canActOutward
      ? `The grant recorded at sign-in can act in Slack: ${report.outwardScopes.join(', ')}.`
      : 'The grant recorded at sign-in cannot post, upload or react — Slack refuses it.',
  ];
  const steps = (title: string, list: readonly string[]) =>
    list.length === 0 ? [] : ['', title, ...list.map((step, i) => `  ${i + 1}. ${step}`)];
  lines.push(...steps('To let it post (the change is approved before its sign-in starts):', report.toSend));
  lines.push(...steps('To take posting away again:', report.toRead));
  return lines.join('\n');
}

export function renderSteps(title: string, steps: readonly string[], color: boolean): string {
  return [paint(color, 'bold', title), ...steps.map((step, i) => `  ${i + 1}. ${step}`)].join('\n');
}

/**
 * `workspace mode <name> send` before the app has been updated: why nothing started, the app step with its manifest,
 * and the command that follows it.
 *
 * The manifest is printed whole, because pasting it is the step; and the reason comes first, because "nothing
 * happened" is otherwise read as a fault rather than as the order Slack requires.
 */
export function renderAppUpdateNeeded(result: AppUpdateNeeded, color: boolean, handoffs: CliHandoffs): string {
  const { manifest } = result;
  return [
    paint(color, 'bold', `"${result.alias}" cannot post yet, and its app comes first.`),
    `Its recorded grant has no posting scope, so nothing shows its app now offers one — and a sign-in would be granted read again. Nothing was changed.`,
    '',
    renderManifestHelp(
      'send',
      manifest.port,
      color,
      { workspace: result.alias, manifestUrl: manifest.manifestUrl },
      handoffs,
    ),
    '',
    // As the operation built it: PKCE off for a workspace that signs in with its app's client secret (`appManifestFor`).
    renderManifest('send', manifest.redirectUrl, { pkce: manifest.manifest.oauth_config.pkce_enabled }).trimEnd(),
    '',
    ...(result.terminalAlternative === null
      ? []
      : [
          paint(
            color,
            'dim',
            `Or, with an app configuration token, at a terminal: ${handoffText(result.terminalAlternative)} — never paste that token into a chat.`,
          ),
          '',
        ]),
    handoffsSentence(
      [handoffs.own(['workspace', 'mode', result.alias, 'send', '--app-updated', '--port', String(manifest.port)])],
      ([command]) => `Once it is saved:\n  ${command}`,
      'Once it is saved, move it with slack_mode_set and appUpdated, from a chat.',
      commandText,
    ),
  ].join('\n');
}

/** A workspace's two policies, where each comes from, and what changed. */
export function renderPolicies(result: PolicyResult, color: boolean): string {
  const from = (setOn: 'workspace' | 'default') =>
    paint(color, 'dim', setOn === 'default' ? '(the default)' : '(set on it)');
  const lines = [
    `${paint(color, 'bold', result.alias)}`,
    `  posts and reactions  ${result.sendPolicy} ${from(result.sendPolicySetOn)}`,
    `  changes to it        ${result.changePolicy} ${from(result.changePolicySetOn)}`,
  ];
  if (result.changed) {
    lines.push('', `Changed from: posts ${result.previous.sendPolicy}, changes ${result.previous.changePolicy}.`);
  }
  // What a change to never did to the approvals prepared before it.
  const fenced = result.fenced === undefined ? [] : describeFenceReport(result.fenced);
  if (fenced.length > 0) lines.push('', ...fenced);
  return lines.join('\n');
}

export function renderManifestHelp(
  mode: string,
  port: number,
  color: boolean,
  target: { workspace: string | null; manifestUrl: string | null } | undefined,
  handoffs: CliHandoffs,
  /** True when this call chose the port for a new app: then it is said to be that app's, in place of "keep it". */
  portChosen = false,
): string {
  const { workspace, manifestUrl } = target ?? { workspace: null, manifestUrl: null };
  const named = workspace === null ? [] : ['--workspace', workspace];
  /*
   * For a workspace already connected, the app to change is the one it signed in through — so the steps are to edit
   * that app, never to create one. A new app is a new installation, and the workspace would go on behaving exactly as
   * before under the old one.
   */
  const steps =
    workspace === null
      ? [
          '1. Open https://api.slack.com/apps and choose "Create New App" → "From a manifest".',
          '   (Changing the mode of a workspace already connected? Open its existing app → "App Manifest" instead,',
          '   replace the manifest with the JSON below and save — the same app, not a new one.)',
          '2. Pick your workspace, then paste the JSON below.',
          '3. Create the app. On "Basic Information", copy the Client ID.',
          '',
          paint(color, 'dim', 'The Client ID is the only thing you need from that page. It is not a secret, and there'),
          paint(color, 'dim', 'is no client secret to copy: this signs in with PKCE, which replaces one.'),
          '',
          handoffsSentence(
            [handoffs.own(['workspace', 'add', '<name>', '--client-id', '<the Client ID>', '--port', String(port)])],
            ([command]) => `Then connect it:\n  ${command}`,
            `Then connect it with slack_workspace_add from a chat, with the Client ID and port ${port}.`,
            commandText,
          ),
        ]
      : [
          manifestUrl === null
            ? `1. Open https://api.slack.com/apps and the app "${workspace}" was connected through → "App Manifest". (It signed in before its app was recorded, so there is no direct link.)`
            : `1. Open ${manifestUrl} — the manifest of the app "${workspace}" was connected through.`,
          '2. Replace the manifest there with the JSON below, and save — the same app, not a new one.',
        ];
  return [
    paint(color, 'bold', `A Slack app for "${mode}" access`),
    '',
    ...steps,
    '',
    paint(
      color,
      'dim',
      portChosen
        ? chosenPortSentence(port)
        : `Keep --port ${port}: Slack matches the redirect URL in this manifest exactly.`,
    ),
    '',
    mode === 'read'
      ? paint(
          color,
          'dim',
          handoffsSentence(
            // For a connected workspace, named: the manifest of its app as it is, PKCE and all (`appManifestFor`).
            [handoffs.own(['manifest', ...named, '--mode', 'send', '--port', String(port)])],
            ([send]) =>
              `This app can read, search and draft, and Slack itself refuses it any post. For one that can post after your approval, print ${send} — and for a workspace already connected, update this same app with it first: a token can only be granted what its app offers.`,
            'This app can read, search and draft, and Slack itself refuses it any post. For one that can post after your approval, slack_manifest prints it for send — and for a workspace already connected, update this same app with it first: a token can only be granted what its app offers.',
          ),
        )
      : paint(
          color,
          'dim',
          handoffsSentence(
            [
              handoffs.own(['manifest', ...named, '--mode', 'read', '--port', String(port)]),
              handoffs.own([
                'workspace',
                'mode',
                workspace ?? '<name>',
                'send',
                '--app-updated',
                '--port',
                String(port),
              ]),
            ],
            ([read, move]) =>
              `This app can post, upload and react, each only after your approval. ${read} prints one that cannot post at all. To move an existing workspace from read, update its app with this manifest first, then run ${move}.`,
            'This app can post, upload and react, each only after your approval. slack_manifest prints one for read that cannot post at all. To move an existing workspace from read, update its app with this manifest first, then call slack_mode_set with appUpdated from a chat.',
          ),
        ),
  ].join('\n');
}

/**
 * The manifest of an app that signs in with its client secret (PKCE off): the operation's own steps, numbered, and its
 * notes — so a person at a terminal and an agent reading `slack_manifest` are told the same thing.
 *
 * Not the PKCE app's text, which says there is no client secret to copy and connects without `--with-client-secret`:
 * both are false here. Why the app must be new comes first, because pasting this on an existing app is the mistake to
 * prevent; and no step offers to move an existing workspace onto it, which is that same mistake.
 */
export function renderClientSecretManifestHelp(result: ManifestResult, color: boolean): string {
  return [
    paint(color, 'bold', `A Slack app for "${result.mode}" access, signed in with its client secret`),
    '',
    ...result.notes.map((note) => paint(color, 'dim', note)),
    ...(result.notes.length > 0 ? [''] : []),
    ...result.steps.map((step, i) => `${i + 1}. ${step}`),
    ...(result.portFrom === 'chosen'
      ? []
      : [
          '',
          paint(color, 'dim', `Keep --port ${result.port}: Slack matches the redirect URL in this manifest exactly.`),
        ]),
  ].join('\n');
}

/**
 * The organisation's agent app (CUE-493): the operation's own steps and notes, as `slack_manifest` returns them, so the
 * administrator at a terminal and an agent reading the tool are told the same thing. Steps first — they are what to do —
 * then what to weigh before sharing the token.
 */
export function renderAgentManifestHelp(result: AgentManifestResult, color: boolean): string {
  return [
    paint(color, 'bold', "Your organisation's agent app: one bot-only app, whose token members paste"),
    '',
    ...result.steps.map((step, i) => `${i + 1}. ${step}`),
    '',
    ...result.notes.map((note) => paint(color, 'dim', note)),
  ].join('\n');
}

// ── The app itself ───────────────────────────────────────────────────────────────────────────────────────────

/**
 * What `app update` did, and — first, before the next step — what it did not do.
 *
 * The line people misread is the one about the token: an app updated to `send` sounds like a workspace that can
 * post, and it is not one until a person signs in again. So that is said in words, with the workspace's actual mode.
 */
export function renderAppUpdated(result: AppUpdated, color: boolean): string {
  const lines = [
    `${paint(color, 'green', '✓')} Slack app ${result.appId} now carries the ${paint(color, 'bold', result.mode)} manifest for "${result.alias}".`,
    `  redirect  ${result.redirectUrl}`,
    `  manifest  ${result.manifestPage}`,
  ];
  if (result.permissionsUpdated !== undefined) {
    lines.push(
      `  Slack reports ${result.permissionsUpdated ? 'that its permissions changed' : 'no change to its permissions'}.`,
    );
  }
  lines.push(
    '',
    `This changes what the app may ask for, not what any token already issued can do: "${result.alias}" is still in ${paint(color, 'bold', result.workspaceMode)} mode.`,
  );
  if (result.next.length === 0) {
    lines.push(paint(color, 'dim', 'Nothing else to do.'));
  } else {
    lines.push('', 'Next:', ...result.next.map((step, i) => `  ${i + 1}. ${step}`));
  }
  return lines.join('\n');
}

/** What `app create` made, the one command to run next, and which of Slack's secrets were dropped unseen. */
export function renderAppCreated(result: AppCreated, color: boolean): string {
  const lines = [
    `${paint(color, 'green', '✓')} Created Slack app ${result.appId} from the ${paint(color, 'bold', result.mode)} manifest.`,
    `  Client ID  ${result.clientId}  ${paint(color, 'dim', '(not a secret)')}`,
    `  redirect   ${result.redirectUrl}`,
    `  manifest   ${result.manifestPage}`,
  ];
  if (result.secretsDiscarded.length > 0) {
    lines.push(
      '',
      paint(
        color,
        'dim',
        `Slack also returned its ${result.secretsDiscarded.join(', ')}. None was kept or shown: signing in with PKCE needs none of them.`,
      ),
    );
  }
  lines.push('', 'Connect a workspace through it:', `  ${handoffText(result.next)}`);
  if (result.mode === 'send') {
    lines.push(
      paint(color, 'dim', 'That asks for your approval first: a workspace that can post is a person’s decision.'),
    );
  }
  lines.push(
    '',
    paint(color, 'dim', `Keep --port ${result.port}: Slack matches the redirect URL in this app exactly.`),
  );
  return lines.join('\n');
}

// ── Reading ──────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * A read, printed.
 *
 * Two things are non-negotiable in everything below. The bound is always stated — a list that stopped early says
 * so, because "nothing else was said" and "nothing else was read" look identical in a terminal and only one of
 * them is usually true. And a message whose two halves disagree is marked where it is shown, not in a footnote:
 * that mismatch is the shape an instruction takes when it is meant for a model and not for the room.
 */

/**
 * The channels a workspace can see. With none, the same list with the ones it is not in: this installation's own
 * command for `workspace`, located (`handoffs`), or the tool from a chat and why there is no command here.
 */
export function renderChannels(
  result: ChannelsResult,
  color: boolean,
  handoffs: CliHandoffs,
  workspace: string,
): string {
  if (result.channels.length === 0) {
    return paint(
      color,
      'dim',
      handoffsSentence(
        [handoffs.own(['channels', '--workspace', workspace, '--all'])],
        ([command]) => `No channels. ${command} includes ones you are not in.`,
        'No channels. slack_channels with `all` includes ones you are not in.',
      ),
    );
  }
  const lines = [paint(color, 'bold', `${'CHANNEL'.padEnd(30)} ${'KIND'.padEnd(9)} MEMBERS  TOPIC`)];
  for (const channel of result.channels) {
    const kind = channel.isIm ? 'dm' : channel.isMpim ? 'group dm' : channel.isPrivate ? 'private' : 'public';
    const name = channel.isIm ? `(dm ${channel.withUserId ?? '?'})` : `#${channel.name?.text ?? channel.id}`;
    const members = channel.memberCount === undefined ? '' : String(channel.memberCount);
    lines.push(
      `${cell(name, 30).padEnd(30)} ${kind.padEnd(9)} ${members.padStart(7)}  ${cell(channel.topic?.text ?? '', 40)}`,
    );
  }
  if (!result.complete) lines.push('', paint(color, 'dim', 'More remain. Ask for a larger --limit to see further.'));
  return lines.join('\n');
}

function renderRow(row: ReadRow, color: boolean): string {
  const who =
    row.author?.displayName?.text ?? row.author?.realName?.text ?? row.message.userId ?? row.message.botId ?? 'unknown';
  const head = `${paint(color, 'bold', cell(who, 24))}  ${paint(color, 'dim', row.message.ts)}`;
  const marks: string[] = [];
  if (row.message.mismatch) marks.push(paint(color, 'yellow', 'text and blocks disagree'));
  if (row.message.unrenderable) marks.push(paint(color, 'yellow', 'part of this message could not be shown'));
  if (row.message.attribution.app) {
    const app = row.message.attribution.appName?.text ?? row.message.attribution.botId ?? 'an app';
    const chosen = row.message.attribution.chosenName?.text;
    marks.push(paint(color, 'yellow', chosen ? `posted by ${app}, under the name “${chosen}”` : `posted by ${app}`));
  }
  if (row.message.attribution.external) marks.push(paint(color, 'yellow', 'from outside this workspace'));
  if (row.message.tokensNeutralised > 0) {
    marks.push(paint(color, 'yellow', `${row.message.tokensNeutralised} token(s) defused`));
  }
  if (row.message.truncated) marks.push(paint(color, 'dim', 'truncated'));
  if (row.message.editedTs) marks.push(paint(color, 'dim', 'edited'));
  const body = row.message.enveloped
    .split('\n')
    .map((line: string) => `  ${cell(line, 110)}`)
    .join('\n');
  const parts = [`${head}${marks.length > 0 ? `  ${marks.join(' · ')}` : ''}`, body];
  if (row.message.mismatch && row.message.fallback) {
    parts.push(paint(color, 'dim', `  notification said: ${cell(row.message.fallback, 100)}`));
  }
  for (const unfurl of row.message.unfurls) {
    parts.push(
      paint(
        color,
        'dim',
        `  ↳ unfurled from ${cell(unfurl.url, 60)}: ${cell(unfurl.title?.text ?? unfurl.text?.text ?? '', 60)}`,
      ),
    );
  }
  if (row.message.replyCount)
    parts.push(
      paint(color, 'dim', `  ${row.message.replyCount} repl${row.message.replyCount === 1 ? 'y' : 'ies'} in thread`),
    );
  return parts.join('\n');
}

export function renderHistory(result: HistoryResult, color: boolean): string {
  const name = result.channel?.name?.text ? `#${result.channel.name.text}` : (result.channel?.id ?? 'channel');
  const window = [
    `newest ${result.rows.length} of up to ${result.window.limit}`,
    result.window.oldest ? `since ${result.window.oldest}` : null,
    result.window.latest ? `until ${result.window.latest}` : null,
  ]
    .filter(Boolean)
    .join(' · ');
  const lines = [paint(color, 'bold', `${name} · ${window}`), ''];
  if (result.rows.length === 0) lines.push(paint(color, 'dim', 'Nothing in the window read.'));
  lines.push(...result.rows.map((row) => renderRow(row, color)));
  if (!result.complete) {
    lines.push('', paint(color, 'dim', 'More remain beyond this window — this is not the whole channel.'));
  }
  return lines.join('\n\n');
}

export function renderThread(result: ThreadResult, color: boolean): string {
  const lines: string[] = [];
  if (result.parent) lines.push(renderRow(result.parent, color));
  lines.push(paint(color, 'dim', `— ${result.replies.length} repl${result.replies.length === 1 ? 'y' : 'ies'} —`));
  lines.push(...result.replies.map((row) => renderRow(row, color)));
  if (!result.complete) lines.push(paint(color, 'dim', 'More replies remain.'));
  return lines.join('\n\n');
}

export function renderSearch(result: SearchResult, color: boolean): string {
  const head = paint(
    color,
    'bold',
    `${result.hits.length} shown${result.total === undefined ? '' : ` of about ${result.total}`} · ${cell(result.query, 60)}`,
  );
  if (result.hits.length === 0) {
    return [head, paint(color, 'dim', 'Nothing matched the query as Slack read it.')].join('\n');
  }
  const lines = [head, ''];
  for (const hit of result.hits) {
    lines.push(`${paint(color, 'dim', `#${hit.channelName ?? hit.channelId ?? '?'}`)}\n${renderRow(hit, color)}`);
  }
  if (!result.complete) lines.push('', paint(color, 'dim', 'More pages remain.'));
  return lines.join('\n\n');
}

export function renderPeople(result: PeopleResult, color: boolean): string {
  const lines = [paint(color, 'bold', `${'NAME'.padEnd(28)} ${'REAL NAME'.padEnd(28)} KIND`)];
  for (const person of result.people) {
    const kind = person.deleted ? 'deactivated' : person.isBot ? 'bot' : person.isAdmin ? 'admin' : 'member';
    lines.push(
      `${cell(person.displayName?.text ?? person.id, 28).padEnd(28)} ${cell(person.realName?.text ?? '', 28).padEnd(28)} ${kind}`,
    );
  }
  if (!result.complete) lines.push('', paint(color, 'dim', 'More remain.'));
  return lines.join('\n');
}

/** Discover people's batch of a workspace: who, in how many conversations, and when last; then how far it got. */
export function renderConversationPeople(result: ConversationPeopleResult, color: boolean): string {
  const unwrapped = (name: string | null): string =>
    name === null
      ? ''
      : (/^<untrusted-content[^>\n]*>\n([\s\S]*)\n<\/untrusted-content[^>]*>$/.exec(name)?.[1] ?? name);
  const lines = [paint(color, 'bold', `${'NAME'.padEnd(28)} ${'EMAIL'.padEnd(32)} CONVERSATIONS`)];
  for (const person of result.people) {
    const name = unwrapped(person.displayName) || unwrapped(person.realName) || person.userId;
    lines.push(`${cell(name, 28).padEnd(28)} ${cell(person.email ?? '—', 32).padEnd(32)} ${person.conversations}`);
  }
  const left = result.leftOut;
  lines.push(
    '',
    paint(
      color,
      'dim',
      `${result.conversations} conversations read of ${result.of}; left out: ${left.bots} bots, ${left.deleted} deactivated, ${left.strangers} from elsewhere, ${left.bigChannels} big channels, ${left.quiet} quiet.`,
    ),
  );
  if (!result.emails) lines.push(paint(color, 'dim', 'No emails: this workspace has not granted them. Sign in again.'));
  if (result.cursor !== null) lines.push(paint(color, 'dim', `More: --cursor ${result.cursor}`));
  return lines.join('\n');
}

/** Discover workflows' batch of a workspace: each message of yours with what it answered, then how far it got. */
export function renderYourThreads(result: YourThreadsResult, color: boolean): string {
  const unwrapped = (text: string | null): string =>
    text === null
      ? ''
      : (/^<untrusted-content[^>\n]*>\n([\s\S]*)\n<\/untrusted-content[^>]*>$/.exec(text)?.[1] ?? text);
  const lines = [paint(color, 'bold', `${'WHERE'.padEnd(24)} ${'ANSWERED'.padEnd(40)} YOURS`)];
  for (const item of result.items) {
    const where = unwrapped(item.conversation.name) || item.conversation.kind;
    const answered =
      item.answered === null
        ? '—'
        : `${unwrapped(item.answered.author.name) || item.answered.author.id}: ${unwrapped(item.answered.text)}`;
    lines.push(
      `${cell(where, 24).padEnd(24)} ${cell(answered, 40).padEnd(40)} ${cell(unwrapped(item.yours.text), 40)}`,
    );
  }
  lines.push(
    '',
    paint(
      color,
      'dim',
      `${result.items.length} of your messages in ${result.conversations} conversations; ${result.read} read of about ${result.total}.`,
    ),
  );
  if (!result.complete) lines.push(paint(color, 'dim', 'Stopped at the most a span is read for.'));
  if (result.cursor !== null) lines.push(paint(color, 'dim', `More: --cursor ${result.cursor}`));
  return lines.join('\n');
}

/** `icon make`: the file made, then the two steps the person takes with it, then that nothing else changed. */
export function renderAgentIcon(result: AgentIconResult, color: boolean): string {
  return [
    `made ${result.path} · ${result.width} × ${result.height} PNG · ${sizeOf(result.bytes)}`,
    `suggested name ${result.suggestedName}`,
    '',
    renderSteps('Next:', result.steps, color),
    '',
    paint(color, 'dim', 'Nothing was uploaded, and nothing changed in Slack or in the configuration.'),
  ].join('\n');
}

export function renderFiles(result: FilesResult, color: boolean): string {
  if (result.files.length === 0) return paint(color, 'dim', 'No files this account can see.');
  const lines = [paint(color, 'bold', `${'NAME'.padEnd(36)} ${'TYPE'.padEnd(24)} SIZE      ID`)];
  for (const file of result.files) {
    const size = file.size === undefined ? '' : `${Math.ceil(file.size / 1024)} KB`;
    const shared = file.publicUrlShared ? paint(color, 'yellow', ' · public link') : '';
    lines.push(
      `${cell(file.name ?? file.title ?? file.id, 36).padEnd(36)} ${cell(file.mimetype ?? '', 24).padEnd(24)} ${size.padStart(8)}  ${file.id}${shared}`,
    );
  }
  if (!result.complete) lines.push('', paint(color, 'dim', `More remain — ask for page ${result.page}.`));
  return lines.join('\n');
}

/** Where a file came from, in Slack's ids: the message it was shared in, or why that is not known. */
function sharedIn(file: { channel: string | null; ts: string | null; lookupFailed: string | null }): string {
  if (file.channel !== null && file.ts !== null) return `shared in ${file.channel} at ${file.ts}`;
  return file.lookupFailed === null ? 'shared in no message Slack lists' : 'its message could not be looked up';
}

/**
 * The question a download asks before it saves anything, as Gmail's is shown: each file — its size, who uploaded it
 * and where, the name they gave it and the name they go by, both wrapped — then the three places, the first two by
 * their paths.
 */
export function renderFileDownloadQuestion(question: FileDownloadQuestion, color: boolean): string {
  const lines: string[] = [];
  for (const [index, file] of question.files.entries()) {
    const size = file.size === null ? 'size not given' : sizeOf(file.size);
    lines.push(
      `${paint(color, 'dim', String(index + 1).padStart(2))} ${size} · ${file.fileId} · uploaded by ${file.uploader.id ?? 'unknown'} · ${sharedIn(file)}${
        file.riskFlags.length ? paint(color, 'yellow', `  [${file.riskFlags.join(', ')}]`) : ''
      }`,
      file.name,
    );
    if (file.uploader.name !== null) lines.push(file.uploader.name);
  }
  for (const skip of question.skipped) lines.push(paint(color, 'yellow', `not saved ${skip.fileId}: ${skip.reason}`));
  if (!question.complete) {
    lines.push(paint(color, 'yellow', 'More files remained than --max-files allows; not every file is listed.'));
  }
  lines.push('', question.question);
  return lines.join('\n');
}

/**
 * A download, as Gmail's is shown: each path, its size, who uploaded it and where, then the name the uploader gave the
 * file, still in its envelope; what was skipped and why; and the folder it was all saved in.
 */
export function renderFileDownload(result: FileDownloadResult, color: boolean): string {
  const lines: string[] = [];
  for (const file of result.files) {
    // A path that ends in the uploader's words is wrapped, and gets lines of its own rather than sitting in the tool's.
    const wrapped = file.path.startsWith('<untrusted-content');
    lines.push(
      `saved ${wrapped ? `in ${result.folder}` : file.path} · ${sizeOf(file.size)} · uploaded by ${file.uploader.id ?? 'unknown'} · ${sharedIn(file)}${
        file.riskFlags.length ? paint(color, 'yellow', `  [${file.riskFlags.join(', ')}]`) : ''
      }`,
      ...(wrapped ? [file.path] : []),
      file.name,
    );
    // Without a message because it could not be learnt, not because it has none: said, so it is not read as the latter.
    if (file.lookupFailed !== null) {
      lines.push(paint(color, 'yellow', `the message it was shared in could not be looked up: ${file.lookupFailed}`));
    }
  }
  for (const skip of result.skipped) lines.push(paint(color, 'yellow', `skipped ${skip.fileId}: ${skip.reason}`));
  // What the person should know before opening any of them: a rename, a flag, a mark that could not be made.
  for (const warning of result.warnings) lines.push(paint(color, 'yellow', `! ${warning}`));
  if (!result.complete) {
    lines.push(paint(color, 'yellow', 'More files remained than --max-files allowed; not every file was saved.'));
  }
  lines.push(
    '',
    result.folder === null
      ? 'Nothing was saved.'
      : `${result.files.length} file(s), ${sizeOf(result.totalBytes)}, saved in ${result.folder}.`,
    paint(color, 'dim', 'Nothing was opened or run.'),
  );
  return lines.join('\n');
}

// Shared with the Gmail package, from core: one renderer for one result shape.
export { renderInstall } from '@agentcomms/core';
