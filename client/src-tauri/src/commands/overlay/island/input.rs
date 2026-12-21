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
    Tab(usize),
    Scroll(i32),
    Drag(i32, i32),
    Freeze,
    Issues,
    Replay,
    Export,
}

type TraceSnapshot = (Vec<std::sync::Arc<serde_json::Value>>, u64);

#[derive(Default)]
pub(super) struct Input {
    down: Option<(POINT, (i32, i32), Action)>,
    pub drag: Option<(i32, i32)>,
    pub expanded: bool,
    pub hover: Option<std::time::Instant>,
    pub auto: bool,
    pub suppress_hover: bool,
    pub page: usize,
    pub tab: usize,

    pub issues: bool,
    pub replay: bool,
    pub export: Option<std::sync::mpsc::Receiver<bool>>,
    pub exported: Option<bool>,
    pub frozen: Option<TraceSnapshot>,
    pub pending: Option<Action>,
    pub scene: String,
}

pub(super) fn hit(f: &Capsule, x: i32, y: i32) -> Action {
    if let Some(drawer) = &f.drawer {
        let row = y - drawer.top as i32;
        if row >= 0 {
            return if row >= 32 {
                Action::Expand
            } else if x >= 398 {
                Action::More
            } else if x >= 356 {
                Action::Scroll(1)
            } else if x >= 314 {
                Action::Scroll(-1)
            } else if drawer.debug {
                match x {
                    0..=84 => Action::Freeze,
                    85..=161 => Action::Issues,
                    162..=238 => Action::Replay,
                    _ => Action::Export,
                }
            } else {
                Action::Tab(usize::from(x >= 154))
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
    pub fn update(&mut self, a: Action) {
        match a {
            Action::Expand => {
                if self.expanded {
                    self.frozen = None;
                    self.issues = false;
                    self.replay = false;
                }
                self.expanded = !self.expanded;
                self.suppress_hover = true;
                self.hover = None;
                self.auto = false;
                self.page = 0;
            }
            Action::Tab(i) => {
                self.tab = i;
                self.page = 0;
            }
            Action::Scope(today) => {
                self.pending = Some(Action::Scope(today));
                self.page = 0;
            }
            Action::Scroll(n) if self.expanded => {
                self.page = self.page.saturating_add_signed(n as isize)
            }
            Action::Scroll(_) => {}
            Action::Issues => {
                self.auto = false;
                self.issues = !self.issues;
                self.page = 0;
            }
            Action::Replay => {
                self.auto = false;
                self.replay = !self.replay;
                self.page = 0;
            }
            Action::Export => {
                if self.export.is_none() {
                    self.pending = Some(a);
                }
            }
            Action::Freeze => {
                self.auto = false;
                self.frozen = if self.frozen.is_some() {
                    None
                } else {
                    Some(crate::debug_trace::snapshot())
                };
                self.page = 0;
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
        let allowed = (!locked || win32_overlay::is_alt_pressed()) && !mouse_guard_armed();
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
            if !inside && self.down.is_none() {
                self.suppress_hover = false;
                self.hover = None;
                if self.auto {
                    self.expanded = false;
                    self.auto = false;
                    self.page = 0;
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
            let mut msg = MSG::default();
            for _ in 0..64 {
                if !PeekMessageW(&mut msg, Some(hwnd), 0, 0, PM_REMOVE).as_bool() {
                    break;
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
                                    self.update(action);
                                }
                            }
                        }
                    }
                    WM_MOUSEWHEEL if allowed => {
                        self.update(Action::Scroll(if (msg.wParam.0 >> 16) as i16 > 0 {
                            -1
                        } else {
                            1
                        }))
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

impl Host {
    pub(super) fn send(&mut self, app: &AppHandle, debug: bool, desktop: bool, anchor: ScreenRect) {
        if self.input.pending == Some(Action::Export) && debug {
            return;
        }
        let Some(a) = self.input.pending.take() else {
            return;
        };
        let Some((frame, _)) = &self.last else {
            return;
        };
        if let Action::Scope(today) = a {
            let _ = app.emit_to("main", "island-native-today", today);
            return;
        }
        let prefix = if debug { "debug" } else { "fishing" };
        let (event, payload) = match a {
            Action::More => {
                self.fallback();
                return;
            }
            Action::Lock => ("lock", json!({"clickThroughLocked":!frame.locked})),
            Action::Drag(x, y) => {
                let w = frame.width as i32;
                let h = frame.height as i32;
                let (cx, cy) = if desktop {
                    let area = super::super::work_area_for_point(x + w / 2, y + h / 2);
                    let left = x.clamp(area.left, (area.right - w).max(area.left));
                    let top = y.clamp(area.top, (area.bottom - h).max(area.top));
                    ((left + if debug { w / 2 } else { 0 }) as f64, top as f64)
                } else {
                    super::super::compute_custom_drag_offset(anchor, x, y, w, h, self.scale)
                };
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
