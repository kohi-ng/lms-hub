# Chuẩn Mục lục JSON (`*.toc.json` — `schema_version: "1.0"`)

Hệ thống `lms-hub` hỗ trợ nạp **mục lục tùy biến định dạng JSON** cho:
- Tài liệu **PDF** (nhảy trực tiếp đến đúng số trang, hỗ trợ bù lệch số trang in `page_offset`).
- Tài liệu **Markdown (`.md`)** và văn bản thuần (**`.txt`**) trong Thư viện 3 tầng.
- **Bài giảng bài học (`lecture.md`)** ở cả trang Chi tiết bài học lẫn cột tài liệu `RefPane` khi làm bài / dùng bảng viết.

---

## 1. Quy ước đặt tệp & ghép khớp tự động trong `courses/`

Chỉ cần đặt tệp JSON mục lục **cùng thư mục** với tài liệu (trên Google Drive `courses/_library/`, `courses/<MaMon>/_library/`, `courses/<MaMon>/<MaBai>/` hoặc `materials/`), Auto-Sync sẽ tự phát hiện, kiểm tra hợp lệ và gắn vào đúng tài liệu. Tệp `*.toc.json` / `toc.json` / `_toc.json` được ẩn khỏi danh sách tệp thông thường để tránh làm rối thư viện.

### Thứ tự ưu tiên ghép khớp (cao đến thấp)
1. **Khớp trường `"target"` tường minh** bên trong tệp `*.toc.json`:
   - Ví dụ: `"target": "GiaoTrinh_HoaPhanTich.pdf"` hoặc `"target": "materials/bang_hang_so.md"` hoặc `"target": "lecture.md"`.
2. **Tệp đồng hành theo tên đầy đủ (`<ten-tep-goc>.toc.json`)** — *khuyến nghị khi trong cùng thư mục có nhiều đuôi tệp cùng tên gốc*:
   - `GiaoTrinh_HoaPhanTich.pdf` ↔ `GiaoTrinh_HoaPhanTich.pdf.toc.json`
   - `bang_hang_so.md` ↔ `bang_hang_so.md.toc.json`
   - `lecture.md` ↔ `lecture.md.toc.json`
3. **Tệp đồng hành theo tên gốc (`<stem>.toc.json`)**:
   - `GiaoTrinh_HoaPhanTich.pdf` ↔ `GiaoTrinh_HoaPhanTich.toc.json`
   - `lecture.md` ↔ `lecture.toc.json`
   - Nếu có nhiều tệp trùng tên gốc trong cùng thư mục, hệ thống ưu tiên `.pdf` → `.md` → `.txt` và ghi cảnh báo gợi ý dùng `<ten-tep-goc>.toc.json`.
4. **Tệp gộp nhiều tài liệu trong cùng thư mục (`toc.json` hoặc `_toc.json`)**:
   - Chứa trường `"documents"` ánh xạ nhiều tài liệu trong cùng thư mục (hoặc thư mục con `materials/` của bài học).

> Ngoài việc thả trực tiếp lên Google Drive, bạn cũng có thể tải tệp `.toc.json` qua hộp thoại **Tải tệp lên** của Thư viện hoặc nhấn nút **JSON / Mục lục JSON** trực tiếp trên trình xem PDF, Bài giảng hoặc Thư viện.

---

## 2. Đặc tả trường JSON (`schema_version: "1.0"`)

### Cấp gốc (tệp cho 1 tài liệu)
| Trường | Kiểu | Bắt buộc | Mô tả |
| :--- | :--- | :---: | :--- |
| `schema_version` | string | Không | Mặc định `"1.0"`. Hiện chấp nhận `"1.0"`. |
| `target` | string | Không | Tên tệp hoặc đường dẫn tương đối tới tài liệu đích (không chứa `..` hay `/`). |
| `title` | string | Không | Tiêu đề hiển thị cho mục lục (tối đa 200 ký tự). |
| `page_offset` | integer | Không | Độ lệch số trang cho PDF (`-500`..`500`, mặc định `0`). Trang PDF thật = `max(1, page + page_offset)`. |
| `items` | array | **Có** | Danh sách các mục lục (tối thiểu 1 mục, tối đa 500 mục sau khi trải phẳng, độ sâu tối đa 5 cấp). |

