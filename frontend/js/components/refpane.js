// Reusable adaptive Reference Pane (RefPane) for Attempt and Writeboard views

import { api, resolveRelUrl } from '../api.js';
import { icon } from '../icons.js';
import { escapeHtml, renderSafeMarkdown } from '../md.js';
import { mountDocViewer, mountPdfViewer } from './docviewer.js';
import { openTocModal } from './toc-modal.js';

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
const activeRefPanes = [];

function onRefPaneShortcut(e) {
  if (!(e.ctrlKey || e.metaKey) || !(e.key === '\\' || e.code === 'Backslash') || document.querySelector('.modal-backdrop')) return;
  const pane = [...activeRefPanes].reverse().find((entry) => !entry.destroyed);
  if (!pane) return;
  e.preventDefault();
  pane.toggle();
}

if (typeof window !== 'undefined') window.addEventListener('keydown', onRefPaneShortcut);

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
  let libraryPromise = null;
  let dynamicTabs = [];
  let activeDocViewer = null;
  let renderToken = 0;
  let restoredSession = false;
  let destroyed = false;
  let lastOpenSnap = state.snap === 'collapsed' ? 'third' : state.snap;
  const scrollPositions = new Map();
  const markdownCache = new Map();
  const tocCache = new Map();
  const tabsSessionKey = `lms_refdocs_${lesson.lesson_key || ''}`;
  let savedSession = { ids: [], active: '' };
  try { savedSession = { ...savedSession, ...JSON.parse(window.sessionStorage.getItem(tabsSessionKey) || '{}') }; }
  catch (_err) { /* ignore blocked storage */ }
  if (typeof savedSession.active === 'string' && savedSession.active.startsWith('resource:')) state.tab = savedSession.active;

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
  const tabsEl = shellEl.querySelector('.ref-pane-tabs');
  const bodyEl = shellEl.querySelector('#ref-pane-body');
  const dividerEl = shellEl.querySelector('#ref-divider');
  const dockBtn = shellEl.querySelector('#ref-dock-toggle');
  const mainSlot = shellEl.querySelector('#ref-main-slot');

  function saveTabSession() {
    try { window.sessionStorage.setItem(tabsSessionKey, JSON.stringify({ ids: dynamicTabs.map((tab) => tab.id), active: state.tab })); }
    catch (_err) { /* ignore blocked storage */ }
  }

  function renderTabHeaders() {
    tabsEl.querySelectorAll('.ref-pane-tab-wrap').forEach((el) => el.remove());
    dynamicTabs.forEach((tab) => {
      const wrapper = document.createElement('span');
      wrapper.className = 'ref-pane-tab-wrap';
      const label = Array.from(tab.title || 'Tài liệu').slice(0, 18).join('') + (Array.from(tab.title || '').length > 18 ? '…' : '');
      wrapper.innerHTML = `<button class="ref-tab-btn" role="tab" data-tab="resource:${tab.id}" type="button" title="${escapeHtml(tab.title)}">${escapeHtml(label)}</button><button class="ref-tab-close" data-close-resource="${tab.id}" type="button" aria-label="Đóng ${escapeHtml(tab.title)}" title="Đóng tab">×</button>`;
      tabsEl.append(wrapper);
    });
    applyLayout();
  }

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
      b.setAttribute('aria-selected', b.dataset.tab === state.tab ? 'true' : 'false');
    });
    paneEl.querySelectorAll('.ref-chip-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.snap === state.snap);
    });
  }

  function restoreDynamicTabs() {
    if (restoredSession) return;
    restoredSession = true;
    const ids = Array.isArray(savedSession.ids) ? savedSession.ids.slice(-6).map(String) : [];
    dynamicTabs = ids.map((id) => libraryItems.find((item) => String(item.id) === id)).filter(Boolean);
    if (state.tab.startsWith('resource:') && !dynamicTabs.some((item) => `resource:${item.id}` === state.tab)) {
      state.tab = 'materials';
      savePref(storageKey, state);
    }
    renderTabHeaders();
  }

  async function ensureLibraryLoaded() {
    if (libraryItems !== null) return;
    if (!libraryPromise) {
      libraryPromise = (async () => {
        try {
          const data = await api.library({ lesson_key: lesson.lesson_key, with_parents: true });
          libraryItems = data.resources || [];
        } catch (_err) {
          libraryItems = (lesson.resources || []).map((r) => ({ ...r }));
        }
        restoreDynamicTabs();
      })();
    }
    await libraryPromise;
  }

  function saveCurrentScroll() {
    if (state.tab) scrollPositions.set(state.tab, bodyEl.scrollTop);
  }

  function mountMarkdown(title, markdown, url = '', { customToc = null, onManageToc = null } = {}) {
    bodyEl.innerHTML = '<div class="ref-doc-viewer-mount"></div>';
    activeDocViewer = mountDocViewer(bodyEl.querySelector('.ref-doc-viewer-mount'), {
      markdown,
      title,
      url,
      scrollContainer: bodyEl,
      customToc,
      onManageToc,
    });
  }

  function mountPlainText(title, plainText, url = '', { customToc = null, onManageToc = null } = {}) {
    bodyEl.innerHTML = '<div class="ref-doc-viewer-mount"></div>';
    activeDocViewer = mountDocViewer(bodyEl.querySelector('.ref-doc-viewer-mount'), {
      plainText,
      title,
      url,
      scrollContainer: bodyEl,
      customToc,
      onManageToc,
    });
  }

  async function fetchResourceTocCached(resource) {
    const key = String(resource.id);
    if (tocCache.has(key)) return tocCache.get(key);
    if (!resource.has_toc) return null;
    try {
      const resp = await api.getResourceToc(resource.id);
      const toc = resp?.toc || null;
      tocCache.set(key, toc);
      return toc;
    } catch (_err) {
      return null;
    }
  }

  function makeResourceTocManager(resource) {
    return (applyToViewer) => {
      const key = String(resource.id);
      const currentToc = tocCache.get(key) || null;
      const sidecarHint = resource.rel_path.toLowerCase().endsWith('/lecture.md')
        ? resource.rel_path.replace(/lecture\.md$/i, 'lecture.toc.json')
        : `${resource.rel_path}.toc.json`;
      openTocModal({
        targetKind: resource.kind,
        targetTitle: resource.title,
        sidecarHint,
        initialToc: currentToc,
        onSave: async (payload) => {
          const saved = await api.putResourceToc(resource.id, payload);
          tocCache.set(key, saved.toc || null);
          resource.has_toc = true;
          resource.toc_items_count = saved.toc_items_count || 0;
          applyToViewer?.(saved.toc || null);
          return saved;
        },
        onDelete: currentToc
          ? async () => {
              await api.deleteResourceToc(resource.id);
              tocCache.set(key, null);
              resource.has_toc = false;
              resource.toc_items_count = 0;
              applyToViewer?.(null);
            }
          : null,
      });
    };
  }

  function makeLectureTocManager() {
    return (applyToViewer) => {
      const sidecarHint = lesson.lecture_toc_rel_path || 'lecture.toc.json';
      openTocModal({
        targetKind: 'lecture',
        targetTitle: `Bài giảng · ${lesson.title || lesson.code}`,
        sidecarHint,
        initialToc: lesson.lecture_toc || null,
        onSave: async (payload) => {
          const saved = await api.putLectureToc(lesson.subject_id, lesson.code, payload);
          lesson.lecture_toc = saved.toc || null;
          lesson.lecture_toc_rel_path = saved.toc_rel_path || null;
          applyToViewer?.(lesson.lecture_toc);
          return saved;
        },
        onDelete: lesson.lecture_toc
          ? async () => {
              await api.deleteLectureToc(lesson.subject_id, lesson.code);
              lesson.lecture_toc = null;
              lesson.lecture_toc_rel_path = null;
              applyToViewer?.(null);
            }
          : null,
      });
    };
  }

  async function renderResource(resource, token) {
    const url = resolveRelUrl(resource.url);
    const isTxt = String(resource.rel_path || '').toLowerCase().endsWith('.txt');

    if (resource.kind === 'markdown' || isTxt) {
      bodyEl.innerHTML = '<div class="small muted">Đang tải tài liệu...</div>';
      try {
        const [text, customToc] = await Promise.all([
          markdownCache.has(String(resource.id))
            ? Promise.resolve(markdownCache.get(String(resource.id)))
            : api.fetchTextFile(resource.url).then((t) => {
                markdownCache.set(String(resource.id), t);
                return t;
              }),
          fetchResourceTocCached(resource),
        ]);
        if (token !== renderToken || destroyed) return;
        const onManageToc = makeResourceTocManager(resource);
        if (isTxt) mountPlainText(resource.title, text, resource.url, { customToc, onManageToc });
        else mountMarkdown(resource.title, text, resource.url, { customToc, onManageToc });
      } catch (err) {
        if (token === renderToken) bodyEl.innerHTML = `<div class="alert alert-err small">${escapeHtml(err.message)}</div>`;
      }
      return;
    }

    if (resource.kind === 'pdf') {
      bodyEl.innerHTML = '<div class="small muted">Đang tải tài liệu PDF...</div>';
      const customToc = await fetchResourceTocCached(resource);
      if (token !== renderToken || destroyed) return;
      bodyEl.innerHTML = '<div class="ref-doc-viewer-mount"></div>';
      activeDocViewer = mountPdfViewer(bodyEl.querySelector('.ref-doc-viewer-mount'), {
        url: resource.url,
        title: resource.title,
        customToc,
        height: '66dvh',
        onManageToc: makeResourceTocManager(resource),
      });
      return;
    }

    bodyEl.innerHTML = `
      <div class="stack-sm ref-resource-view">
        <div class="row-between"><strong>${escapeHtml(resource.title)}</strong><a class="btn btn-sm" href="${escapeHtml(url)}" target="_blank" rel="noopener">${icon('external')} Mở tab mới</a></div>
        ${resource.kind === 'image'
          ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener"><img src="${escapeHtml(url)}" alt="${escapeHtml(resource.title)}" /></a>`
          : `<a class="btn btn-sm btn-primary" href="${escapeHtml(url)}" target="_blank" rel="noopener">${icon('download')} Tải tệp</a>`}
      </div>`;
  }

  async function renderBody() {
    const token = ++renderToken;
    activeDocViewer?.destroy();
    activeDocViewer = null;
    if (state.tab === 'prompt') {
      bodyEl.innerHTML = '<div class="md-body" id="ref-md-target"></div>';
      renderSafeMarkdown(bodyEl.querySelector('#ref-md-target'), currentPromptMd || '_Chưa có đề bài._');
      return;
    }
    if (state.tab === 'lecture') {
      if (lesson.lecture_md) {
        mountMarkdown('Bài giảng', lesson.lecture_md, '', {
          customToc: lesson.lecture_toc || null,
          onManageToc: lesson.subject_id && lesson.code ? makeLectureTocManager() : null,
        });
      } else {
        bodyEl.innerHTML = '<div class="small muted">Bài này chưa có tệp <code>lecture.md</code>.</div>';
      }
      return;
    }
    if (state.tab.startsWith('resource:')) {
      await ensureLibraryLoaded();
      if (token !== renderToken || destroyed) return;
      const id = state.tab.slice('resource:'.length);
      const resource = dynamicTabs.find((item) => String(item.id) === id) || libraryItems.find((item) => String(item.id) === id);
      if (resource) { await renderResource(resource, token); return; }
      state.tab = 'materials';
      savePref(storageKey, state);
    }
    bodyEl.innerHTML = '<div class="small muted">Đang tải tài liệu 3 tầng...</div>';
    await ensureLibraryLoaded();
    if (token !== renderToken || destroyed) return;
    const list = libraryItems || [];
    if (list.length === 0) {
      bodyEl.innerHTML = '<div class="small muted">Chưa có tài liệu cho bài học này.</div>';
      return;
    }
    const groups = [
      { label: 'Tài liệu bài học', items: list.filter((r) => r.scope === 'lesson') },
      { label: 'Thư viện môn học', items: list.filter((r) => r.scope === 'subject') },
      { label: 'Thư viện dùng chung', items: list.filter((r) => r.scope === 'global') },
    ].filter((group) => group.items.length > 0);
    bodyEl.innerHTML = `<div class="stack-sm">${groups.map((group) => `
      <div class="ref-group"><div class="ref-group-title">${escapeHtml(group.label)} (${group.items.length})</div>
        ${group.items.map((r) => `<button class="ref-file-row" data-res-id="${escapeHtml(r.id)}" type="button">${icon(r.kind === 'image' ? 'image' : 'file')}<span class="ref-file-name">${escapeHtml(r.title)}</span>${r.has_toc ? '<span class="chip chip-accent">Mục lục</span>' : ''}<span class="chip">${escapeHtml(r.kind)}</span></button>`).join('')}
      </div>`).join('')}</div>`;
    bodyEl.querySelectorAll('.ref-file-row').forEach((btn) => btn.addEventListener('click', () => {
      const resource = list.find((item) => String(item.id) === btn.dataset.resId);
      if (resource) openResource(resource);
    }));
  }

  async function activateTab(tab) {
    saveCurrentScroll();
    state.tab = tab;
    if (state.snap === 'collapsed') state.snap = lastOpenSnap || 'third';
    savePref(storageKey, state);
    saveTabSession();
    applyLayout();
    await renderBody();
    requestAnimationFrame(() => { if (!destroyed && state.tab === tab) bodyEl.scrollTop = scrollPositions.get(tab) || 0; });
  }

  function openResource(resource) {
    saveCurrentScroll();
    const existing = dynamicTabs.find((item) => String(item.id) === String(resource.id));
    if (!existing) {
      dynamicTabs.push(resource);
      if (dynamicTabs.length > 6) {
        const removeIndex = dynamicTabs.findIndex((item) => `resource:${item.id}` !== state.tab);
        const [removed] = dynamicTabs.splice(removeIndex < 0 ? 0 : removeIndex, 1);
        scrollPositions.delete(`resource:${removed.id}`);
      }
    }
    renderTabHeaders();
    void activateTab(`resource:${resource.id}`);
  }

  function closeResource(id) {
    saveCurrentScroll();
    dynamicTabs = dynamicTabs.filter((item) => String(item.id) !== String(id));
    scrollPositions.delete(`resource:${id}`);
    if (state.tab === `resource:${id}`) state.tab = 'materials';
    saveTabSession();
    savePref(storageKey, state);
    renderTabHeaders();
    if (state.tab === 'materials') void renderBody();
  }

  function onTabClick(e) {
    const closeBtn = e.target.closest('[data-close-resource]');
    if (closeBtn) { e.preventDefault(); e.stopPropagation(); closeResource(closeBtn.dataset.closeResource); return; }
    const tab = e.target.closest('.ref-tab-btn[data-tab]');
    if (tab && tabsEl.contains(tab)) void activateTab(tab.dataset.tab);
  }
  tabsEl.addEventListener('click', onTabClick);

  // Quick snap chips
  paneEl.querySelectorAll('.ref-chip-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.dataset.snap === 'collapsed' && state.snap !== 'collapsed') lastOpenSnap = state.snap;
      else if (btn.dataset.snap !== 'collapsed') lastOpenSnap = btn.dataset.snap;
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
    if (state.snap !== 'collapsed') lastOpenSnap = state.snap;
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
    if (state.snap !== 'collapsed') lastOpenSnap = state.snap;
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
      if (state.snap !== 'collapsed') lastOpenSnap = state.snap;
      savePref(storageKey, state);
      applyLayout();
    } else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      e.preventDefault();
      const idx = SNAP_POINTS.findIndex((s) => s.id === state.snap);
      state.snap = SNAP_POINTS[Math.min(SNAP_POINTS.length - 1, idx + 1)].id;
      if (state.snap !== 'collapsed') lastOpenSnap = state.snap;
      savePref(storageKey, state);
      applyLayout();
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      e.preventDefault();
      const idx = SNAP_POINTS.findIndex((s) => s.id === state.snap);
      state.snap = SNAP_POINTS[Math.max(0, idx - 1)].id;
      if (state.snap !== 'collapsed') lastOpenSnap = state.snap;
      savePref(storageKey, state);
      applyLayout();
    }
  });

  applyLayout();
  renderBody();

  const controller = {
    paneEl,
    mainSlot,
    toggle() {
      if (state.snap === 'collapsed') state.snap = SNAP_POINTS.some((point) => point.id === lastOpenSnap) ? lastOpenSnap : 'third';
      else { lastOpenSnap = state.snap; state.snap = 'collapsed'; }
      state.snapManual = true;
      savePref(storageKey, state);
      applyLayout();
    },
    setQuestionMd(md) {
      currentPromptMd = md || '';
      if (state.tab === 'prompt') renderBody();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      renderToken += 1;
      activeDocViewer?.destroy();
      activeDocViewer = null;
      window.removeEventListener('resize', onViewportResize);
      dividerEl.removeEventListener('pointerdown', onPointerDown);
      dividerEl.removeEventListener('pointermove', onPointerMove);
      dividerEl.removeEventListener('pointerup', onPointerUp);
      dividerEl.removeEventListener('pointercancel', onPointerUp);
      tabsEl.removeEventListener('click', onTabClick);
      const index = activeRefPanes.indexOf(controller);
      if (index >= 0) activeRefPanes.splice(index, 1);
    },
  };
  activeRefPanes.push(controller);
  return controller;
}
