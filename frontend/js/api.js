// Relative API client (safe under /lms, /lms/, or /)

export function resolveRelUrl(relPath) {
  const clean = String(relPath || '').replace(/^\/+/, '');
  return new URL(clean, document.baseURI).toString();
}

export class ApiClientError extends Error {
  constructor(message, code = 'INTERNAL', status = 0, data = null) {
    super(message);
    this.code = code;
    this.status = status;
    this.data = data;
  }
}

async function request(method, relPath, { body, isForm = false, keepalive = false } = {}) {
  const url = resolveRelUrl(relPath);
  const opts = {
    method,
    cache: 'no-store',
    headers: {},
  };
  if (keepalive) opts.keepalive = true;

  if (body !== undefined) {
    if (isForm) {
      opts.body = body;
    } else {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
  }

  let res;
  try {
    res = await fetch(url, opts);
  } catch (err) {
    throw new ApiClientError(
      `Không thể kết nối máy chủ (${err.message}). Kiểm tra lại mạng hoặc container lms-hub.`,
      'NETWORK',
      0
    );
  }

  const contentType = res.headers.get('content-type') || '';
  let data = null;
  if (contentType.includes('application/json')) {
    data = await res.json().catch(() => null);
  } else {
    data = await res.text().catch(() => '');
  }

  if (!res.ok) {
    const errObj = data && typeof data === 'object' ? data.error : null;
    const msg = (errObj && errObj.message) || `Yêu cầu thất bại (HTTP ${res.status}).`;
    const code = (errObj && errObj.code) || 'INTERNAL';
    throw new ApiClientError(msg, code, res.status, data);
  }

  return data;
}

export const api = {
  health: () => request('GET', 'api/health'),
  subjects: () => request('GET', 'api/subjects'),
  subjectDetail: (subjectId) => request('GET', `api/subjects/${encodeURIComponent(subjectId)}`),
  lessonDetail: (subjectId, code) =>
    request('GET', `api/lessons/${encodeURIComponent(subjectId)}/${encodeURIComponent(code)}`),
  lessonHistory: (subjectId, code) =>
    request('GET', `api/lessons/${encodeURIComponent(subjectId)}/${encodeURIComponent(code)}/history`),
  createAttempt: (payload) => request('POST', 'api/attempts', { body: payload }),
  getAttempt: (attemptId) => request('GET', `api/attempts/${encodeURIComponent(attemptId)}`),
  saveAnswer: (attemptId, qid, payload, { keepalive = false } = {}) =>
    request('PUT', `api/attempts/${encodeURIComponent(attemptId)}/answers/${encodeURIComponent(qid)}`, {
      body: payload,
      keepalive,
    }),
  checkAnswer: (attemptId, qid, payload) =>
    request('POST', `api/attempts/${encodeURIComponent(attemptId)}/answers/${encodeURIComponent(qid)}/check`, {
      body: payload,
    }),
  uploadAttachment: (attemptId, qid, file) => {
    const form = new FormData();
    form.append('file', file);
    return request(
      'POST',
      `api/attempts/${encodeURIComponent(attemptId)}/answers/${encodeURIComponent(qid)}/attachments`,
      { body: form, isForm: true }
    );
  },
  deleteAttachment: (attachmentId) =>
    request('DELETE', `api/attachments/${encodeURIComponent(attachmentId)}`),
  getBoard: (attemptId, qid) =>
    request('GET', `api/attempts/${encodeURIComponent(attemptId)}/answers/${encodeURIComponent(qid)}/board`),
  putBoard: (attemptId, qid, payload, opts = {}) =>
    request('PUT', `api/attempts/${encodeURIComponent(attemptId)}/answers/${encodeURIComponent(qid)}/board`, {
      body: payload,
      keepalive: Boolean(opts.keepalive),
    }),
  uploadBoardImages: (attemptId, qid, formData) =>
    request(
      'POST',
      `api/attempts/${encodeURIComponent(attemptId)}/answers/${encodeURIComponent(qid)}/board/images`,
      { body: formData, isForm: true }
    ),
  submitAttempt: (attemptId, payload = {}) =>
    request('POST', `api/attempts/${encodeURIComponent(attemptId)}/submit`, { body: payload }),
  getPackage: (attemptId) =>
    request('GET', `api/attempts/${encodeURIComponent(attemptId)}/package`),
  retryExport: (attemptId) =>
    request('POST', `api/attempts/${encodeURIComponent(attemptId)}/export/retry`),
  reviewAttempt: (attemptId, payload) =>
    request('POST', `api/attempts/${encodeURIComponent(attemptId)}/review`, { body: payload }),
  syncCourses: () => request('POST', 'api/sync/courses'),
  syncReviews: () => request('POST', 'api/sync/reviews'),
  syncStatus: () => request('GET', 'api/sync/status'),
  syncLogs: (limit = 100) => request('GET', `api/sync/logs?limit=${encodeURIComponent(limit)}`),
  library: (params = {}) => {
    const qs = new URLSearchParams();
    if (params.scope) qs.set('scope', params.scope);
    if (params.subject_id) qs.set('subject_id', params.subject_id);
    if (params.lesson_code) qs.set('lesson_code', params.lesson_code);
    if (params.lesson_key) qs.set('lesson_key', params.lesson_key);
    if (params.with_parents) qs.set('with_parents', '1');
    if (params.kind) qs.set('kind', params.kind);
    if (params.q) qs.set('q', params.q);
    if (params.include_trashed) qs.set('include_trashed', '1');
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request('GET', `api/library${suffix}`);
  },
  uploadLibrary: (formData) => request('POST', 'api/library/upload', { body: formData, isForm: true }),
  createLibraryNote: (payload) => request('POST', 'api/library/notes', { body: payload }),
  patchLibrary: (id, payload) => request('PATCH', `api/library/${encodeURIComponent(id)}`, { body: payload }),
  deleteLibrary: (id) => request('DELETE', `api/library/${encodeURIComponent(id)}`),
  restoreLibrary: (id) => request('POST', `api/library/${encodeURIComponent(id)}/restore`),
  getResourceToc: (id) => request('GET', `api/library/${encodeURIComponent(id)}/toc`),
  putResourceToc: (id, payload) => request('PUT', `api/library/${encodeURIComponent(id)}/toc`, { body: payload }),
  deleteResourceToc: (id) => request('DELETE', `api/library/${encodeURIComponent(id)}/toc`),
  getLectureToc: (subjectId, code) =>
    request('GET', `api/lessons/${encodeURIComponent(subjectId)}/${encodeURIComponent(code)}/lecture/toc`),
  putLectureToc: (subjectId, code, payload) =>
    request('PUT', `api/lessons/${encodeURIComponent(subjectId)}/${encodeURIComponent(code)}/lecture/toc`, {
      body: payload,
    }),
  deleteLectureToc: (subjectId, code) =>
    request('DELETE', `api/lessons/${encodeURIComponent(subjectId)}/${encodeURIComponent(code)}/lecture/toc`),
  fetchTextFile: (relUrl) => request('GET', relUrl),
};
