// Temporary Writeboard stub (implemented fully in Phase 3)

export function renderPageThumb() {
  return null;
}

export async function mountBoardTab(el, ctx) {
  const meta = ctx.answer?.board;
  el.innerHTML = `
    <div class="card stack-sm" style="background:var(--bg)">
      <div class="small muted">
        ${meta ? `Bảng viết: ${meta.pages} trang · ${meta.items_count} nét` : 'Chưa có nội dung bảng viết.'}
      </div>
      <div>
        <button class="btn btn-primary" id="open-wb-stub-btn" type="button">Mở bảng viết</button>
      </div>
    </div>
  `;
  el.querySelector('#open-wb-stub-btn')?.addEventListener('click', () => openBoard(ctx));
}

export async function openBoard() {
  // Replaced in Phase 3
}

export async function exportStaleBoards() {
  return { exported: 0, errors: [] };
}
