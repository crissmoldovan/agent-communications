//! Your agents (0.34.0, spec 2026-10-26-desktop-0340 §3 B1): the label every agent message carries, changed in the app.
//! Core's `label word <word>`, `label name <name>` and `label rule add|remove <account> [--conversation <id>] [--kinds
//! <kind,…>] --as agent|me`. A loosening — a new word or name, an exception that sends messages as the person with no
//! tag, or one taken away that kept the tag — is prepared without an approval, and core answers with its preview; the
//! person then approves it in the app, and the same words go again with `--app-approval <id>` (the call's
//! `appApproval`), only for the approval the app prepared for that very change (`connections::run_app_approval`), once.
//! A tightening applies at once, and is never sent the flag: core refuses one that is (exit 64).
//!
//! Every value is closed or checked here before a word is built: the word is one of core's seven, the name holds none
//! of the characters core refuses in one, and the kinds are core's act kinds, each once.
//!
//! How agents sign (0.37.0, design 2026-10-15-agent-label L7 and L8; screens spec 2026-11-16 §6a): core's `label --icon
//! <emoji|none>` and `label --repeat-name on|off --account <account>`, prepared and approved in the app as the word is.
//! Core applies at once what only adds — an icon where there was none, the name repeated again — and refuses the app's
//! approval for it, as for every tightening.
//!
//! How agents sign's rows (0.37.0, L9; boards `settings.html#inline`, `workspace-settings.html#acc-agents`): core's
//! `label show <part> on|off|default [--account]`, an account's own `label name|word|--icon … --account`, a part back to
//! the defaults' value, and `label show reset --account`, each prepared and approved in the app as the word is. On a Mac
//! an approval of any of the label's changes answered in the app runs only once macOS has confirmed the device's owner,
//! with words built here from the call's kind and account alone (`label_reason`), and only for the approval the app
//! prepared for that very change (`app_approvals::guard`).

use crate::allowlist::{AccountName, ApprovalId, Call, SlackStyle};
use crate::app_approvals::{act_words, clean, FACT_LIMIT, REASON_LIMIT};
use crate::grammar;
use crate::ipc::AppError;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::sync::LazyLock;

/// The first core whose `label` changes take the app's own approval, `--app-approval` (0.34.0): an older one shows the
/// label read-only, with the line that asks for an update (DA12).
pub const LABEL_APP_APPROVAL_VERSION: &str = "0.34.0";

/// The first core that takes the label's icon and the name once, `label --icon` and `label --repeat-name` (0.37.0).
pub const LABEL_LOOK_VERSION: &str = "0.37.0";

/// The word after the person's name, as core lists them (`AGENT_LABEL_WORDS`). Closed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum LabelWord {
    #[serde(rename = "agent")]
    Agent,
    #[serde(rename = "assistant")]
    Assistant,
    #[serde(rename = "twin")]
    Twin,
    #[serde(rename = "minion")]
    Minion,
    #[serde(rename = "bot")]
    Bot,
    #[serde(rename = "fake")]
    Fake,
    #[serde(rename = "AI")]
    Ai,
}

impl LabelWord {
    /// The word as core takes it.
    pub fn word(self) -> &'static str {
        match self {
            LabelWord::Agent => "agent",
            LabelWord::Assistant => "assistant",
            LabelWord::Twin => "twin",
            LabelWord::Minion => "minion",
            LabelWord::Bot => "bot",
            LabelWord::Fake => "fake",
            LabelWord::Ai => "AI",
        }
    }
}

/// Who a kind of message appears to come from, as `--as` takes it: the agent, tagged, or the person, with no tag.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LabelIdentity {
    Agent,
    Me,
}

impl LabelIdentity {
    pub fn word(self) -> &'static str {
        match self {
            LabelIdentity::Agent => "agent",
            LabelIdentity::Me => "me",
        }
    }
}

/// The longest name the label takes: a Slack `username`'s 80 characters, core's `NAME_SETTING_LIMIT`.
const NAME_LIMIT: usize = 80;

/// What core refuses in a name (`FORBIDDEN_NAME_CHARACTERS`), so nobody can fake a second tag with one.
const FORBIDDEN_IN_NAME: &[char] = &['(', ')', '<', '>', '"', '@', ',', ';', ':', '\\'];

/// The kinds of message a label rule names, as core's `ACT_KINDS` lists them.
const KINDS: &[&str] = &["post", "reply", "reaction", "edit", "file", "send"];

/// A name as `label name` takes it: plain text, no space at either end, none of core's forbidden characters, and at
/// most 80 characters. Core checks it again, with the rest of its rules.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct LabelName(String);

impl LabelName {
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

fn label_name(value: &str) -> bool {
    grammar::plain(value)
        && value.trim() == value
        && value.chars().count() <= NAME_LIMIT
        && !value.chars().any(|c| FORBIDDEN_IN_NAME.contains(&c))
}

impl TryFrom<String> for LabelName {
    type Error = AppError;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        if label_name(&value) {
            Ok(LabelName(value))
        } else {
            Err(AppError::refused("that is not a name the label can carry"))
        }
    }
}

impl From<LabelName> for String {
    fn from(value: LabelName) -> String {
        value.0
    }
}

/// The kinds a rule is for, as `--kinds` takes them: a comma list of core's act kinds, each once, never empty.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct LabelKinds(String);

impl LabelKinds {
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

fn label_kinds(value: &str) -> bool {
    if !grammar::plain(value) {
        return false;
    }
    let listed: Vec<&str> = value.split(',').collect();
    listed.iter().all(|kind| KINDS.contains(kind))
        && listed
            .iter()
            .enumerate()
            .all(|(index, kind)| !listed[..index].contains(kind))
}

impl TryFrom<String> for LabelKinds {
    type Error = AppError;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        if label_kinds(&value) {
            Ok(LabelKinds(value))
        } else {
            Err(AppError::refused("that is not a list of kinds of message"))
        }
    }
}

impl From<LabelKinds> for String {
    fn from(value: LabelKinds) -> String {
        value.0
    }
}

/// What `--icon` takes for no icon at all.
const NO_ICON: &str = "none";

/// VS16 and ZWJ: the only characters an emoji may hold that Unicode counts as hidden (core's `EMOJI_JOINERS`).
const ICON_JOINERS: &[char] = &['\u{FE0F}', '\u{200D}'];

/// The longest emoji an icon may be, in code points, as core's `ICON_CODE_POINTS`.
const ICON_CODE_POINTS: usize = 12;

/// One pictograph, with VS16 and a skin tone or not, joined by ZWJ to more: core's `ICON_PATTERN`.
static ICON: LazyLock<Regex> = LazyLock::new(|| {
    let element = r"\p{Extended_Pictographic}\x{FE0F}?[\x{1F3FB}-\x{1F3FF}]?";
    Regex::new(&format!(r"^{element}(?:\x{{200D}}{element})*$")).expect("a pattern")
});

/// A code point this build's Unicode does not know, which nobody could see.
static UNASSIGNED: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\p{Cn}").expect("a pattern"));

fn label_icon(value: &str) -> bool {
    if value == NO_ICON {
        return true;
    }
    let shown: String = value
        .chars()
        .filter(|c| !ICON_JOINERS.contains(c))
        .collect();
    value.chars().count() <= ICON_CODE_POINTS
        && grammar::plain(&shown)
        && !UNASSIGNED.is_match(value)
        && ICON.is_match(value)
}

/// The label's icon as `label --icon` takes it (L7): exactly one emoji — no letter, digit, space, flag, keycap or hidden
/// character but VS16 and ZWJ — or `none`, which takes it away. Core checks it again, with the rest of its rules.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct LabelIcon(String);

impl LabelIcon {
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl TryFrom<String> for LabelIcon {
    type Error = AppError;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        if label_icon(&value) {
            Ok(LabelIcon(value))
        } else {
            Err(AppError::refused("that is not one emoji, or none"))
        }
    }
}

impl From<LabelIcon> for String {
    fn from(value: LabelIcon) -> String {
        value.0
    }
}

/// One part of the label (L9): the name, the word or the icon. Closed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LabelPart {
    Name,
    Word,
    Icon,
}

impl LabelPart {
    pub fn word(self) -> &'static str {
        match self {
            LabelPart::Name => "name",
            LabelPart::Word => "word",
            LabelPart::Icon => "icon",
        }
    }
}

/// Where a part's switch goes (L9): on, off, or back to what the defaults say — which, for the defaults, is on. Closed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LabelSwitch {
    On,
    Off,
    Default,
}

impl LabelSwitch {
    pub fn word(self) -> &'static str {
        match self {
            LabelSwitch::On => "on",
            LabelSwitch::Off => "off",
            LabelSwitch::Default => "default",
        }
    }
}

