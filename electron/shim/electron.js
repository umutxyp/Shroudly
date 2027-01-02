'use strict';

/* Electron's API for the Tauri build: what electron/*.js asks of
 * require('electron'), answered by the window shell (tauri/src) over the line
 * in link.js, and by Node itself for what needs no window (paths, net,
 * sessions, login items on Windows). host.js makes require('electron') give
 * this. Only what the app uses is here, and it behaves as Electron's does:
 * the same events in the same order, the same synchronous calls. */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { fileURLToPath } = require('url');
const link = require('./link');
const { nativeImage, NativeImage } = require('./image');
const { net, session } = require('./net');
const LoginItems = require('./login-items');
const UserData = require('./user-data');

// The shell names the installed app's folder; a quick update (quick-update.js)
// runs from its own, and its pages are there.
const APP_DIR = (!(process.shroudlyQuick && process.shroudlyQuick.n) && process.env.SHROUDLY_APP_DIR) || path.join(__dirname, '..', '..');
const HEADLESS = process.env.SHROUDLY_HEADLESS === '1' || !process.env.SHROUDLY_BRIDGE_PORT;
const PACKAGED = !!process.env.SHROUDLY_RESOURCES && process.env.SHROUDLY_DEV !== '1';
const PKG = (() => { try { return JSON.parse(fs.readFileSync(path.join(APP_DIR, 'package.json'), 'utf8')); } catch { return {}; } })();
const NAME = (PKG.build && PKG.build.productName) || PKG.productName || 'Shroudly';
process.env.SHROUDLY_VERSION = PKG.version || '';

const quickWindow = () => {
  if (!process.shroudlyQuick || !process.shroudlyQuick.n) return {};
  return { assets: path.join(APP_DIR, 'out'), preload: fs.readFileSync(path.join(APP_DIR, 'electron', 'preload.js'), 'utf8') };
};

function makeEvent(extra = {}) {
  const e = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...extra };
  return e;
}

/* What the shell said when the line came up: languages, screens, the look,
 * whether this start was a login's (macOS). */
let hello = { locales: [], dark: false, openedAtLogin: false };

// ── paths ───────────────────────────────────────────────────────────────────

const { appDataDir } = UserData;
function cacheDir() {
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Caches');
  if (process.platform === 'win32') return process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
}
function userDir(name, fallback) {
  if (process.platform === 'linux') {
    try {
      const f = fs.readFileSync(path.join(appDataDir(), 'user-dirs.dirs'), 'utf8');
      const m = f.match(new RegExp(`^XDG_${name}_DIR="(.*)"`, 'm'));
      if (m) return m[1].replace(/^\$HOME/, os.homedir());
    } catch {}
  }
  return path.join(os.homedir(), fallback);
}
const paths = {};
function defaultPath(name) {
  switch (name) {
    case 'home': return os.homedir();
    case 'appData': return appDataDir();
    case 'userData': return path.join(appDataDir(), NAME);
    case 'sessionData': return getPath('userData');
    case 'temp': return os.tmpdir();
    case 'exe': return process.execPath;
    case 'module': return process.execPath;
    case 'desktop': return userDir('DESKTOP', 'Desktop');
    case 'documents': return userDir('DOCUMENTS', 'Documents');
    case 'downloads': return userDir('DOWNLOAD', 'Downloads');
    case 'music': return userDir('MUSIC', 'Music');
    case 'pictures': return userDir('PICTURES', 'Pictures');
    case 'videos': return userDir('VIDEOS', 'Videos');
    case 'logs': return process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Logs', NAME) : path.join(getPath('userData'), 'logs');
    case 'crashDumps': return path.join(getPath('userData'), 'Crashpad');
    case 'cache': return cacheDir();
    default: throw new Error(`Failed to get '${name}' path`);
  }
}
function getPath(name) { return paths[name] || defaultPath(name); }
// Chromium's --user-data-dir, which the tests give (each its own settings).
{ const dir = UserData.given(); if (dir) paths.userData = dir; }

// ── ipcMain ─────────────────────────────────────────────────────────────────

class IpcMain extends EventEmitter {
  constructor() { super(); this.handlers = new Map(); }
  handle(ch, fn) {
    if (this.handlers.has(ch)) throw new Error(`Attempted to register a second handler for '${ch}'`);
    this.handlers.set(ch, fn);
  }
  handleOnce(ch, fn) { this.handle(ch, (...a) => { this.removeHandler(ch); return fn(...a); }); }
  removeHandler(ch) { this.handlers.delete(ch); }
}
const ipcMain = new IpcMain();

