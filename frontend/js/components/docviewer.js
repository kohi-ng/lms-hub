import { escapeHtml, renderSafeMarkdown } from '../md.js';
import { resolveRelUrl } from '../api.js';
import { icon } from '../icons.js';
import { clearSearchHighlights, highlightMatches, markCurrentHit } from './doc-search.js';
import {
  buildPdfPageUrl,
  extractToc,
  filterTocItems,
  normalizeCustomToc,
  resolveMarkdownTarget,
  stripFrontMatter,
} from './doc-toc.js';

function flashElement(el) {
  if (!el) return;
  el.classList.remove('doc-jump-flash');
  void el.offsetWidth;
  el.classList.add('doc-jump-flash');
  window.setTimeout(() => el.classList.remove('doc-jump-flash'), 1700);
}

/**
 * Shared searchable, collapsible TOC menu controller used by both mountDocViewer and mountPdfViewer.
 */
function createTocMenuWidget({ menuEl, toggleBtn, items, isCustom, activeId = null, onSelect }) {
  const collapsed = new Set();
  let filterQuery = '';
  let currentActiveId = activeId;
  let allItems = items || [];

  function isHiddenByCollapse(item) {
    if (filterQuery.trim()) return false;
    return (item.pathIds || []).some((pid) => collapsed.has(pid));
  }

  function render() {
    const filtered = filterTocItems(allItems, filterQuery);
    const showFilter = allItems.length >= 6;
    const prevFocusFilter = document.activeElement?.matches?.('[data-toc-filter]');
    const selStart = prevFocusFilter ? document.activeElement.selectionStart : 0;

    const listHtml = filtered.length
      ? filtered
          .filter((item) => !isHiddenByCollapse(item))
          .map((item) => {
            const isCol = collapsed.has(item.id);
            const activeCls = item.id === currentActiveId ? ' is-active' : '';
            const badge =
              item.page !== null && item.page !== undefined
                ? `tr. ${item.page}`
                : item.line !== null && item.line !== undefined
                  ? `d. ${item.line}`
                  : '';
            const badgeTitle =
              item.page !== null && item.page !== undefined && item.pdfPage && item.pdfPage !== item.page
                ? `Trang sách ${item.page} (PDF trang ${item.pdfPage})`
                : badge;
            return `
              <div class="doc-toc-row${activeCls}" style="--toc-depth:${item.depth || 1}">
                ${
                  item.hasChildren
                    ? `<button class="doc-toc-chevron ${isCol ? 'is-collapsed' : ''}" type="button" data-toc-collapse="${escapeHtml(item.id)}" aria-label="${isCol ? 'Mở nhánh' : 'Thu gọn nhánh'}">${icon('chevronRight')}</button>`
                    : '<span class="doc-toc-spacer" aria-hidden="true"></span>'
                }
                <button class="doc-toc-item" type="button" data-toc-id="${escapeHtml(item.id)}">
                  <span class="doc-toc-item-main">
                    <span class="doc-toc-item-title">${escapeHtml(item.title)}</span>
                    ${item.note ? `<span class="doc-toc-note">${escapeHtml(item.note)}</span>` : ''}
                  </span>
                  ${badge ? `<span class="doc-toc-badge" title="${escapeHtml(badgeTitle)}">${escapeHtml(badge)}</span>` : ''}
                </button>
              </div>`;
          })
          .join('')
      : '<div class="small muted" style="padding:10px 8px">Không tìm thấy mục nào phù hợp.</div>';

    menuEl.innerHTML = `
      <div class="doc-toc-head">
        <span class="small muted">${isCustom ? 'Mục lục JSON' : 'Mục lục tự động'} (${allItems.length})</span>
      </div>
      ${showFilter ? `<div class="doc-toc-filter-wrap"><input class="doc-toc-filter" data-toc-filter type="search" value="${escapeHtml(filterQuery)}" placeholder="Lọc mục lục..." aria-label="Lọc mục lục" /></div>` : ''}
      <div class="doc-toc-list">${listHtml}</div>
    `;

    const filterInput = menuEl.querySelector('[data-toc-filter]');
    if (filterInput) {
      filterInput.addEventListener('input', (e) => {
        filterQuery = e.target.value;
        render();
      });
      if (prevFocusFilter) {
        filterInput.focus();
        const caret = Math.min(filterInput.value.length, selStart ?? filterInput.value.length);
        filterInput.setSelectionRange(caret, caret);
      }
    }
  }

  function onMenuClick(e) {
    const colBtn = e.target.closest('[data-toc-collapse]');
    if (colBtn) {
      e.preventDefault();
      e.stopPropagation();
      const cid = colBtn.dataset.tocCollapse;
      if (collapsed.has(cid)) collapsed.delete(cid);
      else collapsed.add(cid);
      render();
      return;
    }
    const itemBtn = e.target.closest('[data-toc-id]');
    if (!itemBtn) return;
    const item = allItems.find((it) => it.id === itemBtn.dataset.tocId);
    if (!item) return;
    const hasDestination = Boolean(item.page || item.anchor || item.heading || item.match || item.line || !isCustom);
    if (!hasDestination && item.hasChildren) {
      if (collapsed.has(item.id)) collapsed.delete(item.id);
      else collapsed.add(item.id);
      render();
      return;
    }
    currentActiveId = item.id;
    onSelect?.(item);
    render();
  }

  menuEl.addEventListener('click', onMenuClick);
  render();

  return {
    setItems(nextItems, nextCustom) {
      allItems = nextItems || [];
      isCustom = Boolean(nextCustom);
      collapsed.clear();
      filterQuery = '';
      render();
    },
    setActive(id) {
      if (currentActiveId === id) return;
      currentActiveId = id;
      menuEl.querySelectorAll('.doc-toc-row').forEach((row) => {
        const btn = row.querySelector('[data-toc-id]');
        row.classList.toggle('is-active', btn?.dataset.tocId === id);
      });
    },
    open() {
      const toolbarEl = menuEl.parentElement?.querySelector('.doc-toolbar');
      if (toolbarEl && toolbarEl.offsetHeight > 0) {
        menuEl.style.top = `${toolbarEl.offsetHeight + 4}px`;
      }
      menuEl.hidden = false;
      toggleBtn?.setAttribute('aria-expanded', 'true');
      menuEl.classList.add('ui3-popover-open');
      const focusTarget = menuEl.querySelector('[data-toc-filter]') || menuEl.querySelector('.doc-toc-item');
      focusTarget?.focus();
    },
    close({ restoreFocus = false } = {}) {
      menuEl.hidden = true;
      toggleBtn?.setAttribute('aria-expanded', 'false');
      menuEl.classList.remove('ui3-popover-open');
      if (restoreFocus) toggleBtn?.focus();
    },
    destroy() {
      menuEl.removeEventListener('click', onMenuClick);
    },
  };
}

