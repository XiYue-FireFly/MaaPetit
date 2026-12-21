use super::super::{
    fishing::{model, FishingOverlayOptions},
    resolve_desktop_overlay_anchor, resolve_overlay_anchor, OverlayAnchor,
};
use super::Host;
use maapetit_island::{harvest::harvest_panel, strategy, Capsule, Panel};

fn numbers<const N: usize>(v: &serde_json::Value, start: usize, count: usize) -> Vec<[f32; N]> {
    v.as_array()
        .into_iter()
        .flatten()
        .skip(start)
        .take(count)
        .map(|r| std::array::from_fn(|i| r[i].as_f64().unwrap_or_default().clamp(0., 1e8) as f32))
        .collect()
}

#[cfg(test)]
pub(super) fn frame(o: &FishingOverlayOptions) -> Option<Capsule> {
    from_source(o, o.native_summary.as_ref()?)
}

fn from_source(o: &FishingOverlayOptions, input: &serde_json::Value) -> Option<Capsule> {
    let mut f: Capsule = serde::Deserialize::deserialize(input).ok()?;
    f.height = 115;
    f.opacity = (o.opacity as f32).clamp(0.45, 0.95);
    f.locked = o.click_through_locked;
    if let Some(h) = o.harvest.as_ref().filter(|_| !o.fishing_active) {
        if !matches!(h["scene"].as_str(), Some("insect" | "shore"))
            || h.get("scene")? != input.get("scene")?
        {
            return None;
        }
        let (metrics, _) = harvest_panel(h, input)?;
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
    Some(f)
}

pub(in crate::commands::overlay) fn tick(
    host: &mut Host,
    app: &tauri::AppHandle,
    request: &mut model::NativeRequest,
    feed: &mut super::feed::Feed,
    resident: &mut super::resident::Resident,
) -> Option<bool> {
    let Some((o, changed)) = request.current() else {
        *resident = Default::default();
        feed.clear();
        host.hide();
        return None;
    };
    let (o, changed) = resident.update(o, changed);
    if !o.visible {
        feed.clear();
        host.hide();
        return Some(o.watch_harvest);
    }
    if !host.available() {
        return Some(o.watch_harvest);
    }
    let Some(config) = o.native_summary.as_ref() else {
        feed.clear();
        host.hide();
        return Some(o.watch_harvest);
    };
    let fish = config["scene"] == "fish";
    let data = if fish {
        host.switch_scene("fish");
        let Some(frame) = feed.update(o, host.input.analysis, config, changed) else {
            host.release_surface();
            return Some(true);
        };
        frame
    } else {
        feed.clear();
        config
    };
    let Some(mut f) = from_source(o, data).and_then(|f| compose(host, o, f, data)) else {
        // Incomplete snapshots can occur while changing account or scene.
        host.release_surface();
        return Some(o.watch_harvest);
    };
    if fish {
        if let Some(packet) = feed.telemetry() {
            maapetit_island::data::live::apply(&mut f, packet, &config["words"]);
        }
    }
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
    host.apply_collapse(&mut f, &o.island_collapse_mode, o.island_auto_collapse_sec);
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
    data: &serde_json::Value,
) -> Option<Capsule> {
    {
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
                let (_, rows) = harvest_panel(o.harvest.as_ref()?, source)?;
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
                    let labels = |key: &str, limit: usize| {
                        source[key]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .take(limit)
                            .map(|s| s.as_str().unwrap_or_default().chars().take(100).collect())
                            .collect()
                    };
                    drawer.trend_counts = labels("trendCounts", 10);
                    drawer.trend_labels = labels("trendLabels", 4);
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
                        drawer.strategy =
                            strategy::recommend(&analysis["strategy"], &mut host.input.offset);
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
            o.native_summary.as_ref().unwrap(),
        )
        .unwrap();
        assert_eq!(frame.height, expected);
    }
}
