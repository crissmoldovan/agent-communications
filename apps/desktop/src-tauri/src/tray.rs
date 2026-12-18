//! The tray (desktop design DA2): its icon counts the approvals waiting, and its menu opens the window, pauses update
//! notices for a day, ends every standing approval, checks for an update to the app, and quits — asking first whether
//! to keep the event service running, while one the app started runs (0.27.0 P3).
//!
//! The count is core's `approvals list --state pending`, run through the allow-list once a minute (DA4), and again
//! whenever the window runs it — every 15 seconds while it can be seen, when the tray's own read waits, as it would only
//! start core a second time for the same answer. It shows beside the icon on macOS and Linux, and in the tooltip
//! everywhere: Windows shows no title beside a tray icon (DA15). The local test build says so in both (0.32.0, spec §3.7): its tooltip names
//! Agent Comms Test, and its title starts with `T`.

use crate::allowlist::{Call, PauseDays};
use crate::build_info;
use crate::commands::context;
use crate::event_service::{self, QuitRoute};
use crate::ipc::CliResult;
use crate::launchers::discover;
use crate::runner::run;
use crate::version::at_least;
use crate::{updater, window};
use serde_json::Value;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Emitter, Manager, Wry};

/// The tray's id.
pub const TRAY_ID: &str = "agentcomms-tray";

/// The event that tells the window to read again: each tray action sends it.
pub const DATA_CHANGED: &str = "data-changed";

/// A black `AC` on transparent, 44×44, which macOS draws as a template in the menu bar's own colour.
const ICON: &[u8] = include_bytes!("../icons/tray.png");

/// How often the count is read (DA4, DA14): the tray reads it once the last count, the window's or its own, is this old.
const COUNT_EVERY: Duration = Duration::from_secs(60);
/// How often the tray looks whether its read is due.
const LOOK_EVERY: Duration = Duration::from_secs(15);

/// When the approvals waiting were last counted: by the window's read (`commands::cli`), or by the tray's own. While the
/// window reads them every 15 seconds, a tray read once a minute started core a second time for the same answer — 0.37
/// to 0.66 seconds of CPU each on the owner's busy Mac, at times at the very moment the window's ran (2026-11-16) — so
/// the tray reads only once a minute has passed with no count.
#[derive(Debug, Default)]
pub struct LastCount(Mutex<Option<Instant>>);

impl LastCount {
    /// The approvals have just been counted.
    pub fn counted(&self) {
        *self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(Instant::now());
    }

    /// Whether the tray's read is due at `now`: nothing counted them in the `COUNT_EVERY` before.
    fn due(&self, now: Instant) -> bool {
        let at = *self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        !counted_within(at, now, COUNT_EVERY)
    }
}

/// Whether a count made `at` is less than `within` old at `now`.
fn counted_within(at: Option<Instant>, now: Instant, within: Duration) -> bool {
    at.is_some_and(|at| now.saturating_duration_since(at) < within)
}

/// Shows the count the window read, and notes it, so the tray's own read waits a minute from now.
pub fn set_count_from_window(app: &AppHandle, n: usize) {
    if let Some(last) = app.try_state::<LastCount>() {
        last.counted();
    }
    set_count(app, n);
}

/// What the tray's menu can do: one item each.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TrayAction {
    Open,
    PauseDay,
    StandingOff,
    CheckUpdates,
    Quit,
}

impl TrayAction {
    pub const ALL: [TrayAction; 5] = [
        TrayAction::Open,
        TrayAction::PauseDay,
        TrayAction::StandingOff,
        TrayAction::CheckUpdates,
        TrayAction::Quit,
    ];