async function onIpc(m) {
  const win = BrowserWindow._byLabel(m.win);
  const sender = win ? win.webContents : null;
  const event = { sender, senderFrame: { url: sender ? sender.getURL() : '' }, processId: process.pid, frameId: 0, ports: [], returnValue: undefined, reply: (ch, ...a) => sender && sender.send(ch, ...a) };
  const args = Array.isArray(m.args) ? m.args : [];
  if (m.kind === 'invoke') {
    const fn = ipcMain.handlers.get(m.ch);
    if (!fn) { link.answer(m.rid, false, new Error(`No handler registered for '${m.ch}'`)); return; }
    try { link.answer(m.rid, true, await fn(event, ...args)); } catch (e) { link.answer(m.rid, false, e); }
  } else {
    try { ipcMain.emit(m.ch, event, ...args); } catch (e) { console.error(e); }
  }
}

// ── windows ─────────────────────────────────────────────────────────────────

// The preload's synchronous questions (preload.js), answered when a window is made.
const SYNC_AT_LOAD = ['uiPrefs:all', 'theme:dark'];
let nextWin = 1;
const windows = new Map();   // label → BrowserWindow

class WebContents extends EventEmitter {
  constructor(win) { super(); this.win = win; this.id = win.id; this.session = session.defaultSession; this._url = ''; }
  send(ch, ...args) {
    if (this.win._destroyed || !this.win._created) return;
    link.tell('win.send', { label: this.win.label, ch, args: JSON.parse(JSON.stringify(args, (k, v) => (v === undefined ? null : v))) });
  }
  getURL() { return this._url; }
  isDestroyed() { return this.win._destroyed; }
  isLoading() { return !this.win._loaded; }
  isCrashed() { return false; }
  setWindowOpenHandler(fn) { this._openHandler = fn; }
  toggleDevTools() { this.win._call('devtools'); }
  openDevTools() { if (!this.isDevToolsOpened()) this.win._call('devtools'); }
  closeDevTools() { if (this.isDevToolsOpened()) this.win._call('devtools'); }
  isDevToolsOpened() { return false; }
  reload() { this.win._call('reload'); }
  setZoomFactor() {}
  getZoomFactor() { return 1; }
  setBackgroundThrottling() {}
  executeJavaScript() { return Promise.reject(new Error('not available')); }
  focus() { this.win.focus(); }
}

