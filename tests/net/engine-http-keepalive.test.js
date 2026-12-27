'use strict';

/* Plain http:// requests through the engine's HTTP port keep their server
 * connection (issue #100: a game launcher downloading in many small pieces
 * over plain HTTP waited for a new connection for every one):
 *  - requests for the same site go on one server connection, answers of
 *    every kind followed to their end (Content-Length, chunks, HEAD, 204,
 *    304, 103 before the answer);
 *  - a request for another site on the same client connection reaches that
 *    site, and the one after it the first site again;
 *  - a server that closes while the client is between requests: the next
 *    request still gets its answer;
 *  - a server that answers "Connection: close", a POST with a body,
 *    pipelined requests, a request with a client's own "close": as before;
 *  - with the ladder on (--auto) the same.
 * Everything is local. */

const net = require('net');
const http = require('http');
const H = require('./helpers');

const t = H.suite('engine-http-keepalive');
const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));

function site(name) {
  const s = { conns: 0, reqs: [] };
  s.srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      s.reqs.push({ method: req.method, url: req.url, headers: req.headers, body });
      const u = req.url;
      if (u.startsWith('/chunked')) {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.write(`${name} part1 `);
        setTimeout(() => res.end('part2'), 20);
      } else if (u === '/204') { res.writeHead(204); res.end(); }
      else if (u === '/304') { res.writeHead(304, { ETag: '"x"' }); res.end(); }
      else if (u === '/hints') {
        if (res.writeEarlyHints) res.writeEarlyHints({ link: '</a.css>; rel=preload; as=style' });
        res.writeHead(200, { 'Content-Length': 5 }); res.end('hints');
      } else if (u === '/close') {
        res.writeHead(200, { 'Content-Length': 5, Connection: 'close' }); res.end('bye!!');
      } else if (u.startsWith('/big')) {
        const b = Buffer.alloc(300000, 'z');
        res.writeHead(200, { 'Content-Length': b.length }); res.end(b);
      } else {
        const text = `${name} ${req.method} ${u}${body ? ` ${body}` : ''}`;
        res.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Length': Buffer.byteLength(text) });
        res.end(req.method === 'HEAD' ? undefined : text);
      }
    });
  });
  s.srv.on('connection', () => { s.conns++; });
  return s;
}

/* A request through the engine as a program given an HTTP proxy sends it. */
function req(P, agent, port, path, method = 'GET', body = null, headers = {}) {
  return new Promise((resolve) => {
    const r = http.request({ host: '127.0.0.1', port: P, method, path: `http://127.0.0.1:${port}${path}`, agent,
      headers: { Host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (d) => chunks.push(d));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString(), sock: r.socket, headers: res.headers }));
      res.on('error', () => resolve({ status: 0, body: '' }));
    });
    r.on('error', (e) => resolve({ status: 0, body: String(e.message) }));
    r.setTimeout(10000, () => r.destroy(new Error('timeout')));
    if (body) r.write(body);
    r.end();
  });
}

