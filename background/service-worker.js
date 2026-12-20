'use strict';

const DEFAULT_SETTINGS = {
  enabled: true,
  networkEnabled: true,
  cosmeticEnabled: true,
  showBadge: true,
  allowlist: [],
  customFilters: '',
  cosmeticRules: [],
};

const STATIC_RULESET_ID = 'easylist';
// Static rules with id below this threshold are block rules; static allow rules start at 60000.
const STATIC_ALLOW_RULE_MIN_ID = 60000;
// Dynamic rules: block ids 1..N, allow ids start at 90000.
const DYNAMIC_ALLOW_RULE_MIN_ID = 90000;
const MAX_DYNAMIC_BLOCK_RULES = 15000;
const MAX_DYNAMIC_ALLOW_RULES = 4000;
const DYNAMIC_RULESET_ID =
  (chrome.declarativeNetRequest && chrome.declarativeNetRequest.DYNAMIC_RULESET_ID) || '_dynamic';

// YouTube's anti-adblock checks probe these URLs and treat blocked/failed
// responses as adblocking (pagead/id, ad_status.js, atr/qoe/ad_companion).
// Allow them on YouTube pages so only the real ad requests stay blocked.
const YOUTUBE_PROBE_ALLOW_FILTERS = [
  '||doubleclick.net/pagead/id',
  '||doubleclick.net/instream/ad_status.js',
  '||youtube.com/ad_companion',
  '||youtube.com/api/stats/atr',
  '||youtube.com/api/stats/qoe',
  '||youtube.com/ptracking',
  '||google.com/pagead/lvz',
  '||google.com.vn/pagead/lvz',
];

const DOMAIN_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

const RESOURCE_TYPE_MAP = {
  script: 'script',
  image: 'image',
  stylesheet: 'stylesheet',
  css: 'stylesheet',
  xmlhttprequest: 'xmlhttprequest',
  xhr: 'xmlhttprequest',
  subdocument: 'sub_frame',
  frame: 'sub_frame',
  font: 'font',
  media: 'media',
  object: 'object',
  ping: 'ping',
  websocket: 'websocket',
  other: 'other',
};

// ---------- Settings cache ----------

let cachedSettings = { ...DEFAULT_SETTINGS };

const settingsReady = chrome.storage.local.get('settings').then(({ settings }) => {
  cachedSettings = { ...DEFAULT_SETTINGS, ...(settings || {}) };
  return cachedSettings;
});

async function getSettings() {
  await settingsReady;
  return cachedSettings;
}

async function writeSettings(next) {
  cachedSettings = next;
  await chrome.storage.local.set({ settings: next });
  return next;
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.settings) {
    cachedSettings = { ...DEFAULT_SETTINGS, ...(changes.settings.newValue || {}) };
  }
});

// ---------- Domain helpers ----------

function stripWww(host) {
  return host.startsWith('www.') && host.length > 4 ? host.slice(4) : host;
}

function hostnameOf(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    return stripWww(u.hostname.toLowerCase());
  } catch {
    return '';
  }
}

