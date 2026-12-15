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

export function normalizeFold(text) {
  return String(text ?? '')
    .replace(/[Đđ]/g, 'd')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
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
    headings.push({
      depth,
      level: depth,
      title,
      id: count === 1 ? base : `${base}-${count}`,
      slug: count === 1 ? base : `${base}-${count}`,
      anchor: count === 1 ? base : `${base}-${count}`,
      parentId: null,
      pathIds: [],
      hasChildren: false,
    });
  }
  return headings;
}

export const TOC_TEMPLATES = {
  pdf: {
    schema_version: '1.0',
    title: 'Mục lục tài liệu PDF',
    page_offset: 0,
    items: [
      {
        title: 'Chương 1. Tổng quan',
        page: 1,
        children: [
          { title: '1.1 Khái niệm cơ bản', page: 2 },
          { title: '1.2 Ví dụ minh họa', page: 4, note: 'Trọng tâm' },
        ],
      },
      {
        title: 'Chương 2. Bài tập áp dụng',
        page: 6,
      },
    ],
  },
  markdown: {
    schema_version: '1.0',
    title: 'Mục lục bài giảng',
    items: [
      {
        title: '1. Định luật tác dụng khối lượng',
        heading: '1. Định luật tác dụng khối lượng',
      },
      {
        title: '2. Phương trình điều kiện proton (ĐKP)',
        heading: '2. Phương trình điều kiện proton (ĐKP)',
        children: [
          {
            title: 'Ví dụ muối lưỡng tính',
            match: 'Với muối lưỡng tính',
            note: 'Xem nhanh công thức gần đúng',
          },
        ],
      },
    ],
  },
};

export function normalizeCustomToc(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.items) || raw.items.length === 0) {
    return null;
  }
  const pageOffset = Number.isInteger(raw.page_offset) ? raw.page_offset : 0;
  const title = typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : '';
  const flat = [];
  const counts = new Map();

  function allocId(preferred, fallbackTitle) {
    const base = typeof preferred === 'string' && preferred.trim() ? preferred.trim() : slugify(fallbackTitle);
    const n = (counts.get(base) || 0) + 1;
    counts.set(base, n);
    return n === 1 ? base : `${base}-${n}`;
  }

  function walk(nodes, depth, parentId, ancestors) {
    if (!Array.isArray(nodes) || depth > 5) return;
    for (const node of nodes) {
      if (!node || typeof node !== 'object') continue;
      const itemTitle = typeof node.title === 'string' ? node.title.trim() : '';
      if (!itemTitle) continue;
      const id = allocId(node.id, itemTitle);
      const rawLevel = Number.isInteger(node.level)
        ? node.level
        : Number.isInteger(node.depth)
          ? node.depth
          : depth;
      const effDepth = Math.max(1, Math.min(5, depth > 1 ? Math.max(depth, rawLevel) : rawLevel));
      const bookPage = Number.isInteger(node.page) && node.page >= 1 ? node.page : null;
      const pdfPage = bookPage !== null ? Math.max(1, bookPage + pageOffset) : null;
      const children = Array.isArray(node.children) ? node.children.filter((c) => c && typeof c === 'object' && typeof c.title === 'string' && c.title.trim()) : [];
      const entry = {
        id,
        title: itemTitle,
        depth: effDepth,
        level: effDepth,
        page: bookPage,
        pdfPage,
        anchor: typeof node.anchor === 'string' && node.anchor.trim() ? node.anchor.trim() : null,
        heading: typeof node.heading === 'string' && node.heading.trim() ? node.heading.trim() : null,
        match: typeof node.match === 'string' && node.match.trim() ? node.match.trim() : null,
        line: Number.isInteger(node.line) && node.line >= 1 ? node.line : null,
        note: typeof node.note === 'string' && node.note.trim() ? node.note.trim() : null,
        hasChildren: children.length > 0,
        parentId,
        pathIds: [...ancestors],
      };
      flat.push(entry);
      if (children.length > 0) {
        walk(children, effDepth + 1, id, [...ancestors, id]);
      }
    }
  }

  walk(raw.items, 1, null, []);
  if (!flat.length) return null;

  return {
    title,
    pageOffset,
    target: typeof raw.target === 'string' ? raw.target : null,
    items: flat,
  };
}

