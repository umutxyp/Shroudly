//! What the Node part asks of the shell, and what the shell tells it.
//! The names follow Electron's API, which electron/shim/ stands in for.

use crate::bridge::Bridge;
use crate::winhost::{Out, OutState};
use base64::Engine as _;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::image::Image;
use tauri::menu::{CheckMenuItem, IsMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, RunEvent, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};

#[derive(Default)]
pub struct Shell {
    pub exit_code: Mutex<Option<i32>>,
    /// app.relaunch: the command line the next start gets.
    pub relaunch: Mutex<Option<Vec<String>>>,
    /// macOS: this start was a login item's (Electron's wasOpenedAtLogin).
    pub opened_at_login: Mutex<bool>,
    pub child_pid: Mutex<Option<u32>>,
    tray: Mutex<Option<TrayIcon>>,
    /// Per window: was it minimized when last looked at (for 'minimize' and
    /// 'restore', which Tauri does not report itself).
    minimized: Mutex<std::collections::HashMap<String, bool>>,
    /// macOS: where each window's traffic lights go (Electron's
    /// trafficLightPosition), put back whenever AppKit moves them.
    lights: Mutex<std::collections::HashMap<String, (f64, f64)>>,
}

fn s<'a>(m: &'a Value, k: &str) -> Option<&'a str> { m.get(k).and_then(Value::as_str) }
fn f(m: &Value, k: &str) -> Option<f64> { m.get(k).and_then(Value::as_f64) }
fn b(m: &Value, k: &str) -> Option<bool> { m.get(k).and_then(Value::as_bool) }

/// One request from the Node part. Answered at once, except for what waits
/// on the user (dialogs), which is answered from a thread of its own so that
/// nothing else waits behind it.
pub fn handle(app: &AppHandle, bridge: &Arc<Bridge>, msg: Value) {
    let id = msg.get("id").and_then(Value::as_u64).unwrap_or(0);
    let op = s(&msg, "op").unwrap_or("").to_string();
    if op == "ipc.reply" {
        let rid = msg.get("rid").and_then(Value::as_u64).unwrap_or(0);
        let r = if b(&msg, "ok").unwrap_or(false) { Ok(msg.get("v").cloned().unwrap_or(Value::Null)) } else { Err(s(&msg, "err").unwrap_or("failed").to_string()) };
        bridge.answered(rid, r);
        return;
    }
    if op == "win.create" {
        // The window's process is started here, in order with the requests
        // after it; its answer is waited for on a thread of its own.
        match crate::winhost::create(bridge, &msg) {
            Err(e) => { if id != 0 { bridge.reply(id, Err(e)); } }
            Ok(made) => {
                let bridge = bridge.clone();
                std::thread::spawn(move || { let r = made(); if id != 0 { bridge.reply(id, r); } });
            }
        }
        return;
    }
    if op.starts_with("dialog.") || op == "notify" {
        let (app, bridge) = (app.clone(), bridge.clone());
        std::thread::spawn(move || {
            let r = run(&app, &bridge, &op, &msg);
            if id != 0 { bridge.reply(id, r); }
        });
        return;
    }
    let r = run(app, bridge, &op, &msg);
    if id != 0 { bridge.reply(id, r); }
}

