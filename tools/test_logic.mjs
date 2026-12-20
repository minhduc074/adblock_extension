// Test service worker logic + validate rules + check HTML ids match JS.
// Run: node tools/test_logic.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function mockChrome() {
  const noop = () => {};
  const listeners = () => ({ addListener: noop, removeListener: noop, hasListener: () => false });
  const storageArea = {
    get: async () => ({}),
    set: async () => {},
    remove: async () => {},
    onChanged: listeners(),
  };
  return {
    runtime: {
      onMessage: listeners(),
      onInstalled: listeners(),
      onStartup: listeners(),
      getManifest: () => ({ version: '1.0.0' }),
      lastError: undefined,
    },
    storage: {
      local: storageArea,
      session: storageArea,
      onChanged: listeners(),
    },
    tabs: {
      onUpdated: listeners(),
      onRemoved: listeners(),
      get: async () => ({}),
      query: async () => [],
    },
    action: {
      setBadgeBackgroundColor: async () => {},
      setBadgeText: async () => {},
    },
    declarativeNetRequest: {
      DYNAMIC_RULESET_ID: '_dynamic',
      onRuleMatchedDebug: listeners(),
      getDynamicRules: async () => [],
      updateDynamicRules: async () => {},
      updateEnabledRulesets: async () => {},
    },
  };
}

async function loadWorker() {
  const code = await fs.readFile(path.join(ROOT, 'background', 'service-worker.js'), 'utf8');
  const sandbox = {
    chrome: mockChrome(),
    console,
    setTimeout,
    clearTimeout,
    URL,
    Promise,
    Date,
    Math,
    Number,
    String,
    Object,
    Array,
    Map,
    Set,
    WeakSet,
    RegExp,
    JSON,
    Error,
  };
  const exported = [
    'parseCustomFilters',
    'buildDynamicRules',
    'normalizeDomain',
    'normalizeAllowlist',
    'isAllowlisted',
    'hostnameOf',
    'parseOptions',
  ];
  const wrapped =
    code +
    `\n;globalThis.__test = { ${exported.join(', ')} };`;
  vm.createContext(sandbox);
  vm.runInContext(wrapped, sandbox, { filename: 'service-worker.js' });
  return sandbox.__test;
}

const plain = (v) => JSON.parse(JSON.stringify(v));

function testParser(api) {
  const parsed = api.parseCustomFilters(
    [
      '! comment',
      '[Adblock Plus 2.0]',
      '',
      '||ads.example.com^',
      'ads.js',
      '/banner\\d+/',
      '@@||example.com^',
      '@@||cdn.example.com/lib.js',
      'example.com##.quang-cao',
      'example.com,~sub.example.com##.banner',
      '##.my-ad-banner',
      '||ads.example.com^$domain=site.com|~sub.site.com',
      '||track.example^$script,image',
      '||skipme.com^$third-party',
      'example.com#@#.quang-cao',
    ].join('\n')
  );

  assert.equal(parsed.blocks.length, 5, 'blocks: 4 urlFilter + 1 regex + 2 option rules?');
  // blocks: ||ads.example.com^, ads.js, /banner\d+/, ||ads.example.com^$domain..., ||track.example^$script,image = 5
  assert.equal(parsed.exceptions.length, 2);
  assert.equal(parsed.cosmetic.length, 3);
  assert.equal(parsed.skipped, 1);
  assert.deepEqual(plain(parsed.cosmetic[0]), { domains: ['example.com'], selector: '.quang-cao' });
  assert.deepEqual(plain(parsed.cosmetic[1]), { domains: ['example.com', '~sub.example.com'], selector: '.banner' });
  assert.deepEqual(plain(parsed.cosmetic[2]), { domains: [], selector: '.my-ad-banner' });

  const optRule = parsed.blocks.find((b) => b.pattern === '||ads.example.com^' && b.initiatorDomains.length);
  assert.deepEqual(plain(optRule.initiatorDomains), ['site.com']);
  assert.deepEqual(plain(optRule.excludedInitiatorDomains), ['sub.site.com']);

  const typeRule = parsed.blocks.find((b) => b.pattern === '||track.example^');
  assert.deepEqual(plain(typeRule.resourceTypes), ['script', 'image']);

  const regexRule = parsed.blocks.find((b) => b.regex);
  assert.equal(regexRule.regex, 'banner\\d+');

  const settings = {
    allowlist: ['example.com', 'www.shop.vn'],
    customFilters: [
      '||ads.example.com^',
      '@@||example.com^',
      'example.com##.quang-cao',
      '||bad^$third-party',
    ].join('\n'),
  };
  const { rules, summary } = api.buildDynamicRules(settings);
  assert.equal(summary.blockRules, 1);
  assert.equal(summary.exceptionRules, 1);
  assert.equal(summary.cosmeticRules, 1);
  assert.equal(summary.skipped, 1);

  const allowRules = rules.filter((r) => r.id >= 90000);
  const probeAllowRules = allowRules.filter(
    (r) => r.action.type === 'allow' && r.condition.initiatorDomains?.includes('youtube.com')
  );
  assert.equal(probeAllowRules.length, 8, 'YouTube detection probe allow rules');
  for (const rule of probeAllowRules) {
    assert.ok(rule.priority > 1, 'probe allow rule priority must beat block rules');
    assert.ok(rule.condition.urlFilter);
  }
  const mainFrameAllowRules = allowRules.filter((r) => r.action.type === 'allowAllRequests');
  assert.equal(mainFrameAllowRules.length, 3, '2 allowlist + 1 exception');
  for (const rule of mainFrameAllowRules) {
    assert.equal(rule.condition.resourceTypes[0], 'main_frame');
    assert.ok(rule.priority > 1);
  }
  const blockRules = rules.filter((r) => r.id < 90000);
  assert.equal(blockRules.length, 1);
  assert.equal(blockRules[0].action.type, 'block');
  assert.equal(blockRules[0].condition.urlFilter, '||ads.example.com^');
  const ids = rules.map((r) => r.id);
  assert.equal(new Set(ids).size, ids.length, 'rule ids must be unique');

  // Non-domain exception -> action allow
  const { rules: rules2 } = api.buildDynamicRules({
    allowlist: [],
    customFilters: '@@||cdn.example.com/lib.js',
  });
  const allowRule = rules2.find(
    (r) => r.action.type === 'allow' && r.condition.urlFilter === '||cdn.example.com/lib.js'
  );
  assert.ok(allowRule, 'path exception must use allow action');
  assert.equal(allowRule.priority, 20);
}