export function mountDocViewer(
  container,
  {
    markdown = '',
    plainText = null,
    title = 'Tài liệu',
    url = '',
    scrollContainer = null,
    customToc = null,
    onManageToc = null,
  } = {}
) {
  const isPlain = typeof plainText === 'string';
  const source = isPlain ? plainText : stripFrontMatter(markdown);
  const autoToc = isPlain ? [] : extractToc(source);
  let normalizedCustom = normalizeCustomToc(customToc);
  let activeTocItems = normalizedCustom ? normalizedCustom.items : autoToc;
  let usingCustom = Boolean(normalizedCustom);

  const targetScroll = scrollContainer || container;
  let currentIndex = 0;
  let currentHits = [];
  let searchTimer = null;
  let spyFrame = null;
  let destroyed = false;

  const showTocButton = usingCustom ? activeTocItems.length >= 1 : activeTocItems.length >= 2;
  const displayTitle = normalizedCustom?.title || title;

  container.innerHTML = `
    <section class="doc-viewer">
      <div class="doc-toolbar" aria-label="Công cụ tài liệu">
        <button class="btn btn-sm" type="button" data-toc-toggle aria-expanded="false" ${showTocButton ? '' : 'hidden'}>
          ${icon('list')} Mục lục${usingCustom ? ' <span class="doc-toc-tag">JSON</span>' : ''}
        </button>
        <button class="doc-current-heading" type="button" data-current-heading>${escapeHtml(displayTitle)}</button>
        <button class="btn btn-sm" type="button" data-search-open title="Tìm trong tài liệu (Ctrl+F)">${icon('search')} Tìm</button>
        ${typeof onManageToc === 'function' ? `<button class="btn btn-sm" type="button" data-toc-manage title="Nạp hoặc chỉnh sửa mục lục JSON">${icon('edit')} JSON</button>` : ''}
        ${url ? `<a class="btn btn-sm" href="${escapeHtml(resolveRelUrl(url))}" target="_blank" rel="noopener">${icon('external')} Mở tab mới</a>` : ''}
      </div>
      <nav class="doc-toc-menu" data-toc-menu aria-label="Mục lục tài liệu" hidden></nav>
      <div class="doc-search-bar" data-search-bar hidden>
        <input data-search-input type="search" aria-label="Tìm trong tài liệu" placeholder="Tìm từ hoặc cụm từ" />
        <span class="doc-search-count" data-search-count>0/0</span>
        <button class="btn btn-sm" type="button" data-prev aria-label="Kết quả trước">▲</button>
        <button class="btn btn-sm" type="button" data-next aria-label="Kết quả sau">▼</button>
        <button class="btn btn-sm doc-case-toggle" type="button" data-case aria-pressed="false" title="Phân biệt chữ hoa chữ thường">Aa</button>
        <span class="doc-search-note">Không tìm trong công thức</span>
        <button class="btn btn-sm" type="button" data-search-close aria-label="Đóng tìm kiếm">×</button>
      </div>
      <div class="${isPlain ? 'doc-plain-body' : 'doc-markdown md-body'}"></div>
    </section>`;

  const tocMenu = container.querySelector('[data-toc-menu]');
  const tocToggle = container.querySelector('[data-toc-toggle]');
  const tocManageBtn = container.querySelector('[data-toc-manage]');
  const currentHeading = container.querySelector('[data-current-heading]');
  const searchBar = container.querySelector('[data-search-bar]');
  const searchInput = container.querySelector('[data-search-input]');
  const searchCount = container.querySelector('[data-search-count]');
  const caseButton = container.querySelector('[data-case]');
  const contentEl = container.querySelector(isPlain ? '.doc-plain-body' : '.doc-markdown');

  let renderedHeadings = [];
  if (isPlain) {
    const lines = source.split(/\r?\n/);
    contentEl.innerHTML = lines
      .map(
        (line, idx) =>
          `<div class="doc-plain-line" data-line="${idx + 1}"><span class="doc-line-no">${idx + 1}</span><span class="doc-line-text">${escapeHtml(line || ' ')}</span></div>`
      )
      .join('');
  } else {
    renderSafeMarkdown(contentEl, source);
    renderedHeadings = [...contentEl.querySelectorAll('h1,h2,h3,h4')];
    renderedHeadings.forEach((heading, index) => {
      const item = autoToc[index];
      if (item) heading.id = item.id;
    });
  }

  const headingDescriptors = renderedHeadings.map((el, index) => ({
    id: el.id,
    text: el.textContent || '',
    el,
    index,
  }));

  currentHeading.textContent = activeTocItems[0]?.title || displayTitle;

  function scrollIntoViewSmooth(el) {
    if (!el) return;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
  }

  function jumpToItem(item) {
    if (!item) return;
    let targetEl = null;

    if (item.line) {
      targetEl = contentEl.querySelector(`[data-line="${item.line}"]`);
      if (!targetEl && !isPlain) {
        const blocks = [...contentEl.children];
        if (blocks.length) {
          targetEl = blocks[Math.min(blocks.length - 1, Math.max(0, item.line - 1))];
        }
      }
    }

    if (!targetEl && item.match) {
      clearSearchHighlights(contentEl);
      const hits = highlightMatches(contentEl, item.match, { diacritics: true, caseSensitive: false, maxHits: 10 });
      if (hits.length) {
        targetEl = hits[0];
        scrollIntoViewSmooth(targetEl);
        flashElement(targetEl);
        window.setTimeout(() => {
          if (!destroyed && searchBar.hidden) clearSearchHighlights(contentEl);
        }, 2200);
      }
    }

    if (!targetEl && headingDescriptors.length) {
      const resolved = resolveMarkdownTarget(item, headingDescriptors);
      if (resolved?.el) {
        targetEl = resolved.el;
      }
    }

    if (targetEl && !item.match) {
      scrollIntoViewSmooth(targetEl);
      flashElement(targetEl);
    }

    currentHeading.textContent = item.title || displayTitle;
    tocWidget.setActive(item.id);
    tocWidget.close({ restoreFocus: true });
  }

  const tocWidget = createTocMenuWidget({
    menuEl: tocMenu,
    toggleBtn: tocToggle,
    items: activeTocItems,
    isCustom: usingCustom,
    activeId: activeTocItems[0]?.id || null,
    onSelect: jumpToItem,
  });

  function updateCurrentHeading() {
    spyFrame = null;
    if (destroyed || !renderedHeadings.length || usingCustom) return;
    const top = targetScroll.getBoundingClientRect().top + 48;
    let active = renderedHeadings[0];
    for (const heading of renderedHeadings) {
      if (heading.getBoundingClientRect().top <= top) active = heading;
      else break;
    }
    currentHeading.textContent = active.textContent || displayTitle;
    if (active.id) tocWidget.setActive(active.id);
  }
  function scheduleSpy() {
    if (spyFrame !== null) return;
    spyFrame = requestAnimationFrame(updateCurrentHeading);
  }

  function refreshSearch() {
    if (!searchInput || destroyed) return;
    clearSearchHighlights(contentEl);
    currentHits = highlightMatches(contentEl, searchInput.value, {
      diacritics: true,
      caseSensitive: caseButton.getAttribute('aria-pressed') === 'true',
      maxHits: 500,
    });
    currentIndex = 0;
    updateSearchCount();
    markCurrentHit(currentHits, currentIndex);
  }
  function updateSearchCount() {
    if (searchCount) searchCount.textContent = currentHits.length ? `${currentIndex + 1}/${currentHits.length}` : '0/0';
  }
  function scheduleSearch() {
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { searchTimer = null; refreshSearch(); }, 120);
  }
  function moveSearch(delta) {
    if (!currentHits.length) return;
    currentIndex = (currentIndex + delta + currentHits.length) % currentHits.length;
    markCurrentHit(currentHits, currentIndex);
    updateSearchCount();
  }
  function openSearch() {
    tocWidget.close();
    searchBar.hidden = false;
    searchInput.focus();
    searchInput.select();
  }
  function closeSearch() {
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = null;
    searchBar.hidden = true;
    searchInput.value = '';
    clearSearchHighlights(contentEl);
    currentHits = [];
    updateSearchCount();
    container.querySelector('[data-search-open]')?.focus();
  }
  function onDocumentKeyDown(e) {
    const target = e.target;
    const paneHasFocus = document.activeElement?.closest('.ref-pane');
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f' && paneHasFocus && container.closest('.ref-pane')) {
      e.preventDefault();
      openSearch();
      return;
    }
    if (e.key === 'Escape' && tocMenu && !tocMenu.hidden) {
      e.preventDefault();
      tocWidget.close({ restoreFocus: true });
      return;
    }
    if (searchBar.hidden) return;
    if (e.key === 'Escape') { e.preventDefault(); closeSearch(); }
    else if (target === searchInput && e.key === 'Enter') { e.preventDefault(); moveSearch(e.shiftKey ? -1 : 1); }
  }
  function onTocToggle() {
    if (tocToggle.hidden) return;
    if (tocMenu.hidden) tocWidget.open();
    else tocWidget.close();
  }
  function onCurrentHeadingClick() {
    if (!tocToggle.hidden) onTocToggle();
  }
  function onOutsidePointer(e) {
    if (tocMenu && !tocMenu.hidden && !container.contains(e.target)) {
      tocWidget.close();
    }
  }
  function onCaseClick() {
    const active = caseButton.getAttribute('aria-pressed') !== 'true';
    caseButton.setAttribute('aria-pressed', active ? 'true' : 'false');
    caseButton.classList.toggle('active', active);
    refreshSearch();
  }
  function setCustomToc(nextCustom) {
    normalizedCustom = normalizeCustomToc(nextCustom);
    usingCustom = Boolean(normalizedCustom);
    activeTocItems = normalizedCustom ? normalizedCustom.items : autoToc;
    const visible = usingCustom ? activeTocItems.length >= 1 : activeTocItems.length >= 2;
    tocToggle.hidden = !visible;
    tocToggle.innerHTML = `${icon('list')} Mục lục${usingCustom ? ' <span class="doc-toc-tag">JSON</span>' : ''}`;
    tocWidget.setItems(activeTocItems, usingCustom);
    currentHeading.textContent = activeTocItems[0]?.title || normalizedCustom?.title || title;
  }

  tocToggle?.addEventListener('click', onTocToggle);
  currentHeading.addEventListener('click', onCurrentHeadingClick);
  tocManageBtn?.addEventListener('click', () => {
    tocWidget.close();
    onManageToc?.(setCustomToc);
  });
  container.querySelector('[data-search-open]')?.addEventListener('click', openSearch);
  container.querySelector('[data-search-close]')?.addEventListener('click', closeSearch);
  container.querySelector('[data-prev]')?.addEventListener('click', () => moveSearch(-1));
  container.querySelector('[data-next]')?.addEventListener('click', () => moveSearch(1));
  caseButton?.addEventListener('click', onCaseClick);
  searchInput?.addEventListener('input', scheduleSearch);
  document.addEventListener('keydown', onDocumentKeyDown);
  document.addEventListener('pointerdown', onOutsidePointer);
  targetScroll.addEventListener('scroll', scheduleSpy, { passive: true });
  scheduleSpy();

  return {
    toc: activeTocItems,
    setCustomToc,
    goToItem(id) {
      const found = activeTocItems.find((it) => it.id === id);
      if (found) jumpToItem(found);
    },
    destroy() {
      destroyed = true;
      if (searchTimer) clearTimeout(searchTimer);
      if (spyFrame !== null) cancelAnimationFrame(spyFrame);
      clearSearchHighlights(contentEl);
      tocWidget.destroy();
      tocToggle?.removeEventListener('click', onTocToggle);
      currentHeading.removeEventListener('click', onCurrentHeadingClick);
      searchInput?.removeEventListener('input', scheduleSearch);
      caseButton?.removeEventListener('click', onCaseClick);
      document.removeEventListener('keydown', onDocumentKeyDown);
      document.removeEventListener('pointerdown', onOutsidePointer);
      targetScroll.removeEventListener('scroll', scheduleSpy);
    },
  };
}

