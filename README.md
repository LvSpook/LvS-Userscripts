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

## SteamDB Search Bar

`steamdb-search-bar.user.js` puts a second search bar beside Steam's own
on the Steam store. Type a term, press Enter, and SteamDB's search
results open in a new tab — from there you use SteamDB's own Store
button to reach the game on Steam, which is how the delisted ones get
found. An optional "delisted only" toggle narrows the SteamDB search to
games before it opens.

### Install

1. Install Tampermonkey or Violentmonkey (same manager as Steam Crack Status).
2. Open the
   [raw file](https://raw.githubusercontent.com/LvSpook/LvS-Userscripts/main/steamdb-search-bar.user.js)
   and accept the install.

### How it works

- **It's a real form submit, not a scrape.** The bar is a plain HTML
  form whose action is `https://steamdb.info/search/`; Enter navigates
  your browser there in a new tab exactly like typing the URL yourself.
  The script fetches nothing from SteamDB, parses nothing, and sends no
  automated requests — SteamDB's FAQ forbids scraping/crawling, so this
  design makes it impossible rather than just promising not to.
- **The toggle narrows, it can't filter truly.** SteamDB's search page
  offers App Type and Category filters but no "delisted only" option
  (the `category=777` URL in old forum posts is Valve's 2018
  "low confidence" fake-games mark, not delisted games). Checking the
  toggle pins the search to games (`a=app&type=1`); removed games are
  then spotted by SteamDB's own marking in the results. The choice is
  remembered between visits.
- **It mounts where Steam's bars are.** On search pages it sits right
  after Steam's own search input; on other store pages it appends into
  the global header. Steam's header is React-rendered and arrives late,
  so mounting retries briefly before giving up on that page.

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
