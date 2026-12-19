//! Claude's and Codex's sign-in in the background (screens rework §2 and §9: "Claude's and Codex's sign-in run in the
//! background through the browser; no terminal pane"; desktop design DA17): the app runs the program's own sign-in,
//! `claude auth login` or `codex login`, which opens the browser itself, and waits for it to end, so the screen can say
//! "Finish signing in in your browser" and then tick it.
//!
//! - **On macOS only.** Windows and Linux keep Sign in… in Terminal (DA17).
//! - **What runs:** the words `Sign in…` opens in Terminal (`terminal::sign_in_words`) — `/usr/bin/env -u <its folder
//!   variable>`, the program, its fixed sign-in words — but found only where nobody else can put a program (security
//!   review M1), held to the event service's own rule for the same program (`ProgramRule`; security review of
//!   2026-11-19, MED 3): a folder of `PATH` or a candidate is passed over when it is relative, temporary (`/tmp`,
//!   `/var/tmp`, `/var/folders`, `$TMPDIR`), or when it or any folder above it is not yours (or root's) or may be
//!   written by group or others (a sticky folder above excepted); and the program found, every link it is reached
//!   through followed and each folder on the way held the same, must be a runnable file that is yours (or root's) and
//!   writable by neither, with no access-control entry on any of them letting anyone else write it. On macOS, a folder
//!   or file the admin group may write (others never) is taken when nobody but you and root can be in that group, as
//!   Homebrew leaves `/opt/homebrew/bin`; with anyone else in it, the sign-in is refused saying so, with `chmod g-w`.
//! - **Never the app's child** (M1): `/bin/sh` starts the program in the background and waits for it, so the program's
//!   parent is `sh`, not Agent Comms. Core's `desktopAppOrigin` checks the parent of the process asking with
//!   `--app-approval` against the signed app: a program run here, or anything it runs, is never that.
//! - **How:** no terminal and no standard input; what it prints goes nowhere, so nothing a third-party program writes
//!   reaches the window. Its environment is the one a terminal the app opens gets (`runner::child_env`). `sh` and the
//!   program share a process group of their own, so Stop, the bound, or the app quitting ends both.
//! - **What it says:** a closed outcome only: signed in (it ended well), failed with its exit, out of time, or stopped.
//!   The screen then reads the account's status again (`eventsAiList`), which is what says whether it is signed in.
//! - **Stop** names the run by the id the window gave it, so a Stop that comes before the run starts is kept, and the run
//!   ends before it starts anything (L1). Quitting the app ends every run (`end_all`, on `RunEvent::Exit`).
//! - **Not in the test build:** it would sign in the person's real Claude or Codex (`connections`).

use crate::ipc::AppError;
use crate::paths::Platform;
use crate::tenants::Subscription;
use serde::Serialize;
use std::collections::{HashMap, VecDeque};
#[cfg(unix)]
use std::ffi::OsStr;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

/// How long a sign-in may wait for the person in the browser before it is ended: as long as a Gmail or Slack sign-in's
/// flow lives, twice over.
pub const SIGN_IN_BOUND: Duration = Duration::from_secs(20 * 60);

/// How often the wait looks whether the program has ended or been stopped.
const POLL: Duration = Duration::from_millis(200);

/// How many Stops for runs that have not started yet are kept: each names a run the window is about to start.
const EARLY_STOPS: usize = 32;

/// What runs the program: in the background, so its parent is `sh` and never the app, and waited for, so `sh` ends with
/// the program's own exit (`wait` gives it, or 128 and the signal that ended it).
const SH: &str = "/bin/sh";
const IN_THE_BACKGROUND: &str = "\"$@\" & wait \"$!\"";

/// How a background sign-in ended. Closed: no word of the program's own reaches it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(
    tag = "outcome",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum AiSignInOutcome {
    /// The program ended well: the screen reads the account's status again to say so.
    SignedIn,
    /// The program ended with `exit`, or was ended by a signal (`exit` null): one that needs a terminal ends so.
    Failed { exit: Option<i32> },
    /// Nobody finished in the browser within the bound; the program was ended.
    TimedOut,
    /// The person stopped it (Cancel, or leaving), or there was none to stop.
    Stopped,
}

/// One run: whether it was stopped, and its group's id (`sh`'s pid) from when it starts until it is reaped — 0 outside
/// that, as a reaped process's id may name another one. Held while it is signalled, so it is never reaped in between.
#[derive(Default)]
struct Run {
    stopped: AtomicBool,
    group: Mutex<u32>,
}

impl Run {
    fn group(&self) -> MutexGuard<'_, u32> {
        self.group.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Ends the run's group now: SIGTERM, for the program to end what it started; the run's own wait then ends it.
    fn end_now(&self) {
        self.stopped.store(true, Ordering::SeqCst);
        let group = self.group();
        // The run's own group, by its leader's id; 0 (none yet) is refused with the rest by the guarded kill.
        #[cfg(unix)]
        let _ =
            crate::kill_guard::signal_group_of(i64::from(*group), crate::kill_guard::Signal::Term);
        #[cfg(not(unix))]
        let _ = group;
    }
}

#[derive(Default)]
struct Waiting {
    /// The runs waiting now, one per program, each with the id the window gave it.
    running: HashMap<&'static str, (String, Arc<Run>)>,
    /// Stops that came for a run not started yet, newest last.
    early: VecDeque<String>,
}

/// The sign-ins waiting, and the Stops that came first.
#[derive(Default)]
pub struct SignIns(Mutex<Waiting>);

impl SignIns {
    fn waiting(&self) -> MutexGuard<'_, Waiting> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Stops the run named `id`: it ends at its next look; or, when it has not started yet, it ends before it starts
    /// anything. Stopping a run that has ended is no error.
    pub fn stop(&self, id: &str) {
        let mut waiting = self.waiting();
        if let Some((_, run)) = waiting.running.values().find(|(run_id, _)| run_id == id) {
            run.stopped.store(true, Ordering::SeqCst);
            return;
        }
        if !waiting.early.iter().any(|early| early == id) {
            waiting.early.push_back(id.to_string());
            while waiting.early.len() > EARLY_STOPS {
                waiting.early.pop_front();
            }
        }
    }

    /// The app is quitting (`RunEvent::Exit`): no wait will look again, so every run's group is signalled now.
    pub fn end_all(&self) {
        let runs: Vec<Arc<Run>> = self
            .waiting()
            .running
            .values()
            .map(|(_, run)| run.clone())
            .collect();
        for run in runs {
            run.end_now();
        }
    }
}

/// The app's sign-ins.
pub static SIGN_INS: LazyLock<SignIns> = LazyLock::new(SignIns::default);

/// Ends the run's whole group, `sh` and the program: SIGTERM, then SIGKILL after two seconds for what is still there.
fn end(child: &mut Child, run: &Run) {
    #[cfg(unix)]
    {
        use crate::kill_guard::{signal_group_of, KillOutcome, Signal};
        let leader = i64::from(child.id());
        // The run's own group, by its leader's id: through the guarded kill (never 0, 1, this process or its group).
        if matches!(
            signal_group_of(leader, Signal::Term),
            KillOutcome::Refused(_)
        ) {
            let _ = child.kill();
            let _ = child.wait();
            return;
        }
        let deadline = Instant::now() + Duration::from_secs(2);
        while Instant::now() < deadline && matches!(child.try_wait(), Ok(None)) {
            std::thread::sleep(Duration::from_millis(50));
        }
        // What the program left in its group goes too: the leader is not reaped until the wait below.
        let _ = signal_group_of(leader, Signal::Kill);
        let mut group = run.group();
        let _ = child.wait();
        *group = 0;
    }
    #[cfg(not(unix))]
    {
        let _ = child.kill();
        let _ = child.wait();
        *run.group() = 0;
    }
}

/// Runs `words` — a sign-in's, as `trusted_sign_in_words` finds them — through `/bin/sh` in the background, with `env`
/// and no standard streams, in a group of its own, and waits up to `bound` for it to end. `id` is the run's, as the
/// window named it. One sign-in per program at a time: a second is refused while the first waits.
pub fn run_with(
    sign_ins: &SignIns,
    account: Subscription,
    id: &str,
    words: &[String],
    env: Vec<(OsString, OsString)>,
    bound: Duration,
) -> Result<AiSignInOutcome, AppError> {
    if words.is_empty() {
        return Err(AppError::io("there is no sign-in to run"));
    }
    let run = Arc::new(Run::default());
    {
        let mut waiting = sign_ins.waiting();
        if let Some(at) = waiting.early.iter().position(|early| early == id) {
            waiting.early.remove(at);
            return Ok(AiSignInOutcome::Stopped);
        }
        if waiting.running.contains_key(account.program()) {
            return Err(AppError::refused(format!(
                "a sign-in to {} is already waiting in your browser",
                account.name()
            )));
        }
        waiting
            .running
            .insert(account.program(), (id.to_string(), run.clone()));
    }
    let outcome = wait_for(account, words, env, bound, &run);
    sign_ins.waiting().running.remove(account.program());
    outcome
}

fn wait_for(
    account: Subscription,
    words: &[String],
    env: Vec<(OsString, OsString)>,
    bound: Duration,
    run: &Run,
) -> Result<AiSignInOutcome, AppError> {
    let mut command = Command::new(SH);
    command
        .arg("-c")
        .arg(IN_THE_BACKGROUND)
        .arg("sh")
        .args(words)
        .env_clear()
        .envs(env)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    let mut child = {
        // Held while it starts, so a quit that comes now finds the group once it is there, and never a stale one.
        let mut group = run.group();
        let child = command.spawn().map_err(|error| {
            AppError::io(format!(
                "{}'s sign-in could not be started: {error}",
                account.name()
            ))
        })?;
        *group = child.id();
        child
    };
    let started = Instant::now();
    loop {
        {
            let mut group = run.group();
            match child.try_wait() {
                Ok(Some(status)) => {
                    *group = 0;
                    drop(group);
                    return Ok(if run.stopped.load(Ordering::SeqCst) {
                        AiSignInOutcome::Stopped
                    } else if status.success() {
                        AiSignInOutcome::SignedIn
                    } else {
                        AiSignInOutcome::Failed {
                            exit: status.code(),
                        }
                    });
                }
                Ok(None) => {}
                Err(error) => {
                    drop(group);
                    end(&mut child, run);
                    return Err(AppError::io(format!(
                        "{}'s sign-in could not be waited on: {error}",
                        account.name()
                    )));
                }
            }
        }
        if run.stopped.load(Ordering::SeqCst) {
            end(&mut child, run);
            return Ok(AiSignInOutcome::Stopped);
        }
        if started.elapsed() >= bound {
            end(&mut child, run);
            return Ok(AiSignInOutcome::TimedOut);
        }
        std::thread::sleep(POLL);
    }
}

