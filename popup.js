/**
 * Quick Reminder — popup controller for multiple reminders.
 */

import {
  MAX_TEXT_LENGTH,
  DEFAULT_STATE,
  formatInterval
} from './common.js';

const els = {
  list: document.getElementById('reminders-list'),
  addBtn: document.getElementById('add-reminder'),
  testBtn: document.getElementById('test'),
  notice: document.getElementById('notice'),
  template: document.getElementById('reminder-template')
};

let saved = { ...DEFAULT_STATE };
let nextFireTimes = {};
let notificationPermission = 'granted';

let countdownTimer = null;
let noticeTimer = null;
let lastRefreshAt = 0;
let busy = false;

/* ---------------------------------------------------------- worker bridge */

async function send(type, payload) {
  try {
    const response = await chrome.runtime.sendMessage({ type, payload });
    if (!response) throw new Error('No response from the background service worker.');
    return response;
  } catch (error) {
    console.error('Quick Reminder:', error);
    return { ok: false, error: 'Could not reach the extension background. Try reopening it.' };
  }
}

function applyStatus(status) {
  if (!status || !status.state) return;
  saved = status.state;
  nextFireTimes = status.nextFireTimes || {};
  notificationPermission = status.notificationPermission ?? 'granted';
  render();
}

async function refreshStatus() {
  lastRefreshAt = Date.now();
  applyStatus(await send('getStatus'));
}

/* ------------------------------------------------------------- rendering */

function formatCountdown(ms) {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds === 0) return 'any moment now';
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  if (minutes === 0) return `in ${rest}s`;
  return `in ${minutes}m ${String(rest).padStart(2, '0')}s`;
}

function formatClock(timestamp) {
  return new Date(timestamp).toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit'
  });
}

function renderCountdowns() {
  const cards = els.list.querySelectorAll('.reminder-card');
  let hasAnyRunning = false;

  cards.forEach(card => {
    const id = card.dataset.id;
    const isRunning = card.dataset.running === 'true';
    const nextFireTime = nextFireTimes[id];
    
    const statusNext = card.querySelector('.status-next');
    
    if (!isRunning || !nextFireTime) {
      statusNext.hidden = true;
      return;
    }

    hasAnyRunning = true;
    const remaining = nextFireTime - Date.now();
    statusNext.hidden = false;
    statusNext.textContent = `Next reminder ${formatCountdown(remaining)} · ${formatClock(nextFireTime)}`;

    // The alarm has fired (or is overdue): re-read the new scheduled time.
    if (remaining <= 0 && Date.now() - lastRefreshAt > 2000) refreshStatus();
  });

  if (hasAnyRunning && !countdownTimer) {
    startCountdownTimer();
  } else if (!hasAnyRunning && countdownTimer) {
    stopCountdownTimer();
  }
}

function render() {
  // Save focus state if any
  const activeElement = document.activeElement;
  let focusId = null;
  let selectionStart = null;
  let selectionEnd = null;
  
  if (activeElement && activeElement.classList.contains('reminder-text')) {
    const card = activeElement.closest('.reminder-card');
    if (card) {
      focusId = card.dataset.id;
      selectionStart = activeElement.selectionStart;
      selectionEnd = activeElement.selectionEnd;
    }
  } else if (activeElement && activeElement.classList.contains('reminder-interval')) {
    const card = activeElement.closest('.reminder-card');
    if (card) focusId = card.dataset.id + '-interval';
  }

  els.list.innerHTML = '';

  for (const reminder of saved.reminders) {
    const clone = els.template.content.cloneNode(true);
    const card = clone.querySelector('.reminder-card');
    card.dataset.id = reminder.id;
    card.dataset.running = reminder.isRunning;

    const textEl = card.querySelector('.reminder-text');
    const charCountEl = card.querySelector('.char-count');
    const intervalEl = card.querySelector('.reminder-interval');
    const startBtn = card.querySelector('.reminder-start');
    const stopBtn = card.querySelector('.reminder-stop');
    const statusEl = card.querySelector('.reminder-status');
    const statusTextEl = card.querySelector('.status-text');
    const deleteBtn = card.querySelector('.button--delete');

    textEl.value = reminder.text;
    charCountEl.textContent = reminder.text.length;
    intervalEl.value = reminder.intervalMinutes;

    startBtn.disabled = reminder.text.trim().length === 0 || busy;
    startBtn.textContent = reminder.isRunning ? 'Update Reminder' : 'Start Reminder';
    stopBtn.disabled = !reminder.isRunning || busy;
    deleteBtn.disabled = busy;

    statusEl.classList.toggle('is-running', reminder.isRunning);
    statusTextEl.textContent = reminder.isRunning ? 'Reminder is running' : 'Reminder is stopped';

    wireCardEvents(card, textEl, intervalEl, startBtn, stopBtn, deleteBtn);
    els.list.appendChild(card);

    // Restore focus if needed
    if (focusId === reminder.id) {
      textEl.focus();
      textEl.setSelectionRange(selectionStart, selectionEnd);
    } else if (focusId === reminder.id + '-interval') {
      intervalEl.focus();
    }
  }
  
  els.addBtn.disabled = busy;
  
  renderCountdowns();
}