fn run(app: &AppHandle, bridge: &Arc<Bridge>, op: &str, m: &Value) -> Result<Value, String> {
    let st = app.state::<Shell>();
    match op {
        // ── the app ───────────────────────────────────────────────────────
        "app.exit" => { *st.exit_code.lock().unwrap() = Some(m.get("code").and_then(Value::as_i64).unwrap_or(0) as i32); Ok(Value::Null) }
        "app.hello" => Ok(json!({
            "locales": sys_locale::get_locales().collect::<Vec<_>>(),
            "dark": dark(),
            "openedAtLogin": *st.opened_at_login.lock().unwrap(),
        })),
        "app.relaunch" => {
            let args = m.get("args").and_then(Value::as_array).map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect()).unwrap_or_default();
            *st.relaunch.lock().unwrap() = Some(args);
            Ok(Value::Null)
        }
        "app.loginItem" => crate::login::item(m.get("set").and_then(Value::as_bool)),
        // The Dock icon, the app's menu and bringing it to the front belong
        // to the window's process (winhost.rs): the shell itself stays out
        // of the Dock.
        "app.dock" => Ok(Value::Null),
        "app.dockIcon" | "app.menu" => { crate::winhost::app_wide(op, m); Ok(Value::Null) }
        "app.focus" => { crate::winhost::focus(m); Ok(Value::Null) }
        "app.locales" => Ok(json!(sys_locale::get_locales().collect::<Vec<_>>())),
        "app.idle" => Ok(json!(user_idle::UserIdle::get_time().map(|t| t.as_seconds()).unwrap_or(0))),
        // The computer stays awake while something at home uses it
        // (shim/electron.js, powerSaveBlocker). Windows keeps this for the
        // thread that asked, so the one that is always there asks.
        "app.awake" => {
            #[cfg(windows)]
            {
                let on = b(m, "on").unwrap_or(false);
                let _ = app.run_on_main_thread(move || unsafe {
                    use windows_sys::Win32::System::Power::*;
                    SetThreadExecutionState(if on { ES_CONTINUOUS | ES_SYSTEM_REQUIRED } else { ES_CONTINUOUS });
                });
            }
            Ok(Value::Null)
        }
        "app.theme" => Ok(json!({ "dark": dark() })),

        // ── windows: each in a process of its own (winhost.rs) ───────────
        "win.create" => crate::winhost::create(bridge, m).and_then(|made| made()),
        "win.call" => crate::winhost::call(s(m, "label").ok_or("no window")?, m),
        "win.state" => crate::winhost::state(s(m, "label").ok_or("no window")?, m),
        "win.send" => { crate::winhost::tell(s(m, "label").ok_or("no window")?, m); Ok(Value::Null) }

        // ── the tray icon ─────────────────────────────────────────────────
        "tray.create" => {
            // Linux: the tray goes through libayatana-appindicator3 (or the
            // older libappindicator3), which tray-icon loads when the first
            // icon is made and panics without; with panic = "abort" that ended
            // Shroudly a second after it opened on systems that lack it
            // (CachyOS/Arch, KDE and others install neither by default). No
            // library: no tray icon, and the app goes on (a second start
            // brings the window back, as on desktops that show no tray).
            #[cfg(target_os = "linux")]
            if !tray_library() {
                crate::trace("no tray icon: neither libayatana-appindicator3.so.1 nor libappindicator3.so.1 loads");
                eprintln!("Shroudly: no tray icon (install libayatana-appindicator for one)");
                return Err("no tray library".into());
            }
            let img = image(m.get("image").unwrap_or(&Value::Null))?;
            let b1 = bridge.clone();
            let b2 = bridge.clone();
            let mut tb = TrayIconBuilder::with_id("shroudly")
                .icon(img)
                .show_menu_on_left_click(cfg!(any(target_os = "macos", target_os = "linux")))
                .on_tray_icon_event(move |_t, ev| match ev {
                    TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } => b1.event(json!({ "ev": "tray", "type": "click" })),
                    TrayIconEvent::DoubleClick { button: MouseButton::Left, .. } => b1.event(json!({ "ev": "tray", "type": "double-click" })),
                    TrayIconEvent::Click { button: MouseButton::Right, button_state: MouseButtonState::Up, .. } => b1.event(json!({ "ev": "tray", "type": "right-click" })),
                    _ => {}
                })
                .on_menu_event(move |_app, ev| b2.event(json!({ "ev": "menu", "id": ev.id().0 })));
            if let Some(t) = s(m, "tooltip") { tb = tb.tooltip(t); }
            if b(m, "template").unwrap_or(false) { tb = tb.icon_templated(image(m.get("image").unwrap_or(&Value::Null))?); }
            let tray = tb.build(app).map_err(|e| e.to_string())?;
            *st.tray.lock().unwrap() = Some(tray);
            Ok(Value::Null)
        }
        "tray.image" => {
            let g = st.tray.lock().unwrap();
            let t = g.as_ref().ok_or("no tray icon")?;
            let img = image(m.get("image").unwrap_or(&Value::Null))?;
            if b(m, "template").unwrap_or(false) { t.set_icon_templated(Some(img)) } else { t.set_icon(Some(img)) }.map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "tray.tooltip" => {
            let g = st.tray.lock().unwrap();
            let t = g.as_ref().ok_or("no tray icon")?;
            t.set_tooltip(s(m, "text")).map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "tray.menu" => {
            let menu = build_menu(app, m.get("items").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]))?;
            let g = st.tray.lock().unwrap();
            let t = g.as_ref().ok_or("no tray icon")?;
            t.set_menu(Some(menu)).map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "tray.destroy" => {
            // Taken out first: the lock is not held while the main thread works.
            let icon = st.tray.lock().unwrap().take();
            if let Some(t) = icon { remove_tray(app, t); }
            Ok(Value::Null)
        }

        // ── notifications, dialogs, the desktop ───────────────────────────
        "notify" => crate::notify::show(app, bridge, m),
        "dialog.message" => message_box(app, m),
        "dialog.error" => {
            let d = rfd::AsyncMessageDialog::new().set_level(rfd::MessageLevel::Error)
                .set_title(s(m, "title").unwrap_or("Shroudly")).set_description(s(m, "content").unwrap_or(""))
                .set_buttons(rfd::MessageButtons::Ok);
            tauri::async_runtime::block_on(d.show());
            Ok(Value::Null)
        }
        "dialog.open" => {
            let mut d = rfd::AsyncFileDialog::new();
            if let Some(t) = s(m, "title") { d = d.set_title(t); }
            if let Some(p) = s(m, "defaultPath") { d = d.set_directory(p); }
            if let Some(w) = s(m, "parent").and_then(|l| app.get_webview_window(l)) { d = d.set_parent(&w); }
            let picked = if b(m, "directory").unwrap_or(false) {
                tauri::async_runtime::block_on(d.pick_folder()).map(|h| vec![h.path().to_path_buf()]).unwrap_or_default()
            } else {
                tauri::async_runtime::block_on(d.pick_file()).map(|h| vec![h.path().to_path_buf()]).unwrap_or_default()
            };
            Ok(json!({ "canceled": picked.is_empty(), "filePaths": picked }))
        }
        "shell.open" => {
            let url = s(m, "url").ok_or("no url")?;
            // Or one page of macOS' own settings (home:set, main.js).
            let mac = cfg!(target_os = "macos") && url == "x-apple.systempreferences:com.apple.preference.security?Privacy_LocalNetwork";
            if !(mac || url.starts_with("https://") || url.starts_with("http://") || url.starts_with("mailto:")) { return Err("not a web address".into()); }
            open::that_detached(url).map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "shell.openPath" => { open::that_detached(s(m, "path").ok_or("no path")?).map_err(|e| e.to_string())?; Ok(Value::Null) }
        "shell.reveal" => { reveal(&PathBuf::from(s(m, "path").ok_or("no path")?)); Ok(Value::Null) }
        "clip.read" => Ok(json!(arboard::Clipboard::new().and_then(|mut c| c.get_text()).unwrap_or_default())),
        "clip.write" => {
            arboard::Clipboard::new().and_then(|mut c| c.set_text(s(m, "text").unwrap_or("").to_string())).map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "screen" => Ok(screens(app)),
        _ => Err(format!("unknown request {op}")),
    }
}

// ── windows ─────────────────────────────────────────────────────────────────

/// What the shell asks of a window process (winhost.rs run_child).
pub fn window_op(app: &AppHandle, out: &Arc<dyn Out>, op: &str, m: &Value) -> Result<Value, String> {
    match op {
        "win.create" => {
            #[cfg(target_os = "macos")]
            {
                let a = app.clone();
                let _ = app.run_on_main_thread(move || { let _ = a.set_activation_policy(tauri::ActivationPolicy::Regular); });
            }
            if let Some(menu) = m.get("menu") { let _ = window_op(app, out, "app.menu", menu); }
            if let Some(icon) = m.get("dockIcon") { let _ = window_op(app, out, "app.dockIcon", icon); }
            create_window(app, out, m)
        }
        "win.call" => {
            let label = s(m, "label").ok_or("no window")?;
            let w = app.get_webview_window(label).ok_or("no such window")?;
            let r = win_call(&w, s(m, "m").unwrap_or(""), m);
            if matches!(s(m, "m"), Some("show") | Some("focus")) { activate(app); }
            // Not on one just destroyed: there are no buttons left to move.
            if s(m, "m") != Some("destroy") { lights(app, &w); }
            r
        }
        "win.state" => {
            let label = s(m, "label").ok_or("no window")?;
            match app.get_webview_window(label) {
                None => Ok(json!({ "exists": false })),
                Some(w) => Ok(win_state(&w)),
            }
        }
        "win.send" => {
            let label = s(m, "label").ok_or("no window")?;
            if let Some(w) = app.get_webview_window(label) {
                let payload = json!({ "ch": m.get("ch"), "args": m.get("args").cloned().unwrap_or(json!([])) });
                w.eval(&format!("window.__shroudlyIpc && window.__shroudlyIpc({payload})")).map_err(|e| e.to_string())?;
            }
            Ok(Value::Null)
        }
        "app.menu" => {
            match m.get("items").and_then(Value::as_array) {
                Some(items) => { let menu = build_menu(app, items)?; app.set_menu(menu).map_err(|e| e.to_string())?; }
                None => { let _ = app.remove_menu(); }
            }
            // The menu's clicks go to the app like the tray menu's. Once: the
            // menu is made again with each language, and every listener added
            // stays, so one click arrived as many times.
            static LISTENING: std::sync::Once = std::sync::Once::new();
            LISTENING.call_once(|| {
                let o = out.clone();
                app.on_menu_event(move |_app, ev| o.event(json!({ "ev": "menu", "id": ev.id().0 })));
            });
            Ok(Value::Null)
        }
        "app.dockIcon" => { dock_icon(app, s(m, "png").map(str::to_string)); Ok(Value::Null) }
        "app.focus" => { activate(app); Ok(Value::Null) }
        _ => Err(format!("unknown window request {op}")),
    }
}

/// The tray icon let go where it was made, on the main thread, and gone when
/// this returns. Requests are answered on a thread of their own, and the last
/// hold on the icon was let go there: macOS 27 ends a program that takes its
/// menu bar icon away from another thread ("Shroudly quit unexpectedly"), so
/// every quit, update and restart ended in a crash, a restart did not come
/// back, and hiding the icon in Settings took all of Shroudly with it.
/// Windows removes the icon's hidden window only on the thread that made it,
/// and GTK (Linux) is for one thread alone.
fn remove_tray(app: &AppHandle, icon: TrayIcon) {
    let (done, gone) = std::sync::mpsc::channel();
    let a = app.clone();
    let asked = app.run_on_main_thread(move || {
        drop(a.remove_tray_by_id(icon.id()));
        drop(icon);
        let _ = done.send(());
    });
    // Not for ever: a quit goes on without it.
    let ok = asked.is_ok() && gone.recv_timeout(std::time::Duration::from_secs(3)).is_ok();
    crate::trace(if ok { "tray icon removed" } else { "tray icon not removed in time" });
}

/// macOS: this window process to the front (it was started by the shell,
/// which is not in front itself).
fn activate(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    {
        let _ = app.run_on_main_thread(|| {
            use objc2_app_kit::NSApplication;
            use objc2_foundation::MainThreadMarker;
            if let Some(mtm) = MainThreadMarker::new() {
                #[allow(deprecated)]
                NSApplication::sharedApplication(mtm).activateIgnoringOtherApps(true);
            }
        });
    }
    #[cfg(not(target_os = "macos"))]
    { let _ = app; }
}

fn create_window(app: &AppHandle, out: &Arc<dyn Out>, m: &Value) -> Result<Value, String> {
    let label = s(m, "label").ok_or("no label")?.to_string();
    if app.get_webview_window(&label).is_some() { return Err("a window of that name is open".into()); }
    let url = s(m, "url").ok_or("no address")?;
    let o = m.get("opts").cloned().unwrap_or(json!({}));
    crate::trace(&format!("making window {label}"));
    crate::assets::from(s(m, "assets"));
    let mut wb = WebviewWindowBuilder::new(app, &label, WebviewUrl::App(PathBuf::from(url)))
        .title(s(&o, "title").unwrap_or("Shroudly"))
        .inner_size(f(&o, "width").unwrap_or(800.0), f(&o, "height").unwrap_or(600.0))
        .visible(b(&o, "show").unwrap_or(true))
        .center()
        .initialization_script(crate::preload::script(m.get("sync").filter(|v| v.is_object()).cloned().unwrap_or(json!({})), s(m, "preload")));
    if let (Some(w), Some(h)) = (f(&o, "minWidth"), f(&o, "minHeight")) { wb = wb.min_inner_size(w, h); }
    if let (Some(w), Some(h)) = (f(&o, "maxWidth"), f(&o, "maxHeight")) { wb = wb.max_inner_size(w, h); }
    if let Some(c) = s(&o, "backgroundColor").and_then(color) { wb = wb.background_color(c); }
    if let Some(p) = s(&o, "icon") { if let Ok(i) = Image::from_path(p) { wb = wb.icon(i).map_err(|e| e.to_string())?; } }
    if b(&o, "frameless").unwrap_or(false) {
        #[cfg(target_os = "macos")]
        {
            wb = wb.title_bar_style(tauri::TitleBarStyle::Overlay).hidden_title(true);
            if let (Some(x), Some(y)) = (f(&o, "trafficX"), f(&o, "trafficY")) {
                app.state::<Shell>().lights.lock().unwrap().insert(label.clone(), (x, y));
            }
        }
        #[cfg(not(target_os = "macos"))]
        { wb = wb.decorations(false).shadow(true); }
    }
    // Links leave for the browser; the window itself never goes anywhere
    // but the app's own pages.
    wb = wb.on_navigation(|u| {
        let own = u.scheme() == "tauri" || u.host_str() == Some("tauri.localhost") || (cfg!(debug_assertions) && u.host_str() == Some("localhost"));
        if !own && (u.scheme() == "http" || u.scheme() == "https") { let _ = open::that_detached(u.as_str()); }
        own
    });
    wb = wb.on_new_window(|u, _features| {
        if u.scheme() == "http" || u.scheme() == "https" { let _ = open::that_detached(u.as_str()); }
        tauri::webview::NewWindowResponse::Deny
    });
    let b1 = out.clone();
    let l1 = label.clone();
    wb = wb.on_page_load(move |_w, p| {
        if matches!(p.event(), tauri::webview::PageLoadEvent::Finished) {
            b1.event(json!({ "ev": "win", "label": l1, "type": "ready-to-show" }));
        }
    });
    crate::trace("building the web view");
    let w = wb.build().map_err(|e| e.to_string())?;
    crate::trace("web view built");
    lights(app, &w);
    let b2 = out.clone();
    let l2 = label.clone();
    let app2 = app.clone();
    w.on_window_event(move |ev| {
        let tell = |t: &str| b2.event(json!({ "ev": "win", "label": l2, "type": t }));
        match ev {
            // Whether it closes is the app's to say (Electron's 'close' and
            // preventDefault): it hides the window, or destroys it.
            WindowEvent::CloseRequested { api, .. } => { api.prevent_close(); tell("close"); }
            WindowEvent::Destroyed => {
                tell("closed");
                app2.state::<Shell>().minimized.lock().unwrap().remove(&l2);
                app2.state::<Shell>().lights.lock().unwrap().remove(&l2);
                // What the page and its engine held is freed by now, but the
                // allocator keeps the pages: given back once things settle.
                std::thread::spawn(|| { std::thread::sleep(std::time::Duration::from_secs(3)); crate::trim::memory(); });
            }
            WindowEvent::Focused(true) => {
                tell("focus");
                if let Some(w) = app2.get_webview_window(&l2) { lights(&app2, &w); }
            }
            WindowEvent::Focused(false) => tell("blur"),
            WindowEvent::Moved(_) => tell("moved"),
            WindowEvent::Resized(_) => {
                tell("resize");
                if let Some(w) = app2.get_webview_window(&l2) {
                    lights(&app2, &w);
                    let now = w.is_minimized().unwrap_or(false);
                    let st = app2.state::<Shell>();
                    let mut g = st.minimized.lock().unwrap();
                    let was = g.insert(l2.clone(), now).unwrap_or(false);
                    if now && !was { tell("minimize"); }
                    if !now && was { tell("restore"); }
                }
            }
            WindowEvent::ScaleFactorChanged { .. } => b2.event(json!({ "ev": "screen", "type": "display-metrics-changed" })),
            WindowEvent::ThemeChanged(_) => b2.event(json!({ "ev": "theme", "dark": dark() })),
            _ => {}
        }
    });
    Ok(json!({ "label": w.label() }))
}

/// macOS: the traffic lights where the app put them (x from the left, y
/// from the top, as Electron's trafficLightPosition): the title bar's
/// container made as tall as a button with y above and below it, the
/// buttons moved along it (AppKit keeps them 9 pt up inside it on macOS 26
/// and later, so a container of button + y alone pushed them up instead). AppKit puts them back at its own place when the
/// window is shown, resized, goes full screen or changes its look, so this
/// runs again after each of those. Elsewhere: nothing.
fn lights(app: &AppHandle, w: &WebviewWindow) {
    #[cfg(target_os = "macos")]
    {
        let Some(&(x, y)) = app.state::<Shell>().lights.lock().unwrap().get(w.label()) else { return };
        // Asked for there, when it runs: the window may be gone by then.
        let (app, label) = (app.clone(), w.label().to_string());
        let _ = w.run_on_main_thread(move || unsafe {
            use objc2_app_kit::{NSWindow, NSWindowButton};
            let Some(w) = app.get_webview_window(&label) else { return };
            let Ok(ptr) = w.ns_window() else { return };
            let win: &NSWindow = &*(ptr as *const NSWindow);
            let Some(close) = win.standardWindowButton(NSWindowButton::CloseButton) else { return };
            let Some(mini) = win.standardWindowButton(NSWindowButton::MiniaturizeButton) else { return };
            let zoom = win.standardWindowButton(NSWindowButton::ZoomButton);
            let Some(container) = close.superview().and_then(|v| v.superview()) else { return };
            let cr = close.frame();
            // A bar as tall as a button with y above and below it, so the
            // button sits y from the top however AppKit counts inside it.
            let height = cr.size.height + 2.0 * y;
            let mut r = container.frame();
            r.size.height = height;
            r.origin.y = win.frame().size.height - height;
            container.setFrame(r);
            let gap = mini.frame().origin.x - cr.origin.x;
            for (i, btn) in [Some(close), Some(mini), zoom].into_iter().flatten().enumerate() {
                let mut o = btn.frame().origin;
                o.x = x + i as f64 * gap;
                o.y = y;
                btn.setFrameOrigin(o);
            }
        });
    }
    #[cfg(not(target_os = "macos"))]
    { let _ = (app, w); }
}

fn win_call(w: &WebviewWindow, method: &str, m: &Value) -> Result<Value, String> {
    let e = |r: tauri::Result<()>| r.map_err(|e| e.to_string());
    match method {
        "show" => { e(w.show())?; e(w.unminimize())?; e(w.set_focus())?; }
        "showInactive" => e(w.show())?,
        "hide" => e(w.hide())?,
        "focus" => e(w.set_focus())?,
        "minimize" => e(w.minimize())?,
        "maximize" => e(w.maximize())?,
        "unmaximize" => e(w.unmaximize())?,
        "toggleMaximize" => { if w.is_maximized().unwrap_or(false) { e(w.unmaximize())? } else { e(w.maximize())? } }
        "restore" => { e(w.unminimize())?; e(w.show())?; }
        "destroy" => e(w.destroy())?,
        "center" => e(w.center())?,
        "setTitle" => e(w.set_title(s(m, "title").unwrap_or("Shroudly")))?,
        "setMinimumSize" => e(w.set_min_size(Some(LogicalSize::new(f(m, "width").unwrap_or(0.0), f(m, "height").unwrap_or(0.0)))))?,
        "setSize" => e(w.set_size(LogicalSize::new(f(m, "width").unwrap_or(400.0), f(m, "height").unwrap_or(400.0))))?,
        "setPosition" => e(w.set_position(LogicalPosition::new(f(m, "x").unwrap_or(0.0), f(m, "y").unwrap_or(0.0))))?,
        "setAlwaysOnTop" => e(w.set_always_on_top(b(m, "on").unwrap_or(false)))?,
        "setIcon" => { if let Some(p) = s(m, "path") { if let Ok(i) = Image::from_path(p) { e(w.set_icon(i))?; } } }
        // A development build only, as in the Electron build (F12 when isDev).
        #[cfg(debug_assertions)]
        "devtools" => { if w.is_devtools_open() { w.close_devtools() } else { w.open_devtools() } }
        "reload" => e(w.reload())?,
        _ => return Err(format!("unknown window request {method}")),
    }
    Ok(Value::Null)
}

fn win_state(w: &WebviewWindow) -> Value {
    let scale = w.scale_factor().unwrap_or(1.0);
    let pos = w.outer_position().map(|p| p.to_logical::<f64>(scale)).unwrap_or(LogicalPosition::new(0.0, 0.0));
    let size = w.outer_size().map(|p| p.to_logical::<f64>(scale)).unwrap_or(LogicalSize::new(0.0, 0.0));
    let inner = w.inner_size().map(|p| p.to_logical::<f64>(scale)).unwrap_or(size);
    json!({
        "exists": true,
        "inner": { "width": inner.width, "height": inner.height },
        "visible": w.is_visible().unwrap_or(false),
        "minimized": w.is_minimized().unwrap_or(false),
        "maximized": w.is_maximized().unwrap_or(false),
        "focused": w.is_focused().unwrap_or(false),
        "bounds": { "x": pos.x, "y": pos.y, "width": size.width, "height": size.height },
    })
}

fn screens(app: &AppHandle) -> Value {
    let one = |m: &tauri::Monitor| {
        let sc = m.scale_factor();
        let p = m.position().to_logical::<f64>(sc);
        let z = m.size().to_logical::<f64>(sc);
        let wa = m.work_area();
        let wp = wa.position.to_logical::<f64>(sc);
        let wz = wa.size.to_logical::<f64>(sc);
        json!({
            "scaleFactor": sc,
            "bounds": { "x": p.x, "y": p.y, "width": z.width, "height": z.height },
            "workArea": { "x": wp.x, "y": wp.y, "width": wz.width, "height": wz.height },
        })
    };
    let all: Vec<Value> = app.available_monitors().unwrap_or_default().iter().map(one).collect();
    let primary = app.primary_monitor().ok().flatten().map(|m| one(&m)).or_else(|| all.first().cloned());
    json!({ "primary": primary, "all": all })
}

fn color(hex: &str) -> Option<tauri::window::Color> {
    let h = hex.strip_prefix('#')?;
    if h.len() != 6 { return None; }
    let n = u32::from_str_radix(h, 16).ok()?;
    Some(tauri::window::Color((n >> 16) as u8, (n >> 8) as u8, n as u8, 255))
}

// ── images and menus ────────────────────────────────────────────────────────

/// Linux: can the library tray-icon loads for the tray (libappindicator-sys,
/// by the same names) be loaded? Looked at once; a handle that opens stays
/// open, so tray-icon's own load finds it in place.
#[cfg(target_os = "linux")]
fn tray_library() -> bool {
    static OK: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *OK.get_or_init(|| {
        ["libayatana-appindicator3.so.1", "libappindicator3.so.1"].iter().any(|n| {
            let c = std::ffi::CString::new(*n).unwrap();
            !unsafe { libc::dlopen(c.as_ptr(), libc::RTLD_LAZY) }.is_null()
        })
    })
}

/// {"png": "<base64>"} or {"path": "/…/tray.ico"}.
fn image(v: &Value) -> Result<Image<'static>, String> {
    if let Some(p) = s(v, "png") {
        let bytes = base64::engine::general_purpose::STANDARD.decode(p).map_err(|e| e.to_string())?;
        return Image::from_bytes(&bytes).map(|i| i.to_owned()).map_err(|e| e.to_string());
    }
    if let Some(p) = s(v, "path") { return Image::from_path(p).map(|i| i.to_owned()).map_err(|e| e.to_string()); }
    Err("no image".into())
}