/// One account's own icon as `label --icon <emoji> --account` takes it (L9): exactly one emoji, checked as the label's
/// icon is. `none` is not one: an account shows no icon with `label show icon off`, and follows the default with
/// `labelAccountDefault`. Core checks it again, with the rest of its rules.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct AccountIcon(String);

impl AccountIcon {
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl TryFrom<String> for AccountIcon {
    type Error = AppError;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        if value != NO_ICON && label_icon(&value) {
            Ok(AccountIcon(value))
        } else {
            Err(AppError::refused("that is not one emoji"))
        }
    }
}

impl From<AccountIcon> for String {
    fn from(value: AccountIcon) -> String {
        value.0
    }
}

/// The most changes one batch holds, as core's `LABEL_APPLY_LIMIT`.
pub const LABEL_APPLY_LIMIT: usize = 64;

/// One change of a batch (How agents sign's draft, 2026-11-18; label design L10), each of closed or checked values, as
/// the one change it stands for is on its own: core `label apply`'s grammar, one word each.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "change", rename_all = "camelCase", deny_unknown_fields)]
pub enum LabelBatchChange {
    /// One part's switch, by default (no account) or on one account: `[<account>:]show.<part>=on|off|default`.
    Show {
        part: LabelPart,
        to: LabelSwitch,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        account: Option<AccountName>,
    },
    /// The defaults' word: `word=<word>`.
    Word { word: LabelWord },
    /// The defaults' name: `name=<name>`.
    Name { name: LabelName },
    /// The defaults' icon, or none: `icon=<emoji>|none`.
    Icon { icon: LabelIcon },
    /// One account's own word: `<account>:word=<word>`.
    AccountWord {
        account: AccountName,
        word: LabelWord,
    },
    /// One account's own name: `<account>:name=<name>`.
    AccountName {
        account: AccountName,
        name: LabelName,
    },
    /// One account's own icon: `<account>:icon=<emoji>`.
    AccountIcon {
        account: AccountName,
        icon: AccountIcon,
    },
    /// One part of one account back to the defaults' value: `<account>:word=default`, `name=`, `icon=default`.
    AccountDefault {
        account: AccountName,
        part: LabelPart,
    },
    /// One account given a tag of its own: `<account>:custom`.
    Custom { account: AccountName },
    /// One account back to the defaults, every switch and value: `<account>:reset`.
    Reset { account: AccountName },
    /// A Slack workspace's style: `<account>:style=app|labelled`.
    Style {
        account: AccountName,
        style: SlackStyle,
    },
}

impl LabelBatchChange {
    /// The account it is for; None for the defaults.
    fn account(&self) -> Option<&AccountName> {
        match self {
            LabelBatchChange::Show { account, .. } => account.as_ref(),
            LabelBatchChange::Word { .. }
            | LabelBatchChange::Name { .. }
            | LabelBatchChange::Icon { .. } => None,
            LabelBatchChange::AccountWord { account, .. }
            | LabelBatchChange::AccountName { account, .. }
            | LabelBatchChange::AccountIcon { account, .. }
            | LabelBatchChange::AccountDefault { account, .. }
            | LabelBatchChange::Custom { account }
            | LabelBatchChange::Reset { account }
            | LabelBatchChange::Style { account, .. } => Some(account),
        }
    }

    /// What it writes, as core keys it to refuse one thing changed twice: `show word`, `value name`, `custom`, `*`.
    fn writes(&self) -> String {
        match self {
            LabelBatchChange::Show { part, .. } => format!("show {}", part.word()),
            LabelBatchChange::Word { .. } | LabelBatchChange::AccountWord { .. } => {
                "value word".into()
            }
            LabelBatchChange::Name { .. } | LabelBatchChange::AccountName { .. } => {
                "value name".into()
            }
            LabelBatchChange::Icon { .. } | LabelBatchChange::AccountIcon { .. } => {
                "value icon".into()
            }
            LabelBatchChange::AccountDefault { part, .. } => format!("value {}", part.word()),
            LabelBatchChange::Custom { .. } => "custom".into(),
            LabelBatchChange::Reset { .. } => "*".into(),
            LabelBatchChange::Style { .. } => "style".into(),
        }
    }

    /// Its one word of core's `label apply`.
    pub fn word(&self) -> String {
        let at = |account: &AccountName| format!("{}:", account.as_str());
        let lead = self.account().map(at).unwrap_or_default();
        match self {
            LabelBatchChange::Show { part, to, .. } => {
                format!("{lead}show.{}={}", part.word(), to.word())
            }
            LabelBatchChange::Word { word } | LabelBatchChange::AccountWord { word, .. } => {
                format!("{lead}word={}", word.word())
            }
            LabelBatchChange::Name { name } | LabelBatchChange::AccountName { name, .. } => {
                format!("{lead}name={}", name.as_str())
            }
            LabelBatchChange::Icon { icon } => format!("icon={}", icon.as_str()),
            LabelBatchChange::AccountIcon { icon, .. } => format!("{lead}icon={}", icon.as_str()),
            LabelBatchChange::AccountDefault { part, .. } => match part {
                LabelPart::Name => format!("{lead}name="),
                LabelPart::Word => format!("{lead}word=default"),
                LabelPart::Icon => format!("{lead}icon=default"),
            },
            LabelBatchChange::Custom { .. } => format!("{lead}custom"),
            LabelBatchChange::Reset { .. } => format!("{lead}reset"),
            LabelBatchChange::Style { style, .. } => format!("{lead}style={}", style.word()),
        }
    }
}

/// The changes of one batch: at least one, at most `LABEL_APPLY_LIMIT`, and nothing changed twice — a part's switch or
/// value, an account's style or custom, or an account's reset beside anything else of it — as core refuses them.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "Vec<LabelBatchChange>", into = "Vec<LabelBatchChange>")]
pub struct LabelBatch(Vec<LabelBatchChange>);

impl LabelBatch {
    pub fn changes(&self) -> &[LabelBatchChange] {
        &self.0
    }

    /// Core's `label apply` words for it, one each.
    pub fn words(&self) -> Vec<String> {
        self.0.iter().map(LabelBatchChange::word).collect()
    }
}

/// What macOS asks before a batch is approved in the app (DA18, after review): every part that waits, in core's own words
/// from its answer to the prepare (`terminal::Prepared` records them; never the window's), each cut to `FACT_LIMIT` —
/// "change how agents sign: what the agent label shows by default: word off; the agent label on acme/gmail: the name
/// Jo Ops" — as many as fit, then "and N more".
pub fn batch_reason(waits: &[String]) -> String {
    const LEAD: &str = "change how agents sign: ";
    let named: Vec<String> = waits
        .iter()
        .map(|line| {
            let line = clean(line, FACT_LIMIT);
            let mut chars = line.chars();
            chars.next().map_or(String::new(), |first| {
                first.to_lowercase().chain(chars).collect::<String>()
            })
        })
        .filter(|line| !line.is_empty())
        .collect();
    if named.is_empty() {
        return format!(
            "{LEAD}{} {}",
            waits.len(),
            if waits.len() == 1 {
                "change"
            } else {
                "changes"
            }
        );
    }
    let fits = |shown: usize| {
        let more = named.len() - shown;
        let tail = if more == 0 {
            String::new()
        } else {
            format!("; and {more} more")
        };
        let said = format!("{LEAD}{}{tail}", named[..shown].join("; "));
        (said.chars().count() <= REASON_LIMIT).then_some(said)
    };
    (1..=named.len()).rev().find_map(fits).unwrap_or_else(|| {
        let more = named.len() - 1;
        let tail = if more == 0 {
            String::new()
        } else {
            format!("; and {more} more")
        };
        format!("{LEAD}{}{tail}", named[0])
    })
}

impl TryFrom<Vec<LabelBatchChange>> for LabelBatch {
    type Error = AppError;

    fn try_from(changes: Vec<LabelBatchChange>) -> Result<Self, Self::Error> {
        if changes.is_empty() || changes.len() > LABEL_APPLY_LIMIT {
            return Err(AppError::refused(
                "a batch holds from one to 64 changes to how agents sign",
            ));
        }
        let mut seen: Vec<(Option<&str>, String)> = Vec::new();
        for change in &changes {
            let account = change.account().map(AccountName::as_str);
            let writes = change.writes();
            let clash = seen.iter().any(|(other, what)| {
                *other == account && (*what == writes || what == "*" || writes == "*")
            });
            if clash {
                return Err(AppError::refused(
                    "a batch changes each thing once: say what it ends as, once",
                ));
            }
            seen.push((account, writes));
        }
        Ok(LabelBatch(changes))
    }
}

