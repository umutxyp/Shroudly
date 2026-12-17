//! Each window in a process of its own.
//!
//! The shell stays in the notification area for hours with no window; a web
//! view, once it has run in a process, leaves that process holding what its
//! engine took (macOS: the shell grew from 17 to 33 MB, and WebKit's GPU and
//! network processes stayed, 87 MB in all against 49 before the window).
//! So the shell never makes a web view: a window is made by this same
//! program started with --window-host, which ends when its window is gone,
//! and with it everything the web view had started.
//!
//!   shell ──stdin──▶ window process   {"id":3,"op":"win.call","m":"show"}
//!   shell ◀─stdout── window process   {"re":3,"ok":true,"v":null}
//!                                     {"ev":"win","label":"main","type":"focus"}
//!                                     {"ev":"ipc",…,"ask":7}  (the page asks the app)
//!   shell ──stdin──▶ window process   {"re":7,"ok":true,"v":…}
//!
//! The lines are the shell's own pipes to a child it started: nothing else
//! can reach them. On macOS the window process is the one in the Dock and
//! the menu bar while its window is open, as the Electron build's Dock icon
//! was there only with its window (issue #9).

use crate::bridge::Bridge;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::process::{ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

pub const ARG: &str = "--window-host";
const ANSWER_WAIT: Duration = Duration::from_secs(10);
/// How long a new window may take to be made. A web view's first start on
/// a slow or busy PC (WebView2 at sign-in, a security program scanning it)
/// took 22 s on a CI runner: given up on after 10 s, the app thought it had
/// no window while one was open, and could neither close it when left
/// unused nor show it again. Waited for on a thread of its own (ops.rs), so
/// nothing else on the line waits with it.
const MAKE_WAIT: Duration = Duration::from_secs(120);

/// The answer to win.create, waited for apart from the line's other requests.
pub type Made = Box<dyn FnOnce() -> Result<Value, String> + Send>;
const IPC_WAIT: Duration = Duration::from_secs(900);

/// Where a window's events and the page's questions go: the bridge to the
/// Node part (in the shell), or the line to the shell (in a window process).
pub trait Out: Send + Sync {
    fn event(&self, v: Value);
    fn ask(&self, v: Value, wait: Duration) -> Result<Value, String>;
}

impl Out for Bridge {
    fn event(&self, v: Value) { Bridge::event(self, v) }
    fn ask(&self, v: Value, wait: Duration) -> Result<Value, String> { Bridge::ask(self, v, wait) }
}

/// Tauri state for the `ipc` command: where the page's requests go.
pub struct OutState(pub Arc<dyn Out>);

type Waiters = Mutex<HashMap<u64, Sender<Result<Value, String>>>>;

fn answer(m: &Value) -> Result<Value, String> {
    if m.get("ok").and_then(Value::as_bool).unwrap_or(false) { Ok(m.get("v").cloned().unwrap_or(Value::Null)) }
    else { Err(m.get("err").and_then(Value::as_str).unwrap_or("failed").to_string()) }
}

fn line(w: &mut dyn Write, v: &Value) -> std::io::Result<()> {
    let mut s = v.to_string();
    s.push('\n');
    w.write_all(s.as_bytes())?;
    w.flush()
}

fn reply_value(id: u64, r: Result<Value, String>) -> Value {
    match r { Ok(v) => json!({ "re": id, "ok": true, "v": v }), Err(e) => json!({ "re": id, "ok": false, "err": e }) }
}

// ── the shell's side ────────────────────────────────────────────────────────

struct Host {
    stdin: Mutex<ChildStdin>,
    waiters: Waiters,
    next: AtomicU64,
    closed: AtomicBool,
}

impl Host {
    fn send(&self, v: &Value) -> Result<(), String> {
        line(&mut *self.stdin.lock().unwrap(), v).map_err(|_| "the window is gone".to_string())
    }
    fn ask(&self, v: Value, wait: Duration) -> Result<Value, String> {
        let (id, rx) = self.start(v)?;
        self.finish(id, rx, wait)
    }
    fn start(&self, mut v: Value) -> Result<(u64, Receiver<Result<Value, String>>), String> {
        let id = self.next.fetch_add(1, Ordering::SeqCst);
        v["id"] = json!(id);
        let (tx, rx) = channel();
        self.waiters.lock().unwrap().insert(id, tx);
        if let Err(e) = self.send(&v) { self.waiters.lock().unwrap().remove(&id); return Err(e); }
        Ok((id, rx))
    }
    fn finish(&self, id: u64, rx: Receiver<Result<Value, String>>, wait: Duration) -> Result<Value, String> {
        rx.recv_timeout(wait).unwrap_or_else(|_| { self.waiters.lock().unwrap().remove(&id); Err("the window did not answer".into()) })
    }
}

#[derive(Default)]
struct Hosts {
    by_label: Mutex<HashMap<String, Arc<Host>>>,
    /// What every window process starts with: the app's menu (macOS's menu
    /// bar belongs to the process in front) and the Dock's icon.
    menu: Mutex<Option<Value>>,
    dock_icon: Mutex<Option<Value>>,
}

fn hosts() -> &'static Hosts {
    static H: OnceLock<Hosts> = OnceLock::new();
    H.get_or_init(Hosts::default)
}

