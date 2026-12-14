# Changelog

All notable changes to the scripts in this repo are recorded here. Each
script follows [Semantic Versioning](https://semver.org/).

## Steam Delisted Search

### What's New in v1.0.7

Performance: delisted rows appear progressively, searches no longer
hitch, and a same-query re-render no longer wipes them.

- **Progressive insertion.** Each validated batch is inserted
  immediately instead of waiting for every candidate check, so the
  first real games show up after the first ~4 checks.
- **No more main-thread hitch.** Title normalization/tokenization
  now happens once when the index loads (precomputed per-entry
  search keys), instead of inside the sort comparator over ~100k
  merged-history rows on every Steam re-render. The parsed index is
  also memoized in memory per page load instead of being re-parsed
  from GM storage each run.
- **Same-query re-renders keep rendered rows.** Steam re-renders the
  results list several times while a search settles; previously
  each pass cancelled the in-flight run, which is why sometimes
  nothing appeared at all. A run for the query already on screen now
  leaves the inserted rows alone.

### What's New in v1.0.6

Fixes v1.0.5's regression: stale-history DLC/key entries no longer
crowd out the games, and searches settle faster.

- **Non-game filter widened.** The merged `games.csv.gz` history
  includes EA Play trial keys, subscriptions, and content packs
  ("F1® 25 Iconic Content Pack", "F1® TV Pro Subscription") whose
  titles read like DLC. These are now dropped by name before any
  fetch, alongside the existing DLC/soundtrack/demo rules.
- **Fallback restricted to the proven delisted list.** Entries that
  only come from games-history must return real Steam `game`/
  `software` data to be shown; the render-from-the-index fallback
  (for games Steam no longer answers for, e.g. F1® 2019) now applies
  only to entries in the actual delisted list.
- **Base games rank first.** Within a rank bucket, shorter titles
  win, so "F1® 22" is checked before "F1® 25 Iconic Content Pack".
- **Faster.** Candidates are checked in batches of 4 and the search
  stops as soon as 10 valid games are found, instead of fetching
  every candidate before inserting anything.

### What's New in v1.0.5

Closes the dataset gaps — games missing from the published delisted
list (like F1® 22) now show up too.

- **Merged two datasets.** The published `delisted.csv.gz` alone has
  holes: F1® 22 (appid 1692250) is in the project's `games.csv.gz`
  history but missing from the delisted list, so it could never be
  shown. The script now also downloads `games.csv.gz` (every app the
  seed has ever seen, with first/last-listed stamps) and keeps any
  history row whose `last_listed` is at least 7 days older than the
  newest stamp in the file. Live games are re-stamped on every daily
  seed run, so they sit exactly at the newest timestamp and are never
  kept; only genuinely stale rows join the index. Steam's own search
  filtering still runs afterwards, so anything that is actually live
  is dropped there.
  - Verified against the live data: F1® 22 is 378 days behind the
    newest stamp (stale, kept); live F1® 24/F1® 25 sit at the newest
    stamp (not kept).
  - The v1.0.4 note below saying F1® 22 "can't be shown until the
    dataset itself is fixed upstream" is superseded by this merge.

### What's New in v1.0.4

Faster, no more duplicated rows, and games Steam no longer answers
for still show up.

- **Duplication race fixed.** Steam re-renders the results list
  several times while a search page settles, and two overlapping
  runs could both insert the same rows (the doubled F1® 23/2020/2021
  rows). Runs are now token-guarded: only the latest run may insert,
  superseded runs bail out at every await point. Candidates are also
  deduped by appid before fetching.
- **Faster.** Appdetail results are cached for the session, so
  filter/page re-renders no longer re-fetch the same games; the
  candidate cap is trimmed and DLC/soundtrack/demo titles are dropped
  by name before any network fetch instead of after. (Batched
  multi-appid requests were tested and Steam currently answers them
  with HTTP 400, so one-request-per-game stays.)
- **Dataset fallback.** Some delisted games (e.g. F1® 2019) are in
  the published delisted list but Steam's appdetails now returns
  nothing for them, so they were silently dropped while their DLC
  neighbours showed. They now render from the dataset entry itself
  (title + "Delisted · since …" + CDN capsule art, no platform icons
  or release date).

Note on F1® 22 (corrected in v1.0.5): the base game isn't in the
published delisted dataset (only its "Champions Content Bundle" DLC
is, which the script correctly filters out) — v1.0.5 merges in the
project's `games.csv.gz` history to cover this gap.

### What's New in v1.0.3

Delisted games now slot into the results inline, next to their
successors — plus a fix for duplicated rows.

- **Inline insertion by title proximity.** Each delisted row is now
  inserted right after the Steam result whose title is most similar
  (Forza Horizon 4 lands after Forza Horizon 6, before Forza Horizon
  5 — as if never delisted). Steam's own ranking is server-side with
  delisted apps already removed, so the exact slot Steam would have
  used can't be known; the sequel-next-to-sequel placement is the
  closest client-side equivalent. Games with no similar neighbour on
  the page fall back to a labelled block at the top.
- **Duplication bug fixed.** v1.0.2's re-run cleanup removed only the
  heading element, leaving injected rows behind — so every Steam
  re-render (filter or page change) stacked another copy of each
  delisted row.

### What's New in v1.0.2

Delisted matches now sit at the top and look like real results.

- **Section moved to the top of the results.** v1.0.0/v1.0.1 appended
  matches after Steam's first page of results, so they only appeared
  ~25 rows down. The section now prepends above Steam's own results.
  True interleaving (a delisted game sitting between its neighbours as
  if never delisted) isn't possible from the client: Steam ranks results
  server-side with delisted apps already removed, so there is no
  in-page position to compute — a labelled top section is the honest
  equivalent.
- **Rows match Steam's real layout.** Row CSS is now cloned from
  Steam's own `search_result_row` rules (flex row, height-driven
  capsules, `rgba(0,0,0,.2)` background, hover border), and the info
  block uses Steam's grid: title, platform icons, release date, and
  the "Delisted · since …" note in the price slot. Candidate checks
  now fetch full appdetails (the `filters=basic` shortcut dropped
  release date and platforms).

