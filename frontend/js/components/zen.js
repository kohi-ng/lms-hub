const HIDE_DELAY_MS = 1800;

export function createZenController({ doc = globalThis.document, win = globalThis.window } = {}) {
  const listeners = new Set();
  let hotzone = null;
  let hideTimer = null;
  let active = false;
  let pinned = false;
  let pointerOverControls = false;

  function emit() {
    listeners.forEach((listener) => listener({ active, pinned }));
  }

  function setRevealed(value) {
    doc.documentElement.classList.toggle('zen-reveal', Boolean(value));
  }

  function controlsHaveFocus() {
    return Boolean(doc.querySelector('.topbar:focus-within, .attempt-topbar:focus-within, .zen-hotzone:focus-within'));
  }

  function clearHideTimer() {
    if (hideTimer !== null) win.clearTimeout(hideTimer);
    hideTimer = null;
  }

  function scheduleHide() {
    clearHideTimer();
    hideTimer = win.setTimeout(() => {
      hideTimer = null;
      if (active && !pinned && !pointerOverControls && !controlsHaveFocus()) setRevealed(false);
    }, HIDE_DELAY_MS);
  }

  function ensureHotzone() {
    if (hotzone?.isConnected) return;
    hotzone = doc.createElement('div');
    hotzone.className = 'zen-hotzone';
    hotzone.setAttribute('aria-hidden', 'true');
    hotzone.addEventListener('pointerenter', () => {
      if (!active) return;
      clearHideTimer();
      setRevealed(true);
    });
    hotzone.addEventListener('pointerdown', () => {
      if (!active) return;
      clearHideTimer();
      setRevealed(true);
    });
    hotzone.addEventListener('pointerleave', scheduleHide);
    doc.body.append(hotzone);
  }

  function onPointerMove(event) {
    if (!active) return;
    pointerOverControls = event.clientY <= 12 || Boolean(event.target?.closest?.('.topbar, .attempt-topbar, .zen-hotzone'));
    if (event.clientY <= 12) {
      ensureHotzone();
      clearHideTimer();
      setRevealed(true);
      return;
    }
    if (doc.documentElement.classList.contains('zen-reveal') && !event.target?.closest?.('.topbar, .attempt-topbar, .zen-hotzone')) {
      scheduleHide();
    }
  }

  function onKeyDown(event) {
    if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && event.key.toLowerCase() === 'z') {
      if (doc.querySelector('.modal-backdrop, .wb-overlay')) return;
      event.preventDefault();
      toggleZen();
    } else if (
      active &&
      event.key === 'Escape' &&
      !event.defaultPrevented &&
      !doc.fullscreenElement &&
      !doc.querySelector('.wb-overlay, .modal-backdrop, .ui3-popover-open, .doc-toc-menu:not([hidden]), [data-search-bar]:not([hidden])')
    ) {
      exitZen();
    }
  }

  function onFocusOut() {
    if (!active || pinned) return;
    win.setTimeout(() => {
      if (active && !pinned && !pointerOverControls && !controlsHaveFocus()) scheduleHide();
    }, 0);
  }

  function onFullscreenChange() {
    if (active && !doc.fullscreenElement) exitZen();
  }

  function enterZen() {
    if (active) return;
    active = true;
    pinned = false;
    pointerOverControls = false;
    doc.documentElement.classList.add('zen');
    doc.documentElement.classList.remove('zen-reveal', 'zen-pinned');
    ensureHotzone();
    doc.addEventListener('pointermove', onPointerMove, { passive: true });
    doc.addEventListener('focusout', onFocusOut);
    doc.addEventListener('fullscreenchange', onFullscreenChange);
    try {
      const request = doc.documentElement.requestFullscreen?.();
      request?.catch?.(() => {});
    } catch (_err) {
      // Fullscreen can be unavailable outside a user gesture or in embedded contexts.
    }
    emit();
  }

  function exitZen() {
    if (!active) return;
    active = false;
    pinned = false;
    pointerOverControls = false;
    clearHideTimer();
    doc.documentElement.classList.remove('zen', 'zen-reveal', 'zen-pinned');
    doc.removeEventListener('pointermove', onPointerMove);
    doc.removeEventListener('focusout', onFocusOut);
    doc.removeEventListener('fullscreenchange', onFullscreenChange);
    hotzone?.remove();
    hotzone = null;
    try {
      if (doc.fullscreenElement) {
        const request = doc.exitFullscreen?.();
        request?.catch?.(() => {});
      }
    } catch (_err) {
      // Ignore browsers that deny fullscreen exit.
    }
    emit();
  }

  function toggleZen() {
    if (active) exitZen();
    else enterZen();
    return active;
  }

  function pinZen(value = !pinned) {
    if (!active) return false;
    pinned = Boolean(value);
    doc.documentElement.classList.toggle('zen-pinned', pinned);
    if (pinned) {
      clearHideTimer();
      setRevealed(true);
    } else {
      if (doc.activeElement?.closest?.('.topbar, .attempt-topbar')) {
        doc.activeElement.blur?.();
      }
      if (!controlsHaveFocus()) scheduleHide();
    }
    emit();
    return pinned;
  }

  function subscribeZen(listener) {
    listeners.add(listener);
    listener({ active, pinned });
    return () => listeners.delete(listener);
  }

  doc.addEventListener('keydown', onKeyDown);

  return {
    enterZen,
    exitZen,
    toggleZen,
    isZen: () => active,
    pinZen,
    subscribeZen,
  };
}

let singleton;
function getController() {
  if (!singleton) singleton = createZenController();
  return singleton;
}

export const enterZen = (...args) => getController().enterZen(...args);
export const exitZen = (...args) => getController().exitZen(...args);
export const toggleZen = (...args) => getController().toggleZen(...args);
export const isZen = (...args) => getController().isZen(...args);
export const pinZen = (...args) => getController().pinZen(...args);
export const subscribeZen = (...args) => getController().subscribeZen(...args);
