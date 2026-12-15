# Prompt Antigravity — lms-hub v3: Workspace STEM, Tổng quan câu hỏi, Tài liệu thông minh

Nguồn: repo `kohi-ng/lms-hub`, nhánh `main`, commit `205b845` · đặc tả `lms-hub-workspace-upgrade-spec-v2.md` · soạn ngày 15/12/2026.

## Phần A — Phân tích và chọn lọc

### A1. Đã có ở `205b845` (không làm lại)

| Ý trong đặc tả | Hiện trạng trong code | Việc còn lại |
| --- | --- | --- |
| Tỷ lệ cột tài liệu `1/3`, `1/2`, Thu gọn, kéo chia cột | `RefPane` có 5 nấc, Pointer Events, đổi neo Trái/Trên, lưu localStorage | Chỉ thêm phím `Ctrl+\` |
| Auto-save | `scheduleAutosave` 1,5 s + nháp localStorage + chip “Đã lưu” | Thêm giờ lưu, `Ctrl+S`, thử lại khi có mạng |
| Đa tab tài liệu | 2 tab cố định (Bài giảng, Tài liệu) | Có lỗi thật: bấm đổi tab là mất tài liệu đang xem (`previewItem = null`). Làm tab tài liệu động |
| Bảng viết A5, IndexedDB, xuất PNG | Hoàn chỉnh (ui2 Phase 3) | Chỉ nâng thanh công cụ (Phase 7) |
| Scratchpad vẽ nhanh | Trùng tab Bảng viết | Bỏ |
| Thẻ `<u>` an toàn XSS | DOMPurify profile html đã cho qua `<u>` | Chỉ thêm kiểm thử |
| Báo lỗi KaTeX | `throwOnError:false` đã hiện đỏ tại chỗ | Thêm bộ đếm lỗi và tô nổi |

### A2. Nhận, điều chỉnh, bỏ

| Ý trong đặc tả | Quyết định | Lý do |
| --- | --- | --- |
| CodeMirror 6 / Tiptap | **Bỏ**. Nâng cấp `<textarea>` bằng module tự viết | Dự án cấm bundler và framework; CM6 là hàng chục gói ESM. Textarea gõ Telex/VNI trên điện thoại ổn định hơn contenteditable và giữ nguyên Undo gốc |
| Bảng thật dạng widget | **Điều chỉnh**: bộ chọn lưới, Tab nhảy ô, nút căn bảng, mẫu bảng ICE | Widget lồng trong textarea không khả thi. Kết quả vẫn là Markdown chuẩn nên server và Gemini đọc được |
| `mathjs` | **Bỏ**, tự viết bộ tính khoảng 300 dòng | mathjs trên 600 KB; chỉ cần vài hàm. Tự viết thì không `eval` và test được bằng `node --test` |
| IndexedDB cho nháp văn bản | **Bỏ** | localStorage đã đủ cho văn bản; IndexedDB giữ cho bảng viết |
| Menu công thức Miller 3 cột | **Nhận**; điện thoại thu thành 1 cột “đi sâu” | 3 cột không vừa 375 px |
| JSON `sections` cho bài giảng | **Bỏ đổi schema**. Mục lục suy từ heading Markdown | `lecture.md` mẫu đã có `## 1. …`; cách này dùng được cho cả tài liệu tải lên mà không đụng importer, DB, API |
| `mhchem` | **Nhận** | KaTeX 0.16.11 có sẵn bản contrib |
| Hộp công cụ nổi hút 4 cạnh | **Nhận, làm cuối**, chỉ khi viewport ≥ 700 px | Điện thoại giữ thanh đáy một tầng đã kiểm chứng ở 375 px |
| Zen mode | **Nhận** | Không xung đột kiến trúc |

### A3. Thiết kế nút “Tổng quan câu hỏi”

- Vị trí: ngoài cùng bên phải thanh chuyển câu, sau mũi tên “Câu sau”, ngăn bằng một vạch mảnh. Cùng kích thước 44 px và cùng nét viền với các nút `.q-rail-arrow` và nút cửa sổ ở đầu `RefPane`.
- Icon mới `windowGrid`: khung bo góc chia 4 ô, cùng họ nét với `panelTop` (viewBox 24, stroke 2, bo tròn).
- Máy tính: popover neo dưới nút, rộng tối đa 600 px, cuộn bên trong. Điện thoại (dưới 700 px): bottom sheet có nền mờ. Cả hai đều không đẩy bố cục.
- Nội dung: lưới thẻ cho **mọi câu**. Mỗi thẻ có mã câu, loại, điểm, trích đề (render KaTeX 2 dòng), trạng thái Chưa làm / Đã làm / Đang xem, biểu tượng có bài gõ / bảng viết / ảnh, và đúng-sai nếu là trắc nghiệm ở chế độ luyện tập. Thẻ cuối “Tổng kết và nộp bài”. Bộ lọc nhanh Tất cả / Chưa làm / Đã làm / Có bảng viết, ảnh.
- Chạm thẻ là nhảy câu và đóng popup. Phím tắt `Alt+Q`, `Esc` đóng, mũi tên di chuyển giữa các thẻ. Popup tự cập nhật khi đang mở.

### A4. Thứ tự làm

| Phase | Nội dung | Rủi ro |
| --- | --- | --- |
| 1 | Popup tổng quan câu hỏi | Thấp |
| 2 | Lõi soạn thảo STEM: B/I/U, Tab, ghép ngoặc, xem trước trực tiếp, dán ảnh, Ctrl+S | Trung bình |
| 3 | Máy tính inline + mhchem | Thấp |
| 4 | Menu công thức 3 cột, tab-stop, chèn bảng | Trung bình |
| 5 | Cột tài liệu: tab động, mục lục, tìm kiếm, `Ctrl+\` | Trung bình |
| 6 | Zen mode toàn màn hình | Thấp |
| 7 | Hộp công cụ bảng viết nổi (tùy chọn) | Cao: chạm vào canvas |
| 8 | E2E, ảnh chụp, tài liệu | Thấp |

---

## Phần B — ĐẶC TẢ TRIỂN KHAI (nguyên văn)

# NHIỆM VỤ: lms-hub v3 — Tổng quan câu hỏi, Soạn thảo STEM, Tài liệu thông minh

Xuất phát từ `main` tại commit `205b845`. Hợp đồng API ở `docs/API.md`, nhật ký ở `docs/WORKLOG.md`, kế hoạch vòng trước ở `docs/UI2_PLAN.md`. Làm tuần tự theo Phase; chỉ sang Phase sau khi Phase trước đạt mọi mục “Đạt khi”.

- Nhánh: `feat/ui3-workspace`. Không đổi backend, DB, API.
- Stack: HTML/CSS/JS ES modules thuần, không bundler, không framework, không CDN lúc chạy, 0 emoji. Thư viện ngoài duy nhất thêm: `frontend/vendor/katex/mhchem.min.js` (`katex@0.16.11`, kèm SHA-256).
- Phím tắt: `Alt+Q` tổng quan câu, `Alt+P` xem trước, `Alt+M` menu công thức, `Alt+Z` Zen, `Ctrl+\` ẩn/hiện cột tài liệu, `Ctrl+F` tìm trong `.ref-pane`, `Ctrl+S` lưu ngay, `Ctrl+B/I/U` định dạng, `Ctrl+M` / `Ctrl+Shift+M` công thức inline/khối, `/=` và `==` máy tính, `Alt+Shift+F` căn bảng.
- Chi tiết từng Phase (Phase 0 → Phase 8) theo đúng yêu cầu trong phiên làm việc ngày 15/12/2026.
