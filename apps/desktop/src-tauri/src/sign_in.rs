//! Gmail and Slack sign-in from the app (screens rework §9): the two-step sign-in the channels already have for agents,
//! run by the app itself, so adding an account or signing in again needs no terminal.
//!
//! - **Start:** Gmail's `inbox add|reauth <account> --start`, Slack's `workspace add|reauth <account> --start
//!   --no-browser [--mode read|send]`. Each leaves its loopback listener in a process of its own and returns the
//!   sign-in's link, its flow id and when it ends. The app opens the link (`links::sign_in_link`: Google's or Slack's
//!   own sign-in page, whose return address is this Mac's loopback, and nothing else), and the person signs in there.
//!   The token goes from Google or Slack to the channel's listener and its secret store; it never passes through the
//!   app.
//! - **A start that widens** what the account can do — Gmail asking for more than it holds, Slack's `send` — is a change
//!   the channel prepares, approved before the link exists: the start comes back with its preview, and the person
//!   approves it in the app, where the same words go again with `--app-approval <id>`, only for the approval the app
//!   prepared for that very start (`connections::run_app_approval`), once. On macOS the channel then checks that the app
//!   itself started it, as core does; elsewhere nothing attests the app and the channel refuses it.
//! - **Finish:** `inbox add|reauth <account> --finish <flow> --wait 60`, `workspace add|reauth <account> --finish <flow>
//!   --wait 60`. It waits a minute for the browser; still waiting is the channel's `APPROVAL_PENDING`, and the app asks
//!   again until the flow ends.
//!
//! Nothing here sends mail or posts: a sign-in only exchanges a code for a grant and keeps it. Every word is closed or
//! checked: the account is an account name, the flow id the channel's own shape, the mode a closed word.

use crate::allowlist::{AccountName, ApprovalId, Call, Shape, Words};
use crate::ipc::AppError;
use crate::launchers::Product;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::sync::LazyLock;
use std::time::Duration;

/// The first Gmail and Slack CLIs whose sign-in start takes the app's own approval, `--app-approval` (0.37.0). A start
/// without one is as old as the two-step sign-in, and asks for nothing newer.
pub const SIGN_IN_APP_APPROVAL_VERSION: &str = "0.37.0";

/// How long a finish waits for the browser, in seconds (`--wait`): the channels' own default, which many shells allow.
pub const FINISH_WAIT_SECONDS: u64 = 60;

/// How long the app gives a finish: its wait, the exchange with Google or Slack, and a slow start.
pub const FINISH_TIMEOUT: Duration = Duration::from_secs(FINISH_WAIT_SECONDS + 30);

/// How long the app gives a start: the channel waits up to 30 seconds for its listener to say it is ready.
pub const START_TIMEOUT: Duration = Duration::from_secs(60);

/// A Slack app's Client ID, as Slack shows one: digits, a dot, digits (`1234567890.1234567890`).
static CLIENT_ID: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[0-9]{1,20}\.[0-9]{1,20}$").expect("a pattern"));

/// A Slack own app's Client ID (`--client-id`): checked, never free text.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct SlackClientId(String);

impl SlackClientId {
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl TryFrom<String> for SlackClientId {
    type Error = AppError;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        if CLIENT_ID.is_match(&value) {
            Ok(SlackClientId(value))
        } else {
            Err(AppError::refused(
                "that is not a Slack app's Client ID: digits, a dot, digits",
            ))
        }
    }
}

impl From<SlackClientId> for String {
    fn from(value: SlackClientId) -> String {
        value.0
    }
}

/// The loopback port in an own app's manifest (`--port`): 1024 to 65535, never a privileged one.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "u16", into = "u16")]
pub struct LoopbackPort(u16);

impl LoopbackPort {
    pub fn get(self) -> u16 {
        self.0
    }
}

impl TryFrom<u16> for LoopbackPort {
    type Error = AppError;

