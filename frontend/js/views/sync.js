import { api } from '../api.js';
import { icon } from '../icons.js';
import { escapeHtml } from '../md.js';
import { formatDateTime, showToast } from '../state.js';

export function renderAutoSyncSummaryCard(syncStatus) {
  if (!syncStatus) {
    return `<div class="alert alert-warn small">Không lấy được trạng thái Auto-Sync từ máy chủ.</div>`;
  }

  let statusChip = '<span class="chip">Đã tắt</span>';
  if (syncStatus.last_error) {
    statusChip = '<span class="chip chip-err">Đang lỗi mount</span>';
  } else if (syncStatus.enabled && syncStatus.running) {
    statusChip = '<span class="chip chip-ok">Đang bật</span>';
  } else if (syncStatus.enabled) {
    statusChip = '<span class="chip chip-warn">Đã bật (đang dừng)</span>';
  }

  const triggerLabel =
    syncStatus.last_trigger === 'auto'
      ? 'Tự động'
      : syncStatus.last_trigger === 'manual'
      ? 'Thủ công'
      : 'Chưa chạy';

  const coursesSummary = syncStatus.last_courses_result
    ? `${syncStatus.last_courses_result.subjects} môn · ${syncStatus.last_courses_result.lessons} bài · ${syncStatus.last_courses_result.questions} câu`
    : 'Chưa có';
  const reviewsSummary = syncStatus.last_reviews_result
    ? `Quét ${syncStatus.last_reviews_result.scanned} · Đã nhập ${syncStatus.last_reviews_result.imported}`
    : 'Chưa có';

  return `
    <section class="card stack-sm">
      <div class="row-between">
        <h2 class="section-title" style="margin:0">Trạng thái Auto-Sync (rclone FUSE)</h2>
        ${statusChip}
      </div>
      <div class="row-wrap small">
        <span class="chip chip-accent">Chu kỳ quét: ${escapeHtml(String(syncStatus.interval_sec))}s</span>
        <span class="chip">Chống rung: ${escapeHtml(String(syncStatus.debounce_sec ?? 3))}s</span>
        <span class="chip">Phiên bản dữ liệu: #${escapeHtml(String(syncStatus.sync_version ?? 0))}</span>
      </div>
      <div class="small muted">
        Đồng bộ gần nhất: <strong style="color:var(--text)">${formatDateTime(syncStatus.last_sync_at)}</strong> (${escapeHtml(triggerLabel)})
      </div>
      <div class="small muted">
        Học liệu gần nhất: ${escapeHtml(coursesSummary)} · Kết quả chấm gần nhất: ${escapeHtml(reviewsSummary)}
      </div>
      ${
        syncStatus.last_error
          ? `<div class="alert alert-err small">${escapeHtml(syncStatus.last_error)}</div>`
          : ''
      }
    </section>
  `;
}

