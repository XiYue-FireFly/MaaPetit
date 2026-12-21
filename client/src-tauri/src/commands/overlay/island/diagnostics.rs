use super::super::{
    debug::{compute_debug_anchor_position, DebugOverlayOptions},
    fishing::native::{Capsule, Panel},
    resolve_anchor_rect, resolve_desktop_overlay_anchor, OverlayAnchor,
};
use super::Host;
use serde_json::Value;

fn describe(event: &Value) -> (String, bool) {
    let issue = matches!(event["level"].as_str(), Some("error" | "warn" | "warning"))
        || event["error"].as_str().is_some_and(|s| !s.is_empty());
    let text = ["source", "message", "node", "name", "action", "error"]
        .iter()
        .filter_map(|k| event[*k].as_str())
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" · ");
    (text.chars().take(210).collect(), issue)
}

fn frame(o: &DebugOverlayOptions) -> Capsule {
    let (events, count) = crate::debug_trace::island_tail(o.max_log_lines);
    make_frame(o, &events, count)
}
pub(super) fn make_frame(
    o: &DebugOverlayOptions,
    events: &[std::sync::Arc<Value>],
    count: usize,
) -> Capsule {
    let zh = o.language.as_deref().unwrap_or("zh").starts_with("zh");
    let full = o.island_mode.as_deref().unwrap_or("full") == "full";
    let rows: Vec<_> = if full {
        events
            .iter()
            .take(o.max_log_lines.min(9))
            .map(|e| describe(e))
            .collect()
    } else {
        vec![]
    };
    let (detail, danger) = events.first().map(|e| describe(e)).unwrap_or_else(|| {
        (
            if zh {
                "等待遥测"
            } else {
                "Waiting for telemetry"
            }
            .into(),
            false,
        )
    });
    let status = if zh {
        format!("实时监控    ·    事件 {count}")
    } else {
        format!("Live    ·    Events {count}")
    };
    Capsule {
        height: 76 + 22 * rows.len() as u32,
        theme: o.glass_theme.clone().unwrap_or_else(|| "dark".into()),
        opacity: (o.opacity as f32).clamp(0.45, 0.95),
        locked: o.click_through_locked,
        session: if zh {
            "调试灵动岛"
        } else {
            "Debug Island"
        }
        .into(),
        detail,
        danger,
        status,
        accent: if danger { 0xfb7185 } else { 0x10b981 },
        panel: Some(Panel::Debug { rows }),
        ..Default::default()
    }
}

pub(in crate::commands::overlay) fn tick(host: &mut Host, o: &DebugOverlayOptions) -> bool {
    if !o.island
        || !host.available()
        || !matches!(o.island_mode.as_deref(), None | Some("summary" | "full"))
    {
        host.hide();
        return false;
    }
    let (rect, avoid) = if o.desktop {
        let point = o
            .custom_x
            .zip(o.custom_y)
            .filter(|_| o.position == "custom")
            .map(|(x, y)| (x.round() as i32, y.round() as i32));
        let OverlayAnchor::DesktopFree {
            work_area,
            game_foreground_rect,
        } = resolve_desktop_overlay_anchor(None, point)
        else {
            host.hide();
            return false;
        };
        (work_area, game_foreground_rect)
    } else {
        let (r, minimized) = resolve_anchor_rect(None);
        if minimized {
            host.hide();
            return true;
        }
        (r, None)
    };
    if host
        .show(frame(o), rect, avoid, o.anti_capture, |w, h, s| {
            compute_debug_anchor_position(rect, w, h, s, o)
        })
        .is_err()
    {
        host.fallback();
    }
    host.available()
}
