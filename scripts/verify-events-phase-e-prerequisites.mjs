#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import Ajv from '../packages/events-daemon/node_modules/ajv/dist/2020.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const VECTORS = 'packages/events-daemon/test/fixtures/b3-control-contract-v1';
const PREVIEW_FIXTURES = 'packages/events-daemon/test/fixtures/b3-approval-preview-v1';
/**
 * E owns this exact B3-v1 input inventory.  B3 is frozen here: a deliberate B3-v1 change updates its pin in the
 * same commit and records why in that commit, rather than silently weakening E's prerequisite gate.
 *
 * 0.30.0 (the action queue) is one such change, and only additive: the schema, the desktop request vectors and the
 * ordinary and seeded result vectors gain the eight `queue-*` owner wires, the `queue` target document, a rule's
 * optional `retention.queueMs` and a rule version's optional tightening preview. No existing branch changed.
 *
 * 0.31.0 (routing's lanes) is another, also only additive: the `queue` target document gains its optional
 * `lane: { name }`, and the schema and vectors gain the person's three `lane-*` owner wires (list, bind, unbind).
 *
 * 0.32.0 is another, also only additive: the schema and vectors gain the person's `judge-setup`, `provider-list`,
 * `provider-key-set` and `provider-key-remove` owner wires (judges set up in the app, owner decision 2026-10-26), and
 * the person's `messages-list` and `message-show` owner wires, their arguments and their entry grammar (a story per
 * message, 0.32.0 spec §3.6). No existing branch changed.
 *
 * 0.32.0's second security look (2026-10-26) widens one value of a branch 0.32.0 itself added: `judge-setup`'s result
 * `approvedBy`, which was always `desktop-app`, names where the person was — `desktop-app`, `desktop-app (test build)`,
 * `desktop-app (unattested)` or `terminal` — as the CLI established it. No branch an earlier release shipped changed.
 *
 * 0.33.0 (design §3.3) is another, also only additive: the AI providers gain `anthropic`, whose key Analyse's model
 * uses, while `judge-setup` keeps exactly Jev's two providers (`jevProvider`); and the schema and vectors gain the
 * person's `rule-analyse` owner wire, its arguments and its result; and the `judge-show` owner wire, one judge
 * version's exact canonical document, digest and state, for the rule editor. No existing branch changed.
 *
 * 0.33.0 (the Linear target, design §3.4) is another, also only additive. The provider key wires' provider, `aiProvider`,
 * gains `linear` beside the AI providers; `judge-setup` keeps `jevProvider`, since Linear serves no judge. The target
 * document gains its `linear` branch, and a delivery's target kind the value `linear`. The person's `integration-show`
 * owner wire (Settings → Integrations) is added, with its request and result vectors, and a delivery row its optional
 * `linear: { identifier, url }`.
 *
 * 0.33.0 (rules edited in the app, design §3.1) is another, also only additive: the schema and vectors gain the person's
 * `rule-approve` owner wire, which approves a rule's activation from the app after its preview, its arguments (the
 * approval and the digest the preview showed) and its result. No existing branch changed.
 *
 * 0.33.0's second security look (2026-10-26) narrows the value 0.32.0's second look widened: on Windows and Linux
 * nothing attests the app, and every person-only change from there is now sent to the terminal, so `judge-setup`'s
 * result `approvedBy` names `desktop-app`, `desktop-app (test build)` or `terminal`, and `rule-approve`'s the first two.
 * Neither ever names `desktop-app (unattested)`. No branch an earlier release shipped changed.
 *
 * 0.34.0 (Events → Service, design B4) is another, also only additive: the schema and vectors gain the person's
 * `enable-all-approve` owner wire, which approves switching the event service on — the activation `enable-all` prepared —
 * from the app after its preview, its arguments (the approval and the digest the preview showed) and its result, whose
 * `approvedBy` names `desktop-app` or `desktop-app (test build)`. No existing branch changed.
 *
 * 0.36.0 (workflows, design W19) is another, also only additive. The schema and vectors gain the person's owner wires
 * `runs-list`, `run-show` and `run-cancel` — a run's state, path, steps, waits and events, and its closed `summary`: the
 * project chosen, the issue made, a session found or started, how the turn ended; `projects-list`, `project-show`,
 * `project-add`, `project-update`, `project-remove` and `project-scan`, a project naming the sessions working in it,
 * busy or idle; `workflow-describe`; and `subscriber-approve`. They gain the wires an agent may call as well,
 * `rule-check`, `subscriber-enable`, `workflow-events-list` and `workflow-events-show`, and the terminal's secret
 * operations `subscriberSecretCreate`, `subscriberSecretRotate` and `subscriberUrlSet` for a webhook subscriber.
 * `rule-test` gains its optional `outcomes`, and its result and `rule-test-retained`'s may be a flow's try; `rule-show`
 * its optional `version`; a workflow document its optional `flow`; `subscriber-add|update` a subscriber's optional
 * `events` part and the `webhook` kind; an activation the `subscription` kind; a delivery's target kind, in
 * `deliveries list`, `delivery show` and a message's deliveries, the value `linear-change` — a workflow's change of the
 * Linear issue its run made — whose row may carry that issue's `linear: { identifier, url }`; and a message's decision
 * outcome a chained workflow's `awaiting-chain` and `not-chained`. The ordinary result vectors also show a webhook
 * subscriber's public `address` in `subscribers list`, whose entries the schema already holds as any JSON. The target
 * document is unchanged: a `linear-change` target is checked by the event service, not by B3 v1. The CLI's `workflow`
 * words (W22) reach no vector. No existing branch changed.
 *
 * 0.36.0's one word (design W22) changes no branch, only two example values the seeded vectors carry, as the event
 * service now writes them: `judge-setup`'s `destination` ("Messages your workflows choose …") and `rule-analyse`'s
 * `sent` ("The workflow's own text …"). Both stay plain strings in the schema.
 *
 * 0.36.0's subscriber state is another, also only additive: `addSubscriber` and `updateSubscriber`'s result `state`,
 * always `null` before, may also be `inert` — what `subscribers list` says of a version given events until the person
 * approves its subscription — and the ordinary webhook vector, regenerated from the owner, says so. A version given no
 * events still answers `null`. No existing branch changed.
 *
 * 0.36.0's ended holds are another, also only additive: a message's decision outcome, in `messages list` and `message
 * show`, gains `hold-expired` and `cancelled`, which holds have always written when a hold ends unanswered — its own
 * bound passed, or it was cancelled — and a story with one could not be read before. `rule-analyse`'s closed outcome
 * counts keep their five. No existing branch changed.
 *
 * 0.37.0 (git in a folder a session can write to, design §3) is another, also only additive: a folder `project scan`
 * passes over may say `unsafe-config` — its repository's own config names a program git would run — with that key and
 * its scope, never its value, and the seeded scan vector carries one. Every other passed-over folder keeps its two
 * fields. No existing branch changed.
 *
 * 0.37.0's test cases (design 2026-10-29-describe-test-bench §2.4) are another, also only additive: the schema gains
 * the person's owner wires `workflow-cases-list`, `workflow-case-show`, `workflow-case-add`, `workflow-case-update`,
 * `workflow-case-remove`, `workflow-cases-forget-real` and `workflow-cases-run`, real examples' `workflow-examples` and
 * a simpler version's `workflow-simplify`, with a case's message, answers, expectation, source and last result as their
 * own definitions, and `workflow-cases.json` holds their request and result vectors. No existing branch changed.
 *
 * 0.37.0's removed workflows are another, also only additive: `rules-list` takes an optional `removed`, true or false,
 * which lists removed workflows too. It moves out of the empty-arguments list to a branch of its own, as `rule-show` did
 * for its `version`, so every request that was valid stays valid; the desktop request vectors gain
 * `rules-list-removed-request`. Its result stays an array of any JSON: a row gains `removed` only when it is asked for,
 * and `rule-show`'s entries, also any JSON, their `removedAt`, which the ordinary `rule-show` result vector, regenerated
 * from the owner, now carries. `rule-remove`'s request and closed result are unchanged.
 *
 * 0.37's judges from any provider are another, also only additive: the judge document gains one branch per route of the
 * routes table, the kind of hosted decision models joins the kind enums, `judge-setup` takes an optional `route`, and the provider enums
 * gain `vercel` and `openai`. The seeded `provider-list` result, regenerated, lists them, and the consumer contract's
 * doctor vectors list that kind in doctor-v2. No branch that was valid stops being valid.
 *
 * Workspaces' AI accounts added `ai-accounts-list`, `ai-accounts-uses` and `tenant-adopt-plan`, additively. Its Linear
 * connections add `linear-connections-list` and `linear-connection-check`, `-add`, `-key`, `-teams`, `-remove` and `-uses`;
 * a Linear target document's optional `connection`; `target-add`'s optional `tenant`, on a branch of its own that takes the
 * same documents; and `integration-show`'s optional `connection`. A key reaches the CLI on its stdin, so no request here
 * names one. No branch that was valid stops being valid. `linear-connections-list` with its teams gains optional
 * `organizationId` and `organizationUrlKey`, because a target names Linear's organization and nothing readable gave it.
 *
 * Its folder projects (WS38) let a project document's and a project's `repo` be null, and a folder's `kind` be `folder`,
 * both ways. No branch that was valid stops being valid. Things in a workspace (WS19, WS24) add `project-add`'s optional
 * `tenant`; `addSubscriber`'s, on a branch of its own that takes the same documents; and the wire `project-move`, with its
 * request and result vectors. A project's result gains `tenant`, which every result vector of one now carries, as an owner
 * has one to give from migration 40 on; the desktop request vectors gain `project-add-folder-request`.
 *
 * The wall at use (WS22) adds the decision outcome `wall-stopped` to a message's story. No branch that was valid stops being
 * valid.
 *
 * The person's reads (WS33, WS24, §12) add the wires `project-folder`, `project-uses` and `tenant-uses`, with their request and
 * result vectors. A `rule-check` problem may say a wall reason's `kind`, and to the person its `fix`, both optional. A row of
 * `targets-list` gains `tenant`, in a list whose rows stay open. No branch that was valid stops being valid.
 *
 * A stored folder that is no longer its own real path (the wall's review, finding 4): `project-show` and `projects-list` may
 * say so in a project's optional `folderProblems`, and `project-folder` gains the state `moved`, with result vectors for
 * both. No branch that was valid stops being valid.
 *
 * A project from before workspaces that nothing has placed (the same review, finding 5): a project's optional `unplaced`, and
 * `project-folder`'s state `not-placed`, with a vector. No branch that was valid stops being valid.
 *
 * A folder held by two workspaces (WS38): `folderProblems` gains the state `two-workspaces`, in its vector. No branch that was
 * valid stops being valid.
 *
 * 0.37's review of keys (finding 7) is another, also only additive: the provider key result gains an optional
 * `connectionsWithKey`, on `provider-key-remove` for Linear, since removing the old slot's key leaves each connection's own
 * and "no key" alone said otherwise. No branch that was valid stops being valid.
 *
 * Subscribers by workspace (WS19): a row of `subscribersList` gains `tenant`, the workspace the subscriber is in or null,
 * as `targets-list`'s did, in a list whose rows stay open. The ordinary `subscribersList` result vector, regenerated from
 * the owner, carries it. No branch that was valid stops being valid.
 *
 * 0.37's Analyse of a branched workflow (the owner's word of 2026-11-09, design 2026-10-29-describe-test-bench §4.4) is
 * another, also only additive: `rule-analyse`'s counts gain an optional `steps` — each judge, route and condition step's
 * closed outcomes and a judge step's numbers' range, for a workflow with a flow — its suggestions an optional `step`, the
 * id of the step one is about, and its model part an optional `partsLeftOut`, how many parts the cap on model calls left
 * out. A straight workflow's result has none of them, as before. The seeded vectors gain `rule-analyse-flow-result`.
 * No branch that was valid stops being valid.
 *
 * 0.37's accounts named by who they are (the owner's design of 2026-11-10, 2026-11-10-account-names §3, §4) are another,
 * also only additive: whose key a Linear connection holds, an optional `viewer` of `{ email, name }` that Linear gives in
 * the question a key is already checked with, on `linear-connection-check`, `-add`, `-key` and `-teams`, and on a row of
 * `linear-connections-list` only beside its `teams`, so only on the person's own list. The seeded vectors gain
 * `linear-connections-list-person-result`, and the check and key vectors carry one. `ai-accounts-list` is unchanged: who a
 * subscription is signed in as is added by the person's own CLI after the event service answers, and the wire, which an
 * agent's `ai list` reads, still refuses it. No branch that was valid stops being valid.
 *
 * 0.37's messages in threads (design 2026-11-11-sub-navigation T1, migration 42) are another, also only additive: a
 * message entry, in `messages list` and `message show`, gains an optional `thread` — Gmail's thread id, or a Slack thread
 * as `<channel>/<ts>`, an id of printable ASCII and never text — or null. An owner from before it answers without one,
 * which stays valid. The seeded `messages-list-page-result` and `message-show-result` vectors carry one. No branch that
 * was valid stops being valid.
 *
 * GPT-6 Luna through OpenRouter (2026-11-13, the owner's go; route `gpt-6-luna-openrouter`) is another, also only
 * additive: the judge document gains one branch, a decision model on OpenRouter's System One endpoint with the dated
 * `openai/gpt-6-luna-decisions-20261006`, beside the direct OpenAI one. A judge stored before it matches the branch it
 * matched. No branch that was valid stops being valid.
 *
 * 0.37's session reads for Active work (screens rework design 2026-11-16 §10) are another, also only additive: the schema
 * gains the person's owner wires `relay-sessions-list`, `relay-session-show` and `relay-session-events` — a relay
 * session's checked `sess_` id their one argument — with a relay session, a turn and a session's line as their own
 * definitions, every text a session-field envelope, and `session-reads.json` holds their request and result vectors. No
 * existing branch changed.
 *
 * Sending again a webhook delivery that gave up (screens rework §8, events design D7's note of 2026-11-16) is another,
 * also only additive: the wire `delivery-resend`, the person's own, joins the delivery-id request branch, with its closed
 * result (`delivery-resent`) and its request and result vectors. No branch that was valid stops being valid.
 *
 * Laya turned on in the app (screens rework §8, events design D2's note of 2026-11-16) is another, also only additive: the
 * wire `laya-setup`, the person's own through judge setup's path, takes the Laya kind alone and answers a closed result,
 * with its request and result vectors; `judge-setup` is unchanged. No branch that was valid stops being valid.
 *
 * When a workflow's version was saved (screens rework design 2026-11-16, board `workflows.html`: "version 1, saved Mon";
 * migration 44) is another, also only additive: a `rule-show` entry, whose result the schema already holds as an array of
 * any JSON, gains `savedAt` — the owner's time `rule create` or `rule update` stored the version at, in ms, or null for a
 * version stored before migration 44 — and the ordinary `rule-show` result vector, regenerated from the owner, carries
 * it. The schema, `rule-create`'s and `rule-update`'s closed results and every request are unchanged. No branch that was
 * valid stops being valid.
 *
 * Judging on the person's own subscription (owner decision 2026-11-18, "Allow subscriptions for judging, no caps") is
 * another, also only additive: the judge document gains two branches, a decision model on the signed-in `claude` or
 * `codex` of this Mac — `provider` `claude` or `codex`, `model` `default`, `endpoint` `cli:claude` or `cli:codex`, a word
 * no URL check admits — beside the hosted ones. A judge stored before it matches the branch it matched. No branch that
 * was valid stops being valid.
 *
 * Analyse on the person's own subscription (the same decision) is another, also only additive: `rule-analyse`'s
 * `provider`, in its request and in its result's `model`, may also be `claude` or `codex` (`analyseChoice`, the keyed
 * `analyseProvider` and both subscriptions); `noKey` stays the keyed providers alone. Every request and result that was
 * valid stays valid.
 *
 * Allowing folders through Claude Stream (discover projects design 2026-11-18 §7.3, and its security review) is another:
 * the wire `integration-folders-ticket`, the person's own, takes `{ integration: 'agent-sessions' }` and answers Claude
 * Stream's link — one of its two apps' exact constants — with a single-use base64url ticket and when it ends, with its
 * request and result vectors. `integration show agent-sessions`' relay, a closed record the event service alone writes,
 * gains two optional fields this release always says: `addFoldersLink`, one of those two constants or null, and
 * `rootsIgnored`, `too-wide` when the relay's roots confine nothing or null; the two seeded agent-session results carry
 * them. A result from an owner before this release lacks them and stays valid. No branch that was valid stops being valid.
 *
 * A folder the home project only groups (its security review, finding 2) is another, also only additive: `project-folder`'s
 * `checkout`, `inside-checkout`, `plain` and `outside-roots` answers may carry `heldBy: "home"`, with the seeded
 * `project-folder-held-by-home-result` vector. An answer without it is valid as before.
 *
 * No Claude Stream for now (the owner's decision of 2026-11-19, design 2026-11-19-no-claude-stream-for-now) is another,
 * also only additive: `relay-sessions-list`'s `relay.problem` may also be `CLAUDE_STREAM_OFF`, the event service's
 * switch for Claude Stream off, beside a relay's `RELAY_…` reasons, with the seeded
 * `relay-sessions-list-claude-stream-off-result` vector. `integration show agent-sessions` keeps its shape: its problem
 * was already any closed word. No branch that was valid stops being valid.
 *
 * People match (discover people design 2026-11-20 §6, plan Track D) is another, also only additive: the person's owner
 * wire `people-match` takes the workspace's word, an optional Run on (`analyseChoice`), 2 to 200 rows — each an opaque
 * `r`/`k` id, 1 to 8 names, 0 to 10 handles as a kind (`mail`, `slack`, `linear`) and words, and four counts — and up to
 * 1000 kept-apart pairs of row ids; there is no field for a Slack or Linear id, a subject or message text. It answers one
 * of three closed shapes: `groups` (at most 50, each 2 to 5 distinct row ids, a reason from the closed six and a
 * confidence from 0.6 to 1) on an Analyse choice, `no-account`, or `failed` with one of four closed codes. The schema
 * gains its request branch, its result and the `peopleMatchRow`, `peopleMatchRowId` and `peopleMatchCount` definitions,
 * and `people-match.json` holds its request vector and a vector of each result. No branch that was valid stops being
 * valid.
 *
 * Discover people's two wires together (2026-11-20): `linear-people` (track B) and `people-match` (track D) each
 * changed the schema, the desktop requests and the seeded results; merged, those three are pinned for both.
 *
 * Native sessions (design 2026-11-21 §10, workflows W19) are another, also only additive: the person's owner wire
 * `native-session` joins B3 v1 — one wire whose `action` is `list`, `show`, `stop`, `hand-over`, `summary` (a held
 * summary released or dropped, by its run and step) or `settings` (Start sessions on or off, and the six limits of §7.7,
 * each in its column's range) — with its request branch, its result as one of six closed shapes, and the
 * `nativeSessionId`, `nativeReason`, `nativeSessionShown` and `nativeTurnShown` definitions. A started session's record
 * is content-free and never names the sender; every path a turn changed or was refused is a session-field envelope; a
 * hand-over says how many waiting items it left for the person. `desktop-operation-requests.json` holds its request
 * vectors and `seeded-results.json` a vector of each result. No branch that was valid stops being valid.
 *
 * Settings' Agent sessions (native sessions design 2026-11-21 §9.4, §10) is another, also only additive: `integration show
 * agent-sessions`' result may carry four more fields together — `programs` (Claude Code's row, then Codex's, each its id,
 * the version it said, whether it is signed in, a closed status and the versions sessions run on; Codex always
 * `not-offered`, with none), `startSessions`,
 * `limits` (the six of §7.7, as the new `nativeLimits` definition) and `turnsThisHour` — and a started session as
 * `native-session` lists and shows it may carry two more together, `waiting` and `turnStartedAt`. Nothing names the
 * person's account. `seeded-results.json` gains `integration-show-agent-sessions-native-result` and
 * `native-session-list-running-result`. A result without them, from an owner before this, stays valid.
 *
 * Active work's started sessions (native sessions design 2026-11-21 §9.3, §10), also only additive: a started session's
 * view (`nativeSessionShown`, in `list` and `show`) gains what its last turn that ran reported, how many uses it was
 * refused and whether a summary of it is held (`lastReported`, `lastRefused`, `summaryHeld`: closed words, a count, a
 * flag); `show` gains the summary that turn wrote, a `session-summary` envelope, and the session's transcript's tail as
 * `activity transcript` reads one (`transcript`: found with its `sessionLine`s, at most 40, or not found with
 * `NO_TRANSCRIPT` or `REFUSED`). Each is optional, so an answer without them is still valid; the event service always
 * says them. The schema's pin also takes the approval view's `nativeSessions` lines, which were added without moving
 * it. `seeded-results.json` holds the list and show vectors with the new fields. No request changed, and no branch that
 * was valid stops being valid.
 *
 * A rule's session target that starts its own sessions outside a flow (native sessions design 2026-11-21 §5.1) is
 * another, also only additive: such a session has no run, so a started session as `native-session` lists and shows it
 * may say `run: null`, and each of its turns `run: null` and `step: null`, both together; a run's sessions and turns keep
 * their `wfr_` id and step as before. `seeded-results.json` gains `native-session-show-target-result`. No branch that
 * was valid stops being valid.
 *
 * A held summary shown as Release sends it, and a hand-over checked first (native sessions design 2026-11-21 §5.3,
 * §6.1, §6.3), also only additive: a started session's view may name the runs whose summary of it is held (`heldRuns`,
 * at most 20 `wfr_` ids, each once), so a page or a row says Summary held only for its own run; `show` may carry
 * `held`, at most 5 of them newest first, each its run, the step that would send it on and that step's text as a
 * `session-summary` envelope (or null when it can no longer be read), so the screen shows exactly what Release sends,
 * not the session's latest summary. `hand-over` gains a request branch with `check: true`, answered `{ session,
 * handedOver: false, worktree, program }` with nothing handed over, so the app builds the command before anything is
 * marked. `desktop-operation-requests.json` gains the check's request, and `seeded-results.json`
 * `native-session-show-held-result` and `native-session-hand-over-check-result`. No branch that was valid stops being
 * valid.
 *
 * Claude Code on this Mac but not where it may be trusted (§9.4), also only additive: a program's status in
 * `integration show agent-sessions` may be `not-trusted` — a `claude` found, in a folder others may change or one a
 * session may work in — apart from `not-on-this-mac`, none found. Only the status enum grows; no vector changes. *
 * Discover workflows (discover workflows design 2026-11-22 §5, §6, §8; plan Track D) is another, also only additive:
 * the person's owner wire `workflow-discover` takes the workspace's word, an optional Run on (`analyseChoice`), one group
 * — its kind (`slack-conversation`, `mail-correspondent`, `sessions-conversation`), a SHA-256 key and a name — and up
 * to 60 each of authors (`p` id, key, name, bot), items (`i` id, source, an account id, place, place key, what was
 * answered and yours, each a time and a text) and facts (`f` id, time, a closed kind, project, place, place key,
 * author); a key is 64 hex and a time ISO 8601 in UTC, so no Slack id, ts or Gmail id fits. A name, place or text may
 * come as a read's envelope (at most 1024 characters with it; the event service holds the text inside to its own bounds,
 * names and places 120, a message's texts 300 and 200). It answers one of three
 * closed shapes: `findings` (at most 3, each a fingerprint, three `discover-…` envelopes, 3 to 50 item or fact ids,
 * up to 10 author ids, 1 to 6 of eight closed steps, `timed` and `covers`) with how many were `dismissed`, on an
 * Analyse choice; `no-account`; or `failed` with one of four closed codes. `workflow-discover-dismiss` and
 * `-undismiss` take the workspace and a fingerprint, and answer them with `dismissed` true or false. The schema gains
 * the three request branches and results and the `discover…` definitions, and `seeded-results.json` a vector of each
 * result. No branch that was valid stops being valid.
 *
 * The write-up of one finding (discover hand-over design 2026-11-22 §4, §6, §9; plan Track W) is another, also only
 * additive: the person's owner wire `workflow-discover-writeup` takes the workspace's word, an optional Run on, the
 * finding's three texts (each a name, plain or enveloped), and its group, authors, items (at most 50) and facts in
 * Discover's shapes. It answers one of three closed shapes: `writeup` — seven parts of lines (`starts` and `who` 1 to
 * 2, `often` 0 to 2, `did` 1 to 5, `different`, `needs` and `open` 0 to 3), each a `writeup-line` envelope and a count
 * that is null or `n` of `of` messages or sessions (a `needs` line also one of six needs), at most 50 examples each an
 * `i` id, `acted` and a `writeup-did` envelope or null, and `newest` null or how many messages were asked the second
 * time — on an Analyse choice; `no-account`; or `failed` with one of the four closed codes. A test case's expect may
 * say `proposed: true` on either kind, and its real source `from: 'discover'`: the case gets its own definition of a
 * real source (`workflowCaseRealSource`), so an examples hit or candidate (`caseRealSource`) still takes no `from`. The
 * schema gains the request branch and result and the `writeup…` definitions, and `seeded-results.json` a vector of each
 * result. No branch that was valid stops being valid.
 *
 * Kept findings (kept findings design 2026-11-23 §5, §6, §12; plan Track S1) change Discover's wires, which no release
 * has shipped (0.37), so not only additively. `workflow-discover-dismiss` and `-undismiss` are gone — their request
 * branch, their results and their two seeded vectors — since Not useful removes a kept finding instead of remembering a
 * fingerprint. A Discover item may carry `ref` (`keptItemRef`: the channel's message id of 1 to 200 characters, the
 * Slack author's id or null, and at most 10 attachment names, each a name plain or enveloped); the event service asks it
 * of every item of a discover and never sends it to the model, and a write-up's item may carry it too. A finding gains
 * `kept` — null, or the kept finding's `fnd_` and 16 hex id (`keptFindingId`) and whether it was found again — and the
 * `findings` result says `notKept` (null or `NO_KEY`) where it said how many were `dismissed`. The three Discover
 * vectors in `seeded-results.json` carry refs and `kept`.
 *
 * The kept findings' seven owner wires (kept findings design 2026-11-23 §6–§9, §12; plan S1.3) are another, only
 * additive: each the person's, taking the workspace's word and, but for the list and find, a kept finding's id.
 * `workflow-findings-list` answers `findings`, each a row (`keptFindingRow`: its id, its title as a `discover-title`
 * envelope and its place as a `kept-place` one, its source, a count of at most 2,000, the newest time, when first and
 * last found, its mark and the workflow made from it). `workflow-finding-show` answers the `finding` (`keptFinding`: the
 * row with what the person did and its words as Discover's envelopes, its steps, who it came from as `kept-from`
 * envelopes, the AI that found it, its write-up or null, and at most 50 examples, each `keptExample`: channel, account,
 * ref with its files as `kept-file` envelopes, and its place, author, time, what it answered and what the person did,
 * each text enveloped) or `missing`. `workflow-finding-writeup` takes an optional Run on and answers as
 * `workflow-discover-writeup` does, or `missing`. `workflow-finding-remove`, `-restore` and `-made` (with the workflow's
 * id) answer `done` with the id and whether anything `changed`, or `missing`. `workflow-find` takes the words, at most
 * 500 characters, and answers `found`: by `meaning` or `words`, why words only (`no-model`, `not-local`, `not-running`)
 * or null, and the workflows' and findings' ids closest first, each `near` a cosine or null. The schema gains the five
 * request branches, seven results and the `kept…` definitions, and `seeded-results.json` ten vectors made by the
 * service itself. No branch that was valid stops being valid.
 *
 * Connect Linear with the organisation's Linear app (design 2026-11-26-linear-app-connect D9) is another, only additive in
 * what it accepts: a connection's result (`linearConnection`: `linear-connection-add`, `-key`, `-teams`) says how it was
 * made, `auth` (`key` or `app`), and whether its approval holds, `authState` (`ready` or `needs-approval`), and an app
 * connection may say who "you" are in Linear, `me` (`linearMe`: a Linear id and a name). The person's list may carry the
 * same three beside its teams, and never without them. The schema gains the three definitions and those properties, and
 * `seeded-results.json`'s four Linear connection vectors say `key` and `ready`.
 *
 * Its approval's three owner wires (D2) are another, only additive: each the person's. `linear-connect-start` takes the
 * workspace's word, the app's client id and port as its organisation profile names them, and an app connection's id to
 * approve again, and answers the flow's id (`linearFlowId`: `lfl_` and 16 characters base32 reads), Linear's approval
 * page and when the flow ends. `linear-connect-wait` takes the flow's id and answers what the approval sees: the
 * Linear workspace, its teams, the workspace it is connected in or null, its active people (`linearAppPeople`: a Linear
 * id, a name and an email each) and the one suggested as "you", or null; never a token. `linear-connect-cancel` takes
 * the flow's id and answers it `cancelled`. The schema gains the request branches, the three results and the two
 * definitions; `desktop-operation-requests.json` a request of each and `seeded-results.json` a result of each.
 *
 * Connecting with an approval (D3) is another, only additive: `linear-connection-add` may take an approval's `flowId`
 * and who "you" are, `meId`, both or neither, in place of the key the app sends on stdin; and the person's
 * `linear-connection-approve` takes an app connection's id and an approval's id and answers the connection
 * (`linearConnection`). The schema gains the two arguments and the branch, result and mapping;
 * `desktop-operation-requests.json` an add with an approval and an approve, and `seeded-results.json` an approve's result.
 *
 * 0.39.0 (the signed Session Board app may answer an approval the person was shown there) is another, also only additive:
 * `approvedBy` in the results of `rule-approve` and `enable-all-approve` may also be `session-board`. Every other result
 * keeps its closed list, `subscriber-approve`'s included, and no request changes.
 */
