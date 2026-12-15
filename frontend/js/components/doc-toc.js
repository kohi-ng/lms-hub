export function stripFrontMatter(markdown) {
  const source = String(markdown ?? '').replace(/^\uFEFF/, '');
  const match = source.match(/^---\s*\r?\n[\s\S]*?\r?\n---\s*(?:\r?\n|$)/);
  return match ? source.slice(match[0].length) : source;
}

export function slugify(text) {
  return String(text ?? '')
    .replace(/[Đđ]/g, 'd')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'muc';
}

export function stripHeadingMarkup(text) {
  return String(text ?? '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\$\$?([\s\S]*?)\$\$?/g, '$1')
    .replace(/\\(?:text|mathrm|mathbf|mathit|operatorname)\{([^{}]*)\}/g, '$1')
    .replace(/\\[a-zA-Z]+\*?/g, ' ')
    .replace(/[{}*_~^]/g, ' ')
    .replace(/&(?:amp|lt|gt|quot|#39);/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractToc(markdown) {
  const source = stripFrontMatter(markdown);
  const headings = [];
  const counts = new Map();
  let inFence = false;
  let fenceChar = '';
  for (const line of source.split(/\r?\n/)) {
    const fence = line.match(/^\s{0,3}(```+|~~~+)/);
    if (fence) {
      const marker = fence[1][0];
      if (!inFence) { inFence = true; fenceChar = marker; }
      else if (marker === fenceChar) inFence = false;
      continue;
    }
    if (inFence) continue;
    const match = line.match(/^\s{0,3}(#{1,4})\s+(.+?)\s*#*\s*$/);
    if (!match) continue;
    const depth = match[1].length;
    const title = stripHeadingMarkup(match[2]);
    if (!title) continue;
    const base = slugify(title);
    const count = (counts.get(base) || 0) + 1;
    counts.set(base, count);
    headings.push({ depth, level: depth, title, id: count === 1 ? base : `${base}-${count}`, slug: count === 1 ? base : `${base}-${count}` });
  }
  return headings;
}
