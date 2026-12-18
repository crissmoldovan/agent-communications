//! A channel put on this Mac from Add an account (board `add-account.html`, `#kind-missing` to `#resend-after`): core's
//! `channel install <channel>`, which puts that channel's verified runtime and its launcher here and registers it with
//! no app. It fetches code from npm and puts a program on the person's machine, so it is a change, every time:
//!
//! 1. `channelInstall` without `appApproval` comes back waiting, with core's preview — the release verified first — and
//!    is recorded for that very channel (`terminal::Prepared`).
//! 2. The person presses Approve and install on the J2 card. On a Mac, Rust asks macOS for the device's owner first
//!    (`app_approvals::guard`, the same `OwnerCheck` as DA18's), with words built here from the closed channel alone
//!    (`install_reason`), never from the window; declined, or with no way to ask, nothing runs.
//! 3. Only then do the same words go again with `--app-approval <id>`, only for the approval the app prepared for that
//!    channel, once (`connections::run_app_approval`); core checks the app itself started it (`desktopAppOrigin`) before
//!    it fetches anything, and verifies the release again. Off a Mac core refuses the app as unattested, and the card
//!    offers Approve in Terminal.
//!
//! Afterwards the window reads `installation` again: the channel's launcher there is what says it is on this Mac. Every
//! word is closed: the channel is one of three, and the approval an id of its grammar.

use crate::allowlist::{ApprovalId, Call, Shape, UpdateLevel, Words};
use crate::launchers::Product;
use serde::{Deserialize, Serialize};
use std::time::Duration;

/// The first core with `channel install` (0.37.0): an older one offers no channel that is not on this Mac.
pub const CHANNEL_INSTALL_VERSION: &str = "0.37.0";

/// Preparing reads the release's document and verifies its provenance before the preview, as `mcpInstall` does.
const PREPARE_TIMEOUT: Duration = Duration::from_secs(90);

/// Approved, it fetches the runtime from npm and checks it is the tarball that verified.
const INSTALL_TIMEOUT: Duration = Duration::from_secs(300);

/// A channel Add an account offers to put on this Mac. Closed: core declares more, and the app offers these three.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum InstallChannel {
    Gmail,
    Slack,
    Resend,
}

impl InstallChannel {
    /// The channel as core names it.
    pub fn word(self) -> &'static str {
        match self {
            InstallChannel::Gmail => "gmail",
            InstallChannel::Slack => "slack",
            InstallChannel::Resend => "resend",
        }
    }

    /// The channel as a person reads it.
    pub fn name(self) -> &'static str {
        match self {
            InstallChannel::Gmail => "Gmail",
            InstallChannel::Slack => "Slack",
            InstallChannel::Resend => "Resend",
        }
    }
}

impl Call {
    /// `channel install <channel> [--app-approval <id>]`, core's; None for every other call.
    pub fn channel_install_words(&self) -> Option<Words> {
        let Call::ChannelInstall {
            channel,
            app_approval,
        } = self
        else {
            return None;
        };
        let mut words = vec![
            "channel".to_string(),
            "install".to_string(),
            channel.word().to_string(),
        ];
        if let Some(id) = app_approval {
            words.extend(["--app-approval".to_string(), id.as_str().to_string()]);
        }
        Some(Words {
            product: Product::Core,
            words,
            shape: Shape::Envelope,
            pins: true,
            quiet_updates: true,
            timeout: if app_approval.is_some() {
                INSTALL_TIMEOUT
            } else {
                PREPARE_TIMEOUT
            },
        })
    }

    /// Whether this is an install prepared here, without the app's approval: it comes back waiting for the person.
    pub fn prepares_channel_install(&self) -> bool {
        matches!(
            self,
            Call::ChannelInstall {
                app_approval: None,
                ..
            }
        )
    }

    /// An install the person approved in the app, and the change it answers: the same channel, without it.
    pub fn answers_channel_install(&self) -> Option<(&ApprovalId, Call)> {
        match self {
            Call::ChannelInstall {
                channel,
                app_approval: Some(id),
            } => Some((
                id,
                Call::ChannelInstall {
                    channel: *channel,
                    app_approval: None,
                },
            )),
            _ => None,
        }
    }

