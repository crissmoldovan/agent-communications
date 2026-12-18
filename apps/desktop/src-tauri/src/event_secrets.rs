//! A subscriber's or a webhook target's secret, in the app (0.37.0, screens rework §8; events design D2's note of
//! 2026-11-16): a live subscriber's token, a webhook subscriber's or target's signing secret — made, or made again — and
//! a webhook subscriber's or target's secret address. Each is the events CLI's own secret operation (`subscriber token
//! create|rotate`, `subscriber secret create|rotate`, `subscriber url set`, `target secret create|rotate`, `target url
//! set`), which the events CLI takes only from the person: at an interactive terminal, or on a Mac from the app core's
//! `desktopAppOrigin` finds started it; the event service trusts the CLI's check (DA18 part 2, M3). `event_secret`, the app's thirty-fourth command, is their one way in:
//!
//! - **A generated value** (a token, a signing secret) never reaches the window (the security review of phase 7b, H1):
//!   Rust takes it out of the CLI's answer, copies it once to the Mac's pasteboard, marked concealed, clears it a minute
//!   later if it is still there, and overwrites its own copy (`pasteboard`). The window gets the receipt — what was made,
//!   for which subscriber or target — and that it was copied. Nothing here logs, keeps or records the value: no `cli`
//!   path runs it, so it is never a prepared change's, the tray's or a sign-in link's.
//! - **A secret address** is typed into a password field. It arrives in this command's own argument, is checked, and is
//!   handed to the CLI on stdin — never argv, an environment variable, a log, a setting or a file — and its bytes are
//!   overwritten when the call ends. Its `Debug` shows none of them.
//! - **The device's owner first.** The window is weak proof of the person (a dev window hot-reloads code an agent could
//!   edit, and script in it passes the event service's origin check), so nothing runs until macOS has confirmed the
//!   device's owner (`app_approvals::confirm_act`), with words built here from the checked kind and action alone
//!   (`EventSecret::reason`): never an id, never the address. Declined, or with no way to ask, nothing runs and the
//!   address is overwritten all the same.
//! - **On a Mac only.** Windows and Linux attest nothing, so there each stays the terminal's (`TerminalCommand`'s
//!   `subscriberToken`, `subscriberSecret` and `subscriberUrl`); this refuses before anything runs.
//! - **Its time.** The event service's origin check can take two minutes on a busy Mac: each is given
//!   `APP_APPROVAL_TIMEOUT`, as every call the app's approval rides on is.

use crate::allowlist::{SecretAction, Shape, SubscriberId, Words, APP_APPROVAL_TIMEOUT};
use crate::app_approvals::{act_words, confirm_act, OwnerCheck};
use crate::grammar;
use crate::ipc::{AppError, CliResult};
use crate::launchers::Product;
use crate::pasteboard::{self, Pasteboard};
use crate::paths::Platform;
use crate::rule_editor::RuleVersion;
use crate::runner::{run_with_input, run_words, RunContext};
use serde::{Deserialize, Deserializer};

/// The first events CLI that takes a subscriber's or target's secret from the attested app (0.37.0).
pub const EVENT_SECRETS_VERSION: &str = "0.37.0";

/// The most the events CLI reads of a secret address on its stdin, in bytes, its line ending counted
/// (`SECRET_ADDRESS_MAX_BYTES` in its `program.ts`).
pub const CLI_STDIN_LIMIT: usize = 8192;

/// The longest secret address the app passes on, in bytes: the CLI's limit less the line ending the runner writes after
/// it (`runner::run_with_input`), so one the app takes is never one the CLI refuses (security review of phase 7b, L8).
pub const ADDRESS_LIMIT: usize = CLI_STDIN_LIMIT - 1;

/// A webhook target's id: a rule id's grammar, as the event service's target ids are.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(try_from = "String")]
pub struct TargetId(String);

impl TryFrom<String> for TargetId {
    type Error = AppError;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        if grammar::rule_id(&value) {
            Ok(TargetId(value))
        } else {
            Err(AppError::refused("that is not a target id"))
        }
    }
}

