//! Each coordinator owns its own Win32 popup. No shared HWND, event bus or ledger.
use super::{
    fishing::native::{self, Capsule},
    mouse_guard_armed, win32_overlay, ScreenRect,
};
use windows::{
    core::{w, Result},
    Win32::{
        Foundation::{E_FAIL, HWND, POINT},
        UI::{HiDpi::GetDpiForWindow, WindowsAndMessaging::*},
    },
};

pub(super) mod business;
pub(super) mod diagnostics;

pub(super) fn enabled() -> bool {
    static ENABLED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *ENABLED.get_or_init(|| {
        !std::env::var_os("MAAPETIT_ISLAND_RENDERER").is_some_and(|v| v == "webview")
    })
}

struct Popup(HWND);

impl Drop for Popup {
    fn drop(&mut self) {
        // SAFETY: Popup never leaves its creator thread. Hide even if destruction fails.
        unsafe {
            let _ = ShowWindow(self.0, SW_HIDE);
            let _ = DestroyWindow(self.0);
        }
    }
}

#[derive(Default)]
pub(super) struct Host {
    popup: Option<Popup>,
    last: Option<(Capsule, (i32, i32))>,
    protected: Option<bool>,
    fallback: bool,
}

impl Host {
    pub(super) fn fallback(&mut self) {
        self.hide();
        // Sticky until this coordinator exits. Never rebuild over a live WebView.
        self.fallback = true;
    }
    pub(super) fn available(&self) -> bool {
        !self.fallback && enabled()
    }
    pub(super) fn hide(&mut self) {
        self.popup.take();
        self.last = None;
        self.protected = None;
    }

    pub(super) fn show(
        &mut self,
        mut frame: Capsule,
        anchor: ScreenRect,
        avoid: Option<ScreenRect>,
        protect: bool,
        position: impl Fn(i32, i32, f64) -> (i32, i32),
    ) -> Result<()> {
        let (x, y) = position(484, frame.height as i32, 1.);
        // SAFETY: standard STATIC class, no custom callback. All operations, including
        // message dispatch and teardown, execute on the coordinator owning this popup.
        unsafe {
            if self.popup.is_none() {
                self.popup = Some(Popup(CreateWindowExW(
                    WS_EX_LAYERED | WS_EX_NOACTIVATE | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW,
                    w!("STATIC"),
                    w!("MaaPetit Island"),
                    WS_POPUP,
                    x,
                    y,
                    1,
                    1,
                    None,
                    None,
                    None,
                    None,
                )?));
            }
            let hwnd = self.popup.as_ref().ok_or(E_FAIL)?.0;
            let mut msg = MSG::default();
            for _ in 0..64 {
                if !PeekMessageW(&mut msg, Some(hwnd), 0, 0, PM_REMOVE).as_bool() {
                    break;
                }
                DispatchMessageW(&msg);
            }
            if !IsWindow(Some(hwnd)).as_bool() {
                return Err(E_FAIL.into());
            }
            if self.protected != Some(protect) {
                let _ = ShowWindow(hwnd, SW_HIDE);
                SetWindowDisplayAffinity(
                    hwnd,
                    if protect {
                        WDA_EXCLUDEFROMCAPTURE
                    } else {
                        WDA_NONE
                    },
                )?;
                self.protected = Some(protect);
                self.last = None;
            }
            let dpi = GetDpiForWindow(hwnd);
            if !(48..=768).contains(&dpi) {
                return Err(E_FAIL.into());
            }
            let scale = dpi as f64 / 96.;
            let fit = scale
                .min(anchor.width() as f64 / 484.)
                .min(anchor.height() as f64 / frame.height as f64);
            frame.width = (484. * fit).round() as u32;
            frame.height = (frame.height as f64 * fit).round() as u32;
            if !frame.valid() {
                return Err(E_FAIL.into());
            }
            let (width, height) = (frame.width as i32, frame.height as i32);
            let pos = position(width, height, scale);
            let area = ScreenRect {
                left: pos.0,
                top: pos.1,
                right: pos.0.saturating_add(width),
                bottom: pos.1.saturating_add(height),
            };
            if avoid.is_some_and(|game| super::rects_overlap(game, area)) {
                let _ = ShowWindow(hwnd, SW_HIDE);
                self.last = None;
                return Ok(());
            }
            let mut mouse = POINT::default();
            if (!frame.locked || win32_overlay::is_alt_pressed())
                && !mouse_guard_armed()
                && GetCursorPos(&mut mouse).is_ok()
                && (area.left.saturating_sub(10)..area.right.saturating_add(10)).contains(&mouse.x)
                && (area.top.saturating_sub(10)..area.bottom.saturating_add(10)).contains(&mouse.y)
            {
                // Transfer to the interactive backend before the pointer enters the controls.
                self.fallback();
                return Ok(());
            }
            if !self.last.as_ref().is_some_and(|(old, _)| old == &frame) {
                let pixels = native::render(&frame).or_else(|_| native::render(&frame))?;
                native::present_at(hwnd, &frame, &pixels, POINT { x: pos.0, y: pos.1 })?;
            }
            if !IsWindowVisible(hwnd).as_bool() || self.last.as_ref().is_none_or(|(_, p)| *p != pos)
            {
                SetWindowPos(
                    hwnd,
                    Some(HWND_TOPMOST),
                    pos.0,
                    pos.1,
                    0,
                    0,
                    SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
                )?;
            }
            self.last = Some((frame, pos));
            Ok(())
        }
    }
}

#[cfg(test)]
mod tests;
