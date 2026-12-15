# NHIỆM VỤ: Tinh chỉnh `lms-hub` v2 — Thư viện quản lý được, Bảng viết A5 viết tay, thanh câu hỏi dạng băng chuyền

Bạn là agent triển khai chạy trên `SSH: vps-las-vegas`, thư mục `~/workspace/lms-hub`. Đây là vòng tinh chỉnh SAU khi bản v2 (SQLite chuẩn hóa + giao diện mobile-first) đã chạy được ở nhánh `feat/vlv-sync`. Đặc tả gốc nằm ở `docs/02-prompt-agy.md`, hợp đồng API ở `docs/API.md`, nhật ký ở `docs/WORKLOG.md`. Các quy tắc "Ranh giới" của đặc tả gốc vẫn có hiệu lực (xem mục 1 bên dưới).

Làm tuần tự theo Phase. Chỉ sang Phase sau khi Phase trước đạt mọi mục "Đạt khi". Thiếu thông tin hoặc gặp việc ngoài quyền thì dừng, ghi `docs/WORKLOG.md` mục "Vướng mắc" và hỏi tôi. Chỉ ghi "pass" khi đã thấy kết quả chạy thật trong terminal; dán dòng tóm tắt vào báo cáo.

---

## 0. Hiện trạng (đã đọc từ nhánh `feat/vlv-sync`)

- Backend: `backend/{main,service,importer,export,grading,files,schemas,db,config,errors}.py`, migration duy nhất `001_init.sql`, 20 endpoint (xem `docs/API.md`), 38 test pytest đang pass.
- Frontend thuần ES modules: `frontend/js/{app,api,router,state,md,icons}.js`, `frontend/js/views/{home,subject,lesson,attempt,review,result,sync,settings}.js`, `frontend/css/{tokens,base}.css`, `frontend/vendor/` (marked, DOMPurify, KaTeX). Router theo hash. Giao diện không emoji.
- Màn **Làm bài** hiện tại (`views/attempt.js`):
  - Thanh trên cùng: tên lượt, chế độ, tiến độ "x/y câu", đồng hồ, chip "Đã lưu".
  - Một hàng chip Q01, Q02... nằm RIÊNG phía trên, kèm nút lưới "chọn nhanh".
  - Hai cột: trái là thẻ tham khảo (tab Bài giảng | Tài liệu), phải là thẻ câu hỏi (đề, đáp án trắc nghiệm hoặc trình soạn Markdown + ảnh đính kèm). Thanh chia cột chỉ kéo được bằng chuột (`mousedown`), không có cảm ứng.
  - Thanh hành động CỐ ĐỊNH ở đáy màn hình: Trước | Nộp bài | Sau (class `.bottom-bar`).
  - Mỗi lần đổi câu hoặc chọn đáp án thì `draw()` dựng lại toàn bộ DOM (mất vị trí cuộn, mất focus).
- Thư viện: chỉ có `GET /api/library` (chỉ đọc) và tab "Thư viện" trong trang Môn học (hiện tầng 1 và 2, KHÔNG hiện tầng 3 theo bài). Không có trang Thư viện riêng, không tải lên, không đổi tên, không xóa.
- Bảng viết (Writeboard) của bản GAS cũ KHÔNG còn trong `lms-hub` (đã loại khỏi phạm vi). Mã tham khảo nằm ở repo `kohi-ng/lms-workspace-gas`: `gas/ui/wb_model.js.html`, `wb_canvas.js.html`, `wb_ui.js.html`, `docs/PNOTE_NOTES.md`, `specs/pnote.schema.json`, `reference/{NoteStudio.py,vector_annotate.py}`.
- Rào cản hạ tầng còn mở (WORKLOG): container production chưa mount được `~/drive-vegas/lms-data` vì thiếu `--allow-other`. Việc này tôi tự xử lý bằng `sudo`; bạn KHÔNG sửa. Mọi test phải chạy được với thư mục tạm.

---

## 1. Ranh giới (giữ nguyên từ đặc tả gốc)

- Tạo nhánh mới `feat/ui-board-library` từ `feat/vlv-sync`; mỗi Phase 1 commit (`ui2-phase-N: <mô tả>`). Không `git push`, không đổi remote. Tôi tự push.
- Không sửa `.github/workflows/*`, `scripts/deploy.sh`, `scripts/backup-data.sh`, systemd, rclone, Tailscale, UFW, `/etc/fuse.conf`, Docker daemon. Không dùng `sudo`.
- Không ghi vào `~/drive-vegas/lms-data` thật. Test và E2E dùng thư mục tạm hoặc `./drive_data_dev`, `./data-dev` (đã nằm trong `.gitignore`). Không đụng `data/lms.db` thật: thử migration trên bản sao.
- Giữ stack: Python 3.12, FastAPI, `sqlite3`, frontend thuần HTML/CSS/JS ES modules, KHÔNG bundler, KHÔNG framework, KHÔNG thêm thư viện JS ngoài `frontend/vendor/` hiện có (nếu thật sự cần thư viện nhỏ, tải về ghim phiên bản như cách đã làm và ghi `frontend/vendor/README.md`; ưu tiên tự viết).
- Không emoji. Icon bằng SVG inline (thêm vào `icons.js`).
- Giữ tương thích `/lms`: đường dẫn tương đối, `<base>` đã có, middleware cắt tiền tố đã có.
- Không bỏ hay `skip` test cũ để cho qua. Mọi thay đổi API là CỘNG THÊM; endpoint cũ giữ nguyên hành vi.

---

## 2. Phase 0: Chuẩn bị (không viết tính năng)

