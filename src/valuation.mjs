import fs from 'node:fs';
export const C = JSON.parse(fs.readFileSync(new URL('../config.json', import.meta.url)));
const DAY = 864e5, fmt = x => x >= 1e6 ? (x / 1e6).toFixed(2) + 'M' : Math.round(x).toLocaleString('en-US');
const med = a => { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

// Recency-weighted median after MAD outlier removal. Fewer than 3 usable sales => no valuation.
export function histStats(sales, now) {
  const rows = sales.filter(s => now - s.t < C.windowDays * DAY);
  if (rows.length < 3) return { n: rows.length };
  const m = med(rows.map(r => r.p)), mad = med(rows.map(r => Math.abs(r.p - m))) * 1.4826 || m * 0.03;
  const kept = rows.filter(r => Math.abs(r.p - m) <= 3 * mad);
  const w = kept.map(r => ({ p: r.p, w: 0.5 ** ((now - r.t) / (C.halfLifeDays * DAY)) })).sort((a, b) => a.p - b.p);
  const tot = w.reduce((s, x) => s + x.w, 0); let c = 0, wmed = w[0].p;
  for (const x of w) { c += x.w; if (c >= tot / 2) { wmed = x.p; break; } }
  const mk = med(kept.map(r => r.p)), span = Math.max(1, (now - Math.min(...kept.map(r => r.t))) / DAY);
  return { n: kept.length, outliers: rows.length - kept.length, wmed, median: mk,
    vol: 1.4826 * med(kept.map(r => Math.abs(r.p - mk))) / mk, perDay: kept.length / span };
}
export function fees(resale) {
  const lf = resale < 1e7 ? 0.01 : resale < 1e8 ? 0.02 : 0.025, f = C.fees;
  return resale * lf + f.durationFee + (resale >= f.claimTaxMin ? resale * f.claimTax : 0);
}
function build(method, l, est, cons, h, others, why) {
  const fee = fees(cons), net = cons - l.price - fee, pct = net / l.price;
  if (net < C.minProfit || pct < C.minPct) return null;
  const w = C.confWeights[method], cn = Math.min(1, (h.n || 0) / 20),
    cs = h.vol == null ? 0 : 1 - Math.min(1, h.vol / 0.25), cd = Math.min(1, others.length / 5);
  const conf = w.n * cn + w.s * cs + w.d * cd;
  if (conf < C.minConfidence) return null;
  const W = C.weights, vol = h.vol ?? 0.3, liq = h.perDay ?? 0;
  const score = 100 * (W.profit * Math.min(1, Math.log10(1 + net) / Math.log10(5e7)) + W.pct * Math.min(1, pct / 0.5)
    + W.liquidity * Math.min(1, liq / C.liqTarget) + W.confidence * conf + W.volatility * (1 - Math.min(1, vol / 0.3))
    + W.competition * (1 - Math.min(1, others.length / 20)) + W.capital * (1 - Math.min(1, l.price / C.capitalCap)));
  return { method, price: l.price, estimate: Math.round(est), conservative: Math.round(cons), fees: Math.round(fee),
    net: Math.round(net), pct, volume: +liq.toFixed(2), volatility: h.vol ?? null, confidence: +conf.toFixed(2),
    score: +score.toFixed(1), histMedian: h.median ?? null, nHist: h.n || 0, lowestOther: others[0]?.price ?? null,
    explanation: [...why, `Net = resale ${fmt(cons)} - price ${fmt(l.price)} - fees ${fmt(fee)} = ${fmt(net)}.`,
      `Confidence ${conf.toFixed(2)} from ${h.n || 0} comparable sales, volatility ${h.vol == null ? 'unknown' : (h.vol * 100).toFixed(0) + '%'}, ${others.length} competing BINs.`] };
}
export function evaluate(l, hist, market, now) {
  const others = market.filter(m => m.uuid !== l.uuid).sort((a, b) => a.price - b.price), op = others.map(o => o.price);
  const h = histStats(hist, now), res = [];
  if (op.length >= C.quick.minListings && op[1] <= op[0] * 1.15 && l.price <= op[0] * C.quick.maxRatio)
    res.push(build('quick', l, op[0], op[0] * 0.98, h, others, [
      `Cheapest of ${op.length} comparable BINs is ${fmt(op[0])}; the 2nd cheapest (${fmt(op[1])}) confirms the floor isn't an outlier.`,
      'Conservative resale assumes undercutting the floor by 2%.']));
  if (h.n >= C.value.minSales) {
    const cons = Math.min(h.wmed * (1 - Math.min(h.vol, 0.5)) * 0.97, op.length ? op[0] * 0.98 : Infinity);
    if (l.price <= cons * C.value.maxRatio)
      res.push(build('value', l, h.wmed, cons, h, others, [
        `${h.n} comparable sales in ${C.windowDays}d (${h.outliers} outliers removed); recency-weighted median ${fmt(h.wmed)}.`,
        'Conservative resale = weighted median less volatility, capped just under the cheapest competing BIN.']));
  }
  return res.filter(Boolean).sort((a, b) => b.score - a.score)[0] ?? null;
}
