import test from 'node:test';
import assert from 'node:assert/strict';
import { adjustSnippetStops, nextSnippetStop, parseSnippet, replaceFirstSnippetStop } from '../../frontend/js/editor/snippets.js';

test('parseSnippet removes numbered and default tab stops, ordering $0 last', () => {
  assert.deepEqual(parseSnippet('\\frac{${1:tử}}{${2:mẫu}}$0'), {
    text: '\\frac{tử}{mẫu}',
    stops: [{ n: 1, start: 6, end: 8 }, { n: 2, start: 10, end: 13 }, { n: 0, start: 14, end: 14 }],
  });
});

test('adjustSnippetStops shifts later ranges and expands the active range on input', () => {
  const stops = [{ n: 1, start: 2, end: 4 }, { n: 2, start: 8, end: 10 }];
  assert.deepEqual(adjustSnippetStops(stops, { from: 3, to: 3, insertedLength: 2 }), [
    { n: 1, start: 2, end: 6 }, { n: 2, start: 10, end: 12 },
  ]);
});

test('nextSnippetStop advances and returns -1 at the end', () => {
  assert.equal(nextSnippetStop([{}, {}, {}], 0), 1);
  assert.equal(nextSnippetStop([{}, {}, {}], 2), -1);
});

test('replaceFirstSnippetStop inserts the active selection and shifts later stops', () => {
  const replaced = replaceFirstSnippetStop(parseSnippet('\\frac{${1:x}}{${2:y}}$0'), 'a+b');
  assert.equal(replaced.text, '\\frac{a+b}{y}');
  assert.deepEqual(replaced.stops, [{ n: 1, start: 6, end: 9 }, { n: 2, start: 11, end: 12 }, { n: 0, start: 13, end: 13 }]);
});