const B3_V1_INVENTORY = Object.freeze({
  'packages/events-daemon/src/operations/contracts/b3-control-v1.schema.json':
    '9cd40d5e7f8818e21e302c53f57d32957c9c465eedcf450e556e17ccd8277f5f',
  'packages/events-daemon/src/operations/contracts/doctor-v1.schema.json':
    'f1c9127451c729427b301c503214e59a7b698d07d5d130f350b23f0fcf827d6a',
  'packages/events-daemon/test/fixtures/b3-control-contract-v1/approval-view-ready.json':
    'df7d290b4229b6f88e84117ad8680abedc9442fd23272242e74a64ae04472da8',
  'packages/events-daemon/test/fixtures/b3-control-contract-v1/approval-view-rule-preview.json':
    '0a45270f6f3c366f1a1d1b3e3264b4318746c74cc82d1a99985600abc7fee89f',
  'packages/events-daemon/test/fixtures/b3-control-contract-v1/approval-view-variants.json':
    'b75e356047e2285960e76042996a646c50919be4737c11d926e070a381a4f128',
  'packages/events-daemon/test/fixtures/b3-control-contract-v1/b3-operation-results.json':
    '0798951f4ca39f40e51435ebd8a9ad99619cfc922f12abe844f31e8c595d1195',
  'packages/events-daemon/test/fixtures/b3-control-contract-v1/desktop-operation-requests.json':
    '2d76987079814eadba5a0883ffa9d899626c79dcfa38ba456653c8b949949f4c',
  'packages/events-daemon/test/fixtures/b3-control-contract-v1/doctor-result.json':
    '2ac2678746992c9c36b9f917cecdc245298a0d8384be0a1b37b84762a1277279',
  'packages/events-daemon/test/fixtures/b3-control-contract-v1/error-vectors.json':
    '2d77017ee83bc6eb81de98bc32464196c9f7807bd446a57117ce22d7a6c059fb',
  'packages/events-daemon/test/fixtures/b3-control-contract-v1/held-decide.json':
    '6fc694fd79ad444659d3f36300ae14aa08482a6402871f204fa17d17fb3492f9',
  'packages/events-daemon/test/fixtures/b3-control-contract-v1/holds.json':
    '2e3eaa8886260d56019350e33aa16f3db4ebbc1b4d6292671a9ded44045ab490',
  'packages/events-daemon/test/fixtures/b3-control-contract-v1/operation-requests.json':
    'cea5d4fb1a36f9c3648e6d2333382ce615c383af88d2632ba2065f12e163d0f3',
  'packages/events-daemon/test/fixtures/b3-control-contract-v1/people-match.json':
    '86c654757c6a51489f108df64b499bbf1a41d20eef00561209ddf9e66e98ef6c',
  'packages/events-daemon/test/fixtures/b3-control-contract-v1/ordinary-results.json':
    '8fc06c8b06d853f47d1b00c5153052dbe7397cd35d4c62aa42c4cb71bffdaef1',
  'packages/events-daemon/test/fixtures/b3-control-contract-v1/pending-target.json':
    'b5ced3972a7ea890fe7239edf3f56147b1c2d352d10006405640b3e8bd333b06',
  'packages/events-daemon/test/fixtures/b3-control-contract-v1/session-reads.json':
    'bf7eb8d9023026b9303be72f85c612dda93e5dbb1a799d309ea278ced64976c7',
  'packages/events-daemon/test/fixtures/b3-control-contract-v1/secret-origin.json':
    'e0192f61837d2e8faaca1cfe5ad99db26ffb02ee1a325c31eb595243e6a4e6b4',
  'packages/events-daemon/test/fixtures/b3-control-contract-v1/seeded-results.json':
    '024d1584cf252ab40c88c1a82ca3420b9d3acefdbae93ec780691807209880de',
  'packages/events-daemon/test/fixtures/b3-control-contract-v1/target-test.json':
    'dda54666b9959991200f3a67c1ef6173142db7ca1bb1730de1efa480e3f34c3b',
  'packages/events-daemon/test/fixtures/b3-control-contract-v1/unavailable-e2.json':
    'b3108e4c29bec8fc9844dd3bb116e155e790d8951f7e77fe0b625425b1332a2c',
  'packages/events-daemon/test/fixtures/b3-control-contract-v1/unavailable.json':
    'a1607b7dd787a5b70572b7d68e42ce59a9ecf8f3dcd3819d74bbd58d0a578ddd',
  'packages/events-daemon/test/fixtures/b3-control-contract-v1/workflow-cases.json':
    '9e04a8d19e595321e8e14996d88990e906996e8a0db5b9d6958ed8369b01da5a',
  'packages/events-daemon/test/fixtures/b3-approval-preview-v1/challenge-expired.json':
    '599d7efe00637c16b6409b2aec989760be7f49ca29b2b66d93d36ae2c890cfba',
  'packages/events-daemon/test/fixtures/b3-approval-preview-v1/digest-mismatch.json':
    'fa084bd7155b5ff3f88a1a2807ebb3ec81821c8edd47ec6c057a1e01d2dd7d7f',
  'packages/events-daemon/test/fixtures/b3-approval-preview-v1/ready.json':
    '21217c186a24006e7c87722eb141b4700c284c47d4955f391fb6dd6c78f7c2a7',
  'packages/events-daemon/test/fixtures/b3-approval-preview-v1/stale.json':
    '2fb75f3b2201c619baa8ab2fd77c2c9052b96c3030ad5ad000265b9c3db9fd37',
  'packages/events-daemon/test/b3-consumer-contract.test.ts':
    'a85dcddb8a566b2f247b937ed80bcc24ad900b905d8bb1187b8ed6952f6a9dcc',
});
const REQUIRED_VECTOR_NAMES = Object.freeze([
  'doctor-result',
  'approval-view-ready',
  'approval-view-rule-preview',
  'approval-view-stale',
  'approval-view-digest-mismatch',
  'approval-view-challenge-expired',
  'held-decide-unavailable',
  'held-list-empty',
  'secret-app-unavailable',
  'pending-target-approval-flow',
  'target-test-active-request',
  'error-usage',
  'error-bad-data',
  'error-approval-void',
  'error-not-found',
  'error-config',
]);
const EXCEPTIONS = [
  'events-daemon.target-secret.create',
  'events-daemon.target-secret.rotate',
  'events-daemon.target-url.set',
  'events-daemon.subscriber-token.create',
  'events-daemon.subscriber-token.rotate',
  'events-daemon.judge-key.set',
  'events-daemon.judge-key.rotate',
  'events-daemon.secrets.migrate',
  'events-daemon.approve',
  'events-daemon.rule.test-retained',
  'events-daemon.target.resume',
  'events-daemon.held.decide',
  'events-daemon.dryrun.list',
  'events-daemon.dryrun.show',
];
const SECRET_REASON =
  'secret material must never enter model input or output; the person completes this operation at the terminal or app.';