### What's New in v1.0.1

The delisted section actually appears now — two bugs hid it in v1.0.0.

- **Download host allowlisted.** The dataset download redirects from
  github.com to release-assets.githubusercontent.com; that host wasn't
  in `@connect`, so the script's request was refused and nothing ever
  loaded. Both hosts are allowlisted now. (jsDelivr was tried as a
  mirror but it doesn't serve release assets, so the direct GitHub
  asset stays the source.)
- **No more self-wiping.** Injected rows wore Steam's own
  `search_result_row` class, which made the script's watcher think
  Steam had re-rendered the list and wipe its own section. Rows now
  carry a script-owned class with cloned styles, so they look the same
  but the watcher ignores them.
- **Failures are visible.** If the delisted list can't load, a red
  warning row says so (with the retry menu command) instead of the
  script doing nothing silently.

### What's New in v1.0.0

Delisted games show up in Steam search again.

- **Delisted matches on the search page.** Searching the store now also
  appends matching delisted games under a "Delisted matches" heading,
  styled like normal results with capsule art, release date, platforms
  and a "Delisted · since …" tag, linking to the real store page.
- **Data comes from a daily delisted index.** Steam drops delisted apps
  from its own lists, so the script reads the KevinBatdorf/steam-api
  project's daily `delisted.csv` (appid, name, date removed), cached for
  a day. Each matching candidate is verified against Steam's public
  appdetails and only games/software are shown — DLC and soundtracks are
  skipped.
- **Search-page scope for v1.** The typing dropdown and category pages
  are not covered yet; category pages would need tag data the index
  doesn't carry.

## Steam Crack Status