class BrowserWindow extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.id = nextWin++;
    this.label = opts._label || `w${this.id}`;
    this.opts = opts;
    this.webContents = new WebContents(this);
    this._destroyed = false;
    this._created = false;
    this._loaded = false;
    this._visible = false;
    this._wantShow = opts.show !== false;
    this._minSize = [opts.minWidth || 0, opts.minHeight || 0];
    this._title = opts.title || NAME;
    windows.set(this.label, this);
    app.emit('browser-window-created', makeEvent(), this);
  }

  static getAllWindows() { return [...windows.values()].filter((w) => !w._destroyed); }
  static getFocusedWindow() { return BrowserWindow.getAllWindows().find((w) => w.isFocused()) || null; }
  static fromWebContents(wc) { return wc && wc.win ? wc.win : null; }
  static fromId(id) { return BrowserWindow.getAllWindows().find((w) => w.id === id) || null; }
  static _byLabel(l) { return windows.get(l) || null; }

  /* The app's page, as the shell serves it: a file under out/ (or the
   * development server). */
  _address(url) {
    if (/^https?:\/\/localhost[:/]/.test(url)) return url;
    let file = url;
    if (url.startsWith('file:')) file = fileURLToPath(url);
    // Both as real paths: a folder reached through a link (macOS's /var is
    // /private/var) is the same place.
    const real = (p) => { try { return fs.realpathSync(p); } catch { return p; } };
    const out = real(path.join(APP_DIR, 'out'));
    const rel = path.relative(out, real(file));
    if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(`not one of the app's pages: ${url}`);
    return rel.split(path.sep).join('/');
  }

  loadURL(url) {
    if (this._destroyed) return Promise.reject(new Error('the window is gone'));
    this.webContents._url = url;
    if (this._created) { this._call('reload'); return this._loadedPromise(); }
    const o = this.opts;
    const frameless = !!o.titleBarStyle && o.titleBarStyle !== 'default';
    const icon = o.icon instanceof NativeImage ? o.icon.file : o.icon;
    this._created = true;
    link.ask('win.create', {
      label: this.label,
      url: this._address(url),
      sync: this._syncAnswers(),
      // A quick update's own pages and preload (quick-update.js), in place of
      // those built into the shell; its files were checked at this start.
      ...quickWindow(),
      opts: {
        title: this._title, width: o.width || 800, height: o.height || 600,
        minWidth: o.minWidth, minHeight: o.minHeight, maxWidth: o.maxWidth, maxHeight: o.maxHeight,
        show: this._wantShow, backgroundColor: o.backgroundColor, icon,
        frameless, trafficX: o.trafficLightPosition && o.trafficLightPosition.x, trafficY: o.trafficLightPosition && o.trafficLightPosition.y,
      },
    }).then(() => { if (this._wantShow) { this._visible = true; this.emit('show'); } }, (e) => {
      // Not answered in time: its process may still make it (a slow web
      // view start), so the window stays ours to show, close and hear
      // from; its end comes as a 'closed' event either way.
      if (!/did not answer/.test(String(e && e.message))) this._created = false;
      this.emit('load-failed', e);
    });
    return this._loadedPromise();
  }
  /* What the preload asks synchronously (ipcRenderer.sendSync, answered by
   * an ipcMain.on listener setting event.returnValue), asked here for it:
   * the window gets the answers with its script. */
  _syncAnswers() {
    const out = {};
    for (const ch of SYNC_AT_LOAD) {
      const event = { sender: this.webContents, senderFrame: { url: '' }, processId: process.pid, frameId: 0, returnValue: undefined, reply() {} };
      try { ipcMain.emit(ch, event); } catch {}
      if (event.returnValue !== undefined) out[ch] = event.returnValue;
    }
    return JSON.parse(JSON.stringify(out));
  }
  loadFile(file) { return this.loadURL(require('url').pathToFileURL(file).href); }
  _loadedPromise() { return new Promise((resolve) => { if (this._loaded) resolve(); else this.webContents.once('did-finish-load', resolve); }); }

  _call(m, args = {}) {
    if (this._destroyed || !this._created) return;
    link.tell('win.call', { label: this.label, m, ...args });
  }
  _state() {
    if (this._destroyed || !this._created) return { exists: false };
    try { return link.askSync('win.state', { label: this.label }); } catch { return { exists: false }; }
  }

  show() { this._wantShow = true; if (!this._created) return; this._call('show'); if (!this._visible) { this._visible = true; this.emit('show'); } app._activated(); }
  showInactive() { this._wantShow = true; if (!this._created) return; this._call('showInactive'); if (!this._visible) { this._visible = true; this.emit('show'); } }
  hide() { this._wantShow = false; this._call('hide'); if (this._visible) { this._visible = false; this.emit('hide'); } }
  focus() { this._call('focus'); }
  blur() {}
  minimize() { this._call('minimize'); }
  maximize() { this._call('maximize'); }
  unmaximize() { this._call('unmaximize'); }
  restore() { this._call('restore'); }
  center() { this._call('center'); }
  moveTop() { this._call('focus'); }
  isVisible() { const s = this._state(); return !!s.visible; }
  isMinimized() { const s = this._state(); return !!s.minimized; }
  isMaximized() { const s = this._state(); return !!s.maximized; }
  isFocused() { const s = this._state(); return !!s.focused; }
  isFullScreen() { return false; }
  isDestroyed() { return this._destroyed; }
  isNormal() { const s = this._state(); return !s.minimized && !s.maximized; }
  getBounds() { const s = this._state(); return s.bounds || { x: 0, y: 0, width: this.opts.width || 0, height: this.opts.height || 0 }; }
  getSize() { const b = this.getBounds(); return [b.width, b.height]; }
  /* Without the system's frame or shadow: what win.create is given. */
  innerSize() { const s = this._state(); return s.inner ? [s.inner.width, s.inner.height] : this.getSize(); }
  getPosition() { const b = this.getBounds(); return [b.x, b.y]; }
  getContentBounds() { return this.getBounds(); }
  setBounds(b) { if (b.width && b.height) this._call('setSize', { width: b.width, height: b.height }); if (b.x != null && b.y != null) this._call('setPosition', { x: b.x, y: b.y }); }
  setSize(width, height) { this._call('setSize', { width, height }); }
  setPosition(x, y) { this._call('setPosition', { x, y }); }
  setMinimumSize(width, height) { this._minSize = [width, height]; this._call('setMinimumSize', { width, height }); }
  getMinimumSize() { return this._minSize.slice(); }
  setTitle(t) { this._title = t; this._call('setTitle', { title: t }); }
  getTitle() { return this._title; }
  setIcon(icon) { const p = icon instanceof NativeImage ? icon.file : icon; if (p) this._call('setIcon', { path: p }); }
  setAlwaysOnTop(on) { this._call('setAlwaysOnTop', { on: !!on }); }
  setSkipTaskbar() {}
  setMenuBarVisibility() {}
  setAutoHideMenuBar() {}
  removeMenu() {}
  setMenu() {}
  setProgressBar() {}
  flashFrame() {}
  setTitleBarOverlay() {}   // the window's own title bar draws the buttons (TitleBar.js)
  setVibrancy() {}
  setBackgroundColor() {}
  setOpacity() {}

  /* Electron's close: 'close' (which may be prevented), then gone. */
  close() {
    if (this._destroyed) return;
    const e = makeEvent();
    this.emit('close', e);
    if (!e.defaultPrevented) this.destroy();
  }
  destroy() {
    if (this._destroyed) return;
    if (this._created) link.tell('win.call', { label: this.label, m: 'destroy' });
    this._gone();
  }
  _gone() {
    if (this._destroyed) return;
    this._destroyed = true;
    this._visible = false;
    windows.delete(this.label);
    this.emit('closed');
    this.webContents.emit('destroyed');
    if (!BrowserWindow.getAllWindows().length) app._allClosed();
  }

  /* What the shell reports for this window. */
  _event(t) {
    switch (t) {
      case 'ready-to-show':
        if (!this._loaded) { this._loaded = true; this.emit('ready-to-show'); }
        this.webContents.emit('did-finish-load');
        this.webContents.emit('dom-ready');
        break;
      case 'close': this.close(); break;
      case 'closed': this._gone(); break;
      case 'focus': this.emit('focus'); app.emit('browser-window-focus', makeEvent(), this); app._activated(); break;
      case 'blur': this.emit('blur'); app.emit('browser-window-blur', makeEvent(), this); break;
      case 'moved': this.emit('move'); this.emit('moved'); break;
      case 'resize': this.emit('resize'); this.emit('resized'); break;
      case 'minimize': this.emit('minimize'); break;
      case 'restore': this.emit('restore'); break;
      default: break;
    }
  }
}

