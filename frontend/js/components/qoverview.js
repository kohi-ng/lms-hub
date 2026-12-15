// Question Overview popup (desktop popover >=700px / mobile bottom sheet <700px)
// Pure helper exports have zero top-level DOM dependencies so node --test can import directly.

import { icon } from '../icons.js';
import { escapeHtml, renderSafeMarkdown } from '../md.js';

function defaultIsAnswerDone(ans) {
  if (!ans) return false;
  const hasChoice = Boolean(ans.choice_key && String(ans.choice_key).trim());
  const hasText = Boolean(ans.text_answer && String(ans.text_answer).trim());
  const hasAtt = Array.isArray(ans.attachments) && ans.attachments.length > 0;
  const hasBoard = Boolean(ans.board && Number(ans.board.items_count) > 0);
  return hasChoice || hasText || hasAtt || hasBoard;
}

function formatPts(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return '0';
  return Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/\.?0+$/, '');
}

/**
 * Pure helper: strip fenced code blocks, images, markdown markers, collapse spaces,
 * truncate at word boundary with ellipsis, NEVER cutting inside $...$ or $$...$$.
 */
export function excerptFromPrompt(md, max = 110) {
  const raw = String(md || '');
  if (!raw.trim()) return '';

  // Remove fenced code blocks, markdown images, HTML tags, heading markers, list markers, emphasis
  let text = raw
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)]\([^)]*\)/g, '$1')
    .replace(/^\s*#{1,6}\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/(\*\*|__|~~|`)/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (text.length <= max) return text;

  // Find all math spans ($$...$$ and $...$) so we never truncate inside one
  const mathSpans = [];
  const mathRe = /\$\$[\s\S]+?\$\$|(?<!\\)\$(?!\s)([^\n$]+?)(?<!\s)\$/g;
  let m;
  while ((m = mathRe.exec(text)) !== null) {
    mathSpans.push([m.index, m.index + m[0].length]);
  }

  let cut = max;
  // If cut lands strictly inside a math span, move cut before the opening '$'
  for (const [start, end] of mathSpans) {
    if (cut > start && cut < end) {
      cut = start;
      break;
    }
  }

  let slice = text.slice(0, cut);
  // Avoid cutting mid-word unless backing up leaves nothing
  if (cut < text.length && cut > 0 && !/\s/.test(text[cut]) && /\S/.test(slice[slice.length - 1] || '')) {
    const lastSpace = slice.lastIndexOf(' ');
    if (lastSpace > Math.floor(max * 0.4)) {
      slice = slice.slice(0, lastSpace);
    }
  }

  // Final safety check: ensure no unclosed '$' remains in slice
  const unescapedDollars = (slice.match(/(?<!\\)\$/g) || []).length;
  if (unescapedDollars % 2 === 1) {
    const lastDollar = slice.lastIndexOf('$');
    if (lastDollar >= 0) {
      slice = slice.slice(0, lastDollar);
    }
  }

  slice = slice.trimEnd();
  return slice ? `${slice}…` : '…';
}

/**
 * Pure helper: build normalized overview card items from attempt state.
 * `verdict` is non-null ONLY in practice mode when graded (never leaks in exam mode).
 */
export function buildOverviewItems({
  questions = [],
  answerMap = new Map(),
  currentIdx = 0,
  mode = 'practice',
  isAnswerDone = defaultIsAnswerDone,
} = {}) {
  return questions.map((q, idx) => {
    const ans = answerMap instanceof Map ? answerMap.get(q.qid) : answerMap?.[q.qid];
    const done = Boolean(isAnswerDone(ans));
    const typeLabel = q.type === 'mcq' ? 'Trắc nghiệm' : q.type === 'lab' ? 'Thực hành / Lab' : 'Tự luận';
    const hasText = Boolean(ans?.text_answer && String(ans.text_answer).trim());
    const hasBoard = Boolean(ans?.board && Number(ans.board.items_count) > 0);
    const hasAtt = Array.isArray(ans?.attachments) && ans.attachments.some((f) => f.source !== 'board');

    let verdict = null;
    if (mode === 'practice' && q.type === 'mcq' && ans?.grade_status === 'graded') {
      verdict = ans.is_correct ? 'correct' : 'wrong';
    }

    return {
      idx,
      qid: q.qid,
      type: q.type,
      typeLabel,
      points: Number(q.points || 0),
      state: done ? 'done' : 'empty',
      isCurrent: idx === currentIdx,
      hasText,
      hasBoard,
      hasAtt,
      verdict,
      excerpt: excerptFromPrompt(q.prompt_md || ''),
    };
  });
}

