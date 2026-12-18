//! An AI provider's key on its way from Settings → AI providers to the event service (0.32.0, owner decision
//! 2026-10-26): the one secret the app holds, and only for one call. It arrives in the `provider_key_set` invoke, is
//! checked, and is handed to `provider key set <provider>` on stdin — never argv, an environment variable, a log, a
//! setting or a file. Its bytes are overwritten when the call ends, and its `Debug` shows none of them. What the
//! webview and Tauri's own IPC buffers did with the text before it arrived is theirs: the window clears its field.

use crate::allowlist::{provider_key_set, Call, KeyProvider};
use crate::ipc::{AppError, CliResult};
use crate::paths::Platform;
use crate::runner::{run_with_input, RunContext};
use crate::terminal::Prepared;
use serde::{Deserialize, Deserializer};
use std::sync::{LazyLock, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

/// The longest key the app passes on, in bytes: the event service's own limit.
pub const KEY_LIMIT: usize = 4096;

/// A provider key, checked: 1 to 4096 bytes, no whitespace and no control or format character (so one line, with
/// nothing a terminal would act on).
pub struct ProviderKey(Vec<u8>);

impl ProviderKey {
    /// Checks `value`, which it takes: refused, its bytes are overwritten before the refusal returns.
    pub fn new(value: String) -> Result<Self, &'static str> {
        let fits = !value.is_empty()
            && value.len() <= KEY_LIMIT
            && !value.chars().any(|character| {
                character.is_whitespace() || character.is_control() || is_format(character)
            });
        let key = ProviderKey(value.into_bytes());
        if fits {
            Ok(key)
        } else {
            // `key` drops here, and overwrites what it held.
            Err("that is not an API key: one line of 1 to 4096 characters, with no spaces")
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

impl Drop for ProviderKey {
    fn drop(&mut self) {
        for byte in self.0.iter_mut() {
            // A volatile write, so the overwrite is not optimised away as a store nobody reads.
            unsafe { std::ptr::write_volatile(byte, 0) };
        }
    }
}

impl std::fmt::Debug for ProviderKey {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("ProviderKey(hidden)")
    }
}

impl<'de> Deserialize<'de> for ProviderKey {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        ProviderKey::new(String::deserialize(deserializer)?).map_err(serde::de::Error::custom)
    }
}

/// `provider key set <provider>`, with `key` on its stdin; the key is overwritten when this returns.
pub fn set(provider: KeyProvider, key: ProviderKey, ctx: &RunContext) -> CliResult {
    let result = run_with_input(&provider_key_set(provider), ctx, key.as_bytes());
    drop(key);
    result
}

/// A Linear connection's key on its way to the CLI (workspaces design WS25): the same one secret, kept the same way, for
/// the three calls that read one, and no other. The call's words are checked as any call's are, and hold no byte of it.
pub fn linear(call: &Call, key: ProviderKey, ctx: &RunContext) -> Result<CliResult, AppError> {
    if !call.takes_linear_key() {
        return Err(AppError::refused(
            "only a Linear connection's check, add or key takes a key",
        ));
    }
    let result = run_with_input(&call.words()?, ctx, key.as_bytes());
    drop(key);
    Ok(result)
}

impl Call {
    /// Whether the call reads a Slack own app's client secret or a Resend key on stdin (0.37.0, DA18): a start with
    /// `clientSecret`, or Resend's `account add --key-stdin`. Only `channel_secret_call` runs one, with the secret beside
    /// it; `cli` refuses it.
    pub fn takes_channel_secret(&self) -> bool {
        matches!(
            self,
            Call::ResendAccountAdd { .. }
                | Call::SignInStart {
                    client_secret: true,
                    ..
                }
        )
    }
}

/// How long a key typed for a change is held for its approval (0.37.0, the owner's decision on Add an account → Resend):
/// a change approval's own life, ten minutes. Past it the approval is gone too, and the key is overwritten.
pub const HELD_KEY_LIFE: Duration = Duration::from_secs(10 * 60);

/// The most keys held at once: each waits on an approve card the person has open.
const HELD_KEYS_KEPT: usize = 4;

/// One key held for the approval its change came back with, and that change, without the approval.
struct Held {
    approval_id: String,
    call: Call,
    key: ProviderKey,
    at: Instant,
}

/// A key the person typed in Add an account, held in memory, bound to the approval its add came back waiting for, so
/// that Approve need not ask for it again (the owner, 2026-11-16: "the Resend key is asked once"). Only `channel_secret`
/// holds one, and only from a call that prepared a change and came back `APPROVAL_PENDING`; only the answer to that very
/// approval, for that very change, takes it, once (`take`). It goes — its bytes overwritten by `ProviderKey`'s drop — when
/// the approval is answered, whatever the answer came to; when the app revokes it (`forget`, from `revoke_preview`); and
/// `HELD_KEY_LIFE` after it was held (`purge`, which a timer runs then), whichever is first. It is never written to a
/// file, a setting, a log or the window, and never in argv; its `Debug` shows none of it.
#[derive(Default)]
pub struct HeldKeys(Mutex<Vec<Held>>);

impl std::fmt::Debug for HeldKeys {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "HeldKeys({} hidden)", self.kept().len())
    }
}

