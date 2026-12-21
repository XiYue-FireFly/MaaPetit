use super::super::{debug::DebugOverlayOptions, fishing::FishingOverlayOptions};
use super::*;
use serde_json::json;

fn fixture(scene: &str, theme: &str) -> FishingOverlayOptions {
    let fish = scene == "fish";
    let title = match scene {
        "fish" => "海岸钓鱼 · 09:16 · 1小时",
        "shore" => "赶海 · 海星",
        _ => "捕虫 · 蝴蝶",
    };
    FishingOverlayOptions {
        enabled: true,
        visible: true,
        fishing_active: fish,
        click_through_locked: true,
        harvest: (!fish).then(|| json!({"scene":scene})),
        native_summary: Some(json!({
            "scene":scene,"width":484,"height":115,"theme":theme,"opacity":0.94,"today":false,"locked":true,
            "show_dot":false,"danger":false,"session":title,"version":"","delta":"",
            "labels":["已钓鱼数","实际效率","预估效率","预计收益"],
            "values":["100条","100.0/时","100.0/时","≈2,022"],
            "metrics":[["本场","12"],["种类","4"],["紫色","2"],["金色","1"],["焕彩","0"]],
            "status":if fish {"钓鱼中"} else {"新增 2"},
            "detail":"抛竿 100 次","progress":0.5,"accent":3718648
        })),
        ..Default::default()
    }
}

#[test]
fn wrong_scene_never_reuses_previous_counters() {
    let mut o = fixture("insect", "dark");
    assert!(business::frame(&o).is_some());
    o.harvest = Some(json!({"scene":"shore"}));
    assert!(business::frame(&o).is_none());
    o.fishing_active = true;
    assert!(business::frame(&o).is_none());
    o.native_summary = None;
    assert!(business::frame(&o).is_none());
}

#[test]
fn debug_and_business_release_independently() {
    let mut debug = Host::default();
    let business = Host::default();
    debug.fallback();
    assert!(!debug.available());
    assert!(!business.fallback);
    assert!(debug.popup.is_none() && debug.last.is_none());
}

#[test]
fn paint_all_summary_surfaces() {
    for theme in ["light", "dark", "aurora"] {
        for scene in ["fish", "insect", "shore", "debug"] {
            let mut f = if scene == "debug" {
                let o = DebugOverlayOptions {
                    glass_theme: Some(theme.into()),
                    island: true,
                    ..Default::default()
                };
                diagnostics::make_frame(
                    &o,
                    &[std::sync::Arc::new(
                        json!({"source":"Maa","message":"Tasker.Task.Succeeded","node":"Example"}),
                    )],
                    1,
                )
            } else {
                business::frame(&fixture(scene, theme)).unwrap()
            };
            for scale in [100, 125, 150, 175] {
                let logical = f.height;
                f.width = (484 * scale + 50) / 100;
                f.height = (logical * scale + 50) / 100;
                assert!(f.valid());
                let pixels = native::render(&f).unwrap();
                assert_eq!(pixels.len(), (4 * f.width * f.height) as usize);
                assert_eq!(pixels[3], 0);
                assert!(pixels.as_chunks::<4>().0.iter().any(|p| p[3] > 200));
                f.height = logical;
            }
        }
    }
}