    fn try_from(value: u16) -> Result<Self, Self::Error> {
        if value >= 1024 {
            Ok(LoopbackPort(value))
        } else {
            Err(AppError::refused("a loopback port is 1024 to 65535"))
        }
    }
}

impl From<LoopbackPort> for u16 {
    fn from(value: LoopbackPort) -> u16 {
        value.0
    }
}

/// An own app's sign-in, beside a start: its Client ID (adding only), its loopback port, and whether it signs in with
/// its client secret, which then rides on stdin (`--with-client-secret --secret-stdin`), only through
/// `channel_secret_call`. Slack's alone.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct OwnApp<'a> {
    pub client_id: Option<&'a SlackClientId>,
    pub port: Option<LoopbackPort>,
    pub client_secret: bool,
}

/// The channels that sign in through a browser. Closed: Resend's key and WhatsApp's access are not sign-ins.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SignInChannel {
    Gmail,
    Slack,
}

impl SignInChannel {
    pub fn product(self) -> Product {
        match self {
            SignInChannel::Gmail => Product::Gmail,
            SignInChannel::Slack => Product::Slack,
        }
    }

    /// The command's noun: a mailbox, or a workspace.
    fn noun(self) -> &'static str {
        match self {
            SignInChannel::Gmail => "inbox",
            SignInChannel::Slack => "workspace",
        }
    }
}

/// How much a Slack workspace may do (`--mode`): read, or send through its approvals. Closed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SlackMode {
    Read,
    Send,
}

impl SlackMode {
    pub fn word(self) -> &'static str {
        match self {
            SlackMode::Read => "read",
            SlackMode::Send => "send",
        }
    }
}

/// A Gmail sign-in's flow: `fl_` and 22 letters and digits (`FLOW_ID_PATTERN`, `packages/gmail/src/auth/flows.ts`).
static GMAIL_FLOW: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^fl_[A-Za-z0-9]{22}$").expect("a pattern"));

/// A Slack sign-in's flow: `sfl_` and 22 letters and digits (`FLOW_ID_PATTERN`, `packages/slack/src/auth/flow.ts`).
static SLACK_FLOW: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^sfl_[A-Za-z0-9]{22}$").expect("a pattern"));

/// A sign-in's flow id, as one of the two channels makes it. Which channel's it must be is checked with the call.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct FlowId(String);

impl FlowId {
    pub fn as_str(&self) -> &str {
        &self.0
    }

    fn is_for(&self, channel: SignInChannel) -> bool {
        match channel {
            SignInChannel::Gmail => GMAIL_FLOW.is_match(&self.0),
            SignInChannel::Slack => SLACK_FLOW.is_match(&self.0),
        }
    }
}

impl TryFrom<String> for FlowId {
    type Error = AppError;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        if GMAIL_FLOW.is_match(&value) || SLACK_FLOW.is_match(&value) {
            Ok(FlowId(value))
        } else {
            Err(AppError::refused("that is not a sign-in's flow id"))
        }
    }
}

impl From<FlowId> for String {
    fn from(value: FlowId) -> String {
        value.0
    }
}

/// `add` for a new account, `reauth` to sign one in again.
fn verb(again: bool) -> &'static str {
    if again {
        "reauth"
    } else {
        "add"
    }
}

fn words_of(product: Product, words: Vec<String>, timeout: Duration) -> Words {
    Words {
        product,
        words,
        shape: Shape::Envelope,
        pins: true,
        quiet_updates: true,
        timeout,
    }
}

