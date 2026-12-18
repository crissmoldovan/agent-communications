//! The rule editor's documents and its approval (0.33.0, design 2026-10-26-rules-that-act-0330 §3.1–§3.3): a rule the
//! person wrote in the app, and each target it needs, go to the events CLI on stdin (`rule create|update -`, `target
//! add|update -`, `rule analyse --draft -`), never in argv; each is checked here first — one JSON object of the shape its
//! command takes, with an id the app's grammar takes and a whole version — and refused otherwise. The activation `rule
//! enable` prepares is the app's own, recorded with its digest (`terminal::Prepared`), and only that one is approved in
//! the app (`rule approve`), once, after the person pressed Approve. The approval view the preview reads reaches the
//! window without its challenges: only the CLI ever answers one.
//!
//! Workflows (0.36.0, plan 2026-10-27-workflows-0360 I7) hand their documents over the same way: a workflow to check or
//! try, a subscriber (`subscriber add|update -`), a project (`project add|update -`) and what Describe it is asked
//! (`workflow describe`), each checked here first and refused otherwise. A Linear change is a target the editor makes.

use crate::grammar;
use crate::ipc::AppError;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

/// The most a rule document may be, in bytes of compact JSON: well past any rule the editor makes, and inside one pipe's
/// buffer, so handing it to the CLI never waits on it.
pub const RULE_DOCUMENT_LIMIT: usize = 48 * 1024;

/// The most a target document may be, in bytes of compact JSON.
pub const TARGET_DOCUMENT_LIMIT: usize = 16 * 1024;

/// The highest version the app names: far past any rule's, and well inside a JSON number's whole range.
pub const VERSION_LIMIT: u64 = 1_000_000;

/// The target kinds the editor makes or changes (design §3.4–§3.6): the dry-run log, the Queue, a Linear issue and an
/// agent session; and since 0.36.0 a Linear change, which comments on, updates or closes the issue a workflow made
/// (spec 2026-10-27-workflows §4.2). A webhook is one too from 0.37.0 (screens rework §9), with a plain URL only
/// (`plain_webhook`): its signing secret, and a secret URL, are made at the terminal (events design D2). A stream is
/// never one.
pub const TARGET_KINDS: [&str; 5] = ["dry-run", "queue", "linear", "session", "linear-change"];

/// Whether a webhook target document holds a plain URL and nothing secret (screens rework §9): its `url` exactly `{
/// "kind": "plain", "value": <text> }`, and no field whose name says it is a secret, a token or a key. A secret URL —
/// its `kind` `secret`, set with `target url set` — and the signing secret, made with `target secret create`, stay the
/// person's at the terminal (D2); the event service checks the rest of the document, and the URL's policy, itself.
fn plain_webhook(map: &serde_json::Map<String, Value>) -> bool {
    let secretive = map.keys().any(|key| {
        let key = key.to_ascii_lowercase();
        ["secret", "token", "password", "key"]
            .iter()
            .any(|word| key.contains(word))
    });
    let plain_url = matches!(map.get("url"), Some(Value::Object(url))
        if url.len() == 2
            && url.get("kind").and_then(Value::as_str) == Some("plain")
            && url.get("value").and_then(Value::as_str).is_some_and(|value| !secret_path_host(value)));
    !secretive && plain_url
}

/// The webhook hosts whose address is itself the secret (security review L3), as the event service lists them
/// (`SECRET_PATH_HOSTS`, `packages/events-daemon/src/domain/webhook-target.ts`): Slack's incoming webhooks, Discord's,
/// Microsoft Teams', Zapier's, IFTTT's and Telegram's bot API. One of them is a secret URL, made with `target url set`,
/// never a plain one.
pub const SECRET_PATH_HOSTS: [&str; 9] = [
    "hooks.slack.com",
    "discord.com",
    "discordapp.com",
    "canary.discord.com",
    "ptb.discord.com",
    "outlook.office.com",
    "hooks.zapier.com",
    "maker.ifttt.com",
    "api.telegram.org",
];

/// Whether a plain URL's host is one of `SECRET_PATH_HOSTS`, or a Teams tenant's `….webhook.office.com`.
fn secret_path_host(value: &str) -> bool {
    let rest = value
        .strip_prefix("https://")
        .or_else(|| value.strip_prefix("http://"))
        .unwrap_or(value);
    let authority = &rest[..rest.find(['/', '?', '#']).unwrap_or(rest.len())];
    let host_port = authority
        .rsplit_once('@')
        .map_or(authority, |(_, host)| host);
    let host = if host_port.starts_with('[') {
        host_port
    } else {
        host_port.split(':').next().unwrap_or(host_port)
    };
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    SECRET_PATH_HOSTS.contains(&host.as_str()) || host.ends_with(".webhook.office.com")
}

/// The most a subscriber document may be, in bytes of compact JSON (0.36.0): as a target's.
pub const SUBSCRIBER_DOCUMENT_LIMIT: usize = 16 * 1024;

/// The subscriber kinds (0.36.0, spec §4.2): one live on this Mac, and a signed webhook off it.
pub const SUBSCRIBER_KINDS: [&str; 2] = ["sse", "webhook"];

/// The most a project document may be, in bytes of compact JSON (0.36.0): its profile is at most 2,000 characters.
pub const PROJECT_DOCUMENT_LIMIT: usize = 8 * 1024;

/// The most of the person's words Describe it sends, in characters (0.36.0, spec §11.4).
pub const DESCRIBE_WORDS_LIMIT: usize = 4000;

/// The most answers Describe it is given back in one round: one for each of its at most five questions.
pub const DESCRIBE_ANSWERS_LIMIT: usize = 5;

/// The most the current draft sent along may be, in bytes of compact JSON: a rule document's bound.
pub const DESCRIBE_DRAFT_LIMIT: usize = RULE_DOCUMENT_LIMIT;

/// The most a whole Describe it request may be, in bytes of compact JSON: inside the 64 KB the model is sent.
pub const DESCRIBE_REQUEST_LIMIT: usize = 64 * 1024;

/// The most turns a conversation's request carries (0.37.0 round 3, design 2026-10-29-describe-test-bench §1.2).
pub const DESCRIBE_TURNS_LIMIT: usize = 40;

/// The most a conversation's request may be, in bytes of compact JSON: its words, its turns — ten examples of up to
/// 8,000 characters among them — and the draft. The event service bounds each part again.
pub const DESCRIBE_CONVERSATION_LIMIT: usize = 256 * 1024;

