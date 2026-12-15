import { icon } from '../icons.js';
import { escapeHtml } from '../md.js';

function cleanCell(value) { return String(value ?? '').replace(/\|/g, '\\|').trim(); }

export function buildTable(cols, rows, headers = null) {
  const columnCount = Math.max(1, Math.min(20, Math.floor(Number(cols) || 1)));
  const rowCount = Math.max(0, Math.min(50, Math.floor(Number(rows) || 0)));
  const headerCells = Array.isArray(headers)
    ? Array.from({ length: columnCount }, (_, index) => cleanCell(headers[index] || `Cột ${index + 1}`))
    : Array.from({ length: columnCount }, (_, index) => `Cột ${index + 1}`);
  const line = (cells) => `| ${cells.map((cell) => cleanCell(cell)).join(' | ')} |`;
  return [line(headerCells), line(headerCells.map(() => '---')), ...Array.from({ length: rowCount }, () => line(headerCells.map(() => '')))].join('\n');
}

export function buildIceTable() {
  return [
    '| Chất | Ban đầu | Phản ứng | Cân bằng |',
    '| --- | --- | --- | --- |',
    '| A | a | −x | a − x |',
    '| B | b | −x | b − x |',
    '| C | 0 | +x | x |',
  ].join('\n');
}

export function buildVariationTable() {
  return ['| x | −∞ |  | +∞ |', '| --- | --- | --- | --- |', '| y′ |  | 0 |  |', '| y |  | ↗  y₀  ↘ |  |'].join('\n');
}

export function isTableLine(line) {
  const text = String(line ?? '');
  return text.includes('|') && (text.match(/(?<!\\)\|/g) || []).length >= 2;
}

export function cellRanges(line) {
  const text = String(line ?? '');
  const separators = [];
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '|' && (i === 0 || text[i - 1] !== '\\')) separators.push(i);
  }
  if (separators.length < 2) return [];
  const outer = text.trimStart().startsWith('|') && text.trimEnd().endsWith('|');
  const ranges = [];
  for (let i = 0; i < separators.length - 1; i += 1) {
    const rawStart = separators[i] + 1;
    const rawEnd = separators[i + 1];
    let start = rawStart;
    let end = rawEnd;
    if (outer && i === separators.length - 2 && end === text.length - 1) { /* final boundary */ }
    while (start < end && /\s/.test(text[start])) start += 1;
    while (end > start && /\s/.test(text[end - 1])) end -= 1;
    if (start >= end && rawEnd > rawStart) start = end = Math.floor((rawStart + rawEnd) / 2);
    ranges.push({ start, end });
  }
  return ranges;
}

function linesOf(value) {
  const lines = [];
  let start = 0;
  for (let i = 0; i <= value.length; i += 1) {
    if (i === value.length || value[i] === '\n') {
      lines.push({ start, end: i, text: value.slice(start, i) });
      start = i + 1;
    }
  }
  return lines;
}

function isSeparatorRow(line) {
  const cells = cellRanges(line).map(({ start, end }) => line.slice(start, end));
  return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell));
}

export function nextCellPos(state, dir = 1) {
  const value = String(state?.value ?? '');
  const caret = Math.max(0, Math.min(value.length, Number(state?.selStart) || 0));
  const lines = linesOf(value);
  const lineIndex = lines.findIndex((line) => caret >= line.start && caret <= line.end);
  if (lineIndex < 0 || !isTableLine(lines[lineIndex].text) || isSeparatorRow(lines[lineIndex].text)) return null;
  const currentLine = lines[lineIndex];
  const ranges = cellRanges(currentLine.text);
  if (!ranges.length) return null;
  const localCaret = caret - currentLine.start;
  let cellIndex = ranges.findIndex((range) => localCaret >= range.start && localCaret <= range.end);
  if (cellIndex < 0) cellIndex = ranges.reduce((best, range, index) => Math.abs(range.start - localCaret) < Math.abs(ranges[best].start - localCaret) ? index : best, 0);

  if (dir < 0) {
    if (cellIndex > 0) return { position: currentLine.start + ranges[cellIndex - 1].start };
    for (let i = lineIndex - 1; i >= 0; i -= 1) {
      if (!isTableLine(lines[i].text) || isSeparatorRow(lines[i].text)) continue;
      const previous = cellRanges(lines[i].text);
      if (previous.length) return { position: lines[i].start + previous[previous.length - 1].start };
    }
    return { position: currentLine.start + ranges[0].start };
  }
  if (cellIndex + 1 < ranges.length) return { position: currentLine.start + ranges[cellIndex + 1].start };
  for (let i = lineIndex + 1; i < lines.length; i += 1) {
    if (!isTableLine(lines[i].text)) break;
    if (isSeparatorRow(lines[i].text)) continue;
    const next = cellRanges(lines[i].text);
    if (next.length) return { position: lines[i].start + next[0].start };
  }
  let last = lineIndex;
  while (last + 1 < lines.length && isTableLine(lines[last + 1].text)) last += 1;
  const columnCount = ranges.length;
  const row = `| ${Array.from({ length: columnCount }, () => '').join(' | ')} |`;
  let insertion = lines[last].end;
  let prefix = '';
  if (value[insertion] === '\n') insertion += 1;
  else prefix = '\n';
  const suffix = insertion < value.length && value[insertion] !== '\n' ? '\n' : '';
  const insert = `${prefix}${row}${suffix}`;
  const position = insertion + prefix.length + 2;
  return { position, edit: { from: insertion, to: insertion, insert } };
}

