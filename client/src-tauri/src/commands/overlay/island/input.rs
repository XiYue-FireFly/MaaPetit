//! Pointer messages belong to the popup thread. Never send synthetic input to the game.
use super::*;
use serde_json::json;
use tauri::{AppHandle, Emitter};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, GetCapture, ReleaseCapture, SetCapture, VK_LBUTTON,
};

#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum Action {
    Lock,
    Expand,
    More,
    Scope(bool),
    Start,
    Ignore,
    Analysis(usize),
    Mode(u8),
    StrategyScope(u32),
    StrategyGoal(u8),
    StrategyView(u32),
    Compare(u64),
    Extra,
    Series(u8),
    Filter(usize),
    Inspect(usize),
    Scroll(i32),
    Thumb(i32),
    Drag(i32, i32),
    Freeze,
    Issues,
    Replay,
    Export,
}

// Fold every click before publishing one absolute selection per message pump.
// A second filter click must not overwrite the first, or a pending drag/lock.
#[derive(Clone, Copy, Default, PartialEq, Eq, serde::Serialize)]
struct Analysis {
    tab: u8,
    mode: u8,
    b: u64,
    scope: u32,
    goal: u8,
    view: u32,
    today: bool,
}

impl Analysis {
    fn change(&mut self, index: usize) {
        match (self.tab, index) {
            (_, 0..=3) => self.tab = index as u8,
            (3, 4) => {
                self.scope = self.scope.wrapping_add(1);
                self.view = 0;
            }
            (3, 5) => self.goal ^= 1,
            (3, 6) => self.view = self.view.wrapping_add(1),
            (1 | 2, 4) => {
                self.mode = (self.mode + 1) % 6;
                self.b = 0;
            }

            _ => {}
        }
    }
}

type TraceSnapshot = (Vec<std::sync::Arc<serde_json::Value>>, u64);

#[derive(Default)]
pub(super) struct Input {
    down: Option<(POINT, (i32, i32), Action)>,
    pub drag: Option<(i32, i32)>,
    pub expanded: bool,
    pub extra: bool,
    pub menu: bool,
    away_since: Option<std::time::Instant>,
    pub preview: bool,
    pub preview_nonce: Option<u64>,
    pub preview_pos: Option<(f64, f64)>,
    wheel: i32,
    pub scroll_hover: bool,
    fishing_active: bool,
    analysis: Analysis,
    analysis_dirty: bool,
    pub hover: Option<std::time::Instant>,
    pub auto: bool,
    pub suppress_hover: bool,
    pub offset: usize,
    pub point: Option<usize>,
    pub hidden: u8,

    pub selection: Option<(String, String)>,
    pub filters: super::filters::Filters,
    pub issues: bool,
    pub replay: bool,
    pub export: Option<std::sync::mpsc::Receiver<bool>>,
    pub exported: Option<bool>,
    pub frozen: Option<TraceSnapshot>,
    pub pending: Option<Action>,
    pub scene: String,
    pub rare: super::business::RareNotice,
}

impl Input {
    pub(super) fn sync_fishing(&mut self, active: bool, expand: bool, locked: bool) {
        if locked {
            self.expanded = false;
            self.auto = false;
            self.hover = None;
        } else if active && !self.fishing_active && expand {
            self.expanded = true;
            self.auto = false;
            self.hover = None;
            self.offset = 0;
        }
        self.fishing_active = active;
    }
}

#[test]
fn auto_expand_only_on_start_and_respect_manual_collapse() {
    let mut input = Input::default();
    input.sync_fishing(true, true, false);
    assert!(input.expanded);
    input.expanded = false;
    input.sync_fishing(true, true, false);
    assert!(!input.expanded);
    input.sync_fishing(false, true, false);
    input.sync_fishing(true, true, true);
    assert!(!input.expanded);
    input.sync_fishing(true, true, false);
    assert!(!input.expanded);
    input.sync_fishing(false, true, false);
    input.sync_fishing(true, true, false);
    assert!(input.expanded);
}

