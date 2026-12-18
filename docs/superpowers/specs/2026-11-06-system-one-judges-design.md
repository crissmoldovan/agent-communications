# System One judges from any provider — design

Date: 2026-11-06. Status: built on `feat/0.37-judges`, and part of the 0.37 work since 2026-11-07 (e224edec); not yet
released. The changelog's "Decision models as judges" describes what was built, for the person.

This adds to the events design (`2026-10-05-local-event-emission-design.md`, D5, D7 and D11, and D11's note of
2026-10-26). Where they differ, this is the later word for judges. Calls marked **(lead's call)** are mine, not the
owner's; everything else is the owner's.

## 1. Why

The owner, 2026-11-06, testing 0.37: a judge (a workflow step that asks an AI a yes/no question about a message) should
be able to use Jev **or a similar decision model**: "apart from Jev, there's also the Decisions API"; "OpenRouter
definitely supports Jev 1.14"; "apart from OpenRouter, I think we should support Vercel AI as well"; "basically any
other System One kind of library or model would be good". Not general chat models ("I wouldn't particularly like to use"
Gemini Flash-Lite), and not moderation "safeguard" models.

Today a judge is Jev through TypeSafe or OpenRouter, a System One server on this Mac (Ollama), or Laya (dormant). No
judge is set up on the owner's machine. Test cases never call a judge, so this does not block testing workflows; it is
what a workflow needs to run on real messages.

## 2. What is true today (read 2026-11-06 at `f1d95266`)

- A hosted judge is kind `typesafe` with `provider` `typesafe` or `openrouter`. The provider fixes its endpoint and model:
  `https://api.typesafe.ai/v1/systemone` with `jev-1.13.0`, or `https://openrouter.ai/api/v1/systemone` with
  `typesafe/jev-1.14` (`packages/events-daemon/src/domain/judges.ts:34-67`; validation `canonicalJudge` :408-438).
- The set is closed and written out in several places, which a new provider has to change alike: the network pinning
  admits exactly those two URLs (`network/pinned-connection.ts:24-29,169-172`); the wire adapters
  (`runtime/judge-adapters.ts:8-9,185-200`) and the transport (`runtime/judge-transport.ts:33,155-183,249-252`); the
  provider ids in `domain/providers.ts:8-13` and a SQL CHECK in every migration that touches provider keys
  (`store/migrations.ts`); judge setup (`domain/judge-setup.ts:174-214`, `runtime/judge-setup.ts:225-291`); the control
  schema (`operations/contracts/b3-control-v1.schema.json:406-436,2145-2146`); the app's `AI_PROVIDERS`
  (`apps/desktop/src/ipc.ts:56,64`), `SetUpJevDialog.tsx:15-18`, `SetupRows.tsx:25-26`, `judges/copy.ts:61-75`,
  `AiProviders.tsx:115`; and the Rust allowlist's `AiProvider`/`KeyProvider` (`src-tauri/src/allowlist.rs:569-625`)
  and key-page links (`links.rs:34-35`).
