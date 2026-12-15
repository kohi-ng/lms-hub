import { icon } from '../icons.js';
import { escapeHtml } from '../md.js';
import { applyEdit, autoBackspacePair, autoPair, blockMath, continueList, indentLines, outdentLines, wrapSelection } from './textarea-kit.js';
import { compressImage, pickImageFiles } from './paste-image.js';
import { createEditorPreview } from './preview.js';

export const SHORTCUTS = [
  ['Ctrl/Cmd+B', 'Đậm'], ['Ctrl/Cmd+I', 'Nghiêng'], ['Ctrl/Cmd+U', 'Gạch chân'],
  ['Ctrl/Cmd+M', 'Công thức inline'], ['Ctrl/Cmd+Shift+M', 'Công thức khối'],
  ['Tab / Shift+Tab', 'Thụt lề'], ['Alt+P', 'Bật/tắt xem trước'], ['Ctrl/Cmd+S', 'Lưu ngay'],
  ['Esc rồi Tab', 'Rời khung soạn'],
];

export function mountStemEditor(root, { value = '', onChange = () => {}, onSave = () => {}, onAttachImage = () => {}, onToast = () => {} } = {}) {
  root.innerHTML = `
    <section class="stem-editor" aria-label="Trình soạn thảo bài làm">
      <div class="stem-toolbar" role="toolbar" aria-label="Định dạng bài làm">
        <button class="btn btn-sm" data-action="bold" type="button" aria-label="Đậm" title="Đậm (Ctrl+B)"><strong>B</strong></button>
        <button class="btn btn-sm" data-action="italic" type="button" aria-label="Nghiêng" title="Nghiêng (Ctrl+I)"><em>I</em></button>
        <button class="btn btn-sm" data-action="underline" type="button" aria-label="Gạch chân" title="Gạch chân (Ctrl+U)"><u>U</u></button>
        <span class="stem-toolbar-sep" aria-hidden="true"></span>
        <button class="btn btn-sm" data-action="list" type="button">Danh sách</button>
        <button class="btn btn-sm" data-action="numbered" type="button">Số</button>
        <button class="btn btn-sm" data-action="code" type="button">Khối mã</button>
        <span class="stem-toolbar-sep" aria-hidden="true"></span>
        <div data-slot="insert"><button class="btn btn-sm" data-action="inline-math" type="button">Công thức $</button></div>
        <div data-slot="tools"></div>
        <div class="stem-toolbar-spacer"></div>
        <button class="btn btn-sm stem-preview-toggle" role="switch" aria-checked="true" type="button">Xem trước</button>
        <div data-slot="status"></div>
        <button class="btn btn-sm stem-help-trigger" type="button" aria-label="Phím tắt" aria-haspopup="dialog">?</button>
      </div>
      <div class="stem-help-popover" role="dialog" aria-label="Phím tắt trình soạn thảo" hidden></div>
      <div class="stem-editor-columns">
        <textarea class="textarea md-editor-area stem-textarea" aria-label="Nội dung bài làm" placeholder="Nhập bài làm bằng Markdown và công thức LaTeX...">${escapeHtml(value)}</textarea>
        <div class="md-preview-box md-body stem-preview" aria-label="Xem trước bài làm"></div>
      </div>
      <button class="chip chip-err stem-error-chip" type="button" hidden></button>
      <div class="stem-drop-overlay" aria-hidden="true">Thả ảnh để đính kèm</div>
    </section>`;

  const editor = root.querySelector('.stem-editor');
  const textarea = root.querySelector('.stem-textarea');
  const preview = root.querySelector('.stem-preview');
  const toggle = root.querySelector('.stem-preview-toggle');
  const errorChip = root.querySelector('.stem-error-chip');
  const helpButton = root.querySelector('.stem-help-trigger');
  const helpPopover = root.querySelector('.stem-help-popover');
  const dropOverlay = root.querySelector('.stem-drop-overlay');
  const keyHandlers = new Set();
  const shortcutItems = [...SHORTCUTS];
  let tabReleased = false;
  const tabHandlers = [];
  let destroyed = false;

  function renderHelp() {
    helpPopover.innerHTML = `<strong>Phím tắt</strong><ul>${shortcutItems.map(([key, label]) => `<li><kbd>${escapeHtml(key)}</kbd> ${escapeHtml(label)}</li>`).join('')}</ul>`;
  }
  renderHelp();

  function state() {
    return { value: textarea.value, selStart: textarea.selectionStart, selEnd: textarea.selectionEnd };
  }

  function runEdit(edit) {
    if (edit) applyEdit(textarea, edit);
  }

  function emitInput() {
    onChange(textarea.value, textarea);
  }

  function toggleHelp(open = helpPopover.hidden) {
    helpPopover.hidden = !open;
    helpButton.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) {
      helpPopover.style.top = `${helpButton.offsetTop + helpButton.offsetHeight + 4}px`;
    } else {
      helpButton.focus();
    }
  }

  function onHelpClick(e) {
    e.stopPropagation();
    toggleHelp();
  }

  function onOutsideClick(e) {
    if (!helpPopover.hidden && !editor.contains(e.target)) toggleHelp(false);
  }

  function onKeyDown(e) {
    for (const handler of keyHandlers) {
      if (handler(e) === true) { e.preventDefault(); return; }
    }

    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (mod && key === 's') {
      e.preventDefault();
      onSave();
      return;
    }
    if (e.key === 'Escape') {
      tabReleased = true;
      if (!helpPopover.hidden) { e.preventDefault(); toggleHelp(false); }
      return;
    }
    if (e.key === 'Tab' && !tabReleased) {
      for (const handler of tabHandlers) {
        if (handler(e) === true) { e.preventDefault(); return; }
      }
      e.preventDefault();
      runEdit(e.shiftKey ? outdentLines(state()) : indentLines(state()));
      return;
    }
    if (mod && ['b', 'i', 'u'].includes(key)) {
      e.preventDefault();
      const spec = key === 'b' ? ['**', '**', 'chữ đậm'] : key === 'i' ? ['*', '*', 'chữ nghiêng'] : ['<u>', '</u>', 'chữ gạch chân'];
      runEdit(wrapSelection(state(), ...spec));
      return;
    }
    if (mod && key === 'm') {
      e.preventDefault();
      runEdit(e.shiftKey ? blockMath(state()) : wrapSelection(state(), '$', '$', 'H^+'));
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && !mod) {
      const edit = continueList(state());
      if (edit) { e.preventDefault(); runEdit(edit); }
      return;
    }
    if (e.key === 'Backspace') {
      const edit = autoBackspacePair(state());
      if (edit) { e.preventDefault(); runEdit(edit); }
      return;
    }
    if (['(', '[', '{', '$'].includes(e.key) && !mod && !e.altKey) {
      const edit = autoPair(state(), e.key);
      if (edit && (edit.edit.insert !== e.key || edit.edit.from !== edit.edit.to)) {
        e.preventDefault(); runEdit(edit);
      }
      return;
    }
    if ([')', ']', '}'].includes(e.key) && textarea.value[textarea.selectionStart] === e.key && textarea.selectionStart === textarea.selectionEnd) {
      e.preventDefault(); textarea.setSelectionRange(textarea.selectionStart + 1, textarea.selectionStart + 1);
    }
  }

  function onInput() { emitInput(); }
  function onFocus() { tabReleased = false; }
  function onPaste(e) {
    const files = pickImageFiles(e.clipboardData?.items || []);
    if (!files.length) return;
    e.preventDefault();
    void attachFiles(files);
  }
  async function attachFiles(files) {
    for (const file of files) {
      try { await onAttachImage(await compressImage(file)); }
      catch (err) { onToast(err.message || 'Không xử lý được ảnh.', 'err'); }
    }
  }
  function hasFiles(e) { return [...(e.dataTransfer?.types || [])].includes('Files'); }
  function onDragEnter(e) { if (hasFiles(e)) { e.preventDefault(); editor.classList.add('is-dragging'); } }
  function onDragOver(e) { if (hasFiles(e)) e.preventDefault(); }
  function onDragLeave(e) { if (!editor.contains(e.relatedTarget)) editor.classList.remove('is-dragging'); }
  function onDrop(e) {
    editor.classList.remove('is-dragging');
    const files = pickImageFiles(e.dataTransfer?.items || []);
    if (!files.length) return;
    e.preventDefault();
    void attachFiles(files);
  }
  function onGlobalKeyDown(e) {
    if (document.querySelector('.wb-overlay, .modal-backdrop')) return;
    if (e.altKey && e.key.toLowerCase() === 'p') {
      e.preventDefault();
      toggle.click();
    }
  }

  const previewController = createEditorPreview({ editor, textarea, preview, toggle, errorChip });
  textarea.addEventListener('keydown', onKeyDown);
  textarea.addEventListener('input', onInput);
  textarea.addEventListener('focus', onFocus);
  textarea.addEventListener('paste', onPaste);
  editor.addEventListener('dragenter', onDragEnter);
  editor.addEventListener('dragover', onDragOver);
  editor.addEventListener('dragleave', onDragLeave);
  editor.addEventListener('drop', onDrop);
  helpButton.addEventListener('click', onHelpClick);
  document.addEventListener('pointerdown', onOutsideClick);
  window.addEventListener('keydown', onGlobalKeyDown);

  editor.querySelectorAll('[data-action]').forEach((button) => button.addEventListener('click', () => {
    const action = button.dataset.action;
    if (action === 'bold') runEdit(wrapSelection(state(), '**', '**', 'chữ đậm'));
    else if (action === 'italic') runEdit(wrapSelection(state(), '*', '*', 'chữ nghiêng'));
    else if (action === 'underline') runEdit(wrapSelection(state(), '<u>', '</u>', 'chữ gạch chân'));
    else if (action === 'inline-math') runEdit(wrapSelection(state(), '$', '$', 'H^+'));
    else if (action === 'list') runEdit(wrapSelection(state(), '\n- ', '', 'Ý chính'));
    else if (action === 'numbered') runEdit(wrapSelection(state(), '\n1. ', '', 'Ý chính'));
    else if (action === 'code') runEdit(wrapSelection(state(), '\n```\n', '\n```\n', 'nội dung'));
  }));

  return {
    getTextarea: () => textarea,
    getSlot: (name) => [...root.querySelectorAll('[data-slot]')].find((el) => el.dataset.slot === name) || null,
    applyEdit: (edit) => applyEdit(textarea, edit),
    onKeyDown(handler) { keyHandlers.add(handler); return () => keyHandlers.delete(handler); },
    onInput(handler) { textarea.addEventListener('input', handler); return () => textarea.removeEventListener('input', handler); },
    setTabHandler(handler) { tabHandlers.push(handler); return () => { const index = tabHandlers.indexOf(handler); if (index >= 0) tabHandlers.splice(index, 1); }; },
    addShortcuts(items) {
      shortcutItems.push(...items);
      renderHelp();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      previewController.destroy();
      textarea.removeEventListener('keydown', onKeyDown);
      textarea.removeEventListener('input', onInput);
      textarea.removeEventListener('focus', onFocus);
      textarea.removeEventListener('paste', onPaste);
      editor.removeEventListener('dragenter', onDragEnter);
      editor.removeEventListener('dragover', onDragOver);
      editor.removeEventListener('dragleave', onDragLeave);
      editor.removeEventListener('drop', onDrop);
      helpButton.removeEventListener('click', onHelpClick);
      document.removeEventListener('pointerdown', onOutsideClick);
      window.removeEventListener('keydown', onGlobalKeyDown);
      keyHandlers.clear();
      tabHandlers.length = 0;
      root.replaceChildren();
    },
  };
}
