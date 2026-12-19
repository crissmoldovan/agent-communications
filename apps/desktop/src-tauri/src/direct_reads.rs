//! The reads the app asks the running event service for itself (design 2026-11-15-app-reads-from-service, R1 to R5).
//!
//! Each events CLI read in `direct-reads.json` starts Node, loads the whole program, sends the event service one request
//! over its control socket and prints the reply's data: nearly all of its seconds are the program starting. For those
//! reads alone, only on macOS and Linux, and only to an installed event service of the release the table was checked
//! against, the app sends that same request itself, as one more client of the same socket, and reads the same reply.
//!
//! The endpoint is checked as `control/endpoint.ts` checks it: the instance record names this state folder's own
//! socket; the socket's folder is this user's, mode 0700, under folders nobody else can rename or replace; and the socket
//! is a socket, this user's, with no group or other bits. Then the app connects, within the call's own time, and the peer
//! must be this user too. Only then is the token read: 64 lowercase hex characters whose SHA-256 is the record's
//! fingerprint, held for the hello alone, wiped when dropped, and in no error, log line or result. The record and the
//! token are opened without following a link or waiting on a pipe, and must each be a plain file.
//!
//! When there is no instance record, a check fails, the connection is refused or closed before a reply, the service
//! answers `AUTH_REQUIRED` or `PROTOCOL_UNSUPPORTED`, or the call's time runs out before its request was sent, the CLI
//! runs, as before, and gives the answer the person sees today. A reply the service gave is the answer, and so is the
//! time running out once the request was sent: that is `APP_TIMEOUT`, as a slow CLI's is.

use crate::allowlist::Call;
use crate::event_service::installed_version;
use crate::ipc::{AppError, CliResult};
use crate::paths::Platform;
use crate::runner::{self, excerpt, RunContext};
use serde::Deserialize;
use serde_json::{Map, Value};
use std::collections::HashMap;
use std::sync::LazyLock;
use std::time::Duration;

/// The largest frame either way, as `control/protocol.ts`'s `MAX_CONTROL_FRAME_BYTES`.
pub const MAX_FRAME_BYTES: usize = 64 * 1024;

/// What a failure with a code core's registry does not know becomes, as the events CLI's client makes it
/// (`control/client.ts`'s `controlError`).
const UNKNOWN_CODE: &str = "BAD_DATA";

/// The one table both sides read: Rust here, and the daemon's test that holds each row to the CLI.
const TABLE_TEXT: &str = include_str!("../../direct-reads.json");

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Table {
    #[serde(rename = "$comment")]
    _comment: String,
    /// The events-daemon release, major and minor, whose answers the daemon's test checked the rows against.
    checked_against: String,
    reads: Vec<Row>,
    exits: HashMap<String, i32>,
    /// Core's `isDangerous`, as inclusive code-point ranges.
    dangerous: Vec<[u32; 2]>,
}

/// One read that goes direct: the call exactly as the window sends it, the CLI words it stands for, and the request.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Row {
    pub(crate) call: Value,
    /// Read only by the tests, which hold it to the call's own words here and to the CLI's request in the daemon's.
    #[cfg_attr(not(test), allow(dead_code))]
    pub(crate) words: Vec<String>,
    /// Sent only on macOS and Linux: on Windows every read runs the CLI.
    #[cfg_attr(not(unix), allow(dead_code))]
    pub(crate) operation: String,
    #[cfg_attr(not(unix), allow(dead_code))]
    pub(crate) args: Map<String, Value>,
}

static TABLE: LazyLock<Table> =
    LazyLock::new(|| serde_json::from_str(TABLE_TEXT).expect("direct-reads.json is valid"));

/// The row `call` goes direct by: only a call written exactly as one of the table's, so `ai list --check` or `linear list
/// --teams` never does.
pub(crate) fn row_for(call: &Call) -> Option<&'static Row> {
    let asked = serde_json::to_value(call).ok()?;
    TABLE.reads.iter().find(|row| row.call == asked)
}

/// Whether `version`, as an events-daemon launcher's `.current` names it, is of the release the rows were checked
/// against: its version part alone, `0.37.2` of `0.37.2-feat-0.37`, is `<checkedAgainst>.<patch>`.
pub(crate) fn in_checked_range(version: &str) -> bool {
    let core = version.split(['-', '+']).next().unwrap_or_default();
    let mut parts = core.split('.');
    let (Some(major), Some(minor), Some(patch), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return false;
    };
    let number = |part: &str| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit());
    number(major)
        && number(minor)
        && number(patch)
        && format!("{major}.{minor}") == TABLE.checked_against
}

/// Why the CLI runs instead. No reason carries anything a file or the service held.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FallBack {
    /// The call is not one of R1's reads.
    NotDirect,
    /// Windows, where the event service does not run.
    NotHere,
    /// No events-daemon launcher names its version, or it names one the rows were not checked against.
    VersionUnchecked,
    /// No instance record: the service is not running here.
    NoInstance,
    /// An instance record that is not one, or not a plain file.
    InstanceUnreadable,
    /// The record names another endpoint than this state folder's socket.
    EndpointElsewhere,
    /// The socket's folder is missing, not a folder, another user's, or reachable by others.
    SocketDirectory,
    /// A folder above it belongs to another user, or another user can change it.
    Ancestor,
    /// The endpoint is not a socket.
    NotSocket,
    /// The socket belongs to another user, or others may reach it.
    Socket,
    /// Nothing accepted the connection.
    Refused,
    /// The process at the other end is not this user's.
    Peer,
    /// No token to read, or one that is not a plain file.
    NoToken,
    /// A token that is not 64 lowercase hex characters.
    TokenShape,
    /// A token whose SHA-256 is not the record's fingerprint.
    TokenFingerprint,
    /// The call's time ran out before its request was sent.
    OutOfTime,
    /// The connection closed before a reply.
    Closed,
    /// The service answered `AUTH_REQUIRED`.
    AuthRequired,
    /// The service answered `PROTOCOL_UNSUPPORTED`.
    ProtocolUnsupported,
    /// A frame that is no reply: over 64 KiB, not JSON, or not of the protocol's shape.
    Unreadable,
}

/// What a direct read came to.
#[derive(Clone, Debug, PartialEq)]
pub enum Direct {
    /// The service's answer, or the time running out after the request was sent.
    Answered(CliResult),
    /// Not answered here: the CLI runs, as before.
    FallBack(FallBack),
}

/// How long the call may take: its own CLI timeout (`Words::timeout`), so a read that goes direct waits as long as the
/// CLI would. None for a call that builds no words.
pub(crate) fn timeout_of(call: &Call) -> Option<Duration> {
    call.cli_words().ok().map(|words| words.timeout)
}

/// A direct read of `call`, from the folders `ctx`'s calls are pinned to. Never panics.
pub fn read(call: &Call, ctx: &RunContext) -> Direct {
    let Some(row) = row_for(call) else {
        return Direct::FallBack(FallBack::NotDirect);
    };
    let Some(timeout) = timeout_of(call) else {
        return Direct::FallBack(FallBack::NotDirect);
    };
    if ctx.platform == Platform::Windows {
        return Direct::FallBack(FallBack::NotHere);
    }
    let checked = installed_version(&ctx.folders, ctx.platform)
        .is_some_and(|version| in_checked_range(&version));
    if !checked {
        return Direct::FallBack(FallBack::VersionUnchecked);
    }
    #[cfg(unix)]
    {
        unix::ask(
            std::path::Path::new(&ctx.folders.state_dir),
            row,
            unix::current_uid(),
            timeout,
        )
    }
    #[cfg(not(unix))]
    {
        let _ = (row, timeout);
        Direct::FallBack(FallBack::NotHere)
    }
}

/// `cli`'s way to run a call: a read of R1's straight from the service, and anything else, or a read it could not make,
/// through the CLI as `runner::run` runs it.
pub fn run(call: &Call, ctx: &RunContext) -> CliResult {
    match read(call, ctx) {
        Direct::Answered(result) => result,
        Direct::FallBack(_) => runner::run(call, ctx),
    }
}

/// Whether core's `isDangerous` holds for `character`: a control but tab and newline, or an invisible one.
fn dangerous(character: char) -> bool {
    let point = u32::from(character);
    TABLE
        .dangerous
        .iter()
        .any(|[from, to]| (*from..=*to).contains(&point))
}

