//! The grammars every argument is checked against before a command is built (DA4), read from `grammar.json`, which
//! `src/grammar.ts` reads too. Each is core's own: an approval id (`ids.ts`), a version-1 alias (`config.ts`), an
//! account name (`name-grammar.ts`, its look-ahead written as a list of reserved words), the two conversation forms
//! (`operations/label.ts`), and an activity session's key (`activity.ts`). Two are the event service's (0.30.0, design
//! 2026-10-25-action-queue §8): a queue item's id, and a rule's id as the Queue screen filters by one. Two are its
//! lanes' (0.31.0, design 2026-10-25-routing §3.1 and B1): a lane's name, and the id of the agent window bound to one.
//! One is a delivery's (0.32.0, owner feedback §3.5): its id, as the Deliveries screen opens, retries or drops one.
//! Two are judge setup's (0.32.0, owner decision 2026-10-26): a local model server's URL on this machine, and its
//! model's name, as `judge setup local-endpoint` takes them. Five are Search's (0.35.0, design 2026-10-26-local-search
//! §8), each core's own: a person's id and a handle (`search/store.ts`, `search/capture.ts`), the local model server's
//! address (`search/endpoint-rule.ts`), and a search's words and a person's label, free text core refuses only some
//! characters in (`operations/search.ts`). Five are workflows' (0.36.0, plan 2026-10-27-workflows-0360 I7): a run's
//! id, a project's id, a step's id, an outcome's word, and a catalogue example a workflow is tried on; a subscriber's
//! id is a rule id's grammar. One is the Slack CLI's (0.37.0): a Slack user's id, as `people --ids` takes it. One is a
//! workspace's (0.37.0, design 2026-11-06-workspaces WS17): its word, an account name's first half.

use regex::Regex;
use serde::Deserialize;
use std::sync::LazyLock;

/// The longest value, in characters, any argument may be.
pub const LIMIT: usize = 320;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Source {
    limit: usize,
    approval_id: String,
    alias: String,
    name: String,
    tenant_word: String,
    reserved: Vec<String>,
    slack_conversation: String,
    slack_user: String,
    slack_channel: String,
    mail_conversation: String,
    acts: Vec<String>,
    session_key: String,
    queue_item_id: String,
    rule_id: String,
    lane_name: String,
    window_id: String,
    delivery_id: String,
    loopback_url: String,
    local_model: String,
    judge_route: String,
    run_id: String,
    relay_session_id: String,
    project_id: String,
    step_id: String,
    outcome_word: String,
    catalogue_example: String,
    person_id: String,
    search_handle: String,
    search_model_address: String,
    search_text: SearchTextSource,
}

/// A search's words and a person's label, as `grammar.json` gives their rules (0.35.0).
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SearchTextSource {
    query_limit: usize,
    label_limit: usize,
    refused: Vec<[u32; 2]>,
}

struct Grammar {
    approval_id: Regex,
    alias: Regex,
    name: Regex,
    tenant_word: Regex,
    reserved: Vec<String>,
    slack_conversation: Regex,
    slack_user: Regex,
    slack_channel: Regex,
    mail_conversation: Regex,
    acts: Vec<String>,
    session_key: Regex,
    queue_item_id: Regex,
    rule_id: Regex,
    lane_name: Regex,
    window_id: Regex,
    delivery_id: Regex,
    loopback_url: Regex,
    local_model: Regex,
    judge_route: Regex,
    run_id: Regex,
    relay_session_id: Regex,
    project_id: Regex,
    step_id: Regex,
    outcome_word: Regex,
    catalogue_example: Regex,
    person_id: Regex,
    search_handle: Regex,
    search_model_address: Regex,
    query_limit: usize,
    label_limit: usize,
    refused_in_text: Vec<[u32; 2]>,
}

static GRAMMAR: LazyLock<Grammar> = LazyLock::new(|| {
    let source: Source =
        serde_json::from_str(include_str!("../../grammar.json")).expect("grammar.json is valid");
    assert_eq!(source.limit, LIMIT, "grammar.json's limit is the app's");
    let pattern = |text: &str| Regex::new(text).expect("grammar.json's patterns compile");
    Grammar {
        approval_id: pattern(&source.approval_id),
        alias: pattern(&source.alias),
        name: pattern(&source.name),
        tenant_word: pattern(&source.tenant_word),
        reserved: source.reserved,
        slack_conversation: pattern(&source.slack_conversation),
        slack_user: pattern(&source.slack_user),
        slack_channel: pattern(&source.slack_channel),
        mail_conversation: pattern(&source.mail_conversation),
        acts: source.acts,
        session_key: pattern(&source.session_key),
        queue_item_id: pattern(&source.queue_item_id),
        rule_id: pattern(&source.rule_id),
        lane_name: pattern(&source.lane_name),
        window_id: pattern(&source.window_id),
        delivery_id: pattern(&source.delivery_id),
        loopback_url: pattern(&source.loopback_url),
        local_model: pattern(&source.local_model),
        judge_route: pattern(&source.judge_route),
        run_id: pattern(&source.run_id),
        relay_session_id: pattern(&source.relay_session_id),
        project_id: pattern(&source.project_id),
        step_id: pattern(&source.step_id),
        outcome_word: pattern(&source.outcome_word),
        catalogue_example: pattern(&source.catalogue_example),
        person_id: pattern(&source.person_id),
        search_handle: pattern(&source.search_handle),
        search_model_address: pattern(&source.search_model_address),
        query_limit: source.search_text.query_limit,
        label_limit: source.search_text.label_limit,
        refused_in_text: source.search_text.refused,
    }
});

