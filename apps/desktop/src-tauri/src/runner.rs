//! Runs one allowed call through its launcher, with no shell, and reads what it printed (DA4).
//!
//! The process gets the allow-list's words and nothing else: the launcher (or, on Windows, Node with the launcher as
//! its first word), the call's words, `--json` and the four folder pins. stdin is closed, so nothing can prompt — but
//! for a provider's key (0.32.0) and a document the rule editor wrote (0.33.0), which are written to it and it is closed
//! after them; a call is killed at its timeout; stdout is capped at 8 MiB; and stdout is parsed, never logged.

use crate::allowlist::{Call, Shape, Words};
use crate::grammar;
use crate::ipc::{AppError, CliResult};
use crate::launchers::{
    check_launcher, find_launcher, launcher_path, program_for, windows_node, Product, Program,
};
use crate::paths::{resolve_folders, FolderOverrides, Folders, PathEnv, Platform};
use regex::Regex;
use serde_json::Value;
use std::collections::HashMap;
use std::ffi::OsString;
use std::io::{self, BufRead, Read, Write};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, LazyLock, Mutex};
use std::thread;
use std::time::{Duration, Instant};

/// The most stdout one call may print; more is unreadable.
pub const STDOUT_CAP: usize = 8 * 1024 * 1024;
/// How much stderr is kept; the rest is read and dropped, so the process never blocks on it.
const STDERR_KEPT: usize = 64 * 1024;
/// How much of stderr a failure shows, in characters.
const STDERR_SHOWN: usize = 2000;
/// How often a running call is looked at.
const POLL: Duration = Duration::from_millis(10);

/// Where and how calls run: the folders they pin, the platform, and on Windows the Node that starts launchers.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RunContext {
    pub folders: Folders,
    pub platform: Platform,
    pub node: Option<String>,
}

impl RunContext {
    /// This machine's: the folders from the environment and Settings' overrides, and on Windows the Node core's
    /// launcher names, or `node.exe` on PATH.
    pub fn current(overrides: &FolderOverrides) -> Self {
        let folders = resolve_folders(&PathEnv::from_process().with_overrides(overrides));
        let platform = Platform::current();
        let node = if platform == Platform::Windows {
            let core =
                std::fs::read_to_string(launcher_path(&folders, platform, Product::Core)).ok();
            windows_node(core.as_deref(), &std::env::var("PATH").unwrap_or_default())
        } else {
            None
        };
        RunContext {
            folders,
            platform,
            node,
        }
    }
}

/// The whole command line, program first: the program, its leading words, the call's words, `--json` when asked
/// for, then the pins when the call takes them, and last the words after a `--`, if the call has one. The terminal
/// shows the same line without `--json` (Task 6).
pub fn argv(words: &Words, program: &Program, folders: &Folders, json: bool) -> Vec<String> {
    let mut line = vec![program.program.clone()];
    line.extend(program.leading.iter().cloned());
    // A call's free text goes after `--` (0.35.0: a search's words, a person's label), past which nothing is read as an
    // option: `--json` and the pins go before it. No other word can be `--`, since every checked value is refused one
    // that starts with `-`.
    let options = words
        .words
        .iter()
        .position(|word| word == "--")
        .unwrap_or(words.words.len());
    line.extend(words.words[..options].iter().cloned());
    if json {
        line.push("--json".into());
    }
    if words.pins {
        line.extend(folders.pins());
    }
    line.extend(words.words[options..].iter().cloned());
    line
}

/// The variables a child of the app may have from the app's own environment, by name: where home, the temporary
/// folder and the programs are, the language, who the user is, and Windows' own (case does not matter there). Upper
/// case; `LC_` and `XDG_` take every name they start.
const ENV_KEPT: &[&str] = &[
    "HOME",
    "USERPROFILE",
    "PATH",
    "LANG",
    "TMPDIR",
    "TMP",
    "TEMP",
    "SYSTEMROOT",
    "SYSTEMDRIVE",
    "WINDIR",
    "COMSPEC",
    "PATHEXT",
    "APPDATA",
    "LOCALAPPDATA",
    "USER",
    "USERNAME",
    "LOGNAME",
    "SHELL",
    "TERM",
    // Linux: where the keyring and gnome-terminal's server are reached.
    "DBUS_SESSION_BUS_ADDRESS",
];
const ENV_KEPT_PREFIXES: &[&str] = &["LC_", "XDG_"];
/// A terminal opens a window, so on Linux it needs the display too.
const ENV_KEPT_FOR_A_TERMINAL: &[&str] = &["DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY"];
/// Never passed on, even when a name above would take it: an agent's or CI's marker, which would make the CLI act for
/// an agent or switch updates off; what loads code into Node or any program; and `AGENT_COMMS_*`, whose folders the pins
/// name instead.
const ENV_NEVER: &[&str] = &["CI", "CLAUDECODE", "CODEX_HOME"];
const ENV_NEVER_PREFIXES: &[&str] = &["AGENT_", "NODE_", "LD_", "DYLD_", "GIO_"];

/// What a child gets of `vars`, the app's environment: only the names `ENV_KEPT` allows (and, for a terminal, the
/// display's), never one `ENV_NEVER` names or any with `_AGENT` in it. Names are compared without case on Windows.
pub fn child_env(
    vars: impl IntoIterator<Item = (OsString, OsString)>,
    windows: bool,
    terminal: bool,
) -> Vec<(OsString, OsString)> {
    vars.into_iter()
        .filter(|(name, _)| {
            let Some(name) = name.to_str() else {
                return false;
            };
            let name = if windows {
                name.to_ascii_uppercase()
            } else {
                name.to_string()
            };
            let kept = ENV_KEPT.contains(&name.as_str())
                || ENV_KEPT_PREFIXES
                    .iter()
                    .any(|prefix| name.starts_with(prefix))
                || (terminal && ENV_KEPT_FOR_A_TERMINAL.contains(&name.as_str()));
            let never = ENV_NEVER.contains(&name.as_str())
                || ENV_NEVER_PREFIXES
                    .iter()
                    .any(|prefix| name.starts_with(prefix))
                || name.contains("_AGENT");
            kept && !never
        })
        .collect()
}

/// The process to start: `argv`'s line handed to the operating system as words, with `NO_COLOR=1`, and
/// `AGENT_COMMS_UPDATE_CHECK=off` unless the call is doctor or `update --status`. stdin is closed and both outputs are
/// read; on Windows no console window opens. Its environment is `child_env` of the app's.
pub fn command_for(words: &Words, program: &Program, folders: &Folders, json: bool) -> Command {
    command_with_env(words, program, folders, json, std::env::vars_os())
}

/// `command_for`, with the environment it filters named.
pub(crate) fn command_with_env(
    words: &Words,
    program: &Program,
    folders: &Folders,
    json: bool,
    vars: impl IntoIterator<Item = (OsString, OsString)>,
) -> Command {
    let line = argv(words, program, folders, json);
    let mut command = Command::new(&line[0]);
    command.args(&line[1..]);
    command.env_clear();
    command.envs(child_env(vars, cfg!(windows), false));
    command.env("NO_COLOR", "1");
    if words.quiet_updates {
        command.env("AGENT_COMMS_UPDATE_CHECK", "off");
    }
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

/// Runs `call`, or says why it was not run, with the document it hands the CLI on stdin when it hands one (0.33.0).
/// A streaming call is refused here (`Call::cli_words`, security review L5): it runs only through `run_stream`. Never
/// panics.
pub fn run(call: &Call, ctx: &RunContext) -> CliResult {
    match call.cli_words() {
        Ok(words) => match call.input() {
            Some(document) => run_inner(&words, ctx, STDOUT_CAP, Some(Input::Document(document))),
            None => run_words(&words, ctx),
        },
        Err(refused) => refused.into(),
    }
}

/// Runs already-built words, as `run` does.
pub fn run_words(words: &Words, ctx: &RunContext) -> CliResult {
    run_with(words, ctx, STDOUT_CAP)
}

/// Runs `words` with `input` on its stdin, then a newline, then stdin closed (0.32.0): the one way a secret — an AI
/// provider's key, from Settings → AI providers — reaches a launcher. It is never a word of the command line or of its
/// environment, and nothing here logs or keeps it.
pub fn run_with_input(words: &Words, ctx: &RunContext, input: &[u8]) -> CliResult {
    run_inner(words, ctx, STDOUT_CAP, Some(Input::Secret(input)))
}

/// What a call writes to the launcher's stdin.
enum Input<'a> {
    /// A provider's key: a few bytes, written before anything else into the empty pipe, so the write never waits, and
    /// never copied, so the one copy the app holds is the one that is overwritten.
    Secret(&'a [u8]),
    /// A document the rule editor wrote (0.33.0): up to tens of KiB, written from a thread of its own, so a document
    /// past the pipe's buffer never holds the watchdog below while the CLI starts.
    Document(Vec<u8>),
}

/// `run_words`, with the stdout cap named.
pub(crate) fn run_with(words: &Words, ctx: &RunContext, cap: usize) -> CliResult {
    run_inner(words, ctx, cap, None)
}

/// The program that runs `words`' launcher here: found, checked and, on Windows, started with Node. A launcher that is
/// missing, unsafe or cannot be started is the call's failure.
fn launcher_program(words: &Words, ctx: &RunContext) -> Result<Program, CliResult> {
    // Windows starts every launcher with Node: without one, nothing is looked for or started.
    if ctx.platform == Platform::Windows && ctx.node.is_none() {
        return Err(AppError::no_node().into());
    }
    let name = words.product.name();
    let Some(launcher) = find_launcher(&ctx.folders, ctx.platform, words.product) else {
        let path = launcher_path(&ctx.folders, ctx.platform, words.product);
        return Err(
            AppError::not_installed(format!("there is no {name} launcher at {path}")).into(),
        );
    };
    check_launcher(&launcher, ctx.platform).map_err(CliResult::from)?;
    program_for(&launcher, ctx.platform, ctx.node.as_deref()).map_err(CliResult::from)
}

/// Runs `words`, with `input` written to stdin when there is any, and stdin closed otherwise.
fn run_inner(words: &Words, ctx: &RunContext, cap: usize, input: Option<Input<'_>>) -> CliResult {
    let name = words.product.name();
    let program = match launcher_program(words, ctx) {
        Ok(program) => program,
        Err(failed) => return failed,
    };
    let json = words.shape != Shape::VersionLine;
    let mut command = command_for(words, &program, &ctx.folders, json);
    if input.is_some() {
        command.stdin(Stdio::piped());
    }
    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(error) => {
            return AppError::io(format!("the {name} launcher could not be started: {error}"))
                .into()
        }
    };
    let mut document_writer = None;
    match input {
        Some(Input::Secret(input)) => {
            // At most a few KiB, into an empty pipe: the write never waits on the child. Dropping the handle closes
            // stdin, so the CLI reads to its end.
            let handed = child.stdin.take().is_some_and(|mut stdin| {
                stdin.write_all(input).is_ok()
                    && stdin.write_all(b"\n").is_ok()
                    && stdin.flush().is_ok()
            });
            if !handed {
                let _ = child.kill();
                let _ = child.wait();
                return AppError::io(format!("the {name} launcher could not be given its input"))
                    .into();
            }
        }
        Some(Input::Document(document)) => {
            let Some(mut stdin) = child.stdin.take() else {
                let _ = child.kill();
                let _ = child.wait();
                return AppError::io(format!("the {name} launcher could not be given its input"))
                    .into();
            };
            // The thread ends when the CLI has read it all, or has gone; its handle is dropped either way, which
            // closes stdin.
            document_writer = Some(thread::spawn(move || {
                stdin.write_all(&document).is_ok()
                    && stdin.write_all(b"\n").is_ok()
                    && stdin.flush().is_ok()
            }));
        }
        None => {}
    }
    let (Some(stdout), Some(stderr)) = (child.stdout.take(), child.stderr.take()) else {
        let _ = child.kill();
        let _ = child.wait();
        return AppError::io("the launcher's output could not be read").into();
    };
    let (stdout_sender, stdout_receiver) = mpsc::channel();
    thread::spawn(move || {
        let _ = stdout_sender.send(read_capped(stdout, cap));
    });
    let (stderr_sender, stderr_receiver) = mpsc::channel();
    thread::spawn(move || {
        let _ = stderr_sender.send(read_stderr(stderr));
    });

    let deadline = Instant::now() + words.timeout;
    let timed_out = || -> CliResult {
        AppError::timeout(format!(
            "the {name} launcher did not answer within {} seconds, so it was stopped",
            words.timeout.as_secs_f32()
        ))
        .into()
    };
    let mut output: Option<io::Result<Option<Vec<u8>>>> = None;
    let status = loop {
        if output.is_none() {
            if let Ok(read) = stdout_receiver.try_recv() {
                output = Some(read);
            }
        }
        if matches!(output, Some(Ok(None))) {
            let _ = child.kill();
            let _ = child.wait();
            return unreadable(-1, &format!("more than {cap} bytes"), b"");
        }
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {}
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                return AppError::io(format!("the {name} launcher could not be watched: {error}"))
                    .into();
            }
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return timed_out();
        }
        thread::sleep(POLL);
    };
    let exit = status.code().unwrap_or(-1);
    // A CLI that answered without reading its whole document did not read the document it was given.
    if let Some(writer) = document_writer {
        if !writer.join().unwrap_or(false) && exit == 0 {
            return AppError::io(format!("the {name} launcher could not be given its input"))
                .into();
        }
    }
    let output = match output {
        Some(read) => read,
        // The process has ended; its stdout closes with it, unless something it started still holds it open.
        None => {
            match stdout_receiver.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
                Ok(read) => read,
                Err(_) => return timed_out(),
            }
        }
    };
    let stderr = stderr_receiver
        .recv_timeout(Duration::from_millis(500))
        .unwrap_or_default();
    match output {
        Ok(Some(stdout)) => parse_output(words.shape, exit, &stdout, &stderr),
        Ok(None) => unreadable(exit, &format!("more than {cap} bytes"), &stderr),
        Err(error) => AppError::io(format!(
            "the {name} launcher's output could not be read: {error}"
        ))
        .into(),
    }
}

