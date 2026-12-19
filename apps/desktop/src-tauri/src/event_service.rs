//! The event service the app runs (0.27.0 design D2, D4, D5, D6, D8; plan P1–P3, Task 2).
//!
//! The app starts `<data>/launch/events-daemon run` detached, through DA4's launcher and pins, with its output in a
//! capped log, and records what it started in its own settings folder (`event-service.json`). A watchdog asks
//! `status` every 15 seconds — of the running service itself, over its control socket, as the window's reads are asked
//! (`direct_reads`), and of the events CLI when the service cannot answer there — and a pure decision, `decide`,
//! chooses what to do: start, adopt, restart, say it was stopped from outside, give up, restart on a new version, ask
//! first, or nothing. Every side effect is `apply`'s. The window's commands — the switch, the first-start answer, Try again, Restart to use it — only record
//! what the person asked for and wake the watchdog, which does it at once: none of them runs the events CLI, so the
//! window never waits for it (0.27.1).

use crate::allowlist::{service_run, Call};
use crate::commands::context;
use crate::direct_reads;
use crate::ipc::{AppError, CliResult, EventServiceState, EventServiceStatus};
use crate::launchers::{check_launcher, find_launcher, launcher_path, program_for, Product};
use crate::paths::{resolve_folders, Folders, PathEnv, Platform};
use crate::runner::{command_for, run, RunContext};
use crate::{settings, window, AppState};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, LazyLock, Mutex, MutexGuard, PoisonError, TryLockError};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_opener::OpenerExt;

/// The most the service's log holds, in bytes: a write that would pass it drops the older half first.
pub const LOG_CAP: u64 = 1_000_000;
/// How long the restarts wait, one after another: the first, the second, then every one after.
pub const RESTART_WAITS: [Duration; 3] = [
    Duration::from_secs(1),
    Duration::from_secs(5),
    Duration::from_secs(30),
];
/// How many failed starts within `FAILURE_WINDOW` make the app stop trying.
pub const GIVE_UP_AFTER: usize = 5;
/// The window those failures are counted in.
pub const FAILURE_WINDOW: Duration = Duration::from_secs(10 * 60);
/// The record's file, in the app's settings folder.
pub const RECORD_FILE: &str = "event-service.json";

/// What the person answered when quitting, if they asked for it to be remembered.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum QuitAnswer {
    Keep,
    Stop,
}

/// What the app keeps about the service (`<app settings dir>/event-service.json`): whether it is wanted, the service it
/// knows of, the first-start answer, the quit answer, and the starts that failed.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ServiceRecord {
    /// The switch: on unless the person switched it off (D2).
    pub wanted: bool,
    /// The process of the service the app knows of: the one it started, or the one it adopted, when its command line
    /// was found.
    pub pid: Option<u32>,
    /// When the app started it, or adopted one a terminal started (ISO 8601).
    pub started_at: Option<String>,
    /// The version it runs: for the app's own, the launcher's `.current` when it was started; for an adopted one, what
    /// its command line names, or none.
    pub version: Option<String>,
    /// Whether the service the app knows of is the app's own; an adopted one is not.
    pub started_by_app: bool,
    /// Whether the first-start question (P1) is settled, by an answer or by a first start.
    pub first_start_answered: bool,
    pub quit_answer: Option<QuitAnswer>,
    /// When starts failed, within `FAILURE_WINDOW` of the newest (ISO 8601).
    pub recent_failures: Vec<String>,
}

impl Default for ServiceRecord {
    fn default() -> Self {
        ServiceRecord {
            wanted: true,
            pid: None,
            started_at: None,
            version: None,
            started_by_app: false,
            first_start_answered: false,
            quit_answer: None,
            recent_failures: Vec::new(),
        }
    }
}

/// What the events CLI's `status` said of the owner.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Owner {
    Running,
    NotRunning,
    /// It could not be asked, or its answer could not be read.
    Unknown,
}

/// How the app's own child ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ChildExit {
    Code(i32),
    Signal(i32),
}

/// What became of the process the record names.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Process {
    /// The record names no process.
    NoneRecorded,
    /// It runs: the app's own child, or the recorded PID, still `events-daemon run` — or, when its command line could
    /// not be read at this look, still running while `status` or the owner lock says the service runs
    /// (`Supervisor::kept_unread`).
    Alive,
    /// The app's own child ended, so how it ended is known.
    Exited(ChildExit),
    /// The recorded PID is no longer `events-daemon run`. It was started before the app last started, so it is not
    /// the app's child, and how it ended is not known: the clean-stop marker tells (P2).
    Gone,
}

/// `<state>/events/last-stop.json`: the PID of an owner that stopped cleanly, when, and why (P2).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StopMarker {
    pub pid: u32,
    pub at: String,
    pub reason: StopReason,
}

/// Why an owner stopped cleanly: a stop request through its control socket — the events CLI's `stop`, the events_stop
/// tool, the app's own switch — is the person's; a signal — a logout, a shutdown, a kill — is not, and counts as a
/// crash (the lead's call, amending D4). `restore` is core's `backup restore` stopping it to put a backup back
/// (the event service's own `stop --for restore`; design 2026-11-20-backups-before-updates): neither the person's stop
/// nor a crash, so the switch stays on and the service runs again once the restore is done.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum StopReason {
    Request,
    Signal,
    Restore,
}

/// What the watchdog saw.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Observation {
    pub owner: Owner,
    pub process: Process,
    pub marker: Option<StopMarker>,
    /// Whether `<state>/events/events.sqlite` exists: the service has run on this Mac before (P1).
    pub database_exists: bool,
    /// Whether the events-daemon launcher is there to start.
    pub installed: bool,
    /// The version the launcher's `.current` names.
    pub installed_version: Option<String>,
    /// Whether core's `backup restore` says it is under way (`<state>/events/restoring.json`, written within
    /// `RESTORE_FRESH`): nothing is started over a database being put back.
    pub restoring: bool,
}

/// What the watchdog does next.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Action {
    Start,
    Adopt,
    Restart {
        after: Duration,
    },
    MarkStoppedFromOutside,
    GiveUp,
    RestartForVersion,
    AskFirstStart,
    /// Started again at once after a restore stopped it: no wait, and no failure counted.
    StartAfterRestore,
    Nothing,
}

/// The heart of the supervisor: what to do, from what the app keeps and what it saw. Nothing is done while the switch
/// is off. While it is on, the switch means "keep it running" (the owner, 2026-11-20): the app recovers from every stop
/// but one by request, whoever started the service. By what became of the process the record names:
/// - **alive:** nothing, unless it is the app's own, answering, and the launcher now names another version (D5);
/// - **the app's child ended**, **the recorded PID is gone**, or **an adopted service whose PID was not found no longer
///   runs:** another owner running is adopted (Review Focus 1); a stop by request — a marker for that service, newer
///   than its start, with reason `request` (P2), and for the child an exit 0 too — turns the switch off (D4); anything
///   else is a crash — a stop by a signal (a logout, a shutdown, a kill, Ctrl-C at a terminal), an exit that is not 0,
///   a PID gone with no marker — restarted after 1 s, 5 s, then 30 s, until the fifth within ten minutes gives up;
/// - **none:** an owner running is adopted; after giving up, or with no launcher, nothing; a database from before with
///   the first-start question unsettled asks first (P1); otherwise the app starts one.
///
/// A service the app adopted is recovered as its own is: one a terminal started that stops by a signal — Ctrl-C there
/// included — while the switch is on is started again, by the app, as the app's. That amends D4, which left an adopted
/// service down and the switch off (the owner's call, 2026-11-20, after the app's own service, taken for an adopted one,
/// was stopped by a signal and stayed down).
pub fn decide(record: &ServiceRecord, observed: &Observation, now: SystemTime) -> Action {
    if !record.wanted {
        return Action::Nothing;
    }
    let running = observed.owner == Owner::Running;
    // A restore under way: nothing is started, restarted or counted over a database being put back. One it has started
    // already is adopted as any is, below.
    if observed.restoring && !running {
        return Action::Nothing;
    }
    let by_request = stopped_by_request(record, observed.marker.as_ref());
    let by_restore = stopped_for_restore(record, observed.marker.as_ref());
    match observed.process {
        Process::Alive => {
            if running
                && record.started_by_app
                && differs(
                    record.version.as_deref(),
                    observed.installed_version.as_deref(),
                )
            {
                Action::RestartForVersion
            } else {
                Action::Nothing
            }
        }
        Process::Exited(exit) => {
            if running {
                Action::Adopt
            } else if by_restore {
                Action::StartAfterRestore
            } else if exit == ChildExit::Code(0) && by_request {
                Action::MarkStoppedFromOutside
            } else {
                crashed(record, now)
            }
        }
        Process::Gone => {
            if running {
                Action::Adopt
            } else if by_restore {
                Action::StartAfterRestore
            } else if by_request {
                Action::MarkStoppedFromOutside
            } else {
                crashed(record, now)
            }
        }
        Process::NoneRecorded => {
            if adopted(record) {
                // Its PID was not found, so only `status` says it went; a status that could not be read is no stop.
                return match observed.owner {
                    Owner::Running | Owner::Unknown => Action::Nothing,
                    Owner::NotRunning if by_restore => Action::StartAfterRestore,
                    Owner::NotRunning if by_request => Action::MarkStoppedFromOutside,
                    Owner::NotRunning => crashed(record, now),
                };
            }
            if running {
                Action::Adopt
            } else if given_up(record) || !observed.installed {
                Action::Nothing
            } else if observed.database_exists && !record.first_start_answered {
                Action::AskFirstStart
            } else {
                Action::Start
            }
        }
    }
}

/// Whether the service the record knows of is one a terminal started, which the app adopted (with its PID, when its
/// command line was found).
fn adopted(record: &ServiceRecord) -> bool {
    record.started_at.is_some() && !record.started_by_app
}

/// Two versions, both known, that are not the same.
fn differs(running: Option<&str>, installed: Option<&str>) -> bool {
    matches!((running, installed), (Some(running), Some(installed)) if running != installed)
}

/// Whether the marker is this service's: for its PID, and newer than its start or its adoption (P2). An adopted service
/// whose PID was not found is the one owner of this state folder there was since it was adopted, so a marker for any
/// PID, newer than that, is its.
fn marked(record: &ServiceRecord, marker: Option<&StopMarker>) -> bool {
    let (Some(marker), Some(started)) = (marker, record.started_at.as_deref().and_then(parse_iso))
    else {
        return false;
    };
    record
        .pid
        .map_or(!record.started_by_app, |pid| marker.pid == pid)
        && parse_iso(&marker.at).is_some_and(|at| at > started)
}

/// Whether the person stopped the app's service: its marker says a stop by request. A stop by signal is a crash.
fn stopped_by_request(record: &ServiceRecord, marker: Option<&StopMarker>) -> bool {
    marked(record, marker) && marker.is_some_and(|marker| marker.reason == StopReason::Request)
}

/// Whether core's `backup restore` stopped the app's service: its marker says `restore`. The switch stays on.
fn stopped_for_restore(record: &ServiceRecord, marker: Option<&StopMarker>) -> bool {
    marked(record, marker) && marker.is_some_and(|marker| marker.reason == StopReason::Restore)
}

/// The failures the record keeps, as times; one it cannot read is dropped.
fn failure_times(record: &ServiceRecord) -> Vec<SystemTime> {
    record
        .recent_failures
        .iter()
        .filter_map(|text| parse_iso(text))
        .collect()
}

/// A crash: restarted after the wait its place among the failures of the last ten minutes gives, unless it is the
/// fifth (Review Focus 2).
fn crashed(record: &ServiceRecord, now: SystemTime) -> Action {
    let since = now.checked_sub(FAILURE_WINDOW);
    let before = failure_times(record)
        .into_iter()
        .filter(|at| since.is_none_or(|since| *at >= since))
        .count();
    if before + 1 >= GIVE_UP_AFTER {
        Action::GiveUp
    } else {
        Action::Restart {
            after: RESTART_WAITS[before.min(RESTART_WAITS.len() - 1)],
        }
    }
}

/// The failures with one more at `now`, keeping those within `FAILURE_WINDOW` of the newest, oldest first.
fn with_failure(record: &ServiceRecord, now: SystemTime) -> Vec<String> {
    let mut times = failure_times(record);
    times.push(now);
    let newest = times.iter().copied().max().unwrap_or(now);
    let since = newest.checked_sub(FAILURE_WINDOW);
    times.retain(|at| since.is_none_or(|since| *at >= since));
    times.sort();
    times.into_iter().map(iso).collect()
}

/// The record without the service it knew of.
fn forget(record: &ServiceRecord) -> ServiceRecord {
    ServiceRecord {
        pid: None,
        started_at: None,
        version: None,
        started_by_app: false,
        ..record.clone()
    }
}

/// The record after `action`, before any process is started or stopped (`Start` and `RestartForVersion` record their
/// process once it has started).
/// - **adopted:** not the app's, since now; its PID and version unknown until `apply` reads them from its command
///   line, and never the installed version;
/// - **stopped from outside:** forgotten, and the switch off (D4);
/// - **a restart, or giving up:** forgotten, with a failure at `now`. A restart brings back a service that ran, so it
///   is never a first start: the first-start question (P1) never holds it back, an adopted service's included.
pub fn recorded(record: &ServiceRecord, action: Action, now: SystemTime) -> ServiceRecord {
    match action {
        Action::Nothing | Action::AskFirstStart | Action::Start | Action::RestartForVersion => {
            record.clone()
        }
        Action::Adopt => ServiceRecord {
            pid: None,
            started_at: Some(iso(now)),
            version: None,
            started_by_app: false,
            ..record.clone()
        },
        Action::MarkStoppedFromOutside => ServiceRecord {
            wanted: false,
            ..forget(record)
        },
        Action::Restart { .. } => ServiceRecord {
            recent_failures: with_failure(record, now),
            first_start_answered: true,
            ..forget(record)
        },
        Action::StartAfterRestore => ServiceRecord {
            first_start_answered: true,
            ..forget(record)
        },
        Action::GiveUp => ServiceRecord {
            recent_failures: with_failure(record, now),
            ..forget(record)
        },
    }
}

/// Whether the app has stopped trying: `GIVE_UP_AFTER` failures within `FAILURE_WINDOW` of the newest. It is counted
/// from the newest, not from now, so giving up lasts until Try again clears them.
pub fn given_up(record: &ServiceRecord) -> bool {
    let times = failure_times(record);
    let Some(newest) = times.iter().copied().max() else {
        return false;
    };
    let since = newest.checked_sub(FAILURE_WINDOW);
    times
        .iter()
        .filter(|at| since.is_none_or(|since| **at >= since))
        .count()
        >= GIVE_UP_AFTER
}

/// The installed version, when the service the app knows of was started or adopted on another (D5).
pub fn newer_version(record: &ServiceRecord, observed: &Observation) -> Option<String> {
    let known = record.started_at.is_some();
    (known
        && differs(
            record.version.as_deref(),
            observed.installed_version.as_deref(),
        ))
    .then(|| observed.installed_version.clone())
    .flatten()
}

/// The date of `days` after 1970-01-01: year, month, day (Howard Hinnant's `civil_from_days`).
fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let month = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    let year = yoe + era * 400 + i64::from(month <= 2);
    (year, month, day)
}

/// The days from 1970-01-01 to a date (`days_from_civil`).
fn days_from_civil(year: i64, month: u32, day: u32) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = year.div_euclid(400);
    let yoe = year.rem_euclid(400);
    let month = i64::from(month);
    let doy = (153 * if month > 2 { month - 3 } else { month + 9 } + 2) / 5 + i64::from(day) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn days_in_month(year: i64, month: u32) -> u32 {
    match month {
        2 if year % 4 == 0 && (year % 100 != 0 || year % 400 == 0) => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    }
}

/// `time` as ISO 8601 in UTC, to the millisecond, as JavaScript's `toISOString` writes it. A time before 1970 is
/// written as 1970's first moment.
pub fn iso(time: SystemTime) -> String {
    let since = time.duration_since(UNIX_EPOCH).unwrap_or(Duration::ZERO);
    let seconds = since.as_secs() as i64;
    let (year, month, day) = civil_from_days(seconds.div_euclid(86_400));
    let rest = seconds.rem_euclid(86_400);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z",
        rest / 3600,
        rest % 3600 / 60,
        rest % 60,
        since.subsec_millis()
    )
}

static ISO: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?Z$")
        .expect("a pattern")
});

/// An ISO 8601 time in UTC, as `toISOString` writes it (its fraction optional), from 1970 on. Nothing else: no
/// offset, no leap second, no date that is not one.
pub fn parse_iso(text: &str) -> Option<SystemTime> {
    let parts = ISO.captures(text)?;
    let number = |index: usize| parts.get(index)?.as_str().parse::<u32>().ok();
    let (year, month, day) = (i64::from(number(1)?), number(2)?, number(3)?);
    let (hour, minute, second) = (number(4)?, number(5)?, number(6)?);
    if !(1..=12).contains(&month)
        || day == 0
        || day > days_in_month(year, month)
        || hour > 23
        || minute > 59
        || second > 59
    {
        return None;
    }
    let days = u64::try_from(days_from_civil(year, month, day)).ok()?;
    let nanos = match parts.get(7) {
        Some(fraction) => format!("{:0<9}", fraction.as_str()).parse::<u32>().ok()?,
        None => 0,
    };
    let seconds = days * 86_400 + u64::from(hour * 3600 + minute * 60 + second);
    Some(UNIX_EPOCH + Duration::new(seconds, nanos))
}

/// Opens the log to read and append, making it owner-only if it is new, and never through a link.
fn open_log(path: &Path) -> io::Result<File> {
    let mut options = OpenOptions::new();
    options.read(true).append(true).create(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600).custom_flags(libc::O_NOFOLLOW);
    }
    options.open(path)
}

/// Appends `bytes` to the log at `path`, keeping it within `cap`: when the write would pass it, the older half goes
/// first, and the oldest line kept starts whole. A write larger than the cap keeps its newest `cap` bytes. The file is
/// changed in place, since the service writes to it too. With nothing to write it only trims.
pub fn append_capped(path: &Path, bytes: &[u8], cap: u64) -> io::Result<()> {
    let mut file = open_log(path)?;
    let length = file.metadata()?.len();
    let written = bytes.len() as u64;
    if length.saturating_add(written) <= cap {
        return file.write_all(bytes);
    }
    let newest = written.min(cap);
    let new = &bytes[(written - newest) as usize..];
    let old_kept = (cap / 2).saturating_sub(newest).min(length);
    let mut old = vec![0; old_kept as usize];
    file.seek(SeekFrom::Start(length - old_kept))?;
    file.read_exact(&mut old)?;
    if old_kept < length {
        match old.iter().position(|byte| *byte == b'\n') {
            Some(end) => {
                old.drain(..=end);
            }
            None => old.clear(),
        }
    }
    // Emptied through a handle that may write anywhere: an append-only one may not truncate on Windows. Written back
    // through the append-only one, so a line the service writes meanwhile is never overwritten.
    let mut truncate = OpenOptions::new();
    truncate.write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        truncate.custom_flags(libc::O_NOFOLLOW);
    }
    truncate.open(path)?.set_len(0)?;
    file.write_all(&old)?;
    file.write_all(new)
}

/// The events CLI's own options that take a value: the folder pins (`packages/events-daemon/src/cli/program.ts`).
const OPTIONS_WITH_A_VALUE: &[&str] = &[
    "--config-dir",
    "--state-dir",
    "--data-dir",
    "--secrets-dir",
    "--downloads-dir",
];

/// Where a command line's `events-daemon run` is: the word naming events-daemon — its launcher, `<data>/launch/
/// events-daemon`, or its runtime's CLI, `…/@agentcomms/events-daemon/dist/cli.mjs`, either of which has a part
/// `events-daemon` — whose subcommand is `run`. The subcommand is the first word after it that is no option, and no
/// option's value, since the CLI takes its pins before or after it.
fn service_word(args: &[String]) -> Option<usize> {
    (0..args.len()).find(|at| {
        if !args[*at]
            .split(['/', '\\'])
            .any(|part| part == "events-daemon")
        {
            return false;
        }
        let mut words = args[at + 1..].iter();
        while let Some(word) = words.next() {
            if OPTIONS_WITH_A_VALUE.contains(&word.as_str()) {
                words.next();
            } else if !word.starts_with("--") {
                return word == "run";
            }
        }
        false
    })
}

/// Whether a command line is `events-daemon run` (`service_word`).
pub fn is_service_command_line(args: &[String]) -> bool {
    service_word(args).is_some()
}

/// The version a service's command line runs, when the launcher's runtime path names it: its events-daemon word is
/// `…/runtime/<version>-events-daemon/…`, as core's launcher starts it. Started any other way — a global install,
/// `npx` — it is unknown.
pub fn running_version(args: &[String]) -> Option<String> {
    let parts: Vec<&str> = args[service_word(args)?].split(['/', '\\']).collect();
    parts.windows(2).find_map(|folders| {
        (folders[0] == "runtime")
            .then(|| folders[1].strip_suffix("-events-daemon"))
            .flatten()
            .filter(|version| VERSION.is_match(version))
            .map(str::to_string)
    })
}

/// The state folder a command line pins, as `--state-dir <dir>` or `--state-dir=<dir>`.
fn state_pin(args: &[String]) -> Option<&str> {
    args.iter().enumerate().find_map(|(at, word)| {
        if word == "--state-dir" {
            args.get(at + 1).map(String::as_str)
        } else {
            word.strip_prefix("--state-dir=")
        }
    })
}

/// The service the app adopts, among `processes`: the one `events-daemon run` for this state folder — pinned to it,
/// or pinned to none when this folder is the default one — other than `except`, the app's own child. Its PID, and the
/// version its command line names. One or none: two is not knowing which.
pub fn pick_adopted(
    processes: &[(u32, Vec<String>)],
    state_dir: &str,
    default_state_dir: &str,
    except: Option<u32>,
) -> Option<(u32, Option<String>)> {
    let mut found = processes.iter().filter(|(pid, args)| {
        Some(*pid) != except
            && is_service_command_line(args)
            && match state_pin(args) {
                Some(pin) => pin == state_dir,
                None => state_dir == default_state_dir,
            }
    });
    let (pid, args) = found.next()?;
    if found.next().is_some() {
        return None;
    }
    Some((*pid, running_version(args)))
}

/// Every process the app may read the command line of, but itself: its PID and its words.
fn service_processes() -> Vec<(u32, Vec<String>)> {
    let me = std::process::id();
    process_ids()
        .into_iter()
        .filter(|pid| *pid > 1 && *pid != me)
        .filter_map(|pid| Some((pid, process_args(pid)?)))
        .collect()
}

#[cfg(target_os = "macos")]
fn process_ids() -> Vec<u32> {
    // SAFETY: with no buffer, proc_listallpids only counts the processes.
    let count = unsafe { libc::proc_listallpids(std::ptr::null_mut(), 0) };
    let Ok(count) = usize::try_from(count) else {
        return Vec::new();
    };
    let listed = listed_with_room(count, PIDS_MOST, |pids: &mut [libc::pid_t]| {
        let bytes = libc::c_int::try_from(std::mem::size_of_val(pids)).ok()?;
        // SAFETY: `pids` is writable for `bytes` bytes; the kernel fills at most that many and says how many PIDs it
        // wrote.
        let filled = unsafe { libc::proc_listallpids(pids.as_mut_ptr().cast(), bytes) };
        usize::try_from(filled).ok()
    });
    listed
        .unwrap_or_default()
        .into_iter()
        .filter_map(|pid| u32::try_from(pid).ok())
        .collect()
}

/// How many slots a listing of the processes must leave empty to be taken as whole. Only macOS lists them so.
#[cfg(any(target_os = "macos", test))]
const PIDS_ROOM: usize = 64;
/// The most PIDs the app lists, far past any Mac's `kern.maxproc`: a megabyte of them.
#[cfg(any(target_os = "macos", test))]
const PIDS_MOST: usize = 1 << 18;

/// The processes, listed whole: `list` fills a buffer and says how many it wrote, as the kernel does, and `expected` is
/// how many it counted first. Processes start between the count and the listing, so a listing that leaves fewer than
/// `PIDS_ROOM` slots empty may have been cut short: it is asked again with twice the room, until one fits, or the
/// buffer holds `most`, when what it gave is kept. None when a listing fails.
#[cfg(any(target_os = "macos", test))]
fn listed_with_room<T: Copy + Default>(
    expected: usize,
    most: usize,
    mut list: impl FnMut(&mut [T]) -> Option<usize>,
) -> Option<Vec<T>> {
    let mut size = expected.saturating_add(PIDS_ROOM).min(most);
    loop {
        let mut buffer = vec![T::default(); size];
        let filled = list(&mut buffer)?.min(size);
        if filled.saturating_add(PIDS_ROOM) <= size || size >= most {
            buffer.truncate(filled);
            return Some(buffer);
        }
        size = size.saturating_mul(2).min(most);
    }
}

#[cfg(target_os = "linux")]
fn process_ids() -> Vec<u32> {
    fs::read_dir("/proc")
        .map(|entries| {
            entries
                .filter_map(|entry| entry.ok()?.file_name().to_str()?.parse().ok())
                .collect()
        })
        .unwrap_or_default()
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn process_ids() -> Vec<u32> {
    Vec::new()
}

/// How many times the processes are read for the service to adopt, when they name no one service, and how far apart.
const ADOPT_LOOKS: usize = 3;
const ADOPT_AGAIN: Duration = Duration::from_millis(50);

/// The service a terminal started that the app adopts, found by its command line, when it can be (`pick_adopted`).
/// Read again a moment later when none, or two, are found (`looked_again`).
fn find_adopted(folders: &Folders, except: Option<u32>) -> Option<(u32, Option<String>)> {
    let default_state_dir = resolve_folders(&PathEnv::from_process()).state_dir;
    looked_again(|| {
        pick_adopted(
            &service_processes(),
            &folders.state_dir,
            &default_state_dir,
            except,
        )
    })
}

/// What `look` finds, looked for up to `ADOPT_LOOKS` times, `ADOPT_AGAIN` apart. A process the service forks has the
/// service's command line until it runs another program, so for that moment the processes name two services, and
/// adopt neither.
fn looked_again<T>(mut look: impl FnMut() -> Option<T>) -> Option<T> {
    for at in 1..=ADOPT_LOOKS {
        if let Some(found) = look() {
            return Some(found);
        }
        if at < ADOPT_LOOKS {
            thread::sleep(ADOPT_AGAIN);
        }
    }
    None
}

/// Whether the process `pid` is still `events-daemon run`, read from its command line (Review Focus 3). A PID that has
/// since gone to another program, one the app cannot read, the app itself, and PIDs 0 and 1 are not.
pub fn is_our_service(pid: u32) -> bool {
    pid_is(pid, process_args) == Pid::Service
}

/// What a recorded PID is now, by its command line, as `args_of` reads it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Pid {
    /// `events-daemon run`.
    Service,
    /// A process of this user's that runs, whose command line could not be read this time: on a Mac short of memory
    /// the kernel's answer can fail (2026-11-20). Only `status` or the owner lock can then say it is the service.
    Unread,
    /// Gone, another user's, or another program: what a reused PID is (Review Focus 3).
    Other,
}

/// What `pid` is: its command line, read by `args_of`, says whether it is `events-daemon run`; one that cannot be read
/// is `Unread` while the PID still runs as this user's (`kill(pid, 0)`), and `Other` once it has gone. The app itself,
/// and PIDs 0 and 1, are never the service.
fn pid_is(pid: u32, args_of: fn(u32) -> Option<Vec<String>>) -> Pid {
    if pid <= 1 || pid == std::process::id() {
        return Pid::Other;
    }
    match args_of(pid) {
        Some(args) if is_service_command_line(&args) => Pid::Service,
        Some(_) => Pid::Other,
        None if signalable(pid) => Pid::Unread,
        None => Pid::Other,
    }
}

/// Whether `pid` is a process this user may signal: `kill(pid, 0)`, which sends nothing. One that has gone, or is
/// another user's, is not.
fn signalable(pid: u32) -> bool {
    #[cfg(unix)]
    {
        // SAFETY: kill with signal 0 sends nothing and touches no memory: it only says whether the PID can be signalled.
        libc::pid_t::try_from(pid).is_ok_and(|pid| unsafe { libc::kill(pid, 0) } == 0)
    }
    #[cfg(not(unix))]
    {
        let _ = pid;
        false
    }
}

