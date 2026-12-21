//! Rust subscriber for the isolated fishing replay. No Tauri window, JS or ledger writes.
use maapetit_maa::{CoreEvent, EventBus, EventSink, HarvestSessionEvent, Replay};
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};

const INSTANCE: &str = "baseline";
const SESSION: &str = "coastal-0123456789";

#[derive(Clone, Copy, PartialEq, Eq, Default, Debug)]
pub struct Snapshot {
    pub revision: u64,
    pub catches: u64,
    pub casts: u64,
}

fn read(doc: &Value, day: &str) -> Option<Snapshot> {
    if doc["selected_key"] != "default" {
        return None;
    }
    let mut rows = doc["stats"]["days"][day]["sessions"]
        .as_array()?
        .iter()
        .filter(|row| row["meta"]["maa_run_id"] == super::RUN && row["session_id"] == SESSION);
    let row = rows.next()?;
    if rows.next().is_some() {
        return None;
    }
    let snapshot = Snapshot {
        revision: row["revision"].as_u64()?,
        catches: row["catches"].as_u64()?,
        casts: row["casts"].as_u64()?,
    };
    (snapshot.revision > 0).then_some(snapshot)
}

// The upstream Replay already validates v1, stable event IDs and sequence numbers.
// The event callback only records a watermark. Never do disk I/O under the event lock.
struct Inbox {
    day: String,
    latest: Mutex<Option<(String, u64)>>,
}
impl Inbox {
    fn observe(&self, event: &HarvestSessionEvent) {
        let data = &event.data;
        if event.instance_id != INSTANCE
            || event.run_id != super::RUN
            || data.scene != "fish"
            || data.day_key != self.day
            || data.session_id != SESSION
        {
            return;
        }
        let mut latest = self.latest.lock().unwrap_or_else(|e| e.into_inner());
        let (account, revision) = latest.get_or_insert_with(|| (data.account_ref.clone(), 0));
        if account == &data.account_ref {
            *revision = (*revision).max(data.revision);
        }
    }
}
impl EventSink for Inbox {
    fn emit(&self, event: &CoreEvent) -> bool {
        if let CoreEvent::HarvestSessionCommitted(data) = event {
            self.observe(data);
        }
        true
    }
}

pub struct Driver {
    inbox: Arc<Inbox>,
    replay: Replay,
    bus: EventBus,
    pub snapshot: Snapshot,
    pub visible: bool,
    seq: u8,
    reads: u32,
}

impl Driver {
    pub fn new() -> Self {
        // UTC+8 with the 06:00 service reset. Pin the replay to one server day.
        let day = (chrono::Utc::now() + chrono::Duration::hours(2))
            .date_naive()
            .to_string();
        let inbox = Arc::new(Inbox {
            day,
            latest: Mutex::new(None),
        });
        Self {
            bus: EventBus::with_sink(32, inbox.clone()),
            inbox,
            replay: Replay::new(INSTANCE, super::RUN),
            snapshot: Snapshot::default(),
            visible: false,
            seq: 0,
            reads: 0,
        }
    }
    fn refresh(&mut self, minimum: u64) -> Result<(), String> {
        let doc = tauri::async_runtime::block_on(maapetit_account::get_fishing_stats_readonly(
            "default".into(),
        ))
        .map_err(|_| "cannot read replay ledger")?;
        self.reads += 1;
        let next =
            read(&doc, &self.inbox.day).ok_or("missing or ambiguous run in replay ledger")?;
        if next.revision < minimum.max(self.snapshot.revision) {
            return Err("stale replay ledger".into());
        }
        self.snapshot = next;
        Ok(())
    }
    pub fn apply(&mut self, line: &str) -> Result<(), String> {
        match line {
            "open" if self.seq == 0 => {
                self.seq = 1;
                self.visible = true;
                self.refresh(1)?;
            }
            "hide" if self.visible => {
                self.visible = false;
                self.seq = 2;
            }
            "show" if self.seq == 2 => {
                self.visible = true;
                self.seq = 3;
                self.refresh(1)?;
            }
            "stop" if self.seq != 0 => {
                self.seq = 4;
                self.refresh(1)?;
            }
            "close" if self.seq != 0 => {
                self.seq = 0;
                self.visible = false;
            }
            "open" | "hide" | "show" | "stop" | "close" => {
                return Err("invalid replay transition".into())
            }
            _ => {
                self.replay.feed(line, &self.bus);
                let revision = self
                    .inbox
                    .latest
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .as_ref()
                    .map_or(0, |(_, rev)| *rev);
                if self.visible && self.seq != 4 && revision > self.snapshot.revision {
                    self.refresh(revision)?;
                }
            }
        }
        Ok(())
    }
    pub fn active(&self) -> bool {
        self.seq != 4 && self.seq != 0
    }
    pub fn report(&self) -> Value {
        let s = if self.visible {
            self.snapshot
        } else {
            Snapshot::default()
        };
        json!({"seq":self.seq,"visible":self.visible,"active":self.active(),
            "revision":s.revision,"catches":s.catches,"casts":s.casts,"reads":self.reads})
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn projection_requires_the_exact_owned_session_and_day() {
        let row = json!({"meta":{"maa_run_id":super::super::RUN},"session_id":SESSION,"revision":104,"catches":71,"casts":87});
        let mut doc = json!({"selected_key":"default","stats":{"days":{"day":{"sessions":[row]}}}});
        assert_eq!(
            read(&doc, "day"),
            Some(Snapshot {
                revision: 104,
                catches: 71,
                casts: 87
            })
        );
        assert_eq!(read(&doc, "previous"), None);
        for key in ["session_id", "meta", "revision", "catches", "casts"] {
            let mut other = doc.clone();
            other["stats"]["days"]["day"]["sessions"][0][key] = Value::Null;
            assert_eq!(read(&other, "day"), None);
        }
        doc["stats"]["days"]["day"]["sessions"] = json!([row, row]);
        assert_eq!(read(&doc, "day"), None);
    }
}
