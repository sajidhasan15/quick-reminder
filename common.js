/**
 * Shared constants and storage helpers for Quick Reminder.
 *
 * chrome.storage.local is the single source of truth for the three pieces of
 * state below. Everything else (the alarm, the badge, the popup UI) is derived
 * from it, so both the popup and the service worker read/write through here.
 */

export const ALARM_PREFIX = 'quick-reminder-alarm-';

/**
 * Every firing gets a fresh notification id. Re-using one constant id makes
 * Chrome treat the next reminder as an *update* to a notification the user has
 * already dismissed, which on macOS/Windows can land silently in the
 * notification centre without ever showing a banner.
 */
export const NOTIFICATION_ID_PREFIX = 'quick-reminder-';


export const MAX_TEXT_LENGTH = 200;

export const DEFAULT_REMINDER = Object.freeze({
  id: '',
  text: '',
  intervalMinutes: 5,
  isRunning: false
});

export const DEFAULT_STATE = Object.freeze({
  reminders: []
});

export function generateId() {
  return Math.random().toString(36).substr(2, 9) + Date.now().toString(36);
}

/**
 * Coerce anything that came out of storage (or a message) into a valid state
 * object. Storage can be empty on first run, or corrupted by an older version,
 * so never trust the raw values.
 */
export function sanitizeState(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};

  let reminders = [];
  if (Array.isArray(source.reminders)) {
    reminders = source.reminders.map(r => sanitizeReminder(r));
  } else if ('reminderText' in source) {
    // Migration from old single-reminder state
    const text = typeof source.reminderText === 'string' ? source.reminderText.trim().slice(0, MAX_TEXT_LENGTH) : '';
    const rawInterval = Number(source.intervalMinutes);
    const interval = rawInterval > 0 ? rawInterval : DEFAULT_REMINDER.intervalMinutes;
    const running = source.isRunning === true && text.length > 0;
    
    if (text || running) {
      reminders.push({
        id: generateId(),
        text,
        intervalMinutes: interval,
        isRunning: running
      });
    }
  }

  return { reminders };
}

export function sanitizeReminder(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const id = typeof source.id === 'string' && source.id ? source.id : generateId();
  const text = typeof source.text === 'string' ? source.text.trim().slice(0, MAX_TEXT_LENGTH) : '';
  const rawInterval = Number(source.intervalMinutes);
  const interval = rawInterval > 0 ? rawInterval : DEFAULT_REMINDER.intervalMinutes;
  const running = source.isRunning === true && text.length > 0;

  return { id, text, intervalMinutes: interval, isRunning: running };
}

/** Read the full, validated state from chrome.storage.local. */
export async function readState() {
  try {
    const stored = await chrome.storage.local.get(Object.keys(DEFAULT_STATE));
    return sanitizeState(stored);
  } catch (error) {
    console.warn('Quick Reminder: could not read storage, using defaults.', error);
    return { ...DEFAULT_STATE };
  }
}

/** Validate and persist a complete state object. Returns what was written. */
export async function writeState(next) {
  const state = sanitizeState(next);
  await chrome.storage.local.set(state);
  return state;
}

/* ------------------------------------------------------------- diagnostics */

/**
 * Delivery log, kept under separate storage keys so it never mixes with the
 * three state keys above. It is what makes "the alarm fired but the OS hid the
 * banner" distinguishable from "nothing fired at all".
 */
const DIAGNOSTIC_KEYS = ['lastFiredAt', 'lastNotificationId', 'lastError', 'lastErrorAt'];

export async function readDiagnostics() {
  try {
    const stored = await chrome.storage.local.get(DIAGNOSTIC_KEYS);
    return {
      lastFiredAt: Number(stored.lastFiredAt) || null,
      lastNotificationId:
        typeof stored.lastNotificationId === 'string' ? stored.lastNotificationId : null,
      lastError: typeof stored.lastError === 'string' ? stored.lastError : null,
      lastErrorAt: Number(stored.lastErrorAt) || null
    };
  } catch {
    return { lastFiredAt: null, lastNotificationId: null, lastError: null, lastErrorAt: null };
  }
}

export async function writeDiagnostics(patch) {
  try {
    await chrome.storage.local.set(patch);
  } catch (error) {
    console.warn('Quick Reminder: could not record diagnostics.', error);
  }
}

/** Human-readable label for an interval, e.g. "5 minutes" / "1 hour". */
export function formatInterval(minutes) {
  if (minutes === 60) return '1 hour';
  if (minutes === 1) return '1 minute';
  return `${minutes} minutes`;
}
