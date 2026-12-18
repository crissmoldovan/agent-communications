//! Workspaces (0.37.0, design 2026-11-06-workspaces §12): core's `workspace …` and `workspaces list`, word for word. A
//! person reads *workspace*; code says tenant (WS16), since `workspace` already means a Slack team and a Linear one.
//!
//! Reading asks nobody. Adding an empty workspace and removing one nothing belongs to apply at once, as an empty
//! workspace reaches nothing. Moving this Mac over and naming a workspace are the person's: core refuses them to an MCP
//! server's process and an agent's shell, and the app runs as the person (`runner::command_for` clears the environment).
//!
//! Every value is checked here before a word is built: a workspace's word, and a label as plain text no longer than core
//! keeps one.
//!
//! Profiles in the app (design §11, WS37), core's `org …`: the app passes a profile's path and never holds its contents,
//! because the file holds a client secret. So a path is one closed word (`ProfilePath`), spaces, brackets and accents
//! whole. Reading asks nobody. Adding a profile, reading a changed one and removing one are prepared, and approved by the
//! person's press in the app with `appApproval`, only for the approval the app prepared for that very change; where
//! nothing attests the app, in Terminal. A repair applies at once, with its file there; from the private copy, it is
//! prepared and approved too.
//!
//! AI accounts and jobs (design §9, WS27, WS28): the events service's `ai …`, and core's `workspace jobs`. What an account
//! or a job may be is closed here, as it is in core's `AI_ACCOUNTS`, `JOB_CHOICES` and the routes table; a test holds the
//! list against core's. Laya is left out, as it is hidden while it is dormant.
//!
//! Accounts named by who they are (design 2026-11-10-account-names §4), core's `account name` and `account names`: the
//! name the person gives an account on their own screens, kept with the identity it was given for. Reading asks nobody;
//! naming applies at once, and is the person's alone, as a workspace's label is (A4). A kind takes only its own ids.

use crate::allowlist::{ApprovalId, Call, Shape, Words};
use crate::grammar;
use crate::ipc::AppError;
use crate::launchers::Product;
use serde::{Deserialize, Serialize};
use std::time::Duration;

/// The first core with workspaces (0.37.0). An older one shows no switcher, and the Workspace page says to update.
pub const TENANTS_VERSION: &str = "0.37.0";

/// The most characters a label has: core cuts one to this as it reads it (`tenants.ts`, `LABEL_MAX`).
pub const TENANT_LABEL_MAX: usize = 80;

/// How long a workspace read or change may take: each reads or writes one local file.
const TIMEOUT: Duration = Duration::from_secs(30);

/// How long a profile's change may take: it may ask the keychain, and the person may be slow to answer it.
const ORG_CHANGE_TIMEOUT: Duration = Duration::from_secs(120);

/// How long `ai list --check` may take. It asks each subscription's program in turn, up to 15 seconds each, and then the
/// local model server, up to 2.5 seconds: 32.5 seconds with nothing wrong, and its own start on top, on a Mac that may be
/// short of time. It is this call's own, so another call's reason can't shorten it. Nothing waits on it: the screens read
/// the plain list meanwhile, and a row without an answer says Checking….
const AI_CHECK_TIMEOUT: Duration = Duration::from_secs(120);

macro_rules! tenant_word {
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

        impl TryFrom<&str> for $name {
            type Error = AppError;

            fn try_from(value: &str) -> Result<Self, Self::Error> {
                Self::try_from(value.to_string())
            }
        }

        impl From<$name> for String {
            fn from(value: $name) -> String {
                value.0
            }
        }
    };
}

/// Plain text, no longer than core keeps a label.
fn label(value: &str) -> bool {
    grammar::plain(value) && value.chars().count() <= TENANT_LABEL_MAX
}

tenant_word!(
    /// A workspace's word, as core's `ORGANISATION_PATTERN` holds it: an account name's first half, never a word Windows
    /// reserves.
    TenantWord,
    grammar::tenant_word,
    "a workspace's word"
);
tenant_word!(
    /// What a workspace is called: plain text of at most 80 characters, which core makes safe to show as it reads it.
    TenantLabel,
    label,
    "a workspace's label"
);

/// The most characters a name shown for an account has (design 2026-11-10-account-names §4).
pub const ACCOUNT_LABEL_MAX: usize = 60;

/// What the person calls an account on their own screens: plain text of 1 to 60 characters, with no space at either
/// end, as core keeps one. It never starts with `-`, so it is never read as an option.
fn account_label(value: &str) -> bool {
    grammar::plain(value) && value.trim() == value && value.chars().count() <= ACCOUNT_LABEL_MAX
}

/// Who an account is, as the app read it when the person named it (an email, a domain, a Slack workspace and name):
/// plain text with no space at either end. Core keeps the name for that identity only (A3).
fn account_identity(value: &str) -> bool {
    grammar::plain(value) && value.trim() == value
}

/// An account by its name for agents: a mail, Slack, Resend or WhatsApp account's name, a Linear connection's id, or
/// an AI account's word. Which of them a kind takes is checked as the words are built.
fn named_account_id(value: &str) -> bool {
    grammar::account_name(value)
        || linear_connection_id(value)
        || AiAccount::ALL.iter().any(|account| account.word() == value)
}

tenant_word!(
    /// The name the person gives an account, shown on their screens only.
    AccountLabel,
    account_label,
    "a name for an account"
);
tenant_word!(
    /// The identity a shown name was given for.
    AccountIdentity,
    account_identity,
    "an account's identity"
);
tenant_word!(
    /// An account core keeps a shown name for, by its name for agents.
    NamedAccountId,
    named_account_id,
    "an account"
);

/// The kinds of account core keeps a shown name for (§4's `kind`). Closed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NamedAccountKind {
    Gmail,
    Slack,
    Resend,
    Whatsapp,
    Linear,
    Ai,
}

impl NamedAccountKind {
    /// The kind as `account name` takes it.
    fn word(self) -> &'static str {
        match self {
            NamedAccountKind::Gmail => "gmail",
            NamedAccountKind::Slack => "slack",
            NamedAccountKind::Resend => "resend",
            NamedAccountKind::Whatsapp => "whatsapp",
            NamedAccountKind::Linear => "linear",
            NamedAccountKind::Ai => "ai",
        }
    }

    /// Whether an account of this kind can be called `id`: a channel's account by its name, Linear by a connection's
    /// id, and AI by one of the AI accounts' words.
    fn takes(self, id: &NamedAccountId) -> bool {
        let id = id.as_str();
        match self {
            NamedAccountKind::Linear => linear_connection_id(id),
            NamedAccountKind::Ai => AiAccount::ALL.iter().any(|account| account.word() == id),
            _ => grammar::account_name(id),
        }
    }
}

/// A path the app may name to core: a whole absolute path, with no `.` or `..` step, and plain text.
fn profile_path(value: &str) -> bool {
    grammar::plain(value) && crate::rule_editor::whole_folder(value)
}

tenant_word!(
    /// A profile's file, as Choose file… and the drop window give it: absolute and whole, so a person's own spaces,
    /// brackets and accents pass as one word, and core checks it is a profile.
    ProfilePath,
    profile_path,
    "a profile's path"
);
tenant_word!(
    /// A folder, as a step names it, Choose folder… gives it or the person types it (workspaces design WS33, WS38):
    /// absolute and whole, one word whatever its spaces, brackets and accents, and the event service reads the rest.
    FolderPath,
    profile_path,
    "a folder's path"
);

/// An AI account the app names: core's `AI_ACCOUNTS`, less Laya, which is hidden while dormant. Closed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AiAccount {
    Claude,
    Codex,
    Typesafe,
    Openrouter,
    Vercel,
    Openai,
    Anthropic,
    Ollama,
}

impl AiAccount {
    pub const ALL: [AiAccount; 8] = [
        AiAccount::Claude,
        AiAccount::Codex,
        AiAccount::Typesafe,
        AiAccount::Openrouter,
        AiAccount::Vercel,
        AiAccount::Openai,
        AiAccount::Anthropic,
        AiAccount::Ollama,
    ];

    /// The account as `ai …` names it.
    pub fn word(self) -> &'static str {
        match self {
            AiAccount::Claude => "claude",
            AiAccount::Codex => "codex",
            AiAccount::Typesafe => "typesafe",
            AiAccount::Openrouter => "openrouter",
            AiAccount::Vercel => "vercel",
            AiAccount::Openai => "openai",
            AiAccount::Anthropic => "anthropic",
            AiAccount::Ollama => "ollama",
        }
    }
}

/// A subscription the person signs in to with its own program (board `AiAccounts`'s Sign in…): Claude's or Codex's.
/// Closed: no other AI account has a program of its own, and nothing else names one.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Subscription {
    Claude,
    Codex,
}

impl Subscription {
    pub const ALL: [Subscription; 2] = [Subscription::Claude, Subscription::Codex];

