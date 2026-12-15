import { icon } from '../icons.js';
import { escapeHtml } from '../md.js';
import { BG_COLORS, BG_PATTERNS, MAX_PAGES, SWATCHES, clamp } from './model.js';

const SHAPE_CYCLE = ['line', 'arrow', 'rect', 'ellipse'];
const SHAPE_LABELS = {
  line: 'Đường thẳng (L)',
  arrow: 'Mũi tên (A)',
  rect: 'Chữ nhật (R)',
  ellipse: 'Elip (O)',
};
const SHAPE_ICONS = {
  line: 'line',
  arrow: 'arrow',
  rect: 'rect',
  ellipse: 'ellipse',
};
const ALPHA_LEVELS = [1, 0.6, 0.35];
const RECENT_KEY = 'lms_wb_recent_colors_v1';

function loadRecentColors() {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
    if (Array.isArray(raw)) {
      return raw.filter((c) => typeof c === 'string' && !SWATCHES.includes(c)).slice(0, 6);
    }
  } catch (_err) {
    // ignore
  }
  return [];
}

function saveRecentColors(list) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 6)));
  } catch (_err) {
    // ignore
  }
}

export function createWriteboardToolbar(mountEl, popoverHostEl, handlers) {
  let state = {
    tool: 'pen',
    shapeTool: 'line',
    color: '#25283a',
    width: 3,
    alpha: 1,
    fill: false,
    bold: false,
    smooth: 0.35,
    penOnly: false,
    canUndo: false,
    canRedo: false,
    pageIndex: 0,
    pageCount: 1,
    pageFormat: 'a5_portrait',
    bgColor: '#ffffff',
    bgPattern: 'grid',
    selectedKind: null,
  };

  let recentColors = loadRecentColors();
  let openPopover = null; // null | 'pages' | 'more' | 'shortcuts'
  let holdInterval = null;

  mountEl.classList.add('wb-toolbar-wrap');
  mountEl.innerHTML = `
    <div class="wb-toolbar-track" role="toolbar" aria-label="Công cụ bảng viết">
      <div class="wb-tb-group" data-group="tools">
        <button class="wb-tb-btn" type="button" data-tool="select" title="Chọn (V)">${icon('cursor')}</button>
        <button class="wb-tb-btn" type="button" data-tool="pen" title="Bút (P)">${icon('pen')}</button>
        <button class="wb-tb-btn" type="button" data-tool="highlighter" title="Bút dạ quang (H)">${icon('highlighter')}</button>
        <button class="wb-tb-btn" type="button" data-tool="eraser" title="Tẩy theo nét (E)">${icon('eraser')}</button>
        <button class="wb-tb-btn" type="button" data-tool="shape" title="Hình: bấm lại để đổi (L/A/R/O)">${icon('line')}</button>
        <button class="wb-tb-btn" type="button" data-tool="text" title="Chữ (T)">${icon('type')}</button>
        <button class="wb-tb-btn" type="button" data-tool="ruler" title="Thước kẻ (U)">${icon('ruler')}</button>
        <button class="wb-tb-btn" type="button" data-tool="protractor" title="Thước đo góc (I)">${icon('protractor')}</button>
      </div>

      <span class="wb-tb-sep" aria-hidden="true"></span>

      <div class="wb-tb-group wb-tb-colors" data-group="colors"></div>

      <span class="wb-tb-sep" aria-hidden="true"></span>

      <div class="wb-tb-group" data-group="style">
        <div class="wb-width-stepper" data-role="width-wrap" title="Độ dày nét ([ / ])">
          <button class="wb-step-btn" type="button" data-step="-1" aria-label="Giảm độ dày">−</button>
          <span class="wb-step-val" data-role="width-val">3</span>
          <button class="wb-step-btn" type="button" data-step="1" aria-label="Tăng độ dày">+</button>
        </div>
        <button class="wb-tb-btn wb-tb-chip" type="button" data-action="alpha" title="Độ mờ nét (100% / 60% / 35%)">100%</button>
        <button class="wb-tb-btn wb-tb-chip" type="button" data-action="fill" title="Tô nền hình" hidden>Tô nền</button>
        <button class="wb-tb-btn wb-tb-chip" type="button" data-action="bold" title="Chữ đậm" hidden><strong>B</strong></button>
      </div>

      <span class="wb-tb-sep" aria-hidden="true"></span>

      <div class="wb-tb-group" data-group="history">
        <button class="wb-tb-btn" type="button" data-action="undo" title="Hoàn tác (Ctrl+Z)">${icon('undo')}</button>
        <button class="wb-tb-btn" type="button" data-action="redo" title="Làm lại (Ctrl+Y)">${icon('redo')}</button>
      </div>

      <span class="wb-tb-sep" aria-hidden="true"></span>

      <div class="wb-tb-group" data-group="pages">
        <button class="wb-tb-btn" type="button" data-action="prev-page" title="Trang trước">${icon('chevronLeft')}</button>
        <button class="wb-tb-btn wb-tb-chip" type="button" data-action="page-menu" title="Tùy chọn trang">1/1</button>
        <button class="wb-tb-btn" type="button" data-action="next-page" title="Trang sau">${icon('chevronRight')}</button>
        <button class="wb-tb-btn" type="button" data-action="add-page" title="Thêm trang mới">${icon('plus')}</button>
      </div>

      <span class="wb-tb-sep" aria-hidden="true"></span>

      <div class="wb-tb-group" data-group="more">
        <button class="wb-tb-btn wb-tb-chip" type="button" data-action="more" title="Khổ trang, nền, chỉ bút, zoom">${icon('more')} Thêm</button>
      </div>
    </div>
  `;

  const trackEl = mountEl.querySelector('.wb-toolbar-track');
  const colorsGroup = mountEl.querySelector('[data-group="colors"]');
  const shapeBtn = mountEl.querySelector('[data-tool="shape"]');
  const widthWrap = mountEl.querySelector('[data-role="width-wrap"]');
  const widthValEl = mountEl.querySelector('[data-role="width-val"]');
  const alphaBtn = mountEl.querySelector('[data-action="alpha"]');
  const fillBtn = mountEl.querySelector('[data-action="fill"]');
  const boldBtn = mountEl.querySelector('[data-action="bold"]');
  const undoBtn = mountEl.querySelector('[data-action="undo"]');
  const redoBtn = mountEl.querySelector('[data-action="redo"]');
  const prevPageBtn = mountEl.querySelector('[data-action="prev-page"]');
  const nextPageBtn = mountEl.querySelector('[data-action="next-page"]');
  const pageMenuBtn = mountEl.querySelector('[data-action="page-menu"]');
  const addPageBtn = mountEl.querySelector('[data-action="add-page"]');
  const moreBtn = mountEl.querySelector('[data-action="more"]');

  const popoverEl = document.createElement('div');
  popoverEl.className = 'wb-popover';
  popoverEl.hidden = true;
  popoverHostEl.appendChild(popoverEl);

  function renderColors() {
    const compact = mountEl.classList.contains('is-dock-mode');
    const all = compact ? SWATCHES.slice(0, 4) : [...SWATCHES, ...recentColors];
    colorsGroup.innerHTML = all
      .map(
        (hex) => `
          <button
            class="wb-swatch ${state.color.toLowerCase() === hex.toLowerCase() ? 'is-active' : ''}"
            type="button"
            data-color="${escapeHtml(hex)}"
            title="Màu ${escapeHtml(hex)}"
            style="--swatch:${escapeHtml(hex)}"
            aria-label="Màu ${escapeHtml(hex)}"
          ></button>
        `
      )
      .join('') + (compact
        ? `<button class="wb-tb-btn wb-palette-btn" type="button" data-action="color-menu" title="Bảng màu" aria-label="Mở bảng màu">${icon('more')}</button>`
        : '');
  }

  function selectColor(hex) {
    if (!SWATCHES.includes(hex)) {
      recentColors = [hex, ...recentColors.filter((c) => c !== hex)].slice(0, 6);
      saveRecentColors(recentColors);
    }
    handlers.onColor?.(hex);
  }

  function effectiveKind() {
    if (state.tool === 'select' && state.selectedKind) return state.selectedKind;
    return state.tool;
  }

  function renderState() {
    const isShape = SHAPE_CYCLE.includes(state.tool);
    mountEl.querySelectorAll('[data-tool]').forEach((btn) => {
      const t = btn.getAttribute('data-tool');
      const active = t === 'shape' ? isShape : state.tool === t;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });

    shapeBtn.innerHTML = icon(SHAPE_ICONS[state.shapeTool] || 'line');
    shapeBtn.title = `Hình: ${SHAPE_LABELS[state.shapeTool] || ''} (bấm lại để đổi)`;

    renderColors();

    const kind = effectiveKind();
    const showWidth = kind !== 'select' && kind !== 'ruler' && kind !== 'protractor' && kind !== 'image';
    const showAlpha = kind !== 'select' && kind !== 'eraser' && kind !== 'highlighter' && kind !== 'image';
    const showFill = kind === 'rect' || kind === 'ellipse';
    const showBold = kind === 'text';

    widthWrap.hidden = !showWidth;
    widthValEl.textContent = String(Math.round(state.width));

    alphaBtn.hidden = !showAlpha;
    alphaBtn.textContent = `${Math.round(state.alpha * 100)}%`;

    fillBtn.hidden = !showFill;
    fillBtn.classList.toggle('is-active', Boolean(state.fill));

    boldBtn.hidden = !showBold;
    boldBtn.classList.toggle('is-active', Boolean(state.bold));

    undoBtn.disabled = !state.canUndo;
    redoBtn.disabled = !state.canRedo;

    prevPageBtn.disabled = state.pageIndex <= 0;
    nextPageBtn.disabled = state.pageIndex >= state.pageCount - 1;
    addPageBtn.disabled = state.pageCount >= MAX_PAGES;
    pageMenuBtn.textContent = `${state.pageIndex + 1}/${state.pageCount}`;

    if (openPopover) renderPopover();
  }

  function scrollActiveToolIntoView() {
    const activeBtn = mountEl.querySelector('[data-tool].is-active');
    if (activeBtn && typeof activeBtn.scrollIntoView === 'function') {
      activeBtn.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
    }
  }

  function closePopover() {
    openPopover = null;
    popoverEl.hidden = true;
    popoverEl.innerHTML = '';
  }

  function renderPopover() {
    if (!openPopover) {
      popoverEl.hidden = true;
      return;
    }
    popoverEl.hidden = false;

    if (openPopover === 'pages') {
      popoverEl.innerHTML = `
        <div class="wb-pop-head">
          <strong>Trang ${state.pageIndex + 1} / ${state.pageCount}</strong>
          <button class="btn btn-sm btn-ghost" type="button" data-pop="close">Đóng</button>
        </div>
        <div class="wb-pop-dots">
          ${Array.from({ length: state.pageCount }, (_, i) => `
            <button class="wb-page-dot ${i === state.pageIndex ? 'is-active' : ''}" type="button" data-pop="goto:${i}" title="Trang ${i + 1}">${i + 1}</button>
          `).join('')}
        </div>
        <div class="row-wrap">
          <button class="btn btn-sm" type="button" data-pop="dup-page" ${state.pageCount >= MAX_PAGES ? 'disabled' : ''}>Nhân đôi trang</button>
          <button class="btn btn-sm btn-danger" type="button" data-pop="del-page" ${state.pageCount <= 1 ? 'disabled' : ''}>Xóa trang này</button>
        </div>
      `;
      return;
    }

    if (openPopover === 'colors') {
      const all = [...SWATCHES, ...recentColors];
      popoverEl.innerHTML = `
        <div class="wb-pop-head">
          <strong>Màu nét</strong>
          <button class="btn btn-sm btn-ghost" type="button" data-pop="close">Đóng</button>
        </div>
        <div class="wb-palette-grid">
          ${all.map((hex) => `<button class="wb-swatch ${state.color.toLowerCase() === hex.toLowerCase() ? 'is-active' : ''}" type="button" data-pop="color:${escapeHtml(hex)}" style="--swatch:${escapeHtml(hex)}" title="Màu ${escapeHtml(hex)}" aria-label="Màu ${escapeHtml(hex)}"></button>`).join('')}
        </div>
      `;
      return;
    }

    if (openPopover === 'shortcuts') {
      popoverEl.innerHTML = `
        <div class="wb-pop-head">
          <strong>Phím tắt bảng viết</strong>
          <button class="btn btn-sm btn-ghost" type="button" data-pop="close">Đóng</button>
        </div>
        <div class="wb-shortcut-grid small">
          <div><kbd>V</kbd> Chọn</div>
          <div><kbd>P</kbd> Bút</div>
          <div><kbd>H</kbd> Dạ quang</div>
          <div><kbd>E</kbd> Tẩy</div>
          <div><kbd>L / A / R / O</kbd> Hình</div>
          <div><kbd>T</kbd> Chữ</div>
          <div><kbd>U / I</kbd> Thước / Góc</div>
          <div><kbd>G</kbd> Đổi mẫu nền</div>
          <div><kbd>[ / ]</kbd> Độ dày nét</div>
          <div><kbd>Space</kbd> Kéo trang</div>
          <div><kbd>Ctrl+Z / Y</kbd> Hoàn tác / Làm lại</div>
          <div><kbd>Ctrl+9</kbd> Zoom 100%</div>
          <div><kbd>Del</kbd> Xóa đối tượng chọn</div>
          <div><kbd>Shift</kbd> Ép thẳng / vuông / 15°</div>
        </div>
      `;
      return;
    }

    // 'more' popover
    popoverEl.innerHTML = `
      <div class="wb-pop-head">
        <strong>Tùy chọn trang & viết</strong>
        <button class="btn btn-sm btn-ghost" type="button" data-pop="close">Đóng</button>
      </div>
      <div class="wb-pop-section">
        <div class="wb-pop-label">Khổ trang</div>
        <div class="seg-group">
          <button class="seg-btn ${state.pageFormat === 'a5_portrait' ? 'is-active' : ''}" type="button" data-pop="fmt:a5_portrait">A5 dọc</button>
          <button class="seg-btn ${state.pageFormat === 'a5_landscape' ? 'is-active' : ''}" type="button" data-pop="fmt:a5_landscape">A5 ngang</button>
          <button class="seg-btn ${state.pageFormat === 'free' ? 'is-active' : ''}" type="button" data-pop="fmt:free">Tự do</button>
        </div>
      </div>
      <div class="wb-pop-section">
        <div class="wb-pop-label">Màu nền trang</div>
        <div class="row-wrap">
          ${BG_COLORS.map(
            (c) => `
              <button class="btn btn-sm ${state.bgColor.toLowerCase() === c.value ? 'btn-primary' : ''}" type="button" data-pop="bgc:${c.value}">
                <span class="wb-bg-dot" style="background:${c.value}"></span>${escapeHtml(c.label)}
              </button>
            `
          ).join('')}
        </div>
      </div>
      <div class="wb-pop-section">
        <div class="wb-pop-label">Mẫu nền</div>
        <div class="seg-group">
          ${BG_PATTERNS.map(
            (p) => `
              <button class="seg-btn ${state.bgPattern === p.id ? 'is-active' : ''}" type="button" data-pop="bgp:${p.id}">${escapeHtml(p.label)}</button>
            `
          ).join('')}
        </div>
      </div>
      <div class="wb-pop-section">
        <label class="wb-pop-label" for="wb-smooth-range">Độ mượt nét: <strong>${Math.round(state.smooth * 100)}%</strong></label>
        <input id="wb-smooth-range" type="range" min="0" max="80" step="5" value="${Math.round(state.smooth * 100)}" style="width:100%" />
      </div>
      <div class="wb-pop-section row-between">
        <label class="row small" style="cursor:pointer">
          <input id="wb-pen-only-chk" type="checkbox" ${state.penOnly ? 'checked' : ''} />
          <span>Chỉ bút (ngón tay chỉ cuộn/zoom)</span>
        </label>
      </div>
      <div class="row-wrap">
        <button class="btn btn-sm" type="button" data-pop="fit">Vừa trang</button>
        <button class="btn btn-sm" type="button" data-pop="zoom100">100%</button>
        <button class="btn btn-sm btn-ghost" type="button" data-pop="shortcuts">Phím tắt (?)</button>
      </div>
    `;
  }

  popoverEl.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-pop]');
    if (!btn) return;
    const cmd = btn.getAttribute('data-pop');
    if (cmd === 'close') {
      closePopover();
    } else if (cmd.startsWith('goto:')) {
      handlers.onGoPage?.(Number(cmd.slice(5)));
      closePopover();
    } else if (cmd === 'dup-page') {
      handlers.onDuplicatePage?.();
      closePopover();
    } else if (cmd === 'del-page') {
      handlers.onDeletePage?.();
      closePopover();
    } else if (cmd.startsWith('fmt:')) {
      handlers.onPageFormat?.(cmd.slice(4));
      closePopover();
    } else if (cmd.startsWith('bgc:')) {
      handlers.onBgColor?.(cmd.slice(4));
    } else if (cmd.startsWith('bgp:')) {
      handlers.onBgPattern?.(cmd.slice(4));
    } else if (cmd === 'fit') {
      handlers.onFitPage?.();
      closePopover();
    } else if (cmd === 'zoom100') {
      handlers.onZoom100?.();
      closePopover();
    } else if (cmd.startsWith('color:')) {
      selectColor(cmd.slice(6));
      closePopover();
    } else if (cmd === 'shortcuts') {
      openPopover = 'shortcuts';
      renderPopover();
    }
  });

  popoverEl.addEventListener('input', (e) => {
    if (e.target.id === 'wb-smooth-range') {
      const val = clamp(Number(e.target.value) / 100, 0, 0.8);
      state.smooth = val;
      handlers.onSmooth?.(val);
      const lbl = popoverEl.querySelector('label[for="wb-smooth-range"] strong');
      if (lbl) lbl.textContent = `${Math.round(val * 100)}%`;
    }
  });

  popoverEl.addEventListener('change', (e) => {
    if (e.target.id === 'wb-pen-only-chk') {
      state.penOnly = Boolean(e.target.checked);
      handlers.onPenOnly?.(state.penOnly);
    }
  });

  // Main toolbar clicks
  trackEl.addEventListener('click', (e) => {
    const toolBtn = e.target.closest('[data-tool]');
    if (toolBtn) {
      const t = toolBtn.getAttribute('data-tool');
      if (t === 'shape') {
        if (SHAPE_CYCLE.includes(state.tool)) {
          const idx = (SHAPE_CYCLE.indexOf(state.shapeTool) + 1) % SHAPE_CYCLE.length;
          state.shapeTool = SHAPE_CYCLE[idx];
        }
        handlers.onTool?.(state.shapeTool);
      } else {
        handlers.onTool?.(t);
      }
      return;
    }

    const swatchBtn = e.target.closest('[data-color]');
    if (swatchBtn) {
      const hex = swatchBtn.getAttribute('data-color');
      selectColor(hex);
      return;
    }

    const actionBtn = e.target.closest('[data-action]');
    if (actionBtn) {
      const act = actionBtn.getAttribute('data-action');
      if (act === 'alpha') {
        const idx = ALPHA_LEVELS.findIndex((lv) => Math.abs(lv - state.alpha) < 0.05);
        const next = ALPHA_LEVELS[(idx + 1) % ALPHA_LEVELS.length];
        handlers.onAlpha?.(next);
      } else if (act === 'color-menu') {
        openPopover = openPopover === 'colors' ? null : 'colors';
        renderPopover();
      } else if (act === 'fill') {
        handlers.onFill?.(!state.fill);
      } else if (act === 'bold') {
        handlers.onBold?.(!state.bold);
      } else if (act === 'undo') {
        handlers.onUndo?.();
      } else if (act === 'redo') {
        handlers.onRedo?.();
      } else if (act === 'prev-page') {
        handlers.onGoPage?.(state.pageIndex - 1);
      } else if (act === 'next-page') {
        handlers.onGoPage?.(state.pageIndex + 1);
      } else if (act === 'add-page') {
        handlers.onAddPage?.();
      } else if (act === 'page-menu') {
        openPopover = openPopover === 'pages' ? null : 'pages';
        renderPopover();
      } else if (act === 'more') {
        openPopover = openPopover === 'more' ? null : 'more';
        renderPopover();
      }
    }
  });

  // Width stepper (supports tap and press-and-hold)
  function stepWidth(delta) {
    const next = clamp(Math.round(state.width) + delta, 1, 36);
    if (next !== state.width) {
      state.width = next;
      widthValEl.textContent = String(next);
      handlers.onWidth?.(next);
    }
  }

  function stopHold() {
    if (holdInterval) {
      window.clearInterval(holdInterval);
      holdInterval = null;
    }
  }

  trackEl.addEventListener('pointerdown', (e) => {
    const stepBtn = e.target.closest('[data-step]');
    if (!stepBtn) return;
    e.preventDefault();
    const delta = Number(stepBtn.getAttribute('data-step'));
    stepWidth(delta);
    stopHold();
    const startTimer = window.setTimeout(() => {
      holdInterval = window.setInterval(() => stepWidth(delta), 85);
    }, 320);
    const cleanup = () => {
      window.clearTimeout(startTimer);
      stopHold();
      window.removeEventListener('pointerup', cleanup);
      window.removeEventListener('pointercancel', cleanup);
    };
    window.addEventListener('pointerup', cleanup);
    window.addEventListener('pointercancel', cleanup);
  });

  // Edge fade indicator update
  function updateEdgeFade() {
    const left = trackEl.scrollLeft > 4;
    const right = trackEl.scrollLeft + trackEl.clientWidth < trackEl.scrollWidth - 4;
    mountEl.classList.toggle('has-fade-left', left);
    mountEl.classList.toggle('has-fade-right', right);
  }
  trackEl.addEventListener('scroll', updateEdgeFade, { passive: true });
  const ro = new ResizeObserver(updateEdgeFade);
  ro.observe(trackEl);

  renderState();
  updateEdgeFade();

  return {
    update(patch, { scrollTool = false } = {}) {
      state = { ...state, ...patch };
      if (SHAPE_CYCLE.includes(state.tool)) {
        state.shapeTool = state.tool;
      }
      renderState();
      if (scrollTool) scrollActiveToolIntoView();
    },
    toggleShortcuts() {
      openPopover = openPopover === 'shortcuts' ? null : 'shortcuts';
      renderPopover();
    },
    closePopover,
    isPopoverOpen() {
      return Boolean(openPopover);
    },
    setDockMode(value) {
      mountEl.classList.toggle('is-dock-mode', Boolean(value));
      renderState();
      updateEdgeFade();
    },
    destroy() {
      stopHold();
      ro.disconnect();
      popoverEl.remove();
    },
  };
}
