import fs from 'node:fs';
import { execSync } from 'node:child_process';
import { decode, normalize, keyOf } from '../src/items.mjs';
import { evaluate, C } from '../src/valuation.mjs';
const S = 'store', API = 'https://api.hypixel.net/v2/skyblock', DAY = 864e5;
fs.mkdirSync(S, { recursive: true });
const load = (f, d) => { try { return JSON.parse(fs.readFileSync(`${S}/${f}`)); } catch { return d; } };
const save = (f, v) => fs.writeFileSync(`${S}/${f}`, JSON.stringify(v));
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function get(path) {
  for (let i = 1; i <= 4; i++) {
    const r = await fetch(`${API}/${path}`, { headers: { 'User-Agent': 'ah-sniper-prototype' } });
    if (r.ok) { const j = await r.json(); if (j.success) return j; }
    if (r.status !== 429 && r.status < 500) break;
    await sleep(2000 * i);
  }
  throw new Error('API request failed: ' + path);
}
const bytes = a => typeof a.item_bytes === 'string' ? a.item_bytes : a.item_bytes?.data;
async function parse(a) { try { const it = normalize(await decode(bytes(a))); return it && { ...it, key: keyOf(it) }; } catch { return null; } }
const cache = new Map(); // uuid -> decoded listing (or null); avoids re-decoding ~all auctions every cycle

async function cycle() {
  const now = Date.now(), state = load('state.json', { seen: {}, lastUpdated: 0 }), hist = load('history.json', {});
  const firstRun = !Object.keys(state.seen).length;
  let sales = 0;
  for (const a of (await get('auctions_ended')).auctions) {   // record completed BIN sales
    if (!a.bin) continue;
    const it = await parse(a); if (!it) continue;
    const arr = hist[it.key] ??= [];
    if (!arr.some(s => s.id === a.auction_id)) { arr.push({ id: a.auction_id, t: a.timestamp, p: a.price }); sales++; }
  }
  const p0 = await get('auctions?page=0');
  const trim = () => { for (const k in hist) { hist[k] = hist[k].filter(s => now - s.t < 30 * DAY).slice(-C.keepSales); if (!hist[k].length) delete hist[k]; } save('history.json', hist); };
  if (p0.lastUpdated === state.lastUpdated) {                // API snapshot unchanged: just refresh timestamp
    trim(); const f = load('flips.json', null);
    if (f) { f.generatedAt = now; f.salesRecorded = sales; save('flips.json', f); }
    return console.log('snapshot unchanged');
  }
  const pages = [p0];
  for (let p = 1; p < p0.totalPages; p += 5)
    pages.push(...await Promise.all(Array.from({ length: Math.min(5, p0.totalPages - p) }, (_, i) => get(`auctions?page=${p + i}`))));
  const listings = [], market = new Map(), alive = new Set();
  for (const pg of pages) for (const a of pg.auctions) {
    if (!a.bin || a.claimed || a.end < now) continue;
    alive.add(a.uuid);
    if (!cache.has(a.uuid)) {
      const it = await parse(a);
      cache.set(a.uuid, it && { uuid: a.uuid, name: a.item_name, tier: a.tier, category: a.category, price: a.starting_bid, end: a.end, item: it });
    }
    const l = cache.get(a.uuid); if (!l) continue;
    listings.push(l);
    (market.get(l.item.key) ?? market.set(l.item.key, []).get(l.item.key)).push({ uuid: l.uuid, price: l.price });
  }
  for (const u of cache.keys()) if (!alive.has(u)) cache.delete(u);
  const fresh = listings.filter(l => !state.seen[l.uuid]), flips = [];
  for (const l of fresh) {
    const k = l.item.key, h = hist[k] ?? [], f = evaluate(l, h, market.get(k), now);
    if (!f) continue;
    flips.push({ ...f, uuid: l.uuid, name: l.name, id: l.item.id, tier: l.tier, category: l.category, end: l.end, attrs: l.item, group: k,
      comparables: h.slice(-10).reverse().map(({ t, p }) => ({ t, p })),
      competing: market.get(k).filter(m => m.uuid !== l.uuid).sort((a, b) => a.price - b.price).slice(0, 8) });
  }
  const newIds = new Set(flips.map(f => f.uuid));
  const kept = (load('flips.json', {}).flips ?? []).filter(f => alive.has(f.uuid) && !newIds.has(f.uuid));
  for (const l of fresh) state.seen[l.uuid] = l.end;
  for (const u in state.seen) if (state.seen[u] < now) delete state.seen[u];
  state.lastUpdated = p0.lastUpdated;
  trim(); save('state.json', state);
  save('flips.json', { generatedAt: now, apiLastUpdated: p0.lastUpdated, staleMinutes: C.staleMinutes, activeBins: listings.length,
    newListings: fresh.length, firstRun, salesRecorded: sales, historyKeys: Object.keys(hist).length,
    flips: [...flips, ...kept].sort((a, b) => b.score - a.score).slice(0, 300) });
  console.log(`active=${listings.length} new=${fresh.length} flips=${flips.length} sales+=${sales}`);
}
// Publishes store/ to the single-commit `data` branch (the dashboard reads flips.json from there).
function persist() {
  if (!process.env.GITHUB_ACTIONS) return;
  const sh = c => execSync(c, { cwd: S, stdio: 'ignore' });
  try {
    if (!fs.existsSync(`${S}/.git`)) { sh('git init -q -b data'); sh(`git remote add origin "${process.env.REMOTE}"`); }
    sh('git config user.name bot'); sh('git config user.email bot@users.noreply.github.com'); sh('git add -A');
    try { sh('git commit -q --amend -m data'); } catch { sh('git commit -q -m data'); }
    sh('git push -q -f origin HEAD:data');
  } catch (e) { console.error('persist failed:', e.message); }
}
const end = Date.now() + (+process.env.LOOP_MINUTES || 0) * 6e4, every = (+process.env.INTERVAL_SECONDS || 60) * 1e3;
for (;;) {
  const t = Date.now();
  try { await cycle(); persist(); } catch (e) { console.error('cycle failed:', e.message); }
  if (Date.now() + every > end) break;
  await sleep(Math.max(0, every - (Date.now() - t)));
}
