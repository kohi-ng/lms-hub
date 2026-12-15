import {
  DEFAULT_SMOOTH,
  GRID,
  HANDLE_PX,
  HOLD_MS,
  PX_PER_CM,
  clamp,
  clampMoveDelta,
  clampPointToPage,
  cloneJson,
  constrainPointShift,
  findItemsInRect,
  getPageSpec,
  groupBounds,
  hitTestItems,
  isLightColor,
  isPointInPage,
  itemBounds,
  itemDistance,
  normalizeRect,
  pointWidth,
  resizeItemByBounds,
  round2,
  round3,
  translateItem,
} from './model.js';

const imageCache = new Map();

function getCachedItemImage(rawBase64, onLoad) {
  if (!rawBase64) return null;
  const cached = imageCache.get(rawBase64);
  if (cached) {
    if (cached.complete && cached.naturalWidth > 0) return cached;
    if (onLoad) cached.addEventListener('load', onLoad, { once: true });
    return null;
  }
  const img = new Image();
  if (onLoad) img.addEventListener('load', onLoad, { once: true });
  img.src = `data:image/png;base64,${rawBase64}`;
  imageCache.set(rawBase64, img);
  return img.complete && img.naturalWidth > 0 ? img : null;
}

function waitForPageImages(items) {
  const promises = [];
  for (const it of items || []) {
    if (it.k === 'image' && it.i) {
      const existing = imageCache.get(it.i);
      if (existing && existing.complete && existing.naturalWidth > 0) continue;
      promises.push(
        new Promise((resolve) => {
          const img = existing || new Image();
          const done = () => resolve();
          img.addEventListener('load', done, { once: true });
          img.addEventListener('error', done, { once: true });
          if (!existing) {
            img.src = `data:image/png;base64,${it.i}`;
            imageCache.set(it.i, img);
          }
          window.setTimeout(done, 1500);
        })
      );
    }
  }
  return Promise.all(promises);
}

