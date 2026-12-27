//! The line between this shell and the app's Node part (electron/host.js).
//!
//! The shell listens on 127.0.0.1 at a port of its own choosing and gives
//! the Node part the port and a one-time key in its environment; the first
//! line that comes in must carry that key, and only one connection is ever
//! taken. Every message is one line of JSON:
//!
//!   Node → shell   {"id":7,"op":"tray.image","path":"…"}     a request
//!   shell → Node   {"re":7,"ok":true,"v":…}                  its answer
//!   shell → Node   {"ev":"win","label":"main","type":"focus"} something that happened
//!
//! A request from the window (ipcRenderer.invoke) goes to Node as an event
//! with an "rid", and Node answers it with the op "ipc.reply".
//!
//! Requests come in over a pipe of their own (two named pipes: FIFOs in a
//! private folder on macOS and Linux, \\.\pipe\… on Windows), which Node
//! writes and reads with plain blocking file calls: Electron's synchronous
//! calls (win.isVisible(), clipboard.readText() …) then wait for their answer
//! on the app's own thread, with no second JavaScript thread (a worker costs
//! some 14 MB for as long as Shroudly runs). The answer to a request marked
//! "sync" comes back on the second pipe; every other answer, and every event,
//! on the TCP line, which Node reads as usual. The first line on the request
//! pipe carries the key too.

use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex};
use std::time::Duration;

pub struct Bridge {
    out: Mutex<Option<TcpStream>>,
    replies: Mutex<HashMap<u64, Sender<Result<Value, String>>>>,
    next: AtomicU64,
    /// Events from before the Node part connected: sent once it has.
    early: Mutex<Vec<String>>,
    /// The pipe the answers to synchronous requests go back on, and which
    /// requests those are.
    sync_out: Mutex<Option<File>>,
    sync_ids: Mutex<HashSet<u64>>,
    /// The FIFOs' folder (macOS, Linux), removed once Node has them open.
    fifo_dir: Mutex<Option<std::path::PathBuf>>,
}

/// Where Node finds the request pipe and the pipe of synchronous answers.
pub struct Pipes {
    pub requests: String,
    pub answers: String,
}

impl Bridge {
    pub fn new() -> Arc<Bridge> {
        Arc::new(Bridge {
            out: Mutex::new(None), replies: Mutex::new(HashMap::new()), next: AtomicU64::new(1), early: Mutex::new(Vec::new()),
            sync_out: Mutex::new(None), sync_ids: Mutex::new(HashSet::new()), fifo_dir: Mutex::new(None),
        })
    }

    /// The FIFOs' folder, if it is still there (the shell ending before Node
    /// opened them).
    pub fn cleanup(&self) {
        if let Some(d) = self.fifo_dir.lock().unwrap().take() { let _ = std::fs::remove_dir_all(d); }
    }

    fn write_line(&self, line: String) {
        let mut g = self.out.lock().unwrap();
        match g.as_mut() {
            Some(s) => {
                if let Err(e) = s.write_all(line.as_bytes()).and_then(|_| s.write_all(b"\n")) {
                    crate::trace(&format!("TCP write failed: {e}"));
                    *g = None;
                }
            }
            None => self.early.lock().unwrap().push(line),
        }
    }

    pub fn event(&self, v: Value) {
        self.write_line(v.to_string());
    }

    pub fn reply(&self, id: u64, r: Result<Value, String>) {
        let v = match r {
            Ok(v) => json!({ "re": id, "ok": true, "v": v }),
            Err(e) => json!({ "re": id, "ok": false, "err": e }),
        };
        if self.sync_ids.lock().unwrap().remove(&id) {
            let mut g = self.sync_out.lock().unwrap();
            if let Some(f) = g.as_mut() {
                let mut line = v.to_string();
                line.push('\n');
                if let Err(e) = f.write_all(line.as_bytes()).and_then(|_| f.flush()) { crate::trace(&format!("answer {id} not written: {e}")); *g = None; }
            } else { crate::trace(&format!("answer {id}: no answer pipe")); }
            return;
        }
        self.write_line(v.to_string());
    }

