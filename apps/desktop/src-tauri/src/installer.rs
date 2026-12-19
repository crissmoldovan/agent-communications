//! First run's install, step 1 of 2 (screens rework design 2026-11-16 §9: "run the installer from the app"; desktop
//! design DA4, as amended in this branch): Install on the first-run screen runs core's `install` through `npx`, which
//! puts Agent Comms' tools on this Mac — core's runtime, verified, and its launcher — and registers nothing. Step 2,
//! adding Agent Comms to Claude Code, is the installed launcher's `mcp install`, approved in the app like any other
//! (`McpInstall` then `McpInstallApproved`, the J2 card), never this. What runs here, and how, is fixed in Rust:
//!
//! - **One fixed command:** `npx -y <PACKAGE>@<version> install --json` and the folder pins every call carries. The
//!   version is this app's own (it must read as one); `--json` so its answer is read as data. The folder pins are the
//!   folders Settings → Folders names, which the person sets in the window: they are the app's own for every call it
//!   makes, and the command shown to copy carries the same ones. Nothing else in it comes from the window: the window
//!   names only the run (a UUID it made, never a word of the command) and whether to stop it.
//! - **Never the app's child** (M1, as `ai_sign_in` runs a sign-in): `/bin/sh` starts it in the background and waits for
//!   it, so the parent of everything it runs is `sh`, not Agent Comms, and core's `desktopAppOrigin` never takes any of
//!   it for the app. The words go to `sh` as its arguments, never as a line it parses.
//! - **Found only where nobody else can put a program:** `npx` and `node` side by side in a folder of `PATH` as the app
//!   has it, then of Homebrew's or the official Node installer's (`NPX_FOLDERS`) — a folder `ai_sign_in::trusted_folder`
//!   takes (absolute, not temporary, yours or root's, writable by neither group nor others). Then each, with every link
//!   followed, must be a file that is yours or root's, and every folder above it the same up to where its path meets
//!   that folder's (Homebrew's `bin/npx` is `lib/node_modules/npm/bin/npx-cli.js`: each folder up to `/opt/homebrew`
//!   is checked); `npx` must be npm's
//!   own script (`npx-cli.js`), and what runs is that `node` running that script, by those real paths, so nothing
//!   looks for `node` on `PATH` to start it. Never a path from the window. None found: the command is shown to copy.
//! - **Its surroundings:** the filtered environment every child of the app gets (`runner::child_env`), `NO_COLOR`, and
//!   `AGENT_COMMS_UPDATE_CHECK=off`, so core hands no update check to a detached child that would outlive Stop; and `/`
//!   as its folder, so no `.npmrc` or `node_modules` of whatever folder the app was started in is read.
//! - **Its output is data.** Each stderr line, capped, is matched against a closed list of what the steps look like
//!   (`progress_of`); the window gets only a step and its state. Its answer is stdout's last line, kept whole up to
//!   `STDOUT_KEPT`: core's JSON envelope (`outcome_of`). Only a failure's message from that envelope reaches the window,
//!   cleared of control and direction characters and cut short; an answer that is not an envelope is a plain failure,
//!   and no raw JSON is ever shown.
//! - **One run at a time; Stop ends it** — its whole process group, whether or not its first program has ended — and so
//!   does the bound (`INSTALL_BOUND`) and quitting the app (`end_all`: SIGTERM, then SIGKILL after `QUIT_GRACE`).
//! - **Only where nothing is installed yet:** refused when anything is at `<data>/launch/core` (core refuses there too,
//!   since changing an install is an update). Afterwards the screen reads `installation` again, as it does every few
//!   seconds: `<data>/launch/core` there is what says it is installed.
//!
//! On macOS only, and never in the test build. Elsewhere the command is shown.

use crate::ipc::AppError;
use crate::paths::{Folders, Platform};
use serde::Serialize;
#[cfg(unix)]
use std::ffi::OsStr;
use std::ffi::OsString;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, LazyLock, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

/// The package the command installs: core, which installs the rest as the person adds accounts.
pub const PACKAGE: &str = "@agentcomms/core";

/// Where `npx` is looked for after `PATH`: Homebrew's (Apple silicon, then Intel's, which is also the official Node
/// installer's).
pub const NPX_FOLDERS: [&str; 2] = ["/opt/homebrew/bin", "/usr/local/bin"];

/// How long an install may take before it is ended: fetching from npm on a slow connection, twice over.
pub const INSTALL_BOUND: Duration = Duration::from_secs(15 * 60);

/// How long a quit waits for the install's group to end after SIGTERM before it sends SIGKILL.
pub const QUIT_GRACE: Duration = Duration::from_secs(2);

/// What runs the program: in the background, so its parent is `sh` and never the app, and waited for, so `sh` ends with
/// the program's own exit (`ai_sign_in`'s, word for word).
const SH: &str = "/bin/sh";
const IN_THE_BACKGROUND: &str = "\"$@\" & wait \"$!\"";

/// The longest stderr line read: a longer one is cut there.
const LINE_CAP: usize = 4096;

/// The longest stdout line kept whole: core's answer, the envelope it prints last, however long its message is.
const STDOUT_KEPT: usize = 256 * 1024;

/// The most lines read from either stream: past it, what is printed is drained and not looked at.
const LINES_MOST: usize = 5000;

/// How much of a failure's message reaches the window.
const LAST_LINE_SHOWN: usize = 300;

/// How often the wait looks whether the install has ended or been stopped.
const POLL: Duration = Duration::from_millis(100);

/// One of the install's steps, as the screen lists them. Closed: no word of the program's own reaches it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Step {
    /// npx fetches core to run it.
    Fetch,
    /// Core checks the release's provenance.
    Check,
    /// Core's verified runtime and its launcher are put on this Mac.
    Install,
}

/// Where a step stands.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum StepState {
    Running,
    Done,
}

/// One frame of progress: a step and where it stands.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct Progress {
    pub step: Step,
    pub state: StepState,
}

/// How an install ended. Closed, but for a failure's message, which is core's, and the command to copy, which is the
/// app's own.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(
    tag = "outcome",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum InstallOutcome {
    /// It ended well: the screen reads the installation again, then asks to add Agent Comms to Claude Code.
    Installed,
    /// Core asked a person's yes, and installed nothing: `command` is shown to run.
    NeedsYes { command: String },
    /// No `npx` was found where the app looks, or this is not macOS: `command` is shown to run.
    NotFound { command: String },
    /// It ended with `exit` (null for a signal), and core's message, or none.
    Failed {
        exit: Option<i32>,
        line: Option<String>,
    },
    /// It ran past `INSTALL_BOUND` and was ended.
    TimedOut,
    /// The person stopped it, or quit.
    Stopped,
}

