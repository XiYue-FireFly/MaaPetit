//! Dedicated Win32 surface for the synthetic fixture. No WebviewWindowBuilder.
use crate::ledger::Snapshot;
use crate::native::{present, render, Capsule};
use windows::{
    core::{w, Result},
    Win32::{
        Foundation::{E_FAIL, HWND},
        UI::{HiDpi::GetDpiForWindow, WindowsAndMessaging::*},
    },
};

struct Window(HWND);
impl Drop for Window {
    fn drop(&mut self) {
        // SAFETY: created and dropped on the Tauri UI thread. Never transferred.
        unsafe {
            let _ = DestroyWindow(self.0);
        }
    }
}

#[derive(Default)]
pub struct Surface {
    window: Option<Window>,
    last: Option<(Snapshot, bool, u32)>,
    pub draws: u32,
}

impl Surface {
    pub fn visible(&self) -> bool {
        self.window
            .as_ref()
            .is_some_and(|w| unsafe { IsWindowVisible(w.0).as_bool() })
    }
    pub fn close(&mut self) {
        self.window.take();
        self.last = None;
    }
    pub fn update(&mut self, visible: bool, active: bool, data: Snapshot) -> Result<()> {
        // SAFETY: all HWND operations happen serially on the owner thread.
        unsafe {
            if !visible {
                if let Some(window) = &self.window {
                    let _ = ShowWindow(window.0, SW_HIDE);
                }
                self.last = None;
                return Ok(());
            }
            if self.window.is_none() {
                let window = Window(CreateWindowExW(
                    WS_EX_LAYERED | WS_EX_NOACTIVATE | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW,
                    w!("STATIC"),
                    w!("MaaPetit · Rust replay"),
                    WS_POPUP,
                    0,
                    0,
                    1,
                    1,
                    None,
                    None,
                    None,
                    None,
                )?);
                SetWindowDisplayAffinity(window.0, WDA_EXCLUDEFROMCAPTURE)?;
                self.window = Some(window);
            }
            let hwnd = self.window.as_ref().ok_or(E_FAIL)?.0;
            let dpi = GetDpiForWindow(hwnd);
            if !(48..=768).contains(&dpi) {
                return Err(E_FAIL.into());
            }
            if self.last == Some((data, active, dpi)) && self.visible() {
                return Ok(());
            }
            let width = (484 * dpi + 48) / 96;
            let height = (115 * dpi + 48) / 96;
            let frame = Capsule {
                width,
                height,
                theme: "dark".into(),
                opacity: 0.94,
                today: false,
                locked: true,
                show_dot: false,
                danger: false,
                session: "海岸钓鱼 · 回放".into(),
                version: String::new(),
                delta: String::new(),
                labels: ["已钓鱼数", "实际效率", "预估效率", "预计收益"].map(String::from),
                values: [
                    format!("{}条", data.catches),
                    "—/时".into(),
                    "—/时".into(),
                    "—".into(),
                ],
                status: if active { "钓鱼中" } else { "已停止" }.into(),
                detail: format!("抛竿 {} 次", data.casts),
                progress: 0.,
                accent: 0x38bdf8,
            };
            let pixels = render(&frame)?;
            present(hwnd, &frame, &pixels)?;
            SetWindowPos(
                hwnd,
                Some(HWND_TOPMOST),
                (GetSystemMetrics(SM_CXSCREEN) - width as i32).max(0) / 2,
                0,
                0,
                0,
                SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
            )?;
            if !self.visible() {
                return Err(E_FAIL.into());
            }
            self.last = Some((data, active, dpi));
            self.draws += 1;
            Ok(())
        }
    }
}

// Keep the HWND on the Tauri main thread. The worker only transports owned
// snapshots, never a raw handle or any account information.
thread_local! {
    static SURFACE: std::cell::RefCell<Surface> = std::cell::RefCell::new(Surface::default());
}
pub fn sync(
    app: &tauri::AppHandle,
    driver: &crate::ledger::Driver,
    close: bool,
) -> std::result::Result<(bool, u32), String> {
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    let visible = driver.visible;
    let active = driver.active();
    let data = driver.snapshot;
    app.run_on_main_thread(move || {
        let result = SURFACE.with_borrow_mut(|surface| {
            if close {
                surface.close();
            } else if let Err(e) = surface.update(visible, active, data) {
                surface.close();
                return Err(format!("native replay presentation failed: {:?}", e.code()));
            }
            Ok((surface.visible(), surface.draws))
        });
        let _ = tx.send(result);
    })
    .map_err(|_| "UI thread unavailable")?;
    rx.recv_timeout(std::time::Duration::from_secs(5))
        .map_err(|_| "native replay acknowledgement timed out")?
}