- A provider's key is set in the app (Settings → AI providers: a password field the Rust side passes to the CLI on
  stdin, the owner's decision for 0.32.0; `AiProviders.tsx`) or at the terminal (`agent-events provider key set
  <provider>`, `judge key set|rotate`), never through chat, an agent or an MCP tool; one slot per provider. A
  per-provider budget ceiling is required before a provider is called (D5, D2's note).
- `judge test` runs only for a judge that an active workflow names, and asks that workflow's question
  (`runtime/judge-test.ts:79-106`, D10); the app's allowlist refuses it (`allowlist.rs:4471`).
- A local judge must be a literal loopback address; the transport accepts only Ollama's System One path with the Noul
  protocol (`judge-transport.ts:155-183`), though document validation also allows `json-score`.

## 3. Goals, non-goals, anti-goals

**Goals**

- G1. A judge can use any decision model the app lists, over any route the app lists that serves it: Jev through
  TypeSafe, OpenRouter or Vercel AI Gateway; the other decision models Vercel AI Gateway and OpenRouter serve over
  System One; GPT-6 Luna through OpenAI's Decisions API; and a System One server on this Mac.
- G2. The person picks a model and a route in the app, and sets that provider's key in the app or their terminal.
- G3. Adding the next route is one row in one table plus its dated provider record and tests, not edits in a dozen files.

**Non-goals**

- General chat models as judges (Gemini, GPT chat), and moderation models (gpt-oss-safeguard, Llama Guard, Granite
  Guardian).
- Choice and score questions. Judge steps stay yes/no; a route step answered by a decision model is later work.
- Test cases calling real judges: they still never do.
- Laya on this machine: unchanged (dormant).
- Trying a judge outside a workflow. `judge test` stays as D10 has it, for a judge an active workflow names; a new judge
  is first tried by a workflow in Dry run. **(lead's call: a "Try it" at setup would be a paid hosted call no workflow
  approved, which D10 forbids; the owner did not ask for one.)**

**Anti-goals** (would make this a failure even if it works)

- An approval that can quietly start sending fields to a model or host the person did not approve: no `latest` alias,
  no router model (OpenRouter's `jev-router`), no fallback chain (Vercel's decision fallbacks).
- A key typed, shown or passed through chat, an agent or an MCP tool.
- Any endpoint not fixed in code; any header beyond `Authorization` and `Content-Type` on a hosted call.

## 4. Decisions

**J1. One routes table.** A route is `{ id, model family, provider, endpoint, model id, wire, destination words, key
provider }`, in one frozen table in `domain/judges.ts`. Judge validation, the network pinning, the transport's adapter
and endpoint, setup, the budget's provider ids, the control schema's enums and the app's lists all derive from it or are
checked against it by a lockstep test. The Rust allowlist keeps its own explicit provider list, as a boundary should, and
a test fails if it and the table differ. **(lead's call: the reader found the set copied in ten places; one table is
what makes G3 true.)**

**J2. The first routes.** Each ships only once its provider record (J7) confirms it; a route whose docs give no fixed
model id, or no probability for a yes/no answer, is left out.

| Model | Route | Endpoint | Model id | Wire |
|---|---|---|---|---|
| Jev | TypeSafe | `https://api.typesafe.ai/v1/systemone` | `jev-1.13.0`; `jev-1.14` too if TypeSafe serves it | System One |
| Jev | OpenRouter | `https://openrouter.ai/api/v1/systemone` | `typesafe/jev-1.14` | System One |
| Jev | Vercel AI Gateway | `https://ai-gateway.vercel.sh/typesafe/v1/systemone` | a fixed Jev id from Vercel's `GET /typesafe/v1/models`; `typesafe-ai/jev` only if Vercel documents it as fixed | System One |
| Microsoft Decision-1, Perplexity Decider V1.2, Liquid AI d1 | Vercel AI Gateway | same as above | fixed ids from the models list | System One |
| Solar Decide (Upstage) | OpenRouter | OpenRouter's System One route (record to confirm) | `upstage/solar-decide` | System One |
| GPT-6 Luna | OpenAI | `https://api.openai.com/v1/decisions` | `gpt-6-luna`, or a dated snapshot if OpenAI offers one | Decisions |
| Nimble, Tev1, … | this Mac | a literal loopback System One server (Ollama 0.35+, or another that speaks it) | the person's | System One |

Laya through Vercel is not offered: Laya stays this machine's own kind. **(lead's call.)**

