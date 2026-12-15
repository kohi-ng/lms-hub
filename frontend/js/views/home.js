import { api } from '../api.js';
import { icon } from '../icons.js';
import { escapeHtml } from '../md.js';
import { navigate } from '../router.js';
import { safeHexColor, showToast } from '../state.js';

function renderProgressRing(pct, color) {
  const r = 20;
  const c = 2 * Math.PI * r;
  const clamped = Math.max(0, Math.min(100, pct));
  const offset = c - (clamped / 100) * c;
  return `
    <svg class="progress-ring" viewBox="0 0 52 52" aria-label="Tiến độ ${Math.round(clamped)}%">
      <circle cx="26" cy="26" r="${r}" fill="none" stroke="var(--surface-2)" stroke-width="5"/>
      <circle cx="26" cy="26" r="${r}" fill="none" stroke="${color}" stroke-width="5"
        stroke-linecap="round" stroke-dasharray="${c.toFixed(1)}" stroke-dashoffset="${offset.toFixed(1)}"
        transform="rotate(-90 26 26)"/>
      <text x="26" y="29" text-anchor="middle" font-size="11" font-weight="700" fill="var(--text)">${Math.round(clamped)}%</text>
    </svg>
  `;
}

export async function renderHome(container) {
  container.innerHTML = `<div class="loading-screen">Đang tải danh sách môn học...</div>`;

  let data;
  try {
    data = await api.subjects();
  } catch (err) {
    container.innerHTML = `
      <div class="alert alert-err stack">
        <div>${escapeHtml(err.message)}</div>
        <div><button class="btn" id="retry-home-btn" type="button">Thử lại</button></div>
      </div>
    `;
    container.querySelector('#retry-home-btn')?.addEventListener('click', () => renderHome(container));
    return;
  }

  const subjects = data.subjects || [];
  const cont = data.continue_attempt || null;

  function draw(filterText = '') {
    const q = filterText.trim().toLowerCase();
    const filtered = q
      ? subjects.filter(
          (s) =>
            String(s.id).toLowerCase().includes(q) ||
            String(s.title).toLowerCase().includes(q) ||
            String(s.description || '').toLowerCase().includes(q)
        )
      : subjects;

    let continueHtml = '';
    if (cont) {
      const targetHash =
        cont.status === 'awaiting_review'
          ? `#/attempts/${cont.attempt_id}/review`
          : `#/attempts/${cont.attempt_id}`;
      const statusText = cont.status === 'awaiting_review' ? 'Chờ chấm Gemini' : 'Đang làm dở';
      const chipClass = cont.status === 'awaiting_review' ? 'chip-warn' : 'chip-accent';
      const btnLabel = cont.status === 'awaiting_review' ? 'Dán kết quả chấm' : 'Tiếp tục làm bài';
      continueHtml = `
        <section class="card card-accent stack-sm" aria-label="Tiếp tục gần nhất">
          <div class="row-between">
            <span class="chip ${chipClass}">${escapeHtml(statusText)}</span>
            <span class="small muted">${escapeHtml(cont.lesson_key)} · Lượt ${cont.attempt_no}</span>
          </div>
          <div class="row-between">
            <div>
              <strong>${escapeHtml(cont.lesson_title)}</strong>
              <div class="small muted">${escapeHtml(cont.subject_title)} · Đã trả lời ${cont.answered_count}/${cont.total_questions} câu</div>
            </div>
            <a class="btn btn-primary" href="${targetHash}">${icon('play')} ${btnLabel}</a>
          </div>
        </section>
      `;
    }

    const cardsHtml =
      filtered.length === 0
        ? `<div class="card empty-state">
            ${
              subjects.length === 0
                ? 'Chưa có môn học nào. Nhấn "Import/Sync ngân hàng đề" để nạp học liệu từ courses/.'
                : 'Không tìm thấy môn học phù hợp với từ khóa.'
            }
          </div>`
        : `<div class="subjects-grid">
            ${filtered
              .map((s) => {
                const color = safeHexColor(s.color);
                const total = Number(s.total_lessons || 0);
                const done = Number(s.completed_lessons || 0);
                const pct = total > 0 ? (done / total) * 100 : 0;
                const avg = Number(s.avg_score_pct || 0);
                return `
                  <a class="subject-card" href="#/subjects/${encodeURIComponent(s.id)}" style="border-top-color:${color}">
                    <div class="subject-card-head">
                      <div>
                        <span class="chip" style="background:${color};color:#fff">${escapeHtml(s.id)}</span>
                        <h3 style="margin:8px 0 0;font-size:1.06rem">${escapeHtml(s.title)}</h3>
                      </div>
                      ${renderProgressRing(pct, color)}
                    </div>
                    <p class="small muted" style="margin:0;flex:1">${escapeHtml(s.description || 'Chưa có mô tả môn học.')}</p>
                    <div class="row-between small muted" style="border-top:1px solid var(--border);padding-top:10px">
                      <span>Hoàn thành: <strong style="color:var(--text)">${done}/${total}</strong> bài</span>
                      <span>Điểm TB: <strong style="color:var(--text)">${avg.toFixed(1)}%</strong></span>
                    </div>
                  </a>
                `;
              })
              .join('')}
          </div>`;

    container.innerHTML = `
      <div class="stack">
        <div class="page-header">
          <div>
            <h1 class="page-title">Tổng quan môn học</h1>
            <p class="page-subtitle">Chọn môn để học bài giảng, luyện tập hoặc nộp tự luận cho Gemini chấm.</p>
          </div>
          <div class="row-wrap">
            <button class="btn btn-primary" id="home-sync-btn" type="button">${icon('sync')} Import/Sync ngân hàng đề</button>
          </div>
        </div>

        ${continueHtml}

        <div class="row-between">
          <div style="flex:1;min-width:220px;max-width:420px;position:relative">
            <input id="home-search-input" class="input" type="search" value="${escapeHtml(filterText)}" placeholder="Tìm mã môn hoặc tên môn..." aria-label="Tìm môn học" />
          </div>
          <span class="chip">${filtered.length} môn</span>
        </div>

        ${cardsHtml}
      </div>
    `;

    const searchInput = container.querySelector('#home-search-input');
    searchInput?.addEventListener('input', (e) => {
      const val = e.target.value;
      const pos = e.target.selectionStart;
      draw(val);
      const nextInput = container.querySelector('#home-search-input');
      if (nextInput) {
        nextInput.focus();
        nextInput.setSelectionRange(pos, pos);
      }
    });

    container.querySelector('#home-sync-btn')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = 'Đang đồng bộ...';
      try {
        const res = await api.syncCourses();
        showToast(
          `Đã nạp ${res.subjects} môn, ${res.lessons} bài (${res.errors.length} lỗi, ${res.warnings.length} cảnh báo).`,
          res.errors.length > 0 ? 'warn' : 'ok'
        );
        if (res.errors.length > 0 || res.warnings.length > 0) {
          navigate('/sync');
        } else {
          renderHome(container);
        }
      } catch (err) {
        showToast(err.message, 'err');
        btn.disabled = false;
        btn.innerHTML = `${icon('sync')} Import/Sync ngân hàng đề`;
      }
    });
  }

  draw('');
}
