import assert from 'node:assert/strict';
import test from 'node:test';

import { computeCenterIndex, computeItemDistance } from '../../frontend/js/components/carousel.js';
import {
  SNAP_POINTS,
  defaultDockForViewport,
  nearestSnapPoint,
  nextSnapCycle,
} from '../../frontend/js/components/refpane.js';

test('carousel computeCenterIndex picks closest item center', () => {
  assert.equal(computeCenterIndex([], 100), 0);
  assert.equal(computeCenterIndex([40, 120, 200, 280], 35), 0);
  assert.equal(computeCenterIndex([40, 120, 200, 280], 115), 1);
  assert.equal(computeCenterIndex([40, 120, 200, 280], 250), 3);
});

test('carousel computeItemDistance clamps normalized distance to [0, 2]', () => {
  assert.equal(computeItemDistance(100, 100, 50), 0);
  assert.equal(computeItemDistance(150, 100, 50), 1);
  assert.equal(computeItemDistance(500, 100, 50), 2);
});

test('RefPane snap point ranking and cycling', () => {
  assert.equal(SNAP_POINTS.length, 5);
  assert.equal(nearestSnapPoint(0).id, 'collapsed');
  assert.equal(nearestSnapPoint(30).id, 'third');
  assert.equal(nearestSnapPoint(48).id, 'half');
  assert.equal(nearestSnapPoint(70).id, 'two-thirds');
  assert.equal(nearestSnapPoint(95).id, 'full');

  assert.equal(nextSnapCycle('collapsed').id, 'third');
  assert.equal(nextSnapCycle('third').id, 'half');
  assert.equal(nextSnapCycle('full').id, 'collapsed');
});

test('RefPane defaultDockForViewport adapts to landscape >=900px vs portrait/phone', () => {
  assert.equal(defaultDockForViewport(1280, 800), 'left');
  assert.equal(defaultDockForViewport(900, 700), 'left');
  assert.equal(defaultDockForViewport(820, 1180), 'top');
  assert.equal(defaultDockForViewport(375, 812), 'top');
  assert.equal(defaultDockForViewport(900, 1200), 'top');
});
