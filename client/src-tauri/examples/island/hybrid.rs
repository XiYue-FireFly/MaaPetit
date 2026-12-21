//! Legacy child-window comparison path for the isolated replay executable only.
use crate::native::{present, render, Capsule};
use tauri::WebviewWindow;
use windows::{
    core::{w, Result},
    Win32::{Foundation::HWND, UI::WindowsAndMessaging::*},
};

pub const INIT: &str = "window.__MAAPETIT_NATIVE_CAPSULE__ = true;";
pub fn enabled() -> bool {
    std::env::var_os("MAAPETIT_NATIVE_CAPSULE").is_some_and(|v| v == "1")
}

fn surface(parent: HWND, frame: Option<&Capsule>) -> Result<()> {
    let title = w!("MaaPetit.NativeCapsule");
    // SAFETY: always on the owning UI thread. The child is presentation only.
    // Windows tears it down with the parent, including on abnormal overlay closure.
    unsafe {
        let child = FindWindowExW(Some(parent), None, w!("STATIC"), title).ok();
        let Some(frame) = frame.filter(|f| f.valid()) else {
            if let Some(child) = child {
                // Hide before release. Even if destruction fails a stale surface must not obscure controls.
                let _ = ShowWindow(child, SW_HIDE);
                DestroyWindow(child)?;
            }
            return Ok(());
        };
        let child = match child {
            Some(h) => h,
            None => CreateWindowExW(
                WS_EX_LAYERED | WS_EX_NOACTIVATE | WS_EX_TRANSPARENT,
                w!("STATIC"),
                title,
                WS_CHILD,
                0,
                0,
                1,
                1,
                Some(parent),
                None,
                None,
                None,
            )?,
        };
        let outcome = render(frame)
            .and_then(|pixels| present(child, frame, &pixels))
            .and_then(|()| {
                SetWindowPos(
                    child,
                    Some(HWND_TOP),
                    0,
                    0,
                    0,
                    0,
                    SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
                )
            });
        if outcome.is_err() {
            let _ = ShowWindow(child, SW_HIDE);
            let _ = DestroyWindow(child);
        }
        outcome
    }
}

#[tauri::command]
pub async fn native_capsule(window: WebviewWindow, frame: Option<Capsule>) -> bool {
    if window.label() != "fishing-overlay" || !enabled() {
        return false;
    }
    let (send, recv) = tokio::sync::oneshot::channel();
    let owner = window.clone();
    if window
        .run_on_main_thread(move || {
            let ok = owner.hwnd().is_ok_and(|parent| {
                let valid = frame.as_ref().is_none_or(Capsule::valid);
                surface(parent, frame.as_ref()).is_ok() && valid
            });
            let _ = send.send(ok);
        })
        .is_err()
    {
        return false;
    }
    recv.await.unwrap_or(false)
}