pub(super) fn hit(f: &Capsule, x: i32, y: i32) -> Action {
    if f.compact() {
        return Action::Expand;
    }
    if let Some(drawer) = &f.drawer {
        if drawer.menu {
            let row = y - drawer.top as i32;
            return if (18..466).contains(&x) && (4..40).contains(&row) {
                match (x - 18) / 112 {
                    0 => Action::Start,
                    1 => Action::Lock,
                    2 => Action::Expand,
                    _ => Action::More,
                }
            } else {
                Action::More
            };
        }
        if let Some(track) = drawer
            .scrollbar()
            .filter(|t| x >= 466 && (t.top..=t.top + t.height).contains(&(y as f32)))
        {
            let grab = if (track.thumb..track.thumb + track.length).contains(&(y as f32)) {
                y as f32 - track.thumb
            } else {
                track.length / 2.
            };
            return Action::Thumb(grab.round() as i32);
        }
        let row = y - drawer.top as i32;
        if row >= 0 {
            if drawer.debug && row >= 64 {
                return Action::Inspect(((row - 69).max(0) / 23) as usize);
            }
            if drawer.debug && (32..64).contains(&row) {
                return Action::Filter(((x - 15).clamp(0, 453) * 5 / 454) as usize);
            }
            if !drawer.debug && drawer.controls.len() == 4 {
                if row < 36 {
                    return Action::Analysis(((x - 15).clamp(0, 453) / 114) as usize);
                }
                if let Some(s) = &drawer.strategy {
                    if (43..75).contains(&row) {
                        if (382..470).contains(&x) {
                            return Action::StrategyGoal(u8::from(x >= 426));
                        }
                        if (15..375).contains(&x) && !s.scopes.is_empty() {
                            let width = (360 / s.scopes.len() as i32).min(96);
                            if width > 0 && (x - 15) / width < s.scopes.len() as i32 {
                                return Action::StrategyScope(((x - 15) / width) as u32);
                            }
                        }
                    }
                    if (150..179).contains(&row) && x >= 15 && (x - 15) / 40 < s.views.len() as i32
                    {
                        return Action::StrategyView(((x - 15) / 40) as u32);
                    }
                    if row >= 314 && x >= 427 {
                        return Action::More;
                    }
                    return Action::Ignore;
                }
                if drawer.versions.is_some() {
                    let height = (f.height as f64 * 484. / f.width as f64).round() as i32;
                    if (399..471).contains(&x) && (height - 29..height - 5).contains(&y) {
                        return Action::More;
                    }
                    return if (39..69).contains(&row) && (258..468).contains(&x) {
                        Action::Mode(((x - 258) / 35) as u8)
                    } else {
                        Action::Ignore
                    };
                }
                if let Some(history) = &drawer.history {
                    if (39..69).contains(&row) && (258..468).contains(&x) {
                        return Action::Mode(((x - 258) / 35) as u8);
                    }
                    if (98..198).contains(&row) && (23..461).contains(&x) {
                        let slot = (x - 23) as usize * history.recent.len() / 438;
                        if let Some(bar) = history.recent.get(slot).filter(|b| b.key != 0) {
                            return Action::Compare(bar.key);
                        }
                    }
                    if (207..236).contains(&row) && x >= 390 && history.best != 0 {
                        return Action::Compare(history.best);
                    }
                    if row
                        >= (f.height as f64 * 484. / f.width as f64).round() as i32
                            - drawer.top as i32
                            - 30
                        && x >= 400
                    {
                        return Action::More;
                    }
                    if !drawer.metrics.is_empty()
                        && (39..69).contains(&row)
                        && (158..252).contains(&x)
                    {
                        return Action::Extra;
                    }
                    return Action::Ignore;
                }
                if row
                    >= (f.height as f64 * 484. / f.width as f64).round() as i32
                        - drawer.top as i32
                        - 28
                {
                    return if x >= 399 {
                        Action::More
                    } else {
                        Action::Ignore
                    };
                }
                if drawer.controls[0].1 && (40..68).contains(&row) && x >= 134 {
                    return Action::Series(((x - 134) / 84).min(3) as u8);
                }
                if !drawer.controls[0].1 && row < 67 && !drawer.filters.is_empty() {
                    return Action::Analysis(
                        4 + ((x - 15).clamp(0, 453) as usize * drawer.filters.len() / 454),
                    );
                }
                return Action::Expand;
            }
            return if row >= 32 {
                Action::Expand
            } else if x >= 398 {
                Action::More
            } else if x >= 314 {
                Action::Start
            } else if drawer.debug {
                match x {
                    0..=84 => Action::Freeze,
                    85..=161 => Action::Issues,
                    162..=238 => Action::Replay,
                    _ => Action::Export,
                }
            } else {
                Action::Start
            };
        }
    }
    let lock_y = if f.panel.is_some() { 17 } else { 50 };
    if (417..447).contains(&x) && (y - lock_y).abs() <= 15 {
        return Action::Lock;
    }
    if f.panel.is_none() && (12..94).contains(&x) && (5..32).contains(&y) {
        return Action::Scope(x >= 53);
    }
    Action::Expand
}

