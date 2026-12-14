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


## Hiệu chỉnh A2 và B1 ngày 14/12/2026

Chỉ ký hiệu **Camera AI màu đỏ** trên bản vẽ là camera thuộc danh mục này. Không gắn vào các ký hiệu Camera an ninh màu xanh. Lần hiệu chỉnh A1 trước chưa bao gồm A2 và B1.

Migration `20261214000001-MatchA2B1CameraAiDrawingPoints` đối chiếu số bản vẽ trong CameraAI.xlsx với ký hiệu AI trên ảnh mặc định:

| Camera | Điểm Excel | Tọa độ cũ | Tọa độ mới | Vị trí trên ảnh |
| --- | --- | --- | --- | --- |
| HT-1 | 3 | 593, 285 | 621, 316 | Ký hiệu AI phía dưới Hội trường |
| HT-2 | 4 | 593, 368 | 621, 217 | Ký hiệu AI phía trên Hội trường |
| B1-1 | 1 | 220, 246 | 224, 113 | Ký hiệu AI bên trái sảnh |
| B1-2 | 4 | 922, 248 | 926, 116 | Ký hiệu AI bên phải sảnh |

Tọa độ quy đổi từ A2-1.png (1686×884), B1-G.png (2978×1178) về bề rộng 1000. Chỉ cập nhật điểm còn giữ tọa độ gốc, đúng tầng và số bản vẽ; bỏ qua tầng có ảnh tải lên riêng. Giữ góc quay, thông tin thiết bị và liên kết phòng/khu vực. Hướng nhìn thực tế chưa được xác nhận tại hiện trường. Đã kiểm tra up/down trong transaction, bảo vệ điểm chỉnh tay và áp dụng migration trên database local.


## Ánh xạ A1 theo ảnh người dùng đánh mã ngày 14/12/2026

Ảnh đánh mã mới là căn cứ ưu tiên cho A1, thay cho cách diễn giải số Phải/Trái trong Excel trước đó. Sai sót trước là **gán mã thiết bị vào nhầm ký hiệu**, không phải chỉ lệch vài pixel. Migration `20261214000002-MatchA1CameraCodesToAnnotatedPlan` đổi 14 điểm; G-5 đã đúng nên giữ nguyên.

- Tầng trệt: G-6 đầu trái; G-7/G-8 cặp trái trên/dưới; G-9 bên trái sảnh giữa; G-5 dưới thang máy giữa; G-4 bên phải sảnh giữa; G-2/G-3 cặp phải trên/dưới; G-1 đầu phải.
- Lầu 1: T1-4 đầu trái, T1-5/T1-6 cặp giữa bên trái, T1-3 bên phải khoảng thông tầng, T1-1 đầu phải.
- **T1-2 chưa được xác nhận trực tiếp:** ảnh ghi bị lỗi và không đánh nhãn. Tạm suy ra là điểm AI còn lại cạnh T1-3 (572,148); cần xác nhận tại hiện trường.

Giữ nguyên IP, serial, mã thiết bị, liên kết HGVision, phòng/khu vực và góc quay. Chỉ thay vị trí của mã trên ảnh mặc định nếu còn đúng vị trí của hai migration A1 trước; bảo vệ điểm đã chỉnh tay/ảnh riêng. Đã kiểm tra 14 điểm và hoàn tác trong transaction, sau đó áp dụng migration local. Không tạo ảnh đối chiếu đưa vào Git.