function normalizeDomain(input) {
  let s = String(input || '').trim().toLowerCase();
  if (!s) return '';
  if (!/^[a-z][a-z0-9+.-]*:\/\//.test(s)) s = 'http://' + s;
  try {
    s = new URL(s).hostname;
  } catch {
    return '';
  }
  s = stripWww(s.replace(/\.$/, ''));
  if (s === 'localhost') return s;
  return DOMAIN_RE.test(s) ? s : '';
}

function normalizeAllowlist(list) {
  const raw = Array.isArray(list)
    ? list
    : String(list || '').split(/[\n,]+/);
  const out = [];
  for (const item of raw) {
    const d = normalizeDomain(item);
    if (d && !out.includes(d)) out.push(d);
  }
  return out;
}

function isAllowlisted(host, allowlist) {
  if (!host) return false;
  return (allowlist || []).some((entry) => host === entry || host.endsWith('.' + entry));
}

// ---------- Custom filter parser ----------

function parseOptions(options) {
  const result = {
    initiatorDomains: [],
    excludedInitiatorDomains: [],
    resourceTypes: [],
  };
  for (const opt of options) {
    if (!opt) continue;
    if (opt.startsWith('domain=')) {
      for (const raw of opt.slice(7).split('|')) {
        const dom = raw.trim().toLowerCase().replace(/^www\./, '');
        if (!dom) continue;
        if (dom.startsWith('~')) result.excludedInitiatorDomains.push(dom.slice(1));
        else result.initiatorDomains.push(dom);
      }
      continue;
    }
    const mapped = RESOURCE_TYPE_MAP[opt.toLowerCase()];
    if (mapped) {
      result.resourceTypes.push(mapped);
      continue;
    }
    return null; // unsupported option -> skip the whole line
  }
  return result;
}

function parseCustomFilters(text) {
  const blocks = [];
  const exceptions = [];
  const cosmetic = [];
  let skipped = 0;

  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('!') || line.startsWith('[')) continue;

    const cosmeticMatch = /^([^#\s]*)(#@?#)(.+)$/.exec(line);
    if (cosmeticMatch) {
      const [, domainsRaw, sep, selectorRaw] = cosmeticMatch;
      if (sep === '##') {
        const selector = selectorRaw.trim();
        if (selector) {
          cosmetic.push({
            domains: domainsRaw
              .split(',')
              .map((d) => d.trim().toLowerCase().replace(/^www\./, ''))
              .filter(Boolean),
            selector,
          });
        }
      }
      continue;
    }

    let exception = false;
    let body = line;
    if (body.startsWith('@@')) {
      exception = true;
      body = body.slice(2);
    }

    let regex = null;
    let pattern = body;
    let options = [];
    if (/^\/.+\/$/.test(body)) {
      regex = body.slice(1, -1);
      pattern = '';
    } else {
      const dollar = body.indexOf('$');
      if (dollar >= 0) {
        pattern = body.slice(0, dollar);
        options = body
          .slice(dollar + 1)
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
      }
    }

    if (!regex && !pattern) {
      skipped++;
      continue;
    }
    const parsedOptions = parseOptions(options);
    if (!parsedOptions) {
      skipped++;
      continue;
    }
    const item = { pattern, regex, ...parsedOptions };
    if (exception) exceptions.push(item);
    else blocks.push(item);
  }

  return { blocks, exceptions, cosmetic, skipped };
}

function isDomainOnlyException(item) {
  return (
    !item.regex &&
    /^\|\|[^/^*]+(\^)?$/.test(item.pattern) &&
    !item.resourceTypes.length &&
    !item.initiatorDomains.length &&
    !item.excludedInitiatorDomains.length
  );
}

function makeCondition(item) {
  const condition = {};
  if (item.regex) condition.regexFilter = item.regex;
  else condition.urlFilter = item.pattern;
  if (item.initiatorDomains.length) condition.initiatorDomains = item.initiatorDomains;
  if (item.excludedInitiatorDomains.length) {
    condition.excludedInitiatorDomains = item.excludedInitiatorDomains;
  }
  if (item.resourceTypes.length) condition.resourceTypes = item.resourceTypes;
  return condition;
}

function buildDynamicRules(settings) {
  const rules = [];
  let nextBlockId = 1;

  // Allowlist rules take the highest priority.
  const allowHosts = normalizeAllowlist(settings.allowlist).slice(0, MAX_DYNAMIC_ALLOW_RULES);
  let nextAllowId = DYNAMIC_ALLOW_RULE_MIN_ID;
  let allowRuleCount = 0;
  for (const host of allowHosts) {
    rules.push({
      id: nextAllowId++,
      priority: 1000,
      action: { type: 'allowAllRequests' },
      condition: { urlFilter: `||${host}^`, resourceTypes: ['main_frame'] },
    });
    allowRuleCount++;
  }

  for (const urlFilter of YOUTUBE_PROBE_ALLOW_FILTERS) {
    if (allowRuleCount >= MAX_DYNAMIC_ALLOW_RULES) break;
    rules.push({
      id: nextAllowId++,
      priority: 900,
      action: { type: 'allow' },
      condition: {
        urlFilter,
        initiatorDomains: ['youtube.com', 'youtube-nocookie.com'],
        resourceTypes: ['script', 'xmlhttprequest', 'other'],
      },
    });
    allowRuleCount++;
  }

  const parsed = parseCustomFilters(settings.customFilters);
  for (const item of parsed.exceptions) {
    if (allowRuleCount >= MAX_DYNAMIC_ALLOW_RULES) break;
    allowRuleCount++;
    if (isDomainOnlyException(item)) {
      rules.push({
        id: nextAllowId++,
        priority: 900,
        action: { type: 'allowAllRequests' },
        condition: { urlFilter: item.pattern, resourceTypes: ['main_frame'] },
      });
    } else {
      rules.push({
        id: nextAllowId++,
        priority: 20,
        action: { type: 'allow' },
        condition: makeCondition(item),
      });
    }
  }

  for (const item of parsed.blocks) {
    if (nextBlockId > MAX_DYNAMIC_BLOCK_RULES) break;
    rules.push({
      id: nextBlockId++,
      priority: 1,
      action: { type: 'block' },
      condition: makeCondition(item),
    });
  }

  return {
    rules,
    summary: {
      blockRules: parsed.blocks.length,
      exceptionRules: parsed.exceptions.length,
      cosmeticRules: parsed.cosmetic.length,
      skipped: parsed.skipped,
      cosmetic: parsed.cosmetic,
    },
  };
}

async function applyDynamicRules(rules) {
  let existing = [];
  try {
    existing = await chrome.declarativeNetRequest.getDynamicRules();
  } catch {
    existing = [];
  }
  const removeRuleIds = existing.map((r) => r.id);
  if (!rules.length) {
    if (removeRuleIds.length) {
      await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds });
    }
    return { added: 0, invalid: 0 };
  }
  try {
    await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds, addRules: rules });
    return { added: rules.length, invalid: 0 };
  } catch (err) {
    // Some rule is invalid -> add rules one by one to skip broken ones (small lists only).
    if (rules.length > 800) throw err;
    if (removeRuleIds.length) {
      await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds });
    }
    let added = 0;
    let invalid = 0;
    for (const rule of rules) {
      try {
        await chrome.declarativeNetRequest.updateDynamicRules({ addRules: [rule] });
        added++;
      } catch {
        invalid++;
      }
    }
    return { added, invalid };
  }
}