/// The rule every value meets first: not empty, not starting with `-` (so it is never read as an option), no control
/// or format character (no escape sequences, no bidi overrides, no zero-width text), and at most `LIMIT` characters.
pub fn plain(value: &str) -> bool {
    !value.is_empty()
        && !value.starts_with('-')
        && value.chars().count() <= LIMIT
        && !CONTROL_OR_FORMAT.is_match(value)
}

/// Unicode's Cc (control) and Cf (format) characters, as `src/grammar.ts` names them: `[\p{Cc}\p{Cf}]`.
static CONTROL_OR_FORMAT: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[\p{Cc}\p{Cf}]").expect("a pattern"));

/// `ap_` and 26 of Crockford's letters, as core makes them.
pub fn approval_id(value: &str) -> bool {
    plain(value) && GRAMMAR.approval_id.is_match(value)
}

/// A workspace's word (0.37.0): an account name's first half, not a word Windows reserves, as core's
/// `ORGANISATION_PATTERN` holds it.
pub fn tenant_word(value: &str) -> bool {
    plain(value)
        && GRAMMAR.tenant_word.is_match(value)
        && !GRAMMAR.reserved.iter().any(|word| word == value)
}

/// An account: `organisation/platform[-qualifier]`, its organisation not a word Windows reserves, or a version-1 alias.
pub fn account_name(value: &str) -> bool {
    if !plain(value) {
        return false;
    }
    if GRAMMAR.alias.is_match(value) {
        return true;
    }
    GRAMMAR.name.captures(value).is_some_and(|parts| {
        let organisation = parts.get(1).map_or("", |part| part.as_str());
        !GRAMMAR.reserved.iter().any(|word| word == organisation)
    })
}

/// A Slack channel, DM or person (`C…`, `G…`, `D…`, `U…`, `W…`), or an address or `@domain`.
pub fn conversation(value: &str) -> bool {
    plain(value)
        && (GRAMMAR.slack_conversation.is_match(value) || GRAMMAR.mail_conversation.is_match(value))
}

/// A Slack user's id, as the Slack CLI's `people --ids` takes one (0.37.0): `U` or `W`, then 2 to 20 capitals and
/// digits, the CLI's own `PERSON_ID` (`packages/slack/src/operations/read.ts`).
pub fn slack_user(value: &str) -> bool {
    plain(value) && GRAMMAR.slack_user.is_match(value)
}

/// A Slack conversation's id, as the Slack CLI's `channels --ids` takes one (screens rework §9): `C`, `G` or `D`, then 2
/// to 20 capitals and digits, the CLI's own `CONVERSATION_ID` (`packages/slack/src/operations/read.ts`).
pub fn slack_channel(value: &str) -> bool {
    plain(value) && GRAMMAR.slack_channel.is_match(value)
}

/// `none`, or a comma list of known acts, each at most once.
pub fn acts(value: &str) -> bool {
    if !plain(value) {
        return false;
    }
    if value == "none" {
        return true;
    }
    let listed: Vec<&str> = value.split(',').collect();
    listed
        .iter()
        .all(|act| GRAMMAR.acts.iter().any(|known| known == act))
        && listed
            .iter()
            .enumerate()
            .all(|(index, act)| !listed[..index].contains(act))
}

/// An activity session's key, as core makes it: sixteen lowercase hex digits (`activity.ts`, `SESSION_KEY`).
pub fn session_key(value: &str) -> bool {
    plain(value) && GRAMMAR.session_key.is_match(value)
}

/// A queue item's id, as the event service makes it: `qi_` and 26 of Crockford's letters (design 2026-10-25-action-queue
/// §8).
pub fn queue_item_id(value: &str) -> bool {
    plain(value) && GRAMMAR.queue_item_id.is_match(value)
}

/// A rule's id, as the Queue screen filters by one: a letter or digit, then up to 127 letters, digits, `.`, `_`, `:`,
/// `@` or `-`. The event service takes any non-empty text for an id; a rule whose id is outside this is shown, and is
/// never offered as a filter.
pub fn rule_id(value: &str) -> bool {
    plain(value) && GRAMMAR.rule_id.is_match(value)
}

/// A lane's name, as the event service takes one (design 2026-10-25-routing §3.1): 1 to 40 lowercase letters, digits
/// and `-`. A name that starts with `-` is refused with every other value that does, so it is never read as an option.
pub fn lane_name(value: &str) -> bool {
    plain(value) && GRAMMAR.lane_name.is_match(value)
}

/// The agent window a lane is bound to, as `lane bind --window` takes it (B1): a Claude Code session id, a lowercase
/// UUID; or an activity session's key, sixteen lowercase hex digits, as core makes it.
pub fn window_id(value: &str) -> bool {
    plain(value) && GRAMMAR.window_id.is_match(value)
}

