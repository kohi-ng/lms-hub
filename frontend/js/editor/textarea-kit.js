const PAIRS = new Map([['(', ')'], ['[', ']'], ['{', '}']]);

function selection(state) {
  const value = String(state?.value ?? '');
  const start = Math.max(0, Math.min(value.length, Number(state?.selStart) || 0));
  const end = Math.max(start, Math.min(value.length, Number(state?.selEnd) || start));
  return { value, start, end };
}

function result(value, from, to, insert, selStart, selEnd = selStart) {
  return { edit: { from, to, insert }, selStart, selEnd };
}

export function wrapSelection(state, left, right, placeholder = '') {
  const { value, start, end } = selection(state);
  const selected = value.slice(start, end);
  if (selected && value.slice(start - left.length, start) === left && value.slice(end, end + right.length) === right) {
    return result(value, start - left.length, end + right.length, selected, start - left.length, end - left.length);
  }
  const content = selected || placeholder;
  const insert = `${left}${content}${right}`;
  return result(value, start, end, insert, start + left.length, start + left.length + content.length);
}

function lineStart(value, pos) {
  const i = value.lastIndexOf('\n', Math.max(0, pos - 1));
  return i < 0 ? 0 : i + 1;
}

function lineEnd(value, pos) {
  const i = value.indexOf('\n', pos);
  return i < 0 ? value.length : i;
}

function transformLines(state, remove) {
  const { value, start, end } = selection(state);
  const from = lineStart(value, start);
  const lastPos = end > start && value[end - 1] === '\n' ? end - 1 : end;
  const to = lineEnd(value, lastPos);
  const lines = value.slice(from, to).split('\n');
  let deltaAtStart = 0;
  let deltaAtEnd = 0;
  const mapped = lines.map((line, index) => {
    let next = line;
    if (!remove) next = `  ${line}`;
    else if (line.startsWith('  ')) next = line.slice(2);
    else if (line.startsWith('\t')) next = line.slice(1);
    const delta = next.length - line.length;
    const absoluteLineStart = from + lines.slice(0, index).reduce((n, item) => n + item.length + 1, 0);
    if (start >= absoluteLineStart) deltaAtStart += delta;
    if (end >= absoluteLineStart + line.length) deltaAtEnd += delta;
    return next;
  });
  return result(value, from, to, mapped.join('\n'), Math.max(from, start + deltaAtStart), Math.max(from, end + deltaAtEnd));
}

export function indentLines(state) {
  return transformLines(state, false);
}

export function outdentLines(state) {
  return transformLines(state, true);
}

export function autoPair(state, char) {
  const { value, start, end } = selection(state);
  if (char === '$') {
    if (start === end) return result(value, start, end, '', start);
    return result(value, start, end, `$${value.slice(start, end)}$`, start + 1, end + 1);
  }
  const close = PAIRS.get(char);
  if (!close) return result(value, start, end, char, start + char.length);
  if (start === end && value[start] === close) return result(value, start, end, '', start + 1);
  if (start !== end) return result(value, start, end, `${char}${value.slice(start, end)}${close}`, start + 1, end + 1);
  return result(value, start, end, `${char}${close}`, start + 1);
}

export function autoBackspacePair(state) {
  const { value, start, end } = selection(state);
  if (start !== end || start === 0) return null;
  const before = value[start - 1];
  if (PAIRS.get(before) === value[start] || (before === '$' && value[start] === '$')) {
    return result(value, start - 1, start + 1, '', start - 1);
  }
  return null;
}

export function continueList(state) {
  const { value, start, end } = selection(state);
  if (start !== end) return null;
  const from = lineStart(value, start);
  const to = lineEnd(value, start);
  const line = value.slice(from, to);
  const match = line.match(/^(\s*)(- |\* |(\d+)\. )(.*)$/);
  if (!match || start < from + match[1].length + match[2].length) return null;
  const [, indent, marker, number, text] = match;
  if (!text.trim() && start >= from + line.length) {
    return result(value, from, to, '', from);
  }
  const nextMarker = number ? `${Number(number) + 1}. ` : marker;
  const insert = `\n${indent}${nextMarker}`;
  return result(value, start, end, insert, start + insert.length);
}

export function blockMath(state) {
  return wrapSelection(state, '$$\n', '\n$$', 'x^2');
}

export function applyEdit(textarea, editResult) {
  if (!textarea || !editResult?.edit) return false;
  const { from, to, insert } = editResult.edit;
  const before = textarea.value;
  textarea.setSelectionRange(from, to);
  let applied = false;
  try {
    applied = document.execCommand?.('insertText', false, insert) === true;
  } catch (_err) {
    applied = false;
  }
  const expected = `${before.slice(0, from)}${insert}${before.slice(to)}`;
  if (!applied || textarea.value !== expected) {
    textarea.setRangeText(insert, from, to, 'preserve');
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  }
  textarea.focus();
  textarea.setSelectionRange(editResult.selStart, editResult.selEnd);
  return true;
}