/// The words a process was started with: on macOS from the kernel (`KERN_PROCARGS2`), on Linux from `/proc`.
#[cfg(target_os = "macos")]
fn process_args(pid: u32) -> Option<Vec<String>> {
    let pid = libc::c_int::try_from(pid).ok()?;
    let mut most: libc::c_int = 0;
    let mut size = std::mem::size_of::<libc::c_int>();
    let mut name = [libc::CTL_KERN, libc::KERN_ARGMAX];
    // SAFETY: `name` names two levels, and `most` is a writable c_int whose size `size` gives.
    let answered = unsafe {
        libc::sysctl(
            name.as_mut_ptr(),
            2,
            (&mut most as *mut libc::c_int).cast(),
            &mut size,
            std::ptr::null_mut(),
            0,
        )
    };
    if answered != 0 || most <= 0 {
        return None;
    }
    let mut buffer = vec![0u8; most as usize];
    let mut size = buffer.len();
    let mut name = [libc::CTL_KERN, libc::KERN_PROCARGS2, pid];
    // SAFETY: `name` names three levels, and `buffer` is writable for the `size` bytes given; the kernel writes at most
    // that many and says how many it wrote.
    let answered = unsafe {
        libc::sysctl(
            name.as_mut_ptr(),
            3,
            buffer.as_mut_ptr().cast(),
            &mut size,
            std::ptr::null_mut(),
            0,
        )
    };
    if answered != 0 {
        return None;
    }
    buffer.truncate(size);
    procargs_words(&buffer)
}

#[cfg(target_os = "linux")]
fn process_args(pid: u32) -> Option<Vec<String>> {
    let mut text = Vec::new();
    File::open(format!("/proc/{pid}/cmdline"))
        .ok()?
        .take(256 * 1024)
        .read_to_end(&mut text)
        .ok()?;
    let words: Vec<String> = text
        .split(|byte| *byte == 0)
        .filter(|word| !word.is_empty())
        .map(|word| String::from_utf8_lossy(word).into_owned())
        .collect();
    (!words.is_empty()).then_some(words)
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn process_args(_pid: u32) -> Option<Vec<String>> {
    None
}

/// The words in what `KERN_PROCARGS2` gives: the count, the program's path and the NULs after it, then the words.
#[cfg(any(target_os = "macos", test))]
fn procargs_words(buffer: &[u8]) -> Option<Vec<String>> {
    let count = usize::try_from(i32::from_ne_bytes(buffer.get(..4)?.try_into().ok()?)).ok()?;
    let rest = buffer.get(4..)?;
    let rest = &rest[rest.iter().position(|byte| *byte == 0)?..];
    let mut rest = &rest[rest.iter().position(|byte| *byte != 0)?..];
    let mut words = Vec::new();
    for _ in 0..count {
        let end = rest
            .iter()
            .position(|byte| *byte == 0)
            .unwrap_or(rest.len());
        words.push(String::from_utf8_lossy(&rest[..end]).into_owned());
        rest = rest.get(end + 1..).unwrap_or_default();
    }
    Some(words)
}

static VERSION: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$").expect("a pattern")
});

/// The version a launcher pointer's first `current=` line names: `current=0.26.2-events-daemon` is `0.26.2`. A
/// runtime folder of another product's, or one that is not a version, is none.
pub fn current_version(pointer: &str) -> Option<String> {
    let folder = pointer
        .lines()
        .map(|line| line.trim_end_matches('\r'))
        .find_map(|line| line.strip_prefix("current="))?;
    let version = folder.strip_suffix("-events-daemon")?;
    VERSION.is_match(version).then(|| version.to_string())
}

/// The first `limit` bytes of `path`, as text.
fn read_small(path: &Path, limit: u64) -> Option<String> {
    let mut text = String::new();
    File::open(path)
        .ok()?
        .take(limit)
        .read_to_string(&mut text)
        .ok()?;
    Some(text)
}

/// The version the events-daemon launcher starts, from `<data>/launch/events-daemon.current`.
pub fn installed_version(folders: &Folders, platform: Platform) -> Option<String> {
    let launcher = launcher_path(folders, platform, Product::EventsDaemon);
    current_version(&read_small(
        Path::new(&format!("{launcher}.current")),
        4096,
    )?)
}

/// `last-stop.json` as Task 1 writes it, `{"version":1,"pid":…,"at":"<ISO>","reason":"request"|"signal"}`;
/// anything else, a marker without its reason too, is no marker.
pub fn parse_marker(text: &str) -> Option<StopMarker> {
    #[derive(Deserialize)]
    struct MarkerFile {
        version: u64,
        pid: u64,
        at: String,
        reason: StopReason,
    }
    let file: MarkerFile = serde_json::from_str(text).ok()?;
    let pid = u32::try_from(file.pid).ok().filter(|pid| *pid > 0)?;
    (file.version == 1 && parse_iso(&file.at).is_some()).then_some(StopMarker {
        pid,
        at: file.at,
        reason: file.reason,
    })
}

/// The record kept in `dir`: the default — wanted, nothing known — when there is none, or the app cannot read it.
pub fn load_record(dir: &Path) -> ServiceRecord {
    read_small(&dir.join(RECORD_FILE), 64 * 1024)
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

/// Keeps `record` in `dir`, making the folder if it is missing: written beside its place, then moved there, so a reader
/// never sees half of it.
pub fn save_record(dir: &Path, record: &ServiceRecord) -> Result<(), AppError> {
    let failed = |error: io::Error| {
        AppError::io(format!(
            "the event service's record could not be saved in {}: {error}",
            dir.display()
        ))
    };
    fs::create_dir_all(dir).map_err(failed)?;
    let mut text = serde_json::to_string_pretty(record).map_err(|error| {
        AppError::io(format!(
            "the event service's record could not be written: {error}"
        ))
    })?;
    text.push('\n');
    let temporary = dir.join(format!("{RECORD_FILE}.{}.tmp", std::process::id()));
    fs::write(&temporary, text).map_err(failed)?;
    fs::rename(&temporary, dir.join(RECORD_FILE)).map_err(|error| {
        let _ = fs::remove_file(&temporary);
        failed(error)
    })
}

// The supervisor: what `apply` does to processes and files, and the watchdog that runs it.

/// How often the watchdog asks the events CLI's `status` (plan, Global Constraints).
pub const WATCH_EVERY: Duration = Duration::from_secs(15);
/// How soon it looks again while a service it started is not answering yet, so the window sees it running, for the
/// first `SOON_FOR` after the start.
const SOON: Duration = Duration::from_secs(2);
const SOON_FOR: Duration = Duration::from_secs(60);
/// How long a stop waits for the service to go, after each time it is asked through the events CLI's `stop`.
pub const STOP_WAIT: Duration = Duration::from_secs(20);
/// How many times a stop asks, through the events CLI's `stop`, before the app says the service did not stop: once, and
/// once more. Never a signal after that (the owner, 2026-11-28).
pub const STOP_ASKS: u32 = 2;
/// The service's output, in `<state>/events`.
pub const LOG_FILE: &str = "service.log";
/// Task 1's clean-stop marker, in `<state>/events`.
pub const MARKER_FILE: &str = "last-stop.json";
/// The service's database, in `<state>/events`: the app only asks whether it exists (P1), and never opens it.
pub const DATABASE_FILE: &str = "events.sqlite";
/// The file the service holds while it runs and removes as it stops (`acquireEventOwnerLock`).
const LOCK_FILE: &str = "events.lock";
/// How many of the log's last lines the window is shown when the app gives up.
pub const LOG_TAIL_LINES: usize = 20;
/// The event the window hears the state by, whenever it changes.
pub const CHANGED: &str = "event-service:changed";
/// The event that asks the window whether to keep the service running (P3).
pub const QUIT_REQUESTED: &str = "quit-requested";
/// Why there is no switch on Windows (B1-G).
pub const WINDOWS_LINE: &str = "The event service doesn't run on Windows yet.";

/// How long the watchdog waits to read the clean-stop marker again, when the app's service from an earlier run has
/// gone with no marker for it yet.
const MARKER_GRACE: Duration = Duration::from_secs(1);

/// The clean-stop marker in `events`, when there is one the app can read.
fn read_marker(events: &Path) -> Option<StopMarker> {
    read_small(&events.join(MARKER_FILE), 4096).and_then(|text| parse_marker(&text))
}

/// `<state>/events/restoring.json`: core's `backup restore` under way, `{"version":1,"pid":…,"at":"<ISO>"}`, its time
/// renewed every minute while it works.
pub const RESTORING_FILE: &str = "restoring.json";
/// How long a restore's note holds since it was last renewed: one left by a restore that never finished is not waited
/// on past this.
pub const RESTORE_FRESH: Duration = Duration::from_secs(10 * 60);
/// How far ahead of this Mac's clock a note's time may be and still hold; one further ahead is stale.
pub const RESTORE_SKEW: Duration = Duration::from_secs(2 * 60);

/// Whether the restore's note holds at `now`: version 1, its time renewed within `RESTORE_FRESH` and not beyond
/// `RESTORE_SKEW` ahead, and its process — by `alive` — still running and still the restore.
pub fn restoring_at(text: &str, now: SystemTime, alive: impl Fn(u32) -> bool) -> bool {
    #[derive(Deserialize)]
    struct Note {
        version: u64,
        pid: u32,
        at: String,
    }
    let Ok(note) = serde_json::from_str::<Note>(text) else {
        return false;
    };
    let fresh = parse_iso(&note.at).is_some_and(|at| match now.duration_since(at) {
        Ok(age) => age <= RESTORE_FRESH,
        Err(ahead) => ahead.duration() <= RESTORE_SKEW,
    });
    note.version == 1 && fresh && alive(note.pid)
}

/// Whether a command line is core's `backup restore`: `backup`, then — past any options, and the value of one that takes
/// a value — `restore`: `backup restore`, `backup --json restore`, `backup --settings restore`.
pub fn is_restore_command_line(args: &[String]) -> bool {
    const TAKES_A_VALUE: [&str; 6] = [
        "--config-dir",
        "--state-dir",
        "--data-dir",
        "--secrets-dir",
        "--downloads-dir",
        "--reason",
    ];
    args.iter().enumerate().any(|(at, word)| {
        if word != "backup" {
            return false;
        }
        let mut rest = args[at + 1..].iter();
        while let Some(next) = rest.next() {
            if next.starts_with("--") {
                if TAKES_A_VALUE.contains(&next.as_str()) {
                    rest.next();
                }
                continue;
            }
            return next == "restore";
        }
        false
    })
}

/// Whether `pid` is a restore still running: its command line says so, or — read this time it could not be — it still
/// runs as this user's, which only the note's freshness then bounds. Never the app itself, nor PIDs 0 and 1.
fn restore_alive(pid: u32, args_of: fn(u32) -> Option<Vec<String>>) -> bool {
    if pid <= 1 || pid == std::process::id() {
        return false;
    }
    match args_of(pid) {
        Some(args) => is_restore_command_line(&args),
        None => signalable(pid),
    }
}

fn restore_under_way(
    events: &Path,
    now: SystemTime,
    args_of: fn(u32) -> Option<Vec<String>>,
) -> bool {
    read_small(&events.join(RESTORING_FILE), 4096)
        .is_some_and(|text| restoring_at(&text, now, |pid| restore_alive(pid, args_of)))
}

/// `<state>/events`: the service's own folder, where its log and its marker are too.
pub fn events_dir(folders: &Folders) -> PathBuf {
    PathBuf::from(&folders.state_dir).join("events")
}

/// `<state>/events`, made owner-only where it is missing, as the service makes it.
fn ensure_events_dir(folders: &Folders) -> io::Result<PathBuf> {
    let dir = events_dir(folders);
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(&dir)?;
    Ok(dir)
}

/// The last `lines` lines of the log, as plain text: from its last 64 KiB, with control characters replaced.
pub fn log_tail(path: &Path, lines: usize) -> Vec<String> {
    const READ: u64 = 64 * 1024;
    let Ok(mut file) = File::open(path) else {
        return Vec::new();
    };
    let start = file
        .metadata()
        .map(|metadata| metadata.len().saturating_sub(READ))
        .unwrap_or(0);
    let mut bytes = Vec::new();
    if file.seek(SeekFrom::Start(start)).is_err()
        || file.take(READ).read_to_end(&mut bytes).is_err()
    {
        return Vec::new();
    }
    let text = String::from_utf8_lossy(&bytes);
    let mut all: Vec<&str> = text.split('\n').collect();
    if start > 0 && !all.is_empty() {
        all.remove(0);
    }
    let kept: Vec<String> = all
        .into_iter()
        .map(|line| {
            line.trim_end_matches('\r')
                .chars()
                .map(|c| {
                    if c.is_control() && c != '\t' {
                        '\u{FFFD}'
                    } else {
                        c
                    }
                })
                .collect::<String>()
        })
        .filter(|line| !line.trim().is_empty())
        .collect();
    kept[kept.len().saturating_sub(lines)..].to_vec()
}

/// Where the service stands by its lock file, for when `status` gave no answer: held, with the process the app knows of
/// alive, it runs; gone, with that process gone too, it does not; anything else — a process still coming up before it
/// takes its lock, a lock left by one no longer known — stays unknown. Nothing is opened or locked: the file is only
/// looked at.
fn owner_by_lock(events: &Path, alive: bool) -> Owner {
    match (lock_held(events), alive) {
        (true, true) => Owner::Running,
        (false, false) => Owner::NotRunning,
        _ => Owner::Unknown,
    }
}

/// Whether the owner lock is there: the service holds it while it runs, and removes it as it stops, after its control
/// socket has closed. Only looked at, never opened.
fn lock_held(events: &Path) -> bool {
    fs::symlink_metadata(events.join(LOCK_FILE)).is_ok()
}

/// What `status` says of the owner: asked of the running service over its control socket, and of the events CLI only
/// when the service cannot answer there — not running, not of a release the direct reads were checked against, or not
/// this user's (`direct_reads::run`). The reply is the one the CLI prints, so the owner reads the same either way; but the
/// CLI is a Node process the watchdog started every 15 seconds, the window shown or not, which took 0.15 to 0.42 seconds
/// of CPU each on the owner's Mac (2026-11-16), and the socket's answer starts nothing.
pub(crate) fn status_owner(ctx: &RunContext) -> Owner {
    owner_of(&direct_reads::run(&Call::EventsStatus {}, ctx))
}

/// What `status` said, read: `owner` is `running` or `not-running`; anything else is unknown.
fn owner_of(result: &CliResult) -> Owner {
    let CliResult::Ok { data, .. } = result else {
        return Owner::Unknown;
    };
    match data.get("owner").and_then(|owner| owner.as_str()) {
        Some("running") => Owner::Running,
        Some("not-running") => Owner::NotRunning,
        _ => Owner::Unknown,
    }
}

fn exit_of(status: ExitStatus) -> ChildExit {
    if let Some(code) = status.code() {
        return ChildExit::Code(code);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::ExitStatusExt;
        if let Some(signal) = status.signal() {
            return ChildExit::Signal(signal);
        }
    }
    ChildExit::Code(-1)
}

/// Starts `<data>/launch/events-daemon run` with the pins, detached (plan, Global Constraints):
/// - in a process group of its own, so it outlives the app and a terminal's signals never reach it;
/// - stdin closed, stdout and stderr appended to `<state>/events/service.log`;
/// - the environment every call gets (`runner::command_for`), and its launcher checked as every call's is (DA16).
///
/// No shell, never `npx`, and never on Windows.
pub fn spawn_service(ctx: &RunContext) -> Result<Child, AppError> {
    if ctx.platform == Platform::Windows || cfg!(windows) {
        return Err(AppError::refused(WINDOWS_LINE));
    }
    let launcher =
        find_launcher(&ctx.folders, ctx.platform, Product::EventsDaemon).ok_or_else(|| {
            AppError::not_installed(format!(
                "there is no events-daemon launcher at {}",
                launcher_path(&ctx.folders, ctx.platform, Product::EventsDaemon)
            ))
        })?;
    check_launcher(&launcher, ctx.platform)?;
    let program = program_for(&launcher, ctx.platform, ctx.node.as_deref())?;
    let log_failed = |error: io::Error| {
        AppError::io(format!(
            "the event service's log in {} could not be opened: {error}",
            events_dir(&ctx.folders).display()
        ))
    };
    let events = ensure_events_dir(&ctx.folders).map_err(log_failed)?;
    let log = open_log(&events.join(LOG_FILE)).map_err(log_failed)?;
    let errors = log.try_clone().map_err(log_failed)?;
    let mut command = command_for(&service_run(), &program, &ctx.folders, false);
    command
        .stdin(Stdio::null())
        .stdout(Stdio::from(log))
        .stderr(Stdio::from(errors));
    detach(&mut command);
    command.spawn().map_err(|error| {
        AppError::io(format!(
            "the events-daemon launcher could not be started: {error}"
        ))
    })
}

#[cfg(unix)]
fn detach(command: &mut Command) {
    use std::os::unix::process::CommandExt;
    command.process_group(0);
}

#[cfg(not(unix))]
fn detach(_command: &mut Command) {}

/// What the person asked for that the watchdog has yet to do (0.27.1). A command only records it, under the lock, and
/// wakes the watchdog, so none of them waits for the events CLI: the watchdog's next look does the work.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum Requested {
    #[default]
    Nothing,
    /// The switch on, the first-start question's Start, Try again: start the service, or adopt the one running.
    Start,
    /// Restart to use it (D5): stop whatever runs, then start the version installed now.
    Restart,
    /// The switch off, or Not now: stop whatever runs.
    Stop,
}

/// What a command asks of the supervisor: recorded at once (`Supervisor::request`), and done by the watchdog.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Request {
    /// `set_event_service`: the switch.
    Switch(bool),
    /// `event_service_retry`: Try again.
    Retry,
    /// `restart_event_service`: Restart to use it.
    Restart,
    /// `answer_first_start`: Start, or Not now.
    FirstStart(bool),
}

impl Request {
    /// Whether it asks for the service to stop: the switch off, or Not now.
    pub fn stops(self) -> bool {
        matches!(self, Request::Switch(false) | Request::FirstStart(false))
    }
}

/// The supervisor: the record, the app's own child, and what the window is told. `decide` chooses; this does it.
pub struct Supervisor {
    record: ServiceRecord,
    /// Where the record is kept; none keeps it in memory only.
    record_dir: Option<PathBuf>,
    platform: Platform,
    /// The service the app started in this run: its exit is known, since it is the app's child.
    child: Option<Child>,
    started: Option<Instant>,
    /// When a restart is due, while it waits (1 s, 5 s, then 30 s).
    restart_due: Option<SystemTime>,
    /// Set while a start is a restart, so it is counted.
    restarting: bool,
    restarts: u32,
    last_restart_at: Option<String>,
    stopped_from_outside_at: Option<String>,
    first_start_question: bool,
    /// What `status` last said, and the version installed then.
    owner: Owner,
    installed_version: Option<String>,
    full_disk_access: String,
    /// Set, under the supervisor's lock, once the app is quitting: from then on nothing is started.
    quitting: bool,
    /// What the person asked for, which the watchdog's next look does.
    requested: Requested,
    /// Set from Quit's Stop it until its stop is done, so the window says it is stopping.
    stopping_for_quit: bool,
    /// Set when the switch was turned off while the service was shown running or starting: said to be stopping, not
    /// stopped, until the watchdog has stopped it.
    stopping_shown: bool,
    /// Set, by the window's thread, the moment Quit is pressed (`on_quit`): from then on nothing is started, unless the
    /// person answers Keep running (`start_before_quit`).
    quit_pressed: Arc<AtomicBool>,
    /// How a process's command line is read: `process_args`, or a test's stand-in for a Mac too busy to answer.
    args_of: fn(u32) -> Option<Vec<String>>,
    /// The recorded PID whose command line could not be read at the last look, kept as the service the record knows
    /// of because it still ran and `status` or the owner lock said the service runs. Never adopted over, nor taken for
    /// gone; read again at every look. Never signalled: the app sends the service no signal at all.
    kept_unread: Option<u32>,
    /// Set when the service was asked to stop, twice, and still ran (the owner, 2026-11-28): the window says it did not
    /// stop, and the watchdog asks nothing more by itself until the person tries again, or it goes.
    did_not_stop: bool,
    /// How long each ask of a stop is waited for: `STOP_WAIT`, unless a test says otherwise.
    stop_wait: Duration,
}

impl Supervisor {
    pub fn new(record: ServiceRecord, record_dir: Option<PathBuf>, platform: Platform) -> Self {
        // The switch turned off before the app last quit, with the service it knew of not yet stopped and forgotten:
        // the first look finishes that stop. The switch's off is the only way the record keeps a service while off.
        let requested = if !record.wanted && record.started_at.is_some() {
            Requested::Stop
        } else {
            Requested::Nothing
        };
        Supervisor {
            record,
            record_dir,
            platform,
            child: None,
            started: None,
            restart_due: None,
            restarting: false,
            restarts: 0,
            last_restart_at: None,
            stopped_from_outside_at: None,
            first_start_question: false,
            owner: Owner::Unknown,
            installed_version: None,
            full_disk_access: FULL_DISK_ACCESS_NOT_NEEDED.into(),
            quitting: false,
            requested,
            stopping_for_quit: false,
            stopping_shown: false,
            quit_pressed: Arc::new(AtomicBool::new(false)),
            args_of: process_args,
            kept_unread: None,
            did_not_stop: false,
            stop_wait: STOP_WAIT,
        }
    }

    pub fn record(&self) -> &ServiceRecord {
        &self.record
    }

    /// The supervisor, told by `quit_pressed` when Quit is pressed, which the app sets without waiting for it.
    pub fn sharing_quit(self, quit_pressed: Arc<AtomicBool>) -> Self {
        Supervisor {
            quit_pressed,
            ..self
        }
    }

    /// The supervisor, waiting `stop_wait` after each ask of a stop: a test's, so one that does not stop is seen soon.
    #[cfg(test)]
    pub fn with_stop_wait(self, stop_wait: Duration) -> Self {
        Supervisor { stop_wait, ..self }
    }

    fn save(&self) {
        if let Some(dir) = &self.record_dir {
            let _ = save_record(dir, &self.record);
        }
    }

    /// A line of the app's own in the service's log, so the tail shown on giving up says what the app did.
    fn note(&self, ctx: &RunContext, now: SystemTime, line: &str) {
        if let Ok(events) = ensure_events_dir(&ctx.folders) {
            let _ = append_capped(
                &events.join(LOG_FILE),
                format!("[{}] {line}\n", iso(now)).as_bytes(),
                LOG_CAP,
            );
        }
    }

    /// Keeps the log within its cap, for what the service wrote since.
    fn trim_log(&self, ctx: &RunContext) {
        let log = events_dir(&ctx.folders).join(LOG_FILE);
        if fs::symlink_metadata(&log).is_ok_and(|metadata| metadata.is_file()) {
            let _ = append_capped(&log, &[], LOG_CAP);
        }
    }

    /// What became of the process the record names: the app's child is asked; a PID from an earlier run is read, and
    /// one whose command line cannot be read is still the service while the last look kept it (`kept_unread`).
    fn process(&mut self) -> Process {
        if let Some(process) = self.child_process() {
            return process;
        }
        recorded_process(self.read_pid(), self.kept_unread)
    }

    /// How the app's own child stands, when there is one: its exit is known.
    fn child_process(&mut self) -> Option<Process> {
        let child = self.child.as_mut()?;
        Some(match child.try_wait() {
            Ok(None) => Process::Alive,
            Ok(Some(status)) => Process::Exited(exit_of(status)),
            Err(_) => Process::Gone,
        })
    }

    /// The recorded PID, and what it is now, when the record names one.
    fn read_pid(&self) -> Option<(u32, Pid)> {
        self.record.pid.map(|pid| (pid, pid_is(pid, self.args_of)))
    }

    /// A look's process: the app's child, or the recorded PID read once, before `status` is asked, as it always was — a
    /// service that ends between the two is seen alive and not answering, which waits, never as gone while `status`
    /// still says it runs. A recorded PID that still runs but whose command line cannot be read is kept as the service
    /// the record knows of while `status` says the service runs, or its owner lock is there (Review Focus 3 kept: a PID
    /// whose command line is read and is another program's is never the service). The owner is `status`'s, or, with no
    /// answer, the lock's, beside that process.
    fn look_at_process(&mut self, ctx: &RunContext, now: SystemTime) -> (Process, Owner) {
        let child = self.child_process();
        let seen = if child.is_some() {
            None
        } else {
            self.read_pid()
        };
        let asked = status_owner(ctx);
        let events = events_dir(&ctx.folders);
        let kept = match seen {
            Some((pid, Pid::Unread)) if asked == Owner::Running || lock_held(&events) => Some(pid),
            _ => None,
        };
        if let Some(pid) = kept.filter(|pid| Some(*pid) != self.kept_unread) {
            let whose = if self.record.started_by_app {
                "the service it started"
            } else {
                "the service it watches"
            };
            self.note(
                ctx,
                now,
                &format!(
                    "Agent Comms could not read what process {pid} runs; it still runs and the event service is up, so Agent Comms keeps it as {whose}."
                ),
            );
        }
        self.kept_unread = kept;
        let process = child.unwrap_or_else(|| recorded_process(seen, kept));
        self.owner = match asked {
            Owner::Unknown => owner_by_lock(&events, process == Process::Alive),
            known => known,
        };
        (process, self.owner)
    }

    fn owner_now(&mut self, ctx: &RunContext) -> Owner {
        let asked = status_owner(ctx);
        // A `status` that gave no answer — the events CLI is a Node process, and on a busy Mac it can take longer than a
        // call's time (owner feedback 2026-10-30: "Starting…" stayed while the service had started) — is read from what
        // the service leaves on disk instead: its lock file, which it holds while it runs and removes as it stops, beside
        // the process the app knows of.
        self.owner = match asked {
            Owner::Unknown => {
                let alive = self.process() == Process::Alive;
                owner_by_lock(&events_dir(&ctx.folders), alive)
            }
            known => known,
        };
        self.owner
    }

    /// What the watchdog sees: the process, the events CLI's `status`, the marker, whether the database exists, and the
    /// launcher and its version. Nothing in the event database is opened.
    ///
    /// The service writes its marker after its control socket closes, so `status` can say it is not running while its
    /// process still is (Task 1). A recorded PID that is still `events-daemon run` is therefore alive, whatever
    /// `status` says, and `decide` waits for it. Once it is gone, or the app's child has exited 0, or an adopted
    /// service whose PID was not found no longer runs, with no marker for it yet, the marker is read once more, after
    /// `MARKER_GRACE`, before it can count as a crash.
    fn observe(&mut self, ctx: &RunContext, now: SystemTime) -> Observation {
        let (process, owner) = self.look_at_process(ctx, now);
        let events = events_dir(&ctx.folders);
        let installed_version = installed_version(&ctx.folders, ctx.platform);
        self.installed_version = installed_version.clone();
        let mut marker = read_marker(&events);
        let ended = match process {
            Process::Gone | Process::Exited(ChildExit::Code(0)) => true,
            Process::NoneRecorded => adopted(&self.record) && owner == Owner::NotRunning,
            Process::Alive | Process::Exited(_) => false,
        };
        if ended && self.record.started_at.is_some() && !marked(&self.record, marker.as_ref()) {
            thread::sleep(MARKER_GRACE);
            marker = read_marker(&events);
        }
        Observation {
            owner,
            process,
            marker,
            database_exists: fs::symlink_metadata(events.join(DATABASE_FILE)).is_ok(),
            installed: find_launcher(&ctx.folders, ctx.platform, Product::EventsDaemon).is_some(),
            installed_version,
            restoring: restore_under_way(&events, now, self.args_of),
        }
    }

    /// One look: what the person asked for, when they asked for something since the last look; otherwise observe,
    /// decide, apply. While a restart waits, nothing is asked until it is due.
    pub fn tick(&mut self, ctx: &RunContext, now: SystemTime) {
        if self.platform == Platform::Windows || self.quitting {
            return;
        }
        self.trim_log(ctx);
        match std::mem::take(&mut self.requested) {
            Requested::Start => self.start_as_asked(ctx, now),
            Requested::Restart => self.restart_as_asked(ctx, now),
            Requested::Stop => self.stop_as_asked(ctx),
            Requested::Nothing => self.look(ctx, now),
        }
    }

    /// Observe, decide, apply.
    fn look(&mut self, ctx: &RunContext, now: SystemTime) {
        if let Some(due) = self.restart_due {
            if now < due {
                return;
            }
            self.restart_due = None;
            self.restarting = true;
        }
        let observed = self.observe(ctx, now);
        // Said not to have stopped until it is no longer known to run.
        if self.did_not_stop
            && observed.owner == Owner::NotRunning
            && observed.process != Process::Alive
        {
            self.did_not_stop = false;
        }
        let action = match decide(&self.record, &observed, now) {
            // A stop that did not take is not asked again at every look: the person's Try again asks (the owner,
            // 2026-11-28).
            Action::RestartForVersion if self.did_not_stop => Action::Nothing,
            action => action,
        };
        self.apply(ctx, action, &observed, now);
        self.restarting = false;
    }