/// The folders no program is taken from however it is named: the system's temporary ones, where anyone may put a file.
// Only the macOS and Linux sign-in paths take a program from a folder.
#[cfg_attr(not(unix), allow(dead_code))]
pub(crate) fn temporary_folders() -> Vec<PathBuf> {
    let mut folders: Vec<PathBuf> = [
        "/tmp",
        "/private/tmp",
        "/var/tmp",
        "/private/var/tmp",
        "/var/folders",
        "/private/var/folders",
    ]
    .iter()
    .map(PathBuf::from)
    .collect();
    folders.push(std::env::temp_dir());
    folders
}

/// Whether `at` is yours or root's, and neither group nor others may write it: the installer's rule for `npx`'s folder
/// (`trusted_folder`). A sign-in's program is held to `ProgramRule`.
#[cfg(unix)]
fn yours_and_closed(at: &Path, uid: u32) -> Result<std::fs::Metadata, String> {
    use std::os::unix::fs::{MetadataExt, PermissionsExt};
    let metadata = std::fs::metadata(at).map_err(|error| format!("could not be read: {error}"))?;
    if metadata.uid() != uid && metadata.uid() != 0 {
        return Err("belongs to another user".into());
    }
    let mode = metadata.permissions().mode() & 0o777;
    if mode & 0o022 != 0 {
        return Err(format!(
            "can be changed by other users (its mode is {mode:o})"
        ));
    }
    Ok(metadata)
}

/// Whether the installer may take `npx` from `folder` (M1): an absolute folder, not under `temporary` once its links
/// are followed, that is yours or root's and that neither group nor others may write. A sign-in's program is held to
/// `ProgramRule`, which also walks every folder above and reads access-control entries.
#[cfg(unix)]
pub fn trusted_folder(folder: &Path, uid: u32, temporary: &[PathBuf]) -> bool {
    if !folder.is_absolute() {
        return false;
    }
    let Ok(real) = std::fs::canonicalize(folder) else {
        return false;
    };
    let under = |root: &PathBuf| {
        real.starts_with(root)
            || folder.starts_with(root)
            || std::fs::canonicalize(root).is_ok_and(|root| real.starts_with(root))
    };
    !temporary.iter().any(under)
        && yours_and_closed(&real, uid).is_ok_and(|metadata| metadata.is_dir())
}

/// How many links a program may be reached through, as the event service allows.
#[cfg(unix)]
const MAX_LINKS: usize = 16;

/// How long the directory's programs have to answer, `ls` to list access-control entries, and the most of an answer
/// that is read.
#[cfg(unix)]
const SYSTEM_TOOL_TIMEOUT: Duration = Duration::from_secs(2);
#[cfg(unix)]
const ACL_TIMEOUT: Duration = Duration::from_secs(10);
#[cfg(unix)]
const SYSTEM_TOOL_MAX_BYTES: u64 = 4 * 1024 * 1024;

/// Runs one of the system's own programs by its absolute path: no shell, nothing of this process's environment but a
/// fixed `PATH` and `LC_ALL`, nothing on its stdin, `timeout` to end in, its output capped, and only an exit of 0 read.
#[cfg(unix)]
fn system_tool<S: AsRef<OsStr>>(
    program: &str,
    args: &[S],
    timeout: Duration,
) -> Result<Vec<u8>, String> {
    use std::io::Read;
    let mut child = Command::new(program)
        .args(args)
        .env_clear()
        .env("PATH", "/usr/bin:/bin")
        .env("LC_ALL", "C")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| format!("{program} could not be started: {error}"))?;
    let Some(stdout) = child.stdout.take() else {
        let _ = child.kill();
        let _ = child.wait();
        return Err(format!("{program} gave no output"));
    };
    let reader = std::thread::spawn(move || {
        let mut printed = Vec::new();
        stdout
            .take(SYSTEM_TOOL_MAX_BYTES + 1)
            .read_to_end(&mut printed)
            .map(|_| printed)
    });
    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(10)),
            Ok(None) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("{program} did not answer in time"));
            }
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("{program} could not be waited on: {error}"));
            }
        }
    };
    let printed = reader
        .join()
        .map_err(|_| format!("{program}'s output could not be read"))?
        .map_err(|error| format!("{program}'s output could not be read: {error}"))?;
    if !status.success() {
        return Err(format!("{program} ended with {status}"));
    }
    if printed.len() as u64 > SYSTEM_TOOL_MAX_BYTES {
        return Err(format!("{program} said too much"));
    }
    Ok(printed)
}

/// What an access-control entry lets someone change, on a folder or a file: any of these is writing.
#[cfg(unix)]
const ACL_WRITES: [&str; 10] = [
    "write",
    "append",
    "add_file",
    "add_subdirectory",
    "delete",
    "delete_child",
    "writeattr",
    "writeextattr",
    "writesecurity",
    "chown",
];

#[cfg(unix)]
static ACL_ENTRY: LazyLock<regex::Regex> = LazyLock::new(|| {
    regex::Regex::new(r"^\s*\d+:\s+(\S+)\s+(?:inherited\s+)?(allow|deny)\s+(\S+)")
        .expect("a pattern")
});
#[cfg(unix)]
static ACL_MODE: LazyLock<regex::Regex> =
    LazyLock::new(|| regex::Regex::new(r"^[-dlbcps][-rwxsStT]{9}([+@]?)").expect("a pattern"));

/// Whether `ls`'s listing of some paths shows no access-control entry that lets anyone but the person (`user`, when
/// known) or root write one (the event service's `aclsClosed`). On macOS (`ls -led`) an `allow` entry for any other user
/// or any group that grants a writing right refuses, and `deny` entries only take away; elsewhere (`ls -ld`) any path
/// marked `+` refuses, as its entries are not read. A line that reads otherwise refuses too.
#[cfg(unix)]
fn acl_listing_closed(listing: &str, user: Option<&str>, mac: bool) -> bool {
    let yours = user.map(|user| format!("user:{user}"));
    for line in listing.split('\n') {
        if line.trim().is_empty() {
            continue;
        }
        if let Some(entry) = ACL_ENTRY.captures(line) {
            if !mac {
                return false;
            }
            let who = &entry[1];
            let opens = &entry[2] == "allow"
                && who != "user:root"
                && Some(who) != yours.as_deref()
                && entry[3].split(',').any(|right| ACL_WRITES.contains(&right));
            if opens {
                return false;
            }
            continue;
        }
        let Some(mode) = ACL_MODE.captures(line) else {
            return false;
        };
        if !mac && &mode[1] == "+" {
            return false;
        }
    }
    true
}

/// Whether no access-control entry on any of `paths` lets anyone but the person or root write it (the security review
/// of 2026-11-18, LOW 5: the mode bits alone do not say). A listing that cannot be read refuses.
#[cfg(unix)]
fn acls_closed(paths: &[PathBuf], user: Option<&str>) -> bool {
    if paths.is_empty() {
        return true;
    }
    let mac = cfg!(target_os = "macos");
    let mut args: Vec<&OsStr> = vec![
        OsStr::new(if mac { "-led" } else { "-ld" }),
        OsStr::new("--"),
    ];
    args.extend(paths.iter().map(|path| path.as_os_str()));
    system_tool("/bin/ls", &args, ACL_TIMEOUT)
        .ok()
        .and_then(|listing| String::from_utf8(listing).ok())
        .is_some_and(|listing| acl_listing_closed(&listing, user, mac))
}

/// The admin group, by its id and name: Homebrew leaves `/opt/homebrew/bin` and `/opt/homebrew/Caskroom` writable by
/// it, and no other group's writing is ever taken.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AdminGroup {
    pub gid: u32,
    pub name: &'static str,
}

/// macOS's own admin group.
pub const MAC_ADMIN_GROUP: AdminGroup = AdminGroup {
    gid: 80,
    name: "admin",
};

/// What the system says of who may be in a group (macOS): the directory, read with `/usr/bin/dscl`; the account
/// database; and opendirectoryd, which decides who is a member. Injected, so no test asks the real one.
pub trait Directory {
    /// `/usr/bin/dscl` with `args`: what it printed, when it ended well and in time.
    fn dscl(&self, args: &[&str]) -> Result<Vec<u8>, String>;
    /// The short name the account database gives `uid` (`getpwuid_r`).
    fn name_of(&self, uid: u32) -> Result<String, String>;
    /// The GeneratedUID opendirectoryd gives `uid` (`mbr_uid_to_uuid`), in upper case.
    fn uuid_of(&self, uid: u32) -> Result<String, String>;
    /// Whether opendirectoryd counts `uid` in group `gid` (`mbr_check_membership`).
    fn is_member(&self, uid: u32, gid: u32) -> Result<bool, String>;
}

/// This Mac's own directory, account database and opendirectoryd.
pub struct SystemDirectory;

#[cfg(unix)]
impl Directory for SystemDirectory {
    fn dscl(&self, args: &[&str]) -> Result<Vec<u8>, String> {
        system_tool("/usr/bin/dscl", args, SYSTEM_TOOL_TIMEOUT)
    }

    fn name_of(&self, uid: u32) -> Result<String, String> {
        account_name(uid)
    }

    #[cfg(target_os = "macos")]
    fn uuid_of(&self, uid: u32) -> Result<String, String> {
        membership::uuid_of(uid)
    }

    #[cfg(target_os = "macos")]
    fn is_member(&self, uid: u32, gid: u32) -> Result<bool, String> {
        membership::is_member(uid, gid)
    }

    #[cfg(not(target_os = "macos"))]
    fn uuid_of(&self, _uid: u32) -> Result<String, String> {
        Err("opendirectoryd is macOS's".into())
    }

    #[cfg(not(target_os = "macos"))]
    fn is_member(&self, _uid: u32, _gid: u32) -> Result<bool, String> {
        Err("opendirectoryd is macOS's".into())
    }
}

/// The short name the account database gives `uid`, never `$USER`.
#[cfg(unix)]
fn account_name(uid: u32) -> Result<String, String> {
    let mut buffer: Vec<libc::c_char> = vec![0; 16 * 1024];
    // SAFETY: passwd is plain data, all of it zero until getpwuid_r fills it in.
    let mut entry: libc::passwd = unsafe { std::mem::zeroed() };
    let mut found: *mut libc::passwd = std::ptr::null_mut();
    // SAFETY: every pointer is to memory of this function's own, `buffer` as long as it says; the strings written live
    // in `buffer`.
    let code = unsafe {
        libc::getpwuid_r(
            uid,
            &mut entry,
            buffer.as_mut_ptr(),
            buffer.len(),
            &mut found,
        )
    };
    if code != 0 || found.is_null() || entry.pw_name.is_null() {
        return Err(format!("no account has the id {uid}"));
    }
    // SAFETY: pw_name points at a NUL-terminated string inside `buffer`, which is still here.
    let name = unsafe { std::ffi::CStr::from_ptr(entry.pw_name) };
    name.to_str()
        .map(str::to_string)
        .map_err(|_| format!("the account with the id {uid} has a name that is not UTF-8"))
}