/// Which secret, of which subscriber or target version: every value closed or checked, nothing free.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum EventSecret {
    /// `subscriber token create|rotate <subscriber> --version <n>`: a live subscriber's token, shown once.
    SubscriberToken {
        subscriber_id: SubscriberId,
        version: RuleVersion,
        action: SecretAction,
    },
    /// `subscriber secret create|rotate <subscriber> --version <n>`: a webhook subscriber's signing secret, shown once.
    SubscriberSecret {
        subscriber_id: SubscriberId,
        version: RuleVersion,
        action: SecretAction,
    },
    /// `subscriber url set <subscriber> --version <n>`: a webhook subscriber's secret address, on stdin.
    SubscriberUrl {
        subscriber_id: SubscriberId,
        version: RuleVersion,
    },
    /// `target secret create|rotate <target> --version <n>`: a webhook target's signing secret, shown once.
    TargetSecret {
        target_id: TargetId,
        version: RuleVersion,
        action: SecretAction,
    },
    /// `target url set <target> --predecessor-version <p> --new-version <n>`: a webhook target's secret address, on
    /// stdin, into the new version made from the one before it.
    TargetUrl {
        target_id: TargetId,
        predecessor_version: RuleVersion,
        new_version: RuleVersion,
    },
}

impl EventSecret {
    /// The events CLI's words for it, with the folder pins, given the origin check's time.
    pub fn words(&self) -> Words {
        let version =
            |flag: &str, version: &RuleVersion| [flag.to_string(), u64::from(*version).to_string()];
        let words: Vec<String> = match self {
            EventSecret::SubscriberToken {
                subscriber_id,
                version: v,
                action,
            } => ["subscriber", "token", action.word(), subscriber_id.as_str()]
                .into_iter()
                .map(str::to_string)
                .chain(version("--version", v))
                .collect(),
            EventSecret::SubscriberSecret {
                subscriber_id,
                version: v,
                action,
            } => [
                "subscriber",
                "secret",
                action.word(),
                subscriber_id.as_str(),
            ]
            .into_iter()
            .map(str::to_string)
            .chain(version("--version", v))
            .collect(),
            EventSecret::SubscriberUrl {
                subscriber_id,
                version: v,
            } => ["subscriber", "url", "set", subscriber_id.as_str()]
                .into_iter()
                .map(str::to_string)
                .chain(version("--version", v))
                .collect(),
            EventSecret::TargetSecret {
                target_id,
                version: v,
                action,
            } => ["target", "secret", action.word(), target_id.0.as_str()]
                .into_iter()
                .map(str::to_string)
                .chain(version("--version", v))
                .collect(),
            EventSecret::TargetUrl {
                target_id,
                predecessor_version,
                new_version,
            } => ["target", "url", "set", target_id.0.as_str()]
                .into_iter()
                .map(str::to_string)
                .chain(version("--predecessor-version", predecessor_version))
                .chain(version("--new-version", new_version))
                .collect(),
        };
        Words {
            product: Product::EventsDaemon,
            words,
            shape: Shape::Bare,
            pins: true,
            quiet_updates: true,
            timeout: APP_APPROVAL_TIMEOUT,
        }
    }

    /// The words macOS shows before it runs ("Agent Comms is trying to …"), from its closed kind and action alone: which
    /// secret, made or replaced, and whose kind of owner. Never an id, a version or anything the person typed.
    pub fn reason(&self) -> String {
        let made = |action: &SecretAction, what: &str, whose: &str| match action {
            SecretAction::Create => format!("create {} for {whose}", indefinite(what)),
            SecretAction::Rotate => format!("replace the {what} for {whose}"),
        };
        let said = match self {
            EventSecret::SubscriberToken { action, .. } => {
                made(action, "access token", "an event subscriber")
            }
            EventSecret::SubscriberSecret { action, .. } => {
                made(action, "signing secret", "an event subscriber")
            }
            EventSecret::SubscriberUrl { .. } => "set an event subscriber's secret address".into(),
            EventSecret::TargetSecret { action, .. } => {
                made(action, "signing secret", "a webhook target")
            }
            EventSecret::TargetUrl { .. } => "set a webhook target's secret address".into(),
        };
        act_words(&said)
    }