### Mỗi phần tử trong `items[]`
| Trường | Kiểu | Bắt buộc | Mô tả |
| :--- | :--- | :---: | :--- |
| `title` | string | **Có** | Tên mục lục hiển thị (tối đa 240 ký tự). |
| `id` | string | Không | Định danh duy nhất (tự sinh slug nếu bỏ trống). |
| `level` | integer | Không | Cấp lồng (`1`..`5`) khi dùng mảng phẳng thay cho `children`. |
| `page` | integer | Không | Số trang đích (`1`..`50000`) cho tài liệu **PDF**. |
| `anchor` | string | Không | Slug `id` của heading trong Markdown / Bài giảng (ví dụ `"2-dieu-kien-proton"`). |
| `heading` | string | Không | Tên heading trong Markdown / Bài giảng (so khớp tự động không phân biệt dấu/hoa thường). |
| `match` | string | Không | Đoạn chữ bất kỳ trong Markdown / TXT / Bài giảng để cuộn tới và làm nổi bật ngay đúng vị trí đó. |
| `line` | integer | Không | Số dòng (`1`..`1000000`) cho tài liệu `.txt` hoặc khối nội dung. |
| `note` | string | Không | Ghi chú ngắn hiển thị mờ bên dưới tên mục lục (tối đa 160 ký tự). |
| `children` | array | Không | Mảng các mục con (cùng cấu trúc, đệ quy tối đa 5 cấp). |

---

## 3. Ví dụ chuẩn

### 3.1 Mục lục sách PDF có `page_offset` (`GiaoTrinh_HoaPhanTich.pdf.toc.json`)
Ví dụ bìa + lời nói đầu chiếm 14 trang đầu, nên trang `1` trong sách nằm ở trang `15` của tệp PDF (`page_offset = 14`):

```json
{
  "schema_version": "1.0",
  "target": "GiaoTrinh_HoaPhanTich.pdf",
  "title": "Giáo trình Hóa Phân Tích",
  "page_offset": 14,
  "items": [
    {
      "title": "Chương 1. Cân bằng axit - bazơ",
      "page": 1,
      "children": [
        { "title": "1.1 Định luật tác dụng khối lượng", "page": 3 },
        { "title": "1.2 Phương trình điều kiện proton (ĐKP)", "page": 11, "note": "Trọng tâm" }
      ]
    },
    {
      "title": "Chương 2. Dung dịch đệm",
      "page": 28
    }
  ]
}
```

### 3.2 Mục lục Bài giảng (`lecture.toc.json`)
```json
{
  "schema_version": "1.0",
  "target": "lecture.md",
  "title": "Bài giảng L01: Cân bằng axit - bazơ",
  "items": [
    {
      "title": "Phần 1. Định luật tác dụng khối lượng",
      "heading": "1. Định luật tác dụng khối lượng"
    },
    {
      "title": "Phần 2. Điều kiện proton (ĐKP)",
      "heading": "2. Phương trình điều kiện proton (ĐKP)",
      "children": [
        {
          "title": "Công thức muối lưỡng tính NaHA",
          "match": "Với muối lưỡng tính",
          "note": "Áp dụng nhanh cho NaH2PO4"
        }
      ]
    }
  ]
}
```

### 3.3 Tệp gộp nhiều tài liệu trong 1 thư mục (`toc.json`)
```json
{
  "schema_version": "1.0",
  "documents": {
    "GiaoTrinh_HoaPhanTich.pdf": {
      "page_offset": 14,
      "items": [
        { "title": "Chương 1. Cân bằng axit - bazơ", "page": 1 },
        { "title": "Chương 2. Dung dịch đệm", "page": 28 }
      ]
    },
    "lecture.md": {
      "items": [
        { "title": "Định luật tác dụng khối lượng", "heading": "1. Định luật tác dụng khối lượng" }
      ]
    }
  }
}
```

---

## 4. Gợi ý câu lệnh để nhờ Gemini trích xuất `.toc.json` từ ảnh/PDF mục lục

```text
Hãy trích xuất toàn bộ mục lục từ trang mục lục tôi gửi sang đúng định dạng JSON sau (chỉ trả về khối JSON hợp lệ, không thêm lời giải thích):
{
  "schema_version": "1.0",
  "target": "<TEN_TEP_PDF>.pdf",
  "title": "<TEN_SACH>",
  "page_offset": 0,
  "items": [
    {
      "title": "Chương 1. ...",
      "page": 1,
      "children": [
        { "title": "1.1 ...", "page": 2 }
      ]
    }
  ]
}
Quy tắc: page là số nguyên >= 1 đúng theo số trang in; dùng children cho mục con tối đa 5 cấp; giữ nguyên tiếng Việt có dấu.
```