/// opendirectoryd's own answers (`membership.h`), which decide who is in a group.
#[cfg(target_os = "macos")]
mod membership {
    use std::os::raw::c_int;

    extern "C" {
        fn mbr_uid_to_uuid(id: libc::uid_t, uu: *mut u8) -> c_int;
        fn mbr_gid_to_uuid(id: libc::gid_t, uu: *mut u8) -> c_int;
        fn mbr_check_membership(user: *const u8, group: *const u8, ismember: *mut c_int) -> c_int;
    }

    fn of_uid(uid: u32) -> Result<[u8; 16], String> {
        let mut uuid = [0u8; 16];
        // SAFETY: mbr_uid_to_uuid writes the 16 bytes of a uuid_t into `uuid`, which holds 16, and reads nothing else.
        let code = unsafe { mbr_uid_to_uuid(uid, uuid.as_mut_ptr()) };
        if code == 0 {
            Ok(uuid)
        } else {
            Err(format!(
                "opendirectoryd gave no GeneratedUID for {uid} ({code})"
            ))
        }
    }

    pub fn uuid_of(uid: u32) -> Result<String, String> {
        let uuid = of_uid(uid)?;
        let hex: String = uuid.iter().map(|byte| format!("{byte:02X}")).collect();
        Ok(format!(
            "{}-{}-{}-{}-{}",
            &hex[0..8],
            &hex[8..12],
            &hex[12..16],
            &hex[16..20],
            &hex[20..32]
        ))
    }

    pub fn is_member(uid: u32, gid: u32) -> Result<bool, String> {
        let user = of_uid(uid)?;
        let mut group = [0u8; 16];
        // SAFETY: as in `of_uid`, for the group's uuid_t.
        let code = unsafe { mbr_gid_to_uuid(gid, group.as_mut_ptr()) };
        if code != 0 {
            return Err(format!(
                "opendirectoryd gave no GeneratedUID for group {gid} ({code})"
            ));
        }
        let mut member: c_int = 0;
        // SAFETY: both point at the 16 bytes of a uuid_t, and the answer is written to `member` alone.
        let code = unsafe { mbr_check_membership(user.as_ptr(), group.as_ptr(), &mut member) };
        if code != 0 {
            return Err(format!(
                "opendirectoryd could not say who is in group {gid} ({code})"
            ));
        }
        Ok(member != 0)
    }
}

/// What the directory says of a group a folder or file it may write is in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GroupVerdict {
    /// The admin group, and nobody but you and root is, or can be, in it.
    Closed,
    /// The admin group, and others are, or could be, in it.
    Shared,
    /// Not the admin group, or what was read could not say.
    Unknown,
}

/// One record as `dscl -plist` prints it: each attribute's values, by its name after `dsAttrTypeStandard:`.
#[cfg(target_os = "macos")]
type DirectoryRecord = HashMap<String, Vec<String>>;

/// A `dscl -plist` read, held to its shape: one record (`list` false) or a list of them, each attribute one of
/// `allowed` under its `dsAttrTypeStandard:` key and an array of strings. Anything else is None.
#[cfg(target_os = "macos")]
fn directory_records(printed: &[u8], allowed: &[&str], list: bool) -> Option<Vec<DirectoryRecord>> {
    let items = match (plist::Value::from_reader_xml(printed).ok()?, list) {
        (plist::Value::Array(items), true) => items,
        (record @ plist::Value::Dictionary(_), false) => vec![record],
        _ => return None,
    };
    items
        .into_iter()
        .map(|item| {
            let plist::Value::Dictionary(fields) = item else {
                return None;
            };
            let mut record = DirectoryRecord::new();
            for (key, values) in fields {
                let name = key.strip_prefix("dsAttrTypeStandard:")?;
                if !allowed.contains(&name) {
                    return None;
                }
                let plist::Value::Array(values) = values else {
                    return None;
                };
                let words = values
                    .into_iter()
                    .map(|value| match value {
                        plist::Value::String(word) => Some(word),
                        _ => None,
                    })
                    .collect::<Option<Vec<String>>>()?;
                record.insert(name.to_string(), words);
            }
            Some(record)
        })
        .collect()
}

/// `dscl /Search -search /Groups PrimaryGroupID <id>`'s text, which has no `-plist` form: each record's name and the
/// values it matched, or None when it reads otherwise.
#[cfg(target_os = "macos")]
fn search_records(text: &str) -> Option<Vec<(String, Vec<String>)>> {
    if text.is_empty() {
        return Some(Vec::new());
    }
    let mut lines = text.strip_suffix('\n')?.split('\n');
    let mut records = Vec::new();
    while let Some(header) = lines.next() {
        let name = header.strip_suffix("\t\tPrimaryGroupID = (")?;
        if name.is_empty() || name.contains(['\t', '\n']) {
            return None;
        }
        let mut values = Vec::new();
        loop {
            let line = lines.next()?;
            if line == ")" {
                break;
            }
            values.push(line.strip_prefix("    ")?.to_string());
        }
        records.push((name.to_string(), values));
    }
    Some(records)
}

/// Whether `values` are exactly `expected`.
#[cfg(target_os = "macos")]
fn exactly(values: Option<&Vec<String>>, expected: &[&str]) -> bool {
    values.is_some_and(|values| {
        values.len() == expected.len()
            && values
                .iter()
                .zip(expected)
                .all(|(value, want)| value == want)
    })
}

/// The one whole number in `values`, or None.
#[cfg(target_os = "macos")]
fn whole_number(values: Option<&Vec<String>>) -> Option<i64> {
    let [value] = values?.as_slice() else {
        return None;
    };
    let digits = value.strip_prefix('-').unwrap_or(value);
    if digits.is_empty() || digits.len() > 10 || !digits.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    value.parse().ok()
}

/// A short name the directory may be asked about: no `/`, no leading `-`.
#[cfg(target_os = "macos")]
fn short_name(name: &str) -> bool {
    let mut bytes = name.bytes();
    bytes
        .next()
        .is_some_and(|first| first.is_ascii_alphanumeric() || first == b'_')
        && name.len() <= 255
        && bytes.all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'.' | b'-'))
}

/// A GeneratedUID as opendirectoryd and `dscl` write it: upper-case hex, hyphens where a UUID has them.
#[cfg(target_os = "macos")]
fn generated_uid(text: &str) -> bool {
    text.len() == 36
        && text.bytes().enumerate().all(|(at, byte)| match at {
            8 | 13 | 18 | 23 => byte == b'-',
            _ => byte.is_ascii_digit() || (b'A'..=b'F').contains(&byte),
        })
}

/// An account's id as the system holds it: nobody's -2 is the uid_t 4294967294.
#[cfg(target_os = "macos")]
fn account_id(id: i64) -> Option<u32> {
    if id < 0 {
        i32::try_from(id).ok().map(|id| id as u32)
    } else {
        u32::try_from(id).ok()
    }
}

/// Accounts opendirectoryd is always asked about, besides every other one: nobody, _www and daemon.
#[cfg(target_os = "macos")]
const ALWAYS_ASKED: [i64; 3] = [-2, 70, 1];

/// Whether nobody but the person (`uid`, named `person` by the account database) and root can be in group `gid`, asked
/// afresh of `directory` (the event service's `groupClosed`). All must hold, or it is not closed (security review of
/// 2026-11-19):
///
/// - it is the admin group (`admin`, 80): the one Homebrew needs, and one whose members are listed, unlike everyone or
///   localaccounts, whose records list nobody though every account is in them (HIGH 1);
/// - the search path is this Mac's own directory alone (`/Local/Default`): a network one could hold admins it never
///   lists (MED 2);
/// - exactly one group has that id, and it is `admin`, whose record says that id again (MED 2);
/// - it holds no other group (`NestedGroups`), no one can join it with a password (`Password` absent or `*`: else
///   `newgrp` lets anyone in; LOW 5), `GroupMembership` names no one but the person and root, and `GroupMembers` holds
///   no GeneratedUID but the person's and root's, each as opendirectoryd gives it for their id (LOW 7);
/// - no account but the person's and root's has it as its primary group;
/// - opendirectoryd counts no other account of this Mac's, nor nobody, _www or daemon, as a member (HIGH 1).
///
/// Any read that fails, times out, cannot be parsed or holds an attribute it was not asked for is not closed. An admin
/// taken out of the group keeps its id in the processes they started until they log out: nothing here looks for those.
#[cfg(target_os = "macos")]
fn admin_group_verdict(
    gid: u32,
    uid: u32,
    person: Option<&str>,
    directory: &dyn Directory,
    admin: AdminGroup,
) -> GroupVerdict {
    use GroupVerdict::{Closed, Shared, Unknown};
    let Some(person) = person.filter(|person| short_name(person)) else {
        return Unknown;
    };
    if gid != admin.gid || !short_name(admin.name) {
        return Unknown;
    }
    let id = gid.to_string();
    let read = |args: &[&str], allowed: &[&str], list: bool| {
        directory
            .dscl(args)
            .ok()
            .and_then(|printed| directory_records(&printed, allowed, list))
    };
    let Some(path) = read(
        &["-plist", "/Search", "-read", "/", "CSPSearchPath"],
        &["CSPSearchPath"],
        false,
    ) else {
        return Unknown;
    };
    match path.first().and_then(|record| record.get("CSPSearchPath")) {
        Some(path) if exactly(Some(path), &["/Local/Default"]) => {}
        Some(_) => return Shared,
        None => return Unknown,
    }
    let found = directory
        .dscl(&["/Search", "-search", "/Groups", "PrimaryGroupID", &id])
        .ok()
        .and_then(|printed| String::from_utf8(printed).ok())
        .and_then(|text| search_records(&text));
    let Some([(name, values)]) = found.as_deref() else {
        return Unknown;
    };
    if name != admin.name || !exactly(Some(values), &[&id]) {
        return Unknown;
    }
    const ATTRIBUTES: [&str; 5] = [
        "GroupMembership",
        "GroupMembers",
        "NestedGroups",
        "PrimaryGroupID",
        "Password",
    ];
    let record = format!("/Groups/{}", admin.name);
    let mut args = vec!["-plist", "/Search", "-read", record.as_str()];
    args.extend(ATTRIBUTES);
    let Some(records) = read(&args, &ATTRIBUTES, false) else {
        return Unknown;
    };
    let [group] = records.as_slice() else {
        return Unknown;
    };
    if !exactly(group.get("PrimaryGroupID"), &[&id]) {
        return Unknown;
    }
    if group
        .get("NestedGroups")
        .is_some_and(|nested| !nested.is_empty())
    {
        return Shared;
    }
    if group
        .get("Password")
        .is_some_and(|password| !exactly(Some(password), &["*"]))
    {
        return Shared;
    }
    let (Ok(yours), Ok(roots)) = (directory.uuid_of(uid), directory.uuid_of(0)) else {
        return Unknown;
    };
    if !generated_uid(&yours) || !generated_uid(&roots) {
        return Unknown;
    }
    if group
        .get("GroupMembership")
        .is_some_and(|names| names.iter().any(|name| name != person && name != "root"))
    {
        return Shared;
    }
    if group.get("GroupMembers").is_some_and(|ids| {
        ids.iter()
            .any(|member| *member != yours && *member != roots)
    }) {
        return Shared;
    }
    let Some(users) = read(
        &[
            "-plist",
            "/Local/Default",
            "-readall",
            "/Users",
            "UniqueID",
            "PrimaryGroupID",
        ],
        &["RecordName", "UniqueID", "PrimaryGroupID"],
        true,
    ) else {
        return Unknown;
    };
    let mut asked: std::collections::BTreeSet<i64> = ALWAYS_ASKED.into_iter().collect();
    for user in &users {
        let Some(account) = whole_number(user.get("UniqueID")) else {
            return Unknown;
        };
        let primary = match user.get("PrimaryGroupID") {
            None => None,
            Some(values) => match whole_number(Some(values)) {
                None => return Unknown,
                found => found,
            },
        };
        if account == i64::from(uid) || account == 0 {
            continue;
        }
        if primary == Some(i64::from(gid)) {
            return Shared;
        }
        asked.insert(account);
    }
    asked.remove(&i64::from(uid));
    asked.remove(&0);
    for account in asked {
        let Some(account) = account_id(account) else {
            return Unknown;
        };
        match directory.is_member(account, gid) {
            Ok(false) => {}
            Ok(true) => return Shared,
            Err(_) => return Unknown,
        }
    }
    Closed
}

