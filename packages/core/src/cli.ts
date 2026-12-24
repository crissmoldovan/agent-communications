#!/usr/bin/env node
import type { main as programMain } from './cli-program.ts';
import { VERSION } from './version.ts';

/**
 * `agentcomms` — the provider-neutral command: where things live, whether this machine is healthy, what was written
 * to mailboxes, which approvals exist, moving secrets between backends, the change policy, and registering the MCP
 * servers of every channel. A channel's own commands live in its own binary (`agent-gmail`, `agent-slack`, …).
 *
 * This file is its entry and its usage table; the program is `cli-program.ts`, loaded when a command runs. The desktop
 * app starts this CLI once for each read, and every run loaded every command's code — the update machinery, Search,
 * the organisation profiles, every operation — before its arguments were read, `--version` too. A sole `--version` is
 * answered here now, from `version.ts` alone, and the program loads each command's own code when that command runs.
 *
 * Nothing a library imports may import this file: it starts `main()` when the running script is called `cli.mjs`,
 * which is what every product's CLI is called.
 */

const HELP = `agent-communications core ${VERSION}

Usage — run these with this CLI, each as the words after its program:
  paths                         where config, state, data and downloads live
  doctor                        check this machine: Node, directories, secret store, and which MCP
                                clients start each server
  audit tail [--inbox <alias>] [--since <ISO time>] [--limit <n>]
  activity sessions [--since <ISO time|7d|12h>]
                                every agent session with activity: its folder, its client, when it was
                                first and last seen, and its calls by kind and outcome
  activity folders [--since <30d|7d|24h|ISO time>] [--until <ISO time>]
                                the folders agent sessions worked in, newest first: sessions, messages
                                read and written by account, Slack conversations read; never a
                                message's text, and refused to an agent
  activity people --workspace <word> [--since <30d|7d|ISO time>] [--until <ISO time>]
                                who a workspace's agent sessions met: the senders of messages they read
                                whole and the recipients of what they sent, by handle; never a message's
                                text, and refused to an agent
  activity writes --workspace <word> [--since <30d|7d|ISO time>] [--until <ISO time>]
                                what a workspace's agent sessions did, newest first: each post, reply,
                                draft, send and approval, and each read by its poster, with its project
                                and place; never a message's text, and refused to an agent
  activity show <session> [--kind <kind>] [--channel <channel>] [--account <name>] [--outcome <outcome>]
                                [--since <ISO time|7d|12h>]
                                one session's calls, newest first: what each touched — ids, and subjects
                                and senders as their senders wrote them — and how it ended; never a body
  activity mine [--kind <kind>] [--channel <channel>] [--account <name>] [--outcome <outcome>]
                                [--since <ISO time|7d|12h>] [--limit <n>]
                                the calls of the session this command runs in, its agent window's or
                                its own: the latest 50 of the last 24 hours, --limit 200 at most
  activity items [--since <ms|ISO time|7d|12h>] [--ids <id,…>]
                                every call that names an item, grouped by the item: a Gmail message
                                id, a Slack <channelId>/<ts>; which window, when, and the reply links
  activity transcript <session>  the last lines of a session's own transcript on this Mac (Claude Code's or Codex's),
                                its texts as their writers wrote them: read for you, stored nowhere
  activity settings             whether activity is recorded, how many days are kept, and what is held
  activity record on|off [--approval <id>]
                                off stops recording at once; on records again, and is approved first
  activity retention <days> [--approval <id>]
                                keep 1 to 365 days: fewer applies at once and deletes the older days;
                                more is approved first
  search status                 Search on this machine: on or off, the accounts, what is kept by count and
                                size and for how long, the local model, backups and disk encryption;
                                never what a message says
  search query <words…> [--person <id>] [--account <name>]… [--channel gmail|slack] [--since <when>]
                                [--until <when>] [--direction in|out|any] [--limit <n>]
                                what people asked, found by words and by meaning on this machine: the
                                best 20, 50 at most; a person's search, refused to an agent
  search people [--since <when>]
                                every person a message is kept from: their addresses and Slack users,
                                the latest name they gave, how many messages, when they last wrote
  search person <id> [--since <when>] [--limit <n>]
                                what one person sent, newest first, a line each
  search show <sourceId>        one kept message in full, and the replies sent to it
  search index [--budget <seconds>]
                                keep what agents read since the last run, make missing vectors for up to
                                30 seconds, and delete what is past Activity's days
  search rebuild [--budget <seconds>]
                                make every vector again from the kept text; the old ones serve meanwhile
  search link <person> <person> [--forget-apart]
                                the second person is the first: their handles join; only you join people.
                                Where you kept handles of theirs apart, it asks first: --forget-apart
                                joins them anyway, and forgets those pairs
  search unlink <handle>        an address or a Slack user becomes a person of its own again
  search label <person> <name>  the name you know someone by
  search add - --workspace <word>
                                keep a person with identities no message may name yet, or add some to one,
                                each seen in this workspace: the request on stdin, as JSON
  search aka <person> [--add <name> | --remove <name> | --hide <name> | --show <name>]
                                the names someone is also known as: add or remove your own, hide or show
                                a provider's
  search apart <handle> <handle> [--why not-them|separated]
                                keep two handles apart, so nothing joins or proposes them again
  search apart --forget <handle> <handle> | --list [--person <id>]
                                forget a pair, or list the pairs, every one or a person's
  search on [--approval <id>]   keep the words of new messages agents read for Activity's days, the text
                                encrypted and the words as keyed hashes: approved first
  search off                    keep nothing new: applies at once; what is kept goes when its days pass
  search accounts add <account>… [--approval <id>]
                                keep the messages of Gmail mailboxes and Slack workspaces, one or several:
                                approved first, all of them in one approval
  search accounts remove <account>
                                keep nothing more of it, and delete what is kept of it: applies at once
  search model set <address> [<model>] [--approval <id>]
                                search by meaning too, with a model your Ollama runs on this machine at
                                http://127.0.0.1:<port> — qwen3-embedding:0.6b (the default),
                                embeddinggemma or bge-m3: approved first
  search model none             words only: applies at once, and drops every vector
  search fill [--since <when>] [--confirm [--limit <n>]]
                                once, keep the messages agents read in the past 30 days: each read again
                                through its account's own read; says what first, and reads only with
                                --confirm, 10 reads a run; refused to an agent
  search delete --all --confirm
                                delete everything Search keeps, and its key: applies at once, and is
                                refused to an agent
  approvals list [--inbox <alias>] [--state <state>]
                                every approval and where it stands; the start of what a send that
                                crosses workspaces says only for the Agent Comms app itself (macOS)
  approvals revoke <approvalId>
  approval wait <approvalId> [--wait-seconds <n>]
                                wait for an approval to be usable or finished, and say where it stands:
                                30 seconds when left out, 300 at most, 0 for its status now
  approve <approvalId>          approve a configuration change or a standing approval at this terminal:
                                read it, type the code
  policy [--account <name> | --inbox <name>] [chat|confirm] [--approval <id>]
                                report or set the change policy: how a loosening is approved;
                                confirm applies at once, chat is approved first
  attach                        which files may be attached: the folders they may come from, the
                                paths they never may, and the built-in list
  attach roots add <folder> [--approval <id>]
                                let files under a folder be attached: approved first
  attach roots remove <folder>  stop attaching files from under a folder: applies at once
  attach deny add <path>        never attach files from a path: applies at once
  attach deny remove <path> [--approval <id>]
                                take one of your own deny entries away: approved first
  channels                      which declared servers exist, which are installed, and where they are registered
  connection list               every MCP connection: each place an app uses Agent Comms, its parts and accounts,
                                where its entry is and whether its key matches, and when it was last used
  connection show [<id>]        one connection, the Agent Comms running for it now, part by part, and how many
                                calls came through it today
  connection add --app <app> --name <name> [--parts <part,…>] [--folder <dir>] [--profile <dir>]
                                [--launcher managed|npx|local] [--approval <id>]
                                add a connection, with its own key, and register its one entry with the app:
                                approved first. --app is claude-code, claude-desktop, codex, cursor, gemini,
                                vscode or manual; a part is a server, then its account and read-only, as
                                gmail:cue/gmail:read-only; --folder is one project, for Claude Code only
  connection change <id> --parts <part,…> [--approval <id>]
                                every part it has from now on: taking away applies at once, giving more is
                                approved first
  connection rename <id> <name> rename it: applies at once
  connection key replace <id>   a new key, written into its entry, the old one stopping at once: applies at once
  connection remove <id>        remove it and its entry: its key stops working at once
  connection migrate [--client <client>] [--approval <id>]
                                move each app's separate Agent Comms entries into one connection that
                                reaches exactly what they reached, each removed entry saved first: approved
                                first. The tools then appear under that one entry: allow them again
  connection migrate --undo <id> [--approval <id>]
                                its parts as entries of their own again, and the connection taken out
  org add <file> [--for-other-addresses] [--adopt <client>] [--store keychain|file] [--approval <id>]
                                add an organisation's profile — its Google client and Slack apps,
                                beside what is here: approved first
  workspaces list               every workspace, with its accounts: one organisation made visible
  workspace show <word>         one workspace: its label, its profile, its accounts and its jobs
  workspace add <word> [--label <label>]
                                make an empty workspace, or give a word in use its record: applies at once;
                                a label is yours to give
  workspace remove <word>       take a workspace nothing belongs to: applies at once
  workspace adopt [--dry-run]   move this Mac over to workspaces, once: a record for each and each account
                                stamped with its own; yours alone, safe to run again, and --dry-run shows it
  workspace jobs <word> <judging|describe|analyse> <what it uses|none>
                                choose what a workspace uses for one job, among what is enabled there
  workspace label <word> <label>
                                what a workspace is called, here and in previews; yours alone
  workspace move <account> <word> [--approval <id>]
                                move an account to a workspace, renamed to its word: approved first, and every
                                workflow that watches it stops, to be approved again there
  account name <kind> <id> <label> [--identity <identity>]
                                what an account is called on your screens, for the identity it has now; its name
                                for agents stays. kind is gmail, slack, resend, whatsapp, linear or ai; yours alone
  account name <kind> <id> --reset
                                take that name away, so the account shows its email or its default name again
  account names                 the names you gave accounts, each with the identity it was given for; yours alone
  org list                      the organisation profiles added here
  org show <organisation>       one profile: its clients, which mailboxes use them, and any drift
  org check <organisation>      whether a profile's file still matches what was approved here; applies nothing
  org update <organisation> [--source <file>] [--for-other-addresses on|off] [--adopt <client>]
                                [--store keychain|file] [--approval <id>]
                                read a profile again and repair drift: a changed profile, a new
                                source, a looser update cap and --for-other-addresses on are
                                approved first; a tighter cap applies at once
  org remove <organisation> [--approval <id>]
                                forget a profile and the clients it made: approved first
  label                         how what an agent sends is labelled — "Jo Example (agent)" — and who
                                each kind of message appears to come from on each account
  label word <word> [--approval <id>]
                                the word after your name: agent, assistant, twin, minion, bot, fake or
                                AI; approved first
  label name <name>|--clear [--approval <id>]
                                your name, for where a channel has none of its own: approved first
  label --icon <emoji|none> [--approval <id>]
                                one emoji that leads the label — "🤖 Jo Example (agent)": added where
                                there was none it applies at once; taken away or changed, approved first
  label word <word|default> --account <account> [--approval <id>]
  label name <name>|--clear --account <account> [--approval <id>]
  label --icon <emoji|default> --account <account> [--approval <id>]
                                one account's own word, name or icon, in place of the defaults' — its own
                                name used there before the channel's; default or --clear follows the
                                defaults again: approved first, but an icon where there was none
  label --repeat-name on|off --account <account> [--approval <id>]
                                whether what an agent posts in a Slack workspace carries your name — Slack
                                shows it beside the post: the name part of label show, for one workspace
  label show <name|word|icon> on|off|default [<part> on|off|default …] [--account <account>] [--approval <id>]
                                which parts of the label show, by default or on one account (default
                                there follows the defaults): the word or the icon off, and the name off
                                where a Slack workspace's agent posts as the app, are approved first; an
                                account with neither the word nor an icon sends as you; the rest at once
  label show reset --account <account> [--approval <id>]
                                one account back to the defaults, every switch and value of its own: approved
                                first where it then shows less or other
  label custom <account>        give one account a label of its own, following the defaults until it is
                                changed: at once, since nothing that goes out changes
  label apply <change>… [--dry-run] [--approval <id>]
                                several changes reviewed as one, each one word — show.word=off,
                                word=twin, acme/slack:icon=🦉, acme/slack:custom, acme/gmail:reset:
                                what only adds applies at once; the rest is approved once, together;
                                --dry-run shows what each would do and writes nothing
  label rule add <account> [--conversation <id>] [--kinds <kind,…>] --as agent|me [--approval <id>]
                                who a kind of message appears to come from: --as me sends it as you,
                                unlabelled, and is approved first; --as agent applies at once
  label rule remove <account> [--conversation <id>] [--kinds <kind,…>] --as agent|me [--approval <id>]
                                take a rule away, as it is listed: an agent rule is approved first,
                                a me rule applies at once
  label icon <account> <:emoji:>|--clear [--approval <id>]
                                the workspace emoji the app's Slack posts show: approved first
  label style <account> app|labelled [--approval <id>]
                                how an agent's Slack messages look there: app, the default, posts as the
                                app with Slack's APP tag where it can; labelled posts every one as you,
                                labelled in its words, and is approved first; app applies at once
  behaviour                     what an agent may do: every rule, and what each account allows, across it
                                and in each conversation a rule names
  behaviour allow <account> <act,…|none> [--conversation <id>] [--approval <id>]
                                let an agent start only these acts there — post, reply, reaction, edit,
                                delete, file, send — or none: one that allows more is approved first,
                                one that only narrows applies at once
  behaviour clear <account> [--conversation <id>] [--approval <id>]
                                take a rule away, so the wider one holds there: approved first when that
                                allows more
  taking [<account>]            taking messages, per account: whether a session must take a message
                                before it acts on it, what a take says to the sender, and when a message
                                nobody took counts
  taking <account> --require on|off | --acknowledge eyes|nothing | --unclaimed <minutes> | --notify on|off
                                [--approval <id>]
                                one change: --require off and --acknowledge eyes are approved first;
                                --require on, --acknowledge nothing and the rest apply at once
  takes list [--since <ISO time|7d|12h>] [--account <name>] [--state open|offered|taken|done]
                                who has each message: every session's takes, offers, hand-backs and
                                done, with their folders, clients and notes — for you, never an agent
  takes release <account> <message>
                                end whoever has a message, at once: it is open to every session again
  takes give <account> <message> --window <id>
                                offer a message to one agent window for 15 minutes; it still takes it
  takes keep <account> <message>
                                handle a message yourself: every session is refused it until you release it
  standing list                 the standing approvals — what an agent may send without asking: each one's
                                contents by digest, places, limits and end, its uses in the last day and
                                its last acts
  standing narrow <id> [--keep <digest,…>] [--places <id,…>] [--per-thread <n>] [--per-hour <n>]
                                [--per-day <n>] [--per-sender <n>] [--expires <n>d]
                                keep fewer contents or places, lower a limit, or end it sooner: applies
                                at once, and never allows more
  standing revoke <id>          end one standing approval at once, and every act of it not yet sent
  standing off                  end every standing approval at once; loosening anything later revives none
  profile [<account>] [--conversation <id>…]
                                the writing profile an agent reads before it writes there: the files it
                                joins, in order, and which are written; --conversation repeats, one per
                                mail recipient and its @domain, or a DM's D… and the person's U…
  profile init [<account>] [--conversation <id>]
                                start the missing profile file for that place from a starter, and print
                                its path; never overwrites one, and no tool can do it for an agent
  mcp                           run the core MCP server on stdio (what an MCP client starts)
  mcp --connection <id>         run Agent Comms for one MCP connection on stdio: what an app's entry starts,
                                with the connection's key in its environment
  mcp --describe [--accounts <account>[,<account>…]] [--tenant <workspace>]
                                run Agent Comms for drafting a workflow on stdio: what Describe it starts for
                                its agent — read-only look-ups only, in the accounts named, and only in that
                                workspace when one is named; none without them
  install                       put Agent Comms' tools on this machine for the first time: core's runtime,
                                verified, and its launcher; registers no client, and is refused where
                                they are installed already, since changing them is an update
  channel install <channel> [--approval <id>]
                                put one channel's verified runtime and its launcher on this machine,
                                at this core's release; registers no client, is approved first, and is
                                refused where that channel is installed already
  mcp install --client <client> [--server <server>[,<server>…]] [--name <name>] [--account <account>|--inbox <inbox>|--workspace <workspace>] [--read-only]
                                [--launcher managed|npx|local] [--force]
                                [--print] [--no-verify] [--approval <id>]
                                register the core server, or other declared servers, and prove each starts;
                                several, separated by commas, are one preview and one approval, registered
                                in that order and stopped at the first that fails; --name and the pins are
                                for one server on its own
  mcp prune [--server <server>] [--dry-run] [--include-printed] [--approval <id>]
                                remove the managed runtimes that nothing uses: every managed server's,
                                listed by server, or with --server that one's
  mcp uninstall --client <client> --server <server>
                                take one server out of one client's configuration: applies at once,
                                and the client sees it once restarted
  update [--check] [--no-verify] [--no-backup] [--approval <id>]
                                bring every registration, runtime and global package to the latest
                                release, after a backup of Agent Comms' data; --check only says what is
                                behind; --no-backup goes on without the backup, and only a person can
  update --status               where updates stand here: level, pause, last check, latest and
                                running versions, and the background job; asks npm nothing
  update --level auto|every-14-days|never [--approval <id>]
                                how this machine updates: a level that updates less is approved
                                first; one that updates more applies at once
  update --pause [1|7|14]       hold every update notice on this machine for that many days (7);
                                asks nobody, and never holds a security fix
  update --resume               end a pause at once
  update --rollback [--approval <id>]
                                switch every stable launcher back to the release before; edits no client config
  update --background-job on|off [--approval <id>]
                                set up the per-user job that installs verified releases in the
                                background, approved first; off removes it at once
  update --background [--dry-run]
                                one background run, as the job starts it: a verified release past its
                                hold, installed, checked and switched to; --dry-run says what it would
                                do and why, and changes nothing
  backup list                   the backups of Agent Comms' data taken before updates, newest first;
                                the last 3 are kept, on this Mac, and the one taken before a restore
  backup create [--reason <words>]
                                back up Agent Comms' data now: settings, the secrets folder and the
                                whole state folder, the event service's and Search's databases among it
  backup restore <id> [--settings [--strictest]] [--replace-before-restore]
                                put a backup's data back — the event service's database, Search,
                                activity, drafts, takes — what is there now kept as before-restore;
                                never approvals, standing approvals, sends, the audit log or taint;
                                the event service comes back with collection, workflows, judge kinds
                                and subscribers off, and your own settings in it as they are now.
                                --settings repairs settings and secrets missing or unreadable here,
                                never one that reads, and voids every approval; a config.json that
                                is missing or does not parse comes back at its strictest, with no
                                secret, only with --strictest — without it, what it would do is shown
  secrets migrate --to keychain|file [--approval <id>]
  names migrate [--rename <old>=<new>] [--dry-run] [--approval <id>]

A change that loosens something or cannot be taken back — policy chat, attach roots add, attach deny remove, mcp
install and prune, channel install, update, secrets and names migrate, org add, update and remove, label word, name
and icon, label show word|icon off, label rule add --as me, label rule remove --as agent, label style labelled,
activity record on, a longer activity retention, taking --require off and --acknowledge eyes, search on, search
accounts add and search model set — is shown before it happens. At a terminal you approve it there; anything else gets
the preview and an approval id (exit 10), and runs the command again with --approval <id> once the person has agreed:
in the chat under the \`chat\` change policy, with \`approve\` under \`confirm\`. A tightening — policy confirm,
attach roots remove, attach deny add, label rule add --as agent, label rule remove --as me, label style app, label
show … on, activity record off, a shorter activity retention, taking --require on, search off, search accounts remove,
search model none and search delete — applies at once and asks nobody, and a --dry-run changes nothing. What an agent
may do is the same: behaviour allow or clear is shown first when it lets an agent do more anywhere, and applies at
once when it only narrows.

The Agent Comms app approves label word, name, rule, icon, style and show, behaviour allow and clear, taking, update
(and its --level, --rollback and --background-job), activity retention, channel install, mcp install, search on,
search accounts add and search model set itself: it shows the same preview and, once you press its confirm — on a Mac,
and for channel install once macOS has confirmed it is you — runs the same command with --app-approval <id>. That
counts only on macOS, from the app itself; anywhere else the command says to approve it at your terminal instead. It
never goes with --approval, and a tightening takes neither: it applies at once.

An approval an agent prepared can also be answered in the Agent Comms app or the Session Board app, on a Mac: each shows
it and answers it with its code (approve --app-show, then --app-answer). That is all the Session Board app may do here.

Search on this machine keeps the words of messages agents read, so you can find what each person asked. It is
yours alone: every search command but status, off, accounts remove and model none — delete too, since it cannot be
undone — is refused inside an MCP server's process and from an agent's shell, and no MCP tool reads what it keeps.
That refusal is a speed bump against agents, not a boundary against code running as you.

Backups are yours alone too: backup list, create and restore, and update --no-backup, are refused inside an MCP
server's process and from an agent's shell, and no MCP tool reaches them; a restore and update --no-backup also need
an interactive terminal or the Agent Comms app. Search's delete deletes every backup with it.

A standing approval lets an agent acknowledge a message that has just arrived without asking, within the contents,
places, limits and days you set. Slack's own standing add prepares one, and it is approved only with approve and the
code it shows, at a terminal, whatever the change policy. standing narrow, revoke and off only take away, so each
applies at once and asks nobody.

On auto, the default, this machine asks npm once a day whether a newer release is out; on every-14-days, at most
once every 14 days; on never, not at all. When one is out, a command says so in one line on stderr, at most once a
day for the machine, and runs; nothing is stopped for being behind. CI, AGENT_COMMS_UPDATE_CHECK=off and
AGENT_COMMS_UPDATES=never switch it all off for one process.

Options:
  --config-dir <dir>     use this configuration directory for this run
  --state-dir <dir>      use this state directory for this run
  --data-dir <dir>       use this managed-runtime data directory for this run
  --secrets-dir <dir>    use this file-secret directory for this run
  --downloads-dir <dir>  use this downloads root for this run
  --json        print the versioned JSON envelope
  --no-color    disable colour (also NO_COLOR, TERM=dumb)
  -h, --help    show this help
  -v, --version show the version

Exit codes: 0 ok · 1 unexpected, or a profile that needs a later release · 10 approval required
            64 usage · 65 bad data · 66 not found · 69 provider unavailable · 75 transient
            77 auth or scope missing · 78 config error
`;

/** The usage table, which the program prints for `--help`. */
export function helpText(): string {
  return HELP;
}

/** One command line, run by the program (`cli-program.ts`), loaded first: what tests and the parity drive call. */
export async function main(...args: Parameters<typeof programMain>): Promise<number> {
  const program = await import('./cli-program.ts');
  return program.main(...args);
}

const invokedDirectly =
  process.argv[1] !== undefined && /(?:^|[/\\])(?:cli\.(?:mjs|ts)|agentcomms)$/.test(process.argv[1]);
if (invokedDirectly) {
  const argv = process.argv.slice(2);
  // The version, as the program answers it — the sole argument — but before the program is loaded: the desktop app
  // asks it often, and it needs nothing a command runs.
  if (argv.length === 1 && (argv[0] === '--version' || argv[0] === '-v')) {
    process.stdout.write(`${VERSION}\n`);
    process.exitCode = 0;
  } else {
    main(argv).then(
      (code) => {
        process.exitCode = code;
      },
      (error: unknown) => {
        process.stderr.write(`error: ${error instanceof Error ? error.message : String(error)}\n`);
        process.exitCode = 64;
      },
    );
  }
}