/** Pure helper: filter overview items by 'all' | 'todo' | 'done' | 'media'. */
export function filterOverviewItems(items, filter = 'all') {
  if (!Array.isArray(items)) return [];
  if (filter === 'todo') return items.filter((it) => it.state !== 'done');
  if (filter === 'done') return items.filter((it) => it.state === 'done');
  if (filter === 'media') return items.filter((it) => it.hasBoard || it.hasAtt);
  return items.slice();
}

/** Pure helper: compute next focused index inside a card grid. */
export function nextGridIndex(current, key, cols, total) {
  if (total <= 0) return 0;
  const c = Math.max(1, Math.floor(Number(cols) || 1));
  const cur = Math.max(0, Math.min(total - 1, Math.floor(Number(current) || 0)));

  if (key === 'ArrowRight') return Math.min(total - 1, cur + 1);
  if (key === 'ArrowLeft') return Math.max(0, cur - 1);
  if (key === 'ArrowDown') return Math.min(total - 1, cur + c);
  if (key === 'ArrowUp') return Math.max(0, cur - c);
  if (key === 'Home') return 0;
  if (key === 'End') return total - 1;
  return cur;
}

/**
 * Mount the Question Overview portal controller.
 * Returns { open, close, toggle, isOpen, refresh, destroy }.
 */