/// Whether `version` reads as the version core is pinned to: `major.minor.patch`, with an optional pre-release of
/// letters, digits, dots and hyphens; nothing else, so it can be no option and no other package.
pub fn pinned_version(version: &str) -> bool {
    static VERSION: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(r"^(?:0|[1-9][0-9]{0,4})\.(?:0|[1-9][0-9]{0,4})\.(?:0|[1-9][0-9]{0,5})(?:-[0-9A-Za-z][0-9A-Za-z.-]{0,40})?$")
            .expect("the version pattern")
    });
    VERSION.is_match(version)
}

/// What `npx` is given: `-y`, core pinned to `version`, `install --json`, then the folder pins. Refused when `version`
/// does not read as one.
pub fn npx_words(version: &str, folders: &Folders) -> Result<Vec<String>, AppError> {
    if !pinned_version(version) {
        return Err(AppError::refused(format!(
            "this app's version, {version:?}, does not read as one core can be pinned to"
        )));
    }
    let mut words: Vec<String> = vec![
        "-y".into(),
        format!("{PACKAGE}@{version}"),
        "install".into(),
        "--json".into(),
    ];
    words.extend(folders.pins());
    Ok(words)
}

/// The command to copy where the app cannot run it: exactly what it would run, `npx` and its words, each a POSIX word.
pub fn shown_command(version: &str, folders: &Folders) -> Result<String, AppError> {
    let words = npx_words(version, folders)?;
    Ok(std::iter::once("npx".to_string())
        .chain(words.iter().map(|word| crate::terminal::posix_word(word)))
        .collect::<Vec<_>>()
        .join(" "))
}

/// `node` and npm's `npx` script, as found: their real paths, with every link followed, which is what runs.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Found {
    pub node: PathBuf,
    pub npx: PathBuf,
}

/// What `/bin/sh` is given to run the install: its background line, `sh` as its name, then `node`, npm's `npx` script
/// and `npx`'s words. Refused when either path is not absolute UTF-8.
pub fn spawn_words(found: &Found, npx: &[String]) -> Result<Vec<String>, AppError> {
    let full = |path: &Path| {
        path.is_absolute()
            .then(|| path.to_str())
            .flatten()
            .map(str::to_string)
            .ok_or_else(|| AppError::refused("node's or npx's path is not a full path"))
    };
    let mut words = vec![
        SH.to_string(),
        "-c".to_string(),
        IN_THE_BACKGROUND.to_string(),
        "sh".to_string(),
        full(&found.node)?,
        full(&found.npx)?,
    ];
    words.extend(npx.iter().cloned());
    Ok(words)
}

/// Whether `path` is a file that may be run: one with an execute bit.
#[cfg(unix)]
fn runnable(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(path)
        .is_ok_and(|metadata| metadata.is_file() && metadata.permissions().mode() & 0o111 != 0)
}

/// Whether `at` is yours or root's, and writable by neither group nor others.
#[cfg(unix)]
fn closed(at: &Path, uid: u32) -> bool {
    use std::os::unix::fs::{MetadataExt, PermissionsExt};
    std::fs::metadata(at).is_ok_and(|metadata| {
        (metadata.uid() == uid || metadata.uid() == 0) && metadata.permissions().mode() & 0o022 == 0
    })
}

/// `path`'s real file, with every link followed, when it is a file that is yours or root's, and every folder above it
/// is too, none writable by group or others, up to where its path meets `folder`'s, the trusted folder it was found in
/// (`/` when they meet nowhere sooner).
#[cfg(unix)]
fn trusted_program(path: &Path, folder: &Path, uid: u32) -> Option<PathBuf> {
    let real = std::fs::canonicalize(path).ok()?;
    let trusted = std::fs::canonicalize(folder).ok()?;
    if !real.is_file() || !closed(&real, uid) {
        return None;
    }
    for above in real.ancestors().skip(1) {
        if !closed(above, uid) {
            return None;
        }
        if trusted.starts_with(above) {
            return Some(real);
        }
    }
    None
}

/// `node` and npm's `npx` script, found where nobody else can put a program: each absolute folder of `path`, then
/// `NPX_FOLDERS` (or `fixed`, in a test), whichever first holds a runnable `npx` and `node` in a folder `trusted_folder`
/// takes, each a program `trusted_program` takes, `npx` npm's own script. None when there is none.
#[cfg(unix)]
pub fn find_npx(
    path: Option<&OsStr>,
    fixed: &[PathBuf],
    uid: u32,
    temporary: &[PathBuf],
) -> Option<Found> {
    let on_path = path
        .into_iter()
        .flat_map(std::env::split_paths)
        .filter(|folder| folder.is_absolute());
    on_path.chain(fixed.iter().cloned()).find_map(|folder| {
        if !crate::ai_sign_in::trusted_folder(&folder, uid, temporary) {
            return None;
        }
        let (npx, node) = (folder.join("npx"), folder.join("node"));
        if !runnable(&npx) || !runnable(&node) {
            return None;
        }
        let npx = trusted_program(&npx, &folder, uid)?;
        let node = trusted_program(&node, &folder, uid)?;
        (npx.file_name() == Some(OsStr::new("npx-cli.js"))).then_some(Found { node, npx })
    })
}

/// What a stderr line of the install says of its steps, if anything: core checking the release's provenance, verifying
/// it, putting it on this Mac, and writing its launcher, as core's `install` says each. Matched against fixed words
/// only; the line itself goes nowhere.
pub fn progress_of(line: &str) -> Vec<Progress> {
    let lower = line.to_ascii_lowercase();
    let running = |step| Progress {
        step,
        state: StepState::Running,
    };
    let done = |step| Progress {
        step,
        state: StepState::Done,
    };
    if lower.starts_with("checking the provenance of core ") {
        return vec![done(Step::Fetch), running(Step::Check)];
    }
    if lower.starts_with("verified core ") {
        return vec![done(Step::Fetch), done(Step::Check), running(Step::Install)];
    }
    if lower.starts_with("installing core ") {
        return vec![running(Step::Install)];
    }
    if lower == "wrote the launcher" {
        return vec![done(Step::Fetch), done(Step::Check), done(Step::Install)];
    }
    Vec::new()
}

