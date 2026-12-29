//! Freeze only allowlisted measurements at the instant the incident opens.
//! A later run, even for the same project and lane, cannot supply its cause.
use super::*;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Failure {
    started_at: i64,
    duration_ms: i64,
    attempts: u16,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    attempt_details: Option<Vec<model::Attempt>>,
}
impl Failure {
    pub(super) fn valid(&self, case: &Case) -> bool {
        self.started_at > 0
            && (0..=WINDOW + 30_000).contains(&self.duration_ms)
            && self.started_at.checked_add(self.duration_ms) == Some(case.failure_at)
            && (1..=999).contains(&self.attempts)
            && self.reason.as_deref().is_none_or(model::valid_reason)
            && model::valid_attempts(
                self.attempt_details.as_deref(),
                self.attempts,
                self.duration_ms,
                self.reason.as_deref(),
            )
    }
    pub(super) fn describe(&self, out: &mut Value) {
        if let (Some(target), Value::Object(fields)) = (out.as_object_mut(), self.observation()) {
            target.extend(fields);
        }
    }
    pub(super) fn observation(&self) -> Value {
        json!({"durationMs":self.duration_ms,"attempts":self.attempts,"failureCategory":self.reason,
            "attemptDetails":self.attempt_details})
    }
}

pub(super) fn capture(lane: &model::Lane, case: &Case) -> Option<Failure> {
    let mut matches = lane.events.iter().filter(|e| {
        e.state == "failed"
            && e.finished_at.as_deref().and_then(|s| stamp(s).ok()) == Some(case.failure_at)
    });
    let e = matches.next()?;
    if matches.next().is_some() {
        return None;
    }
    let start = stamp(&e.started_at).ok()?;
    let item = Failure {
        started_at: start,
        duration_ms: case.failure_at.checked_sub(start)?,
        attempts: e.attempts,
        reason: e.reason.clone(),
        attempt_details: e.attempt_details.clone(),
    };
    item.valid(case).then_some(item)
}
