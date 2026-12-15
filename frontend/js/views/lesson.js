import { api } from '../api.js';
import { mountDocViewer } from '../components/docviewer.js';
import { openTocModal } from '../components/toc-modal.js';
import { icon } from '../icons.js';
import { escapeHtml } from '../md.js';
import { navigate } from '../router.js';
import { formatDateTime, formatScore, prefs, showToast } from '../state.js';
import { openLibraryUploadModal } from './library.js';
import { openResourcePreviewModal } from './subject.js';

export async function renderLesson(container, { subjectId, code }, query) {
  container.innerHTML = `<div class="loading-screen">Đang tải bài học...</div>`;

  let lesson;
  let history = null;
  let tieredResources = [];
  try {
    [lesson, history] = await Promise.all([
      api.lessonDetail(subjectId, code),
      api.lessonHistory(subjectId, code).catch(() => null),
    ]);
    const libResp = await api
      .library({ lesson_key: lesson.lesson_key, with_parents: true })
      .catch(() => ({ resources: lesson.resources || [] }));
    tieredResources = libResp.resources || [];
  } catch (err) {
    container.innerHTML = `
      <div class="alert alert-err stack">
        <div>${escapeHtml(err.message)}</div>
        <div class="row">
          <button class="btn" id="retry-lesson-btn" type="button">Thử lại</button>
          <a class="btn btn-ghost" href="#/subjects/${encodeURIComponent(subjectId)}">Về môn học</a>
        </div>
      </div>
    `;
    container.querySelector('#retry-lesson-btn')?.addEventListener('click', () => renderLesson(container, { subjectId, code }, query));
    return;
  }

  let activeTab = query?.get('tab') || (lesson.lecture_md ? 'lecture' : 'practice');
  let selectedMode = prefs.getDefaultMode();
  let timerEnabled = prefs.getTimerEnabled();
  let timerMinutes = prefs.getTimerMinutes();
  let activeLectureViewer = null;

  async function reloadResources() {
    try {
      const libResp = await api.library({ lesson_key: lesson.lesson_key, with_parents: true });
      tieredResources = libResp.resources || [];
      draw();
    } catch (_err) {
      // Keep current list on transient error
    }
  }

  function draw() {
    activeLectureViewer?.destroy();
    activeLectureViewer = null;
    const activeAtt = lesson.active_attempt;
    const resources = tieredResources;
    const attempts = history?.attempts || [];

    let tabBody = '';
    if (activeTab === 'lecture') {
      tabBody = lesson.lecture_md
        ? `<article class="card" id="lecture-md-box"></article>`
        : `<div class="card empty-state">Bài này chưa có tệp <code>lecture.md</code>. Xem thêm ở tab Tài liệu hoặc chuyển sang Làm bài.</div>`;
    } else if (activeTab === 'materials') {
      const tierGroups = [
        { key: 'lesson', label: 'Tài liệu bài học này (Tầng 3)', items: resources.filter((r) => r.scope === 'lesson') },
        { key: 'subject', label: 'Thư viện môn học (Tầng 2)', items: resources.filter((r) => r.scope === 'subject') },
        { key: 'global', label: 'Thư viện dùng chung (Tầng 1)', items: resources.filter((r) => r.scope === 'global') },
      ].filter((g) => g.items.length > 0);

      tabBody = `
        <div class="stack">
          <div class="row-between">
            <button id="lesson-add-mat-btn" class="btn btn-sm btn-primary" type="button">
              ${icon('plus')} Thêm tài liệu cho bài này
            </button>
            <a class="btn btn-sm" href="#/library?scope=lesson&subject=${encodeURIComponent(lesson.subject_id)}&lesson=${encodeURIComponent(lesson.code)}">
              ${icon('folder')} Quản lý trong Thư viện
            </a>
          </div>
          ${
            tierGroups.length === 0
              ? `<div class="card empty-state">Chưa có tài liệu đính kèm cho bài này.</div>`
              : tierGroups
                  .map(
                    (g) => `
                    <div class="card stack-sm">
                      <div class="row-between">
                        <h3 class="section-title" style="margin:0">${escapeHtml(g.label)}</h3>
                        <span class="chip">${g.items.length}</span>
                      </div>
                      ${g.items
                        .map(
                          (r) => `
                          <div class="row-between" style="padding:8px 0;border-top:1px solid var(--border)">
                            <div style="min-width:0">
                              <div class="row-wrap">
                                <strong>${escapeHtml(r.title)}</strong>
                                <span class="chip">${escapeHtml(r.kind.toUpperCase())}</span>
                                ${r.has_toc ? '<span class="chip chip-accent">Mục lục</span>' : ''}
                                ${r.is_default ? '<span class="chip chip-accent">Mặc định</span>' : ''}
                              </div>
                              <div class="small muted mono">${escapeHtml(r.rel_path)}</div>
                            </div>
                            <button class="btn btn-sm lesson-res-btn" data-res-id="${escapeHtml(String(r.id))}" type="button">${icon('file')} Xem</button>
                          </div>
                        `
                        )
                        .join('')}
                    </div>
                  `
                  )
                  .join('')
          }
        </div>
      `;
    } else if (activeTab === 'practice') {
      const mcqCount = lesson.questions.filter((q) => q.type === 'mcq').length;
      const essayCount = lesson.questions.filter((q) => q.type !== 'mcq').length;
      const totalPts = lesson.questions.reduce((acc, q) => acc + Number(q.points || 0), 0);

      let activeNotice = '';
      if (activeAtt && activeAtt.status === 'in_progress') {
        activeNotice = `
          <div class="alert alert-ok row-between">
            <span>Bạn đang có lượt làm số <strong>${activeAtt.attempt_no}</strong> (${activeAtt.mode}) chưa nộp.</span>
            <a class="btn btn-primary" href="#/attempts/${activeAtt.id}">${icon('play')} Tiếp tục lượt ${activeAtt.attempt_no}</a>
          </div>
        `;
      } else if (activeAtt && activeAtt.status === 'awaiting_review') {
        activeNotice = `
          <div class="alert alert-warn row-between">
            <span>Lượt số <strong>${activeAtt.attempt_no}</strong> đang chờ chấm điểm từ Gemini.</span>
            <a class="btn btn-primary" href="#/attempts/${activeAtt.id}/review">Mở màn chờ chấm</a>
          </div>
        `;
      }

      tabBody = `
        <div class="card stack">
          <div>
            <h2 class="section-title" style="margin-bottom:4px">Thiết lập lượt làm bài</h2>
            <p class="small muted" style="margin:0">
              Tổng cộng ${lesson.questions.length} câu (${mcqCount} trắc nghiệm, ${essayCount} tự luận/thực hành) · Tối đa ${formatScore(totalPts)} điểm.
            </p>
          </div>

          ${activeNotice}

          <div class="stack-sm">
            <label class="small muted" for="mode-select">Chế độ làm bài</label>
            <select id="mode-select" class="select">
              <option value="practice" ${selectedMode === 'practice' ? 'selected' : ''}>Luyện tập (practice) — xem đúng/sai và giải thích trắc nghiệm ngay</option>
              <option value="exam" ${selectedMode === 'exam' ? 'selected' : ''}>Kiểm tra (exam) — chỉ hiện đáp án sau khi nộp bài</option>
            </select>
          </div>

          <div class="row-wrap">
            <label class="row" style="min-height:44px;cursor:pointer">
              <input id="timer-toggle" type="checkbox" ${timerEnabled ? 'checked' : ''} style="width:20px;height:20px" />
              <span>Bật bộ đếm giờ (cảnh báo khi quá giờ, không tự nộp)</span>
            </label>
            <div class="row" style="max-width:170px">
              <input id="timer-minutes" class="input" type="number" min="1" max="240" value="${timerMinutes}" ${timerEnabled ? '' : 'disabled'} aria-label="Số phút" />
              <span class="small muted">phút</span>
            </div>
          </div>

          <div class="row-wrap">
            <button id="start-attempt-btn" class="btn btn-primary" type="button">
              ${icon('play')} ${activeAtt && activeAtt.status === 'in_progress' ? 'Tiếp tục làm bài' : 'Bắt đầu lượt mới'}
            </button>
            ${
              activeAtt && activeAtt.status === 'in_progress'
                ? `<button id="force-new-btn" class="btn" type="button">Tạo lượt mới khác</button>`
                : ''
            }
          </div>
        </div>
      `;
    } else if (activeTab === 'history') {
      tabBody =
        attempts.length === 0
          ? `<div class="card empty-state">Chưa có lượt làm bài nào cho bài học này.</div>`
          : `<div class="card table-wrap">
              <table class="data-table">
                <thead>
                  <tr>
                    <th>Lượt</th>
                    <th>Chế độ</th>
                    <th>Trạng thái</th>
                    <th>Điểm</th>
                    <th>Thời điểm</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  ${attempts
                    .map((a) => {
                      const statusMap = {
                        in_progress: ['Đang làm', 'chip-accent', `#/attempts/${a.id}`, 'Tiếp tục'],
                        awaiting_review: ['Chờ chấm', 'chip-warn', `#/attempts/${a.id}/review`, 'Chấm bài'],
                        graded: ['Đã chấm', 'chip-ok', `#/attempts/${a.id}/result`, 'Xem kết quả'],
                      };
                      const [stLabel, stCls, href, actionLabel] = statusMap[a.status] || [a.status, '', `#/attempts/${a.id}`, 'Mở'];
                      return `
                        <tr>
                          <td><strong>#${a.attempt_no}</strong></td>
                          <td>${escapeHtml(a.mode)}</td>
                          <td><span class="chip ${stCls}">${stLabel}</span></td>
                          <td>${formatScore(a.total_score, a.max_score)}</td>
                          <td class="small muted">${formatDateTime(a.graded_at || a.submitted_at || a.started_at)}</td>
                          <td><a class="btn btn-sm" href="${href}">${actionLabel}</a></td>
                        </tr>
                      `;
                    })
                    .join('')}
                </tbody>
              </table>
            </div>`;
    }

    container.innerHTML = `
      <div class="stack">
        <nav class="breadcrumb" aria-label="Đường dẫn">
          <a href="#/">Trang chủ</a>
          <span>/</span>
          <a href="#/subjects/${encodeURIComponent(lesson.subject_id)}">${escapeHtml(lesson.subject_id)}</a>
          <span>/</span>
          <span>${escapeHtml(lesson.code)}</span>
        </nav>

        <div class="page-header">
          <div>
            <div class="row-wrap">
              <span class="chip chip-accent">${escapeHtml(lesson.lesson_key)}</span>
              ${
                lesson.progress.best_score !== null
                  ? `<span class="chip chip-ok">Điểm cao nhất: ${formatScore(lesson.progress.best_score, lesson.progress.max_score)}</span>`
                  : ''
              }
            </div>
            <h1 class="page-title" style="margin-top:6px">${escapeHtml(lesson.title)}</h1>
            ${lesson.summary ? `<p class="page-subtitle">${escapeHtml(lesson.summary)}</p>` : ''}
          </div>
        </div>

        <div class="tabs" role="tablist">
          <button class="tab-btn ${activeTab === 'lecture' ? 'active' : ''}" data-tab="lecture" type="button">Bài giảng</button>
          <button class="tab-btn ${activeTab === 'materials' ? 'active' : ''}" data-tab="materials" type="button">Tài liệu (${resources.length})</button>
          <button class="tab-btn ${activeTab === 'practice' ? 'active' : ''}" data-tab="practice" type="button">Làm bài (${lesson.questions.length})</button>
          <button class="tab-btn ${activeTab === 'history' ? 'active' : ''}" data-tab="history" type="button">Lịch sử (${attempts.length})</button>
        </div>

        <div>${tabBody}</div>
      </div>
    `;

    if (activeTab === 'lecture' && lesson.lecture_md) {
      const box = container.querySelector('#lecture-md-box');
      if (box) {
        activeLectureViewer = mountDocViewer(box, {
          markdown: lesson.lecture_md,
          title: lesson.title || 'Bài giảng',
          scrollContainer: document.documentElement,
          customToc: lesson.lecture_toc || null,
          onManageToc: (applyToViewer) => {
            openTocModal({
              targetKind: 'lecture',
              targetTitle: `Bài giảng · ${lesson.title || lesson.code}`,
              sidecarHint: lesson.lecture_toc_rel_path || 'lecture.toc.json',
              initialToc: lesson.lecture_toc || null,
              onSave: async (payload) => {
                const saved = await api.putLectureToc(lesson.subject_id, lesson.code, payload);
                lesson.lecture_toc = saved.toc || null;
                lesson.lecture_toc_rel_path = saved.toc_rel_path || null;
                applyToViewer?.(lesson.lecture_toc);
                return saved;
              },
              onDelete: lesson.lecture_toc
                ? async () => {
                    await api.deleteLectureToc(lesson.subject_id, lesson.code);
                    lesson.lecture_toc = null;
                    lesson.lecture_toc_rel_path = null;
                    applyToViewer?.(null);
                  }
                : null,
            });
          },
        });
      }
    }

    container.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeTab = btn.dataset.tab;
        draw();
      });
    });

    container.querySelectorAll('.lesson-res-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const res = resources.find((r) => String(r.id) === btn.dataset.resId);
        if (res) openResourcePreviewModal(res, { onTocUpdated: () => reloadResources() });
      });
    });

    container.querySelector('#lesson-add-mat-btn')?.addEventListener('click', () => {
      openLibraryUploadModal({
        defaultScope: 'lesson',
        defaultSubjectId: lesson.subject_id,
        defaultLessonCode: lesson.code,
        onDone: () => reloadResources(),
      });
    });

    const modeSel = container.querySelector('#mode-select');
    const timerChk = container.querySelector('#timer-toggle');
    const timerMin = container.querySelector('#timer-minutes');
    modeSel?.addEventListener('change', (e) => {
      selectedMode = e.target.value;
    });
    timerChk?.addEventListener('change', (e) => {
      timerEnabled = e.target.checked;
      if (timerMin) timerMin.disabled = !timerEnabled;
    });
    timerMin?.addEventListener('change', (e) => {
      timerMinutes = Math.max(1, Math.min(240, Number(e.target.value) || 30));
    });

    const launchAttempt = async (forceNew) => {
      try {
        const created = await api.createAttempt({
          lesson_key: lesson.lesson_key,
          mode: selectedMode,
          time_limit_sec: timerEnabled ? timerMinutes * 60 : null,
          force_new: forceNew,
        });
        navigate(`/attempts/${created.id}`);
      } catch (err) {
        showToast(err.message, 'err');
      }
    };

    container.querySelector('#start-attempt-btn')?.addEventListener('click', () => launchAttempt(false));
    container.querySelector('#force-new-btn')?.addEventListener('click', () => launchAttempt(true));
  }

  draw();

  return () => {
    activeLectureViewer?.destroy();
    activeLectureViewer = null;
  };
}