    /// A request from the window, answered by Node (ipc.reply), or an error
    /// after `wait`.
    pub fn ask(&self, mut ev: Value, wait: Duration) -> Result<Value, String> {
        let rid = self.next.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = channel();
        self.replies.lock().unwrap().insert(rid, tx);
        ev["rid"] = json!(rid);
        self.event(ev);
        let r = rx.recv_timeout(wait).unwrap_or_else(|_| Err("no answer from the app".into()));
        self.replies.lock().unwrap().remove(&rid);
        r
    }

    pub fn answered(&self, rid: u64, r: Result<Value, String>) {
        if let Some(tx) = self.replies.lock().unwrap().remove(&rid) {
            let _ = tx.send(r);
        }
    }

    /// Every request still waiting fails at once: the Node part is gone.
    pub fn fail_all(&self) {
        for (_, tx) in self.replies.lock().unwrap().drain() {
            let _ = tx.send(Err("the app's background part ended".into()));
        }
    }

    /// Listen, and return the port and the pipes. `on_line` gets every
    /// request line (already checked to be JSON with an "op"), from either;
    /// `on_gone` is called once when the TCP connection ends.
    pub fn listen<F, G>(self: &Arc<Self>, key: String, on_line: F, on_gone: G) -> std::io::Result<(u16, Pipes)>
    where
        F: Fn(Value) + Send + Sync + 'static,
        G: FnOnce() + Send + 'static,
    {
        let on_line = Arc::new(on_line);
        let pipes = self.pipes(key.clone(), on_line.clone())?;
        let l = TcpListener::bind(("127.0.0.1", 0))?;
        let port = l.local_addr()?.port();
        let me = self.clone();
        std::thread::spawn(move || {
            // One connection, the first one with the key; anything else is
            // dropped. Nobody else on this computer learns the key.
            let stream = loop {
                let (s, peer) = match l.accept() { Ok(x) => x, Err(_) => return };
                if !peer.ip().is_loopback() { continue; }
                let _ = s.set_read_timeout(Some(Duration::from_secs(10)));
                let mut first = String::new();
                let mut r = BufReader::new(match s.try_clone() { Ok(c) => c, Err(_) => continue });
                // The key's line and no more: whoever connects is a stranger yet.
                if r.by_ref().take(KEY_LINE_MAX).read_line(&mut first).is_err() { continue; }
                let ok = serde_json::from_str::<Value>(&first).ok()
                    .and_then(|v| v.get("key").and_then(|k| k.as_str()).map(|k| constant_eq(k, &key)))
                    .unwrap_or(false);
                if !ok { continue; }
                // Both handles: on Windows the clone is a socket of its own
                // (WSADuplicateSocket) and keeps its own read timeout, so the
                // reader would give up after 10 quiet seconds. Node writes
                // nothing more on this line, so quiet is normal.
                let _ = s.set_read_timeout(None);
                let _ = r.get_ref().set_read_timeout(None);
                break (s, r);
            };
            drop(l);
            let (s, mut r) = stream;
            let _ = s.set_nodelay(true);
            {
                let mut g = me.out.lock().unwrap();
                let mut w = s.try_clone().expect("socket");
                for line in me.early.lock().unwrap().drain(..) {
                    let _ = w.write_all(line.as_bytes());
                    let _ = w.write_all(b"\n");
                }
                *g = Some(w);
            }
            let mut line = String::new();
            loop {
                line.clear();
                match r.read_line(&mut line) {
                    Ok(0) => { crate::trace("the TCP line from Node ended"); break; }
                    Err(e) if matches!(e.kind(), std::io::ErrorKind::Interrupted | std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) => continue,
                    Err(e) => { crate::trace(&format!("the TCP line from Node failed: {e}")); break; }
                    Ok(_) => {
                        if let Ok(v) = serde_json::from_str::<Value>(line.trim_end()) {
                            if v.get("op").is_some() { on_line(v); }
                        }
                    }
                }
            }
            *me.out.lock().unwrap() = None;
            *me.sync_out.lock().unwrap() = None;
            me.fail_all();
            on_gone();
        });
        Ok((port, pipes))
    }