/// A delivery's id, as the Deliveries screen names one (0.32.0): a letter or digit, then up to 127 letters, digits,
/// `_` or `-`. The event service makes each a lowercase UUID; a delivery whose id is outside this is shown, and is never
/// named in a call.
pub fn delivery_id(value: &str) -> bool {
    plain(value) && GRAMMAR.delivery_id.is_match(value)
}

/// A local model server's URL, as `judge setup local-endpoint --url` takes it (0.32.0): plain HTTP to the literal
/// `127.0.0.1` or `[::1]`, a port from 1 to 65535, and no path but `/` or `/v1/systemone`. A hostname, `localhost`
/// included, HTTPS, another address, a user, a query or a fragment is refused; the event service checks it again.
pub fn loopback_url(value: &str) -> bool {
    plain(value)
        && GRAMMAR
            .loopback_url
            .captures(value)
            .and_then(|parts| parts.get(1))
            .and_then(|port| port.as_str().parse::<u32>().ok())
            .is_some_and(|port| (1..=65_535).contains(&port))
}

/// Whether a model's name says it runs in the cloud, as `…:cloud`, `…-cloud` or `…-cloud:latest`, in any case: the
/// event service's own test (`isCloudModelName`, `domain/judge-routes.ts`) and the app's (`isCloudModel`,
/// `src/grammar.ts`), the same pattern. A tag after the name changes nothing.
static CLOUD_MODEL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)cloud(?::[^:/]*)?$").expect("the cloud model pattern compiles")
});

/// Whether a model's name says it runs in the cloud: see `CLOUD_MODEL`.
fn cloud_model(value: &str) -> bool {
    CLOUD_MODEL.is_match(value.trim())
}

/// A local model's name, as `judge setup local-endpoint --model` takes it: a letter or digit, then up to 127 letters,
/// digits, `.`, `_`, `:`, `/` or `-`. Never a cloud model, `…:cloud`, `…-cloud` or `…-cloud:latest`: a local judge's
/// questions stay on this machine, and a cloud model's would leave it. The event service refuses it too.
pub fn local_model(value: &str) -> bool {
    plain(value)
        && GRAMMAR.local_model.is_match(value)
        && !cloud_model(value)
        && !names_a_registry(value)
}

/// Whether a model's name names a registry before it (security review of the screens rework, L4): a first part, before
/// its first `/`, with a `.` or a `:` in it, or `localhost`, as Ollama and Docker read a host. The event service's
/// `namesARegistry` (`packages/events-daemon/src/domain/judge-setup.ts`) refuses the same, so a model is only ever one of
/// Ollama's library: `nimble`, `qwen2.5:7b`, `org/model_v1`.
fn names_a_registry(value: &str) -> bool {
    value.split_once('/').is_some_and(|(first, _)| {
        first.contains('.') || first.contains(':') || first.eq_ignore_ascii_case("localhost")
    })
}

/// A judge route's id, as `judge setup --route` takes it and `judge routes` lists it (0.37.0): a lowercase letter or
/// digit, then up to 63 lowercase letters, digits, `.` or `-`. The event service checks it is a row of its table.
pub fn judge_route(value: &str) -> bool {
    plain(value) && GRAMMAR.judge_route.is_match(value)
}

/// A workflow run's id, as the event service makes it (0.36.0, spec §4.3): `wfr_` and 26 lowercase letters of
/// Crockford's base 32, `0123456789abcdefghjkmnpqrstvwxyz`. A relay turn's `run_` id is never one.
pub fn run_id(value: &str) -> bool {
    plain(value) && GRAMMAR.run_id.is_match(value)
}

/// A Claude Stream relay session's id (screens rework design 2026-11-16 §10): `sess_` and a lowercase UUID, as the relay
/// names one and the event service's relay client takes it.
pub fn relay_session_id(value: &str) -> bool {
    plain(value) && GRAMMAR.relay_session_id.is_match(value)
}

/// A project's id, as `project show|remove` names one (0.36.0): 1 to 64 lowercase letters, digits and `-`, never
/// starting with `-`.
pub fn project_id(value: &str) -> bool {
    plain(value) && GRAMMAR.project_id.is_match(value)
}

/// A step's id in a workflow's flow (0.36.0, spec §4.1): a lowercase letter, then up to 31 lowercase letters, digits
/// and `-`.
pub fn step_id(value: &str) -> bool {
    plain(value) && GRAMMAR.step_id.is_match(value)
}

/// An outcome's word, as `workflow test --outcome <step>=<word>` takes it (0.36.0): a lowercase letter, then up to 31
/// lowercase letters and `-`.
pub fn outcome_word(value: &str) -> bool {
    plain(value) && GRAMMAR.outcome_word.is_match(value)
}

/// A catalogue example a workflow is tried on, as `workflow test` takes it: `type@version:index`, the type an event
/// type's dotted words, the version a whole number from 1 and the index one from 0, each at most nine digits.
pub fn catalogue_example(value: &str) -> bool {
    plain(value) && GRAMMAR.catalogue_example.is_match(value)
}

/// A subscriber's id (0.36.0, plan I7): a rule id's grammar, a letter or digit, then up to 127 letters, digits and
/// `._:@-`.
pub fn subscriber_id(value: &str) -> bool {
    rule_id(value)
}

/// A person's id, as core makes one (0.35.0, design 2026-10-26-local-search S5): `p_` and 26 of Crockford's letters.
pub fn person_id(value: &str) -> bool {
    plain(value) && GRAMMAR.person_id.is_match(value)
}

