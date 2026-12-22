//! Starting the Node part: the Node runtime and the app's own files, which
//! come with the shell (tauri.conf.json, bundle.resources):
//!
//!   <resources>/node/shroudly-node[.exe]                the runtime
//!   <resources>/app.asar.unpacked/electron/host.js      where the Node part starts
//!   <resources>/app.asar.unpacked/…                     the rest of the app
//!   <resources>/icon.png, tray-*, logos/ …              as beside Electron's app
//!
//! The app's folder has the name the Electron builds give their unpacked
//! files, so the app finds its engines, Tor and the rest exactly where it
//! looks for them there (core-path.js, tor-route.js, advanced-mode.js).
//!
//! A development run takes them from SHROUDLY_NODE and SHROUDLY_APP_DIR.

use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use tauri::{AppHandle, Manager};


pub struct Paths {
    pub node: PathBuf,
    pub app: PathBuf,
    pub resources: PathBuf,
}

/// Where the bundle keeps its resources, found as Tauri finds it, without
/// the window system (a job with no window has none), or where
/// electron-builder puts them (scripts/tauri-pack.js packs this shell into
/// the same installers as the Electron builds): <program's folder>/resources
/// on Windows and Linux. On Linux Tauri names /usr/lib/Shroudly for any copy
/// outside an AppImage, which is no copy of ours. The first that holds the
/// Node.js runtime is used, Tauri's first; with none, Tauri's.
fn resources_dir() -> PathBuf {
    let info = tauri::PackageInfo {
        name: "Shroudly".into(),
        version: env!("CARGO_PKG_VERSION").parse().expect("version"),
        authors: env!("CARGO_PKG_AUTHORS"),
        description: env!("CARGO_PKG_DESCRIPTION"),
        crate_name: env!("CARGO_PKG_NAME"),
    };
    let own = exe().and_then(|e| e.parent().map(Path::to_path_buf)).unwrap_or_default();
    let tauri = match tauri::utils::platform::resource_dir(&info, &tauri::Env::default()) {
        Ok(d) => Some(plain(d)),
        Err(e) => { crate::trace(&format!("Tauri names no resource folder: {e}")); None }
    };
    let has_node = |d: &Path| d.join("node").join(NODE_EXE).is_file();
    // macOS: Contents/Resources beside Contents/MacOS, as it is, should
    // Tauri's (which resolves it first) have failed.
    let bundle = if cfg!(target_os = "macos") { own.parent().map(|c| c.join("Resources")) } else { None };
    // Linux: the shell is lib/shroudly, under the launcher in the app's
    // folder (scripts/linux-launcher.js), its resources beside that.
    let up = if cfg!(target_os = "linux") { own.parent().map(|p| p.join("resources")) } else { None };
    let tried: Vec<PathBuf> = tauri.iter().cloned().chain(bundle).chain([own.join("resources"), own.clone()]).chain(up).collect();
    match tried.iter().find(|d| has_node(d)) {
        Some(d) => d.clone(),
        None => {
            let why: Vec<String> = tried.iter().map(|d| {
                let f = d.join("node").join(NODE_EXE);
                format!("{} ({})", f.display(), std::fs::metadata(&f).map(|m| format!("{:?}", m.file_type())).unwrap_or_else(|e| e.to_string()))
            }).collect();
            eprintln!("Shroudly: no Node.js runtime found; looked at {}", why.join(", "));
            tauri.unwrap_or(own)
        }
    }
}

/// Windows gives paths as \\?\D:\... (its "verbatim" form), which Node.js
/// cannot start a script from (it looks up "D:" on its own); the usual form
/// is the same place. Paths of other forms (\\?\UNC\...) are left alone.
pub fn plain(p: PathBuf) -> PathBuf {
    #[cfg(windows)]
    {
        let s = p.to_string_lossy();
        if let Some(rest) = s.strip_prefix(r"\\?\") {
            let b = rest.as_bytes();
            if b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && b[2] == b'\\' { return PathBuf::from(rest); }
        }
    }
    p
}

