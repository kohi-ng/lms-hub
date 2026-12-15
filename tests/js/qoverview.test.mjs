import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildOverviewItems,
  excerptFromPrompt,
  filterOverviewItems,
  nextGridIndex,
} from '../../frontend/js/components/qoverview.js';

test('excerptFromPrompt strips code/images/markdown and never cuts inside $...$', () => {
  const md = '# Câu 1\n![hinh](a.png)\n```py\nx=1\n```\nTính **pH** của dung dịch $CH_3COOH$ $0.1M$ với hằng số cân bằng $K_a = 1.8 \\times 10^{-5}$ ở nhiệt độ chuẩn 25 độ C.';
  const ex = excerptFromPrompt(md, 62);
  assert.ok(!ex.includes('```'));
  assert.ok(!ex.includes('!['));
  assert.ok(!ex.includes('**'));
  assert.ok(ex.endsWith('…'));
  // Every '$' in excerpt must be balanced (never cut inside math)
  const dollars = (ex.match(/(?<!\\)\$/g) || []).length;
  assert.equal(dollars % 2, 0, `Unbalanced $ in excerpt: ${ex}`);

  // Short text stays intact without ellipsis
  assert.equal(excerptFromPrompt('Tính pH $NaH_2PO_4$', 110), 'Tính pH $NaH_2PO_4$');
});

test('buildOverviewItems maps states, media flags, and hides verdict in exam mode', () => {
  const questions = [
    { qid: 'Q01', type: 'mcq', points: 2, prompt_md: 'pH = ?' },
    { qid: 'Q02', type: 'constructed', points: 5, prompt_md: 'Giải thích **ĐKP**' },
    { qid: 'Q03', type: 'lab', points: 3, prompt_md: 'Thí nghiệm chuẩn độ' },
  ];
  const answerMap = new Map([
    ['Q01', { qid: 'Q01', choice_key: 'B', grade_status: 'graded', is_correct: true }],
    ['Q02', { qid: 'Q02', text_answer: 'pH = 4.66', board: { items_count: 3 }, attachments: [{ id: 1, source: 'board' }] }],
    ['Q03', { qid: 'Q03', text_answer: '', attachments: [{ id: 2, source: 'upload' }] }],
  ]);

  const practiceItems = buildOverviewItems({ questions, answerMap, currentIdx: 1, mode: 'practice' });
  assert.equal(practiceItems[0].verdict, 'correct');
  assert.equal(practiceItems[0].state, 'done');
  assert.equal(practiceItems[1].isCurrent, true);
  assert.equal(practiceItems[1].hasText, true);
  assert.equal(practiceItems[1].hasBoard, true);
  assert.equal(practiceItems[1].hasAtt, false); // board PNG does not count as manual upload
  assert.equal(practiceItems[2].typeLabel, 'Thực hành / Lab');
  assert.equal(practiceItems[2].hasAtt, true);
  assert.equal(practiceItems[2].state, 'done');

  // Exam mode MUST NOT expose MCQ verdict
  const examItems = buildOverviewItems({ questions, answerMap, currentIdx: 0, mode: 'exam' });
  assert.equal(examItems[0].verdict, null);
});

test('filterOverviewItems filters all, todo, done, media', () => {
  const items = [
    { qid: 'Q01', state: 'done', hasBoard: false, hasAtt: false },
    { qid: 'Q02', state: 'empty', hasBoard: false, hasAtt: false },
    { qid: 'Q03', state: 'done', hasBoard: true, hasAtt: false },
    { qid: 'Q04', state: 'done', hasBoard: false, hasAtt: true },
  ];
  assert.equal(filterOverviewItems(items, 'all').length, 4);
  assert.deepEqual(
    filterOverviewItems(items, 'todo').map((i) => i.qid),
    ['Q02']
  );
  assert.deepEqual(
    filterOverviewItems(items, 'done').map((i) => i.qid),
    ['Q01', 'Q03', 'Q04']
  );
  assert.deepEqual(
    filterOverviewItems(items, 'media').map((i) => i.qid),
    ['Q03', 'Q04']
  );
});

test('nextGridIndex navigates arrows, Home, End and clamps bounds', () => {
  assert.equal(nextGridIndex(0, 'ArrowLeft', 3, 7), 0);
  assert.equal(nextGridIndex(0, 'ArrowRight', 3, 7), 1);
  assert.equal(nextGridIndex(1, 'ArrowDown', 3, 7), 4);
  assert.equal(nextGridIndex(5, 'ArrowDown', 3, 7), 6);
  assert.equal(nextGridIndex(4, 'ArrowUp', 3, 7), 1);
  assert.equal(nextGridIndex(1, 'ArrowUp', 3, 7), 0);
  assert.equal(nextGridIndex(4, 'Home', 3, 7), 0);
  assert.equal(nextGridIndex(1, 'End', 3, 7), 6);
});
