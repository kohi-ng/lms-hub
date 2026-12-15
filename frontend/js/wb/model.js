// Pure Writeboard .pnote v2 data model, geometry, history & draft conflict resolution (0 DOM).

export const HOLD_MS = 550;
export const GRID = 32;
export const MAX_UNDO = 200;
export const MAX_PAGES = 20;
export const PX_PER_CM = 96 / 2.54;
export const HANDLE_PX = 9;
export const DEFAULT_SMOOTH = 0.35;

export const SWATCHES = [
  '#25283a',
  '#e11d48',
  '#f97316',
  '#eab308',
  '#16a34a',
  '#0ea5e9',
  '#2563eb',
  '#7c3aed',
  '#ffffff',
];

export const BG_COLORS = [
  { id: 'white', value: '#ffffff', label: 'Trắng' },
  { id: 'cream', value: '#fbf6e9', label: 'Kem' },
  { id: 'gray', value: '#eceef2', label: 'Xám nhạt' },
  { id: 'dark', value: '#1c1d22', label: 'Đen than' },
];

export const BG_PATTERNS = [
  { id: 'none', label: 'Trơn' },
  { id: 'grid', label: 'Lưới' },
  { id: 'dots', label: 'Chấm' },
  { id: 'lines', label: 'Dòng kẻ' },
];

export const VALID_ITEM_KINDS = new Set([
  'stroke',
  'line',
  'arrow',
  'rect',
  'ellipse',
  'text',
  'image',
  'ruler',
  'protractor',
]);

export const PAGE_FORMATS = {
  a5_portrait: { format: 'A5', orientation: 'portrait', w: 559, h: 794, label: 'A5 dọc' },
  a5_landscape: { format: 'A5', orientation: 'landscape', w: 794, h: 559, label: 'A5 ngang' },
  free: { format: 'free', orientation: 'portrait', w: 0, h: 0, label: 'Tự do (vô hạn)' },
};

export function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

export function round2(n) {
  const num = Number(n);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 100) / 100;
}

export function round3(n) {
  const num = Number(n);
  if (!Number.isFinite(num)) return 0.5;
  return Math.round(num * 1000) / 1000;
}

export function cloneJson(obj) {
  return JSON.parse(JSON.stringify(obj));
}

export function isLightColor(hex) {
  const clean = String(hex || '#ffffff').replace('#', '');
  if (clean.length !== 6 && clean.length !== 3) return true;
  const full =
    clean.length === 3
      ? clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2]
      : clean;
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  const lum = 0.299 * r + 0.587 * g + 0.114 * b;
  return lum >= 140;
}

export function pointWidth(baseWidth, pt) {
  const p = Array.isArray(pt) && pt.length >= 3 && Number.isFinite(Number(pt[2])) ? Number(pt[2]) : 0.5;
  const w = Math.max(0.5, Number(baseWidth) || 3);
  return w * (0.35 + 1.3 * clamp(p, 0, 1));
}

export function createEmptyPage(bg = null) {
  return {
    bg: {
      color: (bg && bg.color) || '#ffffff',
      pattern: (bg && bg.pattern) || 'grid',
    },
    items: [],
  };
}

export function defaultPageMeta(mode = 'a5_portrait') {
  const spec = PAGE_FORMATS[mode] || PAGE_FORMATS.a5_portrait;
  return {
    format: spec.format,
    orientation: spec.orientation,
    w: spec.w,
    h: spec.h,
  };
}

export function createEmptyDoc(meta = {}) {
  const pageMeta = meta.page ? normalizePageMeta(meta.page) : defaultPageMeta('a5_portrait');
  const mergedMeta = {
    ...meta,
    page: pageMeta,
  };
  return {
    version: 2,
    current: 0,
    meta: mergedMeta,
    pages: [createEmptyPage()],
  };
}