/// A start's words. Gmail takes no mode, and adding a mailbox asks no approval, so neither is sent it; nor anything of
/// an own app's, which is Slack's alone. A Client ID is for adding one (signing in again uses the recorded one) and goes
/// with its port; a client secret adds `--with-client-secret --secret-stdin`, its bytes on stdin and never here.
pub fn start_words(
    channel: SignInChannel,
    account: &AccountName,
    again: bool,
    mode: Option<SlackMode>,
    app_approval: &Option<ApprovalId>,
    own: OwnApp<'_>,
) -> Result<Words, AppError> {
    if channel == SignInChannel::Gmail && own != OwnApp::default() {
        return Err(AppError::refused(
            "a mailbox signs in with Google's own app: only a Slack workspace names its own app",
        ));
    }
    if again && own.client_id.is_some() {
        return Err(AppError::refused(
            "signing in again uses the workspace's own app as recorded: only adding one names its Client ID",
        ));
    }
    if own.client_id.is_some() && own.port.is_none() {
        return Err(AppError::refused(
            "an own app's Client ID goes with the loopback port in its manifest",
        ));
    }
    if channel == SignInChannel::Gmail && mode.is_some() {
        return Err(AppError::refused(
            "a mailbox has no mode: only a Slack workspace's sign-in names one",
        ));
    }
    if channel == SignInChannel::Gmail && !again && app_approval.is_some() {
        return Err(AppError::refused(
            "adding a mailbox asks no approval: only signing in again with more access does",
        ));
    }
    let mut words = vec![
        channel.noun().to_string(),
        verb(again).to_string(),
        account.as_str().to_string(),
        "--start".to_string(),
    ];
    if channel == SignInChannel::Slack {
        // The app opens the link itself, through its own allow-list: the CLI opens nothing.
        words.push("--no-browser".to_string());
    }
    if let Some(mode) = mode {
        words.extend(["--mode".to_string(), mode.word().to_string()]);
    }
    if let Some(id) = own.client_id {
        words.extend(["--client-id".to_string(), id.as_str().to_string()]);
    }
    if let Some(port) = own.port {
        words.extend(["--port".to_string(), port.get().to_string()]);
    }
    if own.client_secret {
        words.extend([
            "--with-client-secret".to_string(),
            "--secret-stdin".to_string(),
        ]);
    }
    if let Some(id) = app_approval {
        words.extend(["--app-approval".to_string(), id.as_str().to_string()]);
    }
    // A client secret is read only once the CLI has checked the app started it, which can take two minutes on a busy
    // Mac (security review L6).
    let timeout = if own.client_secret {
        crate::allowlist::APP_APPROVAL_TIMEOUT
    } else {
        START_TIMEOUT
    };
    Ok(words_of(channel.product(), words, timeout))
}

/// A finish's words: the channel's own flow id, waited on for a minute.
pub fn finish_words(
    channel: SignInChannel,
    account: &AccountName,
    again: bool,
    flow_id: &FlowId,
) -> Result<Words, AppError> {
    if !flow_id.is_for(channel) {
        return Err(AppError::refused(
            "that flow id is another channel's sign-in",
        ));
    }
    let words = vec![
        channel.noun().to_string(),
        verb(again).to_string(),
        account.as_str().to_string(),
        "--finish".to_string(),
        flow_id.as_str().to_string(),
        "--wait".to_string(),
        FINISH_WAIT_SECONDS.to_string(),
    ];
    Ok(words_of(channel.product(), words, FINISH_TIMEOUT))
}

/// Refuses a sign-in's start or finish off macOS (DA17): Windows and Linux keep Sign in… in Terminal, as nothing there
/// checks it is the app.
pub fn refuse_off_mac(call: &Call, platform: crate::paths::Platform) -> Result<(), AppError> {
    if platform != crate::paths::Platform::MacOs
        && matches!(call, Call::SignInStart { .. } | Call::SignInFinish { .. })
    {
        return Err(AppError::refused(
            "on Windows and Linux a mailbox or a workspace signs in with Sign in… in Terminal",
        ));
    }
    Ok(())
}

impl Call {
    /// Whether the call is a sign-in's start without the app's approval: one that widens comes back with its preview,
    /// and only that one is recorded (`terminal::Prepared`).
    pub fn prepares_sign_in_change(&self) -> bool {
        matches!(
            self,
            Call::SignInStart {
                app_approval: None,
                ..
            }
        )
    }

