# Đối chiếu vị trí camera A1

Bản căn thử theo ký hiệu camera AI trên ảnh mặt bằng hiện có. Chưa xác nhận mã thiết bị với bản vẽ đánh số tại hiện trường. Tọa độ dùng khung rộng 1000; y quy đổi cùng tỷ lệ với x. Hướng quay giữ nguyên.

| Camera | Tọa độ cũ (x, y) | Tọa độ mới (x, y) |
| --- | --- | --- |
| G-1 | 177, 173 | 89, 167 |
| G-2 | 216, 159 | 131, 173 |
| G-3 | 214, 181 | 131, 182 |
| G-4 | 504, 148 | 498, 141 |
| G-5 | 431, 189 | 403, 189 |
| G-6 | 576, 188 | 594, 191 |
| G-7 | 794, 178 | 865, 182 |
| G-8 | 802, 159 | 865, 173 |
| G-9 | 832, 174 | 907, 167 |
| T1-1 | 215, 160 | 135, 127 |
| T1-2 | 444, 174 | 426, 148 |
| T1-3 | 457, 179 | 440, 157 |
| T1-4 | 550, 179 | 558, 157 |
| T1-5 | 565, 174 | 572, 148 |
| T1-6 | 794, 161 | 862, 127 |

Chỉ căn lại camera A1 tầng trệt và tầng 1 có tọa độ gốc. Bỏ qua tọa độ đã chỉnh tay và tầng có ảnh tải lên riêng. Không đổi IP, serial, trạng thái, phòng, khu vực, liên kết HGVision hoặc hướng quay. A1 tầng 2, A2, B1 và các cổng giữ nguyên. Migration có thể hoàn tác các điểm vẫn còn nguyên tọa độ mới.

## Hiệu chỉnh theo CameraAI.xlsx

Đã đối chiếu sheet IP camera và 3 ảnh đánh số nhúng trong workbook. Thông tin mã/model/tủ/số bản vẽ/serial/IP của 32 camera khớp danh mục gốc trong code. Bản căn thử đầu tiên có 6 điểm nhầm thứ tự; migration 20261213000002 sửa lại:

| Camera | Điểm trên bản vẽ Excel | Tọa độ căn thử | Tọa độ sau đối chiếu |
| --- | --- | --- | --- |
| G-2 | 2 - Phải | 131, 173 | 131, 182 |
| G-3 | 3 - Phải | 131, 182 | 131, 173 |
| G-4 | 6 - Phải | 498, 141 | 403, 189 |
| G-5 | 8 - Phải | 403, 189 | 498, 141 |
| T1-4 | 1 - Trái | 558, 157 | 862, 127 |
| T1-6 | 4 - Trái | 862, 127 | 558, 157 |

Bảng đầu tài liệu mô tả lần căn thử; bảng này là hiệu chỉnh tiếp theo và có ưu tiên cho 6 mã trên. Đây là đối chiếu điểm trên bản vẽ, chưa kiểm tra hướng quay thật hoặc camera trực tiếp. Giữ nguyên góc nhìn đang lưu. Không suy diễn phòng từ tên tủ A1-101/A1-102 vì đây là tủ kết nối. Các tầng khác và liên kết phòng/khu vực chưa thay đổi trong hai migration này.
