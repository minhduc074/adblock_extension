# AGENTS.md — AdBlock VN

Manifest V3 ad blocker extension for Chrome/Edge/Cốc Cốc/Brave (unpacked).
No build tooling or runtime dependencies: plain JS + JSON ruleset + PNG icons. UI and docs are English-only.

## Status

- v1.0.6 (2026-12-20): fix YouTube videos stuck on a black screen (no video at all, e.g. `watch?v=HLYv17943zo`) with the v1.0.5 player-response stripper. YouTube's new `adBreakServiceRenderer` flow fetches the ad as a separate `/youtubei/v1/player` response; stripping `adPlacements`/`playerAds`/`adBreakHeartbeatParams` left the player waiting forever for an ad it could no longer schedule. `content/youtube-ads.js` now strips only `adSlots` (live side-by-side/underlay ads) and leaves the rest of the player response intact; regular video ads are skipped by `content.js` or never fulfilled because their `adSlots` are gone.
- v1.0.5 (2026-12-19): fix YouTube livestream side-by-side/underlay ads with no skip button. Added a MAIN-world content script (`content/youtube-ads.js`) that strips ad scheduling data from `ytInitialPlayerResponse` and from `fetch`/XHR responses for `/youtubei/v1/player` (incl. `/player/ad_break`) and `/youtubei/v1/get_watch` before the player reads them; added cosmetic selectors for `.ytp-ad-underlay*` / `.ytp-display-underlay-text-grid-cards` and pause media inside `.ytp-ad-underlay` as a fallback.
- v1.0.4 (2026-12-19): fix YouTube livestream reload loop when an ad plays (do not seek live players to `video.duration`, which is the stream uptime; only seek separate ad clips shorter than the recorded live duration, guard repeated seeks).
- v1.0.3 (2026-12-19): fix motchill.win layout breakage (no longer hide the rail grid items `.site-rail-ad`/`.site-rail-promo`; hide inner ad slots only) and hide floating `.home-rail-mini-banner` ads.
- v1.0.2 (2026-12-19): full English UI/docs; added motchill.win support (block `motchill10.app` Revive ad server + `d351izjhjvccs2.cloudfront.net` creatives, hide `.revive-frame`, `[id^="revive-"]`, `section[data-placement][data-slot-w]`, `.site-header-promo`, `.site-footer-promo`, `.site-rail-ad`, `.site-rail-promo`, `.catfish-banner`).
- v1.0.1 (2026-12-19): YouTube support (masthead/feed/Shorts/player ad selectors + video ad skipping), added `google.com/pagead/` and `google.com.vn/pagead/` filters.
- v1.0.0 (2026-12-19): DNR network blocking (static EasyList 28,500 rules + dynamic rules from custom filters + allowlist), ad element hiding (content script), popup, options page, stats + badge, JSON backup/restore.
- Tests: `node tools/test_logic.mjs`, `node tools/e2e_smoke.mjs`, `node tools/e2e_youtube.mjs` (all pass 2026-12-20). Branded Chrome 159 removed `--load-extension`, so E2E uses Playwright Chromium (`C:/Users/minhd/AppData/Local/ms-playwright/chromium-1208/chrome-win64/chrome.exe`, override with `CHROME_PATH`).

## Architecture & main flow

