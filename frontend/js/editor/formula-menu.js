import { icon } from '../icons.js';
import { escapeHtml } from '../md.js';
import { FORMULA_CATALOG, listFormulaItems } from './formula-catalog.js';
import { adjustSnippetStops, nextSnippetStop, parseSnippet, replaceFirstSnippetStop } from './snippets.js';

const RECENT_KEY = 'lms_formula_recent_v1';
const ALL_ITEMS = listFormulaItems();
const BY_ID = new Map(ALL_ITEMS.map((item) => [item.id, item]));
const PREVIEW_CACHE = new Map();

function normalize(text) {
  return String(text ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

export function mountFormulaMenu(editor) {
  const textarea = editor.getTextarea();
  const button = document.createElement('button');
  button.className = 'btn btn-sm formula-open-btn';
  button.type = 'button';
  button.innerHTML = `${icon('sigma')} Công thức`;
  button.setAttribute('aria-haspopup', 'dialog');
  button.setAttribute('aria-expanded', 'false');
  editor.getSlot('insert')?.append(button);

  const popover = document.createElement('section');
  popover.className = 'formula-popover';
  popover.hidden = true;
  popover.setAttribute('role', 'dialog');
  popover.setAttribute('aria-label', 'Chèn công thức');
  document.body.append(popover);

  let groupId = FORMULA_CATALOG[0].id;
  let topicId = FORMULA_CATALOG[0].topics[0].id;
  let mobileLevel = 0;
  let intentTimer = null;
  let session = null;
  let destroyed = false;

  function currentGroup() { return FORMULA_CATALOG.find((group) => group.id === groupId) || FORMULA_CATALOG[0]; }
  function currentTopic() { return currentGroup().topics.find((topic) => topic.id === topicId) || currentGroup().topics[0]; }
  function loadRecent() {
    try { return (JSON.parse(localStorage.getItem(RECENT_KEY) || '[]') || []).filter((id) => BY_ID.has(id)).slice(0, 8); }
    catch (_err) { return []; }
  }
  function saveRecent(id) {
    const recent = [id, ...loadRecent().filter((entry) => entry !== id)].slice(0, 8);
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(recent)); } catch (_err) { /* storage can be disabled */ }
  }
  function previewTex(item) {
    if (PREVIEW_CACHE.has(item.id)) return PREVIEW_CACHE.get(item.id);
    const raw = parseSnippet(item.tex).text;
    let html = `<code>${escapeHtml(raw)}</code>`;
    if (typeof window.katex?.renderToString === 'function') {
      try { html = window.katex.renderToString(raw, { throwOnError: false, strict: false }); }
      catch (_err) { html = `<code>${escapeHtml(raw)}</code>`; }
    }
    PREVIEW_CACHE.set(item.id, html);
    return html;
  }
  function itemsForSearch(query) {
    const q = normalize(query);
    if (!q) return [];
    return ALL_ITEMS.filter((item) => normalize(`${item.label} ${item.tex} ${item.groupLabel} ${item.topicLabel}`).includes(q));
  }
  function renderRecent() {
    const recent = loadRecent().map((id) => BY_ID.get(id)).filter(Boolean);
    if (!recent.length) return '';
    return `<div class="formula-recent"><strong>Gần đây</strong>${recent.map((item) => `<button class="formula-recent-item" type="button" data-formula="${item.id}">${escapeHtml(item.label)}</button>`).join('')}</div>`;
  }
  function renderItemButtons(items, withContext = false) {
    if (!items.length) return '<div class="small muted formula-empty">Không tìm thấy công thức phù hợp.</div>';
    return `<div class="formula-item-list">${items.map((item) => `
      <button class="formula-item" type="button" data-formula="${item.id}" tabindex="-1">
        <span class="formula-item-label">${escapeHtml(item.label)}${withContext ? `<small>${escapeHtml(item.groupLabel)} · ${escapeHtml(item.topicLabel)}</small>` : ''}</span>
        <span class="formula-item-preview">${previewTex(item)}</span>
      </button>`).join('')}</div>`;
  }
  function renderDesktop(search = '') {
    const groups = FORMULA_CATALOG.map((group) => `<button type="button" class="formula-nav-item ${group.id === groupId ? 'active' : ''}" data-group="${group.id}">${escapeHtml(group.label)}</button>`).join('');
    const topics = currentGroup().topics.map((topic) => `<button type="button" class="formula-nav-item ${topic.id === topicId ? 'active' : ''}" data-topic="${topic.id}">${escapeHtml(topic.label)}</button>`).join('');
    const q = search.trim();
    const itemContent = q ? renderItemButtons(itemsForSearch(q), true) : renderItemButtons(currentTopic().items.map((item) => ({ ...item, groupLabel: currentGroup().label, topicLabel: currentTopic().label })));
    return `<div class="formula-miller">
      <div class="formula-col formula-groups" aria-label="Nhóm công thức">${groups}</div>
      <div class="formula-col formula-topics" aria-label="Chuyên đề">${topics}</div>
      <div class="formula-col formula-items" aria-label="Công thức">${itemContent}</div>
    </div>`;
  }
  function renderMobile(search = '') {
    const q = search.trim();
    if (q) return `<div class="formula-mobile-results"><div class="formula-breadcrumb"><span>Kết quả tìm kiếm</span></div>${renderItemButtons(itemsForSearch(q), true)}</div>`;
    if (mobileLevel === 0) return `<div class="formula-mobile-list">${FORMULA_CATALOG.map((group) => `<button class="formula-nav-item" type="button" data-group="${group.id}">${escapeHtml(group.label)} ${icon('chevronRight')}</button>`).join('')}</div>`;
    if (mobileLevel === 1) return `<div class="formula-mobile-list"><div class="formula-breadcrumb"><button type="button" data-back>‹ Nhóm</button><strong>${escapeHtml(currentGroup().label)}</strong></div>${currentGroup().topics.map((topic) => `<button class="formula-nav-item" type="button" data-topic="${topic.id}">${escapeHtml(topic.label)} ${icon('chevronRight')}</button>`).join('')}</div>`;
    return `<div class="formula-mobile-list"><div class="formula-breadcrumb"><button type="button" data-back>‹ Chuyên đề</button><strong>${escapeHtml(currentGroup().label)} › ${escapeHtml(currentTopic().label)}</strong></div>${renderItemButtons(currentTopic().items.map((item) => ({ ...item, groupLabel: currentGroup().label, topicLabel: currentTopic().label })))}</div>`;
  }
  function render() {
    const search = popover.querySelector('[data-search]')?.value || '';
    const keepSearchFocus = document.activeElement?.matches?.('[data-search]') || false;
    const searchSelection = keepSearchFocus ? popover.querySelector('[data-search]').selectionStart : 0;
    const mobile = window.innerWidth < 700;
    popover.innerHTML = `
      <div class="formula-popover-head"><strong>Chèn công thức</strong><button class="btn btn-sm" type="button" data-close aria-label="Đóng">×</button></div>
      <label class="formula-search">Tìm kiếm<input data-search type="search" placeholder="Tên hoặc LaTeX" value="${escapeHtml(search)}" /></label>
      ${renderRecent()}
      ${mobile ? renderMobile(search) : renderDesktop(search)}
      <p class="small muted formula-help">Chèn nhanh: Alt+M · Mũi tên để duyệt · Enter để chèn</p>`;
    popover.querySelector('[data-close]').addEventListener('click', close);
    const searchInput = popover.querySelector('[data-search]');
    searchInput.addEventListener('input', () => render());
    popover.querySelectorAll('[data-group]').forEach((el) => {
      const select = () => {
        if (groupId === el.dataset.group && (window.innerWidth >= 700 || mobileLevel === 1)) return;
        groupId = el.dataset.group;
        topicId = currentGroup().topics[0].id;
        if (window.innerWidth < 700) mobileLevel = 1;
        render();
      };
      el.addEventListener('click', select);
      el.addEventListener('pointerenter', () => { if (window.innerWidth >= 700) { clearTimeout(intentTimer); intentTimer = setTimeout(select, 80); } });
    });
    popover.querySelectorAll('[data-topic]').forEach((el) => {
      const select = () => {
        if (topicId === el.dataset.topic && (window.innerWidth >= 700 || mobileLevel === 2)) return;
        topicId = el.dataset.topic;
        if (window.innerWidth < 700) mobileLevel = 2;
        render();
      };
      el.addEventListener('click', select);
      el.addEventListener('pointerenter', () => { if (window.innerWidth >= 700) { clearTimeout(intentTimer); intentTimer = setTimeout(select, 80); } });
    });
    popover.querySelector('[data-back]')?.addEventListener('click', () => { mobileLevel = Math.max(0, mobileLevel - 1); render(); });
    popover.querySelectorAll('[data-formula]').forEach((el) => el.addEventListener('click', () => insert(BY_ID.get(el.dataset.formula))));
    if (searchInput && keepSearchFocus) {
      searchInput.focus();
      const caret = Math.min(searchInput.value.length, searchSelection ?? searchInput.value.length);
      searchInput.setSelectionRange(caret, caret);
    }
  }
  function place() {
    if (window.innerWidth < 700) { popover.style.top = ''; popover.style.left = ''; return; }
    const rect = button.getBoundingClientRect();
    const width = Math.min(760, window.innerWidth - 16);
    const measuredH = popover.getBoundingClientRect().height || Math.min(window.innerHeight * 0.74, 540);
    popover.style.left = `${Math.max(8, Math.min(window.innerWidth - width - 8, rect.left - Math.max(0, width - rect.width)))}px`;
    const preferredTop = rect.bottom + 6;
    const maxTop = Math.max(8, window.innerHeight - measuredH - 8);
    popover.style.top = `${Math.max(8, Math.min(maxTop, preferredTop))}px`;
  }
  function onResize() {
    if (!popover.hidden) place();
  }
  function open() {
    popover.hidden = false;
    popover.classList.add('ui3-popover-open');
    button.setAttribute('aria-expanded', 'true');
    render();
    place();
    popover.querySelector('[data-search]')?.focus();
  }
  function close(restore = true) {
    popover.hidden = true;
    popover.classList.remove('ui3-popover-open');
    button.setAttribute('aria-expanded', 'false');
    if (restore) button.focus();
  }
  function addPrefix(stops, length) { return stops.map((stop) => ({ ...stop, start: stop.start + length, end: stop.end + length })); }
  function withinMath(pos) { return (textarea.value.slice(0, pos).match(/(?<!\\)\$\$?/g) || []).length % 2 === 1; }
  function insert(item) {
    if (!item) return;
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const selected = textarea.value.slice(start, end);
    let parsed = replaceFirstSnippetStop(parseSnippet(item.tex), selected);
    const inside = withinMath(start);
    const prefix = inside ? '' : item.block ? '$$\n' : '$';
    const suffix = inside ? '' : item.block ? '\n$$' : '$';
    parsed.stops = addPrefix(addPrefix(parsed.stops, prefix.length), start);
    const inserted = `${prefix}${parsed.text}${suffix}`;
    editor.applyEdit({ edit: { from: start, to: end, insert: inserted }, selStart: start + inserted.length, selEnd: start + inserted.length });
    saveRecent(item.id);
    const first = parsed.stops.findIndex((stop) => stop.n !== 0);
    if (first >= 0) {
      session = { stops: parsed.stops, index: first, lastValue: textarea.value };
      selectStop(session.index);
    } else {
      session = null;
      const zero = parsed.stops.find((stop) => stop.n === 0);
      const pos = zero?.start ?? start + prefix.length + parsed.text.length;
      textarea.setSelectionRange(pos, pos);
    }
    close(false);
    textarea.focus();
  }
  function selectStop(index) {
    if (!session || index < 0 || index >= session.stops.length) return;
    session.index = index;
    const stop = session.stops[index];
    textarea.focus();
    textarea.setSelectionRange(stop.start, stop.end);
    if (stop.n === 0) session = null;
  }
  function cancelSession() { session = null; }
  function onTab() {
    if (!session) return false;
    const next = nextSnippetStop(session.stops, session.index);
    if (next < 0) { cancelSession(); return false; }
    selectStop(next);
    return true;
  }
  function diff(oldText, newText) {
    let from = 0;
    while (from < oldText.length && from < newText.length && oldText[from] === newText[from]) from += 1;
    let oldEnd = oldText.length;
    let newEnd = newText.length;
    while (oldEnd > from && newEnd > from && oldText[oldEnd - 1] === newText[newEnd - 1]) { oldEnd -= 1; newEnd -= 1; }
    return { from, to: oldEnd, insertedLength: newEnd - from };
  }
  function withinSession() {
    if (!session) return true;
    const start = Math.min(...session.stops.map((stop) => stop.start));
    const end = Math.max(...session.stops.map((stop) => stop.end));
    const caret = textarea.selectionStart;
    return caret >= start - 1 && caret <= end + 1;
  }
  function onInput() {
    if (!session) return;
    session.stops = adjustSnippetStops(session.stops, { ...diff(session.lastValue, textarea.value), activeIndex: session.index });
    session.lastValue = textarea.value;
    if (!withinSession()) cancelSession();
  }
  function onKeyDown(e) { if (e.key === 'Escape' && session) cancelSession(); }
  function onSelectionChange() { if (session && document.activeElement === textarea && !withinSession()) cancelSession(); }
  function onClick() { if (popover.hidden) open(); else close(); }
  function onOutside(e) { if (!popover.hidden && !popover.contains(e.target) && e.target !== button) close(); }
  function onGlobalKey(e) {
    if (e.altKey && e.shiftKey === false && e.key.toLowerCase() === 'm' && !document.querySelector('.wb-overlay, .modal-backdrop')) {
      e.preventDefault();
      if (popover.hidden) open(); else close();
      return;
    }
    if (popover.hidden) return;
    if (e.key === 'Escape') { e.preventDefault(); close(); return; }
    const buttons = [...popover.querySelectorAll('.formula-item')];
    const active = buttons.indexOf(document.activeElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!buttons.length) return;
      e.preventDefault();
      const next = active < 0 ? 0 : (active + (e.key === 'ArrowDown' ? 1 : buttons.length - 1)) % buttons.length;
      buttons[next].focus();
    } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && window.innerWidth >= 700) {
      e.preventDefault();
      if (document.activeElement.closest('.formula-items')) popover.querySelector(e.key === 'ArrowLeft' ? '[data-topic].active' : '[data-group].active')?.focus();
      else if (document.activeElement.closest('.formula-topics')) popover.querySelector('[data-group].active')?.focus();
      else if (document.activeElement.closest('.formula-groups')) popover.querySelector('[data-topic].active')?.focus();
    } else if (e.key === 'Enter' && active >= 0) {
      e.preventDefault();
      buttons[active].click();
    } else if (e.key === 'Enter' && buttons.length && document.activeElement.matches('[data-search]')) {
      e.preventDefault();
      buttons[0].click();
    }
  }

  const offTab = editor.setTabHandler(onTab);
  const offInput = editor.onInput(onInput);
  const offKey = editor.onKeyDown(onKeyDown);
  button.addEventListener('click', onClick);
  document.addEventListener('pointerdown', onOutside);
  document.addEventListener('selectionchange', onSelectionChange);
  window.addEventListener('keydown', onGlobalKey);
  window.addEventListener('resize', onResize);
  return {
    destroy() {
      destroyed = true;
      clearTimeout(intentTimer);
      offTab(); offInput(); offKey();
      button.removeEventListener('click', onClick);
      document.removeEventListener('pointerdown', onOutside);
      document.removeEventListener('selectionchange', onSelectionChange);
      window.removeEventListener('keydown', onGlobalKey);
      window.removeEventListener('resize', onResize);
      popover.remove(); button.remove();
    },
  };
}
