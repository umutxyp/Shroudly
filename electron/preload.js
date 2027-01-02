const { contextBridge, ipcRenderer } = require('electron');

/* What the window remembers by itself (shroudly_* in localStorage: the
 * welcome seen, the accent and logo, the support card's dates, a notice
 * dismissed) is kept in the settings file too (uiPrefs, main.js): a page's
 * storage is the browser engine's own, and the Tauri build's engine, a
 * repaired profile or a new data folder would start without it. Put back
 * before the page reads it (the file wins: every change goes to both); what
 * only the page had is handed over once. */
const UI_PREF = /^shroudly_[a-z_]{1,40}$/;
try {
  const kept = ipcRenderer.sendSync('uiPrefs:all') || {};
  for (const [k, v] of Object.entries(kept)) {
    if (UI_PREF.test(k) && typeof v === 'string' && window.localStorage.getItem(k) !== v) window.localStorage.setItem(k, v);
  }
  for (let i = 0; i < window.localStorage.length; i++) {
    const k = window.localStorage.key(i);
    if (UI_PREF.test(k) && !(k in kept)) ipcRenderer.send('uiPrefs:set', { key: k, value: window.localStorage.getItem(k) });
  }
} catch {}

contextBridge.exposeInMainWorld('electron', {
  platform: process.platform, // 'darwin' | 'win32' | 'linux'

  // Window controls
  minimizeWindow: () => ipcRenderer.send('window:minimize'),
  maximizeWindow: () => ipcRenderer.send('window:maximize'),
  closeWindow: () => ipcRenderer.send('window:close'),
  // What the page remembers (see UI_PREF above).
  setUiPref: (key, value) => { if (UI_PREF.test(String(key))) ipcRenderer.send('uiPrefs:set', { key: String(key), value: String(value) }); },
  quitApp: () => ipcRenderer.send('app:quit'),
  // Settings → Application (issue #46): put right what went wrong over time,
  // or every setting back to a new install's (the app restarts).
  repairApp: () => ipcRenderer.invoke('app:repair'),
  // The Connections list (issue #74).
  getConnections: () => ipcRenderer.invoke('conns:list'),
  getSiteIcons: (hosts) => ipcRenderer.invoke('icons:get', hosts),
  getStatsHistory: (span) => ipcRenderer.invoke('stats:history', span),
  welcomeNetwork: () => ipcRenderer.invoke('welcome:network'),
  allowAdName: (host) => ipcRenderer.invoke('adblock:allow', host),
  // The last way out: Tor here yet, and fetching it now (issue #75).
  getTorStatus: () => ipcRenderer.invoke('tor:status'),
  prepareTor: () => ipcRenderer.invoke('tor:prepare'),
  // The bridge store: its counts and when it was renewed; Update.
  getBridgeStore: () => ipcRenderer.invoke('tor:bridge-store'),
  updateBridgeStore: () => ipcRenderer.invoke('tor:bridge-store-update'),
  // The window's first page is up (quick-update.js: one that never is, is taken back).
  windowUp: () => ipcRenderer.send('window:up'),
  scanBridges: (on) => ipcRenderer.invoke('tor:bridge-scan', on === true),
  // A site needs Tor: the user's yes (true) or no (false) (issue #77).
  answerTor: (yes) => ipcRenderer.invoke('tor:answer', yes === true),
  setBlocked: (host, on) => ipcRenderer.invoke('conns:block', host, on),
  setTorSite: (host, on) => ipcRenderer.invoke('conns:tor', host, on),
  setTorApp: (id, on) => ipcRenderer.invoke('conns:torApp', id, on),
  getPrograms: () => ipcRenderer.invoke('conns:programs'),
  setTorProgram: (key, name, on) => ipcRenderer.invoke('conns:torProgram', key, name, on),
  // Where Shroudly keeps its data (data-dir.js, issue #72).
  getDataDir: () => ipcRenderer.invoke('datadir:get'),
  pickDataDir: () => ipcRenderer.invoke('datadir:pick'),
  setDataDir: (target) => ipcRenderer.invoke('datadir:set', target),
  // macOS: run from the disk image or Downloads, and the move to Applications.
  appPlacement: () => ipcRenderer.invoke('app:placement'),
  moveToApplications: () => ipcRenderer.invoke('app:moveToApplications'),
  // macOS: the Mac App Store copy, once it is live here (store-suggest.js).
  storeSuggest: () => ipcRenderer.invoke('app:storeSuggest'),
  siteWhy: (host) => ipcRenderer.invoke('site:why', host),
  storeSuggestAnswer: (opened) => ipcRenderer.invoke('app:storeSuggestAnswer', opened),
  resetSettings: () => ipcRenderer.invoke('app:resetSettings'),
  // The window is closed for real when unused (see main.js): it reports use,
  // when it is listening, and is told to save before it goes.
  uiActive: () => ipcRenderer.send('ui:active'),
  uiReady: () => ipcRenderer.send('ui:ready'),
  onRelease: (cb) => ipcRenderer.on('ui:release', () => cb()),

  // Engine controls
  startDPI: () => ipcRenderer.invoke('dpi:start'),
  stopDPI: () => ipcRenderer.invoke('dpi:stop'),
  getDPIStatus: () => ipcRenderer.invoke('dpi:status'),
  probeHost: (host) => ipcRenderer.invoke('dpi:probe', host),
  onDPIStatusChanged: (cb) => ipcRenderer.on('dpi:status-changed', (e, active) => cb(active)),
  removeDPIStatusListener: () => ipcRenderer.removeAllListeners('dpi:status-changed'),

  // App info
  getAppInfo: () => ipcRenderer.invoke('app:getInfo'),
  // Auto-update (GitHub releases)
  getUpdateState: () => ipcRenderer.invoke('update:getState'),
  checkForUpdates: () => ipcRenderer.invoke('update:check'),
  downloadUpdate: () => ipcRenderer.invoke('update:download'),
  getNotice: () => ipcRenderer.invoke('notice:get'),
  closeNotice: (id) => ipcRenderer.invoke('notice:close', id),
  onNotice: (cb) => { const h = (e, n) => cb(n); ipcRenderer.on('notice', h); return () => ipcRenderer.removeListener('notice', h); },
  installUpdate: () => ipcRenderer.invoke('update:install'),
  postponeUpdate: () => ipcRenderer.invoke('update:postpone'),
  updatePage: () => ipcRenderer.invoke('update:page'),
  onUpdateState: (cb) => ipcRenderer.on('update:state', (e, s) => cb(s)),
  removeUpdateListener: () => ipcRenderer.removeAllListeners('update:state'),

  // OS UI languages in preference order (e.g. ["tr-TR", "en-US"])
  getSystemLanguages: () => ipcRenderer.invoke('app:systemLanguages'),

  // Settings
  getSetting: (key) => ipcRenderer.invoke('settings:get', key),
  setSetting: (key, value) => ipcRenderer.invoke('settings:set', key, value),
  getAllSettings: () => ipcRenderer.invoke('settings:getAll'),
  // Does this DNS server answer? ({ kind, server }) -> { ok, ms, address } or
  // { ok: false, error | invalid }
  testDns: (value) => ipcRenderer.invoke('dns:test', value),
  testOwnServer: (link) => ipcRenderer.invoke('ownserver:test', link),
  setShare: (on) => ipcRenderer.invoke('share:set', on),
  getShareStatus: () => ipcRenderer.invoke('share:status'),
  newShareLink: () => ipcRenderer.invoke('share:newLink'),
  setHomeDevices: (on) => ipcRenderer.invoke('home:set', on),
  getHomeDevices: () => ipcRenderer.invoke('home:status'),
  checkLine: () => ipcRenderer.invoke('line:check'),
  setSnowflake: (on) => ipcRenderer.invoke('snowflake:set', on),
  getSnowflakeStatus: () => ipcRenderer.invoke('snowflake:status'),

  // Logs
  getLogs: () => ipcRenderer.invoke('logs:get'),
  // A short version of the log with its header, to the clipboard; the whole
  // log to a .txt file in Downloads, shown in the file manager (nothing is
  // sent).
  copyLogs: () => ipcRenderer.invoke('logs:copy'),
  // A short text the user asked to copy (an account number).
  copyText: (text) => ipcRenderer.invoke('clipboard:write', text),
  saveLogs: () => ipcRenderer.invoke('logs:save'),
  // "Something not working?" (ReportDialog): past references and whether
  // one may go now; send one (what the user wrote; the log is added there).
  reportInfo: () => ipcRenderer.invoke('report:info'),
  reportOffered: () => ipcRenderer.invoke('report:offered'),
  onReportOffered: (cb) => { const h = (e, on) => cb(on); ipcRenderer.on('report:offered', h); return () => ipcRenderer.removeListener('report:offered', h); },
  sendReport: (fields) => ipcRenderer.invoke('report:send', fields),
  // Windows: the leftover WinHTTP proxy cleared (Windows asks for an
  // administrator).
  clearWinHttp: () => ipcRenderer.invoke('winhttp:clear'),
  // The background process asks for a panel to be shown (e.g. 'logs').
  onNavigate: (cb) => { const h = (e, tab) => cb(tab); ipcRenderer.on('ui:navigate', h); return () => ipcRenderer.removeListener('ui:navigate', h); },
  onNewLog: (cb) => ipcRenderer.on('log:new', (e, log) => cb(log)),
  removeLogListener: () => ipcRenderer.removeAllListeners('log:new'),

  // Network stats (real counters from the engine)
  getNetStats: () => ipcRenderer.invoke('net:stats'),
  ipv6Available: () => ipcRenderer.invoke('net:ipv6Available'),
  // Live count of running Shroudly apps (null until the first answer)
  defaultSiteList: () => ipcRenderer.invoke('settings:defaultSiteList'),
  siteListInfo: () => ipcRenderer.invoke('sitelist:info'),
  onSiteListChanged: (cb) => ipcRenderer.on('sitelist:changed', (e, p) => cb(p)),
  removeSiteListListener: () => ipcRenderer.removeAllListeners('sitelist:changed'),
  getOnlineCount: () => ipcRenderer.invoke('presence:get'),
  refreshOnlineCount: () => ipcRenderer.invoke('presence:refresh'),
  getOnlineMap: () => ipcRenderer.invoke('presence:map'),
  onOnlineCount: (cb) => ipcRenderer.on('presence:count', (e, n) => cb(n)),
  removeOnlineCountListener: () => ipcRenderer.removeAllListeners('presence:count'),

  // Advanced (packet-layer) mode, for filters that follow whole connections
  advancedAvailable: () => ipcRenderer.invoke('advanced:available'),
  getAdvice: () => ipcRenderer.invoke('dpi:advice'),
  proxyStatus: () => ipcRenderer.invoke('proxy:status'),
  proxyApplyAsAdmin: () => ipcRenderer.invoke('proxy:applyAsAdmin'),
  proxyReapply: () => ipcRenderer.invoke('proxy:reapply'),
  onProxyStatus: (cb) => { const h = (e, p) => cb(p); ipcRenderer.on('dpi:proxy-status', h); return () => ipcRenderer.removeListener('dpi:proxy-status', h); },
  // macOS: settings from before a restart, waiting for an administrator's password
  proxyRecovery: () => ipcRenderer.invoke('proxy:recovery'),
  proxyRecoverAsAdmin: () => ipcRenderer.invoke('proxy:recoverAsAdmin'),
  onProxyRecovery: (cb) => { const h = (e, p) => cb(p); ipcRenderer.on('dpi:proxy-recovery', h); return () => ipcRenderer.removeListener('dpi:proxy-recovery', h); },
  onAdvice: (cb) => ipcRenderer.on('dpi:advice', (e, p) => cb(p)),
  removeAdviceListener: () => ipcRenderer.removeAllListeners('dpi:advice'),
  discordStatus: () => ipcRenderer.invoke('discord:status'),
  discordSet: (on) => ipcRenderer.invoke('discord:set', on),
  // Returns a function that removes just this listener (several panels listen).
  onDiscordState: (cb) => { const h = (e, p) => cb(p); ipcRenderer.on('discord:state', h); return () => ipcRenderer.removeListener('discord:state', h); },
  removeDiscordStateListener: () => ipcRenderer.removeAllListeners('discord:state'),
  // Games and apps mode (Roblox and other programs that ignore the system proxy)
  appsStatus: (opts) => ipcRenderer.invoke('apps:status', opts),
  appsSet: (on) => ipcRenderer.invoke('apps:set', on),
  // Returns a function that removes just this listener (several panels listen).
  onAppsState: (cb) => { const h = (e, p) => cb(p); ipcRenderer.on('apps:state', h); return () => ipcRenderer.removeListener('apps:state', h); },
  removeAppsStateListener: () => ipcRenderer.removeAllListeners('apps:state'),
  // Microsoft Store apps reaching Shroudly (Windows, loopback exemptions)
  storeAppsStatus: () => ipcRenderer.invoke('storeapps:status'),
  storeAppsSet: (on) => ipcRenderer.invoke('storeapps:set', on),
  onStoreAppsState: (cb) => { const h = (e, p) => cb(p); ipcRenderer.on('storeapps:state', h); return () => ipcRenderer.removeListener('storeapps:state', h); },
  // What the autopilot did by itself (autopilot.js): the last few, then each
  // as it happens.
  autoNotices: () => ipcRenderer.invoke('auto:notices'),
  autoDismiss: (at) => ipcRenderer.send('auto:dismiss', at),
  onAutoNotice: (cb) => { const h = (e, p) => cb(p); ipcRenderer.on('auto:notice', h); return () => ipcRenderer.removeListener('auto:notice', h); },
  startAdvanced: () => ipcRenderer.invoke('advanced:start'),
  // Advanced mode turned on or off (Settings, the autopilot): every panel follows.
  onAdvancedState: (cb) => { const h = (e, p) => cb(p); ipcRenderer.on('advanced:state', h); return () => ipcRenderer.removeListener('advanced:state', h); },
  stopAdvanced: () => ipcRenderer.invoke('advanced:stop'),
  onProbeResult: (cb) => ipcRenderer.on('dpi:probe-result', (e, p) => cb(p)),
  onSiteBlocked: (cb) => ipcRenderer.on('dpi:site-blocked', (e, p) => cb(p)),
  onServiceRefused: (cb) => { const h = (e, p) => cb(p); ipcRenderer.on('dpi:service-refused', h); return () => ipcRenderer.removeListener('dpi:service-refused', h); },
  setTitleBarColors: (c) => ipcRenderer.invoke('ui:titlebar', c),
  // The system's light or dark look as the app knows it (Appearance.js).
  systemDark: () => { try { const v = ipcRenderer.sendSync('theme:dark'); return typeof v === 'boolean' ? v : null; } catch { return null; } },
  onSystemDark: (cb) => { const h = (e, dark) => cb(!!dark); ipcRenderer.on('theme:dark', h); return () => ipcRenderer.removeListener('theme:dark', h); },
  onNeedRestart: (cb) => ipcRenderer.on('dpi:need-restart', (e, p) => cb(p)),
  onDnsAutoEnabled: (cb) => ipcRenderer.on('dpi:dns-auto-enabled', (e, p) => cb(p)),
  removeNeedRestartListener: () => ipcRenderer.removeAllListeners('dpi:need-restart'),
  removeSiteBlockedListener: () => ipcRenderer.removeAllListeners('dpi:site-blocked'),
  removeDnsAutoEnabledListener: () => ipcRenderer.removeAllListeners('dpi:dns-auto-enabled'),
  removeProbeListener: () => ipcRenderer.removeAllListeners('dpi:probe-result'),

});
