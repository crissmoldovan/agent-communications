//! A project's own folder, where it has none (the owner, 2026-11-14: "Does it have a custom folder? If not, it will use
//! a shared folder"): `~/Agent Comms/Projects/<project id>`, in the home folder, where Finder shows it. A project still
//! has at least one folder in the event service, so one with none of its own gets this one, made here and then checked
//! there like any other folder (workspaces design WS38, its addendum).
//!
//! - **Not `~/.agentcomms`,** which holds the updater's signing key, so a session working beside it could read it; and
//!   not inside Agent Comms' own folders, which the event service refuses.
//! - **No link is followed on the way.** `Agent Comms`, `Projects` or the project's own folder being a link is refused,
//!   so the folder made is where the words say, never wherever a link leads.
//! - **Only this account reads it:** the project's folder is made `0700`.
//! - **Asked again, it gives the folder back as it is,** with whatever is in it.

use crate::grammar;
use crate::ipc::AppError;
use crate::tenants::FolderPath;
use std::fs;
use std::io::ErrorKind;
use std::path::Path;

/// Where, under the home folder, Agent Comms keeps the folders of projects with none of their own.
pub const PARENT: [&str; 2] = ["Agent Comms", "Projects"];

/// Makes `<home>/Agent Comms/Projects/<project_id>` where it isn't there, and gives its real path, which the event
/// service takes as it is. `home` is the account's, as the app reads it (`PathEnv`).
pub fn make(home: &str, project_id: &str) -> Result<String, AppError> {
    if !grammar::project_id(project_id) {
        return Err(AppError::refused("that is not a project id"));
    }
    if home.is_empty() || !Path::new(home).is_absolute() {
        return Err(AppError::io("this Mac's home folder isn't known"));
    }
    // The home folder itself is taken at its real path: the rule about links is for the folders made in it.
    let mut folder = fs::canonicalize(home)
        .map_err(|error| AppError::io(format!("the home folder couldn't be read: {error}")))?;
    for step in PARENT {
        folder.push(step);
        folder_at(&folder, false)?;
    }
    folder.push(project_id);
    folder_at(&folder, true)?;
    // Each step was a plain folder when it was looked at; the whole path is still its own real path now.
    let real = fs::canonicalize(&folder).map_err(|error| cant_make(&folder, &error))?;
    if real != folder {
        return Err(is_a_link(&folder));
    }
    let text = real
        .to_str()
        .ok_or_else(|| AppError::refused(FOLDER_CANT_PASS))?;
    FolderPath::try_from(text)
        .map(String::from)
        .map_err(|_| AppError::refused(FOLDER_CANT_PASS))
}

const FOLDER_CANT_PASS: &str =
    "The project's folder has a path that can't be passed on safely. Rename the home folder's Agent Comms folder, or move it, and try again.";

/// `path` is a plain folder: there already, or made now, with `0700` when `private`. A link or a file there is refused.
fn folder_at(path: &Path, private: bool) -> Result<(), AppError> {
    match fs::symlink_metadata(path) {
        Ok(found) => plain_folder(path, &found),
        Err(error) if error.kind() == ErrorKind::NotFound => {
            #[cfg_attr(not(unix), allow(unused_mut))]
            let mut builder = fs::DirBuilder::new();
            #[cfg(unix)]
            if private {
                use std::os::unix::fs::DirBuilderExt;
                builder.mode(0o700);
            }
            #[cfg(not(unix))]
            let _ = private;
            match builder.create(path) {
                Ok(()) => Ok(()),
                // Made by something else since it was looked at: it is taken only if it is a plain folder.
                Err(error) if error.kind() == ErrorKind::AlreadyExists => {
                    let found =
                        fs::symlink_metadata(path).map_err(|error| cant_make(path, &error))?;
                    plain_folder(path, &found)
                }
                Err(error) => Err(cant_make(path, &error)),
            }
        }
        Err(error) => Err(cant_make(path, &error)),
    }
}

fn plain_folder(path: &Path, found: &fs::Metadata) -> Result<(), AppError> {
    if found.file_type().is_symlink() {
        Err(is_a_link(path))
    } else if found.is_dir() {
        Ok(())
    } else {
        Err(AppError::refused(format!(
            "{} is a file, not a folder. Move it, then try again.",
            path.display()
        )))
    }
}

fn is_a_link(path: &Path) -> AppError {
    AppError::refused(format!(
        "{} is a link. Agent Comms makes a project's folder only in plain folders: put a folder there instead, then try again.",
        path.display()
    ))
}

