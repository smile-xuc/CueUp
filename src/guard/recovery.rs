//! Only the manager can tag an exclusive, read-only cooperation turn.
//! Old rows without provenance, interactive leases and external writes fail closed.
use super::*;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Watch {
    pub binding: String,
    pub hermes_session: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Evidence {
    NotStarted,
    LateExit,
    CommandExit,
    SessionEnded,
    Reboot,
}

#[derive(Clone, Debug)]
pub(crate) struct Pending {
    pub device: String,
    pub watch: Watch,
    pub started: i64,
    pub uncertain: i64,
    lease: Lease,
}

fn eligible(e: &Entry, time: i64) -> bool {
    e.exclusive
        && e.request.resource == "agent"
        && e.watch.is_some()
        && e.released_by.is_none()
        && (e.phase == "unknown" || (e.phase == "held" && time >= e.expires))
}

impl Ledger {
    pub(crate) fn interrupted(&self, time: i64) -> Vec<Pending> {
        self.pending()
            .filter(|e| eligible(e, time))
            .filter_map(|e| {
                let started = self
                    .events
                    .iter()
                    .find(|ev| ev.generation == e.generation && ev.phase == "held")?
                    .at;
                let uncertain = if e.phase == "held" {
                    e.expires
                } else {
                    self.events
                        .iter()
                        .rev()
                        .find(|ev| ev.generation == e.generation && ev.phase == "unknown")?
                        .at
                };
                if started <= 0 || uncertain < started || time < uncertain {
                    return None;
                }
                Some(Pending {
                    device: e.request.device.clone(),
                    watch: e.watch.clone()?,
                    started,
                    uncertain,
                    lease: Lease {
                        action: e.request.action.clone(),
                        generation: e.generation,
                    },
                })
            })
            .collect()
    }

    fn retire(&mut self, lease: &Lease, proof: Evidence, time: i64) -> Result<()> {
        let e = self.entries.get(&lease.action).context("missing lease")?;
        ensure!(
            eligible(e, time)
                && e.request.action == lease.action
                && e.generation == lease.generation
        );
        ensure!(
            proof != Evidence::SessionEnded || e.watch.as_ref().is_some_and(|w| w.hermes_session)
        );
        self.transition(lease, "stopped", time)?;
        self.entries
            .get_mut(&lease.action)
            .context("missing lease")?
            .released_by = Some(proof);
        Ok(())
    }
}

impl Pending {
    // No lock during SSH. Recheck authority, generation and old state in the same transaction.
    pub(crate) fn finish(
        &self,
        proof: Evidence,
        authorized: impl FnOnce() -> Result<()>,
    ) -> Result<()> {
        ensure!(matches!(proof, Evidence::Reboot | Evidence::SessionEnded));
        store::edit(LEDGER, |l: &mut Ledger| {
            authorized()?;
            let current = l.entries.get(&self.lease.action).context("missing lease")?;
            ensure!(
                current.request.device == self.device
                    && current.watch.as_ref() == Some(&self.watch)
            );
            l.retire(&self.lease, proof, now())
        })
    }
}

impl Lease {
    pub(crate) fn observed(&self, proof: Evidence) -> Result<()> {
        ensure!(matches!(
            proof,
            Evidence::NotStarted | Evidence::LateExit | Evidence::CommandExit
        ));
        store::edit(LEDGER, |l: &mut Ledger| l.retire(self, proof, now()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> (Ledger, Lease) {
        let mut l = Ledger::default();
        let req = Request::new(
            "lab",
            "agent",
            &uuid::Uuid::new_v4().simple().to_string(),
            512,
        );
        let lease = l
            .reserve(&Policy::default(), &[req], 1_000)
            .unwrap()
            .remove(0);
        let e = l.entries.get_mut(&lease.action).unwrap();
        e.exclusive = true;
        e.watch = Some(Watch {
            binding: "enrolled".into(),
            hermes_session: true,
        });
        (l, lease)
    }

    #[test]
    fn expiry_without_proof_cannot_free_or_replay_work() {
        let (mut l, lease) = sample();
        let policy = Policy::default();
        assert!(l.interrupted(60_999).is_empty());
        assert!(l.retire(&lease, Evidence::Reboot, 60_999).is_err());
        let interrupted = l.interrupted(61_000);
        assert_eq!(interrupted.len(), 1);
        assert_eq!(
            (interrupted[0].started, interrupted[0].uncertain),
            (1_000, 61_000)
        );
        assert!(!l.idle_host(&policy, "lab"));
        assert_eq!(l.summary(61_000)[0]["recoverable"], true);
        let mut stale = lease.clone();
        stale.generation += 1;
        assert!(l.retire(&stale, Evidence::Reboot, 62_000).is_err());
        l.retire(&lease, Evidence::Reboot, 62_000).unwrap();
        assert!(l.idle_host(&policy, "lab"));
        assert_eq!(l.summary(62_000)[0]["releasedBy"], "reboot");
        assert!(l.transition(&lease, "renew", 62_001).is_err());
        assert!(l.retire(&lease, Evidence::LateExit, 62_002).is_err());
        assert!(l.check(&policy, &l.entries[&lease.action].request).is_err());
        assert_eq!(l.events.len(), 2);
    }

    #[test]
    fn only_explicit_internal_turns_can_recover() {
        for case in [
            "ordinary",
            "legacy",
            "writer",
            "review",
            "resolved",
            "other-runtime",
        ] {
            let (mut l, lease) = sample();
            l.transition(&lease, "unknown", 2000).unwrap();
            let e = l.entries.get_mut(&lease.action).unwrap();
            match case {
                "ordinary" => e.exclusive = false,
                "legacy" => e.watch = None,
                "writer" => e.request.resource = "write-issues".into(),
                "review" => e.phase = "review".into(),
                "resolved" => e.phase = "verified".into(),
                _ => e.watch.as_mut().unwrap().hermes_session = false,
            }
            if case != "other-runtime" {
                assert!(l.interrupted(100_000).is_empty());
            }
            assert!(l.retire(&lease, Evidence::SessionEnded, 100_000).is_err());
            assert_eq!(l.events.len(), 2);
        }
    }
}
