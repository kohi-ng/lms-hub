import { api } from '../api.js';
import { icon } from '../icons.js';
import { isZen, toggleZen } from '../components/zen.js';
import { createDockController } from './dock.js';
import { escapeHtml } from '../md.js';
import { formatDateTime, showToast } from '../state.js';
import { WriteboardCanvas, exportPagePng, renderPageThumb } from './canvas.js';
import {
  BG_PATTERNS,
  HistoryStack,
  MAX_PAGES,
  PAGE_FORMATS,
  cloneJson,
  countDocItems,
  createEmptyPage,
  defaultPageMeta,
  getPageSpec,
  normalizeDoc,
} from './model.js';
import { BoardSyncManager, makeDraftKey, readLocalDraft } from './store.js';
import { createWriteboardToolbar } from './toolbar.js';

export { renderPageThumb, exportPagePng };

const PEN_ONLY_KEY = 'lms_wb_pen_only_v1';
const SMOOTH_KEY = 'lms_wb_smooth_v1';
const DOCK_TOOL_ICONS = {
  select: 'cursor', pen: 'pen', highlighter: 'highlighter', eraser: 'eraser',
  line: 'line', arrow: 'arrow', rect: 'rect', ellipse: 'ellipse', text: 'type',
  ruler: 'ruler', protractor: 'protractor',
};

const STATUS_META = {
  synced: { text: 'Đã đồng bộ', cls: 'chip-ok' },
  syncing: { text: 'Đang đồng bộ...', cls: 'chip-accent' },
  local: { text: 'Đã lưu trên máy', cls: 'chip-warn' },
  offline: { text: 'Ngoại tuyến', cls: 'chip-warn' },
  conflict: { text: 'Xung đột', cls: 'chip-err' },
};

function readPref(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    return JSON.parse(raw);
  } catch (_err) {
    return fallback;
  }
}

function writePref(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (_err) {
    // ignore
  }
}

function pageFormatKey(doc) {
  const spec = getPageSpec(doc);
  if (!spec.locked) return 'free';
  return spec.orientation === 'landscape' ? 'a5_landscape' : 'a5_portrait';
}

function formatHm(iso) {
  if (!iso) return '--:--';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '--:--';
  return d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
}

function buildBoardImagesFormData(blobs, rev) {
  const form = new FormData();
  form.append('rev', String(rev));
  form.append('page_count', String(blobs.length));
  blobs.forEach((blob, idx) => {
    form.append(`page_${idx + 1}`, blob, `page_${idx + 1}.png`);
  });
  return form;
}

