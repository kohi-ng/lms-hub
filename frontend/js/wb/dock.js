const STORAGE_KEY = 'lms_wb_dock_v2';
const LEGACY_STORAGE_KEY = 'lms_wb_dock_v1';

export const DOCK_MODES = ['top', 'right'];

function getStorage() {
  try { return globalThis.localStorage; }
  catch (_err) { return null; }
}

export function normalizeDockMode(value) {
  return value === 'right' ? 'right' : 'top';
}

export function orientationForMode(mode) {
  return normalizeDockMode(mode) === 'right' ? 'vertical' : 'horizontal';
}

export function loadDockMode(storage = getStorage()) {
  try {
    const raw = storage?.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return normalizeDockMode(typeof parsed === 'string' ? parsed : parsed?.mode);
    }
    const legacyRaw = storage?.getItem(LEGACY_STORAGE_KEY);
    if (legacyRaw) {
      const legacy = JSON.parse(legacyRaw);
      return normalizeDockMode(legacy?.edge);
    }
  } catch (_err) {
    // Ignore invalid storage contents.
  }
  return 'top';
}

export function saveDockMode(mode, storage = getStorage()) {
  try {
    storage?.setItem(STORAGE_KEY, JSON.stringify({ mode: normalizeDockMode(mode) }));
  } catch (_err) {
    // Ignore unavailable storage.
  }
}

export function createDockController({ overlay, mainPane, dock, modeButtons = [], canvas, toolbar, onState } = {}) {
  const win = globalThis.window;
  const storage = getStorage();
  let mode = loadDockMode(storage);
  let desktop = false;

  function isDesktopViewport() {
    return Number(win?.innerWidth || 0) >= 700;
  }

  function refitCanvas() {
    win?.requestAnimationFrame?.(() => {
      canvas?.resize?.();
      if (canvas && !canvas._userZoomed) {
        canvas.fitPage?.();
      }
    });
  }

  function apply({ refit = true } = {}) {
    desktop = isDesktopViewport();
    DOCK_MODES.forEach((m) => {
      const active = desktop && mode === m;
      mainPane?.classList.toggle(`wb-dock-${m}`, active);
      dock?.classList.toggle(`wb-dock-${m}`, active);
      overlay?.classList.toggle(`wb-mode-${m}`, active);
    });
    modeButtons.forEach((btn) => {
      const btnMode = normalizeDockMode(btn.getAttribute('data-dock-mode'));
      const active = mode === btnMode;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    toolbar?.setDockMode?.(desktop ? mode : 'bottom');
    onState?.({ mode, desktop });
    if (refit) refitCanvas();
  }

  function setMode(nextMode) {
    const normalized = normalizeDockMode(nextMode);
    if (normalized === mode && desktop === isDesktopViewport()) return;
    mode = normalized;
    saveDockMode(mode, storage);
    apply({ refit: true });
  }

  const cleanups = modeButtons.map((btn) => {
    const handler = () => setMode(btn.getAttribute('data-dock-mode'));
    btn.addEventListener('click', handler);
    return () => btn.removeEventListener('click', handler);
  });

  function onWindowResize() {
    const prevDesktop = desktop;
    apply({ refit: prevDesktop !== isDesktopViewport() });
  }

  win?.addEventListener('resize', onWindowResize);
  apply({ refit: true });

  return {
    getState: () => ({ mode, desktop }),
    setMode,
    destroy() {
      cleanups.forEach((off) => off());
      win?.removeEventListener('resize', onWindowResize);
      DOCK_MODES.forEach((m) => {
        mainPane?.classList.remove(`wb-dock-${m}`);
        dock?.classList.remove(`wb-dock-${m}`);
        overlay?.classList.remove(`wb-mode-${m}`);
      });
      toolbar?.setDockMode?.('bottom');
    },
  };
}