impl Input {
    pub fn compact(&self, mode: &str, seconds: u32, locked: bool) -> bool {
        if self.expanded || (!locked && self.down.is_some()) {
            return false;
        }
        let delay = match mode {
            "hover-only" | "hover" => std::time::Duration::from_millis(320),
            "auto-dot" | "auto" => std::time::Duration::from_secs(seconds.max(1) as u64),
            _ => return false,
        };
        self.away_since.is_some_and(|t| t.elapsed() >= delay)
    }

    pub fn update(&mut self, a: Action) {
        if a == Action::Ignore {
            return;
        }
        if a == Action::More {
            self.menu = !self.menu;
            self.auto = false;
            return;
        }
        self.menu = false;
        if matches!(
            a,
            Action::Filter(_)
                | Action::Expand
                | Action::Replay
                | Action::Issues
                | Action::Scroll(_)
                | Action::Freeze
        ) {
            self.selection = None;
        }
        match a {
            Action::Inspect(_) => self.auto = false,
            Action::Expand => {
                if self.expanded {
                    self.filters = Default::default();
                    self.frozen = None;
                    self.issues = false;
                    self.replay = false;
                }
                self.expanded = !self.expanded;
                self.suppress_hover = true;
                self.hover = None;
                self.auto = false;
                self.offset = 0;
            }
            Action::Extra => {
                self.extra = !self.extra;
                self.auto = false;
            }
            Action::StrategyScope(_) | Action::StrategyGoal(_) | Action::StrategyView(_) => {
                match a {
                    Action::StrategyScope(i) => {
                        self.analysis.scope = i;
                        self.analysis.view = 0;
                    }
                    Action::StrategyGoal(i) => self.analysis.goal = i,
                    Action::StrategyView(i) => self.analysis.view = i,
                    _ => unreachable!(),
                }
                self.offset = 0;
                self.analysis_dirty = true;
                self.auto = false;
            }
            Action::Mode(mode) => {
                self.analysis.mode = mode;
                self.analysis.b = 0;
                self.offset = 0;
                self.analysis_dirty = true;
                self.auto = false;
                self.offset = 0;
            }
            Action::Compare(key) => {
                self.analysis.b = key;
                self.offset = 0;
                self.analysis_dirty = true;
                self.auto = false;
            }
            Action::Analysis(i) => {
                self.analysis.change(i);
                self.offset = 0;
                self.analysis_dirty = true;
                self.auto = false;
            }
            Action::Series(i) => {
                self.auto = false;
                self.hidden ^= 1 << i;
            }
            Action::Start => self.offset = 0,
            Action::Scope(today) => {
                self.analysis.today = today;
                self.offset = 0;
                self.analysis_dirty = true;
            }
            Action::Thumb(_) => {}
            Action::Scroll(n) if self.expanded => {
                self.offset = self.offset.saturating_add_signed(n as isize)
            }
            Action::Scroll(_) => {}
            Action::Filter(index) => {
                self.auto = false;
                self.offset = 0;
                self.filters.action = Some(index);
                if index == 4 {
                    self.frozen = None;
                    self.issues = false;
                    self.replay = false;
                }
            }
            Action::Issues => {
                self.auto = false;
                self.issues = !self.issues;
                self.offset = 0;
            }
            Action::Replay => {
                self.auto = false;
                self.replay = !self.replay;
                self.offset = 0;
            }
            Action::Export => {
                if self.export.is_none() {
                    self.pending = Some(a);
                }
            }
            Action::Freeze => {
                self.auto = false;
                if self.filters.archive.is_some() {
                    self.filters = Default::default();
                    self.frozen = None;
                    self.offset = 0;
                    return;
                }
                self.frozen = if self.frozen.is_some() {
                    None
                } else {
                    Some(crate::debug_trace::snapshot())
                };
                self.offset = 0;
            }
            other => self.pending = Some(other),
        }
    }

