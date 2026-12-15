// Safe Markdown + KaTeX rendering pipeline:
// extractMathTokens -> marked.parse -> DOMPurify.sanitize -> HTML-escaped restore -> renderMathInElement

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function extractMathTokens(rawText) {
  const input = String(rawText ?? '');
  const codeTokens = [];
  const mathTokens = [];

  // 1. Temporarily shield fenced code blocks and inline code so $ inside code is untouched.
  let shielded = input.replace(/(```[\s\S]*?```|`[^`\n]+`)/g, (m) => {
    const idx = codeTokens.length;
    codeTokens.push(m);
    return `@@CODE_TOKEN_${idx}@@`;
  });

  // 2. Extract display math $$...$$ first.
  shielded = shielded.replace(/\$\$([\s\S]+?)\$\$/g, (m) => {
    const idx = mathTokens.length;
    mathTokens.push(m);
    return `@@MATH_TOKEN_${idx}@@`;
  });

  // 3. Extract inline math $...$ (non-greedy, not starting/ending with space, single paragraph).
  shielded = shielded.replace(/(?<!\\)\$(?!\s)([^\n$]+?)(?<!\s)\$/g, (m) => {
    const idx = mathTokens.length;
    mathTokens.push(m);
    return `@@MATH_TOKEN_${idx}@@`;
  });

  // 4. Restore code tokens before running marked.
  const restoredForMarked = shielded.replace(/@@CODE_TOKEN_(\d+)@@/g, (_, idx) => codeTokens[Number(idx)] || '');
  return { text: restoredForMarked, tokens: mathTokens };
}

export function restoreMathTokens(sanitizedHtml, tokens) {
  if (!tokens || tokens.length === 0) return sanitizedHtml;
  return String(sanitizedHtml).replace(/@@MATH_TOKEN_(\d+)@@/g, (_, idx) => {
    const tok = tokens[Number(idx)];
    if (tok === undefined) return '';
    // Always HTML-escape math token content to prevent XSS hidden inside $...$!
    return escapeHtml(tok);
  });
}

const SAFE_IMG_SRC_RE = /^(?:api\/files\/|\/lms\/api\/files\/|data:image\/(?:png|jpeg|jpg|webp|gif);base64,)/i;

export function stripUnsafeImages(html) {
  return String(html ?? '').replace(/<img\b[^>]*>/gi, (tag) => {
    const m = tag.match(/\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const src = (m && (m[1] ?? m[2] ?? m[3]) || '').trim();
    return SAFE_IMG_SRC_RE.test(src) ? tag : '';
  });
}

export function sanitizeMarkdownToHtml(rawMarkdown) {
  const { text, tokens } = extractMathTokens(rawMarkdown);
  const rawHtml =
    typeof window.marked?.parse === 'function'
      ? window.marked.parse(text, { gfm: true, breaks: true })
      : `<p>${escapeHtml(text)}</p>`;

  const cleanHtml =
    typeof window.DOMPurify?.sanitize === 'function'
      ? window.DOMPurify.sanitize(rawHtml, {
          USE_PROFILES: { html: true },
          FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed'],
          FORBID_ATTR: ['onerror', 'onload', 'onclick', 'onmouseover'],
        })
      : escapeHtml(text);

  return restoreMathTokens(stripUnsafeImages(cleanHtml), tokens);
}

export function renderSafeMarkdown(container, rawMarkdown, { errorColor = false } = {}) {
  if (!container) return;
  container.classList?.toggle('has-katex-error-color', Boolean(errorColor));
  container.innerHTML = sanitizeMarkdownToHtml(rawMarkdown);

  if (typeof window.renderMathInElement === 'function') {
    try {
      window.renderMathInElement(container, {
        delimiters: [
          { left: '$$', right: '$$', display: true },
          { left: '$', right: '$', display: false },
        ],
        throwOnError: false,
        strict: false,
      });
    } catch (_err) {
      // KaTeX errors never crash the page.
    }
  }
}
