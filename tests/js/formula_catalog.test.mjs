import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { FORMULA_CATALOG, listFormulaItems } from '../../frontend/js/editor/formula-catalog.js';
import { parseSnippet } from '../../frontend/js/editor/snippets.js';

const require = createRequire(import.meta.url);
const katex = require('../../frontend/vendor/katex/katex.min.js');

test('catalog has the requested groups, topics, eight items per topic, and unique IDs', () => {
  assert.deepEqual(FORMULA_CATALOG.map((group) => group.label), ['Toán', 'Lý', 'Hóa', 'Đặc biệt']);
  assert.ok(FORMULA_CATALOG.every((group) => group.topics.every((topic) => topic.items.length >= 8)));
  const ids = listFormulaItems().map((item) => item.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('every non-mhchem item renders with KaTeX without parse errors', () => {
  for (const item of listFormulaItems()) {
    if (/\\ce\s*\{/.test(item.tex)) continue;
    const tex = parseSnippet(item.tex).text;
    assert.doesNotThrow(() => katex.renderToString(tex, { throwOnError: true }), `${item.id}: ${tex}`);
  }
});

test('chemistry organic reactions include mhchem snippets and common acid-base notation stays TeX', () => {
  const items = listFormulaItems();
  assert.ok(items.some((item) => item.topicId === 'organic' && item.tex.includes('\\ce{')));
  assert.ok(items.some((item) => item.id === 'equilibrium-ph-henderson' && !item.tex.includes('\\ce{')));
});