export function normalizePageMeta(rawPage) {
  if (!rawPage || typeof rawPage !== 'object') {
    return defaultPageMeta('a5_portrait');
  }
  const fmt = rawPage.format === 'free' ? 'free' : 'A5';
  const orientation = rawPage.orientation === 'landscape' ? 'landscape' : 'portrait';
  if (fmt === 'free') {
    return { format: 'free', orientation, w: 0, h: 0 };
  }
  const def = orientation === 'landscape' ? PAGE_FORMATS.a5_landscape : PAGE_FORMATS.a5_portrait;
  const w = Number(rawPage.w) > 0 ? Math.round(Number(rawPage.w)) : def.w;
  const h = Number(rawPage.h) > 0 ? Math.round(Number(rawPage.h)) : def.h;
  return { format: 'A5', orientation, w, h };
}

export function getPageSpec(doc) {
  const p = normalizePageMeta(doc?.meta?.page);
  return {
    ...p,
    locked: p.format === 'A5' && p.w > 0 && p.h > 0,
  };
}

export function normalizeItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (!VALID_ITEM_KINDS.has(raw.k)) return null;
  if (!Array.isArray(raw.p) || raw.p.length === 0) return null;

  const pts = [];
  for (const pt of raw.p) {
    if (!Array.isArray(pt) || pt.length < 2) continue;
    const x = round2(pt[0]);
    const y = round2(pt[1]);
    const pr = pt.length >= 3 ? round3(clamp(Number(pt[2]), 0, 1)) : 0.5;
    pts.push([x, y, pr]);
  }
  if (!pts.length) return null;

  const out = {
    k: raw.k,
    c: typeof raw.c === 'string' && raw.c ? raw.c : '#25283a',
    w: round2(Math.max(0.5, Number(raw.w) || (raw.k === 'text' ? 20 : 3))),
    a: round3(clamp(raw.a !== undefined ? Number(raw.a) : 1, 0, 1)),
    p: pts,
  };

  if (raw.h) out.h = true;
  if (raw.f) out.f = true;
  if (raw.k === 'text') {
    out.t = typeof raw.t === 'string' ? raw.t : '';
    if (raw.b) out.b = true;
    if (raw.it) out.it = true;
    if (typeof raw.ff === 'string' && raw.ff) out.ff = raw.ff;
    if (Array.isArray(raw.bx) && raw.bx.length >= 2) {
      out.bx = [round2(raw.bx[0]), round2(raw.bx[1])];
    }
  }
  if (raw.k === 'image') {
    out.i = typeof raw.i === 'string' ? raw.i : '';
  }

  // Preserve any unknown fields on items for desktop NoteStudio compatibility
  for (const key of Object.keys(raw)) {
    if (!(key in out) && key !== 'h' && key !== 'f' && key !== 'b' && key !== 'it' && key !== 'ff' && key !== 'bx') {
      out[key] = raw[key];
    }
  }
  return out;
}

export function normalizeDoc(raw, fallbackMeta = {}) {
  if (!raw || typeof raw !== 'object') {
    return createEmptyDoc(fallbackMeta);
  }

  let pagesSrc;
  if (Array.isArray(raw.pages) && raw.pages.length > 0) {
    pagesSrc = raw.pages;
  } else if (Array.isArray(raw.items)) {
    // v1 single-page document upgrade -> v2
    pagesSrc = [{ bg: raw.bg || { color: '#ffffff', pattern: 'grid' }, items: raw.items }];
  } else {
    pagesSrc = [createEmptyPage()];
  }

  const pages = pagesSrc.slice(0, MAX_PAGES).map((pg) => {
    const bgColor = pg?.bg?.color && typeof pg.bg.color === 'string' ? pg.bg.color : '#ffffff';
    const bgPattern = ['none', 'grid', 'dots', 'lines'].includes(pg?.bg?.pattern) ? pg.bg.pattern : 'grid';
    const items = Array.isArray(pg?.items) ? pg.items.map(normalizeItem).filter(Boolean) : [];
    return {
      bg: { color: bgColor, pattern: bgPattern },
      items,
    };
  });

  if (!pages.length) pages.push(createEmptyPage());

  const rawMeta = raw.meta && typeof raw.meta === 'object' ? { ...raw.meta } : {};
  const mergedMeta = {
    ...fallbackMeta,
    ...rawMeta,
    page: normalizePageMeta(rawMeta.page || fallbackMeta.page),
  };

  const cur = clamp(Math.floor(Number(raw.current) || 0), 0, pages.length - 1);
  const out = {
    version: 2,
    current: cur,
    meta: mergedMeta,
    pages,
  };

  // Preserve unknown root keys (except legacy v1 keys that were upgraded)
  for (const key of Object.keys(raw)) {
    if (!['version', 'v', 'current', 'meta', 'pages', 'items', 'bg'].includes(key)) {
      out[key] = raw[key];
    }
  }
  return out;
}

