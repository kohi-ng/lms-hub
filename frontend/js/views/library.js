import { api, resolveRelUrl } from '../api.js';
import { openTocModal } from '../components/toc-modal.js';
import { icon } from '../icons.js';
import { escapeHtml, renderSafeMarkdown } from '../md.js';
import { formatDateTime, showToast } from '../state.js';
import { openResourcePreviewModal } from './subject.js';

function formatBytes(bytes) {
  if (bytes === null || bytes === undefined || Number.isNaN(Number(bytes))) return '';
  const n = Number(bytes);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function shortRelPath(relPath) {
  const clean = String(relPath || '').replace(/^courses\//, '');
  const parts = clean.split('/').filter(Boolean);
  if (parts.length <= 1) return clean;
  // Drop filename at the end, join parent dirs with ›
  return parts.slice(0, -1).join(' › ');
}

function kindIcon(kind) {
  if (kind === 'image') return icon('image');
  if (kind === 'markdown') return icon('edit');
  if (kind === 'pdf') return icon('book');
  return icon('file');
}

function originChip(origin) {
  if (origin === 'upload') return '<span class="chip">Tải lên</span>';
  if (origin === 'note') return '<span class="chip chip-ok">Ghi chú</span>';
  return '';
}

function buildLibraryHash(filters) {
  const qs = new URLSearchParams();
  if (filters.tab && filters.tab !== 'active') qs.set('tab', filters.tab);
  if (filters.scope && filters.scope !== 'all') qs.set('scope', filters.scope);
  if (filters.subject) qs.set('subject', filters.subject);
  if (filters.lesson) qs.set('lesson', filters.lesson);
  if (filters.kind && filters.kind !== 'all') qs.set('kind', filters.kind);
  if (filters.q) qs.set('q', filters.q);
  const str = qs.toString();
  return str ? `#/library?${str}` : '#/library';
}

export async function openLibraryUploadModal({
  defaultScope = 'global',
  defaultSubjectId = '',
  defaultLessonCode = '',
  subjects = null,
  onDone = () => {},
} = {}) {
  let subjectList = subjects;
  if (!Array.isArray(subjectList)) {
    try {
      const data = await api.subjects();
      subjectList = data.subjects || [];
    } catch (_err) {
      subjectList = [];
    }
  }

  const lessonCache = new Map();
  async function loadLessonsFor(sid) {
    if (!sid) return [];
    if (lessonCache.has(sid)) return lessonCache.get(sid);
    try {
      const detail = await api.subjectDetail(sid);
      const list = detail.lessons || [];
      lessonCache.set(sid, list);
      return list;
    } catch (_err) {
      return [];
    }
  }

  let modalTab = 'upload'; // upload | note
  let scope = ['global', 'subject', 'lesson'].includes(defaultScope) ? defaultScope : 'global';
  let subjectId = defaultSubjectId || (subjectList[0]?.id || '');
  let lessonCode = defaultLessonCode || '';
  let noteMode = 'write'; // write | preview
  let noteTitle = '';
  let noteContent = '';
  let busy = false;

  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  document.body.appendChild(backdrop);

  const close = () => {
    if (!busy) backdrop.remove();
  };
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close();
  });

  async function renderModal() {
    const lessons = scope === 'lesson' && subjectId ? await loadLessonsFor(subjectId) : [];
    if (scope === 'lesson' && lessons.length > 0 && !lessons.some((l) => l.code === lessonCode)) {
      lessonCode = lessons[0].code;
    }

    const scopeFieldsHtml = `
      <div class="stack-sm">
        <div class="small muted">Phạm vi lưu trữ</div>
        <div class="seg-tabs" role="tablist">
          <button class="seg-tab-btn ${scope === 'global' ? 'active' : ''}" type="button" data-mscope="global">Chung</button>
          <button class="seg-tab-btn ${scope === 'subject' ? 'active' : ''}" type="button" data-mscope="subject">Môn học</button>
          <button class="seg-tab-btn ${scope === 'lesson' ? 'active' : ''}" type="button" data-mscope="lesson">Bài học</button>
        </div>
        ${
          scope === 'subject' || scope === 'lesson'
            ? `<div class="row-wrap">
                <select id="lib-modal-subject" class="select" style="flex:1;min-width:170px">
                  ${
                    subjectList.length
                      ? subjectList
                          .map(
                            (s) =>
                              `<option value="${escapeHtml(s.id)}" ${s.id === subjectId ? 'selected' : ''}>${escapeHtml(s.id)} — ${escapeHtml(s.title)}</option>`
                          )
                          .join('')
                      : '<option value="">Chưa có môn học nào</option>'
                  }
                </select>
                ${
                  scope === 'lesson'
                    ? `<select id="lib-modal-lesson" class="select" style="flex:1;min-width:170px">
                        ${
                          lessons.length
                            ? lessons
                                .map(
                                  (l) =>
                                    `<option value="${escapeHtml(l.code)}" ${l.code === lessonCode ? 'selected' : ''}>${escapeHtml(l.code)} — ${escapeHtml(l.title)}</option>`
                                )
                                .join('')
                            : '<option value="">Môn này chưa có bài học</option>'
                        }
                      </select>`
                    : ''
                }
              </div>`
            : ''
        }
      </div>
    `;

    const tabBodyHtml =
      modalTab === 'upload'
        ? `
          <div class="stack-sm">
            <label class="small muted" for="lib-upload-files">Chọn một hoặc nhiều tệp (.md, .txt, .pdf, .png, .jpg, .webp, .gif, *.toc.json, toc.json)</label>
            <input id="lib-upload-files" class="input" type="file" multiple />
            <label class="small muted" for="lib-upload-title">Tên hiển thị tùy chọn (áp dụng khi tải 1 tệp)</label>
            <input id="lib-upload-title" class="input" type="text" placeholder="Để trống sẽ dùng tên tệp gốc..." />
            <div id="lib-upload-status" class="lib-upload-list"></div>
            <div class="row-between">
              <button class="btn" id="lib-modal-cancel" type="button">Đóng</button>
              <button class="btn btn-primary" id="lib-upload-submit" type="button">${icon('upload')} Tải lên</button>
            </div>
          </div>
        `
        : `
          <div class="stack-sm">
            <label class="small muted" for="lib-note-title">Tiêu đề ghi chú</label>
            <input id="lib-note-title" class="input" type="text" value="${escapeHtml(noteTitle)}" placeholder="Ví dụ: Bảng công thức chuẩn độ..." />
            <div class="row-between">
              <span class="small muted">Nội dung Markdown</span>
              <div class="seg-tabs">
                <button class="seg-tab-btn ${noteMode === 'write' ? 'active' : ''}" type="button" data-nmode="write">Soạn</button>
                <button class="seg-tab-btn ${noteMode === 'preview' ? 'active' : ''}" type="button" data-nmode="preview">Xem trước</button>
              </div>
            </div>
            ${
              noteMode === 'write'
                ? `<textarea id="lib-note-content" class="textarea" style="min-height:170px" placeholder="Nhập nội dung Markdown / KaTeX...">${escapeHtml(noteContent)}</textarea>`
                : `<div id="lib-note-preview" class="card md-body" style="min-height:170px;background:var(--bg)"></div>`
            }
            <div id="lib-note-error"></div>
            <div class="row-between">
              <button class="btn" id="lib-modal-cancel" type="button">Đóng</button>
              <button class="btn btn-primary" id="lib-note-submit" type="button">${icon('check')} Lưu ghi chú</button>
            </div>
          </div>
        `;

    backdrop.innerHTML = `
      <div class="modal-card stack" role="dialog" aria-modal="true" style="max-width:620px">
        <div class="row-between">
          <h2 class="section-title" style="margin:0">Thêm vào Thư viện</h2>
          <button class="btn btn-sm btn-ghost" id="lib-modal-x" type="button" aria-label="Đóng">${icon('x')}</button>
        </div>
        <div class="tabs" role="tablist">
          <button class="tab-btn ${modalTab === 'upload' ? 'active' : ''}" type="button" data-mtab="upload">${icon('upload')} Tải tệp lên</button>
          <button class="tab-btn ${modalTab === 'note' ? 'active' : ''}" type="button" data-mtab="note">${icon('edit')} Ghi chú Markdown</button>
        </div>
        ${scopeFieldsHtml}
        ${tabBodyHtml}
      </div>
    `;

    if (modalTab === 'note' && noteMode === 'preview') {
      renderSafeMarkdown(backdrop.querySelector('#lib-note-preview'), noteContent || '_Chưa có nội dung._');
    }

    backdrop.querySelector('#lib-modal-x')?.addEventListener('click', close);
    backdrop.querySelector('#lib-modal-cancel')?.addEventListener('click', close);

    backdrop.querySelectorAll('[data-mtab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (modalTab === 'note') {
          noteTitle = backdrop.querySelector('#lib-note-title')?.value ?? noteTitle;
          noteContent = backdrop.querySelector('#lib-note-content')?.value ?? noteContent;
        }
        modalTab = btn.dataset.mtab;
        renderModal();
      });
    });

    backdrop.querySelectorAll('[data-mscope]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (modalTab === 'note') {
          noteTitle = backdrop.querySelector('#lib-note-title')?.value ?? noteTitle;
          noteContent = backdrop.querySelector('#lib-note-content')?.value ?? noteContent;
        }
        scope = btn.dataset.mscope;
        renderModal();
      });
    });

    backdrop.querySelector('#lib-modal-subject')?.addEventListener('change', (e) => {
      subjectId = e.target.value;
      lessonCode = '';
      renderModal();
    });

    backdrop.querySelector('#lib-modal-lesson')?.addEventListener('change', (e) => {
      lessonCode = e.target.value;
    });

    backdrop.querySelectorAll('[data-nmode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        noteTitle = backdrop.querySelector('#lib-note-title')?.value ?? noteTitle;
        noteContent = backdrop.querySelector('#lib-note-content')?.value ?? noteContent;
        noteMode = btn.dataset.nmode;
        renderModal();
      });
    });

    // Multi-file upload handler with per-file progress and error reporting
    backdrop.querySelector('#lib-upload-submit')?.addEventListener('click', async () => {
      const filesInput = backdrop.querySelector('#lib-upload-files');
      const titleInput = backdrop.querySelector('#lib-upload-title');
      const statusHost = backdrop.querySelector('#lib-upload-status');
      const submitBtn = backdrop.querySelector('#lib-upload-submit');
      const files = Array.from(filesInput?.files || []);

      if (!files.length) {
        statusHost.innerHTML = `<div class="alert alert-warn small">Vui lòng chọn ít nhất một tệp.</div>`;
        return;
      }
      if ((scope === 'subject' || scope === 'lesson') && !subjectId) {
        statusHost.innerHTML = `<div class="alert alert-err small">Vui lòng chọn môn học.</div>`;
        return;
      }
      if (scope === 'lesson' && !lessonCode) {
        statusHost.innerHTML = `<div class="alert alert-err small">Vui lòng chọn bài học.</div>`;
        return;
      }

      busy = true;
      submitBtn.disabled = true;
      statusHost.innerHTML = files
        .map(
          (f, i) => `
          <div class="lib-upload-item" data-up-idx="${i}">
            <div class="row-between">
              <strong style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(f.name)}</strong>
              <span class="small muted" data-up-state="${i}">Chờ tải...</span>
            </div>
            <div class="lib-progress-bar"><div class="lib-progress-fill" data-up-bar="${i}" style="width:10%"></div></div>
            <div class="small" data-up-msg="${i}"></div>
          </div>
        `
        )
        .join('');

      let okCount = 0;
      const customTitle = files.length === 1 ? (titleInput?.value || '').trim() : '';

      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        const stEl = statusHost.querySelector(`[data-up-state="${i}"]`);
        const barEl = statusHost.querySelector(`[data-up-bar="${i}"]`);
        const msgEl = statusHost.querySelector(`[data-up-msg="${i}"]`);
        if (stEl) stEl.textContent = 'Đang tải lên...';
        if (barEl) barEl.style.width = '55%';

        const form = new FormData();
        form.append('file', file);
        form.append('scope', scope);
        if (scope === 'subject' || scope === 'lesson') form.append('subject_id', subjectId);
        if (scope === 'lesson') form.append('lesson_code', lessonCode);
        if (customTitle) form.append('title', customTitle);

        try {
          const res = await api.uploadLibrary(form);
          okCount += (res.items || res.resources || []).length + (res.tocs_saved || 0) || 1;
          if (stEl) {
            stEl.textContent = res.tocs_saved
              ? res.tocs_linked
                ? `Đã gắn mục lục (${res.tocs_linked})`
                : 'Đã lưu mục lục'
              : 'Thành công';
          }
          if (barEl) {
            barEl.style.width = '100%';
            barEl.style.background = 'var(--success)';
          }
        } catch (err) {
          if (stEl) stEl.textContent = 'Từ chối';
          if (barEl) {
            barEl.style.width = '100%';
            barEl.style.background = 'var(--danger)';
          }
          if (msgEl) {
            msgEl.style.color = 'var(--danger)';
            msgEl.textContent = err.message || 'Lỗi tải tệp.';
          }
        }
      }

      busy = false;
      submitBtn.disabled = false;
      if (okCount > 0) {
        showToast(`Đã tải lên ${okCount}/${files.length} tệp vào Thư viện.`, 'ok');
        onDone();
        if (okCount === files.length) {
          backdrop.remove();
        }
      }
    });

    // Create Markdown note handler
    backdrop.querySelector('#lib-note-submit')?.addEventListener('click', async () => {
      const tVal = (backdrop.querySelector('#lib-note-title')?.value ?? noteTitle).trim();
      const cVal = backdrop.querySelector('#lib-note-content')?.value ?? noteContent;
      const errBox = backdrop.querySelector('#lib-note-error');
      const submitBtn = backdrop.querySelector('#lib-note-submit');
      noteTitle = tVal;
      noteContent = cVal;

      if (!tVal) {
        errBox.innerHTML = `<div class="alert alert-err small">Vui lòng nhập tiêu đề ghi chú.</div>`;
        return;
      }
      if ((scope === 'subject' || scope === 'lesson') && !subjectId) {
        errBox.innerHTML = `<div class="alert alert-err small">Vui lòng chọn môn học.</div>`;
        return;
      }
      if (scope === 'lesson' && !lessonCode) {
        errBox.innerHTML = `<div class="alert alert-err small">Vui lòng chọn bài học.</div>`;
        return;
      }

      busy = true;
      submitBtn.disabled = true;
      errBox.innerHTML = '';
      try {
        await api.createLibraryNote({
          scope,
          subject_id: scope === 'subject' || scope === 'lesson' ? subjectId : null,
          lesson_code: scope === 'lesson' ? lessonCode : null,
          title: tVal,
          content_md: cVal,
        });
        busy = false;
        showToast(`Đã tạo ghi chú "${tVal}".`, 'ok');
        backdrop.remove();
        onDone();
      } catch (err) {
        busy = false;
        submitBtn.disabled = false;
        errBox.innerHTML = `<div class="alert alert-err small">${escapeHtml(err.message)}</div>`;
      }
    });
  }

  await renderModal();
}

