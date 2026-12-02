// NBT decoding + normalization. To teach the engine a new value-relevant attribute, add it to keyOf().
import nbt from 'prismarine-nbt';
import fs from 'node:fs';
const C = JSON.parse(fs.readFileSync(new URL('../config.json', import.meta.url)));

export async function decode(b64) {
  const { parsed } = await nbt.parse(Buffer.from(b64, 'base64')); // handles gzip
  const root = nbt.simplify(parsed);
  return root.i?.[0]?.tag?.ExtraAttributes ?? {};
}
// Exact pet level from exp, using the community NEU pet XP table (verified against known level-100 totals).
const PL = JSON.parse(fs.readFileSync(new URL('./pet_levels.json', import.meta.url)));
export function petLevel(exp, tier) {
  const off = PL.offset[tier] ?? 0; let sum = 0, lvl = 1;
  for (let i = off; i < off + 99; i++) { sum += PL.levels[i]; if (exp >= sum) lvl++; else break; }
  return lvl; // capped at 100 (levels above 100, e.g. Golden Dragon, are not distinguished)
}
const band = l => l >= 100 ? '100' : l === 1 ? '1' : `${Math.floor(l / 10) * 10}s`;

export function normalize(ea, a = {}) {
  if (!ea.id) return null;
  const o = { id: ea.id, stars: ea.upgrade_level ?? ea.dungeon_item_level ?? 0,
    recomb: ea.rarity_upgrades ? 1 : 0, reforge: ea.modifier ?? null, hpb: ea.hot_potato_count ?? 0,
    enchants: ea.enchantments ?? {}, scrolls: [...(ea.ability_scroll ?? [])].sort(), skin: ea.skin ?? null };
  if (ea.id === 'PET') {
    const p = JSON.parse(ea.petInfo || '{}');
    o.id = 'PET_' + p.type; o.pet = { tier: p.tier, held: p.heldItem ?? null, lvl: petLevel(p.exp ?? 0, p.tier) };
  }
  return o;
}
// Comparison key: only attributes that move price. Items with the same key are treated as comparable.
export function keyOf(o) {
  const ench = Object.entries(o.enchants)
    .filter(([k, v]) => k.startsWith('ultimate_') || (C.valuableEnchants[k] && v >= C.valuableEnchants[k]))
    .map(([k, v]) => `${k}${v}`).sort().join(',');
  const hp = o.hpb > 10 ? 'F' : o.hpb > 0 ? 'H' : '0';
  const pet = o.pet ? `${o.pet.tier}/${o.pet.held}/${band(o.pet.lvl)}` : '';
  return [o.id, o.stars, o.recomb, hp, o.scrolls.join('+'), ench, pet, o.skin ?? ''].join('|');
}