1. `git switch feat/vlv-sync && git switch -c feat/ui-board-library`. Chạy `pytest -q` làm mốc (phải 38 pass). Ghi vào `docs/WORKLOG.md` mục "Vòng 2 (ui2)".
2. Đọc kỹ `backend/service.py`, `backend/importer.py`, `backend/files.py`, `backend/db.py` (cách chạy migration, cách `attachments` được lưu và di chuyển sang `*_attachments/` khi nộp), `frontend/js/{app,api,state,md,icons}.js`, `views/{attempt,lesson,subject,review,result}.js`, `css/*.css`.
3. Kiểm tra công cụ: `node -v` trên host (nếu có thì viết thêm test `node --test` cho module thuần, mục 6.5), và khả năng chạy trình duyệt headless để chụp màn hình/kiểm tra tương tác: ưu tiên công cụ trình duyệt của Antigravity; nếu không có thì Playwright cài trong venv tạm NGOÀI repo (`/tmp/pw-venv`, chromium tải về `/tmp`), dọn sạch sau khi xong. Không đưa vào Docker image. Ghi lựa chọn vào WORKLOG.
4. Clone chỉ-đọc repo cũ để tham khảo: `gh repo clone kohi-ng/lms-workspace-gas /tmp/gas-ref` (đã đăng nhập `gh`). Đọc `gas/ui/wb_*.js.html` và `docs/PNOTE_NOTES.md`. KHÔNG chép nguyên các tệp đó (tổng ~86 KB, mã GAS cũ): viết lại gọn thành ES modules, giữ đúng hằng số và định dạng `.pnote` (mục 5.2).
5. Phác `docs/UI2_PLAN.md` (1 trang): các module mới, ranh giới sở hữu tệp giữa các Phase, điểm tích hợp (mục 7).

Đạt khi: 38 test pass làm mốc; WORKLOG có kết quả bước 1, 3; `docs/UI2_PLAN.md` có mặt.

---

## 3. Phase 1: Backend (migration 002, API Thư viện, API Bảng viết) + test

### 3.1 Migration `backend/migrations/002_library_boards.sql`
Cộng thêm, không phá dữ liệu cũ (test trên bản sao DB đã có dữ liệu):
```sql
ALTER TABLE resources ADD COLUMN display_title TEXT;                 -- tên hiển thị do người dùng đặt; importer KHÔNG được ghi đè
ALTER TABLE resources ADD COLUMN origin TEXT NOT NULL DEFAULT 'scan' CHECK (origin IN ('scan','upload','note'));
ALTER TABLE resources ADD COLUMN size_bytes INTEGER;
ALTER TABLE resources ADD COLUMN file_mtime TEXT;
ALTER TABLE resources ADD COLUMN trashed_at TEXT;                    -- không NULL = đang ở thùng rác
ALTER TABLE resources ADD COLUMN trash_rel_path TEXT;                -- vị trí trong courses/_trash/ khi đã xóa mềm

ALTER TABLE attachments ADD COLUMN source TEXT NOT NULL DEFAULT 'upload' CHECK (source IN ('upload','board'));
ALTER TABLE attachments ADD COLUMN page_no INTEGER;                  -- trang bảng viết, chỉ dùng khi source='board'

CREATE TABLE boards (
  id INTEGER PRIMARY KEY,
  answer_id INTEGER NOT NULL UNIQUE REFERENCES answers(id) ON DELETE CASCADE,
  doc_json TEXT NOT NULL,                 -- tài liệu .pnote v2 nguyên vẹn (<= 5 MB)
  rev INTEGER NOT NULL DEFAULT 1,         -- tăng 1 mỗi lần ghi thành công (khóa lạc quan)
  images_rev INTEGER NOT NULL DEFAULT 0,  -- rev mà bộ ảnh PNG gần nhất tương ứng
  pages INTEGER NOT NULL DEFAULT 1,
  items_count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  created_at TEXT NOT NULL);
CREATE INDEX idx_boards_answer_id ON boards(answer_id);
```
Cần: `idx` tên cho `resources(trashed_at)` nếu hữu ích. Kiểm tra cách `db.py` nạp migration (theo tên tệp) và cập nhật cho khớp. View/truy vấn hiện có chỉ được tính tài nguyên `active=1 AND trashed_at IS NULL`.

### 3.2 Importer
- Bỏ qua hẳn thư mục `courses/_trash/` (không quét, không đánh dấu `active=0` các mục đang nằm trong thùng rác).
- Upsert theo `rel_path` KHÔNG ghi đè `display_title`, `origin='upload'|'note'`, `trashed_at`. Bình thường `title` vẫn suy từ tên tệp. Cập nhật `size_bytes`, `file_mtime` mỗi lần quét.
- Tệp có trong thùng rác mà người dùng khôi phục tay bằng cách chép lại: coi như tệp mới (scan).

### 3.3 API Thư viện (cộng thêm, cập nhật `docs/API.md` thành mục "v2.1")
Thư mục đích theo tầng (dùng `subjects.source_dir`, `lessons.source_dir` đã có):
`global` -> `courses/_library/`; `subject` -> `courses/<thư mục môn>/_library/`; `lesson` -> `courses/<thư mục môn>/<thư mục bài>/materials/`.

| Endpoint | Việc |
| :--- | :--- |
| `GET /api/library` (mở rộng) | Thêm tham số `q` (tìm theo tên hiển thị/tên tệp, không phân biệt dấu), `kind`, `lesson_key` + `with_parents=1` (trả kèm tầng môn và tầng chung của bài đó), `include_trashed=1`. Mỗi mục thêm: `display_title`, `title` (đã ưu tiên `display_title`), `subject_title`, `lesson_title`, `origin`, `size_bytes`, `file_mtime`, `trashed_at`, `url`. Trả thêm `counts: {global, subject, lesson}` |
| `POST /api/library/upload` | `multipart`: `file` (1 hoặc nhiều), `scope`, `subject_id?`, `lesson_code?`, `title?`. Trả danh sách mục đã tạo. Quy tắc: đuôi cho phép `md, txt, pdf, png, jpg, jpeg, webp, gif` (KHÔNG cho `svg`, `html`, tệp thực thi); kiểm tra magic bytes cho pdf/ảnh; `md/txt` phải giải mã UTF-8; tối đa 25 MB/tệp, 200 MB tổng thư viện upload mỗi lần; tên tệp làm sạch (giữ chữ có dấu, bỏ `/ \ : * ? " < > |` và ký tự điều khiển, chặn `..`, cắt 120 ký tự); trùng tên thì thêm hậu tố `-2`, `-3`; ghi nguyên tử (tmp + `os.replace`, fallback FUSE như `export.py`); tạo thư mục đích nếu chưa có; `origin='upload'` |
| `POST /api/library/notes` | JSON `{scope, subject_id?, lesson_code?, title, content_md}` -> tạo tệp `.md` (tên từ tiêu đề), `origin='note'`; `content_md` <= 1 MB |
| `PATCH /api/library/{id}` | `{display_title?, is_default?}`. `is_default` chỉ hợp lệ ở tầng `lesson`, đảm bảo mỗi bài tối đa 1 mặc định (bỏ cờ của mục khác trong cùng bài). Đổi tên chỉ đổi `display_title` trong DB, KHÔNG đổi tên tệp trên đĩa |
| `DELETE /api/library/{id}` | Xóa MỀM: chuyển tệp sang `courses/_trash/<YYYYMMDD_HHMMSS>/<rel_path cũ>`, đặt `trashed_at`, `trash_rel_path`. Không xóa hẳn qua web |
| `POST /api/library/{id}/restore` | Chuyển về `rel_path` cũ (nếu trùng tên thì thêm hậu tố và báo trong phản hồi), xóa `trashed_at` |

