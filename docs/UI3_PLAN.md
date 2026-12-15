# Kế hoạch kiến trúc `lms-hub` v3 (`UI3_PLAN.md`)

Xuất phát từ `main` (`205b845`), nhánh `feat/ui3-workspace`. Không thay đổi backend, DB, API hay stack thuần (HTML/CSS/JS ES modules, 0 bundler, 0 framework, 0 emoji, 0 CDN lúc chạy).

## 1. Sở hữu tệp theo Phase

| Phase | Commit | Tệp tạo mới | Tệp cập nhật | Kiểm thử JS thuần (`node --test`) |
| :--- | :--- | :--- | :--- | :--- |
| 0 | `ui3-phase-0` | `docs/04-prompt-agy-ui3.md`, `docs/UI3_PLAN.md` | `docs/WORKLOG.md` | Mốc 17 cũ + 50 pytest |
| 1 | `ui3-phase-1` | `frontend/js/components/qoverview.js`, `tests/js/qoverview.test.mjs` | `icons.js`, `components/carousel.js`, `views/attempt.js`, `css/attempt.css` | `qoverview.test.mjs` |
| 2 | `ui3-phase-2` | `frontend/js/editor/{textarea-kit,preview,paste-image,stem-editor}.js`, `frontend/css/editor.css`, `tests/js/{textarea_kit,paste_image}.test.mjs` | `views/attempt.js`, `md.js`, `icons.js`, `index.html` | `textarea_kit.test.mjs`, `paste_image.test.mjs` |
| 3 | `ui3-phase-3` | `frontend/vendor/katex/mhchem.min.js`, `frontend/js/editor/{calc,calc-trigger}.js`, `tests/js/calc.test.mjs` | `frontend/vendor/README.md`, `index.html`, `icons.js`, `editor/stem-editor.js` | `calc.test.mjs` |
| 4 | `ui3-phase-4` | `frontend/js/editor/{formula-catalog,snippets,formula-menu,table-kit}.js`, `tests/js/{snippets,table_kit,formula_catalog}.test.mjs` | `editor/stem-editor.js`, `css/editor.css`, `icons.js` | `snippets.test.mjs`, `table_kit.test.mjs`, `formula_catalog.test.mjs` |
| 5 | `ui3-phase-5` | `frontend/js/components/{doc-toc,doc-search,docviewer}.js`, `frontend/css/docs.css`, `tests/js/{doc_toc,doc_search}.test.mjs` | `components/refpane.js`, `icons.js`, `index.html` | `doc_toc.test.mjs`, `doc_search.test.mjs` |
| 6 | `ui3-phase-6` | `frontend/js/components/zen.js` | `views/attempt.js`, `wb/ui.js`, `css/attempt.css`, `icons.js` | Kiểm chứng E2E + `node --check` |
| 7 | `ui3-phase-7` | `frontend/js/wb/dock.js`, `tests/js/dock_geometry.test.mjs` | `wb/toolbar.js`, `wb/ui.js`, `css/board.css`, `icons.js` | `dock_geometry.test.mjs` |
| 8 | `ui3-phase-8` | `docs/screens/ui3-{overview,editor,formula,docs,zen}-{375,820,1280}.png` | `docs/WORKLOG.md`, `docs/UI3_PLAN.md`, `docs/ARCHITECTURE.md` | Toàn bộ 50 pytest + JS tests + Playwright 3 viewport |

## 2. Điểm tích hợp & Phân lớp z-index / Phím tắt

- **z-index thống nhất:** `.q-rail-mount` (`30`) < `.topbar` (`40`) < `.ui3-popover-open` (`55`, gồm Tổng quan câu hỏi, Menu công thức, Popover Máy tính/Bảng) < `.modal-backdrop` (`60`) < `.zen-hotzone` (`70`) < `.wb-overlay` (`90`) < `.toast-root` (`120`).
- **Ngăn chặn xung đột phím tắt:** Mọi phím toàn cục (`ArrowLeft/Right` của `carousel.js`, `1-4`/`A-D` của MCQ, `Alt+Q`, `Alt+Z`) kiểm tra bỏ qua khi có `.wb-overlay`, `.modal-backdrop` hoặc `.ui3-popover-open` tương ứng.
- **Khe cắm mở rộng trong `stem-editor.js`:** `data-slot="insert" | "tools" | "status"` + thứ tự ưu tiên `Tab`: `(1) phiên tab-stop` → `(2) ô bảng` → `(3) thụt lề 2 dấu cách` (nhả về mặc định trình duyệt khi nhấn `Esc` trong textarea).
- **Quản lý `RefPane` hai lớp:** `refpane.js` duy trì ngăn xếp các thực thể đang mở để `Ctrl+\` luôn ẩn/hiện đúng `RefPane` trên cùng (của Bảng viết khi `.wb-overlay` mở, của màn Làm bài khi bình thường). `docviewer.js` và `doc-toc.js` cùng gọi `stripFrontMatter()` trước khi tách mục lục và render Markdown.
- **Bảo toàn ổn định `wb/canvas.js` (Phase 7):** Hộp công cụ nổi hút 4 cạnh chỉ kích hoạt khi viewport `>= 700px` (điện thoại giữ nguyên thanh đáy 1 tầng của ui2); hiệu ứng xuyên nét `.is-pen-down` bắt ở `.wb-stage-host` trong `wb/ui.js`, không can thiệp vào lõi vẽ `wb/canvas.js`.

## 3. Trạng thái hoàn thành
- **Phases 0–8**: Đã hoàn tất toàn bộ trên nhánh `feat/ui3-workspace` (gồm cả Phase 7 hộp công cụ nổi Bảng viết và Phase 8 kiểm chứng E2E Playwright 3 viewport + 15 ảnh chụp nén trong `docs/screens/ui3-*.png`).
- **Tài nguyên đo thực tế trên `lms-hub-dev`**: CPU `0.28%`, RAM `43.12MiB / 768MiB (5.62%)`; 0 thay đổi đối với `backend/`, `scripts/`, `.github/`, `Dockerfile`, `docker-compose*.yml`, `docs/API.md`.
