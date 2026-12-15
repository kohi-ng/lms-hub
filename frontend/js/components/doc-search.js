export function normalizeForSearch(value, { diacritics = true, caseSensitive = false } = {}) {
  const source = String(value ?? '');
  let text = '';
  const map = [];
  for (let offset = 0; offset < source.length;) {
    const cp = String.fromCodePoint(source.codePointAt(offset));
    const width = cp.length;
    let normalized = cp;
    if (diacritics) {
      normalized = normalized.replace(/[Đđ]/g, (char) => char === 'Đ' ? 'D' : 'd').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    }
    if (!caseSensitive) normalized = normalized.toLocaleLowerCase();
    text += normalized;
    for (let i = 0; i < normalized.length; i += 1) map.push(offset);
    offset += width;
  }
  return { text, map, offsets: map };
}

function originalEnd(source, offset) {
  if (offset >= source.length) return source.length;
  return offset + String.fromCodePoint(source.codePointAt(offset)).length;
}

export function findMatches(haystack, needle, { diacritics = true, caseSensitive = false, maxHits = 500 } = {}) {
  const source = String(haystack ?? '');
  const hay = normalizeForSearch(source, { diacritics, caseSensitive });
  const query = normalizeForSearch(needle, { diacritics, caseSensitive }).text;
  if (query.length < 2 || !hay.text) return [];
  const requestedLimit = Number(maxHits);
  const limit = Number.isFinite(requestedLimit) ? Math.max(0, Math.min(500, requestedLimit)) : 500;
  const matches = [];
  let cursor = 0;
  while (cursor <= hay.text.length - query.length && matches.length < limit) {
    const index = hay.text.indexOf(query, cursor);
    if (index < 0) break;
    const start = hay.map[index];
    const lastOffset = hay.map[index + query.length - 1];
    const end = originalEnd(source, lastOffset);
    matches.push({ start, end });
    cursor = index + query.length;
  }
  return matches;
}

export function clearSearchHighlights(root) {
  if (!root) return;
  root.querySelectorAll('mark.doc-hit').forEach((mark) => {
    const parent = mark.parentNode;
    while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
    mark.remove();
    parent.normalize?.();
  });
}

export function highlightMatches(root, needle, options = {}) {
  clearSearchHighlights(root);
  if (!root || !String(needle ?? '').trim()) return [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue?.trim()) return NodeFilter.FILTER_REJECT;
      const parent = node.parentElement;
      if (parent?.closest('.katex, .doc-hit, script, style, .doc-toolbar, .doc-search-bar')) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const nodes = [];
  let node;
  while ((node = walker.nextNode())) nodes.push(node);
  const found = [];
  for (let nodeIndex = 0; nodeIndex < nodes.length; nodeIndex += 1) {
    const textNode = nodes[nodeIndex];
    const matches = findMatches(textNode.nodeValue, needle, { maxHits: Math.max(0, 500 - found.length), ...options });
    for (let i = matches.length - 1; i >= 0; i -= 1) {
      const match = matches[i];
      const tail = textNode.splitText(match.end);
      const selected = textNode.splitText(match.start);
      const mark = document.createElement('mark');
      mark.className = 'doc-hit';
      selected.parentNode.replaceChild(mark, selected);
      mark.appendChild(selected);
      found.push({ mark, nodeIndex, start: match.start });
      void tail;
    }
  }
  return found.sort((a, b) => a.nodeIndex - b.nodeIndex || a.start - b.start).map((entry) => entry.mark);
}

export function markCurrentHit(marks, index) {
  marks.forEach((mark, i) => mark.classList.toggle('is-current', i === index));
  const current = marks[index];
  current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  return current || null;
}
