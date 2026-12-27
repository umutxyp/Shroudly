'use strict';

/* scripts/publish-release.js against a GitHub that fails on the way, as it
 * did in v2.7.20's release ("fetch failed" after 18 files): every file ends
 * up there once, whole, in one release, which is published last. GitHub is
 * played by a preloaded fetch; nothing goes out. */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { ROOT, suite } = require('./helpers');

const t = suite('publish-release');
// The script asks git for the commit; the release job always has it, a bare
// container (CI's distributions) may not.
if (spawnSync('git', ['--version']).error) { console.log('publish-release: skipped (no git here)'); process.exit(0); }
const SRC = fs.readFileSync(path.join(ROOT, 'scripts', 'publish-release.js'), 'utf8');

/* The played GitHub. `plan` names what goes wrong; the waits are cut to
 * nothing; the end state is written to state.json. */
const FAKE = `
const fs = require('fs');
const plan = JSON.parse(process.env.PLAN);
const real = setTimeout;
global.setTimeout = (f, ms, ...a) => real(f, 0, ...a);
const db = { releases: [], calls: 0, log: [] };
if (plan.draft) db.releases.push({ id: 1, tag_name: plan.tag, draft: true, html_url: 'draft', assets: plan.draft.map((a, i) => ({ id: 100 + i, ...a })) });
const seen = {};
const nth = (k) => (seen[k] = (seen[k] || 0) + 1);
const answer = (status, body) => ({ ok: status < 400, status, json: async () => { if (body === undefined) throw new Error('no body'); return body; } });
const broke = () => { throw new TypeError('fetch failed'); };
let id = 1000;
global.fetch = async (url, o = {}) => {
  const m = o.method || 'GET';
  const u = new URL(url);
  db.log.push(m + ' ' + u.pathname.replace(/^.*Shroudly/, ''));
  if (o.headers.Authorization !== 'Bearer t0ken') return answer(401, { message: 'no token' });
  if (u.hostname === 'uploads.github.com') {
    const r = db.releases.find((x) => u.pathname.includes('/releases/' + x.id + '/'));
    const name = u.searchParams.get('name');
    const n = nth(name);
    const bad = (plan.upload || {})[name] || [];
    if (r.assets.some((a) => a.name === name)) return answer(422, { message: 'Validation Failed' });
    const a = { id: id++, name, state: 'uploaded', size: o.body.length };
    if (bad[n - 1] === 'half') { r.assets.push({ ...a, state: 'starter' }); broke(); }
    if (bad[n - 1] === 'lost') { r.assets.push(a); broke(); }
    if (bad[n - 1] === 'cut') broke();
    if (bad[n - 1] === '502') return answer(502, { message: 'Bad Gateway' });
    r.assets.push(a);
    return answer(201, a);
  }
  if (m === 'GET' && plan.get === '502' && nth('GET ' + u.pathname) === 1) return answer(502, {});
  if (m === 'GET' && /\\/releases\\/tags\\//.test(u.pathname)) {
    const r = db.releases.find((x) => !x.draft && u.pathname.endsWith(x.tag_name));
    return r ? answer(200, r) : answer(404, { message: 'Not Found' });
  }
  if (m === 'GET' && /\\/assets$/.test(u.pathname)) return answer(200, db.releases.find((x) => u.pathname.includes('/' + x.id + '/')).assets.slice());
  if (m === 'GET') return answer(200, db.releases);
  if (m === 'DELETE') {
    const n = Number(u.pathname.split('/').pop());
    for (const r of db.releases) r.assets = r.assets.filter((a) => a.id !== n);
    return answer(204);
  }
  if (m === 'POST') {
    const r = { id: id++, html_url: 'made', assets: [], ...JSON.parse(o.body) };
    db.releases.push(r);
    if (plan.make === 'lost' && nth('make') === 1) broke();
    return answer(201, r);
  }
  if (m === 'PATCH') {
    const r = db.releases.find((x) => u.pathname.endsWith('/' + x.id));
    Object.assign(r, JSON.parse(o.body), { filesWhenPublished: r.assets.length });
    return answer(200, r);
  }
  return answer(500, {});
};
process.on('exit', () => fs.writeFileSync(process.env.STATE, JSON.stringify(db)));
`;