    /// Does what `decide` chose. Every choice that changes what runs, or the switch, is a line in the service's log,
    /// saying what the app saw — the service it knew of, how it ended, the clean-stop marker — and what it did, so the
    /// tail shown on giving up, or read later, says why.
    fn apply(&mut self, ctx: &RunContext, action: Action, observed: &Observation, now: SystemTime) {
        match action {
            Action::Nothing => {
                // Off, with a process of the app's that has since gone: forgotten.
                if !self.record.wanted
                    && matches!(observed.process, Process::Exited(_) | Process::Gone)
                {
                    self.child = None;
                    self.record = forget(&self.record);
                    self.save();
                }
            }
            Action::AskFirstStart => self.first_start_question = true,
            Action::Start => self.start(ctx, observed, now),
            Action::StartAfterRestore => {
                self.note(
                    ctx,
                    now,
                    &format!(
                        "The event service{} was stopped for a restore ({}); Agent Comms starts it again.",
                        which(&self.record),
                        marker_words(observed.marker.as_ref())
                    ),
                );
                self.child = None;
                self.record = recorded(&self.record, action, now);
                self.start(ctx, observed, now);
            }
            Action::RestartForVersion => {
                self.note(
                    ctx,
                    now,
                    &format!(
                        "Agent Comms restarts the event service on {}.",
                        observed
                            .installed_version
                            .as_deref()
                            .unwrap_or("the version installed")
                    ),
                );
                // Started over only once the old one has let go of the database; otherwise its PID stays recorded,
                // and the next look tries again.
                if self.stop(ctx) {
                    self.record = forget(&self.record);
                    self.restarting = true;
                    self.start(ctx, observed, now);
                }
            }
            Action::Restart { after } => {
                self.note(
                    ctx,
                    now,
                    &format!(
                        "The event service{} stopped {} ({}); Agent Comms starts it again in {} s.",
                        which(&self.record),
                        how(&self.record, observed),
                        marker_words(observed.marker.as_ref()),
                        after.as_secs()
                    ),
                );
                self.child = None;
                self.record = recorded(&self.record, action, now);
                self.restart_due = Some(now + after);
                self.save();
            }
            Action::GiveUp => {
                self.note(
                    ctx,
                    now,
                    &format!(
                        "The event service{} stopped {} ({}). It stopped 5 times in 10 minutes, so Agent Comms stopped restarting it.",
                        which(&self.record),
                        how(&self.record, observed),
                        marker_words(observed.marker.as_ref())
                    ),
                );
                self.child = None;
                self.record = recorded(&self.record, action, now);
                self.save();
            }
            Action::Adopt => {
                let own = self.child.take().map(|child| child.id());
                let before = match (self.record.pid, observed.process) {
                    (Some(pid), Process::Exited(_)) => format!(
                        "; the one it started (process {pid}) stopped {}",
                        how(&self.record, observed)
                    ),
                    (Some(pid), _) => format!(
                        "; the one it knew of (process {pid}) is no longer the event service"
                    ),
                    (None, _) => String::new(),
                };
                self.record = recorded(&self.record, action, now);
                if let Some((pid, version)) = find_adopted(&ctx.folders, own) {
                    self.record.pid = Some(pid);
                    self.record.version = version;
                }
                let found = match self.record.pid {
                    Some(pid) => format!(" (process {pid})"),
                    None => String::new(),
                };
                self.note(
                    ctx,
                    now,
                    &format!(
                        "Agent Comms found the event service running{found} and watches it{before}."
                    ),
                );
                self.save();
            }
            Action::MarkStoppedFromOutside => {
                let at = observed
                    .marker
                    .as_ref()
                    .filter(|marker| marked(&self.record, Some(marker)))
                    .map(|marker| marker.at.clone())
                    .unwrap_or_else(|| iso(now));
                self.note(
                    ctx,
                    now,
                    &format!(
                        "The event service{} was stopped by request ({}), so Agent Comms turned its switch off.",
                        which(&self.record),
                        marker_words(observed.marker.as_ref())
                    ),
                );
                self.child = None;
                self.record = recorded(&self.record, action, now);
                self.stopped_from_outside_at = Some(at);
                self.save();
            }
        }
    }

    /// Starts the service, and records it as the app's: its PID, when, and the version installed. A start that fails
    /// is a failed start: counted, and tried again after the waits a crash gets.
    fn start(&mut self, ctx: &RunContext, observed: &Observation, now: SystemTime) {
        let restart = std::mem::take(&mut self.restarting);
        if self.quitting {
            return;
        }
        self.first_start_question = false;
        // Quit was pressed: nothing is started over it. The start waits, and counts as the app's service, so the quit
        // question asks about it, and Keep running makes it (`start_before_quit`).
        if self.quit_pressed.load(Ordering::SeqCst) {
            self.requested = Requested::Start;
            return;
        }
        match spawn_service(ctx) {
            Ok(child) => {
                let pid = child.id();
                self.record = ServiceRecord {
                    pid: Some(pid),
                    started_at: Some(iso(now)),
                    version: observed.installed_version.clone(),
                    started_by_app: true,
                    first_start_answered: true,
                    ..self.record.clone()
                };
                self.child = Some(child);
                self.started = Some(Instant::now());
                if restart {
                    self.restarts += 1;
                    self.last_restart_at = Some(iso(now));
                }
                self.note(
                    ctx,
                    now,
                    &format!("Agent Comms started the event service (process {pid})."),
                );
            }
            Err(error) => {
                self.note(
                    ctx,
                    now,
                    &format!(
                        "Agent Comms could not start the event service: {}",
                        error.message
                    ),
                );
                // A failed start waits as a crash does, 1 s, 5 s, then 30 s, until the fifth gives up.
                let next = crashed(&self.record, now);
                self.record = ServiceRecord {
                    recent_failures: with_failure(&self.record, now),
                    ..forget(&self.record)
                };
                match next {
                    Action::Restart { after } => self.restart_due = Some(now + after),
                    _ => self.note(
                        ctx,
                        now,
                        "It could not start 5 times in 10 minutes, so Agent Comms stopped trying.",
                    ),
                }
            }
        }
        self.save();
    }

    /// Stops the running service through the events CLI's `stop`, its control connection, and waits for it to go: asked
    /// once, and once more when it has not gone within the wait. Never a signal (the owner, 2026-11-28): the app sends the
    /// service none, whatever its PID. One still running after the second wait is said not to have stopped
    /// (`did_not_stop`), with a line in the log, and stays the service the record knows of. Whether it went.
    fn stop(&mut self, ctx: &RunContext) -> bool {
        self.did_not_stop = false;
        let asked_at = SystemTime::now();
        let mut gone = false;
        for _ in 0..STOP_ASKS {
            // Waited for even when the ask was refused: a service still starting has no control connection yet, and one
            // letting go has closed it already.
            let _ = run(&Call::EventsStop {}, ctx);
            gone = self.wait_gone(ctx, self.stop_wait, asked_at);
            if gone {
                break;
            }
        }
        if gone {
            if let Some(mut child) = self.child.take() {
                let _ = child.try_wait();
            }
        }
        let owner = self.owner_now(ctx);
        if !gone && (owner == Owner::Running || self.process() == Process::Alive) {
            self.did_not_stop = true;
            self.note(
                ctx,
                SystemTime::now(),
                &format!(
                    "The event service{} did not stop when Agent Comms asked it twice. Agent Comms sends it no signal.",
                    which(&self.record)
                ),
            );
        }
        gone
    }

    /// Waits, at most `limit`, for the service to let go of the database: the app's own process to end; an adopted
    /// one's PID to go, when it is known, or else `status` to say it no longer runs and its marker, newer than the stop
    /// request at `asked_at`, to be there. Its socket closes before it lets go and writes its marker (Task 1), so `status`
    /// alone says it has gone too soon.
    fn wait_gone(&mut self, ctx: &RunContext, limit: Duration, asked_at: SystemTime) -> bool {
        let deadline = Instant::now() + limit;
        loop {
            let gone = match self.process() {
                Process::Alive => false,
                Process::NoneRecorded => {
                    self.owner_now(ctx) != Owner::Running && self.marked_since(ctx, asked_at)
                }
                Process::Exited(_) | Process::Gone => true,
            };
            if gone {
                return true;
            }
            if Instant::now() >= deadline {
                return false;
            }
            thread::sleep(Duration::from_millis(200));
        }
    }

    /// Whether a clean-stop marker newer than `asked_at` is there: for the recorded PID, or any when there is none.
    fn marked_since(&self, ctx: &RunContext, asked_at: SystemTime) -> bool {
        let since = parse_iso(&iso(asked_at)).unwrap_or(asked_at);
        read_marker(&events_dir(&ctx.folders)).is_some_and(|marker| {
            self.record.pid.is_none_or(|pid| marker.pid == pid)
                && parse_iso(&marker.at).is_some_and(|at| at >= since)
        })
    }

    /// How long the watchdog sleeps: until a restart is due, a little while a start is not answering yet, else 15 s.
    pub fn next_wait(&mut self, now: SystemTime) -> Duration {
        if let Some(due) = self.restart_due {
            return due
                .duration_since(now)
                .unwrap_or(Duration::ZERO)
                .min(WATCH_EVERY);
        }
        let starting = self.owner != Owner::Running
            && self.started.is_some_and(|at| at.elapsed() < SOON_FOR)
            && self.process() == Process::Alive;
        if starting {
            SOON
        } else {
            WATCH_EVERY
        }
    }

    /// Whether a service the app started runs: what the quit question is asked about (P3).
    pub fn app_service_running(&mut self) -> bool {
        self.record.started_by_app && self.process() == Process::Alive
    }

    /// Whether a start the person asked for, or one Quit held back, waits to be made: a Restart to use it too.
    pub fn start_pending(&self) -> bool {
        matches!(self.requested, Requested::Start | Requested::Restart)
    }

    /// What the quit question is about: a service the app started runs, or one it is about to start. A start that
    /// waits counts, so Quit never quits past a service the watchdog may start a moment later.
    pub fn asks_at_quit(&mut self) -> bool {
        self.app_service_running() || self.start_pending()
    }

    /// Keep running, answered while a start waits: it is made now, before the app quits, so the answer holds. The one
    /// start after Quit was pressed.
    pub fn start_before_quit(&mut self, ctx: &RunContext, now: SystemTime) {
        if !self.start_pending() || self.quitting {
            return;
        }
        let held = self.quit_pressed.swap(false, Ordering::SeqCst);
        self.tick(ctx, now);
        self.quit_pressed.store(held, Ordering::SeqCst);
        // Quit still holds: a start that could not be made now is left for the next run, the switch on.
        if self.start_pending() {
            self.requested = Requested::Nothing;
        }
    }

    /// Where the service stands, from what the supervisor knows, with `process` what became of the one it knows of.
    fn status_of(&self, process: Process) -> EventServiceStatus {
        let known_to_run = self.owner == Owner::Running || process == Process::Alive;
        match self.requested {
            // Quit's Stop it, under way: stopping until it has stopped.
            _ if self.stopping_for_quit => EventServiceStatus::Stopping,
            // Restart to use it: starting from the press until the new one answers.
            Requested::Restart => EventServiceStatus::Starting,
            // The switch off: stopping, never running, until the watchdog has stopped what runs; stopped at once when
            // nothing is known to run, or to be starting.
            Requested::Stop if self.stopping_shown || known_to_run => EventServiceStatus::Stopping,
            Requested::Stop => EventServiceStatus::Stopped,
            _ if self.owner == Owner::Running => EventServiceStatus::Running,
            // A start asked for: starting from the press until it answers, or its start fails and waits, or gives up.
            Requested::Start => EventServiceStatus::Starting,
            Requested::Nothing if process == Process::Alive || self.restart_due.is_some() => {
                EventServiceStatus::Starting
            }
            Requested::Nothing if self.record.wanted && given_up(&self.record) => {
                EventServiceStatus::GaveUp
            }
            Requested::Nothing => EventServiceStatus::Stopped,
        }
    }

    /// The state the window is shown.
    pub fn state(&mut self, ctx: &RunContext) -> EventServiceState {
        if self.platform == Platform::Windows {
            return unavailable();
        }
        let process = self.process();
        let status = self.status_of(process);
        let running = status == EventServiceStatus::Running;
        let ours = self.record.started_by_app && process == Process::Alive;
        let known = self.record.started_at.is_some();
        EventServiceState {
            available: true,
            wanted: self.record.wanted,
            status,
            started_by: running.then(|| if ours { "app" } else { "terminal" }.to_string()),
            since: running.then(|| self.record.started_at.clone()).flatten(),
            version: running.then(|| self.record.version.clone()).flatten(),
            newer_version: (running
                && known
                && differs(
                    self.record.version.as_deref(),
                    self.installed_version.as_deref(),
                ))
            .then(|| self.installed_version.clone())
            .flatten(),
            restarts: self.restarts,
            last_restart_at: self.last_restart_at.clone(),
            stopped_from_outside_at: self.stopped_from_outside_at.clone(),
            log_tail: if status == EventServiceStatus::GaveUp {
                log_tail(&events_dir(&ctx.folders).join(LOG_FILE), LOG_TAIL_LINES)
            } else {
                Vec::new()
            },
            first_start_question: self.first_start_question,
            full_disk_access: self.full_disk_access.clone(),
            did_not_stop: self.did_not_stop
                && (self.owner == Owner::Running || process == Process::Alive),
        }
    }

    /// The switch (D2), as the person sets it: recorded and kept at once, and left to the watchdog's next look, which
    /// the command wakes (0.27.1). On: wanted, with its failures cleared and a stop from outside forgotten, and
    /// starting from now until the watchdog has started the service, or adopted one running. Off: whatever runs is
    /// stopped at that look. Either is the first-start question's answer. Nothing here runs the events CLI or starts
    /// or stops a process, so the window never waits for one.
    pub fn set_wanted(&mut self, on: bool) {
        let process = self.process();
        let shown = self.status_of(process);
        self.stopping_shown = !on
            && matches!(
                shown,
                EventServiceStatus::Running
                    | EventServiceStatus::Starting
                    | EventServiceStatus::Stopping
            );
        self.restart_due = None;
        self.restarting = false;
        self.first_start_question = false;
        self.did_not_stop = false;
        self.record.first_start_answered = true;
        self.record.wanted = on;
        if on {
            self.record.recent_failures.clear();
            self.stopped_from_outside_at = None;
            self.requested = Requested::Start;
        } else {
            self.requested = Requested::Stop;
        }
        self.save();
    }

    /// Try again, after giving up: the switch on again, with the failures forgotten.
    pub fn retry(&mut self) {
        self.set_wanted(true);
    }

    /// Restart to use it (D5), recorded as the switch is: wanted, with its failures cleared, and starting from now
    /// until the watchdog's next look has stopped whatever runs and started the version installed now.
    pub fn restart(&mut self) {
        self.stopping_shown = false;
        self.restart_due = None;
        self.restarting = false;
        self.first_start_question = false;
        self.did_not_stop = false;
        self.record.wanted = true;
        self.record.first_start_answered = true;
        self.record.recent_failures.clear();
        self.requested = Requested::Restart;
        self.save();
    }

    /// The first-start question's answer (P1): Start starts it, Not now leaves the switch off.
    pub fn answer_first_start(&mut self, start: bool) {
        self.set_wanted(start);
    }

    /// A command's request, recorded.
    pub fn request(&mut self, request: Request) {
        match request {
            Request::Switch(on) => self.set_wanted(on),
            Request::Retry => self.retry(),
            Request::Restart => self.restart(),
            Request::FirstStart(start) => self.answer_first_start(start),
        }
    }

    /// Whether the switch was turned off and the watchdog has yet to stop what runs: Quit then stops it first.
    pub fn stop_pending(&self) -> bool {
        self.requested == Requested::Stop
    }

    /// The start the person asked for: a service the app knew of that is no longer there is forgotten, so it starts
    /// one, or adopts one running — also after an adopted one went, or a stop from outside (D4).
    fn start_as_asked(&mut self, ctx: &RunContext, now: SystemTime) {
        let mut observed = self.observe(ctx, now);
        if observed.owner != Owner::Running && observed.process != Process::Alive {
            self.child = None;
            self.record = forget(&self.record);
            observed.process = Process::NoneRecorded;
        }
        let action = decide(&self.record, &observed, now);
        self.apply(ctx, action, &observed, now);
        self.save();
    }

    /// The switch's off: whatever runs is stopped through the events CLI's `stop`, and forgotten, and the log says so.
    /// One that did not stop is kept, said not to have stopped, with the switch off: the person's Try again asks again,
    /// and so does the app's next run (`Supervisor::new`).
    fn stop_as_asked(&mut self, ctx: &RunContext) {
        let now = SystemTime::now();
        let observed = self.observe(ctx, now);
        if observed.owner == Owner::Running || observed.process == Process::Alive {
            self.note(
                ctx,
                now,
                &format!(
                    "The event service's switch was turned off, so Agent Comms stops the event service{}.",
                    which(&self.record)
                ),
            );
            self.stop(ctx);
        }
        self.stopping_shown = false;
        if self.did_not_stop {
            self.save();
            return;
        }
        self.child = None;
        self.record = forget(&self.record);
        self.save();
    }

    /// Restart to use it (D5): whatever runs is stopped, and once it has let go of the database (`wait_gone`) the app
    /// starts the version installed now, as its own.
    fn restart_as_asked(&mut self, ctx: &RunContext, now: SystemTime) {
        let observed = self.observe(ctx, now);
        let running = observed.owner == Owner::Running || observed.process == Process::Alive;
        if running && !self.stop(ctx) {
            // Still holding the database: nothing is started over it, which it would refuse, as a crash. The watchdog
            // looks again.
            self.save();
            return;
        }
        self.child = None;
        self.record = forget(&self.record);
        self.restarting = true;
        let observed = self.observe(ctx, now);
        let action = decide(&self.record, &observed, now);
        self.apply(ctx, action, &observed, now);
        self.restarting = false;
        self.save();
    }

    /// Keeps the quit question's answer, for Remember my answer.
    pub fn remember_quit(&mut self, answer: QuitAnswer) {
        self.record.quit_answer = Some(answer);
        self.save();
    }

    /// The app is quitting: from now on nothing is started, so a tick that was waiting for the lock cannot start a
    /// detached service as the app exits. Set before any stop for quitting.
    pub fn begin_quit(&mut self) {
        self.quitting = true;
        self.restart_due = None;
    }

    /// The app is quitting, and stops the service first (`stop_for_quit`): from now on nothing is started, and while
    /// there is something to stop the window is told it is stopping. Published before the stop, which takes seconds.
    pub fn begin_stop_for_quit(&mut self) {
        self.begin_quit();
        self.stopping_for_quit = self.requested == Requested::Stop || self.app_service_running();
    }

    /// Quit's Stop it: a service the app started is stopped, and forgotten, so its clean stop is not one from outside.
    /// The switch stays on, so the app starts it again when it next runs (D2): it stops for this run only. A stop the
    /// switch asked for that the watchdog has yet to do is done instead: whatever runs is stopped, as the switch's off
    /// stops it.
    pub fn stop_for_quit(&mut self, ctx: &RunContext) {
        self.begin_stop_for_quit();
        if std::mem::take(&mut self.requested) == Requested::Stop {
            self.stop_as_asked(ctx);
        } else if self.app_service_running() {
            self.note(
                ctx,
                SystemTime::now(),
                &format!(
                    "Agent Comms stops the event service{} as it quits, as asked; it starts it again when it next opens.",
                    which(&self.record)
                ),
            );
            // One that did not stop stays known, so the next run finds the service it started.
            if self.stop(ctx) || !self.did_not_stop {
                self.record = forget(&self.record);
            }
            self.save();
        }
        self.stopping_for_quit = false;
    }
}

/// What a recorded PID, read as `seen`, is: alive while it is `events-daemon run`, or while it still runs, its command
/// line unread, as the PID `kept`; otherwise gone.
fn recorded_process(seen: Option<(u32, Pid)>, kept: Option<u32>) -> Process {
    match seen {
        None => Process::NoneRecorded,
        Some((_, Pid::Service)) => Process::Alive,
        Some((pid, Pid::Unread)) if kept == Some(pid) => Process::Alive,
        Some(_) => Process::Gone,
    }
}

/// How a service ended, for the log: the child's exit, or what its marker says; with neither, no clean stop.
fn how(record: &ServiceRecord, observed: &Observation) -> String {
    match observed.process {
        Process::Exited(ChildExit::Code(code)) => format!("with exit code {code}"),
        Process::Exited(ChildExit::Signal(signal)) => format!("on signal {signal}"),
        _ => match observed.marker.as_ref() {
            Some(marker) if marked(record, Some(marker)) && marker.reason == StopReason::Signal => {
                "after a signal".into()
            }
            _ => "without a clean stop".into(),
        },
    }
}

/// Which service the record knew of, for the log: its PID when known, and whether the app started it or found it
/// running.
fn which(record: &ServiceRecord) -> String {
    let whose = if record.started_by_app {
        "which Agent Comms started"
    } else {
        "which Agent Comms found running"
    };
    match record.pid {
        Some(pid) => format!(" (process {pid}, {whose})"),
        None if record.started_at.is_some() => format!(" ({whose})"),
        None => String::new(),
    }
}

/// The clean-stop marker the watchdog read, for the log: its reason, PID and time, or that there was none.
fn marker_words(marker: Option<&StopMarker>) -> String {
    match marker {
        Some(marker) => format!(
            "stop marker: {}, process {}, at {}",
            match marker.reason {
                StopReason::Request => "request",
                StopReason::Signal => "signal",
                StopReason::Restore => "restore",
            },
            marker.pid,
            marker.at
        ),
        None => "no stop marker".into(),
    }
}

/// The state on Windows, where the service does not run (B1-G).
pub fn unavailable() -> EventServiceState {
    EventServiceState {
        available: false,
        wanted: false,
        status: EventServiceStatus::Unavailable,
        started_by: None,
        since: None,
        version: None,
        newer_version: None,
        restarts: 0,
        last_restart_at: None,
        stopped_from_outside_at: None,
        log_tail: Vec::new(),
        first_start_question: false,
        full_disk_access: FULL_DISK_ACCESS_NOT_NEEDED.into(),
        did_not_stop: false,
    }
}

/// `full_disk_access` when no WhatsApp account needs it, or off macOS (D6).
pub const FULL_DISK_ACCESS_NOT_NEEDED: &str = "not-needed";
/// `full_disk_access` when the app can open WhatsApp's database.
pub const FULL_DISK_ACCESS_GRANTED: &str = "granted";
/// `full_disk_access` when macOS refuses it: the service the app starts counts as the app's, so it could not read
/// WhatsApp either (D6).
pub const FULL_DISK_ACCESS_MISSING: &str = "missing";
/// WhatsApp for Mac's database, under the home folder: what the service reads WhatsApp's events from.
pub const WHATSAPP_DATABASE: &str =
    "Library/Group Containers/group.net.whatsapp.WhatsApp.shared/ChatStorage.sqlite";
/// How long the app keeps its answer to whether a WhatsApp account exists, which `whatsapp status` gives.
const WHATSAPP_ACCOUNTS_KEPT: Duration = Duration::from_secs(10 * 60);

/// What `full_disk_access` says (D6, plan Task 2 Step 7): not needed off macOS, or without a WhatsApp account; else
/// granted when WhatsApp's database opens read-only (`open`), missing when macOS refuses it (`EPERM` or `EACCES`), and
/// not needed for any other answer — a database that is not there is not one Full Disk Access would open. `open` is
/// asked only when it matters.
pub fn full_disk_access_from(
    platform: Platform,
    whatsapp_account: bool,
    open: impl FnOnce() -> io::Result<()>,
) -> &'static str {
    if platform != Platform::MacOs || !whatsapp_account {
        return FULL_DISK_ACCESS_NOT_NEEDED;
    }
    match open() {
        Ok(()) => FULL_DISK_ACCESS_GRANTED,
        Err(error) if error.kind() == io::ErrorKind::PermissionDenied => FULL_DISK_ACCESS_MISSING,
        Err(_) => FULL_DISK_ACCESS_NOT_NEEDED,
    }
}

/// Whether `whatsapp status`'s data lists an account.
pub fn has_whatsapp_account(data: &serde_json::Value) -> bool {
    data.get("accounts")
        .and_then(|accounts| accounts.as_array())
        .is_some_and(|accounts| !accounts.is_empty())
}

// The app's side: the supervisor in Tauri's state, its watchdog thread, the commands' work, and Quit.

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Wakes the watchdog early, after a command.
#[derive(Default)]
struct Wake {
    woken: Mutex<bool>,
    signal: Condvar,
}

impl Wake {
    fn notify(&self) {
        *lock(&self.woken) = true;
        self.signal.notify_all();
    }

    fn wait(&self, timeout: Duration) {
        let woken = lock(&self.woken);
        let (mut woken, _) = self
            .signal
            .wait_timeout_while(woken, timeout, |woken| !*woken)
            .unwrap_or_else(PoisonError::into_inner);
        *woken = false;
    }
}

/// What the main thread may read without waiting for the supervisor: the last state, and what Quit needs.
#[derive(Default)]
struct Shown {
    state: Option<EventServiceState>,
    app_service_running: bool,
    quit_answer: Option<QuitAnswer>,
    /// The switch was turned off, and the watchdog has yet to stop what runs.
    stop_pending: bool,
    /// A start waits to be made (`Supervisor::start_pending`).
    start_pending: bool,
}

/// The event service as the app holds it. The supervisor is none on Windows, where nothing is ever started.
#[derive(Default)]
pub struct EventService {
    supervisor: Mutex<Option<Supervisor>>,
    /// What commands asked while the watchdog held the supervisor, looking, which can take seconds: recorded the moment
    /// it lets go, so a command never waits for a look in progress.
    requests: Mutex<Vec<Request>>,
    shown: Mutex<Shown>,
    wake: Wake,
    /// Set once a remembered Stop it is under way: a second Quit stops nothing more.
    stopping: AtomicBool,
    /// Set the moment Quit is pressed, shared with the supervisor, which starts nothing from then on.
    quit_pressed: Arc<AtomicBool>,
    /// Set by the quit question's first answer, the only one acted on.
    answered: AtomicBool,
    /// Whether a WhatsApp account exists, and when that was asked.
    whatsapp: Mutex<Option<(Instant, bool)>>,
    /// Set while Full Disk Access is being looked at.
    checking_access: AtomicBool,
}

/// Starts the supervisor, in `setup`: loads the record, and starts the watchdog, which looks at once, then every
/// 15 seconds, and at once whenever a command wakes it. Wanted by default (D2), so a first launch, or a launch at
/// login, starts the service. Nothing on Windows.
pub fn start(app: &AppHandle) {
    if Platform::current() == Platform::Windows {
        return;
    }
    let Some(service) = app.try_state::<EventService>() else {
        return;
    };
    let dir = settings::settings_dir(app).ok();
    let record = dir.as_deref().map(load_record).unwrap_or_default();
    *lock(&service.supervisor) = Some(
        Supervisor::new(record, dir, Platform::current())
            .sharing_quit(service.quit_pressed.clone()),
    );
    let app = app.clone();
    let _ = thread::Builder::new()
        .name("event-service".into())
        .spawn(move || loop {
            let wait = with_supervisor(&app, |supervisor, ctx| {
                supervisor.tick(ctx, SystemTime::now());
                supervisor.next_wait(SystemTime::now())
            })
            .map_or(WATCH_EVERY, |(wait, _)| wait);
            match app.try_state::<EventService>() {
                Some(service) => service.wake.wait(wait),
                None => thread::sleep(wait),
            }
        });
}

/// Runs `work` on the supervisor, then tells the window the state when it changed. Never from the main thread: the
/// supervisor runs the events CLI.
fn with_supervisor<T>(
    app: &AppHandle,
    work: impl FnOnce(&mut Supervisor, &RunContext) -> T,
) -> Option<(T, EventServiceState)> {
    let service = app.try_state::<EventService>()?;
    let held = lock(&service.supervisor);
    on_held(app, &service, held, work)
}

/// `with_supervisor`'s work, on the supervisor `held`: the requests commands left while it was held are recorded first,
/// and again after `work`, so the state the window is told has them.
fn on_held<T>(
    app: &AppHandle,
    service: &EventService,
    held: MutexGuard<'_, Option<Supervisor>>,
    work: impl FnOnce(&mut Supervisor, &RunContext) -> T,
) -> Option<(T, EventServiceState)> {
    let ctx = context(&app.state::<AppState>());
    let (answer, state, changed) = held_work(service, &ctx, held, work)?;
    if changed {
        let _ = app.emit(CHANGED, &state);
    }
    Some((answer, state))
}

/// `on_held`, but for telling the window: `work`'s answer, the state, and whether it changed since it was last
/// published, which the main thread reads (`Shown`).
fn held_work<T>(
    service: &EventService,
    ctx: &RunContext,
    mut held: MutexGuard<'_, Option<Supervisor>>,
    work: impl FnOnce(&mut Supervisor, &RunContext) -> T,
) -> Option<(T, EventServiceState, bool)> {
    let supervisor = held.as_mut()?;
    take_requests(service, supervisor);
    let answer = work(supervisor, ctx);
    take_requests(service, supervisor);
    let state = supervisor.state(ctx);
    let running = supervisor.asks_at_quit();
    let stop_pending = supervisor.stop_pending();
    let start_pending = supervisor.start_pending();
    let quit_answer = supervisor.record().quit_answer;
    drop(held);
    let changed = {
        let mut shown = lock(&service.shown);
        shown.app_service_running = running;
        shown.quit_answer = quit_answer;
        shown.stop_pending = stop_pending;
        shown.start_pending = start_pending;
        let changed = shown.state.as_ref() != Some(&state);
        shown.state = Some(state.clone());
        changed
    };
    Some((answer, state, changed))
}

