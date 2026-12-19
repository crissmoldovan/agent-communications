//! A profile, from a file anywhere on this Mac (workspaces design WS37). The window only ever gets a path, and Rust checks
//! it as a closed word (`ProfilePath`), because the file holds a client secret: `org add` reads it, at prepare and again
//! at the claim, with the same preview and approval as ever.
//!
//! - **Picking** is a native dialog from Rust. The capability file still grants the page no plugin. The same dialog
//!   picks a folder for Add a project's A folder on this Mac (workspaces design WS38), and gives only its path.
//! - **Dragging can't happen in the main window:** its drop handler is off so that the designer's palette works, and a
//!   drop on the page hands the page a file's contents with no path (`window::build_main`). So Add workspace opens a
//!   small window of its own, with Tauri's handler on, whose drop event this takes, keeping only the path. Its page is
//!   static words: it runs no script, and no capability names it.

use crate::tenants::{FolderPath, ProfilePath};
use crate::window::{is_app_origin, MAIN};
use serde::Serialize;
use std::path::PathBuf;
use tauri::webview::NewWindowResponse;
use tauri::{
    AppHandle, DragDropEvent, Emitter, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_dialog::DialogExt;

/// The drop window's label, which the capability file does not name, so it may call nothing.
pub const PROFILE_DROP: &str = "profile-drop";

/// What the main window hears when a profile is dropped on the small one.
pub const PROFILE_DROPPED: &str = "profile-file-dropped";

/// What the main window hears when what landed on the small one can't be taken, and why.
pub const PROFILE_REFUSED: &str = "profile-file-refused";

const PATH_CANT_PASS: &str =
    "That file's path can't be passed on safely. Rename it or move it, and try again.";
const ONLY_ONE: &str = "Give one file at a time: a profile is a single file.";

#[derive(Clone, Serialize)]
struct Dropped {
    path: String,
}

#[derive(Clone, Serialize)]
struct Refused {
    reason: &'static str,
}

/// The path of what was dropped or picked: exactly one, valid as a `ProfilePath`. Anything else is refused, in words a
/// person can act on, so that it never reads as though nothing happened.
pub fn profile_path(paths: &[PathBuf]) -> Result<String, &'static str> {
    let [only] = paths else {
        return Err(ONLY_ONE);
    };
    let text = only.to_str().ok_or(PATH_CANT_PASS)?;
    ProfilePath::try_from(text)
        .map(|path| path.as_str().to_string())
        .map_err(|_| PATH_CANT_PASS)
}

/// A folder's path as the dialog gave it, valid as a `FolderPath`, or why not, in words a person can act on.
pub fn folder_path(path: &std::path::Path) -> Result<String, &'static str> {
    let text = path.to_str().ok_or(FOLDER_CANT_PASS)?;
    FolderPath::try_from(text)
        .map(|path| path.as_str().to_string())
        .map_err(|_| FOLDER_CANT_PASS)
}

const FOLDER_CANT_PASS: &str =
    "That folder's path can't be passed on safely. Rename it or move it, and try again.";

/// Choose folder… (WS38): the same native dialog, in its folder mode, off the main thread as `pick` is. Cancel is `None`.
pub fn pick_folder(app: &AppHandle) -> Result<Option<String>, &'static str> {
    let Some(picked) = app.dialog().file().blocking_pick_folder() else {
        return Ok(None);
    };
    let path = picked.into_path().map_err(|_| FOLDER_CANT_PASS)?;
    folder_path(&path).map(Some)
}

/// Choose file…: blocks until the person answers, so it runs off the main thread (`commands::pick_profile_file`). Cancel
/// is `None`; a file it can't take is why not.
pub fn pick(app: &AppHandle) -> Result<Option<String>, &'static str> {
    let Some(picked) = app
        .dialog()
        .file()
        .add_filter("Agent Comms profile", &["json"])
        .blocking_pick_file()
    else {
        return Ok(None);
    };
    let path = picked.into_path().map_err(|_| PATH_CANT_PASS)?;
    profile_path(&[path]).map(Some)
}