    /// The program's file name, as the status check looks it up (`subscriptionSignedIn`).
    pub fn program(self) -> &'static str {
        match self {
            Subscription::Claude => "claude",
            Subscription::Codex => "codex",
        }
    }

    /// The program's own sign-in, from its `--help`: `claude auth login`, whose default is the Claude subscription,
    /// and `codex login`, which signs in with ChatGPT in the browser. Fixed words: nothing is added to them.
    pub fn sign_in(self) -> &'static [&'static str] {
        match self {
            Subscription::Claude => &["auth", "login"],
            Subscription::Codex => &["login"],
        }
    }

    /// What the person calls it.
    pub fn name(self) -> &'static str {
        match self {
            Subscription::Claude => "Claude",
            Subscription::Codex => "Codex",
        }
    }

    /// The variable that moves where the program keeps its sign-in: Claude Code's `CLAUDE_CONFIG_DIR`, Codex's
    /// `CODEX_HOME`. The check never has it (`runner::child_env`), so the sign-in clears it too (`sign_in_words`).
    pub fn folder_variable(self) -> &'static str {
        match self {
            Subscription::Claude => "CLAUDE_CONFIG_DIR",
            Subscription::Codex => "CODEX_HOME",
        }
    }
}

/// The one word that means every workspace, those added later too.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum EveryWorkspace {
    All,
}

/// Where a change to an AI account applies: `"all"`, or the workspaces named, each once.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum AiWhere {
    All(EveryWorkspace),
    Only(TenantWords),
}

/// One workspace or more, each once, and no more than a person's Mac would hold.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "Vec<TenantWord>", into = "Vec<TenantWord>")]
pub struct TenantWords(Vec<TenantWord>);

/// The most workspaces one change names: far past any Mac's, and short of what a command line holds.
const TENANT_WORDS_MAX: usize = 64;

impl TryFrom<Vec<TenantWord>> for TenantWords {
    type Error = String;

    fn try_from(list: Vec<TenantWord>) -> Result<Self, String> {
        if list.is_empty() || list.len() > TENANT_WORDS_MAX {
            return Err("name one workspace or more, or all of them".into());
        }
        let distinct: std::collections::BTreeSet<&str> =
            list.iter().map(TenantWord::as_str).collect();
        if distinct.len() != list.len() {
            return Err("name each workspace once".into());
        }
        Ok(TenantWords(list))
    }
}

impl From<TenantWords> for Vec<TenantWord> {
    fn from(list: TenantWords) -> Self {
        list.0
    }
}

impl AiWhere {
    /// The words saying where: `--all`, or `--workspace` and each word.
    fn words(&self) -> Vec<String> {
        match self {
            AiWhere::All(_) => vec!["--all".to_string()],
            AiWhere::Only(list) => std::iter::once("--workspace".to_string())
                .chain(list.0.iter().map(|word| word.as_str().to_string()))
                .collect(),
        }
    }
}

/// Every judge route the event service offers, by id: core's `JUDGE_ROUTE_IDS`, word for word, which a test holds here
/// and `ai-accounts-domain.test.ts` holds to the routes table — the hosted routes, the person's own subscriptions'
/// (owner decision 2026-11-18), then this Mac's, a model server on this Mac. Closed: an id that only ends with an
/// account's word, such as `not-a-route-at-all-openrouter`, is no route.
const JUDGE_ROUTE_IDS: [&str; 12] = [
    "jev-1.13-typesafe",
    "jev-1.14-typesafe",
    "jev-1.14-openrouter",
    "jev-1.14-vercel",
    "decider-1.2-vercel",
    "decider-flash-1.2-vercel",
    "solar-decide-openrouter",
    "gpt-6-luna-openai",
    "gpt-6-luna-openrouter",
    "subscription-claude",
    "subscription-codex",
    "this-mac-ollama",
];

/// The three jobs a workspace chooses for (WS28). Closed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TenantJob {
    Judging,
    Describe,
    Analyse,
}

impl TenantJob {
    fn word(self) -> &'static str {
        match self {
            TenantJob::Judging => "judging",
            TenantJob::Describe => "describe",
            TenantJob::Analyse => "analyse",
        }
    }

    /// Whether this job can use `value`: judging a route of `JUDGE_ROUTE_IDS`, whose id ends with its key's account, a
    /// subscription's or the local model server's, as core's `judgeRouteAccount` reads it; and the two the person asks of
    /// a model one of a short list, as core's `JOB_CHOICES`.
    fn takes(self, value: &JobChoice) -> bool {
        let value = value.as_str();
        match self {
            TenantJob::Judging => {
                JUDGE_ROUTE_IDS.contains(&value)
                    && value.rsplit_once('-').is_some_and(|(_, account)| {
                        matches!(
                            account,
                            "typesafe"
                                | "openrouter"
                                | "vercel"
                                | "openai"
                                | "anthropic"
                                | "claude"
                                | "codex"
                                | "ollama"
                        )
                    })
            }
            TenantJob::Describe => matches!(value, "claude" | "openrouter" | "anthropic"),
            // The person's own signed-in Claude or Codex too, as judging (owner decision 2026-11-18).
            TenantJob::Analyse => matches!(value, "claude" | "codex" | "openrouter" | "anthropic"),
        }
    }
}

/// What a job's value may be at all: a judge route of `JUDGE_ROUTE_IDS`, or a provider's closed word. `none` is said by
/// leaving it out.
fn job_choice(value: &str) -> bool {
    value != "none"
        && (JUDGE_ROUTE_IDS.contains(&value)
            || matches!(value, "claude" | "codex" | "openrouter" | "anthropic"))
}

tenant_word!(
    /// What a job runs on, one word: a known judge route's id, or a provider's word.
    JobChoice,
    job_choice,
    "what a job can use"
);

/// A Linear connection's id, as the event service makes one: `lnc_` and 16 characters.
fn linear_connection_id(value: &str) -> bool {
    value.strip_prefix("lnc_").is_some_and(|rest| {
        rest.len() == 16
            && rest
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
    })
}

/// What a connection is called: plain text of at most 80 characters, as the event service keeps one.
fn linear_connection_name(value: &str) -> bool {
    grammar::plain(value) && value.chars().count() <= LINEAR_CONNECTION_NAME_MAX
}

/// The most characters a Linear connection's name has (`linear-connections.ts`, `LINEAR_CONNECTION_NAME_MAX`).
const LINEAR_CONNECTION_NAME_MAX: usize = 80;

tenant_word!(
    /// A Linear connection, by its id.
    LinearConnectionId,
    linear_connection_id,
    "a Linear connection's id"
);
tenant_word!(
    /// What a Linear connection is called.
    LinearConnectionName,
    linear_connection_name,
    "a Linear connection's name"
);

/// A Linear team's id: a lowercase UUID, as Linear gives one.
fn linear_team_id(value: &str) -> bool {
    value.len() == 36
        && value.bytes().enumerate().all(|(index, byte)| {
            if [8, 13, 18, 23].contains(&index) {
                byte == b'-'
            } else {
                byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)
            }
        })
}

tenant_word!(
    /// A Linear team, by its id.
    LinearTeamId,
    linear_team_id,
    "a Linear team's id"
);

/// An approval's flow with the organisation's Linear app, as the event service names one (Linear app connect design D2):
/// `lfl_` and 16 letters or digits (base32).
fn linear_flow_id(value: &str) -> bool {
    value.strip_prefix("lfl_").is_some_and(|rest| {
        rest.len() == 16 && rest.bytes().all(|byte| byte.is_ascii_alphanumeric())
    })
}

tenant_word!(
    /// A Linear approval's flow, by its id.
    LinearFlowId,
    linear_flow_id,
    "a Linear approval's flow"
);

tenant_word!(
    /// A Linear user, by its id: who "assign to me" means on an app connection (design D6). A UUID, as Linear gives one.
    LinearUserId,
    linear_team_id,
    "a Linear user's id"
);

/// How long the app waits for an approval to come back from the browser: the flow's ten minutes, and the exchange and
/// the reads after it (design D2).
pub const LINEAR_CONNECT_WAIT_TIMEOUT: Duration = Duration::from_secs(11 * 60);

/// The most teams one change names: past any Linear workspace a person keeps, and short of what a command line holds.
const LINEAR_TEAMS_MAX: usize = 256;

/// Teams, each once. None is a list too: every team taken out of a connection.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "Vec<LinearTeamId>", into = "Vec<LinearTeamId>")]
pub struct LinearTeamIds(Vec<LinearTeamId>);

impl TryFrom<Vec<LinearTeamId>> for LinearTeamIds {
    type Error = String;

    fn try_from(list: Vec<LinearTeamId>) -> Result<Self, String> {
        if list.len() > LINEAR_TEAMS_MAX {
            return Err("that is more teams than the app names".into());
        }
        let distinct: std::collections::BTreeSet<&str> =
            list.iter().map(LinearTeamId::as_str).collect();
        if distinct.len() != list.len() {
            return Err("name each team once".into());
        }
        Ok(LinearTeamIds(list))
    }
}

impl From<LinearTeamIds> for Vec<LinearTeamId> {
    fn from(list: LinearTeamIds) -> Self {
        list.0
    }
}

impl LinearTeamIds {
    /// `--teams`'s word: the ids, separated by commas, as the CLI takes them.
    fn joined(&self) -> String {
        self.0
            .iter()
            .map(LinearTeamId::as_str)
            .collect::<Vec<_>>()
            .join(",")
    }

    fn words(&self) -> impl Iterator<Item = String> + '_ {
        self.0.iter().map(|id| id.as_str().to_string())
    }
}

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

/// A profile's change, then `--app-approval <id>` when the person approved it in the app. It may wait on the keychain.
fn org_change(mut words: Vec<String>, app_approval: &Option<ApprovalId>) -> Words {
    if let Some(id) = app_approval {
        words.extend(["--app-approval".to_string(), id.as_str().to_string()]);
    }
    Words {
        timeout: ORG_CHANGE_TIMEOUT,
        ..core(&words.iter().map(String::as_str).collect::<Vec<_>>())
    }
}

