/**
 * Quick Reminder — MV3 service worker.
 *
 * The service worker owns the alarm and the notifications. The popup never
 * touches chrome.alarms directly; it sends a message and re-reads the state.
 * That keeps a single code path for "start", so the alarm can never be
 * duplicated or drift out of sync with storage.
 *
 * A service worker is torn down when idle, so there is no in-memory state here:
 * every handler re-reads chrome.storage.local.
 */

import {
  ALARM_PREFIX,
  NOTIFICATION_ID_PREFIX,
  readState,
  writeState,
  sanitizeState,
  readDiagnostics,
  writeDiagnostics,
  formatInterval,
  DEFAULT_REMINDER,
  generateId
} from './common.js';

/* ------------------------------------------------------------------ alarms */

/**
 * Create the recurring alarm, replacing any existing one.
 * chrome.alarms.clear() is awaited first so a rapid Start/Start can never
 * leave two alarms behind.
 */
async function scheduleAlarm(id, intervalMinutes) {
  const alarmName = `${ALARM_PREFIX}${id}`;
  await chrome.alarms.clear(alarmName);
  chrome.alarms.create(alarmName, {
    delayInMinutes: intervalMinutes,
    periodInMinutes: intervalMinutes
  });
}

async function cancelAlarm(id) {
  const alarmName = `${ALARM_PREFIX}${id}`;
  await chrome.alarms.clear(alarmName);
}

/**
 * Make the alarm match storage. Called on install, on browser start, and
 * whenever the worker wakes up. If a correct alarm already exists it is left
 * alone, so waking up does not restart the user's countdown.
 */
async function syncAlarmWithState() {
  const state = await readState();
  const existingAlarms = await chrome.alarms.getAll();
  
  const reminderAlarms = existingAlarms.filter(a => a.name.startsWith(ALARM_PREFIX));
  
  for (const reminder of state.reminders) {
    const alarmName = `${ALARM_PREFIX}${reminder.id}`;
    const existing = reminderAlarms.find(a => a.name === alarmName);
    
    if (reminder.isRunning) {
      if (!existing || existing.periodInMinutes !== reminder.intervalMinutes) {
        await scheduleAlarm(reminder.id, reminder.intervalMinutes);
      }
    } else if (existing) {
      await cancelAlarm(reminder.id);
    }
  }

  // Clean up orphan alarms
  for (const existing of reminderAlarms) {
    const id = existing.name.slice(ALARM_PREFIX.length);
    if (!state.reminders.find(r => r.id === id)) {
      await cancelAlarm(id);
    }
  }

  await updateBadge(state);
  return state;
}

/* ----------------------------------------------------------------- badge UI */

async function updateBadge(state) {
  try {
    const runningCount = state.reminders.filter(r => r.isRunning).length;
    await chrome.action.setBadgeText({ text: runningCount > 0 ? String(runningCount) : '' });
    if (runningCount > 0) {
      await chrome.action.setBadgeBackgroundColor({ color: '#16A34A' });
      await chrome.action.setTitle({
        title: `Quick Reminder — ${runningCount} active`
      });
    } else {
      await chrome.action.setTitle({ title: 'Quick Reminder' });
    }
  } catch (error) {
    console.warn('Quick Reminder: could not update the toolbar badge.', error);
  }
}

/* --------------------------------------------------------- notifications */

/**
 * Play a notification chime via an offscreen document.
 */
async function playNotificationSound() {
  try {
    const offscreenUrl = chrome.runtime.getURL('offscreen.html');
    let hasOffscreen = false;

    if (chrome.runtime.getContexts) {
      const contexts = await chrome.runtime.getContexts({
        contextTypes: ['OFFSCREEN_DOCUMENT'],
        documentUrls: [offscreenUrl]
      });
      hasOffscreen = contexts.length > 0;
    }

    if (!hasOffscreen && chrome.offscreen?.createDocument) {
      await chrome.offscreen.createDocument({
        url: 'offscreen.html',
        reasons: ['AUDIO_PLAYBACK'],
        justification: 'Play notification sound for reminder alert'
      });
    }

    await chrome.runtime.sendMessage({ type: 'play-sound' });
  } catch (error) {
    // If audio playback is blocked or not available, fail silently without breaking the notification
    console.warn('Quick Reminder: could not play audio chime.', error);
  }
}

/**
 * Flash a bell icon on the extension badge when a reminder triggers.
 */
async function flashBadgeAlert() {
  try {
    await chrome.action.setBadgeText({ text: '🔔' });
    await chrome.action.setBadgeBackgroundColor({ color: '#E11D48' });
    setTimeout(async () => {
      const state = await readState();
      await updateBadge(state);
    }, 5000);
  } catch {
    /* Ignore badge update failures */
  }
}

