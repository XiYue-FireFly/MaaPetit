use super::super::{
    fishing::{
        model,
        native::{Capsule, Panel},
        FishingOverlayOptions,
    },
    resolve_desktop_overlay_anchor, resolve_overlay_anchor, OverlayAnchor,
};
use super::Host;

fn numbers<const N: usize>(v: &serde_json::Value, start: usize, count: usize) -> Vec<[f32; N]> {
    v.as_array()
        .into_iter()
        .flatten()
        .skip(start)
        .take(count)
        .map(|r| std::array::from_fn(|i| r[i].as_f64().unwrap_or_default().clamp(0., 1e8) as f32))
        .collect()
}

type HarvestPanel = (Vec<(String, String)>, Vec<String>);

// Only the committed snapshot supplies counts. Translations never carry totals.
fn harvest_panel(h: &serde_json::Value, copy: &serde_json::Value) -> Option<HarvestPanel> {
    if !h["caught"].as_bool()? {
        return Some((vec![], vec![copy["attempt"].as_str()?.to_owned()]));
    }
    let mut metrics = Vec::with_capacity(5);
    for (i, key) in ["catches", "species", "purple", "gold", "radiant"]
        .iter()
        .enumerate()
    {
        let label = copy["metricLabels"][i].as_str()?;
        if label.len() > 128 {
            return None;
        }
        metrics.push((label.to_owned(), h[*key].as_u64()?.to_string()));
    }
    let top = h["top"].as_array()?;
    if top.len() > 4 || top.len() != copy["rankNames"].as_array()?.len() {
        return None;
    }
    let mut rows = Vec::with_capacity(top.len());
    for (i, row) in top.iter().enumerate() {
        let name = copy["rankNames"][i].as_str()?;
        rows.push(format!("{}.   {}   × {}", i + 1, name, row[1].as_u64()?));
    }
    Some((metrics, rows))
}

#[cfg(test)]
#[test]
fn harvest_uses_committed_counts_only() {
    use serde_json::json;
    let copy = json!({"metricLabels":["session","species","purple","gold","radiant"],
        "rankNames":["starfish"], "attempt":"attempt"});
    let mut h = json!({"caught":true,"catches":3,"species":1,"purple":0,"gold":1,
        "radiant":0,"top":[["海星",3]]});
    let (metrics, rows) = harvest_panel(&h, &copy).unwrap();
    assert_eq!(metrics[0].1, "3");
    assert_eq!(rows, ["1.   starfish   × 3"]);
    h["gold"] = json!(-1);
    assert!(harvest_panel(&h, &copy).is_none());
    h["caught"] = json!(false);
    assert_eq!(
        harvest_panel(&h, &copy),
        Some((vec![], vec!["attempt".into()]))
    );
}

#[cfg(test)]
pub(super) fn frame(o: &FishingOverlayOptions) -> Option<Capsule> {
    prepare(o).map(|(frame, _)| frame)
}

fn prepare(o: &FishingOverlayOptions) -> Option<(Capsule, Vec<String>)> {
    let input = o.native_summary.as_ref()?;
    let mut f: Capsule = serde::Deserialize::deserialize(input).ok()?;
    f.height = 115;
    f.opacity = (o.opacity as f32).clamp(0.45, 0.95);
    f.locked = o.click_through_locked;
    let mut rows = Vec::new();
    if let Some(h) = o.harvest.as_ref().filter(|_| !o.fishing_active) {
        if !matches!(h["scene"].as_str(), Some("insect" | "shore"))
            || h.get("scene")? != input.get("scene")?
        {
            return None;
        }
        let (metrics, names) = harvest_panel(h, input)?;
        rows = names;
        f.accent = if h["scene"] == "shore" {
            0x38bdf8
        } else {
            0x10b981
        };
        f.height = if metrics.is_empty() { 42 } else { 82 };
        f.panel = Some(Panel::Harvest { metrics });
    } else if input["scene"] != "fish" {
        return None;
    }
    Some((f, rows))
}