/// Why a folder or file a program is reached through is not taken.
#[derive(Debug)]
pub enum NotTaken {
    /// In words.
    Said(String),
    /// The admin group (named) may write it, and others are, or could be, in that group.
    SharedGroup(&'static str),
}

/// Where a program is refused, and why.
pub type Refused = (PathBuf, NotTaken);

// Only the macOS and Linux sign-in paths take a program from a folder.
#[cfg_attr(not(unix), allow(dead_code))]
fn refused(at: &Path, why: impl Into<String>) -> Refused {
    (at.to_path_buf(), NotTaken::Said(why.into()))
}

/// One check of where a program may be taken from, and of the program (M1), held to the event service's own rule
/// (`checkedProgram`, in `packages/events-daemon/src/runtime/subscription-judge.ts`): every folder from `/` to the one
/// it is in, through every link it is reached by, yours or root's and writable by neither group nor others (a sticky
/// folder above excepted, as `/tmp` is, never the one that holds it), none of them temporary, the file yours or root's,
/// runnable and writable by neither, and no access-control entry on any of them that lets anyone else write it. On
/// macOS, a folder or file the admin group may write (others never) is taken when nobody but you and root can be in
/// that group (`admin_group_verdict`), asked once per check and never kept past it.
#[cfg(unix)]
pub struct ProgramRule<'a> {
    uid: u32,
    temporary: &'a [PathBuf],
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    directory: Option<&'a dyn Directory>,
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    admin: AdminGroup,
    /// The person's short name, whose own access-control entries may grant writing.
    user: Option<String>,
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    asked: std::cell::RefCell<HashMap<u32, GroupVerdict>>,
}

#[cfg(unix)]
impl<'a> ProgramRule<'a> {
    /// The rule for the person `uid`, with `temporary` refused; on macOS `directory` says who is in the admin group, and
    /// with none no folder or file a group may write is taken.
    pub fn new(uid: u32, temporary: &'a [PathBuf], directory: Option<&'a dyn Directory>) -> Self {
        Self::with_admin_group(uid, temporary, directory, MAC_ADMIN_GROUP)
    }

    /// The same, with another group standing in for admin: for tests, whose folders cannot be given admin's id.
    pub(crate) fn with_admin_group(
        uid: u32,
        temporary: &'a [PathBuf],
        directory: Option<&'a dyn Directory>,
        admin: AdminGroup,
    ) -> Self {
        let user = directory.and_then(|directory| directory.name_of(uid).ok());
        ProgramRule {
            uid,
            temporary,
            directory,
            admin,
            user,
            asked: std::cell::RefCell::default(),
        }
    }

    /// What the directory says of `gid`, asked once in this check; never closed off macOS or with no directory.
    fn group_verdict(&self, gid: u32) -> GroupVerdict {
        #[cfg(target_os = "macos")]
        if let Some(directory) = self.directory {
            let known = self.asked.borrow().get(&gid).copied();
            if let Some(verdict) = known {
                return verdict;
            }
            let verdict =
                admin_group_verdict(gid, self.uid, self.user.as_deref(), directory, self.admin);
            self.asked.borrow_mut().insert(gid, verdict);
            return verdict;
        }
        let _ = gid;
        GroupVerdict::Unknown
    }

    /// Whether a folder's or file's mode lets nobody but its owner change it: never when others may write it; when its
    /// group may, only when that group is closed.
    fn writable_by_owner_alone(&self, metadata: &std::fs::Metadata) -> Result<(), NotTaken> {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};
        let mode = metadata.permissions().mode() & 0o777;
        let loose = || {
            NotTaken::Said(format!(
                "can be changed by other users (its mode is {mode:o})"
            ))
        };
        if mode & 0o002 != 0 {
            return Err(loose());
        }
        if mode & 0o020 == 0 {
            return Ok(());
        }
        match self.group_verdict(metadata.gid()) {
            GroupVerdict::Closed => Ok(()),
            GroupVerdict::Shared => Err(NotTaken::SharedGroup(self.admin.name)),
            GroupVerdict::Unknown => Err(loose()),
        }
    }

    /// Every folder from `/` to `folder` (a real path): a real folder, yours or root's, that only its owner may write.
    /// A folder above may be writable by others when it is sticky; the folder itself never.
    fn closed_all_the_way(&self, folder: &Path, seen: &mut Vec<PathBuf>) -> Result<(), Refused> {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};
        let mut chain: Vec<&Path> = folder.ancestors().collect();
        chain.reverse();
        let last = chain.len().saturating_sub(1);
        for (depth, at) in chain.into_iter().enumerate() {
            if !seen.iter().any(|known| known == at) {
                seen.push(at.to_path_buf());
            }
            let metadata = std::fs::symlink_metadata(at)
                .map_err(|error| refused(at, format!("could not be read: {error}")))?;
            if !metadata.is_dir() || metadata.file_type().is_symlink() {
                return Err(refused(at, "is not a folder"));
            }
            if metadata.uid() != self.uid && metadata.uid() != 0 {
                return Err(refused(at, "belongs to another user"));
            }
            let mode = metadata.permissions().mode();
            if mode & 0o022 != 0 && depth < last && mode & 0o1000 != 0 {
                continue;
            }
            self.writable_by_owner_alone(&metadata)
                .map_err(|why| (at.to_path_buf(), why))?;
        }
        Ok(())
    }

    /// The real path of a folder a program may be taken from (the event service's `trustedFolder`); every folder it
    /// read, into `seen`.
    pub fn folder(&self, folder: &Path, seen: &mut Vec<PathBuf>) -> Result<PathBuf, Refused> {
        if !folder.is_absolute() {
            return Err(refused(folder, "is not an absolute folder"));
        }
        let real = std::fs::canonicalize(folder)
            .map_err(|error| refused(folder, format!("could not be read: {error}")))?;
        let under = |root: &PathBuf| {
            real.starts_with(root)
                || folder.starts_with(root)
                || std::fs::canonicalize(root).is_ok_and(|root| real.starts_with(root))
        };
        if self.temporary.iter().any(under) {
            return Err(refused(&real, "is a temporary folder"));
        }
        self.closed_all_the_way(&real, seen)?;
        Ok(real)
    }

    /// The real path of the program `path` reaches, every link followed and every folder each is in held to `folder`,
    /// the file yours or root's, runnable and writable by its owner alone, and no access-control entry on any of them
    /// letting anyone else write it.
    pub fn program(&self, path: &Path) -> Result<PathBuf, Refused> {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};
        let mut seen = Vec::new();
        let mut current = path.to_path_buf();
        for _ in 0..=MAX_LINKS {
            let (Some(parent), Some(name)) = (current.parent(), current.file_name()) else {
                return Err(refused(&current, "is not a program's path"));
            };
            let folder = self.folder(parent, &mut seen)?;
            let at = folder.join(name);
            let metadata = std::fs::symlink_metadata(&at)
                .map_err(|error| refused(&at, format!("could not be read: {error}")))?;
            if metadata.file_type().is_symlink() {
                let target = std::fs::read_link(&at)
                    .map_err(|error| refused(&at, format!("could not be read: {error}")))?;
                current = folder.join(target);
                continue;
            }
            if !metadata.is_file() {
                return Err(refused(&at, "is not a file"));
            }
            if metadata.uid() != self.uid && metadata.uid() != 0 {
                return Err(refused(&at, "belongs to another user"));
            }
            if metadata.permissions().mode() & 0o111 == 0 {
                return Err(refused(&at, "is not a program"));
            }
            self.writable_by_owner_alone(&metadata)
                .map_err(|why| (at.clone(), why))?;
            seen.push(at.clone());
            if !acls_closed(&seen, self.user.as_deref()) {
                return Err(refused(
                    &at,
                    "can be changed by other users through an access-control entry, on it or a folder it is reached through",
                ));
            }
            return Ok(at);
        }
        Err(refused(path, "is reached through too many links"))
    }
}

/// The refusal for `account`'s program, refused at `at`: what is wrong in plain words, and what fixes it.
// Only the macOS and Linux sign-in paths take a program from a folder.
#[cfg_attr(not(unix), allow(dead_code))]
fn refusal(account: Subscription, at: &Path, why: NotTaken) -> AppError {
    let name = account.name();
    let (why, fix) = match why {
        NotTaken::Said(why) => (why, "sign in with Sign in… in Terminal".to_string()),
        NotTaken::SharedGroup(group) => (
            format!("can be changed by other accounts in its group ({group})"),
            format!(
                "run chmod g-w '{}', or sign in with Sign in… in Terminal",
                at.display()
            ),
        ),
    };
    let what = if at.is_dir() {
        format!(
            "{name}'s program is reached through {}, which {why}",
            at.display()
        )
    } else {
        format!("{name}'s program at {} {why}", at.display())
    };
    AppError::unsafe_launcher(format!("{what}, so the app will not run it: {fix}"))
}

/// A program found may run only when `rule` takes it (M1): its real path, or refused with `APP_UNSAFE_LAUNCHER`, saying
/// why.
#[cfg(unix)]
pub fn check_program(
    path: &Path,
    account: Subscription,
    rule: &ProgramRule,
) -> Result<PathBuf, AppError> {
    rule.program(path)
        .map_err(|(at, why)| refusal(account, &at, why))
}

#[cfg(unix)]
fn runnable(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(path)
        .is_ok_and(|metadata| metadata.is_file() && metadata.permissions().mode() & 0o111 != 0)
}