export function drawItem(ctx, item, onAsyncLoad) {
  if (!item || !Array.isArray(item.p) || item.p.length === 0) return;
  const k = item.k;
  const pts = item.p;
  const color = item.c || '#25283a';
  const width = Number(item.w) || (k === 'text' ? 20 : 3);
  const alpha = item.a !== undefined ? Number(item.a) : 1;

  ctx.save();
  ctx.globalAlpha = clamp(alpha, 0, 1);
  ctx.strokeStyle = color;
  ctx.fillStyle = color;

  if (k === 'stroke') {
    if (pts.length === 1) {
      const rad = pointWidth(width, pts[0]) * 0.5;
      ctx.beginPath();
      ctx.arc(pts[0][0], pts[0][1], Math.max(0.5, rad), 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      return;
    }
    if (item.h || alpha < 0.999) {
      ctx.lineCap = item.h ? 'butt' : 'round';
      ctx.lineJoin = 'round';
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length - 1; i++) {
        const mx = (pts[i][0] + pts[i + 1][0]) * 0.5;
        const my = (pts[i][1] + pts[i + 1][1]) * 0.5;
        ctx.quadraticCurveTo(pts[i][0], pts[i][1], mx, my);
      }
      const last = pts[pts.length - 1];
      ctx.lineTo(last[0], last[1]);
      ctx.stroke();
    } else {
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      let prevX = pts[0][0];
      let prevY = pts[0][1];
      for (let j = 1; j < pts.length; j++) {
        const curr = pts[j];
        const next = pts[j + 1];
        const endX = next ? (curr[0] + next[0]) * 0.5 : curr[0];
        const endY = next ? (curr[1] + next[1]) * 0.5 : curr[1];
        ctx.lineWidth = Math.max(0.5, pointWidth(width, curr));
        ctx.beginPath();
        ctx.moveTo(prevX, prevY);
        ctx.quadraticCurveTo(curr[0], curr[1], endX, endY);
        ctx.stroke();
        prevX = endX;
        prevY = endY;
      }
    }
  } else if (k === 'line' || k === 'arrow') {
    const p1 = pts[1] || pts[0];
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    ctx.lineTo(p1[0], p1[1]);
    ctx.stroke();

    if (k === 'arrow') {
      const ang = Math.atan2(p1[1] - pts[0][1], p1[0] - pts[0][0]);
      const headLen = Math.max(12, width * 4);
      const spread = (28 * Math.PI) / 180;
      ctx.beginPath();
      ctx.moveTo(p1[0], p1[1]);
      ctx.lineTo(p1[0] - headLen * Math.cos(ang - spread), p1[1] - headLen * Math.sin(ang - spread));
      ctx.moveTo(p1[0], p1[1]);
      ctx.lineTo(p1[0] - headLen * Math.cos(ang + spread), p1[1] - headLen * Math.sin(ang + spread));
      ctx.stroke();
    }
  } else if (k === 'rect') {
    const rb = itemBounds(item);
    ctx.lineWidth = width;
    if (item.f) {
      ctx.save();
      ctx.globalAlpha = clamp(alpha * 0.25, 0, 1);
      ctx.fillRect(rb.x, rb.y, rb.w, rb.h);
      ctx.restore();
    }
    ctx.strokeRect(rb.x, rb.y, rb.w, rb.h);
  } else if (k === 'ellipse') {
    const eb = itemBounds(item);
    const rx = Math.max(0.5, eb.w * 0.5);
    const ry = Math.max(0.5, eb.h * 0.5);
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.ellipse(eb.x + rx, eb.y + ry, rx, ry, 0, 0, Math.PI * 2);
    if (item.f) {
      ctx.save();
      ctx.globalAlpha = clamp(alpha * 0.25, 0, 1);
      ctx.fill();
      ctx.restore();
    }
    ctx.stroke();
  } else if (k === 'text') {
    const weight = item.b ? 'bold ' : '';
    const style = item.it ? 'italic ' : '';
    const family = item.ff || 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
    ctx.font = `${style}${weight}${width}px ${family}`;
    ctx.textBaseline = 'top';
    const lines = String(item.t || '').split('\n');
    const lineH = width * 1.32;
    const maxW = Array.isArray(item.bx) && item.bx[0] > 0 ? item.bx[0] : 0;
    let yCursor = pts[0][1];
    for (const rawLine of lines) {
      if (maxW > 0) {
        const words = rawLine.split(' ');
        let line = '';
        for (const word of words) {
          const test = line ? `${line} ${word}` : word;
          if (ctx.measureText(test).width > maxW && line) {
            ctx.fillText(line, pts[0][0], yCursor);
            line = word;
            yCursor += lineH;
          } else {
            line = test;
          }
        }
        ctx.fillText(line, pts[0][0], yCursor);
        yCursor += lineH;
      } else {
        ctx.fillText(rawLine, pts[0][0], yCursor);
        yCursor += lineH;
      }
    }
  } else if (k === 'image') {
    const img = getCachedItemImage(item.i, onAsyncLoad);
    const ib = itemBounds(item);
    if (img) {
      ctx.drawImage(img, ib.x, ib.y, ib.w, ib.h);
    } else {
      ctx.strokeStyle = '#9a9ca8';
      ctx.lineWidth = 1;
      ctx.strokeRect(ib.x, ib.y, ib.w, ib.h);
    }
  } else if (k === 'ruler') {
    const r1 = pts[1] || [pts[0][0] + 200, pts[0][1], 0.5];
    const rdx = r1[0] - pts[0][0];
    const rdy = r1[1] - pts[0][1];
    const rLen = Math.hypot(rdx, rdy);
    if (rLen >= 1e-4) {
      const rAng = Math.atan2(rdy, rdx);
      const halfW = 18;
      ctx.translate(pts[0][0], pts[0][1]);
      ctx.rotate(rAng);
      ctx.save();
      ctx.globalAlpha = 0.16;
      ctx.fillStyle = color;
      ctx.fillRect(0, -halfW, rLen, halfW * 2);
      ctx.restore();

      ctx.strokeStyle = color;
      ctx.lineWidth = 1.4;
      ctx.strokeRect(0, -halfW, rLen, halfW * 2);

      const cmPx = PX_PER_CM;
      const mmPx = cmPx / 10;
      const nMm = Math.floor(rLen / mmPx) + 1;
      ctx.font = '10px sans-serif';
      ctx.textBaseline = 'top';
      for (let mi = 0; mi < nMm; mi++) {
        const xm = mi * mmPx;
        if (xm > rLen) break;
        const isCm = mi % 10 === 0;
        const is5mm = mi % 5 === 0;
        const tick = halfW * (isCm ? 0.85 : is5mm ? 0.55 : 0.3);
        ctx.beginPath();
        ctx.moveTo(xm, -halfW);
        ctx.lineTo(xm, -halfW + tick);
        ctx.stroke();
        if (isCm && xm > 1) {
          ctx.fillText(String(mi / 10), xm - 3, -halfW + tick + 1);
        }
      }
      ctx.font = '11px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${(rLen / cmPx).toFixed(1)} cm`, rLen * 0.5, halfW * 0.55);
    }
  } else if (k === 'protractor') {
    const pc = pts[0];
    const pe = pts[1] || [pc[0] + 80, pc[1], 0.5];
    const pr = Math.max(30, Math.hypot(pe[0] - pc[0], pe[1] - pc[1]));
    const a1 = Math.atan2(pe[1] - pc[1], pe[0] - pc[0]);
    const p2 = pts[2];
    const a2 = p2 ? Math.atan2(p2[1] - pc[1], p2[0] - pc[0]) : a1 - Math.PI / 2;

    ctx.save();
    ctx.globalAlpha = 0.08;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(pc[0], pc[1], pr, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(pc[0], pc[1], pr, 0, Math.PI * 2);
    ctx.stroke();

    for (let deg = 0; deg < 360; deg += 10) {
      const rad = (deg * Math.PI) / 180;
      const innerR = pr - (deg % 90 === 0 ? 14 : deg % 30 === 0 ? 10 : 6);
      ctx.beginPath();
      ctx.moveTo(pc[0] + innerR * Math.cos(rad), pc[1] + innerR * Math.sin(rad));
      ctx.lineTo(pc[0] + pr * Math.cos(rad), pc[1] + pr * Math.sin(rad));
      ctx.stroke();
    }

    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(pc[0], pc[1]);
    ctx.lineTo(pc[0] + pr * Math.cos(a1), pc[1] + pr * Math.sin(a1));
    ctx.moveTo(pc[0], pc[1]);
    ctx.lineTo(pc[0] + pr * Math.cos(a2), pc[1] + pr * Math.sin(a2));
    ctx.stroke();

    let diffRad = (a2 - a1) % (Math.PI * 2);
    if (diffRad < 0) diffRad += Math.PI * 2;
    const arcR = pr * 0.3;
    const anticlockwise = diffRad > Math.PI;
    ctx.beginPath();
    ctx.arc(pc[0], pc[1], arcR, a1, a2, anticlockwise);
    ctx.stroke();

    let degVal = (diffRad * 180) / Math.PI;
    if (degVal > 180) degVal = 360 - degVal;
    const midAng = a1 + (diffRad <= Math.PI ? diffRad : diffRad - Math.PI * 2) * 0.5;
    ctx.font = '13px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(`${Math.round(degVal)}°`, pc[0] + arcR * 2 * Math.cos(midAng), pc[1] + arcR * 2 * Math.sin(midAng));
  }

  ctx.restore();
}

export function drawPatternInRect(ctx, bg, x, y, w, h, scale = 1, originX = 0, originY = 0) {
  const color = (bg && bg.color) || '#ffffff';
  const pattern = (bg && bg.pattern) || 'grid';

  ctx.fillStyle = color;
  ctx.fillRect(x, y, w, h);

  const screenStep = GRID * scale;
  if (pattern === 'none' || screenStep < 7) return;

  const isLight = isLightColor(color);
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();

  ctx.strokeStyle = isLight ? 'rgba(0, 0, 0, 0.08)' : 'rgba(255, 255, 255, 0.1)';
  ctx.fillStyle = isLight ? 'rgba(0, 0, 0, 0.18)' : 'rgba(255, 255, 255, 0.22)';
  ctx.lineWidth = 1 / Math.max(0.5, scale);

  const startX = Math.floor((x - originX) / GRID) * GRID + originX;
  const startY = Math.floor((y - originY) / GRID) * GRID + originY;

  if (pattern === 'grid' || pattern === 'lines') {
    ctx.beginPath();
    for (let yy = startY; yy <= y + h; yy += GRID) {
      ctx.moveTo(x, yy);
      ctx.lineTo(x + w, yy);
    }
    if (pattern === 'grid') {
      for (let xx = startX; xx <= x + w; xx += GRID) {
        ctx.moveTo(xx, y);
        ctx.lineTo(xx, y + h);
      }
    }
    ctx.stroke();
  } else if (pattern === 'dots') {
    const dotR = Math.max(1, 1.35 / Math.max(0.5, scale));
    for (let yy = startY; yy <= y + h; yy += GRID) {
      for (let xx = startX; xx <= x + w; xx += GRID) {
        ctx.beginPath();
        ctx.arc(xx, yy, dotR, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  ctx.restore();
}

export async function exportPagePng(doc, pageIndex = 0, { scale = 2 } = {}) {
  const pages = doc?.pages || [];
  const page = pages[pageIndex] || pages[0];
  if (!page) throw new Error('Trang bảng viết không tồn tại.');

  await waitForPageImages(page.items || []);

  const spec = getPageSpec(doc);
  let width;
  let height;
  let tx = 0;
  let ty = 0;
  let effScale = scale;

  if (spec.locked) {
    width = Math.round(spec.w * effScale);
    height = Math.round(spec.h * effScale);
    if (Math.max(width, height) > 1600) {
      effScale = 1600 / Math.max(spec.w, spec.h);
      width = Math.round(spec.w * effScale);
      height = Math.round(spec.h * effScale);
    }
  } else {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const it of page.items || []) {
      const b = itemBounds(it);
      minX = Math.min(minX, b.x);
      minY = Math.min(minY, b.y);
      maxX = Math.max(maxX, b.x + b.w);
      maxY = Math.max(maxY, b.y + b.h);
    }
    if (!Number.isFinite(minX)) {
      minX = 0;
      minY = 0;
      maxX = 559;
      maxY = 794;
    }
    const pad = 40;
    const rawW = Math.max(200, maxX - minX + pad * 2);
    const rawH = Math.max(200, maxY - minY + pad * 2);
    const maxSide = Math.max(rawW, rawH);
    effScale = maxSide * scale > 1600 ? 1600 / maxSide : scale;
    width = Math.round(rawW * effScale);
    height = Math.round(rawH * effScale);
    tx = -(minX - pad);
    ty = -(minY - pad);
  }

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, width);
  canvas.height = Math.max(1, height);
  const ctx = canvas.getContext('2d');
  ctx.save();
  ctx.scale(effScale, effScale);
  ctx.translate(tx, ty);

  if (spec.locked) {
    ctx.beginPath();
    ctx.rect(0, 0, spec.w, spec.h);
    ctx.clip();
    drawPatternInRect(ctx, page.bg, 0, 0, spec.w, spec.h, effScale, 0, 0);
  } else {
    drawPatternInRect(ctx, page.bg, -tx, -ty, width / effScale, height / effScale, effScale, 0, 0);
  }

  for (const item of page.items || []) {
    drawItem(ctx, item);
  }
  ctx.restore();

  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Không tạo được tệp PNG từ canvas.'));
    }, 'image/png');
  });
}

export function renderPageThumb(doc, pageIndex = 0, maxW = 240) {
  const pages = doc?.pages || [];
  const page = pages[pageIndex] || pages[0];
  if (!page) return '';

  const spec = getPageSpec(doc);
  const logicalW = spec.locked ? spec.w : 559;
  const logicalH = spec.locked ? spec.h : 794;
  const scale = maxW / logicalW;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(60, Math.round(logicalW * scale));
  canvas.height = Math.max(60, Math.round(logicalH * scale));
  const ctx = canvas.getContext('2d');

  ctx.save();
  ctx.scale(scale, scale);
  if (spec.locked) {
    ctx.beginPath();
    ctx.rect(0, 0, spec.w, spec.h);
    ctx.clip();
    drawPatternInRect(ctx, page.bg, 0, 0, spec.w, spec.h, scale, 0, 0);
  } else {
    drawPatternInRect(ctx, page.bg, 0, 0, logicalW, logicalH, scale, 0, 0);
  }
  for (const item of page.items || []) {
    drawItem(ctx, item);
  }
  ctx.restore();

  try {
    return canvas.toDataURL('image/png');
  } catch (_err) {
    return '';
  }
}