impl From<LabelBatch> for Vec<LabelBatchChange> {
    fn from(value: LabelBatch) -> Self {
        value.0
    }
}

/// `label apply <change>…`, then the app's approval if it has one (L10).
pub fn apply_words(changes: &LabelBatch, app_approval: &Option<ApprovalId>) -> Vec<String> {
    let mut words = vec!["apply".to_string()];
    words.extend(changes.words());
    words.extend(app_approval_words(app_approval));
    words
}

/// `label apply <change>… --dry-run`: what the batch would do, writing nothing (L10).
pub fn apply_preview_words(changes: &LabelBatch) -> Vec<String> {
    let mut words = vec!["apply".to_string()];
    words.extend(changes.words());
    words.push("--dry-run".to_string());
    words
}

/// `--account <account>`, when there is one.
fn account_words(account: Option<&AccountName>) -> Vec<String> {
    account
        .iter()
        .flat_map(|name| ["--account".to_string(), name.as_str().to_string()])
        .collect()
}

/// `label show <part> on|off|default [--account <account>]`, then the app's approval if it has one (L9).
pub fn show_words(
    part: LabelPart,
    to: LabelSwitch,
    account: Option<&AccountName>,
    app_approval: &Option<ApprovalId>,
) -> Vec<String> {
    let mut words = vec![
        "show".to_string(),
        part.word().to_string(),
        to.word().to_string(),
    ];
    words.extend(account_words(account));
    words.extend(app_approval_words(app_approval));
    words
}

/// One account's own value, or that part back to the defaults' (L9): `name <name>|--clear`, `word <word>|default`, or
/// `--icon <emoji>|default`, each `--account <account>`, then the app's approval if it has one.
pub fn account_value_words(
    part: LabelPart,
    value: Option<&str>,
    account: &AccountName,
    app_approval: &Option<ApprovalId>,
) -> Vec<String> {
    let mut words: Vec<String> = match (part, value) {
        (LabelPart::Name, Some(name)) => vec!["name".into(), name.into()],
        (LabelPart::Name, None) => vec!["name".into(), "--clear".into()],
        (LabelPart::Word, value) => vec!["word".into(), value.unwrap_or("default").into()],
        (LabelPart::Icon, value) => vec!["--icon".into(), value.unwrap_or("default").into()],
    };
    words.extend(account_words(Some(account)));
    words.extend(app_approval_words(app_approval));
    words
}

/// `label show reset --account <account>`, then the app's approval if it has one (L9).
pub fn reset_words(account: &AccountName, app_approval: &Option<ApprovalId>) -> Vec<String> {
    let mut words = vec!["show".to_string(), "reset".to_string()];
    words.extend(account_words(Some(account)));
    words.extend(app_approval_words(app_approval));
    words
}

/// `label --icon <emoji|none>`, then the app's approval if it has one.
pub fn icon_words(icon: &LabelIcon, app_approval: &Option<ApprovalId>) -> Vec<String> {
    let mut words = vec!["--icon".to_string(), icon.as_str().to_string()];
    words.extend(app_approval_words(app_approval));
    words
}

/// `label --repeat-name on|off --account <account>`, then the app's approval if it has one.
pub fn repeat_name_words(
    account: &AccountName,
    on: bool,
    app_approval: &Option<ApprovalId>,
) -> Vec<String> {
    let mut words = vec![
        "--repeat-name".to_string(),
        (if on { "on" } else { "off" }).to_string(),
        "--account".to_string(),
        account.as_str().to_string(),
    ];
    words.extend(app_approval_words(app_approval));
    words
}

/// `--app-approval <id>`, when the call carries the person's approval in the app.
pub fn app_approval_words(app_approval: &Option<ApprovalId>) -> Vec<String> {
    app_approval
        .iter()
        .flat_map(|id| ["--app-approval".to_string(), id.as_str().to_string()])
        .collect()
}

/// A rule's options after its account: `--conversation`, `--kinds`, `--as`, then the app's approval if it has one.
pub fn rule_words(
    conversation: Option<&str>,
    kinds: &Option<LabelKinds>,
    identity: LabelIdentity,
    app_approval: &Option<ApprovalId>,
) -> Vec<String> {
    let mut words = Vec::new();
    if let Some(conversation) = conversation {
        words.extend(["--conversation".to_string(), conversation.to_string()]);
    }
    if let Some(kinds) = kinds {
        words.extend(["--kinds".to_string(), kinds.as_str().to_string()]);
    }
    words.extend(["--as".to_string(), identity.word().to_string()]);
    words.extend(app_approval_words(app_approval));
    words
}

impl Call {
    /// A label change the person approved in the app, and the change it answers: the same call without its
    /// `appApproval`, which is what the app prepared and `terminal::Prepared` recorded. None for every other call.
    pub fn answers_label_approval(&self) -> Option<(&ApprovalId, Call)> {
        match self {
            Call::LabelWord {
                word,
                app_approval: Some(id),
            } => Some((
                id,
                Call::LabelWord {
                    word: *word,
                    app_approval: None,
                },
            )),
            Call::LabelName {
                name,
                app_approval: Some(id),
            } => Some((
                id,
                Call::LabelName {
                    name: name.clone(),
                    app_approval: None,
                },
            )),
            Call::LabelRuleAdd {
                account,
                conversation,
                kinds,
                identity,
                app_approval: Some(id),
            } => Some((
                id,
                Call::LabelRuleAdd {
                    account: account.clone(),
                    conversation: conversation.clone(),
                    kinds: kinds.clone(),
                    identity: *identity,
                    app_approval: None,
                },
            )),
            Call::LabelRuleRemove {
                account,
                conversation,
                kinds,
                identity,
                app_approval: Some(id),
            } => Some((
                id,
                Call::LabelRuleRemove {
                    account: account.clone(),
                    conversation: conversation.clone(),
                    kinds: kinds.clone(),
                    identity: *identity,
                    app_approval: None,
                },
            )),
            Call::LabelIcon {
                icon,
                app_approval: Some(id),
            } => Some((
                id,
                Call::LabelIcon {
                    icon: icon.clone(),
                    app_approval: None,
                },
            )),
            Call::LabelRepeatName {
                account,
                on,
                app_approval: Some(id),
            } => Some((
                id,
                Call::LabelRepeatName {
                    account: account.clone(),
                    on: *on,
                    app_approval: None,
                },
            )),
            Call::LabelShow {
                part,
                to,
                account,
                app_approval: Some(id),
            } => Some((
                id,
                Call::LabelShow {
                    part: *part,
                    to: *to,
                    account: account.clone(),
                    app_approval: None,
                },
            )),
            Call::LabelAccountName {
                account,
                name,
                app_approval: Some(id),
            } => Some((
                id,
                Call::LabelAccountName {
                    account: account.clone(),
                    name: name.clone(),
                    app_approval: None,
                },
            )),
            Call::LabelAccountWord {
                account,
                word,
                app_approval: Some(id),
            } => Some((
                id,
                Call::LabelAccountWord {
                    account: account.clone(),
                    word: *word,
                    app_approval: None,
                },
            )),
            Call::LabelAccountIcon {
                account,
                icon,
                app_approval: Some(id),
            } => Some((
                id,
                Call::LabelAccountIcon {
                    account: account.clone(),
                    icon: icon.clone(),
                    app_approval: None,
                },
            )),
            Call::LabelAccountDefault {
                account,
                part,
                app_approval: Some(id),
            } => Some((
                id,
                Call::LabelAccountDefault {
                    account: account.clone(),
                    part: *part,
                    app_approval: None,
                },
            )),
            Call::LabelReset {
                account,
                app_approval: Some(id),
            } => Some((
                id,
                Call::LabelReset {
                    account: account.clone(),
                    app_approval: None,
                },
            )),
            Call::LabelApply {
                changes,
                app_approval: Some(id),
            } => Some((
                id,
                Call::LabelApply {
                    changes: changes.clone(),
                    app_approval: None,
                },
            )),
            _ => None,
        }
    }