export function serializeDoc(doc) {
  const norm = normalizeDoc(doc);
  return {
    ...norm,
    version: 2,
    current: clamp(Math.floor(Number(norm.current) || 0), 0, norm.pages.length - 1),
    pages: norm.pages.map((pg) => ({
      bg: {
        color: pg.bg?.color || '#ffffff',
        pattern: pg.bg?.pattern || 'grid',
      },
      items: (pg.items || []).map(normalizeItem).filter(Boolean),
    })),
  };
}

export function countDocItems(doc) {
  if (!doc || !Array.isArray(doc.pages)) return 0;
  return doc.pages.reduce((sum, pg) => sum + (Array.isArray(pg.items) ? pg.items.length : 0), 0);
}

// ---------- Geometry ----------

export function itemBounds(item) {
  if (!item || !Array.isArray(item.p) || !item.p.length) {
    return { x: 0, y: 0, w: 0, h: 0 };
  }
  const pts = item.p;
  if (item.k === 'image') {
    const x = pts[0][0];
    const y = pts[0][1];
    const w = pts[1] ? Math.max(1, pts[1][0]) : 100;
    const h = pts[1] ? Math.max(1, pts[1][1]) : 100;
    return { x, y, w, h };
  }
  if (item.k === 'text') {
    const fs = Math.max(8, Number(item.w) || 20);
    const lines = String(item.t || '').split('\n');
    const maxChars = Math.max(1, ...lines.map((l) => l.length));
    const estW = Array.isArray(item.bx) && item.bx[0] > 0 ? item.bx[0] : Math.max(fs * 2, maxChars * fs * 0.6);
    const estH = Array.isArray(item.bx) && item.bx[1] > 0 ? item.bx[1] : Math.max(fs * 1.35, lines.length * fs * 1.35);
    return { x: pts[0][0], y: pts[0][1], w: estW, h: estH };
  }
  if (item.k === 'protractor') {
    const pc = pts[0];
    const pe = pts[1] || [pc[0] + 80, pc[1], 0.5];
    const r = Math.max(30, Math.hypot(pe[0] - pc[0], pe[1] - pc[1]));
    return { x: pc[0] - r, y: pc[1] - r, w: r * 2, h: r * 2 };
  }
  if (item.k === 'ruler') {
    const p0 = pts[0];
    const p1 = pts[1] || [p0[0] + 200, p0[1], 0.5];
    const pad = 20;
    const minX = Math.min(p0[0], p1[0]) - pad;
    const maxX = Math.max(p0[0], p1[0]) + pad;
    const minY = Math.min(p0[1], p1[1]) - pad;
    const maxY = Math.max(p0[1], p1[1]) + pad;
    return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const pt of pts) {
    if (pt[0] < minX) minX = pt[0];
    if (pt[1] < minY) minY = pt[1];
    if (pt[0] > maxX) maxX = pt[0];
    if (pt[1] > maxY) maxY = pt[1];
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

export function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-9) return Math.hypot(px - ax, py - ay);
  const t = clamp(((px - ax) * dx + (py - ay) * dy) / lenSq, 0, 1);
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

export function itemDistance(item, x, y) {
  if (!item || !Array.isArray(item.p) || !item.p.length) return Infinity;
  const k = item.k;
  const pts = item.p;
  if (k === 'stroke') {
    if (pts.length === 1) return Math.hypot(x - pts[0][0], y - pts[0][1]);
    let best = Infinity;
    for (let i = 0; i < pts.length - 1; i++) {
      const d = segDist(x, y, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]);
      if (d < best) best = d;
    }
    return best;
  }
  if (k === 'line' || k === 'arrow') {
    const p1 = pts[1] || pts[0];
    return segDist(x, y, pts[0][0], pts[0][1], p1[0], p1[1]);
  }
  if (k === 'ruler') {
    const p1 = pts[1] || [pts[0][0] + 200, pts[0][1], 0.5];
    return Math.max(0, segDist(x, y, pts[0][0], pts[0][1], p1[0], p1[1]) - 18);
  }
  if (k === 'protractor') {
    const pc = pts[0];
    const pe = pts[1] || [pc[0] + 80, pc[1], 0.5];
    const r = Math.max(30, Math.hypot(pe[0] - pc[0], pe[1] - pc[1]));
    const dCenter = Math.hypot(x - pc[0], y - pc[1]);
    return dCenter <= r ? 0 : dCenter - r;
  }
  const b = itemBounds(item);
  if (k === 'rect') {
    if (item.f && x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) return 0;
    const dTop = segDist(x, y, b.x, b.y, b.x + b.w, b.y);
    const dBot = segDist(x, y, b.x, b.y + b.h, b.x + b.w, b.y + b.h);
    const dLeft = segDist(x, y, b.x, b.y, b.x, b.y + b.h);
    const dRight = segDist(x, y, b.x + b.w, b.y, b.x + b.w, b.y + b.h);
    return Math.min(dTop, dBot, dLeft, dRight);
  }
  if (k === 'ellipse') {
    const rx = Math.max(1, b.w * 0.5);
    const ry = Math.max(1, b.h * 0.5);
    const cx = b.x + rx;
    const cy = b.y + ry;
    const norm = Math.hypot((x - cx) / rx, (y - cy) / ry);
    if (item.f && norm <= 1) return 0;
    return Math.abs(norm - 1) * Math.min(rx, ry);
  }
  // text / image: bounding box hit
  const dx = x < b.x ? b.x - x : x > b.x + b.w ? x - (b.x + b.w) : 0;
  const dy = y < b.y ? b.y - y : y > b.y + b.h ? y - (b.y + b.h) : 0;
  return Math.hypot(dx, dy);
}

