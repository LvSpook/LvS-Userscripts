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
and a link to the game's CS.RIN.RU topic.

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
- **One link in the panel: the CS.RIN.RU topic.** The script resolves the
  game's real topic live in your logged-in browser by searching the forum
  newest-first and accepting only a topic whose title contains the full
  game name. Leftovers and pinned topics elsewhere on the search page are
  ignored, and when nothing matches exactly the panel falls back to the
  sorted search page rather than risking a wrong topic.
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

`steam-delisted-search.user.js` makes delisted Steam games visible on the
store search page again. Steam hides delisted titles from search entirely,
but the games themselves still exist: their app data, capsule images and
store pages all still answer at the direct URL. So when you search the
store, this script checks a daily-updated index of delisted apps
(appid, name, date removed) for matches to your search, verifies the best
few against Steam, and appends them under a "Delisted matches" heading in
the same style as normal results — tagged "Delisted · since {month year}"
and linking to the real store page.

### Install

1. Install Tampermonkey or Violentmonkey (same manager as Steam Crack Status).
2. Open the
   [raw file](https://raw.githubusercontent.com/LvSpook/LvS-Userscripts/main/steam-delisted-search.user.js)
   and accept the install.

### How it works

- **The delisted list is external.** Steam's own app list drops delisted
  apps, and SteamDB has no public API, so the script uses the
  KevinBatdorf/steam-api project's daily `delisted.csv` release asset
  (24k+ apps, refreshed each day, cached locally for 24 hours). Since
  v1.0.5 it also merges the same project's `games.csv.gz` history
  (every app ever seen, with first/last-listed stamps): history rows
  whose last-listed stamp is at least 7 days older than the newest
  stamp in the file are kept too, which closes gaps like F1® 22 —
  present in history but missing from the delisted list. Live games
  are re-stamped on every daily seed run, so they never qualify.
- **Only matching candidates are checked against Steam.** Search matches
  come from the index; each candidate's type/name/capsule is then fetched
  from Steam's public `appdetails` API, and only `game`/`software` entries
  are shown — DLC, soundtracks and videos are skipped.
- **Rows look native.** Same classes Steam uses (`search_result_row`,
  `search_capsule`, `search_name`), Steam CDN capsule art, and a link to
  the game's normal store page. Already-listed games are never duplicated.
- **It refreshes itself.** When you change filters on the results page,
  the delisted section re-runs against the new query.

### Honest limits

- **Search results page only (v1).** The typing search-dropdown and
  category/tag pages haven't got delisted entries yet — category pages
  need tag data the delisted index doesn't carry, so adding them there
  would mean guessing.
- **A delisted match needs its appdetails to still answer.** Fully
  removed apps (Steam purged the record) return `success: false` and are
  skipped, even though they're in the index.
- Capsule art uses Steam's own CDN pattern by appid; if a game has no
  capsule it shows a broken image rather than being hidden.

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
