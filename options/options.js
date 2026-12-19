'use strict';

const $ = (id) => document.getElementById(id);
const numberFmt = new Intl.NumberFormat('vi-VN');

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
  $('allowCount').textContent = `${allowLines.length} tên miền`;

  const filterLines = $('filtersInput')
    .value.split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s && !s.startsWith('!'));
  $('filterCount').textContent = `${filterLines.length} dòng`;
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
  $('versionBadge').textContent = `v${state.version || '1.0.0'}`;
  updateLineCounts();
}

async function loadState() {
  state = await send({ type: 'exportData' });
  fillForm();
}

async function loadBuildInfo() {
  try {
    const res = await fetch('../rules/build-info.json');
    if (!res.ok) throw new Error('Không đọc được');
    const info = await res.json();
    $('ruleInfo').textContent = `${numberFmt.format(info.totalRules)} rule · EasyList ${info.easyListVersion || ''}`.trim();
  } catch {
    $('ruleInfo').textContent = 'Bộ luật EasyList đã đóng gói';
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
        setStatus('Đã lưu thay đổi.');
      } catch (err) {
        el.checked = !el.checked;
        setStatus(err.message || 'Không lưu được', true);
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
    setStatus('Đang lưu…');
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
      let summary = `Đã lưu: ${s.blockRules} rule chặn mạng, ${s.exceptionRules} ngoại lệ, ${s.cosmeticRules} rule ẩn phần tử`;
      if (s.skipped > 0) summary += ` (bỏ qua ${s.skipped} dòng không hỗ trợ)`;
      if (s.dynamicInvalid > 0) summary += ` — ${s.dynamicInvalid} rule không hợp lệ đã bị bỏ`;
      setFilterSummary(summary);
      setStatus('Đã lưu thay đổi.');
      fillForm();
    } catch (err) {
      setStatus(err.message || 'Không lưu được', true);
    } finally {
      btn.disabled = false;
    }
  });

  $('resetStatsBtn').addEventListener('click', async () => {
    if (!confirm('Đặt lại toàn bộ thống kê đã chặn về 0?')) return;
    try {
      await send({ type: 'resetStats' });
      state.totalBlocked = 0;
      $('totalBlocked').textContent = '0';
      setStatus('Đã đặt lại thống kê.');
    } catch (err) {
      setStatus(err.message || 'Không đặt lại được', true);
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
      setStatus('Đã xuất tệp sao lưu.');
    } catch (err) {
      setStatus(err.message || 'Không xuất được', true);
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
      note.textContent = 'Đã nhập cài đặt từ tệp sao lưu.';
      setStatus('Đã khôi phục từ tệp sao lưu.');
    } catch (err) {
      note.textContent = 'Nhập thất bại: ' + (err.message || 'tệp không hợp lệ');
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
    setStatus(err.message || 'Không tải được cài đặt', true);
  }
}

init();