export function hitTestItems(items, x, y, tol = 10) {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    const halfW = it.k === 'stroke' || it.k === 'line' || it.k === 'arrow' ? Math.max(2, (Number(it.w) || 3) * 0.5) : 0;
    if (itemDistance(it, x, y) <= tol + halfW) return i;
  }
  return -1;
}

export function normalizeRect(x1, y1, x2, y2) {
  const minX = Math.min(x1, x2);
  const minY = Math.min(y1, y2);
  return {
    x: minX,
    y: minY,
    w: Math.abs(x2 - x1),
    h: Math.abs(y2 - y1),
  };
}

export function rectsIntersect(a, b, tol = 0) {
  if (!a || !b) return false;
  return (
    a.x <= b.x + b.w + tol &&
    a.x + a.w + tol >= b.x &&
    a.y <= b.y + b.h + tol &&
    a.y + a.h + tol >= b.y
  );
}

function pointInRect(px, py, rect) {
  return px >= rect.x && px <= rect.x + rect.w && py >= rect.y && py <= rect.y + rect.h;
}

function segmentsCross(ax, ay, bx, by, cx, cy, dx, dy) {
  const ccw = (p1x, p1y, p2x, p2y, p3x, p3y) => (p3y - p1y) * (p2x - p1x) - (p2y - p1y) * (p3x - p1x);
  const d1 = ccw(ax, ay, bx, by, cx, cy);
  const d2 = ccw(ax, ay, bx, by, dx, dy);
  const d3 = ccw(cx, cy, dx, dy, ax, ay);
  const d4 = ccw(cx, cy, dx, dy, bx, by);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
    return true;
  }
  const onSeg = (p1x, p1y, p2x, p2y, qx, qy) =>
    qx >= Math.min(p1x, p2x) - 1e-6 &&
    qx <= Math.max(p1x, p2x) + 1e-6 &&
    qy >= Math.min(p1y, p2y) - 1e-6 &&
    qy <= Math.max(p1y, p2y) + 1e-6;
  if (Math.abs(d1) < 1e-6 && onSeg(ax, ay, bx, by, cx, cy)) return true;
  if (Math.abs(d2) < 1e-6 && onSeg(ax, ay, bx, by, dx, dy)) return true;
  if (Math.abs(d3) < 1e-6 && onSeg(cx, cy, dx, dy, ax, ay)) return true;
  if (Math.abs(d4) < 1e-6 && onSeg(cx, cy, dx, dy, bx, by)) return true;
  return false;
}