/* Electron's BaseWindow: main.js makes a hidden one on Windows to hear logoff.
 * The shell hears it itself (winsession.rs) and says 'session-end', so this
 * one is never shown, and needs no window of its own. */
class BaseWindow extends EventEmitter {
  constructor() { super(); this._destroyed = false; }
  isDestroyed() { return this._destroyed; }
  destroy() { if (!this._destroyed) { this._destroyed = true; this.emit('closed'); } }
  close() { this.destroy(); }
  show() {} hide() {} isVisible() { return false; }
  setContentView() {}
  getNativeWindowHandle() { return Buffer.alloc(8); }
  hookWindowMessage() {} unhookWindowMessage() {}
}

// ── menus ───────────────────────────────────────────────────────────────────

let nextMenuId = 1;
const menuItems = new Map();   // id → MenuItem, for the shell's clicks

class MenuItem {
  constructor(o = {}) {
    Object.assign(this, { type: 'normal', enabled: true, visible: true, checked: false, label: '' }, o);
    if (o.submenu && !(o.submenu instanceof Menu)) this.submenu = Menu.buildFromTemplate(o.submenu);
    if (this.submenu) this.type = 'submenu';
    this.id = o.id != null ? String(o.id) : `m${nextMenuId++}`;
    menuItems.set(this.id, this);
  }
  spec() {
    if (this.role === 'quit') return { role: 'quit', label: this.label, id: 'role:quit' };
    const s = { id: this.id, label: this.label, type: this.type, enabled: this.enabled !== false, visible: this.visible !== false, checked: !!this.checked };
    if (this.role && this.role !== 'windowMenu' && this.role !== 'appMenu' && this.role !== 'editMenu') s.role = this.role;
    if (this.submenu) s.submenu = this.submenu.items.map((i) => i.spec());
    return s;
  }
}

class Menu {
  constructor() { this.items = []; }
  static buildFromTemplate(t) { const m = new Menu(); for (const o of t || []) m.append(o instanceof MenuItem ? o : new MenuItem(o)); return m; }
  static setApplicationMenu(m) {
    appMenu = m;
    if (process.platform !== 'darwin') return;
    link.tell('app.menu', m ? { items: m.items.map((i) => i.spec()) } : {});
  }
  static getApplicationMenu() { return appMenu; }
  append(i) { this.items.push(i instanceof MenuItem ? i : new MenuItem(i)); }
  insert(pos, i) { this.items.splice(pos, 0, i instanceof MenuItem ? i : new MenuItem(i)); }
  getMenuItemById(id) {
    for (const i of this.items) { if (i.id === id) return i; if (i.submenu) { const f = i.submenu.getMenuItemById(id); if (f) return f; } }
    return null;
  }
  popup() {}
  closePopup() {}
  spec() { return this.items.map((i) => i.spec()); }
}
let appMenu = null;

function onMenu(id) {
  if (id === 'role:quit') { app.quit(); return; }
  const it = menuItems.get(id);
  if (!it) return;
  if (it.type === 'checkbox') it.checked = !it.checked;
  if (it.type === 'radio') it.checked = true;
  if (typeof it.click === 'function') {
    try { it.click(it, BrowserWindow.getFocusedWindow(), {}); } catch (e) { console.error(e); }
  }
}

// ── the tray icon ───────────────────────────────────────────────────────────

let theTray = null;
function imageSpec(img) {
  const i = img instanceof NativeImage ? img : nativeImage.createFromPath(String(img || ''));
  return i.toSpec();
}