/// The most accounts a conversation may look things up in (0.37.0 round 4, design 2026-10-30 §3.5), as the event service
/// takes them (`DESCRIBE_V2_LIMITS.lookups`).
pub const DESCRIBE_LOOKUPS_LIMIT: usize = 64;

fn whole_version(value: Option<&Value>) -> bool {
    value
        .and_then(Value::as_u64)
        .is_some_and(|version| (1..=VERSION_LIMIT).contains(&version))
}

fn id_of<'a>(map: &'a Map<String, Value>, key: &str) -> Option<&'a str> {
    map.get(key)
        .and_then(Value::as_str)
        .filter(|id| grammar::rule_id(id))
}

fn compact(value: &Value) -> Vec<u8> {
    serde_json::to_vec(value).unwrap_or_default()
}

/// A rule document, as the editor made it: one JSON object, its `ruleId` an id the app's grammar takes, its `version`
/// a whole number from 1, and at most `RULE_DOCUMENT_LIMIT` bytes. The event service checks the rest.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "Value", into = "Value")]
pub struct RuleDocument(Value);

impl TryFrom<Value> for RuleDocument {
    type Error = AppError;

    fn try_from(value: Value) -> Result<Self, Self::Error> {
        let Value::Object(map) = &value else {
            return Err(AppError::refused("a rule document is one JSON object"));
        };
        if id_of(map, "ruleId").is_none() {
            return Err(AppError::refused(
                "a rule document names its rule by an id the app takes",
            ));
        }
        if !whole_version(map.get("version")) {
            return Err(AppError::refused(
                "a rule document's version is a whole number from 1",
            ));
        }
        if compact(&value).len() > RULE_DOCUMENT_LIMIT {
            return Err(AppError::refused("a rule document is at most 48 KiB"));
        }
        Ok(RuleDocument(value))
    }
}

impl From<RuleDocument> for Value {
    fn from(document: RuleDocument) -> Value {
        document.0
    }
}

impl RuleDocument {
    /// The document as the CLI reads it on stdin: compact JSON.
    pub fn bytes(&self) -> Vec<u8> {
        compact(&self.0)
    }

    /// The rule's id, which the grammar took.
    pub fn rule_id(&self) -> &str {
        self.0.get("ruleId").and_then(Value::as_str).unwrap_or("")
    }
}

/// A target document, as the editor made it: one JSON object, its `targetId` an id the app takes, its `version` a whole
/// number from 1, its `kind` one of `TARGET_KINDS`, and at most `TARGET_DOCUMENT_LIMIT` bytes.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "Value", into = "Value")]
pub struct TargetDocument(Value);

impl TryFrom<Value> for TargetDocument {
    type Error = AppError;

    fn try_from(value: Value) -> Result<Self, Self::Error> {
        let Value::Object(map) = &value else {
            return Err(AppError::refused("a target document is one JSON object"));
        };
        if id_of(map, "targetId").is_none() {
            return Err(AppError::refused(
                "a target document names its target by an id the app takes",
            ));
        }
        if !whole_version(map.get("version")) {
            return Err(AppError::refused(
                "a target document's version is a whole number from 1",
            ));
        }
        let kind = map.get("kind").and_then(Value::as_str);
        if kind == Some("webhook") {
            if !plain_webhook(map) {
                return Err(AppError::refused(
                    "the app makes a webhook target with a plain URL and nothing secret: a secret URL and the signing secret are made at the terminal",
                ));
            }
        } else if !kind.is_some_and(|kind| TARGET_KINDS.contains(&kind)) {
            return Err(AppError::refused(
                "the app makes a dry-run log, a Queue, a Linear issue, a Linear change, an agent session or a webhook target, and no other",
            ));
        }
        if compact(&value).len() > TARGET_DOCUMENT_LIMIT {
            return Err(AppError::refused("a target document is at most 16 KiB"));
        }
        Ok(TargetDocument(value))
    }
}

impl From<TargetDocument> for Value {
    fn from(document: TargetDocument) -> Value {
        document.0
    }
}

impl TargetDocument {
    /// The document as the CLI reads it on stdin: compact JSON.
    pub fn bytes(&self) -> Vec<u8> {
        compact(&self.0)
    }
}

/// A subscriber document (0.36.0, spec §4.2): one JSON object, its `subscriberId` an id the app's grammar takes, its
/// `version` a whole number from 1, its `kind` `sse` or `webhook`, and at most `SUBSCRIBER_DOCUMENT_LIMIT` bytes. A
/// token, a signing secret or a secret URL is never one's: each is made at the terminal. The event service checks the
/// rest.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "Value", into = "Value")]
pub struct SubscriberDocument(Value);

impl TryFrom<Value> for SubscriberDocument {
    type Error = AppError;

    fn try_from(value: Value) -> Result<Self, Self::Error> {
        let Value::Object(map) = &value else {
            return Err(AppError::refused(
                "a subscriber document is one JSON object",
            ));
        };
        if !map
            .get("subscriberId")
            .and_then(Value::as_str)
            .is_some_and(grammar::subscriber_id)
        {
            return Err(AppError::refused(
                "a subscriber document names its subscriber by an id the app takes",
            ));
        }
        if !whole_version(map.get("version")) {
            return Err(AppError::refused(
                "a subscriber document's version is a whole number from 1",
            ));
        }
        let kind = map.get("kind").and_then(Value::as_str);
        if !kind.is_some_and(|kind| SUBSCRIBER_KINDS.contains(&kind)) {
            return Err(AppError::refused(
                "a subscriber is live on this Mac (sse) or a webhook, and no other",
            ));
        }
        if compact(&value).len() > SUBSCRIBER_DOCUMENT_LIMIT {
            return Err(AppError::refused("a subscriber document is at most 16 KiB"));
        }
        Ok(SubscriberDocument(value))
    }
}

impl From<SubscriberDocument> for Value {
    fn from(document: SubscriberDocument) -> Value {
        document.0
    }
}

impl SubscriberDocument {
    /// The document as the CLI reads it on stdin: compact JSON.
    pub fn bytes(&self) -> Vec<u8> {
        compact(&self.0)
    }
}

/// A project document (0.36.0, spec §8.1): one JSON object of at most `PROJECT_DOCUMENT_LIMIT` bytes, its `projectId`,
/// when it names one, an id the app's grammar takes. The event service checks the rest: its folders, its profile and
/// its hints.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "Value", into = "Value")]
pub struct ProjectDocument(Value);

impl TryFrom<Value> for ProjectDocument {
    type Error = AppError;

