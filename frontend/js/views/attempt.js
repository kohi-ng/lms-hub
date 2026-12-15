import { api, resolveRelUrl } from '../api.js';
import { icon } from '../icons.js';
import { escapeHtml, renderSafeMarkdown } from '../md.js';
import { navigate } from '../router.js';
import {
  clearLocalDraft,
  formatScore,
  formatTimer,
  loadLocalDraft,
  prefs,
  saveLocalDraft,
  setUnsavedChanges,
  showToast,
} from '../state.js';
import { openResourcePreviewModal } from './subject.js';

export async function renderAttempt(container, { attemptId }) {
  container.innerHTML = `<div class="loading-screen">Đang tải bài làm...</div>`;

  let attempt;
  let lesson;
  try {
    attempt = await api.getAttempt(attemptId);
    if (attempt.status === 'awaiting_review') {
      navigate(`/attempts/${attempt.id}/review`);
      return null;
    }
    if (attempt.status === 'graded') {
      navigate(`/attempts/${attempt.id}/result`);
      return null;
    }
    lesson = await api.lessonDetail(attempt.subject_id, attempt.lesson_code);
  } catch (err) {
    container.innerHTML = `
      <div class="alert alert-err stack">
        <div>${escapeHtml(err.message)}</div>
        <div class="row">
          <button class="btn" id="retry-att-btn" type="button">Thử lại</button>
          <a class="btn btn-ghost" href="#/">Về trang chủ</a>
        </div>
      </div>
    `;
    container.querySelector('#retry-att-btn')?.addEventListener('click', () => renderAttempt(container, { attemptId }));
    return null;
  }

  const questions = lesson.questions || [];
  const answerMap = new Map();
  (attempt.answers || []).forEach((a) => {
    const draft = loadLocalDraft(attempt.id, a.qid);
    const merged = { ...a };
    if (draft && typeof draft.text_answer === 'string' && !merged.text_answer && draft.text_answer) {
      merged.text_answer = draft.text_answer;
    }
    answerMap.set(a.qid, merged);
  });

  // Pre-fill template_md for lab questions if empty
  questions.forEach((q) => {
    const ans = answerMap.get(q.qid);
    if (q.type === 'lab' && q.template_md && ans && !ans.text_answer) {
      ans.text_answer = q.template_md;
    }
  });

  let currentIdx = 0;
  let editorTab = 'write';
  let saveState = 'saved'; // 'saved' | 'saving' | 'unsaved'
  let saveTimer = null;
  let elapsedSec = Number(attempt.elapsed_sec || 0);
  let leftTab = lesson.lecture_md ? 'lecture' : 'materials';
  let splitPct = prefs.getSplitPct();

  const timerInterval = window.setInterval(() => {
    elapsedSec += 1;
    const badge = container.querySelector('#attempt-timer-badge');
    if (badge && attempt.time_limit_sec) {
      const remaining = attempt.time_limit_sec - elapsedSec;
      badge.classList.toggle('overtime', remaining < 0);
      const label = remaining < 0 ? `Quá giờ ${formatTimer(-remaining)}` : formatTimer(remaining);
      const span = badge.querySelector('.timer-text');
      if (span) span.textContent = label;
    }
  }, 1000);

  function updateSaveBadge() {
    const el = container.querySelector('#save-status-chip');
    if (!el) return;
    if (saveState === 'saving') {
      el.className = 'chip chip-accent';
      el.textContent = 'Đang lưu...';
    } else if (saveState === 'unsaved') {
      el.className = 'chip chip-warn';
      el.textContent = 'Chưa lưu';
    } else {
      el.className = 'chip chip-ok';
      el.textContent = 'Đã lưu';
    }
    setUnsavedChanges(saveState !== 'saved');
  }

  async function flushSave(qid) {
    if (saveTimer) {
      window.clearTimeout(saveTimer);
      saveTimer = null;
    }
    const ans = answerMap.get(qid);
    if (!ans) return;
    saveState = 'saving';
    updateSaveBadge();
    try {
      const res = await api.saveAnswer(attempt.id, qid, {
        choice_key: ans.choice_key,
        text_answer: ans.text_answer,
        elapsed_sec: elapsedSec,
      });
      ans.grade_status = res.grade_status;
      clearLocalDraft(attempt.id, qid);
      saveState = 'saved';
      updateSaveBadge();
      refreshChipsAndProgress();
    } catch (err) {
      saveState = 'unsaved';
      updateSaveBadge();
      showToast(err.message, 'err');
    }
  }

  function scheduleAutosave(qid) {
    const ans = answerMap.get(qid);
    if (ans) saveLocalDraft(attempt.id, qid, { text_answer: ans.text_answer, choice_key: ans.choice_key });
    saveState = 'unsaved';
    updateSaveBadge();
    if (saveTimer) window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => {
      flushSave(qid);
    }, 1500);
  }

  function countAnswered() {
    let cnt = 0;
    questions.forEach((q) => {
      const a = answerMap.get(q.qid);
      if (a && (a.choice_key || (a.text_answer && a.text_answer.trim()) || (a.attachments && a.attachments.length > 0))) {
        cnt += 1;
      }
    });
    return cnt;
  }

  function refreshChipsAndProgress() {
    const progEl = container.querySelector('#attempt-progress-text');
    if (progEl) progEl.textContent = `${countAnswered()}/${questions.length} câu`;
    container.querySelectorAll('.q-chip').forEach((chip) => {
      const idx = Number(chip.dataset.idx);
      const q = questions[idx];
      const a = q ? answerMap.get(q.qid) : null;
      const isDone = Boolean(
        a && (a.choice_key || (a.text_answer && a.text_answer.trim()) || (a.attachments && a.attachments.length > 0))
      );
      chip.classList.toggle('answered', isDone && idx !== currentIdx);
      chip.classList.toggle('current', idx === currentIdx);
    });
  }

  async function selectMcqOption(q, key) {
    const ans = answerMap.get(q.qid);
    if (!ans) return;
    ans.choice_key = key;
    ans.grade_status = 'answered';

    if (attempt.mode === 'practice') {
      saveState = 'saving';
      updateSaveBadge();
      try {
        const res = await api.checkAnswer(attempt.id, q.qid, { choice_key: key });
        ans.grade_status = 'graded';
        ans.is_correct = res.is_correct;
        ans.correct_key = res.correct_key;
        ans.explanation_md = res.explanation_md;
        ans.score = res.score;
        saveState = 'saved';
        updateSaveBadge();
        draw();
      } catch (err) {
        saveState = 'unsaved';
        updateSaveBadge();
        showToast(err.message, 'err');
      }
    } else {
      draw();
      await flushSave(q.qid);
    }
  }

  function openQuickJumpModal() {
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    backdrop.innerHTML = `
      <div class="modal-card stack" role="dialog" aria-modal="true">
        <div class="row-between">
          <strong>Chọn nhanh câu hỏi</strong>
          <button class="btn btn-sm" id="close-jump-btn" type="button">${icon('x')}</button>
        </div>
        <div class="row-wrap">
          ${questions
            .map((q, idx) => {
              const a = answerMap.get(q.qid);
              const done = Boolean(
                a && (a.choice_key || (a.text_answer && a.text_answer.trim()) || (a.attachments && a.attachments.length))
              );
              const cls = idx === currentIdx ? 'current' : done ? 'answered' : '';
              return `<button class="q-chip ${cls} jump-item" data-idx="${idx}" type="button">${escapeHtml(q.qid)}</button>`;
            })
            .join('')}
        </div>
      </div>
    `;
    document.body.appendChild(backdrop);
    const close = () => backdrop.remove();
    backdrop.querySelector('#close-jump-btn')?.addEventListener('click', close);
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) close();
    });
    backdrop.querySelectorAll('.jump-item').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const nextIdx = Number(btn.dataset.idx);
        const curQ = questions[currentIdx];
        if (curQ && saveState !== 'saved') await flushSave(curQ.qid);
        currentIdx = nextIdx;
        editorTab = 'write';
        close();
        draw();
      });
    });
  }

  async function doSubmit() {
    const curQ = questions[currentIdx];
    if (curQ && saveState !== 'saved') {
      await flushSave(curQ.qid);
    }
    try {
      const res = await api.submitAttempt(attempt.id, { elapsed_sec: elapsedSec });
      setUnsavedChanges(false);
      if (res.status === 'graded') {
        showToast(`Đã nộp và chấm xong: ${formatScore(res.total_score, res.max_score)} điểm.`, 'ok');
        navigate(`/attempts/${attempt.id}/result`);
      } else {
        showToast('Đã nộp bài thành công. Chuyển sang bước chấm với Gemini.', 'ok');
        navigate(`/attempts/${attempt.id}/review`);
      }
    } catch (err) {
      showToast(err.message, 'err');
    }
  }

  function confirmSubmit() {
    const unanswered = questions.length - countAnswered();
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    backdrop.innerHTML = `
      <div class="modal-card stack" role="dialog" aria-modal="true">
        <h2 class="section-title" style="margin:0">Xác nhận nộp bài</h2>
        <p style="margin:0">
          ${
            unanswered > 0
              ? `Còn <strong>${unanswered}</strong> câu chưa làm — bạn vẫn muốn nộp bài?`
              : `Bạn đã hoàn thành đủ ${questions.length}/${questions.length} câu. Xác nhận nộp bài ngay?`
          }
        </p>
        <div class="row-between">
          <button class="btn" id="cancel-submit-btn" type="button">Quay lại làm tiếp</button>
          <button class="btn btn-primary" id="confirm-submit-btn" type="button">${icon('check')} Nộp bài</button>
        </div>
      </div>
    `;
    document.body.appendChild(backdrop);
    const close = () => backdrop.remove();
    backdrop.querySelector('#cancel-submit-btn')?.addEventListener('click', close);
    backdrop.querySelector('#confirm-submit-btn')?.addEventListener('click', async (e) => {
      e.currentTarget.disabled = true;
      e.currentTarget.textContent = 'Đang nộp...';
      close();
      await doSubmit();
    });
  }

  function insertMarkdownSnippet(textarea, snippetType) {
    const start = textarea.selectionStart ?? textarea.value.length;
    const end = textarea.selectionEnd ?? textarea.value.length;
    const selected = textarea.value.slice(start, end);
    let insert = '';
    if (snippetType === 'bold') insert = `**${selected || 'chữ đậm'}**`;
    else if (snippetType === 'list') insert = `\n- ${selected || 'Ý chính'}`;
    else if (snippetType === 'math') insert = `$${selected || 'H^+'}$`;
    else if (snippetType === 'code') insert = `\n\`\`\`\n${selected || 'nội dung'}\n\`\`\`\n`;

    textarea.value = textarea.value.slice(0, start) + insert + textarea.value.slice(end);
    textarea.focus();
    const cursor = start + insert.length;
    textarea.setSelectionRange(cursor, cursor);
    textarea.dispatchEvent(new Event('input'));
  }

  function onKeyDown(e) {
    const tag = (e.target?.tagName || '').toLowerCase();
    if (tag === 'textarea' || tag === 'input' || tag === 'select') return;
    const q = questions[currentIdx];
    if (!q || q.type !== 'mcq') return;
    const key = e.key.toUpperCase();
    const opts = q.options || [];
    if (['1', '2', '3', '4'].includes(key)) {
      const idx = Number(key) - 1;
      if (opts[idx]) {
        e.preventDefault();
        selectMcqOption(q, opts[idx].key);
      }
    } else if (['A', 'B', 'C', 'D'].includes(key)) {
      const found = opts.find((o) => String(o.key).toUpperCase() === key);
      if (found) {
        e.preventDefault();
        selectMcqOption(q, found.key);
      }
    }
  }

  window.addEventListener('keydown', onKeyDown);

  function draw() {
    const q = questions[currentIdx];
    if (!q) {
      container.innerHTML = `<div class="card empty-state">Bài học này chưa có câu hỏi nào.</div>`;
      return;
    }
    const ans = answerMap.get(q.qid) || { qid: q.qid, text_answer: '', choice_key: null, attachments: [] };
    const remaining = attempt.time_limit_sec ? attempt.time_limit_sec - elapsedSec : null;
    const timerHtml =
      remaining !== null
        ? `<span id="attempt-timer-badge" class="timer-badge ${remaining < 0 ? 'overtime' : ''}">${icon('clock')} <span class="timer-text">${remaining < 0 ? `Quá giờ ${formatTimer(-remaining)}` : formatTimer(remaining)}</span></span>`
        : '';

    const hasRefPane = Boolean(lesson.lecture_md || (lesson.resources && lesson.resources.length > 0));

    let answerHtml = '';
    if (q.type === 'mcq') {
      const showFeedback = attempt.mode === 'practice' && ans.grade_status === 'graded';
      answerHtml = `
        <div class="mcq-options" role="radiogroup" aria-label="Chọn đáp án">
          ${(q.options || [])
            .map((opt) => {
              const isSel = ans.choice_key === opt.key;
              let cls = isSel ? 'selected' : '';
              if (showFeedback) {
                if (opt.key === ans.correct_key) cls = 'correct';
                else if (isSel && opt.key !== ans.correct_key) cls = 'wrong';
              }
              return `
                <button class="mcq-option ${cls}" data-choice="${escapeHtml(opt.key)}" type="button">
                  <span class="mcq-key">${escapeHtml(opt.key)}</span>
                  <span class="md-body mcq-opt-text" data-opt-key="${escapeHtml(opt.key)}" style="flex:1"></span>
                </button>
              `;
            })
            .join('')}
        </div>
        <div class="small muted" style="margin-top:8px">Mẹo: nhấn phím 1-4 hoặc A-D để chọn nhanh.</div>
        ${
          showFeedback
            ? `<div class="alert ${ans.is_correct ? 'alert-ok' : 'alert-err'} stack-sm" style="margin-top:12px">
                <strong>${ans.is_correct ? 'Chính xác!' : `Chưa đúng. Đáp án đúng: ${escapeHtml(ans.correct_key)}`}</strong>
                <div id="mcq-explanation-box" class="md-body"></div>
              </div>`
            : ''
        }
      `;
    } else {
      const atts = ans.attachments || [];
      answerHtml = `
        <div class="stack" style="margin-top:12px">
          <div>
            <div class="md-editor-bar">
              <div class="row">
                <button class="btn btn-sm ${editorTab === 'write' ? 'btn-primary' : 'btn-ghost'}" id="ed-tab-write" type="button">Viết</button>
                <button class="btn btn-sm ${editorTab === 'preview' ? 'btn-primary' : 'btn-ghost'}" id="ed-tab-preview" type="button">Xem trước</button>
              </div>
              ${
                editorTab === 'write'
                  ? `<div class="row-wrap">
                      <button class="btn btn-sm md-tool-btn" data-tool="bold" type="button">Đậm</button>
                      <button class="btn btn-sm md-tool-btn" data-tool="list" type="button">Danh sách</button>
                      <button class="btn btn-sm md-tool-btn" data-tool="math" type="button">Công thức $</button>
                      <button class="btn btn-sm md-tool-btn" data-tool="code" type="button">Khối mã</button>
                    </div>`
                  : ''
              }
            </div>
            ${
              editorTab === 'write'
                ? `<textarea id="essay-textarea" class="textarea md-editor-area" placeholder="Nhập bài làm bằng Markdown và công thức LaTeX ($...$ hoặc $$...$$)...">${escapeHtml(ans.text_answer || '')}</textarea>`
                : `<div id="essay-preview-box" class="md-preview-box md-body"></div>`
            }
          </div>

          <div class="card stack-sm" style="padding:12px">
            <div class="row-between">
              <strong>Đính kèm ảnh bài viết tay (${atts.length}/6)</strong>
              <span class="small muted">PNG / JPG / WebP · tối đa 8 MB</span>
            </div>
            <div class="row-wrap">
              <label class="btn btn-sm" style="cursor:pointer">
                ${icon('camera')} Chụp ảnh
                <input id="att-camera-input" type="file" accept="image/*" capture="environment" hidden ${atts.length >= 6 ? 'disabled' : ''} />
              </label>
              <label class="btn btn-sm" style="cursor:pointer">
                ${icon('image')} Chọn ảnh từ máy
                <input id="att-file-input" type="file" accept="image/png,image/jpeg,image/webp" hidden ${atts.length >= 6 ? 'disabled' : ''} />
              </label>
            </div>
            ${
              atts.length > 0
                ? `<div class="att-grid">
                    ${atts
                      .map(
                        (f) => `
                        <div class="att-thumb">
                          <a href="${escapeHtml(resolveRelUrl(f.url))}" target="_blank" rel="noopener">
                            <img src="${escapeHtml(resolveRelUrl(f.url))}" alt="${escapeHtml(f.filename)}" />
                          </a>
                          <div class="att-thumb-foot">
                            <span class="mono" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(f.filename)}</span>
                            <button class="att-del-btn" data-att-id="${f.id}" type="button" title="Xóa ảnh">${icon('trash')}</button>
                          </div>
                        </div>
                      `
                      )
                      .join('')}
                  </div>`
                : '<div class="small muted">Chưa có ảnh đính kèm cho câu này.</div>'
            }
          </div>
        </div>
      `;
    }

    container.innerHTML = `
      <div class="stack">
        <div class="attempt-topbar">
          <div class="row-wrap">
            <a class="btn btn-sm btn-ghost" href="#/subjects/${encodeURIComponent(attempt.subject_id)}/${encodeURIComponent(attempt.lesson_code)}">${icon('arrowLeft')} Bài học</a>
            <strong>${escapeHtml(attempt.lesson_key)} · Lượt ${attempt.attempt_no}</strong>
            <span class="chip">${escapeHtml(attempt.mode)}</span>
          </div>
          <div class="row-wrap">
            <span id="attempt-progress-text" class="chip chip-accent">${countAnswered()}/${questions.length} câu</span>
            ${timerHtml}
            <span id="save-status-chip" class="chip chip-ok">Đã lưu</span>
          </div>
        </div>

        <div class="row" style="align-items:center">
          <div class="q-chip-strip" style="flex:1">
            ${questions
              .map((item, idx) => {
                const a = answerMap.get(item.qid);
                const done = Boolean(
                  a && (a.choice_key || (a.text_answer && a.text_answer.trim()) || (a.attachments && a.attachments.length))
                );
                const cls = idx === currentIdx ? 'current' : done ? 'answered' : '';
                return `<button class="q-chip ${cls}" data-idx="${idx}" type="button">${escapeHtml(item.qid)}</button>`;
              })
              .join('')}
          </div>
          <button class="btn btn-sm" id="quick-jump-btn" type="button" title="Bảng chọn nhanh">${icon('grid')}</button>
        </div>

        <div class="split-workspace ${hasRefPane ? 'split-enabled' : ''}" id="split-ws" style="--split-left-pct:${splitPct}%">
          ${
            hasRefPane
              ? `<aside class="split-left">
                  <div class="card stack-sm">
                    <div class="row">
                      <button class="btn btn-sm ${leftTab === 'lecture' ? 'btn-primary' : 'btn-ghost'}" id="left-tab-lecture" type="button">Bài giảng</button>
                      <button class="btn btn-sm ${leftTab === 'materials' ? 'btn-primary' : 'btn-ghost'}" id="left-tab-materials" type="button">Tài liệu (${(lesson.resources || []).length})</button>
                    </div>
                    <div id="split-left-content" class="md-body"></div>
                  </div>
                </aside>
                <div class="split-divider" id="split-divider" title="Kéo để chỉnh độ rộng"></div>`
              : ''
          }

          <section class="split-right">
            <article class="card stack-sm">
              <div class="row-between">
                <div class="row-wrap">
                  <span class="chip chip-accent">${escapeHtml(q.qid)}</span>
                  <span class="chip">${q.type === 'mcq' ? 'Trắc nghiệm' : q.type === 'lab' ? 'Thực hành / Lab' : 'Tự luận'}</span>
                </div>
                <span class="small muted"><strong>${formatScore(q.points)}</strong> điểm</span>
              </div>

              <div id="question-prompt-box" class="md-body" style="margin-top:4px"></div>

              ${
                q.background_asset_url
                  ? `<div style="margin-top:8px"><img src="${escapeHtml(resolveRelUrl(q.background_asset_url))}" alt="${escapeHtml(q.background_asset || '')}" style="border-radius:8px;border:1px solid var(--border)" /></div>`
                  : ''
              }

              ${answerHtml}
            </article>
          </section>
        </div>

        <div class="bottom-bar">
          <div class="bottom-bar-inner">
            <button class="btn" id="prev-q-btn" type="button" ${currentIdx === 0 ? 'disabled' : ''}>${icon('arrowLeft')} Trước</button>
            <button class="btn btn-primary" id="submit-att-btn" type="button">${icon('check')} Nộp bài</button>
            <button class="btn" id="next-q-btn" type="button" ${currentIdx >= questions.length - 1 ? 'disabled' : ''}>Sau ${icon('arrowRight')}</button>
          </div>
        </div>
      </div>
    `;

    updateSaveBadge();

    // Render Markdown/KaTeX safely
    renderSafeMarkdown(container.querySelector('#question-prompt-box'), q.prompt_md || '');
    if (q.type === 'mcq') {
      (q.options || []).forEach((opt) => {
        const el = container.querySelector(`.mcq-opt-text[data-opt-key="${CSS.escape(opt.key)}"]`);
        if (el) renderSafeMarkdown(el, opt.text || '');
      });
      const expBox = container.querySelector('#mcq-explanation-box');
      if (expBox) renderSafeMarkdown(expBox, ans.explanation_md || 'Không có giải thích bổ sung.');
    } else if (editorTab === 'preview') {
      renderSafeMarkdown(container.querySelector('#essay-preview-box'), ans.text_answer || '_Chưa có nội dung bài làm._');
    }

    // Left reference pane on desktop >= 1000px
    const leftBox = container.querySelector('#split-left-content');
    if (leftBox) {
      if (leftTab === 'lecture') {
        renderSafeMarkdown(leftBox, lesson.lecture_md || '_Không có bài giảng Markdown._');
      } else {
        const resList = lesson.resources || [];
        leftBox.innerHTML =
          resList.length === 0
            ? '<div class="small muted">Chưa có tài liệu.</div>'
            : resList
                .map(
                  (r, i) => `
                  <div class="row-between" style="padding:6px 0;border-bottom:1px solid var(--border)">
                    <span class="small">${escapeHtml(r.title)}</span>
                    <button class="btn btn-sm ref-res-btn" data-idx="${i}" type="button">Xem</button>
                  </div>
                `
                )
                .join('');
        leftBox.querySelectorAll('.ref-res-btn').forEach((b) => {
          b.addEventListener('click', () => {
            const item = resList[Number(b.dataset.idx)];
            if (item) openResourcePreviewModal(item);
          });
        });
      }
    }

    container.querySelector('#left-tab-lecture')?.addEventListener('click', () => {
      leftTab = 'lecture';
      draw();
    });
    container.querySelector('#left-tab-materials')?.addEventListener('click', () => {
      leftTab = 'materials';
      draw();
    });

    // Resizable split divider
    const divider = container.querySelector('#split-divider');
    const ws = container.querySelector('#split-ws');
    if (divider && ws) {
      divider.addEventListener('mousedown', (ev) => {
        ev.preventDefault();
        const rect = ws.getBoundingClientRect();
        const onMove = (moveEv) => {
          const pct = ((moveEv.clientX - rect.left) / rect.width) * 100;
          splitPct = Math.max(25, Math.min(65, Math.round(pct)));
          ws.style.setProperty('--split-left-pct', `${splitPct}%`);
        };
        const onUp = () => {
          prefs.setSplitPct(splitPct);
          window.removeEventListener('mousemove', onMove);
          window.removeEventListener('mouseup', onUp);
        };
        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
      });
    }

    // Question chips & navigation
    container.querySelectorAll('.q-chip').forEach((chip) => {
      chip.addEventListener('click', async () => {
        const nextIdx = Number(chip.dataset.idx);
        if (nextIdx === currentIdx) return;
        if (saveState !== 'saved') await flushSave(q.qid);
        currentIdx = nextIdx;
        editorTab = 'write';
        draw();
      });
    });

    container.querySelector('#quick-jump-btn')?.addEventListener('click', openQuickJumpModal);
    container.querySelector('#prev-q-btn')?.addEventListener('click', async () => {
      if (currentIdx > 0) {
        if (saveState !== 'saved') await flushSave(q.qid);
        currentIdx -= 1;
        editorTab = 'write';
        draw();
      }
    });
    container.querySelector('#next-q-btn')?.addEventListener('click', async () => {
      if (currentIdx < questions.length - 1) {
        if (saveState !== 'saved') await flushSave(q.qid);
        currentIdx += 1;
        editorTab = 'write';
        draw();
      }
    });
    container.querySelector('#submit-att-btn')?.addEventListener('click', confirmSubmit);

    // MCQ handlers
    container.querySelectorAll('.mcq-option').forEach((btn) => {
      btn.addEventListener('click', () => selectMcqOption(q, btn.dataset.choice));
    });

    // Essay / Lab handlers
    container.querySelector('#ed-tab-write')?.addEventListener('click', () => {
      editorTab = 'write';
      draw();
    });
    container.querySelector('#ed-tab-preview')?.addEventListener('click', () => {
      editorTab = 'preview';
      draw();
    });

    const textarea = container.querySelector('#essay-textarea');
    if (textarea) {
      textarea.addEventListener('input', () => {
        ans.text_answer = textarea.value;
        scheduleAutosave(q.qid);
      });
      container.querySelectorAll('.md-tool-btn').forEach((btn) => {
        btn.addEventListener('click', () => insertMarkdownSnippet(textarea, btn.dataset.tool));
      });
    }

    const handleUpload = async (file) => {
      if (!file) return;
      try {
        showToast('Đang tải ảnh lên...', 'info', 2000);
        const uploaded = await api.uploadAttachment(attempt.id, q.qid, file);
        ans.attachments = [...(ans.attachments || []), uploaded];
        ans.grade_status = 'answered';
        showToast(`Đã đính kèm ${uploaded.filename}.`, 'ok');
        draw();
      } catch (err) {
        showToast(err.message, 'err');
      }
    };

    container.querySelector('#att-camera-input')?.addEventListener('change', (e) => {
      handleUpload(e.target.files?.[0]);
      e.target.value = '';
    });
    container.querySelector('#att-file-input')?.addEventListener('change', (e) => {
      handleUpload(e.target.files?.[0]);
      e.target.value = '';
    });

    container.querySelectorAll('.att-del-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = Number(btn.dataset.attId);
        try {
          await api.deleteAttachment(id);
          ans.attachments = (ans.attachments || []).filter((f) => f.id !== id);
          showToast('Đã xóa ảnh đính kèm.', 'ok');
          draw();
        } catch (err) {
          showToast(err.message, 'err');
        }
      });
    });
  }

  draw();

  return () => {
    window.clearInterval(timerInterval);
    if (saveTimer) window.clearTimeout(saveTimer);
    window.removeEventListener('keydown', onKeyDown);
    setUnsavedChanges(false);
  };
}
