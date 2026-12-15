import test from 'node:test';
import assert from 'node:assert/strict';
import { computeScaledSize, IMAGE_QUALITIES, pickImageFiles } from '../../frontend/js/editor/paste-image.js';

test('pickImageFiles accepts PNG, JPEG, and WebP only', () => {
  const png = { type: 'image/png' };
  const jpg = { type: 'image/jpeg' };
  const webp = { type: 'image/webp' };
  const svg = { type: 'image/svg+xml' };
  const text = { type: 'text/plain' };
  assert.deepEqual(pickImageFiles([png, jpg, webp, svg, text]), [png, jpg, webp]);
});

test('pickImageFiles can read clipboard DataTransferItems', () => {
  const file = { type: 'image/png' };
  assert.deepEqual(pickImageFiles([{ getAsFile: () => file }, { getAsFile: () => null }]), [file]);
});

test('computeScaledSize keeps aspect ratio and never enlarges', () => {
  assert.deepEqual(computeScaledSize(6000, 3000, 3000), { width: 3000, height: 1500 });
  assert.deepEqual(computeScaledSize(1200, 800, 3000), { width: 1200, height: 800 });
  assert.deepEqual(computeScaledSize(0, 800, 3000), { width: 0, height: 0 });
});

test('compression quality ladder is descending', () => {
  assert.deepEqual(IMAGE_QUALITIES, [0.9, 0.8, 0.7, 0.6]);
});
