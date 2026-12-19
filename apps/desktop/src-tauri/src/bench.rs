//! Test cases, real examples and a simpler version (0.37.0 round 3, design 2026-10-29-describe-test-bench §2.4,
//! §3.5, §4.3): the events service's `workflow cases …`, `workflow examples -` and `workflow simplify -`, and the
//! channels' own read-only `search`, which the Test panel looks through for real examples.
//!
//! - **Cases and examples are the person's:** a case can hold a copy of a real message, so the CLI refuses them inside
//!   an MCP server and to an agent's shell, and the event service takes them only from the person's origin. Each
//!   document — a case, a run of the cases, an examples request — rides on stdin as compact JSON, never in argv, and is
//!   checked here first: one JSON object of exactly its fields, at most `BENCH_DOCUMENT_LIMIT` bytes. The event service
//!   reads the rest.
//! - **A simpler version** is content-free, as `workflow check` is: its document is a rule document, on stdin.
//! - **The live search** is the channel's own `search`, read-only, with the person's own sign-in: Gmail's over one
//!   mailbox's messages, Slack's over one workspace. Its words are free text, passed as one word after `--`, so no option
//!   is read past them however they start (`runner::argv` puts `--json` and the pins before it). Nothing is sent.

use crate::allowlist::{Call, Shape, Words};
use crate::ipc::AppError;
use crate::launchers::Product;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::time::Duration;

/// The first events service with test cases, real examples and a simpler version (0.37.0): an older one says "Needs
/// 0.37.0 or later" (DA12).
pub const BENCH_VERSION: &str = "0.37.0";

/// The most a case, a run of the cases or an examples request may be, in bytes of compact JSON: a run carries a
/// document and up to 200 cases, and an examples request up to 200 hits.
pub const BENCH_DOCUMENT_LIMIT: usize = 256 * 1024;

/// The most rows Gmail's `search` gives in one page, and Slack's.
pub const GMAIL_SEARCH_LIMIT: u64 = 50;
pub const SLACK_SEARCH_LIMIT: u64 = 100;

const TIMEOUT: Duration = Duration::from_secs(30);
/// A run of the cases may ask up to 20 judges for real, one after another, so it has longer than a read.
const CASES_RUN_TIMEOUT: Duration = Duration::from_secs(180);
/// Real examples open what the event service still holds of up to 400 messages.
const EXAMPLES_TIMEOUT: Duration = Duration::from_secs(60);

fn compact(value: &Value) -> Vec<u8> {
    serde_json::to_vec(value).unwrap_or_default()
}

/// One JSON object of exactly these fields, at most `BENCH_DOCUMENT_LIMIT` bytes.
fn closed(value: &Value, keys: &[&str], what: &str) -> Result<(), AppError> {
    let Value::Object(map) = value else {
        return Err(AppError::refused(format!("{what} is one JSON object")));
    };
    if !same_keys(map, keys) {
        return Err(AppError::refused(format!(
            "{what} has exactly its fields: {}",
            keys.join(", ")
        )));
    }
    if compact(value).len() > BENCH_DOCUMENT_LIMIT {
        return Err(AppError::refused(format!("{what} is at most 256 KiB")));
    }
    Ok(())
}

fn same_keys(map: &Map<String, Value>, keys: &[&str]) -> bool {
    map.len() == keys.len() && keys.iter().all(|key| map.contains_key(*key))
}

