//! Backups in Settings › Updates (0.37.0, design 2026-11-20-backups-before-updates §4–§5): core's `backup list`, `backup
//! create --reason <words>` and `backup restore <id>`, the person's own commands, from the app.
//!
//! - **The person's alone.** Core refuses each inside an MCP server's process and under an agent's marker, and no MCP
//!   tool reaches them. A restore takes the person's own origin as well (`assertPersonOrigin`): no terminal here, so
//!   core checks that the Agent Comms app started it — codesign verifies the running parent, by its pid, the launcher
//!   having `exec`ed Node. Nothing the window sends says so: the app's words carry no flag for it.
//! - **Data only.** The app restores the default way: the state folder's data and Search. `--settings`,
//!   `--strictest` and `--replace-before-restore` stay at the terminal; no call here builds them.
//! - **Closed arguments.** A backup's name is one of the rotation's (`<UTC time>-<from>[-to-<to>]`) or `before-restore`,
//!   the slot a restore keeps; a copy a crash set aside (`.slot-next-…`) is restored at the terminal. A reason is one line
//!   of the person's words, as core keeps it (`backupReason`): at most 120 characters, no control or format character,
//!   never starting with `-`.
//! - **Time for a large backup.** Each copies every database whole (`VACUUM INTO`); a restore also takes what is there
//!   aside first, stops the event service and starts it again, and checks the app's origin. A restore cut short by the
//!   app leaves a half-put-back folder for `before-restore` to undo, so its bound is long.

use crate::allowlist::{Call, Shape, Words};
use crate::grammar;
use crate::ipc::AppError;
use crate::launchers::Product;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::sync::LazyLock;
use std::time::Duration;

/// The `before-restore` slot (§2): what was there before the last restore, which restoring undoes.
pub const BEFORE_RESTORE: &str = "before-restore";

/// Reading the backups: each manifest, the slot, and whether Time Machine leaves them out.
const LIST_TIMEOUT: Duration = Duration::from_secs(60);
/// Taking one by hand: core waits up to 3 minutes for another backup or restore to finish, then copies every part.
pub const CREATE_TIMEOUT: Duration = Duration::from_secs(15 * 60);
/// A restore: the app's origin checked (up to a minute for each of codesign's two checks), the lock waited for, what is
/// there kept aside whole, the service stopped, the parts put back and the service started again.
pub const RESTORE_TIMEOUT: Duration = Duration::from_secs(30 * 60);

/// Core's longest reason (`REASON_MAX` in `packages/core/src/backups.ts`).
const REASON_MAX: usize = 120;

/// A backup's name, as core's `ID_PATTERN` has it: its UTC time, the version that made it and, for an update, the one
/// it went to.
static BACKUP_NAME: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^[0-9]{8}T[0-9]{6}Z-[0-9A-Za-z][0-9A-Za-z.+-]{0,100}$").expect("a pattern")
});

/// One of the rotation's backups, or the `before-restore` slot.
pub fn backup_id(value: &str) -> bool {
    grammar::plain(value) && (value == BEFORE_RESTORE || BACKUP_NAME.is_match(value))
}

/// Why a backup was taken, in the person's words: one line, as core keeps it.
pub fn backup_reason(value: &str) -> bool {
    grammar::plain(value)
        && value.trim() == value
        && value.chars().count() <= REASON_MAX
        && !value.contains("  ")
}