/// The sign-in's words, found only in a folder `rule` takes, and only for a program it takes. One passed over only
/// because others are, or could be, in the admin group that may write its folder is refused saying so, rather than said
/// not to be on this computer.
#[cfg(unix)]
pub fn trusted_sign_in_words(
    account: Subscription,
    path: Option<&OsStr>,
    home: Option<&Path>,
    rule: &ProgramRule,
) -> Result<Vec<String>, AppError> {
    let shared: std::cell::RefCell<Option<Refused>> = std::cell::RefCell::new(None);
    let found = crate::terminal::sign_in_words(
        Platform::MacOs,
        account,
        path,
        home,
        &|candidate: &Path| {
            let Some(folder) = candidate.parent().filter(|_| runnable(candidate)) else {
                return false;
            };
            match rule.folder(folder, &mut Vec::new()) {
                Ok(_) => true,
                Err(refusal @ (_, NotTaken::SharedGroup(_))) => {
                    shared.borrow_mut().get_or_insert(refusal);
                    false
                }
                Err(_) => false,
            }
        },
    );
    let words = match found {
        Ok(words) => words,
        Err(error) => {
            return Err(match shared.into_inner() {
                Some((at, why)) if error.code == "APP_NOT_INSTALLED" => refusal(account, &at, why),
                _ => error,
            })
        }
    };
    let program = words
        .iter()
        .find(|word| Path::new(word).file_name() == Some(OsStr::new(account.program())))
        .ok_or_else(|| AppError::io("the sign-in names no program"))?;
    check_program(Path::new(program), account, rule)?;
    Ok(words)
}

/// Refused off macOS: Windows and Linux keep Sign in… in Terminal (DA17), as nothing there checks it is the app.
pub fn refuse_off_mac(platform: Platform) -> Result<(), AppError> {
    if platform == Platform::MacOs {
        Ok(())
    } else {
        Err(AppError::refused(
            "on Windows and Linux Claude and Codex sign in with Sign in… in Terminal",
        ))
    }
}

