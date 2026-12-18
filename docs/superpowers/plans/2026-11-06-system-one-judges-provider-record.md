# System One judges — provider record, read 2026-11-06

The record J7 of `docs/superpowers/specs/2026-11-06-system-one-judges-design.md` asks for. Each entry was read through
a summarising fetch tool on 2026-11-06, from the provider's own pages; field names and shapes are as those pages give
them, and anything a page does not state is marked **not stated** and treated as refused. No provider was called, and
no key was used.

## Ollama — is the local model server there

Read for `judge local-status`, which reads a person's own server, sends no message and installs nothing. It is a command
and an app read, and no MCP tool: what answers and what does not shows which loopback ports hold a service.

Source: <https://docs.ollama.com/api-reference/get-version> (read 2026-11-06)

- `GET /api/version`, example `curl http://localhost:11434/api/version`. A `200`, `application/json`, with `version`: a
  string, "Version of Ollama"; the page's example is `0.12.6`.
- Whether `version` is required, its exact format and any other field: **not stated**. So `version` is taken only when
  it matches a closed `x.y.z` form, with or without a suffix; anything else is "something answers, and it does not read
  as Ollama". It is compared by those three numbers, and only those numbers are returned, so no text the server chose
  reaches a result.

Source: <https://docs.ollama.com/api/tags> (read 2026-11-06)

- `GET /api/tags`, "Fetch a list of models and their details". A `200` with a top-level `models` array, each entry
  `name`, `model`, `size`, `digest`, `details`, `modified_at`, and `remote_model` and `remote_host`, which "apply only to
  remote models".
- Sorting, pagination and error bodies: **not stated**. Entries are read for those names and those two fields, and no
  text from them reaches a result.

Source: <https://docs.ollama.com/capabilities/decision> (read 2026-11-06)

- Decision models need "Ollama v0.35.0 or later". Image judging needs v0.35.1, and cloud models (`:cloud`) through a local
  server v0.40.5: a cloud model's request leaves the machine, so such a model is never called ready.
- Local requests need no API key. `ollama pull nimble` is the pull command the page shows.
- Memory or hardware needed for a model: **not stated**, so the app says nothing about whether a Mac can run one.

**What a local judge can and cannot know.** A cloud model's request leaves the machine through the local server, while
every screen says nothing does. So a name ending in `cloud` is refused wherever a local judge is made or called, and
where the server answers, `judge setup` refuses a model `/api/tags` marks remote. Two things stay unknowable. A server
that does not answer at setup cannot be asked: turning the judge on stays allowed, and setup says it was not checked. And
a plain name that a server starts running elsewhere after setup is not seen at call time. The Judges row shows it the
next time it reads the server.

Also: <https://pydantic.dev/docs/ai/models/system-one/> (read 2026-11-06), "v0.35.0 and later runs decision models
locally over this API"; "Ollama also takes at most 64 questions and a 64 KiB request".

## The rule these routes are held to

J2 and J11: a route ships when its pages give a fixed model id, a probability for a yes/no answer, and, through a
gateway, a documented request field that holds the request to the one company its preview names. What a provider keeps
is written here and shown, and is not by itself a reason to leave a route out. The rule lives in one place in the code
(`JUDGE_ROUTE_RULE`, `domain/judge-routes.ts`).

