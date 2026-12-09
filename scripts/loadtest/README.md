# Test tải và đo CCU

Hai công cụ đi cùng nhau:

| Công cụ | Vai trò |
|---|---|
| **Bộ đếm CCU** trong BE (`src/modules/metrics`) | Đếm số người đang online thật. Chạy thường trực, cả trên server khách. |
| **Script k6** (`ccu-loadtest.js`) | Giả lập N người dùng cùng lúc để xem server chịu được bao nhiêu. |

## 1. Bộ đếm CCU

Hai số đo:

- `wsUsers`: số nhân viên khác nhau đang mở app (FE mở kết nối realtime ngay khi đăng nhập).
- `activeUsers`: số nhân viên khác nhau có gọi API trong 5 phút gần nhất.

Cách xem:

- **Log BE**, mỗi phút 1 dòng:
  `[CCU] ws_connections=12 ws_users=10 ws_guests=1 active_users_300s=14`
- **API** (cần quyền `audit.system.read`, ví dụ tài khoản System Admin):
  - `GET /api/v1/metrics/ccu`: số hiện tại và đỉnh trong ngày.
  - `GET /api/v1/metrics/ccu/history?date=2026-12-09`: từng phút trong ngày (lưu 8 ngày).

Cấu hình trong `.env` (đều có giá trị mặc định, không bắt buộc khai báo):

```
CCU_METRICS_ENABLED=true
CCU_ACTIVE_WINDOW_SECONDS=300
CCU_SAMPLE_INTERVAL_SECONDS=60
```

## 2. Test tải bằng k6

### Cài k6 (1 lần)

```
winget install k6 --source winget
```

### Chuẩn bị tài khoản test

Mỗi người dùng ảo cần 1 tài khoản để bộ đếm CCU tính đúng số người. Tạo file
`accounts.csv` (đừng commit file này):

```
email,password
user1@example.com,MatKhau1
user2@example.com,MatKhau2
```

Lưu ý:
- Chọn tài khoản **không** bị bắt đổi mật khẩu lần đầu (`must_change_password = false`),
  nếu không các API khác `/auth/me` sẽ trả 403 và bị tính là lỗi.
- Có ít tài khoản hơn số người dùng ảo cũng chạy được (các VU dùng chung tài khoản),
  nhưng khi đó `wsUsers`/`activeUsers` chỉ đếm được bằng số tài khoản.
- Script đăng nhập mỗi tài khoản đúng 1 lần ở đầu, nên không chạm giới hạn đăng nhập sai.

### Chạy

Trong thư mục `SAVP-capstone`, BE đang chạy ở `localhost:3000`:

```
k6 run -e ACCOUNTS_FILE=accounts.csv -e VUS=50 scripts/loadtest/ccu-loadtest.js
```

Tăng dần qua các mức, mỗi mức chạy 1 lần: `VUS=50`, `100`, `200`, `500`, `1000`.
Dừng tăng khi một trong các dấu hiệu dưới đây xuất hiện.

Các tuỳ chọn khác (`-e TEN=giatri`): `BASE_URL`, `WS_URL`, `RAMP` (mặc định `2m`),
`HOLD` (mặc định `5m`), `ENDPOINTS`, `NO_WS=1`. Xem đầu file `ccu-loadtest.js`.

### Đọc kết quả

Cuối mỗi lần chạy, k6 in bảng tổng kết. Ghi lại cho từng mức VUS:

| Chỉ số k6 | Ý nghĩa | Ngưỡng đạt |
|---|---|---|
| `http_req_duration{kind:api}` p(95) | 95% request trả về trong bao lâu | < 1 giây |
| `http_req_failed` | Tỉ lệ request lỗi | < 1% |
| `ws_connect_ok` / `ws_connect_fail` | Số kết nối realtime thành công / thất bại | `fail` = 0 |
| `checks` | Tỉ lệ API trả 2xx | ≥ 99% |

Song song, gọi `GET /api/v1/metrics/ccu` hoặc xem log `[CCU]` để đối chiếu
số người mà hệ thống đếm được. Theo dõi thêm CPU/RAM của BE và Postgres
(`docker stats`).

**Mức chịu tải** = mức VUS cao nhất mà cả 4 ngưỡng trên vẫn đạt.

### Lưu ý về kết quả

- Chạy k6 trên **cùng máy** với BE thì k6 cũng ăn CPU, kết quả sẽ thấp hơn thực tế.
  Số liệu đo trên máy local chỉ để tham khảo; server của khách cần đo lại với cấu hình thật.
- Không chạy test tải vào server đang có người dùng thật.
