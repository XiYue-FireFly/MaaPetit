//! Opt-in, isolated WebView2 reference host. No controller, game, user configuration or Web server.
#[path = "../src/island_trace.rs"]
mod island_trace;
#[path = "island/ledger.rs"]
mod ledger;
#[cfg(windows)]
#[path = "island/hybrid.rs"]
mod hybrid;
#[cfg(windows)]
#[path = "../src/commands/overlay/fishing/native.rs"]
mod native;
#[cfg(windows)]
#[path = "island/window.rs"]
mod window;

use maapetit_maa::{island_trace as trace, CoreEvent, EventBus, EventSink, Replay};
use serde_json::{json, Value};
use std::{
    io::{self, BufRead},
    sync::Arc,
};
use tauri::{Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

const LABEL: &str = "fishing-overlay";
const RUN: &str = "island-replay";

struct Sink(tauri::AppHandle);
impl EventSink for Sink {
    fn emit(&self, event: &CoreEvent) -> bool {
        match event {
            CoreEvent::HarvestSessionCommitted(data) => {
                self.0.emit("harvest-session-committed", data)
            }
            CoreEvent::FishingCommitHint { scope } => self
                .0
                .emit("fishing-stats-changed", json!({"commitScope":scope})),
            _ => return true,
        }
        .is_ok()
    }
}

#[tauri::command]
fn get_fishing_overlay_config() -> Value {
    json!({"enabled":true,"visible":true,"position":"top-center","placementMode":"desktop",
        "fishingActive":true,"fishingRunId":RUN,"configSeq":1,"uiMode":"dynamic-island",
        "islandTheme":"dark","islandCollapseMode":"pinned-header","language":"zh-CN"})
}

#[tauri::command]
async fn get_fishing_stats() -> Result<Value, String> {
    maapetit_account::get_fishing_stats(Some("default".into())).await
}

#[tauri::command]
fn fishing_overlay_set_size() -> Value {
    json!({"fitScale":1,"configSeq":1})
}

#[cfg(windows)]
#[tauri::command(rename = "native_capsule")]
async fn replay_capsule(window: tauri::WebviewWindow, frame: Option<native::Capsule>) -> bool {
    if !std::env::args().any(|arg| arg == "--compare-values") {
        return hybrid::native_capsule(window, frame).await;
    }
    let values = frame.as_ref().map(|f| f.values.clone());
    let painted = hybrid::native_capsule(window, frame).await;
    *LAST_VALUES.lock().unwrap() = values.filter(|_| painted);
    painted
}

#[cfg(windows)]
static LAST_VALUES: std::sync::Mutex<Option<[String; 4]>> = std::sync::Mutex::new(None);

#[tauri::command]
fn replay_check(state: Value) {
    #[cfg(windows)]
    let state = if hybrid::enabled() && std::env::args().any(|arg| arg == "--compare-values") {
        let mut state = state;
        state["values"] = json!(*LAST_VALUES.lock().unwrap());
        state
    } else {
        state
    };
    println!("{state}");
}

fn rust_replay(app: Option<&tauri::AppHandle>) -> Result<(), Box<dyn std::error::Error>> {
    let mut driver = ledger::Driver::new();
    #[cfg(windows)]
    let mut presentation = (false, 0);
    #[cfg(not(windows))]
    let _ = app;
    println!("host-ready");
    for line in io::stdin().lock().lines() {
        let line = line?;
        match line.as_str() {
            "quit" => break,
            "check" => {
                #[cfg_attr(not(windows), allow(unused_mut))]
                let mut report = driver.report();
                #[cfg(windows)]
                if app.is_some() {
                    report["nativePaint"] = json!(presentation.0);
                    report["draws"] = json!(presentation.1);
                }
                println!("{report}");
            }
            _ => {
                driver.apply(&line)?;
                #[cfg(windows)]
                if let Some(handle) = app {
                    presentation = window::sync(handle, &driver, line == "close")?;
                }
                if matches!(line.as_str(), "open" | "hide" | "show" | "close" | "stop") {
                    println!("ok");
                }
            }
        }
    }
    #[cfg(windows)]
    if let Some(handle) = app {
        window::sync(handle, &driver, true)?;
    }
    Ok(())
}

fn main() {
    // The driver supplies a fresh scratch directory containing only the synthetic ledger.
    let root = std::env::current_dir().unwrap();
    assert!(
        root.join(".island-replay").is_file(),
        "use scripts/island_baseline.py"
    );
    maapetit_storage::set_runtime_dirs(Some(root.clone()), Some(root.clone()));
    if std::env::args().nth(1).as_deref() == Some("--ledger-only") {
        rust_replay(None).expect("isolated ledger replay");
        return;
    }
    trace::start(&root).unwrap();
    let _run = maapetit_account::track_fishing_run(RUN);
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            #[cfg(windows)]
            replay_capsule,
            replay_check,
            get_fishing_overlay_config,
            get_fishing_stats,
            fishing_overlay_set_size,
            island_trace::island_trace_mark
        ])
        .setup(move |app| {
            let handle = app.handle().clone();
            #[cfg(windows)]
            if std::env::args().nth(1).as_deref() == Some("--rust-window") {
                std::thread::spawn(move || {
                    if let Err(error) = rust_replay(Some(&handle)) {
                        eprintln!("Rust replay failed: {error}");
                        handle.exit(1);
                    } else {
                        handle.exit(0);
                    }
                });
                return Ok(());
            }
            let bus = EventBus::with_sink(32, Arc::new(Sink(handle.clone())));
            let replay = Replay::new("baseline", RUN);
            std::thread::spawn(move || {
                println!("host-ready");
                let result = (|| -> Result<(), Box<dyn std::error::Error>> {
                for line in io::stdin().lock().lines() {
                    let line = line?;
                    match line.as_str() {
                        "open" => {
                            let mut builder = WebviewWindowBuilder::new(
                                &handle, LABEL, WebviewUrl::App("index.html?window=fishing-overlay".into()),
                            )
                            .initialization_script("window.__MAAPETIT_REPLAY__ = {};")
                            .title("MaaPetit · Island benchmark")
                            .inner_size(484., 130.).decorations(false).focused(false).focusable(false)
                            .resizable(false).skip_taskbar(true).shadow(false);
                            #[cfg(windows)]
                            { builder = builder.transparent(true).data_directory(root.join("webview")); }
                            #[cfg(windows)]
                            if hybrid::enabled() { builder = builder.initialization_script(hybrid::INIT); }
                            if trace::enabled() { builder = builder.initialization_script(island_trace::INIT); }
                            let window = builder.build()?;
                            island_trace::track(&window, trace::Source::Island);
                            window.set_ignore_cursor_events(true)?;
                        }
                        "hide" | "show" | "close" | "check" => {
                            let window = handle.get_webview_window(LABEL).ok_or("overlay is missing")?;
                            if line == "check" {
                                // No continuous IPC in the untraced group. Only query React at boundaries.
                                window.eval(r#"(() => {
                                    const deadline = performance.now() + 3000;
                                    function check() {
                                        const state = window.__MAAPETIT_REPLAY__;
                                        if (performance.now() < deadline && (!state?.seq ||
                                            (window.__MAAPETIT_NATIVE_CAPSULE__ && state.nativePaint == null))) {
                                            setTimeout(check, 25);
                                            return;
                                        }
                                        window.__TAURI_INTERNALS__?.invoke('replay_check', {state: state ?? {}});
                                    }
                                    check();
                                })()"#)?;
                            } else if line == "close" {
                                window.destroy()?;
                            } else {
                                let visible = line == "show";
                                if visible { window.show()?; } else { window.hide()?; }
                                if window.is_visible()? != visible { return Err("window visibility did not change".into()); }
                                let mut cfg = get_fishing_overlay_config();
                                cfg["visible"] = json!(visible);
                                cfg["configSeq"] = json!(if visible {3} else {2});
                                handle.emit("fishing-overlay-config", cfg)?;
                                trace::mark(trace::Source::Island, if visible {trace::Stage::Show} else {trace::Stage::Hide}, None, 0, 0);
                            }
                        }
                        "stop" => {
                            let mut cfg = get_fishing_overlay_config();
                            cfg["configSeq"] = json!(4);
                            cfg["fishingActive"] = json!(false);
                            handle.emit("fishing-overlay-config", cfg)?;
                        }
                        "quit" => return Ok(()),
                        _ => { replay.feed(&line, &bus); continue; }
                    }
                    if line != "check" { println!("ok"); }
                }
                Err("unexpected end of replay input".into())
                })();
                if let Err(error) = result { eprintln!("replay failed: {error}"); handle.exit(1); }
                else { handle.exit(0); }
            });
            Ok(())
        })
        .build(tauri::tauri_build_context!())
        .expect("create benchmark host")
        .run(|_, event| {
            if matches!(event, tauri::RunEvent::Exit) { trace::shutdown(); }
            // Keep the empty host alive to measure the closed-window baseline.
            if let tauri::RunEvent::ExitRequested {
                code: None, api, ..
            } = event
            {
                api.prevent_exit();
            }
        });
}