export function segmentIntersectsRect(ax, ay, bx, by, rect) {
  if (!rect) return false;
  if (pointInRect(ax, ay, rect) || pointInRect(bx, by, rect)) return true;
  const rx1 = rect.x;
  const ry1 = rect.y;
  const rx2 = rect.x + rect.w;
  const ry2 = rect.y + rect.h;
  return (
    segmentsCross(ax, ay, bx, by, rx1, ry1, rx2, ry1) ||
    segmentsCross(ax, ay, bx, by, rx2, ry1, rx2, ry2) ||
    segmentsCross(ax, ay, bx, by, rx2, ry2, rx1, ry2) ||
    segmentsCross(ax, ay, bx, by, rx1, ry2, rx1, ry1)
  );
}

export function itemIntersectsRect(item, rect) {
  if (!item || !rect || !Array.isArray(item.p) || !item.p.length) return false;
  const tol = item.k === 'stroke' || item.k === 'line' || item.k === 'arrow' ? Math.max(2, (Number(item.w) || 3) * 0.5) : 0;
  const b = itemBounds(item);
  if (!rectsIntersect(b, rect, tol)) return false;

  const expanded = tol > 0
    ? { x: rect.x - tol, y: rect.y - tol, w: rect.w + tol * 2, h: rect.h + tol * 2 }
    : rect;

  if (item.k === 'stroke') {
    const pts = item.p;
    if (pts.length === 1) return pointInRect(pts[0][0], pts[0][1], expanded);
    for (let i = 0; i < pts.length - 1; i++) {
      if (segmentIntersectsRect(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], expanded)) {
        return true;
      }
    }
    return false;
  }

  if (item.k === 'line' || item.k === 'arrow') {
    const p1 = item.p[1] || item.p[0];
    return segmentIntersectsRect(item.p[0][0], item.p[0][1], p1[0], p1[1], expanded);
  }

  if (item.k === 'ruler') {
    const p1 = item.p[1] || [item.p[0][0] + 200, item.p[0][1], 0.5];
    const rulerRect = { x: rect.x - 18, y: rect.y - 18, w: rect.w + 36, h: rect.h + 36 };
    return segmentIntersectsRect(item.p[0][0], item.p[0][1], p1[0], p1[1], rulerRect);
  }

  return true;
}

export function findItemsInRect(items, rect) {
  if (!Array.isArray(items) || !rect) return [];
  const hits = [];
  for (let i = 0; i < items.length; i++) {
    if (itemIntersectsRect(items[i], rect)) hits.push(i);
  }
  return hits;
}

export function groupBounds(items) {
  if (!Array.isArray(items) || !items.length) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const it of items) {
    const b = itemBounds(it);
    minX = Math.min(minX, b.x);
    minY = Math.min(minY, b.y);
    maxX = Math.max(maxX, b.x + b.w);
    maxY = Math.max(maxY, b.y + b.h);
  }
  if (!Number.isFinite(minX)) return null;
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

export function isPointInPage(x, y, pageSpec) {
  if (!pageSpec || !pageSpec.locked) return true;
  return x >= 0 && y >= 0 && x <= pageSpec.w && y <= pageSpec.h;
}

export function clampPointToPage(x, y, pageSpec) {
  if (!pageSpec || !pageSpec.locked) return [x, y];
  return [clamp(x, 0, pageSpec.w), clamp(y, 0, pageSpec.h)];
}

