export class CalcError extends Error {
  constructor(message) { super(message); this.name = 'CalcError'; }
}

export const FUNCTION_MAP = new Map([
  ['sqrt', Math.sqrt], ['√', Math.sqrt], ['cbrt', Math.cbrt], ['ln', Math.log],
  ['log', Math.log10], ['log10', Math.log10], ['log2', Math.log2], ['exp', Math.exp],
  ['abs', Math.abs], ['sin', Math.sin], ['cos', Math.cos], ['tan', Math.tan],
  ['asin', Math.asin], ['acos', Math.acos], ['atan', Math.atan],
]);

export const CONSTANT_MAP = new Map([
  ['pi', Math.PI], ['π', Math.PI], ['e', Math.E], ['Kw', 1e-14], ['R', 8.314],
  ['F', 96485], ['NA', 6.022e23], ['c', 2.998e8], ['h', 6.626e-34],
  ['kB', 1.381e-23], ['deg', Math.PI / 180], ['ans', 0],
]);

const MAX_LENGTH = 200;
const MAX_DEPTH = 50;
const isDigit = (c) => c >= '0' && c <= '9';
const isAlpha = (c) => /[a-z]/i.test(c || '');

export function tokenize(input) {
  const source = String(input ?? '').trim();
  if (!source) throw new CalcError('Hãy nhập biểu thức cần tính.');
  if (source.length > MAX_LENGTH) throw new CalcError('Biểu thức quá dài (tối đa 200 ký tự).');
  const tokens = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (/\s/.test(ch)) { i += 1; continue; }
    if (isDigit(ch) || (ch === '.' && isDigit(source[i + 1]))) {
      const match = source.slice(i).match(/^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/);
      if (!match) throw new CalcError('Số không hợp lệ.');
      tokens.push({ type: 'number', value: Number(match[0]), raw: match[0] });
      i += match[0].length;
      continue;
    }
    if (ch === ',' && isDigit(source[i - 1]) && isDigit(source[i + 1])) {
      const normalized = `${source.slice(0, i)}.${source.slice(i + 1)}`;
      return tokenize(normalized);
    }
    if (isAlpha(ch) || ch === 'π' || ch === '√') {
      let end = i + 1;
      while (isAlpha(source[end])) end += 1;
      let name = source.slice(i, end);
      if (name === 'log' && (source.slice(end, end + 2) === '10' || source[end] === '2') && !isDigit(source[end + (source[end] === '1' ? 2 : 1)])) {
        const suffix = source.slice(end, end + (source[end] === '1' ? 2 : 1));
        name += suffix;
        end += suffix.length;
      }
      tokens.push({ type: 'name', value: name });
      i = end;
      continue;
    }
    if ('+-*/^()'.includes(ch)) {
      tokens.push({ type: ch === '(' || ch === ')' ? 'paren' : 'op', value: ch === '×' || ch === '·' ? '*' : ch });
      i += 1;
      continue;
    }
    if (ch === '×' || ch === '·') { tokens.push({ type: 'op', value: '*' }); i += 1; continue; }
    throw new CalcError(`Ký tự không hỗ trợ: ${ch}`);
  }
  tokens.push({ type: 'eof', value: '' });
  return tokens;
}