/// What one of the small window's events comes to.
#[derive(Debug, PartialEq)]
enum DropOutcome {
    /// A profile's path, for the main window, and the small one's work is done.
    Took(String),
    /// Something else landed. It stays open to try again, and the main window says why.
    Refused(&'static str),
    /// Not a drop: a hover, a move, a focus.
    Nothing,
}

fn drop_outcome(event: &WindowEvent) -> DropOutcome {
    let WindowEvent::DragDrop(DragDropEvent::Drop { paths, .. }) = event else {
        return DropOutcome::Nothing;
    };
    match profile_path(paths) {
        Ok(path) => DropOutcome::Took(path),
        Err(reason) => DropOutcome::Refused(reason),
    }
}

/// Opens the small window, or brings it forward when it is open already. It takes one good drop, says so to the main
/// window, and closes; a drop that is no profile's path leaves it open, to try again, and the main window says why.
pub fn open_drop(app: &AppHandle) -> tauri::Result<()> {
    if let Some(window) = app.get_webview_window(PROFILE_DROP) {
        return window.set_focus();
    }
    let window = WebviewWindowBuilder::new(
        app,
        PROFILE_DROP,
        WebviewUrl::App("profile-drop.html".into()),
    )
    .title("Drop the profile here")
    .inner_size(420.0, 240.0)
    .resizable(false)
    .on_navigation(is_app_origin)
    .on_new_window(|_, _| NewWindowResponse::Deny)
    .on_download(|_, _| false)
    .build()?;
    let handle = app.clone();
    let closing = window.clone();
    window.on_window_event(move |event| match drop_outcome(event) {
        DropOutcome::Took(path) => {
            let _ = handle.emit_to(MAIN, PROFILE_DROPPED, Dropped { path });
            let _ = closing.close();
        }
        DropOutcome::Refused(reason) => {
            let _ = handle.emit_to(MAIN, PROFILE_REFUSED, Refused { reason });
        }
        DropOutcome::Nothing => {}
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    use tauri::PhysicalPosition;

    fn dropped(paths: &[&str]) -> WindowEvent {
        WindowEvent::DragDrop(DragDropEvent::Drop {
            paths: paths.iter().map(PathBuf::from).collect(),
            position: PhysicalPosition::new(0.0, 0.0),
        })
    }

    #[test]
    fn profile_path_takes_one_path_and_says_why_not() {
        let path = "/example/Downloads/acme profile (1) é.json";
        assert_eq!(profile_path(&[PathBuf::from(path)]), Ok(path.to_string()));
        assert_eq!(profile_path(&[]), Err(ONLY_ONE));
        assert_eq!(
            profile_path(&[PathBuf::from("/a.json"), PathBuf::from("/b.json")]),
            Err(ONLY_ONE)
        );
        assert_eq!(
            profile_path(&[PathBuf::from("relative.json")]),
            Err(PATH_CANT_PASS)
        );
        assert_eq!(
            profile_path(&[PathBuf::from("/a/../b.json")]),
            Err(PATH_CANT_PASS)
        );
    }

    #[test]
    fn a_picked_folder_passes_whole_or_says_why_not() {
        let folder = "/example/home/work/acme site [1] é";
        assert_eq!(folder_path(&PathBuf::from(folder)), Ok(folder.to_string()));
        for bad in ["relative/folder", "/a/../b", "/a/./b", "/a/", "/"] {
            assert_eq!(
                folder_path(&PathBuf::from(bad)),
                Err(FOLDER_CANT_PASS),
                "{bad}"
            );
        }
    }

    #[test]
    fn the_small_window_takes_a_good_drop_says_why_of_another_and_ignores_the_rest() {
        let good = "/example/Downloads/acme.json";
        assert_eq!(
            drop_outcome(&dropped(&[good])),
            DropOutcome::Took(good.to_string())
        );
        assert_eq!(
            drop_outcome(&dropped(&[good, "/example/b.json"])),
            DropOutcome::Refused(ONLY_ONE)
        );
        assert_eq!(
            drop_outcome(&dropped(&["/a/../b.json"])),
            DropOutcome::Refused(PATH_CANT_PASS)
        );
        assert_eq!(
            drop_outcome(&WindowEvent::DragDrop(DragDropEvent::Leave)),
            DropOutcome::Nothing
        );
        assert_eq!(
            drop_outcome(&WindowEvent::DragDrop(DragDropEvent::Enter {
                paths: vec![PathBuf::from(good)],
                position: PhysicalPosition::new(0.0, 0.0),
            })),
            DropOutcome::Nothing,
            "a hover isn't a drop, whatever it is over"
        );
        assert_eq!(
            drop_outcome(&WindowEvent::Focused(true)),
            DropOutcome::Nothing
        );
    }

    /// Every capability there is, read from the folder Tauri reads: a new file naming the small window, or a window
    /// pattern that takes it in, would grant its page the app's commands.
    #[test]
    fn no_capability_reaches_the_drop_window() {
        let folder = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("capabilities");
        let mut read = 0;
        for entry in std::fs::read_dir(&folder).expect("the capabilities folder") {
            let path = entry.expect("an entry").path();
            assert_eq!(
                path.extension().and_then(|ext| ext.to_str()),
                Some("json"),
                "{path:?}: a capability this test can't read"
            );
            let text = std::fs::read_to_string(&path).expect("the capability file");
            let capability: serde_json::Value = serde_json::from_str(&text).expect("JSON");
            for field in ["windows", "webviews"] {
                for label in capability[field].as_array().into_iter().flatten() {
                    let label = label.as_str().expect("a label");
                    assert_ne!(label, PROFILE_DROP, "{path:?} names the small window");
                    assert!(!label.contains('*'), "{path:?}: {label} takes it in");
                }
            }
            let granted = capability["permissions"].as_array().expect("a list");
            assert!(
                granted
                    .iter()
                    .all(|name| !name.as_str().is_some_and(|name| name.starts_with("dialog"))),
                "{path:?} grants the page the dialog plugin"
            );
            read += 1;
        }
        assert!(read > 0, "no capability was read");
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).expect("tauri.conf.json");
        assert!(
            config["app"]["security"]["capabilities"]
                .as_array()
                .into_iter()
                .flatten()
                .all(|each| each.is_string()),
            "a capability written inline in tauri.conf.json goes unread here"
        );
    }

    #[test]
    fn the_main_window_keeps_its_handler_off() {
        let source = include_str!("window.rs");
        let build = &source[source.find("pub fn build_main(").expect("build_main")..];
        assert!(build.contains(".disable_drag_drop_handler()"));
    }
}