fn cant_make(path: &Path, error: &std::io::Error) -> AppError {
    AppError::io(format!("{} couldn't be made: {error}", path.display()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    /// The folder `make` gives for `project_id`, under a home already at its real path.
    fn folder_of(home: &Path, project_id: &str) -> PathBuf {
        let mut folder = home.to_path_buf();
        for step in PARENT {
            folder.push(step);
        }
        folder.push(project_id);
        folder
    }

    /// A temporary home, at its real path (macOS's temporary folder is reached through a link).
    fn temp_home() -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().expect("a temporary folder");
        let real = fs::canonicalize(dir.path()).expect("its real path");
        (dir, real)
    }

    fn text(path: &Path) -> &str {
        path.to_str().expect("a plain path")
    }

    #[test]
    #[cfg_attr(
        windows,
        ignore = "a folder's path is a Unix one: projects, and the event service that runs them, are not on Windows in this release"
    )]
    fn makes_the_project_folder_under_agent_comms_projects() {
        let (_dir, home) = temp_home();
        let made = make(text(&home), "acme-notes").expect("made");
        let expected = folder_of(&home, "acme-notes");
        assert_eq!(made, text(&expected));
        assert_eq!(
            expected,
            home.join("Agent Comms").join("Projects").join("acme-notes")
        );
        assert!(expected.is_dir());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&expected)
                .expect("its metadata")
                .permissions()
                .mode();
            assert_eq!(mode & 0o777, 0o700, "only this account reads it");
        }
    }

    #[test]
    #[cfg_attr(
        windows,
        ignore = "a folder's path is a Unix one: projects, and the event service that runs them, are not on Windows in this release"
    )]
    fn asked_again_it_gives_the_same_folder_back_as_it_is() {
        let (_dir, home) = temp_home();
        let first = make(text(&home), "notes").expect("made");
        fs::write(Path::new(&first).join("kept.txt"), "a person's file").expect("a file in it");
        let second = make(text(&home), "notes").expect("given back");
        assert_eq!(first, second);
        assert_eq!(
            fs::read_to_string(Path::new(&second).join("kept.txt")).expect("still there"),
            "a person's file"
        );
        // Another project beside it shares the parent folders.
        let other = make(text(&home), "billing").expect("made");
        assert_eq!(
            Path::new(&other).parent(),
            Path::new(&first).parent(),
            "one Projects folder"
        );
    }

    #[test]
    fn refuses_what_is_not_a_project_id_and_makes_nothing() {
        let (_dir, home) = temp_home();
        let too_long = "p".repeat(65);
        for bad in [
            "",
            "-notes",
            "Notes",
            "notes/../..",
            "..",
            ".",
            "a/b",
            "notes site",
            "notes\n",
            "--json",
            too_long.as_str(),
        ] {
            let refused = make(text(&home), bad).expect_err(bad);
            assert_eq!(refused.code, "APP_REFUSED", "{bad:?}");
        }
        assert!(
            !home.join("Agent Comms").exists(),
            "nothing is made for an id that isn't one"
        );
    }

    #[cfg(unix)]
    #[test]
    fn refuses_a_link_at_any_step_and_makes_nothing_where_it_leads() {
        use std::os::unix::fs::symlink;
        // `Agent Comms` a link.
        let (_dir, home) = temp_home();
        let elsewhere = home.join("elsewhere");
        fs::create_dir(&elsewhere).expect("a folder elsewhere");
        symlink(&elsewhere, home.join("Agent Comms")).expect("a link");
        let refused = make(text(&home), "notes").expect_err("a linked Agent Comms");
        assert_eq!(refused.code, "APP_REFUSED");
        assert!(refused.message.contains("is a link"), "{}", refused.message);
        assert!(
            !elsewhere.join("Projects").exists(),
            "nothing made through the link"
        );

        // `Projects` a link.
        let (_dir, home) = temp_home();
        let elsewhere = home.join("elsewhere");
        fs::create_dir(&elsewhere).expect("a folder elsewhere");
        fs::create_dir(home.join("Agent Comms")).expect("Agent Comms");
        symlink(&elsewhere, home.join("Agent Comms").join("Projects")).expect("a link");
        let refused = make(text(&home), "notes").expect_err("a linked Projects");
        assert_eq!(refused.code, "APP_REFUSED");
        assert!(
            !elsewhere.join("notes").exists(),
            "nothing made through the link"
        );

        // The project's own folder a link.
        let (_dir, home) = temp_home();
        let elsewhere = home.join("elsewhere");
        fs::create_dir(&elsewhere).expect("a folder elsewhere");
        fs::create_dir_all(home.join("Agent Comms").join("Projects")).expect("Projects");
        symlink(&elsewhere, folder_of(&home, "notes")).expect("a link");
        let refused = make(text(&home), "notes").expect_err("a linked project folder");
        assert_eq!(refused.code, "APP_REFUSED");
    }

    #[test]
    fn refuses_a_file_where_a_folder_goes() {
        let (_dir, home) = temp_home();
        fs::write(home.join("Agent Comms"), "not a folder").expect("a file");
        let refused = make(text(&home), "notes").expect_err("a file");
        assert_eq!(refused.code, "APP_REFUSED");
        assert!(refused.message.contains("is a file"), "{}", refused.message);
    }

    #[test]
    fn a_home_that_is_unknown_is_said() {
        for home in ["", "relative/home"] {
            let refused = make(home, "notes").expect_err(home);
            assert_eq!(refused.code, "APP_IO", "{home:?}");
        }
    }
}