/**
 * Interactive PDF viewer with custom JSON Table of Contents, page jump, and fresh-iframe navigation.
 */
export function mountPdfViewer(
  container,
  {
    url = '',
    title = 'Tài liệu PDF',
    customToc = null,
    height = '68dvh',
    onManageToc = null,
  } = {}
) {
  const baseUrl = resolveRelUrl(url);
  let normalizedCustom = normalizeCustomToc(customToc);
  let activeTocItems = normalizedCustom ? normalizedCustom.items : [];
  let currentPdfPage = activeTocItems.find((it) => it.pdfPage)?.pdfPage || 1;
  let currentLabel = normalizedCustom?.title || title;

  container.innerHTML = `
    <section class="doc-viewer doc-pdf-viewer">
      <div class="doc-toolbar" aria-label="Công cụ PDF">
        <button class="btn btn-sm" type="button" data-toc-toggle aria-expanded="false" ${activeTocItems.length ? '' : 'hidden'}>
          ${icon('list')} Mục lục <span class="doc-toc-tag">JSON</span>
        </button>
        <button class="doc-current-heading" type="button" data-current-heading>${escapeHtml(currentLabel)}</button>
        <form class="doc-page-jump" data-page-form>
          <label class="small muted" for="doc-pdf-page-in">Trang</label>
          <input id="doc-pdf-page-in" class="doc-page-input" data-page-input type="number" min="1" max="50000" value="${currentPdfPage}" aria-label="Số trang PDF" />
          <button class="btn btn-sm" type="submit">Đi</button>
        </form>
        ${typeof onManageToc === 'function' ? `<button class="btn btn-sm" type="button" data-toc-manage title="Nạp hoặc chỉnh sửa mục lục JSON">${icon('edit')} ${activeTocItems.length ? 'JSON' : '+ Mục lục'}</button>` : ''}
        <a class="btn btn-sm" data-pdf-external href="${escapeHtml(buildPdfPageUrl(baseUrl, currentPdfPage))}" target="_blank" rel="noopener">${icon('external')} Mở tab mới</a>
      </div>
      <nav class="doc-toc-menu" data-toc-menu aria-label="Mục lục PDF" hidden></nav>
      <div class="doc-pdf-host" data-pdf-host style="--pdf-h:${escapeHtml(height)}"></div>
    </section>
  `;

  const tocMenu = container.querySelector('[data-toc-menu]');
  const tocToggle = container.querySelector('[data-toc-toggle]');
  const tocManageBtn = container.querySelector('[data-toc-manage]');
  const currentHeading = container.querySelector('[data-current-heading]');
  const pageForm = container.querySelector('[data-page-form]');
  const pageInput = container.querySelector('[data-page-input]');
  const externalLink = container.querySelector('[data-pdf-external]');
  const pdfHost = container.querySelector('[data-pdf-host]');

  function mountFrame(pdfPage) {
    const targetPage = Math.max(1, Math.floor(Number(pdfPage) || 1));
    currentPdfPage = targetPage;
    if (pageInput) pageInput.value = String(targetPage);
    const navUrl = buildPdfPageUrl(baseUrl, targetPage);
    if (externalLink) externalLink.href = navUrl;

    // Recreate iframe on navigation so Chrome/Firefox PDF viewers always jump to the new #page=N.
    const iframe = document.createElement('iframe');
    iframe.className = 'doc-pdf-frame';
    iframe.title = `${title} — trang ${targetPage}`;
    iframe.src = navUrl;
    pdfHost.replaceChildren(iframe);
  }

  function jumpToTocItem(item) {
    if (!item) return;
    const targetPage = item.pdfPage || item.page || 1;
    currentLabel = item.page ? `${item.title} · tr. ${item.page}` : item.title;
    currentHeading.textContent = currentLabel;
    mountFrame(targetPage);
    tocWidget.setActive(item.id);
    tocWidget.close({ restoreFocus: true });
  }

  const tocWidget = createTocMenuWidget({
    menuEl: tocMenu,
    toggleBtn: tocToggle,
    items: activeTocItems,
    isCustom: true,
    activeId: activeTocItems[0]?.id || null,
    onSelect: jumpToTocItem,
  });

  function setCustomToc(nextCustom) {
    normalizedCustom = normalizeCustomToc(nextCustom);
    activeTocItems = normalizedCustom ? normalizedCustom.items : [];
    tocToggle.hidden = activeTocItems.length === 0;
    if (tocManageBtn) {
      tocManageBtn.innerHTML = `${icon('edit')} ${activeTocItems.length ? 'JSON' : '+ Mục lục'}`;
    }
    tocWidget.setItems(activeTocItems, true);
    currentLabel = normalizedCustom?.title || title;
    currentHeading.textContent = currentLabel;
  }

  function onTocToggle() {
    if (tocToggle.hidden) return;
    if (tocMenu.hidden) tocWidget.open();
    else tocWidget.close();
  }
  function onCurrentClick() {
    if (!tocToggle.hidden) onTocToggle();
  }
  function onPageSubmit(e) {
    e.preventDefault();
    const rawPage = Number(pageInput.value);
    if (!Number.isFinite(rawPage) || rawPage < 1) return;
    const offset = normalizedCustom?.pageOffset || 0;
    const targetPdfPage = Math.max(1, Math.floor(rawPage) + offset);
    currentLabel = offset ? `${title} · tr. ${Math.floor(rawPage)} (PDF ${targetPdfPage})` : `${title} · tr. ${targetPdfPage}`;
    currentHeading.textContent = currentLabel;
    mountFrame(targetPdfPage);
  }
  function onDocumentKeyDown(e) {
    if (e.key === 'Escape' && tocMenu && !tocMenu.hidden) {
      e.preventDefault();
      tocWidget.close({ restoreFocus: true });
    }
  }
  function onOutsidePointer(e) {
    if (tocMenu && !tocMenu.hidden && !container.contains(e.target)) {
      tocWidget.close();
    }
  }

  tocToggle?.addEventListener('click', onTocToggle);
  currentHeading.addEventListener('click', onCurrentClick);
  pageForm?.addEventListener('submit', onPageSubmit);
  tocManageBtn?.addEventListener('click', () => {
    tocWidget.close();
    onManageToc?.(setCustomToc);
  });
  document.addEventListener('keydown', onDocumentKeyDown);
  document.addEventListener('pointerdown', onOutsidePointer);

  mountFrame(currentPdfPage);

  return {
    goToPage(pdfPage) {
      mountFrame(pdfPage);
    },
    setCustomToc,
    destroy() {
      tocWidget.destroy();
      tocToggle?.removeEventListener('click', onTocToggle);
      currentHeading.removeEventListener('click', onCurrentClick);
      pageForm?.removeEventListener('submit', onPageSubmit);
      document.removeEventListener('keydown', onDocumentKeyDown);
      document.removeEventListener('pointerdown', onOutsidePointer);
      pdfHost.replaceChildren();
    },
  };
}
