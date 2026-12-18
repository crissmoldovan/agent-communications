//! The forty-three commands the webview may invoke, each granted as `allow-<name>` (`capabilities/default.json`), and
//! each declared to Tauri in `build.rs`. Every one is built: each body is one call into its module.

use crate::allowlist::{
    AccountName, ApprovalId, Call, ConversationId, DeliveryId, KeyProvider, LaneName, RuleId,
    RunId, StepId, WindowId,
};
use crate::build_info::{self, AppBuild};
use crate::event_secrets::{self, EventSecret, SecretAddress};
use crate::ipc::{
    AppError, AppSettings, CliResult, DeepLinkTarget, EventServiceState, Installation,
    ProfileOpened, TerminalCommand, TerminalOutcome, UpdaterState,
};
use crate::launchers::discover;
use crate::paths::{FolderOverrides, PathEnv};
use crate::positions::{self, Direction, Positions};
use crate::provider_keys::{self, ProviderKey};
use crate::runner::{run, run_stream, stream_id, RunContext};
use crate::{
    connections, deeplink, direct_reads, event_service, links, login_item, profile_file,
    project_home, rule_editor, settings, terminal, tray, updater, AppState,
};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State};

/// Every command, in the order `build.rs` declares them; a test checks the two and the capability file agree.
pub const NAMES: &[&str] = &[
    "installation",
    "cli",
    "open_in_terminal",
    "revoke_preview",
    "copy_text",
    "open_link",
    "open_profile",
    "get_settings",
    "set_folders",
    "set_login_item",
    "updater_state",
    "check_for_updates",
    "install_update",
    "take_deep_link",
    "event_service_state",
    "set_event_service",
    "event_service_retry",
    "restart_event_service",
    "answer_first_start",
    "open_full_disk_access",
    "answer_quit",
    "provider_key_set",
    "linear_key_call",
    "app_build",
    "workflow_positions",
    "set_workflow_positions",
    "cli_stream",
    "cli_stream_cancel",
    "pick_profile_file",
    "open_profile_drop",
    "pick_folder",
    "project_home_folder",
    "ai_sign_in",
    "install_tools",
    "event_secret",
    "lane_bind",
    "laya_setup",
    "delivery_resend",
    "summary_release",
    "channel_secret_call",
    "reveal_folder",
    "open_working_folders_link",
    "sessions_on",
];

/// This machine's run context, with Settings' folder overrides.
pub(crate) fn context(state: &State<'_, AppState>) -> RunContext {
    let overrides = state
        .overrides
        .lock()
        .map(|overrides| overrides.clone())
        .unwrap_or_else(|poisoned| poisoned.into_inner().clone());
    RunContext::current(&overrides)
}

/// Runs blocking work off the main thread.
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> T + Send + 'static,
) -> Result<T, AppError> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| AppError::io(format!("the app's own work failed: {error}")))
}

/// What is installed here: nothing runs without `<data>/launch/core`.
#[tauri::command]
pub async fn installation(state: State<'_, AppState>) -> Result<Installation, AppError> {
    let ctx = context(&state);
    blocking(move || discover(&ctx)).await
}