export function clampMoveDelta(bounds, dx, dy, pageSpec) {
  if (!pageSpec || !pageSpec.locked) return [dx, dy];
  // Keep at least a reasonable portion (or whole bounds if it fits) inside page
  const margin = Math.min(24, Math.max(4, Math.min(bounds.w, bounds.h) * 0.5));
  let nx = bounds.x + dx;
  let ny = bounds.y + dy;
  if (bounds.w <= pageSpec.w) {
    nx = clamp(nx, 0, pageSpec.w - bounds.w);
  } else {
    nx = clamp(nx, -(bounds.w - margin), pageSpec.w - margin);
  }
  if (bounds.h <= pageSpec.h) {
    ny = clamp(ny, 0, pageSpec.h - bounds.h);
  } else {
    ny = clamp(ny, -(bounds.h - margin), pageSpec.h - margin);
  }
  return [nx - bounds.x, ny - bounds.y];
}

export function translateItem(item, dx, dy) {
  if (!item || !Array.isArray(item.p)) return item;
  if (item.k === 'image') {
    // p[0] is [x, y, 0], p[1] is [w, h, 0] -> only translate p[0]
    item.p[0] = [round2(item.p[0][0] + dx), round2(item.p[0][1] + dy), item.p[0][2] ?? 0];
    return item;
  }
  item.p = item.p.map((pt) => [round2(pt[0] + dx), round2(pt[1] + dy), pt[2] ?? 0.5]);
  return item;
}

export function resizeItemByBounds(item, oldB, newB) {
  if (!item || !Array.isArray(item.p)) return item;
  if (item.k === 'image') {
    item.p[0] = [round2(newB.x), round2(newB.y), 0];
    item.p[1] = [round2(Math.max(12, newB.w)), round2(Math.max(12, newB.h)), 0];
    return item;
  }
  const sx = oldB.w > 1e-4 ? newB.w / oldB.w : 1;
  const sy = oldB.h > 1e-4 ? newB.h / oldB.h : 1;
  if (item.k === 'text') {
    item.p[0] = [round2(newB.x), round2(newB.y), 0.5];
    item.bx = [round2(Math.max(40, newB.w)), round2(Math.max(24, newB.h))];
    return item;
  }
  item.p = item.p.map((pt) => [
    round2(newB.x + (pt[0] - oldB.x) * sx),
    round2(newB.y + (pt[1] - oldB.y) * sy),
    pt[2] ?? 0.5,
  ]);
  return item;
}

export function constrainPointShift(startPt, currPt, kind) {
  const dx = currPt[0] - startPt[0];
  const dy = currPt[1] - startPt[1];
  if (kind === 'rect' || kind === 'ellipse') {
    const side = Math.max(Math.abs(dx), Math.abs(dy));
    return [startPt[0] + Math.sign(dx || 1) * side, startPt[1] + Math.sign(dy || 1) * side];
  }
  // Snap angle to 15-degree increments for line/arrow/ruler/straightened stroke
  const dist = Math.hypot(dx, dy);
  if (dist < 1e-6) return [currPt[0], currPt[1]];
  const step = Math.PI / 12; // 15 deg
  const snapped = Math.round(Math.atan2(dy, dx) / step) * step;
  return [startPt[0] + Math.cos(snapped) * dist, startPt[1] + Math.sin(snapped) * dist];
}

// ---------- History (Undo / Redo up to 200 steps) ----------

export class HistoryStack {
  constructor(limit = MAX_UNDO) {
    this.limit = limit;
    this.undoStack = [];
    this.redoStack = [];
    this._lastCoalesceKey = null;
    this._lastCoalesceAt = 0;
  }

  push(snapshot, { coalesceKey = null, coalesceMs = 0, now = Date.now() } = {}) {
    if (
      coalesceKey &&
      coalesceMs > 0 &&
      this._lastCoalesceKey === coalesceKey &&
      now - this._lastCoalesceAt <= coalesceMs &&
      this.undoStack.length > 0
    ) {
      this._lastCoalesceAt = now;
      this.redoStack = [];
      return false;
    }
    this.undoStack.push(cloneJson(snapshot));
    if (this.undoStack.length > this.limit) {
      this.undoStack.shift();
    }
    this.redoStack = [];
    this._lastCoalesceKey = coalesceKey;
    this._lastCoalesceAt = now;
    return true;
  }

  undo(currentSnapshot) {
    if (!this.undoStack.length) return null;
    this.redoStack.push(cloneJson(currentSnapshot));
    if (this.redoStack.length > this.limit) {
      this.redoStack.shift();
    }
    this._lastCoalesceKey = null;
    return cloneJson(this.undoStack.pop());
  }

