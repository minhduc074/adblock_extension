(() => {
  'use strict';

  // Runs in the page's MAIN world at document_start. Removes ad scheduling data
  // from YouTube player responses before the player sees it, without tripping
  // YouTube's anti-adblock detection:
  // - adSlots is removed (live side-by-side/underlay ads, ad fulfillment).
  // - adPlacements is replaced with a harmless AD_PLACEMENT_KIND_START
  //   forecasting placeholder. YouTube cross-checks SABR preroll context
  //   updates against a START placement (m.p_ detector) and blocks playback
  //   when it is missing, so a placeholder must stay.
  // - playerAds/adBreakHeartbeatParams are left untouched: removing them makes
  //   the player wait forever for an ad it can no longer schedule.
  // Request/Response probes (data: Request bait) and non-player URLs are
  // ignored so the fetch wrapper itself is not detected.
  if (window.__adblockVnYtAdsPatched) return;
  try {
    Object.defineProperty(window, '__adblockVnYtAdsPatched', { value: true });
  } catch {
    window.__adblockVnYtAdsPatched = true;
  }

  // Clear a previously persisted adblock-detection flag so YouTube re-evaluates
  // the page instead of reusing a stale "detected" state.
  try {
    const raw = localStorage.getItem('adblock');
    if (raw && raw.includes('"isDetected":true')) localStorage.removeItem('adblock');
  } catch {
    // ignore
  }

  const AD_KEYS = ['adSlots'];
  const PLAYER_URL_RE = /\/youtubei\/v1\/(?:player|get_watch)(?:\/|\?|$)/;
  const requestUrlGetter =
    typeof Request === 'function' && Request.prototype
      ? Object.getOwnPropertyDescriptor(Request.prototype, 'url')?.get
      : null;

  function makePlaceholder() {
    return {
      adPlacementRenderer: {
        config: {
          adPlacementConfig: {
            kind: 'AD_PLACEMENT_KIND_START',
            adTimeOffset: { offsetStartMilliseconds: '0', offsetEndMilliseconds: '-1' },
            hideCueRangeMarker: true,
          },
        },
        renderer: { clientForecastingAdRenderer: {} },
        adSlotLoggingData: {},
      },
    };
  }

  function stripAds(value, depth = 0) {
    if (!value || typeof value !== 'object' || depth > 6) return false;
    let changed = false;
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) {
        if (stripAds(value[i], depth + 1)) changed = true;
      }
      return changed;
    }
    if (Object.prototype.hasOwnProperty.call(value, 'adPlacements')) {
      if (Array.isArray(value.adPlacements) && value.adPlacements.length > 0) {
        value.adPlacements = [makePlaceholder()];
        changed = true;
      }
    }
    for (const key of AD_KEYS) {
      if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
      const item = value[key];
      if (Array.isArray(item)) {
        try {
          item.length = 0;
        } catch {
          // ignore
        }
      }
      try {
        delete value[key];
        changed = true;
      } catch {
        // ignore
      }
    }
    for (const key of Object.keys(value)) {
      if (AD_KEYS.includes(key) || key === 'adPlacements') continue;
      if (stripAds(value[key], depth + 1)) changed = true;
    }
    return changed;
  }

  try {
    if (window.ytInitialPlayerResponse) stripAds(window.ytInitialPlayerResponse);
    let initialResponse = window.ytInitialPlayerResponse;
    Object.defineProperty(window, 'ytInitialPlayerResponse', {
      configurable: true,
      enumerable: true,
      get() {
        return initialResponse;
      },
      set(value) {
        if (value && typeof value === 'object') stripAds(value);
        initialResponse = value;
      },
    });
  } catch {
    // ignore
  }

  function isPlayerUrl(url) {
    return typeof url === 'string' && PLAYER_URL_RE.test(url);
  }

  function fetchUrlOf(input) {
    if (typeof input === 'string') return input;
    if (input && typeof input === 'object') {
      if (typeof Request === 'function' && input instanceof Request) {
        const trueUrl = requestUrlGetter ? requestUrlGetter.call(input) : input.url;
        if (!/^https?:/i.test(trueUrl || '')) return '';
        return trueUrl;
      }
      return input.url || input.href || '';
    }
    return '';
  }

  function rewriteResponse(response) {
    try {
      if (!response || !response.ok) return Promise.resolve(response);
      const type = (response.headers.get('content-type') || '').toLowerCase();
      if (!type.includes('json')) return Promise.resolve(response);
      return response
        .clone()
        .text()
        .then((text) => {
          let data;
          try {
            data = JSON.parse(text);
          } catch {
            return response;
          }
          if (!stripAds(data)) return response;
          const headers = new Headers(response.headers);
          headers.delete('content-length');
          headers.delete('content-encoding');
          return new Response(JSON.stringify(data), {
            status: response.status,
            statusText: response.statusText,
            headers,
          });
        })
        .catch(() => response);
    } catch {
      return Promise.resolve(response);
    }
  }

  const originalFetch = window.fetch;
  if (typeof originalFetch === 'function') {
    window.fetch = function (input, init) {
      const url = fetchUrlOf(input);
      const result = originalFetch.apply(this, arguments);
      if (!isPlayerUrl(url)) return result;
      return result.then(rewriteResponse);
    };
  }

  const xhrProto = window.XMLHttpRequest && window.XMLHttpRequest.prototype;
  if (xhrProto && typeof xhrProto.open === 'function') {
    const rawOpen = xhrProto.open;
    const responseDesc = Object.getOwnPropertyDescriptor(xhrProto, 'response');
    const textDesc = Object.getOwnPropertyDescriptor(xhrProto, 'responseText');

    const patchXhr = (xhr) => {
      if (xhr.__adblockVnPatched) return;
      try {
        Object.defineProperty(xhr, '__adblockVnPatched', { value: true });
      } catch {
        return;
      }
      let cachedRaw = null;
      let cachedValue = null;
      const rewriteRaw = (raw) => {
        if (raw == null) return raw;
        if (raw === cachedRaw) return cachedValue;
        if (typeof raw === 'string') {
          try {
            const data = JSON.parse(raw);
            cachedRaw = raw;
            cachedValue = stripAds(data) ? JSON.stringify(data) : raw;
            return cachedValue;
          } catch {
            return raw;
          }
        }
        if (
          typeof raw === 'object' &&
          (Array.isArray(raw) || Object.getPrototypeOf(raw) === Object.prototype)
        ) {
          stripAds(raw);
          cachedRaw = raw;
          cachedValue = raw;
          return raw;
        }
        return raw;
      };
      const wrapGetter = (prop, desc) => {
        if (!desc || typeof desc.get !== 'function') return;
        try {
          Object.defineProperty(xhr, prop, {
            configurable: true,
            enumerable: desc.enumerable,
            get() {
              return rewriteRaw(desc.get.call(this));
            },
          });
        } catch {
          // ignore
        }
      };
      wrapGetter('responseText', textDesc);
      wrapGetter('response', responseDesc);
    };

    xhrProto.open = function (method, url) {
      try {
        const href =
          typeof url === 'string'
            ? url
            : url && typeof url === 'object'
              ? url.href || url.url || ''
              : String(url || '');
        if (isPlayerUrl(href)) patchXhr(this);
      } catch {
        // ignore
      }
      return rawOpen.apply(this, arguments);
    };
  }
})();
