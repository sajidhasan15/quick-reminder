const urlParams = new URLSearchParams(window.location.search);
const message = urlParams.get('msg') || 'Time for your scheduled reminder!';

const messageEl = document.getElementById('alert-message');
const closeBtn = document.getElementById('close-btn');
const dismissBtn = document.getElementById('dismiss-btn');
const snoozeBtn = document.getElementById('snooze-btn');

if (messageEl) {
  messageEl.textContent = message;
}

function closeWindow() {
  window.close();
}

closeBtn?.addEventListener('click', closeWindow);
dismissBtn?.addEventListener('click', closeWindow);

snoozeBtn?.addEventListener('click', async () => {
  try {
    // Send snooze message to service worker
    await chrome.runtime.sendMessage({
      type: 'start',
      payload: {
        reminderText: message,
        intervalMinutes: 5,
        isRunning: true
      }
    });
  } catch (err) {
    console.warn('Could not snooze:', err);
  }
  closeWindow();
});

let autoCloseTimer = null;
const AUTO_CLOSE_MS = 4000;

function startAutoClose(durationMs = AUTO_CLOSE_MS) {
  clearAutoClose();
  autoCloseTimer = setTimeout(closeWindow, durationMs);
}

function clearAutoClose() {
  if (autoCloseTimer) {
    clearTimeout(autoCloseTimer);
    autoCloseTimer = null;
  }
}

// Pause countdown on hover, resume on leave
document.addEventListener('mouseenter', () => {
  clearAutoClose();
  const bar = document.getElementById('progress-bar');
  if (bar) bar.style.animationPlayState = 'paused';
});

document.addEventListener('mouseleave', () => {
  startAutoClose(2500);
  const bar = document.getElementById('progress-bar');
  if (bar) bar.style.animationPlayState = 'running';
});

// Start initial 4s countdown
startAutoClose(AUTO_CLOSE_MS);