### What's New in v2.1.6

Runs on every Steam page now — no more missed URLs.

- **Match patterns cover the whole store and community domains.**
  Strict per-page patterns kept missing Steam's own URL variants
  (`/search?term=...` without a trailing slash, etc.), so the script
  silently never ran there. Game pages still get the full button;
  every other page gets listing dots wherever game rows appear and
  otherwise does nothing.

### What's New in v2.1.5

The listing match patterns were too strict for Steam's own URLs.

- **Search/wishlist/games pages without a trailing slash** (e.g.
  `/search?term=...`) didn't match the `@match .../search/*` patterns,
  so the script never ran there at all — no dots, no errors. The match
  patterns now cover both forms.

### What's New in v2.1.4

Listing dots got a fast path, and updates check against GitHub directly again.

- **Dots on wishlist/search actually appear now.** Rows used to run the
  full game-page lookup (four trackers plus the wiki archive) per game;
  any slow or failed request left the row stuck with no dot, forever.
  Lists now use a light GameStatus-only check, and a row that misses
  retries a few times instead of giving up. Trade-off: a game's *dot*
  may say green "Cracked" on a list until you open its page once — the
  full page check then records the removal and the dot turns blue.
  Untracked rows (Benchmark Tools, DLC upgrades) correctly stay dot-less.
- **Install and update URLs point at raw GitHub again.** The jsDelivr CDN
  could serve a days-old copy on its `@main` branch, so "no update yet"
  sometimes meant "CDN hasn't caught up". The Install button on the
  project page now installs in one click, and your manager checks GitHub
  for new versions on its usual daily schedule.

### What's New in v2.1.3

Protection Removed actually works now, and the listing dots find their app ids.

- **PCGamingWiki blocks script fetches.** The wiki sits behind Cloudflare
  and returns 403 to the script's requests, so the removal check from
  v2.1.1 silently never matched anything — F1® 2020 kept showing
  "Cracked". The check now goes through the Wayback Machine, which has
  the same wiki page archived and serves it openly. It finds the same
  "Denuvo Anti-Tamper DRM removed as of September 30, 2021" note and the
  blue **Protection Removed** verdict.
- **Listing dots on search results.** The app id lives on the wrapper
  link around each row (`data-ds-appid`), not on the row itself, so the
  dots never attached. The lookup now walks up to the wrapper.

### What's New in v2.1.2

Listing dots get a proper hover tooltip, and the install/update URLs moved to a CDN.

- **Hover a dot on your wishlist or search results** and you now get a small
  card — the status in its colour, plus who cracked it / when it was removed
  — instead of the browser's plain, slow native tooltip.