/// Core's `escapeForDisplay`, which the events CLI writes a failure's words to stderr through: CRLF becomes LF, and
/// every dangerous character is written `<U+XXXX>`.
pub(crate) fn escape_for_display(text: &str) -> String {
    let mut shown = String::with_capacity(text.len());
    for character in text.replace("\r\n", "\n").chars() {
        if dangerous(character) {
            shown.push_str(&format!("<U+{:04X}>", u32::from(character)));
        } else {
            shown.push(character);
        }
    }
    shown
}

/// A failure's words as the CLI's would reach the window: escaped as the CLI writes them, then trimmed and cut as the
/// runner reads stderr (`runner::excerpt`).
fn shown(text: &str) -> String {
    excerpt(escape_for_display(text).as_bytes())
}

/// How the service's reply reads, as the CLI would have given it.
#[cfg_attr(not(unix), allow(dead_code))]
fn answered(reply: Reply) -> Direct {
    match reply {
        Reply::Data(data) => Direct::Answered(CliResult::Ok { exit: 0, data }),
        Reply::Error { code, .. } if code == "AUTH_REQUIRED" => {
            Direct::FallBack(FallBack::AuthRequired)
        }
        Reply::Error { code, .. } if code == "PROTOCOL_UNSUPPORTED" => {
            Direct::FallBack(FallBack::ProtocolUnsupported)
        }
        Reply::Error {
            code,
            message,
            hint,
        } => {
            let code = if TABLE.exits.contains_key(&code) {
                code
            } else {
                UNKNOWN_CODE.to_string()
            };
            Direct::Answered(CliResult::Failed {
                exit: TABLE.exits.get(&code).copied().unwrap_or(65),
                code,
                message: shown(&message),
                hint: hint
                    .map(|hint| shown(&hint))
                    .filter(|hint| !hint.is_empty()),
            })
        }
    }
}

#[cfg_attr(not(unix), allow(dead_code))]
fn timed_out(timeout: Duration) -> Direct {
    Direct::Answered(
        AppError::timeout(format!(
            "the event service did not answer within {} seconds",
            timeout.as_secs_f32()
        ))
        .into(),
    )
}

/// A reply to the hello or to the request.
#[cfg_attr(not(unix), allow(dead_code))]
#[derive(Clone, Debug, PartialEq)]
enum Reply {
    Data(Value),
    Error {
        code: String,
        message: String,
        hint: Option<String>,
    },
}

/// A frame read as a control reply: `{ ok: true, … }` with its fields, or `{ ok: false, error: { code, message } }`.
/// Anything else is no reply.
#[cfg_attr(not(unix), allow(dead_code))]
fn reply_of(payload: &[u8]) -> Result<(Map<String, Value>, Reply), FallBack> {
    let Ok(Value::Object(object)) = serde_json::from_slice::<Value>(payload) else {
        return Err(FallBack::Unreadable);
    };
    match object.get("ok") {
        Some(Value::Bool(true)) => {
            let data = object.get("data").cloned().unwrap_or(Value::Null);
            Ok((object, Reply::Data(data)))
        }
        Some(Value::Bool(false)) => {
            let error = object.get("error").and_then(Value::as_object);
            let text = |key: &str| error?.get(key)?.as_str().map(str::to_string);
            let (Some(code), Some(message)) = (text("code"), text("message")) else {
                return Err(FallBack::Unreadable);
            };
            let hint = text("hint");
            Ok((
                object,
                Reply::Error {
                    code,
                    message,
                    hint,
                },
            ))
        }
        _ => Err(FallBack::Unreadable),
    }
}

/// `payload` as one frame: its length, four bytes big-endian, then the bytes. None past 64 KiB.
#[cfg_attr(not(unix), allow(dead_code))]
pub(crate) fn frame(payload: &[u8]) -> Option<Vec<u8>> {
    if payload.len() > MAX_FRAME_BYTES {
        return None;
    }
    let length = u32::try_from(payload.len()).ok()?;
    let mut framed = Vec::with_capacity(4 + payload.len());
    framed.extend_from_slice(&length.to_be_bytes());
    framed.extend_from_slice(payload);
    Some(framed)
}

/// A frame's length from its header, refused past 64 KiB before anything is read or kept.
#[cfg_attr(not(unix), allow(dead_code))]
pub(crate) fn frame_length(header: [u8; 4]) -> Option<usize> {
    let length = usize::try_from(u32::from_be_bytes(header)).ok()?;
    (length <= MAX_FRAME_BYTES).then_some(length)
}

#[cfg(unix)]
mod unix {
    use super::{answered, frame, frame_length, reply_of, timed_out, Direct, FallBack, Reply, Row};
    use serde::Deserialize;
    use serde_json::{json, Map, Value};
    use sha2::{Digest, Sha256};
    use std::fmt;
    use std::fs::{self, File, OpenOptions};
    use std::io::{self, Read, Write};
    use std::os::fd::{AsRawFd, FromRawFd, OwnedFd, RawFd};
    use std::os::unix::ffi::OsStrExt;
    use std::os::unix::fs::{FileTypeExt, MetadataExt, OpenOptionsExt};
    use std::os::unix::net::UnixStream;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::thread;
    use std::time::{Duration, Instant};
    use zeroize::Zeroizing;

    /// The most of `instance.json` read: its record is a few hundred bytes.
    const INSTANCE_READ_CAP: u64 = 64 * 1024;
    /// The most of `control.token` read: 64 characters and a newline, with room for a little more whitespace.
    const TOKEN_READ_CAP: usize = 128;
    /// The client name the hello gives: it claims no origin (`personSetupApprover` names none for it).
    pub(super) const CLIENT_NAME: &str = "desktop-app";
    /// How long a connect waits before trying again when the service's backlog is full (Linux says so at once).
    const BACKLOG_RETRY: Duration = Duration::from_millis(10);

    /// This user's id, as the event service's `process.getuid()`.
    pub(super) fn current_uid() -> u32 {
        // SAFETY: getuid takes nothing, cannot fail, and touches no memory of this process.
        unsafe { libc::getuid() }
    }

    /// The control token: 64 lowercase hex characters, wiped when dropped, and never shown. On the heap, so moving it
    /// leaves no copy behind.
    pub(super) struct Token(Zeroizing<Vec<u8>>);