fn build_menu(app: &AppHandle, items: &[Value]) -> Result<Menu<tauri::Wry>, String> {
    let menu = Menu::new(app).map_err(|e| e.to_string())?;
    for it in items {
        let made = menu_item(app, it)?;
        if let Some(i) = made { menu.append(i.as_ref()).map_err(|e| e.to_string())?; }
    }
    Ok(menu)
}

fn menu_item(app: &AppHandle, it: &Value) -> Result<Option<Box<dyn IsMenuItem<tauri::Wry>>>, String> {
    if b(it, "visible") == Some(false) { return Ok(None); }
    let label = s(it, "label").unwrap_or("");
    let id = s(it, "id").unwrap_or(label).to_string();
    let enabled = b(it, "enabled").unwrap_or(true);
    let e = |x: tauri::Error| x.to_string();
    // Electron's roles: the system's own items, in the label given. Quit is
    // the app's to do (it puts the system proxy back first): an item of its
    // own, told to the Node part like any other.
    if let Some(role) = s(it, "role") {
        let l = Some(label).filter(|l| !l.is_empty());
        let p: Option<PredefinedMenuItem<tauri::Wry>> = match role {
            "about" => Some(PredefinedMenuItem::about(app, l, None).map_err(e)?),
            "hide" => Some(PredefinedMenuItem::hide(app, l).map_err(e)?),
            "hideOthers" => Some(PredefinedMenuItem::hide_others(app, l).map_err(e)?),
            "unhide" => Some(PredefinedMenuItem::show_all(app, l).map_err(e)?),
            "undo" => Some(PredefinedMenuItem::undo(app, l).map_err(e)?),
            "redo" => Some(PredefinedMenuItem::redo(app, l).map_err(e)?),
            "cut" => Some(PredefinedMenuItem::cut(app, l).map_err(e)?),
            "copy" => Some(PredefinedMenuItem::copy(app, l).map_err(e)?),
            "paste" => Some(PredefinedMenuItem::paste(app, l).map_err(e)?),
            "selectAll" => Some(PredefinedMenuItem::select_all(app, l).map_err(e)?),
            "minimize" => Some(PredefinedMenuItem::minimize(app, l).map_err(e)?),
            "close" => Some(PredefinedMenuItem::close_window(app, l).map_err(e)?),
            _ => None,
        };
        if let Some(p) = p { return Ok(Some(Box::new(p))); }
        if role == "quit" { return Ok(Some(Box::new(MenuItem::with_id(app, "role:quit", label, true, Some("CmdOrCtrl+Q")).map_err(e)?))); }
    }
    Ok(Some(match s(it, "type").unwrap_or(if it.get("submenu").is_some() { "submenu" } else { "normal" }) {
        "separator" => Box::new(PredefinedMenuItem::separator(app).map_err(e)?),
        "checkbox" | "radio" => Box::new(CheckMenuItem::with_id(app, id, label, enabled, b(it, "checked").unwrap_or(false), None::<&str>).map_err(e)?),
        "submenu" => {
            let sub = Submenu::with_id(app, id, label, enabled).map_err(e)?;
            for c in it.get("submenu").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]) {
                if let Some(i) = menu_item(app, c)? { sub.append(i.as_ref()).map_err(e)?; }
            }
            Box::new(sub)
        }
        _ => Box::new(MenuItem::with_id(app, id, label, enabled, None::<&str>).map_err(e)?),
    }))
}