    fn try_from(value: Value) -> Result<Self, Self::Error> {
        let Value::Object(map) = &value else {
            return Err(AppError::refused("a project document is one JSON object"));
        };
        if map
            .get("projectId")
            .is_some_and(|id| !id.as_str().is_some_and(grammar::project_id))
        {
            return Err(AppError::refused(
                "a project document names its project by an id the app takes",
            ));
        }
        if compact(&value).len() > PROJECT_DOCUMENT_LIMIT {
            return Err(AppError::refused("a project document is at most 8 KiB"));
        }
        Ok(ProjectDocument(value))
    }
}

impl From<ProjectDocument> for Value {
    fn from(document: ProjectDocument) -> Value {
        document.0
    }
}

impl ProjectDocument {
    /// The document as the CLI reads it on stdin: compact JSON.
    pub fn bytes(&self) -> Vec<u8> {
        compact(&self.0)
    }
}

/// What Describe it is asked (0.36.0, spec §11.4, plan I7): one JSON object of `words`, the person's description, 1 to
/// `DESCRIBE_WORDS_LIMIT` characters; `example`, a message the person pasted, which the event service sends inside the
/// untrusted envelope as an example, at most `DESCRIBE_WORDS_LIMIT` characters; `answers`, when it has them, at most
/// `DESCRIBE_ANSWERS_LIMIT`, each a JSON object or a string; and `draft`, the current draft sent along, its text or its
/// document, at most `DESCRIBE_DRAFT_LIMIT` bytes. Nothing else is taken, and the whole is at most
/// `DESCRIBE_REQUEST_LIMIT` bytes. The event service checks the rest.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "Value", into = "Value")]
pub struct DescribeRequest(Value);

impl TryFrom<Value> for DescribeRequest {
    type Error = AppError;

    fn try_from(value: Value) -> Result<Self, Self::Error> {
        let Value::Object(map) = &value else {
            return Err(AppError::refused(
                "what Describe it is asked is one JSON object",
            ));
        };
        if map.contains_key("v") {
            return conversation_turn(map, &value).map(|()| DescribeRequest(value.clone()));
        }
        if map
            .keys()
            .any(|key| !["words", "example", "answers", "draft"].contains(&key.as_str()))
        {
            return Err(AppError::refused(
                "Describe it is asked your words, an example, your answers and the draft, and nothing else",
            ));
        }
        if let Some(example) = map.get("example") {
            if example
                .as_str()
                .is_none_or(|example| example.chars().count() > DESCRIBE_WORDS_LIMIT)
            {
                return Err(AppError::refused(
                    "a pasted example is text of at most 4,000 characters",
                ));
            }
        }
        let words = map.get("words").and_then(Value::as_str).unwrap_or("");
        if words.trim().is_empty() || words.chars().count() > DESCRIBE_WORDS_LIMIT {
            return Err(AppError::refused(
                "Describe it is given your words: 1 to 4,000 characters",
            ));
        }
        if let Some(answers) = map.get("answers") {
            let fits = answers.as_array().is_some_and(|answers| {
                answers.len() <= DESCRIBE_ANSWERS_LIMIT
                    && answers
                        .iter()
                        .all(|answer| answer.is_object() || answer.is_string())
            });
            if !fits {
                return Err(AppError::refused(
                    "Describe it is given at most five answers",
                ));
            }
        }
        if let Some(draft) = map.get("draft") {
            if !(draft.is_string() || draft.is_object())
                || compact(draft).len() > DESCRIBE_DRAFT_LIMIT
            {
                return Err(AppError::refused(
                    "the draft sent along is its text or its document, at most 48 KiB",
                ));
            }
        }
        if compact(&value).len() > DESCRIBE_REQUEST_LIMIT {
            return Err(AppError::refused(
                "what Describe it is asked is at most 64 KiB",
            ));
        }
        Ok(DescribeRequest(value))
    }
}

impl From<DescribeRequest> for Value {
    fn from(request: DescribeRequest) -> Value {
        request.0
    }
}

impl DescribeRequest {
    /// The request as the CLI reads it on stdin: compact JSON.
    pub fn bytes(&self) -> Vec<u8> {
        compact(&self.0)
    }

    /// Whether it is a conversation's turn (version 2, 0.37.0 round 3), which needs the events CLI of 0.37.0.
    pub fn is_conversation(&self) -> bool {
        self.0.get("v").and_then(Value::as_u64) == Some(2)
    }
}

/// A Claude session's id, as the CLI writes one: a UUID in lower case — exactly the canonical form, so it is never a
/// path, a flag or anything else (`workflow describe --forget` takes it too, 0.37.0 round 4, security review L7).
pub fn session_id(value: &str) -> bool {
    let parts: Vec<&str> = value.split('-').collect();
    parts.len() == 5
        && parts.iter().zip([8, 4, 4, 4, 12]).all(|(part, length)| {
            part.len() == length
                && part
                    .bytes()
                    .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        })
}

/// A conversation's turn (0.37.0 round 3 §1.2, §1.11): `v: 2`; `words`, 1 to `DESCRIBE_WORDS_LIMIT` characters;
/// `turns`, at most `DESCRIBE_TURNS_LIMIT` objects, each with a `kind`; `draft`, its text or its document, at most
/// `DESCRIBE_DRAFT_LIMIT` bytes, or null; `session`, a UUID or null; and, from round 4 (design 2026-10-30 §3.5),
/// `lookups`, the accounts it may look things up in — `{ accounts }`, 1 to `DESCRIBE_LOOKUPS_LIMIT` account names, each
/// once — or null, or left out. Nothing else is taken, and the whole is at most `DESCRIBE_CONVERSATION_LIMIT` bytes. The
/// event service reads each turn strictly.
fn conversation_turn(map: &Map<String, Value>, value: &Value) -> Result<(), AppError> {
    if map
        .keys()
        .any(|key| !["v", "words", "turns", "draft", "session", "lookups"].contains(&key.as_str()))
        || map.get("v").and_then(Value::as_u64) != Some(2)
    {
        return Err(AppError::refused(
            "a conversation's turn is its version, words, turns, draft, session and look-ups, and nothing else",
        ));
    }
    let words = map.get("words").and_then(Value::as_str).unwrap_or("");
    if words.trim().is_empty() || words.chars().count() > DESCRIBE_WORDS_LIMIT {
        return Err(AppError::refused(
            "Describe it is given your words: 1 to 4,000 characters",
        ));
    }
    let turns_fit = map
        .get("turns")
        .and_then(Value::as_array)
        .is_some_and(|turns| {
            turns.len() <= DESCRIBE_TURNS_LIMIT
                && turns
                    .iter()
                    .all(|turn| turn.get("kind").is_some_and(Value::is_string))
        });
    if !turns_fit {
        return Err(AppError::refused(
            "a conversation carries at most 40 turns, each of a kind",
        ));
    }
    match map.get("draft") {
        Some(Value::Null) => {}
        Some(draft @ (Value::String(_) | Value::Object(_)))
            if compact(draft).len() <= DESCRIBE_DRAFT_LIMIT => {}
        _ => {
            return Err(AppError::refused(
                "the draft sent along is its text or its document, at most 48 KiB, or none",
            ))
        }
    }
    match map.get("session") {
        Some(Value::Null) => {}
        Some(Value::String(id)) if session_id(id) => {}
        _ => {
            return Err(AppError::refused(
                "a conversation's session is a Claude session's id, or none",
            ))
        }
    }
    match map.get("lookups") {
        None | Some(Value::Null) => {}
        Some(Value::Object(lookups)) if lookups_fit(lookups) => {}
        _ => return Err(AppError::refused(
            "the accounts it may look things up in are 1 to 64 account names, each once, or none",
        )),
    }
    if compact(value).len() > DESCRIBE_CONVERSATION_LIMIT {
        return Err(AppError::refused(
            "a conversation's turn is at most 256 KiB",
        ));
    }
    Ok(())
}