function capabilityCliRoute(signature) {
  const words = signature.split(' ');
  const firstArgument = words.findIndex(
    (word) => word.startsWith('<') || word.startsWith('--') || word.startsWith('('),
  );
  return words.slice(0, firstArgument < 0 ? undefined : firstArgument).join(' ');
}

function compareCapabilityInventory(expected, actual, sourceName, problems) {
  if (!Array.isArray(expected)) {
    problems.push('E runtime exports its exact B3 capability inventory');
    return;
  }
  if (!Array.isArray(actual)) {
    problems.push(`${sourceName} has capability rows`);
    return;
  }
  if (JSON.stringify(actual) !== JSON.stringify(expected))
    problems.push(`${sourceName} matches the exact E-owned B3 capability inventory`);
}

async function text(root, file, problems) {
  const value = await readFile(join(root, file), 'utf8').catch(() => undefined);
  if (value === undefined) problems.push(`missing prerequisite input: ${file}`);
  return value ?? '';
}
async function inventoryFiles(root, directory, problems) {
  try {
    const entries = await readdir(join(root, directory), { withFileTypes: true });
    const files = [];
    for (const entry of entries) {
      // Inventory keys are repository paths with `/` on every platform; `join` would give `\\` on Windows.
      const file = `${directory}/${entry.name}`;
      if (entry.isDirectory()) files.push(...(await inventoryFiles(root, file, problems)));
      else if (entry.isFile()) files.push(file);
      else problems.push(`B3 v1 inventory has unsupported entry: ${file}`);
    }
    return files;
  } catch (error) {
    problems.push(`B3 v1 inventory cannot read directory: ${directory}: ${String(error)}`);
    return [];
  }
}
async function verifyB3Inventory(root, problems) {
  const found = new Set([
    ...(await inventoryFiles(root, VECTORS, problems)),
    ...(await inventoryFiles(root, PREVIEW_FIXTURES, problems)),
    'packages/events-daemon/src/operations/contracts/b3-control-v1.schema.json',
    'packages/events-daemon/src/operations/contracts/doctor-v1.schema.json',
    'packages/events-daemon/test/b3-consumer-contract.test.ts',
  ]);
  for (const file of found) if (!(file in B3_V1_INVENTORY)) problems.push(`B3 v1 inventory extra file: ${file}`);
  for (const [file, expected] of Object.entries(B3_V1_INVENTORY)) {
    let bytes;
    try {
      bytes = await readFile(join(root, file));
    } catch {
      problems.push(`B3 v1 inventory missing file: ${file}`);
      continue;
    }
    if (createHash('sha256').update(bytes).digest('hex') !== expected)
      problems.push(`B3 v1 inventory digest mismatch: ${file}`);
  }
}
function json(value, message, problems) {
  try {
    return JSON.parse(value);
  } catch {
    problems.push(message);
    return undefined;
  }
}
async function load(root, file, problems) {
  try {
    return await import(pathToFileURL(join(root, file)).href);
  } catch (error) {
    problems.push(`cannot load prerequisite production module ${file}: ${String(error)}`);
    return undefined;
  }
}
async function vectors(root, problems) {
  const files = await readdir(join(root, VECTORS)).catch(() => undefined);
  if (files === undefined) {
    problems.push(`missing prerequisite input: ${VECTORS}`);
    return [];
  }
  const result = [];
  for (const file of files.filter((name) => name.endsWith('.json')).sort()) {
    const value = json(await text(root, join(VECTORS, file), problems), `B3 vector ${file} is valid JSON`, problems);
    if (value !== undefined) result.push(...(Array.isArray(value) ? value : [value]));
  }
  return result;
}
async function previewFixtures(root, problems) {
  const files = await readdir(join(root, PREVIEW_FIXTURES)).catch(() => undefined);
  if (files === undefined) {
    problems.push(`missing prerequisite input: ${PREVIEW_FIXTURES}`);
    return [];
  }
  const result = [];
  for (const file of files.filter((name) => name.endsWith('.json')).sort()) {
    const value = json(
      await text(root, join(PREVIEW_FIXTURES, file), problems),
      `B3 preview fixture ${file} is valid JSON`,
      problems,
    );
    if (value !== undefined) result.push({ file, value });
  }
  return result;
}
function requireVectors(values, specs, problems) {
  const byName = new Map(values.map((vector) => [vector?.name, vector]));
  for (const name of REQUIRED_VECTOR_NAMES)
    if (!byName.has(name)) problems.push(`B3 required vector is absent: ${name}`);
  const secret = byName.get('secret-app-unavailable');
  if (secret?.request?.origin !== 'app-window')
    problems.push('B3 required vector secret-app-unavailable keeps its forged app/window origin');
  const pending = byName.get('pending-target-approval-flow');
  if (pending?.request?.surface !== 'app-approval-screen')
    problems.push('B3 required vector pending-target-approval-flow is app approval only');
  const ordinary = byName.get('target-test-active-request');
  if (ordinary?.request?.operation !== 'targetTest' || Object.hasOwn(ordinary?.request ?? {}, 'selector'))
    problems.push(
      'B3 required vector target-test-active-request refuses a pending target selector on ordinary CLI/MCP',
    );
  for (const spec of specs ?? []) {
    if (!values.some((vector) => vector?.request?.operation === spec?.operation))
      problems.push(`B3 operation has no request vector: ${String(spec?.operation)}`);
  }
}