- `manifest.json`: MV3, `permissions`: declarativeNetRequest, declarativeNetRequestFeedback, storage; `host_permissions`: `<all_urls>`; static ruleset id `easylist` → `rules/easylist_rules.json`; content script `content/content.js` runs at `document_start`, `all_frames: true`; popup + options page.
- `background/service-worker.js`:
  - Settings live in `chrome.storage.local.settings` (keys: enabled, networkEnabled, cosmeticEnabled, showBadge, allowlist[], customFilters, cosmeticRules[]).
  - `rebuildRules()`: toggles the `easylist` ruleset + rebuilds all dynamic rules (`updateDynamicRules`). When network blocking or master is off → disable static ruleset + clear dynamic rules.
  - Dynamic rule IDs: block from 1 (`MAX_DYNAMIC_BLOCK_RULES = 15000`), allow from `90000` (`MAX_DYNAMIC_ALLOW_RULES = 4000`). Static rule block ids < 60000, allow ids ≥ 60000. These thresholds are used to tell block vs allow matches in `onRuleMatchedDebug`.
  - Counting: `onRuleMatchedDebug` (unpacked only) → `recordBlocked(tabId, 'net')`; content script sends `cosmeticCount` → `recordBlocked(tabId, 'cosmetic')`. Tab counts persist in `chrome.storage.session.tabCounts` (debounced flush 400ms), total persists in `chrome.storage.local.stats.totalBlocked`. Tab counts reset when `tabs.onUpdated` status is `loading`.
  - Message types (popup/options/content → SW): `getPopupState`, `setSettings`, `setSiteAllowed`, `saveOptions`, `resetStats`, `exportData`, `importData`, `cosmeticCount`.
  - Allowlist: `normalizeDomain` strips `www.`, accepts valid hostnames (or `localhost`); matches subdomains too (`host.endsWith('.' + entry)`).
- `content/content.js`: reads settings from storage (live updates via `storage.onChanged`), skips when disabled or the site is allowlisted (uses top-level hostname via `location.ancestorOrigins` for iframes). Injects `<style id="__adblock_vn_style__">` hiding `GENERIC_SELECTORS` + `YOUTUBE_SELECTORS` (when `location.hostname` is youtube.com/youtube-nocookie.com) + custom cosmetic rules; MutationObserver rescans new nodes and sends deltas of hidden elements.
- `content/youtube-ads.js`: MAIN-world content script on `*.youtube.com` / `*.youtube-nocookie.com` at `document_start` (declared first in manifest). Strips only the `adSlots` key recursively from `window.ytInitialPlayerResponse` (property trap) and from `fetch`/XHR JSON responses whose URL matches `/youtubei/v1/(player|get_watch)` (includes `/player/ad_break`). This removes live side-by-side/underlay ads and leaves `adPlacements`, `playerAds`, `adBreakHeartbeatParams` and `playerConfig` intact so YouTube's ad pipeline does not stall. Non-JSON/other URLs pass through untouched. Guard global: `window.__adblockVnYtAdsPatched`.
- YouTube: `skipYouTubeAds()` runs every 300ms (only when `isYouTubeFrame()` and `shouldRun()`): when `#movie_player` has `ad-showing`/`ad-interrupting` or `.ytp-ad-player-overlay` → click `.ytp-ad-skip-button*`/`.ytp-skip-ad-button`, click overlay close buttons, seek the ad clip to `duration - 0.05`. Live players (`.ytp-live`, `.ytp-live-badge-is-livehead`, or a visible `.ytp-live-badge`; VOD players keep a hidden badge) report the stream uptime as `video.duration`; never seek them unless the current duration is shorter than the recorded non-ad content duration (i.e. a separate ad clip). Guard seeks with `video.seeking`/`video.ended` and a 1s cooldown. Do not set playbackRate/mute to avoid affecting content playback.
- `popup/`: status, master toggle, current-site toggle, blocked counters, reload/settings buttons.
- `options/`: general toggles, allowlist, custom filters (basic AdBlock parser: `||domain^`, URL patterns, `/regex/`, `@@` exceptions, `domain##selector`, `##selector`, `$domain=`, resource types), statistics, JSON export/import.
- `tools/build_rules.mjs`: downloads EasyList → filters `||domain^` and `@@||domain^` rules → prioritizes `CURATED_DOMAINS` + `EXTRA_FILTERS` → evenly samples the rest up to `MAX_STATIC_RULES = 28500` → writes `rules/easylist_rules.json` + `rules/build-info.json`. EasyList cache is `tools/cache/easylist.txt` (gitignored).
- `tools/make_icons.py`: draws icons with Pillow (uses `C:/Windows/Fonts/arialbd.ttf` or fallback).
- `tools/test_logic.mjs`: loads the service worker in `node:vm` with a mocked `chrome`, tests parser/domain/buildDynamicRules, validates the static ruleset, checks every `$('id')` in popup/options JS exists in the HTML.
- `tools/e2e_smoke.mjs` / `tools/e2e_youtube.mjs`: headless Chromium E2E via raw CDP WebSocket; `tools/site_probe.mjs <url>` diagnoses ads on any site.