/// This program's own path, in the usual form.
pub fn exe() -> Option<PathBuf> { std::env::current_exe().ok().map(plain) }

/// Node.js under a name of its own: the installer and uninstaller close it
/// by that name (scripts/installer.nsh), which would close any other
/// program's node.exe, and Task Manager or Activity Monitor say whose it is.
const NODE_EXE: &str = if cfg!(windows) { "shroudly-node.exe" } else { "shroudly-node" };

pub fn paths() -> Paths {
    // The real path (macOS: /var is /private/var): Node.js resolves its
    // scripts' paths, and the app compares its own files against these.
    // Not on Windows, where it would give \\?\UNC\ forms Node.js cannot use.
    let resources = resources_dir();
    #[cfg(unix)]
    let resources = std::fs::canonicalize(&resources).unwrap_or(resources);
    let node = std::env::var_os("SHROUDLY_NODE").map(PathBuf::from).map(plain)
        .unwrap_or_else(|| resources.join("node").join(NODE_EXE));
    let app = std::env::var_os("SHROUDLY_APP_DIR").map(PathBuf::from).map(plain).unwrap_or_else(|| resources.join("app.asar.unpacked"));
    Paths { node, app, resources }
}

fn command(p: &Paths, args: &[String]) -> Command {
    let mut c = Command::new(&p.node);
    // No inspector (not even through SIGUSR1), no options from the
    // environment: what runs is the app's own code only (Electron's fuses
    // did the same). The system's certificate store too (a company's own
    // root), as Chromium used it. A young generation of 1 MB instead of
    // 16: the app makes little garbage, and for hours in the background the
    // larger one was some 12 MB held for nothing.
    c.arg("--disable-proto=delete").arg("--no-deprecation").arg("--use-system-ca").arg("--disable-sigusr1").arg("--max-semi-space-size=1");
    c.arg(p.app.join("electron").join("host.js"));
    c.args(args);
    c.env_remove("NODE_OPTIONS").env_remove("ELECTRON_RUN_AS_NODE").env_remove("NODE_PATH");
    c.env("SHROUDLY_SHELL", "tauri");
    c.env("SHROUDLY_RESOURCES", &p.resources);
    c.env("SHROUDLY_APP_DIR", &p.app);
    // Linux: the launcher the shell was started by (scripts/linux-launcher.js),
    // the program the app knows as its own (the folder it is in, what the
    // login entry starts), as it was before the shell moved to lib/.
    let launcher = std::env::var_os("SHROUDLY_LAUNCHER").map(PathBuf::from).filter(|p| cfg!(target_os = "linux") && p.is_file());
    if let Some(exe) = launcher.or_else(exe) { c.env("SHROUDLY_EXEC", exe); }
    // Whom to wait for: an update the Node part starts (an AppImage put in
    // place, macOS's swapped bundle) waits for this shell to be gone, which
    // holds the one-copy lock until then (wait_for_previous).
    c.env("SHROUDLY_SHELL_PID", std::process::id().to_string());
    c.stdin(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // No console window of its own.
        c.creation_flags(0x0800_0000);
    }
    c
}

/// The Node part of a job with no window, for the signal handler.
#[cfg(unix)]
static HEADLESS_CHILD: std::sync::atomic::AtomicI32 = std::sync::atomic::AtomicI32::new(0);

/// SIGTERM, SIGINT, SIGHUP to the shell go on to the Node part, which stops
/// in its own way ("Stopping.", the helper's proxy ended); the shell then
/// ends with it. Without this the shell died at once and the Node part,
/// seeing it gone, could end before it had said or done anything.
#[cfg(unix)]
extern "C" fn forward_signal(sig: libc::c_int) {
    let pid = HEADLESS_CHILD.load(std::sync::atomic::Ordering::SeqCst);
    // SAFETY: kill is async-signal-safe.
    if pid > 0 { unsafe { libc::kill(pid, sig); } }
}

