//! Where the designer keeps each workflow's boxes (0.36.0, workflows design W20, §11.3, Q13): a box's place on the
//! canvas, by workflow id and box id, in `<app_config_dir>/workflow-positions.json`, beside Settings' `settings.json`.
//!
//! They are the app's own convenience and never part of what is approved: nothing here reaches the event service or a
//! CLI, a position changes no workflow's bytes, and Approve… lays the graph out afresh. The window may only keep
//! numbers under names the grammar allows — a workflow's id, and a step's id or one of the gate's four boxes — so the
//! file can hold nothing else. A file the app cannot read is no positions, and a box past the bounds is refused.
//!
//! The canvas reads top to bottom (the owner's word, 2026-11-03), or left to right, as the person chooses (2026-11-04).
//! Each way keeps its own places, as a box placed for a flow read across would sit in the wrong place in one read
//! down: top to bottom under `down`, kept since 2026-11-03; left to right under `workflows`, where the places kept while
//! every canvas read left to right still are — so they come back — and where an app before 2026-11-03 reads them. A
//! save touches only the direction it is for; the other is carried over as it is.

use crate::allowlist::RuleId;
use crate::grammar;
use crate::ipc::AppError;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

/// The file's name, in the app's config folder.
pub const FILE: &str = "workflow-positions.json";

/// The most workflows the file keeps: past it, the first by id is dropped, never the one just written.
const WORKFLOWS_MAX: usize = 500;

/// The most boxes one workflow keeps: its 32 steps (spec W4) and the gate's four, with room for a draft.
const BOXES_MAX: usize = 64;

/// How far from the origin a box may be, either way, in the canvas's units.
const COORDINATE_LIMIT: f64 = 1_000_000.0;

/// The gate's boxes, which no step id can be: a step id has no `:`.
const GATE_BOXES: [&str; 4] = ["gate:trigger", "gate:condition", "gate:judge", "gate:keep"];

/// The ids no step may take (spec §4.1, `RESERVED_STEP_IDS`).
const RESERVED_STEP_IDS: [&str; 4] = ["run", "trigger", "end", "otherwise"];

/// One box's place.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

/// A workflow's boxes, by id.
pub type Positions = BTreeMap<String, Point>;

/// Which way the canvas reads, and so which of the file's two maps a workflow's places are in.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Direction {
    /// Top to bottom: under `down`.
    Down,
    /// Left to right: under `workflows`, the places kept before the canvas first read down among them.
    Right,
}

#[derive(Default, Serialize, Deserialize)]
struct PositionsFile {
    /// Kept while the canvas reads left to right, as every canvas did before 2026-11-03.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    workflows: BTreeMap<String, Positions>,
    /// Kept while it reads top to bottom.
    #[serde(default)]
    down: BTreeMap<String, Positions>,
}

impl PositionsFile {
    /// The workflows' places kept for `direction`.
    fn kept(&mut self, direction: Direction) -> &mut BTreeMap<String, Positions> {
        match direction {
            Direction::Down => &mut self.down,
            Direction::Right => &mut self.workflows,
        }
    }
}

/// Whether `id` names a box: a step's id, or one of the gate's.
fn box_id(id: &str) -> bool {
    (grammar::step_id(id) && !RESERVED_STEP_IDS.contains(&id)) || GATE_BOXES.contains(&id)
}

/// `positions`, once every box has a name the grammar allows and a place inside the bounds, and there are not too many.
pub fn validate(positions: Positions) -> Result<Positions, AppError> {
    if positions.len() > BOXES_MAX {
        return Err(AppError::refused(format!(
            "a workflow keeps at most {BOXES_MAX} boxes' places"
        )));
    }
    for (id, point) in &positions {
        if !box_id(id) {
            return Err(AppError::refused("that is not a step's or the gate's box"));
        }
        let inside = |value: f64| value.is_finite() && value.abs() <= COORDINATE_LIMIT;
        if !inside(point.x) || !inside(point.y) {
            return Err(AppError::refused("a box's place is a number on the canvas"));
        }
    }
    Ok(positions)
}

fn read(dir: &Path) -> PositionsFile {
    let Ok(text) = fs::read_to_string(dir.join(FILE)) else {
        return PositionsFile::default();
    };
    serde_json::from_str::<PositionsFile>(&text).unwrap_or_default()
}

/// The boxes kept for `rule_id` in `dir` for the canvas read `direction`: none when there is no file, the app cannot
/// read it, or a box in it is not one `validate` takes.
pub fn load(dir: &Path, rule_id: &RuleId, direction: Direction) -> Positions {
    read(dir)
        .kept(direction)
        .remove(rule_id.as_str())
        .and_then(|positions| validate(positions).ok())
        .unwrap_or_default()
}

