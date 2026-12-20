# Requirement – Đồng bộ Lịch cơ quan VPĐT & cổng điểm danh cho VPĐT

## 📝 CHANGELOG & REVISION HISTORY
| Ngày cập nhật | Tóm tắt thay đổi | Các dòng thay đổi |
| :--- | :--- | :--- |
| 2026-12-01 | Tạo mới requirement đồng bộ lịch cơ quan VPĐT + cổng JSON điểm danh cho VPĐT | Toàn bộ file |
| 2026-12-01 | Sửa đường dẫn cổng JSON thành /api/v1/public/vpdt/... (theo global prefix); trường source lấy từ attendance_source; kết quả test tích hợp ở docs/VPDT_ATTENDANCE_API.md | Mục 6.1, 6.2 |

Phiên bản 1.0 – 2026-12-01 · Nhánh `feature/vpdt-meeting-attendance`

## 1. Mục tiêu
| # | Yêu cầu | Ghi chú |
|---|---|---|
| R1 | SAVP tự lấy lịch cơ quan từ VPĐT (`lichcoquan`) theo khoảng ngày, kèm mã CB người tham gia | VPĐT đã lọc sẵn: lịch trùng / lịch đơn vị nội bộ / lịch hủy không có trong API |
| R2 | Lịch VPĐT hiện trong SAVP như cuộc họp bình thường, **chỉ đọc**, được điểm danh | Giai đoạn 1 điểm danh **tay** (chưa lắp camera) |
| R3 | SAVP mở cổng JSON để VPĐT tra kết quả điểm danh theo `EventId` / theo khoảng ngày | VPĐT gắn nút "Xem điểm danh" |
| R4 | Báo cáo theo cuộc họp / theo nhân sự, xuất Excel | Dùng lại báo cáo điểm trừ có sẵn |
| Ngoài phạm vi | Điểm danh tự động bằng camera, map phòng ↔ camera | Làm khi lắp camera; JSON giữ nguyên cấu trúc |

## 2. Nguồn dữ liệu
`GET {VPDT_BASE_URL}/modules/UEL/api.ashx?name=lichcoquan&from=yyyy-MM-dd&to=yyyy-MM-dd`
Header `Authorization: Bearer {VPDT_API_TOKEN}`. Lỗi: 400 tham số sai, 403 token thiếu quyền. `to` phải > `from`.
Kết quả: `{ "lichcoquan": [ ...event ] }`.

## 3. Mapping VPĐT → SAVP (bảng `meetings`, `meeting_participants`)
| VPĐT | SAVP | Quy tắc |
|---|---|---|
| `EventId` | `meetings.external_source='VPDT'`, `external_event_id` | Unique (source, id) – khóa upsert |
| `GroupCode` | `calendar_type` | trim + bỏ khoảng trắng thừa; "LỊCH LÃNH ĐẠO" → `SCHOOL_LEADERSHIP`, còn lại → `SCHOOL_OTHER` |
| `Title` | `title` | cắt 255 ký tự |
| `StartDate` / `EndDate` | `start_time` / `end_time` | Giờ VN (+07:00). `EndDate` ≤ `StartDate` → `start + 2h` |
| `Location`, `Resources[].ResourceName` | `room_id` + `location_text` | So tên phòng đã chuẩn hóa (bỏ "P.", "Phòng", dấu chấm, khoảng trắng, không phân biệt hoa thường) với `rooms.room_code`/`room_name`; không khớp → `room_id = null`, giữ chữ gốc |
| `Organizer`, `Participant`, `SubParticipant` | `attendee_composition` | Ghép text để hiển thị |
| `Users[].UserName` | `meeting_participants.user_id` | Qua `users.employee_code`. Mã không có trong SAVP → ghi vào `missingCodes` của lần sync, không lỗi cả lần |
| `Users` rỗng | toàn bộ nhân sự đang công tác (có `employee_code`, chưa xoá, active) | `attendee_scope='ALL'` → **không trừ điểm** |
| `UpdatedDate` | `external_updated_at` | Bỏ qua cập nhật nếu không đổi |
| `IsCancelled=true` hoặc biến mất khỏi API trong cửa sổ sync | `status='cancelled'` | Không điểm danh, không tính báo cáo |
| — | `organizer_id` | User hệ thống "VPĐT Sync" (`employee_code='SYS.VPDT'`) |
| — | `status` | `scheduled`; sau `end_time` coi như đã kết thúc (báo cáo hiện có đã xử lý) |
| — | `attendance_enabled` | `true` |

Chưa dùng (chờ VPĐT giải thích): `Users[].Status`, `GroupId`, `FromUser`, `NotifyUsers`. Tạm thời mọi người trong `Users` đều phải dự.

## 4. Quy tắc đồng bộ
- Cron 30 phút/lần (`SCHEDULER_VPDT_SYNC_ENABLED=true`), cửa sổ **hôm nay −7 → +14 ngày**; admin bấm chạy tay với from/to tuỳ chọn (≤ 62 ngày).
- Upsert theo EventId; danh sách thành viên đồng bộ lại khi đổi: thêm người mới, gỡ người không còn (chỉ gỡ nếu người đó **chưa** được điểm danh).
- Mỗi lần chạy ghi log: số lịch tạo/cập nhật/hủy, mã CB thiếu, lỗi.
- Lịch VPĐT trên SAVP: không sửa/xoá/đổi giờ; chỉ điểm danh, ghi chú, duyệt lý do.

