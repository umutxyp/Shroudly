//! Shroudly's window shell on Tauri.
//!
//! What the app does lives in its Node part, the very modules the Electron
//! builds run (electron/*.js), started by electron/host.js with a stand-in
//! for Electron's API (electron/shim/). This shell is only what a computer
//! shows: the window (the same interface, in the system's own web view), the
//! icon in the notification area or menu bar and its menu, notifications,
//! dialogs, and what the system says (sleep, logoff, a second start). It
//! starts the Node part, does what it asks (bridge.rs) and tells it what
//! happened. When the Node part ends, so does the shell.
//!
//! Started for a job with no window (--restore-proxy, --help-others,
//! --watchdog …), nothing of the window system is touched: a server has no
//! display, and those jobs are the Node part's alone.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bridge;
mod host;
mod login;
mod notify;
mod ops;
mod preload;
mod sysevents;
mod trim;
mod winhost;
#[cfg(windows)]
mod winsession;

use serde_json::json;
use tauri::Manager;

/// The jobs that need no window (main.js handles each before any window).
/// "--open-link=<class>" is a link Games and apps mode took over (a Roblox
/// Play button in a browser): its program is started and this ends. Left to
/// the one-copy lock, it only brought Shroudly's window up and Roblox never
/// started (2.6.97-2.6.98, issues #116, #118, #119).
const HEADLESS: &[&str] = &["--restore-proxy", "--help-others", "--watchdog", "--version", "--uninstall-cleanup", "--advanced-cleanup", "--open-link"];

/// SHROUDLY_SHELL_TRACE: what the shell and its window processes do, on
/// stderr (the tests read it).
pub(crate) fn trace(m: &str) {
    if std::env::var_os("SHROUDLY_SHELL_TRACE").is_some() {
        let who = if std::env::args().nth(1).as_deref() == Some(winhost::ARG) { "window" } else { "shell" };
        let ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() % 1_000_000).unwrap_or(0);
        eprintln!("[{who} {}] {m} @{ms}", std::process::id());
    }
}

/// The app's settings and the interface, put in this program once (both the
/// shell and a window process use them).
fn context() -> tauri::Context<tauri::Wry> { tauri::generate_context!() }

fn main() {
    trace("start");
    let args: Vec<String> = std::env::args().collect();
    // A window of the shell's, in a process of its own (winhost.rs).
    if args.get(1).map(String::as_str) == Some(winhost::ARG) { winhost::run_child(context()); }
    if args.iter().skip(1).any(|a| HEADLESS.iter().any(|h| a == h || a.starts_with(&format!("{h}=")))) {
        std::process::exit(host::run_headless(&args[1..]));
    }

    host::wait_for_previous();
    trace("waited for the previous copy");
    let bridge = bridge::Bridge::new();
    let b_instance = bridge.clone();
    let b_setup = bridge.clone();

    let app = tauri::Builder::default()
        // The app sets its own menu (macOS), with a Quit that puts the
        // system proxy back first.
        .enable_macos_default_menu(false)
        // A second start hands its command line to the first and ends
        // (Electron's requestSingleInstanceLock and 'second-instance').
        .plugin(tauri_plugin_single_instance::init(move |_app, argv, cwd| {
            trace("second instance");
            b_instance.event(json!({ "ev": "app", "type": "second-instance", "argv": argv, "cwd": cwd }));
        }))
        .manage(ops::Shell::default())
        .setup(move |app| {
            trace("setup");
            let handle = app.handle().clone();
            app.manage(b_setup.clone());
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            *app.state::<ops::Shell>().opened_at_login.lock().unwrap() = login::opened_at_login();
            sysevents::watch(b_setup.clone());
            ops::watch_theme(&handle, b_setup.clone());
            let key = bridge::new_key();
            let h1 = handle.clone();
            let b1 = b_setup.clone();
            // When the Node part ends, so does the shell (host.rs waits for it).
            let (port, pipes) = b_setup.listen(key.clone(), move |msg| ops::handle(&h1, &b1, msg), || {})?;
            trace(&format!("bridge on {port}, requests at {}", pipes.requests));
            host::spawn(&handle, port, &key, &pipes)?;
            trace("node started");
            Ok(())
        })
        .build(context())
        .expect("Shroudly could not start its window");

    trace("built");
    let b_run = bridge.clone();
    app.run(move |handle, event| ops::run_event(handle, &b_run, event));
}