fn host(label: &str) -> Option<Arc<Host>> { hosts().by_label.lock().unwrap().get(label).cloned() }

/// win.create: a window process for this window, started and asked to make it.
pub fn create(bridge: &Arc<Bridge>, m: &Value) -> Result<Made, String> {
    let label = m.get("label").and_then(Value::as_str).ok_or("no label")?.to_string();
    if host(&label).is_some() { return Err("a window of that name is open".into()); }
    #[cfg(windows)]
    if tauri::webview_version().is_err() {
        webview2_missing();
        return Err("Microsoft Edge WebView2 is not installed".into());
    }
    let exe = crate::host::exe().ok_or("cannot find this program")?;
    let mut c = Command::new(exe);
    c.arg(ARG).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::inherit());
    for k in ["SHROUDLY_BRIDGE_PORT", "SHROUDLY_BRIDGE_KEY", "SHROUDLY_BRIDGE_REQUESTS", "SHROUDLY_BRIDGE_ANSWERS", "SHROUDLY_WAIT_FOR"] { c.env_remove(k); }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x0800_0000);   // no console of its own
    }
    let mut child = c.spawn().map_err(|e| format!("cannot start the window: {e}"))?;
    crate::trace(&format!("window process {} started for {label}", child.id()));
    let stdin = child.stdin.take().ok_or("no line to the window")?;
    let stdout = child.stdout.take().ok_or("no line from the window")?;
    let h = Arc::new(Host { stdin: Mutex::new(stdin), waiters: Mutex::new(HashMap::new()), next: AtomicU64::new(1), closed: AtomicBool::new(false) });
    hosts().by_label.lock().unwrap().insert(label.clone(), h.clone());

    let (b, h2, l2) = (bridge.clone(), h.clone(), label.clone());
    std::thread::spawn(move || {
        for l in BufReader::new(stdout).lines() {
            let Ok(l) = l else { break };
            let Ok(v) = serde_json::from_str::<Value>(&l) else { continue };
            if let Some(re) = v.get("re").and_then(Value::as_u64) {
                if let Some(tx) = h2.waiters.lock().unwrap().remove(&re) { let _ = tx.send(answer(&v)); }
                continue;
            }
            if let Some(ask) = v.get("ask").and_then(Value::as_u64) {
                // The page asks the app: answered from a thread of its own,
                // so that one slow answer holds up nothing else.
                let (b, h3) = (b.clone(), h2.clone());
                let mut q = v.clone();
                if let Some(o) = q.as_object_mut() { o.remove("ask"); }
                std::thread::spawn(move || { let r = b.ask(q, IPC_WAIT); let _ = h3.send(&reply_value(ask, r)); });
                continue;
            }
            if v.get("ev").and_then(Value::as_str) == Some("win") && v.get("type").and_then(Value::as_str) == Some("closed") {
                // Gone for the app at once: a new window of the same name may
                // be asked for before this process has ended.
                h2.closed.store(true, Ordering::SeqCst);
                forget(&l2, &h2);
            }
            b.event(v);
        }
        // The process ended (or broke its line): what waited fails, and the
        // app hears of the window's end if the process could not say it.
        for (_, tx) in h2.waiters.lock().unwrap().drain() { let _ = tx.send(Err("the window is gone".into())); }
        forget(&l2, &h2);
        if !h2.closed.swap(true, Ordering::SeqCst) { b.event(json!({ "ev": "win", "label": l2, "type": "closed" })); }
        let _ = child.wait();
    });

    let mut first = m.clone();
    first["op"] = json!("win.create");
    if let Some(menu) = hosts().menu.lock().unwrap().clone() { first["menu"] = menu; }
    if let Some(icon) = hosts().dock_icon.lock().unwrap().clone() { first["dockIcon"] = icon; }
    let (id, rx) = h.start(first)?;
    Ok(Box::new(move || {
        let r = h.finish(id, rx, MAKE_WAIT);
        crate::trace(&format!("win.create {label}: {}", if r.is_ok() { "made" } else { "no answer" }));
        r
    }))
}

