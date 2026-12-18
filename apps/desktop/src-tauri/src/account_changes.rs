//! An account's changes from the app (screens rework §9): Disconnect, its send policy, its change policy and its mode,
//! each the channel's own command with the app's approval, `--app-approval <id>`, as core's changes take it.
//!
//! - **Disconnect** (`accountRemoveApproved`): Gmail's `inbox remove`, Slack's `workspace remove`, Resend's `account
//!   remove`, which `accountRemove` prepares; the person approves it in the app, and the same words go again with the
//!   approval, only for the one the app prepared for that very account, once. It deletes the account's token or key, as
//!   at a terminal.
//! - **Policy** (`accountPolicy`): Gmail's `inbox policy`, Slack's `workspace policy`, Resend's `account policy`, with
//!   `--send chat|confirm|never`, `--change chat|confirm` and, for Resend, `--mode read|send`. Prepared without the
//!   approval: a tightening the channel applies at once, a loosening comes back with its preview, and the person approves
//!   it in the app, where the same words go again with `appApproval`.
//! - **A Slack workspace's mode** (`slackModeSet`): `workspace mode <account> read|send --start --no-browser`. `send` is a
//!   widening approved before its sign-in starts, as signing in again with `--mode send` is; approved in the app, it
//!   returns the sign-in's link, which `signInFinish` (again) finishes. `read` gives the steps Slack needs, and takes no
//!   approval.
//!
//! On macOS the channel checks that the app itself started the command (core's `desktopAppOrigin`); where nothing
//! attests the app, it refuses, and the person approves at a terminal. Every word is closed or checked.

use crate::allowlist::{AccountName, ApprovalId, Call, Shape, Words};
use crate::ipc::AppError;
use crate::launchers::Product;
use crate::sign_in::SlackMode;
use serde::{Deserialize, Serialize};
use std::time::Duration;

/// The first channel CLIs whose remove, policy and mode take the app's own approval (0.37.0).
pub const ACCOUNT_CHANGE_APP_APPROVAL_VERSION: &str = "0.37.0";

const TIMEOUT: Duration = Duration::from_secs(30);

/// A mode change to `send` starts a sign-in, whose listener the channel waits up to 30 seconds for.
const MODE_TIMEOUT: Duration = Duration::from_secs(60);

/// How a send is approved (`--send`). Closed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SendPolicy {
    Chat,
    Confirm,
    Never,
}

impl SendPolicy {
    fn word(self) -> &'static str {
        match self {
            SendPolicy::Chat => "chat",
            SendPolicy::Confirm => "confirm",
            SendPolicy::Never => "never",
        }
    }
}

/// How a change that loosens the account is approved (`--change`). Closed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ChangePolicy {
    Chat,
    Confirm,
}

impl ChangePolicy {
    fn word(self) -> &'static str {
        match self {
            ChangePolicy::Chat => "chat",
            ChangePolicy::Confirm => "confirm",
        }
    }
}

/// The channel's noun and verb for an account's policy, or why it has none.
fn policy_verb(product: Product) -> Result<[&'static str; 2], AppError> {
    match product {
        Product::Gmail => Ok(["inbox", "policy"]),
        Product::Slack => Ok(["workspace", "policy"]),
        Product::Resend => Ok(["account", "policy"]),
        other => Err(AppError::refused(format!(
            "{} has no account policy to change",
            other.name()
        ))),
    }
}

fn channel_words(product: Product, words: Vec<String>, timeout: Duration) -> Words {
    Words {
        product,
        words,
        shape: Shape::Envelope,
        pins: true,
        quiet_updates: true,
        timeout,
    }
}

fn approval_words(app_approval: &Option<ApprovalId>) -> Vec<String> {
    app_approval
        .iter()
        .flat_map(|id| ["--app-approval".to_string(), id.as_str().to_string()])
        .collect()
}

/// A domain a sending-only Resend key is restricted to (`--domain`): lowercase labels of letters, digits and `-`, at
/// least two, at most 253 characters. Checked, never free text.
static DOMAIN: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
    regex::Regex::new(
        r"^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$",
    )
    .expect("a pattern")
});

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct ResendDomain(String);

impl TryFrom<String> for ResendDomain {
    type Error = AppError;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        if value.len() <= 253 && DOMAIN.is_match(&value) {
            Ok(ResendDomain(value))
        } else {
            Err(AppError::refused("that is not a domain: example.com"))
        }
    }
}

impl From<ResendDomain> for String {
    fn from(value: ResendDomain) -> String {
        value.0
    }
}

/// The first Resend CLI whose `account add` takes the key from the app on stdin (0.37.0, `--key-stdin`).
pub const RESEND_KEY_STDIN_VERSION: &str = "0.37.0";

