# Quick Reminder

A tiny Chrome extension (Manifest V3, vanilla JS — no build step, no dependencies) that
shows a desktop notification with your own text on a repeating interval, and keeps going
after the popup is closed.

---

## Folder structure

```
quick-reminder/
├── manifest.json      # MV3 manifest — alarms, notifications, storage only
├── popup.html         # Popup markup
├── popup.css          # Popup styles (340px, light, rounded)
├── popup.js           # Popup controller (view + countdown only)
├── background.js      # Service worker — owns the alarm and notifications
├── common.js          # Shared constants + validated storage helpers
├── icons/
│   ├── icon16.png
│   ├── icon48.png
│   └── icon128.png
└── README.md
```

`common.js` is the only addition to the requested layout: it holds the alarm name, the
interval list, and the storage read/write/validate helpers so the popup and the service
worker cannot disagree about state shape.

---

## Install (Load unpacked)

1. Open `chrome://extensions` in Chrome.
2. Turn on **Developer mode** (toggle, top-right).
3. Click **Load unpacked**.
4. Select the `quick-reminder` folder (the one containing `manifest.json`).
5. Pin **Quick Reminder** to the toolbar via the puzzle-piece icon so it's easy to reach.

After editing any file, press the ↻ **Reload** button on the extension card.

---

## How to use

1. Click the toolbar icon.
2. Type your reminder, e.g. `Drink water`. (`Ctrl`/`Cmd`+`Enter` also starts it.)
3. Pick an interval: 2, 3, 5, 10, 15, 30, or 60 minutes.
4. Click **Start Reminder**.

The status area switches to **Reminder is running** with a live countdown and the clock
time of the next notification, and an `ON` badge appears on the toolbar icon. Close the
popup — the reminder keeps firing.

Click **Stop Reminder** to cancel the alarm.

### Behaviour details

- **Start is disabled** while the reminder text is empty.
- **While running**, the primary button becomes **Update Reminder**. Edit the text and
  press it to switch what's being announced; until you do, the popup tells you which text
  is actually live.
- **Changing the interval while running** applies immediately — the old alarm is cleared
  and a new one is created with the new period.
- **While stopped**, your text and interval are saved as you type, so they're still there
  the next time you open the popup or restart Chrome.
- **Duplicate alarms are impossible**: every start path awaits `chrome.alarms.clear()`
  before `chrome.alarms.create()`, and the alarm name is the constant
  `quick-reminder-alarm`.

---

## Testing it

**Fast functional check (no waiting):**

1. Start a reminder with any text and the 2-minute interval.
2. On `chrome://extensions`, click the **service worker** link on the extension card to
   open its DevTools console.
3. In that console, force the alarm to fire immediately:
   ```js
   chrome.alarms.create('quick-reminder-alarm', { when: Date.now() + 1000, periodInMinutes: 2 });
   ```
   A notification titled **Quick Reminder** with your text should appear within a second.
4. Reopen the popup — the countdown reflects the new schedule.

**Inspect the stored state** (same console):

```js
await chrome.storage.local.get(['reminderText', 'intervalMinutes', 'isRunning']);
await chrome.alarms.getAll();
```

**Survives the popup closing:** start a 2-minute reminder, close the popup, and leave
Chrome open. You should get a notification about every 2 minutes.

**Survives a Chrome restart:** start a reminder, quit Chrome completely, reopen it, then
open the popup — it still reads *Reminder is running* and the countdown has restarted from
a fresh interval (`chrome.runtime.onStartup` recreates the alarm; see the limitation note
below about the reset).

**Kill the service worker:** click **service worker** → in DevTools use the Application
panel to stop it, or just wait for it to go idle. Alarms wake it back up, so notifications
continue.

---

## Troubleshooting: no notification appeared

1. **Click “Send a test notification now”** in the popup. It fires one immediately through
   the same code path as a real reminder.
   - A banner appears → notifications work; the issue is timing or the alarm state.
   - The popup shows a red message → it tells you what Chrome refused and why.
   - Nothing at all appears and no error → the operating system is swallowing it, go to
     step 2.
2. **macOS:** System Settings → Notifications → **Google Chrome** → allow notifications,
   and set the style to **Alerts** (Banners disappear after a few seconds). Also turn off
   **Do Not Disturb / Focus**, and check Notification Centre for missed banners.
   **Windows:** Settings → System → Notifications → Google Chrome → on, and turn off
   **Focus assist**.
3. **Reload the extension** after any code change: `chrome://extensions` → ↻ on the Quick
   Reminder card. Un-reloaded code is a very common cause of "my fix didn't work".
