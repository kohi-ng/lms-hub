# Kế hoạch kỹ thuật Vòng 2 (`ui2`): Thư viện quản lý được, Bảng viết A5, Băng chuyền câu hỏi

Nhánh triển khai: `feat/ui-board-library` (tách từ `main` `d896226` đã gồm `feat/auto-sync`).

## 1. Kiến trúc module mới & sở hữu tệp theo Phase

| Phase | Phạm vi | Tệp sở hữu chính |
| :--- | :--- | :--- |
| **Phase 1 (Backend)** | Migration `002`, API Thư viện CRUD + thùng rác, API Bảng viết `.pnote` v2 + khóa lạc quan + PNG, phối hợp khóa `AutoSyncManager` | `backend/migrations/002_library_boards.sql`, `backend/library.py` (mới), `backend/boards.py` (mới), `backend/files.py`, `backend/importer.py`, `backend/watcher.py`, `backend/service.py`, `backend/export.py`, `backend/schemas.py`, `backend/main.py`, `docs/API.md`, `tests/test_{migration_002,library_manage,boards}.py` |
| **Phase 2 (Attempt UX)** | Thanh băng chuyền câu hỏi duy nhất (bỏ `.bottom-bar`), khung tham khảo `RefPane` dùng lại, không dựng lại toàn bộ DOM khi đổi câu | `frontend/js/components/carousel.js` (mới), `frontend/js/components/refpane.js` (mới), `frontend/css/attempt.css` (mới), `frontend/js/views/attempt.js`, stub `frontend/js/wb/ui.js`, `frontend/js/icons.js`, `frontend/js/api.js`, `frontend/index.html` |
| **Phase 3 (Writeboard A5)** | Bảng viết A5 khóa trang (559×794 / 794×559 / tự do), 2 lớp canvas, 9 loại `k` chuẩn `.pnote` v2, thanh công cụ 1 tầng trượt ngang, IndexedDB + đồng bộ khóa lạc quan, xuất PNG 2x (`1118×1588`) | `frontend/js/wb/{model,canvas,toolbar,store,ui}.js` (mới), `frontend/css/board.css` (mới), `frontend/js/views/{review,result}.js`, `tests/js/{pnote_model,draft_sync,layout_helpers}.test.mjs` |
| **Phase 4 (Library UI)** | Trang Thư viện `#/library` 3 tầng + upload nhiều tệp + ghi chú Markdown + thùng rác + tích hợp vào Môn học & Bài học | `frontend/js/views/library.js` (mới), `frontend/css/library.css` (mới), `frontend/js/views/{subject,lesson}.js`, `frontend/js/{router,app}.js` |
| **Phase 5 (E2E & Docs)** | Chạy `pytest -q`, `node --test`, Playwright headless (dùng `/usr/bin/google-chrome` qua `/tmp/pw-venv`) ở 3 viewport (`375×812`, `820×1180`, `1280×800`), chụp 9 ảnh nén `<= 300 KB`, test migration 002 trên bản sao DB thật, dọn sạch & khôi phục | `docs/screens/{attempt,board,library}-{375,820,1280}.png`, `docs/WORKLOG.md` |

## 2. Điểm tích hợp cốt lõi

1. **Khóa dùng chung giữa API Thư viện và `AutoSyncManager` (`backend/watcher.py`)**:
   - `watcher.py` bỏ qua hoàn toàn `courses/_trash/` khi tính fingerprint.
   - Mọi thao tác ghi/sửa/xóa mềm/khôi phục Thư viện chạy qua `AutoSyncManager.run_library_mutation(fn)` dùng chung `_async_lock` + `_thread_lock`, cập nhật ngay `_committed_courses_fp` và tăng `sync_version += 1` — triệt tiêu xung đột SQLite và quét trùng khi đang upload.
2. **Hợp đồng giữa `views/attempt.js` và `wb/ui.js`**:
   - `mountBoardTab(container, ctx)` dựng tab `Bảng viết` (thumbnail trang 1, số trang, giờ sửa, nút `Mở bảng viết`).
   - `openBoard(ctx)` mở lớp phủ toàn màn hình (tái dùng `RefPane` với tab `Đề bài` mặc định).
   - `exportStaleBoards(attemptId, answers, onProgress)` tự vẽ và tải PNG cho các bảng viết có `items_count > 0` và `images_rev < rev` ngay trước khi gọi `POST .../submit`.
3. **Hợp đồng `RefPane` dùng chung (`components/refpane.js`)**:
   - `createRefPane(mountEl, { lesson, questionMd?, includePromptTab, storageKey })` hỗ trợ 3 điểm bám nhanh (`1/3`, `1/2`, `Thu gọn`) + `2/3` + `Toàn khung`, kéo bằng Pointer Events (`touch-action: none`, vùng chạm `>= 44px`), đổi neo Trái/Trên, lưu `localStorage` (`lms_refpane_v2`).
4. **Định dạng `.pnote` v2 & Phương án B**:
   - Giữ đúng 9 loại `k` (`stroke`, `line`, `arrow`, `rect`, `ellipse`, `text`, `image`, `ruler`, `protractor`), `meta.page = {format, orientation, w, h}`, làm tròn 2/3 chữ số, `MAX_UNDO=200`. Khi nộp bài, server ghi `<qid>_board.pnote` và liệt kê các PNG `source='board'` kèm `(bảng viết, trang n)` trong gói Markdown.
