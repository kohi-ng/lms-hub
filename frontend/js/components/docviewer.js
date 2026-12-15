import { escapeHtml, renderSafeMarkdown } from '../md.js';
import { resolveRelUrl } from '../api.js';
import { icon } from '../icons.js';
import { clearSearchHighlights, findMatches, highlightMatches, markCurrentHit } from './doc-search.js';
import { extractToc, stripFrontMatter } from './doc-toc.js';

export function mountDocViewer(container, { markdown = '', title = 'Tài liệu', url = '', scrollContainer = null } = {}) {
  const source = stripFrontMatter(markdown);
  const toc = extractToc(source);
  const targetScroll = scrollContainer || container;
  let currentIndex = 0;
  let currentHits = [];
  let searchTimer = null;
  let spyFrame = null;
  let destroyed = false;

  container.innerHTML = `
    <section class="doc-viewer">
      <div class="doc-toolbar" aria-label="Công cụ tài liệu">
        ${toc.length >= 3 ? `<button class="btn btn-sm" type="button" data-toc-toggle aria-expanded="false">${icon('list')} Mục lục</button>` : ''}
        <button class="doc-current-heading" type="button" data-current-heading>${escapeHtml(title)}</button>
        <button class="btn btn-sm" type="button" data-search-open title="Tìm trong tài liệu (Ctrl+F)">${icon('search')} Tìm</button>
        ${url ? `<a class="btn btn-sm" href="${escapeHtml(resolveRelUrl(url))}" target="_blank" rel="noopener">${icon('external')} Mở tab mới</a>` : ''}
      </div>
      <nav class="doc-toc-menu" data-toc-menu aria-label="Mục lục tài liệu" hidden>${toc.map((item) => `<button class="doc-toc-item" type="button" data-heading-id="${escapeHtml(item.id)}" style="--toc-depth:${item.depth}">${escapeHtml(item.title)}</button>`).join('')}</nav>
      <div class="doc-search-bar" data-search-bar hidden>
        <input data-search-input type="search" aria-label="Tìm trong tài liệu" placeholder="Tìm từ hoặc cụm từ" />
        <span class="doc-search-count" data-search-count>0/0</span>
        <button class="btn btn-sm" type="button" data-prev aria-label="Kết quả trước">▲</button>
        <button class="btn btn-sm" type="button" data-next aria-label="Kết quả sau">▼</button>
        <button class="btn btn-sm doc-case-toggle" type="button" data-case aria-pressed="false" title="Phân biệt chữ hoa chữ thường">Aa</button>
        <span class="doc-search-note">Không tìm trong công thức</span>
        <button class="btn btn-sm" type="button" data-search-close aria-label="Đóng tìm kiếm">×</button>
      </div>
      <div class="doc-markdown md-body"></div>
    </section>`;

  const tocMenu = container.querySelector('[data-toc-menu]');
  const tocToggle = container.querySelector('[data-toc-toggle]');
  const currentHeading = container.querySelector('[data-current-heading]');
  const searchBar = container.querySelector('[data-search-bar]');
  const searchInput = container.querySelector('[data-search-input]');
  const searchCount = container.querySelector('[data-search-count]');
  const caseButton = container.querySelector('[data-case]');
  const markdownEl = container.querySelector('.doc-markdown');
  renderSafeMarkdown(markdownEl, source);
  const renderedHeadings = [...markdownEl.querySelectorAll('h1,h2,h3,h4')];
  renderedHeadings.forEach((heading, index) => {
    const item = toc[index];
    if (item) heading.id = item.id;
  });
  currentHeading.textContent = toc[0]?.title || title;

  function updateCurrentHeading() {
    spyFrame = null;
    if (destroyed || !renderedHeadings.length) return;
    const top = targetScroll.getBoundingClientRect().top + 48;
    let active = renderedHeadings[0];
    for (const heading of renderedHeadings) {
      if (heading.getBoundingClientRect().top <= top) active = heading;
      else break;
    }
    currentHeading.textContent = active.textContent || title;
  }
  function scheduleSpy() {
    if (spyFrame !== null) return;
    spyFrame = requestAnimationFrame(updateCurrentHeading);
  }
  function goToHeading(id) {
    const heading = markdownEl.querySelector(`#${CSS.escape(id)}`);
    if (!heading) return;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    heading.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
    currentHeading.textContent = heading.textContent || title;
    if (tocMenu) tocMenu.hidden = true;
    tocToggle?.setAttribute('aria-expanded', 'false');
    tocMenu?.classList.remove('ui3-popover-open');
    tocToggle?.focus();
  }
  function refreshSearch() {
    if (!searchInput || destroyed) return;
    clearSearchHighlights(markdownEl);
    currentHits = highlightMatches(markdownEl, searchInput.value, { diacritics: true, caseSensitive: caseButton.getAttribute('aria-pressed') === 'true', maxHits: 500 });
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
    if (tocMenu) { tocMenu.hidden = true; tocToggle?.setAttribute('aria-expanded', 'false'); tocMenu.classList.remove('ui3-popover-open'); }
    searchBar.hidden = false;
    searchInput.focus();
    searchInput.select();
  }
  function closeSearch() {
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = null;
    searchBar.hidden = true;
    searchInput.value = '';
    clearSearchHighlights(markdownEl);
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
      tocMenu.hidden = true;
      tocToggle?.setAttribute('aria-expanded', 'false');
      tocMenu.classList.remove('ui3-popover-open');
      tocToggle?.focus();
      return;
    }
    if (searchBar.hidden) return;
    if (e.key === 'Escape') { e.preventDefault(); closeSearch(); }
    else if (target === searchInput && e.key === 'Enter') { e.preventDefault(); moveSearch(e.shiftKey ? -1 : 1); }
  }
  function onTocToggle() {
    if (!tocMenu || !tocToggle) return;
    tocMenu.hidden = !tocMenu.hidden;
    tocToggle.setAttribute('aria-expanded', tocMenu.hidden ? 'false' : 'true');
    tocMenu.classList.toggle('ui3-popover-open', !tocMenu.hidden);
    if (!tocMenu.hidden) tocMenu.querySelector('.doc-toc-item')?.focus();
  }
  function onTocMenuClick(e) {
    const item = e.target.closest('[data-heading-id]');
    if (item) goToHeading(item.dataset.headingId);
  }
  function onCurrentHeadingClick() { if (tocToggle) onTocToggle(); }
  function onOutsidePointer(e) {
    if (tocMenu && !tocMenu.hidden && !container.contains(e.target)) {
      tocMenu.hidden = true;
      tocToggle?.setAttribute('aria-expanded', 'false');
      tocMenu.classList.remove('ui3-popover-open');
      tocToggle?.focus();
    }
  }
  function onCaseClick() {
    const active = caseButton.getAttribute('aria-pressed') !== 'true';
    caseButton.setAttribute('aria-pressed', active ? 'true' : 'false');
    caseButton.classList.toggle('active', active);
    refreshSearch();
  }

  tocToggle?.addEventListener('click', onTocToggle);
  currentHeading.addEventListener('click', onCurrentHeadingClick);
  tocMenu?.addEventListener('click', onTocMenuClick);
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
    toc,
    destroy() {
      destroyed = true;
      if (searchTimer) clearTimeout(searchTimer);
      if (spyFrame !== null) cancelAnimationFrame(spyFrame);
      clearSearchHighlights(markdownEl);
      tocToggle?.removeEventListener('click', onTocToggle);
      currentHeading.removeEventListener('click', onCurrentHeadingClick);
      tocMenu?.removeEventListener('click', onTocMenuClick);
      searchInput?.removeEventListener('input', scheduleSearch);
      caseButton?.removeEventListener('click', onCaseClick);
      document.removeEventListener('keydown', onDocumentKeyDown);
      document.removeEventListener('pointerdown', onOutsidePointer);
      targetScroll.removeEventListener('scroll', scheduleSpy);
    },
  };
}
