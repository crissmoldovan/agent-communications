//! Search on this machine (0.35.0, design 2026-10-26-local-search §8): core's `search …`, the person's own commands,
//! in the app. What each person asked, found by words and by meaning, from what Agent Comms already had in
//! hand; their people; and the settings. None of it is an MCP tool (S13): only the person reads what Search keeps, at a
//! terminal or here.
//!
//! - **Reads:** `status` (content-free), `query`, `people`, `person` and `show`. A search's words are free text, passed
//!   as one word after `--`, so no option is read past them however they start (`runner::argv` puts `--json` and the
//!   pins before it).
//! - **Upkeep:** `index` and `rebuild`, each for a budget of seconds the call's timeout outlasts.
//! - **The person's own data:** `link`, `unlink` and `label`, which core applies at once; and since 0.37.0 Discover
//!   people's three (design 2026-11-20 §5, §7, §8): `add -`, a person kept with identities, its request on stdin;
//!   `aka`, the names someone is also known as, and one change to them; and `apart`, two handles kept apart, a pair
//!   forgotten, or the pairs listed.
//! - **Loosenings:** `on`, `accounts add` (one account, or from 0.37.0 several under one approval) and `model set` are
//!   prepared without an approval, and core answers with the preview; the person approves it in the app, and the same
//!   words go again with `--app-approval <id>` (the call's `appApproval`), only for the approval the app prepared for
//!   that very change (`connections::run_app_approval`), once. Where nothing attests the app, the prepared change opens
//!   in Terminal instead (`TerminalCommand::Change`).
//! - **Tightenings:** `off`, `accounts remove`, `model none` and `delete --all --confirm` apply at once, and never carry
//!   the app's approval.
//!
//! Every value is closed or checked here before a word is built (`grammar`): a person's id, a handle, the model server's
//! address on this machine, one of the reviewed models, Gmail or Slack, a direction, and numbers in core's ranges.

use crate::allowlist::{AccountName, ApprovalId, Call, EpochMs, Shape, Words};
use crate::grammar;
use crate::ipc::AppError;
use crate::launchers::Product;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::sync::LazyLock;
use std::time::Duration;

/// The first core with Search on this machine (0.35.0): an older one says "Needs 0.35.0 or later" (DA12).
pub const SEARCH_VERSION: &str = "0.35.0";

macro_rules! search_word {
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

search_word!(
    /// A person's id: `p_` and 26 of Crockford's letters, as `search people` lists them.
    PersonId,
    grammar::person_id,
    "a person's id"
);
search_word!(
    /// A handle: `email:<address>` or `slack:<team>/<user>`, as `search people` lists them.
    SearchHandle,
    grammar::search_handle,
    "a handle"
);
search_word!(
    /// A search's words: 1 to 500 characters, with no control, line break, bidi or invisible character.
    SearchText,
    grammar::search_query,
    "words to search for"
);
search_word!(
    /// The name a person gives someone: 1 to 80 characters, as `search label` takes it.
    PersonLabel,
    grammar::person_label,
    "a name for a person"
);
search_word!(
    /// Search's local model server: `http://127.0.0.1:<port>` or `http://[::1]:<port>`.
    ModelAddress,
    grammar::search_model_address,
    "a model server's address on this machine: http://127.0.0.1:<port> or http://[::1]:<port>"
);

/// A model of the reviewed list (S9), by the name Ollama lists it under (`search/models.ts`). Closed: a model off the
/// list, or a cloud one, is never named.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum SearchModel {
    #[serde(rename = "qwen3-embedding:0.6b")]
    Qwen,
    #[serde(rename = "embeddinggemma:latest")]
    Gemma,
    #[serde(rename = "bge-m3:latest")]
    Bge,
}

impl SearchModel {
    pub fn word(self) -> &'static str {
        match self {
            SearchModel::Qwen => "qwen3-embedding:0.6b",
            SearchModel::Gemma => "embeddinggemma:latest",
            SearchModel::Bge => "bge-m3:latest",
        }
    }
}

/// The channels Search keeps (S2): Gmail and Slack. Closed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SearchChannel {
    Gmail,
    Slack,
}

impl SearchChannel {
    pub fn word(self) -> &'static str {
        match self {
            SearchChannel::Gmail => "gmail",
            SearchChannel::Slack => "slack",
        }
    }
}

/// What a search looks through: what people asked (`in`), what was sent (`out`), or both. Closed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SearchDirection {
    In,
    Out,
    Any,
}

impl SearchDirection {
    pub fn word(self) -> &'static str {
        match self {
            SearchDirection::In => "in",
            SearchDirection::Out => "out",
            SearchDirection::Any => "any",
        }
    }
}

/// The most accounts one search names.
pub const SEARCH_ACCOUNTS_MAX: usize = 20;

/// The accounts a search is narrowed to: 1 to `SEARCH_ACCOUNTS_MAX` names, none twice, each its own `--account`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "Vec<AccountName>", into = "Vec<AccountName>")]
pub struct SearchAccounts(Vec<AccountName>);

impl TryFrom<Vec<AccountName>> for SearchAccounts {
    type Error = AppError;

    fn try_from(names: Vec<AccountName>) -> Result<Self, Self::Error> {
        let repeated = names
            .iter()
            .enumerate()
            .any(|(index, name)| names[..index].contains(name));
        if names.is_empty() || names.len() > SEARCH_ACCOUNTS_MAX || repeated {
            Err(AppError::refused(
                "a search names 1 to 20 accounts, each once",
            ))
        } else {
            Ok(SearchAccounts(names))
        }
    }
}

impl From<SearchAccounts> for Vec<AccountName> {
    fn from(names: SearchAccounts) -> Vec<AccountName> {
        names.0
    }
}

/// The most accounts one `search accounts add` keeps together.
pub const KEPT_ACCOUNTS_MAX: usize = 32;

/// The first core whose `search accounts add` takes several accounts, kept together under one approval (0.37.0). On an
/// older core the app keeps one account per change.
pub const SEARCH_SEVERAL_ACCOUNTS_VERSION: &str = "0.37.0";

/// The first core with `search fill` (0.37.0, design 2026-11-11-sub-navigation T2): People's Fill from the past 30
/// days. Like `tenants`, it takes the release's number when the version is bumped.
pub const SEARCH_FILL_VERSION: &str = "0.37.0";

/// The accounts one `search accounts add` keeps (0.37.0): 1 to `KEPT_ACCOUNTS_MAX` names, none twice, each checked as an
/// account's name and each its own word, in the order given. One approval covers all of them.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "Vec<AccountName>", into = "Vec<AccountName>")]
pub struct KeptAccounts(Vec<AccountName>);

impl KeptAccounts {
    /// Whether it names more than one account, which needs core 0.37.0 (`SEARCH_SEVERAL_ACCOUNTS_VERSION`).
    pub fn several(&self) -> bool {
        self.0.len() > 1
    }
}

impl TryFrom<Vec<AccountName>> for KeptAccounts {
    type Error = AppError;

    fn try_from(names: Vec<AccountName>) -> Result<Self, Self::Error> {
        let repeated = names
            .iter()
            .enumerate()
            .any(|(index, name)| names[..index].contains(name));
        if names.is_empty() || names.len() > KEPT_ACCOUNTS_MAX || repeated {
            Err(AppError::refused(
                "Search keeps 1 to 32 accounts in one change, each once",
            ))
        } else {
            Ok(KeptAccounts(names))
        }
    }
}

impl From<KeptAccounts> for Vec<AccountName> {
    fn from(names: KeptAccounts) -> Vec<AccountName> {
        names.0
    }
}

macro_rules! bounded {
    ($(#[$meta:meta])* $name:ident, $min:expr, $max:expr, $what:literal) => {
        $(#[$meta])*
        #[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
        #[serde(try_from = "u64", into = "u64")]
        pub struct $name(u64);

        impl TryFrom<u64> for $name {
            type Error = AppError;

            fn try_from(value: u64) -> Result<Self, Self::Error> {
                if ($min..=$max).contains(&value) {
                    Ok($name(value))
                } else {
                    Err(AppError::refused($what))
                }
            }
        }

        impl From<$name> for u64 {
            fn from(value: $name) -> u64 {
                value.0
            }
        }
    };
}

bounded!(
    /// How many hits one search shows: 1 to 50, core's `MAX_SEARCH_LIMIT`.
    QueryLimit,
    1,
    50,
    "a search shows 1 to 50 messages"
);
bounded!(
    /// How many of a person's messages one read shows: 1 to 200.
    PersonLimit,
    1,
    200,
    "a person's messages are read 1 to 200 at a time"
);
bounded!(
    /// How long one index run may make vectors, in seconds: 0 to 120 from the app (core takes up to 600).
    IndexBudget,
    0,
    120,
    "an index run lasts 0 to 120 seconds"
);

bounded!(
    /// How many reads one run of a fill makes, from the app: 1 to 20 (core takes up to 50).
    FillLimit,
    1,
    20,
    "a fill makes 1 to 20 reads a run"
);

/// The first core with profiles (0.37.0, discover people design 2026-11-20 §8): `search add`, `search aka` and `search
/// apart`. An older one says "Needs 0.37.0 or later" (DA12).
pub const SEARCH_PROFILES_VERSION: &str = "0.37.0";

/// The most identities one `search add` keeps, core's `MAX_ADD_IDENTITIES`.
pub const ADD_IDENTITIES_MAX: usize = 20;

/// The longest name a provider gives someone that `search add` takes from the app, in characters: core's
/// `MAX_NAME_CHARS`, past which it would cut the name.
pub const PROVIDER_NAME_MAX: usize = 200;

/// The most bytes a `search add` request is on core's stdin (`ADD_REQUEST_MAX_BYTES`, `search/command.ts`). The
/// bounds above keep the largest request the app can send well under it, which a test pins.
pub const ADD_REQUEST_MAX_BYTES: usize = 64 * 1024;

/// Where an identity was seen, as core's `PLACE` holds it: an account's id (`ibx_…`, `acc_…`), or a Linear connection's
/// (`lnc_` and 16 letters, digits, `_` and `-`).
static PLACE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(?:(?:ibx|acc)_[A-Za-z0-9]{1,64}|lnc_[A-Za-z0-9_-]{16})$").expect("a pattern")
});