fn forget(label: &str, h: &Arc<Host>) {
    let mut g = hosts().by_label.lock().unwrap();
    if g.get(label).map(|x| Arc::ptr_eq(x, h)).unwrap_or(false) { g.remove(label); }
}

/// A request for one window, answered by its process.
pub fn call(label: &str, m: &Value) -> Result<Value, String> {
    host(label).ok_or("no such window")?.ask(m.clone(), ANSWER_WAIT)
}

/// win.state: {"exists": false} with no process for it.
pub fn state(label: &str, m: &Value) -> Result<Value, String> {
    match host(label) { None => Ok(json!({ "exists": false })), Some(h) => h.ask(m.clone(), ANSWER_WAIT).or_else(|_| Ok(json!({ "exists": false }))) }
}

/// Told to a window's process, no answer waited for (win.send).
pub fn tell(label: &str, m: &Value) {
    if let Some(h) = host(label) { let mut v = m.clone(); v["id"] = json!(0); let _ = h.send(&v); }
}

/// app.menu, app.dockIcon: kept for the windows to come, sent to those open.
pub fn app_wide(op: &str, m: &Value) {
    let keep = match op { "app.menu" => &hosts().menu, _ => &hosts().dock_icon };
    *keep.lock().unwrap() = Some(m.clone());
    let all: Vec<Arc<Host>> = hosts().by_label.lock().unwrap().values().cloned().collect();
    for h in all { let mut v = m.clone(); v["op"] = json!(op); v["id"] = json!(0); let _ = h.send(&v); }
}

/// app.focus: the main window's process brought to the front, if there is one.
pub fn focus(m: &Value) {
    let h = host("main").or_else(|| hosts().by_label.lock().unwrap().values().next().cloned());
    if let Some(h) = h { let mut v = m.clone(); v["op"] = json!("app.focus"); v["id"] = json!(0); let _ = h.send(&v); }
}

// ── the window process ──────────────────────────────────────────────────────

struct ToShell {
    waiters: Waiters,
    next: AtomicU64,
}

impl ToShell {
    fn write(&self, v: &Value) { let _ = line(&mut std::io::stdout().lock(), v); }
}

