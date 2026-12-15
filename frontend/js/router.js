// Hash-based router (works identically under /, /lms, /lms/)

const ROUTES = [
  { name: 'home', pattern: /^\/?$/ },
  { name: 'library', pattern: /^\/library\/?$/ },
  { name: 'sync', pattern: /^\/sync\/?$/ },
  { name: 'settings', pattern: /^\/settings\/?$/ },
  { name: 'subject', pattern: /^\/subjects\/([^/]+)\/?$/, keys: ['subjectId'] },
  { name: 'lesson', pattern: /^\/subjects\/([^/]+)\/([^/]+)\/?$/, keys: ['subjectId', 'code'] },
  { name: 'attempt', pattern: /^\/attempts\/(\d+)\/?$/, keys: ['attemptId'] },
  { name: 'review', pattern: /^\/attempts\/(\d+)\/review\/?$/, keys: ['attemptId'] },
  { name: 'result', pattern: /^\/attempts\/(\d+)\/result\/?$/, keys: ['attemptId'] },
];

export function parseHash() {
  const raw = window.location.hash.replace(/^#/, '') || '/';
  const [pathPart, queryPart] = raw.split('?');
  const path = pathPart.startsWith('/') ? pathPart : `/${pathPart}`;
  const query = new URLSearchParams(queryPart || '');

  for (const route of ROUTES) {
    const match = path.match(route.pattern);
    if (match) {
      const params = {};
      (route.keys || []).forEach((k, idx) => {
        params[k] = decodeURIComponent(match[idx + 1]);
      });
      return { name: route.name, params, query };
    }
  }
  return { name: 'home', params: {}, query };
}

export function navigate(hashPath) {
  const target = hashPath.startsWith('#') ? hashPath : `#${hashPath}`;
  if (window.location.hash === target) {
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  } else {
    window.location.hash = target;
  }
}
