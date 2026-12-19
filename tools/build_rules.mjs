// Generate rules/easylist_rules.json (static DNR ruleset) from EasyList.
// Run: node tools/build_rules.mjs [--offline]
//   --offline: use the cached tools/cache/easylist.txt (if present) instead of downloading.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const EASYLIST_URL = 'https://easylist.to/easylist/easylist.txt';
const CACHE_FILE = path.join(__dirname, 'cache', 'easylist.txt');
const OUT_FILE = path.join(ROOT, 'rules', 'easylist_rules.json');
const INFO_FILE = path.join(ROOT, 'rules', 'build-info.json');

// Total static rules must stay within Chrome's 30,000-rule budget.
const MAX_STATIC_RULES = 28500;
const ALLOW_RULE_ID_BASE = 60000;
const ALLOW_PRIORITY = 1000;

// Most common ad / tracker domains, always prioritized.
const CURATED_DOMAINS = [
  // Google ads
  'doubleclick.net',
  'googleadservices.com',
  'googlesyndication.com',
  'googletagservices.com',
  'googletagmanager.com',
  'google-analytics.com',
  'adservice.google.com',
  'ads.google.com',
  // Major ad networks
  'adnxs.com',
  'adsystem.com',
  'amazon-adsystem.com',
  'criteo.com',
  'criteo.net',
  'taboola.com',
  'outbrain.com',
  'pubmatic.com',
  'rubiconproject.com',
  'openx.net',
  'casalemedia.com',
  'contextweb.com',
  'smartadserver.com',
  'adform.net',
  'adition.com',
  'media.net',
  'mgid.com',
  'revcontent.com',
  'propellerads.com',
  'propellerclick.com',
  'popads.net',
  'popcash.net',
  'onclickads.net',
  'adsterra.com',
  'bidvertiser.com',
  'adcash.com',
  'exoclick.com',
  'juicyads.com',
  'trafficjunky.net',
  'zergnet.com',
  'sharethrough.com',
  'teads.tv',
  'spotxchange.com',
  'tremorhub.com',
  'springserve.com',
  'indexww.com',
  'adsrvr.org',
  'serving-sys.com',
  'flashtalking.com',
  'moatads.com',
  'adsafeprotected.com',
  'doubleverify.com',
  'integralads.com',
  'scorecardresearch.com',
  'quantserve.com',
  'quantcount.com',
  // Vietnamese ad networks
  'admicro.vn',
  'eclick.vn',
  'adsparc.com',
  'adflex.vn',
  'ants.vn',
  // Dedicated ad server / creative CDN for motchill.win (Revive Adserver)
  'motchill10.app',
  'd351izjhjvccs2.cloudfront.net',
];

// Extra urlFilters (not domain-level).
const EXTRA_FILTERS = [
  '||facebook.com/tr',
  '||connect.facebook.net/*/fbevents.js',
  '||youtube.com/api/stats/ads',
  '||youtube.com/api/stats/atr',
  '||youtube.com/pagead/',
  '||youtube.com/ptracking',
  '||youtube.com/get_midroll_info',
  '||google.com/pagead/',
  '||google.com.vn/pagead/',
];

const DOMAIN_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const BLOCK_RE = /^\|\|([a-z0-9.-]+)\^$/i;
const EXCEPTION_RE = /^@@\|\|([a-z0-9.-]+)\^$/i;

async function loadEasyList(offline) {
  if (offline) {
    try {
      const text = await fs.readFile(CACHE_FILE, 'utf8');
      console.log('Using cache:', CACHE_FILE);
      return text;
    } catch {
      console.warn('No cache found, downloading...');
    }
  }
  console.log('Downloading EasyList...');
  const res = await fetch(EASYLIST_URL);
  if (!res.ok) throw new Error(`Failed to download EasyList: HTTP ${res.status}`);
  const text = await res.text();
  await fs.mkdir(path.dirname(CACHE_FILE), { recursive: true });
  await fs.writeFile(CACHE_FILE, text);
  return text;
}