impl HeldKeys {
    fn kept(&self) -> MutexGuard<'_, Vec<Held>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Holds `key` for the approval `result` waits on, when `call` prepared a change (it answers none) and came back
    /// waiting. Otherwise the key is dropped, and overwritten, here. Whether it was held.
    pub fn hold(&self, call: &Call, result: &CliResult, key: ProviderKey, now: Instant) -> bool {
        let CliResult::ApprovalPending { approval_id, .. } = result else {
            return false;
        };
        if call.answers_app_approval().is_some() {
            return false;
        }
        let mut kept = self.kept();
        kept.retain(|held| {
            now.duration_since(held.at) < HELD_KEY_LIFE && held.approval_id != *approval_id
        });
        kept.push(Held {
            approval_id: approval_id.clone(),
            call: call.clone(),
            key,
            at: now,
        });
        while kept.len() > HELD_KEYS_KEPT {
            kept.remove(0);
        }
        true
    }

    /// The key held for approval `id`, when `answered` is the change it was held with and its life has not run out:
    /// taken, so it goes with this answer. A key held for another change stays where it is.
    pub fn take(&self, id: &str, answered: &Call, now: Instant) -> Option<ProviderKey> {
        let mut kept = self.kept();
        kept.retain(|held| now.duration_since(held.at) < HELD_KEY_LIFE);
        let at = kept
            .iter()
            .position(|held| held.approval_id == id && held.call == *answered)?;
        Some(kept.remove(at).key)
    }

    /// Drops the key held for approval `id`, if any: the app revoked it, or the person typed the key again.
    pub fn forget(&self, id: &str) {
        self.kept().retain(|held| held.approval_id != id);
    }

    /// Drops every key past its life.
    pub fn purge(&self, now: Instant) {
        self.kept()
            .retain(|held| now.duration_since(held.at) < HELD_KEY_LIFE);
    }

    /// Whether a key is held for approval `id`, as a test asks.
    #[cfg(test)]
    pub fn holds(&self, id: &str) -> bool {
        self.kept().iter().any(|held| held.approval_id == id)
    }
}

/// The keys the app holds for their approvals.
pub static HELD_KEYS: LazyLock<HeldKeys> = LazyLock::new(HeldKeys::default);

/// Runs `HELD_KEYS.purge` once a held key's life has run out, so its bytes are overwritten then, whether or not anything
/// else asks for it.
pub fn purge_held_keys_later() {
    std::thread::spawn(|| {
        std::thread::sleep(HELD_KEY_LIFE + Duration::from_secs(1));
        HELD_KEYS.purge(Instant::now());
    });
}