    /// The menu item's id.
    pub fn id(self) -> &'static str {
        match self {
            TrayAction::Open => "open",
            TrayAction::PauseDay => "pause-day",
            TrayAction::StandingOff => "standing-off",
            TrayAction::CheckUpdates => "check-updates",
            TrayAction::Quit => "quit",
        }
    }

    /// The menu item's words.
    pub fn label(self) -> &'static str {
        match self {
            TrayAction::Open => "Open",
            TrayAction::PauseDay => "Pause update notices for a day",
            TrayAction::StandingOff => "End every standing approval",
            TrayAction::CheckUpdates => "Check for Updates…",
            TrayAction::Quit => "Quit",
        }
    }

    /// The action a menu item's id names.
    pub fn from_id(id: &str) -> Option<TrayAction> {
        TrayAction::ALL.into_iter().find(|action| action.id() == id)
    }

    /// The allow-list call the action runs, for the two that run one: the tray builds no words of its own.
    pub fn call(self) -> Option<Call> {
        match self {
            TrayAction::PauseDay => Some(Call::UpdatePause {
                days: PauseDays::One,
            }),
            TrayAction::StandingOff => Some(Call::StandingOff {}),
            TrayAction::Open | TrayAction::CheckUpdates | TrayAction::Quit => None,
        }
    }
}

/// The tray's tooltip: the app's name, Agent Comms Test in the test build, and how many approvals wait.
pub fn tooltip(n: usize, test: bool) -> String {
    let name = if test {
        "Agent Comms Test"
    } else {
        "Agent Comms"
    };
    match n {
        0 => name.into(),
        1 => format!("{name} — 1 approval waiting"),
        n => format!("{name} — {n} approvals waiting"),
    }
}

/// The title beside the icon on macOS and Linux: the count, or nothing at 0. The test build's starts with `T`, and is
/// there even at 0.
pub fn title(n: usize, test: bool) -> Option<String> {
    match (test, n) {
        (false, 0) => None,
        (false, n) => Some(n.to_string()),
        (true, 0) => Some("T".into()),
        (true, n) => Some(format!("T {n}")),
    }
}

/// Whether the app answering is the local test build: its identifier ends in `.test` (`build_info`).
pub fn is_test_build(identifier: &str) -> bool {
    build_info::is_test(identifier)
}

/// Whether this app is the local test build.
fn test_build(app: &AppHandle) -> bool {
    is_test_build(&app.config().identifier)
}

/// Whether `End every standing approval` may run: core 0.23.0 or later has `standing off`, as the allow-list says.
pub fn standing_enabled(version: Option<&str>) -> bool {
    let needed = Call::StandingOff {}.needs();
    version.is_some_and(|version| needed.is_none_or(|needed| at_least(version, needed)))
}

/// How many approvals wait, from `approvals list --state pending`'s data: a list. None when the data is not one.
pub fn pending_count(data: &Value) -> Option<usize> {
    data.as_array().map(Vec::len)
}

/// The menu's one item that is not always enabled, kept to enable it when the CLI has `standing off`.
struct TrayMenu {
    standing_off: MenuItem<Wry>,
}

/// Builds the tray: the template icon, the tooltip `Agent Comms` (`Agent Comms Test`, with the title `T`, in the test
/// build), and the menu, opened by a left click. Then reads the count, at once and then whenever a minute has passed with
/// no count, the window's or its own.
pub fn build(app: &AppHandle) -> tauri::Result<()> {
    let test = test_build(app);
    let item = |action: TrayAction, enabled: bool| {
        MenuItem::with_id(app, action.id(), action.label(), enabled, None::<&str>)
    };
    let open = item(TrayAction::Open, true)?;
    let pause = item(TrayAction::PauseDay, true)?;
    // Enabled once the count's first read finds core 0.23.0 or later.
    let standing_off = item(TrayAction::StandingOff, false)?;
    let check = item(TrayAction::CheckUpdates, true)?;
    let quit = item(TrayAction::Quit, true)?;
    let menu = Menu::with_items(
        app,
        &[
            &open,
            &PredefinedMenuItem::separator(app)?,
            &pause,
            &standing_off,
            &PredefinedMenuItem::separator(app)?,
            &check,
            &PredefinedMenuItem::separator(app)?,
            &quit,
        ],
    )?;
    let tray = TrayIconBuilder::with_id(TRAY_ID)
        .icon(Image::from_bytes(ICON)?)
        .icon_as_template(true)
        .tooltip(tooltip(0, test));
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    let tray = match title(0, test) {
        Some(first) => tray.title(first),
        None => tray,
    };
    tray.menu(&menu)
        .show_menu_on_left_click(true)
        .on_menu_event(|app, event| on_menu(app, event.id().as_ref()))
        .build(app)?;
    app.manage(TrayMenu { standing_off });
    app.manage(LastCount::default());
    let handle = app.clone();
    std::thread::spawn(move || loop {
        let due = handle
            .try_state::<LastCount>()
            .is_none_or(|last| last.due(Instant::now()));
        if due {
            refresh(&handle);
        }
        std::thread::sleep(LOOK_EVERY);
    });
    Ok(())
}

