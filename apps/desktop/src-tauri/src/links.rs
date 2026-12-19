//! What the app opens outside itself, besides the terminal (DA7, DA15, DA16): `https://` links to the pages doctor fixes
//! send a person to, the events service's README at its Judges section (0.27.1), and a queue item's message in Gmail or
//! Slack on the web (0.30.0); and a writing profile in `<config>/compose/`, in the default editor. Both go through the
//! opener plugin from Rust: the capability file grants the webview none of its commands.

use crate::allowlist::{AccountName, Call, ConversationId};
use crate::ipc::{AppError, CliResult, ProfileOpened};
use crate::paths::Platform;
use crate::runner::{run, RunContext};
use crate::sign_in::SignInChannel;
use regex::Regex;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::{LazyLock, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant, SystemTime};
use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;

/// The hosts a link may go to, exactly: where doctor fixes, and the hints a failing check carries into one, send a person
/// to set a Slack app up (`api.slack.com/apps`), to take an app's access away (`myaccount.google.com`), or to make
/// Gmail's OAuth client (`console.cloud.google.com`). No other host of Slack's or Google's, and no subdomain (DA16).
pub const LINK_HOSTS: [&str; 3] = [
    "api.slack.com",
    "myaccount.google.com",
    "console.cloud.google.com",
];

/// The one page besides those the app opens (0.27.1): the events service's README at its Judges section, where the
/// Judges section's "How to set it up" sends a person to add a judge and its key at the terminal. Exactly this URL:
/// nothing else of GitHub's, and not this page another way.
pub const JUDGES_HELP: &str =
    "https://github.com/crissmoldovan/agent-communications/blob/main/packages/events-daemon/README.md#judges";

/// Where a person gets each AI provider's key (0.32.0), as Settings → AI providers links them: TypeSafe's console, named
/// by its quickstart (docs.typesafe.ai/introduction/quickstart), and OpenRouter's key settings, named by its Jev page
/// (openrouter.ai/docs/guides/community/jev); both read 2026-10-26. Exactly these, as `JUDGES_HELP` is.
pub const TYPESAFE_KEYS: &str = "https://console.typesafe.ai/keys";
pub const OPENROUTER_KEYS: &str = "https://openrouter.ai/settings/keys";

/// The longest link the app opens.
const LINK_LIMIT: usize = 2048;

/// What a link never holds as it is: a URL writes each of these, and anything outside printable ASCII, as `%XX`.
const NEVER_IN_A_LINK: &[u8] = b"\"<>\\`{}";

/// What every link the app opens is first: `https://`, then a host with no user, password or port, every label letters,
/// digits and inner hyphens, then, if anything, a path, a query or a fragment of printable ASCII with nothing a URL would
/// have encoded, and never Google's `/url` redirect, which would open anywhere. Its host, lowercased, or `None`.
fn checked_host(url: &str) -> Option<String> {
    if url.len() > LINK_LIMIT {
        return None;
    }
    let rest = url.strip_prefix("https://")?;
    if !rest
        .bytes()
        .all(|byte| (0x21..=0x7E).contains(&byte) && !NEVER_IN_A_LINK.contains(&byte))
    {
        return None;
    }
    let host = rest[..rest.find(['/', '?', '#']).unwrap_or(rest.len())].to_ascii_lowercase();
    let labelled = host.split('.').all(|label| {
        !label.is_empty()
            && label.len() <= 63
            && !label.starts_with('-')
            && !label.ends_with('-')
            && label
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
    });
    let after = &rest[host.len()..];
    let path = after[..after.find(['?', '#']).unwrap_or(after.len())].to_ascii_lowercase();
    let redirect = path == "/url" || path.starts_with("/url/");
    (labelled && !redirect).then_some(host)
}

/// Whether the app may open `url` for a doctor fix: `checked_host`'s link, on one of `LINK_HOSTS`. The UI checks the same
/// before it asks (`allowedLink`, `src/screens/Doctor.tsx`), and sends the link as its URL parser writes it. Besides
/// those, `JUDGES_HELP` exactly.
pub fn allowed_link(url: &str) -> bool {
    if url == JUDGES_HELP || url == TYPESAFE_KEYS || url == OPENROUTER_KEYS {
        return true;
    }
    checked_host(url).is_some_and(|host| LINK_HOSTS.contains(&host.as_str()))
}

/// A queue item's Gmail link, as the event service makes it (`queueItemLink`, in
/// `packages/events-daemon/src/domain/queue-target.ts`): `/mail/u/<n>/` or `/mail/?authuser=<the account's address,
/// percent-encoded>`, then `#all/<message id>`, the id as its `GMAIL_ID` takes one.
static GMAIL_QUEUE_LINK: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"^https://mail\.google\.com/mail/(?:u/[0-9]{1,2}/|\?authuser=((?:[A-Za-z0-9._~!*'()-]|%[0-9A-F]{2})+))#all/[0-9A-Za-z_-]{1,128}$",
    )
    .expect("a pattern")
});

/// A queue item's Slack link, as the event service makes it: `/client/<team>/<channel>`, then, for a thread,
/// `/thread/<the same channel>-<ts>`, each id as its `SLACK_ID` takes one and the ts as its `SLACK_TS`.
static SLACK_QUEUE_LINK: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^https://app\.slack\.com/client/[0-9A-Z]{1,32}/([0-9A-Z]{1,32})(?:/thread/([0-9A-Z]{1,32})-[0-9]+\.[0-9]{6})?$")
        .expect("a pattern")
});

/// Whether `url` is a queue item's link the app may open (0.30.0, design 2026-10-25-action-queue §8): exactly one of
/// the two shapes the event service makes, and nothing else on Gmail's or Slack's hosts — not Gmail's compose page,
/// not a workspace's own `<workspace>.slack.com`, not Slack's admin. A Gmail account is a percent-encoded address, with
/// its `@`; a thread is the link's own channel's. The UI checks the same before it offers one (`queueLink`,
/// `src/queue.ts`).
pub fn queue_link(url: &str) -> bool {
    if url.len() > LINK_LIMIT {
        return false;
    }
    if let Some(gmail) = GMAIL_QUEUE_LINK.captures(url) {
        return gmail
            .get(1)
            .is_none_or(|account| account.as_str().contains("%40"));
    }
    SLACK_QUEUE_LINK.captures(url).is_some_and(|slack| {
        slack.get(2).is_none_or(|thread| {
            Some(thread.as_str()) == slack.get(1).map(|channel| channel.as_str())
        })
    })
}

/// A Linear issue's address, as a Linear delivery keeps it (0.33.0, `linearIssueRecord` in
/// `packages/events-daemon/src/runtime/linear-dispatcher.ts`): `https://linear.app/<workspace>/issue/<TEAM-n>`, or
/// `https://linear.app/issue/<TEAM-n>`, with none of the title's words Linear appends. Nothing else of Linear's.
static LINEAR_ISSUE_LINK: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"^https://linear\.app/(?:[A-Za-z0-9_-]{1,64}/)?issue/[A-Za-z0-9_]{1,32}-[0-9]{1,10}$",
    )
    .expect("a pattern")
});

/// Whether `url` is a Linear issue's address a delivery recorded, which the app opens in the person's browser.
pub fn linear_issue_link(url: &str) -> bool {
    LINEAR_ISSUE_LINK.is_match(url)
}

/// Where a sign-in the app runs sends the person (screens rework §9, DA17, `sign_in`): Google's consent page and Slack's
/// authorize page, exactly these paths, each the start of a sign-in its channel made, and the query's names each may
/// carry, as `buildAuthUrl` (`packages/gmail/src/auth/oauth.ts`) and `buildAuthorizeUrl`
/// (`packages/slack/src/auth/authorize.ts`) write them. Nothing else of either host, and no other name. Since 0.37.0,
/// Linear's approval page too (Linear app connect design D2, D8), as the event service's `linear connect` start writes it:
/// PKCE, the app as the actor, and no client secret, ever.
const SIGN_IN_PAGES: [(&str, &str, &[&str]); 3] = [
    (
        "https://accounts.google.com/o/oauth2/v2/auth?",
        "gmail",
        &[
            "client_id",
            "redirect_uri",
            "response_type",
            "scope",
            "state",
            "code_challenge",
            "code_challenge_method",
            "access_type",
            "prompt",
            "login_hint",
            "hd",
        ],
    ),
    (
        "https://slack.com/oauth/v2/authorize?",
        "slack",
        &[
            "client_id",
            "scope",
            "user_scope",
            "redirect_uri",
            "state",
            "code_challenge",
            "code_challenge_method",
            "team",
        ],
    ),
    (
        "https://linear.app/oauth/authorize?",
        "linear",
        &[
            "client_id",
            "redirect_uri",
            "response_type",
            "scope",
            "state",
            "code_challenge",
            "code_challenge_method",
            "actor",
            "prompt",
        ],
    ),
];

/// The address a sign-in comes back to, as each channel's listener takes it: Gmail's on `127.0.0.1` at `/`
/// (`packages/gmail/src/auth/loopback.ts`), Slack's on `localhost` at `/slack/callback` (`redirectUrlFor`,
/// `packages/slack/src/auth/authorize.ts`), and Linear's on `localhost` at `/linear/callback` (the event service's
/// listener, design D2), each on a port of this Mac. Never another host: a link that hands the code to anywhere else is
/// not one of these sign-ins.
static SIGN_IN_RETURN: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"^http://(?:127\.0\.0\.1:([1-9][0-9]{0,4})/|localhost:([1-9][0-9]{0,4})/slack/callback|localhost:([1-9][0-9]{0,4})/linear/callback)$",
    )
    .expect("a pattern")
});

/// The lowest port Linear's approval may come back to: a profile's `redirectPort` is never a privileged one (D1).
const LINEAR_RETURN_PORT_LEAST: u32 = 1024;

/// `value` with each `%XX` read as its byte, or `None` when one is not two hex digits, a `+` stands for a space, or the
/// bytes are not UTF-8: a sign-in's return address is written by `URLSearchParams`, which writes neither.
fn percent_decoded(value: &str) -> Option<String> {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        match bytes[index] {
            b'%' => {
                let hex = value.get(index + 1..index + 3)?;
                out.push(u8::from_str_radix(hex, 16).ok()?);
                index += 3;
            }
            b'+' => return None,
            byte => {
                out.push(byte);
                index += 1;
            }
        }
    }
    String::from_utf8(out).ok()
}

/// The channel whose sign-in `url` starts (screens rework §9, security review M2), or `None`: `checked_host`'s link, on
/// one of `SIGN_IN_PAGES` exactly, with no fragment, whose query is `name=value` pairs, each name one its page may carry
/// as it is written — no `%`, `.` or `[` in it, so no name passes as another once a browser or a server reads it — and
/// each once; whose `redirect_uri` is there, and is the channel's own listener on this Mac (`SIGN_IN_RETURN`, Gmail's
/// for Google's page, Slack's for Slack's and Linear's for Linear's), on a port from 1 to 65535 (Linear's from 1024).
/// This holds the link a `--start` printed to that shape; `SignInLinks` holds the app to opening only one a sign-in it
/// ran printed.
pub fn sign_in_link(url: &str) -> Option<&'static str> {
    if checked_host(url).is_none() || url.contains('#') {
        return None;
    }
    let (query, channel, names) = SIGN_IN_PAGES.iter().find_map(|(page, channel, names)| {
        url.strip_prefix(page)
            .map(|query| (query, *channel, *names))
    })?;
    let mut seen: Vec<&str> = Vec::new();
    let mut back = None;
    for pair in query.split('&') {
        let (name, value) = pair.split_once('=')?;
        if name.contains(['%', '.', '[']) || !names.contains(&name) || seen.contains(&name) {
            return None;
        }
        seen.push(name);
        if name == "redirect_uri" {
            back = Some(value);
        }
    }
    let address = percent_decoded(back?)?;
    let found = SIGN_IN_RETURN.captures(&address)?;
    let (port, for_channel) = match (found.get(1), found.get(2), found.get(3)) {
        (Some(port), None, None) => (port.as_str(), "gmail"),
        (None, Some(port), None) => (port.as_str(), "slack"),
        (None, None, Some(port)) => (port.as_str(), "linear"),
        _ => return None,
    };
    let least = if for_channel == "linear" {
        LINEAR_RETURN_PORT_LEAST
    } else {
        1
    };
    (for_channel == channel
        && port
            .parse::<u32>()
            .is_ok_and(|port| (least..=65_535).contains(&port)))
    .then_some(channel)
}

/// How long a sign-in's link may be opened after its start printed it: as long as the channels keep a sign-in's flow
/// (`FLOW_TTL_MS`, ten minutes, in both).
pub const SIGN_IN_LINK_LIFE: Duration = Duration::from_secs(10 * 60);

/// The most links waiting to be opened at once: each is a sign-in the person just started.
const SIGN_IN_LINKS_KEPT: usize = 8;

/// The sign-in links the app may open (security review M2): each one a sign-in the app ran printed — a `signInStart`'s,
/// a `slackModeSet`'s that started one, or a Linear approval's `linear connect` start (0.37.0, design D8) — recorded from
/// its result as `cli` returns it, taken once by `open_link`, and gone after `SIGN_IN_LINK_LIFE`. On macOS only (DA17): Windows and Linux sign in at a terminal. The window cannot have
/// the app open a sign-in page it made up, or one it opened already.
#[derive(Default)]
pub struct SignInLinks(Mutex<Vec<(String, Instant)>>);

