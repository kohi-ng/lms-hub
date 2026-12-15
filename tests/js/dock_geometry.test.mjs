import test from 'node:test';
import assert from 'node:assert/strict';
import { clampOffset, normalizeDockState, orientationForEdge, snapEdge } from '../../frontend/js/wb/dock.js';

const stage = { left: 10, top: 20, right: 410, bottom: 620, width: 400, height: 600 };

test('snapEdge picks the nearest of all four stage edges', () => {
  assert.equal(snapEdge(stage, { x: 14, y: 300 }), 'left');
  assert.equal(snapEdge(stage, { x: 408, y: 300 }), 'right');
  assert.equal(snapEdge(stage, { x: 200, y: 22 }), 'top');
  assert.equal(snapEdge(stage, { x: 200, y: 618 }), 'bottom');
});

test('dock orientation follows the selected edge', () => {
  assert.equal(orientationForEdge('left'), 'vertical');
  assert.equal(orientationForEdge('right'), 'vertical');
  assert.equal(orientationForEdge('top'), 'horizontal');
  assert.equal(orientationForEdge('bottom'), 'horizontal');
});

test('dock offset and stored preferences are normalized', () => {
  assert.equal(clampOffset(-2), 0);
  assert.equal(clampOffset(2), 1);
  assert.equal(clampOffset('bad'), 0.5);
  assert.deepEqual(normalizeDockState({ edge: 'diagonal', offset: 3, collapsed: 1 }), {
    edge: 'right', offset: 1, collapsed: true,
  });
});