// ---------- Interactive 2-Layer Canvas Controller ----------

export class WriteboardCanvas {
  constructor(stageEl, options = {}) {
    this.stageEl = stageEl;
    this.doc = options.doc;
    this.history = options.history;
    this.onMutate = options.onMutate || (() => {});
    this.onSelectionChange = options.onSelectionChange || (() => {});
    this.onViewChange = options.onViewChange || (() => {});

    this.tool = 'pen'; // select | pen | highlighter | eraser | line | arrow | rect | ellipse | text | ruler | protractor
    this.color = '#25283a';
    this.width = 3;
    this.alpha = 1;
    this.fill = false;
    this.bold = false;
    this.smooth = DEFAULT_SMOOTH;
    this.penOnly = false;

    this.scale = 1;
    this.offsetX = 24;
    this.offsetY = 24;
    this.viewW = 600;
    this.viewH = 500;
    this._userZoomed = false;

    this.selectedIndices = [];
    this.selectedIdx = -1;
    this.spacePressed = false;
    this.shiftPressed = false;

    this._activePointers = new Map();
    this._pinchStart = null;
    this._interaction = null; // drawing | erasing | moving | resizing | groupResizing | pointDrag | panning | marquee
    this._holdTimer = null;
    this._liveItem = null;
    this._marqueeRect = null;
    this._eraserPos = null;
    this._textEditor = null;
    this._staticDirty = true;
    this._rafId = 0;
    this._destroyed = false;

    this.stageEl.innerHTML = '';
    this.stageEl.classList.add('wb-stage');

    this.staticCanvas = document.createElement('canvas');
    this.staticCanvas.className = 'wb-canvas-layer wb-canvas-static';
    this.liveCanvas = document.createElement('canvas');
    this.liveCanvas.className = 'wb-canvas-layer wb-canvas-live';
    this.stageEl.appendChild(this.staticCanvas);
    this.stageEl.appendChild(this.liveCanvas);

    this.staticCtx = this.staticCanvas.getContext('2d');
    this.liveCtx = this.liveCanvas.getContext('2d');

    this._bindEvents();
    this._resizeObserver = new ResizeObserver(() => this.resize());
    this._resizeObserver.observe(this.stageEl);
    this.resize();
  }

  getPage() {
    const idx = clamp(this.doc.current || 0, 0, this.doc.pages.length - 1);
    this.doc.current = idx;
    return this.doc.pages[idx];
  }

  setDoc(doc, { fit = false } = {}) {
    this.commitTextEditor();
    this.doc = doc;
    this._marqueeRect = null;
    this.clearSelection();
    if (fit) this.fitPage();
    else this._clampViewport();
    this.invalidateStatic();
  }

  setTool(tool) {
    this.commitTextEditor();
    this.tool = tool;
    this._marqueeRect = null;
    if (tool !== 'select') {
      this.clearSelection();
    }
    this._eraserPos = null;
    this._updateCursor();
    this.renderLive();
  }

  hasSelection() {
    return this.selectedIndices.length > 0;
  }

  getSelectedItems() {
    const items = this.getPage().items;
    const out = [];
    for (const idx of this.selectedIndices) {
      if (idx >= 0 && idx < items.length) out.push(items[idx]);
    }
    return out;
  }

  getSelectedItem() {
    if (this.selectedIndices.length !== 1) return null;
    const items = this.getPage().items;
    const idx = this.selectedIndices[0];
    return idx >= 0 && idx < items.length ? items[idx] : null;
  }

  setSelection(indices, { notify = true } = {}) {
    const len = this.getPage().items.length;
    const uniq = [...new Set((indices || []).filter((i) => Number.isInteger(i) && i >= 0 && i < len))].sort(
      (a, b) => a - b
    );
    this.selectedIndices = uniq;
    this.selectedIdx = uniq.length === 1 ? uniq[0] : -1;
    if (notify) {
      this.onSelectionChange(this.getSelectedItem(), [...uniq]);
    }
    this.renderLive();
  }

  clearSelection({ notify = true } = {}) {
    this.selectedIndices = [];
    this.selectedIdx = -1;
    if (notify) {
      this.onSelectionChange(null, []);
    }
    this.renderLive();
  }

  selectAll() {
    this.commitTextEditor();
    this.tool = 'select';
    this._eraserPos = null;
    this._updateCursor();
    const len = this.getPage().items.length;
    this.setSelection(Array.from({ length: len }, (_, i) => i));
  }

  restyleSelected(patch) {
    const selected = this.getSelectedItems();
    if (!selected.length) return false;
    this.history.push(this.doc, {
      coalesceKey: `restyle:${this.doc.current}:${this.selectedIndices.join(',')}`,
      coalesceMs: 800,
    });
    for (const item of selected) {
      if (patch.c !== undefined) item.c = patch.c;
      if (patch.w !== undefined) {
        item.w = item.h ? round2(patch.w * 4) : round2(patch.w);
      }
      if (patch.a !== undefined) {
        item.a = item.h ? Math.min(0.45, round3(patch.a)) : round3(patch.a);
      }
      if (patch.f !== undefined && (item.k === 'rect' || item.k === 'ellipse')) {
        if (patch.f) item.f = true;
        else delete item.f;
      }
      if (patch.b !== undefined && item.k === 'text') {
        if (patch.b) item.b = true;
        else delete item.b;
      }
    }
    this.invalidateStatic();
    this.onMutate();
    return true;
  }

  deleteSelected() {
    const items = this.getPage().items;
    const targets = this.selectedIndices.filter((i) => i >= 0 && i < items.length);
    if (!targets.length) return false;
    this.history.push(this.doc);
    for (let i = targets.length - 1; i >= 0; i--) {
      items.splice(targets[i], 1);
    }
    this.clearSelection();
    this.invalidateStatic();
    this.onMutate();
    return true;
  }

  resize() {
    if (this._destroyed) return;
    const rect = this.stageEl.getBoundingClientRect();
    const w = Math.max(100, Math.floor(rect.width));
    const h = Math.max(100, Math.floor(rect.height));
    const prevW = this.viewW;
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    this.viewW = w;
    this.viewH = h;
    this.dpr = dpr;

    for (const c of [this.staticCanvas, this.liveCanvas]) {
      c.width = Math.round(w * dpr);
      c.height = Math.round(h * dpr);
      c.style.width = `${w}px`;
      c.style.height = `${h}px`;
    }
    if (!this._userZoomed && Math.abs(w - prevW) > 40) {
      this.fitPage();
    } else {
      this._clampViewport();
      this.invalidateStatic();
    }
  }

  fitPage() {
    this._userZoomed = false;
    const spec = getPageSpec(this.doc);
    if (!spec.locked) {
      this.scale = 1;
      this.offsetX = 24;
      this.offsetY = 24;
      this.invalidateStatic();
      this.onViewChange(this.getViewState());
      return;
    }
    const pad = this.viewW < 520 ? 12 : 28;
    const availW = Math.max(120, this.viewW - pad * 2);
    const availH = Math.max(120, this.viewH - pad * 2);
    // Fit to width primarily on mobile, fit both on desktop so entire A5 sheet is easy to see
    const sW = availW / spec.w;
    const sH = availH / spec.h;
    const target = this.viewW < 640 ? sW : Math.min(sW, Math.max(sH, sW * 0.72));
    this.scale = clamp(target, 0.5, 4);
    const drawnW = spec.w * this.scale;
    const drawnH = spec.h * this.scale;
    this.offsetX = Math.round((this.viewW - drawnW) * 0.5);
    this.offsetY = drawnH < this.viewH ? Math.round((this.viewH - drawnH) * 0.5) : pad;
    this._clampViewport();
    this.invalidateStatic();
    this.onViewChange(this.getViewState());
  }

  zoom100() {
    this._userZoomed = true;
    const spec = getPageSpec(this.doc);
    this.scale = 1;
    if (spec.locked) {
      this.offsetX = Math.round((this.viewW - spec.w) * 0.5);
      this.offsetY = spec.h < this.viewH ? Math.round((this.viewH - spec.h) * 0.5) : 16;
    }
    this._clampViewport();
    this.invalidateStatic();
    this.onViewChange(this.getViewState());
  }