fn identity_place(value: &str) -> bool {
    PLACE.is_match(value)
}

fn provider_name(value: &str) -> bool {
    grammar::provider_words(value, PROVIDER_NAME_MAX)
}

search_word!(
    /// Where an identity was seen (0.37.0): an account's id, or a Linear connection's, as core's `PLACE` holds it.
    IdentityPlace,
    identity_place,
    "a place an identity was seen: an account's id (ibx_…, acc_…) or a Linear connection's (lnc_…)"
);
search_word!(
    /// A provider's name for someone (0.37.0), kept beside the handle: at most 200 characters, none core refuses; empty,
    /// core keeps none.
    ProviderName,
    provider_name,
    "a provider's name for someone: at most 200 characters, with no control, line break or bidi character"
);

bounded!(
    /// How many messages, conversations or issues an identity was seen in, at one place: 0 to 1,000,000, core's
    /// `MAX_IDENTITY_COUNT`.
    IdentityCount,
    0,
    1_000_000,
    "an identity's count is a whole number from 0 to 1,000,000"
);

/// One identity `search add` keeps (0.37.0): its handle, the provider's name for it, where it was seen and how often.
/// Exactly these fields, as core's `closedShape` takes them.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SearchAddIdentity {
    handle: SearchHandle,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    name: Option<ProviderName>,
    place: IdentityPlace,
    count: IdentityCount,
}

/// What `search add -` reads on stdin (0.37.0, discover people design §8): an existing person's id, or none for a new
/// person; the name the person knows them by, as `search label` takes one; and 1 to `ADD_IDENTITIES_MAX` identities,
/// each handle named once in one place. Checked whole as it arrives, as core's `addRequestOf` checks it, so a request
/// core would refuse never constructs.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "RawSearchAddRequest", into = "RawSearchAddRequest")]
pub struct SearchAddRequest(RawSearchAddRequest);

/// `SearchAddRequest` as the window sends it: these fields and no other.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RawSearchAddRequest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    to: Option<PersonId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    label: Option<PersonLabel>,
    identities: Vec<SearchAddIdentity>,
}

impl TryFrom<RawSearchAddRequest> for SearchAddRequest {
    type Error = AppError;

    fn try_from(raw: RawSearchAddRequest) -> Result<Self, Self::Error> {
        if raw.identities.is_empty() || raw.identities.len() > ADD_IDENTITIES_MAX {
            return Err(AppError::refused(
                "a person is kept with 1 to 20 identities at a time",
            ));
        }
        let places: BTreeSet<(&str, &str)> = raw
            .identities
            .iter()
            .map(|each| (each.handle.as_str(), each.place.as_str()))
            .collect();
        if places.len() != raw.identities.len() {
            return Err(AppError::refused(
                "a person is kept with each handle named once in one place",
            ));
        }
        Ok(SearchAddRequest(raw))
    }
}

impl From<SearchAddRequest> for RawSearchAddRequest {
    fn from(request: SearchAddRequest) -> Self {
        request.0
    }
}

impl SearchAddRequest {
    /// The request as core reads it on stdin: compact JSON, one line.
    pub fn bytes(&self) -> Vec<u8> {
        serde_json::to_vec(&self.0).unwrap_or_default()
    }
}

/// Why two handles are kept apart, as `search apart --why` takes it: Not them, or one separated from the other (0.37.0,
/// discover people design §5). Closed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ApartWhy {
    NotThem,
    Separated,
}

impl ApartWhy {
    pub fn word(self) -> &'static str {
        match self {
            ApartWhy::NotThem => "not-them",
            ApartWhy::Separated => "separated",
        }
    }
}

/// `search apart`'s words, in one of its three forms, each checked whole: two handles kept apart, with why; a pair
/// forgotten; or the pairs listed, every one or a person's. A mixture of forms, or a form with a part missing, is
/// refused before a word is built.
fn apart_words(
    a: &Option<SearchHandle>,
    b: &Option<SearchHandle>,
    why: Option<ApartWhy>,
    forget: bool,
    list: bool,
    person: &Option<PersonId>,
) -> Result<Vec<String>, AppError> {
    if list {
        if a.is_some() || b.is_some() || why.is_some() || forget {
            return Err(AppError::refused(
                "a list of the pairs kept apart names no handle, no reason and nothing to forget",
            ));
        }
        let mut words = literal(&["search", "apart", "--list"]);
        option(
            &mut words,
            "--person",
            person.as_ref().map(|id| id.as_str().to_string()),
        );
        return Ok(words);
    }
    if person.is_some() {
        return Err(AppError::refused(
            "a person is named only to list their pairs kept apart",
        ));
    }
    let (Some(a), Some(b)) = (a, b) else {
        return Err(AppError::refused(
            "two handles are kept apart, or forgotten, together",
        ));
    };
    if a == b {
        return Err(AppError::refused(
            "a handle is never kept apart from itself",
        ));
    }
    if forget {
        if why.is_some() {
            return Err(AppError::refused("a pair forgotten takes no reason"));
        }
        return Ok(literal(&[
            "search",
            "apart",
            "--forget",
            a.as_str(),
            b.as_str(),
        ]));
    }
    let Some(why) = why else {
        return Err(AppError::refused(
            "two handles kept apart say why: not-them or separated",
        ));
    };
    Ok(literal(&[
        "search",
        "apart",
        a.as_str(),
        b.as_str(),
        "--why",
        why.word(),
    ]))
}

/// `search aka <person>`, and the one change to the names someone is known by when there is one: `--add=<name>`,
/// `--remove=<name>`, `--hide=<name>` or `--show=<name>`, one word with `=`, since core reads `--add -x` as two options
/// and a name may start with `-`. Two changes at once are refused, as core refuses them.
fn aka_words(
    person: &PersonId,
    changes: [(&str, &Option<PersonLabel>); 4],
) -> Result<Vec<String>, AppError> {
    let given: Vec<String> = changes
        .iter()
        .filter_map(|(flag, name)| {
            name.as_ref()
                .map(|name| format!("--{flag}={}", name.as_str()))
        })
        .collect();
    if given.len() > 1 {
        return Err(AppError::refused(
            "one change at a time: add, remove, hide or show one name",
        ));
    }
    let mut words = literal(&["search", "aka", person.as_str()]);
    words.extend(given);
    Ok(words)
}

/// A read's timeout: status asks the model server for its list, and the indexer may hold the lock a moment.
const READ_TIMEOUT: Duration = Duration::from_secs(30);
/// A search indexes for up to two seconds, then asks the local model for the question's vector, which may load it.
const QUERY_TIMEOUT: Duration = Duration::from_secs(60);
/// Delete everything waits up to 15 seconds for a run to stop, then removes the folder and the key.
const DELETE_TIMEOUT: Duration = Duration::from_secs(60);
/// What a fill would read is counted from 30 days of the activity record, which may take a moment on a busy Mac.
const FILL_PREVIEW_TIMEOUT: Duration = Duration::from_secs(60);
/// Keeping a person (`search add -`, 0.37.0) waits for the store's lock, which an index run or a fill may hold for a
/// while, then writes every identity: two minutes, as long as Discover people's reads are given.
pub const ADD_TIMEOUT: Duration = Duration::from_secs(120);
/// One read of a fill may take up to 45 seconds before core asks it to stop (`FILL_READ_TIMEOUT_MS`), and 2 more before
/// it is killed (`FILL_KILL_GRACE_MS`); core's own number of reads when none is given; and what a run is given beyond
/// its reads and the activity record it reads first, which the preview's timeout bounds.
const FILL_READ_SECONDS: u64 = 45 + 2;
const FILL_DEFAULT_LIMIT: u64 = 10;
const FILL_MARGIN: u64 = 30;
/// What an index run is given beyond its budget: taking the inbox, pruning, and the wait for the lock.
const INDEX_MARGIN: u64 = 30;
/// Core's own budget when none is given.
const DEFAULT_BUDGET: u64 = 30;

fn core(words: Vec<String>, timeout: Duration) -> Words {
    Words {
        product: Product::Core,
        words,
        shape: Shape::Envelope,
        pins: true,
        quiet_updates: true,
        timeout,
    }
}

fn literal(words: &[&str]) -> Vec<String> {
    words.iter().map(|word| word.to_string()).collect()
}

fn option(words: &mut Vec<String>, flag: &str, value: Option<String>) {
    if let Some(value) = value {
        words.extend([flag.to_string(), value]);
    }
}

fn ms(value: &Option<EpochMs>) -> Option<String> {
    value.map(|ms| u64::from(ms).to_string())
}

