"""Serve the web app and on-demand Market Data captures on loopback."""
from __future__ import annotations

import argparse
import asyncio
from datetime import date, datetime
import hmac
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
import json
import logging
from math import isfinite
import os
from pathlib import Path
import re
import sys
from threading import Lock
from time import monotonic
from urllib.parse import urlsplit
from uuid import uuid4
from zoneinfo import ZoneInfo

from dotenv import load_dotenv
import httpx
from ssi_sdk import AsyncAuth, AsyncData
from ssi_sdk.exceptions import APIError, AuthenticationError, RateLimitError, SSIError, WebSocketError

from .capture_ssi import (
    CaptureError, MARKETS, MAX_BYTES, Profile, collect, market_config, prepare, read_json, save,
)
from .capture_neo import NEO_SNAPSHOT, apply_profile, capture_neo, configured_token

ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / "dist"
CAPTURE_SECONDS = 8
REQUEST_TIMEOUT = 38
NEO_TIMEOUT = 8
OHLC_TIMEOUT = 6
OHLC_REFERENCE_SESSIONS = 5
OHLC_LOOKBACK_DAYS = 31
HOSTED_CAPTURE_INTERVAL = 15
CAPTURE_PATH = "/api/ssi/capture"
MARKET_CAPTURE_PATH = "/api/market/capture"
VIETNAM = ZoneInfo("Asia/Ho_Chi_Minh")
SSI_TRANSPORT_ERRORS = (ConnectionError, httpx.TransportError, WebSocketError)
OHLC_FALLBACK_ERRORS = {
    "SSI_DAY_NOT_AVAILABLE", "SSI_NO_QUOTE", "SSI_SUBSCRIPTION_REJECTED",
    "SSI_CAPTURE_FAILED", "SSI_CAPTURE_TIMEOUT", "SSI_CONNECTION_INTERRUPTED",
}
LOCAL_MARKER = b'<meta name="liquidityguard-local-api" content="offline">'
LOCAL_HTML = (DIST / "index.html").read_bytes().replace(
    LOCAL_MARKER, LOCAL_MARKER.replace(b'"offline"', b'"ssi"'),
)


def trading_day(timestamp=None):
    instant = datetime.fromisoformat(timestamp.replace("Z", "+00:00")) if timestamp else datetime.now(VIETNAM)
    if instant.utcoffset() is None:
        raise ValueError("missing_timezone")
    return instant.astimezone(VIETNAM).date().isoformat()


def matches_instrument(event, symbol, exchange, day):
    return (
        event["symbol"] == symbol
        and event["exchange"] == exchange
        and trading_day(event["received_timestamp"]) == day
    )


def source_is_on_day(event, day):
    if event["source_timestamp"] is not None:
        return trading_day(event["source_timestamp"]) == day
    wire = event["payload"].get("source_fields", {}).get("t")
    # SSI supplies the trading date in the message, even without a verified time offset.
    if isinstance(wire, str) and re.match(r"^\d{4}[-/]\d{2}[-/]\d{2}[ T]", wire):
        return wire[:10].replace("/", "-") == day
    return True


async def capture_symbol(symbol, exchange, profile, trace=None):
    config = market_config()

    async def receive():
        try:
            return await collect(config, {symbol: exchange}, CAPTURE_SECONDS, profile, trace=trace)
        except SSI_TRANSPORT_ERRORS:
            if trace:
                trace("SSI_TRANSPORT_RETRY")
            return await collect(config, {symbol: exchange}, CAPTURE_SECONDS, profile, trace=trace)
    return await asyncio.wait_for(receive(), REQUEST_TIMEOUT)


