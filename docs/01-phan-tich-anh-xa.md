# lms-hub: ánh xạ từ GAS (kohi-ng/lms-workspace-gas) sang SQLite + /app/drive_data

Nguồn đã đọc: `MASTER_SPEC.md` (v2.1 + nâng cấp v2.2), `gas/Config.gs`, `gas/Setup.gs`, `gas/Scoring.gs`, `gas/GradingBridge.gs`, `specs/LMS_GEMINI_SKILL.md`, bảng WORKLOG.

## 1. Hợp đồng nghiệp vụ GAS cần giữ nguyên

| Hạng mục | Quy tắc cũ | Ghi chú cho bản mới |
| :--- | :--- | :--- |
| `lesson.json` v1.1 | `subject_id`/`lesson_id` khớp tiền tố thư mục; `questions[]` kiểu `mcq`/`constructed`; `grading` ẩn khỏi học sinh | Giữ làm định dạng import. Nhờ vậy Gemini Gem Skill (`LMS_GEMINI_SKILL.md`) vẫn soạn bài được |
| Rubric | Tổng `rubric[].points` == `points` của câu | Giữ, lỗi thì bỏ bài đó và ghi log |
| `lesson_key` | `SUBJECT::LESSON` (VD `CHEM201::L01`) | Giữ, vì JSON chấm của Gemini dùng khóa này |
| JSON chấm (mục 5.4) | `results[].criteria_breakdown` đúng số lượng, đúng thứ tự rubric | Giữ nguyên, port `validateAndNormalizeImport_` |
| Chống gian lận điểm | Server ghi đè `criterion`/`max_score`, kẹp `[0,max]`, làm tròn 0.25, tự tính tổng | Giữ nguyên |
| Trạng thái bài | `completed` khi có ít nhất 1 lượt mọi câu `graded`; `best_score` = lượt hoàn tất cao nhất | Chuyển thành VIEW SQL thay vì cột lưu sẵn |
| Lượt làm | `attempt_no` tăng theo bài; nộp lại cùng lượt thì ghi đè | `LockService` thành `BEGIN IMMEDIATE` |
| TC-17 (Phương án B) | Gemini web không đọc ảnh nhúng trong Doc, chỉ đọc tệp ảnh rời hoặc ảnh đính kèm chat | Ảnh bài làm là tệp riêng trong thư mục đính kèm, không nhúng vào Markdown |

## 2. Ánh xạ dữ liệu

| GAS | SQLite mới | Thay đổi |
| :--- | :--- | :--- |
| Tab `Subjects` | `subjects` | Bỏ cột cache `total_lessons`/`completed_lessons`/`avg_score`, tính bằng view `v_subject_stats` |
| Tab `Lessons` | `lessons` | Bỏ `folder_id`, `lesson_json_id`, `status`, `best_score`; thêm `lecture_md`, `content_hash`; tiến độ lấy từ `v_lesson_progress` |
| `lesson.json` → `questions[]` | `questions` + `mcq_options` + `rubric_criteria` | Chuẩn hóa. `explanation`, `reference_solution`, `is_correct` chỉ ở server |
| `resources_json` + tab `Library_Files` | `resources` (`scope` = `global`/`subject`/`lesson`) | Ba tầng thư viện của v2.2 thành một bảng. Mất `gdoc`/`gslides`/`folder_id` |
| Tab `Submissions` (1 dòng/câu/lượt) | `attempts` + `answers` + `answer_criteria` + `attachments` | Tách lượt, câu trả lời, điểm theo tiêu chí, tệp đính kèm |
| `ai_feedback_json` | `answers.ocr_transcript/overall_feedback/next_hint` + `answer_criteria` | Không còn blob JSON |
| `attempt_NN.json` trên Drive | Bỏ, `attempts` là nguồn chân lý | Thay bằng tệp Markdown xuất ra `submissions/` |
| Google Doc `Grading_Pack_*` | Tệp `.md` tự chứa trong `submissions/<MaMon>/` | Đúng yêu cầu mục 3 |
| `grades/grade_attempt{NN}.json` và Doc `GRADE_RESULT__*` (Auto-Inbox kênh 1, 2) | `reviews/<MaMon>/*.json`, nút quét | Chỉ còn một kênh tệp. Kênh dán thủ công thành luồng chính |
| `boards/*.pnote`, `*.png` (Writeboard) | `attachments` (ảnh chụp/tải lên) | Writeboard canvas nằm ngoài phạm vi lần này. Bản tự luận mới là trình soạn Markdown + ảnh chụp |
| Tab `Sync_Logs` | `sync_logs` | Giữ nguyên ý nghĩa |
| `ScriptProperties` (`ROOT_FOLDER_ID`, `DB_SHEET_ID`) | Biến môi trường `LMS_DB_PATH`, `LMS_DRIVE_DIR` | Bỏ hẳn |
| `LockService` | `BEGIN IMMEDIATE` + `busy_timeout` | |
| `google.script.run` (`getDashboard`, `startAttempt`, `submitAttempt`, `importGrading`, `syncDriveToSheet`, ...) | REST `/api/...` | Bảng endpoint trong prompt |