This Mac's row is a route too, `this-mac-ollama`, kept beside the hosted table rather than in it (`JUDGE_LOCAL_ROUTE`): it
fixes no endpoint, host or model, so nothing derived from the table sees it, `judge routes` lists it last, and a workspace's
Judging job may name it (workspaces design WS28). **(lead's call, 2026-11-08.)**

**J3. Kinds.** `typesafe` stays the kind for Jev, whichever route serves it, so every existing Jev document, its
enablement and its tests are unchanged. A new kind, `decision-model`, covers hosted decision models that are not Jev.
Enabling it is D11's separate disclosure approval; its preview lists the hosts a rule may then send to. Its enablement
document carries no endpoint: each judge version binds its route, as a `local-endpoint` judge binds its address. The
`local-endpoint` kind is unchanged except that its transport accepts any System One server on the loopback address, not
only one labelled Ollama. **(lead's call; folding Jev into the new kind was considered and rejected: it changes every
Jev document and approval for nothing the person sees.)**

**J4. The two wires.** System One is today's request (`{ model, state, questions: { <name>: { type: 'noul',
instructions } } }`) and answer (`answers.<name>.noul`). Decisions is new: the request is `{ model, input, questions:
[{ type: 'predicate', name, instructions }] }`, with the approved fields as one `input_json` part, which OpenAI reads as
data rather than as messages; the answer is `answers[i].probability`. Both answers are labelled **probability** (D5). A
Decisions `refusal` answer, a missing or out-of-range probability, or any extra or missing field is malformed: no-match,
the judge degraded, the reason recorded. Usage is the provider's reported input tokens, for the budget.

**J5. Network.** Global-only pinned resolution admits exactly the routes table's hosted endpoints (scheme `https`, the
host, port 443, the path) and nothing else at any of those hosts, as D7's note says for two. Everything else is refused
before DNS; resolved addresses must still all be global.

**J6. Keys and budgets.** Provider ids gain `vercel` (an AI Gateway API key, not an OIDC token or BYOK) and `openai`. A
migration widens the provider-key CHECK, and the judge-kind CHECKs for J3's new kind. Keys are set in the app's key
field or at the terminal, as today, one slot per provider, never readable back; the Rust `KeyProvider` and `AiProvider`
lists gain both. Each
provider needs its own budget ceiling before it is called; `judge setup` adds the default one (60 calls an hour, a
million input tokens in 30 days, two at a time), as today.

**J7. A provider record first.** Before a route is built, a dated record (as
`docs/superpowers/plans/2026-10-10-events-phase-e-provider-record.md`) gives, from the provider's own pages: the
endpoint, authentication, the fixed model ids, the request and response fields, limits, price, and what the provider
keeps or trains on. Anything the pages do not state is treated as refused.

**J8. One judge, one route, one model.** Changing any of the three is a new judge version, and the rule that names it a
new rule approval whose preview says where the fields go, as D11's note already requires for the provider.

**J9. Where the fields go, in words.** Each route has its destination sentence for previews: "sent to Vercel AI Gateway
(ai-gateway.vercel.sh), which passes them to TypeSafe's Jev"; "sent to OpenRouter (openrouter.ai), which passes them
to Upstage's Solar Decide"; "sent to OpenAI (api.openai.com), to GPT-6 Luna".

**J2's note, 2026-11-18 (owner decision: "Allow subscriptions for judging, no caps").** Two routes stand beside the table,
as this Mac's does: `subscription-claude` and `subscription-codex`, a decision model on the person's own signed-in
`claude` or `codex`. A judge on one is of the `decision-model` kind, its `provider` `claude` or `codex`, its `model`
`default` (the program's own on the plan; no model flag) and its `endpoint` `cli:claude` or `cli:codex`, a word no
network check admits, so the sealed transport refuses it and only its own runner (`runtime/subscription-judge.ts`) runs
it. It holds no key; its AI account is the subscription's. The same reservation, gate and settlement as a hosted call
guard it, and its answer is one probability or a failed judgement. After that day's security review: only a
`decision-model` enablement that says `subscriptions: true`, approved with a preview that names the person's plans,
covers such a judge (an older one, naming hosted hosts only, never does); it runs only on the program versions its flags
were read from; a sender's `@` and `$` reach the program as JSON escapes; it runs in one fixed folder under the event
service's own, in turn; and an access-control entry that lets another user write where the program is refuses it.
After the owner's question and a security review on 2026-11-19: on macOS a folder or program the `admin` group (80) may
write, and others not, is taken only when nobody but the person and root can be in that group — this Mac's directory
alone on the search path, one group with that id and it `admin`, no nested group, no join password, no other member by
name or GeneratedUID, no other account with it as its primary group, and opendirectoryd counting no other account in it
— asked afresh for each check (`groupClosed`). The app's sign-in holds the program to the same rule (`ProgramRule`), and
the program's `PATH` puts the system's folders before its own.

**J10. In the app.** Settings → AI providers lists every provider, with whether it has a key, its key field and the
terminal command that sets one. Judges → "Set up a decision model": choose the model, then a route that serves it
(routes whose provider has no key say so), then set up. The app reads
the models and routes from the event service through a new read, `judge routes`, with a CLI command and an MCP tool
calling one operation (a `capabilities.json` row), rather than keeping its own copies. **(lead's call.)**

**J11. One company per route — the owner's answer needed.** A gateway (OpenRouter, Vercel) may pass a model's request
to one of several companies that host it, and a provider may keep or train on what it is sent. The lead's
recommendation: a route ships only if its fields reach the one company its preview names — where the gateway documents
a request field that pins the upstream, that field is part of the route's fixed request (J4 allows it per route); where
it cannot be pinned, the route is left out. What each provider keeps or trains on is written in its record (J7) and
shown at setup and in the rule's preview, but is not by itself a reason to leave a route out.

## 5. What changes for the person

They can choose Jev through Vercel as well as TypeSafe and OpenRouter, or another decision model (Microsoft's,
Perplexity's, Liquid AI's, Upstage's, OpenAI's GPT-6 Luna), or one on their own Mac. Each is set up once: a key in the
app or the terminal, then a choice in the app. A workflow's approval still says exactly where a message's fields go,
and to which company.

## 6. Phases

Each lands with its tests green and changes nothing the person sees until P6:

1. Provider records for every route in J2, and the notes in D5, D7 and D11 of the events design.
2. The routes table with today's two routes only; the tests that pin the set read the table. No behaviour change.
3. Vercel AI Gateway's System One routes, with the `vercel` provider and its migration.
4. Solar Decide through OpenRouter, and the `decision-model` kind.
5. OpenAI's Decisions wire and route, with the `openai` provider.
6. The app: providers, the setup dialog, `judge routes`, the Rust allowlist, and the lockstep test.
7. The owner tries it on the real install with their own keys. No release process until they confirm.

## 7. Left to the builder

File layout inside the packages, names, the migration's number, test names, and copy within the app's plain-words
rules. The exact code of each adapter, given J4's fields.

## 8. Review focus

- An alias or router id getting into the table, or the table and the Rust list drifting.
- A Decisions refusal or a missing probability read as an answer.
- A third header on a hosted call, or a redirect followed.
- `judge-transport.test.ts:1333-1351` matches exact source text in `pinned-connection.ts:171-172` and `judges.ts:433-434`:
  P2 rewrites those lines, so that test is updated in the same change, never skipped.
- A provider key reachable from an MCP tool or an agent's marker.

## 9. Sources (read 2026-11-06)

- OpenAI, Decisions guide: https://developers.openai.com/api/docs/guides/decisions (GA; `POST /v1/decisions`;
  `gpt-6-luna`; $0.10 per million uncached input tokens, output not charged; predicate answers carry `probability`).
- Vercel, TypeSafe API with AI Gateway: https://vercel.com/docs/ai-gateway/sdks-and-apis/typesafe (base
  `https://ai-gateway.vercel.sh/typesafe`; `POST /typesafe/v1/systemone`; `GET /typesafe/v1/models`; Bearer AI Gateway
  key; model `typesafe-ai/jev` in its examples; decision fallbacks as an extension; Decision-1, Decider V1.2, d1 and
  Laya listed among its decision models).
- OpenRouter, TypeSafe models: https://openrouter.ai/~typesafe; the owner's link https://openrouter.ai/typesafe/jev-1.14.
- OpenRouter, Solar Decide: https://openrouter.ai/upstage/solar-decide (reported at $0.05 per million input tokens, in
  beta; its endpoint to be confirmed).
- Pydantic AI, System One models: https://pydantic.dev/docs/ai/models/system-one/ (Ollama 0.35+ serves decision models
  such as Nimble and Tev1 over `/v1/systemone`).
