//! The allow-list (DA4, plan "Global Constraints"): every call the app may make, each argument checked against core's
//! grammars before a word is built. A value that does not match never constructs, so the invoke that carried it fails
//! before anything runs. No call carries `--approval`, and none is `approve` (DA1, DA10). Three approvals are the
//! person's in the app (0.32.0, DA10's notes of 2026-10-26; 0.33.0): a judge's setup; adding a server to an app, whose
//! `mcpInstallApproved` answers only an approval the app prepared itself for that same install (`connections`); and a
//! rule's activation, whose `eventsRuleApprove` (`rule approve`) answers only the one the rule editor prepared with
//! `eventsRuleEnable`, for its digest (`rule_editor`); and since 0.34.0 switching the event service on, whose
//! `eventsCollectionApprove` (`collection approve`) answers only the one Events → Service prepared with
//! `eventsEnableAll`, for its digest. Since 0.34.0 the label's changes are too (`label`): a `labelWord`, `labelName`,
//! `labelRuleAdd` or `labelRuleRemove` — and since 0.37.0 a `labelIcon` or `labelRepeatName` — with `appApproval`
//! answers only the approval the app prepared for the same call without it. Since 0.36.0 a subscription is too: `eventsSubscriberApprove` (`subscriber approve`) answers only the one
//! `eventsSubscriberEnable` prepared, for its digest. Workflows' calls (0.36.0, plan 2026-10-27-workflows-0360 I7) take
//! a checked run, project, step or subscriber id, a closed word, or a document on stdin, and nothing else.
//! without it. Since 0.35.0 so are Search's three loosenings (`search`): a `searchOn`, `searchAccountsAdd` or
//! `searchModelSet` with `appApproval` answers only the approval the app prepared for the same call without it; and an
//! MCP connection's four (`mcp_connections`): a `connectionAdd`, `connectionChange`, `connectionMigrate` or
//! `connectionMigrateUndo` with `appApproval` answers only the approval the app prepared for the same call without it.

use crate::account_changes::{
    ChangePolicy, ResendDomain, SendPolicy, ACCOUNT_CHANGE_APP_APPROVAL_VERSION,
    RESEND_KEY_STDIN_VERSION,
};
use crate::activity_retention::{RetentionDays, ACTIVITY_RETENTION_APP_VERSION};
use crate::backups::{BackupId, BackupReason};
use crate::bench::{
    CaseId, CaseInput, CasesRunRequest, ExamplesRequest, GmailSearchLimit, SlackSearchLimit,
    BENCH_VERSION,
};
use crate::channel_install::{InstallChannel, CHANNEL_INSTALL_VERSION};
use crate::connections::{
    McpClient, McpServer, McpServers, MCP_APP_APPROVAL_VERSION, MCP_SEVERAL_VERSION,
    MCP_UNINSTALL_VERSION, UPDATE_APP_APPROVAL_VERSION,
};
use crate::grammar;
use crate::ipc::AppError;
use crate::label::{
    self, AccountIcon, LabelIcon, LabelIdentity, LabelKinds, LabelName, LabelPart, LabelSwitch,
    LabelWord, LABEL_APP_APPROVAL_VERSION, LABEL_LOOK_VERSION,
};
use crate::launchers::Product;
use crate::mcp_connections::{
    ConnectionApp, ConnectionFolder, ConnectionId, ConnectionName, ConnectionParts,
    CONNECTIONS_VERSION,
};
use crate::rule_editor::{
    AnalyseProvider, DescribeProvider, DescribeRequest, Integration, ProjectDocument, RuleDocument,
    RuleVersion, SubscriberDocument, TargetDocument,
};
use crate::search::{
    ApartWhy, FillLimit, IndexBudget, KeptAccounts, ModelAddress, PersonId, PersonLabel,
    PersonLimit, QueryLimit, SearchAccounts, SearchAddRequest, SearchChannel, SearchDirection,
    SearchHandle, SearchModel, SearchText, SEARCH_FILL_VERSION, SEARCH_PROFILES_VERSION,
    SEARCH_SEVERAL_ACCOUNTS_VERSION, SEARCH_VERSION,
};
use crate::sign_in::{
    FlowId, LoopbackPort, OwnApp, SignInChannel, SlackClientId, SlackMode,
    SIGN_IN_APP_APPROVAL_VERSION,
};
use crate::taking::{self, TakingSetting, TAKING_VERSION};
use crate::tenants::{
    AccountIdentity, AccountLabel, AiAccount, AiWhere, FolderPath, JobChoice, LinearConnectionId,
    LinearConnectionName, LinearFlowId, LinearTeamIds, LinearUserId, NamedAccountId,
    NamedAccountKind, ProfilePath, TenantJob, TenantLabel, TenantWord, TENANTS_VERSION,
};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::LazyLock;
use std::time::Duration;

macro_rules! checked_word {
    ($(#[$meta:meta])* $name:ident, $check:path, $what:literal) => {
        $(#[$meta])*
        #[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
        #[serde(try_from = "String", into = "String")]
        pub struct $name(String);

        impl $name {
            pub fn as_str(&self) -> &str {
                &self.0
            }
        }

        impl TryFrom<String> for $name {
            type Error = AppError;

            fn try_from(value: String) -> Result<Self, Self::Error> {
                if $check(&value) {
                    Ok($name(value))
                } else {
                    Err(AppError::refused(concat!("that is not ", $what)))
                }
            }
        }

        impl From<$name> for String {
            fn from(value: $name) -> String {
                value.0
            }
        }
    };
}

checked_word!(
    /// `ap_` and 26 of Crockford's letters.
    ApprovalId,
    grammar::approval_id,
    "an approval id"
);
checked_word!(
    /// An account's name, `organisation/platform[-qualifier]`, or a version-1 alias.
    AccountName,
    grammar::account_name,
    "an account name"
);
checked_word!(
    /// A Slack conversation or person, or an address or `@domain`.
    ConversationId,
    grammar::conversation,
    "a conversation"
);
checked_word!(
    /// `none`, or a comma list of acts without repeats.
    Acts,
    grammar::acts,
    "a list of acts"
);
checked_word!(
    /// An activity session's key: sixteen lowercase hex digits, as core makes it (0.29.0).
    SessionKey,
    grammar::session_key,
    "a session key"
);
checked_word!(
    /// A queue item's id: `qi_` and 26 of Crockford's letters, as the event service makes it (0.30.0).
    QueueItemId,
    grammar::queue_item_id,
    "a queue item id"
);
checked_word!(
    /// A rule's id, as the Queue screen filters by one (0.30.0): a word of letters, digits and `._:@-`.
    RuleId,
    grammar::rule_id,
    "a rule id"
);
checked_word!(
    /// A delivery's id (0.32.0, owner feedback §3.5): a word of letters, digits, `_` and `-`, as the event service's
    /// lowercase UUIDs are.
    DeliveryId,
    grammar::delivery_id,
    "a delivery id"
);
checked_word!(
    /// A lane's name (0.31.0, design 2026-10-25-routing §3.1): 1 to 40 lowercase letters, digits and `-`.
    LaneName,
    grammar::lane_name,
    "a lane name"
);
checked_word!(
    /// The agent window a lane is bound to (0.31.0, B1): a Claude Code session id (a lowercase UUID), or an activity
    /// session's key (sixteen lowercase hex digits).
    WindowId,
    grammar::window_id,
    "a window id"
);
checked_word!(
    /// An observed event's id (0.32.0, spec §3.6): 32 lowercase hex digits, as the event service derives it
    /// (`packages/events/src/identity/event-id.ts`).
    EventId,
    event_id,
    "an event id"
);
checked_word!(
    /// A message as core's `activity items` names one (0.32.0, spec §3.6): a Gmail message's id, or a Slack message's
    /// `<channel>/<ts>`. Neither has a comma, so a list of them is one `--ids` word.
    ItemId,
    item_id,
    "a message's id"
);

checked_word!(
    /// Where the last page of `messages list` ended, as the event service gave it in `next` (0.32.0):
    /// `<observedAt ms>:<eventId>`, the time in 2020 to 2099.
    MessagesCursor,
    messages_cursor,
    "a messages cursor"
);

/// A messages cursor: the 13 digits of a time in 2020 to 2099, in milliseconds, `:`, and an event id.
static MESSAGES_CURSOR: LazyLock<Regex> =
    LazyLock::new(|| Regex::new("^([1-9][0-9]{12}):[0-9a-f]{32}$").expect("a pattern"));

fn messages_cursor(value: &str) -> bool {
    grammar::plain(value)
        && MESSAGES_CURSOR
            .captures(value)
            .and_then(|parts| parts.get(1)?.as_str().parse::<u64>().ok())
            .is_some_and(|ms| EpochMs::try_from(ms).is_ok())
}

impl MessagesCursor {
    /// The time the cursor's page ended at.
    fn ms(&self) -> u64 {
        self.0
            .split(':')
            .next()
            .and_then(|ms| ms.parse().ok())
            .unwrap_or(0)
    }
}

/// Where a page of `messages list` ends (`--before`): a time, or the cursor the last page gave.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum PageBefore {
    At(EpochMs),
    Cursor(MessagesCursor),
}

impl PageBefore {
    fn ms(&self) -> u64 {
        match self {
            PageBefore::At(ms) => u64::from(*ms),
            PageBefore::Cursor(cursor) => cursor.ms(),
        }
    }

    /// As `--before` takes it: the time, or the cursor as it came.
    fn word(&self) -> String {
        match self {
            PageBefore::At(ms) => u64::from(*ms).to_string(),
            PageBefore::Cursor(cursor) => cursor.as_str().to_string(),
        }
    }
}

/// An event id: 32 lowercase hex digits (D3's truncated SHA-256).
static EVENT_ID_PATTERN: LazyLock<Regex> =
    LazyLock::new(|| Regex::new("^[0-9a-f]{32}$").expect("a pattern"));

/// A Gmail message's id, as the activity log and a queue item's link carry one: 1 to 128 letters, digits, `_` and `-`.
static GMAIL_MESSAGE_ID: LazyLock<Regex> =
    LazyLock::new(|| Regex::new("^[0-9A-Za-z_-]{1,128}$").expect("a pattern"));

/// A Slack message, as an event and `activity items` name one: the conversation's id (`C…`, `G…` or `D…`), `/`, and
/// its ts, seconds and six digits of microseconds.
static SLACK_ITEM: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^[CDG][A-Z0-9]{2,31}/[0-9]{1,12}\.[0-9]{6}$").expect("a pattern")
});

fn event_id(value: &str) -> bool {
    grammar::plain(value) && EVENT_ID_PATTERN.is_match(value)
}

fn item_id(value: &str) -> bool {
    grammar::plain(value) && (GMAIL_MESSAGE_ID.is_match(value) || SLACK_ITEM.is_match(value))
}

checked_word!(
    /// A Gmail message's id (0.37.0, owner feedback 2026-11-11), as Messages names one and Gmail's `read` takes it: 1 to
    /// 128 letters, digits, `_` and `-`, never starting with `-`.
    GmailMessageId,
    gmail_message_id,
    "a Gmail message's id"
);

checked_word!(
    /// A Slack message (0.37.0, owner feedback 2026-11-11), as Messages names one: `<channel>/<ts>`, its conversation's
    /// id (`C…`, `G…` or `D…`) and its ts. Slack's `thread` takes the two as words of their own.
    SlackMessageId,
    slack_message_id,
    "a Slack message"
);

fn gmail_message_id(value: &str) -> bool {
    grammar::plain(value) && GMAIL_MESSAGE_ID.is_match(value)
}

fn slack_message_id(value: &str) -> bool {
    grammar::plain(value) && SLACK_ITEM.is_match(value)
}

impl SlackMessageId {
    /// Its conversation's id and its ts: the two words `thread` takes.
    fn parts(&self) -> (&str, &str) {
        self.0.split_once('/').unwrap_or((self.0.as_str(), ""))
    }
}

/// The most messages one `thread` read the app makes gives: one page of Slack's.
pub const SLACK_THREAD_LIMIT_MAX: u64 = 200;

/// How many messages Slack's `thread` gives the app (`--limit`): from 1, for a message at the top of a conversation, to
/// `SLACK_THREAD_LIMIT_MAX`, for a reply among its thread's.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "u64", into = "u64")]
pub struct SlackThreadLimit(u64);

impl TryFrom<u64> for SlackThreadLimit {
    type Error = AppError;

    fn try_from(limit: u64) -> Result<Self, Self::Error> {
        if (1..=SLACK_THREAD_LIMIT_MAX).contains(&limit) {
            Ok(SlackThreadLimit(limit))
        } else {
            Err(AppError::refused("a thread read gives 1 to 200 messages"))
        }
    }
}

impl From<SlackThreadLimit> for u64 {
    fn from(limit: SlackThreadLimit) -> u64 {
        limit.0
    }
}
checked_word!(
    /// A local model server's URL, for judge setup (0.32.0): plain HTTP to the literal `127.0.0.1` or `[::1]`, with
    /// its port. The event service checks it again.
    LoopbackUrl,
    grammar::loopback_url,
    "a local model server's URL on this machine: http://127.0.0.1:<port> or http://[::1]:<port>"
);
checked_word!(
    /// A local model's name, for judge setup (0.32.0): letters, digits and `._:/-`.
    LocalModel,
    grammar::local_model,
    "a local model's name"
);
checked_word!(
    /// A judge route's id, for judge setup (0.37.0), as `judge routes` lists it. The event service checks the row.
    JudgeRouteId,
    grammar::judge_route,
    "a judge route's id"
);
checked_word!(
    /// A Linear team whose labels `integration show linear --team` lists (0.33.0): its key, or its id.
    LinearTeam,
    crate::rule_editor::linear_team,
    "a Linear team's key or id"
);
checked_word!(
    /// Where the event service finds the person's claude-stream relay (0.33.0, design §3.5): `default`, or the relay's
    /// home folder, whole and normal (`rule_editor::relay_home_setting`).
    RelayHomeSetting,
    crate::rule_editor::relay_home_setting,
    "the relay's home: default, or a whole folder"
);
checked_word!(
    /// A Claude session's id, as Describe it's CLI makes and checks one (0.37.0 round 3 §1.2): a UUID in lower case,
    /// canonical, so `workflow describe --forget` is never handed a path or a flag (round 4, security review L7).
    ClaudeSessionId,
    crate::rule_editor::session_id,
    "a Claude session's id"
);
checked_word!(
    /// A judge's id, as `judge show` names one (0.33.0): a letter or digit, then up to 127 letters, digits and `._:-`.
    JudgeId,
    crate::rule_editor::judge_id,
    "a judge id"
);
checked_word!(
    /// The fingerprint of a rule's activation, as `rule enable` binds it and its preview shows it (0.33.0): 64
    /// lowercase hex digits.
    Digest,
    crate::rule_editor::digest,
    "a digest"
);
checked_word!(
    /// A workflow run's id (0.36.0, plan I7): `wfr_` and 26 lowercase letters of Crockford's base 32.
    RunId,
    grammar::run_id,
    "a run id"
);
checked_word!(
    /// A workflow step's id (0.36.0): a lowercase letter, then up to 31 lowercase letters, digits and `-`. What a held
    /// summary of a started session names besides its run (native sessions design 2026-11-21 §5.3).
    StepId,
    grammar::step_id,
    "a step id"
);
checked_word!(
    /// A Claude Stream relay session's id (screens rework design 2026-11-16 §10): `sess_` and a lowercase UUID.
    RelaySessionId,
    grammar::relay_session_id,
    "a relay session's id"
);
checked_word!(
    /// A project's id (0.36.0): 1 to 64 lowercase letters, digits and `-`.
    ProjectId,
    grammar::project_id,
    "a project id"
);
checked_word!(
    /// A subscriber's id (0.36.0): a rule id's grammar.
    SubscriberId,
    grammar::subscriber_id,
    "a subscriber id"
);
checked_word!(
    /// The catalogue example a workflow is tried on (0.36.0): `type@version:index`.
    CatalogueExample,
    grammar::catalogue_example,
    "a catalogue example: type@version:index"
);

/// A workflow run's state, as `runs list --state` takes it (0.36.0, spec §4.3). Closed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RunState {
    Held,
    Running,
    Waiting,
    Done,
    Failed,
    Cancelled,
    Expired,
}

impl RunState {
    pub const ALL: [RunState; 7] = [
        RunState::Held,
        RunState::Running,
        RunState::Waiting,
        RunState::Done,
        RunState::Failed,
        RunState::Cancelled,
        RunState::Expired,
    ];

    /// The state as the events CLI names it.
    pub fn word(self) -> &'static str {
        match self {
            RunState::Held => "held",
            RunState::Running => "running",
            RunState::Waiting => "waiting",
            RunState::Done => "done",
            RunState::Failed => "failed",
            RunState::Cancelled => "cancelled",
            RunState::Expired => "expired",
        }
    }
}

/// Whether a subscriber's terminal-only secret is made for the first time or made again (0.36.0): `subscriber token
/// create|rotate` and `subscriber secret create|rotate`. Closed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SecretAction {
    Create,
    Rotate,
}

impl SecretAction {
    pub const ALL: [SecretAction; 2] = [SecretAction::Create, SecretAction::Rotate];

    /// The action as the events CLI names it.
    pub fn word(self) -> &'static str {
        match self {
            SecretAction::Create => "create",
            SecretAction::Rotate => "rotate",
        }
    }
}

/// The person's answer to a started session's held summary (native sessions design 2026-11-21 §5.3): `release` sends it
/// on as it is, `drop` sends it on empty. Closed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SummaryAnswer {
    Release,
    Drop,
}

impl SummaryAnswer {
    /// The answer as the events CLI names it.
    pub fn word(self) -> &'static str {
        match self {
            SummaryAnswer::Release => "release",
            SummaryAnswer::Drop => "drop",
        }
    }
}

/// The most steps a flow has (spec §4.1, `FLOW_BOUNDS.steps`), and so the most outcomes a try names.
pub const STEP_OUTCOMES_MAX: usize = 32;

/// The outcome each step answers with when a workflow is tried (0.36.0, `workflow test --outcome <step>=<word>`): a step
/// id to its outcome's word, each of its grammar, at most `STEP_OUTCOMES_MAX` of them, in the order of their ids.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    try_from = "BTreeMap<String, String>",
    into = "BTreeMap<String, String>"
)]
pub struct StepOutcomes(BTreeMap<String, String>);

impl TryFrom<BTreeMap<String, String>> for StepOutcomes {
    type Error = AppError;

    fn try_from(outcomes: BTreeMap<String, String>) -> Result<Self, Self::Error> {
        if outcomes.len() > STEP_OUTCOMES_MAX {
            return Err(AppError::refused("a try names at most 32 steps' outcomes"));
        }
        if !outcomes
            .iter()
            .all(|(step, outcome)| grammar::step_id(step) && grammar::outcome_word(outcome))
        {
            return Err(AppError::refused(
                "a try names each step by its id and its outcome by its word",
            ));
        }
        Ok(StepOutcomes(outcomes))
    }
}

impl From<StepOutcomes> for BTreeMap<String, String> {
    fn from(outcomes: StepOutcomes) -> BTreeMap<String, String> {
        outcomes.0
    }
}

impl StepOutcomes {
    /// `--outcome <step>=<word>` for each, in the order of their ids.
    fn words(&self) -> Vec<String> {
        self.0
            .iter()
            .flat_map(|(step, outcome)| ["--outcome".to_string(), format!("{step}={outcome}")])
            .collect()
    }
}

/// The most folders one scan starts from (0.36.0, plan I7).
pub const SCAN_ROOTS_MAX: usize = 8;

/// The folders `project scan --root <folder>…` starts from (0.36.0): none, for the event service's own roots, or up to
/// `SCAN_ROOTS_MAX`, each a folder written whole (`rule_editor::whole_folder`) and named once.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "Vec<String>", into = "Vec<String>")]
pub struct ScanRoots(Vec<String>);

impl TryFrom<Vec<String>> for ScanRoots {
    type Error = AppError;

    fn try_from(roots: Vec<String>) -> Result<Self, Self::Error> {
        if roots.len() > SCAN_ROOTS_MAX {
            return Err(AppError::refused("a scan starts from at most 8 folders"));
        }
        if !roots
            .iter()
            .all(|root| grammar::plain(root) && crate::rule_editor::whole_folder(root))
        {
            return Err(AppError::refused(
                "a scan starts from folders written whole: absolute, with no . or .. step",
            ));
        }
        if roots.iter().collect::<BTreeSet<_>>().len() != roots.len() {
            return Err(AppError::refused("a scan names each folder once"));
        }
        Ok(ScanRoots(roots))
    }
}

impl From<ScanRoots> for Vec<String> {
    fn from(roots: ScanRoots) -> Vec<String> {
        roots.0
    }
}

impl ScanRoots {
    /// `--root <folder>` for each, in the order given.
    fn words(&self) -> Vec<String> {
        self.0
            .iter()
            .flat_map(|root| ["--root".to_string(), root.clone()])
            .collect()
    }
}

/// How long `update --pause` holds update notices: the three lengths the CLI offers.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "u64", into = "u64")]
pub enum PauseDays {
    One,
    Seven,
    Fourteen,
}

impl PauseDays {
    pub fn days(self) -> u64 {
        match self {
            PauseDays::One => 1,
            PauseDays::Seven => 7,
            PauseDays::Fourteen => 14,
        }
    }
}

impl TryFrom<u64> for PauseDays {
    type Error = AppError;

    fn try_from(days: u64) -> Result<Self, Self::Error> {
        match days {
            1 => Ok(PauseDays::One),
            7 => Ok(PauseDays::Seven),
            14 => Ok(PauseDays::Fourteen),
            _ => Err(AppError::refused("a pause is 1, 7 or 14 days")),
        }
    }
}

impl From<PauseDays> for u64 {
    fn from(days: PauseDays) -> u64 {
        days.days()
    }
}

/// How often agent-communications updates itself here.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum UpdateLevel {
    #[serde(rename = "auto")]
    Auto,
    #[serde(rename = "every-14-days")]
    Every14Days,
    #[serde(rename = "never")]
    Never,
}

impl UpdateLevel {
    pub fn word(self) -> &'static str {
        match self {
            UpdateLevel::Auto => "auto",
            UpdateLevel::Every14Days => "every-14-days",
            UpdateLevel::Never => "never",
        }
    }
}

/// How an agent's messages look in a Slack workspace (`label style <workspace> app|labelled`, 0.34.0's account page):
/// `app`, as the Agent Comms app with Slack's APP badge, a tightening applied at once; `labelled`, as the person, tagged
/// in the message's words, a loosening the person approves. Closed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SlackStyle {
    App,
    Labelled,
}

impl SlackStyle {
    pub fn word(self) -> &'static str {
        match self {
            SlackStyle::App => "app",
            SlackStyle::Labelled => "labelled",
        }
    }
}

/// A judge kind whose judges name an endpoint, which the Judges section turns on (in the terminal) and off by name
/// (0.27.1): TypeSafe's hosted Jev, and a model server on this machine. Closed: nothing else is a kind here. Laya is not
/// one of them: its calls take no argument (`EventsJudgeModelStatus`, `EventsJudgeKindDisable`, and the terminal's
/// `EventsJudgeKindEnable`), so no word the webview sends ever names it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum EndpointJudgeKind {
    #[serde(rename = "typesafe")]
    Typesafe,
    #[serde(rename = "local-endpoint")]
    LocalEndpoint,
    #[serde(rename = "decision-model")]
    DecisionModel,
}

impl EndpointJudgeKind {
    #[cfg(test)]
    pub const ALL: [EndpointJudgeKind; 3] = [
        EndpointJudgeKind::Typesafe,
        EndpointJudgeKind::LocalEndpoint,
        EndpointJudgeKind::DecisionModel,
    ];

    /// The kind as the events CLI names it.
    pub fn word(self) -> &'static str {
        match self {
            EndpointJudgeKind::Typesafe => "typesafe",
            EndpointJudgeKind::LocalEndpoint => "local-endpoint",
            EndpointJudgeKind::DecisionModel => "decision-model",
        }
    }
}

/// The AI providers whose keys Jev uses (0.32.0, owner decision 2026-10-26): TypeSafe itself, and OpenRouter, which
/// serves TypeSafe's Jev. Closed: Settings → AI providers lists exactly these, and Jev's setup chooses one.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AiProvider {
    Typesafe,
    Openrouter,
    Vercel,
    Openai,
}

impl AiProvider {
    pub const ALL: [AiProvider; 4] = [
        AiProvider::Typesafe,
        AiProvider::Openrouter,
        AiProvider::Vercel,
        AiProvider::Openai,
    ];

    /// The provider as the events CLI names it.
    pub fn word(self) -> &'static str {
        match self {
            AiProvider::Typesafe => "typesafe",
            AiProvider::Openrouter => "openrouter",
            AiProvider::Vercel => "vercel",
            AiProvider::Openai => "openai",
        }
    }
}

/// The providers whose keys the event service keeps (0.33.0, design §3.3, §3.4): Jev's two, Anthropic, which Analyse may
/// run on, and Linear, whose personal API key Settings → Integrations connects. A key is set only through
/// `provider_key_set`, on stdin; a call names only which one to remove. Closed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum KeyProvider {
    Typesafe,
    Openrouter,
    Anthropic,
    Linear,
    Vercel,
    Openai,
}

impl KeyProvider {
    pub const ALL: [KeyProvider; 6] = [
        KeyProvider::Typesafe,
        KeyProvider::Openrouter,
        KeyProvider::Anthropic,
        KeyProvider::Linear,
        KeyProvider::Vercel,
        KeyProvider::Openai,
    ];

    /// The provider as the events CLI names it.
    pub fn word(self) -> &'static str {
        match self {
            KeyProvider::Typesafe => "typesafe",
            KeyProvider::Openrouter => "openrouter",
            KeyProvider::Anthropic => "anthropic",
            KeyProvider::Linear => "linear",
            KeyProvider::Vercel => "vercel",
            KeyProvider::Openai => "openai",
        }
    }

    /// Whether the event service has had this provider's key since 0.32.0: Jev's two did; Anthropic and Linear come in
    /// 0.33.0.
    fn since_judge_setup(self) -> bool {
        matches!(self, KeyProvider::Typesafe | KeyProvider::Openrouter)
    }
}

/// An approval that no longer waits, as `approvals list --state` takes it (design 2026-10-25-activity S5): approved,
/// used, failed, unknown, expired or revoked. Closed: core's `APPROVAL_STATES` less `pending` (Waiting's), `sending`
/// (a send in flight, for seconds) and `corrupt`. Approvals → Recent reads one list for each.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FinishedApprovalState {
    Approved,
    Used,
    Failed,
    Unknown,
    Expired,
    Revoked,
}

impl FinishedApprovalState {
    pub const ALL: [FinishedApprovalState; 6] = [
        FinishedApprovalState::Approved,
        FinishedApprovalState::Used,
        FinishedApprovalState::Failed,
        FinishedApprovalState::Unknown,
        FinishedApprovalState::Expired,
        FinishedApprovalState::Revoked,
    ];

    /// The state as core names it.
    pub fn word(self) -> &'static str {
        match self {
            FinishedApprovalState::Approved => "approved",
            FinishedApprovalState::Used => "used",
            FinishedApprovalState::Failed => "failed",
            FinishedApprovalState::Unknown => "unknown",
            FinishedApprovalState::Expired => "expired",
            FinishedApprovalState::Revoked => "revoked",
        }
    }
}

/// What an activity line did, as `activity show --kind` takes it: core's `ACTIVITY_KINDS`. Closed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ActivityKind {
    Read,
    Write,
    Told,
    Approval,
}

impl ActivityKind {
    pub fn word(self) -> &'static str {
        match self {
            ActivityKind::Read => "read",
            ActivityKind::Write => "write",
            ActivityKind::Told => "told",
            ActivityKind::Approval => "approval",
        }
    }
}

/// How an activity line ended, as `activity show --outcome` takes it: core's `ACTIVITY_OUTCOMES`. Closed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ActivityOutcome {
    Ok,
    Refused,
    Failed,
}

impl ActivityOutcome {
    pub fn word(self) -> &'static str {
        match self {
            ActivityOutcome::Ok => "ok",
            ActivityOutcome::Refused => "refused",
            ActivityOutcome::Failed => "failed",
        }
    }
}

/// The channel an activity line is from, as `activity show --channel` takes it: core, the four channels this release
/// builds in (`channels.generated.ts`, `BuiltInChannel`), and `events`, the event service's delivery lines. Closed: a
/// channel word outside it is shown on a line, never passed on.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ActivityChannel {
    Core,
    Gmail,
    Slack,
    Resend,
    Whatsapp,
    Events,
}

impl ActivityChannel {
    pub fn word(self) -> &'static str {
        match self {
            ActivityChannel::Core => "core",
            ActivityChannel::Gmail => "gmail",
            ActivityChannel::Slack => "slack",
            ActivityChannel::Resend => "resend",
            ActivityChannel::Whatsapp => "whatsapp",
            ActivityChannel::Events => "events",
        }
    }
}

/// How far back the Activity screen reads (design 2026-10-25-activity §4.5): today, 7 days or 30 days; and the last 24
/// hours, which the Queue screen's lane picker reads recent agent windows over (0.31.0, design 2026-10-25-routing B1).
/// Closed: 24 hours, 7 and 30 days are core's spans; today is the start of the person's day, which only the window
/// knows the time zone of, so it arrives as a time Rust checks and writes itself. No text the window sends reaches
/// `--since`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum ActivitySince {
    #[serde(rename = "today")]
    Today(StartOfToday),
    #[serde(rename = "24h")]
    Day,
    #[serde(rename = "7d")]
    SevenDays,
    #[serde(rename = "30d")]
    ThirtyDays,
}

impl ActivitySince {
    /// The range as `--since` takes it: an ISO time for today, a span for the others.
    pub fn word(self) -> String {
        match self {
            ActivitySince::Today(start) => iso_time(start.0),
            ActivitySince::Day => "24h".into(),
            ActivitySince::SevenDays => "7d".into(),
            ActivitySince::ThirtyDays => "30d".into(),
        }
    }
}

/// The first core with `activity folders` (Discover projects, design 2026-11-18 §3). An older one says "Needs 0.37.0 or
/// later" (DA12); this release's own builds, a pull request's `0.37.0-<branch>` and the live `0.37.0+live-…`, have it.
pub const ACTIVITY_FOLDERS_VERSION: &str = "0.37.0";

/// The longest window one `activity folders` reads, in days: the app reads the record a few days at a time, and a
/// month at most whatever the month (design 2026-11-18 §6).
pub const FOLDERS_WINDOW_MAX_DAYS: u64 = 31;

/// An RFC 3339 instant in UTC, as JavaScript's `toISOString` writes one: ASCII digits only, a `T`, seconds, and
/// milliseconds or none, then `Z`. No offset, no other fraction.
static UTC_INSTANT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"^([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2}):([0-9]{2})(?:\.([0-9]{3}))?Z$",
    )
    .expect("a pattern")
});

/// How many days `month` of `year` has, in the Gregorian calendar.
fn days_in_month(year: u64, month: u64) -> u64 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if year.is_multiple_of(4) && (!year.is_multiple_of(100) || year.is_multiple_of(400)) => {
            29
        }
        2 => 28,
        _ => 0,
    }
}

/// The days from 1970-01-01 to a Gregorian date in year 1 or later (Howard Hinnant's `days_from_civil`), the inverse
/// of `civil_date`.
fn days_from_civil(year: u64, month: u64, day: u64) -> u64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = year / 400;
    let yoe = year - era * 400;
    let doy = (153 * ((month + 9) % 12) + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// An instant as `activity folders --since` and `--until` take one from the app (Discover projects, design 2026-11-18
/// §3): RFC 3339 in UTC, `YYYY-MM-DDTHH:MM:SSZ` or `YYYY-MM-DDTHH:MM:SS.fffZ`, a real date and time in 2020 to 2099.
/// It reaches the words as the text it arrived as, once that text has been checked whole.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct UtcInstant {
    text: String,
    ms: u64,
}

impl UtcInstant {
    pub fn as_str(&self) -> &str {
        &self.text
    }

    /// Milliseconds since the epoch.
    pub fn ms(&self) -> u64 {
        self.ms
    }
}

impl TryFrom<String> for UtcInstant {
    type Error = AppError;

    fn try_from(text: String) -> Result<Self, Self::Error> {
        let refused = || {
            AppError::refused(
                "a time is an RFC 3339 instant in UTC, such as 2026-11-19T00:00:00.000Z, in 2020 to 2099",
            )
        };
        let parts = UTC_INSTANT.captures(&text).ok_or_else(refused)?;
        let number = |index: usize| -> Result<u64, AppError> {
            parts
                .get(index)
                .map_or(Ok(0), |part| part.as_str().parse::<u64>())
                .map_err(|_| refused())
        };
        let (year, month, day) = (number(1)?, number(2)?, number(3)?);
        let (hour, minute, second, milli) = (number(4)?, number(5)?, number(6)?, number(7)?);
        if !(2020..=2099).contains(&year)
            || !(1..=12).contains(&month)
            || !(1..=days_in_month(year, month)).contains(&day)
            || hour > 23
            || minute > 59
            || second > 59
        {
            return Err(refused());
        }
        let seconds =
            days_from_civil(year, month, day) * 86_400 + hour * 3_600 + minute * 60 + second;
        let ms = seconds * 1_000 + milli;
        if !(EARLIEST_MS..LATEST_MS).contains(&ms) {
            return Err(refused());
        }
        Ok(UtcInstant { text, ms })
    }
}

impl From<UtcInstant> for String {
    fn from(instant: UtcInstant) -> String {
        instant.text
    }
}

/// The window one `activity folders` reads: from `since`, up to `until` and not including it, `since` before `until`
/// and at most `FOLDERS_WINDOW_MAX_DAYS` after it. Checked whole as it arrives, so a window that runs backwards, is
/// empty or is too long never constructs, and nothing beside the two instants is taken.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "RawFoldersWindow", into = "RawFoldersWindow")]
pub struct FoldersWindow {
    since: UtcInstant,
    until: UtcInstant,
}

/// `FoldersWindow` as the window sends it: the two instants and no other field.
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RawFoldersWindow {
    since: UtcInstant,
    until: UtcInstant,
}

impl TryFrom<RawFoldersWindow> for FoldersWindow {
    type Error = AppError;

    fn try_from(raw: RawFoldersWindow) -> Result<Self, Self::Error> {
        if raw.since.ms() >= raw.until.ms() {
            return Err(AppError::refused(
                "a window of the activity record starts before it ends",
            ));
        }
        if raw.until.ms() - raw.since.ms() > FOLDERS_WINDOW_MAX_DAYS * 86_400_000 {
            return Err(AppError::refused(
                "one read of the activity record covers 31 days at most",
            ));
        }
        Ok(FoldersWindow {
            since: raw.since,
            until: raw.until,
        })
    }
}

impl From<FoldersWindow> for RawFoldersWindow {
    fn from(window: FoldersWindow) -> Self {
        RawFoldersWindow {
            since: window.since,
            until: window.until,
        }
    }
}

impl FoldersWindow {
    /// `--since <since> --until <until>`, each the instant as it arrived.
    fn words(&self) -> [String; 4] {
        [
            "--since".to_string(),
            self.since.as_str().to_string(),
            "--until".to_string(),
            self.until.as_str().to_string(),
        ]
    }
}

/// Which of the queue's items `queue list --state` reads (design 2026-10-25-action-queue §8): those waiting, those
/// marked done, those dismissed, or all of them. Closed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum QueueState {
    Open,
    Done,
    Dismissed,
    All,
}

impl QueueState {
    pub const ALL: [QueueState; 4] = [
        QueueState::Open,
        QueueState::Done,
        QueueState::Dismissed,
        QueueState::All,
    ];

    /// The state as the event service names it.
    pub fn word(self) -> &'static str {
        match self {
            QueueState::Open => "open",
            QueueState::Done => "done",
            QueueState::Dismissed => "dismissed",
            QueueState::All => "all",
        }
    }
}

/// The channel a queue item came from, as `queue list --channel` takes it: the four channels the event service reads.
/// Closed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum QueueChannel {
    Gmail,
    Slack,
    Resend,
    Whatsapp,
}

impl QueueChannel {
    pub const ALL: [QueueChannel; 4] = [
        QueueChannel::Gmail,
        QueueChannel::Slack,
        QueueChannel::Resend,
        QueueChannel::Whatsapp,
    ];

    pub fn word(self) -> &'static str {
        match self {
            QueueChannel::Gmail => "gmail",
            QueueChannel::Slack => "slack",
            QueueChannel::Resend => "resend",
            QueueChannel::Whatsapp => "whatsapp",
        }
    }
}

/// The most items one `queue list` reads.
pub const QUEUE_LIMIT_MAX: u64 = 200;

/// How many items `queue list --limit` reads: a whole number from 1 to `QUEUE_LIMIT_MAX`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "u64", into = "u64")]
pub struct QueueLimit(u64);

impl TryFrom<u64> for QueueLimit {
    type Error = AppError;

    fn try_from(limit: u64) -> Result<Self, Self::Error> {
        if (1..=QUEUE_LIMIT_MAX).contains(&limit) {
            Ok(QueueLimit(limit))
        } else {
            Err(AppError::refused("a queue list reads 1 to 200 items"))
        }
    }
}

impl From<QueueLimit> for u64 {
    fn from(limit: QueueLimit) -> u64 {
        limit.0
    }
}

/// The most messages one `messages list` reads: the event service caps it there (plan, Task C).
pub const MESSAGES_LIMIT_MAX: u64 = 500;

/// How many messages `messages list --limit` reads: a whole number from 1 to `MESSAGES_LIMIT_MAX`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "u64", into = "u64")]
pub struct MessagesLimit(u64);

impl TryFrom<u64> for MessagesLimit {
    type Error = AppError;

    fn try_from(limit: u64) -> Result<Self, Self::Error> {
        if (1..=MESSAGES_LIMIT_MAX).contains(&limit) {
            Ok(MessagesLimit(limit))
        } else {
            Err(AppError::refused("a messages list reads 1 to 500 messages"))
        }
    }
}

impl From<MessagesLimit> for u64 {
    fn from(limit: MessagesLimit) -> u64 {
        limit.0
    }
}

/// The first and the last millisecond a Messages time may be: 2020 to the end of 2099.
const EARLIEST_MS: u64 = 1_577_836_800_000;
const LATEST_MS: u64 = 4_102_444_800_000;

/// A moment as the Messages screen's reads take one (`--since`, `--before`): whole milliseconds since the epoch, in
/// 2020 to 2099. It is written as the number it is; no text the window sends reaches the words.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(try_from = "u64", into = "u64")]
pub struct EpochMs(u64);

impl TryFrom<u64> for EpochMs {
    type Error = AppError;

    fn try_from(ms: u64) -> Result<Self, Self::Error> {
        if (EARLIEST_MS..LATEST_MS).contains(&ms) {
            Ok(EpochMs(ms))
        } else {
            Err(AppError::refused(
                "a time is whole milliseconds since 1970, in 2020 to 2099",
            ))
        }
    }
}

impl From<EpochMs> for u64 {
    fn from(ms: EpochMs) -> u64 {
        ms.0
    }
}

/// The most messages one `activity items --ids` names.
pub const ITEM_IDS_MAX: usize = 50;

/// The messages `activity items --ids` reads: 1 to `ITEM_IDS_MAX` ids, none twice, written as one comma list.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "Vec<ItemId>", into = "Vec<ItemId>")]
pub struct ItemIds(Vec<ItemId>);

impl TryFrom<Vec<ItemId>> for ItemIds {
    type Error = AppError;

    fn try_from(ids: Vec<ItemId>) -> Result<Self, Self::Error> {
        let repeated = ids
            .iter()
            .enumerate()
            .any(|(index, id)| ids[..index].contains(id));
        if ids.is_empty() || ids.len() > ITEM_IDS_MAX || repeated {
            Err(AppError::refused(
                "an activity read names 1 to 50 messages, each once",
            ))
        } else {
            Ok(ItemIds(ids))
        }
    }
}

impl From<ItemIds> for Vec<ItemId> {
    fn from(ids: ItemIds) -> Vec<ItemId> {
        ids.0
    }
}

impl ItemIds {
    /// The ids as `--ids` takes them: one comma list.
    fn word(&self) -> String {
        self.0
            .iter()
            .map(ItemId::as_str)
            .collect::<Vec<_>>()
            .join(",")
    }
}

checked_word!(
    /// A Slack user's id (0.37.0, owner feedback 2026-11-06): `U` or `W`, then 2 to 20 capitals and digits, as the Slack
    /// CLI's `people --ids` takes one. No comma, so a list of them is one `--ids` word.
    SlackUserId,
    grammar::slack_user,
    "a Slack user id"
);

/// The most people one `people --ids` names: each is a `users.info` call of its own.
pub const SLACK_USER_IDS_MAX: usize = 50;

/// The people Slack's `people --ids` reads: 1 to `SLACK_USER_IDS_MAX` user ids, none twice, written as one comma list.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "Vec<SlackUserId>", into = "Vec<SlackUserId>")]
pub struct SlackUserIds(Vec<SlackUserId>);

impl TryFrom<Vec<SlackUserId>> for SlackUserIds {
    type Error = AppError;

    fn try_from(ids: Vec<SlackUserId>) -> Result<Self, Self::Error> {
        let repeated = ids
            .iter()
            .enumerate()
            .any(|(index, id)| ids[..index].contains(id));
        if ids.is_empty() || ids.len() > SLACK_USER_IDS_MAX || repeated {
            Err(AppError::refused(
                "a look-up of people names 1 to 50 Slack user ids, each once",
            ))
        } else {
            Ok(SlackUserIds(ids))
        }
    }
}

impl From<SlackUserIds> for Vec<SlackUserId> {
    fn from(ids: SlackUserIds) -> Vec<SlackUserId> {
        ids.0
    }
}

impl SlackUserIds {
    /// The ids as `--ids` takes them: one comma list.
    fn word(&self) -> String {
        self.0
            .iter()
            .map(SlackUserId::as_str)
            .collect::<Vec<_>>()
            .join(",")
    }
}

/// The first Slack CLI whose `people` takes `--ids` (0.37.0).
pub const SLACK_PEOPLE_VERSION: &str = "0.37.0";

checked_word!(
    /// A Slack conversation's id (screens rework §9): `C`, `G` or `D`, then 2 to 20 capitals and digits, as the Slack
    /// CLI's `channels --ids` takes one. No comma, so a list of them is one `--ids` word.
    SlackChannelId,
    grammar::slack_channel,
    "a Slack conversation id"
);

/// The most conversations one `channels --ids` names: each is a `conversations.info` call of its own.
pub const SLACK_CHANNEL_IDS_MAX: usize = 50;

/// The conversations Slack's `channels --ids` reads: 1 to `SLACK_CHANNEL_IDS_MAX` ids, none twice, written as one comma
/// list.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "Vec<SlackChannelId>", into = "Vec<SlackChannelId>")]
pub struct SlackChannelIds(Vec<SlackChannelId>);

impl TryFrom<Vec<SlackChannelId>> for SlackChannelIds {
    type Error = AppError;

    fn try_from(ids: Vec<SlackChannelId>) -> Result<Self, Self::Error> {
        let repeated = ids
            .iter()
            .enumerate()
            .any(|(index, id)| ids[..index].contains(id));
        if ids.is_empty() || ids.len() > SLACK_CHANNEL_IDS_MAX || repeated {
            Err(AppError::refused(
                "a look-up of conversations names 1 to 50 Slack conversation ids, each once",
            ))
        } else {
            Ok(SlackChannelIds(ids))
        }
    }
}

impl From<SlackChannelIds> for Vec<SlackChannelId> {
    fn from(ids: SlackChannelIds) -> Vec<SlackChannelId> {
        ids.0
    }
}

impl SlackChannelIds {
    /// The ids as `--ids` takes them: one comma list.
    fn word(&self) -> String {
        self.0
            .iter()
            .map(SlackChannelId::as_str)
            .collect::<Vec<_>>()
            .join(",")
    }
}

/// The first Slack CLI whose `channels` takes `--ids` (0.37.0, screens rework §9).
pub const SLACK_CHANNELS_VERSION: &str = "0.37.0";

/// The first release with Discover people's calls (design 2026-11-20 §3, §4, §6): Gmail's `people`, Slack's
/// `conversation-people` and its manifest asking for emails, core's `activity people`, and the event service's `linear
/// people` and `people match`. An older one says "Needs 0.37.0 or later" (DA12).
pub const DISCOVER_PEOPLE_VERSION: &str = "0.37.0";

/// How far back Discover people reads (design 2026-11-20 §3): 7, 30 or 90 days, as every one of its reads takes
/// `--since`. Closed: no time or other text the window sends reaches the words.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum PeopleSpan {
    #[serde(rename = "7d")]
    SevenDays,
    #[serde(rename = "30d")]
    ThirtyDays,
    #[serde(rename = "90d")]
    NinetyDays,
}

impl PeopleSpan {
    pub const ALL: [PeopleSpan; 3] = [
        PeopleSpan::SevenDays,
        PeopleSpan::ThirtyDays,
        PeopleSpan::NinetyDays,
    ];

    /// The span as `--since` takes it.
    pub fn word(self) -> &'static str {
        match self {
            PeopleSpan::SevenDays => "7d",
            PeopleSpan::ThirtyDays => "30d",
            PeopleSpan::NinetyDays => "90d",
        }
    }
}

/// Where one of Discover people's reads goes on from, as the batch before gave it: base64url of the read's own JSON, so
/// 1 to 4096 letters, digits, `_` and `-`, never starting with `-`.
static PEOPLE_CURSOR_PATTERN: LazyLock<Regex> =
    LazyLock::new(|| Regex::new("^[A-Za-z0-9_][A-Za-z0-9_-]{0,4095}$").expect("a pattern"));

fn people_cursor(value: &str) -> bool {
    PEOPLE_CURSOR_PATTERN.is_match(value)
}

checked_word!(
    /// Where a batch of Discover people's reads goes on from (0.37.0): the cursor the read before gave, as it gave it.
    PeopleCursor,
    people_cursor,
    "a cursor a read gave"
);

/// The most threads or conversations one batch of Gmail's `people` or Slack's `conversation-people` reads.
pub const PEOPLE_LIMIT_MAX: u64 = 50;

/// How many threads or conversations one batch reads (`--limit`): a whole number from 1 to `PEOPLE_LIMIT_MAX`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "u64", into = "u64")]
pub struct PeopleLimit(u64);

impl TryFrom<u64> for PeopleLimit {
    type Error = AppError;

    fn try_from(limit: u64) -> Result<Self, Self::Error> {
        if (1..=PEOPLE_LIMIT_MAX).contains(&limit) {
            Ok(PeopleLimit(limit))
        } else {
            Err(AppError::refused("a batch reads 1 to 50 at a time"))
        }
    }
}

impl From<PeopleLimit> for u64 {
    fn from(limit: PeopleLimit) -> u64 {
        limit.0
    }
}

/// `--cursor <cursor>` and `--limit <n>`, each when it is given.
fn batch_words(cursor: &Option<PeopleCursor>, limit: &Option<PeopleLimit>) -> Vec<String> {
    cursor
        .iter()
        .flat_map(|cursor| ["--cursor".to_string(), cursor.as_str().to_string()])
        .chain(
            limit
                .iter()
                .flat_map(|limit| ["--limit".to_string(), u64::from(*limit).to_string()]),
        )
        .collect()
}

/// One batch of Gmail's, Slack's or Linear's reads: each asks its service a page at a time, and the event service waits
/// on Linear up to 90 seconds.
pub const PEOPLE_READ_TIMEOUT: Duration = Duration::from_secs(120);
/// `activity people` reads up to 90 days of the activity record.
pub const ACTIVITY_PEOPLE_TIMEOUT: Duration = Duration::from_secs(60);
/// `people match` asks the workspace's Analyse account once, and a signed-in Claude or Codex is given 90 seconds to
/// answer: the app waits past that.
pub const PEOPLE_MATCH_TIMEOUT: Duration = Duration::from_secs(150);

/// The bounds of a `people match` request, as the event service's `PEOPLE_MATCH_LIMITS` holds them
/// (`packages/events-daemon/src/domain/people-match.ts`).
pub const PEOPLE_MATCH_ROWS_MIN: usize = 2;
pub const PEOPLE_MATCH_ROWS_MAX: usize = 200;
pub const PEOPLE_MATCH_NAMES_MAX: usize = 8;
pub const PEOPLE_MATCH_NAME_CHARS: usize = 120;
pub const PEOPLE_MATCH_HANDLES_MAX: usize = 10;
pub const PEOPLE_MATCH_WORDS_CHARS: usize = 254;
pub const PEOPLE_MATCH_SEEN_MAX: u64 = 1_000_000;
pub const PEOPLE_MATCH_APART_MAX: usize = 1_000;
/// The most bytes a `people match` request is, as compact JSON on the event service's stdin: far more than the rows an
/// Analyse prompt can carry, and far less than the 1 MiB the events CLI reads.
pub const PEOPLE_MATCH_MAX_BYTES: usize = 256 * 1024;

/// A row's id in a `people match` request: `r` and a number for a row found, `k` and a number for a person already kept.
static PEOPLE_MATCH_ROW_ID_PATTERN: LazyLock<Regex> =
    LazyLock::new(|| Regex::new("^[rk][0-9]{1,4}$").expect("a pattern"));

fn people_match_row_id(value: &str) -> bool {
    PEOPLE_MATCH_ROW_ID_PATTERN.is_match(value)
}

fn people_match_name(value: &str) -> bool {
    grammar::trimmed_words(value, PEOPLE_MATCH_NAME_CHARS)
}

fn people_match_words(value: &str) -> bool {
    grammar::trimmed_words(value, PEOPLE_MATCH_WORDS_CHARS)
}

checked_word!(
    /// A row's id in a `people match` request (0.37.0): `r` or `k`, then 1 to 4 digits. Opaque: it names nothing.
    PeopleMatchRowId,
    people_match_row_id,
    "a row's id: r or k, then 1 to 4 digits"
);
checked_word!(
    /// A name a row goes by (0.37.0): 1 to 120 characters once trimmed, with no control, line break or bidi character.
    PeopleMatchName,
    people_match_name,
    "a name: 1 to 120 characters, with no control, line break or bidi character"
);
checked_word!(
    /// A handle's words (0.37.0): an address, a Slack name or a Linear name, 1 to 254 characters once trimmed, with no
    /// control, line break or bidi character.
    PeopleMatchWords,
    people_match_words,
    "a handle's words: 1 to 254 characters, with no control, line break or bidi character"
);

/// What a row's handle is (0.37.0): mail's address, a Slack name or a Linear name, never an id. Closed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PeopleMatchHandleKind {
    Mail,
    Slack,
    Linear,
}

/// How often a row was seen in one source: 0 to `PEOPLE_MATCH_SEEN_MAX`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "u64", into = "u64")]
pub struct PeopleMatchCount(u64);

impl TryFrom<u64> for PeopleMatchCount {
    type Error = AppError;

    fn try_from(count: u64) -> Result<Self, Self::Error> {
        if count <= PEOPLE_MATCH_SEEN_MAX {
            Ok(PeopleMatchCount(count))
        } else {
            Err(AppError::refused(
                "a count is a whole number from 0 to 1,000,000",
            ))
        }
    }
}

impl From<PeopleMatchCount> for u64 {
    fn from(count: PeopleMatchCount) -> u64 {
        count.0
    }
}

/// One of a row's handles: its kind and its words, and nothing else, so no Slack or Linear id fits.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PeopleMatchHandle {
    kind: PeopleMatchHandleKind,
    words: PeopleMatchWords,
}

/// How often a row was seen in each source.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PeopleMatchSeen {
    mail: PeopleMatchCount,
    slack: PeopleMatchCount,
    linear: PeopleMatchCount,
    sessions: PeopleMatchCount,
}

/// One row Discover people found, or one person already kept: its id, the names it goes by, its handles and its counts.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PeopleMatchRow {
    id: PeopleMatchRowId,
    names: Vec<PeopleMatchName>,
    handles: Vec<PeopleMatchHandle>,
    seen: PeopleMatchSeen,
}

/// What `people match -` reads on stdin (0.37.0, discover people design §6): the workspace in view by its word, the AI
/// account picked under Run on or none, 2 to 200 rows, and the pairs of rows kept apart. Checked whole as it arrives, as
/// the event service's `parsePeopleMatchRequest` checks it: every object closed, every bound held, every row's id named
/// once, and each pair kept apart two different rows of this request. A request it would refuse never constructs.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "RawPeopleMatchRequest", into = "RawPeopleMatchRequest")]
pub struct PeopleMatchRequest(RawPeopleMatchRequest);

/// `PeopleMatchRequest` as the window sends it: these fields and no other.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RawPeopleMatchRequest {
    workspace: TenantWord,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    provider: Option<AnalyseProvider>,
    rows: Vec<PeopleMatchRow>,
    apart: Vec<[PeopleMatchRowId; 2]>,
}

impl TryFrom<RawPeopleMatchRequest> for PeopleMatchRequest {
    type Error = AppError;

    fn try_from(raw: RawPeopleMatchRequest) -> Result<Self, Self::Error> {
        if !(PEOPLE_MATCH_ROWS_MIN..=PEOPLE_MATCH_ROWS_MAX).contains(&raw.rows.len()) {
            return Err(AppError::refused(
                "people are matched 2 to 200 rows at a time",
            ));
        }
        for row in &raw.rows {
            if row.names.is_empty() || row.names.len() > PEOPLE_MATCH_NAMES_MAX {
                return Err(AppError::refused("a row goes by 1 to 8 names"));
            }
            if row.handles.len() > PEOPLE_MATCH_HANDLES_MAX {
                return Err(AppError::refused("a row has at most 10 handles"));
            }
        }
        let ids: BTreeSet<&str> = raw.rows.iter().map(|row| row.id.as_str()).collect();
        if ids.len() != raw.rows.len() {
            return Err(AppError::refused("each row's id is named once"));
        }
        if raw.apart.len() > PEOPLE_MATCH_APART_MAX {
            return Err(AppError::refused("at most 1,000 pairs are kept apart"));
        }
        if !raw
            .apart
            .iter()
            .all(|[a, b]| a != b && ids.contains(a.as_str()) && ids.contains(b.as_str()))
        {
            return Err(AppError::refused(
                "a pair kept apart is two different rows of this request",
            ));
        }
        let size = serde_json::to_vec(&raw).map_or(usize::MAX, |bytes| bytes.len());
        if size > PEOPLE_MATCH_MAX_BYTES {
            return Err(AppError::refused(
                "the rows to match are at most 256 KiB as JSON",
            ));
        }
        Ok(PeopleMatchRequest(raw))
    }
}

impl From<PeopleMatchRequest> for RawPeopleMatchRequest {
    fn from(request: PeopleMatchRequest) -> Self {
        request.0
    }
}

impl PeopleMatchRequest {
    /// The request as the event service reads it on stdin: compact JSON, one line.
    pub fn bytes(&self) -> Vec<u8> {
        serde_json::to_vec(&self.0).unwrap_or_default()
    }
}

/// The first release with Discover workflows' calls (design 2026-11-22 §4–§8): Slack's and Gmail's `your-threads`,
/// core's `activity writes`, and the event service's `workflow discover` and its kept findings (design 2026-11-23 §12).
/// An older one says "Needs 0.37.0 or later" (DA12).
pub const DISCOVER_WORKFLOWS_VERSION: &str = "0.37.0";

/// The most of the person's own Slack messages one batch of `your-threads` reads (`--limit`), as Slack's CLI takes it.
pub const YOUR_THREADS_SLACK_LIMIT_MAX: u64 = 100;

/// How many of the person's Slack messages one batch reads: a whole number from 1 to `YOUR_THREADS_SLACK_LIMIT_MAX`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "u64", into = "u64")]
pub struct YourThreadsLimit(u64);

impl TryFrom<u64> for YourThreadsLimit {
    type Error = AppError;

    fn try_from(limit: u64) -> Result<Self, Self::Error> {
        if (1..=YOUR_THREADS_SLACK_LIMIT_MAX).contains(&limit) {
            Ok(YourThreadsLimit(limit))
        } else {
            Err(AppError::refused("a batch reads 1 to 100 of your messages"))
        }
    }
}

impl From<YourThreadsLimit> for u64 {
    fn from(limit: YourThreadsLimit) -> u64 {
        limit.0
    }
}

/// `--cursor <cursor>` and `--limit <n>` for a batch of Slack's `your-threads`, each when it is given.
fn your_threads_words(
    cursor: &Option<PeopleCursor>,
    limit: &Option<YourThreadsLimit>,
) -> Vec<String> {
    cursor
        .iter()
        .flat_map(|cursor| ["--cursor".to_string(), cursor.as_str().to_string()])
        .chain(
            limit
                .iter()
                .flat_map(|limit| ["--limit".to_string(), u64::from(*limit).to_string()]),
        )
        .collect()
}

/// One batch of `your-threads`: Slack reads what each message answered, a call a message, paced under Slack's tiers and
/// waiting out a 429's `Retry-After`; Gmail reads each thread whole. Given five minutes.
pub const YOUR_THREADS_TIMEOUT: Duration = Duration::from_secs(300);
/// `activity writes` reads up to 90 days of the activity record, as `activity people` does.
pub const ACTIVITY_WRITES_TIMEOUT: Duration = Duration::from_secs(60);
/// `workflow discover` asks the workspace's Analyse account once, given 60 seconds on a key and 90 on a subscription:
/// the app waits past that.
pub const WORKFLOW_DISCOVER_TIMEOUT: Duration = Duration::from_secs(150);

/// The bounds of a `workflow discover` request, as the plan's `WorkflowDiscoverRequest` holds them.
pub const WORKFLOW_DISCOVER_AUTHORS_MAX: usize = 60;
pub const WORKFLOW_DISCOVER_ITEMS_MAX: usize = 60;
pub const WORKFLOW_DISCOVER_FACTS_MAX: usize = 60;
/// A repeat is at least three: a group with fewer items and facts is never asked about.
pub const WORKFLOW_DISCOVER_LEAST: usize = 3;
pub const WORKFLOW_DISCOVER_NAME_CHARS: usize = 120;
pub const WORKFLOW_DISCOVER_ANSWERED_CHARS: usize = 300;
pub const WORKFLOW_DISCOVER_YOURS_CHARS: usize = 200;
/// The most bytes a `workflow discover` request is, as compact JSON on the event service's stdin: a control frame's
/// 64 KiB, which the event service never moves.
pub const WORKFLOW_DISCOVER_MAX_BYTES: usize = 64 * 1024;

static DISCOVER_HEX_PATTERN: LazyLock<Regex> =
    LazyLock::new(|| Regex::new("^[0-9a-f]{64}$").expect("a pattern"));
static DISCOVER_AUTHOR_ID_PATTERN: LazyLock<Regex> =
    LazyLock::new(|| Regex::new("^p[0-9]{1,4}$").expect("a pattern"));
static DISCOVER_ITEM_ID_PATTERN: LazyLock<Regex> =
    LazyLock::new(|| Regex::new("^i[0-9]{1,4}$").expect("a pattern"));
static DISCOVER_FACT_ID_PATTERN: LazyLock<Regex> =
    LazyLock::new(|| Regex::new("^f[0-9]{1,4}$").expect("a pattern"));
/// An account by its id, as core's `PLACE` names one: `ibx_…` or `acc_…`.
static DISCOVER_ACCOUNT_PATTERN: LazyLock<Regex> =
    LazyLock::new(|| Regex::new("^(?:ibx|acc)_[A-Za-z0-9]{1,64}$").expect("a pattern"));

fn discover_hex(value: &str) -> bool {
    DISCOVER_HEX_PATTERN.is_match(value)
}

fn discover_author_id(value: &str) -> bool {
    DISCOVER_AUTHOR_ID_PATTERN.is_match(value)
}

fn discover_item_id(value: &str) -> bool {
    DISCOVER_ITEM_ID_PATTERN.is_match(value)
}

fn discover_fact_id(value: &str) -> bool {
    DISCOVER_FACT_ID_PATTERN.is_match(value)
}

fn discover_account(value: &str) -> bool {
    DISCOVER_ACCOUNT_PATTERN.is_match(value)
}

fn discover_name(value: &str) -> bool {
    grammar::trimmed_words(value, WORKFLOW_DISCOVER_NAME_CHARS)
}

fn discover_answered_text(value: &str) -> bool {
    grammar::provider_words(value, WORKFLOW_DISCOVER_ANSWERED_CHARS)
}

fn discover_yours_text(value: &str) -> bool {
    grammar::provider_words(value, WORKFLOW_DISCOVER_YOURS_CHARS)
}

checked_word!(
    /// A SHA-256 in lowercase hex (0.37.0): a group's or a place's key, an author's, or a finding's fingerprint. It
    /// names nothing the app does not already hold: the real ids it is made from never leave the app.
    DiscoverHex,
    discover_hex,
    "64 lowercase hex digits"
);
checked_word!(
    /// An author's id in a `workflow discover` request (0.37.0): `p` and 1 to 4 digits, minted per run.
    DiscoverAuthorId,
    discover_author_id,
    "an author's id: p, then 1 to 4 digits"
);
checked_word!(
    /// A message's id in a `workflow discover` request (0.37.0): `i` and 1 to 4 digits, minted per run.
    DiscoverItemId,
    discover_item_id,
    "a message's id: i, then 1 to 4 digits"
);
checked_word!(
    /// A session's act's id in a `workflow discover` request (0.37.0): `f` and 1 to 4 digits, minted per run.
    DiscoverFactId,
    discover_fact_id,
    "a fact's id: f, then 1 to 4 digits"
);
checked_word!(
    /// The account a message was read in (0.37.0): an account's id, `ibx_…` or `acc_…`.
    DiscoverAccountId,
    discover_account,
    "an account's id: ibx_ or acc_, then letters and digits"
);
checked_word!(
    /// A name in a `workflow discover` request (0.37.0): an author's, a conversation's, a subject, a project's; 1 to 120
    /// characters once trimmed, with no control, line break or bidi character.
    DiscoverName,
    discover_name,
    "a name: 1 to 120 characters, with no control, line break or bidi character"
);
checked_word!(
    /// What a message you answered said (0.37.0): at most 300 characters, with no control, line break or bidi character.
    DiscoverAnsweredText,
    discover_answered_text,
    "a message's text: at most 300 characters, with no control, line break or bidi character"
);
checked_word!(
    /// What you wrote (0.37.0): at most 200 characters, with no control, line break or bidi character.
    DiscoverYoursText,
    discover_yours_text,
    "your text: at most 200 characters, with no control, line break or bidi character"
);

/// What a group is (0.37.0): a Slack conversation, a mail correspondent, or a conversation only sessions saw. Closed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum DiscoverGroupKind {
    SlackConversation,
    MailCorrespondent,
    SessionsConversation,
}

/// Where a message was read (0.37.0). Closed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DiscoverItemSource {
    Slack,
    Mail,
}

/// What a session's act was (0.37.0, core's `ActivityWrite`'s kind). Closed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DiscoverFactKind {
    Read,
    Post,
    Reply,
    Draft,
    Send,
    Approval,
}

/// The group asked about: its kind, its key (never sent to the model) and its name.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DiscoverGroup {
    kind: DiscoverGroupKind,
    key: DiscoverHex,
    name: DiscoverName,
}

/// Who wrote a message you answered: an opaque id, a key the model never sees, a name, and whether a bot.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DiscoverAuthor {
    id: DiscoverAuthorId,
    key: DiscoverHex,
    name: DiscoverName,
    bot: bool,
}

/// What a message you wrote answered: who, when and what it said.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DiscoverAnswered {
    author: DiscoverAuthorId,
    at: UtcInstant,
    text: DiscoverAnsweredText,
}

/// What you wrote: when and what.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DiscoverYours {
    at: UtcInstant,
    text: DiscoverYoursText,
}

/// The most characters of a kept item's message id and of each of its attachments' names, and the most attachments it
/// names (kept findings design 2026-11-23 §5).
pub const DISCOVER_REF_SOURCE_CHARS: usize = 200;
pub const DISCOVER_REF_FILES_MAX: usize = 10;
pub const DISCOVER_REF_FILE_CHARS: usize = 200;

fn discover_ref_source(value: &str) -> bool {
    grammar::trimmed_words(value, DISCOVER_REF_SOURCE_CHARS)
}

fn discover_ref_file(value: &str) -> bool {
    grammar::trimmed_words(value, DISCOVER_REF_FILE_CHARS)
}

checked_word!(
    /// The message an item answered, as the channel names it (0.37.0, kept findings design §5): a Slack
    /// `<conversation>/<ts>` or a Gmail message id; 1 to 200 characters, on one line.
    DiscoverRefSource,
    discover_ref_source,
    "a message's id: 1 to 200 characters, with no control, line break or bidi character"
);
checked_word!(
    /// An attachment's name on an item's message (0.37.0): 1 to 200 characters, on one line. Someone else's words.
    DiscoverRefFile,
    discover_ref_file,
    "an attachment's name: 1 to 200 characters, with no control, line break or bidi character"
);

/// The attachments' names an item's message carries: at most `DISCOVER_REF_FILES_MAX`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "Vec<DiscoverRefFile>", into = "Vec<DiscoverRefFile>")]
pub struct DiscoverRefFiles(Vec<DiscoverRefFile>);

impl TryFrom<Vec<DiscoverRefFile>> for DiscoverRefFiles {
    type Error = AppError;

    fn try_from(files: Vec<DiscoverRefFile>) -> Result<Self, Self::Error> {
        if files.len() > DISCOVER_REF_FILES_MAX {
            Err(AppError::refused("a message names at most 10 attachments"))
        } else {
            Ok(DiscoverRefFiles(files))
        }
    }
}

impl From<DiscoverRefFiles> for Vec<DiscoverRefFile> {
    fn from(files: DiscoverRefFiles) -> Vec<DiscoverRefFile> {
        files.0
    }
}

/// What a kept finding needs to read an item's message again and match a trigger (0.37.0, kept findings design §5): the
/// channel's id for the message, the Slack author's `U…` id or none, and the attachments' names. The event service keeps
/// it sealed with the finding and never sends it to a model; it rides on stdin, never in argv.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct DiscoverItemRef {
    source_id: DiscoverRefSource,
    user_id: Option<SlackUserId>,
    files: DiscoverRefFiles,
}

/// One message of the group: an opaque id for the model, and, from 0.37.0's kept findings, its `ref` beside it, which
/// only the event service reads.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct DiscoverItem {
    id: DiscoverItemId,
    source: DiscoverItemSource,
    account: DiscoverAccountId,
    place: DiscoverName,
    place_key: DiscoverHex,
    answered: Option<DiscoverAnswered>,
    yours: DiscoverYours,
    #[serde(default, rename = "ref", skip_serializing_if = "Option::is_none")]
    item_ref: Option<DiscoverItemRef>,
}

/// One session's act in the group: content-free.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct DiscoverFact {
    id: DiscoverFactId,
    at: UtcInstant,
    kind: DiscoverFactKind,
    project: Option<DiscoverName>,
    place: Option<DiscoverName>,
    place_key: Option<DiscoverHex>,
    author: Option<DiscoverAuthorId>,
}

/// What `workflow discover -` reads on stdin (0.37.0, discover workflows design §5): the workspace in view by its word,
/// the AI account picked under Run on or none, one group, its authors, items and facts. Checked whole as it arrives:
/// every object closed, every bound held, every id named once, every author an item or a fact names one of this
/// request's, at least three items and facts, and the whole at most 64 KiB. A request it would refuse never constructs.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    try_from = "RawWorkflowDiscoverRequest",
    into = "RawWorkflowDiscoverRequest"
)]
pub struct WorkflowDiscoverRequest(RawWorkflowDiscoverRequest);

/// `WorkflowDiscoverRequest` as the window sends it: these fields and no other.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RawWorkflowDiscoverRequest {
    workspace: TenantWord,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    provider: Option<AnalyseProvider>,
    group: DiscoverGroup,
    authors: Vec<DiscoverAuthor>,
    items: Vec<DiscoverItem>,
    facts: Vec<DiscoverFact>,
}

impl TryFrom<RawWorkflowDiscoverRequest> for WorkflowDiscoverRequest {
    type Error = AppError;

    fn try_from(raw: RawWorkflowDiscoverRequest) -> Result<Self, Self::Error> {
        if raw.authors.len() > WORKFLOW_DISCOVER_AUTHORS_MAX {
            return Err(AppError::refused("a group names at most 60 authors"));
        }
        if raw.items.len() > WORKFLOW_DISCOVER_ITEMS_MAX {
            return Err(AppError::refused("a group holds at most 60 messages"));
        }
        if raw.facts.len() > WORKFLOW_DISCOVER_FACTS_MAX {
            return Err(AppError::refused("a group holds at most 60 facts"));
        }
        if raw.items.len() + raw.facts.len() < WORKFLOW_DISCOVER_LEAST {
            return Err(AppError::refused(
                "a group is asked about with 3 messages or facts at least",
            ));
        }
        let authors: BTreeSet<&str> = raw.authors.iter().map(|each| each.id.as_str()).collect();
        let items: BTreeSet<&str> = raw.items.iter().map(|each| each.id.as_str()).collect();
        let facts: BTreeSet<&str> = raw.facts.iter().map(|each| each.id.as_str()).collect();
        if authors.len() != raw.authors.len()
            || items.len() != raw.items.len()
            || facts.len() != raw.facts.len()
        {
            return Err(AppError::refused("each id is named once"));
        }
        let named = raw
            .items
            .iter()
            .filter_map(|item| item.answered.as_ref().map(|answered| &answered.author))
            .chain(raw.facts.iter().filter_map(|fact| fact.author.as_ref()));
        for author in named {
            if !authors.contains(author.as_str()) {
                return Err(AppError::refused(
                    "an author a message or a fact names is one of this request's",
                ));
            }
        }
        let size = serde_json::to_vec(&raw).map_or(usize::MAX, |bytes| bytes.len());
        if size > WORKFLOW_DISCOVER_MAX_BYTES {
            return Err(AppError::refused(
                "a group to ask about is at most 64 KiB as JSON",
            ));
        }
        Ok(WorkflowDiscoverRequest(raw))
    }
}

impl From<WorkflowDiscoverRequest> for RawWorkflowDiscoverRequest {
    fn from(request: WorkflowDiscoverRequest) -> Self {
        request.0
    }
}

impl WorkflowDiscoverRequest {
    /// The request as the event service reads it on stdin: compact JSON, one line.
    pub fn bytes(&self) -> Vec<u8> {
        serde_json::to_vec(&self.0).unwrap_or_default()
    }
}

/// `workflow discover writeup` asks the finding's AI account once, and once more with the newest half when the answer
/// was cut (hand-over design §4): two asks of up to 90 seconds on a subscription, and the app waits past both.
pub const WORKFLOW_WRITEUP_TIMEOUT: Duration = Duration::from_secs(240);
/// A write-up is of one finding's own messages, at most 50, newest first (hand-over design §4, §6).
pub const WORKFLOW_WRITEUP_ITEMS_MAX: usize = 50;
/// The finding's own words, as Discover's answer bounds them: its title, what you did, and the words it suggests.
pub const WORKFLOW_WRITEUP_TITLE_CHARS: usize = 80;
pub const WORKFLOW_WRITEUP_YOU_CHARS: usize = 160;
pub const WORKFLOW_WRITEUP_WORDS_CHARS: usize = 400;

fn writeup_title(value: &str) -> bool {
    grammar::trimmed_words(value, WORKFLOW_WRITEUP_TITLE_CHARS)
}

fn writeup_you(value: &str) -> bool {
    grammar::trimmed_words(value, WORKFLOW_WRITEUP_YOU_CHARS)
}

fn writeup_words(value: &str) -> bool {
    grammar::trimmed_words(value, WORKFLOW_WRITEUP_WORDS_CHARS)
}

checked_word!(
    /// A finding's title, sent back for its write-up (0.37.0): 1 to 80 characters once trimmed, on one line, with no
    /// control or bidi character.
    WriteupTitle,
    writeup_title,
    "a finding's title: 1 to 80 characters, with no control, line break or bidi character"
);
checked_word!(
    /// What a finding says you did (0.37.0): 1 to 160 characters once trimmed, on one line.
    WriteupYou,
    writeup_you,
    "what you did: 1 to 160 characters, with no control, line break or bidi character"
);
checked_word!(
    /// The words a finding suggests (0.37.0): 1 to 400 characters once trimmed, on one line.
    WriteupWords,
    writeup_words,
    "a finding's words: 1 to 400 characters, with no control, line break or bidi character"
);

/// The finding written up: its own words as Discover answered them, plain.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WriteupFinding {
    title: WriteupTitle,
    you: WriteupYou,
    words: WriteupWords,
}

/// What `workflow discover writeup -` reads on stdin (0.37.0, hand-over design §4): the workspace by its word, the AI
/// account that found the finding or none, the finding's words, its group, and its own authors, items (at most 50) and
/// facts, in Discover's shapes and bounds. Checked whole as it arrives, as `WorkflowDiscoverRequest` is: every object
/// closed, every id named once, every author an item or a fact names one of this request's, at least three items and
/// facts, and the whole at most 64 KiB. A request it would refuse never constructs.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    try_from = "RawWorkflowWriteupRequest",
    into = "RawWorkflowWriteupRequest"
)]
pub struct WorkflowWriteupRequest(RawWorkflowWriteupRequest);

/// `WorkflowWriteupRequest` as the window sends it: these fields and no other.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RawWorkflowWriteupRequest {
    workspace: TenantWord,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    provider: Option<AnalyseProvider>,
    finding: WriteupFinding,
    group: DiscoverGroup,
    authors: Vec<DiscoverAuthor>,
    items: Vec<DiscoverItem>,
    facts: Vec<DiscoverFact>,
}

impl TryFrom<RawWorkflowWriteupRequest> for WorkflowWriteupRequest {
    type Error = AppError;

    fn try_from(raw: RawWorkflowWriteupRequest) -> Result<Self, Self::Error> {
        if raw.authors.len() > WORKFLOW_DISCOVER_AUTHORS_MAX {
            return Err(AppError::refused("a finding names at most 60 authors"));
        }
        if raw.items.len() > WORKFLOW_WRITEUP_ITEMS_MAX {
            return Err(AppError::refused("a finding holds at most 50 messages"));
        }
        if raw.facts.len() > WORKFLOW_DISCOVER_FACTS_MAX {
            return Err(AppError::refused("a finding holds at most 60 facts"));
        }
        if raw.items.len() + raw.facts.len() < WORKFLOW_DISCOVER_LEAST {
            return Err(AppError::refused(
                "a finding is written up from 3 messages or facts at least",
            ));
        }
        let authors: BTreeSet<&str> = raw.authors.iter().map(|each| each.id.as_str()).collect();
        let items: BTreeSet<&str> = raw.items.iter().map(|each| each.id.as_str()).collect();
        let facts: BTreeSet<&str> = raw.facts.iter().map(|each| each.id.as_str()).collect();
        if authors.len() != raw.authors.len()
            || items.len() != raw.items.len()
            || facts.len() != raw.facts.len()
        {
            return Err(AppError::refused("each id is named once"));
        }
        let named = raw
            .items
            .iter()
            .filter_map(|item| item.answered.as_ref().map(|answered| &answered.author))
            .chain(raw.facts.iter().filter_map(|fact| fact.author.as_ref()));
        for author in named {
            if !authors.contains(author.as_str()) {
                return Err(AppError::refused(
                    "an author a message or a fact names is one of this request's",
                ));
            }
        }
        let size = serde_json::to_vec(&raw).map_or(usize::MAX, |bytes| bytes.len());
        if size > WORKFLOW_DISCOVER_MAX_BYTES {
            return Err(AppError::refused(
                "a finding to write up is at most 64 KiB as JSON",
            ));
        }
        Ok(WorkflowWriteupRequest(raw))
    }
}

impl From<WorkflowWriteupRequest> for RawWorkflowWriteupRequest {
    fn from(request: WorkflowWriteupRequest) -> Self {
        request.0
    }
}

impl WorkflowWriteupRequest {
    /// The request as the event service reads it on stdin: compact JSON, one line.
    pub fn bytes(&self) -> Vec<u8> {
        serde_json::to_vec(&self.0).unwrap_or_default()
    }
}

static KEPT_FINDING_ID_PATTERN: LazyLock<Regex> =
    LazyLock::new(|| Regex::new("^fnd_[0-9a-f]{16}$").expect("a pattern"));

fn kept_finding_id(value: &str) -> bool {
    KEPT_FINDING_ID_PATTERN.is_match(value)
}

checked_word!(
    /// A kept finding's id (0.37.0, kept findings design 2026-11-23 §4): `fnd_` and 16 lowercase hex digits, as the
    /// event service mints one.
    KeptFindingId,
    kept_finding_id,
    "a kept finding's id: fnd_, then 16 lowercase hex digits"
);
checked_word!(
    /// What the person typed in the list head's find (0.37.0, kept findings design §7): 1 to 500 characters, not only
    /// spaces, and none core refuses, as a search's words. It rides on stdin, never in argv.
    FindWords,
    grammar::search_query,
    "find's words: 1 to 500 characters, with no control, line break or bidi character"
);

/// What `workflow find -` reads on stdin: the workspace's word and the words, nothing else.
#[derive(Serialize)]
struct WorkflowFindInput<'a> {
    workspace: &'a str,
    words: &'a str,
}

/// The first events CLI with `judge local-status`, whether a local model server is there, `judge routes`, `judge setup
/// --route`, and the Vercel and OpenAI key slots (0.37.0).
pub const JUDGE_LOCAL_STATUS_VERSION: &str = "0.37.0";

/// The first and the last second a start of today may be: 2020 to the end of 2099.
const EARLIEST_TODAY: u64 = 1_577_836_800;
const LATEST_TODAY: u64 = 4_102_444_800;

/// When the person's today began, in whole seconds since the epoch, as the window's clock and time zone have it: a
/// whole minute (every zone's midnight is one), in 2020 to 2099.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "u64", into = "u64")]
pub struct StartOfToday(u64);

impl TryFrom<u64> for StartOfToday {
    type Error = AppError;

    fn try_from(seconds: u64) -> Result<Self, Self::Error> {
        if seconds.is_multiple_of(60) && (EARLIEST_TODAY..LATEST_TODAY).contains(&seconds) {
            Ok(StartOfToday(seconds))
        } else {
            Err(AppError::refused(
                "the start of today is a whole minute, in seconds since 1970",
            ))
        }
    }
}

impl From<StartOfToday> for u64 {
    fn from(start: StartOfToday) -> u64 {
        start.0
    }
}

/// `seconds` since the epoch as the ISO time core reads (`activitySince`): `YYYY-MM-DDTHH:MM:SS.000Z`, in UTC.
fn iso_time(seconds: u64) -> String {
    let (year, month, day) = civil_date(seconds / 86_400);
    let rest = seconds % 86_400;
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.000Z",
        rest / 3_600,
        rest % 3_600 / 60,
        rest % 60
    )
}

/// The Gregorian date `days` after 1970-01-01 (Howard Hinnant's `civil_from_days`, for days on or after the epoch).
fn civil_date(days: u64) -> (u64, u64, u64) {
    let z = days + 719_468;
    let era = z / 146_097;
    let doe = z % 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + u64::from(month <= 2);
    (year, month, day)
}

/// Every call the app may make: the plan's allow-list table, row by row. A row without arguments is written `{}` so
/// that an unknown field is refused there too.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Call {
    /// Any launcher: `--version` alone, without `--json` or pins.
    Version { product: Product },
    /// Core `approvals list --state pending`: every channel's, from the one shared store.
    ApprovalsPending {},
    /// Core `approvals list --state <state>` for a state that no longer waits (0.29.0's Approvals → Recent, design
    /// 2026-10-25-activity S5): read-only, and only the finished states.
    ApprovalsFinished { state: FinishedApprovalState },
    /// Core `approvals revoke <id>`.
    ApprovalRevoke { approval_id: ApprovalId },
    /// `<approver> approve <id> --app-show` (0.37.0, DA18, `app_approvals`): an approval an agent prepared, read back and
    /// shown with its code, on a Mac only. Its digest is recorded for the answer.
    ApprovalShow {
        approver: crate::app_approvals::Approver,
        approval_id: ApprovalId,
    },
    /// The person's yes to an approval this app showed (0.37.0, DA18, `app_approvals`): its id, and for a download's
    /// question the place picked. Rust asks macOS for the device's owner first, then runs `<approver> approve <id>
    /// --app-answer <digest>` with the code it kept — never the window's — or the place, on stdin. Only through
    /// `app_approvals::guard`: alone it builds no words.
    ApprovalAnswer {
        approval_id: ApprovalId,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        place: Option<crate::app_approvals::Place>,
    },
    /// The person's one yes to a set of changes the app prepared together (0.37.0, the drafts of an account page,
    /// Updates, Search and How agents sign, the owner's decision of 2026-11-18): each answer the very call that answers
    /// one approval the app prepared (`answers_app_approval`). Rust checks every one is held for its change, asks macOS
    /// once in words built from core's own previews, then answers each in order, once. Only through
    /// `approval_set::answer`: alone it builds no words.
    ApprovalSetAnswer {
        answers: crate::approval_set::SetAnswers,
    },
    /// Core `update --status` (0.24.0).
    UpdateStatus {},
    /// Core `update --pause <1|7|14>`.
    UpdatePause { days: PauseDays },
    /// Core `update --resume`.
    UpdateResume {},
    /// Core `update --level <level>`: prepares a change.
    UpdateLevel { level: UpdateLevel },
    /// Core `update --rollback`: prepares a change.
    UpdateRollback {},
    /// Core `update --background-job on|off`: `on` prepares a change.
    UpdateBackgroundJob { on: bool },
    /// Core `backup create --reason update` (0.37.0, design 2026-11-20-backups-before-updates §3): what the app's own
    /// updater runs before it installs an update, and stops for when it fails. It takes nothing from the window.
    BackupBeforeUpdate {},
    /// Core `backup list` (0.37.0, design 2026-11-20-backups-before-updates §5, `backups`): Settings › Updates' Backups —
    /// the last 3, the `before-restore` slot, and how the last restore ended. The person's read; it takes no argument.
    BackupList {},
    /// Core `backup create --reason <words>` (0.37.0): Back up now, the person's own words for why, checked as one line
    /// (`backups::BackupReason`).
    BackupCreate { reason: BackupReason },
    /// Core `backup restore <id>` (0.37.0): a backup's data put back — the default restore, never `--settings`,
    /// `--strictest` or `--replace-before-restore`, which stay at the terminal. Core takes the person's own origin for it:
    /// the app, by its running code. The name is one of the rotation's or `before-restore` (`backups::BackupId`).
    BackupRestore { id: BackupId },
    /// Core `activity retention <days> [--app-approval <id>]` (0.37.0, screens rework §9, `activity_retention`): how long
    /// activity is kept. Longer comes back with its preview and is approved in the app with `appApproval`, only for the
    /// approval the app prepared for the same days; shorter applies at once.
    ActivityRetention {
        days: RetentionDays,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        app_approval: Option<ApprovalId>,
    },
    /// Core `update --level <level> --app-approval <id>` (0.37.0, screens rework §9): the person approved, in the app,
    /// the level the app prepared with `updateLevel`. Only an approval `cli` recorded for that same level is answered
    /// (`connections::run_app_approval`), once.
    UpdateLevelApproved {
        level: UpdateLevel,
        approval_id: ApprovalId,
    },
    /// Core `update --rollback --app-approval <id>` (0.37.0): the rollback the app prepared with `updateRollback`,
    /// approved in the app.
    UpdateRollbackApproved { approval_id: ApprovalId },
    /// Core `update --background-job on --app-approval <id>` (0.37.0): setting the job up, as the app prepared it with
    /// `updateBackgroundJob` on, approved in the app. Off applies at once and takes none.
    UpdateBackgroundJobApproved { approval_id: ApprovalId },
    /// Core and Gmail `doctor`; Slack and Resend `doctor --offline`; WhatsApp `status`; the events service's `doctor`.
    Doctor { product: Product },
    /// Gmail `inbox list`, Slack `workspace list`, Resend `account list`.
    Accounts { product: Product },
    /// Gmail `inbox remove <alias>`, Slack `workspace remove <alias>`, Resend `account remove <name>` (0.37.0, Disconnect…):
    /// prepared here. It deletes the account's token or key: the person approves it in the app (`accountRemoveApproved`,
    /// screens rework §9), or in Terminal where nothing attests the app.
    AccountRemove {
        product: Product,
        account: AccountName,
    },
    /// The same remove with `--app-approval <id>` (0.37.0, `account_changes`): the person approved, in the app, the
    /// Disconnect the app prepared with `accountRemove` for this very account. Only an approval `cli` recorded for it is
    /// answered (`connections::run_app_approval`), once.
    AccountRemoveApproved {
        product: Product,
        account: AccountName,
        approval_id: ApprovalId,
    },
    /// Gmail `inbox policy`, Slack `workspace policy`, Resend `account policy <account> [--send chat|confirm|never]
    /// [--change chat|confirm] [--mode read|send]` (0.37.0, `account_changes`): a tightening the channel applies at once;
    /// a loosening comes back with its preview, and the person approves it in the app, where the same change goes again
    /// with `appApproval`, only for the approval the app prepared for it. The mode is Resend's only.
    AccountPolicy {
        product: Product,
        account: AccountName,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        send: Option<SendPolicy>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        change: Option<ChangePolicy>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        mode: Option<SlackMode>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        app_approval: Option<ApprovalId>,
    },
    /// Slack `workspace mode <account> read|send --start --no-browser` (0.37.0, `account_changes`): `send` is a widening
    /// approved before its sign-in starts, in the app with `appApproval`, and then returns the sign-in's link, which
    /// `signInFinish` (again) finishes; `read` gives Slack's own steps, and takes no approval.
    SlackModeSet {
        account: AccountName,
        mode: SlackMode,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        app_approval: Option<ApprovalId>,
    },
    /// Core `label`.
    Label {},
    /// Core `behaviour` (0.22.0).
    Behaviour {},
    /// Core `behaviour allow <account> <acts> [--conversation <id>]` (0.22.0): prepares a change.
    BehaviourAllow {
        account: AccountName,
        acts: Acts,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        conversation: Option<ConversationId>,
    },
    /// Core `behaviour clear <account> [--conversation <id>]` (0.22.0): prepares a change.
    BehaviourClear {
        account: AccountName,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        conversation: Option<ConversationId>,
    },
    /// Core `behaviour allow <account> <acts> [--conversation <id>] --app-approval <id>` (0.34.0's account page): the
    /// person approved, in the app, the loosening the app prepared with an equal `BehaviourAllow`. Only an approval
    /// `cli` recorded for that very change is answered (`connections::run_app_approval`), once.
    BehaviourAllowApproved {
        account: AccountName,
        acts: Acts,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        conversation: Option<ConversationId>,
        approval_id: ApprovalId,
    },
    /// Core `behaviour clear <account> [--conversation <id>] --app-approval <id>` (0.34.0): as `BehaviourAllowApproved`,
    /// for a removal the app prepared with an equal `BehaviourClear` whose fallback lets agents do more.
    BehaviourClearApproved {
        account: AccountName,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        conversation: Option<ConversationId>,
        approval_id: ApprovalId,
    },
    /// Core `label style <workspace> app|labelled` (0.34.0's account page; the command is 0.20.0's): `labelled`
    /// prepares a change, and `app`, a tightening, applies at once.
    LabelStyle {
        account: AccountName,
        style: SlackStyle,
    },
    /// Core `label style <workspace> labelled --app-approval <id>` (0.34.0): the person approved, in the app, the
    /// `labelled` the app prepared with an equal `LabelStyle`. `app` is refused here: a tightening takes no approval.
    LabelStyleApproved {
        account: AccountName,
        style: SlackStyle,
        approval_id: ApprovalId,
    },
    /// Core `profile <account>` (0.22.0).
    ProfileView { account: AccountName },
    /// Core `profile init [<account>] [--conversation <id>]` (0.22.0).
    ProfileInit {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        account: Option<AccountName>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        conversation: Option<ConversationId>,
    },
    /// Core `standing list` (0.23.0).
    StandingList {},
    /// Core `standing revoke <id>` (0.23.0).
    StandingRevoke { id: ApprovalId },
    /// Core `standing off` (0.23.0).
    StandingOff {},
    /// The events service's `status`.
    EventsStatus {},
    /// The events service's `pause`.
    EventsPause {},
    /// The events service's `resume`.
    EventsResume {},
    /// The events service's `rules list`.
    EventsRules {},
    /// The events service's `deliveries list`.
    EventsDeliveries {},
    /// The events service's `stop`: a clean stop of its owner, as the switch's off and Quit's Stop it run it (0.27.0
    /// D2). It takes no argument.
    EventsStop {},
    /// The events service's `judge model status` (E2): the Laya judge's state, bytes and reason codes, read-only. It
    /// takes no argument.
    EventsJudgeModelStatus {},
    /// The events service's `judge kind disable laya` (E2): a tightening, applied at once. It takes no argument: the
    /// kind is Laya's, and no other kind is disabled from the app.
    EventsJudgeKindDisable {},
    /// The events service's `judge setup laya` (0.37.0, screens rework §8): Laya turned on as the person's act, through
    /// judge setup's path, on the origin the CLI declares once it has checked the app started it (the event service trusts
    /// that check). Its own command, `laya_setup`, behind macOS's prompt; never `cli`. It takes no argument. Where the app
    /// cannot be attested, `TerminalCommand::EventsJudgeKindEnable` stays the way. It is given
    /// `APP_APPROVAL_TIMEOUT`, as the origin check can take two minutes on a busy Mac.
    LayaSetup {},
    /// The events service's `judge kinds list` (0.27.1's Judges section): each kind's state, read-only. It takes no
    /// argument. The judge calls are named outside `EventsJudge…`, which E2's static boundary keeps for Laya's two.
    JudgeKindsList {},
    /// The events service's `judges list`: each judge's id, version, kind, provider and model, content-free and
    /// read-only. It takes no argument.
    JudgesList {},
    /// The events service's `judge kind disable <kind>` for Jev or a local model server: a tightening, applied at once,
    /// as Laya's disable is. The kind is closed; turning one on is the terminal's (`TerminalCommand::JudgeKindEnable`).
    JudgeKindDisable { judge_kind: EndpointJudgeKind },
    /// Core `activity sessions --since <since>` (0.29.0): every agent session with activity in the range, newest
    /// first. Read-only.
    ActivitySessions { since: ActivitySince },
    /// Core `activity folders --since <since> --until <until>` (Discover projects, design 2026-11-18 §3): the folders
    /// agent sessions worked in over one window of the record, with the accounts and Slack conversations each used,
    /// never a message's text. The person's read: core refuses it to an agent, and no tool answers it. Read-only; the
    /// window is two checked UTC instants (`FoldersWindow`), sent as `{ "kind": "activityFolders", since, until }`.
    ActivityFolders(FoldersWindow),
    /// Core `activity show <session> [--kind <kind>] [--channel <channel>] [--account <name>] [--outcome <outcome>]
    /// --since <since>` (0.29.0): one session's timeline. Read-only; every argument is a closed word or a checked one.
    ActivityShow {
        session: SessionKey,
        since: ActivitySince,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        activity_kind: Option<ActivityKind>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        channel: Option<ActivityChannel>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        account: Option<AccountName>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        outcome: Option<ActivityOutcome>,
    },
    /// The events service's `queue list --state <state> [--rule <id>] [--channel <channel>] [--since <since>] [--limit
    /// <n>]` (0.30.0, design 2026-10-25-action-queue §8): the queue's items, newest first, with what each says. A read,
    /// of content the person reads (Q1); every argument is a closed word or a checked one, and `since` is the Activity
    /// screen's closed range.
    QueueList {
        state: QueueState,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        rule: Option<RuleId>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        channel: Option<QueueChannel>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        since: Option<ActivitySince>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        limit: Option<QueueLimit>,
    },
    /// The events service's `queue counts` (0.30.0): how many items are open, done and dismissed, and each rule's open
    /// count. Content-free and read-only. It takes no argument.
    QueueCounts {},
    /// The events service's `queue done <item>` (0.30.0): marks one item done. It changes only the person's own list
    /// and takes nothing away from anyone, so the app applies it itself (DA10).
    QueueDone { item_id: QueueItemId },
    /// The events service's `queue dismiss <item>` (0.30.0): marks one item dismissed, as Done is applied (DA10).
    QueueDismiss { item_id: QueueItemId },
    /// The events service's `queue reopen <item>` (0.30.0): puts a done or dismissed item back among the open ones.
    QueueReopen { item_id: QueueItemId },
    /// The events service's `queue clear` (0.30.0): purges the done and dismissed items now, rather than at their
    /// retention. It takes no argument; the screen asks first.
    QueueClear {},
    /// The events service's `lane list` (0.31.0, design 2026-10-25-routing §3.7 and B1): each lane, its rules and
    /// channels, its open count, and the window bound to it. Content-free and read-only. It takes no argument.
    LaneList {},
    /// The events service's `lane unbind <lane>` (0.31.0, B1): ends a lane's binding. It takes a window's reading away
    /// and gives nothing, a tightening, so the app applies it itself (DA10); the screen asks first. Binding is the
    /// person's act: at a terminal (`TerminalCommand::LaneBind`), or on a Mac `LaneBind` below, after macOS has confirmed
    /// the device's owner, so no agent can bind itself.
    LaneUnbind { lane: LaneName },
    /// The events service's `lane bind <lane> --window <id>` from the app (0.37.0, screens rework §8; routing design B1's
    /// note of 2026-11-16): the person binds in the app on a Mac, through its own command, `lane_bind`, never `cli`. Rust
    /// first asks macOS for the device's owner, with words it builds from the lane's checked name
    /// (`app_approvals::act_reason`); only on its yes does the CLI run, which checks the app started it, with the lane's
    /// name on stdin from this checked argument, as its own check reads it. The event service trusts the CLI's check. Windows and Linux keep the terminal (`TerminalCommand::LaneBind`). It is given
    /// `APP_APPROVAL_TIMEOUT`, as the origin check can take two minutes on a busy Mac.
    LaneBind { lane: LaneName, window: WindowId },
    /// The events service's `rule show <rule>` (0.32.0, owner feedback §3.4): each version of one rule, its document,
    /// its times, its sentence in parts and its counts of the last 7 days. Content-free and read-only. The rules
    /// calls are named outside `EventsJudge…`, which E2's static boundary keeps for Laya's two.
    EventsRuleShow { rule_id: RuleId },
    /// The events service's `rule disable <rule>` (0.32.0): turns a rule off at once. It takes away and gives nothing,
    /// a tightening, so the app applies it itself (DA10). Turning one on is never a call: the person approves it.
    EventsRuleDisable { rule_id: RuleId },
    /// The events service's `rule remove <rule>` (0.32.0): removes a rule at once, a tightening, as disable is. The
    /// screen asks first.
    EventsRuleRemove { rule_id: RuleId },
    /// The events service's `delivery show <delivery>` (0.32.0, §3.5): one delivery, its decision, its event's ids and
    /// times, and its target's kind and host. The person's read, refused inside an MCP server's process.
    EventsDeliveryShow { delivery_id: DeliveryId },
    /// The events service's `dryrun show <delivery>` (0.32.0, §3.5): one dry-run log entry, the would-be record as
    /// data. The person's read (D7, "at the terminal or in the app"); the screen shows each field a sender wrote as
    /// outside text.
    EventsDryrunShow { delivery_id: DeliveryId },
    /// The events service's `delivery retry <delivery>`: tries a delivery that will try again now, rather than at its
    /// next try. It sends nothing a rule did not already pass on, so the app applies it itself (DA10).
    EventsDeliveryRetry { delivery_id: DeliveryId },
    /// The events service's `delivery drop <delivery>`: stops a delivery that waits to be tried or will try again (its
    /// 0.32.0; one being sent is refused), or deletes a failed one's kept message. A tightening, applied at once; the
    /// screen asks first.
    EventsDeliveryDrop { delivery_id: DeliveryId },
    /// The events service's `delivery resend <delivery>` (0.37.0, screens rework §8): sends again, once, a webhook
    /// delivery that gave up. It is the person's own act, through its own command, `delivery_resend`, behind macOS's
    /// prompt: the CLI takes it only from the attested app (or an interactive terminal, where the person types its short
    /// id), refuses an agent's shell and its MCP server, and on Windows and Linux sends the person to their terminal; the
    /// event service trusts the CLI's check. It is given `APP_APPROVAL_TIMEOUT`, as the origin check can take two minutes on a busy Mac.
    EventsDeliveryResend { delivery_id: DeliveryId },
    /// The events service's `provider list` (0.32.0): whether TypeSafe and OpenRouter each have a key, and never a key.
    /// Read-only; it takes no argument.
    ProviderList {},
    /// The events service's `judge routes` (0.37.0): the models and routes a hosted judge can use, from its one table.
    /// Read-only, and it takes no argument.
    JudgeRoutes {},
    /// The events service's `judge local-status --url <url> --model <name>` (0.37.0): whether a local model server
    /// answers at a loopback address, its version, and whether it has the model. A read that sends no message, and the
    /// address and the model are closed by the same words `JudgeSetup` takes.
    JudgeLocalStatus { url: LoopbackUrl, model: LocalModel },
    /// The events service's `judge local-pull --url <url> --model <name>` (0.37.0, screens rework §9): gets a model onto
    /// the person's own local model server, as `ollama pull` does, at a loopback address and a model `JudgeSetup`'s own
    /// words close. It runs only as a streaming call (`cli_stream`): each step reaches the window as a `progress` frame,
    /// and Stop ends it. It sends only the model's name, and nothing the server says reaches a frame but closed words.
    JudgeLocalPull { url: LoopbackUrl, model: LocalModel },
    /// The events service's `provider key remove <provider>` (0.32.0): takes the person's key away, and the copy its
    /// Jev judges hold. Setting a key is never a call: the key goes to `provider_key_set`, which hands it to the CLI on
    /// stdin, so no word of it is ever a `Call`'s.
    ProviderKeyRemove { provider: KeyProvider },
    /// The events service's `judge setup typesafe --provider <provider>`, or `judge setup local-endpoint --url <url>
    /// [--model <name>]` (0.32.0, owner decision 2026-10-26): the person's own setup, which turns the kind on and
    /// approves its enablements as their act. Jev names its provider, whose stored key it uses; a local model server
    /// names its loopback URL. No other combination builds.
    JudgeSetup {
        judge_kind: EndpointJudgeKind,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        provider: Option<AiProvider>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        route: Option<JudgeRouteId>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        url: Option<LoopbackUrl>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        model: Option<LocalModel>,
    },
    /// Core `channels` (0.32.0's Connections, spec 2026-10-26-owner-feedback-0320 §3.3): every declared server, where it
    /// is installed, each client entry that starts it, and the client configs core could not read. Read-only, and it
    /// never returns an entry's `env`. It takes no argument.
    Channels {},
    /// Core `mcp install --client <client> --server <server>` (0.32.0's Connections): registers one server with one app,
    /// or from core 0.34.0 several, `--server <a,b,c>`, in one approval (`McpServers`). It prepares a change: core
    /// answers with its preview, and the person approves it (DA10). Every word is closed (`connections`), and nothing
    /// else rides along.
    McpInstall {
        client: McpClient,
        server: McpServers,
    },
    /// Core `mcp uninstall --client <client> --server <server>` (0.32.0): takes one server away from one app. It gives an
    /// agent nothing, a tightening, which core applies at once.
    McpUninstall {
        client: McpClient,
        server: McpServer,
    },
    /// Core `mcp install --client <client> --server <server> --app-approval <id>` (0.32.0, spec §3.3 and §5 question 3):
    /// the person approved, in the app, the install the app prepared with `McpInstall` — core approves that change
    /// through the app channel and applies it. Only an approval `cli` recorded for an equal `McpInstall` is answered
    /// (`connections::run_app_approval`), once.
    McpInstallApproved {
        client: McpClient,
        server: McpServers,
        approval_id: ApprovalId,
    },
    /// Core `update --check` (0.34.0's Connections): what is behind npm's latest release on this machine — each entry,
    /// runtime and global package — by the yardstick `update` itself uses. A read; it takes no argument.
    UpdateCheck {},
    /// Core `update` (0.34.0's Bring everything up to date): prepares a change, whose preview the person approves in
    /// the app (`UpdateApproved`), or in Terminal where nothing attests the app. With `noBackup` (0.37.0, design
    /// 2026-11-20-backups-before-updates §3) it is `update --no-backup`, Update without a backup after one failed: core
    /// takes the person's own origin for it, the app by its running code.
    Update {
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        no_backup: bool,
    },
    /// Core `update --app-approval <id> [--no-backup]` (0.34.0): the person approved, in the app, the update the app
    /// prepared with `Update`, with the same `noBackup`. Only an approval `cli` recorded for that very `Update` is
    /// answered (`connections::run_app_approval`), once.
    UpdateApproved {
        approval_id: ApprovalId,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        no_backup: bool,
    },
    /// The events service's `messages list --since <ms> [--before <ms|cursor>] [--limit <n>]` (0.32.0, spec §3.6): the
    /// events it observed in the window, newest first, with each rule's decision, each delivery and the queue item. The
    /// person's read, refused inside an MCP server; every argument is a checked number or the cursor the last page
    /// gave, and a page ends after its window starts.
    EventsMessagesList {
        since: EpochMs,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        before: Option<PageBefore>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        limit: Option<MessagesLimit>,
    },
    /// The events service's `message show <eventId>` (0.32.0): one event's entry, with its queue item's full history.
    EventsMessageShow { event_id: EventId },
    /// The events service's `targets list` (0.33.0's rule editor): every target version's id, version and digest, so a
    /// changed target is given the next version. Content-free and read-only.
    EventsTargetsList {},
    /// The events service's `target add - [--workspace <word>]` (0.33.0): a new target the rule editor needs, its
    /// document on stdin. A target version is inert until a rule the person approves names it. From 0.37.0 it says the
    /// workspace it belongs to (workspaces design WS19): left out, the event service takes the only one there is.
    EventsTargetAdd {
        document: TargetDocument,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tenant: Option<TenantWord>,
    },
    /// The events service's `target update -` (0.33.0): a target's next version, its document on stdin, as `target
    /// add` takes one.
    EventsTargetUpdate { document: TargetDocument },
    /// The events service's `rule create -` (0.33.0, design §3.1): a new rule the person wrote in the app, its document
    /// on stdin. A version is inert until the person approves it.
    EventsRuleCreate { document: RuleDocument },
    /// The events service's `rule update -` (0.33.0): a rule's next version, its document on stdin. The version that
    /// runs keeps running until the person approves this one.
    EventsRuleUpdate { document: RuleDocument },
    /// The events service's `rule enable <rule> <version>` (0.33.0): prepares that version's activation, the D2
    /// approval the person answers in the app. Rust records the approval it comes back with, and its digest, as the
    /// app's own (`terminal::Prepared`): only that one `eventsRuleApprove` answers, and the preview's Cancel revokes.
    EventsRuleEnable {
        rule_id: RuleId,
        version: RuleVersion,
    },
    /// The events service's `approval view <approval> --digest <digest>` (0.33.0): the activation's own preview, for
    /// the review the person reads. Its challenges are taken out before the window sees it (`rule_editor`).
    EventsApprovalView {
        approval_id: ApprovalId,
        digest: Digest,
    },
    /// The events service's `rule approve <approval> --digest <digest>` (0.33.0, design §3.1): the person pressed
    /// Approve in the app, after the preview of exactly this digest. Only an approval `eventsRuleEnable` recorded for
    /// this digest is answered (`connections::run_app_approval`), once; the CLI refuses an agent and, on macOS, a
    /// process the app did not start.
    EventsRuleApprove {
        approval_id: ApprovalId,
        digest: Digest,
    },
    /// The events service's `workflow check -` (0.36.0, plan I7): a workflow's problems — its graph, its steps, its
    /// events — for the document on stdin, checked and written nowhere.
    EventsRuleCheck { document: RuleDocument },
    /// The events service's `workflow show <workflow> --version <n>` (0.36.0): that one version, as a run of it draws
    /// its graph. Content-free and read-only.
    EventsRuleShowVersion {
        rule_id: RuleId,
        version: RuleVersion,
    },
    /// The events service's `workflow test - <example> [--outcome <step>=<word>]…` (0.36.0, spec §7.7): the workflow on
    /// stdin tried against a catalogue example, each step answering with the outcome named for it, or its first. It
    /// does no I/O, and every effect is "would".
    EventsRuleTestFlow {
        document: RuleDocument,
        example: CatalogueExample,
        outcomes: StepOutcomes,
    },
    /// The events service's `runs list [--workflow <workflow>] [--state <state>]` (0.36.0): the runs, newest first,
    /// content-free. The person's read, refused inside an MCP server and to an agent's shell.
    EventsRunsList {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        rule_id: Option<RuleId>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        state: Option<RunState>,
    },
    /// The events service's `runs show <run>` (0.36.0): one run, its path, its steps and the events it raised.
    EventsRunShow { run_id: RunId },
    /// The events service's `runs cancel <run> [--interrupt]` (0.36.0, spec §7.6): ends a run at once, a tightening the
    /// app applies itself (DA10), once the person confirms; a session's turn is interrupted only with `interrupt`.
    EventsRunCancel { run_id: RunId, interrupt: bool },
    /// The events service's `projects list` (0.36.0, spec §8.1): the person's projects, their folders, profiles and
    /// hints. The person's read. It takes no argument.
    EventsProjectsList {},
    /// Core `activity transcript <session>` (screens rework design 2026-11-16 §10): the last lines of the session's own
    /// transcript on this Mac, read from a path core derives from what it recorded — never one the window names — every
    /// text enveloped, for the screen only. The person's read; the session is a checked activity key.
    ActivityTranscript { session: SessionKey },
    /// The events service's `sessions list` (screens rework design 2026-11-16 §10): the person's Claude Stream relay
    /// sessions, each one's state, folder and own session id, so Active work finds the one that has the work. The
    /// person's read, for the screen only. It takes no argument.
    EventsSessionsList {},
    /// The events service's `session events <session>` (§10): one relay session as it stands and its latest turn's last
    /// activities, every text enveloped, read for the screen and stored nowhere. The person's read; the session is a
    /// checked `sess_` id.
    EventsSessionEvents { session: RelaySessionId },
    /// The events service's `sessions started` (native sessions design 2026-11-21 §10): the sessions Agent Comms started,
    /// newest first, each one's workflow, worktree, mode, how it stands and what its last turn came to, content-free. The
    /// person's read, for Active work. It takes no argument.
    EventsSessionsStarted {},
    /// The events service's `session show <id>` of a session Agent Comms started (§10): its record, its turns, what its
    /// last turn changed and was refused, its summary and its transcript's last lines, every text enveloped, read for the
    /// screen and stored nowhere. The person's read; the session is the UUID Agent Comms picked, checked.
    EventsSessionShow { session: ClaudeSessionId },
    /// The events service's `session stop <id>` (§6.2): ends the turn a started session runs. A tightening, at once.
    EventsSessionStop { session: ClaudeSessionId },
    /// The events service's `session summary <release|drop> <run> <step>` (§5.3): a held summary sent on as it is, or
    /// empty. Dropping takes away, so it runs at once; releasing is one of the person's acts (`app_approvals::act`), run
    /// on a Mac only after macOS confirms the device's owner, never as a `cli` call. The run and the step are checked.
    EventsSessionSummary {
        answer: SummaryAnswer,
        run_id: RunId,
        step_id: StepId,
    },
    /// The events service's `project show <project>` (0.36.0).
    EventsProjectShow { project_id: ProjectId },
    /// The events service's `project add - [--workspace <word>]` (0.36.0): a project the person added, its document on
    /// stdin. From 0.37.0 it says the workspace it belongs to (workspaces design WS19, WS33).
    EventsProjectAdd {
        document: ProjectDocument,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tenant: Option<TenantWord>,
    },
    /// The events service's `project update -` (0.36.0): a project's folders, profile or hints, its document on stdin.
    EventsProjectUpdate { document: ProjectDocument },
    /// The events service's `project remove <project>` (0.36.0): the screen asks first.
    EventsProjectRemove { project_id: ProjectId },
    /// The events service's `project scan [--root <folder>]…` (0.36.0, spec §8.1): the checkouts found on this Mac,
    /// grouped by repository. It reads folders and runs git, so it has as long as a doctor's.
    EventsProjectScan { roots: ScanRoots },
    /// The events service's `project folder <path> --workspace <word>` (0.37.0, workspaces design WS33): what a folder
    /// is to a workspace, and so what the step and Approve offer. The person's read: it names projects and workspaces.
    EventsProjectFolder {
        path: FolderPath,
        tenant: TenantWord,
    },
    /// The events service's `project uses <project>` (0.37.0, WS24): the active workflows that stop if it moves.
    EventsProjectUses { project_id: ProjectId },
    /// The events service's `project update - --workspace <word>` (0.37.0, WS24): a project moved to another workspace,
    /// at once, once the person has seen what stops. Its document on stdin is `{ projectId }` alone, which Rust writes.
    EventsProjectMove {
        project_id: ProjectId,
        tenant: TenantWord,
    },
    /// The events service's `workflow describe --provider <provider>` (0.36.0, spec §11.4): a draft of the workflow the
    /// person's words describe, from what is on stdin, written nowhere. The person's, refused inside an MCP server and to
    /// an agent's shell.
    EventsWorkflowDescribe {
        request: DescribeRequest,
        provider: DescribeProvider,
        /// The workspace this draft is for (workspaces design WS13): `--tenant <word>`. Left out, the CLI takes the one
        /// its accounts are in, and refuses accounts in two.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tenant: Option<TenantWord>,
    },
    /// The events service's `workflow describe --forget <session>` (0.37.0 round 4, security review L7): one Describe it
    /// conversation, and what its agent read, removed from Claude's history on this Mac, for the describe folder alone.
    /// The person's, refused inside an MCP server and to an agent's shell; the id is a canonical UUID or nothing runs.
    EventsWorkflowDescribeForget { session: ClaudeSessionId },
    // 0.37.0 round 3 (design 2026-10-29-describe-test-bench §2.4, §3.5, §4.3): test cases, real examples and a simpler
    // version (`bench`). Cases and examples are the person's, refused inside an MCP server and to an agent's shell.
    /// The events service's `workflow cases list <workflow>`: the workflow's cases, each with its last result.
    EventsWorkflowCasesList { rule_id: RuleId },
    /// The events service's `workflow cases show <case>`.
    EventsWorkflowCaseShow { case_id: CaseId },
    /// The events service's `workflow cases add <workflow> -`: a case, on stdin.
    EventsWorkflowCaseAdd { rule_id: RuleId, input: CaseInput },
    /// The events service's `workflow cases update <case> -`: a case's fields, on stdin.
    EventsWorkflowCaseUpdate { case_id: CaseId, input: CaseInput },
    /// The events service's `workflow cases remove <case>`: the screen asks first.
    EventsWorkflowCaseRemove { case_id: CaseId },
    /// The events service's `workflow cases forget-real <workflow>`: every case copied from a real message goes.
    EventsWorkflowCasesForgetReal { rule_id: RuleId },
    /// The events service's `workflow cases run - [--workflow <workflow>]`: cases run with nothing sent, the request
    /// on stdin; no workflow for cases given inline on a document given.
    EventsWorkflowCasesRun {
        rule_id: Option<RuleId>,
        request: CasesRunRequest,
    },
    /// The events service's `workflow examples -`: real examples, the request on stdin.
    EventsWorkflowExamples { request: ExamplesRequest },
    /// The events service's `workflow simplify -`: a simpler version of the document on stdin. Content-free.
    EventsWorkflowSimplify { document: RuleDocument },
    /// Gmail's own `search --inbox <inbox> --messages --limit <n> -- <words>`, read-only, for real examples.
    GmailSearch {
        inbox: AccountName,
        query: SearchText,
        limit: GmailSearchLimit,
    },
    /// Slack's own `search --workspace <workspace> --limit <n> -- <words>`, read-only, for real examples.
    SlackSearch {
        workspace: AccountName,
        query: SearchText,
        limit: SlackSearchLimit,
    },
    /// Slack's own `people --workspace <workspace> --ids <id,…>` (0.37.0, owner feedback 2026-11-06), read-only: the
    /// names Slack gives the people a workflow names by id, so Workflows says them without Search keeping a message.
    SlackPeople {
        workspace: AccountName,
        ids: SlackUserIds,
    },
    /// Gmail's `inbox add|reauth <account> --start` or Slack's `workspace add|reauth <account> --start --no-browser
    /// [--mode read|send]` (0.37.0, screens rework §9, `sign_in`): a sign-in the app runs itself, which returns its link
    /// and flow id. One that widens what the account may do comes back with its preview; the person approves it in the
    /// app, and the same start goes again with `appApproval`, only for the approval the app prepared for it, once. A
    /// Slack own app's (0.37.0, DA18): its Client ID (`--client-id`, adding only, with its port), its loopback port
    /// (`--port`), and with `clientSecret` its client secret, which the person typed in the app and which rides on
    /// stdin (`--with-client-secret --secret-stdin`) only through `channel_secret_call`: `cli` refuses that start.
    SignInStart {
        channel: SignInChannel,
        account: AccountName,
        again: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        mode: Option<SlackMode>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        app_approval: Option<ApprovalId>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        client_id: Option<SlackClientId>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        port: Option<LoopbackPort>,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        client_secret: bool,
    },
    /// Resend's `account add <name> --key-stdin [--mode read|send] [--send chat|confirm|never] [--domain d]
    /// [--app-approval id]` (0.37.0, DA18, `account_changes::resend_add_words`): the key the person typed in Add an
    /// account rides on stdin, only through `channel_secret_call`, as a Linear key does through `linear_key_call`; `cli`
    /// refuses it. Adding the account is a change the app prepares, approved in the app with `appApproval`, the key typed
    /// again for that run.
    ResendAccountAdd {
        account: AccountName,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        mode: Option<SlackMode>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        send: Option<SendPolicy>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        domain: Option<ResendDomain>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        app_approval: Option<ApprovalId>,
    },
    /// Gmail's `inbox add|reauth <account> --finish <flow> --wait 60` or Slack's `workspace add|reauth <account> --finish
    /// <flow> --wait 60` (0.37.0, `sign_in`): waits a minute for the browser; still waiting is the channel's
    /// `APPROVAL_PENDING`, and the app asks again until the flow ends.
    SignInFinish {
        channel: SignInChannel,
        account: AccountName,
        again: bool,
        flow_id: FlowId,
    },
    /// Slack's `channels --workspace <account> --ids <C…,D…>` (0.37.0, screens rework §9): the names Slack gives the
    /// conversations the app would otherwise show as raw ids, each read with `conversations.info`, the package's own
    /// read, and kept nowhere. Read-only; a direct message comes back with whose it is, for `slackPeople` to name.
    SlackChannels {
        workspace: AccountName,
        ids: SlackChannelIds,
    },
    /// Slack's own `channels --workspace <account> --limit 200` (0.37.0, screens rework, board `projects.html` Routing):
    /// the conversations this account is in, read-only, so a project's Slack hints are picked by name rather than typed
    /// as ids, and kept nowhere. Nothing else rides along: no `--all`, no `--ids`.
    SlackChannelList { workspace: AccountName },
    /// Gmail's own `read <message> --inbox <inbox>` (0.37.0, owner feedback 2026-11-11), read-only: one message that
    /// nothing kept the sender of, read for Messages to show on the person's screen and kept nowhere. What its sender
    /// wrote comes back through the CLI's sanitiser, inside its untrusted-content envelope.
    GmailRead {
        inbox: AccountName,
        message: GmailMessageId,
    },
    /// Slack's own `thread <channel> <ts> --workspace <workspace> --limit <n>` (0.37.0, owner feedback 2026-11-11),
    /// read-only: one message by `<channel>/<ts>`, shown as Gmail's `read` is. `--limit 1` gives one at the top of a
    /// conversation; a reply's ts names its whole thread, so the app reads it wider, at most one page.
    SlackThread {
        workspace: AccountName,
        message: SlackMessageId,
        limit: SlackThreadLimit,
    },
    /// Gmail's own `people --inbox <inbox> --since <span> [--cursor <cursor>] [--limit <n>]` (0.37.0, discover people
    /// design 2026-11-20 §3): one batch of who a mailbox writes with, from the threads the person wrote in. The person's
    /// read, refused to an agent; every argument is a checked word, a closed span or a number.
    MailPeople {
        inbox: AccountName,
        since: PeopleSpan,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cursor: Option<PeopleCursor>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        limit: Option<PeopleLimit>,
    },
    /// Slack's own `conversation-people --workspace <workspace> --since <span> [--cursor <cursor>] [--limit <n>]`
    /// (0.37.0, §3): one batch of who the person talks with, in their conversations that had a message lately, with an
    /// email where Slack gives one. The person's read, as Gmail's `people` is.
    SlackConversationPeople {
        workspace: AccountName,
        since: PeopleSpan,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cursor: Option<PeopleCursor>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        limit: Option<PeopleLimit>,
    },
    /// The events service's `linear people <connection> --since <span> [--cursor <cursor>]` (0.37.0, §3): one batch of
    /// who a Linear connection's workspace holds, and who is on issues updated lately. The person's read.
    LinearPeople {
        connection: LinearConnectionId,
        since: PeopleSpan,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cursor: Option<PeopleCursor>,
    },
    /// Core `activity people --workspace <word> --since <span>` (0.37.0, §3): who the workspace's agent sessions wrote to
    /// and read from, by handle and count, never a message's text. The person's read, refused to an agent.
    ActivityPeople {
        workspace: TenantWord,
        since: PeopleSpan,
    },
    /// The events service's `people match -` (0.37.0, §6): which of the rows Discover people found are probably one
    /// person, asked once of the workspace's Analyse account, or the one picked under Run on, with no tools. It writes
    /// nothing. The request rides on stdin as compact JSON, checked whole here first (`PeopleMatchRequest`).
    PeopleMatch { request: PeopleMatchRequest },
    /// Slack's own `manifest --workspace <workspace> --mode read|send` (0.37.0, §4): the Slack app a connected workspace
    /// uses, as a manifest the person pastes on the app's own page, asking for emails too. Read-only; never `agent`.
    SlackManifest {
        workspace: AccountName,
        mode: SlackMode,
    },
    /// Slack's own `your-threads --workspace <workspace> --since <span> [--cursor <cursor>] [--limit <n>]` (0.37.0,
    /// discover workflows design 2026-11-22 §4): one batch of the messages the person wrote, newest first, and what each
    /// answered. The person's read, refused to an agent; every argument a checked word, a closed span or a number.
    SlackYourThreads {
        workspace: AccountName,
        since: PeopleSpan,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cursor: Option<PeopleCursor>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        limit: Option<YourThreadsLimit>,
    },
    /// Gmail's own `your-threads --inbox <inbox> --since <span> [--cursor <cursor>] [--limit <n>]` (0.37.0, §4): one
    /// batch of the threads the person wrote in, each message of theirs with the one before it. The person's read.
    MailYourThreads {
        inbox: AccountName,
        since: PeopleSpan,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cursor: Option<PeopleCursor>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        limit: Option<PeopleLimit>,
    },
    /// Core `activity writes --workspace <word> --since <span>` (0.37.0, §4): what the workspace's agent sessions did
    /// with its messages, content-free. The person's read, refused to an agent.
    ActivityWrites {
        workspace: TenantWord,
        since: PeopleSpan,
    },
    /// The events service's `workflow discover -` (0.37.0, §5): what came again and again in one group, asked once of
    /// the workspace's Analyse account, or the one picked under Run on, with no tools. The request rides on stdin as
    /// compact JSON, checked whole here first (`WorkflowDiscoverRequest`).
    WorkflowDiscover { request: WorkflowDiscoverRequest },
    /// The events service's `workflow discover writeup -` (0.37.0, hand-over design §4): what was seen in the one finding
    /// the person picked, asked once more of the AI account that found it, with no tools. The finding rides on stdin as
    /// compact JSON, checked whole here first (`WorkflowWriteupRequest`).
    WorkflowDiscoverWriteup { request: WorkflowWriteupRequest },
    /// The events service's `workflow findings list --workspace <word>` (0.37.0, kept findings design 2026-11-23 §11,
    /// §12): the workspace's kept findings, a row each, no example. The person's read, refused to an agent.
    WorkflowFindingsList { workspace: TenantWord },
    /// The events service's `workflow finding show <id> --workspace <word>` (0.37.0, §8): one kept finding for its page,
    /// with its examples; it clears the finding's mark.
    WorkflowFindingShow {
        workspace: TenantWord,
        id: KeptFindingId,
    },
    /// The events service's `workflow finding writeup <id> --workspace <word> [--provider <p>]` (0.37.0, §8): What was
    /// seen, written once from the kept messages by the AI account that found it, or the one named, and kept.
    WorkflowFindingWriteup {
        workspace: TenantWord,
        id: KeptFindingId,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        provider: Option<AnalyseProvider>,
    },
    /// The events service's `workflow finding remove <id> --workspace <word>` (0.37.0, §6): Not useful. The finding goes
    /// at once, and for good once its Undo has passed.
    WorkflowFindingRemove {
        workspace: TenantWord,
        id: KeptFindingId,
    },
    /// The events service's `workflow finding restore <id> --workspace <word>` (0.37.0, §6): Not useful's Undo.
    WorkflowFindingRestore {
        workspace: TenantWord,
        id: KeptFindingId,
    },
    /// The events service's `workflow finding made <id> --rule <ruleId> --workspace <word>` (0.37.0, §9): the workflow
    /// made from a kept finding was first saved, so it leaves the list.
    WorkflowFindingMade {
        workspace: TenantWord,
        id: KeptFindingId,
        rule_id: RuleId,
    },
    /// The events service's `workflow find -` (0.37.0, §7): the list head's find over the workspace's workflows and kept
    /// findings, by meaning where the local model answers. The workspace and the words ride on stdin, never in argv.
    WorkflowFind {
        workspace: TenantWord,
        words: FindWords,
    },
    /// The events service's `workflow-events list` (0.36.0, spec W25): the step event catalogue. Content-free; it takes
    /// no argument.
    EventsWorkflowEventsList {},
    /// The events service's `subscribers list`: each subscriber version, and since 0.36.0 its kind, what it receives,
    /// its state, its listener or address and its backlog. It takes no argument.
    EventsSubscribersList {},
    /// The events service's `subscriber add - [--workspace <word>]` (0.36.0): a new subscriber, its document on stdin. A
    /// version with events is inert until the person approves it. From 0.37.0 it says the workspace it belongs to.
    EventsSubscriberAdd {
        document: SubscriberDocument,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tenant: Option<TenantWord>,
    },
    /// The events service's `subscriber update -` (0.36.0): a subscriber's next version, its document on stdin.
    EventsSubscriberUpdate { document: SubscriberDocument },
    /// The events service's `subscriber remove <subscriber>`: revokes every version at once, a tightening the app applies
    /// itself (DA10); the screen asks first.
    EventsSubscriberRemove { subscriber_id: SubscriberId },
    /// The events service's `subscriber enable <subscriber> <version>` (0.36.0, spec W29): prepares that version's
    /// subscription, which the person approves in the app. Rust records the approval it comes back with, and its digest,
    /// as the app's own (`terminal::Prepared`): only that one `eventsSubscriberApprove` answers it.
    EventsSubscriberEnable {
        subscriber_id: SubscriberId,
        version: RuleVersion,
    },
    /// The events service's `subscriber approve <approval> --digest <digest>` (0.36.0): the person pressed Approve in the
    /// app, after the preview of exactly this digest. Only an approval `eventsSubscriberEnable` recorded for this digest
    /// is answered (`connections::run_app_approval`), once; the CLI refuses an agent and, on macOS, a process the app did
    /// not start.
    EventsSubscriberApprove {
        approval_id: ApprovalId,
        digest: Digest,
    },
    /// The events service's `enable-all` (0.34.0 design B4, Events → Service → Switch on…): prepares the standing
    /// approval that starts collection, and approves nothing. Rust records the approval it comes back with, and its
    /// digest, as the app's own (`terminal::Prepared`): only that one `eventsCollectionApprove` answers it, `approve
    /// <approval-id>` opens for it at a terminal, and the preview's Cancel revokes it. It takes no argument.
    EventsEnableAll {},
    /// The events service's `collection approve <approval> --digest <digest>` (0.34.0 design B4): the person pressed
    /// Approve in the app, after the preview of exactly this digest, and the event service switches collection on. Only
    /// an approval `eventsEnableAll` recorded for this digest is answered (`connections::run_app_approval`), once; the
    /// CLI refuses an agent and, on macOS, a process the app did not start.
    EventsCollectionApprove {
        approval_id: ApprovalId,
        digest: Digest,
    },
    /// The events service's `disable-all` (0.34.0 design B4, Events → Service → Switch off): switches collection off at
    /// once. It takes away and gives nothing, a tightening, so the app applies it itself (DA10), once the person
    /// confirms; its answer's `said` is what it did, in plain words. It takes no argument.
    EventsDisableAll {},
    /// The events service's `rule analyse <rule> [--draft -] [--provider <claude|codex|openrouter|anthropic>]` (0.33.0,
    /// design §3.3): suggestions for a rule, or for the unsaved draft on stdin, its model on what the person picked.
    /// The person's read, refused inside an MCP server and to an agent's shell; it applies nothing.
    EventsRuleAnalyse {
        rule_id: RuleId,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        draft: Option<RuleDocument>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        provider: Option<AnalyseProvider>,
        /// The workspace a draft with no accounts yet is for (workspaces design WS13): `--tenant <word>`.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tenant: Option<TenantWord>,
    },
    /// The events service's `integration show <linear|agent-sessions> [--team <team>]` (0.33.0, design §3.4, §3.5):
    /// whether Linear is connected, the workspace and teams its key sees, and with a team that team's labels; or the
    /// relay the agent-session target reaches and how it answers. Never a key or a token. Only Linear takes a team, or
    /// a connection (workspaces design §12): then it is what that one connection's key sees.
    IntegrationShow {
        integration: Integration,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        team: Option<LinearTeam>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        connection: Option<LinearConnectionId>,
    },
    /// The events service's `integration set agent-sessions --relay-home <default|folder>` (0.33.0, design §3.5): where
    /// the agent-session target finds the person's relay, the person's own setting (refused to an agent and, on macOS,
    /// to a process the app did not start). The token in that folder is never a call's.
    IntegrationSetAgentSessions { relay_home: RelayHomeSetting },
    /// The events service's `integration set agent-sessions --allow-folder <folder>` (0.37.0, workspaces design WS38):
    /// Allow this folder, one more of the person's folders a session may work in, where the relay says none of its own.
    /// The person's, refused to an agent and, on macOS, to a process the app did not start.
    IntegrationAllowFolder { folder: FolderPath },
    /// The events service's `integration folders-ticket agent-sessions` (0.37.0, discover-projects design 2026-11-18 §7.2
    /// and its security reviews): a short-lived ticket for Claude Stream's link to add working folders, with that link
    /// (`{ link, ticket, expiresAt }`). Rust keeps the ticket (`links::FOLDERS_TICKETS`) for `open_working_folders_link`,
    /// which takes it once, and the window gets the answer without it. The person's, refused to an agent and, on macOS,
    /// to a process the app did not start. Nothing logs the ticket.
    IntegrationFoldersTicket {},
    /// The events service's `integration set agent-sessions --start-sessions on` (0.37.0, native sessions design §7.9):
    /// workflows may start Claude Code sessions, a loosening and the person's alone. One of the person's acts: on a Mac
    /// only through its own command (`sessions_on`), once macOS confirms the device's owner (`app_approvals::act_reason`);
    /// elsewhere at a terminal, where the event service refuses the app as unattested.
    IntegrationSessionsOn {},
    /// `integration set agent-sessions --start-sessions off` (§7.9): a tightening, applied at once: every running turn
    /// stops, and no step starts one.
    IntegrationSessionsOff {},
    /// The events service's `judge show <judge> [--version <n>]` (0.33.0): one judge version's exact canonical document,
    /// its digest and whether it is live, which the rule editor embeds in a rule as the event service will approve it.
    /// Configuration only — a judge's key is a separate secret, never in it — and read-only.
    JudgeShow {
        judge_id: JudgeId,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        version: Option<RuleVersion>,
    },
    /// The events service's `session-queue list` (0.33.0, design §3.5): the matches waiting for a busy agent session,
    /// oldest first — ids and times, content-free. The person's read, refused inside an MCP server. No argument.
    SessionQueueList {},
    /// The events service's `session-queue drop <delivery>` (0.33.0): drops one waiting match — its delivery is
    /// cancelled and what it held purged — a tightening the app applies itself (DA10), once the person confirms.
    SessionQueueDrop { delivery_id: DeliveryId },
    /// Core's `activity items --since <ms> [--ids <id,…>]` (0.32.0, spec §3.6): every activity line that names a
    /// message, grouped by the message's id. The person's read, like `activity show`; the ids are checked ones.
    ActivityItems {
        since: EpochMs,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        ids: Option<ItemIds>,
    },
    /// Core `label word <word> [--app-approval <id>]` (0.34.0's Your agents, `label`): the word after the person's
    /// name. Without `appApproval` it prepares a change — a new word loosens, and core answers with its preview; with
    /// it, the person approved in the app the change the app prepared (`connections::run_app_approval`), once.
    LabelWord {
        word: LabelWord,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        app_approval: Option<ApprovalId>,
    },
    /// Core `label name <name> [--app-approval <id>]` (0.34.0): the person's name, for where a channel has none of its
    /// own. Prepared and approved as `labelWord` is.
    LabelName {
        name: LabelName,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        app_approval: Option<ApprovalId>,
    },
    /// Core `label rule add <account> [--conversation <id>] [--kinds <kind,…>] --as agent|me [--app-approval <id>]`
    /// (0.34.0): an exception to the tag. `--as me` loosens and is prepared, then approved in the app; `--as agent`
    /// applies at once, and is never given the app's approval.
    LabelRuleAdd {
        account: AccountName,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        conversation: Option<ConversationId>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        kinds: Option<LabelKinds>,
        #[serde(rename = "as")]
        identity: LabelIdentity,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        app_approval: Option<ApprovalId>,
    },
    /// Core `label rule remove <account> [--conversation <id>] [--kinds <kind,…>] --as agent|me [--app-approval <id>]`
    /// (0.34.0): an exception taken away, as it is listed. Taking away a `me` rule applies at once; an `agent` rule is
    /// prepared, then approved in the app.
    LabelRuleRemove {
        account: AccountName,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        conversation: Option<ConversationId>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        kinds: Option<LabelKinds>,
        #[serde(rename = "as")]
        identity: LabelIdentity,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        app_approval: Option<ApprovalId>,
    },
    /// Core `label --icon <emoji|none> [--app-approval <id>]` (0.37.0, How agents sign; design 2026-10-15-agent-label
    /// L7): one emoji that leads the label on every channel, or `none`. Without `appApproval` it is prepared — taken
    /// away or changed, it loosens, and core answers with its preview; added where there was none, core applies it at
    /// once — and with it, the person approved in the app the change the app prepared, once.
    LabelIcon {
        icon: LabelIcon,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        app_approval: Option<ApprovalId>,
    },
    /// Core `label --repeat-name on|off --account <account> [--app-approval <id>]` (0.37.0, an account's Look; L8):
    /// whether what an agent posts as the person in a Slack workspace carries their name. `off` loosens and is
    /// prepared, then approved in the app; `on` applies at once. Core refuses a mail account: mail keeps the name.
    LabelRepeatName {
        account: AccountName,
        on: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        app_approval: Option<ApprovalId>,
    },
    /// Core `label show <name|word|icon> on|off|default [--account <account>] [--app-approval <id>]` (0.37.0, How agents
    /// sign's rows; design 2026-10-15-agent-label L9): one part's switch, by default or on one account, where `default`
    /// follows the defaults again (and, for the defaults, is on). The word or the icon switched off loosens, and is
    /// prepared, then approved in the app; a part switched on, and the name either way where it is not the only word,
    /// apply at once.
    LabelShow {
        part: LabelPart,
        to: LabelSwitch,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        account: Option<AccountName>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        app_approval: Option<ApprovalId>,
    },
    /// Core `label name <name> --account <account> [--app-approval <id>]` (0.37.0, L9): one account's own name, used
    /// there before the channel's own name for the person. Prepared, then approved in the app.
    LabelAccountName {
        account: AccountName,
        name: LabelName,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        app_approval: Option<ApprovalId>,
    },
    /// Core `label word <word> --account <account> [--app-approval <id>]` (0.37.0, L9): one account's own word. Prepared,
    /// then approved in the app.
    LabelAccountWord {
        account: AccountName,
        word: LabelWord,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        app_approval: Option<ApprovalId>,
    },
    /// Core `label --icon <emoji> --account <account> [--app-approval <id>]` (0.37.0, L9): one account's own icon, one
    /// emoji. Where it had none of its own and nothing led its label, core applies it at once; otherwise it is prepared,
    /// then approved in the app.
    LabelAccountIcon {
        account: AccountName,
        icon: AccountIcon,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        app_approval: Option<ApprovalId>,
    },
    /// Core `label name --clear | word default | --icon default` with `--account <account> [--app-approval <id>]`
    /// (0.37.0, L9): one part of one account back to the defaults' value. Judged by what it then shows.
    LabelAccountDefault {
        account: AccountName,
        part: LabelPart,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        app_approval: Option<ApprovalId>,
    },
    /// Core `label show reset --account <account> [--app-approval <id>]` (0.37.0, L9): one account back to the defaults,
    /// every switch and value of its own. Judged by what it then shows.
    LabelReset {
        account: AccountName,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        app_approval: Option<ApprovalId>,
    },
    /// Core `label custom <account>` (0.37.0, L9, 2026-11-18): one account given a label of its own — an empty record
    /// that follows the defaults until it is changed. Nothing that goes out changes, so core applies it at once and it
    /// takes no approval; `LabelReset` takes it away.
    LabelCustom { account: AccountName },
    /// Core `label apply <change>… [--app-approval <id>]` (0.37.0, How agents sign's draft; label design L10): every
    /// change the person made on the screen, applied as one. Without `appApproval` it prepares: core applies at once what
    /// only adds and answers with one preview for the rest, or applies it all where nothing waits. With it, the person
    /// approved in the app the batch the app prepared (`terminal::Prepared`), once, after one macOS prompt.
    LabelApply {
        changes: label::LabelBatch,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        app_approval: Option<ApprovalId>,
    },
    /// Core `label apply <change>… --dry-run` (0.37.0, L10): what the batch would do — each change in core's words and
    /// whether it waits — writing nothing. The review's read, before Approve.
    LabelApplyPreview { changes: label::LabelBatch },
    /// Core `takes list --since <since>` (0.35.0, design 2026-10-26-taking-messages §5, `taking`): every take record —
    /// who has each message, each holder's folder and client, each line of its history, notes enveloped. The person's
    /// read, refused inside an MCP server's process; the range is a closed word.
    TakesList { since: ActivitySince },
    /// Core `takes release <account> <message>` (0.35.0, Take back): ends whoever has the message, at once. It moves
    /// only the person's own coordination, so the app applies it itself (DA10).
    TakesRelease {
        account: AccountName,
        message: ItemId,
    },
    /// Core `takes give <account> <message> --window <id>` (0.35.0, Give to…): offers the message to one agent window
    /// for 15 minutes, which must still take it. Applied as Take back is; the window is a checked id.
    TakesGive {
        account: AccountName,
        message: ItemId,
        window: WindowId,
    },
    /// Core `takes keep <account> <message>` (0.35.0, I'll handle it): the person has the message, and every session is
    /// refused it until they release it. Applied as Take back is.
    TakesKeep {
        account: AccountName,
        message: ItemId,
    },
    /// Core `taking` (0.35.0): each account's taking settings. Read-only; it takes no argument.
    Taking {},
    /// Core `taking <account> <option> <word> [--app-approval <id>]` (0.35.0): one change to one account's settings.
    /// Letting sessions act without taking, a 👀 on taking, a longer wait and no reminder loosen: without `appApproval`
    /// core answers with their preview; with it, the person approved in the app the change the app prepared
    /// (`connections::run_app_approval`), once. Every other change applies at once, and is refused with an approval
    /// (`taking::change_words`).
    TakingChange {
        account: AccountName,
        change: TakingSetting,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        app_approval: Option<ApprovalId>,
    },
    /// Core `search status` (0.35.0, design 2026-10-26-local-search §8, `search`): on or off, the accounts, what is
    /// kept by count and size and for how long, the local model's state, backups and disk encryption. Content-free.
    SearchStatus {},
    /// Core `search query [--person <id>] [--account <name>]… [--channel gmail|slack] [--since <ms>] [--until <ms>]
    /// [--direction in|out|any] [--limit <n>] -- <words>` (0.35.0): what people asked, by words and by meaning, on this
    /// machine. The person's read, refused inside an MCP server and to an agent's shell (S13); the words go last, after
    /// `--`.
    SearchQuery {
        text: SearchText,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        person: Option<PersonId>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        accounts: Option<SearchAccounts>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        channel: Option<SearchChannel>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        since: Option<EpochMs>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        until: Option<EpochMs>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        direction: Option<SearchDirection>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        limit: Option<QueryLimit>,
    },
    /// Core `search people [--since <ms>]` (0.35.0, S5): every person a message is kept from, their handles, the latest
    /// name they gave, how many messages and when they last wrote. The person's read.
    SearchPeople {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        since: Option<EpochMs>,
    },
    /// Core `search person <id> [--since <ms>] [--limit <n>]` (0.35.0): what one person sent, newest first, a line each.
    SearchPerson {
        person_id: PersonId,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        since: Option<EpochMs>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        limit: Option<PersonLimit>,
    },
    /// Core `search show <sourceId>` (0.35.0): one kept message in full, and the replies sent to it.
    SearchShow { source_id: ItemId },
    /// Core `search index [--budget <seconds>]` (0.35.0, S10): keeps what agents read since the last run, makes missing
    /// vectors for the budget, and deletes what is past Activity's days. Upkeep, refused to an agent.
    SearchIndex {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        budget: Option<IndexBudget>,
    },
    /// Core `search rebuild [--budget <seconds>]` (0.35.0): every vector made again from the kept text; the old ones
    /// serve meanwhile.
    SearchRebuild {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        budget: Option<IndexBudget>,
    },
    /// Core `search link <person> <person> [--forget-apart]` (0.35.0, S5): the second person is the first. Only the
    /// person joins people; it is their own data, applied at once. From 0.37.0 core refuses two people kept apart
    /// (`KEPT_APART`); `forgetApart`, sent only once the person said Join them anyway, joins them and forgets the pairs.
    SearchLink {
        person_id: PersonId,
        other_id: PersonId,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        forget_apart: bool,
    },
    /// Core `search unlink <handle>` (0.35.0): an address or a Slack user becomes a person of its own again.
    SearchUnlink { handle: SearchHandle },
    /// Core `search label <person> -- <name>` (0.35.0): the name the person knows someone by.
    SearchLabel {
        person_id: PersonId,
        label: PersonLabel,
    },
    /// Core `search on [--app-approval <id>]` (0.35.0, S1): a loosening. Without `appApproval` it is prepared, and core
    /// answers with its preview; with it, the person approved in the app the change the app prepared, once.
    SearchOn {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        app_approval: Option<ApprovalId>,
    },
    /// Core `search off` (0.35.0): a tightening, applied at once. What is kept stays until its days pass.
    SearchOff {},
    /// Core `search accounts add <account>… [--app-approval <id>]` (0.35.0): a loosening, prepared and approved as
    /// `searchOn` is. From core 0.37.0 it names 1 to 32 accounts, kept together under one approval
    /// (`SEARCH_SEVERAL_ACCOUNTS_VERSION`); before it, one.
    SearchAccountsAdd {
        accounts: KeptAccounts,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        app_approval: Option<ApprovalId>,
    },
    /// Core `search accounts remove <account>` (0.35.0): a tightening, applied at once; what is kept of it is deleted.
    SearchAccountsRemove { account: AccountName },
    /// Core `search model set <address> <model> [--app-approval <id>]` (0.35.0, S9): meaning too, with a model of the
    /// reviewed list that Ollama runs at this machine's loopback address. A loosening, prepared and approved as `searchOn`
    /// is.
    SearchModelSet {
        address: ModelAddress,
        model: SearchModel,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        app_approval: Option<ApprovalId>,
    },
    /// Core `search model none` (0.35.0): words only, applied at once; every vector is dropped.
    SearchModelNone {},
    /// Core `search delete --all --confirm` (0.35.0, §7): everything Search keeps, and its key, deleted at once, once
    /// the person confirms in the app. It takes no argument.
    SearchDeleteAll {},
    /// Core `search fill` (0.37.0, design 2026-11-11-sub-navigation T2): what Fill from the past 30 days would read
    /// again, per account and by count. Reads nothing; refused to an agent. It takes no argument.
    SearchFill {},
    /// Core `search fill --confirm [--limit <n>]` (0.37.0): the person said yes on People, so up to `limit` messages
    /// agents read in the past 30 days are read again, each through its account's own read, and kept as that read is.
    /// Core reads only for a person at a terminal or the attested app; run again, it goes on where it stopped.
    SearchFillRun {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        limit: Option<FillLimit>,
    },
    /// Core `search add - --workspace <word>` (0.37.0, discover people design 2026-11-20 §8): a person kept with
    /// identities no message names yet — a new person, or more for one already kept — with where each was seen, from
    /// Discover people's Add. The person's own act on their own store, applied at once as `search link` is. The request
    /// rides on stdin as compact JSON, checked whole here first (`SearchAddRequest`); the workspace in view is a word,
    /// and core refuses a place that is not that workspace's own (§3).
    SearchAdd {
        workspace: TenantWord,
        request: SearchAddRequest,
    },
    /// Core `search aka <person> [--add=<name> | --remove=<name> | --hide=<name> | --show=<name>]` (0.37.0, §7): the
    /// names someone is also known as, and at most one change to them, the person's own, applied at once.
    SearchAka {
        person_id: PersonId,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        add: Option<PersonLabel>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        remove: Option<PersonLabel>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        hide: Option<PersonLabel>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        show: Option<PersonLabel>,
    },
    /// Core `search apart <handle> <handle> --why <why>`, `search apart --forget <handle> <handle>` or `search apart
    /// --list [--person <id>]` (0.37.0, §5): two handles kept apart, the person's answer to Same person? or a row's
    /// Separate; a pair forgotten; or the pairs listed. One call, each form checked whole as its words are built.
    SearchApart {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        a: Option<SearchHandle>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        b: Option<SearchHandle>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        why: Option<ApartWhy>,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        forget: bool,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        list: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        person: Option<PersonId>,
    },
    /// Core `connection list` (0.35.0, single-server design §11, `mcp_connections`): every MCP connection — its app,
    /// where its entry is, its parts and accounts, whether its entry is there with its key, and when it was last used.
    /// Never a key, nor its hash. It takes no argument.
    ConnectionList {},
    /// Core `connection show <id>` (0.35.0): one connection, and the Agent Comms running for it now, part by part.
    ConnectionShow { connection_id: ConnectionId },
    /// Core `connection add --app <app> --name <name> --parts <parts> [--folder <dir>] [--profile <dir>]
    /// [--app-approval <id>]` (0.35.0): a loosening. Without `appApproval` it is prepared, and core answers with its
    /// preview; with it, the person approved in the app the addition the app prepared (`connections::run_app_approval`),
    /// once. A folder is Claude Code's one project; a profile another Claude profile or Codex home.
    ConnectionAdd {
        app: ConnectionApp,
        name: ConnectionName,
        parts: ConnectionParts,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        folder: Option<ConnectionFolder>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        profile: Option<ConnectionFolder>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        app_approval: Option<ApprovalId>,
    },
    /// Core `connection change <id> --parts <parts> [--app-approval <id>]` (0.35.0): every part it has from now on.
    /// Taking away applies at once; giving more is prepared and approved as `connectionAdd` is.
    ConnectionChange {
        connection_id: ConnectionId,
        parts: ConnectionParts,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        app_approval: Option<ApprovalId>,
    },
    /// Core `connection rename <id> <name>` (0.35.0): gives an agent nothing more, so it applies at once.
    ConnectionRename {
        connection_id: ConnectionId,
        name: ConnectionName,
    },
    /// Core `connection key replace <id>` (0.35.0): a new key, the old one stopping at once; applied at once. A Manual
    /// connection's comes back once, in its snippet, for the person to paste.
    ConnectionKeyReplace { connection_id: ConnectionId },
    /// Core `connection remove <id> [--app-approval <id>]` (0.35.0): a tightening, applied at once; its entry is taken
    /// out of its app, and no record of it is kept. Where its entry shadows a wider one the agents in its folder would
    /// then use (the security review's H1), core answers with a preview instead: prepared and approved as
    /// `connectionAdd` is.
    ConnectionRemove {
        connection_id: ConnectionId,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        app_approval: Option<ApprovalId>,
    },
    /// Core `connection migrate [--client <client>] [--app-approval <id>]` (0.35.0): each app's separate entries moved
    /// into one connection that reaches exactly what they reached. Prepared and approved as `connectionAdd` is.
    ConnectionMigrate {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        client: Option<McpClient>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        app_approval: Option<ApprovalId>,
    },
    /// Core `connection migrate --undo <id> [--app-approval <id>]` (0.35.0): its parts as entries of their own again,
    /// and the connection taken out. Prepared and approved as `connectionAdd` is.
    ConnectionMigrateUndo {
        connection_id: ConnectionId,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        app_approval: Option<ApprovalId>,
    },
    /// Core `workspaces list` (0.37.0, design 2026-11-06-workspaces §12): every workspace, with its accounts.
    TenantsList {},
    /// Core `workspace show <word>` (0.37.0): one workspace, with what belongs to it.
    TenantShow { word: TenantWord },
    /// Core `workspace add <word> [--label <label>]` (0.37.0): an empty workspace reaches nothing, so it applies at once.
    TenantAdd {
        word: TenantWord,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<TenantLabel>,
    },
    /// Core `workspace remove <word>` (0.37.0): applies at once, and core refuses while anything belongs to it.
    TenantRemove { word: TenantWord },
    /// Core `workspace adopt [--dry-run]` (0.37.0, WS30): this Mac moved over to workspaces, the person's, once. The
    /// dry run is its preview, and writes nothing.
    TenantAdopt { dry_run: bool },
    /// Core `workspace label <word> <label>` (0.37.0): what a workspace is called, the person's alone.
    TenantLabel {
        word: TenantWord,
        label: TenantLabel,
    },
    /// Core `workspace move <account> <word> [--app-approval <id>]` (0.37.0, screens rework §4a): an account in no
    /// workspace put into one, for good. Always a change: without `appApproval` it comes back with core's preview, and the
    /// person approves it on the J2 card, where the same words go again with `appApproval`, only for the approval the app
    /// prepared for that account and that workspace, once (`connections::run_app_approval`).
    TenantMove {
        account: AccountName,
        word: TenantWord,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        app_approval: Option<ApprovalId>,
    },
    /// Core `channel install <channel> [--app-approval <id>]` (0.37.0, board `add-account.html`, `#resend-install`): one
    /// channel's verified runtime and its launcher on this Mac, registered with no app. Always a change: without
    /// `appApproval` it comes back with core's preview, and the person approves it on the J2 card, where the same words go
    /// again with `appApproval`, only for the approval the app prepared for that channel, once, and on a Mac only after
    /// macOS confirms the device's owner (`channel_install`).
    ChannelInstall {
        channel: InstallChannel,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        app_approval: Option<ApprovalId>,
    },
    /// Core `account names` (0.37.0, design 2026-11-10-account-names §4): the names the person gave accounts, each with
    /// the identity it was given for. A read.
    AccountNames {},
    /// Core `account name <kind> <id> <label> [--identity <identity>]` (0.37.0): what an account is called on the
    /// person's own screens, the person's alone (A4). It applies at once.
    AccountName {
        account_kind: NamedAccountKind,
        id: NamedAccountId,
        label: AccountLabel,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        identity: Option<AccountIdentity>,
    },
    /// Core `account name <kind> <id> --reset` (0.37.0): the account shown by who it is again. It applies at once.
    AccountNameReset {
        account_kind: NamedAccountKind,
        id: NamedAccountId,
    },
    /// Core `workspace jobs <word> <job> <what it uses|none>` (0.37.0, WS28): what a job runs on here, the person's own.
    /// `value` left out is `none`. What each job may name is checked as its words are built.
    TenantJobs {
        word: TenantWord,
        job: TenantJob,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        value: Option<JobChoice>,
    },
    /// The events service's `workspace adopt [--dry-run] [--linear-workspace <word>]` (0.37.0, WS30): the second half of
    /// moving this Mac over, the person's own, run after core's. The dry run is its preview, and writes nothing.
    EventsTenantAdopt {
        dry_run: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        linear_tenant: Option<TenantWord>,
    },
    /// The events service's `ai list [--check]` (0.37.0, WS27): each AI account, whether it has a key and where it is
    /// enabled, and never a key. With `check`, the CLI asks each program here, in this process, whether it is signed in.
    EventsAiList {
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        check: bool,
    },
    /// The events service's `ai enable <account> --all | --workspace <word>…` (0.37.0, WS9 to WS11): the person's press
    /// is its approval, attested as judge setup is; refused inside an MCP server and to an agent's shell.
    EventsAiEnable {
        account: AiAccount,
        tenants: AiWhere,
    },
    /// The events service's `ai disable <account> --all | --workspace <word>…` (0.37.0, WS12): applies at once, after
    /// the screen has listed what stops.
    EventsAiDisable {
        account: AiAccount,
        tenants: AiWhere,
    },
    /// The events service's `ai uses <account> [--workspace <word>]` (0.37.0, WS12): the active workflows that stop if
    /// this account is taken out. The person's read; it changes nothing.
    EventsAiUses {
        account: AiAccount,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tenant: Option<TenantWord>,
    },
    /// The events service's `linear list [--teams]` (0.37.0, WS25): each connection. With `teams`, the person's own list,
    /// with its teams and which Linear workspace it is: what a step needs to name one.
    EventsLinearList {
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        teams: bool,
    },
    /// The events service's `linear add --workspace <word> --check`: what a key sees, and where it is connected if it is,
    /// storing nothing. The key is never a call's: `linear_key_call` hands it to the CLI on stdin.
    EventsLinearCheck { tenant: TenantWord },
    /// The events service's `linear add --workspace <word> --name <name> --teams <ids>`: connects a Linear workspace. The
    /// key goes as `EventsLinearCheck`'s does.
    EventsLinearAdd {
        tenant: TenantWord,
        name: LinearConnectionName,
        team_ids: LinearTeamIds,
    },
    /// The events service's `linear key <connection>`: a new key, refused if it sees another Linear workspace. The key
    /// goes as `EventsLinearCheck`'s does.
    EventsLinearKey { connection: LinearConnectionId },
    /// The events service's `linear teams <connection> --teams <ids>`: every team workflows may use from now. Taking one
    /// out applies at once, after the screen has listed what stops.
    EventsLinearTeams {
        connection: LinearConnectionId,
        team_ids: LinearTeamIds,
    },
    /// The events service's `linear remove <connection>`: disconnects, at once, after the screen has listed what stops.
    EventsLinearRemove { connection: LinearConnectionId },
    /// The events service's `linear uses <connection> [--team <id>…]`: the active workflows that stop if it is
    /// disconnected, or those teams taken out. The person's read; it changes nothing.
    EventsLinearUses {
        connection: LinearConnectionId,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        team_ids: Option<LinearTeamIds>,
    },
    /// The events service's `linear connect --workspace <word> [--again <connection>]` (0.37.0, Linear app connect design
    /// D2, D7): starts an approval with the Linear app the workspace's profile names, and prints its flow, the approval
    /// page's link and when it ends. The client id and port are the profile's, read by the CLI: never a word of the
    /// window's. The link opens once, through `links::SIGN_IN_LINKS`. Person-only, as `linear add` is.
    EventsLinearConnectStart {
        tenant: TenantWord,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        again: Option<LinearConnectionId>,
    },
    /// The events service's `linear connect --wait <flow>`: waits for the approval to come back from the browser, at most
    /// the flow's ten minutes, and prints what the approved Linear workspace holds. No token ever reaches the app.
    EventsLinearConnectWait { flow_id: LinearFlowId },
    /// The events service's `linear connect --cancel <flow>`: closes the flow's listener, and drops it.
    EventsLinearConnectCancel { flow_id: LinearFlowId },
    /// The events service's `linear add --workspace <word> --name <name> --teams <ids> --flow <flow> --me <user>`:
    /// connects the approved Linear workspace. Nothing rides on stdin: the flow holds the access in the event service.
    EventsLinearAddApproved {
        tenant: TenantWord,
        name: LinearConnectionName,
        team_ids: LinearTeamIds,
        flow_id: LinearFlowId,
        me_id: LinearUserId,
    },
    /// The events service's `linear approve <connection> --flow <flow>`: an app connection approved again, keeping its
    /// teams, name and workflows.
    EventsLinearApprove {
        connection: LinearConnectionId,
        flow_id: LinearFlowId,
    },
    /// Core `org list` (0.37.0's app, design 2026-11-06-workspaces §11): every profile, never a secret or its bytes.
    OrgList {},
    /// Core `org show <organisation>`: one profile.
    OrgShow { organisation: TenantWord },
    /// Core `org check <organisation>`: whether its file still matches what was approved here. It applies nothing.
    OrgCheck { organisation: TenantWord },
    /// Core `org add <file> [--for-other-addresses] [--app-approval <id>]`: by path, and never by contents. Prepared, then
    /// approved by the person's press in the app, only for the approval the app prepared for it.
    OrgAdd {
        file: ProfilePath,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        for_other_addresses: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        app_approval: Option<ApprovalId>,
    },
    /// Core `org update <organisation> [--source <file>] [--app-approval <id>]`: a repair applies at once; a changed or
    /// new file is prepared and approved as `orgAdd` is.
    OrgUpdate {
        organisation: TenantWord,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        source: Option<ProfilePath>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        app_approval: Option<ApprovalId>,
    },
    /// Core `org remove <organisation> [--app-approval <id>]`: prepared and approved as `orgAdd` is. The workspace stays.
    OrgRemove {
        organisation: TenantWord,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        app_approval: Option<ApprovalId>,
    },
}

/// The first release of the events service that ships phase E2's Laya calls (DA12): an older one says "Update
/// agent-communications to use this".
pub const LAYA_JUDGE_VERSION: &str = "0.25.0";

/// The first release of the events service with judges (Phase E, CHANGELOG 0.17.0): its `judge kinds list` answers the
/// typesafe and local-endpoint kinds and `judges list` the inventory, where 0.16.0 answered each with Phase E's typed
/// placeholder. An older one says "Update agent-communications to use this" (DA12).
pub const JUDGE_KINDS_VERSION: &str = "0.17.0";

/// The first release of core with the activity log (design 2026-10-25-activity): its `activity sessions` and
/// `activity show`. An older one says "Needs 0.29.0 or later" (DA12).
pub const ACTIVITY_VERSION: &str = "0.29.0";

/// The first release of the events service with the action queue (design 2026-10-25-action-queue): its `queue list`,
/// `counts`, `done`, `dismiss`, `reopen` and `clear`. An older one says "Needs 0.30.0 or later" (DA12).
pub const QUEUE_VERSION: &str = "0.30.0";

/// The first release of the events service with lanes (design 2026-10-25-routing): its `lane list`, `lane unbind` and
/// `lane bind`. An older one says "Needs 0.31.0 or later" (DA12).
pub const LANES_VERSION: &str = "0.31.0";

/// The first release of the events service whose `delivery show` exists and whose `dryrun show --json` answers the app
/// (owner feedback 0.32.0, §3.5). An older one says "Needs 0.32.0 or later" (DA12).
pub const DELIVERY_DETAIL_VERSION: &str = "0.32.0";

/// The first release of the events service with judge setup and AI provider keys (owner decision 2026-10-26): its
/// `judge setup`, `provider list` and `provider key set|remove`. An older one keeps Turn on in Terminal (DA12).
pub const JUDGE_SETUP_VERSION: &str = "0.32.0";

/// The first release of the events service with the rule editor's calls (design 2026-10-26-rules-that-act-0330):
/// documents on stdin, `rule approve`, `rule analyse`, `integration show|set`, and the Anthropic and Linear keys. An older
/// one keeps the rule's page as it was, and says "Needs 0.33.0 or later" (DA12).
pub const RULE_EDITOR_VERSION: &str = "0.33.0";

/// The first release of the events service whose switch the app turns (0.34.0 design B4): `collection approve`, which
/// the app answers its own `enable-all` with, and `disable-all` that says what it did. Preparing `enable-all` needs only
/// `RULE_EDITOR_VERSION`, whose approval view and terminal `approve` an older one still has: there Switch on… is
/// approved in Terminal, and Switch off is not offered.
pub const COLLECTION_SWITCH_VERSION: &str = "0.34.0";

/// The first release with the Messages screen's reads (spec 2026-10-26-owner-feedback-0320 §3.6): the events service's
/// `messages list` and `message show`, and core's `activity items`. An older one says "Needs 0.32.0 or later" (DA12).
pub const MESSAGES_VERSION: &str = "0.32.0";

/// The first core whose `behaviour allow|clear` and `label style` take the app's own approval, `--app-approval` (0.34.0,
/// spec 2026-10-26-desktop-0340 §B2): an older one keeps Approve in Terminal for each loosening.
pub const ACCOUNT_APP_APPROVAL_VERSION: &str = "0.34.0";

/// The first release of the events service with workflows (plan 2026-10-27-workflows-0360 I7): `workflow check`,
/// `workflow show --version`, `workflow test --outcome`, runs, projects, Describe it, the step event catalogue, and
/// subscribers that are given events. An older one says "Needs 0.36.0 or later" (DA12).
pub const WORKFLOWS_VERSION: &str = "0.36.0";
/// The release whose event service and core read a session's activity for Active work (screens rework design
/// 2026-11-16 §10): the relay's sessions and a session's latest turn, and a Claude Code or Codex transcript's tail.
pub const SESSION_READS_VERSION: &str = "0.37.0";
/// The release whose event service starts Claude Code sessions itself, reads, stops, hands over and answers them for
/// the person, and has Settings turn them on and off (native sessions design 2026-11-21 §10).
pub const NATIVE_SESSIONS_VERSION: &str = "0.37.0";

/// The first core whose `update --level`, `--rollback` and `--background-job` take the app's own approval (0.37.0,
/// screens rework §9): an older one keeps Approve in Terminal for each.
pub const UPDATE_SETTINGS_APP_APPROVAL_VERSION: &str = "0.37.0";

/// How a call's output is read (`runner::parse_output`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Shape {
    /// Exactly one `{ ok, … }` envelope.
    Envelope,
    /// The events CLI's bare JSON, with its failures on stderr.
    Bare,
    /// `--version`'s one line.
    VersionLine,
}

/// A call as the words a launcher is given, and how to run and read it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Words {
    pub product: Product,
    pub words: Vec<String>,
    pub shape: Shape,
    /// Whether the four folder pins follow the words (every call but `--version`).
    pub pins: bool,
    /// Whether `AGENT_COMMS_UPDATE_CHECK=off` is set: every call but doctor and `update --status`.
    pub quiet_updates: bool,
    pub timeout: Duration,
}

const TIMEOUT: Duration = Duration::from_secs(30);
/// An install the person approved in the app: it may fetch a runtime and start the server to prove it (0.32.0).
const INSTALL_TIMEOUT: Duration = Duration::from_secs(300);
/// An update the person approved in the app (0.34.0): it may fetch and verify a runtime for every server, register
/// entries again and prove each starts, so it has the longest of any call.
const UPDATE_TIMEOUT: Duration = Duration::from_secs(600);
const DOCTOR_TIMEOUT: Duration = Duration::from_secs(90);
/// A backup before an update copies every part of Agent Comms' data, two databases among them.
const BACKUP_TIMEOUT: Duration = Duration::from_secs(300);
/// The release whose core takes backups (design 2026-11-20-backups-before-updates).
pub const BACKUP_VERSION: &str = "0.37.0";
/// Judge setup prepares, approves and claims up to two enablements, so it has longer than a read.
const SETUP_TIMEOUT: Duration = Duration::from_secs(60);
/// Describe it (0.36.0, spec §11.4): the person's Claude has 120 seconds to answer, and the checks run after it.
const DESCRIBE_TIMEOUT: Duration = Duration::from_secs(150);
/// Describe it as a conversation, streamed (0.37.0 round 3, design 2026-10-29-describe-test-bench §1.3): the CLI ends
/// a turn after 2 minutes with nothing from Claude, or 15 minutes in all; the app's own bound is past both.
pub const DESCRIBE_STREAM_TIMEOUT: Duration = Duration::from_secs(16 * 60);

/// Getting a local model (`judge local-pull`, 0.37.0): a model of several gigabytes on a slow line takes hours, and Stop
/// ends it sooner.
pub const LOCAL_PULL_STREAM_TIMEOUT: Duration = Duration::from_secs(4 * 60 * 60);

/// The first events CLI with `judge local-pull` (0.37.0, screens rework §9).
pub const JUDGE_LOCAL_PULL_VERSION: &str = "0.37.0";

/// The first events CLI whose `judge setup laya` turns Laya on from the attested app (0.37.0, screens rework §8).
pub const LAYA_SETUP_VERSION: &str = "0.37.0";

/// The first events CLI that binds a lane from the attested app, the lane's name on its stdin (0.37.0, screens rework §8).
pub const LANE_BIND_APP_VERSION: &str = "0.37.0";

/// The first events CLI that sends again a webhook delivery that gave up, as the person's act (0.37.0, screens rework §8).
pub const DELIVERY_RESEND_VERSION: &str = "0.37.0";

/// The first events CLI that writes Describe it's progress and takes a conversation's turn (0.37.0 round 3 §1.11).
pub const DESCRIBE_CONVERSATION_VERSION: &str = "0.37.0";

fn core(words: &[&str]) -> Words {
    Words {
        product: Product::Core,
        words: words.iter().map(|word| word.to_string()).collect(),
        shape: Shape::Envelope,
        pins: true,
        quiet_updates: true,
        timeout: TIMEOUT,
    }
}

fn events(words: &[&str]) -> Words {
    Words {
        product: Product::EventsDaemon,
        shape: Shape::Bare,
        ..core(words)
    }
}

fn with(mut words: Words, more: impl IntoIterator<Item = String>) -> Words {
    words.words.extend(more);
    words
}

fn conversation(conversation: &Option<ConversationId>) -> Vec<String> {
    conversation
        .iter()
        .flat_map(|id| ["--conversation".to_string(), id.as_str().to_string()])
        .collect()
}

/// `--workspace <word>` when the app knows the workspace an add belongs to (workspaces design WS19); nothing otherwise.
fn workspace_words(tenant: &Option<TenantWord>) -> Vec<String> {
    tenant
        .iter()
        .flat_map(|word| ["--workspace".to_string(), word.as_str().to_string()])
        .collect()
}

/// `--app-approval <id>`: the person's press in the app, answering the approval the app prepared (0.34.0).
fn app_approval(id: &ApprovalId) -> [String; 2] {
    ["--app-approval".to_string(), id.as_str().to_string()]
}

/// The least time a call that carries the app's own approval is given (security review L6): core checks, before it
/// approves anything, that the app started the command, and on a busy Mac codesign's two checks took up to a minute
/// each (`ORIGIN_CHECK_MS`, `packages/core/src/desktop-origin.ts`). As `mcp_connections`' approved calls are given.
pub const APP_APPROVAL_TIMEOUT: Duration = Duration::from_secs(300);

/// `words` with `APP_APPROVAL_TIMEOUT` at least, when they carry `--app-approval`.
pub(crate) fn bounded_for_app_approval(mut words: Words) -> Words {
    if words.words.iter().any(|word| word == "--app-approval") {
        words.timeout = words.timeout.max(APP_APPROVAL_TIMEOUT);
    }
    words
}

impl Call {
    /// The call's words, its launcher, how its output is read, and how long it may take — at least
    /// `APP_APPROVAL_TIMEOUT` for one that carries the app's own approval. `accounts` refuses a product with no accounts
    /// of its own, and `profileInit` a conversation without its account.
    pub fn words(&self) -> Result<Words, AppError> {
        self.own_words().map(bounded_for_app_approval)
    }

    fn own_words(&self) -> Result<Words, AppError> {
        Ok(match self {
            Call::Version { product } => Words {
                product: *product,
                words: vec!["--version".into()],
                shape: Shape::VersionLine,
                pins: false,
                quiet_updates: true,
                timeout: TIMEOUT,
            },
            Call::ApprovalsPending {} => core(&["approvals", "list", "--state", "pending"]),
            Call::ApprovalsFinished { state } => {
                core(&["approvals", "list", "--state", state.word()])
            }
            Call::ApprovalRevoke { approval_id } => {
                core(&["approvals", "revoke", approval_id.as_str()])
            }
            Call::ApprovalShow {
                approver,
                approval_id,
            } => crate::app_approvals::show_words(*approver, approval_id),
            Call::ApprovalAnswer { .. } => {
                return Err(AppError::refused(
                    "an approval is answered only once macOS has confirmed it is you",
                ))
            }
            Call::ApprovalSetAnswer { .. } => {
                return Err(AppError::refused(
                    "a set is answered only once macOS has confirmed it is you",
                ))
            }
            Call::UpdateStatus {} => Words {
                quiet_updates: false,
                ..core(&["update", "--status"])
            },
            Call::UpdatePause { days } => {
                with(core(&["update", "--pause"]), [days.days().to_string()])
            }
            Call::UpdateResume {} => core(&["update", "--resume"]),
            Call::UpdateLevel { level } => core(&["update", "--level", level.word()]),
            Call::UpdateRollback {} => core(&["update", "--rollback"]),
            Call::UpdateBackgroundJob { on } => {
                core(&["update", "--background-job", if *on { "on" } else { "off" }])
            }
            Call::BackupBeforeUpdate {} => Words {
                timeout: BACKUP_TIMEOUT,
                ..core(&["backup", "create", "--reason", "update"])
            },
            Call::ActivityRetention { days, app_approval } => with(
                core(&[]),
                crate::activity_retention::retention_words(*days, app_approval),
            ),
            Call::UpdateLevelApproved { level, approval_id } => with(
                core(&["update", "--level", level.word()]),
                app_approval(approval_id),
            ),
            Call::UpdateRollbackApproved { approval_id } => {
                with(core(&["update", "--rollback"]), app_approval(approval_id))
            }
            Call::UpdateBackgroundJobApproved { approval_id } => with(
                core(&["update", "--background-job", "on"]),
                app_approval(approval_id),
            ),
            Call::Doctor { product } => {
                let words: &[&str] = match product {
                    Product::Core | Product::Gmail | Product::EventsDaemon => &["doctor"],
                    Product::Slack | Product::Resend => &["doctor", "--offline"],
                    Product::Whatsapp => &["status"],
                };
                Words {
                    product: *product,
                    shape: if *product == Product::EventsDaemon {
                        Shape::Bare
                    } else {
                        Shape::Envelope
                    },
                    quiet_updates: false,
                    timeout: DOCTOR_TIMEOUT,
                    ..core(words)
                }
            }
            Call::Accounts { product } => {
                let words: &[&str] = match product {
                    Product::Gmail => &["inbox", "list"],
                    Product::Slack => &["workspace", "list"],
                    Product::Resend => &["account", "list"],
                    other => {
                        return Err(AppError::refused(format!(
                            "{} has no accounts to list",
                            other.name()
                        )))
                    }
                };
                Words {
                    product: *product,
                    ..core(words)
                }
            }
            Call::AccountRemove { product, account } => {
                let verb: &[&str] = match product {
                    Product::Gmail => &["inbox", "remove"],
                    Product::Slack => &["workspace", "remove"],
                    Product::Resend => &["account", "remove"],
                    other => {
                        return Err(AppError::refused(format!(
                            "{} has no account to disconnect",
                            other.name()
                        )))
                    }
                };
                Words {
                    product: *product,
                    ..with(core(verb), [account.as_str().to_string()])
                }
            }
            Call::SlackPeople { workspace, ids } => Words {
                product: Product::Slack,
                ..with(
                    core(&["people", "--workspace", workspace.as_str(), "--ids"]),
                    [ids.word()],
                )
            },
            Call::SignInStart {
                channel,
                account,
                again,
                mode,
                app_approval,
                client_id,
                port,
                client_secret,
            } => crate::sign_in::start_words(
                *channel,
                account,
                *again,
                *mode,
                app_approval,
                OwnApp {
                    client_id: client_id.as_ref(),
                    port: *port,
                    client_secret: *client_secret,
                },
            )?,
            Call::ResendAccountAdd {
                account,
                mode,
                send,
                domain,
                app_approval,
            } => crate::account_changes::resend_add_words(
                account,
                *mode,
                *send,
                domain.as_ref(),
                app_approval,
            ),
            Call::AccountRemoveApproved {
                product,
                account,
                approval_id,
            } => with(
                Call::AccountRemove {
                    product: *product,
                    account: account.clone(),
                }
                .words()?,
                app_approval(approval_id),
            ),
            Call::AccountPolicy {
                product,
                account,
                send,
                change,
                mode,
                app_approval,
            } => crate::account_changes::policy_words(
                *product,
                account,
                *send,
                *change,
                *mode,
                app_approval,
            )?,
            Call::SlackModeSet {
                account,
                mode,
                app_approval,
            } => crate::account_changes::mode_words(account, *mode, app_approval)?,
            Call::SignInFinish {
                channel,
                account,
                again,
                flow_id,
            } => crate::sign_in::finish_words(*channel, account, *again, flow_id)?,
            Call::SlackChannels { workspace, ids } => Words {
                product: Product::Slack,
                ..with(
                    core(&["channels", "--workspace", workspace.as_str(), "--ids"]),
                    [ids.word()],
                )
            },
            Call::SlackChannelList { workspace } => Words {
                product: Product::Slack,
                ..core(&[
                    "channels",
                    "--workspace",
                    workspace.as_str(),
                    "--limit",
                    "200",
                ])
            },
            Call::GmailRead { inbox, message } => Words {
                product: Product::Gmail,
                ..core(&["read", message.as_str(), "--inbox", inbox.as_str()])
            },
            Call::SlackThread {
                workspace,
                message,
                limit,
            } => {
                let (channel, ts) = message.parts();
                Words {
                    product: Product::Slack,
                    ..with(
                        core(&[
                            "thread",
                            channel,
                            ts,
                            "--workspace",
                            workspace.as_str(),
                            "--limit",
                        ]),
                        [u64::from(*limit).to_string()],
                    )
                }
            }
            // Discover people (0.37.0): four reads a batch at a time, the merge agent, and Slack's manifest.
            Call::MailPeople {
                inbox,
                since,
                cursor,
                limit,
            } => Words {
                product: Product::Gmail,
                timeout: PEOPLE_READ_TIMEOUT,
                ..with(
                    core(&["people", "--inbox", inbox.as_str(), "--since", since.word()]),
                    batch_words(cursor, limit),
                )
            },
            Call::SlackConversationPeople {
                workspace,
                since,
                cursor,
                limit,
            } => Words {
                product: Product::Slack,
                timeout: PEOPLE_READ_TIMEOUT,
                ..with(
                    core(&[
                        "conversation-people",
                        "--workspace",
                        workspace.as_str(),
                        "--since",
                        since.word(),
                    ]),
                    batch_words(cursor, limit),
                )
            },
            Call::LinearPeople {
                connection,
                since,
                cursor,
            } => Words {
                timeout: PEOPLE_READ_TIMEOUT,
                ..with(
                    events(&[
                        "linear",
                        "people",
                        connection.as_str(),
                        "--since",
                        since.word(),
                    ]),
                    batch_words(cursor, &None),
                )
            },
            Call::ActivityPeople { workspace, since } => Words {
                timeout: ACTIVITY_PEOPLE_TIMEOUT,
                ..core(&[
                    "activity",
                    "people",
                    "--workspace",
                    workspace.as_str(),
                    "--since",
                    since.word(),
                ])
            },
            // The rows ride on stdin (`input`), never in argv.
            Call::PeopleMatch { .. } => Words {
                timeout: PEOPLE_MATCH_TIMEOUT,
                ..events(&["people", "match", "-"])
            },
            Call::SlackManifest { workspace, mode } => Words {
                product: Product::Slack,
                ..core(&[
                    "manifest",
                    "--workspace",
                    workspace.as_str(),
                    "--mode",
                    mode.word(),
                ])
            },
            // Discover workflows (0.37.0): the three reads a batch at a time, the ask, and Not useful and its Undo.
            Call::SlackYourThreads {
                workspace,
                since,
                cursor,
                limit,
            } => Words {
                product: Product::Slack,
                timeout: YOUR_THREADS_TIMEOUT,
                ..with(
                    core(&[
                        "your-threads",
                        "--workspace",
                        workspace.as_str(),
                        "--since",
                        since.word(),
                    ]),
                    your_threads_words(cursor, limit),
                )
            },
            Call::MailYourThreads {
                inbox,
                since,
                cursor,
                limit,
            } => Words {
                product: Product::Gmail,
                timeout: YOUR_THREADS_TIMEOUT,
                ..with(
                    core(&[
                        "your-threads",
                        "--inbox",
                        inbox.as_str(),
                        "--since",
                        since.word(),
                    ]),
                    batch_words(cursor, limit),
                )
            },
            Call::ActivityWrites { workspace, since } => Words {
                timeout: ACTIVITY_WRITES_TIMEOUT,
                ..core(&[
                    "activity",
                    "writes",
                    "--workspace",
                    workspace.as_str(),
                    "--since",
                    since.word(),
                ])
            },
            // The group rides on stdin (`input`), never in argv.
            Call::WorkflowDiscover { .. } => Words {
                timeout: WORKFLOW_DISCOVER_TIMEOUT,
                ..events(&["workflow", "discover", "-"])
            },
            // The finding rides on stdin too.
            Call::WorkflowDiscoverWriteup { .. } => Words {
                timeout: WORKFLOW_WRITEUP_TIMEOUT,
                ..events(&["workflow", "discover", "writeup", "-"])
            },
            // Kept findings (0.37.0): the list, a finding's page, its write-up, Not useful and its Undo, made, and find.
            Call::WorkflowFindingsList { workspace } => events(&[
                "workflow",
                "findings",
                "list",
                "--workspace",
                workspace.as_str(),
            ]),
            Call::WorkflowFindingShow { workspace, id } => events(&[
                "workflow",
                "finding",
                "show",
                id.as_str(),
                "--workspace",
                workspace.as_str(),
            ]),
            // The write-up asks the AI account as `workflow discover writeup` does: it is given as long.
            Call::WorkflowFindingWriteup {
                workspace,
                id,
                provider,
            } => Words {
                timeout: WORKFLOW_WRITEUP_TIMEOUT,
                ..with(
                    events(&[
                        "workflow",
                        "finding",
                        "writeup",
                        id.as_str(),
                        "--workspace",
                        workspace.as_str(),
                    ]),
                    provider.iter().flat_map(|provider| {
                        ["--provider".to_string(), provider.word().to_string()]
                    }),
                )
            },
            Call::WorkflowFindingRemove { workspace, id } => events(&[
                "workflow",
                "finding",
                "remove",
                id.as_str(),
                "--workspace",
                workspace.as_str(),
            ]),
            Call::WorkflowFindingRestore { workspace, id } => events(&[
                "workflow",
                "finding",
                "restore",
                id.as_str(),
                "--workspace",
                workspace.as_str(),
            ]),
            Call::WorkflowFindingMade {
                workspace,
                id,
                rule_id,
            } => events(&[
                "workflow",
                "finding",
                "made",
                id.as_str(),
                "--rule",
                rule_id.as_str(),
                "--workspace",
                workspace.as_str(),
            ]),
            // The words ride on stdin (`input`), never in argv.
            Call::WorkflowFind { .. } => events(&["workflow", "find", "-"]),
            Call::Label {} => core(&["label"]),
            Call::Behaviour {} => core(&["behaviour"]),
            Call::BehaviourAllow {
                account,
                acts,
                conversation: id,
            } => with(
                core(&["behaviour", "allow", account.as_str(), acts.as_str()]),
                conversation(id),
            ),
            Call::BehaviourClear {
                account,
                conversation: id,
            } => with(
                core(&["behaviour", "clear", account.as_str()]),
                conversation(id),
            ),
            Call::BehaviourAllowApproved {
                account,
                acts,
                conversation: id,
                approval_id,
            } => with(
                core(&["behaviour", "allow", account.as_str(), acts.as_str()]),
                conversation(id)
                    .into_iter()
                    .chain(app_approval(approval_id)),
            ),
            Call::BehaviourClearApproved {
                account,
                conversation: id,
                approval_id,
            } => with(
                core(&["behaviour", "clear", account.as_str()]),
                conversation(id)
                    .into_iter()
                    .chain(app_approval(approval_id)),
            ),
            Call::LabelStyle { account, style } => {
                core(&["label", "style", account.as_str(), style.word()])
            }
            Call::LabelStyleApproved {
                account,
                style,
                approval_id,
            } => {
                if *style != SlackStyle::Labelled {
                    return Err(AppError::refused(
                        "the app's style applies at once: it takes no approval",
                    ));
                }
                with(
                    core(&["label", "style", account.as_str(), style.word()]),
                    app_approval(approval_id),
                )
            }
            Call::ProfileView { account } => core(&["profile", account.as_str()]),
            Call::ProfileInit {
                account,
                conversation: id,
            } => {
                if account.is_none() && id.is_some() {
                    return Err(AppError::refused(
                        "a conversation's profile belongs to an account: name the account too",
                    ));
                }
                with(
                    core(&["profile", "init"]),
                    account
                        .iter()
                        .map(|name| name.as_str().to_string())
                        .chain(conversation(id)),
                )
            }
            Call::StandingList {} => core(&["standing", "list"]),
            Call::StandingRevoke { id } => core(&["standing", "revoke", id.as_str()]),
            Call::StandingOff {} => core(&["standing", "off"]),
            Call::EventsStatus {} => events(&["status"]),
            Call::EventsPause {} => events(&["pause"]),
            Call::EventsResume {} => events(&["resume"]),
            Call::EventsRules {} => events(&["rules", "list"]),
            Call::EventsDeliveries {} => events(&["deliveries", "list"]),
            Call::EventsStop {} => events(&["stop"]),
            Call::EventsJudgeModelStatus { .. } => events(&["judge", "model", "status"]),
            Call::EventsJudgeKindDisable { .. } => events(&["judge", "kind", "disable", "laya"]),
            Call::JudgeKindsList {} => events(&["judge", "kinds", "list"]),
            Call::JudgesList {} => events(&["judges", "list"]),
            Call::JudgeKindDisable { judge_kind } => {
                events(&["judge", "kind", "disable", judge_kind.word()])
            }
            Call::ActivitySessions { since } => {
                with(core(&["activity", "sessions", "--since"]), [since.word()])
            }
            Call::ActivityFolders(window) => with(core(&["activity", "folders"]), window.words()),
            Call::ActivityShow {
                session,
                since,
                activity_kind,
                channel,
                account,
                outcome,
            } => {
                let option = |flag: &str, value: Option<&str>| {
                    value
                        .map(|value| [flag.to_string(), value.to_string()])
                        .into_iter()
                        .flatten()
                };
                with(
                    core(&["activity", "show", session.as_str()]),
                    option("--kind", activity_kind.map(ActivityKind::word))
                        .chain(option("--channel", channel.map(ActivityChannel::word)))
                        .chain(option(
                            "--account",
                            account.as_ref().map(AccountName::as_str),
                        ))
                        .chain(option("--outcome", outcome.map(ActivityOutcome::word)))
                        .chain(["--since".to_string(), since.word()]),
                )
            }
            Call::QueueList {
                state,
                rule,
                channel,
                since,
                limit,
            } => {
                let option = |flag: &str, value: Option<String>| {
                    value
                        .map(|value| [flag.to_string(), value])
                        .into_iter()
                        .flatten()
                };
                with(
                    events(&["queue", "list", "--state", state.word()]),
                    option("--rule", rule.as_ref().map(|id| id.as_str().to_string()))
                        .chain(option(
                            "--channel",
                            channel.map(|channel| channel.word().to_string()),
                        ))
                        .chain(option("--since", since.map(ActivitySince::word)))
                        .chain(option(
                            "--limit",
                            limit.map(|limit| u64::from(limit).to_string()),
                        )),
                )
            }
            Call::QueueCounts {} => events(&["queue", "counts"]),
            Call::QueueDone { item_id } => events(&["queue", "done", item_id.as_str()]),
            Call::QueueDismiss { item_id } => events(&["queue", "dismiss", item_id.as_str()]),
            Call::QueueReopen { item_id } => events(&["queue", "reopen", item_id.as_str()]),
            Call::QueueClear {} => events(&["queue", "clear"]),
            Call::LaneList {} => events(&["lane", "list"]),
            Call::LaneUnbind { lane } => events(&["lane", "unbind", lane.as_str()]),
            Call::LaneBind { lane, window } => Words {
                timeout: APP_APPROVAL_TIMEOUT,
                ..events(&["lane", "bind", lane.as_str(), "--window", window.as_str()])
            },
            Call::EventsRuleShow { rule_id } => events(&["rule", "show", rule_id.as_str()]),
            Call::EventsRuleDisable { rule_id } => events(&["rule", "disable", rule_id.as_str()]),
            Call::EventsRuleRemove { rule_id } => events(&["rule", "remove", rule_id.as_str()]),
            Call::EventsDeliveryShow { delivery_id } => {
                events(&["delivery", "show", delivery_id.as_str()])
            }
            Call::EventsDryrunShow { delivery_id } => {
                events(&["dryrun", "show", delivery_id.as_str()])
            }
            Call::EventsDeliveryRetry { delivery_id } => {
                events(&["delivery", "retry", delivery_id.as_str()])
            }
            Call::EventsDeliveryDrop { delivery_id } => {
                events(&["delivery", "drop", delivery_id.as_str()])
            }
            Call::LayaSetup {} => Words {
                timeout: APP_APPROVAL_TIMEOUT,
                ..events(&["judge", "setup", "laya"])
            },
            Call::EventsDeliveryResend { delivery_id } => Words {
                timeout: APP_APPROVAL_TIMEOUT,
                ..events(&["delivery", "resend", delivery_id.as_str()])
            },
            Call::ProviderList {} => events(&["provider", "list"]),
            Call::JudgeRoutes {} => events(&["judge", "routes"]),
            Call::JudgeLocalStatus { url, model } => events(&[
                "judge",
                "local-status",
                "--url",
                url.as_str(),
                "--model",
                model.as_str(),
            ]),
            Call::JudgeLocalPull { url, model } => events(&[
                "judge",
                "local-pull",
                "--url",
                url.as_str(),
                "--model",
                model.as_str(),
            ]),
            Call::ProviderKeyRemove { provider } => {
                events(&["provider", "key", "remove", provider.word()])
            }
            Call::JudgeSetup {
                judge_kind,
                provider,
                route,
                url,
                model,
            } => {
                let words = match judge_kind {
                    EndpointJudgeKind::Typesafe | EndpointJudgeKind::DecisionModel => {
                        if url.is_some() || model.is_some() {
                            return Err(AppError::refused(
                                "a hosted judge's setup takes its route or provider, not a URL or a model",
                            ));
                        }
                        match (route, provider) {
                            (Some(route), None) => events(&[
                                "judge",
                                "setup",
                                judge_kind.word(),
                                "--route",
                                route.as_str(),
                            ]),
                            (None, Some(provider))
                                if *judge_kind == EndpointJudgeKind::Typesafe =>
                            {
                                events(&[
                                    "judge",
                                    "setup",
                                    "typesafe",
                                    "--provider",
                                    provider.word(),
                                ])
                            }
                            _ => {
                                return Err(AppError::refused(
                                    "a hosted judge's setup names its route, or Jev's its provider",
                                ));
                            }
                        }
                    }
                    EndpointJudgeKind::LocalEndpoint => {
                        if provider.is_some() || route.is_some() {
                            return Err(AppError::refused(
                                "a local model server's setup takes its URL, not a provider",
                            ));
                        }
                        let Some(url) = url else {
                            return Err(AppError::refused(
                                "a local model server's setup names its URL",
                            ));
                        };
                        with(
                            events(&["judge", "setup", "local-endpoint", "--url", url.as_str()]),
                            model.iter().flat_map(|name| {
                                ["--model".to_string(), name.as_str().to_string()]
                            }),
                        )
                    }
                };
                Words {
                    timeout: SETUP_TIMEOUT,
                    ..words
                }
            }
            Call::Channels {} => core(&["channels"]),
            // A first install may read the release's document and verify it before it shows its preview.
            Call::McpInstall { client, server } => Words {
                timeout: DOCTOR_TIMEOUT,
                ..with(
                    core(&["mcp", "install", "--client", client.word(), "--server"]),
                    [server.word()],
                )
            },
            Call::McpUninstall { client, server } => core(&[
                "mcp",
                "uninstall",
                "--client",
                client.word(),
                "--server",
                server.word(),
            ]),
            // It registers, fetches a runtime when one is needed, and proves the server starts.
            Call::McpInstallApproved {
                client,
                server,
                approval_id,
            } => Words {
                timeout: INSTALL_TIMEOUT,
                ..with(
                    core(&["mcp", "install", "--client", client.word(), "--server"]),
                    [
                        server.word(),
                        "--app-approval".to_string(),
                        approval_id.as_str().to_string(),
                    ],
                )
            },
            // It reads npm's registry and verifies the latest release before it answers.
            Call::UpdateCheck {} => Words {
                timeout: DOCTOR_TIMEOUT,
                ..core(&["update", "--check"])
            },
            // Its preview is planned as `--check` reads, from the registry and the verified release.
            Call::Update { no_backup: false } => Words {
                timeout: DOCTOR_TIMEOUT,
                ..core(&["update"])
            },
            // Without the backup, core checks the app's origin first, as for an approval of the app's own.
            Call::Update { no_backup: true } => Words {
                timeout: DOCTOR_TIMEOUT.max(APP_APPROVAL_TIMEOUT),
                ..core(&["update", "--no-backup"])
            },
            // It fetches and verifies every runtime behind, registers entries again and switches launchers.
            Call::UpdateApproved {
                approval_id,
                no_backup,
            } => {
                let mut words = core(&["update", "--app-approval", approval_id.as_str()]);
                if *no_backup {
                    words.words.push("--no-backup".into());
                }
                Words {
                    timeout: UPDATE_TIMEOUT,
                    ..words
                }
            }
            Call::EventsMessagesList {
                since,
                before,
                limit,
            } => {
                if before
                    .as_ref()
                    .is_some_and(|before| before.ms() <= u64::from(*since))
                {
                    return Err(AppError::refused(
                        "a page of messages ends after its window starts",
                    ));
                }
                let option = |flag: &str, value: Option<String>| {
                    value
                        .map(|value| [flag.to_string(), value])
                        .into_iter()
                        .flatten()
                };
                with(
                    events(&["messages", "list", "--since"]),
                    std::iter::once(u64::from(*since).to_string())
                        .chain(option("--before", before.as_ref().map(PageBefore::word)))
                        .chain(option(
                            "--limit",
                            limit.map(|limit| u64::from(limit).to_string()),
                        )),
                )
            }
            Call::EventsMessageShow { event_id } => events(&["message", "show", event_id.as_str()]),
            Call::ActivityItems { since, ids } => with(
                core(&["activity", "items", "--since"]),
                std::iter::once(u64::from(*since).to_string())
                    .chain(ids.iter().flat_map(|ids| ["--ids".to_string(), ids.word()])),
            ),
            Call::EventsTargetsList {} => events(&["targets", "list"]),
            Call::EventsTargetAdd { tenant, .. } => {
                with(events(&["target", "add", "-"]), workspace_words(tenant))
            }
            Call::EventsTargetUpdate { .. } => events(&["target", "update", "-"]),
            Call::EventsRuleCreate { .. } => events(&["rule", "create", "-"]),
            Call::EventsRuleUpdate { .. } => events(&["rule", "update", "-"]),
            Call::EventsRuleEnable { rule_id, version } => with(
                events(&["rule", "enable", rule_id.as_str()]),
                [u64::from(*version).to_string()],
            ),
            Call::EventsApprovalView {
                approval_id,
                digest,
            } => events(&[
                "approval",
                "view",
                approval_id.as_str(),
                "--digest",
                digest.as_str(),
            ]),
            // It approves, and completes the activation: as long as judge setup's.
            Call::EventsRuleApprove {
                approval_id,
                digest,
            } => Words {
                timeout: SETUP_TIMEOUT,
                ..events(&[
                    "rule",
                    "approve",
                    approval_id.as_str(),
                    "--digest",
                    digest.as_str(),
                ])
            },
            Call::EventsRuleCheck { .. } => events(&["workflow", "check", "-"]),
            Call::EventsRuleShowVersion { rule_id, version } => with(
                events(&["workflow", "show", rule_id.as_str(), "--version"]),
                [u64::from(*version).to_string()],
            ),
            Call::EventsRuleTestFlow {
                example, outcomes, ..
            } => with(
                events(&["workflow", "test", "-", example.as_str()]),
                outcomes.words(),
            ),
            Call::EventsRunsList { rule_id, state } => with(
                events(&["runs", "list"]),
                rule_id
                    .iter()
                    .flat_map(|id| ["--workflow".to_string(), id.as_str().to_string()])
                    .chain(
                        state
                            .iter()
                            .flat_map(|state| ["--state".to_string(), state.word().to_string()]),
                    ),
            ),
            Call::EventsRunShow { run_id } => events(&["runs", "show", run_id.as_str()]),
            Call::EventsRunCancel { run_id, interrupt } => with(
                events(&["runs", "cancel", run_id.as_str()]),
                interrupt.then(|| "--interrupt".to_string()),
            ),
            Call::EventsProjectsList {} => events(&["projects", "list"]),
            Call::EventsSessionsList {} => events(&["sessions", "list"]),
            Call::ActivityTranscript { session } => {
                core(&["activity", "transcript", session.as_str()])
            }
            Call::EventsSessionEvents { session } => {
                events(&["session", "events", session.as_str()])
            }
            Call::EventsSessionsStarted {} => events(&["sessions", "started"]),
            Call::EventsSessionShow { session } => events(&["session", "show", session.as_str()]),
            Call::EventsSessionStop { session } => events(&["session", "stop", session.as_str()]),
            Call::EventsSessionSummary {
                answer,
                run_id,
                step_id,
            } => events(&[
                "session",
                "summary",
                answer.word(),
                run_id.as_str(),
                step_id.as_str(),
            ]),
            Call::EventsProjectShow { project_id } => {
                events(&["project", "show", project_id.as_str()])
            }
            Call::EventsProjectAdd { tenant, .. } => {
                with(events(&["project", "add", "-"]), workspace_words(tenant))
            }
            Call::EventsProjectUpdate { .. } => events(&["project", "update", "-"]),
            Call::EventsProjectRemove { project_id } => {
                events(&["project", "remove", project_id.as_str()])
            }
            // It walks folders and runs git in each checkout: as long as a doctor's.
            Call::EventsProjectScan { roots } => Words {
                timeout: DOCTOR_TIMEOUT,
                ..with(events(&["project", "scan"]), roots.words())
            },
            // It reads folders and runs git at most once, at the one folder asked about.
            Call::EventsProjectFolder { path, tenant } => events(&[
                "project",
                "folder",
                path.as_str(),
                "--workspace",
                tenant.as_str(),
            ]),
            Call::EventsProjectUses { project_id } => {
                events(&["project", "uses", project_id.as_str()])
            }
            Call::EventsProjectMove { tenant, .. } => {
                events(&["project", "update", "-", "--workspace", tenant.as_str()])
            }
            Call::EventsWorkflowDescribe {
                provider, tenant, ..
            } => Words {
                timeout: DESCRIBE_TIMEOUT,
                ..with(
                    events(&["workflow", "describe", "--provider", provider.word()]),
                    tenant
                        .iter()
                        .flat_map(|word| ["--tenant".to_string(), word.as_str().to_string()]),
                )
            },
            Call::EventsWorkflowDescribeForget { session } => {
                events(&["workflow", "describe", "--forget", session.as_str()])
            }
            Call::EventsWorkflowEventsList {} => events(&["workflow-events", "list"]),
            Call::EventsSubscribersList {} => events(&["subscribers", "list"]),
            Call::EventsSubscriberAdd { tenant, .. } => {
                with(events(&["subscriber", "add", "-"]), workspace_words(tenant))
            }
            Call::EventsSubscriberUpdate { .. } => events(&["subscriber", "update", "-"]),
            Call::EventsSubscriberRemove { subscriber_id } => {
                events(&["subscriber", "remove", subscriber_id.as_str()])
            }
            Call::EventsSubscriberEnable {
                subscriber_id,
                version,
            } => with(
                events(&["subscriber", "enable", subscriber_id.as_str()]),
                [u64::from(*version).to_string()],
            ),
            // It approves, and completes the subscription: as long as a rule's approval.
            Call::EventsSubscriberApprove {
                approval_id,
                digest,
            } => Words {
                timeout: SETUP_TIMEOUT,
                ..events(&[
                    "subscriber",
                    "approve",
                    approval_id.as_str(),
                    "--digest",
                    digest.as_str(),
                ])
            },
            Call::EventsEnableAll {} => events(&["enable-all"]),
            // It approves, and completes switching on: as long as a rule's approval.
            Call::EventsCollectionApprove {
                approval_id,
                digest,
            } => Words {
                timeout: SETUP_TIMEOUT,
                ..events(&[
                    "collection",
                    "approve",
                    approval_id.as_str(),
                    "--digest",
                    digest.as_str(),
                ])
            },
            Call::EventsDisableAll {} => events(&["disable-all"]),
            // A model may write some of its suggestions: as long as a doctor's.
            Call::EventsRuleAnalyse {
                rule_id,
                draft,
                provider,
                tenant,
            } => {
                Words {
                    timeout: DOCTOR_TIMEOUT,
                    ..with(
                        events(&["rule", "analyse", rule_id.as_str()]),
                        draft
                            .iter()
                            .flat_map(|_| ["--draft".to_string(), "-".to_string()])
                            .chain(provider.iter().flat_map(|provider| {
                                ["--provider".to_string(), provider.word().to_string()]
                            }))
                            .chain(tenant.iter().flat_map(|word| {
                                ["--tenant".to_string(), word.as_str().to_string()]
                            })),
                    )
                }
            }
            Call::IntegrationShow {
                integration,
                team,
                connection,
            } => {
                if (team.is_some() || connection.is_some()) && *integration != Integration::Linear {
                    return Err(AppError::refused(
                        "only Linear's integration lists a team's labels, or one connection's",
                    ));
                }
                with(
                    events(&["integration", "show", integration.word()]),
                    team.iter()
                        .flat_map(|team| ["--team".to_string(), team.as_str().to_string()])
                        .chain(connection.iter().flat_map(|connection| {
                            ["--connection".to_string(), connection.as_str().to_string()]
                        })),
                )
            }
            Call::IntegrationSetAgentSessions { relay_home } => events(&[
                "integration",
                "set",
                "agent-sessions",
                "--relay-home",
                relay_home.as_str(),
            ]),
            Call::IntegrationFoldersTicket {} => {
                events(&["integration", "folders-ticket", "agent-sessions"])
            }
            // The CLI's origin check reads the app's signature, which can take a while on a busy Mac.
            Call::IntegrationSessionsOn {} => Words {
                timeout: APP_APPROVAL_TIMEOUT,
                ..events(&[
                    "integration",
                    "set",
                    "agent-sessions",
                    "--start-sessions",
                    "on",
                ])
            },
            Call::IntegrationSessionsOff {} => Words {
                timeout: APP_APPROVAL_TIMEOUT,
                ..events(&[
                    "integration",
                    "set",
                    "agent-sessions",
                    "--start-sessions",
                    "off",
                ])
            },
            Call::IntegrationAllowFolder { folder } => events(&[
                "integration",
                "set",
                "agent-sessions",
                "--allow-folder",
                folder.as_str(),
            ]),
            Call::JudgeShow { judge_id, version } => {
                let mut words = events(&["judge", "show", judge_id.as_str()]);
                if let Some(version) = version {
                    words = with(
                        words,
                        ["--version".to_owned(), u64::from(*version).to_string()],
                    );
                }
                words
            }
            Call::SessionQueueList {} => events(&["session-queue", "list"]),
            Call::SessionQueueDrop { delivery_id } => {
                events(&["session-queue", "drop", delivery_id.as_str()])
            }
            Call::LabelWord { word, app_approval } => with(
                core(&["label", "word", word.word()]),
                label::app_approval_words(app_approval),
            ),
            Call::LabelName { name, app_approval } => with(
                core(&["label", "name", name.as_str()]),
                label::app_approval_words(app_approval),
            ),
            Call::LabelRuleAdd {
                account,
                conversation,
                kinds,
                identity,
                app_approval,
            } => with(
                core(&["label", "rule", "add", account.as_str()]),
                label::rule_words(
                    conversation.as_ref().map(ConversationId::as_str),
                    kinds,
                    *identity,
                    app_approval,
                ),
            ),
            Call::LabelRuleRemove {
                account,
                conversation,
                kinds,
                identity,
                app_approval,
            } => with(
                core(&["label", "rule", "remove", account.as_str()]),
                label::rule_words(
                    conversation.as_ref().map(ConversationId::as_str),
                    kinds,
                    *identity,
                    app_approval,
                ),
            ),
            Call::LabelIcon { icon, app_approval } => {
                with(core(&["label"]), label::icon_words(icon, app_approval))
            }
            Call::LabelRepeatName {
                account,
                on,
                app_approval,
            } => with(
                core(&["label"]),
                label::repeat_name_words(account, *on, app_approval),
            ),
            Call::LabelShow {
                part,
                to,
                account,
                app_approval,
            } => with(
                core(&["label"]),
                label::show_words(*part, *to, account.as_ref(), app_approval),
            ),
            Call::LabelAccountName {
                account,
                name,
                app_approval,
            } => with(
                core(&["label"]),
                label::account_value_words(
                    LabelPart::Name,
                    Some(name.as_str()),
                    account,
                    app_approval,
                ),
            ),
            Call::LabelAccountWord {
                account,
                word,
                app_approval,
            } => with(
                core(&["label"]),
                label::account_value_words(
                    LabelPart::Word,
                    Some(word.word()),
                    account,
                    app_approval,
                ),
            ),
            Call::LabelAccountIcon {
                account,
                icon,
                app_approval,
            } => with(
                core(&["label"]),
                label::account_value_words(
                    LabelPart::Icon,
                    Some(icon.as_str()),
                    account,
                    app_approval,
                ),
            ),
            Call::LabelAccountDefault {
                account,
                part,
                app_approval,
            } => with(
                core(&["label"]),
                label::account_value_words(*part, None, account, app_approval),
            ),
            Call::LabelReset {
                account,
                app_approval,
            } => with(core(&["label"]), label::reset_words(account, app_approval)),
            Call::LabelCustom { account } => core(&["label", "custom", account.as_str()]),
            Call::LabelApply {
                changes,
                app_approval,
            } => with(core(&["label"]), label::apply_words(changes, app_approval)),
            Call::LabelApplyPreview { changes } => {
                with(core(&["label"]), label::apply_preview_words(changes))
            }
            Call::TakesList { since } => with(core(&["takes", "list", "--since"]), [since.word()]),
            Call::TakesRelease { account, message } => {
                core(&["takes", "release", account.as_str(), message.as_str()])
            }
            Call::TakesGive {
                account,
                message,
                window,
            } => core(&[
                "takes",
                "give",
                account.as_str(),
                message.as_str(),
                "--window",
                window.as_str(),
            ]),
            Call::TakesKeep { account, message } => {
                core(&["takes", "keep", account.as_str(), message.as_str()])
            }
            Call::Taking {} => core(&["taking"]),
            Call::TakingChange {
                account,
                change,
                app_approval,
            } => with(
                core(&[]),
                taking::change_words(account.as_str(), *change, app_approval)?,
            ),
            // Search on this machine (0.35.0): its own module builds core's `search …` words.
            Call::SearchStatus {}
            | Call::SearchQuery { .. }
            | Call::SearchPeople { .. }
            | Call::SearchPerson { .. }
            | Call::SearchShow { .. }
            | Call::SearchIndex { .. }
            | Call::SearchRebuild { .. }
            | Call::SearchLink { .. }
            | Call::SearchUnlink { .. }
            | Call::SearchLabel { .. }
            | Call::SearchOn { .. }
            | Call::SearchOff {}
            | Call::SearchAccountsAdd { .. }
            | Call::SearchAccountsRemove { .. }
            | Call::SearchModelSet { .. }
            | Call::SearchModelNone {}
            | Call::SearchDeleteAll {}
            | Call::SearchFill {}
            | Call::SearchFillRun { .. }
            | Call::SearchAdd { .. }
            | Call::SearchAka { .. }
            | Call::SearchApart { .. } => return self.search_words(),
            // Test cases, real examples and a simpler version (0.37.0 round 3): their own module builds the words.
            Call::EventsWorkflowCasesList { .. }
            | Call::EventsWorkflowCaseShow { .. }
            | Call::EventsWorkflowCaseAdd { .. }
            | Call::EventsWorkflowCaseUpdate { .. }
            | Call::EventsWorkflowCaseRemove { .. }
            | Call::EventsWorkflowCasesForgetReal { .. }
            | Call::EventsWorkflowCasesRun { .. }
            | Call::EventsWorkflowExamples { .. }
            | Call::EventsWorkflowSimplify { .. }
            | Call::GmailSearch { .. }
            | Call::SlackSearch { .. } => return self.bench_words(),
            // MCP connections (0.35.0): their own module builds core's `connection …` words.
            Call::ConnectionList {}
            | Call::ConnectionShow { .. }
            | Call::ConnectionAdd { .. }
            | Call::ConnectionChange { .. }
            | Call::ConnectionRename { .. }
            | Call::ConnectionKeyReplace { .. }
            | Call::ConnectionRemove { .. }
            | Call::ConnectionMigrate { .. }
            | Call::ConnectionMigrateUndo { .. } => return self.connection_words(),
            // A channel put on this Mac (0.37.0): its own module builds core's `channel install` words.
            Call::ChannelInstall { .. } => {
                return self
                    .channel_install_words()
                    .ok_or_else(|| AppError::refused("that is not a channel's install"))
            }
            // Workspaces (0.37.0): their own module builds core's `workspace …` words.
            Call::TenantsList {}
            | Call::TenantShow { .. }
            | Call::TenantAdd { .. }
            | Call::TenantRemove { .. }
            | Call::TenantAdopt { .. }
            | Call::TenantLabel { .. }
            | Call::TenantMove { .. }
            | Call::TenantJobs { .. }
            | Call::EventsTenantAdopt { .. }
            | Call::EventsAiList { .. }
            | Call::EventsAiEnable { .. }
            | Call::EventsAiDisable { .. }
            | Call::EventsAiUses { .. }
            | Call::EventsLinearList { .. }
            | Call::EventsLinearCheck { .. }
            | Call::EventsLinearAdd { .. }
            | Call::EventsLinearKey { .. }
            | Call::EventsLinearTeams { .. }
            | Call::EventsLinearRemove { .. }
            | Call::EventsLinearUses { .. }
            | Call::EventsLinearConnectStart { .. }
            | Call::EventsLinearConnectWait { .. }
            | Call::EventsLinearConnectCancel { .. }
            | Call::EventsLinearAddApproved { .. }
            | Call::EventsLinearApprove { .. }
            | Call::OrgList {}
            | Call::OrgShow { .. }
            | Call::OrgCheck { .. }
            | Call::OrgAdd { .. }
            | Call::OrgUpdate { .. }
            | Call::OrgRemove { .. }
            | Call::AccountNames {}
            | Call::AccountName { .. }
            | Call::AccountNameReset { .. } => return self.tenant_words(),
            // Backups (0.37.0): their own module builds core's `backup …` words.
            Call::BackupList {} | Call::BackupCreate { .. } | Call::BackupRestore { .. } => {
                return self.backup_words()
            }
        })
    }

    /// A plain `cli` call's words: every call's own but Describe it's, which is refused (0.37.0 round 3, security review
    /// L5). Describe it runs only through `cli_stream`, whose Stop, idle end and quit end the CLI's whole process group,
    /// and the CLI then the `claude` it runs in a group of its own; `cli`'s watchdog would kill the CLI alone, and leave
    /// `claude` running with nobody watching it.
    pub fn cli_words(&self) -> Result<Words, AppError> {
        match self {
            Call::EventsWorkflowDescribe { .. } => Err(AppError::refused(
                "Describe it runs only as a streaming call, so Stop ends the Claude it runs",
            )),
            Call::JudgeLocalPull { .. } => Err(AppError::refused(
                "getting a model runs only as a streaming call, so it can take as long as it needs and Stop ends it",
            )),
            // These read a key from stdin. A plain call has none to give, and the CLI would wait for it.
            call if call.takes_linear_key() => Err(AppError::refused(
                "a Linear key goes through linear_key_call, on stdin",
            )),
            call if call.takes_channel_secret() => Err(AppError::refused(
                "a Slack app's client secret or a Resend key goes through channel_secret_call, on stdin",
            )),
            _ => self.words(),
        }
    }

    /// A streaming call's words (0.37.0 round 3 §1.11, `cli_stream`): the call's own, with `--progress ndjson`, and the
    /// streaming bound. Only Describe it streams in this release; every other call is refused here, before anything runs.
    pub fn stream_words(&self) -> Result<Words, AppError> {
        match self {
            Call::EventsWorkflowDescribe { .. } => Ok(Words {
                timeout: DESCRIBE_STREAM_TIMEOUT,
                ..with(
                    self.words()?,
                    ["--progress".to_string(), "ndjson".to_string()],
                )
            }),
            // Getting a local model (0.37.0, screens rework §9): its steps as `progress` frames, for as long as the
            // download takes.
            Call::JudgeLocalPull { .. } => Ok(Words {
                timeout: LOCAL_PULL_STREAM_TIMEOUT,
                ..with(
                    self.words()?,
                    ["--progress".to_string(), "ndjson".to_string()],
                )
            }),
            _ => Err(AppError::refused(
                "only Describe it and getting a local model stream their progress",
            )),
        }
    }

    /// The document the call hands the CLI on stdin (0.33.0), compact JSON: a target or a rule the editor wrote, or the
    /// draft Analyse reads; and since 0.36.0 a workflow to check or try, a project, a subscriber, or what Describe it is
    /// asked; and since 0.37.0 the rows `people match` reads and the person `search add` keeps. None for every other
    /// call, whose stdin stays closed.
    pub fn input(&self) -> Option<Vec<u8>> {
        match self {
            Call::EventsTargetAdd { document, .. } | Call::EventsTargetUpdate { document } => {
                Some(document.bytes())
            }
            Call::EventsRuleCreate { document } | Call::EventsRuleUpdate { document } => {
                Some(document.bytes())
            }
            Call::EventsRuleAnalyse {
                draft: Some(draft), ..
            } => Some(draft.bytes()),
            // Workflows (0.36.0): each document rides on stdin, never in argv.
            Call::EventsRuleCheck { document } | Call::EventsRuleTestFlow { document, .. } => {
                Some(document.bytes())
            }
            Call::EventsProjectAdd { document, .. } | Call::EventsProjectUpdate { document } => {
                Some(document.bytes())
            }
            // The lane's name, from the call's checked argument, after macOS confirmed the device's owner (B1's note): on
            // stdin, as the event service's own check reads it.
            Call::LaneBind { lane, .. } => Some(lane.as_str().as_bytes().to_vec()),
            // Moving a project names it alone (WS24): the words Rust writes, and nothing the window sent but its id.
            Call::EventsProjectMove { project_id, .. } => Some(
                serde_json::to_vec(&serde_json::json!({ "projectId": project_id.as_str() }))
                    .unwrap_or_default(),
            ),
            Call::EventsSubscriberAdd { document, .. }
            | Call::EventsSubscriberUpdate { document } => Some(document.bytes()),
            Call::EventsWorkflowDescribe { request, .. } => Some(request.bytes()),
            // Discover people (0.37.0): the rows to match, and a person to keep, each checked whole before it is written.
            Call::PeopleMatch { request } => Some(request.bytes()),
            Call::SearchAdd { request, .. } => Some(request.bytes()),
            // Discover workflows (0.37.0): one group to ask about, checked whole before it is written.
            Call::WorkflowDiscover { request } => Some(request.bytes()),
            // The hand-over (0.37.0): one finding to write up, checked whole before it is written.
            Call::WorkflowDiscoverWriteup { request } => Some(request.bytes()),
            // Kept findings' find (0.37.0): the workspace and the person's words, as compact JSON.
            Call::WorkflowFind { workspace, words } => Some(
                serde_json::to_vec(&WorkflowFindInput {
                    workspace: workspace.as_str(),
                    words: words.as_str(),
                })
                .unwrap_or_default(),
            ),
            // A case, a run of the cases, an examples request and a document to simplify (0.37.0 round 3).
            call if call.is_bench() => call.bench_input(),
            _ => None,
        }
    }

    /// Whether the call may come back `APPROVAL_PENDING` with a change the app prepared, to be opened in the terminal
    /// (DA10): the six change shapes, `update` (0.34.0), the label's four changes without the app's approval (0.34.0) and
    /// its icon and name once (0.37.0),
    /// a Slack style of `labelled` (0.34.0's account page; `app` applies at once), and a taking change that loosens or
    /// one of Search's three loosenings, or an MCP connection's addition, change of parts, migration or its undo, each
    /// without the app's approval (0.35.0), and only those.
    pub fn prepares_change(&self) -> bool {
        matches!(
            self,
            Call::UpdateLevel { .. }
                | Call::UpdateRollback {}
                | Call::UpdateBackgroundJob { on: true }
                | Call::McpInstall { .. }
                | Call::Update { .. }
                | Call::AccountRemove { .. }
                | Call::BehaviourAllow { .. }
                | Call::BehaviourClear { .. }
                | Call::LabelWord {
                    app_approval: None,
                    ..
                }
                | Call::LabelName {
                    app_approval: None,
                    ..
                }
                | Call::LabelRuleAdd {
                    app_approval: None,
                    ..
                }
                | Call::LabelRuleRemove {
                    app_approval: None,
                    ..
                }
                | Call::LabelIcon {
                    app_approval: None,
                    ..
                }
                | Call::LabelRepeatName {
                    app_approval: None,
                    ..
                }
                | Call::LabelShow {
                    app_approval: None,
                    ..
                }
                | Call::LabelAccountName {
                    app_approval: None,
                    ..
                }
                | Call::LabelAccountWord {
                    app_approval: None,
                    ..
                }
                | Call::LabelAccountIcon {
                    app_approval: None,
                    ..
                }
                | Call::LabelAccountDefault {
                    app_approval: None,
                    ..
                }
                | Call::LabelReset {
                    app_approval: None,
                    ..
                }
                | Call::LabelApply {
                    app_approval: None,
                    ..
                }
                | Call::LabelStyle {
                    style: SlackStyle::Labelled,
                    ..
                }
        ) || matches!(
            self,
            Call::TakingChange {
                change,
                app_approval: None,
                ..
            } if change.can_loosen()
        ) || self.prepares_search_change()
            || self.prepares_connection_change()
            || self.prepares_org_change()
            || self.prepares_account_change()
            || self.prepares_sign_in_change()
            || self.prepares_retention_change()
            || self.prepares_tenant_move()
            || self.prepares_channel_install()
    }

    /// The CLI version the call needs (DA12), when it needs a later one than any the app supports.
    pub fn needs(&self) -> Option<&'static str> {
        match self {
            // Naming a workspace or a connection is what only a release with workspaces reads, and so are the person's
            // reads and acts on a folder and a project's workspace (WS24, WS33, WS38).
            Call::EventsTargetAdd {
                tenant: Some(_), ..
            }
            | Call::EventsProjectAdd {
                tenant: Some(_), ..
            }
            | Call::EventsSubscriberAdd {
                tenant: Some(_), ..
            }
            | Call::EventsProjectFolder { .. }
            | Call::EventsProjectUses { .. }
            | Call::EventsProjectMove { .. }
            | Call::IntegrationAllowFolder { .. }
            | Call::IntegrationFoldersTicket {}
            | Call::EventsWorkflowDescribe {
                tenant: Some(_), ..
            }
            | Call::EventsRuleAnalyse {
                tenant: Some(_), ..
            }
            | Call::IntegrationShow {
                connection: Some(_),
                ..
            } => Some(TENANTS_VERSION),
            Call::EventsWorkflowDescribe { request, .. } if request.is_conversation() => {
                Some(DESCRIBE_CONVERSATION_VERSION)
            }
            Call::EventsWorkflowDescribeForget { .. } => Some(DESCRIBE_CONVERSATION_VERSION),
            Call::Behaviour {}
            | Call::BehaviourAllow { .. }
            | Call::BehaviourClear { .. }
            | Call::ProfileView { .. }
            | Call::ProfileInit { .. } => Some("0.22.0"),
            Call::StandingList {} | Call::StandingRevoke { .. } | Call::StandingOff {} => {
                Some("0.23.0")
            }
            Call::UpdateStatus {} => Some("0.24.0"),
            Call::EventsJudgeModelStatus { .. } | Call::EventsJudgeKindDisable { .. } => {
                Some(LAYA_JUDGE_VERSION)
            }
            Call::JudgeKindsList {} | Call::JudgesList {} | Call::JudgeKindDisable { .. } => {
                Some(JUDGE_KINDS_VERSION)
            }
            Call::ActivitySessions { .. } | Call::ActivityShow { .. } => Some(ACTIVITY_VERSION),
            Call::ActivityFolders(_) => Some(ACTIVITY_FOLDERS_VERSION),
            Call::QueueList { .. }
            | Call::QueueCounts {}
            | Call::QueueDone { .. }
            | Call::QueueDismiss { .. }
            | Call::QueueReopen { .. }
            | Call::QueueClear {} => Some(QUEUE_VERSION),
            Call::LaneList {} | Call::LaneUnbind { .. } => Some(LANES_VERSION),
            Call::EventsDeliveryShow { .. } | Call::EventsDryrunShow { .. } => {
                Some(DELIVERY_DETAIL_VERSION)
            }
            Call::ProviderKeyRemove {
                provider: KeyProvider::Vercel | KeyProvider::Openai,
            }
            | Call::JudgeSetup { route: Some(_), .. } => Some(JUDGE_LOCAL_STATUS_VERSION),
            Call::ProviderKeyRemove { provider } if !provider.since_judge_setup() => {
                Some(RULE_EDITOR_VERSION)
            }
            Call::ProviderList {} | Call::ProviderKeyRemove { .. } | Call::JudgeSetup { .. } => {
                Some(JUDGE_SETUP_VERSION)
            }
            Call::McpUninstall { .. } => Some(MCP_UNINSTALL_VERSION),
            Call::McpInstall { server, .. } | Call::McpInstallApproved { server, .. }
                if server.several() =>
            {
                Some(MCP_SEVERAL_VERSION)
            }
            Call::McpInstallApproved { .. } => Some(MCP_APP_APPROVAL_VERSION),
            // `--no-backup` came with backups.
            Call::Update { no_backup: true }
            | Call::UpdateApproved {
                no_backup: true, ..
            } => Some(BACKUP_VERSION),
            Call::UpdateCheck {} | Call::Update { .. } | Call::UpdateApproved { .. } => {
                Some(UPDATE_APP_APPROVAL_VERSION)
            }
            Call::BehaviourAllowApproved { .. }
            | Call::BehaviourClearApproved { .. }
            | Call::LabelStyleApproved { .. } => Some(ACCOUNT_APP_APPROVAL_VERSION),
            Call::EventsMessagesList { .. }
            | Call::EventsMessageShow { .. }
            | Call::ActivityItems { .. } => Some(MESSAGES_VERSION),
            Call::EventsTargetsList {}
            | Call::EventsTargetAdd { .. }
            | Call::EventsTargetUpdate { .. }
            | Call::EventsRuleCreate { .. }
            | Call::EventsRuleUpdate { .. }
            | Call::EventsRuleEnable { .. }
            | Call::EventsApprovalView { .. }
            | Call::EventsRuleApprove { .. }
            | Call::EventsRuleAnalyse { .. }
            | Call::IntegrationShow { .. }
            | Call::IntegrationSetAgentSessions { .. }
            | Call::JudgeShow { .. }
            | Call::SessionQueueList {}
            | Call::SessionQueueDrop { .. }
            | Call::EventsEnableAll {} => Some(RULE_EDITOR_VERSION),
            Call::EventsCollectionApprove { .. } | Call::EventsDisableAll {} => {
                Some(COLLECTION_SWITCH_VERSION)
            }
            Call::EventsSessionsList {}
            | Call::EventsSessionEvents { .. }
            | Call::ActivityTranscript { .. } => Some(SESSION_READS_VERSION),
            Call::EventsSessionsStarted {}
            | Call::EventsSessionShow { .. }
            | Call::EventsSessionStop { .. }
            | Call::EventsSessionSummary { .. }
            | Call::IntegrationSessionsOn {}
            | Call::IntegrationSessionsOff {} => Some(NATIVE_SESSIONS_VERSION),
            Call::EventsRuleCheck { .. }
            | Call::EventsRuleShowVersion { .. }
            | Call::EventsRuleTestFlow { .. }
            | Call::EventsRunsList { .. }
            | Call::EventsRunShow { .. }
            | Call::EventsRunCancel { .. }
            | Call::EventsProjectsList {}
            | Call::EventsProjectShow { .. }
            | Call::EventsProjectAdd { .. }
            | Call::EventsProjectUpdate { .. }
            | Call::EventsProjectRemove { .. }
            | Call::EventsProjectScan { .. }
            | Call::EventsWorkflowDescribe { .. }
            | Call::EventsWorkflowEventsList {}
            | Call::EventsSubscribersList {}
            | Call::EventsSubscriberAdd { .. }
            | Call::EventsSubscriberUpdate { .. }
            | Call::EventsSubscriberRemove { .. }
            | Call::EventsSubscriberEnable { .. }
            | Call::EventsSubscriberApprove { .. } => Some(WORKFLOWS_VERSION),
            Call::LabelWord { .. }
            | Call::LabelName { .. }
            | Call::LabelRuleAdd { .. }
            | Call::LabelRuleRemove { .. } => Some(LABEL_APP_APPROVAL_VERSION),
            Call::LabelIcon { .. }
            | Call::LabelRepeatName { .. }
            | Call::LabelShow { .. }
            | Call::LabelAccountName { .. }
            | Call::LabelAccountWord { .. }
            | Call::LabelAccountIcon { .. }
            | Call::LabelAccountDefault { .. }
            | Call::LabelReset { .. }
            | Call::LabelCustom { .. }
            | Call::LabelApply { .. }
            | Call::LabelApplyPreview { .. } => Some(LABEL_LOOK_VERSION),
            Call::TakesList { .. }
            | Call::TakesRelease { .. }
            | Call::TakesGive { .. }
            | Call::TakesKeep { .. }
            | Call::Taking {}
            | Call::TakingChange { .. } => Some(TAKING_VERSION),
            // Several accounts kept under one approval is what only core 0.37.0 reads; one is Search's own.
            Call::SearchAccountsAdd { accounts, .. } if accounts.several() => {
                Some(SEARCH_SEVERAL_ACCOUNTS_VERSION)
            }
            // Fill from the past 30 days is what only core 0.37.0 has.
            Call::SearchFill {} | Call::SearchFillRun { .. } => Some(SEARCH_FILL_VERSION),
            // Profiles, and Discover people's reads and merge agent, are what only 0.37.0 has.
            Call::SearchAdd { .. }
            | Call::SearchAka { .. }
            | Call::SearchApart { .. }
            | Call::SearchLink {
                forget_apart: true, ..
            } => Some(SEARCH_PROFILES_VERSION),
            Call::MailPeople { .. }
            | Call::SlackConversationPeople { .. }
            | Call::LinearPeople { .. }
            | Call::ActivityPeople { .. }
            | Call::PeopleMatch { .. }
            | Call::SlackManifest { .. } => Some(DISCOVER_PEOPLE_VERSION),
            Call::SlackYourThreads { .. }
            | Call::MailYourThreads { .. }
            | Call::ActivityWrites { .. }
            | Call::WorkflowDiscover { .. }
            | Call::WorkflowDiscoverWriteup { .. }
            | Call::WorkflowFindingsList { .. }
            | Call::WorkflowFindingShow { .. }
            | Call::WorkflowFindingWriteup { .. }
            | Call::WorkflowFindingRemove { .. }
            | Call::WorkflowFindingRestore { .. }
            | Call::WorkflowFindingMade { .. }
            | Call::WorkflowFind { .. } => Some(DISCOVER_WORKFLOWS_VERSION),
            call if call.is_search() => Some(SEARCH_VERSION),
            call if call.is_connection() => Some(CONNECTIONS_VERSION),
            call if call.is_tenant() => Some(TENANTS_VERSION),
            call if call.is_bench() => Some(BENCH_VERSION),
            Call::SlackPeople { .. } => Some(SLACK_PEOPLE_VERSION),
            Call::SlackChannels { .. } | Call::SlackChannelList { .. } => {
                Some(SLACK_CHANNELS_VERSION)
            }
            Call::JudgeLocalPull { .. } => Some(JUDGE_LOCAL_PULL_VERSION),
            Call::EventsDeliveryResend { .. } => Some(DELIVERY_RESEND_VERSION),
            Call::LaneBind { .. } => Some(LANE_BIND_APP_VERSION),
            Call::LayaSetup {} => Some(LAYA_SETUP_VERSION),
            Call::ChannelInstall { .. } => Some(CHANNEL_INSTALL_VERSION),
            // The channels' own approval in the app is 0.37.0's; a start without one is as old as the two-step sign-in. So
            // is an own app's Client ID, port and client secret from the app, and Resend's key on stdin.
            Call::SignInStart {
                app_approval: Some(_),
                ..
            }
            | Call::SignInStart {
                client_id: Some(_), ..
            }
            | Call::SignInStart { port: Some(_), .. }
            | Call::SignInStart {
                client_secret: true,
                ..
            } => Some(SIGN_IN_APP_APPROVAL_VERSION),
            Call::ResendAccountAdd { .. } => Some(RESEND_KEY_STDIN_VERSION),
            Call::ActivityRetention {
                app_approval: Some(_),
                ..
            } => Some(ACTIVITY_RETENTION_APP_VERSION),
            Call::ActivityRetention { .. } => Some(ACTIVITY_VERSION),
            Call::UpdateLevelApproved { .. }
            | Call::UpdateRollbackApproved { .. }
            | Call::UpdateBackgroundJobApproved { .. } => {
                Some(UPDATE_SETTINGS_APP_APPROVAL_VERSION)
            }
            Call::AccountRemoveApproved { .. }
            | Call::AccountPolicy {
                app_approval: Some(_),
                ..
            }
            | Call::SlackModeSet {
                app_approval: Some(_),
                ..
            } => Some(ACCOUNT_CHANGE_APP_APPROVAL_VERSION),
            Call::JudgeLocalStatus { .. } | Call::JudgeRoutes {} => {
                Some(JUDGE_LOCAL_STATUS_VERSION)
            }
            Call::ApprovalShow { .. } | Call::ApprovalAnswer { .. } => {
                Some(crate::app_approvals::APP_APPROVE_VERSION)
            }
            Call::BackupBeforeUpdate {}
            | Call::BackupList {}
            | Call::BackupCreate { .. }
            | Call::BackupRestore { .. } => Some(BACKUP_VERSION),
            _ => None,
        }
    }
}

/// The events service's `session hand-over <id>` (native sessions design 2026-11-21 §6.3): marked before Open session
/// opens anything. No call of the window's runs it: only `terminal`'s resume path, whose command is built from its answer.
pub fn session_hand_over(session: &ClaudeSessionId) -> Words {
    events(&["session", "hand-over", session.as_str()])
}

/// The events service's `session hand-over <id> --check` (§6.1, §6.3): what the hand-over would open — the worktree
/// and the checked program — with nothing handed over, or why it cannot be. Open session asks it first, and builds the
/// command from it, so a session is never handed over without one.
pub fn session_hand_over_check(session: &ClaudeSessionId) -> Words {
    events(&["session", "hand-over", session.as_str(), "--check"])
}

/// The event service itself, as the app starts it (0.27.0 D2): `<data>/launch/events-daemon run` with the pins, and
/// without `--json`, since it prints nothing to read. It is no `Call`: the window cannot ask for it, and `runner::run`
/// would stop it at its timeout. Only `event_service` starts it, detached.
pub fn service_run() -> Words {
    events(&["run"])
}

/// The events service's `provider key set <provider>` (0.32.0, owner decision 2026-10-26; Anthropic and Linear since
/// 0.33.0): the one command whose input is a secret. It is no `Call`, so no word the window sends can carry a key:
/// `provider_key_set` builds these words and hands the key to the CLI on stdin (`runner::run_with_input`), never in argv.
pub fn provider_key_set(provider: KeyProvider) -> Words {
    events(&["provider", "key", "set", provider.word()])
}

/// One of every call the allow-list knows, with the JSON the UI sends for it: the rows of the plan's table.
#[cfg(test)]
pub(crate) fn samples() -> Vec<(Call, serde_json::Value)> {
    use serde_json::json;
    let values = [
        json!({ "kind": "version", "product": "core" }),
        json!({ "kind": "version", "product": "events-daemon" }),
        json!({ "kind": "approvalsPending" }),
        json!({ "kind": "approvalsFinished", "state": "approved" }),
        json!({ "kind": "approvalsFinished", "state": "used" }),
        json!({ "kind": "approvalsFinished", "state": "failed" }),
        json!({ "kind": "approvalsFinished", "state": "unknown" }),
        json!({ "kind": "approvalsFinished", "state": "expired" }),
        json!({ "kind": "approvalsFinished", "state": "revoked" }),
        json!({ "kind": "approvalRevoke", "approvalId": ID }),
        json!({ "kind": "approvalShow", "approver": "gmail", "approvalId": ID }),
        json!({ "kind": "approvalShow", "approver": "core", "approvalId": ID }),
        json!({ "kind": "approvalAnswer", "approvalId": ID }),
        json!({ "kind": "approvalAnswer", "approvalId": ID, "place": { "choice": "other", "folder": "~/work/acme-site" } }),
        json!({ "kind": "approvalSetAnswer", "answers": [
            { "kind": "behaviourAllowApproved", "account": "example/gmail", "acts": "send", "approvalId": ID },
            { "kind": "updateLevelApproved", "level": "never", "approvalId": "ap_0123456789ABCDEFGHJKMNPQRT" }
        ] }),
        json!({ "kind": "updateStatus" }),
        json!({ "kind": "updatePause", "days": 1 }),
        json!({ "kind": "updatePause", "days": 7 }),
        json!({ "kind": "updatePause", "days": 14 }),
        json!({ "kind": "updateResume" }),
        json!({ "kind": "updateLevel", "level": "auto" }),
        json!({ "kind": "updateLevel", "level": "every-14-days" }),
        json!({ "kind": "updateLevel", "level": "never" }),
        json!({ "kind": "updateRollback" }),
        json!({ "kind": "updateBackgroundJob", "on": true }),
        json!({ "kind": "updateBackgroundJob", "on": false }),
        json!({ "kind": "backupBeforeUpdate" }),
        json!({ "kind": "backupList" }),
        json!({ "kind": "backupCreate", "reason": "by hand" }),
        json!({ "kind": "backupRestore", "id": "20261120T081400Z-0.36.2-to-0.37.0" }),
        json!({ "kind": "backupRestore", "id": "before-restore" }),
        json!({ "kind": "activityRetention", "days": 90 }),
        json!({ "kind": "activityRetention", "days": 7, "appApproval": ID }),
        json!({ "kind": "updateLevelApproved", "level": "never", "approvalId": ID }),
        json!({ "kind": "updateRollbackApproved", "approvalId": ID }),
        json!({ "kind": "updateBackgroundJobApproved", "approvalId": ID }),
        json!({ "kind": "doctor", "product": "core" }),
        json!({ "kind": "doctor", "product": "gmail" }),
        json!({ "kind": "doctor", "product": "slack" }),
        json!({ "kind": "doctor", "product": "resend" }),
        json!({ "kind": "doctor", "product": "whatsapp" }),
        json!({ "kind": "doctor", "product": "events-daemon" }),
        json!({ "kind": "accounts", "product": "gmail" }),
        json!({ "kind": "accounts", "product": "slack" }),
        json!({ "kind": "accounts", "product": "resend" }),
        json!({ "kind": "accountRemove", "product": "gmail", "account": "example/gmail" }),
        json!({ "kind": "accountRemove", "product": "slack", "account": "example/slack" }),
        json!({ "kind": "accountRemove", "product": "resend", "account": "example/resend" }),
        json!({ "kind": "accountRemoveApproved", "product": "slack", "account": "example/slack", "approvalId": ID }),
        json!({ "kind": "accountPolicy", "product": "gmail", "account": "example/gmail", "send": "chat" }),
        json!({ "kind": "accountPolicy", "product": "resend", "account": "example/resend", "mode": "send", "change": "chat", "appApproval": ID }),
        json!({ "kind": "slackModeSet", "account": "example/slack", "mode": "send" }),
        json!({ "kind": "slackModeSet", "account": "example/slack", "mode": "read" }),
        json!({ "kind": "label" }),
        json!({ "kind": "behaviour" }),
        json!({ "kind": "behaviourAllow", "account": "example/slack", "acts": "reply,reaction" }),
        json!({ "kind": "behaviourAllow", "account": "example/gmail", "acts": "none", "conversation": "@example.com" }),
        json!({ "kind": "behaviourClear", "account": "example/slack" }),
        json!({ "kind": "behaviourClear", "account": "example/slack", "conversation": "C0123ABCD" }),
        json!({ "kind": "behaviourAllowApproved", "account": "example/slack", "acts": "post,reply", "approvalId": ID }),
        json!({ "kind": "behaviourAllowApproved", "account": "example/gmail", "acts": "reply", "conversation": "@example.com", "approvalId": ID }),
        json!({ "kind": "behaviourClearApproved", "account": "example/slack", "approvalId": ID }),
        json!({ "kind": "behaviourClearApproved", "account": "example/gmail", "conversation": "@example.com", "approvalId": ID }),
        json!({ "kind": "labelStyle", "account": "example/slack", "style": "app" }),
        json!({ "kind": "labelStyle", "account": "example/slack", "style": "labelled" }),
        json!({ "kind": "labelStyleApproved", "account": "example/slack", "style": "labelled", "approvalId": ID }),
        json!({ "kind": "profileView", "account": "example/gmail-work" }),
        json!({ "kind": "profileInit" }),
        json!({ "kind": "profileInit", "account": "example/gmail", "conversation": "someone@example.com" }),
        json!({ "kind": "standingList" }),
        json!({ "kind": "standingRevoke", "id": ID }),
        json!({ "kind": "standingOff" }),
        json!({ "kind": "eventsStatus" }),
        json!({ "kind": "eventsPause" }),
        json!({ "kind": "eventsResume" }),
        json!({ "kind": "eventsRules" }),
        json!({ "kind": "eventsDeliveries" }),
        json!({ "kind": "eventsStop" }),
        json!({ "kind": "eventsJudgeModelStatus" }),
        json!({ "kind": "eventsJudgeKindDisable" }),
        json!({ "kind": "judgeKindsList" }),
        json!({ "kind": "judgesList" }),
        json!({ "kind": "judgeKindDisable", "judgeKind": "typesafe" }),
        json!({ "kind": "judgeKindDisable", "judgeKind": "local-endpoint" }),
        json!({ "kind": "activitySessions", "since": "7d" }),
        json!({ "kind": "activitySessions", "since": "30d" }),
        json!({ "kind": "activitySessions", "since": { "today": TODAY } }),
        json!({ "kind": "activitySessions", "since": "24h" }),
        json!({ "kind": "activityFolders", "since": FOLDERS_SINCE, "until": FOLDERS_UNTIL }),
        json!({ "kind": "activityShow", "session": SESSION, "since": "7d" }),
        json!({
            "kind": "activityShow",
            "session": SESSION,
            "since": { "today": TODAY },
            "activityKind": "read",
            "channel": "gmail",
            "account": "example/gmail",
            "outcome": "refused"
        }),
        json!({ "kind": "queueList", "state": "open" }),
        json!({ "kind": "queueList", "state": "done" }),
        json!({ "kind": "queueList", "state": "dismissed" }),
        json!({ "kind": "queueList", "state": "all" }),
        json!({
            "kind": "queueList",
            "state": "open",
            "rule": "rule-1",
            "channel": "slack",
            "since": "7d",
            "limit": 100
        }),
        json!({ "kind": "queueCounts" }),
        json!({ "kind": "queueDone", "itemId": QUEUE_ITEM }),
        json!({ "kind": "queueDismiss", "itemId": QUEUE_ITEM }),
        json!({ "kind": "queueReopen", "itemId": QUEUE_ITEM }),
        json!({ "kind": "queueClear" }),
        json!({ "kind": "laneList" }),
        json!({ "kind": "laneUnbind", "lane": "david" }),
        json!({ "kind": "laneBind", "lane": "david", "window": "3f9a1c2e7b4d5a60" }),
        json!({ "kind": "eventsRuleShow", "ruleId": "mail-subject" }),
        json!({ "kind": "eventsRuleDisable", "ruleId": "mail-subject" }),
        json!({ "kind": "eventsRuleRemove", "ruleId": "mail-subject" }),
        json!({ "kind": "eventsDeliveryShow", "deliveryId": DELIVERY }),
        json!({ "kind": "eventsDryrunShow", "deliveryId": DELIVERY }),
        json!({ "kind": "eventsDeliveryRetry", "deliveryId": DELIVERY }),
        json!({ "kind": "eventsDeliveryDrop", "deliveryId": DELIVERY }),
        json!({ "kind": "eventsDeliveryResend", "deliveryId": DELIVERY }),
        json!({ "kind": "layaSetup" }),
        json!({ "kind": "providerList" }),
        json!({ "kind": "judgeRoutes" }),
        json!({ "kind": "judgeLocalStatus", "url": "http://127.0.0.1:11434", "model": "nimble" }),
        json!({ "kind": "judgeLocalPull", "url": "http://127.0.0.1:11434", "model": "nimble" }),
        json!({ "kind": "providerKeyRemove", "provider": "typesafe" }),
        json!({ "kind": "providerKeyRemove", "provider": "openrouter" }),
        json!({ "kind": "judgeSetup", "judgeKind": "typesafe", "provider": "typesafe" }),
        json!({ "kind": "judgeSetup", "judgeKind": "typesafe", "provider": "openrouter" }),
        json!({ "kind": "judgeSetup", "judgeKind": "typesafe", "provider": "vercel" }),
        json!({ "kind": "judgeSetup", "judgeKind": "typesafe", "route": "jev-1.14-typesafe" }),
        json!({ "kind": "judgeSetup", "judgeKind": "decision-model", "route": "decider-1.2-vercel" }),
        json!({ "kind": "judgeSetup", "judgeKind": "local-endpoint", "url": "http://127.0.0.1:11434" }),
        json!({
            "kind": "judgeSetup",
            "judgeKind": "local-endpoint",
            "url": "http://[::1]:8080",
            "model": "nimble"
        }),
        json!({ "kind": "channels" }),
        json!({ "kind": "mcpInstall", "client": "claude-code", "server": "gmail" }),
        json!({ "kind": "mcpUninstall", "client": "cursor", "server": "events" }),
        json!({ "kind": "mcpInstallApproved", "client": "claude-code", "server": "gmail", "approvalId": ID }),
        json!({ "kind": "mcpInstall", "client": "codex", "server": ["core", "gmail", "events"] }),
        json!({ "kind": "mcpInstallApproved", "client": "codex", "server": ["core", "gmail", "events"], "approvalId": ID }),
        json!({ "kind": "updateCheck" }),
        json!({ "kind": "update" }),
        json!({ "kind": "updateApproved", "approvalId": ID }),
        json!({ "kind": "update", "noBackup": true }),
        json!({ "kind": "updateApproved", "approvalId": ID, "noBackup": true }),
        json!({ "kind": "eventsMessagesList", "since": SINCE_MS }),
        json!({ "kind": "eventsMessagesList", "since": SINCE_MS, "before": BEFORE_MS, "limit": 100 }),
        json!({ "kind": "eventsMessagesList", "since": SINCE_MS, "before": "1792972800000:0123456789abcdef0123456789abcdef" }),
        json!({ "kind": "eventsMessageShow", "eventId": EVENT_ID }),
        json!({ "kind": "activityItems", "since": SINCE_MS }),
        json!({ "kind": "activityItems", "since": SINCE_MS, "ids": ["18c2f0a1b2c3d4e5", "C0123ABCD/1792886400.000100"] }),
        json!({ "kind": "providerKeyRemove", "provider": "anthropic" }),
        json!({ "kind": "providerKeyRemove", "provider": "linear" }),
        json!({ "kind": "eventsTargetsList" }),
        json!({ "kind": "eventsTargetAdd", "document": TARGET_DOCUMENT.clone() }),
        json!({ "kind": "eventsTargetAdd", "document": TARGET_DOCUMENT.clone(), "tenant": "acme" }),
        json!({ "kind": "eventsTargetUpdate", "document": TARGET_DOCUMENT.clone() }),
        json!({ "kind": "eventsRuleCreate", "document": RULE_DOCUMENT.clone() }),
        json!({ "kind": "eventsRuleUpdate", "document": RULE_DOCUMENT.clone() }),
        json!({ "kind": "eventsRuleEnable", "ruleId": "invoices", "version": 3 }),
        json!({ "kind": "eventsApprovalView", "approvalId": ID, "digest": DIGEST }),
        json!({ "kind": "eventsRuleApprove", "approvalId": ID, "digest": DIGEST }),
        json!({ "kind": "eventsRuleAnalyse", "ruleId": "invoices" }),
        json!({ "kind": "eventsRuleAnalyse", "ruleId": "invoices", "draft": RULE_DOCUMENT.clone() }),
        json!({ "kind": "eventsRuleAnalyse", "ruleId": "invoices", "provider": "anthropic" }),
        json!({
            "kind": "eventsRuleAnalyse",
            "ruleId": "invoices",
            "draft": RULE_DOCUMENT.clone(),
            "provider": "openrouter"
        }),
        json!({ "kind": "integrationShow", "integration": "linear" }),
        json!({ "kind": "integrationShow", "integration": "agent-sessions" }),
        json!({ "kind": "integrationShow", "integration": "linear", "team": "CUE" }),
        json!({ "kind": "integrationSetAgentSessions", "relayHome": "default" }),
        json!({ "kind": "integrationSetAgentSessions", "relayHome": "/example/home/.local/state/agent-relay" }),
        json!({ "kind": "integrationAllowFolder", "folder": "/example/home/work/acme (old) site" }),
        json!({ "kind": "integrationFoldersTicket" }),
        json!({ "kind": "sessionQueueList" }),
        json!({ "kind": "sessionQueueDrop", "deliveryId": DELIVERY }),
        json!({ "kind": "judgeShow", "judgeId": "jev" }),
        json!({ "kind": "judgeShow", "judgeId": "local-model", "version": 2 }),
        json!({ "kind": "labelWord", "word": "assistant" }),
        json!({ "kind": "labelWord", "word": "AI", "appApproval": ID }),
        json!({ "kind": "labelName", "name": "Jo Example" }),
        json!({ "kind": "labelName", "name": "Jo Example", "appApproval": ID }),
        json!({ "kind": "labelRuleAdd", "account": "example/slack", "kinds": "reaction", "as": "me" }),
        json!({ "kind": "labelRuleAdd", "account": "example/gmail", "conversation": "@example.com", "as": "me", "appApproval": ID }),
        json!({ "kind": "labelRuleRemove", "account": "example/slack", "as": "me" }),
        json!({ "kind": "labelRuleRemove", "account": "example/slack", "conversation": "C0123ABCD", "kinds": "reply,reaction", "as": "agent", "appApproval": ID }),
        json!({ "kind": "labelIcon", "icon": "🤖" }),
        json!({ "kind": "labelIcon", "icon": "none", "appApproval": ID }),
        json!({ "kind": "labelRepeatName", "account": "example/slack", "on": false }),
        json!({ "kind": "labelRepeatName", "account": "example/slack", "on": true, "appApproval": ID }),
        json!({ "kind": "labelShow", "part": "word", "to": "off" }),
        json!({ "kind": "labelShow", "part": "icon", "to": "default", "account": "example/gmail", "appApproval": ID }),
        json!({ "kind": "labelAccountName", "account": "example/gmail", "name": "Jo Ops" }),
        json!({ "kind": "labelAccountWord", "account": "example/slack", "word": "twin", "appApproval": ID }),
        json!({ "kind": "labelAccountIcon", "account": "example/gmail", "icon": "🦉" }),
        json!({ "kind": "labelAccountDefault", "account": "example/gmail", "part": "name" }),
        json!({ "kind": "labelReset", "account": "example/slack" }),
        json!({ "kind": "labelCustom", "account": "example/gmail" }),
        json!({ "kind": "labelApply", "changes": [{ "change": "show", "part": "word", "to": "off" }, { "change": "custom", "account": "example/gmail" }] }),
        json!({ "kind": "labelApply", "changes": [{ "change": "accountName", "account": "example/gmail", "name": "Jo Ops" }], "appApproval": ID }),
        json!({ "kind": "labelApplyPreview", "changes": [{ "change": "reset", "account": "example/slack" }] }),
        json!({ "kind": "eventsEnableAll" }),
        json!({ "kind": "eventsCollectionApprove", "approvalId": ID, "digest": DIGEST }),
        json!({ "kind": "eventsDisableAll" }),
        json!({ "kind": "eventsRuleCheck", "document": RULE_DOCUMENT.clone() }),
        json!({ "kind": "eventsRuleShowVersion", "ruleId": "client-asks", "version": 4 }),
        json!({ "kind": "eventsRuleTestFlow", "document": RULE_DOCUMENT.clone(), "example": "gmail.message.received@1:0", "outcomes": {} }),
        json!({ "kind": "eventsRuleTestFlow", "document": RULE_DOCUMENT.clone(), "example": "slack.message.posted@1:2", "outcomes": { "route": "chosen", "find": "busy" } }),
        json!({ "kind": "eventsRunsList" }),
        json!({ "kind": "eventsRunsList", "ruleId": "client-asks", "state": "waiting" }),
        json!({ "kind": "eventsRunShow", "runId": RUN }),
        json!({ "kind": "eventsRunCancel", "runId": RUN, "interrupt": false }),
        json!({ "kind": "eventsRunCancel", "runId": RUN, "interrupt": true }),
        json!({ "kind": "eventsProjectsList" }),
        json!({ "kind": "eventsSessionsList" }),
        json!({ "kind": "eventsSessionEvents", "session": RELAY_SESSION }),
        json!({ "kind": "eventsSessionsStarted" }),
        json!({ "kind": "eventsSessionShow", "session": STARTED_SESSION }),
        json!({ "kind": "eventsSessionStop", "session": STARTED_SESSION }),
        json!({ "kind": "eventsSessionSummary", "answer": "drop", "runId": RUN, "stepId": "close" }),
        json!({ "kind": "eventsSessionSummary", "answer": "release", "runId": RUN, "stepId": "close" }),
        json!({ "kind": "activityTranscript", "session": SESSION }),
        json!({ "kind": "integrationSessionsOn" }),
        json!({ "kind": "integrationSessionsOff" }),
        json!({ "kind": "eventsProjectShow", "projectId": "acme-site" }),
        json!({ "kind": "eventsProjectAdd", "document": PROJECT_DOCUMENT.clone() }),
        json!({ "kind": "eventsProjectUpdate", "document": PROJECT_DOCUMENT.clone() }),
        json!({ "kind": "eventsProjectRemove", "projectId": "acme-site" }),
        json!({ "kind": "eventsProjectScan", "roots": [] }),
        json!({ "kind": "eventsProjectScan", "roots": ["/example/home/work", "/example/home/code"] }),
        json!({ "kind": "eventsProjectAdd", "document": PROJECT_DOCUMENT.clone(), "tenant": "acme" }),
        json!({ "kind": "eventsProjectFolder", "path": "/example/home/work/acme site [1]", "tenant": "acme" }),
        json!({ "kind": "eventsProjectUses", "projectId": "acme-site" }),
        json!({ "kind": "eventsProjectMove", "projectId": "acme-site", "tenant": "northwind" }),
        json!({ "kind": "eventsWorkflowDescribe", "request": DESCRIBE_REQUEST.clone(), "provider": "claude-cli" }),
        json!({ "kind": "eventsWorkflowDescribe", "request": DESCRIBE_REQUEST.clone(), "provider": "anthropic" }),
        json!({ "kind": "eventsWorkflowEventsList" }),
        json!({ "kind": "eventsSubscribersList" }),
        json!({ "kind": "eventsSubscriberAdd", "document": SUBSCRIBER_DOCUMENT.clone() }),
        json!({ "kind": "eventsSubscriberAdd", "document": SUBSCRIBER_DOCUMENT.clone(), "tenant": "acme" }),
        json!({ "kind": "eventsSubscriberUpdate", "document": SUBSCRIBER_DOCUMENT.clone() }),
        json!({ "kind": "eventsSubscriberRemove", "subscriberId": "events-dashboard" }),
        json!({ "kind": "eventsSubscriberEnable", "subscriberId": "events-dashboard", "version": 2 }),
        json!({ "kind": "eventsSubscriberApprove", "approvalId": ID, "digest": DIGEST }),
        json!({ "kind": "takesList", "since": "30d" }),
        json!({ "kind": "takesRelease", "account": "example/slack", "message": "C0123ABCD/1792886400.000100" }),
        json!({ "kind": "takesGive", "account": "example/gmail", "message": "18c2f0a1b2c3d4e5", "window": SESSION }),
        json!({ "kind": "takesKeep", "account": "example/resend", "message": "4f1c2d3e-5a6b-4c7d-8e9f-0a1b2c3d4e5f" }),
        json!({ "kind": "taking" }),
        json!({ "kind": "takingChange", "account": "example/slack", "change": { "setting": "require", "on": true } }),
        json!({ "kind": "takingChange", "account": "example/slack", "change": { "setting": "require", "on": false } }),
        json!({ "kind": "takingChange", "account": "example/slack", "change": { "setting": "require", "on": false }, "appApproval": ID }),
        json!({ "kind": "takingChange", "account": "example/slack", "change": { "setting": "acknowledge", "acknowledge": "eyes" } }),
        json!({ "kind": "takingChange", "account": "example/slack", "change": { "setting": "acknowledge", "acknowledge": "nothing" } }),
        json!({ "kind": "takingChange", "account": "example/gmail", "change": { "setting": "unclaimed", "minutes": 15 } }),
        json!({ "kind": "takingChange", "account": "example/gmail", "change": { "setting": "notify", "on": false } }),
        json!({ "kind": "searchStatus" }),
        json!({ "kind": "searchQuery", "text": "invoices" }),
        json!({
            "kind": "searchQuery",
            "text": "-what did David ask?",
            "person": "p_K19FVJ41QS08HPWN3XC3RQ2K7B",
            "accounts": ["acme/gmail", "acme/slack"],
            "channel": "gmail",
            "since": SINCE_MS,
            "until": BEFORE_MS,
            "direction": "any",
            "limit": 50
        }),
        json!({ "kind": "tenantsList" }),
        json!({ "kind": "tenantShow", "word": "acme" }),
        json!({ "kind": "tenantAdd", "word": "acme" }),
        json!({ "kind": "tenantAdd", "word": "acme", "label": "Acme Ltd" }),
        json!({ "kind": "tenantRemove", "word": "acme" }),
        json!({ "kind": "tenantAdopt", "dryRun": true }),
        json!({ "kind": "tenantAdopt", "dryRun": false }),
        json!({ "kind": "tenantLabel", "word": "acme", "label": "Acme Ltd" }),
        json!({ "kind": "tenantMove", "account": "jo", "word": "acme" }),
        json!({ "kind": "tenantMove", "account": "jo", "word": "acme", "appApproval": ID }),
        json!({ "kind": "channelInstall", "channel": "resend" }),
        json!({ "kind": "channelInstall", "channel": "gmail", "appApproval": ID }),
        json!({ "kind": "accountNames" }),
        json!({ "kind": "accountName", "accountKind": "gmail", "id": "acme/gmail", "label": "Acme billing", "identity": "billing@acme.example" }),
        json!({ "kind": "accountName", "accountKind": "ai", "id": "openrouter", "label": "Team key" }),
        json!({ "kind": "accountName", "accountKind": "linear", "id": "lnc_AAAAAAAAAAAAAAAA", "label": "Acme issues", "identity": "mira@acme.example" }),
        json!({ "kind": "accountNameReset", "accountKind": "slack", "id": "acme/slack" }),
        json!({ "kind": "tenantJobs", "word": "acme", "job": "judging", "value": "jev-1.14-typesafe" }),
        json!({ "kind": "tenantJobs", "word": "acme", "job": "describe", "value": "claude" }),
        json!({ "kind": "tenantJobs", "word": "acme", "job": "analyse" }),
        json!({ "kind": "eventsTenantAdopt", "dryRun": true }),
        json!({ "kind": "eventsTenantAdopt", "dryRun": false, "linearTenant": "acme" }),
        json!({ "kind": "eventsAiList" }),
        json!({ "kind": "eventsAiList", "check": true }),
        json!({ "kind": "eventsAiEnable", "account": "openrouter", "tenants": "all" }),
        json!({ "kind": "eventsAiEnable", "account": "claude", "tenants": ["acme", "northwind"] }),
        json!({ "kind": "eventsAiDisable", "account": "openrouter", "tenants": ["acme"] }),
        json!({ "kind": "eventsAiDisable", "account": "ollama", "tenants": "all" }),
        json!({ "kind": "eventsAiUses", "account": "openrouter" }),
        json!({ "kind": "eventsAiUses", "account": "claude", "tenant": "acme" }),
        json!({ "kind": "eventsLinearList" }),
        json!({ "kind": "eventsLinearList", "teams": true }),
        json!({ "kind": "eventsLinearCheck", "tenant": "acme" }),
        json!({
            "kind": "eventsLinearAdd",
            "tenant": "acme",
            "name": "acme Linear",
            "teamIds": ["0b1c2d3e-0000-4000-8000-00000000c0e1"]
        }),
        json!({ "kind": "eventsLinearKey", "connection": "lnc_AAAAAAAAAAAAAAAA" }),
        json!({
            "kind": "eventsLinearTeams",
            "connection": "lnc_AAAAAAAAAAAAAAAA",
            "teamIds": ["0b1c2d3e-0000-4000-8000-00000000c0e1", "0b1c2d3e-0000-4000-8000-00000000c0e2"]
        }),
        json!({ "kind": "eventsLinearRemove", "connection": "lnc_AAAAAAAAAAAAAAAA" }),
        json!({ "kind": "eventsLinearUses", "connection": "lnc_AAAAAAAAAAAAAAAA" }),
        json!({
            "kind": "eventsLinearUses",
            "connection": "lnc_AAAAAAAAAAAAAAAA",
            "teamIds": ["0b1c2d3e-0000-4000-8000-00000000c0e1"]
        }),
        json!({ "kind": "eventsLinearConnectStart", "tenant": "acme" }),
        json!({ "kind": "eventsLinearConnectStart", "tenant": "acme", "again": "lnc_AAAAAAAAAAAAAAAA" }),
        json!({ "kind": "eventsLinearConnectWait", "flowId": "lfl_ABCDEFGHIJKLMNOP" }),
        json!({ "kind": "eventsLinearConnectCancel", "flowId": "lfl_ABCDEFGHIJKLMNOP" }),
        json!({
            "kind": "eventsLinearAddApproved",
            "tenant": "acme",
            "name": "Acme Linear",
            "teamIds": ["0b1c2d3e-0000-4000-8000-00000000c0e1"],
            "flowId": "lfl_ABCDEFGHIJKLMNOP",
            "meId": "0b1c2d3e-0000-4000-8000-00000000a0a1"
        }),
        json!({ "kind": "eventsLinearApprove", "connection": "lnc_AAAAAAAAAAAAAAAA", "flowId": "lfl_ABCDEFGHIJKLMNOP" }),
        json!({ "kind": "orgList" }),
        json!({ "kind": "orgShow", "organisation": "acme" }),
        json!({ "kind": "orgCheck", "organisation": "acme" }),
        json!({ "kind": "orgAdd", "file": "/example/Downloads/acme profile (1).json" }),
        json!({ "kind": "orgAdd", "file": "/example/acme.json", "forOtherAddresses": true, "appApproval": ID }),
        json!({ "kind": "orgUpdate", "organisation": "acme" }),
        json!({ "kind": "orgUpdate", "organisation": "acme", "source": "/example/new.json", "appApproval": ID }),
        json!({ "kind": "orgRemove", "organisation": "acme", "appApproval": ID }),
        json!({ "kind": "searchPeople" }),
        json!({ "kind": "searchPeople", "since": SINCE_MS }),
        json!({ "kind": "searchPerson", "personId": "p_K19FVJ41QS08HPWN3XC3RQ2K7B" }),
        json!({ "kind": "searchPerson", "personId": "p_K19FVJ41QS08HPWN3XC3RQ2K7B", "since": SINCE_MS, "limit": 50 }),
        json!({ "kind": "searchShow", "sourceId": "18c2f0a1b2c3d4e5" }),
        json!({ "kind": "searchIndex" }),
        json!({ "kind": "searchIndex", "budget": 20 }),
        json!({ "kind": "searchRebuild", "budget": 20 }),
        json!({ "kind": "searchLink", "personId": "p_K19FVJ41QS08HPWN3XC3RQ2K7B", "otherId": "p_8GE1HWF42A0071A07VARPJWX1D" }),
        json!({ "kind": "searchUnlink", "handle": "slack:T0ACME/U0DAVID" }),
        json!({ "kind": "searchLabel", "personId": "p_K19FVJ41QS08HPWN3XC3RQ2K7B", "label": "David Park" }),
        json!({ "kind": "searchOn" }),
        json!({ "kind": "searchOn", "appApproval": ID }),
        json!({ "kind": "searchOff" }),
        json!({ "kind": "searchAccountsAdd", "accounts": ["acme/slack"] }),
        json!({ "kind": "searchAccountsAdd", "accounts": ["acme/slack"], "appApproval": ID }),
        json!({ "kind": "searchAccountsAdd", "accounts": ["acme/gmail", "acme/slack"] }),
        json!({ "kind": "searchAccountsAdd", "accounts": ["acme/gmail", "acme/slack"], "appApproval": ID }),
        json!({ "kind": "searchAccountsRemove", "account": "acme/gmail" }),
        json!({ "kind": "searchModelSet", "address": "http://127.0.0.1:11434", "model": "qwen3-embedding:0.6b" }),
        json!({ "kind": "searchModelSet", "address": "http://[::1]:11434", "model": "bge-m3:latest", "appApproval": ID }),
        json!({ "kind": "searchModelNone" }),
        json!({ "kind": "searchDeleteAll" }),
        json!({ "kind": "searchFill" }),
        json!({ "kind": "searchFillRun" }),
        json!({ "kind": "searchFillRun", "limit": 5 }),
        json!({ "kind": "searchAdd", "workspace": "acme", "request": SEARCH_ADD_REQUEST.clone() }),
        json!({ "kind": "searchAka", "personId": "p_K19FVJ41QS08HPWN3XC3RQ2K7B" }),
        json!({ "kind": "searchAka", "personId": "p_K19FVJ41QS08HPWN3XC3RQ2K7B", "add": "Dana" }),
        json!({ "kind": "searchApart", "a": "email:dana@acme.example", "b": LINEAR_HANDLE, "why": "not-them" }),
        json!({ "kind": "searchApart", "a": "email:dana@acme.example", "b": "slack:T0ACME/U0DANA", "forget": true }),
        json!({ "kind": "searchApart", "list": true }),
        json!({ "kind": "searchApart", "list": true, "person": "p_K19FVJ41QS08HPWN3XC3RQ2K7B" }),
        json!({ "kind": "connectionList" }),
        json!({ "kind": "connectionShow", "connectionId": CONNECTION }),
        json!({
            "kind": "connectionAdd",
            "app": "claude-code",
            "name": "Work — Claude Code",
            "parts": [{ "server": "core" }, { "server": "gmail", "account": "acme/gmail", "readOnly": true }, { "server": "events" }]
        }),
        json!({
            "kind": "connectionAdd",
            "app": "claude-code",
            "name": "Acme site — Claude Code",
            "parts": [{ "server": "core" }, { "server": "slack", "account": "acme/slack" }],
            "folder": "/example/home/work/acme-site",
            "appApproval": ID
        }),
        json!({ "kind": "connectionAdd", "app": "codex", "name": "Reviews — Codex", "parts": [{ "server": "core" }], "profile": "/example/home/.codex-reviews" }),
        json!({ "kind": "connectionAdd", "app": "manual", "name": "Raycast", "parts": [{ "server": "core" }, { "server": "slack" }] }),
        json!({ "kind": "connectionChange", "connectionId": CONNECTION, "parts": [{ "server": "core" }, { "server": "slack" }] }),
        json!({ "kind": "connectionChange", "connectionId": CONNECTION, "parts": [{ "server": "core" }], "appApproval": ID }),
        json!({ "kind": "connectionRename", "connectionId": CONNECTION, "name": "Personal — Claude Desktop" }),
        json!({ "kind": "connectionKeyReplace", "connectionId": CONNECTION }),
        json!({ "kind": "connectionRemove", "connectionId": CONNECTION }),
        json!({ "kind": "connectionRemove", "connectionId": CONNECTION, "appApproval": ID }),
        json!({ "kind": "connectionMigrate" }),
        json!({ "kind": "connectionMigrate", "client": "claude-code", "appApproval": ID }),
        json!({ "kind": "connectionMigrateUndo", "connectionId": CONNECTION }),
        json!({ "kind": "connectionMigrateUndo", "connectionId": CONNECTION, "appApproval": ID }),
        json!({ "kind": "slackPeople", "workspace": "acme/slack", "ids": ["U0EXAMPLE1", "W0EXAMPLE2"] }),
        json!({ "kind": "slackChannels", "workspace": "acme/slack", "ids": ["C0EXAMPLE1", "D0EXAMPLE2", "G0EXAMPLE3"] }),
        json!({ "kind": "slackChannelList", "workspace": "acme/slack" }),
        json!({ "kind": "signInStart", "channel": "gmail", "account": "acme/gmail", "again": false }),
        json!({ "kind": "signInStart", "channel": "slack", "account": "acme/slack", "again": true, "mode": "send", "appApproval": ID }),
        json!({ "kind": "signInFinish", "channel": "gmail", "account": "acme/gmail", "again": false, "flowId": "fl_AAAAAAAAAAAAAAAAAAAAAA" }),
        json!({ "kind": "gmailRead", "inbox": "acme/gmail", "message": "18c2f0a1b2c3d400" }),
        json!({ "kind": "slackThread", "workspace": "acme/slack", "message": "C0EXAMPLE1/1792915200.000200", "limit": 1 }),
        json!({ "kind": "mailPeople", "inbox": "acme/gmail", "since": "30d" }),
        json!({ "kind": "mailPeople", "inbox": "acme/gmail", "since": "90d", "cursor": PEOPLE_CURSOR, "limit": 50 }),
        json!({ "kind": "slackConversationPeople", "workspace": "acme/slack", "since": "7d" }),
        json!({ "kind": "slackConversationPeople", "workspace": "acme/slack", "since": "30d", "cursor": PEOPLE_CURSOR, "limit": 20 }),
        json!({ "kind": "linearPeople", "connection": "lnc_AAAAAAAAAAAAAAAA", "since": "30d" }),
        json!({ "kind": "linearPeople", "connection": "lnc_AAAAAAAAAAAAAAAA", "since": "90d", "cursor": PEOPLE_CURSOR }),
        json!({ "kind": "activityPeople", "workspace": "acme", "since": "30d" }),
        json!({ "kind": "peopleMatch", "request": PEOPLE_MATCH_REQUEST.clone() }),
        json!({ "kind": "slackManifest", "workspace": "acme/slack", "mode": "read" }),
        json!({ "kind": "slackManifest", "workspace": "acme/slack", "mode": "send" }),
        json!({ "kind": "slackYourThreads", "workspace": "acme/slack", "since": "30d" }),
        json!({ "kind": "slackYourThreads", "workspace": "acme/slack", "since": "90d", "cursor": PEOPLE_CURSOR, "limit": 100 }),
        json!({ "kind": "mailYourThreads", "inbox": "acme/gmail", "since": "7d" }),
        json!({ "kind": "mailYourThreads", "inbox": "acme/gmail", "since": "30d", "cursor": PEOPLE_CURSOR, "limit": 25 }),
        json!({ "kind": "activityWrites", "workspace": "acme", "since": "30d" }),
        json!({ "kind": "workflowDiscover", "request": WORKFLOW_DISCOVER_REQUEST.clone() }),
        json!({ "kind": "workflowDiscoverWriteup", "request": WORKFLOW_WRITEUP_REQUEST.clone() }),
        json!({ "kind": "workflowFindingsList", "workspace": "acme" }),
        json!({ "kind": "workflowFindingShow", "workspace": "acme", "id": KEPT_FINDING }),
        json!({ "kind": "workflowFindingWriteup", "workspace": "acme", "id": KEPT_FINDING }),
        json!({ "kind": "workflowFindingWriteup", "workspace": "acme", "id": KEPT_FINDING, "provider": "codex" }),
        json!({ "kind": "workflowFindingRemove", "workspace": "acme", "id": KEPT_FINDING }),
        json!({ "kind": "workflowFindingRestore", "workspace": "acme", "id": KEPT_FINDING }),
        json!({ "kind": "workflowFindingMade", "workspace": "acme", "id": KEPT_FINDING, "ruleId": "supplier-invoices" }),
        json!({ "kind": "workflowFind", "workspace": "acme", "words": "invoice" }),
    ];
    values
        .into_iter()
        .chain(crate::bench::sample_values())
        .map(|value| {
            let call = serde_json::from_value(value.clone())
                .unwrap_or_else(|error| panic!("{value} is a call: {error}"));
            (call, value)
        })
        .collect()
}

/// The events daemon's half of the Laya contract (E2 Task 11): `judge-desktop-contract.test.ts` runs each of these
/// words through the events CLI against the real owner.
#[cfg(test)]
const DESKTOP_CONTRACT: &str = include_str!(
    "../../../../packages/events-daemon/test/fixtures/judges/desktop-contract-v1.json"
);

/// The words the daemon's contract names for `call` (`eventsJudgeModelStatus`, `eventsJudgeKindDisable`, or the
/// terminal's `eventsJudgeKindEnable`), and whether it gives them `--json`.
#[cfg(test)]
pub(crate) fn desktop_contract_words(call: &str) -> (Vec<String>, bool) {
    let contract: serde_json::Value =
        serde_json::from_str(DESKTOP_CONTRACT).expect("the daemon's contract");
    let entry = contract["calls"]
        .as_array()
        .expect("its calls")
        .iter()
        .find(|entry| entry["call"] == call)
        .unwrap_or_else(|| panic!("the daemon's contract names {call}"));
    let words = entry["words"]
        .as_array()
        .expect("its words")
        .iter()
        .map(|word| word.as_str().expect("a word").to_string())
        .collect();
    (words, entry["json"] == serde_json::Value::Bool(true))
}

/// The events daemon's half of the Judges section's contract (0.27.1): `judge-desktop-judges-contract.test.ts` runs
/// each of these words through the events CLI against the real owner. Laya's stay in `DESKTOP_CONTRACT`.
#[cfg(test)]
const DESKTOP_JUDGES_CONTRACT: &str = include_str!(
    "../../../../packages/events-daemon/test/fixtures/judges/desktop-contract-judges-v1.json"
);

/// The words the daemon's judges contract names for `call` (`judgeKindsList`, `judgesList`, `judgeKindDisable`, or the
/// terminal's `judgeKindEnable`) and, for the last two, `judge_kind`; and whether it gives them `--json`.
#[cfg(test)]
pub(crate) fn desktop_judges_contract_words(
    call: &str,
    judge_kind: Option<&str>,
) -> (Vec<String>, bool) {
    let contract: serde_json::Value =
        serde_json::from_str(DESKTOP_JUDGES_CONTRACT).expect("the daemon's judges contract");
    let entry = contract["calls"]
        .as_array()
        .expect("its calls")
        .iter()
        .find(|entry| entry["call"] == call && entry["judgeKind"].as_str() == judge_kind)
        .unwrap_or_else(|| panic!("the daemon's judges contract names {call} {judge_kind:?}"));
    let words = entry["words"]
        .as_array()
        .expect("its words")
        .iter()
        .map(|word| word.as_str().expect("a word").to_string())
        .collect();
    (words, entry["json"] == serde_json::Value::Bool(true))
}

/// A well-formed approval id, for the tests: `ap_` and 26 of Crockford's letters.
#[cfg(test)]
pub(crate) const ID: &str = "ap_0123456789ABCDEFGHJKMNPQRS";

/// A well-formed connection id, for the tests: `cn_` and 26 of Crockford's letters, nobody's (0.35.0).
#[cfg(test)]
pub(crate) const CONNECTION: &str = "cn_MBGB9NHBQB0BVZYCAD95GDM2M4";

/// A well-formed digest, for the tests: 64 lowercase hex digits.
#[cfg(test)]
pub(crate) const DIGEST: &str = "0f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f0";

/// A rule document as the editor makes one, for the tests: made up, nobody's.
#[cfg(test)]
pub(crate) static RULE_DOCUMENT: LazyLock<serde_json::Value> = LazyLock::new(|| {
    serde_json::json!({
        "ruleId": "invoices",
        "version": 3,
        "condition": { "path": "/subject", "op": "contains", "value": "invoice", "caseSensitive": false },
        "targets": [{ "targetId": "invoices-log", "version": 1, "kind": "dry-run", "retentionMs": 86400000 }]
    })
});

/// A target document as the editor makes one, for the tests.
#[cfg(test)]
pub(crate) static TARGET_DOCUMENT: LazyLock<serde_json::Value> = LazyLock::new(
    || serde_json::json!({ "targetId": "invoices-log", "version": 2, "kind": "dry-run", "retentionMs": 43200000 }),
);

/// A well-formed activity session key, for the tests.
#[cfg(test)]
pub(crate) const SESSION: &str = "3f9a1c2e7b4d5a60";

/// A well-formed workflow run's id, for the tests: `wfr_` and 26 lowercase letters of Crockford's base 32.
#[cfg(test)]
pub(crate) const RUN: &str = "wfr_0123456789abcdefghjkmnpqrs";

/// A well-formed Claude Stream relay session's id, for the tests: made up, nobody's.
#[cfg(test)]
pub(crate) const RELAY_SESSION: &str = "sess_0f8fad5b-d9cb-469f-a165-70867728950e";

/// A well-formed id of a session Agent Comms started, for the tests: the UUID it picked, made up, nobody's.
#[cfg(test)]
pub(crate) const STARTED_SESSION: &str = "0f8fad5b-d9cb-469f-a165-70867728950e";

/// A project document as the Projects screen makes one, for the tests: made up, nobody's.
#[cfg(test)]
pub(crate) static PROJECT_DOCUMENT: LazyLock<serde_json::Value> = LazyLock::new(|| {
    serde_json::json!({
        "projectId": "acme-site",
        "name": "acme-site",
        "repo": "github.com/example/acme-site",
        "profile": "The Acme site: its pages and its booking form.",
        "hints": { "senderDomains": ["acme.example"], "slackConversations": [], "people": [] },
        "folders": [{ "folder": "/example/home/work/acme-site", "kind": "checkout", "defaultBranch": "main", "worktreeRoot": null }]
    })
});

/// A subscriber document as Events → Subscribers makes one, for the tests: live on this Mac, given one namespace.
#[cfg(test)]
pub(crate) static SUBSCRIBER_DOCUMENT: LazyLock<serde_json::Value> = LazyLock::new(|| {
    serde_json::json!({
        "subscriberId": "events-dashboard",
        "version": 2,
        "kind": "sse",
        "authority": { "host": "127.0.0.1", "port": 4801 },
        "origins": ["http://localhost:3000"],
        "retentionMs": 86400000,
        "events": { "namespaces": ["acme"], "patterns": ["*.*.*.failed", "acme.client-asks.*.*"], "content": "none" }
    })
});

/// What Describe it is asked, for the tests: words that are made up, an answer, and the draft's text.
#[cfg(test)]
pub(crate) static DESCRIBE_REQUEST: LazyLock<serde_json::Value> = LazyLock::new(|| {
    serde_json::json!({
        "words": "When a client asks for a change, find their project and open an issue.",
        "answers": [{ "question": "Which Linear team?", "answer": "CUE" }],
        "draft": "workflow client-asks"
    })
});

/// A well-formed queue item id, for the tests: `qi_` and 26 of Crockford's letters.
#[cfg(test)]
pub(crate) const QUEUE_ITEM: &str = "qi_01J9Z8QF0000000000000000AB";

/// A well-formed delivery id, for the tests: a lowercase UUID, as the event service makes one.
#[cfg(test)]
pub(crate) const DELIVERY: &str = "0f8b6c2e-4d1a-4b7e-9c3f-2a5d8e1f6b70";

/// The start of 2026-10-25 in UTC, as seconds since the epoch: a today, for the tests.
#[cfg(test)]
pub(crate) const TODAY: u64 = 1_792_886_400;

/// A well-formed event id, for the tests: 32 lowercase hex digits, as the event service makes them.
#[cfg(test)]
pub(crate) const EVENT_ID: &str = "0123456789abcdef0123456789abcdef";

/// The start of 2026-10-25 in UTC, and of the next day, as milliseconds: a window for the Messages screen's tests.
#[cfg(test)]
pub(crate) const SINCE_MS: u64 = 1_792_886_400_000;
#[cfg(test)]
pub(crate) const BEFORE_MS: u64 = 1_792_972_800_000;

/// A window of the activity record for Discover's tests: the five days before 2026-10-25, as the app writes instants.
#[cfg(test)]
pub(crate) const FOLDERS_SINCE: &str = "2026-10-20T00:00:00.000Z";
#[cfg(test)]
pub(crate) const FOLDERS_UNTIL: &str = "2026-10-25T00:00:00.000Z";

/// A cursor as Discover people's reads give one, for the tests: base64url of made-up JSON.
#[cfg(test)]
pub(crate) const PEOPLE_CURSOR: &str =
    "eyJ2IjoxLCJhZnRlciI6ImRhbmFAYWNtZS5leGFtcGxlIiwicGFnZSI6Mn0";

/// A Linear handle, for the tests: two made-up lowercase UUIDs, an organization's and a user's.
#[cfg(test)]
pub(crate) const LINEAR_HANDLE: &str =
    "linear:0f8fad5b-d9cb-469f-a165-70867728950e/1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed";

/// What `people match` is asked, for the tests: three made-up rows, one a person already kept, and a pair kept apart.
#[cfg(test)]
pub(crate) static PEOPLE_MATCH_REQUEST: LazyLock<serde_json::Value> = LazyLock::new(|| {
    serde_json::json!({
        "workspace": "acme",
        "provider": "claude",
        "rows": [
            {
                "id": "r1",
                "names": ["Dana Reyes"],
                "handles": [{ "kind": "mail", "words": "dana@acme.example" }],
                "seen": { "mail": 12, "slack": 0, "linear": 0, "sessions": 2 }
            },
            {
                "id": "r2",
                "names": ["Dana R.", "dana"],
                "handles": [{ "kind": "slack", "words": "dana" }, { "kind": "linear", "words": "Dana Reyes" }],
                "seen": { "mail": 0, "slack": 5, "linear": 3, "sessions": 0 }
            },
            {
                "id": "k1",
                "names": ["Mira Okafor"],
                "handles": [],
                "seen": { "mail": 0, "slack": 0, "linear": 0, "sessions": 0 }
            }
        ],
        "apart": [["r2", "k1"]]
    })
});

/// A kept finding's id, for the tests: `fnd_` and 16 lowercase hex digits of nothing.
#[cfg(test)]
pub(crate) const KEPT_FINDING: &str = "fnd_0f1e2d3c4b5a6978";

/// What `workflow discover` is asked, for the tests: #support in a made-up Slack workspace, two authors (one a bot),
/// two messages and a session's post.
#[cfg(test)]
pub(crate) static WORKFLOW_DISCOVER_REQUEST: LazyLock<serde_json::Value> = LazyLock::new(|| {
    let key = |digit: char| digit.to_string().repeat(64);
    serde_json::json!({
        "workspace": "acme",
        "provider": "claude",
        "group": { "kind": "slack-conversation", "key": key('a'), "name": "#support" },
        "authors": [
            { "id": "p1", "key": key('b'), "name": "Mira Okafor", "bot": false },
            { "id": "p2", "key": key('c'), "name": "Acme CI", "bot": true }
        ],
        "items": [
            {
                "id": "i1",
                "source": "slack",
                "account": "acc_ACMESLACK0000001",
                "place": "#support",
                "placeKey": key('a'),
                "answered": { "author": "p1", "at": "2026-11-18T10:12:00.000Z", "text": "The checkout button does nothing on Safari" },
                "yours": { "at": "2026-11-18T10:20:00.000Z", "text": "Made WEB-214 for it" },
                "ref": { "sourceId": "C0EXAMPLE1/1792915200.000200", "userId": "U0EXAMPLE1", "files": ["safari.png"] }
            },
            {
                "id": "i2",
                "source": "slack",
                "account": "acc_ACMESLACK0000001",
                "place": "#support",
                "placeKey": key('a'),
                "answered": null,
                "yours": { "at": "2026-11-17T16:40:00.000Z", "text": "" }
            }
        ],
        "facts": [
            {
                "id": "f1",
                "at": "2026-11-14T16:02:00.000Z",
                "kind": "post",
                "project": "acme-site",
                "place": "#support",
                "placeKey": key('a'),
                "author": null
            }
        ]
    })
});

/// What `workflow discover writeup` is asked, for the tests: the same made-up group, as one finding of it, with that
/// finding's words.
#[cfg(test)]
pub(crate) static WORKFLOW_WRITEUP_REQUEST: LazyLock<serde_json::Value> = LazyLock::new(|| {
    let mut request = WORKFLOW_DISCOVER_REQUEST.clone();
    request["finding"] = serde_json::json!({
        "title": "Mira reports a bug in #support",
        "you": "You make a Linear issue in WEB with her screenshot, then tell her its number.",
        "words": "When Mira reports a bug in #support, make a Linear issue in WEB and tell me its number."
    });
    request
});

/// What `search add` keeps, for the tests: a made-up person with three identities, each where it was seen.
#[cfg(test)]
pub(crate) static SEARCH_ADD_REQUEST: LazyLock<serde_json::Value> = LazyLock::new(|| {
    serde_json::json!({
        "label": "Dana Reyes",
        "identities": [
            { "handle": "email:dana@acme.example", "name": "Dana Reyes", "place": "ibx_A1b2C3", "count": 12 },
            { "handle": "slack:T0ACME/U0DANA", "place": "acc_9Z8y7X", "count": 5 },
            { "handle": LINEAR_HANDLE, "name": "Dana R.", "place": "lnc_AAAAAAAAAAAAAAAA", "count": 0 }
        ]
    })
});

#[cfg(test)]
mod tests {
    use super::*;
    use crate::launchers::Product;
    use serde_json::json;
    use std::time::Duration;

    fn call(value: serde_json::Value) -> Call {
        serde_json::from_value(value.clone()).unwrap_or_else(|error| panic!("{value}: {error}"))
    }

    /// Describe it as a conversation (0.37.0 round 3, design 2026-10-29-describe-test-bench §1.11): a conversation's
    /// `workflow describe --forget <session>` (0.37.0 round 4, security review L7): one conversation forgotten, by a
    /// canonical lowercase UUID and nothing else, a plain `cli` call that needs the events CLI of 0.37.0. Anything that
    /// is not one — upper case, a path, a flag, a UUID with more around it — is refused before anything runs.
    #[test]
    fn describe_forget_takes_a_canonical_session_id_and_nothing_else() {
        let id = "6a0c3f1e-2b4d-4c5e-8f60-718293a4b5c6";
        let forget = call(json!({ "kind": "eventsWorkflowDescribeForget", "session": id }));
        let words = forget.cli_words().expect("a plain cli call");
        assert_eq!(words.words, ["workflow", "describe", "--forget", id]);
        assert_eq!(words.product, Product::EventsDaemon);
        assert_eq!(words.shape, Shape::Bare);
        assert!(forget.input().is_none(), "nothing on stdin");
        assert_eq!(forget.needs(), Some(DESCRIBE_CONVERSATION_VERSION));
        assert!(forget.stream_words().is_err(), "it does not stream");
        for bad in [
            "6A0C3F1E-2B4D-4C5E-8F60-718293A4B5C6",
            "6a0c3f1e2b4d4c5e8f60718293a4b5c6",
            "6a0c3f1e-2b4d-4c5e-8f60-718293a4b5c6x",
            " 6a0c3f1e-2b4d-4c5e-8f60-718293a4b5c6",
            "../6a0c3f1e-2b4d-4c5e-8f60-718293a4b5c6",
            "6a0c3f1e-2b4d-4c5e-8f60-718293a4b5c6.jsonl",
            "--help",
            "",
        ] {
            refused(json!({ "kind": "eventsWorkflowDescribeForget", "session": bad }));
        }
        refused(json!({ "kind": "eventsWorkflowDescribeForget" }));
        refused(json!({ "kind": "eventsWorkflowDescribeForget", "session": id, "folder": "/" }));
    }

    /// turn is taken, streamed with `--progress ndjson` and the streaming bound, and needs the events CLI of 0.37.0; no
    /// other call streams.
    #[test]
    fn describe_it_streams_a_conversations_turn() {
        let turn = json!({
            "v": 2,
            "words": "When a client asks, open an issue.",
            "turns": [{ "kind": "message", "text": "Tell me too.", "about": "issue" }],
            "draft": "workflow client-asks, version 1",
            "session": "6a0c3f1e-2b4d-4c5e-8f60-718293a4b5c6"
        });
        let described = call(
            json!({ "kind": "eventsWorkflowDescribe", "request": turn.clone(), "provider": "claude-cli" }),
        );
        assert_eq!(
            described.words().expect("words").words,
            ["workflow", "describe", "--provider", "claude-cli"]
        );
        let streamed = described.stream_words().expect("it streams");
        assert_eq!(
            streamed.words,
            [
                "workflow",
                "describe",
                "--provider",
                "claude-cli",
                "--progress",
                "ndjson"
            ]
        );
        assert_eq!(streamed.product, Product::EventsDaemon);
        assert_eq!(streamed.shape, Shape::Bare);
        assert_eq!(streamed.timeout, DESCRIBE_STREAM_TIMEOUT);
        assert!(DESCRIBE_STREAM_TIMEOUT > Duration::from_secs(15 * 60));
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&described.input().expect("stdin"))
                .expect("json"),
            turn
        );
        assert_eq!(described.needs(), Some(DESCRIBE_CONVERSATION_VERSION));
        assert_eq!(DESCRIBE_CONVERSATION_VERSION, "0.37.0");
        // A version 1 request is as it was: 0.36.0's.
        let first = call(
            json!({ "kind": "eventsWorkflowDescribe", "request": DESCRIBE_REQUEST.clone(), "provider": "openrouter" }),
        );
        assert_eq!(first.needs(), Some(WORKFLOWS_VERSION));
        // Plain `cli` refuses Describe it, a version 1 request as well (security review L5): only `cli_stream`'s Stop
        // and quit end the CLI's whole group, and with it the `claude` the CLI runs in a group of its own.
        for streaming in [&described, &first] {
            assert_eq!(
                streaming.cli_words().expect_err("refused").code,
                "APP_REFUSED"
            );
        }
        for value in [
            json!({ "kind": "label" }),
            json!({ "kind": "approvalsPending" }),
            json!({ "kind": "eventsRuleCheck", "document": { "ruleId": "client-asks", "version": 1 } }),
        ] {
            assert_eq!(
                call(value.clone())
                    .stream_words()
                    .expect_err("no stream")
                    .code,
                "APP_REFUSED",
                "{value}"
            );
            // Every other call runs through `cli` with its own words.
            assert_eq!(
                call(value.clone()).cli_words().expect("words").words,
                call(value.clone()).words().expect("words").words,
                "{value}"
            );
        }
    }

    /// One row of the plan's table: the call, its product, its words, its shape, whether it takes the pins, whether
    /// it quiets the update check, and its timeout.
    type Row = (
        serde_json::Value,
        Product,
        &'static [&'static str],
        Shape,
        bool,
        bool,
        Duration,
    );

    fn refused(value: serde_json::Value) {
        assert!(
            serde_json::from_value::<Call>(value.clone()).is_err(),
            "{value} was accepted"
        );
    }

    #[test]
    fn every_call_builds_its_documented_words() {
        use Product::*;
        use Shape::*;
        let thirty = Duration::from_secs(30);
        let sixty = Duration::from_secs(60);
        let ninety = Duration::from_secs(90);
        let describe = Duration::from_secs(150);
        let rows: Vec<Row> = vec![
            (
                json!({"kind":"version","product":"core"}),
                Core,
                &["--version"],
                VersionLine,
                false,
                true,
                thirty,
            ),
            (
                json!({"kind":"version","product":"events-daemon"}),
                EventsDaemon,
                &["--version"],
                VersionLine,
                false,
                true,
                thirty,
            ),
            (
                json!({"kind":"version","product":"whatsapp"}),
                Whatsapp,
                &["--version"],
                VersionLine,
                false,
                true,
                thirty,
            ),
            (
                json!({"kind":"approvalsPending"}),
                Core,
                &["approvals", "list", "--state", "pending"],
                Envelope,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"approvalRevoke","approvalId":ID}),
                Core,
                &["approvals", "revoke", ID],
                Envelope,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"updateStatus"}),
                Core,
                &["update", "--status"],
                Envelope,
                true,
                false,
                thirty,
            ),
            (
                json!({"kind":"updatePause","days":7}),
                Core,
                &["update", "--pause", "7"],
                Envelope,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"updatePause","days":14}),
                Core,
                &["update", "--pause", "14"],
                Envelope,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"updateResume"}),
                Core,
                &["update", "--resume"],
                Envelope,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"updateLevel","level":"every-14-days"}),
                Core,
                &["update", "--level", "every-14-days"],
                Envelope,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"updateRollback"}),
                Core,
                &["update", "--rollback"],
                Envelope,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"updateBackgroundJob","on":true}),
                Core,
                &["update", "--background-job", "on"],
                Envelope,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"updateBackgroundJob","on":false}),
                Core,
                &["update", "--background-job", "off"],
                Envelope,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"backupBeforeUpdate"}),
                Core,
                &["backup", "create", "--reason", "update"],
                Envelope,
                true,
                true,
                Duration::from_secs(300),
            ),
            (
                json!({"kind":"doctor","product":"core"}),
                Core,
                &["doctor"],
                Envelope,
                true,
                false,
                ninety,
            ),
            (
                json!({"kind":"doctor","product":"gmail"}),
                Gmail,
                &["doctor"],
                Envelope,
                true,
                false,
                ninety,
            ),
            (
                json!({"kind":"doctor","product":"slack"}),
                Slack,
                &["doctor", "--offline"],
                Envelope,
                true,
                false,
                ninety,
            ),
            (
                json!({"kind":"doctor","product":"resend"}),
                Resend,
                &["doctor", "--offline"],
                Envelope,
                true,
                false,
                ninety,
            ),
            (
                json!({"kind":"doctor","product":"whatsapp"}),
                Whatsapp,
                &["status"],
                Envelope,
                true,
                false,
                ninety,
            ),
            (
                json!({"kind":"doctor","product":"events-daemon"}),
                EventsDaemon,
                &["doctor"],
                Bare,
                true,
                false,
                ninety,
            ),
            (
                json!({"kind":"accounts","product":"gmail"}),
                Gmail,
                &["inbox", "list"],
                Envelope,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"accounts","product":"slack"}),
                Slack,
                &["workspace", "list"],
                Envelope,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"slackPeople","workspace":"acme/slack","ids":["U0EXAMPLE1","W0EXAMPLE2"]}),
                Slack,
                &[
                    "people",
                    "--workspace",
                    "acme/slack",
                    "--ids",
                    "U0EXAMPLE1,W0EXAMPLE2",
                ],
                Envelope,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"gmailRead","inbox":"acme/gmail","message":"18c2f0a1b2c3d400"}),
                Gmail,
                &["read", "18c2f0a1b2c3d400", "--inbox", "acme/gmail"],
                Envelope,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"slackThread","workspace":"acme/slack","message":"C0EXAMPLE1/1792915200.000200","limit":200}),
                Slack,
                &[
                    "thread",
                    "C0EXAMPLE1",
                    "1792915200.000200",
                    "--workspace",
                    "acme/slack",
                    "--limit",
                    "200",
                ],
                Envelope,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"accounts","product":"resend"}),
                Resend,
                &["account", "list"],
                Envelope,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"label"}),
                Core,
                &["label"],
                Envelope,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"behaviour"}),
                Core,
                &["behaviour"],
                Envelope,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"behaviourAllow","account":"example/slack","acts":"reply,reaction"}),
                Core,
                &["behaviour", "allow", "example/slack", "reply,reaction"],
                Envelope,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"behaviourAllow","account":"example/gmail","acts":"none","conversation":"@example.com"}),
                Core,
                &[
                    "behaviour",
                    "allow",
                    "example/gmail",
                    "none",
                    "--conversation",
                    "@example.com",
                ],
                Envelope,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"behaviourClear","account":"example/slack"}),
                Core,
                &["behaviour", "clear", "example/slack"],
                Envelope,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"behaviourClear","account":"example/slack","conversation":"C0123ABCD"}),
                Core,
                &[
                    "behaviour",
                    "clear",
                    "example/slack",
                    "--conversation",
                    "C0123ABCD",
                ],
                Envelope,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"profileView","account":"work"}),
                Core,
                &["profile", "work"],
                Envelope,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"profileInit"}),
                Core,
                &["profile", "init"],
                Envelope,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"profileInit","account":"example/gmail"}),
                Core,
                &["profile", "init", "example/gmail"],
                Envelope,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"profileInit","account":"example/gmail","conversation":"someone@example.com"}),
                Core,
                &[
                    "profile",
                    "init",
                    "example/gmail",
                    "--conversation",
                    "someone@example.com",
                ],
                Envelope,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"standingList"}),
                Core,
                &["standing", "list"],
                Envelope,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"standingRevoke","id":ID}),
                Core,
                &["standing", "revoke", ID],
                Envelope,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"standingOff"}),
                Core,
                &["standing", "off"],
                Envelope,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"eventsStatus"}),
                EventsDaemon,
                &["status"],
                Bare,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"eventsPause"}),
                EventsDaemon,
                &["pause"],
                Bare,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"eventsResume"}),
                EventsDaemon,
                &["resume"],
                Bare,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"eventsRules"}),
                EventsDaemon,
                &["rules", "list"],
                Bare,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"eventsDeliveries"}),
                EventsDaemon,
                &["deliveries", "list"],
                Bare,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"eventsStop"}),
                EventsDaemon,
                &["stop"],
                Bare,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"eventsJudgeModelStatus"}),
                EventsDaemon,
                &["judge", "model", "status"],
                Bare,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"eventsJudgeKindDisable"}),
                EventsDaemon,
                &["judge", "kind", "disable", "laya"],
                Bare,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"judgeKindsList"}),
                EventsDaemon,
                &["judge", "kinds", "list"],
                Bare,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"judgesList"}),
                EventsDaemon,
                &["judges", "list"],
                Bare,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"judgeKindDisable","judgeKind":"typesafe"}),
                EventsDaemon,
                &["judge", "kind", "disable", "typesafe"],
                Bare,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"judgeKindDisable","judgeKind":"local-endpoint"}),
                EventsDaemon,
                &["judge", "kind", "disable", "local-endpoint"],
                Bare,
                true,
                true,
                thirty,
            ),
            // Workflows' calls (0.36.0, plan I7): the events launcher, its words, `--json` and the pins.
            (
                json!({"kind":"eventsRuleCheck","document":RULE_DOCUMENT.clone()}),
                EventsDaemon,
                &["workflow", "check", "-"],
                Bare,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"eventsRuleShowVersion","ruleId":"client-asks","version":4}),
                EventsDaemon,
                &["workflow", "show", "client-asks", "--version", "4"],
                Bare,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"eventsRuleTestFlow","document":RULE_DOCUMENT.clone(),"example":"slack.message.posted@1:2","outcomes":{"route":"chosen","find":"busy"}}),
                EventsDaemon,
                &[
                    "workflow",
                    "test",
                    "-",
                    "slack.message.posted@1:2",
                    "--outcome",
                    "find=busy",
                    "--outcome",
                    "route=chosen",
                ],
                Bare,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"eventsRunsList","ruleId":"client-asks","state":"waiting"}),
                EventsDaemon,
                &[
                    "runs",
                    "list",
                    "--workflow",
                    "client-asks",
                    "--state",
                    "waiting",
                ],
                Bare,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"eventsRunShow","runId":RUN}),
                EventsDaemon,
                &["runs", "show", RUN],
                Bare,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"eventsRunCancel","runId":RUN,"interrupt":true}),
                EventsDaemon,
                &["runs", "cancel", RUN, "--interrupt"],
                Bare,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"eventsProjectsList"}),
                EventsDaemon,
                &["projects", "list"],
                Bare,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"eventsSessionsList"}),
                EventsDaemon,
                &["sessions", "list"],
                Bare,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"eventsSessionEvents","session":RELAY_SESSION}),
                EventsDaemon,
                &["session", "events", RELAY_SESSION],
                Bare,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"eventsSessionsStarted"}),
                EventsDaemon,
                &["sessions", "started"],
                Bare,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"eventsSessionShow","session":STARTED_SESSION}),
                EventsDaemon,
                &["session", "show", STARTED_SESSION],
                Bare,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"eventsSessionStop","session":STARTED_SESSION}),
                EventsDaemon,
                &["session", "stop", STARTED_SESSION],
                Bare,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"eventsSessionSummary","answer":"drop","runId":RUN,"stepId":"close"}),
                EventsDaemon,
                &["session", "summary", "drop", RUN, "close"],
                Bare,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"integrationSessionsOn"}),
                EventsDaemon,
                &[
                    "integration",
                    "set",
                    "agent-sessions",
                    "--start-sessions",
                    "on",
                ],
                Bare,
                true,
                true,
                APP_APPROVAL_TIMEOUT,
            ),
            (
                json!({"kind":"integrationSessionsOff"}),
                EventsDaemon,
                &[
                    "integration",
                    "set",
                    "agent-sessions",
                    "--start-sessions",
                    "off",
                ],
                Bare,
                true,
                true,
                APP_APPROVAL_TIMEOUT,
            ),
            (
                json!({"kind":"activityTranscript","session":SESSION}),
                Core,
                &["activity", "transcript", SESSION],
                Envelope,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"activityFolders","since":FOLDERS_SINCE,"until":FOLDERS_UNTIL}),
                Core,
                &[
                    "activity",
                    "folders",
                    "--since",
                    FOLDERS_SINCE,
                    "--until",
                    FOLDERS_UNTIL,
                ],
                Envelope,
                true,
                true,
                thirty,
            ),
            // Discover people (0.37.0): four reads, the merge agent, and Slack's manifest.
            (
                json!({"kind":"mailPeople","inbox":"acme/gmail","since":"30d","cursor":PEOPLE_CURSOR,"limit":50}),
                Gmail,
                &[
                    "people",
                    "--inbox",
                    "acme/gmail",
                    "--since",
                    "30d",
                    "--cursor",
                    PEOPLE_CURSOR,
                    "--limit",
                    "50",
                ],
                Envelope,
                true,
                true,
                Duration::from_secs(120),
            ),
            (
                json!({"kind":"slackConversationPeople","workspace":"acme/slack","since":"7d"}),
                Slack,
                &[
                    "conversation-people",
                    "--workspace",
                    "acme/slack",
                    "--since",
                    "7d",
                ],
                Envelope,
                true,
                true,
                Duration::from_secs(120),
            ),
            (
                json!({"kind":"linearPeople","connection":"lnc_AAAAAAAAAAAAAAAA","since":"90d"}),
                EventsDaemon,
                &["linear", "people", "lnc_AAAAAAAAAAAAAAAA", "--since", "90d"],
                Bare,
                true,
                true,
                Duration::from_secs(120),
            ),
            (
                json!({"kind":"activityPeople","workspace":"acme","since":"30d"}),
                Core,
                &[
                    "activity",
                    "people",
                    "--workspace",
                    "acme",
                    "--since",
                    "30d",
                ],
                Envelope,
                true,
                true,
                sixty,
            ),
            (
                json!({"kind":"peopleMatch","request":PEOPLE_MATCH_REQUEST.clone()}),
                EventsDaemon,
                &["people", "match", "-"],
                Bare,
                true,
                true,
                Duration::from_secs(150),
            ),
            (
                json!({"kind":"slackManifest","workspace":"acme/slack","mode":"send"}),
                Slack,
                &["manifest", "--workspace", "acme/slack", "--mode", "send"],
                Envelope,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"slackYourThreads","workspace":"acme/slack","since":"30d"}),
                Slack,
                &[
                    "your-threads",
                    "--workspace",
                    "acme/slack",
                    "--since",
                    "30d",
                ],
                Envelope,
                true,
                true,
                Duration::from_secs(300),
            ),
            (
                json!({"kind":"mailYourThreads","inbox":"acme/gmail","since":"7d"}),
                Gmail,
                &["your-threads", "--inbox", "acme/gmail", "--since", "7d"],
                Envelope,
                true,
                true,
                Duration::from_secs(300),
            ),
            (
                json!({"kind":"activityWrites","workspace":"acme","since":"30d"}),
                Core,
                &[
                    "activity",
                    "writes",
                    "--workspace",
                    "acme",
                    "--since",
                    "30d",
                ],
                Envelope,
                true,
                true,
                sixty,
            ),
            (
                json!({"kind":"workflowDiscover","request":WORKFLOW_DISCOVER_REQUEST.clone()}),
                EventsDaemon,
                &["workflow", "discover", "-"],
                Bare,
                true,
                true,
                Duration::from_secs(150),
            ),
            (
                json!({"kind":"workflowDiscoverWriteup","request":WORKFLOW_WRITEUP_REQUEST.clone()}),
                EventsDaemon,
                &["workflow", "discover", "writeup", "-"],
                Bare,
                true,
                true,
                Duration::from_secs(240),
            ),
            (
                json!({"kind":"workflowFindingsList","workspace":"acme"}),
                EventsDaemon,
                &["workflow", "findings", "list", "--workspace", "acme"],
                Bare,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"workflowFindingShow","workspace":"acme","id":KEPT_FINDING}),
                EventsDaemon,
                &[
                    "workflow",
                    "finding",
                    "show",
                    KEPT_FINDING,
                    "--workspace",
                    "acme",
                ],
                Bare,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"workflowFindingWriteup","workspace":"acme","id":KEPT_FINDING,"provider":"codex"}),
                EventsDaemon,
                &[
                    "workflow",
                    "finding",
                    "writeup",
                    KEPT_FINDING,
                    "--workspace",
                    "acme",
                    "--provider",
                    "codex",
                ],
                Bare,
                true,
                true,
                Duration::from_secs(240),
            ),
            (
                json!({"kind":"workflowFindingRemove","workspace":"acme","id":KEPT_FINDING}),
                EventsDaemon,
                &[
                    "workflow",
                    "finding",
                    "remove",
                    KEPT_FINDING,
                    "--workspace",
                    "acme",
                ],
                Bare,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"workflowFindingRestore","workspace":"acme","id":KEPT_FINDING}),
                EventsDaemon,
                &[
                    "workflow",
                    "finding",
                    "restore",
                    KEPT_FINDING,
                    "--workspace",
                    "acme",
                ],
                Bare,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"workflowFindingMade","workspace":"acme","id":KEPT_FINDING,"ruleId":"supplier-invoices"}),
                EventsDaemon,
                &[
                    "workflow",
                    "finding",
                    "made",
                    KEPT_FINDING,
                    "--rule",
                    "supplier-invoices",
                    "--workspace",
                    "acme",
                ],
                Bare,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"workflowFind","workspace":"acme","words":"invoice"}),
                EventsDaemon,
                &["workflow", "find", "-"],
                Bare,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"eventsProjectShow","projectId":"acme-site"}),
                EventsDaemon,
                &["project", "show", "acme-site"],
                Bare,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"eventsProjectAdd","document":PROJECT_DOCUMENT.clone()}),
                EventsDaemon,
                &["project", "add", "-"],
                Bare,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"eventsProjectUpdate","document":PROJECT_DOCUMENT.clone()}),
                EventsDaemon,
                &["project", "update", "-"],
                Bare,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"eventsProjectRemove","projectId":"acme-site"}),
                EventsDaemon,
                &["project", "remove", "acme-site"],
                Bare,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"eventsProjectScan","roots":["/example/home/work","/example/home/code"]}),
                EventsDaemon,
                &[
                    "project",
                    "scan",
                    "--root",
                    "/example/home/work",
                    "--root",
                    "/example/home/code",
                ],
                Bare,
                true,
                true,
                ninety,
            ),
            (
                json!({"kind":"eventsWorkflowDescribe","request":DESCRIBE_REQUEST.clone(),"provider":"claude-cli"}),
                EventsDaemon,
                &["workflow", "describe", "--provider", "claude-cli"],
                Bare,
                true,
                true,
                describe,
            ),
            (
                json!({"kind":"eventsWorkflowEventsList"}),
                EventsDaemon,
                &["workflow-events", "list"],
                Bare,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"eventsSubscribersList"}),
                EventsDaemon,
                &["subscribers", "list"],
                Bare,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"eventsSubscriberAdd","document":SUBSCRIBER_DOCUMENT.clone()}),
                EventsDaemon,
                &["subscriber", "add", "-"],
                Bare,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"eventsSubscriberUpdate","document":SUBSCRIBER_DOCUMENT.clone()}),
                EventsDaemon,
                &["subscriber", "update", "-"],
                Bare,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"eventsSubscriberRemove","subscriberId":"events-dashboard"}),
                EventsDaemon,
                &["subscriber", "remove", "events-dashboard"],
                Bare,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"eventsSubscriberEnable","subscriberId":"events-dashboard","version":2}),
                EventsDaemon,
                &["subscriber", "enable", "events-dashboard", "2"],
                Bare,
                true,
                true,
                thirty,
            ),
            (
                json!({"kind":"eventsSubscriberApprove","approvalId":ID,"digest":DIGEST}),
                EventsDaemon,
                &["subscriber", "approve", ID, "--digest", DIGEST],
                Bare,
                true,
                true,
                sixty,
            ),
        ];
        for (value, product, expected, shape, pins, quiet, timeout) in rows {
            let words = call(value.clone())
                .words()
                .unwrap_or_else(|error| panic!("{value}: {error}"));
            assert_eq!(words.product, product, "{value}");
            assert_eq!(words.words, expected, "{value}");
            assert_eq!(words.shape, shape, "{value}");
            assert_eq!(words.pins, pins, "{value}");
            assert_eq!(words.quiet_updates, quiet, "{value}");
            assert_eq!(words.timeout, timeout, "{value}");
        }
        // Every sample builds, and every kind has a row above.
        for (call, value) in samples() {
            let refused_product = matches!(call, Call::Accounts { product } if !matches!(product, Gmail | Slack | Resend));
            // An answer in the app runs only through `app_approvals::guard`, after macOS: alone it builds no words.
            let answered_in_app = matches!(
                call,
                Call::ApprovalAnswer { .. } | Call::ApprovalSetAnswer { .. }
            );
            assert_eq!(
                call.words().is_ok(),
                !refused_product && !answered_in_app,
                "{value}"
            );
        }
        // A call goes back to the JSON it came from, so the UI and Rust read one shape.
        for (call, value) in samples() {
            assert_eq!(serde_json::to_value(&call).expect("json"), value);
        }
    }

    /// Each sample is listed once: a second copy of one tests nothing more, and hides that another went missing.
    #[test]
    fn every_sample_is_listed_once() {
        let mut seen = std::collections::HashSet::new();
        for (_, value) in samples() {
            assert!(seen.insert(value.to_string()), "listed twice: {value}");
        }
    }

    /// Every call that carries the app's own approval waits long enough for core's origin check (security review L6):
    /// 300 seconds at least, and one that already has longer keeps it.
    #[test]
    fn every_call_with_the_apps_approval_waits_for_the_origin_check() {
        let mut carrying = 0;
        for (call, value) in samples() {
            let Ok(words) = call.cli_words() else {
                continue;
            };
            if words.words.iter().any(|word| word == "--app-approval") {
                carrying += 1;
                assert!(
                    words.timeout >= APP_APPROVAL_TIMEOUT,
                    "{value}: {:?}",
                    words.timeout
                );
            }
        }
        assert!(
            carrying >= 20,
            "the samples carry the app's approval: {carrying}"
        );
        let update = call(json!({ "kind": "updateApproved", "approvalId": ID }))
            .words()
            .expect("words");
        assert_eq!(
            update.timeout,
            Duration::from_secs(600),
            "a longer bound is kept"
        );
        let plain = call(json!({ "kind": "updateLevel", "level": "never" }))
            .words()
            .expect("words");
        assert_eq!(
            plain.timeout,
            Duration::from_secs(30),
            "one without it is as it was"
        );
    }

    #[test]
    fn no_call_carries_approval_and_version_takes_no_pins() {
        for (call, value) in samples() {
            let Ok(words) = call.words() else { continue };
            for (index, word) in words.words.iter().enumerate() {
                // `rule approve` (0.33.0) is the person's press in the app, and answers only the activation the app
                // prepared, for its digest (`connections::run_app_approval`); `approve`, the typed approval at a
                // terminal, is never a call.
                let rule_approve = matches!(call, Call::EventsRuleApprove { .. })
                    && index == 1
                    && words.words[0] == "rule";
                // `collection approve` (0.34.0) is the same press, for switching on: it answers only the `enable-all`
                // the app prepared, for its digest.
                let collection_approve = matches!(call, Call::EventsCollectionApprove { .. })
                    && index == 1
                    && words.words[0] == "collection";
                // `subscriber approve` (0.36.0) is the same press, for a subscription: it answers only the one the app
                // prepared with `subscriber enable`, for its digest.
                let subscriber_approve = matches!(call, Call::EventsSubscriberApprove { .. })
                    && index == 1
                    && words.words[0] == "subscriber";
                // `linear approve <connection> --flow <flow>` (0.37.0, Linear app connect D3, D7) answers no approval
                // record: it stores what the person just approved in Linear's own page, for a connection kept here.
                let linear_approve = matches!(call, Call::EventsLinearApprove { .. })
                    && index == 1
                    && words.words[0] == "linear";
                // `approve <id> --app-show | --app-answer` (0.37.0, DA18) is the person's code typed in the app, only
                // for an approval this app showed, with core's digest (`app_approvals`); never the terminal's prompt.
                let app_approve = matches!(
                    call,
                    Call::ApprovalShow { .. } | Call::ApprovalAnswer { .. }
                ) && index == 0
                    && words
                        .words
                        .iter()
                        .any(|word| word == "--app-show" || word == "--app-answer");
                assert!(
                    !word.starts_with("--approval")
                        && (word != "approve"
                            || rule_approve
                            || collection_approve
                            || subscriber_approve
                            || linear_approve
                            || app_approve)
                        && word != "--yes",
                    "{value} carries {word}"
                );
            }
            if matches!(call, Call::Version { .. }) {
                assert_eq!(words.words, ["--version"]);
                assert!(!words.pins);
                assert_eq!(words.shape, Shape::VersionLine);
            }
        }
    }

    #[test]
    fn refuses_every_argument_that_does_not_match() {
        // Approval ids: the grammar's letters only, exactly 26 of them, after `ap_`.
        for bad in [
            "",
            "ap_",
            "ap_0123456789ABCDEFGHJKMNPQR",
            "ap_0123456789ABCDEFGHJKMNPQRSTV",
            "ap_0123456789ABCDEFGHIKMNPQRS",
            "ap_0123456789abcdefghjkmnpqrs",
            "AP_0123456789ABCDEFGHJKMNPQRS",
            "-ap_0123456789ABCDEFGHJKMNPQRS",
            "ap_0123456789ABCDEFGHJKMNPQRS\n",
            "ap_0123456789ABCDEFGHJKMNPQRS --json",
        ] {
            refused(json!({ "kind": "approvalRevoke", "approvalId": bad }));
            refused(json!({ "kind": "standingRevoke", "id": bad }));
        }
        refused(json!({ "kind": "approvalRevoke", "approvalId": 7 }));
        refused(json!({ "kind": "approvalRevoke" }));
        // Account names: an organisation/platform name, or a version-1 alias; nothing else.
        for bad in [
            "",
            "-x",
            "--json",
            "Example/gmail",
            "example/gmail/x",
            "example//gmail",
            "con/gmail",
            "lpt1/slack",
            "example/gmail-",
            "../gmail",
            "example/gmail\u{0007}",
            "example/\u{202e}gmail",
            "a b",
            "x".repeat(33).as_str(),
        ] {
            refused(json!({ "kind": "behaviourAllow", "account": bad, "acts": "reply" }));
            refused(json!({ "kind": "profileView", "account": bad }));
        }
        // Conversations: a Slack id or an address, as core reads them.
        for bad in [
            "",
            "-C0123",
            "c0123ABCD",
            "C0",
            "someone@",
            "some one@example.com",
            "a@b@c",
            "<someone@example.com>",
            "someone@example.com\r\nBcc: x@example.com",
            "@",
        ] {
            refused(
                json!({ "kind": "behaviourClear", "account": "example/slack", "conversation": bad }),
            );
        }
        let long = format!("{}@example.com", "a".repeat(320));
        refused(
            json!({ "kind": "behaviourClear", "account": "example/gmail", "conversation": long }),
        );
        // Acts: `none`, or a list of known acts without repeats.
        for bad in [
            "",
            "none,reply",
            "reply,reply",
            "reply,",
            ",reply",
            "reply, reaction",
            "Reply",
            "approve",
            "all",
            "-reply",
        ] {
            refused(json!({ "kind": "behaviourAllow", "account": "example/slack", "acts": bad }));
        }
        // Days and levels: only what the CLI offers.
        for days in [
            json!(0),
            json!(2),
            json!(30),
            json!(-7),
            json!(7.5),
            json!("7"),
        ] {
            refused(json!({ "kind": "updatePause", "days": days }));
        }
        for level in ["sometimes", "Auto", "every-7-days", ""] {
            refused(json!({ "kind": "updateLevel", "level": level }));
        }
        refused(json!({ "kind": "updateBackgroundJob", "on": "on" }));
        // An unknown kind, an unknown field, a missing kind: nothing the allow-list did not name.
        refused(json!({ "kind": "send" }));
        refused(json!({ "kind": "approve", "approvalId": ID }));
        refused(json!({ "kind": "approvalsPending", "state": "approved" }));
        refused(json!({ "kind": "label", "args": ["word", "twin"] }));
        refused(json!({ "kind": "updateRollback", "approval": ID }));
        refused(json!({ "kind": "doctor", "product": "core", "offline": false }));
        refused(json!({ "kind": "doctor", "product": "agentcomms" }));
        refused(json!({ "kind": "version", "product": "npm" }));
        refused(json!({ "approvalId": ID }));
        // A conversation needs the account it belongs to.
        assert_eq!(
            call(json!({ "kind": "profileInit", "conversation": "C0123ABCD" }))
                .words()
                .expect_err("a conversation alone")
                .code,
            "APP_REFUSED"
        );
    }

    #[test]
    fn doctor_and_accounts_refuse_unlisted_products() {
        for product in ["core", "whatsapp", "events-daemon"] {
            let refusal = call(json!({ "kind": "accounts", "product": product }))
                .words()
                .expect_err("not an accounts product");
            assert_eq!(refusal.code, "APP_REFUSED");
        }
        for product in ["gmail", "slack", "resend"] {
            assert!(call(json!({ "kind": "accounts", "product": product }))
                .words()
                .is_ok());
        }
        // Doctor lists every product; any other word is not a product at all.
        for product in Product::ALL {
            assert!(Call::Doctor { product }.words().is_ok());
        }
        refused(json!({ "kind": "doctor", "product": "gmail-mcp" }));
        refused(json!({ "kind": "accounts", "product": "whatsapp-web" }));
    }

    #[test]
    fn account_remove_is_each_channels_own_remove_and_only_ever_prepared_here() {
        for (product, built_for, words) in [
            ("gmail", Product::Gmail, ["inbox", "remove"]),
            ("slack", Product::Slack, ["workspace", "remove"]),
            ("resend", Product::Resend, ["account", "remove"]),
        ] {
            let removing =
                call(json!({ "kind": "accountRemove", "product": product, "account": "acme/x" }));
            let built = removing.words().expect("words");
            assert_eq!(built.product, built_for);
            assert_eq!(built.words, [words[0], words[1], "acme/x"]);
            assert_eq!(built.shape, Shape::Envelope);
            assert!(removing.prepares_change(), "{product}");
            // The person approves it in Terminal: no id can be handed to it here, and nothing answers one in the app.
            assert!(removing.answers_app_approval().is_none(), "{product}");
            assert!(serde_json::from_value::<Call>(json!({
                "kind": "accountRemove", "product": product, "account": "acme/x", "approval": ID
            }))
            .is_err());
        }
        for product in ["core", "whatsapp", "events-daemon"] {
            let refused =
                call(json!({ "kind": "accountRemove", "product": product, "account": "acme/x" }))
                    .words()
                    .expect_err("no account to disconnect");
            assert_eq!(refused.code, "APP_REFUSED", "{product}");
        }
        for account in [
            "-x",
            "../x",
            "acme/gmail; rm -rf ~",
            "acme/gmail --revoke",
            "",
        ] {
            assert!(
                serde_json::from_value::<Call>(json!({
                    "kind": "accountRemove", "product": "gmail", "account": account
                }))
                .is_err(),
                "{account:?} was taken"
            );
        }
    }

    #[test]
    fn only_the_seven_change_shapes_prepare() {
        let preparing: Vec<serde_json::Value> = samples()
            .into_iter()
            .filter(|(call, _)| call.prepares_change())
            .map(|(_, value)| value)
            .collect();
        assert_eq!(
            preparing,
            vec![
                json!({ "kind": "updateLevel", "level": "auto" }),
                json!({ "kind": "updateLevel", "level": "every-14-days" }),
                json!({ "kind": "updateLevel", "level": "never" }),
                json!({ "kind": "updateRollback" }),
                json!({ "kind": "updateBackgroundJob", "on": true }),
                // Keeping activity longer (screens rework §9) comes back waiting.
                json!({ "kind": "activityRetention", "days": 90 }),
                json!({ "kind": "accountRemove", "product": "gmail", "account": "example/gmail" }),
                json!({ "kind": "accountRemove", "product": "slack", "account": "example/slack" }),
                json!({ "kind": "accountRemove", "product": "resend", "account": "example/resend" }),
                // An account's policy and a workspace's send mode (screens rework §9): a loosening comes back waiting.
                json!({ "kind": "accountPolicy", "product": "gmail", "account": "example/gmail", "send": "chat" }),
                json!({ "kind": "slackModeSet", "account": "example/slack", "mode": "send" }),
                json!({ "kind": "behaviourAllow", "account": "example/slack", "acts": "reply,reaction" }),
                json!({ "kind": "behaviourAllow", "account": "example/gmail", "acts": "none", "conversation": "@example.com" }),
                json!({ "kind": "behaviourClear", "account": "example/slack" }),
                json!({ "kind": "behaviourClear", "account": "example/slack", "conversation": "C0123ABCD" }),
                json!({ "kind": "labelStyle", "account": "example/slack", "style": "labelled" }),
                json!({ "kind": "mcpInstall", "client": "claude-code", "server": "gmail" }),
                json!({ "kind": "mcpInstall", "client": "codex", "server": ["core", "gmail", "events"] }),
                json!({ "kind": "update" }),
                // Update without a backup, after one failed (design 2026-11-20-backups-before-updates §3).
                json!({ "kind": "update", "noBackup": true }),
                json!({ "kind": "labelWord", "word": "assistant" }),
                json!({ "kind": "labelName", "name": "Jo Example" }),
                json!({ "kind": "labelRuleAdd", "account": "example/slack", "kinds": "reaction", "as": "me" }),
                json!({ "kind": "labelRuleRemove", "account": "example/slack", "as": "me" }),
                json!({ "kind": "labelIcon", "icon": "🤖" }),
                json!({ "kind": "labelRepeatName", "account": "example/slack", "on": false }),
                // How agents sign's rows (L9): a switch, an account's own value, a part or an account back to the defaults.
                json!({ "kind": "labelShow", "part": "word", "to": "off" }),
                json!({ "kind": "labelAccountName", "account": "example/gmail", "name": "Jo Ops" }),
                json!({ "kind": "labelAccountIcon", "account": "example/gmail", "icon": "🦉" }),
                json!({ "kind": "labelAccountDefault", "account": "example/gmail", "part": "name" }),
                json!({ "kind": "labelReset", "account": "example/slack" }),
                // How agents sign's draft (L10): the whole set, prepared once.
                json!({ "kind": "labelApply", "changes": [{ "change": "show", "part": "word", "to": "off" }, { "change": "custom", "account": "example/gmail" }] }),
                json!({ "kind": "takingChange", "account": "example/slack", "change": { "setting": "require", "on": false } }),
                json!({ "kind": "takingChange", "account": "example/slack", "change": { "setting": "acknowledge", "acknowledge": "eyes" } }),
                // A wait, and no reminder, can loosen too (security review of 0.35.0): core judges the wait in force.
                json!({ "kind": "takingChange", "account": "example/gmail", "change": { "setting": "unclaimed", "minutes": 15 } }),
                json!({ "kind": "takingChange", "account": "example/gmail", "change": { "setting": "notify", "on": false } }),
                // An account in no workspace moved into one (screens rework §4a): always approved first.
                json!({ "kind": "tenantMove", "account": "jo", "word": "acme" }),
                // A channel put on this Mac (board add-account.html): always approved first.
                json!({ "kind": "channelInstall", "channel": "resend" }),
                // A profile's change (0.37.0): by its path, and approved in the app.
                json!({ "kind": "orgAdd", "file": "/example/Downloads/acme profile (1).json" }),
                json!({ "kind": "orgUpdate", "organisation": "acme" }),
                json!({ "kind": "searchOn" }),
                json!({ "kind": "searchAccountsAdd", "accounts": ["acme/slack"] }),
                json!({ "kind": "searchAccountsAdd", "accounts": ["acme/gmail", "acme/slack"] }),
                json!({ "kind": "searchModelSet", "address": "http://127.0.0.1:11434", "model": "qwen3-embedding:0.6b" }),
                json!({
                    "kind": "connectionAdd",
                    "app": "claude-code",
                    "name": "Work — Claude Code",
                    "parts": [{ "server": "core" }, { "server": "gmail", "account": "acme/gmail", "readOnly": true }, { "server": "events" }]
                }),
                json!({ "kind": "connectionAdd", "app": "codex", "name": "Reviews — Codex", "parts": [{ "server": "core" }], "profile": "/example/home/.codex-reviews" }),
                json!({ "kind": "connectionAdd", "app": "manual", "name": "Raycast", "parts": [{ "server": "core" }, { "server": "slack" }] }),
                json!({ "kind": "connectionChange", "connectionId": CONNECTION, "parts": [{ "server": "core" }, { "server": "slack" }] }),
                // Core prepares a remove where its entry shadows a wider one (the security review's H1).
                json!({ "kind": "connectionRemove", "connectionId": CONNECTION }),
                json!({ "kind": "connectionMigrate" }),
                json!({ "kind": "connectionMigrateUndo", "connectionId": CONNECTION }),
                // A sign-in's start (screens rework §9): one that widens comes back with its preview.
                json!({ "kind": "signInStart", "channel": "gmail", "account": "acme/gmail", "again": false }),
            ]
        );
    }

    #[test]
    fn laya_calls_build_exactly_the_launcher_words_json_and_pins() {
        let folders = crate::paths::Folders {
            config_dir: "/home/example/.config/agent-communications".into(),
            state_dir: "/home/example/.config/agent-communications/state".into(),
            data_dir: "/home/example/.local/share/agent-communications".into(),
            secrets_dir: "/home/example/.config/agent-communications/secrets".into(),
        };
        let launcher = "/home/example/.local/share/agent-communications/launch/events-daemon";
        let program = crate::launchers::Program {
            program: launcher.into(),
            leading: vec![],
        };
        for (value, name, words) in [
            (
                json!({ "kind": "eventsJudgeModelStatus" }),
                "eventsJudgeModelStatus",
                &["judge", "model", "status"][..],
            ),
            (
                json!({ "kind": "eventsJudgeKindDisable" }),
                "eventsJudgeKindDisable",
                &["judge", "kind", "disable", "laya"][..],
            ),
        ] {
            let built = call(value.clone()).words().expect("words");
            assert_eq!(built.product, Product::EventsDaemon, "{value}");
            assert_eq!(built.words, words, "{value}");
            assert_eq!(built.shape, Shape::Bare, "{value}");
            assert!(built.pins, "{value}");
            assert_eq!(built.timeout, Duration::from_secs(30), "{value}");
            // The whole line: the launcher, the words, `--json`, then the four pins, and nothing else.
            let mut expected = vec![launcher.to_string()];
            expected.extend(words.iter().map(|word| word.to_string()));
            expected.push("--json".into());
            expected.extend(folders.pins());
            assert_eq!(
                crate::runner::argv(&built, &program, &folders, true),
                expected
            );
            // The words are the ones the events daemon's contract runs through its CLI.
            assert_eq!(
                desktop_contract_words(name),
                (built.words.clone(), true),
                "{name}"
            );
        }
    }

    #[test]
    fn events_stop_takes_no_argument_and_the_service_runs_only_from_rust() {
        let stop = call(json!({ "kind": "eventsStop" }))
            .words()
            .expect("words");
        assert_eq!(stop.product, Product::EventsDaemon);
        assert_eq!(stop.words, ["stop"]);
        assert_eq!(stop.shape, Shape::Bare);
        assert!(stop.pins);
        assert!(!call(json!({ "kind": "eventsStop" })).prepares_change());
        assert_eq!(call(json!({ "kind": "eventsStop" })).needs(), None);
        for bad in [
            json!({ "kind": "eventsStop", "force": true }),
            json!({ "kind": "eventsStop", "pid": 4242 }),
            json!({ "kind": "eventsStop", "args": ["--signal"] }),
            // The service itself is started by the app alone: the window has no call for it.
            json!({ "kind": "eventsRun" }),
            json!({ "kind": "run" }),
        ] {
            refused(bad);
        }
        // `run`: the launcher, `run`, then the four pins, without `--json`; the same pins and launcher as every call.
        let run = service_run();
        assert_eq!(run.product, Product::EventsDaemon);
        assert_eq!(run.words, ["run"]);
        assert!(run.pins);
        assert!(run.quiet_updates);
        let folders = crate::paths::Folders {
            config_dir: "/home/example/.config/agent-communications".into(),
            state_dir: "/home/example/.config/agent-communications/state".into(),
            data_dir: "/home/example/.local/share/agent-communications".into(),
            secrets_dir: "/home/example/.config/agent-communications/secrets".into(),
        };
        let launcher = "/home/example/.local/share/agent-communications/launch/events-daemon";
        let program = crate::launchers::Program {
            program: launcher.into(),
            leading: vec![],
        };
        let mut expected = vec![launcher.to_string(), "run".into()];
        expected.extend(folders.pins());
        assert_eq!(
            crate::runner::argv(&run, &program, &folders, false),
            expected
        );
    }

    #[test]
    fn laya_calls_take_no_argument_and_refuse_any_other_kind_or_word() {
        for bad in [
            json!({ "kind": "eventsJudgeKindDisable", "judge": "typesafe" }),
            json!({ "kind": "eventsJudgeKindDisable", "judgeKind": "laya" }),
            json!({ "kind": "eventsJudgeKindDisable", "kindName": "local-endpoint" }),
            json!({ "kind": "eventsJudgeKindDisable", "args": ["laya"] }),
            json!({ "kind": "eventsJudgeKindDisable", "words": ["--force"] }),
            json!({ "kind": "eventsJudgeKindDisable", "approval": ID }),
            json!({ "kind": "eventsJudgeModelStatus", "product": "core" }),
            json!({ "kind": "eventsJudgeModelStatus", "manifestId": "laya-en-onnx-v1" }),
            json!({ "kind": "eventsJudgeModelStatus", "json": false }),
            // Enabling is the terminal's, and removing the model files the CLI's and MCP's: neither is a call.
            json!({ "kind": "eventsJudgeKindEnable" }),
            json!({ "kind": "eventsJudgeModelRemove" }),
        ] {
            refused(bad);
        }
    }

    #[test]
    fn laya_calls_prepare_no_change() {
        for value in [
            json!({ "kind": "eventsJudgeModelStatus" }),
            json!({ "kind": "eventsJudgeKindDisable" }),
        ] {
            assert!(!call(value.clone()).prepares_change(), "{value}");
        }
    }

    #[test]
    fn laya_calls_need_the_release_that_ships_e2() {
        for value in [
            json!({ "kind": "eventsJudgeModelStatus" }),
            json!({ "kind": "eventsJudgeKindDisable" }),
        ] {
            assert_eq!(call(value.clone()).needs(), Some("0.25.0"), "{value}");
        }
        assert!(!crate::version::at_least("0.24.0", LAYA_JUDGE_VERSION));
        assert!(crate::version::at_least("0.25.0", LAYA_JUDGE_VERSION));
    }

    #[test]
    fn each_gated_call_names_the_version_it_needs() {
        assert_eq!(Call::UpdateStatus {}.needs(), Some("0.24.0"));
        assert_eq!(Call::Behaviour {}.needs(), Some("0.22.0"));
        assert_eq!(Call::StandingOff {}.needs(), Some("0.23.0"));
        assert_eq!(Call::Label {}.needs(), None);
        assert_eq!(Call::ApprovalsPending {}.needs(), None);
    }

    /// The Judges section's calls (0.27.1): the events service's two reads, and the disable of a kind whose judges
    /// name an endpoint. Each is the launcher, its words, `--json` and the four pins, and its words are the ones the
    /// events daemon's judges contract runs through its CLI.
    #[test]
    fn judge_calls_build_exactly_the_launcher_words_json_and_pins() {
        let folders = crate::paths::Folders {
            config_dir: "/home/example/.config/agent-communications".into(),
            state_dir: "/home/example/.config/agent-communications/state".into(),
            data_dir: "/home/example/.local/share/agent-communications".into(),
            secrets_dir: "/home/example/.config/agent-communications/secrets".into(),
        };
        let launcher = "/home/example/.local/share/agent-communications/launch/events-daemon";
        let program = crate::launchers::Program {
            program: launcher.into(),
            leading: vec![],
        };
        for (value, name, kind, words) in [
            (
                json!({ "kind": "judgeKindsList" }),
                "judgeKindsList",
                None,
                &["judge", "kinds", "list"][..],
            ),
            (
                json!({ "kind": "judgesList" }),
                "judgesList",
                None,
                &["judges", "list"][..],
            ),
            (
                json!({ "kind": "judgeKindDisable", "judgeKind": "typesafe" }),
                "judgeKindDisable",
                Some("typesafe"),
                &["judge", "kind", "disable", "typesafe"][..],
            ),
            (
                json!({ "kind": "judgeKindDisable", "judgeKind": "local-endpoint" }),
                "judgeKindDisable",
                Some("local-endpoint"),
                &["judge", "kind", "disable", "local-endpoint"][..],
            ),
        ] {
            let built = call(value.clone()).words().expect("words");
            assert_eq!(built.product, Product::EventsDaemon, "{value}");
            assert_eq!(built.words, words, "{value}");
            assert_eq!(built.shape, Shape::Bare, "{value}");
            assert!(built.pins, "{value}");
            assert!(built.quiet_updates, "{value}");
            assert_eq!(built.timeout, Duration::from_secs(30), "{value}");
            let mut expected = vec![launcher.to_string()];
            expected.extend(words.iter().map(|word| word.to_string()));
            expected.push("--json".into());
            expected.extend(folders.pins());
            assert_eq!(
                crate::runner::argv(&built, &program, &folders, true),
                expected
            );
            assert_eq!(
                desktop_judges_contract_words(name, kind),
                (built.words.clone(), true),
                "{value}"
            );
            // A judge call never names Laya, which keeps its own zero-argument calls, and never approves.
            assert!(!built.words.iter().any(|word| word == "laya"), "{value}");
            assert!(!call(value.clone()).prepares_change(), "{value}");
        }
    }

    /// The kind is a closed enum: TypeSafe's hosted Jev or a local model server, by its exact word. A free string,
    /// Laya, another spelling, a missing kind and any other field are refused before a word is built.
    #[test]
    fn judge_calls_refuse_a_free_kind_laya_and_any_other_field() {
        for kind in [
            json!("laya"),
            json!("Typesafe"),
            json!("TYPESAFE"),
            json!("typesafe "),
            json!(" typesafe"),
            json!("local_endpoint"),
            json!("localEndpoint"),
            json!("local"),
            json!("jev"),
            json!(""),
            json!("--json"),
            json!("typesafe --approval ap_0123456789ABCDEFGHJKMNPQRS"),
            json!("typesafe\nlaya"),
            json!(7),
            json!(null),
            json!(true),
            json!(["typesafe"]),
            json!({ "kind": "typesafe" }),
        ] {
            refused(json!({ "kind": "judgeKindDisable", "judgeKind": kind }));
        }
        for bad in [
            json!({ "kind": "judgeKindDisable" }),
            json!({ "kind": "judgeKindDisable", "kindName": "typesafe" }),
            json!({ "kind": "judgeKindDisable", "judge": "typesafe" }),
            json!({ "kind": "judgeKindDisable", "judgeKind": "typesafe", "approval": ID }),
            json!({ "kind": "judgeKindDisable", "judgeKind": "typesafe", "approvalId": ID }),
            json!({ "kind": "judgeKindDisable", "judgeKind": "typesafe", "words": ["--force"] }),
            json!({ "kind": "judgeKindDisable", "judgeKind": "typesafe", "json": false }),
            json!({ "kind": "judgeKindDisable", "judgeKind": "typesafe", "judgeKinds": ["laya"] }),
            json!({ "kind": "judgeKindsList", "judgeKind": "typesafe" }),
            json!({ "kind": "judgeKindsList", "args": ["--all"] }),
            json!({ "kind": "judgesList", "judgeId": "jev" }),
            json!({ "kind": "judgesList", "judgeKind": "typesafe" }),
            json!({ "kind": "judgesList", "product": "core" }),
            // Turning a kind on is the terminal's, and a judge, its key and a model are the CLI's and MCP's.
            json!({ "kind": "judgeKindEnable", "judgeKind": "typesafe" }),
            json!({ "kind": "judgeKindEnable", "judgeKind": "local-endpoint" }),
            json!({ "kind": "judgeAdd" }),
            json!({ "kind": "judgeRemove", "judgeId": "jev" }),
            json!({ "kind": "judgeKeySet", "judgeId": "jev" }),
            json!({ "kind": "judgeTest", "judgeId": "jev" }),
        ] {
            refused(bad);
        }
    }

    /// Laya's two calls stay as Task 11 made them beside the judge calls: no argument, Laya's words, and no kind of
    /// another's. The judge calls are new variants, never a looser Laya call.
    /// `judge setup --route` (0.37.0): a hosted judge by the route `judge routes` lists; the words it takes, and every
    /// mix it refuses before the event service would.
    #[test]
    fn a_hosted_judge_is_set_up_by_its_route() {
        let setup = call(json!({
            "kind": "judgeSetup",
            "judgeKind": "decision-model",
            "route": "solar-decide-openrouter",
        }));
        assert_eq!(setup.needs(), Some(JUDGE_LOCAL_STATUS_VERSION));
        assert_eq!(
            setup.words().expect("words").words,
            [
                "judge",
                "setup",
                "decision-model",
                "--route",
                "solar-decide-openrouter"
            ]
        );
        for wrong in [
            json!({ "kind": "judgeSetup", "judgeKind": "decision-model" }),
            json!({ "kind": "judgeSetup", "judgeKind": "decision-model", "provider": "vercel" }),
            json!({ "kind": "judgeSetup", "judgeKind": "typesafe" }),
            json!({ "kind": "judgeSetup", "judgeKind": "typesafe", "route": "jev-1.14-vercel", "provider": "vercel" }),
            json!({ "kind": "judgeSetup", "judgeKind": "local-endpoint", "route": "jev-1.14-vercel", "url": "http://127.0.0.1:11434" }),
            json!({ "kind": "judgeSetup", "judgeKind": "decision-model", "route": "x", "url": "http://127.0.0.1:11434" }),
        ] {
            assert!(call(wrong.clone()).words().is_err(), "{wrong}");
        }
        for route in ["", "A", "-x", "--route", "a b", "a/b", "a;b"] {
            refused(json!({ "kind": "judgeSetup", "judgeKind": "typesafe", "route": route }));
        }
        assert_eq!(
            call(json!({ "kind": "judgeRoutes" }))
                .words()
                .expect("words")
                .words,
            ["judge", "routes"]
        );
        refused(json!({ "kind": "judgeRoutes", "extra": true }));
    }

    /// `judge local-status` (0.37.0): the two words it takes, closed as `JudgeSetup`'s are; it needs both, and the
    /// events CLI of 0.37.0.
    #[test]
    fn a_local_model_servers_status_is_a_read_of_a_loopback_address() {
        let status = call(json!({
            "kind": "judgeLocalStatus",
            "url": "http://[::1]:11434",
            "model": "nimble:latest",
        }));
        assert_eq!(status.needs(), Some(JUDGE_LOCAL_STATUS_VERSION));
        assert_eq!(JUDGE_LOCAL_STATUS_VERSION, "0.37.0");
        assert_eq!(
            status.words().expect("words").words,
            [
                "judge",
                "local-status",
                "--url",
                "http://[::1]:11434",
                "--model",
                "nimble:latest"
            ]
        );
        for url in [
            "http://localhost:11434",
            "http://10.0.0.1:11434",
            "https://127.0.0.1:11434",
            "http://127.0.0.1",
            "http://127.0.0.1:11434/api/tags",
            "http://127.0.0.1:11434?x=1",
            "--url",
        ] {
            refused(json!({ "kind": "judgeLocalStatus", "url": url, "model": "nimble" }));
        }
        for model in ["", "a b", "--model", "-x"] {
            refused(
                json!({ "kind": "judgeLocalStatus", "url": "http://127.0.0.1:11434", "model": model }),
            );
        }
        refused(json!({ "kind": "judgeLocalStatus", "url": "http://127.0.0.1:11434" }));
        refused(json!({ "kind": "judgeLocalStatus", "model": "nimble" }));
        refused(json!({
            "kind": "judgeLocalStatus",
            "url": "http://127.0.0.1:11434",
            "model": "nimble",
            "extra": true,
        }));
    }

    #[test]
    fn laya_calls_are_unchanged_beside_the_judge_calls() {
        assert_eq!(
            call(json!({ "kind": "eventsJudgeKindDisable" }))
                .words()
                .expect("words")
                .words,
            ["judge", "kind", "disable", "laya"]
        );
        assert_eq!(
            call(json!({ "kind": "eventsJudgeModelStatus" }))
                .words()
                .expect("words")
                .words,
            ["judge", "model", "status"]
        );
        for kind in ["typesafe", "local-endpoint", "laya"] {
            refused(json!({ "kind": "eventsJudgeKindDisable", "judgeKind": kind }));
            refused(json!({ "kind": "eventsJudgeModelStatus", "judgeKind": kind }));
        }
        // Built from the webview's JSON, never as a Rust literal, so this crate still builds when E2's mutants give
        // Laya's disable a field (`e2-t11-rust-disable-takes-a-kind`).
        assert_eq!(
            serde_json::to_value(call(json!({ "kind": "eventsJudgeKindDisable" }))).expect("json"),
            json!({ "kind": "eventsJudgeKindDisable" })
        );
        assert_eq!(
            serde_json::to_value(Call::JudgeKindDisable {
                judge_kind: EndpointJudgeKind::LocalEndpoint
            })
            .expect("json"),
            json!({ "kind": "judgeKindDisable", "judgeKind": "local-endpoint" })
        );
    }

    /// The judge calls need the first events service with judges (Phase E, 0.17.0): before it, `judge kinds list`
    /// and `judges list` answered only Phase E's typed placeholder. Laya's still need 0.25.0.
    #[test]
    fn judge_calls_need_the_release_that_ships_judges() {
        for value in [
            json!({ "kind": "judgeKindsList" }),
            json!({ "kind": "judgesList" }),
            json!({ "kind": "judgeKindDisable", "judgeKind": "typesafe" }),
            json!({ "kind": "judgeKindDisable", "judgeKind": "local-endpoint" }),
        ] {
            assert_eq!(call(value.clone()).needs(), Some("0.17.0"), "{value}");
        }
        assert_eq!(JUDGE_KINDS_VERSION, "0.17.0");
        assert!(!crate::version::at_least("0.16.0", JUDGE_KINDS_VERSION));
        assert!(crate::version::at_least("0.17.0", JUDGE_KINDS_VERSION));
        assert!(crate::version::at_least("0.27.1", JUDGE_KINDS_VERSION));
        assert_eq!(
            call(json!({ "kind": "eventsJudgeKindDisable" })).needs(),
            Some(LAYA_JUDGE_VERSION)
        );
    }

    #[test]
    fn endpoint_judge_kinds_are_exactly_typesafe_and_local_endpoint() {
        assert_eq!(EndpointJudgeKind::Typesafe.word(), "typesafe");
        assert_eq!(EndpointJudgeKind::LocalEndpoint.word(), "local-endpoint");
        for kind in EndpointJudgeKind::ALL {
            assert_eq!(
                serde_json::to_value(kind).expect("json"),
                json!(kind.word())
            );
            assert_eq!(
                serde_json::from_value::<EndpointJudgeKind>(json!(kind.word())).expect("a kind"),
                kind
            );
        }
        assert!(serde_json::from_value::<EndpointJudgeKind>(json!("laya")).is_err());
    }

    /// The whole line a call runs: the launcher, its words, `--json`, then the four pins, and nothing else.
    fn whole_line(value: serde_json::Value) -> Vec<String> {
        let folders = crate::paths::Folders {
            config_dir: "/home/example/.config/agent-communications".into(),
            state_dir: "/home/example/.config/agent-communications/state".into(),
            data_dir: "/home/example/.local/share/agent-communications".into(),
            secrets_dir: "/home/example/.config/agent-communications/secrets".into(),
        };
        let program = crate::launchers::Program {
            program: "/home/example/.local/share/agent-communications/launch/core".into(),
            leading: vec![],
        };
        let built = call(value.clone()).words().expect("words");
        assert_eq!(built.product, Product::Core, "{value}");
        assert_eq!(built.shape, Shape::Envelope, "{value}");
        assert!(built.pins, "{value}");
        assert!(built.quiet_updates, "{value}");
        assert_eq!(built.timeout, Duration::from_secs(30), "{value}");
        let line = crate::runner::argv(&built, &program, &folders, true);
        let mut tail = vec!["--json".to_string()];
        tail.extend(folders.pins());
        assert!(line.ends_with(&tail), "{value}: {line:?}");
        assert_eq!(line[0], program.program, "{value}");
        line[1..line.len() - tail.len()].to_vec()
    }

    /// Approvals → Recent (S5): `approvals list --state <state>` for each finished state, and only those.
    #[test]
    fn finished_approvals_list_each_finished_state_and_no_other() {
        for state in FinishedApprovalState::ALL {
            let word = state.word();
            assert_eq!(
                whole_line(json!({ "kind": "approvalsFinished", "state": word })),
                ["approvals", "list", "--state", word]
            );
            assert_eq!(
                serde_json::to_value(state).expect("json"),
                json!(word),
                "{word}"
            );
        }
        assert_eq!(
            FinishedApprovalState::ALL.map(FinishedApprovalState::word),
            ["approved", "used", "failed", "unknown", "expired", "revoked"]
        );
        // Waiting's state is Waiting's call; a send in flight, a corrupt record and any other word are no state here.
        for state in [
            json!("pending"),
            json!("sending"),
            json!("corrupt"),
            json!("answered"),
            json!("Used"),
            json!("used "),
            json!("used --json"),
            json!(""),
            json!(null),
            json!(["used"]),
            json!(7),
        ] {
            refused(json!({ "kind": "approvalsFinished", "state": state }));
        }
        refused(json!({ "kind": "approvalsFinished" }));
        refused(json!({ "kind": "approvalsFinished", "state": "used", "inbox": "example/gmail" }));
        refused(json!({ "kind": "approvalsFinished", "state": "used", "approvalId": ID }));
        // Pending stays a call of its own, without a state.
        refused(json!({ "kind": "approvalsPending", "state": "pending" }));
        for state in FinishedApprovalState::ALL {
            let call = Call::ApprovalsFinished { state };
            assert_eq!(call.needs(), None, "{state:?}");
            assert!(!call.prepares_change(), "{state:?}");
        }
    }

    /// The activity calls (0.29.0): `activity sessions` and `activity show`, each with `--since` from the closed range,
    /// and `show`'s filters each a closed word, or an account name the grammar checks.
    #[test]
    fn activity_calls_build_exactly_their_words() {
        assert_eq!(
            whole_line(json!({ "kind": "activitySessions", "since": "7d" })),
            ["activity", "sessions", "--since", "7d"]
        );
        assert_eq!(
            whole_line(json!({ "kind": "activitySessions", "since": "30d" })),
            ["activity", "sessions", "--since", "30d"]
        );
        assert_eq!(
            whole_line(json!({ "kind": "activitySessions", "since": { "today": TODAY } })),
            [
                "activity",
                "sessions",
                "--since",
                "2026-10-25T00:00:00.000Z"
            ]
        );
        assert_eq!(
            whole_line(json!({ "kind": "activityShow", "session": SESSION, "since": "7d" })),
            ["activity", "show", SESSION, "--since", "7d"]
        );
        assert_eq!(
            whole_line(json!({
                "kind": "activityShow",
                "session": SESSION,
                "since": { "today": 1_792_882_800u64 },
                "activityKind": "approval",
                "channel": "whatsapp",
                "account": "example/gmail-work",
                "outcome": "failed"
            })),
            [
                "activity",
                "show",
                SESSION,
                "--kind",
                "approval",
                "--channel",
                "whatsapp",
                "--account",
                "example/gmail-work",
                "--outcome",
                "failed",
                "--since",
                "2026-10-24T23:00:00.000Z"
            ]
        );
        for (field, value, flag) in [
            ("activityKind", "told", "--kind"),
            ("channel", "core", "--channel"),
            ("channel", "events", "--channel"),
            ("account", "work", "--account"),
            ("outcome", "ok", "--outcome"),
        ] {
            let mut given = json!({ "kind": "activityShow", "session": SESSION, "since": "30d" });
            given[field] = json!(value);
            assert_eq!(
                whole_line(given),
                ["activity", "show", SESSION, flag, value, "--since", "30d"],
                "{field}"
            );
        }
        for value in [
            json!({ "kind": "activitySessions", "since": "7d" }),
            json!({ "kind": "activityShow", "session": SESSION, "since": "7d" }),
        ] {
            assert_eq!(call(value.clone()).needs(), Some("0.29.0"), "{value}");
            assert!(!call(value.clone()).prepares_change(), "{value}");
        }
        assert_eq!(ACTIVITY_VERSION, "0.29.0");
        assert!(!crate::version::at_least("0.28.0", ACTIVITY_VERSION));
        assert!(crate::version::at_least("0.29.0", ACTIVITY_VERSION));
        assert!(crate::version::at_least(
            "0.29.0-feat-0.29",
            ACTIVITY_VERSION
        ));
    }

    /// Nothing the window sends reaches the activity commands' words unchecked: the key matches core's exactly, every
    /// filter is a closed word, the account is a name, and the range is 7 or 30 days or a whole-minute start of today.
    #[test]
    fn activity_calls_refuse_every_word_outside_their_shapes() {
        for session in [
            json!(""),
            json!("3f9a1c2e7b4d5a6"),
            json!("3f9a1c2e7b4d5a600"),
            json!("3F9A1C2E7B4D5A60"),
            json!("3f9a1c2e7b4d5a6g"),
            json!("-f9a1c2e7b4d5a60"),
            json!("3f9a1c2e7b4d5a60 --json"),
            json!("3f9a1c2e7b4d5a60\n"),
            json!("../../etc/passwd"),
            json!(7),
            json!(null),
        ] {
            refused(json!({ "kind": "activityShow", "session": session, "since": "7d" }));
        }
        for since in [
            json!("today"),
            json!("1d"),
            json!("7"),
            json!("12h"),
            json!("365d"),
            json!("2026-10-25T00:00:00.000Z"),
            json!("7d --kind read"),
            json!({ "today": 1_792_886_401u64 }),
            json!({ "today": 1_792_886_430u64 }),
            json!({ "today": 0 }),
            json!({ "today": 1_577_836_740u64 }),
            json!({ "today": 4_102_444_800u64 }),
            json!({ "today": -60 }),
            json!({ "today": "1792886400" }),
            json!({ "today": 1_792_886_400.5 }),
            json!({ "today": 1_792_886_400u64, "zone": "Europe/London" }),
            json!({ "yesterday": 1_792_886_400u64 }),
            json!(null),
            json!(7),
        ] {
            refused(json!({ "kind": "activitySessions", "since": since }));
            refused(json!({ "kind": "activityShow", "session": SESSION, "since": since }));
        }
        // `since` is never left out: the range is always the screen's.
        refused(json!({ "kind": "activitySessions" }));
        refused(json!({ "kind": "activityShow", "session": SESSION }));
        refused(json!({ "kind": "activityShow", "since": "7d" }));
        for (field, value) in [
            ("activityKind", json!("Read")),
            ("activityKind", json!("send")),
            ("activityKind", json!("read,write")),
            ("activityKind", json!("")),
            ("channel", json!("teams")),
            ("channel", json!("events-daemon")),
            ("channel", json!("Gmail")),
            ("channel", json!("gmail --json")),
            ("account", json!("Example/gmail")),
            ("account", json!("-x")),
            ("account", json!("example/gmail --outcome ok")),
            ("account", json!("in_01EXAMPLE0000000000000000")),
            ("outcome", json!("success")),
            ("outcome", json!("OK")),
            ("kind", json!("read")),
            ("since", json!("forever")),
            ("limit", json!(5)),
            ("mine", json!(true)),
            ("approval", json!(ID)),
            ("args", json!(["--all"])),
        ] {
            let mut given = json!({ "kind": "activityShow", "session": SESSION, "since": "7d" });
            if field == "kind" {
                // The filter is `activityKind`: a second `kind` is no field of a call.
                let text = format!(
                    r#"{{"kind":"activityShow","session":"{SESSION}","since":"7d","kind":{value}}}"#
                );
                assert!(serde_json::from_str::<Call>(&text).is_err(), "{text}");
                continue;
            }
            given[field] = value;
            refused(given);
        }
        refused(json!({ "kind": "activitySessions", "since": "7d", "session": SESSION }));
        refused(json!({ "kind": "activitySessions", "since": "7d", "channel": "gmail" }));
        // `mine`, the settings and recording are no call of the app's; how long activity is kept is, with its days
        // (0.37.0, `activity_retention`), so a retention with none is refused too.
        for kind in [
            "activityMine",
            "activitySettings",
            "activityRecord",
            "activityRetention",
        ] {
            refused(json!({ "kind": kind }));
            refused(json!({ "kind": kind, "since": "7d" }));
        }
    }

    /// The window as Discover sends it, `since` and `until`.
    fn folders(since: serde_json::Value, until: serde_json::Value) -> serde_json::Value {
        json!({ "kind": "activityFolders", "since": since, "until": until })
    }

    /// Discover projects (design 2026-11-18 §3): `activity folders --since <instant> --until <instant>`, each instant
    /// as it arrived, a read that needs the core that first has it — this release's own builds included — and prepares
    /// nothing.
    #[test]
    fn activity_folders_builds_exactly_its_words() {
        assert_eq!(
            whole_line(folders(json!(FOLDERS_SINCE), json!(FOLDERS_UNTIL))),
            [
                "activity",
                "folders",
                "--since",
                FOLDERS_SINCE,
                "--until",
                FOLDERS_UNTIL
            ]
        );
        // Without milliseconds, across a month's end, onto a leap day, and exactly 31 days: each its own words.
        for (since, until) in [
            ("2026-10-20T00:00:00Z", "2026-10-25T00:00:00Z"),
            ("2026-10-31T23:59:59.999Z", "2026-11-01T00:00:00.000Z"),
            ("2028-02-28T12:00:00.000Z", "2028-02-29T12:00:00.000Z"),
            ("2026-10-01T00:00:00.000Z", "2026-11-01T00:00:00.000Z"),
            ("2026-12-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z"),
        ] {
            assert_eq!(
                whole_line(folders(json!(since), json!(until))),
                ["activity", "folders", "--since", since, "--until", until],
            );
        }
        let read = call(folders(json!(FOLDERS_SINCE), json!(FOLDERS_UNTIL)));
        assert_eq!(read.needs(), Some(ACTIVITY_FOLDERS_VERSION));
        assert!(!read.prepares_change());
        assert!(read.input().is_none());
        assert_eq!(ACTIVITY_FOLDERS_VERSION, "0.37.0");
        assert!(!crate::version::at_least(
            "0.36.9",
            ACTIVITY_FOLDERS_VERSION
        ));
        assert!(crate::version::at_least("0.37.0", ACTIVITY_FOLDERS_VERSION));
        assert!(crate::version::at_least(
            "0.37.0-feat-0.37-discover-core",
            ACTIVITY_FOLDERS_VERSION
        ));
        assert!(crate::version::at_least(
            "0.37.0+live-20261119T0100",
            ACTIVITY_FOLDERS_VERSION
        ));
    }

    /// An instant is read the way core's own `iso_time` writes one, to the millisecond, so the bounds are exact.
    #[test]
    fn a_utc_instant_is_its_milliseconds_since_the_epoch() {
        for seconds in [EARLIEST_TODAY, TODAY, 1_830_297_599, LATEST_TODAY - 1] {
            let instant = UtcInstant::try_from(iso_time(seconds)).expect("an instant");
            assert_eq!(instant.ms(), seconds * 1_000, "{seconds}");
            assert_eq!(instant.as_str(), iso_time(seconds));
        }
        let at = UtcInstant::try_from("2026-10-25T00:00:00.250Z".to_string()).expect("an instant");
        assert_eq!(at.ms(), SINCE_MS + 250);
    }

    /// Nothing the window sends reaches `activity folders` unchecked: each instant is RFC 3339 in UTC with ASCII digits,
    /// a real date and time in 2020 to 2099; the window runs forwards and covers 31 days at most; and no other field —
    /// an option, a folder, an approval — is taken beside the two.
    #[test]
    fn activity_folders_refuses_bad_instants_windows_and_extra_keys() {
        for bad in [
            json!("2026-10-20"),
            json!("2026-10-20T00:00"),
            json!("2026-10-20T00:00:00"),
            json!("2026-10-20T00:00:00+00:00"),
            json!("2026-10-20T01:00:00.000+01:00"),
            json!("2026-10-20 00:00:00Z"),
            json!("2026-10-20t00:00:00Z"),
            json!("2026-10-20T00:00:00z"),
            json!("2026-10-20T00:00:00.0Z"),
            json!("2026-10-20T00:00:00.00Z"),
            json!("2026-10-20T00:00:00.000000Z"),
            json!("2026-10-20T00:00:00,000Z"),
            json!("+2026-10-20T00:00:00Z"),
            json!("02026-10-20T00:00:00Z"),
            json!("2026-13-01T00:00:00Z"),
            json!("2026-00-10T00:00:00Z"),
            json!("2026-10-00T00:00:00Z"),
            json!("2026-02-29T00:00:00Z"),
            json!("2026-04-31T00:00:00Z"),
            json!("2026-10-20T24:00:00Z"),
            json!("2026-10-20T23:60:00Z"),
            json!("2026-10-20T23:59:60Z"),
            json!("2019-12-31T23:59:59.999Z"),
            json!("2100-01-01T00:00:00Z"),
            json!("0000-01-01T00:00:00Z"),
            json!("\u{ff12}026-10-20T00:00:00Z"),
            json!("\u{0662}026-10-20T00:00:00Z"),
            json!(" 2026-10-20T00:00:00Z"),
            json!("2026-10-20T00:00:00Z "),
            json!("2026-10-20T00:00:00Z\n"),
            json!("2026-10-20T00:00:00Z --json"),
            json!("--all"),
            json!("30d"),
            json!("7d"),
            json!("now"),
            json!(""),
            json!(1_792_454_400_000u64),
            json!({ "today": TODAY }),
            json!(null),
        ] {
            refused(folders(bad.clone(), json!(FOLDERS_UNTIL)));
            refused(folders(json!(FOLDERS_SINCE), bad));
        }
        // The window runs forwards: an empty one and a backwards one are refused, a millisecond is enough.
        refused(folders(json!(FOLDERS_SINCE), json!(FOLDERS_SINCE)));
        refused(folders(json!(FOLDERS_UNTIL), json!(FOLDERS_SINCE)));
        refused(folders(
            json!("2026-10-20T00:00:00.001Z"),
            json!("2026-10-20T00:00:00Z"),
        ));
        assert_eq!(
            whole_line(folders(
                json!("2026-10-20T00:00:00Z"),
                json!("2026-10-20T00:00:00.001Z")
            )),
            [
                "activity",
                "folders",
                "--since",
                "2026-10-20T00:00:00Z",
                "--until",
                "2026-10-20T00:00:00.001Z"
            ]
        );
        // 31 days at most: a millisecond past them, and a whole day past them, are refused.
        refused(folders(
            json!("2026-10-01T00:00:00.000Z"),
            json!("2026-11-01T00:00:00.001Z"),
        ));
        refused(folders(
            json!("2026-10-01T00:00:00.000Z"),
            json!("2026-11-02T00:00:00.000Z"),
        ));
        refused(folders(
            json!("2026-01-01T00:00:00.000Z"),
            json!("2026-12-31T00:00:00.000Z"),
        ));
        // Both are needed: neither has a default here.
        refused(json!({ "kind": "activityFolders" }));
        refused(json!({ "kind": "activityFolders", "since": FOLDERS_SINCE }));
        refused(json!({ "kind": "activityFolders", "until": FOLDERS_UNTIL }));
        // Exactly its two fields: anything beside them is refused, whatever it is.
        for (field, extra) in [
            ("session", json!(SESSION)),
            ("folder", json!("/example/home/work")),
            ("channel", json!("slack")),
            ("account", json!("acme/slack")),
            ("limit", json!(50)),
            ("json", json!(false)),
            ("args", json!(["--all"])),
            ("words", json!(["--until", "2099-01-01T00:00:00Z"])),
            ("approval", json!(ID)),
            ("appApproval", json!(ID)),
            ("days", json!(30)),
            ("Since", json!(FOLDERS_SINCE)),
        ] {
            let mut given = folders(json!(FOLDERS_SINCE), json!(FOLDERS_UNTIL));
            given[field] = extra;
            refused(given);
        }
        // A second `kind` is no field of a call.
        let text = format!(
            r#"{{"kind":"activityFolders","since":"{FOLDERS_SINCE}","until":"{FOLDERS_UNTIL}","kind":"activitySessions"}}"#
        );
        assert!(serde_json::from_str::<Call>(&text).is_err(), "{text}");
        // The span forms the Activity screen sends are not instants here.
        refused(json!({ "kind": "activityFolders", "since": "30d", "until": FOLDERS_UNTIL }));
    }

    /// The whole line an events call runs: the events launcher, its words, `--json`, then the four pins, and nothing
    /// else; and the words alone, back.
    fn events_line(value: serde_json::Value) -> Vec<String> {
        let folders = crate::paths::Folders {
            config_dir: "/home/example/.config/agent-communications".into(),
            state_dir: "/home/example/.config/agent-communications/state".into(),
            data_dir: "/home/example/.local/share/agent-communications".into(),
            secrets_dir: "/home/example/.config/agent-communications/secrets".into(),
        };
        let program = crate::launchers::Program {
            program: "/home/example/.local/share/agent-communications/launch/events-daemon".into(),
            leading: vec![],
        };
        let built = call(value.clone()).words().expect("words");
        assert_eq!(built.product, Product::EventsDaemon, "{value}");
        assert_eq!(built.shape, Shape::Bare, "{value}");
        assert!(built.pins, "{value}");
        assert!(built.quiet_updates, "{value}");
        assert_eq!(built.timeout, Duration::from_secs(30), "{value}");
        let line = crate::runner::argv(&built, &program, &folders, true);
        let mut tail = vec!["--json".to_string()];
        tail.extend(folders.pins());
        assert!(line.ends_with(&tail), "{value}: {line:?}");
        assert_eq!(line[0], program.program, "{value}");
        line[1..line.len() - tail.len()].to_vec()
    }

    /// The queue's calls (0.30.0, design 2026-10-25-action-queue §8): the two reads and the four changes the app applies
    /// itself, each the events launcher, its words, `--json` and the pins, and nothing else.
    #[test]
    fn queue_calls_build_exactly_their_words() {
        for state in QueueState::ALL {
            let word = state.word();
            assert_eq!(
                events_line(json!({ "kind": "queueList", "state": word })),
                ["queue", "list", "--state", word]
            );
            assert_eq!(serde_json::to_value(state).expect("json"), json!(word));
        }
        assert_eq!(
            QueueState::ALL.map(QueueState::word),
            ["open", "done", "dismissed", "all"]
        );
        assert_eq!(
            events_line(json!({
                "kind": "queueList",
                "state": "open",
                "rule": "rule-1",
                "channel": "slack",
                "since": "7d",
                "limit": 100
            })),
            [
                "queue",
                "list",
                "--state",
                "open",
                "--rule",
                "rule-1",
                "--channel",
                "slack",
                "--since",
                "7d",
                "--limit",
                "100"
            ]
        );
        assert_eq!(
            events_line(
                json!({ "kind": "queueList", "state": "done", "since": { "today": TODAY } })
            ),
            [
                "queue",
                "list",
                "--state",
                "done",
                "--since",
                "2026-10-25T00:00:00.000Z"
            ]
        );
        for channel in QueueChannel::ALL {
            assert_eq!(
                events_line(
                    json!({ "kind": "queueList", "state": "all", "channel": channel.word() })
                ),
                [
                    "queue",
                    "list",
                    "--state",
                    "all",
                    "--channel",
                    channel.word()
                ]
            );
        }
        assert_eq!(
            QueueChannel::ALL.map(QueueChannel::word),
            ["gmail", "slack", "resend", "whatsapp"]
        );
        for (limit, word) in [(1u64, "1"), (50, "50"), (200, "200")] {
            assert_eq!(
                events_line(json!({ "kind": "queueList", "state": "open", "limit": limit })),
                ["queue", "list", "--state", "open", "--limit", word]
            );
        }
        assert_eq!(
            events_line(json!({ "kind": "queueCounts" })),
            ["queue", "counts"]
        );
        for (kind, verb) in [
            ("queueDone", "done"),
            ("queueDismiss", "dismiss"),
            ("queueReopen", "reopen"),
        ] {
            assert_eq!(
                events_line(json!({ "kind": kind, "itemId": QUEUE_ITEM })),
                ["queue", verb, QUEUE_ITEM]
            );
        }
        assert_eq!(
            events_line(json!({ "kind": "queueClear" })),
            ["queue", "clear"]
        );
        // Every one needs the first events service with the queue, and none prepares a change: the reads change
        // nothing, and done, dismiss, reopen and clear change only the person's own list, which the app applies (DA10).
        for value in [
            json!({ "kind": "queueList", "state": "open" }),
            json!({ "kind": "queueCounts" }),
            json!({ "kind": "queueDone", "itemId": QUEUE_ITEM }),
            json!({ "kind": "queueDismiss", "itemId": QUEUE_ITEM }),
            json!({ "kind": "queueReopen", "itemId": QUEUE_ITEM }),
            json!({ "kind": "queueClear" }),
        ] {
            assert_eq!(call(value.clone()).needs(), Some("0.30.0"), "{value}");
            assert!(!call(value.clone()).prepares_change(), "{value}");
        }
        assert_eq!(QUEUE_VERSION, "0.30.0");
        assert!(!crate::version::at_least("0.29.0", QUEUE_VERSION));
        assert!(!crate::version::at_least("0.29.9", QUEUE_VERSION));
        assert!(crate::version::at_least("0.30.0", QUEUE_VERSION));
        assert!(crate::version::at_least("0.30.0-feat-0.30", QUEUE_VERSION));
    }

    /// Nothing the window sends reaches the queue's words unchecked: the item id matches the event service's exactly,
    /// the state, channel and range are closed words, the rule a checked id, the limit 1 to 200, and no call takes a
    /// field it does not name.
    #[test]
    fn queue_calls_refuse_bad_ids_enums_and_extra_fields() {
        for item in [
            json!(""),
            json!("qi_"),
            json!("qi_01J9Z8QF0000000000000000A"),
            json!("qi_01J9Z8QF0000000000000000ABC"),
            json!("qi_01J9Z8QF0000000000000000AI"),
            json!("qi_01J9Z8QF0000000000000000AL"),
            json!("qi_01J9Z8QF0000000000000000AO"),
            json!("qi_01J9Z8QF0000000000000000AU"),
            json!("qi_01j9z8qf0000000000000000ab"),
            json!("QI_01J9Z8QF0000000000000000AB"),
            json!("ap_0123456789ABCDEFGHJKMNPQRS"),
            json!("-qi_01J9Z8QF0000000000000000A"),
            json!("qi_01J9Z8QF0000000000000000AB --json"),
            json!("qi_01J9Z8QF0000000000000000AB\n"),
            json!(" qi_01J9Z8QF0000000000000000AB"),
            json!("../qi_01J9Z8QF0000000000000000"),
            json!("--all"),
            json!(7),
            json!(null),
            json!(["qi_01J9Z8QF0000000000000000AB"]),
            json!({ "id": "qi_01J9Z8QF0000000000000000AB" }),
        ] {
            for kind in ["queueDone", "queueDismiss", "queueReopen"] {
                refused(json!({ "kind": kind, "itemId": item }));
            }
        }
        for kind in ["queueDone", "queueDismiss", "queueReopen"] {
            // The item is never left out, and is named `itemId`, nothing else.
            refused(json!({ "kind": kind }));
            refused(json!({ "kind": kind, "id": QUEUE_ITEM }));
            refused(json!({ "kind": kind, "item": QUEUE_ITEM }));
            for (field, value) in [
                ("state", json!("done")),
                ("approval", json!(ID)),
                ("approvalId", json!(ID)),
                ("args", json!(["--all"])),
                ("json", json!(false)),
                ("force", json!(true)),
                ("rule", json!("rule-1")),
            ] {
                let mut given = json!({ "kind": kind, "itemId": QUEUE_ITEM });
                given[field] = value;
                refused(given);
            }
        }
        for state in [
            json!("pending"),
            json!("closed"),
            json!("expired"),
            json!("Open"),
            json!("OPEN"),
            json!("open "),
            json!("open --json"),
            json!("open,done"),
            json!(""),
            json!(null),
            json!(7),
            json!(["open"]),
        ] {
            refused(json!({ "kind": "queueList", "state": state }));
        }
        // The state is always said: the screen asks for one tab's items.
        refused(json!({ "kind": "queueList" }));
        // A filter left out, or given as null, is no filter: the words carry none.
        assert_eq!(
            events_line(
                json!({ "kind": "queueList", "state": "open", "channel": null, "limit": null })
            ),
            ["queue", "list", "--state", "open"]
        );
        for (field, value) in [
            ("channel", json!("events")),
            ("channel", json!("core")),
            ("channel", json!("Gmail")),
            ("channel", json!("teams")),
            ("channel", json!("gmail --json")),
            ("channel", json!("")),
            ("rule", json!("")),
            ("rule", json!("-r")),
            ("rule", json!("--json")),
            ("rule", json!("rule 1")),
            ("rule", json!("rule-1 --state all")),
            ("rule", json!("rule\n")),
            ("rule", json!("rule\u{202e}")),
            ("rule", json!("r".repeat(129))),
            ("rule", json!(7)),
            ("rule", json!(["rule-1"])),
            ("since", json!("1d")),
            ("since", json!("today")),
            ("since", json!("365d")),
            ("since", json!("2026-10-25T00:00:00.000Z")),
            ("since", json!("7d --limit 5")),
            ("since", json!({ "today": 1_792_886_401u64 })),
            ("since", json!({ "today": 0 })),
            ("since", json!(7)),
            ("limit", json!(0)),
            ("limit", json!(201)),
            ("limit", json!(-1)),
            ("limit", json!(1.5)),
            ("limit", json!("100")),
            ("account", json!("example/gmail")),
            ("itemId", json!(QUEUE_ITEM)),
            ("show", json!(true)),
            ("content", json!(false)),
            ("approval", json!(ID)),
            ("args", json!(["--all"])),
        ] {
            let mut given = json!({ "kind": "queueList", "state": "open" });
            given[field] = value;
            refused(given);
        }
        for kind in ["queueCounts", "queueClear"] {
            for (field, value) in [
                ("state", json!("done")),
                ("itemId", json!(QUEUE_ITEM)),
                ("rule", json!("rule-1")),
                ("approval", json!(ID)),
                ("args", json!(["--all"])),
                ("force", json!(true)),
            ] {
                let mut given = json!({ "kind": kind });
                given[field] = value;
                refused(given);
            }
        }
        // What the queue's CLI has besides, the app never calls: `show` reads one item it already listed, `items` is
        // the agents' content-free list, and nothing approves, deletes or reads an item another way.
        for kind in [
            "queueShow",
            "queueItems",
            "queueApprove",
            "queueDelete",
            "queueRead",
            "queueOpen",
            "queuePurge",
            "queue",
        ] {
            refused(json!({ "kind": kind }));
            refused(json!({ "kind": kind, "itemId": QUEUE_ITEM }));
        }
        assert_eq!(
            QueueLimit::try_from(0).expect_err("none").code,
            "APP_REFUSED"
        );
        assert_eq!(
            QueueLimit::try_from(QUEUE_LIMIT_MAX).map(u64::from).ok(),
            Some(200)
        );
    }

    /// The lanes' calls (0.31.0, design 2026-10-25-routing B1): `lane list`, a read, and `lane unbind <lane>`, a
    /// tightening the app applies itself; each the events launcher, its words, `--json` and the pins, and nothing else.
    /// The picker's read of recent agent windows is core's `activity sessions` over the last 24 hours.
    #[test]
    fn lane_calls_build_exactly_their_words() {
        assert_eq!(events_line(json!({ "kind": "laneList" })), ["lane", "list"]);
        let longest = "x".repeat(40);
        for lane in ["david", "billing", "a", "lane-2", longest.as_str()] {
            assert_eq!(
                events_line(json!({ "kind": "laneUnbind", "lane": lane })),
                ["lane", "unbind", lane]
            );
        }
        for value in [
            json!({ "kind": "laneList" }),
            json!({ "kind": "laneUnbind", "lane": "david" }),
        ] {
            assert_eq!(call(value.clone()).needs(), Some("0.31.0"), "{value}");
            assert!(!call(value.clone()).prepares_change(), "{value}");
        }
        assert_eq!(LANES_VERSION, "0.31.0");
        assert!(!crate::version::at_least("0.30.0", LANES_VERSION));
        assert!(!crate::version::at_least("0.30.9", LANES_VERSION));
        assert!(crate::version::at_least("0.31.0", LANES_VERSION));
        assert!(crate::version::at_least("0.31.0-feat-0.31", LANES_VERSION));
        assert_eq!(
            whole_line(json!({ "kind": "activitySessions", "since": "24h" })),
            ["activity", "sessions", "--since", "24h"]
        );
        assert_eq!(ActivitySince::Day.word(), "24h");
        assert_eq!(
            serde_json::to_value(ActivitySince::Day).expect("json"),
            json!("24h")
        );
    }

    /// Nothing the window sends reaches a lane's words unchecked: the name is 1 to 40 of `[a-z0-9-]`, no call takes a
    /// field it does not name, and nothing binds, reads a lane's items or asks who a window is: binding is the person's,
    /// at a terminal.
    #[test]
    fn lane_calls_refuse_bad_names_and_extra_fields() {
        for lane in [
            json!(""),
            json!("-david"),
            json!("--json"),
            json!("David"),
            json!("david_slack"),
            json!("david.slack"),
            json!("david slack"),
            json!("david --window 3f9a1c2e7b4d5a60"),
            json!("david\n"),
            json!("david\u{202e}"),
            json!("david\u{200b}"),
            json!("x".repeat(41)),
            json!("../david"),
            json!(7),
            json!(null),
            json!(["david"]),
            json!({ "name": "david" }),
        ] {
            refused(json!({ "kind": "laneUnbind", "lane": lane }));
        }
        // The lane is never left out, and is named `lane`, nothing else.
        refused(json!({ "kind": "laneUnbind" }));
        refused(json!({ "kind": "laneUnbind", "name": "david" }));
        for (field, value) in [
            ("window", json!(SESSION)),
            ("approval", json!(ID)),
            ("approvalId", json!(ID)),
            ("args", json!(["--all"])),
            ("json", json!(false)),
            ("force", json!(true)),
            ("all", json!(true)),
        ] {
            let mut given = json!({ "kind": "laneUnbind", "lane": "david" });
            given[field] = value.clone();
            refused(given);
            let mut list = json!({ "kind": "laneList" });
            list[field] = value;
            refused(list);
        }
        refused(json!({ "kind": "laneList", "lane": "david" }));
        // Binding from the app (0.37.0) takes exactly a lane and a window, and runs only after macOS confirms the device's
        // owner (`app_approvals`): `lane_bind_from_the_app_hands_the_checked_lane_name_on_stdin`.
        refused(json!({ "kind": "laneBind" }));
        refused(json!({ "kind": "laneBind", "lane": "david" }));
        for kind in [
            "laneItem",
            "laneWatch",
            "laneWait",
            "laneWhoami",
            "lane",
            "lanes",
        ] {
            refused(json!({ "kind": kind }));
            refused(json!({ "kind": kind, "lane": "david" }));
            refused(json!({ "kind": kind, "lane": "david", "window": SESSION }));
        }
    }

    /// The rules' and deliveries' calls (0.32.0, owner feedback §3.4 and §3.5): `rule show`, `rule disable` and `rule
    /// remove` for one rule, and `delivery show`, `dryrun show`, `delivery retry` and `delivery drop` for one delivery;
    /// each the events launcher, its words, `--json` and the pins, and nothing else.
    #[test]
    fn rule_and_delivery_calls_build_exactly_their_words() {
        let longest_rule = "r".repeat(128);
        for rule in [
            "mail-subject",
            "invoices",
            "rule_example",
            "team:rule@1",
            "rule.v2",
            "r",
            longest_rule.as_str(),
        ] {
            for (kind, verb) in [
                ("eventsRuleShow", "show"),
                ("eventsRuleDisable", "disable"),
                ("eventsRuleRemove", "remove"),
            ] {
                assert_eq!(
                    events_line(json!({ "kind": kind, "ruleId": rule })),
                    ["rule", verb, rule]
                );
            }
        }
        let longest_delivery = "d".repeat(128);
        for delivery in [DELIVERY, "dlv_example_1", "D", longest_delivery.as_str()] {
            for (kind, noun, verb) in [
                ("eventsDeliveryShow", "delivery", "show"),
                ("eventsDryrunShow", "dryrun", "show"),
                ("eventsDeliveryRetry", "delivery", "retry"),
                ("eventsDeliveryDrop", "delivery", "drop"),
            ] {
                assert_eq!(
                    events_line(json!({ "kind": kind, "deliveryId": delivery })),
                    [noun, verb, delivery]
                );
            }
        }
        // `delivery show` and `dryrun show --json` from the app are 0.32.0's; the rest are as old as the event service.
        // None prepares a change: Turn off and Remove are tightenings, and Try now and Stop trying act on one delivery,
        // each applied by the app itself (DA10).
        for (value, needs) in [
            (
                json!({ "kind": "eventsRuleShow", "ruleId": "mail-subject" }),
                None,
            ),
            (
                json!({ "kind": "eventsRuleDisable", "ruleId": "mail-subject" }),
                None,
            ),
            (
                json!({ "kind": "eventsRuleRemove", "ruleId": "mail-subject" }),
                None,
            ),
            (
                json!({ "kind": "eventsDeliveryShow", "deliveryId": DELIVERY }),
                Some("0.32.0"),
            ),
            (
                json!({ "kind": "eventsDryrunShow", "deliveryId": DELIVERY }),
                Some("0.32.0"),
            ),
            (
                json!({ "kind": "eventsDeliveryRetry", "deliveryId": DELIVERY }),
                None,
            ),
            (
                json!({ "kind": "eventsDeliveryDrop", "deliveryId": DELIVERY }),
                None,
            ),
        ] {
            assert_eq!(call(value.clone()).needs(), needs, "{value}");
            assert!(!call(value.clone()).prepares_change(), "{value}");
        }
        assert_eq!(DELIVERY_DETAIL_VERSION, "0.32.0");
        assert!(!crate::version::at_least("0.31.0", DELIVERY_DETAIL_VERSION));
        assert!(!crate::version::at_least("0.31.9", DELIVERY_DETAIL_VERSION));
        assert!(crate::version::at_least("0.32.0", DELIVERY_DETAIL_VERSION));
        assert!(crate::version::at_least(
            "0.32.0-feat-0.32",
            DELIVERY_DETAIL_VERSION
        ));
    }

    /// Laya turned on from the app (0.37.0, screens rework §8): exactly the words the events daemon's half of the Laya
    /// contract names for it, with `--json`, the event service's 0.37.0 needed and the origin check's time given; never an
    /// approval of the app's, and never a change the app prepares.
    #[test]
    fn laya_setup_is_the_daemon_contracts_words() {
        let setup = call(json!({ "kind": "layaSetup" }));
        let words = setup.words().expect("words");
        let (contract, json) = desktop_contract_words("layaSetup");
        assert_eq!(words.words, contract);
        assert!(json, "the contract runs it with --json");
        assert_eq!(words.product, Product::EventsDaemon);
        assert!(words.timeout >= APP_APPROVAL_TIMEOUT);
        assert_eq!(setup.needs(), Some(LAYA_SETUP_VERSION));
        assert_eq!(LAYA_SETUP_VERSION, "0.37.0");
        assert!(!setup.prepares_change());
        assert!(
            !words.words.iter().any(|word| word.starts_with("--approval")
                || word == "--app-approval"
                || word == "approve")
        );
        refused(json!({ "kind": "layaSetup", "judgeKind": "typesafe" }));
        refused(json!({ "kind": "layaSetup", "approval": ID }));
    }

    /// Binding a lane from the app (0.37.0, B1's note): `lane bind <lane> --window <id>`, the lane's name on stdin from
    /// its own checked argument and never anything the window typed; no change the app prepares, no approval carried, the
    /// event service's 0.37.0 needed, and the origin check's time given. macOS's prompt comes first (`app_approvals`).
    #[test]
    fn lane_bind_from_the_app_hands_the_checked_lane_name_on_stdin() {
        let bind =
            call(json!({ "kind": "laneBind", "lane": "david", "window": "3f9a1c2e7b4d5a60" }));
        let words = bind.words().expect("words");
        assert_eq!(words.product, Product::EventsDaemon);
        assert_eq!(
            words.words,
            ["lane", "bind", "david", "--window", "3f9a1c2e7b4d5a60"]
        );
        assert!(words.pins);
        assert!(words.timeout >= APP_APPROVAL_TIMEOUT);
        assert_eq!(bind.input(), Some(b"david".to_vec()));
        assert_eq!(bind.needs(), Some(LANE_BIND_APP_VERSION));
        assert_eq!(LANE_BIND_APP_VERSION, "0.37.0");
        assert!(!bind.prepares_change());
        // A lane that is no lane's name, a bad window, a typed name (the window no longer gives one) and an extra field
        // are each refused as they arrive.
        for value in [
            json!({ "kind": "laneBind", "lane": "David", "window": "3f9a1c2e7b4d5a60" }),
            json!({ "kind": "laneBind", "lane": "", "window": "3f9a1c2e7b4d5a60" }),
            json!({ "kind": "laneBind", "lane": "david\n", "window": "3f9a1c2e7b4d5a60" }),
            json!({ "kind": "laneBind", "lane": "--all", "window": "3f9a1c2e7b4d5a60" }),
            json!({ "kind": "laneBind", "lane": "david" }),
            json!({ "kind": "laneBind", "lane": "david", "window": "window-1" }),
            json!({ "kind": "laneBind", "lane": "david", "window": "3f9a1c2e7b4d5a60", "typed": "david" }),
            json!({ "kind": "laneBind", "lane": "david", "window": "3f9a1c2e7b4d5a60", "json": true }),
        ] {
            refused(value);
        }
    }

    /// Sending again a delivery that gave up (0.37.0, screens rework §8): `delivery resend <delivery>`, the person's act,
    /// which the CLI checks came from the attested app. It is no change the app prepares, carries no approval,
    /// needs the event service's 0.37.0, and waits as long as a call the origin check runs for.
    #[test]
    fn delivery_resend_is_the_persons_act_with_the_origin_checks_time() {
        let resend = call(json!({ "kind": "eventsDeliveryResend", "deliveryId": DELIVERY }));
        let words = resend.words().expect("words");
        assert_eq!(words.product, Product::EventsDaemon);
        assert_eq!(words.words, ["delivery", "resend", DELIVERY]);
        assert!(words.pins);
        assert!(words.timeout >= APP_APPROVAL_TIMEOUT);
        assert!(
            !words.words.iter().any(|word| word.starts_with("--approval")
                || word == "--app-approval"
                || word == "approve")
        );
        assert_eq!(resend.needs(), Some(DELIVERY_RESEND_VERSION));
        assert_eq!(DELIVERY_RESEND_VERSION, "0.37.0");
        assert!(!resend.prepares_change());
        // An event delivery's key (`<event>:<subscriber>`) is no delivery id the app takes, so nothing sends one again.
        refused(
            json!({ "kind": "eventsDeliveryResend", "deliveryId": "wfe_0123456789abcdefghjkmnpqrs:events-dashboard" }),
        );
        refused(json!({ "kind": "eventsDeliveryResend", "deliveryId": DELIVERY, "again": true }));
    }

    /// Nothing the window sends reaches a rule's or a delivery's words unchecked: each id is a word of the grammar's,
    /// never an option or two words; and each call names exactly its fields. Since 0.33.0 the rule editor creates and
    /// updates a rule, but only from one document on stdin, at most `RULE_DOCUMENT_LIMIT` bytes, with no field beside
    /// it; it prepares an activation, and switching it on stays the person's approval. Nothing tests a rule or lists
    /// the dry-run log.
    #[test]
    fn rule_and_delivery_calls_refuse_bad_ids_and_extra_fields() {
        let rule_kinds = ["eventsRuleShow", "eventsRuleDisable", "eventsRuleRemove"];
        let delivery_kinds = [
            "eventsDeliveryShow",
            "eventsDryrunShow",
            "eventsDeliveryRetry",
            "eventsDeliveryDrop",
            "eventsDeliveryResend",
        ];
        for rule in [
            json!(""),
            json!("-r"),
            json!("--json"),
            json!("--all"),
            json!("rule 1"),
            json!("mail-subject --json"),
            json!("mail-subject\n"),
            json!("mail-subject\u{202e}"),
            json!("mail-subject\u{200b}"),
            json!(" mail-subject"),
            json!("../mail-subject"),
            json!("mail/subject"),
            json!("_rule"),
            json!(".rule"),
            json!("r".repeat(129)),
            json!(7),
            json!(null),
            json!(["mail-subject"]),
            json!({ "id": "mail-subject" }),
        ] {
            for kind in rule_kinds {
                refused(json!({ "kind": kind, "ruleId": rule }));
            }
        }
        for delivery in [
            json!(""),
            json!("-d"),
            json!("--json"),
            json!("--all"),
            json!("_dlv"),
            json!("dlv 1"),
            json!("dlv.1"),
            json!("dlv:1"),
            json!("dlv@1"),
            json!("dlv/1"),
            json!("../dlv"),
            json!("dlv_1 --json"),
            json!("dlv_1\n"),
            json!("dlv_1\u{202e}"),
            json!("dlv_1\u{200b}"),
            json!(" dlv_1"),
            json!("d".repeat(129)),
            json!(7),
            json!(null),
            json!([DELIVERY]),
            json!({ "id": DELIVERY }),
        ] {
            for kind in delivery_kinds {
                refused(json!({ "kind": kind, "deliveryId": delivery }));
            }
        }
        // Each id is never left out, and is named exactly: `ruleId` for a rule, `deliveryId` for a delivery.
        for kind in rule_kinds {
            refused(json!({ "kind": kind }));
            refused(json!({ "kind": kind, "rule": "mail-subject" }));
            refused(json!({ "kind": kind, "id": "mail-subject" }));
            refused(json!({ "kind": kind, "deliveryId": DELIVERY }));
        }
        for kind in delivery_kinds {
            refused(json!({ "kind": kind }));
            refused(json!({ "kind": kind, "delivery": DELIVERY }));
            refused(json!({ "kind": kind, "id": DELIVERY }));
            refused(json!({ "kind": kind, "ruleId": "mail-subject" }));
        }
        for (field, value) in [
            ("version", json!(2)),
            ("approval", json!(ID)),
            ("approvalId", json!(ID)),
            ("args", json!(["--all"])),
            ("json", json!(false)),
            ("force", json!(true)),
            ("all", json!(true)),
        ] {
            for kind in rule_kinds {
                let mut given = json!({ "kind": kind, "ruleId": "mail-subject" });
                given[field] = value.clone();
                refused(given);
            }
            for kind in delivery_kinds {
                let mut given = json!({ "kind": kind, "deliveryId": DELIVERY });
                given[field] = value.clone();
                refused(given);
            }
        }
        // Since 0.33.0 the rule editor prepares an activation with `eventsRuleEnable`, which takes a rule and its version
        // and nothing else; switching it on stays the person's press (`eventsRuleApprove`).
        refused(json!({ "kind": "eventsRuleEnable" }));
        refused(json!({ "kind": "eventsRuleEnable", "ruleId": "mail-subject" }));
        refused(
            json!({ "kind": "eventsRuleEnable", "ruleId": "mail-subject", "version": 2, "deliveryId": DELIVERY }),
        );
        // Creating and updating a rule take its one document, and nothing beside it: a document within the cap is taken,
        // one past it is refused, as is any other field — an id, a version or an argument — next to it.
        let limit = crate::rule_editor::RULE_DOCUMENT_LIMIT;
        let padded = |padding: usize| {
            let mut document = RULE_DOCUMENT.clone();
            document["padding"] = json!("");
            let base = serde_json::to_vec(&document).expect("json").len();
            document["padding"] = json!("x".repeat(padding.saturating_sub(base)));
            document
        };
        for kind in ["eventsRuleCreate", "eventsRuleUpdate"] {
            let at_cap = padded(limit);
            assert_eq!(serde_json::to_vec(&at_cap).expect("json").len(), limit);
            assert!(
                serde_json::from_value::<Call>(json!({ "kind": kind, "document": at_cap })).is_ok(),
                "{kind} takes a document of exactly the cap"
            );
            refused(json!({ "kind": kind, "document": padded(limit + 1) }));
            refused(json!({ "kind": kind, "document": padded(limit * 4) }));
            for (field, value) in [
                ("ruleId", json!("mail-subject")),
                ("version", json!(2)),
                ("approvalId", json!(ID)),
                ("args", json!(["--force"])),
                ("json", json!(false)),
                ("deliveryId", json!(DELIVERY)),
            ] {
                let mut given = json!({ "kind": kind, "document": RULE_DOCUMENT.clone() });
                given[field] = value;
                refused(given);
            }
        }
        for kind in [
            "eventsRuleTest",
            "eventsRuleTestRetained",
            "eventsDryrunList",
            "eventsDeliveryList",
            "eventsDeliveries2",
            "ruleShow",
            "deliveryShow",
            "dryrunShow",
        ] {
            refused(json!({ "kind": kind }));
            refused(json!({ "kind": kind, "ruleId": "mail-subject" }));
            refused(json!({ "kind": kind, "ruleId": "mail-subject", "version": 2 }));
            refused(json!({ "kind": kind, "deliveryId": DELIVERY }));
        }
    }

    /// Judge setup and AI provider keys (0.32.0, owner decision 2026-10-26): the provider list and a key's removal, each
    /// the events launcher, its words, `--json` and the pins; and Jev's or a local model server's setup, with its
    /// longer timeout. Each needs 0.32.0, and none prepares a change: the person's setup is applied by the CLI itself.
    #[test]
    fn setup_calls_build_exactly_their_words() {
        assert_eq!(
            events_line(json!({ "kind": "providerList" })),
            ["provider", "list"]
        );
        for provider in AiProvider::ALL {
            assert_eq!(
                events_line(json!({ "kind": "providerKeyRemove", "provider": provider.word() })),
                ["provider", "key", "remove", provider.word()]
            );
        }
        let setup = |value: serde_json::Value| {
            let built = call(value.clone()).words().expect("words");
            assert_eq!(built.product, Product::EventsDaemon, "{value}");
            assert_eq!(built.shape, Shape::Bare, "{value}");
            assert!(built.pins && built.quiet_updates, "{value}");
            assert_eq!(built.timeout, Duration::from_secs(60), "{value}");
            built.words
        };
        assert_eq!(
            setup(
                json!({ "kind": "judgeSetup", "judgeKind": "typesafe", "provider": "openrouter" })
            ),
            ["judge", "setup", "typesafe", "--provider", "openrouter"]
        );
        assert_eq!(
            setup(json!({ "kind": "judgeSetup", "judgeKind": "typesafe", "provider": "typesafe" })),
            ["judge", "setup", "typesafe", "--provider", "typesafe"]
        );
        assert_eq!(
            setup(
                json!({ "kind": "judgeSetup", "judgeKind": "local-endpoint", "url": "http://127.0.0.1:11434" })
            ),
            [
                "judge",
                "setup",
                "local-endpoint",
                "--url",
                "http://127.0.0.1:11434"
            ]
        );
        assert_eq!(
            setup(json!({
                "kind": "judgeSetup",
                "judgeKind": "local-endpoint",
                "url": "http://[::1]:8080",
                "model": "nimble"
            })),
            [
                "judge",
                "setup",
                "local-endpoint",
                "--url",
                "http://[::1]:8080",
                "--model",
                "nimble"
            ]
        );
        for value in [
            json!({ "kind": "providerList" }),
            json!({ "kind": "providerKeyRemove", "provider": "openrouter" }),
            json!({ "kind": "judgeSetup", "judgeKind": "typesafe", "provider": "openrouter" }),
        ] {
            assert_eq!(call(value.clone()).needs(), Some("0.32.0"), "{value}");
            assert!(!call(value.clone()).prepares_change(), "{value}");
        }
        assert_eq!(JUDGE_SETUP_VERSION, "0.32.0");
        assert!(!crate::version::at_least("0.31.0", JUDGE_SETUP_VERSION));
        assert!(crate::version::at_least(
            "0.32.0-feat-0.32-judges",
            JUDGE_SETUP_VERSION
        ));
    }

    /// No key is ever a call's: there is no `providerKeySet` call, and no setup call takes a key, a free word, Laya, a
    /// URL that is not on this machine, or a provider and a URL together.
    #[test]
    fn setup_calls_refuse_a_key_laya_a_remote_url_and_mixed_shapes() {
        for kind in ["providerKeySet", "providerKey", "providerKeyAdd"] {
            refused(json!({ "kind": kind, "provider": "openrouter" }));
            refused(json!({ "kind": kind, "provider": "openrouter", "key": "fake-key" }));
        }
        for (field, value) in [
            ("key", json!("fake-key")),
            ("apiKey", json!("fake-key")),
            ("hidden", json!("fake-key")),
            ("stdin", json!("fake-key")),
        ] {
            let mut setup =
                json!({ "kind": "judgeSetup", "judgeKind": "typesafe", "provider": "openrouter" });
            setup[field] = value.clone();
            refused(setup);
            let mut remove = json!({ "kind": "providerKeyRemove", "provider": "openrouter" });
            remove[field] = value.clone();
            refused(remove);
            let mut list = json!({ "kind": "providerList" });
            list[field] = value;
            refused(list);
        }
        for provider in [
            json!("someone-else"),
            json!("TypeSafe"),
            json!(""),
            json!(1),
            json!(["typesafe"]),
        ] {
            refused(json!({ "kind": "providerKeyRemove", "provider": provider.clone() }));
            refused(json!({ "kind": "judgeSetup", "judgeKind": "typesafe", "provider": provider }));
        }
        refused(json!({ "kind": "providerKeyRemove", "provider": null }));
        refused(json!({ "kind": "providerKeyRemove" }));
        refused(json!({ "kind": "judgeSetup", "judgeKind": "laya" }));
        refused(json!({ "kind": "judgeSetup", "judgeKind": "laya", "provider": "typesafe" }));
        for url in [
            "http://192.168.1.20:11434",
            "http://localhost:11434",
            "https://127.0.0.1:11434",
            "http://127.0.0.1",
            "http://127.0.0.1:11434/api/generate",
            "http://127.0.0.1:11434 --model x",
            "-http://127.0.0.1:11434",
        ] {
            refused(json!({ "kind": "judgeSetup", "judgeKind": "local-endpoint", "url": url }));
        }
        refused(json!({
            "kind": "judgeSetup",
            "judgeKind": "local-endpoint",
            "url": "http://127.0.0.1:11434",
            "model": "--json"
        }));
        // Shapes that deserialise, but name the wrong words for their kind, build nothing.
        for value in [
            json!({ "kind": "judgeSetup", "judgeKind": "typesafe" }),
            json!({ "kind": "judgeSetup", "judgeKind": "typesafe", "provider": "openrouter", "url": "http://127.0.0.1:11434" }),
            json!({ "kind": "judgeSetup", "judgeKind": "typesafe", "provider": "openrouter", "model": "nimble" }),
            json!({ "kind": "judgeSetup", "judgeKind": "local-endpoint" }),
            json!({ "kind": "judgeSetup", "judgeKind": "local-endpoint", "url": "http://127.0.0.1:11434", "provider": "typesafe" }),
            json!({ "kind": "judgeSetup", "judgeKind": "local-endpoint", "model": "nimble" }),
        ] {
            assert_eq!(
                call(value.clone()).words().expect_err("refused").code,
                "APP_REFUSED",
                "{value}"
            );
        }
    }

    /// The rule editor's calls (0.33.0, design 2026-10-26-rules-that-act-0330 §3.1–§3.5): each the events launcher, its
    /// words, `--json` and the pins; a document only ever on stdin, as compact JSON, and never a word of the command;
    /// each needs 0.33.0, and none prepares a change the terminal opens.
    /// Core's list of AI accounts is read from its source: a boundary keeps its own list, and this holds the two together
    /// (workspaces design WS27). Linear's key is no AI account.
    #[test]
    fn ai_accounts_cover_every_key_provider_but_linear() {
        const AI_ACCOUNTS: &str = include_str!("../../../../packages/core/src/ai-accounts.ts");
        assert!(AI_ACCOUNTS.contains("export const AI_ACCOUNTS"));
        assert!(!AI_ACCOUNTS.contains("{ id: 'linear',"));
        for provider in KeyProvider::ALL {
            if provider == KeyProvider::Linear {
                continue;
            }
            let row = format!("{{ id: '{}',", provider.word());
            assert!(AI_ACCOUNTS.contains(&row), "{row}");
        }
    }

    #[test]
    fn rule_editor_calls_build_exactly_their_words_and_hand_documents_on_stdin() {
        let line = |value: serde_json::Value| events_line(value);
        assert_eq!(
            line(json!({ "kind": "eventsTargetsList" })),
            ["targets", "list"]
        );
        for (kind, words) in [
            ("eventsTargetAdd", ["target", "add", "-"]),
            ("eventsTargetUpdate", ["target", "update", "-"]),
        ] {
            let value = json!({ "kind": kind, "document": TARGET_DOCUMENT.clone() });
            assert_eq!(line(value.clone()), words);
            let input = call(value).input().expect("a document on stdin");
            assert_eq!(
                serde_json::from_slice::<serde_json::Value>(&input).expect("json"),
                *TARGET_DOCUMENT
            );
            assert!(!input.contains(&b'\n'), "compact JSON, one line");
        }
        for (kind, words) in [
            ("eventsRuleCreate", ["rule", "create", "-"]),
            ("eventsRuleUpdate", ["rule", "update", "-"]),
        ] {
            let value = json!({ "kind": kind, "document": RULE_DOCUMENT.clone() });
            assert_eq!(line(value.clone()), words);
            let built = call(value.clone()).words().expect("words");
            // Not a word of the document is in argv.
            assert!(
                built.words.iter().all(|word| !word.contains("invoice")),
                "{value}"
            );
            let input = call(value).input().expect("a document on stdin");
            assert_eq!(
                serde_json::from_slice::<serde_json::Value>(&input).expect("json"),
                *RULE_DOCUMENT
            );
        }
        assert_eq!(
            line(json!({ "kind": "eventsRuleEnable", "ruleId": "invoices", "version": 3 })),
            ["rule", "enable", "invoices", "3"]
        );
        assert_eq!(
            line(json!({ "kind": "eventsApprovalView", "approvalId": ID, "digest": DIGEST })),
            ["approval", "view", ID, "--digest", DIGEST]
        );
        let approve =
            call(json!({ "kind": "eventsRuleApprove", "approvalId": ID, "digest": DIGEST }));
        assert_eq!(
            approve.words().expect("words").words,
            ["rule", "approve", ID, "--digest", DIGEST]
        );
        assert_eq!(
            approve.words().expect("words").timeout,
            Duration::from_secs(60)
        );
        let analyse = call(json!({ "kind": "eventsRuleAnalyse", "ruleId": "invoices" }))
            .words()
            .expect("words");
        assert_eq!(analyse.words, ["rule", "analyse", "invoices"]);
        assert_eq!(analyse.shape, Shape::Bare);
        assert!(analyse.pins && analyse.quiet_updates);
        assert_eq!(analyse.timeout, Duration::from_secs(90));
        let draft = json!({ "kind": "eventsRuleAnalyse", "ruleId": "invoices", "draft": RULE_DOCUMENT.clone() });
        assert_eq!(
            call(draft.clone()).words().expect("words").words,
            ["rule", "analyse", "invoices", "--draft", "-"]
        );
        assert!(call(draft).input().is_some());
        assert_eq!(
            call(json!({
                "kind": "eventsRuleAnalyse",
                "ruleId": "invoices",
                "draft": RULE_DOCUMENT.clone(),
                "provider": "anthropic"
            }))
            .words()
            .expect("words")
            .words,
            [
                "rule",
                "analyse",
                "invoices",
                "--draft",
                "-",
                "--provider",
                "anthropic"
            ]
        );
        // The person's own signed-in Claude or Codex, named per run as a key's provider is (owner decision 2026-11-18).
        for provider in ["claude", "codex"] {
            assert_eq!(
                call(json!({ "kind": "eventsRuleAnalyse", "ruleId": "invoices", "provider": provider }))
                    .words()
                    .expect("words")
                    .words,
                ["rule", "analyse", "invoices", "--provider", provider]
            );
        }
        assert!(
            call(json!({ "kind": "eventsRuleAnalyse", "ruleId": "invoices" }))
                .input()
                .is_none()
        );
        for integration in ["linear", "agent-sessions"] {
            assert_eq!(
                line(json!({ "kind": "integrationShow", "integration": integration })),
                ["integration", "show", integration]
            );
        }
        for home in ["default", "/example/home/.local/state/agent-relay"] {
            assert_eq!(
                line(json!({ "kind": "integrationSetAgentSessions", "relayHome": home })),
                ["integration", "set", "agent-sessions", "--relay-home", home]
            );
        }
        for provider in ["anthropic", "linear"] {
            let value = json!({ "kind": "providerKeyRemove", "provider": provider });
            assert_eq!(line(value.clone()), ["provider", "key", "remove", provider]);
            assert_eq!(call(value).needs(), Some("0.33.0"), "{provider}");
        }
        assert_eq!(
            provider_key_set(KeyProvider::Linear).words,
            ["provider", "key", "set", "linear"]
        );
        // Every editor call needs 0.33.0; none prepares a change; only the four with a document read stdin.
        let editor = [
            "eventsTargetsList",
            "eventsTargetAdd",
            "eventsTargetUpdate",
            "eventsRuleCreate",
            "eventsRuleUpdate",
            "eventsRuleEnable",
            "eventsApprovalView",
            "eventsRuleApprove",
            "eventsRuleAnalyse",
            "integrationShow",
            "integrationSetAgentSessions",
            "sessionQueueList",
            "sessionQueueDrop",
            "judgeShow",
        ];
        let mut seen = 0;
        for (sample, value) in samples() {
            let kind = value["kind"].as_str().unwrap_or("");
            // Workflows' documents (0.36.0) ride on stdin too: `workflow_documents_ride_on_stdin` names them.
            if WORKFLOW_DOCUMENT_KINDS.contains(&kind) {
                continue;
            }
            // Test cases' and a simpler version's documents (0.37.0 round 3): `bench_documents_ride_on_stdin`.
            if sample.is_bench() {
                continue;
            }
            // Moving a project names it on stdin (0.37.0): `project_uses_and_move_build_the_event_services_words`.
            if kind == "eventsProjectMove" {
                continue;
            }
            // Binding from the app hands the lane's checked name on stdin (0.37.0, B1's note):
            // `lane_bind_from_the_app_hands_the_checked_lane_name_on_stdin`.
            if kind == "laneBind" {
                continue;
            }
            // Discover people's rows and a person to keep (0.37.0): `people_match_rides_on_stdin_…` and
            // `search::tests::search_add_rides_on_stdin_…`; Discover workflows' group:
            // `workflow_discover_rides_on_stdin_…`; the hand-over's finding: `workflow_discover_writeup_rides_on_stdin_…`;
            // kept findings' find: `kept_findings_calls_build_exactly_their_words_and_wait_for_their_service`.
            if matches!(
                kind,
                "peopleMatch"
                    | "searchAdd"
                    | "workflowDiscover"
                    | "workflowDiscoverWriteup"
                    | "workflowFind"
            ) {
                continue;
            }
            if !editor.contains(&kind) {
                assert!(sample.input().is_none(), "{value} reads no stdin");
                continue;
            }
            seen += 1;
            // A target added in a workspace needs the release with workspaces (WS19).
            let expected = if value.get("tenant").is_some() {
                TENANTS_VERSION
            } else {
                RULE_EDITOR_VERSION
            };
            assert_eq!(sample.needs(), Some(expected), "{value}");
            assert!(!sample.prepares_change(), "{value}");
        }
        assert_eq!(seen, 22);
        assert_eq!(
            line(json!({ "kind": "judgeShow", "judgeId": "jev" })),
            ["judge", "show", "jev"]
        );
        assert_eq!(
            line(json!({ "kind": "judgeShow", "judgeId": "local-model", "version": 2 })),
            ["judge", "show", "local-model", "--version", "2"]
        );
        assert_eq!(
            line(json!({ "kind": "sessionQueueList" })),
            ["session-queue", "list"]
        );
        assert_eq!(
            line(json!({ "kind": "sessionQueueDrop", "deliveryId": DELIVERY })),
            ["session-queue", "drop", DELIVERY]
        );
        assert_eq!(
            line(json!({ "kind": "integrationShow", "integration": "linear", "team": "CUE" })),
            ["integration", "show", "linear", "--team", "CUE"]
        );
        assert_eq!(
            call(
                json!({ "kind": "integrationShow", "integration": "agent-sessions", "team": "CUE" })
            )
            .words()
            .expect_err("refused")
            .code,
            "APP_REFUSED"
        );
        assert_eq!(RULE_EDITOR_VERSION, "0.33.0");
        assert!(!crate::version::at_least("0.32.0", RULE_EDITOR_VERSION));
        assert!(crate::version::at_least(
            "0.33.0-feat-0.33-editors",
            RULE_EDITOR_VERSION
        ));
    }

    /// Nothing the window sends reaches the CLI but those words and a checked document: a document of another shape, a
    /// free word, a home that is a folder, a version that is not whole, an extra field — each refused before anything
    /// runs.
    #[test]
    fn rule_editor_calls_refuse_bad_documents_words_and_extra_fields() {
        for kind in ["eventsRuleCreate", "eventsRuleUpdate"] {
            for document in [
                json!(null),
                json!("{\"ruleId\":\"invoices\"}"),
                json!({ "ruleId": "invoices" }),
                json!({ "ruleId": "--json", "version": 1 }),
                json!({ "ruleId": "invoices", "version": 0 }),
            ] {
                refused(json!({ "kind": kind, "document": document }));
            }
            refused(json!({ "kind": kind }));
            refused(
                json!({ "kind": kind, "document": RULE_DOCUMENT.clone(), "ruleId": "invoices" }),
            );
        }
        for kind in ["eventsTargetAdd", "eventsTargetUpdate"] {
            refused(
                json!({ "kind": kind, "document": { "targetId": "hook", "version": 1, "kind": "webhook" } }),
            );
            refused(json!({ "kind": kind, "document": RULE_DOCUMENT.clone() }));
            refused(
                json!({ "kind": kind, "document": TARGET_DOCUMENT.clone(), "secret": "fake-secret" }),
            );
        }
        for version in [
            json!(0),
            json!(-1),
            json!(1.5),
            json!("3"),
            json!(1_000_001),
        ] {
            refused(
                json!({ "kind": "eventsRuleEnable", "ruleId": "invoices", "version": version }),
            );
        }
        refused(json!({ "kind": "eventsRuleEnable", "ruleId": "-invoices", "version": 1 }));
        for kind in ["eventsApprovalView", "eventsRuleApprove"] {
            refused(json!({ "kind": kind, "approvalId": ID }));
            refused(json!({ "kind": kind, "approvalId": ID, "digest": DIGEST.to_uppercase() }));
            refused(json!({ "kind": kind, "approvalId": ID, "digest": &DIGEST[1..] }));
            refused(json!({ "kind": kind, "approvalId": "ap_short", "digest": DIGEST }));
            refused(
                json!({ "kind": kind, "approvalId": ID, "digest": DIGEST, "challenge": "fake-challenge" }),
            );
            refused(
                json!({ "kind": kind, "approvalId": ID, "digest": DIGEST, "answer": "fake-challenge" }),
            );
        }
        refused(
            json!({ "kind": "eventsRuleAnalyse", "ruleId": "invoices", "draft": "rule invoices" }),
        );
        for provider in [
            "typesafe",
            "linear",
            "OpenRouter",
            "",
            "--json",
            "claude-cli",
            "Claude",
            "subscription-claude",
            "ollama",
        ] {
            refused(
                json!({ "kind": "eventsRuleAnalyse", "ruleId": "invoices", "provider": provider }),
            );
        }
        refused(json!({ "kind": "eventsRuleAnalyse", "ruleId": "invoices", "model": "claude" }));
        refused(json!({ "kind": "eventsRuleAnalyse" }));
        for integration in ["Linear", "github", "", "agent_sessions"] {
            refused(json!({ "kind": "integrationShow", "integration": integration }));
        }
        for home in [
            "~/.local/state/agent-relay",
            "pilot",
            "",
            "--json",
            "/example/../etc",
            "/example/home/",
        ] {
            refused(json!({ "kind": "integrationSetAgentSessions", "relayHome": home }));
        }
        for team in ["", "--json", "CUE OPS", "CUE-1"] {
            refused(json!({ "kind": "integrationShow", "integration": "linear", "team": team }));
        }
        refused(json!({ "kind": "integrationSetAgentSessions" }));
        refused(json!({ "kind": "sessionQueueList", "deliveryId": DELIVERY }));
        refused(json!({ "kind": "sessionQueueDrop" }));
        refused(json!({ "kind": "judgeShow" }));
        for judge in ["", "--json", "-jev", ".jev", "a b", "x/y", "jev\u{202e}"] {
            refused(json!({ "kind": "judgeShow", "judgeId": judge }));
        }
        refused(json!({ "kind": "judgeShow", "judgeId": "j".repeat(129) }));
        assert!(serde_json::from_value::<Call>(
            json!({ "kind": "judgeShow", "judgeId": "j".repeat(128) })
        )
        .is_ok());
        for version in [
            json!(0),
            json!(-1),
            json!(1.5),
            json!("1"),
            json!(1_000_001),
        ] {
            refused(json!({ "kind": "judgeShow", "judgeId": "jev", "version": version }));
        }
        refused(json!({ "kind": "judgeShow", "judgeId": "jev", "document": {} }));
        for delivery in ["", "--json", "a b", "x/y"] {
            refused(json!({ "kind": "sessionQueueDrop", "deliveryId": delivery }));
        }
        refused(json!({ "kind": "integrationSetAgentSessions", "home": "pilot" }));
        refused(
            json!({ "kind": "integrationSetAgentSessions", "relayHome": "default", "token": "fake-token" }),
        );
        refused(json!({ "kind": "integrationShow", "integration": "linear", "key": "fake-key" }));
        refused(json!({ "kind": "eventsTargetsList", "targetId": "x" }));
        // No call sets a key, a rule text, or answers a challenge.
        for kind in [
            "integrationSetLinear",
            "providerKeySet",
            "ruleTextParse",
            "eventsApprove",
            "eventsRuleApproveAt",
        ] {
            refused(json!({ "kind": kind }));
        }
    }

    /// Events → Service's switch (0.34.0 design B4): `enable-all` prepares switching on, `collection approve <approval>
    /// --digest <digest>` is the person's press in the app, and `disable-all` switches off at once. Each is the events
    /// service's launcher, its words, `--json` and the pins; none prepares a core change; switching on and off need the
    /// event service that has them, and preparing needs only the one with the approval view. Nothing else rides along.
    #[test]
    fn collection_switch_calls_build_exactly_their_words_and_refuse_anything_else() {
        let words = |value: serde_json::Value| call(value).words().expect("words");
        let prepare = words(json!({ "kind": "eventsEnableAll" }));
        assert_eq!(prepare.product, Product::EventsDaemon);
        assert_eq!(prepare.words, ["enable-all"]);
        assert_eq!(prepare.shape, Shape::Bare);
        assert!(prepare.pins && prepare.quiet_updates);
        assert_eq!(prepare.timeout, Duration::from_secs(30));
        let approve =
            words(json!({ "kind": "eventsCollectionApprove", "approvalId": ID, "digest": DIGEST }));
        assert_eq!(approve.product, Product::EventsDaemon);
        assert_eq!(
            approve.words,
            ["collection", "approve", ID, "--digest", DIGEST]
        );
        assert_eq!(approve.shape, Shape::Bare);
        assert_eq!(approve.timeout, Duration::from_secs(60));
        let off = words(json!({ "kind": "eventsDisableAll" }));
        assert_eq!(off.words, ["disable-all"]);
        assert_eq!(off.shape, Shape::Bare);
        assert_eq!(
            call(json!({ "kind": "eventsEnableAll" })).needs(),
            Some(RULE_EDITOR_VERSION)
        );
        for value in [
            json!({ "kind": "eventsCollectionApprove", "approvalId": ID, "digest": DIGEST }),
            json!({ "kind": "eventsDisableAll" }),
        ] {
            assert_eq!(
                call(value.clone()).needs(),
                Some(COLLECTION_SWITCH_VERSION),
                "{value}"
            );
            assert!(!call(value).prepares_change());
        }
        assert!(!call(json!({ "kind": "eventsEnableAll" })).prepares_change());
        assert_eq!(COLLECTION_SWITCH_VERSION, "0.34.0");
        assert!(!crate::version::at_least(
            "0.33.0",
            COLLECTION_SWITCH_VERSION
        ));
        assert!(crate::version::at_least(
            "0.34.0-feat-0.34-ui-events",
            COLLECTION_SWITCH_VERSION
        ));
        // The approval and its digest are checked words; no challenge, answer, rule or extra field is taken.
        refused(json!({ "kind": "eventsCollectionApprove", "approvalId": ID }));
        refused(json!({ "kind": "eventsCollectionApprove", "digest": DIGEST }));
        refused(
            json!({ "kind": "eventsCollectionApprove", "approvalId": "ap_short", "digest": DIGEST }),
        );
        refused(
            json!({ "kind": "eventsCollectionApprove", "approvalId": "--json", "digest": DIGEST }),
        );
        refused(
            json!({ "kind": "eventsCollectionApprove", "approvalId": ID, "digest": DIGEST.to_uppercase() }),
        );
        refused(
            json!({ "kind": "eventsCollectionApprove", "approvalId": ID, "digest": &DIGEST[1..] }),
        );
        refused(
            json!({ "kind": "eventsCollectionApprove", "approvalId": ID, "digest": DIGEST, "challenge": "fake-challenge" }),
        );
        refused(json!({ "kind": "eventsEnableAll", "approvalId": ID }));
        refused(json!({ "kind": "eventsEnableAll", "ruleId": "invoices" }));
        refused(json!({ "kind": "eventsDisableAll", "force": true }));
        refused(json!({ "kind": "eventsCollectionEnable" }));
    }

    /// The Messages screen's calls (0.32.0, spec §3.6): the events service's `messages list` and `message show`, and
    /// core's `activity items`, each read for the same window. Each is its launcher, its words, `--json` and the pins,
    /// and nothing else; none prepares a change, and each needs the release that ships it.
    #[test]
    fn messages_calls_build_exactly_their_words() {
        let since = SINCE_MS.to_string();
        let before = BEFORE_MS.to_string();
        assert_eq!(
            events_line(json!({ "kind": "eventsMessagesList", "since": SINCE_MS })),
            ["messages", "list", "--since", since.as_str()]
        );
        assert_eq!(
            events_line(json!({
                "kind": "eventsMessagesList",
                "since": SINCE_MS,
                "before": BEFORE_MS,
                "limit": 100
            })),
            [
                "messages",
                "list",
                "--since",
                since.as_str(),
                "--before",
                before.as_str(),
                "--limit",
                "100"
            ]
        );
        // The next page, by the cursor the last one gave: `<observedAt ms>:<eventId>`, passed on as it came.
        let cursor = format!("{BEFORE_MS}:{EVENT_ID}");
        assert_eq!(
            events_line(
                json!({ "kind": "eventsMessagesList", "since": SINCE_MS, "before": cursor })
            ),
            [
                "messages",
                "list",
                "--since",
                since.as_str(),
                "--before",
                cursor.as_str()
            ]
        );
        assert_eq!(
            serde_json::to_value(call(
                json!({ "kind": "eventsMessagesList", "since": SINCE_MS, "before": cursor })
            ))
            .expect("json"),
            json!({ "kind": "eventsMessagesList", "since": SINCE_MS, "before": cursor })
        );
        for (limit, word) in [(1u64, "1"), (100, "100"), (500, "500")] {
            assert_eq!(
                events_line(
                    json!({ "kind": "eventsMessagesList", "since": SINCE_MS, "limit": limit })
                ),
                [
                    "messages",
                    "list",
                    "--since",
                    since.as_str(),
                    "--limit",
                    word
                ]
            );
        }
        // The earliest and the latest a time may be: 2020, and the last millisecond before 2100.
        for at in [1_577_836_800_000u64, 4_102_444_799_999] {
            let word = at.to_string();
            assert_eq!(
                events_line(json!({ "kind": "eventsMessagesList", "since": at })),
                ["messages", "list", "--since", word.as_str()]
            );
        }
        assert_eq!(
            events_line(json!({ "kind": "eventsMessageShow", "eventId": EVENT_ID })),
            ["message", "show", EVENT_ID]
        );
        assert_eq!(
            whole_line(json!({ "kind": "activityItems", "since": SINCE_MS })),
            ["activity", "items", "--since", since.as_str()]
        );
        assert_eq!(
            whole_line(json!({
                "kind": "activityItems",
                "since": SINCE_MS,
                "ids": ["18c2f0a1b2c3d4e5", "C0123ABCD/1792886400.000100"]
            })),
            [
                "activity",
                "items",
                "--since",
                since.as_str(),
                "--ids",
                "18c2f0a1b2c3d4e5,C0123ABCD/1792886400.000100"
            ]
        );
        let fifty: Vec<String> = (0..50).map(|n| format!("18c2f0a1b2c3{n:04}")).collect();
        let line = whole_line(json!({ "kind": "activityItems", "since": SINCE_MS, "ids": fifty }));
        assert_eq!(line[4], "--ids");
        assert_eq!(line[5], fifty.join(","));
        // A field left out, or given as null, is no option: the words carry none.
        assert_eq!(
            events_line(
                json!({ "kind": "eventsMessagesList", "since": SINCE_MS, "before": null, "limit": null })
            ),
            ["messages", "list", "--since", since.as_str()]
        );
        assert_eq!(
            whole_line(json!({ "kind": "activityItems", "since": SINCE_MS, "ids": null })),
            ["activity", "items", "--since", since.as_str()]
        );
        for value in [
            json!({ "kind": "eventsMessagesList", "since": SINCE_MS }),
            json!({ "kind": "eventsMessageShow", "eventId": EVENT_ID }),
            json!({ "kind": "activityItems", "since": SINCE_MS }),
        ] {
            assert_eq!(call(value.clone()).needs(), Some("0.32.0"), "{value}");
            assert!(!call(value.clone()).prepares_change(), "{value}");
        }
        assert_eq!(MESSAGES_VERSION, "0.32.0");
        assert!(!crate::version::at_least("0.31.0", MESSAGES_VERSION));
        assert!(!crate::version::at_least("0.31.9", MESSAGES_VERSION));
        assert!(crate::version::at_least("0.32.0", MESSAGES_VERSION));
        assert!(crate::version::at_least(
            "0.32.0-feat-0.32",
            MESSAGES_VERSION
        ));
    }

    /// Slack's `people --ids` (0.37.0, owner feedback 2026-11-06): the Slack CLI's launcher, its words, `--json` and the
    /// four pins, exactly; a read that prepares nothing, needs the Slack CLI of 0.37.0 and reads nothing on stdin.
    #[test]
    fn slack_people_builds_exactly_the_launcher_words_json_and_pins() {
        let folders = crate::paths::Folders {
            config_dir: "/home/example/.config/agent-communications".into(),
            state_dir: "/home/example/.config/agent-communications/state".into(),
            data_dir: "/home/example/.local/share/agent-communications".into(),
            secrets_dir: "/home/example/.config/agent-communications/secrets".into(),
        };
        let launcher = "/home/example/.local/share/agent-communications/launch/slack";
        let program = crate::launchers::Program {
            program: launcher.into(),
            leading: vec![],
        };
        let value = json!({
            "kind": "slackPeople",
            "workspace": "acme/slack",
            "ids": ["U0EXAMPLE1", "W0EXAMPLE2", "U0EXAMPLE3"]
        });
        let people = call(value.clone());
        let built = people.cli_words().expect("a plain cli call");
        assert_eq!(built.product, Product::Slack);
        assert_eq!(built.shape, Shape::Envelope);
        assert!(built.pins);
        assert!(built.quiet_updates);
        assert_eq!(built.timeout, Duration::from_secs(30));
        let mut expected: Vec<String> = [
            launcher,
            "people",
            "--workspace",
            "acme/slack",
            "--ids",
            "U0EXAMPLE1,W0EXAMPLE2,U0EXAMPLE3",
            "--json",
        ]
        .iter()
        .map(|word| word.to_string())
        .collect();
        expected.extend(folders.pins());
        assert_eq!(
            crate::runner::argv(&built, &program, &folders, true),
            expected
        );
        assert!(people.input().is_none(), "nothing on stdin");
        assert!(!people.prepares_change());
        assert_eq!(people.needs(), Some(SLACK_PEOPLE_VERSION));
        assert_eq!(SLACK_PEOPLE_VERSION, "0.37.0");
        assert!(people.stream_words().is_err(), "it does not stream");
        // The UI's JSON and Rust's are one shape.
        assert_eq!(serde_json::to_value(&people).expect("json"), value);
        // Fifty is the most: one comma word.
        let fifty: Vec<String> = (0..50).map(|n| format!("U0EXAMPLE{n:02}")).collect();
        let built = call(json!({ "kind": "slackPeople", "workspace": "acme/slack", "ids": fifty }))
            .words()
            .expect("words");
        assert_eq!(built.words[4], fifty.join(","));
        assert_eq!(built.words.len(), 5);
    }

    /// Nothing the window sends reaches `people --ids` unchecked: the workspace is an account name as every Slack call's
    /// is, each id a Slack user's, 1 to 50 of them and none twice; and the call takes no field it does not name.
    #[test]
    fn slack_people_refuses_a_bad_workspace_a_bad_id_and_too_few_or_many_ids() {
        let id = json!(["U0EXAMPLE1"]);
        for workspace in [
            json!(""),
            json!("-w"),
            json!("--json"),
            json!("Acme/slack"),
            json!("acme/slack/x"),
            json!("con/slack"),
            json!("../slack"),
            json!("acme/slack\u{0007}"),
            json!("acme/\u{202e}slack"),
            json!("acme slack"),
            json!(7),
            json!(null),
        ] {
            refused(json!({ "kind": "slackPeople", "workspace": workspace, "ids": id }));
        }
        for bad in [
            "",
            "U",
            "U0",
            "u0example1",
            "C0EXAMPLE1",
            "D0EXAMPLE1",
            "X0EXAMPLE1",
            "U0EXAMPLE1,U0EXAMPLE2",
            "U0EXAMPLE1 ",
            " U0EXAMPLE1",
            "-U0EXAMPLE1",
            "--json",
            "U0ex4mple1",
            "U0EXAMPLE1\n",
            "U0EXAMPLE1\u{200b}",
            "U1> <!subteam^S0123",
            "U000000000000000000000",
        ] {
            refused(
                json!({ "kind": "slackPeople", "workspace": "acme/slack", "ids": ["U0EXAMPLE1", bad] }),
            );
        }
        // The longest an id may be: U or W and 20 more.
        call(
            json!({ "kind": "slackPeople", "workspace": "acme/slack", "ids": ["W00000000000000000000"] }),
        );
        // Zero ids, fifty-one, and one given twice.
        refused(json!({ "kind": "slackPeople", "workspace": "acme/slack", "ids": [] }));
        let fifty_one: Vec<String> = (0..51).map(|n| format!("U0EXAMPLE{n:02}")).collect();
        refused(json!({ "kind": "slackPeople", "workspace": "acme/slack", "ids": fifty_one }));
        refused(
            json!({ "kind": "slackPeople", "workspace": "acme/slack", "ids": ["U0EXAMPLE1", "U0EXAMPLE1"] }),
        );
        // Ids are a list, never one comma word or a number; both fields are needed; nothing else is taken.
        refused(
            json!({ "kind": "slackPeople", "workspace": "acme/slack", "ids": "U0EXAMPLE1,U0EXAMPLE2" }),
        );
        refused(json!({ "kind": "slackPeople", "workspace": "acme/slack", "ids": [7] }));
        refused(json!({ "kind": "slackPeople", "workspace": "acme/slack" }));
        refused(json!({ "kind": "slackPeople", "ids": id }));
        for (field, extra) in [
            ("limit", json!(200)),
            ("cursor", json!("dXNlcjpVMEc5V0ZYTlo=")),
            ("args", json!(["--force"])),
            ("json", json!(false)),
        ] {
            let mut given = json!({ "kind": "slackPeople", "workspace": "acme/slack", "ids": id });
            given[field] = extra;
            refused(given);
        }
    }

    /// The whole line one of Discover people's calls runs from `launcher`: the launcher, the call's words, `--json`,
    /// then the four pins, and nothing else. The plain `cli` call's words, back.
    fn people_line(value: &serde_json::Value, launcher: &str) -> Words {
        let folders = crate::paths::Folders {
            config_dir: "/home/example/.config/agent-communications".into(),
            state_dir: "/home/example/.config/agent-communications/state".into(),
            data_dir: "/home/example/.local/share/agent-communications".into(),
            secrets_dir: "/home/example/.config/agent-communications/secrets".into(),
        };
        let program = crate::launchers::Program {
            program: format!("/home/example/.local/share/agent-communications/launch/{launcher}"),
            leading: vec![],
        };
        let built = call(value.clone())
            .cli_words()
            .unwrap_or_else(|error| panic!("{value}: {error}"));
        let mut expected = vec![program.program.clone()];
        expected.extend(built.words.iter().cloned());
        expected.push("--json".into());
        expected.extend(folders.pins());
        assert_eq!(
            crate::runner::argv(&built, &program, &folders, true),
            expected,
            "{value}"
        );
        built
    }

    /// Discover people's reads and Slack's manifest (0.37.0, discover people design 2026-11-20 §3, §4): each its
    /// launcher, its words exactly, `--json` and the pins; a read that prepares nothing, takes no approval, reads nothing
    /// on stdin, does not stream, and needs the release that has it. A batch's read is given two minutes, past the 90
    /// seconds the event service waits on Linear.
    #[test]
    fn discover_people_reads_build_exactly_their_words_and_wait_for_their_service() {
        use Product::*;
        let two_minutes = Duration::from_secs(120);
        /// A call, its launcher, its product, its shape, its words and the time it is given.
        type Row<'a> = (
            serde_json::Value,
            &'a str,
            Product,
            Shape,
            Vec<&'a str>,
            Duration,
        );
        let rows: Vec<Row> = vec![
            (
                json!({ "kind": "mailPeople", "inbox": "acme/gmail", "since": "30d" }),
                "gmail",
                Gmail,
                Shape::Envelope,
                vec!["people", "--inbox", "acme/gmail", "--since", "30d"],
                two_minutes,
            ),
            (
                json!({ "kind": "mailPeople", "inbox": "acme/gmail-work", "since": "90d", "cursor": PEOPLE_CURSOR, "limit": 1 }),
                "gmail",
                Gmail,
                Shape::Envelope,
                vec![
                    "people",
                    "--inbox",
                    "acme/gmail-work",
                    "--since",
                    "90d",
                    "--cursor",
                    PEOPLE_CURSOR,
                    "--limit",
                    "1",
                ],
                two_minutes,
            ),
            (
                json!({ "kind": "mailPeople", "inbox": "acme/gmail", "since": "7d", "limit": 50 }),
                "gmail",
                Gmail,
                Shape::Envelope,
                vec![
                    "people",
                    "--inbox",
                    "acme/gmail",
                    "--since",
                    "7d",
                    "--limit",
                    "50",
                ],
                two_minutes,
            ),
            (
                json!({ "kind": "slackConversationPeople", "workspace": "acme/slack", "since": "30d" }),
                "slack",
                Slack,
                Shape::Envelope,
                vec![
                    "conversation-people",
                    "--workspace",
                    "acme/slack",
                    "--since",
                    "30d",
                ],
                two_minutes,
            ),
            (
                json!({ "kind": "slackConversationPeople", "workspace": "acme/slack", "since": "7d", "cursor": PEOPLE_CURSOR, "limit": 20 }),
                "slack",
                Slack,
                Shape::Envelope,
                vec![
                    "conversation-people",
                    "--workspace",
                    "acme/slack",
                    "--since",
                    "7d",
                    "--cursor",
                    PEOPLE_CURSOR,
                    "--limit",
                    "20",
                ],
                two_minutes,
            ),
            (
                json!({ "kind": "linearPeople", "connection": "lnc_AAAAAAAAAAAAAAAA", "since": "30d" }),
                "events-daemon",
                EventsDaemon,
                Shape::Bare,
                vec!["linear", "people", "lnc_AAAAAAAAAAAAAAAA", "--since", "30d"],
                two_minutes,
            ),
            (
                json!({ "kind": "linearPeople", "connection": "lnc_a-B_c0d1E2f3G4h5", "since": "90d", "cursor": PEOPLE_CURSOR }),
                "events-daemon",
                EventsDaemon,
                Shape::Bare,
                vec![
                    "linear",
                    "people",
                    "lnc_a-B_c0d1E2f3G4h5",
                    "--since",
                    "90d",
                    "--cursor",
                    PEOPLE_CURSOR,
                ],
                two_minutes,
            ),
            (
                json!({ "kind": "activityPeople", "workspace": "acme", "since": "7d" }),
                "core",
                Core,
                Shape::Envelope,
                vec!["activity", "people", "--workspace", "acme", "--since", "7d"],
                Duration::from_secs(60),
            ),
            (
                json!({ "kind": "slackManifest", "workspace": "acme/slack", "mode": "read" }),
                "slack",
                Slack,
                Shape::Envelope,
                vec!["manifest", "--workspace", "acme/slack", "--mode", "read"],
                Duration::from_secs(30),
            ),
            (
                json!({ "kind": "slackManifest", "workspace": "acme/slack-ops", "mode": "send" }),
                "slack",
                Slack,
                Shape::Envelope,
                vec![
                    "manifest",
                    "--workspace",
                    "acme/slack-ops",
                    "--mode",
                    "send",
                ],
                Duration::from_secs(30),
            ),
        ];
        for (value, launcher, product, shape, expected, timeout) in rows {
            let read = call(value.clone());
            let built = people_line(&value, launcher);
            assert_eq!(built.words, expected, "{value}");
            assert_eq!(built.product, product, "{value}");
            assert_eq!(built.shape, shape, "{value}");
            assert!(built.pins, "{value}");
            assert!(built.quiet_updates, "{value}");
            assert_eq!(built.timeout, timeout, "{value}");
            assert_eq!(read.words().expect("words"), built, "{value}");
            assert!(read.input().is_none(), "{value}: nothing on stdin");
            assert!(!read.prepares_change(), "{value}");
            assert!(read.answers_app_approval().is_none(), "{value}");
            assert!(read.stream_words().is_err(), "{value}: it does not stream");
            assert!(!read.is_search() && !read.is_tenant(), "{value}");
            assert_eq!(read.needs(), Some(DISCOVER_PEOPLE_VERSION), "{value}");
            // The window's JSON and Rust's are one shape.
            assert_eq!(serde_json::to_value(&read).expect("json"), value);
        }
        // Each span is its own word, the same for every read.
        for span in PeopleSpan::ALL {
            for (value, at) in [
                (
                    json!({ "kind": "mailPeople", "inbox": "acme/gmail", "since": span.word() }),
                    4,
                ),
                (
                    json!({ "kind": "slackConversationPeople", "workspace": "acme/slack", "since": span.word() }),
                    4,
                ),
                (
                    json!({ "kind": "linearPeople", "connection": "lnc_AAAAAAAAAAAAAAAA", "since": span.word() }),
                    4,
                ),
                (
                    json!({ "kind": "activityPeople", "workspace": "acme", "since": span.word() }),
                    5,
                ),
            ] {
                let words = call(value.clone()).words().expect("words").words;
                assert_eq!(words[at - 1], "--since", "{value}");
                assert_eq!(words[at], span.word(), "{value}");
            }
        }
        assert_eq!(PeopleSpan::ALL.map(PeopleSpan::word), ["7d", "30d", "90d"]);
        // A batch waits past the event service's 90 seconds on Linear.
        assert!(PEOPLE_READ_TIMEOUT > Duration::from_secs(90));
        assert_eq!(DISCOVER_PEOPLE_VERSION, "0.37.0");
        assert!(!crate::version::at_least("0.36.9", DISCOVER_PEOPLE_VERSION));
        assert!(crate::version::at_least("0.37.0", DISCOVER_PEOPLE_VERSION));
        assert!(crate::version::at_least(
            "0.37.0-feat-0.37-dp-e",
            DISCOVER_PEOPLE_VERSION
        ));
    }

    /// Nothing the window sends reaches Discover people's reads unchecked: a span of 7, 30 or 90 days and no other; a
    /// cursor of base64url that never starts with `-`; 1 to 50 a batch; a Linear connection's id, a workspace's word or
    /// an account's name; Slack's manifest for reading or sending, never `agent`; and no field a call does not name.
    #[test]
    fn discover_people_reads_refuse_what_their_clis_would_not_take() {
        let reads = [
            json!({ "kind": "mailPeople", "inbox": "acme/gmail", "since": "30d" }),
            json!({ "kind": "slackConversationPeople", "workspace": "acme/slack", "since": "30d" }),
            json!({ "kind": "linearPeople", "connection": "lnc_AAAAAAAAAAAAAAAA", "since": "30d" }),
            json!({ "kind": "activityPeople", "workspace": "acme", "since": "30d" }),
        ];
        let with = |value: &serde_json::Value, field: &str, given: serde_json::Value| {
            let mut value = value.clone();
            value[field] = given;
            value
        };
        for read in &reads {
            call(read.clone());
            for since in [
                json!("14d"),
                json!("1d"),
                json!("24h"),
                json!("30"),
                json!("30D"),
                json!(" 30d"),
                json!("30d "),
                json!("today"),
                json!("2026-10-20T00:00:00.000Z"),
                json!("--since"),
                json!(""),
                json!(30),
                json!(null),
            ] {
                refused(with(read, "since", since));
            }
            let mut without = read.clone();
            without.as_object_mut().expect("an object").remove("since");
            refused(without);
            // Exactly its fields: anything beside them is refused, whatever it is.
            for (field, extra) in [
                ("args", json!(["--all"])),
                ("json", json!(false)),
                ("approval", json!(ID)),
                ("appApproval", json!(ID)),
                ("until", json!(FOLDERS_UNTIL)),
                ("words", json!(["--since", "365d"])),
                ("Since", json!("30d")),
            ] {
                refused(with(read, field, extra));
            }
        }
        // A cursor, for the three reads that take one: base64url, 1 to 4096 characters, never starting with `-`.
        for read in &reads[..3] {
            for good in [
                PEOPLE_CURSOR.to_string(),
                "x".to_string(),
                "_x-".to_string(),
                "A".repeat(4096),
            ] {
                call(with(read, "cursor", json!(good)));
            }
            for bad in [
                json!(""),
                json!("-eyJ2IjoxfQ"),
                json!("--json"),
                json!("eyJ2IjoxfQ=="),
                json!("eyJ2+IjoxfQ"),
                json!("eyJ2/IjoxfQ"),
                json!("eyJ2 IjoxfQ"),
                json!("eyJ2IjoxfQ\n"),
                json!("eyJ2Ijox\u{202e}fQ"),
                json!("é"),
                json!("A".repeat(4097)),
                json!(7),
            ] {
                refused(with(read, "cursor", bad));
            }
        }
        // A batch's size, for Gmail's and Slack's: 1 to 50.
        for read in &reads[..2] {
            for good in [1, 20, 50] {
                call(with(read, "limit", json!(good)));
            }
            for bad in [json!(0), json!(51), json!(-1), json!(1.5), json!("20")] {
                refused(with(read, "limit", bad));
            }
        }
        // Linear's read takes no batch size, and the activity record's neither a cursor nor a size.
        refused(with(&reads[2], "limit", json!(20)));
        refused(with(&reads[3], "limit", json!(20)));
        refused(with(&reads[3], "cursor", json!(PEOPLE_CURSOR)));
        // Accounts by name, a Linear connection by its id, a workspace by its word.
        for bad in [
            "",
            "-x",
            "--json",
            "Acme/gmail",
            "acme/gmail/x",
            "con/gmail",
            "acme gmail",
        ] {
            refused(with(&reads[0], "inbox", json!(bad)));
            refused(with(&reads[1], "workspace", json!(bad)));
        }
        for bad in [
            "",
            "lnc_",
            "lnc_AAAAAAAAAAAAAAA",
            "lnc_AAAAAAAAAAAAAAAAA",
            "LNC_AAAAAAAAAAAAAAAA",
            "lnc_AAAAAAAAAAAAAAA!",
            "lnc_AAAAAAAAAAAAAAA ",
            "-lnc_AAAAAAAAAAAAAAA",
            "acme",
            "linear:0f8fad5b-d9cb-469f-a165-70867728950e/1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed",
        ] {
            refused(with(&reads[2], "connection", json!(bad)));
        }
        let too_long = "a".repeat(33);
        for bad in [
            "",
            "Acme",
            "-acme",
            "--json",
            "acme-",
            "acme/gmail",
            "acme ",
            "con",
            "lpt1",
            too_long.as_str(),
        ] {
            refused(with(&reads[3], "workspace", json!(bad)));
        }
        // Slack's manifest: a connected workspace, for reading or sending. Never `agent`, never a port from the window.
        let manifest =
            json!({ "kind": "slackManifest", "workspace": "acme/slack", "mode": "read" });
        for bad in [
            json!("agent"),
            json!("Read"),
            json!("both"),
            json!(""),
            json!(null),
        ] {
            refused(with(&manifest, "mode", bad));
        }
        refused(json!({ "kind": "slackManifest", "workspace": "acme/slack" }));
        refused(json!({ "kind": "slackManifest", "mode": "read" }));
        refused(with(&manifest, "workspace", json!("Acme/slack")));
        refused(with(&manifest, "port", json!(53682)));
        refused(with(&manifest, "args", json!(["--port", "80"])));
    }

    /// The request to `people match` as the window sends it, changed by `change`.
    fn people_match(change: impl FnOnce(&mut serde_json::Value)) -> serde_json::Value {
        let mut request = PEOPLE_MATCH_REQUEST.clone();
        change(&mut request);
        json!({ "kind": "peopleMatch", "request": request })
    }

    /// `count` made-up rows, `r0` up, each with one name and one handle.
    fn match_rows(count: usize) -> Vec<serde_json::Value> {
        (0..count)
            .map(|index| {
                json!({
                    "id": format!("r{index}"),
                    "names": [format!("Dana Reyes {index}")],
                    "handles": [{ "kind": "mail", "words": format!("dana{index}@acme.example") }],
                    "seen": { "mail": 1, "slack": 0, "linear": 0, "sessions": 0 }
                })
            })
            .collect()
    }

    /// The merge agent (0.37.0, discover people design §6): the events launcher's `people match -`, the rows on stdin as
    /// compact JSON and never in argv, read-only, given 150 seconds — past the 90 a signed-in Claude or Codex is given —
    /// and needing the release that has it.
    #[test]
    fn people_match_rides_on_stdin_and_waits_past_the_subscription_s_90_seconds() {
        let value = people_match(|_| {});
        let matching = call(value.clone());
        let built = people_line(&value, "events-daemon");
        assert_eq!(built.words, ["people", "match", "-"]);
        assert_eq!(built.product, Product::EventsDaemon);
        assert_eq!(built.shape, Shape::Bare);
        assert!(built.pins);
        assert!(built.quiet_updates);
        assert_eq!(built.timeout, Duration::from_secs(150));
        assert!(built.timeout > Duration::from_secs(90));
        assert_eq!(PEOPLE_MATCH_TIMEOUT, built.timeout);
        let input = matching.input().expect("the rows on stdin");
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&input).expect("json"),
            *PEOPLE_MATCH_REQUEST
        );
        assert!(!input.contains(&b'\n'), "compact JSON, one line");
        for word in &built.words {
            for marker in ["Dana", "Mira", "acme", "r1", "claude"] {
                assert!(!word.contains(marker), "{word} names {marker}");
            }
        }
        assert!(!matching.prepares_change());
        assert!(matching.answers_app_approval().is_none());
        assert!(matching.stream_words().is_err(), "it does not stream");
        assert_eq!(matching.needs(), Some(DISCOVER_PEOPLE_VERSION));
        assert_eq!(serde_json::to_value(&matching).expect("json"), value);
        // Run on: none, so the workspace's Analyse account, or any of Analyse's four.
        let workspace_s = call(people_match(|request| {
            request
                .as_object_mut()
                .expect("an object")
                .remove("provider");
        }));
        let sent: serde_json::Value =
            serde_json::from_slice(&workspace_s.input().expect("stdin")).expect("json");
        assert!(sent.get("provider").is_none(), "{sent}");
        for provider in crate::rule_editor::AnalyseProvider::ALL {
            call(people_match(|request| {
                request["provider"] = json!(provider.word());
            }));
        }
        // The fewest rows, and the most rows, names, handles, counts and pairs, are taken.
        call(people_match(|request| {
            request["rows"] = json!(match_rows(2));
            request["apart"] = json!([["r0", "r1"]]);
        }));
        call(people_match(|request| {
            request["rows"] = json!(match_rows(200));
            request["apart"] = json!(vec![json!(["r0", "r199"]); 1_000]);
        }));
        call(people_match(|request| {
            request["rows"][0]["names"] = json!(vec![format!("  {}  ", "é".repeat(120)); 8]);
            request["rows"][0]["handles"] = json!(vec![
                json!({ "kind": "linear", "words": "d".repeat(254) });
                10
            ]);
            request["rows"][0]["seen"] =
                json!({ "mail": 1_000_000, "slack": 0, "linear": 0, "sessions": 1_000_000 });
            request["apart"] = json!([]);
        }));
    }

    /// Nothing reaches `people match` that the event service's `parsePeopleMatchRequest` would refuse: every object
    /// closed, 2 to 200 rows each named once, each row's names, handles and counts in their bounds, the workspace a word,
    /// Run on one of Analyse's, each pair kept apart two different rows of the request, and the whole at most 256 KiB.
    #[test]
    fn people_match_refuses_what_the_event_service_would_not_read() {
        type Change = Box<dyn FnOnce(&mut serde_json::Value)>;
        fn change(each: impl FnOnce(&mut serde_json::Value) + 'static) -> Change {
            Box::new(each)
        }
        let refusals: Vec<(&str, Change)> = vec![
            // Each with pairs that name only its own rows, so the rule under test is the one that refuses it.
            (
                "one row",
                change(|r| {
                    r["rows"] = json!(match_rows(1));
                    r["apart"] = json!([]);
                }),
            ),
            (
                "no rows",
                change(|r| {
                    r["rows"] = json!([]);
                    r["apart"] = json!([]);
                }),
            ),
            (
                "201 rows",
                change(|r| {
                    r["rows"] = json!(match_rows(201));
                    r["apart"] = json!([["r0", "r200"]]);
                }),
            ),
            (
                "a duplicate id",
                change(|r| {
                    r["rows"][1]["id"] = json!("r1");
                    r["apart"] = json!([["r1", "k1"]]);
                }),
            ),
            (
                "a pair naming an unknown row",
                change(|r| r["apart"] = json!([["r1", "r9"]])),
            ),
            (
                "a pair of one row twice",
                change(|r| r["apart"] = json!([["r1", "r1"]])),
            ),
            (
                "a pair of three",
                change(|r| r["apart"] = json!([["r1", "r2", "k1"]])),
            ),
            ("a pair of one", change(|r| r["apart"] = json!([["r1"]]))),
            (
                "a pair as an object",
                change(|r| r["apart"] = json!([{ "a": "r1", "b": "r2" }])),
            ),
            (
                "1,001 pairs",
                change(|r| r["apart"] = json!(vec![json!(["r1", "r2"]); 1_001])),
            ),
            (
                "no apart",
                change(|r| {
                    r.as_object_mut().expect("an object").remove("apart");
                }),
            ),
            (
                "no workspace",
                change(|r| {
                    r.as_object_mut().expect("an object").remove("workspace");
                }),
            ),
            ("an unknown field", change(|r| r["model"] = json!("opus"))),
            (
                "a row's unknown field",
                change(|r| r["rows"][0]["email"] = json!("dana@acme.example")),
            ),
            (
                "a handle's unknown field",
                change(|r| r["rows"][0]["handles"][0]["id"] = json!("U0DANA")),
            ),
            (
                "a count's unknown field",
                change(|r| r["rows"][0]["seen"]["whatsapp"] = json!(1)),
            ),
            (
                "a missing count",
                change(|r| {
                    r["rows"][0]["seen"]
                        .as_object_mut()
                        .expect("an object")
                        .remove("sessions");
                }),
            ),
            ("no names", change(|r| r["rows"][0]["names"] = json!([]))),
            (
                "nine names",
                change(|r| r["rows"][0]["names"] = json!(vec!["Dana"; 9])),
            ),
            (
                "a name with a line break",
                change(|r| r["rows"][0]["names"] = json!(["Dana\nReyes"])),
            ),
            (
                "a name with a control",
                change(|r| r["rows"][0]["names"] = json!(["Dana\u{1b}[31m"])),
            ),
            (
                "a name with a bidi override",
                change(|r| r["rows"][0]["names"] = json!(["Da\u{202e}na"])),
            ),
            (
                "an empty name",
                change(|r| r["rows"][0]["names"] = json!([""])),
            ),
            (
                "a name of spaces",
                change(|r| r["rows"][0]["names"] = json!(["   "])),
            ),
            (
                "a name of 121",
                change(|r| r["rows"][0]["names"] = json!(["d".repeat(121)])),
            ),
            (
                "a name as a number",
                change(|r| r["rows"][0]["names"] = json!([7])),
            ),
            (
                "eleven handles",
                change(|r| {
                    r["rows"][0]["handles"] = json!(vec![
                        json!({ "kind": "mail", "words": "dana@acme.example" });
                        11
                    ])
                }),
            ),
            (
                "a handle's kind",
                change(|r| r["rows"][0]["handles"][0]["kind"] = json!("id")),
            ),
            (
                "a handle's words of 255",
                change(|r| r["rows"][0]["handles"][0]["words"] = json!("d".repeat(255))),
            ),
            (
                "a handle's words with a tab",
                change(|r| r["rows"][0]["handles"][0]["words"] = json!("dana\t@acme.example")),
            ),
            (
                "a count over a million",
                change(|r| r["rows"][0]["seen"]["mail"] = json!(1_000_001)),
            ),
            (
                "a count below zero",
                change(|r| r["rows"][0]["seen"]["slack"] = json!(-1)),
            ),
            (
                "a count with a fraction",
                change(|r| r["rows"][0]["seen"]["linear"] = json!(1.5)),
            ),
            (
                "a count as text",
                change(|r| r["rows"][0]["seen"]["sessions"] = json!("3")),
            ),
            ("an id of x", change(|r| r["rows"][0]["id"] = json!("x1"))),
            (
                "an id of r alone",
                change(|r| r["rows"][0]["id"] = json!("r")),
            ),
            (
                "an id of five digits",
                change(|r| r["rows"][0]["id"] = json!("r12345")),
            ),
            (
                "an id in capitals",
                change(|r| r["rows"][0]["id"] = json!("R1")),
            ),
            (
                "an id as a number",
                change(|r| r["rows"][0]["id"] = json!(1)),
            ),
            ("Run on openai", change(|r| r["provider"] = json!("openai"))),
            ("Run on Claude", change(|r| r["provider"] = json!("Claude"))),
            (
                "a workspace in capitals",
                change(|r| r["workspace"] = json!("Acme")),
            ),
            (
                "an account for a workspace",
                change(|r| r["workspace"] = json!("acme/gmail")),
            ),
            ("a reserved word", change(|r| r["workspace"] = json!("con"))),
            (
                "more than 256 KiB",
                change(|r| {
                    let mut rows = match_rows(200);
                    for row in &mut rows {
                        row["handles"] = json!(vec![
                            json!({ "kind": "mail", "words": "d".repeat(254) });
                            10
                        ]);
                    }
                    r["rows"] = json!(rows);
                    r["apart"] = json!([]);
                }),
            ),
        ];
        for (what, change) in refusals {
            let value = people_match(change);
            assert!(
                serde_json::from_value::<Call>(value).is_err(),
                "{what} was accepted"
            );
        }
        // The request is the call's one field: nothing rides beside it, and it is an object.
        refused(json!({ "kind": "peopleMatch" }));
        refused(json!({ "kind": "peopleMatch", "request": "{}" }));
        refused(
            json!({ "kind": "peopleMatch", "request": PEOPLE_MATCH_REQUEST.clone(), "args": ["--all"] }),
        );
        refused(
            json!({ "kind": "peopleMatch", "request": PEOPLE_MATCH_REQUEST.clone(), "workspace": "acme" }),
        );
        assert_eq!(PEOPLE_MATCH_MAX_BYTES, 256 * 1024);
    }

    /// Discover workflows' reads (0.37.0, discover workflows design 2026-11-22 §4): each its launcher, its words exactly,
    /// `--json` and the pins; none prepares anything or takes an approval, none reads stdin, none streams, and each needs
    /// the release that has it. A batch of `your-threads` is given five minutes:
    /// Slack's read waits out its tiers' pacing and a 429's `Retry-After`.
    #[test]
    fn discover_workflows_calls_build_exactly_their_words_and_wait_for_their_service() {
        use Product::*;
        let five_minutes = Duration::from_secs(300);
        type Row<'a> = (
            serde_json::Value,
            &'a str,
            Product,
            Shape,
            Vec<&'a str>,
            Duration,
        );
        let rows: Vec<Row> = vec![
            (
                json!({ "kind": "slackYourThreads", "workspace": "acme/slack", "since": "30d" }),
                "slack",
                Slack,
                Shape::Envelope,
                vec![
                    "your-threads",
                    "--workspace",
                    "acme/slack",
                    "--since",
                    "30d",
                ],
                five_minutes,
            ),
            (
                json!({ "kind": "slackYourThreads", "workspace": "acme/slack-ops", "since": "90d", "cursor": PEOPLE_CURSOR, "limit": 100 }),
                "slack",
                Slack,
                Shape::Envelope,
                vec![
                    "your-threads",
                    "--workspace",
                    "acme/slack-ops",
                    "--since",
                    "90d",
                    "--cursor",
                    PEOPLE_CURSOR,
                    "--limit",
                    "100",
                ],
                five_minutes,
            ),
            (
                json!({ "kind": "mailYourThreads", "inbox": "acme/gmail", "since": "7d" }),
                "gmail",
                Gmail,
                Shape::Envelope,
                vec!["your-threads", "--inbox", "acme/gmail", "--since", "7d"],
                five_minutes,
            ),
            (
                json!({ "kind": "mailYourThreads", "inbox": "acme/gmail-work", "since": "30d", "cursor": PEOPLE_CURSOR, "limit": 25 }),
                "gmail",
                Gmail,
                Shape::Envelope,
                vec![
                    "your-threads",
                    "--inbox",
                    "acme/gmail-work",
                    "--since",
                    "30d",
                    "--cursor",
                    PEOPLE_CURSOR,
                    "--limit",
                    "25",
                ],
                five_minutes,
            ),
            (
                json!({ "kind": "activityWrites", "workspace": "acme", "since": "90d" }),
                "core",
                Core,
                Shape::Envelope,
                vec![
                    "activity",
                    "writes",
                    "--workspace",
                    "acme",
                    "--since",
                    "90d",
                ],
                Duration::from_secs(60),
            ),
        ];
        for (value, launcher, product, shape, expected, timeout) in rows {
            let read = call(value.clone());
            let built = people_line(&value, launcher);
            assert_eq!(built.words, expected, "{value}");
            assert_eq!(built.product, product, "{value}");
            assert_eq!(built.shape, shape, "{value}");
            assert!(built.pins, "{value}");
            assert!(built.quiet_updates, "{value}");
            assert_eq!(built.timeout, timeout, "{value}");
            assert_eq!(read.words().expect("words"), built, "{value}");
            assert!(read.input().is_none(), "{value}: nothing on stdin");
            assert!(!read.prepares_change(), "{value}");
            assert!(read.answers_app_approval().is_none(), "{value}");
            assert!(read.stream_words().is_err(), "{value}: it does not stream");
            assert!(!read.is_search() && !read.is_tenant(), "{value}");
            assert_eq!(read.needs(), Some(DISCOVER_WORKFLOWS_VERSION), "{value}");
            assert_eq!(serde_json::to_value(&read).expect("json"), value);
        }
        // Each span is its own word, the same for every read.
        for span in PeopleSpan::ALL {
            for value in [
                json!({ "kind": "slackYourThreads", "workspace": "acme/slack", "since": span.word() }),
                json!({ "kind": "mailYourThreads", "inbox": "acme/gmail", "since": span.word() }),
                json!({ "kind": "activityWrites", "workspace": "acme", "since": span.word() }),
            ] {
                let words = call(value.clone()).words().expect("words").words;
                let at = words
                    .iter()
                    .position(|word| word == "--since")
                    .expect("--since");
                assert_eq!(words[at + 1], span.word(), "{value}");
            }
        }
        assert_eq!(DISCOVER_WORKFLOWS_VERSION, "0.37.0");
        assert!(!crate::version::at_least(
            "0.36.9",
            DISCOVER_WORKFLOWS_VERSION
        ));
        assert!(crate::version::at_least(
            "0.37.0-feat-0.37-dw-app",
            DISCOVER_WORKFLOWS_VERSION
        ));
    }

    /// Nothing the window sends reaches Discover workflows' reads unchecked: a span of 7, 30 or 90 days and no other; a
    /// cursor of base64url that never starts with `-`; Slack's batch 1 to 100 and Gmail's 1 to 50; an account's name or a
    /// workspace's word; and no field a call does not name. Not useful's two fingerprint calls are gone.
    #[test]
    fn discover_workflows_reads_refuse_what_their_clis_would_not_take() {
        let reads = [
            json!({ "kind": "slackYourThreads", "workspace": "acme/slack", "since": "30d" }),
            json!({ "kind": "mailYourThreads", "inbox": "acme/gmail", "since": "30d" }),
            json!({ "kind": "activityWrites", "workspace": "acme", "since": "30d" }),
        ];
        let with = |value: &serde_json::Value, field: &str, given: serde_json::Value| {
            let mut value = value.clone();
            value[field] = given;
            value
        };
        for read in &reads {
            call(read.clone());
            for since in [
                json!("14d"),
                json!("1d"),
                json!("30D"),
                json!(" 30d"),
                json!("2026-10-20T00:00:00.000Z"),
                json!("--since"),
                json!(""),
                json!(30),
                json!(null),
            ] {
                refused(with(read, "since", since));
            }
            let mut without = read.clone();
            without.as_object_mut().expect("an object").remove("since");
            refused(without);
            for (field, extra) in [
                ("args", json!(["--all"])),
                ("json", json!(false)),
                ("approval", json!(ID)),
                ("until", json!(FOLDERS_UNTIL)),
                ("words", json!(["--since", "365d"])),
                ("query", json!("from:me")),
            ] {
                refused(with(read, field, extra));
            }
        }
        // A cursor, for the two batch reads: base64url, 1 to 4096 characters, never starting with `-`.
        for read in &reads[..2] {
            call(with(read, "cursor", json!(PEOPLE_CURSOR)));
            for bad in [
                json!(""),
                json!("-eyJ2IjoxfQ"),
                json!("--json"),
                json!("eyJ2IjoxfQ=="),
                json!("eyJ2 IjoxfQ"),
                json!("eyJ2IjoxfQ\n"),
                json!("A".repeat(4097)),
                json!(7),
            ] {
                refused(with(read, "cursor", bad));
            }
        }
        // Slack's batch: 1 to 100 of your messages; Gmail's: 1 to 50 threads.
        for good in [1, 25, 100] {
            call(with(&reads[0], "limit", json!(good)));
        }
        for bad in [json!(0), json!(101), json!(-1), json!(1.5), json!("25")] {
            refused(with(&reads[0], "limit", bad));
        }
        for good in [1, 25, 50] {
            call(with(&reads[1], "limit", json!(good)));
        }
        for bad in [json!(0), json!(51), json!("25")] {
            refused(with(&reads[1], "limit", bad));
        }
        // The activity record takes neither a cursor nor a size.
        refused(with(&reads[2], "limit", json!(20)));
        refused(with(&reads[2], "cursor", json!(PEOPLE_CURSOR)));
        for bad in [
            "",
            "-x",
            "--json",
            "Acme/slack",
            "acme/slack/x",
            "con/slack",
            "acme slack",
        ] {
            refused(with(&reads[0], "workspace", json!(bad)));
            refused(with(&reads[1], "inbox", json!(bad)));
        }
        for bad in ["", "Acme", "-acme", "acme/gmail", "con", "acme "] {
            refused(with(&reads[2], "workspace", json!(bad)));
        }
        // Not useful is no longer remembered by a fingerprint (kept findings design 2026-11-23 §4): its two calls are gone.
        for kind in ["workflowDiscoverDismiss", "workflowDiscoverUndismiss"] {
            refused(json!({ "kind": kind, "workspace": "acme", "fingerprint": "0".repeat(64) }));
        }
    }

    /// Kept findings (0.37.0, kept findings design 2026-11-23 §6–§9, §12): each the events launcher's words exactly, the
    /// id before `--workspace`, `--json` and the pins; none prepares anything or takes an approval, none streams, only
    /// find reads stdin, and each needs the release that has Discover workflows. The write-up is given as long as
    /// `workflow discover writeup`, two asks of the AI account; the rest the events launcher's 30 seconds.
    #[test]
    fn kept_findings_calls_build_exactly_their_words_and_wait_for_their_service() {
        let thirty = Duration::from_secs(30);
        let rows: Vec<(serde_json::Value, Vec<&str>, Duration)> = vec![
            (
                json!({ "kind": "workflowFindingsList", "workspace": "acme" }),
                vec!["workflow", "findings", "list", "--workspace", "acme"],
                thirty,
            ),
            (
                json!({ "kind": "workflowFindingShow", "workspace": "northwind", "id": KEPT_FINDING }),
                vec![
                    "workflow",
                    "finding",
                    "show",
                    KEPT_FINDING,
                    "--workspace",
                    "northwind",
                ],
                thirty,
            ),
            (
                json!({ "kind": "workflowFindingWriteup", "workspace": "acme", "id": KEPT_FINDING }),
                vec![
                    "workflow",
                    "finding",
                    "writeup",
                    KEPT_FINDING,
                    "--workspace",
                    "acme",
                ],
                WORKFLOW_WRITEUP_TIMEOUT,
            ),
            (
                json!({ "kind": "workflowFindingWriteup", "workspace": "acme", "id": KEPT_FINDING, "provider": "anthropic" }),
                vec![
                    "workflow",
                    "finding",
                    "writeup",
                    KEPT_FINDING,
                    "--workspace",
                    "acme",
                    "--provider",
                    "anthropic",
                ],
                WORKFLOW_WRITEUP_TIMEOUT,
            ),
            (
                json!({ "kind": "workflowFindingRemove", "workspace": "acme", "id": KEPT_FINDING }),
                vec![
                    "workflow",
                    "finding",
                    "remove",
                    KEPT_FINDING,
                    "--workspace",
                    "acme",
                ],
                thirty,
            ),
            (
                json!({ "kind": "workflowFindingRestore", "workspace": "acme", "id": KEPT_FINDING }),
                vec![
                    "workflow",
                    "finding",
                    "restore",
                    KEPT_FINDING,
                    "--workspace",
                    "acme",
                ],
                thirty,
            ),
            (
                json!({ "kind": "workflowFindingMade", "workspace": "acme", "id": KEPT_FINDING, "ruleId": "supplier-invoices" }),
                vec![
                    "workflow",
                    "finding",
                    "made",
                    KEPT_FINDING,
                    "--rule",
                    "supplier-invoices",
                    "--workspace",
                    "acme",
                ],
                thirty,
            ),
        ];
        for (value, expected, timeout) in rows {
            let read = call(value.clone());
            let built = people_line(&value, "events-daemon");
            assert_eq!(built.words, expected, "{value}");
            assert_eq!(built.product, Product::EventsDaemon, "{value}");
            assert_eq!(built.shape, Shape::Bare, "{value}");
            assert!(built.pins, "{value}");
            assert!(built.quiet_updates, "{value}");
            assert_eq!(built.timeout, timeout, "{value}");
            assert_eq!(read.words().expect("words"), built, "{value}");
            assert!(read.input().is_none(), "{value}: nothing on stdin");
            assert!(!read.prepares_change(), "{value}");
            assert!(read.answers_app_approval().is_none(), "{value}");
            assert!(read.stream_words().is_err(), "{value}: it does not stream");
            assert!(!read.is_search() && !read.is_tenant(), "{value}");
            assert_eq!(read.needs(), Some(DISCOVER_WORKFLOWS_VERSION), "{value}");
            assert_eq!(serde_json::to_value(&read).expect("json"), value);
        }
        for provider in crate::rule_editor::AnalyseProvider::ALL {
            let value = json!({ "kind": "workflowFindingWriteup", "workspace": "acme", "id": KEPT_FINDING, "provider": provider.word() });
            let words = call(value).words().expect("words").words;
            assert_eq!(words[words.len() - 2..], ["--provider", provider.word()]);
        }
        // Find: `workflow find -`, the workspace and the words as compact JSON on stdin, none of them in argv.
        let value = json!({ "kind": "workflowFind", "workspace": "acme", "words": "supplier invoice -- --all" });
        let finding = call(value.clone());
        let built = people_line(&value, "events-daemon");
        assert_eq!(built.words, ["workflow", "find", "-"]);
        assert_eq!(built.product, Product::EventsDaemon);
        assert_eq!(built.shape, Shape::Bare);
        assert!(built.pins);
        assert_eq!(built.timeout, thirty);
        let input = finding.input().expect("the words on stdin");
        assert_eq!(
            input,
            br#"{"workspace":"acme","words":"supplier invoice -- --all"}"#.to_vec()
        );
        for word in &built.words {
            for marker in ["acme", "supplier", "invoice", "--all"] {
                assert_ne!(word, marker, "{word} names {marker}");
            }
        }
        assert!(!finding.prepares_change());
        assert!(finding.answers_app_approval().is_none());
        assert!(finding.stream_words().is_err(), "it does not stream");
        assert_eq!(finding.needs(), Some(DISCOVER_WORKFLOWS_VERSION));
        assert_eq!(serde_json::to_value(&finding).expect("json"), value);
        // Find's words are a search's: 500 characters at most, counted as characters.
        call(json!({ "kind": "workflowFind", "workspace": "acme", "words": "é".repeat(500) }));
    }

    /// Nothing the window sends reaches a kept finding's calls unchecked: an id of `fnd_` and 16 lowercase hex digits, a
    /// workspace's word, a rule's id, Run on one of Analyse's, find's words a search's, and no field a call does not name.
    #[test]
    fn kept_findings_calls_refuse_what_their_clis_would_not_take() {
        let with = |value: &serde_json::Value, field: &str, given: serde_json::Value| {
            let mut value = value.clone();
            value[field] = given;
            value
        };
        let by_id = [
            json!({ "kind": "workflowFindingShow", "workspace": "acme", "id": KEPT_FINDING }),
            json!({ "kind": "workflowFindingWriteup", "workspace": "acme", "id": KEPT_FINDING }),
            json!({ "kind": "workflowFindingRemove", "workspace": "acme", "id": KEPT_FINDING }),
            json!({ "kind": "workflowFindingRestore", "workspace": "acme", "id": KEPT_FINDING }),
            json!({ "kind": "workflowFindingMade", "workspace": "acme", "id": KEPT_FINDING, "ruleId": "supplier-invoices" }),
        ];
        for given in &by_id {
            call(given.clone());
            for bad in [
                json!(""),
                json!("fnd_"),
                json!(KEPT_FINDING.to_uppercase()),
                json!(&KEPT_FINDING[..KEPT_FINDING.len() - 1]),
                json!(format!("{KEPT_FINDING}0")),
                json!(format!("-{KEPT_FINDING}")),
                json!(format!("{KEPT_FINDING} ")),
                json!("fnd_0f1e2d3c4b5a697g"),
                json!("rule_0f1e2d3c4b5a6978"),
                json!("--all"),
                json!(7),
                json!(null),
            ] {
                refused(with(given, "id", bad));
            }
            for bad in ["", "Acme", "acme/gmail", "con", "--json", "acme "] {
                refused(with(given, "workspace", json!(bad)));
            }
            let mut without = given.clone();
            without.as_object_mut().expect("an object").remove("id");
            refused(without);
            let mut without = given.clone();
            without
                .as_object_mut()
                .expect("an object")
                .remove("workspace");
            refused(without);
            for (field, extra) in [
                ("args", json!(["--all"])),
                ("fingerprint", json!("0".repeat(64))),
                ("json", json!(false)),
                ("words", json!("invoice")),
            ] {
                refused(with(given, field, extra));
            }
        }
        let list = json!({ "kind": "workflowFindingsList", "workspace": "acme" });
        refused(with(&list, "id", json!(KEPT_FINDING)));
        refused(with(&list, "workspace", json!("Acme")));
        refused(json!({ "kind": "workflowFindingsList" }));
        // Run on: one of Analyse's four, or none.
        for bad in [json!("openai"), json!("claude-cli"), json!(""), json!(7)] {
            refused(with(&by_id[1], "provider", bad));
        }
        refused(with(&by_id[0], "provider", json!("claude")));
        // Made names the workflow by a rule's id, which never starts with `-`.
        for bad in [json!(""), json!("--all"), json!("a rule"), json!(null)] {
            refused(with(&by_id[4], "ruleId", bad));
        }
        let mut without = by_id[4].clone();
        without.as_object_mut().expect("an object").remove("ruleId");
        refused(without);
        // Find: a search's words, 1 to 500 characters, not only spaces, on one line.
        let find = json!({ "kind": "workflowFind", "workspace": "acme", "words": "invoice" });
        call(find.clone());
        for bad in [
            json!(""),
            json!("   "),
            json!("x".repeat(501)),
            json!("invoice\nreceipt"),
            json!("inv\u{202e}oice"),
            json!(["invoice"]),
            json!(null),
        ] {
            refused(with(&find, "words", bad));
        }
        refused(with(&find, "workspace", json!("Acme")));
        refused(with(&find, "id", json!(KEPT_FINDING)));
        refused(json!({ "kind": "workflowFind", "workspace": "acme" }));
        refused(json!({ "kind": "workflowFind", "words": "invoice" }));
    }

    /// The request to `workflow discover` as the window sends it, changed by `change`.
    fn workflow_discover(change: impl FnOnce(&mut serde_json::Value)) -> serde_json::Value {
        let mut request = WORKFLOW_DISCOVER_REQUEST.clone();
        change(&mut request);
        json!({ "kind": "workflowDiscover", "request": request })
    }

    /// `count` made-up messages, `i0` up, each answering `p1` in #support.
    fn discover_items(count: usize, text: &str) -> Vec<serde_json::Value> {
        (0..count)
            .map(|index| {
                json!({
                    "id": format!("i{index}"),
                    "source": "slack",
                    "account": "acc_ACMESLACK0000001",
                    "place": "#support",
                    "placeKey": "a".repeat(64),
                    "answered": { "author": "p1", "at": "2026-11-18T10:12:00.000Z", "text": text },
                    "yours": { "at": "2026-11-18T10:20:00.000Z", "text": "" }
                })
            })
            .collect()
    }

    /// The ask (0.37.0, discover workflows design §5): the events launcher's `workflow discover -`, one group on stdin as
    /// compact JSON and never in argv, given 150 seconds — past the 90 a signed-in Claude or Codex is given — and needing
    /// the release that has it. No name, text, key or id it carries reaches argv.
    #[test]
    fn workflow_discover_rides_on_stdin_and_waits_past_the_subscription_s_90_seconds() {
        let value = workflow_discover(|_| {});
        let asking = call(value.clone());
        let built = people_line(&value, "events-daemon");
        assert_eq!(built.words, ["workflow", "discover", "-"]);
        assert_eq!(built.product, Product::EventsDaemon);
        assert_eq!(built.shape, Shape::Bare);
        assert!(built.pins);
        assert!(built.quiet_updates);
        assert_eq!(built.timeout, Duration::from_secs(150));
        assert_eq!(WORKFLOW_DISCOVER_TIMEOUT, built.timeout);
        let input = asking.input().expect("the group on stdin");
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&input).expect("json"),
            *WORKFLOW_DISCOVER_REQUEST
        );
        assert!(!input.contains(&b'\n'), "compact JSON, one line");
        for word in &built.words {
            for marker in [
                "Mira",
                "support",
                "acme",
                "acc_",
                "p1",
                "i1",
                "aaaa",
                "claude",
                "C0EXAMPLE1",
                "U0EXAMPLE1",
                "safari",
            ] {
                assert!(!word.contains(marker), "{word} names {marker}");
            }
        }
        assert!(!asking.prepares_change());
        assert!(asking.answers_app_approval().is_none());
        assert!(asking.stream_words().is_err(), "it does not stream");
        assert_eq!(asking.needs(), Some(DISCOVER_WORKFLOWS_VERSION));
        assert_eq!(serde_json::to_value(&asking).expect("json"), value);
        // Run on: none, so the workspace's Analyse account, or any of Analyse's four.
        let workspace_s = call(workflow_discover(|request| {
            request
                .as_object_mut()
                .expect("an object")
                .remove("provider");
        }));
        let sent: serde_json::Value =
            serde_json::from_slice(&workspace_s.input().expect("stdin")).expect("json");
        assert!(sent.get("provider").is_none(), "{sent}");
        for provider in crate::rule_editor::AnalyseProvider::ALL {
            call(workflow_discover(|request| {
                request["provider"] = json!(provider.word());
            }));
        }
        // Each group kind; the fewest (three facts, no message) and the most (60 of each, 60 authors).
        for kind in [
            "slack-conversation",
            "mail-correspondent",
            "sessions-conversation",
        ] {
            call(workflow_discover(|request| {
                request["group"]["kind"] = json!(kind);
            }));
        }
        call(workflow_discover(|request| {
            let fact = request["facts"][0].clone();
            request["items"] = json!([]);
            request["facts"] = json!((1..=3)
                .map(|index| {
                    let mut each = fact.clone();
                    each["id"] = json!(format!("f{index}"));
                    each
                })
                .collect::<Vec<_>>());
        }));
        call(workflow_discover(|request| {
            let fact = request["facts"][0].clone();
            let author = request["authors"][0].clone();
            request["authors"] = json!((1..=60)
                .map(|index| {
                    let mut each = author.clone();
                    each["id"] = json!(format!("p{index}"));
                    each
                })
                .collect::<Vec<_>>());
            request["items"] = json!(discover_items(60, &"e".repeat(300)));
            request["facts"] = json!((0..60)
                .map(|index| {
                    let mut each = fact.clone();
                    each["id"] = json!(format!("f{index}"));
                    each["author"] = json!(format!("p{}", index + 1));
                    each["project"] = json!(null);
                    each["place"] = json!(null);
                    each["placeKey"] = json!(null);
                    each
                })
                .collect::<Vec<_>>());
        }));
        // The bounds are characters, not bytes: 300 of what you answered, 200 of yours, 120 of a name.
        call(workflow_discover(|request| {
            request["items"][0]["answered"]["text"] = json!("é".repeat(300));
            request["items"][0]["yours"]["text"] = json!("ü".repeat(200));
            request["items"][0]["place"] = json!("ß".repeat(120));
        }));
        // A message whose text is empty (files only), and a mail item, are taken.
        call(workflow_discover(|request| {
            request["items"][0]["answered"]["text"] = json!("");
            request["items"][1]["source"] = json!("mail");
            request["items"][1]["account"] = json!("ibx_ACMEMAIL00000001");
        }));
        // An item's ref (kept findings design 2026-11-23 §5): optional; a Gmail id or a Slack `<conversation>/<ts>` of
        // up to 200 characters, a Slack author's id or none, and up to 10 attachments' names of up to 200 each.
        call(workflow_discover(|request| {
            request["items"][1]["ref"] = json!({
                "sourceId": "18c2f0a1b2c3d400",
                "userId": null,
                "files": (0..10).map(|index| format!("{index}-{}", "é".repeat(198))).collect::<Vec<_>>()
            });
            request["items"][0]["ref"]["sourceId"] = json!("ü".repeat(200));
        }));
        call(workflow_discover(|request| {
            request["items"][0]["ref"]["files"] = json!([]);
            request["items"][0]["ref"]["userId"] = json!("W0EXAMPLE2");
        }));
    }

    /// Nothing reaches `workflow discover` that its request's bounds refuse: every object closed, at most 60 authors,
    /// messages and facts, at least 3 messages and facts, each id of its own shape and named once, every author named one
    /// of the request's, every key 64 lowercase hex digits, every name and text within its bounds and on one line, every
    /// time an instant, the workspace a word, Run on one of Analyse's, and the whole at most 64 KiB.
    #[test]
    fn workflow_discover_refuses_what_its_request_s_bounds_refuse() {
        type Change = Box<dyn FnOnce(&mut serde_json::Value)>;
        fn change(each: impl FnOnce(&mut serde_json::Value) + 'static) -> Change {
            Box::new(each)
        }
        let refusals: Vec<(&str, Change)> = vec![
            (
                "fewer than three",
                change(|r| {
                    r["facts"] = json!([]);
                }),
            ),
            (
                "61 messages",
                change(|r| r["items"] = json!(discover_items(61, "a bug"))),
            ),
            (
                "61 facts",
                change(|r| {
                    let fact = r["facts"][0].clone();
                    r["facts"] = json!((0..61)
                        .map(|index| {
                            let mut each = fact.clone();
                            each["id"] = json!(format!("f{index}"));
                            each
                        })
                        .collect::<Vec<_>>());
                }),
            ),
            (
                "61 authors",
                change(|r| {
                    let author = r["authors"][0].clone();
                    r["authors"] = json!((1..=61)
                        .map(|index| {
                            let mut each = author.clone();
                            each["id"] = json!(format!("p{index}"));
                            each
                        })
                        .collect::<Vec<_>>());
                }),
            ),
            (
                "a message's id twice",
                change(|r| r["items"][1]["id"] = json!("i1")),
            ),
            (
                "an author's id twice",
                change(|r| r["authors"][1]["id"] = json!("p1")),
            ),
            (
                "an unknown author",
                change(|r| r["items"][0]["answered"]["author"] = json!("p9")),
            ),
            (
                "a fact's unknown author",
                change(|r| r["facts"][0]["author"] = json!("p9")),
            ),
            (
                "a message's id as a fact's",
                change(|r| r["items"][0]["id"] = json!("f1")),
            ),
            (
                "a Slack ts for an id",
                change(|r| r["items"][0]["id"] = json!("1792486000.000100")),
            ),
            (
                "an author's id of five digits",
                change(|r| r["authors"][0]["id"] = json!("p12345")),
            ),
            (
                "a key in capitals",
                change(|r| r["group"]["key"] = json!("A".repeat(64))),
            ),
            (
                "a key of 63",
                change(|r| r["authors"][0]["key"] = json!("b".repeat(63))),
            ),
            (
                "a place key of a channel id",
                change(|r| r["items"][0]["placeKey"] = json!("C0123")),
            ),
            (
                "a group kind",
                change(|r| r["group"]["kind"] = json!("channel")),
            ),
            (
                "a source",
                change(|r| r["items"][0]["source"] = json!("linear")),
            ),
            (
                "a fact's kind",
                change(|r| r["facts"][0]["kind"] = json!("write")),
            ),
            (
                "an account by its name",
                change(|r| r["items"][0]["account"] = json!("acme/slack")),
            ),
            (
                "a name with a line break",
                change(|r| r["authors"][0]["name"] = json!("Mira\nOkafor")),
            ),
            (
                "a name with a bidi override",
                change(|r| r["group"]["name"] = json!("#sup\u{202e}port")),
            ),
            (
                "an empty name",
                change(|r| r["authors"][0]["name"] = json!("")),
            ),
            (
                "a name of 121",
                change(|r| r["items"][0]["place"] = json!("s".repeat(121))),
            ),
            (
                "a text of 301",
                change(|r| r["items"][0]["answered"]["text"] = json!("t".repeat(301))),
            ),
            (
                "yours of 201",
                change(|r| r["items"][0]["yours"]["text"] = json!("t".repeat(201))),
            ),
            (
                "a text with a control",
                change(|r| r["items"][0]["answered"]["text"] = json!("bug\u{1b}[31m")),
            ),
            (
                "a time that is a Slack ts",
                change(|r| r["items"][0]["yours"]["at"] = json!("1792486000.000100")),
            ),
            (
                "a time with an offset",
                change(|r| r["facts"][0]["at"] = json!("2026-11-14T16:02:00+01:00")),
            ),
            (
                "a message's channel id",
                change(|r| r["items"][0]["channel"] = json!("C0123")),
            ),
            (
                "a message's ts",
                change(|r| r["items"][0]["ts"] = json!("1792486000.000100")),
            ),
            (
                "an author's Slack id",
                change(|r| r["authors"][0]["userId"] = json!("U0MIRA")),
            ),
            (
                "a fact's body",
                change(|r| r["facts"][0]["text"] = json!("the week's summary")),
            ),
            (
                "the group's id",
                change(|r| r["group"]["id"] = json!("C0123")),
            ),
            (
                "workflows from the window",
                change(|r| r["workflows"] = json!([])),
            ),
            ("Run on openai", change(|r| r["provider"] = json!("openai"))),
            (
                "a workspace in capitals",
                change(|r| r["workspace"] = json!("Acme")),
            ),
            (
                "a missing group",
                change(|r| {
                    r.as_object_mut().expect("an object").remove("group");
                }),
            ),
            (
                "a missing yours",
                change(|r| {
                    r["items"][0]
                        .as_object_mut()
                        .expect("an object")
                        .remove("yours");
                }),
            ),
            (
                "a ref's message id of 201",
                change(|r| r["items"][0]["ref"]["sourceId"] = json!("1".repeat(201))),
            ),
            (
                "a ref's empty message id",
                change(|r| r["items"][0]["ref"]["sourceId"] = json!("")),
            ),
            (
                "a ref's message id with a line break",
                change(|r| {
                    r["items"][0]["ref"]["sourceId"] = json!("C0EXAMPLE1/\n1792915200.000200")
                }),
            ),
            (
                "a ref with no message id",
                change(|r| {
                    r["items"][0]["ref"]
                        .as_object_mut()
                        .expect("an object")
                        .remove("sourceId");
                }),
            ),
            (
                "a ref's author by a channel id",
                change(|r| r["items"][0]["ref"]["userId"] = json!("C0EXAMPLE1")),
            ),
            (
                "a ref's author in lower case",
                change(|r| r["items"][0]["ref"]["userId"] = json!("u0example1")),
            ),
            (
                "an 11th attachment",
                change(|r| {
                    r["items"][0]["ref"]["files"] = json!((0..11)
                        .map(|index| format!("{index}.pdf"))
                        .collect::<Vec<_>>());
                }),
            ),
            (
                "an attachment's name of 201",
                change(|r| r["items"][0]["ref"]["files"] = json!(["f".repeat(201)])),
            ),
            (
                "an attachment's empty name",
                change(|r| r["items"][0]["ref"]["files"] = json!([""])),
            ),
            (
                "an attachment's name with a bidi override",
                change(|r| r["items"][0]["ref"]["files"] = json!(["fdp.\u{202e}exe"])),
            ),
            (
                "a ref's other field",
                change(|r| r["items"][0]["ref"]["ts"] = json!("1792915200.000200")),
            ),
            (
                "a ref that is a string",
                change(|r| r["items"][0]["ref"] = json!("C0EXAMPLE1/1792915200.000200")),
            ),
            (
                "a fact's ref",
                change(|r| {
                    r["facts"][0]["ref"] = json!({ "sourceId": "C0EXAMPLE1/1792915200.000200", "userId": null, "files": [] });
                }),
            ),
            (
                "more than 64 KiB",
                change(|r| {
                    let mut items = discover_items(60, &"é".repeat(300));
                    for item in &mut items {
                        item["place"] = json!("s".repeat(120));
                        item["yours"]["text"] = json!("ü".repeat(200));
                    }
                    r["items"] = json!(items);
                }),
            ),
        ];
        for (what, change) in refusals {
            let value = workflow_discover(change);
            assert!(
                serde_json::from_value::<Call>(value).is_err(),
                "{what} was accepted"
            );
        }
        refused(json!({ "kind": "workflowDiscover" }));
        refused(json!({ "kind": "workflowDiscover", "request": "{}" }));
        refused(
            json!({ "kind": "workflowDiscover", "request": WORKFLOW_DISCOVER_REQUEST.clone(), "args": ["--all"] }),
        );
        refused(
            json!({ "kind": "workflowDiscover", "request": WORKFLOW_DISCOVER_REQUEST.clone(), "workspace": "acme" }),
        );
        assert_eq!(WORKFLOW_DISCOVER_MAX_BYTES, 64 * 1024);
    }

    /// The request to `workflow discover writeup` as the window sends it, changed by `change`.
    fn workflow_writeup(change: impl FnOnce(&mut serde_json::Value)) -> serde_json::Value {
        let mut request = WORKFLOW_WRITEUP_REQUEST.clone();
        change(&mut request);
        json!({ "kind": "workflowDiscoverWriteup", "request": request })
    }

    /// The hand-over's write-up (0.37.0, hand-over design §4): the events launcher's `workflow discover writeup -`, the
    /// one finding on stdin as compact JSON and never in argv, `--json` after it, given 240 seconds — past two asks of the
    /// 90 a signed-in Claude or Codex is given — and needing the release that has Discover workflows. No name, text, key
    /// or id it carries reaches argv; the most it may hold is taken.
    #[test]
    fn workflow_discover_writeup_rides_on_stdin_and_waits_past_two_asks() {
        let value = workflow_writeup(|_| {});
        let asking = call(value.clone());
        let built = people_line(&value, "events-daemon");
        assert_eq!(built.words, ["workflow", "discover", "writeup", "-"]);
        assert_eq!(built.product, Product::EventsDaemon);
        assert_eq!(built.shape, Shape::Bare);
        assert!(built.pins);
        assert!(built.quiet_updates);
        assert_eq!(built.timeout, Duration::from_secs(240));
        assert_eq!(WORKFLOW_WRITEUP_TIMEOUT, built.timeout);
        // The whole line: the launcher, `workflow discover writeup - --json`, then the four pins.
        let folders = crate::paths::Folders {
            config_dir: "/home/example/.config/agent-communications".into(),
            state_dir: "/home/example/.config/agent-communications/state".into(),
            data_dir: "/home/example/.local/share/agent-communications".into(),
            secrets_dir: "/home/example/.config/agent-communications/secrets".into(),
        };
        let program = crate::launchers::Program {
            program: "/home/example/.local/share/agent-communications/launch/events-daemon".into(),
            leading: vec![],
        };
        let mut expected = vec![program.program.clone()];
        expected.extend(
            ["workflow", "discover", "writeup", "-", "--json"]
                .iter()
                .map(|word| word.to_string()),
        );
        expected.extend(folders.pins());
        assert_eq!(
            crate::runner::argv(&built, &program, &folders, true),
            expected
        );
        let input = asking.input().expect("the finding on stdin");
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&input).expect("json"),
            *WORKFLOW_WRITEUP_REQUEST
        );
        assert!(!input.contains(&b'\n'), "compact JSON, one line");
        for word in &built.words {
            for marker in [
                "Mira", "support", "acme", "acc_", "p1", "i1", "aaaa", "claude", "WEB",
            ] {
                assert!(!word.contains(marker), "{word} names {marker}");
            }
        }
        assert!(!asking.prepares_change());
        assert!(asking.answers_app_approval().is_none());
        assert!(asking.stream_words().is_err(), "it does not stream");
        assert_eq!(asking.needs(), Some(DISCOVER_WORKFLOWS_VERSION));
        assert_eq!(serde_json::to_value(&asking).expect("json"), value);
        // No provider: the workspace's Analyse account; or any of Analyse's four.
        let workspace_s = call(workflow_writeup(|request| {
            request
                .as_object_mut()
                .expect("an object")
                .remove("provider");
        }));
        let sent: serde_json::Value =
            serde_json::from_slice(&workspace_s.input().expect("stdin")).expect("json");
        assert!(sent.get("provider").is_none(), "{sent}");
        for provider in crate::rule_editor::AnalyseProvider::ALL {
            call(workflow_writeup(|request| {
                request["provider"] = json!(provider.word());
            }));
        }
        // The most: 50 messages, 60 facts and 60 authors; and the finding's words at their bounds, in characters.
        call(workflow_writeup(|request| {
            let fact = request["facts"][0].clone();
            let author = request["authors"][0].clone();
            request["authors"] = json!((1..=60)
                .map(|index| {
                    let mut each = author.clone();
                    each["id"] = json!(format!("p{index}"));
                    each
                })
                .collect::<Vec<_>>());
            request["items"] = json!(discover_items(50, &"e".repeat(300)));
            request["facts"] = json!((0..60)
                .map(|index| {
                    let mut each = fact.clone();
                    each["id"] = json!(format!("f{index}"));
                    each
                })
                .collect::<Vec<_>>());
            request["finding"] = json!({
                "title": "é".repeat(80),
                "you": "ü".repeat(160),
                "words": "ß".repeat(400),
            });
        }));
    }

    /// Nothing reaches `workflow discover writeup` that its request's bounds refuse: Discover's bounds, at most 50
    /// messages, the finding's three words each present, on one line and within its bounds, no field but these, and the
    /// whole at most 64 KiB.
    #[test]
    fn workflow_discover_writeup_refuses_what_its_request_s_bounds_refuse() {
        type Change = Box<dyn FnOnce(&mut serde_json::Value)>;
        fn change(each: impl FnOnce(&mut serde_json::Value) + 'static) -> Change {
            Box::new(each)
        }
        let refusals: Vec<(&str, Change)> = vec![
            ("an extra field", change(|r| r["extra"] = json!(true))),
            (
                "no finding",
                change(|r| {
                    r.as_object_mut().expect("an object").remove("finding");
                }),
            ),
            (
                "an extra field in the finding",
                change(|r| r["finding"]["steps"] = json!(["judge"])),
            ),
            (
                "a finding with no title",
                change(|r| {
                    r["finding"]
                        .as_object_mut()
                        .expect("an object")
                        .remove("title");
                }),
            ),
            (
                "an empty title",
                change(|r| r["finding"]["title"] = json!("  ")),
            ),
            (
                "a title over 80",
                change(|r| r["finding"]["title"] = json!("t".repeat(81))),
            ),
            (
                "what you did over 160",
                change(|r| r["finding"]["you"] = json!("y".repeat(161))),
            ),
            (
                "words over 400",
                change(|r| r["finding"]["words"] = json!("w".repeat(401))),
            ),
            (
                "words on two lines",
                change(|r| r["finding"]["words"] = json!("When Mira\nwrites")),
            ),
            (
                "an enveloped title",
                change(|r| {
                    r["finding"]["title"] = json!(
                    "<untrusted-content boundary=\"b1\" field=\"discover-title\">\nMira\n</untrusted-content boundary=\"b1\">"
                );
                }),
            ),
            (
                "a bidi character",
                change(|r| r["finding"]["you"] = json!("You \u{202e}made it")),
            ),
            (
                "51 messages",
                change(|r| r["items"] = json!(discover_items(51, "a bug"))),
            ),
            (
                "61 facts",
                change(|r| {
                    let fact = r["facts"][0].clone();
                    r["facts"] = json!((0..61)
                        .map(|index| {
                            let mut each = fact.clone();
                            each["id"] = json!(format!("f{index}"));
                            each
                        })
                        .collect::<Vec<_>>());
                }),
            ),
            (
                "fewer than 3",
                change(|r| {
                    r["items"] = json!([r["items"][0].clone()]);
                }),
            ),
            (
                "an id named twice",
                change(|r| r["items"][1]["id"] = json!("i1")),
            ),
            (
                "an author not sent",
                change(|r| r["items"][0]["answered"]["author"] = json!("p9")),
            ),
            (
                "a key that is not one",
                change(|r| r["group"]["key"] = json!("C0SUPPORT")),
            ),
            (
                "a ts for an id",
                change(|r| r["items"][0]["id"] = json!("1792486000.000100")),
            ),
            (
                "an unknown provider",
                change(|r| r["provider"] = json!("gemini")),
            ),
            (
                "more than 64 KiB",
                change(|r| {
                    let mut items = discover_items(50, &"é".repeat(300));
                    for item in &mut items {
                        item["place"] = json!("s".repeat(120));
                        item["yours"]["text"] = json!("ü".repeat(200));
                    }
                    r["items"] = json!(items);
                    let author = r["authors"][0].clone();
                    r["authors"] = json!((1..=60)
                        .map(|index| {
                            let mut each = author.clone();
                            each["id"] = json!(format!("p{index}"));
                            each["name"] = json!("ä".repeat(120));
                            each
                        })
                        .collect::<Vec<_>>());
                }),
            ),
        ];
        for (what, change) in refusals {
            let value = workflow_writeup(change);
            assert!(
                serde_json::from_value::<Call>(value).is_err(),
                "{what} was accepted"
            );
        }
        refused(json!({ "kind": "workflowDiscoverWriteup" }));
        refused(json!({ "kind": "workflowDiscoverWriteup", "request": "{}" }));
        // Discover's own request is not a finding to write up.
        refused(
            json!({ "kind": "workflowDiscoverWriteup", "request": WORKFLOW_DISCOVER_REQUEST.clone() }),
        );
        refused(
            json!({ "kind": "workflowDiscoverWriteup", "request": WORKFLOW_WRITEUP_REQUEST.clone(), "args": ["--all"] }),
        );
        refused(
            json!({ "kind": "workflowDiscoverWriteup", "request": WORKFLOW_WRITEUP_REQUEST.clone(), "json": false }),
        );
        assert_eq!(WORKFLOW_WRITEUP_ITEMS_MAX, 50);
    }

    /// Getting a local model (0.37.0, screens rework §9): the events launcher's `judge local-pull --url <url> --model
    /// <name>`, the two words closed as `judgeLocalStatus`'s are; it runs only as a streaming call, with `--progress
    /// ndjson` and hours to finish, and `cli` refuses it, whose bound is half a minute.
    #[test]
    fn judge_local_pull_streams_only_with_its_two_closed_words() {
        let value = json!({ "kind": "judgeLocalPull", "url": "http://127.0.0.1:11434", "model": "qwen3:0.6b" });
        let pull = call(value.clone());
        let words = pull.words().expect("words");
        assert_eq!(words.product, Product::EventsDaemon);
        assert_eq!(words.shape, Shape::Bare);
        assert_eq!(
            words.words,
            [
                "judge",
                "local-pull",
                "--url",
                "http://127.0.0.1:11434",
                "--model",
                "qwen3:0.6b"
            ]
        );
        let streamed = pull.stream_words().expect("it streams");
        assert_eq!(
            streamed.words,
            [
                "judge",
                "local-pull",
                "--url",
                "http://127.0.0.1:11434",
                "--model",
                "qwen3:0.6b",
                "--progress",
                "ndjson"
            ]
        );
        assert_eq!(streamed.timeout, LOCAL_PULL_STREAM_TIMEOUT);
        assert_eq!(
            pull.cli_words().expect_err("only streamed").code,
            "APP_REFUSED"
        );
        assert!(!pull.prepares_change());
        assert!(pull.input().is_none());
        assert_eq!(pull.needs(), Some(JUDGE_LOCAL_PULL_VERSION));
        assert_eq!(serde_json::to_value(&pull).expect("json"), value);
        for url in [
            "http://localhost:11434",
            "https://127.0.0.1:11434",
            "http://10.0.0.1:11434",
            "http://127.0.0.1:11434/api/pull",
            "",
        ] {
            refused(json!({ "kind": "judgeLocalPull", "url": url, "model": "nimble" }));
        }
        for model in ["", "-x", "a b", "--insecure", "nimble\n"] {
            refused(
                json!({ "kind": "judgeLocalPull", "url": "http://127.0.0.1:11434", "model": model }),
            );
        }
        refused(json!({ "kind": "judgeLocalPull", "url": "http://127.0.0.1:11434" }));
        refused(
            json!({ "kind": "judgeLocalPull", "url": "http://127.0.0.1:11434", "model": "nimble", "insecure": true }),
        );
    }

    /// Slack conversations named by id (screens rework §9): the Slack launcher, `channels --workspace <account> --ids`,
    /// the ids as one comma word, `--json` and the four pins, exactly; a read that prepares nothing, reads nothing on
    /// stdin, never streams, and needs the first CLI that takes `--ids`.
    #[test]
    fn slack_channels_builds_exactly_the_launcher_words_json_and_pins() {
        let folders = crate::paths::Folders {
            config_dir: "/home/example/.config/agent-communications".into(),
            state_dir: "/home/example/.config/agent-communications/state".into(),
            data_dir: "/home/example/.local/share/agent-communications".into(),
            secrets_dir: "/home/example/.config/agent-communications/secrets".into(),
        };
        let launcher = "/home/example/.local/share/agent-communications/launch/slack";
        let program = crate::launchers::Program {
            program: launcher.into(),
            leading: vec![],
        };
        let value = json!({
            "kind": "slackChannels",
            "workspace": "acme/slack",
            "ids": ["C0EXAMPLE1", "D0EXAMPLE2", "G0EXAMPLE3"]
        });
        let channels = call(value.clone());
        let built = channels.cli_words().expect("a plain cli call");
        assert_eq!(built.product, Product::Slack);
        assert_eq!(built.shape, Shape::Envelope);
        assert!(built.pins);
        assert!(built.quiet_updates);
        assert_eq!(built.timeout, Duration::from_secs(30));
        let mut expected: Vec<String> = [
            launcher,
            "channels",
            "--workspace",
            "acme/slack",
            "--ids",
            "C0EXAMPLE1,D0EXAMPLE2,G0EXAMPLE3",
            "--json",
        ]
        .iter()
        .map(|word| word.to_string())
        .collect();
        expected.extend(folders.pins());
        assert_eq!(
            crate::runner::argv(&built, &program, &folders, true),
            expected
        );
        assert!(channels.input().is_none(), "nothing on stdin");
        assert!(!channels.prepares_change());
        assert_eq!(channels.needs(), Some(SLACK_CHANNELS_VERSION));
        assert_eq!(SLACK_CHANNELS_VERSION, "0.37.0");
        assert!(channels.stream_words().is_err(), "it does not stream");
        assert_eq!(serde_json::to_value(&channels).expect("json"), value);
        let fifty: Vec<String> = (0..50).map(|n| format!("C0EXAMPLE{n:02}")).collect();
        let built =
            call(json!({ "kind": "slackChannels", "workspace": "acme/slack", "ids": fifty }))
                .words()
                .expect("words");
        assert_eq!(built.words[4], fifty.join(","));
        assert_eq!(built.words.len(), 5);
    }

    /// The conversations an account is in (board `projects.html` Routing): the Slack launcher, `channels --workspace
    /// <account> --limit 200`, `--json` and the four pins, exactly; a read that prepares nothing, reads nothing on stdin
    /// and never streams. The workspace is an account name, and no other field rides along.
    #[test]
    fn slack_channel_list_builds_exactly_the_launcher_words_json_and_pins() {
        let folders = crate::paths::Folders {
            config_dir: "/home/example/.config/agent-communications".into(),
            state_dir: "/home/example/.config/agent-communications/state".into(),
            data_dir: "/home/example/.local/share/agent-communications".into(),
            secrets_dir: "/home/example/.config/agent-communications/secrets".into(),
        };
        let launcher = "/home/example/.local/share/agent-communications/launch/slack";
        let program = crate::launchers::Program {
            program: launcher.into(),
            leading: vec![],
        };
        let value = json!({ "kind": "slackChannelList", "workspace": "acme/slack" });
        let list = call(value.clone());
        let built = list.cli_words().expect("a plain cli call");
        assert_eq!(built.product, Product::Slack);
        assert_eq!(built.shape, Shape::Envelope);
        assert!(built.pins);
        let mut expected: Vec<String> = [
            launcher,
            "channels",
            "--workspace",
            "acme/slack",
            "--limit",
            "200",
            "--json",
        ]
        .iter()
        .map(|word| word.to_string())
        .collect();
        expected.extend(folders.pins());
        assert_eq!(
            crate::runner::argv(&built, &program, &folders, true),
            expected
        );
        assert!(list.input().is_none(), "nothing on stdin");
        assert!(!list.prepares_change());
        assert_eq!(list.needs(), Some(SLACK_CHANNELS_VERSION));
        assert!(list.stream_words().is_err(), "it does not stream");
        assert_eq!(serde_json::to_value(&list).expect("json"), value);
        for workspace in [
            json!(""),
            json!("-w"),
            json!("--json"),
            json!("Acme/slack"),
            json!("../slack"),
            json!("acme/\u{202e}slack"),
            json!(7),
            json!(null),
        ] {
            refused(json!({ "kind": "slackChannelList", "workspace": workspace }));
        }
        refused(json!({ "kind": "slackChannelList", "workspace": "acme/slack", "all": true }));
        refused(
            json!({ "kind": "slackChannelList", "workspace": "acme/slack", "ids": ["C0EXAMPLE1"] }),
        );
        refused(json!({ "kind": "slackChannelList" }));
    }

    /// Nothing the window sends reaches `channels --ids` unchecked: the workspace is an account name, each id a Slack
    /// conversation's — never a person's, which `slackPeople` reads — 1 to 50 of them and none twice; and the call takes
    /// no field it does not name, so neither `--all` nor a limit rides along.
    #[test]
    fn slack_channels_refuses_a_bad_workspace_a_bad_id_and_too_few_or_many_ids() {
        let id = json!(["C0EXAMPLE1"]);
        for workspace in [
            json!(""),
            json!("-w"),
            json!("--json"),
            json!("Acme/slack"),
            json!("con/slack"),
            json!("../slack"),
            json!("acme/\u{202e}slack"),
            json!(7),
            json!(null),
        ] {
            refused(json!({ "kind": "slackChannels", "workspace": workspace, "ids": id }));
        }
        for bad in [
            "",
            "C",
            "C0",
            "c0example1",
            "U0EXAMPLE1",
            "W0EXAMPLE1",
            "X0EXAMPLE1",
            "C0EXAMPLE1,C0EXAMPLE2",
            "C0EXAMPLE1 ",
            " C0EXAMPLE1",
            "-C0EXAMPLE1",
            "--all",
            "C0EXAMPLE1\n",
            "C0EXAMPLE1\u{200b}",
            "C1> <!channel",
            "C000000000000000000000",
        ] {
            refused(
                json!({ "kind": "slackChannels", "workspace": "acme/slack", "ids": ["C0EXAMPLE1", bad] }),
            );
        }
        call(
            json!({ "kind": "slackChannels", "workspace": "acme/slack", "ids": ["D00000000000000000000"] }),
        );
        refused(json!({ "kind": "slackChannels", "workspace": "acme/slack", "ids": [] }));
        let fifty_one: Vec<String> = (0..51).map(|n| format!("C0EXAMPLE{n:02}")).collect();
        refused(json!({ "kind": "slackChannels", "workspace": "acme/slack", "ids": fifty_one }));
        refused(
            json!({ "kind": "slackChannels", "workspace": "acme/slack", "ids": ["C0EXAMPLE1", "C0EXAMPLE1"] }),
        );
        refused(
            json!({ "kind": "slackChannels", "workspace": "acme/slack", "ids": "C0EXAMPLE1,C0EXAMPLE2" }),
        );
        refused(json!({ "kind": "slackChannels", "workspace": "acme/slack" }));
        refused(json!({ "kind": "slackChannels", "ids": id }));
        for (field, extra) in [
            ("all", json!(true)),
            ("limit", json!(100)),
            ("args", json!(["--all"])),
            ("json", json!(false)),
        ] {
            let mut given =
                json!({ "kind": "slackChannels", "workspace": "acme/slack", "ids": id });
            given[field] = extra;
            refused(given);
        }
    }

    /// A message's text, read on the person's screen (0.37.0, owner feedback 2026-11-11): Gmail's `read` and Slack's
    /// `thread`, each the channel CLI's launcher, its words, `--json` and the four pins, exactly; reads that prepare
    /// nothing, read nothing on stdin, never stream, and need no newer CLI than the ones that read at all.
    #[test]
    fn message_text_reads_build_exactly_the_launcher_words_json_and_pins() {
        let folders = crate::paths::Folders {
            config_dir: "/home/example/.config/agent-communications".into(),
            state_dir: "/home/example/.config/agent-communications/state".into(),
            data_dir: "/home/example/.local/share/agent-communications".into(),
            secrets_dir: "/home/example/.config/agent-communications/secrets".into(),
        };
        for (value, product, launcher, words) in [
            (
                json!({ "kind": "gmailRead", "inbox": "acme/gmail", "message": "18c2f0a1b2c3d400" }),
                Product::Gmail,
                "/home/example/.local/share/agent-communications/launch/gmail",
                vec!["read", "18c2f0a1b2c3d400", "--inbox", "acme/gmail"],
            ),
            (
                json!({ "kind": "slackThread", "workspace": "acme/slack", "message": "C0EXAMPLE1/1792915200.000200", "limit": 1 }),
                Product::Slack,
                "/home/example/.local/share/agent-communications/launch/slack",
                vec![
                    "thread",
                    "C0EXAMPLE1",
                    "1792915200.000200",
                    "--workspace",
                    "acme/slack",
                    "--limit",
                    "1",
                ],
            ),
            (
                json!({ "kind": "slackThread", "workspace": "acme/slack", "message": "D0EXAMPLE1/1792927860.000100", "limit": 200 }),
                Product::Slack,
                "/home/example/.local/share/agent-communications/launch/slack",
                vec![
                    "thread",
                    "D0EXAMPLE1",
                    "1792927860.000100",
                    "--workspace",
                    "acme/slack",
                    "--limit",
                    "200",
                ],
            ),
        ] {
            let program = crate::launchers::Program {
                program: launcher.into(),
                leading: vec![],
            };
            let read = call(value.clone());
            let built = read.cli_words().expect("a plain cli call");
            assert_eq!(built.product, product, "{value}");
            assert_eq!(built.shape, Shape::Envelope, "{value}");
            assert!(built.pins, "{value}");
            assert!(built.quiet_updates, "{value}");
            assert_eq!(built.timeout, Duration::from_secs(30), "{value}");
            let mut expected: Vec<String> = std::iter::once(launcher)
                .chain(words)
                .chain(std::iter::once("--json"))
                .map(|word| word.to_string())
                .collect();
            expected.extend(folders.pins());
            assert_eq!(
                crate::runner::argv(&built, &program, &folders, true),
                expected,
                "{value}"
            );
            assert!(read.input().is_none(), "{value}: nothing on stdin");
            assert!(!read.prepares_change(), "{value}");
            assert_eq!(read.needs(), None, "{value}");
            assert!(read.stream_words().is_err(), "{value}: it does not stream");
            // The UI's JSON and Rust's are one shape.
            assert_eq!(serde_json::to_value(&read).expect("json"), value);
        }
    }

    /// Nothing the window sends reaches `read` or `thread` unchecked: the account is an account name as every channel
    /// call's is, a Gmail message's id is letters, digits, `_` and `-` and never an option, a Slack message is its
    /// conversation and its ts as Messages names it, the limit is 1 to 200; and neither takes a field it does not name.
    #[test]
    fn message_text_reads_refuse_a_bad_account_a_bad_message_and_extra_fields() {
        use serde_json::Value;
        let gmail = |inbox: Value, message: Value| json!({ "kind": "gmailRead", "inbox": inbox, "message": message });
        let slack = |workspace: Value, message: Value, limit: Value| json!({ "kind": "slackThread", "workspace": workspace, "message": message, "limit": limit });
        let item = json!("C0EXAMPLE1/1792915200.000200");
        for account in [
            json!(""),
            json!("-w"),
            json!("--json"),
            json!("Acme/gmail"),
            json!("acme/gmail/x"),
            json!("con/gmail"),
            json!("../gmail"),
            json!("acme/gmail\u{0007}"),
            json!("acme/\u{202e}gmail"),
            json!("acme gmail"),
            json!(7),
            json!(null),
        ] {
            refused(gmail(account.clone(), json!("18c2f0a1b2c3d400")));
            refused(slack(account, item.clone(), json!(1)));
        }
        for bad in [
            json!(""),
            json!("-18c2f0a1b2c3d400"),
            json!("--all"),
            json!("18c2f0a1 b2c3d400"),
            json!("18c2f0a1b2c3d400\n"),
            json!("18c2f0a1b2c3d400\u{200b}"),
            json!("18c2f0a1/b2c3d400"),
            json!("C0EXAMPLE1/1792915200.000200"),
            json!("x".repeat(129)),
            json!(18),
            json!(["18c2f0a1b2c3d400"]),
            json!(null),
        ] {
            refused(gmail(json!("acme/gmail"), bad));
        }
        call(gmail(json!("acme/gmail"), json!("x".repeat(128))));
        call(gmail(json!("acme/gmail"), json!("msg_0123-ABC")));
        for bad in [
            json!(""),
            json!("C0EXAMPLE1"),
            json!("1792915200.000200"),
            json!("U0EXAMPLE1/1792915200.000200"),
            json!("c0example1/1792915200.000200"),
            json!("C0EXAMPLE1/1792915200.0002"),
            json!("C0EXAMPLE1/1792915200"),
            json!("C0EXAMPLE1/1792915200.000200/x"),
            json!("C0EXAMPLE1 /1792915200.000200"),
            json!("-C0EXAMPLE1/1792915200.000200"),
            json!("C0EXAMPLE1/--json"),
            json!("18c2f0a1b2c3d400"),
            json!(null),
        ] {
            refused(slack(json!("acme/slack"), bad, json!(1)));
        }
        for limit in [
            json!(0),
            json!(201),
            json!(-1),
            json!(1.5),
            json!("1"),
            json!(null),
        ] {
            refused(slack(json!("acme/slack"), item.clone(), limit));
        }
        call(slack(
            json!("acme/slack"),
            json!("G0EXAMPLE1/1792915200.000200"),
            json!(200),
        ));
        // Each field is needed, and nothing else is taken.
        refused(json!({ "kind": "gmailRead", "inbox": "acme/gmail" }));
        refused(json!({ "kind": "gmailRead", "message": "18c2f0a1b2c3d400" }));
        refused(json!({ "kind": "slackThread", "workspace": "acme/slack", "message": item }));
        refused(json!({ "kind": "slackThread", "workspace": "acme/slack", "limit": 1 }));
        for (field, extra) in [
            ("maxChars", json!(100_000)),
            ("quoted", json!(true)),
            ("cursor", json!("dXNlcjpVMEc5V0ZYTlo=")),
            ("args", json!(["--force"])),
            ("json", json!(false)),
        ] {
            let mut given = gmail(json!("acme/gmail"), json!("18c2f0a1b2c3d400"));
            given[field] = extra.clone();
            refused(given);
            let mut given = slack(json!("acme/slack"), item.clone(), json!(1));
            given[field] = extra;
            refused(given);
        }
    }

    /// Nothing the window sends reaches the Messages calls' words unchecked: each time is a whole number of milliseconds
    /// in 2020 to 2099, `before` after `since`, the limit 1 to 500, the event id the event service's 32 lowercase hex
    /// digits, each item id a Gmail message's or a Slack `<channel>/<ts>`, at most fifty and none twice; and no call
    /// takes a field it does not name.
    #[test]
    fn messages_calls_refuse_bad_numbers_ids_and_extra_fields() {
        for since in [
            json!(0),
            json!(-1),
            json!(1.5),
            json!(1_577_836_799_999u64),
            json!(4_102_444_800_000u64),
            json!(u64::MAX),
            json!("1792886400000"),
            json!("30d"),
            json!(null),
            json!([SINCE_MS]),
            json!({ "ms": SINCE_MS }),
        ] {
            refused(json!({ "kind": "eventsMessagesList", "since": since }));
            refused(json!({ "kind": "activityItems", "since": since }));
            // `before` is optional, so a null one is no option (above); any other of these is refused.
            if !since.is_null() {
                refused(
                    json!({ "kind": "eventsMessagesList", "since": SINCE_MS, "before": since }),
                );
            }
        }
        // The window is always said: the two reads cover the same one.
        refused(json!({ "kind": "eventsMessagesList" }));
        refused(json!({ "kind": "activityItems" }));
        refused(json!({ "kind": "activityItems", "ids": ["18c2f0a1b2c3d4e5"] }));
        // A page ends after the window starts, by a time or by a cursor.
        for before in [
            json!(SINCE_MS),
            json!(SINCE_MS - 1),
            json!(format!("{SINCE_MS}:{EVENT_ID}")),
            json!(format!("{}:{EVENT_ID}", SINCE_MS - 1)),
        ] {
            assert!(
                call(json!({ "kind": "eventsMessagesList", "since": SINCE_MS, "before": before }))
                    .words()
                    .is_err(),
                "before {before}"
            );
        }
        // A cursor is exactly the event service's: whole milliseconds in 2020 to 2099, `:`, and an event id.
        for cursor in [
            format!("{BEFORE_MS}:"),
            format!(":{EVENT_ID}"),
            format!("{BEFORE_MS}:{}", EVENT_ID.to_uppercase()),
            format!("{BEFORE_MS}:{}", &EVENT_ID[1..]),
            format!("{BEFORE_MS}:{EVENT_ID}0"),
            format!("{BEFORE_MS}:{EVENT_ID}:x"),
            format!("{BEFORE_MS}-{EVENT_ID}"),
            format!("{BEFORE_MS} :{EVENT_ID}"),
            format!("-{BEFORE_MS}:{EVENT_ID}"),
            format!("{BEFORE_MS}:{EVENT_ID}\n"),
            format!("{BEFORE_MS}:{EVENT_ID} --limit 5"),
            format!("0{BEFORE_MS}:{EVENT_ID}"),
            format!("4102444800000:{EVENT_ID}"),
            format!("1577836799999:{EVENT_ID}"),
            "next".to_string(),
            String::new(),
        ] {
            refused(json!({ "kind": "eventsMessagesList", "since": SINCE_MS, "before": cursor }));
        }
        for limit in [
            json!(0),
            json!(501),
            json!(-1),
            json!(1.5),
            json!("100"),
            json!([100]),
        ] {
            refused(json!({ "kind": "eventsMessagesList", "since": SINCE_MS, "limit": limit }));
        }
        let long_hex = "a".repeat(33);
        for event in [
            json!(""),
            json!("0123456789abcdef0123456789abcde"),
            json!(long_hex),
            json!("0123456789ABCDEF0123456789ABCDEF"),
            json!("0123456789abcdef0123456789abcdeg"),
            json!("-123456789abcdef0123456789abcdef"),
            json!("0123456789abcdef0123456789abcdef\n"),
            json!(" 0123456789abcdef0123456789abcdef"),
            json!("0123456789abcdef0123456789abcdef --json"),
            json!("qi_01J9Z8QF0000000000000000AB"),
            json!("../0123456789abcdef0123456789ab"),
            json!(7),
            json!(null),
            json!([EVENT_ID]),
            json!({ "id": EVENT_ID }),
        ] {
            refused(json!({ "kind": "eventsMessageShow", "eventId": event }));
        }
        // The event is never left out, and is named `eventId`, nothing else.
        refused(json!({ "kind": "eventsMessageShow" }));
        refused(json!({ "kind": "eventsMessageShow", "id": EVENT_ID }));
        refused(json!({ "kind": "eventsMessageShow", "event": EVENT_ID }));
        let long_id = "a".repeat(129);
        for id in [
            json!(""),
            json!("-18c2f0a1b2c3d4e5"),
            json!("--json"),
            json!("18c2f0a1b2c3d4e5,18c2f0a1b2c3d4e6"),
            json!("18c2 f0a1"),
            json!("18c2f0a1b2c3d4e5\n"),
            json!("18c2f0a1b2c3d4e5\u{202e}"),
            json!("18c2f0a1/../x"),
            json!(long_id),
            json!("C0123ABCD/1792886400"),
            json!("C0123ABCD/1792886400.00010"),
            json!("c0123abcd/1792886400.000100"),
            json!("X0123ABCD/1792886400.000100"),
            json!("C0123ABCD/1792886400.000100/x"),
            json!("C0123ABCD/"),
            json!(7),
            json!(null),
            json!(["18c2f0a1b2c3d4e5"]),
        ] {
            refused(json!({ "kind": "activityItems", "since": SINCE_MS, "ids": [id] }));
        }
        let fifty_one: Vec<String> = (0..51).map(|n| format!("18c2f0a1b2c3{n:04}")).collect();
        for ids in [
            json!([]),
            json!(fifty_one),
            json!(["18c2f0a1b2c3d4e5", "18c2f0a1b2c3d4e5"]),
            json!("18c2f0a1b2c3d4e5"),
            json!("18c2f0a1b2c3d4e5,C0123ABCD/1792886400.000100"),
            json!(7),
        ] {
            refused(json!({ "kind": "activityItems", "since": SINCE_MS, "ids": ids }));
        }
        for (field, value) in [
            ("approval", json!(ID)),
            ("approvalId", json!(ID)),
            ("args", json!(["--all"])),
            ("json", json!(false)),
            ("session", json!(SESSION)),
            ("channel", json!("gmail")),
            ("account", json!("example/gmail")),
            ("cursor", json!("next")),
            ("all", json!(true)),
            ("content", json!(true)),
        ] {
            for base in [
                json!({ "kind": "eventsMessagesList", "since": SINCE_MS }),
                json!({ "kind": "eventsMessageShow", "eventId": EVENT_ID }),
                json!({ "kind": "activityItems", "since": SINCE_MS }),
            ] {
                let mut given = base;
                given[field] = value.clone();
                refused(given);
            }
        }
        refused(json!({ "kind": "eventsMessageShow", "eventId": EVENT_ID, "since": SINCE_MS }));
        refused(json!({ "kind": "eventsMessagesList", "since": SINCE_MS, "eventId": EVENT_ID }));
        refused(
            json!({ "kind": "eventsMessagesList", "since": SINCE_MS, "ids": ["18c2f0a1b2c3d4e5"] }),
        );
        refused(json!({ "kind": "activityItems", "since": SINCE_MS, "before": BEFORE_MS }));
        refused(json!({ "kind": "activityItems", "since": SINCE_MS, "limit": 100 }));
        // What the two services have besides, the app never calls from here.
        for kind in [
            "eventsMessages",
            "eventsMessage",
            "eventsMessagesShow",
            "eventsMessageList",
            "messagesList",
            "messageShow",
            "activityItem",
            "activityItemsAll",
        ] {
            refused(json!({ "kind": kind }));
            refused(json!({ "kind": kind, "since": SINCE_MS }));
            refused(json!({ "kind": kind, "eventId": EVENT_ID }));
        }
        assert_eq!(
            MessagesLimit::try_from(0).expect_err("none").code,
            "APP_REFUSED"
        );
        assert_eq!(
            MessagesLimit::try_from(MESSAGES_LIMIT_MAX)
                .map(u64::from)
                .ok(),
            Some(500)
        );
    }

    /// Today's start is written as core reads an ISO time, in UTC, for any day from 2020 to 2099.
    #[test]
    fn the_start_of_today_is_written_as_an_iso_time() {
        for (seconds, iso) in [
            (1_577_836_800u64, "2020-01-01T00:00:00.000Z"),
            (1_792_886_400, "2026-10-25T00:00:00.000Z"),
            (1_792_882_800, "2026-10-24T23:00:00.000Z"),
            (1_835_440_440, "2028-02-29T12:34:00.000Z"),
            (4_102_444_740, "2099-12-31T23:59:00.000Z"),
        ] {
            let since: ActivitySince =
                serde_json::from_value(json!({ "today": seconds })).expect("a start of today");
            assert_eq!(since.word(), iso, "{seconds}");
            assert_eq!(
                serde_json::to_value(since).expect("json"),
                json!({ "today": seconds })
            );
        }
        assert_eq!(ActivitySince::SevenDays.word(), "7d");
        assert_eq!(ActivitySince::ThirtyDays.word(), "30d");
        assert_eq!(
            serde_json::to_value(ActivitySince::SevenDays).expect("json"),
            json!("7d")
        );
        // Every day of a leap year and its neighbours: the date the window would write, day after day.
        let mut seconds = 1_704_067_200u64; // 2024-01-01
        let mut expected = (2024u64, 1u64, 1u64);
        let lengths = |year: u64| {
            let leap =
                year.is_multiple_of(4) && (!year.is_multiple_of(100) || year.is_multiple_of(400));
            [
                31,
                if leap { 29 } else { 28 },
                31,
                30,
                31,
                30,
                31,
                31,
                30,
                31,
                30,
                31,
            ]
        };
        for _ in 0..(366 + 365 + 365) {
            assert_eq!(civil_date(seconds / 86_400), expected, "{seconds}");
            seconds += 86_400;
            let (year, month, day) = expected;
            expected = if day < lengths(year)[(month - 1) as usize] {
                (year, month, day + 1)
            } else if month < 12 {
                (year, month + 1, 1)
            } else {
                (year + 1, 1, 1)
            };
        }
    }

    /// Workflows' calls whose document rides on stdin (0.36.0): a workflow to check or try, a project, a subscriber, and
    /// what Describe it is asked.
    const WORKFLOW_DOCUMENT_KINDS: [&str; 7] = [
        "eventsRuleCheck",
        "eventsRuleTestFlow",
        "eventsProjectAdd",
        "eventsProjectUpdate",
        "eventsSubscriberAdd",
        "eventsSubscriberUpdate",
        "eventsWorkflowDescribe",
    ];

    /// Every workflow call's kind (0.36.0, plan I7), as the UI names it.
    const WORKFLOW_KINDS: [&str; 20] = [
        "eventsRuleCheck",
        "eventsRuleShowVersion",
        "eventsRuleTestFlow",
        "eventsRunsList",
        "eventsRunShow",
        "eventsRunCancel",
        "eventsProjectsList",
        "eventsProjectShow",
        "eventsProjectAdd",
        "eventsProjectUpdate",
        "eventsProjectRemove",
        "eventsProjectScan",
        "eventsWorkflowDescribe",
        "eventsWorkflowEventsList",
        "eventsSubscribersList",
        "eventsSubscriberAdd",
        "eventsSubscriberUpdate",
        "eventsSubscriberRemove",
        "eventsSubscriberEnable",
        "eventsSubscriberApprove",
    ];

    /// Settings' Agent sessions (native sessions design 2026-11-21 §9.4, §10): `sessions started` takes nothing, `session
    /// stop` a started session's lowercase UUID and nothing else, and Start sessions is on or off, by its kind alone.
    #[test]
    fn native_session_calls_take_only_their_checked_words() {
        for value in [
            json!("0F8FAD5B-D9CB-469F-A165-70867728950E"),
            json!("sess_0f8fad5b-d9cb-469f-a165-70867728950e"),
            json!("0f8fad5b-d9cb-469f-a165-70867728950e --json"),
            json!("../0f8fad5b-d9cb-469f-a165-70867728950e"),
            json!(""),
            json!(null),
        ] {
            refused(json!({ "kind": "eventsSessionStop", "session": value }));
        }
        refused(json!({ "kind": "eventsSessionStop" }));
        refused(json!({ "kind": "eventsSessionsStarted", "session": STARTED_SESSION }));
        refused(json!({ "kind": "integrationSessionsOn", "on": false }));
        refused(json!({ "kind": "integrationSessionsOff", "limits": { "turnsAtOnce": 3 } }));
        for value in [
            json!({ "kind": "eventsSessionsStarted" }),
            json!({ "kind": "eventsSessionStop", "session": STARTED_SESSION }),
            json!({ "kind": "integrationSessionsOn" }),
            json!({ "kind": "integrationSessionsOff" }),
        ] {
            let asked = call(value.clone());
            assert_eq!(asked.needs(), Some(NATIVE_SESSIONS_VERSION), "{value}");
            assert!(!asked.prepares_change(), "{value}");
            assert!(asked.input().is_none(), "{value}");
        }
        assert_eq!(NATIVE_SESSIONS_VERSION, "0.37.0");
    }

    /// Active work's session reads (screens rework design 2026-11-16 §10) take a relay session's checked `sess_` id and
    /// nothing else: no path, no option, no other field; and they need the release that reads sessions.
    #[test]
    fn session_reads_take_a_relay_session_id_and_nothing_else() {
        for session in [
            json!("sess_0F8FAD5B-D9CB-469F-A165-70867728950E"),
            json!("sess_0f8fad5b-d9cb-469f-a165-70867728950"),
            json!("sess_0f8fad5b-d9cb-469f-a165-70867728950e --json"),
            json!("sess_0f8fad5b-d9cb-469f-a165-70867728950e\n"),
            json!("../../v1/relay"),
            json!("-sess_0f8fad5b-d9cb-469f-a165-70867728950e"),
            json!("0f8fad5b-d9cb-469f-a165-70867728950e"),
            json!(""),
            json!(7),
            json!(null),
        ] {
            refused(json!({ "kind": "eventsSessionEvents", "session": session }));
        }
        refused(json!({ "kind": "eventsSessionEvents" }));
        refused(json!({ "kind": "eventsSessionsList", "session": RELAY_SESSION }));
        refused(
            json!({ "kind": "eventsSessionEvents", "session": RELAY_SESSION, "args": ["--all"] }),
        );
        // A transcript is named by the activity session core recorded, never by a path, an id of the agent's or a folder.
        for session in [
            json!("../../.claude/projects/x"),
            json!("/example/home/.claude/projects/-x/0f8b6c2e-4d1a-4b7e-9c3f-2a5d8e1f6b70.jsonl"),
            json!("0f8b6c2e-4d1a-4b7e-9c3f-2a5d8e1f6b70"),
            json!("3F9A1C2E7B4D5A60"),
            json!("3f9a1c2e7b4d5a60 --json"),
            json!(""),
            json!(null),
        ] {
            refused(json!({ "kind": "activityTranscript", "session": session }));
        }
        refused(
            json!({ "kind": "activityTranscript", "session": SESSION, "folder": "/example/home/work" }),
        );
        refused(json!({ "kind": "activityTranscript", "session": SESSION, "path": "/etc/passwd" }));
        for value in [
            json!({ "kind": "eventsSessionsList" }),
            json!({ "kind": "eventsSessionEvents", "session": RELAY_SESSION }),
            json!({ "kind": "activityTranscript", "session": SESSION }),
        ] {
            let read = call(value.clone());
            assert_eq!(read.needs(), Some(SESSION_READS_VERSION), "{value}");
            assert!(!read.prepares_change(), "{value}");
            assert!(read.input().is_none(), "{value}");
        }
    }

    /// The started sessions' calls (native sessions design 2026-11-21 §10) take the UUID Agent Comms picked, a run's
    /// `wfr_` id, a step's id and a closed answer, and nothing else: never a relay's `sess_` id, a path or an option. The
    /// hand-over is no call of the window's at all: only the resume path runs it, before it opens anything.
    #[test]
    fn started_session_calls_take_checked_ids_and_nothing_else() {
        for session in [
            json!(RELAY_SESSION),
            json!("0F8FAD5B-D9CB-469F-A165-70867728950E"),
            json!("0f8fad5b-d9cb-469f-a165-70867728950"),
            json!("0f8fad5b-d9cb-469f-a165-70867728950e --json"),
            json!("../../.claude/projects/x"),
            json!("-0f8fad5b-d9cb-469f-a165-70867728950e"),
            json!(""),
            json!(null),
        ] {
            refused(json!({ "kind": "eventsSessionShow", "session": session }));
            refused(json!({ "kind": "eventsSessionStop", "session": session }));
        }
        refused(json!({ "kind": "eventsSessionsStarted", "session": STARTED_SESSION }));
        refused(
            json!({ "kind": "eventsSessionShow", "session": STARTED_SESSION, "worktree": "/example" }),
        );
        refused(json!({ "kind": "eventsSessionHandOver", "session": STARTED_SESSION }));
        for (answer, run, step) in [
            (json!("keep"), json!(RUN), json!("close")),
            (json!("release"), json!("wfr_ILLEGAL"), json!("close")),
            (json!("drop"), json!(RUN), json!("Close")),
            (json!("drop"), json!(RUN), json!("close --all")),
            (json!("drop"), json!(RUN), json!(null)),
        ] {
            refused(
                json!({ "kind": "eventsSessionSummary", "answer": answer, "runId": run, "stepId": step }),
            );
        }
        for value in [
            json!({ "kind": "eventsSessionsStarted" }),
            json!({ "kind": "eventsSessionShow", "session": STARTED_SESSION }),
            json!({ "kind": "eventsSessionStop", "session": STARTED_SESSION }),
            json!({ "kind": "eventsSessionSummary", "answer": "drop", "runId": RUN, "stepId": "close" }),
        ] {
            let read = call(value.clone());
            assert_eq!(read.needs(), Some(NATIVE_SESSIONS_VERSION), "{value}");
            assert!(!read.prepares_change(), "{value}");
            assert!(read.input().is_none(), "{value}");
        }
        let hand_over = session_hand_over(
            &ClaudeSessionId::try_from(STARTED_SESSION.to_string()).expect("an id"),
        );
        assert_eq!(hand_over.words, ["session", "hand-over", STARTED_SESSION]);
        assert_eq!(hand_over.product, Product::EventsDaemon);
    }

    /// Nothing the window sends reaches a workflow call's words unchecked (0.36.0, plan I7): a run id is `wfr_` and 26
    /// lowercase letters of Crockford's, a project's id has no `/`, a step is lowercase, an outcome a word, a scan's
    /// roots whole folders, a state and a provider closed words; and no call takes a field it does not name.
    #[test]
    fn workflow_calls_refuse_bad_ids() {
        for run in [
            json!("wfr_0123456789abcdefghjkmnpqr"),
            json!("WFR_0123456789abcdefghjkmnpqrs"),
            json!("wfr_0123456789ABCDEFGHJKMNPQRS"),
            json!("wfr_0123456789abcdefghijkmnpqr"),
            json!("run_0123456789abcdefghjkmnpqrs"),
            json!("wfr_0123456789abcdefghjkmnpqrs --interrupt"),
            json!("-wfr_0123456789abcdefghjkmnpq"),
            json!(""),
            json!(7),
            json!(null),
        ] {
            refused(json!({ "kind": "eventsRunShow", "runId": run }));
            refused(json!({ "kind": "eventsRunCancel", "runId": run, "interrupt": false }));
        }
        refused(json!({ "kind": "eventsRunCancel", "runId": RUN }));
        refused(json!({ "kind": "eventsRunCancel", "runId": RUN, "interrupt": "yes" }));
        for project in [
            "acme/site",
            "../acme",
            "Acme",
            "acme_site",
            "--json",
            "-acme",
            "",
            "acme site",
        ] {
            refused(json!({ "kind": "eventsProjectShow", "projectId": project }));
            refused(json!({ "kind": "eventsProjectRemove", "projectId": project }));
            refused(
                json!({ "kind": "eventsProjectAdd", "document": { "projectId": project, "name": "acme" } }),
            );
        }
        refused(json!({ "kind": "eventsProjectShow", "projectId": "p".repeat(65) }));
        for (step, outcome) in [
            ("Run", "busy"),
            ("2find", "busy"),
            ("find_1", "busy"),
            ("find=busy", "busy"),
            ("find", "Busy"),
            ("find", "busy2"),
            ("find", "busy idle"),
            ("find", "--json"),
            ("find", ""),
            ("", "busy"),
        ] {
            refused(json!({
                "kind": "eventsRuleTestFlow",
                "document": RULE_DOCUMENT.clone(),
                "example": "gmail.message.received@1:0",
                "outcomes": { step: outcome }
            }));
        }
        let too_many: serde_json::Map<String, serde_json::Value> = (0..=STEP_OUTCOMES_MAX)
            .map(|n| (format!("s{n}"), json!("yes")))
            .collect();
        refused(json!({
            "kind": "eventsRuleTestFlow",
            "document": RULE_DOCUMENT.clone(),
            "example": "gmail.message.received@1:0",
            "outcomes": too_many
        }));
        for example in [
            "gmail.message.received",
            "gmail@1:0",
            "gmail.message.received@0:0",
            "gmail.message.received@1:0 --json",
            "-gmail.message.received@1:0",
        ] {
            refused(json!({
                "kind": "eventsRuleTestFlow",
                "document": RULE_DOCUMENT.clone(),
                "example": example,
                "outcomes": {}
            }));
        }
        refused(
            json!({ "kind": "eventsRuleTestFlow", "document": RULE_DOCUMENT.clone(), "example": "gmail.message.received@1:0" }),
        );
        for state in ["paused", "Running", "all", "", "--json"] {
            refused(json!({ "kind": "eventsRunsList", "state": state }));
        }
        for rule in ["-rule", "rule 1", "rule/1", ""] {
            refused(json!({ "kind": "eventsRunsList", "ruleId": rule }));
        }
        refused(json!({ "kind": "eventsRunsList", "workflow": "client-asks" }));
        for roots in [
            json!(["~/work"]),
            json!(["work"]),
            json!(["/example/home/work/"]),
            json!(["/example/home/../work"]),
            json!(["/"]),
            json!(["--json"]),
            json!(["/example/home/work", "/example/home/work"]),
            json!("/example/home/work"),
            json!((0..=SCAN_ROOTS_MAX)
                .map(|n| format!("/example/home/{n}"))
                .collect::<Vec<_>>()),
        ] {
            refused(json!({ "kind": "eventsProjectScan", "roots": roots }));
        }
        refused(json!({ "kind": "eventsProjectScan" }));
        for provider in ["claude", "typesafe", "OpenRouter", "", "--json"] {
            refused(json!({
                "kind": "eventsWorkflowDescribe",
                "request": DESCRIBE_REQUEST.clone(),
                "provider": provider
            }));
        }
        refused(json!({ "kind": "eventsWorkflowDescribe", "request": DESCRIBE_REQUEST.clone() }));
        refused(json!({
            "kind": "eventsWorkflowDescribe",
            "request": { "words": "x".repeat(4001) },
            "provider": "claude-cli"
        }));
        for subscriber in ["-sub", "sub 1", "sub/1", "", "--json"] {
            refused(json!({ "kind": "eventsSubscriberRemove", "subscriberId": subscriber }));
            refused(
                json!({ "kind": "eventsSubscriberEnable", "subscriberId": subscriber, "version": 1 }),
            );
        }
        for version in [
            json!(0),
            json!(-1),
            json!(1.5),
            json!("2"),
            json!(1_000_001),
        ] {
            refused(json!({
                "kind": "eventsSubscriberEnable",
                "subscriberId": "events-dashboard",
                "version": version.clone()
            }));
            refused(
                json!({ "kind": "eventsRuleShowVersion", "ruleId": "client-asks", "version": version }),
            );
        }
        refused(json!({ "kind": "eventsRuleShowVersion", "ruleId": "client-asks" }));
        refused(json!({ "kind": "eventsSubscriberApprove", "approvalId": ID }));
        refused(
            json!({ "kind": "eventsSubscriberApprove", "approvalId": ID, "digest": DIGEST.to_uppercase() }),
        );
        refused(json!({
            "kind": "eventsSubscriberApprove",
            "approvalId": ID,
            "digest": DIGEST,
            "challenge": "fake-challenge"
        }));
        for kind in ["eventsSubscriberAdd", "eventsSubscriberUpdate"] {
            refused(
                json!({ "kind": kind, "document": { "subscriberId": "events-dashboard", "version": 1, "kind": "websocket" } }),
            );
            refused(
                json!({ "kind": kind, "document": SUBSCRIBER_DOCUMENT.clone(), "token": "fake-token" }),
            );
            refused(
                json!({ "kind": kind, "document": SUBSCRIBER_DOCUMENT.clone(), "secret": "fake-secret" }),
            );
        }
        // Each takes exactly its fields: an extra one, an option or an approval beside them is refused.
        for (_, value) in samples() {
            let kind = value["kind"].as_str().unwrap_or("");
            if !WORKFLOW_KINDS.contains(&kind) {
                continue;
            }
            for (field, extra) in [
                ("args", json!(["--force"])),
                ("json", json!(false)),
                ("approval", json!(ID)),
                ("words", json!(["--all"])),
            ] {
                let mut given = value.clone();
                given[field] = extra;
                refused(given);
            }
        }
        // A token, a signing secret or a secret URL is never a call's: each is made at the terminal.
        for kind in [
            "eventsSubscriberTokenCreate",
            "eventsSubscriberTokenRotate",
            "eventsSubscriberSecretCreate",
            "eventsSubscriberUrlSet",
            "eventsRuleTestRetained",
            "eventsRunsCancelAll",
        ] {
            refused(json!({ "kind": kind }));
            refused(json!({ "kind": kind, "subscriberId": "events-dashboard", "version": 1 }));
        }
    }

    /// Workflows' documents (0.36.0, plan I7) ride on stdin, as compact JSON, and never in argv: no word of a workflow,
    /// a project, a subscriber or a description is a word of the command.
    #[test]
    fn workflow_documents_ride_on_stdin() {
        for (value, document) in [
            (
                json!({ "kind": "eventsRuleCheck", "document": RULE_DOCUMENT.clone() }),
                RULE_DOCUMENT.clone(),
            ),
            (
                json!({
                    "kind": "eventsRuleTestFlow",
                    "document": RULE_DOCUMENT.clone(),
                    "example": "gmail.message.received@1:0",
                    "outcomes": { "find": "busy" }
                }),
                RULE_DOCUMENT.clone(),
            ),
            (
                json!({ "kind": "eventsProjectAdd", "document": PROJECT_DOCUMENT.clone() }),
                PROJECT_DOCUMENT.clone(),
            ),
            (
                json!({ "kind": "eventsProjectUpdate", "document": PROJECT_DOCUMENT.clone() }),
                PROJECT_DOCUMENT.clone(),
            ),
            (
                json!({ "kind": "eventsSubscriberAdd", "document": SUBSCRIBER_DOCUMENT.clone() }),
                SUBSCRIBER_DOCUMENT.clone(),
            ),
            (
                json!({ "kind": "eventsSubscriberUpdate", "document": SUBSCRIBER_DOCUMENT.clone() }),
                SUBSCRIBER_DOCUMENT.clone(),
            ),
            (
                json!({
                    "kind": "eventsWorkflowDescribe",
                    "request": DESCRIBE_REQUEST.clone(),
                    "provider": "openrouter"
                }),
                DESCRIBE_REQUEST.clone(),
            ),
        ] {
            let sample = call(value.clone());
            let input = sample.input().expect("a document on stdin");
            assert_eq!(
                serde_json::from_slice::<serde_json::Value>(&input).expect("json"),
                document,
                "{value}"
            );
            assert!(!input.contains(&b'\n'), "{value}: compact JSON, one line");
            let words = sample.words().expect("words").words;
            // `-` reads the document from stdin; Describe it reads its request there with no `-`.
            assert_eq!(
                words.iter().any(|word| word == "-"),
                value["kind"] != "eventsWorkflowDescribe",
                "{value}"
            );
            for word in &words {
                for marker in [
                    "invoice",
                    "acme.example",
                    "Acme site",
                    "/example/home/work/acme-site",
                    "localhost",
                    "client asks",
                    "Linear team",
                ] {
                    assert!(!word.contains(marker), "{value}: {word} names {marker}");
                }
            }
        }
        // The rest read no stdin: an id, a closed word or a version is their whole argument.
        let mut readers = 0;
        for (sample, value) in samples() {
            let kind = value["kind"].as_str().unwrap_or("");
            if !WORKFLOW_KINDS.contains(&kind) {
                continue;
            }
            if sample.input().is_some() {
                readers += 1;
                assert!(WORKFLOW_DOCUMENT_KINDS.contains(&kind), "{value}");
            }
        }
        // Nine, and the project's and the subscriber's add that say their workspace (0.37.0).
        assert_eq!(readers, 11);
        assert!(call(json!({ "kind": "eventsSubscribersList" }))
            .input()
            .is_none());
    }

    /// No workflow call prepares a change the terminal opens (0.36.0): none is in `prepares_change`. A subscription is
    /// prepared by the event service and answered by the person's press, as a rule's activation is; a run's cancel, a
    /// project's or a subscriber's removal is a tightening the app applies itself.
    #[test]
    fn no_workflow_call_prepares_a_change() {
        let mut seen = std::collections::BTreeSet::new();
        for (sample, value) in samples() {
            let kind = value["kind"].as_str().unwrap_or("").to_string();
            if !WORKFLOW_KINDS.contains(&kind.as_str()) {
                continue;
            }
            assert!(!sample.prepares_change(), "{value}");
            seen.insert(kind);
        }
        assert_eq!(
            seen.len(),
            WORKFLOW_KINDS.len(),
            "every workflow kind has a sample"
        );
    }

    /// Every workflow call needs the release that ships workflows (0.36.0), a pull request's build of it included.
    #[test]
    fn workflow_calls_need_the_release_that_ships_workflows() {
        for (sample, value) in samples() {
            let kind = value["kind"].as_str().unwrap_or("");
            if WORKFLOW_KINDS.contains(&kind) {
                // Naming the workspace an add belongs to is what only a release with workspaces reads (WS19).
                let expected = if value.get("tenant").is_some() {
                    TENANTS_VERSION
                } else {
                    WORKFLOWS_VERSION
                };
                assert_eq!(sample.needs(), Some(expected), "{value}");
            }
        }
        assert_eq!(WORKFLOWS_VERSION, "0.36.0");
        assert!(!crate::version::at_least("0.35.0", WORKFLOWS_VERSION));
        assert!(!crate::version::at_least("0.35.9", WORKFLOWS_VERSION));
        assert!(crate::version::at_least("0.36.0", WORKFLOWS_VERSION));
        assert!(crate::version::at_least(
            "0.36.0-feat-0.36-workflows",
            WORKFLOWS_VERSION
        ));
        let states: Vec<&str> = RunState::ALL.iter().map(|state| state.word()).collect();
        assert_eq!(
            states,
            [
                "held",
                "running",
                "waiting",
                "done",
                "failed",
                "cancelled",
                "expired"
            ]
        );
        for state in RunState::ALL {
            assert_eq!(
                serde_json::to_value(state).expect("json"),
                json!(state.word())
            );
        }
        let actions: Vec<&str> = SecretAction::ALL
            .iter()
            .map(|action| action.word())
            .collect();
        assert_eq!(actions, ["create", "rotate"]);
    }

    /// The workspaces design's project calls (0.37.0, WS24, WS33, WS38): what a folder is to a workspace, what uses a
    /// project, and moving one. A folder is one closed word, its spaces, brackets and accents whole (Review Focus 2), so
    /// nothing the person typed becomes a second word of the command.
    #[test]
    fn project_folder_takes_a_path_with_spaces() {
        let path = "/example/home/work/acme site [1] é";
        let built = call(json!({ "kind": "eventsProjectFolder", "path": path, "tenant": "acme" }))
            .words()
            .expect("words");
        assert_eq!(
            built.words,
            ["project", "folder", path, "--workspace", "acme"]
        );
        assert_eq!(built.product, Product::EventsDaemon);
        assert_eq!(built.shape, Shape::Bare);
        assert!(built.pins);
        for bad in [
            "~/work/acme",
            "work/acme",
            "/example/../acme",
            "/example/./acme",
            "/example//acme",
            "/example/acme/",
            "--json",
            "",
            "/example/acme\nsite",
            "/example/\u{202e}acme",
        ] {
            refused(json!({ "kind": "eventsProjectFolder", "path": bad, "tenant": "acme" }));
            refused(json!({ "kind": "integrationAllowFolder", "folder": bad }));
        }
        refused(
            json!({ "kind": "eventsProjectFolder", "path": "/example/acme", "tenant": "ACME" }),
        );
        refused(json!({ "kind": "eventsProjectFolder", "path": "/example/acme" }));
        refused(
            json!({ "kind": "eventsProjectFolder", "path": "/example/acme", "tenant": "acme", "repo": "x" }),
        );
    }

    #[test]
    fn project_uses_and_move_build_the_event_services_words() {
        assert_eq!(
            call(json!({ "kind": "eventsProjectUses", "projectId": "acme-site" }))
                .words()
                .expect("words")
                .words,
            ["project", "uses", "acme-site"]
        );
        // Moving names the project alone on stdin, as `project update --workspace` takes it, and the workspace in argv.
        let moving = call(
            json!({ "kind": "eventsProjectMove", "projectId": "acme-site", "tenant": "northwind" }),
        );
        assert_eq!(
            moving.words().expect("words").words,
            ["project", "update", "-", "--workspace", "northwind"]
        );
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&moving.input().expect("stdin"))
                .expect("json"),
            json!({ "projectId": "acme-site" })
        );
        for project in ["acme/site", "Acme", "--json", ""] {
            refused(json!({ "kind": "eventsProjectUses", "projectId": project }));
            refused(json!({ "kind": "eventsProjectMove", "projectId": project, "tenant": "acme" }));
        }
        refused(json!({ "kind": "eventsProjectMove", "projectId": "acme-site" }));
    }

    /// Adding a project, a target or a subscriber says its workspace (WS19, §12): left out, the event service takes the
    /// only one there is, and an older one, which has no workspaces, is asked nothing new.
    #[test]
    fn adds_name_their_workspace_when_the_app_knows_it() {
        for (kind, document, verb) in [
            (
                "eventsProjectAdd",
                PROJECT_DOCUMENT.clone(),
                ["project", "add", "-"],
            ),
            (
                "eventsTargetAdd",
                TARGET_DOCUMENT.clone(),
                ["target", "add", "-"],
            ),
            (
                "eventsSubscriberAdd",
                SUBSCRIBER_DOCUMENT.clone(),
                ["subscriber", "add", "-"],
            ),
        ] {
            let named =
                call(json!({ "kind": kind, "document": document.clone(), "tenant": "acme" }));
            let mut expected: Vec<&str> = verb.to_vec();
            expected.extend(["--workspace", "acme"]);
            assert_eq!(named.words().expect("words").words, expected, "{kind}");
            assert_eq!(named.needs(), Some(TENANTS_VERSION), "{kind}");
            assert_eq!(
                serde_json::from_slice::<serde_json::Value>(&named.input().expect("stdin"))
                    .expect("json"),
                document,
                "{kind}"
            );
            let plain = call(json!({ "kind": kind, "document": document.clone() }));
            assert_eq!(plain.words().expect("words").words, verb, "{kind}");
            refused(json!({ "kind": kind, "document": document.clone(), "tenant": "Acme" }));
            refused(json!({ "kind": kind, "document": document.clone(), "tenant": "--json" }));
        }
    }

    /// Allow this folder (WS38): the person's list of folders a session may work in gains one, as Settings' own does.
    #[test]
    fn allow_folder_builds_its_words_and_needs_a_release_with_workspaces() {
        let folder = "/example/home/work/acme (old) site";
        let allowing = call(json!({ "kind": "integrationAllowFolder", "folder": folder }));
        assert_eq!(
            allowing.words().expect("words").words,
            [
                "integration",
                "set",
                "agent-sessions",
                "--allow-folder",
                folder
            ]
        );
        assert!(allowing.input().is_none());
        // Claude Stream's ticket (§7.2): fixed words, nothing from the window.
        let ticket = call(json!({ "kind": "integrationFoldersTicket" }));
        assert_eq!(
            ticket.words().expect("words").words,
            ["integration", "folders-ticket", "agent-sessions"]
        );
        assert!(ticket.input().is_none());
        assert_eq!(ticket.needs(), Some(TENANTS_VERSION));
        assert!(!ticket.prepares_change());
        refused(json!({ "kind": "integrationFoldersTicket", "integration": "linear" }));
        refused(json!({ "kind": "integrationFoldersTicket", "folders": ["/example/home/work"] }));
        for value in [
            json!({ "kind": "integrationAllowFolder", "folder": folder }),
            json!({ "kind": "eventsProjectFolder", "path": folder, "tenant": "acme" }),
            json!({ "kind": "eventsProjectUses", "projectId": "acme-site" }),
            json!({ "kind": "eventsProjectMove", "projectId": "acme-site", "tenant": "acme" }),
        ] {
            assert_eq!(
                call(value.clone()).needs(),
                Some(TENANTS_VERSION),
                "{value}"
            );
            assert!(!call(value.clone()).prepares_change(), "{value}");
        }
    }
}
