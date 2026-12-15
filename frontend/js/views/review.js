import { api, resolveRelUrl } from '../api.js';
import { icon } from '../icons.js';
import { escapeHtml } from '../md.js';
import { navigate } from '../router.js';
import { formatScore, showToast } from '../state.js';

async function copyText(text, successMsg) {
  try {
    await navigator.clipboard.writeText(text);
    showToast(successMsg, 'ok');
  } catch (_err) {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    showToast(successMsg, 'ok');
  }
}

function downloadTextFile(filename, content) {
  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function renderReview(container, { attemptId }) {
  container.innerHTML = `<div class="loading-screen">Đang tải thông tin gói chấm bài...</div>`;

  let attempt;
  let pkg;
  try {
    [attempt, pkg] = await Promise.all([api.getAttempt(attemptId), api.getPackage(attemptId)]);
  } catch (err) {
    container.innerHTML = `
      <div class="alert alert-err stack">
        <div>${escapeHtml(err.message)}</div>
        <div class="row">
          <button class="btn" id="retry-rev-load" type="button">Thử lại</button>
          <a class="btn btn-ghost" href="#/">Về trang chủ</a>
        </div>
      </div>
    `;
    container.querySelector('#retry-rev-load')?.addEventListener('click', () => renderReview(container, { attemptId }));
    return;
  }

  let inputMode = 'json'; // 'json' | 'manual'
  let inlineError = '';
  let rejectedItems = [];
  let pastedText = '';

  function draw() {
    const mcqAnswers = (attempt.answers || []).filter((a) => a.type === 'mcq');
    const essayAnswers = (attempt.answers || []).filter((a) => a.type !== 'mcq');
    const mcqScore = mcqAnswers.reduce((acc, a) => acc + Number(a.score || 0), 0);
    const mcqMax = mcqAnswers.reduce((acc, a) => acc + Number(a.max_score || a.points || 0), 0);
    const exportInfo = attempt.latest_export;
    const exportFailed = exportInfo && exportInfo.status === 'failed';
    const attachments = pkg.attachments || [];

    const errorHtml = inlineError
      ? `<div class="alert alert-err">${escapeHtml(inlineError)}</div>`
      : '';
    const rejectedHtml =
      rejectedItems.length > 0
        ? `<div class="alert alert-warn stack-sm">
            <strong>Các câu bị từ chối (các câu hợp lệ khác vẫn đã được lưu):</strong>
            ${rejectedItems
              .map((r) => `<div class="small">${escapeHtml(r.question_id || '(thiếu ID)')}: ${escapeHtml(r.reason)}</div>`)
              .join('')}
          </div>`
        : '';

    const step2Body =
      inputMode === 'json'
        ? `
          <textarea id="review-json-input" class="textarea" placeholder="Dán toàn bộ câu trả lời (chứa khối \`\`\`json ... \`\`\`) của Gemini vào đây...">${escapeHtml(pastedText)}</textarea>
          ${errorHtml}
          ${rejectedHtml}
          <div class="row-between">
            <button id="save-json-review-btn" class="btn btn-primary" type="button">${icon('check')} Lưu kết quả</button>
            <button id="toggle-manual-btn" class="btn btn-ghost small" type="button">Gemini không trả JSON? Chuyển sang nhập tay</button>
          </div>
        `
        : `
          <div class="alert small">Chế độ dự phòng: dán nhận xét văn bản từ Gemini và nhập điểm từng câu (server tự kẹp trong phạm vi điểm tối đa).</div>
          <textarea id="manual-feedback-input" class="textarea" style="min-height:110px" placeholder="Dán nhận xét văn bản từ Gemini (tùy chọn)...">${escapeHtml(pastedText)}</textarea>
          <div class="stack-sm">
            ${essayAnswers
              .map(
                (a) => `
                <div class="card stack-sm" style="padding:12px">
                  <div class="row-between">
                    <strong>Câu ${escapeHtml(a.qid)} (${a.type === 'lab' ? 'Thực hành' : 'Tự luận'})</strong>
                    <span class="small muted">Tối đa ${formatScore(a.points)} điểm</span>
                  </div>
                  <div class="row-wrap">
                    <div style="width:140px">
                      <input class="input manual-score-input" data-qid="${escapeHtml(a.qid)}" type="number" step="0.25" min="0" max="${a.points}" value="${a.score ?? ''}" placeholder="Điểm" />
                    </div>
                    <div style="flex:1;min-width:200px">
                      <input class="input manual-fb-input" data-qid="${escapeHtml(a.qid)}" type="text" value="${escapeHtml(a.overall_feedback || '')}" placeholder="Nhận xét riêng cho câu ${escapeHtml(a.qid)}..." />
                    </div>
                  </div>
                </div>
              `
              )
              .join('')}
          </div>
          ${errorHtml}
          <div class="row-between">
            <button id="save-manual-review-btn" class="btn btn-primary" type="button">${icon('check')} Lưu điểm nhập tay</button>
            <button id="toggle-json-btn" class="btn btn-ghost small" type="button">Quay lại dán JSON</button>
          </div>
        `;

    container.innerHTML = `
      <div class="stack">
        <nav class="breadcrumb">
          <a href="#/">Trang chủ</a>
          <span>/</span>
          <a href="#/subjects/${encodeURIComponent(attempt.subject_id)}">${escapeHtml(attempt.subject_id)}</a>
          <span>/</span>
          <a href="#/subjects/${encodeURIComponent(attempt.subject_id)}/${encodeURIComponent(attempt.lesson_code)}">${escapeHtml(attempt.lesson_code)}</a>
          <span>/</span>
          <span>Chờ chấm lượt ${attempt.attempt_no}</span>
        </nav>

        <div class="page-header">
          <div>
            <h1 class="page-title">Chờ chấm bài tự luận với Gemini</h1>
            <p class="page-subtitle">${escapeHtml(attempt.lesson_title)} · Lượt ${attempt.attempt_no}</p>
          </div>
          ${
            attempt.status === 'graded'
              ? `<a class="btn btn-success" href="#/attempts/${attempt.id}/result">Xem bảng điểm tổng</a>`
              : ''
          }
        </div>

        ${
          mcqAnswers.length > 0
            ? `<section class="card row-between">
                <div>
                  <strong>Điểm trắc nghiệm (đã chấm tự động)</strong>
                  <div class="small muted">${mcqAnswers.filter((a) => a.is_correct).length}/${mcqAnswers.length} câu đúng</div>
                </div>
                <span class="chip chip-ok" style="font-size:1rem;padding:6px 14px">${formatScore(mcqScore, mcqMax)} điểm</span>
              </section>`
            : ''
        }

        <section class="card stack">
          <h2 class="section-title" style="margin:0">Bước 1: Gửi gói bài nộp cho Gemini chấm</h2>

          ${
            exportFailed
              ? `<div class="alert alert-err stack-sm">
                  <div><strong>Xuất tệp lên Drive thất bại:</strong> ${escapeHtml(exportInfo.error || 'Không ghi được vào /app/drive_data.')}</div>
                  <div>Lượt nộp của bạn vẫn đã lưu an toàn trong SQLite. Bạn có thể bấm "Thử xuất lại" hoặc tải gói bài nộp trực tiếp bằng nút bên dưới.</div>
                  <div><button id="retry-export-btn" class="btn btn-primary btn-sm" type="button">${icon('sync')} Thử xuất lại</button></div>
                </div>`
              : `<div class="alert alert-ok small">
                  Đã xuất tệp gói chấm: <span class="mono">${escapeHtml(pkg.rel_path)}</span>
                </div>`
          }

          <div class="small muted stack-sm">
            <div>1. Nhấn <strong>Mở Gemini</strong> -> bấm nút <strong>+</strong> -> chọn <strong>Google Drive</strong>.</div>
            <div>2. Chọn tệp <span class="mono">${escapeHtml(pkg.filename)}</span> trong thư mục <span class="mono">lms-data/submissions/${escapeHtml(attempt.subject_id)}/</span>.</div>
            <div>3. Nhấn <strong>Sao chép lời nhắc</strong> rồi dán vào khung chat Gemini để nhận khối JSON kết quả.</div>
          </div>

          ${
            attachments.length > 0
              ? `<div class="alert alert-warn small stack-sm">
                  <div>
                    <strong>Có ${attachments.length} ảnh bài làm đính kèm (${attachments.map((f) => escapeHtml(f.filename)).join(', ')}):</strong>
                    Hãy đính kèm trực tiếp các ảnh này vào cuộc trò chuyện Gemini cùng tệp gói chấm (theo phương án TC-17).
                  </div>
                  <div class="att-grid">
                    ${attachments
                      .map((f) => {
                        const isBoard = f.source === 'board';
                        const badge = isBoard
                          ? `Bảng viết${f.page_no ? ` · Trang ${f.page_no}` : ''}`
                          : 'Ảnh chụp';
                        const imgUrl = f.url ? resolveRelUrl(f.url) : '';
                        return imgUrl
                          ? `<a class="att-thumb" href="${escapeHtml(imgUrl)}" target="_blank" rel="noopener">
                              <img src="${escapeHtml(imgUrl)}" alt="${escapeHtml(f.filename)}" />
                              <div class="att-thumb-foot">
                                <span class="chip ${isBoard ? 'chip-accent' : ''}">${escapeHtml(badge)}</span>
                                <span class="mono" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(f.filename)}</span>
                              </div>
                            </a>`
                          : '';
                      })
                      .join('')}
                  </div>
                </div>`
              : ''
          }

          <div class="row-wrap">
            <button id="copy-prompt-btn" class="btn btn-primary" type="button">${icon('copy')} Sao chép lời nhắc</button>
            <button id="download-pkg-btn" class="btn" type="button">${icon('download')} Tải gói bài nộp</button>
            <button id="copy-path-btn" class="btn" type="button">${icon('copy')} Sao chép đường dẫn</button>
            <a class="btn" href="https://gemini.google.com" target="_blank" rel="noopener">${icon('external')} Mở Gemini</a>
          </div>
        </section>

        <section class="card stack">
          <div class="row-between">
            <h2 class="section-title" style="margin:0">Bước 2: Dán kết quả chấm từ Gemini</h2>
            <span class="chip">${essayAnswers.filter((a) => a.grade_status === 'graded').length}/${essayAnswers.length} câu đã chấm</span>
          </div>
          ${step2Body}
        </section>
      </div>
    `;

    container.querySelector('#copy-prompt-btn')?.addEventListener('click', () => {
      copyText(pkg.prompt_text, 'Đã sao chép lời nhắc cho Gemini.');
    });
    container.querySelector('#copy-path-btn')?.addEventListener('click', () => {
      copyText(pkg.rel_path, 'Đã sao chép đường dẫn tệp xuất.');
    });
    container.querySelector('#download-pkg-btn')?.addEventListener('click', () => {
      downloadTextFile(pkg.filename, pkg.content);
      showToast(`Đang tải ${pkg.filename}...`, 'ok');
    });

    container.querySelector('#retry-export-btn')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = 'Đang xuất lại...';
      try {
        const res = await api.retryExport(attempt.id);
        if (res.export.status === 'ok') {
          showToast('Xuất tệp lại thành công.', 'ok');
        } else {
          showToast(`Xuất tệp vẫn lỗi: ${res.export.error}`, 'err');
        }
        attempt = await api.getAttempt(attempt.id);
        draw();
      } catch (err) {
        showToast(err.message, 'err');
        btn.disabled = false;
      }
    });

    container.querySelector('#toggle-manual-btn')?.addEventListener('click', () => {
      pastedText = container.querySelector('#review-json-input')?.value || '';
      inputMode = 'manual';
      inlineError = '';
      draw();
    });
    container.querySelector('#toggle-json-btn')?.addEventListener('click', () => {
      pastedText = container.querySelector('#manual-feedback-input')?.value || '';
      inputMode = 'json';
      inlineError = '';
      draw();
    });

    container.querySelector('#save-json-review-btn')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      pastedText = container.querySelector('#review-json-input')?.value || '';
      inlineError = '';
      rejectedItems = [];
      btn.disabled = true;
      btn.textContent = 'Đang kiểm tra...';
      try {
        const res = await api.reviewAttempt(attempt.id, { mode: 'json', raw_text: pastedText });
        rejectedItems = res.rejected || [];
        if (res.status === 'graded' && rejectedItems.length === 0) {
          showToast(`Đã chấm hoàn tất: ${formatScore(res.total_score, res.max_score)} điểm.`, 'ok');
          navigate(`/attempts/${attempt.id}/result`);
          return;
        }
        showToast(
          `Đã lưu ${res.accepted.length} câu${rejectedItems.length ? `, từ chối ${rejectedItems.length} câu` : ''}.`,
          rejectedItems.length ? 'warn' : 'ok'
        );
        attempt = await api.getAttempt(attempt.id);
        draw();
      } catch (err) {
        inlineError = err.message;
        draw();
      }
    });

    container.querySelector('#save-manual-review-btn')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      pastedText = container.querySelector('#manual-feedback-input')?.value || '';
      const manual = [];
      container.querySelectorAll('.manual-score-input').forEach((inp) => {
        const qid = inp.dataset.qid;
        if (inp.value === '') return;
        const fbEl = container.querySelector(`.manual-fb-input[data-qid="${CSS.escape(qid)}"]`);
        manual.push({
          qid,
          score: Number(inp.value),
          feedback: fbEl ? fbEl.value : '',
        });
      });

      if (manual.length === 0) {
        inlineError = 'Hãy nhập điểm cho ít nhất một câu tự luận/thực hành.';
        draw();
        return;
      }

      btn.disabled = true;
      btn.textContent = 'Đang lưu...';
      try {
        const res = await api.reviewAttempt(attempt.id, {
          mode: 'manual',
          raw_text: pastedText,
          manual,
        });
        if (res.status === 'graded') {
          showToast(`Đã lưu điểm tay: ${formatScore(res.total_score, res.max_score)}.`, 'ok');
          navigate(`/attempts/${attempt.id}/result`);
          return;
        }
        showToast(`Đã lưu ${res.accepted.length} câu.`, 'ok');
        attempt = await api.getAttempt(attempt.id);
        draw();
      } catch (err) {
        inlineError = err.message;
        draw();
      }
    });
  }

  draw();
}
