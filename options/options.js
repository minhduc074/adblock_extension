'use strict';

const $ = (id) => document.getElementById(id);
const numberFmt = new Intl.NumberFormat('en-US');

let state = null;

async function send(message) {
  const response = await chrome.runtime.sendMessage(message);
  if (response && response.error) throw new Error(response.error);
  return response;
}

function setStatus(text, isError = false) {
  const el = $('statusMsg');
  el.textContent = text;
  el.classList.toggle('error', isError);
}

function setFilterSummary(text, isError = false) {
  const el = $('filterSummary');
  el.textContent = text || '';
  el.classList.toggle('error', isError);
}

function updateLineCounts() {
  const allowLines = $('allowlistInput')
    .value.split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  $('allowCount').textContent = `${allowLines.length} domain${allowLines.length === 1 ? '' : 's'}`;

  const filterLines = $('filtersInput')
    .value.split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s && !s.startsWith('!'));
  $('filterCount').textContent = `${filterLines.length} line${filterLines.length === 1 ? '' : 's'}`;
}

function fillForm() {
  const settings = state.settings;
  $('optEnabled').checked = !!settings.enabled;
  $('optNetwork').checked = !!settings.networkEnabled;
  $('optCosmetic').checked = !!settings.cosmeticEnabled;
  $('optBadge').checked = !!settings.showBadge;
  $('allowlistInput').value = (settings.allowlist || []).join('\n');
  $('filtersInput').value = settings.customFilters || '';
  $('totalBlocked').textContent = numberFmt.format(state.totalBlocked || 0);
  $('versionBadge').textContent = `v${state.version || '1.0.2'}`;
  updateLineCounts();
}

async function loadState() {
  state = await send({ type: 'exportData' });
  fillForm();
}

async function loadBuildInfo() {
  try {
    const res = await fetch('../rules/build-info.json');
    if (!res.ok) throw new Error('Failed to read ruleset info');
    const info = await res.json();
    $('ruleInfo').textContent = `${numberFmt.format(info.totalRules)} rules · EasyList ${info.easyListVersion || ''}`.trim();
  } catch {
    $('ruleInfo').textContent = 'Bundled EasyList ruleset';
  }
}

const TOGGLES = [
  ['optEnabled', 'enabled'],
  ['optNetwork', 'networkEnabled'],
  ['optCosmetic', 'cosmeticEnabled'],
  ['optBadge', 'showBadge'],
];

function bindEvents() {
  for (const [elementId, key] of TOGGLES) {
    const el = $(elementId);
    el.addEventListener('change', async () => {
      el.disabled = true;
      try {
        const res = await send({ type: 'setSettings', settings: { [key]: el.checked } });
        if (state) state.settings[key] = res.settings[key];
        setStatus('Changes saved.');
      } catch (err) {
        el.checked = !el.checked;
        setStatus(err.message || 'Could not save', true);
      } finally {
        el.disabled = false;
      }
    });
  }

  $('allowlistInput').addEventListener('input', updateLineCounts);
  $('filtersInput').addEventListener('input', updateLineCounts);

  $('saveBtn').addEventListener('click', async () => {
    const btn = $('saveBtn');
    btn.disabled = true;
    setStatus('Saving…');
    try {
      const res = await send({
        type: 'saveOptions',
        settings: {
          enabled: $('optEnabled').checked,
          networkEnabled: $('optNetwork').checked,
          cosmeticEnabled: $('optCosmetic').checked,
          showBadge: $('optBadge').checked,
          allowlist: $('allowlistInput').value,
          customFilters: $('filtersInput').value,
        },
      });
      state.settings = res.settings;
      const s = res.summary;
      let summary = `Saved: ${s.blockRules} network block rule${s.blockRules === 1 ? '' : 's'}, ${s.exceptionRules} exception${s.exceptionRules === 1 ? '' : 's'}, ${s.cosmeticRules} element hide rule${s.cosmeticRules === 1 ? '' : 's'}`;
      if (s.skipped > 0) summary += ` (skipped ${s.skipped} unsupported line${s.skipped === 1 ? '' : 's'})`;
      if (s.dynamicInvalid > 0) summary += ` — ${s.dynamicInvalid} invalid rule${s.dynamicInvalid === 1 ? '' : 's'} dropped`;
      setFilterSummary(summary);
      setStatus('Changes saved.');
      fillForm();
    } catch (err) {
      setStatus(err.message || 'Could not save', true);
    } finally {
      btn.disabled = false;
    }
  });

  $('resetStatsBtn').addEventListener('click', async () => {
    if (!confirm('Reset all blocked statistics to 0?')) return;
    try {
      await send({ type: 'resetStats' });
      state.totalBlocked = 0;
      $('totalBlocked').textContent = '0';
      setStatus('Statistics reset.');
    } catch (err) {
      setStatus(err.message || 'Could not reset statistics', true);
    }
  });

  $('exportBtn').addEventListener('click', async () => {
    try {
      const data = await send({ type: 'exportData' });
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      const stamp = new Date().toISOString().slice(0, 10);
      link.href = url;
      link.download = `adblock-vn-backup-${stamp}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setStatus('Backup file exported.');
    } catch (err) {
      setStatus(err.message || 'Could not export', true);
    }
  });

  $('importInput').addEventListener('change', async (event) => {
    const file = event.target.files && event.target.files[0];
    if (!file) return;
    const note = $('importNote');
    try {
      const text = await file.text();
      const data = JSON.parse(text);
      await send({ type: 'importData', data });
      await loadState();
      note.textContent = 'Settings imported from backup file.';
      setStatus('Restored from backup file.');
    } catch (err) {
      note.textContent = 'Import failed: ' + (err.message || 'invalid file');
    } finally {
      event.target.value = '';
    }
  });
}

async function init() {
  bindEvents();
  loadBuildInfo();
  try {
    await loadState();
  } catch (err) {
    setStatus(err.message || 'Could not load settings', true);
  }
}

init();