class Parser {
  constructor(tokens) { this.tokens = tokens; this.index = 0; this.depth = 0; }
  peek() { return this.tokens[this.index]; }
  take(value = null) {
    const token = this.peek();
    if (value !== null && token.value !== value) throw new CalcError(`Thiếu dấu '${value}'.`);
    this.index += 1;
    return token;
  }
  enter(fn) {
    this.depth += 1;
    if (this.depth > MAX_DEPTH) throw new CalcError('Biểu thức lồng quá sâu (tối đa 50 cấp).');
    try { return fn(); } finally { this.depth -= 1; }
  }
  parse() {
    const ast = this.additive();
    if (this.peek().type !== 'eof') throw new CalcError(`Không đọc được phần '${this.peek().value}'.`);
    return ast;
  }
  additive() {
    let node = this.multiplicative();
    while (this.peek().value === '+' || this.peek().value === '-') {
      const op = this.take().value;
      node = { type: 'binary', op, left: node, right: this.multiplicative() };
    }
    return node;
  }
  startsFactor(token) {
    return token.type === 'number' || token.type === 'name' || (token.type === 'paren' && token.value === '(');
  }
  multiplicative() {
    let node = this.unary();
    while (true) {
      const token = this.peek();
      if (token.value === '*' || token.value === '/') {
        const op = this.take().value;
        node = { type: 'binary', op, left: node, right: this.unary() };
      } else if (this.startsFactor(token)) {
        node = { type: 'binary', op: '*', left: node, right: this.unary(), implicit: true };
      } else break;
    }
    return node;
  }
  unary() {
    if (this.peek().value === '+' || this.peek().value === '-') {
      const op = this.take().value;
      return { type: 'unary', op, value: this.unary() };
    }
    return this.power();
  }
  power() {
    let node = this.primary();
    if (this.peek().value === '^') {
      this.take('^');
      node = { type: 'binary', op: '^', left: node, right: this.enter(() => this.unary()) };
    }
    return node;
  }
  primary() {
    return this.enter(() => {
      const token = this.peek();
      if (token.type === 'number') { this.take(); return { type: 'number', value: token.value }; }
      if (token.type === 'paren' && token.value === '(') {
        this.take('(');
        const expr = this.additive();
        this.take(')');
        return { type: 'group', value: expr };
      }
      if (token.type === 'name') {
        this.take();
        if (FUNCTION_MAP.has(token.value)) {
          let arg;
          if (this.peek().value === '(') {
            this.take('(');
            arg = this.additive();
            this.take(')');
          } else {
            const next = this.peek();
            if (!this.startsFactor(next) && next.value !== '+' && next.value !== '-') throw new CalcError(`Hàm ${token.value} cần một đối số.`);
            arg = this.enter(() => this.unary());
          }
          return { type: 'call', name: token.value, arg };
        }
        if (CONSTANT_MAP.has(token.value)) return { type: 'constant', name: token.value };
        throw new CalcError(`Tên hàm hoặc hằng số không được hỗ trợ: ${token.value}`);
      }
      throw new CalcError(token.type === 'eof' ? 'Biểu thức chưa đầy đủ.' : `Không mong đợi '${token.value}'.`);
    });
  }
}

export function parseExpression(input) {
  return new Parser(tokenize(input)).parse();
}

function checkFinite(value) {
  if (!Number.isFinite(value)) throw new CalcError('Kết quả không hữu hạn; hãy kiểm tra phép chia hoặc số mũ.');
  return value;
}

export function evaluateExpression(ast, { ans = 0 } = {}) {
  function visit(node, depth = 0) {
    if (depth > MAX_DEPTH) throw new CalcError('Biểu thức lồng quá sâu (tối đa 50 cấp).');
    if (node.type === 'number') return node.value;
    if (node.type === 'group') return visit(node.value, depth + 1);
    if (node.type === 'constant') return node.name === 'ans' ? Number(ans) || 0 : CONSTANT_MAP.get(node.name);
    if (node.type === 'unary') return checkFinite(node.op === '-' ? -visit(node.value, depth + 1) : visit(node.value, depth + 1));
    if (node.type === 'call') {
      const fn = FUNCTION_MAP.get(node.name);
      return checkFinite(fn(visit(node.arg, depth + 1)));
    }
    if (node.type === 'binary') {
      const a = visit(node.left, depth + 1);
      const b = visit(node.right, depth + 1);
      if (node.op === '+') return checkFinite(a + b);
      if (node.op === '-') return checkFinite(a - b);
      if (node.op === '*') return checkFinite(a * b);
      if (node.op === '/') {
        if (b === 0) throw new CalcError('Không thể chia cho 0.');
        return checkFinite(a / b);
      }
      if (node.op === '^') return checkFinite(a ** b);
    }
    throw new CalcError('Không thể tính biểu thức này.');
  }
  return checkFinite(visit(ast));
}

export function calculate(input, options = {}) {
  const ast = parseExpression(input);
  return { ast, value: evaluateExpression(ast, options) };
}

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  return Number.isInteger(n) ? Math.max(min, Math.min(max, n)) : fallback;
}

