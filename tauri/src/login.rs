//! macOS: Shroudly as a login item, and whether this start was a login's.
//!
//! macOS 13 and later: the app itself through SMAppService (what Electron's
//! setLoginItemSettings does there, so a copy that came from the Electron
//! build keeps its entry). macOS 12: a launch agent in ~/Library/LaunchAgents
//! that starts it with --autostart.

use serde_json::{json, Value};

#[cfg(target_os = "macos")]
const AGENT: &str = "me.codeshare.shroudly.login";

#[cfg(target_os = "macos")]
fn agent_file() -> std::path::PathBuf {
    std::path::PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join("Library/LaunchAgents").join(format!("{AGENT}.plist"))
}

#[cfg(target_os = "macos")]
fn has_sm_app_service() -> bool { objc2::runtime::AnyClass::get(c"SMAppService").is_some() }

/// Turns it on or off when `set` is given; says how it is.
pub fn item(set: Option<bool>) -> Result<Value, String> {
    #[cfg(target_os = "macos")]
    {
        if has_sm_app_service() {
            use objc2_service_management::{SMAppService, SMAppServiceStatus};
            unsafe {
                let svc = SMAppService::mainAppService();
                match set {
                    Some(true) if svc.status() != SMAppServiceStatus::Enabled => { svc.registerAndReturnError().map_err(|e| e.localizedDescription().to_string())?; }
                    Some(false) if svc.status() == SMAppServiceStatus::Enabled || svc.status() == SMAppServiceStatus::RequiresApproval => {
                        svc.unregisterAndReturnError().map_err(|e| e.localizedDescription().to_string())?;
                    }
                    _ => {}
                }
                let st = svc.status();
                let status = if st == SMAppServiceStatus::Enabled { "enabled" } else if st == SMAppServiceStatus::RequiresApproval { "requires-approval" } else if st == SMAppServiceStatus::NotFound { "not-found" } else { "not-registered" };
                return Ok(json!({ "openAtLogin": st == SMAppServiceStatus::Enabled, "status": status }));
            }
        }
        let f = agent_file();
        match set {
            Some(true) => {
                let exe = std::env::current_exe().map_err(|e| e.to_string())?;
                let esc = |s: &str| s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
                let plist = format!(
                    "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n<plist version=\"1.0\"><dict><key>Label</key><string>{AGENT}</string><key>ProgramArguments</key><array><string>{}</string><string>--autostart</string></array><key>RunAtLoad</key><true/></dict></plist>\n",
                    esc(&exe.to_string_lossy())
                );
                if let Some(d) = f.parent() { std::fs::create_dir_all(d).map_err(|e| e.to_string())?; }
                std::fs::write(&f, plist).map_err(|e| e.to_string())?;
            }
            Some(false) => { let _ = std::fs::remove_file(&f); }
            None => {}
        }
        let on = f.exists();
        return Ok(json!({ "openAtLogin": on, "status": if on { "enabled" } else { "not-registered" } }));
    }
    #[cfg(not(target_os = "macos"))]
    { let _ = set; Ok(json!({ "openAtLogin": false, "status": "not-registered" })) }
}

/// macOS hands a login item's start an Apple event saying so
/// (keyAEPropData = keyAELaunchedAsLogInItem); read while the app finishes
/// launching, which is when Tauri's setup runs.
pub fn opened_at_login() -> bool {
    #[cfg(target_os = "macos")]
    {
        use objc2_foundation::NSAppleEventManager;
        const KEY_AE_PROP_DATA: u32 = u32::from_be_bytes(*b"prdt");
        const LAUNCHED_AS_LOGIN_ITEM: u32 = u32::from_be_bytes(*b"lgit");
        let m = NSAppleEventManager::sharedAppleEventManager();
        if let Some(ev) = m.currentAppleEvent() {
            if let Some(p) = ev.paramDescriptorForKeyword(KEY_AE_PROP_DATA) {
                return p.enumCodeValue() == LAUNCHED_AS_LOGIN_ITEM;
            }
        }
        if std::env::args().any(|a| a == "--autostart") { return true; }
        false
    }
    #[cfg(not(target_os = "macos"))]
    { false }
}