Mọi đường dẫn đích phải qua `resolve_safe_file`/kiểm tra thư mục gốc (chặn `..`, symlink, tuyệt đối). `GET /api/files/{path}` phải từ chối tệp nằm trong `_trash/`. Lỗi theo định dạng `{"error":{code,message}}` tiếng Việt.

### 3.4 API Bảng viết
Chỉ áp dụng cho câu `constructed`/`lab` và lượt `in_progress` (lượt đã nộp: GET được, PUT trả `409 CONFLICT`).

| Endpoint | Việc |
| :--- | :--- |
| `GET /api/attempts/{id}/answers/{qid}/board` | `{exists, rev, images_rev, pages, items_count, updated_at, doc}`; chưa có thì `exists=false`, `doc=null` |
| `PUT /api/attempts/{id}/answers/{qid}/board` | Body `{base_rev, doc}`. `base_rev` = rev client đang giữ (0 nếu chưa có). Nếu `base_rev` != rev hiện tại -> `409 CONFLICT` kèm `{server:{rev, updated_at, doc}}` (KHÔNG ghi). Khớp -> ghi, tăng `rev`, trả `{rev, updated_at, pages, items_count}`. Kiểm tra `doc`: JSON object hợp lệ theo `specs/pnote.schema.json`-tương-đương (version 2, `pages` 1-20 trang, mỗi `item.k` thuộc 9 loại chuẩn, số điểm hợp lý), kích thước <= 5 MB, từ chối nếu quá; chuẩn hóa `current` vào đoạn hợp lệ. Cập nhật `answers.grade_status='answered'` khi `items_count>0` |
| `POST /api/attempts/{id}/answers/{qid}/board/images` | `multipart`: `page_count`, `page_1` ... `page_N` (PNG), kèm `rev` mà bộ ảnh tương ứng. Kiểm tra magic bytes PNG, <= 8 MB/trang, <= 20 trang. Thay THẾ nguyên tử mọi ảnh `source='board'` của câu đó (xóa tệp cũ, ghi `Q02_board_p1.png`...), đặt `boards.images_rev = rev`. Từ chối nếu `rev` > rev hiện tại |
| `GET /api/attempts/{id}` (mở rộng) | Mỗi `answers[]` thêm `board: {rev, images_rev, pages, items_count, updated_at} | null` |
| `POST /api/attempts/{id}/submit` (mở rộng) | Với mỗi câu có bảng viết: ghi `Q02_board.pnote` (từ `doc_json`) vào thư mục `*_attachments/` cùng các PNG; gói Markdown liệt kê PNG bảng viết ở mục "Tệp đính kèm" kèm chú thích "(bảng viết, trang n)". Nếu `items_count>0` mà `images_rev < rev` thì vẫn nộp nhưng trả `warnings:["board_images_stale:Q02"]` và ghi chú trong tệp xuất. Đếm bảng viết có nét như "đã làm" |

Ghi chú: ảnh PNG bảng viết do CLIENT vẽ ra rồi tải lên (server không render canvas).

### 3.5 Test `pytest` (thêm tệp mới, không sửa test cũ)
- `tests/test_migration_002.py`: nâng cấp DB 001 có dữ liệu (môn, bài, lượt, đính kèm) lên 002 không mất dữ liệu; chạy 2 lần không đổi.
- `tests/test_library_manage.py`: upload từng đuôi hợp lệ/không hợp lệ; tệp có đuôi `.pdf` nhưng nội dung không phải PDF bị từ chối; quá cỡ; tên tệp có dấu/ký tự lạ/`../`/tên trùng (hậu tố); đúng thư mục đích cho 3 tầng; ghi note `.md`; `PATCH` đổi tên và đặt mặc định (chỉ 1 mặc định mỗi bài, từ chối ở tầng khác); xóa mềm chuyển tệp vào `_trash/`, `GET /api/files` từ chối; khôi phục (kể cả khi trùng tên); importer bỏ qua `_trash/`, không ghi đè `display_title`, giữ `origin`; `GET /api/library?lesson_key=...&with_parents=1` trả đủ 3 tầng + `counts`; tìm `q` không phân biệt dấu.
- `tests/test_boards.py`: GET khi chưa có; PUT lần 1; PUT với `base_rev` sai -> 409 và không ghi; PUT hợp lệ tăng rev; doc quá 5 MB, `k` lạ, quá 20 trang bị từ chối; lượt đã nộp thì PUT -> 409; câu MCQ -> `400`; thay thế ảnh bảng viết (số trang giảm thì tệp thừa bị xóa); `images_rev`; nộp bài ghi `.pnote` + PNG vào đúng thư mục `*_attachments/` và gói Markdown liệt kê chúng; cảnh báo `board_images_stale`; bảng viết có nét được tính là "đã làm".
- Chạy lại toàn bộ: `pytest -q` phải pass (38 cũ + test mới).

Đạt khi: `pytest -q` pass hoàn toàn; `docs/API.md` có mục v2.1 mô tả đúng các endpoint trên; không endpoint cũ bị đổi hành vi.

---

## 4. Phase 2: Màn Làm bài — thanh câu hỏi dạng băng chuyền + khung tham khảo gọn

Chủ sở hữu tệp: `views/attempt.js`, `js/components/{carousel.js,refpane.js}`, `css/attempt.css` (mới, thêm vào `index.html`). Không đụng `js/wb/*` và `views/library.js`.

### 4.1 Tái cấu trúc để không dựng lại toàn bộ DOM
Dựng "khung" (rail, khung tham khảo, vùng câu hỏi) MỘT lần; đổi câu chỉ thay phần nội dung vùng câu hỏi. Chọn đáp án trắc nghiệm hay gõ chữ KHÔNG được làm mất vị trí cuộn của băng chuyền hay focus của ô soạn thảo. Tách logic đếm "đã làm", lưu nháp thành hàm thuần dễ kiểm.

