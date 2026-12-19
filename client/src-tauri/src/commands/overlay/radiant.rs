//! A short-lived, noninteractive effect. Never reuse the draggable fishing window.
use maapetit_maa::MaaState;
use std::sync::Arc;
use tauri::{State, WebviewWindow};

#[tauri::command]
pub async fn show_radiant_catch(
    window: WebviewWindow,
    state: State<'_, Arc<MaaState>>,
    instance_id: String,
    fish: String,
    detail: String,
    whale: bool,
) -> Result<(), String> {
    if window.label() != "main" || fish.chars().count() > 40 || detail.len() > 256 {
        return Err("Invalid radiant effect request".into());
    }
    #[cfg(windows)]
    {
        use tauri::Manager;
        let Some(target) = maapetit_maa::radiant_target(&state, &instance_id) else {
            return Ok(());
        };
        let app = window.app_handle();
        let Some(rect) = native::foreground_rect(target.0) else {
            return Ok(());
        };
        if app.get_webview_window("radiant-catch").is_some() {
            return Ok(());
        }
        let data = serde_json::to_string(&(fish, detail, whale)).map_err(|e| e.to_string())?;
        let effect = tauri::WebviewWindowBuilder::new(
            app,
            "radiant-catch",
            tauri::WebviewUrl::App("radiant.html".into()),
        )
        .initialization_script(format!("window.radiantCatch = {data};"))
        .decorations(false)
        .shadow(false)
        .skip_taskbar(true)
        .resizable(false)
        .transparent(true)
        .visible(false)
        .focused(false)
        .focusable(false)
        .always_on_top(true)
        .build()
        .map_err(|e| e.to_string())?;
        let result = native::play(&effect, rect, if whale { 7200 } else { 4200 }, || {
            maapetit_maa::radiant_target(&state, &instance_id) == Some(target)
                && native::foreground_rect(target.0) == Some(rect)
        })
        .await;
        let _ = effect.hide();
        effect.destroy().map_err(|e| e.to_string())?;
        result.map_err(|e| e.to_string())?;
    }
    #[cfg(not(windows))]
    let _ = (instance_id, state, whale);
    Ok(())
}

#[cfg(windows)]
mod native {
    use super::super::{win32_overlay::probe_game_window, ScreenRect};
    use std::{
        ffi::c_void,
        time::{Duration, Instant},
    };
    use tauri::{PhysicalPosition, PhysicalSize, WebviewWindow};

    #[link(name = "user32")]
    extern "system" {
        fn GetWindowDisplayAffinity(hwnd: *mut c_void, affinity: *mut u32) -> i32;
        fn GetWindowLongW(hwnd: *mut c_void, index: i32) -> i32;
    }

    pub(super) fn foreground_rect(handle: u64) -> Option<ScreenRect> {
        let game = probe_game_window()?;
        if game.hwnd as u64 != handle || game.minimized || !game.is_foreground {
            return None;
        }
        game.client_rect
    }

    fn isolated(affinity: u32, style: i32) -> bool {
        const EXCLUDED: u32 = 0x11;
        const TRANSPARENT_NOACTIVATE: i32 = 0x20 | 0x08000000;
        affinity == EXCLUDED && style & TRANSPARENT_NOACTIVATE == TRANSPARENT_NOACTIVATE
    }

    #[test]
    fn requires_capture_exclusion_and_both_input_guards() {
        assert!(isolated(0x11, 0x08080020));
        assert!(!isolated(0, 0x08080020));
        assert!(!isolated(1, 0x08080020));
        assert!(!isolated(0x11, 0x08080000));
        assert!(!isolated(0x11, 0x00080020));
    }

    fn protected(window: &WebviewWindow) -> bool {
        let Ok(hwnd) = window.hwnd() else {
            return false;
        };
        let mut affinity = 0;
        // Verify the applied bits, not just successful submission to the UI thread.
        unsafe {
            GetWindowDisplayAffinity(hwnd.0, &mut affinity) != 0
                && isolated(affinity, GetWindowLongW(hwnd.0, -20))
        }
    }

    pub(super) async fn play(
        window: &WebviewWindow,
        rect: ScreenRect,
        duration_ms: u64,
        current: impl Fn() -> bool,
    ) -> tauri::Result<()> {
        window.set_position(PhysicalPosition::new(rect.left, rect.top))?;
        window.set_size(PhysicalSize::new(rect.width() as u32, rect.height() as u32))?;
        window.set_ignore_cursor_events(true)?;
        window.set_content_protected(true)?;
        if !protected(window) || !current() {
            log::debug!("Skipping radiant effect: capture or foreground guard failed");
            return Ok(());
        }
        window.show()?;
        let started = Instant::now();
        while started.elapsed() < Duration::from_millis(duration_ms)
            && current()
            && protected(window)
        {
            tokio::time::sleep(Duration::from_millis(80)).await;
        }
        Ok(())
    }
}
