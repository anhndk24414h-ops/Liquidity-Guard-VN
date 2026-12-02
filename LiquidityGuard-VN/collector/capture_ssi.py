"""Read-only SSI FastConnect collection and offline preparation for LiquidityGuard."""
from __future__ import annotations

import argparse
import asyncio
from collections import Counter
from dataclasses import dataclass
from datetime import datetime, timezone
from decimal import Decimal
import json
import logging
import os
from pathlib import Path
import re
import sys
from tempfile import NamedTemporaryFile
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from dotenv import load_dotenv
from ssi_sdk import AsyncAuth, AsyncStream, Config
from ssi_sdk.constant import WS_ROUTE_ERROR
from ssi_sdk.exceptions import AuthenticationError

UTC = timezone.utc
MARKETS = ("HOSE", "HNX", "UPCOM")
DEFAULT_SYMBOLS = "HPG:HOSE,FPT:HOSE,VNM:HOSE"
FLAGS = {"LO": "CONTINUOUS", "ATO": "ATO", "ATC": "ATC", "BREAK": "BREAK", "CLOSED": "CLOSED"}
WIRE_FORMAT = "SSI_MARKET_WIRE_V1"
MAX_BYTES = 24 * 1024 * 1024
TIME_TEXT = re.compile(r"[\dT: ./+\-Z]{8,40}")
NUMBER_TEXT = re.compile(r"\d{1,18}(?:\.\d{1,6})?")


class CaptureError(ValueError):
    """Expected error safe to display without raw request, response or keys."""


def iso(stamp):
    return stamp.astimezone(UTC).isoformat(timespec="microseconds")


def numeric(value):
    # SSI's documented market fields are decimal strings. Parse JSON integers
    # exactly too, but decline binary floats rather than guess a scale.
    if type(value) in (int, str) and NUMBER_TEXT.fullmatch(str(value)):
        return value
    return None


def time_text(value):
    return value if isinstance(value, str) and TIME_TEXT.fullmatch(value) else None


def levels(value):
    if not isinstance(value, list) or len(value) > 500:
        return None
    rows = []
    for pair in value:
        if not isinstance(pair, list) or len(pair) != 2:
            return None
        price, quantity = pair
        p = price if price in ("ATO", "ATC") else numeric(price)
        q = numeric(quantity)
        if p is None or q is None:
            return None
        rows.append([p, q])
    return rows


def book_levels(rows):
    if rows is None:
        return None
    end = len(rows)
    while end:
        price, quantity = rows[end - 1]
        if price in ("ATO", "ATC") or Decimal(price) != 0 or Decimal(quantity) != 0:
            break
        end -= 1
    return rows[:end]


@dataclass(frozen=True)
class Profile:
    timezone: ZoneInfo
    price_unit: str

    @classmethod
    def parse(cls, body, source="SSI"):
        try:
            if (not isinstance(body, dict) or body.get("source") != source
                or body.get("price_unit") not in ("VND", "THOUSAND_VND")
                or body.get("volume_unit") != "SHARES" or body.get("full_book") is not True
                or not isinstance(body.get("evidence"), str) or not body["evidence"].strip()):
                raise ValueError
            return cls(ZoneInfo(body["source_timezone"]), body["price_unit"])
        except (KeyError, TypeError, ValueError, ZoneInfoNotFoundError):
            raise CaptureError("INVALID_VERIFICATION_PROFILE") from None

    def clock(self, value):
        txt = time_text(value)
        if txt is None or not ("T" in txt or " " in txt):
            return None
        try:
            parsed = datetime.fromisoformat(txt.replace("/", "-").replace("Z", "+00:00"))
        except ValueError:
            return None
        if parsed.utcoffset() is None:
            localized = parsed.replace(tzinfo=self.timezone)
            if localized.utcoffset() != localized.replace(fold=1).utcoffset():
                return None
            parsed = localized
        return iso(parsed)


def application_row(symbol, exchange, kind, received, payload, source=None):
    return {"symbol": symbol, "exchange": exchange, "kind": kind, "received_timestamp": received,
            "source_timestamp": source, "payload": payload}


def build_quote(symbol, exchange, received, raw, profile):
    fields = {"s": symbol, "t": time_text(raw.get("t")),
              "bids": levels(raw.get("bids")), "asks": levels(raw.get("asks"))}
    known = profile is not None
    payload = {
        "source_fields": fields, "bids": book_levels(fields["bids"]), "asks": book_levels(fields["asks"]),
        "snapshot_status": "FULL" if known else "UNKNOWN",
        "unit_verified": known, "price_unit": profile.price_unit if known else None,
        "volume_unit": "SHARES" if known else None,
    }
    return application_row(symbol, exchange, "QUOTE", received, payload,
                           profile.clock(fields["t"]) if known else None)