/// Records, in order, the requests commands left beside the supervisor.
fn take_requests(service: &EventService, supervisor: &mut Supervisor) {
    let requests = std::mem::take(&mut *lock(&service.requests));
    for request in requests {
        supervisor.request(request);
    }
}

/// A command (0.27.1): its request recorded, the watchdog woken to do it, and the state it comes to, at once. The
/// supervisor runs no events CLI for it here. While the watchdog holds the supervisor, looking, the request waits
/// beside it and is recorded the moment it lets go; the window is told now what it comes to (`requested_state`).
fn command(app: &AppHandle, request: Request) -> EventServiceState {
    let Some(service) = app.try_state::<EventService>() else {
        return unavailable();
    };
    let ctx = context(&app.state::<AppState>());
    let state = asked(&service, &ctx, request).map(|(state, changed)| {
        if changed {
            let _ = app.emit(CHANGED, &state);
        }
        state
    });
    service.wake.notify();
    state.unwrap_or_else(unavailable)
}

/// `command`'s work: the request recorded on a free supervisor, or left beside a busy one, and the state it comes to,
/// with whether the window is to be told it by an event too. A request left waiting says at once, to what Quit reads
/// without the supervisor (`Shown`), whether it is a stop.
fn asked(
    service: &EventService,
    ctx: &RunContext,
    request: Request,
) -> Option<(EventServiceState, bool)> {
    let record = |supervisor: &mut Supervisor, _: &RunContext| supervisor.request(request);
    let held = match service.supervisor.try_lock() {
        Ok(held) => held,
        Err(TryLockError::Poisoned(poisoned)) => poisoned.into_inner(),
        Err(TryLockError::WouldBlock) => {
            lock(&service.requests).push(request);
            let shown = {
                let mut shown = lock(&service.shown);
                shown.stop_pending = request.stops();
                shown.start_pending = !request.stops();
                if shown.start_pending {
                    shown.app_service_running = true;
                }
                shown.state.clone()
            };
            return match shown {
                Some(shown) => Some((requested_state(&shown, request), false)),
                // Nothing told yet: the window has shown nothing to ask about, so this is waited for.
                None => held_work(service, ctx, lock(&service.supervisor), |_, _| {})
                    .map(|(_, state, changed)| (state, changed)),
            };
        }
    };
    held_work(service, ctx, held, record).map(|(_, state, changed)| (state, changed))
}

/// What a request comes to, from the state the window was last told: what `Supervisor::state` says once it is
/// recorded, before the watchdog has done it. The question is answered; on, it is wanted, and starting unless it runs
/// (Restart to use it is starting even then), with its failures and any stop from outside forgotten; off, it is
/// stopping until the watchdog has stopped whatever runs, when it was shown running or starting, and stopped at once
/// when nothing ran.
fn requested_state(shown: &EventServiceState, request: Request) -> EventServiceState {
    if !shown.available {
        return shown.clone();
    }
    let on = match request {
        Request::Switch(on) | Request::FirstStart(on) => on,
        Request::Retry | Request::Restart => true,
    };
    let running = shown.status == EventServiceStatus::Running;
    let under_way = matches!(
        shown.status,
        EventServiceStatus::Running | EventServiceStatus::Starting | EventServiceStatus::Stopping
    );
    let status = if request == Request::Restart {
        EventServiceStatus::Starting
    } else if !on && under_way {
        EventServiceStatus::Stopping
    } else if !on {
        EventServiceStatus::Stopped
    } else if running {
        EventServiceStatus::Running
    } else {
        EventServiceStatus::Starting
    };
    let still_running = status == EventServiceStatus::Running;
    EventServiceState {
        wanted: on,
        status,
        started_by: shown.started_by.clone().filter(|_| still_running),
        since: shown.since.clone().filter(|_| still_running),
        version: shown.version.clone().filter(|_| still_running),
        newer_version: shown.newer_version.clone().filter(|_| still_running),
        stopped_from_outside_at: shown
            .stopped_from_outside_at
            .clone()
            .filter(|_| !on || request == Request::Restart),
        log_tail: Vec::new(),
        first_start_question: false,
        // A request asks again, whatever the last stop came to.
        did_not_stop: false,
        ..shown.clone()
    }
}

/// `event_service_state`: read only, so the watchdog is not woken.
pub fn current(app: &AppHandle) -> EventServiceState {
    refresh_full_disk_access(app);
    with_supervisor(app, |_, _| {}).map_or_else(unavailable, |(_, state)| state)
}

/// Whether a WhatsApp account exists: its launcher is there, and `whatsapp status` — the call the Accounts screen
/// reads WhatsApp's accounts with — lists one. Kept for `WHATSAPP_ACCOUNTS_KEPT`.
fn whatsapp_account(service: &EventService, ctx: &RunContext) -> bool {
    if let Some((at, exists)) = *lock(&service.whatsapp) {
        if at.elapsed() < WHATSAPP_ACCOUNTS_KEPT {
            return exists;
        }
    }
    let exists = find_launcher(&ctx.folders, ctx.platform, Product::Whatsapp).is_some()
        && matches!(
            run(&Call::Doctor { product: Product::Whatsapp }, ctx),
            CliResult::Ok { data, .. } if has_whatsapp_account(&data)
        );
    *lock(&service.whatsapp) = Some((Instant::now(), exists));
    exists
}

/// Looks at Full Disk Access again (D6), on a thread of its own, so the window's read never waits for `whatsapp
/// status`; what it finds reaches the window as `event-service:changed`. Only when the window reads the state, never
/// on the watchdog's timer: opening WhatsApp's database is asked of macOS no more often than that. Only on macOS.
fn refresh_full_disk_access(app: &AppHandle) {
    if Platform::current() != Platform::MacOs {
        return;
    }
    let Some(service) = app.try_state::<EventService>() else {
        return;
    };
    if service.checking_access.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    let spawned = thread::Builder::new()
        .name("full-disk-access".into())
        .spawn(move || {
            let service = app.state::<EventService>();
            let ctx = context(&app.state::<AppState>());
            let account = whatsapp_account(&service, &ctx);
            let home = PathEnv::from_process().home;
            let access = full_disk_access_from(Platform::current(), account, || {
                File::open(Path::new(&home).join(WHATSAPP_DATABASE)).map(drop)
            });
            with_supervisor(&app, |supervisor, _| {
                supervisor.full_disk_access = access.to_string();
            });
            service.checking_access.store(false, Ordering::SeqCst);
        });
    if spawned.is_err() {
        service.checking_access.store(false, Ordering::SeqCst);
    }
}

/// `set_event_service`.
pub fn set_wanted(app: &AppHandle, on: bool) -> EventServiceState {
    command(app, Request::Switch(on))
}

/// `event_service_retry`.
pub fn retry(app: &AppHandle) -> EventServiceState {
    command(app, Request::Retry)
}

/// `restart_event_service`.
pub fn restart(app: &AppHandle) -> EventServiceState {
    command(app, Request::Restart)
}

/// `answer_first_start`.
pub fn answer_first_start(app: &AppHandle, start: bool) -> EventServiceState {
    command(app, Request::FirstStart(start))
}

/// The pane of System Settings that gives Full Disk Access (D6).
pub const FULL_DISK_ACCESS_PANE: &str =
    "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles";

/// `open_full_disk_access`: System Settings at Full Disk Access, on macOS; the address is the app's own, never one
/// from the window.
pub fn open_full_disk_access(app: &AppHandle) -> Result<(), AppError> {
    if Platform::current() != Platform::MacOs {
        return Err(AppError::refused(
            "Full Disk Access is a macOS setting: nothing needs it here",
        ));
    }
    app.opener()
        .open_url(FULL_DISK_ACCESS_PANE, None::<&str>)
        .map_err(|error| AppError::io(format!("System Settings could not be opened: {error}")))
}

/// What a Quit comes to (P3).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum QuitRoute {
    /// The app quits, and leaves the service as it is: nothing of the app's runs, or Keep running was remembered.
    Quit,
    /// The window is shown and asks "Keep the event service running?"; `answer_quit` quits.
    Ask,
    /// Stop it was remembered, or the switch was just turned off and its stop is not done yet: the service is stopped,
    /// then the app quits.
    StopThenQuit,
    /// Commands wait beside the supervisor, which the watchdog holds: a thread records them, then chooses the route
    /// from what they came to, and acts on it, quitting too.
    Later,
}

/// What a Quit comes to now: `Later` while commands wait beside the supervisor, so none is lost; otherwise
/// `route_for` what the supervisor last published. Never waits for the supervisor.
fn quit_plan(service: &EventService) -> QuitRoute {
    if !lock(&service.requests).is_empty() {
        return QuitRoute::Later;
    }
    let shown = lock(&service.shown);
    // Keep running, remembered, while a start waits: the thread makes it before quitting, as the answer says.
    if shown.start_pending && shown.quit_answer == Some(QuitAnswer::Keep) {
        return QuitRoute::Later;
    }
    route_for(&shown)
}

/// What a Quit comes to, from what the supervisor last published: with the switch just turned off and its stop not yet
/// done, the stop is done first and nothing is asked; otherwise `quit_route`.
fn route_for(shown: &Shown) -> QuitRoute {
    if shown.stop_pending {
        QuitRoute::StopThenQuit
    } else {
        quit_route(shown.app_service_running, shown.quit_answer)
    }
}

/// Whether Quit asks: only while a service the app started runs, and no answer is remembered (P3).
pub fn quit_route(app_service_running: bool, answer: Option<QuitAnswer>) -> QuitRoute {
    match (app_service_running, answer) {
        (false, _) | (true, Some(QuitAnswer::Keep)) => QuitRoute::Quit,
        (true, Some(QuitAnswer::Stop)) => QuitRoute::StopThenQuit,
        (true, None) => QuitRoute::Ask,
    }
}

/// Whether this is the first: set once, by the first caller.
fn first_to_ask(asking: &AtomicBool) -> bool {
    !asking.swap(true, Ordering::SeqCst)
}

/// What one Quit does.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum QuitStep {
    /// The caller quits.
    Quit,
    /// The window is shown, brought forward, and sent `quit-requested`.
    ShowAndAsk,
    /// A thread stops the app's service, then quits.
    StopThenQuit,
    /// Already stopping to quit: nothing more.
    Nothing,
}

/// What a Quit on `route` does, `stopping` being set once a Stop it is under way.
pub fn quit_step(route: QuitRoute, stopping: &AtomicBool) -> QuitStep {
    match route {
        QuitRoute::Quit => QuitStep::Quit,
        // Every time: the window may have missed the last one, before React mounted or across a reload, and its dialog
        // opens once however often it is asked.
        QuitRoute::Ask => QuitStep::ShowAndAsk,
        QuitRoute::StopThenQuit if first_to_ask(stopping) => QuitStep::StopThenQuit,
        QuitRoute::StopThenQuit | QuitRoute::Later => QuitStep::Nothing,
    }
}

/// Whether this answer to the quit question is the first: the one acted on.
fn first_answer(answered: &AtomicBool) -> bool {
    first_to_ask(answered)
}

/// Quit, from the tray, the app menu (Cmd+Q) or an exit the app did not start itself. Called on the main thread, so it
/// waits for nothing: it reads what the supervisor last published. On `Ask` the window is shown, brought forward and
/// sent `quit-requested`, every time, so a window that missed it is asked again; nothing quits past the question, and
/// only its first answer is acted on (Review Focus 5). On `StopThenQuit` a thread of its own stops the service, once,
/// then quits. On `Quit` the caller quits. On `Later`, commands wait beside the supervisor: a thread records them, then
/// chooses among those and acts, quitting itself, so a switch turned off a moment before Quit is never lost.
pub fn on_quit(app: &AppHandle) -> QuitRoute {
    let Some(service) = app.try_state::<EventService>() else {
        return QuitRoute::Quit;
    };
    // From now on nothing is started, unless the person answers Keep running.
    service.quit_pressed.store(true, Ordering::SeqCst);
    let route = quit_plan(&service);
    if route == QuitRoute::Later {
        let app = app.clone();
        thread::spawn(move || {
            with_supervisor(&app, |supervisor, ctx| {
                if supervisor.record().quit_answer == Some(QuitAnswer::Keep) {
                    supervisor.start_before_quit(ctx, SystemTime::now());
                }
            });
            let Some(service) = app.try_state::<EventService>() else {
                return quit(&app);
            };
            let route = route_for(&lock(&service.shown));
            if quit_as(&app, &service, route) == QuitRoute::Quit {
                quit(&app);
            }
        });
        return route;
    }
    quit_as(app, &service, route)
}

/// What one Quit on `route` does (`quit_step`); the route, for the caller to quit on `Quit`.
fn quit_as(app: &AppHandle, service: &EventService, route: QuitRoute) -> QuitRoute {
    match quit_step(route, &service.stopping) {
        QuitStep::Quit | QuitStep::Nothing => {}
        QuitStep::ShowAndAsk => {
            window::show(app);
            let _ = app.emit(QUIT_REQUESTED, ());
        }
        QuitStep::StopThenQuit => {
            let app = app.clone();
            thread::spawn(move || {
                with_supervisor(&app, |supervisor, _| supervisor.begin_stop_for_quit());
                with_supervisor(&app, |supervisor, ctx| supervisor.stop_for_quit(ctx));
                quit(&app);
            });
        }
    }
    route
}

/// Quits: from here on a close closes.
pub fn quit(app: &AppHandle) {
    window::QUITTING.store(true, Ordering::SeqCst);
    app.exit(0);
}

/// `answer_quit`: keeps the answer when asked to, stops a service the app started on Stop it, then quits (P3). Only
/// the first answer is acted on.
pub fn answer_quit(app: &AppHandle, keep: bool, remember: bool) -> Result<(), AppError> {
    // Asked on every Quit, answered once: a second answer, while the first quits, does nothing.
    if let Some(service) = app.try_state::<EventService>() {
        if !first_answer(&service.answered) {
            return Ok(());
        }
    }
    let answer = if keep {
        QuitAnswer::Keep
    } else {
        QuitAnswer::Stop
    };
    // First what the answer is, published, so the window says the service is stopping while it stops; then the stop.
    let stopping = with_supervisor(app, |supervisor, ctx| {
        // Keep running, with a start not yet made: made now, as the answer says.
        if keep {
            supervisor.start_before_quit(ctx, SystemTime::now());
        }
        supervisor.begin_quit();
        if remember {
            supervisor.remember_quit(answer);
        }
        // Keep running keeps what the switch wants: a stop it asked for is still done.
        let stopping = !keep || supervisor.stop_pending();
        if stopping {
            supervisor.begin_stop_for_quit();
        }
        stopping
    })
    .is_some_and(|(stopping, _)| stopping);
    if stopping {
        with_supervisor(app, |supervisor, ctx| supervisor.stop_for_quit(ctx));
    }
    quit(app);
    Ok(())
}

#[cfg(test)]
mod tests {

    /// For a `status` that gave no answer, the lock file says where the service stands (owner feedback 2026-10-30):
    /// held with the app's process alive, running; gone with it gone, not running; anything else, unknown.
    #[test]
    fn a_status_with_no_answer_is_read_from_the_lock_file() {
        let dir = tempfile::tempdir().expect("a folder");
        assert_eq!(owner_by_lock(dir.path(), false), Owner::NotRunning);
        assert_eq!(
            owner_by_lock(dir.path(), true),
            Owner::Unknown,
            "coming up, before it takes its lock"
        );
        fs::write(dir.path().join(LOCK_FILE), b"").expect("a lock");
        assert_eq!(owner_by_lock(dir.path(), true), Owner::Running);
        assert_eq!(
            owner_by_lock(dir.path(), false),
            Owner::Unknown,
            "a lock left by one no longer known"
        );
    }
    use super::*;
    use serde_json::json;
    use std::fs;

    /// 2026-10-25T12:00:00.000Z.
    fn now() -> SystemTime {
        UNIX_EPOCH + Duration::from_secs(1_792_929_600)
    }

    const STARTED: &str = "2026-10-25T11:00:00.000Z";
    const PID: u32 = 4242;

    fn fresh() -> ServiceRecord {
        ServiceRecord::default()
    }

    /// A service the app started an hour ago.
    fn app_started() -> ServiceRecord {
        ServiceRecord {
            pid: Some(PID),
            started_at: Some(STARTED.into()),
            version: Some("0.26.2".into()),
            started_by_app: true,
            first_start_answered: true,
            ..fresh()
        }
    }

    /// A service a terminal started, which the app adopted an hour ago.
    fn adopted() -> ServiceRecord {
        ServiceRecord {
            pid: None,
            started_at: Some(STARTED.into()),
            version: Some("0.26.2".into()),
            started_by_app: false,
            ..fresh()
        }
    }

    fn seen(owner: Owner, process: Process) -> Observation {
        Observation {
            owner,
            process,
            marker: None,
            database_exists: false,
            installed: true,
            installed_version: Some("0.26.2".into()),
            restoring: false,
        }
    }

    fn failures(times: &[&str]) -> Vec<String> {
        times.iter().map(|time| time.to_string()).collect()
    }

    use Action::*;
    use Owner::*;

    #[test]
    fn wanted_and_not_running_on_a_fresh_mac_starts() {
        assert!(fresh().wanted, "wanted by default (D2)");
        assert_eq!(
            decide(&fresh(), &seen(NotRunning, Process::NoneRecorded), now()),
            Start
        );
        // A status that could not be read is no reason to wait: a service that cannot start says why, then gives up.
        assert_eq!(
            decide(&fresh(), &seen(Unknown, Process::NoneRecorded), now()),
            Start
        );
        // Without the events-daemon launcher there is nothing to start.
        let absent = Observation {
            installed: false,
            installed_version: None,
            ..seen(NotRunning, Process::NoneRecorded)
        };
        assert_eq!(decide(&fresh(), &absent, now()), Nothing);
    }

    #[test]
    fn wanted_with_an_existing_database_and_no_answer_asks_first() {
        let before = Observation {
            database_exists: true,
            ..seen(NotRunning, Process::NoneRecorded)
        };
        assert_eq!(decide(&fresh(), &before, now()), AskFirstStart);
        // Answered once, never asked again.
        let answered = ServiceRecord {
            first_start_answered: true,
            ..fresh()
        };
        assert_eq!(decide(&answered, &before, now()), Start);
        // Not now leaves the switch off.
        let not_now = ServiceRecord {
            wanted: false,
            first_start_answered: true,
            ..fresh()
        };
        assert_eq!(decide(&not_now, &before, now()), Nothing);
        // A service already running is adopted, not asked about.
        let running = Observation {
            owner: Running,
            ..before.clone()
        };
        assert_eq!(decide(&fresh(), &running, now()), Adopt);
        // Asking changes nothing in the record.
        assert_eq!(recorded(&fresh(), AskFirstStart, now()), fresh());
    }

    #[test]
    fn child_exit_zero_is_stopped_from_outside_and_turns_the_switch_off() {
        // A clean exit with its marker for a stop request: the person stopped it.
        let stopped = Observation {
            marker: Some(StopMarker {
                pid: PID,
                at: "2026-10-25T11:30:00.000Z".into(),
                reason: StopReason::Request,
            }),
            ..seen(NotRunning, Process::Exited(ChildExit::Code(0)))
        };
        let action = decide(&app_started(), &stopped, now());
        assert_eq!(action, MarkStoppedFromOutside);
        let after = recorded(&app_started(), action, now());
        assert!(!after.wanted, "the switch turns off (D4)");
        assert_eq!(after.pid, None);
        assert_eq!(after.started_at, None);
        assert!(!after.started_by_app);
        assert!(after.recent_failures.is_empty(), "a stop is not a failure");
        // Off, nothing starts.
        assert_eq!(
            decide(&after, &seen(NotRunning, Process::NoneRecorded), now()),
            Nothing
        );
    }

    /// A logout or a shutdown SIGTERMs the service, which stops cleanly and says so: that is not the person's stop, so
    /// it is restarted, counted toward giving up, and the switch stays on. Only a stop by request turns it off — on the
    /// child-exit path and the recorded-PID path alike — and a clean exit with no marker at all is a crash.
    #[test]
    fn a_stop_by_signal_is_a_crash_and_only_a_stop_by_request_turns_the_switch_off() {
        let request = StopMarker {
            pid: PID,
            at: "2026-10-25T11:30:00.000Z".into(),
            reason: StopReason::Request,
        };
        let signal = StopMarker {
            reason: StopReason::Signal,
            ..request.clone()
        };
        let first = Restart {
            after: Duration::from_secs(1),
        };
        for process in [Process::Gone, Process::Exited(ChildExit::Code(0))] {
            let with = |marker: Option<StopMarker>| Observation {
                marker,
                ..seen(NotRunning, process)
            };
            // Gone or exited, with a marker for a stop by request: stopped from outside.
            let stopped = with(Some(request.clone()));
            assert_eq!(
                decide(&app_started(), &stopped, now()),
                MarkStoppedFromOutside,
                "{process:?}"
            );
            // With a marker for a stop by signal: a crash, restarted after its wait, the switch left on.
            let signalled = with(Some(signal.clone()));
            let action = decide(&app_started(), &signalled, now());
            assert_eq!(action, first, "{process:?}");
            let after = recorded(&app_started(), action, now());
            assert!(after.wanted, "{process:?}");
            assert_eq!(after.recent_failures.len(), 1, "counted: {process:?}");
            // With none: a crash.
            assert_eq!(
                decide(&app_started(), &with(None), now()),
                first,
                "{process:?}"
            );
            // Signalled five times in ten minutes: given up, like any crash.
            let four = ServiceRecord {
                recent_failures: failures(&[
                    "2026-10-25T11:51:00.000Z",
                    "2026-10-25T11:53:00.000Z",
                    "2026-10-25T11:55:00.000Z",
                    "2026-10-25T11:58:00.000Z",
                ]),
                ..app_started()
            };
            assert_eq!(decide(&four, &signalled, now()), GiveUp, "{process:?}");
        }
        // A stop by request for another PID, or from before this start, is no stop of this one.
        for other in [
            StopMarker {
                pid: PID + 1,
                ..request.clone()
            },
            StopMarker {
                at: "2026-10-25T10:00:00.000Z".into(),
                ..request.clone()
            },
        ] {
            let exited = Observation {
                marker: Some(other.clone()),
                ..seen(NotRunning, Process::Exited(ChildExit::Code(0)))
            };
            assert_eq!(decide(&app_started(), &exited, now()), first, "{other:?}");
        }
    }

    #[test]
    fn child_signal_or_nonzero_restarts_after_1s_then_5s_then_30s() {
        let mut record = app_started();
        let mut waits = Vec::new();
        for exit in [
            ChildExit::Signal(9),
            ChildExit::Code(1),
            ChildExit::Code(70),
            ChildExit::Signal(11),
        ] {
            let crashed = seen(NotRunning, Process::Exited(exit));
            let action = decide(&record, &crashed, now());
            let Restart { after } = action else {
                panic!("{exit:?} came to {action:?}")
            };
            waits.push(after.as_secs());
            let after = recorded(&record, action, now());
            assert!(after.wanted, "a crash keeps the switch on");
            assert_eq!(after.pid, None, "the crashed one is forgotten");
            // Restarted: the app's own again.
            record = ServiceRecord {
                pid: Some(PID),
                started_at: Some(STARTED.into()),
                started_by_app: true,
                ..after
            };
        }
        assert_eq!(waits, [1, 5, 30, 30]);
        assert_eq!(record.recent_failures.len(), 4);
    }

    #[test]
    fn five_failures_in_ten_minutes_give_up() {
        // A service that dies at once, five times a minute apart (Review Focus 2): 1 s, 5 s, 30 s, 30 s, then no more.
        let mut record = app_started();
        let mut actions = Vec::new();
        for minute in 0..5u64 {
            let at = now() + Duration::from_secs(60 * minute);
            let crashed = seen(NotRunning, Process::Exited(ChildExit::Code(1)));
            let action = decide(&record, &crashed, at);
            actions.push(action);
            record = ServiceRecord {
                pid: Some(PID),
                started_at: Some(iso(at)),
                started_by_app: true,
                ..recorded(&record, action, at)
            };
        }
        let second = Duration::from_secs;
        assert_eq!(
            actions,
            [
                Restart { after: second(1) },
                Restart { after: second(5) },
                Restart { after: second(30) },
                Restart { after: second(30) },
                GiveUp
            ]
        );
        // Given up: the switch stays on, and nothing starts, on the next tick or an hour later, until Try again.
        let gave_up = ServiceRecord {
            pid: None,
            started_at: None,
            started_by_app: false,
            ..record
        };
        assert!(gave_up.wanted);
        assert_eq!(gave_up.recent_failures.len(), 5);
        assert!(given_up(&gave_up));
        for later in [Duration::ZERO, Duration::from_secs(3600)] {
            assert_eq!(
                decide(
                    &gave_up,
                    &seen(NotRunning, Process::NoneRecorded),
                    now() + Duration::from_secs(300) + later
                ),
                Nothing
            );
        }
        // Four failures in the last ten minutes, and a fifth: that is five.
        let four = ServiceRecord {
            recent_failures: failures(&[
                "2026-10-25T11:51:00.000Z",
                "2026-10-25T11:53:00.000Z",
                "2026-10-25T11:55:00.000Z",
                "2026-10-25T11:58:00.000Z",
            ]),
            ..app_started()
        };
        let crashed = seen(NotRunning, Process::Exited(ChildExit::Code(1)));
        assert_eq!(decide(&four, &crashed, now()), GiveUp);
        assert!(!given_up(&four));
        let after = recorded(&four, GiveUp, now());
        assert!(given_up(&after));
        assert_eq!(after.pid, None);
        // Failures spread over more than ten minutes are not five within ten: two count, so it waits 30 s.
        let spread = ServiceRecord {
            recent_failures: failures(&[
                "2026-10-25T11:30:00.000Z",
                "2026-10-25T11:45:00.000Z",
                "2026-10-25T11:52:00.000Z",
                "2026-10-25T11:58:00.000Z",
            ]),
            ..app_started()
        };
        assert_eq!(
            decide(&spread, &crashed, now()),
            Restart { after: second(30) }
        );
        // And only the ones within ten minutes of the newest are kept.
        assert_eq!(
            recorded(&spread, Restart { after: second(30) }, now()).recent_failures,
            failures(&[
                "2026-10-25T11:52:00.000Z",
                "2026-10-25T11:58:00.000Z",
                "2026-10-25T12:00:00.000Z",
            ])
        );
    }

    #[test]
    fn an_app_started_service_gone_with_a_newer_marker_for_its_pid_was_stopped() {
        let gone = |marker: StopMarker| Observation {
            marker: Some(marker),
            ..seen(NotRunning, Process::Gone)
        };
        let stopped = gone(StopMarker {
            pid: PID,
            at: "2026-10-25T11:30:00.000Z".into(),
            reason: StopReason::Request,
        });
        let action = decide(&app_started(), &stopped, now());
        assert_eq!(action, MarkStoppedFromOutside);
        assert!(!recorded(&app_started(), action, now()).wanted);
        // A marker from before this start, or for another PID, says nothing about this one: it crashed.
        for marker in [
            StopMarker {
                pid: PID,
                at: "2026-10-25T10:59:59.999Z".into(),
                reason: StopReason::Request,
            },
            StopMarker {
                pid: PID,
                at: STARTED.into(),
                reason: StopReason::Request,
            },
            StopMarker {
                pid: PID + 1,
                at: "2026-10-25T11:30:00.000Z".into(),
                reason: StopReason::Request,
            },
            StopMarker {
                pid: PID,
                at: "not a time".into(),
                reason: StopReason::Request,
            },
        ] {
            assert_eq!(
                decide(&app_started(), &gone(marker.clone()), now()),
                Restart {
                    after: Duration::from_secs(1)
                },
                "{marker:?}"
            );
        }
    }

    #[test]
    fn an_app_started_service_gone_with_no_marker_crashed_and_restarts() {
        let gone = seen(NotRunning, Process::Gone);
        let action = decide(&app_started(), &gone, now());
        assert_eq!(
            action,
            Restart {
                after: Duration::from_secs(1)
            }
        );
        let after = recorded(&app_started(), action, now());
        assert!(after.wanted);
        assert_eq!(after.pid, None);
        assert_eq!(
            after.recent_failures,
            failures(&["2026-10-25T12:00:00.000Z"])
        );
        // A status that could not be read does not hide a crash.
        assert_eq!(
            decide(&app_started(), &seen(Unknown, Process::Gone), now()),
            Restart {
                after: Duration::from_secs(1)
            }
        );
        // Still there: nothing, whether it answers yet or not.
        assert_eq!(
            decide(&app_started(), &seen(Running, Process::Alive), now()),
            Nothing
        );
        assert_eq!(
            decide(&app_started(), &seen(NotRunning, Process::Alive), now()),
            Nothing
        );
    }