// ── dialogs ─────────────────────────────────────────────────────────────────

fn message_box(app: &AppHandle, m: &Value) -> Result<Value, String> {
    let buttons: Vec<String> = m.get("buttons").and_then(Value::as_array)
        .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect()).unwrap_or_default();
    let level = match s(m, "type").unwrap_or("none") {
        "error" => rfd::MessageLevel::Error,
        "warning" | "question" => rfd::MessageLevel::Warning,
        _ => rfd::MessageLevel::Info,
    };
    let mut text = s(m, "message").unwrap_or("").to_string();
    if let Some(d) = s(m, "detail") { if !d.is_empty() { text.push_str("\n\n"); text.push_str(d); } }
    let rb = match buttons.len() {
        0 => rfd::MessageButtons::Ok,
        1 => rfd::MessageButtons::OkCustom(buttons[0].clone()),
        2 => rfd::MessageButtons::OkCancelCustom(buttons[0].clone(), buttons[1].clone()),
        3 => rfd::MessageButtons::YesNoCancelCustom(buttons[0].clone(), buttons[1].clone(), buttons[2].clone()),
        _ => return Err("at most three buttons".into()),
    };
    let mut d = rfd::AsyncMessageDialog::new().set_level(level).set_title(s(m, "title").unwrap_or("Shroudly")).set_description(text).set_buttons(rb);
    if let Some(w) = s(m, "parent").and_then(|l| app.get_webview_window(l)) { d = d.set_parent(&w); }
    let r = tauri::async_runtime::block_on(d.show());
    let cancel = m.get("cancelId").and_then(Value::as_i64).unwrap_or(if buttons.len() > 1 { 1 } else { 0 });
    let idx = match r {
        rfd::MessageDialogResult::Custom(l) => buttons.iter().position(|x| *x == l).map(|i| i as i64).unwrap_or(cancel),
        rfd::MessageDialogResult::Ok | rfd::MessageDialogResult::Yes => 0,
        rfd::MessageDialogResult::No => 1,
        rfd::MessageDialogResult::Cancel => cancel,
    };
    Ok(json!({ "response": idx }))
}