/// The events service's words for a workspace's AI accounts: it may ask a program or two whether it is signed in.
fn events_ai(words: Vec<String>) -> Words {
    Words {
        product: Product::EventsDaemon,
        shape: Shape::Bare,
        timeout: ORG_CHANGE_TIMEOUT,
        ..core(&words.iter().map(String::as_str).collect::<Vec<_>>())
    }
}

impl Call {
    /// Whether this is one of the workspaces' calls.
    pub fn is_tenant(&self) -> bool {
        matches!(
            self,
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
                | Call::AccountNameReset { .. }
        )
    }

    /// Whether this call reads a Linear key from stdin: it runs only through `linear_key_call`, or at a terminal, which
    /// asks for the key there, hidden.
    pub fn takes_linear_key(&self) -> bool {
        matches!(
            self,
            Call::EventsLinearCheck { .. }
                | Call::EventsLinearAdd { .. }
                | Call::EventsLinearKey { .. }
        )
    }

    /// A workspace call's words: core's or the events service's, and nothing else. Any other call is refused here.
    pub fn tenant_words(&self) -> Result<Words, AppError> {
        Ok(match self {
            Call::TenantsList {} => core(&["workspaces", "list"]),
            Call::TenantShow { word } => core(&["workspace", "show", word.as_str()]),
            Call::TenantAdd { word, label: None } => core(&["workspace", "add", word.as_str()]),
            Call::TenantAdd {
                word,
                label: Some(label),
            } => core(&["workspace", "add", word.as_str(), "--label", label.as_str()]),
            Call::TenantRemove { word } => core(&["workspace", "remove", word.as_str()]),
            Call::TenantAdopt { dry_run: true } => core(&["workspace", "adopt", "--dry-run"]),
            Call::TenantAdopt { dry_run: false } => core(&["workspace", "adopt"]),
            Call::TenantLabel { word, label } => {
                core(&["workspace", "label", word.as_str(), label.as_str()])
            }
            Call::TenantMove {
                account,
                word,
                app_approval,
            } => {
                let mut words = vec![
                    "workspace".to_string(),
                    "move".to_string(),
                    account.as_str().to_string(),
                    word.as_str().to_string(),
                ];
                if let Some(id) = app_approval {
                    words.extend(["--app-approval".to_string(), id.as_str().to_string()]);
                }
                core(&words.iter().map(String::as_str).collect::<Vec<_>>())
            }
            Call::TenantJobs { word, job, value } => {
                if let Some(value) = value {
                    if !job.takes(value) {
                        return Err(AppError::refused("that job can't use that"));
                    }
                }
                core(&[
                    "workspace",
                    "jobs",
                    word.as_str(),
                    job.word(),
                    value.as_ref().map_or("none", JobChoice::as_str),
                ])
            }
            Call::EventsTenantAdopt {
                dry_run,
                linear_tenant,
            } => {
                let mut words = vec!["workspace".to_string(), "adopt".to_string()];
                if *dry_run {
                    words.push("--dry-run".to_string());
                }
                if let Some(word) = linear_tenant {
                    words.extend(["--linear-workspace".to_string(), word.as_str().to_string()]);
                }
                events_ai(words)
            }
            Call::EventsAiList { check } => {
                let mut words = vec!["ai".to_string(), "list".to_string()];
                if *check {
                    words.push("--check".to_string());
                }
                let timeout = if *check {
                    AI_CHECK_TIMEOUT
                } else {
                    ORG_CHANGE_TIMEOUT
                };
                Words {
                    timeout,
                    ..events_ai(words)
                }
            }
            Call::EventsAiEnable { account, tenants } => {
                let mut words = vec![
                    "ai".to_string(),
                    "enable".to_string(),
                    account.word().to_string(),
                ];
                words.extend(tenants.words());
                events_ai(words)
            }
            Call::EventsAiDisable { account, tenants } => {
                let mut words = vec![
                    "ai".to_string(),
                    "disable".to_string(),
                    account.word().to_string(),
                ];
                words.extend(tenants.words());
                events_ai(words)
            }
            Call::EventsAiUses { account, tenant } => {
                let mut words = vec![
                    "ai".to_string(),
                    "uses".to_string(),
                    account.word().to_string(),
                ];
                if let Some(word) = tenant {
                    words.extend(["--workspace".to_string(), word.as_str().to_string()]);
                }
                events_ai(words)
            }
            Call::EventsLinearList { teams } => {
                let mut words = vec!["linear".to_string(), "list".to_string()];
                if *teams {
                    words.push("--teams".to_string());
                }
                events_ai(words)
            }
            Call::EventsLinearCheck { tenant } => events_ai(vec![
                "linear".to_string(),
                "add".to_string(),
                "--workspace".to_string(),
                tenant.as_str().to_string(),
                "--check".to_string(),
            ]),
            Call::EventsLinearAdd {
                tenant,
                name,
                team_ids,
            } => events_ai(vec![
                "linear".to_string(),
                "add".to_string(),
                "--workspace".to_string(),
                tenant.as_str().to_string(),
                "--name".to_string(),
                name.as_str().to_string(),
                "--teams".to_string(),
                team_ids.joined(),
            ]),
            Call::EventsLinearKey { connection } => events_ai(vec![
                "linear".to_string(),
                "key".to_string(),
                connection.as_str().to_string(),
            ]),
            Call::EventsLinearTeams {
                connection,
                team_ids,
            } => events_ai(vec![
                "linear".to_string(),
                "teams".to_string(),
                connection.as_str().to_string(),
                "--teams".to_string(),
                team_ids.joined(),
            ]),
            Call::EventsLinearRemove { connection } => events_ai(vec![
                "linear".to_string(),
                "remove".to_string(),
                connection.as_str().to_string(),
            ]),
            Call::EventsLinearUses {
                connection,
                team_ids,
            } => {
                let mut words = vec![
                    "linear".to_string(),
                    "uses".to_string(),
                    connection.as_str().to_string(),
                ];
                if let Some(teams) = team_ids {
                    words.push("--team".to_string());
                    words.extend(teams.words());
                }
                events_ai(words)
            }
            // Connecting with the organisation's Linear app (design D7): none reads a key. The client id and port are the
            // profile's, which the CLI reads itself.
            Call::EventsLinearConnectStart { tenant, again } => {
                let mut words = vec![
                    "linear".to_string(),
                    "connect".to_string(),
                    "--workspace".to_string(),
                    tenant.as_str().to_string(),
                ];
                if let Some(connection) = again {
                    words.extend(["--again".to_string(), connection.as_str().to_string()]);
                }
                events_ai(words)
            }
            Call::EventsLinearConnectWait { flow_id } => Words {
                timeout: LINEAR_CONNECT_WAIT_TIMEOUT,
                ..events_ai(vec![
                    "linear".to_string(),
                    "connect".to_string(),
                    "--wait".to_string(),
                    flow_id.as_str().to_string(),
                ])
            },
            Call::EventsLinearConnectCancel { flow_id } => events_ai(vec![
                "linear".to_string(),
                "connect".to_string(),
                "--cancel".to_string(),
                flow_id.as_str().to_string(),
            ]),
            Call::EventsLinearAddApproved {
                tenant,
                name,
                team_ids,
                flow_id,
                me_id,
            } => events_ai(vec![
                "linear".to_string(),
                "add".to_string(),
                "--workspace".to_string(),
                tenant.as_str().to_string(),
                "--name".to_string(),
                name.as_str().to_string(),
                "--teams".to_string(),
                team_ids.joined(),
                "--flow".to_string(),
                flow_id.as_str().to_string(),
                "--me".to_string(),
                me_id.as_str().to_string(),
            ]),
            Call::EventsLinearApprove {
                connection,
                flow_id,
            } => events_ai(vec![
                "linear".to_string(),
                "approve".to_string(),
                connection.as_str().to_string(),
                "--flow".to_string(),
                flow_id.as_str().to_string(),
            ]),
            Call::AccountNames {} => core(&["account", "names"]),
            Call::AccountName {
                account_kind,
                id,
                label,
                identity,
            } => {
                if !account_kind.takes(id) {
                    return Err(AppError::refused("that kind of account has no such name"));
                }
                let mut words = vec![
                    "account",
                    "name",
                    account_kind.word(),
                    id.as_str(),
                    label.as_str(),
                ];
                if let Some(identity) = identity {
                    words.extend(["--identity", identity.as_str()]);
                }
                core(&words)
            }
            Call::AccountNameReset { account_kind, id } => {
                if !account_kind.takes(id) {
                    return Err(AppError::refused("that kind of account has no such name"));
                }
                core(&[
                    "account",
                    "name",
                    account_kind.word(),
                    id.as_str(),
                    "--reset",
                ])
            }
            Call::OrgList {} => core(&["org", "list"]),
            Call::OrgShow { organisation } => core(&["org", "show", organisation.as_str()]),
            Call::OrgCheck { organisation } => core(&["org", "check", organisation.as_str()]),
            Call::OrgAdd {
                file,
                for_other_addresses,
                app_approval,
            } => {
                let mut words = vec![
                    "org".to_string(),
                    "add".to_string(),
                    file.as_str().to_string(),
                ];
                if *for_other_addresses {
                    words.push("--for-other-addresses".to_string());
                }
                org_change(words, app_approval)
            }
            Call::OrgUpdate {
                organisation,
                source,
                app_approval,
            } => {
                let mut words = vec![
                    "org".to_string(),
                    "update".to_string(),
                    organisation.as_str().to_string(),
                ];
                if let Some(source) = source {
                    words.extend(["--source".to_string(), source.as_str().to_string()]);
                }
                org_change(words, app_approval)
            }
            Call::OrgRemove {
                organisation,
                app_approval,
            } => org_change(
                vec![
                    "org".to_string(),
                    "remove".to_string(),
                    organisation.as_str().to_string(),
                ],
                app_approval,
            ),
            _ => return Err(AppError::refused("that is not a workspace's call")),
        })
    }

