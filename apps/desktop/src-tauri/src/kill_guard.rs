//! Every signal the desktop app sends goes through here (the owner's rule, 2026-11-27, after another project's test
//! sent `kill -KILL -1` and ended every process on the owner's Mac). As core's `packages/core/src/kill.ts`: a target
//! is checked before anything is sent, and refused when it is 0 (this process's own group), 1 (launchd, init; and as
//! `-1`, every process the user may signal), negative, or past the largest id a C `int` holds; this process's own id
//! is refused, and so is its own group, which `getpgrp` reads.
//!
//! A group is only ever named by its leader's positive id, through `signal_group_of`: it turns the id into a group
//! kill only after both checks. No caller writes a negative number. `kill(pid, 0)`, which sends nothing, is not routed
//! here. `scripts/check-kills.mjs` refuses any other signal sent anywhere but through these, or at a site
//! `scripts/kill-sites.json` lists with its reason.

/// Why a target was refused before anything was sent.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refused {
    /// Text that is not exactly a whole number: empty, a sign, a space, a leading zero (`"007"`).
    NotAPid,
    /// 0, 1, a negative number, or past the largest id: never a process this code may name.
    Reserved,
    /// This process.
    OwnPid,
    /// This process's own group.
    OwnGroup,
    /// Not macOS or Linux: no process groups, no POSIX signals.
    NotPosix,
}

/// What a kill did: sent; refused before anything was sent; or sent and refused by the system (its `errno`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KillOutcome {
    Sent,
    Refused(Refused),
    Failed(i32),
}

/// The signals the app sends.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Signal {
    Term,
    Kill,
}

/// What a send is given: one process, or the group a leader leads; never a raw negative number.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Target {
    Process(i32),
    Group(i32),
}

/// This process's id and group, as the checks read them.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Own {
    pub pid: i64,
    pub group: i64,
}

/// `text` as a pid: exactly a whole number from 2 up, with no sign, space or leading zero.
pub fn parse_pid(text: &str) -> Result<i64, Refused> {
    let bytes = text.as_bytes();
    if bytes.is_empty()
        || bytes.len() > 10
        || !bytes.iter().all(u8::is_ascii_digit)
        || bytes[0] == b'0'
    {
        return Err(if text == "0" {
            Refused::Reserved
        } else {
            Refused::NotAPid
        });
    }
    let pid: i64 = text.parse().map_err(|_| Refused::NotAPid)?;
    checked(pid).map(|_| pid)
}

fn checked(pid: i64) -> Result<i32, Refused> {
    if pid < 2 {
        return Err(Refused::Reserved);
    }
    i32::try_from(pid).map_err(|_| Refused::Reserved)
}

/// Why `target` may not be signalled by a process that is `own`, or `None` when it may.
pub fn refusal(target: i64, own: Own) -> Option<Refused> {
    if let Err(refused) = checked(target) {
        return Some(refused);
    }
    if target == own.pid {
        return Some(Refused::OwnPid);
    }
    if target == own.group {
        return Some(Refused::OwnGroup);
    }
    None
}

#[cfg(unix)]
fn own() -> Own {
    // SAFETY: getpgrp takes nothing, touches no memory and cannot fail.
    let group = unsafe { libc::getpgrp() };
    Own {
        pid: i64::from(std::process::id()),
        group: i64::from(group),
    }
}

#[cfg(unix)]
fn send(target: Target, signal: Signal) -> Result<(), i32> {
    let signal = match signal {
        Signal::Term => libc::SIGTERM,
        Signal::Kill => libc::SIGKILL,
    };
    // SAFETY: kill and killpg take an id and a signal and touch no memory; the id was checked by `refusal` above:
    // never 0, 1, negative, this process or its group.
    let sent = unsafe {
        match target {
            Target::Process(pid) => libc::kill(pid, signal),
            Target::Group(leader) => libc::killpg(leader, signal),
        }
    };
    if sent == 0 {
        Ok(())
    } else {
        Err(std::io::Error::last_os_error().raw_os_error().unwrap_or(-1))
    }
}

/// The checks, then `send`: what `signal_process` and `signal_group_of` run, with this process's own `own` and the
/// real send, and what a test runs with a recorder.
pub fn signal_with(
    target: Target,
    signal: Signal,
    own: Own,
    send: &mut dyn FnMut(Target, Signal) -> Result<(), i32>,
) -> KillOutcome {
    let id = match target {
        Target::Process(pid) | Target::Group(pid) => i64::from(pid),
    };
    if let Some(refused) = refusal(id, own) {
        return KillOutcome::Refused(refused);
    }
    match send(target, signal) {
        Ok(()) => KillOutcome::Sent,
        Err(errno) => KillOutcome::Failed(errno),
    }
}

