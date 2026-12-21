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
    host.fallback();
    assert!(!unsafe { IsWindow(Some(hwnd)).as_bool() });
    assert!(unsafe { IsWindowVisible(debug_hwnd).as_bool() });
    debug.hide();
    assert!(!unsafe { IsWindow(Some(debug_hwnd)).as_bool() });
}