/// Resend `account add <name> --key-stdin [--mode m] [--send p] [--domain d] [--app-approval id]` (0.37.0, DA18): the
/// key the person typed in the app rides on stdin, only through `channel_secret_call`, and adding the account is a change
/// the app prepares and approves as any other. Given the origin check's time.
pub fn resend_add_words(
    account: &AccountName,
    mode: Option<SlackMode>,
    send: Option<SendPolicy>,
    domain: Option<&ResendDomain>,
    app_approval: &Option<ApprovalId>,
) -> Words {
    let mut words = vec![
        "account".to_string(),
        "add".to_string(),
        account.as_str().to_string(),
        "--key-stdin".to_string(),
    ];
    if let Some(mode) = mode {
        words.extend(["--mode".to_string(), mode.word().to_string()]);
    }
    if let Some(send) = send {
        words.extend(["--send".to_string(), send.word().to_string()]);
    }
    if let Some(domain) = domain {
        words.extend(["--domain".to_string(), domain.0.clone()]);
    }
    words.extend(approval_words(app_approval));
    channel_words(
        Product::Resend,
        words,
        crate::allowlist::APP_APPROVAL_TIMEOUT,
    )
}

/// `inbox|workspace|account policy <account> [--send p] [--change p] [--mode m] [--app-approval id]`: at least one
/// setting, and a mode only for Resend, whose policy holds it; a Slack workspace's mode is `slackModeSet`'s.
pub fn policy_words(
    product: Product,
    account: &AccountName,
    send: Option<SendPolicy>,
    change: Option<ChangePolicy>,
    mode: Option<SlackMode>,
    app_approval: &Option<ApprovalId>,
) -> Result<Words, AppError> {
    let verb = policy_verb(product)?;
    if send.is_none() && change.is_none() && mode.is_none() {
        return Err(AppError::refused(
            "a policy change names what changes: how a send is approved, how a loosening is, or the mode",
        ));
    }
    if mode.is_some() && product != Product::Resend {
        return Err(AppError::refused(
            "only a Resend account's policy holds its mode: a Slack workspace's mode is changed on its own",
        ));
    }
    let mut words = vec![
        verb[0].to_string(),
        verb[1].to_string(),
        account.as_str().to_string(),
    ];
    if let Some(send) = send {
        words.extend(["--send".to_string(), send.word().to_string()]);
    }
    if let Some(mode) = mode {
        words.extend(["--mode".to_string(), mode.word().to_string()]);
    }
    if let Some(change) = change {
        words.extend(["--change".to_string(), change.word().to_string()]);
    }
    words.extend(approval_words(app_approval));
    Ok(channel_words(product, words, TIMEOUT))
}

/// `workspace mode <account> read|send --start --no-browser [--app-approval id]`: the app opens the sign-in's link
/// itself. Only `send` asks an approval.
pub fn mode_words(
    account: &AccountName,
    mode: SlackMode,
    app_approval: &Option<ApprovalId>,
) -> Result<Words, AppError> {
    if mode == SlackMode::Read && app_approval.is_some() {
        return Err(AppError::refused(
            "moving a workspace to read asks no approval: Slack's own steps do it",
        ));
    }
    let mut words = vec![
        "workspace".to_string(),
        "mode".to_string(),
        account.as_str().to_string(),
        mode.word().to_string(),
        "--start".to_string(),
        "--no-browser".to_string(),
    ];
    words.extend(approval_words(app_approval));
    Ok(channel_words(Product::Slack, words, MODE_TIMEOUT))
}

impl Call {
    /// The approval an account change answers in the app, and the change it was prepared for: `accountRemoveApproved`
    /// the `accountRemove` of the same channel and account; `accountPolicy` and `slackModeSet` with `appApproval` the
    /// same change without it. None for every other call.
    pub fn answers_account_approval(&self) -> Option<(&ApprovalId, Call)> {
        match self {
            Call::AccountRemoveApproved {
                product,
                account,
                approval_id,
            } => Some((
                approval_id,
                Call::AccountRemove {
                    product: *product,
                    account: account.clone(),
                },
            )),
            Call::AccountPolicy {
                product,
                account,
                send,
                change,
                mode,
                app_approval: Some(id),
            } => Some((
                id,
                Call::AccountPolicy {
                    product: *product,
                    account: account.clone(),
                    send: *send,
                    change: *change,
                    mode: *mode,
                    app_approval: None,
                },
            )),
            Call::SlackModeSet {
                account,
                mode,
                app_approval: Some(id),
            } => Some((
                id,
                Call::SlackModeSet {
                    account: account.clone(),
                    mode: *mode,
                    app_approval: None,
                },
            )),
            // A Resend account the app adds with the key typed there (0.37.0): the very add it prepared.
            Call::ResendAccountAdd {
                account,
                mode,
                send,
                domain,
                app_approval: Some(id),
            } => Some((
                id,
                Call::ResendAccountAdd {
                    account: account.clone(),
                    mode: *mode,
                    send: *send,
                    domain: domain.clone(),
                    app_approval: None,
                },
            )),
            _ => None,
        }
    }