## 5. Điểm danh & điểm trừ
Dùng nguyên module hiện có (`manual-attendance`, `attendance_violation_rules`, trigger `fn_attendance_penalty`, `attendance-penalty-report`):
| Tình trạng | Điểm |
|---|---|
| Có mặt | 0 |
| Đi trễ | −1 |
| Về sớm | −1 |
| Vắng (không có bản ghi sau khi họp kết thúc) | −2 |
| Có lý do được duyệt | 0 |
| Lịch `attendee_scope='ALL'` | 0 với mọi tình trạng |

Bản ghi có `source` = `manual` (giai đoạn 1) / `camera` (sau này).

## 6. Cổng JSON cho VPĐT
Header: `X-API-Key: {VPDT_PUBLIC_API_KEY}` (SAVP cấp). Lỗi 401 thiếu/sai key, 404 EventId chưa đồng bộ, 400 tham số sai.

### 6.1 `GET /api/v1/public/vpdt/events/{eventId}/attendance`
`eventId` là EventId VPĐT (số). Để thử với lịch tạo trực tiếp trên SAVP (chưa có EventId) có thể truyền mã cuộc họp SAVP (UUID) — khi đó `eventId` trả về `null`.
```json
{
  "eventId": 19389,
  "meetingId": "<uuid cuộc họp SAVP>",
  "title": "Tọa đàm ...",
  "location": "P. A107",
  "start": "2026-11-30T08:00:00+07:00",
  "end": "2026-11-30T12:00:00+07:00",
  "status": "PENDING | IN_PROGRESS | DONE | CANCELLED",
  "attendeeScope": "LIST | ALL",
  "summary": {
    "total": 21, "present": 15, "late": 2, "leftEarly": 1, "absent": 2, "excused": 1, "unmarked": 0,
    "totalPenalty": -8,
    "conclusion": "Tham dự 18/21 (86%). Trễ 2, về sớm 1, vắng 2, có lý do 1."
  },
  "groups": {
    "present":   [ { "maCB": "16.087", "email": "ngann@uel.edu.vn", "hoTen": "Nguyễn Hồng Nga", "donVi": "Khoa Kinh tế",
                     "gioVao": "07:58", "gioRa": "11:55", "treP": null, "diemTru": 0,
                     "ghiChu": null, "lyDo": null, "source": "camera",
                     "lichSuRaVao": [
                       { "thoiGian": "2026-11-30T07:58:12+07:00", "huong": "vao", "camera": "CAM-A107-01", "nguon": "camera" },
                       { "thoiGian": "2026-11-30T07:58:12+07:00", "huong": "vao", "camera": "CAM-A107-01", "nguon": "diem_danh" },
                       { "thoiGian": "2026-11-30T11:55:40+07:00", "huong": "ghi_nhan", "camera": "T1-5", "nguon": "camera" }
                     ] } ],
    "late": [], "leftEarly": [], "absent": [], "excused": [], "unmarked": []
  },
  "reportUrl": "https://<savp-fe>/meetings/<uuid>",
  "syncedAt": "2026-12-01T10:30:00+07:00"
}
```
- `lichSuRaVao`: các lượt ghi nhận quanh khu vực phòng họp, theo thời gian tăng dần. Gồm lượt camera nhận diện ở nhóm camera của phòng (camera trong phòng + camera hành lang gán cho phòng) từ 30 phút trước giờ bắt đầu đến 15 phút sau giờ kết thúc, và mốc check-in/check-out của bản ghi điểm danh (`nguon = diem_danh`). `huong`: `vao` / `ra` / `ghi_nhan` (camera thấy người nhưng không xác định hướng).
- `unmarked`: cuộc họp **chưa kết thúc** và chưa có bản ghi (sau khi kết thúc → chuyển `absent`).
- `status`: theo giờ hiện tại so với start/end; `CANCELLED` nếu lịch bị hủy.

### 6.2 `GET /api/v1/public/vpdt/attendance?from=yyyy-MM-dd&to=yyyy-MM-dd`
Danh sách `{ eventId, title, start, end, status, attendeeScope, summary, reportUrl }` (không có `groups`). Tối đa 62 ngày.

## 7. Cấu hình (.env)
| Biến | Ví dụ |
|---|---|
| `VPDT_BASE_URL` | `https://vpdt.uel.edu.vn` |
| `VPDT_API_TOKEN` | token VPĐT cấp (bí mật) |
| `VPDT_API_TIMEOUT_MS` | `30000` |
| `VPDT_PUBLIC_API_KEY` | key SAVP cấp cho VPĐT (bí mật) |
| `VPDT_REPORT_BASE_URL` | URL FE SAVP để sinh `reportUrl` |
| `SCHEDULER_VPDT_SYNC_ENABLED` | `false` mặc định |

## 8. Tiêu chí nghiệm thu
1. Sync tuần 30/11–06/12/2026 từ API thật → 64 cuộc họp, chạy lại không sinh trùng.
2. Lịch có `Users` → đủ thành viên khớp mã CB; mã thiếu được liệt kê.
3. Lịch "Toàn thể" → thành viên = toàn bộ nhân sự, điểm trừ = 0.
4. Event biến mất / hủy → `CANCELLED`, không vào báo cáo.
5. Điểm danh tay → JSON 6.1 khớp báo cáo điểm trừ trên SAVP.
6. Sai/thiếu `X-API-Key` → 401; EventId lạ → 404.
7. Lịch VPĐT không sửa/xoá được trên SAVP.

## 9. Câu hỏi mở gửi VPĐT
1. `Users[].Status` 0/1/2 nghĩa là gì (chưa phản hồi / đồng ý / từ chối)?
2. `FromUser` là người mời hay người được **đi thay**?
3. `GroupId` là gì?
4. Có cờ "cần điểm danh" cho từng lịch không?
5. Quyền gọi API `thongtin` (đang 403) – API này trả gì?
