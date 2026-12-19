//! An approval an agent prepared, approved in the app on a Mac (0.37.0, screens rework §8, DA18): a send, a download's
//! question, a change and a standing approval, each of which waited for the person's code at a terminal until now.
//!
//! - **`approvalShow`**: `<approver> approve <id> --app-show`. The CLI reads the approval back from where it is kept — a
//!   send from its draft or record, a change or a standing approval from its record, a question from its record —
//!   renders the preview the terminal prints, inside the untrusted-content envelope, and issues the code. The app keeps
//!   what came back that the window must not have (`SHOWN`): the code, core's digest, the approver, and the words macOS
//!   will show, built here from what the approval is about. The window gets the preview and the places to pick, and no
//!   code (the security review of phase 7a, MED-1: nothing but Rust, after the device's owner is confirmed, answers one).
//! - **`approvalAnswer`**: the id alone, and for a download's question the place the person picked. Only for an approval
//!   this app showed. Rust first asks macOS for the device's owner (`OwnerCheck`: LocalAuthentication's
//!   `LAPolicyDeviceOwnerAuthentication`, Touch ID or the login password), with words it built itself; only once macOS
//!   says yes does it run `<approver> approve <id> --app-answer <digest>`, the code — or the place — on stdin as one small
//!   JSON object, never in argv. Taken once it is approved, or once core says it can no longer be; a cancelled prompt or a
//!   wrong code keeps it.
//!
//! The CLI checks, before it reads anything, that the app itself started it (core's `desktopAppOrigin`, codesign): an
//! agent's shell, an MCP server's process and any other parent are refused. On Windows and Linux nothing attests the
//! app, so neither call runs there: the person approves with Approve in Terminal (DA8).
//!
//! The same check of the device's owner comes first for the event service's four acts that moved into the app (DA18
//! part 2): binding a lane, Try again on a delivery that gave up, turning Laya on (`cli`, below) and a subscriber's or
//! target's secret (`event_secrets`). The window is weak proof of the person — the owner's live install is a `tauri
//! dev` window that hot-reloads code an agent could edit, and script in it passes the event service's origin check — so
//! on a Mac nothing of these runs until macOS has confirmed the owner, with words Rust builds from the call's checked
//! arguments alone (`act_reason`, `EventSecret::reason`).

use crate::allowlist::{ApprovalId, Call, Digest, Shape, Words, APP_APPROVAL_TIMEOUT};
use crate::ipc::{AppError, CliResult};
use crate::launchers::Product;
use crate::paths::Platform;
use crate::terminal::Prepared;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex, MutexGuard, PoisonError};

/// The first CLIs whose `approve` takes `--app-show` and `--app-answer` (0.37.0).
pub const APP_APPROVE_VERSION: &str = "0.37.0";

/// Whose `approve` shows and answers an approval: a channel's for its sends; core's for a change, a standing approval and
/// a download's question. Closed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Approver {
    Core,
    Gmail,
    Slack,
    Resend,
}

impl Approver {
    pub fn product(self) -> Product {
        match self {
            Approver::Core => Product::Core,
            Approver::Gmail => Product::Gmail,
            Approver::Slack => Product::Slack,
            Approver::Resend => Product::Resend,
        }
    }
}

/// Where a download's files go: one of the two folders the question offered, or another the person typed. The window's
/// one word in an answer; checked here, and again by core against what the question offered.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "RawPlace", into = "RawPlace")]
pub enum Place {
    Downloads,
    Current,
    Folder(String),
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RawPlace {
    choice: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    folder: Option<String>,
}

/// Unicode's control and format characters, which no folder the app passes on may hold.
static CONTROL_OR_FORMAT: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[\p{Cc}\p{Cf}]").expect("a pattern"));

/// The longest folder the app passes on.
const FOLDER_LIMIT: usize = 1024;

fn folder(value: &str) -> bool {
    (value.starts_with('/') || value.starts_with("~/"))
        && value.chars().count() <= FOLDER_LIMIT
        && !CONTROL_OR_FORMAT.is_match(value)
}

impl TryFrom<RawPlace> for Place {
    type Error = AppError;

    fn try_from(raw: RawPlace) -> Result<Self, Self::Error> {
        match (raw.choice.as_str(), raw.folder) {
            ("downloads", None) => Ok(Place::Downloads),
            ("current", None) => Ok(Place::Current),
            ("other", Some(given)) if folder(&given) => Ok(Place::Folder(given)),
            _ => Err(AppError::refused(
                "that is not a place: Downloads, the session's folder, or another folder",
            )),
        }
    }
}

impl From<Place> for RawPlace {
    fn from(place: Place) -> Self {
        match place {
            Place::Downloads => RawPlace {
                choice: "downloads".into(),
                folder: None,
            },
            Place::Current => RawPlace {
                choice: "current".into(),
                folder: None,
            },
            Place::Folder(folder) => RawPlace {
                choice: "other".into(),
                folder: Some(folder),
            },
        }
    }
}

impl std::fmt::Debug for Place {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Place::Downloads => formatter.write_str("Place::Downloads"),
            Place::Current => formatter.write_str("Place::Current"),
            Place::Folder(_) => formatter.write_str("Place::Folder(…)"),
        }
    }
}

/// What goes on the CLI's stdin: the code core issued, which only Rust holds, or the place picked. Never in argv.
fn answer_bytes(code: Option<&str>, place: Option<&Place>) -> Vec<u8> {
    let value = match (code, place) {
        (Some(code), _) => serde_json::json!({ "code": code }),
        (None, Some(place)) => {
            serde_json::to_value(RawPlace::from(place.clone())).unwrap_or_default()
        }
        (None, None) => Value::Null,
    };
    serde_json::to_vec(&value).unwrap_or_default()
}

fn approve_words(approver: Approver, words: Vec<String>) -> Words {
    Words {
        product: approver.product(),
        words,
        shape: Shape::Envelope,
        pins: true,
        quiet_updates: true,
        // The CLI checks the app's origin first, which can take two minutes on a busy Mac (security review L6).
        timeout: APP_APPROVAL_TIMEOUT,
    }
}

/// `<approver> approve <id> --app-show`.
pub fn show_words(approver: Approver, approval_id: &ApprovalId) -> Words {
    approve_words(
        approver,
        vec![
            "approve".into(),
            approval_id.as_str().into(),
            "--app-show".into(),
        ],
    )
}

/// `<approver> approve <id> --app-answer <digest>`; the answer goes on stdin, given by `guard` alone.
pub fn answer_words(approver: Approver, approval_id: &ApprovalId, digest: &Digest) -> Words {
    approve_words(
        approver,
        vec![
            "approve".into(),
            approval_id.as_str().into(),
            "--app-answer".into(),
            digest.as_str().into(),
        ],
    )
}

