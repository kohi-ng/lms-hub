// App settings, safe localStorage wrapper, dirty-state guard, and toasts

const KEYS = {
  theme: 'lms_theme',
  defaultMode: 'lms_default_mode',
  timerEnabled: 'lms_timer_enabled',
  timerMinutes: 'lms_timer_minutes',
  splitPct: 'lms_split_left_pct',
  draftPrefix: 'lms_draft_',
};

function safeGet(key, fallback = null) {
  try {
    const val = window.localStorage.getItem(key);
    return val === null ? fallback : val;
  } catch (_err) {
    return fallback;
  }
}

function safeSet(key, value) {
  try {
    window.localStorage.setItem(key, String(value));
  } catch (_err) {
    // Ignore storage errors in private/restricted browsers.
  }
}

function safeRemove(key) {
  try {
    window.localStorage.removeItem(key);
  } catch (_err) {
    // Ignore
  }
}

export const prefs = {
  getTheme: () => safeGet(KEYS.theme, 'system'),
  setTheme(theme) {
    safeSet(KEYS.theme, theme);
    applyTheme(theme);
  },
  getDefaultMode: () => (safeGet(KEYS.defaultMode, 'practice') === 'exam' ? 'exam' : 'practice'),
  setDefaultMode: (mode) => safeSet(KEYS.defaultMode, mode === 'exam' ? 'exam' : 'practice'),
  getTimerEnabled: () => safeGet(KEYS.timerEnabled, 'false') === 'true',
  setTimerEnabled: (enabled) => safeSet(KEYS.timerEnabled, enabled ? 'true' : 'false'),
  getTimerMinutes: () => {
    const n = Number(safeGet(KEYS.timerMinutes, '30'));
    return Number.isFinite(n) && n >= 1 && n <= 240 ? Math.round(n) : 30;
  },
  setTimerMinutes: (mins) => safeSet(KEYS.timerMinutes, Math.max(1, Math.min(240, Number(mins) || 30))),
  getSplitPct: () => {
    const n = Number(safeGet(KEYS.splitPct, '42'));
    return Number.isFinite(n) && n >= 25 && n <= 65 ? n : 42;
  },
  setSplitPct: (pct) => safeSet(KEYS.splitPct, Math.max(25, Math.min(65, Math.round(pct)))),
};

export function applyTheme(theme = prefs.getTheme()) {
  const root = document.documentElement;
  if (theme === 'dark' || theme === 'light') {
    root.setAttribute('data-theme', theme);
  } else {
    root.removeAttribute('data-theme');
  }
}

export function saveLocalDraft(attemptId, qid, data) {
  try {
    safeSet(`${KEYS.draftPrefix}${attemptId}_${qid}`, JSON.stringify(data));
  } catch (_err) {
    // Ignore
  }
}

export function loadLocalDraft(attemptId, qid) {
  const raw = safeGet(`${KEYS.draftPrefix}${attemptId}_${qid}`, null);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch (_err) {
    return null;
  }
}

export function clearLocalDraft(attemptId, qid) {
  safeRemove(`${KEYS.draftPrefix}${attemptId}_${qid}`);
}

let dirtyCount = 0;

export function setUnsavedChanges(isDirty) {
  dirtyCount = isDirty ? 1 : 0;
}

export function hasUnsavedChanges() {
  return dirtyCount > 0;
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', (event) => {
    if (dirtyCount > 0) {
      event.preventDefault();
      event.returnValue = '';
    }
  });
}

export function showToast(message, kind = 'info', durationMs = 3200) {
  const root = document.getElementById('toast-root');
  if (!root) return;
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = message;
  root.appendChild(el);
  window.setTimeout(() => {
    el.remove();
  }, durationMs);
}

export function formatScore(score, maxScore) {
  if (score === null || score === undefined) return '—';
  const s = Number.isInteger(score) ? String(score) : Number(score).toFixed(2).replace(/\.?0+$/, '');
  if (maxScore === null || maxScore === undefined) return s;
  const m = Number.isInteger(maxScore) ? String(maxScore) : Number(maxScore).toFixed(2).replace(/\.?0+$/, '');
  return `${s}/${m}`;
}

export function formatDateTime(isoStr) {
  if (!isoStr) return '—';
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return isoStr;
  return d.toLocaleString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatTimer(totalSeconds) {
  const neg = totalSeconds < 0;
  const abs = Math.abs(Math.floor(totalSeconds));
  const hrs = Math.floor(abs / 3600);
  const mins = Math.floor((abs % 3600) / 60);
  const secs = abs % 60;
  const pad = (n) => String(n).padStart(2, '0');
  const body = hrs > 0 ? `${pad(hrs)}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
  return neg ? `-${body}` : body;
}

export function safeHexColor(color, fallback = '#477de8') {
  return /^#[0-9a-fA-F]{3,8}$/.test(String(color || '')) ? color : fallback;
}
