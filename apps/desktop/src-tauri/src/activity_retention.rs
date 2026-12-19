//! How long activity is kept, from the app (screens rework §9): core's `activity retention <days>`, the setting Settings
//! → Search's How long names. Keeping it longer is a loosening: prepared without the app's approval, it comes back with
//! core's preview, and the person approves it in the app, where the same words go again with `--app-approval <id>`, only
//! for the approval the app prepared for that very number of days, once (`connections::run_app_approval`); on macOS core
//! checks the app itself started it. Keeping it shorter applies at once. Recording on or off stays no call of the app's.

use crate::allowlist::{ApprovalId, Call};
use crate::ipc::AppError;
use serde::{Deserialize, Serialize};

/// The first core whose `activity retention` takes the app's own approval (0.37.0).
pub const ACTIVITY_RETENTION_APP_VERSION: &str = "0.37.0";

/// How many days activity is kept: whole days, 1 to 365, as core takes them.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "u64", into = "u64")]
pub struct RetentionDays(u64);

impl TryFrom<u64> for RetentionDays {
    type Error = AppError;

    fn try_from(days: u64) -> Result<Self, Self::Error> {
        if (1..=365).contains(&days) {
            Ok(RetentionDays(days))
        } else {
            Err(AppError::refused("activity is kept 1 to 365 whole days"))
        }
    }
}

impl From<RetentionDays> for u64 {
    fn from(days: RetentionDays) -> u64 {
        days.0
    }
}

/// `activity retention <days> [--app-approval <id>]`.
pub fn retention_words(days: RetentionDays, app_approval: &Option<ApprovalId>) -> Vec<String> {
    let mut words = vec![
        "activity".to_string(),
        "retention".to_string(),
        days.0.to_string(),
    ];
    words.extend(
        app_approval
            .iter()
            .flat_map(|id| ["--app-approval".to_string(), id.as_str().to_string()]),
    );
    words
}

impl Call {
    /// Whether the call is a retention change without the app's approval: a longer one comes back with its preview, and
    /// only that one is recorded (`terminal::Prepared`).
    pub fn prepares_retention_change(&self) -> bool {
        matches!(
            self,
            Call::ActivityRetention {
                app_approval: None,
                ..
            }
        )
    }

    /// The approval an `activityRetention` with `appApproval` answers in the app: the same days, without it.
    pub fn answers_activity_approval(&self) -> Option<(&ApprovalId, Call)> {
        match self {
            Call::ActivityRetention {
                days,
                app_approval: Some(id),
            } => Some((
                id,
                Call::ActivityRetention {
                    days: *days,
                    app_approval: None,
                },
            )),
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::allowlist::{Shape, ID};
    use crate::connections::run_app_approval;
    use crate::ipc::CliResult;
    use crate::launchers::Product;
    use crate::terminal::Prepared;
    use serde_json::{json, Value};

    fn call(value: Value) -> Call {
        serde_json::from_value(value.clone()).unwrap_or_else(|error| panic!("{value}: {error}"))
    }

    #[test]
    fn retention_is_cores_own_words_and_needs_the_first_core_that_takes_the_apps_approval() {
        for (value, words, prepares, needs) in [
            (
                json!({ "kind": "activityRetention", "days": 90 }),
                vec!["activity", "retention", "90"],
                true,
                Some(crate::allowlist::ACTIVITY_VERSION),
            ),
            (
                json!({ "kind": "activityRetention", "days": 90, "appApproval": ID }),
                vec!["activity", "retention", "90", "--app-approval", ID],
                false,
                Some(ACTIVITY_RETENTION_APP_VERSION),
            ),
        ] {
            let parsed = call(value.clone());
            let built = parsed.words().expect("words");
            assert_eq!(built.product, Product::Core, "{value}");
            assert_eq!(built.words, words, "{value}");
            assert_eq!(built.shape, Shape::Envelope, "{value}");
            assert_eq!(parsed.prepares_change(), prepares, "{value}");
            assert_eq!(parsed.needs(), needs, "{value}");
            assert_eq!(serde_json::to_value(&parsed).expect("json"), value);
        }
        for value in [
            json!({ "kind": "activityRetention", "days": 0 }),
            json!({ "kind": "activityRetention", "days": 366 }),
            json!({ "kind": "activityRetention", "days": "30" }),
            json!({ "kind": "activityRetention", "days": 30.5 }),
            json!({ "kind": "activityRetention", "days": -1 }),
            json!({ "kind": "activityRetention" }),
            json!({ "kind": "activityRetention", "days": 30, "record": "off" }),
            json!({ "kind": "activityRetention", "days": 30, "approval": ID }),
            json!({ "kind": "activityRecord", "on": false }),
        ] {
            assert!(
                serde_json::from_value::<Call>(value.clone()).is_err(),
                "{value} should be refused"
            );
        }
    }

    #[test]
    fn the_apps_approval_answers_only_the_days_the_app_prepared_once() {
        let prepared = Prepared::default();
        prepared.record(
            &call(json!({ "kind": "activityRetention", "days": 90 })),
            &CliResult::ApprovalPending {
                approval_id: ID.to_string(),
                preview: "Keep activity 90 days".into(),
                expires_at: None,
                profile: None,
                label: None,
            },
        );
        let other = call(json!({ "kind": "activityRetention", "days": 365, "appApproval": ID }));
        assert!(run_app_approval(&prepared, &other, || panic!("not this one")).is_err());
        let answer = call(json!({ "kind": "activityRetention", "days": 90, "appApproval": ID }));
        assert!(matches!(
            run_app_approval(&prepared, &answer, || CliResult::Ok {
                exit: 0,
                data: json!({})
            }),
            Ok(CliResult::Ok { .. })
        ));
        assert!(run_app_approval(&prepared, &answer, || panic!("taken once")).is_err());
    }
}