    /// The two pipes, waiting for Node in threads of their own.
    fn pipes(self: &Arc<Self>, key: String, on_line: Arc<dyn Fn(Value) + Send + Sync>) -> std::io::Result<Pipes> {
        let (requests, answers, open_requests, open_answers) = platform_pipes()?;
        #[cfg(unix)]
        { *self.fifo_dir.lock().unwrap() = std::path::Path::new(&requests).parent().map(|p| p.to_path_buf()); }
        let me = self.clone();
        let opened = Arc::new(AtomicU64::new(0));
        let both = {
            let me = me.clone();
            let opened = opened.clone();
            move || { if opened.fetch_add(1, Ordering::SeqCst) == 1 { me.cleanup(); } }
        };
        let both2 = both.clone();
        std::thread::spawn(move || {
            if let Ok(f) = open_answers() { *me.sync_out.lock().unwrap() = Some(f); }
            both2();
        });
        let me = self.clone();
        std::thread::spawn(move || {
            let f = match open_requests() { Ok(f) => f, Err(_) => return };
            both();
            let mut r = BufReader::new(f);
            let mut line = String::new();
            // The key first, as on the TCP line.
            if r.by_ref().take(KEY_LINE_MAX).read_line(&mut line).is_err() { return; }
            let ok = serde_json::from_str::<Value>(line.trim_end()).ok()
                .and_then(|v| v.get("key").and_then(|k| k.as_str()).map(|k| constant_eq(k, &key)))
                .unwrap_or(false);
            if !ok { *me.sync_out.lock().unwrap() = None; return; }
            // Node opens both pipes, one after the other, before it asks
            // anything; the answers' one is opened here in a thread of its
            // own. A request read before that one is ready would have its
            // answer lost, and Node wait for it: ready first, then read.
            for _ in 0..5000 {
                if opened.load(Ordering::SeqCst) >= 2 { break; }
                std::thread::sleep(Duration::from_millis(1));
            }
            loop {
                line.clear();
                match r.read_line(&mut line) {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {
                        if let Ok(v) = serde_json::from_str::<Value>(line.trim_end()) {
                            if v.get("op").is_none() { continue; }
                            if v.get("sync").and_then(|x| x.as_bool()) == Some(true) {
                                if let Some(id) = v.get("id").and_then(|x| x.as_u64()) { me.sync_ids.lock().unwrap().insert(id); }
                            }
                            on_line(v);
                        }
                    }
                }
            }
        });
        Ok(Pipes { requests, answers })
    }
}

/// The first line, {"key":"<64 letters>"}, has room and to spare in this.
const KEY_LINE_MAX: u64 = 1024;

type Opener = Box<dyn FnOnce() -> std::io::Result<File> + Send>;

/// macOS, Linux: two FIFOs in a folder only this user can enter. Opening a
/// FIFO waits for the other end, so each is opened in its thread.
#[cfg(unix)]
fn platform_pipes() -> std::io::Result<(String, String, Opener, Opener)> {
    use std::os::unix::fs::DirBuilderExt;
    let base = std::env::temp_dir();
    let dir = loop {
        let d = base.join(format!("shroudly-{}", &new_key()[..16]));
        match std::fs::DirBuilder::new().mode(0o700).create(&d) {
            Ok(()) => break d,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    };
    let req = dir.join("requests");
    let ans = dir.join("answers");
    for p in [&req, &ans] {
        let c = std::ffi::CString::new(p.as_os_str().as_encoded_bytes()).map_err(|_| std::io::Error::other("path"))?;
        // SAFETY: a valid C string; mkfifo only creates the node.
        if unsafe { libc::mkfifo(c.as_ptr(), 0o600) } != 0 { return Err(std::io::Error::last_os_error()); }
    }
    let (r2, a2) = (req.clone(), ans.clone());
    Ok((
        req.to_string_lossy().into_owned(),
        ans.to_string_lossy().into_owned(),
        Box::new(move || File::open(r2)),
        Box::new(move || std::fs::OpenOptions::new().write(true).open(a2)),
    ))
}

/// Windows: who may open the pipes. Left to Windows, every user of the
/// computer may read: one who found the answers' pipe first took Node's place
/// on it. Only the user this runs as (the owner), and the system.
#[cfg(windows)]
struct OwnerOnly(windows_sys::Win32::Security::SECURITY_ATTRIBUTES);
#[cfg(windows)]
impl OwnerOnly {
    fn new() -> Option<Self> {
        use windows_sys::Win32::Security::Authorization::{ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1};
        use windows_sys::Win32::Security::SECURITY_ATTRIBUTES;
        let sddl: Vec<u16> = "D:P(A;;GA;;;OW)(A;;GA;;;SY)".encode_utf16().chain(Some(0)).collect();
        let mut sd = std::ptr::null_mut();
        // SAFETY: a valid wide string; the descriptor is freed in drop.
        if unsafe { ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl.as_ptr(), SDDL_REVISION_1, &mut sd, std::ptr::null_mut()) } == 0 { return None; }
        Some(Self(SECURITY_ATTRIBUTES { nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32, lpSecurityDescriptor: sd, bInheritHandle: 0 }))
    }
}
#[cfg(windows)]
impl Drop for OwnerOnly {
    // SAFETY: allocated by the conversion above with LocalAlloc.
    fn drop(&mut self) { unsafe { windows_sys::Win32::Foundation::LocalFree(self.0.lpSecurityDescriptor as _); } }
}