/// The most one line of a streaming call may be, but its result's (0.37.0 round 3 §1.11): a frame is a few hundred
/// bytes, and a thinking excerpt at most 2,000 characters.
pub const STREAM_LINE_CAP: usize = 64 * 1024;
/// The most a streaming call may print in all, its result with it: `cli`'s own cap.
pub const STREAM_TOTAL_CAP: usize = STDOUT_CAP;
/// How long a streaming call has to end on SIGTERM before its group is killed.
const STREAM_KILL_GRACE: Duration = Duration::from_secs(2);

/// One running streaming call, as `cli_stream_cancel` reaches it: whether Stop was pressed, and its CLI's process id
/// (and so its group's) from when it started until it is reaped.
#[derive(Debug, Default)]
pub struct StreamHandle {
    cancelled: AtomicBool,
    /// 0 before the CLI starts and once it is reaped (security review L6): a reaped process's id may name another one.
    /// Held while `end_now` signals, so the call is never reaped in between.
    pid: Mutex<u32>,
}

impl StreamHandle {
    /// The CLI started as `pid`.
    fn set_pid(&self, pid: u32) {
        *self
            .pid
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = pid;
    }

    /// Stop: the call's loop ends the CLI's process group at its next look.
    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
    }

    fn cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }

    /// The app is quitting: no loop will look again, so the CLI's group is sent SIGTERM now, and the CLI ends the
    /// `claude` it runs on its own (§1.3).
    fn end_now(&self) {
        self.cancel();
        // Held until the signal is sent: the loop forgets the id before it reaps the call, so the id is the call's.
        let held = self
            .pid
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let pid = *held;
        if pid == 0 {
            return;
        }
        // The call's own group, by its leader's id: through the guarded kill (never 0, 1, this process or its group).
        #[cfg(unix)]
        let _ = crate::kill_guard::signal_group_of(i64::from(pid), crate::kill_guard::Signal::Term);
        #[cfg(windows)]
        {
            let system = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into());
            let _ = Command::new(format!("{system}\\System32\\taskkill.exe"))
                .args(["/T", "/F", "/PID", &pid.to_string()])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
        }
    }
}

/// The streaming calls running now, by the id the window gave each (`cli_stream`, `cli_stream_cancel`).
#[derive(Debug, Default)]
pub struct Streams {
    running: Mutex<HashMap<String, Arc<StreamHandle>>>,
}

impl Streams {
    /// A new call's handle, under `id`; refused when a call of that id is running.
    pub fn start(&self, id: &str) -> Result<Arc<StreamHandle>, AppError> {
        let mut running = self
            .running
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if running.contains_key(id) {
            return Err(AppError::refused("a streaming call of that id is running"));
        }
        let handle = Arc::new(StreamHandle::default());
        running.insert(id.to_string(), handle.clone());
        Ok(handle)
    }

    /// Stop the call named `id`; a call that already ended, or never ran, is no error.
    pub fn cancel(&self, id: &str) {
        let running = self
            .running
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(handle) = running.get(id) {
            handle.cancel();
        }
    }

    /// The app is quitting (`RunEvent::Exit`): every call running ends its group now, so no `claude` outlives the app.
    pub fn end_all(&self) {
        let running = self
            .running
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        for handle in running.values() {
            handle.end_now();
        }
    }

    /// The call named `id` has ended.
    pub fn finish(&self, id: &str) {
        let mut running = self
            .running
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        running.remove(id);
    }
}

/// A streaming call's id, as the window makes one (`crypto.randomUUID()`): a UUID in lower case.
pub fn stream_id(value: &str) -> bool {
    static UUID: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
            .expect("a pattern")
    });
    UUID.is_match(value)
}

/// What a streaming call's stdout reader hands its loop.
enum StreamRead {
    Line(Vec<u8>),
    /// More than the call may print in all.
    TooMuch,
    End,
    Failed(io::Error),
}

/// Reads `reader` line by line, each line whole, until it ends or `cap` bytes in all have been read.
fn read_lines(reader: impl Read, cap: usize, sender: mpsc::Sender<StreamRead>) {
    let mut reader = io::BufReader::new(reader);
    let mut total = 0usize;
    loop {
        let mut line = Vec::new();
        let room = (cap - total) as u64 + 1;
        match (&mut reader).take(room).read_until(b'\n', &mut line) {
            Ok(0) => {
                let _ = sender.send(StreamRead::End);
                return;
            }
            Ok(read) => {
                total += read;
                if total > cap {
                    let _ = sender.send(StreamRead::TooMuch);
                    return;
                }
                if sender.send(StreamRead::Line(line)).is_err() {
                    return;
                }
            }
            Err(error) => {
                let _ = sender.send(StreamRead::Failed(error));
                return;
            }
        }
    }
}

/// Whether the streaming call has exited, looked at without reaping it (security review L6). On macOS and Linux a
/// process that has exited but is not reaped keeps its id, and its group's, so they name nothing else until
/// `reap`; on Windows `Child` keeps the process's handle open, which keeps its id from being given to another. An
/// error when it cannot be looked at, as when something else reaped it.
#[cfg(unix)]
fn peek_exit(child: &mut std::process::Child) -> io::Result<bool> {
    let pid: libc::id_t = child.id();
    loop {
        // SAFETY: an all-zero siginfo_t is a valid value of it, for waitid to fill.
        let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
        // SAFETY: waitid writes only into `info`; WNOWAIT leaves the child to be waited for again, WNOHANG never waits.
        let looked = unsafe {
            libc::waitid(
                libc::P_PID,
                pid,
                &mut info,
                libc::WEXITED | libc::WNOHANG | libc::WNOWAIT,
            )
        };
        if looked == 0 {
            // SAFETY: si_pid reads the field waitid filled in; it stays 0 when the child has not exited.
            return Ok(unsafe { info.si_pid() } != 0);
        }
        let error = io::Error::last_os_error();
        if error.kind() != io::ErrorKind::Interrupted {
            return Err(error);
        }
    }
}

#[cfg(windows)]
fn peek_exit(child: &mut std::process::Child) -> io::Result<bool> {
    child.try_wait().map(|status| status.is_some())
}

/// Reaps the streaming call, after taking its id from `handle`, so nothing signals that id once it may be another
/// process's (L6).
fn reap(
    child: &mut std::process::Child,
    handle: &StreamHandle,
) -> io::Result<std::process::ExitStatus> {
    handle.set_pid(0);
    child.wait()
}

/// Ends the streaming call's whole group: its process group on macOS and Linux, its tree on Windows. Whether it was
/// signalled: only a call that is not yet reaped is (security review L6), as its id, and its group's, still name it;
/// a reaped one's may name another process's by now. On macOS and Linux a call that has exited but is not yet reaped
/// is signalled, so what it started that still holds its output goes too; Windows ends no tree whose root is gone.
fn end_group(child: &mut std::process::Child, force: bool) -> bool {
    #[cfg(unix)]
    {
        // Looked at first: one that cannot be looked at was reaped, and is never signalled.
        if peek_exit(child).is_err() {
            return false;
        }
        let signal = if force {
            crate::kill_guard::Signal::Kill
        } else {
            crate::kill_guard::Signal::Term
        };
        // The call's own group, made for it at spawn, whose leader was looked at just now and is reaped only by
        // `reap`, after this: through the guarded kill (never 0, 1, this process or its group).
        let _ = crate::kill_guard::signal_group_of(i64::from(child.id()), signal);
        true
    }
    #[cfg(windows)]
    {
        let _ = force;
        // Looked at first: one that has exited is not ended again, its tree no longer reachable through it.
        if !matches!(child.try_wait(), Ok(None)) {
            return false;
        }
        let system = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into());
        let _ = Command::new(format!("{system}\\System32\\taskkill.exe"))
            .args(["/T", "/F", "/PID", &child.id().to_string()])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        let _ = child.kill();
        true
    }
}

/// Too much from a streaming call: a frame past its line, or the whole past its cap.
fn stream_too_large() -> AppError {
    AppError::too_large("Describe it sent more than the app takes.")
}

/// What a streaming call's loop has read: the result, when its line came; why the app ended the call, when it did; and
/// whether its output has ended.
#[derive(Default)]
struct StreamState {
    result: Option<Value>,
    ending: Option<Result<CliResult, AppError>>,
    ended: bool,
}

impl StreamState {
    /// One thing the reader handed over. Once the app has ended the call, its lines are read and dropped.
    fn take(
        &mut self,
        read: StreamRead,
        line_cap: usize,
        on_frame: &mut dyn FnMut(Value) -> bool,
        handle: &StreamHandle,
    ) {
        match read {
            StreamRead::Line(line) if self.ending.is_none() => {
                self.line(&line, line_cap, on_frame, handle)
            }
            StreamRead::Line(_) => {}
            StreamRead::TooMuch => {
                self.ending.get_or_insert(Err(stream_too_large()));
                self.ended = true;
            }
            StreamRead::Failed(error) => {
                self.ending.get_or_insert(Err(AppError::io(format!(
                    "the launcher's output could not be read: {error}"
                ))));
                self.ended = true;
            }
            StreamRead::End => self.ended = true,
        }
    }

