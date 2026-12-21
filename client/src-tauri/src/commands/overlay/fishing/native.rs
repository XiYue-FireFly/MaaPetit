//! Shared Direct2D raster and protected popup presentation.
#[path = "paint.rs"]
mod paint;

use serde::Deserialize;
use windows::{
    core::Result,
    Win32::{
        Foundation::{COLORREF, HWND, POINT, SIZE},
        Graphics::Gdi::*,
        UI::WindowsAndMessaging::*,
    },
};

#[derive(Clone, PartialEq, Deserialize, Default)]
pub struct Capsule {
    #[serde(skip)]
    pub(crate) drawer: Option<Drawer>,
    #[serde(skip)]
    pub(crate) panel: Option<Panel>,
    pub(crate) width: u32,
    pub(crate) height: u32,
    pub(crate) theme: String,
    pub(crate) opacity: f32,
    pub(crate) today: bool,
    pub(crate) locked: bool,
    pub(crate) show_dot: bool,
    pub(crate) danger: bool,
    pub(crate) session: String,
    pub(crate) version: String,
    pub(crate) delta: String,
    pub(crate) labels: [String; 4],
    pub(crate) values: [String; 4],
    pub(crate) status: String,
    pub(crate) detail: String,
    pub(crate) progress: f32,
    pub(crate) accent: u32,
}

#[derive(Clone, PartialEq)]
// The standalone fishing replay includes this file without the production panel builders.
#[cfg_attr(feature = "island-replay", allow(dead_code))]
pub(crate) enum Panel {
    Harvest { metrics: Vec<(String, String)> },
    Debug { rows: Vec<(String, bool)> },
}

#[derive(Clone, PartialEq, Default, serde::Deserialize)]
pub(crate) struct History {
    pub count: usize,
    pub average: f32,
    pub mode: usize,
    pub best: u64,
    pub recent: Vec<Recent>,
    pub names: Vec<[String; 2]>,
}

