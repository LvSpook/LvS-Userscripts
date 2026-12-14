// ==UserScript==
// @name         Steam Delisted Search
// @namespace    https://github.com/LvSpook
// @version      1.4.13
// @description  Makes delisted Steam games findable again: matching delisted titles appear in search results, styled like normal results with a "Delisted" tag, linking to their real store page — plus a "Community hub" shortcut for games whose store page is gone. Also appears in the header search dropdown while typing, but only when a delisted match fits the query better than anything Steam suggests.
// @author       LvSpook
// @license      MIT
// @downloadURL  https://raw.githubusercontent.com/LvSpook/LvS-Userscripts/main/steam-delisted-search.user.js
// @updateURL    https://raw.githubusercontent.com/LvSpook/LvS-Userscripts/main/steam-delisted-search.user.js
// @match        https://store.steampowered.com/search*
// @match        https://store.steampowered.com/search/*
// @match        https://store.steampowered.com/*
// @connect      raw.githubusercontent.com
// @connect      steam-tracker.com
// @grant        GM_addStyle
// @grant        GM_xmlhttpRequest
// @grant        GM_registerMenuCommand
// @grant        GM_getValue
// @grant        GM_setValue
// @run-at       document-idle
// @noframes
// ==/UserScript==

(function () {
  'use strict';

  /* ------------------------------------------------------------------ */
  /* Config                                                              */
  /* ------------------------------------------------------------------ */

  // Slim index (since v1.3.0): a pre-filtered, compact copy of
  // steam-tracker's removed-apps data hosted in this repo — one row
  // per game/software in the kept categories only, as
  // [appid, name, kind] triples (kind: 'p' = Purchase disabled,
  // 'd' = Delisted, 'o' = other kept). ~0.3 MB vs ~2.5 MB for the
  // live API dump, parked in browser storage for 6h, so repeat
  // searches need no network at all — near-instant. A daily GitHub
  // Action rebuilds the file from the tracker API and commits any
  // change (scripts/build-delisted-index.mjs), so newly delisted
  // games show up on their own — no manual regeneration needed.
  //
  // Source is still steam-tracker (tracked removed apps for years,
  // so e.g. F1 2018, removed Mar 2022, is in there — the old
  // KevinBatdorf data only started Feb 2024), keeping only Purchase
  // disabled / Delisted / Delisted software / F2P (unavailable)
  // categories and game/software types.
  // Rows render straight from THIS index — no per-candidate
  // verification. Every row also carries a "Community hub" link
  // (see buildRow), and plain "Delisted" rows link to the hub
  // because their store page is gone.
  const INDEX_URL = 'https://raw.githubusercontent.com/LvSpook/LvS-Userscripts/main/steam-delisted-index.json';
  const INDEX_CACHE_KEY = 'sds_index_cache_v1';
  const INDEX_TTL_MS = 6 * 60 * 60 * 1000; // index rebuilt daily in-repo; menu command forces a refresh sooner
  // No result cap: every match for the search renders (a search for
  // "f1" alone matches 16 delisted games). All checks are local, so
  // showing all of them costs nothing extra.

  // The slim index only contains games/software in the kept
  // categories (Purchase disabled, Delisted, Delisted software,
  // F2P (unavailable)) — filtering happened when it was generated,
  // so banned/unreleased/test/video rows never reach the matcher.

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

  function gmGet(url, binary) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: 'GET', url, timeout: 30000, responseType: binary ? 'blob' : undefined,
        onload: (r) => (r.status >= 200 && r.status < 300 ? resolve(binary ? r.response : r.responseText) : reject(new Error('HTTP ' + r.status))),
        onerror: reject, ontimeout: () => reject(new Error('timeout')),
      });
    });
  }

  /* ------------------------------------------------------------------ */
  /* Delisted index (slim JSON: [[appid, name, kind], …])                */
  /* ------------------------------------------------------------------ */

  // Kind codes: 'p' = Purchase disabled (store page still up),
  // 'd' = Delisted / Delisted software (no store page; hub link),
  // 'o' = other kept category (F2P unavailable).
  function parseSlimJson(text) {
    const arr = JSON.parse(text);
    if (!Array.isArray(arr)) throw new Error('bad index shape');
    const kindCat = { p: 'Purchase disabled', d: 'Delisted', o: 'Other' };
    const entries = [];
    for (const r of arr) {
      if (!Array.isArray(r) || !r[0] || !r[1]) continue;
      entries.push({ appid: String(r[0]), name: String(r[1]), category: kindCat[r[2]] || 'Other' });
    }
    return entries;
  }

  // In-memory index promise: fetched + parsed once per page load and
  // reused by every run. Re-parsing (or re-normalizing titles inside
  // sort comparators) on every Steam re-render was the main-thread
  // hitch behind v1.0.7's perf fix.
  let indexPromise = null;

  async function loadIndex() {
    if (indexPromise) return indexPromise;
    indexPromise = loadIndexOnce();
    return indexPromise;
  }

  async function loadIndexOnce() {
    // Browser cache first (6h): repeat searches need no network.
    // A corrupt/expired entry just falls through to a fresh fetch.
    try {
      const cached = typeof GM_getValue === 'function' ? GM_getValue(INDEX_CACHE_KEY, null) : null;
      if (cached && cached.text && Date.now() - (cached.at || 0) < INDEX_TTL_MS) {
        const entries = parseSlimJson(cached.text);
        if (entries.length) return prepareIndex(entries);
      }
    } catch (e) { /* fall through to network */ }
    const text = await gmGet(INDEX_URL);
    const entries = parseSlimJson(text);
    if (!entries.length) throw new Error('empty delisted index');
    try {
      if (typeof GM_setValue === 'function') GM_setValue(INDEX_CACHE_KEY, { text, at: Date.now() });
    } catch (e) { /* storage unavailable: still render from memory */ }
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

  // Renders from the index entry alone (appid + name) — no Steam
  // lookups. The capsule URL is Steam's CDN pattern, which still
  // resolves for most delisted apps; platform/release slots stay
  // empty because the tracker API carries no such fields.
  function buildRow(entry) {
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
    // "Delisted" = no store page any more: link the hub (it usually
    // still exists and the build stays installable). "Purchase
    // disabled" and everything else kept: the store page is still up.
    const isDelistedNoPage = entry.category === 'Delisted' || entry.category === 'Delisted software';
    a.href = isDelistedNoPage
      ? `https://steamcommunity.com/app/${appid}/`
      : `https://store.steampowered.com/app/${appid}/${storeSlug(entry.name)}/`;
    a.setAttribute('data-search-page', '1');
    a.setAttribute('data-gpnav', 'item');

    const capsule = document.createElement('div');
    capsule.className = 'search_capsule';
    const img = document.createElement('img');
    // Steam's own CDN pattern: still resolves for delisted apps.
    img.src = `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${appid}/capsule_231x87.jpg`;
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
    title.textContent = entry.name;
    nameBox.appendChild(title);
    combined.appendChild(nameBox);

    const platforms = document.createElement('div');
    platforms.className = 'search_platforms';
    combined.appendChild(platforms); // empty: the tracker API has no platform data

    const released = document.createElement('div');
    released.className = 'search_released responsive_secondrow';
    combined.appendChild(released); // empty: the tracker API has no release date

    const reviews = document.createElement('div');
    reviews.className = 'search_reviewscore responsive_secondrow';
    combined.appendChild(reviews); // empty: delisted apps have no current review summary to show honestly

    const price = document.createElement('div');
    price.className = 'search_price_discount_combined responsive_secondrow sds-price-slot';
    const delisted = document.createElement('span');
    delisted.className = 'sds-delisted-note';
    // Mirror the tracker category: "Purchase disabled" games still
    // have a store page; plain "Delisted" ones don't (row links hub).
    delisted.textContent = entry.category === 'Purchase disabled' ? 'Purchase disabled' : 'Delisted'; // tracker API carries no delist date
    price.appendChild(delisted);

    // "Community hub" shortcut: handy for every row (and the only
    // working link for Purchase-disabled games whose store page is
    // up but the hub is the useful page) — steamcommunity.com/app/
    // <appid>. A nested <a> inside
    // the row's own <a> is invalid HTML and browsers break it apart,
    // so this is a span acting as a link — clicks are stopped from
    // bubbling into the row link and the hub is opened explicitly.
    // Middle-click (auxclick, button 1) opens a new tab; a plain
    // click opens in a new tab too rather than navigating away from
    // the search you're browsing.
    const hub = document.createElement('span');
    hub.className = 'sds-hub-link';
    hub.setAttribute('role', 'link');
    hub.tabIndex = 0;
    hub.dataset.hubAppid = appid;
    hub.title = `Open the Steam Community hub for app ${appid}`;
    hub.textContent = 'Community hub';
    price.appendChild(hub);
    combined.appendChild(price);

    a.appendChild(combined);

    // Hub-link behaviour (delegated handlers are OUTSIDE the row:
    // Steam's own click handling on search rows expects the row <a>,
    // so these listeners live on the span itself, not a parent).
    const openHub = (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      // Plain click and ctrl/cmd+click both open a new tab; don't
      // navigate this search away. Middle-click arrives via
      // 'auxclick' below (a 'click' for button 1 isn't reliable).
      window.open(`https://steamcommunity.com/app/${appid}`, '_blank', 'noopener');
    };
    hub.addEventListener('click', openHub);
    hub.addEventListener('auxclick', (ev) => {
      if (ev.button === 1) openHub(ev); // middle button
    });
    hub.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') openHub(ev);
    });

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
    .sds-hub-link {
      display: block; margin-top: 2px;
      font-size: 12px; color: #d6e2ee; white-space: nowrap;
      text-decoration: underline; text-underline-offset: 2px;
      cursor: pointer;
    }
    .sds-hub-link:hover, .sds-hub-link:focus-visible {
      color: #ffffff; text-decoration: underline;
      outline: 1px solid rgba(139,185,224,.5); outline-offset: 2px;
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
      /* v1.4.11: inset from the right edge like Steam's price text —
         without this our tag + hub link sit flush against the edge. */
      padding-right: 8px; box-sizing: border-box;
    }
    /* Phase 2: header-search dropdown section. Steam's suggestion rows
       are a.match (flex row: img + name + price); ours mirror that shape
       with the existing amber "Delisted" note in the price slot. */
    .sds-dropdown-heading {
      padding: 6px 10px 4px; font-size: 11px; letter-spacing: .08em;
      text-transform: uppercase; color: #8f98a3;
      border-top: 1px solid rgba(0,0,0,.35);
    }
    .sds-dropdown-row:not(.sds-dd-panel-row), .sds-dropdown-row:not(.sds-dd-panel-row):hover {
      display: flex; flex-direction: row; align-items: center; gap: 8px;
      padding: 4px 10px; text-decoration: none; color: #c7d5e0;
      font-family: "Motiva Sans", Sans-serif; font-size: 13px;
    }
    .sds-dropdown-row:not(.sds-dd-panel-row):hover { background: rgba(0,0,0,.4); }
    .sds-dropdown-row:not(.sds-dd-panel-row) .sds-dd-img { flex: 0 0 auto; width: 120px; height: 45px; object-fit: cover; display: block; }
    .sds-dropdown-row:not(.sds-dd-panel-row) .sds-dd-name { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .sds-dropdown-row:not(.sds-dd-panel-row) .sds-dd-note { flex: 0 0 auto; font-size: 12px; color: #e8a33d; white-space: nowrap; }
    /* Current React panel rows (v1.4.5/v1.4.6): rows are clones of
       Steam's own, so Steam's stylesheet sizes them. Our rules here
       must only tag them for cleanup, never re-layout them: no width,
       padding, background or display overrides (v1.4.4's width:100% +
       padding:0 stretched clones across the whole panel). */
    .sds-dropdown-row.sds-dd-panel-row .sds-dd-note {
      color: #e8a33d;
    }
    .sds-dropdown-text {
      display: flex; flex-direction: column; justify-content: center;
      flex: 1 1 auto; min-width: 0; padding: 4px 0;
    }
    /* v1.4.12: hand-built rows for the no-Steam-results panel. Mirror
       Steam's current suggestion rows (capsule left, name over the
       amber tag) since there is no Steam row to clone. */
    .sds-dropdown-row.sds-dd-panel-plain {
      display: flex; flex-direction: row; align-items: center; gap: 10px;
      padding: 4px 10px; text-decoration: none; color: #c7d5e0;
      font-family: "Motiva Sans", Sans-serif; font-size: 13px;
      box-sizing: border-box; width: 100%;
    }
    .sds-dropdown-row.sds-dd-panel-plain:hover { background: rgba(0,0,0,.4); }
    .sds-dropdown-row.sds-dd-panel-plain .sds-dd-img { flex: 0 0 auto; width: 120px; height: 45px; object-fit: cover; display: block; }
    .sds-dropdown-row.sds-dd-panel-plain .sds-dd-text { display: flex; flex-direction: column; justify-content: center; flex: 1 1 auto; min-width: 0; }
    .sds-dropdown-row.sds-dd-panel-plain .sds-dd-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .sds-dropdown-row.sds-dd-panel-plain .sds-dd-note { flex: 0 0 auto; margin-left: auto; font-size: 12px; color: #e8a33d; white-space: nowrap; }
    .sds-dropdown-heading.sds-dd-panel-heading {
      border-top: none; margin-top: 4px; padding: 6px 10px 8px; color: #c7d5e0;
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

    // Dedupe by appid first (the API has none per row, but belt-and-
    // braces costs nothing), then drop obvious non-games by name
    // pattern, entirely locally: key/trial/subscription/pack apps
    // (e.g. "F1® 25 Iconic Content Pack", "EA Play Trial Key") read
    // like DLC and would otherwise crowd out the real titles.
    const seen = new Set();
    const isDlcName = (name) => /\b(dlc|soundtrack|original soundtrack|demo)\b|\b(content|iconic|starter|bumper|celebration|season|team|champions|car|vehicle|cosmetic|weapon|map|expansion|add[- ]?on)\s+(pack|bundle|pass)\b|\bcontent bundle\b|\bupgrade\b|\b(trial key|ea play)\b|\bsubscription\b|\bkey\b(?=\s*$|\s*[-–—])/i.test(String(name || ''));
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
      || x.e.name.localeCompare(y.e.name));
    const candidates = scored.map((s) => s.e);

    if (!candidates.length) return;

    // All filtering already happened locally (index categories/types
    // + name pattern above), so render the top matches immediately —
    // no per-candidate network work left to batch progressively.
    if (stale()) return;
    lastRendered.query = null;
    insertRows(container, candidates.map((entry) => ({ entry })));
    lastRendered.query = query;
  }

  // Two top sections (since v1.3.2, split by category): rows render
  // as soon as the (cached) index is ready, before Steam's own
  // results have necessarily landed — so there is no neighbour to
  // slot next to. All matches go in labelled blocks at the top of
  // the results container: "Purchase disabled" first (store page
  // still up), then "Delisted" (no store page; rows link the hub),
  // each in rank order. Other kept categories (F2P unavailable)
  // ride with Delisted. A group with no matches gets no heading.
  // A trailing "On Steam" heading (since v1.3.4) marks where our
  // blocks end and Steam's own live results begin, so the seam is
  // obvious instead of our last row bleeding into Steam's list.
  function insertRows(container, kept) {
    const groups = [
      { label: 'Purchase disabled', rows: [] },
      { label: 'Delisted', rows: [] },
    ];
    for (const { entry } of kept) {
      const group = entry.category === 'Purchase disabled' ? groups[0] : groups[1];
      group.rows.push(buildRow(entry));
    }
    let ref = container.firstChild;
    for (const group of groups) {
      if (!group.rows.length) continue;
      const heading = document.createElement('div');
      heading.className = SECTION_CLASS + ' sds-delisted-heading';
      if (group === groups[0]) heading.id = HEADING_ID;
      heading.textContent = group.label;
      container.insertBefore(heading, ref);
      ref = heading.nextSibling;
      for (const row of group.rows) {
        container.insertBefore(row, ref);
        ref = row.nextSibling;
      }
    }
    // Seam heading before Steam's own results (see comment above).
    const seam = document.createElement('div');
    seam.className = SECTION_CLASS + ' sds-delisted-heading sds-steam-heading';
    seam.textContent = 'On Steam';
    container.insertBefore(seam, ref);
  }

  // Steam re-renders #search_resultsRows when the user filters or pages.
  // Re-run (debounced) so the section follows the current query instead
  // of lingering on stale results.
  let timer = null;
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(() => void run(searchTerm()), 50);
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
  /* Header search dropdown (phase 2)                                    */
  /* ------------------------------------------------------------------ */

  // Runs on every store page (the header search box is global). The
  // Delisted section appears ONLY when our best local match beats
  // Steam's best suggestion under the same ranking used on the results
  // page (rank, then shorter name). Steam's dropdown rows are
  // a.match[data-ds-appid] with a .match_name title inside
  // #search_suggestion_contents; suggestions re-render per keystroke,
  // so a MutationObserver re-runs us — debounced, own mutations ignored.
  const DROPDOWN_CLASS = 'sds-dropdown-section';
  const DROPDOWN_ROW_CLASS = 'sds-dropdown-row';
  const MAX_DROPDOWN_ROWS = 5;
  // v1.4.12: signature of the rows we last rendered (query + appids).
  // A re-run that would produce the same rows must be a no-op — wiping
  // and re-inserting on every observer ping recreated the row under
  // the cursor, flashing it on hover and breaking clicks mid-press.
  let ddRenderedSig = null;
  let ddTimer = null;
  let ddToken = 0;

  function rankOfName(qNorm, name) {
    const n = normalizeTitle(name);
    if (!n || !qNorm) return 99;
    if (n === qNorm) return 0;
    if (n.startsWith(qNorm)) return 1;
    if (n.includes(qNorm)) return 2;
    return 3;
  }

  function clearDropdown($root) {
    $root.querySelectorAll('.' + DROPDOWN_CLASS + ', .' + DROPDOWN_ROW_CLASS)
      .forEach((el) => el.remove());
  }

  // Steam's header is now React-rendered and its suggestion panel no
  // longer always uses the legacy #search_suggestion_contents box
  // (current panel: a "Search results" heading over app links).
  // Find the input and panel by structure instead of one fixed id:
  // the input by its stable selectors, the panel as the smallest
  // nearby container that actually holds Steam's suggestion links
  // (data-ds-appid, or /app/ hrefs), preferring the legacy box.
  function findSearchInput() {
    return $('#store_nav_search_term')
      || document.querySelector('#searchform input[name="term"], input[name="term"]')
      || null;
  }

  function appIdFromLink(el) {
    const attr = el.getAttribute && el.getAttribute('data-ds-appid');
    if (attr && /^\d+$/.test(attr)) return attr;
    const m = String(el.getAttribute && el.getAttribute('href') || '').match(/\/app\/(\d+)/);
    return m ? m[1] : null;
  }

  function steamLinksIn(root) {
    if (!root || !root.querySelectorAll) return [];
    return [...root.querySelectorAll('a[data-ds-appid], a[href*="/app/"]')]
      .filter((el) => !el.classList.contains(DROPDOWN_ROW_CLASS) && appIdFromLink(el));
  }

  // v1.4.2 fix: the current panel, when Steam finds nothing, reads
  // "Search results / No items match your query. / [Advanced Search]"
  // with NO app links at all — precisely when our delisted rows most
  // need it. So the panel is recognised by that heading/button text
  // (or by holding app links), smallest such container wins.
  function looksLikeSuggestionPanel(el) {
    if (!el || el === document.body || el === document.documentElement) return false;
    if (steamLinksIn(el).length) return true;
    const t = (el.textContent || '').replace(/\s+/g, ' ').trim();
    if (!t || t.length > 400) return false;
    return /search results/i.test(t)
      && (/advanced search/i.test(t) || /no items match/i.test(t) || /browse by/i.test(t));
  }

  function isVisibleEl(el) {
    if (!el || !el.getBoundingClientRect) return false;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return false;
    const cs = getComputedStyle(el);
    return cs.display !== 'none' && cs.visibility !== 'hidden';
  }

  function findDropdownPanel(input) {
    // v1.4.3: Steam keeps a legacy #search_suggestion_contents box in
    // the DOM even though the React dropdown is what's shown — rows
    // appended to the legacy box were simply invisible. Only use it
    // when actually visible; otherwise anchor on the visible
    // "Search results" heading in the React panel.
    // v1.4.8: the panel must NEVER contain the search input. The
    // first ancestor of the heading / Advanced Search button that
    // contains both the panel and the input is the shared header —
    // inserting there sprays a copy of our rows beside the search
    // box (the stray strip in the v1.4.7 screenshot). Walking up
    // from the heading, stop before any input-containing ancestor.
    const legacy = $('#search_suggestion_contents');
    if (legacy && isVisibleEl(legacy)) return legacy;
    const containsInput = (el) => Boolean(input && el && el.contains(input));
    const panelish = (el) => {
      if (!el || containsInput(el) || !isVisibleEl(el)) return false;
      const t = el.textContent || '';
      if (!/search results/i.test(t)) return false;
      return steamLinksIn(el).length > 0
        || /no items match/i.test(t) || /advanced search/i.test(t);
    };
    const heads = [...document.querySelectorAll('div, span, h2, h3')]
      .filter((el) => (el.textContent || '').trim() === 'Search results' && isVisibleEl(el));
    for (const h of heads) {
      let node = h;
      for (let i = 0; i < 10 && node && !containsInput(node); i++) {
        if (panelish(node)) return node;
        node = node.parentElement;
      }
    }
    const adv = [...document.querySelectorAll('a, button, div, span')]
      .filter((el) => (el.textContent || '').trim() === 'Advanced Search' && isVisibleEl(el));
    for (const el of adv) {
      let node = el;
      for (let i = 0; i < 10 && node && !containsInput(node); i++) {
        if (panelish(node)) return node;
        node = node.parentElement;
      }
    }
    if (!input) return null;
    let node = input;
    for (let i = 0; i < 10 && node; i++) {
      node = node.parentElement;
      if (!node || containsInput(node)) break;
      if (panelish(node)) return node;
    }
    return null;
  }

  // A suggestion row's game name: legacy .match_name first, else the
  // descendant text that ranks best for this query (new rows pack
  // name + price + badges into one link's text).
  function steamRowName(row, qNorm) {
    const named = row.querySelector('.match_name');
    if (named && named.textContent.trim()) return named.textContent.trim();
    let best = '';
    let bestRank = 99;
    const texts = new Set();
    texts.add(row.textContent || '');
    row.querySelectorAll('div, span').forEach((el) => {
      if (el.children.length === 0) texts.add(el.textContent || '');
    });
    for (const t of texts) {
      const clean = String(t).trim();
      if (!clean) continue;
      const r = rankOfName(qNorm, clean);
      if (r < bestRank || (r === bestRank && clean.length < best.length)) {
        bestRank = r;
        best = clean;
      }
    }
    return best;
  }

  // v1.4.5/v1.4.6: clone Steam's own first suggestion row and swap in
  // our data, so our rows inherit Steam's exact sizing/fonts/spacing
  // instead of approximating them. v1.4.5's selector-based swap went
  // wrong in practice (matched the wrong element, left the old title
  // and price behind, and a leftover CSS rule stretched the row), so
  // v1.4.6 identifies parts by role: the title is the boldest/largest
  // text leaf, the tag line replaces every leaf whose text looks like
  // a price/discount/free — never assumed DOM shape.
  function buildDropdownRow(entry, panelRow, templateRow) {
    const appid = entry.appid;
    const noPage = entry.category === 'Delisted' || entry.category === 'Delisted software';
    const href = noPage
      ? `https://steamcommunity.com/app/${appid}/`
      : `https://store.steampowered.com/app/${appid}/${storeSlug(entry.name)}/`;
    const tag = entry.category === 'Purchase disabled' ? 'Purchase disabled' : 'Delisted';
    if (panelRow && templateRow) {
      const a = templateRow.cloneNode(true);
      a.classList.add(DROPDOWN_ROW_CLASS);
      a.classList.add('sds-dd-panel-row');
      a.setAttribute('data-ds-appid', appid);
      a.dataset.sdsDelisted = '1';
      a.setAttribute('href', href);
      a.removeAttribute('id');
      // Capsule image: swap the src, keep Steam's sizing/classes.
      const img = a.querySelector('img')
        || a.querySelector('[style*="background"], [class*="capsule"], [class*="image" i]');
      if (img && img.tagName === 'IMG') {
        img.src = `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${appid}/capsule_231x87.jpg`;
        img.removeAttribute('srcset');
        img.alt = '';
      }
      // Title = leaf with the largest font (Steam's name is bigger and
      // bolder than the price line). Fall back to the first leaf.
      const leaves = [...a.querySelectorAll('*')]
        .filter((el) => el.children.length === 0 && (el.textContent || '').trim());
      let nameEl = null;
      let bestSize = -1;
      for (const el of leaves) {
        const size = parseFloat(getComputedStyle(el).fontSize) || 0;
        if (size > bestSize) { bestSize = size; nameEl = el; }
      }
      if (!nameEl) nameEl = leaves[0] || null;
      if (nameEl) nameEl.textContent = entry.name;
      // Tag line: replace every OTHER leaf that looks like a price line
      // (currency, %, "Free", "Pre-Purchase", digits) with our single
      // amber tag — so no fragment of Steam's price survives. Leaves
      // that are neither title nor price (badges etc.) are dropped too
      // if they sit in the same parent as the title after it; simplest
      // reliable rule: remove all sibling leaves of the title, then
      // append the tag in the same parent.
      const note = document.createElement('span');
      note.className = 'sds-delisted-note sds-dd-note';
      note.textContent = tag;
      let placed = false;
      const nameParent = nameEl && nameEl.parentElement;
      if (nameParent && nameParent !== a) {
        [...nameParent.children].forEach((el) => {
          if (el !== nameEl) el.remove();
        });
        nameParent.appendChild(note);
        placed = true;
      }
      if (!placed) {
        // Title's parent is the link itself (or no title found): clear
        // all other text leaves in the row, then stack name over tag.
        leaves.forEach((el) => { if (el !== nameEl) el.remove(); });
        const text = document.createElement('span');
        text.className = 'sds-dropdown-text';
        if (nameEl && nameEl.parentElement === a) nameEl.remove();
        text.appendChild(nameEl || document.createTextNode(entry.name));
        text.appendChild(note);
        a.appendChild(text);
      }
      return a;
    }
    const a = document.createElement('a');
    // v1.4.12: panelRow=true with no template (the "No items match"
    // case) must still get the panel-row class — without it these rows
    // inherit Steam's legacy .match layout, sit above the heading,
    // and don't behave like Steam's clickable suggestion rows.
    a.className = DROPDOWN_ROW_CLASS + ' match ds_collapse_flag'
      + (panelRow ? ' sds-dd-panel-plain' : '');
    a.setAttribute('data-ds-appid', appid);
    a.dataset.sdsDelisted = '1';
    a.href = href;
    const img = document.createElement('img');
    img.className = 'sds-dd-img';
    img.src = `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${appid}/capsule_231x87.jpg`;
    img.alt = '';
    a.appendChild(img);
    const name = document.createElement('span');
    name.className = 'match_name sds-dd-name';
    name.textContent = entry.name;
    const note = document.createElement('span');
    note.className = 'sds-delisted-note sds-dd-note';
    note.textContent = tag;
    if (panelRow) {
      // Layout: capsule | name (left) ... tag (right), like Steam's
      // rows. The wrapper keeps the name from stretching the tag out.
      const text = document.createElement('span');
      text.className = 'sds-dd-text';
      text.appendChild(name);
      a.appendChild(text);
      a.appendChild(note);
    } else {
      a.appendChild(name);
      a.appendChild(note);
    }
    return a;
  }

  // Clone Steam's "Search results" heading (sentence case, same weight
  // and spacing) and relabel it, so our section heading matches
  // Steam's instead of the old uppercase small-caps style. v1.4.6:
  // take the SMALLEST element whose whole text is the heading (the
  // first match walking the panel could be a big wrapper that then
  // stretched across the page), strip its children to just the text,
  // and let it be a normal block inside the panel — Steam will size
  // it via its own classes; we only add our marker class.
  function buildDropdownHeading(contents, inLegacy) {
    const heads = [...contents.querySelectorAll('div, span, h2, h3')]
      .filter((el) => (el.textContent || '').trim() === 'Search results');
    heads.sort((x, y) => x.querySelectorAll('*').length - y.querySelectorAll('*').length);
    const steamHead = heads[0] || null;
    if (steamHead && !inLegacy) {
      const heading = steamHead.cloneNode(true);
      heading.classList.add(DROPDOWN_CLASS);
      heading.removeAttribute('id');
      heading.removeAttribute('style');
      heading.textContent = 'Delisted';
      heading.style.display = 'block';
      heading.style.width = '100%';
      heading.style.boxSizing = 'border-box';
      return heading;
    }
    const heading = document.createElement('div');
    heading.className = DROPDOWN_CLASS + ' sds-dropdown-heading' + (inLegacy ? '' : ' sds-dd-panel-heading');
    heading.textContent = 'Delisted';
    return heading;
  }

  async function runDropdown() {
    const myToken = ++ddToken;
    const stale = () => myToken !== ddToken;
    const input = findSearchInput();
    let contents = findDropdownPanel(input);
    if (!input || !contents) return;
    const query = (input.value || '').trim();
    // v1.4.8: clear document-wide first — a previous pass that picked
    // the wrong container leaves rows outside this panel, and those
    // orphans were never cleaned (stray strip at the search box).
    document.querySelectorAll('.' + DROPDOWN_CLASS + ', .' + DROPDOWN_ROW_CLASS)
      .forEach((el) => el.remove());
    clearDropdown(contents);
    if (!query) return;

    const popup = contents.closest('#searchterm_options');
    if (popup && getComputedStyle(popup).display === 'none') return;

    let entries;
    try {
      entries = await loadIndex();
      if (stale()) return;
    } catch (e) { return; } // dropdown is a nicety; never block Steam
    if (stale()) return;

    // Steam's own suggestions (exclude our rows from earlier passes).
    // Re-find the panel after the index await: React may have swapped
    // containers while we loaded.
    contents = findDropdownPanel(input) || contents;
    const steamRows = steamLinksIn(contents);
    const steamAppids = new Set(steamRows.map(appIdFromLink).filter(Boolean));

    const qNorm = normalizeTitle(query);
    const qTokens = qNorm.split(' ').filter(Boolean);
    if (!qTokens.length) return;
    const isDlcName = (name) => /\b(dlc|soundtrack|original soundtrack|demo)\b|\b(content|iconic|starter|bumper|celebration|season|team|champions|car|vehicle|cosmetic|weapon|map|expansion|add[- ]?on)\s+(pack|bundle|pass)\b|\bcontent bundle\b|\bupgrade\b|\b(trial key|ea play)\b|\bsubscription\b|\bkey\b(?=\s*$|\s*[-–—])/i.test(String(name || ''));

    const seen = new Set();
    const scored = [];
    for (const e of entries) {
      if (!e.appid || steamAppids.has(e.appid) || seen.has(e.appid)) continue;
      seen.add(e.appid);
      if (!titleMatchesPrepared(qNorm, qTokens, e)) continue;
      if (isDlcName(e.name)) continue;
      scored.push({ e, rank: rankPrepared(qNorm, e) });
    }
    scored.sort((x, y) => x.rank - y.rank
      || (String(x.e.name).length - String(y.e.name).length)
      || x.e.name.localeCompare(y.e.name));
    const candidates = scored.slice(0, MAX_DROPDOWN_ROWS).map((s) => s.e);
    if (!candidates.length) {
      document.querySelectorAll('.' + DROPDOWN_CLASS + ', .' + DROPDOWN_ROW_CLASS)
        .forEach((el) => el.remove());
      ddRenderedSig = null;
      return;
    }

    // The gate (approved rule m02539): our best must strictly beat
    // Steam's best suggestion under identical ranking — lower rank
    // wins; on equal rank the shorter name wins. No Steam rows at
    // all means ours wins by default. Tie or Steam better → nothing.
    const ourBest = scored[0];
    let steamBestRank = 99;
    let steamBestLen = Infinity;
    for (const row of steamRows) {
      const text = steamRowName(row, qNorm);
      const r = rankOfName(qNorm, text);
      const len = String(text || '').length;
      if (r < steamBestRank || (r === steamBestRank && len < steamBestLen)) {
        steamBestRank = r;
        steamBestLen = len;
      }
    }
    const beats = steamBestRank === 99
      || ourBest.rank < steamBestRank
      || (ourBest.rank === steamBestRank && String(ourBest.e.name).length < steamBestLen);
    if (!beats) {
      document.querySelectorAll('.' + DROPDOWN_CLASS + ', .' + DROPDOWN_ROW_CLASS)
        .forEach((el) => el.remove());
      ddRenderedSig = null;
      return;
    }
    if (stale()) return;

    if (stale()) return;
    contents = findDropdownPanel(input) || contents;
    if (!contents.isConnected) return;
    // v1.4.12 anti-flash guard: same query + same candidate appids
    // already rendered in this (connected) panel → leave the rows
    // exactly where they are. Rebuilding them under the cursor is
    // what flashed on hover and swallowed clicks.
    const sig = query + '|' + candidates.map((e) => e.appid).join(',');
    if (sig === ddRenderedSig) {
      const live = [...contents.querySelectorAll('.' + DROPDOWN_ROW_CLASS)];
      if (live.length === candidates.length
        && live.every((el) => el.isConnected && contents.contains(el))) {
        return;
      }
    }
    // Replacing: clear document-wide first (orphans from a wrong
    // panel on an earlier pass — the v1.4.8 stray strip), then render.
    document.querySelectorAll('.' + DROPDOWN_CLASS + ', .' + DROPDOWN_ROW_CLASS)
      .forEach((el) => el.remove());
    if (stale()) return;
    const legacyEl = $('#search_suggestion_contents');
    const inLegacy = Boolean(legacyEl && isVisibleEl(legacyEl));
    // v1.4.10: no "Delisted" heading in the dropdown (user call) — our
    // rows sit straight under Steam's "Search results" heading, marked
    // only by the amber per-row tag. buildDropdownHeading is kept unused.
    // v1.4.4: the delisted section leads the dropdown — it only shows
    // when our best match beats Steam's best, so it sits above Steam's
    // own "Search results" block instead of below "Browse by...".
    // Anchor: the first Steam app link (or its "Search results"
    // heading when there are no links); insert heading + rows just
    // before that anchor's row, inside the same parent.
    // v1.4.5: rows are clones of Steam's own row, so capture the
    // template (the first Steam link) before inserting anything.
    const templateRow = inLegacy ? null : steamLinksIn(contents)[0] || null;
    let inserted = false;
    if (!inLegacy && templateRow) {
      // v1.4.8: Steam's row is <wrapper><a>…</a></wrapper> — the wrapper
      // is the full-width bar. Cloning only the <a> (v1.4.5-1.4.7) lost
      // that width, leaving narrow boxes. Find the results list (the
      // smallest ancestor holding several of Steam's links), take the
      // child of it that wraps our template row, and insert before it:
      // a cloned wrapper with a cloned-and-swapped <a> inside.
      let list = templateRow.parentElement;
      while (list && list !== contents && steamLinksIn(list).length < 2) {
        list = list.parentElement;
      }
      if (!list || (input && list.contains(input))) list = null;
      let wrapper = templateRow;
      if (list) {
        let n = templateRow;
        while (n.parentElement && n.parentElement !== list) n = n.parentElement;
        wrapper = n;
      }
      const buildWrapped = (entry) => {
        const rowA = buildDropdownRow(entry, true, templateRow);
        if (!wrapper || wrapper === templateRow) return rowA;
        const w = wrapper.cloneNode(true);
        const oldA = w.querySelector('a');
        if (oldA) oldA.replaceWith(rowA); else w.appendChild(rowA);
        return w;
      };
      if (wrapper && wrapper.parentElement && !(input && wrapper.parentElement.contains(input))) {
        for (const entry of candidates) {
          wrapper.parentElement.insertBefore(buildWrapped(entry), wrapper);
        }
        inserted = true;
      }
    }
    if (!inserted && !inLegacy) {
      // No Steam links to clone (the "No items match" panel): plain
      // rows. v1.4.12: insert AFTER Steam's "Search results" heading
      // (inside the heading's parent, like Steam's own rows) instead
      // of at contents.firstChild, which put them above the heading
      // and outside Steam's clickable results structure. Still never
      // into a container that holds the input.
      if (!(input && contents.contains(input))) {
        let ref = null;
        let parent = contents;
        const head = [...contents.querySelectorAll('div, span, h2, h3')]
          .find((el) => (el.textContent || '').trim() === 'Search results' && el.parentElement);
        if (head && head.parentElement && !(input && head.parentElement.contains(input))) {
          parent = head.parentElement;
          ref = head.nextSibling;
        }
        for (const entry of candidates) {
          parent.insertBefore(buildDropdownRow(entry, true, templateRow), ref);
        }
        inserted = true;
      }
    }
    if (!inserted) {
      for (const entry of candidates) contents.appendChild(buildDropdownRow(entry, !inLegacy));
    }
    ddRenderedSig = sig;
  }

  // v1.4.13: while the pointer is down on one of our rows (hover or
  // mid-click), suppress rebuilds entirely. Steam touches the panel
  // on hover (active-row highlighting), which used to schedule a
  // wipe+re-insert under the cursor: flash, and clicks that never
  // landed. Freeze until pointerup/cancel/leave, then let the
  // pending run proceed.
  let ddPointerHeld = false;
  let ddHeldTimer = null;
  let ddHeldPending = false;
  function suppressWhilePointerDown() {
    ddPointerHeld = true;
    clearTimeout(ddHeldTimer);
    // Safety: never stay frozen forever if pointerup is missed.
    ddHeldTimer = setTimeout(() => releasePointerHold(), 1500);
  }
  function releasePointerHold() {
    ddPointerHeld = false;
    clearTimeout(ddHeldTimer);
    if (ddHeldPending) {
      ddHeldPending = false;
      scheduleDropdown();
    }
  }
  document.addEventListener('pointerdown', (ev) => {
    const t = ev.target;
    if (t && t.closest && t.closest('.' + DROPDOWN_ROW_CLASS)) suppressWhilePointerDown();
  }, true);
  // Hover freeze: while the cursor sits on one of our rows, don't
  // rebuild it — Steam's hover highlighting mutates the panel, and
  // rebuilding the row under the cursor flashed it and could eat the
  // click. Release on leave, then run anything pending.
  document.addEventListener('pointerover', (ev) => {
    const t = ev.target;
    if (t && t.closest && t.closest('.' + DROPDOWN_ROW_CLASS)) suppressWhilePointerDown();
  }, true);
  document.addEventListener('pointerout', (ev) => {
    const t = ev.target;
    if (t && t.closest && t.closest('.' + DROPDOWN_ROW_CLASS) && ddPointerHeld) releasePointerHold();
  }, true);
  // Press-then-release inside a row: navigation proceeds (plain <a>);
  // releasing re-checks the pending run only if the pointer is no
  // longer over a row (pointerout already fires on leave).
  document.addEventListener('pointerup', (ev) => {
    if (!ddPointerHeld) return;
    const t = ev.target;
    const stillOverRow = t && t.closest && t.closest('.' + DROPDOWN_ROW_CLASS);
    if (!stillOverRow) releasePointerHold();
  }, true);
  document.addEventListener('pointercancel', () => { if (ddPointerHeld) releasePointerHold(); }, true);

  function scheduleDropdown() {
    // Held by a pointer press on our row: remember and run after release.
    if (ddPointerHeld) { ddHeldPending = true; return; }
    clearTimeout(ddTimer);
    // 30ms debounce, plus a second pass 120ms later: Steam's React
    // render for a keystroke can land after our first pass and wipe
    // the append — the delayed pass re-appends on top of final rows.
    ddTimer = setTimeout(() => {
      void runDropdown();
      setTimeout(() => void runDropdown(), 120);
    }, 30);
  }

  // Steam now renders the header (including the search box) in React
  // AFTER page load — at document-idle the input may not exist yet and
  // can be replaced wholesale on re-render. v1.4.0 looked once, missed
  // it, and gave up forever (no dropdown results anywhere). So: latch
  // onto the elements when they appear, re-latch if Steam replaces
  // them, and ALSO run on a short delay after every Steam re-render so
  // our append lands after Steam's own rows (a same-tick append got
  // wiped by Steam's render that followed).
  let ddWiredInput = null;
  let ddWiredContents = null;
  let ddLatchTimer = null;

  const ddWiredInputs = new WeakSet();
  const ddObservedPanels = new WeakSet();

  function observePanel(contents) {
    if (!contents || ddObservedPanels.has(contents)) return;
    ddObservedPanels.add(contents);
    const obs = new MutationObserver((muts) => {
      // Ignore our own injection, re-run on Steam's re-renders.
      // v1.4.12: our rows are <a> clones or <a>s inside wrapper divs,
      // so "is ours" must check the node AND its subtree — a wrapper
      // with no marker class made every one of our inserts look like
      // a Steam change and looped the rebuild (hover flash).
      const isOurs = (n) => n.nodeType !== 1
        || (n.classList && (n.classList.contains(DROPDOWN_CLASS) || n.classList.contains(DROPDOWN_ROW_CLASS)))
        || (n.querySelector && n.querySelector('.' + DROPDOWN_CLASS + ', .' + DROPDOWN_ROW_CLASS));
      const steamChanged = muts.some((m) =>
        [...m.addedNodes, ...m.removedNodes].some((n) => !isOurs(n)));
      if (steamChanged) scheduleDropdown();
    });
    obs.observe(contents, { childList: true, subtree: true });
  }

  // v1.4.2: panel may not exist yet (nothing typed / no Steam rows),
  // but the input must be listening from the moment it appears —
  // otherwise the first keystrokes are missed for good.
  function wireDropdown() {
    const input = findSearchInput();
    const contents = input ? findDropdownPanel(input) : null;
    if (input && input !== ddWiredInput) {
      ddWiredInput = input;
      if (!ddWiredInputs.has(input)) {
        ddWiredInputs.add(input);
        input.addEventListener('input', scheduleDropdown);
      }
    }
    if (contents && contents !== ddWiredContents) {
      ddWiredContents = contents;
      observePanel(contents);
    }
    // Catch up if Steam replaced the box while text was already in it.
    if (input && (input.value || '').trim()) scheduleDropdown();
  }

  function initDropdown() {
    wireDropdown();
    // Poll (cheap, stops once wired) + a root observer for replacements
    // after that: React mounts the header late and can swap it again.
    let polls = 0;
    const poll = () => {
      wireDropdown();
      polls++;
      if (ddWiredInput && ddWiredContents) return; // wired: root observer owns replacements
      if (polls > 200) return; // give up after ~20s (page without search)
      ddLatchTimer = setTimeout(poll, 100);
    };
    ddLatchTimer = setTimeout(poll, 100);
    // Root observer catches Steam replacing the whole header (or the
    // panel node). Throttled to ~4 checks/s so page-wide churn
    // (including our own appends) doesn't turn into constant sweeps;
    // wireDropdown() itself is a no-op when nothing changed.
    let rootBusy = false;
    const rootObs = new MutationObserver((muts) => {
      // v1.4.13: ignore mutations that are only our own rows. Without
      // this, every insert re-armed wireDropdown() -> scheduleDropdown()
      // -> rebuild, the loop behind the hover flash.
      const onlyOurs = muts.every((m) =>
        [...m.addedNodes, ...m.removedNodes].every((n) =>
          n.nodeType !== 1
          || (n.classList && (n.classList.contains(DROPDOWN_CLASS) || n.classList.contains(DROPDOWN_ROW_CLASS))
            || (n.querySelector && n.querySelector('.' + DROPDOWN_ROW_CLASS)))));
      if (onlyOurs) return;
      if (rootBusy) return;
      rootBusy = true;
      setTimeout(() => {
        rootBusy = false;
        wireDropdown();
      }, 250);
    });
    if (document.body) rootObs.observe(document.body, { childList: true, subtree: true });
  }

  /* ------------------------------------------------------------------ */
  /* Main                                                                */
  /* ------------------------------------------------------------------ */

  if (typeof GM_addStyle === 'function') GM_addStyle(STYLES);

  if (typeof GM_registerMenuCommand === 'function') {
    GM_registerMenuCommand('Steam Delisted Search: refresh delisted list', () => {
      try { if (typeof GM_setValue === 'function') GM_setValue(INDEX_CACHE_KEY, null); } catch (e) {}
      location.reload(); // cache cleared: next load re-fetches the index
    });
  }

  const term = searchTerm();
  if (term) {
    // Render as soon as the index is ready — don't wait for Steam's
    // own results (that wait was most of the perceived lag). The
    // observer is attached up front so Steam's re-renders still
    // re-run us, and run() still drops anything Steam shows live.
    observe();
    void run(term);
  }

  // Phase 2: header-search dropdown on any store page (the search box
  // is in the global header). No term needed — typing drives it.
  initDropdown();

  // SPA-style navigation (filter chips, pagination links) pushes new
  // URLs without a reload — re-run on popstate.
  window.addEventListener('popstate', schedule);
})();