    /// One line: a frame, handed on; the result, kept; anything else, or anything after the result, unreadable.
    fn line(
        &mut self,
        line: &[u8],
        line_cap: usize,
        on_frame: &mut dyn FnMut(Value) -> bool,
        handle: &StreamHandle,
    ) {
        let text = line.strip_suffix(b"\n").unwrap_or(line);
        let text = text.strip_suffix(b"\r").unwrap_or(text);
        if text.iter().all(u8::is_ascii_whitespace) {
            return;
        }
        let frame = serde_json::from_slice::<Value>(text).ok();
        let kind = frame
            .as_ref()
            .and_then(|frame| frame.get("frame"))
            .and_then(Value::as_str)
            .map(str::to_string);
        if self.result.is_some() || kind.is_none() {
            self.ending = Some(Ok(unreadable(-1, "a line that is not a frame", b"")));
            return;
        }
        // The result may be as long as the call's whole output; a frame may not.
        if kind.as_deref() == Some("result") {
            self.result = frame.and_then(|mut frame| frame.get_mut("result").map(Value::take));
            if self.result.is_none() {
                self.ending = Some(Ok(unreadable(-1, "a result with nothing in it", b"")));
            }
            return;
        }
        if text.len() > line_cap {
            self.ending = Some(Err(stream_too_large()));
            return;
        }
        // A frame of a kind this app does not know is passed over: a later CLI may say more. The agent's own words, its
        // look-ups and what each found (round 4 §2) go on as its thinking does: until the owner's look on 2026-10-30
        // they were passed over here, so the conversation showed none of what the agent did.
        if matches!(
            kind.as_deref(),
            Some(
                "stage"
                    | "writing"
                    | "thinking"
                    | "text"
                    | "tool"
                    | "tool-result"
                    | "session"
                    // A local model's pull, step by step (0.37.0, `judge local-pull`).
                    | "progress"
            )
        ) && !on_frame(frame.unwrap_or(Value::Null))
        {
            // The window is gone: as Stop.
            handle.cancel();
        }
    }
}

/// Runs a streaming call (0.37.0 round 3 §1.11): only one `Call::stream_words` takes, Describe it, in a process group
/// of its own. Each line it prints before its result is parsed and handed to `on_frame` as it comes, in order; the
/// result line, `{ "frame": "result", "result": … }`, is read as `cli` reads the call's output, with its exit code. A
/// frame line over `STREAM_LINE_CAP`, or more than `STREAM_TOTAL_CAP` in all, ends the call with `APP_TOO_LARGE`; a line
/// that is not a frame, or one after the result, ends it unreadable. Stop (`handle`), or `on_frame` saying the window is
/// gone, ends its group: SIGTERM, then SIGKILL after 2 seconds. Never panics.
pub fn run_stream(
    call: &Call,
    ctx: &RunContext,
    handle: &StreamHandle,
    on_frame: &mut dyn FnMut(Value) -> bool,
) -> Result<CliResult, AppError> {
    run_stream_with(
        call,
        ctx,
        handle,
        on_frame,
        STREAM_LINE_CAP,
        STREAM_TOTAL_CAP,
    )
}

pub(crate) fn run_stream_with(
    call: &Call,
    ctx: &RunContext,
    handle: &StreamHandle,
    on_frame: &mut dyn FnMut(Value) -> bool,
    line_cap: usize,
    total_cap: usize,
) -> Result<CliResult, AppError> {
    let words = call.stream_words()?;
    let name = words.product.name();
    let program = match launcher_program(&words, ctx) {
        Ok(program) => program,
        Err(failed) => return Ok(failed),
    };
    let mut command = command_for(&words, &program, &ctx.folders, true);
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    let document = call.input();
    if document.is_some() {
        command.stdin(Stdio::piped());
    }
    let mut child = command.spawn().map_err(|error| {
        AppError::io(format!("the {name} launcher could not be started: {error}"))
    })?;
    handle.set_pid(child.id());
    let mut document_writer = None;
    if let Some(document) = document {
        let Some(mut stdin) = child.stdin.take() else {
            end_group(&mut child, true);
            let _ = reap(&mut child, handle);
            return Err(AppError::io(format!(
                "the {name} launcher could not be given its input"
            )));
        };
        document_writer = Some(thread::spawn(move || {
            stdin.write_all(&document).is_ok()
                && stdin.write_all(b"\n").is_ok()
                && stdin.flush().is_ok()
        }));
    }
    let (Some(stdout), Some(stderr)) = (child.stdout.take(), child.stderr.take()) else {
        end_group(&mut child, true);
        let _ = reap(&mut child, handle);
        return Err(AppError::io("the launcher's output could not be read"));
    };
    let (line_sender, lines) = mpsc::channel();
    thread::spawn(move || read_lines(stdout, total_cap, line_sender));
    let (stderr_sender, stderr_receiver) = mpsc::channel();
    thread::spawn(move || {
        let _ = stderr_sender.send(read_stderr(stderr));
    });

    let deadline = Instant::now() + words.timeout;
    let mut read = StreamState::default();
    let mut terminated_at: Option<Instant> = None;
    // When the call was seen to have exited: it is reaped only after the loop, so until then its id is its own.
    let mut exited: Option<Instant> = None;
    loop {
        // What has come, in order: one wait of up to POLL, then every line already there, a batch at a time, so Stop
        // and the deadline are looked at however fast the call prints.
        if read.ended {
            thread::sleep(POLL);
        } else {
            match lines.recv_timeout(POLL) {
                Ok(first) => {
                    read.take(first, line_cap, on_frame, handle);
                    for _ in 0..256 {
                        match lines.try_recv() {
                            Ok(next) => read.take(next, line_cap, on_frame, handle),
                            Err(mpsc::TryRecvError::Empty) => break,
                            Err(mpsc::TryRecvError::Disconnected) => {
                                read.ended = true;
                                break;
                            }
                        }
                    }
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => read.ended = true,
            }
        }
        if exited.is_none() {
            match peek_exit(&mut child) {
                Ok(true) => exited = Some(Instant::now()),
                Ok(false) => {}
                Err(error) => {
                    end_group(&mut child, true);
                    let _ = reap(&mut child, handle);
                    return Err(AppError::io(format!(
                        "the {name} launcher could not be watched: {error}"
                    )));
                }
            }
        }
        if let Some(at) = exited {
            if read.ended {
                break;
            }
            // The call ended, but something it started still holds its output open: that goes too — its group is
            // signalled while the call is not yet reaped, so the group's id is still its own — and then the output is
            // read no further.
            if at.elapsed() >= STREAM_KILL_GRACE {
                end_group(&mut child, true);
            }
            if at.elapsed() >= STREAM_KILL_GRACE * 2 {
                break;
            }
            continue;
        }
        if read.ending.is_none() && handle.cancelled() {
            read.ending = Some(Ok(CliResult::Failed {
                exit: -1,
                code: "APP_CANCELLED".into(),
                message: "Stopped. Send a message to carry on.".into(),
                hint: None,
            }));
        }
        if read.ending.is_none() && Instant::now() >= deadline {
            read.ending = Some(Ok(AppError::timeout(format!(
                "the {name} launcher did not answer within {} minutes, so it was stopped",
                words.timeout.as_secs() / 60
            ))
            .into()));
        }
        // An ending the app chose: SIGTERM to the group, so the CLI ends `claude`'s, then SIGKILL after the grace.
        if read.ending.is_some() {
            match terminated_at {
                None => {
                    end_group(&mut child, false);
                    terminated_at = Some(Instant::now());
                }
                Some(at) if at.elapsed() >= STREAM_KILL_GRACE => {
                    end_group(&mut child, true);
                }
                Some(_) => {}
            }
        }
    }
    // Reaped only now, its id taken from the handle first: nothing signals it after this.
    let status = reap(&mut child, handle).map_err(|error| {
        AppError::io(format!("the {name} launcher could not be watched: {error}"))
    })?;
    let StreamState { ending, result, .. } = read;
    if let Some(ending) = ending {
        return ending;
    }
    let exit = status.code().unwrap_or(-1);
    if let Some(writer) = document_writer {
        if !writer.join().unwrap_or(false) && exit == 0 {
            return Err(AppError::io(format!(
                "the {name} launcher could not be given its input"
            )));
        }
    }
    let stderr = stderr_receiver
        .recv_timeout(Duration::from_millis(500))
        .unwrap_or_default();
    let result = result
        .map(|value| serde_json::to_vec(&value).unwrap_or_default())
        .unwrap_or_default();
    Ok(parse_output(Shape::Bare, exit, &result, &stderr))
}

/// Everything `reader` gives, or `None` once it gives more than `cap` bytes.
pub fn read_capped(reader: impl Read, cap: usize) -> io::Result<Option<Vec<u8>>> {
    let mut buffer = Vec::new();
    reader.take(cap as u64 + 1).read_to_end(&mut buffer)?;
    Ok((buffer.len() <= cap).then_some(buffer))
}

/// The first `STDERR_KEPT` bytes of stderr; the rest is read and dropped.
fn read_stderr(mut reader: impl Read) -> Vec<u8> {
    let mut kept = Vec::new();
    let _ = (&mut reader)
        .take(STDERR_KEPT as u64)
        .read_to_end(&mut kept);
    let _ = io::copy(&mut reader, &mut io::sink());
    kept
}

/// stderr as text, trimmed and cut to `STDERR_SHOWN` characters. A direct read shows a failure's words the same way
/// (`direct_reads`).
pub(crate) fn excerpt(stderr: &[u8]) -> String {
    String::from_utf8_lossy(stderr)
        .trim()
        .chars()
        .take(STDERR_SHOWN)
        .collect()
}

fn unreadable(exit: i32, why: &str, stderr: &[u8]) -> CliResult {
    let shown = excerpt(stderr);
    CliResult::Failed {
        exit,
        code: "APP_UNREADABLE_OUTPUT".into(),
        message: format!(
            "agent-communications answered with output the app could not read ({why})"
        ),
        hint: (!shown.is_empty()).then_some(shown),
    }
}

static VERSION: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$").expect("a pattern")
});

/// What a call's output says, read in its shape:
/// - **envelope:** exactly one JSON value. `ok: true` is `Ok`, keeping the exit code; `APPROVAL_PENDING` with an id
///   and a preview is `ApprovalPending`; any other error is `Failed`. The pre-0.24 doctor pair — its report, then a
///   `CONFIG` error — reads as its first envelope.
/// - **bare:** one JSON value at exit 0 is `Ok`; a non-zero exit is `Failed` (`CLI_FAILED`) with stderr's text.
/// - **version line:** one version, alone on its line.
///
/// Anything else is `Failed` (`APP_UNREADABLE_OUTPUT`).
pub fn parse_output(shape: Shape, exit: i32, stdout: &[u8], stderr: &[u8]) -> CliResult {
    match shape {
        Shape::VersionLine => {
            if exit != 0 {
                return cli_failed(exit, stderr, "--version");
            }
            let text = String::from_utf8_lossy(stdout);
            let line = text.trim_end_matches(['\n', '\r']);
            if line.contains(['\n', '\r']) || !VERSION.is_match(line) {
                return unreadable(exit, "no version", stderr);
            }
            CliResult::Version {
                version: line.to_string(),
            }
        }
        Shape::Bare => {
            if exit != 0 {
                return cli_failed(exit, stderr, "the events service's command");
            }
            match values(stdout).as_deref() {
                Some([value]) => CliResult::Ok {
                    exit,
                    data: value.clone(),
                },
                _ => unreadable(exit, "not one JSON value", stderr),
            }
        }
        Shape::Envelope => match values(stdout).as_deref() {
            Some([value]) => envelope(value, exit, stderr),
            Some([report, error]) if is_ok(report) && error_code(error) == Some("CONFIG") => {
                envelope(report, exit, stderr)
            }
            _ => unreadable(exit, "not one envelope", stderr),
        },
    }
}

/// Every JSON value in `stdout`, or `None` when any of it is not JSON.
fn values(stdout: &[u8]) -> Option<Vec<Value>> {
    serde_json::Deserializer::from_slice(stdout)
        .into_iter::<Value>()
        .collect::<Result<Vec<_>, _>>()
        .ok()
}

fn is_ok(value: &Value) -> bool {
    value.get("ok") == Some(&Value::Bool(true))
}

fn error_code(value: &Value) -> Option<&str> {
    if value.get("ok") != Some(&Value::Bool(false)) {
        return None;
    }
    value.get("error")?.get("code")?.as_str()
}

fn text(value: &Value, key: &str) -> Option<String> {
    value.get(key)?.as_str().map(str::to_string)
}

/// The most lines a batch's words may hold, and the longest each may be, in characters.
const LABEL_LINES: usize = 256;
const LABEL_LINE: usize = 1000;

