// Reusable adaptive Reference Pane (RefPane) for Attempt and Writeboard views

import { api, resolveRelUrl } from '../api.js';
import { icon } from '../icons.js';
import { escapeHtml, renderSafeMarkdown } from '../md.js';

export const SNAP_POINTS = [
  { id: 'collapsed', pct: 0, label: 'Thu gọn' },
  { id: 'third', pct: 33, label: '1/3' },
  { id: 'half', pct: 50, label: '1/2' },
  { id: 'two-thirds', pct: 67, label: '2/3' },
  { id: 'full', pct: 92, label: 'Toàn khung' },
];

/** Pure helper: snap a percentage [0..100] to the closest SNAP_POINTS entry. */
export function nearestSnapPoint(pct) {
  const clamped = Math.max(0, Math.min(100, Number(pct) || 0));
  let best = SNAP_POINTS[0];
  let bestDist = Infinity;
  for (const sp of SNAP_POINTS) {
    const d = Math.abs(sp.pct - clamped);
    if (d < bestDist) {
      bestDist = d;
      best = sp;
    }
  }
  return best;
}

/** Pure helper: cycle to next snap point on Enter key. */
export function nextSnapCycle(currentId) {
  const idx = SNAP_POINTS.findIndex((s) => s.id === currentId);
  return SNAP_POINTS[(idx + 1) % SNAP_POINTS.length];
}

/** Pure helper: adaptive default dock ('left' on >=900px landscape, else 'top'). */
export function defaultDockForViewport(width, height) {
  return width >= 900 && width > height ? 'left' : 'top';
}

const STORAGE_KEY = 'lms_refpane_v2';
const LEGACY_SPLIT_KEY = 'lms_split_left_pct';

function loadSavedPref(storageKey, defaultTab, defaultCollapsedOnPortrait) {
  const autoDock = defaultDockForViewport(window.innerWidth, window.innerHeight);
  let fallbackSnap = autoDock === 'top' && defaultCollapsedOnPortrait ? 'collapsed' : 'third';

  // One-time migration from legacy lms_split_left_pct
  try {
    const legacy = window.localStorage.getItem(LEGACY_SPLIT_KEY);
    if (legacy !== null) {
      const legacyPct = Number(legacy);
      if (Number.isFinite(legacyPct)) {
        fallbackSnap = nearestSnapPoint(legacyPct).id;
      }
      window.localStorage.removeItem(LEGACY_SPLIT_KEY);
    }
  } catch (_err) {
    // Ignore storage errors
  }

  try {
    const raw = window.localStorage.getItem(storageKey);
    if (raw) {
      const parsed = JSON.parse(raw);
      const dockManual = Boolean(parsed.dockManual);
      const snapManual = Boolean(parsed.snapManual);
      return {
        dock: dockManual && (parsed.dock === 'left' || parsed.dock === 'top') ? parsed.dock : autoDock,
        snap: SNAP_POINTS.some((s) => s.id === parsed.snap) ? parsed.snap : fallbackSnap,
        tab: parsed.tab || defaultTab,
        dockManual,
        snapManual,
      };
    }
  } catch (_err) {
    // Ignore
  }

  return { dock: autoDock, snap: fallbackSnap, tab: defaultTab, dockManual: false, snapManual: false };
}

function savePref(storageKey, state) {
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(state));
  } catch (_err) {
    // Ignore
  }
}

/**
 * Mount a resizable, dockable RefPane inside `shellEl`.
 * `shellEl` will get classes `ref-layout dock-left|dock-top` and CSS var `--ref-size`.
 * Returns `{ refNode, mainSlot, setQuestionMd(md), destroy() }`.
 */