### 4.2 Hàng điều hướng duy nhất ("rail")
Bỏ hoàn toàn thanh hành động cố định ở đáy (`.bottom-bar` trên màn này) và hàng chip riêng cùng nút lưới "chọn nhanh". Thay bằng MỘT hàng, nằm ngay trên thẻ câu hỏi (cột phải; trên điện thoại là đầu cột duy nhất), `position: sticky` ngay dưới thanh trên cùng:

```text
[‹]  ·  Q01  [ Q02 ]  Q03  Q04  ·  Nộp bài  ·  [›]
      (mờ)   (chính)  (mờ)  (mờ)     (ẩn, trượt tới mới thấy)
```
- Phần giữa là băng chuyền cuộn ngang: `scroll-snap-type: x mandatory`, `scroll-snap-align: center`, ẩn thanh cuộn, đệm hai đầu để phần tử đầu/cuối cũng căn giữa được.
- Các mục theo thứ tự: Q01...Qn, rồi mục cuối "Nộp bài" (nút dạng viên thuốc, màu nhấn, icon dấu tích). Mục "Nộp bài" là một "tab" thật: chỉ thấy khi trượt qua câu cuối.
- Hiệu ứng mờ: mặt nạ gradient hai mép (`mask-image: linear-gradient(90deg, transparent, #000 18%, #000 82%, transparent)`) và độ mờ/độ thu nhỏ theo khoảng cách tới tâm: JS đặt biến `--d` (0 tại tâm, 1 liền kề, kẹp tối đa 2) trong `requestAnimationFrame` khi cuộn; CSS dùng `opacity: calc(1 - var(--d) * .45)` và `transform: scale(calc(1 - var(--d) * .12))`. Tôn trọng `prefers-reduced-motion` (tắt scale, giữ độ mờ).
- Mục ở tâm là mục "hiện tại". Khi cuộn dừng (`scrollend`, dự phòng timeout ~120 ms), nếu mục ở tâm đổi: lưu nháp câu cũ, rồi chuyển nội dung vùng câu hỏi sang câu đó. Chạm vào một mục thì cuộn mượt để căn giữa mục ấy. Cờ "đang cuộn do mã" để không sinh vòng lặp sự kiện.
- Nút `‹` và `›` (44px, chỉ icon, `aria-label` "Câu trước", "Câu sau") nằm trong cùng hàng: cuộn băng chuyền sang mục liền kề; `‹` vô hiệu ở Q01, `›` vô hiệu ở mục "Nộp bài". Phím mũi tên trái/phải (khi không ở trong ô nhập) cũng làm việc đó.
- Trạng thái chip: đã làm (viền/màu thành công), chưa làm, câu đang chọn (nền nhấn). Chip tự luận có chấm nhỏ khi có bảng viết hoặc ảnh.
- Nội dung vùng câu hỏi đổi bằng hoạt ảnh trượt ngang ngắn (~180 ms) theo hướng thay đổi chỉ số; tắt khi `prefers-reduced-motion`.
- Khi "Nộp bài" ở tâm: vùng nội dung hiện tab Tổng kết gồm số câu đã làm/tổng, danh sách chip các câu CHƯA làm (bấm để nhảy tới câu đó), nút lớn "Nộp bài" (dùng lại hộp xác nhận hiện có), và nếu có bảng viết cần xuất ảnh thì tự gọi bước xuất ảnh (Phase 3) trước khi gọi `submit`, kèm trạng thái tiến độ ("Đang xuất ảnh bảng viết 2/3...").
- Cấu trúc tiếp cận: băng chuyền là `role="tablist"`, mỗi mục `role="tab"` với `aria-selected`; vùng nội dung `role="tabpanel"`.
- Đồng hồ, "x/y câu", chip trạng thái lưu giữ ở thanh trên cùng như hiện tại (không nhét vào rail).

### 4.2b Hành vi cần chốt khi viết mã
- Không dựng lại rail mỗi lần `draw`; chỉ cập nhật class/dataset.
- Rail không che nội dung: `scroll-margin-top`/đệm cho vùng câu hỏi để tiêu đề câu không bị rail đè khi cuộn.
- iOS Safari: kiểm tra scroll-snap + `scrollend` (thiếu thì dùng timeout), không giật khi vuốt nhanh.

### 4.3 Khung tham khảo `RefPane` (dùng chung cho Làm bài và Bảng viết)
Thay cột trái hiện có (tab Bài giảng | Tài liệu) bằng thành phần dùng lại `js/components/refpane.js`:
- Tab: `Đề bài` (chỉ hiện khi dùng trong Bảng viết, mục 5.4) | `Bài giảng` | `Tài liệu` (gộp 3 tầng: bài > môn > chung, mỗi nhóm có tiêu đề nhỏ; lấy bằng `GET /api/library?lesson_key=...&with_parents=1`; bấm mục thì xem ngay TRONG khung, không mở modal; có nút mở tab mới).
- Khung "cố định": giữ nguyên khi cuộn phần câu hỏi (`position: sticky`, cao `calc(100dvh - chiều cao header - rail)`), tự cuộn nội bộ.
- Vị trí neo thích ứng:
  - Viewport >= 900px và nằm ngang: neo TRÁI, kéo thanh chia để đổi bề rộng.
  - Còn lại (điện thoại, máy tính bảng đứng): neo TRÊN, kéo thanh chia lên/xuống để đổi chiều cao.
  - Nút trong tiêu đề khung để đổi tay giữa neo Trái/Trên.
- Điểm bám (snap) khi thả thanh chia: `Thu gọn` (chỉ còn thanh tiêu đề), `1/3`, `1/2` (nửa màn hình), `2/3`, `Toàn khung`. Có 3 nút chip nhanh `1/3 · 1/2 · Thu gọn` trong tiêu đề khung. Thanh chia kéo được bằng chuột VÀ cảm ứng/bút (Pointer Events, `touch-action: none` trên tay nắm, vùng chạm >= 44px dù hình vẽ mảnh); bàn phím: mũi tên đổi kích thước theo bước, `Enter` luân phiên các điểm bám; `role="separator"` kèm `aria-valuenow`.
- Ghi nhớ theo thiết bị trong `localStorage` (try/catch): neo, điểm bám, tab đang mở. Thay thế khóa `lms_split_left_pct` cũ (đọc giá trị cũ một lần để di cư).

