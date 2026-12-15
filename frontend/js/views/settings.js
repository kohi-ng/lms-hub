import { api } from '../api.js';
import { escapeHtml } from '../md.js';
import { prefs, showToast } from '../state.js';
import { renderAutoSyncSummaryCard } from './sync.js';

export async function renderSettings(container) {
  let health = null;
  let syncStatus = null;
  try {
    [health, syncStatus] = await Promise.all([
      api.health().catch(() => null),
      api.syncStatus().catch(() => null),
    ]);
  } catch (_err) {
    health = null;
  }

  const theme = prefs.getTheme();
  const mode = prefs.getDefaultMode();
  const timerEnabled = prefs.getTimerEnabled();
  const timerMins = prefs.getTimerMinutes();

  container.innerHTML = `
    <div class="stack">
      <div class="page-header">
        <div>
          <h1 class="page-title">Cài đặt</h1>
          <p class="page-subtitle">Tùy chỉnh giao diện, chế độ làm bài mặc định và kiểm tra trạng thái hệ thống.</p>
        </div>
      </div>

      <section class="card stack">
        <h2 class="section-title" style="margin:0">Giao diện</h2>
        <div class="stack-sm">
          <label class="small muted" for="set-theme">Chế độ màu</label>
          <select id="set-theme" class="select">
            <option value="system" ${theme === 'system' ? 'selected' : ''}>Theo hệ thống (prefers-color-scheme)</option>
            <option value="dark" ${theme === 'dark' ? 'selected' : ''}>Tối (Dark)</option>
            <option value="light" ${theme === 'light' ? 'selected' : ''}>Sáng (Light)</option>
          </select>
        </div>
      </section>

      <section class="card stack">
        <h2 class="section-title" style="margin:0">Mặc định khi làm bài</h2>
        <div class="stack-sm">
          <label class="small muted" for="set-mode">Chế độ làm bài</label>
          <select id="set-mode" class="select">
            <option value="practice" ${mode === 'practice' ? 'selected' : ''}>Luyện tập (practice)</option>
            <option value="exam" ${mode === 'exam' ? 'selected' : ''}>Kiểm tra (exam)</option>
          </select>
        </div>
        <div class="row-wrap">
          <label class="row" style="min-height:44px;cursor:pointer">
            <input id="set-timer-enabled" type="checkbox" ${timerEnabled ? 'checked' : ''} style="width:20px;height:20px" />
            <span>Mặc định bật bộ đếm giờ</span>
          </label>
          <div class="row" style="max-width:170px">
            <input id="set-timer-mins" class="input" type="number" min="1" max="240" value="${timerMins}" aria-label="Số phút mặc định" />
            <span class="small muted">phút</span>
          </div>
        </div>
      </section>

      ${renderAutoSyncSummaryCard(syncStatus)}

      <section class="card stack-sm">
        <h2 class="section-title" style="margin:0">Trạng thái máy chủ</h2>
        ${
          health
            ? `
            <div class="row-wrap">
              <span class="chip ${health.db_ok ? 'chip-ok' : 'chip-err'}">SQLite: ${health.db_ok ? 'OK (' + escapeHtml(health.database?.journal_mode || 'wal').toUpperCase() + ')' : 'Lỗi'}</span>
              <span class="chip ${health.drive_writable ? 'chip-ok' : 'chip-warn'}">Drive mount: ${health.drive_writable ? 'Ghi được' : 'Chưa ghi được'}</span>
              <span class="chip">Phiên bản: v${escapeHtml(health.version || '2.0.0')}</span>
            </div>
            <div class="small muted">
              Ổ đĩa: trống ${health.disk?.free_gb ?? '?'} GB / ${health.disk?.total_gb ?? '?'} GB ·
              ${health.database?.subjects_count ?? 0} môn · ${health.database?.lessons_count ?? 0} bài · ${health.database?.attempts_count ?? 0} lượt làm
            </div>
          `
            : `<div class="alert alert-err">Không lấy được trạng thái máy chủ từ <code>api/health</code>.</div>`
        }
      </section>
    </div>
  `;

  container.querySelector('#set-theme')?.addEventListener('change', (e) => {
    prefs.setTheme(e.target.value);
    showToast('Đã cập nhật giao diện.', 'ok');
  });

  container.querySelector('#set-mode')?.addEventListener('change', (e) => {
    prefs.setDefaultMode(e.target.value);
    showToast('Đã lưu chế độ mặc định.', 'ok');
  });

  container.querySelector('#set-timer-enabled')?.addEventListener('change', (e) => {
    prefs.setTimerEnabled(e.target.checked);
    showToast('Đã lưu thiết lập đồng hồ.', 'ok');
  });

  container.querySelector('#set-timer-mins')?.addEventListener('change', (e) => {
    prefs.setTimerMinutes(e.target.value);
    showToast('Đã lưu thời lượng mặc định.', 'ok');
  });
}
