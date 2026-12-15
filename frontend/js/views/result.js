import { api, resolveRelUrl } from '../api.js';
import { icon } from '../icons.js';
import { escapeHtml, renderSafeMarkdown } from '../md.js';
import { navigate } from '../router.js';
import { formatDateTime, formatScore, showToast } from '../state.js';

function renderBigScoreRing(score, maxScore) {
  const pct = maxScore > 0 ? Math.max(0, Math.min(100, (score / maxScore) * 100)) : 0;
  const r = 42;
  const c = 2 * Math.PI * r;
  const offset = c - (pct / 100) * c;
  const stroke = pct >= 80 ? 'var(--success)' : pct >= 50 ? 'var(--accent)' : 'var(--warning)';
  return `
    <svg width="108" height="108" viewBox="0 0 108 108" aria-label="Điểm ${Math.round(pct)}%">
      <circle cx="54" cy="54" r="${r}" fill="none" stroke="var(--surface-2)" stroke-width="9"/>
      <circle cx="54" cy="54" r="${r}" fill="none" stroke="${stroke}" stroke-width="9"
        stroke-linecap="round" stroke-dasharray="${c.toFixed(1)}" stroke-dashoffset="${offset.toFixed(1)}"
        transform="rotate(-90 54 54)"/>
      <text x="54" y="51" text-anchor="middle" font-size="18" font-weight="700" fill="var(--text)">${Math.round(pct)}%</text>
      <text x="54" y="68" text-anchor="middle" font-size="11" fill="var(--text-muted)">${escapeHtml(formatScore(score, maxScore))}</text>
    </svg>
  `;
}