pub(in crate::commands::overlay) fn tick(
    host: &mut Host,
    app: &tauri::AppHandle,
    request: &mut model::NativeRequest,
) -> Option<bool> {
    let Some(o) = request.current() else {
        host.hide();
        return None;
    };
    if !host.available() {
        return Some(o.watch_harvest);
    }
    let Some(mut f) = prepare(o).and_then(|(f, rows)| compose(host, o, f, rows)) else {
        // Incomplete snapshots can occur while changing account or scene.
        host.release_surface();
        return Some(o.watch_harvest);
    };
    if !o.preview || host.input.preview_nonce != o.preview_reset_nonce {
        host.input.preview_pos = None;
    }
    host.input.preview_nonce = o.preview_reset_nonce;
    host.input.preview = o.preview;
    let preview = host.input.preview_pos;
    let anchor = if o.is_desktop_mode() {
        let point = o
            .desktop_custom_x
            .zip(o.desktop_custom_y)
            .filter(|_| o.position == "custom")
            .map(|(x, y)| (x.round() as i32, y.round() as i32));
        resolve_desktop_overlay_anchor(None, point)
    } else {
        resolve_overlay_anchor(None)
    };
    let (rect, avoid) = match anchor {
        OverlayAnchor::DesktopFree {
            work_area,
            game_foreground_rect,
        } => (work_area, game_foreground_rect),
        OverlayAnchor::GameActive(r) => (r, None),
        other if o.preview => (super::super::anchor_to_debug_rect(other).0, None),
        _ => {
            host.release_surface();
            return Some(o.watch_harvest);
        }
    };
    let compact = host.input.compact(
        &o.island_collapse_mode,
        o.island_auto_collapse_sec,
        f.locked,
    );
    if let Some(label) = host.input.rare.update(
        o.native_summary
            .as_ref()
            .map_or(&serde_json::Value::Null, |v| &v["catchNotice"]),
        compact && o.island_rare_catch_toast,
    ) {
        f.detail = label.to_owned();
        f.status = "★".into();
        f.accent = 0xf59e0b;
        f.progress = 0.;
    } else {
        host.apply_collapse(&mut f, &o.island_collapse_mode, o.island_auto_collapse_sec);
    }
    if host
        .show(f, rect, avoid, o.anti_capture, |w, h, s| {
            model::compute_fishing_anchor_position(rect, w, h, s, o, preview, None, None)
        })
        .is_err()
    {
        host.presentation_failed();
    }
    host.send(app, false, o.is_desktop_mode(), rect);
    Some(o.watch_harvest || (host.last.is_some() && o.harvest.is_none()))
}