  setZoomAt(nextScale, pivotX, pivotY) {
    this._userZoomed = true;
    const clamped = clamp(nextScale, 0.5, 4);
    const worldX = (pivotX - this.offsetX) / this.scale;
    const worldY = (pivotY - this.offsetY) / this.scale;
    this.scale = clamped;
    this.offsetX = pivotX - worldX * this.scale;
    this.offsetY = pivotY - worldY * this.scale;
    this._clampViewport();
    this.invalidateStatic();
    this.onViewChange(this.getViewState());
  }

  getViewState() {
    return {
      page: this.doc.current || 0,
      zoom: round2(this.scale),
      scrollX: round2(this.offsetX),
      scrollY: round2(this.offsetY),
      tool: this.tool,
      color: this.color,
      width: this.width,
      alpha: this.alpha,
    };
  }

  applyViewState(view) {
    if (!view || typeof view !== 'object') {
      this.fitPage();
      return;
    }
    if (Number.isFinite(Number(view.zoom))) {
      this.scale = clamp(Number(view.zoom), 0.5, 4);
    }
    if (Number.isFinite(Number(view.scrollX))) this.offsetX = Number(view.scrollX);
    if (Number.isFinite(Number(view.scrollY))) this.offsetY = Number(view.scrollY);
    this._clampViewport();
    this.invalidateStatic();
  }

  _clampViewport() {
    const spec = getPageSpec(this.doc);
    if (!spec.locked) return;
    const drawnW = spec.w * this.scale;
    const drawnH = spec.h * this.scale;
    const padX = Math.min(80, this.viewW * 0.25);
    const padY = Math.min(80, this.viewH * 0.25);

    if (drawnW + padX * 2 <= this.viewW) {
      this.offsetX = Math.round((this.viewW - drawnW) * 0.5);
    } else {
      const minX = this.viewW - drawnW - padX;
      const maxX = padX;
      this.offsetX = clamp(this.offsetX, minX, maxX);
    }

    if (drawnH + padY * 2 <= this.viewH) {
      this.offsetY = Math.round((this.viewH - drawnH) * 0.5);
    } else {
      const minY = this.viewH - drawnH - padY;
      const maxY = padY;
      this.offsetY = clamp(this.offsetY, minY, maxY);
    }
  }

  screenToWorld(clientX, clientY) {
    const rect = this.liveCanvas.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    return [(sx - this.offsetX) / this.scale, (sy - this.offsetY) / this.scale, sx, sy];
  }

  worldToScreen(wx, wy) {
    return [wx * this.scale + this.offsetX, wy * this.scale + this.offsetY];
  }

  invalidateStatic() {
    this._staticDirty = true;
    this._scheduleFrame();
  }

  renderLive() {
    this._scheduleFrame();
  }

  _scheduleFrame() {
    if (this._rafId || this._destroyed) return;
    this._rafId = window.requestAnimationFrame(() => {
      this._rafId = 0;
      if (this._destroyed) return;
      if (this._staticDirty) {
        this._drawStatic();
        this._staticDirty = false;
      }
      this._drawLive();
    });
  }

  _drawStatic() {
    const ctx = this.staticCtx;
    const dpr = this.dpr || 1;
    const page = this.getPage();
    const spec = getPageSpec(this.doc);

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, this.viewW, this.viewH);

