// ==UserScript==
// @name         SteamDB Search Bar
// @namespace    https://github.com/LvSpook
// @version      1.1.0
// @description  Adds a second search bar beside Steam's own that searches SteamDB. Typing a term and pressing Enter opens SteamDB's search results in a new tab — nothing is fetched, scraped or automated; you click through to the store page from SteamDB yourself. Optional "delisted only" toggle narrows results to games (SteamDB has no delisted filter of its own).
// @author       Luke V
// @license      MIT
// @downloadURL  https://raw.githubusercontent.com/LvSpook/LvS-Userscripts/main/steamdb-search-bar.user.js
// @updateURL    https://raw.githubusercontent.com/LvSpook/LvS-Userscripts/main/steamdb-search-bar.user.js
// @match        https://store.steampowered.com/*
// @grant        none
// @run-at       document-idle
// @noframes
// ==/UserScript==

(function () {
  'use strict';

  /* ------------------------------------------------------------------ */
  /* What this is (and isn't)                                            */
  /* ------------------------------------------------------------------ */

  // An extra search box beside Steam's own. Pressing Enter performs
  // a REAL form submission to https://steamdb.info/search/ in a new
  // tab — the browser navigates there exactly as if you had typed
  // the URL yourself. This script never fetches, parses or renders
  // anything from SteamDB, sends no automated requests, and cannot
  // be used to crawl it: SteamDB's FAQ forbids scraping/crawling,
  // and this design makes that technically impossible from here.
  // From SteamDB's results you use the site's own Store button/link
  // to reach the game's Steam page yourself.
  //
  // Delisted filter: SteamDB's search page offers App Type and
  // Category filters but NO "removed/delisted only" option (checked
  // 2026-12-14 against the live search page and docs; an old
  // category=777 URL that floats around forums is Valve's 2018
  // "low confidence" fake-games mark, not delisted games). So the
  // toggle below can only narrow to type=game — it cannot hide
  // still-listed games, and the checkbox is labelled honestly.
  // SteamDB marks removed apps in its results ("Removed from
  // store" in the history feed per app), which you spot there.

  const FORM_CLASS = 'sdsdb-form';
  const TOGGLE_KEY = 'sdsdb_delisted_only';

  function buildForm() {
    const form = document.createElement('form');
    form.className = FORM_CLASS;
    form.method = 'GET';
    form.action = 'https://steamdb.info/search/';
    form.target = '_blank'; // keep the Steam tab where it is
    form.setAttribute('autocomplete', 'off');
    // SteamDB's search parameter is q (their search page reads ?q=).
    form.setAttribute('accept-charset', 'utf-8');

    const input = document.createElement('input');
    input.type = 'text';
    input.name = 'q';
    input.placeholder = 'Search SteamDB…';
    input.title = 'Search SteamDB (opens steamdb.info/search in a new tab)';
    input.setAttribute('aria-label', 'Search SteamDB');
    input.maxLength = 128;

    const button = document.createElement('button');
    button.type = 'submit';
    button.textContent = 'SteamDB';
    button.title = 'Search SteamDB';

    // Delisted toggle — a real checkbox in the form. When checked,
    // hidden fields pin SteamDB's App Search to games only
    // (a=app, type=1). Unchecked = plain q search (all apps).
    // Persisted in localStorage so it stays how you left it.
    const label = document.createElement('label');
    label.className = 'sdsdb-toggle';
    label.title = 'Narrow SteamDB results to games only. SteamDB has no delisted-only filter; removed games are marked in its results.';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.className = 'sdsdb-toggle-box';
    try { box.checked = localStorage.getItem(TOGGLE_KEY) === '1'; } catch (e) { /* private mode */ }
    label.appendChild(box);
    label.appendChild(document.createTextNode(' delisted only'));

    const applyToggle = () => {
      for (const name of ['a', 'type']) {
        const old = form.querySelector('input[name="' + name + '"]');
        if (old) old.remove();
      }
      if (box.checked) {
        const a = document.createElement('input');
        a.type = 'hidden'; a.name = 'a'; a.value = 'app';
        const t = document.createElement('input');
        t.type = 'hidden'; t.name = 'type'; t.value = '1';
        form.appendChild(a); form.appendChild(t);
      }
      try { localStorage.setItem(TOGGLE_KEY, box.checked ? '1' : '0'); } catch (e) { /* ignore */ }
    };
    box.addEventListener('change', applyToggle);
    applyToggle();

    form.appendChild(input);
    form.appendChild(button);
    form.appendChild(label);
    return form;
  }

  // Anchor strategy, in order:
  // 1. The search page's own search bar (.searchbar_left) — static
  //    server-rendered HTML, present on every /search page. The form
  //    is inserted right after it, so the two bars sit side by side.
  // 2. The global header (#global_header .content) — present on all
  //    store pages. Steam's header is React-rendered, so the search
  //    box there arrives via JS; we append our form into the header
  //    content row, after the logo/nav, which works whether or not
  //    Steam's own search box has rendered yet.
  // If neither anchor exists yet, retry briefly (Steam re-renders
  // its header asynchronously) before giving up for that page.
  function anchors() {
    const list = [];
    const searchbar = document.querySelector('.searchbar_left');
    if (searchbar) list.push({ kind: 'searchbar', el: searchbar });
    const header = document.querySelector('#global_header .content');
    if (header) list.push({ kind: 'header', el: header });
    return list;
  }

  function mount() {
    if (document.querySelector('.' + FORM_CLASS)) return; // already mounted
    const form = buildForm();
    for (const { kind, el } of anchors()) {
      if (kind === 'searchbar') {
        // Sit immediately to the right of Steam's own search input,
        // inside the same flex-ish search area.
        el.parentNode.insertBefore(form, el.nextSibling);
        form.classList.add('sdsdb-inline');
        return true;
      }
      // header: append into the header content row.
      el.appendChild(form);
      form.classList.add('sdsdb-header');
      return true;
    }
    return false;
  }

  let tries = 0;
  const iv = setInterval(() => {
    tries++;
    if (mount()) { clearInterval(iv); return; }
    if (tries >= 20) clearInterval(iv); // ~10s of retries against slow header renders
  }, 500);

  /* ------------------------------------------------------------------ */
  /* Styles — sized/toned to sit next to Steam's own search UI           */
  /* ------------------------------------------------------------------ */

  const style = document.createElement('style');
  style.textContent = `
    .${FORM_CLASS} { display: inline-flex; align-items: stretch; gap: 0; vertical-align: middle; }
    .${FORM_CLASS} input[type="text"] {
      background: #316282; color: #fff; border: 1px solid #1b3d55;
      border-radius: 3px 0 0 3px; padding: 6px 8px; font-size: 13px;
      width: 180px; outline: none;
    }
    .${FORM_CLASS} input[type="text"]::placeholder { color: #9db8cc; }
    .${FORM_CLASS} input[type="text"]:focus { background: #3f7596; }
    .${FORM_CLASS} button {
      background: #5c7e10; color: #d2e552; border: 1px solid #425e08;
      border-radius: 0 3px 3px 0; padding: 6px 10px; font-size: 12px;
      font-weight: bold; cursor: pointer;
    }
    .${FORM_CLASS} button:hover { background: #6e9318; color: #eeffb0; }
    .${FORM_CLASS} .sdsdb-toggle {
      display: inline-flex; align-items: center; gap: 4px; margin-left: 8px;
      color: #c7d5e0; font-size: 12px; cursor: pointer; white-space: nowrap;
    }
    .${FORM_CLASS} .sdsdb-toggle-box { accent-color: #5c7e10; cursor: pointer; }
    /* Search-page placement: beside Steam's bar */
    .${FORM_CLASS}.sdsdb-inline { margin-left: 8px; }
    /* Header placement: floated right inside the header row */
    .${FORM_CLASS}.sdsdb-header { float: right; margin-top: 8px; margin-left: 12px; }
  `;
  (document.head || document.documentElement).appendChild(style);
})();
