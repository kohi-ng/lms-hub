import test from 'node:test';
import assert from 'node:assert/strict';
import { CalcError, calculate, exprToLatex, extractExpression, formatResult } from '../../frontend/js/editor/calc.js';

const value = (expr, options) => calculate(expr, options).value;

test('arithmetic, precedence, signed exponents and right associative powers', () => {
  assert.equal(value('2 + 3 * 4'), 14);
  assert.equal(value('2^3^2'), 512);
  assert.equal(value('-2^2'), -4);
  assert.equal(value('10^-2.15'), 10 ** -2.15);
  assert.equal(value('5e-3'), 0.005);
});

test('decimal comma and implicit multiplication', () => {
  assert.equal(value('0,05 * 2'), 0.1);
  assert.equal(value('2(3+4)'), 14);
  assert.equal(value('3pi'), 3 * Math.PI);
  assert.equal(value('2sqrt(4)'), 4);
  assert.equal(value('(1+2)(3+4)'), 21);
  assert.equal(value('2 × 3 · 4'), 24);
});

test('function calls and shorthand parse sqrt12.3 and log100 safely', () => {
  assert.ok(Math.abs(value('sqrt12.3') - Math.sqrt(12.3)) < 1e-12);
  assert.equal(value('log100'), 2);
  assert.equal(value('log10(1000)'), 3);
  assert.equal(value('log2(8)'), 3);
  assert.equal(value('abs(-4) + cbrt(8)'), 6);
});

test('Map-backed constants and ans are available', () => {
  assert.equal(value('Kw'), 1e-14);
  assert.equal(value('2ans', { ans: 4 }), 8);
});

test('result formatting supports fixed, significant and scientific notation', () => {
  assert.equal(formatResult(value('1234 + sqrt12.3')), '1237.51');
  assert.equal(formatResult(1237.507, { mode: 'sig', sig: 3 }), '1240');
  assert.equal(formatResult(10 ** -2.15), '$7.08 \\times 10^{-3}$');
  assert.equal(formatResult(10 ** -2.15, {}, { inMath: true }), '7.08 \\times 10^{-3}');
  assert.equal(formatResult(0.0005, { decimals: 1, sci: false }), '0.0');
});

test('expression LaTeX preserves fractions, roots and powers', () => {
  const ast = calculate('sqrt(1/4) + 2^3').ast;
  assert.match(exprToLatex(ast), /\\sqrt\{\\frac\{1\}\{4\}\}/);
  assert.match(exprToLatex(ast), /2\^\{3\}/);
});

test('extractExpression finds the first complete suffix and detects math context', () => {
  const found = extractExpression('Answer: 1234 + sqrt12.3');
  assert.equal(found.expression, '1234 + sqrt12.3');
  assert.ok(Math.abs(found.value - 1237.507134) < 0.001);
  const math = extractExpression('$10^-2.15');
  assert.equal(math.inMath, true);
  assert.equal(exprToLatex(math.ast), '10^{-2.15}');
  assert.equal(extractExpression('just words'), null);
});

test('rejects prototype names, unsupported calls, division by zero, malformed and oversized input', () => {
  for (const expr of ['constructor', '__proto__', 'process.exit(1)', 'alert(1)', '1/0', '((', 'x'.repeat(300)]) {
    assert.throws(() => calculate(expr), CalcError, expr.slice(0, 30));
  }
});