/// What a batch of label changes waits on (core's `labelWaits` and `labelEffects`), held to its shape: two lists of
/// lines, each line some text with no control character, within the limits. Anything else is none, and the app names
/// the batch by its count alone.
fn pending_label(details: &Value) -> Option<crate::ipc::PendingLabel> {
    let lines = |key: &str| -> Option<Vec<String>> {
        let list = details.get(key)?.as_array()?;
        if list.len() > LABEL_LINES {
            return None;
        }
        list.iter()
            .map(|line| {
                let line = line.as_str()?;
                (line.chars().count() <= LABEL_LINE && !line.chars().any(char::is_control))
                    .then(|| line.to_string())
            })
            .collect()
    };
    Some(crate::ipc::PendingLabel {
        waits: lines("labelWaits")?,
        effects: lines("labelEffects")?,
    })
}

/// Which profile a prepared change read, held to its shape: anything else is no answer, and the page refuses to go on.
fn pending_profile(details: &Value) -> Option<crate::ipc::PendingProfile> {
    let profile = details.get("profile")?;
    let organisation = text(profile, "organisation")?;
    let sha256 = text(profile, "sha256")?;
    let digest = sha256.len() == 64
        && sha256
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte));
    if !digest || crate::tenants::TenantWord::try_from(organisation.as_str()).is_err() {
        return None;
    }
    Some(crate::ipc::PendingProfile {
        organisation,
        label: text(profile, "label")?,
        sha256,
        brings: profile.get("brings").and_then(pending_brings),
    })
}

/// The longest string of what a profile brings the page is given, in characters, and the most of each list.
const BRINGS_TEXT: usize = 200;
const BRINGS_LIST: usize = 50;

/// A string of what a profile brings: 1 to `BRINGS_TEXT` characters, none a control character. Core made it safe already.
fn brings_text(value: &Value) -> Option<String> {
    let text = value.as_str()?;
    let count = text.chars().count();
    ((1..=BRINGS_TEXT).contains(&count) && !text.chars().any(char::is_control))
        .then(|| text.to_string())
}

fn brings_texts(value: &Value) -> Option<Vec<String>> {
    let list = value.as_array()?;
    if list.len() > BRINGS_LIST {
        return None;
    }
    list.iter().map(brings_text).collect()
}

/// What a profile brings (core's `bringsOf`), held to its shape, every field there and nothing else in it: anything else is
/// none, and the page then shows only the profile's name and file.
fn pending_brings(value: &Value) -> Option<crate::ipc::ProfileBrings> {
    use crate::ipc::{
        GoogleBrings, LinearBrings, ProfileBrings, Serves, SlackBrings, UpdatesBrings,
    };
    let only = |value: &Value, keys: &[&str]| {
        value.as_object().is_some_and(|object| {
            object.len() == keys.len() && keys.iter().all(|key| object.contains_key(*key))
        })
    };
    if !only(value, &["google", "slack", "linear", "updates"]) {
        return None;
    }
    let google = match &value["google"] {
        Value::Null => None,
        google if only(google, &["serves"]) => Some(GoogleBrings {
            serves: match &google["serves"] {
                Value::String(any) if any == "any" => Serves::Any("any"),
                domains => Serves::Domains(brings_texts(domains).filter(|list| !list.is_empty())?),
            },
        }),
        _ => return None,
    };
    let slack = match &value["slack"] {
        Value::Null => None,
        slack if only(slack, &["team", "apps", "agent"]) => {
            let apps = slack["apps"].as_array()?;
            let mut roles = Vec::new();
            for role in ["read", "send"] {
                if apps.iter().any(|app| app.as_str() == Some(role)) {
                    roles.push(role);
                }
            }
            if roles.len() != apps.len() {
                return None;
            }
            Some(SlackBrings {
                team: brings_text(&slack["team"])?,
                apps: roles,
                agent: slack["agent"].as_bool()?,
            })
        }
        _ => return None,
    };
    let linear_list = value["linear"].as_array()?;
    if linear_list.len() > BRINGS_LIST {
        return None;
    }
    let linear = linear_list
        .iter()
        .map(|each| {
            only(each, &["label", "teams"]).then_some(())?;
            Some(LinearBrings {
                label: brings_text(&each["label"])?,
                teams: brings_texts(&each["teams"])?,
            })
        })
        .collect::<Option<Vec<_>>>()?;
    let updates = match &value["updates"] {
        Value::Null => None,
        updates if only(updates, &["max", "background"]) => Some(UpdatesBrings {
            max: match &updates["max"] {
                Value::Null => None,
                Value::String(max) if max == "every-14-days" => Some("every-14-days"),
                Value::String(max) if max == "never" => Some("never"),
                _ => return None,
            },
            background: match &updates["background"] {
                Value::Null => None,
                Value::Bool(false) => Some(false),
                _ => return None,
            },
        }),
        _ => return None,
    };
    Some(ProfileBrings {
        google,
        slack,
        linear,
        updates,
    })
}

fn envelope(value: &Value, exit: i32, stderr: &[u8]) -> CliResult {
    if is_ok(value) {
        return CliResult::Ok {
            exit,
            data: value.get("data").cloned().unwrap_or(Value::Null),
        };
    }
    let (Some(code), Some(error)) = (error_code(value), value.get("error")) else {
        return unreadable(exit, "not an envelope", stderr);
    };
    let Some(message) = text(error, "message") else {
        return unreadable(exit, "an error with no message", stderr);
    };
    if code == "APPROVAL_PENDING" {
        if let Some(details) = error.get("details") {
            if let (Some(approval_id), Some(preview)) =
                (text(details, "approvalId"), text(details, "preview"))
            {
                // The id is handed to a terminal later: one the grammar refuses is not one the app reads.
                if !grammar::approval_id(&approval_id) {
                    return unreadable(exit, "an approval id the app does not recognise", stderr);
                }
                return CliResult::ApprovalPending {
                    approval_id,
                    preview,
                    expires_at: text(details, "expiresAt"),
                    profile: pending_profile(details).map(Box::new),
                    label: pending_label(details).map(Box::new),
                };
            }
        }
    }
    CliResult::Failed {
        exit,
        code: linear_app_reason(error).unwrap_or_else(|| code.to_string()),
        message,
        hint: text(error, "hint"),
    }
}

/// The reasons a Linear app approval fails for (design 2026-11-26-linear-app-connect D2–D5). The events CLI sends each as
/// `details.reason` under a broader code (`AUTH_REQUIRED`, `CONFLICT`, `CONFIG`, `USAGE`); for these seven the reason is
/// the app's code, so the connect sheet can tell a declined approval from one that ran out of time. Every other failure
/// keeps its code.
const LINEAR_APP_REASONS: [&str; 7] = [
    "LINEAR_APPROVAL_DECLINED",
    "LINEAR_APPROVAL_TIMEOUT",
    "LINEAR_APPROVAL_CANCELLED",
    "LINEAR_PORT_IN_USE",
    "LINEAR_NO_APP",
    "LINEAR_OTHER_WORKSPACE",
    "LINEAR_NEEDS_APPROVAL",
];

fn linear_app_reason(error: &Value) -> Option<String> {
    let reason = text(error.get("details")?, "reason")?;
    LINEAR_APP_REASONS
        .contains(&reason.as_str())
        .then_some(reason)
}