/// Keeps `positions` for `rule_id` in `dir`, for the canvas read `direction`, making the folder if it is missing. An
/// empty map forgets the workflow for that direction; the other direction's places are carried over as they are. The
/// file is written beside its place, then moved there, so a reader never sees half of it.
pub fn save(
    dir: &Path,
    rule_id: &RuleId,
    direction: Direction,
    positions: Positions,
) -> Result<(), AppError> {
    let positions = validate(positions)?;
    let failed = |error: std::io::Error| {
        AppError::io(format!(
            "the workflow's layout could not be kept in {}: {error}",
            dir.display()
        ))
    };
    fs::create_dir_all(dir).map_err(failed)?;
    let mut file = read(dir);
    let kept = file.kept(direction);
    kept.retain(|id, places| grammar::rule_id(id) && validate(places.clone()).is_ok());
    if positions.is_empty() {
        kept.remove(rule_id.as_str());
    } else {
        kept.insert(rule_id.as_str().to_string(), positions);
    }
    while kept.len() > WORKFLOWS_MAX {
        let oldest = kept
            .keys()
            .find(|id| id.as_str() != rule_id.as_str())
            .cloned();
        match oldest {
            Some(id) => kept.remove(&id),
            None => break,
        };
    }
    let mut text = serde_json::to_string_pretty(&file)
        .map_err(|error| AppError::io(format!("the layout could not be written: {error}")))?;
    text.push('\n');
    let temporary = dir.join(format!("{FILE}.{}.tmp", std::process::id()));
    fs::write(&temporary, text).map_err(failed)?;
    fs::rename(&temporary, dir.join(FILE)).map_err(|error| {
        let _ = fs::remove_file(&temporary);
        failed(error)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rule(id: &str) -> RuleId {
        RuleId::try_from(id.to_string()).expect("a rule id")
    }

    fn point(x: f64, y: f64) -> Point {
        Point { x, y }
    }

    fn temporary_dir(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "agentcomms-positions-{name}-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn positions_round_trip_by_workflow_and_box() {
        let dir = temporary_dir("round-trip");
        let mut kept = Positions::new();
        kept.insert("find".to_string(), point(10.0, -20.5));
        kept.insert("gate:keep".to_string(), point(0.0, 0.0));
        save(&dir, &rule("client-asks"), Direction::Down, kept.clone()).expect("saved");
        let mut other = Positions::new();
        other.insert("deliver-log".to_string(), point(5.0, 5.0));
        save(&dir, &rule("invoices"), Direction::Down, other.clone()).expect("saved");
        assert_eq!(load(&dir, &rule("client-asks"), Direction::Down), kept);
        assert_eq!(load(&dir, &rule("invoices"), Direction::Down), other);
        assert_eq!(
            load(&dir, &rule("nothing-kept"), Direction::Down),
            Positions::new()
        );
        save(&dir, &rule("invoices"), Direction::Down, Positions::new()).expect("forgotten");
        assert_eq!(
            load(&dir, &rule("invoices"), Direction::Down),
            Positions::new()
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_box_is_a_step_or_the_gate_and_its_place_a_number_in_bounds() {
        for id in ["Find", "run", "gate:other", "../x", "a b", ""] {
            let mut positions = Positions::new();
            positions.insert(id.to_string(), point(0.0, 0.0));
            assert!(validate(positions).is_err(), "{id} is refused");
        }
        for value in [f64::NAN, f64::INFINITY, 2_000_000.0] {
            let mut positions = Positions::new();
            positions.insert("find".to_string(), point(value, 0.0));
            assert!(validate(positions).is_err(), "{value} is refused");
        }
        let many: Positions = (0..65)
            .map(|index| (format!("step-{index}"), point(0.0, 0.0)))
            .collect();
        assert!(validate(many).is_err());
    }

    #[test]
    fn a_file_the_app_cannot_read_is_no_positions() {
        let dir = temporary_dir("unreadable");
        fs::create_dir_all(&dir).expect("a folder");
        fs::write(dir.join(FILE), "{ not json").expect("written");
        assert_eq!(
            load(&dir, &rule("client-asks"), Direction::Down),
            Positions::new()
        );
        fs::write(
            dir.join(FILE),
            r#"{"down":{"client-asks":{"Bad Box":{"x":1,"y":2}}}}"#,
        )
        .expect("written");
        assert_eq!(
            load(&dir, &rule("client-asks"), Direction::Down),
            Positions::new()
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn places_kept_left_to_right_are_not_read_down_and_survive_a_save() {
        let dir = temporary_dir("left-to-right");
        fs::create_dir_all(&dir).expect("a folder");
        fs::write(
            dir.join(FILE),
            r#"{"workflows":{"client-asks":{"find":{"x":400,"y":0}}}}"#,
        )
        .expect("written");
        assert_eq!(
            load(&dir, &rule("client-asks"), Direction::Down),
            Positions::new()
        );
        let mut kept = Positions::new();
        kept.insert("find".to_string(), point(0.0, 300.0));
        save(&dir, &rule("client-asks"), Direction::Down, kept.clone()).expect("saved");
        assert_eq!(load(&dir, &rule("client-asks"), Direction::Down), kept);
        let text = fs::read_to_string(dir.join(FILE)).expect("read");
        let file: serde_json::Value = serde_json::from_str(&text).expect("json");
        assert_eq!(file["workflows"]["client-asks"]["find"]["x"], 400.0);
        assert_eq!(file["down"]["client-asks"]["find"]["y"], 300.0);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_direction_is_down_or_right() {
        let direction = |text: &str| serde_json::from_str::<Direction>(text);
        assert_eq!(direction(r#""down""#).expect("down"), Direction::Down);
        assert_eq!(direction(r#""right""#).expect("right"), Direction::Right);
        for refused in [r#""up""#, r#""Down""#, r#""workflows""#, r#""""#, "1"] {
            assert!(direction(refused).is_err(), "{refused} is refused");
        }
    }

    #[test]
    fn places_kept_left_to_right_come_back_when_it_reads_across() {
        let dir = temporary_dir("across-before");
        fs::create_dir_all(&dir).expect("a folder");
        fs::write(
            dir.join(FILE),
            r#"{"workflows":{"client-asks":{"find":{"x":400,"y":0},"gate:keep":{"x":0,"y":0}}},"down":{"client-asks":{"find":{"x":0,"y":300}}}}"#,
        )
        .expect("written");
        let mut across = Positions::new();
        across.insert("find".to_string(), point(400.0, 0.0));
        across.insert("gate:keep".to_string(), point(0.0, 0.0));
        assert_eq!(load(&dir, &rule("client-asks"), Direction::Right), across);
        let mut down = Positions::new();
        down.insert("find".to_string(), point(0.0, 300.0));
        assert_eq!(load(&dir, &rule("client-asks"), Direction::Down), down);
        assert_eq!(
            load(&dir, &rule("invoices"), Direction::Right),
            Positions::new()
        );
        // A box read across that `validate` refuses is no positions, as one read down is.
        fs::write(
            dir.join(FILE),
            r#"{"workflows":{"client-asks":{"Bad Box":{"x":1,"y":2}}}}"#,
        )
        .expect("written");
        assert_eq!(
            load(&dir, &rule("client-asks"), Direction::Right),
            Positions::new()
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn each_direction_keeps_its_own_and_a_save_leaves_the_other_as_it_is() {
        let dir = temporary_dir("each-direction");
        let mut across = Positions::new();
        across.insert("find".to_string(), point(400.0, 0.0));
        save(&dir, &rule("client-asks"), Direction::Right, across.clone()).expect("saved");
        let mut down = Positions::new();
        down.insert("find".to_string(), point(0.0, 300.0));
        save(&dir, &rule("client-asks"), Direction::Down, down.clone()).expect("saved");
        assert_eq!(load(&dir, &rule("client-asks"), Direction::Right), across);
        assert_eq!(load(&dir, &rule("client-asks"), Direction::Down), down);
        // The file keeps its two maps: left to right under `workflows`, top to bottom under `down`.
        let file = || -> serde_json::Value {
            serde_json::from_str(&fs::read_to_string(dir.join(FILE)).expect("read")).expect("json")
        };
        assert_eq!(file()["workflows"]["client-asks"]["find"]["x"], 400.0);
        assert_eq!(file()["down"]["client-asks"]["find"]["y"], 300.0);
        // Forgetting it read across leaves its places read down, and the empty map leaves the file.
        save(
            &dir,
            &rule("client-asks"),
            Direction::Right,
            Positions::new(),
        )
        .expect("forgotten");
        assert_eq!(
            load(&dir, &rule("client-asks"), Direction::Right),
            Positions::new()
        );
        assert_eq!(load(&dir, &rule("client-asks"), Direction::Down), down);
        assert!(file().get("workflows").is_none());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn read_across_the_file_keeps_at_most_its_cap_and_never_the_other_directions_places() {
        let dir = temporary_dir("across-cap");
        fs::create_dir_all(&dir).expect("a folder");
        let full: BTreeMap<String, serde_json::Value> = (0..WORKFLOWS_MAX)
            .map(|index| {
                (
                    format!("w-{index:03}"),
                    serde_json::json!({ "find": { "x": index, "y": 0 } }),
                )
            })
            .collect();
        fs::write(
            dir.join(FILE),
            serde_json::json!({
                "workflows": full,
                "down": { "client-asks": { "find": { "x": 0, "y": 300 } } },
            })
            .to_string(),
        )
        .expect("written");
        let mut kept = Positions::new();
        kept.insert("find".to_string(), point(10.0, 10.0));
        save(&dir, &rule("zz-new"), Direction::Right, kept.clone()).expect("saved");
        let file: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(dir.join(FILE)).expect("read")).expect("json");
        let across = file["workflows"].as_object().expect("workflows");
        assert_eq!(across.len(), WORKFLOWS_MAX);
        // The first by id goes, never the one just written; the places read down are as they were.
        assert!(!across.contains_key("w-000"));
        assert_eq!(load(&dir, &rule("zz-new"), Direction::Right), kept);
        assert_eq!(file["down"].as_object().expect("down").len(), 1);
        let _ = fs::remove_dir_all(&dir);
    }
}