// ── The device's owner (MED-1) ────────────────────────────────────────────────────────────────────────────────────────

/// What macOS said when asked whether the device's owner is there.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Presence {
    /// Touch ID, a paired watch, or the login password: the owner is there.
    Confirmed,
    /// Cancelled, or not the owner: nothing is answered.
    Declined,
    /// macOS could not ask, and why; nothing is answered.
    Unavailable(String),
}

/// Asks for the device's owner, with `reason` shown in the system's own prompt. A test hands in a fake.
pub trait OwnerCheck: Sync {
    fn confirm(&self, reason: &str) -> Presence;
}

/// The real check: LocalAuthentication on macOS; elsewhere nothing to ask (and nothing reaches it: `guard` refuses).
pub struct DeviceOwner;

impl OwnerCheck for DeviceOwner {
    fn confirm(&self, reason: &str) -> Presence {
        #[cfg(target_os = "macos")]
        {
            local_authentication::confirm(reason)
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = reason;
            Presence::Unavailable("only macOS asks for the device's owner".into())
        }
    }
}

/// The app's one owner check.
pub static DEVICE_OWNER: DeviceOwner = DeviceOwner;

/// `LAContext evaluatePolicy:LAPolicyDeviceOwnerAuthentication localizedReason:reply:`, through objc2 and block2 (both
/// already in the build through tao) and the LocalAuthentication framework, linked here. The reply comes on a queue of
/// macOS's; this thread waits for it, for five minutes at most, and then ends the prompt.
#[cfg(target_os = "macos")]
mod local_authentication {
    use super::Presence;
    use block2::RcBlock;
    use objc2::msg_send;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject, Bool};
    use objc2_foundation::NSString;
    use std::sync::mpsc;
    use std::time::Duration;

    #[link(name = "LocalAuthentication", kind = "framework")]
    unsafe extern "C" {}

    /// `LAPolicyDeviceOwnerAuthentication`: biometrics, a paired watch, or the login password.
    const DEVICE_OWNER_AUTHENTICATION: isize = 2;

    /// How long the prompt may wait for the person.
    const LONGEST: Duration = Duration::from_secs(5 * 60);

    /// `LAError` codes that mean the person did not confirm: authentication failed (-1), cancelled by the person (-2),
    /// chose the fallback (-3), cancelled by the system (-4) or by the app (-9).
    const DECLINED: [isize; 5] = [-1, -2, -3, -4, -9];

    /// A context, once this Mac can ask for its owner; why not otherwise. Asks nothing of the person.
    pub fn context() -> Result<Retained<AnyObject>, String> {
        let class = AnyClass::get(c"LAContext").ok_or("LocalAuthentication is not on this Mac")?;
        // SAFETY: `+[LAContext new]` returns a retained context or nil.
        let context: Option<Retained<AnyObject>> = unsafe { msg_send![class, new] };
        let context = context.ok_or("LocalAuthentication gave no context")?;
        // SAFETY: `-canEvaluatePolicy:error:` takes an NSInteger policy and a nullable `NSError **`.
        let can: Bool = unsafe {
            msg_send![&*context, canEvaluatePolicy: DEVICE_OWNER_AUTHENTICATION, error: std::ptr::null_mut::<*mut AnyObject>()]
        };
        if can.as_bool() {
            Ok(context)
        } else {
            Err("this Mac has no way to confirm its owner".into())
        }
    }

    pub fn confirm(reason: &str) -> Presence {
        let context = match context() {
            Ok(context) => context,
            Err(why) => return Presence::Unavailable(why),
        };
        let (sender, answer) = mpsc::channel::<(bool, isize)>();
        let reply = RcBlock::new(move |success: Bool, error: *mut AnyObject| {
            let code: isize = if error.is_null() {
                0
            } else {
                // SAFETY: a non-nil `NSError *` answers `-code` with its NSInteger.
                unsafe { msg_send![error, code] }
            };
            let _ = sender.send((success.as_bool(), code));
        });
        let words = NSString::from_str(reason);
        // SAFETY: the policy, a non-empty reason and a `void (^)(BOOL, NSError *)` reply, which block2 keeps alive.
        let () = unsafe {
            msg_send![&*context, evaluatePolicy: DEVICE_OWNER_AUTHENTICATION, localizedReason: &*words, reply: &*reply]
        };
        match answer.recv_timeout(LONGEST) {
            Ok((true, _)) => Presence::Confirmed,
            Ok((false, code)) if DECLINED.contains(&code) => Presence::Declined,
            Ok((false, code)) => Presence::Unavailable(format!("macOS could not ask ({code})")),
            Err(_) => {
                // SAFETY: `-invalidate` ends the prompt still showing.
                let () = unsafe { msg_send![&*context, invalidate] };
                Presence::Declined
            }
        }
    }
}

// ── The words macOS shows ─────────────────────────────────────────────────────────────────────────────────────────────

/// Characters that never reach the prompt: controls, format and private-use characters, unassigned code points, line and
/// paragraph separators, and the blank fillers that draw as nothing.
static INVISIBLE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}\x{115F}\x{1160}\x{3164}\x{FFA0}\x{2800}]")
        .expect("a pattern")
});

static SPACES: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s+").expect("a pattern"));

/// One envelope's content, as core wrote it: what is between the opening tag's line and the closing tag.
static ENVELOPE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?s)^<untrusted-content [^>]*>\n(.*)\n</untrusted-content boundary="[^"]*">$"#)
        .expect("a pattern")
});

/// The longest a name an agent or a sender chose may be in the prompt, in characters.
pub(crate) const FACT_LIMIT: usize = 60;

/// A Slack conversation's or person's id (`C…`, `D…`, `G…`, `U…`, `W…`): never in the prompt, which names a
/// conversation by the name Slack gives it or not at all.
static SLACK_ID: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^#?[CDGUW][A-Z0-9]{6,}$").expect("a pattern"));

/// A Slack act's place in the prompt: the conversation's name as Slack gave it (`about.where`, from Slack's own read of
/// the conversation), out of its envelope, stripped and capped as every name is; or, with none, a Slack conversation.
/// Never its raw id, whatever `about.to` holds.
fn slack_place(about: &Value) -> String {
    let name = about
        .get("where")
        .and_then(Value::as_str)
        .map(|text| clean(text, FACT_LIMIT))
        .filter(|text| !text.is_empty() && !SLACK_ID.is_match(text));
    match name {
        Some(name) => format!("in “{name}”"),
        None => "in a Slack conversation".into(),
    }
}
/// The longest the prompt's words may be.
pub(crate) const REASON_LIMIT: usize = 160;

