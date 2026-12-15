import { api, resolveRelUrl } from '../api.js';
import { createQuestionCarousel } from '../components/carousel.js';
import { createQuestionOverview } from '../components/qoverview.js';
import { createRefPane } from '../components/refpane.js';
import { enterZen, exitZen, isZen, pinZen, subscribeZen } from '../components/zen.js';
import { mountStemEditor } from '../editor/stem-editor.js';
import { mountCalculator } from '../editor/calc-trigger.js';
import { mountFormulaMenu } from '../editor/formula-menu.js';
import { mountTableKit } from '../editor/table-kit.js';
import { icon } from '../icons.js';
import { escapeHtml, renderSafeMarkdown } from '../md.js';
import { navigate } from '../router.js';
import {
  clearLocalDraft,
  formatScore,
  formatTimer,
  loadLocalDraft,
  saveLocalDraft,
  setUnsavedChanges,
  showToast,
} from '../state.js';
import { exportStaleBoards, mountBoardTab } from '../wb/ui.js';

export function isAnswerDone(ans) {
  if (!ans) return false;
  const hasChoice = Boolean(ans.choice_key && String(ans.choice_key).trim());
  const hasText = Boolean(ans.text_answer && String(ans.text_answer).trim());
  const hasAtt = Array.isArray(ans.attachments) && ans.attachments.length > 0;
  const hasBoard = Boolean(ans.board && Number(ans.board.items_count) > 0);
  return hasChoice || hasText || hasAtt || hasBoard;
}