async function rebuildRules() {
  const settings = await getSettings();
  const networkOn = settings.enabled && settings.networkEnabled;

  try {
    await chrome.declarativeNetRequest.updateEnabledRulesets(
      networkOn
        ? { enableRulesetIds: [STATIC_RULESET_ID], disableRulesetIds: [] }
        : { enableRulesetIds: [], disableRulesetIds: [STATIC_RULESET_ID] }
    );
  } catch (err) {
    console.warn('[AdBlock VN] updateEnabledRulesets:', err);
  }

  if (!networkOn) {
    try {
      await applyDynamicRules([]);
    } catch (err) {
      console.warn('[AdBlock VN] clear dynamic rules:', err);
    }
    return { added: 0, invalid: 0 };
  }

  const { rules, summary } = buildDynamicRules(settings);
  let result = { added: 0, invalid: 0 };
  try {
    result = await applyDynamicRules(rules);
  } catch (err) {
    console.warn('[AdBlock VN] applyDynamicRules:', err);
  }
  return { ...summary, ...result };
}

// ---------- Stats + badge ----------

let baseTotal = 0;
let addedTotal = 0;
let totalDirty = false;
const statsReady = chrome.storage.local
  .get('stats')
  .then(({ stats }) => {
    if (stats && Number.isFinite(stats.totalBlocked)) baseTotal = stats.totalBlocked;
  })
  .catch(() => {});