/// A job with no window: the Node part alone, its exit code ours.
pub fn run_headless(args: &[String]) -> i32 {
    let p = paths();
    let mut c = command(&p, args);
    c.env("SHROUDLY_HEADLESS", "1").stdout(Stdio::inherit()).stderr(Stdio::inherit());
    let mut child = match c.spawn() {
        Ok(ch) => ch,
        Err(e) => { eprintln!("Shroudly: cannot start {}: {e}", p.node.display()); return 1; }
    };
    #[cfg(unix)]
    {
        HEADLESS_CHILD.store(child.id() as i32, std::sync::atomic::Ordering::SeqCst);
        let h = forward_signal as extern "C" fn(libc::c_int) as libc::sighandler_t;
        // SAFETY: installs a handler that only calls kill.
        unsafe { for s in [libc::SIGTERM, libc::SIGINT, libc::SIGHUP] { libc::signal(s, h); } }
    }
    match child.wait() {
        Ok(s) => s.code().unwrap_or(1),
        Err(_) => 1,
    }
}

/// The Node part for the window, given the bridge's port and key. When it
/// ends the shell ends with its code, or starts again if it asked to.
pub fn spawn(handle: &AppHandle, port: u16, key: &str, pipes: &crate::bridge::Pipes) -> Result<(), Box<dyn std::error::Error>> {
    let p = paths();
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut c = command(&p, &args);
    c.env("SHROUDLY_BRIDGE_PORT", port.to_string()).env("SHROUDLY_BRIDGE_KEY", key)
        .env("SHROUDLY_BRIDGE_REQUESTS", &pipes.requests).env("SHROUDLY_BRIDGE_ANSWERS", &pipes.answers);
    c.stdout(Stdio::inherit()).stderr(Stdio::inherit());
    let child: Child = c.spawn().map_err(|e| format!("cannot start {}: {e}", p.node.display()))?;
    let h = handle.clone();
    let shell = h.state::<crate::ops::Shell>();
    *shell.child_pid.lock().unwrap() = Some(child.id());
    std::thread::spawn(move || {
        let mut child = child;
        let code = child.wait().ok().and_then(|s| s.code()).unwrap_or(1);
        let st = h.state::<crate::ops::Shell>();
        let asked = *st.exit_code.lock().unwrap();
        if let Some(args) = st.relaunch.lock().unwrap().take() { relaunch(&args); }
        h.exit(asked.unwrap_or(code));
    });
    Ok(())
}

/// app.relaunch: a new start with these arguments, which waits for this
/// one to be gone first (it holds the one-copy lock until then).
fn relaunch(args: &[String]) {
    if let Some(exe) = exe() {
        let mut c = Command::new(exe);
        c.args(args).env("SHROUDLY_WAIT_FOR", std::process::id().to_string());
        for k in ["SHROUDLY_BRIDGE_PORT", "SHROUDLY_BRIDGE_KEY", "SHROUDLY_BRIDGE_REQUESTS", "SHROUDLY_BRIDGE_ANSWERS"] { c.env_remove(k); }
        let _ = c.spawn();
    }
}

/// The start a relaunch made, or one the Node part started (an AppImage
/// electron-updater put in place starts the new file while this one is
/// still quitting, the installer's own start after an update): once the
/// shell before it is gone (10 s at most), or the new one would find it
/// still holding the one-copy lock, hand it its command line and end, and
/// nothing would be running a moment later. Neither is passed on further.
pub fn wait_for_previous() {
    let mut pids = Vec::new();
    for k in ["SHROUDLY_WAIT_FOR", "SHROUDLY_SHELL_PID"] {
        if let Some(pid) = std::env::var(k).ok().and_then(|p| p.parse::<u32>().ok()) {
            if pid != std::process::id() { pids.push(pid); }
        }
        std::env::remove_var(k);
    }
    for pid in pids {
        for _ in 0..100 {
            if !crate::ops::alive(pid) { break; }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
    }
}
