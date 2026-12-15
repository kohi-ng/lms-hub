import { icon } from '../icons.js';
import { escapeHtml } from '../md.js';
import { showToast } from '../state.js';
import { TOC_TEMPLATES, parseTocJsonText } from './doc-toc.js';

export function openTocModal({
  targetKind = 'pdf', // 'pdf' | 'markdown' | 'lecture' | 'other'
  targetTitle = 'Tài liệu',
  sidecarHint = '',
  initialToc = null,
  onSave = async () => {},
  onDelete = null,
} = {}) {
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  document.body.appendChild(backdrop);

  const isPdf = targetKind === 'pdf';
  const defaultTemplate = isPdf ? TOC_TEMPLATES.pdf : TOC_TEMPLATES.markdown;
  const initialJson = initialToc
    ? JSON.stringify(initialToc, null, 2)
    : '';
  let busy = false;

  const close = () => {
    if (!busy) {
      document.removeEventListener('keydown', onKeyDown);
      backdrop.remove();
    }
  };
  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
  };
  document.addEventListener('keydown', onKeyDown);
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close();
  });

  backdrop.innerHTML = `
    <div class="modal-card stack" role="dialog" aria-modal="true" aria-label="Nạp mục lục JSON" style="max-width:680px">
      <div class="row" style="justify-content:space-between;align-items:flex-start">
        <div style="flex:1;min-width:0">
          <h2 class="section-title" style="margin:0">Mục lục JSON · ${escapeHtml(targetTitle)}</h2>
          ${sidecarHint ? `<div class="small muted">Lưu thành <span class="mono">${escapeHtml(sidecarHint)}</span> (hoặc thả tệp <span class="mono">*.toc.json</span> vào cùng thư mục trên Drive).</div>` : ''}
        </div>
        <button class="btn btn-sm btn-ghost" type="button" data-toc-close aria-label="Đóng" style="flex-shrink:0">${icon('x')}</button>
      </div>

      <div class="row-wrap">
        <label class="btn btn-sm" style="cursor:pointer">
          ${icon('upload')} Chọn tệp .toc.json
          <input type="file" accept=".json,application/json" data-toc-file hidden />
        </label>
        <button class="btn btn-sm" type="button" data-toc-sample="pdf">Mẫu cho PDF</button>
        <button class="btn btn-sm" type="button" data-toc-sample="markdown">Mẫu cho Bài giảng / Docs</button>
        <button class="btn btn-sm btn-ghost" type="button" data-toc-download>${icon('download')} Tải tệp mẫu</button>
      </div>

      <div class="stack-sm">
        <label class="small muted" for="toc-json-input">Nội dung JSON (chuẩn <code>schema_version: "1.0"</code>)</label>
        <textarea id="toc-json-input" class="textarea mono toc-modal-textarea" spellcheck="false" placeholder='Dán JSON mục lục tại đây hoặc chọn tệp .toc.json...'>${escapeHtml(initialJson)}</textarea>
      </div>

      <div data-toc-status class="small"></div>
      <div data-toc-preview class="toc-preview-list" hidden></div>

      <div class="row-between">
        <div>
          ${initialToc && typeof onDelete === 'function' ? `<button class="btn btn-sm btn-danger" type="button" data-toc-delete>${icon('trash')} Xóa mục lục</button>` : ''}
        </div>
        <div class="row">
          <button class="btn" type="button" data-toc-close>Đóng</button>
          <button class="btn btn-primary" type="button" data-toc-save>${icon('check')} Lưu mục lục</button>
        </div>
      </div>
    </div>
  `;

  const ta = backdrop.querySelector('#toc-json-input');
  const fileInput = backdrop.querySelector('[data-toc-file]');
  const statusEl = backdrop.querySelector('[data-toc-status]');
  const previewEl = backdrop.querySelector('[data-toc-preview]');
  const saveBtn = backdrop.querySelector('[data-toc-save]');
  const delBtn = backdrop.querySelector('[data-toc-delete]');

  function refreshValidation() {
    const val = ta.value;
    if (!val.trim()) {
      statusEl.innerHTML = '<span class="muted">Chưa có dữ liệu. Nhấn nút Mẫu để xem cấu trúc chuẩn hoặc chọn tệp <code>.toc.json</code>.</span>';
      previewEl.hidden = true;
      previewEl.innerHTML = '';
      return;
    }
    const check = parseTocJsonText(val);
    if (!check.valid) {
      statusEl.innerHTML = `<div class="alert alert-err small">${escapeHtml(check.errors.join(' '))}</div>`;
      previewEl.hidden = true;
      previewEl.innerHTML = '';
      return;
    }
    const offsetNote = check.normalized.pageOffset ? ` · page_offset = ${check.normalized.pageOffset}` : '';
    statusEl.innerHTML = `<span class="chip chip-ok">Hợp lệ · ${check.count} mục${escapeHtml(offsetNote)}</span>`;
    previewEl.hidden = false;
    previewEl.innerHTML = check.normalized.items
      .slice(0, 12)
      .map((it) => {
        const badge = it.page ? `tr. ${it.page}${it.pdfPage !== it.page ? ` (PDF ${it.pdfPage})` : ''}` : it.line ? `d. ${it.line}` : it.match ? 'khớp chữ' : it.anchor || it.heading ? 'mục' : '';
        return `<div class="toc-preview-row" style="--toc-depth:${it.depth}"><span>${escapeHtml(it.title)}</span>${badge ? `<span class="small muted">${escapeHtml(badge)}</span>` : ''}</div>`;
      })
      .join('') + (check.count > 12 ? `<div class="small muted" style="padding:4px 8px">... và ${check.count - 12} mục nữa</div>` : '');
  }

  ta.addEventListener('input', refreshValidation);
  refreshValidation();

  backdrop.querySelectorAll('[data-toc-close]').forEach((btn) => btn.addEventListener('click', close));

  backdrop.querySelectorAll('[data-toc-sample]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tpl = btn.dataset.tocSample === 'pdf' ? TOC_TEMPLATES.pdf : TOC_TEMPLATES.markdown;
      const copy = { ...tpl, title: targetTitle };
      ta.value = JSON.stringify(copy, null, 2);
      refreshValidation();
      ta.focus();
    });
  });

  backdrop.querySelector('[data-toc-download]')?.addEventListener('click', () => {
    const text = ta.value.trim() || JSON.stringify({ ...defaultTemplate, title: targetTitle }, null, 2);
    const blob = new Blob([text + '\n'], { type: 'application/json;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = isPdf ? 'tai-lieu.pdf.toc.json' : 'lecture.toc.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });

  fileInput?.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    try {
      ta.value = await file.text();
      refreshValidation();
    } catch (err) {
      showToast(`Không đọc được tệp: ${err.message}`, 'err');
    }
    fileInput.value = '';
  });

  saveBtn?.addEventListener('click', async () => {
    const check = parseTocJsonText(ta.value);
    if (!check.valid) {
      refreshValidation();
      return;
    }
    busy = true;
    saveBtn.disabled = true;
    saveBtn.textContent = 'Đang lưu...';
    try {
      const saved = await onSave({ raw_json: ta.value });
      showToast(`Đã lưu mục lục (${saved?.toc_items_count ?? check.count} mục).`, 'ok');
      busy = false;
      close();
    } catch (err) {
      statusEl.innerHTML = `<div class="alert alert-err small">${escapeHtml(err.message)}</div>`;
      busy = false;
      saveBtn.disabled = false;
      saveBtn.innerHTML = `${icon('check')} Lưu mục lục`;
    }
  });

  delBtn?.addEventListener('click', async () => {
    if (!window.confirm(`Xóa mục lục JSON của "${targetTitle}"?`)) return;
    busy = true;
    delBtn.disabled = true;
    try {
      await onDelete();
      showToast('Đã xóa mục lục JSON.', 'ok');
      busy = false;
      close();
    } catch (err) {
      statusEl.innerHTML = `<div class="alert alert-err small">${escapeHtml(err.message)}</div>`;
      busy = false;
      delBtn.disabled = false;
    }
  });
}