const tabCounts = new Map();
let sessionReady = chrome.storage.session
  .get('tabCounts')
  .then(({ tabCounts: saved }) => {
    if (!saved) return;
    for (const [key, value] of Object.entries(saved)) {
      const id = Number(key);
      if (Number.isInteger(id) && !tabCounts.has(id)) {
        tabCounts.set(id, {
          net: Number(value && value.net) || 0,
          cosmetic: Number(value && value.cosmetic) || 0,
        });
      }
    }
  })
  .catch(() => {});

const dirtyTabs = new Set();
let flushTimer = null;

function scheduleFlush() {
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    flush().catch(() => {});
  }, 400);
}

async function flush() {
  await Promise.all([statsReady, sessionReady]);
  if (totalDirty) {
    totalDirty = false;
    await chrome.storage.local.set({ stats: { totalBlocked: baseTotal + addedTotal } });
  }
  if (dirtyTabs.size) {
    const snapshot = {};
    for (const [id, counts] of tabCounts) snapshot[id] = counts;
    dirtyTabs.clear();
    await chrome.storage.session.set({ tabCounts: snapshot });
  }
}

function getTabCounts(tabId) {
  return tabCounts.get(tabId) || { net: 0, cosmetic: 0 };
}

function recordBlocked(tabId, field, count = 1) {
  if (!Number.isFinite(count) || count <= 0) return;
  addedTotal += count;
  totalDirty = true;
  if (tabId >= 0) {
    const counts = getTabCounts(tabId);
    const next = { net: counts.net, cosmetic: counts.cosmetic };
    next[field] += count;
    tabCounts.set(tabId, next);
    dirtyTabs.add(tabId);
    scheduleBadge(tabId);
  }
  scheduleFlush();
}

const badgeTimers = new Map();

function scheduleBadge(tabId) {
  if (badgeTimers.has(tabId)) return;
  badgeTimers.set(
    tabId,
    setTimeout(() => {
      badgeTimers.delete(tabId);
      updateBadge(tabId).catch(() => {});
    }, 150)
  );
}

async function updateBadge(tabId) {
  const settings = await getSettings();
  let tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch {
    return;
  }
  const host = hostnameOf(tab.url || tab.pendingUrl || '');
  let text = '';
  let color = '#e53935';
  if (!settings.enabled) {
    text = 'OFF';
    color = '#9e9e9e';
  } else if (host && isAllowlisted(host, settings.allowlist)) {
    text = 'OFF';
    color = '#9e9e9e';
  } else if (settings.showBadge) {
    const counts = getTabCounts(tabId);
    const total = counts.net + counts.cosmetic;
    if (total > 0) text = total > 999 ? '999+' : String(total);
  }
  try {
    await chrome.action.setBadgeBackgroundColor({ tabId, color });
    await chrome.action.setBadgeText({ tabId, text });
  } catch {
    // tab already closed
  }
}

async function refreshAllBadges() {
  const tabs = await chrome.tabs.query({});
  for (const tab of tabs) {
    if (tab.id != null) scheduleBadge(tab.id);
  }
}

function resetTab(tabId) {
  tabCounts.set(tabId, { net: 0, cosmetic: 0 });
  dirtyTabs.add(tabId);
  scheduleFlush();
  scheduleBadge(tabId);
}

// ---------- DNR match counting (unpacked extensions only) ----------

if (chrome.declarativeNetRequest && chrome.declarativeNetRequest.onRuleMatchedDebug) {
  chrome.declarativeNetRequest.onRuleMatchedDebug.addListener((info) => {
    (async () => {
      try {
        const settings = await getSettings();
        if (!settings.enabled || !settings.networkEnabled) return;
        const { rule, request } = info;
        let isAllow = false;
        if (rule.rulesetId === STATIC_RULESET_ID) {
          isAllow = rule.ruleId >= STATIC_ALLOW_RULE_MIN_ID;
        } else if (rule.rulesetId === DYNAMIC_RULESET_ID) {
          isAllow = rule.ruleId >= DYNAMIC_ALLOW_RULE_MIN_ID;
        }
        if (isAllow) return;
        const tabId = typeof request.tabId === 'number' ? request.tabId : -1;
        recordBlocked(tabId, 'net', 1);
      } catch {
        // ignore
      }
    })();
  });
}

