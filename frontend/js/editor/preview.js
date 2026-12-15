import { renderSafeMarkdown } from '../md.js';

export function createEditorPreview({ editor, textarea, preview, toggle, errorChip }) {
  let explicitChoice = false;
  let timer = null;
  let frame = null;
  let resumeSyncTimer = null;
  let syncPaused = false;
  let destroyed = false;

  try {
    const saved = localStorage.getItem('lms_editor_preview');
    if (saved === '1' || saved === '0') {
      explicitChoice = true;
      setEnabled(saved === '1');
    } else {
      setEnabled(editor.getBoundingClientRect().width >= 640);
    }
  } catch (_err) {
    setEnabled(editor.getBoundingClientRect().width >= 640);
  }

  function setEnabled(enabled) {
    preview.hidden = !enabled;
    toggle.setAttribute('aria-checked', enabled ? 'true' : 'false');
    toggle.classList.toggle('is-on', enabled);
    toggle.textContent = enabled ? 'Xem trước' : 'Xem trước';
    editor.classList.toggle('preview-disabled', !enabled);
    if (enabled) renderNow();
  }

  function renderNow() {
    if (destroyed || preview.hidden) return;
    renderSafeMarkdown(preview, textarea.value, { errorColor: true });
    const errors = [...preview.querySelectorAll('.katex-error')];
    errorChip.hidden = errors.length === 0;
    errorChip.textContent = `${errors.length} lỗi công thức`;
    errorChip.title = errors[0]?.getAttribute('title') || '';
  }

  function scheduleRender() {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      renderNow();
    }, 180);
  }

  function onInput() {
    scheduleRender();
    scheduleScrollSync();
  }

  function scheduleScrollSync() {
    if (!syncPaused && !preview.hidden) {
      if (frame !== null) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = null;
        const range = textarea.scrollHeight - textarea.clientHeight;
        const ratio = range > 0 ? textarea.scrollTop / range : 0;
        preview.scrollTop = ratio * Math.max(0, preview.scrollHeight - preview.clientHeight);
      });
    }
  }

  function onPreviewScroll() {
    syncPaused = true;
    if (resumeSyncTimer) clearTimeout(resumeSyncTimer);
    resumeSyncTimer = setTimeout(() => {
      syncPaused = false;
      resumeSyncTimer = null;
    }, 600);
  }

  function onToggle() {
    explicitChoice = true;
    const enabled = toggle.getAttribute('aria-checked') !== 'true';
    try { localStorage.setItem('lms_editor_preview', enabled ? '1' : '0'); } catch (_err) { /* storage can be disabled */ }
    setEnabled(enabled);
  }

  function onResize() {
    if (explicitChoice) return;
    setEnabled(editor.getBoundingClientRect().width >= 640);
  }

  function onErrorChip() {
    const first = preview.querySelector('.katex-error');
    first?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  textarea.addEventListener('input', onInput);
  textarea.addEventListener('scroll', scheduleScrollSync, { passive: true });
  preview.addEventListener('scroll', onPreviewScroll, { passive: true });
  toggle.addEventListener('click', onToggle);
  errorChip.addEventListener('click', onErrorChip);
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(onResize) : null;
  observer?.observe(editor);

  return {
    render: renderNow,
    destroy() {
      destroyed = true;
      if (timer) clearTimeout(timer);
      if (frame !== null) cancelAnimationFrame(frame);
      if (resumeSyncTimer) clearTimeout(resumeSyncTimer);
      observer?.disconnect();
      textarea.removeEventListener('input', onInput);
      textarea.removeEventListener('scroll', scheduleScrollSync);
      preview.removeEventListener('scroll', onPreviewScroll);
      toggle.removeEventListener('click', onToggle);
      errorChip.removeEventListener('click', onErrorChip);
    },
  };
}