/// `text` with every control and direction-changing character taken out, then cut to `LAST_LINE_SHOWN` characters.
pub fn shown_text(text: &str) -> String {
    let format = |c: char| {
        matches!(
            c,
            '\u{061C}' | '\u{200B}'..='\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2060}'..='\u{2069}' | '\u{FEFF}'
        )
    };
    text.chars()
        .filter(|c| !c.is_control() && !format(*c))
        .take(LAST_LINE_SHOWN)
        .collect::<String>()
        .trim()
        .to_string()
}

/// How the install ended, from its exit and stdout's last line, core's envelope: `ok` true is installed; core's
/// `APPROVAL_PENDING` needs a person's yes; anything else a failure with the envelope's message, as `shown_text` makes
/// it. A last line that is no envelope is a failure with no message: nothing of it is shown.
pub fn outcome_of(exit: Option<i32>, last_line: Option<&str>, command: &str) -> InstallOutcome {
    let envelope = last_line
        .map(str::trim)
        .filter(|line| line.starts_with('{'))
        .and_then(|line| serde_json::from_str::<serde_json::Value>(line).ok())
        .filter(serde_json::Value::is_object);
    let Some(envelope) = envelope else {
        return InstallOutcome::Failed { exit, line: None };
    };
    let error = envelope.get("error");
    let code = error
        .and_then(|error| error.get("code"))
        .and_then(serde_json::Value::as_str);
    if code == Some("APPROVAL_PENDING") {
        return InstallOutcome::NeedsYes {
            command: command.to_string(),
        };
    }
    if exit == Some(0) && envelope.get("ok").and_then(serde_json::Value::as_bool) == Some(true) {
        return InstallOutcome::Installed;
    }
    let line = error
        .and_then(|error| error.get("message"))
        .and_then(serde_json::Value::as_str)
        .map(shown_text)
        .filter(|line| !line.is_empty());
    InstallOutcome::Failed { exit, line }
}

/// The install running now: its id, as the window named it, whether it was stopped, and its group (the program's pid)
/// from when it starts until it is reaped.
#[derive(Default)]
struct Run {
    id: String,
    stopped: AtomicBool,
    group: Mutex<u32>,
}

impl Run {
    fn group(&self) -> MutexGuard<'_, u32> {
        self.group.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Asks the run's group to end now (SIGTERM); the run's own wait then ends it all (`end`).
    fn end_now(&self) {
        self.stopped.store(true, Ordering::SeqCst);
        signal_group(*self.group(), Signal::Term);
    }
}

/// The two signals an install's group is sent.
#[derive(Clone, Copy)]
enum Signal {
    Term,
    Kill,
}

/// Sends `signal` to process group `group`; nothing for 0 or off Unix.
fn signal_group(group: u32, signal: Signal) {
    // The run's own group, by its leader's id; 0 (none) is refused with the rest by the guarded kill.
    #[cfg(unix)]
    let _ = crate::kill_guard::signal_group_of(
        i64::from(group),
        match signal {
            Signal::Term => crate::kill_guard::Signal::Term,
            Signal::Kill => crate::kill_guard::Signal::Kill,
        },
    );
    #[cfg(not(unix))]
    let _ = (group, signal);
}

/// Whether anything of process group `group` is still running.
fn group_alive(group: u32) -> bool {
    #[cfg(unix)]
    {
        let Ok(pid) = libc::pid_t::try_from(group) else {
            return false;
        };
        // SAFETY: as above; signal 0 only asks whether the group is there.
        pid > 0 && unsafe { libc::killpg(pid, 0) } == 0
    }
    #[cfg(not(unix))]
    {
        let _ = group;
        false
    }
}

/// The install, one at a time.
#[derive(Default)]
pub struct Installs(Mutex<Option<Arc<Run>>>);

impl Installs {
    fn running(&self) -> MutexGuard<'_, Option<Arc<Run>>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Stops the install named `id`; stopping one that has ended, or another's id, does nothing.
    pub fn stop(&self, id: &str) {
        if let Some(run) = self.running().as_ref() {
            if run.id == id {
                run.end_now();
            }
        }
    }

    /// The app is quitting (`RunEvent::Exit`): the install's group is sent SIGTERM, and SIGKILL after `grace` for
    /// whatever of it is still there.
    pub fn end_all(&self, grace: Duration) {
        let run = self.running().clone();
        let Some(run) = run else {
            return;
        };
        run.end_now();
        let group = *run.group();
        let deadline = Instant::now() + grace;
        while group_alive(group) && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(50));
        }
        signal_group(group, Signal::Kill);
    }
}

/// The app's install.
pub static INSTALLS: LazyLock<Installs> = LazyLock::new(Installs::default);

/// Ends the run's whole group, whether or not its first program has ended: SIGTERM, then, after two seconds for what
/// is still there, SIGKILL; and reaps the program. A group already gone is sent nothing.
fn end(child: &mut Child, group: u32) {
    if !group_alive(group) {
        let _ = child.wait();
        return;
    }
    signal_group(group, Signal::Term);
    let deadline = Instant::now() + Duration::from_secs(2);
    while Instant::now() < deadline && (matches!(child.try_wait(), Ok(None)) || group_alive(group))
    {
        std::thread::sleep(Duration::from_millis(50));
    }
    signal_group(group, Signal::Kill);
    let _ = child.kill();
    let _ = child.wait();
}

/// What one stream's reader hands the wait: a line from stdout, kept whole up to `STDOUT_KEPT`, or from stderr, cut to
/// `LINE_CAP`.
enum Line {
    Out(String),
    Err(String),
}

/// Reads `reader` line by line, each cut to `cap`, at most `LINES_MOST`, then drains the rest unread.
fn read_lines(reader: impl Read, out: bool, sender: mpsc::Sender<Line>) {
    let cap = if out { STDOUT_KEPT } else { LINE_CAP };
    let mut reader = BufReader::new(reader);
    let mut count = 0;
    let mut buffer = Vec::new();
    loop {
        buffer.clear();
        match reader
            .by_ref()
            .take(cap as u64)
            .read_until(b'\n', &mut buffer)
        {
            Ok(0) | Err(_) => break,
            Ok(_) => {}
        }
        // A line longer than the cap: the rest of it is skipped up to its end, a buffer at a time, never held.
        if !buffer.ends_with(b"\n") && buffer.len() >= cap {
            skip_line(&mut reader);
        }
        count += 1;
        if count > LINES_MOST {
            let _ = std::io::copy(&mut reader, &mut std::io::sink());
            break;
        }
        let line = String::from_utf8_lossy(&buffer).trim_end().to_string();
        let sent = if out {
            Line::Out(line)
        } else {
            Line::Err(line)
        };
        if sender.send(sent).is_err() {
            let _ = std::io::copy(&mut reader, &mut std::io::sink());
            break;
        }
    }
}

