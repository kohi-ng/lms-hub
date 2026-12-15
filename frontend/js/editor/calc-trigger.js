import { icon } from '../icons.js';
import { calculate, exprToLatex, extractExpression, formatResult } from './calc.js';
import { applyEdit } from './textarea-kit.js';

const SETTINGS_KEY = 'lms_calc_settings_v1';
const DEFAULTS = { mode: 'fixed', decimals: 2, sig: 3, sci: true };
const CONSTANTS = [['pi', 'π'], ['e', 'e'], ['Kw', 'Kw'], ['R', 'R'], ['F', 'F'], ['NA', 'Nₐ'], ['c', 'c'], ['h', 'h'], ['kB', 'kB'], ['deg', 'deg']];

function loadSettings() {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') }; }
  catch (_err) { return { ...DEFAULTS }; }
}

export function mountCalculator(editor, onToast = () => {}) {
  const textarea = editor.getTextarea();
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'btn btn-sm calc-open-btn';
  button.innerHTML = `${icon('calc')} Máy tính`;
  button.setAttribute('aria-haspopup', 'dialog');
  button.setAttribute('aria-expanded', 'false');
  editor.getSlot('tools')?.append(button);

  const popover = document.createElement('section');
  popover.className = 'calc-popover';
  popover.hidden = true;
  popover.setAttribute('role', 'dialog');
  popover.setAttribute('aria-label', 'Máy tính STEM');
  document.body.append(popover);
  let settings = loadSettings();

  function persist() {
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch (_err) { /* storage can be disabled */ }
  }
  function close() {
    popover.hidden = true;
    popover.classList.remove('ui3-popover-open');
    button.setAttribute('aria-expanded', 'false');
    button.focus();
  }
  function open() {
    popover.hidden = false;
    popover.classList.add('ui3-popover-open');
    button.setAttribute('aria-expanded', 'true');
    if (window.innerWidth < 700) {
      popover.style.top = '';
      popover.style.left = '';
    } else {
      const rect = button.getBoundingClientRect();
      popover.style.top = `${Math.min(window.innerHeight - 24, rect.bottom + 6)}px`;
      popover.style.left = `${Math.max(8, Math.min(window.innerWidth - 360, rect.left))}px`;
    }
    popover.querySelector('input')?.focus();
  }
  function render() {
    popover.innerHTML = `
      <div class="calc-popover-head"><strong>Máy tính</strong><button class="btn btn-sm" data-close type="button" aria-label="Đóng">×</button></div>
      <label class="calc-field">Biểu thức thử nhanh<input data-expression type="text" autocomplete="off" placeholder="2(3 + 4) + sqrt12.3" /></label>
      <div class="calc-settings">
        <label>Kiểu làm tròn<select data-mode><option value="fixed">Số thập phân</option><option value="sig">Chữ số có nghĩa</option></select></label>
        <label data-decimals-wrap>Số thập phân<input data-decimals type="number" min="0" max="6" value="${settings.decimals}" /></label>
        <label data-sig-wrap>Chữ số có nghĩa<input data-sig type="number" min="1" max="8" value="${settings.sig}" /></label>
        <label class="calc-check"><input data-sci type="checkbox" ${settings.sci ? 'checked' : ''} /> Dạng khoa học tự động</label>
      </div>
      <div class="calc-result" data-result aria-live="polite"></div>
      <div class="calc-constants" aria-label="Hằng số">${CONSTANTS.map(([value, label]) => `<button class="btn btn-sm" type="button" data-constant="${value}" title="Chèn ${value}">${label}</button>`).join('')}</div>
      <div class="calc-examples"><span class="small muted">Ví dụ trigger</span>
        <button class="btn btn-sm" type="button" data-example="1234 + sqrt12.3 /=">1234 + √12.3 /=</button>
        <button class="btn btn-sm" type="button" data-example="$10^-2.15 ==">10^-2.15 ==</button>
        <button class="btn btn-sm" type="button" data-example="log100 /=">log100 /=</button>
      </div>
      <button class="btn btn-primary btn-block" data-insert type="button">Chèn kết quả</button>`;
    popover.querySelector('[data-mode]').value = settings.mode;
    popover.querySelector('[data-decimals-wrap]').hidden = settings.mode !== 'fixed';
    popover.querySelector('[data-sig-wrap]').hidden = settings.mode !== 'sig';
    popover.querySelector('[data-close]').addEventListener('click', close);
    popover.querySelector('[data-mode]').addEventListener('change', (e) => { settings.mode = e.target.value; persist(); render(); });
    popover.querySelector('[data-decimals]').addEventListener('change', (e) => { settings.decimals = Math.max(0, Math.min(6, Number(e.target.value) || 0)); persist(); });
    popover.querySelector('[data-sig]').addEventListener('change', (e) => { settings.sig = Math.max(1, Math.min(8, Number(e.target.value) || 1)); persist(); });
    popover.querySelector('[data-sci]').addEventListener('change', (e) => { settings.sci = e.target.checked; persist(); });
    popover.querySelectorAll('[data-constant]').forEach((btn) => btn.addEventListener('click', () => insertText(btn.dataset.constant)));
    popover.querySelectorAll('[data-example]').forEach((btn) => btn.addEventListener('click', () => insertText(btn.dataset.example)));
    popover.querySelector('[data-insert]').addEventListener('click', insertResult);
    popover.querySelector('[data-expression]').addEventListener('input', refreshResult);
    refreshResult();
  }
  function insertText(text) {
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    applyEdit(textarea, { edit: { from: start, to: end, insert: text }, selStart: start + text.length, selEnd: start + text.length });
    close();
  }
  function refreshResult() {
    const input = popover.querySelector('[data-expression]');
    const result = popover.querySelector('[data-result]');
    if (!input || !result || !input.value.trim()) { if (result) result.textContent = ''; return; }
    try {
      const { value } = calculate(input.value);
      result.textContent = formatResult(value, settings);
      result.dataset.value = String(value);
    } catch (err) {
      result.textContent = err.message;
      result.dataset.value = '';
    }
  }
  function insertResult() {
    const input = popover.querySelector('[data-expression]');
    if (!input?.value.trim()) return;
    try {
      const { value } = calculate(input.value);
      insertText(formatResult(value, settings));
    } catch (err) { onToast(`Không tính được: ${err.message}`, 'err'); }
  }
  function onButtonClick() {
    if (popover.hidden) { render(); open(); } else close();
  }
  function onOutside(e) { if (!popover.hidden && !popover.contains(e.target) && e.target !== button) close(); }
  function onKey(e) {
    if (!popover.hidden && e.key === 'Escape') { e.preventDefault(); close(); }
  }

  function onInput() {
    const caret = textarea.selectionStart;
    if (caret !== textarea.selectionEnd) return;
    const before = textarea.value.slice(0, caret);
    const trigger = before.endsWith('/=') ? '/=' : before.endsWith('==') ? '==' : null;
    if (!trigger) return;
    const triggerFrom = caret - trigger.length;
    const lineStart = before.lastIndexOf('\n') + 1;
    const prefix = before.slice(lineStart, triggerFrom);
    const found = extractExpression(prefix);
    if (!found) {
      applyEdit(textarea, { edit: { from: triggerFrom, to: caret, insert: '' }, selStart: triggerFrom });
      onToast('Không tính được: biểu thức không hợp lệ.', 'err');
      return;
    }
    const left = lineStart + found.from;
    if (trigger === '/=') {
      const text = formatResult(found.value, settings, { inMath: found.inMath });
      applyEdit(textarea, { edit: { from: left, to: caret, insert: text }, selStart: left + text.length });
    } else {
      const expr = found.inMath ? exprToLatex(found.ast) : found.expression;
      const rhs = formatResult(found.value, settings, { inMath: found.inMath });
      const text = `${expr} = ${rhs}`;
      applyEdit(textarea, { edit: { from: left, to: caret, insert: text }, selStart: left + text.length });
    }
  }

  button.addEventListener('click', onButtonClick);
  document.addEventListener('pointerdown', onOutside);
  window.addEventListener('keydown', onKey);
  textarea.addEventListener('input', onInput);
  render();
  return {
    destroy() {
      button.removeEventListener('click', onButtonClick);
      document.removeEventListener('pointerdown', onOutside);
      window.removeEventListener('keydown', onKey);
      textarea.removeEventListener('input', onInput);
      popover.remove();
      button.remove();
    },
  };
}
