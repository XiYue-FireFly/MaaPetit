//! Native capture protection must run in the Maa host, not just the Agent.
//! The lease spans the entire task, including native failure capture, and is
//! reference counted for multiple instances. OCR of the private panel is local
//! to Python and never enters native recognition details/notifications.
use std::{
    collections::HashMap,
    sync::{Mutex, OnceLock},
};

#[derive(Default)]
struct PrivacyState {
    leases: usize,
    desired_draw: bool,
    quarantined: bool,
}
fn state() -> &'static Mutex<PrivacyState> {
    static S: OnceLock<Mutex<PrivacyState>> = OnceLock::new();
    S.get_or_init(Default::default)
}
pub struct GlenPrivacyLease {
    safe: bool,
}
pub fn pipeline_override(entry: &str, input: &str) -> Result<String, String> {
    if entry != "MaaPetit_GlenShopPublish" {
        return Ok(input.into());
    }
    let mut value: serde_json::Value = if input.trim().is_empty() {
        serde_json::json!({})
    } else {
        serde_json::from_str(input).map_err(|_| "Invalid Glen pipeline override")?
    };
    if !value.is_object() {
        return Err("Invalid Glen pipeline override".into());
    }
    let node = &mut value["MaaPetit_GlenShopPublish"];
    if node.is_null() {
        *node = serde_json::json!({});
    }
    if !node.is_object() {
        return Err("Invalid Glen pipeline node".into());
    }
    let param = &mut node["custom_action_param"];
    if param.is_null() {
        *param = serde_json::json!({});
    }
    if !param.is_object() {
        return Err("Invalid Glen action parameters".into());
    }
    param["native_privacy_guard"] = serde_json::json!(true);
    serde_json::to_string(&value).map_err(|_| "Cannot encode Glen pipeline override".into())
}
impl GlenPrivacyLease {
    pub fn acquire() -> Result<Self, String> {
        let mut s = state()
            .lock()
            .map_err(|_| "Native privacy state unavailable")?;
        maa_framework::set_save_draw(false)
            .map_err(|_| "Cannot suppress native recognition images")?;
        if maa_framework::set_save_on_error(false).is_err() {
            let _ = maa_framework::set_save_draw(s.desired_draw);
            return Err("Cannot suppress native error screenshots".into());
        }
        s.leases += 1;
        Ok(Self { safe: true })
    }
    pub fn track(self, instance: &str, id: i64) {
        tasks()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert((instance.into(), id), self);
    }
}
impl Drop for GlenPrivacyLease {
    fn drop(&mut self) {
        let mut s = state().lock().unwrap_or_else(|e| e.into_inner());
        s.leases = s.leases.saturating_sub(1);
        if !self.safe {
            s.quarantined = true;
        }
        if s.leases == 0 && !s.quarantined {
            let _ = maa_framework::set_save_draw(s.desired_draw);
            let _ = maa_framework::set_save_on_error(true);
        }
    }
}
fn tasks() -> &'static Mutex<HashMap<(String, i64), GlenPrivacyLease>> {
    static T: OnceLock<Mutex<HashMap<(String, i64), GlenPrivacyLease>>> = OnceLock::new();
    T.get_or_init(Default::default)
}
pub fn task_finished(instance: &str, id: i64) {
    // Drop the lease outside the task-map lock.
    let lease = tasks()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&(instance.into(), id));
    drop(lease);
}
pub fn register(
    resource: &maa_framework::resource::Resource,
    instance: &str,
) -> Result<(), String> {
    let instance = instance.to_owned();
    resource
        .register_custom_action(
            "MaaPetit_GlenPrivacy",
            Box::new(maa_framework::custom::FnAction::new(
                move |_ctx: &maa_framework::context::Context,
                      args: &maa_framework::custom::ActionArgs| {
                    let Ok(value) = serde_json::from_str::<serde_json::Value>(args.param) else {
                        return false;
                    };
                    let (Some(id), Some(sensitive)) =
                        (value["task_id"].as_i64(), value["sensitive"].as_bool())
                    else {
                        return false;
                    };
                    let mut tasks = tasks().lock().unwrap_or_else(|e| e.into_inner());
                    let Some(lease) = tasks.get_mut(&(instance.clone(), id)) else {
                        return false;
                    };
                    lease.safe = !sensitive;
                    if !sensitive {
                        state()
                            .lock()
                            .unwrap_or_else(|e| e.into_inner())
                            .quarantined = false;
                    }
                    true
                },
            )),
        )
        .map_err(|_| "Cannot register native Glen privacy boundary".into())
}
pub fn set_desired_draw(enabled: bool) -> Result<(), String> {
    let mut s = state()
        .lock()
        .map_err(|_| "Native privacy state unavailable")?;
    s.desired_draw = enabled;
    maa_framework::set_save_draw(enabled && s.leases == 0 && !s.quarantined)
        .map_err(|_| "Cannot update recognition image setting".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn glen_privacy_override_is_limited_and_preserves_selected_options() {
        assert_eq!(pipeline_override("Other", "{}").unwrap(), "{}");
        let value: serde_json::Value = serde_json::from_str(
            &pipeline_override(
                "MaaPetit_GlenShopPublish",
                r#"{"MaaPetit_GlenShopPublish":{"custom_action_param":{"scope":"shop_only"}}}"#,
            )
            .unwrap(),
        )
        .unwrap();
        assert_eq!(
            value["MaaPetit_GlenShopPublish"]["custom_action_param"]["scope"],
            "shop_only"
        );
        assert_eq!(
            value["MaaPetit_GlenShopPublish"]["custom_action_param"]["native_privacy_guard"],
            true
        );
        assert!(pipeline_override("MaaPetit_GlenShopPublish", "[]").is_err());
        assert!(pipeline_override("MaaPetit_GlenShopPublish", r#"{"MaaPetit_GlenShopPublish":1}"#).is_err());
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "requires the repository-locked MaaFramework DLL; run explicitly with MAAPETIT_TEST_MAAFW_DIR"]
    fn glen_privacy_native_error_capture_suppressed_and_restored() {
        use maa_framework::{
            controller::Controller, custom_controller::CustomControllerCallback,
            resource::Resource, tasker::Tasker,
        };
        use std::{io::Cursor, path::PathBuf};
        let native = PathBuf::from(
            std::env::var_os("MAAPETIT_TEST_MAAFW_DIR").expect("locked Maa runtime required"),
        );
        winsafe::SetDllDirectory(Some(&native.to_string_lossy())).unwrap();
        maa_framework::load_library(&native.join("MaaFramework.dll")).unwrap();
        let root =
            std::env::temp_dir().join(format!("maapetit-native-privacy-{}", std::process::id()));
        std::fs::create_dir_all(root.join("resource/pipeline")).unwrap();
        std::fs::write(root.join("resource/pipeline/test.json"),r#"{"SyntheticFail":{"recognition":"TemplateMatch","template":"synthetic.png","threshold":0.9,"action":"Custom","custom_action":"SyntheticFail","timeout":1}}"#).unwrap();
        maa_framework::tasker::Tasker::set_log_dir(root.join("debug")).unwrap();
        maa_framework::set_stdout_level(0).unwrap();
        maa_framework::set_save_on_error(true).unwrap();
        let mut png = Cursor::new(Vec::new());
        let mut synthetic = image::RgbImage::from_pixel(1280, 720, image::Rgb([40, 60, 80]));
        for x in 580..700 {
            for y in 300..400 {
                synthetic.put_pixel(x, y, image::Rgb([(x % 255) as u8, (y % 255) as u8, 180]));
            }
        }
        image::DynamicImage::ImageRgb8(synthetic)
            .write_to(&mut png, image::ImageFormat::Png)
            .unwrap();
        std::fs::create_dir_all(root.join("resource/image")).unwrap();
        std::fs::write(root.join("resource/image/synthetic.png"), png.get_ref()).unwrap();
        struct Synthetic(Vec<u8>);
        impl CustomControllerCallback for Synthetic {
            fn connect(&self) -> bool {
                true
            }
            fn request_uuid(&self) -> Option<String> {
                Some("synthetic-private-panel".into())
            }
            fn screencap(&self) -> Option<Vec<u8>> {
                Some(self.0.clone())
            }
        }
        let resource = Resource::new().unwrap();
        resource
            .register_custom_action(
                "SyntheticFail",
                Box::new(maa_framework::custom::FnAction::new(
                    |_ctx: &maa_framework::context::Context,
                     _args: &maa_framework::custom::ActionArgs| false,
                )),
            )
            .unwrap();
        assert!(resource
            .post_bundle(&root.join("resource").to_string_lossy())
            .unwrap()
            .wait()
            .succeeded());
        let controller = Controller::new_custom(Synthetic(png.into_inner())).unwrap();
        assert!(controller
            .wait(controller.post_connection().unwrap())
            .succeeded());
        let tasker = Tasker::new().unwrap();
        tasker.bind_resource(&resource).unwrap();
        tasker.bind_controller(&controller).unwrap();
        assert!(controller
            .wait(controller.post_screencap().unwrap())
            .succeeded());
        let lease = GlenPrivacyLease::acquire().unwrap();
        assert!(!tasker
            .post_task("SyntheticFail", "{}")
            .unwrap()
            .wait()
            .succeeded());
        fn images(path: &std::path::Path) -> usize {
            std::fs::read_dir(path)
                .into_iter()
                .flatten()
                .filter_map(Result::ok)
                .filter(|e| {
                    e.path()
                        .extension()
                        .is_some_and(|s| s == "jpg" || s == "png")
                })
                .count()
        }
        assert_eq!(images(&root.join("debug/on_error")), 0);
        drop(lease);
        assert!(controller
            .wait(controller.post_screencap().unwrap())
            .succeeded());
        assert!(!tasker
            .post_task("SyntheticFail", "{}")
            .unwrap()
            .wait()
            .succeeded());
        assert!(
            images(&root.join("debug/on_error")) > 0,
            "control capture after lease drop must prove native restoration"
        );
        drop(tasker);
        drop(controller);
        drop(resource);
        println!("Real locked MaaFramework: error image absent under privacy lease and present after restoration (synthetic controller only)");
        // Native logger may retain its log handle until exit. Test-only output
        // is under a unique temporary directory, never real game/config data.
        let _ = std::fs::remove_dir_all(root);
    }
}