/// A handle, as `search people` lists one and `search unlink` takes it: `email:<address>` or `slack:<team>/<user>`, and
/// since 0.37.0 `linear:<organization>/<user>`, Linear's two ids lowercase UUIDs (discover people design §8), as core's
/// `SEARCH_HANDLE` holds it.
pub fn search_handle(value: &str) -> bool {
    plain(value) && GRAMMAR.search_handle.is_match(value)
}

/// Search's local model server (0.35.0, S9), as `search model set` takes it: plain HTTP to the literal `127.0.0.1` or
/// `[::1]`, a port from 1 to 65535, and no path but `/`. Core checks it again, and calls it only at that address.
pub fn search_model_address(value: &str) -> bool {
    plain(value)
        && GRAMMAR
            .search_model_address
            .captures(value)
            .and_then(|parts| parts.get(1))
            .and_then(|port| port.as_str().parse::<u32>().ok())
            .is_some_and(|port| (1..=65_535).contains(&port))
}

/// Whether core refuses `c` in a search's words or a person's label: a control (a line break and a tab among them),
/// DEL, a C1 control, or one of the invisible and bidi characters `chars.ts` names.
fn refused_in_text(c: char) -> bool {
    let code = u32::from(c);
    GRAMMAR
        .refused_in_text
        .iter()
        .any(|[from, to]| (*from..=*to).contains(&code))
}

/// A search's words (0.35.0, §8): 1 to 500 characters, not only spaces, and none core refuses. It may start with `-`:
/// the call passes it as one word after `--`, which no option is read past.
pub fn search_query(value: &str) -> bool {
    !value.trim().is_empty()
        && value.chars().count() <= GRAMMAR.query_limit
        && !value.chars().any(refused_in_text)
}

/// The name a person gives someone (0.35.0, `search label`): 1 to 80 characters, no space at either end, and none core
/// refuses. Passed after `--`, as a search's words are.
pub fn person_label(value: &str) -> bool {
    !value.is_empty()
        && value.trim() == value
        && value.chars().count() <= GRAMMAR.label_limit
        && !value.chars().any(refused_in_text)
}

/// Words someone else wrote, as the event service's `people match` checks a row's names and a handle's words (0.37.0,
/// discover people design §6): 1 to `most` characters once trimmed, and none core refuses anywhere in them, a line break
/// or a tab at either end included.
pub fn trimmed_words(value: &str, most: usize) -> bool {
    let trimmed = value.trim();
    !trimmed.is_empty() && trimmed.chars().count() <= most && !value.chars().any(refused_in_text)
}