def select_daily_history(rows, symbol, day, first_day):
    bars = {}
    conflicting_days = set()
    for row in rows:
        if row.symbol != symbol or not isinstance(row.trading_date, str):
            continue
        try:
            session = date.fromisoformat(row.trading_date.replace("/", "-")).isoformat()
        except ValueError:
            continue
        if not first_day <= session <= day:
            continue
        prices = (row.open_price, row.high_price, row.low_price, row.close_price)
        if not (all(type(price) in (int, float) and isfinite(price) and price > 0 for price in prices)
                and row.low_price <= min(row.open_price, row.close_price)
                and max(row.open_price, row.close_price) <= row.high_price
                and type(row.volume) is int and 0 <= row.volume < 2 ** 53):
            continue
        bar = dict(zip(("open", "high", "low", "close", "volume"), (*prices, row.volume)),
                   source="SSI", symbol=symbol, day=session)
        if session in bars and bars[session] != bar:
            conflicting_days.add(session)
        bars[session] = bar
    for session in conflicting_days:
        del bars[session]
    anchor = bars.pop(day, None)
    history = [bars[session] for session in sorted(bars, reverse=True)[:OHLC_REFERENCE_SESSIONS]]
    return {"ohlcv": anchor, "ohlcv_history": history} if anchor or history else None


async def fetch_daily_history(symbol, day):
    anchor = date.fromisoformat(day)
    first_day = date.fromordinal(max(1, anchor.toordinal() - OHLC_LOOKBACK_DAYS)).isoformat()
    async with AsyncAuth(market_config()) as auth:
        await auth.authenticate()
        async with AsyncData(auth) as data:
            rows = await data.market_data.get_ohlc_1day_historical(
                symbol, first_day.replace("-", "/"), day.replace("-", "/"), size=OHLC_LOOKBACK_DAYS + 1,
            )
    return select_daily_history(rows, symbol, day, first_day)


class LocalServer(ThreadingHTTPServer):
    def __init__(self, port, profile_path, capture_dir, bridge_token="", neo_profile_path=None, trace=False):
        super().__init__(("127.0.0.1", port), LocalHandler)
        self.profile_path = profile_path
        self.neo_profile_path = neo_profile_path
        self.capture_dir = capture_dir
        self.bridge_token = bridge_token
        self.capture_lock = Lock()
        self.next_capture = 0.0
        self.neo_token = configured_token()
        self.trace_market_data = trace

    def handle_error(self, request, client_address):
        # A tab can close during header writes, body writes or the next request read.
        if isinstance(sys.exc_info()[1], (ConnectionAbortedError, ConnectionResetError, BrokenPipeError)):
            return
        super().handle_error(request, client_address)


class LocalHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(DIST), **kwargs)

    def log_message(self, _format, *args):
        pass

    def parse_request(self):
        if not super().parse_request():
            return False
        port = self.server.server_port
        if self.headers.get("Host") not in (f"127.0.0.1:{port}", f"localhost:{port}"):
            self.send_json(HTTPStatus.FORBIDDEN, {"error": "LOCAL_HOST_REQUIRED"})
            return False
        return True

    def send_head(self):
        if urlsplit(self.path).path not in ("/", "/index.html"):
            return super().send_head()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(LOCAL_HTML)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        return BytesIO(LOCAL_HTML)

    def send_json(self, status, payload):
        body = json.dumps(payload, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def do_POST(self):
        if self.path not in (CAPTURE_PATH, MARKET_CAPTURE_PATH):
            self.send_json(HTTPStatus.NOT_FOUND, {"error": "NOT_FOUND"})
            return
        allowed = (self.authorized_bridge() if self.server.bridge_token else
                   self.headers.get("Origin") == "http://" + self.headers["Host"])
        if not allowed:
            self.send_json(HTTPStatus.FORBIDDEN, {"error": "LOCAL_ORIGIN_REQUIRED"})
            return
        try:
            payload = self.read_payload(512)
            symbol, exchange = payload["symbol"], payload["exchange"]
            if not isinstance(symbol, str) or not re.fullmatch(r"[A-Z0-9]{1,12}", symbol) or exchange not in MARKETS:
                raise ValueError
            today = trading_day()
            day = payload.get("day", today)
            if not isinstance(day, str) or date.fromisoformat(day).isoformat() != day:
                raise ValueError
        except (KeyError, TypeError, ValueError, TimeoutError):
            self.send_json(HTTPStatus.BAD_REQUEST, {"error": "INVALID_INSTRUMENT"})
            return

        def trace(stage):
            stamp = datetime.now(VIETNAM).isoformat(timespec="seconds")
            print(f"{stamp} Market Data {symbol}/{exchange} {day} {stage}", flush=True)

        report = trace if self.server.trace_market_data else None
        status, result = self.lookup_capture(symbol, exchange, day, today, report)
        if day <= today and result.get("error") in OHLC_FALLBACK_ERRORS:
            if report:
                report("SSI_OHLCV_REQUEST")
            daily = self.lookup_ohlcv(symbol, day)
            if daily is not None:
                if report:
                    count = len(daily["ohlcv_history"]) + (daily["ohlcv"] is not None)
                    report(f"SSI_OHLCV_RECEIVED bars={count}")
                self.send_json(HTTPStatus.OK, {**daily, "quote_error": result["error"]})
                return
        self.send_json(status, result)

    @staticmethod
    def lookup_ohlcv(symbol, day):
        try:
            return asyncio.run(asyncio.wait_for(fetch_daily_history(symbol, day), OHLC_TIMEOUT))
        except (CaptureError, SSIError, OSError, httpx.HTTPError):
            return None

    def read_payload(self, limit):
        length = int(self.headers.get("Content-Length", "0"))
        if (not 1 <= length <= limit or self.headers.get("Transfer-Encoding")
            or self.headers.get_content_type() != "application/json"):
            raise ValueError
        self.connection.settimeout(5)
        payload = json.loads(self.rfile.read(length))
        if not isinstance(payload, dict):
            raise ValueError
        return payload

    def authorized_bridge(self):
        token = self.server.bridge_token
        auth = self.headers.get("Authorization", "")
        return bool(token) and hmac.compare_digest(auth.encode(), f"Bearer {token}".encode())

    def load_cached(self, filename, provider, base):
        if not filename.exists():
            return None
        try:
            capture = read_json(filename, MAX_BYTES)
            if (not isinstance(capture, dict) or capture.get("schema_version") != "1"
                or capture.get("origin") != f"LIVE_{provider}" or not isinstance(capture.get("events"), list)):
                raise ValueError
            day, exchange, symbol = base.parent.parent.name, base.parent.name, base.stem
            quote_kind = NEO_SNAPSHOT if provider == "NEO" else "QUOTE"
            has_quote = False
            for row in capture["events"]:
                if not matches_instrument(row, symbol, exchange, day):
                    raise ValueError
                has_quote |= row["kind"] == quote_kind
            if not has_quote:
                raise ValueError
        except (AttributeError, KeyError, TypeError, ValueError):
            raise CaptureError("SSI_CACHE_ERROR") from None
        if capture.get("profile_applied") is False:
            profile = self.load_profile(provider)
            if profile is not None:
                try:
                    return apply_profile(capture, profile) if provider == "NEO" else prepare(capture, profile)
                except (AttributeError, IndexError, KeyError, TypeError, ValueError):
                    raise CaptureError("SSI_CACHE_ERROR") from None
        return capture

    def load_profile(self, provider):
        path = self.server.neo_profile_path if provider == "NEO" else self.server.profile_path
        if not path:
            return None
        try:
            return Profile.parse(read_json(path, 32_768), provider)
        except CaptureError:
            raise CaptureError("NEO_VERIFICATION_PROFILE" if provider == "NEO" else
                               "INVALID_VERIFICATION_PROFILE") from None

    def find_cached(self, files):
        candidates = []
        invalid = False
        for provider, base in files.items():
            versions = sorted(base.with_suffix("").glob("*.json"), reverse=True)
            for filename in (*versions, base):
                try:
                    capture = self.load_cached(filename, provider, base)
                except CaptureError:
                    invalid = True
                    continue
                if capture is not None:
                    quote_kind = NEO_SNAPSHOT if provider == "NEO" else "QUOTE"
                    last = max(datetime.fromisoformat(row["received_timestamp"].replace("Z", "+00:00"))
                               for row in capture["events"] if row["kind"] == quote_kind)
                    candidates.append((last, capture))
                    break
        if candidates:
            return max(candidates, key=lambda item: item[0])[1]
        if invalid:
            raise CaptureError("SSI_CACHE_ERROR")
        return None

    def lookup_capture(self, symbol, exchange, day, today, trace=None):
        cache = self.server.capture_dir / "on-demand"
        key = Path(day) / exchange / f"{symbol}.json"
        files = {"NEO": cache / "NEO" / key, "SSI": cache / key}
        if day > today:
            return HTTPStatus.NOT_FOUND, {"error": "SSI_DAY_NOT_AVAILABLE"}
        if day < today:
            try:
                saved = self.find_cached(files)
            except CaptureError as error:
                return HTTPStatus.INTERNAL_SERVER_ERROR, {"error": str(error)}
            if saved is not None:
                return HTTPStatus.OK, {"capture": saved, "cached": True}
            return HTTPStatus.NOT_FOUND, {"error": "SSI_DAY_NOT_AVAILABLE"}

        lock = self.server.capture_lock
        if not lock.acquire(blocking=False):
            return HTTPStatus.CONFLICT, {"error": "SSI_CAPTURE_BUSY"}
        try:
            if self.server.bridge_token:
                now = monotonic()
                if now < self.server.next_capture:
                    return HTTPStatus.TOO_MANY_REQUESTS, {"error": "SSI_CAPTURE_COOLDOWN"}
                self.server.next_capture = now + HOSTED_CAPTURE_INTERVAL
            status, result = self.capture_result(symbol, exchange, day, files, trace)
        except CaptureError as error:
            status, result = HTTPStatus.INTERNAL_SERVER_ERROR, {"error": str(error)}
        finally:
            lock.release()
        if "capture" in result:
            return status, result
        if trace:
            trace(f"LIVE_QUOTE_UNAVAILABLE {result['error']}")
        try:
            saved = self.find_cached(files)
        except CaptureError:
            if trace:
                trace("QUOTE_ARCHIVE_INVALID")
            return status, result
        if saved is not None:
            if trace:
                trace("QUOTE_ARCHIVE_FALLBACK")
            return HTTPStatus.OK, {"capture": saved, "cached": True, "quote_error": result["error"]}
        return status, result

    def capture_result(self, symbol, exchange, day, files, trace):
        token = self.server.neo_token
        neo_error = None
        if token:
            try:
                if trace:
                    trace("NEO_ORDER_BOOK_REQUEST")
                task = capture_neo(symbol, exchange, day, token, self.load_profile("NEO"))
                capture = asyncio.run(self.wait_neo(task))
            except CaptureError as error:
                neo_error = str(error)
            except TimeoutError:
                neo_error = "NEO_TIMEOUT"
            except (httpx.HTTPError, ValueError, TypeError):
                neo_error = "NEO_REQUEST_FAILED"
            else:
                if trace:
                    trace("NEO_ORDER_BOOK_RECEIVED")
                return self.save_capture(files["NEO"], capture)
        status, reply = self.capture_ssi(symbol, exchange, day, files["SSI"], trace)
        if neo_error:
            if reply.get("error") == "SSI_BLOCKED_BY_API":
                return HTTPStatus.BAD_GATEWAY, {"error": neo_error}
            reply["neo_status"] = neo_error
        return status, reply

    @staticmethod
    async def wait_neo(task):
        return await asyncio.wait_for(task, NEO_TIMEOUT)

    def save_capture(self, filename, capture):
        try:
            try:
                save(filename, capture)
            except FileExistsError:
                stamp = datetime.now(VIETNAM).strftime("%H%M%S%f")
                save(filename.with_suffix("") / f"{stamp}-{uuid4().hex}.json", capture)
        except (OSError, CaptureError):
            return HTTPStatus.OK, {"capture": capture, "cached": False, "save_error": "SSI_SAVE_FAILED"}
        return HTTPStatus.OK, {"capture": capture, "cached": False}

    def capture_ssi(self, symbol, exchange, day, filename, trace):
        try:
            capture = asyncio.run(capture_symbol(symbol, exchange, self.load_profile("SSI"), trace))
            events = [event for event in capture["events"]
                      if matches_instrument(event, symbol, exchange, day)
                      and source_is_on_day(event, day)]
            quotes = [event for event in events if event["kind"] == "QUOTE" and
                      (event["payload"].get("bids") or event["payload"].get("asks"))]
            if not quotes:
                diagnostics = capture.get("diagnostics", {})
                error = "SSI_NO_QUOTE"
                if diagnostics.get("subscription_rejected") or diagnostics.get("stream_rejected"):
                    error = "SSI_SUBSCRIPTION_REJECTED"
                elif diagnostics.get("stream_failed"):
                    error = "SSI_CAPTURE_FAILED"
                return HTTPStatus.BAD_GATEWAY, {"error": error}
            capture["events"] = events
            if trace:
                trace(f"SSI_QUOTE_RECEIVED count={len(quotes)}")
            return self.save_capture(filename, capture)
        except CaptureError as error:
            return HTTPStatus.SERVICE_UNAVAILABLE, {"error": str(error)}
        except (APIError, AuthenticationError, RateLimitError) as error:
            if error.status_code == 429 or isinstance(error, RateLimitError):
                return HTTPStatus.SERVICE_UNAVAILABLE, {"error": "SSI_RATE_LIMITED"}
            if error.status_code == 403:
                return HTTPStatus.BAD_GATEWAY, {"error": "SSI_ACCESS_DENIED"}
            if error.status_code == 401 or isinstance(error, AuthenticationError):
                return HTTPStatus.BAD_GATEWAY, {"error": "SSI_AUTH_REJECTED"}
            return HTTPStatus.BAD_GATEWAY, {"error": "SSI_CAPTURE_FAILED"}
        except TimeoutError:
            return HTTPStatus.GATEWAY_TIMEOUT, {"error": "SSI_CAPTURE_TIMEOUT"}
        except SSI_TRANSPORT_ERRORS:
            return HTTPStatus.BAD_GATEWAY, {"error": "SSI_CONNECTION_INTERRUPTED"}
        except Exception:
            return HTTPStatus.BAD_GATEWAY, {"error": "SSI_CAPTURE_FAILED"}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8000, help="Loopback HTTP port (default 8000).")
    parser.add_argument("--profile", type=Path, help="Profile with verified SSI price, volume, time and snapshot units.")
    parser.add_argument("--neo-profile", type=Path, help="Profile with verified NEO price, volume and response time.")
    parser.add_argument("--capture-dir", type=Path, default=ROOT / "captures",
                        help="Directory for saved on-demand captures (default: captures/).")
    parser.add_argument("--trace-market-data", action="store_true", help="Print safe Market Data milestones.")
    args = parser.parse_args()
    load_dotenv(Path(__file__).with_name(".env"), override=False, interpolate=False)
    bridge_token = os.getenv("SSI_BACKEND_TOKEN", "").strip()
    logging.disable(logging.CRITICAL)
    try:
        with LocalServer(args.port, args.profile, args.capture_dir, bridge_token, args.neo_profile,
                         args.trace_market_data) as server:
            print(f"LiquidityGuard VN: http://127.0.0.1:{server.server_port}", flush=True)
            server.serve_forever()
    except KeyboardInterrupt:
        pass
    except OSError:
        parser.exit(2, "Không mở được máy chủ cục bộ. Hãy kiểm tra cổng hoặc thử --port 8001.\n")


if __name__ == "__main__":
    main()