class Tray extends EventEmitter {
  constructor(image, _guid) {
    super();
    this._destroyed = false;
    this._image = image;
    theTray = this;
    const spec = imageSpec(image);
    link.tell('tray.create', { image: spec, template: image instanceof NativeImage && image.isTemplateImage() });
  }
  setImage(image) { this._image = image; link.tell('tray.image', { image: imageSpec(image), template: image instanceof NativeImage && image.isTemplateImage() }); }
  setPressedImage() {}
  setToolTip(text) { link.tell('tray.tooltip', { text: String(text || '') }); }
  setTitle() {}
  getTitle() { return ''; }
  setContextMenu(menu) {
    this._menu = menu;
    // Earlier menus' items are no longer clickable.
    for (const [id, it] of menuItems) if (!appMenuHas(id) && !(menu && menu.getMenuItemById(id))) menuItems.delete(id);
    link.tell('tray.menu', { items: menu ? menu.spec() : [] });
  }
  popUpContextMenu() {}
  closeContextMenu() {}
  setIgnoreDoubleClickEvents() {}
  getBounds() { return { x: 0, y: 0, width: 0, height: 0 }; }
  focus() {}
  destroy() { if (this._destroyed) return; this._destroyed = true; link.tell('tray.destroy'); if (theTray === this) theTray = null; }
  isDestroyed() { return this._destroyed; }
}
function appMenuHas(id) { return !!(appMenu && appMenu.getMenuItemById(id)); }

// ── notifications ───────────────────────────────────────────────────────────

let nextNote = 1;
const notes = new Map();
class Notification extends EventEmitter {
  static isSupported() { return !HEADLESS; }
  constructor(o = {}) { super(); this.o = o; this.nid = nextNote++; this.title = o.title || ''; this.body = o.body || ''; }
  show() {
    notes.set(this.nid, this);
    if (notes.size > 50) notes.delete(notes.keys().next().value);
    const icon = this.o.icon instanceof NativeImage ? this.o.icon.file : this.o.icon;
    link.tell('notify', { nid: this.nid, title: this.title, body: this.body, icon: icon || undefined });
    setImmediate(() => this.emit('show', makeEvent()));
  }
  close() { notes.delete(this.nid); }
}

// ── dialogs ─────────────────────────────────────────────────────────────────

const DIALOG_WAIT_MS = 24 * 3600 * 1000;
function splitWin(a, b) { return a instanceof BrowserWindow ? [a, b || {}] : [null, a || {}]; }
const dialog = {
  async showMessageBox(a, b) {
    const [win, o] = splitWin(a, b);
    const r = await link.ask('dialog.message', { type: o.type, title: o.title, message: o.message, detail: o.detail, buttons: o.buttons, defaultId: o.defaultId, cancelId: o.cancelId, parent: win ? win.label : undefined });
    return { response: r.response, checkboxChecked: !!o.checkboxChecked };
  },
  showMessageBoxSync(a, b) {
    const [win, o] = splitWin(a, b);
    return link.askSync('dialog.message', { type: o.type, title: o.title, message: o.message, detail: o.detail, buttons: o.buttons, defaultId: o.defaultId, cancelId: o.cancelId, parent: win ? win.label : undefined }, DIALOG_WAIT_MS).response;
  },
  showErrorBox(title, content) {
    if (HEADLESS || !link.up) { console.error(`${title}\n${content}`); return; }
    try { link.askSync('dialog.error', { title, content }, DIALOG_WAIT_MS); } catch {}
  },
  async showOpenDialog(a, b) {
    const [win, o] = splitWin(a, b);
    const props = o.properties || [];
    return link.ask('dialog.open', { title: o.title, defaultPath: o.defaultPath, directory: props.includes('openDirectory'), parent: win ? win.label : undefined });
  },
  async showSaveDialog() { return { canceled: true, filePath: '' }; },
};

// ── the desktop ─────────────────────────────────────────────────────────────

const shell = {
  openExternal(url) { return link.ask('shell.open', { url: String(url) }).then(() => undefined); },
  openPath(p) { return link.ask('shell.openPath', { path: String(p) }).then(() => '', (e) => e.message); },
  showItemInFolder(p) { link.tell('shell.reveal', { path: String(p) }); },
  beep() {},
  trashItem(p) { return fs.promises.rm(p, { recursive: true, force: true }); },
};

const clipboard = {
  readText() { try { return link.askSync('clip.read'); } catch { return ''; } },
  writeText(text) { try { link.askSync('clip.write', { text: String(text) }); } catch {} },
  clear() { this.writeText(''); },
};

// ── screens ─────────────────────────────────────────────────────────────────