function testDomains(api) {
  assert.equal(api.normalizeDomain('https://www.Example.com/path?x=1'), 'example.com');
  assert.equal(api.normalizeDomain('example.com'), 'example.com');
  assert.equal(api.normalizeDomain('  shop.vn  '), 'shop.vn');
  assert.equal(api.normalizeDomain('localhost'), 'localhost');
  assert.equal(api.normalizeDomain('not a domain'), '');
  assert.equal(api.normalizeDomain(''), '');
  assert.deepEqual(
    plain(api.normalizeAllowlist('example.com\nhttps://www.shop.vn/a\nexample.com')),
    ['example.com', 'shop.vn']
  );
  assert.equal(api.hostnameOf('https://www.Example.com:8080/x'), 'example.com');
  assert.equal(api.hostnameOf('chrome://extensions'), '');
  assert.equal(api.isAllowlisted('example.com', ['example.com']), true);
  assert.equal(api.isAllowlisted('sub.example.com', ['example.com']), true);
  assert.equal(api.isAllowlisted('notexample.com', ['example.com']), false);
}

async function testStaticRules() {
  const rulesPath = path.join(ROOT, 'rules', 'easylist_rules.json');
  const raw = await fs.readFile(rulesPath, 'utf8');
  const rules = JSON.parse(raw);
  assert.ok(Array.isArray(rules));
  assert.ok(rules.length > 1000 && rules.length <= 30000, `so rule static: ${rules.length}`);
  const ids = new Set();
  const validActions = new Set(['block', 'allow', 'allowAllRequests', 'redirect', 'upgradeScheme', 'modifyHeaders']);
  for (const rule of rules) {
    assert.ok(Number.isInteger(rule.id) && rule.id >= 1, 'valid id');
    assert.ok(!ids.has(rule.id), 'duplicate id: ' + rule.id);
    ids.add(rule.id);
    assert.ok(rule.action && validActions.has(rule.action.type), 'valid action');
    assert.ok(rule.condition && (rule.condition.urlFilter || rule.condition.regexFilter), 'has a filter');
    if (rule.action.type === 'allowAllRequests') {
      assert.ok(rule.condition.resourceTypes && rule.condition.resourceTypes.includes('main_frame'));
    }
  }
  const hasCurated = rules.some((r) => r.condition.urlFilter === '||doubleclick.net^');
  assert.ok(hasCurated, 'must include doubleclick.net');
  for (const filter of ['||motchill10.app^', '||d351izjhjvccs2.cloudfront.net^']) {
    assert.ok(
      rules.some((r) => r.condition.urlFilter === filter),
      `must include ${filter}`
    );
  }
  return rules.length;
}