    /// The words macOS shows before a change to how agents sign, approved in the app, runs (DA18; How agents sign's rows,
    /// 2026-11-17, and its security review): each change in its own words — "stop showing the agent word for
    /// acme/gmail", "sign as "Jo Ops" for acme/gmail", "put acme/gmail's label back to the defaults" — built from the
    /// call's closed values alone, its account and name each through `clean` to `FACT_LIMIT`, never from the window or
    /// core's preview, so a script in the window cannot have the person approve one change in another's words. None for
    /// every other call, and for one that carries no approval, which only prepares.
    pub fn label_reason(&self) -> Option<String> {
        let at = |account: &AccountName| clean(account.as_str(), FACT_LIMIT);
        let said = match self {
            Call::LabelShow {
                part,
                to,
                account,
                app_approval: Some(_),
            } => {
                let part = part.word();
                match (account, to) {
                    (Some(account), LabelSwitch::Off) => {
                        format!("stop showing the agent {part} for {}", at(account))
                    }
                    (Some(account), LabelSwitch::On) => {
                        format!("show the agent {part} for {}", at(account))
                    }
                    (Some(account), LabelSwitch::Default) => {
                        format!(
                            "show the agent {part} for {} as the defaults say",
                            at(account)
                        )
                    }
                    (None, LabelSwitch::Off) => {
                        format!("turn off the agent {part} on every account")
                    }
                    (None, LabelSwitch::On | LabelSwitch::Default) => {
                        format!("turn on the agent {part} on every account")
                    }
                }
            }
            Call::LabelAccountName {
                account,
                name,
                app_approval: Some(_),
            } => format!(
                "sign as \"{}\" for {}",
                clean(name.as_str(), FACT_LIMIT),
                at(account)
            ),
            Call::LabelAccountWord {
                account,
                word,
                app_approval: Some(_),
            } => format!("sign with the word \"{}\" for {}", word.word(), at(account)),
            Call::LabelAccountIcon {
                account,
                icon,
                app_approval: Some(_),
            } => format!(
                "lead the agent label with {} for {}",
                clean(icon.as_str(), FACT_LIMIT),
                at(account)
            ),
            Call::LabelAccountDefault {
                account,
                part,
                app_approval: Some(_),
            } => format!(
                "put the agent {} for {} back to the default",
                part.word(),
                at(account)
            ),
            Call::LabelReset {
                account,
                app_approval: Some(_),
            } => format!("put {}'s label back to the defaults", at(account)),
            Call::LabelWord {
                word,
                app_approval: Some(_),
            } => format!("sign with the word \"{}\" on every account", word.word()),
            Call::LabelName {
                name,
                app_approval: Some(_),
            } => format!(
                "sign as \"{}\" on every account",
                clean(name.as_str(), FACT_LIMIT)
            ),
            Call::LabelIcon {
                icon,
                app_approval: Some(_),
            } => {
                if icon.as_str() == NO_ICON {
                    "take the icon off the agent label on every account".to_string()
                } else {
                    format!(
                        "lead the agent label with {} on every account",
                        clean(icon.as_str(), FACT_LIMIT)
                    )
                }
            }
            Call::LabelRepeatName {
                account,
                on,
                app_approval: Some(_),
            } => {
                if *on {
                    format!("put your name back in the agent label for {}", at(account))
                } else {
                    format!("leave your name out of the agent label for {}", at(account))
                }
            }
            Call::LabelRuleAdd {
                account,
                conversation,
                kinds,
                identity,
                app_approval: Some(_),
            } => {
                let what = kinds_words(kinds);
                let place = if conversation.is_some() {
                    " in one conversation"
                } else {
                    ""
                };
                match identity {
                    LabelIdentity::Me => format!(
                        "let {what} from {}{place} go as you, with no label",
                        at(account)
                    ),
                    LabelIdentity::Agent => {
                        format!("label {what} from {}{place} as your agent", at(account))
                    }
                }
            }
            Call::LabelRuleRemove {
                account,
                conversation,
                kinds,
                identity,
                app_approval: Some(_),
            } => {
                let what = kinds_words(kinds);
                let place = if conversation.is_some() {
                    " in one conversation"
                } else {
                    ""
                };
                match identity {
                    LabelIdentity::Me => {
                        format!("stop sending {what} from {}{place} as you", at(account))
                    }
                    LabelIdentity::Agent => format!(
                        "stop labelling {what} from {}{place} as your agent",
                        at(account)
                    ),
                }
            }
            Call::LabelStyleApproved { account, .. } => {
                format!("let agents post as you in {}, tagged", at(account))
            }
            // A batch (L10): one prompt for the whole set, in core's words for every part that waits, which `guard` takes
            // from `terminal::Prepared`; its count alone where core said none.
            Call::LabelApply {
                changes,
                app_approval: Some(_),
            } => {
                let count = changes.changes().len();
                format!(
                    "change how agents sign: {count} {}",
                    if count == 1 { "change" } else { "changes" }
                )
            }
            _ => return None,
        };
        Some(act_words(&said))
    }
}