const names = [];
function run(plan) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shroudly-publish-'));
  try {
    for (const d of ['scripts', 'dist']) fs.mkdirSync(path.join(dir, d));
    fs.writeFileSync(path.join(dir, 'package.json'), '{"version":"9.9.9"}');
    fs.writeFileSync(path.join(dir, 'scripts', 'publish-release.js'), SRC);
    fs.writeFileSync(path.join(dir, 'fake.js'), FAKE);
    // The commit a new release is made on.
    const git = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { cwd: dir });
    git('init', '-q'); git('commit', '-q', '--allow-empty', '-m', 'x');
    // Every file the list names.
    const list = [...SRC.slice(SRC.indexOf('const ASSETS'), SRC.indexOf('function addPacmanToLinuxFeed')).matchAll(/^\s*\[(`[^`]+`|'[^']+'),/gm)]
      .map((m) => m[1].slice(1, -1).replace('${version}', '9.9.9'));
    names.splice(0, names.length, ...list);
    for (const n of list) fs.writeFileSync(path.join(dir, 'dist', n), n);
    fs.writeFileSync(path.join(dir, 'dist', 'latest.yml'), 'files:\n  - url: Shroudly-9.9.9-Windows-x64-Setup.exe\n    sha512: a\npath: x\nsha512: y\n');
    fs.writeFileSync(path.join(dir, 'dist', 'legacy.yml'), 'files:\n  - url: Shroudly-9.9.9-Windows7-8-Setup.exe\n    sha512: a\npath: x\nsha512: y\n');
    const env = { ...process.env, GITHUB_TOKEN: 't0ken', PLAN: JSON.stringify({ tag: 'v9.9.9', ...plan }), STATE: path.join(dir, 'state.json') };
    delete env.NODE_OPTIONS;
    const r = spawnSync(process.execPath, ['-r', path.join(dir, 'fake.js'), path.join(dir, 'scripts', 'publish-release.js')], { cwd: dir, env, encoding: 'utf8', timeout: 60000 });
    return { code: r.status, out: `${r.stdout}${r.stderr}`, db: JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')) };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

/* One release, published, every file in it once and whole, all of them there
 * when it was published. */
function whole(r) {
  const rel = r.db.releases;
  return r.code === 0 && rel.length === 1 && rel[0].draft === false && rel[0].filesWhenPublished === names.length
    && names.every((n) => rel[0].assets.filter((a) => a.name === n && a.state === 'uploaded').length === 1) && rel[0].assets.length === names.length;
}

let r = run({});
t.ok(names.length > 30 && whole(r), `nothing goes wrong: one release with its ${names.length} files, published last`);
const [a, b, c, d] = names;
r = run({ upload: { [a]: ['cut'], [b]: ['half', 'half'], [c]: ['lost'], [d]: ['502'] } });
t.ok(whole(r), 'an upload that breaks off, one that leaves half a file, one whose answer is lost, a 502: every file there once, whole');
r = run({ make: 'lost' });
t.ok(whole(r), "the new release's own answer lost: found again, no second one made");
r = run({ get: '502' });
t.ok(whole(r), 'GitHub failing for a moment on a question: asked again');
r = run({ draft: [{ name: a, state: 'uploaded' }, { name: b, state: 'starter' }] });
t.ok(whole(r) && r.db.log.filter((l) => /^POST .*\/assets$/.test(l)).length === names.length - 1, 'a job that died halfway, run again: the draft is reused, only what is missing or half is sent');
r = run({ upload: { [a]: ['cut', 'cut', 'cut', 'cut', 'cut', 'cut'] } });
t.ok(r.code === 1 && r.db.releases[0].draft === true && /fetch failed/.test(r.out), 'a file that never gets there: the job fails, nothing is published');
console.log(`publish-release: ${t.count} passed`);