    if (spec.locked) {
      // Backdrop around locked A5 sheet follows theme
      const bgToken = getComputedStyle(this.stageEl).getPropertyValue('--wb-backdrop').trim() || '#dfe3ec';
      ctx.fillStyle = bgToken;
      ctx.fillRect(0, 0, this.viewW, this.viewH);

      ctx.save();
      ctx.translate(this.offsetX, this.offsetY);
      ctx.scale(this.scale, this.scale);

      // Subtle paper drop shadow
      ctx.save();
      ctx.shadowColor = 'rgba(15, 23, 42, 0.22)';
      ctx.shadowBlur = 18 / this.scale;
      ctx.shadowOffsetY = 4 / this.scale;
      ctx.fillStyle = page.bg?.color || '#ffffff';
      ctx.fillRect(0, 0, spec.w, spec.h);
      ctx.restore();

      // Clip page content strictly to A5 sheet
      ctx.beginPath();
      ctx.rect(0, 0, spec.w, spec.h);
      ctx.clip();

      drawPatternInRect(ctx, page.bg, 0, 0, spec.w, spec.h, this.scale, 0, 0);
      for (const item of page.items) {
        drawItem(ctx, item, () => this.invalidateStatic());
      }
      ctx.restore();

      // Subtle sheet outline
      ctx.save();
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.14)';
      ctx.lineWidth = 1;
      ctx.strokeRect(
        Math.round(this.offsetX) + 0.5,
        Math.round(this.offsetY) + 0.5,
        Math.round(spec.w * this.scale),
        Math.round(spec.h * this.scale)
      );
      ctx.restore();
    } else {
      ctx.save();
      ctx.translate(this.offsetX, this.offsetY);
      ctx.scale(this.scale, this.scale);
      const wx = -this.offsetX / this.scale;
      const wy = -this.offsetY / this.scale;
      drawPatternInRect(ctx, page.bg, wx, wy, this.viewW / this.scale, this.viewH / this.scale, this.scale, 0, 0);
      for (const item of page.items) {
        drawItem(ctx, item, () => this.invalidateStatic());
      }
      ctx.restore();
    }

    ctx.restore();
  }

  _drawLive() {
    const ctx = this.liveCtx;
    const dpr = this.dpr || 1;
    const spec = getPageSpec(this.doc);

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, this.viewW, this.viewH);

    // Live stroke/shape being drawn (clipped to A5 sheet when locked)
    if (this._liveItem) {
      ctx.save();
      ctx.translate(this.offsetX, this.offsetY);
      ctx.scale(this.scale, this.scale);
      if (spec.locked) {
        ctx.beginPath();
        ctx.rect(0, 0, spec.w, spec.h);
        ctx.clip();
      }
      drawItem(ctx, this._liveItem);
      ctx.restore();
    }

    // Selected item(s) handles
    const selectedItems = this.getSelectedItems();
    if (selectedItems.length === 1) {
      this._drawSelectionOverlay(ctx, selectedItems[0]);
    } else if (selectedItems.length > 1) {
      this._drawMultiSelectionOverlay(ctx, selectedItems);
    }

    // Marquee selection rectangle while dragging
    if (this._marqueeRect) {
      const r = this._marqueeRect;
      const [rx, ry] = this.worldToScreen(r.x, r.y);
      const rw = r.w * this.scale;
      const rh = r.h * this.scale;
      ctx.save();
      ctx.fillStyle = 'rgba(54, 104, 207, 0.12)';
      ctx.strokeStyle = '#2563eb';
      ctx.lineWidth = 1.4;
      ctx.setLineDash([5, 4]);
      ctx.fillRect(rx, ry, rw, rh);
      ctx.strokeRect(rx, ry, rw, rh);
      ctx.setLineDash([]);
      ctx.restore();
    }

    // Eraser cursor ring
    if (this.tool === 'eraser' && this._eraserPos) {
      const rScreen = 8 + this.width * 1.2;
      ctx.save();
      ctx.strokeStyle = 'rgba(225, 29, 72, 0.85)';
      ctx.fillStyle = 'rgba(225, 29, 72, 0.12)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(this._eraserPos[0], this._eraserPos[1], rScreen, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    ctx.restore();
  }

  _getHandlePoints(item) {
    if (item.k === 'line' || item.k === 'arrow' || item.k === 'ruler') {
      return [
        { id: 'pt0', x: item.p[0][0], y: item.p[0][1] },
        { id: 'pt1', x: (item.p[1] || item.p[0])[0], y: (item.p[1] || item.p[0])[1] },
      ];
    }
    if (item.k === 'protractor') {
      const pc = item.p[0];
      const pe = item.p[1] || [pc[0] + 80, pc[1], 0.5];
      const pr = Math.max(30, Math.hypot(pe[0] - pc[0], pe[1] - pc[1]));
      const a1 = Math.atan2(pe[1] - pc[1], pe[0] - pc[0]);
      const p2 = item.p[2] || [pc[0] + pr * Math.cos(a1 - Math.PI / 2), pc[1] + pr * Math.sin(a1 - Math.PI / 2), 0.5];
      return [
        { id: 'pt0', x: pc[0], y: pc[1] },
        { id: 'pt1', x: pe[0], y: pe[1] },
        { id: 'pt2', x: p2[0], y: p2[1] },
      ];
    }
    const b = itemBounds(item);
    const pad = 4 / this.scale;
    const x1 = b.x - pad;
    const y1 = b.y - pad;
    const x2 = b.x + b.w + pad;
    const y2 = b.y + b.h + pad;
    const mx = (x1 + x2) * 0.5;
    const my = (y1 + y2) * 0.5;
    return [
      { id: 'nw', x: x1, y: y1 },
      { id: 'n', x: mx, y: y1 },
      { id: 'ne', x: x2, y: y1 },
      { id: 'e', x: x2, y: my },
      { id: 'se', x: x2, y: y2 },
      { id: 's', x: mx, y: y2 },
      { id: 'sw', x: x1, y: y2 },
      { id: 'w', x: x1, y: my },
    ];
  }

  _drawSelectionOverlay(ctx, item) {
    const handles = this._getHandlePoints(item);
    const b = itemBounds(item);
    const [sx, sy] = this.worldToScreen(b.x, b.y);
    const sw = b.w * this.scale;
    const sh = b.h * this.scale;

    ctx.save();
    if (!['line', 'arrow', 'ruler', 'protractor'].includes(item.k)) {
      ctx.strokeStyle = '#2563eb';
      ctx.lineWidth = 1.25;
      ctx.setLineDash([5, 4]);
      ctx.strokeRect(sx - 4, sy - 4, sw + 8, sh + 8);
      ctx.setLineDash([]);
    }

    for (const h of handles) {
      const [hx, hy] = this.worldToScreen(h.x, h.y);
      ctx.fillStyle = '#ffffff';
      ctx.strokeStyle = '#2563eb';
      ctx.lineWidth = 1.6;
      if (h.id.startsWith('pt')) {
        ctx.beginPath();
        ctx.arc(hx, hy, HANDLE_PX * 0.58, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      } else {
        const half = HANDLE_PX * 0.5;
        ctx.fillRect(hx - half, hy - half, HANDLE_PX, HANDLE_PX);
        ctx.strokeRect(hx - half, hy - half, HANDLE_PX, HANDLE_PX);
      }
    }
    ctx.restore();
  }

  _getGroupHandlePoints(bounds) {
    const pad = 6 / this.scale;
    const x1 = bounds.x - pad;
    const y1 = bounds.y - pad;
    const x2 = bounds.x + bounds.w + pad;
    const y2 = bounds.y + bounds.h + pad;
    const mx = (x1 + x2) * 0.5;
    const my = (y1 + y2) * 0.5;
    return [
      { id: 'nw', x: x1, y: y1 },
      { id: 'n', x: mx, y: y1 },
      { id: 'ne', x: x2, y: y1 },
      { id: 'e', x: x2, y: my },
      { id: 'se', x: x2, y: y2 },
      { id: 's', x: mx, y: y2 },
      { id: 'sw', x: x1, y: y2 },
      { id: 'w', x: x1, y: my },
    ];
  }

  _hitGroupHandle(bounds, sx, sy) {
    const handles = this._getGroupHandlePoints(bounds);
    const tol = Math.max(12, HANDLE_PX + 4);
    for (const h of handles) {
      const [hx, hy] = this.worldToScreen(h.x, h.y);
      if (Math.hypot(sx - hx, sy - hy) <= tol) return h.id;
    }
    return null;
  }

  _drawMultiSelectionOverlay(ctx, items) {
    const gb = groupBounds(items);
    if (!gb) return;
    ctx.save();
    // Subtle per-item bounds highlight
    ctx.strokeStyle = 'rgba(37, 99, 235, 0.42)';
    ctx.lineWidth = 1;
    for (const it of items) {
      const ib = itemBounds(it);
      const [ix, iy] = this.worldToScreen(ib.x, ib.y);
      ctx.strokeRect(ix - 2, iy - 2, ib.w * this.scale + 4, ib.h * this.scale + 4);
    }

    // Outer dashed group box
    const [gx, gy] = this.worldToScreen(gb.x, gb.y);
    const gw = gb.w * this.scale;
    const gh = gb.h * this.scale;
    ctx.strokeStyle = '#2563eb';
    ctx.lineWidth = 1.4;
    ctx.setLineDash([5, 4]);
    ctx.strokeRect(gx - 6, gy - 6, gw + 12, gh + 12);
    ctx.setLineDash([]);

    // Group resize handles
    const handles = this._getGroupHandlePoints(gb);
    const half = HANDLE_PX * 0.5;
    for (const h of handles) {
      const [hx, hy] = this.worldToScreen(h.x, h.y);
      ctx.fillStyle = '#ffffff';
      ctx.strokeStyle = '#2563eb';
      ctx.lineWidth = 1.6;
      ctx.fillRect(hx - half, hy - half, HANDLE_PX, HANDLE_PX);
      ctx.strokeRect(hx - half, hy - half, HANDLE_PX, HANDLE_PX);
    }

    // Selection count pill badge
    const label = `${items.length} đối tượng`;
    ctx.font = '600 11px system-ui, -apple-system, sans-serif';
    const textW = ctx.measureText(label).width;
    const badgeW = textW + 12;
    const badgeH = 20;
    const bx = Math.max(4, gx - 6);
    const by = gy - 6 - badgeH - 4 >= 4 ? gy - 6 - badgeH - 4 : gy + gh + 10;
    ctx.fillStyle = '#2563eb';
    ctx.beginPath();
    ctx.roundRect?.(bx, by, badgeW, badgeH, 6);
    if (!ctx.roundRect) ctx.rect(bx, by, badgeW, badgeH);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, bx + 6, by + badgeH * 0.5);
    ctx.restore();
  }

  _hitHandle(item, sx, sy) {
    const handles = this._getHandlePoints(item);
    const tol = Math.max(12, HANDLE_PX + 4);
    for (const h of handles) {
      const [hx, hy] = this.worldToScreen(h.x, h.y);
      if (Math.hypot(sx - hx, sy - hy) <= tol) return h.id;
    }
    return null;
  }

  _updateCursor() {
    if (this.spacePressed) {
      this.liveCanvas.style.cursor = 'grab';
    } else if (this.tool === 'select') {
      this.liveCanvas.style.cursor = 'default';
    } else if (this.tool === 'text') {
      this.liveCanvas.style.cursor = 'text';
    } else if (this.tool === 'eraser') {
      this.liveCanvas.style.cursor = 'none';
    } else {
      this.liveCanvas.style.cursor = 'crosshair';
    }
  }

  _clearHoldTimer() {
    if (this._holdTimer) {
      window.clearTimeout(this._holdTimer);
      this._holdTimer = null;
    }
  }

  _bindEvents() {
    const el = this.liveCanvas;

    this._onPointerDown = (e) => {
      if (e.button === 2) return;
      e.preventDefault();
      try {
        el.setPointerCapture(e.pointerId);
      } catch (_err) {
        // Synthetic pointer events in tests may not support capture
      }

      const [wx, wy, sx, sy] = this.screenToWorld(e.clientX, e.clientY);
      this._activePointers.set(e.pointerId, { x: sx, y: sy, type: e.pointerType });

      // 2-finger gesture -> pinch zoom + pan
      if (this._activePointers.size === 2) {
        this._cancelCurrentStroke();
        const pts = [...this._activePointers.values()];
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        const cx = (pts[0].x + pts[1].x) * 0.5;
        const cy = (pts[0].y + pts[1].y) * 0.5;
        this._pinchStart = {
          dist: Math.max(10, dist),
          scale: this.scale,
          cx,
          cy,
          offsetX: this.offsetX,
          offsetY: this.offsetY,
        };
        this._interaction = { type: 'pinch' };
        return;
      }

      // Space pan, middle-button pan, or touch pan when penOnly is active
      if (this.spacePressed || e.button === 1 || (this.penOnly && e.pointerType === 'touch')) {
        this._interaction = {
          type: 'panning',
          pointerId: e.pointerId,
          startSx: sx,
          startSy: sy,
          origOx: this.offsetX,
          origOy: this.offsetY,
        };
        this.liveCanvas.style.cursor = 'grabbing';
        return;
      }

      this.commitTextEditor();
      const spec = getPageSpec(this.doc);

      if (this.tool === 'select') {
        const items = this.getPage().items;
        const currentSel = this.getSelectedItem();
        if (currentSel) {
          const hid = this._hitHandle(currentSel, sx, sy);
          if (hid) {
            if (hid.startsWith('pt')) {
              this._interaction = {
                type: 'pointDrag',
                pointerId: e.pointerId,
                ptIndex: Number(hid.slice(2)),
                snapshot: cloneJson(this.doc),
                moved: false,
              };
            } else {
              this._interaction = {
                type: 'resizing',
                pointerId: e.pointerId,
                handle: hid,
                origItem: cloneJson(currentSel),
                origBounds: itemBounds(currentSel),
                snapshot: cloneJson(this.doc),
                moved: false,
              };
            }
            return;
          }
        } else if (this.selectedIndices.length > 1) {
          const selItems = this.getSelectedItems();
          const gb = groupBounds(selItems);
          if (gb) {
            const hid = this._hitGroupHandle(gb, sx, sy);
            if (hid) {
              const origItems = new Map();
              for (const idx of this.selectedIndices) {
                origItems.set(idx, { item: cloneJson(items[idx]), bounds: itemBounds(items[idx]) });
              }
              this._interaction = {
                type: 'groupResizing',
                pointerId: e.pointerId,
                handle: hid,
                origBounds: gb,
                origItems,
                snapshot: cloneJson(this.doc),
                moved: false,
              };
              return;
            }
          }
        }

        const additive = Boolean(e.shiftKey || this.shiftPressed);
        const hitIdx = hitTestItems(items, wx, wy, 10 / this.scale);
        if (hitIdx >= 0) {
          if (additive) {
            const next = this.selectedIndices.includes(hitIdx)
              ? this.selectedIndices.filter((i) => i !== hitIdx)
              : [...this.selectedIndices, hitIdx];
            this.setSelection(next);
            return;
          }
          if (!this.selectedIndices.includes(hitIdx)) {
            this.setSelection([hitIdx]);
          } else {
            this.renderLive();
          }
          this._interaction = {
            type: 'moving',
            pointerId: e.pointerId,
            lastWx: wx,
            lastWy: wy,
            snapshot: cloneJson(this.doc),
            moved: false,
          };
          return;
        }

        // Click inside an active multi-selection group box moves the whole group
        if (!additive && this.selectedIndices.length > 1) {
          const gb = groupBounds(this.getSelectedItems());
          if (gb && wx >= gb.x && wx <= gb.x + gb.w && wy >= gb.y && wy <= gb.y + gb.h) {
            this._interaction = {
              type: 'moving',
              pointerId: e.pointerId,
              lastWx: wx,
              lastWy: wy,
              snapshot: cloneJson(this.doc),
              moved: false,
            };
            return;
          }
        }

        // Start marquee rectangle selection on empty canvas
        const baseIndices = additive ? [...this.selectedIndices] : [];
        if (!additive) {
          this.setSelection([]);
        }
        this._marqueeRect = normalizeRect(wx, wy, wx, wy);
        this._interaction = {
          type: 'marquee',
          pointerId: e.pointerId,
          startWx: wx,
          startWy: wy,
          additive,
          baseIndices,
        };
        this.renderLive();
        return;
      }

      if (this.tool === 'eraser') {
        this._eraserPos = [sx, sy];
        this._interaction = {
          type: 'erasing',
          pointerId: e.pointerId,
          snapshot: cloneJson(this.doc),
          erasedAny: false,
        };
        this._eraseAt(wx, wy);
        this.renderLive();
        return;
      }

      // Reject starting drawing outside locked A5 page
      if (!isPointInPage(wx, wy, spec)) {
        return;
      }

      if (this.tool === 'text') {
        try {
          el.releasePointerCapture(e.pointerId);
        } catch (_err) {
          // ignore
        }
        const hitIdx = hitTestItems(this.getPage().items, wx, wy, 8 / this.scale);
        if (hitIdx >= 0 && this.getPage().items[hitIdx].k === 'text') {
          this.selectedIdx = hitIdx;
          this.openTextEditor(this.getPage().items[hitIdx], hitIdx);
        } else {
          this.openTextEditor(null, -1, wx, wy);
        }
        return;
      }

      const pressure = e.pointerType === 'pen' && e.pressure > 0 ? round3(e.pressure) : 0.5;
      const isHL = this.tool === 'highlighter';

      if (this.tool === 'pen' || isHL) {
        this._liveItem = {
          k: 'stroke',
          c: this.color,
          w: isHL ? round2(this.width * 4) : round2(this.width),
          a: isHL ? 0.35 : round3(this.alpha),
          p: [[round2(wx), round2(wy), pressure]],
          ...(isHL ? { h: true } : {}),
        };
        this._interaction = {
          type: 'drawing',
          pointerId: e.pointerId,
          startX: wx,
          startY: wy,
          lastX: wx,
          lastY: wy,
          straightened: false,
        };
        this._armHoldStraighten();
        this.renderLive();
        return;
      }

      if (['line', 'arrow', 'rect', 'ellipse', 'ruler', 'protractor'].includes(this.tool)) {
        const pts =
          this.tool === 'protractor'
            ? [
                [round2(wx), round2(wy), 0.5],
                [round2(wx + 70), round2(wy), 0.5],
                [round2(wx), round2(wy - 70), 0.5],
              ]
            : [
                [round2(wx), round2(wy), 0.5],
                [round2(wx), round2(wy), 0.5],
              ];
        this._liveItem = {
          k: this.tool,
          c: this.color,
          w: round2(this.width),
          a: round3(this.alpha),
          p: pts,
          ...(this.fill && (this.tool === 'rect' || this.tool === 'ellipse') ? { f: true } : {}),
        };
        this._interaction = {
          type: 'shape',
          pointerId: e.pointerId,
          startX: wx,
          startY: wy,
        };
        this.renderLive();
      }
    };

    this._onPointerMove = (e) => {
      const [wx, wy, sx, sy] = this.screenToWorld(e.clientX, e.clientY);
      if (this._activePointers.has(e.pointerId)) {
        this._activePointers.set(e.pointerId, { x: sx, y: sy, type: e.pointerType });
      }

      if (this.tool === 'eraser') {
        this._eraserPos = [sx, sy];
        if (!this._interaction) this.renderLive();
      }

      if (!this._interaction) return;

      if (this._interaction.type === 'pinch' && this._activePointers.size === 2 && this._pinchStart) {
        e.preventDefault();
        const pts = [...this._activePointers.values()];
        const dist = Math.max(10, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y));
        const cx = (pts[0].x + pts[1].x) * 0.5;
        const cy = (pts[0].y + pts[1].y) * 0.5;
        const nextScale = clamp(this._pinchStart.scale * (dist / this._pinchStart.dist), 0.5, 4);
        const worldX = (this._pinchStart.cx - this._pinchStart.offsetX) / this._pinchStart.scale;
        const worldY = (this._pinchStart.cy - this._pinchStart.offsetY) / this._pinchStart.scale;
        this.scale = nextScale;
        this.offsetX = cx - worldX * this.scale;
        this.offsetY = cy - worldY * this.scale;
        this._clampViewport();
        this.invalidateStatic();
        return;
      }

      if (this._interaction.pointerId !== e.pointerId) return;
      e.preventDefault();
      const spec = getPageSpec(this.doc);

      if (this._interaction.type === 'panning') {
        this.offsetX = this._interaction.origOx + (sx - this._interaction.startSx);
        this.offsetY = this._interaction.origOy + (sy - this._interaction.startSy);
        this._clampViewport();
        this.invalidateStatic();
        return;
      }

      if (this._interaction.type === 'erasing') {
        const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [e];
        for (const ce of events) {
          const [cwx, cwy] = this.screenToWorld(ce.clientX, ce.clientY);
          this._eraseAt(cwx, cwy);
        }
        this.renderLive();
        return;
      }

      if (this._interaction.type === 'marquee') {
        this._marqueeRect = normalizeRect(this._interaction.startWx, this._interaction.startWy, wx, wy);
        const hits = findItemsInRect(this.getPage().items, this._marqueeRect);
        const merged = this._interaction.additive ? [...this._interaction.baseIndices, ...hits] : hits;
        this.setSelection(merged, { notify: false });
        return;
      }

      if (this._interaction.type === 'moving') {
        const selected = this.getSelectedItems();
        if (!selected.length) return;
        const gb = groupBounds(selected);
        if (!gb) return;
        const rawDx = wx - this._interaction.lastWx;
        const rawDy = wy - this._interaction.lastWy;
        const [dx, dy] = clampMoveDelta(gb, rawDx, rawDy, spec);
        if (Math.abs(dx) > 0.01 || Math.abs(dy) > 0.01) {
          for (const item of selected) {
            translateItem(item, dx, dy);
          }
          this._interaction.moved = true;
          this.invalidateStatic();
        }
        this._interaction.lastWx = wx;
        this._interaction.lastWy = wy;
        return;
      }

      if (this._interaction.type === 'groupResizing') {
        const ob = this._interaction.origBounds;
        const [cx, cy] = clampPointToPage(wx, wy, spec);
        let x1 = ob.x;
        let y1 = ob.y;
        let x2 = ob.x + ob.w;
        let y2 = ob.y + ob.h;
        const h = this._interaction.handle;
        if (h.includes('w')) x1 = Math.min(cx, x2 - 16);
        if (h.includes('e')) x2 = Math.max(cx, x1 + 16);
        if (h.includes('n')) y1 = Math.min(cy, y2 - 16);
        if (h.includes('s')) y2 = Math.max(cy, y1 + 16);
        const newW = Math.max(16, x2 - x1);
        const newH = Math.max(16, y2 - y1);
        const scaleX = ob.w > 1e-4 ? newW / ob.w : 1;
        const scaleY = ob.h > 1e-4 ? newH / ob.h : 1;
        const pageItems = this.getPage().items;
        for (const [idx, entry] of this._interaction.origItems.entries()) {
          const ib = entry.bounds;
          const rebuilt = cloneJson(entry.item);
          const subNew = {
            x: x1 + (ib.x - ob.x) * scaleX,
            y: y1 + (ib.y - ob.y) * scaleY,
            w: Math.max(4, ib.w * scaleX),
            h: Math.max(4, ib.h * scaleY),
          };
          resizeItemByBounds(rebuilt, ib, subNew);
          pageItems[idx] = rebuilt;
        }
        this._interaction.moved = true;
        this.invalidateStatic();
        return;
      }

      if (this._interaction.type === 'pointDrag') {
        const item = this.getSelectedItem();
        if (!item) return;
        const [cx, cy] = clampPointToPage(wx, wy, spec);
        const idx = this._interaction.ptIndex;
        if (item.k === 'protractor' && idx === 0) {
          const dx = cx - item.p[0][0];
          const dy = cy - item.p[0][1];
          translateItem(item, dx, dy);
        } else if (item.k === 'protractor' && idx === 2) {
          const pc = item.p[0];
          const pe = item.p[1] || [pc[0] + 80, pc[1], 0.5];
          const r = Math.max(30, Math.hypot(pe[0] - pc[0], pe[1] - pc[1]));
          const ang = Math.atan2(cy - pc[1], cx - pc[0]);
          item.p[2] = [round2(pc[0] + r * Math.cos(ang)), round2(pc[1] + r * Math.sin(ang)), 0.5];
        } else {
          let tx = cx;
          let ty = cy;
          if (this.shiftPressed && idx === 1 && item.p[0]) {
            [tx, ty] = constrainPointShift(item.p[0], [cx, cy], item.k);
          }
          item.p[idx] = [round2(tx), round2(ty), 0.5];
        }
        this._interaction.moved = true;
        this.invalidateStatic();
        return;
      }

      if (this._interaction.type === 'resizing') {
        const item = this.getSelectedItem();
        if (!item) return;
        const ob = this._interaction.origBounds;
        const [cx, cy] = clampPointToPage(wx, wy, spec);
        let x1 = ob.x;
        let y1 = ob.y;
        let x2 = ob.x + ob.w;
        let y2 = ob.y + ob.h;
        const h = this._interaction.handle;
        if (h.includes('w')) x1 = Math.min(cx, x2 - 12);
        if (h.includes('e')) x2 = Math.max(cx, x1 + 12);
        if (h.includes('n')) y1 = Math.min(cy, y2 - 12);
        if (h.includes('s')) y2 = Math.max(cy, y1 + 12);
        const rebuilt = cloneJson(this._interaction.origItem);
        resizeItemByBounds(rebuilt, ob, { x: x1, y: y1, w: x2 - x1, h: y2 - y1 });
        this.getPage().items[this.selectedIdx] = rebuilt;
        this._interaction.moved = true;
        this.invalidateStatic();
        return;
      }

      if (this._interaction.type === 'drawing' && this._liveItem) {
        const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [e];
        const s = clamp(this.smooth, 0, 0.85);
        for (const ce of events) {
          const [rawX, rawY] = this.screenToWorld(ce.clientX, ce.clientY);
          const [cwx, cwy] = clampPointToPage(rawX, rawY, spec);
          const pr = ce.pointerType === 'pen' && ce.pressure > 0 ? round3(ce.pressure) : 0.5;
          if (this._interaction.straightened) {
            let ex = cwx;
            let ey = cwy;
            if (this.shiftPressed || e.shiftKey) {
              [ex, ey] = constrainPointShift([this._interaction.startX, this._interaction.startY], [cwx, cwy], 'line');
            }
            this._liveItem.p[1] = [round2(ex), round2(ey), pr];
          } else {
            const smX = this._interaction.lastX * s + cwx * (1 - s);
            const smY = this._interaction.lastY * s + cwy * (1 - s);
            const movedDist = Math.hypot(smX - this._interaction.lastX, smY - this._interaction.lastY);
            if (movedDist >= 0.8) {
              this._liveItem.p.push([round2(smX), round2(smY), pr]);
              this._interaction.lastX = smX;
              this._interaction.lastY = smY;
              this._armHoldStraighten();
            }
          }
        }
        this.renderLive();
        return;
      }

      if (this._interaction.type === 'shape' && this._liveItem) {
        let [cwx, cwy] = clampPointToPage(wx, wy, spec);
        if (this.shiftPressed || e.shiftKey) {
          [cwx, cwy] = constrainPointShift(
            [this._interaction.startX, this._interaction.startY],
            [cwx, cwy],
            this._liveItem.k
          );
        }
        if (this._liveItem.k === 'protractor') {
          const pc = this._liveItem.p[0];
          const r = Math.max(30, Math.hypot(cwx - pc[0], cwy - pc[1]));
          const a1 = Math.atan2(cwy - pc[1], cwx - pc[0]);
          const a2 = a1 - Math.PI / 2;
          this._liveItem.p[1] = [round2(pc[0] + r * Math.cos(a1)), round2(pc[1] + r * Math.sin(a1)), 0.5];
          this._liveItem.p[2] = [round2(pc[0] + r * Math.cos(a2)), round2(pc[1] + r * Math.sin(a2)), 0.5];
        } else {
          this._liveItem.p[1] = [round2(cwx), round2(cwy), 0.5];
        }
        this.renderLive();
      }
    };

    this._onPointerUp = (e) => {
      this._activePointers.delete(e.pointerId);
      if (this._interaction && this._interaction.type === 'pinch') {
        if (this._activePointers.size < 2) {
          this._pinchStart = null;
          this._interaction = null;
          this.onViewChange(this.getViewState());
        }
        return;
      }
      if (!this._interaction || this._interaction.pointerId !== e.pointerId) return;

      this._clearHoldTimer();
      const inter = this._interaction;
      this._interaction = null;

      if (inter.type === 'panning') {
        this._updateCursor();
        this.onViewChange(this.getViewState());
        return;
      }

      if (inter.type === 'erasing') {
        if (inter.erasedAny) {
          this.history.push(inter.snapshot);
          this.onMutate();
        }
        this.renderLive();
        return;
      }

      if (inter.type === 'marquee') {
        const rect = this._marqueeRect;
        this._marqueeRect = null;
        const tiny = !rect || (rect.w * this.scale < 4 && rect.h * this.scale < 4);
        if (tiny) {
          this.setSelection(inter.additive ? inter.baseIndices : []);
        } else {
          this.setSelection(this.selectedIndices);
        }
        return;
      }

      if (inter.type === 'moving' || inter.type === 'resizing' || inter.type === 'groupResizing' || inter.type === 'pointDrag') {
        if (inter.moved) {
          this.history.push(inter.snapshot);
          this.onMutate();
        }
        return;
      }

      if ((inter.type === 'drawing' || inter.type === 'shape') && this._liveItem) {
        const finished = this._liveItem;
        this._liveItem = null;
        // Skip tiny accidental shapes (except stroke taps and protractor)
        if (inter.type === 'shape' && finished.k !== 'protractor') {
          const d = Math.hypot(finished.p[1][0] - finished.p[0][0], finished.p[1][1] - finished.p[0][1]);
          if (d < 4) {
            this.renderLive();
            return;
          }
        }
        this.history.push(this.doc);
        this.getPage().items.push(finished);
        this.invalidateStatic();
        this.onMutate();
      }
    };

    this._onDblClick = (e) => {
      if (this.tool !== 'select') return;
      const [wx, wy] = this.screenToWorld(e.clientX, e.clientY);
      const hitIdx = hitTestItems(this.getPage().items, wx, wy, 10 / this.scale);
      if (hitIdx >= 0 && this.getPage().items[hitIdx].k === 'text') {
        this.setSelection([hitIdx]);
        this.openTextEditor(this.getPage().items[hitIdx], hitIdx);
      }
    };

    this._onWheel = (e) => {
      e.preventDefault();
      const rect = this.liveCanvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      if (e.ctrlKey || e.metaKey) {
        const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
        this.setZoomAt(this.scale * factor, sx, sy);
      } else {
        this.offsetX -= e.deltaX;
        this.offsetY -= e.deltaY;
        this._clampViewport();
        this.invalidateStatic();
        this.onViewChange(this.getViewState());
      }
    };

    this._onPointerLeave = () => {
      this._eraserPos = null;
      if (!this._interaction) this.renderLive();
    };

    el.addEventListener('pointerdown', this._onPointerDown);
    el.addEventListener('pointermove', this._onPointerMove);
    el.addEventListener('pointerup', this._onPointerUp);
    el.addEventListener('pointercancel', this._onPointerUp);
    el.addEventListener('pointerleave', this._onPointerLeave);
    el.addEventListener('dblclick', this._onDblClick);
    el.addEventListener('wheel', this._onWheel, { passive: false });
  }

  _armHoldStraighten() {
    this._clearHoldTimer();
    this._holdTimer = window.setTimeout(() => {
      if (!this._interaction || this._interaction.type !== 'drawing' || !this._liveItem) return;
      const pts = this._liveItem.p;
      if (pts.length < 3) return;
      const p0 = pts[0];
      const pEnd = pts[pts.length - 1];
      if (Math.hypot(pEnd[0] - p0[0], pEnd[1] - p0[1]) < 14) return;
      this._interaction.straightened = true;
      if (this._liveItem.h) {
        this._liveItem.p = [p0, pEnd];
      } else {
        this._liveItem = {
          k: 'line',
          c: this._liveItem.c,
          w: this._liveItem.w,
          a: this._liveItem.a,
          p: [p0, pEnd],
        };
      }
      this.renderLive();
    }, HOLD_MS);
  }

  _cancelCurrentStroke() {
    this._clearHoldTimer();
    this._liveItem = null;
    this._interaction = null;
    this.renderLive();
  }

  _eraseAt(wx, wy) {
    const items = this.getPage().items;
    const radius = (8 + this.width * 1.2) / this.scale;
    let changed = false;
    let selChanged = false;
    for (let i = items.length - 1; i >= 0; i--) {
      if (itemDistance(items[i], wx, wy) <= radius) {
        items.splice(i, 1);
        if (this.selectedIndices.length) {
          const next = [];
          for (const idx of this.selectedIndices) {
            if (idx === i) {
              selChanged = true;
            } else if (idx > i) {
              next.push(idx - 1);
              selChanged = true;
            } else {
              next.push(idx);
            }
          }
          this.selectedIndices = next;
          this.selectedIdx = next.length === 1 ? next[0] : -1;
        }
        changed = true;
      }
    }
    if (selChanged) {
      this.onSelectionChange(this.getSelectedItem(), [...this.selectedIndices]);
    }
    if (changed) {
      if (this._interaction) this._interaction.erasedAny = true;
      this.invalidateStatic();
    }
  }

  openTextEditor(existingItem, existingIdx, wx, wy) {
    this.commitTextEditor();
    const x = existingItem ? existingItem.p[0][0] : wx;
    const y = existingItem ? existingItem.p[0][1] : wy;
    const fontSize = existingItem ? Number(existingItem.w) || 20 : Math.max(14, this.width * 4 + 8);
    const color = existingItem ? existingItem.c : this.color;
    const isBold = existingItem ? Boolean(existingItem.b) : this.bold;
    const [sx, sy] = this.worldToScreen(x, y);

    const ta = document.createElement('textarea');
    ta.className = 'wb-text-editor';
    ta.value = existingItem ? existingItem.t || '' : '';
    ta.placeholder = 'Nhập chữ...';
    ta.style.left = `${clamp(sx, 8, Math.max(8, this.viewW - 180))}px`;
    ta.style.top = `${clamp(sy, 8, Math.max(8, this.viewH - 60))}px`;
    ta.style.fontSize = `${Math.max(12, Math.round(fontSize * this.scale))}px`;
    ta.style.color = color;
    ta.style.fontWeight = isBold ? '700' : '400';

    const state = { ta, existingItem, existingIdx, x, y, fontSize, color, isBold, openedAt: Date.now() };
    this._textEditor = state;
    this.stageEl.appendChild(ta);

    ta.addEventListener('pointerdown', (e) => e.stopPropagation());
    ta.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') {
        e.preventDefault();
        this.commitTextEditor({ cancel: true });
      } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        this.commitTextEditor();
      }
    });
    ta.addEventListener('blur', () => {
      if (Date.now() - state.openedAt < 200) return;
      window.setTimeout(() => {
        if (this._textEditor === state) this.commitTextEditor();
      }, 60);
    });

    window.requestAnimationFrame(() => {
      if (this._textEditor === state) ta.focus();
    });
  }

  commitTextEditor({ cancel = false } = {}) {
    if (!this._textEditor) return;
    const st = this._textEditor;
    this._textEditor = null;
    const text = st.ta.value.trimEnd();
    st.ta.remove();
    if (cancel) return;

    const items = this.getPage().items;
    if (st.existingItem && st.existingIdx >= 0 && st.existingIdx < items.length) {
      if (!text) {
        this.history.push(this.doc);
        items.splice(st.existingIdx, 1);
        this.clearSelection();
      } else if (text !== st.existingItem.t) {
        this.history.push(this.doc);
        st.existingItem.t = text;
      }
      this.invalidateStatic();
      this.onMutate();
    } else if (text) {
      this.history.push(this.doc);
      items.push({
        k: 'text',
        c: st.color,
        w: round2(st.fontSize),
        a: round3(this.alpha),
        p: [[round2(st.x), round2(st.y), 0.5]],
        t: text,
        ...(st.isBold ? { b: true } : {}),
      });
      this.invalidateStatic();
      this.onMutate();
    }
  }

  destroy() {
    this._destroyed = true;
    this._clearHoldTimer();
    this.commitTextEditor({ cancel: true });
    if (this._rafId) window.cancelAnimationFrame(this._rafId);
    if (this._resizeObserver) this._resizeObserver.disconnect();
    const el = this.liveCanvas;
    el.removeEventListener('pointerdown', this._onPointerDown);
    el.removeEventListener('pointermove', this._onPointerMove);
    el.removeEventListener('pointerup', this._onPointerUp);
    el.removeEventListener('pointercancel', this._onPointerUp);
    el.removeEventListener('pointerleave', this._onPointerLeave);
    el.removeEventListener('dblclick', this._onDblClick);
    el.removeEventListener('wheel', this._onWheel);
  }
}