    /// Whether it takes a secret address on stdin: only `url set`; every other one generates its value.
    pub fn takes_address(&self) -> bool {
        matches!(
            self,
            EventSecret::SubscriberUrl { .. } | EventSecret::TargetUrl { .. }
        )
    }
}

/// "an access token", "a signing secret": the article each of the two names takes.
fn indefinite(what: &str) -> String {
    if what.starts_with(['a', 'e', 'i', 'o', 'u']) {
        format!("an {what}")
    } else {
        format!("a {what}")
    }
}

/// A secret address, checked: 1 to `ADDRESS_LIMIT` bytes of one `https://` or `http://` address, with no whitespace and
/// no control or format character. The event service checks it again, as it checks one typed at a terminal.
pub struct SecretAddress(Vec<u8>);

impl SecretAddress {
    /// Checks `value`, which it takes: refused, its bytes are overwritten before the refusal returns.
    pub fn new(value: String) -> Result<Self, &'static str> {
        let fits = !value.is_empty()
            && value.len() <= ADDRESS_LIMIT
            && (value.starts_with("https://") || value.starts_with("http://"))
            && !value.chars().any(|character| {
                character.is_whitespace() || character.is_control() || is_format(character)
            });
        let address = SecretAddress(value.into_bytes());
        if fits {
            Ok(address)
        } else {
            // `address` drops here, and overwrites what it held.
            Err("that is not a web address: one line that starts with https://, with no spaces")
        }
    }

    pub fn as_bytes(&self) -> &[u8] {
        &self.0
    }
}

/// Unicode's format characters (Cf) the app refuses everywhere: bidi controls, zero-width text, the BOM.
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

impl Drop for SecretAddress {
    fn drop(&mut self) {
        for byte in self.0.iter_mut() {
            // A volatile write, so the overwrite is not optimised away as a store nobody reads.
            unsafe { std::ptr::write_volatile(byte, 0) };
        }
    }
}

impl std::fmt::Debug for SecretAddress {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("SecretAddress(hidden)")
    }
}

impl<'de> Deserialize<'de> for SecretAddress {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        SecretAddress::new(String::deserialize(deserializer)?).map_err(serde::de::Error::custom)
    }
}

/// Runs `secret` from the app, with `address` on the CLI's stdin when it takes one; the address is overwritten when this
/// returns. Refused off a Mac, and when an address is given to one that takes none or none to one that takes one; then
/// run only once macOS has confirmed the device's owner (`owner`).
pub fn run(
    secret: &EventSecret,
    address: Option<SecretAddress>,
    ctx: &RunContext,
    owner: &dyn OwnerCheck,
    board: &'static dyn Pasteboard,
) -> Result<CliResult, AppError> {
    let result = run_with(
        secret,
        address,
        ctx.platform,
        owner,
        |words| run_words(words, ctx),
        |words, input| run_with_input(words, ctx, input),
    )?;
    Ok(for_window(secret, result, board, |count| {
        pasteboard::clear_later(board, count, pasteboard::CLEAR_AFTER)
    }))
}

/// Why a generated secret was not copied: it was made, so a new one is made with Rotate.
const NOT_COPIED: &str = "APP_NOT_COPIED";