| Model | Route | Endpoint | Model id | Wire | Held to one company by | Outcome |
|---|---|---|---|---|---|---|
| Jev 1.13 | TypeSafe | `https://api.typesafe.ai/v1/systemone` | `jev-1.13.0` | System One | it is the company | ships |
| Jev 1.14 | TypeSafe | `https://api.typesafe.ai/v1/systemone` | `jev-1.14.0` | System One | it is the company | ships |
| Jev 1.14 | OpenRouter | `https://openrouter.ai/api/v1/systemone` | `typesafe/jev-1.14` | System One | `provider.only`, `allow_fallbacks: false` | ships |
| Solar Decide | OpenRouter | `https://openrouter.ai/api/v1/systemone` | `upstage/solar-decide-20260928` | System One | `provider.only`, `allow_fallbacks: false` | ships |
| Jev 1.14 | Vercel AI Gateway | `https://ai-gateway.vercel.sh/v1/decisions` | `typesafe-ai/jev-1.14.0` | Decisions | `providerOptions.gateway.only` | ships, **not at the design's endpoint** |
| Decider V1.2 27B and Flash V1.2 4B | Vercel AI Gateway | `https://ai-gateway.vercel.sh/v1/decisions` | `perplexity/pplx-decider-v1.2`, `perplexity/pplx-decider-flash-v1.2` | Decisions | `providerOptions.gateway.only` | ships, **not at the design's endpoint** |
| GPT-6 Luna | OpenAI | `https://api.openai.com/v1/decisions` | `gpt-6-luna` | Decisions | it is the company | ships |
| Microsoft Decision-1 | Vercel AI Gateway | | `microsoft/microsoft-decision-1` | | | **left out:** no fixed id |
| Liquid AI d1 | Vercel AI Gateway | | `liquid/d1` | | | **left out:** no fixed id |
| Jev | Vercel, `typesafe-ai/jev` | | | | | **left out:** the unversioned id is not documented as fixed, and two companies serve it |

**Where this differs from the design.** J2 puts Vercel's routes at `https://ai-gateway.vercel.sh/typesafe/v1/systemone`.
That path is real, but Vercel documents `only` for the REST API, for `/v1/decisions` ("restrict providers") and the AI
SDK, and for the TypeSafe-compatible path says only that it accepts the "AI Gateway extension" for decision fallbacks.
Sending `only` there would be a guess, and J11 leaves out a route that cannot be pinned. Vercel's own advice is "If you
are writing new code instead of migrating, use the Decision API", so the routes use `/v1/decisions`, on J4's Decisions
wire. Same host, same key and same company at the end; a different path and wire from J2's table.

## TypeSafe — Jev, direct

Source: <https://docs.typesafe.ai/models> (read 2026-11-06)

- `jev-1.14.0`, "available from October 14, 2026", and `jev-1.13.0`. `jev-latest` and `jev-preview` are aliases and are
  never approved. Both models answer at `POST /v1/systemone`.
- Limits: 64k per request and 32k per question by default. Rate limits: set per organisation, `429` past them; values
  **not stated**.
- Price: $42 per billion tokens ($0.042 per million), input only; output is free.
- Keeps or trains: "Jev is not trained on customer requests or responses." Retention period: **not stated**; the page
  points to its Legal page.

The request, the response and the key are the 2026-10-10 record's
(`docs/superpowers/plans/2026-10-10-events-phase-e-provider-record.md`).

## OpenRouter — System One

Source: <https://openrouter.ai/docs/api/api-reference/systemone/submit-a-system-one-request> (read 2026-11-06)

- `POST https://openrouter.ai/api/v1/systemone`, `Authorization: Bearer <key>`.
- Request: `model`, `state`, `questions` required; `provider` optional, "Provider routing preferences for the request",
  `additionalProperties: false`, with `only` ("List of provider slugs to allow"), `order`, `ignore`, `allow_fallbacks`
  (default `true`; `false` returns the upstream error), `data_collection`, `zdr` and others.
- Response: `model`, `answers`, `usage` required; `id`, `provider` (example `TypeSafe`) and `annotations` optional. A
  `noul` answer is `type` and `noul`; a `refusal` answer has no value.
- `usage`: `input_tokens`, `output_tokens` required; `cost`, `cost_details`, `input_tokens_details`, `is_byok` optional.

**This corrects the code as it stood.** The transport took OpenRouter's answer as exactly `answers`, `model` and
`usage`, with exactly two usage fields, so a real answer carrying `id`, `provider` or `usage.cost` would have been
refused as malformed. <https://openrouter.ai/docs/guides/community/typesafe-sdk> says it does return them. No judge had
yet run on a real install, which is why it went unseen. Each route now lists its own documented extras.

Source: <https://openrouter.ai/docs/guides/community/jev> (read 2026-11-06)