function validate(schema, doctor, values, specs, problems) {
  if (schema?.$id !== 'https://agentcomms.local/b3-control-v1.schema.json')
    problems.push('B3 control schema has the stable v1 id');
  if (doctor?.$id !== 'https://agentcomms.local/events-doctor-v1.schema.json')
    problems.push('B3 doctor schema has the stable v1 id');
  if (!schema || !doctor) return;
  let validator;
  let validateDoctor;
  try {
    const ajv = new Ajv({ allErrors: true, strict: false });
    ajv.addSchema(doctor);
    ajv.addSchema(schema);
    validator = ajv.compile({ $ref: `${schema.$id}#/$defs/vector` });
    validateDoctor = ajv.compile({ $ref: `${schema.$id}#/$defs/doctor` });
  } catch (error) {
    problems.push(`B3 control schema and doctor-v1 $ref compile: ${String(error)}`);
    return;
  }
  for (const vector of values)
    if (!validator(vector))
      problems.push(
        `B3 schema rejects checked-in vector ${typeof vector?.name === 'string' ? vector.name : '<unnamed>'}`,
      );
  const doctorVector = values.find((vector) => vector?.name === 'doctor-result');
  if (!doctorVector) problems.push('B3 required doctor result vector is absent');
  else if (!validateDoctor(doctorVector.result)) problems.push('B3 schema rejects checked-in doctor result branch');
  requireVectors(values, specs, problems);
}
function consume(contract, values, previews, problems) {
  if (!contract) return;
  const {
    assertB3ControlContractVectorV1: guard,
    renderB3ApprovalPreviewV1: render,
    B3_CONTROL_CONTRACT: control,
    B3_CONTROL_V1_OPERATION_SPECS: specs,
  } = contract;
  if (typeof guard !== 'function') {
    problems.push('B3 exports the runtime vector guard');
    return;
  }
  if (typeof render !== 'function') problems.push('B3 exports the approval preview renderer');
  if (control?.version !== 'b3-control-v1' || !Array.isArray(specs) || specs.length === 0)
    problems.push('B3 exports its consumed contract constants');
  for (const vector of values) {
    try {
      guard(vector);
      if (vector?.request?.operation === 'approvalView' && Object.hasOwn(vector, 'result')) {
        const rendered = render(vector.result);
        if (rendered?.kind !== vector.result?.kind) throw new TypeError('renderer drifted the discriminant');
      }
    } catch (error) {
      problems.push(
        `B3 runtime contract rejects checked-in vector ${typeof vector?.name === 'string' ? vector.name : '<unnamed>'}: ${String(error)}`,
      );
    }
  }
  try {
    guard({ name: 'phase-e-invalid-operation', request: { operation: 'not-a-b3-operation', args: {} } });
    problems.push('B3 runtime vector guard accepts invalid vector phase-e-invalid-operation');
  } catch {}
  try {
    render({ kind: 'NOT_A_B3_PREVIEW' });
    problems.push('B3 preview renderer accepts an invalid preview variant');
  } catch {}
  for (const { file, value } of previews) {
    try {
      if (JSON.stringify(render(value?.result)) !== JSON.stringify(value?.expected)) {
        problems.push(`B3 consumer preview fixture ${file} does not match the real preview renderer`);
      }
    } catch (error) {
      problems.push(`B3 consumer preview fixture ${file} is rejected by the real preview renderer: ${String(error)}`);
    }
  }
}