/// What the window may have of an answer: an address's as it is (its host and fingerprint, never it); a generated
/// secret's receipt and `copied`, the value copied to `board` and let go first (`pasteboard::copy_once`, its clearing
/// handed to `schedule`). The value is never in what comes back, whatever the answer was.
fn for_window(
    secret: &EventSecret,
    result: CliResult,
    board: &dyn Pasteboard,
    schedule: impl FnOnce(isize),
) -> CliResult {
    let CliResult::Ok { exit, mut data } = result else {
        return result;
    };
    let value = data
        .as_object_mut()
        .and_then(|object| object.remove("shownOnce"));
    if secret.takes_address() || exit != 0 {
        return CliResult::Ok { exit, data };
    }
    let Some(serde_json::Value::String(mut value)) = value else {
        return not_copied("the event service gave nothing to copy".into());
    };
    match pasteboard::copy_once(board, &mut value, schedule) {
        Ok(()) => {
            if let Some(object) = data.as_object_mut() {
                object.insert("copied".into(), serde_json::Value::Bool(true));
            }
            CliResult::Ok { exit, data }
        }
        Err(why) => not_copied(why),
    }
}

fn not_copied(why: String) -> CliResult {
    CliResult::Failed {
        exit: -1,
        code: NOT_COPIED.into(),
        message: format!("Made, but not copied ({why}): make a new one with Rotate."),
        hint: None,
    }
}