function display(d, i) {
  if (!d) return null;
  return {
    id: i + 1, scaleFactor: d.scaleFactor, rotation: 0, internal: false, touchSupport: 'unknown', monochrome: false,
    bounds: d.bounds, size: { width: d.bounds.width, height: d.bounds.height },
    workArea: d.workArea, workAreaSize: { width: d.workArea.width, height: d.workArea.height },
  };
}
class Screen extends EventEmitter {
  _all() { try { return link.askSync('screen'); } catch { return { primary: null, all: [] }; } }
  getPrimaryDisplay() {
    const s = this._all();
    return display(s.primary, 0) || display({ scaleFactor: 1, bounds: { x: 0, y: 0, width: 1280, height: 800 }, workArea: { x: 0, y: 0, width: 1280, height: 760 } }, 0);
  }
  getAllDisplays() { return this._all().all.map(display); }
  getDisplayMatching(r) {
    const all = this.getAllDisplays();
    let best = null; let area = -1;
    for (const d of all) {
      const w = Math.max(0, Math.min(r.x + r.width, d.bounds.x + d.bounds.width) - Math.max(r.x, d.bounds.x));
      const h = Math.max(0, Math.min(r.y + r.height, d.bounds.y + d.bounds.height) - Math.max(r.y, d.bounds.y));
      if (w * h > area) { area = w * h; best = d; }
    }
    return best || this.getPrimaryDisplay();
  }
  getDisplayNearestPoint(p) { return this.getDisplayMatching({ x: p.x, y: p.y, width: 1, height: 1 }); }
  getCursorScreenPoint() { return { x: 0, y: 0 }; }
}
const screen = new Screen();

// ── the look, power, shortcuts ──────────────────────────────────────────────

class NativeTheme extends EventEmitter {
  constructor() { super(); this.themeSource = 'system'; }
  get shouldUseDarkColors() { return this.themeSource === 'dark' || (this.themeSource === 'system' && !!hello.dark); }
  get shouldUseHighContrastColors() { return false; }
  get shouldUseInvertedColorScheme() { return false; }
}
const nativeTheme = new NativeTheme();

class PowerMonitor extends EventEmitter {
  constructor() { super(); this.locked = false; }
  getSystemIdleTime() { try { return Number(link.askSync('app.idle')) || 0; } catch { return 0; } }
  getSystemIdleState(threshold) {
    if (this.locked) return 'locked';
    try { return this.getSystemIdleTime() >= threshold ? 'idle' : 'active'; } catch { return 'unknown'; }
  }
  isOnBatteryPower() { return false; }
  get onBatteryPower() { return false; }
}
const powerMonitor = new PowerMonitor();

const globalShortcut = { register: () => false, registerAll: () => {}, isRegistered: () => false, unregister: () => {}, unregisterAll: () => {} };

// ── app ─────────────────────────────────────────────────────────────────────

let ready = false;
let readyResolve;
const readyPromise = new Promise((r) => { readyResolve = r; });
let quitting = false;
let exiting = false;
// Electron's main process stays until the app quits; so does this one.
const keepAlive = setInterval(() => {}, 1 << 30);

const loginItems = LoginItems.make({ link, execPath: process.execPath, openedAtLogin: () => hello.openedAtLogin });

class App extends EventEmitter {
  get name() { return NAME; }
  set name(_v) {}
  get isPackaged() { return PACKAGED; }
  getName() { return NAME; }
  setName() {}
  getVersion() { return PKG.version || '0.0.0'; }
  getAppPath() { return APP_DIR; }
  getPath(name) { return getPath(name); }
  setPath(name, p) { paths[name] = p; }
  getLocale() { return (hello.locales[0] || process.env.LANG || 'en-US').replace(/[._].*$/, '').replace(/_/g, '-'); }
  getSystemLocale() { return this.getLocale(); }
  getPreferredSystemLanguages() { return hello.locales.length ? hello.locales.slice() : [this.getLocale()]; }
  getLocaleCountryCode() {
    for (const l of hello.locales) { const m = String(l).match(/[-_]([A-Za-z]{2})(?:\b|[-_.@])/); if (m) return m[1].toUpperCase(); }
    return '';
  }
  isReady() { return ready; }
  whenReady() { return readyPromise; }
  requestSingleInstanceLock() { return true; }   // the shell holds it (tauri-plugin-single-instance)
  hasSingleInstanceLock() { return true; }
  releaseSingleInstanceLock() {}
  setAppUserModelId() {}
  disableHardwareAcceleration() {}
  setAsDefaultProtocolClient() { return false; }
  isDefaultProtocolClient() { return false; }
  get commandLine() { return { appendSwitch() {}, appendArgument() {}, hasSwitch: () => false, getSwitchValue: () => '', removeSwitch() {} }; }
  setLoginItemSettings(s) { loginItems.set(s || {}); }
  getLoginItemSettings(s) { return loginItems.get(s || {}); }
  getAppMetrics() {
    const m = [{ pid: process.pid, type: 'Browser', creationTime: Date.now() - process.uptime() * 1000, cpu: { percentCPUUsage: 0, idleWakeupsPerSecond: 0 }, memory: { workingSetSize: Math.round(process.memoryUsage().rss / 1024), peakWorkingSetSize: 0 } }];
    if (process.ppid) m.push({ pid: process.ppid, type: 'Utility', serviceName: 'window shell', creationTime: 0, cpu: { percentCPUUsage: 0, idleWakeupsPerSecond: 0 }, memory: { workingSetSize: 0, peakWorkingSetSize: 0 } });
    return m;
  }
  get runningUnderARM64Translation() {
    if (process.platform !== 'darwin' || process.arch !== 'x64') return false;
    try { return require('child_process').execFileSync('sysctl', ['-in', 'sysctl.proc_translated'], { encoding: 'utf8' }).trim() === '1'; } catch { return false; }
  }
  setProxy(cfg) { return session.defaultSession.setProxy(cfg); }
  focus() { link.tell('app.focus'); }
  hide() { for (const w of BrowserWindow.getAllWindows()) w.hide(); }
  show() { link.tell('app.focus'); }