macro_rules! backup_word {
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

backup_word!(
    /// A backup's name: one of the rotation's, or `before-restore`.
    BackupId,
    backup_id,
    "a backup's name"
);
backup_word!(
    /// Why a backup was taken by hand, in the person's words.
    BackupReason,
    backup_reason,
    "a reason for a backup"
);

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

impl Call {
    /// Whether the call is one of Backups' (0.37.0).
    pub fn is_backup(&self) -> bool {
        matches!(
            self,
            Call::BackupList {} | Call::BackupCreate { .. } | Call::BackupRestore { .. }
        )
    }

    /// A Backups call's words: core's `backup …`, its timeout, and nothing else. Any other call is refused here.
    pub fn backup_words(&self) -> Result<Words, AppError> {
        Ok(match self {
            Call::BackupList {} => core(literal(&["backup", "list"]), LIST_TIMEOUT),
            Call::BackupCreate { reason } => core(
                literal(&["backup", "create", "--reason", reason.as_str()]),
                CREATE_TIMEOUT,
            ),
            // Data only: the default restore. The person's origin is core's to check, by the app's running code, within
            // a bound far past `APP_APPROVAL_TIMEOUT`.
            Call::BackupRestore { id } => core(
                literal(&["backup", "restore", id.as_str()]),
                RESTORE_TIMEOUT,
            ),
            _ => return Err(AppError::refused("that is not one of Backups' calls")),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::allowlist::{samples, APP_APPROVAL_TIMEOUT, BACKUP_VERSION, ID};
    use crate::app_approvals::{guard, Shown};
    use crate::ipc::CliResult;
    use crate::paths::Platform;
    use crate::terminal::Prepared;
    use serde_json::{json, Value};

    fn call(value: Value) -> Call {
        serde_json::from_value(value.clone()).unwrap_or_else(|error| panic!("{value}: {error}"))
    }

    fn refused(value: Value) {
        assert!(
            serde_json::from_value::<Call>(value.clone()).is_err(),
            "{value} was accepted"
        );
    }

    const NAME: &str = "20261120T081400Z-0.36.2-to-0.37.0";

    /// Each call's words, exactly: core's `backup …`, the four folder pins, the update check quiet, and a bound fit for
    /// a large backup.
    #[test]
    fn each_call_builds_cores_own_words_with_a_bound_for_a_large_backup() {
        for (value, expected, timeout) in [
            (
                json!({ "kind": "backupList" }),
                vec!["backup", "list"],
                Duration::from_secs(60),
            ),
            (
                json!({ "kind": "backupCreate", "reason": "by hand" }),
                vec!["backup", "create", "--reason", "by hand"],
                Duration::from_secs(900),
            ),
            (
                json!({ "kind": "backupRestore", "id": NAME }),
                vec!["backup", "restore", NAME],
                Duration::from_secs(1800),
            ),
            (
                json!({ "kind": "backupRestore", "id": "before-restore" }),
                vec!["backup", "restore", "before-restore"],
                Duration::from_secs(1800),
            ),
        ] {
            let built = call(value.clone()).cli_words().expect("words");
            assert_eq!(built.product, Product::Core, "{value}");
            assert_eq!(built.words, expected, "{value}");
            assert_eq!(built.shape, Shape::Envelope, "{value}");
            assert!(built.pins, "{value}: the four folder pins");
            assert!(built.quiet_updates, "{value}");
            assert_eq!(built.timeout, timeout, "{value}");
            assert!(built.timeout >= Duration::from_secs(60), "{value}: minutes");
            if value["kind"] == "backupRestore" {
                assert!(
                    built.timeout >= APP_APPROVAL_TIMEOUT,
                    "{value}: the origin check"
                );
            }
            assert_eq!(call(value.clone()).needs(), Some(BACKUP_VERSION), "{value}");
            // A call goes back to the JSON it came from.
            assert_eq!(
                serde_json::to_value(call(value.clone())).expect("json"),
                value
            );
        }
    }

    /// A restore from the app is the data-only one: no word of `--settings`, `--strictest` or
    /// `--replace-before-restore` is ever built, whatever the window sends.
    #[test]
    fn a_restore_is_data_only_and_takes_nothing_but_the_backups_name() {
        for extra in [
            json!({ "settings": true }),
            json!({ "strictest": true }),
            json!({ "replaceBeforeRestore": true }),
            json!({ "args": ["--settings"] }),
            json!({ "appApproval": ID }),
        ] {
            let mut value = json!({ "kind": "backupRestore", "id": NAME });
            for (key, field) in extra.as_object().expect("an object") {
                value[key] = field.clone();
            }
            refused(value);
        }
        for (sample, value) in samples() {
            let Ok(words) = sample.cli_words() else {
                continue;
            };
            if words.words.first().map(String::as_str) != Some("backup") {
                continue;
            }
            for never in [
                "--settings",
                "--strictest",
                "--replace-before-restore",
                "--app-approval",
            ] {
                assert!(
                    !words.words.iter().any(|word| word == never),
                    "{value}: {never}"
                );
            }
        }
        // Nothing of Backups prepares a change, answers an approval, or reads stdin.
        for (sample, value) in samples() {
            if !sample.is_backup() {
                continue;
            }
            assert!(!sample.prepares_change(), "{value}");
            assert!(sample.answers_app_approval().is_none(), "{value}");
            assert!(sample.input().is_none(), "{value}");
        }
    }

    /// A backup's name is one of the rotation's or the slot, checked before a word is built: never an option, a path, a
    /// copy a crash set aside, or a name core would not make.
    #[test]
    fn a_backups_name_is_the_rotations_or_the_slot_and_nothing_else() {
        for good in [
            NAME,
            "20261109T174000Z-0.36.1",
            "20261120T101500Z-0.37.0-feat-backup-ui.1",
            "before-restore",
        ] {
            assert!(backup_id(good), "{good}");
            call(json!({ "kind": "backupRestore", "id": good }));
        }
        for bad in [
            "",
            "-x",
            "--settings",
            "before-restore ",
            "Before-restore",
            ".slot-next-0123abcd",
            ".slot-prev-0123abcd",
            ".restore-source-0123abcd",
            ".incomplete-20261120T081400Z",
            "../before-restore",
            "/example/backups/20261120T081400Z-0.37.0",
            "20261120T081400Z",
            "20261120T081400Z-",
            "20261120T081400Z-0.37.0/..",
            "20261120 081400Z-0.37.0",
            "20261120T081400Z-0.37.0\n",
            "20261120T081400Z-0.37.0\u{202e}",
        ] {
            assert!(!backup_id(bad), "{bad:?}");
            refused(json!({ "kind": "backupRestore", "id": bad }));
        }
        let longest = format!("20261120T081400Z-{}", "a".repeat(101));
        assert!(backup_id(&longest), "core's longest");
        let long = format!("20261120T081400Z-{}", "a".repeat(102));
        assert!(!backup_id(&long), "past core's length");
        refused(json!({ "kind": "backupRestore" }));
        refused(json!({ "kind": "backupRestore", "id": 7 }));
    }

    /// A reason is one line of the person's words, as core keeps it: never an option, a line break, a control or
    /// format character, a space at either end, or past 120 characters.
    #[test]
    fn a_reason_is_one_short_line_of_the_persons_words() {
        for good in [
            "by hand",
            "before trying the new judge",
            "Ünïcode ok",
            &"a".repeat(120),
        ] {
            assert!(backup_reason(good), "{good}");
            call(json!({ "kind": "backupCreate", "reason": good }));
        }
        for bad in [
            "",
            " ",
            "-x",
            "--settings",
            " by hand",
            "by hand ",
            "by  hand",
            "by\nhand",
            "by\thand",
            "by\u{200b}hand",
            "by\u{202e}hand",
            "by\u{1b}[31mhand",
            &"a".repeat(121),
        ] {
            assert!(!backup_reason(bad), "{bad:?}");
            refused(json!({ "kind": "backupCreate", "reason": bad }));
        }
        refused(json!({ "kind": "backupCreate" }));
        refused(json!({ "kind": "backupList", "reason": "by hand" }));
        refused(json!({ "kind": "backupCreate", "reason": "by hand", "to": "0.37.1" }));
    }

    /// The person's own: each runs as `cli` runs any call, on a Mac and off it — no approval of the app's is taken or
    /// asked for, and core checks the person's origin itself.
    #[test]
    fn each_runs_as_a_plain_call_and_takes_no_approval() {
        let owner =
            crate::app_approvals::fake::FakeOwner::new(crate::app_approvals::Presence::Confirmed);
        for value in [
            json!({ "kind": "backupList" }),
            json!({ "kind": "backupCreate", "reason": "by hand" }),
            json!({ "kind": "backupRestore", "id": "before-restore" }),
        ] {
            for platform in [Platform::MacOs, Platform::Linux] {
                let mut ran = false;
                let result = guard(
                    &Shown::default(),
                    &Prepared::default(),
                    &owner,
                    &call(value.clone()),
                    platform,
                    || {
                        ran = true;
                        Ok(CliResult::Ok {
                            exit: 0,
                            data: json!({}),
                        })
                    },
                    |_: &Words, _: &[u8]| -> CliResult { panic!("{value}: answered") },
                )
                .expect("ran");
                assert!(ran, "{value}");
                assert!(matches!(result, CliResult::Ok { .. }), "{value}");
            }
        }
        assert!(owner.asked().is_empty(), "nothing asks macOS");
        assert!(Call::UpdateStatus {}.backup_words().is_err());
    }
}