fn reveal(p: &std::path::Path) {
    #[cfg(target_os = "macos")]
    { let _ = std::process::Command::new("open").arg("-R").arg(p).spawn(); }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let mut arg = std::ffi::OsString::from("/select,\"");
        arg.push(p.as_os_str());
        arg.push("\"");
        let _ = std::process::Command::new("explorer").raw_arg(arg).spawn();
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        // The file manager's own "show this file" (FileManager1), else the folder.
        let uri = format!("file://{}", p.display());
        let ok = std::process::Command::new("dbus-send")
            .args(["--session", "--print-reply", "--dest=org.freedesktop.FileManager1", "/org/freedesktop/FileManager1", "org.freedesktop.FileManager1.ShowItems"])
            .arg(format!("array:string:{uri}")).arg("string:")
            .status().map(|s| s.success()).unwrap_or(false);
        if !ok { if let Some(d) = p.parent() { let _ = open::that_detached(d); } }
    }
}

// ── the Dock (macOS) ────────────────────────────────────────────────────────

fn dock_icon(app: &AppHandle, png: Option<String>) {
    #[cfg(target_os = "macos")]
    {
        let bytes = png.and_then(|p| base64::engine::general_purpose::STANDARD.decode(p).ok());
        let _ = app.run_on_main_thread(move || unsafe {
            use objc2::AllocAnyThread;
            use objc2_app_kit::{NSApplication, NSImage};
            use objc2_foundation::{MainThreadMarker, NSData};
            let Some(mtm) = MainThreadMarker::new() else { return };
            let nsapp = NSApplication::sharedApplication(mtm);
            match bytes {
                Some(b) => {
                    let data = NSData::with_bytes(&b);
                    let img = NSImage::initWithData(NSImage::alloc(), &data);
                    nsapp.setApplicationIconImage(img.as_deref());
                }
                None => nsapp.setApplicationIconImage(None),
            }
        });
    }
    #[cfg(not(target_os = "macos"))]
    { let _ = (app, png); }
}