/// `run`, with the CLI's two ways in handed in, so a test sees what would run and that nothing does unasked.
fn run_with(
    secret: &EventSecret,
    address: Option<SecretAddress>,
    platform: Platform,
    owner: &dyn OwnerCheck,
    run_plain: impl FnOnce(&Words) -> CliResult,
    run_input: impl FnOnce(&Words, &[u8]) -> CliResult,
) -> Result<CliResult, AppError> {
    if platform != Platform::MacOs {
        return Err(AppError::refused(
            "on Windows and Linux a subscriber's or target's secret is made at your terminal",
        ));
    }
    match (secret.takes_address(), &address) {
        (true, None) => return Err(AppError::refused("a secret address is given with it")),
        (false, Some(_)) => {
            return Err(AppError::refused(
                "a generated secret takes no address: the event service makes it",
            ))
        }
        _ => {}
    }
    // Declined, or with no way to ask, nothing runs; `address` drops on the way out, and overwrites what it held.
    if let Err(refused) = confirm_act(owner, &secret.reason()) {
        return Ok(refused);
    }
    let words = secret.words();
    match address {
        Some(address) => {
            let result = run_input(&words, address.as_bytes());
            drop(address);
            Ok(result)
        }
        None => Ok(run_plain(&words)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app_approvals::fake::FakeOwner;
    use crate::app_approvals::Presence;
    use crate::launchers::Program;
    use crate::pasteboard::fake::FakePasteboard;
    use crate::paths::Folders;
    use crate::runner::{argv, command_for};
    use serde_json::json;

    /// A synthetic secret address, never a real one: a sentinel the tests look for everywhere it must not be.
    const SENTINEL: &str = "https://hooks.invalid/sentinel-not-a-secret-7c1f";

    fn secret(value: serde_json::Value) -> EventSecret {
        serde_json::from_value(value.clone()).unwrap_or_else(|error| panic!("{value}: {error}"))
    }

    fn refused(value: serde_json::Value) {
        assert!(
            serde_json::from_value::<EventSecret>(value.clone()).is_err(),
            "{value} was taken"
        );
    }

    fn folders() -> Folders {
        Folders {
            config_dir: "/example/config".into(),
            state_dir: "/example/state".into(),
            data_dir: "/example".into(),
            secrets_dir: "/example/secrets".into(),
        }
    }

    /// Each is the events CLI's own secret operation, word for word, with the pins and the origin check's time.
    #[test]
    fn each_secret_is_the_event_services_own_words() {
        for (value, expected, address) in [
            (
                json!({ "kind": "subscriberToken", "subscriberId": "events-dashboard", "version": 2, "action": "create" }),
                "subscriber token create events-dashboard --version 2",
                false,
            ),
            (
                json!({ "kind": "subscriberToken", "subscriberId": "events-dashboard", "version": 2, "action": "rotate" }),
                "subscriber token rotate events-dashboard --version 2",
                false,
            ),
            (
                json!({ "kind": "subscriberSecret", "subscriberId": "billing-hook", "version": 1, "action": "create" }),
                "subscriber secret create billing-hook --version 1",
                false,
            ),
            (
                json!({ "kind": "subscriberSecret", "subscriberId": "billing-hook", "version": 1, "action": "rotate" }),
                "subscriber secret rotate billing-hook --version 1",
                false,
            ),
            (
                json!({ "kind": "subscriberUrl", "subscriberId": "billing-hook", "version": 3 }),
                "subscriber url set billing-hook --version 3",
                true,
            ),
            (
                json!({ "kind": "targetSecret", "targetId": "build-alerts", "version": 1, "action": "rotate" }),
                "target secret rotate build-alerts --version 1",
                false,
            ),
            (
                json!({ "kind": "targetUrl", "targetId": "build-alerts", "predecessorVersion": 1, "newVersion": 2 }),
                "target url set build-alerts --predecessor-version 1 --new-version 2",
                true,
            ),
        ] {
            let secret = secret(value.clone());
            let words = secret.words();
            assert_eq!(words.product, Product::EventsDaemon, "{value}");
            assert_eq!(words.words.join(" "), expected, "{value}");
            assert_eq!(words.shape, Shape::Bare);
            assert!(words.pins);
            assert!(words.timeout >= APP_APPROVAL_TIMEOUT);
            assert_eq!(secret.takes_address(), address, "{value}");
            assert!(
                !words.words.iter().any(|word| word.starts_with("--approval")
                    || word == "approve"
                    || word == "--json")
            );
        }
    }

    /// Nothing the window sends reaches the words unchecked: a bad id, version or action, a missing or extra field, and a
    /// kind that is no secret operation (a hosted judge's key, the store's migration) are each refused.
    #[test]
    fn a_secret_takes_exactly_its_checked_fields() {
        for value in [
            json!({ "kind": "subscriberToken", "subscriberId": "-x", "version": 1, "action": "create" }),
            json!({ "kind": "subscriberToken", "subscriberId": "events dashboard", "version": 1, "action": "create" }),
            json!({ "kind": "subscriberToken", "subscriberId": "events-dashboard", "version": 0, "action": "create" }),
            json!({ "kind": "subscriberToken", "subscriberId": "events-dashboard", "version": 1, "action": "show" }),
            json!({ "kind": "subscriberToken", "subscriberId": "events-dashboard", "version": 1 }),
            json!({ "kind": "subscriberToken", "subscriberId": "events-dashboard", "version": 1, "action": "create", "json": true }),
            json!({ "kind": "subscriberUrl", "subscriberId": "billing-hook", "version": 1, "url": SENTINEL }),
            json!({ "kind": "targetSecret", "targetId": "--all", "version": 1, "action": "create" }),
            json!({ "kind": "targetUrl", "targetId": "build-alerts", "newVersion": 2 }),
            json!({ "kind": "judgeKey", "judgeId": "jev", "version": 1 }),
            json!({ "kind": "secretsMigrate", "to": "file" }),
        ] {
            refused(value);
        }
    }

    /// A secret address is one `https://` (or loopback `http://`) line of at most 8 KiB, never echoed: refused, the
    /// refusal does not repeat it, and its `Debug` hides it.
    #[test]
    fn an_address_is_checked_and_never_shown() {
        let address = SecretAddress::new(SENTINEL.into()).expect("an address");
        assert_eq!(address.as_bytes(), SENTINEL.as_bytes());
        assert_eq!(format!("{address:?}"), "SecretAddress(hidden)");
        for bad in [
            String::new(),
            "hooks.invalid/x".into(),
            "ftp://hooks.invalid/x".into(),
            format!("{SENTINEL}\n"),
            format!("{SENTINEL} x"),
            "https://hooks.invalid/\u{202e}x".to_string(),
            format!("https://{}", "a".repeat(ADDRESS_LIMIT)),
        ] {
            let refusal = SecretAddress::new(bad).expect_err("refused");
            assert!(!refusal.contains("sentinel"), "{refusal}");
        }
        let error = serde_json::from_value::<SecretAddress>(json!(format!("{SENTINEL} x")))
            .expect_err("refused");
        assert!(!error.to_string().contains("sentinel"), "{error}");
    }

    /// The boundary (L8): the longest address the app takes, with the runner's line ending after it, is exactly what the
    /// CLI reads, and one byte more is refused here, never by the CLI after macOS has asked.
    #[test]
    fn the_longest_address_taken_fits_the_clis_stdin_with_its_line_ending() {
        let prefix = "https://";
        let longest = format!("{prefix}{}", "a".repeat(ADDRESS_LIMIT - prefix.len()));
        assert_eq!(longest.len(), 8191);
        let taken = SecretAddress::new(longest).expect("the longest is taken");
        assert_eq!(taken.as_bytes().len() + b"\n".len(), CLI_STDIN_LIMIT);
        let over = format!("{prefix}{}", "a".repeat(ADDRESS_LIMIT - prefix.len() + 1));
        assert_eq!(over.len(), 8192);
        assert!(SecretAddress::new(over).is_err());
    }

    /// The command the app builds for a secret address carries the subscriber and the pins, and no byte of the address:
    /// not in argv, not in its environment.
    #[test]
    fn the_built_command_never_carries_the_address() {
        let program = Program {
            program: "/example/launch/events-daemon".into(),
            leading: vec![],
        };
        for value in [
            json!({ "kind": "subscriberUrl", "subscriberId": "billing-hook", "version": 3 }),
            json!({ "kind": "targetUrl", "targetId": "build-alerts", "predecessorVersion": 1, "newVersion": 2 }),
        ] {
            let words = secret(value).words();
            let line = argv(&words, &program, &folders(), true);
            assert!(
                line.iter().all(|word| !word.contains("sentinel")),
                "{line:?}"
            );
            let command = command_for(&words, &program, &folders(), true);
            assert!(command
                .get_args()
                .all(|arg| !arg.to_string_lossy().contains("sentinel")));
            assert!(command.get_envs().all(|(name, value)| {
                !name.to_string_lossy().contains("sentinel")
                    && value.is_none_or(|value| !value.to_string_lossy().contains("sentinel"))
            }));
        }
    }

    /// Off a Mac nothing runs; and an address goes only with an operation that takes one. Each is refused before macOS
    /// is asked anything.
    #[test]
    fn refused_off_a_mac_and_with_the_wrong_input() {
        let token = secret(
            json!({ "kind": "subscriberToken", "subscriberId": "events-dashboard", "version": 1, "action": "create" }),
        );
        let url = secret(
            json!({ "kind": "subscriberUrl", "subscriberId": "billing-hook", "version": 1 }),
        );
        let owner = FakeOwner::new(Presence::Confirmed);
        for platform in [Platform::Linux, Platform::Windows] {
            let ctx = RunContext {
                folders: folders(),
                platform,
                node: None,
            };
            assert!(run(&token, None, &ctx, &owner, &pasteboard::GENERAL).is_err());
            assert!(run(
                &url,
                Some(SecretAddress::new(SENTINEL.into()).expect("an address")),
                &ctx,
                &owner,
                &pasteboard::GENERAL
            )
            .is_err());
        }
        let mac = RunContext {
            folders: folders(),
            platform: Platform::MacOs,
            node: None,
        };
        assert!(
            run(&url, None, &mac, &owner, &pasteboard::GENERAL).is_err(),
            "an address is required"
        );
        assert!(
            run(
                &token,
                Some(SecretAddress::new(SENTINEL.into()).expect("an address")),
                &mac,
                &owner,
                &pasteboard::GENERAL
            )
            .is_err(),
            "a generated one takes none"
        );
        assert!(owner.asked().is_empty(), "macOS was asked for nothing");
    }

    /// The words macOS shows, from the kind and the action alone: never the subscriber's or target's id, its version,
    /// nor the address.
    #[test]
    fn the_prompt_names_the_secret_and_its_kind_of_owner_and_nothing_else() {
        for (value, words) in [
            (
                json!({ "kind": "subscriberToken", "subscriberId": "events-dashboard", "version": 2, "action": "create" }),
                "create an access token for an event subscriber",
            ),
            (
                json!({ "kind": "subscriberToken", "subscriberId": "events-dashboard", "version": 2, "action": "rotate" }),
                "replace the access token for an event subscriber",
            ),
            (
                json!({ "kind": "subscriberSecret", "subscriberId": "billing-hook", "version": 1, "action": "create" }),
                "create a signing secret for an event subscriber",
            ),
            (
                json!({ "kind": "subscriberSecret", "subscriberId": "billing-hook", "version": 1, "action": "rotate" }),
                "replace the signing secret for an event subscriber",
            ),
            (
                json!({ "kind": "subscriberUrl", "subscriberId": "billing-hook", "version": 3 }),
                "set an event subscriber's secret address",
            ),
            (
                json!({ "kind": "targetSecret", "targetId": "build-alerts", "version": 1, "action": "create" }),
                "create a signing secret for a webhook target",
            ),
            (
                json!({ "kind": "targetSecret", "targetId": "build-alerts", "version": 1, "action": "rotate" }),
                "replace the signing secret for a webhook target",
            ),
            (
                json!({ "kind": "targetUrl", "targetId": "build-alerts", "predecessorVersion": 1, "newVersion": 2 }),
                "set a webhook target's secret address",
            ),
        ] {
            let reason = secret(value.clone()).reason();
            assert_eq!(reason, words, "{value}");
            for id in [
                "events-dashboard",
                "billing-hook",
                "build-alerts",
                "sentinel",
            ] {
                assert!(!reason.contains(id), "{reason}");
            }
        }
    }

    /// Confirmed, the event service's own words run, and a secret address goes on stdin and nowhere else.
    #[test]
    fn it_runs_once_macos_confirms_the_owner() {
        let owner = FakeOwner::new(Presence::Confirmed);
        let token = secret(
            json!({ "kind": "subscriberToken", "subscriberId": "events-dashboard", "version": 1, "action": "rotate" }),
        );
        let result = run_with(
            &token,
            None,
            Platform::MacOs,
            &owner,
            |words| {
                assert_eq!(
                    words.words.join(" "),
                    "subscriber token rotate events-dashboard --version 1"
                );
                CliResult::Ok {
                    exit: 0,
                    data: json!({ "shownOnce": "made-up" }),
                }
            },
            |_, _| panic!("a generated one takes no stdin"),
        )
        .expect("ran");
        assert!(matches!(result, CliResult::Ok { exit: 0, .. }));
        let url = secret(
            json!({ "kind": "subscriberUrl", "subscriberId": "billing-hook", "version": 2 }),
        );
        run_with(
            &url,
            Some(SecretAddress::new(SENTINEL.into()).expect("an address")),
            Platform::MacOs,
            &owner,
            |_| panic!("an address goes on stdin"),
            |words, input| {
                assert_eq!(
                    words.words.join(" "),
                    "subscriber url set billing-hook --version 2"
                );
                assert_eq!(input, SENTINEL.as_bytes());
                CliResult::Ok {
                    exit: 0,
                    data: json!({ "host": "hooks.invalid" }),
                }
            },
        )
        .expect("ran");
        assert_eq!(
            owner.asked(),
            [
                "replace the access token for an event subscriber",
                "set an event subscriber's secret address"
            ]
        );
    }

    /// A generated secret's answer reaches the window as its receipt and `copied`: the value goes to the pasteboard, and
    /// no byte of it is in what the window gets, whatever the answer's shape.
    #[test]
    fn a_generated_secret_is_copied_and_never_reaches_the_window() {
        const GENERATED: &str = "whsec_sentinel-generated-not-a-secret-4f2a";
        let board = FakePasteboard::new();
        let token = secret(
            json!({ "kind": "subscriberToken", "subscriberId": "events-dashboard", "version": 1, "action": "create" }),
        );
        let answer = CliResult::Ok {
            exit: 0,
            data: json!({
                "receipt": { "kind": "subscriber-token", "subscriberId": "events-dashboard", "version": 1, "generation": 1 },
                "shownOnce": GENERATED
            }),
        };
        let mut scheduled = None;
        let window = for_window(&token, answer, &board, |count| scheduled = Some(count));
        let text = serde_json::to_string(&window).expect("json");
        assert!(!text.contains("sentinel"), "{text}");
        assert!(!text.contains("shownOnce"), "{text}");
        let CliResult::Ok { data, .. } = window else {
            panic!("not copied")
        };
        assert_eq!(data["copied"], json!(true));
        assert_eq!(data["receipt"]["subscriberId"], json!("events-dashboard"));
        assert_eq!(board.held().as_deref(), Some(GENERATED));
        assert_eq!(scheduled, board.change_count(), "its clearing is set");
        // A pasteboard that refuses it: nothing copied, the window told to make a new one, and still no byte of it.
        let refusing = FakePasteboard {
            refuses: true,
            ..FakePasteboard::new()
        };
        let answer = CliResult::Ok {
            exit: 0,
            data: json!({ "receipt": {}, "shownOnce": GENERATED }),
        };
        let window = for_window(&token, answer, &refusing, |_| panic!("nothing to clear"));
        let text = serde_json::to_string(&window).expect("json");
        assert!(
            text.contains(NOT_COPIED) && !text.contains("sentinel"),
            "{text}"
        );
        // An odd answer, or a refusal's, carries none either.
        for odd in [
            CliResult::Ok {
                exit: 78,
                data: json!({ "shownOnce": GENERATED }),
            },
            CliResult::Ok {
                exit: 0,
                data: json!({ "receipt": {} }),
            },
        ] {
            let text =
                serde_json::to_string(&for_window(&token, odd, &board, |_| {})).expect("json");
            assert!(!text.contains("sentinel"), "{text}");
        }
        // An address's answer is its host and fingerprint, as it was.
        let url = secret(
            json!({ "kind": "subscriberUrl", "subscriberId": "billing-hook", "version": 2 }),
        );
        let kept = for_window(
            &url,
            CliResult::Ok {
                exit: 0,
                data: json!({ "host": "hooks.invalid", "sha256": "0".repeat(64) }),
            },
            &board,
            |_| panic!("an address is never copied"),
        );
        assert!(matches!(kept, CliResult::Ok { exit: 0, .. }));
    }

    /// Declined, or with no way to ask, nothing runs, and the screen gets one line.
    #[test]
    fn a_declined_or_unavailable_prompt_runs_nothing() {
        for says in [
            Presence::Declined,
            Presence::Unavailable("no way to ask".into()),
        ] {
            for (value, address) in [
                (
                    json!({ "kind": "subscriberSecret", "subscriberId": "billing-hook", "version": 1, "action": "create" }),
                    None,
                ),
                (
                    json!({ "kind": "targetUrl", "targetId": "build-alerts", "predecessorVersion": 1, "newVersion": 2 }),
                    Some(SecretAddress::new(SENTINEL.into()).expect("an address")),
                ),
            ] {
                let result = run_with(
                    &secret(value),
                    address,
                    Platform::MacOs,
                    &FakeOwner::new(says.clone()),
                    |_| panic!("ran without the owner"),
                    |_, _| panic!("ran without the owner"),
                )
                .expect("said");
                let CliResult::Failed { code, message, .. } = result else {
                    panic!("not refused")
                };
                assert!(
                    code == "APP_NOT_CONFIRMED" || code == "APP_OWNER_UNAVAILABLE",
                    "{code}"
                );
                assert!(message.starts_with("Not done:"), "{message}");
                assert!(!message.contains("sentinel"), "{message}");
            }
        }
    }
}