impl SignInLinks {
    fn kept(&self) -> MutexGuard<'_, Vec<(String, Instant)>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Records the link `call`'s `result` printed, when `call` starts a sign-in, it ran, and its link is the start of
    /// that channel's sign-in (`sign_in_link`). Anything else records nothing.
    pub fn record(&self, call: &Call, result: &CliResult, platform: Platform, now: Instant) {
        if platform != Platform::MacOs {
            return;
        }
        let channel = match call {
            Call::SignInStart { channel, .. } => match channel {
                SignInChannel::Gmail => "gmail",
                SignInChannel::Slack => "slack",
            },
            Call::SlackModeSet { .. } => "slack",
            Call::EventsLinearConnectStart { .. } => "linear",
            _ => return,
        };
        let CliResult::Ok { exit: 0, data } = result else {
            return;
        };
        // Gmail and Slack print `authUrl`; the event service's `linear connect` prints `url` (the shared interface).
        let field = if channel == "linear" {
            "url"
        } else {
            "authUrl"
        };
        let Some(url) = data.get(field).and_then(|url| url.as_str()) else {
            return;
        };
        if sign_in_link(url) != Some(channel) {
            return;
        }
        let mut kept = self.kept();
        kept.retain(|(_, at)| now.duration_since(*at) < SIGN_IN_LINK_LIFE);
        kept.push((url.to_string(), now));
        while kept.len() > SIGN_IN_LINKS_KEPT {
            kept.remove(0);
        }
    }

    /// Whether `url` is a link recorded and not yet opened, still within its life: taken, so it opens once.
    pub fn take(&self, url: &str, platform: Platform, now: Instant) -> bool {
        if platform != Platform::MacOs {
            return false;
        }
        let mut kept = self.kept();
        kept.retain(|(_, at)| now.duration_since(*at) < SIGN_IN_LINK_LIFE);
        match kept.iter().position(|(link, _)| link == url) {
            Some(at) => {
                kept.remove(at);
                true
            }
            None => false,
        }
    }
}

/// The app's sign-in links waiting to be opened.
pub static SIGN_IN_LINKS: LazyLock<SignInLinks> = LazyLock::new(SignInLinks::default);

/// Claude Code's link to one of its sessions (screens rework design 2026-11-16 §10), exactly as core's `activity
/// transcript` writes it (`claudeOpenLink`, `packages/core/src/session-transcripts.ts`): Claude Code's documented
/// `claude-cli://` deep link (code.claude.com/docs/en/deep-links, read 2026-11-16), `open` and nothing else, the
/// session's folder as `cwd`, percent-encoded as `encodeURIComponent` writes it, then `q`, exactly `/resume ` and the
/// session's lowercase UUID. Claude Code opens a terminal in that folder with `/resume <id>` typed, and sends nothing
/// until the person presses Return; no `repo`, no other prompt, no other parameter. A folder of `linkable_folder`'s
/// characters is written with only letters, digits, `.`, `_`, `~`, `-` and `%XX`: anything else is no such link.
static SESSION_LINK: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"^claude-cli://open\?cwd=((?:[A-Za-z0-9._~-]|%[0-9A-F]{2})+)&q=%2Fresume%20[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
    )
    .expect("a pattern")
});

/// The longest folder a session's link names.
const SESSION_FOLDER_LIMIT: usize = 1024;

/// Whether a session link's folder, decoded, is one the app may open Claude Code in (security review of phase 8, MED-1),
/// as core's `isLinkableFolder` holds it: letters and digits of any script, the space and `- _ . + @ , ~ /`, and nothing
/// else — no quote, `$`, `;`, backquote, `|`, `&`, `<`, `>`, `*`, `?`, `!`, brace, bracket, `#`, `%`, parenthesis or
/// control character.
fn linkable_folder(folder: &str) -> bool {
    folder
        .chars()
        .all(|c| c.is_alphanumeric() || " -_.+@,~/".contains(c))
}

/// Whether `path` is an absolute path of `linkable_folder`'s characters with no `.` or `..` step and no empty one past
/// the first, of at most 1,024 characters: a session's folder a link may name, and (native sessions design 2026-11-21
/// §6.1) a started session's worktree or its checked program, each of which Open session's command names in single
/// quotes.
pub(crate) fn plain_absolute_path(path: &str) -> bool {
    path.starts_with('/')
        && path.chars().count() <= SESSION_FOLDER_LIMIT
        && linkable_folder(path)
        && !path
            .split('/')
            .skip(1)
            .any(|step| step.is_empty() || step == "." || step == "..")
}

/// Whether `url` is a Claude Code session's link (`SESSION_LINK`) whose folder, decoded, is a plain absolute path
/// (`plain_absolute_path`).
pub fn session_link(url: &str) -> bool {
    if url.len() > LINK_LIMIT {
        return false;
    }
    let Some(folder) = SESSION_LINK
        .captures(url)
        .and_then(|found| found.get(1))
        .and_then(|cwd| percent_decoded(cwd.as_str()))
    else {
        return false;
    };
    plain_absolute_path(&folder)
}

/// How long a session's link may be opened after a read of its transcript gave it: the page reads it again while it is
/// open, and each read gives it again.
pub const SESSION_LINK_LIFE: Duration = Duration::from_secs(30 * 60);

/// The most session links kept at once.
const SESSION_LINKS_KEPT: usize = 16;

/// The session links the app may open (screens rework §10): each one an `activityTranscript` the app ran gave as its
/// `open` — core derives it from the session it recorded, never from what the window sends — recorded from its result
/// as `cli` returns it, and kept for `SESSION_LINK_LIFE`. Open session may be pressed more than once, so a link is not
/// taken. The window cannot have the app open a session's link no read gave, nor one of another shape.
#[derive(Default)]
pub struct SessionLinks(Mutex<Vec<(String, Instant)>>);

impl SessionLinks {
    fn kept(&self) -> MutexGuard<'_, Vec<(String, Instant)>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Records the link `call`'s `result` gave as its `open`, when `call` is a transcript's read that answered, found
    /// the transcript (`found: true`), and the link is a session's (`session_link`). Anything else records nothing.
    pub fn record(&self, call: &Call, result: &CliResult, now: Instant) {
        if !matches!(call, Call::ActivityTranscript { .. }) {
            return;
        }
        let CliResult::Ok { exit: 0, data } = result else {
            return;
        };
        if data.get("found") != Some(&serde_json::Value::Bool(true)) {
            return;
        }
        let Some(url) = data.get("open").and_then(|url| url.as_str()) else {
            return;
        };
        if !session_link(url) {
            return;
        }
        let mut kept = self.kept();
        kept.retain(|(link, at)| link != url && now.duration_since(*at) < SESSION_LINK_LIFE);
        kept.push((url.to_string(), now));
        while kept.len() > SESSION_LINKS_KEPT {
            kept.remove(0);
        }
    }

    /// Whether `url` is a link a read gave, within its life.
    pub fn holds(&self, url: &str, now: Instant) -> bool {
        let mut kept = self.kept();
        kept.retain(|(_, at)| now.duration_since(*at) < SESSION_LINK_LIFE);
        kept.iter().any(|(link, _)| link == url)
    }
}

/// The session links the app may open.
pub static SESSION_LINKS: LazyLock<SessionLinks> = LazyLock::new(SessionLinks::default);

/// The longest folder Open its folder reveals, in characters.
const REVEAL_FOLDER_LIMIT: usize = 1024;

/// How long a folder a read gave may be revealed: as long as a session's link, since the page reads again while open.
pub const REVEAL_FOLDER_LIFE: Duration = Duration::from_secs(30 * 60);

/// The most folders kept at once: a list of projects names a few each, and Activity one a session.
const REVEAL_FOLDERS_KEPT: usize = 256;

/// Whether `folder` has the shape of one Open its folder may reveal: an absolute path of at most 1,024 characters, no
/// control character anywhere in it, and no `.` or `..` step and no empty one past the first.
pub fn revealable_folder(folder: &str) -> bool {
    folder.starts_with('/')
        && folder.chars().count() <= REVEAL_FOLDER_LIMIT
        && !folder.chars().any(char::is_control)
        && (folder == "/"
            || !folder
                .split('/')
                .skip(1)
                .any(|step| step.is_empty() || step == "." || step == ".."))
}

/// The folders Open its folder may reveal in Finder (screens rework §6, boards `activity.html` and `projects.html`): each
/// one a read this app ran gave — a session's in the activity log (`activitySessions`, `activityShow`), a project's
/// (`eventsProjectsList`, `eventsProjectShow`), or the worktree of a session Agent Comms started (`eventsSessionShow`) —
/// recorded from its result as `cli` returns it, as `SessionLinks` keeps a
/// session's link: kept for `REVEAL_FOLDER_LIFE`, at most `REVEAL_FOLDERS_KEPT`, and never a path the window typed.
#[derive(Default)]
pub struct RevealFolders(Mutex<Vec<(String, Instant)>>);

impl RevealFolders {
    fn kept(&self) -> MutexGuard<'_, Vec<(String, Instant)>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Records each folder `call`'s `result` gave, when `call` is one of the four reads that give folders and it answered;
    /// a folder not of `revealable_folder`'s shape is passed over. Anything else records nothing.
    pub fn record(&self, call: &Call, result: &CliResult, now: Instant) {
        let CliResult::Ok { exit: 0, data } = result else {
            return;
        };
        let text = |value: &serde_json::Value| value.as_str().map(str::to_string);
        let folders: Vec<String> = match call {
            Call::ActivitySessions { .. } => data
                .get("sessions")
                .and_then(|sessions| sessions.as_array())
                .map(|sessions| {
                    sessions
                        .iter()
                        .filter_map(|session| session.get("folder").and_then(text))
                        .collect()
                })
                .unwrap_or_default(),
            Call::ActivityShow { .. } => data
                .get("session")
                .and_then(|session| session.get("folder"))
                .and_then(text)
                .into_iter()
                .collect(),
            Call::EventsProjectsList {} => data
                .get("projects")
                .and_then(|projects| projects.as_array())
                .map(|projects| projects.iter().flat_map(project_folders).collect())
                .unwrap_or_default(),
            Call::EventsProjectShow { .. } => {
                data.get("project").map(project_folders).unwrap_or_default()
            }
            // A session Agent Comms started (native sessions design 2026-11-21 §6.1): its worktree, for Open its folder.
            Call::EventsSessionShow { .. } => data
                .get("session")
                .and_then(|session| session.get("worktree"))
                .and_then(text)
                .into_iter()
                .collect(),
            _ => return,
        };
        let mut kept = self.kept();
        for folder in folders
            .into_iter()
            .filter(|folder| revealable_folder(folder))
        {
            kept.retain(|(each, at)| {
                *each != folder && now.duration_since(*at) < REVEAL_FOLDER_LIFE
            });
            kept.push((folder, now));
        }
        while kept.len() > REVEAL_FOLDERS_KEPT {
            kept.remove(0);
        }
    }

    /// Whether `folder` is one a read gave, within its life.
    pub fn holds(&self, folder: &str, now: Instant) -> bool {
        let mut kept = self.kept();
        kept.retain(|(_, at)| now.duration_since(*at) < REVEAL_FOLDER_LIFE);
        kept.iter().any(|(each, _)| each == folder)
    }
}