fn with_app_approval(mut words: Vec<String>, app_approval: &Option<ApprovalId>) -> Vec<String> {
    if let Some(id) = app_approval {
        words.extend(["--app-approval".to_string(), id.as_str().to_string()]);
    }
    words
}

fn index_words(sub: &str, budget: &Option<IndexBudget>) -> Words {
    let mut words = literal(&["search", sub]);
    option(
        &mut words,
        "--budget",
        budget.map(|seconds| u64::from(seconds).to_string()),
    );
    let seconds = budget.map(u64::from).unwrap_or(DEFAULT_BUDGET);
    core(words, Duration::from_secs(seconds + INDEX_MARGIN))
}

impl Call {
    /// Whether this is one of Search's calls.
    pub fn is_search(&self) -> bool {
        matches!(
            self,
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
                | Call::SearchApart { .. }
        )
    }

    /// A Search call's words: core's `search …`, its timeout, and nothing else. Any other call is refused here.
    pub fn search_words(&self) -> Result<Words, AppError> {
        Ok(match self {
            Call::SearchStatus {} => core(literal(&["search", "status"]), READ_TIMEOUT),
            Call::SearchQuery {
                text,
                person,
                accounts,
                channel,
                since,
                until,
                direction,
                limit,
            } => {
                if let (Some(since), Some(until)) = (since, until) {
                    if u64::from(*until) <= u64::from(*since) {
                        return Err(AppError::refused("a search's window ends after it starts"));
                    }
                }
                let mut words = literal(&["search", "query"]);
                option(
                    &mut words,
                    "--person",
                    person.as_ref().map(|id| id.as_str().to_string()),
                );
                for account in accounts.iter().flat_map(|names| names.0.iter()) {
                    words.extend(["--account".to_string(), account.as_str().to_string()]);
                }
                option(
                    &mut words,
                    "--channel",
                    channel.map(|channel| channel.word().to_string()),
                );
                option(&mut words, "--since", ms(since));
                option(&mut words, "--until", ms(until));
                option(
                    &mut words,
                    "--direction",
                    direction.map(|direction| direction.word().to_string()),
                );
                option(
                    &mut words,
                    "--limit",
                    limit.map(|limit| u64::from(limit).to_string()),
                );
                // The words last, after `--`: no option is read past it, so words that start with `-` stay words.
                words.extend(["--".to_string(), text.as_str().to_string()]);
                core(words, QUERY_TIMEOUT)
            }
            Call::SearchPeople { since } => {
                let mut words = literal(&["search", "people"]);
                option(&mut words, "--since", ms(since));
                core(words, READ_TIMEOUT)
            }
            Call::SearchPerson {
                person_id,
                since,
                limit,
            } => {
                let mut words = literal(&["search", "person", person_id.as_str()]);
                option(&mut words, "--since", ms(since));
                option(
                    &mut words,
                    "--limit",
                    limit.map(|limit| u64::from(limit).to_string()),
                );
                core(words, READ_TIMEOUT)
            }
            Call::SearchShow { source_id } => core(
                literal(&["search", "show", source_id.as_str()]),
                READ_TIMEOUT,
            ),
            Call::SearchIndex { budget } => index_words("index", budget),
            Call::SearchRebuild { budget } => index_words("rebuild", budget),
            Call::SearchLink {
                person_id,
                other_id,
                forget_apart,
            } => {
                if person_id == other_id {
                    return Err(AppError::refused(
                        "a person is already the same person as themselves",
                    ));
                }
                let mut words = literal(&["search", "link", person_id.as_str(), other_id.as_str()]);
                // Two people kept apart are joined only once the person said Join them anyway.
                if *forget_apart {
                    words.push("--forget-apart".to_string());
                }
                core(words, READ_TIMEOUT)
            }
            Call::SearchUnlink { handle } => core(
                literal(&["search", "unlink", handle.as_str()]),
                READ_TIMEOUT,
            ),
            Call::SearchLabel { person_id, label } => core(
                literal(&["search", "label", person_id.as_str(), "--", label.as_str()]),
                READ_TIMEOUT,
            ),
            Call::SearchOn { app_approval } => core(
                with_app_approval(literal(&["search", "on"]), app_approval),
                READ_TIMEOUT,
            ),
            Call::SearchOff {} => core(literal(&["search", "off"]), READ_TIMEOUT),
            Call::SearchAccountsAdd {
                accounts,
                app_approval,
            } => {
                // Each account its own word, in the order given: core keeps them together, under one approval.
                let mut words = literal(&["search", "accounts", "add"]);
                words.extend(accounts.0.iter().map(|name| name.as_str().to_string()));
                core(with_app_approval(words, app_approval), READ_TIMEOUT)
            }
            Call::SearchAccountsRemove { account } => core(
                literal(&["search", "accounts", "remove", account.as_str()]),
                READ_TIMEOUT,
            ),
            Call::SearchModelSet {
                address,
                model,
                app_approval,
            } => core(
                with_app_approval(
                    literal(&["search", "model", "set", address.as_str(), model.word()]),
                    app_approval,
                ),
                READ_TIMEOUT,
            ),
            Call::SearchModelNone {} => core(literal(&["search", "model", "none"]), READ_TIMEOUT),
            Call::SearchDeleteAll {} => core(
                literal(&["search", "delete", "--all", "--confirm"]),
                DELETE_TIMEOUT,
            ),
            // What a fill would read, by count: it reads nothing.
            Call::SearchFill {} => core(literal(&["search", "fill"]), FILL_PREVIEW_TIMEOUT),
            // The person said yes on People: up to `limit` reads, each through the account's own read.
            Call::SearchFillRun { limit } => {
                let mut words = literal(&["search", "fill", "--confirm"]);
                option(
                    &mut words,
                    "--limit",
                    limit.map(|limit| u64::from(limit).to_string()),
                );
                let reads = limit.map(u64::from).unwrap_or(FILL_DEFAULT_LIMIT);
                core(
                    words,
                    FILL_PREVIEW_TIMEOUT
                        + Duration::from_secs(reads * FILL_READ_SECONDS + FILL_MARGIN),
                )
            }
            // Discover people's Add (0.37.0): the request on stdin (`Call::input`), never a word; the workspace in view
            // is, so core holds every place to it.
            Call::SearchAdd { workspace, .. } => core(
                literal(&["search", "add", "-", "--workspace", workspace.as_str()]),
                ADD_TIMEOUT,
            ),
            Call::SearchAka {
                person_id,
                add,
                remove,
                hide,
                show,
            } => core(
                aka_words(
                    person_id,
                    [
                        ("add", add),
                        ("remove", remove),
                        ("hide", hide),
                        ("show", show),
                    ],
                )?,
                READ_TIMEOUT,
            ),
            Call::SearchApart {
                a,
                b,
                why,
                forget,
                list,
                person,
            } => core(
                apart_words(a, b, *why, *forget, *list, person)?,
                READ_TIMEOUT,
            ),
            _ => return Err(AppError::refused("that is not one of Search's calls")),
        })
    }

    /// Whether this Search call is a loosening the app prepares, and core answers with its preview: `on`, an account
    /// added, a model set — each without the app's approval.
    pub fn prepares_search_change(&self) -> bool {
        matches!(
            self,
            Call::SearchOn { app_approval: None }
                | Call::SearchAccountsAdd {
                    app_approval: None,
                    ..
                }
                | Call::SearchModelSet {
                    app_approval: None,
                    ..
                }
        )
    }