Đạt khi (mục 4): rail hoạt động đúng trên chuột, cảm ứng (kiểm tra bằng giả lập viewport 375x812 và 820x1180), bàn phím; trượt tới câu nào thì nội dung chuyển theo câu đó, hai bên mờ dần; mục "Nộp bài" chỉ thấy khi trượt qua câu cuối và mở tab Tổng kết; không còn thanh đáy; đổi câu không mất focus/cuộn; RefPane đổi được 1/3, 1/2, thu gọn, kéo bằng cảm ứng, đổi neo Trái/Trên, trạng thái nhớ qua tải lại.

---

## 5. Phase 3: Bảng viết (Writeboard) viết lại gọn, khóa trang A5, tự lưu + đồng bộ nháp

Chủ sở hữu tệp: `frontend/js/wb/{model.js,canvas.js,toolbar.js,store.js,ui.js}`, `css/board.css` (mới). Điểm tích hợp với `attempt.js` là hai hàm xuất từ `wb/ui.js`: `mountBoardTab(el, ctx)` và `openBoard(ctx)` (Phase 2 gọi, Phase 3 cung cấp; viết bản giả trước để hai Phase chạy song song). `ctx = {attemptId, qid, question, lesson, refPaneFactory, onChange}`.

### 5.1 Vị trí trong màn Làm bài
Với câu `constructed`/`lab`, vùng trả lời có 3 tab nhỏ (chip phân đoạn): `Soạn thảo` | `Bảng viết` | `Ảnh đính kèm`. Dữ liệu cũ (Markdown + ảnh chụp) giữ nguyên. Tab `Bảng viết` hiện hình thu nhỏ trang 1 (nếu có), số trang, thời điểm sửa, nút lớn "Mở bảng viết". Mở bảng viết = lớp phủ toàn màn hình (mục 5.4), KHÔNG nhúng canvas nhỏ vào trang.

### 5.2 Mô hình dữ liệu (module thuần, KHÔNG đụng DOM, test được)
- Giữ ĐÚNG định dạng `.pnote` v2 và các hằng số trong `docs/PNOTE_NOTES.md` của repo cũ (9 loại `k`: stroke, line, arrow, rect, ellipse, text, image, ruler, protractor; `h` là bút dạ quang; làm tròn điểm 2 chữ số, áp lực 3 chữ số; `MAX_UNDO=200`; `HOLD_MS=550`; `PX_PER_CM=96/2.54`; độ rộng nét theo lực `w*(0.35+1.3*p)`; làm mượt `smooth=0.35`; tẩy theo nét, một lần kéo là một bước Undo). Đọc ngược được v1 (một trang). Phải mở/ghi được cặp với `NoteStudio.py` (khóa `meta` lạ ở gốc bị Desktop bỏ qua an toàn).
- `meta` ở gốc tài liệu thêm: `{lesson_key, question_id, page: {format: "A5"|"free", orientation: "portrait"|"landscape", w, h}}`.
- Khổ A5 khóa trang: 148 x 210 mm ở 96 dpi => `w=559, h=794` (dọc) hoặc `794 x 559` (ngang). Đây là tọa độ logic (đơn vị px CSS) của trang; thước/thước đo góc dùng `PX_PER_CM` nên số đo ra đúng kích thước thật.
- Chế độ trang: `A5 dọc` (mặc định), `A5 ngang`, `Tự do (vô hạn)` (chế độ cũ). Đổi khổ khi trang đã có nội dung thì hỏi xác nhận.

### 5.3 Hành vi trang A5 (khóa)
- Trang hiện như một tờ giấy có bóng nhẹ giữa vùng nền; nền trang chọn trong 4 màu cũ (Trắng mặc định, Kem, Xám nhạt, Đen than) và 4 mẫu (Trơn, Lưới, Chấm, Dòng kẻ); lưới/dòng kẻ ở bước 32 px (chỉ vẽ khi hiển thị >= 7 px).
- Khóa trang: không cuộn/kéo trang ra ngoài vùng xem hợp lý; đặt vừa bề rộng khi mở; nội dung được CẮT theo mép trang khi vẽ và khi xuất ảnh; chỉ cho bắt đầu nét vẽ trong trang; khi di chuyển đối tượng, khung bao không rời hẳn khỏi trang. Zoom 50%–400%, chụm hai ngón để zoom, hai ngón để cuộn, `Ctrl`+lăn chuột để zoom, nút "Vừa trang" và "100%".
- Nhiều trang (tối đa 20): điều hướng `‹ 2/3 ›` trong thanh công cụ, nút thêm trang mới, nhân đôi, xóa (xác nhận). Không dùng dải ảnh thu nhỏ bên trái (để gọn); chấm tròn nhỏ báo trang, vuốt ngang bằng hai ngón hoặc nút để đổi trang.
- Chế độ "Chỉ bút" (tùy chọn, nhớ theo thiết bị): chỉ `pointerType === 'pen'` mới vẽ; ngón tay dùng để cuộn/zoom (chống chạm nhầm bằng lòng bàn tay). Chuột và cảm ứng thông thường vẽ bình thường khi tắt chế độ này.