let draftTimers = {};

function wireCardEvents(card, textEl, intervalEl, startBtn, stopBtn, deleteBtn) {
  const id = card.dataset.id;

  const saveDraft = () => {
    if (draftTimers[id]) clearTimeout(draftTimers[id]);
    draftTimers[id] = setTimeout(() => {
      const reminder = saved.reminders.find(r => r.id === id);
      if (busy || (reminder && reminder.isRunning)) return;
      send('updateDraft', {
        id,
        text: textEl.value,
        intervalMinutes: Number(intervalEl.value) > 0 ? Number(intervalEl.value) : 5
      });
    }, 400);
  };

  textEl.addEventListener('input', () => {
    card.querySelector('.char-count').textContent = textEl.value.length;
    const typed = textEl.value.trim();
    startBtn.disabled = typed.length === 0;
    saveDraft();
  });

  textEl.addEventListener('keydown', (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && !startBtn.disabled) {
      event.preventDefault();
      startBtn.click();
    }
  });

  intervalEl.addEventListener('change', () => {
    const reminder = saved.reminders.find(r => r.id === id);
    if (reminder && reminder.isRunning) {
      const minutes = Number(intervalEl.value) > 0 ? Number(intervalEl.value) : 5;
      start(id, textEl.value, minutes, `Interval updated to ${formatInterval(minutes)}.`);
    } else {
      saveDraft();
    }
  });

  startBtn.addEventListener('click', () => {
    const minutes = Number(intervalEl.value) > 0 ? Number(intervalEl.value) : 5;
    start(id, textEl.value.slice(0, MAX_TEXT_LENGTH), minutes);
  });

  stopBtn.addEventListener('click', () => {
    stop(id);
  });

  deleteBtn.addEventListener('click', () => {
    deleteReminder(id);
  });
}

function startCountdownTimer() {
  if (countdownTimer !== null) return;
  countdownTimer = setInterval(renderCountdowns, 1000);
}

function stopCountdownTimer() {
  if (countdownTimer === null) return;
  clearInterval(countdownTimer);
  countdownTimer = null;
}

function showNotice(message, isError = false) {
  els.notice.textContent = message;
  els.notice.classList.toggle('is-error', isError);
  els.notice.hidden = false;
}

function hideNotice() {
  els.notice.hidden = true;
  els.notice.textContent = '';
  els.notice.classList.remove('is-error');
}

function flashNotice(message, isError = false) {
  if (noticeTimer) clearTimeout(noticeTimer);
  showNotice(message, isError);
  noticeTimer = setTimeout(() => {
    noticeTimer = null;
    hideNotice();
  }, 3200);
}

/* --------------------------------------------------------------- actions */

async function start(id, text, intervalMinutes, successMessage) {
  busy = true;
  render();

  try {
    const response = await send('start', { id, reminderText: text, intervalMinutes });

    if (!response.ok) {
      flashNotice(response.error || 'Could not start the reminder.', true);
      return;
    }

    applyStatus(response);
    flashNotice(successMessage ?? `Reminding you every ${formatInterval(intervalMinutes)}.`);
  } finally {
    busy = false;
    render();
  }
}

async function stop(id) {
  busy = true;
  render();

  try {
    const response = await send('stop', { id });

    if (!response.ok) {
      flashNotice(response.error || 'Could not stop the reminder.', true);
      return;
    }

    applyStatus(response);
    flashNotice('Reminder stopped.');
  } finally {
    busy = false;
    render();
  }
}

async function addReminder() {
  busy = true;
  render();
  try {
    const response = await send('add');
    if (response.ok) applyStatus(response);
  } finally {
    busy = false;
    render();
  }
}

async function deleteReminder(id) {
  busy = true;
  render();
  try {
    const response = await send('delete', { id });
    if (response.ok) applyStatus(response);
  } finally {
    busy = false;
    render();
  }
}

async function sendTestNotification() {
  const response = await send('test');
  flashNotice(
    response.ok
      ? 'Test notification sent.'
      : response.error || 'The test notification could not be shown.',
    !response.ok
  );
}

/* ------------------------------------------------------------------ init */

function wireGlobalEvents() {
  els.addBtn.addEventListener('click', addReminder);
  els.testBtn.addEventListener('click', sendTestNotification);

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (Date.now() - lastRefreshAt < 250) return;
    refreshStatus();
  });

  window.addEventListener('unload', stopCountdownTimer);
}

async function init() {
  wireGlobalEvents();
  await refreshStatus();
  
  if (saved.reminders.length === 0) {
    await addReminder();
  }
}

init();