// ── the system's light or dark look ─────────────────────────────────────────

pub fn dark() -> bool {
    matches!(dark_light::detect(), Ok(dark_light::Mode::Dark))
}

/// The look can change with no window open (the tray icon follows it):
/// looked at every few seconds, told when it changed.
pub fn watch_theme(_app: &AppHandle, bridge: Arc<Bridge>) {
    std::thread::spawn(move || {
        let mut last = dark();
        loop {
            std::thread::sleep(Duration::from_secs(4));
            let now = dark();
            if now != last { last = now; bridge.event(json!({ "ev": "theme", "dark": now })); }
        }
    });
}

// ── the window's requests ───────────────────────────────────────────────────

/// ipcRenderer.invoke and .send, from any of the app's windows.
#[tauri::command]
pub async fn ipc(window: WebviewWindow, out: tauri::State<'_, OutState>, ch: String, args: Value, kind: String) -> Result<Value, String> {
    let b = out.0.clone();
    let ev = json!({ "ev": "ipc", "ch": ch, "args": args, "win": window.label(), "kind": kind });
    if kind == "send" { b.event(ev); return Ok(Value::Null); }
    tauri::async_runtime::spawn_blocking(move || b.ask(ev, Duration::from_secs(900))).await.map_err(|e| e.to_string())?
}