/// A provider's name for someone, as `search add` takes one (0.37.0): at most `most` characters, and none core refuses.
/// Empty is taken: core then keeps no name.
pub fn provider_words(value: &str, most: usize) -> bool {
    value.chars().count() <= most && !value.chars().any(refused_in_text)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Workflows' words (0.36.0, plan I7): a run, a project, a step, an outcome, a catalogue example and a subscriber;
    /// each refuses an option, a second word, a capital where none is taken, and anything past its length.
    #[test]
    fn workflow_ids_and_words_are_the_plans_grammars() {
        let run = "wfr_0123456789abcdefghjkmnpqrs";
        for good in [
            run,
            "wfr_zzzzzzzzzzzzzzzzzzzzzzzzzz",
            "wfr_00000000000000000000000000",
        ] {
            assert!(run_id(good), "{good}");
        }
        for bad in [
            "",
            "wfr_",
            "wfr_0123456789abcdefghjkmnpqr",
            "wfr_0123456789abcdefghjkmnpqrst",
            "WFR_0123456789abcdefghjkmnpqrs",
            "wfr_0123456789ABCDEFGHJKMNPQRS",
            "wfr_0123456789abcdefghijkmnpqr",
            "wfr_0123456789abcdefghjklmnpqr",
            "wfr_0123456789abcdefghjkmnopqr",
            "wfr_0123456789abcdefghjkmnpqru",
            "run_0123456789abcdefghjkmnpqrs",
            "-wfr_0123456789abcdefghjkmnpqr",
            "wfr_0123456789abcdefghjkmnpqrs\n",
            "wfr_0123456789abcdefghjkmnpqrs --interrupt",
        ] {
            assert!(!run_id(bad), "{bad:?}");
        }
        let longest_project = "p".repeat(64);
        for good in [
            "acme-site",
            "a",
            "0",
            "billing-tool-2",
            longest_project.as_str(),
        ] {
            assert!(project_id(good), "{good}");
        }
        let too_long_project = "p".repeat(65);
        for bad in [
            "",
            "-acme",
            "--json",
            "Acme",
            "acme_site",
            "acme.site",
            "acme/site",
            "../acme",
            "acme site",
            "acme\n",
            "acme\u{202e}",
            too_long_project.as_str(),
        ] {
            assert!(!project_id(bad), "{bad:?}");
        }
        let longest_step = format!("s{}", "x".repeat(31));
        for good in [
            "route",
            "find-session",
            "issue",
            "s2",
            longest_step.as_str(),
        ] {
            assert!(step_id(good), "{good}");
        }
        let too_long_step = format!("s{}", "x".repeat(32));
        for bad in [
            "",
            "Run",
            "2route",
            "-route",
            "route_1",
            "route.1",
            "route=busy",
            "route busy",
            "route\n",
            too_long_step.as_str(),
        ] {
            assert!(!step_id(bad), "{bad:?}");
        }
        for good in [
            "busy",
            "left-in-queue",
            "needs-the-person",
            "timed-out",
            "yes",
        ] {
            assert!(outcome_word(good), "{good}");
        }
        for bad in [
            "",
            "Busy",
            "busy2",
            "-busy",
            "busy=idle",
            "busy idle",
            "busy\n",
            "b".repeat(33).as_str(),
        ] {
            assert!(!outcome_word(bad), "{bad:?}");
        }
        for good in [
            "gmail.message.received@1:0",
            "slack.message.posted@2:3",
            "whatsapp.message.received@1:12",
        ] {
            assert!(catalogue_example(good), "{good}");
        }
        for bad in [
            "",
            "gmail@1:0",
            "gmail.message.received",
            "gmail.message.received@0:0",
            "gmail.message.received@1:-1",
            "gmail.message.received@1:01",
            "gmail.message.received@1",
            "Gmail.message.received@1:0",
            "-gmail.message.received@1:0",
            "gmail.message.received@1:0 --json",
            "gmail.message.received@1234567890:0",
        ] {
            assert!(!catalogue_example(bad), "{bad:?}");
        }
        for good in ["events-dashboard", "crm_hook", "team:sub@1", "s"] {
            assert!(subscriber_id(good), "{good}");
        }
        for bad in ["", "-sub", "--json", "sub 1", "sub/1", "_sub"] {
            assert!(!subscriber_id(bad), "{bad:?}");
        }
    }

    /// Search's grammars (0.35.0): core's person ids, handles and model address, and its free text's refusals.
    #[test]
    fn search_s_words_are_core_s() {
        for good in [
            "p_0123456789ABCDEFGHJKMNPQRS",
            "p_K19FVJ41QS08HPWN3XC3RQ2K7B",
        ] {
            assert!(person_id(good), "{good}");
        }
        for bad in [
            "",
            "p_",
            "p_0123456789ABCDEFGHJKMNPQR",
            "p_0123456789ABCDEFGHJKMNPQRST",
            "p_0123456789ABCDEFGHIJKMNPQR",
            "p_0123456789abcdefghjkmnpqrs",
            "P_0123456789ABCDEFGHJKMNPQRS",
            "-p_0123456789ABCDEFGHJKMNPQR",
            "p_0123456789ABCDEFGHJKMNPQRS --json",
        ] {
            assert!(!person_id(bad), "{bad:?}");
        }
        for good in [
            "email:david@example.com",
            "email:first.last+tag@example.co.uk",
            "slack:T0ACME/U0DAVID",
            "slack:E0GRID/W0ABC",
        ] {
            assert!(search_handle(good), "{good}");
        }
        for bad in [
            "",
            "david@example.com",
            "email:",
            "email:david",
            "email:a@b@c",
            "email:<david@example.com>",
            "email:david@example.com\n",
            "slack:T0ACME",
            "slack:t0acme/u0david",
            "slack:T0ACME/U0DAVID/x",
            "-email:david@example.com",
            "email:david@example.com --json",
        ] {
            assert!(!search_handle(bad), "{bad:?}");
        }
        for good in [
            "http://127.0.0.1:11434",
            "http://127.0.0.1:11434/",
            "http://[::1]:8080",
        ] {
            assert!(search_model_address(good), "{good}");
        }
        for bad in [
            "",
            "http://127.0.0.1",
            "http://127.0.0.1:0",
            "http://127.0.0.1:65536",
            "http://localhost:11434",
            "https://127.0.0.1:11434",
            "http://192.168.1.20:11434",
            "http://127.0.0.1:11434/v1/systemone",
            "http://127.0.0.1:11434/api/embed",
            "http://user@127.0.0.1:11434",
            "http://127.0.0.1:11434?x",
        ] {
            assert!(!search_model_address(bad), "{bad:?}");
        }
        for good in [
            "invoices",
            "what did David ask about invoices?",
            "-draft",
            "--json",
            "factură",
            " invoices ",
            "x",
        ] {
            assert!(search_query(good), "{good:?}");
        }
        let longest = "é".repeat(500);
        assert!(search_query(&longest));
        for bad in [
            "",
            "   ",
            "invoice\nBcc",
            "invoice\tx",
            "invoice\r",
            "x\u{7f}",
            "x\u{85}",
            "x\u{202e}y",
            "x\u{200b}y",
            "x\u{2028}y",
            "x\u{fe0f}",
            "x\u{feff}",
            "x\u{ad}y",
            "x\u{34f}y",
            "x\u{e0041}",
            "x\u{1b}[31m",
        ] {
            assert!(!search_query(bad), "{bad:?}");
        }
        assert!(!search_query(&"é".repeat(501)));
        for good in ["David", "David Park", "-dash", "Ana-Maria"] {
            assert!(person_label(good), "{good:?}");
        }
        for bad in ["", " David", "David ", "Da\nvid", "Da\u{202e}vid"] {
            assert!(!person_label(bad), "{bad:?}");
        }
        assert!(person_label(&"d".repeat(80)));
        assert!(!person_label(&"d".repeat(81)));
    }

    /// A Linear handle (0.37.0, discover people design §8): `linear:`, the organization's id, `/`, the user's id, each a
    /// lowercase UUID, as core's `SEARCH_HANDLE` holds it; nothing else of Linear's is a handle.
    #[test]
    fn a_linear_handle_is_two_lowercase_uuids() {
        for good in [
            "linear:0f8fad5b-d9cb-469f-a165-70867728950e/1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed",
            "linear:00000000-0000-0000-0000-000000000000/ffffffff-ffff-ffff-ffff-ffffffffffff",
            "linear:6ecd8c99-4036-403d-bf84-cf8400f67836/6ecd8c99-4036-403d-bf84-cf8400f67836",
        ] {
            assert!(search_handle(good), "{good}");
        }
        for bad in [
            "linear:",
            "linear:0f8fad5b-d9cb-469f-a165-70867728950e",
            "linear:/1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed",
            "linear:0F8FAD5B-D9CB-469F-A165-70867728950E/1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed",
            "linear:0f8fad5b-d9cb-469f-a165-70867728950e/1B9D6BCD-BBFD-4B2D-9B5D-AB8DFBBD4BED",
            "linear:0f8fad5b-d9cb-469f-a165-70867728950e/1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed/6ecd8c99-4036-403d-bf84-cf8400f67836",
            "linear:0f8fad5bd9cb469fa16570867728950e/1b9d6bcdbbfd4b2d9b5dab8dfbbd4bed",
            "linear:0f8fad5b-d9cb-469f-a165-70867728950/1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed",
            "linear:0f8fad5b-d9cb-469f-a165-70867728950g/1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed",
            "linear:{0f8fad5b-d9cb-469f-a165-70867728950e}/1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed",
            "linear:dana-reyes/mira-okafor",
            "Linear:0f8fad5b-d9cb-469f-a165-70867728950e/1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed",
            "-linear:0f8fad5b-d9cb-469f-a165-70867728950e/1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed",
            " linear:0f8fad5b-d9cb-469f-a165-70867728950e/1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed",
            "linear:0f8fad5b-d9cb-469f-a165-70867728950e/1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed\n",
            "linear:0f8fad5b-d9cb-469f-a165-70867728950e/1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed --json",
            "lnc_AAAAAAAAAAAAAAAA",
        ] {
            assert!(!search_handle(bad), "{bad:?}");
        }
    }

    /// What `people match` and `search add` take of someone else's words (0.37.0): trimmed, the event service's row words
    /// are 1 to their most characters; a provider's name is at most its most, and may be empty; neither has a character
    /// core refuses anywhere in it.
    #[test]
    fn someone_else_s_words_are_checked_as_core_checks_a_label() {
        for good in [
            "Dana Reyes",
            " Mira Okafor ",
            "x",
            "-dash",
            "dana@acme.example",
            "Ana-Maria",
        ] {
            assert!(trimmed_words(good, 120), "{good:?}");
        }
        assert!(trimmed_words(&"é".repeat(120), 120));
        assert!(trimmed_words(&format!("  {}  ", "é".repeat(120)), 120));
        for bad in [
            "",
            "   ",
            "Dana\nReyes",
            "Dana\tReyes",
            "Dana Reyes\n",
            "\tDana",
            "Da\u{202e}na",
            "Da\u{200b}na",
            "Dana\u{7f}",
            "Dana\u{85}",
            "\u{feff}Dana",
        ] {
            assert!(!trimmed_words(bad, 120), "{bad:?}");
        }
        assert!(!trimmed_words(&"é".repeat(121), 120));
        for good in ["", "Dana Reyes", " Mira  Okafor ", "-dash"] {
            assert!(provider_words(good, 200), "{good:?}");
        }
        assert!(provider_words(&"d".repeat(200), 200));
        assert!(!provider_words(&"d".repeat(201), 200));
        for bad in ["Dana\nReyes", "Da\u{202e}na", "Dana\u{0}", "Dana\u{2028}"] {
            assert!(!provider_words(bad, 200), "{bad:?}");
        }
    }

    /// Judge setup's two words (0.32.0): a URL on this machine, and a model's name; nothing else passes.
    #[test]
    fn a_local_model_server_is_on_this_machine_with_a_port() {
        for good in [
            "http://127.0.0.1:11434",
            "http://127.0.0.1:11434/",
            "http://127.0.0.1:11434/v1/systemone",
            "http://[::1]:8080",
            "http://127.0.0.1:65535",
        ] {
            assert!(loopback_url(good), "{good}");
        }
        for bad in [
            "",
            "http://127.0.0.1",
            "http://127.0.0.1:0",
            "http://127.0.0.1:65536",
            "http://127.0.0.1:011434",
            "http://localhost:11434",
            "https://127.0.0.1:11434",
            "http://192.168.1.20:11434",
            "http://8.8.8.8:11434",
            "http://[::2]:11434",
            "http://127.0.0.1:11434/api/generate",
            "http://127.0.0.1:11434/?q=1",
            "http://127.0.0.1:11434#x",
            "http://user@127.0.0.1:11434",
            "http://127.0.0.1:11434\n",
            "http://127.0.0.1:11434 --json",
            "-http://127.0.0.1:11434",
        ] {
            assert!(!loopback_url(bad), "{bad:?}");
        }
        for good in [
            "nimble",
            "clef-flash",
            "llama3.2:3b",
            "org/model_v1",
            "cloudburst:7b",
            "nimble-cloud/v1",
        ] {
            assert!(local_model(good), "{good}");
        }
        for bad in [
            "",
            "-nimble",
            "nim ble",
            "nimble\n",
            "--json",
            "../x",
            "m".repeat(129).as_str(),
            "nimble:cloud",
            "tev1-cloud",
            "NIMBLE:CLOUD",
            // A tag after the name changes nothing: the event service's `isCloudModelName` and the app's
            // `isCloudModel` refuse these too.
            "x-cloud:latest",
            "Nimble-CLOUD:7b",
            "nimble:cloud:",
            // A registry's host before the name (L4): only Ollama's library is pulled from.
            "registry.example.net/ns/m:tag",
            "example.net/m",
            "localhost:5000/m",
            "localhost/ns/m",
            "LOCALHOST/m",
            "host:1/m",
        ] {
            assert!(!local_model(bad), "{bad:?}");
        }
        for good in ["qwen2.5:7b", "llama3.1", "org/model_v1", "org/model.v1:7b"] {
            assert!(local_model(good), "{good}");
        }
    }

    #[test]
    fn queue_item_ids_are_qi_and_26_of_crockford_s_letters() {
        for good in [
            "qi_0123456789ABCDEFGHJKMNPQRS",
            "qi_ZZZZZZZZZZZZZZZZZZZZZZZZZZ",
            "qi_00000000000000000000000000",
        ] {
            assert!(queue_item_id(good), "{good}");
        }
        for bad in [
            "",
            "qi_",
            "qi_0123456789ABCDEFGHJKMNPQR",
            "qi_0123456789ABCDEFGHJKMNPQRST",
            "qi_0123456789ABCDEFGHIJKMNPQR",
            "qi_0123456789ABCDEFGHJKLMNPQR",
            "qi_0123456789ABCDEFGHJKMNOPQR",
            "qi_0123456789ABCDEFGHJKMNPQRU",
            "qi_0123456789abcdefghjkmnpqrs",
            "QI_0123456789ABCDEFGHJKMNPQRS",
            "ap_0123456789ABCDEFGHJKMNPQRS",
            "-qi_0123456789ABCDEFGHJKMNPQR",
            "qi_0123456789ABCDEFGHJKMNPQRS\n",
            "qi_0123456789ABCDEFGHJKMNPQRS --json",
            " qi_0123456789ABCDEFGHJKMNPQRS",
        ] {
            assert!(!queue_item_id(bad), "{bad:?}");
        }
    }

    #[test]
    fn delivery_ids_are_a_word_of_letters_digits_underscores_and_hyphens() {
        let longest = "d".repeat(128);
        for good in [
            "0f8b6c2e-4d1a-4b7e-9c3f-2a5d8e1f6b70",
            "dlv_example_1",
            "D",
            "7",
            longest.as_str(),
        ] {
            assert!(delivery_id(good), "{good}");
        }
        let too_long = "d".repeat(129);
        for bad in [
            "",
            "-dlv",
            "--json",
            "_dlv",
            "dlv.1",
            "dlv:1",
            "dlv@1",
            "dlv/1",
            "../dlv",
            "dlv 1",
            "dlv_1 --json",
            "dlv_1\n",
            "dlv_1\u{202e}",
            "dlv_1\u{200b}",
            " dlv_1",
            too_long.as_str(),
        ] {
            assert!(!delivery_id(bad), "{bad:?}");
        }
    }

    #[test]
    fn rule_ids_are_a_word_of_letters_digits_and_a_few_marks() {
        for good in [
            "rule-1",
            "mail-asks",
            "David_on_Slack",
            "rule.v2",
            "team:rule@1",
            "r",
            "r".repeat(128).as_str(),
        ] {
            assert!(rule_id(good), "{good}");
        }
        for bad in [
            "",
            "-rule",
            "--json",
            ".rule",
            "_rule",
            "rule 1",
            "rule/1",
            "rule\\1",
            "rule\n",
            "rule\u{202e}",
            "rule\u{200b}",
            "r\u{e9}gle",
            "rule;rm",
            "rule$(x)",
            "r".repeat(129).as_str(),
        ] {
            assert!(!rule_id(bad), "{bad:?}");
        }
    }

    #[test]
    fn lane_names_are_one_to_forty_lowercase_letters_digits_and_hyphens() {
        for good in [
            "david",
            "billing",
            "david-on-slack",
            "a",
            "0",
            "lane-2",
            "x".repeat(40).as_str(),
        ] {
            assert!(lane_name(good), "{good}");
        }
        for bad in [
            "",
            "-david",
            "--json",
            "David",
            "DAVID",
            "david_slack",
            "david.slack",
            "david slack",
            "david/slack",
            "david\\slack",
            "david\n",
            "david\u{202e}",
            "david\u{200b}",
            "d\u{e9}vid",
            "david;rm",
            "david$(x)",
            "david --window 3f9a1c2e7b4d5a60",
            "x".repeat(41).as_str(),
        ] {
            assert!(!lane_name(bad), "{bad:?}");
        }
    }

    #[test]
    fn window_ids_are_a_lowercase_uuid_or_an_activity_key() {
        for good in [
            "3f9a1c2e7b4d5a60",
            "0000000000000000",
            "0f8b5c3e-2d41-4a7e-9c11-5b2e8d7f6a90",
            "00000000-0000-0000-0000-000000000000",
        ] {
            assert!(window_id(good), "{good}");
        }
        for bad in [
            "",
            "3f9a1c2e7b4d5a6",
            "3f9a1c2e7b4d5a600",
            "3F9A1C2E7B4D5A60",
            "0F8B5C3E-2D41-4A7E-9C11-5B2E8D7F6A90",
            "0f8b5c3e2d414a7e9c115b2e8d7f6a90",
            "{0f8b5c3e-2d41-4a7e-9c11-5b2e8d7f6a90}",
            "0f8b5c3e-2d41-4a7e-9c11-5b2e8d7f6a9",
            "0f8b5c3e-2d41-4a7e-9c11-5b2e8d7f6a90 --json",
            "-f9a1c2e7b4d5a60",
            "3f9a1c2e7b4d5a60\n",
            "3f9a1c2e7b4d5a6g",
            "../3f9a1c2e7b4d5",
            "david",
        ] {
            assert!(!window_id(bad), "{bad:?}");
        }
    }

    #[test]
    fn session_keys_are_sixteen_lowercase_hex_digits() {
        for good in ["3f9a1c2e7b4d5a60", "0000000000000000", "ffffffffffffffff"] {
            assert!(session_key(good), "{good}");
        }
        for bad in [
            "",
            "3f9a1c2e7b4d5a6",
            "3f9a1c2e7b4d5a600",
            "3F9A1C2E7B4D5A60",
            "3f9a1c2e7b4d5a6g",
            "-f9a1c2e7b4d5a60",
            "3f9a1c2e 7b4d5a6",
            "3f9a1c2e7b4d5a60\n",
            "3f9a1c2e7b4d5a60 --json",
            "../3f9a1c2e7b4d5",
        ] {
            assert!(!session_key(bad), "{bad}");
        }
    }

    #[test]
    fn approval_ids_are_core_s() {
        assert!(approval_id("ap_0123456789ABCDEFGHJKMNPQRS"));
        assert!(approval_id("ap_ZZZZZZZZZZZZZZZZZZZZZZZZZZ"));
        for bad in [
            "ap_0123456789ABCDEFGHJKMNPQRI",
            "ap_0123456789ABCDEFGHJKMNPQRSU",
            "ap_",
            "pl_0123456789ABCDEFGHJKMNPQRS",
        ] {
            assert!(!approval_id(bad), "{bad}");
        }
    }

    #[test]
    fn account_names_are_names_or_aliases() {
        // `work-` is an alias core accepts: its grammar lets one end in a hyphen.
        for good in [
            "example/gmail",
            "example/gmail-work",
            "a/b",
            "cons/slack",
            "work",
            "my-inbox-2",
            "x1",
            "work-",
        ] {
            assert!(account_name(good), "{good}");
        }
        for bad in [
            "con/gmail",
            "NUL/gmail",
            "nul/slack",
            "com1/gmail",
            "-work",
            "Work",
            "example/Gmail",
            "example/1gmail",
            "example/gmail-",
            "example/gmail--x",
        ] {
            assert!(!account_name(bad), "{bad}");
        }
    }

    #[test]
    fn conversations_are_slack_ids_or_addresses() {
        for good in [
            "C0123ABCD",
            "G01",
            "D0ABC",
            "U012AB",
            "W012AB",
            "someone@example.com",
            "@example.com",
            "first.last+tag@example.co.uk",
        ] {
            assert!(conversation(good), "{good}");
        }
        for bad in [
            "c0123",
            "X0123",
            "C0",
            "someone",
            "someone@",
            "a@b@c",
            "a b@example.com",
            "<a@example.com>",
            "a,b@example.com",
            "\"a\"@example.com",
        ] {
            assert!(!conversation(bad), "{bad}");
        }
    }

    #[test]
    fn acts_are_none_or_a_list_without_repeats() {
        for good in [
            "none",
            "post",
            "reply,reaction",
            "post,reply,reaction,edit,delete,file,send",
        ] {
            assert!(acts(good), "{good}");
        }
        for bad in [
            "",
            "none,post",
            "post,post",
            "post,",
            "Post",
            "approve",
            "post reply",
            "all",
        ] {
            assert!(!acts(bad), "{bad}");
        }
    }

    #[test]
    fn every_value_is_refused_empty_dashed_controlled_or_long() {
        assert!(plain("example/gmail"));
        assert!(!plain(""));
        assert!(!plain("-x"));
        assert!(!plain("x\u{0000}"));
        assert!(!plain("x\u{001b}[31m"));
        assert!(!plain("x\u{007f}"));
        assert!(!plain("x\u{202e}y"));
        assert!(!plain("x\u{200b}y"));
        assert!(!plain("x\u{feff}"));
        assert!(plain(&"é".repeat(LIMIT)));
        assert!(!plain(&"é".repeat(LIMIT + 1)));
        assert_eq!(LIMIT, 320);
    }
}
