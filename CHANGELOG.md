# Changelog

All notable changes to the scripts in this repo are recorded here. Each
script follows [Semantic Versioning](https://semver.org/).

## Steam Delisted Search

### What's New in v1.4.13

Further fixed the header dropdown flashing on hover and sometimes
eating clicks: Steam touches the panel when a row is hovered or
pressed, and re-renders were rebuilding our rows under the cursor.
Rebuilds are now suppressed while the pointer is over a delisted row
or holding a press on it, and our own inserts no longer re-trigger
the panel watcher.

### What's New in v1.4.12

Fixed the header dropdown when Steam itself has no results ("No items
match your query") but a delisted match exists: our rows previously
appeared above Steam's "Search results" heading, didn't respond to
clicks, and flashed whenever the cursor hovered them. They now sit
under the heading like Steam's own rows, matching its layout, and
re-renders that wouldn't change anything leave them untouched instead
of rebuilding them under the cursor.

### What's New in v1.4.11

Inset the amber tag and "Community hub" link from the right edge of
search-result rows, matching Steam's own price padding — previously
they sat flush against the edge.

### What's New in v1.4.10

Removed the "Delisted" heading from the header dropdown: our rows now
sit straight under Steam's "Search results" heading, marked only by the
amber per-row tag. (The search-results page headings are unchanged.)

### What's New in v1.4.9

Fixed the cloned dropdown rows sitting slightly off — inset capsule
image and slightly thicker rows than Steam's. The clones were still
picking up the legacy dropdown-row padding from the pre-clone era;
panel rows are now excluded from that styling, so they inherit Steam's
exact sizing.

### What's New in v1.4.8

Fixed a stray strip of our rows appearing beside the search box and
the narrow boxes inside the panel: some passes picked a shared header
container (one holding both the search box and the dropdown) and
inserted there, and only cloned the inner link instead of Steam's
full-width row wrapper. The panel is now never a container that holds
the search input, the full row wrapper is cloned, and our rows are
cleared document-wide before each pass so an orphaned copy can never
survive.

### What's New in v1.4.7

Version-header fix only: the previous release shipped the new code
with the old version number still in the header, so script managers
saw no update to install. No behaviour change.

### What's New in v1.4.6

Fixed the v1.4.5 dropdown clone misfiring: the cloned row matched the
wrong element for the title, left the old price behind, and a leftover
CSS rule stretched clones across the panel. Parts are now identified
by role (the title is the boldest text leaf, every other leaf is
removed so no price fragment survives) and the layout overrides that
stretched the rows are gone.

### What's New in v1.4.5

Dropdown rows are now clones of Steam's own suggestion rows with our
data swapped in, so they inherit Steam's exact sizing, fonts and
spacing instead of approximating them.

### What's New in v1.4.4

Dropdown delisted rows now match Steam's own rows and lead the panel:
restyled to Steam's grey capsule rows (capsule image filling the left
block, white name over a small amber tag) and moved to the top of the
header dropdown, above Steam's "Search results" block — since the
section only appears when our best match beats Steam's best, the best
match now comes first. The search-page results section is unchanged.

### What's New in v1.4.3

Fixed the dropdown rows being appended to Steam's hidden legacy
suggestion box (invisible) instead of the current React dropdown:
the panel is now chosen by visibility, anchored on the visible
"Advanced Search" footer, and the smallest matching ancestor wins.

### What's New in v1.4.2

Fixed the dropdown still not appearing when Steam's own suggestions
are empty ("No items match your query."). The current panel is now
recognised by its heading even with no game links in it, the search
box is listened to from the moment it appears, and our rows are
inserted above Steam's "Advanced Search" footer instead of below it.

### What's New in v1.4.1

Fixed the header dropdown never appearing: Steam now renders its
search box in React after the page loads (and replaced the old
suggestion panel), so the script now keeps watch for the search box,
re-wires itself when Steam swaps it, and appends to the current
dropdown panel as well as the legacy one. No change to results-page
behaviour.

### What's New in v1.4.0

Delisted games now also appear in the header search dropdown while you
type — but only when a delisted match fits your query better than
anything Steam itself suggests. Steam's suggestions stay untouched
otherwise. Everything comes from the same cached index, so there's no
extra download and no lag while typing.

### What's New in v1.3.4

A matching "On Steam" heading now sits between our delisted blocks
and Steam's own live results, so it's clear where ours end and
Steam's begin.

### What's New in v1.3.3

Author credit is now "LvSpook" instead of "Luke V".

### What's New in v1.3.2

The top section now splits by category, each under its own heading:
"Purchase disabled" games first (store page still up), then
"Delisted" games (no store page — rows link the community hub).
Previously both were mixed together under one "Delisted matches"
heading.

### What's New in v1.3.1

The slim index now refreshes itself: a daily GitHub Action rebuilds
it from steam-tracker and commits any change, so a newly delisted
game shows up on its own. The browser cache TTL drops from 24h to
6h so your copy picks the fresh index up the same day.

### What's New in v1.3.0

Near-instant results: delisted rows now come from a slim ~0.3 MB
index hosted in this repo (pre-filtered from steam-tracker) instead
of downloading the full ~2.5 MB list every page load, and the index
is cached in your browser for 24 hours — repeat searches need no
download at all. Rows render at the top of the results in their own
"Delisted matches" section as soon as the data is ready, instead of
waiting for Steam's results to settle.

### What's New in v1.2.2

Removed the 10-row cap: every delisted match for your search now
shows (a search for "f1" alone has 16 — it was hiding 6 of them).

### What's New in v1.2.1

- **Rows link where the game actually lives.** "Purchase disabled"
  games (store page still up — F1 2018, F1 22, …) link to their store
  page and are tagged as such; plain "Delisted" games (no store page
  any more — F1 2013, F1 2010, F1 Chequered Flag, …) link straight to
  their Steam Community hub instead of a dead store URL. Every row
  keeps the "Community hub" shortcut too.
- **Index URL fixed:** the slashless `steam-tracker.com/api?...` form
  301-redirects, which can break Tampermonkey's fetch — rows silently
  never appeared. Now uses the canonical `/api/?...` form directly.
  (Data and matching were verified fine; this was purely the fetch.)

### What's New in v1.2.0

Every delisted row now also carries a **"Community hub"** shortcut
(next to the amber "Delisted" tag, opens `steamcommunity.com/app/<appid>`
in a new tab). Plenty of delisted games were pulled from the store but
still have an installable build and a living community hub, so the
store page link can be a dead end while the hub is the way in.

### What's New in v1.1.0

Back from deletion, on a new data source: steam-tracker.com.

- **Index now comes from steam-tracker's public API**
  (`api?action=GetAppList`), which has tracked removed apps for
  years. The old KevinBatdorf datasets only start in Feb 2024, so
  anything delisted earlier — F1 2018 (removed Mar 2022) — could
  never appear. Live games (F1 24/25) are correctly absent.
- **No more per-candidate Steam checks.** Rows render straight from
  the index (appid + name). Categories and types are filtered at
  load (Purchase disabled / Delisted / Delisted software /
  F2P (unavailable), games + software only; banned, unreleased,
  test, and video rows are dropped), and the name-based junk filter
  (DLC, packs, trials, keys) still runs locally. Trade-off: no
  release date or platform line, and rows just say "Delisted"
  (the API has no delist date).
- **No cache.** One JSON fetch per page load, reused by every run —
  data is never a day stale.

### What's New in v1.0.7

Search stopped hitching (prepared keys) and results appeared
progressively instead of all at once.

### What's New in v1.0.0

First release: delisted games appear natively in Steam search
results, tagged "Delisted", linking to their real store page.

## Steam Crack Status

### What's New in v2.3.1

Some Online-Fix entries only work on another store's version of the
game (Palworld's official-servers fix, for example, is Microsoft
Store only). The panel now reads each fix page's own platform field
and says so — "· needs Microsoft Store version" in the Online-Fix
row and button, or an "Online-Fix via" row when the fix is for the
Steam version after all.

### What's New in v2.3.0

The click panel now answers the multiplayer question for cracked and
hypervisor-bypassed games: an Online-Fix row reports whether
Online-Fix has a page for the game and whether it's filed under their
official-servers category ("Official servers (Online-Fix)"), and a
matching Online-Fix button opens that page alongside the CS.RIN.RU
topic. The lookup runs in the background like the other checks and is
cached, with a strict title match so unrelated games never link.

### What's New in v2.2.2

While the background checks can still refine the button's answer,
its dot now pulses and the label shows a trailing ellipsis — so a
fresh game's first answer is clearly provisional until the pulse
stops.

### What's New in v2.2.1

Fixed the delisted-row dot selector (v2.2.0 used the wrong class
name, so dots still never fired there), made a click while the
button is still loading do nothing instead of opening GameStatus,
and sped the button up further: the title lookup now runs in
parallel instead of serially, and the corroborating trackers
(CrackWatcher, PCGW removal, CrackRelease, CS.RIN.RU topic) run in
the background after the first paint instead of gating it.

### What's New in v2.2.0

Crack dots now appear on the delisted rows added by Steam Delisted
Search (they use `data-ds-appid`, which the dot scan now includes),
and the game-page button shows its state as soon as the fast source
answers — the slow CS.RIN.RU topic lookup, PCGW removal check, and
fallback trackers run in the background and just update the button
when they finish.

### What's New in v2.1.7

Author credit is now "LvSpook" instead of "Luke V".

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