// ── the app's own events ────────────────────────────────────────────────────

pub fn run_event(app: &AppHandle, bridge: &Arc<Bridge>, ev: RunEvent) {
    match ev {
        // The last window closed: Shroudly stays in the tray. An exit the app
        // asked for (app.exit) carries a code and goes ahead.
        RunEvent::ExitRequested { api, code, .. } => {
            if code.is_none() {
                api.prevent_exit();
                bridge.event(json!({ "ev": "app", "type": "window-all-closed" }));
            }
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => bridge.event(json!({ "ev": "app", "type": "activate" })),
        RunEvent::Exit => {
            bridge.cleanup();
            // The Node part ends with the shell, always; if it is still there
            // (the system quitting the app: a logout on macOS), it is asked to
            // quit first, which puts the system proxy back.
            if let Some(pid) = *app.state::<Shell>().child_pid.lock().unwrap() {
                if alive(pid) {
                    let _ = bridge.ask(json!({ "ev": "app", "type": "quit" }), crate::sysevents::ANSWER_WAIT);
                    for _ in 0..50 { if !alive(pid) { break; } std::thread::sleep(Duration::from_millis(100)); }
                    kill(pid);
                }
            }
        }
        _ => {}
    }
}

pub fn alive(pid: u32) -> bool {
    #[cfg(unix)]
    unsafe { libc::kill(pid as i32, 0) == 0 }
    #[cfg(windows)]
    unsafe {
        use windows_sys::Win32::Foundation::{CloseHandle, WAIT_TIMEOUT};
        use windows_sys::Win32::System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE};
        let h = OpenProcess(PROCESS_SYNCHRONIZE, 0, pid);
        if h.is_null() { return false; }
        let r = WaitForSingleObject(h, 0);
        CloseHandle(h);
        r == WAIT_TIMEOUT
    }
}

fn kill(pid: u32) {
    #[cfg(unix)]
    unsafe { libc::kill(pid as i32, libc::SIGTERM); }
    #[cfg(windows)]
    unsafe {
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::Threading::{OpenProcess, TerminateProcess, PROCESS_TERMINATE};
        let h = OpenProcess(PROCESS_TERMINATE, 0, pid);
        if !h.is_null() { TerminateProcess(h, 1); CloseHandle(h); }
    }
}
