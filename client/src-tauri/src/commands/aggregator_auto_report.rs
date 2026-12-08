//! The disk representation deliberately differs from the browser/IPC DTO.
use super::{AggregatorEndpoint, AggregatorState};
use serde::{Deserialize, Serialize};
use std::{
    fs::{File, OpenOptions, TryLockError},
    io::Read,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

pub const AUTO_REPORT_BYTES: u64 = 512 * 1024;
const LOCK_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Clone, Default, Deserialize, Serialize)]
pub struct AutoIdentityDisk {
    pub star_code: String,
    #[serde(default)]
    pub author_name: String,
    #[serde(default)]
    pub author_uid: String,
}
#[derive(Clone, Default, Deserialize, Serialize)]
pub struct AutoObservationDisk {
    pub crop_name: Option<String>,
    pub price: Option<f64>,
    pub trend: Option<String>,
    pub confidence: Option<f64>,
    pub raw_text: Option<String>,
    pub candidate: Option<String>,
    pub item_name: Option<String>,
    pub reason: Option<String>,
}
#[derive(Clone, Deserialize, Serialize)]
pub struct AutoPublishedDisk {
    pub id: String,
    pub owner_token: Option<String>,
    pub star_code: Option<String>,
    pub crop_name: Option<String>,
    pub price: Option<f64>,
    pub item_name: Option<String>,
}
#[derive(Clone, Default, Deserialize, Serialize)]
pub struct AutoChannelDisk {
    pub window_key: String,
    #[serde(default)]
    pub items: Vec<AutoObservationDisk>,
    #[serde(default)]
    pub item_names: Vec<String>,
    #[serde(default)]
    pub low_confidence_items: Vec<AutoObservationDisk>,
    #[serde(default)]
    pub uncertain_items: Vec<AutoObservationDisk>,
    #[serde(default)]
    pub published: Vec<AutoPublishedDisk>,
    pub status: String,
    pub error: Option<String>,
}
#[derive(Clone, Deserialize, Serialize)]
pub struct AggregatorAutoReportDisk {
    pub schema_version: u32,
    pub updated_at: String,
    pub report_id: String,
    pub mode: String,
    pub identity: AutoIdentityDisk,
    pub vegetable_price: AutoChannelDisk,
    pub shop: AutoChannelDisk,
    pub consumed_by_ui_report_id: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoIdentity {
    pub star_code: String,
    pub author_name: String,
    pub author_uid: String,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoObservation {
    pub crop_name: Option<String>,
    pub price: Option<f64>,
    pub trend: Option<String>,
    pub confidence: Option<f64>,
    pub raw_text: Option<String>,
    pub candidate: Option<String>,
    pub item_name: Option<String>,
    pub reason: Option<String>,
}
impl From<AutoObservationDisk> for AutoObservation {
    fn from(d: AutoObservationDisk) -> Self {
        Self {
            crop_name: d.crop_name,
            price: d.price,
            trend: d.trend,
            confidence: d.confidence,
            raw_text: d.raw_text,
            candidate: d.candidate,
            item_name: d.item_name,
            reason: d.reason,
        }
    }
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoPublished {
    pub id: String,
    pub owner_token: Option<String>,
    pub star_code: Option<String>,
    pub crop_name: Option<String>,
    pub price: Option<f64>,
    pub item_name: Option<String>,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoChannel {
    pub window_key: String,
    pub items: Vec<AutoObservation>,
    pub item_names: Vec<String>,
    pub low_confidence_items: Vec<AutoObservation>,
    pub uncertain_items: Vec<AutoObservation>,
    pub published: Vec<AutoPublished>,
    pub status: String,
    pub error: Option<String>,
}
impl From<AutoChannelDisk> for AutoChannel {
    fn from(d: AutoChannelDisk) -> Self {
        Self {
            window_key: d.window_key,
            items: d.items.into_iter().map(Into::into).collect(),
            item_names: d.item_names,
            low_confidence_items: d.low_confidence_items.into_iter().map(Into::into).collect(),
            uncertain_items: d.uncertain_items.into_iter().map(Into::into).collect(),
            published: d
                .published
                .into_iter()
                .map(|p| AutoPublished {
                    id: p.id,
                    owner_token: p.owner_token,
                    star_code: p.star_code,
                    crop_name: p.crop_name,
                    price: p.price,
                    item_name: p.item_name,
                })
                .collect(),
            status: d.status,
            error: d.error,
        }
    }
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AggregatorAutoReport {
    pub schema_version: u32,
    pub updated_at: String,
    pub report_id: String,
    pub mode: String,
    pub identity: AutoIdentity,
    pub vegetable_price: AutoChannel,
    pub shop: AutoChannel,
    pub consumed_by_ui_report_id: Option<String>,
}
impl From<AggregatorAutoReportDisk> for AggregatorAutoReport {
    fn from(d: AggregatorAutoReportDisk) -> Self {
        Self {
            schema_version: d.schema_version,
            updated_at: d.updated_at,
            report_id: d.report_id,
            mode: d.mode,
            identity: AutoIdentity {
                star_code: d.identity.star_code,
                author_name: d.identity.author_name,
                author_uid: d.identity.author_uid,
            },
            vegetable_price: d.vegetable_price.into(),
            shop: d.shop.into(),
            consumed_by_ui_report_id: d.consumed_by_ui_report_id,
        }
    }
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AggregatorAutoReportAck {
    pub ok: bool,
    pub matched: bool,
}

pub fn valid_auto_report_id(id: &str) -> bool {
    (1..=64).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

pub(crate) fn auto_report_lock(root: &Path, timeout: Duration) -> Result<File, String> {
    let dir = root.join("config");
    std::fs::create_dir_all(&dir).map_err(|_| "Cannot create automatic report directory")?;
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(dir.join("aggregator_auto_report.lock"))
        .map_err(|_| "Cannot open automatic report lock")?;
    let deadline = Instant::now() + timeout;
    loop {
        match file.try_lock() {
            Ok(()) => return Ok(file),
            Err(TryLockError::WouldBlock) if Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(20))
            }
            Err(TryLockError::WouldBlock) => return Err("Automatic report lock timed out".into()),
            Err(TryLockError::Error(_)) => return Err("Automatic report lock failed".into()),
        }
    }
}
fn read_disk_unlocked(root: &Path) -> Result<Option<AggregatorAutoReportDisk>, String> {
    let file = match File::open(root.join("config/aggregator_auto_report.json")) {
        Ok(f) => f,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err("Cannot read automatic report".into()),
    };
    let mut bytes = Vec::new();
    file.take(AUTO_REPORT_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "Cannot read automatic report")?;
    if bytes.len() as u64 > AUTO_REPORT_BYTES {
        return Ok(None);
    }
    let report: AggregatorAutoReportDisk = match serde_json::from_slice(&bytes) {
        Ok(v) => v,
        Err(_) => return Ok(None),
    };
    if report.schema_version != 1 || !valid_auto_report_id(&report.report_id) {
        return Ok(None);
    }
    Ok(Some(report))
}
pub(crate) fn read_auto_report_disk(
    root: &Path,
) -> Result<Option<AggregatorAutoReportDisk>, String> {
    let _lock = auto_report_lock(root, LOCK_TIMEOUT)?;
    read_disk_unlocked(root)
}
pub(crate) fn ack_auto_report_disk(
    root: &Path,
    report_id: &str,
) -> Result<AggregatorAutoReportAck, String> {
    if !valid_auto_report_id(report_id) {
        return Err("Invalid automatic report ID".into());
    }
    let _lock = auto_report_lock(root, LOCK_TIMEOUT)?;
    let Some(mut report) = read_disk_unlocked(root)? else {
        return Ok(AggregatorAutoReportAck {
            ok: true,
            matched: false,
        });
    };
    if report.report_id != report_id {
        return Ok(AggregatorAutoReportAck {
            ok: true,
            matched: false,
        });
    }
    report.consumed_by_ui_report_id = Some(report_id.into());
    for item in report
        .vegetable_price
        .published
        .iter_mut()
        .chain(report.shop.published.iter_mut())
    {
        item.owner_token = None;
    }
    let bytes = serde_json::to_vec_pretty(&report)
        .map_err(|_| "Cannot encode automatic report acknowledgement")?;
    super::super::utils::write_atomic(&root.join("config/aggregator_auto_report.json"), bytes)
        .map_err(|_| "Cannot persist automatic report acknowledgement")?;
    Ok(AggregatorAutoReportAck {
        ok: true,
        matched: true,
    })
}
impl AggregatorState {
    pub async fn read_auto_report(
        &self,
        root: PathBuf,
    ) -> Result<Option<AggregatorAutoReport>, String> {
        let disk = tokio::task::spawn_blocking(move || read_auto_report_disk(&root))
            .await
            .map_err(|_| "Automatic report reader failed")??;
        // spawn_blocking has returned and dropped its file handle before taking any cache lock.
        if let Some(report) = &disk {
            if report.consumed_by_ui_report_id.as_deref() != Some(&report.report_id) {
                let mut endpoints = Vec::new();
                if !report.vegetable_price.published.is_empty() {
                    endpoints.extend([
                        AggregatorEndpoint::VegetablePrices,
                        AggregatorEndpoint::VegetableExport,
                    ]);
                }
                if !report.shop.published.is_empty() {
                    endpoints.push(AggregatorEndpoint::ShopItems);
                }
                if !endpoints.is_empty() {
                    self.clear_endpoints(&endpoints).await;
                }
            }
        }
        Ok(disk.map(Into::into))
    }
}
pub async fn ack_auto_report(
    root: PathBuf,
    report_id: String,
) -> Result<AggregatorAutoReportAck, String> {
    if !valid_auto_report_id(&report_id) {
        return Err("Invalid automatic report ID".into());
    }
    tokio::task::spawn_blocking(move || ack_auto_report_disk(&root, &report_id))
        .await
        .map_err(|_| "Automatic report acknowledgement failed")?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    use std::sync::atomic::{AtomicUsize, Ordering};
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    struct Home(PathBuf);
    impl Home {
        fn new() -> Self {
            let p = std::env::temp_dir().join(format!(
                "maapetit-auto-report-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            std::fs::create_dir_all(p.join("config")).unwrap();
            Self(p)
        }
        fn path(&self) -> PathBuf {
            self.0.join("config/aggregator_auto_report.json")
        }
        fn write(&self, value: &Value) {
            std::fs::write(self.path(), serde_json::to_vec(value).unwrap()).unwrap();
        }
    }
    impl Drop for Home {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    fn report() -> Value {
        json!({"schema_version":1,"updated_at":"synthetic","report_id":"fixture-v1","mode":"auto_publish",
            "identity":{"star_code":"SYNTHB02","author_name":"","author_uid":""},
            "vegetable_price":{"window_key":"2026-12-09#12","items":[{"crop_name":"百香果","price":0,"confidence":0.8,"trend":"flat"}],
                "low_confidence_items":[{"crop_name":"百香果","price":18,"raw_text":"synthetic","confidence":0.5}],
                "uncertain_items":[{"crop_name":"辣椒","price":18,"reason":"unconfirmed"}],
                "published":[{"id":"v1","crop_name":"小麦","price":18,"owner_token":"synthetic-owner-a","star_code":"SYNTHA01"}],"status":"partial","error":null},
            "shop":{"window_key":"2026-12-09","item_names":["旋律音响桌"],"published":[{"id":"s1","item_name":"旋律音响桌","owner_token":"synthetic-owner-b"}],"status":"published","error":null},
            "consumed_by_ui_report_id":null})
    }
    #[test]
    fn auto_report_disk_dto_all_fields_and_ack_preserve_attribution() {
        let h = Home::new();
        h.write(&report());
        let dto: AggregatorAutoReport = read_auto_report_disk(&h.0).unwrap().unwrap().into();
        let dto = serde_json::to_value(dto).unwrap();
        assert_eq!(
            dto["vegetablePrice"]["lowConfidenceItems"][0]["cropName"],
            "百香果"
        );
        assert_eq!(
            dto["vegetablePrice"]["uncertainItems"][0]["reason"],
            "unconfirmed"
        );
        assert_eq!(
            dto["vegetablePrice"]["published"][0]["ownerToken"],
            "synthetic-owner-a"
        );
        assert_eq!(
            dto["vegetablePrice"]["published"][0]["starCode"],
            "SYNTHA01"
        );
        assert!(dto["shop"]["published"][0]["starCode"].is_null());
        assert_eq!(dto["shop"]["windowKey"], "2026-12-09");
        let before = std::fs::read(h.path()).unwrap();
        assert!(!ack_auto_report_disk(&h.0, "old-v0").unwrap().matched);
        assert_eq!(before, std::fs::read(h.path()).unwrap());
        assert!(ack_auto_report_disk(&h.0, "fixture-v1").unwrap().matched);
        let disk: Value = serde_json::from_slice(&std::fs::read(h.path()).unwrap()).unwrap();
        assert_eq!(disk["consumed_by_ui_report_id"], "fixture-v1");
        for name in ["vegetable_price", "shop"] {
            assert!(disk[name]["published"][0]["owner_token"].is_null());
        }
        assert_eq!(
            disk["vegetable_price"]["published"][0]["star_code"],
            "SYNTHA01"
        );
        assert!(ack_auto_report_disk(&h.0, "fixture-v1").unwrap().matched);
    }
    #[test]
    fn auto_report_bounded_missing_corrupt_unknown_schema_io_and_failed_ack() {
        let h = Home::new();
        assert!(read_auto_report_disk(&h.0).unwrap().is_none());
        assert!(!ack_auto_report_disk(&h.0, "absent").unwrap().matched);
        for bytes in [b"{".to_vec(), vec![b' '; AUTO_REPORT_BYTES as usize + 1]] {
            std::fs::write(h.path(), bytes).unwrap();
            assert!(read_auto_report_disk(&h.0).unwrap().is_none());
        }
        let mut v = report();
        v["schema_version"] = json!(2);
        h.write(&v);
        assert!(read_auto_report_disk(&h.0).unwrap().is_none());
        h.write(&report());
        let mut exact = std::fs::read(h.path()).unwrap();
        exact.resize(AUTO_REPORT_BYTES as usize, b' ');
        std::fs::write(h.path(), exact).unwrap();
        assert!(read_auto_report_disk(&h.0).unwrap().is_some());
        h.write(&report());
        let before = std::fs::read(h.path()).unwrap();
        std::fs::create_dir(h.0.join("config/aggregator_auto_report.json.tmp")).unwrap();
        assert!(ack_auto_report_disk(&h.0, "fixture-v1").is_err());
        assert_eq!(before, std::fs::read(h.path()).unwrap());
        std::fs::remove_file(h.path()).unwrap();
        std::fs::create_dir(h.path()).unwrap();
        assert!(read_auto_report_disk(&h.0).is_err());
    }
    #[test]
    fn auto_report_lock_threads_timeout_and_fixed_file() {
        let h = Home::new();
        let lock = auto_report_lock(&h.0, Duration::from_secs(1)).unwrap();
        let root = h.0.clone();
        let blocked = std::thread::spawn(move || {
            auto_report_lock(&root, Duration::from_millis(100)).is_err()
        })
        .join()
        .unwrap();
        assert!(blocked);
        h.write(&report());
        drop(lock);
        assert!(auto_report_lock(&h.0, Duration::from_secs(1)).is_ok());
    }
    #[test]
    fn auto_report_lock_blocking_io_keeps_async_executor_alive_and_reports_timeout() {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let h = Home::new();
                h.write(&report());
                let lock = auto_report_lock(&h.0, Duration::from_secs(1)).unwrap();
                let root = h.0.clone();
                let state = AggregatorState::new(None).unwrap();
                let worker = tokio::spawn(async move { state.read_auto_report(root).await });
                let ticks = std::sync::Arc::new(AtomicUsize::new(0));
                let counter = ticks.clone();
                let heartbeat = tokio::spawn(async move {
                    loop {
                        tokio::time::sleep(Duration::from_millis(20)).await;
                        counter.fetch_add(1, Ordering::Relaxed);
                    }
                });
                let result = worker.await.unwrap();
                heartbeat.abort();
                let _ = heartbeat.await;
                assert_eq!(
                    result.err().as_deref(),
                    Some("Automatic report lock timed out")
                );
                assert!(
                    ticks.load(Ordering::Relaxed) > 1,
                    "the async executor must progress while blocking file IO waits"
                );
                drop(lock);
            });
    }
    #[cfg(windows)]
    #[test]
    fn auto_report_lock_windows_python_rust_both_directions_and_exit() {
        use std::io::{BufRead, BufReader, Write};
        use std::process::{Command, Stdio};
        let h = Home::new();
        let script = r#"import sys
from pathlib import Path
from aggregator_publisher import auto_report_lock, PublishError
root=Path(sys.argv[1])
with auto_report_lock(root):
 print('HELD',flush=True)
 sys.stdin.readline()
print('RELEASED',flush=True)
sys.stdin.readline()
try:
 with auto_report_lock(root,timeout=.15): print('UNEXPECTED',flush=True)
except PublishError: print('BLOCKED',flush=True)
sys.stdin.readline()
with auto_report_lock(root): print('REACQUIRED',flush=True)
"#;
        let mut child = Command::new("py")
            .args(["-3.11", "-u", "-c", script])
            .arg(&h.0)
            .env(
                "PYTHONPATH",
                Path::new(env!("CARGO_MANIFEST_DIR")).join("../../agent"),
            )
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let mut out = BufReader::new(child.stdout.take().unwrap());
        fn line(out: &mut impl BufRead) -> String {
            let mut s = String::new();
            out.read_line(&mut s).unwrap();
            s.trim().to_string()
        }
        assert_eq!(line(&mut out), "HELD");
        assert!(auto_report_lock(&h.0, Duration::from_millis(100)).is_err());
        // Obtain our lock only after Python has released and before its next attempt.
        // Python waits for a second barrier before trying the reverse direction.
        child
            .stdin
            .as_mut()
            .unwrap()
            .write_all(b"release\n")
            .unwrap();
        assert_eq!(line(&mut out), "RELEASED");
        let rust = auto_report_lock(&h.0, Duration::from_secs(1)).unwrap();
        child.stdin.as_mut().unwrap().write_all(b"check\n").unwrap();
        assert_eq!(line(&mut out), "BLOCKED");
        drop(rust);
        child.stdin.as_mut().unwrap().write_all(b"retry\n").unwrap();
        assert_eq!(line(&mut out), "REACQUIRED");
        assert!(child.wait().unwrap().success());
        assert!(auto_report_lock(&h.0, Duration::from_secs(1)).is_ok());
        println!("Windows Python byte 0 <-> Rust whole-file exclusion verified in both directions; exit released lock");
    }
    #[cfg(windows)]
    #[test]
    fn auto_report_lock_python_merge_and_rust_old_ack_interleaving() {
        use std::io::{BufRead, BufReader, Write};
        use std::process::{Command, Stdio};
        let h = Home::new();
        let script = r#"import json,sys
from pathlib import Path
from aggregator_publisher import Publisher
from glen_shop_vision import windows
p=Publisher(Path(sys.argv[1]))
w=windows()
def report(code,tag):
 c={'window_key':w['shop'],'item_names':[tag],'low_confidence_items':[],'uncertain_items':[],
    'published':[{'id':tag,'item_name':tag,'owner_token':'synthetic-owner','star_code':code}], 'status':'partial','error':None}
 return {'schema_version':1,'updated_at':'synthetic','report_id':'placeholder','mode':'auto_publish',
  'identity':{'star_code':code,'author_name':'','author_uid':''},'shop':c,
  'vegetable_price':{'window_key':w['vegetable_price'],'items':[],'low_confidence_items':[],'uncertain_items':[],'published':[],'status':'skipped','error':None},'consumed_by_ui_report_id':None}
a=p.save_report(report('SYNTHA01','post-a'));print(a['report_id'],flush=True)
sys.stdin.readline()
b=p.save_report(report('SYNTHB02','post-b'));print(b['report_id'],flush=True)
sys.stdin.readline()
"#;
        let mut child = Command::new("py")
            .args(["-3.11", "-u", "-c", script])
            .arg(&h.0)
            .env(
                "PYTHONPATH",
                Path::new(env!("CARGO_MANIFEST_DIR")).join("../../agent"),
            )
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut out = BufReader::new(child.stdout.take().unwrap());
        let mut a = String::new();
        out.read_line(&mut a).unwrap();
        let a = a.trim();
        assert_eq!(read_auto_report_disk(&h.0).unwrap().unwrap().report_id, a);
        child.stdin.as_mut().unwrap().write_all(b"merge\n").unwrap();
        let mut b = String::new();
        out.read_line(&mut b).unwrap();
        let b = b.trim();
        assert_ne!(a, b);
        assert!(!ack_auto_report_disk(&h.0, a).unwrap().matched);
        let report = read_auto_report_disk(&h.0).unwrap().unwrap();
        assert_eq!(report.identity.star_code, "SYNTHB02");
        assert_eq!(report.shop.item_names, vec!["post-b"]);
        assert_eq!(report.shop.published.len(), 2);
        assert_eq!(
            report.shop.published[0].star_code.as_deref(),
            Some("SYNTHA01")
        );
        assert!(ack_auto_report_disk(&h.0, b).unwrap().matched);
        assert!(read_auto_report_disk(&h.0)
            .unwrap()
            .unwrap()
            .shop
            .published
            .iter()
            .all(|p| p.owner_token.is_none()));
        child.stdin.as_mut().unwrap().write_all(b"done\n").unwrap();
        assert!(child.wait().unwrap().success());
        println!("Python A/B cross-account merge -> Rust old ack rejected -> matching ack cleared all credentials");
    }
}
