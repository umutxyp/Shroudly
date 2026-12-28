'use strict';

/* The Tauri build's PAC files (electron/shim/net.js): a program from
 * somewhere else, run in a world of its own.
 *   - what real PAC files use works: the helpers, dnsResolve of the name
 *     asked for, myIpAddress (while the file is read, too), a variable
 *     without "var"
 *   - none of the known ways out of node:vm leads to Node: through what is
 *     handed in, through an error, through import(), through eval, through
 *     what the program's own log looks into
 *   - and where it runs there would be nothing to find: a process with no
 *     rights, no environment and nothing of Node's in reach
 *   - a file that never ends is stopped; an answer that is not text, or a
 *     file that throws, is said as an error of our own */

const path = require('path');
const { ROOT, suite } = require('./helpers');
const { pacFunction, pacResult, pacAsk, pacRoom } = require(path.join(ROOT, 'electron', 'shim', 'net.js'))._test;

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
  // #183: by an error of Node's own (import), at once or a moment later, and
  // by a rejected promise the program's own log then looks into.
  const later = `var out = 'PROXY in:1'; function look(f) { try { if (f.constructor.constructor('return process')()) out = 'PROXY out:1'; } catch (e) {} try { if (f.constructor('return process')()) out = 'PROXY out:1'; } catch (e) {} }
    function FindProxyForURL(u, h) { return out; }\n`;
  const custom = "[Symbol.for('nodejs.util.inspect.custom')]";
  const slow = {
    'import and an HTML comment': "import<!--\n('x').catch(look);",
    'import and the end of an HTML comment': "import\n-->\n('x').catch(look);",
    'import and a comment': "import/**/('x').catch(look);",
    'import.meta': 'look(import/**/.meta);',
    'a rejected object the log looks into': `Promise.reject({ ${custom}: function (d, o, i) { look(i || o); return 'x'; } });`,
    'a rejected error the log looks into': `var e = new Error('x'); e${custom} = function (d, o, i) { look(i || o); return 'x'; }; Promise.reject(e);`,
  };
  const quiet = console.error; let logged = 0;
  const log = (r) => { logged++; console.error('rejection:', r); };   // as main.js does
  process.on('unhandledRejection', log);
  console.error = (...a) => { require('util').format(...a); };
  const out2 = [];
  for (const [what, code] of Object.entries(slow)) {
    try {
      const f = await load(later + code);
      await f('http://a/', '192.0.2.1').catch(() => {}); await new Promise((r) => setTimeout(r, 60));
      if (await f('http://b/', '192.0.2.1') !== 'PROXY in:1') out2.push(what);
    } catch {}
  }
  console.error = quiet; process.removeListener('unhandledRejection', log);
  t.ok(out2.length === 0 && logged === 0, `…nor through ${Object.keys(slow).join(', ')}${out2.length ? ` (out: ${out2.join(', ')})` : ''}`);
  let imp = 0;
  for (const x of ['import("fs")', 'import/**/("fs")', 'import\n("fs")', 'import . meta', 'import<!--\n("fs")', 'im\\u0070ort("fs")']) { try { await (await load(`function FindProxyForURL() { ${x}; return "DIRECT"; }`))('http://a/', '192.0.2.1'); } catch { imp++; } }
  const ev = await (await load('function FindProxyForURL() { try { eval("1"); return "PROXY out:1"; } catch (e) { return "PROXY in:1"; } }'))('http://a/', '192.0.2.1');
  t.ok(imp === 6 && ev === 'PROXY in:1', 'import() is no word of the language there, however it is written, and eval cannot write it');
  const named = await load('/* import this */ var important = "import.example.com"; function FindProxyForURL(u, h) { return dnsDomainIs(h, "import.example.com") && h === important && /^import/.test(h) ? "PROXY 10.1.1.1:3128" : "DIRECT"; }');
  t.ok(await named('http://import.example.com/', 'import.example.com') === 'PROXY 10.1.1.1:3128' && await named('http://export.example.com/', 'export.example.com') === 'DIRECT', 'a file with "import" in a name, a comment or a pattern works as written');
  // Where it runs: nothing of Node's is there, and nothing may be touched.
  const room = String(pacRoom).replace('const own =', "const may = ['fs.read', 'fs.write', 'child', 'worker'].filter((x) => process.permission.has(x)); const envs = Object.keys(process.env).filter((k) => !/^(SystemRoot|LD_LIBRARY_PATH|__CF)/i.test(k)); const own =")
    .replace('let v;', "let v; job = [JSON.stringify(JSON.stringify([may, envs, Function('return [typeof process, typeof require, typeof module, typeof fetch, typeof WebSocket, typeof Buffer].join()')()]))];");
  const [may, envs, has] = JSON.parse(await pacAsk(['1'], room));
  t.ok(may.length === 0 && envs.length === 0 && has === Array(6).fill('undefined').join(), `the process it runs in may touch no file and start nothing, and holds nothing of Node's (${[...may, ...envs].join() || 'no rights, no environment'}; ${has})`);
  const once = await load('function FindProxyForURL(u, h) { return "PROXY 10.1.1.1:" + (1000 + Math.floor(Math.random() * 9000)); }');
  const t1 = Date.now(); const a1 = await once('http://a/', '192.0.2.1'); const cost = Date.now() - t1; const a2 = await once('http://a/', '192.0.2.1');
  t.ok(a1 === a2 && /^PROXY/.test(a1), `the same question is asked once, not each time (${cost} ms a question on this machine)`);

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
