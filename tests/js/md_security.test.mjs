import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeMarkdownToHtml, stripUnsafeImages } from '../../frontend/js/md.js';

test('Markdown sanitizer forbids active content and unsafe images while keeping safe course images', () => {
  const previousWindow = globalThis.window;
  let seenOptions;
  globalThis.window = {
    marked: {
      parse: () =>
        '<u>x</u><script>alert(1)</script><img src="x" onerror="alert(1)"><img src="api/files/courses/CHEM201/chart.png" alt="chart">',
    },
    DOMPurify: {
      sanitize: (_html, options) => {
        seenOptions = options;
        return '<u>x</u><img src="x"><img src="api/files/courses/CHEM201/chart.png" alt="chart">';
      },
    },
  };

  try {
    const out = sanitizeMarkdownToHtml('<u>x</u><script>alert(1)</script><img src=x onerror=alert(1)>');
    assert.equal(out, '<u>x</u><img src="api/files/courses/CHEM201/chart.png" alt="chart">');
    assert.ok(seenOptions.FORBID_TAGS.includes('script'));
    assert.ok(!seenOptions.FORBID_TAGS.includes('img'));
    assert.ok(seenOptions.FORBID_ATTR.includes('onerror'));
    assert.equal(stripUnsafeImages('<img src="https://evil.example/p.png"><img src="x">'), '');
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
});