    /// A Search loosening the person approved in the app, and the change it answers: the same call without its
    /// `appApproval`, which is what the app prepared and `terminal::Prepared` recorded. None for every other call.
    pub fn answers_search_approval(&self) -> Option<(&ApprovalId, Call)> {
        match self {
            Call::SearchOn {
                app_approval: Some(id),
            } => Some((id, Call::SearchOn { app_approval: None })),
            Call::SearchAccountsAdd {
                accounts,
                app_approval: Some(id),
            } => Some((
                id,
                Call::SearchAccountsAdd {
                    accounts: accounts.clone(),
                    app_approval: None,
                },
            )),
            Call::SearchModelSet {
                address,
                model,
                app_approval: Some(id),
            } => Some((
                id,
                Call::SearchModelSet {
                    address: address.clone(),
                    model: *model,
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
    use crate::allowlist::{samples, ID, LINEAR_HANDLE, SEARCH_ADD_REQUEST, SINCE_MS};
    use crate::connections::run_app_approval;
    use crate::ipc::{CliResult, TerminalCommand};
    use crate::paths::Folders;
    use crate::terminal::{command_words, Prepared};
    use serde_json::{json, Value};

    const PERSON: &str = "p_K19FVJ41QS08HPWN3XC3RQ2K7B";
    const OTHER: &str = "p_8GE1HWF42A0071A07VARPJWX1D";

    fn call(value: Value) -> Call {
        serde_json::from_value(value.clone()).unwrap_or_else(|error| panic!("{value}: {error}"))
    }

    fn refused(value: Value) {
        assert!(
            serde_json::from_value::<Call>(value.clone()).is_err(),
            "{value} should be refused"
        );
    }

    fn built(value: Value) -> Words {
        let words = call(value.clone())
            .words()
            .unwrap_or_else(|error| panic!("{value}: {error}"));
        assert_eq!(words.product, Product::Core, "{value}");
        assert_eq!(words.shape, Shape::Envelope, "{value}");
        assert!(words.pins, "{value}");
        assert!(words.quiet_updates, "{value}");
        words
    }

    fn words(value: Value) -> Vec<String> {
        built(value).words
    }

    #[test]
    fn search_calls_build_core_s_words() {
        assert_eq!(
            words(json!({ "kind": "searchStatus" })),
            ["search", "status"]
        );
        assert_eq!(
            words(json!({ "kind": "searchQuery", "text": "invoices" })),
            ["search", "query", "--", "invoices"]
        );
        assert_eq!(
            words(json!({
                "kind": "searchQuery",
                "text": "-draft what did David ask?",
                "person": PERSON,
                "accounts": ["acme/gmail", "acme/slack"],
                "channel": "slack",
                "since": SINCE_MS,
                "until": SINCE_MS + 86_400_000,
                "direction": "any",
                "limit": 50
            })),
            [
                "search",
                "query",
                "--person",
                PERSON,
                "--account",
                "acme/gmail",
                "--account",
                "acme/slack",
                "--channel",
                "slack",
                "--since",
                "1792886400000",
                "--until",
                "1792972800000",
                "--direction",
                "any",
                "--limit",
                "50",
                "--",
                "-draft what did David ask?"
            ]
        );
        assert_eq!(
            words(json!({ "kind": "searchPeople" })),
            ["search", "people"]
        );
        assert_eq!(
            words(json!({ "kind": "searchPeople", "since": SINCE_MS })),
            ["search", "people", "--since", "1792886400000"]
        );
        assert_eq!(
            words(
                json!({ "kind": "searchPerson", "personId": PERSON, "since": SINCE_MS, "limit": 50 })
            ),
            [
                "search",
                "person",
                PERSON,
                "--since",
                "1792886400000",
                "--limit",
                "50"
            ]
        );
        assert_eq!(
            words(json!({ "kind": "searchShow", "sourceId": "C0EXAMPLE2/1792915200.000200" })),
            ["search", "show", "C0EXAMPLE2/1792915200.000200"]
        );
        assert_eq!(
            words(json!({ "kind": "searchIndex", "budget": 20 })),
            ["search", "index", "--budget", "20"]
        );
        assert_eq!(
            words(json!({ "kind": "searchRebuild" })),
            ["search", "rebuild"]
        );
        assert_eq!(
            words(json!({ "kind": "searchLink", "personId": PERSON, "otherId": OTHER })),
            ["search", "link", PERSON, OTHER]
        );
        // Joining two people kept apart, once the person said so: the pairs are forgotten with it.
        assert_eq!(
            words(
                json!({ "kind": "searchLink", "personId": PERSON, "otherId": OTHER, "forgetApart": true })
            ),
            ["search", "link", PERSON, OTHER, "--forget-apart"]
        );
        assert_eq!(
            words(
                json!({ "kind": "searchLink", "personId": PERSON, "otherId": OTHER, "forgetApart": false })
            ),
            ["search", "link", PERSON, OTHER]
        );
        assert_eq!(
            words(json!({ "kind": "searchUnlink", "handle": "slack:T0ACME/U0DAVID" })),
            ["search", "unlink", "slack:T0ACME/U0DAVID"]
        );
        assert_eq!(
            words(json!({ "kind": "searchLabel", "personId": PERSON, "label": "David Park" })),
            ["search", "label", PERSON, "--", "David Park"]
        );
        assert_eq!(words(json!({ "kind": "searchOn" })), ["search", "on"]);
        assert_eq!(
            words(json!({ "kind": "searchOn", "appApproval": ID })),
            ["search", "on", "--app-approval", ID]
        );
        assert_eq!(words(json!({ "kind": "searchOff" })), ["search", "off"]);
        assert_eq!(
            words(json!({ "kind": "searchAccountsAdd", "accounts": ["acme/slack"] })),
            ["search", "accounts", "add", "acme/slack"]
        );
        assert_eq!(
            words(
                json!({ "kind": "searchAccountsAdd", "accounts": ["acme/slack"], "appApproval": ID })
            ),
            [
                "search",
                "accounts",
                "add",
                "acme/slack",
                "--app-approval",
                ID
            ]
        );
        // Several (0.37.0): each its own word, in the order given, and the app's approval after them.
        assert_eq!(
            words(
                json!({ "kind": "searchAccountsAdd", "accounts": ["acme/slack", "acme/gmail", "beta/gmail"] })
            ),
            [
                "search",
                "accounts",
                "add",
                "acme/slack",
                "acme/gmail",
                "beta/gmail"
            ]
        );
        assert_eq!(
            words(json!({
                "kind": "searchAccountsAdd",
                "accounts": ["acme/gmail", "acme/slack"],
                "appApproval": ID
            })),
            [
                "search",
                "accounts",
                "add",
                "acme/gmail",
                "acme/slack",
                "--app-approval",
                ID
            ]
        );
        assert_eq!(
            words(json!({ "kind": "searchAccountsRemove", "account": "acme/gmail" })),
            ["search", "accounts", "remove", "acme/gmail"]
        );
        assert_eq!(
            words(
                json!({ "kind": "searchModelSet", "address": "http://127.0.0.1:11434", "model": "qwen3-embedding:0.6b" })
            ),
            [
                "search",
                "model",
                "set",
                "http://127.0.0.1:11434",
                "qwen3-embedding:0.6b"
            ]
        );
        assert_eq!(
            words(json!({
                "kind": "searchModelSet",
                "address": "http://[::1]:8080",
                "model": "bge-m3:latest",
                "appApproval": ID
            })),
            [
                "search",
                "model",
                "set",
                "http://[::1]:8080",
                "bge-m3:latest",
                "--app-approval",
                ID
            ]
        );
        assert_eq!(
            words(json!({ "kind": "searchModelNone" })),
            ["search", "model", "none"]
        );
        assert_eq!(
            words(json!({ "kind": "searchDeleteAll" })),
            ["search", "delete", "--all", "--confirm"]
        );
        // Fill from the past 30 days: what it would read, then the person's yes, a few reads a run.
        assert_eq!(words(json!({ "kind": "searchFill" })), ["search", "fill"]);
        assert_eq!(
            words(json!({ "kind": "searchFillRun" })),
            ["search", "fill", "--confirm"]
        );
        assert_eq!(
            words(json!({ "kind": "searchFillRun", "limit": 5 })),
            ["search", "fill", "--confirm", "--limit", "5"]
        );
        // Discover people's three (0.37.0): a person kept, their names, and handles kept apart.
        assert_eq!(
            words(
                json!({ "kind": "searchAdd", "workspace": "acme", "request": SEARCH_ADD_REQUEST.clone() })
            ),
            ["search", "add", "-", "--workspace", "acme"]
        );
        assert_eq!(
            words(json!({ "kind": "searchAka", "personId": PERSON })),
            ["search", "aka", PERSON]
        );
        for change in ["add", "remove", "hide", "show"] {
            assert_eq!(
                words(json!({ "kind": "searchAka", "personId": PERSON, change: "Dana R." })),
                ["search", "aka", PERSON, &format!("--{change}=Dana R.")]
            );
        }
        assert_eq!(
            words(json!({
                "kind": "searchApart",
                "a": "email:dana@acme.example",
                "b": LINEAR_HANDLE,
                "why": "not-them"
            })),
            [
                "search",
                "apart",
                "email:dana@acme.example",
                LINEAR_HANDLE,
                "--why",
                "not-them"
            ]
        );
        assert_eq!(
            words(json!({
                "kind": "searchApart",
                "a": "slack:T0ACME/U0DANA",
                "b": "email:dana@acme.example",
                "why": "separated"
            })),
            [
                "search",
                "apart",
                "slack:T0ACME/U0DANA",
                "email:dana@acme.example",
                "--why",
                "separated"
            ]
        );
        assert_eq!(
            words(json!({
                "kind": "searchApart",
                "a": "email:dana@acme.example",
                "b": "slack:T0ACME/U0DANA",
                "forget": true
            })),
            [
                "search",
                "apart",
                "--forget",
                "email:dana@acme.example",
                "slack:T0ACME/U0DANA"
            ]
        );
        assert_eq!(
            words(json!({ "kind": "searchApart", "list": true })),
            ["search", "apart", "--list"]
        );
        assert_eq!(
            words(json!({ "kind": "searchApart", "list": true, "person": PERSON })),
            ["search", "apart", "--list", "--person", PERSON]
        );
    }

    #[test]
    fn a_search_s_words_go_after_the_options_json_and_pins() {
        let folders = Folders {
            config_dir: "/example/home/.config/agent-communications".into(),
            state_dir: "/example/home/.config/agent-communications/state".into(),
            data_dir: "/example/home/.local/share/agent-communications".into(),
            secrets_dir: "/example/home/.config/agent-communications/secrets".into(),
        };
        let program = crate::launchers::Program {
            program: "/example/home/.local/share/agent-communications/launch/core".into(),
            leading: vec![],
        };
        let query = built(json!({ "kind": "searchQuery", "text": "--json", "limit": 5 }));
        let mut expected = vec![
            program.program.clone(),
            "search".into(),
            "query".into(),
            "--limit".into(),
            "5".into(),
            "--json".into(),
        ];
        expected.extend(folders.pins());
        expected.extend(["--".into(), "--json".into()]);
        assert_eq!(
            crate::runner::argv(&query, &program, &folders, true),
            expected
        );
        // The label too; and a call with no `--` keeps `--json` and the pins at the end.
        let label = built(json!({ "kind": "searchLabel", "personId": PERSON, "label": "-dash" }));
        let line = crate::runner::argv(&label, &program, &folders, true);
        assert_eq!(&line[line.len() - 2..], ["--", "-dash"]);
        // A name someone is also known as is one word with its option (0.37.0): one that starts with `-`, or is `--json`,
        // stays the option's value, before `--json` and the pins.
        for name in ["-dash", "--json", "--"] {
            let aka = built(json!({ "kind": "searchAka", "personId": PERSON, "add": name }));
            let mut expected = vec![
                program.program.clone(),
                "search".into(),
                "aka".into(),
                PERSON.into(),
                format!("--add={name}"),
                "--json".into(),
            ];
            expected.extend(folders.pins());
            assert_eq!(
                crate::runner::argv(&aka, &program, &folders, true),
                expected
            );
        }
        let status = built(json!({ "kind": "searchStatus" }));
        assert!(crate::runner::argv(&status, &program, &folders, true).ends_with(&folders.pins()));
    }

    #[test]
    fn search_calls_have_timeouts_their_work_outlasts() {
        assert_eq!(
            built(json!({ "kind": "searchStatus" })).timeout,
            Duration::from_secs(30)
        );
        assert_eq!(
            built(json!({ "kind": "searchQuery", "text": "x" })).timeout,
            Duration::from_secs(60)
        );
        assert_eq!(
            built(json!({ "kind": "searchIndex", "budget": 20 })).timeout,
            Duration::from_secs(50)
        );
        assert_eq!(
            built(json!({ "kind": "searchIndex" })).timeout,
            Duration::from_secs(60)
        );
        assert_eq!(
            built(json!({ "kind": "searchRebuild", "budget": 120 })).timeout,
            Duration::from_secs(150)
        );
        assert_eq!(
            built(json!({ "kind": "searchDeleteAll" })).timeout,
            Duration::from_secs(60)
        );
        // A fill's run outlasts reading 30 days of the activity record, as the preview's does, and every read it may
        // make: each asked to stop by core after 45 seconds, and killed 2 seconds later.
        assert_eq!(
            built(json!({ "kind": "searchFill" })).timeout,
            Duration::from_secs(60)
        );
        assert_eq!(
            built(json!({ "kind": "searchFillRun", "limit": 5 })).timeout,
            Duration::from_secs(60 + 5 * (45 + 2) + 30)
        );
        assert_eq!(
            built(json!({ "kind": "searchFillRun" })).timeout,
            Duration::from_secs(60 + 10 * (45 + 2) + 30)
        );
        // Keeping a person waits for the store's lock: two minutes, past the 90 seconds Discover people's agent is given,
        // as its other call with a document on stdin is (0.37.0). Its names and kept-apart pairs are a moment's work.
        let add = built(
            json!({ "kind": "searchAdd", "workspace": "acme", "request": SEARCH_ADD_REQUEST.clone() }),
        );
        assert_eq!(add.timeout, Duration::from_secs(120));
        assert!(add.timeout > Duration::from_secs(90));
        assert_eq!(ADD_TIMEOUT, add.timeout);
        for value in [
            json!({ "kind": "searchAka", "personId": PERSON }),
            json!({ "kind": "searchAka", "personId": PERSON, "hide": "dana" }),
            json!({ "kind": "searchApart", "list": true }),
            json!({ "kind": "searchApart", "a": "email:dana@acme.example", "b": "slack:T0ACME/U0DANA", "why": "not-them" }),
            json!({ "kind": "searchApart", "a": "email:dana@acme.example", "b": "slack:T0ACME/U0DANA", "forget": true }),
        ] {
            assert_eq!(
                built(value.clone()).timeout,
                Duration::from_secs(30),
                "{value}"
            );
        }
    }

    #[test]
    fn search_calls_refuse_what_core_would_not_take() {
        // A search's words: control, bidi and invisible characters, and more than 500.
        for text in [
            "",
            "   ",
            "invoice\nBcc",
            "invoice\tx",
            "x\u{202e}y",
            "x\u{200b}y",
            "x\u{2028}y",
            "x\u{1b}[31m",
        ] {
            refused(json!({ "kind": "searchQuery", "text": text }));
        }
        refused(json!({ "kind": "searchQuery", "text": "é".repeat(501) }));
        assert!(serde_json::from_value::<Call>(
            json!({ "kind": "searchQuery", "text": "é".repeat(500) })
        )
        .is_ok());
        // Its filters: a person's id, accounts each once, Gmail or Slack, a direction, the limit, the times.
        for (field, value) in [
            ("person", json!("p_short")),
            ("person", json!("david")),
            ("accounts", json!([])),
            ("accounts", json!(["acme/gmail", "acme/gmail"])),
            ("accounts", json!(["Acme/Gmail"])),
            ("accounts", json!("acme/gmail")),
            ("channel", json!("whatsapp")),
            ("channel", json!("resend")),
            ("direction", json!("both")),
            ("limit", json!(0)),
            ("limit", json!(51)),
            ("since", json!(0)),
            ("until", json!("7d")),
        ] {
            let mut value_json = json!({ "kind": "searchQuery", "text": "invoices" });
            value_json[field] = value;
            refused(value_json);
        }
        let many: Vec<String> = (0..21).map(|n| format!("acme/gmail-n{n}")).collect();
        refused(json!({ "kind": "searchQuery", "text": "x", "accounts": many }));
        assert_eq!(
            call(
                json!({ "kind": "searchQuery", "text": "x", "since": SINCE_MS, "until": SINCE_MS })
            )
            .words()
            .expect_err("a window that ends where it starts")
            .code,
            "APP_REFUSED"
        );
        refused(json!({ "kind": "searchQuery", "text": "x", "args": ["--json"] }));
        refused(json!({ "kind": "searchQuery" }));
        // A person, a handle, a label, a message's id.
        refused(json!({ "kind": "searchPerson", "personId": "p_0123456789abcdefghjkmnpqrs" }));
        refused(json!({ "kind": "searchPerson", "personId": PERSON, "limit": 201 }));
        refused(json!({ "kind": "searchUnlink", "handle": "david@example.com" }));
        refused(json!({ "kind": "searchUnlink", "handle": "email:david@example.com --json" }));
        refused(json!({ "kind": "searchLabel", "personId": PERSON, "label": " David" }));
        refused(json!({ "kind": "searchLabel", "personId": PERSON, "label": "D".repeat(81) }));
        refused(json!({ "kind": "searchLabel", "personId": PERSON, "label": "Da\u{202e}vid" }));
        refused(json!({ "kind": "searchShow", "sourceId": "../x" }));
        refused(json!({ "kind": "searchShow", "sourceId": "-x" }));
        assert_eq!(
            call(json!({ "kind": "searchLink", "personId": PERSON, "otherId": PERSON }))
                .words()
                .expect_err("one person")
                .code,
            "APP_REFUSED"
        );
        // Upkeep's budget, from the app.
        refused(json!({ "kind": "searchIndex", "budget": 121 }));
        refused(json!({ "kind": "searchRebuild", "budget": -1 }));
        // The model: on this machine, from the reviewed list, never a cloud one, never another name.
        for address in [
            "http://localhost:11434",
            "https://127.0.0.1:11434",
            "http://10.0.0.2:11434",
            "http://127.0.0.1:11434/v1/systemone",
            "http://127.0.0.1",
        ] {
            refused(
                json!({ "kind": "searchModelSet", "address": address, "model": "qwen3-embedding:0.6b" }),
            );
        }
        for model in [
            "qwen3-embedding",
            "nomic-embed-text",
            "gpt-oss:120b-cloud",
            "bge-m3",
            "",
        ] {
            refused(
                json!({ "kind": "searchModelSet", "address": "http://127.0.0.1:11434", "model": model }),
            );
        }
        refused(json!({ "kind": "searchModelSet", "address": "http://127.0.0.1:11434" }));
        // Accounts by name; a tightening never carries the app's approval, and nothing carries `--approval`.
        refused(json!({ "kind": "searchAccountsAdd", "accounts": ["Acme/Gmail"] }));
        refused(json!({ "kind": "searchAccountsAdd", "accounts": ["acme/gmail", "Acme/Slack"] }));
        // Accounts, never one bare name: the list is the call's only shape (0.37.0).
        refused(json!({ "kind": "searchAccountsAdd", "account": "acme/gmail" }));
        refused(json!({ "kind": "searchAccountsAdd", "accounts": "acme/gmail" }));
        refused(json!({ "kind": "searchAccountsAdd" }));
        refused(
            json!({ "kind": "searchAccountsRemove", "account": "acme/gmail", "appApproval": ID }),
        );
        refused(json!({ "kind": "searchOff", "appApproval": ID }));
        refused(json!({ "kind": "searchModelNone", "appApproval": ID }));
        refused(json!({ "kind": "searchDeleteAll", "appApproval": ID }));
        refused(json!({ "kind": "searchOn", "approval": ID }));
        refused(json!({ "kind": "searchOn", "appApproval": "ap_short" }));
        // Delete everything takes nothing: `--all --confirm` are the call's own.
        refused(json!({ "kind": "searchDeleteAll", "all": true }));
        // A fill: its reads from 1 to 20 a run; `--confirm` is the run's own, never a field; no span from the app.
        refused(json!({ "kind": "searchFillRun", "limit": 0 }));
        refused(json!({ "kind": "searchFillRun", "limit": 21 }));
        refused(json!({ "kind": "searchFillRun", "confirm": false }));
        refused(json!({ "kind": "searchFill", "confirm": true }));
        refused(json!({ "kind": "searchFill", "limit": 5 }));
        refused(json!({ "kind": "searchFillRun", "since": "90d" }));
        refused(json!({ "kind": "searchFillRun", "appApproval": ID }));
        // No agent search: nothing here is a call an MCP tool could stand for, and there is no `searchAgents`.
        refused(json!({ "kind": "searchSessions", "on": true }));
    }

    #[test]
    fn search_s_loosenings_prepare_and_are_approved_in_the_app_only_for_the_change_prepared() {
        for (prepare, approve) in [
            (
                json!({ "kind": "searchOn" }),
                json!({ "kind": "searchOn", "appApproval": ID }),
            ),
            (
                json!({ "kind": "searchAccountsAdd", "accounts": ["acme/slack"] }),
                json!({ "kind": "searchAccountsAdd", "accounts": ["acme/slack"], "appApproval": ID }),
            ),
            (
                json!({ "kind": "searchAccountsAdd", "accounts": ["acme/gmail", "acme/slack"] }),
                json!({
                    "kind": "searchAccountsAdd",
                    "accounts": ["acme/gmail", "acme/slack"],
                    "appApproval": ID
                }),
            ),
            (
                json!({ "kind": "searchModelSet", "address": "http://127.0.0.1:11434", "model": "embeddinggemma:latest" }),
                json!({
                    "kind": "searchModelSet",
                    "address": "http://127.0.0.1:11434",
                    "model": "embeddinggemma:latest",
                    "appApproval": ID
                }),
            ),
        ] {
            let needed = needed_for(&prepare);
            let prepare = call(prepare);
            let approve = call(approve);
            assert!(prepare.prepares_change(), "{prepare:?}");
            assert!(!approve.prepares_change(), "{approve:?}");
            assert_eq!(prepare.needs(), Some(needed));
            assert_eq!(approve.needs(), Some(needed));
            let (id, answered) = approve.answers_app_approval().expect("it answers one");
            assert_eq!(id.as_str(), ID);
            assert_eq!(answered, prepare);
            assert!(prepare.answers_app_approval().is_none());
            // The terminal opens only the prepared change, never one that carries the app's approval.
            let revoke = ApprovalId::try_from(ID.to_string()).expect("an id");
            assert!(command_words(&TerminalCommand::Change {
                call: prepare.clone(),
                revoke: revoke.clone(),
            })
            .is_ok());
            assert!(command_words(&TerminalCommand::Change {
                call: approve.clone(),
                revoke,
            })
            .is_err());
        }
        // Nothing else of Search prepares, answers an approval, or opens in the terminal.
        for (sample, value) in samples() {
            if !sample.is_search() {
                continue;
            }
            assert_eq!(sample.needs(), Some(needed_for(&value)), "{value}");
            let loosening = matches!(
                value["kind"].as_str(),
                Some("searchOn" | "searchAccountsAdd" | "searchModelSet")
            ) && value.get("appApproval").is_none();
            assert_eq!(sample.prepares_change(), loosening, "{value}");
        }
        let ok = || CliResult::Ok {
            exit: 0,
            data: json!({ "changed": true, "on": true }),
        };
        let pending = CliResult::ApprovalPending {
            approval_id: ID.into(),
            preview: "Keep the words of new messages agents read in acme/slack on this machine"
                .into(),
            expires_at: None,
            profile: None,
            label: None,
        };
        let add = json!({ "kind": "searchAccountsAdd", "accounts": ["acme/slack"] });
        let mut approved = add.clone();
        approved["appApproval"] = json!(ID);
        // Nothing prepared: refused, and nothing runs.
        let prepared = Prepared::default();
        assert!(
            run_app_approval(&prepared, &call(approved.clone()), || panic!(
                "it must not run"
            ))
            .is_err()
        );
        // Prepared for another account: refused.
        prepared.record(
            &call(json!({ "kind": "searchAccountsAdd", "accounts": ["acme/gmail"] })),
            &pending,
        );
        assert!(
            run_app_approval(&prepared, &call(approved.clone()), || panic!(
                "it must not run"
            ))
            .is_err()
        );
        // Prepared for this one: it runs, once.
        let prepared = Prepared::default();
        prepared.record(&call(add), &pending);
        assert!(matches!(
            run_app_approval(&prepared, &call(approved.clone()), ok).expect("it runs"),
            CliResult::Ok { .. }
        ));
        assert!(run_app_approval(&prepared, &call(approved), ok).is_err());
    }

    /// The core a Search call needs: 0.37.0 for several accounts kept at once, for a fill, and for profiles' three; 0.35.0
    /// for the rest.
    fn needed_for(value: &Value) -> &'static str {
        if matches!(value["kind"].as_str(), Some("searchFill" | "searchFillRun")) {
            SEARCH_FILL_VERSION
        } else if matches!(
            value["kind"].as_str(),
            Some("searchAdd" | "searchAka" | "searchApart")
        ) {
            SEARCH_PROFILES_VERSION
        } else if value["accounts"]
            .as_array()
            .is_some_and(|accounts| accounts.len() > 1)
            && value["kind"] == "searchAccountsAdd"
        {
            SEARCH_SEVERAL_ACCOUNTS_VERSION
        } else {
            SEARCH_VERSION
        }
    }

    #[test]
    fn several_accounts_are_kept_under_one_approval_1_to_32_each_once_and_need_0_37() {
        let names = |count: usize| -> Vec<String> {
            (0..count)
                .map(|index| format!("acme{index}/gmail"))
                .collect()
        };
        // 1 to 32 accounts, each its own word.
        for count in [1, 2, 31, KEPT_ACCOUNTS_MAX] {
            let accounts = names(count);
            let built = words(json!({ "kind": "searchAccountsAdd", "accounts": accounts }));
            assert_eq!(built[..3], ["search", "accounts", "add"]);
            assert_eq!(built[3..], accounts[..], "{count}");
        }
        assert_eq!(KEPT_ACCOUNTS_MAX, 32);
        // None, more than 32, or one named twice: refused before a word is built.
        refused(json!({ "kind": "searchAccountsAdd", "accounts": [] }));
        refused(json!({ "kind": "searchAccountsAdd", "accounts": names(KEPT_ACCOUNTS_MAX + 1) }));
        refused(
            json!({ "kind": "searchAccountsAdd", "accounts": ["acme/gmail", "acme/slack", "acme/gmail"] }),
        );
        refused(
            json!({ "kind": "searchAccountsAdd", "accounts": ["acme/gmail", "acme/gmail"], "appApproval": ID }),
        );
        // A word that is not an account's name, anywhere in the list, refuses the whole call.
        refused(json!({ "kind": "searchAccountsAdd", "accounts": ["acme/gmail", "--approval"] }));
        refused(json!({ "kind": "searchAccountsAdd", "accounts": ["acme/gmail", ""] }));
        // One account is Search's own call (0.35.0); several are what only core 0.37.0 reads.
        let one = call(json!({ "kind": "searchAccountsAdd", "accounts": ["acme/gmail"] }));
        let several =
            call(json!({ "kind": "searchAccountsAdd", "accounts": ["acme/gmail", "acme/slack"] }));
        let approved = call(json!({
            "kind": "searchAccountsAdd",
            "accounts": ["acme/gmail", "acme/slack"],
            "appApproval": ID
        }));
        assert_eq!(one.needs(), Some(SEARCH_VERSION));
        assert_eq!(several.needs(), Some(SEARCH_SEVERAL_ACCOUNTS_VERSION));
        // Joining two people kept apart anyway is what only core 0.37.0 reads; a plain join is Search's own.
        let link = call(
            json!({ "kind": "searchLink", "personId": "p_K19FVJ41QS08HPWN3XC3RQ2K7B", "otherId": "p_8GE1HWF42A0071A07VARPJWX1D" }),
        );
        let anyway = call(json!({
            "kind": "searchLink",
            "personId": "p_K19FVJ41QS08HPWN3XC3RQ2K7B",
            "otherId": "p_8GE1HWF42A0071A07VARPJWX1D",
            "forgetApart": true
        }));
        assert_eq!(link.needs(), Some(SEARCH_VERSION));
        assert_eq!(anyway.needs(), Some(SEARCH_PROFILES_VERSION));
        assert_eq!(approved.needs(), Some(SEARCH_SEVERAL_ACCOUNTS_VERSION));
        assert_eq!(SEARCH_SEVERAL_ACCOUNTS_VERSION, "0.37.0");
        assert!(!crate::version::at_least(
            "0.36.0",
            SEARCH_SEVERAL_ACCOUNTS_VERSION
        ));
        assert!(crate::version::at_least(
            "0.37.0",
            SEARCH_SEVERAL_ACCOUNTS_VERSION
        ));
        // The app's approval answers only the set it prepared: the same accounts, in the same order.
        let pending = CliResult::ApprovalPending {
            approval_id: ID.into(),
            preview: "Keep the words of new messages agents read in acme/gmail, acme/slack on this machine".into(),
            expires_at: None,
            profile: None,
            label: None,
        };
        let ok = || CliResult::Ok {
            exit: 0,
            data: json!({ "changed": true, "on": true }),
        };
        let prepared = Prepared::default();
        prepared.record(&one, &pending);
        assert!(run_app_approval(&prepared, &approved, || panic!("it must not run")).is_err());
        let prepared = Prepared::default();
        prepared.record(
            &call(json!({ "kind": "searchAccountsAdd", "accounts": ["acme/slack", "acme/gmail"] })),
            &pending,
        );
        assert!(run_app_approval(&prepared, &approved, || panic!("it must not run")).is_err());
        let prepared = Prepared::default();
        prepared.record(&several, &pending);
        assert!(matches!(
            run_app_approval(&prepared, &approved, ok).expect("it runs"),
            CliResult::Ok { .. }
        ));
        assert!(run_app_approval(&prepared, &approved, ok).is_err());
    }

    #[test]
    fn search_calls_need_0_35_0() {
        assert!(!crate::version::at_least("0.34.0", SEARCH_VERSION));
        assert!(crate::version::at_least("0.35.0", SEARCH_VERSION));
        assert!(crate::version::at_least(
            "0.35.0-feat-0.35-search-app",
            SEARCH_VERSION
        ));
        let mut seen = 0;
        for (sample, value) in samples() {
            if value["kind"]
                .as_str()
                .is_some_and(|kind| kind.starts_with("search"))
            {
                seen += 1;
                assert!(sample.is_search(), "{value}");
                // Only a person to keep rides on stdin (0.37.0): `search_add_rides_on_stdin_…`.
                assert_eq!(
                    sample.input().is_some(),
                    value["kind"] == "searchAdd",
                    "{value}"
                );
            } else {
                assert!(!sample.is_search(), "{value}");
                assert!(sample.search_words().is_err(), "{value}");
            }
        }
        // 26, and from 0.37.0 Fill from the past 30 days: its preview, and its run with and without a limit; and
        // profiles' three: a person kept, their names listed and one added, and a pair kept apart, forgotten and listed,
        // every one or a person's.
        assert_eq!(seen, 36);
        assert_eq!(SEARCH_PROFILES_VERSION, "0.37.0");
        assert!(!crate::version::at_least("0.36.9", SEARCH_PROFILES_VERSION));
        assert!(crate::version::at_least(
            "0.37.0-feat-0.37-dp-a",
            SEARCH_PROFILES_VERSION
        ));
    }

    /// The request as Discover people's Add sends it, changed by `change`.
    fn add(change: impl FnOnce(&mut Value)) -> Value {
        let mut request = SEARCH_ADD_REQUEST.clone();
        change(&mut request);
        json!({ "kind": "searchAdd", "workspace": ADD_WORKSPACE, "request": request })
    }

    /// The workspace in view the tests' Add names: a word no part of `SEARCH_ADD_REQUEST` holds, so a word built from the
    /// request would show.
    const ADD_WORKSPACE: &str = "northwind";

    /// `count` made-up identities, each its own handle in one mailbox.
    fn identities(count: usize) -> Vec<Value> {
        (0..count)
            .map(|index| {
                json!({ "handle": format!("email:dana{index}@acme.example"), "place": "ibx_A1b2C3", "count": index })
            })
            .collect()
    }

    /// Discover people's Add (0.37.0, discover people design §8): core's `search add -`, the request on stdin as compact
    /// JSON and never in argv, a change applied at once that prepares nothing, needing the core with profiles.
    #[test]
    fn search_add_rides_on_stdin_never_in_argv() {
        let value = add(|_| {});
        let adding = call(value.clone());
        let line = built(value.clone());
        assert_eq!(
            line.words,
            ["search", "add", "-", "--workspace", ADD_WORKSPACE]
        );
        let input = adding.input().expect("the request on stdin");
        assert_eq!(
            serde_json::from_slice::<Value>(&input).expect("json"),
            *SEARCH_ADD_REQUEST
        );
        assert!(!input.contains(&b'\n'), "compact JSON, one line");
        for word in &line.words {
            for marker in ["Dana", "acme", "ibx_", "lnc_", "linear:", "slack:"] {
                assert!(!word.contains(marker), "{word} names {marker}");
            }
        }
        assert!(!adding.prepares_change());
        assert!(adding.answers_app_approval().is_none());
        assert!(adding.stream_words().is_err(), "it does not stream");
        assert_eq!(adding.needs(), Some(SEARCH_PROFILES_VERSION));
        assert_eq!(serde_json::to_value(&adding).expect("json"), value);
        // More for someone already kept, with no label; a name of null is no name; an empty name is taken.
        let to_kept = call(add(|request| {
            request["to"] = json!(PERSON);
            request.as_object_mut().expect("an object").remove("label");
            request["identities"][0]["name"] = json!(null);
            request["identities"][1]["name"] = json!("");
        }));
        let sent: Value = serde_json::from_slice(&to_kept.input().expect("stdin")).expect("json");
        assert_eq!(sent["to"], PERSON);
        assert!(sent.get("label").is_none(), "{sent}");
        assert!(sent["identities"][0].get("name").is_none(), "{sent}");
        assert_eq!(sent["identities"][1]["name"], "");
        // The most: 20 identities; a count of a million; a name of 200; every kind of place.
        call(add(|request| request["identities"] = json!(identities(20))));
        call(add(|request| {
            request["identities"][0]["count"] = json!(1_000_000);
            request["identities"][0]["name"] = json!("é".repeat(200));
        }));
        for place in [
            "ibx_A",
            "acc_0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ01",
            "lnc_a-B_c0d1E2f3G4h5",
        ] {
            call(add(|request| {
                request["identities"][0]["place"] = json!(place)
            }));
        }
        // The same handle in two places is two identities.
        call(add(|request| {
            request["identities"][1]["handle"] = json!("email:dana@acme.example");
        }));
        // The largest request the app can send is well within the 64 KiB core reads on stdin.
        // A handle is at most 320 characters, as every word the app passes is (`grammar::LIMIT`).
        let longest_address = format!("email:{}@{}", "d".repeat(64), "a".repeat(249));
        let largest = call(add(|request| {
            request["label"] = json!("é".repeat(80));
            request["identities"] = json!((0..ADD_IDENTITIES_MAX)
                .map(|index| json!({
                    "handle": longest_address.clone(),
                    "name": "\u{10348}".repeat(PROVIDER_NAME_MAX),
                    "place": format!("acc_{index:0>64}"),
                    "count": 1_000_000
                }))
                .collect::<Vec<_>>());
        }));
        assert!(largest.input().expect("stdin").len() < ADD_REQUEST_MAX_BYTES);
    }

    /// Nothing reaches `search add` that core's `addRequestOf` would refuse: a closed shape, 1 to 20 identities, each a
    /// handle, a place an account or a Linear connection, a count of 0 to a million and each handle once in one place; a
    /// person's id; a label as `search label` takes one; and a provider's name of at most 200 with nothing core refuses.
    #[test]
    fn search_add_refuses_what_core_would_not_read() {
        type Change = Box<dyn FnOnce(&mut Value)>;
        fn change(each: impl FnOnce(&mut Value) + 'static) -> Change {
            Box::new(each)
        }
        let refusals: Vec<(&str, Change)> = vec![
            ("no identities", change(|r| r["identities"] = json!([]))),
            (
                "21 identities",
                change(|r| r["identities"] = json!(identities(21))),
            ),
            (
                "no identities field",
                change(|r| {
                    r.as_object_mut().expect("an object").remove("identities");
                }),
            ),
            ("an unknown field", change(|r| r["person"] = json!(PERSON))),
            (
                "an identity's unknown field",
                change(|r| r["identities"][0]["id"] = json!("U0DANA")),
            ),
            (
                "an identity without a place",
                change(|r| {
                    r["identities"][0]
                        .as_object_mut()
                        .expect("an object")
                        .remove("place");
                }),
            ),
            (
                "an identity without a count",
                change(|r| {
                    r["identities"][0]
                        .as_object_mut()
                        .expect("an object")
                        .remove("count");
                }),
            ),
            (
                "a count over a million",
                change(|r| r["identities"][0]["count"] = json!(1_000_001)),
            ),
            (
                "a count below zero",
                change(|r| r["identities"][0]["count"] = json!(-1)),
            ),
            (
                "a count with a fraction",
                change(|r| r["identities"][0]["count"] = json!(1.5)),
            ),
            (
                "a count as text",
                change(|r| r["identities"][0]["count"] = json!("12")),
            ),
            (
                "a place of a mailbox's name",
                change(|r| r["identities"][0]["place"] = json!("acme/gmail")),
            ),
            (
                "a place with no id",
                change(|r| r["identities"][0]["place"] = json!("ibx_")),
            ),
            (
                "a place of another kind",
                change(|r| r["identities"][0]["place"] = json!("box_A1b2C3")),
            ),
            (
                "a place with a hyphen",
                change(|r| r["identities"][0]["place"] = json!("ibx_A1-b2")),
            ),
            (
                "a place too long",
                change(|r| r["identities"][0]["place"] = json!(format!("acc_{}", "a".repeat(65)))),
            ),
            (
                "a short connection",
                change(|r| r["identities"][0]["place"] = json!("lnc_AAAAAAAAAAAAAAA")),
            ),
            (
                "a long connection",
                change(|r| r["identities"][0]["place"] = json!("lnc_AAAAAAAAAAAAAAAAA")),
            ),
            (
                "a place as an option",
                change(|r| r["identities"][0]["place"] = json!("-ibx_A1b2C3")),
            ),
            (
                "a bare address",
                change(|r| r["identities"][0]["handle"] = json!("dana@acme.example")),
            ),
            (
                "a handle in capitals",
                change(|r| r["identities"][2]["handle"] = json!(LINEAR_HANDLE.to_uppercase())),
            ),
            (
                "a handle as an option",
                change(|r| r["identities"][0]["handle"] = json!("--json")),
            ),
            (
                "one handle twice in one place",
                change(|r| {
                    r["identities"][1]["handle"] = json!("email:dana@acme.example");
                    r["identities"][1]["place"] = json!("ibx_A1b2C3");
                }),
            ),
            (
                "a name with a line break",
                change(|r| r["identities"][0]["name"] = json!("Dana\nReyes")),
            ),
            (
                "a name with a bidi override",
                change(|r| r["identities"][0]["name"] = json!("Da\u{202e}na")),
            ),
            (
                "a name of 201",
                change(|r| r["identities"][0]["name"] = json!("d".repeat(201))),
            ),
            (
                "a name as a number",
                change(|r| r["identities"][0]["name"] = json!(7)),
            ),
            (
                "a label with a space at its end",
                change(|r| r["label"] = json!("Dana Reyes ")),
            ),
            (
                "a label of 81",
                change(|r| r["label"] = json!("d".repeat(81))),
            ),
            (
                "a label with a tab",
                change(|r| r["label"] = json!("Dana\tReyes")),
            ),
            ("an empty label", change(|r| r["label"] = json!(""))),
            (
                "a person of the wrong shape",
                change(|r| r["to"] = json!("p_short")),
            ),
            (
                "a person as an option",
                change(|r| r["to"] = json!("--json")),
            ),
        ];
        for (what, each) in refusals {
            assert!(
                serde_json::from_value::<Call>(add(each)).is_err(),
                "{what} was accepted"
            );
        }
        // The workspace and the request are the call's two fields.
        refused(json!({ "kind": "searchAdd" }));
        refused(json!({ "kind": "searchAdd", "workspace": ADD_WORKSPACE }));
        refused(json!({ "kind": "searchAdd", "workspace": ADD_WORKSPACE, "request": "{}" }));
        refused(
            json!({ "kind": "searchAdd", "workspace": ADD_WORKSPACE, "request": SEARCH_ADD_REQUEST.clone(), "to": PERSON }),
        );
        refused(
            json!({ "kind": "searchAdd", "workspace": ADD_WORKSPACE, "request": SEARCH_ADD_REQUEST.clone(), "appApproval": ID }),
        );
    }

    /// Discover people's Add names the workspace in view (0.37.0, §3): one word, after `--workspace`, so core holds every
    /// identity's place to that workspace's own accounts and Linear connections. A call without one, a word that is not a
    /// workspace's, or a workspace inside the request — where core would read a second one — is refused before anything
    /// runs.
    #[test]
    fn search_add_names_the_workspace_in_view() {
        for workspace in ["acme", "personal", "northwind-2"] {
            let value = json!({ "kind": "searchAdd", "workspace": workspace, "request": SEARCH_ADD_REQUEST.clone() });
            assert_eq!(
                built(value.clone()).words,
                ["search", "add", "-", "--workspace", workspace]
            );
            let sent: Value =
                serde_json::from_slice(&call(value).input().expect("stdin")).expect("json");
            assert!(sent.get("workspace").is_none(), "{sent}");
        }
        refused(json!({ "kind": "searchAdd", "request": SEARCH_ADD_REQUEST.clone() }));
        for workspace in [
            json!(""),
            json!("Acme"),
            json!("acme corp"),
            json!("-acme"),
            json!("--json"),
            json!("acme --json"),
            json!("acme/gmail"),
            json!("con"),
            json!(null),
            json!(7),
            json!(["acme"]),
        ] {
            refused(
                json!({ "kind": "searchAdd", "workspace": workspace, "request": SEARCH_ADD_REQUEST.clone() }),
            );
        }
        refused(add(|request| request["workspace"] = json!("acme")));
    }

    /// The names someone is also known as (0.37.0, discover people design §7): `search aka <person>` lists them, and
    /// with one change adds, removes, hides or shows one, the name one word with its option. Two changes at once are
    /// refused before anything runs, as core refuses them; a name is checked as a label is.
    #[test]
    fn search_aka_makes_at_most_one_change() {
        let changes = ["add", "remove", "hide", "show"];
        for (index, first) in changes.iter().enumerate() {
            for second in &changes[index + 1..] {
                let value = json!({ "kind": "searchAka", "personId": PERSON, *first: "Dana", *second: "Dana R." });
                assert_eq!(
                    call(value.clone()).words().expect_err("two changes").code,
                    "APP_REFUSED",
                    "{value}"
                );
            }
        }
        assert_eq!(
            call(json!({
                "kind": "searchAka",
                "personId": PERSON,
                "add": "Dana",
                "remove": "Dana R.",
                "hide": "dana",
                "show": "D."
            }))
            .words()
            .expect_err("four changes")
            .code,
            "APP_REFUSED"
        );
        for change in changes {
            let value = json!({ "kind": "searchAka", "personId": PERSON, change: "Dana" });
            let aka = call(value.clone());
            assert!(!aka.prepares_change(), "{value}");
            assert!(aka.input().is_none(), "{value}");
            assert_eq!(aka.needs(), Some(SEARCH_PROFILES_VERSION), "{value}");
            assert_eq!(serde_json::to_value(&aka).expect("json"), value);
            for bad in [
                json!(""),
                json!(" Dana"),
                json!("Dana "),
                json!("Da\nna"),
                json!("Da\u{202e}na"),
                json!("Da\u{200b}na"),
                json!("d".repeat(81)),
                json!(7),
                json!(["Dana"]),
            ] {
                refused(json!({ "kind": "searchAka", "personId": PERSON, change: bad }));
            }
        }
        refused(json!({ "kind": "searchAka" }));
        refused(json!({ "kind": "searchAka", "personId": "p_short" }));
        refused(json!({ "kind": "searchAka", "personId": "-p_K19FVJ41QS08HPWN3XC3RQ2K7B" }));
        refused(json!({ "kind": "searchAka", "person": PERSON }));
        refused(json!({ "kind": "searchAka", "personId": PERSON, "rename": "Dana" }));
        refused(
            json!({ "kind": "searchAka", "personId": PERSON, "add": "Dana", "appApproval": ID }),
        );
    }

    /// Two handles kept apart (0.37.0, discover people design §5): kept with why, forgotten, or the pairs listed, each
    /// form whole. A handle with itself, a reason with a pair forgotten, handles or a reason with the list, a person
    /// without it, a missing handle or a missing reason: each refused before anything runs.
    #[test]
    fn search_apart_takes_one_of_its_three_forms_whole() {
        let a = "email:dana@acme.example";
        let b = "slack:T0ACME/U0DANA";
        for value in [
            json!({ "kind": "searchApart", "a": a, "b": b, "why": "not-them" }),
            json!({ "kind": "searchApart", "a": a, "b": LINEAR_HANDLE, "why": "separated" }),
            json!({ "kind": "searchApart", "a": a, "b": b, "forget": true }),
            json!({ "kind": "searchApart", "list": true }),
            json!({ "kind": "searchApart", "list": true, "person": PERSON }),
        ] {
            let apart = call(value.clone());
            assert!(apart.words().is_ok(), "{value}");
            assert!(!apart.prepares_change(), "{value}");
            assert!(apart.input().is_none(), "{value}");
            assert_eq!(apart.needs(), Some(SEARCH_PROFILES_VERSION), "{value}");
            assert_eq!(serde_json::to_value(&apart).expect("json"), value);
        }
        // `false` is as if it were left out.
        assert_eq!(
            words(
                json!({ "kind": "searchApart", "a": a, "b": b, "why": "not-them", "forget": false, "list": false })
            ),
            ["search", "apart", a, b, "--why", "not-them"]
        );
        for value in [
            json!({ "kind": "searchApart", "a": a, "b": a, "why": "not-them" }),
            json!({ "kind": "searchApart", "a": a, "b": a, "forget": true }),
            json!({ "kind": "searchApart", "a": a, "b": b, "why": "not-them", "forget": true }),
            json!({ "kind": "searchApart", "a": a, "b": b, "forget": true, "list": true }),
            json!({ "kind": "searchApart", "a": a, "list": true }),
            json!({ "kind": "searchApart", "b": b, "list": true }),
            json!({ "kind": "searchApart", "why": "separated", "list": true }),
            json!({ "kind": "searchApart", "forget": true, "list": true }),
            json!({ "kind": "searchApart", "a": a, "b": b, "why": "not-them", "person": PERSON }),
            json!({ "kind": "searchApart", "person": PERSON }),
            json!({ "kind": "searchApart", "a": a, "b": b }),
            json!({ "kind": "searchApart", "a": a, "why": "not-them" }),
            json!({ "kind": "searchApart", "b": b, "forget": true }),
            json!({ "kind": "searchApart" }),
        ] {
            assert_eq!(
                call(value.clone())
                    .words()
                    .expect_err("not one whole form")
                    .code,
                "APP_REFUSED",
                "{value}"
            );
        }
        for (field, bad) in [
            ("why", json!("both")),
            ("why", json!("not_them")),
            ("why", json!("Not-them")),
            ("a", json!("dana@acme.example")),
            ("a", json!("-email:dana@acme.example")),
            ("b", json!("slack:T0ACME")),
            ("b", json!("linear:0f8fad5b-d9cb-469f-a165-70867728950e")),
            ("forget", json!("yes")),
            ("list", json!(1)),
            ("person", json!("p_short")),
            ("pairs", json!([[a, b]])),
            ("appApproval", json!(ID)),
        ] {
            let mut value = json!({ "kind": "searchApart", "a": a, "b": b, "why": "not-them" });
            value[field] = bad;
            refused(value);
        }
    }
}