export async function renderSync(container) {
  let lastCoursesResult = null;
  let lastReviewsResult = null;
  let syncStatus = null;
  let logs = [];

  async function loadData() {
    try {
      const [statusData, logsData] = await Promise.all([
        api.syncStatus().catch(() => null),
        api.syncLogs(100),
      ]);
      syncStatus = statusData;
      logs = logsData.logs || [];
    } catch (err) {
      showToast(err.message, 'err');
    }
  }

  function draw() {
    let coursesBox = '';
    if (lastCoursesResult) {
      const r = lastCoursesResult;
      coursesBox = `
        <div class="card stack-sm">
          <div class="row-between">
            <strong>Kết quả Import học liệu (${r.duration_ms} ms)</strong>
            <span class="chip ${r.errors.length ? 'chip-err' : 'chip-ok'}">
              ${r.subjects} môn · ${r.lessons} bài · ${r.questions} câu · ${r.resources || 0} tài nguyên
            </span>
          </div>
          ${
            r.errors.length
              ? `<div class="alert alert-err stack-sm">
                  <strong>Lỗi (${r.errors.length}):</strong>
                  ${r.errors.map((e) => `<div class="small"><span class="mono">${escapeHtml(e.target)}</span>: ${escapeHtml(e.message)}</div>`).join('')}
                </div>`
              : ''
          }
          ${
            r.warnings.length
              ? `<div class="alert alert-warn stack-sm">
                  <strong>Cảnh báo (${r.warnings.length}):</strong>
                  ${r.warnings.map((w) => `<div class="small"><span class="mono">${escapeHtml(w.target)}</span>: ${escapeHtml(w.message)}</div>`).join('')}
                </div>`
              : ''
          }
        </div>
      `;
    }

    let reviewsBox = '';
    if (lastReviewsResult) {
      const rv = lastReviewsResult;
      reviewsBox = `
        <div class="card stack-sm">
          <div class="row-between">
            <strong>Kết quả quét reviews/</strong>
            <span class="chip chip-accent">Quét ${rv.scanned} · Đã nhập ${rv.imported} · Bỏ qua ${rv.skipped}</span>
          </div>
          ${
            rv.errors.length
              ? `<div class="alert alert-err stack-sm">
                  ${rv.errors.map((e) => `<div class="small"><span class="mono">${escapeHtml(e.target)}</span>: ${escapeHtml(e.message)}</div>`).join('')}
                </div>`
              : ''
          }
        </div>
      `;
    }

    const levelChip = (lvl) => {
      if (lvl === 'error') return '<span class="chip chip-err">error</span>';
      if (lvl === 'warning') return '<span class="chip chip-warn">warning</span>';
      return '<span class="chip chip-ok">info</span>';
    };

    container.innerHTML = `
      <div class="stack">
        <div class="page-header">
          <div>
            <h1 class="page-title">Đồng bộ dữ liệu</h1>
            <p class="page-subtitle">Tự động quét và nạp học liệu từ <code>/app/drive_data/courses/</code> và kết quả chấm từ <code>reviews/</code>.</p>
          </div>
        </div>

        ${renderAutoSyncSummaryCard(syncStatus)}

        <section class="card stack">
          <div class="row-wrap">
            <button id="btn-sync-courses" class="btn btn-primary" type="button">${icon('sync')} Import ngân hàng đề từ courses/</button>
            <button id="btn-sync-reviews" class="btn" type="button">${icon('download')} Quét kết quả từ reviews/</button>
          </div>
          <div class="alert small">
            <strong>Cơ chế đồng bộ:</strong> Khi bật Auto-Sync và rclone dùng <code>scope=drive</code>, tệp mới thả lên Google Drive sẽ tự động nạp vào SQLite sau khoảng 15 giây mà không cần bấm tay. Bạn vẫn có thể bấm nút trên để đồng bộ ngay hoặc dán trực tiếp kết quả chấm trên màn Chờ chấm.
          </div>
        </section>

        ${coursesBox}
        ${reviewsBox}

        <section class="card stack-sm">
          <div class="row-between">
            <h2 class="section-title" style="margin:0">Nhật ký đồng bộ (${logs.length})</h2>
            <button id="btn-reload-logs" class="btn btn-sm" type="button">Làm mới</button>
          </div>
          ${
            logs.length === 0
              ? '<div class="empty-state">Chưa có bản ghi nhật ký đồng bộ nào.</div>'
              : `<div class="table-wrap">
                  <table class="data-table">
                    <thead>
                      <tr>
                        <th>Thời gian</th>
                        <th>Mức</th>
                        <th>Hành động</th>
                        <th>Đối tượng</th>
                        <th>Chi tiết</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${logs
                        .map(
                          (row) => `
                          <tr>
                            <td class="small muted" style="white-space:nowrap">${formatDateTime(row.ts)}</td>
                            <td>${levelChip(row.level)}</td>
                            <td class="small mono">${escapeHtml(row.action)}</td>
                            <td class="small mono">${escapeHtml(row.target || '')}</td>
                            <td class="small">${escapeHtml(row.detail || '')}</td>
                          </tr>
                        `
                        )
                        .join('')}
                    </tbody>
                  </table>
                </div>`
          }
        </section>
      </div>
    `;

    container.querySelector('#btn-sync-courses')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = 'Đang import...';
      try {
        lastCoursesResult = await api.syncCourses();
        showToast(`Import xong: ${lastCoursesResult.lessons} bài học.`, lastCoursesResult.errors.length ? 'warn' : 'ok');
        await loadData();
        draw();
      } catch (err) {
        showToast(err.message, 'err');
        btn.disabled = false;
      }
    });

    container.querySelector('#btn-sync-reviews')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = 'Đang quét...';
      try {
        lastReviewsResult = await api.syncReviews();
        showToast(`Quét reviews/ xong: nhập ${lastReviewsResult.imported} tệp.`, 'ok');
        await loadData();
        draw();
      } catch (err) {
        showToast(err.message, 'err');
        btn.disabled = false;
      }
    });

    container.querySelector('#btn-reload-logs')?.addEventListener('click', async () => {
      await loadData();
      draw();
    });
  }

  container.innerHTML = `<div class="loading-screen">Đang tải trạng thái và nhật ký đồng bộ...</div>`;
  await loadData();
  draw();
}
