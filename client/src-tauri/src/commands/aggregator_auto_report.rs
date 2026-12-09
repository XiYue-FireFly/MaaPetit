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
fn standard_recovery_uuid(value: &str) -> bool {
    value.len() == 36
        && value.bytes().enumerate().all(|(index, byte)| {
            if matches!(index, 8 | 13 | 18 | 23) {
                byte == b'-'
            } else {
                byte.is_ascii_hexdigit()
            }
        })
}
fn recovery_text(value: &serde_json::Value, minimum: usize, maximum: usize) -> bool {
    value
        .as_str()
        .is_some_and(|text| (minimum..=maximum).contains(&text.chars().count()))
}
fn validate_recovery_journal(
    journal: &serde_json::Value,
) -> Result<AggregatorAutoReportDisk, String> {
    // Keep this transaction schema in sync with _validate_recovery_journal in
    // Python. All checks precede any acknowledgement or ledger/report write.
    let invalid = || "Invalid automatic report recovery".to_owned();
    let object = journal.as_object().ok_or_else(invalid)?;
    let required = [
        "schema_version",
        "report",
        "windows",
        "updates",
        "reservation_id",
    ];
    if object.len() != required.len()
        || !required.iter().all(|key| object.contains_key(*key))
        || journal["schema_version"].as_u64() != Some(1)
        || !journal["reservation_id"]
            .as_str()
            .is_some_and(standard_recovery_uuid)
    {
        return Err(invalid());
    }
    let windows = journal["windows"].as_object().ok_or_else(invalid)?;
    if windows.len() != 2
        || !["shop", "vegetable_price"].iter().all(|key| {
            windows
                .get(*key)
                .is_some_and(|value| recovery_text(value, 1, 64))
        })
    {
        return Err(invalid());
    }
    let updates = journal["updates"].as_object().ok_or_else(invalid)?;
    for (key, value) in updates {
        if !(1..=128).contains(&key.chars().count()) {
            return Err(invalid());
        }
        if value.is_null() {
            continue;
        }
        let entry = value.as_object().ok_or_else(invalid)?;
        if !["state", "channel", "window_key"]
            .iter()
            .all(|key| entry.contains_key(*key))
            || !entry.keys().all(|key| {
                matches!(
                    key.as_str(),
                    "state" | "channel" | "window_key" | "reservation_id" | "reason"
                )
            })
            || !matches!(
                value["state"].as_str(),
                Some("pending" | "uncertain" | "published")
            )
            || !matches!(value["channel"].as_str(), Some("shop" | "vegetable_price"))
            || !recovery_text(&value["window_key"], 1, 64)
            || entry
                .get("reservation_id")
                .is_some_and(|id| id != &journal["reservation_id"])
            || entry
                .get("reason")
                .is_some_and(|reason| reason.as_str() != Some("window_rollover"))
        {
            return Err(invalid());
        }
    }
    let snapshot: AggregatorAutoReportDisk =
        serde_json::from_value(journal["report"].clone()).map_err(|_| invalid())?;
    let report = &journal["report"];
    if !report.is_object() || !report["identity"].is_object() {
        return Err(invalid());
    }
    for name in ["shop", "vegetable_price"] {
        if !report[name].is_object() {
            return Err(invalid());
        }
        for key in [
            "items",
            "low_confidence_items",
            "uncertain_items",
            "published",
        ] {
            if report[name][key]
                .as_array()
                .is_some_and(|rows| rows.iter().any(|row| !row.is_object()))
            {
                return Err(invalid());
            }
        }
    }
    if snapshot.schema_version != 1 || !valid_auto_report_id(&snapshot.report_id) {
        return Err(invalid());
    }
    Ok(snapshot)
}
fn acknowledge_recovery_unlocked(
    root: &Path,
    report: &AggregatorAutoReportDisk,
) -> Result<(), String> {
    let path = root.join("config/aggregator_auto_report_recovery.json");
    let file = match File::open(&path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(_) => return Err("Cannot read automatic report recovery".into()),
    };
    let mut bytes = Vec::new();
    file.take(AUTO_REPORT_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "Cannot read automatic report recovery")?;
    if bytes.len() as u64 > AUTO_REPORT_BYTES {
        return Err("Automatic report recovery exceeds capacity".into());
    }
    // Preserve all non-sensitive transaction metadata verbatim. The journal
    // is private snake_case data, not the public camelCase report DTO.
    let mut journal: serde_json::Value =
        serde_json::from_slice(&bytes).map_err(|_| "Invalid automatic report recovery")?;
    let snapshot = validate_recovery_journal(&journal)?;
    let matching = snapshot.report_id == report.report_id;
    if matching {
        journal["report"]["consumed_by_ui_report_id"] =
            serde_json::Value::String(report.report_id.clone());
    }
    for (name, channel) in [
        ("shop", &report.shop),
        ("vegetable_price", &report.vegetable_price),
    ] {
        // Keep new, not-yet-merged credentials when ack consumes an older main
        // snapshot. IDs are scoped by channel to avoid cross-channel clashes.
        if let Some(items) = journal["report"][name]["published"].as_array_mut() {
            for item in items {
                if matching
                    || channel
                        .published
                        .iter()
                        .any(|post| item["id"].as_str() == Some(&post.id))
                {
                    item["owner_token"] = serde_json::Value::Null;
                }
            }
        }
    }
    let bytes = serde_json::to_vec_pretty(&journal)
        .map_err(|_| "Cannot encode automatic report recovery acknowledgement")?;
    if bytes.len() as u64 > AUTO_REPORT_BYTES {
        return Err("Automatic report recovery exceeds capacity".into());
    }
    super::super::utils::write_atomic(&path, bytes)
        .map_err(|_| "Cannot persist automatic report recovery acknowledgement".into())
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
    // Same lock, recovery first. If either atomic replacement fails the caller
    // gets an error and can safely retry; unrelated new journal IDs survive.
    acknowledge_recovery_unlocked(root, &report)?;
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
    fn journal(h: &Home, snapshot: Value) -> PathBuf {
        let path = h.0.join("config/aggregator_auto_report_recovery.json");
        std::fs::write(
            &path,
            serde_json::to_vec(&json!({"schema_version":1,
            "report":snapshot,"windows":{"shop":"2026-12-09","vegetable_price":"2026-12-09#12"},
            "updates":{"synthetic":{"state":"published","channel":"shop","window_key":"2026-12-09"}},
            "reservation_id":"00000000-0000-4000-8000-000000000001"}))
            .unwrap(),
        )
        .unwrap();
        path
    }
    #[test]
    fn auto_report_ack_scrubs_matching_recovery_before_main() {
        let h = Home::new();
        h.write(&report());
        let path = journal(&h, report());
        assert!(ack_auto_report_disk(&h.0, "fixture-v1").unwrap().matched);
        let recovery: Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
        assert_eq!(recovery["report"]["consumed_by_ui_report_id"], "fixture-v1");
        for name in ["shop", "vegetable_price"] {
            assert!(recovery["report"][name]["published"][0]["owner_token"].is_null());
        }
        assert_eq!(recovery["updates"]["synthetic"]["state"], "published");
        assert!(ack_auto_report_disk(&h.0, "fixture-v1").unwrap().matched);
    }
    #[test]
    fn auto_report_ack_r3_semantic_damage_preserves_both_files() {
        let h = Home::new();
        h.write(&report());
        let path = journal(&h, report());
        let base: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        let original_main = std::fs::read(h.path()).unwrap();
        let mut cases = Vec::new();
        for value in [
            json!("not-a-uuid"),
            json!("0".repeat(32)),
            json!("{00000000-0000-4000-8000-000000000001}"),
            json!(7),
            Value::Null,
        ] {
            let mut row = base.clone();
            row["reservation_id"] = value;
            cases.push(row);
        }
        for key in [
            "schema_version",
            "report",
            "windows",
            "updates",
            "reservation_id",
        ] {
            let mut row = base.clone();
            row.as_object_mut().unwrap().remove(key);
            cases.push(row);
        }
        let mut extra = base.clone();
        extra["extra"] = json!(true);
        cases.push(extra);
        for value in [json!(true), json!(1.0), json!("1"), json!(2)] {
            let mut row = base.clone();
            row["schema_version"] = value;
            cases.push(row);
        }
        for value in [
            Value::Null,
            json!([]),
            json!({}),
            json!({"shop":"x"}),
            json!({"shop":"x","vegetable_price":"y","extra":"z"}),
            json!({"shop":"","vegetable_price":"y"}),
            json!({"shop":"x".repeat(65),"vegetable_price":"y"}),
            json!({"shop":true,"vegetable_price":"y"}),
        ] {
            let mut row = base.clone();
            row["windows"] = value;
            cases.push(row);
        }
        let entry = json!({"state":"published","channel":"shop","window_key":"2026-12-09"});
        for value in [
            json!([]),
            Value::Null,
            json!({"":null}),
            json!({"x".repeat(129):null}),
            json!({"bad":false}),
            json!({"bad":[]}),
            json!({"bad":{}}),
        ] {
            let mut row = base.clone();
            row["updates"] = value;
            cases.push(row);
        }
        for (key, value) in [
            ("state", json!("invalid")),
            ("channel", json!("invalid")),
            ("window_key", json!("")),
            ("window_key", json!("x".repeat(65))),
            ("window_key", json!(1)),
            ("extra", json!(true)),
            ("reason", json!("invalid")),
            (
                "reservation_id",
                json!("00000000-0000-4000-8000-000000000002"),
            ),
        ] {
            let mut invalid = entry.clone();
            invalid[key] = value;
            let mut row = base.clone();
            row["updates"] = json!({"bad":invalid});
            cases.push(row);
        }
        let mut report_array = base.clone();
        report_array["report"] = json!([]);
        cases.push(report_array);
        let mut report_schema = base.clone();
        report_schema["report"]["schema_version"] = json!(true);
        cases.push(report_schema);
        let mut report_id = base.clone();
        report_id["report"]["report_id"] = json!("");
        cases.push(report_id);
        let mut identity = base.clone();
        identity["report"]["identity"]["star_code"] = json!(7);
        cases.push(identity);
        let mut channel = base.clone();
        channel["report"]["shop"]["published"] = json!("invalid");
        cases.push(channel);
        for row in &cases {
            std::fs::write(&path, serde_json::to_vec(&row).unwrap()).unwrap();
            let before = std::fs::read(&path).unwrap();
            assert!(
                ack_auto_report_disk(&h.0, "fixture-v1").is_err(),
                "accepted invalid recovery: {row}"
            );
            assert_eq!(original_main, std::fs::read(h.path()).unwrap());
            assert_eq!(before, std::fs::read(&path).unwrap());
        }
        // Feed identical serialized records to Python's production validator.
        // Include valid extrema so agreement cannot result from blanket denial.
        let invalid_count = cases.len();
        cases.push(base.clone());
        for uuid in [
            "ABCDEF12-ABCD-ABCD-ABCD-ABCDEF123456",
            "00000000-0000-0000-0000-000000000000",
        ] {
            let mut row = base.clone();
            row["reservation_id"] = json!(uuid);
            cases.push(row);
        }
        for outcome in ["pending", "uncertain", "published"] {
            let mut row = base.clone();
            row["updates"] = json!({"界".repeat(128):{"state":outcome,"channel":"vegetable_price",
                "window_key":"界".repeat(64),"reservation_id":base["reservation_id"],"reason":"window_rollover"},"delete":null});
            row["windows"] = json!({"shop":"x","vegetable_price":"界".repeat(64)});
            cases.push(row);
        }
        let expected: Vec<bool> = cases
            .iter()
            .map(|row| validate_recovery_journal(row).is_ok())
            .collect();
        assert!(expected[..invalid_count].iter().all(|valid| !valid));
        assert!(expected[invalid_count..].iter().all(|valid| *valid));
        use std::io::Write;
        use std::process::{Command, Stdio};
        let mut child = Command::new("py")
            .args([
                "-3.11",
                "-B",
                "-X",
                "utf8",
                "-c",
                r#"import json,sys
from aggregator_publisher import _validate_recovery_journal
def valid(value):
 try:_validate_recovery_journal(value);return True
 except (ValueError,TypeError,KeyError,AttributeError):return False
print(json.dumps([valid(row) for row in json.load(sys.stdin)]))
"#,
            ])
            .env(
                "PYTHONPATH",
                Path::new(env!("CARGO_MANIFEST_DIR")).join("../../agent"),
            )
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        child
            .stdin
            .take()
            .unwrap()
            .write_all(&serde_json::to_vec(&cases).unwrap())
            .unwrap();
        let output = child.wait_with_output().unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let python: Vec<bool> = serde_json::from_slice(&output.stdout).unwrap();
        assert_eq!(
            expected, python,
            "Rust and Python recovery journal validation drifted"
        );
        println!("Recovery journal validation parity: {} invalid and {} valid records agreed; invalid ack left both files byte-identical", invalid_count, cases.len() - invalid_count);
    }
    #[test]
    fn auto_report_ack_r4_raw_number_parity_before_any_write() {
        let reservation = "00000000-0000-4000-8000-000000000001";
        let ledger = json!({"schema_version":1,"client_token":"00000000-0000-4000-8000-000000000002",
            "entries":{"synthetic":{"state":"pending","channel":"shop","window_key":"2026-12-09",
                "reservation_id":reservation}},"reservations":{reservation:{"reserved_bytes":4096}}});
        let mut cases = Vec::new();
        // Use raw JSON: constructing a serde Value first cannot represent the
        // rejected numbers and would erase the parser boundary under test.
        for (number, valid) in [
            ("1".to_owned(), true),
            ("18446744073709551616".to_owned(), true),
            ("-9223372036854775809".to_owned(), true),
            (format!("1{}", "0".repeat(308)), true),
            (format!("-1{}", "0".repeat(308)), true),
            ("1.7976931348623157e308".to_owned(), true),
            ("5e-324".to_owned(), true),
            ("179769313486231560835325876058105298516207002341652166261661174625869553267292326574530099287946549246750631490335877017522087105926987962906277604735569213290190919152394180476217125334960946356387261286640198029037799514183602981511756283727771403830521483963923935633133642802139091669457927874464075218944".to_owned(), true),
            ("-179769313486231560835325876058105298516207002341652166261661174625869553267292326574530099287946549246750631490335877017522087105926987962906277604735569213290190919152394180476217125334960946356387261286640198029037799514183602981511756283727771403830521483963923935633133642802139091669457927874464075218944".to_owned(), true),
            (format!("1{}", "0".repeat(309)), false),
            (format!("-1{}", "0".repeat(309)), false),
            ("1e309".to_owned(), false),
            ("-1e309".to_owned(), false),
            ("179769313486231590772930519078902473361797697894230657273430081157732675805500963132708477322407536021120113879871393357658789768814416622492847430639474124377767893424865485276302219601246094119453082952085005768838150682342462881473913110540827237163350510684586298239947245938479716304835356329624224137215".to_owned(), false),
        ] {
            let h = Home::new();
            h.write(&report());
            let path = journal(&h, report());
            let ledger_path = h.0.join("config/aggregator_publish_state.json");
            std::fs::write(&ledger_path, serde_json::to_vec(&ledger).unwrap()).unwrap();
            let mut row: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
            row["report"]["synthetic_extension"] =
                json!({"nested":[true,null,{"value":"__NUMBER__"}]});
            let raw = serde_json::to_string(&row)
                .unwrap()
                .replace("\"__NUMBER__\"", &number);
            std::fs::write(&path, &raw).unwrap();
            let paths = [h.path(), path.clone(), ledger_path];
            let before: Vec<_> = paths.iter().map(|p| std::fs::read(p).unwrap()).collect();
            let result = ack_auto_report_disk(&h.0, "fixture-v1");
            if valid {
                assert!(result.unwrap().matched, "rejected {number}");
                let after: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
                let original: Value = serde_json::from_str(&raw).unwrap();
                assert_eq!(
                    after["report"]["synthetic_extension"],
                    original["report"]["synthetic_extension"]
                );
                assert_eq!(after["report"]["consumed_by_ui_report_id"], "fixture-v1");
                assert_eq!(before[2], std::fs::read(&paths[2]).unwrap());
            } else {
                assert_eq!(
                    result.err().as_deref(),
                    Some("Invalid automatic report recovery")
                );
                for (p, original) in paths.iter().zip(&before) {
                    assert_eq!(
                        *original,
                        std::fs::read(p).unwrap(),
                        "changed {p:?} for {number}"
                    );
                }
            }
            cases.push(json!({"raw":raw,"valid":valid}));
        }
        use std::io::Write;
        use std::process::{Command, Stdio};
        let mut child = Command::new("py").args(["-3.11", "-B", "-X", "utf8", "-c", r#"
import json,sys,tempfile
from pathlib import Path
from unittest.mock import patch
import aggregator_publisher as m
data=json.load(sys.stdin)
for row in data['cases']:
 with tempfile.TemporaryDirectory(prefix='maapetit-r4-number-') as home:
  p=m.Publisher(Path(home))
  m.write_json(p.report_path,data['main']);m.write_json(p.state_path,data['ledger'])
  p.recovery_path.write_bytes(row['raw'].encode('utf-8'))
  assert p._state()['reservations'] # A valid ledger must reach actual recovery.
  journal=json.loads(row['raw'])
  assert journal['report']['report_id']==data['main']['report_id']
  try:m._validate_recovery_journal(journal);accepted=True
  except (ValueError,OverflowError):accepted=False
  assert accepted==row['valid'], 'numeric validator parity drifted'
  paths=(p.report_path,p.recovery_path,p.state_path)
  before={path:path.read_bytes() for path in paths}
  with patch.object(m,'write_json',wraps=m.write_json) as writes:
   try:
    with m.auto_report_lock(p.root):p._recover()
   except m.PublishError:
    assert not row['valid'];writes.assert_not_called()
    assert before=={path:path.read_bytes() for path in paths}
   else:
    assert row['valid'] and writes.call_count==2
    assert not p.recovery_path.exists() and p.report_path.read_bytes()==before[p.report_path]
    state=p._state()
    assert state['entries']['synthetic']['state']=='published' and not state['reservations']
accepted = sum(case['valid'] for case in data['cases'])
print(f"Raw JSON numeric parity: {accepted} accepted / {len(data['cases'])-accepted} rejected")
"#])
            .env("PYTHONPATH", Path::new(env!("CARGO_MANIFEST_DIR")).join("../../agent"))
            .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
        child
            .stdin
            .take()
            .unwrap()
            .write_all(
                &serde_json::to_vec(&json!({
            "main":report(),"ledger":ledger,"cases":cases}))
                .unwrap(),
            )
            .unwrap();
        let output = child.wait_with_output().unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        println!("{}", String::from_utf8_lossy(&output.stdout));
    }
    #[test]
    fn auto_report_ack_old_main_preserves_new_recovery_credentials() {
        let h = Home::new();
        h.write(&report());
        let mut newer = report();
        newer["report_id"] = json!("fixture-v2");
        newer["shop"]["published"]
            .as_array_mut()
            .unwrap()
            .push(json!({"id":"s2","owner_token":"synthetic-new"}));
        let path = journal(&h, newer);
        let before = std::fs::read(&path).unwrap();
        assert!(!ack_auto_report_disk(&h.0, "wrong-id").unwrap().matched);
        assert_eq!(before, std::fs::read(&path).unwrap());
        assert!(ack_auto_report_disk(&h.0, "fixture-v1").unwrap().matched);
        let recovery: Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
        assert!(recovery["report"]["consumed_by_ui_report_id"].is_null());
        assert!(recovery["report"]["shop"]["published"][0]["owner_token"].is_null());
        assert!(recovery["report"]["vegetable_price"]["published"][0]["owner_token"].is_null());
        assert_eq!(
            recovery["report"]["shop"]["published"][1]["owner_token"],
            "synthetic-new"
        );
    }
    #[test]
    fn auto_report_ack_recovery_corrupt_oversize_or_write_failure_is_explicit() {
        let h = Home::new();
        h.write(&report());
        let path = journal(&h, report());
        let original = std::fs::read(h.path()).unwrap();
        for bytes in [b"{".to_vec(), vec![b' '; AUTO_REPORT_BYTES as usize + 1]] {
            std::fs::write(&path, bytes).unwrap();
            assert!(ack_auto_report_disk(&h.0, "fixture-v1").is_err());
            assert_eq!(original, std::fs::read(h.path()).unwrap());
        }
        journal(&h, report());
        let original_journal = std::fs::read(&path).unwrap();
        std::fs::create_dir(path.with_file_name("aggregator_auto_report_recovery.json.tmp"))
            .unwrap();
        assert!(ack_auto_report_disk(&h.0, "fixture-v1").is_err());
        assert_eq!(original_journal, std::fs::read(path).unwrap());
        assert_eq!(original, std::fs::read(h.path()).unwrap());
    }
    #[test]
    fn auto_report_ack_missing_main_does_not_touch_recovery() {
        let h = Home::new();
        let path = journal(&h, report());
        let before = std::fs::read(&path).unwrap();
        assert!(!ack_auto_report_disk(&h.0, "fixture-v1").unwrap().matched);
        assert_eq!(before, std::fs::read(path).unwrap());
    }
    #[test]
    fn auto_report_ack_recovery_first_main_replace_failure_is_retryable() {
        let h = Home::new();
        h.write(&report());
        let path = journal(&h, report());
        let before = std::fs::read(h.path()).unwrap();
        let blocked = h.path().with_file_name("aggregator_auto_report.json.tmp");
        std::fs::create_dir(&blocked).unwrap();
        assert!(ack_auto_report_disk(&h.0, "fixture-v1").is_err());
        assert_eq!(before, std::fs::read(h.path()).unwrap());
        let journal: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(journal["report"]["consumed_by_ui_report_id"], "fixture-v1");
        assert!(journal["report"]["shop"]["published"][0]["owner_token"].is_null());
        std::fs::remove_dir(blocked).unwrap();
        assert!(ack_auto_report_disk(&h.0, "fixture-v1").unwrap().matched);
        let once = std::fs::read(h.path()).unwrap();
        assert!(ack_auto_report_disk(&h.0, "fixture-v1").unwrap().matched);
        assert_eq!(once, std::fs::read(h.path()).unwrap());
        assert!(read_auto_report_disk(&h.0)
            .unwrap()
            .unwrap()
            .shop
            .published
            .iter()
            .all(|p| p.owner_token.is_none()));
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
    fn auto_report_lock_recovery_ack_restart_consumption_and_new_journal_interleaving() {
        use std::process::Command;
        let h = Home::new();
        let python = |operation: &str| {
            let script = r#"import json,sys
from pathlib import Path
from datetime import datetime
from unittest.mock import patch
from aggregator_publisher import Publisher, PublishError, auto_report_lock
from glen_shop_vision import CST,load_catalog
p=Publisher(Path(sys.argv[1]));op=sys.argv[2]
ident=dict(star_code='SYNTHA01',author_name='',author_uid='')
names=list(load_catalog())[:2]
if op.startswith('seed'):
 calls=[];original=__import__('aggregator_publisher').write_json
 p._post=lambda *_:calls.append(1) or dict(id=op,ownerToken='synthetic-owner')
 def write(path,value):
  if path==p.state_path and calls:raise PermissionError('synthetic ledger failure')
  return original(path,value)
 with patch('aggregator_publisher.write_json',side_effect=write):
  try:p.publish(ident,shop=[dict(raw_text=names[0 if op=='seed-first' else 1],confidence=.95)])
  except PublishError:pass
  else:raise AssertionError('expected ledger failure')
 main=json.loads(p.report_path.read_bytes());journal=json.loads(p.recovery_path.read_bytes())
 assert main['report_id']==journal['report']['report_id']
 print(main['report_id'])
elif op=='recover-delete-blocked':
 before=p.report_path.read_bytes();unlink=Path.unlink
 def blocked(path,*a,**kw):
  if path==p.recovery_path:raise PermissionError('synthetic deletion failure')
  return unlink(path,*a,**kw)
 with patch.object(Path,'unlink',blocked):
  try:
   with auto_report_lock(p.root):p._recover()
  except PermissionError:pass
  else:raise AssertionError('delete failure not surfaced')
 assert p.report_path.read_bytes()==before and p.recovery_path.exists()
 print('delete-blocked')
elif op=='recover-consumed':
 before=p.report_path.read_bytes()
 with auto_report_lock(p.root):p._recover();p._recover()
 assert before==p.report_path.read_bytes() and not p.recovery_path.exists()
 assert all(e['state']=='published' for e in p._state()['entries'].values())
 p._post=lambda *_:(_ for _ in ()).throw(AssertionError('duplicate POST'))
 p.publish(ident,shop=[dict(raw_text=names[0],confidence=.95)])
 assert not any(x.get('owner_token') for x in json.loads(p.report_path.read_bytes())['shop']['published'])
 print('consumed-not-revived')
elif op=='new-journal':
 main=json.loads(p.report_path.read_bytes())
 old_id=main['report_id'];new=dict(main);new=json.loads(json.dumps(main))
 new['report_id']='new-private-journal';new['consumed_by_ui_report_id']=None
 new['shop']['published'].append(dict(id='new-only',owner_token='synthetic-new',star_code='SYNTHA01',item_name=names[1]))
 journal=dict(schema_version=1,report=new,windows={'shop':new['shop']['window_key'],'vegetable_price':new['vegetable_price']['window_key']},updates={},reservation_id='00000000-0000-4000-8000-000000000001')
 from file_io import write_json
 write_json(p.recovery_path,journal)
 print(old_id)
elif op=='recover-new':
 with auto_report_lock(p.root):p._recover();p._recover()
 main=json.loads(p.report_path.read_bytes())
 assert main['report_id']=='new-private-journal'
 assert [x['id'] for x in main['shop']['published']]==['new-only']
 assert main['shop']['published'][0]['owner_token']=='synthetic-new'
 print(main['report_id'])
else:raise AssertionError(op)
"#;
            let output = Command::new("py")
                .args(["-3.11", "-B", "-X", "utf8", "-c", script])
                .arg(&h.0)
                .arg(operation)
                .env(
                    "PYTHONPATH",
                    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../agent"),
                )
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
            String::from_utf8(output.stdout).unwrap().trim().to_owned()
        };
        let first = python("seed-first");
        assert!(ack_auto_report_disk(&h.0, &first).unwrap().matched);
        let recovery: Value = serde_json::from_slice(
            &std::fs::read(h.0.join("config/aggregator_auto_report_recovery.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(recovery["report"]["consumed_by_ui_report_id"], first);
        assert!(recovery["report"]["shop"]["published"][0]["owner_token"].is_null());
        assert_eq!(python("recover-delete-blocked"), "delete-blocked");
        assert!(ack_auto_report_disk(&h.0, &first).unwrap().matched);
        assert_eq!(python("recover-consumed"), "consumed-not-revived");
        // A fresh producer and then a newer uncommitted recovery snapshot:
        // old ack must not destroy its new-only token.
        let second = python("seed-second");
        assert_eq!(python("new-journal"), second);
        assert!(ack_auto_report_disk(&h.0, &second).unwrap().matched);
        let recovery: Value = serde_json::from_slice(
            &std::fs::read(h.0.join("config/aggregator_auto_report_recovery.json")).unwrap(),
        )
        .unwrap();
        assert!(recovery["report"]["shop"]["published"][0]["owner_token"].is_null());
        assert_eq!(
            recovery["report"]["shop"]["published"][1]["owner_token"],
            "synthetic-new"
        );
        let newer = python("recover-new");
        assert!(ack_auto_report_disk(&h.0, &newer).unwrap().matched);
        assert!(read_auto_report_disk(&h.0)
            .unwrap()
            .unwrap()
            .shop
            .published
            .iter()
            .all(|p| p.owner_token.is_none()));
        println!("Real Python restart -> Rust ack scrubbed both copies -> Python recovery kept consumption; old ack preserved new-only recovery credential -> recovered and consumed once");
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