    pub fn cancel(&mut self, hwnd: HWND) {
        self.down = None;
        self.drag = None;
        // SAFETY: capture is released only by its owner.
        unsafe {
            if GetCapture() == hwnd {
                let _ = ReleaseCapture();
            }
        }
    }

    pub fn pump(
        &mut self,
        hwnd: HWND,
        last: Option<&(Capsule, (i32, i32))>,
        locked: bool,
    ) -> Result<()> {
        let allowed =
            last.is_some() && (!locked || win32_overlay::is_alt_pressed()) && !mouse_guard_armed();
        // SAFETY: hwnd belongs to this thread. SS_NOTIFY on the STATIC popup
        // permits hit testing, WS_EX_TRANSPARENT restores full pass-through.
        unsafe {
            let style = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
            let next = if allowed {
                style & !WS_EX_TRANSPARENT.0
            } else {
                style | WS_EX_TRANSPARENT.0
            };
            if style != next {
                SetWindowLongW(hwnd, GWL_EXSTYLE, next as i32);
                if GetWindowLongW(hwnd, GWL_EXSTYLE) as u32 != next {
                    return Err(E_FAIL.into());
                }
            }
            if !allowed {
                self.cancel(hwnd);
            }
            // Hover only expands the pinned summary. A clicked drawer stays open.
            let mut mouse = POINT::default();
            let inside = allowed
                && GetCursorPos(&mut mouse).is_ok()
                && last.is_some_and(|(f, (x, y))| {
                    (*x..x.saturating_add(f.width as i32)).contains(&mouse.x)
                        && (*y..y.saturating_add(f.height as i32)).contains(&mouse.y)
                });
            if inside {
                self.away_since = None;
            } else {
                self.away_since.get_or_insert_with(std::time::Instant::now);
            }
            self.scroll_hover = matches!(self.down, Some((_, _, Action::Thumb(_))))
                || last.filter(|_| inside).is_some_and(|(f, (x, y))| {
                    let scale = 484. / f.width as f32;
                    f.drawer
                        .as_ref()
                        .and_then(|d| d.scrollbar())
                        .is_some_and(|t| {
                            let v = (mouse.y - y) as f32 * scale;
                            (mouse.x - x) as f32 * scale >= 466.
                                && (t.thumb..=t.thumb + t.length).contains(&v)
                        })
                });
            self.point = last.filter(|_| inside).and_then(|(f, (x, y))| {
                let drawer = f.drawer.as_ref()?;
                let n = drawer.trend.len().checked_sub(1)?;
                let scale = 484. / f.width as f64;
                let u = (mouse.x - x) as f64 * scale;
                let v = (mouse.y - y) as f64 * scale - drawer.top as f64;
                ((40.0..=444.0).contains(&u) && (68.0..=179.0).contains(&v))
                    .then(|| (((u - 61.) / 362.).clamp(0., 1.) * n as f64).round() as usize)
            });
            if !inside && self.down.is_none() {
                self.suppress_hover = false;
                self.hover = None;
                if self.auto {
                    self.expanded = false;
                    self.auto = false;
                    self.offset = 0;
                }
            } else if inside
                && !self.suppress_hover
                && self.down.is_none()
                && !self.expanded
                && self.hover.is_none()
            {
                self.hover = Some(std::time::Instant::now());
            } else if inside
                && !self.expanded
                && self.down.is_none()
                && self
                    .hover
                    .is_some_and(|start| start.elapsed().as_millis() >= 350)
            {
                self.auto = true;
                self.expanded = true;
            }
            self.filters.keyboard(hwnd, allowed)?;
            let mut msg = MSG::default();
            for _ in 0..64 {
                if !PeekMessageW(&mut msg, Some(hwnd), 0, 0, PM_REMOVE).as_bool() {
                    break;
                }
                if msg.hwnd != hwnd {
                    let _ = TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                    continue;
                }
                let Some((f, pos)) = last else {
                    DispatchMessageW(&msg);
                    continue;
                };
                let p = msg.pt;
                let scale = f.width as f64 / 484.;
                let x = ((p.x - pos.0) as f64 / scale) as i32;
                let y = ((p.y - pos.1) as f64 / scale) as i32;
                match msg.message {
                    WM_LBUTTONDOWN | WM_LBUTTONDBLCLK if allowed => {
                        self.down = Some((p, *pos, hit(f, x, y)));
                        self.drag = None;
                        SetCapture(hwnd);
                    }
                    WM_MOUSEMOVE | WM_LBUTTONUP if allowed && self.down.is_some() => {
                        if let Some((start, origin, pressed)) = self.down {
                            if let Action::Thumb(grab) = pressed {
                                if let Some(t) = f.drawer.as_ref().and_then(|d| d.scrollbar()) {
                                    self.offset = (((y - grab) as f32 - t.top)
                                        / (t.height - t.length)
                                        * t.max as f32)
                                        .round()
                                        .clamp(0., t.max as f32)
                                        as usize;
                                    self.selection = None;
                                }
                                if msg.message == WM_LBUTTONUP {
                                    self.cancel(hwnd);
                                }
                                continue;
                            }
                            let delta = (p.x - start.x, p.y - start.y);
                            if self.drag.is_some() || delta.0.abs().max(delta.1.abs()) >= 4 {
                                self.drag = Some((origin.0 + delta.0, origin.1 + delta.1));
                            }
                            if msg.message == WM_LBUTTONUP {
                                let action = self
                                    .drag
                                    .map_or_else(|| hit(f, x, y), |(a, b)| Action::Drag(a, b));
                                self.cancel(hwnd);
                                if matches!(action, Action::Drag(..)) || pressed == action {
                                    if let (Action::Inspect(i), Some(drawer)) = (action, &f.drawer)
                                    {
                                        if let Some((label, _)) = drawer.rows.get(i) {
                                            self.selection = Some((
                                                label.clone(),
                                                drawer.details.get(i).cloned().unwrap_or_default(),
                                            ));
                                        }
                                    }
                                    self.update(action);
                                }
                            }
                        }
                    }
                    WM_MOUSEWHEEL if allowed => {
                        if let Some(t) = f.drawer.as_ref().and_then(|d| d.scrollbar()) {
                            self.wheel -= (msg.wParam.0 >> 16) as i16 as i32;
                            let steps = self.wheel / 120;
                            self.wheel %= 120;
                            if steps != 0 {
                                self.update(Action::Scroll(steps));
                                self.offset = self.offset.min(t.max);
                            }
                        }
                    }
                    WM_CANCELMODE => self.cancel(hwnd),
                    _ => {
                        DispatchMessageW(&msg);
                    }
                }
            }
            if self.down.is_some()
                && (GetCapture() != hwnd || GetAsyncKeyState(VK_LBUTTON.0 as i32) >= 0)
            {
                if let Some((x, y)) = self.drag {
                    self.pending = Some(Action::Drag(x, y));
                }
                self.cancel(hwnd);
            }
        }
        Ok(())
    }
}

