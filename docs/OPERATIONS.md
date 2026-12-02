# Thu dữ liệu, xác minh và triển khai

Các lệnh dưới đây chạy từ thư mục dự án với Python đã cài thư viện theo [README](../README.md). Dùng trình Python trong `.venv`.

## Thu và lưu Quote

Có thể dùng danh mục đi kèm tại `dist/market-data/catalog.json` hoặc lấy danh mục từ SSI.

```bash
python -m collector.fetch_catalog --boards HOSE HNX UPCOM --out captures/catalog.json
```

Thu một nhóm mã trong cửa sổ quan sát. Đặt tên đầu ra riêng cho từng lần chạy.

```bash
python -m collector.capture_ssi --symbols HPG:HOSE,FPT:HOSE,VNM:HOSE --seconds 300 --out captures/nhom-01.json
```

Dùng `--board HOSE` thay cho `--symbols` để đăng ký Quote toàn sàn trong phạm vi quyền được cấp. Bộ thu lưu các mã phát bản tin trong cửa sổ quan sát, cùng cờ phiên nếu nhận được. Mỗi lượt tra thành công trên web cũng ghi riêng dữ liệu vào `captures/on-demand/`.

## Xác minh và xây kho so sánh

Đối chiếu giá, đơn vị khối lượng, múi giờ nguồn và độ đầy đủ các mức với dữ liệu tham chiếu được cấp quyền. Hồ sơ xác minh có các trường sau.

| Trường | Giá trị |
| --- | --- |
| `source` | `SSI` hoặc `NEO` |
| `source_timezone` | Tên múi giờ IANA đã xác minh |
| `price_unit` | `VND` hoặc `THOUSAND_VND` theo bằng chứng |
| `volume_unit` | `SHARES` khi đã xác minh |
| `full_book` | `true` sau khi xác minh đủ mức nguồn công bố |
| `evidence` | Mô tả hoặc tham chiếu đối chiếu |

Backend nhận hồ sơ SSI bằng `--profile profile.json` và hồ sơ NEO bằng `--neo-profile neo-profile.json`. Với hồ sơ SSI đã xác minh, có thể chuẩn hóa bản lưu và xây kho tra cứu cho web.

```bash
python -m collector.capture_ssi --prepare captures/nhom-01.json --profile profile.json --out captures/nhom-01-reviewed.json
node scripts/build-market-cache.cjs captures/catalog.json captures/web-market-data captures/nhom-01-reviewed.json
```

Để cung cấp kho theo ngày cho web, đưa kết quả đã xây vào `dist/market-data/` theo quyền phân phối của nguồn dữ liệu. Khi so sánh mã hoặc phiên, tra lần lượt hai bản ghi cùng nguồn và cùng sàn. Chọn cửa sổ theo giờ Việt Nam có dữ liệu ở cả hai bên. Chỉ tiêu theo thời gian dùng trung vị theo phút ở các mốc 5 giây hợp lệ chung.

## Nối web công khai với backend

Backend có thể chạy trên máy chủ có HTTPS, kết nối được tới nguồn dữ liệu và có thư mục lưu trữ bền vững. Đặt biến bí mật `SSI_BACKEND_TOKEN` cho tiến trình Python. Ví dụ khởi động tại máy chủ.

```bash
python -m collector.serve --port 8010 --capture-dir /path/to/persistent/captures
```

Reverse proxy chuyển tiếp điểm cuối thu dữ liệu. Ví dụ với Caddy.

```caddyfile
backend.example.com {
    reverse_proxy /api/ssi/capture 127.0.0.1:8010 {
        header_up Host 127.0.0.1:8010
    }
}
```

Đặt `SSI_BACKEND_ORIGIN` thành địa chỉ gốc HTTPS và cấu hình `SSI_BACKEND_TOKEN` trùng giá trị backend trong môi trường bí mật của Sites. Khóa SSI và token NEO nằm ở backend Python. Nếu muốn đóng gói Worker, từ thư mục dự án chạy `node scripts/build-hosted.cjs <thư-mục-kết-quả>`.

Sau khi sửa CSS hoặc JavaScript trong `dist/`, chạy `npm run stamp-assets` trước khi kiểm thử hoặc đóng gói. Sau khi đổi khóa hay hồ sơ, khởi động lại backend.