## Commands

- Regenerate ruleset: `node tools/build_rules.mjs` (add `--offline` to use cache)
- Regenerate icons: `python tools/make_icons.py`
- Tests: `node tools/test_logic.mjs`, `node tools/e2e_smoke.mjs`, `node tools/e2e_youtube.mjs`
- Site diagnostics: `node tools/site_probe.mjs <url> [waitMs]`, `node tools/yt_probe.mjs [url] [waitMs]`
- Syntax check: `node --check background/service-worker.js` (same for content/popup/options JS)
- Manual check: `chrome://extensions` → Developer mode → Load unpacked → select this folder.

## Conventions & gotchas

- Repo: https://github.com/minhduc074/adblock_extension.git (branch `main`). Commit messages in English.
- DNR limits: total static rules ≤ 30,000 (Chrome guaranteed minimum); dynamic safe rules 30,000, unsafe 5,000 (allow/allowAllRequests). Keep `MAX_STATIC_RULES` ≤ 28,500 and total dynamic allow rules ≤ 4,000.
- Static `block` rules omit `resourceTypes` → Chrome defaults to all resource types except `main_frame` (navigation is never blocked).
- `allowAllRequests` requires `resourceTypes` containing only `main_frame`/`sub_frame` and priority > 1 to beat block rules.
- `chrome.storage.session` is only accessible from the service worker / extension pages (not content scripts).
- `onRuleMatchedDebug` counting requires the `declarativeNetRequestFeedback` permission and only works for unpacked extensions; always guard its use.
- Allowlist domains and hostnames both strip the `www.` prefix before comparison (background and content script must stay in sync).
- Content script: `location.ancestorOrigins` gives the top-level origin inside iframes; `cosmeticRuleApplies` supports `~domain` exclusions.
- UI text, manifest strings, code comments and docs must stay in English; no emojis in UI/files.
- YouTube live gotcha: live streams have finite `video.duration` equal to the stream uptime (e.g. 50390s), not `Infinity`. Seeking to it while an ad is showing makes YouTube reload the live stream in a loop. `contentDurations` (WeakMap player → last non-ad duration) distinguishes a live SSAI ad from a client-side ad clip.
- YouTube side-by-side live ads gotcha: YouTube's "player underlay" ads render in `.ytp-ad-underlay` (layouts `.ytp-ad-underlay-companion` / `.ytp-display-underlay-text-grid-cards`) as image/text/button panels next to the live video, with no `ad-showing` class and no skip button; they are scheduled via `adSlots` in player responses. The MAIN-world script removes `adSlots` before the player sees them; the cosmetic selectors are only a fallback (hiding the panel alone leaves the video shrunk for the ad duration). VOD players keep a hidden `.ytp-live-badge`; do not use badge presence alone for live detection.
- YouTube player-response stripping gotcha: do NOT strip `adPlacements`, `playerAds` or `adBreakHeartbeatParams` from player responses. YouTube's `adBreakServiceRenderer`/`linearAdSequenceRenderer` ads are fetched as a separate `/youtubei/v1/player` response (videoId `ux`); removing those keys makes the player stay in `ad-created buffering-mode unstarted-mode` with `currentTime` 0 forever (black screen, no `ad-showing`, no error). Stripping only `adSlots` avoids the hang and still prevents ads from being fulfilled. Reproduce ad-bearing loads in headed Playwright Chromium (fresh profile); headless often gets no pre-roll ad.
- Manifest content script order matters: the MAIN-world `youtube-ads.js` must stay before the isolated-world `content.js` (both `document_start`).
- motchill.win gotcha: `.site-main-rails` is an `xl:grid` with 120px rail columns; the `<aside>` elements `.site-rail-ad`/`.site-rail-promo` are grid items. Hiding them with `display:none` moves `.site-main-rails__center` into the 120px column and breaks the page. Keep the asides visible and hide their inner ad slots (`.revive-frame`, `section[data-placement][data-slot-w]`) plus `.home-rail-mini-banner` (floating mini ads with red close buttons).