pub(super) fn desktop_drop(x: i32, y: i32, w: i32, h: i32, debug: bool) -> (f64, f64) {
    let area = super::super::work_area_for_point(x + w / 2, y + h / 2);
    let left = x.clamp(area.left, (area.right - w).max(area.left));
    let top = y.clamp(area.top, (area.bottom - h).max(area.top));
    ((left + if debug { w / 2 } else { 0 }) as f64, top as f64)
}

impl Host {
    pub(super) fn send(&mut self, app: &AppHandle, debug: bool, desktop: bool, anchor: ScreenRect) {
        if !debug && self.last.is_some() && self.input.analysis_dirty {
            self.input.analysis_dirty = app
                .emit_to("main", "island-native-analysis", self.input.analysis)
                .is_err();
        }
        if self.input.pending == Some(Action::Export) && debug {
            return;
        }
        let Some(a) = self.input.pending.take() else {
            return;
        };
        let Some((frame, _)) = &self.last else {
            return;
        };
        let prefix = if debug { "debug" } else { "fishing" };
        let (event, payload) = match a {
            Action::Lock => ("lock", json!({"clickThroughLocked":!frame.locked})),
            Action::Drag(x, y) => {
                let w = frame.width as i32;
                let h = frame.height as i32;
                let (cx, cy) = if desktop {
                    desktop_drop(x, y, w, h, debug)
                } else {
                    super::super::compute_custom_drag_offset(anchor, x, y, w, h, self.scale)
                };
                if self.input.preview && !desktop {
                    self.input.preview_pos = Some((cx, cy));
                    return;
                }
                (
                    "position",
                    json!({"desktop":desktop,"placementMode":if desktop {"desktop"}else{"game"},"position":"custom","customX":cx,"customY":cy}),
                )
            }
            _ => return,
        };
        let _ = app.emit_to(
            "main",
            &format!("{prefix}-overlay-{event}-changed"),
            payload,
        );
    }
}

