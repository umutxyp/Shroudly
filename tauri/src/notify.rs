//! Notifications, each told back to the Node part when it is clicked
//! (Electron's Notification 'click', which opens the window).
//!
//!   macOS    the user notification centre (mac-notification-sys)
//!   Windows  a toast under Shroudly's AppUserModelID, the one the installer's
//!            shortcut carries (me.codeshare.shroudly)
//!   Linux    the desktop's notification service (D-Bus), its default action

use crate::bridge::Bridge;
use serde_json::{json, Value};
use std::sync::Arc;
#[cfg(target_os = "macos")]
use std::sync::atomic::{AtomicUsize, Ordering};

pub const APP_ID: &str = "me.codeshare.shroudly";

#[cfg(target_os = "macos")]
static WAITING: AtomicUsize = AtomicUsize::new(0);

pub fn show(_app: &tauri::AppHandle, bridge: &Arc<Bridge>, m: &Value) -> Result<Value, String> {
    let nid = m.get("nid").and_then(Value::as_u64).unwrap_or(0);
    let title = m.get("title").and_then(Value::as_str).unwrap_or("Shroudly").to_string();
    let body = m.get("body").and_then(Value::as_str).unwrap_or("").to_string();
    let clicked = { let b = bridge.clone(); move || b.event(json!({ "ev": "notify", "nid": nid, "type": "click" })) };
    let closed = { let b = bridge.clone(); move || b.event(json!({ "ev": "notify", "nid": nid, "type": "close" })) };

    #[cfg(target_os = "macos")]
    {
        use mac_notification_sys::{Notification, NotificationResponse};
        static SET: std::sync::Once = std::sync::Once::new();
        SET.call_once(|| { let _ = mac_notification_sys::set_application(APP_ID); });
        // Waiting for the click holds a thread for as long as the
        // notification stays in the centre: a few at most.
        let wait = WAITING.fetch_add(1, Ordering::SeqCst) < 6;
        let r = Notification::new().title(&title).message(&body).wait_for_click(wait).send();
        WAITING.fetch_sub(1, Ordering::SeqCst);
        match r {
            Ok(NotificationResponse::Click) | Ok(NotificationResponse::ActionButton(_)) => clicked(),
            Ok(_) => closed(),
            Err(e) => return Err(e.to_string()),
        }
    }
    #[cfg(windows)]
    {
        use tauri_winrt_notification::Toast;
        let c = std::sync::Mutex::new(Some(clicked));
        Toast::new(APP_ID)
            .title(&title)
            .text1(&body)
            .on_activated(move |_| { if let Some(f) = c.lock().unwrap().take() { f(); } Ok(()) })
            .on_dismissed(move |_| { closed(); Ok(()) })
            .show()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let mut n = notify_rust::Notification::new();
        n.summary(&title).body(&body).appname("Shroudly").action("default", "Shroudly");
        if let Some(i) = m.get("icon").and_then(Value::as_str) { n.icon(i); }
        let h = n.show().map_err(|e| e.to_string())?;
        h.wait_for_action(|a| if a == "default" { clicked() } else { closed() });
    }
    Ok(Value::Null)
}
