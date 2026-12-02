"""Save SSI FastConnect Market Data credentials for the collector."""
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory

from dotenv import dotenv_values, set_key


ENV_FILE = Path(__file__).with_name(".env")


def save_credentials(path, settings):
    try:
        current = path.read_text(encoding="utf-8-sig")
    except FileNotFoundError:
        current = ""

    # Stage all three fields together so a failed write leaves the old file usable.
    with TemporaryDirectory(prefix=".env.", dir=path.parent) as directory:
        staged = Path(directory) / path.name
        staged.write_text(current, encoding="utf-8")
        staged.chmod(0o600)
        for name, value in settings.items():
            # A trailing backslash can escape the closing quote in dotenv.
            # The collector trims the extra space after loading the value.
            literal = json.dumps(value + (" " if value.endswith("\\") else ""), ensure_ascii=False)
            set_key(staged, name, literal, quote_mode="never")
        written = dotenv_values(staged, interpolate=False)
        if any(written.get(name, "").strip() != value for name, value in settings.items()):
            raise ValueError("SSI settings did not round-trip")
        staged.replace(path)


def read_field(label, *, optional=False):
    prompt = f"{label} (nhấn Enter nếu không có): " if optional else f"{label}: "
    while True:
        value = input(prompt).strip()
        if value and value.isprintable():
            print(f"Đã nhận {label}.")
            return value
        if not value and optional:
            print(f"Đã bỏ qua {label}.")
            return ""
        reason = "đang trống" if not value else "chứa ký tự không hợp lệ"
        print(f"{label} {reason}. Hãy nhập lại.")


def main():
    try:
        key = read_field("SSI API Key")
        secret = read_field("SSI API Secret")
        client_id = read_field("SSI Client ID", optional=True)
    except (EOFError, KeyboardInterrupt):
        print("\nĐã hủy cấu hình SSI.", file=sys.stderr)
        return 1

    try:
        save_credentials(ENV_FILE, {"SSI_API_KEY": key, "SSI_API_SECRET": secret, "SSI_CLIENT_ID": client_id})
    except (OSError, ValueError):
        print("Không lưu được collector/.env. Kiểm tra quyền ghi của thư mục dự án.", file=sys.stderr)
        return 1

    print("Đã lưu cấu hình SSI vào collector/.env. Khởi động lại backend nếu đang chạy.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
