//! A set of changes approved at once in the app (0.37.0; the owner's decision of 2026-11-18: an account page's tabs,
//! Updates, Search on this Mac and How agents sign each keep a draft, applied with one Review and approve). The window
//! prepares each change through its own call, as before: core applies at once what only takes away, and answers the rest
//! `APPROVAL_PENDING`, which `terminal::Prepared` records with core's own line about it, from the preview Rust received.
//! Then one call answers the set (`Call::ApprovalSetAnswer`), here and nowhere else:
//!
//! - Off a Mac nothing attests the app: refused, and each change is approved in Terminal, as before (DA8).
//! - Before macOS is asked anything, every answer must be the very call that answers an approval the app prepared for
//!   that change (`Prepared::holds`), with core's line about it recorded; one that is not refuses the whole set, and
//!   nothing is asked or answered.
//! - One device-owner prompt (DA18), its words built only from those recorded lines — core's, never the window's — naming
//!   every change that waits, each clipped, then "and N more" past a limit.
//! - Then each, in order, is taken once and checked to be what the prompt named (the same change and the same line): one
//!   swapped or taken after the prompt stops the set there. Each runs once; one that does not apply is put back and stops
//!   the set. What follows a stop stays recorded, for the window to revoke.
//!
//! An event service activation the app prepared (a workflow's, the event service switched on, a subscription) is
//! answered here too, as a set of one (0.37.0): `Prepared` keeps it for its digest, with a line built from the call that
//! prepared it, as the event service's answer carries none (`rule_editor::activation_line`).

use crate::allowlist::{ApprovalId, Call};
use crate::app_approvals::{clean, OwnerCheck, Presence, NOT_CONFIRMED};
use crate::ipc::{AppError, CliResult};
use crate::paths::Platform;
use crate::terminal::{Held, Prepared};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

/// The most answers one set holds: more than any page's draft has changes that wait.
pub const SET_LIMIT: usize = 16;

/// The answers of one set: from one to `SET_LIMIT`, each the call that answers one approval the app prepared for a
/// change (`answers_app_approval`) or an event service activation it prepared (`answers_activation`), never a read, a
/// change that prepares, another set or a call that takes a secret, and no approval twice.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "Vec<Call>", into = "Vec<Call>")]
pub struct SetAnswers(Vec<Call>);

impl SetAnswers {
    pub fn answers(&self) -> &[Call] {
        &self.0
    }
}

impl TryFrom<Vec<Call>> for SetAnswers {
    type Error = AppError;

    fn try_from(answers: Vec<Call>) -> Result<Self, Self::Error> {
        if answers.is_empty() || answers.len() > SET_LIMIT {
            return Err(AppError::refused(
                "a set holds from one to 16 approvals to answer",
            ));
        }
        let mut seen: Vec<&str> = Vec::new();
        for answer in &answers {
            let Some((id, answered)) = answer.answers_app_approval() else {
                return Err(AppError::refused(
                    "a set holds only answers to approvals the app prepared",
                ));
            };
            if !(answered.prepares_change() || answer.answers_activation())
                || answer.takes_channel_secret()
            {
                return Err(AppError::refused(
                    "a set holds only answers to changes the app prepared",
                ));
            }
            if seen.contains(&id.as_str()) {
                return Err(AppError::refused("a set answers each approval once"));
            }
            seen.push(id.as_str());
        }
        Ok(SetAnswers(answers))
    }
}

impl From<SetAnswers> for Vec<Call> {
    fn from(value: SetAnswers) -> Self {
        value.0
    }
}

/// The longest the prompt's words may be, in characters: the same bound as every other prompt of the app's (DA18).
const SET_REASON_LIMIT: usize = crate::app_approvals::REASON_LIMIT;

/// A line as the prompt says it after "apply N changes:": its first letter lower-cased where it starts a sentence.
fn lowered(line: &str) -> String {
    let mut characters = line.chars();
    match (characters.next(), characters.clone().next()) {
        (Some(first), Some(second)) if first.is_uppercase() && !second.is_uppercase() => {
            first.to_lowercase().chain(characters).collect()
        }
        _ => line.to_string(),
    }
}

/// What macOS asks before a set is answered (DA18), from core's own lines about the changes alone: "apply 2 changes:
/// let agents send for example/gmail; turn on Search on this Mac". Every line is named whole — never clipped, never "and
/// N more", so no change can hide behind the others (security review of the set call, HIGH and MED). None when the words
/// would not fit `SET_REASON_LIMIT`: such a set is never asked about; the window answers fewer at a time.
pub fn set_reason(lines: &[String]) -> Option<String> {
    let count = lines.len();
    let named: Vec<String> = lines
        .iter()
        .map(|line| lowered(&clean(line, usize::MAX)))
        .collect();
    if count == 0 || named.iter().any(String::is_empty) {
        return None;
    }
    let head = if count == 1 {
        "apply 1 change: ".to_string()
    } else {
        format!("apply {count} changes: ")
    };
    let words = format!("{head}{}", named.join("; "));
    (words.chars().count() <= SET_REASON_LIMIT).then_some(words)
}

/// How many of the answers, from the first, macOS can be asked about at once: their lines' words fit.
fn fitting(lines: &[Vec<String>]) -> usize {
    let mut fits = 0;
    for count in 1..=lines.len() {
        let flat: Vec<String> = lines[..count].iter().flatten().cloned().collect();
        if set_reason(&flat).is_none() {
            break;
        }
        fits = count;
    }
    fits
}

/// What answering the set came to: how many applied, what each answered, and the one that did not, if one did not.
fn outcome(answered: usize, results: Vec<Value>, failed: Option<Value>) -> CliResult {
    CliResult::Ok {
        exit: 0,
        data: json!({ "answered": answered, "results": results, "failed": failed }),
    }
}

fn failed_at(index: usize, code: &str, message: &str, hint: Option<&str>) -> Value {
    json!({ "index": index, "code": code, "message": message, "hint": hint })
}