def build_session(symbol, exchange, received, raw, profile):
    flag = raw.get("f")
    flag = flag if isinstance(flag, str) and re.fullmatch(r"[A-Z0-9_]{1,12}", flag) else None
    fields = {"b": exchange, "t": time_text(raw.get("t")), "f": flag}
    payload = {"source_fields": fields, "session": FLAGS.get(flag, "UNKNOWN")}
    return application_row(symbol, exchange, "SESSION", received, payload,
                           profile.clock(fields["t"]) if profile is not None else None)


def prepare(body, profile):
    if (not isinstance(body, dict) or body.get("schema_version") != "1"
        or body.get("origin") != "LIVE_SSI" or body.get("capture_format") != WIRE_FORMAT
        or not isinstance(body.get("events"), list) or len(body["events"]) > 100_000):
        raise CaptureError("UNRECOGNIZED_SSI_ARCHIVE")
    events = []
    for row in body["events"]:
        try:
            kind, symbol, exchange, received = (row[k] for k in
                                                ("kind", "symbol", "exchange", "received_timestamp"))
            if (not re.fullmatch(r"[A-Z0-9]{1,12}", symbol) or exchange not in MARKETS
                or not received.endswith("+00:00") or datetime.fromisoformat(received).utcoffset() is None):
                raise ValueError
            payload = row["payload"]
            if kind in ("QUOTE", "SESSION"):
                builder = build_quote if kind == "QUOTE" else build_session
                events.append(builder(symbol, exchange, received, payload["source_fields"], profile))
            elif kind == "CONNECTION" and payload["status"] in (
                "CONNECTED", "DISCONNECTED", "RECONNECTED", "RESUBSCRIBED"
            ):
                events.append(application_row(symbol, exchange, kind, received, {"status": payload["status"]},
                                              source=received))
            else:
                raise ValueError
        except (KeyError, ValueError, TypeError, AttributeError):
            raise CaptureError("INVALID_SSI_ARCHIVE_ROW") from None
    as_of = body.get("as_of")
    if not isinstance(as_of, str) or not as_of.endswith("+00:00") or not time_text(as_of):
        raise CaptureError("INVALID_AS_OF")
    observed = {row["kind"] for row in events}
    diagnostics = {name: 1 for kind, name in (("QUOTE", "no_quote_observed"), ("SESSION", "no_session_flag_observed"))
                   if kind not in observed}
    return {"schema_version": "1", "origin": "LIVE_SSI", "capture_format": WIRE_FORMAT,
            "as_of": as_of, "events": events, "profile_applied": True, "diagnostics": diagnostics}


