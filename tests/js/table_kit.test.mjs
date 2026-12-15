import test from 'node:test';
import assert from 'node:assert/strict';
import { buildIceTable, buildTable, buildVariationTable, cellRanges, formatTable, isTableLine, nextCellPos } from '../../frontend/js/editor/table-kit.js';

test('buildTable creates a Markdown header, separator, and requested body rows', () => {
  assert.equal(buildTable(2, 1, ['Tên', 'Giá trị']), '| Tên | Giá trị |\n| --- | --- |\n|  |  |');
});

test('builds ICE and variation table templates', () => {
  assert.match(buildIceTable(), /Ban đầu \| Phản ứng \| Cân bằng/);
  assert.match(buildVariationTable(), /y′/);
});

test('detects table lines and returns trimmed cell ranges', () => {
  const line = '| alpha | beta |';
  assert.equal(isTableLine(line), true);
  assert.deepEqual(cellRanges(line).map(({ start, end }) => line.slice(start, end)), ['alpha', 'beta']);
  assert.equal(isTableLine('plain text'), false);
});

test('nextCellPos moves within rows, down table rows, and adds a row at the end', () => {
  const value = '| a | b |\n| --- | --- |\n| c | d |';
  const first = nextCellPos({ value, selStart: 2 }, 1);
  assert.equal(value[first.position], 'b');
  const lastHeaderCell = nextCellPos({ value, selStart: 6 }, 1);
  assert.equal(value[lastHeaderCell.position], 'c');
  const lastCell = nextCellPos({ value, selStart: value.length - 2 }, 1);
  assert.ok(lastCell.edit);
  assert.match(lastCell.edit.insert, /\|  \|  \|/);
  const previous = nextCellPos({ value, selStart: value.length - 2 }, -1);
  assert.ok(previous.position < value.length - 2);
});

test('formatTable aligns all table columns without changing surrounding text', () => {
  const source = 'Intro\n| a | long |\n| --- | :---: |\n| value | x |\nEnd';
  const formatted = formatTable(source);
  assert.match(formatted, /\| a     \| long \|/);
  assert.match(formatted, /\| ----- \| :---: \|/);
  assert.ok(formatted.startsWith('Intro\n'));
  assert.ok(formatted.endsWith('\nEnd'));
});