  /* macOS: the bundle in /Applications or ~/Applications. */
  isInApplicationsFolder() {
    if (process.platform !== 'darwin') return false;
    const bundle = path.resolve(process.execPath, '..', '..', '..');
    return [path.join('/Applications'), path.join(os.homedir(), 'Applications')].some((d) => path.dirname(bundle) === d);
  }
  moveToApplicationsFolder({ conflictHandler } = {}) {
    if (process.platform !== 'darwin' || this.isInApplicationsFolder()) return false;
    const { execFileSync, spawn } = require('child_process');
    const bundle = path.resolve(process.execPath, '..', '..', '..');
    const target = path.join('/Applications', path.basename(bundle));
    if (fs.existsSync(target)) {
      if (conflictHandler && conflictHandler('exists') === false) return false;
      try { execFileSync('/bin/rm', ['-rf', target]); } catch { return false; }
    }
    try { execFileSync('/usr/bin/ditto', [bundle, target]); } catch { return false; }
    // The copy started once this one is gone, and the old one removed then.
    const exe = path.join(target, 'Contents', 'MacOS', path.basename(process.execPath));
    const script = `while kill -0 ${process.ppid} 2>/dev/null; do sleep 0.2; done; /bin/rm -rf "${bundle.replace(/(["\\$`])/g, '\\$1')}" 2>/dev/null; exec "${exe.replace(/(["\\$`])/g, '\\$1')}"`;
    spawn('/bin/sh', ['-c', script], { detached: true, stdio: 'ignore' }).unref();
    this.exit(0);
    return true;
  }

  get dock() {
    if (process.platform !== 'darwin') return undefined;
    const me = this;
    return {
      show() { me._dockVisible = true; link.tell('app.dock', { visible: true }); return Promise.resolve(); },
      hide() { me._dockVisible = false; link.tell('app.dock', { visible: false }); },
      isVisible() { return !!me._dockVisible; },
      setIcon(img) {
        const i = img instanceof NativeImage ? img : (img ? nativeImage.createFromPath(String(img)) : null);
        link.tell('app.dockIcon', i && !i.isEmpty() ? { png: i.toPNG({ scaleFactor: 2 }).toString('base64') || i.toPNG().toString('base64') } : {});
      },
      bounce() { return 0; }, cancelBounce() {}, setBadge() {}, getBadge() { return ''; }, setMenu() {},
    };
  }

  relaunch(o = {}) { link.tell('app.relaunch', { args: Array.isArray(o.args) ? o.args : process.argv.slice(1) }); }

  /* Electron's quit: 'before-quit' (preventable), every window closed (any
   * may refuse), 'will-quit' (preventable), 'quit', then out. */
  quit() {
    if (quitting) return;
    quitting = true;
    const e = makeEvent();
    this.emit('before-quit', e);
    if (e.defaultPrevented) { quitting = false; return; }
    for (const w of BrowserWindow.getAllWindows()) {
      w.close();
      if (!w.isDestroyed()) { quitting = false; return; }
    }
    const e2 = makeEvent();
    this.emit('will-quit', e2);
    if (e2.defaultPrevented) { quitting = false; return; }
    this.emit('quit', makeEvent(), 0);
    this.exit(0);
  }

  exit(code = 0) {
    if (exiting) return;
    exiting = true;
    if (theTray) theTray.destroy();
    clearInterval(keepAlive);
    if (!link.up) { process.exit(code); return; }
    // Told first, so the shell ends with this code; then out once it has it.
    link.ask('app.exit', { code }).catch(() => {}).finally(() => process.exit(code));
    setTimeout(() => process.exit(code), 1500).unref();
  }

  _allClosed() { if (!quitting) this.emit('window-all-closed', makeEvent()); }
  _activated() { if (process.platform === 'darwin') this.emit('did-become-active', makeEvent()); }
}
const app = new App();

// ── what the shell says ─────────────────────────────────────────────────────

function onEvent(m) {
  switch (m.ev) {
    case 'ipc': onIpc(m); break;
    case 'win': { const w = BrowserWindow._byLabel(m.label); if (w) w._event(m.type); break; }
    case 'tray': if (theTray) theTray.emit(m.type === 'right-click' ? 'right-click' : m.type === 'double-click' ? 'double-click' : 'click', makeEvent(), theTray.getBounds()); break;
    case 'menu': onMenu(String(m.id)); break;
    case 'notify': { const n = notes.get(m.nid); if (n) { n.emit(m.type, makeEvent()); if (m.type === 'close') notes.delete(m.nid); } break; }
    case 'theme': hello.dark = !!m.dark; nativeTheme.emit('updated'); break;
    case 'screen': screen.emit(m.type || 'display-metrics-changed', makeEvent(), screen.getPrimaryDisplay(), []); break;
    case 'power':
      if (m.type === 'lock-screen') powerMonitor.locked = true;
      if (m.type === 'unlock-screen') powerMonitor.locked = false;
      try { powerMonitor.emit(m.type, makeEvent()); } catch (e) { console.error(e); }
      link.answer(m.rid, true, null);
      break;
    case 'app':
      try {
        if (m.type === 'second-instance') app.emit('second-instance', makeEvent(), m.argv || [], m.cwd || '', {});
        else if (m.type === 'session-end') app.emit('session-end', makeEvent());
        else if (m.type === 'activate') app.emit('activate', makeEvent(), BrowserWindow.getAllWindows().some((w) => w._visible));
        else if (m.type === 'window-all-closed') app._allClosed();
        else if (m.type === 'quit') app.quit();
      } catch (e) { console.error(e); }
      link.answer(m.rid, true, null);
      break;
    default: break;
  }
}

/* Called by host.js before main.js loads. */
function start() {
  if (HEADLESS || !link.startFromEnv()) {
    setImmediate(() => { ready = true; app.emit('will-finish-launching'); app.emit('ready', makeEvent(), {}); readyResolve(); });
    return;
  }
  link.on('event', onEvent);
  // The shell gone (it crashed, or was killed): the app quits as on a quit
  // from the tray, putting the system proxy back first.
  link.on('down', () => { if (!exiting) app.quit(); setTimeout(() => process.exit(0), 8000).unref(); });
  link.ask('app.hello').then((h) => { hello = { ...hello, ...(h || {}) }; }).catch(() => {}).finally(() => {
    ready = true;
    app.emit('will-finish-launching');
    app.emit('ready', makeEvent(), {});
    readyResolve();
  });
}

const crashReporter = { start() {}, getLastCrashReport: () => null, getUploadedReports: () => [] };
const protocol = { registerSchemesAsPrivileged() {}, handle() {}, registerFileProtocol() {} };
const systemPreferences = { getUserDefault: () => null, isDarkMode: () => nativeTheme.shouldUseDarkColors, getAccentColor: () => '0a84ffff', on() {}, subscribeNotification: () => 0 };
/* The computer is kept from going to sleep by itself (its screen is not):
 * by the shell on Windows, by the system's own tool elsewhere, which ends
 * with Shroudly however that ends (caffeinate watches it; the other's input
 * closes). */
let keeper = null;
const keepers = new Set();
const AWAKE = {
  darwin: ['/usr/bin/caffeinate', ['-i', '-w', String(process.pid)]],
  linux: ['systemd-inhibit', ['--what=sleep:idle', '--who=Shroudly', '--why=Devices at home use this computer', 'cat']],
};
function keepAwake(on) {
  if (process.platform === 'win32') { link.tell('app.awake', { on }); return; }
  if (!on) { if (keeper) { try { keeper.stdin.end(); keeper.kill(); } catch {} keeper = null; } return; }
  const how = AWAKE[process.platform];
  if (!how || keeper) return;
  keeper = require('child_process').spawn(how[0], how[1], { stdio: ['pipe', 'ignore', 'ignore'] });
  keeper.once('error', () => { keeper = null; });
  keeper.stdin.on('error', () => {});
  keeper.unref();
}
const powerSaveBlocker = {
  start() { const id = (keepers.size ? Math.max(...keepers) : 0) + 1; keepers.add(id); if (keepers.size === 1) keepAwake(true); return id; },
  stop(id) { if (keepers.delete(id) && !keepers.size) keepAwake(false); },
  isStarted: (id) => keepers.has(id),
};
const autoUpdater = new EventEmitter();
Object.assign(autoUpdater, { setFeedURL() {}, checkForUpdates() {}, quitAndInstall() {}, getFeedURL: () => '' });

module.exports = {
  app, BrowserWindow, BaseWindow, WebContentsView: class {}, ipcMain, Tray, Menu, MenuItem, nativeImage, nativeTheme,
  shell, Notification, powerMonitor, dialog, session, clipboard, screen, globalShortcut, net,
  // contextBridge and ipcRenderer are left out, as in Electron's main
  // process: electron-store (and others) take a defined ipcRenderer to mean
  // they run in a window, and ask the main process for their folder.
  crashReporter, protocol, systemPreferences, powerSaveBlocker, autoUpdater,
  _start: start, _link: link,
};