function parseList(text) {
  const blocks = [];
  const exceptions = [];
  const seenBlocks = new Set();
  const seenExceptions = new Set();
  let version = '';
  let commit = '';

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('! Version:')) version = line.slice(10).trim();
    if (line.startsWith('! Commit:')) commit = line.slice(9).trim();

    let m = BLOCK_RE.exec(line);
    if (m) {
      const domain = m[1].toLowerCase().replace(/\.$/, '');
      if (DOMAIN_RE.test(domain) && !seenBlocks.has(domain)) {
        seenBlocks.add(domain);
        blocks.push(domain);
      }
      continue;
    }
    m = EXCEPTION_RE.exec(line);
    if (m) {
      const domain = m[1].toLowerCase().replace(/\.$/, '');
      if (DOMAIN_RE.test(domain) && !seenExceptions.has(domain)) {
        seenExceptions.add(domain);
        exceptions.push(domain);
      }
    }
  }
  return { blocks, exceptions, version, commit };
}

function sampleEvenly(list, count) {
  if (count >= list.length) return list.slice();
  if (count <= 0) return [];
  const out = [];
  for (let i = 0; i < count; i++) {
    out.push(list[Math.floor((i * list.length) / count)]);
  }
  return out;
}

async function main() {
  const offline = process.argv.includes('--offline');
  const text = await loadEasyList(offline);
  const { blocks: easyBlocks, exceptions: easyExceptions, version, commit } = parseList(text);

  const curatedSet = new Set(CURATED_DOMAINS);
  const easyOnly = easyBlocks.filter((d) => !curatedSet.has(d));

  // Priority: curated + extra, then EasyList. If over budget, sample evenly.
  const reserved = CURATED_DOMAINS.length + EXTRA_FILTERS.length + easyExceptions.length;
  const blockBudget = MAX_STATIC_RULES - EXTRA_FILTERS.length - easyExceptions.length;
  const easySelected = sampleEvenly(easyOnly, Math.max(0, blockBudget - CURATED_DOMAINS.length));

  const rules = [];
  let id = 1;
  for (const domain of CURATED_DOMAINS) {
    rules.push({
      id: id++,
      action: { type: 'block' },
      condition: { urlFilter: `||${domain}^` },
    });
  }
  for (const domain of easySelected) {
    rules.push({
      id: id++,
      action: { type: 'block' },
      condition: { urlFilter: `||${domain}^` },
    });
  }
  for (const urlFilter of EXTRA_FILTERS) {
    rules.push({
      id: id++,
      action: { type: 'block' },
      condition: { urlFilter },
    });
  }
  const blockRuleCount = rules.length;

  let allowId = ALLOW_RULE_ID_BASE;
  for (const domain of easyExceptions) {
    rules.push({
      id: allowId++,
      priority: ALLOW_PRIORITY,
      action: { type: 'allowAllRequests' },
      condition: { urlFilter: `||${domain}^`, resourceTypes: ['main_frame'] },
    });
  }
  const allowRuleCount = rules.length - blockRuleCount;

  await fs.mkdir(path.dirname(OUT_FILE), { recursive: true });
  await fs.writeFile(OUT_FILE, JSON.stringify(rules));
  const info = {
    generatedAt: new Date().toISOString(),
    source: 'EasyList',
    easyListVersion: version,
    easyListCommit: commit,
    easyListDomainRules: easyBlocks.length,
    easyListDomainExceptions: easyExceptions.length,
    curatedDomains: CURATED_DOMAINS.length,
    extraFilters: EXTRA_FILTERS.length,
    blockRules: blockRuleCount,
    allowRules: allowRuleCount,
    totalRules: rules.length,
  };
  await fs.writeFile(INFO_FILE, JSON.stringify(info, null, 2) + '\n');

  console.log('Wrote', OUT_FILE);
  console.log('Total rules:', rules.length, `(block ${blockRuleCount}, allow ${allowRuleCount})`);
  console.log('EasyList domain rules:', easyBlocks.length, '-> selected', easySelected.length);
  console.log('Reserved budget:', reserved);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
