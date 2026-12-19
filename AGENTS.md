# AGENTS.md — AdBlock VN

Extension Manifest V3 chặn quảng cáo cho Chrome/Edge/Cốc Cốc/Brave (unpacked).
Không dùng build tool, không dependency runtime: JS thuần + JSON ruleset + PNG icon.

## Trạng thái

- v1.0.1 (2026-12-19): thêm xử lý YouTube (selector ẩn masthead/feed/Shorts/player ads + skipper tua hết quảng cáo video và bấm nút Bỏ qua), thêm filter `google.com/pagead/`, `google.com.vn/pagead/`.
- v1.0.0 (2026-12-19): chặn mạng DNR (static EasyList 28.500 rule + dynamic rules từ bộ lọc tùy chỉnh + allowlist), ẩn phần tử quảng cáo (content script), popup, trang options, thống kê + badge, sao lưu/khôi phục JSON.
- Test: `node tools/test_logic.mjs`, `node tools/e2e_smoke.mjs`, `node tools/e2e_youtube.mjs` (đều pass 2026-12-19). Chrome branded (159) đã bỏ `--load-extension` nên E2E dùng Chromium của Playwright (`C:/Users/minhd/AppData/Local/ms-playwright/chromium-1208/chrome-win64/chrome.exe`, override bằng `CHROME_PATH`).

## Cấu trúc & luồng chính

- `manifest.json`: MV3, `permissions`: declarativeNetRequest, declarativeNetRequestFeedback, storage; `host_permissions`: `<all_urls>`; static ruleset id `easylist` → `rules/easylist_rules.json`; content script `content/content.js` chạy `document_start`, `all_frames: true`; popup + options page.
- `background/service-worker.js`:
  - Settings lưu ở `chrome.storage.local.settings` (key: enabled, networkEnabled, cosmeticEnabled, showBadge, allowlist[], customFilters, cosmeticRules[]).
  - `rebuildRules()`: bật/tắt ruleset `easylist` + rebuild toàn bộ dynamic rules (`updateDynamicRules`). Khi tắt mạng hoặc tắt master → disable static ruleset + xóa dynamic rules.
  - Dynamic rule ID: block từ 1 (`MAX_DYNAMIC_BLOCK_RULES = 15000`), allow từ `90000` (`MAX_DYNAMIC_ALLOW_RULES = 4000`). Static rule block id < 60000, allow id ≥ 60000. Ngưỡng này dùng để phân biệt rule block/allow khi đếm `onRuleMatchedDebug`.
  - Đếm: `onRuleMatchedDebug` (chỉ unpacked) → `recordBlocked(tabId, 'net')`; content script gửi `cosmeticCount` → `recordBlocked(tabId, 'cosmetic')`. Tab counts lưu `chrome.storage.session.tabCounts` (debounce flush 400ms), tổng lưu `chrome.storage.local.stats.totalBlocked`. Reset tab khi `tabs.onUpdated` status `loading`.
  - Message types (popup/options/content → SW): `getPopupState`, `setSettings`, `setSiteAllowed`, `saveOptions`, `resetStats`, `exportData`, `importData`, `cosmeticCount`.
  - Allowlist: `normalizeDomain` bỏ `www.`, chỉ nhận hostname hợp lệ (hoặc `localhost`); match cả tên miền con (`host.endsWith('.' + entry)`).
- `content/content.js`: đọc settings từ storage (tự cập nhật qua `storage.onChanged`), bỏ qua nếu tắt hoặc trang trong allowlist (dùng hostname top-level qua `location.ancestorOrigins` cho iframe). Inject `<style id="__adblock_vn_style__">` ẩn `GENERIC_SELECTORS` + `YOUTUBE_SELECTORS` (khi `location.hostname` là youtube.com/youtube-nocookie.com) + cosmetic rules tùy chỉnh, MutationObserver quét phần tử mới, gửi delta số phần tử đã ẩn.
- YouTube: `skipYouTubeAds()` chạy mỗi 300ms (chỉ khi `isYouTubeFrame()` và `shouldRun()`): khi `#movie_player` có class `ad-showing`/`ad-interrupting` hoặc `.ytp-ad-player-overlay` → click `.ytp-ad-skip-button*`/`.ytp-skip-ad-button`, click nút đóng overlay, set `video.currentTime = video.duration`. Không đặt playbackRate/mute để tránh ảnh hưởng video nội dung.
- `popup/`: hiển thị trạng thái, toggle master, toggle trang hiện tại, số đã chặn, nút tải lại/cài đặt.
- `options/`: toggle chung, allowlist, bộ lọc tùy chỉnh (parser AdBlock cơ bản: `||domain^`, mẫu URL, regex `/.../`, `@@` exception, `domain##selector`, `##selector`, `$domain=`, resource type), thống kê, export/import JSON.
- `tools/build_rules.mjs`: tải EasyList → lọc rule `||domain^` và `@@||domain^` → ưu tiên `CURATED_DOMAINS` + `EXTRA_FILTERS` → lấy mẫu đều phần còn lại cho đủ `MAX_STATIC_RULES = 28500` → ghi `rules/easylist_rules.json` + `rules/build-info.json`. Cache EasyList ở `tools/cache/easylist.txt` (gitignored).
- `tools/make_icons.py`: vẽ icon bằng Pillow (cần `C:/Windows/Fonts/arialbd.ttf` hoặc font fallback).
- `tools/test_logic.mjs`: nạp service worker trong `node:vm` với mock `chrome`, test parser/domain/buildDynamicRules, validate ruleset tĩnh, kiểm tra mọi `$('id')` trong popup/options JS có trong HTML.

## Lệnh

- Sinh lại bộ luật: `node tools/build_rules.mjs` (thêm `--offline` để dùng cache)
- Sinh icon: `python tools/make_icons.py`
- Test: `node tools/test_logic.mjs`, `node tools/e2e_smoke.mjs`, `node tools/e2e_youtube.mjs`
- Chẩn đoán YouTube: `node tools/yt_probe.mjs [url] [waitMs]`
- Kiểm tra cú pháp: `node --check background/service-worker.js` (tương tự cho content/popup/options JS)
- Load thử: `chrome://extensions` → Developer mode → Load unpacked → chọn thư mục này.

## Quy ước & gotchas

- Repo: https://github.com/minhduc074/adblock_extension.git (branch `main`). Commit message tiếng Anh.
- Hạn mức DNR: tổng static rule ≤ 30.000 (Chrome guaranteed minimum); dynamic safe 30.000, unsafe 5.000 (allow/allowAllRequests). Giữ `MAX_STATIC_RULES` ≤ 28.500 và tổng allow dynamic ≤ 4.000.
- Rule static `block` không khai báo `resourceTypes` → Chrome mặc định match mọi loại trừ `main_frame` (đúng ý: không chặn điều hướng trang).
- `allowAllRequests` bắt buộc có `resourceTypes` chỉ gồm `main_frame`/`sub_frame` và priority > 1 để thắng rule block.
- `chrome.storage.session` chỉ truy cập từ service worker/extension page (không từ content script).
- Đếm `onRuleMatchedDebug` yêu cầu permission `declarativeNetRequestFeedback` và chỉ chạy khi extension unpacked; mọi chỗ dùng phải guard.
- Tên miền allowlist bỏ tiền tố `www.`; hostname cũng bỏ `www.` trước khi so khớp (cả background lẫn content script phải đồng bộ).
- Content script: `location.ancestorOrigins` lấy origin top-level trong iframe; `cosmeticRuleApplies` xử lý domain loại trừ `~domain`.
- Không thêm emoji vào UI/file.
