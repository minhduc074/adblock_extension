# AdBlock VN — Ad Blocker Extension

Manifest V3 extension for Chrome / Edge / Cốc Cốc / Brave that blocks ads and trackers in the spirit of AdBlock:

- **Network blocking** via `declarativeNetRequest` with a ruleset generated from **EasyList** (28,500 domain rules plus major Vietnamese ad networks such as Admicro, Eclick, AdFlex, Ants).
- **Ad element hiding** (cosmetic filtering) via content script: AdSense, ad network iframes, Taboola/Outbrain widgets, `.ad-banner`, `.ad-container` frames, Revive Adserver slots and more.
- **YouTube**: hides masthead/feed/Shorts/companion ads inside the app (scoped to `ytd-app`), removes ad scheduling data from player responses (`adSlots` removed, `adPlacements` replaced with a harmless placeholder) and avoids YouTube's adblock-detection probes so playback is not blocked.
- **Popup** shows status, lets you toggle blocking globally or for the current site, shows blocked counts for the page and in total, and has a reload button.
- **Allowlist** by domain (covers subdomains too).
- **Custom filters** with basic AdBlock syntax (domain blocking/allow rules, URL patterns, regex, per-site element hiding).
- **Statistics** with reset; **JSON backup / restore** of settings.

## Install

1. Open `chrome://extensions` (or `edge://extensions`).
2. Turn on **Developer mode**.
3. Click **Load unpacked** and select the `adblock_extension` folder.
4. Pin the AdBlock VN icon to the toolbar to use the popup.

After changing code: click **Reload** on the extension card in `chrome://extensions`, then reload the website.

## Usage

- Click the extension icon to open the popup:
  - Top switch: turn everything on or off.
  - "Current site" switch: block or pause blocking for the open site (adds it to the allowlist).
  - Two counters: items blocked on this page and total blocked.
  - **Reload page** and **Settings** buttons.
- **Settings** page:
  - Toggle network blocking, ad element hiding and the badge counter.
  - Manage the allowlist.
  - Edit custom filters.
  - Reset statistics, export/import a JSON backup.

### Custom filter syntax

| Line | Meaning |
| --- | --- |
| `\|\|ads.example.com^` | Block the domain and its subdomains |
| `ads.js`, `/banner/*` | Block by URL pattern (supports `*`, `^`, `\|`, `\|\|`) |
| `/banner\d+/` | Block by regex (RE2) |
| `@@\|\|example.com^` | Allow (unblock) a domain |
| `example.com##.ad-box` | Hide an element on `example.com` |
| `##.my-ad-banner` | Hide an element on every site |
| `\|\|ads.example.com^$domain=site.com\|~sub.site.com` | Only block when the page origin matches |
| `\|\|track.example^$script,image` | Only block specific resource types |

- Lines starting with `!` are comments; `[Adblock Plus 2.0]` lines are ignored.
- Unsupported options (`$third-party`, `$popup`, `$important`…) make that line get skipped; the number of skipped lines is shown under the input box after saving.

## Structure

```
adblock_extension/
├── manifest.json               # MV3, static ruleset + content script + popup/options
├── background/service-worker.js# DNR rules, allowlist, stats, badge, messaging
├── content/content.js          # Ad element hiding, YouTube ad skipping, counters
├── popup/                      # Popup UI
├── options/                    # Settings page
├── rules/easylist_rules.json   # Static DNR ruleset (generated, ~28.5k rules)
├── rules/build-info.json       # Ruleset build metadata
├── icons/                      # 16/32/48/128 PNG icons
└── tools/
    ├── build_rules.mjs         # Generate rules/easylist_rules.json from EasyList
    ├── make_icons.py           # Generate PNG icons with Pillow
    ├── test_logic.mjs          # Parser, domain, rules and HTML id tests
    ├── e2e_smoke.mjs           # E2E: load extension in headless Chromium
    ├── e2e_youtube.mjs         # E2E: YouTube selectors + video ad skipping
    ├── yt_probe.mjs            # YouTube diagnostics
    └── site_probe.mjs          # Generic ad diagnostics for any website
```

## Development commands

```bash
# Regenerate the ruleset from EasyList (needs network; --offline uses tools/cache/)
node tools/build_rules.mjs

# Regenerate icons (needs Python + Pillow)
python tools/make_icons.py

# Logic tests + rules validation + HTML id checks
node tools/test_logic.mjs

# E2E (needs Playwright Chromium or CHROME_PATH; branded Chrome removed --load-extension)
node tools/e2e_smoke.mjs
node tools/e2e_youtube.mjs   # needs network, opens real YouTube
```

## Known limitations

- **Network request counting**: Chrome only allows `onRuleMatchedDebug` / `getMatchedRules` for unpacked extensions (`declarativeNetRequestFeedback`). Running unpacked counts both blocked network requests and hidden elements; a store-packed build still blocks network requests but only counts hidden elements.
- **EasyList ruleset**: only domain-level `||domain^` rules are converted (49,073 EasyList rules, evenly sampled down to 28,430 to fit Chrome's 30,000 static rule budget) plus 61 prioritized domains and 9 YouTube/Facebook/Google pagead filters. Path- or option-specific rules are not converted automatically; add them through custom filters.
- **YouTube**: video ads are skipped by seeking the ad video to the end when the player has the `ad-showing` class and clicking the Skip button. YouTube changes its DOM often; if ads slip through, run `node tools/e2e_youtube.mjs` to verify selectors and skipping. Some formats (Shorts, surveys, in-stream promos) may need selector updates.
- **Site-specific ad slots**: `motchill.win` (Revive Adserver on `motchill10.app` + creative CDN) is blocked via static rules and dedicated selectors; other sites can be added to `CURATED_DOMAINS` in `tools/build_rules.mjs` or handled with custom filters.
- **Firefox**: the manifest uses Chrome-style `background.service_worker` and `declarativeNetRequest`; Firefox is not supported yet.
- Element hiding selectors are kept moderate to avoid breaking page layouts; add your own with `##selector` filters.