export function mountBoardTab(el, ctx) {
  const summary = ctx.boardSummary || ctx.answer?.board || null;
  let cancelled = false;

  function renderCard({ doc = null, pagesCount = 0, itemsCount = 0, updatedAt = null, rev = 0, imagesRev = 0 } = {}) {
    if (cancelled) return;
    const hasContent = itemsCount > 0 || (doc && countDocItems(doc) > 0);
    const thumbUrl = doc && hasContent ? renderPageThumb(doc, 0, 260) : '';
    const stale = hasContent && rev > imagesRev;

    el.innerHTML = `
      <div class="wb-tab-card">
        <div class="wb-tab-preview ${thumbUrl ? '' : 'is-empty'}">
          ${
            thumbUrl
              ? `<img src="${thumbUrl}" alt="Hình thu nhỏ trang 1 bảng viết" />`
              : `<div class="wb-tab-placeholder">
                  ${icon('pen')}
                  <span>Chưa có nét vẽ trên bảng viết</span>
                </div>`
          }
        </div>
        <div class="wb-tab-info stack-sm">
          <div class="row-wrap">
            <strong>Bảng viết tay (khổ A5)</strong>
            ${hasContent ? `<span class="chip chip-ok">${pagesCount || 1} trang · ${itemsCount} đối tượng</span>` : '<span class="chip">Trống</span>'}
            ${stale ? '<span class="chip chip-warn">Chưa xuất ảnh mới nhất</span>' : ''}
          </div>
          <div class="small muted">
            ${
              updatedAt
                ? `Cập nhật gần nhất: ${escapeHtml(formatDateTime(updatedAt))}`
                : 'Tự động lưu cục bộ và đồng bộ lên máy chủ theo từng nét vẽ. Khi nộp bài sẽ tự xuất ảnh A5 2x cho Gemini.'
            }
          </div>
          <div class="row-wrap">
            <button class="btn btn-primary" type="button" data-action="open-board">
              ${icon('pen')} ${hasContent ? 'Mở bảng viết tiếp tục' : 'Mở bảng viết'}
            </button>
          </div>
        </div>
      </div>
    `;

    el.querySelector('[data-action="open-board"]')?.addEventListener('click', () => {
      openBoard({
        ...ctx,
        onChange: (boardMeta, newBoardAttachments) => {
          ctx.onChange?.(boardMeta, newBoardAttachments);
          refreshFromLocalAndServer(boardMeta);
        },
      });
    });
  }

  async function refreshFromLocalAndServer(latestMeta = summary) {
    const meta = latestMeta || {};
    const key = makeDraftKey(ctx.attemptId, ctx.qid);
    const local = await readLocalDraft(key).catch(() => null);
    if (cancelled) return;
    if (local && local.doc && countDocItems(local.doc) > 0) {
      const norm = normalizeDoc(local.doc);
      renderCard({
        doc: norm,
        pagesCount: norm.pages.length,
        itemsCount: countDocItems(norm),
        updatedAt: local.saved_at || meta.updated_at,
        rev: Math.max(Number(local.base_rev || 0), Number(meta.rev || 0)),
        imagesRev: Number(meta.images_rev || 0),
      });
    } else {
      renderCard({
        pagesCount: meta.pages ?? meta.pages_count ?? 0,
        itemsCount: meta.items_count || 0,
        updatedAt: meta.updated_at || null,
        rev: meta.rev || 0,
        imagesRev: meta.images_rev || 0,
      });
    }

    if (meta.exists || Number(meta.rev || 0) > 0) {
      try {
        const srv = await api.getBoard(ctx.attemptId, ctx.qid);
        if (cancelled) return;
        if (srv?.exists && srv.doc) {
          const useLocal = local && local.dirty && Number(local.base_rev || 0) >= Number(srv.rev || 0);
          const chosen = normalizeDoc(useLocal ? local.doc : srv.doc);
          renderCard({
            doc: chosen,
            pagesCount: chosen.pages.length,
            itemsCount: countDocItems(chosen),
            updatedAt: useLocal ? local.saved_at : srv.updated_at,
            rev: Number(srv.rev || 0),
            imagesRev: Number(srv.images_rev || 0),
          });
        }
      } catch (_err) {
        // Offline or network error: keep local preview
      }
    }
  }

  renderCard({
    pagesCount: summary?.pages ?? summary?.pages_count ?? 0,
    itemsCount: summary?.items_count || 0,
    updatedAt: summary?.updated_at || null,
    rev: summary?.rev || 0,
    imagesRev: summary?.images_rev || 0,
  });

  refreshFromLocalAndServer(summary);

  return {
    destroy() {
      cancelled = true;
    },
  };
}

export async function exportStaleBoards(attemptId, answers = [], onProgress = () => {}) {
  const targets = (answers || []).filter(
    (a) =>
      a.type !== 'mcq' &&
      a.board &&
      Number(a.board.items_count || 0) > 0 &&
      Number(a.board.images_rev || 0) < Number(a.board.rev || 0)
  );
  if (!targets.length) return { exported: 0, errors: [] };

  let exported = 0;
  const errors = [];
  for (let i = 0; i < targets.length; i++) {
    const a = targets[i];
    onProgress(i + 1, targets.length, a.qid);
    try {
      const srv = await api.getBoard(attemptId, a.qid);
      if (!srv?.exists || !srv.doc) continue;
      const doc = normalizeDoc(srv.doc);
      const blobs = [];
      for (let p = 0; p < doc.pages.length; p++) {
        blobs.push(await exportPagePng(doc, p, { scale: 2 }));
      }
      const form = buildBoardImagesFormData(blobs, srv.rev);
      const uploaded = await api.uploadBoardImages(attemptId, a.qid, form);
      if (a.board) a.board.images_rev = Number(uploaded.images_rev ?? srv.rev);
      exported += 1;
    } catch (err) {
      errors.push({ qid: a.qid, message: err?.message || 'Lỗi xuất ảnh bảng viết.' });
    }
  }
  return { exported, errors };
}

