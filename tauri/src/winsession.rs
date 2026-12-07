//! Windows: logoff, shutdown, sleep and the lock screen come as window
//! messages to top-level windows, so a hidden one of its own hears them
//! (Electron's BaseWindow did the same for main.js):
//!
//!   WM_ENDSESSION        'session-end', asked of the Node part and waited for:
//!                        Windows ends the process once this returns
//!   WM_POWERBROADCAST    'suspend' and 'resume'
//!   WM_WTSSESSION_CHANGE 'lock-screen' and 'unlock-screen'

use crate::bridge::Bridge;
use serde_json::json;
use std::sync::{Arc, OnceLock};
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::System::RemoteDesktop::{WTSRegisterSessionNotification, NOTIFY_FOR_THIS_SESSION};
use windows_sys::Win32::UI::WindowsAndMessaging::*;

static BRIDGE: OnceLock<Arc<Bridge>> = OnceLock::new();

const PBT_APMSUSPEND: usize = 0x4;
const PBT_APMRESUMEAUTOMATIC: usize = 0x12;
const WTS_SESSION_LOCK: usize = 0x7;
const WTS_SESSION_UNLOCK: usize = 0x8;

unsafe extern "system" fn proc_(h: HWND, msg: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    let tell = |t: &str| if let Some(b) = BRIDGE.get() { b.event(json!({ "ev": "power", "type": t })); };
    match msg {
        WM_QUERYENDSESSION => return 1,
        WM_ENDSESSION => {
            if w != 0 {
                if let Some(b) = BRIDGE.get() {
                    let _ = b.ask(json!({ "ev": "app", "type": "session-end" }), crate::sysevents::ANSWER_WAIT);
                }
            }
            return 0;
        }
        WM_POWERBROADCAST => {
            match w { PBT_APMSUSPEND => tell("suspend"), PBT_APMRESUMEAUTOMATIC => tell("resume"), _ => {} }
            return 1;
        }
        WM_WTSSESSION_CHANGE => {
            match w { WTS_SESSION_LOCK => tell("lock-screen"), WTS_SESSION_UNLOCK => tell("unlock-screen"), _ => {} }
            return 0;
        }
        _ => {}
    }
    DefWindowProcW(h, msg, w, l)
}

pub fn watch(bridge: Arc<Bridge>) {
    let _ = BRIDGE.set(bridge);
    std::thread::spawn(|| unsafe {
        let inst = GetModuleHandleW(std::ptr::null());
        let class: Vec<u16> = "ShroudlySessionWatch\0".encode_utf16().collect();
        let wc = WNDCLASSW {
            style: 0, lpfnWndProc: Some(proc_), cbClsExtra: 0, cbWndExtra: 0, hInstance: inst,
            hIcon: std::ptr::null_mut(), hCursor: std::ptr::null_mut(), hbrBackground: std::ptr::null_mut(),
            lpszMenuName: std::ptr::null(), lpszClassName: class.as_ptr(),
        };
        RegisterClassW(&wc);
        // Top-level (not message-only: those are not told of logoff), never shown.
        let h = CreateWindowExW(WS_EX_TOOLWINDOW, class.as_ptr(), class.as_ptr(), WS_POPUP, 0, 0, 0, 0,
            std::ptr::null_mut(), std::ptr::null_mut(), inst, std::ptr::null());
        if h.is_null() { return; }
        WTSRegisterSessionNotification(h, NOTIFY_FOR_THIS_SESSION);
        let mut msg: MSG = std::mem::zeroed();
        while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    });
}
