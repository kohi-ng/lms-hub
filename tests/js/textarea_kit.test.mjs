import test from 'node:test';
import assert from 'node:assert/strict';
import { autoBackspacePair, autoPair, blockMath, continueList, indentLines, outdentLines, wrapSelection } from '../../frontend/js/editor/textarea-kit.js';

test('wrapSelection wraps selected text and toggles matching marks off', () => {
  const wrapped = wrapSelection({ value: 'abc', selStart: 0, selEnd: 3 }, '**', '**', 'text');
  assert.deepEqual(wrapped, { edit: { from: 0, to: 3, insert: '**abc**' }, selStart: 2, selEnd: 5 });
  assert.deepEqual(wrapSelection({ value: '**abc**', selStart: 2, selEnd: 5 }, '**', '**'), {
    edit: { from: 0, to: 7, insert: 'abc' }, selStart: 0, selEnd: 3,
  });
});

test('empty formatting inserts and selects a helpful placeholder', () => {
  assert.deepEqual(wrapSelection({ value: 'x', selStart: 1, selEnd: 1 }, '<u>', '</u>', 'chữ gạch chân'), {
    edit: { from: 1, to: 1, insert: '<u>chữ gạch chân</u>' }, selStart: 4, selEnd: 17,
  });
});

test('indent and outdent every touched line while preserving line breaks', () => {
  const indented = indentLines({ value: 'one\ntwo\nthree', selStart: 1, selEnd: 7 });
  assert.equal(indented.edit.insert, '  one\n  two');
  const outdented = outdentLines({ value: '  one\n  two\nthree', selStart: 3, selEnd: 9 });
  assert.equal(outdented.edit.insert, 'one\ntwo');
});

test('autoPair wraps selections, inserts pairs, skips closers, and pairs can be deleted', () => {
  assert.deepEqual(autoPair({ value: 'x', selStart: 0, selEnd: 1 }, '('), {
    edit: { from: 0, to: 1, insert: '(x)' }, selStart: 1, selEnd: 2,
  });
  assert.equal(autoPair({ value: '', selStart: 0, selEnd: 0 }, '[').edit.insert, '[]');
  assert.deepEqual(autoPair({ value: ')', selStart: 0, selEnd: 0 }, '('), {
    edit: { from: 0, to: 0, insert: '' }, selStart: 1, selEnd: 1,
  });
  assert.equal(autoBackspacePair({ value: '()', selStart: 1, selEnd: 1 }).edit.insert, '');
  assert.equal(autoPair({ value: 'x', selStart: 0, selEnd: 1 }, '$').edit.insert, '$x$');
  assert.equal(autoPair({ value: '', selStart: 0, selEnd: 0 }, '$').edit.insert, '');
});

test('continueList increments ordered markers and exits an empty item', () => {
  assert.equal(continueList({ value: '  3. value', selStart: 10, selEnd: 10 }).edit.insert, '\n  4. ');
  assert.deepEqual(continueList({ value: '- ', selStart: 2, selEnd: 2 }), {
    edit: { from: 0, to: 2, insert: '' }, selStart: 0, selEnd: 0,
  });
});

test('blockMath uses a display math fence', () => {
  assert.equal(blockMath({ value: 'x', selStart: 0, selEnd: 1 }).edit.insert, '$$\nx\n$$');
});