class Recorder:
    def __init__(self, symbols, profile=None, board=None):
        self.symbols = dict(symbols)
        self.profile = profile
        self.board = board
        self.board_flag = None
        self.connected = False
        self.events = []
        self.diagnostics = Counter()
        self.pending = set()
        self.bytes = 0
        self.capacity_hit = False

    def write(self, row, terminal=False):
        size = len(json.dumps(row).encode()) + 2
        threshold = MAX_BYTES - (4096 if terminal else max(65_536, len(self.symbols) * 512))
        event_limit = 100_000 if terminal else 100_000 - max(50, len(self.symbols))
        if self.bytes + size > threshold or len(self.events) >= event_limit:
            self.capacity_hit = True
            return
        self.bytes += size
        self.events.append(row)

    def connection(self, received, status, only=None, terminal=False):
        for symbol in (only,) if only is not None else self.symbols:
            self.write(application_row(symbol, self.symbols[symbol], "CONNECTION", received,
                                       {"status": status}, source=received), terminal=terminal)

    def state_change(self, received, status):
        if status == "connected":
            self.connected = True
            self.connection(received, "CONNECTED")
        elif status == "reconnected":
            self.connected = True
            self.board_flag = None
            self.pending = set(self.symbols)
            self.connection(received, "RECONNECTED")
        elif status in ("disconnected", "failed"):
            self.connected = False
            self.board_flag = None
            self.pending.clear()
            self.connection(received, "DISCONNECTED")

    def market(self, frame, received):
        topic, raw = frame.get("topic"), frame.get("data")
        if not isinstance(topic, str) or not isinstance(raw, dict):
            return
        topic = topic.lower()
        if topic == "market.flag":
            if self.board is not None and raw.get("b") == self.board:
                self.board_flag = raw
            for symbol, board in self.symbols.items():
                if raw.get("b") == board:
                    self.write(build_session(symbol, board, received, raw, self.profile))
            return
        kind, _, target = topic.partition(".")
        group, _, interval = target.partition("@")
        symbol = raw.get("s")
        if kind != "quote" or interval not in ("", "tick", "*") or not isinstance(symbol, str):
            return
        if self.board is not None and raw.get("b", self.board) != self.board:
            return
        board_topic = self.board is not None and group == self.board.lower()
        if not board_topic and symbol.lower() not in group.split("-"):
            return
        if symbol not in self.symbols:
            if self.board is None or not re.fullmatch(r"[A-Z0-9]{1,12}", symbol):
                return
            self.symbols[symbol] = self.board
            if self.connected:
                self.connection(received, "CONNECTED", only=symbol)
            if self.board_flag is not None:
                self.write(build_session(symbol, self.board, received, self.board_flag, self.profile))
        if self.board is None and interval == "*":
            return
        if symbol in self.pending:
            self.connection(received, "RESUBSCRIBED", only=symbol)
            self.pending.remove(symbol)
        self.write(build_quote(symbol, self.symbols[symbol], received, raw, self.profile))

    def manifest(self, as_of=None):
        if not any(event["kind"] == "QUOTE" for event in self.events):
            self.diagnostics["no_quote_observed"] += 1
        if not any(event["kind"] == "SESSION" for event in self.events):
            self.diagnostics["no_session_flag_observed"] += 1
        return {"schema_version": "1", "origin": "LIVE_SSI", "capture_format": WIRE_FORMAT,
                "as_of": as_of if as_of is not None else iso(datetime.now(UTC)),
                "events": self.events, "profile_applied": self.profile is not None,
                "diagnostics": dict(self.diagnostics)}


async def collect(config, symbols, seconds, profile, board=None, trace=None):
    recorder = Recorder(symbols, profile, board)
    queue = asyncio.Queue(maxsize=8192)
    overflow = False

    def ingress(kind, item):
        nonlocal overflow
        try:
            queue.put_nowait((kind, iso(datetime.now(UTC)), item))
        except asyncio.QueueFull:
            overflow = True

    def response(frame):
        if str(frame.get("status", "")).lower() in ("error", "failed", "failure"):
            ingress("diagnostic", "subscription_rejected")

    async with AsyncAuth(config) as auth:
        if trace:
            trace("SSI_AUTH_REQUEST")
        await asyncio.wait_for(auth.authenticate(), 20)
        if trace:
            trace("SSI_AUTH_OK")
        async with AsyncStream(auth) as stream:
            sdk = stream.streaming
            sdk.on_connection = lambda event: ingress("state", event.state)
            raw = sdk._ws
            raw.on("DATA", lambda frame: ingress("market", frame))
            raw.on(WS_ROUTE_ERROR, lambda _frame: ingress("diagnostic", "stream_rejected"))

            async def heartbeat(frame):
                if str(frame.get("method", "")).upper() == "PING":
                    pong = {"method": "PONG", "channel": "HEARTBEAT"}
                    received = time_text(frame.get("time"))
                    if received:
                        pong["time"] = received
                    await raw.send(pong)

            raw.on("HEARTBEAT", heartbeat)
            await asyncio.wait_for(sdk.connect(), 20)
            if trace:
                trace("SSI_WEBSOCKET_CONNECTED")
            await asyncio.wait_for(sdk.subscribe_market_flag(on_response=response), 10)
            if board is None:
                await asyncio.wait_for(sdk.subscribe_symbol_quote(list(symbols), on_response=response), 10)
            else:
                await asyncio.wait_for(raw.send({"method": "subscribe", "channel": "DATA",
                                                  "topics": [f"quote.{board}@*"]}), 10)
            if trace:
                trace("SSI_QUOTE_SUBSCRIBE_SENT")
            loop = asyncio.get_running_loop()
            deadline = loop.time() + seconds
            while not overflow and not recorder.capacity_hit and loop.time() < deadline:
                try:
                    kind, received, item = await asyncio.wait_for(queue.get(), deadline - loop.time())
                except asyncio.TimeoutError:
                    break
                if kind == "state":
                    recorder.state_change(received, item)
                    if item == "failed":
                        recorder.diagnostics["stream_failed"] += 1
                        break
                elif kind == "market":
                    recorder.market(item, received)
                else:
                    recorder.diagnostics[item] += 1
            as_of = iso(datetime.now(UTC))
    if overflow or recorder.capacity_hit:
        recorder.diagnostics["capture_limit_reached"] += 1
        recorder.connection(as_of, "DISCONNECTED", terminal=True)
    return recorder.manifest(as_of)