// ---------- Tab events ----------

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === 'loading') {
    resetTab(tabId);
  } else if (changeInfo.status === 'complete' || changeInfo.url) {
    scheduleBadge(tabId);
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  tabCounts.delete(tabId);
  dirtyTabs.add(tabId);
  scheduleFlush();
});

// ---------- Messaging ----------

async function getPopupState(msg) {
  const settings = await getSettings();
  const tabId = Number(msg.tabId);
  const host = hostnameOf(msg.url || '');
  const allowed = host ? isAllowlisted(host, settings.allowlist) : false;
  const counts = Number.isInteger(tabId) ? getTabCounts(tabId) : { net: 0, cosmetic: 0 };
  await statsReady;
  return {
    settings: {
      enabled: settings.enabled,
      networkEnabled: settings.networkEnabled,
      cosmeticEnabled: settings.cosmeticEnabled,
      showBadge: settings.showBadge,
    },
    host,
    supported: !!host,
    allowed,
    counts: {
      net: counts.net,
      cosmetic: counts.cosmetic,
      total: counts.net + counts.cosmetic,
    },
    totalBlocked: baseTotal + addedTotal,
    countMode: chrome.declarativeNetRequest && chrome.declarativeNetRequest.onRuleMatchedDebug ? 'debug' : 'cosmetic',
  };
}

async function handleSetSettings(msg) {
  const current = await getSettings();
  const next = { ...current };
  for (const key of ['enabled', 'networkEnabled', 'cosmeticEnabled', 'showBadge']) {
    if (typeof msg.settings?.[key] === 'boolean') next[key] = msg.settings[key];
  }
  await writeSettings(next);
  await rebuildRules();
  await refreshAllBadges();
  return {
    settings: {
      enabled: next.enabled,
      networkEnabled: next.networkEnabled,
      cosmeticEnabled: next.cosmeticEnabled,
      showBadge: next.showBadge,
    },
  };
}

async function handleSetSiteAllowed(msg) {
  const host = normalizeDomain(msg.hostname);
  if (!host) return { allowed: false, allowlist: (await getSettings()).allowlist };
  const settings = await getSettings();
  let allowlist = normalizeAllowlist(settings.allowlist);
  if (msg.allowed) {
    if (!isAllowlisted(host, allowlist)) allowlist.push(host);
  } else {
    allowlist = allowlist.filter((entry) => !(host === entry || host.endsWith('.' + entry)));
  }
  const next = { ...settings, allowlist };
  await writeSettings(next);
  await rebuildRules();
  await refreshAllBadges();
  return { allowed: isAllowlisted(host, allowlist), allowlist };
}

async function handleSaveOptions(msg) {
  const current = await getSettings();
  const next = { ...current };
  const patch = msg.settings || {};
  for (const key of ['enabled', 'networkEnabled', 'cosmeticEnabled', 'showBadge']) {
    if (typeof patch[key] === 'boolean') next[key] = patch[key];
  }
  if (patch.allowlist !== undefined) next.allowlist = normalizeAllowlist(patch.allowlist);
  if (typeof patch.customFilters === 'string') next.customFilters = patch.customFilters;

  // Parse first so cosmeticRules can be stored for the content script.
  const parsed = parseCustomFilters(next.customFilters);
  next.cosmeticRules = parsed.cosmetic;

  await writeSettings(next);
  const ruleResult = await rebuildRules();
  await refreshAllBadges();
  return {
    ok: true,
    settings: next,
    summary: {
      blockRules: parsed.blocks.length,
      exceptionRules: parsed.exceptions.length,
      cosmeticRules: parsed.cosmetic.length,
      skipped: parsed.skipped,
      dynamicAdded: ruleResult.added ?? 0,
      dynamicInvalid: ruleResult.invalid ?? 0,
    },
  };
}

