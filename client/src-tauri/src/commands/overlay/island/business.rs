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

pub(super) fn frame(o: &FishingOverlayOptions) -> Option<Capsule> {
    if o.island_collapse_mode != "pinned-header" || o.island_auto_expand_on_fishing {
        return None;
    }
    let input = o.native_summary.as_ref()?;
    let mut f: Capsule = serde_json::from_value(input.clone()).ok()?;
    f.height = 115;
    f.opacity = (o.opacity as f32).clamp(0.45, 0.95);
    f.locked = o.click_through_locked;
    if let Some(h) = o.harvest.as_ref().filter(|_| !o.fishing_active) {
        if !matches!(h["scene"].as_str(), Some("insect" | "shore"))
            || h.get("scene")? != input.get("scene")?
        {
            return None;
        }
        let metrics: Vec<(String, String)> =
            serde_json::from_value(input.get("metrics")?.clone()).ok()?;
        if metrics.len() > 5 || metrics.iter().any(|(k, v)| k.len() > 128 || v.len() > 64) {
            return None;
        }
        f.height = if metrics.is_empty() { 42 } else { 82 };
        f.panel = Some(Panel::Harvest { metrics });
    } else if input["scene"] != "fish" {
        return None;
    }
    Some(f)
}

pub(in crate::commands::overlay) fn tick(host: &mut Host, app: &tauri::AppHandle) -> Option<bool> {
    let Some(o) = model::native_request() else {
        host.hide();
        return None;
    };
    if !host.available() {
        return None;
    }
    let Some(mut f) = frame(&o) else {
        host.fallback();
        return None;
    };
    if let Some(data) = o.native_summary.as_ref() {
        let scene = data["scene"].as_str().unwrap_or_default();
        host.switch_scene(scene);
        let source = data;
        if host.input.expanded {
            let fish = scene == "fish";
            let analysis = &source["analysis"];
            let tab = if fish {
                analysis["tab"].as_u64().unwrap_or(0).min(3) as usize
            } else {
                0
            };
            let tabs = &source["tabs"];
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
                    .take(2)
                    .enumerate()
                    .filter_map(|(i, t)| Some((t["title"].as_str()?.to_owned(), tab == i)))
                    .collect()
            };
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
            host.drawer(
                &mut f,
                controls,
                rows,
                false,
                source["more"].as_str().unwrap_or("…"),
            );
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
                    drawer.bars = numbers(&analysis["bars"], host.input.page * 8, 8);
                    f.height += 32;
                }
                f.height = f.height.max(438);
            }
        }
    }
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
        _ => {
            host.hide();
            return Some(o.watch_harvest);
        }
    };
    if host
        .show(f, rect, avoid, o.anti_capture, |w, h, s| {
            model::compute_fishing_anchor_position(rect, w, h, s, &o, None, None, None)
        })
        .is_err()
    {
        host.fallback();
    }
    host.send(app, false, o.is_desktop_mode(), rect);
    host.available()
        .then_some(o.watch_harvest || (host.last.is_some() && o.harvest.is_none()))
}