/// Whether a conversation's look-ups are `{ accounts }` and nothing else: 1 to `DESCRIBE_LOOKUPS_LIMIT` account names,
/// each once.
fn lookups_fit(lookups: &Map<String, Value>) -> bool {
    let Some(accounts) = lookups.get("accounts").and_then(Value::as_array) else {
        return false;
    };
    let names: Vec<&str> = accounts.iter().filter_map(Value::as_str).collect();
    lookups.len() == 1
        && !names.is_empty()
        && names.len() == accounts.len()
        && names.len() <= DESCRIBE_LOOKUPS_LIMIT
        && names.iter().all(|name| grammar::account_name(name))
        && names
            .iter()
            .enumerate()
            .all(|(at, name)| !names[..at].contains(name))
}

/// A rule's version, as `rule enable <rule> <version>` names it: a whole number from 1 to `VERSION_LIMIT`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "u64", into = "u64")]
pub struct RuleVersion(u64);

impl TryFrom<u64> for RuleVersion {
    type Error = AppError;

    fn try_from(version: u64) -> Result<Self, Self::Error> {
        if (1..=VERSION_LIMIT).contains(&version) {
            Ok(RuleVersion(version))
        } else {
            Err(AppError::refused(
                "a rule's version is a whole number from 1",
            ))
        }
    }
}

impl From<RuleVersion> for u64 {
    fn from(version: RuleVersion) -> u64 {
        version.0
    }
}

/// An integration Settings → Integrations shows (design §3.4, §3.5): Linear, and the agent sessions claude-stream runs.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Integration {
    #[serde(rename = "linear")]
    Linear,
    #[serde(rename = "agent-sessions")]
    AgentSessions,
}

impl Integration {
    pub const ALL: [Integration; 2] = [Integration::Linear, Integration::AgentSessions];

    /// The integration as the events CLI names it.
    pub fn word(self) -> &'static str {
        match self {
            Integration::Linear => "linear",
            Integration::AgentSessions => "agent-sessions",
        }
    }
}

/// What Analyse's model runs on (design §3.3, `rule analyse --provider`): the person's own signed-in Claude or Codex on
/// this Mac (owner decision 2026-11-18), or OpenRouter or Anthropic with their own key. Closed; with none named, the
/// event service takes the workspace's choice, or one that has a key. Named or not, it runs only where it is enabled.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AnalyseProvider {
    Claude,
    Codex,
    Openrouter,
    Anthropic,
}

impl AnalyseProvider {
    pub const ALL: [AnalyseProvider; 4] = [
        AnalyseProvider::Claude,
        AnalyseProvider::Codex,
        AnalyseProvider::Openrouter,
        AnalyseProvider::Anthropic,
    ];

    /// The provider as `rule analyse --provider` takes it.
    pub fn word(self) -> &'static str {
        match self {
            AnalyseProvider::Claude => "claude",
            AnalyseProvider::Codex => "codex",
            AnalyseProvider::Openrouter => "openrouter",
            AnalyseProvider::Anthropic => "anthropic",
        }
    }
}

/// Who drafts a workflow for Describe it (0.36.0, spec §11.4, `workflow describe --provider`): the person's own Claude
/// on this Mac, or OpenRouter or Anthropic with the key already kept for Analyse. Closed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum DescribeProvider {
    #[serde(rename = "claude-cli")]
    ClaudeCli,
    #[serde(rename = "openrouter")]
    Openrouter,
    #[serde(rename = "anthropic")]
    Anthropic,
}

impl DescribeProvider {
    pub const ALL: [DescribeProvider; 3] = [
        DescribeProvider::ClaudeCli,
        DescribeProvider::Openrouter,
        DescribeProvider::Anthropic,
    ];

    /// The provider as `workflow describe --provider` takes it.
    pub fn word(self) -> &'static str {
        match self {
            DescribeProvider::ClaudeCli => "claude-cli",
            DescribeProvider::Openrouter => "openrouter",
            DescribeProvider::Anthropic => "anthropic",
        }
    }
}

/// A folder on this Mac written whole, as a scan's root or the relay's home is: absolute, not `/` itself, with no `.`
/// or `..` step, no repeated or trailing `/`, no control or format character, and at most 1,024 bytes. The event
/// service checks it again.
pub fn whole_folder(value: &str) -> bool {
    value.len() <= 1024
        && value.starts_with('/')
        && value != "/"
        && !value.ends_with('/')
        && !value.contains("//")
        && !value
            .chars()
            .any(|character| character.is_control() || is_format(character))
        && value[1..]
            .split('/')
            .all(|step| step != "." && step != "..")
}

/// Where the event service finds the person's claude-stream relay, as `integration set agent-sessions --relay-home`
/// takes it (design §3.5): `default` — claude-stream's own home, then the Pilot app's — or the relay's home folder,
/// written whole: absolute, with no `.` or `..` step, no repeated or trailing `/`, no control or format character, and
/// at most 1,024 bytes, as the event service checks it again. The folder is a setting; the token in it is never read
/// here.
pub fn relay_home_setting(value: &str) -> bool {
    value == "default" || whole_folder(value)
}

