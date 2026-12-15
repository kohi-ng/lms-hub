import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DOCK_MODES,
  loadDockMode,
  normalizeDockMode,
  orientationForMode,
  saveDockMode,
} from '../../frontend/js/wb/dock.js';

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
  };
}

test('DOCK_MODES exposes only top and right fixed modes', () => {
  assert.deepEqual(DOCK_MODES, ['top', 'right']);
  assert.equal(normalizeDockMode('top'), 'top');
  assert.equal(normalizeDockMode('right'), 'right');
  assert.equal(normalizeDockMode('left'), 'top');
  assert.equal(normalizeDockMode('bottom'), 'top');
  assert.equal(normalizeDockMode('invalid'), 'top');
});

test('orientationForMode maps top to horizontal and right to vertical', () => {
  assert.equal(orientationForMode('top'), 'horizontal');
  assert.equal(orientationForMode('right'), 'vertical');
});

test('loadDockMode and saveDockMode persist and migrate legacy v1 state', () => {
  const storage = createMemoryStorage({
    lms_wb_dock_v1: JSON.stringify({ edge: 'right', offset: 0.5, collapsed: false }),
  });
  assert.equal(loadDockMode(storage), 'right');

  saveDockMode('top', storage);
  assert.equal(loadDockMode(storage), 'top');

  saveDockMode('right', storage);
  assert.equal(loadDockMode(storage), 'right');
});
