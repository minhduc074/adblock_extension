# AdBlock VN — Extension chặn quảng cáo

Extension Manifest V3 cho Chrome / Edge / Cốc Cốc / Brave, chặn quảng cáo và trình theo dõi theo phong cách AdBlock:

- **Chặn mạng** bằng `declarativeNetRequest` với bộ luật sinh từ **EasyList** (28.500 rule tên miền + các mạng quảng cáo Việt Nam như Admicro, Eclick, AdFlex, Ants).
- **Ẩn phần tử quảng cáo** (cosmetic filtering) bằng content script: AdSense, iframe mạng quảng cáo, widget Taboola/Outbrain, các khung `.ad-banner`, `.ad-container`…
- **YouTube**: ẩn quảng cáo masthead/feed/Shorts/companion và tự bỏ qua quảng cáo video (tua hết quảng cáo + bấm nút Bỏ qua khi có), ẩn hộp thoại chặn adblock.
- **Popup** hiện trạng thái, bật/tắt nhanh toàn bộ hoặc riêng trang hiện tại, số mục đã chặn trên trang và tổng cộng, nút tải lại trang.
- **Danh sách cho phép** theo tên miền (bỏ qua cả tên miền con).
- **Bộ lọc tùy chỉnh** theo cú pháp AdBlock cơ bản (chặn/cho phép theo tên miền, mẫu URL, regex, ẩn phần tử theo trang).
- **Thống kê** số mục đã chặn, đặt lại được; **sao lưu / khôi phục** cài đặt dạng JSON.

## Cài đặt

1. Mở `chrome://extensions` (hoặc `edge://extensions`).
2. Bật **Chế độ dành cho nhà phát triển** (Developer mode).
3. Chọn **Tải tiện ích đã giải nén** (Load unpacked) và trỏ tới thư mục `adblock_extension`.
4. Ghim biểu tượng AdBlock VN lên thanh công cụ để dùng popup.

Sau khi sửa code: bấm nút **Tải lại** (Reload) của extension trong `chrome://extensions`, rồi tải lại trang web đang mở.

## Cách dùng

- Bấm icon extension để mở popup:
  - Công tắc trên cùng: bật/tắt toàn bộ.
  - Công tắc ở thẻ "Trang hiện tại": chặn hoặc tạm dừng riêng cho trang đang mở (thêm vào danh sách cho phép).
  - Hai ô số: số mục đã chặn trên trang này và tổng đã chặn.
  - Nút **Tải lại trang** và **Cài đặt**.
- Trang **Cài đặt** (Options):
  - Bật/tắt chặn mạng, ẩn phần tử quảng cáo, hiện số trên icon.
  - Quản lý danh sách cho phép.
  - Nhập bộ lọc tùy chỉnh.
  - Đặt lại thống kê, xuất/nhập tệp sao lưu JSON.

### Cú pháp bộ lọc tùy chỉnh

| Dòng | Ý nghĩa |
| --- | --- |
| `\|\|ads.example.com^` | Chặn tên miền và tên miền con |
| `ads.js`, `/banner/*` | Chặn theo mẫu URL (hỗ trợ `*`, `^`, `\|`, `\|\|`) |
| `/banner\d+/` | Chặn theo regex (RE2) |
| `@@\|\|example.com^` | Cho phép (bỏ chặn) tên miền |
| `example.com##.quang-cao` | Ẩn phần tử trên trang `example.com` |
| `##.my-ad-banner` | Ẩn phần tử trên mọi trang |
| `\|\|ads.example.com^$domain=site.com\|~sub.site.com` | Chỉ chặn khi trang gốc thuộc danh sách |
| `\|\|track.example^$script,image` | Chỉ chặn theo loại tài nguyên |

- Dòng bắt đầu bằng `!` là chú thích; dòng `[Adblock Plus 2.0]` được bỏ qua.
- Tùy chọn chưa hỗ trợ (`$third-party`, `$popup`, `$important`…) làm dòng đó bị bỏ qua — số dòng bị bỏ qua hiện ngay dưới ô nhập khi lưu.

## Cấu trúc

```
adblock_extension/
├── manifest.json               # MV3, khai báo static ruleset + content script + popup/options
├── background/service-worker.js# DNR rules, allowlist, thống kê, badge, messaging
├── content/content.js          # Ẩn phần tử quảng cáo + đếm phần tử đã ẩn
├── popup/                      # Giao diện popup
├── options/                    # Trang cài đặt
├── rules/easylist_rules.json   # Static DNR ruleset (sinh tự động, ~28.5k rule)
├── rules/build-info.json       # Thông tin lần build bộ luật
├── icons/                      # Icon 16/32/48/128
└── tools/
    ├── build_rules.mjs         # Sinh rules/easylist_rules.json từ EasyList
    ├── make_icons.py           # Sinh icon PNG bằng Pillow
    ├── test_logic.mjs          # Test parser, domain, rules, id HTML
    ├── e2e_smoke.mjs           # E2E: load extension trong Chromium headless
    ├── e2e_youtube.mjs         # E2E: selector + cơ chế bỏ qua quảng cáo YouTube
    └── yt_probe.mjs            # Chẩn đoán trang YouTube
```

## Lệnh phát triển

```bash
# Sinh lại bộ luật từ EasyList (cần mạng; --offline để dùng cache tools/cache/)
node tools/build_rules.mjs

# Sinh lại icon (cần Python + Pillow)
python tools/make_icons.py

# Chạy test logic + validate rules + kiểm tra id HTML khớp JS
node tools/test_logic.mjs

# E2E (cần Chromium của Playwright hoặc đặt CHROME_PATH; bản Chrome thường đã bỏ --load-extension)
node tools/e2e_smoke.mjs
node tools/e2e_youtube.mjs   # cần mạng, mở YouTube thật
```

## Giới hạn đã biết

- **Đếm request mạng**: Chrome chỉ cho phép `onRuleMatchedDebug` / `getMatchedRules` với extension unpacked (`declarativeNetRequestFeedback`). Khi chạy unpacked, số đếm gồm cả request mạng bị chặn và phần tử đã ẩn; nếu đóng gói lên store, chặn mạng vẫn hoạt động nhưng số đếm chỉ còn phần tử đã ẩn.
- **Bộ luật EasyList**: chỉ chuyển các rule cấp tên miền `||domain^` (49.073 rule trong EasyList, chọn đều 28.432 rule để nằm trong hạn mức 30.000 rule tĩnh của Chrome) cộng 59 tên miền ưu tiên + 9 bộ lọc YouTube/Facebook/Google pagead. Rule theo đường dẫn/tùy chọn phức tạp không được chuyển tự động; có thể thêm tay qua bộ lọc tùy chỉnh.
- **YouTube**: quảng cáo video được bỏ qua bằng cách tua hết video quảng cáo khi player có class `ad-showing` và bấm nút Bỏ qua; YouTube thay đổi DOM thường xuyên nên nếu còn sót quảng cáo, chạy `node tools/e2e_youtube.mjs` để kiểm tra lại selector/cơ chế. Một số dạng quảng cáo (shorts, khảo sát, khuyến mãi trong luồng phát) có thể cần cập nhật selector.
- **Firefox**: manifest hiện dùng `background.service_worker` và `declarativeNetRequest` theo chuẩn Chrome; chưa chỉnh cho Firefox.
- Selector ẩn phần tử được chọn lọc vừa phải để hạn chế phá giao diện trang; có thể bổ sung bằng bộ lọc `##selector` của riêng bạn.