export async function openBoard(ctx) {
  const existing = document.querySelector('.wb-overlay');
  if (existing) existing.remove();

  const overlay = document.createElement('div');
  overlay.className = 'wb-overlay';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', `Bảng viết câu ${ctx.qid}`);

  overlay.innerHTML = `
    <header class="wb-header">
      <div class="wb-header-left">
        <span class="chip chip-accent">${escapeHtml(ctx.qid)}</span>
        <span class="chip wb-sync-chip" data-role="sync-chip">Đang tải...</span>
      </div>
      <div class="wb-header-right">
        <div class="wb-header-pages" role="group" aria-label="Điều hướng trang và thu phóng">
          <button class="btn btn-sm btn-ghost" type="button" data-page-command="prev" aria-label="Trang trước" title="Trang trước">${icon('chevronLeft')}</button>
          <span class="wb-header-page-count small muted" data-role="page-label">Trang 1/1</span>
          <button class="btn btn-sm btn-ghost" type="button" data-page-command="next" aria-label="Trang sau" title="Trang sau">${icon('chevronRight')}</button>
          <button class="btn btn-sm" type="button" data-zoom-command="fit" title="Vừa trang">Vừa</button>
          <button class="btn btn-sm" type="button" data-zoom-command="100" title="Thu phóng 100%">100%</button>
        </div>
        <button class="btn btn-sm wb-zen-btn" type="button" data-action="toggle-zen" aria-pressed="${isZen()}" title="Bật/tắt chế độ Zen (Alt+Z)">${icon('maximize')} <span>Zen</span></button>
        <button class="btn btn-sm" type="button" data-action="export-png">${icon('image')} Xuất ảnh</button>
        <button class="btn btn-sm btn-primary" type="button" data-action="close-board">${icon('x')} Đóng</button>
      </div>
    </header>
    <div class="wb-conflict-bar" data-role="conflict-bar" hidden>
      <span class="small" data-role="conflict-text"></span>
      <div class="row-wrap">
        <button class="btn btn-sm" type="button" data-action="restore-backup">Khôi phục bản trên máy này</button>
        <button class="btn btn-sm btn-ghost" type="button" data-action="dismiss-conflict">Bỏ qua</button>
      </div>
    </div>
    <div class="wb-body" data-role="wb-body"></div>
    <footer class="wb-footer" data-role="toolbar-host"></footer>
  `;

  document.body.appendChild(overlay);
  const prevOverflow = document.body.style.overflow;
  document.body.style.overflow = 'hidden';

  const pageLabelEl = overlay.querySelector('[data-role="page-label"]');
  const syncChipEl = overlay.querySelector('[data-role="sync-chip"]');
  const conflictBarEl = overlay.querySelector('[data-role="conflict-bar"]');
  const conflictTextEl = overlay.querySelector('[data-role="conflict-text"]');
  const exportBtn = overlay.querySelector('[data-action="export-png"]');
  const zenBtn = overlay.querySelector('[data-action="toggle-zen"]');
  const closeBtn = overlay.querySelector('[data-action="close-board"]');
  const wbBodyEl = overlay.querySelector('[data-role="wb-body"]');
  const toolbarHostEl = overlay.querySelector('[data-role="toolbar-host"]');
  const headerPrevPageBtn = overlay.querySelector('[data-page-command="prev"]');
  const headerNextPageBtn = overlay.querySelector('[data-page-command="next"]');

  // Mount reusable RefPane with default tab "Đề bài" (collapsed by default on portrait phone)
  let refPane = null;
  let stageParentEl = wbBodyEl;
  if (typeof ctx.refPaneFactory === 'function') {
    refPane = ctx.refPaneFactory(wbBodyEl, {
      lesson: ctx.lesson,
      questionMd: ctx.question?.prompt_md || '',
      includePromptTab: true,
      defaultCollapsedOnPortrait: true,
      storageKey: 'lms_wb_refpane_v1',
    });
    stageParentEl = refPane.mainSlot;
  }

  const mainPaneEl = document.createElement('div');
  mainPaneEl.className = 'wb-main-pane';
  mainPaneEl.innerHTML = `
    <div class="wb-stage-host" data-role="stage-host"></div>
    <div class="wb-page-dots" data-role="page-dots" hidden></div>
  `;
  stageParentEl.appendChild(mainPaneEl);
  mainPaneEl.append(toolbarHostEl);
  const stageHostEl = mainPaneEl.querySelector('[data-role="stage-host"]');
  const pageDotsEl = mainPaneEl.querySelector('[data-role="page-dots"]');

  const fallbackMeta = {
    lesson_key: ctx.lesson?.lesson_key || `${ctx.lesson?.subject_id || ''}:${ctx.lesson?.lesson_code || ''}`,
    question_id: ctx.qid,
    page: defaultPageMeta('a5_portrait'),
  };

  let canvas = null;
  let toolbar = null;
  let dockController = null;
  const history = new HistoryStack();
  let closing = false;

  function updateSyncChip(status) {
    const meta = STATUS_META[status] || STATUS_META.synced;
    syncChipEl.textContent = meta.text;
    syncChipEl.className = `chip wb-sync-chip ${meta.cls}`;
    syncChipEl.dataset.status = status;
  }

  function showConflictBanner(conflict) {
    if (!conflict) {
      conflictBarEl.hidden = true;
      return;
    }
    const restoreBtn = conflictBarEl.querySelector('[data-action="restore-backup"]');
    if (conflict.winner === 'server') {
      conflictTextEl.textContent = `Bản từ thiết bị khác mới hơn (lúc ${formatHm(conflict.serverUpdatedAt)}) đã được dùng.`;
      restoreBtn.textContent = 'Khôi phục bản trên máy này';
    } else {
      conflictTextEl.textContent = `Bản trên máy này mới hơn bản thiết bị khác (lúc ${formatHm(conflict.serverUpdatedAt)}).`;
      restoreBtn.textContent = 'Khôi phục bản thiết bị khác';
    }
    conflictBarEl.hidden = false;
  }

  const syncMgr = new BoardSyncManager({
    attemptId: ctx.attemptId,
    qid: ctx.qid,
    fallbackMeta,
    onStatus: (status) => updateSyncChip(status),
    onConflict: (conflict) => showConflictBanner(conflict),
    onRemoteDoc: (remoteDoc) => {
      history.clear();
      canvas?.setDoc(remoteDoc, { fit: false });
      syncUiFromDoc();
    },
  });
  syncMgr.attachWindowListeners();

  const loaded = await syncMgr.load();
  if (!loaded.idbAvailable) {
    showToast('Bộ nhớ cục bộ (IndexedDB) bị chặn; đang dự phòng bằng RAM và đồng bộ máy chủ.', 'warn');
  }

  canvas = new WriteboardCanvas(stageHostEl, {
    doc: loaded.doc,
    history,
    onMutate: () => {
      syncUiFromDoc();
      syncMgr.markChanged(canvas.doc, canvas.getViewState());
    },
    onSelectionChange: (item) => {
      if (item) {
        toolbar?.update({
          selectedKind: item.k,
          color: item.c || canvas.color,
          width: item.h ? Math.max(1, Math.round((item.w || 12) / 4)) : Math.round(item.w || canvas.width),
          alpha: item.a ?? canvas.alpha,
          fill: Boolean(item.f),
          bold: Boolean(item.b),
        });
      } else {
        toolbar?.update({
          selectedKind: null,
          color: canvas.color,
          width: canvas.width,
          alpha: canvas.alpha,
          fill: canvas.fill,
          bold: canvas.bold,
        });
      }
    },
    onViewChange: (view) => {
      syncMgr.saveViewOnly(view);
    },
  });

  // Restore device-local preferences & view state
  canvas.penOnly = Boolean(readPref(PEN_ONLY_KEY, false));
  canvas.smooth = Number(readPref(SMOOTH_KEY, 0.35));
  if (loaded.view) {
    if (loaded.view.tool) canvas.setTool(loaded.view.tool);
    if (loaded.view.color) canvas.color = loaded.view.color;
    if (Number.isFinite(Number(loaded.view.width))) canvas.width = Number(loaded.view.width);
    if (Number.isFinite(Number(loaded.view.alpha))) canvas.alpha = Number(loaded.view.alpha);
    canvas.applyViewState(loaded.view);
  } else {
    canvas.fitPage();
  }

  function syncUiFromDoc({ scrollTool = false } = {}) {
    const doc = canvas.doc;
    const page = canvas.getPage();
    const total = doc.pages.length;
    const cur = doc.current;
    pageLabelEl.textContent = `${cur + 1}/${total}`;
    headerPrevPageBtn.disabled = cur <= 0;
    headerNextPageBtn.disabled = cur >= total - 1;
    const currentToolBtn = toolbarHostEl.querySelector('[data-role="dock-current"]');
    if (currentToolBtn) {
      currentToolBtn.innerHTML = icon(DOCK_TOOL_ICONS[canvas.tool] || 'pen');
      currentToolBtn.setAttribute('aria-label', `Mở hộp công cụ. Công cụ hiện tại: ${canvas.tool}`);
      currentToolBtn.title = `Mở hộp công cụ: ${canvas.tool}`;
    }

    if (total > 1) {
      pageDotsEl.hidden = false;
      pageDotsEl.innerHTML = doc.pages
        .map(
          (_p, i) =>
            `<button class="wb-dot ${i === cur ? 'is-active' : ''}" type="button" data-goto-page="${i}" aria-label="Trang ${i + 1}"></button>`
        )
        .join('');
    } else {
      pageDotsEl.hidden = true;
    }

    toolbar?.update(
      {
        tool: canvas.tool,
        color: canvas.color,
        width: canvas.width,
        alpha: canvas.alpha,
        fill: canvas.fill,
        bold: canvas.bold,
        smooth: canvas.smooth,
        penOnly: canvas.penOnly,
        canUndo: history.canUndo(),
        canRedo: history.canRedo(),
        pageIndex: cur,
        pageCount: total,
        pageFormat: pageFormatKey(doc),
        bgColor: page.bg?.color || '#ffffff',
        bgPattern: page.bg?.pattern || 'grid',
        selectedKind: canvas.getSelectedItem()?.k || null,
      },
      { scrollTool }
    );
  }

  function goToPage(idx) {
    const next = Math.max(0, Math.min(canvas.doc.pages.length - 1, idx));
    if (next === canvas.doc.current) return;
    canvas.commitTextEditor();
    canvas.doc.current = next;
    canvas.selectedIdx = -1;
    canvas.invalidateStatic();
    syncUiFromDoc();
    syncMgr.markChanged(canvas.doc, canvas.getViewState());
  }

  toolbar = createWriteboardToolbar(toolbarHostEl, overlay, {
    onTool(t) {
      canvas.setTool(t);
      syncUiFromDoc();
      syncMgr.saveViewOnly(canvas.getViewState());
    },
    onColor(hex) {
      canvas.color = hex;
      canvas.restyleSelected({ c: hex });
      syncUiFromDoc();
      syncMgr.saveViewOnly(canvas.getViewState());
    },
    onWidth(w) {
      canvas.width = w;
      canvas.restyleSelected({ w });
      syncUiFromDoc();
      syncMgr.saveViewOnly(canvas.getViewState());
    },
    onAlpha(a) {
      canvas.alpha = a;
      canvas.restyleSelected({ a });
      syncUiFromDoc();
      syncMgr.saveViewOnly(canvas.getViewState());
    },
    onFill(f) {
      canvas.fill = f;
      canvas.restyleSelected({ f });
      syncUiFromDoc();
    },
    onBold(b) {
      canvas.bold = b;
      canvas.restyleSelected({ b });
      syncUiFromDoc();
    },
    onUndo() {
      const prev = history.undo(canvas.doc);
      if (!prev) return;
      canvas.setDoc(prev);
      syncUiFromDoc();
      syncMgr.markChanged(canvas.doc, canvas.getViewState());
    },
    onRedo() {
      const next = history.redo(canvas.doc);
      if (!next) return;
      canvas.setDoc(next);
      syncUiFromDoc();
      syncMgr.markChanged(canvas.doc, canvas.getViewState());
    },
    onGoPage: goToPage,
    onAddPage() {
      if (canvas.doc.pages.length >= MAX_PAGES) {
        showToast(`Tối đa ${MAX_PAGES} trang mỗi câu.`, 'warn');
        return;
      }
      history.push(canvas.doc);
      const curBg = canvas.getPage().bg;
      canvas.doc.pages.splice(canvas.doc.current + 1, 0, createEmptyPage(curBg));
      canvas.doc.current += 1;
      canvas.selectedIdx = -1;
      canvas.invalidateStatic();
      syncUiFromDoc();
      syncMgr.markChanged(canvas.doc, canvas.getViewState());
    },
    onDuplicatePage() {
      if (canvas.doc.pages.length >= MAX_PAGES) {
        showToast(`Tối đa ${MAX_PAGES} trang mỗi câu.`, 'warn');
        return;
      }
      history.push(canvas.doc);
      const copy = cloneJson(canvas.getPage());
      canvas.doc.pages.splice(canvas.doc.current + 1, 0, copy);
      canvas.doc.current += 1;
      canvas.selectedIdx = -1;
      canvas.invalidateStatic();
      syncUiFromDoc();
      syncMgr.markChanged(canvas.doc, canvas.getViewState());
    },
    onDeletePage() {
      if (canvas.doc.pages.length <= 1) return;
      if (!window.confirm(`Xóa trang ${canvas.doc.current + 1}/${canvas.doc.pages.length}?`)) return;
      history.push(canvas.doc);
      canvas.doc.pages.splice(canvas.doc.current, 1);
      canvas.doc.current = Math.max(0, Math.min(canvas.doc.current, canvas.doc.pages.length - 1));
      canvas.selectedIdx = -1;
      canvas.invalidateStatic();
      syncUiFromDoc();
      syncMgr.markChanged(canvas.doc, canvas.getViewState());
    },
    onPageFormat(fmtKey) {
      if (!PAGE_FORMATS[fmtKey]) return;
      if (pageFormatKey(canvas.doc) === fmtKey) return;
      if (countDocItems(canvas.doc) > 0) {
        const ok = window.confirm('Trang đã có nội dung. Đổi khổ trang có thể làm phần ngoài lề bị che khuất. Tiếp tục?');
        if (!ok) return;
      }
      history.push(canvas.doc);
      canvas.doc.meta = { ...(canvas.doc.meta || {}), page: defaultPageMeta(fmtKey) };
      canvas.fitPage();
      syncUiFromDoc();
      syncMgr.markChanged(canvas.doc, canvas.getViewState());
    },
    onBgColor(hex) {
      history.push(canvas.doc);
      canvas.getPage().bg.color = hex;
      canvas.invalidateStatic();
      syncUiFromDoc();
      syncMgr.markChanged(canvas.doc, canvas.getViewState());
    },
    onBgPattern(pattern) {
      history.push(canvas.doc);
      canvas.getPage().bg.pattern = pattern;
      canvas.invalidateStatic();
      syncUiFromDoc();
      syncMgr.markChanged(canvas.doc, canvas.getViewState());
    },
    onSmooth(val) {
      canvas.smooth = val;
      writePref(SMOOTH_KEY, val);
    },
    onPenOnly(enabled) {
      canvas.penOnly = enabled;
      writePref(PEN_ONLY_KEY, enabled);
      showToast(enabled ? 'Đã bật chế độ Chỉ bút.' : 'Đã tắt chế độ Chỉ bút.', 'info');
    },
    onFitPage() {
      canvas.fitPage();
    },
    onZoom100() {
      canvas.zoom100();
    },
  });

  toolbarHostEl.insertAdjacentHTML('afterbegin', `
    <button class="wb-dock-grip" type="button" aria-label="Kéo để đổi cạnh hộp công cụ; nhấp đúp để thu gọn" title="Kéo để đổi cạnh · Nhấp đúp để thu gọn">${icon('grip')}</button>
    <button class="wb-dock-current" data-role="dock-current" type="button" aria-label="Mở hộp công cụ">${icon('pen')}</button>
  `);
  const dockGripEl = toolbarHostEl.querySelector('.wb-dock-grip');
  const dockCurrentBtn = toolbarHostEl.querySelector('[data-role="dock-current"]');
  dockController = createDockController({ mainPane: mainPaneEl, dock: toolbarHostEl, grip: dockGripEl, canvas, toolbar });
  dockCurrentBtn.addEventListener('click', () => dockController.setCollapsed(false));

  headerPrevPageBtn.addEventListener('click', () => goToPage(canvas.doc.current - 1));
  headerNextPageBtn.addEventListener('click', () => goToPage(canvas.doc.current + 1));
  overlay.querySelector('[data-zoom-command="fit"]')?.addEventListener('click', () => canvas.fitPage());
  overlay.querySelector('[data-zoom-command="100"]')?.addEventListener('click', () => canvas.zoom100());

  const onStagePointerDown = () => toolbarHostEl.classList.add('is-pen-down');
  const onStagePointerUp = () => toolbarHostEl.classList.remove('is-pen-down');
  stageHostEl.addEventListener('pointerdown', onStagePointerDown, { passive: true });
  stageHostEl.addEventListener('pointerup', onStagePointerUp, { passive: true });
  stageHostEl.addEventListener('pointercancel', onStagePointerUp, { passive: true });

  syncUiFromDoc();

  pageDotsEl.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-goto-page]');
    if (!btn) return;
    goToPage(Number(btn.getAttribute('data-goto-page')));
  });

  // Conflict bar actions
  conflictBarEl.querySelector('[data-action="restore-backup"]')?.addEventListener('click', async () => {
    const restored = await syncMgr.restoreLatestBackup();
    if (restored) {
      conflictBarEl.hidden = true;
      showToast('Đã khôi phục bản lưu dự phòng.', 'ok');
    } else {
      showToast('Không tìm thấy bản dự phòng.', 'warn');
    }
  });
  conflictBarEl.querySelector('[data-action="dismiss-conflict"]')?.addEventListener('click', () => {
    conflictBarEl.hidden = true;
  });

  // Export PNG button (section 5.7)
  async function handleExportImages() {
    canvas.commitTextEditor();
    exportBtn.disabled = true;
    const origHtml = exportBtn.innerHTML;
    exportBtn.textContent = 'Đang xuất...';
    try {
      await syncMgr.flushLocal();
      if (syncMgr.dirty || syncMgr.baseRev === 0) {
        const res = await syncMgr.syncNow();
        if (!res.ok) {
          throw new Error('Cần đồng bộ bản nháp lên máy chủ trước khi xuất ảnh.');
        }
      }
      if (syncMgr.imagesRev === syncMgr.baseRev && syncMgr.imagesRev > 0) {
        showToast('Ảnh bảng viết đã ở phiên bản mới nhất.', 'ok');
        return;
      }
      const blobs = [];
      for (let i = 0; i < canvas.doc.pages.length; i++) {
        exportBtn.textContent = `Xuất ${i + 1}/${canvas.doc.pages.length}...`;
        blobs.push(await exportPagePng(canvas.doc, i, { scale: 2 }));
      }
      const form = buildBoardImagesFormData(blobs, syncMgr.baseRev);
      const uploaded = await api.uploadBoardImages(ctx.attemptId, ctx.qid, form);
      syncMgr.imagesRev = Number(uploaded.images_rev ?? syncMgr.baseRev);
      showToast(`Đã xuất ${blobs.length} ảnh bảng viết (2x PNG).`, 'ok');
      ctx.onChange?.(
        {
          exists: true,
          rev: syncMgr.baseRev,
          images_rev: syncMgr.imagesRev,
          pages: canvas.doc.pages.length,
          items_count: countDocItems(canvas.doc),
          updated_at: new Date().toISOString(),
        },
        uploaded.attachments || []
      );
    } catch (err) {
      showToast(`Xuất ảnh lỗi: ${err.message}`, 'err', 4500);
    } finally {
      exportBtn.disabled = false;
      exportBtn.innerHTML = origHtml;
    }
  }
  exportBtn.addEventListener('click', handleExportImages);

  // Desktop keyboard shortcuts (section 5.4)
  const TOOL_KEYS = {
    v: 'select',
    p: 'pen',
    h: 'highlighter',
    e: 'eraser',
    l: 'line',
    a: 'arrow',
    r: 'rect',
    o: 'ellipse',
    t: 'text',
    u: 'ruler',
    i: 'protractor',
  };

  function onKeyDown(e) {
    if (closing) return;
    if (e.key === 'Shift') canvas.shiftPressed = true;
    const tag = document.activeElement?.tagName;
    if (tag === 'TEXTAREA' || tag === 'INPUT') return;

    if (e.code === 'Space') {
      e.preventDefault();
      canvas.spacePressed = true;
      canvas._updateCursor();
      return;
    }

    if (e.ctrlKey || e.metaKey) {
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey) {
        e.preventDefault();
        const prev = history.undo(canvas.doc);
        if (prev) {
          canvas.setDoc(prev);
          syncUiFromDoc();
          syncMgr.markChanged(canvas.doc, canvas.getViewState());
        }
      } else if (k === 'y' || (k === 'z' && e.shiftKey)) {
        e.preventDefault();
        const next = history.redo(canvas.doc);
        if (next) {
          canvas.setDoc(next);
          syncUiFromDoc();
          syncMgr.markChanged(canvas.doc, canvas.getViewState());
        }
      } else if (k === '9') {
        e.preventDefault();
        canvas.zoom100();
      }
      return;
    }

    if (e.key === 'Escape') {
      if (toolbar.isPopoverOpen()) {
        toolbar.closePopover();
      } else if (canvas.selectedIdx >= 0) {
        canvas.selectedIdx = -1;
        canvas.renderLive();
        syncUiFromDoc();
      }
      return;
    }

    if (e.key === 'Delete' || e.key === 'Backspace') {
      if (canvas.deleteSelected()) {
        e.preventDefault();
        syncUiFromDoc();
      }
      return;
    }

    if (e.key === '?' || (e.shiftKey && e.key === '/')) {
      e.preventDefault();
      toolbar.toggleShortcuts();
      return;
    }

    if (e.key === '[') {
      e.preventDefault();
      canvas.width = Math.max(1, Math.round(canvas.width) - 1);
      canvas.restyleSelected({ w: canvas.width });
      syncUiFromDoc();
      return;
    }
    if (e.key === ']') {
      e.preventDefault();
      canvas.width = Math.min(36, Math.round(canvas.width) + 1);
      canvas.restyleSelected({ w: canvas.width });
      syncUiFromDoc();
      return;
    }

    const low = e.key.toLowerCase();
    if (low === 'g') {
      e.preventDefault();
      const ids = BG_PATTERNS.map((p) => p.id);
      const cur = canvas.getPage().bg.pattern || 'grid';
      const next = ids[(ids.indexOf(cur) + 1) % ids.length];
      history.push(canvas.doc);
      canvas.getPage().bg.pattern = next;
      canvas.invalidateStatic();
      syncUiFromDoc();
      syncMgr.markChanged(canvas.doc, canvas.getViewState());
      return;
    }

    if (TOOL_KEYS[low]) {
      e.preventDefault();
      canvas.setTool(TOOL_KEYS[low]);
      syncUiFromDoc({ scrollTool: true });
      syncMgr.saveViewOnly(canvas.getViewState());
    }
  }

  function onKeyUp(e) {
    if (e.key === 'Shift') canvas.shiftPressed = false;
    if (e.code === 'Space') {
      canvas.spacePressed = false;
      canvas._updateCursor();
    }
  }

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);

  async function closeOverlay() {
    if (closing) return;
    closing = true;
    closeBtn.disabled = true;
    closeBtn.textContent = 'Đang lưu...';
    canvas.commitTextEditor();
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    try {
      await syncMgr.closeAndFlush();
    } catch (_err) {
      // ignore
    }
    dockController.destroy();
    toolbar.destroy();
    stageHostEl.removeEventListener('pointerdown', onStagePointerDown);
    stageHostEl.removeEventListener('pointerup', onStagePointerUp);
    stageHostEl.removeEventListener('pointercancel', onStagePointerUp);
    canvas.destroy();
    refPane?.destroy();
    overlay.remove();
    document.body.style.overflow = prevOverflow;
    ctx.onChange?.({
      exists: syncMgr.baseRev > 0 || countDocItems(canvas.doc) > 0,
      rev: syncMgr.baseRev,
      images_rev: syncMgr.imagesRev,
      pages: canvas.doc.pages.length,
      items_count: countDocItems(canvas.doc),
      updated_at: new Date().toISOString(),
    });
  }

  closeBtn.addEventListener('click', closeOverlay);
  zenBtn?.addEventListener('click', () => {
    zenBtn.setAttribute('aria-pressed', String(toggleZen()));
  });

  return { close: closeOverlay };
}
