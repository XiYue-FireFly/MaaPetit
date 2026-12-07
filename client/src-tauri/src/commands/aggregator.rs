//! Read-only aggregation. IPC and HTTP share this process-local cache host.
use chrono::{DateTime, Utc};
use futures_util::future::{BoxFuture, FutureExt, Shared};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashMap, VecDeque},
    path::PathBuf,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    },
    time::Duration,
};
use tokio::sync::Mutex;

const ORIGIN: &str = "https://xbgd.sanha2333.cn";
const CAPACITY: usize = 120;
const COOLDOWN: i64 = 8_000;

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AggregatorEndpoint {
    ShopItems,
    ShopHot,
    VegetablePreset,
    VegetablePrices,
    FeaturedFlowers,
    ConsignmentItems,
    WantedItems,
}
impl Default for AggregatorEndpoint {
    fn default() -> Self {
        Self::ShopItems
    }
}
impl AggregatorEndpoint {
    fn name(self) -> &'static str {
        match self {
            Self::ShopItems => "shop_items",
            Self::ShopHot => "shop_hot",
            Self::VegetablePreset => "vegetable_preset",
            Self::VegetablePrices => "vegetable_prices",
            Self::FeaturedFlowers => "featured_flowers",
            Self::ConsignmentItems => "consignment_items",
            Self::WantedItems => "wanted_items",
        }
    }
    fn path(self) -> &'static str {
        match self {
            Self::ShopItems => "/api/shop/shop/items",
            Self::ShopHot => "/api/shop/shop/items/hot",
            Self::VegetablePreset => "/api/admin/vegetable-preset/public",
            Self::VegetablePrices => "/api/tickets",
            Self::FeaturedFlowers => "/api/featured-flowers",
            Self::ConsignmentItems => "/api/shop/consignment/items",
            Self::WantedItems => "/api/shop/wanted/items",
        }
    }
    fn parse(s: &str) -> Result<Self, AggregatorError> {
        serde_json::from_value(json!(s)).map_err(|_| AggregatorError::invalid("Unknown endpoint"))
    }
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AggregatorFetchRequest {
    pub endpoint: AggregatorEndpoint,
    pub page: Option<i64>,
    pub limit: Option<i64>,
    pub search: Option<String>,
    pub crop: Option<String>,
    pub flower: Option<String>,
    pub sort: Option<String>,
    pub order: Option<String>,
    pub habitat: Option<bool>,
    pub cursor: Option<String>,
    pub days: Option<i64>,
    pub force_refresh: Option<bool>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AggregatorFetchResponse {
    pub endpoint: AggregatorEndpoint,
    pub cache_key: String,
    pub source: String,
    pub stale: bool,
    pub degraded_reason: Option<String>,
    pub fetched_at: i64,
    pub expires_at: i64,
    pub cooldown_until: i64,
    pub etag: Option<String>,
    pub upstream_status: Option<u16>,
    pub window_key: String,
    pub data: Value,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AggregatorCacheStatus {
    memory_entries: usize,
    disk_entries: usize,
    in_flight_requests: usize,
    backoff_until: Option<i64>,
    total_upstream_requests: u64,
    total_cache_hits: u64,
    total_not_modified_hits: u64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AggregatorError {
    pub code: String,
    pub message: String,
    pub retry_after_ms: i64,
    #[serde(skip)]
    pub status: u16,
}
impl AggregatorError {
    fn invalid(message: &str) -> Self {
        Self {
            code: "INVALID_REQUEST".into(),
            message: message.into(),
            retry_after_ms: 0,
            status: 400,
        }
    }
    fn upstream(status: u16, retry: i64) -> Self {
        Self {
            code: if status == 429 {
                "RATE_LIMITED"
            } else {
                "UPSTREAM_UNAVAILABLE"
            }
            .into(),
            message: format!("Aggregator upstream unavailable ({status})"),
            retry_after_ms: retry,
            status: if status == 429 { 429 } else { 502 },
        }
    }
}

struct Normalized {
    endpoint: AggregatorEndpoint,
    query: BTreeMap<String, String>,
    key: String,
    page: usize,
    limit: usize,
    habitat: bool,
    ttl: i64,
}
fn bounded_text(s: &Option<String>, max: usize) -> String {
    s.as_deref()
        .unwrap_or("")
        .trim()
        .chars()
        .take(max)
        .collect()
}
fn normalize(r: &AggregatorFetchRequest) -> Result<Normalized, AggregatorError> {
    let e = r.endpoint;
    let page = r.page.unwrap_or(1).clamp(1, 1000) as usize;
    let limit = r
        .limit
        .unwrap_or(match e {
            AggregatorEndpoint::ShopHot => 10,
            AggregatorEndpoint::VegetablePrices | AggregatorEndpoint::FeaturedFlowers => 30,
            _ => 24,
        })
        .clamp(
            1,
            if e == AggregatorEndpoint::ShopHot {
                20
            } else {
                50
            },
        ) as usize;
    let habitat = e == AggregatorEndpoint::ShopItems && r.habitat == Some(true);
    let mut q = BTreeMap::new();
    if !matches!(
        e,
        AggregatorEndpoint::VegetablePreset | AggregatorEndpoint::ShopHot
    ) {
        q.insert(
            "page".into(),
            if habitat {
                "1".into()
            } else {
                page.to_string()
            },
        );
        q.insert(
            "limit".into(),
            if habitat {
                "50".into()
            } else {
                limit.to_string()
            },
        );
    }
    let mut text = |name: &str, v: &Option<String>, max| {
        let s = bounded_text(v, max);
        if !s.is_empty() {
            q.insert(name.into(), s);
        }
    };
    match e {
        AggregatorEndpoint::ShopItems | AggregatorEndpoint::WantedItems => {
            text("search", &r.search, 64)
        }
        AggregatorEndpoint::ConsignmentItems => {
            text("search", &r.search, 64);
            text("cursor", &r.cursor, 128);
        }
        AggregatorEndpoint::FeaturedFlowers => text("flower", &r.flower, 32),
        AggregatorEndpoint::VegetablePrices => text("crop", &r.crop, 32),
        _ => {}
    }
    if habitat {
        q.insert("habitat".into(), "1".into());
    }
    if e == AggregatorEndpoint::ShopHot {
        q.insert("days".into(), r.days.unwrap_or(7).clamp(1, 30).to_string());
        q.insert("limit".into(), limit.to_string());
    }
    if e == AggregatorEndpoint::VegetablePrices {
        let sort = r.sort.as_deref().unwrap_or("price");
        let order = r.order.as_deref().unwrap_or("desc");
        if !["price", "created_at"].contains(&sort) || !["desc", "asc"].contains(&order) {
            return Err(AggregatorError::invalid("Invalid sort/order"));
        }
        q.insert("type".into(), "vegetable_price".into());
        q.insert("sort".into(), sort.into());
        q.insert("order".into(), order.into());
    }
    let ttl = match e {
        AggregatorEndpoint::VegetablePreset => 600_000,
        AggregatorEndpoint::ShopHot => 300_000,
        AggregatorEndpoint::FeaturedFlowers => 180_000,
        AggregatorEndpoint::ShopItems if habitat => 180_000,
        _ => 60_000,
    };
    let key = format!(
        "{}:{}",
        e.name(),
        serde_json::to_string(&q).map_err(|_| AggregatorError::invalid("Invalid query"))?
    );
    Ok(Normalized {
        endpoint: e,
        query: q,
        key,
        page,
        limit,
        habitat,
        ttl,
    })
}

fn now_ms() -> i64 {
    Utc::now().timestamp_millis()
}
fn window_key(e: AggregatorEndpoint, now: i64) -> String {
    // Represent UTC+8 as a shifted UTC instant, avoiding the machine's timezone.
    let shifted = now + 8 * 3_600_000;
    let hour = (shifted.rem_euclid(86_400_000) / 3_600_000) as u32;
    let day =
        DateTime::<Utc>::from_timestamp_millis(shifted - if hour < 6 { 86_400_000 } else { 0 })
            .map(|d| d.format("%Y-%m-%d").to_string())
            .unwrap_or_default();
    match e {
        AggregatorEndpoint::ShopItems | AggregatorEndpoint::ConsignmentItems => day,
        AggregatorEndpoint::VegetablePrices | AggregatorEndpoint::VegetablePreset => format!(
            "{day}#{}",
            if (6..12).contains(&hour) {
                "morning"
            } else if (12..20).contains(&hour) {
                "midday"
            } else {
                "evening"
            }
        ),
        _ => String::new(),
    }
}

fn sanitize(value: &mut Value) {
    match value {
        Value::Object(map) => {
            map.retain(|k, _| {
                let k = k.to_ascii_lowercase();
                k != "owner_token" && !k.ends_with("_token")
            });
            if let Some(p) = map.get_mut("pagination").and_then(Value::as_object_mut) {
                let total = p
                    .get("total")
                    .and_then(|v| {
                        v.as_f64()
                            .or_else(|| v.as_str().and_then(|s| s.parse().ok()))
                    })
                    .filter(|n| n.is_finite() && *n >= 0.0)
                    .unwrap_or(0.0);
                p.insert(
                    "total".into(),
                    json!(total.min(9_007_199_254_740_991.0) as u64),
                );
            }
            for v in map.values_mut() {
                sanitize(v);
            }
        }
        Value::Array(a) => {
            for v in a {
                sanitize(v);
            }
        }
        _ => {}
    }
}
fn normalize_body(e: AggregatorEndpoint, mut body: Value) -> Result<Value, AggregatorError> {
    if body.get("success").and_then(Value::as_bool) == Some(false) {
        return Err(AggregatorError::upstream(502, 15_000));
    }
    sanitize(&mut body);
    if e == AggregatorEndpoint::VegetablePreset {
        let crops = body
            .get("data")
            .filter(|v| v.is_array())
            .cloned()
            .or_else(|| body.pointer("/data/crops").cloned())
            .unwrap_or_else(|| json!([]));
        return Ok(
            json!({"crops":crops,"locked":body.get("locked").or_else(||body.pointer("/data/locked")).and_then(Value::as_bool).unwrap_or(false)}),
        );
    }
    let mut data = body.get("data").cloned().unwrap_or(body);
    if e == AggregatorEndpoint::VegetablePrices {
        if let Some(m) = data.as_object_mut() {
            if !m.contains_key("items") {
                if let Some(t) = m.get("tickets").cloned() {
                    m.insert("items".into(), t);
                }
            }
            m.remove("tickets");
        }
    }
    Ok(data)
}
fn present(mut response: AggregatorFetchResponse, n: &Normalized) -> AggregatorFetchResponse {
    if n.habitat {
        if let Some(items) = response.data.get("items").and_then(Value::as_array) {
            let total = items.len();
            let start = (n.page - 1) * n.limit;
            let slice: Vec<_> = items.iter().skip(start).take(n.limit).cloned().collect();
            response.data["items"] = json!(slice);
            response.data["pagination"] = json!({"page":n.page,"limit":n.limit,"total":total,"totalPages":total.div_ceil(n.limit)});
        }
    }
    response
}

#[derive(Clone, Deserialize, Serialize)]
struct CacheEntry {
    response: AggregatorFetchResponse,
    #[serde(skip)]
    disk: bool,
}
type Flight = Shared<BoxFuture<'static, Result<AggregatorFetchResponse, AggregatorError>>>;
#[derive(Default)]
struct Inner {
    entries: HashMap<String, CacheEntry>,
    lru: VecDeque<String>,
    flights: HashMap<String, (u64, Flight)>,
    sequence: u64,
    generation: u64,
    endpoint_generations: HashMap<&'static str, u64>,
    failures: u32,
    backoff_until: i64,
    backoff_status: u16,
    total_upstream_requests: u64,
    total_cache_hits: u64,
    total_not_modified_hits: u64,
}
pub struct AggregatorState {
    client: reqwest::Client,
    directory: Option<PathBuf>,
    inner: Mutex<Inner>,
    active: AtomicUsize,
    #[cfg(test)]
    origin: String,
    #[cfg(test)]
    clock: std::sync::atomic::AtomicI64,
}
impl AggregatorState {
    pub fn new(directory: Option<PathBuf>) -> Result<Self, String> {
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(20))
            .connect_timeout(Duration::from_secs(8))
            .build()
            .map_err(|e| e.to_string())?;
        let mut inner = Inner::default();
        if let Some(dir) = &directory {
            // Bounded, sanitized snapshots are cache only; corrupt files are ignored.
            if let Ok(bytes) = std::fs::read(dir.join("snapshot.json")) {
                if let Ok(entries) = serde_json::from_slice::<Vec<CacheEntry>>(&bytes) {
                    for mut entry in entries.into_iter().rev().take(CAPACITY).rev() {
                        sanitize(&mut entry.response.data);
                        entry.disk = true;
                        let key = entry.response.cache_key.clone();
                        inner.lru.retain(|k| k != &key);
                        inner.lru.push_back(key.clone());
                        inner.entries.insert(key, entry);
                    }
                }
            }
        }
        Ok(Self {
            client,
            directory,
            inner: Mutex::new(inner),
            active: AtomicUsize::new(0),
            #[cfg(test)]
            origin: ORIGIN.into(),
            #[cfg(test)]
            clock: std::sync::atomic::AtomicI64::new(0),
        })
    }
    fn now(&self) -> i64 {
        #[cfg(test)]
        {
            let n = self.clock.load(Ordering::Relaxed);
            if n != 0 {
                return n;
            }
        }
        now_ms()
    }
    fn origin(&self) -> &str {
        #[cfg(test)]
        {
            &self.origin
        }
        #[cfg(not(test))]
        {
            ORIGIN
        }
    }
    fn persist(&self, inner: &Inner) {
        if let Some(dir) = &self.directory {
            let result = (|| -> Result<(), Box<dyn std::error::Error>> {
                std::fs::create_dir_all(dir)?;
                let entries: Vec<_> = inner
                    .lru
                    .iter()
                    .filter_map(|k| inner.entries.get(k))
                    .collect();
                let bytes = serde_json::to_vec(&entries)?;
                std::fs::write(dir.join("snapshot.tmp"), bytes)?;
                std::fs::rename(dir.join("snapshot.tmp"), dir.join("snapshot.json"))?;
                Ok(())
            })();
            if result.is_err() {
                log::warn!("Aggregator cache snapshot unavailable; using memory cache");
            }
        }
    }
    pub async fn status(&self) -> AggregatorCacheStatus {
        let i = self.inner.lock().await;
        let disk_entries = self
            .directory
            .as_ref()
            .and_then(|d| std::fs::read(d.join("snapshot.json")).ok())
            .and_then(|b| serde_json::from_slice::<Vec<CacheEntry>>(&b).ok())
            .map(|v| v.len())
            .unwrap_or(0);
        AggregatorCacheStatus {
            memory_entries: i.entries.len(),
            disk_entries,
            in_flight_requests: self.active.load(Ordering::Relaxed),
            backoff_until: if i.backoff_until > self.now() {
                Some(i.backoff_until)
            } else {
                None
            },
            total_upstream_requests: i.total_upstream_requests,
            total_cache_hits: i.total_cache_hits,
            total_not_modified_hits: i.total_not_modified_hits,
        }
    }
    pub async fn clear(
        &self,
        endpoint: Option<String>,
    ) -> Result<AggregatorCacheStatus, AggregatorError> {
        let e = endpoint
            .as_deref()
            .map(AggregatorEndpoint::parse)
            .transpose()?;
        let mut i = self.inner.lock().await;
        // In-flight responses cannot resurrect the cleared endpoint; unrelated
        // endpoints may still commit their results.
        if let Some(endpoint) = e {
            *i.endpoint_generations.entry(endpoint.name()).or_default() += 1;
        } else {
            i.generation += 1;
        }
        i.entries
            .retain(|_, v| e.is_some_and(|e| v.response.endpoint != e));
        let keys: Vec<_> = i.entries.keys().cloned().collect();
        i.lru.retain(|k| keys.contains(k));
        self.persist(&i);
        drop(i);
        Ok(self.status().await)
    }
    pub async fn fetch(
        self: &Arc<Self>,
        request: AggregatorFetchRequest,
    ) -> Result<AggregatorFetchResponse, AggregatorError> {
        let n = normalize(&request)?;
        let now = self.now();
        let mut i = self.inner.lock().await;
        let cached = i.entries.get(&n.key).cloned();
        if i.backoff_until > now {
            i.total_cache_hits += u64::from(cached.is_some());
            return fallback(
                cached,
                AggregatorError::upstream(i.backoff_status, i.backoff_until - now),
            )
            .map(|r| present(r, &n));
        }
        if let Some(ref c) = cached {
            let same_window = c.response.window_key == window_key(n.endpoint, now);
            // Invalidate across windows while preserving the hard 8-second minimum
            // between upstream requests. The old window is explicitly stale.
            if !same_window && now < c.response.cooldown_until {
                i.total_cache_hits += 1;
                let mut r = c.response.clone();
                r.source = "stale_fallback".into();
                r.stale = true;
                r.expires_at = r.expires_at.min(now);
                r.degraded_reason = Some("Server window changed; refresh cooldown".into());
                return Ok(present(r, &n));
            }
            if same_window
                && ((request.force_refresh != Some(true) && now < c.response.expires_at)
                    || now < c.response.cooldown_until)
            {
                i.total_cache_hits += 1;
                i.lru.retain(|k| k != &n.key);
                i.lru.push_back(n.key.clone());
                let mut r = c.response.clone();
                r.source = if c.disk { "disk_cache" } else { "memory_cache" }.into();
                r.stale = now >= r.expires_at;
                return Ok(present(r, &n));
            }
        }
        let flight = if let Some((_, f)) = i.flights.get(&n.key) {
            f.clone()
        } else {
            i.sequence += 1;
            let id = i.sequence;
            let generation = (
                i.generation,
                i.endpoint_generations
                    .get(n.endpoint.name())
                    .copied()
                    .unwrap_or(0),
            );
            let host = self.clone();
            let req = request.clone();
            let key = n.key.clone();
            let (sender, receiver) = tokio::sync::oneshot::channel();
            // The host finishes even if every IPC/HTTP caller disconnects. The stored
            // receiver does not own an Arc back to the host, so cancellation cannot
            // leave a reference cycle or a permanently counted in-flight request.
            tokio::spawn(async move {
                let result = host.perform(req, cached, generation).await;
                let mut inner = host.inner.lock().await;
                if inner
                    .flights
                    .get(&key)
                    .is_some_and(|(current, _)| *current == id)
                {
                    inner.flights.remove(&key);
                }
                let _ = sender.send(result);
            });
            let flight = async move {
                receiver
                    .await
                    .unwrap_or_else(|_| Err(AggregatorError::upstream(503, 15_000)))
            }
            .boxed()
            .shared();
            i.flights.insert(n.key.clone(), (id, flight.clone()));
            flight
        };
        drop(i);
        let result = flight.await;
        result.map(|r| present(r, &n))
    }
    async fn perform(
        &self,
        request: AggregatorFetchRequest,
        cached: Option<CacheEntry>,
        generation: (u64, u64),
    ) -> Result<AggregatorFetchResponse, AggregatorError> {
        let n = normalize(&request)?;
        self.active.fetch_add(1, Ordering::Relaxed);
        {
            self.inner.lock().await.total_upstream_requests += 1;
        }
        let mut req = self
            .client
            .get(format!("{}{}", self.origin(), n.endpoint.path()))
            .query(&n.query);
        // ETag is only valid for the exact normalized query, across time windows too.
        if let Some(etag) = cached.as_ref().and_then(|c| c.response.etag.as_ref()) {
            req = req.header(reqwest::header::IF_NONE_MATCH, etag);
        }
        let result = self.read_response(req, cached.as_ref(), &n).await;
        self.active.fetch_sub(1, Ordering::Relaxed);
        let mut i = self.inner.lock().await;
        match result {
            Ok(r) => {
                i.failures = 0;
                i.backoff_until = 0;
                if r.source == "network_304" {
                    i.total_not_modified_hits += 1;
                }
                if (
                    i.generation,
                    i.endpoint_generations
                        .get(n.endpoint.name())
                        .copied()
                        .unwrap_or(0),
                ) == generation
                {
                    i.lru.retain(|k| k != &n.key);
                    i.lru.push_back(n.key.clone());
                    i.entries.insert(
                        n.key.clone(),
                        CacheEntry {
                            response: r.clone(),
                            disk: false,
                        },
                    );
                    while i.entries.len() > CAPACITY {
                        if let Some(k) = i.lru.pop_front() {
                            i.entries.remove(&k);
                        }
                    }
                    self.persist(&i);
                }
                Ok(r)
            }
            Err(mut e) => {
                if e.status == 429 || e.status >= 500 {
                    let delay = e
                        .retry_after_ms
                        .max(15_000_i64 * (1_i64 << i.failures.min(3)));
                    i.failures = (i.failures + 1).min(4);
                    i.backoff_until = self.now().saturating_add(delay);
                    i.backoff_status = e.status;
                    e.retry_after_ms = delay;
                }
                fallback(cached, e)
            }
        }
    }
    async fn read_response(
        &self,
        req: reqwest::RequestBuilder,
        cached: Option<&CacheEntry>,
        n: &Normalized,
    ) -> Result<AggregatorFetchResponse, AggregatorError> {
        let mut resp = req
            .send()
            .await
            .map_err(|_| AggregatorError::upstream(503, 0))?;
        let status = resp.status().as_u16();
        let now = self.now();
        let etag = resp
            .headers()
            .get(reqwest::header::ETAG)
            .and_then(|v| v.to_str().ok())
            .map(str::to_owned);
        if status == 304 {
            let mut r = cached
                .ok_or_else(|| AggregatorError::upstream(502, 0))?
                .response
                .clone();
            r.source = "network_304".into();
            r.stale = false;
            r.degraded_reason = None;
            r.upstream_status = Some(304);
            r.fetched_at = now;
            r.expires_at = now + n.ttl;
            r.cooldown_until = now + COOLDOWN;
            r.window_key = window_key(n.endpoint, now);
            if etag.is_some() {
                r.etag = etag;
            }
            return Ok(r);
        }
        if !resp.status().is_success() {
            let retry = resp
                .headers()
                .get(reqwest::header::RETRY_AFTER)
                .and_then(|v| v.to_str().ok())
                .map(|s| retry_after(s, now))
                .unwrap_or(0);
            return Err(AggregatorError::upstream(status, retry));
        }
        // Bound body size, including chunked responses, before JSON parsing.
        let mut body = Vec::new();
        while let Some(chunk) = resp
            .chunk()
            .await
            .map_err(|_| AggregatorError::upstream(503, 0))?
        {
            if body.len() + chunk.len() > 16 * 1024 * 1024 {
                return Err(AggregatorError::upstream(502, 0));
            }
            body.extend_from_slice(&chunk);
        }
        let data = normalize_body(
            n.endpoint,
            serde_json::from_slice(&body).map_err(|_| AggregatorError::upstream(502, 0))?,
        )?;
        Ok(AggregatorFetchResponse {
            endpoint: n.endpoint,
            cache_key: n.key.clone(),
            source: "network_fresh".into(),
            stale: false,
            degraded_reason: None,
            fetched_at: now,
            expires_at: now + n.ttl,
            cooldown_until: now + COOLDOWN,
            etag,
            upstream_status: Some(status),
            window_key: window_key(n.endpoint, now),
            data,
        })
    }
}
fn retry_after(s: &str, now: i64) -> i64 {
    s.parse::<i64>()
        .ok()
        .map(|n| n.saturating_mul(1000).max(0))
        .or_else(|| {
            DateTime::parse_from_rfc2822(s)
                .ok()
                .map(|d| (d.timestamp_millis() - now).max(0))
        })
        .unwrap_or(0)
}
fn fallback(
    cached: Option<CacheEntry>,
    e: AggregatorError,
) -> Result<AggregatorFetchResponse, AggregatorError> {
    if let Some(c) = cached {
        let mut r = c.response;
        r.source = "stale_fallback".into();
        r.stale = true;
        r.degraded_reason = Some(e.message);
        r.upstream_status = Some(e.status);
        Ok(r)
    } else {
        Err(e)
    }
}

#[tauri::command]
pub async fn aggregator_fetch(
    state: tauri::State<'_, Arc<AggregatorState>>,
    request: AggregatorFetchRequest,
) -> Result<AggregatorFetchResponse, String> {
    state.inner().fetch(request).await.map_err(|e| {
        serde_json::to_string(&json!({"error":e})).unwrap_or_else(|_| "Aggregator error".into())
    })
}
#[tauri::command]
pub async fn aggregator_cache_status(
    state: tauri::State<'_, Arc<AggregatorState>>,
) -> Result<AggregatorCacheStatus, String> {
    Ok(state.status().await)
}
#[tauri::command]
pub async fn aggregator_clear_cache(
    state: tauri::State<'_, Arc<AggregatorState>>,
    endpoint: Option<String>,
) -> Result<AggregatorCacheStatus, String> {
    state.clear(endpoint).await.map_err(|e| e.message)
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        extract::State,
        http::{HeaderMap, StatusCode},
        response::IntoResponse,
        routing::get,
        Json, Router,
    };
    use std::sync::{atomic::AtomicU16, Mutex as StdMutex};

    #[derive(Default)]
    struct Mock {
        calls: AtomicUsize,
        status: AtomicU16,
        body: StdMutex<Value>,
        headers: StdMutex<Vec<HeaderMap>>,
        retry: StdMutex<String>,
        blocked: std::sync::atomic::AtomicBool,
        release: tokio::sync::Notify,
    }
    async fn handle(State(m): State<Arc<Mock>>, headers: HeaderMap) -> axum::response::Response {
        m.calls.fetch_add(1, Ordering::Relaxed);
        m.headers.lock().unwrap().push(headers.clone());
        if m.blocked.load(Ordering::Relaxed) {
            m.release.notified().await;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
        let status = m.status.load(Ordering::Relaxed);
        if status != 200 {
            return (
                StatusCode::from_u16(status).unwrap(),
                [("retry-after", m.retry.lock().unwrap().clone())],
            )
                .into_response();
        }
        if headers
            .get("if-none-match")
            .is_some_and(|v| v == "\"fixture-v1\"")
        {
            return StatusCode::NOT_MODIFIED.into_response();
        }
        (
            [("etag", "\"fixture-v1\"")],
            Json(m.body.lock().unwrap().clone()),
        )
            .into_response()
    }
    fn runtime(f: impl std::future::Future<Output = ()>) {
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .unwrap()
            .block_on(f)
    }
    async fn fixture(directory: Option<PathBuf>) -> (Arc<AggregatorState>, Arc<Mock>) {
        let m = Arc::new(Mock {
            status: AtomicU16::new(200),
            body: StdMutex::new(
                json!({"data":{"items":[{"id":1,"owner_token":"fixture-secret"}],"pagination":{"total":"1"}}}),
            ),
            ..Mock::default()
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let app = Router::new().fallback(get(handle)).with_state(m.clone());
        tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        let mut s = AggregatorState::new(directory).unwrap();
        s.origin = origin;
        s.client = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap();
        s.clock.store(1_796_690_000_000, Ordering::Relaxed);
        (Arc::new(s), m)
    }
    fn request(e: AggregatorEndpoint) -> AggregatorFetchRequest {
        AggregatorFetchRequest {
            endpoint: e,
            ..Default::default()
        }
    }
    fn advance(s: &AggregatorState, ms: i64) {
        s.clock.fetch_add(ms, Ordering::Relaxed);
    }

    #[test]
    fn whitelist_normalization_and_dto() {
        assert!(serde_json::from_value::<AggregatorFetchRequest>(
            json!({"endpoint":"https://evil.test"})
        )
        .is_err());
        assert!(serde_json::from_value::<AggregatorFetchRequest>(
            json!({"endpoint":"shop_items","url":"evil"})
        )
        .is_err());
        assert!(serde_json::from_value::<AggregatorFetchRequest>(json!({})).is_err());
        let r = AggregatorFetchRequest {
            endpoint: AggregatorEndpoint::ShopItems,
            page: Some(2000),
            limit: Some(99),
            search: Some("字".repeat(80)),
            crop: Some("ignored".into()),
            ..Default::default()
        };
        let n = normalize(&r).unwrap();
        assert_eq!(n.page, 1000);
        assert_eq!(n.limit, 50);
        assert_eq!(n.query["search"].chars().count(), 64);
        assert!(!n.query.contains_key("crop"));
        assert_eq!(
            normalize(&request(AggregatorEndpoint::VegetablePreset))
                .unwrap()
                .ttl,
            600_000
        );
        assert_eq!(
            normalize(&request(AggregatorEndpoint::ShopHot))
                .unwrap()
                .ttl,
            300_000
        );
        assert_eq!(
            normalize(&request(AggregatorEndpoint::FeaturedFlowers))
                .unwrap()
                .ttl,
            180_000
        );
        assert_eq!(
            normalize(&request(AggregatorEndpoint::WantedItems))
                .unwrap()
                .ttl,
            60_000
        );
    }
    #[test]
    fn sanitization_and_shapes() {
        let body = json!({"data":{"items":[{"owner_token":"x","nested":{"access_token":"x","safe":1}}],"tickets":[1],"pagination":{"total":"12.9"}}});
        let data = normalize_body(AggregatorEndpoint::VegetablePrices, body).unwrap();
        assert_eq!(data["pagination"]["total"], 12);
        assert!(data.get("tickets").is_none());
        assert!(data["items"][0].get("owner_token").is_none());
        assert_eq!(data["items"][0]["nested"], json!({"safe":1}));
        assert_eq!(
            normalize_body(
                AggregatorEndpoint::VegetablePreset,
                json!({"data":["辣椒"],"locked":true})
            )
            .unwrap(),
            json!({"crops":["辣椒"],"locked":true})
        );
    }
    #[test]
    fn exact_utc8_window_boundaries() {
        let e = AggregatorEndpoint::VegetablePrices;
        let time = |s: &str| DateTime::parse_from_rfc3339(s).unwrap().timestamp_millis();
        assert_eq!(
            window_key(e, time("2026-12-08T05:59:59+08:00")),
            "2026-12-07#evening"
        );
        assert_eq!(
            window_key(e, time("2026-12-08T06:00:00+08:00")),
            "2026-12-08#morning"
        );
        assert_eq!(
            window_key(e, time("2026-12-08T12:00:00+08:00")),
            "2026-12-08#midday"
        );
        assert_eq!(
            window_key(e, time("2026-12-08T20:00:00+08:00")),
            "2026-12-08#evening"
        );
        assert_eq!(
            window_key(
                AggregatorEndpoint::ShopItems,
                time("2026-12-08T05:59:59+08:00")
            ),
            "2026-12-07"
        );
    }
    #[test]
    fn ttl_cooldown_and_etag_304() {
        runtime(async {
            let (s, m) = fixture(None).await;
            let mut r = request(AggregatorEndpoint::ShopItems);
            let first = s.fetch(r.clone()).await.unwrap();
            assert_eq!(first.source, "network_fresh");
            assert_eq!(first.expires_at - first.fetched_at, 60_000);
            r.force_refresh = Some(true);
            assert_eq!(s.fetch(r.clone()).await.unwrap().source, "memory_cache");
            assert_eq!(m.calls.load(Ordering::Relaxed), 1);
            advance(&s, 8000);
            let renewed = s.fetch(r.clone()).await.unwrap();
            assert_eq!(renewed.source, "network_304");
            assert_eq!(renewed.data, first.data);
            assert_eq!(s.status().await.total_not_modified_hits, 1);
            assert_eq!(
                m.headers.lock().unwrap()[1]["if-none-match"],
                "\"fixture-v1\""
            );
            r.force_refresh = None;
            advance(&s, 60_000);
            assert_eq!(s.fetch(r).await.unwrap().source, "network_304");
            assert_eq!(s.status().await.total_upstream_requests, 3);
        });
    }

    #[test]
    fn cancelled_caller_and_clear_during_flight_are_collected() {
        runtime(async {
            let (s, m) = fixture(None).await;
            m.blocked.store(true, Ordering::Relaxed);
            let host = s.clone();
            let caller =
                tokio::spawn(
                    async move { host.fetch(request(AggregatorEndpoint::ShopItems)).await },
                );
            tokio::time::timeout(Duration::from_secs(2), async {
                while m.calls.load(Ordering::Relaxed) == 0 {
                    tokio::task::yield_now().await;
                }
            })
            .await
            .unwrap();
            caller.abort();
            s.clear(None).await.unwrap();
            m.release.notify_one();
            tokio::time::timeout(Duration::from_secs(2), async {
                loop {
                    if s.active.load(Ordering::Relaxed) == 0
                        && s.inner.lock().await.flights.is_empty()
                    {
                        break;
                    }
                    tokio::task::yield_now().await;
                }
            })
            .await
            .unwrap();
            assert_eq!(s.status().await.memory_entries, 0);
            m.blocked.store(false, Ordering::Relaxed);
            assert_eq!(
                s.fetch(request(AggregatorEndpoint::ShopItems))
                    .await
                    .unwrap()
                    .source,
                "network_fresh"
            );
            assert_eq!(m.calls.load(Ordering::Relaxed), 2);
        });
    }

    #[test]
    fn selective_clear_preserves_other_endpoint_in_flight() {
        runtime(async {
            let (s, m) = fixture(None).await;
            m.blocked.store(true, Ordering::Relaxed);
            let host = s.clone();
            let caller =
                tokio::spawn(
                    async move { host.fetch(request(AggregatorEndpoint::WantedItems)).await },
                );
            tokio::time::timeout(Duration::from_secs(5), async {
                while m.calls.load(Ordering::Relaxed) == 0 {
                    tokio::task::yield_now().await;
                }
            })
            .await
            .unwrap();
            s.clear(Some("shop_items".into())).await.unwrap();
            m.release.notify_one();
            caller.await.unwrap().unwrap();
            assert_eq!(s.status().await.memory_entries, 1);
            assert_eq!(
                s.fetch(request(AggregatorEndpoint::WantedItems))
                    .await
                    .unwrap()
                    .source,
                "memory_cache"
            );
        });
    }
    #[test]
    fn concurrent_single_flight_and_habitat_local_pages() {
        runtime(async {
            let (s, m) = fixture(None).await;
            *m.body.lock().unwrap() = json!({"data":{"items":(1..=75).map(|id|json!({"id":id})).collect::<Vec<_>>(),"pagination":{"total":"75"}}});
            let r = AggregatorFetchRequest {
                habitat: Some(true),
                limit: Some(20),
                ..request(AggregatorEndpoint::ShopItems)
            };
            let handles: Vec<_> = (0..12)
                .map(|_| {
                    let s = s.clone();
                    let r = r.clone();
                    tokio::spawn(async move { s.fetch(r).await.unwrap() })
                })
                .collect();
            for h in handles {
                assert_eq!(h.await.unwrap().data["items"].as_array().unwrap().len(), 20);
            }
            let mut page2 = r;
            page2.page = Some(2);
            page2.limit = Some(25);
            let second = s.fetch(page2).await.unwrap();
            assert_eq!(second.data["items"][0]["id"], 26);
            assert_eq!(second.data["pagination"]["total"], 75);
            assert_eq!(m.calls.load(Ordering::Relaxed), 1);
        });
    }
    #[test]
    fn window_rollover_invalidates_fresh_entry() {
        runtime(async {
            let (s, m) = fixture(None).await;
            let boundary = DateTime::parse_from_rfc3339("2026-12-08T12:00:00+08:00")
                .unwrap()
                .timestamp_millis();
            s.clock.store(boundary - 1000, Ordering::Relaxed);
            let r = request(AggregatorEndpoint::VegetablePrices);
            let old = s.fetch(r.clone()).await.unwrap();
            advance(&s, 1000);
            let cooling = s.fetch(r.clone()).await.unwrap();
            assert!(cooling.stale);
            assert_eq!(cooling.source, "stale_fallback");
            assert_eq!(m.calls.load(Ordering::Relaxed), 1);
            advance(&s, 7000);
            let new = s.fetch(r).await.unwrap();
            assert_ne!(old.window_key, new.window_key);
            assert_eq!(new.source, "network_304");
            assert_eq!(m.calls.load(Ordering::Relaxed), 2);
        });
    }
    #[test]
    fn retry_after_exponential_backoff_and_stale() {
        runtime(async {
            let (s, m) = fixture(None).await;
            let r = request(AggregatorEndpoint::WantedItems);
            s.fetch(r.clone()).await.unwrap();
            advance(&s, 60_000);
            m.status.store(429, Ordering::Relaxed);
            *m.retry.lock().unwrap() = "45".into();
            let stale = s.fetch(r.clone()).await.unwrap();
            assert!(stale.stale);
            assert_eq!(stale.source, "stale_fallback");
            assert!(stale.degraded_reason.is_some());
            assert_eq!(s.status().await.backoff_until, Some(s.now() + 45_000));
            s.fetch(r.clone()).await.unwrap();
            assert_eq!(m.calls.load(Ordering::Relaxed), 2);
            let err = s
                .fetch(request(AggregatorEndpoint::ShopHot))
                .await
                .unwrap_err();
            assert_eq!(err.status, 429);
            advance(&s, 45_000);
            m.status.store(503, Ordering::Relaxed);
            *m.retry.lock().unwrap() = String::new();
            s.fetch(r.clone()).await.unwrap();
            assert_eq!(s.status().await.backoff_until, Some(s.now() + 30_000));
            advance(&s, 30_000);
            s.fetch(r.clone()).await.unwrap();
            assert_eq!(s.status().await.backoff_until, Some(s.now() + 60_000));
            advance(&s, 60_000);
            s.fetch(r.clone()).await.unwrap();
            assert_eq!(s.status().await.backoff_until, Some(s.now() + 120_000));
            advance(&s, 120_000);
            m.status.store(200, Ordering::Relaxed);
            assert_eq!(s.fetch(r).await.unwrap().source, "network_304");
            assert!(s.status().await.backoff_until.is_none());
            assert_eq!(
                retry_after(
                    "Tue, 08 Dec 2026 04:00:00 GMT",
                    DateTime::parse_from_rfc3339("2026-12-08T03:59:00Z")
                        .unwrap()
                        .timestamp_millis()
                ),
                60_000
            );
        });
    }
    #[test]
    fn disk_restart_lru_and_clear() {
        runtime(async {
            let dir = std::env::temp_dir().join(format!(
                "maapetit-aggregator-test-{}-{}",
                std::process::id(),
                now_ms()
            ));
            let (s, _) = fixture(Some(dir.clone())).await;
            let r = request(AggregatorEndpoint::ShopItems);
            s.fetch(r.clone()).await.unwrap();
            let (restarted, _) = fixture(Some(dir.clone())).await;
            assert_eq!(restarted.fetch(r).await.unwrap().source, "disk_cache");
            assert_eq!(restarted.status().await.disk_entries, 1);
            assert!(restarted.clear(Some("evil".into())).await.is_err());
            restarted.clear(None).await.unwrap();
            assert_eq!(restarted.status().await.disk_entries, 0);
            for page in 1..=121 {
                s.fetch(AggregatorFetchRequest {
                    page: Some(page),
                    ..request(AggregatorEndpoint::ShopItems)
                })
                .await
                .unwrap();
            }
            assert_eq!(s.status().await.memory_entries, 120);
            assert_eq!(s.status().await.disk_entries, 120);
            let bytes = std::fs::read_to_string(dir.join("snapshot.json")).unwrap();
            assert!(!bytes.contains("fixture-secret"));
            assert!(!s.inner.lock().await.entries.contains_key(
                &normalize(&request(AggregatorEndpoint::ShopItems))
                    .unwrap()
                    .key
            ));
            std::fs::remove_dir_all(dir).unwrap();
        });
    }
}
