import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DEFAULT_SMOOTH,
  GRID,
  HOLD_MS,
  HistoryStack,
  MAX_UNDO,
  PAGE_FORMATS,
  PX_PER_CM,
  clampMoveDelta,
  clampPointToPage,
  createEmptyDoc,
  findItemsInRect,
  getPageSpec,
  groupBounds,
  isPointInPage,
  itemBounds,
  itemIntersectsRect,
  normalizeDoc,
  normalizeRect,
  pointWidth,
  rectsIntersect,
  segmentIntersectsRect,
  serializeDoc,
  translateItem,
} from '../../frontend/js/wb/model.js';

test('constants and PAGE_FORMATS match PNOTE_NOTES and A5 96dpi spec', () => {
  assert.equal(HOLD_MS, 550);
  assert.equal(GRID, 32);
  assert.equal(MAX_UNDO, 200);
  assert.equal(DEFAULT_SMOOTH, 0.35);
  assert.ok(Math.abs(PX_PER_CM - 96 / 2.54) < 1e-9);
  assert.deepEqual(
    { w: PAGE_FORMATS.a5_portrait.w, h: PAGE_FORMATS.a5_portrait.h },
    { w: 559, h: 794 }
  );
  assert.deepEqual(
    { w: PAGE_FORMATS.a5_landscape.w, h: PAGE_FORMATS.a5_landscape.h },
    { w: 794, h: 559 }
  );
  assert.equal(PAGE_FORMATS.free.format, 'free');
});

test('pointWidth computes pressure formula w*(0.35 + 1.3*p)', () => {
  assert.ok(Math.abs(pointWidth(4, [0, 0, 0.5]) - 4 * (0.35 + 1.3 * 0.5)) < 1e-9);
  assert.ok(Math.abs(pointWidth(4, [0, 0, 0]) - 4 * 0.35) < 1e-9);
  assert.ok(Math.abs(pointWidth(4, [0, 0, 1]) - 4 * 1.65) < 1e-9);
});

test('round-trip .pnote v2 with all 9 item kinds, rounding, unknown meta & image preserved', () => {
  const raw = {
    version: 2,
    current: 0,
    meta: {
      lesson_key: 'CHEM201::L01',
      question_id: 'Q02',
      custom_desktop_tag: 'NoteStudio-4.2',
      page: { format: 'A5', orientation: 'portrait', w: 559, h: 794 },
    },
    pages: [
      {
        bg: { color: '#fbf6e9', pattern: 'lines' },
        items: [
          { k: 'stroke', c: '#25283a', w: 3.1234, a: 1, p: [[10.126, 20.456, 0.54321], [30.789, 40.999, 0.87654]] },
          { k: 'stroke', h: true, c: '#eab308', w: 12, a: 0.35, p: [[12, 15, 0.5], [100, 15, 0.5]] },
          { k: 'line', c: '#e11d48', w: 2, a: 1, p: [[1, 2, 0.5], [50, 60, 0.5]] },
          { k: 'arrow', c: '#2563eb', w: 2.5, a: 1, p: [[5, 5, 0.5], [80, 90, 0.5]] },
          { k: 'rect', f: true, c: '#16a34a', w: 2, a: 0.6, p: [[10, 10, 0.5], [60, 40, 0.5]] },
          { k: 'ellipse', c: '#7c3aed', w: 2, a: 1, p: [[20, 20, 0.5], [90, 70, 0.5]] },
          { k: 'text', b: true, c: '#25283a', w: 18, a: 1, t: 'pH = 7.00', p: [[30, 30, 0.5]], bx: [120.456, 40.123] },
          { k: 'image', c: '#000', w: 1, a: 1, p: [[15, 25, 0], [120, 80, 0]], i: 'iVBORw0KGgo=' },
          { k: 'ruler', c: '#25283a', w: 2, a: 1, p: [[40, 200, 0.5], [240, 200, 0.5]] },
          { k: 'protractor', c: '#0ea5e9', w: 2, a: 1, p: [[250, 300, 0.5], [330, 300, 0.5], [250, 220, 0.5]] },
        ],
      },
    ],
  };

  const out = serializeDoc(raw);
  assert.equal(out.version, 2);
  assert.equal(out.meta.custom_desktop_tag, 'NoteStudio-4.2');
  assert.equal(out.pages[0].items.length, 10);

  // Coordinate 2dp, pressure 3dp
  assert.deepEqual(out.pages[0].items[0].p[0], [10.13, 20.46, 0.543]);
  assert.equal(out.pages[0].items[0].w, 3.12);

  // Highlighter flag preserved
  assert.equal(out.pages[0].items[1].h, true);
  assert.equal(out.pages[0].items[1].a, 0.35);

  // Image p[1] = [w, h, 0] preserved & translate only moves p[0]
  const img = out.pages[0].items[7];
  assert.equal(img.k, 'image');
  assert.equal(img.i, 'iVBORw0KGgo=');
  assert.deepEqual(itemBounds(img), { x: 15, y: 25, w: 120, h: 80 });
  translateItem(img, 10, -5);
  assert.deepEqual(img.p[0], [25, 20, 0]);
  assert.deepEqual(img.p[1], [120, 80, 0]);
});