    /// Whether the call is an account change the app prepares: a policy change, or moving a workspace to `send`, each
    /// without the app's approval. Only one that comes back waiting is recorded (`terminal::Prepared`).
    pub fn prepares_account_change(&self) -> bool {
        matches!(
            self,
            Call::AccountPolicy {
                app_approval: None,
                ..
            } | Call::SlackModeSet {
                mode: SlackMode::Send,
                app_approval: None,
                ..
            } | Call::ResendAccountAdd {
                app_approval: None,
                ..
            }
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::allowlist::ID;
    use crate::connections::run_app_approval;
    use crate::ipc::CliResult;
    use crate::terminal::Prepared;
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

    fn strings(words: &[&str]) -> Vec<String> {
        words.iter().map(|word| word.to_string()).collect()
    }

    #[test]
    fn each_change_is_its_channels_own_command_with_the_apps_approval() {
        for (value, product, expected) in [
            (
                json!({ "kind": "accountRemoveApproved", "product": "gmail", "account": "acme/gmail", "approvalId": ID }),
                Product::Gmail,
                strings(&["inbox", "remove", "acme/gmail", "--app-approval", ID]),
            ),
            (
                json!({ "kind": "accountRemoveApproved", "product": "slack", "account": "acme/slack", "approvalId": ID }),
                Product::Slack,
                strings(&["workspace", "remove", "acme/slack", "--app-approval", ID]),
            ),
            (
                json!({ "kind": "accountRemoveApproved", "product": "resend", "account": "acme/resend", "approvalId": ID }),
                Product::Resend,
                strings(&["account", "remove", "acme/resend", "--app-approval", ID]),
            ),
            (
                json!({ "kind": "accountPolicy", "product": "gmail", "account": "acme/gmail", "send": "chat" }),
                Product::Gmail,
                strings(&["inbox", "policy", "acme/gmail", "--send", "chat"]),
            ),
            (
                json!({ "kind": "accountPolicy", "product": "slack", "account": "acme/slack", "send": "never", "change": "confirm" }),
                Product::Slack,
                strings(&[
                    "workspace",
                    "policy",
                    "acme/slack",
                    "--send",
                    "never",
                    "--change",
                    "confirm",
                ]),
            ),
            (
                json!({ "kind": "accountPolicy", "product": "resend", "account": "acme/resend", "mode": "send", "appApproval": ID }),
                Product::Resend,
                strings(&[
                    "account",
                    "policy",
                    "acme/resend",
                    "--mode",
                    "send",
                    "--app-approval",
                    ID,
                ]),
            ),
            (
                json!({ "kind": "slackModeSet", "account": "acme/slack", "mode": "send" }),
                Product::Slack,
                strings(&[
                    "workspace",
                    "mode",
                    "acme/slack",
                    "send",
                    "--start",
                    "--no-browser",
                ]),
            ),
            (
                json!({ "kind": "slackModeSet", "account": "acme/slack", "mode": "send", "appApproval": ID }),
                Product::Slack,
                strings(&[
                    "workspace",
                    "mode",
                    "acme/slack",
                    "send",
                    "--start",
                    "--no-browser",
                    "--app-approval",
                    ID,
                ]),
            ),
        ] {
            let parsed = call(value.clone());
            let built = parsed
                .words()
                .unwrap_or_else(|error| panic!("{value}: {error}"));
            assert_eq!(built.product, product, "{value}");
            assert_eq!(built.words, expected, "{value}");
            assert_eq!(built.shape, Shape::Envelope, "{value}");
            assert!(built.pins && built.quiet_updates, "{value}");
            assert!(parsed.input().is_none(), "{value}");
            assert_eq!(serde_json::to_value(&parsed).expect("json"), value);
        }
    }

    #[test]
    fn what_prepares_and_what_needs_0_37() {
        for (value, prepares, needs) in [
            (
                json!({ "kind": "accountPolicy", "product": "gmail", "account": "acme/gmail", "send": "chat" }),
                true,
                None,
            ),
            (
                json!({ "kind": "accountPolicy", "product": "gmail", "account": "acme/gmail", "send": "chat", "appApproval": ID }),
                false,
                Some(ACCOUNT_CHANGE_APP_APPROVAL_VERSION),
            ),
            (
                json!({ "kind": "accountRemoveApproved", "product": "gmail", "account": "acme/gmail", "approvalId": ID }),
                false,
                Some(ACCOUNT_CHANGE_APP_APPROVAL_VERSION),
            ),
            (
                json!({ "kind": "slackModeSet", "account": "acme/slack", "mode": "send" }),
                true,
                None,
            ),
            (
                json!({ "kind": "slackModeSet", "account": "acme/slack", "mode": "read" }),
                false,
                None,
            ),
            (
                json!({ "kind": "slackModeSet", "account": "acme/slack", "mode": "send", "appApproval": ID }),
                false,
                Some(ACCOUNT_CHANGE_APP_APPROVAL_VERSION),
            ),
        ] {
            let parsed = call(value.clone());
            assert_eq!(parsed.prepares_change(), prepares, "{value}");
            assert_eq!(parsed.needs(), needs, "{value}");
        }
    }

    #[test]
    fn nothing_but_closed_words_reaches_an_account_change() {
        for value in [
            json!({ "kind": "accountPolicy", "product": "gmail", "account": "acme/gmail", "send": "always" }),
            json!({ "kind": "accountPolicy", "product": "gmail", "account": "acme/gmail", "change": "never" }),
            json!({ "kind": "accountPolicy", "product": "gmail", "account": "-x", "send": "chat" }),
            json!({ "kind": "accountPolicy", "product": "gmail", "account": "acme/gmail", "send": "chat", "approval": ID }),
            json!({ "kind": "accountPolicy", "product": "gmail", "account": "acme/gmail", "send": "chat", "appApproval": "ap_x" }),
            json!({ "kind": "accountRemoveApproved", "product": "gmail", "account": "acme/gmail" }),
            json!({ "kind": "accountRemoveApproved", "product": "gmail", "account": "acme/gmail", "approvalId": ID, "revoke": true }),
            json!({ "kind": "slackModeSet", "account": "acme/slack", "mode": "admin" }),
            json!({ "kind": "slackModeSet", "account": "acme/slack", "mode": "send", "port": 51234 }),
        ] {
            refused(value);
        }
        // Built, and refused at its words.
        for value in [
            json!({ "kind": "accountPolicy", "product": "gmail", "account": "acme/gmail" }),
            json!({ "kind": "accountPolicy", "product": "gmail", "account": "acme/gmail", "mode": "send" }),
            json!({ "kind": "accountPolicy", "product": "slack", "account": "acme/slack", "mode": "send" }),
            json!({ "kind": "accountPolicy", "product": "whatsapp", "account": "acme/whatsapp", "send": "chat" }),
            json!({ "kind": "accountPolicy", "product": "core", "account": "acme/gmail", "send": "chat" }),
            json!({ "kind": "accountRemoveApproved", "product": "whatsapp", "account": "acme/whatsapp", "approvalId": ID }),
            json!({ "kind": "slackModeSet", "account": "acme/slack", "mode": "read", "appApproval": ID }),
        ] {
            assert!(call(value.clone()).words().is_err(), "{value}");
        }
    }

    #[test]
    fn the_apps_approval_answers_only_the_change_the_app_prepared_once() {
        let prepared = Prepared::default();
        let pending = |id: &str| CliResult::ApprovalPending {
            approval_id: id.to_string(),
            preview: "a preview".into(),
            expires_at: None,
            profile: None,
            label: None,
        };
        let remove =
            call(json!({ "kind": "accountRemove", "product": "slack", "account": "acme/slack" }));
        prepared.record(&remove, &pending(ID));
        let other = call(
            json!({ "kind": "accountRemoveApproved", "product": "slack", "account": "acme/slack-two", "approvalId": ID }),
        );
        assert!(run_app_approval(&prepared, &other, || panic!("not this one")).is_err());
        let answer = call(
            json!({ "kind": "accountRemoveApproved", "product": "slack", "account": "acme/slack", "approvalId": ID }),
        );
        assert!(matches!(
            run_app_approval(&prepared, &answer, || CliResult::Ok {
                exit: 0,
                data: json!({})
            }),
            Ok(CliResult::Ok { .. })
        ));
        assert!(run_app_approval(&prepared, &answer, || panic!("taken once")).is_err());

        let policy = call(
            json!({ "kind": "accountPolicy", "product": "gmail", "account": "acme/gmail", "send": "chat" }),
        );
        prepared.record(&policy, &pending(ID));
        // Another setting is another change.
        let looser = call(
            json!({ "kind": "accountPolicy", "product": "gmail", "account": "acme/gmail", "send": "chat", "change": "chat", "appApproval": ID }),
        );
        assert!(run_app_approval(&prepared, &looser, || panic!("not this one")).is_err());
        let answer = call(
            json!({ "kind": "accountPolicy", "product": "gmail", "account": "acme/gmail", "send": "chat", "appApproval": ID }),
        );
        assert!(run_app_approval(&prepared, &answer, || CliResult::Ok {
            exit: 0,
            data: json!({})
        })
        .is_ok());
    }
}