    /// The approval a `signInStart` with `appApproval` answers in the app, and the start it was prepared for: the same
    /// channel, account, verb and mode, without the approval. None for every other call.
    pub fn answers_sign_in_approval(&self) -> Option<(&ApprovalId, Call)> {
        match self {
            Call::SignInStart {
                channel,
                account,
                again,
                mode,
                app_approval: Some(id),
                client_id,
                port,
                client_secret,
            } => Some((
                id,
                Call::SignInStart {
                    channel: *channel,
                    account: account.clone(),
                    again: *again,
                    mode: *mode,
                    app_approval: None,
                    client_id: client_id.clone(),
                    port: *port,
                    client_secret: *client_secret,
                },
            )),
            _ => None,
        }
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

    const GMAIL_FLOW_ID: &str = "fl_AAAAAAAAAAAAAAAAAAAAAA";
    const SLACK_FLOW_ID: &str = "sfl_AAAAAAAAAAAAAAAAAAAAAA";

    fn call(value: Value) -> Call {
        serde_json::from_value(value.clone()).unwrap_or_else(|error| panic!("{value}: {error}"))
    }

    fn refused(value: Value) {
        assert!(
            serde_json::from_value::<Call>(value.clone()).is_err(),
            "{value} should be refused"
        );
    }

    fn words(value: Value) -> (Product, Vec<String>, Duration) {
        let built = call(value.clone())
            .words()
            .unwrap_or_else(|error| panic!("{value}: {error}"));
        assert_eq!(built.shape, Shape::Envelope, "{value}");
        assert!(built.pins, "{value}");
        assert!(built.quiet_updates, "{value}");
        (built.product, built.words, built.timeout)
    }

    fn strings(words: &[&str]) -> Vec<String> {
        words.iter().map(|word| word.to_string()).collect()
    }

    #[test]
    fn each_start_and_finish_is_its_channels_own_two_step_sign_in() {
        let sixty = Duration::from_secs(60);
        let ninety = Duration::from_secs(90);
        let five_minutes = Duration::from_secs(300);
        for (value, product, expected, timeout) in [
            (
                json!({ "kind": "signInStart", "channel": "gmail", "account": "acme/gmail", "again": false }),
                Product::Gmail,
                strings(&["inbox", "add", "acme/gmail", "--start"]),
                sixty,
            ),
            (
                json!({ "kind": "signInStart", "channel": "gmail", "account": "acme/gmail", "again": true }),
                Product::Gmail,
                strings(&["inbox", "reauth", "acme/gmail", "--start"]),
                sixty,
            ),
            (
                json!({ "kind": "signInStart", "channel": "gmail", "account": "acme/gmail", "again": true, "appApproval": ID }),
                Product::Gmail,
                strings(&[
                    "inbox",
                    "reauth",
                    "acme/gmail",
                    "--start",
                    "--app-approval",
                    ID,
                ]),
                // Long enough for core's origin check (security review L6).
                five_minutes,
            ),
            (
                json!({ "kind": "signInStart", "channel": "slack", "account": "acme/slack", "again": false }),
                Product::Slack,
                strings(&["workspace", "add", "acme/slack", "--start", "--no-browser"]),
                sixty,
            ),
            (
                json!({ "kind": "signInStart", "channel": "slack", "account": "acme/slack", "again": false, "mode": "send", "appApproval": ID }),
                Product::Slack,
                strings(&[
                    "workspace",
                    "add",
                    "acme/slack",
                    "--start",
                    "--no-browser",
                    "--mode",
                    "send",
                    "--app-approval",
                    ID,
                ]),
                five_minutes,
            ),
            (
                json!({ "kind": "signInStart", "channel": "slack", "account": "acme/slack", "again": true, "mode": "read" }),
                Product::Slack,
                strings(&[
                    "workspace",
                    "reauth",
                    "acme/slack",
                    "--start",
                    "--no-browser",
                    "--mode",
                    "read",
                ]),
                sixty,
            ),
            (
                json!({ "kind": "signInFinish", "channel": "gmail", "account": "acme/gmail", "again": false, "flowId": GMAIL_FLOW_ID }),
                Product::Gmail,
                strings(&[
                    "inbox",
                    "add",
                    "acme/gmail",
                    "--finish",
                    GMAIL_FLOW_ID,
                    "--wait",
                    "60",
                ]),
                ninety,
            ),
            (
                json!({ "kind": "signInFinish", "channel": "slack", "account": "acme/slack", "again": true, "flowId": SLACK_FLOW_ID }),
                Product::Slack,
                strings(&[
                    "workspace",
                    "reauth",
                    "acme/slack",
                    "--finish",
                    SLACK_FLOW_ID,
                    "--wait",
                    "60",
                ]),
                ninety,
            ),
        ] {
            let (built_product, built, built_timeout) = words(value.clone());
            assert_eq!(built_product, product, "{value}");
            assert_eq!(built, expected, "{value}");
            assert_eq!(built_timeout, timeout, "{value}");
            let parsed = call(value.clone());
            assert!(parsed.input().is_none(), "{value}: nothing on stdin");
            assert!(
                parsed.stream_words().is_err(),
                "{value}: it does not stream"
            );
            assert_eq!(serde_json::to_value(&parsed).expect("json"), value);
        }
    }

    #[test]
    fn a_start_without_the_apps_approval_prepares_and_one_with_it_needs_0_37() {
        let plain = call(
            json!({ "kind": "signInStart", "channel": "slack", "account": "acme/slack", "again": false, "mode": "send" }),
        );
        assert!(
            plain.prepares_change(),
            "a widening comes back with its preview"
        );
        assert_eq!(plain.needs(), None);
        let approved = call(
            json!({ "kind": "signInStart", "channel": "slack", "account": "acme/slack", "again": false, "mode": "send", "appApproval": ID }),
        );
        assert!(!approved.prepares_change());
        assert_eq!(approved.needs(), Some(SIGN_IN_APP_APPROVAL_VERSION));
        let finish = call(
            json!({ "kind": "signInFinish", "channel": "gmail", "account": "acme/gmail", "again": false, "flowId": GMAIL_FLOW_ID }),
        );
        assert!(!finish.prepares_change(), "a finish asks nobody");
    }

    #[test]
    fn nothing_but_the_closed_words_reaches_a_sign_in() {
        // A channel with no browser sign-in, and words the app never sends.
        for channel in ["resend", "whatsapp", "core", "Gmail", ""] {
            refused(
                json!({ "kind": "signInStart", "channel": channel, "account": "acme/gmail", "again": false }),
            );
        }
        for account in ["", "-x", "--json", "Acme/gmail", "../gmail", "acme gmail"] {
            refused(
                json!({ "kind": "signInStart", "channel": "gmail", "account": account, "again": false }),
            );
        }
        for mode in ["admin", "SEND", ""] {
            refused(
                json!({ "kind": "signInStart", "channel": "slack", "account": "acme/slack", "again": false, "mode": mode }),
            );
        }
        for flow in [
            "",
            "fl_",
            "fl_AAAA",
            "fl_AAAAAAAAAAAAAAAAAAAAAAA",
            "fl_AAAAAAAAAAAAAAAAAAAA-A",
            "--finish",
            "sfl_AAAAAAAAAAAAAAAAAAAAA",
            "fl_AAAAAAAAAAAAAAAAAAAAAA\n",
        ] {
            refused(
                json!({ "kind": "signInFinish", "channel": "gmail", "account": "acme/gmail", "again": false, "flowId": flow }),
            );
        }
        refused(json!({ "kind": "signInStart", "channel": "gmail", "account": "acme/gmail" }));
        refused(
            json!({ "kind": "signInStart", "channel": "gmail", "account": "acme/gmail", "again": false, "appApproval": "ap_x" }),
        );
        // An own Slack app's `clientId`, `port` and `clientSecret` are checked fields since 0.37.0 (DA18;
        // `provider_keys`' tests); nothing else rides along.
        for (field, extra) in [
            ("approval", json!(ID)),
            ("tier", json!("organize")),
            ("clientId", json!("not-a-client-id")),
            ("withClientSecret", json!(true)),
            ("secretStdin", json!(true)),
            ("port", json!(80)),
            ("url", json!("http://127.0.0.1:1/?code=x")),
        ] {
            let mut given = json!({ "kind": "signInStart", "channel": "slack", "account": "acme/slack", "again": false });
            given[field] = extra;
            refused(given);
        }
        // Built, and refused at its words: a mailbox has no mode, adding one asks no approval, and each channel's flow
        // is its own.
        for value in [
            json!({ "kind": "signInStart", "channel": "gmail", "account": "acme/gmail", "again": true, "mode": "send" }),
            json!({ "kind": "signInStart", "channel": "gmail", "account": "acme/gmail", "again": false, "appApproval": ID }),
            json!({ "kind": "signInFinish", "channel": "gmail", "account": "acme/gmail", "again": false, "flowId": SLACK_FLOW_ID }),
            json!({ "kind": "signInFinish", "channel": "slack", "account": "acme/slack", "again": false, "flowId": GMAIL_FLOW_ID }),
        ] {
            assert!(call(value.clone()).words().is_err(), "{value}");
        }
    }

    /// Off macOS a sign-in's start and finish are refused before anything runs (DA17); every other call is not.
    #[test]
    fn a_sign_in_is_a_mac_s() {
        use crate::paths::Platform;
        let start = call(
            json!({ "kind": "signInStart", "channel": "gmail", "account": "acme/gmail", "again": false }),
        );
        let finish = call(
            json!({ "kind": "signInFinish", "channel": "slack", "account": "acme/slack", "again": true, "flowId": SLACK_FLOW_ID }),
        );
        let other = call(json!({ "kind": "label" }));
        for each in [&start, &finish, &other] {
            assert!(refuse_off_mac(each, Platform::MacOs).is_ok());
        }
        for platform in [Platform::Windows, Platform::Linux] {
            for each in [&start, &finish] {
                assert_eq!(
                    refuse_off_mac(each, platform).expect_err("off macOS").code,
                    "APP_REFUSED"
                );
            }
            assert!(refuse_off_mac(&other, platform).is_ok());
        }
    }

    #[test]
    fn the_apps_approval_answers_only_the_start_the_app_prepared_once() {
        let prepared = Prepared::default();
        let start = call(
            json!({ "kind": "signInStart", "channel": "gmail", "account": "acme/gmail", "again": true }),
        );
        let pending = CliResult::ApprovalPending {
            approval_id: ID.to_string(),
            preview: "Let acme/gmail do more".into(),
            expires_at: None,
            profile: None,
            label: None,
        };
        prepared.record(&start, &pending);
        // Another account's start, or the other verb, is not the one the app prepared.
        for other in [
            json!({ "kind": "signInStart", "channel": "gmail", "account": "acme/gmail-two", "again": true, "appApproval": ID }),
            json!({ "kind": "signInStart", "channel": "slack", "account": "acme/slack", "again": true, "appApproval": ID }),
        ] {
            let result = run_app_approval(&prepared, &call(other.clone()), || {
                panic!("{other} must not run")
            });
            assert!(result.is_err(), "{other}");
        }
        let answer = call(
            json!({ "kind": "signInStart", "channel": "gmail", "account": "acme/gmail", "again": true, "appApproval": ID }),
        );
        let ran = run_app_approval(&prepared, &answer, || CliResult::Ok {
            exit: 0,
            data: json!({ "flowId": GMAIL_FLOW_ID }),
        });
        assert!(matches!(ran, Ok(CliResult::Ok { .. })));
        // Once.
        assert!(run_app_approval(&prepared, &answer, || panic!("taken once")).is_err());
    }
}