- **Install and update URLs now point at jsDelivr**, which serves the file as
  real JavaScript. GitHub's raw host serves it as plain text, which some
  managers (notably ScriptCat's "Import from URL") reject. If you installed
  from the old raw link, reinstall once from the new one so auto-updates
  stick.

### What's New in v2.1.1

Listing dots actually appear now, and Protection Removed reads PCGamingWiki.

- **The dots on wishlist, search results and hub lists were looking for
  the wrong thing.** Steam's list rows carry the app id in a `data-ds-appid`
  attribute, not in an `/app/` link (search rows have no link at all), and
  the rows are injected after the first paint. Dots now read the data
  attribute and watch for rows as Steam loads them.
- **Protection Removed now comes from PCGamingWiki.** The crack trackers
  never update a game's entry when the publisher takes the protection
  out — F1 2020 still showed "cracked in 2,282 days by CODEX" a year
  after Codemasters removed Denuvo (30 Sep 2021, per PCGamingWiki). The
  script now checks the wiki's removal note by app id, and that verdict
  outranks the trackers' stale wording. Previously cached games pick it
  up on their next visit without a cache clear.

### What's New in v2.1.0

Auto-updates, listing dots, a protection-removed outcome, and a hover-note fix.

- **Auto-updates.** The header now carries `@downloadURL` and `@updateURL`
  pointing at the raw file, so Tampermonkey/Violentmonkey update the script
  themselves instead of needing a manual reinstall each version.
- **Status dots on listings.** Wishlist rows, store search results and
  community hub game lists now show a small coloured dot beside each game:
  green for cracked, blue for protection removed, amber for bypass or
  recently protected, red for long-uncracked. Same colours as the
  game-page button, same shared cache.
- **Protection removed is its own outcome.** When a tracker reports the
  protection was taken out (e.g. Denuvo removed by the publisher) the
  button says "Protection Removed" in blue, instead of the generic
  "Cracked".
- **The PCGamingWiki hover note no longer appears on our button.** The
  button was built by cloning Steam's native Community Hub button, which
  copied the attributes another extension keys its hover tooltip on. The
  button is now built fresh with the same classes, and hover events are
  shielded from page-level listeners.

### What's New in v2.0.0

The GameStatus button is gone, and the CS.RIN.RU link opens the right topic.

- **The "Open on GameStatus.info" button was removed from the panel,** along
  with the footer note under it. The trackers still drive the status on the
  button itself; the panel just no longer carries links nobody used.
- **The CS.RIN.RU link now matches by title.** The first version took the
  first `viewtopic.php` link anywhere on the search page, which landed on
  unrelated pinned topics — for F1 25 it opened the EA DLC unlocker thread
  instead of the game. It now only accepts a topic whose title contains the
  full game name, and falls back to the sorted search page when nothing
  matches exactly, rather than risking a wrong topic.
- **The status cache was bumped** so a wrong topic cached by the old picker
  is discarded instead of sticking around for a day.

### What's New in v1.9.1

A GameStatus link that actually loads.

- **GameStatus page links dropped the `/game/` segment.** The API slug
  (e.g. `f1r-25`) works, but appending `/game/` made their website answer
  with its 404 page — the site's own slug lives at the root. Links now go
  straight to `gamestatus.info/<slug>/`.

### What's New in v1.9.0

The panel's CS.RIN.RU link opens the topic, not a search page.

- **The primary link resolves the game's real topic** (`viewtopic.php?f=N&t=N`)
  live in your logged-in browser: it fetches the newest-first topic search
  and extracts the first topic link, stripping session IDs and post anchors
  to get the clean URL. Logged out, no match, or a network error falls back
  to the plain search URL. (Title matching arrived in v2.0.0.)
- **Cached entries from before the resolver existed re-resolve once** and
  re-cache, so older installs pick up the topic link without a manual clear.

### What's New in v1.8.0

The panel opens upward when there is no room below, and reads in English.

- **The panel flips up when the button sits near the bottom of the page**
  and scrolls internally past the viewport height, instead of being cut
  off.
- **"Cracked by" is English only.** GameStatus returns the group in Russian
  with an English field alongside; the panel prefers the English name,
  strips surrounding explanation, and never shows Cyrillic — falling back
  to a short generic label when both are missing.
- **The panel keeps one useful link set:** the CS.RIN.RU search and the
  GameStatus page. The long list of generic tracker links was removed.

### What's New in v1.7.0

The panel links work, and the button spaces like Steam's own row.

- **The panel no longer lives inside the button.** It was appended to the
  anchor itself, so link clicks hit the button's toggle handler and every
  panel link looked dead. Button and panel now sit in a wrapper span, and
  links open through the userscript manager so they always reach a tab.
- **Spacing mirrors the native row.** The script measures the container's
  flex gap or the native button's margins and puts the same space on both
  sides of the new button, instead of leaving Steam's buttons unevenly
  spaced around it.

### What's New in v1.6.1

A tracked game stops being invisible for a day.

- **Missing results are no longer cached.** A stale "not tracked" entry was
  holding a 24-hour cache, so F1 25 showed nothing long after GameStatus
  added it. The cache key was bumped to bust the stale entries outright.
