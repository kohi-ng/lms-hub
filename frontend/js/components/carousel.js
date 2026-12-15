// Single-row sticky question carousel rail (scroll-snap, edge fade, pure math helpers)

import { icon } from '../icons.js';
import { escapeHtml } from '../md.js';

/** Pure helper: return index whose center is closest to viewportCenter. */
export function computeCenterIndex(itemCenters, viewportCenter) {
  if (!Array.isArray(itemCenters) || itemCenters.length === 0) return 0;
  let bestIdx = 0;
  let bestDist = Infinity;
  for (let i = 0; i < itemCenters.length; i += 1) {
    const d = Math.abs(itemCenters[i] - viewportCenter);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/** Pure helper: normalized distance [0..2] from viewport center for --d CSS variable. */
export function computeItemDistance(itemCenter, viewportCenter, stepWidth = 76) {
  const step = Math.max(24, Number(stepWidth) || 76);
  return Math.min(2, Math.abs(itemCenter - viewportCenter) / step);
}

/**
 * Mount the carousel rail once inside `mountEl`.
 * Items = [{ id, label, isSubmit?, answered?, hasMedia? }, ...].
 */
export function createQuestionCarousel(mountEl, { items, initialIndex = 0, onSelect, overviewButton = null }) {
  let activeIndex = Math.max(0, Math.min(initialIndex, items.length - 1));
  let isProgrammatic = false;
  let lastUserRailInteraction = 0;
  let progTimer = null;
  let settleTimer = null;
  let rafId = null;

  const overviewHtml = overviewButton
    ? `<span class="q-rail-sep" aria-hidden="true"></span><button class="q-rail-arrow q-rail-overview" id="rail-overview-btn" type="button" aria-haspopup="dialog" aria-expanded="false" aria-label="Xem tất cả câu hỏi" title="${escapeHtml(overviewButton.title || 'Tất cả câu hỏi (Alt+Q)')}">${icon('windowGrid')}</button>`
    : '';

  mountEl.innerHTML = `
    <div class="q-rail">
      <button class="q-rail-arrow" id="rail-prev-btn" type="button" aria-label="Câu trước">${icon('chevronLeft')}</button>
      <div class="q-rail-viewport">
        <div class="q-rail-track" id="rail-track" role="tablist" aria-label="Điều hướng câu hỏi"></div>
      </div>
      <button class="q-rail-arrow" id="rail-next-btn" type="button" aria-label="Câu sau">${icon('chevronRight')}</button>
      ${overviewHtml}
    </div>
  `;

  const railEl = mountEl.querySelector('.q-rail');
  const prevBtn = mountEl.querySelector('#rail-prev-btn');
  const nextBtn = mountEl.querySelector('#rail-next-btn');
  const overviewBtn = mountEl.querySelector('#rail-overview-btn');
  const track = mountEl.querySelector('#rail-track');

  // Build item buttons ONCE
  const btnEls = items.map((item, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.role = 'tab';
    btn.className = item.isSubmit ? 'q-rail-item q-rail-submit' : 'q-rail-item';
    btn.dataset.idx = String(idx);
    btn.dataset.itemId = item.id;
    btn.setAttribute('aria-selected', idx === activeIndex ? 'true' : 'false');
    btn.innerHTML = item.isSubmit
      ? `${icon('check')} <span>${escapeHtml(item.label)}</span>`
      : `<span>${escapeHtml(item.label)}</span><span class="q-rail-dot" aria-hidden="true"></span>`;
    btn.addEventListener('click', () => {
      goTo(idx, true);
    });
    track.appendChild(btn);
    return btn;
  });

  function updateArrowStates() {
    prevBtn.disabled = activeIndex <= 0;
    nextBtn.disabled = activeIndex >= items.length - 1;
  }

  function updateItemDistances() {
    rafId = null;
    const rect = track.getBoundingClientRect();
    if (rect.width <= 0) return;
    const viewportCenter = rect.left + rect.width / 2;
    const stepW = btnEls[0] ? Math.max(64, btnEls[0].offsetWidth + 10) : 76;

    btnEls.forEach((btn) => {
      const br = btn.getBoundingClientRect();
      const center = br.left + br.width / 2;
      const d = computeItemDistance(center, viewportCenter, stepW);
      btn.style.setProperty('--d', d.toFixed(3));
    });
  }

  function scheduleDistanceUpdate() {
    if (rafId !== null) return;
    rafId = window.requestAnimationFrame(updateItemDistances);
  }

  function getCenteredIndex() {
    const rect = track.getBoundingClientRect();
    const viewportCenter = rect.left + rect.width / 2;
    const centers = btnEls.map((btn) => {
      const br = btn.getBoundingClientRect();
      return br.left + br.width / 2;
    });
    return computeCenterIndex(centers, viewportCenter);
  }

  function applyActiveClasses(idx) {
    btnEls.forEach((btn, i) => {
      const isAct = i === idx;
      btn.classList.toggle('is-active', isAct);
      btn.setAttribute('aria-selected', isAct ? 'true' : 'false');
      btn.tabIndex = isAct ? 0 : -1;
    });
    updateArrowStates();
  }

  function scrollCenterTo(idx, smooth = true) {
    const target = btnEls[idx];
    if (!target) return;
    const targetScroll = target.offsetLeft - track.clientWidth / 2 + target.offsetWidth / 2;
    isProgrammatic = true;
    if (progTimer) window.clearTimeout(progTimer);
    track.scrollTo({ left: Math.max(0, targetScroll), behavior: smooth ? 'smooth' : 'auto' });
    progTimer = window.setTimeout(() => {
      isProgrammatic = false;
      scheduleDistanceUpdate();
    }, smooth ? 320 : 40);
  }

  function goTo(idx, emit = true) {
    const clamped = Math.max(0, Math.min(idx, items.length - 1));
    const prev = activeIndex;
    lastUserRailInteraction = 0;
    activeIndex = clamped;
    applyActiveClasses(activeIndex);
    scrollCenterTo(activeIndex, true);
    scheduleDistanceUpdate();
    if (emit && prev !== activeIndex && typeof onSelect === 'function') {
      onSelect(activeIndex, prev);
    }
  }

  function onScrollSettled() {
    if (isProgrammatic) return;
    if (track.scrollWidth <= track.clientWidth + 4) {
      scheduleDistanceUpdate();
      return;
    }
    if (Date.now() - lastUserRailInteraction > 1500) {
      scheduleDistanceUpdate();
      return;
    }
    const centered = getCenteredIndex();
    if (centered !== activeIndex) {
      const prev = activeIndex;
      activeIndex = centered;
      applyActiveClasses(activeIndex);
      if (typeof onSelect === 'function') {
        onSelect(activeIndex, prev);
      }
    }
    scheduleDistanceUpdate();
  }

  function handleScroll() {
    scheduleDistanceUpdate();
    if (settleTimer) window.clearTimeout(settleTimer);
    settleTimer = window.setTimeout(onScrollSettled, 130);
  }

  function handleScrollEnd() {
    if (settleTimer) {
      window.clearTimeout(settleTimer);
      settleTimer = null;
    }
    onScrollSettled();
  }

  function handleKeyDown(e) {
    const tag = (e.target?.tagName || '').toLowerCase();
    if (tag === 'textarea' || tag === 'input' || tag === 'select' || e.target?.isContentEditable) return;
    // Ignore when fullscreen board overlay, modal, or ui3 popover is open
    if (document.querySelector('.wb-overlay, .modal-backdrop, .ui3-popover-open')) return;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      if (activeIndex > 0) goTo(activeIndex - 1, true);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      if (activeIndex < items.length - 1) goTo(activeIndex + 1, true);
    }
  }

  prevBtn.addEventListener('click', () => {
    if (activeIndex > 0) goTo(activeIndex - 1, true);
  });
  nextBtn.addEventListener('click', () => {
    if (activeIndex < items.length - 1) goTo(activeIndex + 1, true);
  });
  if (overviewBtn && typeof overviewButton?.onClick === 'function') {
    overviewBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      overviewButton.onClick();
    });
  }

  function markUserRailInteraction() {
    lastUserRailInteraction = Date.now();
  }
  track.addEventListener('pointerdown', markUserRailInteraction, { passive: true });
  track.addEventListener('touchstart', markUserRailInteraction, { passive: true });
  track.addEventListener('wheel', markUserRailInteraction, { passive: true });
  track.addEventListener('scroll', handleScroll, { passive: true });
  if ('onscrollend' in window) {
    track.addEventListener('scrollend', handleScrollEnd, { passive: true });
  }
  window.addEventListener('resize', scheduleDistanceUpdate);
  window.addEventListener('keydown', handleKeyDown);

  function syncStates(updatedItems) {
    updatedItems.forEach((u, i) => {
      const btn = btnEls[i];
      if (!btn || u.isSubmit) return;
      btn.classList.toggle('is-answered', Boolean(u.answered));
      btn.classList.toggle('has-media', Boolean(u.hasMedia));
    });
  }

  applyActiveClasses(activeIndex);
  syncStates(items);
  // Center initial item after layout paint
  window.requestAnimationFrame(() => {
    scrollCenterTo(activeIndex, false);
    updateItemDistances();
  });

  return {
    goTo,
    getIndex: () => activeIndex,
    getOverviewButton: () => overviewBtn,
    getRailEl: () => railEl,
    focusActiveItem: () => btnEls[activeIndex]?.focus?.(),
    syncStates,
    destroy() {
      if (progTimer) window.clearTimeout(progTimer);
      if (settleTimer) window.clearTimeout(settleTimer);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      track.removeEventListener('pointerdown', markUserRailInteraction);
      track.removeEventListener('touchstart', markUserRailInteraction);
      track.removeEventListener('wheel', markUserRailInteraction);
      track.removeEventListener('scroll', handleScroll);
      if ('onscrollend' in window) track.removeEventListener('scrollend', handleScrollEnd);
      window.removeEventListener('resize', scheduleDistanceUpdate);
      window.removeEventListener('keydown', handleKeyDown);
    },
  };
}
