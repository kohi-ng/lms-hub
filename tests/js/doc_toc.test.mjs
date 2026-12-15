import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPdfPageUrl,
  extractToc,
  filterTocItems,
  normalizeCustomToc,
  parseTocJsonText,
  resolveMarkdownTarget,
  slugify,
  stripFrontMatter,
  stripHeadingMarkup,
} from '../../frontend/js/components/doc-toc.js';

test('stripFrontMatter removes only a valid leading YAML block', () => {
  const source = '---\ntitle: Test\n---\n# Bài học';
  assert.equal(stripFrontMatter(source), '# Bài học');
  assert.equal(stripFrontMatter('# Heading\n---\nnot front matter'), '# Heading\n---\nnot front matter');
});

test('slugify removes Vietnamese marks, maps đ, and normalizes separators', () => {
  assert.equal(slugify('Định luật II — Newton'), 'dinh-luat-ii-newton');
});

test('heading markup is reduced to readable text', () => {
  assert.equal(stripHeadingMarkup('Cân bằng **axit** `$H^+$` [bài học](./lesson.md)'), 'Cân bằng axit H + bài học');
});

test('extractToc skips front matter and fenced code, captures h1-h4, and suffixes duplicate slugs', () => {
  const toc = extractToc('---\ntitle: Demo\n---\n# Cân bằng\n\n```md\n## Bỏ qua\n```\n## Cân bằng\n### Phương trình\n##### Không lấy');
  assert.deepEqual(toc.map(({ depth, title, id }) => ({ depth, title, id })), [
    { depth: 1, title: 'Cân bằng', id: 'can-bang' },
    { depth: 2, title: 'Cân bằng', id: 'can-bang-2' },
    { depth: 3, title: 'Phương trình', id: 'phuong-trinh' },
  ]);
});

test('normalizeCustomToc flattens nested children, computes pdfPage with page_offset, and preserves ancestors', () => {
  const norm = normalizeCustomToc({
    schema_version: '1.0',
    title: 'Giáo trình Hóa',
    page_offset: 10,
    items: [
      {
        title: 'Chương 1. Axit',
        page: 1,
        children: [
          { title: '1.1 Cân bằng', page: 3, note: 'Trọng tâm' },
          { title: '1.2 ĐKP', page: 8 },
        ],
      },
      { title: 'Chương 2. Đệm', page: 15 },
    ],
  });
  assert.equal(norm.title, 'Giáo trình Hóa');
  assert.equal(norm.pageOffset, 10);
  assert.equal(norm.items.length, 4);
  assert.equal(norm.items[0].hasChildren, true);
  assert.equal(norm.items[0].pdfPage, 11);
  assert.equal(norm.items[1].depth, 2);
  assert.equal(norm.items[1].pdfPage, 13);
  assert.deepEqual(norm.items[1].pathIds, [norm.items[0].id]);

  // Accent-insensitive filtering retains ancestor chapter
  const filtered = filterTocItems(norm.items, 'can bang');
  assert.deepEqual(filtered.map((x) => x.title), ['Chương 1. Axit', '1.1 Cân bằng']);
});

test('resolveMarkdownTarget matches anchor, heading, and fallback title accurately', () => {
  const headings = [
    { id: '1-dinh-luat-tac-dung-khoi-luong', text: '1. Định luật tác dụng khối lượng' },
    { id: '2-phuong-trinh-dkp', text: '2. Phương trình điều kiện proton (ĐKP)' },
  ];
  assert.equal(resolveMarkdownTarget({ anchor: '2-phuong-trinh-dkp', title: 'X' }, headings)?.id, '2-phuong-trinh-dkp');
  assert.equal(resolveMarkdownTarget({ heading: 'dinh luat tac dung khoi luong', title: 'X' }, headings)?.id, '1-dinh-luat-tac-dung-khoi-luong');
  assert.equal(resolveMarkdownTarget({ title: '2. Phương trình điều kiện proton (ĐKP)' }, headings)?.id, '2-phuong-trinh-dkp');
});

test('buildPdfPageUrl sets reliable page query and hash fragment, and parseTocJsonText validates input', () => {
  assert.equal(buildPdfPageUrl('http://localhost/api/files/book.pdf', 14), 'http://localhost/api/files/book.pdf?p=14#page=14');
  assert.equal(buildPdfPageUrl('http://localhost/api/files/book.pdf?p=2#page=2', 9), 'http://localhost/api/files/book.pdf?p=9#page=9');

  const ok = parseTocJsonText(JSON.stringify({ schema_version: '1.0', items: [{ title: 'A', page: 2 }] }));
  assert.equal(ok.valid, true);
  assert.equal(ok.count, 1);

  assert.equal(parseTocJsonText('{broken').valid, false);
  assert.equal(parseTocJsonText('{"schema_version":"2.0","items":[{"title":"A"}]}').valid, false);
  assert.equal(parseTocJsonText('{"items":[]}').valid, false);
});
