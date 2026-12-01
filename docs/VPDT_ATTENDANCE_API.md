# API kết quả điểm danh SAVP cho Văn phòng điện tử (VPĐT) UEL

## 📝 CHANGELOG & REVISION HISTORY
| Ngày cập nhật | Tóm tắt thay đổi | Các dòng thay đổi |
| :--- | :--- | :--- |
| 2026-12-01 | Tạo mới tài liệu bàn giao cho đội VPĐT | Toàn bộ file |

## 1. Tổng quan
- SAVP tự lấy lịch từ API `lichcoquan` của VPĐT mỗi 30 phút, khoảng từ 7 ngày trước đến 14 ngày sau. Mỗi lịch được nhận diện theo **EventId**.
- Sau khi điểm danh, VPĐT gọi API dưới đây để lấy kết quả. VPĐT có thể hiển thị JSON trực tiếp hoặc gắn nút "Xem điểm danh" mở `reportUrl`.
- Lịch **không có danh sách Users** ("Toàn thể…") được tính là toàn bộ cán bộ đang công tác (`attendeeScope = "ALL"`) và **không trừ điểm**.

## 2. Xác thực
Mọi request gửi header `X-API-Key: <khoá SAVP cấp riêng>`. Thiếu hoặc sai khoá sẽ trả **401**.
Base URL: `https://<savp-domain>/api/v1/public/vpdt` (domain chốt khi triển khai máy trường).

## 3. Endpoint
### 3.1 `GET /events/{eventId}/attendance`: chi tiết 1 lịch
| Mã | Ý nghĩa |
|---|---|
| 200 | OK |
| 400 | `eventId` không phải số (`INVALID_EVENT_ID`) |
| 401 | Sai/thiếu X-API-Key |
| 404 | EventId chưa được đồng bộ sang SAVP (`EVENT_NOT_FOUND`). Lịch mới tạo trên VPĐT sẽ có sau tối đa 30 phút. |

### 3.2 `GET /attendance?from=yyyy-MM-dd&to=yyyy-MM-dd`: tóm tắt nhiều lịch
Trả `{ from, to, total, events: [...] }`. Mỗi phần tử trong `events` giống mục 3.1 nhưng **không có** `groups`. Khoảng tối đa 62 ngày, lọc theo ngày bắt đầu. Sai tham số trả **400** (`INVALID_RANGE` / `RANGE_TOO_LONG`).

## 4. Mô tả trường
| Trường | Kiểu | Ý nghĩa |
|---|---|---|
| eventId | number | EventId VPĐT |
| title, location | string | Tiêu đề, địa điểm (tên phòng SAVP nếu khớp, ngược lại giữ chữ VPĐT) |
| calendarType | string | `SCHOOL_LEADERSHIP` (Lịch lãnh đạo) / `SCHOOL_OTHER` (Hoạt động khác) |
| start, end | string | ISO 8601 giờ VN (+07:00). Nếu VPĐT gửi EndDate ≤ StartDate thì SAVP đặt end = start + 2 giờ |
| status | string | `PENDING` chưa diễn ra · `IN_PROGRESS` đang diễn ra · `DONE` đã xong · `CANCELLED` đã huỷ/không còn trên VPĐT |
| attendeeScope | string | `LIST` theo danh sách Users · `ALL` toàn thể (không trừ điểm) |
| syncedAt | string | Lần SAVP đồng bộ lịch gần nhất |
| summary.total | number | Số người phải tham dự |
| summary.present / late / leftEarly / absent / excused / unmarked | number | Có mặt / Trễ / Về sớm / Vắng / Vắng có lý do (đã duyệt) / Chưa điểm danh |
| summary.totalPenalty | number | Tổng điểm trừ (≤ 0) |
| summary.conclusion | string | Câu kết luận, hiển thị được ngay |
| groups.{nhóm}[] | array | Danh sách người theo từng nhóm (chỉ có ở 3.1) |
| maCB, hoTen, donVi | string | Mã cán bộ (trùng UserName VPĐT), họ tên, đơn vị |
| gioVao, gioRa | string\|null | HH:mm |
| treP | number\|null | Số phút trễ |
| diemTru | number | Điểm trừ của người đó: có mặt 0 · trễ −1 · về sớm −1 · vắng −2 · có lý do 0 |
| ghiChu, lyDo | string\|null | Ghi chú điểm danh, lý do vắng |
| source | string\|null | `manual` (điểm danh tay). Sau này có thêm nguồn camera |
| reportUrl | string\|null | Link trang chi tiết trên SAVP (cần đăng nhập SAVP) |

