# LiquidityGuard VN

**Đo rủi ro thanh khoản và phân tích chi phí quét sổ lệnh cổ phiếu.** Chọn mã, ngày và mốc quan sát để xem spread, độ sâu và OBI. Trong phần phân tích quy mô, nhập chiều mua hoặc bán để xem lượng sổ lệnh có thể đáp ứng, giá bình quân, chi phí quét và giới hạn khối lượng theo bps.

Gói nộp kèm **31 Quote SSI thật** của HPG, FPT và SSI ngày **02/12/2026**. Người chấm có thể chạy trên máy và phát lại các bản ghi này mà không cần cấu hình khóa.

- [Báo cáo cuối kỳ](report/Bao-cao-LiquidityGuard-VN.docx)
- [Kiểm thử và ví dụ đối chiếu](docs/QA.md)
- [Bằng chứng từ SSI thật](docs/SSI-LIVE-RESULTS.md)
- [Thu dữ liệu và triển khai nâng cao](docs/OPERATIONS.md)

## Cấu trúc dự án

```text
LiquidityGuard-VN/
├── collector/                   # Backend tra cứu và thu thập dữ liệu thị trường
│   ├── serve.py                 # Khởi động web và phục vụ API tra cứu
│   ├── capture_ssi.py           # Thu Quote từ SSI FastConnect
│   ├── capture_neo.py           # Kết nối nguồn dữ liệu NEO API
│   ├── configure_ssi.py         # Cài đặt hoặc cập nhật khóa SSI trên máy chạy
│   ├── fetch_catalog.py         # Lấy danh mục mã chứng khoán
│   ├── .env.example             # Mẫu cấu hình nguồn dữ liệu
│   └── requirements.txt        # Thư viện Python
├── dist/                        # Giao diện web và logic phân tích
│   ├── index.html               # Màn hình chào, tổng quan và phân tích quy mô lệnh
│   ├── app.js                   # Tra cứu, phát lại Quote và hiển thị kết quả
│   ├── engine.js                # Tính spread, độ sâu, VWAP và chi phí quét
│   ├── analysis.js              # So sánh thanh khoản và tính chỉ tiêu từ OHLCV
│   ├── style.css                # Kiểu trình bày giao diện
│   └── market-data/
│       └── catalog.json         # Danh mục mã dùng cho ô chọn và tìm kiếm
├── captures/                    # Quote SSI đã lưu để phát lại và đối chiếu
│   └── on-demand/2026-12-02/HOSE/
│       ├── FPT.json
│       ├── HPG.json
│       └── SSI.json
├── docs/
│   ├── OPERATIONS.md            # Hướng dẫn vận hành
│   ├── QA.md                    # Ca kiểm thử và cách tái lập kết quả
│   ├── SSI-LIVE-RESULTS.md       # Kết quả kiểm tra với SSI thực tế
│   └── evidence/                # Bản tin và kết quả kiểm tra API đã lọc
├── hosting/                     # Mã chuyển tiếp yêu cầu khi triển khai web
├── scripts/                     # Công cụ đóng gói và chuẩn bị dữ liệu cho web
├── tests/                       # Kiểm thử công thức, giao diện và backend
├── report/
│   └── Bao-cao-LiquidityGuard-VN.docx
├── package.json                 # Lệnh kiểm thử JavaScript
└── README.md                    # Giới thiệu, cài đặt và hướng dẫn sử dụng
```

## 1. Cài đặt và mở web