### 5.4 Lớp phủ "Chế độ viết" (bố cục gọn)
```text
┌ Q02 · Trang 2/3 ·  [Đã đồng bộ]                      [Xuất ảnh] [Đóng] ┐  <- header mỏng 40-44px
├───────────────┬─────────────────────────────────────────────────────┤
│ RefPane        │                                                     │
│ [Đề bài|Bài   │            tờ A5 (khóa), cuộn/zoom trong vùng        │
│  giảng|Tài     │                                                     │
│  liệu]         │                                                     │
├───────────────┴─────────────────────────────────────────────────────┤
│ ‹ [Chọn][Bút][Dạ][Tẩy][Hình][Chữ][Thước][Góc] | ●●●●●● | ━ 3 | ◐ | ↶ ↷ | ‹2/3› + │  <- 1 tầng, trượt ngang
└─────────────────────────────────────────────────────────────────────┘
```
- Dùng lại `RefPane` (mục 4.3) với tab `Đề bài` mặc định: đề câu hỏi luôn xem được khi viết; neo Trái hoặc Trên, các điểm bám 1/3, 1/2, thu gọn, kéo bằng cảm ứng; nhớ theo thiết bị. Trên điện thoại đứng: RefPane neo Trên và thu gọn mặc định còn thanh tiêu đề, kéo xuống để mở.
- Header: chip câu, số trang, chỉ báo lưu (mục 5.6), nút "Xuất ảnh" (xem 5.7), nút Đóng. Không có chrome thừa khác.
- **Thanh công cụ MỘT TẦNG, trượt ngang** nằm ở đáy (vùng ngón cái), cao ~52px, `overflow-x: auto; scroll-snap-type: x proximity`, mép trái/phải có gradient mờ báo còn nội dung, KHÔNG xuống dòng, KHÔNG bảng phụ nhiều hàng. Thứ tự các nhóm, ngăn cách bằng vạch mảnh:
  1. Công cụ: Chọn, Bút, Dạ quang, Tẩy, Hình (một nút nhóm: bấm lại để luân phiên Đường / Mũi tên / Chữ nhật / Elip và hiện biểu tượng hiện tại), Chữ, Thước, Thước đo góc.
  2. Màu: 9 ô màu chuẩn (`#25283a, #e11d48, #f97316, #eab308, #16a34a, #0ea5e9, #2563eb, #7c3aed, #ffffff`) + tối đa 6 màu gần đây.
  3. Chỉnh nét NGAY TRONG HÀNG: nút bước `−  3  +` cho độ dày (kéo/nhấn giữ để đổi nhanh), nút độ mờ vòng tròn (3 mức: 100/60/35%), công tắc "Tô nền" khi công cụ là Hình, nút "Đậm" khi công cụ là Chữ. Các điều chỉnh tự đổi theo công cụ đang chọn (nhóm chỉnh nét chỉ hiện mục liên quan) và áp ngay vào đối tượng đang chọn (gom thay đổi trong 0,8 s thành 1 bước Undo, giữ quy tắc bút dạ quang).
  4. Hoàn tác / Làm lại.
  5. Trang: `‹ 2/3 ›`, `+` thêm trang, menu "Trang" (nhân đôi, xóa).
  6. Nút "Thêm" cuối hàng: một popover nhỏ duy nhất cho thứ ít dùng: khổ trang (A5 dọc/ngang/tự do), nền trang + mẫu, độ mượt nét, "Chỉ bút", "Vừa trang"/"100%", phím tắt.
- Công cụ đang dùng luôn được cuộn vào giữa tầm nhìn khi chọn bằng phím tắt; trên máy tính giữ phím tắt cũ (`V P H E L A R O T U I G`, `Space` kéo tạm, `[ ]` đổi cỡ, `Ctrl+Z/Y`, `Ctrl+9`, `Del`, `Esc`, `?` bảng phím tắt).
- Giao diện sáng/tối: nền quanh tờ giấy theo giao diện, nhưng tờ giấy giữ màu nền trang đã chọn.
- Vẽ bằng hai lớp canvas (lớp dưới cache nền + đối tượng tĩnh; lớp trên cho nét đang kéo, khung chọn, con trỏ tẩy), xử lý `devicePixelRatio`, `PointerEvent` + `getCoalescedEvents()` + `pressure`, `touch-action` chỉ khóa trên vùng canvas; chặn cuộn trang nền/kéo-làm-mới của trình duyệt khi đang vẽ; giữ yên cuối nét 550 ms thì nắn thẳng, `Shift` ép thẳng/vuông/góc 15°.
- Tuyệt đối không dùng `innerHTML` với dữ liệu người dùng (nội dung chữ trong item `text` vẽ bằng canvas).

### 5.5 Hình thu nhỏ và trạng thái
`wb/ui.js` cung cấp `renderPageThumb(doc, pageIndex, maxW)` -> dataURL nhỏ để hiện ở tab `Bảng viết` và ở màn Kết quả/Chờ chấm.

### 5.6 TỰ LƯU và ĐỒNG BỘ NHÁP (yêu cầu cốt lõi: mở ra vẫn còn nguyên)
Mô hình: bản nháp cục bộ tức thì + đồng bộ lên server có khóa lạc quan (`rev`).
- Cục bộ (`wb/store.js`): IndexedDB `lms_wb`, store `drafts` khóa `"<attemptId>:<qid>"` lưu `{doc, base_rev, dirty, saved_at, view:{page, zoom, scrollX, scrollY, tool, color, width, alpha}}` và store `backups` (giữ tối đa 3 bản bị thay thế). Ghi sau mỗi thao tác kết thúc (nhấc bút), chống dồn bằng ~600 ms. Nếu IndexedDB bị chặn thì dự phòng RAM và hiện cảnh báo, vẫn đồng bộ server bình thường.
- Server: `PUT .../board` với `base_rev`. Kích hoạt khi: rảnh ~2,5 s sau thay đổi cuối, tối đa mỗi 15 s khi đang vẽ liên tục, khi đóng bảng, khi `visibilitychange`→ẩn và `pagehide` (dùng `fetch(..., {keepalive:true})`; nếu tài liệu > ~60 KB thì bỏ qua vì giới hạn keepalive, bản cục bộ đã đủ và sẽ đồng bộ lần mở sau). Thử lại có lùi dần khi mất mạng; khi có mạng trở lại (`online`) tự đồng bộ.
- Khi MỞ bảng: tải bản server và bản cục bộ.
  - Chỉ có một bên -> dùng bên đó.
  - Cục bộ `dirty` và `base_rev` == rev server -> dùng cục bộ, đồng bộ lên.
  - Server `rev` > `base_rev` cục bộ (máy khác đã sửa) -> chọn bản có thời điểm sửa mới hơn làm bản chính, bản còn lại vào `backups`, hiện thanh thông báo một dòng "Bản từ thiết bị khác mới hơn (lúc HH:mm) đã được dùng. Khôi phục bản trên máy này", nút khôi phục áp bản từ `backups`.
  - Khôi phục luôn đúng trạng thái xem: trang hiện tại (`doc.current` đồng bộ qua server; zoom/cuộn/công cụ/màu chỉ cục bộ theo thiết bị).
