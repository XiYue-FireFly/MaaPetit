//! Experimental paint surface. The existing top-level HWND owns capture protection,
//! placement, hit testing, z-order and lifetime. Never create another top-level island.
#[path = "paint.rs"]
mod paint;

use serde::Deserialize;
use tauri::WebviewWindow;
use windows::{
    core::{w, Result},
    Win32::{
        Foundation::{COLORREF, HWND, POINT, SIZE},
        Graphics::Gdi::*,
        UI::WindowsAndMessaging::*,
    },
};

pub const INIT: &str = "window.__MAAPETIT_NATIVE_CAPSULE__ = true;";
pub fn enabled() -> bool {
    cfg!(feature = "native-capsule")
        && std::env::var_os("MAAPETIT_NATIVE_CAPSULE").is_some_and(|v| v == "1")
}

#[derive(Deserialize)]
pub struct Capsule {
    pub(super) width: u32,
    pub(super) height: u32,
    pub(super) theme: String,
    pub(super) opacity: f32,
    pub(super) today: bool,
    pub(super) locked: bool,
    pub(super) show_dot: bool,
    pub(super) danger: bool,
    pub(super) session: String,
    pub(super) version: String,
    pub(super) delta: String,
    pub(super) labels: [String; 4],
    pub(super) values: [String; 4],
    pub(super) status: String,
    pub(super) detail: String,
    pub(super) progress: f32,
    pub(super) accent: u32,
}

impl Capsule {
    fn valid(&self) -> bool {
        (120..=4096).contains(&self.width)
            && (32..=1024).contains(&self.height)
            && (0.0..=1.0).contains(&self.progress)
            && (0.45..=0.95).contains(&self.opacity)
            && matches!(self.theme.as_str(), "dark" | "light" | "aurora")
            && self
                .labels
                .iter()
                .chain(&self.values)
                .chain([
                    &self.session,
                    &self.version,
                    &self.delta,
                    &self.status,
                    &self.detail,
                ])
                .all(|s| s.len() <= 1024)
    }
}

// A temporary top-down DIB. Never keep an HDC or a selected bitmap across calls.
pub(super) fn present(hwnd: HWND, frame: &Capsule, pixels: &[u8]) -> Result<()> {
    let (cx, cy) = (frame.width as i32, frame.height as i32);
    let info = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: cx,
            biHeight: -cy,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        },
        ..Default::default()
    };
    // SAFETY: validated dimensions bound the DIB size. The bitmap owns bits until
    // DeleteObject, and UpdateLayeredWindow copies the data synchronously.
    unsafe {
        let mut bits = std::ptr::null_mut();
        let bitmap = CreateDIBSection(None, &info, DIB_RGB_COLORS, &mut bits, None, 0)?;
        let dc = CreateCompatibleDC(None);
        let result = (|| {
            if bits.is_null() || dc.is_invalid() || pixels.len() != (cx * cy * 4) as usize {
                return Err(windows::core::Error::from_win32());
            }
            std::ptr::copy_nonoverlapping(pixels.as_ptr(), bits.cast(), pixels.len());
            let old = SelectObject(dc, bitmap.into());
            if old.is_invalid() {
                return Err(windows::core::Error::from_win32());
            }
            let blend = BLENDFUNCTION {
                BlendOp: AC_SRC_OVER as u8,
                BlendFlags: 0,
                SourceConstantAlpha: 255,
                AlphaFormat: AC_SRC_ALPHA as u8,
            };
            let outcome = UpdateLayeredWindow(
                hwnd,
                None,
                Some(&POINT::default()),
                Some(&SIZE { cx, cy }),
                Some(dc),
                Some(&POINT::default()),
                COLORREF(0),
                Some(&blend),
                ULW_ALPHA,
            );
            SelectObject(dc, old);
            outcome
        })();
        if !dc.is_invalid() {
            let _ = DeleteDC(dc);
        }
        let _ = DeleteObject(bitmap.into());
        result
    }
}

pub(super) fn render(frame: &Capsule) -> Result<Vec<u8>> {
    // Fault injection is confined to opt-in builds. The device case fails after
    // the first successful paint so the cleanup path owns an existing surface.
    #[cfg(feature = "native-capsule")]
    {
        use std::sync::atomic::{AtomicBool, Ordering};
        static STARTED: AtomicBool = AtomicBool::new(false);
        let fault = std::env::var("MAAPETIT_CAPSULE_FAULT").unwrap_or_default();
        if fault == "init" || (fault == "device" && STARTED.load(Ordering::Relaxed)) {
            return Err(windows::Win32::Foundation::E_FAIL.into());
        }
        let pixels = paint::paint(frame)?;
        STARTED.store(true, Ordering::Relaxed);
        Ok(pixels)
    }
    #[cfg(not(feature = "native-capsule"))]
    paint::paint(frame)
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

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> Capsule {
        Capsule {
            width: 484,
            height: 115,
            theme: "dark".into(),
            opacity: 0.94,
            locked: false,
            today: false,
            show_dot: false,
            danger: false,
            session: "本次自动化待开始".into(),
            version: String::new(),
            delta: String::new(),
            labels: ["已钓鱼数", "实际效率", "预估效率", "预计收益"].map(String::from),
            values: ["0条", "—/时", "—/时", "—"].map(String::from),
            status: "待机中".into(),
            detail: "开始自动钓鱼后将实时展示抛竿、瞄准、收线与巡逻状态".into(),
            progress: 0.0,
            accent: 0x94a3b8,
        }
    }

    #[test]
    fn invalid_dimensions_and_unbounded_text_never_reach_dib() {
        let mut f = sample();
        assert!(f.valid());
        f.width = u32::MAX;
        assert!(!f.valid());
        f.width = 484;
        f.detail = "x".repeat(1025);
        assert!(!f.valid());
    }

    #[test]
    fn premultiplied_capsules_have_transparent_corners_across_themes_and_dpi() {
        let mut f = sample();
        for scale in [100, 125, 150, 175] {
            f.width = 484 * scale / 100;
            f.height = (115 * scale + 50) / 100;
            for theme in ["light", "dark", "aurora"] {
                f.theme = theme.into();
                f.detail = "Long text · 超长文本 ".repeat(18);
                let pixels = paint::paint(&f).unwrap();
                assert_eq!(pixels.len(), (4 * f.width * f.height) as usize);
                assert_eq!(pixels[3], 0);
                assert!(pixels
                    .as_chunks::<4>()
                    .0
                    .iter()
                    .all(|p| p[0] <= p[3] && p[1] <= p[3] && p[2] <= p[3]));
                assert!(pixels.as_chunks::<4>().0.iter().any(|p| p[3] > 200));
            }
        }
    }
}