#[test]
fn analysis_coalesces_clicks_without_losing_window_actions() {
    let mut input = Input::default();
    for action in [
        Action::Lock,
        Action::Analysis(1),
        Action::Compare(1),
        Action::Compare(2),
        Action::Scope(true),
    ] {
        input.update(action);
    }
    assert_eq!(input.pending, Some(Action::Lock));
    assert!(input.analysis_dirty && input.analysis.today);
    assert_eq!(input.analysis.b, 2);
    for _ in 0..6 {
        input.update(Action::Analysis(4));
    }
    assert_eq!((input.analysis.mode, input.analysis.b), (0, 0));
    for i in [3, 5, 6, 4] {
        input.update(Action::Analysis(i));
    }
    assert_eq!(
        serde_json::to_value(input.analysis).unwrap(),
        json!({
            "tab":3, "mode":0, "b":0, "scope":1, "goal":1, "view":0, "today":true
        })
    );
}

#[test]
fn compact_only_after_idle_and_even_when_locked_but_not_open() {
    let mut input = Input::default();
    assert!(!input.compact("hover-only", 15, false));
    input.away_since = Some(std::time::Instant::now() - std::time::Duration::from_secs(2));
    assert!(input.compact("hover-only", 15, false));
    assert!(input.compact("hover", 15, false));
    assert!(input.compact("auto-dot", 1, false));
    assert!(!input.compact("auto", 15, false));
    assert!(!input.compact("never", 1, false));
    assert!(!input.compact("pinned-header", 1, false));
    assert!(input.compact("hover", 1, true));
    assert!(input.compact("auto-dot", 1, true));
    input.offset = 42;
    input.update(Action::Ignore);
    assert_eq!(input.offset, 42);
    input.expanded = true;
    assert!(!input.compact("hover", 1, false));
    input.update(Action::More);
    assert!(input.menu && input.pending.is_none());
    input.offset = 10;
    input.update(Action::Start);
    assert!(!input.menu && input.offset == 0);
}
