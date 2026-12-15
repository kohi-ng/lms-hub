const STORAGE_KEY = 'lms_wb_dock_v1';
const EDGES = ['left', 'right', 'top', 'bottom'];

function getStorage() {
  try { return globalThis.localStorage; }
  catch (_err) { return null; }
}

export function snapEdge(stageRect, point) {
  const distances = {
    left: Math.abs(point.x - stageRect.left),
    right: Math.abs(stageRect.right - point.x),
    top: Math.abs(point.y - stageRect.top),
    bottom: Math.abs(stageRect.bottom - point.y),
  };
  return EDGES.reduce((closest, edge) => distances[edge] < distances[closest] ? edge : closest, EDGES[0]);
}

export function orientationForEdge(edge) {
  return edge === 'left' || edge === 'right' ? 'vertical' : 'horizontal';
}

export function clampOffset(offset) {
  const value = Number(offset);
  if (!Number.isFinite(value)) return 0.5;
  return Math.max(0, Math.min(1, value));
}

export function normalizeDockState(value = {}) {
  return {
    edge: EDGES.includes(value.edge) ? value.edge : 'right',
    offset: clampOffset(value.offset ?? 0.5),
    collapsed: Boolean(value.collapsed),
  };
}

export function loadDockState(storage = getStorage()) {
  try {
    return normalizeDockState(JSON.parse(storage?.getItem(STORAGE_KEY) || '{}'));
  } catch (_err) {
    return normalizeDockState();
  }
}

export function saveDockState(state, storage = getStorage()) {
  try {
    storage?.setItem(STORAGE_KEY, JSON.stringify(normalizeDockState(state)));
  } catch (_err) {
    // Ignore unavailable storage.
  }
}

export function createDockController({ mainPane, dock, grip, canvas, toolbar, onState } = {}) {
  const win = globalThis.window;
  const storage = getStorage();
  let state = loadDockState(storage);
  let enabled = false;
  let dragging = false;
  let activePointer = null;

  function fitCanvas() {
    win?.requestAnimationFrame?.(() => {
      canvas?.resize?.();
      canvas?.fitPage?.();
    });
  }

  function enabledForViewport() {
    return Number(win?.innerWidth || 0) >= 700;
  }

  function apply({ fit = true } = {}) {
    const previousEnabled = enabled;
    enabled = enabledForViewport();
    dock.classList.toggle('is-floating', enabled);
    dock.classList.toggle('is-collapsed', enabled && state.collapsed);
    EDGES.forEach((edge) => mainPane.classList.toggle(`wb-dock-${edge}`, enabled && state.edge === edge));
    dock.classList.remove('wb-dock-left', 'wb-dock-right', 'wb-dock-top', 'wb-dock-bottom');
    if (enabled) {
      dock.classList.add(`wb-dock-${state.edge}`);
      dock.style.setProperty('--wb-dock-offset', `${state.offset * 100}%`);
    } else {
      dock.style.removeProperty('--wb-dock-offset');
    }
    if (enabled !== previousEnabled) toolbar?.setDockMode?.(enabled);
    onState?.({ ...state, enabled });
    if (fit) fitCanvas();
  }

  function pointOffset(point, edge, rect) {
    const vertical = orientationForEdge(edge) === 'vertical';
    const start = vertical ? rect.top : rect.left;
    const span = vertical ? rect.height : rect.width;
    const dockSpan = vertical ? dock.offsetHeight : dock.offsetWidth;
    const usableSpan = Math.max(1, span - dockSpan);
    const coordinate = vertical ? point.y : point.x;
    const along = (coordinate - start - dockSpan / 2) / usableSpan;
    return clampOffset(along);
  }

  function onPointerDown(event) {
    if (!enabled || event.button !== 0) return;
    dragging = true;
    activePointer = event.pointerId;
    grip.setPointerCapture?.(event.pointerId);
    event.preventDefault();
  }

  function onPointerMove(event) {
    if (!dragging || event.pointerId !== activePointer) return;
    const rect = mainPane.getBoundingClientRect();
    state.edge = snapEdge(rect, { x: event.clientX, y: event.clientY });
    state.offset = pointOffset({ x: event.clientX, y: event.clientY }, state.edge, rect);
    apply({ fit: false });
  }

  function onPointerUp(event) {
    if (!dragging || event.pointerId !== activePointer) return;
    dragging = false;
    activePointer = null;
    saveDockState(state, storage);
    apply();
  }

  function onDoubleClick() {
    state.collapsed = !state.collapsed;
    saveDockState(state, storage);
    apply({ fit: false });
  }

  function onWindowResize() {
    const wasEnabled = enabled;
    apply({ fit: wasEnabled !== enabledForViewport() });
  }

  grip.addEventListener('pointerdown', onPointerDown);
  grip.addEventListener('pointermove', onPointerMove);
  grip.addEventListener('pointerup', onPointerUp);
  grip.addEventListener('pointercancel', onPointerUp);
  grip.addEventListener('dblclick', onDoubleClick);
  win?.addEventListener('resize', onWindowResize);
  apply();

  return {
    getState: () => ({ ...state, enabled }),
    setCollapsed(value) {
      state.collapsed = Boolean(value);
      saveDockState(state, storage);
      apply({ fit: false });
    },
    destroy() {
      grip.removeEventListener('pointerdown', onPointerDown);
      grip.removeEventListener('pointermove', onPointerMove);
      grip.removeEventListener('pointerup', onPointerUp);
      grip.removeEventListener('pointercancel', onPointerUp);
      grip.removeEventListener('dblclick', onDoubleClick);
      win?.removeEventListener('resize', onWindowResize);
      EDGES.forEach((edge) => mainPane.classList.remove(`wb-dock-${edge}`));
      dock.classList.remove('is-floating', 'is-collapsed', ...EDGES.map((edge) => `wb-dock-${edge}`));
      toolbar?.setDockMode?.(false);
    },
  };
}