/// Runs the sign-in to `account` as the app does: on macOS only, its words found as `trusted_sign_in_words` finds them
/// with this process's `PATH` and `HOME`, and the environment a terminal the app opens gets.
pub fn run(
    account: Subscription,
    id: &str,
    ctx: &crate::runner::RunContext,
) -> Result<AiSignInOutcome, AppError> {
    refuse_off_mac(ctx.platform)?;
    #[cfg(unix)]
    {
        let home = std::env::var_os("HOME").map(PathBuf::from);
        // SAFETY: geteuid takes nothing, cannot fail, and touches no memory of this process.
        let uid = unsafe { libc::geteuid() };
        let temporary = temporary_folders();
        let directory = SystemDirectory;
        let rule = ProgramRule::new(uid, &temporary, Some(&directory));
        let words = trusted_sign_in_words(
            account,
            std::env::var_os("PATH").as_deref(),
            home.as_deref(),
            &rule,
        )?;
        let env = crate::runner::child_env(std::env::vars_os(), false, true);
        run_with(&SIGN_INS, account, id, &words, env, SIGN_IN_BOUND)
    }
    #[cfg(not(unix))]
    {
        let _ = (account, id);
        Err(AppError::refused(
            "Claude and Codex sign in in Terminal here",
        ))
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    /// The user these tests run as: every file they make is theirs.
    fn uid() -> u32 {
        // SAFETY: geteuid takes nothing, cannot fail, and touches no memory of this process.
        unsafe { libc::geteuid() }
    }

    /// A folder of the test's own, closed to group and others as a program's folder must be.
    fn folder() -> tempfile::TempDir {
        let dir = tempfile::tempdir().expect("a folder");
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o755))
            .expect("its mode");
        dir
    }

    /// A stand-in for the program, never the real one: a script in a folder of the test's own, which writes what it was
    /// given, whether its folder variable reached it, and who its parent is, then does what `body` says.
    fn stand_in(folder: &Path, program: &str, body: &str) {
        let path = folder.join(program);
        std::fs::write(
            &path,
            format!(
                "#!/bin/sh\nhere=\"$(dirname \"$0\")\"\necho \"$@\" > \"$here/asked\"\necho \"${{CLAUDE_CONFIG_DIR:-unset}} ${{CODEX_HOME:-unset}}\" > \"$here/folders\"\necho \"$PPID $(ps -o comm= -p $PPID)\" > \"$here/parent\"\n{body}\n"
            ),
        )
        .expect("the stand-in");
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).expect("runnable");
    }

    /// The words the app would run, found on `folder` as the app finds a program, with no temporary folder named, since
    /// the test's own folders are under the system's temporary one.
    fn words(account: Subscription, folder: &Path) -> Vec<String> {
        trusted_sign_in_words(account, Some(folder.as_os_str()), None, &strict(&[])).expect("found")
    }

    /// The rule with no directory to ask: no folder or file a group may write is taken.
    fn strict(temporary: &[PathBuf]) -> ProgramRule<'_> {
        ProgramRule::new(uid(), temporary, None)
    }

    /// Whether the rule takes `folder`.
    fn takes(rule: &ProgramRule, folder: &Path) -> bool {
        rule.folder(folder, &mut Vec::new()).is_ok()
    }

    /// The environment a sign-in gets, with the folder variables a person's shell might have.
    fn env(folder: &Path) -> Vec<(OsString, OsString)> {
        vec![
            ("PATH".into(), "/usr/bin:/bin".into()),
            ("HOME".into(), folder.as_os_str().to_owned()),
            ("CLAUDE_CONFIG_DIR".into(), "/elsewhere/claude".into()),
            ("CODEX_HOME".into(), "/elsewhere/codex".into()),
        ]
    }

    fn run_one(account: Subscription, dir: &Path, bound: Duration) -> AiSignInOutcome {
        run_with(
            &SignIns::default(),
            account,
            "11111111-1111-4111-8111-111111111111",
            &words(account, dir),
            env(dir),
            bound,
        )
        .expect("it ran")
    }

    #[test]
    fn each_program_runs_its_own_sign_in_without_its_folder_variable_and_says_it_ended_well() {
        for (account, asked) in [
            (Subscription::Claude, "auth login"),
            (Subscription::Codex, "login"),
        ] {
            let dir = folder();
            stand_in(dir.path(), account.program(), "exit 0");
            assert_eq!(
                run_one(account, dir.path(), Duration::from_secs(10)),
                AiSignInOutcome::SignedIn,
                "{account:?}"
            );
            let given = std::fs::read_to_string(dir.path().join("asked")).expect("asked");
            assert_eq!(given.trim(), asked);
            let folders = std::fs::read_to_string(dir.path().join("folders")).expect("folders");
            let cleared = match account {
                Subscription::Claude => folders.trim().starts_with("unset "),
                Subscription::Codex => folders.trim().ends_with(" unset"),
            };
            assert!(cleared, "{account:?}: {folders}");
        }
    }

    /// The program is never the app's child (M1): its parent is `sh`, and so is the parent's name a codesign check of
    /// the parent reads — core's `desktopAppOrigin` asks of the process that asks with `--app-approval`, so neither the
    /// program nor anything it runs speaks as the app.
    #[test]
    fn the_program_s_parent_is_sh_and_never_the_app() {
        let dir = folder();
        stand_in(dir.path(), "claude", "exit 0");
        assert_eq!(
            run_one(Subscription::Claude, dir.path(), Duration::from_secs(10)),
            AiSignInOutcome::SignedIn
        );
        let parent = std::fs::read_to_string(dir.path().join("parent")).expect("parent");
        let (pid, name) = parent.trim().split_once(' ').expect("a pid and a name");
        let pid: u32 = pid.parse().expect("a pid");
        assert_ne!(pid, std::process::id(), "the app is not its parent");
        assert!(
            name.ends_with("sh"),
            "its parent is the shell that waits for it: {name}"
        );
    }

    #[test]
    fn a_failure_says_its_exit_and_a_wait_past_the_bound_ends_the_whole_group() {
        let dir = folder();
        stand_in(dir.path(), "codex", "exit 3");
        assert_eq!(
            run_one(Subscription::Codex, dir.path(), Duration::from_secs(10)),
            AiSignInOutcome::Failed { exit: Some(3) }
        );
        // A program that never ends, and one it started: both gone once the bound passes.
        let waiting = folder();
        stand_in(
            waiting.path(),
            "claude",
            "sleep 30 &\necho $! > \"$here/child\"\nwait",
        );
        let started = Instant::now();
        assert_eq!(
            run_one(
                Subscription::Claude,
                waiting.path(),
                Duration::from_millis(800)
            ),
            AiSignInOutcome::TimedOut
        );
        assert!(started.elapsed() < Duration::from_secs(10));
        let child: i32 = std::fs::read_to_string(waiting.path().join("child"))
            .expect("the child")
            .trim()
            .parse()
            .expect("a pid");
        let deadline = Instant::now() + Duration::from_secs(5);
        // SAFETY: kill with signal 0 sends nothing; it only asks whether the process is there.
        while unsafe { libc::kill(child, 0) } == 0 && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(50));
        }
        assert_ne!(unsafe { libc::kill(child, 0) }, 0, "the group is gone");
    }

    #[test]
    fn stop_ends_the_one_waiting_a_stop_before_it_starts_is_kept_and_a_second_is_refused() {
        let dir = folder();
        stand_in(dir.path(), "claude", "sleep 30");
        let words = words(Subscription::Claude, dir.path());
        let sign_ins = Arc::new(SignIns::default());
        let first = "22222222-2222-4222-8222-222222222222";
        let waiting = {
            let (words, sign_ins, env_for) = (words.clone(), sign_ins.clone(), env(dir.path()));
            std::thread::spawn(move || {
                run_with(
                    &sign_ins,
                    Subscription::Claude,
                    first,
                    &words,
                    env_for,
                    Duration::from_secs(30),
                )
            })
        };
        let deadline = Instant::now() + Duration::from_secs(5);
        while !dir.path().join("asked").exists() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        let second = run_with(
            &sign_ins,
            Subscription::Claude,
            "33333333-3333-4333-8333-333333333333",
            &words,
            env(dir.path()),
            Duration::from_secs(1),
        );
        assert_eq!(second.expect_err("refused").code, "APP_REFUSED");
        sign_ins.stop(first);
        assert_eq!(
            waiting.join().expect("the wait").expect("it ran"),
            AiSignInOutcome::Stopped
        );
        // A Stop for a run that has not started is kept: the run ends before it runs anything (L1).
        std::fs::remove_file(dir.path().join("asked")).expect("asked");
        let early = "44444444-4444-4444-8444-444444444444";
        sign_ins.stop(early);
        assert_eq!(
            run_with(
                &sign_ins,
                Subscription::Claude,
                early,
                &words,
                env(dir.path()),
                Duration::from_secs(10)
            )
            .expect("it ran"),
            AiSignInOutcome::Stopped
        );
        assert!(!dir.path().join("asked").exists(), "nothing ran");
        // And only that run: another starts as it would.
        stand_in(dir.path(), "claude", "exit 0");
        assert_eq!(
            run_with(
                &sign_ins,
                Subscription::Claude,
                "55555555-5555-4555-8555-555555555555",
                &words,
                env(dir.path()),
                Duration::from_secs(10)
            )
            .expect("it ran"),
            AiSignInOutcome::SignedIn
        );
    }

    /// Quitting ends every run (L1): `end_all`, which `RunEvent::Exit` calls, signals each group, and the run ends.
    #[test]
    fn quitting_ends_every_run_that_waits() {
        let dir = folder();
        stand_in(dir.path(), "codex", "sleep 30");
        let words = words(Subscription::Codex, dir.path());
        let sign_ins = Arc::new(SignIns::default());
        let waiting = {
            let (words, sign_ins, env_for) = (words.clone(), sign_ins.clone(), env(dir.path()));
            std::thread::spawn(move || {
                run_with(
                    &sign_ins,
                    Subscription::Codex,
                    "66666666-6666-4666-8666-666666666666",
                    &words,
                    env_for,
                    Duration::from_secs(30),
                )
            })
        };
        let deadline = Instant::now() + Duration::from_secs(5);
        while !dir.path().join("asked").exists() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        // Each look of the wait lets the group start; then quitting signals it.
        std::thread::sleep(Duration::from_millis(300));
        let quit = Instant::now();
        sign_ins.end_all();
        assert_eq!(
            waiting.join().expect("the wait").expect("it ran"),
            AiSignInOutcome::Stopped
        );
        assert!(quit.elapsed() < Duration::from_secs(5));
    }

    /// Where a program is taken from (M1): a folder the person or root owns, closed to group and others, not a
    /// temporary one, and every folder above it the same; and the program, its links followed, the same.
    #[test]
    fn a_program_is_found_only_where_nobody_else_can_put_one() {
        let dir = folder();
        stand_in(dir.path(), "codex", "exit 0");
        assert!(takes(&strict(&[]), dir.path()));
        // A temporary folder, named as one: passed over.
        let temporary = [dir.path().to_path_buf()];
        assert!(!takes(&strict(&temporary), dir.path()));
        let found = trusted_sign_in_words(
            Subscription::Codex,
            Some(dir.path().as_os_str()),
            None,
            &strict(&temporary),
        )
        .expect_err("not in a temporary folder");
        assert_eq!(found.code, "APP_NOT_INSTALLED");
        assert!(!takes(&strict(&[]), Path::new("relative/bin")));
        // Another user's folder, or one group may write: passed over.
        assert!(!takes(&ProgramRule::new(uid() + 1, &[], None), dir.path()));
        let open = folder();
        stand_in(open.path(), "codex", "exit 0");
        std::fs::set_permissions(open.path(), std::fs::Permissions::from_mode(0o775))
            .expect("mode");
        assert!(!takes(&strict(&[]), open.path()));
        // Passed over for the next folder that has it.
        let joined = std::env::join_paths([open.path(), dir.path()]).expect("a PATH");
        let words = trusted_sign_in_words(Subscription::Codex, Some(&joined), None, &strict(&[]))
            .expect("found in the second");
        assert!(words
            .iter()
            .any(|word| word == &dir.path().join("codex").display().to_string()));
        // A program others may change, or a link in a closed folder to one others may change: refused, not run.
        let loose = folder();
        stand_in(loose.path(), "codex", "exit 0");
        std::fs::set_permissions(
            loose.path().join("codex"),
            std::fs::Permissions::from_mode(0o777),
        )
        .expect("mode");
        let refused = trusted_sign_in_words(
            Subscription::Codex,
            Some(loose.path().as_os_str()),
            None,
            &strict(&[]),
        )
        .expect_err("refused");
        assert_eq!(refused.code, "APP_UNSAFE_LAUNCHER");
        let linked = folder();
        std::os::unix::fs::symlink(loose.path().join("codex"), linked.path().join("codex"))
            .expect("a link");
        let through_a_link = trusted_sign_in_words(
            Subscription::Codex,
            Some(linked.path().as_os_str()),
            None,
            &strict(&[]),
        )
        .expect_err("the link is followed");
        assert_eq!(through_a_link.code, "APP_UNSAFE_LAUNCHER");
        // A program in a closed folder whose real folder is open: refused too.
        let real = folder();
        let inner = real.path().join("bin");
        std::fs::create_dir(&inner).expect("a folder");
        stand_in(&inner, "codex", "exit 0");
        std::fs::set_permissions(&inner, std::fs::Permissions::from_mode(0o777)).expect("mode");
        let pointer = folder();
        std::os::unix::fs::symlink(inner.join("codex"), pointer.path().join("codex"))
            .expect("a link");
        assert_eq!(
            trusted_sign_in_words(
                Subscription::Codex,
                Some(pointer.path().as_os_str()),
                None,
                &strict(&[])
            )
            .expect_err("its real folder is open")
            .code,
            "APP_UNSAFE_LAUNCHER"
        );
        // Another user's program: refused.
        assert_eq!(
            check_program(
                &dir.path().join("codex"),
                Subscription::Codex,
                &ProgramRule::new(uid() + 1, &[], None)
            )
            .expect_err("not yours")
            .code,
            "APP_UNSAFE_LAUNCHER"
        );
        // The system's temporary folders are among those passed over.
        let temporary = temporary_folders();
        for each in ["/tmp", "/var/folders", "/private/var/tmp"] {
            assert!(temporary.contains(&PathBuf::from(each)), "{each}");
        }
        assert!(temporary.contains(&std::env::temp_dir()));
        // The installer's own check for npx's folder is unchanged: a folder its group may write is never taken there.
        assert!(trusted_folder(dir.path(), uid(), &[]));
        assert!(!trusted_folder(open.path(), uid(), &[]));
    }

    /// Every folder above it is held to the rule too, as the event service holds them (security review of 2026-11-19,
    /// MED 3): a folder above that group or others may write refuses it, a sticky one leads to it, as `/tmp` does.
    #[test]
    fn every_folder_above_a_program_and_every_link_it_is_reached_through_is_held_to_the_rule() {
        let root = folder();
        let deep = root.path().join("deep");
        let bin = deep.join("bin");
        std::fs::create_dir_all(&bin).expect("folders");
        std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).expect("mode");
        stand_in(&bin, "codex", "exit 0");
        for mode in [0o775, 0o777] {
            std::fs::set_permissions(&deep, std::fs::Permissions::from_mode(mode)).expect("mode");
            let (at, why) = strict(&[])
                .program(&bin.join("codex"))
                .expect_err("open above");
            assert_eq!(at, std::fs::canonicalize(&deep).expect("real"), "{mode:o}");
            assert!(matches!(why, NotTaken::Said(_)));
        }
        // Sticky above, closed below: taken.
        std::fs::set_permissions(&deep, std::fs::Permissions::from_mode(0o1777)).expect("mode");
        assert!(strict(&[]).program(&bin.join("codex")).is_ok());
        // Sticky, but the folder that holds it: never.
        std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o1777)).expect("mode");
        assert!(strict(&[]).program(&bin.join("codex")).is_err());
        std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).expect("mode");
        // A link through a folder others may write: refused at that folder, though the link's own folder is closed.
        let links = folder();
        let open = links.path().join("open");
        std::fs::create_dir(&open).expect("a folder");
        std::os::unix::fs::symlink(bin.join("codex"), open.join("codex")).expect("a link");
        std::os::unix::fs::symlink(open.join("codex"), links.path().join("codex")).expect("a link");
        std::fs::set_permissions(&open, std::fs::Permissions::from_mode(0o777)).expect("mode");
        let (at, _) = strict(&[])
            .program(&links.path().join("codex"))
            .expect_err("through an open folder");
        assert_eq!(at, std::fs::canonicalize(&open).expect("real"));
        std::fs::set_permissions(&open, std::fs::Permissions::from_mode(0o755)).expect("mode");
        assert_eq!(
            strict(&[])
                .program(&links.path().join("codex"))
                .expect("taken"),
            std::fs::canonicalize(bin.join("codex")).expect("real")
        );
        // A loop of links ends.
        let looped = folder();
        std::os::unix::fs::symlink(looped.path().join("b"), looped.path().join("a")).expect("a");
        std::os::unix::fs::symlink(looped.path().join("a"), looped.path().join("b")).expect("b");
        assert!(strict(&[]).program(&looped.path().join("a")).is_err());
    }

    /// One of the system's programs is run bounded: only an exit of 0 is read, and one that runs past its time is ended.
    #[test]
    fn a_system_program_is_read_only_when_it_ends_well_in_time() {
        assert_eq!(
            system_tool("/bin/echo", &["closed"], Duration::from_secs(5)).expect("it ran"),
            b"closed\n"
        );
        assert!(system_tool("/usr/bin/false", &[] as &[&str], Duration::from_secs(5)).is_err());
        let started = Instant::now();
        assert!(system_tool("/bin/sleep", &["30"], Duration::from_millis(200)).is_err());
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    /// Access-control entries, as `ls` lists them: an `allow` that writes, for anyone but you or root, refuses; a `deny`
    /// only takes away; off macOS any entry refuses, as they are not read.
    #[test]
    fn an_access_control_entry_that_lets_another_write_refuses() {
        let mode = "drwxr-xr-x+ 3 tester  staff  96 Nov 19 10:00 /made/up/bin\n";
        let with = |entry: &str| format!("{mode} 0: {entry}\n");
        assert!(acl_listing_closed(mode, Some("tester"), true));
        assert!(acl_listing_closed(
            &with("group:everyone deny delete"),
            Some("tester"),
            true
        ));
        assert!(acl_listing_closed(
            &with("user:tester allow add_file"),
            Some("tester"),
            true
        ));
        assert!(acl_listing_closed(
            &with("user:root allow write"),
            None,
            true
        ));
        for entry in [
            "group:everyone allow add_file",
            "user:someone-else allow write,append",
            "group:tester-admins inherited allow delete_child",
            "user:tester allow add_file",
        ] {
            let user = if entry.starts_with("user:tester") {
                None
            } else {
                Some("tester")
            };
            assert!(!acl_listing_closed(&with(entry), user, true), "{entry}");
        }
        assert!(!acl_listing_closed(
            &with("group:everyone deny delete"),
            Some("tester"),
            false
        ));
        assert!(
            !acl_listing_closed(mode, Some("tester"), false),
            "a + off macOS"
        );
        assert!(!acl_listing_closed("not a listing\n", Some("tester"), true));
    }

    /// An access-control entry on a real folder of the test's own (macOS): `ls -led` reads it.
    #[cfg(target_os = "macos")]
    #[test]
    fn an_access_control_entry_on_the_program_s_folder_refuses_it() {
        let dir = folder();
        stand_in(dir.path(), "codex", "exit 0");
        let acl = |args: &[&str], at: &Path| {
            assert!(Command::new("/bin/chmod")
                .args(args)
                .arg(at)
                .status()
                .expect("chmod")
                .success());
        };
        let program = dir.path().join("codex");
        acl(&["+a", "group:everyone deny delete"], dir.path());
        assert!(
            strict(&[]).program(&program).is_ok(),
            "a deny entry only takes away"
        );
        acl(&["+a", "group:everyone allow add_file"], dir.path());
        assert_eq!(
            check_program(&program, Subscription::Codex, &strict(&[]))
                .expect_err("refused")
                .code,
            "APP_UNSAFE_LAUNCHER"
        );
        acl(&["-N"], dir.path());
        acl(&["+a", "user:nobody allow write"], &program);
        assert!(
            strict(&[]).program(&program).is_err(),
            "on the program itself"
        );
        acl(&["-N"], &program);
        assert!(strict(&[]).program(&program).is_ok());
        // And on a folder the admin group may write, where nobody else can be in it: still refused.
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o775)).expect("mode");
        let directory = stand_in_directory(gid_of(dir.path()));
        let rule = admin_rule(&directory);
        assert!(rule.program(&program).is_ok());
        acl(&["+a", "group:everyone allow add_file"], dir.path());
        assert!(admin_rule(&directory).program(&program).is_err());
        acl(&["-N"], dir.path());
    }

    const YOU_ID: &str = "A1B2C3D4-0000-4000-8000-00000000AA01";
    const ROOT_ID: &str = "A1B2C3D4-0000-4000-8000-00000000AA00";
    // Only the macOS cases (`shared`) name a third id.
    #[cfg(target_os = "macos")]
    const OTHER_ID: &str = "A1B2C3D4-0000-4000-8000-00000000AA02";
    const ADMINS: &str = "tester-admins";
    const NOT_AN_ADMIN: (&str, i64, i64) = ("another-person", 503, 4_001);

    /// A stand-in directory, account database and opendirectoryd, with made-up names and GeneratedUIDs, and every call
    /// made of them. The test's own folder's group id stands in for admin's, as no test may change a folder's group. No
    /// test asks the real ones.
    struct StandIn {
        gid: u32,
        name: &'static str,
        search_path: Vec<&'static str>,
        search: Option<String>,
        group: Vec<(&'static str, Option<Vec<String>>)>,
        group_answer: Option<String>,
        users: Option<Vec<(&'static str, i64, i64)>>,
        members: Vec<i64>,
        fails: Option<&'static str>,
        asked: std::cell::RefCell<Vec<String>>,
    }

    fn stand_in_directory(gid: u32) -> StandIn {
        StandIn {
            gid,
            name: ADMINS,
            search_path: vec!["/Local/Default"],
            search: None,
            group: Vec::new(),
            group_answer: None,
            users: None,
            members: Vec::new(),
            fails: None,
            asked: std::cell::RefCell::default(),
        }
    }

    fn plist(body: &str) -> Vec<u8> {
        format!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n<plist version=\"1.0\">\n{body}\n</plist>\n"
        )
        .into_bytes()
    }

    fn dict(fields: &[(&str, Vec<String>)]) -> String {
        let mut text = String::from("<dict>");
        for (key, values) in fields {
            text += &format!("<key>dsAttrTypeStandard:{key}</key><array>");
            for value in values {
                text += &format!("<string>{value}</string>");
            }
            text += "</array>";
        }
        text + "</dict>"
    }

    impl StandIn {
        fn ask(&self, line: &str) -> Result<(), String> {
            self.asked.borrow_mut().push(line.to_string());
            match self.fails {
                Some(fails) if line.contains(fails) => Err("timed out".into()),
                _ => Ok(()),
            }
        }

        fn asked(&self) -> Vec<String> {
            self.asked.borrow().clone()
        }
    }

    impl Directory for StandIn {
        fn dscl(&self, args: &[&str]) -> Result<Vec<u8>, String> {
            let line = args.join(" ");
            self.ask(&line)?;
            let gid = self.gid.to_string();
            let words = |values: &[&str]| values.iter().map(|value| value.to_string()).collect();
            if line == "-plist /Search -read / CSPSearchPath" {
                return Ok(plist(&dict(&[("CSPSearchPath", words(&self.search_path))])));
            }
            if line == format!("/Search -search /Groups PrimaryGroupID {gid}") {
                return Ok(self
                    .search
                    .clone()
                    .unwrap_or_else(|| {
                        format!("{}\t\tPrimaryGroupID = (\n    {gid}\n)\n", self.name)
                    })
                    .into_bytes());
            }
            if line
                == format!(
                    "-plist /Search -read /Groups/{} GroupMembership GroupMembers NestedGroups PrimaryGroupID Password",
                    self.name
                )
            {
                if let Some(answer) = &self.group_answer {
                    return Ok(answer.clone().into_bytes());
                }
                let mut fields: Vec<(&str, Option<Vec<String>>)> = vec![
                    ("GroupMembers", Some(words(&[ROOT_ID, YOU_ID]))),
                    ("GroupMembership", Some(words(&["root", "tester"]))),
                    ("Password", Some(words(&["*"]))),
                    ("PrimaryGroupID", Some(vec![gid.clone()])),
                ];
                for (key, values) in &self.group {
                    match fields.iter_mut().find(|(name, _)| name == key) {
                        Some(field) => field.1 = values.clone(),
                        None => fields.push((key, values.clone())),
                    }
                }
                let present: Vec<(&str, Vec<String>)> = fields
                    .into_iter()
                    .filter_map(|(key, values)| values.map(|values| (key, values)))
                    .collect();
                return Ok(plist(&dict(&present)));
            }
            if line == "-plist /Local/Default -readall /Users UniqueID PrimaryGroupID" {
                let users = self.users.clone().unwrap_or_else(|| {
                    vec![
                        ("root", 0, 0),
                        ("tester", i64::from(uid()), 4_000),
                        ("_stand-in", 270, 270),
                        ("nobody", -2, -2),
                        NOT_AN_ADMIN,
                    ]
                });
                let body: String = users
                    .iter()
                    .map(|(name, id, primary)| {
                        dict(&[
                            ("RecordName", vec![name.to_string()]),
                            ("UniqueID", vec![id.to_string()]),
                            ("PrimaryGroupID", vec![primary.to_string()]),
                        ])
                    })
                    .collect();
                return Ok(plist(&format!("<array>{body}</array>")));
            }
            Err(format!("not a stand-in read: {line}"))
        }

        fn name_of(&self, asked: u32) -> Result<String, String> {
            self.ask(&format!("name_of {asked}"))?;
            if asked == uid() {
                Ok("tester".into())
            } else {
                Err("no such account".into())
            }
        }

        fn uuid_of(&self, asked: u32) -> Result<String, String> {
            self.ask(&format!("uuid_of {asked}"))?;
            match asked {
                0 => Ok(ROOT_ID.into()),
                asked if asked == uid() => Ok(YOU_ID.into()),
                _ => Err("no such account".into()),
            }
        }

        fn is_member(&self, account: u32, gid: u32) -> Result<bool, String> {
            let account = i64::from(account as i32);
            self.ask(&format!("is_member {account} {gid}"))?;
            if gid != self.gid {
                return Err("not the group asked about".into());
            }
            Ok(self.members.contains(&account))
        }
    }

    fn gid_of(at: &Path) -> u32 {
        use std::os::unix::fs::MetadataExt;
        std::fs::metadata(at).expect("its group").gid()
    }

    /// The rule with a stand-in directory, its group standing in for admin.
    fn admin_rule(directory: &StandIn) -> ProgramRule<'_> {
        ProgramRule::with_admin_group(
            uid(),
            &[],
            Some(directory),
            AdminGroup {
                gid: directory.gid,
                name: ADMINS,
            },
        )
    }

    /// Each way the admin group could hold, or let in, someone else, and what the directory says of it: none is closed.
    #[cfg(target_os = "macos")]
    fn shared(gid: u32) -> Vec<(&'static str, StandIn, GroupVerdict)> {
        use GroupVerdict::{Shared, Unknown};
        let words = |values: &[&str]| -> Option<Vec<String>> {
            Some(values.iter().map(|value| value.to_string()).collect())
        };
        let with = |change: &dyn Fn(&mut StandIn)| {
            let mut directory = stand_in_directory(gid);
            change(&mut directory);
            directory
        };
        let record = |name: &str| format!("{name}\t\tPrimaryGroupID = (\n    {gid}\n)\n");
        vec![
            ("a group whose record lists nobody, though opendirectoryd counts others in it (as everyone)", with(&|d| {
                d.group = vec![("GroupMembership", None), ("GroupMembers", None)];
                d.members = vec![-2, 70, 1];
            }), Shared),
            ("another member by name", with(&|d| d.group = vec![("GroupMembership", words(&["root", "tester", "someone-else"]))]), Shared),
            ("a nested group", with(&|d| d.group = vec![("NestedGroups", words(&[OTHER_ID]))]), Shared),
            ("a GeneratedUID that is neither yours nor root's", with(&|d| d.group = vec![("GroupMembers", words(&[ROOT_ID, YOU_ID, OTHER_ID]))]), Shared),
            ("yours in another case", with(&|d| d.group = vec![("GroupMembers", Some(vec![ROOT_ID.into(), YOU_ID.to_lowercase()]))]), Shared),
            ("another account whose primary group it is", with(&|d| d.users = Some(vec![("root", 0, 0), ("tester", i64::from(uid()), 4_000), ("x", 7, i64::from(gid))])), Shared),
            ("an account of this Mac's that opendirectoryd counts in it", with(&|d| d.members = vec![NOT_AN_ADMIN.1]), Shared),
            ("a system account counted in it", with(&|d| d.members = vec![270]), Shared),
            ("nobody counted in it", with(&|d| d.members = vec![-2]), Shared),
            ("_www counted in it", with(&|d| d.members = vec![70]), Shared),
            ("a password to join it with", with(&|d| d.group = vec![("Password", words(&["not-a-star"]))]), Shared),
            ("a search path beyond this Mac", with(&|d| d.search_path = vec!["/Local/Default", "/LDAPv3/ldap.example.invalid"]), Shared),
            ("two groups with its id", with(&|d| d.search = Some(format!("{}{}", record(ADMINS), record("second")))), Unknown),
            ("its id under another name", with(&|d| d.search = Some(record("other-name"))), Unknown),
            ("no group with its id", with(&|d| d.search = Some(String::new())), Unknown),
            ("a search that reads otherwise", with(&|d| d.search = Some(format!("{ADMINS} PrimaryGroupID {gid}\n"))), Unknown),
            ("its record saying another id", with(&|d| d.group = vec![("PrimaryGroupID", words(&["81"]))]), Unknown),
            ("an attribute it was not asked for", with(&|d| d.group = vec![("RealName", words(&["Admins"]))]), Unknown),
            ("a value that is not a list of words", with(&|d| d.group_answer = Some(String::from_utf8(plist("<dict><key>dsAttrTypeStandard:GroupMembership</key><string>root</string></dict>")).expect("text"))), Unknown),
            ("a read that is not a plist", with(&|d| d.group_answer = Some("{}".into())), Unknown),
            ("a directory read that fails or times out", with(&|d| d.fails = Some("-readall")), Unknown),
            ("opendirectoryd not answering", with(&|d| d.fails = Some("is_member")), Unknown),
            ("no GeneratedUID for you", with(&|d| d.fails = Some("uuid_of")), Unknown),
        ]
    }

    /// The admin group is closed only when nobody but you and root is, or can be, in it (security review of
    /// 2026-11-19), as the event service's `groupClosed` says.
    #[cfg(target_os = "macos")]
    #[test]
    fn the_admin_group_is_closed_only_when_nobody_but_you_and_root_is_or_can_be_in_it() {
        let admin = AdminGroup {
            gid: 80,
            name: ADMINS,
        };
        let closed = stand_in_directory(80);
        assert_eq!(
            admin_group_verdict(80, uid(), Some("tester"), &closed, admin),
            GroupVerdict::Closed
        );
        // Exactly these were asked: the search path, the group by its id, its record, the GeneratedUIDs, the accounts,
        // and opendirectoryd about nobody, daemon, _www and every other account of this Mac's.
        assert_eq!(
            closed.asked(),
            [
                "-plist /Search -read / CSPSearchPath".to_string(),
                "/Search -search /Groups PrimaryGroupID 80".into(),
                format!("-plist /Search -read /Groups/{ADMINS} GroupMembership GroupMembers NestedGroups PrimaryGroupID Password"),
                format!("uuid_of {}", uid()),
                "uuid_of 0".into(),
                "-plist /Local/Default -readall /Users UniqueID PrimaryGroupID".into(),
                "is_member -2 80".into(),
                "is_member 1 80".into(),
                "is_member 70 80".into(),
                "is_member 270 80".into(),
                format!("is_member {} 80", NOT_AN_ADMIN.1),
            ]
        );
        for (name, directory, verdict) in shared(80) {
            assert_eq!(
                admin_group_verdict(80, uid(), Some("tester"), &directory, admin),
                verdict,
                "{name}"
            );
        }
        // Only the admin group: another id is never asked about (everyone is 12).
        let everyone = stand_in_directory(12);
        assert_eq!(
            admin_group_verdict(12, uid(), Some("tester"), &everyone, MAC_ADMIN_GROUP),
            GroupVerdict::Unknown
        );
        assert!(everyone.asked().is_empty());
        // By default the group is macOS's own, `admin`, 80; and the person needs a name.
        let mut named = stand_in_directory(80);
        named.name = "admin";
        assert_eq!(
            admin_group_verdict(80, uid(), Some("tester"), &named, MAC_ADMIN_GROUP),
            GroupVerdict::Closed
        );
        assert_ne!(
            admin_group_verdict(
                80,
                uid(),
                Some("tester"),
                &stand_in_directory(80),
                MAC_ADMIN_GROUP
            ),
            GroupVerdict::Closed
        );
        assert_eq!(
            admin_group_verdict(80, uid(), None, &stand_in_directory(80), admin),
            GroupVerdict::Unknown
        );
    }

    /// A folder or program the admin group may write is taken when nobody but you and root can be in it, asked afresh for
    /// each sign-in.
    #[cfg(target_os = "macos")]
    #[test]
    fn on_macos_a_folder_or_program_the_admin_group_may_write_is_taken_when_only_you_and_root_can_be_in_it(
    ) {
        let dir = folder();
        stand_in(dir.path(), "codex", "exit 0");
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o775)).expect("mode");
        let directory = stand_in_directory(gid_of(dir.path()));
        let words = trusted_sign_in_words(
            Subscription::Codex,
            Some(dir.path().as_os_str()),
            None,
            &admin_rule(&directory),
        )
        .expect("found and taken");
        assert!(words
            .iter()
            .any(|word| word == &dir.path().join("codex").display().to_string()));
        assert!(admin_rule(&directory)
            .program(&dir.path().join("codex"))
            .is_ok());
        let searched = |directory: &StandIn| {
            directory
                .asked()
                .iter()
                .filter(|line| line.ends_with("CSPSearchPath"))
                .count()
        };
        assert_eq!(searched(&directory), 2, "asked again for each check");
        // The program itself, in a folder only you may write.
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o755)).expect("mode");
        std::fs::set_permissions(
            dir.path().join("codex"),
            std::fs::Permissions::from_mode(0o775),
        )
        .expect("mode");
        assert!(check_program(
            &dir.path().join("codex"),
            Subscription::Codex,
            &admin_rule(&directory)
        )
        .is_ok());
        // With no directory to ask, neither is taken.
        assert!(strict(&[]).program(&dir.path().join("codex")).is_err());
    }

    /// With anyone else in the admin group, or able to be, the folder or program is refused, saying so plainly, with
    /// the step that fixes it.
    #[cfg(target_os = "macos")]
    #[test]
    fn with_anyone_else_in_the_admin_group_it_is_refused_and_says_so() {
        let dir = folder();
        stand_in(dir.path(), "codex", "exit 0");
        let gid = gid_of(dir.path());
        for (name, directory, verdict) in shared(gid) {
            std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o775))
                .expect("mode");
            let refused = trusted_sign_in_words(
                Subscription::Codex,
                Some(dir.path().as_os_str()),
                None,
                &admin_rule(&directory),
            )
            .expect_err(name);
            let real = std::fs::canonicalize(dir.path()).expect("real");
            if verdict == GroupVerdict::Shared {
                assert_eq!(refused.code, "APP_UNSAFE_LAUNCHER", "{name}");
                assert_eq!(
                    refused.message,
                    format!(
                        "Codex's program is reached through {}, which can be changed by other accounts in its group ({ADMINS}), so the app will not run it: run chmod g-w '{}', or sign in with Sign in… in Terminal",
                        real.display(),
                        real.display()
                    ),
                    "{name}"
                );
            } else {
                assert_eq!(
                    refused.code, "APP_NOT_INSTALLED",
                    "{name}: passed over, as before"
                );
            }
            std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o755))
                .expect("mode");
            std::fs::set_permissions(
                dir.path().join("codex"),
                std::fs::Permissions::from_mode(0o775),
            )
            .expect("mode");
            let refused = check_program(
                &dir.path().join("codex"),
                Subscription::Codex,
                &admin_rule(&directory),
            )
            .expect_err(name);
            assert_eq!(refused.code, "APP_UNSAFE_LAUNCHER", "{name}");
            assert_eq!(
                refused.message.contains("other accounts in its group"),
                verdict == GroupVerdict::Shared,
                "{name}: {}",
                refused.message
            );
            std::fs::set_permissions(
                dir.path().join("codex"),
                std::fs::Permissions::from_mode(0o755),
            )
            .expect("mode");
        }
    }

    /// Others may never write it, whoever is in its group: the directory is not even asked.
    #[test]
    fn others_may_never_write_it_whoever_is_in_its_group() {
        let dir = folder();
        stand_in(dir.path(), "codex", "exit 0");
        let directory = stand_in_directory(gid_of(dir.path()));
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o777)).expect("mode");
        assert!(admin_rule(&directory)
            .program(&dir.path().join("codex"))
            .is_err());
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o755)).expect("mode");
        std::fs::set_permissions(
            dir.path().join("codex"),
            std::fs::Permissions::from_mode(0o777),
        )
        .expect("mode");
        assert!(admin_rule(&directory)
            .program(&dir.path().join("codex"))
            .is_err());
        assert!(
            directory
                .asked()
                .iter()
                .all(|line| line.starts_with("name_of")),
            "{:?}",
            directory.asked()
        );
    }

    /// Off macOS a folder or program its group may write is refused, whoever is in the group, and nothing is asked.
    #[cfg(not(target_os = "macos"))]
    #[test]
    fn off_macos_a_folder_its_group_may_write_is_refused_whoever_is_in_the_group() {
        let dir = folder();
        stand_in(dir.path(), "codex", "exit 0");
        let directory = stand_in_directory(gid_of(dir.path()));
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o775)).expect("mode");
        assert!(admin_rule(&directory)
            .program(&dir.path().join("codex"))
            .is_err());
        assert!(directory
            .asked()
            .iter()
            .all(|line| line.starts_with("name_of")));
    }

    /// The directory's answers are held to their shape (macOS).
    #[cfg(target_os = "macos")]
    #[test]
    fn a_directory_read_is_held_to_its_shape() {
        let one = plist(&dict(&[(
            "GroupMembership",
            vec!["root".into(), "tester".into()],
        )]));
        let read = directory_records(&one, &["GroupMembership"], false).expect("one record");
        assert_eq!(read[0]["GroupMembership"], ["root", "tester"]);
        assert!(
            directory_records(&one, &["GroupMembership"], true).is_none(),
            "one where a list was asked for"
        );
        assert!(
            directory_records(&one, &["Password"], false).is_none(),
            "an attribute not asked for"
        );
        for body in [
            "<dict><key>GroupMembership</key><array><string>root</string></array></dict>",
            "<dict><key>dsAttrTypeNative:GroupMembership</key><array><string>root</string></array></dict>",
            "<dict><key>dsAttrTypeStandard:GroupMembership</key><array><integer>1</integer></array></dict>",
            "<array><string>root</string></array>",
        ] {
            assert!(directory_records(&plist(body), &["GroupMembership"], false).is_none(), "{body}");
        }
        assert_eq!(
            search_records("admin\t\tPrimaryGroupID = (\n    80\n)\n"),
            Some(vec![("admin".to_string(), vec!["80".to_string()])])
        );
        assert_eq!(search_records(""), Some(Vec::new()));
        for text in [
            "admin PrimaryGroupID 80\n",
            "admin\t\tPrimaryGroupID = (\n80\n)\n",
            "admin\t\tPrimaryGroupID = (\n    80\n)",
        ] {
            assert_eq!(search_records(text), None, "{text:?}");
        }
    }

    #[test]
    fn it_is_refused_off_macos_and_says_its_outcome_in_closed_words() {
        assert!(refuse_off_mac(Platform::MacOs).is_ok());
        for platform in [Platform::Windows, Platform::Linux] {
            assert_eq!(
                refuse_off_mac(platform).expect_err("off macOS").code,
                "APP_REFUSED"
            );
        }
        assert_eq!(
            serde_json::to_value(AiSignInOutcome::SignedIn).expect("json"),
            serde_json::json!({ "outcome": "signedIn" })
        );
        assert_eq!(
            serde_json::to_value(AiSignInOutcome::Failed { exit: Some(1) }).expect("json"),
            serde_json::json!({ "outcome": "failed", "exit": 1 })
        );
        assert_eq!(
            serde_json::to_value(AiSignInOutcome::TimedOut).expect("json"),
            serde_json::json!({ "outcome": "timedOut" })
        );
    }
}