export async function renderResult(container, { attemptId }) {
  container.innerHTML = `<div class="loading-screen">Đang tải bảng kết quả...</div>`;

  let attempt;
  let lesson;
  let history = null;
  try {
    attempt = await api.getAttempt(attemptId);
    [lesson, history] = await Promise.all([
      api.lessonDetail(attempt.subject_id, attempt.lesson_code),
      api.lessonHistory(attempt.subject_id, attempt.lesson_code).catch(() => null),
    ]);
  } catch (err) {
    container.innerHTML = `
      <div class="alert alert-err stack">
        <div>${escapeHtml(err.message)}</div>
        <div class="row">
          <button class="btn" id="retry-res-btn" type="button">Thử lại</button>
          <a class="btn btn-ghost" href="#/">Về trang chủ</a>
        </div>
      </div>
    `;
    container.querySelector('#retry-res-btn')?.addEventListener('click', () => renderResult(container, { attemptId }));
    return;
  }

  const promptByQid = new Map((lesson.questions || []).map((q) => [q.qid, q]));
  const prevGraded = (history?.attempts || []).find(
    (a) => a.status === 'graded' && a.attempt_no < attempt.attempt_no
  );
  const bestScore = history?.progress?.best_score;

  const totalScore = Number(attempt.total_score ?? 0);
  const maxScore = Number(attempt.max_score ?? 0);

  let compareText = 'Đây là lượt hoàn thành đầu tiên của bài học này.';
  if (prevGraded && prevGraded.total_score !== null) {
    const diff = totalScore - Number(prevGraded.total_score);
    const sign = diff > 0 ? '+' : '';
    compareText = `So với lượt #${prevGraded.attempt_no} (${formatScore(prevGraded.total_score, prevGraded.max_score)}): ${sign}${diff.toFixed(2).replace(/\.?0+$/, '')} điểm.`;
  }

  container.innerHTML = `
    <div class="stack">
      <nav class="breadcrumb">
        <a href="#/">Trang chủ</a>
        <span>/</span>
        <a href="#/subjects/${encodeURIComponent(attempt.subject_id)}">${escapeHtml(attempt.subject_id)}</a>
        <span>/</span>
        <a href="#/subjects/${encodeURIComponent(attempt.subject_id)}/${encodeURIComponent(attempt.lesson_code)}">${escapeHtml(attempt.lesson_code)}</a>
        <span>/</span>
        <span>Kết quả lượt ${attempt.attempt_no}</span>
      </nav>

      <section class="card row-wrap" style="gap:18px;align-items:center">
        ${renderBigScoreRing(totalScore, maxScore)}
        <div class="stack-sm" style="flex:1;min-width:220px">
          <div class="row-wrap">
            <span class="chip chip-ok">Đã chấm hoàn tất</span>
            <span class="chip">${escapeHtml(attempt.mode)}</span>
            <span class="small muted">Lượt #${attempt.attempt_no} · ${formatDateTime(attempt.graded_at)}</span>
          </div>
          <h1 class="page-title">${escapeHtml(attempt.lesson_title)}</h1>
          <div class="small muted">${escapeHtml(compareText)}</div>
          ${
            bestScore !== null && bestScore !== undefined
              ? `<div class="small">Điểm cao nhất của bài: <strong>${formatScore(bestScore, maxScore)}</strong></div>`
              : ''
          }
        </div>
      </section>

      <div class="row-wrap">
        <button id="retake-btn" class="btn btn-primary" type="button">${icon('play')} Làm lại bài</button>
        <a class="btn" href="#/attempts/${attempt.id}/review">${icon('sync')} Dán lại kết quả chấm</a>
        <a class="btn btn-ghost" href="#/subjects/${encodeURIComponent(attempt.subject_id)}">${icon('arrowLeft')} Về danh sách bài</a>
      </div>

      <div class="stack-sm">
        ${(attempt.answers || [])
          .map((a, idx) => {
            const scoreCls =
              a.score !== null && a.max_score > 0
                ? a.score >= a.max_score
                  ? 'chip-ok'
                  : a.score > 0
                  ? 'chip-warn'
                  : 'chip-err'
                : '';
            const typeLabel = a.type === 'mcq' ? 'Trắc nghiệm' : a.type === 'lab' ? 'Thực hành' : 'Tự luận';
            return `
              <details class="q-accordion" ${idx === 0 ? 'open' : ''}>
                <summary>
                  <div class="row-wrap">
                    <span class="chip chip-accent">${escapeHtml(a.qid)}</span>
                    <span>${typeLabel}</span>
                  </div>
                  <span class="chip ${scoreCls}">${formatScore(a.score, a.max_score)} điểm</span>
                </summary>
                <div class="q-accordion-body stack-sm" style="padding-top:12px">
                  <div>
                    <div class="small muted">Đề bài</div>
                    <div class="md-body res-prompt" data-qid="${escapeHtml(a.qid)}"></div>
                  </div>

                  ${
                    a.type === 'mcq'
                      ? `
                        <div class="row-wrap">
                          <span class="chip ${a.is_correct ? 'chip-ok' : 'chip-err'}">
                            Bạn chọn: ${escapeHtml(a.choice_key || '(bỏ trống)')} · Đáp án đúng: ${escapeHtml(a.correct_key || '—')}
                          </span>
                        </div>
                        <div class="alert ${a.is_correct ? 'alert-ok' : 'alert-warn'}">
                          <strong>Giải thích:</strong>
                          <div class="md-body res-exp" data-qid="${escapeHtml(a.qid)}"></div>
                        </div>
                      `
                      : `
                        <div>
                          <div class="small muted">Bài làm đã nộp</div>
                          <div class="card md-body res-ans" data-qid="${escapeHtml(a.qid)}" style="background:var(--bg);padding:12px"></div>
                        </div>
                        ${
                          a.attachments && a.attachments.length
                            ? `<div class="att-grid">
                                ${a.attachments
                                  .map((f) => {
                                    const isBoard = f.source === 'board';
                                    const badge = isBoard
                                      ? `<span class="chip chip-accent">Bảng viết${f.page_no ? ` · Trang ${f.page_no}` : ''}</span>`
                                      : '';
                                    return `
                                    <a class="att-thumb" href="${escapeHtml(resolveRelUrl(f.url))}" target="_blank" rel="noopener">
                                      <img src="${escapeHtml(resolveRelUrl(f.url))}" alt="${escapeHtml(f.filename)}" />
                                      <div class="att-thumb-foot">
                                        ${badge}
                                        <span class="mono" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(f.filename)}</span>
                                      </div>
                                    </a>
                                  `;
                                  })
                                  .join('')}
                              </div>`
                            : ''
                        }
                        ${
                          a.ocr_transcript
                            ? `<div>
                                <div class="small muted">Chép lại bài viết tay (ocr_transcript)</div>
                                <div class="card small" style="background:var(--bg);padding:10px;white-space:pre-wrap">${escapeHtml(a.ocr_transcript)}</div>
                              </div>`
                            : ''
                        }
                        ${
                          a.criteria && a.criteria.length
                            ? `<div class="table-wrap">
                                <table class="data-table">
                                  <thead>
                                    <tr>
                                      <th>Tiêu chí</th>
                                      <th>Điểm</th>
                                      <th>Nhận xét</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    ${a.criteria
                                      .map(
                                        (c) => `
                                        <tr>
                                          <td>${escapeHtml(c.criterion)}</td>
                                          <td style="white-space:nowrap"><strong>${formatScore(c.score, c.max_score)}</strong></td>
                                          <td class="small">${escapeHtml(c.comment || '')}</td>
                                        </tr>
                                      `
                                      )
                                      .join('')}
                                  </tbody>
                                </table>
                              </div>`
                            : ''
                        }
                        ${
                          a.overall_feedback
                            ? `<div class="alert">
                                <strong>Nhận xét tổng quát:</strong>
                                <div class="md-body res-fb" data-qid="${escapeHtml(a.qid)}"></div>
                              </div>`
                            : ''
                        }
                        ${
                          a.next_hint
                            ? `<div class="alert alert-ok">
                                <strong>Gợi ý cải thiện (next_hint):</strong>
                                <div class="md-body res-hint" data-qid="${escapeHtml(a.qid)}"></div>
                              </div>`
                            : ''
                        }
                      `
                  }
                </div>
              </details>
            `;
          })
          .join('')}
      </div>
    </div>
  `;

  (attempt.answers || []).forEach((a) => {
    const q = promptByQid.get(a.qid);
    const pEl = container.querySelector(`.res-prompt[data-qid="${CSS.escape(a.qid)}"]`);
    if (pEl && q) renderSafeMarkdown(pEl, q.prompt_md || '');

    if (a.type === 'mcq') {
      const eEl = container.querySelector(`.res-exp[data-qid="${CSS.escape(a.qid)}"]`);
      if (eEl) renderSafeMarkdown(eEl, a.explanation_md || 'Không có giải thích.');
    } else {
      const aEl = container.querySelector(`.res-ans[data-qid="${CSS.escape(a.qid)}"]`);
      if (aEl) renderSafeMarkdown(aEl, a.text_answer || '_Không có bài làm văn bản._');
      const fEl = container.querySelector(`.res-fb[data-qid="${CSS.escape(a.qid)}"]`);
      if (fEl) renderSafeMarkdown(fEl, a.overall_feedback || '');
      const hEl = container.querySelector(`.res-hint[data-qid="${CSS.escape(a.qid)}"]`);
      if (hEl) renderSafeMarkdown(hEl, a.next_hint || '');
    }
  });

  container.querySelector('#retake-btn')?.addEventListener('click', async (e) => {
    e.currentTarget.disabled = true;
    try {
      const created = await api.createAttempt({
        lesson_key: attempt.lesson_key,
        mode: attempt.mode || 'practice',
        force_new: true,
      });
      navigate(`/attempts/${created.id}`);
    } catch (err) {
      showToast(err.message, 'err');
      e.currentTarget.disabled = false;
    }
  });
}