/// Unicode's format characters (Cf): bidi controls, zero-width text, the BOM.
fn is_format(character: char) -> bool {
    matches!(
        character,
        '\u{00AD}'
            | '\u{0600}'..='\u{0605}'
            | '\u{061C}'
            | '\u{06DD}'
            | '\u{070F}'
            | '\u{180E}'
            | '\u{200B}'..='\u{200F}'
            | '\u{202A}'..='\u{202E}'
            | '\u{2060}'..='\u{2064}'
            | '\u{2066}'..='\u{206F}'
            | '\u{FEFF}'
            | '\u{FFF9}'..='\u{FFFB}'
            | '\u{E0001}'
            | '\u{E0020}'..='\u{E007F}'
    )
}

/// A Linear team, as `integration show linear --team` takes one (design §3.4, `linear-target.ts`): its key — 1 to 32
/// letters, digits and `_` — or its id, a lowercase UUID.
pub fn linear_team(value: &str) -> bool {
    let key = !value.is_empty()
        && value.len() <= 32
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_');
    let id = value.len() == 36
        && value.bytes().enumerate().all(|(index, byte)| {
            if [8, 13, 18, 23].contains(&index) {
                byte == b'-'
            } else {
                byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)
            }
        });
    key || id
}

/// A judge's id, as `judge show <judge>` takes one (0.33.0, `judge-show.ts`): a letter or digit, then up to 127
/// letters, digits and `._:-`. It never starts with `-`, so it is never read as an option.
pub fn judge_id(value: &str) -> bool {
    let mut bytes = value.bytes();
    value.len() <= 128
        && bytes
            .next()
            .is_some_and(|first| first.is_ascii_alphanumeric())
        && bytes.all(|byte| byte.is_ascii_alphanumeric() || b"._:-".contains(&byte))
}