## 3. Cây thư mục Drive: cũ và mới

```text
CŨ (Drive qua GAS)                         MỚI (/app/drive_data  <-  ~/drive-vegas/lms-data)
LMS_Workspace/                             courses/
  02_COURSES/                                _library/                    # tầng 1: dùng chung (cũ: 04_LIBRARY)
    CHEM201_HoaPhanTich/                     CHEM201_HoaPhanTich/
      subject.json                             subject.json
      _library/                                _library/                  # tầng 2: theo môn
      L01_CanBangAxitBazo/                     L01_CanBangAxitBazo/
        lesson.json                              lesson.json
        lecture (gdoc)                           lecture.md               # gdoc không còn, đổi sang .md/.pdf
        materials/  assets/                      materials/  assets/
  03_SUBMISSIONS/CHEM201/L01/              submissions/CHEM201/
    Grading_Pack_..._attempt01 (Doc)         L01_CanBangAxitBazo_20261215_1546.md
    boards/Q02_attempt01_p1.png              L01_CanBangAxitBazo_20261215_1546_attachments/Q02_p1.png
    grades/grade_attempt01.json            reviews/CHEM201/
    attempt_01.json                          L01_CanBangAxitBazo_20261215_1546.review.json
  01_AI_SPECS/ (hướng dẫn cho Gemini)      (giữ các tệp .md này trong courses/_library/ hoặc repo docs/)
  00_SYSTEM/LMS_Database (Sheet)           (bỏ, thay bằng ./data/lms.db trên SSD)
```

Di cư dữ liệu: cây `02_COURSES` cũ có cùng cấu trúc với `courses/` mới. Chỉ cần sao chép `subject.json`, `lesson.json`, `materials/`, `assets/` sang, rồi chạy Import. Chỉ riêng bài giảng là Google Doc thì cần xuất sang `.md`/`.pdf`.

## 4. Những điểm khác GAS (có chủ đích)

- Thêm loại câu `lab` (báo cáo thực hành/thí nghiệm). Chấm giống `constructed` (rubric + Gemini), có thêm `template_md` làm khung báo cáo.
- Hai chế độ làm bài: `practice` (trắc nghiệm có đáp án và giải thích ngay) và `exam` (chỉ hiện khi nộp). Bộ đếm giờ tùy chọn theo từng lượt.
- Nhập kết quả chấm có thêm đường dự phòng "dán nhận xét văn bản + nhập điểm tay" khi Gemini không trả đúng JSON.
- Xuất tệp qua hàng đợi `exports`: Drive mount lỗi thì lượt nộp vẫn lưu trong DB, xuất bị đánh dấu `failed`, có nút thử lại.
- Lượt chỉ có trắc nghiệm thì chấm xong ngay, không xuất tệp (không có gì để Gemini chấm). Có cờ cấu hình nếu muốn xuất luôn.

## 5. Rủi ro và giả định cần kiểm chứng trên VPS

1. rclone đang dùng `scope = drive.file`: rclone chỉ thấy tệp do chính nó tạo. Tệp tự luận bạn tạo/sửa trực tiếp trên Drive (hoặc Gemini ghi vào Drive) có thể KHÔNG hiện trong `~/drive-vegas`. Hệ quả: quét `reviews/` tự động không đáng tin, luồng dán kết quả vào web mới là luồng chính. Nếu muốn tự thả đề từ điện thoại vào Drive thì phải đổi scope rclone sang `drive` (agy chỉ được báo, không tự đổi).
2. Container phải ghi được vào FUSE mount: cần `--allow-other` (+ `user_allow_other` trong `/etc/fuse.conf`), `--uid/--gid` khớp `appuser`, và bind propagation `rslave` nếu mount khởi động sau Docker.
3. Tailscale Serve thường cắt tiền tố `/lms` trước khi chuyển tiếp. Frontend phải chạy đúng cả khi URL là `/lms` lẫn `/lms/`, và backend chịu được cả hai (có hoặc không có tiền tố).
4. Gemini đọc `.md` từ Drive picker chưa được kiểm chứng (TC-17 chỉ kiểm chứng Google Doc + ảnh). Giữ tùy chọn đổi đuôi xuất `md` sang `txt` bằng một biến môi trường.
5. VM Spot bị thu hồi: DB nóng nằm SSD cục bộ (đã có backup 7 bản lên Drive). Dữ liệu `courses/` và các tệp xuất nằm sẵn trên Drive nên không mất.
