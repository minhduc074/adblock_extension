(() => {
  'use strict';

  const STYLE_ID = '__adblock_vn_style__';

  const DEFAULT_SETTINGS = {
    enabled: true,
    cosmeticEnabled: true,
    allowlist: [],
    cosmeticRules: [],
  };

  // Common ad element selectors (kept moderate to avoid breaking page layouts).
  const GENERIC_SELECTORS = [
    // Google AdSense / Ad Manager
    'ins.adsbygoogle',
    '.adsbygoogle',
    '.google-auto-placed',
    '[id^="google_ads_iframe"]',
    '[id^="google_ads_"]',
    'div[id^="div-gpt-ad"]',
    '[data-google-query-id]',
    // Iframes from ad networks
    'iframe[src*="doubleclick.net"]',
    'iframe[src*="googlesyndication.com"]',
    'iframe[src*="googleadservices.com"]',
    'iframe[src*="googletagservices.com"]',
    'iframe[src*="adservice.google.com"]',
    'iframe[src*="adsystem.com"]',
    'iframe[src*="adnxs.com"]',
    'iframe[src*="taboola.com"]',
    'iframe[src*="outbrain.com"]',
    'iframe[src*="criteo.com"]',
    'iframe[src*="mgid.com"]',
    'iframe[src*="revcontent.com"]',
    'iframe[src*="propellerads"]',
    'iframe[src*="onclickads.net"]',
    'iframe[src*="popads.net"]',
    'iframe[src*="adsterra"]',
    'iframe[src*="bidvertiser.com"]',
    'iframe[src*="adcash.com"]',
    'iframe[src*="exoclick.com"]',
    'iframe[src*="juicyads.com"]',
    'iframe[src*="trafficjunky.net"]',
    'iframe[src*="sharethrough.com"]',
    'iframe[src*="teads.tv"]',
    'iframe[src*="smartadserver.com"]',
    'iframe[src*="pubmatic.com"]',
    'iframe[src*="rubiconproject.com"]',
    'iframe[src*="openx.net"]',
    'iframe[src*="casalemedia.com"]',
    'iframe[src*="adform.net"]',
    'iframe[src*="adition.com"]',
    'iframe[src*="media.net"]',
    'iframe[src*="zergnet.com"]',
    // Vietnamese ad networks
    'iframe[src*="admicro.vn"]',
    'iframe[src*="eclick.vn"]',
    'iframe[src*="adsparc.com"]',
    'iframe[src*="adflex.vn"]',
    '[id^="admzone"]',
    // Revive Adserver / ad slot wrappers (motchill.win and other Revive sites)
    '.revive-frame',
    '[id^="revive-"]',
    'section[data-placement][data-slot-w]',
    '.site-header-promo',
    '.site-footer-promo',
    '.catfish-banner',
    '.home-rail-mini-banner',
    // Ad / recommendation widgets
    '[id^="taboola-"]',
    '.trc_related_container',
    'div.OUTBRAIN',
    '[id^="outbrain_widget"]',
    // Common classes / ids
    '.ad-banner',
    '.ad-container',
    '.ad-wrapper',
    '.ad-slot',
    '.ad-unit',
    '.ad-zone',
    '.ad-placement',
    '.advertisement',
    '.advertising',
    '.advert',
    '.ads-container',
    '.ads-wrapper',
    '.ads-box',
    '.ads-banner',
    '.banner-ad',
    '.sponsored-ad',
    '[data-ad]',
    '[data-ad-slot]',
    '[data-ad-unit]',
    '[data-ad-placement]',
    '#ad-banner',
    '#ad-container',
    '#ad-wrapper',
    '#advertisement',
    '#google_ads',
    '#ads-top',
    '#ads-bottom',
    '#ads-sidebar',
    '#sidebar-ads',
    '#banner-ad',
    '#ad-slot',
    '#ad-unit',
    '#ad-zone',
    '#ads-wrapper',
    '#ads-container',
  ];

  // YouTube-specific selectors (feed ads, masthead, player ads, Shorts ads...).
  const YOUTUBE_SELECTORS = [
    '#masthead-ad',
    '#player-ads',
    'ytd-ad-slot-renderer',
    'ytd-display-ad-renderer',
    'ytd-promoted-sparkles-web-renderer',
    'ytd-promoted-sparkles-text-search-renderer',
    'ytd-promoted-video-renderer',
    'ytd-compact-promoted-video-renderer',
    'ytd-search-pyv-renderer',
    'ytd-in-feed-ad-layout-renderer',
    'ytd-companion-slot-renderer',
    'ytd-carousel-ad-renderer',
    'ytd-action-companion-ad-renderer',
    'ytd-banner-promo-renderer',
    'ytd-statement-banner-renderer',
    'ytd-rich-item-renderer:has(ytd-ad-slot-renderer)',
    'ytd-rich-item-renderer:has(ytd-display-ad-renderer)',
    'ytd-rich-item-renderer:has(ytd-in-feed-ad-layout-renderer)',
    'ytd-rich-item-renderer:has(ytd-search-pyv-renderer)',
    'ytd-rich-section-renderer:has(ytd-statement-banner-renderer)',
    'ytd-reel-video-renderer:has(ytd-ad-slot-renderer)',
    '.video-ads',
    '.ytp-ad-module',
    '.ytp-ad-overlay-container',
    '.ytp-ad-overlay-slot',
    '.ytp-ad-image-overlay',
    '.ytp-ad-text-overlay',
    '.ytp-ad-player-overlay',
    '.ytp-ad-player-overlay-layout',
    '.ytp-ad-persistent-progress-bar-container',
    '.ytp-ad-underlay',
    '.ytp-ad-underlay-companion',
    '.ytp-ad-underlay-side-container',
    '.ytp-display-underlay-text-grid-cards',
    'ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-ads"]',
    'ytd-enforcement-message-view-model',
    'tp-yt-paper-dialog:has(ytd-enforcement-message-view-model)',
  ];

  const YOUTUBE_HOST_RE = /(^|\.)(youtube\.com|youtube-nocookie\.com)$/i;

  let settings = { ...DEFAULT_SETTINGS };
  let activeSelectors = [];
  let observer = null;
  let scanTimer = null;
  let youtubeTimer = null;
  let lastAdSeekAt = 0;
  const counted = new WeakSet();
  // Last finite duration seen while no ad was showing, keyed by player element.
  const contentDurations = new WeakMap();

  function stripWww(host) {
    return host.startsWith('www.') && host.length > 4 ? host.slice(4) : host;
  }

  function topHostname() {
    try {
      if (window.top === window) return stripWww(location.hostname.toLowerCase());
      if (location.ancestorOrigins && location.ancestorOrigins.length) {
        const origin = location.ancestorOrigins[location.ancestorOrigins.length - 1];
        const host = new URL(origin).hostname.toLowerCase();
        if (host) return stripWww(host);
      }
      if (document.referrer) {
        const host = new URL(document.referrer).hostname.toLowerCase();
        if (host) return stripWww(host);
      }
    } catch {
      // ignore
    }
    return stripWww(location.hostname.toLowerCase());
  }

  function isAllowlisted(host) {
    return (settings.allowlist || []).some((entry) => host === entry || host.endsWith('.' + entry));
  }

  function shouldRun() {
    if (!settings.enabled || !settings.cosmeticEnabled) return false;
    const host = topHostname();
    if (!host) return false;
    return !isAllowlisted(host);
  }

  function cosmeticRuleApplies(rule, host) {
    const domains = rule.domains || [];
    if (!domains.length) return true;
    let hasPositive = false;
    let matched = false;
    for (const raw of domains) {
      if (raw.startsWith('~')) {
        const base = raw.slice(1);
        if (host === base || host.endsWith('.' + base)) return false;
      } else {
        hasPositive = true;
        if (host === raw || host.endsWith('.' + raw)) matched = true;
      }
    }
    return hasPositive ? matched : true;
  }

  function isSafeSelector(selector) {
    if (!selector || typeof selector !== 'string') return false;
    const trimmed = selector.trim();
    if (!trimmed || /[{}]/.test(trimmed)) return false;
    if (/^(html|body|:root)$/i.test(trimmed)) return false;
    return true;
  }

  function injectStyle(css) {
    const root = document.head || document.documentElement;
    if (!root) return false;
    let style = document.getElementById(STYLE_ID);
    if (!style) {
      style = document.createElement('style');
      style.id = STYLE_ID;
      root.appendChild(style);
    }
    if (style.textContent !== css) style.textContent = css;
    return true;
  }

  function removeStyle() {
    const style = document.getElementById(STYLE_ID);
    if (style) style.remove();
  }

  function scheduleScan(delay = 150) {
    if (scanTimer) clearTimeout(scanTimer);
    scanTimer = setTimeout(() => {
      scanTimer = null;
      scan();
    }, delay);
  }

  function scan() {
    if (!shouldRun() || !activeSelectors.length) return;
    let added = 0;
    for (const selector of activeSelectors) {
      if (!isSafeSelector(selector)) continue;
      let elements;
      try {
        elements = document.querySelectorAll(selector);
      } catch {
        continue;
      }
      for (const el of elements) {
        if (counted.has(el)) continue;
        counted.add(el);
        const tag = el.tagName;
        if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'LINK' || tag === 'META' || tag === 'NOSCRIPT' || tag === 'TEMPLATE') {
          continue;
        }
        added++;
      }
    }
    if (added > 0) {
      try {
        const result = chrome.runtime.sendMessage({ type: 'cosmeticCount', count: added });
        if (result && typeof result.catch === 'function') result.catch(() => {});
      } catch {
        // extension was reloaded
      }
    }
  }

  function isYouTubeFrame() {
    return YOUTUBE_HOST_RE.test(location.hostname || '');
  }

  function isLiveYouTubePlayer(player) {
    if (player.querySelector('.ytp-live, .ytp-live-badge-is-livehead')) return true;
    const badge = player.querySelector('.ytp-live-badge');
    if (!badge) return false;
    try {
      return getComputedStyle(badge).display !== 'none';
    } catch {
      return false;
    }
  }

  // Skip YouTube video ads: seek the ad video to the end and click the skip button if present.
  function skipYouTubeAds() {
    if (!isYouTubeFrame() || !shouldRun()) return;
    const player = document.querySelector('#movie_player, .html5-video-player');
    if (!player) return;
    const video = player.querySelector('video.html5-main-video') || player.querySelector('video');
    const underlay = player.querySelector('.ytp-ad-underlay');
    if (underlay) {
      for (const media of underlay.querySelectorAll('video, audio')) {
        try {
          media.muted = true;
          media.pause();
        } catch {
          // ignore
        }
      }
    }
    const adShowing =
      player.classList.contains('ad-showing') ||
      player.classList.contains('ad-interrupting') ||
      !!player.querySelector('.ytp-ad-player-overlay');
    if (!adShowing) {
      if (video && Number.isFinite(video.duration) && video.duration > 0) {
        contentDurations.set(player, video.duration);
      }
      return;
    }

    const skipButton = player.querySelector(
      '.ytp-ad-skip-button, .ytp-ad-skip-button-modern, .ytp-skip-ad-button, .ytp-ad-skip-button-container button, button.ytp-skip-ad-button'
    );
    if (skipButton) {
      try {
        skipButton.click();
      } catch {
        // ignore
      }
    }

    const closeButton = player.querySelector(
      '.ytp-ad-overlay-close-button, .ytp-ad-overlay-close-container'
    );
    if (closeButton) {
      try {
        closeButton.click();
      } catch {
        // ignore
      }
    }

    if (!video || video.ended || video.seeking) return;
    try {
      const duration = video.duration;
      if (!Number.isFinite(duration) || duration <= 0) return;
      if (video.currentTime >= duration - 0.1) return;
      // Live streams report the stream uptime as the video duration. Seeking to
      // it makes YouTube reload the live stream in a loop, so only seek when the
      // element is playing a separate ad clip (shorter than the live duration).
      if (isLiveYouTubePlayer(player)) {
        const contentDuration = contentDurations.get(player) || 0;
        if (!contentDuration || duration >= contentDuration - 1) return;
      }
      const now = Date.now();
      if (now - lastAdSeekAt < 1000) return;
      lastAdSeekAt = now;
      video.currentTime = Math.max(0, duration - 0.05);
    } catch {
      // ignore
    }
  }

  function startYouTubeSkipper() {
    if (youtubeTimer || !isYouTubeFrame()) return;
    youtubeTimer = setInterval(skipYouTubeAds, 300);
    skipYouTubeAds();
  }

  function applyCosmetic() {
    if (!document.documentElement) {
      document.addEventListener('DOMContentLoaded', applyCosmetic, { once: true });
      return;
    }
    if (!shouldRun()) {
      activeSelectors = [];
      removeStyle();
      return;
    }
    const host = topHostname();
    const custom = (settings.cosmeticRules || [])
      .filter((rule) => rule && cosmeticRuleApplies(rule, host))
      .map((rule) => rule.selector);
    const youtube = isYouTubeFrame() ? YOUTUBE_SELECTORS : [];
    activeSelectors = GENERIC_SELECTORS.concat(youtube, custom).filter(isSafeSelector);
    const css = activeSelectors.map((selector) => `${selector}{display:none!important}`).join('\n');
    injectStyle(css);
    scheduleScan(0);
  }

  function startObserver() {
    if (observer || !document.documentElement) return;
    observer = new MutationObserver(() => scheduleScan());
    observer.observe(document.documentElement, { childList: true, subtree: true });
  }

  async function loadSettings() {
    try {
      const { settings: saved } = await chrome.storage.local.get('settings');
      settings = { ...DEFAULT_SETTINGS, ...(saved || {}) };
    } catch {
      settings = { ...DEFAULT_SETTINGS };
    }
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.settings) {
      settings = { ...DEFAULT_SETTINGS, ...(changes.settings.newValue || {}) };
      applyCosmetic();
    }
  });

  document.addEventListener('DOMContentLoaded', () => {
    applyCosmetic();
    scheduleScan(0);
  });
  window.addEventListener('load', () => scheduleScan(0));

  loadSettings().then(() => {
    applyCosmetic();
    startObserver();
    startYouTubeSkipper();
  });
})();
