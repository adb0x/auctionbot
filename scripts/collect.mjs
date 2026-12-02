import fs from 'node:fs';
import { decode, normalize, keyOf } from '../src/items.mjs';
import { evaluate, C } from '../src/valuation.mjs';
const S = 'store', API = 'https://api.hypixel.net/v2/skyblock', DAY = 864e5;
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
const bytes = a => typeof a.item_bytes === 'string' ? a.item_bytes : a.item_bytes?.data; // v2 = string
async function parse(a) { try { const it = normalize(await decode(bytes(a))); return it && { ...it, key: keyOf(it) }; } catch { return null; } }

const now = Date.now(), state = load('state.json', { seen: {}, lastUpdated: 0 }), hist = load('history.json', {});
const firstRun = !Object.keys(state.seen).length;

// 1. Record completed BIN sales (the only sales source; ~60s window per call, so history accumulates over time)
let sales = 0;
for (const a of (await get('auctions_ended')).auctions) {
  if (!a.bin) continue;
  const it = await parse(a); if (!it) continue;
  const arr = hist[it.key] ??= [];
  if (!arr.some(s => s.id === a.auction_id)) { arr.push({ id: a.auction_id, t: a.timestamp, p: a.price }); sales++; }
}
// 2. Fetch every page of active auctions
const p0 = await get('auctions?page=0'), pages = [p0];
for (let p = 1; p < p0.totalPages; p += 5)
  pages.push(...await Promise.all(Array.from({ length: Math.min(5, p0.totalPages - p) }, (_, i) => get(`auctions?page=${p + i}`))));
const listings = [], market = new Map();
for (const pg of pages) for (const a of pg.auctions) {
  if (!a.bin || a.claimed || a.end < now) continue;
  const it = await parse(a); if (!it) continue;
  listings.push({ uuid: a.uuid, name: a.item_name, tier: a.tier, category: a.category, price: a.starting_bid, end: a.end, item: it });
  (market.get(it.key) ?? market.set(it.key, []).get(it.key)).push({ uuid: a.uuid, price: a.starting_bid });
}
// 3. Evaluate only listings we haven't analyzed before
const fresh = listings.filter(l => !state.seen[l.uuid]), flips = [];
for (const l of fresh) {
  const k = l.item.key, h = hist[k] ?? [], f = evaluate(l, h, market.get(k), now);
  if (!f) continue;
  flips.push({ ...f, uuid: l.uuid, name: l.name, id: l.item.id, tier: l.tier, category: l.category, end: l.end, attrs: l.item,
    comparables: h.slice(-10).reverse().map(({ t, p }) => ({ t, p })),
    competing: market.get(k).filter(m => m.uuid !== l.uuid).sort((a, b) => a.price - b.price).slice(0, 8) });
}
// 4. Keep earlier flips that are still listed; update seen set
const active = new Set(listings.map(l => l.uuid)), newIds = new Set(flips.map(f => f.uuid));
const kept = (load('flips.json', {}).flips ?? []).filter(f => active.has(f.uuid) && !newIds.has(f.uuid));
for (const l of fresh) state.seen[l.uuid] = l.end;
for (const u in state.seen) if (state.seen[u] < now) delete state.seen[u];
state.lastUpdated = p0.lastUpdated;
for (const k in hist) { hist[k] = hist[k].filter(s => now - s.t < 30 * DAY).slice(-C.keepSales); if (!hist[k].length) delete hist[k]; }
save('state.json', state); save('history.json', hist);
save('flips.json', { generatedAt: now, apiLastUpdated: p0.lastUpdated, staleMinutes: C.staleMinutes, activeBins: listings.length,
  newListings: fresh.length, firstRun, salesRecorded: sales, historyKeys: Object.keys(hist).length,
  flips: [...flips, ...kept].sort((a, b) => b.score - a.score).slice(0, 300) });
console.log(`active=${listings.length} new=${fresh.length} flips=${flips.length} sales+=${sales}`);