async function handleResetStats() {
  baseTotal = 0;
  addedTotal = 0;
  totalDirty = true;
  await statsReady;
  tabCounts.clear();
  dirtyTabs.clear();
  await chrome.storage.local.set({ stats: { totalBlocked: 0 } });
  try {
    await chrome.storage.session.set({ tabCounts: {} });
  } catch {
    // ignore
  }
  await refreshAllBadges();
  return { ok: true };
}

async function handleExportData() {
  const settings = await getSettings();
  await statsReady;
  return {
    app: 'adblock-vn',
    version: chrome.runtime.getManifest().version,
    exportedAt: new Date().toISOString(),
    settings: {
      enabled: settings.enabled,
      networkEnabled: settings.networkEnabled,
      cosmeticEnabled: settings.cosmeticEnabled,
      showBadge: settings.showBadge,
      allowlist: settings.allowlist,
      customFilters: settings.customFilters,
    },
    totalBlocked: baseTotal + addedTotal,
  };
}

async function handleImportData(msg) {
  const data = msg.data;
  if (!data || typeof data !== 'object' || !data.settings) {
    throw new Error('Invalid backup file');
  }
  const current = await getSettings();
  const incoming = data.settings;
  const next = { ...current };
  for (const key of ['enabled', 'networkEnabled', 'cosmeticEnabled', 'showBadge']) {
    if (typeof incoming[key] === 'boolean') next[key] = incoming[key];
  }
  if (incoming.allowlist !== undefined) next.allowlist = normalizeAllowlist(incoming.allowlist);
  if (typeof incoming.customFilters === 'string') next.customFilters = incoming.customFilters;
  next.cosmeticRules = parseCustomFilters(next.customFilters).cosmetic;
  await writeSettings(next);
  await rebuildRules();
  await refreshAllBadges();
  return { ok: true };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      switch (msg && msg.type) {
        case 'getPopupState':
          sendResponse(await getPopupState(msg));
          break;
        case 'setSettings':
          sendResponse(await handleSetSettings(msg));
          break;
        case 'setSiteAllowed':
          sendResponse(await handleSetSiteAllowed(msg));
          break;
        case 'saveOptions':
          sendResponse(await handleSaveOptions(msg));
          break;
        case 'resetStats':
          sendResponse(await handleResetStats());
          break;
        case 'exportData':
          sendResponse(await handleExportData());
          break;
        case 'importData':
          sendResponse(await handleImportData(msg));
          break;
        case 'cosmeticCount': {
          const settings = await getSettings();
          if (settings.enabled && settings.cosmeticEnabled) {
            const tabId = sender.tab && typeof sender.tab.id === 'number' ? sender.tab.id : -1;
            recordBlocked(tabId, 'cosmetic', Number(msg.count) || 0);
          }
          sendResponse({ ok: true });
          break;
        }
        default:
          sendResponse({ error: 'Unknown message type' });
      }
    } catch (err) {
      sendResponse({ error: err && err.message ? err.message : String(err) });
    }
  })();
  return true;
});

// ---------- Lifecycle ----------

async function ensureDefaults() {
  const { settings, stats } = await chrome.storage.local.get(['settings', 'stats']);
  if (!settings) await chrome.storage.local.set({ settings: { ...DEFAULT_SETTINGS } });
  if (!stats) await chrome.storage.local.set({ stats: { totalBlocked: 0 } });
}

chrome.runtime.onInstalled.addListener(() => {
  (async () => {
    await ensureDefaults();
    await getSettings();
    await rebuildRules();
    await refreshAllBadges();
  })().catch((err) => console.warn('[AdBlock VN] onInstalled:', err));
});

chrome.runtime.onStartup.addListener(() => {
  (async () => {
    await ensureDefaults();
    await getSettings();
    await rebuildRules();
    await refreshAllBadges();
  })().catch((err) => console.warn('[AdBlock VN] onStartup:', err));
});