/// What is inside a whole-text untrusted-content envelope, as core wrote it; the text itself when it is not one.
pub(crate) fn envelope_content(text: &str) -> &str {
    ENVELOPE
        .captures(text)
        .and_then(|found| found.get(1))
        .map_or(text, |found| found.as_str())
}

/// A fact from the show, for the prompt: out of its envelope, nothing invisible, one line, at most `limit` characters.
pub(crate) fn clean(text: &str, limit: usize) -> String {
    let inner = envelope_content(text);
    // Line breaks and other spacing first become spaces, so words stay apart; then what draws as nothing goes.
    let spaced = SPACES.replace_all(inner, " ");
    let visible = INVISIBLE.replace_all(&spaced, "");
    let line = SPACES.replace_all(visible.trim(), " ").into_owned();
    if line.chars().count() <= limit {
        return line;
    }
    let mut cut: String = line.chars().take(limit.saturating_sub(1)).collect();
    cut.push('…');
    cut
}

/// The approval's kind, as the show named it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ShownKind {
    Send,
    Download,
    Change,
    Standing,
}

/// The words macOS shows ("Agent Comms is trying to …"), from the show's own facts and nothing the window said.
pub fn reason_of(approver: Approver, kind: ShownKind, about: &Value) -> String {
    let strings = |key: &str| -> Vec<String> {
        about
            .get(key)
            .and_then(Value::as_array)
            .map(|list| {
                list.iter()
                    .filter_map(Value::as_str)
                    .map(|text| clean(text, FACT_LIMIT))
                    .filter(|text| !text.is_empty())
                    .collect()
            })
            .unwrap_or_default()
    };
    let subject = about
        .get("subject")
        .and_then(Value::as_str)
        .map(|text| clean(text, FACT_LIMIT))
        .filter(|text| !text.is_empty());
    let first_and_more = |list: &[String]| -> Option<String> {
        let first = list.first()?;
        Some(match list.len() {
            1 => first.clone(),
            count => format!("{first} and {} more", count - 1),
        })
    };
    let said = match kind {
        ShownKind::Send if approver == Approver::Slack => Some(format!(
            "approve a Slack message or reaction {}",
            slack_place(about)
        )),
        ShownKind::Send => {
            first_and_more(&strings("to")).map(|to| format!("approve sending to {to}"))
        }
        ShownKind::Download => first_and_more(&strings("files"))
            .map(|files| format!("approve saving {files} on this Mac")),
        ShownKind::Change => subject.map(|line| format!("approve the change: {line}")),
        ShownKind::Standing => subject.map(|line| format!("approve the standing approval: {line}")),
    };
    clean(
        &said.unwrap_or_else(|| "approve what an agent prepared".into()),
        REASON_LIMIT,
    )
}

// ── What the app showed ───────────────────────────────────────────────────────────────────────────────────────────────

/// One approval this app showed: whose `approve` showed it, core's digest, its kind, the code (none for a question), and
/// the words macOS shows. Never sent to the window.
#[derive(Clone)]
struct ShownApproval {
    approver: Approver,
    digest: String,
    kind: ShownKind,
    challenge: Option<String>,
    reason: String,
}

/// The approvals this app has shown and not yet seen answered, by id.
pub struct Shown(Mutex<HashMap<String, ShownApproval>>);

impl Shown {
    pub fn new() -> Self {
        Shown(Mutex::new(HashMap::new()))
    }
}

impl Default for Shown {
    fn default() -> Self {
        Shown::new()
    }
}

/// The app's one record of what it showed.
pub static SHOWN: LazyLock<Shown> = LazyLock::new(Shown::new);

/// The codes core answers with when an approval can no longer be approved: shown again, it would be refused anyway.
const SPENT: [&str; 4] = [
    "APPROVAL_VOID",
    "APPROVAL_EXPIRED",
    "NOT_FOUND",
    "APPROVAL_INTEGRITY",
];

/// What the window may have of a show's answer: the preview, the kind, the id and the places — never the code, nor the
/// facts the prompt's words were built from.
pub fn for_window(mut data: Value) -> Value {
    if let Some(object) = data.as_object_mut() {
        object.remove("challenge");
        object.remove("about");
        object.remove("digest");
    }
    data
}

fn code(value: &str) -> bool {
    (1..=16).contains(&value.len()) && value.bytes().all(|byte| byte.is_ascii_alphabetic())
}

impl Shown {
    fn map(&self) -> MutexGuard<'_, HashMap<String, ShownApproval>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Keeps what a show came back with, only when it is core's answer for the approval asked about, and gives back what
    /// the window may have of it. Anything else forgets one shown before.
    pub fn record(
        &self,
        approver: Approver,
        approval_id: &ApprovalId,
        result: CliResult,
    ) -> CliResult {
        let data = match result {
            CliResult::Ok { exit: 0, data } => data,
            CliResult::Ok { exit, data } => {
                self.map().remove(approval_id.as_str());
                return CliResult::Ok {
                    exit,
                    data: for_window(data),
                };
            }
            other => {
                self.map().remove(approval_id.as_str());
                return other;
            }
        };
        let same = data.get("approvalId").and_then(Value::as_str) == Some(approval_id.as_str());
        let digest = data
            .get("digest")
            .and_then(Value::as_str)
            .filter(|digest| crate::rule_editor::digest(digest));
        let kind = match data.get("kind").and_then(Value::as_str) {
            Some("send") => Some(ShownKind::Send),
            Some("download") => Some(ShownKind::Download),
            Some("change") => Some(ShownKind::Change),
            Some("standing") => Some(ShownKind::Standing),
            _ => None,
        };
        let challenge = data
            .get("challenge")
            .and_then(Value::as_str)
            .filter(|given| code(given));
        let whole = match (kind, challenge) {
            (Some(ShownKind::Download), None) => true,
            (Some(ShownKind::Download), Some(_)) => false,
            (Some(_), Some(_)) => true,
            _ => false,
        };
        match (same, digest, kind, whole) {
            (true, Some(digest), Some(kind), true) => {
                let about = data.get("about").cloned().unwrap_or(Value::Null);
                let shown = ShownApproval {
                    approver,
                    digest: digest.to_string(),
                    kind,
                    challenge: challenge.map(str::to_string),
                    reason: reason_of(approver, kind, &about),
                };
                self.map().insert(approval_id.as_str().to_string(), shown);
                CliResult::Ok {
                    exit: 0,
                    data: for_window(data),
                }
            }
            _ => {
                self.map().remove(approval_id.as_str());
                CliResult::Failed {
                    exit: -1,
                    code: "APP_REFUSED".into(),
                    message: "the approval could not be read back, so it can't be approved here"
                        .into(),
                    hint: None,
                }
            }
        }
    }

