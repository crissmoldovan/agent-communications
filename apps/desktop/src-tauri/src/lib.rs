//! Agent Comms: a tray app that shows this machine's agent-communications. It never sends, posts or approves.

pub mod account_changes;
pub mod activity_retention;
pub mod ai_sign_in;
pub mod allowlist;
pub mod app_approvals;
pub mod approval_set;
pub mod backups;
pub mod bench;
pub mod build_info;
pub mod channel_install;
pub mod commands;
pub mod connections;
pub mod deeplink;
pub mod direct_reads;
pub mod event_secrets;
pub mod event_service;
pub mod grammar;
pub mod installer;
pub mod ipc;
pub mod kill_guard;
pub mod label;
pub mod launchers;
pub mod links;
pub mod login_item;
pub mod mcp_connections;
pub mod pasteboard;
pub mod paths;
pub mod positions;
pub mod profile_file;
pub mod project_home;
pub mod provider_keys;
pub mod rule_editor;
pub mod runner;
pub mod search;
pub mod settings;
pub mod sign_in;
pub mod taking;
pub mod tenants;
pub mod terminal;
pub mod tray;
pub mod updater;
pub mod version;
pub mod window;

use paths::FolderOverrides;
use std::sync::{Arc, Mutex};

/// What the commands share: the folder overrides from Settings, loaded from `settings.json` at start (`settings`), the
/// approvals the app's own previews wait on (`terminal::Prepared`), and the streaming calls running (0.37.0,
/// `runner::Streams`), which `cli_stream_cancel` stops.
#[derive(Default)]
pub struct AppState {
    pub overrides: Mutex<FolderOverrides>,
    pub prepared: Arc<terminal::Prepared>,
    pub streams: Arc<runner::Streams>,
}

/// Starts the app: its plugins, its state, its thirty-eight commands, the main window (`window::build_main`), the tray,
/// the deep links, the updater and the event service's supervisor (`event_service`).
pub fn run() {
    let builder = tauri::Builder::default();
    // First, on Windows and Linux: a second launch hands its arguments, and any agentcomms:// link in them, to this
    // copy, and shows it. macOS keeps one copy itself and hands it later links through the deep-link plugin's
    // open-url, so the plugin, whose socket another local user could reach, is not used there.
    #[cfg(not(target_os = "macos"))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
        window::show(app)
    }));
    let builder = builder.plugin(tauri_plugin_deep_link::init());
    // Only in a copy built with the updater key (DA8).
    let builder = if updater::UPDATER_ON {
        builder.plugin(tauri_plugin_updater::Builder::new().build())
    } else {
        builder
    };
    // Task 6's plugins, used from Rust only: the capability file grants the webview none of their commands.
    let builder = builder
        .plugin(
            tauri_plugin_opener::Builder::new()
                .open_js_links_on_click(false)
                .build(),
        )
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_dialog::init());
    // The login item is SMAppService's on macOS (`login_item`), and autostart's everywhere else.
    #[cfg(not(target_os = "macos"))]
    let builder = builder.plugin(tauri_plugin_autostart::Builder::new().build());
    #[cfg(target_os = "macos")]
    let builder = builder
        .menu(window::app_menu)
        .on_menu_event(window::on_menu_event);
    builder
        .manage(AppState::default())
        .manage(updater::Updates::default())
        .manage(deeplink::DeepLinks::default())
        .manage(event_service::EventService::default())
        .invoke_handler(tauri::generate_handler![
            commands::installation,
            commands::cli,
            commands::open_in_terminal,
            commands::revoke_preview,
            commands::copy_text,
            commands::open_link,
            commands::open_profile,
            commands::get_settings,
            commands::set_folders,
            commands::set_login_item,
            commands::updater_state,
            commands::check_for_updates,
            commands::install_update,
            commands::take_deep_link,
            commands::event_service_state,
            commands::set_event_service,
            commands::event_service_retry,
            commands::restart_event_service,
            commands::answer_first_start,
            commands::open_full_disk_access,
            commands::answer_quit,
            commands::provider_key_set,
            commands::linear_key_call,
            commands::app_build,
            commands::workflow_positions,
            commands::set_workflow_positions,
            commands::cli_stream,
            commands::cli_stream_cancel,
            commands::pick_profile_file,
            commands::open_profile_drop,
            commands::pick_folder,
            commands::project_home_folder,
            commands::ai_sign_in,
            commands::install_tools,
            commands::event_secret,
            commands::lane_bind,
            commands::laya_setup,
            commands::delivery_resend,
            commands::summary_release,
            commands::channel_secret_call,
            commands::reveal_folder,
            commands::open_working_folders_link,
            commands::sessions_on,
        ])
        .on_window_event(window::on_window_event)
        .setup(|app| {
            settings::load_into_state(app.handle());
            window::build_main(app.handle())?;
            tray::build(app.handle())?;
            deeplink::listen(app.handle());
            updater::start(app.handle());
            event_service::start(app.handle());
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Agent Comms could not start")
        .run(window::on_run_event);
}

#[cfg(test)]
mod tests {
    /// The table `name` heads in `manifest`, through the line before the next table.
    fn table<'a>(manifest: &'a str, name: &str) -> &'a str {
        let start = manifest
            .find(&format!("\n{name}\n"))
            .unwrap_or_else(|| panic!("Cargo.toml has {name}"));
        let rest = &manifest[start + 1..];
        let end = rest[1..].find("\n[").map_or(rest.len(), |at| at + 1);
        &rest[..end]
    }

    /// macOS keeps one copy of the app itself, and hands it every later link (DA16, after review): the single-instance
    /// plugin, whose socket another local user can reach in a shared temporary folder, is not built for it.
    #[test]
    fn single_instance_is_left_out_on_macos() {
        let manifest = include_str!("../Cargo.toml");
        assert!(table(manifest, "[dependencies]")
            .find("tauri-plugin-single-instance")
            .is_none());
        assert!(table(
            manifest,
            "[target.'cfg(not(target_os = \"macos\"))'.dependencies]"
        )
        .contains(
            "tauri-plugin-single-instance = { version = \"2.5\", features = [\"deep-link\"] }"
        ));
        assert_eq!(manifest.matches("tauri-plugin-single-instance").count(), 1);
        let source = include_str!("lib.rs");
        let registered = source
            .find(".plugin(tauri_plugin_single_instance::init(")
            .expect("registered");
        let guard = source[..registered]
            .rfind("#[cfg(not(target_os = \"macos\"))]")
            .expect("a guard");
        assert!(
            !source[guard..registered].contains(';'),
            "the guard is on the registration itself"
        );
    }
}
