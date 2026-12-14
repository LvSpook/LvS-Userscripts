// ==UserScript==
// @name         Steam Delisted Search
// @namespace    https://github.com/LvSpook
// @version      1.0.7
// @description  Makes delisted Steam games findable again: matching delisted titles appear in search results, styled like normal results with a "Delisted" tag, linking to their real store page.
// @author       Luke V
// @license      MIT
// @downloadURL  https://raw.githubusercontent.com/LvSpook/LvS-Userscripts/main/steam-delisted-search.user.js
// @updateURL    https://raw.githubusercontent.com/LvSpook/LvS-Userscripts/main/steam-delisted-search.user.js
// @match        https://store.steampowered.com/search*
// @match        https://store.steampowered.com/search/*
// @connect      github.com
// @connect      release-assets.githubusercontent.com
// @connect      store.steampowered.com
// @grant        GM_addStyle
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @run-at       document-idle
// @noframes
// ==/UserScript==

(function () {
  'use strict';

  /* ------------------------------------------------------------------ */
  /* Config                                                              */
  /* ------------------------------------------------------------------ */

  // Daily-refreshed list of apps Steam no longer lists, published by the
  // KevinBatdorf/steam-api project as a GitHub release asset
  // (appid,name,last_listed). Steam's own app list drops delisted apps,
  // and SteamDB has no public API, so this external index is the source
  // of truth for "which appids are delisted" — Steam itself is only
  // asked about the handful of candidates that match a search.
  // The asset lives behind GitHub's 302 redirect to
  // release-assets.githubusercontent.com; both hosts are allowlisted
  // below (v1.0.0 forgot the redirect target, so the download was
  // refused outright — that's why nothing appeared). jsDelivr was
  // tried first for v1.0.1 but it only mirrors tracked repo files,
  // not release assets, so it 404s on this dataset.
  const DATA_URL = 'https://github.com/KevinBatdorf/steam-api/releases/download/data/delisted.csv.gz';
  // Sister dataset: every app the seed has ever seen, with first/last
  // listed stamps. Merged in since v1.0.5 to close gaps like F1® 22
  // (appid 1692250), which is in games.csv.gz history but missing
  // from delisted.csv.gz. Only stale games-history rows are kept, so
  // the merged index stays roughly the size of the delisted list.
  const GAMES_URL = 'https://github.com/KevinBatdorf/steam-api/releases/download/data/games.csv.gz';
  const INDEX_CACHE_KEY = 'sds_delisted_index_v7'; // v7: merged index + source flag ('d' delisted / 'g' games-history only)
  const INDEX_TTL_MS = 24 * 60 * 60 * 1000;
  const MAX_RESULTS = 10; // delisted rows appended per search
  const CANDIDATE_CAP = 24; // title-matched candidates checked per search (batched; stops early once MAX_RESULTS valid games are found)
  // DLC/soundtrack/video are skipped by name suffix before any fetch,
  // and by appdetails type afterwards (see run()).
  const KEEP_TYPES = new Set(['game', 'software']); // skip DLC/soundtracks/videos

  // Injected elements (heading + rows) all carry one of these classes,
  // so repeat runs (pagination, filter changes) replace rather than
  // duplicate. v1.0.2's cleanup only matched the heading class and
  // left the rows behind — every re-render stacked another copy.
  const SECTION_CLASS = 'sds-delisted-section';
  const ROW_CLASS = 'sds-delisted-row';
  const HEADING_ID = 'sds-delisted-heading';

  /* ------------------------------------------------------------------ */
  /* Helpers                                                             */
  /* ------------------------------------------------------------------ */

  const $ = (s, r = document) => r.querySelector(s);

  function normalizeTitle(s) {
    return String(s || '')
      .toLowerCase()
      .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
      .replace(/&/g, ' and ')
      .replace(/[^a-z0-9]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  // "Forza Horizon 4" -> search tokens. Steam search is loose ("forza
  // horizon" finds FH4); we mirror that: a candidate matches when every
  // query token appears in its title, OR the full normalized query is
  // contained in the title. Single-token queries require the token to
  // be a whole word (or the start of the title) so "car" doesn't match
  // every "Carnival..." in the list.
  function titleMatches(query, name) {
    const q = normalizeTitle(query);
    const n = normalizeTitle(name);
    if (!q || !n) return false;
    const qTokens = q.split(' ').filter(Boolean);
    const nTokens = new Set(n.split(' ').filter(Boolean));
    if (qTokens.length === 1) {
      // Single token: whole-word match only, and either the title's
      // first word or a distinctive (long-ish) word — otherwise "car"
      // matches inside "Carnival" and every "X" matches every "X2...XX".
      const t = qTokens[0];
      if (!nTokens.has(t)) return false;
      return n.startsWith(t) || t.length >= 5;
    }
    if (n.includes(q)) return true;
    // Multi-token: searching "forza horizon" should find "Forza Horizon
    // 4" even if word order differs; every token must appear (whole
    // word, or as a substring for short tokens like "4").
    return qTokens.every((t) => nTokens.has(t) || n.includes(t));
  }

  // Rank: exact title first, then titles starting with the query, then
  // shorter names (closer to the query), then most recently delisted.
  function rankMatch(entry, query) {
    const q = normalizeTitle(query);
    const n = normalizeTitle(entry.name);
    if (n === q) return 0;
    if (n.startsWith(q)) return 1;
    if (n.includes(q)) return 2;
    return 3;
  }

  // Title similarity for inline placement: how many of the delisted
  // game's tokens appear in a Steam result's title. Returns the best
  // Steam row (or null when nothing on the page shares a meaningful
  // token), so FH4 slots in next to FH5/FH6 and reads as if it were
  // never delisted. Numbers and single letters (4, 5, 6, X) are
  // excluded from counting — every sequel shares them, so they say
  // nothing about which neighbour a game belongs next to.
  function titleTokens(name) {
    return normalizeTitle(name).split(' ').filter((t) => t.length >= 2 && !/^\d+$/.test(t));
  }

  function bestNeighbour(name, steamRows) {
    const mine = new Set(titleTokens(name));
    if (!mine.size) return null;
    let best = null;
    let bestScore = 0;
    for (const row of steamRows) {
      const theirs = new Set(titleTokens(row.title));
      let shared = 0;
      for (const t of mine) if (theirs.has(t)) shared++;
      // "forza"/"horizon" shared with FH5/FH6 is a strong signal; a
      // single generic word (e.g. "war") is not — require at least 2
      // shared tokens, or every shared token when the title is short.
      const needed = Math.min(2, mine.size);
      if (shared >= needed && shared > bestScore) {
        best = row;
        bestScore = shared;
      }
    }
    return best;
  }

  function fmtDelistedDate(iso) {
    const d = new Date(String(iso || '').slice(0, 10));
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
  }

  function gmGet(url, binary) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: 'GET', url, timeout: 30000, responseType: binary ? 'blob' : undefined,
        onload: (r) => (r.status >= 200 && r.status < 300 ? resolve(binary ? r.response : r.responseText) : reject(new Error('HTTP ' + r.status))),
        onerror: reject, ontimeout: () => reject(new Error('timeout')),
      });
    });
  }

  async function gunzipText(blob) {
    // The asset is a .csv.gz file served as application/octet-stream,
    // so the browser does not auto-decompress it; decode explicitly.
    // DecompressionStream is built into modern Chrome/Edge/Brave; if
    // it is missing (or the payload was somehow already plain), fall
    // back to reading the blob as text.
    try {
      const stream = blob.stream().pipeThrough(new DecompressionStream('gzip'));
      const buf = await new Response(stream).arrayBuffer();
      return new TextDecoder('utf-8').decode(buf);
    } catch {
      return await blob.text();
    }
  }

  /* ------------------------------------------------------------------ */
  /* Delisted index (appid,name,last_listed)                             */
  /* ------------------------------------------------------------------ */

  function parseCsv(text) {
    // The published CSV is simple: appid,name,last_listed with names
    // quoted only when they contain commas. Handle quoted names with
    // embedded commas properly rather than splitting naively.
    const entries = [];
    const lines = String(text || '').split(/\r?\n/);
    for (let i = 1; i < lines.length; i++) { // line 0 is the header
      const line = lines[i];
      if (!line) continue;
      const m = line.match(/^(\d+),([\s\S]*)$/);
      if (!m) continue;
      const appid = m[1];
      let rest = m[2];
      let name = '';
      if (rest.startsWith('"')) {
        // quoted name: read to the closing quote ("" = escaped quote)
        let j = 1, out = '';
        while (j < rest.length) {
          if (rest[j] === '"') {
            if (rest[j + 1] === '"') { out += '"'; j += 2; continue; }
            j++; break;
          }
          out += rest[j++];
        }
        name = out;
        rest = rest.slice(j).replace(/^,/, '');
      } else {
        const cut = rest.lastIndexOf(',');
        name = cut >= 0 ? rest.slice(0, cut) : rest;
        rest = cut >= 0 ? rest.slice(cut + 1) : '';
      }
      entries.push({ appid, name: name.trim(), lastListed: String(rest || '').trim() });
    }
    return entries;
  }

  // games.csv.gz rows: appid,name,first_listed,last_listed — four
  // fields, names may contain commas. Parsed separately from the
  // three-field delisted list so name/lastListed stay clean: reuse
  // parseCsv's quoted-string logic by first isolating the name, then
  // taking the LAST comma-field as last_listed for both shapes.
  function parseGamesCsv(text) {
    const out = [];
    const lines = String(text || "").split(/\r?\n/);
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i];
      if (!line) continue;
      const m = line.match(/^(\d+),([\s\S]*)$/);
      if (!m) continue;
      const appid = m[1];
      let rest = m[2];
      let name = "";
      let tail = "";
      if (rest.startsWith('"')) {
        let j = 1, s = "";
        while (j < rest.length) {
          if (rest[j] === '"') {
            if (rest[j + 1] === '"') { s += '"'; j += 2; continue; }
            j++; break;
          }
          s += rest[j++];
        }
        name = s;
        tail = rest.slice(j).replace(/^,/, "");
      } else {
        // Unquoted: name,first_listed,last_listed — the name may
        // itself contain commas, so split from the right: last field
        // is last_listed, second-to-last is first_listed.
        const parts = rest.split(",");
        if (parts.length < 3) continue;
        tail = parts[parts.length - 1];
        name = parts.slice(0, -2).join(",");
      }
      // tail for quoted shape is "first_listed,last_listed".
      const lastListed = String(tail).split(",").pop().trim();
      out.push({ appid, name: name.trim(), lastListed });
    }
    return out;
  }

  async function fetchCsvText(url) {
    const blob = await gmGet(url, true);
    return gunzipText(blob);
  }

  // Merge rule (v1.0.5): the delisted list wins; from games.csv.gz we
  // additionally keep rows whose last_listed is at least 7 days older
  // than the newest last_listed in the file ("stale"). Live games are
  // re-stamped at seed time on every daily run, so they sit exactly
  // at the max timestamp; stale rows lag it (verified: F1® 22 is
  // 378 days behind the max, live F1® 24/25 are at the max, and the
  // stale set is identical for any cutoff from 1–90 days at 75,029
  // rows). Steam's own search filtering in run() then drops anything
  // actually live, so a rare false positive shows as a deduplicated
  // visible row rather than a wrong delisted row.
  const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

  function mergeIndexes(delisted, games) {
    const byId = new Map();
    for (const e of delisted) byId.set(e.appid, { ...e, src: 'd' });
    // Newest last_listed across games history = the current seed stamp.
    let maxMs = 0;
    for (const e of games) {
      const t = Date.parse(String(e.lastListed).replace(' ', 'T'));
      if (!Number.isNaN(t) && t > maxMs) maxMs = t;
    }
    if (!maxMs) return delisted;
    const cutoff = maxMs - SEVEN_DAYS_MS;
    for (const e of games) {
      if (byId.has(e.appid)) continue;
      const t = Date.parse(String(e.lastListed).replace(' ', 'T'));
      if (Number.isNaN(t)) continue;
      if (t < cutoff) byId.set(e.appid, { ...e, src: 'g' });
    }
    return [...byId.values()];
  }

  // Compact cache payload: [appid, name, lastListed] triples. The
  // merged index is ~100k rows; storing full objects in GM storage
  // balloons to several MB, so persist arrays instead and rebuild
  // objects on read.
  function packEntries(entries) {
    return entries.map((e) => [e.appid, e.name, e.lastListed, e.src || 'd']);
  }
  function unpackEntries(packed) {
    if (!Array.isArray(packed)) return [];
    return packed.map((r) => (Array.isArray(r)
      ? { appid: r[0], name: r[1], lastListed: r[2], src: r[3] || 'd' }
      : r));
  }

  // In-memory index promise: parsed once per page load and reused by
  // every run. The merged index is ~100k rows; re-parsing (or
  // re-normalizing titles inside sort comparators) on every Steam
  // re-render was the main-thread hitch behind v1.0.7's perf fix.
  let indexPromise = null;

  async function loadIndex() {
    if (indexPromise) return indexPromise;
    indexPromise = loadIndexOnce();
    return indexPromise;
  }

  async function loadIndexOnce() {
    let raw = null;
    try {
      const cached = JSON.parse(GM_getValue(INDEX_CACHE_KEY, '') || 'null');
      if (cached && Array.isArray(cached.entries) && Date.now() - cached.ts < INDEX_TTL_MS) {
        raw = unpackEntries(cached.entries);
      }
    } catch { /* stale cache shape — refetch */ }
    if (raw) return prepareIndex(raw);

    // Fetch both datasets; games is best-effort (a games failure just
    // means delisted-only, the pre-v1.0.5 behaviour).
    const [delistedText, gamesText] = await Promise.all([
      fetchCsvText(DATA_URL),
      fetchCsvText(GAMES_URL).catch(() => ''),
    ]);
    const delisted = parseCsv(delistedText);
    if (!delisted.length) throw new Error('empty delisted index');
    const games = gamesText ? parseGamesCsv(gamesText) : [];
    const entries = games.length ? mergeIndexes(delisted, games) : delisted;
    try { GM_setValue(INDEX_CACHE_KEY, JSON.stringify({ ts: Date.now(), entries: packEntries(entries) })); } catch { /* private mode / quota — non-fatal */ }
    return prepareIndex(entries);
  }

  // Precompute search keys once per load: normalized title + token
  // set. run()'s filter/sort previously called normalizeTitle (six
  // regex passes) inside the sort comparator — O(n log n × regex)
  // over ~100k rows on every Steam re-render, which is what made
  // searches hitch and freeze. With keys precomputed the whole
  // filter+sort is early-exit string checks.
  function prepareIndex(entries) {
    for (const e of entries) {
      e._norm = normalizeTitle(e.name);
      e._toks = new Set(e._norm.split(' ').filter(Boolean));
    }
    return entries;
  }

  function titleMatchesPrepared(qNorm, qTokens, entry) {
    const n = entry._norm;
    if (!n) return false;
    if (qTokens.length === 1) {
      const t = qTokens[0];
      if (!entry._toks.has(t)) return false;
      return n.startsWith(t) || t.length >= 5;
    }
    if (n.includes(qNorm)) return true;
    return qTokens.every((t) => entry._toks.has(t) || n.includes(t));
  }

  function rankPrepared(qNorm, entry) {
    const n = entry._norm;
    if (n === qNorm) return 0;
    if (n.startsWith(qNorm)) return 1;
    if (n.includes(qNorm)) return 2;
    return 3;
  }

  /* ------------------------------------------------------------------ */
  /* Steam appdetails (only for the few matching candidates)             */
  /* ------------------------------------------------------------------ */

  // Per-session memo of appdetails results (including failures as
  // null), so filter/pagination re-renders don't re-fetch the same
  // candidates every time Steam re-renders the list. This is the
  // main speed win after the first search of a session.
  const detailsCache = new Map();

  async function fetchAppDetails(appids) {
    // appdetails still answers for many delisted apps (FH4 returns full
    // data), but it is one request per appid — Steam rejects batched
    // multi-appid calls with HTTP 400 (verified), so the only levers
    // are a concurrency cap, caching, and checking fewer candidates.
    // Full data (no filters=basic) is needed for release date and
    // platforms; the dataset-fallback row covers entries for which
    // appdetails returns success:false (see run()).
    const out = {};
    let next = 0;
    async function worker() {
      while (next < appids.length) {
        const id = String(appids[next++]);
        if (detailsCache.has(id)) {
          const cached = detailsCache.get(id);
          if (cached) out[id] = cached;
          continue;
        }
        let data = null;
        try {
          const url = 'https://store.steampowered.com/api/appdetails?appids=' + encodeURIComponent(id)
            + '&cc=' + encodeURIComponent(storeCountry()) + '&l=english';
          const json = JSON.parse(await gmGet(url));
          const row = json && json[id];
          if (row && row.success && row.data) data = row.data;
        } catch { /* treated as a miss — dataset fallback may still apply */ }
        detailsCache.set(id, data);
        if (data) out[id] = data;
      }
    }
    await Promise.all(Array.from({ length: Math.min(6, appids.length) }, worker));
    return out;
  }

  function storeCountry() {
    // Steam puts the store country in a cookie (e.g. "US"); reuse it so
    // prices/availability behave, defaulting to US like the rest of the
    // store defaults for logged-out visitors.
    const m = document.cookie.match(/(?:^|;\s*)steamCountry=([^;]+)/);
    return m ? decodeURIComponent(m[1].split('%')[0]) : 'US';
  }

  function storeSlug(name) {
    // CSS id-safe-ish slug for the store URL path segment; Steam treats
    // the slug as cosmetic and redirects by appid, so "Game" is fine,
    // but a real slug keeps links looking native.
    return String(name || 'Game').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'Game';
  }

  /* ------------------------------------------------------------------ */
  /* Row building — mirrors a native search_result_row                   */
  /* ------------------------------------------------------------------ */

  function buildRow(entry, data) {
    const appid = entry.appid;
    const a = document.createElement('a');
    // Deliberately NOT Steam's search_result_row class: Steam's own
    // rendering code (and our observer below) treats that class as "a
    // real result", so wearing it made our re-renders look like Steam
    // changes and the section wiped itself. Visual parity comes from
    // cloned selectors in STYLES instead.
    a.className = ROW_CLASS + ' ds_collapse_flag';
    a.dataset.dsAppid = appid; // dataset name: data-ds-appid (so sibling scripts still see it)
    a.dataset.sdsDelisted = '1';
    a.setAttribute('data-ds-appid', appid);
    a.href = `https://store.steampowered.com/app/${appid}/${storeSlug(data.name || entry.name)}/`;
    a.setAttribute('data-search-page', '1');
    a.setAttribute('data-gpnav', 'item');

    const capsule = document.createElement('div');
    capsule.className = 'search_capsule';
    const img = document.createElement('img');
    // Steam's own CDN pattern: still resolves for delisted apps.
    img.src = data.capsule_image
      || `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${appid}/capsule_231x87.jpg`;
    img.alt = '';
    capsule.appendChild(img);
    a.appendChild(capsule);

    // Structure mirrors Steam's .responsive_search_name_combined grid:
    //   "title title title price"
    //   "platforms release reviews price"
    // (store.css/search.css). We fill title/platforms/release like a
    // real result and put the delisted note in the price slot, so the
    // row reads identically apart from that one amber label.
    const combined = document.createElement('div');
    combined.className = 'responsive_search_name_combined';

    const nameBox = document.createElement('div');
    nameBox.className = 'search_name ellipsis';
    const title = document.createElement('span');
    title.className = 'title';
    title.textContent = data.name || entry.name;
    nameBox.appendChild(title);
    combined.appendChild(nameBox);

    const platforms = document.createElement('div');
    platforms.className = 'search_platforms';
    const p = (data.platforms || {});
    const mkPlat = (cls) => { const s = document.createElement('span'); s.className = 'platform_img ' + cls; return s; };
    if (p.windows) platforms.appendChild(mkPlat('win'));
    if (p.mac) platforms.appendChild(mkPlat('mac'));
    if (p.linux) platforms.appendChild(mkPlat('linux'));
    combined.appendChild(platforms);

    const released = document.createElement('div');
    released.className = 'search_released responsive_secondrow';
    released.textContent = (data.release_date && data.release_date.date) || '';
    combined.appendChild(released);

    const reviews = document.createElement('div');
    reviews.className = 'search_reviewscore responsive_secondrow';
    combined.appendChild(reviews); // empty: delisted apps have no current review summary to show honestly

    const price = document.createElement('div');
    price.className = 'search_price_discount_combined responsive_secondrow sds-price-slot';
    const delisted = document.createElement('span');
    delisted.className = 'sds-delisted-note';
    const when = fmtDelistedDate(entry.lastListed);
    delisted.textContent = when ? `Delisted · since ${when}` : 'Delisted';
    price.appendChild(delisted);
    combined.appendChild(price);

    a.appendChild(combined);
    return a;
  }

  /* ------------------------------------------------------------------ */
  /* Injection                                                           */
  /* ------------------------------------------------------------------ */

  const STYLES = `
    .sds-delisted-heading {
      margin: 0 0 8px; padding: 6px 10px;
      font-size: 13px; letter-spacing: .04em; text-transform: uppercase;
      color: #c7d5e0; background: rgba(42,71,94,.35);
      border-left: 3px solid #e8a33d;
    }
    .sds-delisted-note {
      font-size: 12px; color: #e8a33d; white-space: nowrap;
    }
    /* Cloned from Steam's own store.css/search.css for
       .search_result_row, re-scoped to our class so the row is
       pixel-identical to a real result apart from the amber tag.
       Key facts copied verbatim: flex row, 10px gap, capsule images
       height-driven (6vw, max 70px), rgba(0,0,0,.2) background with a
       1px transparent border that firms up on hover. */
    .sds-delisted-row, .sds-delisted-row:hover {
      position: relative; background: rgba(0, 0, 0, 0.2);
      display: flex; flex-direction: row; gap: 10px;
      text-decoration: none; color: #c6d4df;
      font-family: "Motiva Sans", Sans-serif; font-weight: 300;
    }
    .sds-delisted-row {
      width: 100%; overflow: hidden; margin-bottom: 5px;
      border: 1px solid rgba(139, 185, 224, 0);
    }
    .sds-delisted-row:hover {
      border: 1px solid rgba(139, 185, 224, 0.2);
      background: rgba(0, 0, 0, 0.4);
    }
    .sds-delisted-row .search_capsule { display: block; }
    .sds-delisted-row .search_capsule img {
      display: block; height: 6vw; max-height: 70px; min-height: 45px; width: auto;
    }
    .sds-delisted-row .search_price_discount_combined {
      width: auto; text-align: right;
    }
  `;

  function clearSection(container) {
    container.querySelectorAll('.' + SECTION_CLASS + ', .' + ROW_CLASS)
      .forEach((el) => el.remove());
  }

  // Monotonic run token: Steam re-renders the results container
  // several times while a search page settles, and each re-render
  // schedules a run. Without this guard two overlapping async runs
  // both pass their checks and both insert — the duplicated F1 rows
  // in v1.0.3. Only the latest run may insert; superseded runs bail
  // out at every await boundary.
  let runToken = 0;
  // Query whose rows are currently rendered (set on successful
  // insert) — a re-render for the same query keeps them instead of
  // wiping and re-checking.
  const lastRendered = { query: null };

  async function run(query) {
    const myToken = ++runToken;
    const stale = () => myToken !== runToken;
    const container = $('#search_resultsRows');
    if (!container) return;
    // Same query re-rendered (Steam settles its list in several
    // passes): if rows for this exact query are already in, a wipe +
    // re-run is pure churn — and cancelling a mid-flight run here is
    // what made "sometimes nothing appears". Keep what's rendered.
    if (query && query === lastRendered.query
      && container.querySelector('.' + ROW_CLASS)) {
      return;
    }
    clearSection(container);
    if (!query) return;

    let entries;
    try {
      entries = await loadIndex();
      if (stale()) return;
    } catch (err) {
      // Visible on purpose: a silent failure here reads as "the script
      // does nothing", which is exactly how a broken allowlist hid for
      // a whole version. The menu command retries with a fresh fetch.
      console.warn('[Steam Delisted Search] index load failed', err);
      const warn = document.createElement('div');
      warn.className = SECTION_CLASS + ' sds-delisted-heading';
      warn.style.borderLeftColor = '#c0392b';
      warn.style.color = '#e8b4b0';
      warn.textContent = `Couldn’t load the delisted list (${err && err.message ? err.message : 'error'}) — use the menu command “Steam Delisted Search: refresh delisted list” to retry.`;
      container.insertBefore(warn, container.firstChild);
      return;
    }

    // Already-visible appids (normal Steam results) must never be
    // duplicated. Our own injected rows also carry data-ds-appid, so
    // exclude them explicitly (they are cleared above, but rows can be
    // mid-flight from a previous run).
    const visible = new Set(
      [...container.querySelectorAll('.search_result_row[data-ds-appid]')]
        .map((el) => el.getAttribute('data-ds-appid')).filter(Boolean),
    );

    // Dedupe by appid first (the dataset has none, but belt-and-braces
    // costs nothing), then drop obvious non-games by name suffix
    // BEFORE any network fetch: most of the old 20-candidate cap was
    // spent appdetail-checking DLC. An optional "Edition"/upgrade tag
    // after a suffix ("F1 23: Champions Upgrade") still counts as DLC.
    const seen = new Set();
    // v1.0.6: the merged games-history adds key/trial/subscription/
    // pack apps (e.g. "F1® 25 Iconic Content Pack", "EA Play Trial
    // Key") whose titles read like DLC. Filter them by name before
    // any fetch, as with DLC.
    const isDlcName = (name) => /\b(dlc|soundtrack|original soundtrack|demo)\b|\b(content|iconic|starter|bumper|celebration|season|team|champions|car|vehicle|cosmetic|weapon|map|expansion|add[- ]?on)\s+(pack|bundle|pass)\b|\bcontent bundle\b|\bupgrade\b|\b(trial key|ea play)\b|\bsubscription\b|\bkey\b(?=\s*$|\s*[-–—])/i.test(String(name || ''));
    // Provenance for the no-data fallback below: only a game from the
    // actual delisted list (src 'd') may use it (F1® 2019). A
    // games-history-only row (src 'g') must return real appdetails
    // data of type game/software — otherwise trials/packs that
    // Steam no longer answers for would render as fake "games" and
    // crowd out the real titles (the v1.0.5 bug).
    const fromDelistedList = (e) => (e.src || 'd') !== 'g';
    // Prepared keys: filter uses precomputed title tokens only —
    // no normalizeTitle regex work per row (the hitch).
    const qNorm = normalizeTitle(query);
    const qTokens = qNorm.split(' ').filter(Boolean);
    const scored = [];
    for (const e of entries) {
      if (!e.appid || visible.has(e.appid) || seen.has(e.appid)) continue;
      seen.add(e.appid);
      if (!titleMatchesPrepared(qNorm, qTokens, e)) continue;
      if (isDlcName(e.name)) continue;
      scored.push({ e, rank: rankPrepared(qNorm, e) });
    }
    scored.sort((x, y) => x.rank - y.rank
      || (String(x.e.name).length - String(y.e.name).length)
      || (((y.e.src || 'd') === 'd' ? 1 : 0) - ((x.e.src || 'd') === 'd' ? 1 : 0))
      || String(y.e.lastListed).localeCompare(String(x.e.lastListed))
      || x.e.name.localeCompare(y.e.name));
    const candidates = scored.slice(0, Math.max(MAX_RESULTS, CANDIDATE_CAP)).map((s) => s.e);

    if (!candidates.length) return;

    // Progressive insertion (v1.0.7): check candidates in batches
    // of 4 and INSERT each batch's valid rows immediately, instead
    // of waiting for every candidate before anything appears — the
    // "very very slow" wait. Stops once MAX_RESULTS valid games are
    // in. A superseded run simply stops inserting further batches;
    // rows already placed by it are cleared by the newer run's
    // clearSection (unless the newer run is the same-query
    // re-render guard above, which keeps them).
    lastRendered.query = null;
    const BATCH = 4;
    let keptTotal = 0;
    for (let i = 0; i < candidates.length && keptTotal < MAX_RESULTS; i += BATCH) {
      if (stale()) return;
      const batch = candidates.slice(i, i + BATCH);
      let details;
      try {
        details = await fetchAppDetails(batch.map((c) => c.appid));
        if (stale()) return;
      } catch (err) {
        console.warn('[Steam Delisted Search] appdetails failed', err);
        return;
      }
      // Keep full appdetails games/software. The dataset fallback
      // (render from the index entry when Steam answers nothing,
      // e.g. F1® 2019) applies ONLY to proven delisted-list entries
      // (src 'd'); a games-history-only entry (src 'g') must return
      // real game/software data, or it would render trials/packs as
      // fake games (the v1.0.5 bug in the screenshot).
      const batchKept = [];
      for (const entry of batch) {
        const data = details[String(entry.appid)];
        if (data && KEEP_TYPES.has(String(data.type || '').toLowerCase())) {
          batchKept.push({ entry, data });
        } else if (!data && fromDelistedList(entry)) {
          batchKept.push({ entry, data: { name: entry.name, type: 'game', platforms: {}, capsule_image: '' } });
        }
        if (keptTotal + batchKept.length >= MAX_RESULTS) break;
      }
      if (batchKept.length) {
        insertRows(container, batchKept);
        keptTotal += batchKept.length;
        lastRendered.query = query;
      }
    }
  }

  // Insert each delisted row inline, right after the Steam result its
  // title is most similar to (FH4 after FH6, before FH5 — as if never
  // delisted). Steam's own ranking is server-side with delisted apps
  // already removed, so this is the closest a client can get: we
  // cannot know the exact slot Steam would have used, but title
  // proximity puts sequels next to sequels, which is what reads
  // natural. Rows with no similar neighbour on the page fall back to
  // a labelled block at the top so they are still found immediately.
  function insertRows(container, kept) {
    const steamRows = [...container.querySelectorAll('.search_result_row:not(.' + ROW_CLASS + ')')]
      .map((el) => ({
        el,
        title: (el.querySelector('.title') ? el.querySelector('.title').textContent : el.textContent || '').trim(),
      }));

    const topFallback = [];
    // Track already-inserted rows per neighbour so multiple delisted
    // games aimed at the same Steam result keep their rank order.
    const insertedAfter = new Map();

    for (const { entry, data } of kept) {
      const row = buildRow(entry, data);
      const neighbour = bestNeighbour(entry.name, steamRows);
      if (!neighbour) {
        topFallback.push(row);
        continue;
      }
      // insertRows is now called per batch (progressive insertion),
      // so rows from earlier batches already sitting after this
      // neighbour must stay before later batches' rows: walk past
      // any of our own rows already placed there.
      let after = insertedAfter.get(neighbour.el) || neighbour.el;
      while (after.nextSibling && after.nextSibling.classList
        && after.nextSibling.classList.contains(ROW_CLASS)
        && after.nextSibling.dataset && after.nextSibling.dataset.sdsDelisted === '1') {
        after = after.nextSibling;
      }
      container.insertBefore(row, after.nextSibling);
      insertedAfter.set(neighbour.el, row);
    }

    if (topFallback.length) {
      const heading = document.createElement('div');
      heading.className = SECTION_CLASS + ' sds-delisted-heading';
      heading.id = HEADING_ID;
      heading.textContent = 'Delisted matches';
      const anchor = container.firstChild;
      container.insertBefore(heading, anchor);
      let ref = heading;
      for (const row of topFallback) {
        container.insertBefore(row, ref.nextSibling);
        ref = row;
      }
    }
  }

  // Steam re-renders #search_resultsRows when the user filters or pages.
  // Re-run (debounced) so the section follows the current query instead
  // of lingering on stale results.
  let timer = null;
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(() => void run(searchTerm()), 250);
  }

  function searchTerm() {
    const p = new URLSearchParams(location.search);
    return (p.get('term') || '').trim();
  }

  function observe() {
    const container = $('#search_resultsRows');
    if (!container) return;
    const obs = new MutationObserver((muts) => {
      // Ignore mutations caused by our own injection, or we'd loop.
      // Our rows/heading carry sds classes and no longer wear Steam's
      // search_result_row class, so this check is reliable now.
      const steamChanged = muts.some((m) =>
        [...m.addedNodes, ...m.removedNodes].some((n) =>
          n.nodeType !== 1 || (n.classList && !n.classList.contains(SECTION_CLASS) && !n.classList.contains(ROW_CLASS))));
      if (steamChanged) schedule();
    });
    obs.observe(container, { childList: true });
  }

  /* ------------------------------------------------------------------ */
  /* Main                                                                */
  /* ------------------------------------------------------------------ */

  if (typeof GM_addStyle === 'function') GM_addStyle(STYLES);

  if (typeof GM_registerMenuCommand === 'function') {
    GM_registerMenuCommand('Steam Delisted Search: refresh delisted list', () => {
      GM_setValue(INDEX_CACHE_KEY, '');
      location.reload();
    });
  }

  const term = searchTerm();
  if (term) {
    // Wait for Steam's own results to land before appending, so the
    // "already visible" check is accurate and we don't fight the
    // loading spinner.
    let tries = 0;
    const iv = setInterval(() => {
      tries++;
      // Count Steam's own rows only — our injected rows no longer carry
      // that class since v1.0.1 (see buildRow).
      const rows = document.querySelectorAll('#search_resultsRows .search_result_row:not(.' + ROW_CLASS + ')').length;
      if (rows > 0 || tries > 20) {
        clearInterval(iv);
        observe();
        void run(term);
      }
    }, 300);
  }

  // SPA-style navigation (filter chips, pagination links) pushes new
  // URLs without a reload — re-run on popstate.
  window.addEventListener('popstate', schedule);
})();