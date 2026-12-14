// ==UserScript==
// @name         Steam Delisted Search
// @namespace    https://github.com/LvSpook
// @version      1.2.1
// @description  Makes delisted Steam games findable again: matching delisted titles appear in search results, styled like normal results with a "Delisted" tag, linking to their real store page — plus a "Community hub" shortcut for games whose store page is gone.
// @author       Luke V
// @license      MIT
// @downloadURL  https://raw.githubusercontent.com/LvSpook/LvS-Userscripts/main/steam-delisted-search.user.js
// @updateURL    https://raw.githubusercontent.com/LvSpook/LvS-Userscripts/main/steam-delisted-search.user.js
// @match        https://store.steampowered.com/search*
// @match        https://store.steampowered.com/search/*
// @connect      steam-tracker.com
// @grant        GM_addStyle
// @grant        GM_xmlhttpRequest
// @grant        GM_registerMenuCommand
// @run-at       document-idle
// @noframes
// ==/UserScript==

(function () {
  'use strict';

  /* ------------------------------------------------------------------ */
  /* Config                                                              */
  /* ------------------------------------------------------------------ */

  // Removed-apps index from steam-tracker.com (since v1.1.0).
  //
  // Why this source: the old KevinBatdorf datasets only start in
  // Feb 2024, so anything delisted earlier (F1 2018, appid 737800 —
  // removed Mar 2022) could never appear. steam-tracker's API has
  // tracked removed apps for years and includes those titles; live
  // games (F1 24/25) are correctly absent. Steam's own app list drops
  // delisted apps and SteamDB has no public API, so an external index
  // remains the source of truth for "which appids are gone".
  //
  // Rows render straight from THIS index (appid + name + type) — no
  // per-candidate appdetails verification. Most rows link to the
  // (removed) store page, but every row also carries a small
  // "Community hub" link (steamcommunity.com/app/<appid>): plenty of
  // delisted games were pulled from the store yet still have an
  // installable build and a living community hub, so that link is the
  // way into them when the store page itself is gone. Middle/ctrl-
  // click it — a nested <a> is invalid HTML, so the hub link is a
  // <span role="link"> that opens the hub from JS (see buildRow). The
  // type field below does the DLC/video filtering up front, and the
  // name-based junk filter
  // in run() drops packs/trials/keys before anything renders; both
  // are local checks on data already in hand, not extra requests.
  // Trade-off, accepted: a row may show a broken capsule when Steam
  // has purged the app's art, and there's no release date/platform
  // line (the API carries no such fields — and no delist date, so
  // rows just say "Delisted").
  // Trailing slash matters: the no-slash form 301-redirects, and
  // Tampermonkey's GM_xmlhttpRequest can choke on that redirect
  // (cross-host / blocked), which made rows silently never appear.
  const INDEX_URL = 'https://steam-tracker.com/api/?action=GetAppList';
  const MAX_RESULTS = 10; // delisted rows appended per search
  const CANDIDATE_CAP = 24; // top ranked matches considered (all checks are local — see run())

  // steam-tracker categories for apps that are gone from the store
  // and were once real games/software. Excluded on purpose:
  // "Banned"/"Banned software" (Valve-purged; the store page itself
  // 404s), "Unreleased"/"Test app" (never sold), and every video
  // category. "Purchase disabled" + "Delisted" are the same thing in
  // Steam's terms (publisher-requested retirement vs plain removal);
  // F1 2018 sits in "Purchase disabled", F1 22 too, so both count.
  const KEEP_CATEGORIES = new Set(['Purchase disabled', 'Delisted', 'Delisted software', 'F2P (unavailable)']);
  // Index types kept: games and software only — DLC/soundtracks/
  // videos are filtered out of the index at load time (see
  // parseTrackerJson), so they never reach the matcher at all.
  const KEEP_TYPES = new Set(['game', 'software']);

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
  /* Delisted index (steam-tracker JSON: removed_apps[{appid,name,…}])   */
  /* ------------------------------------------------------------------ */

  // Shape verified live: { success, removed_apps: [{appid, name,
  // category, category_id, type, count}] } — ~20.6k rows, ~2.5 MB.
  // No cache on purpose (v1.1.0): this is one fetch per page load,
  // reused by every run() via indexPromise below, so rows are never
  // a day stale and the site itself serves the data as-is. Filter
  // here, once: only the removed categories in KEEP_CATEGORIES and
  // only game/software types — banned/unreleased/test/video rows
  // never enter the matcher, which is what makes skipping the old
  // per-candidate Steam verification safe enough to render from.
  function parseTrackerJson(text) {
    const json = JSON.parse(text);
    const list = json && Array.isArray(json.removed_apps) ? json.removed_apps : [];
    const entries = [];
    for (const r of list) {
      if (!r || !r.appid || !r.name) continue;
      if (!KEEP_CATEGORIES.has(String(r.category || ''))) continue;
      if (!KEEP_TYPES.has(String(r.type || '').toLowerCase())) continue;
      entries.push({ appid: String(r.appid), name: String(r.name), category: String(r.category || '') });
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
    const entries = parseTrackerJson(await gmGet(INDEX_URL));
    if (!entries.length) throw new Error('empty delisted index');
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
    const candidates = scored.slice(0, Math.max(MAX_RESULTS, CANDIDATE_CAP)).map((s) => s.e);

    if (!candidates.length) return;

    // All filtering already happened locally (index categories/types
    // + name pattern above), so render the top matches immediately —
    // no per-candidate network work left to batch progressively.
    if (stale()) return;
    lastRendered.query = null;
    insertRows(container, candidates.slice(0, MAX_RESULTS).map((entry) => ({ entry })));
    lastRendered.query = query;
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

    for (const { entry } of kept) {
      const row = buildRow(entry);
      const neighbour = bestNeighbour(entry.name, steamRows);
      if (!neighbour) {
        topFallback.push(row);
        continue;
      }
      // Walk past our own rows already placed after this neighbour
      // so multiple delisted games aimed at the same Steam result
      // keep their rank order.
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
      location.reload(); // no cache: a reload re-fetches the index fresh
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