#[derive(Clone, PartialEq, serde::Deserialize)]
pub(crate) struct Recent {
    pub key: u64,
    pub cph: f32,
    pub time: String,
    pub selected: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Metric {
    pub label: &'static str,
    pub values: [String; 2],
    pub bars: [f32; 2],
    pub delta: String,
    pub improvement: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct VersionList {
    pub cards: Vec<VersionCard>,
    pub offset: usize,
    pub count: usize,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct VersionCard {
    pub title: String,
    pub summary: String,
    pub rate: String,
    pub detail: String,
    pub fraction: f32,
    pub best: bool,
    pub delta: Option<f64>,
}

#[derive(Default, Clone, PartialEq, serde::Deserialize)]
#[serde(default)]
pub(crate) struct StrategyPanel {
    pub scopes: Vec<String>,
    pub scope: usize,
    pub views: Vec<String>,
    pub view: usize,
    pub rows: Vec<[String; 4]>,
    pub header: [String; 5],
    pub minimum: String,
    pub goal: usize,
    pub offset: usize,
    pub count: usize,
}

#[derive(Clone, PartialEq,Default)]
pub(crate) struct Drawer {
    pub details: Vec<String>,
    pub selection: Option<(String,String)>,
    pub filters: Vec<String>,
    pub trend: Vec<[f32;5]>,
    pub history: Option<History>,
    pub versions: Option<VersionList>,
    pub strategy: Option<StrategyPanel>,
    pub mode: usize,
    pub metrics: Vec<Metric>,
    pub hidden: u8,
    pub point: Option<usize>,
    pub top:u32,
    pub debug:bool,
    pub controls:Vec<(String,bool)>,
    pub rows:Vec<(String,bool)>,
    pub offset:usize,
    pub count:usize,
    pub capacity:usize,
    pub status:String,
    pub scroll_hover: bool,
    pub menu: bool,
    pub more:String,
}

impl Capsule {
    pub(crate) fn compact(&self) -> bool {
        self.show_dot && self.width == self.height
    }

    pub(crate) fn valid(&self) -> bool {
        (self.compact() || (120..=4096).contains(&self.width))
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
#[cfg(feature = "island-replay")]
pub(crate) fn present(hwnd: HWND, frame: &Capsule, pixels: &[u8]) -> Result<()> {
    present_at(hwnd, frame, pixels, POINT::default())
}

pub(crate) fn present_at(hwnd: HWND, frame: &Capsule, pixels: &[u8], position: POINT) -> Result<()> {
    present_dib(hwnd, frame, Some(pixels), position)
}

// Device-independent, read-only status when Direct2D/DirectWrite cannot start.
// Use the same protected popup, never a second window or an unprotected DC.
#[cfg_attr(feature = "island-replay", allow(dead_code))]
pub(crate) fn present_basic(hwnd: HWND, frame: &Capsule, position: POINT) -> Result<()> {
    present_dib(hwnd, frame, None, position)
}

fn present_dib(hwnd: HWND, frame: &Capsule, pixels: Option<&[u8]>, position: POINT) -> Result<()> {
    if !frame.valid() {
        return Err(windows::Win32::Foundation::E_FAIL.into());
    }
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
            if bits.is_null() || dc.is_invalid() || pixels.is_some_and(|p| p.len() != (cx * cy * 4) as usize) {
                return Err(windows::core::Error::from_win32());
            }
            let old = SelectObject(dc, bitmap.into());
            if old.is_invalid() {
                return Err(windows::core::Error::from_win32());
            }
            if let Some(pixels) = pixels {
                std::ptr::copy_nonoverlapping(pixels.as_ptr(), bits.cast(), pixels.len());
            } else {
                let count = (cx * cy) as usize;
                std::slice::from_raw_parts_mut(bits.cast::<u32>(), count).fill(0xff172438);
                let _ = SetBkMode(dc, TRANSPARENT);
                let _ = SetTextColor(dc, COLORREF(0xffffff));
                let mut area = windows::Win32::Foundation::RECT {
                    left: 6, top: 0, right: cx - 6, bottom: cy,
                };
                let mut label: Vec<u16> = format!("{}   {}   {}", frame.session, frame.status, frame.values.join("   "))
                    .encode_utf16().collect();
                let drawn = DrawTextW(dc, &mut label, &mut area, DT_SINGLELINE | DT_VCENTER | DT_END_ELLIPSIS | DT_NOPREFIX);
                let flushed = GdiFlush().as_bool();
                if !flushed || drawn == 0 {
                    SelectObject(dc, old);
                    return Err(windows::Win32::Foundation::E_FAIL.into());
                }
                for pixel in std::slice::from_raw_parts_mut(bits.cast::<u32>(), count) {
                    *pixel |= 0xff000000;
                }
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
                Some(&position),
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

pub(crate) fn render(frame: &Capsule) -> Result<Vec<u8>> {
    // Fault injection is confined to opt-in builds. The device case fails after
    // the first successful paint so the cleanup path owns an existing surface.
    #[cfg(feature = "island-replay")]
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
    #[cfg(not(feature = "island-replay"))]
    paint::paint(frame)
}

#[derive(Clone, Copy)]
pub(crate) struct Scrollbar {
    pub top: f32,
    pub height: f32,
    pub thumb: f32,
    pub length: f32,
    pub max: usize,
}

impl Drawer {
    pub(crate) fn scrollbar(&self) -> Option<Scrollbar> {
        let (offset,count,limit,start,height) = if let Some(v)=&self.versions {
            (v.offset,v.count,4,71.,298.)
        } else if let Some(s)=&self.strategy {
            (s.offset,s.count,5,181.,134.)
        } else {
            let start=if self.debug {69.} else if self.controls.len()==4 {215.} else {33.};
            (self.offset,self.count,self.capacity,start,184.)
        };
        if count<=limit || limit==0 {return None;}
        let top=self.top as f32+start;
        let length=(height*limit as f32/count as f32).max(16.);
        let max=count-limit;
        let thumb=top+(height-length)*offset.min(max) as f32/max as f32;
        Some(Scrollbar{top,height,thumb,length,max})
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> Capsule {
        Capsule {
            drawer: None, panel: None,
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