function formatRow(cells, widths, separator) {
  const formatted = cells.map((cell, index) => {
    if (separator) {
      const left = cell.trimStart().startsWith(':');
      const right = cell.trimEnd().endsWith(':');
      const dashes = '-'.repeat(Math.max(3, widths[index] - Number(left) - Number(right)));
      return `${left ? ':' : ''}${dashes}${right ? ':' : ''}`;
    }
    return cell.trim().padEnd(widths[index], ' ');
  });
  return `| ${formatted.join(' | ')} |`;
}

export function formatTable(text) {
  const lines = String(text ?? '').split('\n');
  const output = [...lines];
  let i = 0;
  while (i < lines.length) {
    if (!isTableLine(lines[i])) { i += 1; continue; }
    const start = i;
    while (i < lines.length && isTableLine(lines[i])) i += 1;
    const end = i;
    const rows = lines.slice(start, end).map((line) => cellRanges(line).map(({ start: a, end: b }) => line.slice(a, b).trim()));
    const cols = Math.max(...rows.map((row) => row.length));
    const widths = Array.from({ length: cols }, (_, col) => Math.max(3, ...rows.map((row) => (row[col] || '').replace(/^:|-|:$/g, '').length)));
    rows.forEach((row, offset) => {
      while (row.length < cols) row.push('');
      output[start + offset] = formatRow(row, widths, row.every((cell) => /^:?-{3,}:?$/.test(cell)));
    });
  }
  return output.join('\n');
}

