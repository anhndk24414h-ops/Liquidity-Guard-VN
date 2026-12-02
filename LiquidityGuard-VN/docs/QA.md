# Kiểm thử và tái lập kết quả

## Bộ kiểm thử tự động

| Nhóm | Số ca | Phạm vi |
| --- | ---: | --- |
| JavaScript | 46 | Công thức tài chính, phát lại, so sánh theo khung giờ, giao diện, kho dữ liệu và chuyển tiếp backend |
| Python | 33 | Thu nhận SSI, adapter NEO, hợp lệ hóa dữ liệu, cấu hình giao tiếp và truy vấn backend |

Chạy từ thư mục dự án theo mục **Kiểm thử** trong [README](../README.md). Các ca tự động dùng dữ liệu đối chiếu trong `tests/` và lớp vận chuyển giả lập. Bằng chứng với SSI thật được ghi trong [kết quả kiểm thử SSI](SSI-LIVE-RESULTS.md).

## Các ca kiểm chứng chính

| Ca | Dữ liệu và cách đối chiếu | Kết quả |
| --- | --- | --- |
| Công thức spread, độ sâu và OBI | 18 chỉ số chuẩn, đối chiếu với phép tính Python | Khớp giá trị đối chiếu |
| Phân tích Mua/Bán | 36 trường hợp chuẩn và 600 kịch bản đối chiếu với phép tính theo từng cổ phiếu | Khớp khối lượng, giá bình quân và chi phí |
| Giới hạn chi phí quét | So lượng tối đa với cách thử lần lượt từng khối lượng nguyên | Khớp ở cả hai chiều, gồm giới hạn 0 bps và khối lượng thập phân theo nguồn |
| Kết luận rủi ro thanh khoản | Đổi khối lượng và giới hạn bps trên cùng sổ lệnh | Phân biệt đủ trong giới hạn, đủ nhưng vượt chi phí và thiếu độ sâu. Thiếu độ sâu vẫn được báo khi giới hạn nhập sai |
| Chuỗi thời gian | Bản tin trùng, đến muộn, thiếu một phía, sổ chéo, mất kết nối, Quote quá hạn và cờ phiên | Kiểm soát việc sử dụng lại dữ liệu tại các mốc phát lại |
| So sánh mã hoặc phiên | Ghép cùng giờ Việt Nam, lấy trung vị từng phút, kiểm tra trường hợp không có mốc chung hoặc khớp thiếu | Hiển thị độ phủ và chỉ tiêu trên tập mốc phù hợp |
| Tra cứu hôm nay | Hai lượt gọi cùng mã có hai phản hồi mới, lượt sau thiếu Quote | Hai lượt đầu trả và lưu riêng kết quả mới. Lượt thiếu Quote phát lại bản gần nhất |
| Tra cứu lịch sử | Mã và ngày có Quote lưu, ngày thiếu Quote và ngày chưa có nến | Phát lại đúng ngày hoặc hiện OHLCV có phân loại. Các phiên trước được ghi đúng ngày |
| Lỗi kết nối | Timeout, sai quyền, ngắt socket và lỗi ghi kho | Cảnh báo phù hợp. Khi ghi kho lỗi, kết quả mới vẫn hiện kèm trạng thái chưa lưu |
| Bảo vệ phạm vi | Yêu cầu sai nguồn, khóa chuyển tiếp sai, cổng HTTP cục bộ | Chặn yêu cầu không phù hợp. Thao tác phân tích được tính trong trình duyệt |
| Adapter NEO | Phản hồi HTTP được mô phỏng, kiểm tra quyền, dữ liệu và thứ tự chuyển sang SSI | Qua kiểm thử mô phỏng. Tài khoản NEO thật còn chờ kiểm chứng |

## Đối chiếu bằng bản ghi FPT thật

Tra **HOSE → FPT → 02/12/2026**, mở **Phân tích tại mốc này** và nhập **50.000** cho chiều **Mua**. Tại mốc mặc định 14:16:34, Quote cuối được nhận lúc 14:16:33,633878 giờ Việt Nam.

- Tổng độ sâu mua **114.600**, bán **145.200** theo đơn vị nguồn. Spread **50** theo đơn vị giá nguồn và OBI khoảng **−0,1178**.
- Khối lượng 50.000 đi qua hai mức bán. Giá bình quân **45.308,50**, chi phí quét **425.000** theo tích giá và khối lượng nguồn.
- Giới hạn 5 bps cho khối lượng nguyên tối đa **75.868** theo đơn vị nguồn. Giới hạn 0 bps cho **41.500** ở giá bán tốt nhất.
- Tệp JSON xuất từ giao diện ghi chế độ `OBSERVED_SOURCE_UNITS`. Báo cáo có phép tính tay để đối chiếu.

Quote đi kèm là các đoạn thu ngắn, dùng cho phát lại và kiểm tra kết quả tại mốc. So sánh chuẩn hóa theo thời gian cần dữ liệu có hồ sơ xác minh và cùng mốc giờ.