fn cli_failed(exit: i32, stderr: &[u8], what: &str) -> CliResult {
    let shown = excerpt(stderr);
    CliResult::Failed {
        exit,
        code: "CLI_FAILED".into(),
        message: if shown.is_empty() {
            format!("{what} ended with exit {exit} and said nothing")
        } else {
            shown
        },
        hint: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    // `Words` and the clock are used only by the Unix-only tests that start a real launcher.
    #[cfg_attr(windows, allow(unused_imports))]
    use crate::allowlist::{samples, Call, Shape, Words, ID};
    use crate::launchers::{Product, Program};
    use crate::paths::{Folders, Platform};
    use serde_json::json;
    use std::ffi::OsString;
    #[cfg_attr(windows, allow(unused_imports))]
    use std::sync::Arc;
    #[cfg_attr(windows, allow(unused_imports))]
    use std::time::{Duration, Instant};

    fn envelope(shape: Shape, exit: i32, stdout: &str) -> CliResult {
        parse_output(shape, exit, stdout.as_bytes(), b"")
    }

    fn failed_code(result: &CliResult) -> &str {
        match result {
            CliResult::Failed { code, .. } => code,
            other => panic!("not a failure: {other:?}"),
        }
    }

    fn example_folders() -> Folders {
        Folders {
            config_dir: "/home/example/.config/agent-communications".into(),
            state_dir: "/home/example/.config/agent-communications/state".into(),
            data_dir: "/home/example/.local/share/agent-communications".into(),
            secrets_dir: "/home/example/.config/agent-communications/secrets".into(),
        }
    }

    #[test]
    fn an_ok_envelope_keeps_its_exit_code() {
        assert_eq!(
            envelope(
                Shape::Envelope,
                0,
                "{\"ok\":true,\"schemaVersion\":1,\"data\":[{\"id\":\"x\"}]}\n"
            ),
            CliResult::Ok {
                exit: 0,
                data: json!([{ "id": "x" }])
            }
        );
        // Doctor's report when a check fails: an ok envelope, and exit 78, both kept.
        assert_eq!(
            envelope(
                Shape::Envelope,
                78,
                "{\"ok\":true,\"schemaVersion\":1,\"data\":{\"ok\":false,\"checks\":[]}}\n"
            ),
            CliResult::Ok {
                exit: 78,
                data: json!({ "ok": false, "checks": [] })
            }
        );
    }

    #[test]
    fn approval_pending_carries_id_preview_and_expiry() {
        let stdout = json!({
            "ok": false,
            "schemaVersion": 1,
            "error": {
                "code": "APPROVAL_PENDING",
                "message": "this change needs approval first: updates never",
                "hint": "run the approve command",
                "details": {
                    "approvalId": ID,
                    "policy": "chat",
                    "preview": "Updates: every-14-days → never\n<untrusted-content>x</untrusted-content>",
                    "expiresAt": "2026-10-19T12:00:00.000Z",
                    "approval": {}
                }
            }
        })
        .to_string();
        assert_eq!(
            envelope(Shape::Envelope, 10, &stdout),
            CliResult::ApprovalPending {
                approval_id: ID.into(),
                preview: "Updates: every-14-days → never\n<untrusted-content>x</untrusted-content>"
                    .into(),
                expires_at: Some("2026-10-19T12:00:00.000Z".into()),
                profile: None,
                label: None,
            }
        );
        // An id the grammar refuses is not one the app will hand to a terminal: the output is unreadable.
        let forged = stdout.replace(ID, "ap_; rm -rf ~");
        assert_eq!(
            failed_code(&envelope(Shape::Envelope, 10, &forged)),
            "APP_UNREADABLE_OUTPUT"
        );
        // No expiry is no expiry.
        let bare = json!({"ok":false,"error":{"code":"APPROVAL_PENDING","message":"m","details":{"approvalId":ID,"preview":"p"}}});
        assert_eq!(
            envelope(Shape::Envelope, 10, &bare.to_string()),
            CliResult::ApprovalPending {
                approval_id: ID.into(),
                preview: "p".into(),
                expires_at: None,
                profile: None,
                label: None,
            }
        );
    }

    #[test]
    fn a_pending_profile_is_read_from_its_fields_and_held_to_its_shape() {
        let sha = "7f3a91c2e04d".to_string() + &"0".repeat(52);
        let with = |profile: Value| {
            json!({"ok":false,"error":{"code":"APPROVAL_PENDING","message":"m","details":{"approvalId":ID,"preview":"a preview that says profile SHA-256 abcd","profile":profile}}})
            .to_string()
        };
        let good = with(json!({"organisation":"acme","label":"Acme","sha256":sha}));
        match envelope(Shape::Envelope, 10, &good) {
            CliResult::ApprovalPending { profile, .. } => assert_eq!(
                profile,
                Some(Box::new(crate::ipc::PendingProfile {
                    organisation: "acme".into(),
                    label: "Acme".into(),
                    sha256: sha.clone(),
                    brings: None,
                }))
            ),
            other => panic!("{other:?}"),
        }
        for bad in [
            json!({"organisation":"acme","label":"Acme"}),
            json!({"organisation":"acme","label":"Acme","sha256":"abcd"}),
            json!({"organisation":"acme","label":"Acme","sha256":"Z".repeat(64)}),
            json!({"organisation":"not a word","label":"Acme","sha256":sha}),
            json!({"organisation":"acme","sha256":sha}),
            json!("acme"),
        ] {
            match envelope(Shape::Envelope, 10, &with(bad.clone())) {
                CliResult::ApprovalPending { profile, .. } => assert_eq!(profile, None, "{bad}"),
                other => panic!("{other:?}"),
            }
        }
        // None is left out of what the page reads, so a result that has none reads as before.
        let bare = serde_json::to_value(CliResult::ApprovalPending {
            approval_id: ID.into(),
            preview: "p".into(),
            expires_at: None,
            profile: None,
            label: None,
        })
        .unwrap();
        assert!(bare.get("profile").is_none());
    }

    #[test]
    fn a_batchs_words_are_read_from_cores_details_and_held_to_their_shape() {
        let with = |details: Value| {
            let mut all = json!({"approvalId":ID,"preview":"Change how agents sign"});
            for (key, value) in details.as_object().cloned().unwrap_or_default() {
                all[key] = value;
            }
            json!({"ok":false,"error":{"code":"APPROVAL_PENDING","message":"m","details":all}})
                .to_string()
        };
        let good = with(json!({
            "labelWaits": ["What the agent label shows by default: word off"],
            "labelEffects": ["acme/gmail: \"🤖 Jo (agent)\" → \"🤖 Jo\""]
        }));
        match envelope(Shape::Envelope, 10, &good) {
            CliResult::ApprovalPending { label, .. } => assert_eq!(
                label,
                Some(Box::new(crate::ipc::PendingLabel {
                    waits: vec!["What the agent label shows by default: word off".into()],
                    effects: vec!["acme/gmail: \"🤖 Jo (agent)\" → \"🤖 Jo\"".into()],
                }))
            ),
            other => panic!("{other:?}"),
        }
        for bad in [
            json!({}),
            json!({ "labelWaits": ["a"] }),
            json!({ "labelWaits": "a", "labelEffects": [] }),
            json!({ "labelWaits": [1], "labelEffects": [] }),
            json!({ "labelWaits": ["a\u{7}b"], "labelEffects": [] }),
            json!({ "labelWaits": ["a\nb"], "labelEffects": [] }),
            json!({ "labelWaits": ["J".repeat(1001)], "labelEffects": [] }),
            json!({ "labelWaits": vec!["a"; 257], "labelEffects": [] }),
        ] {
            match envelope(Shape::Envelope, 10, &with(bad.clone())) {
                CliResult::ApprovalPending { label, .. } => assert_eq!(label, None, "{bad}"),
                other => panic!("{other:?}"),
            }
        }
    }

    /// What a profile brings goes to the page only in core's shape: every field, nothing else, short strings with no
    /// control character, and closed words where they are words. Anything else is none, and the rest is read as before.
    #[test]
    fn what_a_profile_brings_is_held_to_its_shape() {
        let sha = "7f3a91c2e04d".to_string() + &"0".repeat(52);
        let read = |brings: Value| {
            let line = json!({"ok":false,"error":{"code":"APPROVAL_PENDING","message":"m","details":{"approvalId":ID,"preview":"p","profile":{"organisation":"acme","label":"Acme","sha256":sha,"brings":brings}}}}).to_string();
            match envelope(Shape::Envelope, 10, &line) {
                CliResult::ApprovalPending {
                    profile: Some(profile),
                    ..
                } => profile.brings,
                other => panic!("{other:?}"),
            }
        };
        let good = json!({
            "google": { "serves": ["acme.example"] },
            "slack": { "team": "Acme", "apps": ["read", "send"], "agent": true },
            "linear": [{ "label": "Acme", "teams": ["ENG"] }],
            "updates": { "max": "every-14-days", "background": false }
        });
        let brings = read(good.clone()).expect("it is read");
        assert_eq!(
            serde_json::to_value(&brings).expect("json"),
            good,
            "the page reads what core said"
        );
        let none =
            json!({ "google": { "serves": "any" }, "slack": null, "linear": [], "updates": null });
        assert_eq!(
            serde_json::to_value(read(none.clone()).expect("it is read")).expect("json"),
            none
        );
        for bad in [
            json!({ "google": null, "slack": null, "linear": [] }),
            json!({ "google": null, "slack": null, "linear": [], "updates": null, "clientSecret": "s" }),
            json!({ "google": { "serves": "every" }, "slack": null, "linear": [], "updates": null }),
            json!({ "google": { "serves": [] }, "slack": null, "linear": [], "updates": null }),
            json!({ "google": { "serves": ["a\u{1b}b"] }, "slack": null, "linear": [], "updates": null }),
            json!({ "google": { "serves": "any", "clientId": "1-x" }, "slack": null, "linear": [], "updates": null }),
            json!({ "google": null, "slack": { "team": "Acme", "apps": ["admin"], "agent": false }, "linear": [], "updates": null }),
            json!({ "google": null, "slack": { "team": "", "apps": [], "agent": false }, "linear": [], "updates": null }),
            json!({ "google": null, "slack": { "team": "x".repeat(201), "apps": [], "agent": false }, "linear": [], "updates": null }),
            json!({ "google": null, "slack": null, "linear": [{ "label": "Acme" }], "updates": null }),
            json!({ "google": null, "slack": null, "linear": [], "updates": { "max": "always", "background": null } }),
            json!({ "google": null, "slack": null, "linear": [], "updates": { "max": null, "background": true } }),
            json!("everything"),
        ] {
            assert_eq!(read(bad.clone()), None, "{bad}");
        }
    }

    #[test]
    fn a_linear_app_reason_is_the_code_and_any_other_reason_is_not() {
        let declined = json!({"ok":false,"error":{"code":"AUTH_REQUIRED","message":"declined in Linear","details":{"reason":"LINEAR_APPROVAL_DECLINED"}}});
        assert_eq!(
            failed_code(&envelope(Shape::Envelope, 77, &declined.to_string())),
            "LINEAR_APPROVAL_DECLINED"
        );
        let port = json!({"ok":false,"error":{"code":"CONFLICT","message":"port in use","details":{"reason":"LINEAR_PORT_IN_USE"}}});
        assert_eq!(
            failed_code(&envelope(Shape::Envelope, 75, &port.to_string())),
            "LINEAR_PORT_IN_USE"
        );
        // A key Linear refused keeps AUTH_REQUIRED, which the key step reads as "Linear refused this key".
        let key = json!({"ok":false,"error":{"code":"AUTH_REQUIRED","message":"refused","details":{"reason":"LINEAR_KEY_REFUSED"}}});
        assert_eq!(
            failed_code(&envelope(Shape::Envelope, 77, &key.to_string())),
            "AUTH_REQUIRED"
        );
        let shaped = json!({"ok":false,"error":{"code":"AUTH_REQUIRED","message":"m","details":{"reason":7}}});
        assert_eq!(
            failed_code(&envelope(Shape::Envelope, 77, &shaped.to_string())),
            "AUTH_REQUIRED"
        );
    }

    #[test]
    fn an_error_envelope_is_failed_with_code_and_hint() {
        let stdout = json!({"ok":false,"schemaVersion":1,"error":{"code":"NOT_FOUND","message":"no approval ap_x","hint":"List them with approvals list."}});
        assert_eq!(
            envelope(Shape::Envelope, 66, &stdout.to_string()),
            CliResult::Failed {
                exit: 66,
                code: "NOT_FOUND".into(),
                message: "no approval ap_x".into(),
                hint: Some("List them with approvals list.".into()),
            }
        );
        let without_hint = json!({"ok":false,"error":{"code":"USAGE","message":"usage: label"}});
        assert_eq!(
            envelope(Shape::Envelope, 64, &without_hint.to_string()),
            CliResult::Failed {
                exit: 64,
                code: "USAGE".into(),
                message: "usage: label".into(),
                hint: None
            }
        );
        // An APPROVAL_PENDING without the id and preview it promises is just a failure.
        let incomplete = json!({"ok":false,"error":{"code":"APPROVAL_PENDING","message":"m"}});
        assert_eq!(
            failed_code(&envelope(Shape::Envelope, 10, &incomplete.to_string())),
            "APPROVAL_PENDING"
        );
        // Not an envelope at all.
        for stdout in [
            "",
            "Approvals: none\n",
            "{\"ok\":\"yes\"}",
            "[1,2]",
            "{\"ok\":false}",
            "{\"ok\":true,\"data\":1",
        ] {
            assert_eq!(
                failed_code(&envelope(Shape::Envelope, 0, stdout)),
                "APP_UNREADABLE_OUTPUT",
                "{stdout:?}"
            );
        }
    }

    #[test]
    fn two_envelopes_are_unreadable_except_the_legacy_doctor_pair() {
        let ok = json!({"ok":true,"schemaVersion":1,"data":{"ok":false,"checks":[]}}).to_string();
        let config = json!({"ok":false,"schemaVersion":1,"error":{"code":"CONFIG","message":"doctor found problems"}}).to_string();
        // Before 0.24, a failing doctor printed its report and then this error: the report is what it said.
        assert_eq!(
            envelope(Shape::Envelope, 78, &format!("{ok}\n{config}\n")),
            CliResult::Ok {
                exit: 78,
                data: json!({ "ok": false, "checks": [] })
            }
        );
        // Any other pair is two answers to one question.
        let other = json!({"ok":false,"error":{"code":"NOT_FOUND","message":"x"}}).to_string();
        for stdout in [
            format!("{ok}\n{ok}\n"),
            format!("{ok}\n{other}\n"),
            format!("{config}\n{ok}\n"),
            format!("{ok}\n{config}\n{config}\n"),
        ] {
            assert_eq!(
                failed_code(&envelope(Shape::Envelope, 78, &stdout)),
                "APP_UNREADABLE_OUTPUT",
                "{stdout}"
            );
        }
    }

    #[test]
    fn bare_json_is_ok_at_zero_and_failed_with_stderr_otherwise() {
        assert_eq!(
            parse_output(
                Shape::Bare,
                0,
                b"{\"switch\":\"enabled\",\"paused\":false}\n",
                b""
            ),
            CliResult::Ok {
                exit: 0,
                data: json!({ "switch": "enabled", "paused": false })
            }
        );
        // The events CLI's failures come as text on stderr, kept to 2000 characters.
        let long = format!("the events service is not running\n{}", "é".repeat(3000));
        match parse_output(Shape::Bare, 69, b"", long.as_bytes()) {
            CliResult::Failed {
                exit,
                code,
                message,
                hint,
            } => {
                assert_eq!(exit, 69);
                assert_eq!(code, "CLI_FAILED");
                assert!(message.starts_with("the events service is not running"));
                assert_eq!(message.chars().count(), 2000);
                assert_eq!(hint, None);
            }
            other => panic!("{other:?}"),
        }
        // A failure with nothing on stderr still says what happened.
        match parse_output(Shape::Bare, 3, b"{}", b"") {
            CliResult::Failed { code, message, .. } => {
                assert_eq!(code, "CLI_FAILED");
                assert!(message.contains('3'), "{message}");
            }
            other => panic!("{other:?}"),
        }
        assert_eq!(
            failed_code(&parse_output(Shape::Bare, 0, b"not json", b"")),
            "APP_UNREADABLE_OUTPUT"
        );
        assert_eq!(
            failed_code(&parse_output(Shape::Bare, 0, b"{}{}", b"")),
            "APP_UNREADABLE_OUTPUT"
        );
    }

    #[test]
    fn a_version_line_is_a_version() {
        for (stdout, version) in [
            ("0.21.0\n", "0.21.0"),
            ("0.24.0-feat-desktop\r\n", "0.24.0-feat-desktop"),
            ("1.2.3", "1.2.3"),
        ] {
            assert_eq!(
                parse_output(Shape::VersionLine, 0, stdout.as_bytes(), b""),
                CliResult::Version {
                    version: version.into()
                }
            );
        }
        for stdout in [
            "",
            "agent-communications 0.21.0\n",
            "0.21\n",
            "0.21.0\n0.22.0\n",
            "{\"ok\":true}",
        ] {
            assert_eq!(
                failed_code(&parse_output(Shape::VersionLine, 0, stdout.as_bytes(), b"")),
                "APP_UNREADABLE_OUTPUT",
                "{stdout:?}"
            );
        }
        assert_eq!(
            failed_code(&parse_output(Shape::VersionLine, 1, b"0.21.0\n", b"boom")),
            "CLI_FAILED"
        );
    }

    #[test]
    fn quiet_updates_is_off_only_for_doctor_and_update_status() {
        let program = Program {
            program: "/home/example/launch/core".into(),
            leading: vec![],
        };
        for (call, value) in samples() {
            let Ok(words) = call.words() else { continue };
            let loud = matches!(call, Call::Doctor { .. } | Call::UpdateStatus {});
            assert_eq!(words.quiet_updates, !loud, "{value}");
            let command = command_for(&words, &program, &example_folders(), true);
            let envs: Vec<(String, Option<String>)> = command
                .get_envs()
                .map(|(key, value)| {
                    (
                        key.to_string_lossy().into_owned(),
                        value.map(|v| v.to_string_lossy().into_owned()),
                    )
                })
                .collect();
            assert!(
                envs.contains(&("NO_COLOR".into(), Some("1".into()))),
                "{value}"
            );
            assert_eq!(
                envs.contains(&("AGENT_COMMS_UPDATE_CHECK".into(), Some("off".into()))),
                !loud,
                "{value}"
            );
        }
    }

    #[test]
    fn the_command_has_no_shell_and_ends_with_the_pins() {
        let folders = example_folders();
        let words = Call::ApprovalRevoke {
            approval_id: ID.to_string().try_into().expect("an id"),
        }
        .words()
        .expect("words");
        // POSIX: the launcher is the program; nothing reads the words but it.
        let posix = Program {
            program: "/home/example/.local/share/agent-communications/launch/core".into(),
            leading: vec![],
        };
        let command = command_for(&words, &posix, &folders, true);
        assert_eq!(command.get_program(), posix.program.as_str());
        let args: Vec<String> = command
            .get_args()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect();
        let mut expected = vec![
            "approvals".to_string(),
            "revoke".into(),
            ID.into(),
            "--json".into(),
        ];
        expected.extend(folders.pins());
        assert_eq!(args, expected);
        // Windows: node runs the launcher as its first word.
        let windows = Program {
            program: r"C:\Program Files\nodejs\node.exe".into(),
            leading: vec![
                r"C:\Users\example\AppData\Local\agent-communications\launch\core".into(),
            ],
        };
        let command = command_for(&words, &windows, &folders, true);
        assert_eq!(command.get_program(), windows.program.as_str());
        let args: Vec<String> = command
            .get_args()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect();
        assert_eq!(args[0], windows.leading[0]);
        assert_eq!(&args[1..], expected.as_slice());
        // No shell anywhere: the program is the launcher or node, never sh, cmd or powershell.
        for (call, _) in samples() {
            let Ok(words) = call.words() else { continue };
            let line = argv(&words, &posix, &folders, words.shape != Shape::VersionLine);
            assert_eq!(line[0], posix.program);
            for shell in [
                "sh",
                "bash",
                "zsh",
                "cmd",
                "cmd.exe",
                "powershell",
                "pwsh",
                "-c",
                "/c",
            ] {
                assert!(!line.iter().any(|word| word == shell), "{line:?}");
            }
        }
        // Without --json, as the terminal shows it, the pins still end the line.
        let plain = argv(&words, &posix, &folders, false);
        assert!(!plain.contains(&"--json".to_string()));
        assert!(plain.ends_with(&folders.pins()));
    }

    #[test]
    fn output_over_the_cap_is_unreadable() {
        let exact = vec![b'x'; 64];
        assert_eq!(
            read_capped(&exact[..], 64).expect("read"),
            Some(exact.clone())
        );
        let over = [b'x'; 65];
        assert_eq!(read_capped(&over[..], 64).expect("read"), None);
        assert_eq!(STDOUT_CAP, 8 * 1024 * 1024);
        #[cfg(unix)]
        {
            let (dir, folders) = fake_installation("#!/bin/sh\nyes x | head -c 4096\n");
            let words = Call::Label {}.words().expect("words");
            let result = run_with(&words, &context(folders), 1024);
            assert_eq!(failed_code(&result), "APP_UNREADABLE_OUTPUT", "{result:?}");
            drop(dir);
        }
    }

    #[cfg(unix)]
    fn fake_installation(core: &str) -> (tempfile::TempDir, Folders) {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().expect("a folder");
        let launch = dir.path().join("launch");
        std::fs::create_dir_all(&launch).expect("launch");
        let path = launch.join("core");
        std::fs::write(&path, core).expect("a launcher");
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755))
            .expect("executable");
        let data = dir.path().to_string_lossy().into_owned();
        let folders = Folders {
            config_dir: format!("{data}/config"),
            state_dir: format!("{data}/state"),
            data_dir: data.clone(),
            secrets_dir: format!("{data}/secrets"),
        };
        (dir, folders)
    }

    #[cfg(unix)]
    fn context(folders: Folders) -> RunContext {
        RunContext {
            folders,
            platform: Platform::current(),
            node: None,
        }
    }

    #[cfg(unix)]
    #[test]
    fn runs_a_fake_launcher_and_reads_its_envelope() {
        let (dir, folders) = fake_installation(
            "#!/bin/sh\nhere=$(dirname \"$0\")\nprintf '%s\\n' \"$@\" > \"$here/argv\"\nprintf '%s %s\\n' \"$NO_COLOR\" \"$AGENT_COMMS_UPDATE_CHECK\" > \"$here/env\"\nprintf '{\"ok\":true,\"schemaVersion\":1,\"data\":[]}\\n'\n",
        );
        let result = run(&Call::ApprovalsPending {}, &context(folders.clone()));
        assert_eq!(
            result,
            CliResult::Ok {
                exit: 0,
                data: json!([])
            }
        );
        let argv = std::fs::read_to_string(dir.path().join("launch").join("argv")).expect("argv");
        let mut expected = vec![
            "approvals".to_string(),
            "list".into(),
            "--state".into(),
            "pending".into(),
            "--json".into(),
        ];
        expected.extend(folders.pins());
        assert_eq!(argv.lines().collect::<Vec<_>>(), expected);
        let env = std::fs::read_to_string(dir.path().join("launch").join("env")).expect("env");
        assert_eq!(env, "1 off\n");
        // The version, asked of the same launcher, takes no pins and no --json.
        let (_dir, folders) =
            fake_installation("#!/bin/sh\nprintf '%s\\n' \"$#\" >&2\nprintf '0.24.0\\n'\n");
        assert_eq!(
            run(
                &Call::Version {
                    product: Product::Core
                },
                &context(folders)
            ),
            CliResult::Version {
                version: "0.24.0".into()
            }
        );
    }

    /// A document the rule editor wrote reaches the events launcher on stdin, whole, and never in argv (0.33.0): one
    /// larger than a pipe's buffer too, while the launcher waits before it reads, and its answer is read as the events
    /// CLI's bare JSON.
    #[cfg(unix)]
    #[test]
    fn a_document_reaches_the_launcher_on_stdin_whole_and_never_in_argv() {
        use std::os::unix::fs::PermissionsExt;
        let (dir, folders) = fake_installation("#!/bin/sh\nexit 1\n");
        let launcher = dir.path().join("launch").join("events-daemon");
        std::fs::write(
            &launcher,
            "#!/bin/sh\nhere=$(dirname \"$0\")\nprintf '%s\\n' \"$@\" > \"$here/argv\"\nsleep 0.2\ncat > \"$here/stdin\"\nprintf '{\"objectId\":\"invoices\",\"version\":3}\\n'\n",
        )
        .expect("a launcher");
        std::fs::set_permissions(&launcher, std::fs::Permissions::from_mode(0o755))
            .expect("executable");
        // Past macOS's 16 KiB pipe buffer, inside the editor's 48 KiB.
        let long = "x".repeat(40 * 1024);
        let document = json!({ "ruleId": "invoices", "version": 3, "note": long });
        let call: Call =
            serde_json::from_value(json!({ "kind": "eventsRuleUpdate", "document": document }))
                .expect("a call");
        let result = run(&call, &context(folders.clone()));
        assert_eq!(
            result,
            CliResult::Ok {
                exit: 0,
                data: json!({ "objectId": "invoices", "version": 3 })
            }
        );
        let given = std::fs::read(dir.path().join("launch").join("stdin")).expect("stdin");
        let mut expected = serde_json::to_vec(&document).expect("json");
        expected.push(b'\n');
        assert_eq!(given, expected);
        let argv = std::fs::read_to_string(dir.path().join("launch").join("argv")).expect("argv");
        let mut words = vec![
            "rule".to_string(),
            "update".into(),
            "-".into(),
            "--json".into(),
        ];
        words.extend(folders.pins());
        assert_eq!(argv.lines().collect::<Vec<_>>(), words);
        assert!(!argv.contains("xxxx"), "the document is never a word");
    }

    /// An environment an agent's terminal, CI and a hostile login could leave the app with.
    fn hostile_env() -> Vec<(OsString, OsString)> {
        [
            ("HOME", "/example/home"),
            ("PATH", "/usr/bin:/bin"),
            ("LANG", "en_GB.UTF-8"),
            ("LC_ALL", "en_GB.UTF-8"),
            ("XDG_RUNTIME_DIR", "/run/user/501"),
            ("TMPDIR", "/example/tmp"),
            ("USER", "example"),
            ("DISPLAY", ":0"),
            ("CLAUDECODE", "1"),
            ("CODEX_HOME", "/example/codex"),
            ("CI", "true"),
            ("CURSOR_AGENT", "1"),
            ("XDG_AGENT_HINT", "x"),
            ("NODE_OPTIONS", "--require /example/evil.js"),
            ("NODE_PATH", "/example/evil"),
            ("AGENT_COMMS_CONFIG_DIR", "/example/elsewhere"),
            ("AGENT_COMMS_UPDATE_CHECK", "on"),
            ("LD_PRELOAD", "/example/evil.so"),
            ("DYLD_INSERT_LIBRARIES", "/example/evil.dylib"),
            ("GIO_MODULE_DIR", "/example/evil"),
            ("GITHUB_TOKEN", "never-this"),
        ]
        .into_iter()
        .map(|(name, value)| (name.into(), value.into()))
        .collect()
    }

    #[cfg_attr(windows, allow(dead_code))]
    const NEVER: &[&str] = &[
        "CLAUDECODE",
        "CODEX_HOME",
        "CI",
        "CURSOR_AGENT",
        "XDG_AGENT_HINT",
        "NODE_OPTIONS",
        "NODE_PATH",
        "AGENT_COMMS_CONFIG_DIR",
        "LD_PRELOAD",
        "DYLD_INSERT_LIBRARIES",
        "GIO_MODULE_DIR",
        "GITHUB_TOKEN",
    ];

    #[test]
    fn a_child_gets_only_the_allowed_variables() {
        let names = |kept: Vec<(OsString, OsString)>| -> Vec<String> {
            kept.into_iter()
                .map(|(name, _)| name.to_string_lossy().into_owned())
                .collect()
        };
        assert_eq!(
            names(child_env(hostile_env(), false, false)),
            [
                "HOME",
                "PATH",
                "LANG",
                "LC_ALL",
                "XDG_RUNTIME_DIR",
                "TMPDIR",
                "USER"
            ]
        );
        // A terminal opens a window: it gets the display too, and nothing else more.
        assert_eq!(
            names(child_env(hostile_env(), false, true)),
            [
                "HOME",
                "PATH",
                "LANG",
                "LC_ALL",
                "XDG_RUNTIME_DIR",
                "TMPDIR",
                "USER",
                "DISPLAY"
            ]
        );
        // Windows names its variables in any case, and they are read so; POSIX names are exact.
        let windows: Vec<(OsString, OsString)> = [
            ("Path", "C:\\Windows"),
            ("SystemRoot", "C:\\Windows"),
            ("UserProfile", "C:\\Users\\example"),
            ("Node_Options", "--require x"),
            ("ClaudeCode", "1"),
            ("Agent_Comms_Data_Dir", "C:\\x"),
        ]
        .into_iter()
        .map(|(name, value)| (name.into(), value.into()))
        .collect();
        assert_eq!(
            names(child_env(windows.clone(), true, false)),
            ["Path", "SystemRoot", "UserProfile"]
        );
        assert!(names(child_env(windows, false, false)).is_empty());
    }

    /// The child itself: what a launcher sees of an environment like that is only what `child_env` keeps, and the
    /// app's own two.
    #[cfg(unix)]
    #[test]
    fn a_hostile_variable_never_reaches_the_launcher() {
        let (dir, folders) = fake_installation(
            "#!/bin/sh\nenv > \"$(dirname \"$0\")/env\"\nprintf '{\"ok\":true,\"schemaVersion\":1,\"data\":[]}\\n'\n",
        );
        let words = Call::Label {}.words().expect("words");
        let program = Program {
            program: dir
                .path()
                .join("launch")
                .join("core")
                .to_string_lossy()
                .into_owned(),
            leading: vec![],
        };
        let mut env = hostile_env();
        // The child needs a real PATH for `dirname`.
        env.retain(|(name, _)| name != "PATH");
        env.push(("PATH".into(), "/usr/bin:/bin".into()));
        let output = command_with_env(&words, &program, &folders, true, env)
            .output()
            .expect("ran");
        assert!(output.status.success(), "{output:?}");
        let seen = std::fs::read_to_string(dir.path().join("launch").join("env")).expect("env");
        let names: Vec<&str> = seen
            .lines()
            .filter_map(|line| line.split_once('=').map(|(name, _)| name))
            .collect();
        for never in NEVER {
            assert!(
                !names.contains(never),
                "{never} reached the launcher: {names:?}"
            );
        }
        for kept in [
            "HOME",
            "LANG",
            "LC_ALL",
            "TMPDIR",
            "USER",
            "NO_COLOR",
            "AGENT_COMMS_UPDATE_CHECK",
        ] {
            assert!(names.contains(&kept), "{kept} did not: {names:?}");
        }
        assert!(seen.contains("AGENT_COMMS_UPDATE_CHECK=off\n"), "{seen}");
        assert!(!names.contains(&"DISPLAY"), "a CLI call opens no window");
    }

    #[cfg(unix)]
    #[test]
    fn a_launcher_that_hangs_is_killed_at_its_timeout() {
        let (_dir, folders) = fake_installation("#!/bin/sh\nexec sleep 30\n");
        let words = Words {
            timeout: Duration::from_millis(300),
            ..Call::Label {}.words().expect("words")
        };
        let started = Instant::now();
        let result = run_words(&words, &context(folders));
        assert_eq!(failed_code(&result), "APP_TIMEOUT", "{result:?}");
        assert!(
            started.elapsed() < Duration::from_secs(10),
            "{:?}",
            started.elapsed()
        );
    }

    /// A fake installation whose events launcher is `script` (0.37.0 round 3 §1.11).
    #[cfg(unix)]
    fn fake_events(script: &str) -> (tempfile::TempDir, Folders) {
        use std::os::unix::fs::PermissionsExt;
        let (dir, folders) = fake_installation("#!/bin/sh\nexit 1\n");
        let launcher = dir.path().join("launch").join("events-daemon");
        std::fs::write(&launcher, script).expect("a launcher");
        std::fs::set_permissions(&launcher, std::fs::Permissions::from_mode(0o755))
            .expect("executable");
        (dir, folders)
    }

    /// Describe it, a conversation's first turn: the one streaming call.
    #[cfg(unix)]
    fn describe_turn() -> Call {
        serde_json::from_value(json!({
            "kind": "eventsWorkflowDescribe",
            "request": { "v": 2, "words": "Open an issue.", "turns": [], "draft": null, "session": null },
            "provider": "claude-cli"
        }))
        .expect("a call")
    }

    /// `run_stream_with` on a fake, its frames kept.
    #[cfg(unix)]
    fn stream(
        folders: Folders,
        handle: &StreamHandle,
        line_cap: usize,
        total_cap: usize,
    ) -> (Result<CliResult, AppError>, Vec<Value>) {
        let mut frames = Vec::new();
        let result = run_stream_with(
            &describe_turn(),
            &context(folders),
            handle,
            &mut |frame| {
                frames.push(frame);
                true
            },
            line_cap,
            total_cap,
        );
        (result, frames)
    }

    /// Whether a process is gone, waiting up to three seconds for it to go.
    #[cfg(unix)]
    fn gone(pid: i32) -> bool {
        for _ in 0..150 {
            // SAFETY: kill with signal 0 only asks whether the process exists; it touches no memory.
            if unsafe { libc::kill(pid, 0) } != 0 {
                return true;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        false
    }

    /// A streaming call's frames reach the window in order, each as its line comes, and its result settles as `cli`'s
    /// does (0.37.0 round 3 §1.11): the words `--progress ndjson` added, the request on stdin.
    #[cfg(unix)]
    #[test]
    fn a_streaming_call_hands_on_each_frame_in_order_and_settles_with_its_result() {
        let (dir, folders) = fake_events(concat!(
            "#!/bin/sh\nhere=$(dirname \"$0\")\nprintf '%s\\n' \"$@\" > \"$here/argv\"\ncat > \"$here/stdin\"\n",
            "printf '{\"frame\":\"session\",\"id\":\"s\",\"folder\":\"/f\"}\\n'\n",
            "printf '{\"frame\":\"stage\",\"stage\":\"reading\"}\\n'\n",
            "printf '{\"frame\":\"later-kind\"}\\n'\n",
            "printf '{\"frame\":\"writing\",\"chars\":12}\\n'\n",
            "printf '{\"frame\":\"text\",\"text\":\"Looking at Slack.\"}\\n'\n",
            "printf '{\"frame\":\"tool\",\"id\":\"toolu_1\",\"name\":\"slack_search\",\"input\":{}}\\n'\n",
            "printf '{\"frame\":\"tool-result\",\"id\":\"toolu_1\",\"ok\":true,\"summary\":null,\"content\":\"\"}\\n'\n",
            "printf '{\"frame\":\"result\",\"result\":{\"v\":2,\"text\":\"t\"}}\\n'\n",
        ));
        let (result, frames) = stream(
            folders.clone(),
            &StreamHandle::default(),
            STREAM_LINE_CAP,
            STREAM_TOTAL_CAP,
        );
        assert_eq!(
            result.expect("a result"),
            CliResult::Ok {
                exit: 0,
                data: json!({ "v": 2, "text": "t" })
            }
        );
        // Every frame of a kind it knows, in order — the agent's words, a look-up and what it found among them (owner
        // feedback 2026-10-30: none of them reached the conversation); a kind this app does not know is passed over.
        assert_eq!(
            frames,
            vec![
                json!({ "frame": "session", "id": "s", "folder": "/f" }),
                json!({ "frame": "stage", "stage": "reading" }),
                json!({ "frame": "writing", "chars": 12 }),
                json!({ "frame": "text", "text": "Looking at Slack." }),
                json!({ "frame": "tool", "id": "toolu_1", "name": "slack_search", "input": {} }),
                json!({ "frame": "tool-result", "id": "toolu_1", "ok": true, "summary": null, "content": "" }),
            ]
        );
        let argv = std::fs::read_to_string(dir.path().join("launch").join("argv")).expect("argv");
        let mut words: Vec<String> = [
            "workflow",
            "describe",
            "--provider",
            "claude-cli",
            "--progress",
            "ndjson",
            "--json",
        ]
        .iter()
        .map(|word| word.to_string())
        .collect();
        words.extend(folders.pins());
        assert_eq!(argv.lines().collect::<Vec<_>>(), words);
        let stdin =
            std::fs::read_to_string(dir.path().join("launch").join("stdin")).expect("stdin");
        assert_eq!(
            serde_json::from_str::<Value>(stdin.trim()).expect("json"),
            json!({ "v": 2, "words": "Open an issue.", "turns": [], "draft": null, "session": null })
        );
        // A CLI that fails is read as `cli` reads it: its stderr's words, whatever frames came before.
        let (_dir, folders) = fake_events(concat!(
            "#!/bin/sh\ncat > /dev/null\nprintf '{\"frame\":\"stage\",\"stage\":\"reading\"}\\n'\n",
            "printf 'Claude stopped answering for 2 minutes. Your conversation is kept: send a message to carry on.\\n' >&2\n",
            "exit 69\n",
        ));
        let (result, frames) = stream(
            folders,
            &StreamHandle::default(),
            STREAM_LINE_CAP,
            STREAM_TOTAL_CAP,
        );
        assert_eq!(frames.len(), 1);
        assert_eq!(
            result.expect("a result"),
            CliResult::Failed {
                exit: 69,
                code: "CLI_FAILED".into(),
                message: "Claude stopped answering for 2 minutes. Your conversation is kept: send a message to carry on.".into(),
                hint: None,
            }
        );
        // A line that is not a frame, or a line after the result, is unreadable.
        for script in [
            "#!/bin/sh\ncat > /dev/null\nprintf 'Working…\\n'\n",
            "#!/bin/sh\ncat > /dev/null\nprintf '{\"frame\":\"result\",\"result\":{}}\\n{\"frame\":\"stage\",\"stage\":\"asking\"}\\n'\n",
            "#!/bin/sh\ncat > /dev/null\nprintf '{\"frame\":\"stage\",\"stage\":\"reading\"}\\n'\n",
        ] {
            let (_dir, folders) = fake_events(script);
            let (result, _) = stream(folders, &StreamHandle::default(), STREAM_LINE_CAP, STREAM_TOTAL_CAP);
            assert_eq!(failed_code(&result.expect("a result")), "APP_UNREADABLE_OUTPUT", "{script}");
        }
    }

    /// A frame line over 64 KiB, or more than the whole cap, ends the call with the app's words (§1.11); the result's
    /// line may be as long as the call's whole output.
    #[cfg(unix)]
    #[test]
    fn a_line_past_its_bound_or_too_much_in_all_ends_the_call() {
        let long = "x".repeat(65 * 1024);
        let (_dir, folders) = fake_events(&format!(
            "#!/bin/sh\ncat > /dev/null\nprintf '{{\"frame\":\"thinking\",\"text\":\"{long}\"}}\\n'\nexec sleep 30\n"
        ));
        let started = Instant::now();
        let (result, frames) = stream(
            folders,
            &StreamHandle::default(),
            STREAM_LINE_CAP,
            STREAM_TOTAL_CAP,
        );
        let error = result.expect_err("too large");
        assert_eq!(error.code, "APP_TOO_LARGE");
        assert_eq!(error.message, "Describe it sent more than the app takes.");
        assert!(frames.is_empty());
        assert!(
            started.elapsed() < Duration::from_secs(10),
            "{:?}",
            started.elapsed()
        );
        let (_dir, folders) = fake_events(&format!(
            "#!/bin/sh\ncat > /dev/null\nprintf '{{\"frame\":\"result\",\"result\":{{\"text\":\"{long}\"}}}}\\n'\n"
        ));
        let (result, _) = stream(
            folders,
            &StreamHandle::default(),
            STREAM_LINE_CAP,
            STREAM_TOTAL_CAP,
        );
        assert!(matches!(
            result.expect("a result"),
            CliResult::Ok { exit: 0, .. }
        ));
        let (_dir, folders) = fake_events(
            "#!/bin/sh\ncat > /dev/null\nwhile :; do printf '{\"frame\":\"writing\",\"chars\":1}\\n'; done\n",
        );
        let (result, frames) = stream(
            folders,
            &StreamHandle::default(),
            STREAM_LINE_CAP,
            64 * 1024,
        );
        assert_eq!(result.expect_err("too much").code, "APP_TOO_LARGE");
        assert!(!frames.is_empty());
    }

    /// Stop ends the call's whole process group — the CLI and what it started — and says so (§1.3, §1.11).
    #[cfg(unix)]
    #[test]
    fn cancel_kills_the_calls_group() {
        let (dir, folders) = fake_events(concat!(
            "#!/bin/sh\nhere=$(dirname \"$0\")\ncat > /dev/null\nsleep 30 &\n",
            "printf '%s\\n' \"$!\" > \"$here/child.tmp\"\nprintf '%s\\n' \"$$\" >> \"$here/child.tmp\"\n",
            "mv \"$here/child.tmp\" \"$here/child\"\n",
            "printf '{\"frame\":\"stage\",\"stage\":\"writing\"}\\n'\nwait\n",
        ));
        let handle = Arc::new(StreamHandle::default());
        let running = {
            let handle = handle.clone();
            std::thread::spawn(move || stream(folders, &handle, STREAM_LINE_CAP, STREAM_TOTAL_CAP))
        };
        let pids = dir.path().join("launch").join("child");
        let started = Instant::now();
        while !pids.exists() {
            assert!(
                started.elapsed() < Duration::from_secs(10),
                "the fake never started"
            );
            std::thread::sleep(Duration::from_millis(20));
        }
        let pids: Vec<i32> = std::fs::read_to_string(&pids)
            .expect("pids")
            .lines()
            .map(|line| line.parse().expect("a pid"))
            .collect();
        handle.cancel();
        let (result, frames) = running.join().expect("the stream");
        assert_eq!(
            result.expect("a result"),
            CliResult::Failed {
                exit: -1,
                code: "APP_CANCELLED".into(),
                message: "Stopped. Send a message to carry on.".into(),
                hint: None,
            }
        );
        assert_eq!(
            frames,
            vec![json!({ "frame": "stage", "stage": "writing" })]
        );
        for pid in pids {
            assert!(gone(pid), "{pid} is gone");
        }
        assert!(
            started.elapsed() < Duration::from_secs(10),
            "{:?}",
            started.elapsed()
        );
        // A CLI that ignores SIGTERM is killed, with its group, 2 seconds later.
        let (dir, folders) = fake_events(concat!(
            "#!/bin/sh\nhere=$(dirname \"$0\")\ncat > /dev/null\ntrap '' TERM\nsleep 30 &\n",
            "printf '%s\\n' \"$!\" > \"$here/child.tmp\"\nmv \"$here/child.tmp\" \"$here/child\"\n",
            "wait\nwait\n",
        ));
        let handle = Arc::new(StreamHandle::default());
        let running = {
            let handle = handle.clone();
            std::thread::spawn(move || stream(folders, &handle, STREAM_LINE_CAP, STREAM_TOTAL_CAP))
        };
        let child = dir.path().join("launch").join("child");
        let started = Instant::now();
        while !child.exists() {
            assert!(
                started.elapsed() < Duration::from_secs(10),
                "the fake never started"
            );
            std::thread::sleep(Duration::from_millis(20));
        }
        let child: i32 = std::fs::read_to_string(&child)
            .expect("pid")
            .trim()
            .parse()
            .expect("a pid");
        let cancelled = Instant::now();
        handle.cancel();
        let (result, _) = running.join().expect("the stream");
        assert_eq!(failed_code(&result.expect("a result")), "APP_CANCELLED");
        assert!(
            cancelled.elapsed() >= STREAM_KILL_GRACE,
            "{:?}",
            cancelled.elapsed()
        );
        assert!(gone(child), "what it started is gone too");
        // A window that is gone stops the call too.
        let (_dir, folders) = fake_events(
            "#!/bin/sh\ncat > /dev/null\nprintf '{\"frame\":\"stage\",\"stage\":\"reading\"}\\n'\nexec sleep 30\n",
        );
        let result = run_stream_with(
            &describe_turn(),
            &context(folders),
            &StreamHandle::default(),
            &mut |_| false,
            STREAM_LINE_CAP,
            STREAM_TOTAL_CAP,
        );
        assert_eq!(failed_code(&result.expect("a result")), "APP_CANCELLED");
    }

    /// A streaming call's group is signalled only while its leader is not reaped (security review L6): an exited leader
    /// not yet reaped keeps its id, and its group's, so they name nothing else; once reaped they may, so nothing is
    /// sent. Looking at whether it exited leaves it to be reaped.
    #[cfg(unix)]
    #[test]
    fn a_calls_group_is_never_signalled_once_its_leader_is_reaped() {
        use std::os::unix::process::CommandExt;
        let mut child = Command::new("/bin/sh")
            .args(["-c", "exit 3"])
            .process_group(0)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("a child");
        let started = Instant::now();
        while !peek_exit(&mut child).expect("looked at") {
            assert!(
                started.elapsed() < Duration::from_secs(10),
                "it never exited"
            );
            std::thread::sleep(Duration::from_millis(10));
        }
        // Exited and looked at, not reaped: it still holds its id, so its group may be signalled.
        assert!(peek_exit(&mut child).expect("looked at again"));
        assert!(end_group(&mut child, true), "signalled while not reaped");
        // Reaping it is still this code's, with its status.
        assert_eq!(child.wait().expect("reaped").code(), Some(3));
        // Reaped: its id may be another process's now, so nothing is signalled.
        assert!(!end_group(&mut child, false));
        assert!(!end_group(&mut child, true));
        // A handle forgets its call's id when the call is reaped, so quitting signals nothing after.
        let handle = StreamHandle::default();
        let mut child = Command::new("/bin/sh")
            .args(["-c", "exit 0"])
            .process_group(0)
            .spawn()
            .expect("a child");
        handle.set_pid(child.id());
        assert_eq!(reap(&mut child, &handle).expect("reaped").code(), Some(0));
        assert_eq!(*handle.pid.lock().expect("the id"), 0);
    }

    /// The call ends, but something it started still holds its output open: that goes too — its group is signalled
    /// while the call has exited but is not yet reaped — and the call settles (§1.11, security review L6).
    #[cfg(unix)]
    #[test]
    fn what_a_call_left_holding_its_output_is_ended_before_the_call_is_reaped() {
        let (dir, folders) = fake_events(concat!(
            "#!/bin/sh\nhere=$(dirname \"$0\")\ncat > /dev/null\nsleep 30 &\n",
            "printf '%s\\n' \"$!\" > \"$here/child.tmp\"\nmv \"$here/child.tmp\" \"$here/child\"\n",
            "printf '{\"frame\":\"stage\",\"stage\":\"reading\"}\\n'\nexit 0\n",
        ));
        let handle = StreamHandle::default();
        let started = Instant::now();
        let (result, frames) = stream(folders, &handle, STREAM_LINE_CAP, STREAM_TOTAL_CAP);
        let elapsed = started.elapsed();
        assert_eq!(
            failed_code(&result.expect("a result")),
            "APP_UNREADABLE_OUTPUT"
        );
        assert_eq!(
            frames,
            vec![json!({ "frame": "stage", "stage": "reading" })]
        );
        let child: i32 = std::fs::read_to_string(dir.path().join("launch").join("child"))
            .expect("pid")
            .trim()
            .parse()
            .expect("a pid");
        assert!(gone(child), "what it left is gone");
        assert!(elapsed >= STREAM_KILL_GRACE, "{elapsed:?}");
        assert!(elapsed < Duration::from_secs(10), "{elapsed:?}");
        assert_eq!(
            *handle.pid.lock().expect("the id"),
            0,
            "the reaped call's id is forgotten"
        );
    }

    /// Only Describe it streams (§1.11): any other call is refused before anything runs, and a streaming call's id is
    /// a UUID.
    #[test]
    fn only_describe_it_streams() {
        let mut ran = false;
        for call in [
            Call::Label {},
            Call::ApprovalsPending {},
            serde_json::from_value(
                json!({ "kind": "eventsRuleCheck", "document": { "ruleId": "x", "version": 1 } }),
            )
            .expect("a call"),
        ] {
            let refused = run_stream(
                &call,
                &RunContext {
                    folders: example_folders(),
                    platform: Platform::Linux,
                    node: None,
                },
                &StreamHandle::default(),
                &mut |_| {
                    ran = true;
                    true
                },
            )
            .expect_err("refused");
            assert_eq!(refused.code, "APP_REFUSED", "{call:?}");
        }
        assert!(!ran);
        assert!(stream_id("6a0c3f1e-2b4d-4c5e-8f60-718293a4b5c6"));
        for bad in [
            "",
            "stream-1",
            "6A0C3F1E-2B4D-4C5E-8F60-718293A4B5C6",
            "6a0c3f1e-2b4d-4c5e-8f60-718293a4b5c6\n",
        ] {
            assert!(!stream_id(bad), "{bad:?}");
        }
        // Streams: one id at a time, a cancel of an ended one is no error.
        let streams = Streams::default();
        let handle = streams.start("a").expect("started");
        assert_eq!(streams.start("a").expect_err("taken").code, "APP_REFUSED");
        streams.cancel("a");
        assert!(handle.cancelled());
        streams.finish("a");
        streams.cancel("a");
        let again = streams.start("a").expect("started again");
        // Quitting ends every call running; one whose CLI has not started yet only marks it stopped.
        streams.end_all();
        assert!(again.cancelled());
    }

    /// Plain `cli` never runs Describe it (security review L5): its watchdog kills the CLI alone, and the `claude` the
    /// CLI runs in a group of its own would be left running. It is refused before any launcher is looked for or run.
    #[test]
    fn plain_cli_refuses_describe_it_before_anything_runs() {
        for request in [
            json!({ "words": "Open an issue." }),
            json!({ "v": 2, "words": "Open an issue.", "turns": [], "draft": null, "session": null }),
        ] {
            let call: Call = serde_json::from_value(
                json!({ "kind": "eventsWorkflowDescribe", "request": request, "provider": "claude-cli" }),
            )
            .expect("a call");
            let result = run(
                &call,
                &RunContext {
                    folders: example_folders(),
                    platform: Platform::Linux,
                    node: None,
                },
            );
            assert_eq!(failed_code(&result), "APP_REFUSED", "{request}");
        }
        #[cfg(unix)]
        {
            let (dir, folders) = fake_events(
                "#!/bin/sh\nhere=$(dirname \"$0\")\n: > \"$here/ran\"\nprintf '{\"ok\":true,\"data\":{}}\\n'\n",
            );
            let result = run(&describe_turn(), &context(folders));
            assert_eq!(failed_code(&result), "APP_REFUSED");
            assert!(
                !dir.path().join("launch").join("ran").exists(),
                "the launcher never ran"
            );
        }
    }

    #[test]
    fn a_missing_launcher_is_not_installed() {
        let folders = Folders {
            data_dir: "/nonexistent/agent-communications-test".into(),
            ..example_folders()
        };
        let result = run(
            &Call::Label {},
            &RunContext {
                folders,
                platform: Platform::Linux,
                node: None,
            },
        );
        assert_eq!(failed_code(&result), "APP_NOT_INSTALLED");
        let refused = run(
            &Call::Accounts {
                product: Product::Core,
            },
            &RunContext {
                folders: example_folders(),
                platform: Platform::Linux,
                node: None,
            },
        );
        assert_eq!(failed_code(&refused), "APP_REFUSED");
    }

    #[test]
    fn a_result_crosses_ipc_tagged_by_status() {
        assert_eq!(
            serde_json::to_value(CliResult::ApprovalPending {
                approval_id: ID.into(),
                preview: "p".into(),
                expires_at: None,
                profile: None,
                label: None,
            })
            .expect("json"),
            json!({ "status": "approvalPending", "approvalId": ID, "preview": "p", "expiresAt": null })
        );
        assert_eq!(
            serde_json::to_value(CliResult::Failed {
                exit: 1,
                code: "X".into(),
                message: "m".into(),
                hint: None
            })
            .expect("json"),
            json!({ "status": "failed", "exit": 1, "code": "X", "message": "m", "hint": null })
        );
        assert_eq!(
            serde_json::to_value(CliResult::Version {
                version: "0.21.0".into()
            })
            .expect("json"),
            json!({ "status": "version", "version": "0.21.0" })
        );
        assert_eq!(
            serde_json::to_value(CliResult::Ok {
                exit: 0,
                data: json!(null)
            })
            .expect("json"),
            json!({ "status": "ok", "exit": 0, "data": null })
        );
    }
}