    impl fmt::Debug for Token {
        fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
            formatter.write_str("Token(hidden)")
        }
    }

    /// The instance record's fields, held to `instance.ts`'s shape.
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Instance {
        instance_id: String,
        pid: u64,
        process_start: String,
        endpoint: String,
        token_fingerprint: String,
    }

    fn lower_hex(text: &[u8], length: usize) -> bool {
        text.len() == length
            && text
                .iter()
                .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
    }

    /// Where an event service of `state` keeps what a client reads.
    pub(super) struct Places {
        pub(super) instance: PathBuf,
        pub(super) token: PathBuf,
        pub(super) socket_dir: PathBuf,
        pub(super) socket: PathBuf,
    }

    impl Places {
        /// `paths.ts`'s `eventPaths`: `<state>/events/…`.
        pub(super) fn of(state: &Path) -> Self {
            let root = state.join("events");
            let socket_dir = root.join("socket");
            Places {
                instance: root.join("instance.json"),
                token: root.join("control.token"),
                socket: socket_dir.join("control.sock"),
                socket_dir,
            }
        }
    }

    /// `path`, opened to read only if it is a plain file: a link is not followed (O_NOFOLLOW), and a pipe is not waited
    /// on (O_NONBLOCK). Its type is read from the file opened, so nothing can be swapped in between.
    pub(super) fn open_plain(path: &Path) -> io::Result<File> {
        let file = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NONBLOCK | libc::O_NOFOLLOW)
            .open(path)?;
        if !file.metadata()?.file_type().is_file() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "not a plain file",
            ));
        }
        Ok(file)
    }

    fn read_instance(places: &Places) -> Result<Instance, FallBack> {
        let file = match open_plain(&places.instance) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                return Err(FallBack::NoInstance)
            }
            Err(_) => return Err(FallBack::InstanceUnreadable),
        };
        let mut text = Vec::new();
        file.take(INSTANCE_READ_CAP + 1)
            .read_to_end(&mut text)
            .map_err(|_| FallBack::InstanceUnreadable)?;
        if text.len() as u64 > INSTANCE_READ_CAP {
            return Err(FallBack::InstanceUnreadable);
        }
        let record: Instance =
            serde_json::from_slice(&text).map_err(|_| FallBack::InstanceUnreadable)?;
        let shaped = lower_hex(record.instance_id.as_bytes(), 32)
            && record.pid > 0
            && !record.process_start.is_empty()
            && !record.endpoint.is_empty()
            && lower_hex(record.token_fingerprint.as_bytes(), 64);
        if !shaped {
            return Err(FallBack::InstanceUnreadable);
        }
        Ok(record)
    }

    /// `verifyPrivateSocketDirectory` and `verifyControlSocket`, for `uid`: any doubt is a refusal.
    pub(super) fn verify_endpoint(places: &Places, uid: u32) -> Result<(), FallBack> {
        let directory =
            fs::symlink_metadata(&places.socket_dir).map_err(|_| FallBack::SocketDirectory)?;
        if directory.file_type().is_symlink()
            || !directory.is_dir()
            || directory.uid() != uid
            || directory.mode() & 0o777 != 0o700
        {
            return Err(FallBack::SocketDirectory);
        }
        // The folders the kernel walks to reach it: one that is a link (macOS's /var, /tmp) is checked at its target.
        let parent = places.socket_dir.parent().ok_or(FallBack::Ancestor)?;
        let mut ancestor = fs::canonicalize(parent).map_err(|_| FallBack::Ancestor)?;
        loop {
            let above = fs::symlink_metadata(&ancestor).map_err(|_| FallBack::Ancestor)?;
            if above.uid() != uid && above.uid() != 0 {
                return Err(FallBack::Ancestor);
            }
            if above.mode() & 0o022 != 0 && above.mode() & 0o1000 == 0 {
                return Err(FallBack::Ancestor);
            }
            match ancestor.parent() {
                Some(up) => ancestor = up.to_path_buf(),
                None => break,
            }
        }
        let socket = fs::symlink_metadata(&places.socket).map_err(|_| FallBack::NotSocket)?;
        if socket.file_type().is_symlink() || !socket.file_type().is_socket() {
            return Err(FallBack::NotSocket);
        }
        if socket.uid() != uid || socket.mode() & 0o077 != 0 {
            return Err(FallBack::Socket);
        }
        Ok(())
    }

    /// The token, as `client.ts`'s `readToken`: trimmed, 64 lowercase hex characters, its SHA-256 the fingerprint. Every
    /// byte read is wiped when this returns, but the one copy kept.
    pub(super) fn read_token(path: &Path, fingerprint: &str) -> Result<Token, FallBack> {
        let mut file = open_plain(path).map_err(|_| FallBack::NoToken)?;
        let mut raw = Zeroizing::new([0u8; TOKEN_READ_CAP]);
        let mut filled = 0;
        loop {
            if filled == TOKEN_READ_CAP {
                // Full, and something may follow: longer than any token.
                let mut more = Zeroizing::new([0u8; 1]);
                match file.read(&mut more[..]) {
                    Ok(0) => break,
                    _ => return Err(FallBack::TokenShape),
                }
            }
            match file.read(&mut raw[filled..]) {
                Ok(0) => break,
                Ok(read) => filled += read,
                Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
                Err(_) => return Err(FallBack::NoToken),
            }
        }
        let text = raw[..filled].trim_ascii();
        if !lower_hex(text, 64) {
            return Err(FallBack::TokenShape);
        }
        let digest = Sha256::digest(text);
        let mut hex = Zeroizing::new(String::with_capacity(64));
        for byte in digest {
            hex.push(char::from(b"0123456789abcdef"[usize::from(byte >> 4)]));
            hex.push(char::from(b"0123456789abcdef"[usize::from(byte & 0x0f)]));
        }
        if hex.as_str() != fingerprint {
            return Err(FallBack::TokenFingerprint);
        }
        let mut token = Zeroizing::new(Vec::with_capacity(64));
        token.extend_from_slice(text);
        Ok(Token(token))
    }

    /// The hello, framed: `{ hello: { supportedVersions: [1], token, client: { name: "desktop-app" } } }`. Written by
    /// hand, so the token is copied once, into a buffer that is wiped when dropped; it is hex, so needs no escaping.
    pub(super) fn hello_frame(token: &Token) -> Zeroizing<Vec<u8>> {
        const BEFORE: &[u8] = br#"{"hello":{"supportedVersions":[1],"token":""#;
        const AFTER: &[u8] = br#"","client":{"name":"desktop-app"}}}"#;
        let length = BEFORE.len() + token.0.len() + AFTER.len();
        let mut framed = Zeroizing::new(Vec::with_capacity(4 + length));
        // A few dozen bytes: always a u32.
        framed.extend_from_slice(&u32::try_from(length).unwrap_or(u32::MAX).to_be_bytes());
        framed.extend_from_slice(BEFORE);
        framed.extend_from_slice(&token.0[..]);
        framed.extend_from_slice(AFTER);
        framed
    }

    /// How the conversation ended before a reply was read.
    pub(super) enum Ended {
        FallBack(FallBack),
        TimedOut,
    }

    impl From<FallBack> for Ended {
        fn from(reason: FallBack) -> Self {
            Ended::FallBack(reason)
        }
    }

    /// Until the request is sent, the time running out is one more fall-back: nothing was asked of the service yet.
    fn before_the_request(ended: Ended) -> Ended {
        match ended {
            Ended::TimedOut => Ended::FallBack(FallBack::OutOfTime),
            other => other,
        }
    }

    fn remaining(deadline: Instant) -> Result<Duration, Ended> {
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            Err(Ended::TimedOut)
        } else {
            Ok(left)
        }
    }

    /// Waits until `fd` is ready for `events`, or the deadline passes. A hang-up or an error counts as ready: the read or
    /// write that follows says which.
    fn wait(fd: RawFd, events: libc::c_short, deadline: Instant) -> Result<(), Ended> {
        loop {
            let left = remaining(deadline)?;
            let millis = libc::c_int::try_from(left.as_millis().max(1)).unwrap_or(libc::c_int::MAX);
            let mut watched = libc::pollfd {
                fd,
                events,
                revents: 0,
            };
            // SAFETY: poll reads and writes the one pollfd it is given, which lives for the call.
            let ready = unsafe { libc::poll(&mut watched, 1, millis) };
            if ready > 0 {
                return Ok(());
            }
            if ready < 0 && io::Error::last_os_error().kind() != io::ErrorKind::Interrupted {
                return Err(FallBack::Closed.into());
            }
        }
    }

    /// Sets `flag` among `fd`'s file status flags (`F_SETFL`) or its descriptor flags (`F_SETFD`).
    fn add_flag(fd: RawFd, get: libc::c_int, set: libc::c_int, flag: libc::c_int) -> bool {
        // SAFETY: fcntl with F_GETFL/F_GETFD and F_SETFL/F_SETFD reads and sets an integer of a descriptor this owns.
        unsafe {
            let flags = libc::fcntl(fd, get);
            flags >= 0 && libc::fcntl(fd, set, flags | flag) >= 0
        }
    }

    /// Connects to the socket at `path` by `deadline`, never waiting past it: the socket is non-blocking, and a connect
    /// that is under way is waited on with `poll`. Close-on-exec, so no program the app starts inherits it.
    pub(super) fn connect_until(path: &Path, deadline: Instant) -> Result<UnixStream, Ended> {
        let bytes = path.as_os_str().as_bytes();
        // SAFETY: an all-zero sockaddr_un is a valid value of it, filled in below.
        let mut address: libc::sockaddr_un = unsafe { std::mem::zeroed() };
        if bytes.is_empty() || bytes.contains(&0) || bytes.len() >= address.sun_path.len() {
            return Err(FallBack::Refused.into());
        }
        address.sun_family = libc::AF_UNIX as libc::sa_family_t;
        for (slot, byte) in address.sun_path.iter_mut().zip(bytes) {
            *slot = *byte as libc::c_char;
        }
        let length = std::mem::offset_of!(libc::sockaddr_un, sun_path) + bytes.len() + 1;
        #[cfg(any(
            target_vendor = "apple",
            target_os = "freebsd",
            target_os = "openbsd",
            target_os = "netbsd",
            target_os = "dragonfly"
        ))]
        {
            address.sun_len = u8::try_from(length).unwrap_or(u8::MAX);
        }
        let length = libc::socklen_t::try_from(length).map_err(|_| FallBack::Refused)?;
        // SAFETY: socket takes three integers and returns a new descriptor, or -1.
        let raw = unsafe { libc::socket(libc::AF_UNIX, libc::SOCK_STREAM, 0) };
        if raw < 0 {
            return Err(FallBack::Refused.into());
        }
        // SAFETY: `raw` was just made, and nothing else owns it; it is closed when `owned` drops.
        let owned = unsafe { OwnedFd::from_raw_fd(raw) };
        let fd = owned.as_raw_fd();
        if !add_flag(fd, libc::F_GETFD, libc::F_SETFD, libc::FD_CLOEXEC)
            || !add_flag(fd, libc::F_GETFL, libc::F_SETFL, libc::O_NONBLOCK)
        {
            return Err(FallBack::Refused.into());
        }
        #[cfg(target_vendor = "apple")]
        {
            // A write to a closed peer is an error here, never a SIGPIPE.
            let on: libc::c_int = 1;
            // SAFETY: setsockopt reads `on`, an int, for SO_NOSIGPIPE.
            unsafe {
                libc::setsockopt(
                    fd,
                    libc::SOL_SOCKET,
                    libc::SO_NOSIGPIPE,
                    std::ptr::from_ref(&on).cast(),
                    std::mem::size_of::<libc::c_int>() as libc::socklen_t,
                )
            };
        }
        loop {
            // SAFETY: `address` is a filled sockaddr_un of `length` bytes, and lives for the call.
            let connected = unsafe {
                libc::connect(
                    fd,
                    std::ptr::from_ref(&address).cast::<libc::sockaddr>(),
                    length,
                )
            };
            if connected == 0 {
                break;
            }
            let error = io::Error::last_os_error();
            match error.raw_os_error() {
                Some(libc::EINTR) => continue,
                Some(libc::EINPROGRESS) | Some(libc::EALREADY) => {
                    wait(fd, libc::POLLOUT, deadline)?;
                    let mut failure: libc::c_int = 0;
                    let mut size = std::mem::size_of::<libc::c_int>() as libc::socklen_t;
                    // SAFETY: getsockopt writes one int, SO_ERROR, into `failure`, and its size into `size`.
                    let asked = unsafe {
                        libc::getsockopt(
                            fd,
                            libc::SOL_SOCKET,
                            libc::SO_ERROR,
                            std::ptr::from_mut(&mut failure).cast(),
                            &mut size,
                        )
                    };
                    if asked != 0 || failure != 0 {
                        return Err(FallBack::Refused.into());
                    }
                    break;
                }
                // The service's backlog is full: try again shortly, until the deadline.
                Some(code) if code == libc::EAGAIN || code == libc::EWOULDBLOCK => {
                    thread::sleep(remaining(deadline)?.min(BACKLOG_RETRY));
                }
                _ => return Err(FallBack::Refused.into()),
            }
        }
        Ok(UnixStream::from(owned))
    }

    /// The user id of the process at the other end of `stream`, as the kernel says it.
    #[cfg(any(target_os = "linux", target_os = "android"))]
    pub(super) fn peer_uid(stream: &UnixStream) -> Option<u32> {
        let mut credentials = libc::ucred {
            pid: 0,
            uid: 0,
            gid: 0,
        };
        let mut size = std::mem::size_of::<libc::ucred>() as libc::socklen_t;
        // SAFETY: getsockopt writes one ucred, SO_PEERCRED, into `credentials`, and its size into `size`.
        let asked = unsafe {
            libc::getsockopt(
                stream.as_raw_fd(),
                libc::SOL_SOCKET,
                libc::SO_PEERCRED,
                std::ptr::from_mut(&mut credentials).cast(),
                &mut size,
            )
        };
        (asked == 0 && size as usize == std::mem::size_of::<libc::ucred>())
            .then_some(credentials.uid)
    }

    /// The user id of the process at the other end of `stream`, as the kernel says it.
    #[cfg(not(any(target_os = "linux", target_os = "android")))]
    pub(super) fn peer_uid(stream: &UnixStream) -> Option<u32> {
        let mut uid: libc::uid_t = 0;
        let mut gid: libc::gid_t = 0;
        // SAFETY: getpeereid writes the peer's ids into the two it is given.
        let asked = unsafe { libc::getpeereid(stream.as_raw_fd(), &mut uid, &mut gid) };
        (asked == 0).then_some(uid)
    }

    /// The peer is this user's: what the socket's own checks make true, asked of the kernel before the token is read.
    pub(super) fn same_user(stream: &UnixStream, uid: u32) -> Result<(), FallBack> {
        if peer_uid(stream) == Some(uid) {
            Ok(())
        } else {
            Err(FallBack::Peer)
        }
    }

    fn send(stream: &mut UnixStream, framed: &[u8], deadline: Instant) -> Result<(), Ended> {
        let fd = stream.as_raw_fd();
        let mut sent = 0;
        while sent < framed.len() {
            wait(fd, libc::POLLOUT, deadline)?;
            match stream.write(&framed[sent..]) {
                Ok(0) => return Err(FallBack::Closed.into()),
                Ok(wrote) => sent += wrote,
                Err(error)
                    if matches!(
                        error.kind(),
                        io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted
                    ) => {}
                Err(_) => return Err(FallBack::Closed.into()),
            }
        }
        Ok(())
    }

    fn fill(stream: &mut UnixStream, buffer: &mut [u8], deadline: Instant) -> Result<(), Ended> {
        let fd = stream.as_raw_fd();
        let mut filled = 0;
        while filled < buffer.len() {
            wait(fd, libc::POLLIN, deadline)?;
            match stream.read(&mut buffer[filled..]) {
                Ok(0) => return Err(FallBack::Closed.into()),
                Ok(read) => filled += read,
                Err(error)
                    if matches!(
                        error.kind(),
                        io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted
                    ) => {}
                Err(_) => return Err(FallBack::Closed.into()),
            }
        }
        Ok(())
    }

    /// One frame's payload; one over 64 KiB is refused from its header, before it is read.
    fn receive(stream: &mut UnixStream, deadline: Instant) -> Result<Vec<u8>, Ended> {
        let mut header = [0u8; 4];
        fill(stream, &mut header, deadline)?;
        let length = frame_length(header).ok_or(FallBack::Unreadable)?;
        let mut payload = vec![0u8; length];
        fill(stream, &mut payload, deadline)?;
        Ok(payload)
    }

    static REQUESTS: AtomicU64 = AtomicU64::new(1);

    /// The hello's session, up to the request: the checks, the connection, the peer, the token and the hello. Nothing
    /// here waits past `deadline`.
    fn open_session(
        state: &Path,
        uid: u32,
        deadline: Instant,
    ) -> Result<Result<(UnixStream, String), Reply>, Ended> {
        let places = Places::of(state);
        let record = read_instance(&places)?;
        if Path::new(&record.endpoint) != places.socket {
            return Err(FallBack::EndpointElsewhere.into());
        }
        verify_endpoint(&places, uid)?;
        let mut stream = connect_until(&places.socket, deadline)?;
        same_user(&stream, uid)?;
        let token = read_token(&places.token, &record.token_fingerprint)?;
        let hello = hello_frame(&token);
        drop(token);
        send(&mut stream, &hello, deadline)?;
        drop(hello);
        let (said, reply) = reply_of(&receive(&mut stream, deadline)?)?;
        if let Reply::Error { .. } = reply {
            return Ok(Err(reply));
        }
        let version = said.get("version").and_then(Value::as_u64);
        let session = said.get("session").and_then(Value::as_str);
        match (version, session) {
            (Some(1), Some(session)) if !session.is_empty() && session.len() <= 256 => {
                Ok(Ok((stream, session.to_string())))
            }
            _ => Err(FallBack::Unreadable.into()),
        }
    }

    /// The whole conversation, by `deadline`: one hello, one request and one reply.
    fn converse(
        state: &Path,
        operation: &str,
        args: &Map<String, Value>,
        uid: u32,
        deadline: Instant,
    ) -> Result<Reply, Ended> {
        let (mut stream, session) = match open_session(state, uid, deadline) {
            Ok(Ok(opened)) => opened,
            Ok(Err(refused)) => return Ok(refused),
            Err(ended) => return Err(before_the_request(ended)),
        };
        let request_id = format!("{CLIENT_NAME}-{}", REQUESTS.fetch_add(1, Ordering::Relaxed));
        let request = serde_json::to_vec(&json!({
            "version": 1,
            "requestId": request_id,
            "session": session,
            "operation": operation,
            "args": args,
        }))
        .map_err(|_| FallBack::Unreadable)?;
        let framed = frame(&request).ok_or(FallBack::Unreadable)?;
        send(&mut stream, &framed, deadline).map_err(before_the_request)?;
        // Sent: from here, the time running out is the answer.
        let (said, reply) = reply_of(&receive(&mut stream, deadline)?)?;
        // A reply to another request is no reply to this one.
        if let Some(answered) = said.get("requestId") {
            if answered.as_str() != Some(request_id.as_str()) {
                return Err(FallBack::Unreadable.into());
            }
        }
        let _ = stream.shutdown(std::net::Shutdown::Both);
        Ok(reply)
    }

    /// `row`'s request to the event service of `state`, as the user `uid`, within `timeout`, on this thread: every wait
    /// is bounded by the deadline, so nothing outlives it.
    pub(super) fn ask(state: &Path, row: &Row, uid: u32, timeout: Duration) -> Direct {
        let deadline = Instant::now() + timeout;
        match converse(state, &row.operation, &row.args, uid, deadline) {
            Ok(reply) => answered(reply),
            Err(Ended::FallBack(reason)) => Direct::FallBack(reason),
            Err(Ended::TimedOut) => timed_out(timeout),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::allowlist::{Shape, Words};
    use crate::launchers::Product;
    use serde_json::json;

    #[test]
    fn the_table_reads_and_each_row_is_its_calls_words() {
        assert!(!TABLE.reads.is_empty());
        for row in &TABLE.reads {
            let call: Call = serde_json::from_value(row.call.clone())
                .unwrap_or_else(|error| panic!("{}: {error}", row.call));
            // Written as the window writes it, so the row and the call compare equal.
            assert_eq!(
                serde_json::to_value(&call).expect("it serialises"),
                row.call
            );
            let words: Words = call.cli_words().expect("it builds");
            assert_eq!(words.product, Product::EventsDaemon, "{}", row.call);
            assert_eq!(words.shape, Shape::Bare, "{}", row.call);
            assert!(words.pins, "{}", row.call);
            assert_eq!(words.words, row.words, "{}", row.call);
            assert!(call.input().is_none(), "{}: nothing on stdin", row.call);
            assert!(!call.prepares_change(), "{}", row.call);
            assert!(row_for(&call).is_some());
            // A direct read waits as long as the CLI would.
            assert_eq!(timeout_of(&call), Some(words.timeout), "{}", row.call);
        }
        let unique: std::collections::HashSet<String> =
            TABLE.reads.iter().map(|row| row.call.to_string()).collect();
        assert_eq!(unique.len(), TABLE.reads.len(), "each call once");
    }

    #[test]
    fn a_read_waits_as_long_as_its_cli_would() {
        let call = |value: Value| -> Call { serde_json::from_value(value).expect("a call") };
        assert_eq!(
            timeout_of(&call(json!({ "kind": "eventsStatus" }))),
            Some(Duration::from_secs(30))
        );
        // AI accounts and Linear's list wait as their CLI does: two minutes.
        assert_eq!(
            timeout_of(&call(json!({ "kind": "eventsAiList" }))),
            Some(Duration::from_secs(120))
        );
        assert_eq!(
            timeout_of(&call(json!({ "kind": "eventsLinearList" }))),
            Some(Duration::from_secs(120))
        );
    }

    #[test]
    fn only_a_call_written_as_a_row_goes_direct() {
        let call = |value: Value| -> Call { serde_json::from_value(value).expect("a call") };
        assert!(row_for(&call(json!({ "kind": "eventsAiList" }))).is_some());
        assert!(row_for(&call(json!({ "kind": "eventsLinearList" }))).is_some());
        // The CLI starts the AI programs for `--check`, and `--teams` is the person's read: both stay on the CLI.
        assert!(row_for(&call(json!({ "kind": "eventsAiList", "check": true }))).is_none());
        assert!(row_for(&call(json!({ "kind": "eventsLinearList", "teams": true }))).is_none());
        for kind in [
            "eventsProjectsList",
            "sessionQueueList",
            "eventsRunsList",
            "judgeRoutes",
            "approvalsPending",
            "eventsStop",
        ] {
            assert!(row_for(&call(json!({ "kind": kind }))).is_none(), "{kind}");
        }
        assert_eq!(
            read(
                &call(json!({ "kind": "eventsProjectsList" })),
                &windows_context()
            ),
            Direct::FallBack(FallBack::NotDirect)
        );
    }

    fn windows_context() -> RunContext {
        RunContext {
            folders: crate::paths::Folders {
                config_dir: "C:\\Users\\example\\agent-communications".into(),
                state_dir: "C:\\Users\\example\\agent-communications\\state".into(),
                data_dir: "C:\\Users\\example\\agent-communications\\data".into(),
                secrets_dir: "C:\\Users\\example\\agent-communications\\secrets".into(),
            },
            platform: Platform::Windows,
            node: None,
        }
    }

    #[test]
    fn windows_runs_the_cli() {
        let call: Call = serde_json::from_value(json!({ "kind": "eventsStatus" })).expect("a call");
        assert_eq!(
            read(&call, &windows_context()),
            Direct::FallBack(FallBack::NotHere)
        );
    }

    #[test]
    fn only_the_release_the_rows_were_checked_against_is_read_directly() {
        assert_eq!(TABLE.checked_against, "0.38");
        for checked in ["0.38.0", "0.38.12", "0.38.0-feat-0.38", "0.38.1+build.5"] {
            assert!(in_checked_range(checked), "{checked}");
        }
        for unchecked in [
            "0.39.0", "0.37.9", "1.38.0", "0.38", "0.38.x", "0.380.1", "0.3.8", "", "-0.38.0",
            "0.38.0.1",
        ] {
            assert!(!in_checked_range(unchecked), "{unchecked}");
        }
    }

    #[test]
    fn frames_are_length_prefixed_and_capped_at_64_kib() {
        let framed = frame(b"{\"ok\":true}").expect("small");
        assert_eq!(&framed[..4], &[0, 0, 0, 11]);
        assert_eq!(&framed[4..], b"{\"ok\":true}");
        assert!(frame(&vec![b' '; MAX_FRAME_BYTES]).is_some());
        assert!(frame(&vec![b' '; MAX_FRAME_BYTES + 1]).is_none());
        assert_eq!(frame_length([0, 1, 0, 0]), Some(MAX_FRAME_BYTES));
        assert_eq!(frame_length([0, 1, 0, 1]), None);
        assert_eq!(frame_length([255, 255, 255, 255]), None);
    }

    #[test]
    fn a_reply_is_read_by_its_shape() {
        assert_eq!(
            reply_of(br#"{"ok":true,"requestId":"r","data":{"a":1}}"#).map(|(_, reply)| reply),
            Ok(Reply::Data(json!({ "a": 1 })))
        );
        // No data is the CLI's `null`.
        assert_eq!(
            reply_of(br#"{"ok":true}"#).map(|(_, reply)| reply),
            Ok(Reply::Data(Value::Null))
        );
        assert_eq!(
            reply_of(br#"{"ok":false,"error":{"code":"NOT_FOUND","message":"gone","hint":"look","retryable":false}}"#)
                .map(|(_, reply)| reply),
            Ok(Reply::Error {
                code: "NOT_FOUND".into(),
                message: "gone".into(),
                hint: Some("look".into())
            })
        );
        for unreadable in [
            &b"[1]"[..],
            b"{}",
            b"{\"ok\":\"yes\"}",
            b"{\"ok\":false}",
            b"{\"ok\":false,\"error\":{\"code\":1,\"message\":\"x\"}}",
            b"not json",
            b"{\"ok\":true,\"data\":\"\xff\"}",
        ] {
            assert_eq!(
                reply_of(unreadable).map(|(_, reply)| reply),
                Err(FallBack::Unreadable)
            );
        }
    }

    fn failed(code: &str, message: &str, hint: Option<&str>) -> Direct {
        answered(Reply::Error {
            code: code.into(),
            message: message.into(),
            hint: hint.map(str::to_string),
        })
    }

    #[test]
    fn a_service_failure_reads_as_the_cli_would_have_given_it() {
        assert_eq!(
            failed(
                "NOT_FOUND",
                "the queue item does not exist",
                Some("List the queue again.")
            ),
            Direct::Answered(CliResult::Failed {
                exit: 66,
                code: "NOT_FOUND".into(),
                message: "the queue item does not exist".into(),
                hint: Some("List the queue again.".into())
            })
        );
        // A code core does not know is BAD_DATA's, as the CLI's client makes it.
        assert_eq!(
            failed(
                "MALFORMED_FRAME",
                "local control request is malformed",
                None
            ),
            Direct::Answered(CliResult::Failed {
                exit: 65,
                code: "BAD_DATA".into(),
                message: "local control request is malformed".into(),
                hint: None
            })
        );
        assert_eq!(
            failed("PROTOCOL_UNSUPPORTED", "no", None),
            Direct::FallBack(FallBack::ProtocolUnsupported)
        );
        assert_eq!(
            failed("AUTH_REQUIRED", "no", None),
            Direct::FallBack(FallBack::AuthRequired)
        );
    }

    #[test]
    fn a_failures_words_are_escaped_and_cut_as_the_cli_and_runner_show_them() {
        // An escape sequence and a bidi override are written as text; CRLF becomes LF; the ends are trimmed.
        let Direct::Answered(CliResult::Failed { message, hint, .. }) = failed(
            "USAGE",
            "  \u{1b}[31mred\u{1b}[0m and \u{202e}reversed\r\nnext\u{200b}  ",
            Some("\u{7}bell\tand tab\u{e0041}"),
        ) else {
            panic!("a failure");
        };
        assert_eq!(
            message,
            "<U+001B>[31mred<U+001B>[0m and <U+202E>reversed\nnext<U+200B>"
        );
        assert_eq!(hint.as_deref(), Some("<U+0007>bell\tand tab<U+E0041>"));
        // Cut to the runner's 2,000 characters, as stderr is.
        let Direct::Answered(CliResult::Failed { message, hint, .. }) =
            failed("USAGE", &"é".repeat(2500), Some("   "))
        else {
            panic!("a failure");
        };
        assert_eq!(message.chars().count(), 2000);
        assert_eq!(hint, None, "a hint of nothing is none");
        assert_eq!(
            escape_for_display("plain words\tand a line\n"),
            "plain words\tand a line\n"
        );
        assert_eq!(escape_for_display("\r"), "<U+000D>");
        assert_eq!(
            escape_for_display("\u{7f}\u{9f}\u{a0}"),
            "<U+007F><U+009F>\u{a0}"
        );
    }

    #[cfg(unix)]
    mod against_a_fake_service {
        use super::super::unix::{
            ask, connect_until, hello_frame, open_plain, peer_uid, read_token, same_user,
            verify_endpoint, Places, Token,
        };
        use super::super::*;
        use crate::paths::Folders;
        use serde_json::json;
        use sha2::{Digest, Sha256};
        use std::ffi::CString;
        use std::fs;
        use std::io::{Read, Write};
        use std::os::unix::ffi::OsStrExt;
        use std::os::unix::fs::PermissionsExt;
        use std::os::unix::net::{UnixListener, UnixStream};
        use std::path::{Path, PathBuf};
        use std::sync::mpsc;
        use std::thread;
        use std::time::{Duration, Instant};

        /// A token no other text here has: if it is anywhere in a result, it leaked.
        const TOKEN: &str = "f00dfacef00dfacef00dfacef00dfacef00dfacef00dfacef00dfacef00dface";
        const SHORT: Duration = Duration::from_millis(400);

        fn fingerprint(token: &str) -> String {
            Sha256::digest(token.as_bytes())
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect()
        }

        fn mode(path: &Path, mode: u32) {
            fs::set_permissions(path, fs::Permissions::from_mode(mode)).expect("chmod");
        }

        /// What the fake service does with each connection.
        #[derive(Clone)]
        enum Script {
            /// Answers the hello, then the request with this reply.
            Answer(Value),
            /// Answers the hello with this failure.
            RefuseHello(&'static str),
            /// Reads the hello, then says nothing.
            SilentAtHello,
            /// Answers the hello, then says nothing.
            Silent,
            /// Answers the hello, then closes.
            Close,
            /// Answers the hello, then sends a header for a frame of this many bytes.
            Header(u32),
        }

        /// What the fake service saw on one connection: the hello and the request, as JSON, if they came.
        #[derive(Debug, Default)]
        struct Seen {
            hello: Option<Value>,
            request: Option<Value>,
        }

        struct Service {
            /// Removed when dropped.
            _root: tempfile::TempDir,
            state: PathBuf,
            data: PathBuf,
            socket: PathBuf,
            seen: mpsc::Receiver<Seen>,
        }

        fn read_frame(stream: &mut UnixStream) -> Option<Value> {
            let mut header = [0u8; 4];
            stream.read_exact(&mut header).ok()?;
            let mut payload = vec![0u8; u32::from_be_bytes(header) as usize];
            stream.read_exact(&mut payload).ok()?;
            serde_json::from_slice(&payload).ok()
        }

        fn write_frame(stream: &mut UnixStream, value: &Value) {
            let payload = serde_json::to_vec(value).expect("json");
            let mut framed = (payload.len() as u32).to_be_bytes().to_vec();
            framed.extend_from_slice(&payload);
            let _ = stream.write_all(&framed);
        }

        fn record(endpoint: &Path) -> String {
            json!({
                "instanceId": "0123456789abcdef0123456789abcdef",
                "pid": 4242,
                "processStart": "4242:1",
                "endpoint": endpoint.to_str().expect("utf-8"),
                "tokenFingerprint": fingerprint(TOKEN),
            })
            .to_string()
        }

        /// A state folder as an owner leaves it — `events/` and `socket/` 0700, the token 0600, the instance record — under
        /// `/tmp`, as the daemon's own tests do (a socket's path must be short), with a fake service on its socket, and a
        /// data folder whose events-daemon launcher names 0.38.0.
        fn service(script: Option<Script>) -> Service {
            service_under(None, script)
        }

        fn service_under(between: Option<u32>, script: Option<Script>) -> Service {
            let root = tempfile::Builder::new()
                .prefix("acdr")
                .tempdir_in("/tmp")
                .expect("a temporary folder");
            let mut base = root.path().to_path_buf();
            if let Some(between) = between {
                base = base.join("b");
                fs::create_dir(&base).expect("mkdir");
                mode(&base, between);
            }
            let state = base.join("s");
            let places = Places::of(&state);
            fs::create_dir_all(&places.socket_dir).expect("mkdir");
            for folder in [&state, &state.join("events"), &places.socket_dir] {
                mode(folder, 0o700);
            }
            fs::write(&places.token, format!("{TOKEN}\n")).expect("token");
            mode(&places.token, 0o600);
            fs::write(&places.instance, record(&places.socket)).expect("instance");
            let data = root.path().join("d");
            fs::create_dir_all(data.join("launch")).expect("mkdir");
            fs::write(
                data.join("launch").join("events-daemon.current"),
                "current=0.38.0-events-daemon\n",
            )
            .expect("a launcher pointer");
            let listener = UnixListener::bind(&places.socket).expect("bind");
            mode(&places.socket, 0o600);
            let (sender, seen) = mpsc::channel();
            match script {
                Some(script) => {
                    thread::spawn(move || {
                        for stream in listener.incoming() {
                            let Ok(stream) = stream else { return };
                            let script = script.clone();
                            let sender = sender.clone();
                            thread::spawn(move || serve(stream, script, sender));
                        }
                    });
                }
                // Bound, then gone: the socket is there, and nothing accepts.
                None => drop(listener),
            }
            Service {
                _root: root,
                state,
                data,
                socket: places.socket,
                seen,
            }
        }

        fn serve(mut stream: UnixStream, script: Script, sender: mpsc::Sender<Seen>) {
            let mut seen = Seen {
                hello: read_frame(&mut stream),
                ..Seen::default()
            };
            match script {
                Script::RefuseHello(code) => write_frame(
                    &mut stream,
                    &json!({ "ok": false, "error": { "code": code, "message": "refused", "retryable": false } }),
                ),
                Script::SilentAtHello => thread::sleep(SHORT * 3),
                _ => {
                    write_frame(
                        &mut stream,
                        &json!({ "ok": true, "version": 1, "session": "session-1" }),
                    );
                    seen.request = read_frame(&mut stream);
                    let request_id = seen
                        .request
                        .as_ref()
                        .and_then(|request| request.get("requestId").cloned())
                        .unwrap_or(Value::Null);
                    match script {
                        Script::Answer(mut reply) => {
                            reply["requestId"] = request_id;
                            write_frame(&mut stream, &reply);
                        }
                        Script::Silent => thread::sleep(SHORT * 3),
                        Script::Header(length) => {
                            let _ = stream.write_all(&length.to_be_bytes());
                            thread::sleep(SHORT * 2);
                        }
                        _ => {}
                    }
                }
            }
            let _ = sender.send(seen);
        }

        fn row(kind: &str) -> &'static Row {
            let call: Call = serde_json::from_value(json!({ "kind": kind })).expect("a call");
            row_for(&call).expect("a row")
        }

        fn uid() -> u32 {
            super::super::unix::current_uid()
        }

        /// The outcome, checked to carry no token, in either form it could reach anyone in.
        fn asked(service: &Service, kind: &str) -> Direct {
            let outcome = ask(&service.state, row(kind), uid(), SHORT);
            no_token_in(&outcome);
            outcome
        }

        fn no_token_in(outcome: &Direct) {
            assert!(!format!("{outcome:?}").contains(TOKEN));
            if let Direct::Answered(result) = outcome {
                assert!(!serde_json::to_string(result)
                    .expect("serialises")
                    .contains(TOKEN));
            }
        }

        fn hello_and_request(service: &Service) -> Seen {
            service
                .seen
                .recv_timeout(Duration::from_secs(5))
                .expect("the service saw the conversation")
        }

        /// A refusal before the token is sent: nothing connected, or the connection carried no hello.
        fn refused_before_the_token(service: &Service, kind: &str, reason: FallBack) {
            assert_eq!(asked(service, kind), Direct::FallBack(reason));
            if let Ok(seen) = service.seen.recv_timeout(Duration::from_millis(100)) {
                assert!(seen.hello.is_none(), "no hello, so no token: {seen:?}");
            }
        }

        fn context(service: &Service) -> RunContext {
            let text = |path: &Path| path.to_str().expect("utf-8").to_string();
            RunContext {
                folders: Folders {
                    config_dir: text(&service.data.join("config")),
                    state_dir: text(&service.state),
                    data_dir: text(&service.data),
                    secrets_dir: text(&service.data.join("secrets")),
                },
                platform: Platform::current(),
                node: None,
            }
        }

        #[test]
        fn a_good_read_returns_the_services_data_as_the_cli_would_print_it() {
            let data =
                json!({ "accounts": [{ "id": "claude", "kind": "subscription", "in": "all" }] });
            let service = service(Some(Script::Answer(
                json!({ "ok": true, "data": data.clone() }),
            )));
            assert_eq!(
                asked(&service, "eventsAiList"),
                Direct::Answered(CliResult::Ok { exit: 0, data })
            );
            let seen = hello_and_request(&service);
            assert_eq!(
                seen.hello,
                Some(json!({
                    "hello": { "supportedVersions": [1], "token": TOKEN, "client": { "name": "desktop-app" } }
                }))
            );
            let request = seen.request.expect("a request");
            assert_eq!(request["version"], json!(1));
            assert_eq!(request["session"], json!("session-1"));
            assert_eq!(request["operation"], json!("ai-accounts-list"));
            assert_eq!(request["args"], json!({}));
            let id = request["requestId"].as_str().expect("an id");
            assert!(!id.is_empty() && id.len() <= 128);
        }

        #[test]
        fn a_read_goes_direct_only_to_the_release_its_rows_were_checked_against() {
            let call: Call =
                serde_json::from_value(json!({ "kind": "judgesList" })).expect("a call");
            let service = service(Some(Script::Answer(json!({ "ok": true, "data": [] }))));
            let ctx = context(&service);
            assert_eq!(
                read(&call, &ctx),
                Direct::Answered(CliResult::Ok {
                    exit: 0,
                    data: json!([])
                })
            );
            assert!(hello_and_request(&service).request.is_some());
            let pointer = service.data.join("launch").join("events-daemon.current");
            for other in [
                "current=0.39.0-events-daemon\n",
                "current=0.37.4-events-daemon\n",
                "current=0.38-events-daemon\n",
            ] {
                fs::write(&pointer, other).expect("a launcher pointer");
                assert_eq!(
                    read(&call, &ctx),
                    Direct::FallBack(FallBack::VersionUnchecked),
                    "{other}"
                );
            }
            fs::remove_file(&pointer).expect("rm");
            assert_eq!(
                read(&call, &ctx),
                Direct::FallBack(FallBack::VersionUnchecked)
            );
            assert!(
                service
                    .seen
                    .recv_timeout(Duration::from_millis(100))
                    .is_err(),
                "no other release was asked"
            );
        }

        #[test]
        fn a_failure_the_service_gives_is_the_answer() {
            let failing = service(Some(Script::Answer(json!({
                "ok": false,
                "error": { "code": "USAGE", "message": "ai list is not available\u{1b}[2J", "hint": "Restart it.", "retryable": false }
            }))));
            assert_eq!(
                asked(&failing, "eventsAiList"),
                Direct::Answered(CliResult::Failed {
                    exit: 64,
                    code: "USAGE".into(),
                    message: "ai list is not available<U+001B>[2J".into(),
                    hint: Some("Restart it.".into()),
                })
            );
            // At the hello too; a code core does not know is BAD_DATA's.
            let at_hello = service(Some(Script::RefuseHello("MALFORMED_FRAME")));
            assert_eq!(
                asked(&at_hello, "eventsAiList"),
                Direct::Answered(CliResult::Failed {
                    exit: 65,
                    code: "BAD_DATA".into(),
                    message: "refused".into(),
                    hint: None,
                })
            );
        }

        #[test]
        fn auth_required_and_an_unsupported_protocol_run_the_cli() {
            for code in ["AUTH_REQUIRED", "PROTOCOL_UNSUPPORTED"] {
                let service = service(Some(Script::RefuseHello(code)));
                let expected = if code == "AUTH_REQUIRED" {
                    FallBack::AuthRequired
                } else {
                    FallBack::ProtocolUnsupported
                };
                assert_eq!(asked(&service, "eventsStatus"), Direct::FallBack(expected));
            }
            // A session the service no longer has, at the request.
            let service = service(Some(Script::Answer(json!({
                "ok": false,
                "error": { "code": "AUTH_REQUIRED", "message": "local control session is required", "retryable": false }
            }))));
            assert_eq!(
                asked(&service, "eventsStatus"),
                Direct::FallBack(FallBack::AuthRequired)
            );
        }

        #[test]
        fn running_out_of_time_after_the_request_is_app_timeout() {
            let service = service(Some(Script::Silent));
            let started = Instant::now();
            let outcome = asked(&service, "queueCounts");
            assert!(started.elapsed() < SHORT * 3, "{:?}", started.elapsed());
            match outcome {
                Direct::Answered(CliResult::Failed { code, .. }) => assert_eq!(code, "APP_TIMEOUT"),
                other => panic!("not a timeout: {other:?}"),
            }
            assert!(hello_and_request(&service).request.is_some());
        }

        #[test]
        fn running_out_of_time_before_the_request_runs_the_cli() {
            let service = service(Some(Script::SilentAtHello));
            let started = Instant::now();
            assert_eq!(
                asked(&service, "queueCounts"),
                Direct::FallBack(FallBack::OutOfTime)
            );
            assert!(started.elapsed() < SHORT * 3, "{:?}", started.elapsed());
            let seen = hello_and_request(&service);
            assert!(seen.request.is_none(), "nothing was asked");
        }

        #[test]
        fn a_connection_closed_or_refused_before_a_reply_runs_the_cli() {
            let closing = service(Some(Script::Close));
            assert_eq!(
                asked(&closing, "judgesList"),
                Direct::FallBack(FallBack::Closed)
            );
            let nobody = service(None);
            assert_eq!(
                asked(&nobody, "judgesList"),
                Direct::FallBack(FallBack::Refused)
            );
        }

        #[test]
        fn a_connect_to_nothing_is_refused_at_once() {
            let nobody = service(None);
            let started = Instant::now();
            assert!(connect_until(&nobody.socket, Instant::now() + SHORT).is_err());
            assert!(started.elapsed() < SHORT, "refused at once");
            // A path too long for a socket's address is refused before anything is made.
            let long = Path::new("/tmp").join("x".repeat(200));
            assert!(connect_until(&long, Instant::now() + SHORT).is_err());
        }

        #[test]
        fn a_peer_of_another_user_runs_the_cli() {
            let (mine, _theirs) = UnixStream::pair().expect("a pair");
            assert_eq!(peer_uid(&mine), Some(uid()));
            assert_eq!(same_user(&mine, uid()), Ok(()));
            assert_eq!(same_user(&mine, uid().wrapping_add(1)), Err(FallBack::Peer));
        }

        #[test]
        fn a_frame_over_64_kib_is_refused_from_its_header() {
            let service = service(Some(Script::Header(64 * 1024 + 1)));
            assert_eq!(
                asked(&service, "eventsRules"),
                Direct::FallBack(FallBack::Unreadable)
            );
        }

        #[test]
        fn no_instance_record_runs_the_cli() {
            let service = service(Some(Script::Answer(json!({ "ok": true, "data": [] }))));
            fs::remove_file(Places::of(&service.state).instance).expect("rm");
            refused_before_the_token(&service, "eventsStatus", FallBack::NoInstance);
        }

        #[test]
        fn an_instance_naming_another_endpoint_runs_the_cli() {
            let service = service(Some(Script::Answer(json!({ "ok": true, "data": [] }))));
            let places = Places::of(&service.state);
            fs::write(
                &places.instance,
                record(&service.state.join("elsewhere.sock")),
            )
            .expect("instance");
            refused_before_the_token(&service, "eventsStatus", FallBack::EndpointElsewhere);
            fs::write(&places.instance, "{\"endpoint\":3}").expect("instance");
            refused_before_the_token(&service, "eventsStatus", FallBack::InstanceUnreadable);
        }

        fn fifo(path: &Path) {
            let name = CString::new(path.as_os_str().as_bytes()).expect("a path");
            // SAFETY: mkfifo reads the NUL-terminated path it is given.
            assert_eq!(unsafe { libc::mkfifo(name.as_ptr(), 0o600) }, 0, "mkfifo");
        }

        #[test]
        fn an_instance_or_token_that_is_no_plain_file_runs_the_cli_without_waiting() {
            let service = service(Some(Script::Answer(json!({ "ok": true, "data": [] }))));
            let places = Places::of(&service.state);
            let elsewhere = service.state.join("record.json");
            fs::write(&elsewhere, record(&places.socket)).expect("a record");
            // A link is not followed, though what it names is a good record.
            fs::remove_file(&places.instance).expect("rm");
            std::os::unix::fs::symlink(&elsewhere, &places.instance).expect("a link");
            refused_before_the_token(&service, "eventsStatus", FallBack::InstanceUnreadable);
            // A pipe is not waited on.
            fs::remove_file(&places.instance).expect("rm");
            fifo(&places.instance);
            let started = Instant::now();
            refused_before_the_token(&service, "eventsStatus", FallBack::InstanceUnreadable);
            assert!(started.elapsed() < SHORT, "{:?}", started.elapsed());
            fs::remove_file(&places.instance).expect("rm");
            fs::write(&places.instance, record(&places.socket)).expect("instance");
            // The token the same way.
            let token = service.state.join("token");
            fs::write(&token, format!("{TOKEN}\n")).expect("a token");
            fs::remove_file(&places.token).expect("rm");
            std::os::unix::fs::symlink(&token, &places.token).expect("a link");
            refused_before_the_token(&service, "eventsStatus", FallBack::NoToken);
            fs::remove_file(&places.token).expect("rm");
            fifo(&places.token);
            refused_before_the_token(&service, "eventsStatus", FallBack::NoToken);
            assert!(open_plain(&places.token).is_err());
            assert!(open_plain(&places.instance).is_ok());
        }

        #[test]
        fn a_socket_folder_others_can_reach_runs_the_cli() {
            let service = service(Some(Script::Answer(json!({ "ok": true, "data": [] }))));
            let places = Places::of(&service.state);
            mode(&places.socket_dir, 0o755);
            refused_before_the_token(&service, "eventsStatus", FallBack::SocketDirectory);
            mode(&places.socket_dir, 0o700);
            // Another user's: as this one sees it, everything here is someone else's.
            assert_eq!(
                verify_endpoint(&places, uid().wrapping_add(1)),
                Err(FallBack::SocketDirectory)
            );
            assert_eq!(verify_endpoint(&places, uid()), Ok(()));
        }

        #[test]
        fn a_folder_above_that_others_can_change_runs_the_cli() {
            let open = service_under(
                Some(0o777),
                Some(Script::Answer(json!({ "ok": true, "data": [] }))),
            );
            refused_before_the_token(&open, "eventsStatus", FallBack::Ancestor);
            // Sticky, as /tmp is: nobody else can rename or replace what is in it.
            let sticky = service_under(
                Some(0o1777),
                Some(Script::Answer(json!({ "ok": true, "data": [] }))),
            );
            assert_eq!(
                asked(&sticky, "eventsStatus"),
                Direct::Answered(CliResult::Ok {
                    exit: 0,
                    data: json!([])
                })
            );
        }

        #[test]
        fn an_endpoint_that_is_no_private_socket_runs_the_cli() {
            let service = service(Some(Script::Answer(json!({ "ok": true, "data": [] }))));
            mode(&service.socket, 0o644);
            refused_before_the_token(&service, "eventsStatus", FallBack::Socket);
            fs::remove_file(&service.socket).expect("rm");
            fs::write(&service.socket, b"").expect("a plain file");
            mode(&service.socket, 0o600);
            refused_before_the_token(&service, "eventsStatus", FallBack::NotSocket);
            fs::remove_file(&service.socket).expect("rm");
            refused_before_the_token(&service, "eventsStatus", FallBack::NotSocket);
        }

        #[test]
        fn a_token_of_the_wrong_shape_or_fingerprint_runs_the_cli() {
            let service = service(Some(Script::Answer(json!({ "ok": true, "data": [] }))));
            let places = Places::of(&service.state);
            for wrong in [
                TOKEN.to_uppercase(),
                TOKEN[..63].to_string(),
                format!("{TOKEN}0"),
                format!("{TOKEN} {TOKEN}"),
                " ".repeat(200),
            ] {
                fs::write(&places.token, wrong.as_bytes()).expect("token");
                refused_before_the_token(&service, "eventsStatus", FallBack::TokenShape);
            }
            fs::write(&places.token, "0".repeat(64).as_bytes()).expect("token");
            refused_before_the_token(&service, "eventsStatus", FallBack::TokenFingerprint);
            fs::remove_file(&places.token).expect("rm");
            refused_before_the_token(&service, "eventsStatus", FallBack::NoToken);
        }

        /// The event service's watchdog asks `status` every 15 seconds, the window shown or not: of the running service
        /// over its socket, so no events CLI starts (there is none here to start), and of the CLI only when the socket
        /// cannot answer (2026-11-16: each CLI `status` took 0.15 to 0.42 seconds of CPU on the owner's busy Mac).
        #[test]
        fn the_watchdog_asks_the_running_service_for_its_status_and_starts_no_cli() {
            use crate::event_service::{status_owner, Owner};
            let running = service(Some(Script::Answer(json!({
                "ok": true,
                "data": { "owner": "running", "enabled": true, "paused": false }
            }))));
            assert_eq!(status_owner(&context(&running)), Owner::Running);
            let request = hello_and_request(&running).request.expect("a request");
            assert_eq!(request["operation"], json!("status"));
            assert_eq!(request["args"], json!({}));
            // Nothing answers on the socket: the events CLI is asked instead, and with no launcher here it gives no answer,
            // which the watchdog reads from the service's lock file, as before.
            let gone = service(None);
            assert_eq!(status_owner(&context(&gone)), Owner::Unknown);
        }

        #[test]
        fn the_token_is_trimmed_as_the_cli_trims_it_and_never_shown() {
            let service = service(None);
            let places = Places::of(&service.state);
            fs::write(&places.token, format!("  {TOKEN}\r\n\n")).expect("token");
            let token: Token = read_token(&places.token, &fingerprint(TOKEN)).expect("read");
            assert!(!format!("{token:?}").contains(TOKEN));
            let hello = hello_frame(&token);
            let length = u32::from_be_bytes([hello[0], hello[1], hello[2], hello[3]]) as usize;
            assert_eq!(length, hello.len() - 4);
            let value: Value = serde_json::from_slice(&hello[4..]).expect("json");
            assert_eq!(value["hello"]["token"], json!(TOKEN));
            for refusal in [
                FallBack::TokenShape,
                FallBack::TokenFingerprint,
                FallBack::NoToken,
            ] {
                assert!(!format!("{refusal:?}").contains(TOKEN));
            }
        }
    }
}
