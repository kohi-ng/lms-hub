import { api, resolveRelUrl } from '../api.js';
import { mountDocViewer, mountPdfViewer } from '../components/docviewer.js';
import { openTocModal } from '../components/toc-modal.js';
import { icon } from '../icons.js';
import { escapeHtml } from '../md.js';
import { formatScore, safeHexColor } from '../state.js';

const STATUS_META = {
  not_started: { label: 'Chưa làm', cls: '' },
  in_progress: { label: 'Đang làm', cls: 'chip-accent' },
  awaiting_review: { label: 'Chờ chấm', cls: 'chip-warn' },
  completed: { label: 'Hoàn thành', cls: 'chip-ok' },
};

export function openResourcePreviewModal(res, { onTocUpdated = null } = {}) {
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  const fileUrl = resolveRelUrl(res.url);
  const isTxt = String(res.rel_path || '').toLowerCase().endsWith('.txt');
  const supportsToc = res.kind === 'pdf' || res.kind === 'markdown' || isTxt;
  let activeViewer = null;
  let closed = false;
  let currentToc = null;

  backdrop.innerHTML = `
    <div class="modal-card stack" role="dialog" aria-modal="true" style="max-width:900px">
      <div class="row-between">
        <div style="min-width:0">
          <strong>${escapeHtml(res.title)}</strong>
          <div class="small muted mono">${escapeHtml(res.rel_path)}</div>
        </div>
        <div class="row">
          <a class="btn btn-sm" href="${escapeHtml(fileUrl)}" target="_blank" rel="noopener">${icon('external')} Mở tab mới</a>
          <button class="btn btn-sm" id="close-res-modal" type="button">${icon('x')}</button>
        </div>
      </div>
      <div id="res-preview-body" style="min-height:120px">Đang tải nội dung...</div>
    </div>
  `;

  document.body.appendChild(backdrop);
  const close = () => {
    if (closed) return;
    closed = true;
    activeViewer?.destroy();
    activeViewer = null;
    backdrop.remove();
  };
  backdrop.querySelector('#close-res-modal')?.addEventListener('click', close);
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close();
  });

  const bodyEl = backdrop.querySelector('#res-preview-body');
  const modalCard = backdrop.querySelector('.modal-card');

  const onManageToc = supportsToc && res.id
    ? (applyToViewer) => {
        const sidecarHint = res.rel_path.toLowerCase().endsWith('/lecture.md')
          ? res.rel_path.replace(/lecture\.md$/i, 'lecture.toc.json')
          : `${res.rel_path}.toc.json`;
        openTocModal({
          targetKind: res.kind,
          targetTitle: res.title,
          sidecarHint,
          initialToc: currentToc,
          onSave: async (payload) => {
            const saved = await api.putResourceToc(res.id, payload);
            currentToc = saved.toc || null;
            res.has_toc = true;
            res.toc_items_count = saved.toc_items_count || 0;
            applyToViewer?.(currentToc);
            onTocUpdated?.(saved);
            return saved;
          },
          onDelete: currentToc
            ? async () => {
                await api.deleteResourceToc(res.id);
                currentToc = null;
                res.has_toc = false;
                res.toc_items_count = 0;
                applyToViewer?.(null);
                onTocUpdated?.(null);
              }
            : null,
        });
      }
    : null;

  const loadToc = supportsToc && res.id
    ? api.getResourceToc(res.id).then((d) => d?.toc || null).catch(() => null)
    : Promise.resolve(null);

  if (res.kind === 'markdown' || isTxt) {
    Promise.all([api.fetchTextFile(res.url), loadToc])
      .then(([text, toc]) => {
        if (closed) return;
        currentToc = toc;
        activeViewer = mountDocViewer(bodyEl, {
          markdown: isTxt ? '' : text,
          plainText: isTxt ? text : null,
          title: res.title,
          url: res.url,
          scrollContainer: modalCard,
          customToc: currentToc,
          onManageToc,
        });
      })
      .catch((err) => {
        if (!closed) bodyEl.innerHTML = `<div class="alert alert-err">${escapeHtml(err.message)}</div>`;
      });
  } else if (res.kind === 'image') {
    bodyEl.innerHTML = `<img src="${escapeHtml(fileUrl)}" alt="${escapeHtml(res.title)}" style="border-radius:8px" />`;
  } else if (res.kind === 'pdf') {
    loadToc.then((toc) => {
      if (closed) return;
      currentToc = toc;
      activeViewer = mountPdfViewer(bodyEl, {
        url: res.url,
        title: res.title,
        customToc: currentToc,
        height: '65dvh',
        onManageToc,
      });
    });
  } else {
    bodyEl.innerHTML = `<a class="btn btn-primary" href="${escapeHtml(fileUrl)}" target="_blank" rel="noopener">${icon('download')} Tải xuống tệp</a>`;
  }
}