/**
 * Show a sleek floating reminder toast directly on the active webpage/screen.
 */
async function showOnScreenToast(message) {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tabs || tabs.length === 0) return;
    const activeTab = tabs[0];
    if (
      !activeTab.id ||
      !activeTab.url ||
      activeTab.url.startsWith('chrome://') ||
      activeTab.url.startsWith('edge://') ||
      activeTab.url.startsWith('chrome-extension://') ||
      activeTab.url.startsWith('about:') ||
      activeTab.url.startsWith('view-source:')
    ) {
      return;
    }

    await chrome.scripting.executeScript({
      target: { tabId: activeTab.id },
      func: (text) => {
        // Remove existing toast if present
        const old = document.getElementById('qr-onscreen-toast');
        if (old) old.remove();

        const toast = document.createElement('div');
        toast.id = 'qr-onscreen-toast';
        toast.style.position = 'fixed';
        toast.style.top = '24px';
        toast.style.right = '24px';
        toast.style.maxWidth = '420px';
        toast.style.width = 'calc(100vw - 48px)';
        toast.style.zIndex = '2147483647';
        toast.style.fontFamily = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
        toast.style.background = 'linear-gradient(135deg, rgba(15, 23, 42, 0.96) 0%, rgba(30, 41, 59, 0.98) 100%)';
        toast.style.backdropFilter = 'blur(16px)';
        toast.style.webkitBackdropFilter = 'blur(16px)';
        toast.style.border = '1px solid rgba(255, 255, 255, 0.18)';
        toast.style.boxShadow = '0 20px 40px rgba(0, 0, 0, 0.45), 0 0 0 1px rgba(255, 255, 255, 0.1), 0 8px 24px rgba(79, 70, 229, 0.3)';
        toast.style.borderRadius = '16px';
        toast.style.padding = '16px 20px';
        toast.style.color = '#ffffff';
        toast.style.display = 'flex';
        toast.style.flexDirection = 'column';
        toast.style.gap = '12px';
        toast.style.transform = 'translateY(-30px) scale(0.95)';
        toast.style.opacity = '0';
        toast.style.transition = 'all 0.35s cubic-bezier(0.16, 1, 0.3, 1)';
        toast.style.pointerEvents = 'auto';
        toast.style.boxSizing = 'border-box';

        const safeText = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

        toast.innerHTML = `
          <div style="display:flex; align-items:flex-start; justify-content:space-between; gap:12px;">
            <div style="display:flex; align-items:center; gap:10px;">
              <div style="width:34px; height:34px; border-radius:10px; background:linear-gradient(135deg,#6366f1,#8b5cf6); display:flex; align-items:center; justify-content:center; box-shadow:0 4px 12px rgba(99,102,241,0.4); flex-shrink:0;">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                  <circle cx="12" cy="12" r="10"></circle>
                  <polyline points="12 6 12 12 16 14"></polyline>
                </svg>
              </div>
              <div>
                <div style="font-size:13px; font-weight:700; color:#e2e8f0; letter-spacing:0.3px; text-transform:uppercase;">Quick Reminder</div>
                <div style="font-size:11px; color:#94a3b8;">Just now</div>
              </div>
            </div>
            <button id="qr-close-btn" style="background:rgba(255,255,255,0.08); border:none; color:#cbd5e1; width:26px; height:26px; border-radius:8px; cursor:pointer; display:flex; align-items:center; justify-content:center; font-size:14px; transition:all 0.2s;">✕</button>
          </div>
          <div style="font-size:15px; line-height:1.5; font-weight:500; color:#f8fafc; word-break:break-word;">
            ${safeText}
          </div>
          <div style="display:flex; justify-content:flex-end; gap:8px; margin-top:2px;">
            <button id="qr-done-btn" style="background:linear-gradient(135deg,#4f46e5,#6366f1); border:none; color:#fff; font-size:12px; font-weight:600; padding:6px 16px; border-radius:8px; cursor:pointer; box-shadow:0 2px 8px rgba(79,70,229,0.35); transition:all 0.2s;">Got it</button>
          </div>
        `;

        document.body.appendChild(toast);

        // Trigger animation
        requestAnimationFrame(() => {
          toast.style.transform = 'translateY(0) scale(1)';
          toast.style.opacity = '1';
        });

        const closeToast = () => {
          toast.style.transform = 'translateY(-20px) scale(0.95)';
          toast.style.opacity = '0';
          setTimeout(() => {
            if (document.body.contains(toast)) toast.remove();
          }, 350);
        };

        const closeBtn = toast.querySelector('#qr-close-btn');
        const doneBtn = toast.querySelector('#qr-done-btn');
        if (closeBtn) closeBtn.onclick = closeToast;
        if (doneBtn) doneBtn.onclick = closeToast;

        // Auto dismiss after 20 seconds
        setTimeout(() => {
          if (document.body.contains(toast)) closeToast();
        }, 20000);
      },
      args: [message]
    });
  } catch (err) {
    console.warn('Quick Reminder: could not inject on-screen toast into active tab', err);
  }
}