    /// The words macOS shows before the person's approval in the app runs one of the changes that put code on this Mac
    /// or let it start: a channel installed, a server added to an app (`mcpInstallApproved`), an update, or a change to
    /// how updates come (`update*Approved`). Built from the call's closed words alone, never from the window or core's
    /// preview. None for every other call, and for one that carries no approval, which only prepares.
    pub fn install_reason(&self) -> Option<String> {
        Some(match self {
            Call::ChannelInstall {
                channel,
                app_approval: Some(_),
            } => format!("install {} on this Mac", channel.name()),
            Call::McpInstallApproved { client, server, .. } => {
                format!("add {} to {}", listed(&server.names()), client.name())
            }
            Call::UpdateApproved {
                no_backup: false, ..
            } => "update Agent Comms to its latest release".into(),
            Call::UpdateApproved {
                no_backup: true, ..
            } => "update Agent Comms to its latest release with no backup first".into(),
            Call::UpdateLevelApproved { level, .. } => match level {
                UpdateLevel::Auto => "let Agent Comms update itself",
                UpdateLevel::Every14Days => "have Agent Comms update every 14 days",
                UpdateLevel::Never => "stop Agent Comms updating",
            }
            .into(),
            Call::UpdateRollbackApproved { .. } => {
                "switch Agent Comms back to its release before".into()
            }
            Call::UpdateBackgroundJobApproved { .. } => {
                "turn on Agent Comms' background updates".into()
            }
            _ => return None,
        })
    }
}

