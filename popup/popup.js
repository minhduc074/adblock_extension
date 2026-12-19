'use strict';

const $ = (id) => document.getElementById(id);
const numberFmt = new Intl.NumberFormat('vi-VN');

let activeTab = null;
let state = null;

async function send(message) {
  const response = await chrome.runtime.sendMessage(message);
  if (response && response.error) throw new Error(response.error);
  return response;
}

function setNote(text, isError = false) {
  const note = $('footerNote');
  note.textContent = text;
  note.style.color = isError ? 'var(--accent)' : '';
}

function render() {
  if (!state) return;
  const { settings, supported, host, allowed, counts, totalBlocked, countMode } = state;

  $('masterToggle').checked = !!settings.enabled;
  const status = $('statusText');
  status.textContent = settings.enabled ? 'Đang bảo vệ' : 'Đã tắt';
  status.classList.toggle('on', !!settings.enabled);

  $('siteHost').textContent = supported ? host : 'Không hỗ trợ';
  const siteToggle = $('siteToggle');
  siteToggle.disabled = !supported || !settings.enabled;
  siteToggle.checked = supported && !allowed;

  let hint = 'Đang chặn quảng cáo trên trang này';
  if (!supported) hint = 'Trang này không được hỗ trợ chặn quảng cáo';
  else if (!settings.enabled) hint = 'Bật công tắc phía trên để chặn quảng cáo';
  else if (allowed) hint = 'Đã tạm dừng chặn trên trang này';
  $('siteHint').textContent = hint;

  $('tabCount').textContent = numberFmt.format(supported ? counts.total : 0);
  $('totalCount').textContent = numberFmt.format(totalBlocked || 0);

  if (countMode === 'debug') {
    setNote('Đang chạy unpacked: đếm cả yêu cầu mạng bị chặn và phần tử đã ẩn.');
  } else {
    setNote('Chế độ đếm: phần tử quảng cáo đã ẩn (chặn mạng vẫn hoạt động).');
  }
}

async function loadState() {
  state = await send({
    type: 'getPopupState',
    tabId: activeTab ? activeTab.id : -1,
    url: (activeTab && activeTab.url) || '',
  });
  render();
}

async function withBusy(task) {
  try {
    await task();
  } catch (err) {
    setNote(err && err.message ? err.message : 'Có lỗi xảy ra', true);
  }
}

function bindEvents() {
  $('masterToggle').addEventListener('change', (event) => {
    const enabled = event.target.checked;
    event.target.disabled = true;
    withBusy(async () => {
      await send({ type: 'setSettings', settings: { enabled } });
      await loadState();
    }).finally(() => {
      $('masterToggle').disabled = false;
    });
  });

  $('siteToggle').addEventListener('change', (event) => {
    const blockHere = event.target.checked;
    if (!state || !state.supported) return;
    event.target.disabled = true;
    withBusy(async () => {
      await send({ type: 'setSiteAllowed', hostname: state.host, allowed: !blockHere });
      await loadState();
    }).finally(() => {
      if (state) $('siteToggle').disabled = !state.supported || !state.settings.enabled;
    });
  });

  $('reloadBtn').addEventListener('click', () => {
    if (activeTab && activeTab.id != null) chrome.tabs.reload(activeTab.id);
    window.close();
  });

  $('optionsBtn').addEventListener('click', () => {
    chrome.runtime.openOptionsPage();
    window.close();
  });
}

async function init() {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    activeTab = tabs[0] || null;
  } catch {
    activeTab = null;
  }
  bindEvents();
  await withBusy(loadState);
}

init();
