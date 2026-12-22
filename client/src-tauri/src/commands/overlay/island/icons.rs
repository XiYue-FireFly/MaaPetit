//! Non-blocking creature icon cache for the native Dynamic Island species panel.
//!
//! Fetches creature PNG/JPEG icons asynchronously via the shared `AggregatorState`
//! (which serves from local disk cache first and persists fetched icons once) and
//! decodes them into compact 32-bit premultiplied BGRA bitmaps off the render thread.

use maapetit_aggregator::AggregatorState;
use maapetit_island::{decode_icon_bytes, IconBitmap};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use tauri::Manager;

const MAX_CACHED_ICONS: usize = 256;
const ICON_MAX_SIDE: u32 = 36;

#[derive(Default)]
pub(super) struct IconCache {
    entries: Arc<Mutex<HashMap<String, Option<Arc<IconBitmap>>>>>,
    in_flight: Arc<Mutex<HashSet<String>>>,
}

fn canonical_icon_key(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 96 {
        return None;
    }
    let mapped = match trimmed {
        "波士顿龙虾" => "波纹龙虾",
        other => other,
    };
    Some(mapped.to_owned())
}

impl IconCache {
    /// Returns a cached decoded bitmap immediately if available; on cache miss,
    /// triggers a single deduplicated background fetch+decode without blocking the UI tick.
    pub(super) fn resolve(
        &self,
        app: Option<&tauri::AppHandle>,
        icon_key: &str,
        fallback_name: &str,
    ) -> Option<Arc<IconBitmap>> {
        let key = canonical_icon_key(icon_key).or_else(|| canonical_icon_key(fallback_name))?;
        {
            let guard = self.entries.lock().ok()?;
            if let Some(cached) = guard.get(&key) {
                return cached.clone();
            }
            if guard.len() >= MAX_CACHED_ICONS {
                return None;
            }
        }

        let app = app?;
        let aggregator = app.try_state::<Arc<AggregatorState>>()?.inner().clone();
        {
            let mut inflight = self.in_flight.lock().ok()?;
            if !inflight.insert(key.clone()) {
                return None;
            }
        }

        let entries = self.entries.clone();
        let in_flight = self.in_flight.clone();
        tauri::async_runtime::spawn(async move {
            let decoded = match aggregator.get_icon(&key).await {
                Ok(icon) => {
                    let bytes = icon.bytes.clone();
                    tokio::task::spawn_blocking(move || decode_icon_bytes(&bytes, ICON_MAX_SIDE))
                        .await
                        .ok()
                        .flatten()
                        .map(Arc::new)
                }
                Err(_) => None,
            };
            if let Ok(mut guard) = entries.lock() {
                if guard.len() < MAX_CACHED_ICONS {
                    guard.insert(key.clone(), decoded);
                }
            }
            if let Ok(mut inflight) = in_flight.lock() {
                inflight.remove(&key);
            }
        });

        None
    }
}