let currentAlertWindowId = null;

/**
 * Open a sleek dedicated floating reminder window on macOS screen.
 */
async function openFloatingAlert(message) {
  try {
    if (currentAlertWindowId !== null) {
      try {
        await chrome.windows.remove(currentAlertWindowId);
      } catch {}
      currentAlertWindowId = null;
    }

    const url = chrome.runtime.getURL(`alert.html?msg=${encodeURIComponent(message)}`);
    const width = 380;
    const height = 190;
    const left = 1000;
    const top = 60;

    const win = await chrome.windows.create({
      url,
      type: 'popup',
      width,
      height,
      left,
      top,
      focused: true
    });

    if (win && win.id) {
      currentAlertWindowId = win.id;
    }
  } catch (err) {
    console.warn('Quick Reminder: could not open floating alert window', err);
  }
}

/**
 * Show the reminder banner. Returns {ok, error} so the popup can explain a
 * failure instead of the notification silently going nowhere.
 */
async function showNotification(message) {
  // 1. Play audio chime
  playNotificationSound();

  // 2. Flash toolbar badge
  flashBadgeAlert();

  // 3. Open dedicated floating popup card on Mac screen
  openFloatingAlert(message);

  // 4. Inject floating toast into active webpage
  showOnScreenToast(message);

  const level = await getPermissionLevel();
  if (level === 'denied') {
    const error =
      'Chrome is not allowed to show notifications. Enable them for Google Chrome in your system notification settings.';
    console.warn('Quick Reminder:', error);
    await writeDiagnostics({ lastError: error, lastErrorAt: Date.now() });
    return { ok: false, error };
  }

  // Dismiss the previous reminder so banners don't pile up, but give this one a
  // brand new id — reusing an id turns the call into a silent update.
  const previous = await readDiagnostics();
  if (previous.lastNotificationId) {
    try {
      await chrome.notifications.clear(previous.lastNotificationId);
    } catch {
      /* Already gone. */
    }
  }

  const id = `${NOTIFICATION_ID_PREFIX}${Date.now()}`;

  // If Chrome can't decode the icon it rejects the whole call, so fall back to
  // the smaller icon and then to no icon at all rather than losing the reminder.
  const attempts = ['icons/icon128.png', 'icons/icon48.png', null];
  let lastError = 'Chrome refused to show the notification.';

  for (const icon of attempts) {
    try {
      const options = {
        type: 'basic',
        title: 'Quick Reminder',
        message,
        priority: 2,
        requireInteraction: true,
        silent: false
      };
      if (icon) options.iconUrl = chrome.runtime.getURL(icon);

      await chrome.notifications.create(id, options);

      await writeDiagnostics({
        lastFiredAt: Date.now(),
        lastNotificationId: id,
        lastError: null,
        lastErrorAt: null
      });
      return { ok: true, id };
    } catch (error) {
      lastError = error?.message || String(error);
      console.warn(`Quick Reminder: notification failed (icon: ${icon ?? 'none'}).`, error);
    }
  }

  await writeDiagnostics({ lastError, lastErrorAt: Date.now() });
  return { ok: false, error: lastError };
}

async function getPermissionLevel() {
  try {
    return (await chrome.notifications.getPermissionLevel()) ?? 'granted';
  } catch {
    // Unavailable in some contexts; assume granted rather than blocking.
    return 'granted';
  }
}

/* ------------------------------------------------------------- operations */

async function startReminder(input) {
  const { id, reminderText, intervalMinutes } = input;
  const current = await readState();
  
  const idx = current.reminders.findIndex(r => r.id === id);
  if (idx === -1) return { ok: false, error: 'Reminder not found.' };
  
  const text = (reminderText ?? current.reminders[idx].text).trim();
  if (!text) return { ok: false, error: 'Enter something to be reminded about first.' };
  
  current.reminders[idx] = {
    ...current.reminders[idx],
    text,
    intervalMinutes: intervalMinutes ?? current.reminders[idx].intervalMinutes,
    isRunning: true
  };
  
  const state = await writeState(current);
  await scheduleAlarm(id, current.reminders[idx].intervalMinutes);
  await updateBadge(state);
  
  return { ok: true, ...(await getStatus()) };
}

