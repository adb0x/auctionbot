// NBT decoding + normalization. To teach the engine a new value-relevant attribute, add it to keyOf().
import nbt from 'prismarine-nbt';
import fs from 'node:fs';
const C = JSON.parse(fs.readFileSync(new URL('../config.json', import.meta.url)));

export async function decode(b64) {
  const { parsed } = await nbt.parse(Buffer.from(b64, 'base64')); // handles gzip
  const root = nbt.simplify(parsed);
  return root.i?.[0]?.tag?.ExtraAttributes ?? {};
}
// Rough exp buckets (NOT exact levels; replace with a real level table later).
const expBucket = e => e < 1e6 ? 0 : e < 5e6 ? 1 : e < 25353230 ? 2 : 3;

export function normalize(ea, a = {}) {
  if (!ea.id) return null;
  const o = { id: ea.id, stars: ea.upgrade_level ?? ea.dungeon_item_level ?? 0,
    recomb: ea.rarity_upgrades ? 1 : 0, reforge: ea.modifier ?? null, hpb: ea.hot_potato_count ?? 0,
    enchants: ea.enchantments ?? {}, scrolls: [...(ea.ability_scroll ?? [])].sort(), skin: ea.skin ?? null };
  if (ea.id === 'PET') {
    const p = JSON.parse(ea.petInfo || '{}');
    o.id = 'PET_' + p.type; o.pet = { tier: p.tier, held: p.heldItem ?? null, lvl: expBucket(p.exp ?? 0) };
  }
  return o;
}
// Comparison key: only attributes that move price. Items with the same key are treated as comparable.
export function keyOf(o) {
  const ench = Object.entries(o.enchants)
    .filter(([k, v]) => k.startsWith('ultimate_') || (C.valuableEnchants[k] && v >= C.valuableEnchants[k]))
    .map(([k, v]) => `${k}${v}`).sort().join(',');
  const hp = o.hpb > 10 ? 'F' : o.hpb > 0 ? 'H' : '0';
  const pet = o.pet ? `${o.pet.tier}/${o.pet.held}/${o.pet.lvl}` : '';
  return [o.id, o.stars, o.recomb, hp, o.scrolls.join('+'), ench, pet, o.skin ?? ''].join('|');
}
