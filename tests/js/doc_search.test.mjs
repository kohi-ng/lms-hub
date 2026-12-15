import test from 'node:test';
import assert from 'node:assert/strict';
import { findMatches, normalizeForSearch } from '../../frontend/js/components/doc-search.js';

test('normalizeForSearch strips Vietnamese diacritics and preserves source offsets', () => {
  const normalized = normalizeForSearch('Đặng Phương');
  assert.equal(normalized.text, 'dang phuong');
  assert.deepEqual(normalized.map, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
});

test('findMatches ignores diacritics by default and reports original string ranges', () => {
  assert.deepEqual(findMatches('Giải phương trình bậc hai', 'phuong trinh'), [{ start: 5, end: 17 }]);
});

test('findMatches requires two characters, avoids overlaps, and honors case sensitivity', () => {
  assert.deepEqual(findMatches('banana', 'ana'), [{ start: 1, end: 4 }]);
  assert.deepEqual(findMatches('Banana', 'ba', { caseSensitive: true }), []);
  assert.deepEqual(findMatches('Banana', 'Ba', { caseSensitive: true }), [{ start: 0, end: 2 }]);
  assert.deepEqual(findMatches('abc', 'a'), []);
});

test('findMatches caps results at 500 and accepts a smaller maxHits', () => {
  assert.equal(findMatches('aa '.repeat(600), 'aa').length, 500);
  assert.equal(findMatches('aa aa aa', 'aa', { maxHits: 2 }).length, 2);
});