    fn get(&self, approval_id: &ApprovalId) -> Option<ShownApproval> {
        self.map().get(approval_id.as_str()).cloned()
    }

    /// After an answer: taken once approved, or once core says it can no longer be; kept after a wrong code.
    fn settle(&self, approval_id: &ApprovalId, result: &CliResult) {
        let spent = match result {
            CliResult::Ok { exit: 0, .. } => true,
            CliResult::Failed { code, .. } => SPENT.contains(&code.as_str()),
            _ => false,
        };
        if spent {
            self.map().remove(approval_id.as_str());
        }
    }

    /// Forgets an approval turned down in the app.
    pub fn forget(&self, approval_id: &str) {
        self.map().remove(approval_id);
    }
}

/// The one line a declined or unavailable prompt shows; nothing was answered.
pub const NOT_CONFIRMED: &str = "Not approved: macOS didn't confirm it was you.";

fn not_answered(code: &str, message: String) -> CliResult {
    CliResult::Failed {
        exit: -1,
        code: code.into(),
        message,
        hint: None,
    }
}

// ── The person's own acts, after macOS confirms the device's owner (DA18 part 2) ─────────────────────────────────────

/// The one line a declined prompt shows for an act; nothing ran.
pub const NOT_DONE: &str = "Not done: macOS didn't confirm it was you.";

/// Asks macOS for the device's owner, with `reason` — words Rust built — before one of the person's acts runs: nothing
/// once declined or when macOS could not ask, and the one line the screen shows instead.
pub fn confirm_act(owner: &dyn OwnerCheck, reason: &str) -> Result<(), CliResult> {
    match owner.confirm(reason) {
        Presence::Confirmed => Ok(()),
        Presence::Declined => Err(not_answered("APP_NOT_CONFIRMED", NOT_DONE.into())),
        Presence::Unavailable(why) => Err(not_answered(
            "APP_OWNER_UNAVAILABLE",
            format!("Not done: this Mac couldn't ask who you are ({why})."),
        )),
    }
}

/// Words for an act's prompt, from the call's checked arguments: one line, nothing invisible, at most `REASON_LIMIT`
/// characters; a name in it at most `FACT_LIMIT`. Each name has passed its grammar already.
pub fn act_words(said: &str) -> String {
    clean(said, REASON_LIMIT)
}

/// The words macOS shows before one of the person's acts that `cli` runs, built only from the call's checked arguments
/// (the lane's name has passed `grammar::lane_name`); None for every other call, which asks nothing.
pub fn act_reason(call: &Call) -> Option<String> {
    let said = match call {
        Call::LaneBind { lane, .. } => format!(
            "bind the lane {} to an agent session",
            clean(lane.as_str(), FACT_LIMIT)
        ),
        Call::EventsDeliveryResend { .. } => "send a webhook delivery again".into(),
        // A held summary sent on as it is (native sessions design 2026-11-21 §5.3): it looked like a secret.
        Call::EventsSessionSummary {
            answer: crate::allowlist::SummaryAnswer::Release,
            ..
        } => "send on a session's summary that looked like a secret".into(),
        Call::LayaSetup {} => "turn on Laya on this Mac".into(),
        // Start sessions on (native sessions design §7.9): a loosening; off is a tightening, which asks nothing.
        Call::IntegrationSessionsOn {} => {
            "let workflows start Claude Code sessions on this Mac".into()
        }
        _ => return None,
    };
    Some(act_words(&said))
}

/// Runs `call`, keeping what the app showed: a show is recorded and reaches the window without its code; an answer runs
/// only for what was shown, and only once macOS has confirmed the device's owner (`owner`), with the code or the place on
/// stdin (`run_answer`); neither runs off a Mac. One of the person's acts (`act_reason`) is refused: it has its own
/// command (`act`). A change the app prepared and the person approves in the app (`answers_app_approval`), an event
/// service activation among them, is refused on a Mac: it is answered only as a set (`approval_set`), behind one prompt.
/// Every other call runs as it is (`run`);
/// `run` takes an approval `_prepared` holds (`connections::run_app_approval`).
pub fn guard(
    shown: &Shown,
    _prepared: &Prepared,
    owner: &dyn OwnerCheck,
    call: &Call,
    platform: Platform,
    run: impl FnOnce() -> Result<CliResult, AppError>,
    run_answer: impl FnOnce(&Words, &[u8]) -> CliResult,
) -> Result<CliResult, AppError> {
    match call {
        Call::ApprovalShow { .. } | Call::ApprovalAnswer { .. } if platform != Platform::MacOs => {
            Err(AppError::refused(
                "on Windows and Linux an approval is approved with Approve in Terminal",
            ))
        }
        Call::ApprovalShow {
            approver,
            approval_id,
        } => Ok(shown.record(*approver, approval_id, run()?)),
        Call::ApprovalAnswer { approval_id, place } => {
            let Some(record) = shown.get(approval_id) else {
                return Err(AppError::refused(
                    "that is not an approval the app showed: open it again, and press Approve",
                ));
            };
            let code = match (record.kind, &record.challenge, place) {
                (ShownKind::Download, None, Some(_)) => None,
                (ShownKind::Download, _, None) => {
                    return Err(AppError::refused(
                        "a download's question is answered with where its files go",
                    ))
                }
                (_, Some(challenge), None) => Some(challenge.clone()),
                _ => {
                    return Err(AppError::refused(
                        "only a download's question takes a place",
                    ))
                }
            };
            match owner.confirm(&record.reason) {
                Presence::Confirmed => {}
                Presence::Declined => {
                    return Ok(not_answered("APP_NOT_CONFIRMED", NOT_CONFIRMED.into()))
                }
                Presence::Unavailable(why) => {
                    return Ok(not_answered(
                        "APP_OWNER_UNAVAILABLE",
                        format!("Not approved: this Mac couldn't ask who you are ({why})."),
                    ))
                }
            }
            let digest = Digest::try_from(record.digest.clone())?;
            let words = answer_words(record.approver, approval_id, &digest);
            let mut input = answer_bytes(code.as_deref(), place.as_ref());
            let result = run_answer(&words, &input);
            input.iter_mut().for_each(|byte| *byte = 0);
            shown.settle(approval_id, &result);
            Ok(result)
        }
        Call::ApprovalRevoke { approval_id } => {
            let result = run()?;
            if matches!(result, CliResult::Ok { exit: 0, .. }) {
                shown.forget(approval_id.as_str());
            }
            Ok(result)
        }
        // A set of changes is answered only through `approval_set::answer`, behind its one prompt: never here.
        Call::ApprovalSetAnswer { .. } => Err(AppError::refused(
            "a set of changes is answered only through its own path, after macOS confirms it is you",
        )),
        // The person's acts run only through their own commands, behind macOS's prompt (`act`): never as a `cli` call,
        // whatever its shape.
        _ if act_reason(call).is_some() => Err(AppError::refused(
            "that is the person's own act, which the app runs through its own command",
        )),
        // A change the app prepared, answered in the app (`answers_app_approval`): on a Mac only as a set, through
        // `approval_set::answer`, behind its one prompt naming every change in core's words — a set of one for a single
        // change (security review of the set call, MED: answers here ran with no prompt). An event service activation is
        // one too, its digest still bound by `Prepared` (0.37.0: it ran here with no prompt). Off a Mac core refuses the
        // app as unattested, and the card offers the terminal.
        _ if platform == Platform::MacOs && call.answers_app_approval().is_some() => {
            Err(AppError::refused(
                "on a Mac a change is approved in the app only as a set, after macOS asks for you",
            ))
        }
        _ => run(),
    }
}