**Cần Python 3.10 trở lên**, khuyến nghị Python 3.12, cùng một trình duyệt như Chrome, Edge hoặc Firefox. Lần cài thư viện đầu tiên cần Internet. Node.js dùng cho bộ kiểm thử JavaScript và đóng gói bản triển khai. [Tải Python](https://www.python.org/downloads/)

Giải nén ZIP. Mở thư mục `LiquidityGuard-VN` có `README.md`, `collector/` và `dist/`. Chạy lệnh từ thư mục này.

### Windows với PowerShell

1. Trong File Explorer, gõ `powershell` vào thanh địa chỉ của thư mục dự án rồi nhấn Enter. Kiểm tra vị trí và phiên bản Python.

   ```powershell
   Test-Path .\collector\serve.py
   python --version
   ```

   Kết quả đầu cần là `True`. Nếu Windows chưa nhận lệnh `python`, cài Python, đóng cửa sổ PowerShell, mở lại trong thư mục dự án và kiểm tra phiên bản.

   ```powershell
   winget install --exact --id Python.Python.3.12 --source winget
   ```

2. Chạy từng dòng để tạo môi trường và cài thư viện. Lệnh `Test-Path` cần trả `True` trước khi chạy lệnh cài.

   ```powershell
   python -m venv .venv
   Test-Path .\.venv\Scripts\python.exe
   .\.venv\Scripts\python.exe -m pip install -r .\collector\requirements.txt
   ```

3. Chạy lệnh để dán API nhằm thực hiện truy xuất dữ liệu (có thể chạy

   ```powershell
   .\.venv\Scripts\python.exe -m collector.configure_ssi
   ```

4. Khởi động backend.

   ```powershell
   .\.venv\Scripts\python.exe -m collector.serve
   ```

### macOS hoặc Linux

Trong Terminal ở thư mục dự án, chạy từng dòng.

```bash
python3 --version
python3 -m venv .venv
.venv/bin/python -m pip install -r collector/requirements.txt
.venv/bin/python -m collector.serve
```

### Mở và dừng dự án

Khi terminal in `LiquidityGuard VN: http://127.0.0.1:8000`, mở địa chỉ đó trong trình duyệt. Giữ terminal mở khi đang dùng ứng dụng. Nhấn **Ctrl+C** để dừng. Những lần chạy sau, dùng lại lệnh khởi động backend ở bước cuối.

Nếu cổng 8000 đã được dùng, thêm `--port 8010` vào lệnh khởi động và mở địa chỉ mới mà backend in ra. [Mở web cục bộ](http://127.0.0.1:8000)

## 2. Thử ngay với Quote đi kèm

1. Trên web, bấm **BẮT ĐẦU**. Chọn **HOSE → FPT → 02/12/2026**, rồi bấm **Kiểm tra**.
2. Tại mốc phát lại mặc định **14:16:34**, đối chiếu độ sâu mua **114.600** và bán **145.200** theo đơn vị nguồn.
3. Bấm **Phân tích tại mốc này**. Giữ chiều **Mua** và nhập **50.000**. Kết quả gồm giá bình quân **45.308,50** và chi phí quét **425.000** theo tích giá × khối lượng nguồn. Giới hạn **5 bps** cho khối lượng tối đa **75.868** theo đơn vị nguồn. Bấm **Tải JSON** để lưu kết quả.

Trong **Kết luận rủi ro thanh khoản**, tỷ lệ đáp ứng dưới 100% được ghi là **Thiếu độ sâu**. Khi đáp ứng đủ, web so chi phí quét với giới hạn bps bạn nhập. Với FPT và giới hạn 5 bps, yêu cầu mua **90.000** cho kết luận **Đủ độ sâu · Vượt giới hạn chi phí**, còn yêu cầu mua **200.000** thiếu **54.800** theo đơn vị nguồn.

Bạn có thể tra thêm HPG hoặc SSI trên HOSE cùng ngày. Hồ sơ xác minh đơn vị và cờ phiên của các đoạn thu ngắn này còn thiếu, nên giao diện ghi theo đơn vị nguồn. Báo cáo có bảng từng mức giá và phép tính tay. [Đối chiếu kết quả FPT](docs/QA.md)

## 3. Bật lấy dữ liệu trực tiếp

### SSI FastConnect

Dừng backend nếu đang chạy. Từ thư mục dự án, nhập khóa Market Data một lần.

**Windows**

```powershell
.\.venv\Scripts\python.exe -m collector.configure_ssi
```

**macOS hoặc Linux**

```bash
.venv/bin/python -m collector.configure_ssi
```

Nhập API Key và API Secret khi được hỏi. Terminal hiển thị nội dung khi gõ hoặc dán. Với Client ID, nhấn Enter nếu tài khoản không yêu cầu. Lệnh báo **Đã lưu cấu hình SSI** sau khi cập nhật `collector/.env`. Có thể chạy lại lệnh để đổi khóa. Khởi động lại backend sau khi lưu.

### NEO API

Nếu dùng NEO, sao chép `collector/.env.example` thành `collector/.env` khi tệp chưa tồn tại. Mở tệp và đặt `NEO_ACCESS_TOKEN`. Cần token còn hạn, quyền dữ liệu và IP đã đăng ký với VPBankS. Với cấu hình chỉ dùng SSI, để trống trường NEO. [Tài liệu xác thực NEO](https://neoinvest.vpbanks.com.vn/neo-openapi/docs/auth/token)

### Cách nút Kiểm tra lấy dữ liệu

| Ngày tra cứu | Dữ liệu ưu tiên |
| --- | --- |
| Hôm nay theo giờ Việt Nam | Mỗi lượt tra hợp lệ thử lấy dữ liệu mới. Backend thử NEO khi đã cấu hình, rồi thử SSI nếu thiếu sổ lệnh trực tiếp. Khi cần phát lại, web ghi lý do và giờ nhận của Quote lưu. |
| Ngày đã qua | Quote đã lưu của đúng ngày. Khi kho thiếu Quote, backend thử lấy nến SSI của ngày chọn và tối đa 5 phiên trước. |

Có thể thêm `--trace-market-data` vào lệnh khởi động để xem các mốc xác thực, đăng ký, nhận và phát lại trên terminal. Các phép tính theo nến ngày mô tả khối lượng và dao động giá. Spread, độ sâu và chi phí quét cần sổ lệnh. Xem [Quote SSI](https://developers.ssi.com.vn/en/docs/api-reference/subscribeUnsubscribeMarketData) và [OHLC SSI](https://developers.ssi.com.vn/en/docs/api-reference/data-ohlc).

## 4. Kiểm thử và cấu trúc gói

Chạy kiểm thử Python trong môi trường đã cài thư viện.

```powershell
.\.venv\Scripts\python.exe -m unittest discover -s tests -p 'test_*.py'
```

Trên macOS hoặc Linux, thay đường dẫn Python bằng `.venv/bin/python`. Để chạy bộ kiểm thử JavaScript, dùng Node.js 20 trở lên.

```text
npm ci
npm test
```

| Thư mục | Nội dung |
| --- | --- |
| `collector/` | Backend, bộ thu NEO/SSI, cấu hình mẫu và thư viện Python |
| `dist/` | Giao diện, danh mục mã, công thức và biểu đồ |
| `captures/on-demand/` | Quote thật đã lưu theo nguồn, ngày, sàn và mã |
| `tests/` | Kiểm thử tự động và dữ liệu đối chiếu |
| `docs/` | Bằng chứng API, nhật ký kiểm thử và hướng dẫn nâng cao |
| `hosting/`, `scripts/` | Tạo kho tra cứu và đóng gói khi triển khai web |
| `report/` | Báo cáo Word có chỗ điền thông tin sinh viên |

## Xử lý lỗi thường gặp

| Hiện tượng | Cách xử lý |
| --- | --- |
| `Test-Path .\collector\serve.py` trả `False` | Vào thư mục con có `README.md` và `collector/`, rồi mở lại PowerShell tại đó. |
| PowerShell chưa nhận `python` | Cài Python 3.10 trở lên, mở lại terminal và chạy `python --version`. |
| Thiếu `.venv\Scripts\python.exe` | Chạy `python -m venv .venv`, rồi kiểm tra đường dẫn theo bước 2. |
| Web tại cổng 8000 không mở được | Xem terminal backend và địa chỉ in ra. Dùng `--port 8010` nếu cổng đang bận. |
| SSI từ chối xác thực hoặc quyền truy cập | Kiểm tra quyền Market Data, chạy lại `collector.configure_ssi` và khởi động lại backend. |
| Hôm nay chưa thấy Quote mới | Thử cùng mã trong giờ giao dịch. Có thể dùng FPT ngày 02/12/2026 để kiểm tra phát lại. |
| Mục so sánh thiếu mốc chung | Tra hai bản ghi đã xác minh cùng nguồn, cùng sàn và chọn khung giờ cả hai có dữ liệu. |
| Từng thấy `WinError 10053` | Xem trạng thái lần tra kế tiếp. Backend xử lý kết nối cục bộ bị ngắt và thử lại một lần nếu đường truyền SSI bị gián đoạn. |
