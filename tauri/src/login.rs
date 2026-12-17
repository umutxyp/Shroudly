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

/// How long after the user's session began a start by launchd, with the
/// login item on, still counts as the login's own start. macOS starts login
/// items late on a busy login (70 s on a MacBook in December 2026).
pub const LOGIN_WINDOW_SECS: u64 = 300;

/// Whether this start was a login's, from what can be known of it:
/// the Apple event's word (None when the event says nothing), the
/// --autostart argument (the launch agent of macOS 12), the login item
/// being on, launchd as the parent (a login item, Finder and the Dock all
/// start apps through it; a terminal or the tests do not) and how long ago
/// the session began.
///
/// The Apple event alone is not enough: a login item registered through
/// SMAppService (macOS 13 and later) is started without it, so every login
/// start looked like one by hand and opened the window, whose process put
/// Shroudly in the Dock at each start of the Mac.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn decide_login(event: Option<bool>, autostart_arg: bool, item_on: bool, parent_is_launchd: bool, secs_since_session: Option<u64>) -> bool {
    if event == Some(true) || autostart_arg { return true; }
    item_on && parent_is_launchd && matches!(secs_since_session, Some(s) if s <= LOGIN_WINDOW_SECS)
}

/// "[[dd-]hh:]mm:ss", ps's elapsed time, in seconds.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn parse_etime(s: &str) -> Option<u64> {
    let s = s.trim();
    let (days, rest) = match s.split_once('-') { Some((d, r)) => (d.parse::<u64>().ok()?, r), None => (0, s) };
    let mut secs = 0u64;
    for part in rest.split(':') { secs = secs * 60 + part.parse::<u64>().ok()?; }
    if rest.split(':').count() > 3 || rest.is_empty() { return None; }
    Some(days * 86400 + secs)
}

/// How long ago this user's session began: the age of their loginwindow,
/// which macOS starts for the user at login. None when it cannot be told.
#[cfg(target_os = "macos")]
fn secs_since_session() -> Option<u64> {
    if let Ok(v) = std::env::var("SHROUDLY_TEST_SESSION_AGE") { return v.parse().ok(); }
    let uid = unsafe { libc::getuid() };
    let out = std::process::Command::new("/bin/ps").args(["-axo", "uid=,etime=,comm="]).output().ok()?;
    let text = String::from_utf8_lossy(&out.stdout);
    text.lines().filter_map(|l| {
        let mut f = l.split_whitespace();
        let u: u32 = f.next()?.parse().ok()?;
        let e = parse_etime(f.next()?)?;
        let comm: String = f.collect::<Vec<_>>().join(" ");
        (u == uid && comm.ends_with("/loginwindow")).then_some(e)
    }).min()
}

/// macOS hands a login item's start an Apple event saying so
/// (keyAEPropData = keyAELaunchedAsLogInItem); read while the app finishes
/// launching, which is when Tauri's setup runs. Where it says nothing,
/// decide_login judges by the login item, the parent and the session's age.
pub fn opened_at_login() -> bool {
    #[cfg(target_os = "macos")]
    {
        use objc2_foundation::NSAppleEventManager;
        const KEY_AE_PROP_DATA: u32 = u32::from_be_bytes(*b"prdt");
        const LAUNCHED_AS_LOGIN_ITEM: u32 = u32::from_be_bytes(*b"lgit");
        let m = NSAppleEventManager::sharedAppleEventManager();
        let event = m.currentAppleEvent()
            .and_then(|ev| ev.paramDescriptorForKeyword(KEY_AE_PROP_DATA))
            .map(|p| p.enumCodeValue() == LAUNCHED_AS_LOGIN_ITEM);
        let autostart = std::env::args().any(|a| a == "--autostart");
        if event == Some(true) || autostart { return true; }
        let parent_is_launchd = std::env::var("SHROUDLY_TEST_PARENT_LAUNCHD").is_ok() || std::os::unix::process::parent_id() == 1;
        if !parent_is_launchd { return false; }
        let item_on = std::env::var("SHROUDLY_TEST_LOGIN_ITEM").is_ok()
            || item(None).ok().and_then(|v| v.get("openAtLogin").and_then(Value::as_bool)).unwrap_or(false);
        let r = decide_login(event, autostart, item_on, parent_is_launchd, if item_on { secs_since_session() } else { None });
        crate::trace(&format!("login start: event {event:?}, item {item_on}, launchd {parent_is_launchd}: {r}"));
        r
    }
    #[cfg(not(target_os = "macos"))]
    { false }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn etime() {
        assert_eq!(parse_etime("01:10"), Some(70));
        assert_eq!(parse_etime("1:02:03"), Some(3723));
        assert_eq!(parse_etime("2-01:00:00"), Some(2 * 86400 + 3600));
        assert_eq!(parse_etime(""), None);
        assert_eq!(parse_etime("x:10"), None);
    }
    #[test]
    fn login() {
        assert!(decide_login(Some(true), false, false, false, None));
        assert!(decide_login(None, true, false, false, None));
        assert!(decide_login(None, false, true, true, Some(70)));
        assert!(!decide_login(None, false, true, true, Some(LOGIN_WINDOW_SECS + 1)));
        assert!(!decide_login(None, false, false, true, Some(10)));
        assert!(!decide_login(None, false, true, false, Some(10)));
        assert!(!decide_login(Some(false), false, true, true, None));
    }
}