Lưu ý: trước giờ kết thúc, người chưa được điểm danh nằm ở nhóm `unmarked`. Sau giờ kết thúc, họ được tính là `absent`.

## 5. Ví dụ thật (test 01/12/2026, lịch EventId 19454, nhóm absent rút gọn còn 2 dòng)
```json
{
  "eventId": 19454,
  "title": "Họp đánh giá VC,NLĐ Phòng Nhân sự",
  "calendarType": "SCHOOL_OTHER",
  "location": "Phòng A.103",
  "start": "2026-11-30T08:00:00+07:00",
  "end": "2026-11-30T12:00:00+07:00",
  "status": "DONE",
  "attendeeScope": "LIST",
  "syncedAt": "2026-12-01T09:56:04+07:00",
  "summary": {
    "total": 11,
    "present": 2,
    "late": 1,
    "leftEarly": 0,
    "absent": 8,
    "excused": 0,
    "unmarked": 0,
    "totalPenalty": -17,
    "conclusion": "Tham dự 3/11 (27%). trễ 1, vắng 8. tổng điểm trừ -17."
  },
  "groups": {
    "present": [
      {
        "maCB": "02.646",
        "hoTen": "Ngô Trọng Nguyễn",
        "donVi": "Phòng Nhân sự",
        "gioVao": "07:55",
        "gioRa": null,
        "treP": 0,
        "diemTru": 0,
        "ghiChu": "test VPĐT",
        "lyDo": null,
        "source": "manual"
      },
      {
        "maCB": "34.699",
        "hoTen": "Phạm Thị Hương",
        "donVi": "Phòng Nhân sự",
        "gioVao": "07:55",
        "gioRa": null,
        "treP": 0,
        "diemTru": 0,
        "ghiChu": "test VPĐT",
        "lyDo": null,
        "source": "manual"
      }
    ],
    "late": [
      {
        "maCB": "02.630",
        "hoTen": "Vũ Hoài Nam",
        "donVi": "Phòng Nhân sự",
        "gioVao": "08:15",
        "gioRa": null,
        "treP": 15,
        "diemTru": -1,
        "ghiChu": "test VPĐT",
        "lyDo": null,
        "source": "manual"
      }
    ],
    "leftEarly": [],
    "absent": [
      {
        "maCB": "34.704",
        "hoTen": "Nguyễn Hà Minh Hoàng",
        "donVi": "Phòng Nhân sự",
        "gioVao": null,
        "gioRa": null,
        "treP": null,
        "diemTru": -2,
        "ghiChu": null,
        "lyDo": null,
        "source": null
      },
      {
        "maCB": "34.679",
        "hoTen": "Nguyễn Thị Nguyên",
        "donVi": "Phòng Nhân sự",
        "gioVao": null,
        "gioRa": null,
        "treP": null,
        "diemTru": -2,
        "ghiChu": null,
        "lyDo": null,
        "source": null
      }
    ],
    "excused": [],
    "unmarked": []
  },
  "reportUrl": "https://<savp-domain>/meetings/a0ed83a3-eb4d-4777-8059-9ccf5499b21d"
}
```

## 6. Gọi thử
```bash
curl -H "X-API-Key: <key>" https://<savp-domain>/api/v1/public/vpdt/events/19454/attendance
```
Có kèm Postman collection: `docs/postman/SAVP-VPDT.postman_collection.json`. Biến `baseUrl` và `apiKey` để trống, VPĐT tự điền.
