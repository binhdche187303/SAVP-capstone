# Dữ liệu sinh trắc (khuôn mặt): lưu ở đâu, bảo vệ thế nào, thu hồi ra sao

Tài liệu cho ISO/IEC 24745 và 27701 (mục F12). Cập nhật ngày 19/12/2026.

## 1. Các loại dữ liệu và nơi lưu

| Dữ liệu | Nơi lưu | Bảo vệ khi lưu (at-rest) |
|---|---|---|
| Ảnh đăng ký (5 góc, người dùng tự quét hoặc quản trị nhập) | Máy chủ BE: `<STORAGE_LOCAL_PATH>/face-profiles/`. Bảng `media_files` giữ đường dẫn, `face_profiles` giữ hồ sơ. | **Mã hoá AES-256-GCM** từng file. Khoá tách từ `PII_ENCRYPTION_KEY` (HKDF `savp-bio-file`). Khoá nằm trong `.env`, không nằm trong kho file và không nằm trong backup. |
| **Mẫu sinh trắc** (vector đặc trưng khuôn mặt) | **Không lưu ở BE.** Thiết bị nhận diện tự tạo từ ảnh đăng ký mà BE đẩy sang: thư viện khuôn mặt **HGVision** và kho chân dung **IVSS**. Cột `face_profiles.embedding_storage_key` có trong bảng nhưng không được dùng. | Do thiết bị quản lý. **Cần nhà cung cấp HGVision/IVSS xác nhận** việc mã hoá phía thiết bị. |
| Ảnh chụp lúc nhận diện (người lạ, sự kiện camera) | `media_files`, loại `ivss_device_event`, `camera_face_event`, … | Không mã hoá. Tự xoá sau `snapshot_retention_days` (F09, mặc định 90 ngày). |
| Ảnh đại diện | `<STORAGE_LOCAL_PATH>/avatars/` (công khai) | Không mã hoá. Không phải dữ liệu sinh trắc. Ảnh sinh trắc không được phục vụ qua đường này (F01). |
| File backup | Thư mục backup / NAS | Mã hoá `age`. Khoá bí mật giữ ngoài server (F10). |

## 2. Truyền dữ liệu

- Trình duyệt ↔ BE: HTTPS.
- Ảnh sinh trắc chỉ tải được qua URL có chữ ký và hạn dùng ngắn, kèm kiểm tra quyền (F01).
- BE → thiết bị: BE tự giải mã ảnh rồi gửi trong mạng nội bộ của Trường.

## 3. Khoá

- `PII_ENCRYPTION_KEY` dùng chung cho số CCCD của khách (F13) và ảnh sinh trắc (F12). Hai khoá con được tách bằng HKDF.
- **Mất khoá thì không đọc lại được ảnh đăng ký.** Mẫu trên thiết bị vẫn còn, người dùng có thể đăng ký lại. Vì vậy phải sao lưu khoá ngoài server, giữ ở 2 nơi.
- Chưa cấu hình khoá thì BE vẫn chạy, nhưng ghi ảnh không mã hoá và log cảnh báo.

## 4. Thu hồi và xoá

- Người dùng **rút đồng ý** (Hồ sơ cá nhân), hoặc quản trị **xoá hồ sơ sinh trắc**. Khi đó:
  1. `face_profiles.deleted_at` được đặt.
  2. File ảnh bị xoá thật, `media_files` được đánh dấu xoá (F06, `BiometricPurgeService`). Lỗi thì cron `biometric-purge` thử lại mỗi giờ, tối đa 10 lần.
  3. BE gọi `FaceEnrollmentHook.notifyChanged` để gỡ khuôn mặt khỏi HGVision/IVSS. Cron reconcile gỡ phần còn sót của người không còn hồ sơ.
  4. Ghi audit: `biometric.consent.withdrawn`, `biometric.delete`, `biometric.purge`.
- Mẫu sinh trắc không "cấp lại" được như mật khẩu. Thu hồi nghĩa là xoá mẫu trên thiết bị và xoá ảnh gốc. Người dùng muốn dùng lại thì đăng ký lại.
- Backup cũ vẫn chứa ảnh đã mã hoá cho tới khi hết vòng giữ backup (7 ngày + 4 tuần).

## 5. Việc còn treo

- Xác nhận với HGVision/IVSS: mẫu có được mã hoá trên thiết bị không, ai truy cập được, xoá có xoá thật không.
- `STORAGE_DRIVER=cloudinary` **không** mã hoá được. Production đang dùng `local`.
