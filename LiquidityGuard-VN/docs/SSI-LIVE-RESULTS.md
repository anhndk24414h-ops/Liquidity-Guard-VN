# Bằng chứng kiểm thử SSI FastConnect

Các lượt dưới đây chạy ngày **02/12/2026** theo giờ Việt Nam với SSI Python SDK **3.3.2**, dùng quyền Market Data. Các tệp bằng chứng gồm những trường thị trường phục vụ đối chiếu.

## Kiểm thử trực tiếp luồng dữ liệu

Lượt kiểm thử bắt đầu lúc 14:12:59 với HPG, FPT và SSI. Tệp [kết quả JSON](evidence/ssi-fastconnect/2026-12-02/results.json), [bản tin gốc đã lọc](evidence/ssi-fastconnect/2026-12-02/raw.json) và [bản chuẩn hóa](evidence/ssi-fastconnect/2026-12-02/normalized.json) ghi cùng lượt này.

| Mục | Kết quả | Dữ liệu quan sát |
| --- | --- | --- |
| Xác thực | Đạt | SDK lấy được access token |
| Quote | Đạt | 11 bản tin hợp lệ trong lượt probe |
| Trade | Đạt | 2 bản tin hợp lệ trong lượt probe |
| OHLCV | Đạt | 6 nến ngày HPG trong khoảng truy vấn 22/11–01/12/2026 |
| Kết nối lại | Đạt | SDK mở lại kết nối và nhận dữ liệu sau khi đăng ký lại |

Trade được dùng trong lượt kiểm tra API. Mô hình phân tích tại mốc của sản phẩm lấy các mức mua, bán từ Quote.

## Kho bàn giao cho người chấm

| Mã trên HOSE | Số Quote | Giờ backend nhận |
| --- | ---: | --- |
| HPG | 3 | 14:16:15–14:16:22 |
| FPT | 13 | 14:16:28–14:16:33 |
| SSI | 15 | 14:32:12–14:32:19 |

Ba tệp có tổng cộng **31 Quote**, nằm tại `captures/on-demand/2026-12-02/HOSE/`. Kho này và lượt probe ở mục trên được lưu riêng. Mỗi bản tin HPG và FPT trong kho có ba mức có giá và khối lượng mỗi phía, sau đó là các cặp đệm `0/0`. Tệp giữ phần trường nguồn và các mức đã chuẩn hóa để có thể kiểm tra lại. Các bản ghi đi kèm thiếu cờ phiên và hồ sơ đơn vị đã xác minh. Phân tích tại mốc hiển thị theo đơn vị nguồn.

## Kiểm thử nút Kiểm tra gọi API trước

| Truy vấn | Kết quả |
| --- | --- |
| VNM ngày 02/12, lúc 20:10–20:11, kho thử chưa có Quote | SSI xác thực, mở WebSocket và gửi đăng ký Quote. Ngoài phiên, luồng không trả Quote trong thời gian chờ. REST trả nến ngày chọn và 5 nến trước đó. |
| FPT ngày 02/12, hai lượt lúc 20:11, kho đã có Quote | Cả hai lượt đều xác thực, mở WebSocket và gửi đăng ký. Sau khi chưa có Quote mới, web phát lại bản nhận lúc 14:16:33. |
| FPT ngày 01/12, lúc 20:11 | REST trả nến ngày đã chọn và 5 nến trước đó. Lượt tra ngày cũ dùng kho sổ lệnh hoặc dữ liệu ngày. |

Có thể bật nhật ký mốc kỹ thuật bằng `--trace-market-data` trên terminal. Xem [Quote và cờ phiên SSI](https://developers.ssi.com.vn/en/docs/api-reference/subscribeUnsubscribeMarketData) và [OHLC SSI](https://developers.ssi.com.vn/en/docs/api-reference/data-ohlc).