async function run(flags) {
  const tag = flags.length ? ` (${flags.join(' ')})` : '';
  const a = site('A'), b = site('B');
  const ap = await listen(a.srv), bp = await listen(b.srv);
  const P = await H.freePort();
  const eng = await H.startEngine(P, flags);
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });

  // 1. many requests, one connection each side
  const socks = new Set();
  let ok = true;
  for (let i = 0; i < 6; i++) {
    const r = await req(P, agent, ap, `/f${i}`);
    socks.add(r.sock);
    if (r.status !== 200 || r.body !== `A GET /f${i}`) ok = false;
  }
  t.ok(ok, `six requests for one site: every answer whole and in order${tag}`);
  t.ok(a.conns === 1 && socks.size === 1, `... on one server connection (${a.conns}) and one client connection (${socks.size})${tag}`);
  t.ok(!a.reqs.some((q) => q.headers.connection === 'close'), `... none of them sent with "Connection: close"${tag}`);

  // 2. answers of every kind, the connection kept through all of them
  const ch = await req(P, agent, ap, '/chunked');
  t.ok(ch.status === 200 && ch.body === 'A part1 part2', `a chunked answer: whole (${JSON.stringify(ch.body)})${tag}`);
  const hd = await req(P, agent, ap, '/x', 'HEAD');
  t.ok(hd.status === 200 && hd.body === '' && hd.headers['content-length'] === String('A HEAD /x'.length), `HEAD: the head only${tag}`);
  t.ok((await req(P, agent, ap, '/204')).status === 204, `204${tag}`);
  t.ok((await req(P, agent, ap, '/304')).status === 304, `304${tag}`);
  const hi = await req(P, agent, ap, '/hints');
  t.ok(hi.status === 200 && hi.body === 'hints', `103 before the answer${tag}`);
  const big = await req(P, agent, ap, '/big');
  t.ok(big.status === 200 && big.body.length === 300000, `300 KB by Content-Length${tag}`);
  const after = await req(P, agent, ap, '/after');
  t.ok(after.body === 'A GET /after' && a.conns === 1, `... and still the one server connection (${a.conns})${tag}`);

  // 3. another site on the same client connection, then the first again
  const other = await req(P, agent, bp, '/b1');
  t.ok(other.status === 200 && other.body === 'B GET /b1', `another site on the same connection: its own answer (${JSON.stringify(other.body)})${tag}`);
  const back = await req(P, agent, ap, '/back');
  t.ok(back.status === 200 && back.body === 'A GET /back', `... and the first site after it${tag}`);
  const other2 = await req(P, agent, bp, '/b2');
  t.ok(other2.body === 'B GET /b2', `... and the other again${tag}`);
  // Forty changes later it is still one connection in the engine, not one
  // inside the other (up to 2.7.20 each change opened one more, to itself).
  const n0 = a.conns + b.conns, hop = new Set();
  let hops = 0;
  for (let i = 0; i < 40; i++) {
    const [p, n] = i % 2 ? [bp, 'B'] : [ap, 'A'];
    const r = await req(P, agent, p, `/hop${i}`);
    hop.add(r.sock);
    if (r.body === `${n} GET /hop${i}`) hops++;
  }
  const mid = await eng.stats();
  t.ok(hops === 40 && hop.size === 1, `forty changes between two sites on one connection: every answer the right one (${hops}, ${hop.size} connection)${tag}`);
  t.ok(mid && mid.conns_active <= 2, `... and nothing piles up in the engine (${mid && mid.conns_active} open)${tag}`);
  t.ok(a.conns + b.conns - n0 === 40, `... each on a server connection of its own (${a.conns + b.conns - n0})${tag}`);
  agent.destroy();

  // 4. the server closes between requests
  const c = site('C');
  c.srv.keepAliveTimeout = 300;
  const cp = await listen(c.srv);
  const ag2 = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const c1 = await req(P, ag2, cp, '/one');
  await H.sleep(800);
  const c2 = await req(P, ag2, cp, '/two');
  t.ok(c1.body === 'C GET /one' && c2.status === 200 && c2.body === 'C GET /two', `a server that closed in between: the next request still answered (${c2.status} ${JSON.stringify(c2.body)})${tag}`);

  // 5. the server says close; a POST with a body; the client's own close
  const cl = await req(P, ag2, cp, '/close');
  t.ok(cl.status === 200 && cl.body === 'bye!!', `an answer with "Connection: close"${tag}`);
  const after2 = await req(P, ag2, cp, '/later');
  t.ok(after2.body === 'C GET /later', `... and the request after it${tag}`);
  const po = await req(P, ag2, cp, '/form', 'POST', 'abcde', { 'Content-Length': 5 });
  t.ok(po.status === 200 && po.body === 'C POST /form abcde', `POST with a body${tag}`);
  const po2 = await req(P, ag2, cp, '/form2', 'POST', 'xyz', { 'Content-Length': 3 });
  t.ok(po2.body === 'C POST /form2 xyz', `... and another${tag}`);
  const own = await req(P, ag2, cp, '/own', 'GET', null, { Connection: 'close' });
  t.ok(own.body === 'C GET /own' && c.reqs[c.reqs.length - 1].headers.connection === 'close', `a client's own close: sent with it${tag}`);
  ag2.destroy();

  // 6. pipelined: two requests at once, two answers in order
  const piped = await new Promise((resolve) => {
    const s = net.connect(P, '127.0.0.1');
    let got = '';
    s.on('connect', () => s.write(`GET http://127.0.0.1:${ap}/p1 HTTP/1.1\r\nHost: x\r\n\r\nGET http://127.0.0.1:${ap}/p2 HTTP/1.1\r\nHost: x\r\n\r\n`));
    s.on('data', (d) => { got += d; if (got.includes('A GET /p2')) { s.destroy(); resolve(got); } });
    s.on('error', () => resolve(got));
    setTimeout(() => { s.destroy(); resolve(got); }, 8000);
  });
  const i1 = piped.indexOf('A GET /p1'), i2 = piped.indexOf('A GET /p2');
  t.ok(i1 > 0 && i2 > i1, `two pipelined requests: two answers in order${tag}`);

  // 7. a server whose lengths make no sense: the connection ends there, the
  // next answer is never read from the wrong place
  for (const [what, answer] of [['a negative chunk', 'Transfer-Encoding: chunked\r\n\r\n-2\r\nxx\r\n0\r\n\r\n'], ['a chunk past counting', 'Transfer-Encoding: chunked\r\n\r\nfffffffffffffffe\r\nxx'],
    ['a length past counting', 'Content-Length: 99999999999999999999999999\r\n\r\nxx'],
    ['a chunk size with something else in it', 'Transfer-Encoding: chunked\r\n\r\n2x\r\nxx\r\n0\r\n\r\n'], ['a chunk with no size', 'Transfer-Encoding: chunked\r\n\r\n;x\r\nxx\r\n0\r\n\r\n']]) {
    const odd = net.createServer((k) => { k.on('error', () => {}); k.on('data', () => k.write(`HTTP/1.1 200 OK\r\n${answer}`)); });
    const op = await listen(odd);
    const closed = await new Promise((resolve) => {
      const s = net.connect(P, '127.0.0.1');
      s.on('connect', () => s.write(`GET http://127.0.0.1:${op}/ HTTP/1.1\r\nHost: x\r\n\r\n`));
      s.on('data', () => {}); s.on('error', () => {});
      s.on('close', () => resolve(true));
      setTimeout(() => { resolve(false); s.destroy(); }, 4000);
    });
    t.ok(closed === true, `${what}: the connection ends (${closed})${tag}`);
    odd.close();
  }

  // 7b. two lengths that do not agree: which one a server means is not
  // known, so nothing after that answer is taken for the next one
  {
    let n = 0;
    const two = net.createServer((k) => { k.on('error', () => {}); k.on('data', () => { n++; k.write('HTTP/1.1 200 OK\r\nContent-Length: 2\r\nContent-Length: 40\r\n\r\nokHTTP/1.1 200 OK\r\nContent-Length: 6\r\n\r\nforged'); setTimeout(() => k.end(), 200); }); });
    const tp = await listen(two);
    const got = await new Promise((resolve) => {
      const s = net.connect(P, '127.0.0.1');
      let all = ''; let asked = false;
      s.on('connect', () => s.write(`GET http://127.0.0.1:${tp}/1 HTTP/1.1\r\nHost: x\r\n\r\n`));
      s.on('data', (d) => { all += d; if (!asked) { asked = true; s.write(`GET http://127.0.0.1:${ap}/mine HTTP/1.1\r\nHost: x\r\n\r\n`); } });
      s.on('error', () => resolve(all)); s.on('close', () => resolve(all));
      setTimeout(() => { s.destroy(); resolve(all); }, 4000);
    });
    t.ok(n === 1 && !/forged[\s\S]*A GET \/mine/.test(got), `two lengths that do not agree: the connection ends with that answer${tag}`);
    two.close();
  }

  // 8. a client that leaves: the engine lets the connection go
  await H.sleep(300);
  const st = await eng.stats();
  t.ok(st && eng.exited === null, `the engine is still running${tag}`);
  eng.stop();
  for (const s of [a, b, c]) s.srv.close();
}

(async () => {
  await run(['--strategy', 'none']);
  await run(['--auto']);
  console.log(`engine-http-keepalive: ${t.count} passed`);
  process.exit(0);
})().catch((err) => { console.error('FAIL', err.message); process.exit(1); });