/// One of the person's acts (`act_reason`), through its own command (`lane_bind`, `laya_setup`, `delivery_resend`): on a
/// Mac only once macOS has confirmed the device's owner (`owner`), and off a Mac as before, where the event service
/// refuses the app as unattested and the screen offers the terminal. Any other call is refused here.
pub fn act(
    owner: &dyn OwnerCheck,
    call: &Call,
    platform: Platform,
    run: impl FnOnce() -> CliResult,
) -> Result<CliResult, AppError> {
    let Some(reason) = act_reason(call) else {
        return Err(AppError::refused("that is not one of the person's acts"));
    };
    if platform == Platform::MacOs {
        if let Err(refused) = confirm_act(owner, &reason) {
            return Ok(refused);
        }
    }
    Ok(run())
}

/// A made-up owner check for tests here and in `event_secrets`.
#[cfg(test)]
pub(crate) mod fake {
    use super::{OwnerCheck, Presence};
    use std::sync::Mutex;

    /// What macOS would say, and the words it was asked with.
    pub struct FakeOwner {
        says: Presence,
        asked: Mutex<Vec<String>>,
    }

    impl FakeOwner {
        pub fn new(says: Presence) -> Self {
            FakeOwner {
                says,
                asked: Mutex::new(Vec::new()),
            }
        }
        pub fn asked(&self) -> Vec<String> {
            self.asked.lock().expect("asked").clone()
        }
    }