def read_json(path, limit):
    try:
        with path.open("rb") as stream:
            raw = stream.read(limit + 1)
        if len(raw) > limit:
            raise CaptureError("FILE_TOO_LARGE")
        return json.loads(raw)
    except (OSError, UnicodeError, json.JSONDecodeError, RecursionError):
        raise CaptureError("INVALID_CAPTURE_OR_PROFILE_JSON") from None


def save(path, payload):
    content = json.dumps(payload, ensure_ascii=False).encode() + b"\n"
    if len(content) > MAX_BYTES:
        raise CaptureError("ARCHIVE_TOO_LARGE")
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    with NamedTemporaryFile(dir=path.parent, prefix=".ssi-", delete=False) as stream:
        temp = Path(stream.name)
        try:
            stream.write(content)
            stream.flush()
            os.fsync(stream.fileno())
            stream.close()
            os.link(temp, path)
        finally:
            temp.unlink(missing_ok=True)


def instruments(value):
    symbols = {}
    for item in value.upper().split(","):
        symbol, sep, market = item.strip().partition(":")
        if not sep or not re.fullmatch(r"[A-Z0-9]{1,12}", symbol) or market not in MARKETS or symbol in symbols:
            raise CaptureError("INVALID_SYMBOL_MAP")
        symbols[symbol] = market
    if not 1 <= len(symbols) <= 20:
        raise CaptureError("INVALID_SYMBOL_MAP")
    return symbols


def market_config():
    load_dotenv(Path(__file__).with_name(".env"), override=False, interpolate=False)
    key = os.getenv("SSI_API_KEY", "").strip()
    secret = os.getenv("SSI_API_SECRET", "").strip()
    client_id = os.getenv("SSI_CLIENT_ID", "").strip()
    if not key or not secret:
        raise CaptureError("SSI_BLOCKED_BY_API")
    return Config(api_key=key, api_secret=secret, client_id=client_id,
                  timeout_ms=8000, max_retries=2, auto_reconnect=True, log_level="CRITICAL")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--seconds", type=int, default=60)
    selection = parser.add_mutually_exclusive_group()
    selection.add_argument("--symbols", help="Comma-separated SYMBOL:BOARD pairs.")
    selection.add_argument("--board", choices=MARKETS, help="Subscribe to Quote for the whole board.")
    parser.add_argument("--profile", type=Path, help="Local reviewed file for units, timezone and FULL snapshots.")
    parser.add_argument("--prepare", type=Path, help="Prepare a previously captured archive without network.")
    args = parser.parse_args(argv)
    logging.disable(logging.CRITICAL)
    try:
        if args.out.exists():
            raise CaptureError("OUTPUT_ALREADY_EXISTS")
        profile = Profile.parse(read_json(args.profile, 32_768)) if args.profile else None
        if args.prepare:
            if profile is None:
                raise CaptureError("PROFILE_REQUIRED_TO_PREPARE")
            body = prepare(read_json(args.prepare, MAX_BYTES), profile)
        else:
            if not 1 <= args.seconds <= 6 * 3600:
                raise CaptureError("INVALID_CAPTURE_SECONDS")
            symbols = {} if args.board else instruments(args.symbols or DEFAULT_SYMBOLS)
            body = asyncio.run(collect(market_config(), symbols, args.seconds, profile, board=args.board))
        save(args.out, body)
        print(json.dumps({"events": len(body["events"]), "profile_applied": body["profile_applied"],
                          "diagnostics": body.get("diagnostics", {})}, ensure_ascii=False))
        return 0
    except CaptureError as error:
        print(error, file=sys.stderr)
        return 2
    except AuthenticationError:
        print("SSI_AUTH_REJECTED", file=sys.stderr)
        return 2
    except (OSError, asyncio.TimeoutError):
        print("SSI_NETWORK_OR_FILE_ERROR", file=sys.stderr)
        return 2
    except KeyboardInterrupt:
        return 130
    except Exception:
        print("SSI_CAPTURE_FAILED", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