#[test]
#[ignore = "requires an interactive Windows desktop"]
fn live_popup_ownership() {
    use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowDisplayAffinity};
    let foreground = unsafe { GetForegroundWindow() };
    let mut host = Host::default();
    let rect = super::super::work_area_for_point(0, 0);
    let pos = |_: i32, _: i32, _: f64| (rect.left, rect.top);
    let mut debug = Host::default();
    let opts = DebugOverlayOptions {
        island: true,
        click_through_locked: true,
        ..Default::default()
    };
    let frame = diagnostics::make_frame(&opts, &[], 0);
    debug
        .show(frame, rect, None, true, |w, _, _| {
            (rect.right - w, rect.top)
        })
        .unwrap();
    let debug_hwnd = debug.popup.as_ref().unwrap().0;
    let mut original = None;
    for scene in ["fish", "shore", "insect"] {
        let f = business::frame(&fixture(scene, "dark")).unwrap();
        host.show(f, rect, None, true, pos).unwrap();
        let hwnd = host.popup.as_ref().unwrap().0;
        assert_eq!(*original.get_or_insert(hwnd), hwnd);
        assert_ne!(debug_hwnd, hwnd);
        let mut affinity = 0;
        unsafe {
            GetWindowDisplayAffinity(hwnd, &mut affinity).unwrap();
            assert_eq!(affinity, WDA_EXCLUDEFROMCAPTURE.0);
            assert!(IsWindowVisible(hwnd).as_bool());
            assert_eq!(GetForegroundWindow(), foreground);
        }
    }
    let hwnd = host.popup.as_ref().unwrap().0;
    let mut unlocked = business::frame(&fixture("fish", "dark")).unwrap();
    unlocked.locked = false;
    host.show(unlocked.clone(), rect, None, true, pos).unwrap();
    let before = unsafe { GetWindowLongW(hwnd, GWL_EXSTYLE) } as u32;
    assert_eq!(before & WS_EX_TRANSPARENT.0, 0);
    assert_ne!(before & WS_EX_NOACTIVATE.0, 0);
    host.input.update(input::Action::Expand);
    host.drawer(
        &mut unlocked,
        vec![("本场".into(), true)],
        vec![("test".into(), false)],
        false,
        "更多",
    );
    host.show(unlocked.clone(), rect, None, true, pos).unwrap();
    assert_eq!(host.popup.as_ref().unwrap().0, hwnd);
    assert_eq!(unsafe { GetForegroundWindow() }, foreground);
    // SAFETY: this test owns the popup on the current thread.
    unsafe {
        use windows::Win32::UI::Input::KeyboardAndMouse::{GetCapture, SetCapture};
        SetCapture(hwnd);
        assert_eq!(GetCapture(), hwnd);
        host.switch_scene("shore");
        assert_ne!(GetCapture(), hwnd);
        assert!(!host.input.expanded && host.last.is_none());
    }
    unlocked.locked = true;
    host.show(unlocked, rect, None, true, pos).unwrap();
    assert_ne!(
        unsafe { GetWindowLongW(hwnd, GWL_EXSTYLE) } as u32 & WS_EX_TRANSPARENT.0,
        0
    );
    host.fallback();
    assert!(!unsafe { IsWindow(Some(hwnd)).as_bool() });
    assert!(unsafe { IsWindowVisible(debug_hwnd).as_bool() });
    debug.hide();
    assert!(!unsafe { IsWindow(Some(debug_hwnd)).as_bool() });
}

#[test]
fn drawer_input_and_limits() {
    use super::input::{hit, Action};
    let mut host = Host::default();
    let mut f = business::frame(&fixture("fish", "light")).unwrap();
    assert_eq!(hit(&f, 437, 50), Action::Lock);
    assert_eq!(hit(&f, 72, 15), Action::Scope(true));
    assert_eq!(hit(&f, 35, 15), Action::Scope(false));
    host.input.update(hit(&f, 300, 52));
    assert!(host.input.expanded);
    host.input.update(Action::Scroll(99));
    host.drawer(
        &mut f,
        vec![("鱼种".into(), true), ("小时".into(), false)],
        (0..19).map(|n| (n.to_string(), false)).collect(),
        false,
        "更多",
    );
    let drawer = f.drawer.as_ref().unwrap();
    assert_eq!(drawer.page, "3 / 3");
    assert_eq!(drawer.rows.len(), 3);
    assert_eq!(hit(&f, 225, 127), Action::Tab(1));
    assert_eq!(hit(&f, 330, 126), Action::Scroll(-1));
    assert_eq!(hit(&f, 445, 126), Action::More);
    assert!(native::render(&f).is_ok());
    host.input.update(Action::Tab(1));
    assert_eq!(host.input.page, 0);
    host.hide();
    assert!(!host.input.expanded && host.input.pending.is_none());
}

