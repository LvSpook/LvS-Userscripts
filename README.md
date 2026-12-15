# Userscripts by LvS

Browser userscripts for Chrome, Edge and Brave, installed with
[Tampermonkey](https://www.tampermonkey.net/) or Violentmonkey. This repo is
the home for scripts that live in the browser and do one job well, each in
its own file at the top level so it can be installed straight from the repo.

**Install page:** <https://lvspook.github.io/LvS-Userscripts/> — every script
here links to its raw file from that page, and new scripts get a card there
when they land.

## Steam Crack Status

`steam-crack-status.user.js` puts a Steam-styled status button beside the
Community Hub and wishlist buttons on Steam game pages. The button carries
the cracked / bypassed / protected state at a glance, and clicking it opens a
small panel with the protection, who cracked it, the release and crack dates,
a link to the game's CS.RIN.RU topic, and — for cracked or bypassed games —
an Online-Fix row saying whether a multiplayer fix exists and which store's
version it needs.

### Install

1. Install [Tampermonkey](https://www.tampermonkey.net/) or Violentmonkey.
2. Open the
   [raw file](https://raw.githubusercontent.com/LvSpook/LvS-Userscripts/main/steam-crack-status.user.js)
   and accept the install, or create a new script and paste the file in.

### How it works

- **Status comes from the trackers, not from a download.** GameStatus.info
  is the primary source; CrackWatcher corroborates bypasses it may spell
  differently, and CrackRelease is only consulted when nothing else has the
  game. A live bypass or crack report wins over a stale "uncracked" result.
- **The panel is Steam's own button, cloned.** Where the native Community
  Hub anchor is available the script clones it, so spacing and styling match
  the row it sits in; the click opens a panel hung off a wrapper span, never
  inside the anchor, so panel links always reach the browser.
- **Panel link 1: the CS.RIN.RU topic.** The script resolves the
  game's real topic live in your logged-in browser by searching the forum
  newest-first and accepting only a topic whose title contains the full
  game name. Leftovers and pinned topics elsewhere on the search page are
  ignored, and when nothing matches exactly the panel falls back to the
  sorted search page rather than risking a wrong topic.
- **Panel link 2: Online-Fix (cracked / bypassed games only).** A strict
  slug match searches Online-Fix and reports whether the game is filed
  under `/games/officialservers/`, has a normal fix page, or isn't found.
  The fix page's own "Play via" platform field is read too: when it names
  no Steam, the panel and button say which other store's version the fix
  needs (Palworld's official-servers fix is Microsoft Store only). It is
  cached alongside the status entry, runs in the background like the other
  checks, and is skipped for protected or DRM-removed games.
- **Cracked-by is shown in English only.** GameStatus returns the cracking
  group in Russian (with an English field alongside); the panel always
  prefers the English name and never prints Cyrillic.
- **Results are cached for a day, misses are not cached at all.** A game
  that gets tracked tomorrow shows up on the next visit instead of staying
  invisible for a full day, as F1 25 once did.
- **Nothing is downloaded.** The script only reads status pages and opens
  the one topic link. Status data is community-maintained and can lag real
  releases.

### Honest limits

- Store pages and the Steam Community app hub only, plus dots on
  wishlist, search and hub game lists.
- The CS.RIN.RU topic lookup needs you logged in to the forum; logged out,
  it falls back to the search page.
- Windows only is not a limit here — the script runs wherever Tampermonkey
  does.

## Steam Delisted Search

`steam-delisted-search.user.js` makes delisted Steam games findable
again: when you search the Steam store, matching delisted titles
appear in the results styled like normal results, with a "Delisted"
tag, linking to their real store page. Each row also carries a
"Community hub" shortcut (opens `steamcommunity.com/app/<appid>` in a
new tab) for games whose store page is gone but whose community hub
is still alive.

### Install

1. Install Tampermonkey or Violentmonkey (same manager as Steam Crack Status).
2. Open the
   [raw file](https://raw.githubusercontent.com/LvSpook/LvS-Userscripts/main/steam-delisted-search.user.js)
   and accept the install.

### How it works

- **Data comes from steam-tracker's removed-apps API, via a slim
  index in this repo.** Steam's own app list drops delisted apps
  entirely, so an external index is the source of truth. The index
  (`steam-delisted-index.json`, ~0.3 MB) is pre-filtered to real
  games/software in the removed categories (banned, unreleased,
  test apps, and videos are dropped) and cached in the browser for
  6 hours, so repeat searches need no network. A daily GitHub
  Action rebuilds it from the tracker and commits any change, so
  a newly delisted game shows up on its own.
- **Rows render from the index alone.** No per-game lookups against
  Steam — the index's appid and name do the filtering, and a local
  name filter drops DLC/packs/trials/keys. Trade-off: no release
  date or platform icons, and a "Delisted" tag with no date (the
  API carries none).
- **Rows sit in their own section at the top.** Rendering as soon
  as the cached index is ready (instead of waiting for Steam's
  results to settle, then slotting next to a neighbour) is what
  makes them near-instant.

## Adding a script (contributing conventions)

One script per file, one job per script:

- One `.user.js` file per script at the top level — its raw
  `raw.githubusercontent.com/LvSpook/LvS-Userscripts/main/<file>.user.js`
  URL is the install and update URL, so keep the filename stable.
- Header must carry `@name`, `@version`, `@description`, `@match` for the
  pages it runs on, `@downloadURL`/`@updateURL` pointing at its raw file,
  `@connect` for every host fetched with `GM_xmlhttpRequest`, and `@license MIT`.
- Bump `@version` (SemVer) on every change and add a matching entry at the
  top of `CHANGELOG.md` under that script's section.
- Add a card to `docs/index.html` with `id="<kebab-script-name>"` and the
  same version, plus a bullet update in the `README.md` section for it.
- Keep the script self-contained: no build step, no bundler, no external
  JS/CSS files. Comments explaining *why* beat comments restating *what*.

## License

MIT — see [LICENSE](LICENSE).
