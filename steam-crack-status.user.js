// ==UserScript==
// @name         Steam Crack Status
// @namespace    https://github.com/LvSpook
// @version      2.3.0
// @description  Adds a Steam-styled crack / protection status button to game pages. Click it for status details and the game's CS.RIN.RU topic.
// @author       LvSpook
// @license      MIT
// @downloadURL  https://raw.githubusercontent.com/LvSpook/LvS-Userscripts/main/steam-crack-status.user.js
// @updateURL    https://raw.githubusercontent.com/LvSpook/LvS-Userscripts/main/steam-crack-status.user.js
// @match        https://store.steampowered.com/*
// @match        https://steamcommunity.com/*
// @connect      gamestatus.info
// @connect      www.pcgamingwiki.com
// @connect      web.archive.org
// @connect      archive.org
// @connect      crackwatcher.com
// @connect      crackrelease.com
// @connect      cs.rin.ru
// @connect      online-fix.me
// @connect      store.steampowered.com
// @connect      r.jina.ai
// @grant        GM_addStyle
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_openInTab
// @run-at       document-idle
// @noframes
// ==/UserScript==

(function () {
  'use strict';

  /* ------------------------------------------------------------------ */
  /* Config                                                              */
  /* ------------------------------------------------------------------ */

  const CACHE_KEY = 'scs_cache_v3'; // v3: busts wrong CS.RIN.RU topics cached by the first-link picker (e.g. EA DLC topic for F1 25)
  const CACHE_MS = 24 * 60 * 60 * 1000; // re-check status once a day
  const API_BASE = 'https://gamestatus.info/back/api/gameinfo/game';

  // Panel link — the game's CS.RIN.RU topic itself
  // (viewtopic.php?f=N&t=N), NOT a search page. Resolved live in the
  // user's logged-in browser by fetching the forum search (newest topics
  // first) and taking the first RESULT WHOSE TITLE MATCHES the game —
  // see fetchRinTopic. Falls back to the search URL when resolution
  // fails (logged out, no match, network error).
  // (GameStatus/tracker links removed at owner's request; their live
  // status checks still drive the button.)
  function rinBaseTitle(title) {
    const clean = String(title || '').replace(/\s+/g, ' ').trim();
    return clean.split(':')[0].replace(/[®™©]/g, '').replace(/\s+/g, ' ').trim() || clean;
  }
  function rinSearchUrl(title) {
    const q = encodeURIComponent(rinBaseTitle(title));
    return 'https://cs.rin.ru/forum/search.php?keywords=' + q
      + '&terms=all&author=&sc=1&sf=all&sk=t&sd=d&sr=topics&st=0&ch=300&t=0&submit=Search';
  }
  function extraLinks(appId, data, title) {
    const links = [
      { label: 'CS.RIN.RU — game topic', href: (data && data.rinUrl) || rinSearchUrl(title), primary: true },
    ];
    // v2.3.0: Online-Fix button only when a confident page was found
    // (background search — see fetchOnlineFix). Official-server entries
    // (/games/officialservers/) get their own label so the panel says
    // exactly what Online-Fix categorizes, nothing more.
    if (data && data.onlineFix && data.onlineFix.url) {
      // v2.3.1: when the fix needs a different store than Steam
      // (e.g. Palworld's is Microsoft Store), say so in the button
      // itself — the panel row explains why it matters.
      const suffix = data.onlineFix.needsOtherStore && data.onlineFix.platform
        ? ' · ' + data.onlineFix.platform : '';
      links.push({
        label: (data.onlineFix.official ? 'Online-Fix — official servers' : 'Online-Fix — game page') + suffix,
        href: data.onlineFix.url,
      });
    }
    return links;
  }

  /* ------------------------------------------------------------------ */
  /* Online-Fix lookup (v2.3.0)                                          */
  /*                                                                     */
  /* Answers "is there an Online-Fix page for this game, and is it in   */
  /* their official-servers category?" — the signal we CAN make         */
  /* honestly: Online-Fix files official-server fixes under              */
  /* /games/officialservers/, everything else under its genre folder.  */
  /*                                                                     */
  /* No JSON API exists, so this searches their DLE search form         */
  /* (GET /index.php?do=search&subaction=search&story=<query>, verified */
  /* live) and strictly matches the result slug against the game title  */
  /* — same discipline as fetchRinTopic: a result only counts when its  */
  /* slug, normalized, EQUALS the game's normalized title (or contains  */
  /* it with the slug slightly longer, e.g. a subtitle Online-Fix kept).*/
  /* Loose token overlap is NOT accepted: wrong-game links are worse    */
  /* than "Not found".                                                   */
  /*                                                                     */
  /* Result shape: null (no confident match / error) or                 */
  /*   { url, official: boolean, slug }                                  */
  /* `official` is true iff the category segment is "officialservers".  */
  /* Cached as data.onlineFix on the status entry (null = checked, no   */
  /* match) so repeat views need no network. Runs for cracked/bypass    */
  /* games only — see kickBackgroundEnrichment.                         */
  /* ------------------------------------------------------------------ */

  function onlineFixSearchUrl(query) {
    return 'https://online-fix.me/index.php?do=search&subaction=search&story='
      + encodeURIComponent(String(query || '').trim());
  }

  function onlineFixNorm(s) {
    return String(s || '').toLowerCase()
      .replace(/[®™©]/g, '')
      .replace(/['’`]/g, '')
      .replace(/[^a-z0-9]+/g, ' ')
      .replace(/\s+/g, ' ').trim();
  }

  function onlineFixWantedSlugs(title) {
    const clean = String(title || '').replace(/\s+/g, ' ').trim();
    const out = [];
    const push = (v) => { if (v && !out.includes(v)) out.push(v); };
    // Full title first, then the pre-colon base (Online-Fix drops
    // subtitles in slugs; Steam titles keep them).
    push(onlineFixNorm(clean));
    push(onlineFixNorm(clean.split(':')[0]));
    // Registered-symbol variant: f1r-25 style slugs.
    const reg = clean.replace(/[®™©]/g, (c) => (c === '®' ? 'r' : c === '™' ? 'tm' : 'c'));
    if (reg !== clean) {
      push(onlineFixNorm(reg));
      push(onlineFixNorm(reg.split(':')[0]));
    }
    return out.filter(Boolean);
  }

  // Parse the "Play via" platform off an Online-Fix game page.
  // The field is Russian on every version of the site
  // ("Игра через:</b> <a ...>Microsoft Store</a>") while the values
  // are English store names, so the page is decoded as windows-1251
  // (GM_xmlhttpRequest text would mojibake the label). Returns
  // { platform, needsOtherStore } or null when no field is found;
  // needsOtherStore = the field names no Steam at all, i.e. the fix
  // targets another store's build ("Steam + Epic account" still
  // counts as Steam — the game itself is the Steam one).
  function parseOnlineFixPlatform(html) {
    if (!html) return null;
    const m = html.match(/(?:Игра через|Play via)\s*:\s*<\/b>\s*([\s\S]{0,300}?)(?:<br|<b>\s*(?:Страница|Game page))/i)
      || html.match(/(?:Игра через|Play via)\s*:\s*<\/b>\s*([^\n<]{1,120})/i);
    if (!m) return null;
    let platform = m[1]
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;|&#160;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/\s+/g, ' ')
      .replace(/аккаунт/gi, 'account')
      .replace(/Epic Game Store/gi, 'Epic Games Store')
      .trim().replace(/[\s.,;]+$/, '');
    if (!platform || platform.length > 80) return null;
    return { platform, needsOtherStore: !/\bsteam\b/i.test(platform) };
  }

  function gmGetBuffer(url) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: 'GET', url, timeout: 15000, responseType: 'arraybuffer',
        onload: (r) => (r.status >= 200 && r.status < 300 ? resolve(r.response) : reject(new Error('HTTP ' + r.status))),
        onerror: reject, ontimeout: () => reject(new Error('timeout')),
      });
    });
  }

  async function fetchOnlineFixPlatform(url) {
    let html = '';
    try {
      const buf = await gmGetBuffer(url);
      html = new TextDecoder('windows-1251').decode(buf);
    } catch {
      html = await gmGet(url).catch(() => '');
    }
    return parseOnlineFixPlatform(html);
  }

  async function fetchOnlineFix(title) {
    const wanted = onlineFixWantedSlugs(title);
    if (!wanted.length) return null;
    try {
      const html = await gmGet(onlineFixSearchUrl(wanted[0]));
      if (!html) return null;
      // Game links: /games/<category>/<id>-<slug>-po-seti.html
      const re = /href="(https:\/\/online-fix\.me\/games\/([^"/]+)\/(\d+)-([^"/]+?)-po-seti\.html)"/gi;
      let best = null;
      let m;
      while ((m = re.exec(html)) !== null) {
        const url = m[1];
        const category = m[2];
        const slugNorm = onlineFixNorm(m[4].replace(/-/g, ' '));
        if (!slugNorm) continue;
        // Score: exact slug equality wins; a slug that CONTAINS the
        // wanted title (subtitle kept) is next. Anything else is not
        // a match — no partial/token credit (see header comment).
        // Whole-page scan is safe ONLY because of this strictness:
        // the results page sidebar also links unrelated recent games
        // (verified live), which strict equality rejects.
        let score = 0;
        for (const w of wanted) {
          if (slugNorm === w) { score = Math.max(score, 100); break; }
          if (slugNorm.includes(w) && w.length >= 4) score = Math.max(score, 80);
        }
        if (score && (!best || score > best.score)) {
          best = { url, official: category === 'officialservers', slug: m[4], score };
        }
      }
      if (!best) return null;
      return { url: best.url, official: best.official, slug: best.slug };
    } catch { return null; }
  }

  // Resolve the game's real CS.RIN.RU topic URL. Runs inside the user's
  // browser (GM_xmlhttpRequest carries their forum login cookies), fetches
  // the newest-first topics search, and picks the first result WHOSE
  // TITLE contains the game name. Title matching is mandatory: phpBB3
  // search pages also carry unrelated pinned/recent-topic viewtopic
  // links in sidebars, and taking the first bare viewtopic link landed
  // on generic topics (e.g. the EA DLC unlocker thread) instead of the
  // game. No title match -> null -> panel falls back to the search URL.
  // Best-effort throughout; any failure returns null.
  function rinTitleNorm(s) {
    return String(s || '').toLowerCase()
      .replace(/&[a-z]+;|&#0*39;|&quot;/g, ' ')
      .replace(/[®™©]/g, '')
      .replace(/[^a-z0-9]+/g, ' ')
      .replace(/\s+/g, ' ').trim();
  }
  async function fetchRinTopic(title) {
    try {
      const html = await gmGet(rinSearchUrl(title));
      if (!html || /please log in|you must be registered|login\.php/i.test(html.slice(0, 8000))) return null;
      const want = rinTitleNorm(rinBaseTitle(title));
      const wantTokens = want.split(' ').filter(Boolean);
      if (!want) return null;
      const anchors = [...html.matchAll(/<a[^>]+href="([^"]*viewtopic\.php[^"]*)"[^>]*>([\s\S]*?)<\/a>/gi)];
      const cleanTopic = (raw) => {
        const u = raw.replace(/&amp;/g, '&').replace(/&sid=[0-9a-z]+/i, '').split('#')[0];
        const m = u.match(/viewtopic\.php\?f=\d+&t=\d+/i) || u.match(/viewtopic\.php\?t=\d+/i);
        return m ? 'https://cs.rin.ru/forum/' + m[0] : null;
      };
      const stripTags = (s) => String(s || '').replace(/<[^>]*>/g, '');
      let best = null, bestScore = -1;
      for (const a of anchors) {
        const topicTitle = rinTitleNorm(stripTags(a[2]));
        if (!topicTitle) continue;
        let score = 0;
        if (topicTitle.includes(want)) score = 100;
        else if (wantTokens.length && wantTokens.every((t) => topicTitle.includes(t))) score = 80;
        else {
          const hits = wantTokens.filter((t) => topicTitle.includes(t)).length;
          if (hits > 0) score = Math.round((hits / wantTokens.length) * 60);
        }
        if (score > bestScore) { const u = cleanTopic(a[1]); if (u) { best = u; bestScore = score; } }
      }
      // Require an exact/contained title match: the real game topic
      // title contains the full game name. Token-overlap matches are
      // too loose (that's what grabbed unrelated EA topics whose titles
      // mention similar words), so anything short of 100 falls back to
      // the search URL instead of risking a wrong-topic link.
      return bestScore >= 100 ? best : null;
    } catch { return null; }
  }

  /* ------------------------------------------------------------------ */
  /* Helpers                                                             */
  /* ------------------------------------------------------------------ */

  const $ = (s, r = document) => r.querySelector(s);

  function getAppId() {
    const m = location.pathname.match(/\/app\/(\d+)/);
    if (m) return m[1];
    if (window.g_rgAppData && window.g_rgAppData.appid) return String(window.g_rgAppData.appid);
    const el = $('[data-appid]');
    return el ? el.getAttribute('data-appid') : null;
  }

  // "Baldur's Gate 3: Deluxe Edition" -> "baldurs-gate-3-deluxe-edition"
  function slugify(title) {
    return String(title || '')
      .toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
      .replace(/['’`"]/g, '')
      .replace(/&/g, 'and')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .replace(/-+/g, '-');
  }

  // GameStatus slugs usually match the base title, so try variants in order.
  function slugCandidates(title) {
    const clean = String(title || '').replace(/\s+/g, ' ').trim();
    const out = [];
    const push = (s) => { const v = slugify(s); if (v && !out.includes(v)) out.push(v); };
    push(clean);
    push(clean.split(':')[0]);                                   // drop subtitle
    push(clean.replace(/\s*[-–—(].*$/, ''));                      // drop " - Edition" / "(Deluxe)"
    push(clean.replace(/\b(deluxe|collectors|complete|goty|ultimate|enhanced|director'?s cut) edition\b/gi, '').trim());
    push(clean.split(':')[0].replace(/\s*[-–—(].*$/, ''));
    // Registered/trademark symbols in titles (F1® 25) strip differently
    // per source: GameStatus/CrackWatcher slug "®" as "r" (f1r-25),
    // CrackRelease drops it (f1-25). The base slugify drops the symbol,
    // so add a variant where ®/™ become letters.
    const reg = clean.replace(/[®™©]/g, (c) => (c === '®' ? 'r' : c === '™' ? 'tm' : 'c'));
    if (reg !== clean) {
      push(reg);
      push(reg.split(':')[0]);
      push(reg.replace(/\s*[-–—(].*$/, ''));
    }
    return out;
  }

  /* ------------------------------------------------------------------ */
  /* Listing dots (wishlist / search results / hub game lists)         */
  /*                                                                    */
  /* A small coloured dot beside each game row title, coloured by      */
  /* the same classify() outcome as the game-page button. Title is     */
  /* read from a lightweight appdetails call (basic info only) — no    */
  /* full per-game tracker scrape beyond the cached status check.      */
  /* Cache is shared with the game-page button (same key). Misses are  */
  /* NEVER cached, same rule as the button. Dots appear only once      */
  /* their status resolves; unknown games simply get no dot.           */
  /* ------------------------------------------------------------------ */

  function listingAppId(row) {
    // Steam list rows carry the app id in data attributes, NOT in an
    // /app/ link — search_result_row has no anchor at all. On the live
    // search page the id sits on the row's wrapper <a> (data-ds-appid
    // plus an href to /app/<id>/), with the row div nested inside, so
    // check the row itself, every ancestor, and only then descendants
    // and hrefs. Ancestor walk is capped so a stray id on <body> can
    // never be picked up.
    const fromEl = (el) => {
      if (!el || !el.getAttribute) return null;
      const v = el.getAttribute('data-ds-appid') || el.getAttribute('data-appid')
        || (el.id || '').match(/(\d+)\s*$/)?.[1];
      return v && /^\d+$/.test(v) ? v : null;
    };
    let el = row;
    for (let hop = 0; el && hop < 4; hop++, el = el.parentElement) {
      const v = fromEl(el);
      if (v) return v;
      const href = el.getAttribute && el.getAttribute('href');
      const m = href && href.match(/\/app\/(\d+)/);
      if (m) return m[1];
    }
    const inner = row.querySelector('[data-ds-appid], [data-appid], a[href*="/app/"]');
    if (inner) {
      const v = fromEl(inner);
      if (v) return v;
      const m = inner.getAttribute('href')?.match(/\/app\/(\d+)/);
      if (m) return m[1];
    }
    return null;
  }
  function listingTitle(el) {
    const t = el.querySelector('.title, .gameListRowTitle, .wishlist_name, .search_name, [class*="gameName"], [class*="title"]');
    return t ? (t.textContent || '').trim() : '';
  }
  async function listingGameTitle(appId) {
    try {
      const json = JSON.parse(await gmGet('https://store.steampowered.com/api/appdetails?appids=' + appId + '&filters=basic'));
      const d = json && json[appId] && json[appId].success && json[appId].data;
      return d && d.name ? d.name : '';
    } catch { return ''; }
  }

  const DOT_LABELS = { cracked: 'Cracked', removed: 'Protection removed', bypass: 'Hypervisor bypass', 'protected-old': 'Not cracked', 'protected-recent': 'Not cracked yet' };
  function statusInfo(data) {
    if (!data || data.missing) return null;
    const c = classify(data);
    return (c.key === 'cracked' || c.key === 'removed' || c.key === 'bypass' || c.key === 'protected-old' || c.key === 'protected-recent') ? c : null;
  }

  // One shared hover tooltip for every listing dot (the native title
  // attribute was too slow and carried no detail). Built once, repositioned
  // per dot, hidden on mouseleave. Text is set via textContent only.
  let dotTipEl = null;
  function dotTooltip() {
    if (!dotTipEl) {
      dotTipEl = document.createElement('div');
      dotTipEl.className = 'scs-dot-tip';
      dotTipEl.hidden = true;
      document.body.appendChild(dotTipEl);
    }
    return dotTipEl;
  }
  function hideDotTip() { if (dotTipEl) dotTipEl.hidden = true; }
  function showDotTip(dot, info, data) {
    const tip = dotTooltip();
    tip.dataset.status = info.key;
    tip.replaceChildren();
    const head = document.createElement('div');
    head.className = 'scs-dot-tip-head';
    head.textContent = info.label || DOT_LABELS[info.key] || 'Crack status';
    tip.appendChild(head);
    const sub = document.createElement('div');
    const who = englishGroupText(data);
    const dateText = data.pcgwRemovedDate ? `Removed ${data.pcgwRemovedDate}`
      : data.crack_date ? fmtDate(String(data.crack_date).slice(0, 10)) : '';
    const bits = [who && info.key === 'cracked' ? `by ${who}` : '', dateText].filter(Boolean);
    sub.textContent = bits.length ? bits.join(' · ') : (info.sub || '');
    if (sub.textContent) tip.appendChild(sub);
    tip.hidden = false;
    const r = dot.getBoundingClientRect();
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    tip.style.left = Math.max(8, Math.min(r.left, window.innerWidth - tw - 12)) + 'px';
    tip.style.top = (r.bottom + th + 14 <= window.innerHeight ? r.bottom + 8 : Math.max(8, r.top - th - 8)) + 'px';
  }

  function addDot(row, info, data) {
    if (row.querySelector('.scs-list-dot')) return;
    // Insert next to the title text itself: the span.title inside
    // .search_name (search), .gameListRowTitle (hub lists). Adding the
    // dot inside that span keeps it on the same line as the name.
    const host = row.querySelector('.title, .gameListRowTitle, .wishlist_name') || row;
    const dot = document.createElement('span');
    dot.className = 'scs-list-dot';
    dot.dataset.status = info.key;
    dot.setAttribute('aria-label', info.label || DOT_LABELS[info.key] || 'Crack status');
    dot.addEventListener('mouseenter', () => showDotTip(dot, info, data));
    dot.addEventListener('mouseleave', hideDotTip);
    host.insertBefore(dot, host.firstChild);
  }

  // Fast status for listing rows ONLY: cache, else GameStatus by slug.
  // The full fetchStatus() chain (CrackWatcher + CrackRelease + CS.RIN.RU
  // + PCGW-via-Wayback per game) is far too slow/heavy for a list of rows
  // and any stall/failure there left rows permanently dot-less. A row
  // dot only needs cracked/removed/bypass/protected at a glance. The
  // game-page button still runs the full chain and enriches the cache.
  // Note: a lite-cached entry has no pcgwRemovedText/rinUrl, so the full
  // path resolves those once on the game page (misses are never cached,
  // exactly like fetchStatus).
  async function fetchStatusLite(appId, title) {
    const cached = cacheGet(appId);
    if (cached) return cached;
    for (const slug of slugCandidates(title)) {
      try {
        const parsed = JSON.parse(await gmGet(`${API_BASE}/${slug}/`));
        if (parsed && (parsed.slug || parsed.title)) {
          cacheSet(appId, parsed);
          return parsed;
        }
      } catch { /* try next slug */ }
    }
    return { missing: true };
  }

  const LISTING_RETRY_MS = 20000;
  const LISTING_MAX_TRIES = 6;
  async function processRow(row) {
    const appId = listingAppId(row);
    if (!appId || row.querySelector('.scs-list-dot, .scs-list-pending')) return;
    // Retry budget per row element: a failed lookup unmarks the row so a
    // later scan (MutationObserver) can try again, but not in a hot loop.
    const tries = Number(row.dataset.scsTries || 0);
    const lastTry = Number(row.dataset.scsLastTry || 0);
    if (tries >= LISTING_MAX_TRIES || (tries > 0 && Date.now() - lastTry < LISTING_RETRY_MS)) return;
    row.dataset.scsAppid = appId;
    row.dataset.scsTries = String(tries + 1);
    row.dataset.scsLastTry = String(Date.now());
    const host = row.querySelector('.title, .gameListRowTitle, .wishlist_name, .search_name') || row;
    host.classList.add('scs-list-pending');
    try {
      // Prefer the title already on the page (no extra fetch), falling
      // back to the appdetails name only when the row has none.
      const title = listingTitle(row) || await listingGameTitle(appId);
      if (!title) return;
      const data = await fetchStatusLite(appId, title);
      const info = statusInfo(data);
      if (info) addDot(row, info, data);
    } catch (err) {
      console.warn('[Steam Crack Status] listing lookup failed', appId, err);
    } finally {
      // Always unmark: dots are keyed on .scs-list-dot, and a row that
      // got no dot (fetch miss / tracker miss) must be retryable by the
      // observer instead of being skipped forever.
      if (!row.querySelector('.scs-list-dot')) host.classList.remove('scs-list-pending');
    }
  }

  // Includes the Steam Delisted Search script's rows (.sds-delisted-row
  // is that script's ROW_CLASS — note the full name; ".sds-row" matched
  // nothing and v2.2.0's dots still never fired): those deliberately
  // avoid Steam's search_result_row class (so Steam's own re-rendering
  // doesn't wipe them) but carry data-ds-appid + a .title span, which
  // listingAppId/listingTitle already read. Without this the dot scan
  // never saw delisted rows at all.
  const LISTING_SELECTOR = '.search_result_row, .wishlist_row, .gameListRowItem, .gameListRow, a.sds-delisted-row[data-ds-appid]';
  async function initListings() {
    const scan = () => { document.querySelectorAll(LISTING_SELECTOR).forEach((r) => void processRow(r)); };
    scan();
    // Wishlist and search load/paginate rows via AJAX after first paint —
    // a one-shot scan misses everything that arrives later. Watch for new
    // rows and process them as they appear.
    let queued = false;
    const obs = new MutationObserver(() => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => { queued = false; scan(); });
    });
    obs.observe(document.body, { childList: true, subtree: true });
  }

  // CrackRelease (CrackWatch) game pages are WordPress posts at /{slug}/
  // with a bold status banner in the body text: "CRACKED AFTER N DAYS" /
  // "UNCRACKED N DAYS AND COUNTING" / hypervisor-bypass wording. Its data
  // can lag the others (it still showed F1 25 as uncracked after the
  // hypervisor bypass landed), so it is used ONLY as a last resort when
  // GameStatus and CrackWatcher both missed the game entirely.
  function crackReleaseUrl(title) {
    const bases = slugCandidates(title);
    // CrackRelease's own slug pattern drops ®/™ (f1-25), which is the
    // first slugify() candidate — not the letter variant.
    return bases.length ? `https://crackrelease.com/${bases[0]}/` : 'https://crackrelease.com/';
  }

  async function fetchCrackRelease(title) {
    for (const slug of slugCandidates(title)) {
      try {
        const html = await gmGet(`https://crackrelease.com/${slug}/`);
        if (!/<title[^>]*>[^<]*Crack Status/i.test(html)) continue; // WP 404 page
        const text = html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
        const banner = text.match(/CRACKED AFTER \d+ DAYS|UNCRACKED \d+ DAYS AND COUNTING/i)
          || (/hypervisor/i.test(text) && text.match(/.{0,60}hypervisor.{0,60}/i));
        if (!banner) return null;
        const statusText = typeof banner === 'string' ? banner : banner[0];
        // Only set has_hypervisor when hypervisor is THIS game's status,
        // not the site nav/footer mentions. The banner/title area check
        // above already scoped it; require bypass/hypervisor wording near
        // the game status, not merely somewhere on the page.
        const isBypass = /hypervisor/i.test(statusText) && !/CRACKED AFTER/i.test(statusText);
        return { statusText, url: `https://crackrelease.com/${slug}/`, isBypass };
      } catch { /* try next slug */ }
    }
    return null;
  }

  function gmGet(url) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: 'GET', url, timeout: 15000,
        onload: (r) => (r.status >= 200 && r.status < 300 ? resolve(r.responseText) : reject(new Error('HTTP ' + r.status))),
        onerror: reject, ontimeout: () => reject(new Error('timeout')),
      });
    });
  }

  function cacheGet(appId) {
    try {
      const all = JSON.parse(GM_getValue(CACHE_KEY, '{}') || '{}');
      const hit = all[appId];
      return hit && Date.now() - hit.ts < CACHE_MS ? hit.data : null;
    } catch { return null; }
  }
  function cacheSet(appId, data) {
    try {
      const all = JSON.parse(GM_getValue(CACHE_KEY, '{}') || '{}');
      all[appId] = { ts: Date.now(), data };
      // keep cache small: drop oldest beyond 300 entries
      const keys = Object.keys(all);
      if (keys.length > 300) keys.slice(0, keys.length - 300).forEach((k) => delete all[k]);
      GM_setValue(CACHE_KEY, JSON.stringify(all));
    } catch { /* private mode etc. — non-fatal */ }
  }

  async function fetchGameTitle(appId) {
    const fromPage = ($('#appHubAppName') || {}).textContent || document.title;
    const urlTitle = decodeURIComponent(location.pathname.split('/')[3] || '').replace(/_/g, ' ');
    try {
      const json = JSON.parse(await gmGet(`https://store.steampowered.com/api/appdetails?appids=${appId}&filters=basic`));
      const name = json && json[appId] && json[appId].success && json[appId].data && json[appId].data.name;
      if (name) return name;
    } catch { /* fall through */ }
    return (fromPage || urlTitle || '').trim();
  }

  // Slow best-effort enrichers (CS.RIN.RU topic + PCGW removal note).
  // They take seconds when they work and 15s timeouts when they don't,
  // so they must never gate the button's first paint: fetchStatus now
  // returns the fast cached/GameStatus data immediately and runs these
  // in the background, re-caching the enriched entry for the next view.
  // `onDone` lets init() repaint the button/panel once enrichment lands.
  // Cached entries created by the lite path (listing dots) lack the
  // pcgwRemovedText FIELD entirely — that absence is the marker that
  // the removal check still owes an answer, exactly as before.
  function kickBackgroundEnrichment(appId, title, data, onDone) {
    (async () => {
      let changed = false;
      try {
        if (data && !data.rinUrl) {
          const rin = await fetchRinTopic(title).catch(() => null);
          if (rin) { data.rinUrl = rin; changed = true; }
        }
        // v2.3.0: Online-Fix lookup — cracked/bypass games only (a
        // protected or DRM-removed game has no fix to find), and only
        // until it has been answered once ('onlineFix' in data, null
        // included, means checked). Classify first: corroborators may
        // have refined readable_status since the entry was cached.
        if (data && !data.missing && !('onlineFix' in data)) {
          const k = classify(data).key;
          if (k === 'cracked' || k === 'bypass') {
            const of = await fetchOnlineFix(title).catch(() => null);
            data.onlineFix = of; // null = checked, no confident match
            changed = true;
          }
        }
        // v2.3.1: entries cached by 2.3.0 have an onlineFix without
        // platform fields — re-fetch once (search + page) to learn it.
        if (data && !data.missing && data.onlineFix
          && !Object.prototype.hasOwnProperty.call(data.onlineFix, 'platform')) {
          const k = classify(data).key;
          if (k === 'cracked' || k === 'bypass') {
            const of = await fetchOnlineFix(title).catch(() => null);
            data.onlineFix = of;
            changed = true;
          }
        }
        if (data && !('pcgwRemovedText' in data)) {
          const protText = String(data.protections || '') + ' ' + String(data.readable_status || '');
          if (/denuvo/i.test(protText) || /crack/i.test(protText)) {
            const rem = await fetchPcgwRemoval(appId, title).catch(() => null);
            if (rem) { data.pcgwRemovedText = rem.removedText; data.pcgwRemovedDate = rem.removedDate; changed = true; }
          }
        }
      } catch { /* enrichment is best-effort */ }
      // Cache whenever the removal field is now present (resolved or
      // answered "no removal") so the background work runs once, not
      // on every page view. rinUrl-only changes keep the old caching.
      // Online-Fix follows the same rule via data.onlineFix presence.
      if (data && !data.missing && (changed || ('pcgwRemovedText' in data) || ('onlineFix' in data))) cacheSet(appId, data);
      if (onDone) { try { onDone(data, true); } catch { /* repaint is cosmetic */ } }
    })();
  }

  // Accept the resolved title string OR a promise for it (init()
  // starts the appdetails fetch before mount finishes, so the two run
  // in parallel; the first data we need is cached anyway for repeat
  // views, which needs no title at all).
  async function fetchStatus(appId, titleOrPromise, onEnriched) {
    const cached = cacheGet(appId);
    if (cached) {
      // Fast path: return what we have NOW, synchronously. The slow
      // one-off enrichers (rin topic / PCGW removal) run in the
      // background and repaint the button when they land — see
      // kickBackgroundEnrichment. Title promise is only awaited if
      // enrichment actually owes work.
      const needsRin = !cached.rinUrl;
      const needsRemoval = !('pcgwRemovedText' in cached)
        && (/denuvo/i.test(String(cached.protections || '') + ' ' + String(cached.readable_status || '')) || /crack/i.test(String(cached.protections || '') + ' ' + String(cached.readable_status || '')));
      // v2.3.1: 2.3.0-cached entries lack the platform fields — owe
      // one re-check so the "needs other store" note can appear.
      const needsOnlineFixPlat = (classify(cached).key === 'cracked' || classify(cached).key === 'bypass')
        && cached.onlineFix && !Object.prototype.hasOwnProperty.call(cached.onlineFix, 'platform');
      if (needsRin || needsRemoval || needsOnlineFixPlat) {
        (async () => {
          const title = await titleOrPromise;
          kickBackgroundEnrichment(appId, title, cached, onEnriched);
        })();
      }
      return cached;
    }
    const title = await titleOrPromise;
    let data = null;
    for (const slug of slugCandidates(title)) {
      try {
        const parsed = JSON.parse(await gmGet(`${API_BASE}/${slug}/`));
        if (parsed && (parsed.slug || parsed.title)) { data = parsed; break; }
      } catch { /* try next slug */ }
    }
    if (!data) data = { missing: true };
    // Never cache a "missing" result: a game that gets tracked tomorrow
    // would otherwise stay invisible for a full day (e.g. F1® 25 when
    // GameStatus added it after the first check).
    if (!data.missing) cacheSet(appId, data);
    // Corroborators (CrackWatcher, PCGW removal, CrackRelease last
    // resort, CS.RIN.RU topic) now run in the BACKGROUND and repaint
    // via onEnriched when they land, instead of gating the first
    // paint. GameStatus is the fast primary and already answers
    // has_hypervisor for the common bypass case; the rest only refine
    // (a PCGW removal note outranks stale cracked wording when it
    // arrives seconds later).
    kickBackgroundCorroborators(appId, title, data, onEnriched);
    return data;
  }

  // Background refinements after the fast GameStatus paint. Each is
  // best-effort; onDone repaints the button and re-caches the merged
  // entry (never caching a still-missing one).
  function kickBackgroundCorroborators(appId, title, data, onDone) {
    (async () => {
      try {
        const protText = String((data && data.protections) || '') + ' ' + String((data && data.readable_status) || '');
        const jobs = [];
        if (data && !data.missing && (/denuvo/i.test(protText) || /crack/i.test(protText))) {
          jobs.push(fetchPcgwRemoval(appId, title).catch(() => null).then((rem) => {
            if (rem && data && !data.missing) { data.pcgwRemovedText = rem.removedText; data.pcgwRemovedDate = rem.removedDate; }
          }));
        }
        jobs.push(fetchCrackWatcher(title).catch(() => null).then((cw) => {
          if (cw) {
            if (!data || data.missing) Object.assign(data, { missing: false });
            data.cwStatus = cw.statusText;
            data.cwUrl = cw.url;
            if (/bypass/i.test(cw.statusText)) data.has_hypervisor = true;
          }
        }));
        await Promise.allSettled(jobs);
        // Last resort: CrackRelease. Only consulted when nothing else
        // found the game (GameStatus + CrackWatcher both missed) — its
        // data can lag (F1 25 still "uncracked" there), so it never
        // overrides them.
        if (!data || data.missing) {
          const cr = await fetchCrackRelease(title).catch(() => null);
          if (cr) {
            Object.assign(data, { missing: false, crStatus: cr.statusText, crUrl: cr.url });
            if (/CRACKED AFTER/i.test(cr.statusText)) data.readable_status = cr.statusText;
            if (cr.isBypass) data.has_hypervisor = true;
          }
        }
        if (data && !data.rinUrl) {
          const rin = await fetchRinTopic(title).catch(() => null);
          if (rin) data.rinUrl = rin;
        }
        // v2.3.0: fresh (non-cached) entries: same cracked/bypass-only
        // Online-Fix lookup as the enrichment path, run after the
        // corroborators above so classify() sees the refined status.
        if (data && !data.missing && !('onlineFix' in data)) {
          const k = classify(data).key;
          if (k === 'cracked' || k === 'bypass') {
            const of = await fetchOnlineFix(title).catch(() => null);
            data.onlineFix = of; // null = checked, no confident match
          }
        }
      } catch { /* corroboration is best-effort */ }
      if (data && !data.missing) cacheSet(appId, data);
      if (onDone) { try { onDone(data, true); } catch { /* repaint is cosmetic */ } }
    })();
  }

  // CrackWatcher game pages are plain HTML (Next.js SSR): the status
  // headline ("Bypassed after N days with X Hypervisor", "Cracked …",
  // "Uncracked …") also appears in the <title>. Slug patterns verified
  // live: f1r-25 (® as r) — same candidates as GameStatus.
  async function fetchCrackWatcher(title) {
    for (const slug of slugCandidates(title)) {
      try {
        const html = await gmGet(`https://crackwatcher.com/game/${slug}`);
        const m = html.match(/<title[^>]*>([^<]*)/i);
        const t = m ? m[1].replace(/\s*\|\s*CrackWatcher\s*$/i, '').trim() : '';
        // Only accept a page whose headline is actually about this game:
        // "Is F1® 25 cracked? Bypassed …" / "Is X cracked? Cracked …".
        if (/cracked\?/i.test(t)) {
          const statusText = t.replace(/^Is\s+.+?\s+cracked\?\s*/i, '').trim();
          return { statusText, url: `https://crackwatcher.com/game/${slug}` };
        }
      } catch { /* try next slug */ }
    }
    return null;
  }

  // PCGamingWiki records Denuvo removals the crack trackers never
  // update: e.g. F1 2020 — "Denuvo Anti-Piracy DRM removed as of
  // September 30, 2021" — while GameStatus still shows a (nonsense)
  // "cracked in 2282 days by CODEX" entry and CrackWatcher echoes it.
  // The wiki page states, in its availability notes, "... DRM removed
  // as of <date>" when a publisher took the protection out. That
  // wording is the removal signal; nothing else on the page claims it.
  //
  // PCGamingWiki sits behind Cloudflare and returns 403 to script
  // fetches (GM_xmlhttpRequest included), so the live page can never
  // be read from here. The Wayback Machine has the same page archived
  // and serves it openly, so: resolve the app id to the wiki title via
  // the appid API *snapshot* is impossible (none archived) — instead
  // use the availability API against the wiki page URL we build from
  // the title we already have, then fetch that snapshot. If no
  // snapshot exists yet, fall back to the live textise via the reader
  // proxy; failing both, removal simply stays unset.
  async function fetchPcgwRemoval(appId, title) {
    const pageTitle = String(title || '')
      .replace(/[®™©]/g, '')
      .replace(/\s*-\s*.*$/, '')
      .trim()
      .replace(/\s+/g, '_');
    if (!pageTitle) return null;
    const pageUrl = `https://www.pcgamingwiki.com/wiki/${encodeURIComponent(pageTitle)}`;
    const parse = (html) => {
      if (!html) return null;
      const text = html
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ');
      const m = text.match(/DRM removed as of ([A-Za-z]+ \d{1,2}, \d{4})/i)
        || text.match(/([A-Za-z]+ DRM[^.]{0,60}removed[^.]{0,40})/i);
      return m ? { removedText: m[0], removedDate: m[1] } : null;
    };
    // 1) Wayback: availability API -> closest snapshot -> raw page.
    try {
      const avail = JSON.parse(await gmGet(`https://archive.org/wayback/available?url=${encodeURIComponent(pageUrl)}`));
      const snap = avail && avail.archived_snapshots && avail.archived_snapshots.closest;
      if (snap && snap.available && snap.url) {
        const rawUrl = snap.url.replace('/web/', '/web/').replace(/^(https?:\/\/web\.archive\.org\/web\/\d+)\//, '$1id_/');
        const found = parse(await gmGet(rawUrl));
        if (found) return found;
      }
    } catch { /* try reader proxy below */ }
    // 2) Reader proxy of the live page (may still hit Cloudflare).
    try {
      const found = parse(await gmGet(`https://r.jina.ai/${pageUrl}`));
      if (found) return found;
    } catch { /* give up quietly */ }
    return null;
  }

  /* Status classification -> { key, label, detail } */
  function classify(data) {
    if (!data || data.missing) return { key: 'unknown', label: 'Crack Status', sub: 'Not in database' };
    const status = String(data.readable_status || '').toLowerCase();
    const prot = String(data.protections || '').toUpperCase();
    const crackDate = data.crack_date || '';
    const release = data.release_date || '';

    // Bypass sources describe F1® 25 differently: GameStatus keeps the
    // "Cracked in N days" date and adds has_hypervisor=true (hacked_groups
    // mentions the Hypervisor); CrackWatcher titles it "Bypassed … with
    // DenuvOwO Hypervisor". All of these mean bypass, not a full crack —
    // so check them before the plain "cracked" test below.
    const groupText = String(data.hacked_groups || '') + ' ' + String(data.hacked_groups_en || '');
    const isBypass = data.has_hypervisor === true
      || /hypervisor|bypass/i.test(groupText)
      || /bypass/i.test(status)
      || (data.cwStatus && /bypass/i.test(data.cwStatus));
    if (isBypass) {
      const who = (groupText.match(/[\wÀ-ÖØ-öø-ÿ]+(?:\s[\wÀ-ÖØ-öø-ÿ]+)?\s+Hypervisor/i) || [])[0]
        || (data.cwStatus && data.cwStatus.match(/with\s+(.+?)(?:\s+on\s+|\s*$)/i)?.[1])
        || 'Hypervisor';
      return { key: 'bypass', label: 'Hypervisor Bypass', sub: `${who.trim()} · ${data.readable_status || prot}` };
    }
    // Protection-removed wins over cracker wording: when the publisher
    // took the protection out, the trackers often still carry a stale
    // "cracked" entry (F1 2020: GameStatus claims CODEX cracked it
    // 2,282 days after release, a year after Codemasters actually
    // removed Denuvo). PCGamingWiki's removal note is the signal —
    // check it before any cracked test, after the bypass test (a
    // bypassed game is still protected; a removed one is not).
    const removedText = `${data.pcgwRemovedText || ''} ${data.readable_status || ''}`;
    if (/drm removed|protection removed|denuvo removed/i.test(removedText)) {
      return { key: 'removed', label: 'Protection Removed', sub: data.pcgwRemovedDate ? `Removed ${data.pcgwRemovedDate}` : (data.readable_status || 'Protection removed') };
    }
    if (/drm[- ]?free|gog/.test(prot) && /crack|drm-free/.test(status)) return { key: 'cracked', label: 'DRM-Free', sub: data.readable_status || 'No DRM' };
    if (crackDate || /\bcracked\b/.test(status)) return { key: 'cracked', label: 'Cracked', sub: data.readable_status || ('Cracked ' + crackDate) };
    if (/bypass/.test(status)) return { key: 'bypass', label: 'Bypass Available', sub: data.readable_status };
    if (data.cwStatus && /crack/i.test(data.cwStatus) && !/uncrack/i.test(data.cwStatus)) return { key: 'cracked', label: 'Cracked', sub: data.cwStatus };
    // CrackRelease (last resort only — see fetchStatus): "CRACKED AFTER N DAYS"
    if (data.crStatus && /CRACKED AFTER/i.test(data.crStatus)) return { key: 'cracked', label: 'Cracked', sub: data.crStatus };
    if (data.crStatus && /UNCRACKED/i.test(data.crStatus)) return { key: 'protected-old', label: 'Not Cracked', sub: data.crStatus };
    if (prot && prot !== 'NONE') {
      const ageDays = release ? Math.floor((Date.now() - new Date(release)) / 864e5) : 0;
      return {
        key: ageDays > 30 ? 'protected-old' : 'protected-recent',
        label: 'Not Cracked',
        sub: prot + (release ? ` · ${ageDays}d since release` : ''),
      };
    }
    return { key: 'unknown', label: 'Crack Status', sub: data.readable_status || 'Unknown' };
  }

  function fmtDate(iso) {
    if (!iso) return '—';
    const d = new Date(iso + 'T00:00:00');
    return isNaN(d) ? iso : d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  }
  function daysBetween(a, b) {
    if (!a || !b) return null;
    const n = Math.round((new Date(b) - new Date(a)) / 864e5);
    return n >= 0 ? n : null;
  }

  /* ------------------------------------------------------------------ */
  /* Styles — matched to Steam's header / apphub buttons                 */
  /* (same slate-blue buttons as "Community Hub" / "Restart Steam")      */
  /* ------------------------------------------------------------------ */

  GM_addStyle(`
    /* Button appearance comes entirely from cloning Steam's own
       Community Hub anchor (see mount()) — do not set display, height,
       padding, font, or background on .scs-btn or its inner span, or it
       stops matching the native buttons. Only spacing + dot are ours. */
    /* Wrapper sits in Steam's button row; the panel mounts inside the
       wrapper, NOT inside the <a> — nested anchors are invalid HTML and
       the button's click handler would swallow panel-link clicks. */
    .scs-wrap { position: relative; display: inline-flex; }
    .scs-dot {
      display: inline-block; width: 8px; height: 8px; border-radius: 50%;
      vertical-align: middle; margin-right: 7px; box-sizing: border-box;
      background: #8f98a0; box-shadow: 0 0 0 1px rgba(0,0,0,.5);
    }
    .scs-btn[data-status="cracked"] .scs-dot { background: #beee11; box-shadow: 0 0 6px rgba(190,238,17,.8); }
    .scs-btn[data-status="removed"] .scs-dot { background: #67c1f5; box-shadow: 0 0 6px rgba(103,193,245,.8); }
    .scs-btn[data-status="bypass"] .scs-dot  { background: #ffb321; }
    .scs-btn[data-status="protected-old"] .scs-dot { background: #f87171; }
    .scs-btn[data-status="protected-recent"] .scs-dot { background: #ffb321; }
    .scs-btn[data-status="loading"] .scs-dot { background: transparent; border: 2px solid rgba(103,193,245,.3); border-top-color: #67c1f5; animation: scs-spin .7s linear infinite; }
    @keyframes scs-spin { to { transform: rotate(360deg); } }
    /* First paint is in, but background corroborators may still refine
       it: pulse the status dot (colour stays the current answer) and
       the label carries a trailing ellipsis while this is set. paint()
       in init() toggles data-pending and clears it on the final repaint. */
    .scs-btn[data-pending="1"] .scs-dot { animation: scs-pulse 1.1s ease-in-out infinite; }
    @keyframes scs-pulse { 0%, 100% { opacity: 1; } 50% { opacity: .3; } }

    /* Panel is DROPDOWN by default; .scs-panel-up flips it above the
       button when there isn't room below (tall panels on short pages /
       the button near the bottom edge used to get clipped). Max-height +
       scroll is the hard backstop so it can never run off-screen. */
    .scs-panel {
      position: absolute; top: calc(100% + 6px); right: 0; width: 330px; z-index: 1000;
      max-height: calc(100vh - 24px); overflow-y: auto; overscroll-behavior: contain;
      background: linear-gradient(180deg, #1b2838, #16202d); border: 1px solid #000; border-radius: 3px;
      box-shadow: 0 8px 24px rgba(0,0,0,.7), inset 0 1px #ffffff14; color: #c7d5e0;
      font: 12px/1.5 "Motiva Sans", Arial, sans-serif; text-align: left; cursor: default;
    }
    .scs-panel-up { top: auto; bottom: calc(100% + 6px); }
    .scs-panel-head { padding: 10px 12px 8px; border-bottom: 1px solid rgba(255,255,255,.08); }
    .scs-panel-title { color: #fff; font-size: 14px; font-weight: 700; line-height: 1.3; }
    .scs-panel-sub { color: #8f98a0; font-size: 11px; margin-top: 2px; }
    .scs-rows { padding: 8px 12px; }
    .scs-row { display: grid; grid-template-columns: 96px 1fr; gap: 8px; margin-bottom: 4px; }
    .scs-row:last-child { margin-bottom: 0; }
    .scs-label { color: #8f98a0; font-size: 11px; }
    .scs-value { color: #dcdedf; word-break: break-word; }
    .scs-value-good { color: #beee11; } .scs-value-warn { color: #ffb321; } .scs-value-bad { color: #ff8a8a; }
    .scs-links { padding: 8px 12px 12px; border-top: 1px solid #000; background: rgba(0,0,0,.25); display: flex; flex-direction: column; gap: 6px; }
    .scs-link {
      display: block; padding: 7px 10px; border-radius: 2px; text-decoration: none; text-align: center;
      background: linear-gradient(to bottom, #3d4450 5%, #2c313a 95%); color: #fff;
      font: 700 12px/1.4 "Motiva Sans", Arial, sans-serif; box-shadow: 0 0 0 1px rgba(0,0,0,.5);
    }
    .scs-link:hover { filter: brightness(1.15); color: #fff; }
    .scs-link-primary { background: linear-gradient(to bottom, #66c0f4 5%, #417a9b 95%); text-shadow: 0 1px 1px rgba(0,0,0,.3); }
    .scs-note { color: #8f98a0; font-size: 11px; padding: 0 12px 10px; }
  .scs-note:empty { display: none; }
    /* Listing dots */
    .scs-list-dot { display: inline-block; width: 10px; height: 10px; border-radius: 50%; margin-right: 8px; vertical-align: middle; background: #8f98a0; box-shadow: 0 0 0 1px rgba(0,0,0,.5); flex: none; }
    .scs-list-dot[data-status="cracked"] { background: #beee11; box-shadow: 0 0 6px rgba(190,238,17,.8); }
    .scs-list-dot[data-status="removed"] { background: #67c1f5; box-shadow: 0 0 6px rgba(103,193,245,.8); }
    .scs-list-dot[data-status="bypass"], .scs-list-dot[data-status="protected-recent"] { background: #ffb321; }
    .scs-list-dot[data-status="protected-old"] { background: #f87171; }
    /* Listing-dot hover tooltip (one shared element, see showDotTip) */
    .scs-dot-tip { position: fixed; z-index: 999999; max-width: 280px; padding: 8px 11px; border-radius: 3px;
      background: rgba(23,26,33,.97); border: 1px solid #000; box-shadow: 0 4px 16px rgba(0,0,0,.6);
      color: #c7d5e0; font: 12px/1.45 "Motiva Sans", Arial, sans-serif; pointer-events: none; }
    .scs-dot-tip-head { font-weight: 700; color: #fff; margin-bottom: 2px; }
    .scs-dot-tip[data-status="cracked"] .scs-dot-tip-head { color: #beee11; }
    .scs-dot-tip[data-status="removed"] .scs-dot-tip-head { color: #67c1f5; }
    .scs-dot-tip[data-status="bypass"] .scs-dot-tip-head,
    .scs-dot-tip[data-status="protected-recent"] .scs-dot-tip-head { color: #ffb321; }
    .scs-dot-tip[data-status="protected-old"] .scs-dot-tip-head { color: #f87171; }
  `);

  /* ------------------------------------------------------------------ */
  /* UI                                                                  */
  /* ------------------------------------------------------------------ */

  function findAnchor() {
    // Primary: next to "Community Hub" / "Store Page" on game pages —
    // the same button row shown in your screenshot.
    const panel = $('.apphub_OtherSiteInfo');
    if (panel) return { parent: panel, before: panel.firstElementChild };
    // Fallback: game header content block
    const header = $('.apphub_HomeHeaderContent');
    if (header) return { parent: header, before: null };
    return null;
  }

  function findCluster() {
    // The native button(s) we sit beside: "Community Hub" on store pages,
    // "Store Page" on community hubs. Used both as the insertion parent
    // and as the template to clone, so sizing can never drift.
    const panel = $('.apphub_OtherSiteInfo');
    if (!panel) return null;
    const nativeBtn = panel.querySelector('a.btnv6_blue_hoverfade, a[class*="btnv6_"], a');
    return { panel, nativeBtn };
  }

  // Fallback template: build the same Steam button from scratch when the
  // native anchor can't be found/cloned (different Steam layout variant).
  function makeSteamButton() {
    const btn = document.createElement('a');
    btn.className = 'btnv6_blue_hoverfade btn_medium';
    btn.innerHTML = '<span></span>';
    return btn;
  }

  // GameStatus returns hacked_groups in Russian and hacked_groups_en in
  // English — always prefer the English field, strip any surrounding
  // explanation, and never show Cyrillic. Falls back to a short generic
  // label if both are missing/Cyrillic-only.
  function englishGroupText(data) {
    const en = String(data.hacked_groups_en || '').trim();
    if (en && !/[Ѐ-ӿ]/.test(en)) return en.split(/\s+(?:—|--|-|–)\s+/)[0].trim() || en;
    const raw = String(data.hacked_groups || '').trim();
    if (raw && !/[Ѐ-ӿ]/.test(raw)) return raw.split(/\s+(?:—|--|-|–)\s+/)[0].trim() || raw;
    if (/bypass/i.test(String(data.readable_status || '')) || data.has_hypervisor === true) return 'DenuvOwO Hypervisor (bypass)';
    return '—';
  }

  function buildPanel(appId, data, status, title) {
    const days = daysBetween(data.release_date, data.crack_date);
    // v2.3.0: Online-Fix row — present only when the lookup was
    // actually run (cracked/bypass). 'onlineFix' in data with null
    // means checked-and-not-found; absence means never checked (e.g.
    // a listing-lites entry opened on the game page before the
    // background check lands) → row omitted rather than guessing.
    // v2.3.1: when the fix page's "Play via" platform is another
    // store (no Steam), the row says so — the fix is for that
    // store's version of the game, not the Steam one on this page.
    const of = data.onlineFix;
    const ofRow = (!data.missing && ('onlineFix' in data))
      ? ['Online-Fix', of
        ? (of.official ? 'Official servers (Online-Fix)' : 'Fix page found (Online-Fix)')
          + (of.needsOtherStore && of.platform ? ' · needs ' + of.platform + ' version' : '')
        : 'Not found']
      : null;
    const ofPlatformRow = (of && of.platform && !of.needsOtherStore)
      ? ['Online-Fix via', of.platform] : null;
    const rows = data.missing ? [] : [
      ...(ofRow ? [ofRow] : []),
      ...(ofPlatformRow ? [ofPlatformRow] : []),
      ['Status', data.readable_status || status.sub || '—'],
      ['Protection', data.protections || '—'],
      ['Cracked by', englishGroupText(data)],
      ['Released', fmtDate(data.release_date)],
      ['Cracked', data.crack_date ? fmtDate(data.crack_date) + (days != null ? ` (${days} day${days === 1 ? '' : 's'} after release)` : '') : 'Not yet'],
      ['Steam App', appId],
    ].filter(([, v]) => v && v !== '—');

    const valueCls = status.key === 'cracked' ? 'scs-value-good'
      : status.key === 'removed' ? 'scs-value-good'
      : status.key === 'bypass' || status.key === 'protected-recent' ? 'scs-value-warn'
      : status.key === 'protected-old' ? 'scs-value-bad' : '';

    const wrap = document.createElement('div');
    wrap.className = 'scs-panel';
    wrap.innerHTML = `
      <div class="scs-panel-head">
        <div class="scs-panel-title"></div>
        <div class="scs-panel-sub"></div>
      </div>
      <div class="scs-rows">${rows.map(([k, v]) =>
        `<div class="scs-row"><span class="scs-label">${k}</span><span class="scs-value ${k === 'Status' ? valueCls : ''}"></span></div>`).join('')}
      </div>
      <div class="scs-links"></div>`;
    wrap.querySelector('.scs-panel-title').textContent = data.title || document.title;
    wrap.querySelector('.scs-panel-sub').textContent = data.missing ? 'No entry on GameStatus.info yet' : status.label;
    wrap.querySelectorAll('.scs-value').forEach((el, i) => { el.textContent = rows[i][1]; });

    const linksBox = wrap.querySelector('.scs-links');
    for (const link of extraLinks(appId, data.missing ? null : data, title)) {
      const a = document.createElement('a');
      a.className = 'scs-link' + (link.primary ? ' scs-link-primary' : '');
      a.href = link.href; a.target = '_blank'; a.rel = 'noopener';
      a.textContent = link.label;
      // Open via GM_openInTab and never let the click reach the button
      // handler (belt: stopPropagation on the event; braces: real tab).
      a.addEventListener('click', (ev) => {
        ev.preventDefault(); ev.stopPropagation();
        GM_openInTab(link.href, { active: true, insert: true });
      });
      linksBox.appendChild(a);
    }
    return wrap;
  }

  function mount(appId) {
    if ($('.scs-btn')) return $('.scs-btn');
    const cluster = findCluster();
    const anchor = cluster ? { parent: cluster.panel, before: cluster.nativeBtn } : findAnchor();
    if (!anchor || !anchor.parent) return null; // header not rendered yet — retry loop handles it

    // Build our button FRESH with the same classes Steam uses — never clone
    // the native node. Cloning copies every attribute the other extension
    // (PCGamingWiki tooltip) hooks its hover note onto the native button,
    // and our clone showed that note too. A fresh node with identical
    // classes/span looks the same and carries none of that baggage.
    const btn = makeSteamButton();
    btn.classList.add('scs-btn');

    // Wrapper SPAN holds button + panel. Panel must NOT live inside the
    // <a>: nested anchors are invalid HTML and link clicks get swallowed
    // by the button's own toggle handler (that made every panel link dead).
    // Wrapper also carries the measured gap so spacing mirrors Steam's row:
    //  - flex row: copy the container's column-gap as margins both sides
    //  - whitespace row: whitespace text nodes both sides (below)
    const wrapEl = document.createElement('span');
    wrapEl.className = 'scs-wrap';
    // Shield hover events from bubbling to page-level listeners another
    // extension may use to attach its note (stopPropagation on mouseover).
    for (const ev of ['mouseover', 'mouseenter', 'mousemove']) {
      btn.addEventListener(ev, (e) => e.stopPropagation(), true);
    }
    wrapEl.appendChild(btn);

    const panelParent = anchor.parent;
    const csPanel = getComputedStyle(panelParent);
    const flexGap = parseFloat(csPanel.columnGap) || parseFloat(csPanel.gap) || 0;
    // Native buttons may also carry their own margins (rare) — mirror them.
    let marginLeft = 0, marginRight = 0;
    if (cluster && cluster.nativeBtn) {
      const cs = getComputedStyle(cluster.nativeBtn);
      marginLeft = parseFloat(cs.marginLeft) || 0;
      marginRight = parseFloat(cs.marginRight) || 0;
    }
    if (flexGap) {
      wrapEl.style.marginLeft = flexGap + 'px';
      wrapEl.style.marginRight = flexGap + 'px';
    } else {
      if (marginLeft) wrapEl.style.marginLeft = marginLeft + 'px';
      if (marginRight) wrapEl.style.marginRight = marginRight + 'px';
    }

    btn.dataset.status = 'loading';
    // Defensive: strip anything inherited that another extension could
    // key a tooltip/hover note on (fresh node, but cheap insurance).
    for (const attr of [...btn.attributes].map((a) => a.name)) {
      if (/^data-(tooltip|ds-|pcgw|hub-|panel)/i.test(attr)) btn.removeAttribute(attr);
    }
    // Placeholder href points at this very page, never an external
    // site: if a click ever slips past the interceptor (e.g. before
    // JS wires it up, or a middle-click) it must not navigate away.
    // Replaced with the game's GameStatus slug once data loads.
    btn.href = location.href;
    btn.target = '_blank'; btn.rel = 'noopener';
    btn.removeAttribute('data-panel');
    // Keep Steam's outer <span> (btn_medium sizing lives on it) untouched
    // except its contents: inline dot + text, so line-height is unchanged.
    const outerSpan = btn.querySelector(':scope > span') || btn;
    outerSpan.innerHTML = '<span class="scs-dot"></span><span class="scs-label-text">Crack Status…</span>';
    btn.title = 'Crack / protection status for this game';

    let panel = null;
    btn.addEventListener('click', (ev) => {
      ev.preventDefault(); ev.stopPropagation();
      if (panel) { panel.remove(); panel = null; return; }
      if (!btn._data) return; // still loading: swallow the click, open nothing
      panel = buildPanel(appId, btn._data, btn._status, btn._title);
      wrapEl.appendChild(panel); // in wrapper, OUTSIDE the anchor
      // Flip ABOVE the button when the panel wouldn't fit below it
      // (tall panel near the bottom edge used to be clipped off-screen).
      // Panel height is measured after append; max-height CSS is the
      // backstop so it scrolls instead of overflowing either way.
      const btnRect = btn.getBoundingClientRect();
      const spaceBelow = window.innerHeight - btnRect.bottom;
      const spaceAbove = btnRect.top;
      if (panel.scrollHeight > spaceBelow && spaceAbove > spaceBelow) panel.classList.add('scs-panel-up');
      const close = (e) => { if (!wrapEl.contains(e.target)) { panel.remove(); panel = null; document.removeEventListener('click', close); } };
      setTimeout(() => document.addEventListener('click', close), 0);
    });

    // Insert wrapper before the native button.
    if (anchor.before) panelParent.insertBefore(wrapEl, anchor.before);
    else panelParent.appendChild(wrapEl);

    // Whitespace-separated row (no flex gap): add a whitespace text node
    // on BOTH sides (old code only did the left side — the uneven gap).
    if (!flexGap) {
      const parent = wrapEl.parentNode;
      if (parent) {
        const prevSib = wrapEl.previousSibling;
        if (prevSib && prevSib.nodeType === 1) parent.insertBefore(document.createTextNode(' '), wrapEl);
        const nextSib = wrapEl.nextSibling;
        if (nextSib && nextSib.nodeType === 1) parent.insertBefore(document.createTextNode(' '), wrapEl.nextSibling);
      }
    }
    return btn;
  }

  /* ------------------------------------------------------------------ */
  /* Main                                                                */
  /* ------------------------------------------------------------------ */

  async function init() {
    const appId = getAppId();
    if (!appId) return;

    // Wait briefly for Steam's header to render, then mount the button.
    let btn = null;
    for (let i = 0; i < 20 && !btn; i++) {
      btn = mount(appId);
      if (!btn) await new Promise((r) => setTimeout(r, 250));
    }
    if (!btn) return;

    // Title fetch and status fetch start together (neither waits for
    // the other): the appdetails call used to serialize ~a network
    // round-trip in front of everything else. fetchStatus takes the
    // title promise and awaits it internally.
    const titlePromise = fetchGameTitle(appId);
    // paint() renders whatever data is current; fetchStatus returns the
    // fast total (cache / GameStatus) immediately and the slow enrichers
    // (CS.RIN.RU topic, PCGW removal) repaint via onEnriched when done.
    let resolvedTitle = '';
    let pending = true; // until a paint arrives with done=true
    const paint = (d, done = false) => {
      if (!d) return;
      const status = classify(d);
      btn._data = d; btn._status = status; btn._title = resolvedTitle || d.title || '';
      btn.dataset.status = status.key;
      btn.dataset.pending = done ? '0' : (pending ? '1' : '0');
      if (done) pending = false;
      const lbl = btn.querySelector('.scs-label-text');
      if (lbl) lbl.textContent = status.label + (btn.dataset.pending === '1' ? '…' : '');
      btn.title = `${status.label}${status.sub ? ' — ' + status.sub : ''} · click for details`;
      if (d && d.slug) btn.href = `https://gamestatus.info/${d.slug}/`;
    };
    titlePromise.then((t) => { resolvedTitle = t; btn._title = t; }).catch(() => {});
    const data = await fetchStatus(appId, titlePromise, paint);
    paint(data); // not done: background corroborators may still refine this
  }

  if (typeof GM_registerMenuCommand === 'function') {
    GM_registerMenuCommand('Steam Crack Status: clear cache', () => {
      GM_setValue(CACHE_KEY, '{}');
      location.reload();
    });
  }

  const onGamePage = /\/app\/\d+/.test(location.pathname);
  const run = onGamePage ? init() : initListings();
  run.catch((err) => console.warn('[Steam Crack Status]', err));
})();
