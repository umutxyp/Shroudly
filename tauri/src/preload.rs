//! The window's link to the app: electron/preload.js itself, the same file
//! the Electron builds load, given a stand-in for the two things it takes
//! from Electron (contextBridge, ipcRenderer). An ipcRenderer.invoke becomes
//! the shell's one command, `ipc`; what the app sends the window
//! (webContents.send) arrives through window.__shroudlyIpc. The few
//! synchronous questions the preload asks (ipcRenderer.sendSync) were
//! answered by the app when it asked for the window (`sync`), since a page
//! here can only wait for an answer asynchronously.

const PRELOAD: &str = include_str!("../../electron/preload.js");

/// own: a quick update's preload.js, in place of the one built in.
pub fn script(sync: serde_json::Value, own: Option<&str>) -> String {
    let preload = own.unwrap_or(PRELOAD);
    // Inside a <script>-less init script, but kept from closing anything all the same.
    let sync = sync.to_string().replace('<', "\\u003c");
    let platform = if cfg!(target_os = "macos") { "darwin" } else if cfg!(windows) { "win32" } else { "linux" };
    format!(
        r#"(function () {{
  if (window.__shroudlyIpc) return;
  var core = window.__TAURI_INTERNALS__;
  var listeners = Object.create(null);
  var event = {{ sender: null }};
  window.__shroudlyIpc = function (m) {{
    var set = listeners[m.ch];
    if (!set) return;
    set.slice().forEach(function (fn) {{ try {{ fn.apply(null, [event].concat(m.args || [])); }} catch (e) {{ console.error(e); }} }});
  }};
  function fail(ch, e) {{ return new Error("Error invoking remote method '" + ch + "': " + (e && e.message ? e.message : e)); }}
  var sync = {sync};
  var ipcRenderer = {{
    sendSync: function (ch) {{ return Object.prototype.hasOwnProperty.call(sync, ch) ? sync[ch] : undefined; }},
    invoke: function (ch) {{
      var args = Array.prototype.slice.call(arguments, 1);
      return core.invoke('ipc', {{ ch: ch, args: args, kind: 'invoke' }}).catch(function (e) {{ throw fail(ch, e); }});
    }},
    send: function (ch) {{
      var args = Array.prototype.slice.call(arguments, 1);
      core.invoke('ipc', {{ ch: ch, args: args, kind: 'send' }}).catch(function () {{}});
    }},
    on: function (ch, fn) {{ (listeners[ch] = listeners[ch] || []).push(fn); return ipcRenderer; }},
    once: function (ch, fn) {{ var w = function () {{ ipcRenderer.removeListener(ch, w); fn.apply(null, arguments); }}; return ipcRenderer.on(ch, w); }},
    removeListener: function (ch, fn) {{ var s = listeners[ch]; if (s) {{ var i = s.indexOf(fn); if (i >= 0) s.splice(i, 1); }} return ipcRenderer; }},
    off: function (ch, fn) {{ return ipcRenderer.removeListener(ch, fn); }},
    removeAllListeners: function (ch) {{ if (ch === undefined) listeners = Object.create(null); else delete listeners[ch]; return ipcRenderer; }}
  }};
  var contextBridge = {{
    exposeInMainWorld: function (key, api) {{
      if (key === 'electron' && api && typeof api === 'object') api = Object.assign({{ shell: 'tauri' }}, api);
      Object.defineProperty(window, key, {{ value: Object.freeze(api), configurable: false, writable: false }});
    }}
  }};
  var process = {{ platform: '{platform}' }};
  var require = function (m) {{ if (m === 'electron') return {{ contextBridge: contextBridge, ipcRenderer: ipcRenderer }}; throw new Error('Cannot find module ' + m); }};
  (function (require, process) {{
{preload}
  }})(require, process);
}})();"#
    )
}