/// Runs a call that reads a Slack own app's client secret or a Resend key (`takes_channel_secret`) with the secret the
/// person typed in Add an account on the CLI's stdin, as `linear` does a Linear key: checked as it arrives, overwritten
/// when it goes, never argv, a log or a setting. On a Mac only, where the channel checks the app started it before it
/// reads anything. One that carries the app's approval runs only for the change the app prepared
/// (`connections::run_app_approval`), as `cli` runs one. Any other call is refused, and the secret with it.
///
/// A call that prepares a change and comes back waiting leaves its secret in `held`, bound to that approval (`HeldKeys`).
/// The answer to it may then come with no secret (`secret: None`): the held one is taken for it, and goes with it. One that
/// comes with the secret typed again drops the held one. With no secret and none held — never held, or answered,
/// revoked, or past its life — it is refused, and nothing runs: the person types it again.
pub fn channel_secret(
    prepared: &Prepared,
    held: &HeldKeys,
    call: &Call,
    secret: Option<ProviderKey>,
    platform: Platform,
    now: Instant,
    run: impl FnOnce(&crate::allowlist::Words, &[u8]) -> CliResult,
) -> Result<CliResult, AppError> {
    if platform != Platform::MacOs {
        return Err(AppError::refused(
            "on Windows and Linux a Slack app's client secret or a Resend key is typed at your terminal",
        ));
    }
    if !call.takes_channel_secret() {
        return Err(AppError::refused(
            "only an own Slack app's sign-in or a Resend account's add takes a secret",
        ));
    }
    let answering = call.answers_app_approval();
    let key = match (secret, &answering) {
        (Some(key), Some((id, _))) => {
            held.forget(id.as_str());
            key
        }
        (Some(key), None) => key,
        (None, Some((id, answered))) => held.take(id.as_str(), answered, now).ok_or_else(|| {
            AppError::refused(
                "the key is no longer held for this approval: type it again to approve",
            )
        })?,
        (None, None) => {
            return Err(AppError::refused(
                "a Slack app's client secret or a Resend key goes with the call that reads it",
            ))
        }
    };
    let words = call.words()?;
    let result =
        crate::connections::run_app_approval(prepared, call, || run(&words, key.as_bytes()))?;
    if answering.is_none() {
        // Held for its approval when it came back waiting; dropped, and overwritten, otherwise.
        held.hold(call, &result, key, now);
    } else {
        drop(key);
    }
    Ok(result)
}