/// Shows `n` approvals waiting: the title on macOS and Linux, the tooltip everywhere. On the main thread, from any
/// thread: the tray's handle shares a count that is not safe across threads, and the last handle dropped elsewhere
/// takes the icon out of the menu bar there, which AppKit stops the app for.
pub fn set_count(app: &AppHandle, n: usize) {
    let app = app.clone();
    let _ = app.clone().run_on_main_thread(move || {
        let Some(tray) = app.tray_by_id(TRAY_ID) else {
            return;
        };
        let test = test_build(&app);
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        let _ = tray.set_title(title(n, test));
        let _ = tray.set_tooltip(Some(tooltip(n, test)));
    });
}

/// Reads the count again, and whether core has `standing off`. Without `launch/core` nothing runs, and nothing waits.
pub fn refresh(app: &AppHandle) {
    let ctx = context(&app.state());
    let installation = discover(&ctx);
    if let Some(menu) = app.try_state::<TrayMenu>() {
        let _ = menu
            .standing_off
            .set_enabled(standing_enabled(installation.version.as_deref()));
    }
    if let Some(last) = app.try_state::<LastCount>() {
        last.counted();
    }
    if !installation.installed {
        set_count(app, 0);
        return;
    }
    if let CliResult::Ok { data, .. } = run(&Call::ApprovalsPending {}, &ctx) {
        if let Some(n) = pending_count(&data) {
            set_count(app, n);
        }
    }
}