export async function renderSubject(container, { subjectId }) {
  container.innerHTML = `<div class="loading-screen">Đang tải thông tin môn học...</div>`;

  let data;
  let subjectAndLessonRes = [];
  try {
    [data, subjectAndLessonRes] = await Promise.all([
      api.subjectDetail(subjectId),
      api
        .library({ subject_id: subjectId })
        .then((r) => r.resources || [])
        .catch(() => []),
    ]);
  } catch (err) {
    container.innerHTML = `
      <div class="alert alert-err stack">
        <div>${escapeHtml(err.message)}</div>
        <div class="row">
          <button class="btn" id="retry-subj-btn" type="button">Thử lại</button>
          <a class="btn btn-ghost" href="#/">Về trang chủ</a>
        </div>
      </div>
    `;
    container.querySelector('#retry-subj-btn')?.addEventListener('click', () => renderSubject(container, { subjectId }));
    return;
  }

  const subject = data.subject;
  const lessons = data.lessons || [];
  const globalLib = data.library?.global || [];
  const subjectLib = subjectAndLessonRes.filter((r) => r.scope === 'subject');
  const fallbackSubjectLib = subjectLib.length > 0 ? subjectLib : data.library?.subject || [];
  const lessonLibItems = subjectAndLessonRes.filter((r) => r.scope === 'lesson');
  const lessonLibGroups = new Map();
  for (const r of lessonLibItems) {
    const code = r.lesson_code || 'Khác';
    if (!lessonLibGroups.has(code)) {
      lessonLibGroups.set(code, {
        code,
        title: r.lesson_title || '',
        items: [],
      });
    }
    lessonLibGroups.get(code).items.push(r);
  }
  const allLibLookup = new Map();
  [...globalLib, ...fallbackSubjectLib, ...lessonLibItems].forEach((r) => allLibLookup.set(String(r.id), r));
  const totalLibCount = globalLib.length + fallbackSubjectLib.length + lessonLibItems.length;
  const color = safeHexColor(subject.color);
  let activeTab = 'lessons';

  function draw() {
    const lessonsHtml =
      lessons.length === 0
        ? `<div class="card empty-state">Môn học này chưa có bài học nào được import từ courses/.</div>`
        : `<div class="stack-sm">
            ${lessons
              .map((l) => {
                const st = STATUS_META[l.display_status] || STATUS_META.not_started;
                const scoreText =
                  l.progress.best_score !== null && l.progress.best_score !== undefined
                    ? `Điểm tốt nhất: ${formatScore(l.progress.best_score, l.progress.max_score)}`
                    : `Tối đa ${formatScore(l.progress.max_score)} điểm`;
                return `
                  <a class="lesson-item" href="#/subjects/${encodeURIComponent(subject.id)}/${encodeURIComponent(l.code)}">
                    <div style="min-width:0;flex:1">
                      <div class="row-wrap">
                        <span class="chip">${escapeHtml(l.code)}</span>
                        <strong>${escapeHtml(l.title)}</strong>
                      </div>
                      ${l.summary ? `<div class="small muted" style="margin-top:4px">${escapeHtml(l.summary)}</div>` : ''}
                      <div class="small muted" style="margin-top:6px">
                        ${l.questions_count} câu · ${escapeHtml(scoreText)} · ${l.progress.attempts_count} lượt
                      </div>
                    </div>
                    <span class="chip ${st.cls}">${st.label}</span>
                  </a>
                `;
              })
              .join('')}
          </div>`;

    const renderResList = (title, items) => {
      if (items.length === 0) {
        return `<div class="card small muted">${escapeHtml(title)}: chưa có tài liệu.</div>`;
      }
      return `
        <div class="card stack-sm">
          <div class="row-between">
            <h3 class="section-title" style="margin:0">${escapeHtml(title)}</h3>
            <span class="chip">${items.length}</span>
          </div>
          ${items
            .map(
              (r) => `
              <div class="row-between" style="padding:8px 0;border-top:1px solid var(--border)">
                <div style="min-width:0">
                  <div class="row-wrap">
                    <strong>${escapeHtml(r.title)}</strong>
                    ${r.has_toc ? '<span class="chip chip-accent">Mục lục</span>' : ''}
                    ${r.is_default ? '<span class="chip chip-accent">Mặc định</span>' : ''}
                  </div>
                  <div class="small muted">${escapeHtml(r.kind.toUpperCase())} · <span class="mono">${escapeHtml(r.rel_path)}</span></div>
                </div>
                <button class="btn btn-sm preview-lib-btn" data-res-id="${escapeHtml(String(r.id))}" type="button">${icon('file')} Xem</button>
              </div>
            `
            )
            .join('')}
        </div>
      `;
    };

    const lessonTierHtml =
      lessonLibGroups.size === 0
        ? `<div class="card small muted">Tài liệu theo từng bài học (Tầng 3): chưa có tài liệu.</div>`
        : Array.from(lessonLibGroups.values())
            .map((g) => renderResList(`Bài học · ${g.code}${g.title ? ` — ${g.title}` : ''} (Tầng 3)`, g.items))
            .join('');

    const libraryHtml = `
      <div class="stack">
        <div class="row-between">
          <span class="small muted">Hiển thị đủ 3 tầng tài liệu của môn ${escapeHtml(subject.id)}.</span>
          <a class="btn btn-sm btn-primary" href="#/library?scope=subject&subject=${encodeURIComponent(subject.id)}">
            ${icon('folder')} Quản lý trong Thư viện
          </a>
        </div>
        ${renderResList('Thư viện dùng chung (Tầng 1)', globalLib)}
        ${renderResList(`Thư viện môn học · ${subject.title} (Tầng 2)`, fallbackSubjectLib)}
        ${lessonTierHtml}
      </div>
    `;

    container.innerHTML = `
      <div class="stack">
        <nav class="breadcrumb" aria-label="Đường dẫn">
          <a href="#/">Trang chủ</a>
          <span>/</span>
          <span>${escapeHtml(subject.id)}</span>
        </nav>

        <section class="card" style="border-left:4px solid ${color}">
          <div class="row-between">
            <div>
              <span class="chip" style="background:${color};color:#fff">${escapeHtml(subject.id)}</span>
              <h1 class="page-title" style="margin-top:8px">${escapeHtml(subject.title)}</h1>
              <p class="page-subtitle">${escapeHtml(subject.description || '')}</p>
            </div>
            <div class="stack-sm" style="text-align:right">
              <span class="chip chip-ok">${subject.completed_lessons}/${subject.total_lessons} bài hoàn thành</span>
              <span class="small muted">Điểm TB: <strong>${Number(subject.avg_score_pct || 0).toFixed(1)}%</strong></span>
            </div>
          </div>
        </section>

        <div class="tabs" role="tablist">
          <button class="tab-btn ${activeTab === 'lessons' ? 'active' : ''}" data-tab="lessons" type="button">Danh sách bài (${lessons.length})</button>
          <button class="tab-btn ${activeTab === 'library' ? 'active' : ''}" data-tab="library" type="button">Thư viện (${totalLibCount})</button>
        </div>

        <div>${activeTab === 'lessons' ? lessonsHtml : libraryHtml}</div>
      </div>
    `;

    container.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeTab = btn.dataset.tab;
        draw();
      });
    });

    container.querySelectorAll('.preview-lib-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const item = allLibLookup.get(btn.dataset.resId);
        if (item) openResourcePreviewModal(item);
      });
    });
  }

  draw();
}