#[test]
fn diagnostic_selection_is_bounded_and_not_shared() {
    use super::input::{hit, Action};
    let mut host = Host::default();
    let mut f = diagnostics::make_frame(&DebugOverlayOptions::default(), &[], 0);
    host.drawer(
        &mut f,
        vec![("冻结".into(), false); 4],
        vec![("log".into(), false); 25],
        true,
        "更多",
    );
    assert_eq!(f.drawer.as_ref().unwrap().rows.len(), 8);
    assert_eq!(hit(&f, 30, 90), Action::Freeze);
    assert_eq!(hit(&f, 110, 90), Action::Issues);
    assert_eq!(hit(&f, 185, 90), Action::Replay);
    assert_eq!(hit(&f, 270, 90), Action::Export);
    assert_eq!(hit(&f, 318, 120), Action::Filter(3));
    assert_eq!(hit(&f, 300, 174), Action::Inspect(1));
    host.input.update(Action::Expand);
    host.input.update(Action::Freeze);
    assert!(host.input.frozen.is_some());
    host.input.update(Action::Issues);
    host.input.update(Action::Replay);
    assert!(host.input.issues && host.input.replay);
    assert!(host.input.pending.is_none());
    host.input.update(Action::Expand);
    assert!(!host.input.issues && !host.input.replay && host.input.frozen.is_none());
}

#[test]
fn analysis_actions_follow_drawer_and_dpi() {
    use input::{hit, Action};
    let mut host = Host::default();
    let mut f = business::frame(&fixture("fish", "dark")).unwrap();
    host.drawer(
        &mut f,
        vec![("trend".into(), true); 4],
        vec![],
        false,
        "more",
    );
    f.width = 726;
    f.height = 657;
    let drawer = f.drawer.as_mut().unwrap();
    drawer.trend = vec![[1., 2., 3., 4., 5.], [2., 1., 4., 3., 1.]];
    assert_eq!(hit(&f, 400, 135), Action::Analysis(3));
    assert_eq!(hit(&f, 235, 167), Action::Series(1));
    assert_eq!(hit(&f, 445, 430), Action::More);
    assert!(native::render(&f).is_ok());
}

#[test]
#[ignore = "requires two physical Windows monitors"]
fn live_two_monitors() {
    use windows::Win32::UI::HiDpi::{
        SetThreadDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
    };
    // Dedicated ignored test thread. Restore its awareness on exit.
    unsafe {
        let previous = SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        let x = GetSystemMetrics(SM_XVIRTUALSCREEN);
        let y = GetSystemMetrics(SM_YVIRTUALSCREEN);
        let far = x + GetSystemMetrics(SM_CXVIRTUALSCREEN) - 1;
        let bottom = y + GetSystemMetrics(SM_CYVIRTUALSCREEN) - 1;
        let area = super::super::work_area_for_point;
        let first = area(x, y);
        let second = area(far, bottom);
        assert_ne!((first.left, first.top), (second.left, second.top));
        let mut host = Host::default();
        let start = GetForegroundWindow();
        for rect in [first, second, first] {
            for _ in 0..2 {
                let f = business::frame(&fixture("fish", "dark")).unwrap();
                host.show(f, rect, None, true, |w, _, _| (rect.right - w, rect.top))
                    .unwrap();
            }
            let hwnd = host.popup.as_ref().unwrap().0;
            let mut r = windows::Win32::Foundation::RECT::default();
            GetWindowRect(hwnd, &mut r).unwrap();
            let dpi = GetDpiForWindow(hwnd);
            eprintln!(
                "dpi={dpi} width={} bounds={},{}",
                r.right - r.left,
                r.left,
                r.right
            );
            assert!(
                r.left >= rect.left
                    && r.right <= rect.right
                    && r.top >= rect.top
                    && r.bottom <= rect.bottom
            );
            assert_eq!(r.right - r.left, (484. * dpi as f64 / 96.).round() as i32);
            assert_eq!(GetForegroundWindow(), start);
        }
        host.hide();
        let _ = SetThreadDpiAwarenessContext(previous);
    }
}
