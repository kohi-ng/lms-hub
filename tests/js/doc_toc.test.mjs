import test from 'node:test';
import assert from 'node:assert/strict';
import { extractToc, slugify, stripFrontMatter, stripHeadingMarkup } from '../../frontend/js/components/doc-toc.js';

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