macro_rules! bench_document {
    ($(#[$meta:meta])* $name:ident, [$($key:literal),*], $what:literal) => {
        $(#[$meta])*
        #[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
        #[serde(try_from = "Value", into = "Value")]
        pub struct $name(Value);

        impl TryFrom<Value> for $name {
            type Error = AppError;

            fn try_from(value: Value) -> Result<Self, Self::Error> {
                closed(&value, &[$($key),*], $what)?;
                Ok($name(value))
            }
        }

        impl From<$name> for Value {
            fn from(document: $name) -> Value {
                document.0
            }
        }

        impl $name {
            /// The document as the CLI reads it on stdin: compact JSON.
            pub fn bytes(&self) -> Vec<u8> {
                compact(&self.0)
            }
        }
    };
}

bench_document!(
    /// A test case as it is added or replaced (`WorkflowCaseInputV1`): its name, message, answers, whether it asks the
    /// judges for real, what should happen and where it came from.
    CaseInput,
    ["name", "message", "answers", "realJudges", "expect", "source"],
    "a test case"
);
bench_document!(
    /// A run of the cases (`CasesRunRequestV1`): the document to run on, the kept cases or the inline ones, real judges,
    /// and whether each kept case's last result is written.
    CasesRunRequest,
    ["document", "caseIds", "cases", "realJudges", "keep"],
    "a run of the cases"
);
bench_document!(
    /// What real examples are looked for (`ExamplesRequestV1`): the workflow's document, the person's words, how far
    /// back, how many, and the search's hits, or none for the event service's own record.
    ExamplesRequest,
    ["document", "words", "since", "limit", "hits"],
    "an examples request"
);

/// A test case's id, as the event service makes it: `c_` and 16 lowercase hex digits.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct CaseId(String);

impl CaseId {
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl TryFrom<String> for CaseId {
    type Error = AppError;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        let hex = value.strip_prefix("c_").unwrap_or("");
        if hex.len() == 16
            && hex
                .chars()
                .all(|c| c.is_ascii_digit() || ('a'..='f').contains(&c))
        {
            Ok(CaseId(value))
        } else {
            Err(AppError::refused("that is not a test case id"))
        }
    }
}

impl From<CaseId> for String {
    fn from(value: CaseId) -> String {
        value.0
    }
}

/// How many rows a channel's search gives: from 1, at most its own page.
macro_rules! search_limit {
    ($(#[$meta:meta])* $name:ident, $most:expr) => {
        $(#[$meta])*
        #[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
        #[serde(try_from = "u64", into = "u64")]
        pub struct $name(u64);

        impl TryFrom<u64> for $name {
            type Error = AppError;

            fn try_from(value: u64) -> Result<Self, Self::Error> {
                if (1..=$most).contains(&value) {
                    Ok($name(value))
                } else {
                    Err(AppError::refused(concat!(
                        "a search gives from 1 to ",
                        stringify!($most),
                        " rows"
                    )))
                }
            }
        }

        impl From<$name> for u64 {
            fn from(value: $name) -> u64 {
                value.0
            }
        }
    };
}

search_limit!(
    /// Gmail's `search --limit`: 1 to 50.
    GmailSearchLimit,
    50
);
search_limit!(
    /// Slack's `search --limit`: 1 to 100.
    SlackSearchLimit,
    100
);

fn events(words: &[&str], timeout: Duration) -> Words {
    Words {
        product: Product::EventsDaemon,
        words: words.iter().map(|word| word.to_string()).collect(),
        shape: Shape::Bare,
        pins: true,
        quiet_updates: true,
        timeout,
    }
}

fn channel(product: Product, words: Vec<String>) -> Words {
    Words {
        product,
        words,
        shape: Shape::Envelope,
        pins: true,
        quiet_updates: true,
        timeout: TIMEOUT,
    }
}

impl Call {
    /// Whether this is one of the events service's calls for test cases, real examples or a simpler version.
    pub fn is_bench(&self) -> bool {
        matches!(
            self,
            Call::EventsWorkflowCasesList { .. }
                | Call::EventsWorkflowCaseShow { .. }
                | Call::EventsWorkflowCaseAdd { .. }
                | Call::EventsWorkflowCaseUpdate { .. }
                | Call::EventsWorkflowCaseRemove { .. }
                | Call::EventsWorkflowCasesForgetReal { .. }
                | Call::EventsWorkflowCasesRun { .. }
                | Call::EventsWorkflowExamples { .. }
                | Call::EventsWorkflowSimplify { .. }
        )
    }

    /// These calls' words: the events CLI's `workflow cases|examples|simplify …`, or a channel's `search`. Any other
    /// call is refused here.
    pub fn bench_words(&self) -> Result<Words, AppError> {
        Ok(match self {
            Call::EventsWorkflowCasesList { rule_id } => {
                events(&["workflow", "cases", "list", rule_id.as_str()], TIMEOUT)
            }
            Call::EventsWorkflowCaseShow { case_id } => {
                events(&["workflow", "cases", "show", case_id.as_str()], TIMEOUT)
            }
            Call::EventsWorkflowCaseAdd { rule_id, .. } => events(
                &["workflow", "cases", "add", rule_id.as_str(), "-"],
                TIMEOUT,
            ),
            Call::EventsWorkflowCaseUpdate { case_id, .. } => events(
                &["workflow", "cases", "update", case_id.as_str(), "-"],
                TIMEOUT,
            ),
            Call::EventsWorkflowCaseRemove { case_id } => {
                events(&["workflow", "cases", "remove", case_id.as_str()], TIMEOUT)
            }
            Call::EventsWorkflowCasesForgetReal { rule_id } => events(
                &["workflow", "cases", "forget-real", rule_id.as_str()],
                TIMEOUT,
            ),
            Call::EventsWorkflowCasesRun { rule_id, .. } => match rule_id {
                Some(rule_id) => events(
                    &[
                        "workflow",
                        "cases",
                        "run",
                        "-",
                        "--workflow",
                        rule_id.as_str(),
                    ],
                    CASES_RUN_TIMEOUT,
                ),
                None => events(&["workflow", "cases", "run", "-"], CASES_RUN_TIMEOUT),
            },
            Call::EventsWorkflowExamples { .. } => {
                events(&["workflow", "examples", "-"], EXAMPLES_TIMEOUT)
            }
            Call::EventsWorkflowSimplify { .. } => events(&["workflow", "simplify", "-"], TIMEOUT),
            Call::GmailSearch {
                inbox,
                query,
                limit,
            } => channel(
                Product::Gmail,
                vec![
                    "search".into(),
                    "--inbox".into(),
                    inbox.as_str().into(),
                    "--messages".into(),
                    "--limit".into(),
                    u64::from(*limit).to_string(),
                    "--".into(),
                    query.as_str().into(),
                ],
            ),
            Call::SlackSearch {
                workspace,
                query,
                limit,
            } => channel(
                Product::Slack,
                vec![
                    "search".into(),
                    "--workspace".into(),
                    workspace.as_str().into(),
                    "--limit".into(),
                    u64::from(*limit).to_string(),
                    "--".into(),
                    query.as_str().into(),
                ],
            ),
            _ => return Err(AppError::refused("that is not a test bench call")),
        })
    }

    /// The document these calls hand the CLI on stdin, compact JSON; none for a list, a show, a removal or a search.
    pub fn bench_input(&self) -> Option<Vec<u8>> {
        match self {
            Call::EventsWorkflowCaseAdd { input, .. }
            | Call::EventsWorkflowCaseUpdate { input, .. } => Some(input.bytes()),
            Call::EventsWorkflowCasesRun { request, .. } => Some(request.bytes()),
            Call::EventsWorkflowExamples { request } => Some(request.bytes()),
            Call::EventsWorkflowSimplify { document } => Some(document.bytes()),
            _ => None,
        }
    }
}

/// The JSON the UI sends for each of these calls (`ipc.ts`): the allow-list's samples take them.
#[cfg(test)]
pub(crate) fn sample_values() -> Vec<Value> {
    use serde_json::json;
    let kase = sample_case();
    let run = json!({ "document": null, "caseIds": null, "cases": null, "realJudges": false, "keep": true });
    vec![
        json!({ "kind": "eventsWorkflowCasesList", "ruleId": "client-asks" }),
        json!({ "kind": "eventsWorkflowCaseShow", "caseId": CASE }),
        json!({ "kind": "eventsWorkflowCaseAdd", "ruleId": "client-asks", "input": kase.clone() }),
        json!({ "kind": "eventsWorkflowCaseUpdate", "caseId": CASE, "input": kase }),
        json!({ "kind": "eventsWorkflowCaseRemove", "caseId": CASE }),
        json!({ "kind": "eventsWorkflowCasesForgetReal", "ruleId": "client-asks" }),
        json!({ "kind": "eventsWorkflowCasesRun", "ruleId": "client-asks", "request": run.clone() }),
        json!({ "kind": "eventsWorkflowCasesRun", "ruleId": null, "request": run }),
        json!({ "kind": "eventsWorkflowExamples", "request": sample_examples() }),
        json!({ "kind": "eventsWorkflowSimplify", "document": crate::allowlist::RULE_DOCUMENT.clone() }),
        json!({ "kind": "gmailSearch", "inbox": "acme/gmail", "query": "from:sam@example.com has:attachment", "limit": 20 }),
        json!({ "kind": "slackSearch", "workspace": "acme/slack", "query": "-in:#random invoice", "limit": 100 }),
    ]
}

#[cfg(test)]
const CASE: &str = "c_0123456789abcdef";

#[cfg(test)]
fn sample_case() -> Value {
    serde_json::json!({
        "name": "Sam asks for the invoice",
        "message": {
            "type": "slack.message.posted",
            "from": "Sam",
            "where": "acme-site",
            "subject": null,
            "text": "Could you send the March invoice again?",
            "attachments": [],
            "account": null
        },
        "answers": { "route": "chosen" },
        "realJudges": false,
        "expect": { "kind": "ends-at", "step": "give", "through": [] },
        "source": { "kind": "written" }
    })
}

#[cfg(test)]
fn sample_examples() -> Value {
    serde_json::json!({
        "document": crate::allowlist::RULE_DOCUMENT.clone(),
        "words": "invoice",
        "since": "90d",
        "limit": 20,
        "hits": null
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn call(value: Value) -> Call {
        serde_json::from_value(value.clone()).unwrap_or_else(|error| panic!("{value}: {error}"))
    }

    fn refused(value: Value) {
        assert!(
            serde_json::from_value::<Call>(value.clone()).is_err(),
            "{value} should be refused"
        );
    }

    fn built(value: Value) -> Words {
        call(value.clone())
            .words()
            .unwrap_or_else(|error| panic!("{value}: {error}"))
    }

    /// Each call's argv (plan T5): the events launcher's `workflow cases|examples|simplify …`, bare JSON and the pins;
    /// a channel's `search`, its envelope, its account and limit as options and its words after `--`.
    #[test]
    fn bench_calls_build_their_words() {
        let thirty = Duration::from_secs(30);
        for (value, product, expected, shape, timeout) in [
            (
                json!({ "kind": "eventsWorkflowCasesList", "ruleId": "client-asks" }),
                Product::EventsDaemon,
                vec!["workflow", "cases", "list", "client-asks"],
                Shape::Bare,
                thirty,
            ),
            (
                json!({ "kind": "eventsWorkflowCaseShow", "caseId": CASE }),
                Product::EventsDaemon,
                vec!["workflow", "cases", "show", CASE],
                Shape::Bare,
                thirty,
            ),
            (
                json!({ "kind": "eventsWorkflowCaseAdd", "ruleId": "client-asks", "input": sample_case() }),
                Product::EventsDaemon,
                vec!["workflow", "cases", "add", "client-asks", "-"],
                Shape::Bare,
                thirty,
            ),
            (
                json!({ "kind": "eventsWorkflowCaseUpdate", "caseId": CASE, "input": sample_case() }),
                Product::EventsDaemon,
                vec!["workflow", "cases", "update", CASE, "-"],
                Shape::Bare,
                thirty,
            ),
            (
                json!({ "kind": "eventsWorkflowCaseRemove", "caseId": CASE }),
                Product::EventsDaemon,
                vec!["workflow", "cases", "remove", CASE],
                Shape::Bare,
                thirty,
            ),
            (
                json!({ "kind": "eventsWorkflowCasesForgetReal", "ruleId": "client-asks" }),
                Product::EventsDaemon,
                vec!["workflow", "cases", "forget-real", "client-asks"],
                Shape::Bare,
                thirty,
            ),
            (
                json!({ "kind": "eventsWorkflowCasesRun", "ruleId": "client-asks", "request": { "document": null, "caseIds": null, "cases": null, "realJudges": true, "keep": true } }),
                Product::EventsDaemon,
                vec!["workflow", "cases", "run", "-", "--workflow", "client-asks"],
                Shape::Bare,
                Duration::from_secs(180),
            ),
            (
                json!({ "kind": "eventsWorkflowCasesRun", "ruleId": null, "request": { "document": crate::allowlist::RULE_DOCUMENT.clone(), "caseIds": null, "cases": [sample_case()], "realJudges": false, "keep": false } }),
                Product::EventsDaemon,
                vec!["workflow", "cases", "run", "-"],
                Shape::Bare,
                Duration::from_secs(180),
            ),
            (
                json!({ "kind": "eventsWorkflowExamples", "request": sample_examples() }),
                Product::EventsDaemon,
                vec!["workflow", "examples", "-"],
                Shape::Bare,
                Duration::from_secs(60),
            ),
            (
                json!({ "kind": "eventsWorkflowSimplify", "document": crate::allowlist::RULE_DOCUMENT.clone() }),
                Product::EventsDaemon,
                vec!["workflow", "simplify", "-"],
                Shape::Bare,
                thirty,
            ),
            (
                json!({ "kind": "gmailSearch", "inbox": "acme/gmail", "query": "from:sam@example.com", "limit": 50 }),
                Product::Gmail,
                vec![
                    "search",
                    "--inbox",
                    "acme/gmail",
                    "--messages",
                    "--limit",
                    "50",
                    "--",
                    "from:sam@example.com",
                ],
                Shape::Envelope,
                thirty,
            ),
            (
                json!({ "kind": "slackSearch", "workspace": "acme/slack", "query": "--json in:#general", "limit": 1 }),
                Product::Slack,
                vec![
                    "search",
                    "--workspace",
                    "acme/slack",
                    "--limit",
                    "1",
                    "--",
                    "--json in:#general",
                ],
                Shape::Envelope,
                thirty,
            ),
        ] {
            let words = built(value.clone());
            assert_eq!(words.product, product, "{value}");
            assert_eq!(words.words, expected, "{value}");
            assert_eq!(words.shape, shape, "{value}");
            assert!(words.pins, "{value}");
            assert!(words.quiet_updates, "{value}");
            assert_eq!(words.timeout, timeout, "{value}");
            // The UI's JSON and Rust's are one shape.
            assert_eq!(
                serde_json::to_value(call(value.clone())).expect("json"),
                value
            );
        }
    }

    /// Every document rides on stdin as compact JSON, never in argv; a list, a show, a removal and a search read none.
    #[test]
    fn bench_documents_ride_on_stdin() {
        let kase = sample_case();
        let run = json!({ "document": null, "caseIds": [CASE], "cases": null, "realJudges": false, "keep": true });
        for (value, document) in [
            (
                json!({ "kind": "eventsWorkflowCaseAdd", "ruleId": "client-asks", "input": kase.clone() }),
                kase.clone(),
            ),
            (
                json!({ "kind": "eventsWorkflowCaseUpdate", "caseId": CASE, "input": kase.clone() }),
                kase.clone(),
            ),
            (
                json!({ "kind": "eventsWorkflowCasesRun", "ruleId": "client-asks", "request": run.clone() }),
                run,
            ),
            (
                json!({ "kind": "eventsWorkflowExamples", "request": sample_examples() }),
                sample_examples(),
            ),
            (
                json!({ "kind": "eventsWorkflowSimplify", "document": crate::allowlist::RULE_DOCUMENT.clone() }),
                crate::allowlist::RULE_DOCUMENT.clone(),
            ),
        ] {
            let call = call(value.clone());
            assert_eq!(
                call.input(),
                Some(serde_json::to_vec(&document).expect("json")),
                "{value}"
            );
            let words = call.words().expect("words");
            for word in &words.words {
                assert!(
                    !word.contains("Sam asks") && !word.contains('{'),
                    "{value}: {word}"
                );
            }
            assert_eq!(call.needs(), Some(BENCH_VERSION), "{value}");
            assert!(!call.prepares_change(), "{value}");
        }
        for value in [
            json!({ "kind": "eventsWorkflowCasesList", "ruleId": "client-asks" }),
            json!({ "kind": "eventsWorkflowCaseShow", "caseId": CASE }),
            json!({ "kind": "eventsWorkflowCaseRemove", "caseId": CASE }),
            json!({ "kind": "eventsWorkflowCasesForgetReal", "ruleId": "client-asks" }),
            json!({ "kind": "gmailSearch", "inbox": "acme/gmail", "query": "invoice", "limit": 20 }),
            json!({ "kind": "slackSearch", "workspace": "acme/slack", "query": "invoice", "limit": 20 }),
        ] {
            assert_eq!(call(value.clone()).input(), None, "{value}");
        }
        assert_eq!(BENCH_VERSION, "0.37.0");
        assert!(!crate::version::at_least("0.36.9", BENCH_VERSION));
        assert!(crate::version::at_least("0.37.0", BENCH_VERSION));
        assert!(crate::version::at_least("0.37.0-feat-0.37", BENCH_VERSION));
    }

    /// A document is bounded at 256 KiB and holds exactly its fields; a case id is `c_` and 16 hex; a search's words are
    /// 1 to 500 characters; its limit the channel's own; and no call takes a field it does not name.
    #[test]
    fn bench_calls_refuse_what_they_do_not_take() {
        let big = "x".repeat(BENCH_DOCUMENT_LIMIT);
        let mut long_case = sample_case();
        long_case["message"]["text"] = json!(big);
        refused(
            json!({ "kind": "eventsWorkflowCaseAdd", "ruleId": "client-asks", "input": long_case }),
        );
        let mut fitting = sample_case();
        fitting["message"]["text"] = json!("x".repeat(BENCH_DOCUMENT_LIMIT - 1024));
        call(json!({ "kind": "eventsWorkflowCaseAdd", "ruleId": "client-asks", "input": fitting }));
        let hits: Vec<Value> = (0..400)
            .map(|_| json!({ "message": { "text": "y".repeat(700) }, "source": {} }))
            .collect();
        let mut examples = sample_examples();
        examples["hits"] = json!(hits);
        refused(json!({ "kind": "eventsWorkflowExamples", "request": examples }));
        let mut extra = sample_case();
        extra["secret"] = json!("fake-secret");
        refused(
            json!({ "kind": "eventsWorkflowCaseAdd", "ruleId": "client-asks", "input": extra }),
        );
        let mut missing = sample_case();
        missing.as_object_mut().expect("object").remove("source");
        refused(json!({ "kind": "eventsWorkflowCaseUpdate", "caseId": CASE, "input": missing }));
        refused(
            json!({ "kind": "eventsWorkflowCaseAdd", "ruleId": "client-asks", "input": "a case" }),
        );
        refused(
            json!({ "kind": "eventsWorkflowCasesRun", "ruleId": "client-asks", "request": { "document": null } }),
        );
        for case in [
            "c_0123456789ABCDEF",
            "c_0123456789abcde",
            "c_0123456789abcdef0",
            "d_0123456789abcdef",
            "c_0123456789abcdeg",
            "--all",
            "",
        ] {
            refused(json!({ "kind": "eventsWorkflowCaseShow", "caseId": case }));
            refused(json!({ "kind": "eventsWorkflowCaseRemove", "caseId": case }));
        }
        for rule in ["-client", "client asks", "", "client/asks"] {
            refused(json!({ "kind": "eventsWorkflowCasesList", "ruleId": rule }));
            refused(json!({ "kind": "eventsWorkflowCasesForgetReal", "ruleId": rule }));
        }
        let long_query = "q".repeat(501);
        refused(
            json!({ "kind": "gmailSearch", "inbox": "acme/gmail", "query": long_query, "limit": 20 }),
        );
        refused(
            json!({ "kind": "slackSearch", "workspace": "acme/slack", "query": long_query, "limit": 20 }),
        );
        call(
            json!({ "kind": "gmailSearch", "inbox": "acme/gmail", "query": "q".repeat(500), "limit": 20 }),
        );
        for query in ["", "   "] {
            refused(
                json!({ "kind": "gmailSearch", "inbox": "acme/gmail", "query": query, "limit": 20 }),
            );
        }
        for limit in [0, 51] {
            refused(
                json!({ "kind": "gmailSearch", "inbox": "acme/gmail", "query": "invoice", "limit": limit }),
            );
        }
        for limit in [0, 101] {
            refused(
                json!({ "kind": "slackSearch", "workspace": "acme/slack", "query": "invoice", "limit": limit }),
            );
        }
        refused(
            json!({ "kind": "gmailSearch", "inbox": "--all", "query": "invoice", "limit": 20 }),
        );
        refused(
            json!({ "kind": "slackSearch", "workspace": "-w", "query": "invoice", "limit": 20 }),
        );
        for value in sample_values() {
            for (field, extra) in [
                ("args", json!(["--force"])),
                ("json", json!(false)),
                ("approval", json!("ap_00000000000000000000000000")),
            ] {
                let mut given = value.clone();
                given[field] = extra;
                refused(given);
            }
        }
    }
}