async function testHtmlIds() {
  const checks = [
    ['popup/popup.html', 'popup/popup.js'],
    ['options/options.html', 'options/options.js'],
  ];
  for (const [htmlRel, jsRel] of checks) {
    const html = await fs.readFile(path.join(ROOT, htmlRel), 'utf8');
    const js = await fs.readFile(path.join(ROOT, jsRel), 'utf8');
    const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
    const usedIds = [...js.matchAll(/\$\('([^']+)'\)/g)].map((m) => m[1]);
    for (const id of usedIds) {
      assert.ok(htmlIds.has(id), `${jsRel} uses id "${id}" which is missing from ${htmlRel}`);
    }
  }
}

async function testContentSelectors() {
  const content = await fs.readFile(path.join(ROOT, 'content', 'content.js'), 'utf8');
  for (const selector of [
    '.revive-frame',
    'section[data-placement][data-slot-w]',
    '.catfish-banner',
    '.home-rail-mini-banner',
    '.site-header-promo',
    'ytd-ad-slot-renderer',
    '.video-ads',
    '.ytp-ad-underlay',
    '.ytp-ad-underlay-companion',
    '.ytp-display-underlay-text-grid-cards',
  ]) {
    assert.ok(content.includes(selector), `content.js must include selector ${selector}`);
  }
}

async function testYouTubeAdStripper() {
  const code = await fs.readFile(path.join(ROOT, 'content', 'youtube-ads.js'), 'utf8');
  const payload = {
    adPlacements: [{ adPlacementRenderer: {} }],
    adSlots: [{ adSlotRenderer: {} }],
    playerAds: [{ playerLegacyDesktopWatchAdsRenderer: {} }],
    adBreakHeartbeatParams: 'heartbeat',
    playerConfig: {
      adPlacementConfig: { kind: 'AD_PLACEMENT_KIND_START' },
      adSignalsConfig: { adsSignal: 1 },
      other: 1,
    },
    playerResponse: { adPlacements: [1], adSlots: [{ adSlotRenderer: {} }], streamingData: { ok: true } },
    videoDetails: { videoId: 'abc' },
  };
  const sandbox = {
    console,
    JSON,
    Object,
    Array,
    Number,
    String,
    RegExp,
    Promise,
    URL,
    Headers,
    Response,
    Request,
  };
  sandbox.window = sandbox;
  sandbox.fetch = async (url) =>
    new Response(JSON.stringify(payload), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: 'youtube-ads.js' });

  // adSlots is removed and adPlacements is replaced with a harmless START
  // placeholder (YouTube cross-checks SABR preroll context against it). Other
  // keys are kept: removing them makes YouTube hold playback on a black screen.
  const keptKeys = ['playerAds', 'adBreakHeartbeatParams'];
  const assertPlaceholder = (value, label) => {
    assert.ok(Array.isArray(value.adPlacements), `${label} must keep adPlacements array`);
    assert.equal(value.adPlacements.length, 1, `${label} adPlacements must have one placeholder`);
    const placement = value.adPlacements[0].adPlacementRenderer;
    assert.equal(
      placement.config.adPlacementConfig.kind,
      'AD_PLACEMENT_KIND_START',
      `${label} placeholder must be AD_PLACEMENT_KIND_START`
    );
    assert.ok(
      'clientForecastingAdRenderer' in placement.renderer,
      `${label} placeholder must use clientForecastingAdRenderer`
    );
  };
  sandbox.window.ytInitialPlayerResponse = JSON.parse(JSON.stringify(payload));
  const initial = sandbox.window.ytInitialPlayerResponse;
  assert.ok(!('adSlots' in initial), 'ytInitialPlayerResponse must not have adSlots');
  assertPlaceholder(initial, 'ytInitialPlayerResponse');
  for (const key of keptKeys) {
    assert.ok(key in initial, `ytInitialPlayerResponse must keep ${key}`);
  }
  assert.ok('adPlacementConfig' in initial.playerConfig);
  assert.equal(initial.playerConfig.other, 1);
  assert.equal(initial.videoDetails.videoId, 'abc');

  const response = await sandbox.window.fetch('https://www.youtube.com/youtubei/v1/player?key=x');
  const data = await response.json();
  assert.ok(!('adSlots' in data), 'player fetch response must not have adSlots');
  assert.ok(!('adSlots' in data.playerResponse), 'nested playerResponse must not have adSlots');
  assertPlaceholder(data, 'player fetch response');
  assertPlaceholder(data.playerResponse, 'nested playerResponse');
  for (const key of keptKeys) {
    assert.ok(key in data, `player fetch response must keep ${key}`);
  }
  assert.equal(data.videoDetails.videoId, 'abc');

  const adBreak = await sandbox.window.fetch(
    'https://www.youtube.com/youtubei/v1/player/ad_break?key=x'
  );
  const adBreakData = await adBreak.json();
  assert.ok(!('adSlots' in adBreakData), 'ad_break response must not have adSlots');

  const other = await sandbox.window.fetch('https://www.youtube.com/youtubei/v1/browse?key=x');
  const otherData = await other.json();
  assert.ok('adSlots' in otherData, 'non-player responses must not be modified');

  // data: Request bait with a spoofed /player url must not be rewritten.
  const bait = new Request('data:application/json,%7B%22adSlots%22%3A%5B1%5D%7D');
  Object.defineProperty(bait, 'url', {
    get() {
      return 'https://www.youtube.com/youtubei/v1/player?key=x';
    },
  });
  const baitData = await (await sandbox.window.fetch(bait)).json();
  assert.ok('adSlots' in baitData, 'data: Request bait must not be modified');
}

const api = await loadWorker();
testParser(api);
testDomains(api);
const ruleCount = await testStaticRules();
await testContentSelectors();
await testYouTubeAdStripper();
await testHtmlIds();
console.log(`OK: parser, domains, ${ruleCount} static rules, HTML ids match JS`);