- Chỉ báo trong header (một chip, chữ ngắn): `Đã đồng bộ`, `Đang đồng bộ...`, `Đã lưu trên máy` (chưa gửi được), `Ngoại tuyến`, `Xung đột`. `beforeunload` chỉ cảnh báo khi còn bản chưa được ghi ở CẢ hai nơi.
- Đồng bộ cả khi người dùng đóng lớp phủ rồi mở lại, đổi câu, tải lại trang, hoặc mở bài từ thiết bị khác (điện thoại ↔ laptop).

### 5.7 Xuất ảnh cho Gemini (Phương án B)
- `exportPagePng(doc, pageIndex, {scale: 2})` render đúng tờ A5 theo màu nền trang: 559x794 @2x = 1118x1588 (cạnh dài <= 1600 px). Chế độ "Tự do" thì lấy khung bao nội dung + lề 40 px, cạnh dài <= 1600 px, nền đặc.
- Nút "Xuất ảnh" ở header và bước tự động trước khi nộp bài (mục 4.2): vẽ mọi trang -> `POST .../board/images` (thay thế nguyên tử) -> `images_rev = rev`. Không tải lại nếu `images_rev == rev`. Hiện tiến độ và lỗi bằng toast kèm "Thử lại".
- Màn "Chờ chấm" (`review.js`) và "Kết quả" (`result.js`): hiển thị các PNG bảng viết (dùng `attachments` có `source='board'`) cùng ảnh chụp tay.

### 5.8 Test cho Phase 3
- Python: đã có ở Phase 1 (`tests/test_boards.py`).
- JS thuần (nếu host có Node, mục 2.3): `tests/js/*.test.mjs` chạy bằng `node --test tests/js/` cho các module KHÔNG đụng DOM: round-trip `.pnote` v2 (9 loại `k`, v1 → v2, khóa `meta` lạ), làm tròn số, `PAGE_FORMATS` A5 (559x794), cắt theo mép trang, undo/redo 200 bước, logic hợp nhất nháp (các trường hợp ở 5.6), tính chỉ số mục tâm của băng chuyền, xếp hạng điểm bám của RefPane. Nếu host không có Node: ghi rõ trong WORKLOG và viết các hàm này dưới dạng module thuần để chạy kiểm tra thủ công bằng trình duyệt headless.
- Trình duyệt headless (công cụ ở mục 2.3): kịch bản vẽ thật bằng sự kiện con trỏ trên canvas (nét, tẩy, hình, chữ, nhiều trang), đóng/mở lại bảng, tải lại trang, kiểm tra nét còn nguyên; mô phỏng hai "thiết bị" (hai context trình duyệt) để thử xung đột `rev`; mô phỏng mất mạng rồi có mạng.

Đạt khi: xem 5.4–5.7: mọi công cụ cũ dùng được; thanh công cụ đúng MỘT tầng, trượt ngang chọn/chỉnh được trên 375 px; tờ giấy A5 khóa đúng 559x794, nội dung bị cắt theo mép; tự lưu: vẽ -> đóng -> tải lại -> mở lại còn nguyên đúng trang và hình; đồng bộ chéo thiết bị hoạt động và xử lý xung đột như mô tả; PNG xuất ra 1118x1588, nền đúng, được server nhận và thay thế nguyên tử; bài nộp có bảng viết xuất đúng `.pnote` + PNG vào `*_attachments/` và gói Markdown liệt kê chúng.

---

## 6. Phase 4: Thư viện quản lý được (giao diện)

Chủ sở hữu tệp: `views/library.js` (mới), `css/library.css` (mới), phần Thư viện trong `views/subject.js`, tab Tài liệu trong `views/lesson.js`, `router.js`, `app.js` (thêm mục điều hướng), `api.js`, `icons.js`.

### 6.1 Trang Thư viện `#/library`
- Thêm mục "Thư viện" vào thanh điều hướng trên cùng (giữa Trang chủ và Đồng bộ).
- Điều khiển: ô tìm kiếm (gõ là lọc, trễ 250 ms, không phân biệt dấu), chip loại tệp (Tất cả · Markdown · PDF · Ảnh · Khác), phân đoạn phạm vi `Tất cả | Chung | Môn học | Bài học`. Chọn `Môn học` thì hiện ô chọn môn; chọn `Bài học` thì hiện ô chọn môn rồi ô chọn bài (phụ thuộc nhau). Trạng thái bộ lọc nằm trong chuỗi truy vấn của hash để chia sẻ/nạp lại được (`#/library?scope=lesson&subject=CHEM201&lesson=L01`).
- Danh sách nhóm theo tầng có tiêu đề + số lượng: "Dùng chung", "Môn học · <tên môn>", "Bài học · <mã bài> <tên bài>". Mỗi dòng: icon theo loại, tên hiển thị, đường dẫn rút gọn (`CHEM201 › L01 › materials`), dung lượng, ngày sửa, chip "Mặc định" (tầng bài), chip nguồn (`Tải lên`, `Ghi chú`).
- Hành động mỗi dòng (nút phụ gọn, menu `...` trên điện thoại): Xem (xem trước ngay trong trang: Markdown render an toàn, PDF `object` cao >= 65dvh, ảnh), Mở tab mới, Tải xuống, Đổi tên hiển thị, Đặt/bỏ mặc định (chỉ tầng bài), Xóa (chuyển vào thùng rác, có hộp xác nhận).
- Nút nổi "Thêm" (đáy phải trên điện thoại, nút trong tiêu đề trên máy tính) mở tờ tải lên: chọn phạm vi (mặc định theo bộ lọc hiện tại), chọn môn/bài khi cần, chọn nhiều tệp (kể cả từ camera/tệp trên điện thoại), tên hiển thị tùy chọn, thanh tiến độ từng tệp, báo lỗi theo từng tệp (sai đuôi, quá cỡ, nội dung không khớp). Tab thứ hai "Ghi chú Markdown": tiêu đề + ô soạn (tái dùng trình soạn Markdown và xem trước hiện có) -> `POST /api/library/notes`.
- Tab "Thùng rác": liệt kê mục đã xóa mềm, nút Khôi phục (báo nếu phải đổi tên do trùng). Không có xóa hẳn qua web; ghi chú ngắn "Xóa hẳn: xóa thư mục `courses/_trash/` thủ công".
- Trạng thái rỗng, đang tải, lỗi theo chuẩn của app (nút "Thử lại"). Mọi chuỗi từ DB/đĩa đi qua `escapeHtml`.