- `typesafe/jev-1.14` (current), `typesafe/jev-1.13`; `~typesafe/jev-latest` is an alias and is never approved.
- <https://openrouter.ai/typesafe/jev-1.14/providers>: "Jev 1.14 is served by 1 provider." The response example names
  it `TypeSafe`, which is the word this route's `only` carries. Its slug is **not stated**: the owner's first real
  call proves it. A wrong word fails closed, as a refused call.
- Data policy for this endpoint: **not stated** here; TypeSafe's own line is above.

Source: <https://openrouter.ai/upstage/solar-decide/providers> (read 2026-11-06)

- "Upstage's structured decision model", which "uses the same /v1/systemone schema as Jev" and is "served as a System
  One endpoint on Solar Mini 4". Provider: Upstage, whose OpenRouter slug is `upstage`
  (<https://openrouter.ai/docs/client-sdks/go/models/operations/provider>).
- The fixed id: the design names `upstage/solar-decide`, which a page does not call fixed. OpenRouter's advice is to "Pin
  the chosen `canonical_slug` (or the versioned `id`) in one config value and never an alias"
  (<https://openrouter.ai/skills/openrouter-decisions>), and <https://openrouter.ai/upstage/solar-decide-20260928/providers>
  resolves to this model, with OpenRouter's date for it, 2026-09-28. So the route names the dated id. That the API
  takes it is inferred from that advice and from the dated form in OpenRouter's response example; the owner's first
  real call proves it, and a wrong word fails closed.
- Reported price: $0.05 per million input tokens, output free; in beta, and a third party warns its schema may change
  before general availability. The transport refuses anything else as malformed.
- Keeps or trains: **not stated**. OpenRouter says that where it cannot establish a provider's policy it "assume[s]
  that the endpoint both retains and trains on data"
  (<https://openrouter.ai/docs/guides/routing/provider-selection>). OpenRouter's own retention:
  **not stated** on its logging page.

Sources: <https://openrouter.ai/api/v1/models/openai/gpt-6-luna-decisions/endpoints>,
<https://openrouter.ai/openai/gpt-6-luna-decisions>, <https://openrouter.ai/docs/api/api-reference/systemone/submit-a-system-one-request>,
<https://openrouter.ai/skills/openrouter-decisions> (read 2026-11-12; route added 2026-11-13, the owner's go)

- `openai/gpt-6-luna-decisions`, output modality `decisions`, "served through OpenAI's Decisions API". Two endpoints,
  both on the dated id `openai/gpt-6-luna-decisions-20261006`: provider OpenAI (tag `openai`) and Azure (tag `azure`),
  each $0.10 per million input tokens, output free. The model page gives "Released Oct 6, 2026" and the question types
  `noul`, `choice` and `score`.
- The route `gpt-6-luna-openrouter` names the dated id and holds the call to OpenAI: `only: ['openai']`,
  `allow_fallbacks: false`; an answer whose `provider` is not OpenAI is refused.
- That OpenRouter's System One path (`/api/v1/systemone`) serves this model is **inferred, not stated**: the decisions
  skill says every decision model "speaks the same Decisions API", "also served as the TypeSafe-SDK-compatible System
  One API", without naming the path. The owner's first real call proves it (below), and a wrong path fails closed.
- Keeps or trains: **not stated** for this endpoint; OpenRouter's rule for an unknown policy applies (above).
- `openai/gpt-6-luna` (chat completions) is a different model and is not a judge.

## Vercel AI Gateway

Source: <https://vercel.com/docs/ai-gateway/sdks-and-apis/openai-decisions> (read 2026-11-06)

- `POST https://ai-gateway.vercel.sh/v1/decisions`, `Authorization: Bearer <AI Gateway API key>`, "the same request and
  response shapes as the OpenAI Decisions API".
- "The request body also accepts AI Gateway `providerOptions`, so you can require zero data retention, restrict
  providers, or add decision fallbacks."
- Response: `model`, `answers`, `usage` (`input_tokens`, `output_tokens`, `total_tokens`), `provider_metadata.gateway`.
  A predicate answer is `type`, `name`, `probability`; a refusal is `{ "type": "refusal", "name": ... }`.

Source: <https://vercel.com/docs/ai-gateway/models-and-providers/provider-options> and
<https://vercel.com/docs/ai-gateway/models-and-providers/provider-filtering-and-ordering> (read 2026-11-06)

- "`only` is a hard filter: AI Gateway routes only to the listed providers and never fails over outside the list."
  Slugs include `typesafe-ai`, `perplexity`, `azure`, `liquid`. `provider_metadata.gateway.routing.finalProvider` names
  who served the request.

Source: <https://vercel.com/docs/ai-gateway/modalities/decision> and
<https://vercel.com/docs/ai-gateway/models-and-providers/decision-fallbacks> (read 2026-11-06)

- `{ type: 'input_json', data: state }` is the documented form for structured state.
- "Decision fallbacks are opt-in": a request with no conditional `models` entry keeps its behaviour. The routes send none.

Fixed ids:

- Jev: <https://vercel.com/changelog/typesafe-ais-jev-1-14-is-now-available-on-ai-gateway>, "Use
  `typesafe-ai/jev-1.14.0` as the model name"; <https://vercel.com/i/jev-integrations>, "To select Jev 1.14 explicitly,
  use … `typesafe-ai/jev-1.14.0` with Gateway". <https://vercel.com/ai-gateway/models/jev-1.14.0> lists `typesafe-ai`
  alone. `typesafe-ai/jev` is served by `typesafe-ai` and `digitalocean`, and is not called fixed.
- Decider: <https://vercel.com/changelog/perplexity-decider-v1-2-models-now-available-on-ai-gateway> maps
  `perplexity/pplx-decider-v1.2` to Decider V1.2 27B and `perplexity/pplx-decider-flash-v1.2` to Decider Flash V1.2 4B,
  "The models answer typed questions with probabilities", and for Boolean questions the result is the likelihood of yes.
  <https://vercel.com/ai-gateway/models/pplx-decider-v1.2> lists `perplexity` alone. That the id stays on V1.2 is read
  from that mapping; the page does not use the word fixed.
- Left out: `microsoft/microsoft-decision-1`
  (<https://vercel.com/changelog/microsoft-decision-1-now-available-on-ai-gateway>, served by `azure`) and `liquid/d1`
  (<https://vercel.com/changelog/liquid-ai-d1-is-available-on-ai-gateway>, served by `liquid`). Neither id carries a
  version and neither page says whether it is pinned. The Microsoft page also does not say a yes/no answer carries a
  probability.

Key and keeps:

- <https://vercel.com/docs/ai-gateway/authentication-and-byok>: an AI Gateway API key, made on the dashboard's AI
  Gateway API Keys page. OIDC and BYOK are not used.
- <https://vercel.com/kb/guide/control-ai-provider-data>: "AI Gateway permanently deletes prompts and responses after
  requests complete." Routing attempt details expire after 30 days. A provider's own terms apply: `only` does not
  change them, and `zeroDataRetention` and `disallowPromptTraining` are not sent, because no page says what either does
  to these models. Perplexity's retention: **not stated**.
- Price: `typesafe-ai/jev-1.14.0` $0.04 per million input tokens; `perplexity/pplx-decider-v1.2` reported at $0.02.

## OpenAI — Decisions

Source: <https://developers.openai.com/api/docs/guides/decisions> (read 2026-11-06)

- `POST https://api.openai.com/v1/decisions`, `Authorization: Bearer <key>`. Generally available.
- `gpt-6-luna` is "the only currently supported model". A dated snapshot: **not stated**, so the route names
  `gpt-6-luna`, as J2 allows.
- Request: `model`, `input`, `questions`. A JSON part is `{ "type": "input_json", "data": … }`, in a `user` message. A
  yes/no question is `{ "type": "predicate", "name": …, "instructions": … }`.
- Limits: 1 to 400 questions. Price: $0.10 per million uncached input tokens; output is not charged.

Source: <https://developers.openai.com/api/reference/resources/decisions/methods/create> (read 2026-11-06)

- Response: `answers`, `model`, `usage`. A predicate answer is `type`, `name`, `probability`; "The model declined to
  answer this question" is `{ "type": "refusal", "name": … }`.
- `usage`: `input_tokens`, `input_tokens_details` (`cached_tokens`, `cache_write_tokens`), `output_tokens`,
  `output_tokens_details` (`reasoning_tokens`), `total_tokens`.

Source: <https://developers.openai.com/api/docs/guides/your-data> (read 2026-11-06)

- "data sent to the OpenAI API is not used to train or improve OpenAI models" unless you opt in.
- `/v1/decisions`: abuse monitoring logs "retained for up to 30 days" by default; Zero Data Retention needs eligibility.

## What only a real call proves

No provider has been called. Each of these is inferred from the pages above, and each fails closed, as a refused call or
a judge degraded with its reason recorded, not as a wrong answer:

1. OpenRouter accepts `only: ['TypeSafe']` for Jev. The slug is **not stated**; the word is the response example's. A wrong
   word refuses every call on the existing OpenRouter Jev route.
2. OpenRouter accepts the dated `upstage/solar-decide-20260928` as a request's model.
3. OpenRouter accepts `upstage` in `only` on Solar's route.
4. `gpt-6-luna` stays the id OpenAI answers to.
5. Vercel honours `only` on `/v1/decisions` for these models. Its pages say the body takes it; the answer's
   `finalProvider` is checked either way.
6. GPT-6 Luna stays within a rule's `maxOutputTokens`. <https://developers.openai.com/api/reference/resources/decisions/methods/create>
   (read 2026-11-06) lists `usage.output_tokens` and `usage.output_tokens_details.reasoning_tokens` with no description,
   and the guide says only that "Output tokens are not charged", so whether output counts reasoning is **not stated**.
   Vercel's example for `openai/gpt-6-luna-decisions` shows `output_tokens: 0`. If a real answer counts reasoning, the
   app's default limit refuses it as `OUTPUT_TOKEN_LIMIT_EXCEEDED`, if the answer runs past it.

7. OpenRouter serves `openai/gpt-6-luna-decisions-20261006` on `/api/v1/systemone`, takes `openai` in `only`, and names
   `OpenAI` as the answer's `provider` (route `gpt-6-luna-openrouter`, added 2026-11-13).

**Open, for the same limit.** Vercel's own examples for `typesafe-ai/jev` show `output_tokens` of 20 and 21 for one
question, above that default of 16 (<https://vercel.com/docs/ai-gateway/sdks-and-apis/typesafe>,
<https://vercel.com/docs/ai-gateway/modalities/decision>, read 2026-11-06). Taken at face value, a Jev judge with the app's
defaults is refused through Vercel, and perhaps on the other Jev routes. Nothing was changed for this: the default is in
`rule-editor/model.ts`, `workflows/canvas.ts` and `StepSettings.tsx`, output is free on every route here, and raising it
is a decision about an approved number.

**Settled for the app's default, 2026-11-06.** A step made in the app now starts at 64, not 16: output is not charged on these
routes, and the limit exists to catch a runaway answer, not to fit a tight one. A stored judge keeps the number it was
approved with. A real call still has to show what each route reports.

## What an approval says

J9 and J11 hold for every judge a workflow uses: the gate's own in `agentic`, and each judge or route step's in its flow.
The terminal preview and the app's review both name each one's destination and what is kept, and the app says nothing
leaves the Mac only when no hosted judge is asked.

## What the transport takes from this record

- An answer is read by one strict reader, `network/http-response.ts`, whichever way it is framed: a `Content-Length`,
  chunks, or the connection's close. A page does not say which a provider uses, and a gateway may chunk, so all three
  are read. Truncated, malformed or ambiguous framing is a failed call and never reaches the JSON parser.
- A hosted call carries exactly `Authorization` and `Content-Type`.
- A Decisions `refusal`, a probability that is missing or outside 0 to 1, a question name that is not the one asked,
  and any field a route's record does not list, is malformed: no-match, the judge degraded, the reason recorded.
- Where a gateway says who answered, the answer must name the route's company, and on Vercel the model asked for. A
  fallback that answered is malformed, even though the routes ask for none.