/// One answer of the set, as checked before the prompt: its approval, the change it answers, and what was recorded.
struct Named<'a> {
    id: &'a ApprovalId,
    answer: &'a Call,
    held: Held,
}

/// Answers a set of approvals the app prepared (`Call::ApprovalSetAnswer`) after one macOS prompt, each once, in order,
/// with `run`, which runs one answer as `cli` would. Refused off a Mac, for any other call, and — with nothing asked — for
/// a set holding an approval the app did not prepare for that very change.
pub fn answer(
    prepared: &Prepared,
    owner: &dyn OwnerCheck,
    call: &Call,
    platform: Platform,
    mut run: impl FnMut(&Call) -> CliResult,
) -> Result<CliResult, AppError> {
    let Call::ApprovalSetAnswer { answers } = call else {
        return Err(AppError::refused(
            "that is not a set of approvals to answer",
        ));
    };
    if platform != Platform::MacOs {
        return Err(AppError::refused(
            "on Windows and Linux each change is approved in Terminal",
        ));
    }
    let mut named: Vec<Named<'_>> = Vec::new();
    for answer in answers.answers() {
        let held = answer.answers_app_approval().and_then(|(id, answered)| {
            prepared
                .held(id)
                .filter(|held| held.call == answered && !held.lines().is_empty())
                .map(|held| (id, held))
        });
        let Some((id, held)) = held else {
            return Err(AppError::refused(
                "that approval is not one the app prepared for this set: review the changes again",
            ));
        };
        named.push(Named { id, answer, held });
    }
    // Every change that waits, named: each part of a label batch that waits in core's words from its own answer, and
    // core's line about any other change.
    let lines: Vec<Vec<String>> = named.iter().map(|each| each.held.lines()).collect();
    let flat: Vec<String> = lines.iter().flatten().cloned().collect();
    // Words that would not fit are never asked about, nor cut: nothing is answered, and the window is told how many,
    // from the first, fit — it answers those first, and a change whose own words never fit in the terminal.
    let Some(words) = set_reason(&flat) else {
        let fits = fitting(&lines);
        return Ok(CliResult::Ok {
            exit: 0,
            data: json!({
                "answered": 0,
                "results": [],
                "fits": fits,
                "failed": failed_at(
                    fits,
                    "APP_SET_TOO_LONG",
                    "too much to name in one macOS prompt: approve fewer at a time",
                    None,
                ),
            }),
        });
    };
    match owner.confirm(&words) {
        Presence::Confirmed => {}
        Presence::Declined => {
            return Ok(CliResult::Failed {
                exit: -1,
                code: "APP_NOT_CONFIRMED".into(),
                message: NOT_CONFIRMED.into(),
                hint: None,
            })
        }
        Presence::Unavailable(why) => {
            return Ok(CliResult::Failed {
                exit: -1,
                code: "APP_OWNER_UNAVAILABLE".into(),
                message: format!("Not approved: this Mac couldn't ask who you are ({why})."),
                hint: None,
            })
        }
    }
    let mut results = Vec::new();
    for (index, each) in named.iter().enumerate() {
        // Taken once, and only as the prompt named it: the same change, with the same line of core's.
        let taken = prepared.take_for(each.id, &each.held.call);
        let same = matches!(&taken, Ok(held) if *held == each.held);
        if !same {
            if let Ok(held) = taken {
                prepared.restore_held(each.id, held);
            }
            return Ok(outcome(
                index,
                results,
                Some(failed_at(
                    index,
                    "APP_SET_CHANGED",
                    "the changes were changed after you approved them: review them again",
                    None,
                )),
            ));
        }
        let result = run(each.answer);
        match result {
            CliResult::Ok { data, .. } => results.push(data),
            other => {
                prepared.restore_held(each.id, each.held.clone());
                let failed = match &other {
                    CliResult::Failed {
                        code,
                        message,
                        hint,
                        ..
                    } => failed_at(index, code, message, hint.as_deref()),
                    _ => failed_at(index, "APP_UNEXPECTED", "core did not apply it", None),
                };
                return Ok(outcome(index, results, Some(failed)));
            }
        }
    }
    Ok(outcome(named.len(), results, None))
}