/// One call from the allow-list. An argument the allow-list refuses never reaches here: the invoke fails first. The
/// approvals waiting, when the window reads them, are counted in the tray too, whose own read then waits; a change the
/// app prepared that came back waiting is recorded, with its approval, for `open_in_terminal` and `revoke_preview`. One
/// of the reads in `direct-reads.json` asks the running event service itself, and runs the CLI only when it cannot
/// (design 2026-11-15-app-reads-from-service).
#[tauri::command]
pub async fn cli(
    call: Call,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<CliResult, AppError> {
    // In the test build, nothing edits the person's real apps' settings (0.32.0).
    connections::refuse_in_test_build(&call, &app.config().identifier)?;
    let ctx = context(&state);
    // A Gmail or Slack sign-in from the app is a Mac's (DA17): Windows and Linux sign in at a terminal.
    crate::sign_in::refuse_off_mac(&call, ctx.platform)?;
    let platform = ctx.platform;
    // A set of changes the app prepared, approved at once (0.37.0, the drafts): every answer held to the same refusals as
    // on its own, then checked, named in one macOS prompt from core's own previews, and answered once each, in order,
    // only through `approval_set` — off the main thread, as the prompt waits for the person.
    if let Call::ApprovalSetAnswer { answers } = &call {
        for each in answers.answers() {
            connections::refuse_in_test_build(each, &app.config().identifier)?;
            crate::sign_in::refuse_off_mac(each, platform)?;
        }
        let prepared = state.prepared.clone();
        return blocking(move || {
            crate::approval_set::answer(
                &prepared,
                &crate::app_approvals::DEVICE_OWNER,
                &call,
                platform,
                |each| {
                    let result = direct_reads::run(each, &ctx);
                    // As `cli` keeps them for an answer on its own: the link a sign-in's start printed, once.
                    links::SIGN_IN_LINKS.record(each, &result, platform, std::time::Instant::now());
                    result
                },
            )
        })
        .await?;
    }
    let counts = matches!(call, Call::ApprovalsPending {});
    let asked = call.clone();
    let prepared = state.prepared.clone();
    // An approval answered in the app runs only for the change the app prepared it for (0.32.0, `connections`); one an
    // agent prepared, only for what this app showed, on a Mac, after macOS confirms its owner (0.37.0, DA18). On a Mac,
    // binding a lane, Try again on a delivery that gave up and turning Laya on wait for the same confirmation (DA18
    // part 2). Each waits off the main thread, like every call.
    let result = blocking(move || {
        crate::app_approvals::guard(
            &crate::app_approvals::SHOWN,
            &prepared,
            &crate::app_approvals::DEVICE_OWNER,
            &call,
            platform,
            || connections::run_app_approval(&prepared, &call, || direct_reads::run(&call, &ctx)),
            |words, input| crate::runner::run_with_input(words, &ctx, input),
        )
    })
    .await??;
    state.prepared.record(&asked, &result);
    // The link a sign-in's start printed is the one Open link may open, once (security review M2).
    links::SIGN_IN_LINKS.record(&asked, &result, platform, std::time::Instant::now());
    // The link a transcript's read gave its session is the one Open session may open (screens rework §10).
    links::SESSION_LINKS.record(&asked, &result, std::time::Instant::now());
    // The folders a session's or a project's read gave are the ones Open its folder may reveal.
    links::REVEAL_FOLDERS.record(&asked, &result, std::time::Instant::now());
    // A folder `project folder` last found outside the allowed folders is one Claude Stream may be asked to add (§7.2).
    links::OUTSIDE_FOLDERS.record(&asked, &result, std::time::Instant::now());
    // The ticket for Claude Stream's link stays here: the window gets that answer without it.
    links::FOLDERS_TICKETS.record(
        &asked,
        &result,
        std::time::Instant::now(),
        std::time::SystemTime::now(),
    );
    let result = links::without_ticket(&asked, result);
    // The approval view reaches the window without its challenges: only the CLI answers one (0.33.0).
    let result = match (&asked, result) {
        (Call::EventsApprovalView { .. }, CliResult::Ok { exit, data }) => CliResult::Ok {
            exit,
            data: rule_editor::without_challenges(data),
        },
        (_, result) => result,
    };
    if let (Call::ApprovalRevoke { approval_id }, CliResult::Ok { exit: 0, .. }) = (&asked, &result)
    {
        state.prepared.forget(approval_id.as_str());
    }
    if let (true, CliResult::Ok { data, .. }) = (counts, &result) {
        if let Some(n) = tray::pending_count(data) {
            tray::set_count_from_window(&app, n);
        }
    }
    Ok(result)
}

/// Opens the system terminal with an approve, change or sign-in command (DA6, DA10), or copies it and says why. A
/// change's own pending approval — only the one the app recorded for that change — is revoked first.
#[tauri::command]
pub async fn open_in_terminal(
    command: TerminalCommand,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<TerminalOutcome, AppError> {
    // In the test build, nothing edits the person's real apps' settings, at a terminal either (0.32.0).
    connections::refuse_terminal_in_test_build(&command, &app.config().identifier)?;
    let ctx = context(&state);
    let prepared = state.prepared.clone();
    blocking(move || terminal::open(&app, command, &ctx, &prepared)).await?
}

/// Revokes the pending approval of a preview the app prepared, when the preview is cancelled or left behind (DA16):
/// only an approval `cli` recorded for one of the app's own changes. Core's answer is given back as it is.
#[tauri::command]
pub async fn revoke_preview(
    approval_id: ApprovalId,
    state: State<'_, AppState>,
) -> Result<CliResult, AppError> {
    // A key held for it goes first, whatever the revoke comes to: approving it again means typing the key again.
    provider_keys::HELD_KEYS.forget(approval_id.as_str());
    let ctx = context(&state);
    let prepared = state.prepared.clone();
    blocking(move || {
        terminal::revoke_preview_with(&prepared, &approval_id, |id| {
            run(
                &Call::ApprovalRevoke {
                    approval_id: id.clone(),
                },
                &ctx,
            )
        })
    })
    .await?
}

/// Puts text on the clipboard: what the screen shows, and nothing hidden in it.
#[tauri::command]
pub fn copy_text(text: String, app: AppHandle) -> Result<(), AppError> {
    terminal::copy(&app, &text)
}

/// Opens an `https://` link a doctor fix names, to api.slack.com, myaccount.google.com or console.cloud.google.com; the
/// events service's README at its Judges section; or a queue item's message, exactly as the event service links it on
/// mail.google.com or app.slack.com (0.30.0). `links::may_open` decides.
#[tauri::command]
pub fn open_link(url: String, app: AppHandle) -> Result<(), AppError> {
    links::open_link(&app, &url)
}

/// Reveals a folder in Finder (Open its folder: Activity's session, a project's folders): only one a read of this app
/// gave, on a Mac, there and a folder now (`links::reveal_folder_with`). Never a path the window typed.
#[tauri::command]
pub async fn reveal_folder(folder: String) -> Result<(), AppError> {
    blocking(move || {
        links::reveal_folder_with(
            &links::REVEAL_FOLDERS,
            &folder,
            crate::paths::Platform::current(),
            std::time::Instant::now(),
            links::open_in_finder,
        )
    })
    .await?
}

/// Asks Claude Stream to add working folders (discover-projects design 2026-11-18 §7.2, §7.3, and its security reviews):
/// its own link, Pilot's or Dev's, with the ticket the event service last gave (`integration folders-ticket
/// agent-sessions`, kept in Rust and taken once, never the window's) and one to twenty whole absolute folders, each one
/// the app's latest `project folder` read found outside the allowed folders, and none the home folder or one holding it
/// by their real paths — built and percent-encoded in Rust (`links::working_folders_link`), and opened on a Mac in that
/// Claude Stream by its bundle id. Claude Stream asks the person in its own dialog. Never in the test build, which changes
/// nothing of the person's real apps.
#[tauri::command]
pub async fn open_working_folders_link(
    folders: Vec<String>,
    app: AppHandle,
) -> Result<(), AppError> {
    if crate::build_info::is_test(&app.config().identifier) {
        return Err(AppError::refused(
            "the test build doesn't ask Claude Stream to add folders: it would change your real Claude Stream's settings. Use your own Agent Comms for that",
        ));
    }
    links::working_folders_on(crate::paths::Platform::current())?;
    let home = PathEnv::from_process().home;
    blocking(move || {
        links::open_working_folders_link_with(
            &links::OUTSIDE_FOLDERS,
            &links::FOLDERS_TICKETS,
            &folders,
            &home,
            |path| std::fs::canonicalize(path).ok(),
            std::time::Instant::now(),
            links::open_in_app,
        )
    })
    .await?
}

/// Opens a writing profile in the default editor, after `profile init` makes it if it is missing; only a `.md` file
/// in `<config>/compose/` opens.
#[tauri::command]
pub async fn open_profile(
    account: Option<AccountName>,
    conversation: Option<ConversationId>,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<ProfileOpened, AppError> {
    let ctx = context(&state);
    blocking(move || links::open_profile(&app, &ctx, account, conversation)).await?
}

/// The app's settings and the folders they resolve to. Off the main thread: asking the system about the login item
/// can wait (`login_item::SYSTEM_ANSWER_TIMEOUT`), and on the main thread that froze the whole window.
#[tauri::command]
pub async fn get_settings(app: AppHandle) -> Result<AppSettings, AppError> {
    blocking(move || settings::current(&app, &app.state::<AppState>())).await
}

/// Keeps the folder overrides, each a full path or none, and uses them from the next call on.
#[tauri::command]
pub async fn set_folders(
    folders: FolderOverrides,
    app: AppHandle,
) -> Result<AppSettings, AppError> {
    blocking(move || settings::set_folders(&app, &app.state::<AppState>(), folders)).await?
}

/// Starts the app at login, or stops it; off the main thread, as `get_settings`.
#[tauri::command]
pub async fn set_login_item(on: bool, app: AppHandle) -> Result<AppSettings, AppError> {
    blocking(move || {
        login_item::set(&app, on)?;
        Ok(settings::current(&app, &app.state::<AppState>()))
    })
    .await?
}

/// Where the app's own updater stands: off, with why, in a copy built without the updater key (DA8).
#[tauri::command]
pub fn updater_state(app: AppHandle) -> Result<UpdaterState, AppError> {
    Ok(updater::current(&app))
}

/// Looks for an update to the app, and says what it found.
#[tauri::command]
pub async fn check_for_updates(app: AppHandle) -> Result<UpdaterState, AppError> {
    Ok(updater::check(&app, false).await)
}

/// Installs the update found, verified, and restarts into it.
#[tauri::command]
pub async fn install_update(app: AppHandle) -> Result<(), AppError> {
    updater::install(&app).await
}

/// The approval an `agentcomms://` link launched the app with, once.
#[tauri::command]
pub fn take_deep_link(app: AppHandle) -> Result<Option<DeepLinkTarget>, AppError> {
    Ok(deeplink::take(&app))
}

/// Where the event service the app runs stands (0.27.0 D2). Off the main thread, as every event-service command is:
/// each takes the supervisor's lock, which its watchdog holds while it runs the events CLI.
#[tauri::command]
pub async fn event_service_state(app: AppHandle) -> Result<EventServiceState, AppError> {
    blocking(move || event_service::current(&app)).await
}

/// The switch: on has the watchdog start the service, or adopt one running, even when it was already on; off has it
/// stop it through the events CLI's `stop`. Recorded and answered at once, with the service starting (0.27.1).
#[tauri::command]
pub async fn set_event_service(on: bool, app: AppHandle) -> Result<EventServiceState, AppError> {
    blocking(move || event_service::set_wanted(&app, on)).await
}

/// Try again, after the app gave up restarting the service: answered at once, with the service starting.
#[tauri::command]
pub async fn event_service_retry(app: AppHandle) -> Result<EventServiceState, AppError> {
    blocking(move || event_service::retry(&app)).await
}

/// Restart to use it: the watchdog stops the service that runs, and starts the version installed now (D5). Answered at
/// once, with the service starting.
#[tauri::command]
pub async fn restart_event_service(app: AppHandle) -> Result<EventServiceState, AppError> {
    blocking(move || event_service::restart(&app)).await
}

/// The first-start question's answer (P1): Start, or Not now, which leaves the switch off. Kept and answered at once;
/// the watchdog starts the service.
#[tauri::command]
pub async fn answer_first_start(
    start: bool,
    app: AppHandle,
) -> Result<EventServiceState, AppError> {
    blocking(move || event_service::answer_first_start(&app, start)).await
}

/// Opens System Settings at Full Disk Access (D6), on macOS.
#[tauri::command]
pub async fn open_full_disk_access(app: AppHandle) -> Result<(), AppError> {
    blocking(move || event_service::open_full_disk_access(&app)).await?
}

/// The quit question's answer (P3): kept when Remember my answer is set, the service stopped on Stop it, then the app
/// quits.
#[tauri::command]
pub async fn answer_quit(keep: bool, remember: bool, app: AppHandle) -> Result<(), AppError> {
    blocking(move || event_service::answer_quit(&app, keep, remember)).await?
}

/// Stores an AI provider's key, from Settings → AI providers (0.32.0, owner decision 2026-10-26): the events CLI's
/// `provider key set <provider>`, with the key on its stdin and never in its argv. The key is checked as it arrives,
/// held only for this call, and overwritten when it ends; it is never logged, kept or sent back. Core's answer, which
/// never holds the key, is given back as it is.
#[tauri::command]
pub async fn provider_key_set(
    provider: KeyProvider,
    key: ProviderKey,
    state: State<'_, AppState>,
) -> Result<CliResult, AppError> {
    let ctx = context(&state);
    blocking(move || provider_keys::set(provider, key, &ctx)).await
}

/// Runs a Linear connection's check, add or key change (workspaces design WS25) with the person's key on the CLI's stdin,
/// as `provider_key_set` does: checked as it arrives, held only for this call and overwritten when it ends. Any other call
/// is refused, and the key with it.
#[tauri::command]
pub async fn linear_key_call(
    call: Call,
    key: ProviderKey,
    state: State<'_, AppState>,
) -> Result<CliResult, AppError> {
    let ctx = context(&state);
    blocking(move || provider_keys::linear(&call, key, &ctx)).await?
}

/// Which build this is (0.32.0, spec 2026-10-26-owner-feedback-0320 §3.7): its identifier, whether it is the local
/// test build, and the commit and time compiled into it. It reads nothing at run time but Tauri's own config.
#[tauri::command]
pub fn app_build(app: AppHandle) -> Result<AppBuild, AppError> {
    Ok(build_info::current(&app.config().identifier))
}

/// Where the designer kept a workflow's boxes (0.36.0, `positions`) for the canvas read `direction` — top to bottom or
/// left to right, each its own (2026-11-04): the app's own, never part of what is approved, read from the settings
/// folder off the main thread, as `get_settings` is.
#[tauri::command]
pub async fn workflow_positions(
    rule_id: RuleId,
    direction: Direction,
    app: AppHandle,
) -> Result<Positions, AppError> {
    blocking(move || {
        Ok(positions::load(
            &settings::settings_dir(&app)?,
            &rule_id,
            direction,
        ))
    })
    .await?
}

/// Keeps where a workflow's boxes are for the canvas read `direction`, each named by a step's id or the gate's and
/// placed inside the canvas's bounds; the other direction's are left as they are.
#[tauri::command]
pub async fn set_workflow_positions(
    rule_id: RuleId,
    direction: Direction,
    positions: Positions,
    app: AppHandle,
) -> Result<(), AppError> {
    blocking(move || {
        positions::save(
            &settings::settings_dir(&app)?,
            &rule_id,
            direction,
            positions,
        )
    })
    .await?
}

/// A streaming call from the allow-list (0.37.0 round 3, design 2026-10-29-describe-test-bench §1.11): Describe it, its
/// CLI writing its progress as it works. Each frame reaches the window through `on_frame` as its line comes; the result
/// settles as `cli`'s does. `stream_id`, a UUID the window made, names the call for `cli_stream_cancel`. A call that does
/// not stream is refused before anything runs; a window that is gone stops the call, as Stop does.
#[tauri::command]
pub async fn cli_stream(
    call: Call,
    stream_id: String,
    on_frame: Channel<serde_json::Value>,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<CliResult, AppError> {
    connections::refuse_in_test_build(&call, &app.config().identifier)?;
    if !self::stream_id(&stream_id) {
        return Err(AppError::refused("a streaming call's id is a UUID"));
    }
    call.stream_words()?;
    let ctx = context(&state);
    let streams = state.streams.clone();
    let handle = streams.start(&stream_id)?;
    let id = stream_id.clone();
    let result = blocking(move || {
        let result = run_stream(&call, &ctx, &handle, &mut |frame| {
            on_frame.send(frame).is_ok()
        });
        streams.finish(&id);
        result
    })
    .await;
    state.streams.finish(&stream_id);
    result?
}

/// Stop: ends the streaming call `stream_id` names, its CLI and the `claude` it runs. A call that already ended, or
/// never ran, is no error.
#[tauri::command]
pub fn cli_stream_cancel(stream_id: String, state: State<'_, AppState>) -> Result<(), AppError> {
    state.streams.cancel(&stream_id);
    Ok(())
}

/// Choose file… (workspaces design WS37): a native dialog from Rust, off the main thread as it waits for the person. Only
/// the path it answers reaches the window, and only as a path the allow-list would take. Never the file's contents.
#[tauri::command]
pub async fn pick_profile_file(app: AppHandle) -> Result<Option<String>, AppError> {
    blocking(move || profile_file::pick(&app))
        .await?
        .map_err(AppError::refused)
}

/// Choose folder… (workspaces design WS38): the same native dialog, in its folder mode, off the main thread. Only the
/// path it answers reaches the window, and only as a path the allow-list would take.
#[tauri::command]
pub async fn pick_folder(app: AppHandle) -> Result<Option<String>, AppError> {
    blocking(move || profile_file::pick_folder(&app))
        .await?
        .map_err(AppError::refused)
}

/// A project's own folder, where it has none (the owner, 2026-11-14; workspaces design WS38's addendum):
/// `~/Agent Comms/Projects/<project id>`, made if it isn't there, off the main thread. The id is checked against a
/// project id's grammar, no link is followed on the way, and only the folder's real path reaches the window.
#[tauri::command]
pub async fn project_home_folder(project_id: String) -> Result<String, AppError> {
    blocking(move || project_home::make(&PathEnv::from_process().home, &project_id)).await?
}

/// The small window a profile is dragged into (WS37): the main window takes no files. Async, as a window can't be built
/// from a command that holds the main thread on every platform.
#[tauri::command]
pub async fn open_profile_drop(app: AppHandle) -> Result<(), AppError> {
    profile_file::open_drop(&app)
        .map_err(|error| AppError::io(format!("the place to drop a profile did not open: {error}")))
}

/// Claude's or Codex's sign-in in the background (screens rework §9, DA17, `ai_sign_in`): its own program's sign-in,
/// which opens the browser, run with no terminal and never as the app's child, and waited for; or, with `stop`, the run
/// named `id` ended — before it starts, if it has not yet. `id` is a UUID the window made. The outcome is closed words:
/// the screen reads the account's status again to say whether it is signed in. On macOS only, and never in the test
/// build, which would sign in the person's real Claude or Codex.
#[tauri::command]
pub async fn ai_sign_in(
    account: crate::tenants::Subscription,
    id: String,
    stop: bool,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<crate::ai_sign_in::AiSignInOutcome, AppError> {
    connections::refuse_terminal_in_test_build(
        &TerminalCommand::AiSignIn { account },
        &app.config().identifier,
    )?;
    if !stream_id(&id) {
        return Err(AppError::refused("a sign-in's id is a UUID"));
    }
    let ctx = context(&state);
    crate::ai_sign_in::refuse_off_mac(ctx.platform)?;
    if stop {
        crate::ai_sign_in::SIGN_INS.stop(&id);
        return Ok(crate::ai_sign_in::AiSignInOutcome::Stopped);
    }
    blocking(move || crate::ai_sign_in::run(account, &id, &ctx)).await?
}

/// First run's Install, step 1 (screens rework design 2026-11-16 §9; DA4 as amended): the app runs core's `install`
/// through `npx` — one fixed command, built only in Rust (`installer`), core pinned to this app's own version, through
/// `/bin/sh` so nothing it runs is the app's child — its steps sent on `on_progress` as closed words; or, with `stop`,
/// ends the install `id` names. `id` is a UUID the window made, and the only thing the window gives: no word of the
/// command comes from it. Refused in the test build and wherever core is installed already (`installer::run`, which
/// holds both); on macOS only. Step 2, adding Agent Comms to Claude Code, is `McpInstall`, approved in the app.
#[tauri::command]
pub async fn install_tools(
    id: String,
    stop: bool,
    on_progress: Channel<crate::installer::Progress>,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<crate::installer::InstallOutcome, AppError> {
    let test_build = build_info::is_test(&app.config().identifier);
    if !stream_id(&id) {
        return Err(AppError::refused("an install's id is a UUID"));
    }
    if stop {
        crate::installer::INSTALLS.stop(&id);
        return Ok(crate::installer::InstallOutcome::Stopped);
    }
    let ctx = context(&state);
    let version = app.package_info().version.to_string();
    blocking(move || {
        crate::installer::run(&id, &version, &ctx, test_build, &mut |progress| {
            let _ = on_progress.send(progress);
        })
    })
    .await?
}

/// A subscriber's or a webhook target's secret, made or set in the app (0.37.0, screens rework §8; events design D2's
/// note of 2026-11-16): the events CLI's own secret operation, which the CLI takes only from the app it checks started
/// it (the event service trusts that check), and which runs only once macOS has confirmed the device's owner (DA18 part
/// 2). A generated
/// value never reaches the window: Rust copies it to the pasteboard, concealed, clears it a minute later, and answers
/// with its receipt (H1). A secret address is checked as it arrives, handed to the CLI on stdin, and overwritten when the
/// call ends. On a Mac only. Off the main thread, as macOS's prompt waits for the person.
#[tauri::command]
pub async fn event_secret(
    secret: EventSecret,
    address: Option<SecretAddress>,
    state: State<'_, AppState>,
) -> Result<CliResult, AppError> {
    let ctx = context(&state);
    blocking(move || {
        event_secrets::run(
            &secret,
            address,
            &ctx,
            &crate::app_approvals::DEVICE_OWNER,
            &crate::pasteboard::GENERAL,
        )
    })
    .await?
}

/// One of the person's acts on a Mac (DA18 part 2, after the security review of phase 7b, H1): its own command, never a
/// `cli` call, so no other call shape skips macOS's prompt. `app_approvals::act` asks macOS for the device's owner, with
/// words Rust builds from the checked arguments, and only on its yes runs the events CLI; off a Mac it runs as before,
/// where the event service refuses the app as unattested.
fn person_act(
    call: Call,
    state: &State<'_, AppState>,
) -> impl FnOnce() -> Result<CliResult, AppError> {
    let ctx = context(state);
    move || {
        crate::app_approvals::act(
            &crate::app_approvals::DEVICE_OWNER,
            &call,
            ctx.platform,
            || run(&call, &ctx),
        )
    }
}

/// Binds a lane to an agent session (routing design B1's note): `lane bind <lane> --window <id>`, the lane's checked name
/// on the CLI's stdin, after macOS confirms the device's owner.
#[tauri::command]
pub async fn lane_bind(
    lane: LaneName,
    window: WindowId,
    state: State<'_, AppState>,
) -> Result<CliResult, AppError> {
    blocking(person_act(Call::LaneBind { lane, window }, &state)).await?
}

/// Turns Laya on (events design D2's note): `judge setup laya`, after macOS confirms the device's owner.
#[tauri::command]
pub async fn laya_setup(state: State<'_, AppState>) -> Result<CliResult, AppError> {
    blocking(person_act(Call::LayaSetup {}, &state)).await?
}

/// Try again on a webhook delivery that gave up (events design D7's note): `delivery resend <delivery>`, after macOS
/// confirms the device's owner.
#[tauri::command]
pub async fn delivery_resend(
    delivery_id: DeliveryId,
    state: State<'_, AppState>,
) -> Result<CliResult, AppError> {
    blocking(person_act(
        Call::EventsDeliveryResend { delivery_id },
        &state,
    ))
    .await?
}

/// Start sessions on (native sessions design 2026-11-21 §7.9): `integration set agent-sessions --start-sessions on`, a
/// loosening and the person's alone, after macOS confirms the device's owner. Off is a `cli` call, a tightening.
#[tauri::command]
pub async fn sessions_on(state: State<'_, AppState>) -> Result<CliResult, AppError> {
    blocking(person_act(Call::IntegrationSessionsOn {}, &state)).await?
}

/// Release on a started session's held summary (native sessions design 2026-11-21 §5.3): `session summary release <run>
/// <step>`, after macOS confirms the device's owner. Drop takes away, and is a `cli` call.
#[tauri::command]
pub async fn summary_release(
    run_id: RunId,
    step_id: StepId,
    state: State<'_, AppState>,
) -> Result<CliResult, AppError> {
    blocking(person_act(
        Call::EventsSessionSummary {
            answer: crate::allowlist::SummaryAnswer::Release,
            run_id,
            step_id,
        },
        &state,
    ))
    .await?
}

/// A Slack own app's client secret or a Resend key typed in Add an account (0.37.0, DA18): the channel's own call that
/// reads it on stdin (`provider_keys::channel_secret`), with the secret beside it, never in its words. On a Mac only. A
/// change it comes back with is recorded as `cli` records one, for the app's approval; a sign-in's link, as `cli` does,
/// for Open link. Off the main thread, as the channel's origin check can take two minutes on a busy Mac.
///
/// A change that comes back waiting keeps its secret in Rust for that approval (`provider_keys::HeldKeys`), so its answer
/// comes with no secret (`null`) and takes the held one; a timer drops it when its ten minutes are up.
#[tauri::command]
pub async fn channel_secret_call(
    call: Call,
    secret: Option<ProviderKey>,
    state: State<'_, AppState>,
) -> Result<CliResult, AppError> {
    let ctx = context(&state);
    let platform = ctx.platform;
    let prepared = state.prepared.clone();
    let asked = call.clone();
    // An answer the app prepared asks macOS for the person first, as a set of one does, in core's words (security review
    // of the set call): its secret is Rust's to hold, so it keeps this command of its own.
    let result = blocking(move || {
        if let Some(refused) = crate::approval_set::confirm_alone(
            &prepared,
            &crate::app_approvals::DEVICE_OWNER,
            &call,
            platform,
        )? {
            return Ok(refused);
        }
        provider_keys::channel_secret_run(&prepared, &call, secret, &ctx)
    })
    .await??;
    state.prepared.record(&asked, &result);
    links::SIGN_IN_LINKS.record(&asked, &result, platform, std::time::Instant::now());
    if matches!(result, CliResult::ApprovalPending { .. }) && asked.answers_app_approval().is_none()
    {
        provider_keys::purge_held_keys_later();
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The string literals of `const COMMANDS` in `build.rs`, in order.
    fn build_rs_commands() -> Vec<String> {
        let source = include_str!("../build.rs");
        let start = source
            .find("const COMMANDS")
            .expect("build.rs declares COMMANDS");
        let end = start + source[start..].find("];").expect("COMMANDS ends");
        regex::Regex::new(r#""([a-z_]+)""#)
            .expect("a pattern")
            .captures_iter(&source[start..end])
            .map(|capture| capture[1].to_string())
            .collect()
    }

    #[test]
    fn capabilities_grant_exactly_the_commands() {
        assert_eq!(NAMES.len(), 43);
        // 0.36.0's two, where the designer keeps a workflow's boxes (workflows design W20), then 0.37.0's: Describe it's
        // streaming call and its Stop (design 2026-10-29-describe-test-bench §1.11), a profile's path (WS37), a
        // folder's (WS38), the folder Agent Comms keeps for a project with none of its own (WS38's addendum), and
        // Claude's or Codex's sign-in in the background (screens rework §9), a subscriber's or target's secret in the
        // app (screens rework §8), the person's four other acts there, each its own command (DA18 part 2), a Slack
        // app's client secret or a Resend key typed in Add an account (DA18 part 1), a folder a read gave revealed in
        // Finder (Open its folder), and Claude Stream's link to add working folders (discover-projects §7.3), and Start
        // sessions on, the person's act behind macOS's prompt (native sessions §7.9).
        assert_eq!(
            &NAMES[NAMES.len() - 19..],
            &[
                "workflow_positions",
                "set_workflow_positions",
                "cli_stream",
                "cli_stream_cancel",
                "pick_profile_file",
                "open_profile_drop",
                "pick_folder",
                "project_home_folder",
                "ai_sign_in",
                "install_tools",
                "event_secret",
                "lane_bind",
                "laya_setup",
                "delivery_resend",
                "summary_release",
                "channel_secret_call",
                "reveal_folder",
                "open_working_folders_link",
                "sessions_on"
            ]
        );
        assert_eq!(build_rs_commands(), NAMES);
        let capability: serde_json::Value =
            serde_json::from_str(include_str!("../capabilities/default.json"))
                .expect("the capability file");
        assert_eq!(capability["windows"], serde_json::json!(["main"]));
        let mut granted: Vec<String> = capability["permissions"]
            .as_array()
            .expect("permissions")
            .iter()
            .map(|permission| permission.as_str().expect("a name").to_string())
            .collect();
        granted.sort();
        let mut expected: Vec<String> = [
            "core:event:allow-listen",
            "core:event:allow-unlisten",
            "core:window:allow-start-dragging",
            "core:window:allow-internal-toggle-maximize",
        ]
        .iter()
        .map(|name| name.to_string())
        .chain(
            NAMES
                .iter()
                .map(|name| format!("allow-{}", name.replace('_', "-"))),
        )
        .collect();
        expected.sort();
        assert_eq!(granted, expected);
    }

    /// The number of commands in words, as the three lists' own comments say it, for the count each one says.
    fn in_words(count: usize) -> String {
        const ONES: [&str; 10] = [
            "", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine",
        ];
        const TENS: [&str; 10] = [
            "", "ten", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety",
        ];
        assert!(
            (20..100).contains(&count),
            "a count from twenty to ninety-nine"
        );
        match count % 10 {
            0 => TENS[count / 10].to_string(),
            one => format!("{}-{}", TENS[count / 10], ONES[one]),
        }
    }

    /// `build.rs`, this file and the capability file each say how many commands there are: the count they list.
    #[test]
    fn the_lists_say_how_many_commands_there_are() {
        let said = format!("{} commands", in_words(NAMES.len()));
        assert!(
            include_str!("../build.rs").contains(&format!("The {said} the app answers")),
            "build.rs says {said}"
        );
        assert!(
            include_str!("commands.rs")
                .starts_with(&format!("//! The {said} the webview may invoke")),
            "commands.rs says {said}"
        );
        assert!(
            include_str!("../capabilities/default.json").contains(&format!("the app's {said}.")),
            "the capability file says {said}"
        );
    }

    #[test]
    fn every_command_is_built() {
        let source = include_str!("commands.rs");
        let commands = &source[..source.find("#[cfg(test)]").expect("the tests")];
        assert!(
            !commands.contains("not_built("),
            "a command still says it is not built"
        );
        assert_eq!(commands.matches("#[tauri::command]").count(), NAMES.len());
    }

    /// A command Tauri runs synchronously runs on the main thread, so one that waits freezes the whole window: asking
    /// macOS about the login item did, on a Mac whose login-items service had stopped answering (2026-10-24).
    #[test]
    fn the_commands_that_ask_the_system_about_the_login_item_are_not_run_on_the_main_thread() {
        let source = include_str!("commands.rs");
        let commands = &source[..source.find("#[cfg(test)]").expect("the tests")];
        // Each command's own code, from its `#[tauri::command]` to the next, without the comments: the next
        // command's doc comment comes before its attribute.
        let blocks: Vec<String> = commands
            .split("#[tauri::command]")
            .skip(1)
            .map(|block| {
                block
                    .lines()
                    .filter(|line| !line.trim_start().starts_with("//"))
                    .collect::<Vec<_>>()
                    .join("\n")
            })
            .collect();
        assert_eq!(blocks.len(), NAMES.len());
        let mut event_service = 0;
        for block in blocks {
            if block.contains("event_service::") {
                event_service += 1;
                assert!(
                    block.trim_start().starts_with("pub async fn ") && block.contains("blocking("),
                    "an event-service command waits for the supervisor, so it is async and off the main thread:\n{block}"
                );
            }
            if block.contains("settings::") || block.contains("login_item::") {
                assert!(
                    block.trim_start().starts_with("pub async fn "),
                    "a command that reaches the settings or the login item must be async:\n{block}"
                );
                assert!(
                    block.contains("blocking("),
                    "and do its work off the main thread:\n{block}"
                );
            }
        }
        assert_eq!(event_service, 7, "the event service's seven commands");
    }
}
