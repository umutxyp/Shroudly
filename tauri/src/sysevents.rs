//! What the system says, as Electron's powerMonitor and app told it:
//! sleep ('suspend'), wake ('resume'), the screen locked and unlocked, and
//! the computer shutting down or the user logging off. The last two are
//! asked of the Node part, which puts the system proxy back, and waited for
//! (a few seconds at most) before the system is let go on.
//!
//!   Windows  winsession.rs (a hidden window's messages)
//!   macOS    NSWorkspace's notifications, and the screen lock's
//!   Linux    systemd-logind on the system bus, with a delay lock for
//!            shutdown and sleep so there is time to answer

use crate::bridge::Bridge;
#[cfg(unix)]
use serde_json::json;
use std::sync::Arc;
use std::time::Duration;

pub const ANSWER_WAIT: Duration = Duration::from_secs(5);

#[cfg(unix)]
fn tell(b: &Bridge, t: &str) { b.event(json!({ "ev": "power", "type": t })); }
#[cfg(unix)]
fn ask(b: &Bridge, t: &str) { let _ = b.ask(json!({ "ev": "power", "type": t }), ANSWER_WAIT); }

#[cfg(target_os = "macos")]
pub fn watch(bridge: Arc<Bridge>) {
    use block2::RcBlock;
    use objc2_app_kit::{NSWorkspace, NSWorkspaceDidWakeNotification, NSWorkspaceWillPowerOffNotification, NSWorkspaceWillSleepNotification};
    use objc2_foundation::{NSDistributedNotificationCenter, NSNotification, NSNotificationCenter, NSString};
    use std::ptr::NonNull;

    let on = |nc: &NSNotificationCenter, name: &NSString, f: Box<dyn Fn()>| {
        let block = RcBlock::new(move |_n: NonNull<NSNotification>| f());
        let obs = unsafe { nc.addObserverForName_object_queue_usingBlock(Some(name), None, None, &block) };
        std::mem::forget(obs);
    };
    unsafe {
        let ws = NSWorkspace::sharedWorkspace();
        let nc = ws.notificationCenter();
        let b = bridge.clone();
        on(&nc, NSWorkspaceWillSleepNotification, Box::new(move || tell(&b, "suspend")));
        let b = bridge.clone();
        on(&nc, NSWorkspaceDidWakeNotification, Box::new(move || tell(&b, "resume")));
        let b = bridge.clone();
        on(&nc, NSWorkspaceWillPowerOffNotification, Box::new(move || ask(&b, "shutdown")));
        let dc = NSDistributedNotificationCenter::defaultCenter();
        let b = bridge.clone();
        on(&dc, &NSString::from_str("com.apple.screenIsLocked"), Box::new(move || tell(&b, "lock-screen")));
        let b = bridge.clone();
        on(&dc, &NSString::from_str("com.apple.screenIsUnlocked"), Box::new(move || tell(&b, "unlock-screen")));
    }
}

#[cfg(all(unix, not(target_os = "macos")))]
pub fn watch(bridge: Arc<Bridge>) {
    std::thread::spawn(move || { let _ = logind(bridge); });
}

#[cfg(all(unix, not(target_os = "macos")))]
fn logind(bridge: Arc<Bridge>) -> zbus::Result<()> {
    use zbus::blocking::{Connection, Proxy};
    let conn = Connection::system()?;
    let mgr = Proxy::new(&conn, "org.freedesktop.login1", "/org/freedesktop/login1", "org.freedesktop.login1.Manager")?;
    // A delay lock: logind waits for it (up to its InhibitDelayMaxSec) before
    // it shuts down or sleeps, and the lock is let go once the app answered.
    let take = |what: &str| -> Option<zbus::zvariant::OwnedFd> {
        mgr.call("Inhibit", &(what, "Shroudly", "Putting the system proxy back", "delay")).ok()
    };
    let mut shut_lock = take("shutdown");
    let mut sleep_lock = take("sleep");

    // This session's lock and unlock.
    let b = bridge.clone();
    let c2 = conn.clone();
    std::thread::spawn(move || -> zbus::Result<()> {
        let mgr = Proxy::new(&c2, "org.freedesktop.login1", "/org/freedesktop/login1", "org.freedesktop.login1.Manager")?;
        let path: zbus::zvariant::OwnedObjectPath = match std::env::var("XDG_SESSION_ID") {
            Ok(id) => mgr.call("GetSession", &(id,))?,
            Err(_) => mgr.call("GetSessionByPID", &(std::process::id(),))?,
        };
        let sess = Proxy::new(&c2, "org.freedesktop.login1", path, "org.freedesktop.login1.Session")?;
        let lock = sess.receive_signal("Lock")?;
        let b2 = b.clone();
        std::thread::spawn(move || for _ in lock { tell(&b2, "lock-screen"); });
        for _ in sess.receive_signal("Unlock")? { tell(&b, "unlock-screen"); }
        Ok(())
    });

    let b = bridge.clone();
    let sleeps = mgr.receive_signal("PrepareForSleep")?;
    let mgr2 = Proxy::new(&conn, "org.freedesktop.login1", "/org/freedesktop/login1", "org.freedesktop.login1.Manager")?;
    std::thread::spawn(move || {
        for m in sleeps {
            let going: bool = m.body().deserialize().unwrap_or(false);
            if going {
                tell(&b, "suspend");
                sleep_lock = None;
            } else {
                tell(&b, "resume");
                sleep_lock = mgr2.call("Inhibit", &("sleep", "Shroudly", "Putting the system proxy back", "delay")).ok();
            }
        }
    });
    for m in mgr.receive_signal("PrepareForShutdown")? {
        let going: bool = m.body().deserialize().unwrap_or(false);
        if going {
            ask(&bridge, "shutdown");
            shut_lock = None;
        } else {
            shut_lock = take("shutdown");
        }
    }
    let _ = shut_lock;
    Ok(())
}

#[cfg(windows)]
pub fn watch(bridge: Arc<Bridge>) { crate::winsession::watch(bridge); }