  redo(currentSnapshot) {
    if (!this.redoStack.length) return null;
    this.undoStack.push(cloneJson(currentSnapshot));
    if (this.undoStack.length > this.limit) {
      this.undoStack.shift();
    }
    this._lastCoalesceKey = null;
    return cloneJson(this.redoStack.pop());
  }

  canUndo() {
    return this.undoStack.length > 0;
  }

  canRedo() {
    return this.redoStack.length > 0;
  }

  clear() {
    this.undoStack = [];
    this.redoStack = [];
    this._lastCoalesceKey = null;
    this._lastCoalesceAt = 0;
  }
}

// ---------- Draft sync / conflict merge (section 5.6) ----------

function parseIsoTime(val) {
  if (!val) return 0;
  const ms = Date.parse(val);
  return Number.isFinite(ms) ? ms : 0;
}

export function resolveDraftConflict({ local, server }) {
  const hasLocal = Boolean(local && local.doc);
  const hasServer = Boolean(server && server.exists && server.doc);

  if (!hasLocal && !hasServer) {
    return {
      winner: 'empty',
      doc: null,
      baseRev: server ? Number(server.rev || 0) : 0,
      dirty: false,
      shouldPush: false,
      conflict: null,
      backup: null,
    };
  }
  if (hasLocal && !hasServer) {
    return {
      winner: 'local',
      doc: cloneJson(local.doc),
      baseRev: Number(local.base_rev || 0),
      dirty: Boolean(local.dirty),
      shouldPush: Boolean(local.dirty) || countDocItems(local.doc) > 0,
      conflict: null,
      backup: null,
    };
  }
  if (!hasLocal && hasServer) {
    return {
      winner: 'server',
      doc: cloneJson(server.doc),
      baseRev: Number(server.rev || 0),
      dirty: false,
      shouldPush: false,
      conflict: null,
      backup: null,
    };
  }

  const localRev = Number(local.base_rev || 0);
  const serverRev = Number(server.rev || 0);
  const localDirty = Boolean(local.dirty);

  if (localDirty && localRev === serverRev) {
    return {
      winner: 'local',
      doc: cloneJson(local.doc),
      baseRev: serverRev,
      dirty: true,
      shouldPush: true,
      conflict: null,
      backup: null,
    };
  }

  if (serverRev > localRev) {
    if (!localDirty) {
      return {
        winner: 'server',
        doc: cloneJson(server.doc),
        baseRev: serverRev,
        dirty: false,
        shouldPush: false,
        conflict: null,
        backup: null,
      };
    }

    // Both local (dirty) and server (newer rev) changed -> pick newer timestamp, backup the other.
    const serverTs = parseIsoTime(server.updated_at);
    const localTs = parseIsoTime(local.saved_at);
    if (localTs > serverTs) {
      return {
        winner: 'local',
        doc: cloneJson(local.doc),
        baseRev: serverRev,
        dirty: true,
        shouldPush: true,
        conflict: {
          winner: 'local',
          serverUpdatedAt: server.updated_at || '',
          localSavedAt: local.saved_at || '',
          backupSource: 'server',
        },
        backup: {
          source: 'server',
          rev: serverRev,
          saved_at: server.updated_at || new Date().toISOString(),
          doc: cloneJson(server.doc),
        },
      };
    }
    return {
      winner: 'server',
      doc: cloneJson(server.doc),
      baseRev: serverRev,
      dirty: false,
      shouldPush: false,
      conflict: {
        winner: 'server',
        serverUpdatedAt: server.updated_at || '',
        localSavedAt: local.saved_at || '',
        backupSource: 'local',
      },
      backup: {
        source: 'local',
        rev: localRev,
        saved_at: local.saved_at || new Date().toISOString(),
        doc: cloneJson(local.doc),
      },
    };
  }

  // localRev >= serverRev and !localDirty (or identical)
  return {
    winner: 'server',
    doc: cloneJson(server.doc),
    baseRev: serverRev,
    dirty: false,
    shouldPush: false,
    conflict: null,
    backup: null,
  };
}
