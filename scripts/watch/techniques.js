'use strict';

/*
 * What is new, this week, in getting past filters: for the maintainer to read
 * and try, never for the apps. A weekly job's summary shows it
 * (.github/workflows/technique-watch.yml).
 *
 *   node scripts/watch/techniques.js [--days 8]
 *
 * From the projects that find new ways first (releases, commits, the
 * discussions people write most in), the forum they meet in, and, with
 * EXA_API_KEY, articles about it. A source that does not answer is named and
 * left out. Everything here is other people's text: it is quoted, cut short
 * and never run.
 */

const { search } = require('./news.js');

const DAY = 86400000;
const REPOS = ['bol-van/zapret', 'bol-van/zapret2', 'hufrea/byedpi', 'ValdikSS/GoodbyeDPI', 'Flowseal/zapret-discord-youtube', 'romanvht/ByeByeDPI', 'xvzc/SpoofDPI', 'net4people/bbs'];
const FORUM = 'https://ntc.party/latest.json';
const QUESTIONS = [
  'новый способ обхода DPI ТСПУ блокировок zapret ByeDPI стратегия',
  'new censorship circumvention technique against deep packet inspection TLS ClientHello QUIC',
  'روش جدید دور زدن فیلترینگ DPI فرگمنت',
];

/* One line of somebody else's text, safe inside Markdown: no links, no
 * mentions, no HTML. */
function quote(s, max = 200) {
  const t = String(s || '').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]+/g, ' ').replace(/\s+/g, ' ').trim();
  return (t.length > max ? `${t.slice(0, max - 1)}…` : t).replace(/[\\`*_[\]<>|#~]/g, (c) => `\\${c}`).replace(/@/g, '@\u200b');
}

/* The options and technique names in a text (--dpi-desync=…, --split 1+s):
 * what a new way is made of, and what to look for in our own list. */
function options(text) {
  const out = new Set();
  for (const m of String(text || '').matchAll(/(?:^|[\s`"'(])(--?[a-z][a-z0-9-]{2,40}(?:=[a-z0-9_,:.+-]{1,60}| \d[a-z0-9_,:+-]{0,40})?)/gi)) if (/desync|split|fake|disorder|oob|tlsrec|fooling|ttl|seq|udp|quic|hostlist|frag/i.test(m[1])) out.add(m[1].replace(/[,.:]+$/, ''));
  return [...out].slice(0, 30);
}

async function get(url, headers, fetchFn = fetch) {
  const r = await fetchFn(url, { signal: AbortSignal.timeout(25000), headers: { 'user-agent': 'shroudly-watch', accept: 'application/json', ...headers } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

async function repo(name, since, headers, fetchFn) {
  const api = `https://api.github.com/repos/${name}`;
  const iso = since.toISOString();
  const [rel, com, iss] = await Promise.all([
    get(`${api}/releases?per_page=5`, headers, fetchFn),
    get(`${api}/commits?per_page=30&since=${iso}`, headers, fetchFn),
    get(`${api}/issues?state=all&sort=comments&direction=desc&per_page=10&since=${iso}`, headers, fetchFn).catch(() => []),
  ]);
  const lines = [];
  for (const r of rel) if (Date.parse(r.published_at) >= since.getTime()) { const o = options(r.body); lines.push(`- **${quote(r.tag_name, 40)}** ${quote(r.body, 600)}${o.length ? `\n  - options: ${o.map((x) => `\`${x.replace(/`/g, '')}\``).join(' ')}` : ''}`); }
  for (const c of com) lines.push(`- ${quote(c.commit && c.commit.message, 160)}`);
  for (const i of iss) if (!i.pull_request && Date.parse(i.created_at) >= since.getTime() - 7 * DAY && i.comments > 2) lines.push(`- discussion ${Number(i.number)} (${Number(i.comments)} answers): ${quote(i.title, 160)}`);
  return lines;
}

async function report({ now = new Date(), days = 8, token, key, fetchFn } = {}) {
  const since = new Date(now.getTime() - days * DAY);
  const headers = token ? { authorization: `Bearer ${token}` } : {};
  const parts = await Promise.all([
    ...REPOS.map(async (r) => { try { return [r, await repo(r, since, headers, fetchFn)]; } catch (e) { return [r, null, e.message]; } }),
    (async () => { try { const j = await get(FORUM, {}, fetchFn); return ['ntc.party', j.topic_list.topics.filter((t) => Date.parse(t.last_posted_at) >= since.getTime() && t.posts_count > 3).slice(0, 25).map((t) => `- ${quote(t.title, 160)} (${Number(t.posts_count)} posts)`)]; } catch (e) { return ['ntc.party', null, e.message]; } })(),
    ...(key ? QUESTIONS.map(async (q) => {
      try {
        const a = await search({ query: q, type: 'auto', numResults: 8, startPublishedDate: since.toISOString(), contents: { highlights: true } }, { key, fetchFn });
        return [quote(q, 80), (a.results || []).map((r) => `- ${quote(r.title, 140)} (${quote(new URL(r.url).host, 60)}): ${quote((r.highlights || []).join(' '), 300)}`)];
      } catch (e) { return [quote(q, 80), null, e.message]; }
    }) : []),
  ]);
  const body = parts.map(([n, lines, why]) => `### ${n}\n\n${lines === null ? `did not answer (${quote(why, 80)})` : lines.length ? lines.join('\n') : 'nothing new'}\n`);
  return { text: `## New ways past filters, ${since.toISOString().slice(0, 10)} to ${now.toISOString().slice(0, 10)}\n\n${body.join('\n')}`, answered: parts.filter((p) => p[1] !== null).length };
}

if (require.main === module) {
  const i = process.argv.indexOf('--days');
  report({ days: i > 0 ? Number(process.argv[i + 1]) || 8 : 8, token: process.env.GITHUB_TOKEN, key: process.env.EXA_API_KEY }).then((r) => { console.log(r.text); if (!r.answered) process.exit(1); }, (e) => { console.error(e.message); process.exit(1); });
}

module.exports = { report, quote, options };