/// A project's folders, as the event service lists them: `folders[].folder`.
fn project_folders(project: &serde_json::Value) -> Vec<String> {
    project
        .get("folders")
        .and_then(|folders| folders.as_array())
        .map(|folders| {
            folders
                .iter()
                .filter_map(|folder| folder.get("folder").and_then(|path| path.as_str()))
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

/// The folders Open its folder may reveal.
pub static REVEAL_FOLDERS: LazyLock<RevealFolders> = LazyLock::new(RevealFolders::default);

/// Reveals `folder` in Finder (Open its folder), with `open` doing it: only on a Mac; only a folder a read this app ran
/// gave (`RevealFolders`), never a path the window typed; of `revealable_folder`'s shape; and there, a folder, as it is
/// now. Anything else is refused, and nothing is opened.
pub fn reveal_folder_with(
    folders: &RevealFolders,
    folder: &str,
    platform: Platform,
    now: Instant,
    open: impl FnOnce(&Path) -> Result<(), AppError>,
) -> Result<(), AppError> {
    if platform != Platform::MacOs {
        return Err(AppError::refused(
            "Open its folder is a Mac's: Finder shows it",
        ));
    }
    if !folders.holds(folder, now) {
        return Err(AppError::refused(
            "the app reveals only a folder its own read of a session or a project gave",
        ));
    }
    if !revealable_folder(folder) {
        return Err(AppError::refused(
            "that folder can't be passed on safely: a full path with no control character",
        ));
    }
    match fs::metadata(folder) {
        Ok(metadata) if metadata.is_dir() => open(Path::new(folder)),
        Ok(_) => Err(AppError::refused("that is not a folder")),
        Err(_) => Err(AppError::refused("that folder isn't there any more")),
    }
}

/// Finder's own reveal: `/usr/bin/open -R <folder>`, with no shell, the folder its own argument, and the child's
/// environment the allow-list every child of the app gets.
pub fn open_in_finder(folder: &Path) -> Result<(), AppError> {
    let status = std::process::Command::new("/usr/bin/open")
        .arg("-R")
        .arg(folder)
        .env_clear()
        .envs(crate::runner::child_env(std::env::vars_os(), false, false))
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .map_err(|error| AppError::io(format!("Finder could not be asked: {error}")))?;
    if status.success() {
        Ok(())
    } else {
        Err(AppError::io("Finder did not show the folder"))
    }
}

/// Whether `open_link` opens `url` whatever the app ran: a doctor fix's link, the Judges README, a queue item's link, or
/// the Linear issue a delivery added. A sign-in's page opens only through `SIGN_IN_LINKS`, once; a session's link only
/// through `SESSION_LINKS`. Claude Stream's working-folders link never opens here: `open_working_folders_link_with` opens it
/// in Claude Stream itself.
pub fn may_open(url: &str) -> bool {
    allowed_link(url) || queue_link(url) || linear_issue_link(url)
}

/// Opens `url` in the default browser, once `may_open` takes it.
pub fn open_link(app: &AppHandle, url: &str) -> Result<(), AppError> {
    if !may_open(url)
        && !SIGN_IN_LINKS.take(url, Platform::current(), Instant::now())
        && !SESSION_LINKS.holds(url, Instant::now())
    {
        return Err(AppError::refused(
            "the app opens only https links to the pages doctor fixes name (api.slack.com, myaccount.google.com and console.cloud.google.com), the events service's README at its Judges section, where TypeSafe and OpenRouter give out API keys, a queue item's message as the event service links it, on mail.google.com or app.slack.com, a Linear issue a delivery added, on linear.app, on a Mac the start of a Gmail or Slack sign-in or a Linear approval the app has just run, once, on accounts.google.com, slack.com or linear.app, and a Claude Code session Active work has just read, in Claude Code",
        ));
    }
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|error| AppError::io(format!("the link could not be opened: {error}")))
}

/// Claude Stream's link that asks it to add working folders (discover-projects design 2026-11-18 §7.3): each Claude
/// Stream app's own scheme — Pilot's, and Dev's — then `//working-folders/add`, exactly, each with the bundle id of the
/// app that is that Claude Stream. The link opens in that app by its id, never in whatever else claims the scheme. Its
/// relay says its own app's, and the event service passes it on (`relay.addFoldersLink`, and the ticket's `link`).
pub const WORKING_FOLDERS_LINKS: [(&str, &str); 2] = [
    (
        "claude-stream-pilot://working-folders/add",
        "com.cueplusplus.claude-stream.pilot",
    ),
    (
        "claude-stream-dev://working-folders/add",
        "com.cueplusplus.claude-stream.dev",
    ),
];

/// The most folders one working-folders link names (§7.3).
pub const WORKING_FOLDERS_MOST: usize = 20;

/// Whether `ticket` has the shape of one the event service's `integration folders-ticket agent-sessions` gives: 22 to
/// 64 of `A-Z a-z 0-9 _ -`. Claude Stream checks it is one its relay issued; the app only refuses any other shape, and
/// never says a ticket back.
fn ticket_shape(ticket: &str) -> bool {
    (22..=64).contains(&ticket.len())
        && ticket
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
}

/// `value` percent-encoded for a query: every byte but RFC 3986's unreserved ones (letters, digits, `-`, `.`, `_`, `~`)
/// written as `%XX`, upper-case, so `/`, a space, `&`, `=`, `#`, `+` and anything past ASCII can't end or split a value:
/// a folder named `x&folder=/y` stays one folder.
fn percent_encoded(value: &str) -> String {
    let mut out = String::with_capacity(value.len() * 3);
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_' | b'~') {
            out.push(char::from(byte));
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

/// How long a folder `project folder` said is outside the allowed folders may be sent to Claude Stream after that read.
pub const OUTSIDE_FOLDER_LIFE: Duration = Duration::from_secs(30 * 60);

/// The most such folders kept at once: Discover reads a folder or two a row.
const OUTSIDE_FOLDERS_KEPT: usize = 512;

/// The folders the app may ask Claude Stream to add (security review of §7): each one the app's latest `project folder`
/// read answered `outside-roots` for — recorded from its result as `cli` returns it, as `SessionLinks` keeps a session's
/// link — and forgotten once a later read of it answers anything else. The window cannot send a folder no read found
/// outside, nor one a read has since found inside.
#[derive(Default)]
pub struct OutsideFolders(Mutex<Vec<(String, Instant)>>);

impl OutsideFolders {
    fn kept(&self) -> MutexGuard<'_, Vec<(String, Instant)>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Records what a `project folder` read that answered said of its folder: outside the allowed folders, kept; any
    /// other answer, forgotten. A failed read, or any other call, changes nothing.
    pub fn record(&self, call: &Call, result: &CliResult, now: Instant) {
        let Call::EventsProjectFolder { path, .. } = call else {
            return;
        };
        let CliResult::Ok { exit: 0, data } = result else {
            return;
        };
        let folder = path.as_str();
        let outside = data.get("state").and_then(|state| state.as_str()) == Some("outside-roots");
        let mut kept = self.kept();
        kept.retain(|(each, at)| each != folder && now.duration_since(*at) < OUTSIDE_FOLDER_LIFE);
        if outside {
            kept.push((folder.to_string(), now));
        }
        while kept.len() > OUTSIDE_FOLDERS_KEPT {
            kept.remove(0);
        }
    }

    /// Whether the latest read of `folder` found it outside, within its life.
    pub fn holds(&self, folder: &str, now: Instant) -> bool {
        let mut kept = self.kept();
        kept.retain(|(_, at)| now.duration_since(*at) < OUTSIDE_FOLDER_LIFE);
        kept.iter().any(|(each, _)| each == folder)
    }
}

/// The folders the app may ask Claude Stream to add.
pub static OUTSIDE_FOLDERS: LazyLock<OutsideFolders> = LazyLock::new(OutsideFolders::default);

/// Whether `folder` is `home` or holds it (the owner, 2026-11-19: a project at the home folder is for grouping only,
/// never a folder to work in; security review of c35075b8e): both by their real paths, as `real` resolves them, so a link
/// to the home or another spelling of it is the home; compared without case, as a Mac's disk names them; and true — so
/// refused — when either can't be resolved.
fn is_or_holds_home(folder: &str, home: &str, real: &impl Fn(&str) -> Option<PathBuf>) -> bool {
    let (Some(folder), Some(home)) = (real(folder), real(home)) else {
        return true;
    };
    let words = |path: &Path| {
        path.to_string_lossy()
            .to_lowercase()
            .trim_end_matches('/')
            .to_string()
    };
    let (folder, home) = (words(&folder), words(&home));
    folder.is_empty()
        || home.is_empty()
        || folder == home
        || home.starts_with(&format!("{folder}/"))
}

/// The working-folders link for `ticket` and `folders` (§7.2, §7.3, security review of §7), and the bundle id of the
/// Claude Stream it opens in, or why not: `link` one of `WORKING_FOLDERS_LINKS` exactly; `ticket` of `ticket_shape`'s
/// shape; one to `WORKING_FOLDERS_MOST` folders, each a whole absolute path as a step's folder is
/// (`rule_editor::whole_folder`: at most 1,024 bytes, not `/`, no `.` or `..` step, no empty one, and no control or format
/// character — so no NUL, no line break and no bidi control), neither the person's `home` nor a folder holding it by
/// their real paths (`is_or_holds_home`), and one the app's latest read found outside the allowed folders
/// (`OutsideFolders`). It is `<link>?ticket=<ticket>&folder=<folder>…`, every value percent-encoded, the folders in the
/// order given. A refusal never says the ticket. Claude Stream takes none of it on trust: it checks the ticket, resolves
/// each folder, drops what it won't add, and asks in its own dialog.
pub fn working_folders_link(
    outside: &OutsideFolders,
    link: &str,
    ticket: &str,
    folders: &[String],
    home: &str,
    real: impl Fn(&str) -> Option<PathBuf>,
    now: Instant,
) -> Result<(&'static str, String), AppError> {
    let Some((own, bundle)) = WORKING_FOLDERS_LINKS.iter().find(|(own, _)| *own == link) else {
        return Err(AppError::refused(
            "the app opens only Claude Stream's own link to add working folders: claude-stream-pilot://working-folders/add or claude-stream-dev://working-folders/add",
        ));
    };
    if !ticket_shape(ticket) {
        return Err(AppError::refused(
            "that is not a ticket the event service gives for Claude Stream's working folders",
        ));
    }
    if folders.is_empty() || folders.len() > WORKING_FOLDERS_MOST {
        return Err(AppError::refused(format!(
            "one link names from 1 to {WORKING_FOLDERS_MOST} folders"
        )));
    }
    if let Some(wrong) = folders
        .iter()
        .find(|folder| !crate::rule_editor::whole_folder(folder))
    {
        return Err(AppError::refused(format!(
            "{wrong:?} can't be passed on: a folder is a whole absolute path, with no . or .. step and no control character"
        )));
    }
    if folders
        .iter()
        .any(|folder| is_or_holds_home(folder, home, &real))
    {
        return Err(AppError::refused(
            "the app never asks Claude Stream to add your home folder, a folder that holds it, or a folder it can't find",
        ));
    }
    if let Some(inside) = folders.iter().find(|folder| !outside.holds(folder, now)) {
        return Err(AppError::refused(format!(
            "{inside:?} isn't a folder the app's last read found outside the folders sessions may work in"
        )));
    }
    let query: Vec<String> = std::iter::once(format!("ticket={}", percent_encoded(ticket)))
        .chain(
            folders
                .iter()
                .map(|folder| format!("folder={}", percent_encoded(folder))),
        )
        .collect();
    Ok((bundle, format!("{own}?{}", query.join("&"))))
}

/// The longest a ticket is kept, whatever its own `expiresAt` says.
pub const FOLDERS_TICKET_LIFE_MOST: Duration = Duration::from_secs(10 * 60);

/// The ticket for Claude Stream's working-folders link (security review of c35075b8e): the one the event service's
/// `integration folders-ticket agent-sessions` last gave, with its link, kept here until its `expiresAt` (at most
/// `FOLDERS_TICKET_LIFE_MOST`) and taken once by `open_working_folders_link`. The window never has it: `cli` gives the
/// window that answer without it (`without_ticket`). Recorded from the result as `cli` returns it, as a sign-in's link is.
#[derive(Default)]
pub struct FoldersTickets(Mutex<Option<(&'static str, String, Instant)>>);

impl FoldersTickets {
    fn kept(&self) -> MutexGuard<'_, Option<(&'static str, String, Instant)>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Keeps the ticket `call`'s `result` gave, when `call` is the ticket's and it answered `{ link, ticket, expiresAt }`
    /// with the link one of `WORKING_FOLDERS_LINKS`, the ticket of its shape, and `expiresAt` an ISO time still to come
    /// (`wall` is now, by the clock). It replaces any kept before. Anything else keeps nothing new.
    pub fn record(&self, call: &Call, result: &CliResult, now: Instant, wall: SystemTime) {
        if !matches!(call, Call::IntegrationFoldersTicket {}) {
            return;
        }
        let CliResult::Ok { exit: 0, data } = result else {
            return;
        };
        let text = |name: &str| data.get(name).and_then(|value| value.as_str());
        let Some((link, _)) = WORKING_FOLDERS_LINKS
            .iter()
            .find(|(own, _)| Some(*own) == text("link"))
        else {
            return;
        };
        let Some(ticket) = text("ticket").filter(|ticket| ticket_shape(ticket)) else {
            return;
        };
        let Some(left) = text("expiresAt")
            .and_then(crate::event_service::parse_iso)
            .and_then(|expires| expires.duration_since(wall).ok())
            .filter(|left| !left.is_zero())
        else {
            return;
        };
        *self.kept() = Some((
            link,
            ticket.to_string(),
            now + left.min(FOLDERS_TICKET_LIFE_MOST),
        ));
    }

    /// The kept ticket and its link, once: taken whether or not it is still fresh, and `None` when it isn't.
    pub fn take(&self, now: Instant) -> Option<(&'static str, String)> {
        let (link, ticket, until) = self.kept().take()?;
        (now < until).then_some((link, ticket))
    }
}

/// The ticket the app may put in Claude Stream's working-folders link.
pub static FOLDERS_TICKETS: LazyLock<FoldersTickets> = LazyLock::new(FoldersTickets::default);

/// `result` as the window may see it: the ticket's answer without its ticket, which only Rust keeps; any other as it is.
pub fn without_ticket(call: &Call, result: CliResult) -> CliResult {
    match (call, result) {
        (Call::IntegrationFoldersTicket {}, CliResult::Ok { exit, mut data }) => {
            if let Some(fields) = data.as_object_mut() {
                fields.remove("ticket");
            }
            CliResult::Ok { exit, data }
        }
        (_, result) => result,
    }
}

/// Claude Stream is a Mac app: its working folders are asked for on a Mac only.
pub fn working_folders_on(platform: Platform) -> Result<(), AppError> {
    if platform == Platform::MacOs {
        Ok(())
    } else {
        Err(AppError::refused(
            "Claude Stream's working folders are added on a Mac: Claude Stream is a Mac app",
        ))
    }
}

/// Asks Claude Stream to add `folders` to its working folders (§7.2): the ticket `tickets` keeps, taken once — none
/// fresh, nothing opens — in the link `working_folders_link` builds and checks, opened by `open` in the Claude Stream
/// app whose link it is (its bundle id). Claude Stream asks the person; the yes is never the app's.
pub fn open_working_folders_link_with(
    outside: &OutsideFolders,
    tickets: &FoldersTickets,
    folders: &[String],
    home: &str,
    real: impl Fn(&str) -> Option<PathBuf>,
    now: Instant,
    open: impl FnOnce(&str, &str) -> Result<(), AppError>,
) -> Result<(), AppError> {
    let Some((link, ticket)) = tickets.take(now) else {
        return Err(AppError::refused(
            "no ticket from the event service for Claude Stream's working folders is fresh: ask for one first",
        ));
    };
    let (bundle, url) = working_folders_link(outside, link, &ticket, folders, home, real, now)?;
    open(bundle, &url)
}

/// Opens `url` in the app whose bundle id is `bundle`: `/usr/bin/open -b <bundle> <url>`, with no shell, each its own
/// argument, and the child's environment the allow-list every child of the app gets. Its error never says the link,
/// which holds a ticket.
pub fn open_in_app(bundle: &str, url: &str) -> Result<(), AppError> {
    let status = std::process::Command::new("/usr/bin/open")
        .arg("-b")
        .arg(bundle)
        .arg(url)
        .env_clear()
        .envs(crate::runner::child_env(std::env::vars_os(), false, false))
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .map_err(|_| AppError::io("Claude Stream could not be asked"))?;
    if status.success() {
        Ok(())
    } else {
        Err(AppError::io(
            "Claude Stream did not open: is it installed on this Mac?",
        ))
    }
}

/// The profile file `profile init` named, when it is one the app may open: an absolute path whose folder is
/// `<config>/compose/` itself, with a name ending in `.md`, that is a file there — not a link, and not a folder — and
/// whose real folder is the compose folder's. Anything else is refused, whatever the CLI said.
pub fn profile_file(config_dir: &str, reported: &str) -> Result<PathBuf, AppError> {
    let compose = Path::new(config_dir).join("compose");
    let refused = || {
        AppError::refused(format!(
            "{reported:?} is not a profile file in {}: the app opens only the .md files there",
            compose.display()
        ))
    };
    let path = Path::new(reported);
    if !path.is_absolute()
        || path
            .components()
            .any(|part| matches!(part, Component::CurDir | Component::ParentDir))
    {
        return Err(refused());
    }
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(refused)?;
    let stem = name.strip_suffix(".md").ok_or_else(refused)?;
    if stem.is_empty() || path.parent() != Some(compose.as_path()) {
        return Err(refused());
    }
    let metadata = fs::symlink_metadata(path).map_err(|_| refused())?;
    if !metadata.is_file() {
        return Err(refused());
    }
    let real_folder = fs::canonicalize(&compose).map_err(|_| refused())?;
    let real = fs::canonicalize(path).map_err(|_| refused())?;
    if real.parent() != Some(real_folder.as_path()) {
        return Err(refused());
    }
    Ok(path.to_path_buf())
}

/// What `profile init` answered: the file and whether it made it, or its failure, with the CLI's own code.
pub fn read_profile_init(result: CliResult) -> Result<ProfileOpened, AppError> {
    match result {
        CliResult::Ok { exit: 0, data } => {
            match (
                data.get("path").and_then(|path| path.as_str()),
                data.get("created").and_then(|created| created.as_bool()),
            ) {
                (Some(path), Some(created)) => Ok(ProfileOpened {
                    path: path.to_string(),
                    created,
                }),
                _ => Err(AppError::io("profile init named no file")),
            }
        }
        CliResult::Failed {
            code,
            message,
            hint,
            ..
        } => Err(AppError {
            code,
            message: match hint {
                Some(hint) => format!("{message} {hint}"),
                None => message,
            },
        }),
        other => Err(AppError::io(format!(
            "profile init answered with something else: {}",
            match other {
                CliResult::Ok { exit, .. } => format!("exit {exit}"),
                CliResult::ApprovalPending { .. } => "an approval".into(),
                CliResult::Version { .. } => "a version".into(),
                CliResult::Failed { .. } => "a failure".into(),
            }
        ))),
    }
}

/// Opens one writing profile in the default editor: `profile init` makes it if it is missing (`user.md` with no
/// account, the account's, or one conversation's) and says where it is; the app opens only that file, and only when
/// `profile_file` takes it. The CLI's code comes back when it refuses: an account that is not connected, say.
pub fn open_profile(
    app: &AppHandle,
    ctx: &RunContext,
    account: Option<AccountName>,
    conversation: Option<ConversationId>,
) -> Result<ProfileOpened, AppError> {
    let opened = read_profile_init(run(
        &Call::ProfileInit {
            account,
            conversation,
        },
        ctx,
    ))?;
    let path = profile_file(&ctx.folders.config_dir, &opened.path)?;
    app.opener()
        .open_path(path.to_string_lossy(), None::<&str>)
        .map_err(|error| AppError::io(format!("the profile could not be opened: {error}")))?;
    Ok(opened)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::UNIX_EPOCH;

    /// A read's answer as `cli` returns it.
    fn answered(data: serde_json::Value) -> CliResult {
        CliResult::Ok { exit: 0, data }
    }

    fn call_of(value: serde_json::Value) -> Call {
        serde_json::from_value(value).expect("a call")
    }

    /// A Finder that is never asked: what a refusal must leave alone.
    fn no_finder(_: &Path) -> Result<(), AppError> {
        panic!("Finder was asked")
    }

    /// Open its folder reveals only a folder a read gave: a session's (both reads), a project's (both reads), and
    /// nothing a read of anything else names, nor a path never read.
    #[test]
    #[cfg_attr(
        windows,
        ignore = "a folder's path is a Unix one: projects, and the event service that runs them, are not on Windows in this release"
    )]
    fn open_its_folder_reveals_only_a_folder_a_read_gave() {
        let dir = tempfile::tempdir().expect("a folder");
        let root = dir.path().canonicalize().expect("its real path");
        let folder = |name: &str| {
            let path = root.join(name);
            std::fs::create_dir_all(&path).expect("made");
            path.to_string_lossy().into_owned()
        };
        let (site, booking, billing, notes, elsewhere) = (
            folder("site"),
            folder("booking"),
            folder("billing"),
            folder("notes"),
            folder("elsewhere"),
        );
        let folders = RevealFolders::default();
        let now = Instant::now();
        folders.record(
            &call_of(serde_json::json!({ "kind": "activitySessions", "since": "30d" })),
            &answered(serde_json::json!({ "sessions": [{ "folder": site }, { "folder": null }] })),
            now,
        );
        folders.record(
            &call_of(serde_json::json!({ "kind": "eventsProjectsList" })),
            &answered(serde_json::json!({ "projects": [{ "folders": [{ "folder": booking, "kind": "checkout" }] }] })),
            now,
        );
        folders.record(
            &call_of(serde_json::json!({ "kind": "eventsProjectShow", "projectId": "acme-site" })),
            &answered(serde_json::json!({ "project": { "folders": [{ "folder": billing }] } })),
            now,
        );
        folders.record(
            &call_of(serde_json::json!({ "kind": "activityShow", "session": "7c1e5b9a0d2f4e68", "since": "7d" })),
            &answered(serde_json::json!({ "session": { "folder": notes } })),
            now,
        );
        // Another read that names a folder records nothing; neither does a failed one.
        folders.record(
            &call_of(serde_json::json!({ "kind": "approvalsPending" })),
            &answered(serde_json::json!({ "sessions": [{ "folder": elsewhere }] })),
            now,
        );
        for given in [&site, &booking, &billing, &notes] {
            let mut asked = None;
            reveal_folder_with(&folders, given, Platform::MacOs, now, |path| {
                asked = Some(path.to_path_buf());
                Ok(())
            })
            .expect("revealed");
            assert_eq!(asked.as_deref(), Some(Path::new(given.as_str())));
        }
        let refused = reveal_folder_with(&folders, &elsewhere, Platform::MacOs, now, no_finder)
            .expect_err("never read");
        assert_eq!(refused.code, "APP_REFUSED");
        // Off a Mac, nothing; and past its life, a read's folder is gone.
        for platform in [Platform::Windows, Platform::Linux] {
            assert!(reveal_folder_with(&folders, &site, platform, now, no_finder).is_err());
        }
        assert!(reveal_folder_with(
            &folders,
            &site,
            Platform::MacOs,
            now + REVEAL_FOLDER_LIFE,
            no_finder
        )
        .is_err());
    }

    /// A relative path, a file, one not there, and control characters are refused, even when a read gave them.
    #[test]
    fn open_its_folder_refuses_a_relative_path_a_file_a_gone_folder_and_control_characters() {
        let dir = tempfile::tempdir().expect("a folder");
        let root = dir.path().canonicalize().expect("its real path");
        let file = root.join("notes.txt");
        std::fs::write(&file, "notes").expect("a file");
        let with_control = root.join("bad\u{7}name");
        // Windows allows no control character in a name; there the folder is simply not there, and refused all the same.
        #[cfg(unix)]
        std::fs::create_dir_all(&with_control).expect("made");
        let gone = root.join("gone");
        let dotted = format!("{}/./x", root.display());
        let given = [
            "work/site".to_string(),
            "~/work/site".to_string(),
            file.to_string_lossy().into_owned(),
            with_control.to_string_lossy().into_owned(),
            gone.to_string_lossy().into_owned(),
            dotted,
            format!("{}/../x", root.display()),
            format!("{}\n/x", root.display()),
        ];
        let folders = RevealFolders::default();
        let now = Instant::now();
        // Recorded however the read gave them: the reveal holds each to its shape and to the disk as it is now.
        {
            let mut kept = folders.kept();
            for each in &given {
                kept.push((each.clone(), now));
            }
        }
        for each in &given {
            let refused = reveal_folder_with(&folders, each, Platform::MacOs, now, no_finder)
                .expect_err("refused");
            assert_eq!(refused.code, "APP_REFUSED", "{each:?}");
        }
        // A read never records one of those shapes to begin with.
        let fresh = RevealFolders::default();
        fresh.record(
            &call_of(serde_json::json!({ "kind": "activitySessions", "since": "30d" })),
            &answered(serde_json::json!({ "sessions": given.iter().map(|folder| serde_json::json!({ "folder": folder })).collect::<Vec<_>>() })),
            now,
        );
        for each in &given[..2] {
            assert!(!fresh.holds(each, now), "{each:?}");
        }
        assert!(!fresh.holds(&with_control.to_string_lossy(), now));
        assert!(revealable_folder("/"));
        assert!(!revealable_folder(""));
        assert!(!revealable_folder("/a//b"));
        assert!(!revealable_folder(&format!(
            "/{}",
            "a".repeat(REVEAL_FOLDER_LIMIT)
        )));
    }

    /// A started session's show gives its worktree, and nothing else of its answer is a folder to reveal (native
    /// sessions design 2026-11-21 §6.1): not a path its turn changed, which a sender steered.
    #[test]
    fn open_its_folder_takes_a_started_sessions_worktree_from_its_show() {
        let folders = RevealFolders::default();
        let now = Instant::now();
        folders.record(
            &call_of(serde_json::json!({ "kind": "eventsSessionShow", "session": "0f8fad5b-d9cb-469f-a165-70867728950e" })),
            &answered(serde_json::json!({
                "session": { "id": "0f8fad5b-d9cb-469f-a165-70867728950e", "worktree": "/example/jo/work/acme-site-wt/ns-01234567" },
                "changed": [{ "path": "/example/jo/.ssh", "change": "made", "kind": "other" }],
                "transcript": { "found": false, "reason": "NO_TRANSCRIPT", "lines": [], "partial": false, "lastAt": null }
            })),
            now,
        );
        assert!(folders.holds("/example/jo/work/acme-site-wt/ns-01234567", now));
        assert!(!folders.holds("/example/jo/.ssh", now));
        assert_eq!(folders.kept().len(), 1);
    }

    /// Kept to a bounded count: the oldest goes first.
    #[test]
    fn open_its_folder_keeps_a_bounded_count() {
        let folders = RevealFolders::default();
        let now = Instant::now();
        let many: Vec<serde_json::Value> = (0..(REVEAL_FOLDERS_KEPT + 4))
            .map(|index| serde_json::json!({ "folder": format!("/example/home/work/p{index}") }))
            .collect();
        folders.record(
            &call_of(serde_json::json!({ "kind": "activitySessions", "since": "30d" })),
            &answered(serde_json::json!({ "sessions": many })),
            now,
        );
        assert_eq!(folders.kept().len(), REVEAL_FOLDERS_KEPT);
        assert!(!folders.holds("/example/home/work/p0", now));
        assert!(folders.holds(
            &format!("/example/home/work/p{}", REVEAL_FOLDERS_KEPT + 3),
            now
        ));
    }
    use std::fs;
    use std::path::Path;

    #[test]
    fn links_allow_only_the_hosts_doctor_fixes_name() {
        for url in [
            "https://api.slack.com/apps",
            "https://api.slack.com/apps/A0123/oauth?x=1#scopes",
            "https://api.slack.com/apps/A0123/app-manifest",
            "https://console.cloud.google.com/apis/credentials?project=example",
            "https://myaccount.google.com/permissions",
            "https://myaccount.google.com/connections",
            "https://Console.Cloud.Google.com/",
            "https://API.SLACK.COM/apps",
        ] {
            assert!(allowed_link(url), "{url} was refused");
        }
        for url in [
            // Slack's and Google's other hosts: no doctor fix sends a person there (DA16, after review).
            "https://slack.com",
            "https://slack.com/",
            "https://app.slack.com/client",
            "https://example.slack.com/admin",
            "https://google.com/",
            "https://www.google.com/",
            "https://accounts.google.com/o/oauth2/v2/auth?scope=a%20b",
            "https://support.google.com/accounts",
            "https://evil.api.slack.com/apps",
            // Google's redirect opens anywhere, on whichever of its hosts serves it.
            "https://www.google.com/url?q=https://evil.example/",
            "https://console.cloud.google.com/url?q=https://evil.example/",
            "https://myaccount.google.com/url?q=https%3A%2F%2Fevil.example",
            "https://myaccount.google.com/url",
            "https://myaccount.google.com/URL?q=x",
            "https://myaccount.google.com/url/?q=x",
            "",
            "http://slack.com/",
            "HTTPS://slack.com/",
            "https:slack.com",
            "https:/slack.com",
            "ftp://slack.com/",
            "javascript:alert(1)//https://slack.com",
            "file:///etc/passwd",
            "https://slack.com.evil.example/",
            "https://evilslack.com/",
            "https://notgoogle.com/",
            "https://google.com.evil.example/",
            "https://slack.com@evil.example/",
            "https://user:pass@slack.com/",
            "https://evil.example\\@slack.com/",
            "https://evil.example\\.slack.com/",
            "https://evil.example#.slack.com",
            "https://evil.example?.slack.com",
            "https://evil.example/.slack.com",
            "https://slack.com:8443/",
            "https://slack.com:443/",
            "https://slack.com./",
            "https://.slack.com/",
            "https://a..slack.com/",
            "https://-a.slack.com/",
            "https://%73lack.com/",
            "https://[::1]/",
            "https://127.0.0.1/",
            "https://slack.com/ path",
            "https://slack.com/\npath",
            "https://slack.com/\u{202E}moc",
            "https://sl\u{e4}ck.com/",
            "https://slack.com/\"onclick",
            "https://slack.com/<script>",
            "https://xn--slck-loa.com/",
        ] {
            assert!(!allowed_link(url), "{url:?} was allowed");
        }
        let long = format!("https://slack.com/{}", "a".repeat(4096));
        assert!(!allowed_link(&long));
    }

    /// Settings → AI providers (0.32.0) opens the two pages where a person gets a key, exactly, and nothing else on
    /// either host: not TypeSafe's or OpenRouter's other pages, not the same page another way.
    #[test]
    fn links_allow_the_two_provider_key_pages_and_nothing_else_there() {
        assert_eq!(TYPESAFE_KEYS, "https://console.typesafe.ai/keys");
        assert_eq!(OPENROUTER_KEYS, "https://openrouter.ai/settings/keys");
        assert!(allowed_link(TYPESAFE_KEYS) && may_open(TYPESAFE_KEYS));
        assert!(allowed_link(OPENROUTER_KEYS) && may_open(OPENROUTER_KEYS));
        for url in [
            "https://console.typesafe.ai/",
            "https://console.typesafe.ai/keys/",
            "https://console.typesafe.ai/keys?x=1",
            "https://console.typesafe.ai/billing",
            "https://typesafe.ai/keys",
            "https://openrouter.ai/",
            "https://openrouter.ai/settings/keys/",
            "https://openrouter.ai/settings/credits",
            "https://openrouter.ai/keys",
            "http://openrouter.ai/settings/keys",
            "https://openrouter.ai.evil.example/settings/keys",
            "https://OpenRouter.ai/settings/keys",
        ] {
            assert!(!may_open(url), "{url} was allowed");
        }
    }

    /// The Judges section's "How to set it up" (0.27.1) opens one fixed page: the events service's README at its
    /// Judges section. Nothing else of GitHub's opens, not even the same page another way.
    #[test]
    fn links_allow_the_judges_readme_and_nothing_else_on_github() {
        assert_eq!(
            JUDGES_HELP,
            "https://github.com/crissmoldovan/agent-communications/blob/main/packages/events-daemon/README.md#judges"
        );
        assert!(allowed_link(JUDGES_HELP));
        for url in [
            "https://github.com/",
            "https://github.com/crissmoldovan/agent-communications",
            "https://github.com/crissmoldovan/agent-communications/blob/main/packages/events-daemon/README.md",
            "https://github.com/crissmoldovan/agent-communications/blob/main/packages/events-daemon/README.md#judges-x",
            "https://github.com/crissmoldovan/agent-communications/blob/main/packages/events-daemon/README.md#Judges",
            "https://github.com/crissmoldovan/agent-communications/blob/main/packages/events-daemon/README.md?x=1#judges",
            "https://github.com/crissmoldovan/agent-communications/blob/main/packages/events-daemon/README.md#judges/",
            "https://github.com/crissmoldovan/agent-communications/blob/dev/packages/events-daemon/README.md#judges",
            "https://github.com/crissmoldovan/agent-communications/blob/main/packages/core/README.md#judges",
            "https://github.com/someone/agent-communications/blob/main/packages/events-daemon/README.md#judges",
            "https://GitHub.com/crissmoldovan/agent-communications/blob/main/packages/events-daemon/README.md#judges",
            "https://github.com.evil.example/crissmoldovan/agent-communications/blob/main/packages/events-daemon/README.md#judges",
            "https://gist.github.com/crissmoldovan/agent-communications/blob/main/packages/events-daemon/README.md#judges",
            "https://github.com:443/crissmoldovan/agent-communications/blob/main/packages/events-daemon/README.md#judges",
            "http://github.com/crissmoldovan/agent-communications/blob/main/packages/events-daemon/README.md#judges",
            " https://github.com/crissmoldovan/agent-communications/blob/main/packages/events-daemon/README.md#judges",
            "https://github.com/crissmoldovan/agent-communications/blob/main/packages/events-daemon/README.md#judges ",
            "https://github.com/crissmoldovan/agent-communications/blob/main/packages/events-daemon/README.md#judges\n",
            "https://github.com/login?return_to=/crissmoldovan/agent-communications",
        ] {
            assert!(!allowed_link(url), "{url:?} was allowed");
        }
    }

    /// A queue item's links as the event service makes them, and the near misses on the same hosts
    /// (`src/test/fixtures/queue-links.json`, which `src/test/queue.test.tsx` holds the TypeScript port to as well).
    const QUEUE_LINKS: &str = include_str!("../../src/test/fixtures/queue-links.json");

    fn queue_links() -> (Vec<(String, String)>, Vec<String>) {
        let fixture: serde_json::Value =
            serde_json::from_str(QUEUE_LINKS).expect("queue-links.json");
        let opens = fixture["opens"]
            .as_array()
            .expect("opens")
            .iter()
            .map(|link| {
                (
                    link["kind"].as_str().expect("a kind").to_string(),
                    link["url"].as_str().expect("a url").to_string(),
                )
            })
            .collect();
        let refused = fixture["refused"]
            .as_array()
            .expect("refused")
            .iter()
            .map(|url| url.as_str().expect("a url").to_string())
            .collect();
        (opens, refused)
    }

    /// A queue item's "Open in Gmail" and "Open in Slack" (0.30.0) open exactly the two shapes the event service makes
    /// (`queueItemLink`): Gmail's `/mail/u/<n>/#all/<id>` or `/mail/?authuser=<encoded address>#all/<id>`, and Slack's
    /// `/client/<team>/<channel>` with, if anything, `/thread/<channel>-<ts>`. A doctor fix still opens none of them.
    #[test]
    fn queue_links_open_exactly_the_shapes_the_event_service_makes() {
        let (opens, _) = queue_links();
        assert!(opens.len() >= 10);
        for (kind, url) in &opens {
            assert!(queue_link(url), "{kind}: {url} was refused");
            assert!(may_open(url), "{kind}: {url} would not open");
            assert!(!allowed_link(url), "{url} is a doctor fix's link");
        }
        // A Gmail link of every account number and every id the event service writes, and every Slack shape.
        for account in ["u/0/", "u/9/", "u/42/", "?authuser=someone%40example.com"] {
            for id in ["1", "18c2f0a1b2c3d4e5", "a-b_C", &"Z".repeat(128)] {
                let url = format!("https://mail.google.com/mail/{account}#all/{id}");
                assert!(queue_link(&url), "{url}");
            }
        }
        for thread in [
            "",
            "/thread/C0123ABCD-1792921860.000100",
            "/thread/C0123ABCD-0.000000",
        ] {
            let url = format!("https://app.slack.com/client/T0123ABCD/C0123ABCD{thread}");
            assert!(queue_link(&url), "{url}");
        }
    }

    /// Anything else on those hosts is refused: Gmail's compose page, a Slack workspace's own host, Slack's admin, and
    /// each real shape with anything added or taken away.
    /// A Linear issue a delivery added (0.33.0): exactly the address the event service keeps, and nothing else of
    /// Linear's — not its settings, its API, another host, a title's words or a query.
    #[test]
    fn linear_issue_links_open_exactly_the_address_a_delivery_keeps() {
        for url in [
            "https://linear.app/example/issue/CUE-1",
            "https://linear.app/issue/CUE-12",
            "https://linear.app/example-co/issue/OPS_2-1234567890",
        ] {
            assert!(may_open(url), "{url}");
        }
        for url in [
            "http://linear.app/example/issue/CUE-1",
            "https://linear.app/example/issue/CUE-1/pay-the-invoice",
            "https://linear.app/example/issue/CUE-1?x=1",
            "https://linear.app/example/issue/CUE-1#comment",
            "https://linear.app/settings/account/security",
            "https://api.linear.app/graphql",
            "https://linear.app.example/issue/CUE-1",
            "https://evil.example/linear.app/issue/CUE-1",
            "https://linear.app/example/issue/CUE",
            "https://linear.app/a/b/issue/CUE-1",
        ] {
            assert!(!may_open(url), "{url}");
        }
    }

    const GOOGLE: &str = "https://accounts.google.com/o/oauth2/v2/auth?client_id=123-example.apps.googleusercontent.com&redirect_uri=http%3A%2F%2F127.0.0.1%3A51234%2F&response_type=code&scope=openid+email&state=s0me-state&code_challenge=abc_DEF-123&code_challenge_method=S256&access_type=offline&prompt=consent+select_account&login_hint=ana%40acme.example";
    const SLACK: &str = "https://slack.com/oauth/v2/authorize?client_id=1234.5678&user_scope=channels%3Ahistory%2Cchat%3Awrite&redirect_uri=http%3A%2F%2Flocalhost%3A53682%2Fslack%2Fcallback&state=s0me-state&code_challenge=abc&code_challenge_method=S256&team=T0EXAMPLE";

    /// The start of a sign-in the app runs (screens rework §9, security review M2): Google's consent page and Slack's
    /// authorize page, as each channel's `--start` writes them, with only the names each writes, each once; every other
    /// page of those hosts, a name written another way, and either page sending its code anywhere but the channel's own
    /// listener on this Mac, refused. None of them opens by `may_open`: only once a sign-in the app ran printed it.
    #[test]
    fn sign_in_links_have_only_each_channels_own_shape() {
        assert_eq!(sign_in_link(GOOGLE), Some("gmail"));
        assert_eq!(sign_in_link(SLACK), Some("slack"));
        for url in [GOOGLE, SLACK] {
            assert!(!may_open(url), "{url} opens only as a sign-in the app ran");
            assert!(!allowed_link(url), "{url} is no doctor fix's link");
        }
        let back = "redirect_uri=http%3A%2F%2F127.0.0.1%3A51234%2F";
        for url in [
            // Another page of the same hosts, or the same page somewhere else.
            "https://accounts.google.com/".to_string(),
            "https://accounts.google.com/o/oauth2/v2/auth".to_string(),
            format!("https://accounts.google.com/o/oauth2/auth?{back}"),
            format!("https://accounts.google.com/signin?{back}"),
            "https://slack.com/oauth/v2/authorize".to_string(),
            "https://example.slack.com/oauth/v2/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A53682%2Fslack%2Fcallback".to_string(),
            format!("https://accounts.google.com.evil.example/o/oauth2/v2/auth?{back}"),
            format!("http://accounts.google.com/o/oauth2/v2/auth?{back}"),
            // A code sent anywhere but this Mac's listener, or to the other channel's.
            "https://accounts.google.com/o/oauth2/v2/auth?client_id=x&redirect_uri=https%3A%2F%2Fevil.example%2F".to_string(),
            "https://accounts.google.com/o/oauth2/v2/auth?client_id=x&redirect_uri=http%3A%2F%2F127.0.0.2%3A51234%2F".to_string(),
            "https://accounts.google.com/o/oauth2/v2/auth?client_id=x&redirect_uri=http%3A%2F%2Flocalhost%3A51234%2F".to_string(),
            "https://accounts.google.com/o/oauth2/v2/auth?client_id=x&redirect_uri=http%3A%2F%2F127.0.0.1%3A51234%2Fother".to_string(),
            "https://slack.com/oauth/v2/authorize?client_id=x&redirect_uri=http%3A%2F%2F127.0.0.1%3A51234%2F".to_string(),
            "https://slack.com/oauth/v2/authorize?client_id=x&redirect_uri=http%3A%2F%2Flocalhost.evil.example%3A53682%2Fslack%2Fcallback".to_string(),
            // A port that is none, an address named twice, written another way, or none at all.
            "https://accounts.google.com/o/oauth2/v2/auth?redirect_uri=http%3A%2F%2F127.0.0.1%3A0%2F".to_string(),
            "https://accounts.google.com/o/oauth2/v2/auth?redirect_uri=http%3A%2F%2F127.0.0.1%3A65536%2F".to_string(),
            format!("https://accounts.google.com/o/oauth2/v2/auth?{back}&redirect_uri=https%3A%2F%2Fevil.example%2F"),
            "https://accounts.google.com/o/oauth2/v2/auth?redirect_uri=http%3A%2F%2F127.0.0.1%3A5123%ZZ%2F".to_string(),
            format!("https://accounts.google.com/o/oauth2/v2/auth?{back}+"),
            "https://accounts.google.com/o/oauth2/v2/auth?client_id=x".to_string(),
            format!("https://accounts.google.com/o/oauth2/v2/auth?client_id=x&{back}#x"),
            format!("https://accounts.google.com/o/oauth2/v2/auth?client_id=<x>&{back}"),
            // A second address under a name a server or a browser reads as `redirect_uri` (M2).
            format!("https://accounts.google.com/o/oauth2/v2/auth?{back}&redirect%5Furi=https%3A%2F%2Fevil.example%2F"),
            format!("https://accounts.google.com/o/oauth2/v2/auth?{back}&redirect.uri=https%3A%2F%2Fevil.example%2F"),
            format!("https://accounts.google.com/o/oauth2/v2/auth?{back}&redirect_uri[]=https%3A%2F%2Fevil.example%2F"),
            format!("https://accounts.google.com/o/oauth2/v2/auth?%72edirect_uri=https%3A%2F%2Fevil.example%2F&{back}"),
            // A name its page does not write, Slack's on Google's page, a repeat, or a pair with no value.
            format!("https://accounts.google.com/o/oauth2/v2/auth?{back}&continue=https%3A%2F%2Fevil.example%2F"),
            format!("https://accounts.google.com/o/oauth2/v2/auth?{back}&user_scope=x"),
            format!("https://accounts.google.com/o/oauth2/v2/auth?{back}&state=a&state=b"),
            format!("https://accounts.google.com/o/oauth2/v2/auth?{back}&state"),
            "https://slack.com/oauth/v2/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A53682%2Fslack%2Fcallback&login_hint=x".to_string(),
        ] {
            assert_eq!(sign_in_link(&url), None, "{url} was allowed");
            assert!(!may_open(&url), "{url} would open");
        }
        let long = format!("{GOOGLE}&x={}", "a".repeat(4096));
        assert_eq!(sign_in_link(&long), None);
    }

    /// Linear's approval page, as the event service's `linear connect` start writes it (Linear app connect design D2):
    /// a made-up client id, PKCE's challenge, the app as the actor, and this Mac's listener at `/linear/callback`.
    const LINEAR: &str = "https://linear.app/oauth/authorize?client_id=0123456789abcdef0123456789abcdef&redirect_uri=http%3A%2F%2Flocalhost%3A53794%2Flinear%2Fcallback&response_type=code&scope=read%2Cwrite&state=s0me-state&code_challenge=abc_DEF-123&code_challenge_method=S256&actor=app&prompt=consent";

    /// Linear's approval page (design D8): exactly `linear.app/oauth/authorize`, with only the names the start writes,
    /// each once, and its code sent back to this Mac's own `localhost:<1024–65535>/linear/callback`. Another host, path or
    /// return address, and a port below 1024, are refused; and it opens only as a start the app ran printed it.
    #[test]
    fn linear_approval_links_have_only_the_starts_own_shape() {
        assert_eq!(sign_in_link(LINEAR), Some("linear"));
        assert!(
            !may_open(LINEAR),
            "it opens only as a start the app ran printed it"
        );
        assert!(!allowed_link(LINEAR));
        assert!(!linear_issue_link(LINEAR));
        let back = "redirect_uri=http%3A%2F%2Flocalhost%3A53794%2Flinear%2Fcallback";
        // The lowest and highest ports it may come back to.
        for port in ["1024", "65535"] {
            let url = format!(
                "https://linear.app/oauth/authorize?client_id=x&redirect_uri=http%3A%2F%2Flocalhost%3A{port}%2Flinear%2Fcallback"
            );
            assert_eq!(sign_in_link(&url), Some("linear"), "{url}");
        }
        for url in [
            // Another host, a subdomain, plain http, or another page of Linear's.
            format!("https://linear.app.evil.example/oauth/authorize?{back}"),
            format!("https://api.linear.app/oauth/authorize?{back}"),
            format!("https://acme.linear.app/oauth/authorize?{back}"),
            format!("http://linear.app/oauth/authorize?{back}"),
            format!("https://linear.app/oauth/token?{back}"),
            format!("https://linear.app/oauth/authorize/x?{back}"),
            format!("https://linear.app/acme/oauth/authorize?{back}"),
            "https://linear.app/oauth/authorize".to_string(),
            // A code sent anywhere but this Mac's listener at /linear/callback: another host, path, scheme or port.
            "https://linear.app/oauth/authorize?redirect_uri=https%3A%2F%2Fevil.example%2Flinear%2Fcallback".to_string(),
            "https://linear.app/oauth/authorize?redirect_uri=http%3A%2F%2Fevil.example%3A53794%2Flinear%2Fcallback".to_string(),
            "https://linear.app/oauth/authorize?redirect_uri=http%3A%2F%2F127.0.0.1%3A53794%2Flinear%2Fcallback".to_string(),
            "https://linear.app/oauth/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A53794%2Fslack%2Fcallback".to_string(),
            "https://linear.app/oauth/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A53794%2Flinear%2Fcallback%2Fx".to_string(),
            "https://linear.app/oauth/authorize?redirect_uri=http%3A%2F%2Flocalhost.evil.example%3A53794%2Flinear%2Fcallback".to_string(),
            "https://linear.app/oauth/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A1023%2Flinear%2Fcallback".to_string(),
            "https://linear.app/oauth/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A80%2Flinear%2Fcallback".to_string(),
            "https://linear.app/oauth/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A65536%2Flinear%2Fcallback".to_string(),
            "https://linear.app/oauth/authorize?redirect_uri=http%3A%2F%2Flocalhost%2Flinear%2Fcallback".to_string(),
            "https://linear.app/oauth/authorize?client_id=x".to_string(),
            // Linear's page coming back to Slack's or Gmail's listener, and theirs to Linear's.
            "https://linear.app/oauth/authorize?redirect_uri=http%3A%2F%2F127.0.0.1%3A51234%2F".to_string(),
            "https://slack.com/oauth/v2/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A53794%2Flinear%2Fcallback".to_string(),
            "https://accounts.google.com/o/oauth2/v2/auth?redirect_uri=http%3A%2F%2Flocalhost%3A53794%2Flinear%2Fcallback".to_string(),
            // A second address, a name it never writes, a repeat, or a fragment.
            format!("https://linear.app/oauth/authorize?{back}&redirect_uri=https%3A%2F%2Fevil.example%2F"),
            format!("https://linear.app/oauth/authorize?{back}&redirect%5Furi=https%3A%2F%2Fevil.example%2F"),
            format!("https://linear.app/oauth/authorize?{back}&client_secret=x"),
            format!("https://linear.app/oauth/authorize?{back}&team=T0EXAMPLE"),
            format!("https://linear.app/oauth/authorize?{back}&actor=app&actor=user"),
            format!("https://linear.app/oauth/authorize?{back}#x"),
        ] {
            assert_eq!(sign_in_link(&url), None, "{url} was allowed");
            assert!(!may_open(&url), "{url} would open");
        }
    }

    /// Linear's approval page opens once, and only as a `linear connect` start the app ran printed it (design D8): a
    /// `url` beside its `flowId`, as the shared interface prints it. Approving again starts the same way.
    #[test]
    fn a_linear_approval_page_opens_once_and_only_as_the_start_the_app_ran_printed_it() {
        let links = SignInLinks::default();
        let now = Instant::now();
        let start =
            call(serde_json::json!({ "kind": "eventsLinearConnectStart", "tenant": "acme" }));
        let again = call(serde_json::json!({
            "kind": "eventsLinearConnectStart",
            "tenant": "acme",
            "again": "lnc_AAAAAAAAAAAAAAAA"
        }));
        let printed = |url: &str| CliResult::Ok {
            exit: 0,
            data: serde_json::json!({ "flowId": "lfl_ABCDEFGHIJKLMNOP", "url": url, "expiresAt": 1_795_000_000_000_u64 }),
        };
        assert!(!links.take(LINEAR, Platform::MacOs, now));
        links.record(&start, &printed(LINEAR), Platform::MacOs, now);
        assert!(links.take(LINEAR, Platform::MacOs, now));
        assert!(!links.take(LINEAR, Platform::MacOs, now), "taken once");
        links.record(&again, &printed(LINEAR), Platform::MacOs, now);
        assert!(links.take(LINEAR, Platform::MacOs, now));
        // Gone with the flow's ten minutes.
        links.record(&start, &printed(LINEAR), Platform::MacOs, now);
        assert!(!links.take(LINEAR, Platform::MacOs, now + SIGN_IN_LINK_LIFE));
        // Another call's result, a link under Gmail's and Slack's name, another channel's page, a wait's answer, or a
        // link of the wrong shape: none recorded.
        links.record(&start, &started(LINEAR), Platform::MacOs, now);
        links.record(&start, &printed(SLACK), Platform::MacOs, now);
        links.record(
            &call(serde_json::json!({ "kind": "signInStart", "channel": "slack", "account": "acme/slack", "again": false })),
            &printed(LINEAR),
            Platform::MacOs,
            now,
        );
        links.record(
            &call(serde_json::json!({ "kind": "eventsLinearConnectWait", "flowId": "lfl_ABCDEFGHIJKLMNOP" })),
            &printed(LINEAR),
            Platform::MacOs,
            now,
        );
        let changed = format!("{LINEAR}&redirect%5Furi=https%3A%2F%2Fevil.example%2F");
        links.record(&start, &printed(&changed), Platform::MacOs, now);
        for url in [LINEAR, SLACK, changed.as_str()] {
            assert!(!links.take(url, Platform::MacOs, now), "{url}");
        }
        // Off macOS nothing is recorded, and nothing opens.
        for platform in [Platform::Windows, Platform::Linux] {
            links.record(&start, &printed(LINEAR), platform, now);
            assert!(!links.take(LINEAR, platform, now));
        }
        assert!(!links.take(LINEAR, Platform::MacOs, now));
    }

    fn started(url: &str) -> CliResult {
        CliResult::Ok {
            exit: 0,
            data: serde_json::json!({ "flowId": "fl_AAAAAAAAAAAAAAAAAAAAAA", "authUrl": url, "expiresAt": "2026-11-16T10:10:00.000Z" }),
        }
    }

    fn call(value: serde_json::Value) -> Call {
        serde_json::from_value(value).expect("a call")
    }

    /// A sign-in's page opens only once a sign-in the app ran printed it, once, within the flow's life, and on a Mac
    /// only (security review M2, L2): never a page the window names on its own, nor one opened already.
    /// A Claude Code session's link (screens rework §10), as core writes it for a made-up folder and session.
    const SESSION_URL: &str = "claude-cli://open?cwd=%2Fexample%2Fhome%2Fwork%2Facme%20site%202&q=%2Fresume%200f8b6c2e-4d1a-4b7e-9c3f-2a5d8e1f6b70";

    #[test]
    fn a_session_link_is_claude_codes_resume_in_the_sessions_folder_and_nothing_else() {
        assert!(session_link(SESSION_URL));
        assert!(!may_open(SESSION_URL), "it opens only as a read gave it");
        let resume = "q=%2Fresume%200f8b6c2e-4d1a-4b7e-9c3f-2a5d8e1f6b70";
        // Letters and digits of any script, the space and `- _ . + @ , ~ /` (security review of phase 8, MED-1).
        for cwd in [
            "%2FUsers%2Fjo%2Fwork%2Fcue%2B%2B%2Fagent-communications",
            "%2FUsers%2Fjo%2Fwork%2Fcaf%C3%A9_2026.v1~x%40home%2Cold",
        ] {
            assert!(
                session_link(&format!("claude-cli://open?cwd={cwd}&{resume}")),
                "{cwd}"
            );
        }
        for url in [
            // Another scheme, path or host of it, or a parameter Claude Code reads that this never writes.
            format!("claude-cli://open/?cwd=%2Fexample&{resume}"),
            format!("claude-cli://other?cwd=%2Fexample&{resume}"),
            format!("claude://resume?cwd=%2Fexample&{resume}"),
            format!("vscode://anthropic.claude-code/open?cwd=%2Fexample&{resume}"),
            format!("claude-cli://open?repo=example%2Fx&{resume}"),
            format!("claude-cli://open?cwd=%2Fexample&{resume}&repo=example%2Fx"),
            format!("claude-cli://open?{resume}&cwd=%2Fexample"),
            format!("claude-cli://open?cwd=%2Fexample&{resume}#x"),
            // A prompt other than /resume and the session's id, sent or not.
            "claude-cli://open?cwd=%2Fexample&q=%2Fresume".to_string(),
            "claude-cli://open?cwd=%2Fexample&q=rm%20-rf%20~".to_string(),
            "claude-cli://open?cwd=%2Fexample&q=%2Fresume%200F8B6C2E-4D1A-4B7E-9C3F-2A5D8E1F6B70"
                .to_string(),
            format!("claude-cli://open?cwd=%2Fexample&{resume}%0Ayes"),
            format!("claude-cli://open?cwd=%2Fexample&{resume}x"),
            // A folder that is not absolute and plain: relative, a step back, a control character, a `+`, or written
            // otherwise than encodeURIComponent writes it.
            format!("claude-cli://open?cwd=example&{resume}"),
            format!("claude-cli://open?cwd=&{resume}"),
            format!("claude-cli://open?cwd=%2Fexample%2F..%2Fetc&{resume}"),
            format!("claude-cli://open?cwd=%2Fexample%2F.%2Fx&{resume}"),
            format!("claude-cli://open?cwd=%2Fexample%2F%2Fx&{resume}"),
            format!("claude-cli://open?cwd=%2Fexample%1B%5D8&{resume}"),
            format!("claude-cli://open?cwd=%2Fexample%0A&{resume}"),
            format!("claude-cli://open?cwd=%2Fexample+x&{resume}"),
            format!("claude-cli://open?cwd=/example&{resume}"),
            format!("claude-cli://open?cwd=%2fexample&{resume}"),
            format!("claude-cli://open?cwd=%2Fexample%ZZ&{resume}"),
            format!("claude-cli://open?cwd=%2F{}&{resume}", "a".repeat(1100)),
            // A folder with a shell's or a URL's own characters in it, written as they are or encoded: none is a folder
            // the app opens Claude Code in.
            format!("claude-cli://open?cwd=%2Fexample%2F'%24(id)'%3B&{resume}"),
            format!("claude-cli://open?cwd=%2Fexample%2F%27%24%28id%29%27%3B&{resume}"),
            format!("claude-cli://open?cwd=%2Fexample%2Facme%20(2)&{resume}"),
            format!("claude-cli://open?cwd=%2Fexample%2Facme%20%282%29&{resume}"),
            format!("claude-cli://open?cwd=%2Fexample!x&{resume}"),
            format!("claude-cli://open?cwd=%2Fexample*&{resume}"),
            format!("claude-cli://open?cwd=%2Fexample%60id%60&{resume}"),
            format!("claude-cli://open?cwd=%2Fexample%7Cx&{resume}"),
            format!("claude-cli://open?cwd=%2Fexample%26x&{resume}"),
            format!("claude-cli://open?cwd=%2Fexample%23x&{resume}"),
            format!("claude-cli://open?cwd=%2Fexample%25x&{resume}"),
            format!("claude-cli://open?cwd=%2Fexample%22x&{resume}"),
            format!("claude-cli://open?cwd=%2Fexample%5Bx%5D&{resume}"),
            format!("claude-cli://open?cwd=%2Fexample%7Bx%7D&{resume}"),
            format!("claude-cli://open?cwd=%2Fexample%3Cx%3E&{resume}"),
            format!("claude-cli://open?cwd=%2Fexample%3Fx&{resume}"),
            format!("claude-cli://open?cwd=%2Fexample%5Cx&{resume}"),
        ] {
            assert!(!session_link(&url), "{url}");
        }
    }

    #[test]
    fn a_session_link_opens_only_as_a_transcripts_read_gave_it_while_it_is_fresh() {
        let links = SessionLinks::default();
        let now = Instant::now();
        let transcript = call(
            serde_json::json!({ "kind": "activityTranscript", "session": "3f9a1c2e7b4d5a60" }),
        );
        let read = |open: serde_json::Value| CliResult::Ok {
            exit: 0,
            data: serde_json::json!({ "session": "3f9a1c2e7b4d5a60", "found": true, "open": open }),
        };
        // Nothing recorded: nothing opens.
        assert!(!links.holds(SESSION_URL, now));
        links.record(&transcript, &read(serde_json::json!(SESSION_URL)), now);
        assert!(links.holds(SESSION_URL, now));
        assert!(
            links.holds(SESSION_URL, now),
            "pressed again, it still opens"
        );
        assert!(
            !links.holds(SESSION_URL, now + SESSION_LINK_LIFE),
            "gone after its life"
        );
        // Another call's result, a failure, no link, or a link of another shape: none recorded.
        let fresh = SessionLinks::default();
        fresh.record(
            &call(serde_json::json!({ "kind": "activityShow", "session": "3f9a1c2e7b4d5a60", "since": "7d" })),
            &read(serde_json::json!(SESSION_URL)),
            now,
        );
        fresh.record(
            &transcript,
            &CliResult::Failed {
                exit: 1,
                code: "X".into(),
                message: "x".into(),
                hint: None,
            },
            now,
        );
        fresh.record(&transcript, &read(serde_json::Value::Null), now);
        // A read that found no transcript gives no link, whatever it says (security review of phase 8, MED-1).
        fresh.record(
            &transcript,
            &CliResult::Ok {
                exit: 0,
                data: serde_json::json!({ "found": false, "reason": "NO_TRANSCRIPT", "open": SESSION_URL }),
            },
            now,
        );
        let changed = format!("{SESSION_URL}&repo=example%2Fx");
        fresh.record(&transcript, &read(serde_json::json!(changed)), now);
        for url in [SESSION_URL, changed.as_str(), "https://example.com/"] {
            assert!(!fresh.holds(url, now), "{url}");
        }
        // At most sixteen are kept: the oldest goes first.
        let many = SessionLinks::default();
        let urls: Vec<String> = (0..17)
            .map(|index| SESSION_URL.replace("acme%20site", &format!("acme{index}")))
            .collect();
        for url in &urls {
            many.record(&transcript, &read(serde_json::json!(url)), now);
        }
        assert!(!many.holds(&urls[0], now));
        assert!(many.holds(&urls[16], now));
    }

    #[test]
    fn a_sign_in_page_opens_once_and_only_as_the_start_the_app_ran_printed_it() {
        let links = SignInLinks::default();
        let now = Instant::now();
        let gmail = call(
            serde_json::json!({ "kind": "signInStart", "channel": "gmail", "account": "acme/gmail", "again": false }),
        );
        let slack = call(
            serde_json::json!({ "kind": "signInStart", "channel": "slack", "account": "acme/slack", "again": true }),
        );
        let mode = call(
            serde_json::json!({ "kind": "slackModeSet", "account": "acme/slack", "mode": "send" }),
        );
        // Nothing recorded: nothing opens.
        assert!(!links.take(GOOGLE, Platform::MacOs, now));
        links.record(&gmail, &started(GOOGLE), Platform::MacOs, now);
        assert!(links.take(GOOGLE, Platform::MacOs, now));
        assert!(!links.take(GOOGLE, Platform::MacOs, now), "taken once");
        // Slack's, from its start and from moving a workspace to send.
        links.record(&slack, &started(SLACK), Platform::MacOs, now);
        assert!(links.take(SLACK, Platform::MacOs, now));
        links.record(&mode, &started(SLACK), Platform::MacOs, now);
        assert!(links.take(SLACK, Platform::MacOs, now));
        // Gone with the flow.
        links.record(&gmail, &started(GOOGLE), Platform::MacOs, now);
        assert!(!links.take(GOOGLE, Platform::MacOs, now + SIGN_IN_LINK_LIFE));
        // Another channel's page, another call's result, a failure, a link of the wrong shape: none recorded.
        links.record(&gmail, &started(SLACK), Platform::MacOs, now);
        links.record(
            &call(serde_json::json!({ "kind": "slackChannels", "workspace": "acme/slack", "ids": ["C0EXAMPLE1"] })),
            &started(SLACK),
            Platform::MacOs,
            now,
        );
        links.record(
            &slack,
            &CliResult::Failed {
                exit: 1,
                code: "X".into(),
                message: "x".into(),
                hint: None,
            },
            Platform::MacOs,
            now,
        );
        let changed = format!("{SLACK}&redirect%5Furi=https%3A%2F%2Fevil.example%2F");
        links.record(&slack, &started(&changed), Platform::MacOs, now);
        for url in [SLACK, changed.as_str()] {
            assert!(!links.take(url, Platform::MacOs, now), "{url}");
        }
        // Off macOS a sign-in runs at a terminal: nothing is recorded, and nothing opens.
        for platform in [Platform::Windows, Platform::Linux] {
            links.record(&gmail, &started(GOOGLE), platform, now);
            assert!(!links.take(GOOGLE, platform, now));
        }
        assert!(!links.take(GOOGLE, Platform::MacOs, now));
        // At most eight wait: the oldest goes first.
        for _ in 0..9 {
            links.record(&gmail, &started(GOOGLE), Platform::MacOs, now);
        }
        let mut opened = 0;
        while links.take(GOOGLE, Platform::MacOs, now) {
            opened += 1;
        }
        assert_eq!(opened, 8);
    }

    #[test]
    fn queue_links_refuse_everything_else_on_gmail_and_slack() {
        let (_, refused) = queue_links();
        assert!(refused.len() >= 40);
        for url in &refused {
            assert!(!queue_link(url), "{url:?} was allowed");
            // Opening takes it only when it is a doctor fix's own link.
            assert_eq!(may_open(url), allowed_link(url), "{url:?}");
        }
        for url in [
            "https://mail.google.com/mail/?view=cm&body=hello%20there&to=someone%40example.com",
            "https://example.slack.com/signout",
            "https://app.slack.com/admin",
        ] {
            assert!(
                refused.iter().any(|each| each == url),
                "{url} is in the fixture"
            );
            assert!(!may_open(url), "{url} would open");
        }
        let long = format!(
            "https://app.slack.com/client/T0123ABCD/C0123ABCD/thread/C0123ABCD-{}.000100",
            "1".repeat(4096)
        );
        assert!(!queue_link(&long));
        // Opening still takes what it took before: the doctor fixes' hosts and the Judges README.
        for url in [
            "https://api.slack.com/apps",
            "https://myaccount.google.com/permissions",
            "https://console.cloud.google.com/apis/credentials",
            JUDGES_HELP,
        ] {
            assert!(may_open(url), "{url}");
            assert!(!queue_link(url), "{url}");
        }
    }

    #[test]
    fn profile_init_is_read_for_its_path() {
        use serde_json::json;
        assert_eq!(
            read_profile_init(CliResult::Ok {
                exit: 0,
                data: json!({ "path": "/example/config/compose/user.md", "created": true })
            }),
            Ok(ProfileOpened {
                path: "/example/config/compose/user.md".into(),
                created: true
            })
        );
        for data in [
            json!({}),
            json!({ "path": 1, "created": true }),
            json!({ "path": "/x.md" }),
        ] {
            let error = read_profile_init(CliResult::Ok {
                exit: 0,
                data: data.clone(),
            })
            .expect_err("no file");
            assert_eq!(error.code, "APP_IO", "{data}");
        }
        // The CLI's own refusal comes back with its code, and its hint after its message.
        assert_eq!(
            read_profile_init(CliResult::Failed {
                exit: 66,
                code: "NOT_FOUND".into(),
                message: "no account called \"example/x\"".into(),
                hint: Some("Known accounts: example/gmail.".into()),
            }),
            Err(AppError {
                code: "NOT_FOUND".into(),
                message: "no account called \"example/x\" Known accounts: example/gmail.".into()
            })
        );
        assert_eq!(
            read_profile_init(CliResult::Version {
                version: "0.22.0".into()
            })
            .expect_err("not an answer")
            .code,
            "APP_IO"
        );
    }

    /// A config folder with a compose folder holding `user.md`, and the files around it a profile path must not reach.
    fn config() -> (tempfile::TempDir, String) {
        let dir = tempfile::tempdir().expect("a folder");
        let compose = dir.path().join("compose");
        fs::create_dir_all(compose.join("sub")).expect("compose");
        fs::write(compose.join("user.md"), "# Me\n").expect("user.md");
        fs::write(compose.join("inbox-example__gmail.md"), "").expect("an inbox's");
        fs::write(compose.join("notes.txt"), "").expect("not markdown");
        fs::write(compose.join("sub").join("deep.md"), "").expect("deeper");
        fs::create_dir_all(compose.join("folder.md")).expect("a folder named .md");
        fs::create_dir_all(dir.path().join("composer")).expect("a neighbour");
        fs::write(dir.path().join("composer").join("user.md"), "").expect("neighbour's");
        fs::write(dir.path().join("secret.md"), "").expect("outside");
        let config = dir.path().to_string_lossy().into_owned();
        (dir, config)
    }

    #[test]
    fn profile_paths_outside_compose_are_refused() {
        let (dir, config) = config();
        let compose = dir.path().join("compose");
        let at = |path: &Path| path.to_string_lossy().into_owned();
        for inside in ["user.md", "inbox-example__gmail.md"] {
            let path = compose.join(inside);
            let opened = profile_file(&config, &at(&path)).expect("inside compose");
            assert_eq!(opened, path, "{inside}");
        }
        let refused = [
            at(&compose.join("..").join("secret.md")),
            at(&dir.path().join("secret.md")),
            at(&dir.path().join("composer").join("user.md")),
            at(&compose.join("notes.txt")),
            at(&compose.join("sub").join("deep.md")),
            at(&compose.join("folder.md")),
            at(&compose.join("missing.md")),
            at(&compose.join(".md")),
            at(&compose),
            "compose/user.md".to_string(),
            "user.md".to_string(),
            String::new(),
        ];
        for path in refused {
            let error = profile_file(&config, &path).expect_err(&path);
            assert_eq!(error.code, "APP_REFUSED", "{path}");
        }
        // A link inside compose that leads out of it is not opened.
        #[cfg(unix)]
        {
            let link = compose.join("link.md");
            std::os::unix::fs::symlink(dir.path().join("secret.md"), &link).expect("a link");
            assert_eq!(
                profile_file(&config, &at(&link)).expect_err("a link").code,
                "APP_REFUSED"
            );
        }
    }

    /// A `project folder` read's answer, as `cli` returns it, for `path`.
    fn folder_read(path: &str, state: serde_json::Value) -> (Call, CliResult) {
        (
            call_of(
                serde_json::json!({ "kind": "eventsProjectFolder", "path": path, "tenant": "acme" }),
            ),
            answered(state),
        )
    }

    /// The folders the latest read of each found outside the allowed folders.
    fn outside_of(folders: &[&str], now: Instant) -> OutsideFolders {
        let outside = OutsideFolders::default();
        for folder in folders {
            let (call, result) = folder_read(
                folder,
                serde_json::json!({ "state": "outside-roots", "relayRoots": true }),
            );
            outside.record(&call, &result, now);
        }
        outside
    }

    const TICKET: &str = "Tk_example-0123456789abcdef";
    const HOME: &str = "/example/home";

    /// Every path its own real path: the made-up folders of these tests are on no disk.
    fn same(path: &str) -> Option<PathBuf> {
        Some(PathBuf::from(path))
    }

    fn strings(each: &[&str]) -> Vec<String> {
        each.iter().map(|folder| folder.to_string()).collect()
    }

    /// Claude Stream's working-folders link (discover-projects §7.3, security review of §7): only Pilot's or Dev's own
    /// link, exactly, opened in that Claude Stream by its bundle id; a ticket of its shape; one to twenty whole absolute
    /// folders, each one a read found outside; every value percent-encoded, so nothing in a folder's name adds another.
    #[test]
    fn a_working_folders_link_is_claude_streams_own_with_a_ticket_and_folders_a_read_found_outside()
    {
        let now = Instant::now();
        let launch = "/example/home/work/launch";
        let odd = "/example/home/Acme & Co/x&folder=/example/home/y#c+d?e%f 'g'/Café";
        let outside = outside_of(&[launch, "/example/home/notes", odd], now);
        assert_eq!(
            working_folders_link(
                &outside,
                "claude-stream-pilot://working-folders/add",
                TICKET,
                &strings(&[launch, "/example/home/notes"]),
                HOME,
                same, now
            )
            .expect("a link"),
            (
                "com.cueplusplus.claude-stream.pilot",
                format!("claude-stream-pilot://working-folders/add?ticket={TICKET}&folder=%2Fexample%2Fhome%2Fwork%2Flaunch&folder=%2Fexample%2Fhome%2Fnotes")
            )
        );
        // Every byte a query could read as its own — a space, & = # + ? %, a quote — and anything past ASCII, as %XX: the
        // folder named `x&folder=/…` is one folder still.
        let (bundle, url) = working_folders_link(
            &outside,
            "claude-stream-dev://working-folders/add",
            TICKET,
            &strings(&[odd]),
            HOME,
            same,
            now,
        )
        .expect("a link");
        assert_eq!(bundle, "com.cueplusplus.claude-stream.dev");
        assert_eq!(
            url,
            format!("claude-stream-dev://working-folders/add?ticket={TICKET}&folder=%2Fexample%2Fhome%2FAcme%20%26%20Co%2Fx%26folder%3D%2Fexample%2Fhome%2Fy%23c%2Bd%3Fe%25f%20%27g%27%2FCaf%C3%A9")
        );
        assert_eq!(url.matches("&folder=").count(), 1);
        assert_eq!(url.matches('?').count(), 1);
        let twenty: Vec<String> = (0..WORKING_FOLDERS_MOST)
            .map(|at| format!("/example/home/work/p{at}"))
            .collect();
        let many = outside_of(&twenty.iter().map(String::as_str).collect::<Vec<_>>(), now);
        assert!(working_folders_link(
            &many,
            WORKING_FOLDERS_LINKS[0].0,
            TICKET,
            &twenty,
            HOME,
            same,
            now
        )
        .is_ok());

        let refused = |outside: &OutsideFolders, link: &str, ticket: &str, folders: &[String]| {
            let error = working_folders_link(outside, link, ticket, folders, HOME, same, now)
                .expect_err(link);
            assert_eq!(error.code, "APP_REFUSED", "{link} {folders:?}");
            // A refusal never says the ticket back.
            assert!(
                !error.message.contains(ticket) || ticket.is_empty(),
                "{}",
                error.message
            );
        };
        // Any other link: another scheme, another path, a query or a fragment of its own, a case changed, an https page.
        for link in [
            "claude-stream://working-folders/add",
            "claude-stream-pilot://working-folders/remove",
            "claude-stream-pilot://working-folders/add/",
            "claude-stream-pilot://working-folders/add?folder=%2Fetc",
            "claude-stream-pilot://working-folders/add#x",
            "Claude-Stream-Pilot://working-folders/add",
            "claude-stream-pilot:working-folders/add",
            "https://working-folders/add",
            "claude-cli://open?cwd=%2Fexample",
            "",
        ] {
            refused(&outside, link, TICKET, &strings(&[launch]));
        }
        // A ticket of another shape: too short, too long, or with a character outside A-Z a-z 0-9 _ -.
        let long_ticket = "a".repeat(65);
        for ticket in [
            "",
            "short-ticket",
            "a".repeat(21).as_str(),
            long_ticket.as_str(),
            "Tk_example-0123456789abc&folder=/x",
            "Tk_example-0123456789abc def",
            "Tk_example-0123456789abc\n",
            "Tk_example-0123456789abcdéf",
        ] {
            refused(
                &outside,
                WORKING_FOLDERS_LINKS[0].0,
                ticket,
                &strings(&[launch]),
            );
        }
        assert!(working_folders_link(
            &outside,
            WORKING_FOLDERS_LINKS[0].0,
            &"a".repeat(64),
            &strings(&[launch]),
            HOME,
            same,
            now
        )
        .is_ok());
        assert!(working_folders_link(
            &outside,
            WORKING_FOLDERS_LINKS[0].0,
            &"a".repeat(22),
            &strings(&[launch]),
            HOME,
            same,
            now
        )
        .is_ok());
        // None, or more than twenty.
        let mut twenty_one = twenty.clone();
        twenty_one.push("/example/home/work/p20".into());
        let all = outside_of(
            &twenty_one.iter().map(String::as_str).collect::<Vec<_>>(),
            now,
        );
        for folders in [Vec::new(), twenty_one] {
            refused(&all, WORKING_FOLDERS_LINKS[0].0, TICKET, &folders);
        }
        // A folder that is not whole: relative, the disk's top, a .. or . step, an empty step, a trailing slash, a NUL, a
        // line break, a bidi control, or longer than 1,024 bytes. One such folder refuses the whole link.
        let long = format!("/{}", "a".repeat(1100));
        for wrong in [
            "example/home",
            "~/work",
            "/",
            "/example/home/../etc",
            "/example/home/./work",
            "/example//home",
            "/example/home/",
            "/example/home\u{0}x",
            "/example/home\nx",
            "/example/home\r",
            "/example/home\u{202E}x",
            long.as_str(),
            "",
        ] {
            // No read could have named it: `project folder` takes a whole folder only. The shape refuses it first.
            refused(
                &outside,
                WORKING_FOLDERS_LINKS[1].0,
                TICKET,
                &strings(&[launch, wrong]),
            );
        }
    }

    /// Never the home folder, nor a folder holding it, by their real paths (the owner, 2026-11-19: a home project is for
    /// grouping only; security review of c35075b8e): a link to the home, a case variant of it, or a folder that can't be
    /// resolved is refused too; a folder beside the home whose name only starts the same is not the home.
    #[test]
    #[cfg_attr(
        windows,
        ignore = "a folder's path is a Unix one: projects, and the event service that runs them, are not on Windows in this release"
    )]
    fn a_working_folders_link_never_names_the_home_folder_or_a_folder_holding_it_by_real_path() {
        let dir = tempfile::tempdir().expect("a folder");
        let root = dir.path().canonicalize().expect("its real path");
        let at = |name: &str| root.join(name).to_string_lossy().into_owned();
        let home = at("home");
        for each in ["home/work", "home-other/work"] {
            std::fs::create_dir_all(root.join(each)).expect("made");
        }
        let real = |path: &str| std::fs::canonicalize(path).ok();
        let (work, near, above, link, cased, gone) = (
            at("home/work"),
            at("home-other/work"),
            root.to_string_lossy().into_owned(),
            at("to-home"),
            at("HOME"),
            at("gone"),
        );
        #[cfg(unix)]
        std::os::unix::fs::symlink(&home, &link).expect("a link");
        let now = Instant::now();
        let all = [&home, &work, &near, &above, &link, &cased, &gone];
        let outside = outside_of(&all.map(String::as_str), now);
        let send = |folders: &[&str]| {
            working_folders_link(
                &outside,
                WORKING_FOLDERS_LINKS[0].0,
                TICKET,
                &strings(folders),
                &home,
                real,
                now,
            )
        };
        for folders in [
            vec![home.as_str()],
            vec![above.as_str()],
            vec![work.as_str(), home.as_str()],
            vec![link.as_str()],
            vec![cased.as_str()],
            vec![gone.as_str()],
        ] {
            assert_eq!(
                send(&folders).expect_err("the home").code,
                "APP_REFUSED",
                "{folders:?}"
            );
        }
        assert!(send(&[near.as_str()]).is_ok());
        assert!(send(&[work.as_str()]).is_ok());
        // A home that can't be resolved refuses every folder.
        assert!(working_folders_link(
            &outside,
            WORKING_FOLDERS_LINKS[0].0,
            TICKET,
            &strings(&[work.as_str()]),
            &gone,
            real,
            now
        )
        .is_err());
        // The trailing slash of a home is no part of it.
        assert!(is_or_holds_home(&home, &format!("{home}/"), &real));
    }

    /// Only a folder the app's latest `project folder` read found outside may be sent: never one no read gave, one a
    /// later read found inside, one only a failed read named, or one read too long ago.
    #[test]
    fn only_a_folder_the_latest_read_found_outside_may_be_sent() {
        let now = Instant::now();
        let launch = "/example/home/work/launch";
        let outside = outside_of(&[launch], now);
        let send = |outside: &OutsideFolders, folders: &[&str], at: Instant| {
            working_folders_link(
                outside,
                WORKING_FOLDERS_LINKS[0].0,
                TICKET,
                &strings(folders),
                HOME,
                same,
                at,
            )
        };
        assert!(send(&outside, &[launch], now).is_ok());
        // Never read, beside one that was: the whole link is refused.
        assert_eq!(
            send(&outside, &[launch, "/example/home/secret"], now)
                .expect_err("never read")
                .code,
            "APP_REFUSED"
        );
        // A failed read, and a read of another call, change nothing.
        let (call, _) = folder_read(launch, serde_json::json!({}));
        outside.record(
            &call,
            &CliResult::Failed {
                exit: 1,
                code: "X".into(),
                message: "no".into(),
                hint: None,
            },
            now,
        );
        assert!(send(&outside, &[launch], now).is_ok());
        // A later read that finds it inside forgets it.
        let (call, result) = folder_read(launch, serde_json::json!({ "state": "plain" }));
        outside.record(&call, &result, now);
        assert!(send(&outside, &[launch], now).is_err());
        // Found outside again, then too long ago.
        let (call, result) = folder_read(
            launch,
            serde_json::json!({ "state": "outside-roots", "relayRoots": true }),
        );
        outside.record(&call, &result, now);
        assert!(send(
            &outside,
            &[launch],
            now + OUTSIDE_FOLDER_LIFE - Duration::from_secs(1)
        )
        .is_ok());
        assert!(send(&outside, &[launch], now + OUTSIDE_FOLDER_LIFE).is_err());
    }

    /// The ticket's answer, as `cli` returns it.
    fn ticket_answer(link: &str, ticket: &str, expires_at: &str) -> (Call, CliResult) {
        (
            call_of(serde_json::json!({ "kind": "integrationFoldersTicket" })),
            answered(
                serde_json::json!({ "link": link, "ticket": ticket, "expiresAt": expires_at }),
            ),
        )
    }

    /// The ticket stays in Rust (security review of c35075b8e): kept from the event service's answer, which reaches the
    /// window without it; taken once, while fresh by its `expiresAt` (at most ten minutes); never one of another shape or
    /// with another link, and never from a failed answer or another call.
    #[test]
    fn the_folders_ticket_is_kept_in_rust_taken_once_and_never_given_to_the_window() {
        let wall = UNIX_EPOCH + Duration::from_secs(1_795_000_000);
        let in_five = crate::event_service::iso(wall + Duration::from_secs(300));
        let now = Instant::now();
        let tickets = FoldersTickets::default();
        let (call, result) = ticket_answer(WORKING_FOLDERS_LINKS[0].0, TICKET, &in_five);
        tickets.record(&call, &result, now, wall);
        // The window's copy has the link and when it ends, and no ticket.
        let CliResult::Ok { data, .. } = without_ticket(&call, result.clone()) else {
            panic!("an answer")
        };
        assert_eq!(
            data,
            serde_json::json!({ "link": WORKING_FOLDERS_LINKS[0].0, "expiresAt": in_five })
        );
        assert!(!data.to_string().contains(TICKET));
        // Another call's answer is left as it is.
        let other = call_of(
            serde_json::json!({ "kind": "integrationShow", "integration": "agent-sessions" }),
        );
        assert_eq!(without_ticket(&other, result.clone()), result);
        // Taken once; a second take has none.
        assert_eq!(
            tickets.take(now + Duration::from_secs(299)),
            Some((WORKING_FOLDERS_LINKS[0].0, TICKET.to_string()))
        );
        assert_eq!(tickets.take(now), None);
        // Past its `expiresAt`, or ten minutes at most, it is gone, and taking it uses it up.
        tickets.record(&call, &result, now, wall);
        assert_eq!(tickets.take(now + Duration::from_secs(300)), None);
        assert_eq!(tickets.take(now), None);
        let (call, far) = ticket_answer(
            WORKING_FOLDERS_LINKS[1].0,
            TICKET,
            &crate::event_service::iso(wall + Duration::from_secs(3600)),
        );
        tickets.record(&call, &far, now, wall);
        assert_eq!(tickets.take(now + FOLDERS_TICKET_LIFE_MOST), None);
        // Nothing kept from an answer of another shape, a failed one, or another call.
        for (link, ticket, expires) in [
            (
                "claude-stream-pilot://working-folders/remove",
                TICKET,
                in_five.as_str(),
            ),
            (WORKING_FOLDERS_LINKS[0].0, "short", in_five.as_str()),
            (WORKING_FOLDERS_LINKS[0].0, TICKET, "tomorrow"),
            (
                WORKING_FOLDERS_LINKS[0].0,
                TICKET,
                &crate::event_service::iso(wall - Duration::from_secs(1)),
            ),
        ] {
            let (call, result) = ticket_answer(link, ticket, expires);
            tickets.record(&call, &result, now, wall);
            assert_eq!(tickets.take(now), None, "{link} {expires}");
        }
        let (call, _) = ticket_answer(WORKING_FOLDERS_LINKS[0].0, TICKET, &in_five);
        tickets.record(
            &call,
            &CliResult::Failed {
                exit: 1,
                code: "X".into(),
                message: "no".into(),
                hint: None,
            },
            now,
            wall,
        );
        assert_eq!(tickets.take(now), None);
        let (_, result) = ticket_answer(WORKING_FOLDERS_LINKS[0].0, TICKET, &in_five);
        tickets.record(&other, &result, now, wall);
        assert_eq!(tickets.take(now), None);
    }

    /// It opens in the Claude Stream whose link the ticket came with, by its bundle id, with that ticket, once; with no
    /// fresh ticket nothing opens, and a refused link uses the ticket up. On a Mac only.
    #[test]
    fn a_working_folders_link_opens_in_its_own_claude_stream_with_the_kept_ticket_once() {
        let wall = UNIX_EPOCH + Duration::from_secs(1_795_000_000);
        let in_five = crate::event_service::iso(wall + Duration::from_secs(300));
        let now = Instant::now();
        let launch = "/example/home/work/launch";
        let outside = outside_of(&[launch], now);
        let tickets = FoldersTickets::default();
        let (call, result) = ticket_answer(WORKING_FOLDERS_LINKS[1].0, TICKET, &in_five);
        tickets.record(&call, &result, now, wall);
        let mut opened = Vec::new();
        open_working_folders_link_with(
            &outside,
            &tickets,
            &strings(&[launch]),
            HOME,
            same,
            now,
            |bundle, url| {
                opened.push((bundle.to_string(), url.to_string()));
                Ok(())
            },
        )
        .expect("opened");
        assert_eq!(
            opened,
            [(
                "com.cueplusplus.claude-stream.dev".to_string(),
                format!("claude-stream-dev://working-folders/add?ticket={TICKET}&folder=%2Fexample%2Fhome%2Fwork%2Flaunch")
            )]
        );
        let never = |_: &str, _: &str| -> Result<(), AppError> { panic!("opened") };
        // Used once: a second open has no ticket.
        assert_eq!(
            open_working_folders_link_with(
                &outside,
                &tickets,
                &strings(&[launch]),
                HOME,
                same,
                now,
                never
            )
            .expect_err("no ticket")
            .code,
            "APP_REFUSED"
        );
        // A refused link (a folder no read found outside) uses the ticket up too.
        tickets.record(&call, &result, now, wall);
        assert!(open_working_folders_link_with(
            &outside,
            &tickets,
            &strings(&["/example/home/never-read"]),
            HOME,
            same,
            now,
            never
        )
        .is_err());
        assert_eq!(tickets.take(now), None);
        assert!(working_folders_on(Platform::MacOs).is_ok());
        for platform in [Platform::Windows, Platform::Linux] {
            assert_eq!(
                working_folders_on(platform).expect_err("a Mac's").code,
                "APP_REFUSED"
            );
        }
    }
}