impl Out for ToShell {
    fn event(&self, v: Value) { self.write(&v); }
    fn ask(&self, mut v: Value, wait: Duration) -> Result<Value, String> {
        let id = self.next.fetch_add(1, Ordering::SeqCst);
        v["ask"] = json!(id);
        let (tx, rx) = channel();
        self.waiters.lock().unwrap().insert(id, tx);
        self.write(&v);
        rx.recv_timeout(wait).unwrap_or_else(|_| { self.waiters.lock().unwrap().remove(&id); Err("no answer".into()) })
    }
}

/// --window-host: a window, for as long as it is there.
pub fn run_child(context: tauri::Context<tauri::Wry>) -> ! {
    crate::trace("start");
    let to_shell = Arc::new(ToShell { waiters: Mutex::new(HashMap::new()), next: AtomicU64::new(1) });
    let out: Arc<dyn Out> = to_shell.clone();
    let out_setup = out.clone();
    let app = tauri::Builder::default()
        .enable_macos_default_menu(false)
        .manage(crate::ops::Shell::default())
        .manage(OutState(out.clone()))
        .invoke_handler(tauri::generate_handler![crate::ops::ipc])
        .setup(move |app| {
            let handle = app.handle().clone();
            let (out, to_shell) = (out_setup.clone(), to_shell.clone());
            crate::trace("setup");
            std::thread::spawn(move || {
                for l in std::io::stdin().lock().lines() {
                    let Ok(l) = l else { break };
                    let Ok(m) = serde_json::from_str::<Value>(&l) else { continue };
                    if let Some(re) = m.get("re").and_then(Value::as_u64) {
                        if let Some(tx) = to_shell.waiters.lock().unwrap().remove(&re) { let _ = tx.send(answer(&m)); }
                        continue;
                    }
                    let id = m.get("id").and_then(Value::as_u64).unwrap_or(0);
                    let op = m.get("op").and_then(Value::as_str).unwrap_or("").to_string();
                    crate::trace(&format!("{op} ({id})"));
                    let r = crate::ops::window_op(&handle, &out, &op, &m);
                    crate::trace(&format!("{op} ({id}) done: {}", if r.is_ok() { "ok" } else { "failed" }));
                    if id != 0 { to_shell.write(&reply_value(id, r)); }
                }
                // The shell is gone: so is its window.
                handle.exit(0);
            });
            Ok(())
        })
        .build(context)
        .expect("Shroudly could not open its window");
    crate::trace("built");
    app.run(move |handle, ev| match ev {
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Reopen { .. } => out.event(json!({ "ev": "app", "type": "activate" })),
        _ => { let _ = handle; }
    });
    std::process::exit(0)
}

/// Windows without Microsoft Edge WebView2, which draws the window (the
/// installer puts it on, scripts/installer.nsh; it can be removed, or fail
/// to install offline): say so, and offer Microsoft's installer, instead of
/// a window that never comes. Protection goes on without it. Once per run.
#[cfg(windows)]
fn webview2_missing() {
    use std::sync::atomic::{AtomicBool, Ordering};
    static SAID: AtomicBool = AtomicBool::new(false);
    if SAID.swap(true, Ordering::SeqCst) { return; }
    std::thread::spawn(|| {
        use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, IDYES, MB_ICONINFORMATION, MB_SETFOREGROUND, MB_YESNO};
        let w = |s: &str| s.encode_utf16().chain(Some(0)).collect::<Vec<u16>>();
        let text = w("Shroudly needs Microsoft Edge WebView2 to show its window, and it is not installed on this computer. Shroudly keeps protecting you without it.\n\nDownload WebView2 from Microsoft now?");
        let title = w("Shroudly");
        let r = unsafe { MessageBoxW(std::ptr::null_mut(), text.as_ptr(), title.as_ptr(), MB_YESNO | MB_ICONINFORMATION | MB_SETFOREGROUND) };
        if r == IDYES { let _ = open::that_detached("https://go.microsoft.com/fwlink/p/?LinkId=2124703"); }
        SAID.store(false, Ordering::SeqCst);
    });
}