export async function verifyPhaseEPrerequisites({ root = ROOT } = {}) {
  const problems = [];
  const [phase, contract, schemaText, doctorText, capabilitiesText, checked, previews] = await Promise.all([
    load(root, 'packages/events-daemon/src/runtime/phase-e-prerequisites.ts', problems),
    load(root, 'packages/events-daemon/src/operations/b3-contract.ts', problems),
    text(root, 'packages/events-daemon/src/operations/contracts/b3-control-v1.schema.json', problems),
    text(root, 'packages/events-daemon/src/operations/contracts/doctor-v1.schema.json', problems),
    text(root, 'capabilities.json', problems),
    vectors(root, problems),
    previewFixtures(root, problems),
  ]);
  await verifyB3Inventory(root, problems);
  try {
    phase?.assertPhaseEPrerequisites();
  } catch (error) {
    problems.push(`E runtime prerequisite gate refuses its real parser/registry/B3 contract: ${String(error)}`);
  }
  validate(
    json(schemaText, 'B3 control schema is valid JSON', problems),
    json(doctorText, 'B3 doctor schema is valid JSON', problems),
    checked,
    contract?.B3_CONTROL_V1_OPERATION_SPECS,
    problems,
  );
  consume(contract, checked, previews, problems);
  const capabilities = json(capabilitiesText, 'capabilities.json is valid JSON', problems)?.capabilities;
  const expectedCapabilities = phase?.PHASE_E_B3_CAPABILITY_INVENTORY;
  compareCapabilityInventory(
    expectedCapabilities,
    contract?.B3_CAPABILITIES?.map((entry) => ({
      id: entry.id,
      cli: entry.cli,
      mcp: entry.mcp,
      operation: entry.operation,
      status: entry.status,
      reason: entry.reason ?? null,
      secret: entry.secret === true,
    })),
    'B3_CAPABILITIES',
    problems,
  );
  compareCapabilityInventory(
    expectedCapabilities,
    Array.isArray(capabilities) && Array.isArray(expectedCapabilities)
      ? expectedCapabilities.map((expected) => {
          const rows = capabilities.filter((candidate) => candidate?.id === expected.id);
          const row = rows.length === 1 ? rows[0] : undefined;
          return {
            id: row?.id,
            cli: row?.cli === capabilityCliRoute(expected.cli) ? expected.cli : row?.cli,
            mcp: row?.mcp,
            operation: row?.operation,
            status: row?.status,
            reason: row?.reason ?? null,
            secret: row?.reason === SECRET_REASON,
          };
        })
      : capabilities,
    'capabilities.json B3 projection',
    problems,
  );
  if (!Array.isArray(capabilities)) problems.push('capabilities.json has capability rows');
  else
    for (const id of EXCEPTIONS) {
      const row = capabilities.find((candidate) => candidate?.id === id);
      if (row?.status !== 'exception' || row?.mcp !== null || typeof row?.operation !== 'string' || !row.reason)
        problems.push(`B3 human-only exception row exists: ${id}`);
    }
  return problems;
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const problems = await verifyPhaseEPrerequisites();
  if (problems.length) {
    console.error(problems.map((problem) => `- ${problem}`).join('\n'));
    process.exitCode = 1;
  }
}