/// Does what a menu item says. Each action but Quit tells the window to read again.
fn on_menu(app: &AppHandle, id: &str) {
    let Some(action) = TrayAction::from_id(id) else {
        return;
    };
    match action {
        TrayAction::Open => {
            window::show(app);
            let _ = app.emit(DATA_CHANGED, ());
        }
        TrayAction::PauseDay | TrayAction::StandingOff => {
            let Some(call) = action.call() else {
                return;
            };
            let app = app.clone();
            // Off the main thread: the call may take its 30 seconds. What it came to shows when the window reads again.
            std::thread::spawn(move || {
                let _ = run(&call, &context(&app.state()));
                let _ = app.emit(DATA_CHANGED, ());
            });
        }
        TrayAction::CheckUpdates => {
            window::show(app);
            let _ = app.emit(DATA_CHANGED, ());
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                updater::check(&app, false).await;
            });
        }
        // Asks first while a service the app started runs (P3).
        TrayAction::Quit => {
            if event_service::on_quit(app) == QuitRoute::Quit {
                event_service::quit(app);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// While the window reads the approvals every 15 seconds, the tray's look finds a count less than a minute old and
    /// starts no core of its own; once the window stops (hidden, or gone to the tray), the tray reads them again within
    /// a minute and a look.
    #[test]
    fn the_tray_leaves_its_read_out_while_the_window_counts() {
        let now = Instant::now();
        let ago = |seconds: u64| now.checked_sub(Duration::from_secs(seconds));
        assert!(!counted_within(None, now, COUNT_EVERY), "never counted");
        assert!(counted_within(ago(0), now, COUNT_EVERY));
        assert!(counted_within(ago(15), now, COUNT_EVERY));
        assert!(counted_within(ago(59), now, COUNT_EVERY));
        assert!(!counted_within(ago(60), now, COUNT_EVERY));
        assert!(!counted_within(ago(600), now, COUNT_EVERY));
        let last = LastCount::default();
        assert!(last.due(Instant::now()), "the first look reads them");
        last.counted();
        assert!(!last.due(Instant::now()));
        assert!(!last.due(Instant::now() + LOOK_EVERY * 3));
        assert!(last.due(Instant::now() + COUNT_EVERY));
        // The tray looks often enough that a minute with no count is never much more than a minute.
        assert_eq!(LOOK_EVERY * 4, COUNT_EVERY);
    }

    /// Each look runs the tray's read only when it is due, and the read notes its count as the window's does.
    #[test]
    fn the_tray_reads_only_when_its_count_is_due() {
        let source = include_str!("tray.rs");
        let code = &source[..source.find("#[cfg(test)]").expect("the tests")];
        let looks = &code[code
            .find("std::thread::spawn(move || loop {")
            .expect("the loop")..];
        let looks = &looks[..looks.find("});").expect("its end")];
        assert!(looks.contains("last.due(Instant::now())"), "{looks}");
        assert!(
            looks.contains("if due {\n            refresh(&handle);"),
            "{looks}"
        );
        assert!(looks.contains("std::thread::sleep(LOOK_EVERY)"), "{looks}");
        let read = &code[code
            .find("pub fn refresh(app: &AppHandle)")
            .expect("refresh")..];
        assert!(
            read[..read.find("run(&Call::ApprovalsPending").expect("its read")]
                .contains("last.counted()")
        );
    }

    /// The window's read of the approvals is the one that notes it counted them: `commands::cli` counts through
    /// `set_count_from_window`, and the tray's own read through `set_count`.
    #[test]
    fn the_window_notes_its_count() {
        let source = include_str!("commands.rs");
        let commands = &source[..source.find("#[cfg(test)]").expect("the tests")];
        assert!(commands.contains("tray::set_count_from_window(&app, n)"));
        assert!(!commands.contains("tray::set_count(&app"));
    }

    /// Quit goes through the event service's question (P3): the tray never exits past it.
    #[test]
    fn quit_asks_the_event_service_first() {
        let source = include_str!("tray.rs");
        let code = &source[..source.find("#[cfg(test)]").expect("the tests")];
        let arm = &code[code.find("TrayAction::Quit => {").expect("the Quit arm")..];
        let arm = &arm[..arm.find("\n        }\n").expect("its end")];
        assert!(
            arm.contains("event_service::on_quit(app) == QuitRoute::Quit"),
            "{arm}"
        );
        assert!(!arm.contains("app.exit("), "{arm}");
    }

    /// The tray's handle is looked up, used and dropped on the main thread only. It shares a count that is not safe
    /// across threads; the window's `cli` command and the 60-second read both set the count off it, and on 2026-11-10
    /// the last handle dropped on a worker thread took the icon out of the menu bar there, which AppKit stops the app
    /// for ("Must only be used from the main thread").
    #[test]
    fn the_count_is_set_on_the_main_thread() {
        let source = include_str!("tray.rs");
        let code = &source[..source.find("#[cfg(test)]").expect("the tests")];
        let body = &code[code.find("pub fn set_count(").expect("set_count")..];
        let body = &body[..body.find("\n}\n").expect("its end")];
        let main = body
            .find("run_on_main_thread")
            .expect("set_count runs on the main thread");
        let tray = body.find("tray_by_id").expect("set_count reads the tray");
        assert!(main < tray, "{body}");
        assert_eq!(
            code.matches("tray_by_id").count(),
            1,
            "only set_count reads the tray"
        );
    }

    #[test]
    fn tooltip_counts_approvals() {
        assert_eq!(tooltip(0, false), "Agent Comms");
        assert_eq!(tooltip(1, false), "Agent Comms — 1 approval waiting");
        assert_eq!(tooltip(2, false), "Agent Comms — 2 approvals waiting");
        assert_eq!(tooltip(120, false), "Agent Comms — 120 approvals waiting");
        assert_eq!(title(0, false), None);
        assert_eq!(title(1, false).as_deref(), Some("1"));
        assert_eq!(title(37, false).as_deref(), Some("37"));
    }

    /// The test build is told apart in the menu bar too (0.32.0, spec 2026-10-26-owner-feedback-0320 §3.7): its tooltip
    /// names Agent Comms Test, and its title is prefixed `T`, shown even when nothing waits.
    #[test]
    fn the_test_builds_tray_says_agent_comms_test_and_its_title_starts_with_t() {
        assert_eq!(tooltip(0, true), "Agent Comms Test");
        assert_eq!(tooltip(1, true), "Agent Comms Test — 1 approval waiting");
        assert_eq!(tooltip(5, true), "Agent Comms Test — 5 approvals waiting");
        assert_eq!(title(0, true).as_deref(), Some("T"));
        assert_eq!(title(1, true).as_deref(), Some("T 1"));
        assert_eq!(title(37, true).as_deref(), Some("T 37"));
        // Which build it is comes from the identifier, as `app_build` reads it: the release's says nothing more.
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).expect("the config");
        let release = config["identifier"].as_str().expect("an identifier");
        assert!(!is_test_build(release));
        assert!(is_test_build(&format!("{release}.test")));
        // The tray is built with the build's words, and every count shown after goes through them.
        let source = include_str!("tray.rs");
        let code = &source[..source.find("#[cfg(test)]").expect("the tests")];
        assert!(
            code.contains(".tooltip(tooltip(0, test))"),
            "the first tooltip"
        );
        assert!(code.contains("set_title(title(n, test))"), "the title");
        assert!(
            code.contains("set_tooltip(Some(tooltip(n, test)))"),
            "the tooltip"
        );
    }

    #[test]
    fn the_count_is_the_number_of_pending_approvals() {
        assert_eq!(pending_count(&json!([])), Some(0));
        assert_eq!(
            pending_count(&json!([{ "approvalId": "a" }, { "approvalId": "b" }])),
            Some(2)
        );
        assert_eq!(pending_count(&json!({ "approvals": [] })), None);
        assert_eq!(pending_count(&json!(null)), None);
    }

    #[test]
    fn standing_off_needs_0_23() {
        assert!(!standing_enabled(None));
        assert!(!standing_enabled(Some("0.21.0")));
        assert!(!standing_enabled(Some("0.22.9")));
        assert!(standing_enabled(Some("0.23.0")));
        assert!(standing_enabled(Some("0.24.1")));
        // A pull request's build of 0.23.0 has it, as `version::at_least` reads it.
        assert!(standing_enabled(Some("0.23.0-feat-standing")));
        assert!(!standing_enabled(Some("not a version")));
    }

    #[test]
    fn the_menu_says_what_the_plan_says_and_its_two_calls_go_through_the_allow_list() {
        let menu: Vec<(&str, &str)> = TrayAction::ALL
            .iter()
            .map(|action| (action.id(), action.label()))
            .collect();
        assert_eq!(
            menu,
            [
                ("open", "Open"),
                ("pause-day", "Pause update notices for a day"),
                ("standing-off", "End every standing approval"),
                ("check-updates", "Check for Updates…"),
                ("quit", "Quit"),
            ]
        );
        for action in TrayAction::ALL {
            assert_eq!(TrayAction::from_id(action.id()), Some(action));
        }
        assert_eq!(TrayAction::from_id("approve"), None);
        assert_eq!(TrayAction::from_id(""), None);

        // The two that run something are allow-list calls, read as the UI sends them.
        assert_eq!(
            TrayAction::PauseDay.call(),
            Some(
                serde_json::from_value(json!({ "kind": "updatePause", "days": 1 }))
                    .expect("a call")
            )
        );
        assert_eq!(
            TrayAction::StandingOff.call(),
            Some(serde_json::from_value(json!({ "kind": "standingOff" })).expect("a call"))
        );
        assert_eq!(
            TrayAction::PauseDay
                .call()
                .and_then(|call| call.words().ok())
                .map(|words| words.words),
            Some(vec!["update".into(), "--pause".into(), "1".into()])
        );
        assert_eq!(
            TrayAction::StandingOff
                .call()
                .and_then(|call| call.words().ok())
                .map(|words| words.words),
            Some(vec!["standing".into(), "off".into()])
        );
        for action in [TrayAction::Open, TrayAction::CheckUpdates, TrayAction::Quit] {
            assert_eq!(action.call(), None);
        }
        assert_eq!(
            TrayAction::PauseDay.call(),
            Some(Call::UpdatePause {
                days: PauseDays::One
            })
        );
    }
}