/// Sends `signal` to the one process `pid`, after the checks.
pub fn signal_process(pid: i64, signal: Signal) -> KillOutcome {
    #[cfg(unix)]
    {
        match checked(pid) {
            Ok(pid) => signal_with(Target::Process(pid), signal, own(), &mut send),
            Err(refused) => KillOutcome::Refused(refused),
        }
    }
    #[cfg(not(unix))]
    {
        let _ = (pid, signal);
        KillOutcome::Refused(Refused::NotPosix)
    }
}

/// Sends `signal` to the whole group whose leader is `leader`, given as its positive id, after the checks: never this
/// process's own group.
pub fn signal_group_of(leader: i64, signal: Signal) -> KillOutcome {
    #[cfg(unix)]
    {
        match checked(leader) {
            Ok(leader) => signal_with(Target::Group(leader), signal, own(), &mut send),
            Err(refused) => KillOutcome::Refused(refused),
        }
    }
    #[cfg(not(unix))]
    {
        let _ = (leader, signal);
        KillOutcome::Refused(Refused::NotPosix)
    }
}

#[cfg(test)]
mod tests {
    //! The guarded kill, with a recorder for the send: nothing here sends a signal. Own pid and group are made-up
    //! numbers, never this test's.
    use super::*;

    const OWN: Own = Own {
        pid: 4_100,
        group: 4_000,
    };

    fn recorded(target: Target, signal: Signal) -> (KillOutcome, Vec<(Target, Signal)>) {
        let mut sent = Vec::new();
        let outcome = signal_with(target, signal, OWN, &mut |target, signal| {
            sent.push((target, signal));
            Ok(())
        });
        (outcome, sent)
    }

    #[test]
    fn a_pid_is_a_whole_number_from_2_up_written_as_one() {
        assert_eq!(parse_pid("4242"), Ok(4242));
        assert_eq!(parse_pid("2"), Ok(2));
        for text in [
            "",
            " 42",
            "42 ",
            "4x",
            "007",
            "00",
            "+5",
            "-5",
            "-1",
            "0x10",
            "1e3",
            "99999999999",
        ] {
            assert_eq!(parse_pid(text), Err(Refused::NotAPid), "{text:?}");
        }
        assert_eq!(parse_pid("0"), Err(Refused::Reserved));
        assert_eq!(parse_pid("1"), Err(Refused::Reserved));
        assert_eq!(parse_pid("2147483648"), Err(Refused::Reserved));
    }

    #[test]
    fn every_reserved_or_own_target_is_refused_and_nothing_is_sent() {
        for (target, refused) in [
            (Target::Process(0), Refused::Reserved),
            (Target::Process(1), Refused::Reserved),
            (Target::Process(-1), Refused::Reserved),
            (Target::Process(-4242), Refused::Reserved),
            (Target::Process(4_100), Refused::OwnPid),
            (Target::Process(4_000), Refused::OwnGroup),
            (Target::Group(0), Refused::Reserved),
            (Target::Group(1), Refused::Reserved),
            (Target::Group(-4242), Refused::Reserved),
            (Target::Group(4_100), Refused::OwnPid),
            (Target::Group(4_000), Refused::OwnGroup),
        ] {
            let (outcome, sent) = recorded(target, Signal::Kill);
            assert_eq!(outcome, KillOutcome::Refused(refused), "{target:?}");
            assert!(sent.is_empty(), "nothing sent for {target:?}");
        }
    }

    #[test]
    fn a_plain_other_process_or_group_is_sent_its_signal() {
        assert_eq!(
            recorded(Target::Process(4242), Signal::Term),
            (
                KillOutcome::Sent,
                vec![(Target::Process(4242), Signal::Term)]
            )
        );
        assert_eq!(
            recorded(Target::Group(4242), Signal::Kill),
            (KillOutcome::Sent, vec![(Target::Group(4242), Signal::Kill)])
        );
    }

    #[test]
    fn a_systems_refusal_is_the_outcome() {
        let outcome = signal_with(Target::Process(4242), Signal::Term, OWN, &mut |_, _| Err(3));
        assert_eq!(outcome, KillOutcome::Failed(3));
    }
}