/// Whether `value` is a digest as the event service makes them: 64 lowercase hex digits.
pub fn digest(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

/// What `rule enable` came back with that the app may approve: the approval's id and the digest it binds, each as the
/// grammar takes it, or nothing.
pub fn prepared_activation(data: &Value) -> Option<(String, String)> {
    let approval = data.get("approvalId")?.as_str()?;
    let digest_of = data.get("binding")?.get("digest")?.as_str()?;
    (grammar::approval_id(approval) && digest(digest_of))
        .then(|| (approval.to_string(), digest_of.to_string()))
}

/// The one line macOS names an activation the app prepared by, when the person approves it in the app (`approval_set`):
/// the event service's answer carries no line about it, so it is built here from the call that prepared it alone — its
/// rule's or subscriber's id, which has passed its grammar, and its version — never from anything the window or a
/// sender wrote. Whole, never cut: a set whose words do not fit one prompt is the terminal's. None for every other call.
pub fn activation_line(call: &crate::allowlist::Call) -> Option<String> {
    use crate::allowlist::Call;
    Some(match call {
        Call::EventsRuleEnable { rule_id, version } => format!(
            "Switch on the workflow {}, version {}",
            rule_id.as_str(),
            u64::from(*version)
        ),
        Call::EventsEnableAll {} => "Switch on watching your accounts".to_string(),
        Call::EventsSubscriberEnable {
            subscriber_id,
            version,
        } => format!(
            "Let the subscriber {} receive events, version {}",
            subscriber_id.as_str(),
            u64::from(*version)
        ),
        _ => return None,
    })
}

/// The approval view as the window may read it: every challenge the view issued taken out — the view's own and each
/// pending selector's — so that nothing but the CLI, at the person's press, ever answers one.
pub fn without_challenges(mut data: Value) -> Value {
    if let Some(challenge) = data.get_mut("challenge").and_then(Value::as_object_mut) {
        challenge.remove("challenge");
    }
    for list in ["pendingTargetSelectors", "pendingRuleJudgeTestSelectors"] {
        if let Some(selectors) = data.get_mut(list).and_then(Value::as_array_mut) {
            for selector in selectors.iter_mut().filter_map(Value::as_object_mut) {
                selector.remove("challenge");
            }
        }
    }
    data
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    pub(crate) fn rule(version: u64) -> Value {
        json!({
            "ruleId": "invoices",
            "version": version,
            "condition": { "path": "/subject", "op": "contains", "value": "invoice", "caseSensitive": false },
            "targets": [{ "targetId": "invoices-log", "version": 1, "kind": "dry-run", "retentionMs": 86400000 }]
        })
    }

    #[test]
    fn a_rule_document_is_one_object_with_an_id_and_a_whole_version() {
        let document = RuleDocument::try_from(rule(3)).expect("a rule");
        assert_eq!(document.rule_id(), "invoices");
        assert_eq!(
            serde_json::from_slice::<Value>(&document.bytes()).expect("json"),
            rule(3)
        );
        for bad in [
            json!([rule(1)]),
            json!("invoices"),
            json!(null),
            json!({ "version": 1 }),
            json!({ "ruleId": "", "version": 1 }),
            json!({ "ruleId": "-invoices", "version": 1 }),
            json!({ "ruleId": "in voices", "version": 1 }),
            json!({ "ruleId": "invoices\u{202e}", "version": 1 }),
            json!({ "ruleId": "invoices", "version": 0 }),
            json!({ "ruleId": "invoices", "version": 1.5 }),
            json!({ "ruleId": "invoices", "version": -1 }),
            json!({ "ruleId": "invoices", "version": "1" }),
            json!({ "ruleId": "invoices", "version": 1_000_001 }),
            json!({ "ruleId": "invoices" }),
            json!({ "ruleId": "invoices", "version": 1, "padding": "x".repeat(RULE_DOCUMENT_LIMIT) }),
        ] {
            assert!(RuleDocument::try_from(bad.clone()).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_target_document_is_one_the_editor_makes() {
        for kind in TARGET_KINDS {
            let value = json!({ "targetId": "invoices-log", "version": 2, "kind": kind });
            assert!(TargetDocument::try_from(value).is_ok(), "{kind}");
        }
        for bad in [
            json!({ "targetId": "hook", "version": 1, "kind": "webhook", "url": { "kind": "plain", "url": "https://hooks.example" } }),
            json!({ "targetId": "stream", "version": 1, "kind": "sse" }),
            json!({ "targetId": "log", "version": 1 }),
            json!({ "targetId": "log", "version": 1, "kind": "Dry-run" }),
            json!({ "targetId": "log", "kind": "dry-run" }),
            json!({ "targetId": "--json", "version": 1, "kind": "dry-run" }),
            json!({ "version": 1, "kind": "dry-run" }),
            json!({ "targetId": "log", "version": 1, "kind": "dry-run", "padding": "x".repeat(TARGET_DOCUMENT_LIMIT) }),
            json!(["dry-run"]),
        ] {
            assert!(TargetDocument::try_from(bad.clone()).is_err(), "{bad}");
        }
    }

    /// A webhook target from the app (0.37.0, screens rework §9): a plain URL, and nothing secret. A secret URL, a signing
    /// secret, a token or a key in the document is refused: each is the person's at the terminal (D2).
    #[test]
    fn a_webhook_target_has_a_plain_url_and_nothing_secret() {
        let plain = json!({
            "targetId": "acme-hook",
            "version": 1,
            "kind": "webhook",
            "url": { "kind": "plain", "value": "https://hooks.acme.example/agent-comms" },
            "approvedAddressSet": ["203.0.113.10"],
            "signing": "standard-webhooks",
            "ordering": "strict",
            "retryLimit": 20,
            "representation": "enveloped"
        });
        assert!(TargetDocument::try_from(plain.clone()).is_ok());
        let mut lookalike = plain.clone();
        lookalike["url"]["value"] = json!("https://hooks.slack.com.acme.example/agent-comms");
        assert!(
            TargetDocument::try_from(lookalike).is_ok(),
            "a look-alike host is not Slack's"
        );
        let with = |field: &str, value: Value| {
            let mut changed = plain.clone();
            changed[field] = value;
            changed
        };
        for bad in [
            with(
                "url",
                json!({ "kind": "secret", "scheme": "https", "host": "hooks.acme.example", "port": 443, "sha256": "a".repeat(64) }),
            ),
            with(
                "url",
                json!({ "kind": "plain", "value": "https://hooks.acme.example", "secret": "fake" }),
            ),
            with(
                "url",
                json!({ "kind": "plain", "url": "https://hooks.acme.example" }),
            ),
            with("url", json!({ "kind": "plain", "value": 7 })),
            with("url", json!("https://hooks.acme.example")),
            // A host whose address is the secret (L3): a secret URL, made with `target url set`.
            with(
                "url",
                json!({ "kind": "plain", "value": "https://hooks.slack.com/services/T0EXAMPLE/B0EXAMPLE/fake" }),
            ),
            with(
                "url",
                json!({ "kind": "plain", "value": "https://Discord.com:443/api/webhooks/1/fake" }),
            ),
            with(
                "url",
                json!({ "kind": "plain", "value": "https://acme.webhook.office.com/webhookb2/fake" }),
            ),
            with(
                "url",
                json!({ "kind": "plain", "value": "https://api.telegram.org./bot1:fake/sendMessage" }),
            ),
            with("signingSecret", json!("whsec_fake")),
            with("secret", json!("fake")),
            with("token", json!("fake")),
            with("apiKey", json!("fake")),
            with("password", json!("fake")),
            json!({ "targetId": "acme-hook", "version": 1, "kind": "webhook" }),
        ] {
            assert!(TargetDocument::try_from(bad.clone()).is_err(), "{bad}");
        }
    }

    /// The hosts whose address is the secret are the event service's own list, so the app refuses what it refuses.
    #[test]
    fn the_secret_path_hosts_are_the_event_services() {
        let service =
            include_str!("../../../../packages/events-daemon/src/domain/webhook-target.ts");
        let listed = service
            .split("const SECRET_PATH_HOSTS: readonly string[] = [")
            .nth(1)
            .and_then(|rest| rest.split("];").next())
            .expect("SECRET_PATH_HOSTS");
        let quoted: Vec<&str> = listed.split('\'').skip(1).step_by(2).collect();
        assert_eq!(quoted, SECRET_PATH_HOSTS);
        assert!(service.contains("['.webhook.office.com']"));
    }

    /// A Linear change is a target the editor makes (0.36.0): it takes a team and what it changes, and nothing secret.
    #[test]
    fn a_linear_change_is_a_target_the_editor_makes() {
        let value = json!({
            "targetId": "close-issue",
            "version": 1,
            "kind": "linear-change",
            "team": { "id": "0b1c2d3e-0000-4000-8000-00000000c0e1", "key": "CUE" },
            "state": { "id": "0b1c2d3e-0000-4000-8000-00000000c0e2", "name": "Done", "type": "completed" }
        });
        assert!(TargetDocument::try_from(value).is_ok());
        assert_eq!(TARGET_KINDS.len(), 5);
        assert!(TargetDocument::try_from(
            json!({ "targetId": "close-issue", "version": 1, "kind": "linear-close" })
        )
        .is_err());
    }

    /// A subscriber (0.36.0): one object with its id, a whole version and a kind of the two, at most 16 KiB.
    #[test]
    fn a_subscriber_document_is_live_on_this_mac_or_a_webhook() {
        let live = json!({
            "subscriberId": "events-dashboard",
            "version": 1,
            "kind": "sse",
            "authority": { "host": "127.0.0.1", "port": 4801 },
            "origins": [],
            "retentionMs": 86400000,
            "events": { "namespaces": ["acme"], "patterns": ["acme.*.*.failed"], "content": "none" }
        });
        let document = SubscriberDocument::try_from(live.clone()).expect("a live subscriber");
        assert_eq!(
            serde_json::from_slice::<Value>(&document.bytes()).expect("json"),
            live
        );
        let webhook = json!({
            "subscriberId": "crm-hook",
            "version": 2,
            "kind": "webhook",
            "url": { "kind": "plain", "url": "https://hooks.example/agentcomms" },
            "approvedAddressSet": ["192.0.2.10"],
            "signing": "standard-webhooks",
            "retryLimit": 5,
            "events": { "namespaces": ["acme"], "patterns": ["acme.client-asks.issue.created"], "content": "none" }
        });
        assert!(SubscriberDocument::try_from(webhook).is_ok());
        for bad in [
            json!(null),
            json!(["sse"]),
            json!("events-dashboard"),
            json!({ "version": 1, "kind": "sse" }),
            json!({ "subscriberId": "--json", "version": 1, "kind": "sse" }),
            json!({ "subscriberId": "sub 1", "version": 1, "kind": "sse" }),
            json!({ "subscriberId": "events-dashboard", "kind": "sse" }),
            json!({ "subscriberId": "events-dashboard", "version": 0, "kind": "sse" }),
            json!({ "subscriberId": "events-dashboard", "version": 1 }),
            json!({ "subscriberId": "events-dashboard", "version": 1, "kind": "websocket" }),
            json!({ "subscriberId": "events-dashboard", "version": 1, "kind": "SSE" }),
            json!({ "subscriberId": "events-dashboard", "version": 1, "kind": "sse", "padding": "x".repeat(SUBSCRIBER_DOCUMENT_LIMIT) }),
        ] {
            assert!(SubscriberDocument::try_from(bad.clone()).is_err(), "{bad}");
        }
    }

    /// A project (0.36.0): one object, its id the grammar's when it names one, at most 8 KiB.
    #[test]
    fn a_project_document_is_one_object_of_at_most_8_kib() {
        let project = json!({
            "projectId": "acme-site",
            "name": "acme-site",
            "repo": "github.com/example/acme-site",
            "profile": "The Acme site: the marketing pages and the booking form.",
            "hints": { "senderDomains": ["acme.example"], "slackConversations": [], "people": [] },
            "folders": [{ "folder": "/example/home/work/acme-site", "kind": "checkout", "defaultBranch": "main", "worktreeRoot": null }]
        });
        let document = ProjectDocument::try_from(project.clone()).expect("a project");
        assert_eq!(
            serde_json::from_slice::<Value>(&document.bytes()).expect("json"),
            project
        );
        assert!(ProjectDocument::try_from(json!({ "name": "acme-site" })).is_ok());
        for bad in [
            json!(null),
            json!(["acme-site"]),
            json!("acme-site"),
            json!({ "projectId": "Acme" }),
            json!({ "projectId": "--json" }),
            json!({ "projectId": "acme/site" }),
            json!({ "projectId": 7 }),
            json!({ "projectId": null }),
            json!({ "name": "acme-site", "profile": "x".repeat(PROJECT_DOCUMENT_LIMIT) }),
        ] {
            assert!(ProjectDocument::try_from(bad.clone()).is_err(), "{bad}");
        }
    }

    /// A folder project (workspaces design WS38): its `repo` is null and its folders' kind `folder`. Rust checks no repo,
    /// and the event service checks the rest; this pins that a null passes, so the app can make one.
    #[test]
    fn project_document_takes_a_null_repo() {
        assert!(ProjectDocument::try_from(json!({ "projectId": "site", "repo": null })).is_ok());
        let folder = json!({
            "projectId": "scratch",
            "name": "scratch",
            "repo": null,
            "profile": "",
            "hints": { "senderDomains": [], "slackConversations": [], "people": [] },
            "folders": [{ "folder": "/example/home/work/acme scratch [1]", "kind": "folder", "defaultBranch": null, "worktreeRoot": null }]
        });
        let document = ProjectDocument::try_from(folder.clone()).expect("a folder project");
        assert_eq!(
            serde_json::from_slice::<Value>(&document.bytes()).expect("json"),
            folder
        );
    }

    /// Describe it (0.36.0, spec §11.4): the words, an example, up to five answers and the draft; nothing else, and
    /// within bounds.
    #[test]
    fn describe_it_is_asked_words_answers_and_a_draft_and_nothing_else() {
        for good in [
            json!({ "words": "When a client asks, find their project and open an issue." }),
            json!({ "words": "x".repeat(DESCRIBE_WORDS_LIMIT) }),
            json!({ "words": "é".repeat(DESCRIBE_WORDS_LIMIT) }),
            json!({
                "words": "When a client asks, open an issue.",
                "answers": [{ "question": "Which team?", "answer": "CUE" }, "the CUE team"],
                "draft": "workflow client-asks"
            }),
            json!({ "words": "Open an issue.", "draft": { "ruleId": "client-asks", "version": 1 } }),
            json!({ "words": "Open an issue.", "answers": [] }),
            json!({ "words": "Open an issue.", "example": "Can we add a download button?" }),
            json!({ "words": "Open an issue.", "example": "é".repeat(DESCRIBE_WORDS_LIMIT) }),
        ] {
            let request = DescribeRequest::try_from(good.clone()).expect("a request");
            assert_eq!(
                serde_json::from_slice::<Value>(&request.bytes()).expect("json"),
                good
            );
        }
        let five: Vec<Value> = (0..5).map(|n| json!(format!("answer {n}"))).collect();
        let six: Vec<Value> = (0..6).map(|n| json!(format!("answer {n}"))).collect();
        assert!(
            DescribeRequest::try_from(json!({ "words": "Open an issue.", "answers": five }))
                .is_ok()
        );
        for bad in [
            json!(null),
            json!("Open an issue."),
            json!({}),
            json!({ "words": "" }),
            json!({ "words": "   " }),
            json!({ "words": 7 }),
            json!({ "words": "x".repeat(DESCRIBE_WORDS_LIMIT + 1) }),
            json!({ "words": "Open an issue.", "answers": six }),
            json!({ "words": "Open an issue.", "answers": "CUE" }),
            json!({ "words": "Open an issue.", "answers": [7] }),
            json!({ "words": "Open an issue.", "draft": 7 }),
            json!({ "words": "Open an issue.", "draft": ["workflow"] }),
            json!({ "words": "Open an issue.", "draft": "x".repeat(DESCRIBE_DRAFT_LIMIT) }),
            json!({ "words": "Open an issue.", "provider": "anthropic" }),
            json!({ "words": "Open an issue.", "key": "fake-key" }),
            json!({ "words": "Open an issue.", "profile": "fake-profile" }),
            json!({ "words": "Open an issue.", "example": 7 }),
            json!({ "words": "Open an issue.", "example": "x".repeat(DESCRIBE_WORDS_LIMIT + 1) }),
        ] {
            assert!(DescribeRequest::try_from(bad.clone()).is_err(), "{bad}");
        }
        let words: Vec<&str> = DescribeProvider::ALL.iter().map(|p| p.word()).collect();
        assert_eq!(words, ["claude-cli", "openrouter", "anthropic"]);
        // A conversation's turn (0.37.0 round 3 §1.2): its version, words, turns, draft and session, and nothing else.
        let turn = json!({
            "v": 2,
            "words": "When a client asks, open an issue.",
            "turns": [
                { "kind": "answers", "answers": [{ "questionId": "q1", "question": "Which team?", "answer": "CUE", "typed": false }] },
                { "kind": "examples", "examples": [{ "type": "slack.message.posted", "from": "Sam", "where": null, "subject": null, "text": "x".repeat(8000), "attachments": [], "account": null }] }
            ],
            "draft": { "ruleId": "client-asks", "version": 1 },
            "session": "6a0c3f1e-2b4d-4c5e-8f60-718293a4b5c6"
        });
        let request = DescribeRequest::try_from(turn.clone()).expect("a conversation's turn");
        assert!(request.is_conversation());
        assert!(
            !DescribeRequest::try_from(json!({ "words": "Open an issue." }))
                .expect("a request")
                .is_conversation()
        );
        let with = |key: &str, value: Value| {
            let mut changed = turn.clone();
            changed[key] = value;
            changed
        };
        assert!(DescribeRequest::try_from(with("session", json!(null))).is_ok());
        assert!(DescribeRequest::try_from(with("draft", json!(null))).is_ok());
        assert!(DescribeRequest::try_from(with("turns", json!([]))).is_ok());
        // What it may look things up in (0.37.0 round 4 §3.5): account names, each once, or none.
        assert!(DescribeRequest::try_from(with("lookups", json!(null))).is_ok());
        assert!(DescribeRequest::try_from(with(
            "lookups",
            json!({ "accounts": ["acme/slack", "acme/gmail"] })
        ))
        .is_ok());
        let sixty_five: Vec<String> = (0..65).map(|n| format!("org{n}/slack")).collect();
        let forty_one: Vec<Value> = (0..41)
            .map(|_| json!({ "kind": "message", "text": "x", "about": null }))
            .collect();
        for bad in [
            with("v", json!(3)),
            with("words", json!("")),
            with("session", json!("not-a-session")),
            with("session", json!("6A0C3F1E-2B4D-4C5E-8F60-718293A4B5C6")),
            with("turns", json!(forty_one)),
            with("turns", json!([{ "text": "no kind" }])),
            with("turns", json!("x")),
            with("draft", json!(7)),
            with("draft", json!("x".repeat(DESCRIBE_DRAFT_LIMIT))),
            with("example", json!("a v1 field")),
            with("lookups", json!({ "accounts": [] })),
            with(
                "lookups",
                json!({ "accounts": ["acme/slack", "acme/slack"] }),
            ),
            with("lookups", json!({ "accounts": ["../etc"] })),
            with("lookups", json!({ "accounts": ["acme/slack", 7] })),
            with(
                "lookups",
                json!({ "accounts": ["acme/slack"], "tools": ["slack_post_send"] }),
            ),
            with("lookups", json!({ "accounts": sixty_five })),
            with("lookups", json!(["acme/slack"])),
            with(
                "turns",
                json!((0..10)
                    .map(|_| json!({ "kind": "message", "text": "x".repeat(30_000) }))
                    .collect::<Vec<_>>()),
            ),
        ] {
            assert!(DescribeRequest::try_from(bad.clone()).is_err(), "{bad}");
        }
        for bad in ["claude", "typesafe", "OpenRouter", ""] {
            assert!(
                serde_json::from_value::<DescribeProvider>(json!(bad)).is_err(),
                "{bad}"
            );
        }
    }

    /// A scan's root (0.36.0) is a folder written whole, as the relay's home is.
    #[test]
    fn a_whole_folder_is_absolute_and_normal() {
        for good in ["/example/home/work", "/example/home/code/acme site"] {
            assert!(whole_folder(good), "{good}");
        }
        for bad in [
            "",
            "/",
            "default",
            "~/work",
            "work",
            "--json",
            "/example/home/",
            "/example//home",
            "/example/home/../etc",
            "/example/./home",
            "/example/home\n",
            "/example/home\u{202e}",
        ] {
            assert!(!whole_folder(bad), "{bad:?}");
        }
    }

    #[test]
    fn a_digest_is_64_lowercase_hex_digits() {
        assert!(digest(&"0f".repeat(32)));
        for bad in [
            "",
            "0f",
            &"0F".repeat(32),
            &"0g".repeat(32),
            &"0f".repeat(33),
            &format!("-{}", "0".repeat(63)),
        ] {
            assert!(!digest(bad), "{bad}");
        }
    }

    #[test]
    fn a_prepared_activation_is_read_only_when_its_id_and_digest_are_well_formed() {
        let id = crate::allowlist::ID;
        let good = json!({ "approvalId": id, "binding": { "digest": "ab".repeat(32) }, "status": "pending" });
        assert_eq!(
            prepared_activation(&good),
            Some((id.to_string(), "ab".repeat(32)))
        );
        for bad in [
            json!({ "approvalId": "ap_short", "binding": { "digest": "ab".repeat(32) } }),
            json!({ "approvalId": id, "binding": { "digest": "AB".repeat(32) } }),
            json!({ "approvalId": id }),
            json!({ "binding": { "digest": "ab".repeat(32) } }),
            json!([]),
        ] {
            assert_eq!(prepared_activation(&bad), None, "{bad}");
        }
    }

    #[test]
    fn a_linear_team_is_its_key_or_its_id() {
        for good in ["CUE", "ops_2", "0b1c2d3e-0000-4000-8000-00000000c0e1"] {
            assert!(linear_team(good), "{good}");
        }
        for bad in [
            "",
            "--json",
            "CUE OPS",
            "CUE-1",
            &"A".repeat(33),
            "0B1C2D3E-0000-4000-8000-00000000C0E1",
            "0b1c2d3e00000-4000-8000-00000000c0e1",
        ] {
            assert!(!linear_team(bad), "{bad:?}");
        }
    }

    #[test]
    fn a_relay_home_is_default_or_a_whole_normal_folder() {
        for good in [
            "default",
            "/example/home/.local/state/agent-relay",
            "/example/home/Library/Application Support/com.cueplusplus.claude-stream.pilot/relay-home",
        ] {
            assert!(relay_home_setting(good), "{good}");
        }
        let long = format!("/{}", "a".repeat(1024));
        for bad in [
            "",
            "/",
            "Default",
            "~/.local/state/agent-relay",
            "relative/home",
            "--json",
            "/example/home/",
            "/example//home",
            "/example/home/../etc",
            "/example/./home",
            "/example/home\n",
            "/example/home\u{202e}",
            long.as_str(),
        ] {
            assert!(!relay_home_setting(bad), "{bad:?}");
        }
    }

    #[test]
    fn the_approval_view_reaches_the_window_without_a_challenge() {
        let view = json!({
            "kind": "READY",
            "approvalId": crate::allowlist::ID,
            "digest": "ab".repeat(32),
            // An author may name a mapping field `challenge`: the preview is left as it is.
            "preview": { "kind": "rule", "rule": { "mapping": { "challenge": { "$path": "/subject" } } } },
            "pendingTargetSelectors": [{ "targetId": "t", "challenge": "fake-challenge-1" }],
            "pendingRuleJudgeTestSelectors": [{ "judgeId": "j", "challenge": "fake-challenge-2" }],
            "challenge": { "approvalId": crate::allowlist::ID, "challenge": "fake-challenge-0", "expiresAt": 1 }
        });
        let shown = without_challenges(view);
        let text = shown.to_string();
        assert!(!text.contains("fake-challenge"), "{text}");
        assert_eq!(shown["challenge"]["expiresAt"], 1);
        assert_eq!(
            shown["preview"]["rule"]["mapping"]["challenge"]["$path"],
            "/subject"
        );
        assert_eq!(shown["pendingTargetSelectors"][0]["targetId"], "t");
    }
}
