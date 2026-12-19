(() => {
  'use strict';

  const STYLE_ID = '__adblock_vn_style__';

  const DEFAULT_SETTINGS = {
    enabled: true,
    cosmeticEnabled: true,
    allowlist: [],
    cosmeticRules: [],
  };

  // Selector an phan tu quang cao pho bien (giu danh sach vua phai de khong pha giao dien).
  const GENERIC_SELECTORS = [
    // Google AdSense / Ad Manager
    'ins.adsbygoogle',
    '.adsbygoogle',
    '.google-auto-placed',
    '[id^="google_ads_iframe"]',
    '[id^="google_ads_"]',
    'div[id^="div-gpt-ad"]',
    '[data-google-query-id]',
    // Iframe tu cac mang quang cao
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
    // Mang quang cao Viet Nam
    'iframe[src*="admicro.vn"]',
    'iframe[src*="eclick.vn"]',
    'iframe[src*="adsparc.com"]',
    'iframe[src*="adflex.vn"]',
    '[id^="admzone"]',
    // Widget quang cao / goi y
    '[id^="taboola-"]',
    '.trc_related_container',
    'div.OUTBRAIN',
    '[id^="outbrain_widget"]',
    // Class / id pho bien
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

  let settings = { ...DEFAULT_SETTINGS };
  let activeSelectors = [];
  let observer = null;
  let scanTimer = null;
  const counted = new WeakSet();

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
      // bo qua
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
        // extension da reload
      }
    }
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
    activeSelectors = GENERIC_SELECTORS.concat(custom).filter(isSafeSelector);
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
  });
})();