4. **Check the worker console** for errors: `chrome://extensions` → **service worker** link
   on the card. Then confirm the state agrees with the UI:
   ```js
   await chrome.storage.local.get(['reminderText', 'intervalMinutes', 'isRunning']);
   await chrome.alarms.getAll();
   ```
   `isRunning: true` plus a non-empty `alarms` array is a healthy running reminder. If
   `isRunning` is `false` while the popup shows green, the two are out of sync — reload the
   extension and press Start again.
5. **Remember Chrome must stay open** and the machine awake for an alarm to fire.

## How the background alarm works

1. **Start** — the popup sends a `start` message. The worker validates the input, writes
   `{ reminderText, intervalMinutes, isRunning: true }` to `chrome.storage.local`, then
   calls `chrome.alarms.clear('quick-reminder-alarm')` followed by
   `chrome.alarms.create('quick-reminder-alarm', { delayInMinutes: n, periodInMinutes: n })`.
2. **Each firing** — Chrome wakes the service worker and dispatches
   `chrome.alarms.onAlarm`. The handler re-reads storage (the worker keeps no in-memory
   state, because MV3 tears it down when idle), and if `isRunning` is still true it calls
   `chrome.notifications.create()` with your text. A `periodInMinutes` alarm repeats on its
   own — nothing needs to reschedule it.
3. **Stop** — `isRunning` is set to `false` and the alarm is cleared.
4. **Chrome restart / extension update** — alarms do not survive a browser restart, so
   `chrome.runtime.onStartup` and `chrome.runtime.onInstalled` call `syncAlarmWithState()`,
   which recreates the alarm if storage says the reminder was running (and clears any
   stray alarm if it wasn't). The same function runs whenever the worker spins up, and it
   deliberately leaves a correct existing alarm untouched so waking up doesn't reset your
   countdown.
5. **The countdown** — the popup reads `alarm.scheduledTime` from
   `chrome.alarms.get()` rather than storing a second copy of the next-fire time, so the
   displayed time can't drift from the real schedule. `setInterval` in the popup only
   animates that label; it is never the reminder mechanism.

Storage is the single source of truth for `reminderText`, `intervalMinutes`, and
`isRunning`. Everything read out of storage goes through `sanitizeState()`, so missing,
partial, or corrupted data falls back to safe defaults (empty text, 5 minutes, stopped),
and a reminder with no text can never be marked as running.

---

## Permissions

Only three, all required:

| Permission      | Why |
| --------------- | --- |
| `alarms`        | The recurring timer that survives the popup closing and the worker sleeping. |
| `notifications` | Showing the desktop notification. |
| `storage`       | Persisting the text, interval, and running state. |

No host permissions, no `tabs`, no content scripts — the extension never reads or touches
any web page.

---

## Chrome limitations worth knowing

- **OS-level notification settings win.** If notifications are blocked for Chrome in
  macOS System Settings → Notifications or Windows Settings → Notifications, nothing
  appears and the extension cannot re-enable it. The popup detects this via
  `chrome.notifications.getPermissionLevel()` and shows a warning. On macOS, also check
  that **Do Not Disturb / Focus** is off, and note that Chrome must be running.
- **Notifications auto-dismiss.** Chrome's notification center hides banners after a few
  seconds. This extension uses one constant notification id, so a new reminder replaces
  the previous one instead of stacking up a pile of identical banners. Clicking a
  notification dismisses it (and tries to open the popup, which only works on newer
  Chrome versions and is treated as optional).
- **Alarm timing is approximate.** `chrome.alarms` is best-effort, not a real-time
  scheduler. Chrome may delay a firing — commonly by up to a minute or more — when the
  machine is asleep, under load, or on battery saver. Alarms don't fire while the computer
  is suspended; the missed firing lands shortly after wake. Treat the countdown as an
  estimate.
- **Minimum period.** Chrome clamps `periodInMinutes` to 1 minute for released
  extensions (30 seconds when loaded unpacked). The shortest option here is 2 minutes, so
  it's never clamped.
- **Alarms are cleared on browser restart** and on extension reload/update. That's why the
  state lives in storage and the alarm is recreated on `onStartup`/`onInstalled`. The
  practical effect: after a restart, the next reminder is a full interval away rather than
  resuming a partially elapsed one.
- **The service worker sleeps.** It is stopped after ~30 seconds of inactivity, which is
  normal and expected. Alarms and notification clicks wake it. This is why no state is
  cached in worker variables.
- **Chrome must be running.** These are Chrome notifications, not OS-scheduled ones — quit
  Chrome and reminders stop until you launch it again.