function groupResourcesByTier(resources) {
  const globalItems = [];
  const subjectMap = new Map();
  const lessonMap = new Map();

  for (const r of resources) {
    if (r.scope === 'global') {
      globalItems.push(r);
    } else if (r.scope === 'subject') {
      const k = r.subject_id || 'Khác';
      if (!subjectMap.has(k)) {
        subjectMap.set(k, {
          key: `subject:${k}`,
          title: `Môn học · ${r.subject_title || k}`,
          items: [],
        });
      }
      subjectMap.get(k).items.push(r);
    } else {
      const k = `${r.subject_id || ''}::${r.lesson_code || ''}`;
      if (!lessonMap.has(k)) {
        const label = [r.subject_id, r.lesson_code, r.lesson_title].filter(Boolean).join(' · ');
        lessonMap.set(k, {
          key: `lesson:${k}`,
          title: `Bài học · ${label || k}`,
          items: [],
        });
      }
      lessonMap.get(k).items.push(r);
    }
  }

  const groups = [];
  if (globalItems.length) {
    groups.push({ key: 'global', title: 'Dùng chung', items: globalItems });
  }
  for (const g of subjectMap.values()) groups.push(g);
  for (const g of lessonMap.values()) groups.push(g);
  return groups;
}

export async function renderLibrary(container, _params, query) {
  const filters = {
    tab: query?.get('tab') === 'trash' ? 'trash' : 'active',
    scope: ['global', 'subject', 'lesson'].includes(query?.get('scope')) ? query.get('scope') : 'all',
    subject: query?.get('subject') || '',
    lesson: query?.get('lesson') || '',
    kind: ['markdown', 'pdf', 'image', 'other'].includes(query?.get('kind')) ? query.get('kind') : 'all',
    q: query?.get('q') || '',
  };

  let subjects = [];
  const lessonsBySubject = new Map();
  let resources = [];
  let counts = { global: 0, subject: 0, lesson: 0 };
  let trashCount = 0;
  let loading = true;
  let loadError = '';
  let searchTimer = null;

  async function ensureSubjects() {
    if (subjects.length) return;
    try {
      const data = await api.subjects();
      subjects = data.subjects || [];
    } catch (_err) {
      subjects = [];
    }
  }

  async function ensureLessons(sid) {
    if (!sid) return [];
    if (lessonsBySubject.has(sid)) return lessonsBySubject.get(sid);
    try {
      const detail = await api.subjectDetail(sid);
      const list = detail.lessons || [];
      lessonsBySubject.set(sid, list);
      return list;
    } catch (_err) {
      return [];
    }
  }

  function syncUrlHash() {
    const nextHash = buildLibraryHash(filters);
    if (window.location.hash !== nextHash) {
      window.history.replaceState(null, '', nextHash);
    }
  }

  async function fetchResources() {
    loading = true;
    loadError = '';
    drawListArea();

    try {
      const params = {};
      if (filters.tab === 'trash') {
        params.include_trashed = true;
      } else {
        if (filters.scope !== 'all') params.scope = filters.scope;
        if ((filters.scope === 'subject' || filters.scope === 'lesson') && filters.subject) {
          params.subject_id = filters.subject;
        }
        if (filters.scope === 'lesson' && filters.lesson) {
          params.lesson_code = filters.lesson;
        }
        if (filters.kind !== 'all') params.kind = filters.kind;
        if (filters.q.trim()) params.q = filters.q.trim();
      }

      const [res, trashRes] = await Promise.all([
        api.library(params),
        filters.tab === 'trash' ? Promise.resolve(null) : api.library({ include_trashed: true }).catch(() => null),
      ]);

      counts = res.counts || counts;
      const allReturned = res.resources || [];
      if (filters.tab === 'trash') {
        resources = allReturned.filter((r) => Boolean(r.trashed_at));
        trashCount = resources.length;
      } else {
        resources = allReturned.filter((r) => !r.trashed_at);
        if (trashRes?.resources) {
          trashCount = trashRes.resources.filter((r) => Boolean(r.trashed_at)).length;
        }
      }
    } catch (err) {
      loadError = err.message || 'Không tải được danh sách thư viện.';
      resources = [];
    } finally {
      loading = false;
      drawShellCounts();
      drawListArea();
    }
  }

  function openRenameModal(item) {
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    backdrop.innerHTML = `
      <div class="modal-card stack" role="dialog" aria-modal="true" style="max-width:460px">
        <h2 class="section-title" style="margin:0">Đổi tên hiển thị</h2>
        <div class="small muted mono">${escapeHtml(item.rel_path)}</div>
        <input id="rename-lib-input" class="input" type="text" value="${escapeHtml(item.display_title || item.title)}" placeholder="Tên hiển thị (để trống để về tên tệp gốc)" />
        <div class="row-between">
          <button class="btn" id="rename-cancel" type="button">Hủy</button>
          <button class="btn btn-primary" id="rename-save" type="button">${icon('check')} Lưu tên</button>
        </div>
      </div>
    `;
    document.body.appendChild(backdrop);
    const input = backdrop.querySelector('#rename-lib-input');
    input?.focus();
    input?.select();

    const close = () => backdrop.remove();
    backdrop.querySelector('#rename-cancel')?.addEventListener('click', close);
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) close();
    });
    backdrop.querySelector('#rename-save')?.addEventListener('click', async (e) => {
      e.currentTarget.disabled = true;
      try {
        await api.patchLibrary(item.id, { display_title: input.value.trim() });
        showToast('Đã cập nhật tên hiển thị.', 'ok');
        close();
        await fetchResources();
      } catch (err) {
        showToast(err.message, 'err');
        e.currentTarget.disabled = false;
      }
    });
  }

  function renderItemRow(item) {
    const fileUrl = resolveRelUrl(item.url);
    const isTrashed = Boolean(item.trashed_at);
    const subParts = [
      `<span class="mono">${escapeHtml(shortRelPath(item.rel_path))}</span>`,
      item.size_bytes !== null && item.size_bytes !== undefined ? escapeHtml(formatBytes(item.size_bytes)) : '',
      item.file_mtime ? escapeHtml(formatDateTime(item.file_mtime)) : '',
      isTrashed ? `Đã xóa: ${escapeHtml(formatDateTime(item.trashed_at))}` : '',
    ].filter(Boolean);

    if (isTrashed) {
      return `
        <div class="lib-item-row" data-res-id="${item.id}">
          <div class="lib-item-main">
            <span class="lib-kind-icon">${kindIcon(item.kind)}</span>
            <div class="lib-item-meta">
              <div class="lib-item-title-row">
                <span class="lib-item-title">${escapeHtml(item.title)}</span>
                <span class="chip">${escapeHtml(item.scope)}</span>
                ${originChip(item.origin)}
              </div>
              <div class="lib-item-sub">${subParts.join(' · ')}</div>
            </div>
          </div>
          <div class="lib-item-actions">
            <button class="btn btn-sm btn-primary" type="button" data-act="restore" data-id="${item.id}">
              ${icon('rotateCcw')} Khôi phục
            </button>
          </div>
        </div>
      `;
    }

    const defaultBtnDesktop =
      item.scope === 'lesson'
        ? `<button class="btn btn-sm ${item.is_default ? 'btn-primary' : ''}" type="button" data-act="toggle-default" data-id="${item.id}" title="${item.is_default ? 'Bỏ mặc định' : 'Đặt mặc định'}">${icon('star')}</button>`
        : '';
    const defaultBtnMobile =
      item.scope === 'lesson'
        ? `<button type="button" data-act="toggle-default" data-id="${item.id}">${icon('star')} ${item.is_default ? 'Bỏ mặc định' : 'Đặt mặc định'}</button>`
        : '';

    const isTxt = String(item.rel_path || '').toLowerCase().endsWith('.txt');
    const supportsToc = item.kind === 'pdf' || item.kind === 'markdown' || isTxt;
    const tocBtnDesktop = supportsToc
      ? `<button class="btn btn-sm btn-ghost" type="button" data-act="toc" data-id="${item.id}" title="${item.has_toc ? 'Xem / sửa mục lục JSON' : 'Nạp mục lục JSON'}">${icon('list')}</button>`
      : '';
    const tocBtnMobile = supportsToc
      ? `<button type="button" data-act="toc" data-id="${item.id}">${icon('list')} ${item.has_toc ? 'Sửa mục lục JSON' : 'Nạp mục lục JSON'}</button>`
      : '';

    return `
      <div class="lib-item-row" data-res-id="${item.id}">
        <div class="lib-item-main">
          <span class="lib-kind-icon">${kindIcon(item.kind)}</span>
          <div class="lib-item-meta">
            <div class="lib-item-title-row">
              <span class="lib-item-title">${escapeHtml(item.title)}</span>
              <span class="chip">${escapeHtml(item.kind.toUpperCase())}</span>
              ${item.has_toc ? `<span class="chip chip-accent">Mục lục${item.toc_items_count ? ` (${item.toc_items_count})` : ''}</span>` : ''}
              ${item.is_default ? '<span class="chip chip-accent">Mặc định</span>' : ''}
              ${originChip(item.origin)}
            </div>
            <div class="lib-item-sub">${subParts.join(' · ')}</div>
          </div>
        </div>
        <div class="lib-item-actions">
          <div class="lib-actions-desktop">
            <button class="btn btn-sm" type="button" data-act="preview" data-id="${item.id}">${icon('file')} Xem</button>
            ${tocBtnDesktop}
            <a class="btn btn-sm btn-ghost" href="${escapeHtml(fileUrl)}" target="_blank" rel="noopener" title="Mở tab mới">${icon('external')}</a>
            <a class="btn btn-sm btn-ghost" href="${escapeHtml(fileUrl)}" download title="Tải xuống">${icon('download')}</a>
            <button class="btn btn-sm btn-ghost" type="button" data-act="rename" data-id="${item.id}" title="Đổi tên hiển thị">${icon('edit')}</button>
            ${defaultBtnDesktop}
            <button class="btn btn-sm btn-ghost" type="button" data-act="delete" data-id="${item.id}" title="Chuyển vào thùng rác">${icon('trash')}</button>
          </div>
          <div class="lib-actions-mobile">
            <button class="btn btn-sm" type="button" data-act="preview" data-id="${item.id}">Xem</button>
            <button class="btn btn-sm btn-ghost" type="button" data-act="menu-toggle" data-id="${item.id}" aria-label="Thêm thao tác">${icon('more')}</button>
            <div class="lib-mobile-menu" data-menu-id="${item.id}" hidden>
              ${tocBtnMobile}
              <a href="${escapeHtml(fileUrl)}" target="_blank" rel="noopener">${icon('external')} Mở tab mới</a>
              <a href="${escapeHtml(fileUrl)}" download>${icon('download')} Tải xuống</a>
              <button type="button" data-act="rename" data-id="${item.id}">${icon('edit')} Đổi tên hiển thị</button>
              ${defaultBtnMobile}
              <button type="button" data-act="delete" data-id="${item.id}" style="color:var(--danger)">${icon('trash')} Xóa vào thùng rác</button>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  function drawShellCounts() {
    const activeTabBtn = container.querySelector('[data-lib-tab="active"]');
    const trashTabBtn = container.querySelector('[data-lib-tab="trash"]');
    const totalActive = (counts.global || 0) + (counts.subject || 0) + (counts.lesson || 0);
    if (activeTabBtn) activeTabBtn.textContent = `Tài liệu (${totalActive})`;
    if (trashTabBtn) trashTabBtn.textContent = `Thùng rác (${trashCount})`;
  }

  function drawListArea() {
    const listHost = container.querySelector('#lib-list-host');
    if (!listHost) return;

    if (loading) {
      listHost.innerHTML = `<div class="card empty-state">Đang tải thư viện tài liệu...</div>`;
      return;
    }

    if (loadError) {
      listHost.innerHTML = `
        <div class="alert alert-err stack-sm">
          <div>${escapeHtml(loadError)}</div>
          <div><button class="btn btn-sm" id="lib-retry-btn" type="button">Thử lại</button></div>
        </div>
      `;
      listHost.querySelector('#lib-retry-btn')?.addEventListener('click', fetchResources);
      return;
    }

    const trashNote =
      filters.tab === 'trash'
        ? `<div class="alert small">Các mục đã xóa được chuyển vào <code>courses/_trash/</code>. Xóa hẳn: xóa thư mục <code>courses/_trash/</code> thủ công.</div>`
        : '';

    if (resources.length === 0) {
      listHost.innerHTML = `
        ${trashNote}
        <div class="card empty-state">
          ${
            filters.tab === 'trash'
              ? 'Thùng rác đang trống.'
              : 'Không tìm thấy tài liệu nào khớp bộ lọc hiện tại.'
          }
        </div>
      `;
      return;
    }

    const groups = groupResourcesByTier(resources);
    listHost.innerHTML = `
      ${trashNote}
      <div class="stack">
        ${groups
          .map(
            (g) => `
            <section class="card lib-group-card">
              <div class="lib-group-head">
                <span>${escapeHtml(g.title)}</span>
                <span class="chip">${g.items.length}</span>
              </div>
              <div>${g.items.map(renderItemRow).join('')}</div>
            </section>
          `
          )
          .join('')}
      </div>
    `;
  }

  async function renderScopeDropdowns() {
    const host = container.querySelector('#lib-scope-selects');
    if (!host) return;
    if (filters.tab === 'trash' || filters.scope === 'all' || filters.scope === 'global') {
      host.innerHTML = '';
      return;
    }

    const lessons = filters.scope === 'lesson' && filters.subject ? await ensureLessons(filters.subject) : [];
    host.innerHTML = `
      <select id="lib-filter-subject" class="select" aria-label="Chọn môn học">
        <option value="">Tất cả môn học</option>
        ${subjects
          .map(
            (s) =>
              `<option value="${escapeHtml(s.id)}" ${s.id === filters.subject ? 'selected' : ''}>${escapeHtml(s.id)} — ${escapeHtml(s.title)}</option>`
          )
          .join('')}
      </select>
      ${
        filters.scope === 'lesson'
          ? `<select id="lib-filter-lesson" class="select" aria-label="Chọn bài học" ${filters.subject ? '' : 'disabled'}>
              <option value="">Tất cả bài học</option>
              ${lessons
                .map(
                  (l) =>
                    `<option value="${escapeHtml(l.code)}" ${l.code === filters.lesson ? 'selected' : ''}>${escapeHtml(l.code)} — ${escapeHtml(l.title)}</option>`
                )
                .join('')}
            </select>`
          : ''
      }
    `;

    host.querySelector('#lib-filter-subject')?.addEventListener('change', async (e) => {
      filters.subject = e.target.value;
      filters.lesson = '';
      syncUrlHash();
      await renderScopeDropdowns();
      await fetchResources();
    });

    host.querySelector('#lib-filter-lesson')?.addEventListener('change', async (e) => {
      filters.lesson = e.target.value;
      syncUrlHash();
      await fetchResources();
    });
  }

  function openAddModal() {
    openLibraryUploadModal({
      defaultScope: filters.scope === 'all' ? 'global' : filters.scope,
      defaultSubjectId: filters.subject || (subjects[0]?.id || ''),
      defaultLessonCode: filters.lesson || '',
      subjects,
      onDone: () => fetchResources(),
    });
  }

  await ensureSubjects();

  container.innerHTML = `
    <div class="stack lib-page-wrap">
      <div class="page-header">
        <div>
          <h1 class="page-title">Thư viện tài liệu 3 tầng</h1>
          <p class="page-subtitle">Quản lý tài liệu Dùng chung, Môn học và Bài học trực tiếp trên Drive.</p>
        </div>
        <button id="lib-add-btn" class="btn btn-primary lib-add-desktop" type="button">
          ${icon('plus')} Thêm tài liệu
        </button>
      </div>

      <div class="tabs" role="tablist">
        <button class="tab-btn ${filters.tab === 'active' ? 'active' : ''}" data-lib-tab="active" type="button">Tài liệu</button>
        <button class="tab-btn ${filters.tab === 'trash' ? 'active' : ''}" data-lib-tab="trash" type="button">Thùng rác (0)</button>
      </div>

      <section class="card lib-toolbar" id="lib-toolbar" ${filters.tab === 'trash' ? 'hidden' : ''}>
        <div class="lib-search-row">
          <div class="lib-search-box">
            ${icon('search')}
            <input id="lib-search-input" class="input" type="search" value="${escapeHtml(filters.q)}" placeholder="Tìm theo tên tệp, tiêu đề, môn hoặc bài (không phân biệt dấu)..." />
          </div>
          <div class="seg-tabs" role="tablist" aria-label="Phạm vi">
            <button class="seg-tab-btn ${filters.scope === 'all' ? 'active' : ''}" data-scope="all" type="button">Tất cả</button>
            <button class="seg-tab-btn ${filters.scope === 'global' ? 'active' : ''}" data-scope="global" type="button">Chung</button>
            <button class="seg-tab-btn ${filters.scope === 'subject' ? 'active' : ''}" data-scope="subject" type="button">Môn học</button>
            <button class="seg-tab-btn ${filters.scope === 'lesson' ? 'active' : ''}" data-scope="lesson" type="button">Bài học</button>
          </div>
        </div>

        <div class="lib-filter-row">
          <div class="lib-chip-row" aria-label="Loại tệp">
            <button class="lib-chip-btn ${filters.kind === 'all' ? 'active' : ''}" data-kind="all" type="button">Tất cả</button>
            <button class="lib-chip-btn ${filters.kind === 'markdown' ? 'active' : ''}" data-kind="markdown" type="button">Markdown</button>
            <button class="lib-chip-btn ${filters.kind === 'pdf' ? 'active' : ''}" data-kind="pdf" type="button">PDF</button>
            <button class="lib-chip-btn ${filters.kind === 'image' ? 'active' : ''}" data-kind="image" type="button">Ảnh</button>
            <button class="lib-chip-btn ${filters.kind === 'other' ? 'active' : ''}" data-kind="other" type="button">Khác</button>
          </div>
          <div class="lib-scope-selects" id="lib-scope-selects"></div>
        </div>
      </section>

      <div id="lib-list-host"></div>

      <button id="lib-fab-btn" class="btn btn-primary lib-fab" type="button">
        ${icon('plus')} Thêm
      </button>
    </div>
  `;

  container.querySelector('#lib-add-btn')?.addEventListener('click', openAddModal);
  container.querySelector('#lib-fab-btn')?.addEventListener('click', openAddModal);

  container.querySelectorAll('[data-lib-tab]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      filters.tab = btn.dataset.libTab;
      container.querySelectorAll('[data-lib-tab]').forEach((b) => b.classList.toggle('active', b === btn));
      const tb = container.querySelector('#lib-toolbar');
      if (tb) tb.hidden = filters.tab === 'trash';
      syncUrlHash();
      await fetchResources();
    });
  });

  container.querySelector('#lib-search-input')?.addEventListener('input', (e) => {
    filters.q = e.target.value;
    if (searchTimer) window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => {
      syncUrlHash();
      fetchResources();
    }, 250);
  });

  container.querySelectorAll('[data-scope]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      filters.scope = btn.dataset.scope;
      if (filters.scope === 'all' || filters.scope === 'global') {
        filters.subject = '';
        filters.lesson = '';
      } else if (filters.scope === 'subject') {
        filters.lesson = '';
      }
      container.querySelectorAll('[data-scope]').forEach((b) => b.classList.toggle('active', b === btn));
      syncUrlHash();
      await renderScopeDropdowns();
      await fetchResources();
    });
  });

  container.querySelectorAll('[data-kind]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      filters.kind = btn.dataset.kind;
      container.querySelectorAll('[data-kind]').forEach((b) => b.classList.toggle('active', b === btn));
      syncUrlHash();
      await fetchResources();
    });
  });

  // Delegated row actions
  container.querySelector('#lib-list-host')?.addEventListener('click', async (e) => {
    const actBtn = e.target.closest('[data-act]');
    if (!actBtn) return;
    const act = actBtn.dataset.act;
    const id = Number(actBtn.dataset.id);
    const item = resources.find((r) => r.id === id);

    if (act === 'menu-toggle') {
      const menu = container.querySelector(`.lib-mobile-menu[data-menu-id="${id}"]`);
      container.querySelectorAll('.lib-mobile-menu').forEach((m) => {
        if (m !== menu) m.hidden = true;
      });
      if (menu) menu.hidden = !menu.hidden;
      return;
    }

    // Close any open mobile menus
    container.querySelectorAll('.lib-mobile-menu').forEach((m) => {
      m.hidden = true;
    });

    if (!item) return;

    if (act === 'preview') {
      openResourcePreviewModal(item, { onTocUpdated: () => fetchResources() });
    } else if (act === 'toc') {
      let currentToc = null;
      if (item.has_toc) {
        try {
          const resp = await api.getResourceToc(item.id);
          currentToc = resp?.toc || null;
        } catch (_err) {
          currentToc = null;
        }
      }
      const sidecarHint = item.rel_path.toLowerCase().endsWith('/lecture.md')
        ? item.rel_path.replace(/lecture\.md$/i, 'lecture.toc.json')
        : `${item.rel_path}.toc.json`;
      openTocModal({
        targetKind: item.kind,
        targetTitle: item.title,
        sidecarHint,
        initialToc: currentToc,
        onSave: async (payload) => {
          const saved = await api.putResourceToc(item.id, payload);
          await fetchResources();
          return saved;
        },
        onDelete: currentToc
          ? async () => {
              await api.deleteResourceToc(item.id);
              await fetchResources();
            }
          : null,
      });
    } else if (act === 'rename') {
      openRenameModal(item);
    } else if (act === 'toggle-default') {
      try {
        await api.patchLibrary(item.id, { is_default: !item.is_default });
        showToast(item.is_default ? 'Đã bỏ đánh dấu mặc định.' : 'Đã đặt làm tài liệu mặc định.', 'ok');
        await fetchResources();
      } catch (err) {
        showToast(err.message, 'err');
      }
    } else if (act === 'delete') {
      const ok = window.confirm(`Chuyển "${item.title}" vào thùng rác?`);
      if (!ok) return;
      try {
        await api.deleteLibrary(item.id);
        showToast(`Đã chuyển "${item.title}" vào thùng rác.`, 'ok');
        await fetchResources();
      } catch (err) {
        showToast(err.message, 'err');
      }
    } else if (act === 'restore') {
      try {
        const res = await api.restoreLibrary(item.id);
        const msg = res.renamed
          ? `Đã khôi phục (đổi tên thành "${res.resource?.title}" do trùng tên cũ).`
          : `Đã khôi phục "${item.title}".`;
        showToast(msg, 'ok');
        await fetchResources();
      } catch (err) {
        showToast(err.message, 'err');
      }
    }
  });

  await renderScopeDropdowns();
  await fetchResources();
}