test('v1 single-page document upgrades cleanly to v2', () => {
  const v1 = {
    version: 1,
    bg: { color: '#eceef2', pattern: 'dots' },
    items: [{ k: 'line', c: '#25283a', w: 2, a: 1, p: [[10, 10, 0.5], [90, 90, 0.5]] }],
  };
  const upgraded = normalizeDoc(v1, { lesson_key: 'CHEM201::L01' });
  assert.equal(upgraded.version, 2);
  assert.equal(upgraded.current, 0);
  assert.equal(upgraded.pages.length, 1);
  assert.equal(upgraded.pages[0].bg.color, '#eceef2');
  assert.equal(upgraded.pages[0].bg.pattern, 'dots');
  assert.equal(upgraded.pages[0].items.length, 1);
  assert.equal(upgraded.meta.lesson_key, 'CHEM201::L01');
});

test('A5 page-lock boundary checks and move clamping', () => {
  const doc = createEmptyDoc();
  const spec = getPageSpec(doc);
  assert.equal(spec.locked, true);
  assert.equal(spec.w, 559);
  assert.equal(spec.h, 794);

  assert.equal(isPointInPage(0, 0, spec), true);
  assert.equal(isPointInPage(559, 794, spec), true);
  assert.equal(isPointInPage(-1, 10, spec), false);
  assert.equal(isPointInPage(560, 10, spec), false);

  assert.deepEqual(clampPointToPage(-20, 900, spec), [0, 794]);

  const [dx, dy] = clampMoveDelta({ x: 500, y: 700, w: 50, h: 50 }, 100, 200, spec);
  assert.equal(500 + dx, 509);
  assert.equal(700 + dy, 744);
});

test('HistoryStack supports up to 200 undo/redo steps and coalescing', () => {
  const h = new HistoryStack(MAX_UNDO);
  for (let i = 0; i < 205; i++) {
    h.push({ step: i });
  }
  assert.equal(h.undoStack.length, 200);
  assert.equal(h.undoStack[0].step, 5);

  const prev = h.undo({ step: 205 });
  assert.equal(prev.step, 204);
  assert.equal(h.canRedo(), true);
  const redone = h.redo(prev);
  assert.equal(redone.step, 205);

  // Coalesce within 800ms window into 1 undo step
  h.clear();
  const pushed1 = h.push({ color: 'red' }, { coalesceKey: 'restyle:0:0', coalesceMs: 800, now: 1000 });
  const pushed2 = h.push({ color: 'blue' }, { coalesceKey: 'restyle:0:0', coalesceMs: 800, now: 1400 });
  const pushed3 = h.push({ color: 'green' }, { coalesceKey: 'restyle:0:0', coalesceMs: 800, now: 2500 });
  assert.equal(pushed1, true);
  assert.equal(pushed2, false);
  assert.equal(pushed3, true);
  assert.equal(h.undoStack.length, 2);
});

test('marquee rectangle selection detects intersecting strokes, shapes, and computes groupBounds', () => {
  const rect = normalizeRect(120, 120, 40, 40);
  assert.deepEqual(rect, { x: 40, y: 40, w: 80, h: 80 });
  assert.equal(rectsIntersect(rect, { x: 100, y: 100, w: 40, h: 40 }), true);
  assert.equal(rectsIntersect(rect, { x: 200, y: 200, w: 20, h: 20 }), false);

  // Diagonal crossing without endpoints inside rect
  assert.equal(segmentIntersectsRect(0, 140, 140, 0, rect), true);
  assert.equal(segmentIntersectsRect(0, 10, 200, 10, rect), false);

  const items = [
    // 0: stroke inside rect
    { k: 'stroke', c: '#25283a', w: 3, a: 1, p: [[50, 50, 0.5], [90, 90, 0.5]] },
    // 1: L-shaped stroke whose AABB overlaps rect, but actual segments stay outside [40..120, 40..120]
    { k: 'stroke', c: '#25283a', w: 2, a: 1, p: [[10, 10, 0.5], [10, 160, 0.5], [160, 160, 0.5]] },
    // 2: rect overlapping marquee
    { k: 'rect', c: '#e11d48', w: 2, a: 1, p: [[110, 110, 0.5], [170, 150, 0.5]] },
    // 3: text far outside
    { k: 'text', c: '#25283a', w: 18, a: 1, t: 'Far', p: [[300, 300, 0.5]] },
  ];

  assert.equal(itemIntersectsRect(items[0], rect), true);
  assert.equal(itemIntersectsRect(items[1], rect), false);
  assert.equal(itemIntersectsRect(items[2], rect), true);
  assert.equal(itemIntersectsRect(items[3], rect), false);

  const hits = findItemsInRect(items, rect);
  assert.deepEqual(hits, [0, 2]);

  const gb = groupBounds([items[0], items[2]]);
  assert.deepEqual(gb, { x: 50, y: 50, w: 120, h: 100 });
  assert.equal(groupBounds([]), null);
});
