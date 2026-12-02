"""Read one equity order-book snapshot from the documented NeoAPI Market endpoints."""
from datetime import datetime
from decimal import Decimal
import json
import os
import re

import httpx

from .capture_ssi import CaptureError, UTC, application_row, iso, numeric, time_text

NEO_ROOT = "https://neoapi.vpbanks.com.vn/neo-api"
NEO_SNAPSHOT = "NEO_SNAPSHOT"
MAX_RESPONSE = 512 * 1024
NEO_SESSIONS = {"LO": "CONTINUOUS", "ATO": "ATO", "ATC": "ATC", "C": "CLOSED"}
TOKEN_PATTERN = re.compile(r"[A-Za-z0-9._~-]{1,4096}")


def configured_token():
    return os.getenv("NEO_ACCESS_TOKEN", "").strip()


def order_levels(item, side):
    output = []
    for level in (1, 2, 3):
        price = item.get(f"{side}Price{level}")
        qty = item.get(f"{side}Vol{level}")
        if isinstance(price, Decimal):
            price = format(price, "f") if -6 <= price.as_tuple().exponent <= 6 else None
        if isinstance(qty, Decimal) and qty.adjusted() < 18 and qty == qty.to_integral_value():
            qty = int(qty)
        price = price if price in ("ATO", "ATC") else numeric(price)
        qty = numeric(qty)
        if price is None or qty is None or Decimal(qty) <= 0 or Decimal(qty) != Decimal(qty).to_integral_value():
            return None
        if price not in ("ATO", "ATC") and Decimal(price) <= 0:
            return None
        output.append([price, str(int(Decimal(qty)))])
    return output


async def market_request(client, path, params):
    async with client.stream("GET", NEO_ROOT + path, params=params) as response:
        if response.status_code in (401, 403):
            raise CaptureError("NEO_AUTH_OR_ACCESS")
        if response.status_code == 429:
            raise CaptureError("NEO_RATE_LIMITED")
        if response.status_code != 200:
            raise CaptureError("NEO_REQUEST_FAILED")
        body = bytearray()
        async for chunk in response.aiter_bytes():
            body.extend(chunk)
            if len(body) > MAX_RESPONSE:
                raise CaptureError("NEO_INVALID_RESPONSE")
    try:
        value = json.loads(body, parse_float=Decimal)
    except (ValueError, RecursionError):
        raise CaptureError("NEO_INVALID_RESPONSE") from None
    if not isinstance(value, dict) or value.get("status") != 1:
        raise CaptureError("NEO_REQUEST_FAILED")
    return value


def apply_profile(capture, profile):
    row = capture["events"][0]
    payload = row["payload"]
    payload.update(snapshot_status="FULL", unit_verified=True, price_unit=profile.price_unit, volume_unit="SHARES")
    response = profile.clock(payload["response_time"])
    market = profile.clock(payload["market_status_time"])
    row["source_timestamp"] = response
    if not response or not market or not 0 <= (
            datetime.fromisoformat(response) - datetime.fromisoformat(market)).total_seconds() <= 15:
        payload["session"] = "UNKNOWN"
    capture["profile_applied"] = True
    return capture


async def capture_neo(symbol, board, day, token, profile):
    if not TOKEN_PATTERN.fullmatch(token):
        raise CaptureError("NEO_AUTH_OR_ACCESS")
    headers = {"Authorization": f"Bearer {token}", "x-device": "liquidityguard-vn",
               "x-devicetype": "chrome", "Accept": "application/json"}
    async with httpx.AsyncClient(headers=headers, timeout=4.0, follow_redirects=False) as client:
        market = await market_request(client, "/market/marketStatus", {"marketCode": board})
        stock = await market_request(client, "/stock/stockDetail", {"marketCode": board, "symbols": symbol,
                                                                  "stockType": "ST", "pageSize": 10})
    received = iso(datetime.now(UTC))
    states = market.get("data")
    listing = stock.get("data")
    rows = listing.get("content") if isinstance(listing, dict) else None
    if not isinstance(states, list) or not isinstance(rows, list):
        raise CaptureError("NEO_INVALID_RESPONSE")
    status = next((row.get("marketStatus") for row in states if isinstance(row, dict)
                   and row.get("marketCode") == board), None)
    if not isinstance(status, str):
        raise CaptureError("NEO_INVALID_RESPONSE")
    item = next((row for row in rows if isinstance(row, dict) and row.get("symbol") == symbol
                 and row.get("marketCode") == board and row.get("stockType") == "ST"), None)
    if item is None or item.get("tradingDate") != datetime.strptime(day, "%Y-%m-%d").strftime("%d/%m/%Y"):
        raise CaptureError("NEO_NO_QUOTE")
    bids, asks = order_levels(item, "bid"), order_levels(item, "ask")
    if not bids or not asks:
        raise CaptureError("NEO_NO_QUOTE")
    session = NEO_SESSIONS.get(status, "UNKNOWN")
    if item.get("tradingStatus") != "NORMAL" or item.get("tradingSession") not in (None, "", status):
        session = "UNKNOWN"
    response_time = time_text(stock.get("timestamp"))
    market_time = time_text(market.get("timestamp"))
    payload = {"bids": bids, "asks": asks, "session": session, "response_time": response_time,
               "market_status_time": market_time, "snapshot_status": "UNKNOWN", "unit_verified": False,
               "price_unit": None, "volume_unit": None}
    event = application_row(symbol, board, NEO_SNAPSHOT, received, payload)
    capture = {"schema_version": "1", "origin": "LIVE_NEO", "as_of": received, "events": [event],
               "profile_applied": False}
    return apply_profile(capture, profile) if profile else capture