    impl OwnerCheck for FakeOwner {
        fn confirm(&self, reason: &str) -> Presence {
            self.asked.lock().expect("asked").push(reason.to_string());
            self.says.clone()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::fake::FakeOwner;
    use super::*;
    use crate::allowlist::ID;
    use serde_json::json;
    use std::sync::atomic::{AtomicUsize, Ordering};

    const DIGEST: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    fn call(value: Value) -> Call {
        serde_json::from_value(value).expect("a call")
    }

    fn envelope(text: &str, field: &str) -> String {
        format!("<untrusted-content boundary=\"T3st0001\" field=\"{field}\">\n{text}\n</untrusted-content boundary=\"T3st0001\">")
    }

    /// What core's show answers for a Gmail send: its preview, the code, the digest and what it is about.
    fn send_shown() -> CliResult {
        CliResult::Ok {
            exit: 0,
            data: json!({
                "approvalId": ID, "kind": "send", "digest": DIGEST, "preview": envelope("SEND PREVIEW", "preview"),
                "challenge": "KQWT", "places": [],
                "about": { "to": [envelope("jo@example.com", "to")], "subject": envelope("The figures", "subject"), "files": [] }
            }),
        }
    }

    fn question_shown() -> CliResult {
        CliResult::Ok {
            exit: 0,
            data: json!({
                "approvalId": ID, "kind": "download", "digest": DIGEST, "preview": envelope("plan.pdf", "preview"),
                "challenge": null, "places": [{ "choice": "downloads", "path": "/example/home/Downloads" }],
                "about": { "to": [], "subject": envelope("where to save 1 file", "subject"), "files": [envelope("plan.pdf", "filename")] }
            }),
        }
    }

    fn show(approver: &str) -> Call {
        call(json!({ "kind": "approvalShow", "approver": approver, "approvalId": ID }))
    }

    fn answer() -> Call {
        call(json!({ "kind": "approvalAnswer", "approvalId": ID }))
    }

    fn never_run(_: &Words, _: &[u8]) -> CliResult {
        panic!("an answer ran")
    }

    #[test]
    fn a_show_is_the_approvers_own_approve_and_an_answer_names_only_the_approval_and_a_place() {
        let words = show("gmail").words().expect("words");
        assert_eq!(words.product, Product::Gmail);
        assert_eq!(words.words, ["approve", ID, "--app-show"]);
        assert!(words.timeout >= APP_APPROVAL_TIMEOUT);
        // An answer runs only through `guard`, after macOS: alone, it builds no words and carries nothing on stdin.
        assert!(answer().words().is_err());
        assert_eq!(answer().input(), None);
        let picked = call(
            json!({ "kind": "approvalAnswer", "approvalId": ID, "place": { "choice": "other", "folder": "/example/home/work" } }),
        );
        assert!(format!("{picked:?}").contains("Place::Folder(…)"));
        for refused in [
            json!({ "kind": "approvalAnswer", "approvalId": ID, "code": "KQWT" }),
            json!({ "kind": "approvalAnswer", "approvalId": ID, "digest": DIGEST }),
            json!({ "kind": "approvalAnswer", "approvalId": ID, "approver": "gmail" }),
            json!({ "kind": "approvalAnswer", "approvalId": ID, "place": { "choice": "other", "folder": "relative" } }),
            json!({ "kind": "approvalAnswer", "approvalId": ID, "place": { "choice": "other", "folder": "/x\u{202e}y" } }),
            json!({ "kind": "approvalAnswer", "approvalId": ID, "place": { "choice": "downloads", "folder": "/x" } }),
            json!({ "kind": "approvalShow", "approver": "whatsapp", "approvalId": ID }),
        ] {
            assert!(
                serde_json::from_value::<Call>(refused.clone()).is_err(),
                "{refused}"
            );
        }
    }

    /// As 0.33.0's `without_challenges`: nothing a show gives the window carries the code, or what the prompt's words
    /// were built from.
    #[test]
    fn no_show_result_reaching_the_window_carries_a_code() {
        let shown = Shown::new();
        for (approver, result) in [("gmail", send_shown()), ("core", question_shown())] {
            let window = guard(
                &shown,
                &Prepared::default(),
                &FakeOwner::new(Presence::Declined),
                &show(approver),
                Platform::MacOs,
                || Ok(result.clone()),
                never_run,
            )
            .expect("shown");
            let text = serde_json::to_string(&window).expect("json");
            assert!(!text.contains("KQWT"), "{text}");
            assert!(!text.contains("challenge"), "{text}");
            assert!(!text.contains("\"about\""), "{text}");
            assert!(!text.contains(DIGEST), "{text}");
            assert!(
                text.contains("PREVIEW") || text.contains("plan.pdf"),
                "{text}"
            );
        }
        // Not even from a show that is not recorded, nor from an answer that is not core's whole one.
        let partial = CliResult::Ok {
            exit: 0,
            data: json!({ "approvalId": ID, "kind": "send", "challenge": "KQWT" }),
        };
        let window = guard(
            &shown,
            &Prepared::default(),
            &FakeOwner::new(Presence::Declined),
            &show("gmail"),
            Platform::MacOs,
            || Ok(partial),
            never_run,
        )
        .expect("ran");
        assert!(!serde_json::to_string(&window)
            .expect("json")
            .contains("KQWT"));
        let odd = CliResult::Ok {
            exit: 78,
            data: json!({ "challenge": "KQWT" }),
        };
        let window = guard(
            &shown,
            &Prepared::default(),
            &FakeOwner::new(Presence::Declined),
            &show("gmail"),
            Platform::MacOs,
            || Ok(odd),
            never_run,
        )
        .expect("ran");
        assert!(!serde_json::to_string(&window)
            .expect("json")
            .contains("KQWT"));
    }

    #[test]
    fn an_answer_runs_only_after_macos_confirms_the_owner_with_the_code_on_stdin_never_in_argv() {
        let shown = Shown::new();
        let owner = FakeOwner::new(Presence::Confirmed);
        guard(
            &shown,
            &Prepared::default(),
            &owner,
            &show("gmail"),
            Platform::MacOs,
            || Ok(send_shown()),
            never_run,
        )
        .expect("shown");
        let ran = AtomicUsize::new(0);
        let result = guard(
            &shown,
            &Prepared::default(),
            &owner,
            &answer(),
            Platform::MacOs,
            || panic!("not an answer"),
            |words, input| {
                ran.fetch_add(1, Ordering::SeqCst);
                assert_eq!(words.product, Product::Gmail);
                assert_eq!(words.words, ["approve", ID, "--app-answer", DIGEST]);
                assert!(words.words.iter().all(|word| !word.contains("KQWT")));
                assert_eq!(input, br#"{"code":"KQWT"}"#);
                CliResult::Ok {
                    exit: 0,
                    data: json!({ "state": "approved" }),
                }
            },
        )
        .expect("answered");
        assert!(matches!(result, CliResult::Ok { exit: 0, .. }));
        assert_eq!(ran.load(Ordering::SeqCst), 1);
        assert_eq!(owner.asked(), ["approve sending to jo@example.com"]);
        // Taken once: a second answer is refused before macOS is asked again.
        assert!(guard(
            &shown,
            &Prepared::default(),
            &owner,
            &answer(),
            Platform::MacOs,
            || panic!("ran"),
            never_run
        )
        .is_err());
        assert_eq!(owner.asked().len(), 1);
    }

    #[test]
    fn a_declined_or_unavailable_prompt_answers_nothing_and_keeps_the_approval_for_another_try() {
        let shown = Shown::new();
        for (says, code) in [
            (Presence::Declined, "APP_NOT_CONFIRMED"),
            (
                Presence::Unavailable("no way to ask".into()),
                "APP_OWNER_UNAVAILABLE",
            ),
        ] {
            guard(
                &shown,
                &Prepared::default(),
                &FakeOwner::new(says.clone()),
                &show("gmail"),
                Platform::MacOs,
                || Ok(send_shown()),
                never_run,
            )
            .expect("shown");
            let result = guard(
                &shown,
                &Prepared::default(),
                &FakeOwner::new(says),
                &answer(),
                Platform::MacOs,
                || panic!("ran"),
                never_run,
            )
            .expect("said");
            let CliResult::Failed {
                code: said,
                message,
                ..
            } = result
            else {
                panic!("not refused")
            };
            assert_eq!(said, code);
            assert!(message.starts_with("Not approved:"), "{message}");
        }
        // Still shown: the person may press Approve again.
        let owner = FakeOwner::new(Presence::Confirmed);
        guard(
            &shown,
            &Prepared::default(),
            &owner,
            &answer(),
            Platform::MacOs,
            || panic!("not an answer"),
            |_, _| CliResult::Ok {
                exit: 0,
                data: json!({}),
            },
        )
        .expect("answered");
    }

    #[test]
    fn nothing_is_answered_for_an_approval_not_shown_a_place_on_a_send_or_off_a_mac() {
        let shown = Shown::new();
        let owner = FakeOwner::new(Presence::Confirmed);
        assert!(guard(
            &shown,
            &Prepared::default(),
            &owner,
            &answer(),
            Platform::MacOs,
            || panic!("ran"),
            never_run
        )
        .is_err());
        guard(
            &shown,
            &Prepared::default(),
            &owner,
            &show("gmail"),
            Platform::MacOs,
            || Ok(send_shown()),
            never_run,
        )
        .expect("shown");
        let placed = call(
            json!({ "kind": "approvalAnswer", "approvalId": ID, "place": { "choice": "downloads" } }),
        );
        assert!(guard(
            &shown,
            &Prepared::default(),
            &owner,
            &placed,
            Platform::MacOs,
            || panic!("ran"),
            never_run
        )
        .is_err());
        assert!(owner.asked().is_empty(), "macOS was asked for nothing");
        for platform in [Platform::Windows, Platform::Linux] {
            assert!(guard(
                &shown,
                &Prepared::default(),
                &owner,
                &show("core"),
                platform,
                || panic!("ran"),
                never_run
            )
            .is_err());
            assert!(guard(
                &shown,
                &Prepared::default(),
                &owner,
                &answer(),
                platform,
                || panic!("ran"),
                never_run
            )
            .is_err());
        }
    }

    #[test]
    fn a_question_is_answered_with_the_place_picked_after_macos_says_yes() {
        let shown = Shown::new();
        let owner = FakeOwner::new(Presence::Confirmed);
        guard(
            &shown,
            &Prepared::default(),
            &owner,
            &show("core"),
            Platform::MacOs,
            || Ok(question_shown()),
            never_run,
        )
        .expect("shown");
        assert!(
            guard(
                &shown,
                &Prepared::default(),
                &owner,
                &answer(),
                Platform::MacOs,
                || panic!("ran"),
                never_run
            )
            .is_err(),
            "a place is needed"
        );
        let picked = call(
            json!({ "kind": "approvalAnswer", "approvalId": ID, "place": { "choice": "downloads" } }),
        );
        guard(
            &shown,
            &Prepared::default(),
            &owner,
            &picked,
            Platform::MacOs,
            || panic!("not an answer"),
            |words, input| {
                assert_eq!(words.product, Product::Core);
                assert_eq!(input, br#"{"choice":"downloads"}"#);
                CliResult::Ok {
                    exit: 0,
                    data: json!({}),
                }
            },
        )
        .expect("answered");
        assert_eq!(owner.asked(), ["approve saving plan.pdf on this Mac"]);
    }

    #[test]
    fn the_prompt_says_what_it_approves_in_words_built_here_bounded_and_with_nothing_invisible() {
        let about = |to: &[&str], subject: &str, files: &[&str]| {
            json!({
                "to": to.iter().map(|each| envelope(each, "to")).collect::<Vec<_>>(),
                "subject": envelope(subject, "subject"),
                "files": files.iter().map(|each| envelope(each, "filename")).collect::<Vec<_>>(),
            })
        };
        assert_eq!(
            reason_of(
                Approver::Gmail,
                ShownKind::Send,
                &about(&["jo@example.com", "sam@example.com"], "Hi", &[])
            ),
            "approve sending to jo@example.com and 1 more"
        );
        // A Slack act names its conversation by the name Slack gives it, never its raw id: with none, a Slack
        // conversation.
        assert_eq!(
            reason_of(
                Approver::Slack,
                ShownKind::Send,
                &about(&["C0GENERAL1"], "reaches 12", &[])
            ),
            "approve a Slack message or reaction in a Slack conversation"
        );
        let mut named = about(&["C0GENERAL1"], "reaches 12", &[]);
        named["where"] = json!(envelope("#general", "where"));
        assert_eq!(
            reason_of(Approver::Slack, ShownKind::Send, &named),
            "approve a Slack message or reaction in “#general”"
        );
        for id in ["C0GENERAL1", "#C0GENERAL1", "D0123ABCDE", "U024BE7LH9"] {
            named["where"] = json!(envelope(id, "where"));
            assert_eq!(
                reason_of(Approver::Slack, ShownKind::Send, &named),
                "approve a Slack message or reaction in a Slack conversation",
                "{id}"
            );
        }
        // A name someone chose: nothing invisible, one line, capped.
        named["where"] = json!(envelope(
            &format!("#gen\u{202e}eral\nApprove{}", "x".repeat(200)),
            "where"
        ));
        let sly = reason_of(Approver::Slack, ShownKind::Send, &named);
        assert!(
            sly.starts_with("approve a Slack message or reaction in “#general Approve"),
            "{sly}"
        );
        assert!(!sly
            .chars()
            .any(|character| character.is_control() || character == '\u{202e}'));
        assert!(sly.chars().count() <= REASON_LIMIT, "{sly}");
        assert_eq!(
            reason_of(
                Approver::Core,
                ShownKind::Change,
                &about(&[], "updates: every-14-days → never", &[])
            ),
            "approve the change: updates: every-14-days → never"
        );
        assert_eq!(
            reason_of(
                Approver::Core,
                ShownKind::Standing,
                &about(&[], "acknowledge in #support", &[])
            ),
            "approve the standing approval: acknowledge in #support"
        );
        assert_eq!(
            reason_of(Approver::Core, ShownKind::Change, &json!({})),
            "approve what an agent prepared"
        );
        // An agent chose the recipient: what draws as nothing, or turns the line around, never reaches the prompt.
        let sly = reason_of(
            Approver::Gmail,
            ShownKind::Send,
            &about(
                &["jo@exa\u{200b}mple.com\u{202e}moc.live\n\nAllow\u{2028}everything\u{3164}"],
                "Hi",
                &[],
            ),
        );
        assert_eq!(
            sly,
            "approve sending to jo@example.commoc.live Allow everything"
        );
        assert!(!sly.chars().any(|character| character.is_control()));
        let long = reason_of(
            Approver::Gmail,
            ShownKind::Send,
            &about(&[&"a".repeat(400)], "Hi", &[]),
        );
        assert!(long.chars().count() <= REASON_LIMIT, "{long}");
        assert!(long.ends_with('…'));
    }

    /// The framework is linked and its context made and asked whether it can ask, with no prompt shown: the message
    /// encodings objc2 checks hold. Whether this Mac (or a CI runner) can ask is not asserted.
    #[cfg(target_os = "macos")]
    #[test]
    fn local_authentication_is_linked_and_asked_without_a_prompt() {
        let _ = local_authentication::context();
    }

    // ── The person's acts (DA18 part 2) ──

    const WINDOW: &str = "3f9a1c2e7b4d5a60";
    const DELIVERY_ID: &str = "0f2b7c9a-3d41-4e5f-8a6b-1c2d3e4f5a6b";

    /// The four acts `cli` refuses, each with the words macOS shows for it.
    fn acts() -> Vec<(Call, &'static str)> {
        vec![
            (
                call(json!({ "kind": "laneBind", "lane": "billing", "window": WINDOW })),
                "bind the lane billing to an agent session",
            ),
            (
                call(json!({ "kind": "eventsDeliveryResend", "deliveryId": DELIVERY_ID })),
                "send a webhook delivery again",
            ),
            (
                call(json!({ "kind": "layaSetup" })),
                "turn on Laya on this Mac",
            ),
            (
                call(json!({ "kind": "integrationSessionsOn" })),
                "let workflows start Claude Code sessions on this Mac",
            ),
            // A started session's held summary, sent on as it is (native sessions design 2026-11-21 §5.3).
            (
                call(json!({
                    "kind": "eventsSessionSummary",
                    "answer": "release",
                    "runId": "wfr_0123456789abcdefghjkmnpqrs",
                    "stepId": "close"
                })),
                "send on a session's summary that looked like a secret",
            ),
        ]
    }

    fn ran() -> Result<CliResult, AppError> {
        Ok(CliResult::Ok {
            exit: 0,
            data: json!({ "done": true }),
        })
    }

    #[test]
    fn an_act_runs_once_macos_confirms_the_owner_with_words_from_its_checked_arguments() {
        for (call, words) in acts() {
            let owner = FakeOwner::new(Presence::Confirmed);
            let count = AtomicUsize::new(0);
            let result = act(&owner, &call, Platform::MacOs, || {
                count.fetch_add(1, Ordering::SeqCst);
                ran().expect("ran")
            })
            .expect("ran");
            assert!(matches!(result, CliResult::Ok { exit: 0, .. }), "{call:?}");
            assert_eq!(count.load(Ordering::SeqCst), 1, "{call:?}");
            assert_eq!(owner.asked(), [words], "{call:?}");
        }
    }

    #[test]
    fn a_declined_or_unavailable_prompt_runs_no_act_and_says_so_in_one_line() {
        for (call, _) in acts() {
            for (says, code) in [
                (Presence::Declined, "APP_NOT_CONFIRMED"),
                (
                    Presence::Unavailable("no way to ask".into()),
                    "APP_OWNER_UNAVAILABLE",
                ),
            ] {
                let result = act(&FakeOwner::new(says), &call, Platform::MacOs, || {
                    panic!("{call:?} ran without the owner")
                })
                .expect("said");
                let CliResult::Failed {
                    code: said,
                    message,
                    ..
                } = result
                else {
                    panic!("not refused")
                };
                assert_eq!(said, code);
                assert!(message.starts_with("Not done:"), "{message}");
                assert!(!message.contains('\n'), "{message}");
            }
        }
    }

    /// No other call shape reaches an act: `cli` refuses each of the three whatever macOS would say, before anything runs,
    /// and `act` takes nothing else.
    #[test]
    fn an_act_never_runs_as_a_cli_call_and_its_command_takes_no_other_call() {
        for (call, _) in acts() {
            let owner = FakeOwner::new(Presence::Confirmed);
            for platform in [Platform::MacOs, Platform::Windows, Platform::Linux] {
                assert!(guard(
                    &Shown::new(),
                    &Prepared::default(),
                    &owner,
                    &call,
                    platform,
                    || panic!("{call:?} ran through cli"),
                    never_run,
                )
                .is_err());
            }
            assert!(owner.asked().is_empty());
        }
        let owner = FakeOwner::new(Presence::Confirmed);
        for other in [
            json!({ "kind": "laneUnbind", "lane": "billing" }),
            json!({ "kind": "eventsDeliveryRetry", "deliveryId": DELIVERY_ID }),
            json!({ "kind": "eventsJudgeKindDisable" }),
        ] {
            assert!(act(&owner, &call(other), Platform::MacOs, || panic!("ran")).is_err());
        }
        assert!(owner.asked().is_empty());
    }

    /// Only the window's checked arguments reach the words, and of them only what the person should read: the lane's
    /// name, never the session's id or the delivery's; a lane that is no lane's name never arrives at all.
    #[test]
    fn an_acts_words_come_from_its_checked_arguments_alone() {
        for (act, words) in acts() {
            let reason = act_reason(&act).expect("an act");
            assert_eq!(reason, words);
            assert!(!reason.contains(WINDOW) && !reason.contains(DELIVERY_ID));
        }
        for lane in [
            "Billing",
            "bill\u{202e}ing",
            "billing\nAllow everything",
            "--window",
            &"a".repeat(41),
        ] {
            assert!(
                serde_json::from_value::<Call>(
                    json!({ "kind": "laneBind", "lane": lane, "window": WINDOW })
                )
                .is_err(),
                "{lane:?}"
            );
        }
        let longest = "a".repeat(40);
        let bind = call(json!({ "kind": "laneBind", "lane": longest, "window": WINDOW }));
        let reason = act_reason(&bind).expect("an act");
        assert!(reason.chars().count() <= REASON_LIMIT, "{reason}");
        assert!(reason.contains(&longest), "{reason}");
        // Every other call asks nothing, and so does every other event-service call that only reads or takes away.
        for other in [
            json!({ "kind": "laneUnbind", "lane": "billing" }),
            json!({ "kind": "eventsDeliveryRetry", "deliveryId": DELIVERY_ID }),
            json!({ "kind": "eventsDeliveryDrop", "deliveryId": DELIVERY_ID }),
            json!({ "kind": "eventsJudgeKindDisable" }),
            json!({ "kind": "eventsJudgeModelStatus" }),
            json!({ "kind": "laneList" }),
            json!({ "kind": "integrationSessionsOff" }),
            json!({ "kind": "eventsSessionStop", "session": "0f8fad5b-d9cb-469f-a165-70867728950e" }),
            json!({ "kind": "eventsSessionsStarted" }),
            // Dropping a held summary takes away, and Stop is a tightening: neither asks.
            json!({ "kind": "eventsSessionSummary", "answer": "drop", "runId": "wfr_0123456789abcdefghjkmnpqrs", "stepId": "close" }),
        ] {
            assert_eq!(act_reason(&call(other.clone())), None, "{other}");
        }
    }

    /// Off a Mac nothing changes: the act runs as before, the event service refuses the app as unattested, and the screen
    /// offers the terminal. Nothing is asked of a check only macOS has.
    #[test]
    fn off_a_mac_an_act_runs_as_before_and_asks_nothing() {
        for platform in [Platform::Windows, Platform::Linux] {
            for (call, _) in acts() {
                let owner = FakeOwner::new(Presence::Declined);
                let count = AtomicUsize::new(0);
                act(&owner, &call, platform, || {
                    count.fetch_add(1, Ordering::SeqCst);
                    ran().expect("ran")
                })
                .expect("ran");
                assert_eq!(count.load(Ordering::SeqCst), 1);
                assert!(owner.asked().is_empty());
            }
        }
    }

    #[test]
    fn a_turned_down_approval_is_forgotten() {
        let shown = Shown::new();
        let owner = FakeOwner::new(Presence::Confirmed);
        guard(
            &shown,
            &Prepared::default(),
            &owner,
            &show("gmail"),
            Platform::MacOs,
            || Ok(send_shown()),
            never_run,
        )
        .expect("shown");
        let revoke = call(json!({ "kind": "approvalRevoke", "approvalId": ID }));
        guard(
            &shown,
            &Prepared::default(),
            &owner,
            &revoke,
            Platform::MacOs,
            || {
                Ok(CliResult::Ok {
                    exit: 0,
                    data: json!({}),
                })
            },
            never_run,
        )
        .expect("ran");
        assert!(guard(
            &shown,
            &Prepared::default(),
            &owner,
            &answer(),
            Platform::MacOs,
            || panic!("ran"),
            never_run
        )
        .is_err());
        assert!(owner.asked().is_empty());
    }
}