### 6.2 Tích hợp vào các màn khác
- Trang **Môn học**: tab "Thư viện" hiện đủ 3 tầng: Chung, Môn, và nhóm theo từng bài (tầng 3), mỗi nhóm có đếm; liên kết "Quản lý trong Thư viện" mở `#/library` đã lọc sẵn theo môn.
- Trang **Bài học**: tab "Tài liệu" gộp 3 tầng (Bài này / Môn học / Dùng chung) bằng `with_parents=1`; nút "Thêm tài liệu cho bài này" mở tờ tải lên đã chọn sẵn phạm vi bài; liên kết "Quản lý trong Thư viện".
- `RefPane` (mục 4.3) dùng cùng nguồn dữ liệu.
- Thanh điều hướng/Trang chủ: không bắt buộc thêm gì khác ngoài mục "Thư viện".

Đạt khi: quản lý được tài liệu theo đúng 3 tầng (tải lên, ghi chú, đổi tên hiển thị, đặt mặc định, xóa mềm, khôi phục, tìm/lọc), lọc theo môn rồi theo bài hoạt động và nhớ trong URL; Môn học và Bài học hiện đủ 3 tầng; làm việc tốt ở 375px và 1280px.

---

## 7. Phối hợp nhiều agent (nếu dùng Orchestrator)

Sau khi Phase 1 đóng băng (`docs/API.md` v2.1), Phase 2, 3, 4 độc lập về tệp và có thể giao cho 3 tác tử chạy song song (xem "chủ sở hữu tệp" của từng Phase). Quy tắc tránh xung đột:
- Chỉ Phase 2 sửa `views/attempt.js`; Phase 3 cung cấp `mountBoardTab`/`openBoard` qua `wb/ui.js` (bản giả ở đầu); Phase 4 không đụng `attempt.js`.
- `icons.js`, `api.js`, `index.html` (thêm `<link>` CSS), `router.js`: mỗi Phase chỉ THÊM mục mới ở cuối khối của mình, không sắp xếp lại; tác tử cuối cùng gộp rồi chạy lại test.
- Một tác tử "tích hợp" chạy cuối (Phase 5), không viết tính năng mới.

---

## 8. Phase 5: Kiểm chứng đầu-cuối, tài nguyên, báo cáo

1. `pytest -q` toàn bộ (và `node --test tests/js/` nếu có Node).
2. Dựng bản dev: `docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d --build` (dùng `./data-dev`, `./drive_data_dev`; dừng bản production nếu chiếm cổng 8201, và khôi phục sau cùng).
3. Kịch bản E2E bằng trình duyệt headless trên `http://127.0.0.1:8201` ở 3 viewport (375x812, 820x1180, 1280x800), dán kết quả từng bước:
   - Import `docs/sample_courses`, mở bài, bắt đầu lượt.
   - Làm bài: trượt băng chuyền tới câu 2, nội dung đổi theo; mờ hai bên; mục "Nộp bài" ẩn cho tới khi trượt qua câu cuối; nút `‹ ›` và phím mũi tên; không còn thanh đáy.
   - RefPane: đổi 1/3 → 1/2 → thu gọn, kéo bằng chạm, đổi neo Trái/Trên, tải lại vẫn nhớ.
   - Bảng viết: mở, vẽ (bút, dạ quang, tẩy, hình, chữ, thước), thêm trang, đóng, tải lại, mở lại còn nguyên; thanh công cụ trượt ngang một tầng ở 375px; A5 đúng 559x794; "Xuất ảnh" ra 1118x1588.
   - Đồng bộ chéo thiết bị (2 context): sửa ở A, mở ở B thấy bản mới; xung đột; mất mạng → có mạng.
   - Nộp bài → tệp `.md` + `*_attachments/` (PNG bảng viết + `.pnote`) trong `drive_data_dev`; dán JSON chấm; màn Kết quả hiện ảnh bảng viết.
   - Thư viện: tải lên (md, pdf, ảnh), tải tệp sai đuôi (bị từ chối), ghi chú Markdown, đổi tên hiển thị, đặt mặc định, xóa mềm, khôi phục, tìm/lọc theo môn rồi theo bài; chạy lại Import không ghi đè tên hiển thị.
4. Kiểm tra tiền tố: `curl http://127.0.0.1:8201/lms/api/health` và (nếu curl được) URL Tailscale `/lms` và `/lms/`; tải đủ CSS/JS mới.
5. Thử migration 002 trên bản sao `data/lms.db` thật (đã qua 001): báo số dòng trước/sau.
6. Tài nguyên: `docker stats --no-stream` (RAM << 768 MB), kích thước image, kích thước `frontend/` (không thêm thư viện nặng), thời gian tải trang đầu.
7. Lưu ảnh chụp màn hình các màn chính (Làm bài, Bảng viết, Thư viện; 3 viewport) vào `docs/screens/` (PNG nén, mỗi ảnh <= 300 KB) và commit để tôi xem.
8. Dọn dẹp và khôi phục: dừng/xóa container dev, xóa `data-dev`, `drive_data_dev`, venv/chromium tạm; production về đúng trạng thái ban đầu; working tree sạch.

## 9. Báo cáo cuối (ngắn gọn, và cập nhật `docs/WORKLOG.md` mục "Vòng 2 (ui2)")

1. Tệp tạo/sửa theo Phase (tóm tắt).
2. Dòng tóm tắt `pytest -q` (và `node --test` nếu có) lấy từ lần chạy thật; kết quả E2E từng bước đạt/không đạt kèm viewport.
3. Danh sách ảnh trong `docs/screens/`.
4. Điều tôi cần làm tay: lệnh `git push`, xử lý `--allow-other` cho rclone (đã nêu ở WORKLOG) để container production ghi được `drive_data`, bất kỳ chỗ nào bạn chưa kiểm chứng được (ví dụ cảm ứng thật trên iOS/Android, bút cảm ứng thật, `scrollend` trên Safari).
5. Mọi chỗ làm khác đặc tả này và lý do; mọi thứ chưa làm được.

## 10. Ngoài phạm vi vòng này
Xóa hẳn tài liệu qua web; chèn ảnh vào trang bảng viết (vẫn phải đọc/vẽ/lưu giữ item `image` có sẵn trong `.pnote`); sắp xếp lại thứ tự trang bằng kéo-thả; đăng nhập/phân quyền; thông báo Telegram; di cư lịch sử điểm từ Google Sheet cũ.
