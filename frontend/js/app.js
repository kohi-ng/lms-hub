import { icon } from './icons.js';
import { parseHash } from './router.js';
import { applyTheme, hasUnsavedChanges, prefs } from './state.js';
import { renderAttempt } from './views/attempt.js';
import { renderHome } from './views/home.js';
import { renderLesson } from './views/lesson.js';
import { renderResult } from './views/result.js';
import { renderReview } from './views/review.js';
import { renderSettings } from './views/settings.js';
import { renderSubject } from './views/subject.js';
import { renderSync } from './views/sync.js';

let activeCleanup = null;
let lastHash = window.location.hash || '#/';

function effectiveDark() {
  const t = prefs.getTheme();
  if (t === 'dark') return true;
  if (t === 'light') return false;
  return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
}

function renderShell(routeName) {
  const root = document.getElementById('app');
  const isAttempt = routeName === 'attempt';
  const darkNow = effectiveDark();

  root.innerHTML = `
    <header class="topbar">
      <div class="topbar-left">
        <a class="brand-link" href="#/">
          ${icon('book')}
          <span>LMS Hub</span>
        </a>
      </div>
      <nav class="topbar-right nav-links" aria-label="Điều hướng chính">
        <a class="nav-btn ${routeName === 'home' ? 'active' : ''}" href="#/" title="Trang chủ">
          ${icon('home')} <span class="nav-label">Trang chủ</span>
        </a>
        <a class="nav-btn ${routeName === 'sync' ? 'active' : ''}" href="#/sync" title="Đồng bộ dữ liệu">
          ${icon('sync')} <span class="nav-label">Đồng bộ</span>
        </a>
        <a class="nav-btn ${routeName === 'settings' ? 'active' : ''}" href="#/settings" title="Cài đặt">
          ${icon('settings')} <span class="nav-label">Cài đặt</span>
        </a>
        <button id="theme-toggle-btn" class="nav-btn" type="button" title="Đổi giao diện sáng/tối" aria-label="Đổi giao diện sáng tối">
          ${darkNow ? icon('sun') : icon('moon')}
        </button>
      </nav>
    </header>
    <main id="view-root" class="page-main ${isAttempt ? 'has-bottom-bar wide' : ''}"></main>
  `;

  root.querySelector('#theme-toggle-btn')?.addEventListener('click', () => {
    const next = effectiveDark() ? 'light' : 'dark';
    prefs.setTheme(next);
    const btn = root.querySelector('#theme-toggle-btn');
    if (btn) btn.innerHTML = next === 'dark' ? icon('sun') : icon('moon');
  });

  return root.querySelector('#view-root');
}

async function mountCurrentRoute() {
  if (activeCleanup) {
    try {
      activeCleanup();
    } catch (_err) {
      // Ignore cleanup errors
    }
    activeCleanup = null;
  }

  const route = parseHash();
  const viewRoot = renderShell(route.name);

  let cleanup = null;
  if (route.name === 'home') {
    await renderHome(viewRoot);
  } else if (route.name === 'subject') {
    await renderSubject(viewRoot, route.params);
  } else if (route.name === 'lesson') {
    await renderLesson(viewRoot, route.params, route.query);
  } else if (route.name === 'attempt') {
    cleanup = await renderAttempt(viewRoot, route.params);
  } else if (route.name === 'review') {
    await renderReview(viewRoot, route.params);
  } else if (route.name === 'result') {
    await renderResult(viewRoot, route.params);
  } else if (route.name === 'sync') {
    await renderSync(viewRoot);
  } else if (route.name === 'settings') {
    await renderSettings(viewRoot);
  } else {
    await renderHome(viewRoot);
  }

  if (typeof cleanup === 'function') {
    activeCleanup = cleanup;
  }
  lastHash = window.location.hash || '#/';
}

applyTheme();

window.addEventListener('hashchange', () => {
  if (hasUnsavedChanges()) {
    const leave = window.confirm('Bạn có thay đổi chưa lưu. Rời khỏi màn hình làm bài?');
    if (!leave) {
      window.history.pushState(null, '', lastHash);
      return;
    }
  }
  mountCurrentRoute();
});

mountCurrentRoute();