export function formatResult(value, settings = {}, { inMath = false } = {}) {
  const n = checkFinite(Number(value));
  const mode = settings.mode === 'sig' ? 'sig' : 'fixed';
  const decimals = clampInt(settings.decimals, 0, 6, 2);
  const sig = clampInt(settings.sig, 1, 8, 3);
  const sci = settings.sci !== false;
  const abs = Math.abs(n);
  // Keep values like 10^-2.15 readable as 7.08 × 10^-3, as required by the
  // editor example; rounding these to two decimals would otherwise show 0.01.
  if (sci && abs > 0 && (abs < 1e-2 || abs >= 1e5)) {
    const coefficient = mode === 'sig' ? n.toExponential(sig - 1) : n.toExponential(decimals);
    const [mantissa, exponent] = coefficient.split('e');
    const tex = `${mantissa.replace(/\.?0+$/, '')} \\times 10^{${Number(exponent)}}`;
    return inMath ? tex : `$${tex}$`;
  }
  if (mode === 'sig') {
    const rounded = Number(n.toPrecision(sig));
    return Object.is(rounded, -0) ? '0' : String(rounded);
  }
  const fixed = n.toFixed(decimals);
  return fixed;
}

function latex(node, parentPrec = 0) {
  if (node.type === 'number') return String(node.value);
  if (node.type === 'constant') return node.name === 'pi' || node.name === 'π' ? '\\pi' : node.name === 'deg' ? '\\mathrm{deg}' : node.name;
  if (node.type === 'group') return `\\left(${latex(node.value)}\\right)`;
  if (node.type === 'call') {
    const arg = latex(node.arg);
    if (node.name === 'sqrt' || node.name === '√') return `\\sqrt{${arg}}`;
    if (node.name === 'cbrt') return `\\sqrt[3]{${arg}}`;
    const fn = node.name === 'log' || node.name === 'log10' ? '\\log_{10}' : `\\${node.name}`;
    return `${fn}\\left(${arg}\\right)`;
  }
  if (node.type === 'unary') return `${node.op}${latex(node.value, 30)}`;
  if (node.type === 'binary') {
    if (node.op === '/') return `\\frac{${latex(node.left)}}{${latex(node.right)}}`;
    if (node.op === '^') return `${latex(node.left, 30)}^{${latex(node.right)}}`;
    const prec = node.op === '+' || node.op === '-' ? 10 : 20;
    const symbol = node.op === '*' ? '\\cdot' : node.op;
    const text = `${latex(node.left, prec)} ${symbol} ${latex(node.right, prec + (node.op === '-' ? 1 : 0))}`;
    return prec < parentPrec ? `\\left(${text}\\right)` : text;
  }
  return '';
}

export function exprToLatex(ast) { return latex(ast); }

function hasMeaningfulOperation(node) {
  if (node.type === 'constant' || node.type === 'call') return true;
  if (node.type === 'unary') return hasMeaningfulOperation(node.value);
  if (node.type === 'group') return hasMeaningfulOperation(node.value);
  if (node.type === 'binary') return true;
  return false;
}

export function extractExpression(lineBeforeTrigger, options = {}) {
  const source = String(lineBeforeTrigger ?? '').replace(/\s+$/, '');
  if (!source) return null;
  const starts = new Set([0]);
  for (let i = 0; i < source.length; i += 1) {
    if (/\s/.test(source[i]) || ['=', ':', ';', '$'].includes(source[i])) starts.add(i + 1);
  }
  for (const from of [...starts].sort((a, b) => a - b)) {
    const tail = source.slice(from);
    const leading = tail.search(/\S/);
    const actualFrom = leading < 0 ? source.length : from + leading;
    const expression = source.slice(actualFrom).trim();
    if (!expression) continue;
    try {
      const ast = parseExpression(expression);
      if (!hasMeaningfulOperation(ast)) continue;
      const inMath = (source.slice(0, actualFrom).match(/(?<!\\)\$/g) || []).length % 2 === 1;
      return { expression, ast, value: evaluateExpression(ast, options), inMath, from: actualFrom };
    } catch (_err) {
      // Try the next natural boundary (space, '=', ':', ';', or math opener).
    }
  }
  return null;
}