export function hasAnswerMedia(ans) {
  if (!ans) return false;
  const hasAtt = Array.isArray(ans.attachments) && ans.attachments.length > 0;
  const hasBoard = Boolean(ans.board && Number(ans.board.items_count) > 0);
  return hasAtt || hasBoard;
}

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

  // Pre-fill lab template_md if empty
  questions.forEach((q) => {
    const ans = answerMap.get(q.qid);
    if (q.type === 'lab' && q.template_md && ans && !ans.text_answer) {
      ans.text_answer = q.template_md;
    }
  });

  // Per-question UI sub-tab memory ('text' | 'board' | 'attachments')
  const answerTabByQid = new Map();
  let currentIdx = 0; // 0..questions.length-1 = questions; questions.length = Submit summary tab
  let activeSubCleanup = null;
  let activeStemEditor = null;
  let saveState = 'saved';
  let saveTimer = null;
  let lastSavedAt = null;
  let savingPromise = null;
  const dirtyQids = new Set();
  const answerRevision = new Map();
  let elapsedSec = Number(attempt.elapsed_sec || 0);

  // Build outer shell ONCE (no full-DOM rebuild on answer/question change!)
  const remaining0 = attempt.time_limit_sec ? attempt.time_limit_sec - elapsedSec : null;
  const timerHtml =
    remaining0 !== null
      ? `<span id="attempt-timer-badge" class="timer-badge ${remaining0 < 0 ? 'overtime' : ''}">${icon('clock')} <span class="timer-text">${remaining0 < 0 ? `Quá giờ ${formatTimer(-remaining0)}` : formatTimer(remaining0)}</span></span>`
      : '';

  container.innerHTML = `
    <div class="attempt-shell">
      <div class="attempt-topbar">
        <div class="row-wrap">
          <a class="btn btn-sm btn-ghost" href="#/subjects/${encodeURIComponent(attempt.subject_id)}/${encodeURIComponent(attempt.lesson_code)}">${icon('arrowLeft')} Bài học</a>
          <strong>${escapeHtml(attempt.lesson_key)} · Lượt ${attempt.attempt_no}</strong>
          <span class="chip">${escapeHtml(attempt.mode)}</span>
        </div>
        <div class="row-wrap">
          <button id="attempt-zen-btn" class="btn btn-sm btn-ghost" type="button" aria-pressed="false" title="Chế độ Zen (Alt+Z)">${icon('maximize')} <span>Zen</span></button>
          <button id="attempt-zen-pin-btn" class="btn btn-sm btn-ghost" type="button" aria-pressed="false" title="Ghim thanh trên" hidden>${icon('pin')} <span>Ghim</span></button>
          <span id="attempt-progress-text" class="chip chip-accent">0/${questions.length} câu</span>
          ${timerHtml}
          <span id="save-status-chip" class="chip chip-ok">Đã lưu</span>
        </div>
      </div>

      <div id="attempt-ref-shell"></div>
    </div>
  `;

  const refShell = container.querySelector('#attempt-ref-shell');
  const zenBtn = container.querySelector('#attempt-zen-btn');
  const zenPinBtn = container.querySelector('#attempt-zen-pin-btn');
  zenBtn?.addEventListener('click', () => (isZen() ? exitZen() : enterZen()));
  zenPinBtn?.addEventListener('click', () => pinZen());
  const unsubscribeZen = subscribeZen(({ active, pinned }) => {
    if (zenBtn) {
      zenBtn.setAttribute('aria-pressed', String(active));
      zenBtn.querySelector('span').textContent = active ? 'Thoát Zen' : 'Zen';
    }
    if (zenPinBtn) {
      zenPinBtn.hidden = !active;
      zenPinBtn.setAttribute('aria-pressed', String(pinned));
      zenPinBtn.querySelector('span').textContent = pinned ? 'Bỏ ghim' : 'Ghim';
      zenPinBtn.title = pinned ? 'Bỏ ghim thanh trên' : 'Ghim thanh trên';
    }
  });
  const refPane = createRefPane(refShell, {
    lesson,
    includePromptTab: false,
    defaultCollapsedOnPortrait: true,
    storageKey: 'lms_refpane_v2',
  });

  refPane.mainSlot.innerHTML = `
    <div class="q-rail-mount" id="q-rail-mount"></div>
    <div class="q-panel-wrap" id="q-panel-wrap" role="tabpanel"></div>
  `;

  const railMount = refPane.mainSlot.querySelector('#q-rail-mount');
  const panelEl = refPane.mainSlot.querySelector('#q-panel-wrap');

  function buildRailItems() {
    const qItems = questions.map((q) => {
      const a = answerMap.get(q.qid);
      return {
        id: q.qid,
        label: q.qid,
        answered: isAnswerDone(a),
        hasMedia: q.type !== 'mcq' && hasAnswerMedia(a),
      };
    });
    qItems.push({ id: '__submit__', label: 'Nộp bài', isSubmit: true });
    return qItems;
  }

  function countAnswered() {
    let cnt = 0;
    questions.forEach((q) => {
      if (isAnswerDone(answerMap.get(q.qid))) cnt += 1;
    });
    return cnt;
  }

  let overview = null;

  function refreshHeaderAndRail() {
    const progEl = container.querySelector('#attempt-progress-text');
    if (progEl) progEl.textContent = `${countAnswered()}/${questions.length} câu`;
    carousel.syncStates(buildRailItems());
    overview?.refresh();
  }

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
      el.textContent = lastSavedAt
        ? `Đã lưu ${lastSavedAt.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}`
        : 'Đã lưu';
    }
    setUnsavedChanges(saveState !== 'saved');
  }

  async function flushSave(qid, { keepalive = false } = {}) {
    if (saveTimer) {
      window.clearTimeout(saveTimer);
      saveTimer = null;
    }
    const ans = answerMap.get(qid);
    if (!ans) return;
    if (savingPromise) {
      await savingPromise;
      if (saveState !== 'unsaved') return;
    }
    const revision = answerRevision.get(qid) || 0;
    saveState = 'saving';
    updateSaveBadge();
    try {
      savingPromise = api.saveAnswer(attempt.id, qid, {
        choice_key: ans.choice_key,
        text_answer: ans.text_answer,
        elapsed_sec: elapsedSec,
      }, { keepalive });
      const res = await savingPromise;
      ans.grade_status = res.grade_status;
      if ((answerRevision.get(qid) || 0) === revision) {
        dirtyQids.delete(qid);
        clearLocalDraft(attempt.id, qid);
        lastSavedAt = new Date();
      }
      saveState = dirtyQids.size ? 'unsaved' : 'saved';
      updateSaveBadge();
      refreshHeaderAndRail();
    } catch (err) {
      saveState = 'unsaved';
      updateSaveBadge();
      showToast(err.message, 'err');
    } finally {
      savingPromise = null;
    }
  }

  function scheduleAutosave(qid) {
    const ans = answerMap.get(qid);
    if (ans) saveLocalDraft(attempt.id, qid, { text_answer: ans.text_answer, choice_key: ans.choice_key });
    dirtyQids.add(qid);
    answerRevision.set(qid, (answerRevision.get(qid) || 0) + 1);
    saveState = 'unsaved';
    updateSaveBadge();
    refreshHeaderAndRail();
    if (saveTimer) window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => {
      flushSave(qid);
    }, 1500);
  }

  const timerInterval = window.setInterval(() => {
    elapsedSec += 1;
    const badge = container.querySelector('#attempt-timer-badge');
    if (badge && attempt.time_limit_sec) {
      const remaining = attempt.time_limit_sec - elapsedSec;
      badge.classList.toggle('overtime', remaining < 0);
      const span = badge.querySelector('.timer-text');
      if (span) {
        span.textContent = remaining < 0 ? `Quá giờ ${formatTimer(-remaining)}` : formatTimer(remaining);
      }
    }
  }, 1000);

  async function selectMcqOption(q, key) {
    const ans = answerMap.get(q.qid);
    if (!ans) return;
    ans.choice_key = key;
    ans.grade_status = 'answered';

    // Update MCQ option classes IN PLACE without rebuilding the rail!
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
        refreshHeaderAndRail();
        updateMcqDomInPlace(q, ans);
      } catch (err) {
        saveState = 'unsaved';
        updateSaveBadge();
        showToast(err.message, 'err');
      }
    } else {
      updateMcqDomInPlace(q, ans);
      refreshHeaderAndRail();
      await flushSave(q.qid);
    }
  }

  function updateMcqDomInPlace(q, ans) {
    const showFeedback = attempt.mode === 'practice' && ans.grade_status === 'graded';
    panelEl.querySelectorAll('.mcq-option').forEach((btn) => {
      const optKey = btn.dataset.choice;
      const isSel = ans.choice_key === optKey;
      btn.classList.remove('selected', 'correct', 'wrong');
      if (showFeedback) {
        if (optKey === ans.correct_key) btn.classList.add('correct');
        else if (isSel && optKey !== ans.correct_key) btn.classList.add('wrong');
      } else if (isSel) {
        btn.classList.add('selected');
      }
    });

    const fbSlot = panelEl.querySelector('#mcq-feedback-slot');
    if (fbSlot && showFeedback) {
      fbSlot.innerHTML = `
        <div class="alert ${ans.is_correct ? 'alert-ok' : 'alert-err'} stack-sm" style="margin-top:12px">
          <strong>${ans.is_correct ? 'Chính xác!' : `Chưa đúng. Đáp án đúng: ${escapeHtml(ans.correct_key)}`}</strong>
          <div id="mcq-explanation-box" class="md-body"></div>
        </div>
      `;
      renderSafeMarkdown(fbSlot.querySelector('#mcq-explanation-box'), ans.explanation_md || 'Không có giải thích bổ sung.');
    }
  }

  async function attachImageFile(file, q, ans) {
    if (!file) return;
    const existing = (ans.attachments || []).filter((item) => item.source !== 'board').length;
    if (existing >= 6) {
      showToast('Mỗi câu chỉ đính kèm tối đa 6 ảnh.', 'warn');
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      showToast('Ảnh đính kèm phải nhỏ hơn 8 MB.', 'warn');
      return;
    }
    try {
      showToast('Đang tải ảnh lên...', 'info', 2000);
      const uploaded = await api.uploadAttachment(attempt.id, q.qid, file);
      ans.attachments = [...(ans.attachments || []), { ...uploaded, source: 'upload' }];
      ans.grade_status = 'answered';
      showToast(`Đã đính kèm ${uploaded.filename}.`, 'ok');
      refreshHeaderAndRail();
      const attachmentsTab = panelEl.querySelector('.seg-tab-btn[data-sub="attachments"]');
      if (attachmentsTab) attachmentsTab.innerHTML = `${icon('image')} Ảnh đính kèm (${ans.attachments.filter((item) => item.source !== 'board').length})`;
      if (answerTabByQid.get(q.qid) === 'attachments') {
        const slot = panelEl.querySelector('#constructed-sub-slot');
        if (slot) renderConstructedSubTab(slot, q, ans);
      }
    } catch (err) {
      showToast(err.message, 'err');
    }
  }

  async function doSubmit(progressEl) {
    if (currentIdx < questions.length && saveState !== 'saved') {
      await flushSave(questions[currentIdx].qid);
    }

    // Export any stale writeboards before submitting
    try {
      const answersArr = questions.map((q) => answerMap.get(q.qid)).filter(Boolean);
      await exportStaleBoards(attempt.id, answersArr, (done, total, qid) => {
        if (progressEl) {
          progressEl.textContent = `Đang xuất ảnh bảng viết ${done}/${total} (${qid})...`;
        }
      });
    } catch (err) {
      showToast(`Cảnh báo xuất ảnh bảng viết: ${err.message}`, 'warn');
    }

    try {
      if (progressEl) progressEl.textContent = 'Đang nộp bài...';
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
      if (progressEl) progressEl.textContent = '';
      showToast(err.message, 'err');
    }
  }

  function openConfirmSubmitModal(progressEl) {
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
      close();
      await doSubmit(progressEl);
    });
  }

  function renderSubmitSummaryPanel(direction) {
    const done = countAnswered();
    const missing = questions
      .map((q, idx) => ({ q, idx }))
      .filter(({ q }) => !isAnswerDone(answerMap.get(q.qid)));

    panelEl.classList.remove('q-panel-slide-next', 'q-panel-slide-prev');
    void panelEl.offsetWidth;
    if (direction > 0) panelEl.classList.add('q-panel-slide-next');
    else if (direction < 0) panelEl.classList.add('q-panel-slide-prev');

    panelEl.innerHTML = `
      <article class="card stack">
        <div class="row-between">
          <h2 class="section-title" style="margin:0">Tổng kết trước khi nộp bài</h2>
          <span class="chip ${missing.length === 0 ? 'chip-ok' : 'chip-warn'}">${done}/${questions.length} câu đã làm</span>
        </div>

        ${
          missing.length > 0
            ? `<div class="alert alert-warn stack-sm">
                <div><strong>Còn ${missing.length} câu chưa làm</strong> (chạm để nhảy tới):</div>
                <div class="row-wrap">
                  ${missing
                    .map(
                      ({ q, idx }) =>
                        `<button class="btn btn-sm jump-missing-btn" data-idx="${idx}" type="button">${escapeHtml(q.qid)}</button>`
                    )
                    .join('')}
                </div>
              </div>`
            : `<div class="alert alert-ok">Tất cả ${questions.length} câu hỏi đều đã có bài làm.</div>`
        }

        <div id="submit-progress-text" class="small muted"></div>

        <div>
          <button id="summary-submit-btn" class="btn btn-primary btn-block" type="button">
            ${icon('check')} Nộp bài ngay
          </button>
        </div>
      </article>
    `;

    panelEl.querySelectorAll('.jump-missing-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        carousel.goTo(Number(btn.dataset.idx), true);
      });
    });

    const progText = panelEl.querySelector('#submit-progress-text');
    panelEl.querySelector('#summary-submit-btn')?.addEventListener('click', () => {
      openConfirmSubmitModal(progText);
    });
  }

  function renderConstructedSubTab(subSlot, q, ans) {
    if (activeSubCleanup) {
      activeSubCleanup();
      activeSubCleanup = null;
    }
    const activeSub = answerTabByQid.get(q.qid) || 'text';
    panelEl.querySelectorAll('.seg-tab-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.sub === activeSub);
    });

    if (activeSub === 'text') {
      subSlot.innerHTML = '<div class="stem-editor-mount"></div>';
      activeStemEditor = mountStemEditor(subSlot.querySelector('.stem-editor-mount'), {
        value: ans.text_answer || '',
        onChange(text) { ans.text_answer = text; scheduleAutosave(q.qid); },
        onSave() { void flushSave(q.qid); },
        onAttachImage(file) { return attachImageFile(file, q, ans); },
        onToast(message, level) { showToast(message, level); },
      });
      const formulaMenu = mountFormulaMenu(activeStemEditor);
      const tableKit = mountTableKit(activeStemEditor);
      const calculator = mountCalculator(activeStemEditor, (message, level) => showToast(message, level));
      activeSubCleanup = () => { tableKit.destroy(); formulaMenu.destroy(); calculator.destroy(); activeStemEditor?.destroy(); activeStemEditor = null; };
      return;
    }

    if (activeSub === 'board') {
      const board = mountBoardTab(subSlot, {
        attemptId: attempt.id,
        qid: q.qid,
        question: q,
        lesson,
        answer: ans,
        refPaneFactory: createRefPane,
        onChange: (boardMeta, newBoardAttachments) => {
          ans.board = boardMeta;
          if (Array.isArray(newBoardAttachments)) {
            const nonBoard = (ans.attachments || []).filter((f) => f.source !== 'board');
            ans.attachments = [...newBoardAttachments, ...nonBoard];
          }
          refreshHeaderAndRail();
        },
      });
      activeSubCleanup = () => board?.destroy?.();
      return;
    }

    // Attachments sub-tab (manual camera / file uploads)
    const uploadAtts = (ans.attachments || []).filter((f) => f.source !== 'board');
    subSlot.innerHTML = `
      <div class="card stack-sm" style="padding:12px;background:var(--bg)">
        <div class="row-between">
          <strong>Ảnh chụp / tải lên (${uploadAtts.length}/6)</strong>
          <span class="small muted">PNG / JPG / WebP · tối đa 8 MB</span>
        </div>
        <div class="row-wrap">
          <label class="btn btn-sm" style="cursor:pointer">
            ${icon('camera')} Chụp ảnh
            <input id="att-camera-input" type="file" accept="image/*" capture="environment" hidden ${uploadAtts.length >= 6 ? 'disabled' : ''} />
          </label>
          <label class="btn btn-sm" style="cursor:pointer">
            ${icon('image')} Chọn ảnh từ máy
            <input id="att-file-input" type="file" accept="image/png,image/jpeg,image/webp" hidden ${uploadAtts.length >= 6 ? 'disabled' : ''} />
          </label>
        </div>
        ${
          uploadAtts.length > 0
            ? `<div class="att-grid">
                ${uploadAtts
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
    `;

    const handleUpload = (file) => attachImageFile(file, q, ans);

    subSlot.querySelector('#att-camera-input')?.addEventListener('change', (e) => {
      handleUpload(e.target.files?.[0]);
      e.target.value = '';
    });
    subSlot.querySelector('#att-file-input')?.addEventListener('change', (e) => {
      handleUpload(e.target.files?.[0]);
      e.target.value = '';
    });
    subSlot.querySelectorAll('.att-del-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = Number(btn.dataset.attId);
        try {
          await api.deleteAttachment(id);
          ans.attachments = (ans.attachments || []).filter((f) => f.id !== id);
          showToast('Đã xóa ảnh đính kèm.', 'ok');
          refreshHeaderAndRail();
          renderConstructedSubTab(subSlot, q, ans);
        } catch (err) {
          showToast(err.message, 'err');
        }
      });
    });
  }

  function renderQuestionPanel(idx, direction = 0) {
    if (activeSubCleanup) {
      activeSubCleanup();
      activeSubCleanup = null;
    }
    if (idx >= questions.length) {
      renderSubmitSummaryPanel(direction);
      return;
    }

    const q = questions[idx];
    if (!q) {
      panelEl.innerHTML = `<div class="card empty-state">Bài học này chưa có câu hỏi nào.</div>`;
      return;
    }

    const ans = answerMap.get(q.qid) || { qid: q.qid, text_answer: '', choice_key: null, attachments: [], board: null };

    panelEl.classList.remove('q-panel-slide-next', 'q-panel-slide-prev');
    void panelEl.offsetWidth;
    if (direction > 0) panelEl.classList.add('q-panel-slide-next');
    else if (direction < 0) panelEl.classList.add('q-panel-slide-prev');

    if (q.type === 'mcq') {
      panelEl.innerHTML = `
        <article class="card stack-sm">
          <div class="row-between">
            <div class="row-wrap">
              <span class="chip chip-accent">${escapeHtml(q.qid)}</span>
              <span class="chip">Trắc nghiệm</span>
            </div>
            <span class="small muted"><strong>${formatScore(q.points)}</strong> điểm</span>
          </div>
          <div id="question-prompt-box" class="md-body" style="margin-top:4px"></div>
          ${
            q.background_asset_url
              ? `<div><img src="${escapeHtml(resolveRelUrl(q.background_asset_url))}" alt="${escapeHtml(q.background_asset || '')}" style="border-radius:8px;border:1px solid var(--border)" /></div>`
              : ''
          }
          <div class="mcq-options" role="radiogroup" aria-label="Chọn đáp án">
            ${(q.options || [])
              .map(
                (opt) => `
                <button class="mcq-option" data-choice="${escapeHtml(opt.key)}" type="button">
                  <span class="mcq-key">${escapeHtml(opt.key)}</span>
                  <span class="md-body mcq-opt-text" data-opt-key="${escapeHtml(opt.key)}" style="flex:1"></span>
                </button>
              `
              )
              .join('')}
          </div>
          <div class="small muted" style="margin-top:6px">Mẹo: nhấn phím 1-4 hoặc A-D để chọn nhanh, mũi tên trái/phải để chuyển câu.</div>
          <div id="mcq-feedback-slot"></div>
        </article>
      `;

      renderSafeMarkdown(panelEl.querySelector('#question-prompt-box'), q.prompt_md || '');
      (q.options || []).forEach((opt) => {
        const el = panelEl.querySelector(`.mcq-opt-text[data-opt-key="${CSS.escape(opt.key)}"]`);
        if (el) renderSafeMarkdown(el, opt.text || '');
      });
      updateMcqDomInPlace(q, ans);

      panelEl.querySelectorAll('.mcq-option').forEach((btn) => {
        btn.addEventListener('click', () => selectMcqOption(q, btn.dataset.choice));
      });
    } else {
      const uploadCount = (ans.attachments || []).filter((f) => f.source !== 'board').length;
      const boardBadge = ans.board && ans.board.items_count > 0 ? ` (${ans.board.pages} tr.)` : '';

      panelEl.innerHTML = `
        <article class="card stack-sm">
          <div class="row-between">
            <div class="row-wrap">
              <span class="chip chip-accent">${escapeHtml(q.qid)}</span>
              <span class="chip">${q.type === 'lab' ? 'Thực hành / Lab' : 'Tự luận'}</span>
            </div>
            <span class="small muted"><strong>${formatScore(q.points)}</strong> điểm</span>
          </div>
          <div id="question-prompt-box" class="md-body" style="margin-top:4px"></div>
          ${
            q.background_asset_url
              ? `<div><img src="${escapeHtml(resolveRelUrl(q.background_asset_url))}" alt="${escapeHtml(q.background_asset || '')}" style="border-radius:8px;border:1px solid var(--border)" /></div>`
              : ''
          }
          <div class="seg-tabs" role="tablist" aria-label="Chế độ trả lời">
            <button class="seg-tab-btn" data-sub="text" type="button">${icon('edit')} Soạn thảo</button>
            <button class="seg-tab-btn" data-sub="board" type="button">${icon('pen')} Bảng viết${escapeHtml(boardBadge)}</button>
            <button class="seg-tab-btn" data-sub="attachments" type="button">${icon('image')} Ảnh đính kèm (${uploadCount})</button>
          </div>
          <div id="constructed-sub-slot" class="stack-sm"></div>
        </article>
      `;

      renderSafeMarkdown(panelEl.querySelector('#question-prompt-box'), q.prompt_md || '');
      const subSlot = panelEl.querySelector('#constructed-sub-slot');

      panelEl.querySelectorAll('.seg-tab-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          answerTabByQid.set(q.qid, btn.dataset.sub);
          renderConstructedSubTab(subSlot, q, ans);
        });
      });

      renderConstructedSubTab(subSlot, q, ans);
    }
  }

  const carousel = createQuestionCarousel(railMount, {
    items: buildRailItems(),
    initialIndex: 0,
    overviewButton: {
      title: 'Tất cả câu hỏi (Alt+Q)',
      onClick: () => overview?.toggle(),
    },
    onSelect: async (nextIdx, prevIdx) => {
      if (prevIdx < questions.length && saveState !== 'saved') {
        await flushSave(questions[prevIdx].qid);
      }
      currentIdx = nextIdx;
      renderQuestionPanel(currentIdx, nextIdx - prevIdx);
      overview?.refresh();
    },
  });

  overview = createQuestionOverview({
    anchorEl: carousel.getOverviewButton(),
    railEl: carousel.getRailEl(),
    getModel: () => ({
      questions,
      answerMap,
      currentIdx,
      mode: attempt.mode,
      isAnswerDone,
    }),
    onSelect: (idx) => {
      carousel.goTo(idx, true);
      window.requestAnimationFrame(() => {
        const ta = panelEl.querySelector('#essay-textarea');
        if (ta) ta.focus();
        else carousel.focusActiveItem?.();
      });
    },
    onSubmitJump: () => {
      carousel.goTo(questions.length, true);
      window.requestAnimationFrame(() => {
        panelEl.querySelector('#summary-submit-btn')?.focus();
      });
    },
  });

  function onMcqKeyDown(e) {
    const tag = (e.target?.tagName || '').toLowerCase();
    if (tag === 'textarea' || tag === 'input' || tag === 'select' || e.target?.isContentEditable) return;
    if (document.querySelector('.wb-overlay, .modal-backdrop, .ui3-popover-open')) return;
    if (currentIdx >= questions.length) return;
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

  window.addEventListener('keydown', onMcqKeyDown);

  async function flushDirtyAnswers(keepalive = false) {
    for (const qid of [...dirtyQids]) await flushSave(qid, { keepalive });
  }
  function onVisibilityChange() {
    if (document.visibilityState === 'hidden' && dirtyQids.size) void flushDirtyAnswers(true);
  }
  function onPageHide() {
    if (dirtyQids.size) void flushDirtyAnswers(true);
  }
  function onOnline() {
    if (dirtyQids.size) void flushDirtyAnswers();
  }
  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('pagehide', onPageHide);
  window.addEventListener('online', onOnline);
  const saveRetryInterval = window.setInterval(() => {
    if (saveState === 'unsaved' && dirtyQids.size) void flushDirtyAnswers();
  }, 20000);

  refreshHeaderAndRail();
  updateSaveBadge();
  renderQuestionPanel(0, 0);

  return () => {
    window.clearInterval(timerInterval);
    window.clearInterval(saveRetryInterval);
    if (saveTimer) window.clearTimeout(saveTimer);
    window.removeEventListener('keydown', onMcqKeyDown);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('pagehide', onPageHide);
    window.removeEventListener('online', onOnline);
    if (activeSubCleanup) activeSubCleanup();
    unsubscribeZen();
    if (isZen()) exitZen();
    overview?.destroy();
    carousel.destroy();
    refPane.destroy();
    setUnsavedChanges(false);
  };
}
