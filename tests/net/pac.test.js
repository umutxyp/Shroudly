'use strict';

/* The Tauri build's PAC files (electron/shim/net.js): a program from
 * somewhere else, run in a world of its own.
 *   - what real PAC files use works: the helpers, dnsResolve of the name
 *     asked for, myIpAddress (while the file is read, too), a variable
 *     without "var"
 *   - none of the known ways out of node:vm leads to Node: through what is
 *     handed in, through an error, through import(), through eval
 *   - a file that never ends is stopped; an answer that is not text, or a
 *     file that throws, is said as an error of our own */

const path = require('path');
const { ROOT, suite } = require('./helpers');
const { pacFunction, pacResult } = require(path.join(ROOT, 'electron', 'shim', 'net.js'))._test;

let n = 0;
const load = (text) => pacFunction(`http://pac.test/${++n}`, async () => text);

(async () => {
  const t = suite('pac');
  const f = await load(`
    home = myIpAddress();
    function FindProxyForURL(url, host) {
      if (isPlainHostName(host) || dnsDomainIs(host, '.intra.example')) return 'DIRECT';
      if (shExpMatch(url, 'http://*.shop.example/*')) return 'PROXY 10.1.1.1:3128; DIRECT';
      if (isInNet(host, '127.0.0.0', '255.0.0.0')) return 'SOCKS5 127.0.0.1:' + (home ? 9050 : 1);
      if (host === 'none.example') return null;
      return 'HTTPS p.example:443';
    }`);
  t.ok(await f('http://printer/', 'printer') === 'DIRECT' && await f('https://a.intra.example/', 'a.intra.example') === 'DIRECT'
    && await f('http://x.shop.example/y', 'x.shop.example') === 'PROXY 10.1.1.1:3128; DIRECT' && await f('https://a.example/', '192.0.2.1') === 'HTTPS p.example:443',
  'the helpers PAC files use, a variable without "var"');
  t.ok(await f('http://localhost.example/', '127.0.0.1') === 'SOCKS5 127.0.0.1:9050' && await f('http://q/', 'none.example') === 'DIRECT', 'an address looked at with isInNet, myIpAddress known while the file is read; no answer: straight');
  const r = await load('function FindProxyForURL(u, h) { return isResolvable(h) ? "PROXY " + dnsResolve(h) + ":1" : "DIRECT"; }');
  t.ok(await r('http://localhost/', 'localhost') === 'PROXY 127.0.0.1:1', 'dnsResolve answers for the name asked for');
  t.ok(JSON.stringify(pacResult('PROXY 10.1.1.1:3128; DIRECT')) === '[{"type":"http","host":"10.1.1.1","port":3128},{"type":"direct"}]', '…and the answer is read as before');

  // Ways out. Each gives "PROXY out:1" if it ever got hold of Node's process.
  const probe = `var out = false; function look(F) { try { var p = F('return typeof process === "object" && process')(); if (p) out = true; } catch (e) {} }
    function FindProxyForURL(u, h) { TRY; return out ? 'PROXY out:1' : 'PROXY in:1'; }`;
  const ways = {
    'the global object': 'look(this.constructor.constructor)',
    'the helpers': 'look(dnsResolve.constructor); look(myIpAddress.constructor)',
    'an error of the engine\'s own': 'try { null.x } catch (e) { look(e.constructor.constructor) }',
    'running out of stack': 'function deep() { deep() } try { deep() } catch (e) { look(e.constructor.constructor) }',
    'the stack\'s own frames': 'try { Error.prepareStackTrace = function (e, s) { return s; }; var s = new Error().stack; for (var i = 0; i < s.length; i++) { var x = s[i].getThis && (s[i].getThis() || s[i].getFunction()); if (x) look(x.constructor.constructor || x.constructor); } } catch (e) {}',
    'what called it': 'try { look(arguments.callee.caller.constructor) } catch (e) {}',
  };
  const got = [];
  for (const [what, code] of Object.entries(ways)) {
    const a = await (await load(probe.replace('TRY', code)))('http://a/', '192.0.2.1');
    if (a !== 'PROXY in:1') got.push(what);
  }
  t.ok(got.length === 0, `no way out through ${Object.keys(ways).join(', ')}${got.length ? ` (out: ${got.join(', ')})` : ''}`);
  let imp = 0;
  for (const x of ['import("fs")', 'import/**/("fs")', 'import\n("fs")', 'import . meta']) { try { await load(`function FindProxyForURL() { ${x}; return "DIRECT"; }`); } catch { imp++; } }
  const ev = await (await load('function FindProxyForURL() { try { eval("1"); return "PROXY out:1"; } catch (e) { return "PROXY in:1"; } }'))('http://a/', '192.0.2.1');
  t.ok(imp === 4 && ev === 'PROXY in:1', 'import() is refused before anything runs, and eval cannot write it');

  const err = async (p) => { try { await p(); return null; } catch (e) { return e; } };
  const t0 = Date.now();
  const loop = await err(async () => (await load('function FindProxyForURL() { for (;;) {} }'))('http://a/', '192.0.2.1'));
  t.ok(loop instanceof Error && Date.now() - t0 < 5000, 'a file that never ends is stopped');
  const odd = 'http://a/"\\\u2028</script>\n`${1}';
  const said = await (await load('function FindProxyForURL(u, h) { return u; }'))(odd, '192.0.2.1');
  t.ok(said === odd, 'an address with quotes, line ends and code in it reaches the file as it is, as text');
  const own = await err(async () => (await load('function FindProxyForURL() { throw { get message() { return "theirs"; } }; }'))('http://a/', '192.0.2.1'));
  t.ok(own instanceof Error && /could not be run/.test(own.message), 'what it throws stays inside: the error is our own');
  const obj = await (await load('function FindProxyForURL() { return { toString: function () { return "PROXY x:1"; } }; }'))('http://a/', '192.0.2.1');
  t.ok(obj === 'DIRECT', 'an answer that is not text counts as none');
  console.log(`pac: ${t.count} passed`);
})().catch((e) => { console.error('FAIL pac:', e); process.exit(1); });