/// Skips what is left of a line, up to and past its newline, without keeping it.
fn skip_line(reader: &mut impl BufRead) {
    loop {
        let (found, used) = match reader.fill_buf() {
            Ok([]) | Err(_) => return,
            Ok(bytes) => match bytes.iter().position(|byte| *byte == b'\n') {
                Some(at) => (true, at + 1),
                None => (false, bytes.len()),
            },
        };
        reader.consume(used);
        if found {
            return;
        }
    }
}

/// The child's `PATH`: the real `node`'s own folder first — what `npx` starts runs `env node` — then the folders `env`
/// already names.
fn path_with(node: &Path, env: &[(OsString, OsString)]) -> OsString {
    let folder = node.parent().map(Path::to_path_buf).unwrap_or_default();
    let mut folders = vec![folder];
    if let Some((_, path)) = env.iter().find(|(name, _)| name == "PATH") {
        folders.extend(std::env::split_paths(path).filter(|each| each.is_absolute()));
    }
    std::env::join_paths(folders).unwrap_or_default()
}

/// Runs `words` (`spawn_words`': `/bin/sh` and its arguments), with `env`, the real `node`'s folder leading `PATH`, in
/// `/` and a group of its own, and waits up to `bound`; each step a line says goes to `on_progress`. `id` names the run,
/// as the window made it; `command` is what a person would run instead, said when core asks their yes. One at a time:
/// a second is refused while the first runs.
pub fn run_with(
    installs: &Installs,
    id: &str,
    words: &[String],
    command: &str,
    env: Vec<(OsString, OsString)>,
    bound: Duration,
    on_progress: &mut dyn FnMut(Progress),
) -> Result<InstallOutcome, AppError> {
    if words.len() < 5 || words[0] != SH {
        return Err(AppError::io("there is no install to run"));
    }
    let run = Arc::new(Run {
        id: id.to_string(),
        ..Run::default()
    });
    {
        let mut running = installs.running();
        if running.is_some() {
            return Err(AppError::refused(
                "Agent Comms' tools are being installed already",
            ));
        }
        *running = Some(run.clone());
    }
    let outcome = wait_for(words, command, env, bound, &run, on_progress);
    *installs.running() = None;
    outcome
}

fn wait_for(
    words: &[String],
    command: &str,
    env: Vec<(OsString, OsString)>,
    bound: Duration,
    run: &Run,
    on_progress: &mut dyn FnMut(Progress),
) -> Result<InstallOutcome, AppError> {
    // `node`, the first word after `sh`'s own four.
    let path = path_with(Path::new(&words[4]), &env);
    let mut process = Command::new(&words[0]);
    process
        .args(&words[1..])
        .env_clear()
        .envs(env.into_iter().filter(|(name, _)| name != "PATH"))
        .env("PATH", path)
        .env("NO_COLOR", "1")
        .env("AGENT_COMMS_UPDATE_CHECK", "off")
        .current_dir("/")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        process.process_group(0);
    }
    let (sender, lines) = mpsc::channel();
    let mut child = {
        // Held while it starts, so a quit that comes now finds the group once it is there, and never a stale one.
        let mut group = run.group();
        if run.stopped.load(Ordering::SeqCst) {
            return Ok(InstallOutcome::Stopped);
        }
        let mut child = process
            .spawn()
            .map_err(|error| AppError::io(format!("the install could not be started: {error}")))?;
        *group = child.id();
        if let Some(stdout) = child.stdout.take() {
            let sender = sender.clone();
            std::thread::spawn(move || read_lines(stdout, true, sender));
        }
        if let Some(stderr) = child.stderr.take() {
            let sender = sender.clone();
            std::thread::spawn(move || read_lines(stderr, false, sender));
        }
        child
    };
    let group = child.id();
    drop(sender);
    // npx fetches core first; nothing it says on the way is read.
    on_progress(Progress {
        step: Step::Fetch,
        state: StepState::Running,
    });
    let mut last_out: Option<String> = None;
    let mut take = |line: Line, last_out: &mut Option<String>| match line {
        Line::Out(line) => {
            if !line.trim().is_empty() {
                *last_out = Some(line);
            }
        }
        Line::Err(line) => {
            for progress in progress_of(&line) {
                on_progress(progress);
            }
        }
    };
    let started = Instant::now();
    loop {
        while let Ok(line) = lines.try_recv() {
            take(line, &mut last_out);
        }
        {
            let mut held = run.group();
            match child.try_wait() {
                Ok(Some(status)) => {
                    *held = 0;
                    drop(held);
                    // Ended, or stopped as it ended: whatever it left in its group goes too (`end`), every time, so
                    // nothing of an install outlives it, a Stop or the reading of its answer.
                    end(&mut child, group);
                    if run.stopped.load(Ordering::SeqCst) {
                        return Ok(InstallOutcome::Stopped);
                    }
                    // What the readers still hold, now the program and its group have ended.
                    while let Ok(line) = lines.recv_timeout(Duration::from_millis(200)) {
                        take(line, &mut last_out);
                    }
                    return Ok(outcome_of(status.code(), last_out.as_deref(), command));
                }
                Ok(None) => {}
                Err(error) => {
                    drop(held);
                    end(&mut child, group);
                    return Err(AppError::io(format!(
                        "the install could not be waited on: {error}"
                    )));
                }
            }
        }
        if run.stopped.load(Ordering::SeqCst) {
            end(&mut child, group);
            return Ok(InstallOutcome::Stopped);
        }
        if started.elapsed() >= bound {
            end(&mut child, group);
            return Ok(InstallOutcome::TimedOut);
        }
        std::thread::sleep(POLL);
    }
}

/// Whether anything is at `<data>/launch/core`, a link included: an installation, which this never changes.
pub fn installed_here(folders: &Folders) -> bool {
    Path::new(&folders.data_dir)
        .join("launch")
        .join("core")
        .symlink_metadata()
        .is_ok()
}