    /// Task 1's service closes its control socket before it writes its marker and ends, so for a moment `status` says
    /// it is not running while its process still is: nothing is judged until the PID is gone.
    #[test]
    fn status_not_running_while_the_pid_is_still_ours_and_no_marker_is_nothing_yet() {
        for owner in [NotRunning, Unknown] {
            assert_eq!(
                decide(&app_started(), &seen(owner, Process::Alive), now()),
                Nothing,
                "{owner:?}"
            );
        }
        // Gone, with its marker: stopped. Gone without one: a crash.
        let marker = StopMarker {
            pid: PID,
            at: "2026-10-25T11:59:59.000Z".into(),
            reason: StopReason::Request,
        };
        let stopped = Observation {
            marker: Some(marker),
            ..seen(NotRunning, Process::Gone)
        };
        assert_eq!(
            decide(&app_started(), &stopped, now()),
            MarkStoppedFromOutside
        );
        assert_eq!(
            decide(&app_started(), &seen(NotRunning, Process::Gone), now()),
            Restart {
                after: Duration::from_secs(1)
            }
        );
    }

    /// A service a terminal started, which the app adopted, is kept running while the switch is on, as the app's own is
    /// (the owner, 2026-11-20, amending D4): gone with no marker, or stopped by a signal — Ctrl-C at its terminal, a
    /// logout — it is restarted, counted toward giving up; only a stop by request turns the switch off. With its PID
    /// found or not.
    #[test]
    fn a_terminal_started_service_that_goes_away_is_restarted_unless_stopped_by_request() {
        let first = Restart {
            after: Duration::from_secs(1),
        };
        let with_pid = ServiceRecord {
            pid: Some(PID),
            ..adopted()
        };
        let marker = |pid: u32, reason: StopReason| StopMarker {
            pid,
            at: "2026-10-25T11:30:00.000Z".into(),
            reason,
        };
        for (record, gone) in [
            (adopted(), Process::NoneRecorded),
            (with_pid.clone(), Process::Gone),
        ] {
            let what = format!("{:?} {gone:?}", record.pid);
            // Running, or a status that could not be read: nothing.
            if gone == Process::NoneRecorded {
                assert_eq!(decide(&record, &seen(Running, gone), now()), Nothing);
                assert_eq!(
                    decide(&record, &seen(Unknown, gone), now()),
                    Nothing,
                    "a status that could not be read is not a stop"
                );
            }
            let with = |marker: Option<StopMarker>| Observation {
                marker,
                ..seen(NotRunning, gone)
            };
            // Gone with no marker: restarted, the switch on, counted, and no first-start question in its way.
            let action = decide(&record, &with(None), now());
            assert_eq!(action, first, "{what}");
            let after = recorded(&record, action, now());
            assert!(after.wanted, "{what}");
            assert_eq!(after.started_at, None, "forgotten: {what}");
            assert_eq!(after.recent_failures.len(), 1, "{what}");
            assert!(after.first_start_answered, "{what}");
            let fresh_database = Observation {
                database_exists: true,
                ..seen(NotRunning, Process::NoneRecorded)
            };
            assert_eq!(
                decide(&after, &fresh_database, now()),
                Start,
                "started at its wait, as the app's own: {what}"
            );
            // Stopped by a signal — Ctrl-C at its terminal: restarted too.
            assert_eq!(
                decide(&record, &with(Some(marker(PID, StopReason::Signal))), now()),
                first,
                "{what}"
            );
            // Stopped by request: the switch turns off, and nothing is restarted.
            let action = decide(
                &record,
                &with(Some(marker(PID, StopReason::Request))),
                now(),
            );
            assert_eq!(action, MarkStoppedFromOutside, "{what}");
            let after = recorded(&record, action, now());
            assert!(!after.wanted, "{what}");
            assert!(after.recent_failures.is_empty(), "{what}");
            assert_eq!(decide(&after, &with(None), now()), Nothing, "{what}");
            // A stop by request from before it was adopted is no stop of it: a crash.
            let older = StopMarker {
                at: "2026-10-25T10:00:00.000Z".into(),
                ..marker(PID, StopReason::Request)
            };
            assert_eq!(decide(&record, &with(Some(older)), now()), first, "{what}");
            // Signalled the fifth time in ten minutes: given up, as any crash is.
            let four = ServiceRecord {
                recent_failures: failures(&[
                    "2026-10-25T11:51:00.000Z",
                    "2026-10-25T11:53:00.000Z",
                    "2026-10-25T11:55:00.000Z",
                    "2026-10-25T11:58:00.000Z",
                ]),
                ..record.clone()
            };
            assert_eq!(
                decide(&four, &with(Some(marker(PID, StopReason::Signal))), now()),
                GiveUp,
                "{what}"
            );
        }
        // Its PID found, a stop by request for another PID is not its: a crash. Its PID not found, any PID's marker
        // newer than its adoption is its, since it was the one owner of this state folder.
        let other = Observation {
            marker: Some(marker(PID + 1, StopReason::Request)),
            ..seen(NotRunning, Process::Gone)
        };
        assert_eq!(decide(&with_pid, &other, now()), first);
        let unknown = Observation {
            marker: Some(marker(PID + 1, StopReason::Request)),
            ..seen(NotRunning, Process::NoneRecorded)
        };
        assert_eq!(decide(&adopted(), &unknown, now()), MarkStoppedFromOutside);
    }

    #[test]
    fn already_running_owner_when_starting_is_adopted() {
        // The app's start was refused because one a terminal started owns the database (Review Focus 1).
        let refused = seen(Running, Process::Exited(ChildExit::Code(78)));
        let action = decide(&app_started(), &refused, now());
        assert_eq!(action, Adopt);
        let after = recorded(&app_started(), action, now());
        assert!(after.wanted);
        assert_eq!(after.pid, None);
        assert!(!after.started_by_app);
        assert_eq!(
            after.started_at.as_deref(),
            Some("2026-10-25T12:00:00.000Z")
        );
        assert_eq!(
            after.version, None,
            "never the installed version: the one running is read from its own command line"
        );
        assert!(
            after.recent_failures.is_empty(),
            "a refusal because one runs is not a failure"
        );
        // Then: adopted and running, and nothing more, tick after tick: no restart loop.
        for _ in 0..3 {
            assert_eq!(
                decide(&after, &seen(Running, Process::NoneRecorded), now()),
                Nothing
            );
        }
        // Nothing of the app's, and an owner running: adopted too, whatever the record's PID now is.
        assert_eq!(
            decide(&fresh(), &seen(Running, Process::NoneRecorded), now()),
            Adopt
        );
        assert_eq!(
            decide(&app_started(), &seen(Running, Process::Gone), now()),
            Adopt
        );
    }

    /// The events CLI takes its folder pins anywhere, so a terminal may start `run` after them, as the MCP servers on
    /// this Mac put them before `mcp`: the subcommand is the first word after the CLI's that is no option or value.
    #[test]
    fn the_subcommand_is_read_past_the_clis_own_options() {
        let cli =
            "/x/runtime/0.26.1-events-daemon/node_modules/@agentcomms/events-daemon/dist/cli.mjs";
        for (args, service) in [
            (
                &[
                    "node",
                    cli,
                    "--config-dir",
                    "/c",
                    "--state-dir",
                    "/s",
                    "run",
                ][..],
                true,
            ),
            (
                &[
                    "node",
                    cli,
                    "--json",
                    "--no-color",
                    "run",
                    "--data-dir",
                    "/d",
                ],
                true,
            ),
            (&["node", cli, "--state-dir=/s", "run"], true),
            (
                &[
                    "node",
                    cli,
                    "--config-dir",
                    "/c",
                    "--state-dir",
                    "/s",
                    "mcp",
                ],
                false,
            ),
            // A folder named `run` is a value, not the subcommand.
            (&["node", cli, "--state-dir", "run", "mcp"], false),
            (&["node", cli, "--config-dir", "/c"], false),
        ] {
            assert_eq!(is_service_command_line(&words(args)), service, "{args:?}");
        }
        assert_eq!(
            running_version(&words(&["node", cli, "--state-dir", "/s", "run"])).as_deref(),
            Some("0.26.1")
        );
    }

    #[test]
    fn running_version_comes_from_the_runtime_path_on_its_command_line() {
        let runtime = "/home/example/.local/share/agent-communications/runtime";
        let cli = "node_modules/@agentcomms/events-daemon/dist/cli.mjs";
        assert_eq!(
            running_version(&words(&[
                "/opt/homebrew/bin/node",
                &format!("{runtime}/0.26.1-events-daemon/{cli}"),
                "run",
            ]))
            .as_deref(),
            Some("0.26.1")
        );
        assert_eq!(
            running_version(&words(&[
                "node",
                &format!("{runtime}/0.27.0-feat-0.27-events-daemon/{cli}"),
                "run"
            ]))
            .as_deref(),
            Some("0.27.0-feat-0.27")
        );
        // Started some other way, the command line names no version: unknown.
        for args in [
            &["/bin/sh", "/x/launch/events-daemon", "run"][..],
            &["node", "/opt/homebrew/bin/agent-events", "run"],
            &[
                "node",
                "/opt/homebrew/lib/node_modules/@agentcomms/events-daemon/dist/cli.mjs",
                "run",
            ],
            &["node", "/x/runtime/0.26.1-gmail/cli.mjs", "run"],
            &["node", "/x/runtime/latest-events-daemon/cli.mjs", "run"],
            &["node", "/x/0.26.1-events-daemon/cli.mjs", "run"],
            &[],
        ] {
            assert_eq!(running_version(&words(args)), None, "{args:?}");
        }
    }

    #[test]
    fn the_adopted_service_is_the_one_run_for_this_state_folder() {
        let runtime = |version: &str| {
            format!("/x/runtime/{version}-events-daemon/node_modules/@agentcomms/events-daemon/dist/cli.mjs")
        };
        let ours = "/home/example/.config/agent-communications/state";
        let other = "/tmp/elsewhere/state";
        let service = |pid: u32, version: &str, state: Option<&str>| {
            let mut args = words(&["/opt/homebrew/bin/node", &runtime(version), "run"]);
            if let Some(state) = state {
                args.extend(["--state-dir".to_string(), state.to_string()]);
            }
            (pid, args)
        };
        // Pinned to this state folder: it, and the version its runtime path names.
        let processes = vec![
            (10, words(&["/bin/sleep", "30"])),
            service(11, "0.26.1", Some(ours)),
            service(12, "0.26.0", Some(other)),
        ];
        assert_eq!(
            pick_adopted(&processes, ours, ours, None),
            Some((11, Some("0.26.1".to_string())))
        );
        // `--state-dir=…` is the same pin.
        let joined = vec![(
            13,
            words(&[
                "node",
                &runtime("0.26.1"),
                "run",
                &format!("--state-dir={ours}"),
            ]),
        )];
        assert_eq!(
            pick_adopted(&joined, ours, ours, None),
            Some((13, Some("0.26.1".to_string())))
        );
        // Started without a pin: it is this folder's only when this folder is the default one.
        let unpinned = vec![service(14, "0.26.1", None)];
        assert_eq!(
            pick_adopted(&unpinned, ours, ours, None),
            Some((14, Some("0.26.1".to_string())))
        );
        assert_eq!(pick_adopted(&unpinned, other, ours, None), None);
        // A command line with no version: the PID, and the version unknown.
        let shim = vec![(
            15,
            words(&[
                "/bin/sh",
                "/x/launch/events-daemon",
                "run",
                "--state-dir",
                ours,
            ]),
        )];
        assert_eq!(pick_adopted(&shim, ours, ours, None), Some((15, None)));
        // Two, or none, is not knowing which: nothing. The app's own child is never the adopted one.
        let two = vec![
            service(16, "0.26.1", Some(ours)),
            service(17, "0.26.0", Some(ours)),
        ];
        assert_eq!(pick_adopted(&two, ours, ours, None), None);
        assert_eq!(
            pick_adopted(&two, ours, ours, Some(17)),
            Some((16, Some("0.26.1".to_string())))
        );
        assert_eq!(pick_adopted(&[], ours, ours, None), None);
        let status = vec![(
            18,
            words(&["node", &runtime("0.26.1"), "status", "--state-dir", ours]),
        )];
        assert_eq!(pick_adopted(&status, ours, ours, None), None);
    }

    #[test]
    fn an_adopted_service_is_never_given_the_installed_version() {
        let installed = Observation {
            installed_version: Some("0.27.0".into()),
            ..seen(Running, Process::NoneRecorded)
        };
        let after = recorded(&fresh(), Adopt, now());
        assert_eq!(after.version, None);
        // Unknown, so nothing to offer: no newer version, no "Restart to use it".
        assert_eq!(newer_version(&after, &installed), None);
        // Known from its command line, and older: reported.
        let known = ServiceRecord {
            version: Some("0.26.1".into()),
            ..after.clone()
        };
        assert_eq!(newer_version(&known, &installed).as_deref(), Some("0.27.0"));
        assert_eq!(
            decide(&known, &installed, now()),
            Nothing,
            "only reported (D5)"
        );
        // With its PID found: alive is nothing; gone with no marker is a crash, restarted as the app's own (D4 as
        // amended 2026-11-20), never a restart on the version (D5).
        let with_pid = ServiceRecord {
            pid: Some(PID),
            ..known
        };
        assert_eq!(
            decide(&with_pid, &seen(Running, Process::Alive), now()),
            Nothing
        );
        assert_eq!(
            decide(&with_pid, &seen(NotRunning, Process::Alive), now()),
            Nothing
        );
        assert_eq!(
            decide(&with_pid, &seen(NotRunning, Process::Gone), now()),
            Restart {
                after: Duration::from_secs(1)
            }
        );
    }

    #[test]
    fn an_installed_version_newer_than_the_running_one_restarts_an_app_started_service() {
        let newer = Observation {
            installed_version: Some("0.27.0".into()),
            ..seen(Running, Process::Alive)
        };
        assert_eq!(decide(&app_started(), &newer, now()), RestartForVersion);
        assert_eq!(
            newer_version(&app_started(), &newer).as_deref(),
            Some("0.27.0")
        );
        // The same version: nothing.
        assert_eq!(
            decide(&app_started(), &seen(Running, Process::Alive), now()),
            Nothing
        );
        assert_eq!(
            newer_version(&app_started(), &seen(Running, Process::Alive)),
            None
        );
        // One that is not answering yet is left to start first; an unknown installed version is no reason.
        let starting = Observation {
            owner: NotRunning,
            ..newer.clone()
        };
        assert_eq!(decide(&app_started(), &starting, now()), Nothing);
        let unknown = Observation {
            installed_version: None,
            ..newer.clone()
        };
        assert_eq!(decide(&app_started(), &unknown, now()), Nothing);
    }

    #[test]
    fn an_installed_version_newer_than_the_running_one_only_reports_on_an_adopted_one() {
        let newer = Observation {
            installed_version: Some("0.27.0".into()),
            ..seen(Running, Process::NoneRecorded)
        };
        assert_eq!(decide(&adopted(), &newer, now()), Nothing);
        assert_eq!(newer_version(&adopted(), &newer).as_deref(), Some("0.27.0"));
        assert_eq!(
            newer_version(&adopted(), &seen(Running, Process::NoneRecorded)),
            None
        );
    }

    #[test]
    fn not_wanted_does_nothing() {
        let off = ServiceRecord {
            wanted: false,
            ..app_started()
        };
        let processes = [
            Process::NoneRecorded,
            Process::Alive,
            Process::Exited(ChildExit::Code(0)),
            Process::Exited(ChildExit::Code(1)),
            Process::Exited(ChildExit::Signal(9)),
            Process::Gone,
        ];
        for record in [
            off.clone(),
            ServiceRecord {
                wanted: false,
                ..fresh()
            },
        ] {
            for owner in [Running, NotRunning, Unknown] {
                for process in processes {
                    for database_exists in [false, true] {
                        let observed = Observation {
                            database_exists,
                            installed_version: Some("0.27.0".into()),
                            ..seen(owner, process)
                        };
                        assert_eq!(
                            decide(&record, &observed, now()),
                            Nothing,
                            "{owner:?} {process:?}"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn append_capped_keeps_the_newest_bytes_under_one_megabyte() {
        let dir = tempfile::tempdir().expect("a folder");
        // 1.2 MB in one write: at most 1 MB is left, and it ends with the newest bytes.
        let log = dir.path().join("one.log");
        let big: Vec<u8> = (0..1_200_000u32).map(|i| b'a' + (i % 26) as u8).collect();
        append_capped(&log, &big, LOG_CAP).expect("written");
        let kept = fs::read(&log).expect("read");
        assert!(kept.len() as u64 <= LOG_CAP, "{}", kept.len());
        assert!(!kept.is_empty());
        assert!(big.ends_with(&kept));
        // 1.2 MB a line at a time: never over, the newest line last, and the oldest kept line whole.
        let lines = dir.path().join("lines.log");
        let line = |n: usize| format!("line {n:06} {}\n", "x".repeat(88));
        for n in 0..12_000 {
            append_capped(&lines, line(n).as_bytes(), LOG_CAP).expect("written");
            if n % 1000 == 999 {
                let size = fs::metadata(&lines).expect("there").len();
                assert!(size <= LOG_CAP, "{size} after line {n}");
            }
        }
        let kept = fs::read_to_string(&lines).expect("read");
        assert!(kept.len() as u64 <= LOG_CAP);
        assert!(kept.ends_with(&line(11_999)));
        assert!(kept.starts_with("line "), "the oldest line kept is whole");
        assert!(
            kept.len() as u64 >= LOG_CAP / 2 - 200,
            "only the older half is dropped: {}",
            kept.len()
        );
        // Under the cap, nothing is dropped.
        let small = dir.path().join("small.log");
        append_capped(&small, b"one\n", LOG_CAP).expect("written");
        append_capped(&small, b"two\n", LOG_CAP).expect("written");
        assert_eq!(fs::read(&small).expect("read"), b"one\ntwo\n");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&small).expect("there").permissions().mode() & 0o777;
            assert_eq!(mode, 0o600, "{mode:o}");
        }
    }

    fn words(args: &[&str]) -> Vec<String> {
        args.iter().map(|arg| arg.to_string()).collect()
    }

    #[test]
    fn is_our_service_refuses_a_reused_pid() {
        // The command line decides: `events-daemon`, by its launcher or its runtime's CLI, then `run`.
        assert!(is_service_command_line(&words(&[
            "/opt/homebrew/bin/node",
            "/home/example/.local/share/agent-communications/runtime/0.26.2-events-daemon/node_modules/@agentcomms/events-daemon/dist/cli.mjs",
            "run",
            "--config-dir",
            "/home/example/.config/agent-communications",
        ])));
        assert!(is_service_command_line(&words(&[
            "/bin/sh",
            "/home/example/.local/share/agent-communications/launch/events-daemon",
            "run",
        ])));
        for other in [
            &["/bin/sleep", "30"][..],
            &[
                "node",
                "/x/node_modules/@agentcomms/events-daemon/dist/cli.mjs",
                "status",
            ],
            &["vim", "run"],
            &["node", "/x/cli.mjs", "run", "events-daemon"],
            &["/x/not-events-daemon", "run"],
            &["/x/events-daemon"],
            &[],
        ] {
            assert!(!is_service_command_line(&words(other)), "{other:?}");
        }
        // A live process that is another program — what a reused PID is — is never ours to adopt or stop.
        #[cfg(unix)]
        {
            let mut sleep = std::process::Command::new("/bin/sleep")
                .arg("30")
                .spawn()
                .expect("sleep started");
            std::thread::sleep(Duration::from_millis(200));
            let pid = sleep.id();
            assert!(!is_our_service(pid));
            let _ = sleep.kill();
            let _ = sleep.wait();
            assert!(!is_our_service(pid), "nor once it is gone");
        }
        assert!(!is_our_service(std::process::id()), "the app itself");
        assert!(!is_our_service(0));
        assert!(!is_our_service(1));
    }

    /// A process that is `events-daemon run`: a fake launcher, started as the app starts the real one, is ours.
    #[cfg(unix)]
    #[test]
    fn is_our_service_takes_a_live_events_daemon_run() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().expect("a folder");
        let launch = dir.path().join("launch");
        fs::create_dir_all(&launch).expect("launch");
        let launcher = launch.join("events-daemon");
        fs::write(&launcher, "#!/bin/sh\nwhile :; do sleep 1; done\n").expect("a launcher");
        fs::set_permissions(&launcher, fs::Permissions::from_mode(0o700)).expect("runnable");
        let mut service = std::process::Command::new(&launcher)
            .arg("run")
            .spawn()
            .expect("started");
        let pid = service.id();
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        while !is_our_service(pid) && std::time::Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(50));
        }
        let seen = is_our_service(pid);
        let _ = service.kill();
        let _ = service.wait();
        assert!(seen, "a live events-daemon run is ours");
        assert!(!is_our_service(pid), "and, once gone, no longer");
    }

    /// The kernel lists as many PIDs as fit, and processes start between counting them and listing them: a listing
    /// that leaves too little room may have been cut short, so it is asked again with twice the room, up to a cap.
    #[test]
    fn the_process_list_grows_until_it_has_room_to_spare() {
        // A list the kernel fills from `processes`, which grows by `born` each time it is asked.
        fn kernel(mut processes: usize, born: usize) -> impl FnMut(&mut [u32]) -> Option<usize> {
            move |buffer: &mut [u32]| {
                processes = processes.saturating_add(born);
                let filled = processes.min(buffer.len());
                for (slot, pid) in buffer.iter_mut().zip(1..) {
                    *slot = pid;
                }
                Some(filled)
            }
        }
        // Counted 1000; 300 more start before the first listing, which would have been cut at 1064.
        let mut asked = Vec::new();
        let mut storm = kernel(1000, 300);
        let listed = listed_with_room(1000, PIDS_MOST, |buffer| {
            asked.push(buffer.len());
            storm(buffer)
        })
        .expect("listed");
        assert_eq!(listed.len(), 1600, "the second listing, whole");
        assert_eq!(asked, [1000 + PIDS_ROOM, 2 * (1000 + PIDS_ROOM)]);
        assert_eq!(listed.first(), Some(&1));
        // A quiet machine: one listing.
        let mut asked = 0;
        let mut quiet = kernel(500, 0);
        let listed = listed_with_room(500, PIDS_MOST, |buffer| {
            asked += 1;
            quiet(buffer)
        })
        .expect("listed");
        assert_eq!((listed.len(), asked), (500, 1));
        // Never past the cap: a list that never fits stops there, with what it gave.
        let mut endless = kernel(0, usize::MAX / 4);
        let mut sizes = Vec::new();
        let listed = listed_with_room(10, 1000, |buffer| {
            sizes.push(buffer.len());
            endless(buffer)
        })
        .expect("listed");
        assert_eq!(listed.len(), 1000);
        assert_eq!(sizes.last(), Some(&1000));
        assert!(sizes.windows(2).all(|pair| pair[1] > pair[0]), "{sizes:?}");
        // A count of nothing still leaves room, and a listing that fails is nothing.
        let mut few = kernel(3, 0);
        assert_eq!(
            listed_with_room(0, PIDS_MOST, &mut few).map(|pids| pids.len()),
            Some(3)
        );
        assert_eq!(listed_with_room(10, PIDS_MOST, |_| None), None::<Vec<u32>>);
        // A kernel that says it wrote more than the buffer holds is held to the buffer.
        let listed = listed_with_room(10, 100, |buffer: &mut [u32]| Some(buffer.len() + 50))
            .expect("listed");
        assert_eq!(listed.len(), 100);
    }

    /// A process the service forks has the service's command line until it runs another program, so a look at that
    /// moment finds two and adopts neither: the processes are read again, a moment later, a few times.
    #[test]
    fn adoption_looks_again_when_the_processes_name_no_one_service() {
        let mut looks = 0;
        let found = looked_again(|| {
            looks += 1;
            (looks == 2).then_some(7)
        });
        assert_eq!((found, looks), (Some(7), 2), "found at the second look");
        let mut looks = 0;
        let started = Instant::now();
        let found: Option<u32> = looked_again(|| {
            looks += 1;
            None
        });
        assert_eq!((found, looks), (None, ADOPT_LOOKS));
        assert!(started.elapsed() >= ADOPT_AGAIN * (ADOPT_LOOKS as u32 - 1));
        assert!(
            started.elapsed() < Duration::from_secs(2),
            "a moment, not a wait"
        );
        // One there at once is taken at once.
        let mut looks = 0;
        assert_eq!(
            looked_again(|| {
                looks += 1;
                Some(1)
            }),
            Some(1)
        );
        assert_eq!(looks, 1);
        // And the fork itself: a service and its child, before the child runs another program, are two of one command
        // line, which `pick_adopted` cannot tell apart.
        let service = words(&[
            "/bin/sh",
            "/x/runtime/0.26.1-events-daemon/node_modules/@agentcomms/events-daemon/dist/cli.mjs",
            "run",
            "--state-dir",
            "/s",
        ]);
        let forked = vec![(10, service.clone()), (11, service)];
        assert_eq!(pick_adopted(&forked, "/s", "/s", None), None);
    }

    #[test]
    fn the_kernels_process_arguments_are_read_word_by_word() {
        let mut buffer = 3i32.to_ne_bytes().to_vec();
        buffer.extend_from_slice(b"/opt/homebrew/bin/node\0\0\0\0");
        buffer
            .extend_from_slice(b"/opt/homebrew/bin/node\0/x/launch/events-daemon\0run\0HOME=/x\0");
        assert_eq!(
            procargs_words(&buffer),
            Some(words(&[
                "/opt/homebrew/bin/node",
                "/x/launch/events-daemon",
                "run"
            ]))
        );
        assert_eq!(procargs_words(&[]), None);
        assert_eq!(procargs_words(&(-1i32).to_ne_bytes()), None);
    }

    #[test]
    fn current_version_reads_the_launchers_current_file() {
        let pointer = "# The runtime the stable launcher beside this file starts, written by agent-communications. Do not edit.\ncurrent=0.26.2-events-daemon\nprevious=0.26.1-events-daemon\n";
        assert_eq!(current_version(pointer).as_deref(), Some("0.26.2"));
        assert_eq!(
            current_version("current=0.27.0-feat-0.27-events-daemon\r\n").as_deref(),
            Some("0.27.0-feat-0.27")
        );
        for bad in [
            "",
            "current=\n",
            "current=0.26.2-gmail\n",
            "previous=0.26.2-events-daemon\n",
            "current=../0.26.2-events-daemon\n",
            "current=0.26-events-daemon\n",
            "current=-events-daemon\n",
        ] {
            assert_eq!(current_version(bad), None, "{bad:?}");
        }
        // Read from the file beside the launcher.
        let dir = tempfile::tempdir().expect("a folder");
        let data = dir.path().to_string_lossy().into_owned();
        let folders = Folders {
            config_dir: format!("{data}/config"),
            state_dir: format!("{data}/state"),
            data_dir: data.clone(),
            secrets_dir: format!("{data}/secrets"),
        };
        let platform = Platform::current();
        assert_eq!(installed_version(&folders, platform), None);
        fs::create_dir_all(dir.path().join("launch")).expect("launch");
        fs::write(
            dir.path().join("launch").join("events-daemon.current"),
            pointer,
        )
        .expect("a pointer");
        assert_eq!(
            installed_version(&folders, platform).as_deref(),
            Some("0.26.2")
        );
    }

    #[test]
    fn the_record_round_trips() {
        let dir = tempfile::tempdir().expect("a folder");
        let folder = dir.path().join("nested");
        assert_eq!(load_record(&folder), ServiceRecord::default());
        let record = ServiceRecord {
            wanted: false,
            pid: Some(PID),
            started_at: Some(STARTED.into()),
            version: Some("0.26.2".into()),
            started_by_app: true,
            first_start_answered: true,
            quit_answer: Some(QuitAnswer::Stop),
            recent_failures: failures(&["2026-10-25T11:58:00.000Z"]),
        };
        save_record(&folder, &record).expect("saved");
        assert_eq!(load_record(&folder), record);
        let written: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(folder.join(RECORD_FILE)).expect("written"))
                .expect("JSON");
        assert_eq!(
            written,
            json!({
                "wanted": false,
                "pid": PID,
                "startedAt": STARTED,
                "version": "0.26.2",
                "startedByApp": true,
                "firstStartAnswered": true,
                "quitAnswer": "stop",
                "recentFailures": ["2026-10-25T11:58:00.000Z"]
            })
        );
        // Saved again: replaced, with nothing left beside it.
        save_record(&folder, &ServiceRecord::default()).expect("saved");
        assert_eq!(load_record(&folder), ServiceRecord::default());
        let names: Vec<String> = fs::read_dir(&folder)
            .expect("listed")
            .map(|entry| {
                entry
                    .expect("an entry")
                    .file_name()
                    .to_string_lossy()
                    .into_owned()
            })
            .collect();
        assert_eq!(names, [RECORD_FILE]);
        // A file the app cannot read is the default; a field a later version adds is skipped, a missing one defaulted.
        for text in ["not json", "[]", "{\"wanted\":\"yes\"}", "{\"pid\":-1}"] {
            fs::write(folder.join(RECORD_FILE), text).expect("written");
            assert_eq!(load_record(&folder), ServiceRecord::default(), "{text}");
        }
        fs::write(
            folder.join(RECORD_FILE),
            "{\"firstStartAnswered\":true,\"later\":1}",
        )
        .expect("written");
        assert_eq!(
            load_record(&folder),
            ServiceRecord {
                first_start_answered: true,
                ..ServiceRecord::default()
            }
        );
    }

