// Run by .github/workflows/audit.yml (and by hand: node scripts/check-advisories.mjs).
// Asks OSV about what npm audit cannot see: the files in public/vendor/, the zxing-cpp
// commit the wasm is built from, and whether the Node major the app runs on is near its end of life.
// Exits 1 on any advisory, on a reply that is not exactly what the service documents, on a lookup
// that fails, on a vendored file that no longer matches .github/vendored.json, or on a near or unreadable end of life.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const ROOT = new URL('../', import.meta.url);

// OSV answers "no advisories" as exactly {}. Anything else must be { vulns: [...], next_page_token?: string }.
export function checkShape(out) {
  if (out === null || typeof out !== 'object' || Array.isArray(out)) throw new Error('reply is not an object');
  for (const k of Object.keys(out)) {
    if (k !== 'vulns' && k !== 'next_page_token') throw new Error(`unexpected field "${k}" in reply`);
  }
  if ('vulns' in out) {
    if (!Array.isArray(out.vulns)) throw new Error('"vulns" is not a list');
    for (const v of out.vulns) if (!v || typeof v.id !== 'string') throw new Error('a vuln has no id');
  }
  if ('next_page_token' in out && typeof out.next_page_token !== 'string') throw new Error('"next_page_token" is not a string');
  return out;
}

export async function getJson(fetchFn, url, body, wait = 2000) {
  let last;
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetchFn(url, body
        ? { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }
        : {});
      if (r.ok) return await r.json();
      last = new Error(`${url} answered ${r.status}`);
    } catch (e) { last = e; }
    if (wait) await new Promise((res) => setTimeout(res, wait * (i + 1)));
  }
  throw last;
}

// Returns the advisory ids OSV lists for the query, all pages. Throws on anything unexpected.
export async function osvIds(fetchFn, query, wait) {
  const ids = [];
  let token;
  for (let page = 0; page < 20; page++) {
    const out = checkShape(await getJson(fetchFn, 'https://api.osv.dev/v1/query', token ? { ...query, page_token: token } : query, wait));
    for (const v of out.vulns || []) ids.push(v.id);
    token = out.next_page_token;
    if (!token) return ids;
  }
  throw new Error('more than 20 pages of results');
}

// Days until the release's end of life. endoflife.date gives a date string, or false for "no date set".
// The rule chosen here (by the dev who wrote this, not by Josh): false (or anything unreadable) fails the run, because then the check says nothing.
export function daysToEol(rel, now = Date.now()) {
  if (!rel || typeof rel.eol !== 'string') throw new Error(`end-of-life date is ${JSON.stringify(rel && rel.eol)}, not a date`);
  const t = Date.parse(rel.eol);
  const days = Math.floor((t - now) / 86400000);
  if (!Number.isFinite(days)) throw new Error(`end-of-life date "${rel.eol}" does not parse`);
  return days;
}

export function sha256(buf) { return createHash('sha256').update(buf).digest('hex'); }

// Runs every check; returns { bad, lines }.
export async function run({ cfg, fetchFn, readVendored, now, wait }) {
  let bad = 0;
  const lines = [];
  const say = (kind, text, fail) => { lines.push(`${kind.padEnd(9)} ${text}`); if (fail) bad++; };

  for (const p of cfg.npm) {
    const label = `${p.name}@${p.version} (${p.file})`;
    try {
      const have = sha256(await readVendored(p.file));
      if (have !== p.sha256) say('CHANGED', `${p.file} is not the file .github/vendored.json describes (sha256 ${have}); update the version and hash together`, true);
    } catch (e) { say('FAILED', `${p.file}: ${e.message}`, true); }
    try {
      const ids = await osvIds(fetchFn, { package: { name: p.name, ecosystem: 'npm' }, version: p.version }, wait);
      if (ids.length) say('ADVISORY', `${label}: ${ids.join(', ')}`, true);
      else say('ok', `${label}: none`);
    } catch (e) { say('FAILED', `${label}: ${e.message}`, true); }
  }

  // OSV answers {} both for "no advisories" and for "I do not index this project", so this cannot say "ok".
  const z = cfg.zxingCpp;
  try {
    const ids = await osvIds(fetchFn, { commit: z.commit }, wait);
    if (ids.length) say('ADVISORY', `zxing-cpp ${z.tag}: ${ids.join(', ')}`, true);
    else say('unknown', `zxing-cpp ${z.tag}: OSV lists none, but it may not index this project; NOT covered by this check`);
  } catch (e) { say('FAILED', `zxing-cpp ${z.tag} (OSV): ${e.message}`, true); }
  // The check that can fire: GitHub's published advisories on the zxing-cpp repo, against the count seen when pinned.
  try {
    const adv = await getJson(fetchFn, `https://api.github.com/repos/${z.repo}/security-advisories`, null, wait);
    if (!Array.isArray(adv)) throw new Error('reply is not a list');
    if (adv.length > z.knownAdvisories) say('ADVISORY', `${z.repo} has ${adv.length} published advisories, ${z.knownAdvisories} were known when ${z.tag} was pinned: read them`, true);
    else say('ok', `${z.repo}: ${adv.length} published advisories (${z.knownAdvisories} known)`);
  } catch (e) { say('FAILED', `${z.repo} advisories: ${e.message}`, true); }

  try {
    const rel = await getJson(fetchFn, `https://endoflife.date/api/nodejs/${cfg.node.major}.json`, null, wait);
    const days = daysToEol(rel, now);
    if (days < cfg.node.warnDaysBeforeEol) say('EOL', `Node ${cfg.node.major} ends ${rel.eol} (${days} days)`, true);
    else say('ok', `Node ${cfg.node.major} supported until ${rel.eol} (${days} days)`);
  } catch (e) { say('FAILED', `Node end of life: ${e.message}`, true); }

  return { bad, lines };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const cfg = JSON.parse(await readFile(new URL('.github/vendored.json', ROOT), 'utf8'));
  // GitHub's API allows few unauthenticated requests from shared runners, so send the token when there is one.
  const fetchFn = (url, init = {}) => process.env.GH_TOKEN && url.startsWith('https://api.github.com/')
    ? fetch(url, { ...init, headers: { ...init.headers, authorization: `Bearer ${process.env.GH_TOKEN}` } })
    : fetch(url, init);
  const { bad, lines } = await run({ cfg, fetchFn, readVendored: (f) => readFile(new URL(f, ROOT)) });
  console.log(lines.join('\n'));
  process.exit(bad ? 1 : 0);
}