/// `channel_secret`, run through the launcher, with the app's held keys and the clock.
pub fn channel_secret_run(
    prepared: &Prepared,
    call: &Call,
    secret: Option<ProviderKey>,
    ctx: &RunContext,
) -> Result<CliResult, AppError> {
    channel_secret(
        prepared,
        &HELD_KEYS,
        call,
        secret,
        ctx.platform,
        Instant::now(),
        |words, input| run_with_input(words, ctx, input),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::launchers::Program;
    use crate::paths::Folders;
    #[cfg(unix)]
    use crate::paths::Platform;
    use crate::runner::{argv, command_for};

    /// A synthetic key, never a real one.
    const KEY: &str = "fake-key";

    /// A sentinel standing for a typed key, to find wherever it should never be.
    const SENTINEL: &str = "re_SENTINEL_not_a_real_key_0123456789";

    fn key(value: &str) -> ProviderKey {
        ProviderKey::new(value.into()).expect("a key")
    }

    fn folders(data: &str) -> Folders {
        Folders {
            config_dir: format!("{data}/config"),
            state_dir: format!("{data}/state"),
            data_dir: data.to_string(),
            secrets_dir: format!("{data}/secrets"),
        }
    }

    /// The command the app builds for a key carries the provider and the pins, and no byte of the key: not in argv, not
    /// in its environment.
    #[test]
    fn the_built_command_never_carries_the_key() {
        for provider in KeyProvider::ALL {
            let words = provider_key_set(provider);
            assert_eq!(words.words, ["provider", "key", "set", provider.word()]);
            let program = Program {
                program: "/example/launch/events-daemon".into(),
                leading: vec![],
            };
            let folders = folders("/example");
            let line = argv(&words, &program, &folders, true);
            assert!(line.iter().all(|word| !word.contains(KEY)), "{line:?}");
            let command = command_for(&words, &program, &folders, true);
            assert!(command
                .get_args()
                .all(|arg| !arg.to_string_lossy().contains(KEY)));
            assert!(command.get_envs().all(|(name, value)| {
                !name.to_string_lossy().contains(KEY)
                    && value.is_none_or(|value| !value.to_string_lossy().contains(KEY))
            }));
        }
    }

    /// A Linear key is refused for any call but the three that read one, and their words never hold it.
    #[test]
    fn a_linear_key_goes_only_with_the_calls_that_read_one() {
        let folders = folders("/example");
        let program = Program {
            program: "/example/launch/events-daemon".into(),
            leading: vec![],
        };
        for value in [
            serde_json::json!({ "kind": "eventsLinearCheck", "tenant": "acme" }),
            serde_json::json!({ "kind": "eventsLinearAdd", "tenant": "acme", "name": "acme Linear", "teamIds": [] }),
            serde_json::json!({ "kind": "eventsLinearKey", "connection": "lnc_AAAAAAAAAAAAAAAA" }),
        ] {
            let call: Call = serde_json::from_value(value).expect("a call");
            let words = call.words().expect("words");
            let line = argv(&words, &program, &folders, true);
            assert!(line.iter().all(|word| !word.contains(KEY)), "{line:?}");
            let command = command_for(&words, &program, &folders, true);
            assert!(command.get_envs().all(|(name, value)| {
                !name.to_string_lossy().contains(KEY)
                    && value.is_none_or(|value| !value.to_string_lossy().contains(KEY))
            }));
        }
        for value in [
            serde_json::json!({ "kind": "eventsLinearList" }),
            serde_json::json!({ "kind": "eventsLinearRemove", "connection": "lnc_AAAAAAAAAAAAAAAA" }),
            serde_json::json!({ "kind": "providerKeyRemove", "provider": "linear" }),
            serde_json::json!({ "kind": "approvalsPending" }),
        ] {
            let call: Call = serde_json::from_value(value.clone()).expect("a call");
            let ctx = RunContext::current(&Default::default());
            let refused = linear(&call, ProviderKey::new(KEY.into()).expect("a key"), &ctx);
            assert!(refused.is_err(), "{value}");
        }
    }

    /// A Slack own app's client secret and a Resend key typed in Add an account (0.37.0, DA18): each call's exact words,
    /// which never hold the secret, given the origin check's time; `cli` refuses each, as it has no secret to give.
    #[test]
    fn a_channel_secret_goes_only_with_the_calls_that_read_one() {
        use crate::allowlist::{APP_APPROVAL_TIMEOUT, ID};
        use crate::launchers::Product;
        let folders = folders("/example");
        for (value, product, expected) in [
            (
                serde_json::json!({ "kind": "resendAccountAdd", "account": "acme/resend" }),
                Product::Resend,
                "account add acme/resend --key-stdin".to_string(),
            ),
            (
                serde_json::json!({
                    "kind": "resendAccountAdd", "account": "acme/resend", "mode": "send", "send": "confirm",
                    "domain": "mail.acme.example", "appApproval": ID
                }),
                Product::Resend,
                format!("account add acme/resend --key-stdin --mode send --send confirm --domain mail.acme.example --app-approval {ID}"),
            ),
            (
                serde_json::json!({
                    "kind": "signInStart", "channel": "slack", "account": "acme/slack", "again": false,
                    "clientId": "1234567890.1234567890", "port": 51234, "clientSecret": true
                }),
                Product::Slack,
                "workspace add acme/slack --start --no-browser --client-id 1234567890.1234567890 --port 51234 --with-client-secret --secret-stdin".to_string(),
            ),
            (
                serde_json::json!({
                    "kind": "signInStart", "channel": "slack", "account": "acme/slack", "again": true, "mode": "send",
                    "port": 51234, "clientSecret": true, "appApproval": ID
                }),
                Product::Slack,
                format!("workspace reauth acme/slack --start --no-browser --mode send --port 51234 --with-client-secret --secret-stdin --app-approval {ID}"),
            ),
        ] {
            let call: Call = serde_json::from_value(value.clone()).expect("a call");
            assert!(call.takes_channel_secret(), "{value}");
            let words = call.words().expect("words");
            assert_eq!(words.product, product, "{value}");
            assert_eq!(words.words.join(" "), expected, "{value}");
            assert!(words.pins);
            assert!(words.timeout >= APP_APPROVAL_TIMEOUT, "{value}");
            assert!(call.cli_words().is_err(), "cli has no secret to give: {value}");
            let program = Program {
                program: format!("/example/launch/{}", product.name()),
                leading: vec![],
            };
            let line = argv(&words, &program, &folders, true);
            assert!(line.iter().all(|word| !word.contains(KEY)), "{line:?}");
            let command = command_for(&words, &program, &folders, true);
            assert!(command.get_envs().all(|(name, value)| {
                !name.to_string_lossy().contains(KEY)
                    && value.is_none_or(|value| !value.to_string_lossy().contains(KEY))
            }));
            assert_eq!(call.needs(), Some("0.37.0"));
        }
        // An own app's Client ID and port without its secret run through `cli`, as any start does.
        let plain: Call = serde_json::from_value(serde_json::json!({
            "kind": "signInStart", "channel": "slack", "account": "acme/slack", "again": false,
            "clientId": "1234567890.1234567890", "port": 51234
        }))
        .expect("a call");
        assert!(!plain.takes_channel_secret());
        assert_eq!(
            plain.cli_words().expect("words").words.join(" "),
            "workspace add acme/slack --start --no-browser --client-id 1234567890.1234567890 --port 51234"
        );
    }

    /// Nothing the window sends reaches the words unchecked: a Client ID that is not digits, a dot, digits; a port below
    /// 1024 or past 65535; a domain that is not one; an own app's anything on a mailbox; a Client ID when signing in
    /// again, or without its port; and any field beside the call's own.
    #[test]
    fn a_channel_secrets_call_refuses_bad_input() {
        for value in [
            serde_json::json!({ "kind": "signInStart", "channel": "slack", "account": "acme/slack", "again": false, "clientId": "abc", "port": 51234 }),
            serde_json::json!({ "kind": "signInStart", "channel": "slack", "account": "acme/slack", "again": false, "clientId": "1.2.3", "port": 51234 }),
            serde_json::json!({ "kind": "signInStart", "channel": "slack", "account": "acme/slack", "again": false, "clientId": "--all", "port": 51234 }),
            serde_json::json!({ "kind": "signInStart", "channel": "slack", "account": "acme/slack", "again": false, "port": 80 }),
            serde_json::json!({ "kind": "signInStart", "channel": "slack", "account": "acme/slack", "again": false, "port": 70000 }),
            serde_json::json!({ "kind": "signInStart", "channel": "slack", "account": "acme/slack", "again": false, "port": "51234" }),
            serde_json::json!({ "kind": "signInStart", "channel": "slack", "account": "acme/slack", "again": false, "clientSecret": "yes" }),
            serde_json::json!({ "kind": "signInStart", "channel": "slack", "account": "acme/slack", "again": false, "secret": KEY }),
            serde_json::json!({ "kind": "resendAccountAdd", "account": "../resend" }),
            serde_json::json!({ "kind": "resendAccountAdd", "account": "acme/resend", "domain": "EXAMPLE.com" }),
            serde_json::json!({ "kind": "resendAccountAdd", "account": "acme/resend", "domain": "example" }),
            serde_json::json!({ "kind": "resendAccountAdd", "account": "acme/resend", "domain": "a..example" }),
            serde_json::json!({ "kind": "resendAccountAdd", "account": "acme/resend", "domain": "--json" }),
            serde_json::json!({ "kind": "resendAccountAdd", "account": "acme/resend", "mode": "admin" }),
            serde_json::json!({ "kind": "resendAccountAdd", "account": "acme/resend", "send": "always" }),
            serde_json::json!({ "kind": "resendAccountAdd", "account": "acme/resend", "key": KEY }),
        ] {
            assert!(
                serde_json::from_value::<Call>(value.clone()).is_err(),
                "{value} was taken"
            );
        }
        for value in [
            serde_json::json!({ "kind": "signInStart", "channel": "gmail", "account": "acme/gmail", "again": false, "clientSecret": true }),
            serde_json::json!({ "kind": "signInStart", "channel": "gmail", "account": "acme/gmail", "again": false, "port": 51234 }),
            serde_json::json!({ "kind": "signInStart", "channel": "slack", "account": "acme/slack", "again": true, "clientId": "1234567890.1234567890", "port": 51234 }),
            serde_json::json!({ "kind": "signInStart", "channel": "slack", "account": "acme/slack", "again": false, "clientId": "1234567890.1234567890" }),
        ] {
            let call: Call = serde_json::from_value(value.clone()).expect("a call");
            assert!(call.words().is_err(), "{value} built words");
        }
    }

    /// A secret goes on stdin only from a Mac, only with a call that reads one, and an add the app prepared is approved
    /// only for the approval the app recorded for it, once: each refusal runs nothing.
    #[test]
    fn a_channel_secret_runs_only_where_and_for_what_it_may() {
        use crate::allowlist::ID;
        use crate::terminal::Prepared;
        let call =
            |value: serde_json::Value| -> Call { serde_json::from_value(value).expect("a call") };
        let key = || ProviderKey::new(KEY.into()).expect("a key");
        let never = |_: &crate::allowlist::Words, _: &[u8]| -> CliResult { panic!("ran") };
        let add = call(serde_json::json!({ "kind": "resendAccountAdd", "account": "acme/resend" }));
        let prepared = Prepared::default();
        let held = HeldKeys::default();
        let now = Instant::now();
        for platform in [Platform::Windows, Platform::Linux] {
            assert!(
                channel_secret(&prepared, &held, &add, Some(key()), platform, now, never).is_err()
            );
        }
        let other = call(serde_json::json!({ "kind": "approvalsPending" }));
        assert!(channel_secret(
            &prepared,
            &held,
            &other,
            Some(key()),
            Platform::MacOs,
            now,
            never
        )
        .is_err());
        // The first add runs, with the key on stdin; core answers that it waits for the person's approval.
        let waiting = channel_secret(
            &prepared,
            &held,
            &add,
            Some(key()),
            Platform::MacOs,
            now,
            |words, input| {
                assert_eq!(words.words.join(" "), "account add acme/resend --key-stdin");
                assert_eq!(input, KEY.as_bytes());
                CliResult::ApprovalPending {
                    approval_id: ID.into(),
                    preview: "ADD acme/resend".into(),
                    expires_at: None,
                    profile: None,
                    label: None,
                }
            },
        )
        .expect("ran");
        // An approval the app did not record for this add opens nothing.
        let approved = call(
            serde_json::json!({ "kind": "resendAccountAdd", "account": "acme/resend", "appApproval": ID }),
        );
        assert!(channel_secret(
            &prepared,
            &held,
            &approved,
            Some(key()),
            Platform::MacOs,
            now,
            never
        )
        .is_err());
        prepared.record(&add, &waiting);
        let other_add = call(
            serde_json::json!({ "kind": "resendAccountAdd", "account": "acme/resend", "mode": "send", "appApproval": ID }),
        );
        assert!(channel_secret(
            &prepared,
            &held,
            &other_add,
            Some(key()),
            Platform::MacOs,
            now,
            never
        )
        .is_err());
        let done = channel_secret(
            &prepared,
            &held,
            &approved,
            Some(key()),
            Platform::MacOs,
            now,
            |words, input| {
                assert!(words
                    .words
                    .ends_with(&["--app-approval".to_string(), ID.to_string()]));
                assert_eq!(input, KEY.as_bytes());
                CliResult::Ok {
                    exit: 0,
                    data: serde_json::json!({ "name": "acme/resend" }),
                }
            },
        )
        .expect("ran");
        assert!(matches!(done, CliResult::Ok { exit: 0, .. }));
        // Taken once.
        assert!(channel_secret(
            &prepared,
            &held,
            &approved,
            Some(key()),
            Platform::MacOs,
            now,
            never
        )
        .is_err());
        assert!(!held.holds(ID), "a key typed again leaves none held");
    }

    /// The owner's decision (2026-11-16): the Resend key is asked once. The add that comes back waiting leaves its key in
    /// Rust, bound to that approval; Approve comes with no key, and the key reaches the approve run on stdin, once.
    #[test]
    fn a_key_held_for_its_approval_reaches_the_approve_run_on_stdin_once() {
        use crate::allowlist::ID;
        let call =
            |value: serde_json::Value| -> Call { serde_json::from_value(value).expect("a call") };
        let never = |_: &crate::allowlist::Words, _: &[u8]| -> CliResult { panic!("ran") };
        let add = call(serde_json::json!({ "kind": "resendAccountAdd", "account": "acme/resend" }));
        let approved = call(
            serde_json::json!({ "kind": "resendAccountAdd", "account": "acme/resend", "appApproval": ID }),
        );
        let prepared = Prepared::default();
        let held = HeldKeys::default();
        let now = Instant::now();
        let pending = || CliResult::ApprovalPending {
            approval_id: ID.into(),
            preview: "ADD acme/resend".into(),
            expires_at: None,
            profile: None,
            label: None,
        };
        let waiting = channel_secret(
            &prepared,
            &held,
            &add,
            Some(key(SENTINEL)),
            Platform::MacOs,
            now,
            |_, input| {
                assert_eq!(input, SENTINEL.as_bytes());
                pending()
            },
        )
        .expect("ran");
        prepared.record(&add, &waiting);
        assert!(held.holds(ID));
        // What goes back to the window holds no byte of it.
        let to_window = serde_json::to_string(&waiting).expect("json");
        assert!(!to_window.contains(SENTINEL), "{to_window}");
        assert!(!format!("{held:?}").contains(SENTINEL));
        // Another add's answer, or the same approval for another change, takes nothing.
        let other = call(
            serde_json::json!({ "kind": "resendAccountAdd", "account": "acme/resend", "mode": "send", "appApproval": ID }),
        );
        assert!(
            channel_secret(&prepared, &held, &other, None, Platform::MacOs, now, never).is_err()
        );
        assert!(held.holds(ID), "a refused answer leaves it held");
        let mut reached = Vec::new();
        let done = channel_secret(
            &prepared,
            &held,
            &approved,
            None,
            Platform::MacOs,
            now,
            |words, input| {
                assert!(words
                    .words
                    .ends_with(&["--app-approval".to_string(), ID.to_string()]));
                assert!(words.words.iter().all(|word| !word.contains(SENTINEL)));
                reached.extend_from_slice(input);
                CliResult::Ok {
                    exit: 0,
                    data: serde_json::json!({ "name": "acme/resend" }),
                }
            },
        )
        .expect("ran");
        assert_eq!(reached, SENTINEL.as_bytes(), "the held key, on stdin");
        assert!(!serde_json::to_string(&done)
            .expect("json")
            .contains(SENTINEL));
        // Gone once answered: a second answer has nothing to take, and runs nothing.
        assert!(!held.holds(ID));
        assert!(channel_secret(
            &prepared,
            &held,
            &approved,
            None,
            Platform::MacOs,
            now,
            never
        )
        .is_err());
    }

    /// Held only until the approval is answered — whatever it came to — revoked, or ten minutes pass, whichever is first.
    #[test]
    fn a_held_key_goes_when_answered_revoked_or_its_ten_minutes_pass() {
        use crate::allowlist::ID;
        let call =
            |value: serde_json::Value| -> Call { serde_json::from_value(value).expect("a call") };
        let add = call(serde_json::json!({ "kind": "resendAccountAdd", "account": "acme/resend" }));
        let approved = call(
            serde_json::json!({ "kind": "resendAccountAdd", "account": "acme/resend", "appApproval": ID }),
        );
        let pending = CliResult::ApprovalPending {
            approval_id: ID.into(),
            preview: "ADD acme/resend".into(),
            expires_at: None,
            profile: None,
            label: None,
        };
        let now = Instant::now();

        // Revoked: `revoke_preview` forgets it.
        let held = HeldKeys::default();
        assert!(held.hold(&add, &pending, key(SENTINEL), now));
        held.forget(ID);
        assert!(!held.holds(ID));
        assert!(held.take(ID, &add, now).is_none());

        // Ten minutes: taken no more, and a purge drops it whether or not anything asks.
        let held = HeldKeys::default();
        assert!(held.hold(&add, &pending, key(SENTINEL), now));
        assert!(held.take(ID, &add, now + HELD_KEY_LIFE).is_none());
        let held = HeldKeys::default();
        assert!(held.hold(&add, &pending, key(SENTINEL), now));
        held.purge(now + HELD_KEY_LIFE - Duration::from_secs(1));
        assert!(held.holds(ID), "within its life it stays");
        held.purge(now + HELD_KEY_LIFE);
        assert!(!held.holds(ID));

        // Answered, and refused by core: gone all the same; the person types it again.
        let prepared = Prepared::default();
        let held = HeldKeys::default();
        assert!(held.hold(&add, &pending, key(SENTINEL), now));
        prepared.record(&add, &pending);
        let refused = channel_secret(
            &prepared,
            &held,
            &approved,
            None,
            Platform::MacOs,
            now,
            |_, _| CliResult::Failed {
                exit: 10,
                code: "APPROVAL_REQUIRED".into(),
                message: "not attested".into(),
                hint: None,
            },
        )
        .expect("ran");
        assert!(matches!(refused, CliResult::Failed { .. }));
        assert!(!held.holds(ID));

        // Only a prepared change that came back waiting holds one: an answer, or anything else, holds none.
        let held = HeldKeys::default();
        assert!(!held.hold(&approved, &pending, key(SENTINEL), now));
        assert!(!held.hold(
            &add,
            &CliResult::Ok {
                exit: 0,
                data: serde_json::json!({})
            },
            key(SENTINEL),
            now
        ));
        assert!(!held.holds(ID));

        // A bounded count: the oldest goes first.
        let held = HeldKeys::default();
        for index in 0..(HELD_KEYS_KEPT + 1) {
            let id = format!("ap_{:0>26}", index);
            let waiting = CliResult::ApprovalPending {
                approval_id: id,
                preview: "p".into(),
                expires_at: None,
                profile: None,
                label: None,
            };
            assert!(held.hold(&add, &waiting, key(SENTINEL), now));
        }
        assert!(!held.holds(&format!("ap_{:0>26}", 0)));
        assert!(held.holds(&format!("ap_{:0>26}", HELD_KEYS_KEPT)));
    }

    /// A key is one line of 1 to 4096 characters with no spaces; anything else is refused, and the refusal never
    /// repeats it. Its `Debug` hides it.
    #[test]
    fn a_key_is_checked_and_never_shown() {
        let key = ProviderKey::new(KEY.into()).expect("a key");
        assert_eq!(key.as_bytes(), KEY.as_bytes());
        assert_eq!(format!("{key:?}"), "ProviderKey(hidden)");
        for bad in [
            String::new(),
            "fake key".into(),
            "fake-key\n".into(),
            "fake-key\r".into(),
            "\tfake-key".into(),
            "fake-\u{202e}key".into(),
            "fake-\u{200b}key".into(),
            "k".repeat(KEY_LIMIT + 1),
        ] {
            let refusal = ProviderKey::new(bad.clone()).expect_err("refused");
            assert!(!refusal.contains("fake"), "{refusal}");
        }
        assert!(ProviderKey::new("k".repeat(KEY_LIMIT)).is_ok());
        let parsed: Result<ProviderKey, _> = serde_json::from_value(serde_json::json!("fake key"));
        let message = parsed.expect_err("refused").to_string();
        assert!(!message.contains("fake"), "{message}");
    }

    /// End to end, through a launcher of its own: the key reaches the events CLI on stdin, ended by one newline, and
    /// its argv is the provider, `--json` and the pins.
    #[cfg(unix)]
    #[test]
    fn the_launcher_gets_the_key_on_stdin_only() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().expect("a folder");
        let launch = dir.path().join("launch");
        std::fs::create_dir_all(&launch).expect("launch");
        let launcher = launch.join("events-daemon");
        std::fs::write(
            &launcher,
            "#!/bin/sh\nhere=$(dirname \"$0\")\nprintf '%s\\n' \"$@\" > \"$here/argv\"\nenv > \"$here/env\"\ncat > \"$here/stdin\"\nprintf '{\"provider\":\"openrouter\",\"hasKey\":true,\"judges\":0}\\n'\n",
        )
        .expect("a launcher");
        std::fs::set_permissions(&launcher, std::fs::Permissions::from_mode(0o755))
            .expect("executable");
        let data = dir.path().to_string_lossy().into_owned();
        let ctx = RunContext {
            folders: folders(&data),
            platform: Platform::current(),
            node: None,
        };
        let result = set(
            KeyProvider::Openrouter,
            ProviderKey::new(KEY.into()).expect("a key"),
            &ctx,
        );
        assert_eq!(
            result,
            CliResult::Ok {
                exit: 0,
                data: serde_json::json!({ "provider": "openrouter", "hasKey": true, "judges": 0 })
            }
        );
        let stdin = std::fs::read_to_string(launch.join("stdin")).expect("stdin");
        assert_eq!(stdin, format!("{KEY}\n"));
        let argv = std::fs::read_to_string(launch.join("argv")).expect("argv");
        let mut expected = vec![
            "provider".to_string(),
            "key".into(),
            "set".into(),
            "openrouter".into(),
            "--json".into(),
        ];
        expected.extend(ctx.folders.pins());
        assert_eq!(argv.lines().collect::<Vec<_>>(), expected);
        assert!(!argv.contains(KEY));
        let env = std::fs::read_to_string(launch.join("env")).expect("env");
        assert!(!env.contains(KEY));
    }
}