fn compose(
    host: &mut Host,
    o: &FishingOverlayOptions,
    mut f: Capsule,
    rows: Vec<String>,
) -> Option<Capsule> {
    if let Some(data) = o.native_summary.as_ref() {
        let scene = data["scene"].as_str().unwrap_or_default();
        host.switch_scene(scene);
        host.input
            .sync_fishing(o.fishing_active, o.island_auto_expand_on_fishing, f.locked);
        let source = data;
        if host.input.expanded {
            let fish = scene == "fish";
            let analysis = &source["analysis"];
            let tab = if fish {
                analysis["tab"].as_u64().unwrap_or(0).min(3) as usize
            } else {
                0
            };
            if tab != 2 {
                host.versions = Default::default();
            }
            let harvest_tabs;
            let tabs = if fish {
                &source["tabs"]
            } else {
                harvest_tabs =
                    serde_json::json!([{"title":source["metricLabels"][0], "rows":rows}]);
                &harvest_tabs
            };
            let controls = if fish {
                ["实时趋势", "场次对比", "版本对比", "策略分析"]
                    .iter()
                    .enumerate()
                    .map(|(i, label)| (label.to_string(), i == tab))
                    .collect()
            } else {
                tabs.as_array()
                    .into_iter()
                    .flatten()
                    .take(1)
                    .filter_map(|t| Some((t["title"].as_str()?.to_owned(), true)))
                    .collect()
            };
            let pair = if tab == 1 {
                host.comparison.project(&analysis["pair"])
            } else {
                host.comparison = Default::default();
                None
            };
            let (rows, metrics) = if let Some(pair) = pair {
                (Vec::new(), pair)
            } else {
                let rows = if tab == 0 {
                    &tabs[0]["rows"]
                } else {
                    &analysis["rows"]
                }
                .as_array()
                .into_iter()
                .flatten()
                .take(512)
                .filter_map(|r| Some((r.as_str()?.chars().take(160).collect(), false)))
                .collect();
                (rows, Vec::new())
            };
            let offset = host.input.offset;
            host.drawer(
                &mut f,
                controls,
                rows,
                false,
                source["more"].as_str().unwrap_or("…"),
            );
            if matches!(tab, 2 | 3) {
                host.input.offset = offset;
            }
            if let Some(drawer) = f.drawer.as_mut().filter(|_| fish) {
                if tab == 0 {
                    drawer.trend = numbers(&source["trend"], 0, 10);
                    drawer.hidden = host.input.hidden;
                    drawer.point = host.input.point;
                    drawer.filters = vec![tabs[0]["title"].as_str().unwrap_or("鱼种").to_owned()];
                    f.height += 188;
                } else {
                    drawer.filters = analysis["filters"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .take(3)
                        .filter_map(|s| Some(s.as_str()?.chars().take(50).collect()))
                        .collect();
                    drawer.metrics = metrics;
                    if tab == 1 {
                        drawer.history = serde::Deserialize::deserialize(&analysis["history"]).ok();
                        f.height = if host.input.extra { 594 } else { 520 };
                    } else if tab == 2 {
                        drawer.versions = host
                            .versions
                            .visible(&analysis["versions"], &mut host.input.offset);
                        if drawer.versions.is_some() {
                            f.height = 520;
                            drawer.mode = analysis["mode"].as_u64().unwrap_or_default() as usize;
                        }
                    } else if tab == 3 {
                        drawer.strategy = super::strategy::recommend(
                            &analysis["strategy"],
                            &mut host.input.offset,
                        );
                        f.height = if drawer.strategy.is_some() { 464 } else { 438 };
                    } else {
                        f.height += 32;
                    }
                }
                f.height = f.height.max(438);
            }
        } else {
            host.comparison = Default::default();
            host.versions = Default::default();
        }
    }
    Some(f)
}

#[test]
fn session_drawer_uses_exact_logical_height() {
    let o = FishingOverlayOptions {
        native_summary: Some(serde_json::json!({"scene":"fish","analysis":{"tab":1}})),
        ..Default::default()
    };
    let mut host = Host::default();
    host.switch_scene("fish");
    host.input.expanded = true;
    for (extra, expected) in [(false, 520), (true, 594)] {
        host.input.extra = extra;
        let frame = compose(
            &mut host,
            &o,
            Capsule {
                height: 115,
                ..Default::default()
            },
            vec![],
        )
        .unwrap();
        assert_eq!(frame.height, expected);
    }
}

#[derive(Default)]
pub(super) struct RareNotice {
    last: Option<(String, u64)>,
    since: Option<std::time::Instant>,
}

impl RareNotice {
    fn update<'a>(&mut self, event: &'a serde_json::Value, enabled: bool) -> Option<&'a str> {
        let (Some(owner), Some(count)) = (event["owner"].as_str(), event["count"].as_u64()) else {
            *self = Self::default();
            return None;
        };
        let label = event["label"].as_str().filter(|s| !s.is_empty());
        if !enabled || label.is_none() {
            self.since = None;
        }
        if self
            .last
            .as_ref()
            .is_none_or(|(k, n)| k != owner || count != *n)
        {
            self.since = (enabled
                && label.is_some()
                && self
                    .last
                    .as_ref()
                    .is_some_and(|(k, n)| k == owner && count > *n))
            .then(std::time::Instant::now);
            self.last = Some((owner.into(), count));
        }
        label.filter(|_| {
            self.since
                .is_some_and(|start| start.elapsed().as_millis() < 2800)
        })
    }
}

#[test]
fn rare_notice_tracks_only_new_catches_in_the_same_session() {
    let mut state = RareNotice::default();
    let mut e = serde_json::json!({"owner":"a","count":1,"label":"fish"});
    assert_eq!(state.update(&e, true), None);
    e["count"] = 2.into();
    assert_eq!(state.update(&e, true), Some("fish"));
    assert_eq!(state.update(&e, false), None);
    assert_eq!(state.update(&e, true), None);
    e["owner"] = "b".into();
    e["count"] = 4.into();
    assert_eq!(state.update(&e, true), None);
}