/// Before an answer runs outside `cli` — a Slack app's client secret or a Resend key, which Rust holds for its approval
/// (`provider_keys`) — macOS asks for the person, as for a set of one: in core's words for that change, whole, or not at
/// all where they don't fit (the terminal's then). Nothing to ask off a Mac, or for a call that answers nothing. None
/// once confirmed; else what the window is told, and nothing runs.
pub fn confirm_alone(
    prepared: &Prepared,
    owner: &dyn OwnerCheck,
    call: &Call,
    platform: Platform,
) -> Result<Option<CliResult>, AppError> {
    let Some((id, answered)) = call.answers_app_approval() else {
        return Ok(None);
    };
    if platform != Platform::MacOs {
        return Ok(None);
    }
    let Some(held) = prepared.held(id).filter(|held| held.call == answered) else {
        return Err(AppError::refused(
            "that approval is not the one the app prepared for this change: prepare the change again",
        ));
    };
    let refused = |code: &str, message: String| {
        Some(CliResult::Failed {
            exit: -1,
            code: code.into(),
            message,
            hint: None,
        })
    };
    let Some(words) = set_reason(&held.lines()) else {
        return Ok(refused(
            "APP_SET_TOO_LONG",
            "too much to name in one macOS prompt: approve it in Terminal".into(),
        ));
    };
    Ok(match owner.confirm(&words) {
        Presence::Confirmed => None,
        Presence::Declined => refused("APP_NOT_CONFIRMED", NOT_CONFIRMED.into()),
        Presence::Unavailable(why) => refused(
            "APP_OWNER_UNAVAILABLE",
            format!("Not approved: this Mac couldn't ask who you are ({why})."),
        ),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app_approvals::fake::FakeOwner;
    use std::sync::Mutex;

    /// Made-up approval ids: `ap_` and 26 of Crockford's letters, the last told apart.
    const IDS: [&str; 8] = [
        "ap_0123456789ABCDEFGHJKMNPQR0",
        "ap_0123456789ABCDEFGHJKMNPQR1",
        "ap_0123456789ABCDEFGHJKMNPQR2",
        "ap_0123456789ABCDEFGHJKMNPQR3",
        "ap_0123456789ABCDEFGHJKMNPQR4",
        "ap_0123456789ABCDEFGHJKMNPQR5",
        "ap_0123456789ABCDEFGHJKMNPQR6",
        "ap_0123456789ABCDEFGHJKMNPQR7",
    ];

    fn call(value: Value) -> Call {
        serde_json::from_value(value.clone()).unwrap_or_else(|error| panic!("{value}: {error}"))
    }

    fn id(text: &str) -> ApprovalId {
        ApprovalId::try_from(text.to_string()).expect("an id")
    }

    /// Core's change preview, as `renderChangePreview` writes it, with `summary` its second line.
    fn preview(summary: &str) -> String {
        format!(
            "CHANGE PREVIEW · approval {} · approved by a yes in the chat · nothing has been changed — approving does not change it\n{summary}\nFor: account example/gmail\n\nIt loosens:\n  something",
            IDS[0]
        )
    }

    /// Five prepared changes, each answered by its own kind, as the drafts send them: (prepare, answer, core's line).
    fn changes() -> Vec<(Value, Value, &'static str)> {
        vec![
            (
                json!({ "kind": "behaviourAllow", "account": "example/gmail", "acts": "send" }),
                json!({ "kind": "behaviourAllowApproved", "account": "example/gmail", "acts": "send", "approvalId": IDS[0] }),
                "Let agents send for example/gmail",
            ),
            (
                json!({ "kind": "searchOn" }),
                json!({ "kind": "searchOn", "appApproval": IDS[1] }),
                "Turn on Search on this Mac",
            ),
            (
                json!({ "kind": "updateLevel", "level": "never" }),
                json!({ "kind": "updateLevelApproved", "level": "never", "approvalId": IDS[2] }),
                "Updates: every-14-days → never",
            ),
            (
                json!({ "kind": "labelStyle", "account": "example/slack", "style": "labelled" }),
                json!({ "kind": "labelStyleApproved", "account": "example/slack", "style": "labelled", "approvalId": IDS[3] }),
                "Post as you, tagged, in example/slack",
            ),
            (
                json!({ "kind": "updateBackgroundJob", "on": true }),
                json!({ "kind": "updateBackgroundJobApproved", "approvalId": IDS[4] }),
                "Set up the background update job",
            ),
        ]
    }

    /// The first `count` changes prepared, each recorded as core answered it, and the set that answers them.
    fn prepared_set(count: usize) -> (Prepared, Call) {
        let prepared = Prepared::default();
        let mut answers = Vec::new();
        for (index, (prepare, answer, line)) in changes().into_iter().take(count).enumerate() {
            prepared.record(
                &call(prepare),
                &CliResult::ApprovalPending {
                    approval_id: IDS[index].into(),
                    preview: preview(line),
                    expires_at: None,
                    profile: None,
                    label: None,
                },
            );
            answers.push(answer);
        }
        (
            prepared,
            call(json!({ "kind": "approvalSetAnswer", "answers": answers })),
        )
    }

    fn ok() -> CliResult {
        CliResult::Ok {
            exit: 0,
            data: json!({ "changed": true }),
        }
    }

    fn data(result: &CliResult) -> Value {
        match result {
            CliResult::Ok { data, .. } => data.clone(),
            other => panic!("not Ok: {other:?}"),
        }
    }

    fn answers_of(set: &Call) -> Vec<Call> {
        match set {
            Call::ApprovalSetAnswer { answers } => answers.answers().to_vec(),
            _ => panic!("a set"),
        }
    }

    #[test]
    fn one_prompt_names_every_change_from_cores_lines_then_each_runs_once_in_order() {
        let (prepared, set) = prepared_set(3);
        let owner = FakeOwner::new(Presence::Confirmed);
        let mut ran = Vec::new();
        let result = answer(&prepared, &owner, &set, Platform::MacOs, |each| {
            ran.push(each.clone());
            ok()
        })
        .expect("answered");
        assert_eq!(
            data(&result),
            json!({ "answered": 3, "results": [{ "changed": true }, { "changed": true }, { "changed": true }], "failed": null })
        );
        assert_eq!(
            owner.asked(),
            ["apply 3 changes: let agents send for example/gmail; turn on Search on this Mac; updates: every-14-days → never"]
        );
        assert_eq!(ran, answers_of(&set), "each once, in order");
        for each in answers_of(&set) {
            let (approval, answered) = each.answers_app_approval().expect("an answer");
            assert!(!prepared.holds(approval, &answered), "taken once");
        }
        // Answered again, nothing is held: refused, with nothing asked.
        let again = FakeOwner::new(Presence::Confirmed);
        assert!(answer(&prepared, &again, &set, Platform::MacOs, |_| ok()).is_err());
        assert!(again.asked().is_empty());
    }

    #[test]
    fn the_words_are_cores_recorded_lines_never_the_calls_and_one_change_is_said_alone() {
        let (prepared, set) = prepared_set(1);
        let owner = FakeOwner::new(Presence::Confirmed);
        answer(&prepared, &owner, &set, Platform::MacOs, |_| ok()).expect("answered");
        assert_eq!(
            owner.asked(),
            ["apply 1 change: let agents send for example/gmail"]
        );
        // A preview inside a whole envelope, or of another shape, gives its line; an empty one gives none.
        let enveloped = format!(
            "<untrusted-content boundary=\"T3st0001\" field=\"preview\">\n{}\n</untrusted-content boundary=\"T3st0001\">",
            preview("Let agents reply for example/gmail")
        );
        assert_eq!(
            crate::terminal::pending_summary(&enveloped).as_deref(),
            Some("Let agents reply for example/gmail")
        );
        assert_eq!(
            crate::terminal::pending_summary("\n  Updates: auto → never\nmore").as_deref(),
            Some("Updates: auto → never")
        );
        assert_eq!(
            crate::terminal::pending_summary("CHANGE PREVIEW · x\n\n"),
            None
        );
        // A record with no line of core's (an activation the rule editor prepared) is not one a set may name.
        let bare = Prepared::default();
        bare.restore(
            &id(IDS[0]),
            call(json!({ "kind": "behaviourAllow", "account": "example/gmail", "acts": "send" })),
        );
        let set = call(json!({ "kind": "approvalSetAnswer", "answers": [changes()[0].1] }));
        let asked = FakeOwner::new(Presence::Confirmed);
        assert!(answer(&bare, &asked, &set, Platform::MacOs, |_| ok()).is_err());
        assert!(asked.asked().is_empty());
    }

    #[test]
    fn a_label_batch_is_named_by_every_part_that_waits_from_cores_answer() {
        let (prepared, _) = prepared_set(1);
        let batch = json!([{ "change": "show", "part": "word", "to": "off" }, { "change": "accountName", "account": "example/gmail", "name": "Jo Ops" }]);
        prepared.record(
            &call(json!({ "kind": "labelApply", "changes": batch })),
            &CliResult::ApprovalPending {
                approval_id: IDS[5].into(),
                preview: preview("Change how agents sign: 2 changes, reviewed together"),
                expires_at: None,
                profile: None,
                label: Some(Box::new(crate::ipc::PendingLabel {
                    waits: vec![
                        "Stop showing the agent word on every account".into(),
                        "Sign as \"Jo Ops\" for example/gmail".into(),
                    ],
                    effects: vec![],
                })),
            },
        );
        let set = call(json!({ "kind": "approvalSetAnswer", "answers": [
            { "kind": "behaviourAllowApproved", "account": "example/gmail", "acts": "send", "approvalId": IDS[0] },
            { "kind": "labelApply", "changes": batch, "appApproval": IDS[5] }
        ] }));
        let owner = FakeOwner::new(Presence::Confirmed);
        answer(&prepared, &owner, &set, Platform::MacOs, |_| ok()).expect("answered");
        let asked = owner.asked();
        assert_eq!(asked.len(), 1);
        assert!(asked[0].starts_with("apply 3 changes: "), "{}", asked[0]);
        assert!(
            asked[0].contains("stop showing the agent word on every account"),
            "{}",
            asked[0]
        );
        assert!(
            asked[0].contains("sign as \"Jo Ops\" for example/gmail"),
            "{}",
            asked[0]
        );
        assert!(!asked[0].contains("reviewed together"), "{}", asked[0]);
    }

    /// Security review of the set call, HIGH, MED and LOW: every line named whole, never clipped and never "and N more",
    /// within the 160 characters every prompt of the app keeps to; words past that are never asked about.
    /// Security review of the set call, MED: on a Mac no answer to a change the app prepared runs alone, with no prompt —
    /// every one of the allow-list's, an event service activation's too (0.37.0), is refused by `guard`, asking nothing
    /// and running nothing, and each is one a set of one takes; off a Mac each runs as before, where core refuses the app
    /// as unattested.
    #[test]
    fn on_a_mac_every_answer_alone_is_refused_and_each_is_one_a_set_takes() {
        let mut answers = 0;
        let mut activations = 0;
        for (sample, value) in crate::allowlist::samples() {
            if sample.answers_app_approval().is_none() {
                continue;
            }
            if sample.answers_activation() {
                activations += 1;
            }
            answers += 1;
            let owner = FakeOwner::new(Presence::Confirmed);
            let refused = crate::app_approvals::guard(
                &crate::app_approvals::Shown::default(),
                &Prepared::default(),
                &owner,
                &sample,
                Platform::MacOs,
                || panic!("{value}: ran alone on a Mac"),
                |_: &crate::allowlist::Words, _: &[u8]| -> CliResult {
                    panic!("{value}: answered")
                },
            );
            assert!(refused.is_err(), "{value}");
            assert!(owner.asked().is_empty(), "{value}");
            let mut ran = false;
            let _ = crate::app_approvals::guard(
                &crate::app_approvals::Shown::default(),
                &Prepared::default(),
                &owner,
                &sample,
                Platform::Linux,
                || {
                    ran = true;
                    Ok(ok())
                },
                |_: &crate::allowlist::Words, _: &[u8]| -> CliResult {
                    panic!("{value}: answered")
                },
            );
            assert!(ran, "{value}: off a Mac it runs as before");
            if !sample.takes_channel_secret() {
                assert!(
                    serde_json::from_value::<Call>(
                        json!({ "kind": "approvalSetAnswer", "answers": [value] })
                    )
                    .is_ok(),
                    "{value}: a set of one takes it"
                );
            }
        }
        assert!(answers >= 20, "the samples answer approvals: {answers}");
        assert_eq!(activations, 3, "a rule's, switching on, a subscription's");
    }

    #[test]
    fn an_answer_run_outside_cli_asks_macos_first_in_cores_words() {
        let (prepared, set) = prepared_set(1);
        let answer = answers_of(&set).remove(0);
        // Declined: refused, and it stays waiting.
        let declined = FakeOwner::new(Presence::Declined);
        let refused = confirm_alone(&prepared, &declined, &answer, Platform::MacOs).expect("asked");
        assert!(
            matches!(refused, Some(CliResult::Failed { ref code, .. }) if code == "APP_NOT_CONFIRMED"),
            "{refused:?}"
        );
        assert_eq!(
            declined.asked(),
            ["apply 1 change: let agents send for example/gmail"]
        );
        // Confirmed: nothing to say, and the caller runs it.
        let owner = FakeOwner::new(Presence::Confirmed);
        assert_eq!(
            confirm_alone(&prepared, &owner, &answer, Platform::MacOs).expect("asked"),
            None
        );
        assert_eq!(owner.asked().len(), 1);
        // Not prepared by the app: refused, asking nothing. Off a Mac, or a call that answers nothing: nothing to ask.
        let never = FakeOwner::new(Presence::Confirmed);
        assert!(confirm_alone(&Prepared::default(), &never, &answer, Platform::MacOs).is_err());
        assert_eq!(
            confirm_alone(&Prepared::default(), &never, &answer, Platform::Linux).expect("off"),
            None
        );
        let prepare = call(changes()[0].0.clone());
        assert_eq!(
            confirm_alone(&prepared, &never, &prepare, Platform::MacOs).expect("nothing"),
            None
        );
        assert!(never.asked().is_empty());
    }

    #[test]
    fn every_line_is_named_whole_and_words_past_the_limit_are_never_asked() {
        // Eight short lines fit: every one is named, the eighth too, and nothing is counted.
        let many: Vec<String> = (1..=8).map(|n| format!("Turn on change {n}")).collect();
        let words = set_reason(&many).expect("it fits");
        assert!(words.contains("turn on change 8"), "{words}");
        assert!(!words.contains("more"), "{words}");
        assert_eq!(SET_REASON_LIMIT, 160);
        // A long line is named whole, never cut where it would hide what it loosens.
        let long = "Let agents send, reply and forward for example/gmail, and let it change its settings without asking you";
        let words = set_reason(&[long.to_string()]).expect("it fits");
        assert_eq!(words, format!("apply 1 change: {}", lowered(long)));
        assert!(!words.contains('…'), "{words}");
        // One line too long for the prompt alone, or lines too long together: never asked about.
        assert_eq!(set_reason(&[long.repeat(2)]), None);
        assert_eq!(set_reason(&[long.to_string(), long.to_string()]), None);
        assert_eq!(set_reason(&[]), None);
        // Nothing invisible reaches the prompt.
        assert_eq!(
            set_reason(&["Let agents\u{202e} send\nfor example/gmail".to_string()]).as_deref(),
            Some("apply 1 change: let agents send for example/gmail")
        );
    }

    #[test]
    fn a_set_whose_words_do_not_fit_asks_nothing_answers_nothing_and_says_how_many_fit() {
        // Five changes are too much to name in 160 characters; the first four are not.
        let (prepared, set) = prepared_set(5);
        let owner = FakeOwner::new(Presence::Confirmed);
        let result = answer(&prepared, &owner, &set, Platform::MacOs, |_| {
            panic!("ran without a prompt")
        })
        .expect("answered");
        let said = data(&result);
        assert_eq!(said["answered"], 0);
        assert_eq!(said["fits"], 4);
        assert_eq!(said["failed"]["code"], "APP_SET_TOO_LONG");
        assert!(
            owner.asked().is_empty(),
            "nothing is asked: no change hides as \"and 1 more\""
        );
        for (index, (prepare, _, _)) in changes().into_iter().enumerate() {
            assert!(
                prepared.holds(&id(IDS[index]), &call(prepare)),
                "{index}: still waiting"
            );
        }
        // The four that fit are one prompt, each named whole.
        let four = call(json!({ "kind": "approvalSetAnswer", "answers": &answers_of(&set)[..4] }));
        answer(&prepared, &owner, &four, Platform::MacOs, |_| ok()).expect("answered");
        assert_eq!(
            owner.asked(),
            ["apply 4 changes: let agents send for example/gmail; turn on Search on this Mac; updates: every-14-days → never; post as you, tagged, in example/slack"]
        );
        // A change whose own words never fit: refused, no prompt, nothing fits.
        let alone = Prepared::default();
        alone.record(
            &call(changes()[0].0.clone()),
            &CliResult::ApprovalPending {
                approval_id: IDS[0].into(),
                preview: preview(&"Let agents send for example/gmail, ".repeat(6)),
                expires_at: None,
                profile: None,
                label: None,
            },
        );
        let one = call(json!({ "kind": "approvalSetAnswer", "answers": [changes()[0].1] }));
        let never = FakeOwner::new(Presence::Confirmed);
        let result =
            answer(&alone, &never, &one, Platform::MacOs, |_| panic!("ran")).expect("answered");
        assert_eq!(data(&result)["fits"], 0);
        assert!(never.asked().is_empty());
    }

    #[test]
    fn an_approval_not_prepared_for_that_change_refuses_the_set_and_asks_nothing() {
        let (prepared, _) = prepared_set(2);
        // Prepared for another account: the change it answers is another.
        let other = call(json!({ "kind": "approvalSetAnswer", "answers": [
            { "kind": "behaviourAllowApproved", "account": "other/gmail", "acts": "send", "approvalId": IDS[0] },
            { "kind": "searchOn", "appApproval": IDS[1] }
        ] }));
        // An id nothing prepared.
        let unknown = call(json!({ "kind": "approvalSetAnswer", "answers": [
            { "kind": "searchOn", "appApproval": IDS[1] },
            { "kind": "updateLevelApproved", "level": "never", "approvalId": IDS[7] }
        ] }));
        for set in [other, unknown] {
            let owner = FakeOwner::new(Presence::Confirmed);
            let refused = answer(&prepared, &owner, &set, Platform::MacOs, |_| {
                panic!("nothing runs")
            });
            assert!(refused.is_err(), "{set:?}");
            assert!(owner.asked().is_empty(), "no prompt");
        }
        // Both stay recorded.
        for (index, (prepare, _, _)) in changes().into_iter().take(2).enumerate() {
            assert!(prepared.holds(&id(IDS[index]), &call(prepare)));
        }
    }

    /// An owner check that, while macOS asks, has the record of `id` swapped for another change, or forgotten.
    struct Swapping<'a> {
        prepared: &'a Prepared,
        id: ApprovalId,
        to: Option<Held>,
        asked: Mutex<usize>,
    }

    impl OwnerCheck for Swapping<'_> {
        fn confirm(&self, _: &str) -> Presence {
            *self.asked.lock().expect("asked") += 1;
            match &self.to {
                Some(held) => self.prepared.restore_held(&self.id, held.clone()),
                None => self.prepared.forget(self.id.as_str()),
            }
            Presence::Confirmed
        }
    }

    #[test]
    fn a_set_swapped_after_the_prompt_answers_nothing_past_that_point() {
        let swaps = [
            // Taken some other way while macOS asked.
            None,
            // The same change, with another line of core's: not what the prompt named.
            Some(Held {
                call: call(json!({ "kind": "searchOn" })),
                summary: Some("Turn on Search and let it read every account".into()),
                label_waits: None,
            }),
            // Another change under the same id.
            Some(Held {
                call: call(json!({ "kind": "updateLevel", "level": "never" })),
                summary: Some("Turn on Search on this Mac".into()),
                label_waits: None,
            }),
        ];
        for swap in swaps {
            let (prepared, set) = prepared_set(3);
            let owner = Swapping {
                prepared: &prepared,
                id: id(IDS[1]),
                to: swap.clone(),
                asked: Mutex::new(0),
            };
            let mut ran = Vec::new();
            let result = answer(&prepared, &owner, &set, Platform::MacOs, |each| {
                ran.push(each.clone());
                ok()
            })
            .expect("answered");
            assert_eq!(*owner.asked.lock().expect("asked"), 1);
            let said = data(&result);
            assert_eq!(said["answered"], 1, "{swap:?}");
            assert_eq!(said["failed"]["index"], 1);
            assert_eq!(said["failed"]["code"], "APP_SET_CHANGED");
            assert_eq!(ran, answers_of(&set)[..1], "only the one before it ran");
            // The third stays recorded, for the window to revoke; the swapped record is left as it is now.
            assert!(prepared.holds(&id(IDS[2]), &call(changes()[2].0.clone())));
            assert_eq!(prepared.held(&id(IDS[1])), swap);
        }
    }

    #[test]
    fn a_declined_or_unavailable_prompt_answers_nothing_and_keeps_every_record() {
        for says in [
            Presence::Declined,
            Presence::Unavailable("no way to ask".into()),
        ] {
            let (prepared, set) = prepared_set(3);
            let owner = FakeOwner::new(says);
            let result = answer(&prepared, &owner, &set, Platform::MacOs, |_| {
                panic!("nothing runs")
            })
            .expect("answered");
            assert!(matches!(
                result,
                CliResult::Failed { ref code, .. } if code == "APP_NOT_CONFIRMED" || code == "APP_OWNER_UNAVAILABLE"
            ));
            assert_eq!(owner.asked().len(), 1);
            for (index, (prepare, _, _)) in changes().into_iter().take(3).enumerate() {
                assert!(prepared.holds(&id(IDS[index]), &call(prepare)));
            }
        }
    }

    #[test]
    fn a_failure_stops_the_set_puts_that_one_back_and_leaves_the_rest_recorded() {
        let (prepared, set) = prepared_set(4);
        let owner = FakeOwner::new(Presence::Confirmed);
        let mut ran = Vec::new();
        let result = answer(&prepared, &owner, &set, Platform::MacOs, |each| {
            ran.push(each.clone());
            if ran.len() == 2 {
                CliResult::Failed {
                    exit: 1,
                    code: "LOOSENING_REFUSED".into(),
                    message: "this is not the change that was approved".into(),
                    hint: Some("Review it again.".into()),
                }
            } else {
                ok()
            }
        })
        .expect("answered");
        assert_eq!(
            data(&result),
            json!({ "answered": 1, "results": [{ "changed": true }], "failed": {
                "index": 1, "code": "LOOSENING_REFUSED",
                "message": "this is not the change that was approved", "hint": "Review it again."
            } })
        );
        assert_eq!(
            ran,
            answers_of(&set)[..2],
            "each once, and none after the failure"
        );
        let changes = changes();
        assert!(
            !prepared.holds(&id(IDS[0]), &call(changes[0].0.clone())),
            "taken"
        );
        let back = prepared.held(&id(IDS[1])).expect("put back");
        assert_eq!(back.call, call(changes[1].0.clone()));
        assert_eq!(
            back.summary.as_deref(),
            Some(changes[1].2),
            "with core's line"
        );
        for index in 2..4 {
            assert!(prepared.holds(&id(IDS[index]), &call(changes[index].0.clone())));
        }
    }

    #[test]
    fn off_a_mac_and_for_another_call_it_is_refused() {
        let (prepared, set) = prepared_set(2);
        let owner = FakeOwner::new(Presence::Confirmed);
        for platform in [Platform::Windows, Platform::Linux] {
            assert!(answer(&prepared, &owner, &set, platform, |_| panic!(
                "nothing runs"
            ))
            .is_err());
        }
        let not_a_set = call(json!({ "kind": "searchOn", "appApproval": IDS[1] }));
        assert!(
            answer(&prepared, &owner, &not_a_set, Platform::MacOs, |_| panic!(
                "nothing runs"
            ))
            .is_err()
        );
        assert!(owner.asked().is_empty());
    }

    #[test]
    fn a_set_holds_from_one_to_sixteen_distinct_answers_to_prepared_changes_only() {
        let answer_to = |index: usize| json!({ "kind": "updateLevelApproved", "level": "never", "approvalId": format!("ap_0123456789ABCDEFGHJKMNPQ{index:02}") });
        let set = |answers: Vec<Value>| json!({ "kind": "approvalSetAnswer", "answers": answers });
        assert!(serde_json::from_value::<Call>(set((0..16).map(answer_to).collect())).is_ok());
        // An event service activation's approval, for its digest (0.37.0), beside a change's.
        assert!(serde_json::from_value::<Call>(set(vec![
            json!({ "kind": "eventsCollectionApprove", "approvalId": IDS[0], "digest": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef" }),
            answer_to(1),
        ]))
        .is_ok());
        for refused in [
            set(vec![]),
            set((0..17).map(answer_to).collect()),
            // The same approval twice.
            set(vec![answer_to(1), answer_to(1)]),
            // A change that prepares, not an answer.
            set(vec![json!({ "kind": "searchOn" })]),
            // A read.
            set(vec![json!({ "kind": "approvalsPending" })]),
            // An answer to an agent's approval, which only `approvalAnswer` takes.
            set(vec![
                json!({ "kind": "approvalAnswer", "approvalId": IDS[0] }),
            ]),
            // Preparing an activation, not answering one.
            set(vec![json!({ "kind": "eventsEnableAll" })]),
            set(vec![
                json!({ "kind": "eventsRuleEnable", "ruleId": "invoices", "version": 3 }),
            ]),
            // An activation's approval with anything beside its id and digest.
            set(vec![
                json!({ "kind": "eventsRuleApprove", "approvalId": IDS[0], "digest": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef", "words": "apply nothing" }),
            ]),
            // A set inside a set.
            set(vec![set(vec![answer_to(1)])]),
            // Anything else beside the answers.
            json!({ "kind": "approvalSetAnswer", "answers": [answer_to(1)], "words": "apply nothing" }),
        ] {
            assert!(
                serde_json::from_value::<Call>(refused.clone()).is_err(),
                "{refused}"
            );
        }
    }

    #[test]
    fn the_set_builds_no_words_and_guard_never_runs_it() {
        let (prepared, set) = prepared_set(2);
        assert!(set.words().is_err());
        let owner = FakeOwner::new(Presence::Confirmed);
        let refused = crate::app_approvals::guard(
            &crate::app_approvals::Shown::new(),
            &prepared,
            &owner,
            &set,
            Platform::MacOs,
            || panic!("nothing runs"),
            |_, _| panic!("nothing runs"),
        );
        assert!(refused.is_err());
        assert!(owner.asked().is_empty());
    }

    const DIGEST: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    /// The three activations the app prepares, as the event service answers each (`approvalId`, `binding.digest`, and no
    /// line about it), the answer that approves it in the app, and the line macOS names it by.
    fn activations() -> Vec<(Value, Value, &'static str)> {
        vec![
            (
                json!({ "kind": "eventsRuleEnable", "ruleId": "invoices", "version": 3 }),
                json!({ "kind": "eventsRuleApprove", "approvalId": IDS[0], "digest": DIGEST }),
                "apply 1 change: switch on the workflow invoices, version 3",
            ),
            (
                json!({ "kind": "eventsEnableAll" }),
                json!({ "kind": "eventsCollectionApprove", "approvalId": IDS[0], "digest": DIGEST }),
                "apply 1 change: switch on watching your accounts",
            ),
            (
                json!({ "kind": "eventsSubscriberEnable", "subscriberId": "events-dashboard", "version": 2 }),
                json!({ "kind": "eventsSubscriberApprove", "approvalId": IDS[0], "digest": DIGEST }),
                "apply 1 change: let the subscriber events-dashboard receive events, version 2",
            ),
        ]
    }

    /// What the event service answers a prepared activation with: its approval and the digest it binds, no preview.
    fn activation_prepared(prepare: &Value) -> Prepared {
        let prepared = Prepared::default();
        prepared.record(
            &call(prepare.clone()),
            &CliResult::Ok {
                exit: 0,
                data: json!({
                    "intentId": "intent-1",
                    "approvalId": IDS[0],
                    "binding": { "digest": DIGEST, "activationKind": "rule", "versions": [] },
                    "kind": "rule",
                    "status": "pending"
                }),
            },
        );
        prepared
    }

    /// 0.37.0, the follow-up of the set call's review: an event service activation approved in the app — a workflow's,
    /// the event service switched on, a subscription — asks macOS first, as every other answer does. Alone it is refused
    /// on a Mac; as a set of one it runs only on macOS's yes, once, after a prompt naming it in words built from the call
    /// that prepared it, never the window's; declined, or with no way to ask, nothing runs and it stays waiting.
    #[test]
    fn an_activation_is_approved_in_the_app_only_after_macos_names_it() {
        for (prepare, answer_value, words) in activations() {
            let approve = call(answer_value.clone());
            let set =
                call(json!({ "kind": "approvalSetAnswer", "answers": [answer_value.clone()] }));
            // Alone, on a Mac: refused, nothing asked and nothing run.
            let owner = FakeOwner::new(Presence::Confirmed);
            let alone = crate::app_approvals::guard(
                &crate::app_approvals::Shown::new(),
                &activation_prepared(&prepare),
                &owner,
                &approve,
                Platform::MacOs,
                || panic!("{prepare}: ran alone on a Mac"),
                |_, _| panic!("{prepare}: answered"),
            );
            assert!(alone.is_err(), "{prepare}");
            assert!(owner.asked().is_empty(), "{prepare}");
            // Declined, or no way to ask: nothing runs, and it stays waiting for Approve again or Cancel's revoke.
            for says in [
                Presence::Declined,
                Presence::Unavailable("no way to ask".into()),
            ] {
                let prepared = activation_prepared(&prepare);
                let owner = FakeOwner::new(says);
                let result = answer_set(&prepared, &owner, &set, |_| panic!("nothing runs"));
                assert!(
                    matches!(&result, CliResult::Failed { code, .. }
                        if code == "APP_NOT_CONFIRMED" || code == "APP_OWNER_UNAVAILABLE"),
                    "{prepare}: {result:?}"
                );
                assert_eq!(owner.asked(), [words], "{prepare}");
                assert!(prepared.holds(&id(IDS[0]), &approve), "{prepare}: kept");
            }
            // Confirmed: it runs once, as that very answer, and is taken.
            let prepared = activation_prepared(&prepare);
            let owner = FakeOwner::new(Presence::Confirmed);
            let mut ran = Vec::new();
            let result = answer_set(&prepared, &owner, &set, |each| {
                ran.push(each.clone());
                ok()
            });
            assert_eq!(data(&result)["answered"], 1, "{prepare}");
            assert_eq!(owner.asked(), [words], "{prepare}");
            assert_eq!(ran, std::slice::from_ref(&approve), "{prepare}");
            assert!(
                !prepared.holds(&id(IDS[0]), &approve),
                "{prepare}: taken once"
            );
            // Not prepared by the app (an agent's, at the event service), or for another digest: refused, nothing asked.
            let other = call(json!({ "kind": "approvalSetAnswer", "answers": [{
                "kind": answer_value["kind"], "approvalId": IDS[0], "digest": "a".repeat(64)
            }] }));
            for (prepared, set) in [
                (Prepared::default(), set.clone()),
                (activation_prepared(&prepare), other),
            ] {
                let never = FakeOwner::new(Presence::Confirmed);
                assert!(
                    answer(&prepared, &never, &set, Platform::MacOs, |_| panic!(
                        "nothing runs"
                    ))
                    .is_err(),
                    "{prepare}"
                );
                assert!(never.asked().is_empty(), "{prepare}");
            }
            // Off a Mac the set is refused, and the answer alone runs as before: the event service refuses the app as
            // unattested there, and the review offers the terminal.
            assert!(answer(
                &activation_prepared(&prepare),
                &owner,
                &set,
                Platform::Linux,
                |_| panic!("nothing runs")
            )
            .is_err());
            let mut ran_alone = false;
            let _ = crate::app_approvals::guard(
                &crate::app_approvals::Shown::new(),
                &activation_prepared(&prepare),
                &owner,
                &approve,
                Platform::Linux,
                || {
                    ran_alone = true;
                    Ok(ok())
                },
                |_, _| panic!("{prepare}: answered"),
            );
            assert!(ran_alone, "{prepare}: off a Mac it runs as before");
        }
    }

    fn answer_set(
        prepared: &Prepared,
        owner: &dyn OwnerCheck,
        set: &Call,
        run: impl FnMut(&Call) -> CliResult,
    ) -> CliResult {
        answer(prepared, owner, set, Platform::MacOs, run).expect("answered")
    }

    /// An activation's line is built from the call that prepared it, whole: a workflow whose name is too long for one
    /// prompt is never asked about, nor cut — the review sends the person to the terminal (`APP_SET_TOO_LONG`).
    #[test]
    fn an_activation_named_too_long_for_one_prompt_is_the_terminals() {
        let long = format!("invoices-{}", "a".repeat(119));
        let prepare = json!({ "kind": "eventsRuleEnable", "ruleId": long, "version": 3 });
        assert_eq!(
            crate::rule_editor::activation_line(&call(prepare.clone())).as_deref(),
            Some(format!("Switch on the workflow {long}, version 3").as_str())
        );
        let prepared = activation_prepared(&prepare);
        let set = call(json!({ "kind": "approvalSetAnswer", "answers": [activations()[0].1] }));
        let owner = FakeOwner::new(Presence::Confirmed);
        let said = data(&answer_set(&prepared, &owner, &set, |_| {
            panic!("nothing runs")
        }));
        assert_eq!(said["failed"]["code"], "APP_SET_TOO_LONG");
        assert_eq!(said["fits"], 0);
        assert!(owner.asked().is_empty());
        assert!(
            prepared.rule_activation(&id(IDS[0])).is_ok(),
            "kept, for Approve in Terminal"
        );
        // Nothing but the three activations has a line of this kind.
        assert_eq!(
            crate::rule_editor::activation_line(&call(json!({ "kind": "searchOn" }))),
            None
        );
    }

    /// The follow-up of the label rows' review: behaviour, taking, Search, connection, profile, account, activity and
    /// workspace approvals answered in the app — and every other answer to a change the app prepares — ask macOS first,
    /// on a Mac, naming the change in core's own line from the preview it came back with. For each of the allow-list's
    /// answers: prepared as core answers it, then answered as a set of one, declined (nothing runs, it stays waiting) and
    /// confirmed (one prompt in core's words, then that answer, once).
    #[test]
    fn every_kind_of_answer_waits_for_macos_naming_it_in_cores_line() {
        let line = "Let agents send for example/gmail";
        let mut kinds: Vec<String> = Vec::new();
        // Slack's send mode answered in the app, which the allow-list's samples prepare but do not answer.
        let extra = json!({ "kind": "slackModeSet", "account": "example/slack", "mode": "send", "appApproval": IDS[0] });
        let answers = crate::allowlist::samples()
            .into_iter()
            .chain([(call(extra.clone()), extra)]);
        for (sample, value) in answers {
            let Some((approval, answered)) = sample.answers_app_approval() else {
                continue;
            };
            if sample.answers_activation() || sample.takes_channel_secret() {
                continue;
            }
            let prepared = || {
                let prepared = Prepared::default();
                prepared.record(
                    &answered,
                    &CliResult::ApprovalPending {
                        approval_id: approval.as_str().into(),
                        preview: preview(line),
                        expires_at: None,
                        profile: None,
                        label: None,
                    },
                );
                prepared
            };
            let set = call(json!({ "kind": "approvalSetAnswer", "answers": [value.clone()] }));
            let waiting = prepared();
            let declined = FakeOwner::new(Presence::Declined);
            let result = answer_set(&waiting, &declined, &set, |_| panic!("{value}: ran"));
            assert!(
                matches!(&result, CliResult::Failed { code, .. } if code == "APP_NOT_CONFIRMED"),
                "{value}: {result:?}"
            );
            assert!(waiting.holds(approval, &answered), "{value}: kept");
            let confirmed = prepared();
            let owner = FakeOwner::new(Presence::Confirmed);
            let mut ran = Vec::new();
            let result = answer_set(&confirmed, &owner, &set, |each| {
                ran.push(each.clone());
                ok()
            });
            assert_eq!(data(&result)["answered"], 1, "{value}");
            assert_eq!(
                owner.asked(),
                [format!("apply 1 change: {}", lowered(line))],
                "{value}"
            );
            assert_eq!(ran, std::slice::from_ref(&sample), "{value}");
            kinds.push(value["kind"].as_str().unwrap_or_default().to_string());
        }
        for kind in [
            "behaviourAllowApproved",
            "behaviourClearApproved",
            "takingChange",
            "searchOn",
            "searchAccountsAdd",
            "searchModelSet",
            "connectionAdd",
            "connectionChange",
            "orgAdd",
            "orgUpdate",
            "orgRemove",
            "accountRemoveApproved",
            "accountPolicy",
            "slackModeSet",
            "activityRetention",
            "tenantMove",
        ] {
            assert!(kinds.iter().any(|seen| seen == kind), "{kind}: {kinds:?}");
        }
    }
}