/// Windows: two named pipes, one instance each, local clients only.
#[cfg(windows)]
fn platform_pipes() -> std::io::Result<(String, String, Opener, Opener)> {
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::io::FromRawHandle;
    use windows_sys::Win32::Foundation::{GetLastError, ERROR_PIPE_CONNECTED, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::Storage::FileSystem::{FILE_FLAG_FIRST_PIPE_INSTANCE, PIPE_ACCESS_INBOUND, PIPE_ACCESS_OUTBOUND};
    use windows_sys::Win32::System::Pipes::{ConnectNamedPipe, CreateNamedPipeW, PIPE_READMODE_BYTE, PIPE_REJECT_REMOTE_CLIENTS, PIPE_TYPE_BYTE, PIPE_WAIT};
    let id = &new_key()[..24];
    let req = format!(r"\\.\pipe\shroudly-{id}-requests");
    let ans = format!(r"\\.\pipe\shroudly-{id}-answers");
    let owner = OwnerOnly::new();
    let make = |name: &str, access: u32| -> std::io::Result<isize> {
        let w: Vec<u16> = std::ffi::OsStr::new(name).encode_wide().chain(Some(0)).collect();
        // SAFETY: a valid wide string; one instance, local clients only.
        let h = unsafe {
            CreateNamedPipeW(w.as_ptr(), access | FILE_FLAG_FIRST_PIPE_INSTANCE, PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS, 1, 65536, 65536, 0, owner.as_ref().map_or(std::ptr::null(), |o| &o.0 as *const _))
        };
        if h == INVALID_HANDLE_VALUE { return Err(std::io::Error::last_os_error()); }
        Ok(h as isize)
    };
    let hr = make(&req, PIPE_ACCESS_INBOUND)?;
    let ha = make(&ans, PIPE_ACCESS_OUTBOUND)?;
    let connect = |h: isize| -> std::io::Result<File> {
        // SAFETY: our own pipe handle; waits for the client.
        let ok = unsafe { ConnectNamedPipe(h as _, std::ptr::null_mut()) };
        if ok == 0 && unsafe { GetLastError() } != ERROR_PIPE_CONNECTED { return Err(std::io::Error::last_os_error()); }
        // SAFETY: the handle is ours and is owned by the File from here on.
        Ok(unsafe { File::from_raw_handle(h as _) })
    };
    Ok((req, ans, Box::new(move || connect(hr)), Box::new(move || connect(ha))))
}

fn constant_eq(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    if a.len() != b.len() { return false; }
    a.iter().zip(b).fold(0u8, |d, (x, y)| d | (x ^ y)) == 0
}

/// 32 random bytes, hex: the key the Node part must give.
pub fn new_key() -> String {
    let mut b = [0u8; 32];
    getrandom::getrandom(&mut b).expect("random");
    b.iter().map(|x| format!("{x:02x}")).collect()
}