/// Runs the install as the app does: refused in the test build and wherever core is installed already; off macOS, or
/// with no `npx` found as `find_npx` finds it with this process's `PATH`, the command to copy (`NotFound`) and nothing
/// runs. Core is pinned to `version` (the app's own), with the folders `ctx` pins, in the environment every child of
/// the app gets.
pub fn run(
    id: &str,
    version: &str,
    ctx: &crate::runner::RunContext,
    test_build: bool,
    on_progress: &mut dyn FnMut(Progress),
) -> Result<InstallOutcome, AppError> {
    if test_build {
        return Err(AppError::refused(
            "the test build doesn't install Agent Comms' tools: install them from the app itself",
        ));
    }
    if installed_here(&ctx.folders) {
        return Err(AppError::refused(
            "Agent Comms' tools are installed here already: changing them is an update, in Settings → Updates",
        ));
    }
    let npx = npx_words(version, &ctx.folders)?;
    let command = shown_command(version, &ctx.folders)?;
    if ctx.platform != Platform::MacOs {
        return Ok(InstallOutcome::NotFound { command });
    }
    #[cfg(unix)]
    {
        // SAFETY: getuid reads this process's user id and touches no memory.
        let uid = unsafe { libc::getuid() };
        let fixed: Vec<PathBuf> = NPX_FOLDERS.iter().map(PathBuf::from).collect();
        let temporary = crate::ai_sign_in::temporary_folders();
        let Some(found) = find_npx(std::env::var_os("PATH").as_deref(), &fixed, uid, &temporary)
        else {
            return Ok(InstallOutcome::NotFound { command });
        };
        let words = spawn_words(&found, &npx)?;
        let env = crate::runner::child_env(std::env::vars_os(), false, false);
        run_with(
            &INSTALLS,
            id,
            &words,
            &command,
            env,
            INSTALL_BOUND,
            on_progress,
        )
    }
    #[cfg(not(unix))]
    {
        let _ = (id, on_progress, npx);
        Ok(InstallOutcome::NotFound { command })
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    fn folders() -> Folders {
        Folders {
            config_dir: "/example/home/.config/agent-communications".into(),
            state_dir: "/example/home/.config/agent-communications/state".into(),
            data_dir: "/example/home/.local/share/agent-communications".into(),
            secrets_dir: "/example/home/Library/Application Support/agent communications".into(),
        }
    }

    fn uid() -> u32 {
        // SAFETY: getuid reads this process's user id and touches no memory.
        unsafe { libc::getuid() }
    }

    /// A folder of this user's, closed to others, as `trusted_folder` takes one.
    fn closed_folder() -> tempfile::TempDir {
        let dir = tempfile::tempdir().expect("a folder");
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o755))
            .expect("its mode");
        dir
    }

    /// Writes a file `name` in `folder` with `text`, mode 0755.
    fn file(folder: &Path, name: &str, text: &str) -> PathBuf {
        let path = folder.join(name);
        std::fs::write(&path, text).expect("a file");
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).expect("its mode");
        path
    }

    /// A made-up Node install in a closed folder: `bin/node`, a shell script that runs its first argument as one, and
    /// `bin/npx` linked to `lib/node_modules/npm/bin/npx-cli.js`, whose `body` is the fake installer. Never npm.
    struct FakeNode {
        _dir: tempfile::TempDir,
        bin: PathBuf,
        found: Found,
    }

    fn fake_node(body: &str) -> FakeNode {
        let dir = closed_folder();
        let bin = dir.path().join("bin");
        let scripts = dir.path().join("lib/node_modules/npm/bin");
        std::fs::create_dir_all(&bin).expect("bin");
        std::fs::create_dir_all(&scripts).expect("npm's bin");
        for folder in [
            dir.path().join("lib"),
            dir.path().join("lib/node_modules"),
            dir.path().join("lib/node_modules/npm"),
            scripts.clone(),
            bin.clone(),
        ] {
            std::fs::set_permissions(&folder, std::fs::Permissions::from_mode(0o755))
                .expect("its mode");
        }
        let node = file(
            &bin,
            "node",
            "#!/bin/sh\nscript=\"$1\"\nshift\nexec /bin/sh \"$script\" \"$@\"\n",
        );
        let npx_cli = file(&scripts, "npx-cli.js", &format!("{body}\n"));
        std::os::unix::fs::symlink("../lib/node_modules/npm/bin/npx-cli.js", bin.join("npx"))
            .expect("the link");
        let found = Found {
            node: std::fs::canonicalize(node).expect("node"),
            npx: std::fs::canonicalize(npx_cli).expect("npx"),
        };
        FakeNode {
            _dir: dir,
            bin,
            found,
        }
    }

    fn command() -> String {
        shown_command("0.37.0", &folders()).expect("the command")
    }

    /// The environment a fake installer needs for `sleep` and `ps`.
    fn env() -> Vec<(OsString, OsString)> {
        vec![(OsString::from("PATH"), OsString::from("/usr/bin:/bin"))]
    }

    #[test]
    fn the_command_is_cores_install_with_core_pinned_and_the_folder_pins() {
        let words = npx_words("0.37.0", &folders()).expect("the words");
        assert_eq!(
            words,
            [
                "-y",
                "@agentcomms/core@0.37.0",
                "install",
                "--json",
                "--config-dir",
                "/example/home/.config/agent-communications",
                "--state-dir",
                "/example/home/.config/agent-communications/state",
                "--data-dir",
                "/example/home/.local/share/agent-communications",
                "--secrets-dir",
                "/example/home/Library/Application Support/agent communications",
            ]
        );
        // Core's own usage table names the command it runs.
        let usage = include_str!("../../../../packages/core/src/cli.ts");
        assert!(
            usage
                .lines()
                .any(|line| line.trim_start().starts_with("install ")),
            "core has no install"
        );
        // The command to copy is exactly that, word for word, each a POSIX word.
        assert_eq!(
            command(),
            "npx -y \
             @agentcomms/core@0.37.0 install --json \
             --config-dir /example/home/.config/agent-communications \
             --state-dir /example/home/.config/agent-communications/state \
             --data-dir /example/home/.local/share/agent-communications \
             --secrets-dir '/example/home/Library/Application Support/agent communications'"
        );
        // A pre-release of this app pins its own pre-release.
        assert_eq!(
            npx_words("0.37.0-feat-x", &folders()).expect("words")[1],
            "@agentcomms/core@0.37.0-feat-x"
        );
    }

    #[test]
    fn it_goes_through_bin_sh_in_the_background_never_as_the_apps_child() {
        let found = Found {
            node: "/example/node/bin/node".into(),
            npx: "/example/node/lib/node_modules/npm/bin/npx-cli.js".into(),
        };
        let npx = npx_words("0.37.0", &folders()).expect("the words");
        let words = spawn_words(&found, &npx).expect("the spawned words");
        assert_eq!(
            &words[..6],
            [
                "/bin/sh",
                "-c",
                "\"$@\" & wait \"$!\"",
                "sh",
                "/example/node/bin/node",
                "/example/node/lib/node_modules/npm/bin/npx-cli.js"
            ]
        );
        assert_eq!(&words[6..], &npx[..]);
        // Only absolute paths run.
        assert!(spawn_words(
            &Found {
                node: "node".into(),
                npx: found.npx.clone()
            },
            &npx
        )
        .is_err());
        assert!(spawn_words(
            &Found {
                node: found.node.clone(),
                npx: "./npx-cli.js".into()
            },
            &npx
        )
        .is_err());
    }

    #[test]
    fn only_a_version_is_pinned() {
        for version in [
            "",
            "latest",
            "0.37",
            "v0.37.0",
            "0.37.0 ",
            " 0.37.0",
            "0.37.0;rm -rf",
            "0.37.0 --force",
            "-0.37.0",
            "0.37.0\n",
            "0.37.0@x",
            "../0.37.0",
            "0.37.0+meta",
            "01.2.3",
        ] {
            assert!(
                npx_words(version, &folders()).is_err(),
                "{version:?} was taken"
            );
            assert!(
                shown_command(version, &folders()).is_err(),
                "{version:?} was shown"
            );
        }
    }

    #[test]
    fn nothing_of_the_window_is_in_the_command() {
        // The window names the run (a UUID) and whether to stop it: neither is ever a word of the command.
        let id = "8f0e3c1a-1b2c-4d3e-9f40-123456789abc";
        let words = npx_words("0.37.0", &folders()).expect("the words");
        assert!(words.iter().all(|word| !word.contains(id)));
        // The command's only inputs are the app's version and the folders the app resolves, Settings' among them.
        assert_eq!(
            words.iter().filter(|word| word.starts_with("--")).count(),
            5
        );
        assert!(!crate::runner::stream_id("--client codex"));
        assert!(!crate::runner::stream_id("0.37.0"));
        assert!(crate::runner::stream_id(id));
    }

    #[test]
    fn npx_and_node_are_found_only_closed_by_their_real_files_and_every_folder_above() {
        let good = fake_node("exit 0");
        // npx a script of its own, not npm's: passed over.
        let other = closed_folder();
        file(other.path(), "npx", "#!/bin/sh\nexit 0\n");
        file(other.path(), "node", "#!/bin/sh\nexit 0\n");
        // node beside npx missing.
        let lonely = closed_folder();
        file(lonely.path(), "npx", "#!/bin/sh\nexit 0\n");
        let path = std::env::join_paths([
            PathBuf::from("relative/bin"),
            lonely.path().to_path_buf(),
            other.path().to_path_buf(),
            good.bin.clone(),
        ])
        .expect("a PATH");
        assert_eq!(
            find_npx(Some(&path), &[], uid(), &[]),
            Some(good.found.clone())
        );
        // A fixed folder is looked in after PATH, and never one in a temporary folder.
        assert_eq!(
            find_npx(None, std::slice::from_ref(&good.bin), uid(), &[]),
            Some(good.found.clone())
        );
        let temporary = vec![good.bin.parent().expect("its parent").to_path_buf()];
        assert_eq!(find_npx(Some(&path), &[], uid(), &temporary), None);
        // A folder above npm's real script that others may write: refused, though the folder npx is in is closed.
        let open = fake_node("exit 0");
        let above = open
            .found
            .npx
            .parent()
            .and_then(Path::parent)
            .expect("npm's folder")
            .to_path_buf();
        std::fs::set_permissions(&above, std::fs::Permissions::from_mode(0o777)).expect("its mode");
        assert_eq!(
            find_npx(None, std::slice::from_ref(&open.bin), uid(), &[]),
            None
        );
        std::fs::set_permissions(&above, std::fs::Permissions::from_mode(0o755)).expect("its mode");
        // node's real file writable by others: refused.
        let loose = fake_node("exit 0");
        std::fs::set_permissions(&loose.found.node, std::fs::Permissions::from_mode(0o777))
            .expect("its mode");
        assert_eq!(
            find_npx(None, std::slice::from_ref(&loose.bin), uid(), &[]),
            None
        );
        // Nothing found anywhere: the screen shows the command instead.
        assert_eq!(
            find_npx(None, &[lonely.path().to_path_buf()], uid(), &[]),
            None
        );
    }

    #[test]
    fn progress_is_read_from_made_up_output_as_closed_steps() {
        let running = |step| Progress {
            step,
            state: StepState::Running,
        };
        let done = |step| Progress {
            step,
            state: StepState::Done,
        };
        assert_eq!(
            progress_of("checking the provenance of core 0.37.0"),
            vec![done(Step::Fetch), running(Step::Check)]
        );
        assert_eq!(
            progress_of("verified core 0.37.0: built by its release workflow"),
            vec![done(Step::Fetch), done(Step::Check), running(Step::Install)]
        );
        assert_eq!(
            progress_of("installing core 0.37.0 on this machine"),
            vec![running(Step::Install)]
        );
        assert_eq!(
            progress_of("wrote the launcher"),
            vec![done(Step::Fetch), done(Step::Check), done(Step::Install)]
        );
        // Anything else says nothing; a package's words are never passed on, nor a line that only contains the words.
        assert!(progress_of("<script>alert(1)</script>").is_empty());
        assert!(progress_of("npm warn: wrote the launcher").is_empty());
        assert!(progress_of("").is_empty());
    }

    #[test]
    fn how_it_ended_is_read_from_the_envelope_and_never_shown_raw() {
        let command = command();
        assert_eq!(
            outcome_of(Some(0), Some("{\"ok\":true,\"data\":{}}"), &command),
            InstallOutcome::Installed
        );
        // A long APPROVAL_PENDING line, longer than any stderr line is kept: read whole.
        let preview = "p".repeat(LINE_CAP * 4);
        let pending = format!(
            "{{\"ok\":false,\"error\":{{\"code\":\"APPROVAL_PENDING\",\"message\":\"needs a yes\",\"details\":{{\"preview\":\"{preview}\"}}}}}}"
        );
        assert_eq!(
            outcome_of(Some(10), Some(&pending), &command),
            InstallOutcome::NeedsYes {
                command: command.clone()
            }
        );
        // A failure: core's message, without its control and direction characters, cut short.
        let refused = "{\"ok\":false,\"error\":{\"code\":\"CONFIG\",\"message\":\"nothing was installed:\\u202e evil\\u0007 \\u2066here\"}}";
        assert_eq!(
            outcome_of(Some(78), Some(refused), &command),
            InstallOutcome::Failed {
                exit: Some(78),
                line: Some("nothing was installed: evil here".into())
            }
        );
        let long = format!(
            "{{\"ok\":false,\"error\":{{\"code\":\"X\",\"message\":\"{}\"}}}}",
            "x".repeat(1000)
        );
        let InstallOutcome::Failed {
            line: Some(line), ..
        } = outcome_of(Some(1), Some(&long), &command)
        else {
            panic!("a failure");
        };
        assert_eq!(line.chars().count(), LAST_LINE_SHOWN);
        // Not an envelope, a cut one, or none: a plain failure, nothing of it shown.
        for last in [
            Some("not json"),
            Some("{\"ok\":false,\"error\":{\"code\":\"APPROVAL_PEN"),
            Some("[1,2]"),
            None,
        ] {
            assert_eq!(
                outcome_of(Some(1), last, &command),
                InstallOutcome::Failed {
                    exit: Some(1),
                    line: None
                },
                "{last:?}"
            );
        }
        // Exit 0 without an envelope that says ok is not installed.
        assert_eq!(
            outcome_of(Some(0), Some("{\"ok\":false}"), &command),
            InstallOutcome::Failed {
                exit: Some(0),
                line: None
            }
        );
        assert_eq!(
            outcome_of(Some(0), Some("done"), &command),
            InstallOutcome::Failed {
                exit: Some(0),
                line: None
            }
        );
    }

    #[test]
    fn a_fake_installer_runs_under_sh_in_slash_with_the_filtered_environment_and_its_steps_are_reported(
    ) {
        let seen_dir = closed_folder();
        let seen = seen_dir.path().join("seen");
        let parent = seen_dir.path().join("parent");
        let long = "p".repeat(LINE_CAP * 3);
        let fake = fake_node(&format!(
            "printf '%s\\n' \"$@\" > '{seen}'\npwd >> '{seen}'\nenv >> '{seen}'\n\
             ps -o comm= -p $PPID > '{parent}'\n\
             echo 'npm warn exec The following package was not found and will be installed' >&2\n\
             echo 'checking the provenance of core 0.37.0' >&2\n\
             echo 'verified core 0.37.0: built by its release workflow' >&2\n\
             echo 'installing core 0.37.0 on this machine' >&2\n\
             echo 'wrote the launcher' >&2\n\
             echo 'a line of no consequence'\n\
             echo '{{\"ok\":true,\"data\":{{\"note\":\"{long}\"}}}}'",
            seen = seen.display(),
            parent = parent.display(),
        ));
        let npx = npx_words("0.37.0", &folders()).expect("the words");
        let words = spawn_words(&fake.found, &npx).expect("the spawned words");
        let env = crate::runner::child_env(
            [
                (OsString::from("PATH"), OsString::from("/usr/bin:/bin")),
                (OsString::from("HOME"), OsString::from("/example/home")),
                (
                    OsString::from("NODE_OPTIONS"),
                    OsString::from("--require /example/evil.js"),
                ),
                (OsString::from("CLAUDECODE"), OsString::from("1")),
                (
                    OsString::from("npm_config_registry"),
                    OsString::from("https://example.invalid"),
                ),
                (
                    OsString::from("AGENT_COMMS_UPDATE_CHECK"),
                    OsString::from("on"),
                ),
            ],
            false,
            false,
        );
        let installs = Installs::default();
        let mut steps = Vec::new();
        let outcome = run_with(
            &installs,
            "run-1",
            &words,
            &command(),
            env,
            Duration::from_secs(30),
            &mut |step| steps.push(step),
        )
        .expect("it ran");
        // Its answer, a stdout line far longer than a stderr line is kept, read whole.
        assert_eq!(outcome, InstallOutcome::Installed);
        assert_eq!(
            steps.first(),
            Some(&Progress {
                step: Step::Fetch,
                state: StepState::Running
            })
        );
        assert_eq!(
            steps.last(),
            Some(&Progress {
                step: Step::Install,
                state: StepState::Done
            })
        );
        let seen = std::fs::read_to_string(seen).expect("what it saw");
        // Exactly npx's words, one per line; then its folder, `/`; then its environment: the real node's folder leading
        // PATH, no update check, nothing that loads code.
        assert!(
            seen.starts_with(&format!("{}\n/\n", npx.join("\n"))),
            "{seen}"
        );
        let node_folder = fake
            .found
            .node
            .parent()
            .expect("node's folder")
            .display()
            .to_string();
        assert!(
            seen.contains(&format!("PATH={node_folder}:/usr/bin:/bin")),
            "{seen}"
        );
        assert!(seen.contains("AGENT_COMMS_UPDATE_CHECK=off"));
        assert!(!seen.contains("AGENT_COMMS_UPDATE_CHECK=on"));
        assert!(seen.contains("HOME=/example/home"));
        assert!(seen.contains("NO_COLOR=1"));
        assert!(!seen.contains("NODE_OPTIONS"));
        assert!(!seen.contains("CLAUDECODE"));
        assert!(!seen.contains("npm_config_registry"));
        // Its parent is `sh`, never this process.
        assert_eq!(
            std::fs::read_to_string(parent)
                .expect("its parent")
                .trim()
                .rsplit('/')
                .next(),
            Some("sh")
        );
        // One at a time, and it is free again once it ended.
        assert!(installs.running().is_none());
    }

    #[test]
    fn a_fake_installer_that_needs_a_yes_installs_nothing_and_says_the_command() {
        let preview = "p".repeat(LINE_CAP * 2);
        let fake = fake_node(&format!(
            "echo '{{\"ok\":false,\"error\":{{\"code\":\"APPROVAL_PENDING\",\"message\":\"needs a yes\",\"details\":{{\"preview\":\"{preview}\"}}}}}}'\nexit 10"
        ));
        let words = spawn_words(
            &fake.found,
            &npx_words("0.37.0", &folders()).expect("words"),
        )
        .expect("the spawned words");
        let outcome = run_with(
            &Installs::default(),
            "run-2",
            &words,
            &command(),
            env(),
            Duration::from_secs(30),
            &mut |_| {},
        )
        .expect("it ran");
        assert_eq!(outcome, InstallOutcome::NeedsYes { command: command() });
    }

    /// Waits until `installs` has a run whose group is there.
    fn started(installs: &Installs) -> u32 {
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            let group = installs
                .running()
                .as_ref()
                .map(|run| *run.group())
                .unwrap_or(0);
            if group != 0 || Instant::now() > deadline {
                return group;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    #[test]
    fn one_install_at_a_time_and_stop_ends_its_whole_group() {
        // A program that leaves a child of its own in the group behind it, which a stop must end too.
        let left = closed_folder();
        let pid_file = left.path().join("left");
        let fake = fake_node(&format!(
            "sleep 60 &\necho $! > '{}'\nwait",
            pid_file.display()
        ));
        let words = spawn_words(
            &fake.found,
            &npx_words("0.37.0", &folders()).expect("words"),
        )
        .expect("the spawned words");
        let installs = Arc::new(Installs::default());
        let running = {
            let installs = installs.clone();
            let words = words.clone();
            std::thread::spawn(move || {
                run_with(
                    &installs,
                    "run-3",
                    &words,
                    &command(),
                    env(),
                    Duration::from_secs(60),
                    &mut |_| {},
                )
            })
        };
        let group = started(&installs);
        assert_ne!(group, 0);
        let second = run_with(
            &installs,
            "run-4",
            &words,
            &command(),
            env(),
            Duration::from_secs(60),
            &mut |_| {},
        );
        assert!(second.is_err());
        // Another run's id stops nothing; this one's does.
        installs.stop("run-4");
        assert!(installs
            .running()
            .as_ref()
            .is_some_and(|run| !run.stopped.load(Ordering::SeqCst)));
        let deadline = Instant::now() + Duration::from_secs(10);
        while !pid_file.exists() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        installs.stop("run-3");
        let begun = Instant::now();
        assert_eq!(
            running.join().expect("the run").expect("it ran"),
            InstallOutcome::Stopped
        );
        assert!(begun.elapsed() < Duration::from_secs(10));
        // Nothing of its group is left.
        assert!(gone_soon(group), "its group outlived the stop");
    }

    /// The group is gone within five seconds. A process SIGKILL ended still counts in its group until its parent reaps
    /// it, and on Linux that parent (init, once the shell that started it has ended) does so a moment later.
    fn gone_soon(group: u32) -> bool {
        let deadline = Instant::now() + Duration::from_secs(5);
        while group_alive(group) && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        !group_alive(group)
    }

    #[test]
    fn whatever_it_left_in_its_group_is_ended_when_it_ends_stopped_or_not() {
        // The first program ends at once, leaving a sleeper in its group that ignores SIGTERM.
        for stop in [false, true] {
            let left = closed_folder();
            let pid_file = left.path().join("left");
            let fake = fake_node(&format!(
                "(trap '' TERM; sleep 60) &\necho $! > '{}'\nsleep 0.5\necho '{{\"ok\":false}}'",
                pid_file.display()
            ));
            let words = spawn_words(
                &fake.found,
                &npx_words("0.37.0", &folders()).expect("words"),
            )
            .expect("the spawned words");
            let installs = Arc::new(Installs::default());
            let running = {
                let installs = installs.clone();
                std::thread::spawn(move || {
                    run_with(
                        &installs,
                        "run-6",
                        &words,
                        &command(),
                        env(),
                        Duration::from_secs(60),
                        &mut |_| {},
                    )
                })
            };
            let group = started(&installs);
            if stop {
                let deadline = Instant::now() + Duration::from_secs(10);
                while !pid_file.exists() && Instant::now() < deadline {
                    std::thread::sleep(Duration::from_millis(20));
                }
                installs.stop("run-6");
            }
            let outcome = running.join().expect("the run").expect("it ran");
            assert_eq!(
                outcome,
                if stop {
                    InstallOutcome::Stopped
                } else {
                    InstallOutcome::Failed {
                        exit: Some(0),
                        line: None,
                    }
                }
            );
            // The sleeper ignored SIGTERM; SIGKILL ended it anyway.
            assert!(
                gone_soon(group),
                "what it left behind outlived it (stop: {stop})"
            );
        }
    }

    #[test]
    fn quitting_ends_the_install_with_sigterm_then_sigkill() {
        // A program that ignores SIGTERM: quitting waits the grace, then kills it.
        let fake = fake_node("trap '' TERM\nsleep 60 &\nwait\nsleep 60");
        let words = spawn_words(
            &fake.found,
            &npx_words("0.37.0", &folders()).expect("words"),
        )
        .expect("the spawned words");
        let installs = Arc::new(Installs::default());
        let running = {
            let installs = installs.clone();
            let words = words.clone();
            std::thread::spawn(move || {
                run_with(
                    &installs,
                    "run-7",
                    &words,
                    &command(),
                    env(),
                    Duration::from_secs(60),
                    &mut |_| {},
                )
            })
        };
        let group = started(&installs);
        std::thread::sleep(Duration::from_millis(300));
        let begun = Instant::now();
        installs.end_all(Duration::from_millis(500));
        assert!(
            begun.elapsed() >= Duration::from_millis(400),
            "it did not wait for the grace"
        );
        assert_eq!(
            running.join().expect("the run").expect("it ran"),
            InstallOutcome::Stopped
        );
        assert!(gone_soon(group), "its group outlived the quit");
    }

    #[test]
    fn nothing_runs_in_the_test_build_where_core_is_installed_or_off_macos() {
        let data = closed_folder();
        let mut here = folders();
        here.data_dir = data.path().display().to_string();
        let ctx = |platform| crate::runner::RunContext {
            folders: here.clone(),
            platform,
            node: None,
        };
        // The test build: refused, whatever else.
        let refused =
            run("run-8", "0.37.0", &ctx(Platform::MacOs), true, &mut |_| {}).expect_err("refused");
        assert!(
            refused.message.contains("test build"),
            "{}",
            refused.message
        );
        // Core installed already: refused, the install being an update now.
        std::fs::create_dir_all(data.path().join("launch")).expect("launch");
        std::fs::write(data.path().join("launch/core"), "#!/bin/sh\n").expect("a launcher");
        let installed =
            run("run-9", "0.37.0", &ctx(Platform::MacOs), false, &mut |_| {}).expect_err("refused");
        assert!(
            installed.message.contains("installed here already"),
            "{}",
            installed.message
        );
        std::fs::remove_file(data.path().join("launch/core")).expect("gone");
        // Off macOS nothing runs, and the command is shown, exactly as it would run.
        assert_eq!(
            run(
                "run-10",
                "0.37.0",
                &ctx(Platform::Linux),
                false,
                &mut |_| {}
            )
            .expect("an outcome"),
            InstallOutcome::NotFound {
                command: shown_command("0.37.0", &here).expect("the command")
            }
        );
    }
}