    #[test]
    fn times_are_written_and_read_as_javascript_writes_them() {
        assert_eq!(iso(UNIX_EPOCH), "1970-01-01T00:00:00.000Z");
        assert_eq!(iso(now()), "2026-10-25T12:00:00.000Z");
        let leap = UNIX_EPOCH + Duration::from_millis(951_868_799_999);
        assert_eq!(iso(leap), "2000-02-29T23:59:59.999Z");
        for time in [UNIX_EPOCH, now(), leap] {
            assert_eq!(parse_iso(&iso(time)), Some(time));
        }
        assert_eq!(
            parse_iso("2026-10-25T12:00:00Z"),
            Some(now()),
            "seconds alone"
        );
        assert_eq!(
            parse_iso("2026-10-25T12:00:00.5Z"),
            Some(now() + Duration::from_millis(500))
        );
        for bad in [
            "",
            "2026-10-25",
            "2026-10-25T12:00:00",
            "2026-10-25T12:00:00+01:00",
            "2026-13-01T00:00:00.000Z",
            "2026-02-30T00:00:00.000Z",
            "2026-10-25T24:00:00.000Z",
            "2026-10-25T12:00:00.000ZZ",
            " 2026-10-25T12:00:00.000Z",
            "1969-12-31T23:59:59.000Z",
        ] {
            assert_eq!(parse_iso(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn the_clean_stop_marker_is_read_as_task_1_writes_it() {
        assert_eq!(
            parse_marker(
                "{\"version\":1,\"pid\":4242,\"at\":\"2026-10-25T11:30:00.000Z\",\"reason\":\"request\"}\n"
            ),
            Some(StopMarker {
                pid: 4242,
                at: "2026-10-25T11:30:00.000Z".into(),
                reason: StopReason::Request,
            })
        );
        for bad in [
            "",
            "not json",
            "{\"version\":2,\"pid\":4242,\"at\":\"2026-10-25T11:30:00.000Z\"}",
            "{\"version\":1,\"pid\":0,\"at\":\"2026-10-25T11:30:00.000Z\"}",
            "{\"version\":1,\"pid\":-4,\"at\":\"2026-10-25T11:30:00.000Z\"}",
            "{\"version\":1,\"pid\":\"4242\",\"at\":\"2026-10-25T11:30:00.000Z\"}",
            "{\"version\":1,\"pid\":4242,\"at\":\"yesterday\"}",
            "{\"version\":1,\"pid\":4242}",
            // Its reason is required: there is no marker without one.
            "{\"version\":1,\"pid\":4242,\"at\":\"2026-10-25T11:30:00.000Z\"}",
            "{\"version\":1,\"pid\":4242,\"at\":\"2026-10-25T11:30:00.000Z\",\"reason\":\"kill\"}",
            "{\"version\":1,\"pid\":4242,\"at\":\"2026-10-25T11:30:00.000Z\",\"reason\":1}",
            "{\"version\":1,\"pid\":4242,\"at\":\"2026-10-25T11:30:00.000Z\",\"reason\":\"Request\"}",
        ] {
            assert_eq!(parse_marker(bad), None, "{bad:?}");
        }
        assert_eq!(
            parse_marker(
                "{\"version\":1,\"pid\":4242,\"at\":\"2026-10-25T11:30:00.000Z\",\"reason\":\"signal\"}"
            )
            .map(|marker| marker.reason),
            Some(StopReason::Signal)
        );
    }

    /// A restore stops the service with its own marker (core's `backup restore`, design 2026-11-20): the switch stays on,
    /// nothing is started while the restore says it is under way, and then the service is started again at once — no
    /// wait, no failure counted — or the one the restore started is adopted. The app's own and an adopted one alike.
    #[test]
    fn a_service_stopped_for_a_restore_keeps_the_switch_on_and_runs_again_once_it_is_done() {
        let marker = |pid: u32| StopMarker {
            pid,
            at: "2026-10-25T11:30:00.000Z".into(),
            reason: StopReason::Restore,
        };
        let adopted_with_pid = ServiceRecord {
            pid: Some(PID),
            ..adopted()
        };
        for (record, gone) in [
            (app_started(), Process::Gone),
            (app_started(), Process::Exited(ChildExit::Code(0))),
            (adopted_with_pid, Process::Gone),
            (adopted(), Process::NoneRecorded),
        ] {
            let what = format!("{:?} {gone:?}", record.pid);
            let stopped = Observation {
                marker: Some(marker(PID)),
                ..seen(NotRunning, gone)
            };
            let restoring = Observation {
                restoring: true,
                ..stopped.clone()
            };
            assert_eq!(
                decide(&record, &restoring, now()),
                Nothing,
                "{what}: waits for the restore"
            );
            let action = decide(&record, &stopped, now());
            assert_eq!(action, StartAfterRestore, "{what}");
            let after = recorded(&record, action, now());
            assert!(after.wanted, "the switch stays on: {what}");
            assert!(
                after.recent_failures.is_empty(),
                "no failure counted: {what}"
            );
            assert_eq!(
                (after.pid, after.started_at.as_deref()),
                (None, None),
                "{what}"
            );
            assert!(after.first_start_answered, "{what}");
            // The restore started one already: adopted, never a second.
            let running = Observation {
                marker: Some(marker(PID)),
                ..seen(Running, gone)
            };
            let expected = if gone == Process::NoneRecorded {
                Nothing
            } else {
                Adopt
            };
            assert_eq!(decide(&record, &running, now()), expected, "{what}");
            assert_eq!(
                decide(
                    &record,
                    &Observation {
                        restoring: true,
                        ..running
                    },
                    now()
                ),
                expected,
                "{what}: one running is no restore to wait for"
            );
        }
        // A restore marker for another service is no restore of this one: a crash, as before.
        let other = Observation {
            marker: Some(marker(PID + 1)),
            ..seen(NotRunning, Process::Gone)
        };
        assert!(matches!(
            decide(&app_started(), &other, now()),
            Restart { .. }
        ));
        // While a restore is under way, nothing is started on a fresh Mac either.
        let fresh_restoring = Observation {
            restoring: true,
            ..seen(NotRunning, Process::NoneRecorded)
        };
        assert_eq!(decide(&fresh(), &fresh_restoring, now()), Nothing);
        // The marker and the restore's note, as core writes them.
        assert_eq!(
            parse_marker(
                "{\"version\":1,\"pid\":4242,\"at\":\"2026-10-25T11:30:00.000Z\",\"reason\":\"restore\"}"
            )
            .map(|marker| marker.reason),
            Some(StopReason::Restore)
        );
        let note = |at: &str| format!("{{\"version\":1,\"pid\":77,\"at\":\"{at}\"}}");
        let alive = |pid: u32| pid == 77;
        assert!(restoring_at(
            &note("2026-10-25T11:55:00.000Z"),
            now(),
            alive
        ));
        assert!(
            !restoring_at(&note("2026-10-25T11:45:00.000Z"), now(), alive),
            "a note older than ten minutes"
        );
        assert!(
            restoring_at(&note("2026-10-25T12:01:30.000Z"), now(), alive),
            "a clock a little behind the restore's"
        );
        assert!(
            !restoring_at(&note("2026-10-25T12:05:00.000Z"), now(), alive),
            "a note dated beyond two minutes ahead is stale (H1)"
        );
        assert!(
            !restoring_at(&note("2026-10-25T11:59:00.000Z"), now(), |_| false),
            "a note whose process has gone, or is not the restore, holds nothing (H1)"
        );
        assert!(!restoring_at(
            "{\"version\":2,\"pid\":77,\"at\":\"2026-10-25T11:59:00.000Z\"}",
            now(),
            alive
        ));
        assert!(!restoring_at("not a note", now(), alive));
        assert!(is_restore_command_line(&[
            "node".into(),
            "cli.mjs".into(),
            "backup".into(),
            "restore".into(),
            "20261120T101530Z-0.37.0".into(),
        ]));
        assert!(!is_restore_command_line(&["backup".into(), "list".into()]));
        let words = |line: &str| line.split(' ').map(String::from).collect::<Vec<_>>();
        for line in [
            "node cli.mjs backup --json restore 20261120T101530Z-0.37.0",
            "node cli.mjs backup --settings restore 20261120T101530Z-0.37.0",
            "node cli.mjs --json backup --replace-before-restore --settings restore before-restore",
            "node cli.mjs backup --state-dir /made/up/state restore before-restore",
        ] {
            assert!(is_restore_command_line(&words(line)), "{line}");
        }
        for line in [
            "node cli.mjs backup --json list",
            "node cli.mjs backup --reason restore create",
            "node cli.mjs restore backup",
        ] {
            assert!(!is_restore_command_line(&words(line)), "{line}");
        }
    }

    /// The same through the watchdog's looks, with a stand-in service: stopped for a restore while the restore's note is
    /// there, nothing runs; once it is gone, the next look starts it again, the switch on and no failure counted.
    #[cfg(unix)]
    #[test]
    fn after_a_restore_the_watchdog_starts_the_service_again_with_the_switch_on() {
        let fake = Fake::new();
        let mut supervisor = fake.supervisor(ServiceRecord::default());
        supervisor.tick(&fake.ctx, SystemTime::now());
        let pid = supervisor.record().pid.expect("started");
        eventually("it runs", || fake.has("running"));
        // Core's restore, a process whose command line is `backup restore`: its note first, then the clean stop.
        let mut restore = Command::new("/bin/sh")
            .args(["-c", "sleep 30; :", "backup", "restore"])
            .spawn()
            .expect("a stand-in restore");
        let events = events_dir(&fake.ctx.folders);
        let note = |at: SystemTime| {
            format!(
                "{{\"version\":1,\"pid\":{},\"at\":\"{}\"}}\n",
                restore.id(),
                iso(at)
            )
        };
        fs::write(events.join(RESTORING_FILE), note(SystemTime::now()))
            .expect("the restore's note");
        fake.mark("for-restore");
        // The fake's marker is to the second: past the start's second, so it is newer than the start.
        std::thread::sleep(Duration::from_millis(1100));
        fake.mark("stop");
        eventually("it stopped", || !fake.has("running"));
        eventually("its marker says restore", || {
            read_marker(&events).is_some_and(|marker| marker.reason == StopReason::Restore)
        });
        fake.unmark("for-restore");
        fake.unmark("run-argv");
        supervisor.tick(&fake.ctx, SystemTime::now());
        assert!(
            !fake.has("run-argv"),
            "nothing started while the restore is under way"
        );
        assert!(supervisor.record().wanted);
        // A note dated well ahead of this clock holds nothing (H1): the next look starts it again.
        fs::write(
            events.join(RESTORING_FILE),
            note(SystemTime::now() + Duration::from_secs(5 * 60)),
        )
        .expect("a note from the future");
        supervisor.tick(&fake.ctx, SystemTime::now());
        let _ = restore.kill();
        let _ = restore.wait();
        let again = supervisor.record().pid.expect("started again");
        assert_ne!(again, pid);
        eventually("it runs again", || fake.has("running"));
        let kept = load_record(&fake.app);
        assert!(kept.wanted, "the switch stays on");
        assert!(kept.recent_failures.is_empty(), "no failure counted");
        assert_eq!(supervisor.state(&fake.ctx).stopped_from_outside_at, None);
        assert!(fake.log().contains("was stopped for a restore"));
        fake.finish(&mut supervisor);
    }

    /// A note's process must still be the restore (H1): one that has ended, or another program, holds nothing.
    #[cfg(unix)]
    #[test]
    fn a_restore_note_holds_only_while_its_restore_runs() {
        let mut restore = Command::new("/bin/sh")
            .args(["-c", "sleep 30; :", "backup", "restore"])
            .spawn()
            .expect("a stand-in restore");
        let mut other = Command::new("/bin/sh")
            .args(["-c", "sleep 30; :", "backup", "list"])
            .spawn()
            .expect("another program");
        let (restore_pid, other_pid) = (restore.id(), other.id());
        eventually("its command line is read", || {
            restore_alive(restore_pid, process_args)
        });
        // The other's too: until its exec is done its command line may read as nothing, which counts as alive.
        eventually("the other's command line is read", || {
            process_args(other_pid).is_some_and(|args| args.iter().any(|word| word == "list"))
        });
        assert!(!restore_alive(other_pid, process_args), "not the restore");
        let _ = restore.kill();
        let _ = restore.wait();
        let _ = other.kill();
        let _ = other.wait();
        assert!(!restore_alive(restore_pid, process_args), "gone");
        assert!(!restore_alive(1, process_args));
        assert!(
            !restore_alive(std::process::id(), process_args),
            "the app itself"
        );
    }

    /// A stand-in for `<data>/launch/events-daemon`, in a temporary installation: `status` reads a file — or gives no
    /// answer, as on a busy Mac, when told to — `stop` asks the running one to stop through another — or, told to be
    /// deaf, says it will and does not — and `run` runs until it is asked — or crashes, or is refused as a second owner,
    /// when told to. Marked `signalled`, it ends as a SIGTERM from outside (a logout) ends the service: a marker saying
    /// `signal`, and exit 0. Nothing here is ever sent a signal. It writes what it was given beside itself. No real
    /// service is ever started.
    #[cfg(unix)]
    const FAKE_SERVICE: &str = r#"#!/bin/sh
here=$(dirname "$0")
printf '%s\n' "$1" >> "$here/calls"
case $1 in
  status)
    if [ -f "$here/mute" ]; then exit 75; fi
    if [ -f "$here/running" ]; then printf '{"owner":"running","enabled":false,"paused":false}\n'
    else printf '{"owner":"not-running"}\n'; fi
    exit 0 ;;
  stop)
    printf '%s\n' "$@" > "$here/stop-argv"
    if [ -f "$here/running" ] && [ -f "$here/deaf" ]; then printf '{"stopping":true}\n'; exit 0; fi
    if [ -f "$here/running" ]; then : > "$here/stop"; printf '{"stopping":true}\n'; exit 0; fi
    printf 'the local event service is not running\n' >&2
    exit 69 ;;
  run)
    printf '%s\n' "$@" > "$here/run-argv"
    if [ -f "$here/crash" ]; then printf 'the runtime could not start: boom\n' >&2; exit 1; fi
    if [ -f "$here/refuse" ] || [ -f "$here/lock" ]; then
      printf 'another local event service owner is already running\n' >&2; exit 78
    fi
    state=
    previous=
    for word in "$@"; do
      [ "$previous" = "--state-dir" ] && state=$word
      previous=$word
    done
    # The clean-stop marker, as the service writes it: to the second, which the tests allow for.
    marker() {
      mkdir -p "$state/events"
      printf '{"version":1,"pid":%s,"at":"%s","reason":"%s"}\n' "$$" "$(date -u +%Y-%m-%dT%H:%M:%S.000Z)" "$1" \
        > "$state/events/last-stop.json.tmp"
      mv "$state/events/last-stop.json.tmp" "$state/events/last-stop.json"
    }
    : > "$here/running"
    printf 'the service runs\n'
    while [ ! -f "$here/stop" ] && [ ! -f "$here/signalled" ]; do sleep 0.1; done
    if [ -f "$here/signalled" ]; then rm -f "$here/signalled" "$here/running"; marker signal; exit 0; fi
    rm -f "$here/stop" "$here/running"
    if [ -f "$here/for-restore" ]; then marker restore; else marker request; fi
    exit 0 ;;
esac
exit 64
"#;

    #[cfg(unix)]
    struct Fake {
        dir: tempfile::TempDir,
        ctx: RunContext,
        app: std::path::PathBuf,
    }

    #[cfg(unix)]
    impl Fake {
        fn new() -> Fake {
            use std::os::unix::fs::PermissionsExt;
            let dir = tempfile::tempdir().expect("a folder");
            let launch = dir.path().join("launch");
            fs::create_dir_all(&launch).expect("launch");
            let launcher = launch.join("events-daemon");
            fs::write(&launcher, FAKE_SERVICE).expect("a launcher");
            fs::set_permissions(&launcher, fs::Permissions::from_mode(0o700)).expect("runnable");
            fs::write(
                launch.join("events-daemon.current"),
                "current=0.26.2-events-daemon\n",
            )
            .expect("a pointer");
            let data = dir.path().to_string_lossy().into_owned();
            let ctx = RunContext {
                folders: Folders {
                    config_dir: format!("{data}/config"),
                    state_dir: format!("{data}/state"),
                    data_dir: data.clone(),
                    secrets_dir: format!("{data}/secrets"),
                },
                platform: Platform::current(),
                node: None,
            };
            let app = dir.path().join("app");
            Fake { dir, ctx, app }
        }

        fn path(&self, name: &str) -> std::path::PathBuf {
            self.dir.path().join("launch").join(name)
        }

        fn mark(&self, name: &str) {
            fs::write(self.path(name), "").expect("a mark");
        }

        fn unmark(&self, name: &str) {
            let _ = fs::remove_file(self.path(name));
        }

        fn has(&self, name: &str) -> bool {
            self.path(name).exists()
        }

        fn log(&self) -> String {
            fs::read_to_string(events_dir(&self.ctx.folders).join(LOG_FILE)).unwrap_or_default()
        }

        /// The subcommand of every time the launcher was run since the calls were last cleared, in order.
        fn calls(&self) -> Vec<String> {
            fs::read_to_string(self.path("calls"))
                .unwrap_or_default()
                .lines()
                .map(str::to_string)
                .collect()
        }

        fn supervisor(&self, record: ServiceRecord) -> Supervisor {
            Supervisor::new(record, Some(self.app.clone()), Platform::current())
        }

        /// How many times the events CLI's `stop` was run since the calls were last cleared.
        fn stops(&self) -> usize {
            self.calls().iter().filter(|call| *call == "stop").count()
        }

        /// Stops whatever the test left running.
        fn finish(&self, supervisor: &mut Supervisor) {
            self.mark("stop");
            if let Some(mut child) = supervisor.child.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }

    #[cfg(unix)]
    fn eventually(what: &str, mut check: impl FnMut() -> bool) {
        let deadline = std::time::Instant::now() + Duration::from_secs(20);
        while !check() {
            assert!(std::time::Instant::now() < deadline, "{what}, in time");
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    #[cfg(unix)]
    #[test]
    fn the_service_starts_detached_with_the_pins_and_the_switch_stops_it_through_the_cli() {
        use std::os::unix::fs::PermissionsExt;
        let fake = Fake::new();
        let mut supervisor = fake.supervisor(ServiceRecord::default());
        supervisor.tick(&fake.ctx, SystemTime::now());
        let pid = supervisor.record().pid.expect("started");
        assert!(supervisor.record().started_by_app);
        assert!(supervisor.record().first_start_answered);
        assert_eq!(supervisor.record().version.as_deref(), Some("0.26.2"));
        // Its own process group, so it outlives the app and a terminal's signals never reach it.
        // SAFETY: getpgid takes a PID and touches no memory.
        assert_eq!(
            unsafe { libc::getpgid(pid as libc::pid_t) },
            pid as libc::pid_t
        );
        let events = events_dir(&fake.ctx.folders);
        let mode = fs::metadata(&events).expect("made").permissions().mode() & 0o777;
        assert_eq!(mode, 0o700, "{mode:o}");
        eventually("it runs", || fake.has("running"));
        // `run`, then the four pins, and nothing else: no `--json`, no shell.
        let mut expected = vec!["run".to_string()];
        expected.extend(fake.ctx.folders.pins());
        let argv = fs::read_to_string(fake.path("run-argv")).expect("its words");
        assert_eq!(argv.lines().collect::<Vec<_>>(), expected);
        // Its output, and the app's own line, in the log.
        eventually("its output is in the log", || {
            fake.log().contains("the service runs\n")
        });
        assert!(fake.log().contains(&format!(
            "Agent Comms started the event service (process {pid})."
        )));
        supervisor.tick(&fake.ctx, SystemTime::now());
        let state = supervisor.state(&fake.ctx);
        assert_eq!(state.status, EventServiceStatus::Running);
        assert_eq!(state.started_by.as_deref(), Some("app"));
        assert_eq!(state.version.as_deref(), Some("0.26.2"));
        assert_eq!(state.since, supervisor.record().started_at);
        assert_eq!(state.newer_version, None);
        assert!(supervisor.app_service_running());
        assert_eq!(load_record(&fake.app).pid, Some(pid), "kept");
        // Off: through the events CLI's `stop`, and it is gone, and forgotten.
        supervisor.set_wanted(false);
        supervisor.tick(&fake.ctx, SystemTime::now());
        let stop = fs::read_to_string(fake.path("stop-argv")).expect("stop was asked");
        assert_eq!(stop.lines().take(2).collect::<Vec<_>>(), ["stop", "--json"]);
        assert!(!fake.has("running"));
        assert!(supervisor.child.is_none());
        assert!(fake.log().contains(&format!(
            "The event service's switch was turned off, so Agent Comms stops the event service (process {pid}, which Agent Comms started).\n"
        )));
        let state = supervisor.state(&fake.ctx);
        assert_eq!(state.status, EventServiceStatus::Stopped);
        assert!(!state.wanted);
        assert_eq!(state.stopped_from_outside_at, None, "the app's own stop");
        let kept = load_record(&fake.app);
        assert!(!kept.wanted);
        assert_eq!(kept.pid, None);
        // Off, the watchdog starts nothing.
        fake.unmark("run-argv");
        supervisor.tick(&fake.ctx, SystemTime::now());
        assert!(!fake.has("run-argv"));
        fake.finish(&mut supervisor);
    }

    /// A service that does not stop when the switch is turned off is asked once more, through the events CLI's `stop`,
    /// and then said not to have stopped: never sent a signal (the owner, 2026-11-28). The app keeps knowing it, asks
    /// nothing more by itself, and the switch's off asks again, when the person tries again.
    #[cfg(unix)]
    #[test]
    fn a_service_that_does_not_stop_is_asked_twice_never_signalled_and_said_not_to_have_stopped() {
        let fake = Fake::new();
        let mut supervisor = fake
            .supervisor(ServiceRecord::default())
            .with_stop_wait(Duration::from_millis(600));
        supervisor.tick(&fake.ctx, SystemTime::now());
        eventually("it runs", || fake.has("running"));
        let pid = supervisor.record().pid.expect("started");
        supervisor.tick(&fake.ctx, SystemTime::now());
        fake.mark("deaf");
        fake.unmark("calls");
        supervisor.set_wanted(false);
        supervisor.tick(&fake.ctx, SystemTime::now());
        assert_eq!(fake.stops(), 2, "asked, then asked once more");
        assert!(fake.has("running"), "still running: nothing ended it");
        assert_eq!(supervisor.process(), Process::Alive);
        let state = supervisor.state(&fake.ctx);
        assert!(state.did_not_stop);
        assert!(!state.wanted);
        assert_eq!(state.status, EventServiceStatus::Running);
        assert_eq!(supervisor.record().pid, Some(pid), "still known");
        assert!(
            load_record(&fake.app).started_at.is_some(),
            "kept, so the app's next run asks again"
        );
        assert!(fake.log().contains(&format!(
            "The event service (process {pid}, which Agent Comms started) did not stop when Agent Comms asked it twice. Agent Comms sends it no signal.\n"
        )));
        // The watchdog does not ask again by itself.
        fake.unmark("calls");
        supervisor.tick(&fake.ctx, SystemTime::now());
        assert_eq!(fake.stops(), 0);
        assert!(supervisor.state(&fake.ctx).did_not_stop);
        // Try again is the switch's off once more: stopping, and this time it listens.
        fake.unmark("deaf");
        supervisor.set_wanted(false);
        let state = supervisor.state(&fake.ctx);
        assert!(!state.did_not_stop);
        assert_eq!(state.status, EventServiceStatus::Stopping);
        supervisor.tick(&fake.ctx, SystemTime::now());
        assert_eq!(fake.stops(), 1);
        assert!(!fake.has("running"));
        let state = supervisor.state(&fake.ctx);
        assert!(!state.did_not_stop);
        assert_eq!(state.status, EventServiceStatus::Stopped);
        assert_eq!(load_record(&fake.app).started_at, None, "and forgotten");
        fake.finish(&mut supervisor);
    }

    /// One that does not stop and later goes by itself, with the switch off: forgotten at the next look, and no longer
    /// said not to have stopped.
    #[cfg(unix)]
    #[test]
    fn a_service_that_did_not_stop_and_then_went_is_forgotten() {
        let fake = Fake::new();
        let mut supervisor = fake
            .supervisor(ServiceRecord::default())
            .with_stop_wait(Duration::from_millis(300));
        supervisor.tick(&fake.ctx, SystemTime::now());
        eventually("it runs", || fake.has("running"));
        fake.mark("deaf");
        supervisor.set_wanted(false);
        supervisor.tick(&fake.ctx, SystemTime::now());
        assert!(supervisor.state(&fake.ctx).did_not_stop);
        fake.mark("stop");
        eventually("it goes", || !fake.has("running"));
        eventually("its process ends", || {
            matches!(supervisor.process(), Process::Exited(_))
        });
        supervisor.tick(&fake.ctx, SystemTime::now());
        let state = supervisor.state(&fake.ctx);
        assert!(!state.did_not_stop);
        assert_eq!(state.status, EventServiceStatus::Stopped);
        assert_eq!(supervisor.record().started_at, None);
        fake.finish(&mut supervisor);
    }

    /// A newer version installed, and the app's own service does not stop for it: asked twice, never signalled, said not
    /// to have stopped, and not asked again at every look. Try again — Restart to use it — asks again.
    #[cfg(unix)]
    #[test]
    fn a_version_restart_whose_service_does_not_stop_is_said_and_not_asked_again_at_every_look() {
        let fake = Fake::new();
        let mut supervisor = fake
            .supervisor(ServiceRecord::default())
            .with_stop_wait(Duration::from_millis(300));
        supervisor.tick(&fake.ctx, SystemTime::now());
        eventually("it runs", || fake.has("running"));
        supervisor.tick(&fake.ctx, SystemTime::now());
        let pid = supervisor.record().pid.expect("started");
        fs::write(
            fake.path("events-daemon.current"),
            "current=0.27.0-events-daemon\n",
        )
        .expect("a newer version");
        fake.mark("deaf");
        fake.unmark("calls");
        supervisor.tick(&fake.ctx, SystemTime::now());
        assert_eq!(fake.stops(), 2);
        assert!(fake.has("running"));
        assert_eq!(
            supervisor.record().pid,
            Some(pid),
            "the old one, still known"
        );
        let state = supervisor.state(&fake.ctx);
        assert!(state.did_not_stop);
        assert!(state.wanted);
        // Not asked again at the next look.
        fake.unmark("calls");
        supervisor.tick(&fake.ctx, SystemTime::now());
        assert_eq!(fake.stops(), 0);
        assert!(supervisor.state(&fake.ctx).did_not_stop);
        // Restart to use it asks again; heard this time, the version installed now starts.
        fake.unmark("deaf");
        supervisor.restart();
        assert!(!supervisor.state(&fake.ctx).did_not_stop);
        supervisor.tick(&fake.ctx, SystemTime::now());
        assert_eq!(fake.stops(), 1);
        let again = supervisor.record().pid.expect("started again");
        assert_ne!(again, pid);
        assert_eq!(supervisor.record().version.as_deref(), Some("0.27.0"));
        eventually("the new one runs", || fake.has("running"));
        supervisor.set_wanted(false);
        supervisor.tick(&fake.ctx, SystemTime::now());
        fake.finish(&mut supervisor);
    }

    /// Quit's Stop it, with a service that does not stop: asked twice, never signalled, and still known, so the app's
    /// next run finds the service it started rather than one to adopt.
    #[cfg(unix)]
    #[test]
    fn quitting_with_a_service_that_does_not_stop_asks_twice_and_keeps_it_known() {
        let fake = Fake::new();
        let mut supervisor = fake
            .supervisor(ServiceRecord::default())
            .with_stop_wait(Duration::from_millis(300));
        supervisor.tick(&fake.ctx, SystemTime::now());
        eventually("it runs", || fake.has("running"));
        let pid = supervisor.record().pid.expect("started");
        fake.mark("deaf");
        fake.unmark("calls");
        supervisor.stop_for_quit(&fake.ctx);
        assert_eq!(fake.stops(), 2);
        assert!(fake.has("running"));
        let kept = load_record(&fake.app);
        assert_eq!(kept.pid, Some(pid));
        assert!(kept.started_by_app);
        assert!(kept.wanted);
        assert!(fake
            .log()
            .contains("did not stop when Agent Comms asked it twice"));
        fake.unmark("deaf");
        fake.finish(&mut supervisor);
    }

    /// A start the person asks for — the first-start question's Start, the switch, Try again — runs no events CLI on
    /// the command's path, where the window waits: the command records it and says the service is starting, and the
    /// watchdog's next look starts it, or adopts one running. It is starting from the click until it answers (0.27.1).
    #[cfg(unix)]
    #[test]
    fn a_requested_start_runs_no_cli_and_the_watchdogs_next_look_starts_it() {
        let fake = Fake::new();
        // A Mac where the service has run before: the first look asks first (P1), and starts nothing.
        let events = events_dir(&fake.ctx.folders);
        fs::create_dir_all(&events).expect("events");
        fs::write(events.join(DATABASE_FILE), "").expect("a database from before");
        let mut supervisor = fake.supervisor(ServiceRecord::default());
        supervisor.tick(&fake.ctx, SystemTime::now());
        assert!(supervisor.state(&fake.ctx).first_start_question);
        assert_eq!(fake.calls(), ["status"]);

        // Start: recorded and kept at once, said to be starting, and nothing run.
        fake.unmark("calls");
        supervisor.answer_first_start(true);
        assert_eq!(
            fake.calls(),
            Vec::<String>::new(),
            "no events CLI on the command's path"
        );
        assert!(
            supervisor.child.is_none(),
            "nothing started on the command's path"
        );
        let state = supervisor.state(&fake.ctx);
        assert_eq!(state.status, EventServiceStatus::Starting);
        assert!(state.wanted);
        assert!(!state.first_start_question);
        let kept = load_record(&fake.app);
        assert!(
            kept.wanted && kept.first_start_answered,
            "the answer is kept at once"
        );

        // The watchdog's next look starts it, and it is starting until it answers.
        supervisor.tick(&fake.ctx, SystemTime::now());
        assert!(supervisor.record().started_by_app);
        assert!(supervisor.child.is_some());
        assert_eq!(
            supervisor.state(&fake.ctx).status,
            EventServiceStatus::Starting
        );
        eventually("it runs", || fake.has("running"));
        assert_eq!(fake.calls(), ["status", "run"]);
        supervisor.tick(&fake.ctx, SystemTime::now());
        assert_eq!(
            supervisor.state(&fake.ctx).status,
            EventServiceStatus::Running
        );

        // Restart to use it: the same. Starting from the press; the next look stops the old one and starts the new.
        let old = supervisor.record().pid;
        fake.unmark("calls");
        supervisor.restart();
        assert_eq!(
            fake.calls(),
            Vec::<String>::new(),
            "Restart to use it runs nothing"
        );
        let state = supervisor.state(&fake.ctx);
        assert_eq!(state.status, EventServiceStatus::Starting);
        assert_eq!(state.since, None);
        supervisor.tick(&fake.ctx, SystemTime::now());
        assert!(fake
            .calls()
            .starts_with(&["status".to_string(), "stop".to_string()]));
        assert!(supervisor.record().started_by_app);
        assert_ne!(supervisor.record().pid, old, "a new one");
        eventually("the new one runs", || fake.has("running"));
        supervisor.tick(&fake.ctx, SystemTime::now());
        let state = supervisor.state(&fake.ctx);
        assert_eq!(state.status, EventServiceStatus::Running);
        assert_eq!(state.restarts, 1);

        // Off: nothing run on the command's path either. It runs until the next look stops it.
        fake.unmark("calls");
        supervisor.set_wanted(false);
        assert_eq!(
            fake.calls(),
            Vec::<String>::new(),
            "the switch's off runs nothing"
        );
        assert!(!load_record(&fake.app).wanted, "kept at once");
        let state = supervisor.state(&fake.ctx);
        assert!(!state.wanted);
        assert_eq!(
            state.status,
            EventServiceStatus::Stopping,
            "stopping, never running, until it has stopped"
        );
        assert_eq!(state.since, None);
        assert!(supervisor.stop_pending());
        supervisor.tick(&fake.ctx, SystemTime::now());
        assert!(!fake.has("running"));
        assert!(fake.calls().contains(&"stop".to_string()));
        assert_eq!(
            supervisor.state(&fake.ctx).status,
            EventServiceStatus::Stopped
        );
        assert!(!supervisor.stop_pending());

        // A terminal's service running meanwhile: the switch on again runs nothing either, and the next look adopts
        // the one running rather than starting a second.
        fake.mark("running");
        fake.unmark("calls");
        supervisor.set_wanted(true);
        assert_eq!(
            fake.calls(),
            Vec::<String>::new(),
            "the switch runs nothing"
        );
        assert_eq!(
            supervisor.state(&fake.ctx).status,
            EventServiceStatus::Starting
        );
        supervisor.tick(&fake.ctx, SystemTime::now());
        assert_eq!(fake.calls(), ["status"], "adopted, not started twice");
        let state = supervisor.state(&fake.ctx);
        assert_eq!(state.status, EventServiceStatus::Running);
        assert_eq!(state.started_by.as_deref(), Some("terminal"));
        fake.unmark("running");
        fake.finish(&mut supervisor);

        // Try again, after giving up: the same.
        let gave_up = ServiceRecord {
            recent_failures: (0..5)
                .map(|n| iso(SystemTime::now() - Duration::from_secs(60 * n)))
                .collect(),
            ..ServiceRecord::default()
        };
        fake.unmark("stop");
        let mut retried = fake.supervisor(gave_up);
        assert_eq!(retried.state(&fake.ctx).status, EventServiceStatus::GaveUp);
        fake.unmark("calls");
        retried.retry();
        assert_eq!(fake.calls(), Vec::<String>::new(), "Try again runs nothing");
        assert_eq!(
            retried.state(&fake.ctx).status,
            EventServiceStatus::Starting
        );
        assert!(retried.record().recent_failures.is_empty());
        retried.tick(&fake.ctx, SystemTime::now());
        assert!(retried.record().started_by_app, "started at the next look");
        eventually("it runs", || fake.has("running"));
        fake.finish(&mut retried);
    }

    /// A start asked for that fails — here a launcher others may change, which the app refuses to run (DA16) — goes
    /// the way a failed start always has: starting while its retry waits, then the waits, then giving up.
    #[cfg(unix)]
    #[test]
    fn a_requested_start_that_fails_waits_as_any_failed_start_does() {
        use std::os::unix::fs::PermissionsExt;
        let fake = Fake::new();
        fs::set_permissions(
            fake.path("events-daemon"),
            fs::Permissions::from_mode(0o777),
        )
        .expect("open to all");
        let mut supervisor = fake.supervisor(ServiceRecord {
            wanted: false,
            first_start_answered: true,
            ..ServiceRecord::default()
        });
        supervisor.set_wanted(true);
        assert_eq!(
            supervisor.state(&fake.ctx).status,
            EventServiceStatus::Starting
        );
        let at = SystemTime::now();
        supervisor.tick(&fake.ctx, at);
        assert_eq!(supervisor.record().recent_failures.len(), 1);
        assert_eq!(
            supervisor.restart_due,
            Some(at + Duration::from_secs(1)),
            "1 s, as any failed start"
        );
        assert_eq!(
            supervisor.state(&fake.ctx).status,
            EventServiceStatus::Starting
        );
        fake.finish(&mut supervisor);
    }

    /// While the watchdog is looking, a command does not wait for it: the window is told what the request comes to
    /// from what it was last told. That is what the supervisor says once the request is recorded, in every state.
    #[test]
    fn what_a_busy_watchdog_says_a_request_comes_to_is_what_it_then_reports() {
        let folders = tempfile::tempdir().expect("a folder");
        let data = folders.path().to_string_lossy().into_owned();
        let ctx = RunContext {
            folders: Folders {
                config_dir: format!("{data}/config"),
                state_dir: format!("{data}/state"),
                data_dir: data.clone(),
                secrets_dir: format!("{data}/secrets"),
            },
            platform: Platform::current(),
            node: None,
        };
        let platform = if Platform::current() == Platform::Windows {
            Platform::MacOs
        } else {
            Platform::current()
        };
        let made = |name: &str| -> Supervisor {
            let with = |record: ServiceRecord| Supervisor::new(record, None, platform);
            match name {
                "stopped" => {
                    let mut supervisor = with(fresh());
                    supervisor.owner = NotRunning;
                    supervisor
                }
                "asking" => {
                    let mut supervisor = with(fresh());
                    supervisor.owner = NotRunning;
                    supervisor.first_start_question = true;
                    supervisor
                }
                "gave up" => with(ServiceRecord {
                    recent_failures: (0..5)
                        .map(|n| iso(now() - Duration::from_secs(60 * n)))
                        .collect(),
                    ..fresh()
                }),
                "restart waits" => {
                    let mut supervisor = with(fresh());
                    supervisor.owner = NotRunning;
                    supervisor.restart_due = Some(now() + Duration::from_secs(5));
                    supervisor
                }
                "adopted, older" => {
                    let mut supervisor = with(adopted());
                    supervisor.owner = Running;
                    supervisor.installed_version = Some("0.27.0".into());
                    supervisor.restarts = 2;
                    supervisor.last_restart_at = Some(STARTED.into());
                    supervisor
                }
                "stopped from outside" => {
                    let mut supervisor = with(ServiceRecord {
                        wanted: false,
                        first_start_answered: true,
                        ..fresh()
                    });
                    supervisor.owner = NotRunning;
                    supervisor.stopped_from_outside_at = Some(STARTED.into());
                    supervisor
                }
                "windows" => Supervisor::new(fresh(), None, Platform::Windows),
                _ => unreachable!("{name}"),
            }
        };
        let requests = [
            Request::Switch(true),
            Request::Switch(false),
            Request::Retry,
            Request::Restart,
            Request::FirstStart(true),
            Request::FirstStart(false),
        ];
        for name in [
            "stopped",
            "asking",
            "gave up",
            "restart waits",
            "adopted, older",
            "stopped from outside",
            "windows",
        ] {
            for request in requests {
                let mut supervisor = made(name);
                let before = supervisor.state(&ctx);
                supervisor.request(request);
                assert_eq!(
                    requested_state(&before, request),
                    supervisor.state(&ctx),
                    "{name}, {request:?}"
                );
            }
        }
        // And what each comes to, in words: a start is starting, unless it runs; off is stopping while the service is
        // known to run or to be starting, and stopped at once when nothing runs.
        let stopped = made("stopped").state(&ctx);
        let asking = made("asking").state(&ctx);
        let gave_up = made("gave up").state(&ctx);
        let waiting = made("restart waits").state(&ctx);
        assert_eq!(waiting.status, EventServiceStatus::Starting);
        let running = made("adopted, older").state(&ctx);
        assert_eq!(running.status, EventServiceStatus::Running);
        let after = |state: &EventServiceState, request| requested_state(state, request).status;
        assert_eq!(
            after(&stopped, Request::FirstStart(true)),
            EventServiceStatus::Starting
        );
        assert_eq!(
            after(&running, Request::Switch(true)),
            EventServiceStatus::Running
        );
        assert_eq!(
            after(&running, Request::Restart),
            EventServiceStatus::Starting
        );
        assert_eq!(
            after(&running, Request::Switch(false)),
            EventServiceStatus::Stopping
        );
        assert_eq!(
            after(&waiting, Request::Switch(false)),
            EventServiceStatus::Stopping
        );
        // Nothing runs: Not now, the switch off after giving up, or when stopped, say stopped at once, the stop still
        // recorded for the watchdog's next look.
        assert_eq!(
            after(&asking, Request::FirstStart(false)),
            EventServiceStatus::Stopped
        );
        assert_eq!(
            after(&stopped, Request::FirstStart(false)),
            EventServiceStatus::Stopped
        );
        assert_eq!(
            after(&gave_up, Request::Switch(false)),
            EventServiceStatus::Stopped
        );
        let mut not_now = made("asking");
        not_now.answer_first_start(false);
        assert!(not_now.stop_pending(), "the stop is still recorded");
        assert_eq!(not_now.state(&ctx).status, EventServiceStatus::Stopped);
        // A service known to run, by what `status` last said, is stopping, whatever was shown.
        let mut answering = made("stopped");
        answering.owner = Running;
        answering.set_wanted(false);
        assert_eq!(answering.state(&ctx).status, EventServiceStatus::Stopping);
    }

    /// A context with folders of its own and no launcher: nothing in it can run.
    fn bare_context() -> (tempfile::TempDir, RunContext) {
        let folders = tempfile::tempdir().expect("a folder");
        let data = folders.path().to_string_lossy().into_owned();
        let ctx = RunContext {
            folders: Folders {
                config_dir: format!("{data}/config"),
                state_dir: format!("{data}/state"),
                data_dir: data.clone(),
                secrets_dir: format!("{data}/secrets"),
            },
            platform: Platform::current(),
            node: None,
        };
        (folders, ctx)
    }

    /// The app as it holds the service, with a supervisor that runs nothing, and the state it first publishes.
    fn held_service(record: ServiceRecord, ctx: &RunContext) -> EventService {
        let service = EventService::default();
        *lock(&service.supervisor) = Some(Supervisor::new(record, None, Platform::MacOs));
        held_work(&service, ctx, lock(&service.supervisor), |_, _| {}).expect("published");
        service
    }

    /// Once Quit is pressed nothing is started, unless the person answers Keep running: a start the watchdog was about
    /// to make waits, and counts as the app's service, so Quit asks about it rather than quitting past it. Keep running
    /// makes it before the app quits; Stop it, or no answer, never does.
    #[cfg(unix)]
    #[test]
    fn nothing_starts_after_quit_is_pressed_unless_keep_running_is_answered() {
        let fake = Fake::new();
        let quit_pressed = Arc::new(AtomicBool::new(false));
        let mut supervisor = fake
            .supervisor(ServiceRecord::default())
            .sharing_quit(quit_pressed.clone());
        // The watchdog's first look would start it, but Quit was pressed a moment before.
        quit_pressed.store(true, Ordering::SeqCst);
        supervisor.tick(&fake.ctx, SystemTime::now());
        assert_eq!(fake.calls(), ["status"], "nothing started");
        assert!(supervisor.child.is_none());
        assert!(supervisor.start_pending(), "the start waits");
        assert!(supervisor.asks_at_quit(), "and counts as the app's service");
        assert_eq!(quit_route(supervisor.asks_at_quit(), None), QuitRoute::Ask);
        // Looked at again while the question is open: still nothing.
        supervisor.tick(&fake.ctx, SystemTime::now());
        assert!(!fake.calls().contains(&"run".to_string()));
        // Keep running: the start is made, before the app quits, and nothing after.
        supervisor.start_before_quit(&fake.ctx, SystemTime::now());
        assert!(supervisor.child.is_some(), "Keep running made it");
        eventually("it runs", || fake.has("running"));
        assert!(quit_pressed.load(Ordering::SeqCst), "Quit still holds");
        assert!(!supervisor.start_pending());
        assert!(supervisor.asks_at_quit());
        fake.finish(&mut supervisor);

        // A start asked for, and Quit with Stop it: never made; the switch stays on, for the next run.
        fake.unmark("stop");
        fake.unmark("calls");
        let quit_pressed = Arc::new(AtomicBool::new(false));
        let mut stopped = fake
            .supervisor(ServiceRecord {
                wanted: false,
                ..ServiceRecord::default()
            })
            .sharing_quit(quit_pressed.clone());
        stopped.set_wanted(true);
        assert!(stopped.asks_at_quit(), "a start asked for is asked about");
        quit_pressed.store(true, Ordering::SeqCst);
        stopped.stop_for_quit(&fake.ctx);
        stopped.tick(&fake.ctx, SystemTime::now());
        assert!(!fake.calls().contains(&"run".to_string()), "never made");
        assert!(stopped.child.is_none());
        assert!(stopped.record().wanted, "for this run only");
        fake.finish(&mut stopped);
    }

    /// What Quit reads of a start the app has not made yet: it asks; with Keep running remembered, a thread makes the
    /// start before quitting; with Stop it remembered, nothing is started.
    #[test]
    fn quit_asks_about_a_start_not_yet_made() {
        let (_folders, ctx) = bare_context();
        let service = held_service(fresh(), &ctx);
        assert_eq!(
            quit_plan(&service),
            QuitRoute::Quit,
            "nothing asked for, nothing running"
        );
        held_work(
            &service,
            &ctx,
            lock(&service.supervisor),
            |supervisor, _| supervisor.answer_first_start(true),
        )
        .expect("recorded");
        assert!(lock(&service.shown).app_service_running);
        assert_eq!(quit_plan(&service), QuitRoute::Ask);
        for (answer, route) in [
            (QuitAnswer::Keep, QuitRoute::Later),
            (QuitAnswer::Stop, QuitRoute::StopThenQuit),
        ] {
            held_work(
                &service,
                &ctx,
                lock(&service.supervisor),
                |supervisor, _| supervisor.remember_quit(answer),
            )
            .expect("kept");
            assert_eq!(quit_plan(&service), route, "{answer:?}");
        }
    }

    /// The switch turned off while the watchdog holds the supervisor, looking, and Quit pressed before it lets go:
    /// Quit reads what waits beside the supervisor, so the stop is done first, never lost. A start asked for in that
    /// moment, the switch or the first-start question's Start, is recorded before Quit chooses too.
    #[test]
    fn a_request_waiting_beside_a_busy_supervisor_is_recorded_before_quit_chooses() {
        let (_folders, ctx) = bare_context();
        let service = held_service(fresh(), &ctx);
        {
            // The app's own service runs, and Keep running was remembered: Quit would quit, and leave it running.
            let mut shown = lock(&service.shown);
            shown.app_service_running = true;
            shown.quit_answer = Some(QuitAnswer::Keep);
        }
        assert_eq!(quit_plan(&service), QuitRoute::Quit);
        let looking = lock(&service.supervisor);
        let (state, changed) = asked(&service, &ctx, Request::Switch(false)).expect("answered");
        assert!(!state.wanted);
        assert!(!changed, "told by the answer, not by an event");
        assert_eq!(lock(&service.requests).as_slice(), [Request::Switch(false)]);
        assert!(
            lock(&service.shown).stop_pending,
            "Quit reads it without the supervisor"
        );
        // Quit, while the watchdog still looks: chosen once the request is recorded, on a thread.
        assert_eq!(quit_plan(&service), QuitRoute::Later);
        drop(looking);
        held_work(&service, &ctx, lock(&service.supervisor), |_, _| {}).expect("recorded");
        assert!(lock(&service.requests).is_empty());
        assert_eq!(quit_plan(&service), QuitRoute::StopThenQuit);
        let supervisor = lock(&service.supervisor);
        let supervisor = supervisor.as_ref().expect("a supervisor");
        assert!(
            !supervisor.record().wanted,
            "the switch is off, and kept so"
        );
        assert!(supervisor.stop_pending());

        // A start asked for in that moment: no stop is said to wait, and it is recorded before Quit chooses.
        for request in [Request::Switch(true), Request::FirstStart(true)] {
            let (_folders, ctx) = bare_context();
            let service = held_service(
                ServiceRecord {
                    wanted: false,
                    ..fresh()
                },
                &ctx,
            );
            let looking = lock(&service.supervisor);
            asked(&service, &ctx, request).expect("answered");
            assert!(!lock(&service.shown).stop_pending, "{request:?}");
            assert_eq!(quit_plan(&service), QuitRoute::Later, "{request:?}");
            drop(looking);
            held_work(&service, &ctx, lock(&service.supervisor), |_, _| {}).expect("recorded");
            let supervisor = lock(&service.supervisor);
            let record = supervisor.as_ref().expect("a supervisor").record();
            assert!(record.wanted && record.first_start_answered, "{request:?}");
        }

        // With nothing waiting, a free supervisor records a request at once.
        let (_folders, ctx) = bare_context();
        let service = held_service(fresh(), &ctx);
        let (state, changed) = asked(&service, &ctx, Request::Switch(false)).expect("answered");
        assert!(!state.wanted);
        assert!(changed, "told by an event too");
        assert!(lock(&service.requests).is_empty());
    }

    /// The switch turned off, and Quit before the watchdog has stopped what runs: Quit stops it first, and asks
    /// nothing, as Keep running would keep it. The app quitting before even that, the next run's first look stops it.
    #[cfg(unix)]
    #[test]
    fn a_stop_the_switch_asked_for_is_done_before_quitting_or_at_the_next_run() {
        let shown = |stop_pending: bool| Shown {
            state: None,
            app_service_running: true,
            quit_answer: Some(QuitAnswer::Keep),
            stop_pending,
            start_pending: false,
        };
        assert_eq!(route_for(&shown(true)), QuitRoute::StopThenQuit);
        assert_eq!(route_for(&shown(false)), QuitRoute::Quit);
        let asking = Shown {
            quit_answer: None,
            ..shown(false)
        };
        assert_eq!(route_for(&asking), QuitRoute::Ask);

        let fake = Fake::new();
        let mut supervisor = fake.supervisor(ServiceRecord::default());
        supervisor.tick(&fake.ctx, SystemTime::now());
        eventually("it runs", || fake.has("running"));
        supervisor.set_wanted(false);
        assert!(supervisor.stop_pending());
        supervisor.begin_stop_for_quit();
        assert_eq!(
            supervisor.state(&fake.ctx).status,
            EventServiceStatus::Stopping
        );
        supervisor.stop_for_quit(&fake.ctx);
        assert!(!fake.has("running"), "stopped before quitting");
        assert_eq!(
            supervisor.state(&fake.ctx).status,
            EventServiceStatus::Stopped
        );
        assert!(!supervisor.stop_pending());
        let kept = load_record(&fake.app);
        assert!(!kept.wanted);
        assert_eq!(kept.started_at, None, "and forgotten");
        fake.finish(&mut supervisor);

        // The app quit with the stop not done: the record still knows the service, with the switch off.
        fake.unmark("stop");
        let mut first = fake.supervisor(ServiceRecord::default());
        first.tick(&fake.ctx, SystemTime::now());
        eventually("it runs", || fake.has("running"));
        first.set_wanted(false);
        assert_eq!(load_record(&fake.app).started_at, first.record().started_at);
        let pid = first.record().pid;
        // The next run's supervisor finishes it at its first look, through the events CLI's `stop`.
        let mut next = fake.supervisor(load_record(&fake.app));
        assert!(next.stop_pending());
        assert_eq!(
            next.state(&fake.ctx).status,
            EventServiceStatus::Stopping,
            "a stop not done yet"
        );
        next.tick(&fake.ctx, SystemTime::now());
        assert_eq!(next.state(&fake.ctx).status, EventServiceStatus::Stopped);
        assert!(!fake.has("running"));
        assert_eq!(load_record(&fake.app).pid, None);
        assert!(pid.is_some());
        // A switch that is off with nothing known is nothing to stop.
        assert!(!fake
            .supervisor(ServiceRecord {
                wanted: false,
                ..ServiceRecord::default()
            })
            .stop_pending());
        fake.finish(&mut first);
        fake.finish(&mut next);
    }

    /// The app's own service, stopped from outside: a SIGTERM — a logout, shown by the stand-in, not sent — restarts it
    /// with the switch on; a stop request at a terminal turns the switch off.
    #[cfg(unix)]
    #[test]
    fn a_signal_from_outside_restarts_the_service_and_a_stop_request_turns_the_switch_off() {
        let fake = Fake::new();
        let mut supervisor = fake.supervisor(ServiceRecord::default());
        supervisor.tick(&fake.ctx, SystemTime::now());
        eventually("it runs", || fake.has("running"));
        // The fake's marker is to the second: past the start's second, so it is newer than the start.
        std::thread::sleep(Duration::from_millis(1100));
        let pid = supervisor.record().pid.expect("started");
        // A SIGTERM from outside, as the stand-in shows one: it ends as the service does on one. Nothing is sent.
        fake.mark("signalled");
        eventually("it stops", || {
            matches!(supervisor.process(), Process::Exited(ChildExit::Code(0)))
        });
        let signalled = SystemTime::now();
        supervisor.tick(&fake.ctx, signalled);
        assert!(
            supervisor.record().wanted,
            "a logout is not the person's stop"
        );
        assert_eq!(supervisor.record().recent_failures.len(), 1);
        assert!(supervisor.restart_due.is_some());
        assert_eq!(supervisor.state(&fake.ctx).stopped_from_outside_at, None);
        // Its 1 s wait, waited for real: the record's start is then the real time the marker is compared with.
        std::thread::sleep(Duration::from_millis(1100));
        supervisor.tick(&fake.ctx, SystemTime::now());
        let again = supervisor.record().pid.expect("restarted");
        assert_ne!(again, pid);
        assert_eq!(supervisor.state(&fake.ctx).restarts, 1);
        eventually("it runs again", || fake.has("running"));
        std::thread::sleep(Duration::from_millis(1100));
        // A stop request from outside — `stop` at a terminal — is the person's: the switch turns off.
        fake.mark("stop");
        eventually("it stops", || {
            matches!(supervisor.process(), Process::Exited(ChildExit::Code(0)))
        });
        supervisor.tick(&fake.ctx, SystemTime::now());
        assert!(!supervisor.record().wanted);
        assert!(supervisor
            .state(&fake.ctx)
            .stopped_from_outside_at
            .is_some());
        fake.finish(&mut supervisor);
    }

    /// The fake service, started as a terminal starts it, for this state folder: running once it says so.
    #[cfg(unix)]
    fn from_a_terminal(fake: &Fake) -> std::process::Child {
        let child = std::process::Command::new(fake.path("events-daemon"))
            .args(["run", "--state-dir", &fake.ctx.folders.state_dir])
            .stdout(Stdio::null())
            .spawn()
            .expect("started");
        eventually("it runs", || fake.has("running"));
        fake.unmark("run-argv");
        child
    }

    /// A service the app adopted, stopped by a signal — a logout, Ctrl-C at its terminal — while the switch is on: the
    /// app starts its own after the wait, the first-start question never in its way; and one stopped by request turns
    /// the switch off (the owner, 2026-11-20, amending D4). Each decision is a line in the log, with the marker read.
    #[cfg(unix)]
    #[test]
    fn an_adopted_service_stopped_by_a_signal_is_restarted_and_one_stopped_by_request_turns_the_switch_off(
    ) {
        let fake = Fake::new();
        // The service has run on this Mac before: a database is there, and the first-start question was never asked.
        let events = events_dir(&fake.ctx.folders);
        fs::create_dir_all(&events).expect("events");
        fs::write(events.join(DATABASE_FILE), "").expect("a database from before");
        let mut terminal = from_a_terminal(&fake);
        let pid = terminal.id();
        let mut supervisor = fake.supervisor(ServiceRecord::default());
        supervisor.tick(&fake.ctx, SystemTime::now());
        assert!(!supervisor.record().started_by_app);
        assert_eq!(supervisor.record().pid, Some(pid));
        assert!(fake.log().contains(&format!(
            "Agent Comms found the event service running (process {pid}) and watches it.\n"
        )));
        // The fake's marker is to the second: past the adoption's second, so it is newer than the adoption.
        std::thread::sleep(Duration::from_millis(1100));
        // A SIGTERM from outside — Ctrl-C at its terminal — as the stand-in shows one. Nothing is sent.
        fake.mark("signalled");
        let _ = terminal.wait();
        let signalled = SystemTime::now();
        supervisor.tick(&fake.ctx, signalled);
        assert!(
            supervisor.record().wanted,
            "a signal is not the person's stop"
        );
        assert_eq!(supervisor.record().recent_failures.len(), 1);
        assert_eq!(
            supervisor.restart_due,
            Some(signalled + Duration::from_secs(1))
        );
        let state = supervisor.state(&fake.ctx);
        assert_eq!(state.status, EventServiceStatus::Starting);
        assert_eq!(state.stopped_from_outside_at, None);
        let log = fake.log();
        assert!(
            log.contains(&format!(
                "The event service (process {pid}, which Agent Comms found running) stopped after a signal (stop marker: signal, process {pid}, at "
            )),
            "{log}"
        );
        assert!(
            log.contains("); Agent Comms starts it again in 1 s.\n"),
            "{log}"
        );
        assert!(!fake.has("run-argv"), "not before its wait");
        // At its wait the app starts its own, and asks nothing first.
        supervisor.tick(&fake.ctx, signalled + Duration::from_secs(1));
        assert!(supervisor.record().started_by_app, "the app's own now");
        let state = supervisor.state(&fake.ctx);
        assert!(!state.first_start_question);
        assert_eq!(state.restarts, 1);
        eventually("the app's own runs", || fake.has("running"));
        supervisor.set_wanted(false);
        supervisor.tick(&fake.ctx, SystemTime::now());
        fake.finish(&mut supervisor);

        // Another, stopped by request — the event service's `stop` at its terminal: the switch turns off, and nothing
        // starts.
        let fake = Fake::new();
        let mut terminal = from_a_terminal(&fake);
        let pid = terminal.id();
        let mut supervisor = fake.supervisor(ServiceRecord::default());
        supervisor.tick(&fake.ctx, SystemTime::now());
        assert_eq!(supervisor.record().pid, Some(pid));
        std::thread::sleep(Duration::from_millis(1100));
        fake.mark("stop");
        let _ = terminal.wait();
        supervisor.tick(&fake.ctx, SystemTime::now());
        assert!(!supervisor.record().wanted);
        assert!(supervisor
            .state(&fake.ctx)
            .stopped_from_outside_at
            .is_some());
        assert!(supervisor.restart_due.is_none());
        assert!(!fake.has("run-argv"), "a stop by request is not restarted");
        let log = fake.log();
        assert!(
            log.contains(&format!(
                "The event service (process {pid}, which Agent Comms found running) was stopped by request (stop marker: request, process {pid}, at "
            )),
            "{log}"
        );
        assert!(
            log.contains("), so Agent Comms turned its switch off.\n"),
            "{log}"
        );
        fake.finish(&mut supervisor);
    }

    /// After a window restart the app's service is no longer its child, and on a busy Mac its command line may not be
    /// read (2026-11-20). While its PID still runs and `status` — or, with no answer, the owner lock — says the service
    /// runs, it stays the app's own: never adopted, never taken for gone, read again at each look, and said once in
    /// the log. A PID whose command line is read and is another program's is still never the app's, nor signalled.
    #[cfg(unix)]
    #[test]
    fn the_apps_own_service_whose_command_line_cannot_be_read_is_kept_and_never_adopted() {
        let fake = Fake::new();
        // The window before the restart started it.
        let mut before = fake.supervisor(ServiceRecord::default());
        before.tick(&fake.ctx, SystemTime::now());
        eventually("it runs", || fake.has("running"));
        let pid = before.record().pid.expect("started");
        // The window after: the record it kept, no child, and no command line read.
        let mut after = fake.supervisor(load_record(&fake.app));
        after.args_of = |_| None;
        for _ in 0..3 {
            after.tick(&fake.ctx, SystemTime::now());
        }
        assert!(after.record().started_by_app, "never adopted");
        assert_eq!(after.record().pid, Some(pid));
        assert_eq!(
            after.record().recent_failures.len(),
            0,
            "never taken for gone"
        );
        let state = after.state(&fake.ctx);
        assert_eq!(state.status, EventServiceStatus::Running);
        assert_eq!(state.started_by.as_deref(), Some("app"));
        assert!(after.app_service_running(), "the quit question is about it");
        let kept = format!(
            "Agent Comms could not read what process {pid} runs; it still runs and the event service is up, so Agent Comms keeps it as the service it started.\n"
        );
        let log = fake.log();
        assert_eq!(log.matches(&kept).count(), 1, "said once: {log}");
        assert!(!log.contains("found the event service running"), "{log}");
        // `status` gives no answer: the owner lock, still held, says it runs.
        fake.mark("mute");
        fs::write(events_dir(&fake.ctx.folders).join(LOCK_FILE), "").expect("the lock");
        after.tick(&fake.ctx, SystemTime::now());
        assert!(after.record().started_by_app);
        assert_eq!(after.record().pid, Some(pid));
        assert_eq!(after.state(&fake.ctx).status, EventServiceStatus::Running);
        fake.unmark("mute");
        fs::remove_file(events_dir(&fake.ctx.folders).join(LOCK_FILE)).expect("no lock");
        // Read again at the next look: its command line, readable now, says it is the service.
        after.args_of = process_args;
        after.tick(&fake.ctx, SystemTime::now());
        assert!(after.record().started_by_app);
        assert_eq!(after.kept_unread, None);

        // A recorded PID whose command line is read and is another program — a reused PID — is not the app's, though
        // the service runs: the one that runs is adopted, and the other program is sent nothing.
        let mut other = std::process::Command::new("/bin/sleep")
            .arg("30")
            .spawn()
            .expect("sleep started");
        std::thread::sleep(Duration::from_millis(200));
        let reused = ServiceRecord {
            pid: Some(other.id()),
            ..load_record(&fake.app)
        };
        let mut stranger = Supervisor::new(reused, None, Platform::current());
        stranger.tick(&fake.ctx, SystemTime::now());
        assert!(!stranger.record().started_by_app);
        assert_eq!(stranger.record().pid, Some(pid), "the service that runs");
        assert!(
            other.try_wait().expect("asked").is_none(),
            "never signalled"
        );
        let _ = other.kill();
        let _ = other.wait();

        // Stopped by request while its command line can't be read: once its PID has gone, the switch turns off.
        after.args_of = |_| None;
        after.tick(&fake.ctx, SystemTime::now());
        assert_eq!(after.kept_unread, Some(pid));
        std::thread::sleep(Duration::from_millis(1100));
        fake.mark("stop");
        eventually("it stops", || {
            matches!(before.process(), Process::Exited(ChildExit::Code(0)))
        });
        after.tick(&fake.ctx, SystemTime::now());
        assert!(!after.record().wanted);
        assert!(after.state(&fake.ctx).stopped_from_outside_at.is_some());
        assert!(fake.log().contains(&format!(
            "The event service (process {pid}, which Agent Comms started) was stopped by request (stop marker: request, process {pid}, at "
        )));
        fake.finish(&mut before);
        fake.finish(&mut after);
        fake.finish(&mut stranger);
    }

    #[cfg(unix)]
    #[test]
    fn a_crash_is_restarted_after_its_wait_and_a_start_refused_for_another_owner_is_adopted() {
        let fake = Fake::new();
        let mut supervisor = fake.supervisor(ServiceRecord::default());
        fake.mark("crash");
        let start = SystemTime::now();
        supervisor.tick(&fake.ctx, start);
        eventually("it crashes", || {
            matches!(supervisor.process(), Process::Exited(ChildExit::Code(1)))
        });
        supervisor.tick(&fake.ctx, start);
        assert_eq!(supervisor.record().recent_failures.len(), 1);
        assert_eq!(supervisor.record().pid, None);
        assert_eq!(
            supervisor.state(&fake.ctx).status,
            EventServiceStatus::Starting
        );
        assert_eq!(supervisor.next_wait(start), Duration::from_secs(1));
        // Not before its wait is over.
        fake.unmark("run-argv");
        supervisor.tick(&fake.ctx, start + Duration::from_millis(500));
        assert!(!fake.has("run-argv"));
        // Due: started again, and counted. Now a terminal's owner holds the database, so this one is refused…
        fake.unmark("crash");
        fake.mark("refuse");
        supervisor.tick(&fake.ctx, start + Duration::from_secs(2));
        assert!(supervisor.record().pid.is_some());
        assert_eq!(supervisor.state(&fake.ctx).restarts, 1);
        assert!(supervisor.state(&fake.ctx).last_restart_at.is_some());
        eventually("it is refused", || {
            matches!(supervisor.process(), Process::Exited(ChildExit::Code(78)))
        });
        // …and the one running is adopted: no restart, and no failure (Review Focus 1).
        fake.mark("running");
        supervisor.tick(&fake.ctx, start + Duration::from_secs(3));
        assert!(!supervisor.record().started_by_app);
        assert_eq!(supervisor.record().pid, None);
        assert_eq!(supervisor.record().recent_failures.len(), 1);
        let state = supervisor.state(&fake.ctx);
        assert_eq!(state.status, EventServiceStatus::Running);
        assert_eq!(state.started_by.as_deref(), Some("terminal"));
        assert!(!supervisor.app_service_running());
        fake.unmark("run-argv");
        for later in 4..7 {
            supervisor.tick(&fake.ctx, start + Duration::from_secs(later));
        }
        assert!(!fake.has("run-argv"), "an adopted service is left alone");
        assert!(fake.log().contains(
            "Agent Comms found the event service running and watches it; the one it started"
        ));
        // The terminal's service goes, with no stop by request: the switch stays on, and the app starts its own after
        // the wait the second failure gets (D4 as amended 2026-11-20).
        fake.unmark("running");
        fake.unmark("refuse");
        supervisor.tick(&fake.ctx, start + Duration::from_secs(8));
        assert!(supervisor.record().wanted);
        assert_eq!(supervisor.record().recent_failures.len(), 2);
        let state = supervisor.state(&fake.ctx);
        assert_eq!(state.status, EventServiceStatus::Starting);
        assert_eq!(state.stopped_from_outside_at, None);
        assert_eq!(
            supervisor.next_wait(start + Duration::from_secs(8)),
            Duration::from_secs(5)
        );
        assert!(!fake.has("run-argv"), "not before its wait");
        assert!(fake.log().contains(
            "The event service (which Agent Comms found running) stopped without a clean stop (no stop marker); Agent Comms starts it again in 5 s."
        ));
        supervisor.tick(&fake.ctx, start + Duration::from_secs(13));
        assert!(supervisor.record().started_by_app, "the app's own now");
        assert_eq!(supervisor.state(&fake.ctx).restarts, 2);
        eventually("it runs", || fake.has("running"));
        supervisor.set_wanted(false);
        supervisor.tick(&fake.ctx, SystemTime::now());
        fake.finish(&mut supervisor);
    }

    /// A service a terminal started, as a launcher starts it: adopted with the PID and the version its command line
    /// names, and offered "Restart to use it" only then; started any other way, its version is unknown.
    #[cfg(unix)]
    #[test]
    fn an_adopted_service_is_read_from_its_own_command_line() {
        use std::os::unix::fs::PermissionsExt;
        let fake = Fake::new();
        let terminal = |path: std::path::PathBuf| {
            fs::create_dir_all(path.parent().expect("a folder")).expect("its folder");
            fs::write(&path, "#!/bin/sh\nwhile :; do sleep 1; done\n").expect("a service");
            fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).expect("runnable");
            let child = std::process::Command::new(&path)
                .args(["run", "--state-dir", &fake.ctx.folders.state_dir])
                .spawn()
                .expect("started");
            let pid = child.id();
            eventually("it is events-daemon run", || is_our_service(pid));
            child
        };
        let mut runtime = terminal(fake.dir.path().join(
            "runtime/0.26.1-events-daemon/node_modules/@agentcomms/events-daemon/dist/cli.mjs",
        ));
        fake.mark("running");
        let mut supervisor = fake.supervisor(ServiceRecord::default());
        supervisor.tick(&fake.ctx, SystemTime::now());
        assert!(!supervisor.record().started_by_app);
        assert_eq!(supervisor.record().pid, Some(runtime.id()));
        assert_eq!(supervisor.record().version.as_deref(), Some("0.26.1"));
        let state = supervisor.state(&fake.ctx);
        assert_eq!(state.started_by.as_deref(), Some("terminal"));
        assert_eq!(state.version.as_deref(), Some("0.26.1"));
        assert_eq!(
            state.newer_version.as_deref(),
            Some("0.26.2"),
            "Restart to use it"
        );
        // It goes, killed with no clean stop: restarted, by the app, after its wait, with the switch left on (D4 as
        // amended 2026-11-20).
        let _ = runtime.kill();
        let _ = runtime.wait();
        fake.unmark("running");
        supervisor.tick(&fake.ctx, SystemTime::now());
        assert!(supervisor.record().wanted);
        assert!(supervisor.restart_due.is_some());
        assert!(!fake.has("run-argv"), "not before its wait");
        // Started without the launcher's runtime path: its version is unknown, and nothing is offered.
        let mut other = terminal(fake.dir.path().join("elsewhere/events-daemon"));
        fake.mark("running");
        let mut unknown = fake.supervisor(ServiceRecord::default());
        unknown.tick(&fake.ctx, SystemTime::now());
        assert_eq!(unknown.record().pid, Some(other.id()));
        assert_eq!(unknown.record().version, None);
        let state = unknown.state(&fake.ctx);
        assert_eq!(state.status, EventServiceStatus::Running);
        assert_eq!(state.version, None);
        assert_eq!(state.newer_version, None);
        let _ = other.kill();
        let _ = other.wait();
        fake.unmark("running");
        fake.finish(&mut supervisor);
        fake.finish(&mut unknown);
    }

    /// Restart to use it, on a service a terminal started: the app starts its own only once the old owner has let go.
    /// Its socket closes first, so `status` says it is not running while it still holds the database (Task 1): the app
    /// waits for its PID to go, when it knows it, or for its marker, newer than the stop request, when it does not.
    #[cfg(unix)]
    #[test]
    fn restart_to_use_it_waits_for_the_old_owner_to_let_go() {
        use std::os::unix::fs::PermissionsExt;
        // An owner a terminal started: it holds the lock; asked to stop, it closes its socket at once, lets go of the
        // lock half a second later, writes its marker, and ends half a second after that.
        const OWNER: &str = r#"#!/bin/sh
: > "$FAKE_HERE/lock"
: > "$FAKE_HERE/running"
while [ ! -f "$FAKE_HERE/stop" ]; do sleep 0.1; done
rm -f "$FAKE_HERE/stop" "$FAKE_HERE/running"
sleep 0.5
rm -f "$FAKE_HERE/lock"
mkdir -p "$FAKE_STATE/events"
printf '{"version":1,"pid":%s,"at":"%s","reason":"request"}\n' "$$" "$(date -u +%Y-%m-%dT%H:%M:%S.999Z)" \
  > "$FAKE_STATE/events/last-stop.json"
sleep 0.5
exit 0
"#;
        for (name, known) in [
            // As the launcher starts it: its PID is found, and waited for.
            (
                "runtime/0.26.1-events-daemon/node_modules/@agentcomms/events-daemon/dist/cli.mjs",
                true,
            ),
            // As a global install starts it: its command line names no events-daemon, so only its marker tells.
            ("bin/agent-events", false),
        ] {
            let fake = Fake::new();
            let path = fake.dir.path().join(name);
            fs::create_dir_all(path.parent().expect("a folder")).expect("its folder");
            fs::write(&path, OWNER).expect("an owner");
            fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).expect("runnable");
            let mut old = std::process::Command::new(&path)
                .args(["run", "--state-dir", &fake.ctx.folders.state_dir])
                .env("FAKE_HERE", fake.dir.path().join("launch"))
                .env("FAKE_STATE", &fake.ctx.folders.state_dir)
                .spawn()
                .expect("started");
            eventually("it holds the database", || {
                fake.has("lock") && fake.has("running")
            });
            let mut supervisor = fake.supervisor(ServiceRecord::default());
            supervisor.tick(&fake.ctx, SystemTime::now());
            assert!(!supervisor.record().started_by_app, "{name}");
            assert_eq!(supervisor.record().pid.is_some(), known, "{name}");
            supervisor.restart();
            supervisor.tick(&fake.ctx, SystemTime::now());
            assert!(
                supervisor.record().started_by_app,
                "{name}: the app's own now"
            );
            assert!(
                supervisor.record().recent_failures.is_empty(),
                "{name}: its start was not refused"
            );
            eventually("the new one runs", || fake.has("running"));
            assert_eq!(supervisor.state(&fake.ctx).restarts, 1, "{name}");
            if known {
                assert!(
                    old.try_wait().expect("asked").is_some(),
                    "{name}: the old one ended first"
                );
            }
            let _ = old.kill();
            let _ = old.wait();
            supervisor.set_wanted(false);
            supervisor.tick(&fake.ctx, SystemTime::now());
            fake.finish(&mut supervisor);
        }
    }

    /// A start that fails before the service runs — here a launcher others may change, which the app refuses to run
    /// (DA16) — waits as a crash does, 1 s, 5 s, then 30 s, and gives up at the fifth, never a flat retry.
    #[cfg(unix)]
    #[test]
    fn a_start_that_fails_waits_1s_5s_then_30s_and_gives_up_at_the_fifth() {
        use std::os::unix::fs::PermissionsExt;
        let fake = Fake::new();
        fs::set_permissions(
            fake.path("events-daemon"),
            fs::Permissions::from_mode(0o777),
        )
        .expect("open to all");
        let mut supervisor = fake.supervisor(ServiceRecord::default());
        let mut at = SystemTime::now();
        let mut waits = Vec::new();
        for attempt in 1..=5 {
            supervisor.tick(&fake.ctx, at);
            assert_eq!(supervisor.record().pid, None, "refused, attempt {attempt}");
            assert_eq!(supervisor.record().recent_failures.len(), attempt);
            let Some(due) = supervisor.restart_due else {
                waits.push(None);
                break;
            };
            waits.push(due.duration_since(at).ok().map(|wait| wait.as_secs()));
            // Not before its wait.
            supervisor.tick(&fake.ctx, at + Duration::from_millis(500));
            assert_eq!(supervisor.record().recent_failures.len(), attempt);
            at = due;
        }
        assert_eq!(waits, [Some(1), Some(5), Some(30), Some(30), None]);
        let state = supervisor.state(&fake.ctx);
        assert_eq!(state.status, EventServiceStatus::GaveUp);
        assert!(state
            .log_tail
            .iter()
            .any(|line| line.contains("Agent Comms could not start the event service")));
        assert!(!fake.has("run-argv"), "the refused launcher never ran");
        supervisor.tick(&fake.ctx, at + Duration::from_secs(3600));
        assert_eq!(
            supervisor.record().recent_failures.len(),
            5,
            "no more tries"
        );
        fake.finish(&mut supervisor);
    }

    #[cfg(unix)]
    #[test]
    fn five_quick_deaths_give_up_and_show_the_log_tail_until_try_again() {
        let fake = Fake::new();
        let mut supervisor = fake.supervisor(ServiceRecord::default());
        fake.mark("crash");
        let mut at = SystemTime::now();
        for _ in 0..5 {
            supervisor.tick(&fake.ctx, at);
            eventually("it crashes", || {
                matches!(supervisor.process(), Process::Exited(_))
            });
            supervisor.tick(&fake.ctx, at);
            at += Duration::from_secs(31);
        }
        let state = supervisor.state(&fake.ctx);
        assert_eq!(state.status, EventServiceStatus::GaveUp);
        assert!(state.wanted);
        assert_eq!(state.restarts, 4);
        assert!(state.log_tail.len() <= LOG_TAIL_LINES);
        assert!(state.log_tail.iter().any(|line| line.contains("boom")));
        assert!(state
            .log_tail
            .last()
            .is_some_and(|line| line.ends_with("so Agent Comms stopped restarting it.")));
        // What it saw, each time: the service it started, how it ended, and the marker, here none.
        assert!(state.log_tail.last().is_some_and(|line| line.contains(
            ", which Agent Comms started) stopped with exit code 1 (no stop marker). It stopped 5 times in 10 minutes"
        )));
        // No more tries, an hour later either.
        fake.unmark("run-argv");
        supervisor.tick(&fake.ctx, at + Duration::from_secs(3600));
        assert!(!fake.has("run-argv"));
        // Try again: it starts.
        fake.unmark("crash");
        supervisor.retry();
        supervisor.tick(&fake.ctx, SystemTime::now());
        assert!(supervisor.record().recent_failures.is_empty());
        eventually("it runs", || fake.has("running"));
        assert!(supervisor.state(&fake.ctx).log_tail.is_empty());
        supervisor.set_wanted(false);
        supervisor.tick(&fake.ctx, SystemTime::now());
        fake.finish(&mut supervisor);
    }

    #[cfg(unix)]
    #[test]
    fn a_recorded_pid_that_is_another_program_is_never_signalled() {
        let fake = Fake::new();
        let mut other = std::process::Command::new("/bin/sleep")
            .arg("30")
            .spawn()
            .expect("sleep started");
        std::thread::sleep(Duration::from_millis(200));
        let now = SystemTime::now();
        let record = ServiceRecord {
            pid: Some(other.id()),
            started_at: Some(iso(now - Duration::from_secs(60))),
            version: Some("0.26.2".into()),
            started_by_app: true,
            first_start_answered: true,
            ..ServiceRecord::default()
        };
        // Switched off: the CLI finds nothing running, and the PID, another program now, is sent nothing.
        let mut off = fake.supervisor(record.clone());
        off.set_wanted(false);
        off.tick(&fake.ctx, now);
        std::thread::sleep(Duration::from_millis(200));
        assert!(
            other.try_wait().expect("asked").is_none(),
            "the other program still runs"
        );
        // Watched: the app's service is gone, not adopted, and the other program is still left alone.
        let mut watched = Supervisor::new(record, None, Platform::current());
        fake.mark("crash");
        watched.tick(&fake.ctx, now);
        assert_eq!(watched.record().pid, None);
        assert_eq!(watched.record().recent_failures.len(), 1);
        assert!(watched.restart_due.is_some());
        assert!(other.try_wait().expect("asked").is_none());
        let _ = other.kill();
        let _ = other.wait();
        fake.finish(&mut watched);
        fake.finish(&mut off);
    }

    #[cfg(unix)]
    #[test]
    fn a_marker_newer_than_the_start_for_its_pid_is_a_stop_from_outside() {
        let fake = Fake::new();
        let mut ended = std::process::Command::new("true").spawn().expect("started");
        let pid = ended.id();
        let _ = ended.wait();
        let started = SystemTime::now() - Duration::from_secs(60);
        let record = ServiceRecord {
            pid: Some(pid),
            started_at: Some(iso(started)),
            version: Some("0.26.2".into()),
            started_by_app: true,
            first_start_answered: true,
            ..ServiceRecord::default()
        };
        let events = events_dir(&fake.ctx.folders);
        fs::create_dir_all(&events).expect("events");
        let at = iso(started + Duration::from_secs(30));
        fs::write(
            events.join(MARKER_FILE),
            format!("{{\"version\":1,\"pid\":{pid},\"at\":\"{at}\",\"reason\":\"request\"}}\n"),
        )
        .expect("a marker");
        let mut supervisor = fake.supervisor(record.clone());
        supervisor.tick(&fake.ctx, SystemTime::now());
        assert!(!supervisor.record().wanted);
        assert_eq!(
            supervisor
                .state(&fake.ctx)
                .stopped_from_outside_at
                .as_deref(),
            Some(at.as_str())
        );
        assert!(!fake.has("run-argv"), "a stop is not restarted");
        fake.finish(&mut supervisor);
        // A marker written just after the PID is seen gone is still read: once more, a moment later (Task 1).
        fs::remove_file(events.join(MARKER_FILE)).expect("removed");
        let late = events.join(MARKER_FILE);
        let text =
            format!("{{\"version\":1,\"pid\":{pid},\"at\":\"{at}\",\"reason\":\"request\"}}\n");
        let writer = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(300));
            fs::write(late, text).expect("a marker");
        });
        let mut read_again = fake.supervisor(record.clone());
        read_again.tick(&fake.ctx, SystemTime::now());
        writer.join().expect("written");
        assert!(!read_again.record().wanted, "read again, and stopped");
        assert!(!fake.has("run-argv"));
        fake.finish(&mut read_again);
        // With none, even after that wait, it crashed: restarted after its wait.
        fs::remove_file(events.join(MARKER_FILE)).expect("removed");
        let mut crashed = fake.supervisor(record);
        crashed.tick(&fake.ctx, SystemTime::now());
        assert!(crashed.record().wanted);
        assert_eq!(crashed.record().recent_failures.len(), 1);
        assert!(crashed.restart_due.is_some());
        fake.finish(&mut crashed);
    }

    #[test]
    fn quit_asks_only_while_a_service_the_app_started_runs_and_no_answer_is_kept() {
        assert_eq!(quit_route(false, None), QuitRoute::Quit);
        assert_eq!(quit_route(false, Some(QuitAnswer::Stop)), QuitRoute::Quit);
        assert_eq!(quit_route(false, Some(QuitAnswer::Keep)), QuitRoute::Quit);
        assert_eq!(quit_route(true, None), QuitRoute::Ask);
        assert_eq!(quit_route(true, Some(QuitAnswer::Keep)), QuitRoute::Quit);
        assert_eq!(
            quit_route(true, Some(QuitAnswer::Stop)),
            QuitRoute::StopThenQuit
        );
        // Quit pressed while it asks: asked again, every time, since the window may have missed the last one — before
        // React mounted, or across a reload. Its dialog opens once however often it is asked (Review Focus 5).
        let stopping = AtomicBool::new(false);
        for _ in 0..3 {
            assert_eq!(quit_step(QuitRoute::Ask, &stopping), QuitStep::ShowAndAsk);
        }
        assert_eq!(quit_step(QuitRoute::Quit, &stopping), QuitStep::Quit);
        // A remembered Stop it stops once: a second Quit while it stops does nothing more.
        assert_eq!(
            quit_step(QuitRoute::StopThenQuit, &stopping),
            QuitStep::StopThenQuit
        );
        assert_eq!(
            quit_step(QuitRoute::StopThenQuit, &stopping),
            QuitStep::Nothing
        );
        // However often it was asked, one answer is acted on.
        let answered = AtomicBool::new(false);
        assert!(first_answer(&answered));
        assert!(!first_answer(&answered));
        assert!(!first_answer(&answered));
    }

    /// A service a terminal started is not the app's to ask about; one the app started is, until it stops.
    #[cfg(unix)]
    #[test]
    fn the_quit_question_is_about_the_apps_own_service_and_stop_it_stops_that_one() {
        let fake = Fake::new();
        let mut supervisor = fake.supervisor(ServiceRecord::default());
        assert!(!supervisor.app_service_running());
        supervisor.tick(&fake.ctx, SystemTime::now());
        eventually("it runs", || fake.has("running"));
        assert!(supervisor.app_service_running());
        supervisor.remember_quit(QuitAnswer::Stop);
        assert_eq!(load_record(&fake.app).quit_answer, Some(QuitAnswer::Stop));
        // Stop it says it is stopping before the stop is done, never running.
        supervisor.tick(&fake.ctx, SystemTime::now());
        assert_eq!(
            supervisor.state(&fake.ctx).status,
            EventServiceStatus::Running
        );
        supervisor.begin_stop_for_quit();
        assert_eq!(
            supervisor.state(&fake.ctx).status,
            EventServiceStatus::Stopping
        );
        supervisor.stop_for_quit(&fake.ctx);
        assert!(fake.has("stop-argv"), "through the events CLI's stop");
        assert!(!fake.has("running"));
        assert!(!supervisor.app_service_running());
        // Stopped by the app, and forgotten: the switch stays on, so the next run starts it again, and the marker of
        // this clean stop is not taken for one from outside.
        let kept = load_record(&fake.app);
        assert!(kept.wanted);
        assert_eq!(kept.pid, None);
        assert_eq!(kept.started_at, None);
        // Quitting: a tick that was waiting for the lock starts nothing, as the app exits, even when a restart was due.
        fake.unmark("run-argv");
        supervisor.restart_due = Some(SystemTime::now());
        supervisor.tick(&fake.ctx, SystemTime::now() + Duration::from_secs(60));
        assert!(!fake.has("run-argv"), "nothing started while quitting");
        assert_eq!(supervisor.record().pid, None);
        assert!(
            supervisor.record().wanted,
            "for this run only: the next starts it again"
        );
        // A terminal's service: nothing of the app's runs, so Quit does not ask.
        fake.mark("running");
        let mut adopted = fake.supervisor(ServiceRecord::default());
        adopted.tick(&fake.ctx, SystemTime::now());
        assert_eq!(
            adopted.state(&fake.ctx).started_by.as_deref(),
            Some("terminal")
        );
        assert!(!adopted.app_service_running());
        fake.unmark("running");
        fake.finish(&mut supervisor);
        fake.finish(&mut adopted);
    }

    #[test]
    fn full_disk_access_is_asked_only_for_whatsapp_on_macos() {
        let never =
            || -> io::Result<()> { panic!("WhatsApp's database was opened when nothing needs it") };
        assert_eq!(
            full_disk_access_from(Platform::MacOs, false, never),
            "not-needed"
        );
        assert_eq!(
            full_disk_access_from(Platform::Linux, true, never),
            "not-needed"
        );
        assert_eq!(
            full_disk_access_from(Platform::Windows, true, never),
            "not-needed"
        );
        assert_eq!(
            full_disk_access_from(Platform::MacOs, true, || Ok(())),
            "granted"
        );
        assert_eq!(
            full_disk_access_from(Platform::MacOs, true, || Err(
                io::ErrorKind::PermissionDenied.into()
            )),
            "missing"
        );
        // macOS answers EPERM for a protected file, and EACCES for one its mode refuses: both are missing.
        #[cfg(unix)]
        for refused in [libc::EPERM, libc::EACCES] {
            assert_eq!(
                full_disk_access_from(Platform::MacOs, true, || Err(io::Error::from_raw_os_error(
                    refused
                ))),
                "missing",
                "{refused}"
            );
        }
        // Any other answer — WhatsApp's database is not there — is not one Full Disk Access would change.
        assert_eq!(
            full_disk_access_from(
                Platform::MacOs,
                true,
                || Err(io::ErrorKind::NotFound.into())
            ),
            "not-needed"
        );
        assert_eq!(
            WHATSAPP_DATABASE,
            "Library/Group Containers/group.net.whatsapp.WhatsApp.shared/ChatStorage.sqlite"
        );
        assert_eq!(
            FULL_DISK_ACCESS_PANE,
            "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles"
        );
        // An account is one `whatsapp status` lists.
        assert!(has_whatsapp_account(&json!({
            "accounts": [{ "account": "example/whatsapp", "access": { "state": "denied" } }]
        })));
        for none in [json!({ "accounts": [] }), json!({}), json!([]), json!(null)] {
            assert!(!has_whatsapp_account(&none), "{none}");
        }
    }

    #[test]
    fn windows_never_starts_the_service() {
        let windows = RunContext {
            folders: Folders {
                config_dir: r"C:\Users\example\AppData\Roaming\agent-communications".into(),
                state_dir: r"C:\Users\example\AppData\Local\agent-communications\state".into(),
                data_dir: r"C:\Users\example\AppData\Local\agent-communications".into(),
                secrets_dir: r"C:\Users\example\AppData\Local\agent-communications\secrets".into(),
            },
            platform: Platform::Windows,
            node: Some(r"C:\node\node.exe".into()),
        };
        let refused = spawn_service(&windows).expect_err("never on Windows");
        assert_eq!(refused.code, "APP_REFUSED");
        assert_eq!(refused.message, WINDOWS_LINE);
        let mut supervisor = Supervisor::new(ServiceRecord::default(), None, Platform::Windows);
        supervisor.tick(&windows, now());
        assert_eq!(supervisor.record().pid, None);
        let state = supervisor.state(&windows);
        assert_eq!(state, unavailable());
        assert!(!state.available);
        assert_eq!(state.status, EventServiceStatus::Unavailable);
    }
}
