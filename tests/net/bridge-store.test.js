'use strict';

/* The Tor bridge store (electron/bridge-store.js): hundreds of bridges kept
 * on disk, renewed every 24 hours or by Update, a few of each kind given to
 * each Tor start before the bundle's. Shroudly's server first; the Tor
 * Project and the collectors directly when it cannot be reached. */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { suite } = require('./helpers');
const { BridgeStore, line, clean, pick, withStore, PICK, DAY_MS, SERVER } = require('../../electron/bridge-store');
const TorRoute = require('../../electron/tor-route');

const t = suite('bridge-store');
const fp = '2CF11CD4B8334A365952D7139BE356E55F2DEBC3';
const obfs = (i) => `obfs4 192.0.2.${i}:443 ${fp} cert=abc${i} iat-mode=0`;
const web = (i) => `webtunnel [2001:db8::${i}]:443 ${fp} url=https://w${i}.example/x ver=0.0.7`;
const plain = (i) => `198.51.100.${i}:9001 ${fp}`;

// Lines: only bridges of the kind, one line each.
t.ok(line('obfs4', `Bridge obfs4  192.0.2.1:443 ${fp} cert=x iat-mode=0`) === `obfs4 192.0.2.1:443 ${fp} cert=x iat-mode=0`, 'a pasted "Bridge obfs4 …" line is cleaned');
t.ok(line('vanilla', plain(1)) === plain(1) && line('vanilla', '198.51.100.1:9001') === null, 'a vanilla bridge needs its 40-hex key');
t.ok(line('obfs4', web(1)) === null && line('webtunnel', web(1)) === web(1), 'a line of another kind is not taken');
t.ok(line('meek', 'meek_lite 192.0.2.20:80 url=https://a front=b utls') !== null, "meek's lines say meek_lite");
t.ok(line('obfs4', `${obfs(1)}\nBridge evil`) === null && line('obfs4', 'obfs4 192.0.2.1:443 é') === null && line('obfs4', 7) === null, 'two lines in one, odd characters or no text are refused');

const c = clean({ obfs4: [obfs(1), obfs(1), 'junk', obfs(2)], vanilla: [plain(1)], nope: ['x'] });
t.ok(c.obfs4.length === 2 && c.vanilla.length === 1 && !c.nope, `clean keeps each good line once, known kinds only (${JSON.stringify(Object.keys(c))})`);

// A few of each kind, at random, never more than PICK.
const many = { obfs4: Array.from({ length: 50 }, (_, i) => obfs(i + 1)), webtunnel: Array.from({ length: 30 }, (_, i) => web(i + 1)), vanilla: [plain(1)] };
const p1 = pick(many);
t.ok(p1.obfs4.length === PICK.obfs4 && p1.webtunnel.length === PICK.webtunnel && p1.vanilla.length === 1, `a start gets ${PICK.obfs4} obfs4, ${PICK.webtunnel} webtunnel and what there is of the rest`);
t.ok(new Set(p1.obfs4).size === p1.obfs4.length && p1.obfs4.every((l) => many.obfs4.includes(l)), 'picked lines are the store\'s, none twice');
let r = 0;
const seq = () => { r = (r + 0.37) % 1; return r; };
t.ok(JSON.stringify(pick(many, seq).obfs4) !== JSON.stringify(many.obfs4.slice(0, PICK.obfs4)), 'not always the first ones');

// The store's before the bundle's; the bundle's still there.
const merged = withStore({ obfs4: [obfs(9)], vanilla: [plain(2)] }, { obfs4: [obfs(1), obfs(9)], snowflake: ['snowflake 192.0.2.3:80 X'] });
t.ok(merged.obfs4[0] === obfs(9) && merged.obfs4.length === 2 && merged.snowflake.length === 1 && merged.vanilla.length === 1, 'the store\'s first, no repeats, nothing of the bundle lost');