    /// Whether this is an account's move into a workspace prepared here (screens rework §4a): every one comes back
    /// waiting for the person.
    pub fn prepares_tenant_move(&self) -> bool {
        matches!(
            self,
            Call::TenantMove {
                app_approval: None,
                ..
            }
        )
    }

    /// A move the person approved in the app, and the change it answers: the same account and workspace, without it.
    pub fn answers_tenant_move(&self) -> Option<(&ApprovalId, Call)> {
        match self {
            Call::TenantMove {
                account,
                word,
                app_approval: Some(id),
            } => Some((
                id,
                Call::TenantMove {
                    account: account.clone(),
                    word: word.clone(),
                    app_approval: None,
                },
            )),
            _ => None,
        }
    }

    /// Whether this is a profile's change prepared here: it comes back waiting for the person.
    pub fn prepares_org_change(&self) -> bool {
        matches!(
            self,
            Call::OrgAdd {
                app_approval: None,
                ..
            } | Call::OrgUpdate {
                app_approval: None,
                ..
            } | Call::OrgRemove {
                app_approval: None,
                ..
            }
        )
    }

    /// A profile's change the person approved in the app, and the change it answers: the same call without its approval.
    pub fn answers_org_approval(&self) -> Option<(&ApprovalId, Call)> {
        match self {
            Call::OrgAdd {
                file,
                for_other_addresses,
                app_approval: Some(id),
            } => Some((
                id,
                Call::OrgAdd {
                    file: file.clone(),
                    for_other_addresses: *for_other_addresses,
                    app_approval: None,
                },
            )),
            Call::OrgUpdate {
                organisation,
                source,
                app_approval: Some(id),
            } => Some((
                id,
                Call::OrgUpdate {
                    organisation: organisation.clone(),
                    source: source.clone(),
                    app_approval: None,
                },
            )),
            Call::OrgRemove {
                organisation,
                app_approval: Some(id),
            } => Some((
                id,
                Call::OrgRemove {
                    organisation: organisation.clone(),
                    app_approval: None,
                },
            )),
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::allowlist::samples;
    use serde_json::json;

    fn call(value: serde_json::Value) -> Result<Call, serde_json::Error> {
        serde_json::from_value(value)
    }

    fn words(value: serde_json::Value) -> Vec<String> {
        call(value.clone())
            .unwrap_or_else(|error| panic!("{value}: {error}"))
            .words()
            .expect("it builds")
            .words
    }

    #[test]
    fn tenant_word_refuses_a_reserved_word() {
        assert!(TenantWord::try_from("con").is_err());
        assert!(TenantWord::try_from("lpt1").is_err());
        assert!(TenantWord::try_from("acme").is_ok());
        assert!(TenantWord::try_from("cons").is_ok());
        assert!(TenantWord::try_from("personal").is_ok());
    }

    #[test]
    fn tenant_word_refuses_what_is_no_word() {
        for bad in [
            "",
            "ACME",
            "acme/gmail",
            "-acme",
            "acme-",
            "ac me",
            "../acme",
            &"a".repeat(33),
        ] {
            assert!(TenantWord::try_from(bad).is_err(), "{bad}");
        }
        assert!(TenantWord::try_from("a".repeat(32)).is_ok());
    }

    #[test]
    fn tenant_label_is_plain_text_of_at_most_eighty_characters() {
        assert!(TenantLabel::try_from("Acme Ltd (north)").is_ok());
        assert!(TenantLabel::try_from("é".repeat(80)).is_ok());
        for bad in [
            String::new(),
            "é".repeat(81),
            "--json".to_string(),
            "a\nb".to_string(),
            "a\u{202e}b".to_string(),
        ] {
            assert!(TenantLabel::try_from(bad.clone()).is_err(), "{bad}");
        }
    }

    #[test]
    fn tenants_list_builds_its_words() {
        assert_eq!(
            words(json!({ "kind": "tenantsList" })),
            ["workspaces", "list"]
        );
    }

    #[test]
    fn tenant_adopt_dry_run_builds_its_words() {
        assert_eq!(
            words(json!({ "kind": "tenantAdopt", "dryRun": true })),
            ["workspace", "adopt", "--dry-run"]
        );
        assert_eq!(
            words(json!({ "kind": "tenantAdopt", "dryRun": false })),
            ["workspace", "adopt"]
        );
    }

    #[test]
    fn tenant_calls_build_cores_words_word_for_word() {
        assert_eq!(
            words(json!({ "kind": "tenantShow", "word": "acme" })),
            ["workspace", "show", "acme"]
        );
        assert_eq!(
            words(json!({ "kind": "tenantAdd", "word": "acme" })),
            ["workspace", "add", "acme"]
        );
        assert_eq!(
            words(json!({ "kind": "tenantAdd", "word": "acme", "label": "Acme Ltd" })),
            ["workspace", "add", "acme", "--label", "Acme Ltd"]
        );
        assert_eq!(
            words(json!({ "kind": "tenantRemove", "word": "acme" })),
            ["workspace", "remove", "acme"]
        );
        assert_eq!(
            words(json!({ "kind": "tenantLabel", "word": "acme", "label": "Acme Ltd" })),
            ["workspace", "label", "acme", "Acme Ltd"]
        );
        assert_eq!(
            words(json!({ "kind": "tenantMove", "account": "jo", "word": "acme" })),
            ["workspace", "move", "jo", "acme"]
        );
        assert_eq!(
            words(
                json!({ "kind": "tenantMove", "account": "jo", "word": "acme", "appApproval": crate::allowlist::ID })
            ),
            [
                "workspace",
                "move",
                "jo",
                "acme",
                "--app-approval",
                crate::allowlist::ID
            ]
        );
    }

    /// A move is prepared, then answered in the app only for the very account and workspace it was prepared for, once.
    #[test]
    fn a_move_is_prepared_then_answered_only_for_the_move_prepared() {
        let plain =
            call(json!({ "kind": "tenantMove", "account": "jo", "word": "acme" })).expect("a call");
        let approved = call(
            json!({ "kind": "tenantMove", "account": "jo", "word": "acme", "appApproval": crate::allowlist::ID }),
        )
        .expect("a call");
        assert!(plain.prepares_change());
        assert!(!approved.prepares_change());
        let (id, answered) = approved.answers_app_approval().expect("it answers one");
        assert_eq!(id.as_str(), crate::allowlist::ID);
        assert_eq!(answered, plain);
        let prepared = crate::terminal::Prepared::default();
        prepared.record(
            &plain,
            &crate::ipc::CliResult::ApprovalPending {
                approval_id: crate::allowlist::ID.into(),
                preview: "Put jo in the workspace Acme".into(),
                expires_at: None,
                profile: None,
                label: None,
            },
        );
        // Another workspace, or another account, with the same approval: refused, and nothing runs.
        for other in [
            json!({ "kind": "tenantMove", "account": "jo", "word": "northwind", "appApproval": crate::allowlist::ID }),
            json!({ "kind": "tenantMove", "account": "mo", "word": "acme", "appApproval": crate::allowlist::ID }),
        ] {
            let other = call(other.clone()).expect("a call");
            let refused = crate::connections::run_app_approval(&prepared, &other, || {
                panic!("nothing runs for a move that was not prepared")
            });
            assert!(refused.is_err());
        }
        let ran = crate::connections::run_app_approval(&prepared, &approved, || {
            crate::ipc::CliResult::Ok {
                exit: 0,
                data: json!({ "account": "jo", "word": "acme", "label": "Acme" }),
            }
        });
        assert!(matches!(ran, Ok(crate::ipc::CliResult::Ok { .. })));
        // Taken once.
        assert!(
            crate::connections::run_app_approval(&prepared, &approved, || {
                panic!("a second answer runs nothing")
            })
            .is_err()
        );
    }

    #[test]
    fn tenant_calls_refuse_what_is_no_word_and_anything_unknown() {
        for bad in [
            json!({ "kind": "tenantShow", "word": "con" }),
            json!({ "kind": "tenantRemove", "word": "../x" }),
            json!({ "kind": "tenantAdd", "word": "acme", "label": "--dry-run" }),
            json!({ "kind": "tenantAdd", "word": "acme", "other": 1 }),
            json!({ "kind": "tenantAdopt" }),
            json!({ "kind": "tenantLabel", "word": "acme" }),
            json!({ "kind": "tenantMove", "account": "jo" }),
            json!({ "kind": "tenantMove", "account": "--json", "word": "acme" }),
            json!({ "kind": "tenantMove", "account": "jo", "word": "all words" }),
            json!({ "kind": "tenantMove", "account": "jo", "word": "acme", "appApproval": "nope" }),
        ] {
            assert!(call(bad.clone()).is_err(), "{bad}");
        }
    }

    #[test]
    fn tenant_jobs_takes_closed_words() {
        assert_eq!(
            words(
                json!({ "kind": "tenantJobs", "word": "acme", "job": "judging", "value": "jev-1.14-typesafe" })
            ),
            ["workspace", "jobs", "acme", "judging", "jev-1.14-typesafe"]
        );
        assert_eq!(
            words(
                json!({ "kind": "tenantJobs", "word": "acme", "job": "describe", "value": "claude" })
            ),
            ["workspace", "jobs", "acme", "describe", "claude"]
        );
        assert_eq!(
            words(
                json!({ "kind": "tenantJobs", "word": "acme", "job": "analyse", "value": "anthropic" })
            ),
            ["workspace", "jobs", "acme", "analyse", "anthropic"]
        );
        assert_eq!(
            words(json!({ "kind": "tenantJobs", "word": "acme", "job": "analyse" })),
            ["workspace", "jobs", "acme", "analyse", "none"]
        );
        for value in ["claude", "codex"] {
            assert_eq!(
                words(
                    json!({ "kind": "tenantJobs", "word": "acme", "job": "analyse", "value": value })
                ),
                ["workspace", "jobs", "acme", "analyse", value]
            );
        }
        // Each job takes only what it can use, whichever closed word it is.
        for (job, value) in [
            ("judging", "claude"),
            ("judging", "codex"),
            ("describe", "jev-1.14-typesafe"),
            ("describe", "this-mac-ollama"),
            ("describe", "codex"),
            ("analyse", "this-mac-ollama"),
            ("analyse", "subscription-claude"),
            ("analyse", "jev-1.14-typesafe"),
        ] {
            let built =
                call(json!({ "kind": "tenantJobs", "word": "acme", "job": job, "value": value }))
                    .expect("each word is one a job may name")
                    .words();
            assert!(built.is_err(), "{job} {value}");
        }
        for bad in [
            // Each ends with a key account's word and is no route: an id core's list, and the event service's table,
            // don't have (the keys review, LOW 9).
            json!({ "kind": "tenantJobs", "word": "acme", "job": "judging", "value": "not-a-route-at-all-openrouter" }),
            json!({ "kind": "tenantJobs", "word": "acme", "job": "judging", "value": "x-anthropic" }),
            json!({ "kind": "tenantJobs", "word": "acme", "job": "judging", "value": "jev-9.99-openrouter" }),
            // This Mac's route is the local model server's, never Laya's, and an id that only ends with its word is none.
            json!({ "kind": "tenantJobs", "word": "acme", "job": "judging", "value": "this-mac-laya" }),
            json!({ "kind": "tenantJobs", "word": "acme", "job": "judging", "value": "jev-1.14-ollama" }),
            json!({ "kind": "tenantJobs", "word": "acme", "job": "judging", "value": "ollama" }),
            // A word no job names: no route, and no provider's.
            json!({ "kind": "tenantJobs", "word": "acme", "job": "describe", "value": "none" }),
            json!({ "kind": "tenantJobs", "word": "acme", "job": "describe", "value": "--all" }),
            json!({ "kind": "tenantJobs", "word": "acme", "job": "writing", "value": "claude" }),
            json!({ "kind": "tenantJobs", "word": "ACME", "job": "describe", "value": "claude" }),
        ] {
            assert!(call(bad.clone()).is_err(), "{bad}");
        }
    }

    #[test]
    fn ai_calls_build_the_events_services_words_word_for_word() {
        assert_eq!(words(json!({ "kind": "eventsAiList" })), ["ai", "list"]);
        assert_eq!(
            words(json!({ "kind": "eventsAiList", "check": true })),
            ["ai", "list", "--check"]
        );
        assert_eq!(
            words(json!({ "kind": "eventsAiEnable", "account": "openrouter", "tenants": "all" })),
            ["ai", "enable", "openrouter", "--all"]
        );
        assert_eq!(
            words(
                json!({ "kind": "eventsAiEnable", "account": "claude", "tenants": ["acme", "northwind"] })
            ),
            ["ai", "enable", "claude", "--workspace", "acme", "northwind"]
        );
        assert_eq!(
            words(json!({ "kind": "eventsAiDisable", "account": "ollama", "tenants": ["acme"] })),
            ["ai", "disable", "ollama", "--workspace", "acme"]
        );
        assert_eq!(
            words(json!({ "kind": "eventsAiUses", "account": "openrouter" })),
            ["ai", "uses", "openrouter"]
        );
        assert_eq!(
            words(json!({ "kind": "eventsAiUses", "account": "claude", "tenant": "acme" })),
            ["ai", "uses", "claude", "--workspace", "acme"]
        );
        for call_value in [
            json!({ "kind": "eventsAiList" }),
            json!({ "kind": "eventsAiUses", "account": "claude" }),
        ] {
            let built = call(call_value).expect("a call").words().expect("words");
            assert_eq!(built.product, Product::EventsDaemon);
        }
    }

    #[test]
    fn ai_calls_refuse_what_is_not_an_account_or_a_workspace() {
        for bad in [
            json!({ "kind": "eventsAiEnable", "account": "laya", "tenants": "all" }),
            json!({ "kind": "eventsAiEnable", "account": "linear", "tenants": "all" }),
            json!({ "kind": "eventsAiEnable", "account": "--all", "tenants": "all" }),
            json!({ "kind": "eventsAiEnable", "account": "claude" }),
            json!({ "kind": "eventsAiEnable", "account": "claude", "tenants": [] }),
            json!({ "kind": "eventsAiEnable", "account": "claude", "tenants": "every" }),
            json!({ "kind": "eventsAiEnable", "account": "claude", "tenants": ["acme", "acme"] }),
            json!({ "kind": "eventsAiDisable", "account": "claude", "tenants": ["--all"] }),
            json!({ "kind": "eventsAiUses", "account": "claude", "tenant": "../acme" }),
            json!({ "kind": "eventsAiList", "check": "yes" }),
            json!({ "kind": "eventsTenantAdopt" }),
            json!({ "kind": "eventsTenantAdopt", "dryRun": true, "linearTenant": "--all" }),
        ] {
            assert!(call(bad.clone()).is_err(), "{bad}");
        }
    }

    /// Core's list is the source: an account added there, or one here it doesn't have, fails this. Laya is the one left out.
    /// A number of milliseconds, as a TypeScript file sets it: `const NAME = 15_000;`.
    fn millis_in(source: &str, name: &str) -> u64 {
        let line = source
            .lines()
            .find(|line| line.starts_with(&format!("const {name} = ")))
            .unwrap_or_else(|| panic!("no {name}"));
        let value = line
            .trim_end_matches(';')
            .rsplit(' ')
            .next()
            .expect("its value")
            .replace('_', "");
        value.parse().unwrap_or_else(|_| panic!("{line}"))
    }

    /// `ai list --check` asks each subscription's program in turn, each with its own bound, and then the local model
    /// server. Its limit is past all of that together, with a start on a Mac short of time on top, and is its own, so
    /// moving what the plain read and the changes use doesn't move it.
    #[test]
    fn the_check_has_a_limit_past_its_slowest_honest_case() {
        let daemon =
            include_str!("../../../../packages/events-daemon/src/operations/ai-accounts.ts");
        let local =
            include_str!("../../../../packages/events-daemon/src/runtime/local-model-status.ts");
        let core = include_str!("../../../../packages/core/src/ai-accounts.ts");
        let subscriptions = core
            .lines()
            .filter(|line| {
                line.trim().starts_with("{ id: '") && line.contains("kind: 'subscription'")
            })
            .count() as u64;
        assert!(subscriptions >= 2, "core's list was read: {subscriptions}");
        let programs = Duration::from_millis(
            subscriptions * millis_in(daemon, "SIGN_IN_CHECK_MS")
                + millis_in(local, "LOCAL_STATUS_DEADLINE_MS"),
        );
        let start = Duration::from_secs(60);
        let check = Call::EventsAiList { check: true }
            .words()
            .expect("it builds");
        assert!(check.timeout >= programs + start, "{:?}", check.timeout);
        assert_eq!(check.timeout, AI_CHECK_TIMEOUT);
        assert_eq!(check.timeout, Duration::from_secs(120));
        // It is this call's alone: the plain read, which starts no program, keeps what it has.
        let plain = Call::EventsAiList { check: false }
            .words()
            .expect("it builds");
        assert_eq!(plain.timeout, ORG_CHANGE_TIMEOUT);
    }

    /// Core's list of judge routes is the source here, and `ai-accounts-domain.test.ts` holds it to the event service's
    /// routes table: a route added there fails that test until core has it, and this one until the app has it.
    /// Judging may run on the person's own Claude or Codex (owner decision 2026-11-18), by its route alone: the
    /// subscription's word is still no judging route.
    #[test]
    fn judging_can_run_on_a_subscription() {
        for route in ["subscription-claude", "subscription-codex"] {
            assert_eq!(
                words(
                    json!({ "kind": "tenantJobs", "word": "acme", "job": "judging", "value": route })
                ),
                ["workspace", "jobs", "acme", "judging", route]
            );
        }
        for value in ["codex", "x-codex", "jev-1.14-claude"] {
            let refused = match call(
                json!({ "kind": "tenantJobs", "word": "acme", "job": "judging", "value": value }),
            ) {
                Err(_) => true,
                Ok(built) => built.words().is_err(),
            };
            assert!(refused, "judging {value}");
        }
    }

    #[test]
    fn judging_can_run_on_this_mac() {
        assert_eq!(
            words(
                json!({ "kind": "tenantJobs", "word": "acme", "job": "judging", "value": "this-mac-ollama" })
            ),
            ["workspace", "jobs", "acme", "judging", "this-mac-ollama"]
        );
    }

    #[test]
    fn judge_routes_are_cores() {
        let source = include_str!("../../../../packages/core/src/ai-accounts.ts");
        let start = source
            .find("export const JUDGE_ROUTE_IDS")
            .expect("core's list");
        let end = start + source[start..].find("]);").expect("its end");
        let mut listed: Vec<&str> = source[start..end]
            .lines()
            .filter_map(|line| line.trim().strip_prefix('\''))
            .filter_map(|rest| rest.split('\'').next())
            .collect();
        assert!(
            listed.contains(&"jev-1.14-typesafe"),
            "core's list was read: {listed:?}"
        );
        let mut here = JUDGE_ROUTE_IDS.to_vec();
        listed.sort_unstable();
        here.sort_unstable();
        assert_eq!(here, listed);
        // Each is one judging takes, word for word.
        for route in JUDGE_ROUTE_IDS {
            assert_eq!(
                words(
                    json!({ "kind": "tenantJobs", "word": "acme", "job": "judging", "value": route })
                ),
                ["workspace", "jobs", "acme", "judging", route]
            );
        }
    }

    #[test]
    fn ai_accounts_are_cores_less_laya() {
        let source = include_str!("../../../../packages/core/src/ai-accounts.ts");
        let start = source.find("AI_ACCOUNTS:").expect("core's list");
        let end = start + source[start..].find("];").expect("its end");
        let listed: Vec<&str> = source[start..end]
            .lines()
            .filter_map(|line| line.trim().strip_prefix("{ id: '"))
            .filter_map(|rest| rest.split('\'').next())
            .collect();
        assert!(
            listed.contains(&"claude"),
            "core's list was read: {listed:?}"
        );
        let hidden: Vec<&str> = listed.iter().copied().filter(|id| *id == "laya").collect();
        assert_eq!(hidden, ["laya"]);
        let shown: Vec<&str> = listed.iter().copied().filter(|id| *id != "laya").collect();
        let here: Vec<&str> = AiAccount::ALL
            .iter()
            .map(|account| account.word())
            .collect();
        assert_eq!(here, shown);
    }

    #[test]
    fn events_tenant_adopt_builds_the_events_services_words() {
        assert_eq!(
            words(json!({ "kind": "eventsTenantAdopt", "dryRun": true })),
            ["workspace", "adopt", "--dry-run"]
        );
        assert_eq!(
            words(json!({ "kind": "eventsTenantAdopt", "dryRun": false, "linearTenant": "acme" })),
            ["workspace", "adopt", "--linear-workspace", "acme"]
        );
        let built = call(json!({ "kind": "eventsTenantAdopt", "dryRun": true }))
            .expect("a call")
            .words()
            .expect("words");
        assert_eq!(built.product, Product::EventsDaemon);
    }

    #[test]
    fn describe_and_analyse_name_the_workspace_and_need_a_release_with_workspaces() {
        let request = json!({ "words": "Add an issue for each invoice" });
        assert_eq!(
            words(
                json!({ "kind": "eventsWorkflowDescribe", "request": request, "provider": "claude-cli", "tenant": "acme" })
            ),
            [
                "workflow",
                "describe",
                "--provider",
                "claude-cli",
                "--tenant",
                "acme"
            ]
        );
        assert_eq!(
            words(
                json!({ "kind": "eventsRuleAnalyse", "ruleId": "invoices", "provider": "openrouter", "tenant": "acme" })
            ),
            [
                "rule",
                "analyse",
                "invoices",
                "--provider",
                "openrouter",
                "--tenant",
                "acme"
            ]
        );
        for named in [
            json!({ "kind": "eventsWorkflowDescribe", "request": request, "provider": "claude-cli", "tenant": "acme" }),
            json!({ "kind": "eventsRuleAnalyse", "ruleId": "invoices", "tenant": "acme" }),
        ] {
            assert_eq!(call(named).expect("a call").needs(), Some(TENANTS_VERSION));
        }
        for bad in [
            json!({ "kind": "eventsWorkflowDescribe", "request": request, "provider": "claude-cli", "tenant": "--tenant" }),
            json!({ "kind": "eventsRuleAnalyse", "ruleId": "invoices", "tenant": "Acme" }),
        ] {
            assert!(call(bad.clone()).is_err(), "{bad}");
        }
    }

    #[test]
    fn linear_calls_build_the_events_services_words_word_for_word() {
        let team = "0b1c2d3e-0000-4000-8000-00000000c0e1";
        let other = "0b1c2d3e-0000-4000-8000-00000000c0e2";
        let connection = "lnc_AAAAAAAAAAAAAAAA";
        assert_eq!(
            words(json!({ "kind": "eventsLinearList" })),
            ["linear", "list"]
        );
        assert_eq!(
            words(json!({ "kind": "eventsLinearList", "teams": true })),
            ["linear", "list", "--teams"]
        );
        assert_eq!(
            words(json!({ "kind": "eventsLinearCheck", "tenant": "acme" })),
            ["linear", "add", "--workspace", "acme", "--check"]
        );
        assert_eq!(
            words(
                json!({ "kind": "eventsLinearAdd", "tenant": "acme", "name": "acme Linear", "teamIds": [team, other] })
            ),
            [
                "linear",
                "add",
                "--workspace",
                "acme",
                "--name",
                "acme Linear",
                "--teams",
                &format!("{team},{other}")
            ]
        );
        assert_eq!(
            words(json!({ "kind": "eventsLinearKey", "connection": connection })),
            ["linear", "key", connection]
        );
        assert_eq!(
            words(json!({ "kind": "eventsLinearTeams", "connection": connection, "teamIds": [] })),
            ["linear", "teams", connection, "--teams", ""]
        );
        assert_eq!(
            words(json!({ "kind": "eventsLinearRemove", "connection": connection })),
            ["linear", "remove", connection]
        );
        assert_eq!(
            words(json!({ "kind": "eventsLinearUses", "connection": connection })),
            ["linear", "uses", connection]
        );
        assert_eq!(
            words(
                json!({ "kind": "eventsLinearUses", "connection": connection, "teamIds": [team, other] })
            ),
            ["linear", "uses", connection, "--team", team, other]
        );
        assert_eq!(
            words(
                json!({ "kind": "integrationShow", "integration": "linear", "connection": connection, "team": "CUE" })
            ),
            [
                "integration",
                "show",
                "linear",
                "--team",
                "CUE",
                "--connection",
                connection
            ]
        );
    }

    #[test]
    fn linear_calls_refuse_what_is_no_id_and_a_plain_call_never_carries_a_key() {
        for bad in [
            json!({ "kind": "eventsLinearKey", "connection": "--all" }),
            json!({ "kind": "eventsLinearKey", "connection": "lnc_short" }),
            json!({ "kind": "eventsLinearRemove", "connection": "lnc_AAAAAAAAAAAAAAA!" }),
            json!({ "kind": "eventsLinearTeams", "connection": "lnc_AAAAAAAAAAAAAAAA", "teamIds": ["CUE"] }),
            json!({ "kind": "eventsLinearTeams", "connection": "lnc_AAAAAAAAAAAAAAAA", "teamIds": ["a,b"] }),
            json!({ "kind": "eventsLinearUses", "connection": "lnc_AAAAAAAAAAAAAAAA", "teamIds": "x" }),
            json!({ "kind": "eventsLinearAdd", "tenant": "acme", "name": "--check", "teamIds": [] }),
            json!({ "kind": "eventsLinearAdd", "tenant": "acme", "name": "a".repeat(81), "teamIds": [] }),
            json!({ "kind": "eventsLinearAdd", "tenant": "acme", "name": "x", "teamIds": [], "key": "fake-key" }),
            json!({ "kind": "eventsLinearCheck", "tenant": "acme", "key": "fake-key" }),
            json!({ "kind": "eventsLinearKey", "connection": "lnc_AAAAAAAAAAAAAAAA", "key": "fake-key" }),
            json!({ "kind": "integrationShow", "integration": "linear", "connection": "x" }),
        ] {
            assert!(call(bad.clone()).is_err(), "{bad}");
        }
        // A team twice is one mistake too.
        let team = "0b1c2d3e-0000-4000-8000-00000000c0e1";
        assert!(call(json!({ "kind": "eventsLinearTeams", "connection": "lnc_AAAAAAAAAAAAAAAA", "teamIds": [team, team] })).is_err());
        // Naming a connection needs a release that has them, and only Linear's integration names one.
        assert_eq!(
            call(json!({ "kind": "integrationShow", "integration": "linear", "connection": "lnc_AAAAAAAAAAAAAAAA" }))
                .expect("a call")
                .needs(),
            Some(TENANTS_VERSION)
        );
        let built = call(json!({ "kind": "integrationShow", "integration": "agent-sessions", "connection": "lnc_AAAAAAAAAAAAAAAA" }))
            .expect("a call")
            .words();
        assert!(built.is_err());
        // The three that read a key run only through linear_key_call: `cli` refuses them.
        for value in [
            json!({ "kind": "eventsLinearCheck", "tenant": "acme" }),
            json!({ "kind": "eventsLinearAdd", "tenant": "acme", "name": "x", "teamIds": [team] }),
            json!({ "kind": "eventsLinearKey", "connection": "lnc_AAAAAAAAAAAAAAAA" }),
        ] {
            let sample = call(value.clone()).expect("a call");
            assert!(sample.takes_linear_key(), "{value}");
            assert!(sample.cli_words().is_err(), "{value}");
        }
        for value in [
            json!({ "kind": "eventsLinearList" }),
            json!({ "kind": "eventsLinearTeams", "connection": "lnc_AAAAAAAAAAAAAAAA", "teamIds": [team] }),
            json!({ "kind": "eventsLinearUses", "connection": "lnc_AAAAAAAAAAAAAAAA" }),
            json!({ "kind": "eventsLinearRemove", "connection": "lnc_AAAAAAAAAAAAAAAA" }),
        ] {
            let sample = call(value.clone()).expect("a call");
            assert!(!sample.takes_linear_key(), "{value}");
            assert!(sample.cli_words().is_ok(), "{value}");
        }
    }

    /// Connecting with the organisation's Linear app (Linear app connect design D7, D8): each kind is the person's own
    /// `linear connect`, `linear add --flow --me` or `linear approve`, word for word, and none reads a key on stdin.
    #[test]
    fn linear_app_calls_build_the_events_services_words_word_for_word() {
        let team = "0b1c2d3e-0000-4000-8000-00000000c0e1";
        let other = "0b1c2d3e-0000-4000-8000-00000000c0e2";
        let me = "0b1c2d3e-0000-4000-8000-00000000a0a1";
        let connection = "lnc_AAAAAAAAAAAAAAAA";
        let flow = "lfl_ABCDEFGHIJKLMNOP";
        assert_eq!(
            words(json!({ "kind": "eventsLinearConnectStart", "tenant": "acme" })),
            ["linear", "connect", "--workspace", "acme"]
        );
        assert_eq!(
            words(
                json!({ "kind": "eventsLinearConnectStart", "tenant": "acme", "again": connection })
            ),
            [
                "linear",
                "connect",
                "--workspace",
                "acme",
                "--again",
                connection
            ]
        );
        assert_eq!(
            words(json!({ "kind": "eventsLinearConnectWait", "flowId": flow })),
            ["linear", "connect", "--wait", flow]
        );
        assert_eq!(
            words(json!({ "kind": "eventsLinearConnectCancel", "flowId": flow })),
            ["linear", "connect", "--cancel", flow]
        );
        assert_eq!(
            words(json!({
                "kind": "eventsLinearAddApproved",
                "tenant": "acme",
                "name": "Acme Linear",
                "teamIds": [team, other],
                "flowId": flow,
                "meId": me
            })),
            [
                "linear",
                "add",
                "--workspace",
                "acme",
                "--name",
                "Acme Linear",
                "--teams",
                &format!("{team},{other}"),
                "--flow",
                flow,
                "--me",
                me
            ]
        );
        assert_eq!(
            words(
                json!({ "kind": "eventsLinearApprove", "connection": connection, "flowId": flow })
            ),
            ["linear", "approve", connection, "--flow", flow]
        );
        // The wait lasts as long as the flow can (ten minutes), and a little more; the others are quick.
        let wait = call(json!({ "kind": "eventsLinearConnectWait", "flowId": flow }))
            .expect("a call")
            .words()
            .expect("words");
        assert_eq!(wait.timeout, LINEAR_CONNECT_WAIT_TIMEOUT);
        assert!(wait.timeout > Duration::from_secs(10 * 60));
        for value in [
            json!({ "kind": "eventsLinearConnectStart", "tenant": "acme" }),
            json!({ "kind": "eventsLinearConnectWait", "flowId": flow }),
            json!({ "kind": "eventsLinearConnectCancel", "flowId": flow }),
            json!({ "kind": "eventsLinearAddApproved", "tenant": "acme", "name": "x", "teamIds": [team], "flowId": flow, "meId": me }),
            json!({ "kind": "eventsLinearApprove", "connection": connection, "flowId": flow }),
        ] {
            let sample = call(value.clone()).expect("a call");
            // A plain `cli` call: no key rides with any of them, on stdin or in a word.
            assert!(!sample.takes_linear_key(), "{value}");
            assert!(sample.input().is_none(), "{value}");
            let built = sample.cli_words().expect("a plain call");
            assert_eq!(built.product, Product::EventsDaemon, "{value}");
            assert_eq!(built.shape, Shape::Bare, "{value}");
            assert_eq!(sample.needs(), Some(TENANTS_VERSION), "{value}");
            assert!(!sample.prepares_change(), "{value}");
        }
    }

    #[test]
    fn linear_app_calls_refuse_what_is_no_flow_user_or_connection() {
        let team = "0b1c2d3e-0000-4000-8000-00000000c0e1";
        let me = "0b1c2d3e-0000-4000-8000-00000000a0a1";
        let flow = "lfl_ABCDEFGHIJKLMNOP";
        for bad in [
            // A flow is `lfl_` and 16 letters or digits, nothing else.
            json!({ "kind": "eventsLinearConnectWait", "flowId": "--json" }),
            json!({ "kind": "eventsLinearConnectWait", "flowId": "lfl_short" }),
            json!({ "kind": "eventsLinearConnectWait", "flowId": "lfl_ABCDEFGHIJKLMNOPQ" }),
            json!({ "kind": "eventsLinearConnectWait", "flowId": "lfl_ABCDEFGH-JKLMNOP" }),
            json!({ "kind": "eventsLinearConnectCancel", "flowId": "fl_ABCDEFGHIJKLMNOP" }),
            json!({ "kind": "eventsLinearConnectCancel" }),
            // A workspace is a word; again names a connection.
            json!({ "kind": "eventsLinearConnectStart", "tenant": "--all" }),
            json!({ "kind": "eventsLinearConnectStart", "tenant": "acme", "again": "acme" }),
            // No client id or port from the window: the CLI reads them from the profile.
            json!({ "kind": "eventsLinearConnectStart", "tenant": "acme", "clientId": "0123456789abcdef0123456789abcdef" }),
            json!({ "kind": "eventsLinearConnectStart", "tenant": "acme", "redirectPort": 53794 }),
            // You in Linear is a Linear user's id.
            json!({ "kind": "eventsLinearAddApproved", "tenant": "acme", "name": "x", "teamIds": [team], "flowId": flow, "meId": "me" }),
            json!({ "kind": "eventsLinearAddApproved", "tenant": "acme", "name": "x", "teamIds": [team], "flowId": flow }),
            json!({ "kind": "eventsLinearAddApproved", "tenant": "acme", "name": "--check", "teamIds": [team], "flowId": flow, "meId": me }),
            // Never a key, beside a flow or in its place.
            json!({ "kind": "eventsLinearAddApproved", "tenant": "acme", "name": "x", "teamIds": [team], "flowId": flow, "meId": me, "key": "fake-key" }),
            json!({ "kind": "eventsLinearApprove", "connection": "lnc_short", "flowId": flow }),
            json!({ "kind": "eventsLinearApprove", "connection": "lnc_AAAAAAAAAAAAAAAA", "flowId": flow, "key": "fake-key" }),
        ] {
            assert!(call(bad.clone()).is_err(), "{bad}");
        }
    }

    #[test]
    fn profile_path_takes_spaces_brackets_and_accents() {
        for good in [
            "/example/Downloads/acme profile (1) é.json",
            "/example/work/[acme]/profile.json",
            "/example/acme.agentcomms.json",
            "/example/日本語/acme's file.json",
        ] {
            assert!(ProfilePath::try_from(good).is_ok(), "{good}");
        }
    }

    #[test]
    fn profile_path_refuses_a_relative_or_dotted_path() {
        for bad in [
            "x.json",
            "~/x.json",
            "/a/../b.json",
            "/a/./b.json",
            "/a//b.json",
            "/",
            "/a/",
            "",
            "--app-approval",
            "/a/b\n.json",
            "/a/\u{202e}b.json",
        ] {
            assert!(ProfilePath::try_from(bad).is_err(), "{bad:?}");
        }
        assert!(ProfilePath::try_from(format!("/{}", "a".repeat(320))).is_err());
    }

    #[test]
    fn org_add_builds_its_words() {
        let path = "/example/Downloads/acme profile (1) é.json";
        assert_eq!(
            words(json!({ "kind": "orgAdd", "file": path })),
            ["org", "add", path]
        );
        assert_eq!(
            words(json!({ "kind": "orgAdd", "file": path, "forOtherAddresses": true })),
            ["org", "add", path, "--for-other-addresses"]
        );
        assert_eq!(
            words(json!({ "kind": "orgAdd", "file": path, "appApproval": crate::allowlist::ID })),
            ["org", "add", path, "--app-approval", crate::allowlist::ID]
        );
    }

    #[test]
    fn org_calls_build_cores_words() {
        assert_eq!(words(json!({ "kind": "orgList" })), ["org", "list"]);
        assert_eq!(
            words(json!({ "kind": "orgShow", "organisation": "acme" })),
            ["org", "show", "acme"]
        );
        assert_eq!(
            words(json!({ "kind": "orgCheck", "organisation": "acme" })),
            ["org", "check", "acme"]
        );
        assert_eq!(
            words(json!({ "kind": "orgUpdate", "organisation": "acme" })),
            ["org", "update", "acme"]
        );
        assert_eq!(
            words(
                json!({ "kind": "orgUpdate", "organisation": "acme", "source": "/example/new one.json" })
            ),
            ["org", "update", "acme", "--source", "/example/new one.json"]
        );
        assert_eq!(
            words(json!({ "kind": "orgRemove", "organisation": "acme" })),
            ["org", "remove", "acme"]
        );
        assert_eq!(
            words(
                json!({ "kind": "orgRemove", "organisation": "acme", "appApproval": crate::allowlist::ID })
            ),
            [
                "org",
                "remove",
                "acme",
                "--app-approval",
                crate::allowlist::ID
            ]
        );
    }

    #[test]
    fn org_calls_refuse_what_is_no_path_or_word_and_no_contents_can_be_passed() {
        for bad in [
            json!({ "kind": "orgAdd", "file": "relative.json" }),
            json!({ "kind": "orgAdd", "file": "/a/../b.json" }),
            json!({ "kind": "orgAdd", "file": "/a.json", "contents": "{}" }),
            json!({ "kind": "orgAdd", "file": "/a.json", "appApproval": "not an id" }),
            json!({ "kind": "orgUpdate", "organisation": "con" }),
            json!({ "kind": "orgUpdate", "organisation": "acme", "source": "x.json" }),
            json!({ "kind": "orgRemove", "organisation": "NOT A WORD" }),
            json!({ "kind": "orgCheck", "organisation": "acme/gmail" }),
        ] {
            assert!(call(bad.clone()).is_err(), "{bad}");
        }
    }

    #[test]
    fn org_changes_are_prepared_then_answered_only_for_the_change_prepared() {
        let plain = call(json!({ "kind": "orgAdd", "file": "/a.json" })).expect("a call");
        let approved = call(
            json!({ "kind": "orgAdd", "file": "/a.json", "appApproval": crate::allowlist::ID }),
        )
        .expect("a call");
        assert!(plain.prepares_change());
        assert!(!approved.prepares_change());
        let (id, answered) = approved.answers_app_approval().expect("it answers one");
        assert_eq!(id.as_str(), crate::allowlist::ID);
        assert_eq!(answered, plain);
        for read in [
            json!({ "kind": "orgList" }),
            json!({ "kind": "orgShow", "organisation": "acme" }),
            json!({ "kind": "orgCheck", "organisation": "acme" }),
        ] {
            let read = call(read).expect("a call");
            assert!(!read.prepares_change());
            assert!(read.answers_app_approval().is_none());
        }
    }

    #[test]
    fn every_tenant_call_needs_0_37_0_and_goes_to_its_product_with_its_pins() {
        assert_eq!(TENANTS_VERSION, "0.37.0");
        let mut seen = 0;
        for (sample, value) in samples() {
            if !sample.is_tenant() {
                assert!(sample.tenant_words().is_err(), "{value}");
                continue;
            }
            seen += 1;
            assert_eq!(sample.needs(), Some(TENANTS_VERSION), "{value}");
            let built = sample.words().expect("it builds");
            assert_eq!(
                built,
                crate::allowlist::bounded_for_app_approval(
                    sample.tenant_words().expect("it builds")
                ),
                "{value}"
            );
            // The AI accounts and adoption's second half are the event service's: the rest are core's.
            let events = matches!(
                sample,
                Call::EventsTenantAdopt { .. }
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
            );
            assert_eq!(
                built.product,
                if events {
                    Product::EventsDaemon
                } else {
                    Product::Core
                },
                "{value}"
            );
            assert_eq!(
                built.shape,
                if events { Shape::Bare } else { Shape::Envelope },
                "{value}"
            );
            assert!(built.pins, "{value}");
            // No contents ride on stdin, and only a profile's change or a move comes back waiting.
            assert_eq!(
                sample.prepares_change(),
                sample.prepares_org_change() || sample.prepares_tenant_move(),
                "{value}"
            );
            assert!(sample.input().is_none(), "{value}");
        }
        assert_eq!(seen, 51);
    }

    #[test]
    fn account_names_build_cores_words_word_for_word() {
        assert_eq!(
            words(json!({ "kind": "accountNames" })),
            ["account", "names"]
        );
        assert_eq!(
            words(json!({
                "kind": "accountName",
                "accountKind": "gmail",
                "id": "rgc/gmail",
                "label": "Larkspur billing",
                "identity": "billing@larkspur.example"
            })),
            [
                "account",
                "name",
                "gmail",
                "rgc/gmail",
                "Larkspur billing",
                "--identity",
                "billing@larkspur.example"
            ]
        );
        assert_eq!(
            words(json!({
                "kind": "accountName",
                "accountKind": "slack",
                "id": "cue/slack",
                "label": "Northwind chat",
                "identity": "Northwind · as Mira Lane"
            })),
            [
                "account",
                "name",
                "slack",
                "cue/slack",
                "Northwind chat",
                "--identity",
                "Northwind · as Mira Lane"
            ]
        );
        // A key says nobody's account, so its name is kept by its id alone.
        assert_eq!(
            words(json!({
                "kind": "accountName",
                "accountKind": "ai",
                "id": "openrouter",
                "label": "OpenRouter — team key"
            })),
            [
                "account",
                "name",
                "ai",
                "openrouter",
                "OpenRouter — team key"
            ]
        );
        assert_eq!(
            words(json!({
                "kind": "accountName",
                "accountKind": "linear",
                "id": "lnc_AAAAAAAAAAAAAAAA",
                "label": "Northwind issues",
                "identity": "mira@northwind.example"
            })),
            [
                "account",
                "name",
                "linear",
                "lnc_AAAAAAAAAAAAAAAA",
                "Northwind issues",
                "--identity",
                "mira@northwind.example"
            ]
        );
        assert_eq!(
            words(
                json!({ "kind": "accountNameReset", "accountKind": "whatsapp", "id": "cue/whatsapp" })
            ),
            ["account", "name", "whatsapp", "cue/whatsapp", "--reset"]
        );
        assert_eq!(
            words(json!({ "kind": "accountNameReset", "accountKind": "ai", "id": "claude" })),
            ["account", "name", "ai", "claude", "--reset"]
        );
        // Each is core's, read or applied at once: nothing comes back waiting, and nothing rides on stdin.
        for value in [
            json!({ "kind": "accountNames" }),
            json!({ "kind": "accountName", "accountKind": "gmail", "id": "rgc/gmail", "label": "Billing" }),
            json!({ "kind": "accountNameReset", "accountKind": "gmail", "id": "rgc/gmail" }),
        ] {
            let sample = call(value.clone()).expect("a call");
            let built = sample.words().expect("it builds");
            assert_eq!(built.product, Product::Core, "{value}");
            assert!(!sample.prepares_change(), "{value}");
            assert!(sample.input().is_none(), "{value}");
            assert_eq!(sample.needs(), Some(TENANTS_VERSION), "{value}");
        }
    }

    #[test]
    fn an_account_label_is_plain_text_of_one_to_sixty_characters() {
        assert!(AccountLabel::try_from("Larkspur billing").is_ok());
        assert!(AccountLabel::try_from("é".repeat(60)).is_ok());
        for bad in [
            String::new(),
            " ".to_string(),
            " Billing".to_string(),
            "Billing ".to_string(),
            "é".repeat(61),
            "--reset".to_string(),
            "-x".to_string(),
            "a\nb".to_string(),
            "a\tb".to_string(),
            "a\u{202e}b".to_string(),
            "a\u{200b}b".to_string(),
        ] {
            assert!(AccountLabel::try_from(bad.clone()).is_err(), "{bad:?}");
        }
        assert!(AccountIdentity::try_from("Northwind · as Mira Lane").is_ok());
        for bad in ["", "--reset", "a\u{2066}b", " mira@northwind.example"] {
            assert!(AccountIdentity::try_from(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn account_names_refuse_a_name_its_kind_does_not_take_and_anything_unknown() {
        for bad in [
            // A label the grammar refuses.
            json!({ "kind": "accountName", "accountKind": "gmail", "id": "rgc/gmail", "label": "--identity" }),
            json!({ "kind": "accountName", "accountKind": "gmail", "id": "rgc/gmail", "label": "a".repeat(61) }),
            json!({ "kind": "accountName", "accountKind": "gmail", "id": "rgc/gmail", "label": "a\u{202e}b" }),
            json!({ "kind": "accountName", "accountKind": "gmail", "id": "rgc/gmail", "label": "x", "identity": "--reset" }),
            // No such kind, an id that is no account's, and no label.
            json!({ "kind": "accountName", "accountKind": "teams", "id": "rgc/gmail", "label": "x" }),
            json!({ "kind": "accountName", "accountKind": "gmail", "id": "../gmail", "label": "x" }),
            json!({ "kind": "accountName", "accountKind": "gmail", "id": "rgc/gmail" }),
            // Nothing else rides with them: not a reset flag, not a stray field.
            json!({ "kind": "accountName", "accountKind": "gmail", "id": "rgc/gmail", "label": "x", "reset": true }),
            json!({ "kind": "accountNames", "json": true }),
        ] {
            assert!(call(bad.clone()).is_err(), "{bad}");
        }
        // Each id is some account's, but not one of that kind's: refused before a word is built.
        for (kind, id) in [
            ("gmail", "lnc_AAAAAAAAAAAAAAAA"),
            ("ai", "laya"),
            ("linear", "rgc/gmail"),
            ("linear", "claude"),
            ("ai", "rgc/gmail"),
            ("ai", "lnc_AAAAAAAAAAAAAAAA"),
        ] {
            let named =
                call(json!({ "kind": "accountName", "accountKind": kind, "id": id, "label": "x" }))
                    .expect("each half is well formed");
            assert!(named.words().is_err(), "{kind} {id}");
            let reset = call(json!({ "kind": "accountNameReset", "accountKind": kind, "id": id }))
                .expect("each half is well formed");
            assert!(reset.words().is_err(), "{kind} {id}");
        }
    }
}
