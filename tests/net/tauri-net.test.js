'use strict';

/* The Tauri build's net.request (electron/shim/net.js): its response must be
 * a readable stream, as Electron's is. The update downloads (updater.js on
 * macOS, electron-updater through builder-util-runtime elsewhere) and the
 * Roblox installer write the body with res.pipe(file); in 2.6.97–2.6.99 the
 * response had no pipe, and no Tauri copy could download an update. A local
 * server stands in for GitHub (a redirect to the file, as GitHub's release
 * links are). */

const path = require('path');
const http = require('http');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { Transform } = require('stream');
const { ROOT, suite } = require('./helpers');

const { net, session } = require(path.join(ROOT, 'electron', 'shim', 'net.js'));
const t = suite('tauri-net');

const BODY = crypto.randomBytes(3 * 1024 * 1024 + 123);   // bigger than any buffer: back pressure is used
const SHA = crypto.createHash('sha512').update(BODY).digest('base64');

function serve() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      if (req.url === '/download/app.zip') { res.writeHead(302, { location: '/files/app.zip' }); res.end(); return; }
      if (req.url === '/files/app.zip') {
        res.writeHead(200, { 'content-length': BODY.length, 'content-type': 'application/zip' });
        let i = 0;
        const step = () => { // in pieces, as a network gives it
          while (i < BODY.length) { const ok = res.write(BODY.subarray(i, i + 65536)); i += 65536; if (!ok) { res.once('drain', step); return; } }
          res.end();
        };
        step();
        return;
      }
      if (req.url === '/text') { res.writeHead(200); res.end('version: 9.9.9\n'); return; }
      res.writeHead(404); res.end('no');
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}

function get(url, onResponse) {
  const s = session.fromPartition('tauri-net-test');
  return new Promise((resolve, reject) => {
    s.setProxy({ mode: 'direct' }).then(() => {
      const req = net.request({ url, session: s, redirect: 'follow' });
      req.on('response', (res) => { try { onResponse(res, resolve, reject); } catch (e) { reject(e); } });
      req.on('error', reject);
      req.end();
    });
  });
}