async function stopReminder(id) {
  const current = await readState();
  const idx = current.reminders.findIndex(r => r.id === id);
  if (idx !== -1) {
    current.reminders[idx].isRunning = false;
    await writeState(current);
    await cancelAlarm(id);
    await updateBadge(current);
  }
  return { ok: true, ...(await getStatus()) };
}

async function addReminder() {
  const current = await readState();
  current.reminders.push({ ...DEFAULT_REMINDER, id: generateId() });
  await writeState(current);
  return { ok: true, ...(await getStatus()) };
}

async function deleteReminder(id) {
  const current = await readState();
  current.reminders = current.reminders.filter(r => r.id !== id);
  await writeState(current);
  await cancelAlarm(id);
  await updateBadge(current);
  return { ok: true, ...(await getStatus()) };
}

async function updateDraft(input) {
  const { id, text, intervalMinutes } = input;
  const current = await readState();
  const idx = current.reminders.findIndex(r => r.id === id);
  if (idx !== -1) {
    current.reminders[idx] = {
      ...current.reminders[idx],
      text: text ?? current.reminders[idx].text,
      intervalMinutes: intervalMinutes ?? current.reminders[idx].intervalMinutes
    };
    await writeState(current);
  }
  return { ok: true };
}

/**
 * Everything the popup needs to render, including the exact firing time taken
 * straight from the alarm (rather than a second copy kept in storage).
 */
async function getStatus() {
  const state = await syncAlarmWithState();
  const allAlarms = await chrome.alarms.getAll();
  
  const nextFireTimes = {};
  for (const reminder of state.reminders) {
    if (reminder.isRunning) {
      const alarmName = `${ALARM_PREFIX}${reminder.id}`;
      const alarm = allAlarms.find(a => a.name === alarmName);
      if (alarm) nextFireTimes[reminder.id] = alarm.scheduledTime;
    }
  }

  return {
    state,
    nextFireTimes,
    notificationPermission: await getPermissionLevel()
  };
}

/** Fire one notification immediately, for checking that the OS lets them through. */
async function testNotification(input) {
  const typed = typeof input?.reminderText === 'string' ? input.reminderText.trim() : '';
  const message = typed || 'This is a test reminder from Quick Reminder.';
  return showNotification(message.slice(0, 200));
}

/* ---------------------------------------------------------------- events */

chrome.alarms.onAlarm.addListener((alarm) => {
  if (!alarm.name.startsWith(ALARM_PREFIX)) return;
  const id = alarm.name.slice(ALARM_PREFIX.length);

  // Fire-and-forget is fine: the worker stays alive for the returned promise.
  (async () => {
    const state = await readState();
    const reminder = state.reminders.find(r => r.id === id);

    // Defensive: an alarm left over from a stopped/emptied reminder.
    if (!reminder || !reminder.isRunning || !reminder.text) {
      await cancelAlarm(id);
      await updateBadge(state);
      return;
    }

    await showNotification(reminder.text);
  })();
});

chrome.runtime.onStartup.addListener(() => {
  syncAlarmWithState();
});

chrome.runtime.onInstalled.addListener(() => {
  syncAlarmWithState();
});

chrome.notifications.onClicked.addListener(async (notificationId) => {
  await chrome.notifications.clear(notificationId);
  // Opening the popup programmatically is only allowed on newer Chrome builds
  // and can still be rejected, so treat it as a nice-to-have.
  try {
    await chrome.action.openPopup();
  } catch {
    /* Dismissing the notification is enough. */
  }
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const type = message && message.type;

  const handler =
    type === 'start'
      ? startReminder(message.payload)
      : type === 'stop'
        ? stopReminder(message.payload?.id)
        : type === 'add'
          ? addReminder()
          : type === 'delete'
            ? deleteReminder(message.payload?.id)
            : type === 'updateDraft'
              ? updateDraft(message.payload)
              : type === 'getStatus'
                ? getStatus()
                : type === 'test'
                  ? testNotification(message.payload)
                  : null;

  if (!handler) return false;

  handler
    .then(sendResponse)
    .catch((error) => {
      console.error('Quick Reminder: request failed.', error);
      sendResponse({ ok: false, error: 'Something went wrong. Please try again.' });
    });

  return true; // keep the message channel open for the async response
});

// Also run once when the worker spins up for any other reason.
syncAlarmWithState();