export function createRefPane(
  shellEl,
  {
    lesson,
    questionMd = '',
    includePromptTab = false,
    defaultCollapsedOnPortrait = false,
    storageKey = STORAGE_KEY,
  }
) {
  const defaultTab = includePromptTab ? 'prompt' : lesson.lecture_md ? 'lecture' : 'materials';
  const state = loadSavedPref(storageKey, defaultTab, defaultCollapsedOnPortrait);
  if (!includePromptTab && state.tab === 'prompt') {
    state.tab = lesson.lecture_md ? 'lecture' : 'materials';
  }

  let currentPromptMd = questionMd;
  let libraryItems = null;
  let previewItem = null;
  let loadingLib = false;

  shellEl.classList.add('ref-layout');
  shellEl.innerHTML = `
    <aside class="ref-pane" aria-label="Khung tham khảo">
      <div class="ref-pane-header">
        <div class="ref-pane-tabs" role="tablist">
          ${includePromptTab ? '<button class="ref-tab-btn" data-tab="prompt" type="button">Đề bài</button>' : ''}
          <button class="ref-tab-btn" data-tab="lecture" type="button">Bài giảng</button>
          <button class="ref-tab-btn" data-tab="materials" type="button">Tài liệu</button>
        </div>
        <div class="ref-pane-controls">
          <button class="ref-chip-btn" data-snap="third" type="button">1/3</button>
          <button class="ref-chip-btn" data-snap="half" type="button">1/2</button>
          <button class="ref-chip-btn" data-snap="collapsed" type="button">Thu gọn</button>
          <button class="ref-icon-btn" id="ref-dock-toggle" type="button" title="Đổi vị trí Trái / Trên"></button>
        </div>
      </div>
      <div class="ref-pane-body" id="ref-pane-body"></div>
    </aside>
    <div class="ref-divider" id="ref-divider" role="separator" tabindex="0" aria-label="Kéo để đổi kích thước khung tham khảo" aria-valuemin="0" aria-valuemax="100" aria-valuenow="33">
      <span class="ref-divider-pill" aria-hidden="true"></span>
    </div>
    <div class="ref-main-slot" id="ref-main-slot"></div>
  `;

  const paneEl = shellEl.querySelector('.ref-pane');
  const bodyEl = shellEl.querySelector('#ref-pane-body');
  const dividerEl = shellEl.querySelector('#ref-divider');
  const dockBtn = shellEl.querySelector('#ref-dock-toggle');
  const mainSlot = shellEl.querySelector('#ref-main-slot');

  function getSnapPct(snapId) {
    const found = SNAP_POINTS.find((s) => s.id === snapId);
    return found ? found.pct : 33;
  }

  function applyLayout(pctOverride = null) {
    const pct = pctOverride !== null ? pctOverride : getSnapPct(state.snap);
    const isCollapsed = pct <= 2;

    shellEl.classList.toggle('dock-left', state.dock === 'left');
    shellEl.classList.toggle('dock-top', state.dock === 'top');
    shellEl.classList.toggle('ref-collapsed', isCollapsed);
    shellEl.style.setProperty('--ref-size', `${pct}%`);
    shellEl.style.setProperty('--ref-pct', String(pct));

    dividerEl.setAttribute('aria-orientation', state.dock === 'left' ? 'vertical' : 'horizontal');
    dividerEl.setAttribute('aria-valuenow', String(Math.round(pct)));

    dockBtn.innerHTML = state.dock === 'left' ? icon('panelTop') : icon('panelLeft');
    dockBtn.title = state.dock === 'left' ? 'Chuyển khung tham khảo lên Trên' : 'Chuyển khung tham khảo sang Trái';

    paneEl.querySelectorAll('.ref-tab-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === state.tab);
    });
    paneEl.querySelectorAll('.ref-chip-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.snap === state.snap);
    });
  }

  async function ensureLibraryLoaded() {
    if (libraryItems !== null || loadingLib) return;
    loadingLib = true;
    try {
      const data = await api.library({ lesson_key: lesson.lesson_key, with_parents: true });
      libraryItems = data.resources || [];
    } catch (_err) {
      libraryItems = (lesson.resources || []).map((r) => ({ ...r }));
    } finally {
      loadingLib = false;
    }
  }

  async function renderBody() {
    if (state.tab === 'prompt') {
      bodyEl.innerHTML = `<div class="md-body" id="ref-md-target"></div>`;
      renderSafeMarkdown(bodyEl.querySelector('#ref-md-target'), currentPromptMd || '_Chưa có đề bài._');
      return;
    }

    if (state.tab === 'lecture') {
      if (lesson.lecture_md) {
        bodyEl.innerHTML = `<div class="md-body" id="ref-md-target"></div>`;
        renderSafeMarkdown(bodyEl.querySelector('#ref-md-target'), lesson.lecture_md);
      } else {
        bodyEl.innerHTML = `<div class="small muted">Bài này chưa có tệp <code>lecture.md</code>.</div>`;
      }
      return;
    }

    // Materials tab (3-tier inline preview)
    if (previewItem) {
      const url = resolveRelUrl(previewItem.url);
      bodyEl.innerHTML = `
        <div class="stack-sm">
          <div class="row-between">
            <button class="btn btn-sm" id="ref-preview-back" type="button">${icon('arrowLeft')} Danh sách</button>
            <a class="btn btn-sm" href="${escapeHtml(url)}" target="_blank" rel="noopener">${icon('external')} Mở tab mới</a>
          </div>
          <div class="small"><strong>${escapeHtml(previewItem.title)}</strong></div>
          <div id="ref-inline-preview" class="md-body">Đang tải...</div>
        </div>
      `;
      bodyEl.querySelector('#ref-preview-back')?.addEventListener('click', () => {
        previewItem = null;
        renderBody();
      });

      const pvBox = bodyEl.querySelector('#ref-inline-preview');
      if (previewItem.kind === 'markdown') {
        api
          .fetchTextFile(previewItem.url)
          .then((txt) => renderSafeMarkdown(pvBox, txt))
          .catch((err) => {
            pvBox.innerHTML = `<div class="alert alert-err small">${escapeHtml(err.message)}</div>`;
          });
      } else if (previewItem.kind === 'image') {
        pvBox.innerHTML = `<img src="${escapeHtml(url)}" alt="${escapeHtml(previewItem.title)}" style="border-radius:8px" />`;
      } else if (previewItem.kind === 'pdf') {
        pvBox.innerHTML = `<object data="${escapeHtml(url)}" type="application/pdf" style="width:100%;height:55dvh;border:1px solid var(--border);border-radius:8px"><a class="btn btn-sm btn-primary" href="${escapeHtml(url)}" target="_blank" rel="noopener">Mở PDF</a></object>`;
      } else {
        pvBox.innerHTML = `<a class="btn btn-sm btn-primary" href="${escapeHtml(url)}" target="_blank" rel="noopener">${icon('download')} Tải tệp</a>`;
      }
      return;
    }

    bodyEl.innerHTML = `<div class="small muted">Đang tải tài liệu 3 tầng...</div>`;
    await ensureLibraryLoaded();
    const list = libraryItems || [];
    if (list.length === 0) {
      bodyEl.innerHTML = `<div class="small muted">Chưa có tài liệu cho bài học này.</div>`;
      return;
    }

    const groups = [
      { key: 'lesson', label: 'Tài liệu bài học', items: list.filter((r) => r.scope === 'lesson') },
      { key: 'subject', label: 'Thư viện môn học', items: list.filter((r) => r.scope === 'subject') },
      { key: 'global', label: 'Thư viện dùng chung', items: list.filter((r) => r.scope === 'global') },
    ].filter((g) => g.items.length > 0);

    bodyEl.innerHTML = `
      <div class="stack-sm">
        ${groups
          .map(
            (g) => `
            <div class="ref-group">
              <div class="ref-group-title">${escapeHtml(g.label)} (${g.items.length})</div>
              ${g.items
                .map(
                  (r) => `
                  <button class="ref-file-row" data-res-id="${r.id}" type="button">
                    ${icon(r.kind === 'image' ? 'image' : 'file')}
                    <span class="ref-file-name">${escapeHtml(r.title)}</span>
                    <span class="chip">${escapeHtml(r.kind)}</span>
                  </button>
                `
                )
                .join('')}
            </div>
          `
          )
          .join('')}
      </div>
    `;

    bodyEl.querySelectorAll('.ref-file-row').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = Number(btn.dataset.resId);
        previewItem = list.find((r) => r.id === id) || null;
        renderBody();
      });
    });
  }

  // Tab switching
  paneEl.querySelectorAll('.ref-tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.tab = btn.dataset.tab;
      if (state.snap === 'collapsed') {
        state.snap = 'third';
      }
      previewItem = null;
      savePref(storageKey, state);
      applyLayout();
      renderBody();
    });
  });

  // Quick snap chips
  paneEl.querySelectorAll('.ref-chip-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.snap = btn.dataset.snap;
      state.snapManual = true;
      savePref(storageKey, state);
      applyLayout();
    });
  });

  // Dock toggle Left / Top
  dockBtn.addEventListener('click', () => {
    state.dock = state.dock === 'left' ? 'top' : 'left';
    state.dockManual = true;
    if (state.snap === 'collapsed') state.snap = 'third';
    savePref(storageKey, state);
    applyLayout();
  });

  function onViewportResize() {
    if (state.dockManual) return;
    const nextDock = defaultDockForViewport(window.innerWidth, window.innerHeight);
    let changed = false;
    if (nextDock !== state.dock) {
      state.dock = nextDock;
      changed = true;
      if (defaultCollapsedOnPortrait && !state.snapManual) {
        state.snap = nextDock === 'top' ? 'collapsed' : 'third';
      }
    }
    if (changed) applyLayout();
  }
  window.addEventListener('resize', onViewportResize);

  // Pointer Events drag resizing (mouse + touch + pen)
  let dragging = false;
  let lastPct = getSnapPct(state.snap);

  function computePctFromPointer(ev) {
    const rect = shellEl.getBoundingClientRect();
    if (state.dock === 'left') {
      if (rect.width <= 0) return 33;
      return Math.max(0, Math.min(92, ((ev.clientX - rect.left) / rect.width) * 100));
    }
    const maxH = Math.max(300, window.innerHeight - 100);
    return Math.max(0, Math.min(92, ((ev.clientY - rect.top) / maxH) * 100));
  }

  function onPointerDown(ev) {
    ev.preventDefault();
    dragging = true;
    dividerEl.setPointerCapture?.(ev.pointerId);
    shellEl.classList.add('is-dragging');
    lastPct = computePctFromPointer(ev);
    applyLayout(lastPct);
  }

  function onPointerMove(ev) {
    if (!dragging) return;
    ev.preventDefault();
    lastPct = computePctFromPointer(ev);
    applyLayout(lastPct);
  }

  function onPointerUp(ev) {
    if (!dragging) return;
    dragging = false;
    dividerEl.releasePointerCapture?.(ev.pointerId);
    shellEl.classList.remove('is-dragging');
    const snapped = nearestSnapPoint(lastPct);
    state.snap = snapped.id;
    savePref(storageKey, state);
    applyLayout();
  }

  dividerEl.addEventListener('pointerdown', onPointerDown);
  dividerEl.addEventListener('pointermove', onPointerMove);
  dividerEl.addEventListener('pointerup', onPointerUp);
  dividerEl.addEventListener('pointercancel', onPointerUp);

  // Keyboard resizing on separator
  dividerEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      state.snap = nextSnapCycle(state.snap).id;
      savePref(storageKey, state);
      applyLayout();
    } else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      e.preventDefault();
      const idx = SNAP_POINTS.findIndex((s) => s.id === state.snap);
      state.snap = SNAP_POINTS[Math.min(SNAP_POINTS.length - 1, idx + 1)].id;
      savePref(storageKey, state);
      applyLayout();
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      e.preventDefault();
      const idx = SNAP_POINTS.findIndex((s) => s.id === state.snap);
      state.snap = SNAP_POINTS[Math.max(0, idx - 1)].id;
      savePref(storageKey, state);
      applyLayout();
    }
  });

  applyLayout();
  renderBody();

  return {
    paneEl,
    mainSlot,
    setQuestionMd(md) {
      currentPromptMd = md || '';
      if (state.tab === 'prompt') renderBody();
    },
    destroy() {
      window.removeEventListener('resize', onViewportResize);
      dividerEl.removeEventListener('pointerdown', onPointerDown);
      dividerEl.removeEventListener('pointermove', onPointerMove);
      dividerEl.removeEventListener('pointerup', onPointerUp);
      dividerEl.removeEventListener('pointercancel', onPointerUp);
    },
  };
}