// torrc: vanilla bridges are used in the full stage, need no transport.
const rc = TorRoute.torrc({ port: 9, dataDir: '/d', lyrebird: './lyrebird', bridges: { vanilla: [plain(3)], obfs4: [obfs(3)] }, stage: 'all', ownerPid: 1 });
t.ok(rc.includes(`Bridge ${plain(3)}`) && rc.includes(`Bridge ${obfs(3)}`) && /ClientTransportPlugin obfs4 exec/.test(rc), 'the full stage writes vanilla and transport bridges, lyrebird only for the transports');
const sf = TorRoute.torrc({ port: 9, dataDir: '/d', lyrebird: './lyrebird', bridges: { vanilla: [plain(3)], snowflake: ['snowflake 192.0.2.3:80 X'] }, stage: 'snowflake', ownerPid: 1 });
t.ok(!sf.includes(plain(3)), 'the Snowflake stage stays Snowflake alone');

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shroudly-bridges-'));
  try {
    let now = 1_000_000;
    const asked = [];
    let serverUp = true;
    const get = async (url, o = {}) => {
      asked.push(`${o.method || 'GET'} ${url}`);
      if (url === SERVER) {
        if (!serverUp) throw new Error('down');
        return JSON.stringify({ country: 'RU', at: 1, bridges: { obfs4: [obfs(1), 'junk'], webtunnel: [web(1)], vanilla: [plain(1)] } });
      }
      if (/moat\/circumvention\/builtin$/.test(url)) return JSON.stringify({ obfs4: [obfs(5)], snowflake: ['snowflake 192.0.2.4:80 Y'], meek: ['meek_lite 192.0.2.20:80 url=https://a front=b'] });
      if (/OnionHop.*obfs4_tested\.txt$/.test(url)) return `${obfs(7)}\n${obfs(8)}\n`;
      if (/OnionHop/.test(url)) throw new Error('gone');
      if (/TOR_BRIDGES_OBFS4\.txt$/.test(url)) return `# profile-title: x\n# visit: www.example.com\n\n${obfs(9)}\n`;
      if (/TOR_BRIDGES_(WEBTUNNEL|VANILLA)\.txt$/.test(url)) return '# nothing today\n';
      if (/obfs4_tested\.txt$/.test(url)) return `${obfs(6)}\n${obfs(7)}\n`;
      if (/webtunnel_tested\.txt$/.test(url)) return `${web(6)}\n`;
      if (/vanilla_tested\.txt$/.test(url)) return `${plain(6)}\n\n`;
      throw new Error(`unexpected ${url}`);
    };
    let changed = 0;
    const s = new BridgeStore({ dir, get, now: () => now, onChange: () => { changed++; } });
    t.ok(s.due() && s.info().at === null, 'an empty store is due at once');
    const i1 = await s.update({ manual: true });
    t.ok(i1.counts.obfs4 === 1 && i1.counts.webtunnel === 1 && i1.counts.vanilla === 1 && i1.at === now && changed === 1, `Shroudly's server answers: its good lines kept (${JSON.stringify(i1.counts)})`);
    t.ok(asked.length === 1 && asked[0] === `GET ${SERVER}`, 'the Tor Project is not asked while Shroudly\'s server answers');
    t.ok(!s.due(), 'not due again right after');
    now += DAY_MS;
    t.ok(s.due(), 'due again after 24 hours');

    // Kept on disk: a new start has them.
    const s2 = new BridgeStore({ dir, get, now: () => now });
    t.ok(s2.info().counts.obfs4 === 1 && s2.info().at === now - DAY_MS, 'the bridges and their time survive a restart');

    // The server down: straight to the sources.
    serverUp = false;
    asked.length = 0;
    const i2 = await s.update();
    t.ok(i2.counts.obfs4 === 5 && i2.counts.snowflake === 1 && i2.counts.meek === 1 && i2.counts.webtunnel === 1 && i2.counts.vanilla === 1,
      `without the server: the Tor Project's built-in ones and every collector's, a bridge two have once, comments left out, a list that is gone in no one's way (${JSON.stringify(i2.counts)})`);
    t.ok(asked.some((a) => a.startsWith('POST ') && /builtin/.test(a)), 'Moat is asked with a POST');

    // Nothing anywhere: the last ones are kept, the error said.
    const dead = new BridgeStore({ dir, get: async () => { throw new Error('offline'); }, now: () => now });
    const i3 = await dead.update();
    t.ok(i3.error === 'unreachable' && i3.counts.obfs4 === 5, 'offline: the error is said, the last bridges stay');

    // One fetch at a time.
    let calls = 0;
    const slow = new BridgeStore({ dir, now: () => now, get: async (url) => { calls++; await new Promise((res) => setTimeout(res, 30)); if (url === SERVER) return JSON.stringify({ bridges: { obfs4: [obfs(8)] } }); throw new Error('x'); } });
    await Promise.all([slow.update(), slow.update({ manual: true })]);
    t.ok(calls === 1, 'Update pressed while it fetches does not fetch twice');

    // The Tor route takes them: once, until the store changes.
    let given = 0;
    const route = new TorRoute({ dataDir: dir, log: () => {}, store: () => { given++; return { obfs4: [obfs(9)] }; } });
    t.ok(typeof route.storeChanged === 'function', 'the route can be told the store changed');
    route._picked = null;
    route.storeChanged();
    t.ok(route._picked === null && given === 0, 'a change drops the last pick; nothing is picked before Tor starts');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log(`bridge-store: ${t.count} passed`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