export function createQuestionOverview({ anchorEl, railEl, getModel, onSelect, onSubmitJump }) {
  let openState = false;
  let activeFilter = 'all';
  let posRaf = null;
  let batchRaf = null;
  let destroyed = false;

  // Cache rendered excerpt HTML by qid so reopening or refresh() avoids re-running KaTeX
  const excerptHtmlCache = new Map();

  const portal = document.createElement('div');
  portal.className = 'q-ov-portal';
  portal.hidden = true;
  portal.innerHTML = `
    <div class="q-ov-backdrop" data-ov-backdrop></div>
    <section class="q-ov-panel" role="dialog" aria-modal="true" aria-label="Tổng quan tất cả câu hỏi">
      <div class="q-ov-sheet-handle" aria-hidden="true"><span></span></div>
      <div class="q-ov-arrow" aria-hidden="true"></div>
      <header class="q-ov-header">
        <div class="q-ov-title-row">
          <h2 class="q-ov-title">Tất cả câu hỏi</h2>
          <span class="chip" id="q-ov-progress-chip">0/0 đã làm</span>
        </div>
        <button class="btn btn-sm btn-ghost" id="q-ov-close-btn" type="button" aria-label="Đóng tổng quan">${icon('x')}</button>
      </header>
      <div class="q-ov-progress-track" aria-hidden="true">
        <div class="q-ov-progress-fill" id="q-ov-progress-fill" style="width:0%"></div>
      </div>
      <div class="seg-tabs q-ov-filters" id="q-ov-filters" role="tablist" aria-label="Lọc câu hỏi"></div>
      <div class="q-ov-body" id="q-ov-body">
        <div class="q-ov-grid" id="q-ov-grid"></div>
      </div>
    </section>
  `;
  document.body.appendChild(portal);

  const backdropEl = portal.querySelector('[data-ov-backdrop]');
  const panelEl = portal.querySelector('.q-ov-panel');
  const arrowEl = portal.querySelector('.q-ov-arrow');
  const progressChipEl = portal.querySelector('#q-ov-progress-chip');
  const progressFillEl = portal.querySelector('#q-ov-progress-fill');
  const filtersEl = portal.querySelector('#q-ov-filters');
  const gridEl = portal.querySelector('#q-ov-grid');
  const closeBtn = portal.querySelector('#q-ov-close-btn');

  function isMobileSheet() {
    return window.innerWidth < 700;
  }

  function positionPanel() {
    posRaf = null;
    if (!openState || destroyed) return;
    const mobile = isMobileSheet();
    portal.classList.toggle('is-sheet', mobile);
    portal.classList.toggle('is-popover', !mobile);

    if (mobile) {
      panelEl.style.top = '';
      panelEl.style.left = '';
      panelEl.style.right = '';
      panelEl.style.maxHeight = '';
      arrowEl.style.left = '';
      return;
    }

    const refRect = (railEl || anchorEl)?.getBoundingClientRect();
    const btnRect = anchorEl?.getBoundingClientRect();
    const top = Math.max(8, Math.round((refRect ? refRect.bottom : 64) + 8));
    const rightGap = refRect ? Math.max(12, Math.round(window.innerWidth - refRect.right)) : 12;
    const availH = Math.max(220, window.innerHeight - top - 16);

    panelEl.style.top = `${top}px`;
    panelEl.style.right = `${rightGap}px`;
    panelEl.style.left = 'auto';
    panelEl.style.maxHeight = `min(70dvh, ${availH}px)`;

    if (btnRect) {
      const panelRect = panelEl.getBoundingClientRect();
      const arrowCenter = btnRect.left + btnRect.width / 2 - panelRect.left;
      const clampedArrow = Math.max(18, Math.min(panelRect.width - 24, arrowCenter));
      arrowEl.style.left = `${Math.round(clampedArrow - 6)}px`;
    }
  }

  function schedulePosition() {
    if (!openState || posRaf !== null) return;
    posRaf = window.requestAnimationFrame(positionPanel);
  }

  function buildCardStatusHtml(it) {
    const statusLabel = it.isCurrent ? 'Đang xem' : it.state === 'done' ? 'Đã làm' : 'Chưa làm';
    const statusCls = it.isCurrent ? 'is-current' : it.state === 'done' ? 'is-done' : 'is-empty';

    const badges = [];
    if (it.hasText) badges.push(`<span class="q-ov-meta-ic" title="Có bài gõ">${icon('edit')}</span>`);
    if (it.hasBoard) badges.push(`<span class="q-ov-meta-ic" title="Có bảng viết">${icon('pen')}</span>`);
    if (it.hasAtt) badges.push(`<span class="q-ov-meta-ic" title="Có ảnh đính kèm">${icon('image')}</span>`);
    if (it.verdict === 'correct') {
      badges.push(`<span class="q-ov-verdict is-ok" title="Đúng">${icon('check')}</span>`);
    } else if (it.verdict === 'wrong') {
      badges.push(`<span class="q-ov-verdict is-err" title="Chưa đúng">${icon('x')}</span>`);
    }

    return `
      <span class="q-ov-status ${statusCls}"><span class="q-ov-dot"></span>${statusLabel}</span>
      <span class="q-ov-icons">${badges.join('')}</span>
    `;
  }

  function buildCardAria(it) {
    const st = it.isCurrent ? 'đang xem' : it.state === 'done' ? 'đã làm' : 'chưa làm';
    return `Câu ${it.qid}, ${it.typeLabel}, ${formatPts(it.points)} điểm, ${st}`;
  }

  function updateHeaderAndFilters(allItems) {
    const total = allItems.length;
    const done = allItems.filter((it) => it.state === 'done').length;
    const todo = total - done;
    const media = allItems.filter((it) => it.hasBoard || it.hasAtt).length;

    progressChipEl.textContent = `${done}/${total} đã làm`;
    progressChipEl.className = `chip ${total > 0 && done === total ? 'chip-ok' : 'chip-warn'}`;
    progressFillEl.style.width = `${total > 0 ? Math.round((done / total) * 100) : 0}%`;

    if (total <= 4) {
      filtersEl.hidden = true;
      activeFilter = 'all';
      return;
    }

    if (activeFilter === 'media' && media === 0) {
      activeFilter = 'all';
    }
    filtersEl.hidden = false;

    const tabs = [
      { id: 'all', label: `Tất cả (${total})` },
      { id: 'todo', label: `Chưa làm (${todo})` },
      { id: 'done', label: `Đã làm (${done})` },
    ];
    if (media > 0) {
      tabs.push({ id: 'media', label: `Có bảng viết, ảnh (${media})` });
    }

    filtersEl.innerHTML = tabs
      .map(
        (t) =>
          `<button class="seg-tab-btn ${activeFilter === t.id ? 'active' : ''}" type="button" role="tab" aria-selected="${activeFilter === t.id ? 'true' : 'false'}" data-ov-filter="${t.id}">${escapeHtml(t.label)}</button>`
      )
      .join('');
  }

  function cancelBatchRender() {
    if (batchRaf !== null) {
      window.cancelAnimationFrame(batchRaf);
      batchRaf = null;
    }
  }

  function renderExcerptsLazy(visibleItems, usePlainText) {
    cancelBatchRender();
    const pending = [];

    for (const it of visibleItems) {
      const box = gridEl.querySelector(`.q-ov-excerpt[data-qid="${CSS.escape(it.qid)}"]`);
      if (!box) continue;
      if (usePlainText) {
        box.textContent = it.excerpt;
        continue;
      }
      if (excerptHtmlCache.has(it.qid)) {
        box.innerHTML = excerptHtmlCache.get(it.qid);
      } else {
        box.textContent = it.excerpt;
        pending.push({ it, box });
      }
    }

    if (pending.length === 0) return;

    let cursor = 0;
    const step = () => {
      batchRaf = null;
      if (!openState || destroyed) return;
      const end = Math.min(pending.length, cursor + 6);
      for (let i = cursor; i < end; i += 1) {
        const { it, box } = pending[i];
        renderSafeMarkdown(box, it.excerpt);
        excerptHtmlCache.set(it.qid, box.innerHTML);
      }
      cursor = end;
      if (cursor < pending.length) {
        batchRaf = window.requestAnimationFrame(step);
      }
    };
    batchRaf = window.requestAnimationFrame(step);
  }

  function buildGridFull() {
    const model = getModel();
    const allItems = buildOverviewItems(model);
    updateHeaderAndFilters(allItems);

    const visible = filterOverviewItems(allItems, activeFilter);
    const missing = allItems.filter((it) => it.state !== 'done').length;
    const isSubmitActive = model.currentIdx >= allItems.length;

    const cardsHtml =
      visible.length === 0
        ? `<div class="q-ov-empty small muted">Không có câu hỏi nào thuộc mục lọc này.</div>`
        : visible
            .map(
              (it) => `
              <button
                class="q-ov-card ${it.state === 'done' ? 'is-done' : ''} ${it.isCurrent ? 'is-current' : ''}"
                type="button"
                data-ov-idx="${it.idx}"
                data-ov-qid="${escapeHtml(it.qid)}"
                aria-label="${escapeHtml(buildCardAria(it))}"
                ${it.isCurrent ? 'aria-current="true"' : ''}
                tabindex="${it.isCurrent ? '0' : '-1'}"
              >
                <div class="q-ov-card-head">
                  <span class="chip ${it.isCurrent ? 'chip-accent' : ''}">${escapeHtml(it.qid)}</span>
                  <span class="q-ov-type small muted">${escapeHtml(it.typeLabel)}</span>
                  <span class="q-ov-pts small muted">${escapeHtml(formatPts(it.points))} đ</span>
                </div>
                <div class="q-ov-excerpt md-body" data-qid="${escapeHtml(it.qid)}"></div>
                <div class="q-ov-card-foot">${buildCardStatusHtml(it)}</div>
              </button>
            `
            )
            .join('');

    const submitSub = missing > 0 ? `Còn ${missing} câu chưa làm` : `Đã hoàn thành đủ ${allItems.length} câu`;
    const submitHtml = `
      <button
        class="q-ov-card q-ov-submit-card ${isSubmitActive ? 'is-current' : ''}"
        type="button"
        data-ov-submit="1"
        aria-label="Tổng kết và nộp bài, ${escapeHtml(submitSub)}"
        ${isSubmitActive ? 'aria-current="true"' : ''}
        tabindex="${isSubmitActive ? '0' : '-1'}"
      >
        <span class="q-ov-submit-left">
          ${icon('check')}
          <strong>Tổng kết và nộp bài</strong>
        </span>
        <span class="small muted">${escapeHtml(submitSub)}</span>
      </button>
    `;

    gridEl.innerHTML = cardsHtml + submitHtml;

    // Ensure at least one card is tabbable
    const cards = Array.from(gridEl.querySelectorAll('.q-ov-card'));
    if (cards.length > 0 && !cards.some((c) => c.tabIndex === 0)) {
      cards[0].tabIndex = 0;
    }

    renderExcerptsLazy(visible, allItems.length > 40);
  }

  /** Update statuses/progress in place while open without rebuilding card DOM or losing focus. */
  function refresh() {
    if (!openState || destroyed) return;
    const model = getModel();
    const allItems = buildOverviewItems(model);
    updateHeaderAndFilters(allItems);

    const byQid = new Map(allItems.map((it) => [it.qid, it]));
    const missing = allItems.filter((it) => it.state !== 'done').length;

    gridEl.querySelectorAll('.q-ov-card[data-ov-qid]').forEach((card) => {
      const it = byQid.get(card.dataset.ovQid);
      if (!it) return;
      card.classList.toggle('is-done', it.state === 'done');
      card.classList.toggle('is-current', it.isCurrent);
      if (it.isCurrent) card.setAttribute('aria-current', 'true');
      else card.removeAttribute('aria-current');
      card.setAttribute('aria-label', buildCardAria(it));

      const qChip = card.querySelector('.q-ov-card-head .chip');
      if (qChip) qChip.classList.toggle('chip-accent', it.isCurrent);

      const foot = card.querySelector('.q-ov-card-foot');
      if (foot) foot.innerHTML = buildCardStatusHtml(it);
    });

    const submitCard = gridEl.querySelector('.q-ov-submit-card');
    if (submitCard) {
      const isSubmitActive = model.currentIdx >= allItems.length;
      submitCard.classList.toggle('is-current', isSubmitActive);
      const subEl = submitCard.querySelector('.muted');
      if (subEl) {
        subEl.textContent = missing > 0 ? `Còn ${missing} câu chưa làm` : `Đã hoàn thành đủ ${allItems.length} câu`;
      }
    }
  }

  function measureCols(cards) {
    if (cards.length < 2) return 1;
    const firstTop = cards[0].offsetTop;
    let count = 0;
    for (const c of cards) {
      if (c.classList.contains('q-ov-submit-card')) break;
      if (c.offsetTop === firstTop) count += 1;
      else break;
    }
    return Math.max(1, count);
  }

  function open() {
    if (openState || destroyed) return;
    openState = true;
    portal.hidden = false;
    portal.classList.add('ui3-popover-open');
    if (anchorEl) {
      anchorEl.classList.add('is-open');
      anchorEl.setAttribute('aria-expanded', 'true');
    }
    buildGridFull();
    positionPanel();
    window.requestAnimationFrame(() => {
      if (!openState) return;
      const focusTarget =
        gridEl.querySelector('.q-ov-card.is-current') || gridEl.querySelector('.q-ov-card') || closeBtn;
      focusTarget?.focus();
    });
  }

  function close({ restoreFocus = true } = {}) {
    if (!openState) return;
    openState = false;
    cancelBatchRender();
    portal.hidden = true;
    portal.classList.remove('ui3-popover-open');
    if (anchorEl) {
      anchorEl.classList.remove('is-open');
      anchorEl.setAttribute('aria-expanded', 'false');
      if (restoreFocus) anchorEl.focus();
    }
  }

  function toggle() {
    if (openState) close();
    else open();
  }

  // Event bindings
  backdropEl.addEventListener('click', () => close({ restoreFocus: true }));
  closeBtn.addEventListener('click', () => close({ restoreFocus: true }));

  filtersEl.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-ov-filter]');
    if (!btn) return;
    activeFilter = btn.dataset.ovFilter;
    buildGridFull();
    schedulePosition();
  });

  gridEl.addEventListener('click', (e) => {
    const submitBtn = e.target.closest('[data-ov-submit]');
    if (submitBtn) {
      close({ restoreFocus: false });
      onSubmitJump?.();
      return;
    }
    const card = e.target.closest('.q-ov-card[data-ov-idx]');
    if (!card) return;
    const idx = Number(card.dataset.ovIdx);
    close({ restoreFocus: false });
    onSelect?.(idx);
  });

  panelEl.addEventListener('keydown', (e) => {
    if (!openState) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close({ restoreFocus: true });
      return;
    }
    const navKeys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'];
    if (!navKeys.includes(e.key)) return;
    const cards = Array.from(gridEl.querySelectorAll('.q-ov-card'));
    if (cards.length === 0) return;
    const active = document.activeElement;
    const curIdx = cards.indexOf(active);
    if (curIdx < 0) return;

    e.preventDefault();
    e.stopPropagation();
    const cols = measureCols(cards);
    const nextIdx = nextGridIndex(curIdx, e.key, cols, cards.length);
    cards.forEach((c, i) => {
      c.tabIndex = i === nextIdx ? 0 : -1;
    });
    cards[nextIdx]?.focus();
  });

  function onGlobalKeyDown(e) {
    if (destroyed) return;
    if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'q') {
      if (document.querySelector('.wb-overlay, .modal-backdrop')) return;
      e.preventDefault();
      toggle();
    } else if (openState && e.key === 'Escape') {
      e.preventDefault();
      close({ restoreFocus: true });
    }
  }

  window.addEventListener('keydown', onGlobalKeyDown);
  window.addEventListener('resize', schedulePosition);
  window.addEventListener('scroll', schedulePosition, { passive: true });

  return {
    open,
    close,
    toggle,
    isOpen: () => openState,
    refresh,
    destroy() {
      destroyed = true;
      cancelBatchRender();
      if (posRaf !== null) window.cancelAnimationFrame(posRaf);
      window.removeEventListener('keydown', onGlobalKeyDown);
      window.removeEventListener('resize', schedulePosition);
      window.removeEventListener('scroll', schedulePosition);
      portal.remove();
    },
  };
}
