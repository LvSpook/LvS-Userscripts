// Regenerates steam-delisted-index.json from steam-tracker's removed-apps
// API. Run locally (`node scripts/build-delisted-index.mjs`) or by the
// "Refresh delisted index" GitHub Action (which commits any change).
//
// Keeps only games/software in the removed categories the userscript
// shows (Purchase disabled, Delisted, Delisted software, F2P
// unavailable) — banned/unreleased/test/video rows are dropped, same
// as the browser-side filter did before v1.3.0. Output is the slim
// [appid, name, kind] triple format the script parses:
//   'p' = Purchase disabled (store page still up)
//   'd' = Delisted / Delisted software (no store page; hub link)
//   'o' = other kept category (F2P unavailable)

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const API_URL = 'https://steam-tracker.com/api/?action=GetAppList';
const KEEP_CATEGORIES = new Set(['Purchase disabled', 'Delisted', 'Delisted software', 'F2P (unavailable)']);
const KEEP_TYPES = new Set(['game', 'software']);
const kindOf = (category) =>
  category === 'Purchase disabled' ? 'p'
  : category === 'Delisted' || category === 'Delisted software' ? 'd'
  : 'o';

const res = await fetch(API_URL);
if (!res.ok) throw new Error(`tracker API HTTP ${res.status}`);
const json = await res.json();
const list = Array.isArray(json?.removed_apps) ? json.removed_apps : [];

const seen = new Set();
const out = [];
for (const r of list) {
  if (!r || !r.appid || !r.name) continue;
  const category = String(r.category || '');
  if (!KEEP_CATEGORIES.has(category)) continue;
  if (!KEEP_TYPES.has(String(r.type || '').toLowerCase())) continue;
  const id = String(r.appid);
  if (seen.has(id)) continue;
  seen.add(id);
  out.push([id, String(r.name), kindOf(category)]);
}
out.sort((a, b) => a[1].localeCompare(b[1]));

if (!out.length) throw new Error('empty index — refusing to write');

const here = dirname(fileURLToPath(import.meta.url));
const dest = join(here, '..', 'steam-delisted-index.json');
const text = JSON.stringify(out);
writeFileSync(dest, text);
console.log(`wrote ${out.length} entries (${text.length} bytes) to ${dest}`);