export function mountTableKit(editor) {
  const textarea = editor.getTextarea();
  const button = document.createElement('button');
  button.className = 'btn btn-sm table-open-btn';
  button.type = 'button';
  button.innerHTML = `${icon('table')} Bảng`;
  button.setAttribute('aria-haspopup', 'dialog');
  button.setAttribute('aria-expanded', 'false');
  editor.getSlot('insert')?.append(button);
  const popover = document.createElement('section');
  popover.className = 'table-popover';
  popover.hidden = true;
  popover.setAttribute('role', 'dialog');
  popover.setAttribute('aria-label', 'Chèn bảng Markdown');
  document.body.append(popover);
  const status = document.createElement('span');
  status.className = 'chip chip-accent table-status-chip';
  status.textContent = 'Bảng: Tab = ô kế';
  status.hidden = true;
  editor.getSlot('status')?.append(status);
  let cols = 1;
  let rows = 1;

  function close() {
    popover.hidden = true;
    popover.classList.remove('ui3-popover-open');
    button.setAttribute('aria-expanded', 'false');
    button.focus();
  }
  function render() {
    popover.innerHTML = `
      <div class="table-popover-head"><strong>Chèn bảng Markdown</strong><button class="btn btn-sm" type="button" data-close aria-label="Đóng">×</button></div>
      <div class="table-grid-label" data-grid-label>${cols} cột × ${rows} hàng</div>
      <div class="table-grid" role="grid" aria-label="Chọn kích thước bảng">${Array.from({ length: 8 }, (_, r) => Array.from({ length: 6 }, (_, c) => `<button type="button" role="gridcell" class="table-grid-cell ${r < rows && c < cols ? 'selected' : ''}" data-cols="${c + 1}" data-rows="${r + 1}" aria-label="${c + 1} cột, ${r + 1} hàng"></button>`).join('')).join('')}</div>
      <div class="table-samples"><button class="btn btn-sm" type="button" data-sample="ice">Bảng ICE</button><button class="btn btn-sm" type="button" data-sample="variation">Bảng biến thiên</button></div>
      <div class="table-note small muted">Trong bảng: Tab sang ô kế · Shift+Tab lùi · Enter thêm hàng · Dùng \\vert hoặc \\mid trong công thức</div>
      <button class="btn btn-block" type="button" data-format>Căn bảng (Alt+Shift+F)</button>`;
    popover.querySelector('[data-close]').addEventListener('click', close);
    popover.querySelectorAll('.table-grid-cell').forEach((cell) => {
      const choose = () => { cols = Number(cell.dataset.cols); rows = Number(cell.dataset.rows); popover.querySelectorAll('.table-grid-cell').forEach((el) => el.classList.toggle('selected', Number(el.dataset.cols) <= cols && Number(el.dataset.rows) <= rows)); popover.querySelector('[data-grid-label]').textContent = `${cols} cột × ${rows} hàng`; };
      cell.addEventListener('pointerenter', choose);
      cell.addEventListener('focus', choose);
      cell.addEventListener('click', () => insert(buildTable(cols, rows)));
    });
    popover.querySelector('[data-sample="ice"]').addEventListener('click', () => insert(buildIceTable()));
    popover.querySelector('[data-sample="variation"]').addEventListener('click', () => insert(buildVariationTable()));
    popover.querySelector('[data-format]').addEventListener('click', () => { const text = formatTable(textarea.value); editor.applyEdit({ edit: { from: 0, to: textarea.value.length, insert: text }, selStart: textarea.selectionStart, selEnd: textarea.selectionEnd }); close(); });
  }
  function place() {
    if (window.innerWidth < 700) { popover.style.top = ''; popover.style.left = ''; return; }
    const rect = button.getBoundingClientRect();
    popover.style.left = `${Math.max(8, Math.min(window.innerWidth - 310, rect.left))}px`;
    popover.style.top = `${Math.max(8, Math.min(window.innerHeight - 400, rect.bottom + 6))}px`;
  }
  function open() { popover.hidden = false; popover.classList.add('ui3-popover-open'); button.setAttribute('aria-expanded', 'true'); place(); render(); }
  function insert(markdown) {
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const text = `${start > 0 && textarea.value[start - 1] !== '\n' ? '\n' : ''}${markdown}\n`;
    editor.applyEdit({ edit: { from: start, to: end, insert: text }, selStart: start + text.length, selEnd: start + text.length });
    close();
    textarea.focus();
  }
  function currentLine() {
    const caret = textarea.selectionStart;
    const from = textarea.value.lastIndexOf('\n', caret - 1) + 1;
    const to = textarea.value.indexOf('\n', caret);
    return { from, to: to < 0 ? textarea.value.length : to, text: textarea.value.slice(from, to < 0 ? textarea.value.length : to) };
  }
  function updateStatus() { status.hidden = !isTableLine(currentLine().text); }
  function onTab(e) {
    const next = nextCellPos({ value: textarea.value, selStart: textarea.selectionStart, selEnd: textarea.selectionEnd }, e.shiftKey ? -1 : 1);
    if (!next) return false;
    if (next.edit) editor.applyEdit({ edit: next.edit, selStart: next.position, selEnd: next.position });
    else textarea.setSelectionRange(next.position, next.position);
    return true;
  }
  function onKeyDown(e) {
    if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey && isTableLine(currentLine().text)) {
      e.preventDefault();
      const line = currentLine();
      const cols = cellRanges(line.text).length;
      const row = `| ${Array.from({ length: cols }, () => '').join(' | ')} |`;
      const insertAt = line.to;
      const insert = `\n${row}`;
      editor.applyEdit({ edit: { from: insertAt, to: insertAt, insert }, selStart: insertAt + 3, selEnd: insertAt + 3 });
      return true;
    }
    if (e.altKey && e.shiftKey && e.key.toLowerCase() === 'f' && !document.querySelector('.wb-overlay, .modal-backdrop')) {
      e.preventDefault();
      const formatted = formatTable(textarea.value);
      editor.applyEdit({ edit: { from: 0, to: textarea.value.length, insert: formatted }, selStart: textarea.selectionStart, selEnd: textarea.selectionEnd });
      return true;
    }
    return false;
  }
  function onWindowKey(e) { if (!popover.hidden && e.key === 'Escape') close(); }
  function onClick(e) { e.stopPropagation(); if (popover.hidden) open(); else close(); }
  function onOutside(e) { if (!popover.hidden && !popover.contains(e.target) && e.target !== button) close(); }
  const offTab = editor.setTabHandler(onTab);
  const offKey = editor.onKeyDown(onKeyDown);
  const offInput = editor.onInput(updateStatus);
  button.addEventListener('click', onClick);
  textarea.addEventListener('click', updateStatus);
  textarea.addEventListener('keyup', updateStatus);
  document.addEventListener('pointerdown', onOutside);
  window.addEventListener('keydown', onWindowKey);
  updateStatus();
  return {
    destroy() {
      offTab(); offKey(); offInput();
      button.removeEventListener('click', onClick);
      textarea.removeEventListener('click', updateStatus);
      textarea.removeEventListener('keyup', updateStatus);
      document.removeEventListener('pointerdown', onOutside);
      window.removeEventListener('keydown', onWindowKey);
      status.remove(); popover.remove(); button.remove();
    },
  };
}