/// The kinds of message a rule names, as a person says them: "replies and reactions", or "every message".
fn kinds_words(kinds: &Option<LabelKinds>) -> String {
    let Some(kinds) = kinds else {
        return "every message".to_string();
    };
    let words: Vec<&str> = kinds
        .as_str()
        .split(',')
        .map(|kind| match kind {
            "post" => "new posts",
            "reply" => "replies",
            "reaction" => "reactions",
            "edit" => "edits",
            "file" => "files",
            "send" => "new mail",
            other => other,
        })
        .collect();
    match words.as_slice() {
        [] => "every message".to_string(),
        [one] => (*one).to_string(),
        [rest @ .., last] => format!("{} and {last}", rest.join(", ")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::allowlist::{Words, ID};
    use crate::app_approvals::fake::FakeOwner;
    use crate::app_approvals::{guard, Presence, Shown};
    use crate::connections::run_app_approval;
    use crate::ipc::CliResult;
    use crate::launchers::Product;
    use crate::paths::Platform;
    use crate::terminal::{command_words, Prepared};
    use serde_json::{json, Value};

    fn call(value: Value) -> Call {
        serde_json::from_value(value.clone()).unwrap_or_else(|error| panic!("{value}: {error}"))
    }

    fn refused(value: Value) {
        assert!(
            serde_json::from_value::<Call>(value.clone()).is_err(),
            "{value} should be refused"
        );
    }

    fn words(value: Value) -> Vec<String> {
        let built = call(value.clone()).words().expect("it builds");
        assert_eq!(built.product, Product::Core, "{value}");
        assert!(built.pins, "{value}");
        built.words
    }

    #[test]
    fn label_changes_build_cores_words_with_the_app_approval_only_when_given() {
        assert_eq!(
            words(json!({ "kind": "labelWord", "word": "assistant" })),
            ["label", "word", "assistant"]
        );
        assert_eq!(
            words(json!({ "kind": "labelWord", "word": "AI", "appApproval": ID })),
            ["label", "word", "AI", "--app-approval", ID]
        );
        assert_eq!(
            words(json!({ "kind": "labelName", "name": "Jo Example" })),
            ["label", "name", "Jo Example"]
        );
        assert_eq!(
            words(json!({ "kind": "labelName", "name": "Jo Example", "appApproval": ID })),
            ["label", "name", "Jo Example", "--app-approval", ID]
        );
        assert_eq!(
            words(
                json!({ "kind": "labelRuleAdd", "account": "example/slack", "kinds": "reaction", "as": "me" })
            ),
            [
                "label",
                "rule",
                "add",
                "example/slack",
                "--kinds",
                "reaction",
                "--as",
                "me"
            ]
        );
        assert_eq!(
            words(json!({
                "kind": "labelRuleAdd",
                "account": "example/gmail",
                "conversation": "@example.com",
                "as": "me",
                "appApproval": ID
            })),
            [
                "label",
                "rule",
                "add",
                "example/gmail",
                "--conversation",
                "@example.com",
                "--as",
                "me",
                "--app-approval",
                ID
            ]
        );
        assert_eq!(
            words(json!({ "kind": "labelRuleRemove", "account": "example/slack", "as": "me" })),
            ["label", "rule", "remove", "example/slack", "--as", "me"]
        );
        assert_eq!(
            words(json!({
                "kind": "labelRuleRemove",
                "account": "example/slack",
                "conversation": "C0123ABCD",
                "kinds": "reply,reaction",
                "as": "agent",
                "appApproval": ID
            })),
            [
                "label",
                "rule",
                "remove",
                "example/slack",
                "--conversation",
                "C0123ABCD",
                "--kinds",
                "reply,reaction",
                "--as",
                "agent",
                "--app-approval",
                ID
            ]
        );
    }

    #[test]
    fn label_changes_refuse_what_core_would_not_take() {
        for word in ["Agent", "ai", "robot", "", "agent "] {
            refused(json!({ "kind": "labelWord", "word": word }));
        }
        for name in [
            "",
            " Jo",
            "Jo ",
            "Jo (agent)",
            "Jo <jo@example.com>",
            "Jo, Example",
            "Jo: Example",
            "Jo; Example",
            "\"Jo\"",
            "Jo\\Example",
            "-Jo",
            "Jo\u{202e}",
            "Jo\nExample",
        ] {
            refused(json!({ "kind": "labelName", "name": name }));
        }
        refused(json!({ "kind": "labelName", "name": "J".repeat(81) }));
        assert!(serde_json::from_value::<Call>(
            json!({ "kind": "labelName", "name": "J".repeat(80) })
        )
        .is_ok());
        for kinds in [
            "",
            "none",
            "delete",
            "reply,reply",
            "reply, reaction",
            "-reply",
            "reply,",
        ] {
            refused(
                json!({ "kind": "labelRuleAdd", "account": "example/slack", "kinds": kinds, "as": "me" }),
            );
        }
        refused(json!({ "kind": "labelRuleAdd", "account": "example/slack", "as": "you" }));
        refused(json!({ "kind": "labelRuleAdd", "account": "example/slack" }));
        refused(json!({ "kind": "labelRuleAdd", "account": "Example/Slack", "as": "me" }));
        refused(
            json!({ "kind": "labelRuleRemove", "account": "example/slack", "conversation": "#general", "as": "me" }),
        );
        refused(json!({ "kind": "labelWord", "word": "twin", "appApproval": "ap_short" }));
        refused(json!({ "kind": "labelWord", "word": "twin", "approval": ID }));
    }

    #[test]
    fn the_icon_and_the_name_once_build_cores_words_with_the_app_approval_only_when_given() {
        assert_eq!(
            words(json!({ "kind": "labelIcon", "icon": "🤖" })),
            ["label", "--icon", "🤖"]
        );
        assert_eq!(
            words(json!({ "kind": "labelIcon", "icon": "none", "appApproval": ID })),
            ["label", "--icon", "none", "--app-approval", ID]
        );
        assert_eq!(
            words(json!({ "kind": "labelIcon", "icon": "👩🏽\u{200d}💻" })),
            ["label", "--icon", "👩🏽\u{200d}💻"]
        );
        assert_eq!(
            words(json!({ "kind": "labelRepeatName", "account": "example/slack", "on": false })),
            [
                "label",
                "--repeat-name",
                "off",
                "--account",
                "example/slack"
            ]
        );
        assert_eq!(
            words(
                json!({ "kind": "labelRepeatName", "account": "example/slack", "on": true, "appApproval": ID })
            ),
            [
                "label",
                "--repeat-name",
                "on",
                "--account",
                "example/slack",
                "--app-approval",
                ID
            ]
        );
    }

    #[test]
    fn the_icon_and_the_name_once_refuse_what_core_would_not_take() {
        for icon in ["❤\u{fe0f}", "👍🏽", "🏳\u{fe0f}\u{200d}🌈", "©"] {
            assert!(
                serde_json::from_value::<Call>(json!({ "kind": "labelIcon", "icon": icon }))
                    .is_ok(),
                "{icon:?} was refused"
            );
        }
        for icon in [
            "",
            " ",
            "a",
            "AI",
            "1",
            "None",
            "-",
            "--clear",
            "#\u{fe0f}\u{20e3}",
            "🇬🇧",
            "🤖🤖",
            "🤖 ",
            " 🤖",
            "🏻",
            "\u{200d}🤖",
            "🤖\u{200d}",
            "🤖\u{200b}",
            "\u{202e}🤖",
            "🤖\u{1b}[31m",
            "🏴\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}",
            "\u{1faff}",
            "👨\u{200d}👩\u{200d}👧\u{200d}👦\u{200d}👨\u{200d}👩\u{200d}👧\u{200d}👦",
        ] {
            refused(json!({ "kind": "labelIcon", "icon": icon }));
        }
        refused(json!({ "kind": "labelIcon" }));
        refused(json!({ "kind": "labelIcon", "icon": null }));
        refused(json!({ "kind": "labelIcon", "icon": "🤖", "account": "example/slack" }));
        refused(json!({ "kind": "labelRepeatName", "account": "example/slack" }));
        refused(json!({ "kind": "labelRepeatName", "account": "example/slack", "on": "off" }));
        refused(json!({ "kind": "labelRepeatName", "on": false }));
        refused(json!({ "kind": "labelRepeatName", "account": "-x", "on": false }));
        refused(
            json!({ "kind": "labelRepeatName", "account": "example/slack", "on": false, "appApproval": "ap_short" }),
        );
    }

    #[test]
    fn the_icon_and_the_name_once_prepare_without_the_app_approval_and_need_0_37_0() {
        for (prepare, approve) in [
            (
                json!({ "kind": "labelIcon", "icon": "none" }),
                json!({ "kind": "labelIcon", "icon": "none", "appApproval": ID }),
            ),
            (
                json!({ "kind": "labelRepeatName", "account": "example/slack", "on": false }),
                json!({ "kind": "labelRepeatName", "account": "example/slack", "on": false, "appApproval": ID }),
            ),
        ] {
            let (prepare, approve) = (call(prepare), call(approve));
            assert!(prepare.prepares_change(), "{prepare:?}");
            assert!(!approve.prepares_change(), "{approve:?}");
            assert_eq!(prepare.needs(), Some(LABEL_LOOK_VERSION));
            assert_eq!(approve.needs(), Some(LABEL_LOOK_VERSION));
            let (id, answered) = approve.answers_app_approval().expect("it answers one");
            assert_eq!(id.as_str(), ID);
            assert_eq!(answered, prepare);
            assert!(prepare.answers_app_approval().is_none());
        }
        // An approval prepared for one icon, or one workspace's switch, answers no other.
        let pending = CliResult::ApprovalPending {
            approval_id: ID.into(),
            preview: "Take the emoji away from the front of the agent label".into(),
            expires_at: None,
            profile: None,
            label: None,
        };
        let prepared = Prepared::default();
        prepared.record(
            &call(json!({ "kind": "labelIcon", "icon": "👻" })),
            &pending,
        );
        assert!(run_app_approval(
            &prepared,
            &call(json!({ "kind": "labelIcon", "icon": "none", "appApproval": ID })),
            || panic!("it must not run")
        )
        .is_err());
        let prepared = Prepared::default();
        prepared.record(
            &call(json!({ "kind": "labelRepeatName", "account": "example/slack", "on": false })),
            &pending,
        );
        assert!(run_app_approval(
            &prepared,
            &call(json!({ "kind": "labelRepeatName", "account": "other/slack", "on": false, "appApproval": ID })),
            || panic!("it must not run")
        )
        .is_err());
    }

    #[test]
    fn the_parts_switches_and_an_accounts_own_values_build_cores_words() {
        for (value, expected) in [
            (
                json!({ "kind": "labelShow", "part": "word", "to": "off" }),
                vec!["label", "show", "word", "off"],
            ),
            (
                json!({ "kind": "labelShow", "part": "icon", "to": "on", "account": "example/gmail" }),
                vec!["label", "show", "icon", "on", "--account", "example/gmail"],
            ),
            (
                json!({ "kind": "labelShow", "part": "name", "to": "default", "account": "example/slack", "appApproval": ID }),
                vec![
                    "label",
                    "show",
                    "name",
                    "default",
                    "--account",
                    "example/slack",
                    "--app-approval",
                    ID,
                ],
            ),
            (
                json!({ "kind": "labelAccountName", "account": "example/gmail", "name": "Jo Ops" }),
                vec!["label", "name", "Jo Ops", "--account", "example/gmail"],
            ),
            (
                json!({ "kind": "labelAccountWord", "account": "example/gmail", "word": "twin", "appApproval": ID }),
                vec![
                    "label",
                    "word",
                    "twin",
                    "--account",
                    "example/gmail",
                    "--app-approval",
                    ID,
                ],
            ),
            (
                json!({ "kind": "labelAccountIcon", "account": "example/slack", "icon": "🦉" }),
                vec!["label", "--icon", "🦉", "--account", "example/slack"],
            ),
            (
                json!({ "kind": "labelAccountDefault", "account": "example/gmail", "part": "name" }),
                vec!["label", "name", "--clear", "--account", "example/gmail"],
            ),
            (
                json!({ "kind": "labelAccountDefault", "account": "example/gmail", "part": "word" }),
                vec!["label", "word", "default", "--account", "example/gmail"],
            ),
            (
                json!({ "kind": "labelAccountDefault", "account": "example/gmail", "part": "icon", "appApproval": ID }),
                vec![
                    "label",
                    "--icon",
                    "default",
                    "--account",
                    "example/gmail",
                    "--app-approval",
                    ID,
                ],
            ),
            (
                json!({ "kind": "labelReset", "account": "example/slack" }),
                vec!["label", "show", "reset", "--account", "example/slack"],
            ),
            (
                json!({ "kind": "labelCustom", "account": "example/gmail" }),
                vec!["label", "custom", "example/gmail"],
            ),
        ] {
            assert_eq!(words(value.clone()), expected, "{value}");
        }
    }

    #[test]
    fn the_parts_switches_and_an_accounts_own_values_refuse_what_core_would_not_take() {
        for value in [
            json!({ "kind": "labelShow", "part": "colour", "to": "off" }),
            json!({ "kind": "labelShow", "part": "word", "to": "maybe" }),
            json!({ "kind": "labelShow", "part": "word", "to": "OFF" }),
            json!({ "kind": "labelShow", "part": "word" }),
            json!({ "kind": "labelShow", "part": "word", "to": "off", "account": "-x" }),
            json!({ "kind": "labelShow", "part": "word", "to": "off", "appApproval": "ap_short" }),
            json!({ "kind": "labelAccountName", "account": "example/gmail", "name": "Jo (Ops)" }),
            json!({ "kind": "labelAccountName", "account": "example/gmail", "name": "" }),
            json!({ "kind": "labelAccountName", "name": "Jo Ops" }),
            json!({ "kind": "labelAccountWord", "account": "example/gmail", "word": "default" }),
            json!({ "kind": "labelAccountWord", "account": "example/gmail", "word": "robot" }),
            json!({ "kind": "labelAccountIcon", "account": "example/gmail", "icon": "none" }),
            json!({ "kind": "labelAccountIcon", "account": "example/gmail", "icon": "default" }),
            json!({ "kind": "labelAccountIcon", "account": "example/gmail", "icon": "🤖🤖" }),
            json!({ "kind": "labelAccountIcon", "account": "example/gmail", "icon": ":jo-agent:" }),
            json!({ "kind": "labelAccountDefault", "account": "example/gmail", "part": "all" }),
            json!({ "kind": "labelAccountDefault", "account": "example/gmail" }),
            json!({ "kind": "labelReset" }),
            json!({ "kind": "labelReset", "account": "example/gmail", "part": "word" }),
            // A custom label changes nothing that goes out: it names its account, and takes no approval.
            json!({ "kind": "labelCustom" }),
            json!({ "kind": "labelCustom", "account": "-x" }),
            json!({ "kind": "labelCustom", "account": "example/gmail", "appApproval": "ap_0123456789ABCDEFGHJKMNPQRS" }),
        ] {
            refused(value);
        }
    }

    /// Each L9 change as the app prepares it, the call that answers it in the app, and the words macOS shows.
    fn parts_owner_checked() -> Vec<(Value, Value, &'static str)> {
        vec![
            (
                json!({ "kind": "labelShow", "part": "word", "to": "off" }),
                json!({ "kind": "labelShow", "part": "word", "to": "off", "appApproval": ID }),
                "turn off the agent word on every account",
            ),
            (
                json!({ "kind": "labelShow", "part": "icon", "to": "off", "account": "example/gmail" }),
                json!({ "kind": "labelShow", "part": "icon", "to": "off", "account": "example/gmail", "appApproval": ID }),
                "stop showing the agent icon for example/gmail",
            ),
            (
                json!({ "kind": "labelAccountName", "account": "example/gmail", "name": "Jo Ops" }),
                json!({ "kind": "labelAccountName", "account": "example/gmail", "name": "Jo Ops", "appApproval": ID }),
                "sign as \"Jo Ops\" for example/gmail",
            ),
            (
                json!({ "kind": "labelAccountWord", "account": "example/slack", "word": "bot" }),
                json!({ "kind": "labelAccountWord", "account": "example/slack", "word": "bot", "appApproval": ID }),
                "sign with the word \"bot\" for example/slack",
            ),
            (
                json!({ "kind": "labelAccountIcon", "account": "example/slack", "icon": "🦉" }),
                json!({ "kind": "labelAccountIcon", "account": "example/slack", "icon": "🦉", "appApproval": ID }),
                "lead the agent label with 🦉 for example/slack",
            ),
            (
                json!({ "kind": "labelAccountDefault", "account": "example/slack", "part": "word" }),
                json!({ "kind": "labelAccountDefault", "account": "example/slack", "part": "word", "appApproval": ID }),
                "put the agent word for example/slack back to the default",
            ),
            (
                json!({ "kind": "labelReset", "account": "example/slack" }),
                json!({ "kind": "labelReset", "account": "example/slack", "appApproval": ID }),
                "put example/slack's label back to the defaults",
            ),
            (
                json!({ "kind": "labelWord", "word": "twin" }),
                json!({ "kind": "labelWord", "word": "twin", "appApproval": ID }),
                "sign with the word \"twin\" on every account",
            ),
            (
                json!({ "kind": "labelName", "name": "Jo Example" }),
                json!({ "kind": "labelName", "name": "Jo Example", "appApproval": ID }),
                "sign as \"Jo Example\" on every account",
            ),
            (
                json!({ "kind": "labelIcon", "icon": "none" }),
                json!({ "kind": "labelIcon", "icon": "none", "appApproval": ID }),
                "take the icon off the agent label on every account",
            ),
            (
                json!({ "kind": "labelRepeatName", "account": "example/slack", "on": false }),
                json!({ "kind": "labelRepeatName", "account": "example/slack", "on": false, "appApproval": ID }),
                "leave your name out of the agent label for example/slack",
            ),
            (
                json!({ "kind": "labelRuleAdd", "account": "example/slack", "kinds": "reaction", "as": "me" }),
                json!({ "kind": "labelRuleAdd", "account": "example/slack", "kinds": "reaction", "as": "me", "appApproval": ID }),
                "let reactions from example/slack go as you, with no label",
            ),
            (
                json!({ "kind": "labelStyle", "account": "example/slack", "style": "labelled" }),
                json!({ "kind": "labelStyleApproved", "account": "example/slack", "style": "labelled", "approvalId": ID }),
                "let agents post as you in example/slack, tagged",
            ),
        ]
    }

    #[test]
    fn each_label_change_has_its_own_macos_words_from_its_closed_values() {
        let reason = |value: Value| call(value).label_reason().expect("an approved change");
        let mut said: Vec<String> = parts_owner_checked()
            .into_iter()
            .map(|(_, answer, _)| reason(answer))
            .collect();
        for (value, expected) in [
            (
                json!({ "kind": "labelShow", "part": "name", "to": "on", "account": "example/slack", "appApproval": ID }),
                "show the agent name for example/slack",
            ),
            (
                json!({ "kind": "labelShow", "part": "icon", "to": "default", "account": "example/slack", "appApproval": ID }),
                "show the agent icon for example/slack as the defaults say",
            ),
            (
                json!({ "kind": "labelShow", "part": "icon", "to": "on", "appApproval": ID }),
                "turn on the agent icon on every account",
            ),
            (
                json!({ "kind": "labelIcon", "icon": "🦉", "appApproval": ID }),
                "lead the agent label with 🦉 on every account",
            ),
            (
                json!({ "kind": "labelRepeatName", "account": "example/slack", "on": true, "appApproval": ID }),
                "put your name back in the agent label for example/slack",
            ),
            (
                json!({ "kind": "labelRuleRemove", "account": "example/slack", "conversation": "C0123ABCD", "kinds": "reply,reaction", "as": "agent", "appApproval": ID }),
                "stop labelling replies and reactions from example/slack in one conversation as your agent",
            ),
            (
                json!({ "kind": "labelRuleRemove", "account": "example/gmail", "as": "me", "appApproval": ID }),
                "stop sending every message from example/gmail as you",
            ),
        ] {
            assert_eq!(reason(value.clone()), expected, "{value}");
            said.push(reason(value));
        }
        // No two changes are approved in the same words, so a window cannot have one approved as another.
        let mut unique = said.clone();
        unique.sort();
        unique.dedup();
        assert_eq!(unique.len(), said.len(), "{said:#?}");
        // A name is the person's own text: one line, cut to the fact limit.
        let long = "J".repeat(80);
        let words = reason(
            json!({ "kind": "labelAccountName", "account": "example/gmail", "name": long, "appApproval": ID }),
        );
        assert!(words.starts_with("sign as \"JJJ"), "{words}");
        assert!(words.ends_with("\" for example/gmail"), "{words}");
        assert!(words.chars().count() < 80 + 30, "{words}");
        // Preparing asks nothing.
        assert_eq!(
            call(json!({ "kind": "labelReset", "account": "example/slack" })).label_reason(),
            None
        );
    }

    #[test]
    fn a_change_to_how_agents_sign_is_answered_in_the_app_only_as_a_set_for_its_own_approval_after_macos_confirms_the_owner(
    ) {
        let shown = Shown::default();
        let no_answer =
            |_: &Words, _: &[u8]| -> CliResult { panic!("no approval's answer runs here") };
        let pending = || CliResult::ApprovalPending {
            approval_id: ID.into(),
            preview: "Change what the agent label shows".into(),
            expires_at: None,
            profile: None,
            label: None,
        };
        let applied = || CliResult::Ok {
            exit: 0,
            data: json!({ "changed": true }),
        };
        for (prepare, answer, said) in parts_owner_checked() {
            let (prepare, answer) = (call(prepare), call(answer));
            assert!(prepare.prepares_change(), "{prepare:?}");
            assert!(!answer.prepares_change(), "{answer:?}");
            assert_eq!(prepare.label_reason(), None, "preparing asks nobody");
            assert_eq!(answer.label_reason().as_deref(), Some(said), "{answer:?}");
            let (id, answered) = answer.answers_app_approval().expect("it answers one");
            assert_eq!(id.as_str(), ID);
            assert_eq!(answered, prepare);
            assert!(answer.needs().is_some(), "{answer:?}");

            // Not prepared by the app for this very change: refused, and macOS is never asked.
            let never = FakeOwner::new(Presence::Confirmed);
            assert!(guard(
                &shown,
                &Prepared::default(),
                &never,
                &answer,
                Platform::MacOs,
                || panic!("ran an approval the app did not prepare"),
                no_answer,
            )
            .is_err());
            assert!(never.asked().is_empty());

            // Alone, on a Mac, it is refused and asks nothing: answered only as a set, behind one prompt.
            let prepared = Prepared::default();
            prepared.record(&prepare, &pending());
            let alone = FakeOwner::new(Presence::Confirmed);
            assert!(guard(
                &shown,
                &prepared,
                &alone,
                &answer,
                Platform::MacOs,
                || panic!("ran an answer alone on a Mac"),
                no_answer,
            )
            .is_err());
            assert!(alone.asked().is_empty());
            let set = call(json!({ "kind": "approvalSetAnswer", "answers": [answer.clone()] }));

            // Declined: nothing runs, and the approval still waits.
            let declined = FakeOwner::new(Presence::Declined);
            let result =
                crate::approval_set::answer(&prepared, &declined, &set, Platform::MacOs, |_| {
                    panic!("ran without the owner")
                })
                .expect("result");
            assert!(
                matches!(result, CliResult::Failed { ref code, .. } if code == "APP_NOT_CONFIRMED"),
                "{result:?}"
            );
            assert_eq!(
                declined.asked(),
                ["apply 1 change: change what the agent label shows"]
            );
            assert!(prepared.holds(id, &answered));

            // Confirmed: asked in core's words, then it runs once, taking the approval.
            let owner = FakeOwner::new(Presence::Confirmed);
            let mut ran = 0;
            let result =
                crate::approval_set::answer(&prepared, &owner, &set, Platform::MacOs, |_| {
                    ran += 1;
                    applied()
                })
                .expect("result");
            assert!(matches!(result, CliResult::Ok { .. }));
            assert_eq!(ran, 1);
            assert_eq!(
                owner.asked(),
                ["apply 1 change: change what the agent label shows"]
            );
            assert!(!prepared.holds(id, &answered), "taken once");

            // Off a Mac nothing asks macOS: core refuses the app as unattested there.
            let off = FakeOwner::new(Presence::Confirmed);
            let result = guard(
                &shown,
                &Prepared::default(),
                &off,
                &answer,
                Platform::Linux,
                || Ok(applied()),
                no_answer,
            )
            .expect("result");
            assert!(matches!(result, CliResult::Ok { .. }));
            assert!(off.asked().is_empty());
        }
        // An approval prepared for one account's word answers no other account's, nor another word.
        let prepared = Prepared::default();
        prepared.record(
            &call(json!({ "kind": "labelAccountWord", "account": "example/slack", "word": "bot" })),
            &pending(),
        );
        for other in [
            json!({ "kind": "labelAccountWord", "account": "other/slack", "word": "bot", "appApproval": ID }),
            json!({ "kind": "labelAccountWord", "account": "example/slack", "word": "twin", "appApproval": ID }),
            json!({ "kind": "labelReset", "account": "example/slack", "appApproval": ID }),
        ] {
            let owner = FakeOwner::new(Presence::Confirmed);
            assert!(
                guard(
                    &shown,
                    &prepared,
                    &owner,
                    &call(other.clone()),
                    Platform::MacOs,
                    || panic!("ran another change"),
                    no_answer,
                )
                .is_err(),
                "{other}"
            );
            assert!(owner.asked().is_empty(), "{other}");
        }
    }

    #[test]
    fn label_changes_prepare_only_without_the_app_approval_and_need_0_34_0() {
        let prepare = call(json!({ "kind": "labelWord", "word": "twin" }));
        let approve = call(json!({ "kind": "labelWord", "word": "twin", "appApproval": ID }));
        assert!(prepare.prepares_change());
        assert!(!approve.prepares_change());
        assert_eq!(prepare.needs(), Some(LABEL_APP_APPROVAL_VERSION));
        assert_eq!(approve.needs(), Some(LABEL_APP_APPROVAL_VERSION));
        // What it answers is the change the app prepared: the same words, without the approval.
        let (id, answered) = approve.answers_app_approval().expect("it answers one");
        assert_eq!(id.as_str(), ID);
        assert_eq!(answered, prepare);
        assert!(prepare.answers_app_approval().is_none());
        // The terminal opens only the prepared change, never one that carries the app's approval.
        assert!(command_words(&crate::ipc::TerminalCommand::Change {
            call: prepare.clone(),
            revoke: ApprovalId::try_from(ID.to_string()).expect("an id"),
        })
        .is_ok());
        assert!(command_words(&crate::ipc::TerminalCommand::Change {
            call: approve.clone(),
            revoke: ApprovalId::try_from(ID.to_string()).expect("an id"),
        })
        .is_err());
    }

    #[test]
    fn a_label_change_is_approved_in_the_app_only_for_the_change_the_app_prepared() {
        let ok = || CliResult::Ok {
            exit: 0,
            data: json!({ "change": "addRule", "changed": true }),
        };
        let pending = CliResult::ApprovalPending {
            approval_id: ID.into(),
            preview: "Send reaction from example/slack as you, with no label".into(),
            expires_at: None,
            profile: None,
            label: None,
        };
        let add = json!({ "kind": "labelRuleAdd", "account": "example/slack", "kinds": "reaction", "as": "me" });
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
        // Prepared for another rule: refused.
        let mut other = add.clone();
        other["kinds"] = json!("reply");
        prepared.record(&call(other), &pending);
        assert!(
            run_app_approval(&prepared, &call(approved.clone()), || panic!(
                "it must not run"
            ))
            .is_err()
        );
        // Prepared for this one: it runs, once.
        let prepared = Prepared::default();
        prepared.record(&call(add.clone()), &pending);
        assert!(matches!(
            run_app_approval(&prepared, &call(approved.clone()), ok).expect("it runs"),
            CliResult::Ok { .. }
        ));
        assert!(run_app_approval(&prepared, &call(approved), ok).is_err());
    }

    /// A batch of the draft's changes (L10), as the app sends it.
    fn batch(changes: Value) -> Value {
        json!({ "kind": "labelApply", "changes": changes })
    }

    #[test]
    fn a_batch_builds_one_word_per_change_and_refuses_what_core_would_not_take() {
        assert_eq!(
            words(batch(json!([
                { "change": "show", "part": "word", "to": "off" },
                { "change": "show", "part": "icon", "to": "default", "account": "example/slack" },
                { "change": "word", "word": "twin" },
                { "change": "name", "name": "Jo Example" },
                { "change": "icon", "icon": "none" },
                { "change": "accountWord", "account": "example/gmail", "word": "bot" },
                { "change": "accountName", "account": "example/slack", "name": "Jo = Ops" },
                { "change": "accountIcon", "account": "example/gmail", "icon": "🦉" },
                { "change": "accountDefault", "account": "example/gmail", "part": "name" },
                { "change": "custom", "account": "other/gmail" },
                { "change": "reset", "account": "spare/slack" },
                { "change": "style", "account": "example/slack", "style": "labelled" }
            ]))),
            [
                "label",
                "apply",
                "show.word=off",
                "example/slack:show.icon=default",
                "word=twin",
                "name=Jo Example",
                "icon=none",
                "example/gmail:word=bot",
                "example/slack:name=Jo = Ops",
                "example/gmail:icon=🦉",
                "example/gmail:name=",
                "other/gmail:custom",
                "spare/slack:reset",
                "example/slack:style=labelled",
            ]
        );
        let mut approved = batch(json!([{ "change": "custom", "account": "example/gmail" }]));
        approved["appApproval"] = json!(ID);
        assert_eq!(
            words(approved),
            [
                "label",
                "apply",
                "example/gmail:custom",
                "--app-approval",
                ID
            ]
        );
        assert_eq!(
            words(
                json!({ "kind": "labelApplyPreview", "changes": [{ "change": "reset", "account": "example/gmail" }] })
            ),
            ["label", "apply", "example/gmail:reset", "--dry-run"]
        );
        for changes in [
            json!([]),
            json!([{ "change": "show", "part": "word", "to": "off" }, { "change": "show", "part": "word", "to": "on" }]),
            json!([{ "change": "word", "word": "twin" }, { "change": "word", "word": "bot" }]),
            json!([{ "change": "accountWord", "account": "example/gmail", "word": "bot" }, { "change": "accountDefault", "account": "example/gmail", "part": "word" }]),
            json!([{ "change": "reset", "account": "example/gmail" }, { "change": "custom", "account": "example/gmail" }]),
            json!([{ "change": "show", "part": "name", "to": "off", "account": "example/gmail" }, { "change": "reset", "account": "example/gmail" }]),
            json!([{ "change": "word", "word": "robot" }]),
            json!([{ "change": "name", "name": "Jo (agent)" }]),
            json!([{ "change": "accountIcon", "account": "example/gmail", "icon": "none" }]),
            json!([{ "change": "show", "part": "colour", "to": "off" }]),
            json!([{ "change": "style", "account": "example/slack", "style": "loud" }]),
            json!([{ "change": "custom", "account": "Example/Slack" }]),
            json!([{ "change": "custom", "account": "example/gmail", "extra": true }]),
            json!([{ "change": "rule", "account": "example/gmail" }]),
            json!((0..65)
                .map(|n| json!({ "change": "custom", "account": format!("a{n}/gmail") }))
                .collect::<Vec<_>>()),
        ] {
            refused(batch(changes));
        }
        // The same part on two accounts, and the defaults beside an account, are two things.
        assert!(serde_json::from_value::<Call>(batch(json!([
            { "change": "show", "part": "word", "to": "off" },
            { "change": "show", "part": "word", "to": "on", "account": "example/gmail" },
            { "change": "show", "part": "word", "to": "on", "account": "example/slack" },
            { "change": "custom", "account": "example/slack" }
        ])))
        .is_ok());
    }

    /// Core's answer to a batch's prepare: one approval, and in its details each part that waits.
    fn pending_batch(waits: &[&str]) -> CliResult {
        CliResult::ApprovalPending {
            approval_id: ID.into(),
            preview: "Change how agents sign: 2 changes, reviewed together".into(),
            expires_at: None,
            profile: None,
            label: Some(Box::new(crate::ipc::PendingLabel {
                waits: waits.iter().map(|line| (*line).to_string()).collect(),
                effects: vec![],
            })),
        }
    }

    /// The batch approved in the app, on a Mac, with macOS saying `presence`: what macOS was asked, and how often it ran.
    fn approve_batch(
        prepared: &Prepared,
        answer: &Call,
        presence: Presence,
    ) -> (Vec<String>, usize) {
        // Alone, on a Mac, the answer is refused and asks nothing: it is answered only as a set (`approval_set`).
        let alone = FakeOwner::new(Presence::Confirmed);
        assert!(guard(
            &Shown::default(),
            prepared,
            &alone,
            answer,
            Platform::MacOs,
            || panic!("ran an answer alone on a Mac"),
            |_: &Words, _: &[u8]| -> CliResult { panic!("no approval's answer runs here") },
        )
        .is_err());
        assert!(alone.asked().is_empty());
        let owner = FakeOwner::new(presence);
        let mut ran = 0;
        let set = call(json!({ "kind": "approvalSetAnswer", "answers": [answer.clone()] }));
        let _ = crate::approval_set::answer(prepared, &owner, &set, Platform::MacOs, |_| {
            ran += 1;
            CliResult::Ok {
                exit: 0,
                data: json!({ "change": "apply", "changed": true }),
            }
        });
        (owner.asked(), ran)
    }

    #[test]
    fn a_batch_is_approved_in_the_app_once_in_cores_words_for_every_part_that_waits() {
        let changes = json!([
            { "change": "show", "part": "name", "to": "off", "account": "example/gmail" },
            { "change": "accountName", "account": "example/gmail", "name": "Someone Else" }
        ]);
        let prepare = call(batch(changes.clone()));
        let mut answer_value = batch(changes);
        answer_value["appApproval"] = json!(ID);
        let answer = call(answer_value);
        assert!(prepare.prepares_change());
        assert!(!answer.prepares_change());
        assert_eq!(prepare.label_reason(), None, "preparing asks nobody");
        assert_eq!(prepare.needs(), Some(LABEL_LOOK_VERSION));
        let (id, answered) = answer.answers_app_approval().expect("it answers one");
        assert_eq!(id.as_str(), ID);
        assert_eq!(answered, prepare);
        // The dry run is a read: it prepares nothing and asks nothing.
        let dry = call(
            json!({ "kind": "labelApplyPreview", "changes": [{ "change": "custom", "account": "example/slack" }] }),
        );
        assert!(!dry.prepares_change());
        assert_eq!(dry.label_reason(), None);
        assert!(dry.answers_app_approval().is_none());

        // Prepared by the app: macOS names every part that waits, in core's words from its own answer — the rename too,
        // whatever else the batch holds — then it runs once, taking the approval.
        let prepared = Prepared::default();
        prepared.record(
            &prepare,
            &pending_batch(&[
                "What the agent label shows on example/gmail: name off",
                "The agent label on example/gmail: the name Someone Else",
            ]),
        );
        let (asked, ran) = approve_batch(&prepared, &answer, Presence::Confirmed);
        assert_eq!(
            asked,
            ["apply 2 changes: what the agent label shows on example/gmail: name off; the agent label on example/gmail: the name Someone Else"]
        );
        assert_eq!(ran, 1);
        assert!(!prepared.holds(id, &answered), "taken once");

        // With no words from core for its parts, core's own line about the batch: never a change chosen by the window's.
        let prepared = Prepared::default();
        prepared.record(
            &prepare,
            &CliResult::ApprovalPending {
                approval_id: ID.into(),
                preview: "Change how agents sign".into(),
                expires_at: None,
                profile: None,
                label: None,
            },
        );
        let (asked, _) = approve_batch(&prepared, &answer, Presence::Declined);
        assert_eq!(asked, ["apply 1 change: change how agents sign"]);

        // Not prepared by the app, or prepared for another set — one more, one fewer, one value moved: refused, and macOS
        // is never asked.
        let (asked, ran) = approve_batch(&Prepared::default(), &answer, Presence::Confirmed);
        assert!(asked.is_empty() && ran == 0);
        for other in [
            json!([{ "change": "show", "part": "name", "to": "off", "account": "example/gmail" }]),
            json!([
                { "change": "show", "part": "name", "to": "off", "account": "example/gmail" },
                { "change": "accountName", "account": "example/gmail", "name": "Someone Other" }
            ]),
        ] {
            let prepared = Prepared::default();
            prepared.record(
                &call(batch(other.clone())),
                &pending_batch(&["What core said"]),
            );
            let (asked, ran) = approve_batch(&prepared, &answer, Presence::Confirmed);
            assert!(asked.is_empty() && ran == 0, "{other}");
        }
    }

    #[test]
    fn a_batch_names_as_many_parts_as_fit_then_how_many_more() {
        assert_eq!(
            batch_reason(&["What the agent label shows by default: word off".into()]),
            "change how agents sign: what the agent label shows by default: word off"
        );
        let many: Vec<String> = (1..=9)
            .map(|n| format!("The agent label on acme{n}/gmail: the word bot"))
            .collect();
        let said = batch_reason(&many);
        assert!(said.chars().count() <= 160, "{said}");
        assert!(
            said.starts_with(
                "change how agents sign: the agent label on acme1/gmail: the word bot; "
            ),
            "{said}"
        );
        let named = said.matches("the word bot").count();
        assert!(
            said.ends_with(&format!("; and {} more", 9 - named)),
            "{said}"
        );
        // Each part is the person's text from core: one line, nothing hidden, cut to the fact limit.
        let long = format!(
            "The agent label on acme/gmail: the name {}\u{202e}",
            "J".repeat(90)
        );
        let said = batch_reason(&[long]);
        assert!(!said.contains('\u{202e}'), "{said}");
        assert!(said.ends_with('…'), "{said}");
    }
}