(async () => {
  const srv = await serve();
  const base = `http://127.0.0.1:${srv.address().port}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shroudly-tauri-net-'));
  try {
    // updater.js on macOS: res.pipe(file), progress from 'data', the file on disk checked.
    const dest = path.join(dir, 'a.zip');
    let seen = 0;
    const res1 = await get(`${base}/download/app.zip`, (res, resolve, reject) => {
      t.ok(typeof res.pipe === 'function', 'the response has pipe, as Electron\'s has');
      const out = fs.createWriteStream(dest);
      out.on('error', reject);
      out.on('close', () => resolve({ res, finished: out.writableFinished }));
      res.on('data', (d) => { seen += d.length; });
      res.pipe(out);
    });
    t.ok(res1.res.statusCode === 200 && res1.finished, 'a redirect is followed and the file is written to the end');
    t.ok(seen === BODY.length && fs.statSync(dest).size === BODY.length, 'progress counted from data events while piping, every byte');
    t.ok(crypto.createHash('sha512').update(fs.readFileSync(dest)).digest('base64') === SHA, 'the file on disk is the one served (its SHA-512)');

    // builder-util-runtime (electron-updater): response.pipe(transform).pipe(transform).pipe(file).
    const dest2 = path.join(dir, 'b.zip');
    let through = 0;
    const count = () => new Transform({ transform(c, _e, cb) { through += c.length; cb(null, c); } });
    const hash = crypto.createHash('sha512');
    const digest = new Transform({ transform(c, _e, cb) { hash.update(c); cb(null, c); } });
    await get(`${base}/download/app.zip`, (res, resolve, reject) => {
      const out = fs.createWriteStream(dest2);
      out.on('finish', resolve);
      out.on('error', reject);
      res.pipe(count()).pipe(digest).pipe(out);
    });
    t.ok(through === BODY.length && hash.digest('base64') === SHA, 'a chain of transforms, as electron-updater pipes it, gets every byte');

    // electron-updater's own download (Windows and Linux), through the shim
    // as host.js hands it out for require('electron').
    // The distro containers run without npm packages: said, not failed.
    const executor = path.join(ROOT, 'node_modules', 'electron-updater', 'out', 'electronHttpExecutor.js');
    const Module = require('module');
    const load = Module._load;
    if (fs.existsSync(executor)) Module._load = function (request, ...rest) { return request === 'electron' ? { net, session } : load.call(this, request, ...rest); };
    else console.log("  --  electron-updater not installed here; its download not checked");
    if (fs.existsSync(executor)) try {
      const { ElectronHttpExecutor } = require(executor);
      const { CancellationToken } = require(path.join(ROOT, 'node_modules', 'builder-util-runtime'));
      const dest3 = path.join(dir, 'c.zip');
      await new ElectronHttpExecutor().download(new URL(`${base}/download/app.zip`), dest3, { cancellationToken: new CancellationToken(), sha512: SHA, onProgress: () => {} });
      t.ok(fs.statSync(dest3).size === BODY.length, "electron-updater's download (redirect, SHA-512 check) works over the shim");
    } finally { Module._load = load; }

    // fetchText's way: data + end, and setEncoding.
    const text = await get(`${base}/text`, (res, resolve, reject) => {
      let s = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { s += d; });
      res.on('end', () => resolve(s));
      res.on('error', reject);
    });
    t.ok(text === 'version: 9.9.9\n', 'data and end events still work (the update check)');

    // An error answer: resume() drains it, nothing hangs.
    const code = await get(`${base}/nothing`, (res, resolve) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    t.ok(code === 404, 'an error answer can be drained with resume()');

    // net.fetch over it.
    const r = await net.fetch(`${base}/text`, { session: session.fromPartition('tauri-net-test') });
    t.ok(r.status === 200 && (await r.text()) === 'version: 9.9.9\n', 'net.fetch reads the body');

    // The updater itself pipes, never a bare EventEmitter's events alone.
    const up = fs.readFileSync(path.join(ROOT, 'electron', 'updater.js'), 'utf8');
    t.ok(/res\.pipe\(out\)/.test(up), 'updater.js writes its download with res.pipe');

    // Redirects strip caller-supplied host and POST body headers on 302 -> GET.
    const seenHeaders = [];
    const redirSrv = await new Promise((resolve) => {
      const s = http.createServer((req, res) => {
        if (req.url === '/go') { res.writeHead(302, { location: '/land' }); res.end(); return; }
        seenHeaders.push({ method: req.method, host: req.headers.host, ct: req.headers['content-type'], cl: req.headers['content-length'] });
        res.writeHead(200); res.end('ok');
      });
      s.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const rPort = redirSrv.address().port;
      const sRedir = session.fromPartition('tauri-net-redir');
      await sRedir.setProxy({ mode: 'direct' });
      const body = await new Promise((resolve, reject) => {
        const req = net.request({ url: `http://127.0.0.1:${rPort}/go`, method: 'POST', session: sRedir, redirect: 'follow', headers: { host: 'old.example', 'content-type': 'application/json' } });
        req.on('response', (res) => { let txt = ''; res.on('data', (d) => { txt += d; }); res.on('end', () => resolve(txt)); });
        req.on('error', reject);
        req.end('{"a":1}');
      });
      t.ok(body === 'ok' && seenHeaders.length === 1 && seenHeaders[0].method === 'GET'
        && seenHeaders[0].host === `127.0.0.1:${rPort}` && !seenHeaders[0].ct && !seenHeaders[0].cl,
        'redirects strip stale Host and POST body headers on 302 -> GET');
    } finally { redirSrv.close(); }

    // A SOCKS proxy that closes the connection cleanly during handshake fails immediately (not after 30 s).
    const netMod = require('net');
    const deadSocks = await new Promise((resolve) => {
      const s = netMod.createServer((sock) => { sock.end(); });
      s.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const sDead = session.fromPartition('tauri-net-dead-socks');
      await sDead.setProxy({ proxyRules: `socks5://127.0.0.1:${deadSocks.address().port}` });
      const t0 = Date.now();
      let err = null;
      try {
        await new Promise((resolve, reject) => {
          const req = net.request({ url: 'http://example.com/', session: sDead });
          req.on('response', () => resolve());
          req.on('error', reject);
          req.end();
        });
      } catch (e) { err = e; }
      t.ok(!!err && Date.now() - t0 < 5000, `SOCKS proxy closing mid-handshake fails immediately (${Date.now() - t0} ms)`);
    } finally { deadSocks.close(); }

    // An HTTP CONNECT proxy that refuses (403) rejects cleanly instead of hanging.
    const refuseProxy = await new Promise((resolve) => {
      const s = netMod.createServer((sock) => {
        sock.once('data', () => { sock.end('HTTP/1.1 403 Forbidden\r\n\r\n'); });
      });
      s.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const sRef = session.fromPartition('tauri-net-refuse-proxy');
      await sRef.setProxy({ proxyRules: `http://127.0.0.1:${refuseProxy.address().port}` });
      const t0 = Date.now();
      let err = null;
      try {
        await new Promise((resolve, reject) => {
          const req = net.request({ url: 'https://example.com/', session: sRef });
          req.on('response', () => resolve());
          req.on('error', reject);
          req.end();
        });
      } catch (e) { err = e; }
      t.ok(!!err && /403/.test(err.message) && Date.now() - t0 < 5000, `HTTP CONNECT proxy 403 rejects cleanly (${err && err.message})`);
    } finally { refuseProxy.close(); }
  } finally {
    srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log(`tauri-net: ${t.count} passed`);
  process.exit(0);
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