/// Names as a person reads a list of them: `a`, `a and b`, `a, b and c`.
fn listed(names: &[&str]) -> String {
    match names {
        [] => String::new(),
        [one] => (*one).to_string(),
        [rest @ .., last] => format!("{} and {last}", rest.join(", ")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::allowlist::ID;
    use crate::app_approvals::{guard, OwnerCheck, Presence, Shown};
    use crate::connections::run_app_approval;
    use crate::ipc::CliResult;
    use crate::paths::Platform;
    use crate::terminal::Prepared;
    use serde_json::{json, Value};
    use std::sync::Mutex;

    fn call(value: Value) -> Call {
        serde_json::from_value(value.clone()).unwrap_or_else(|error| panic!("{value}: {error}"))
    }

    fn waiting() -> CliResult {
        CliResult::ApprovalPending {
            approval_id: ID.to_string(),
            preview: "Install Resend on this machine".into(),
            expires_at: None,
            profile: None,
            label: None,
        }
    }

    fn applied() -> CliResult {
        CliResult::Ok {
            exit: 0,
            data: json!({ "channel": "resend" }),
        }
    }

    /// macOS's answer, and the words it was asked with.
    struct Owner {
        answer: fn() -> Presence,
        asked: Mutex<Vec<String>>,
    }

    impl Owner {
        fn new(answer: fn() -> Presence) -> Self {
            Owner {
                answer,
                asked: Mutex::new(Vec::new()),
            }
        }
        fn asked(&self) -> Vec<String> {
            self.asked.lock().expect("lock").clone()
        }
    }

    impl OwnerCheck for Owner {
        fn confirm(&self, reason: &str) -> Presence {
            self.asked.lock().expect("lock").push(reason.to_string());
            (self.answer)()
        }
    }

    #[test]
    fn an_install_is_cores_own_words_for_one_of_three_channels_and_needs_the_first_core_with_it() {
        for (value, words, prepares, timeout) in [
            (
                json!({ "kind": "channelInstall", "channel": "resend" }),
                vec!["channel", "install", "resend"],
                true,
                90,
            ),
            (
                json!({ "kind": "channelInstall", "channel": "gmail" }),
                vec!["channel", "install", "gmail"],
                true,
                90,
            ),
            (
                json!({ "kind": "channelInstall", "channel": "slack", "appApproval": ID }),
                vec!["channel", "install", "slack", "--app-approval", ID],
                false,
                300,
            ),
        ] {
            let parsed = call(value.clone());
            let built = parsed.words().expect("words");
            assert_eq!(built.product, Product::Core, "{value}");
            assert_eq!(built.words, words, "{value}");
            assert_eq!(built.shape, Shape::Envelope, "{value}");
            assert!(built.pins, "{value}");
            assert_eq!(built.timeout, Duration::from_secs(timeout), "{value}");
            assert_eq!(parsed.prepares_change(), prepares, "{value}");
            assert_eq!(parsed.needs(), Some(CHANNEL_INSTALL_VERSION), "{value}");
            assert_eq!(serde_json::to_value(&parsed).expect("json"), value);
        }
        for value in [
            json!({ "kind": "channelInstall" }),
            json!({ "kind": "channelInstall", "channel": "core" }),
            json!({ "kind": "channelInstall", "channel": "whatsapp" }),
            json!({ "kind": "channelInstall", "channel": "events-daemon" }),
            json!({ "kind": "channelInstall", "channel": "Resend" }),
            json!({ "kind": "channelInstall", "channel": "resend --force" }),
            json!({ "kind": "channelInstall", "channel": ["resend"] }),
            json!({ "kind": "channelInstall", "channel": "resend", "appApproval": "nope" }),
            json!({ "kind": "channelInstall", "channel": "resend", "appApproval": "--json" }),
            json!({ "kind": "channelInstall", "channel": "resend", "approval": ID }),
            json!({ "kind": "channelInstall", "channel": "resend", "args": ["--force"] }),
            json!({ "kind": "channelInstall", "channel": "resend", "version": "0.36.0" }),
        ] {
            assert!(
                serde_json::from_value::<Call>(value.clone()).is_err(),
                "{value} should be refused"
            );
        }
    }

    #[test]
    fn the_apps_approval_answers_only_the_channel_the_app_prepared_once() {
        let prepared = Prepared::default();
        prepared.record(
            &call(json!({ "kind": "channelInstall", "channel": "resend" })),
            &waiting(),
        );
        // Another channel, with the same approval: refused before anything runs.
        let other =
            call(json!({ "kind": "channelInstall", "channel": "gmail", "appApproval": ID }));
        assert!(run_app_approval(&prepared, &other, || panic!("not this one")).is_err());
        let answer =
            call(json!({ "kind": "channelInstall", "channel": "resend", "appApproval": ID }));
        // Not applied: the record is kept, so Cancel can still revoke it.
        let refused = CliResult::Failed {
            exit: 10,
            code: "APPROVAL_REQUIRED".into(),
            message: "nothing attests the app".into(),
            hint: None,
        };
        assert!(matches!(
            run_app_approval(&prepared, &answer, || refused.clone()),
            Ok(CliResult::Failed { .. })
        ));
        assert!(matches!(
            run_app_approval(&prepared, &answer, applied),
            Ok(CliResult::Ok { .. })
        ));
        assert!(run_app_approval(&prepared, &answer, || panic!("taken once")).is_err());
        // An answer that was never prepared: nothing recorded, nothing runs.
        let fresh = Prepared::default();
        assert!(run_app_approval(&fresh, &answer, || panic!("never prepared")).is_err());
        // Only an install without the approval is recorded as one the app prepared.
        fresh.record(&answer, &waiting());
        assert!(
            run_app_approval(&fresh, &answer, || panic!("an answer is no preparation")).is_err()
        );
    }

    /// Each change that puts code on this Mac or lets it start, as the app prepares it, the call that answers it in the
    /// app, and the words macOS shows: Rust's own, from the call's closed words.
    fn owner_checked() -> Vec<(Value, Value, &'static str)> {
        vec![
            (
                json!({ "kind": "channelInstall", "channel": "resend" }),
                json!({ "kind": "channelInstall", "channel": "resend", "appApproval": ID }),
                "install Resend on this Mac",
            ),
            (
                json!({ "kind": "mcpInstall", "client": "claude-code", "server": "core" }),
                json!({ "kind": "mcpInstallApproved", "client": "claude-code", "server": "core", "approvalId": ID }),
                "add Agent Comms to Claude Code",
            ),
            (
                json!({ "kind": "mcpInstall", "client": "codex", "server": ["core", "gmail", "events"] }),
                json!({ "kind": "mcpInstallApproved", "client": "codex", "server": ["core", "gmail", "events"], "approvalId": ID }),
                "add Agent Comms, Gmail and the event service to Codex",
            ),
            (
                json!({ "kind": "update" }),
                json!({ "kind": "updateApproved", "approvalId": ID }),
                "update Agent Comms to its latest release",
            ),
            (
                json!({ "kind": "update", "noBackup": true }),
                json!({ "kind": "updateApproved", "approvalId": ID, "noBackup": true }),
                "update Agent Comms to its latest release with no backup first",
            ),
            (
                json!({ "kind": "updateLevel", "level": "never" }),
                json!({ "kind": "updateLevelApproved", "level": "never", "approvalId": ID }),
                "stop Agent Comms updating",
            ),
            (
                json!({ "kind": "updateLevel", "level": "every-14-days" }),
                json!({ "kind": "updateLevelApproved", "level": "every-14-days", "approvalId": ID }),
                "have Agent Comms update every 14 days",
            ),
            (
                json!({ "kind": "updateLevel", "level": "auto" }),
                json!({ "kind": "updateLevelApproved", "level": "auto", "approvalId": ID }),
                "let Agent Comms update itself",
            ),
            (
                json!({ "kind": "updateRollback" }),
                json!({ "kind": "updateRollbackApproved", "approvalId": ID }),
                "switch Agent Comms back to its release before",
            ),
            (
                json!({ "kind": "updateBackgroundJob", "on": true }),
                json!({ "kind": "updateBackgroundJobApproved", "approvalId": ID }),
                "turn on Agent Comms' background updates",
            ),
        ]
    }

    #[test]
    fn on_a_mac_an_approved_install_or_update_runs_only_as_a_set_for_the_apps_own_approval_after_macos_confirms_the_owner(
    ) {
        let shown = Shown::default();
        let no_answer =
            |_: &Words, _: &[u8]| -> CliResult { panic!("no approval's answer runs here") };
        for (prepare, answer, said) in owner_checked() {
            let (prepare, answer) = (call(prepare), call(answer));
            assert!(prepare.prepares_change(), "{prepare:?}");
            assert_eq!(answer.install_reason().as_deref(), Some(said));

            // An approval the app did not prepare for this very change: refused, and macOS is never asked.
            let never_asked =
                Owner::new(|| panic!("asked for an approval the app did not prepare"));
            let empty = Prepared::default();
            assert!(guard(
                &shown,
                &empty,
                &never_asked,
                &answer,
                Platform::MacOs,
                || panic!("ran an approval the app did not prepare"),
                no_answer,
            )
            .is_err());
            let other = Prepared::default();
            other.record(
                &call(json!({ "kind": "channelInstall", "channel": "gmail" })),
                &waiting(),
            );
            if !matches!(
                answer,
                Call::ChannelInstall {
                    channel: InstallChannel::Gmail,
                    ..
                }
            ) {
                assert!(guard(
                    &shown,
                    &other,
                    &never_asked,
                    &answer,
                    Platform::MacOs,
                    || panic!("ran an approval prepared for another change"),
                    no_answer,
                )
                .is_err());
            }

            let prepared = Prepared::default();
            prepared.record(&prepare, &waiting());
            // Alone, on a Mac, the answer is refused and asks nothing: it is answered only as a set, behind one prompt
            // (security review of the set call).
            let never_asked = Owner::new(|| panic!("asked for an answer alone"));
            assert!(guard(
                &shown,
                &prepared,
                &never_asked,
                &answer,
                Platform::MacOs,
                || panic!("ran an answer alone on a Mac"),
                no_answer,
            )
            .is_err());
            let set = call(json!({ "kind": "approvalSetAnswer", "answers": [answer.clone()] }));
            // Declined, or no way to ask: nothing runs, the card says so, and the approval still waits for another try.
            for (answer_of, code) in [
                (
                    (|| Presence::Declined) as fn() -> Presence,
                    "APP_NOT_CONFIRMED",
                ),
                (
                    (|| Presence::Unavailable("no passcode".into())) as fn() -> Presence,
                    "APP_OWNER_UNAVAILABLE",
                ),
            ] {
                let owner = Owner::new(answer_of);
                let result =
                    crate::approval_set::answer(&prepared, &owner, &set, Platform::MacOs, |_| {
                        panic!("ran without the owner")
                    })
                    .expect("result");
                match result {
                    CliResult::Failed { code: got, .. } => assert_eq!(got, code),
                    other => panic!("{other:?}"),
                }
                assert_eq!(
                    owner.asked(),
                    ["apply 1 change: install Resend on this machine"]
                );
                let (id, answered) = answer.answers_app_approval().expect("an answer");
                assert!(prepared.holds(id, &answered), "{answer:?}: still waiting");
            }

            // Confirmed: macOS was asked in core's words, then the approval is taken and the change runs, once.
            let owner = Owner::new(|| Presence::Confirmed);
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
                ["apply 1 change: install Resend on this machine"]
            );
            let (id, answered) = answer.answers_app_approval().expect("an answer");
            assert!(!prepared.holds(id, &answered), "taken once");

            // Preparing asks nobody: it only comes back with its preview.
            let owner = Owner::new(|| panic!("preparing asked macOS"));
            let result = guard(
                &shown,
                &prepared,
                &owner,
                &prepare,
                Platform::MacOs,
                || Ok(waiting()),
                no_answer,
            )
            .expect("result");
            assert!(matches!(result, CliResult::ApprovalPending { .. }));

            // Off a Mac nothing asks macOS: core refuses the app as unattested, and the card offers the terminal.
            let owner = Owner::new(|| panic!("asked off a Mac"));
            for platform in [Platform::Windows, Platform::Linux] {
                let result = guard(
                    &shown,
                    &prepared,
                    &owner,
                    &answer,
                    platform,
                    || Ok(applied()),
                    no_answer,
                )
                .expect("result");
                assert!(matches!(result, CliResult::Ok { .. }));
            }
        }
    }

    #[test]
    fn the_words_macos_shows_come_from_the_closed_channel_alone() {
        for (channel, said) in [
            ("gmail", "install Gmail on this Mac"),
            ("slack", "install Slack on this Mac"),
            ("resend", "install Resend on this Mac"),
        ] {
            let answer =
                call(json!({ "kind": "channelInstall", "channel": channel, "appApproval": ID }));
            assert_eq!(answer.install_reason().as_deref(), Some(said));
        }
        assert_eq!(
            call(json!({ "kind": "channelInstall", "channel": "resend" })).install_reason(),
            None
        );
        assert_eq!(
            call(
                json!({ "kind": "tenantMove", "account": "jo", "word": "acme", "appApproval": ID })
            )
            .install_reason(),
            None
        );
        // Preparing asks nobody, whichever change it prepares.
        for (prepare, _, _) in owner_checked() {
            assert_eq!(call(prepare.clone()).install_reason(), None, "{prepare}");
        }
        // Every app a server is added to is named as a person reads it, never by a word the window chose.
        for (client, name) in [
            ("claude-code", "Claude Code"),
            ("claude-desktop", "Claude Desktop"),
            ("codex", "Codex"),
            ("cursor", "Cursor"),
            ("gemini", "Gemini"),
            ("vscode", "VS Code"),
        ] {
            let answer = call(
                json!({ "kind": "mcpInstallApproved", "client": client, "server": ["gmail", "slack"], "approvalId": ID }),
            );
            assert_eq!(
                answer.install_reason(),
                Some(format!("add Gmail and Slack to {name}"))
            );
        }
    }
}