export function filterTocItems(flatItems, query) {
  if (!Array.isArray(flatItems)) return [];
  const q = normalizeFold(query);
  if (!q) return flatItems;
  const keepIds = new Set();
  for (const item of flatItems) {
    const hay = normalizeFold(`${item.title} ${item.note || ''} ${item.page ? `tr ${item.page}` : ''}`);
    if (hay.includes(q)) {
      keepIds.add(item.id);
      for (const anc of item.pathIds || []) keepIds.add(anc);
    }
  }
  return flatItems.filter((item) => keepIds.has(item.id));
}

export function resolveMarkdownTarget(item, headings) {
  if (!item || !Array.isArray(headings) || !headings.length) return null;
  if (item.anchor) {
    const exact = headings.find((h) => h.id === item.anchor);
    if (exact) return exact;
    const slugA = slugify(item.anchor);
    const bySlug = headings.find((h) => h.id === slugA || slugify(h.text) === slugA);
    if (bySlug) return bySlug;
  }
  if (item.heading) {
    const want = normalizeFold(item.heading);
    const exactText = headings.find((h) => normalizeFold(h.text) === want);
    if (exactText) return exactText;
    const subText = headings.find((h) => normalizeFold(h.text).includes(want) || want.includes(normalizeFold(h.text)));
    if (subText) return subText;
    const slugH = slugify(item.heading);
    const bySlug = headings.find((h) => h.id === slugH || slugify(h.text) === slugH);
    if (bySlug) return bySlug;
  }
  if (!item.match && !item.line && !item.page) {
    const wantTitle = normalizeFold(item.title);
    const exactTitle = headings.find((h) => normalizeFold(h.text) === wantTitle);
    if (exactTitle) return exactTitle;
    const slugT = slugify(item.title);
    const bySlug = headings.find((h) => h.id === slugT || slugify(h.text) === slugT);
    if (bySlug) return bySlug;
  }
  return null;
}

export function buildPdfPageUrl(baseUrl, pdfPage) {
  const pageNum = Math.max(1, Math.floor(Number(pdfPage) || 1));
  const raw = String(baseUrl || '').split('#')[0];
  const [pathPart, queryPart = ''] = raw.split('?');
  const params = new URLSearchParams(queryPart);
  params.set('p', String(pageNum));
  return `${pathPart}?${params.toString()}#page=${pageNum}`;
}

export function parseTocJsonText(rawText) {
  const trimmed = String(rawText ?? '').trim();
  if (!trimmed) {
    return { valid: false, errors: ['Vui lòng nhập hoặc chọn tệp JSON mục lục.'], normalized: null, count: 0 };
  }
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    return { valid: false, errors: [`Lỗi cú pháp JSON: ${err.message}`], normalized: null, count: 0 };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { valid: false, errors: ['Mục lục JSON phải là một object hợp lệ.'], normalized: null, count: 0 };
  }
  const errors = [];
  if (parsed.schema_version !== undefined && parsed.schema_version !== '1.0') {
    errors.push('schema_version phải là "1.0".');
  }
  if (parsed.page_offset !== undefined && (!Number.isInteger(parsed.page_offset) || parsed.page_offset < -500 || parsed.page_offset > 500)) {
    errors.push('page_offset phải là số nguyên trong [-500, 500].');
  }
  if (!Array.isArray(parsed.items) || parsed.items.length === 0) {
    errors.push('Trường items bắt buộc và phải có ít nhất 1 mục.');
  }
  const normalized = errors.length === 0 ? normalizeCustomToc(parsed) : null;
  if (!errors.length && !normalized) {
    errors.push('Không tìm thấy mục hợp lệ nào trong items (mỗi mục cần trường title).');
  }
  if (normalized && normalized.items.length > 500) {
    errors.push('Tổng số mục lục vượt quá giới hạn 500 mục.');
  }
  return {
    valid: errors.length === 0 && Boolean(normalized),
    errors,
    normalized,
    count: normalized ? normalized.items.length : 0,
  };
}
