import asyncio
from contextlib import redirect_stderr
from datetime import datetime
from io import StringIO
from pathlib import Path
import json
import os
import tempfile
from types import SimpleNamespace
from time import time
import unittest
from unittest.mock import AsyncMock, patch

from ssi_sdk import Config
from ssi_sdk.constant import EP_ACCESS_TOKEN

from collector.capture_ssi import (
    CaptureError, MAX_BYTES, Profile, Recorder, UTC, build_quote, collect, iso, main, prepare,
)

CLOCK = "2026-12-01T02:00:01.000000+00:00"
CREDENTIAL = "fake-credential-test-only"
PROFILE = {"source": "SSI", "price_unit": "VND", "volume_unit": "SHARES", "full_book": True,
           "source_timezone": "Asia/Ho_Chi_Minh", "evidence": "synthetic test case"}
QUOTE = {"s": "HPG", "t": "2026/12/01 09:00:00", "bids": [["29950", "2000"]],
         "asks": [["30000", "1000"]], "access_token": CREDENTIAL}
SESSION = {"b": "HOSE", "t": "2026/12/01 09:00:00", "f": "LO", "access_token": CREDENTIAL}


class CaptureTests(unittest.TestCase):
    def test_profiles_require_evidence_explicit_units_and_timezone(self):
        reviewed = Profile.parse(PROFILE)
        self.assertEqual(reviewed.clock(QUOTE["t"]), "2026-12-01T02:00:00.000000+00:00")
        self.assertIsNone(reviewed.clock("2026-12-01"))
        self.assertIsNone(reviewed.clock("2026-02-30 09:00:00"))
        for item in ({"evidence": ""}, {"full_book": False}, {"source_timezone": "unknown/zone"},
                     {"volume_unit": "LOT"}, {"price_unit": "unknown"}):
            with self.assertRaises(CaptureError):
                Profile.parse({**PROFILE, **item})

    def test_no_guessed_scale_or_time_without_profile_and_no_credentials_in_saved_row(self):
        row = build_quote("HPG", "HOSE", CLOCK, QUOTE, None)
        self.assertIsNone(row["source_timestamp"])
        self.assertIsNone(row["payload"]["price_unit"])
        self.assertEqual(row["payload"]["snapshot_status"], "UNKNOWN")
        self.assertNotIn(CREDENTIAL, json.dumps(row))

    def test_prepare_uses_raw_profile_and_preserves_connection_breaks(self):
        rec = Recorder({"HPG": "HOSE"})
        rec.state_change(CLOCK, "connected")
        rec.market({"topic": "market.flag", "data": SESSION}, CLOCK)
        rec.market({"topic": "quote.HPG@tick", "data": QUOTE}, CLOCK)
        rec.state_change(CLOCK, "disconnected")
        rec.state_change(CLOCK, "reconnected")
        rec.market({"topic": "quote.HPG", "data": QUOTE}, CLOCK)
        body = prepare(rec.manifest(), Profile.parse(PROFILE))
        events = body["events"]
        self.assertEqual([row["payload"]["status"] for row in events if row["kind"] == "CONNECTION"],
                         ["CONNECTED", "DISCONNECTED", "RECONNECTED", "RESUBSCRIBED"])
        self.assertTrue(body["profile_applied"])
        self.assertEqual(events[1]["payload"]["session"], "CONTINUOUS")
        self.assertEqual(events[2]["payload"]["price_unit"], "VND")
        self.assertNotIn(CREDENTIAL, json.dumps(body))

    def test_malformed_quote_stays_incomplete_instead_of_filling_missing_side(self):
        row = build_quote("HPG", "HOSE", CLOCK, {**QUOTE, "asks": [[CREDENTIAL, "1000"]]},
                          Profile.parse(PROFILE))
        self.assertIsNone(row["payload"]["asks"])
        self.assertNotIn(CREDENTIAL, json.dumps(row))

    def test_quote_omits_trailing_zero_pairs_and_preserves_the_received_levels(self):
        raw = {**QUOTE, "bids": [["29950", "2000"], ["0", "0"], ["0.0", "0"]]}
        row = build_quote("HPG", "HOSE", CLOCK, raw, None)
        self.assertEqual(row["payload"]["source_fields"]["bids"], raw["bids"])
        self.assertEqual(row["payload"]["bids"], [["29950", "2000"]])
        mid = [["29950", "2000"], ["0", "0"], ["29900", "1000"]]
        malformed = build_quote("HPG", "HOSE", CLOCK, {**QUOTE, "bids": mid}, None)
        self.assertEqual(malformed["payload"]["bids"], mid)

    def test_reserved_capacity_can_record_disconnect(self):
        rec = Recorder({"HPG": "HOSE"})
        rec.bytes = MAX_BYTES - 65536
        rec.market({"topic": "quote.HPG", "data": QUOTE}, CLOCK)
        self.assertTrue(rec.capacity_hit)
        rec.connection(CLOCK, "DISCONNECTED", terminal=True)
        self.assertEqual(rec.events[0]["payload"]["status"], "DISCONNECTED")

    def test_board_capture_discovers_tickers_and_carries_the_actual_session_flag(self):
        recorder = Recorder({}, Profile.parse(PROFILE), "HOSE")
        recorder.state_change(CLOCK, "connected")
        recorder.market({"topic": "market.flag", "data": SESSION}, CLOCK)
        recorder.market({"topic": "quote.HOSE@*", "data": QUOTE}, CLOCK)
        recorder.market({"topic": "quote.FPT", "data": {**QUOTE, "s": "FPT"}}, CLOCK)
        recorder.market({"topic": "quote.SHS", "data": {**QUOTE, "s": "SHS", "b": "HNX"}}, CLOCK)
        self.assertEqual(set(recorder.symbols), {"HPG", "FPT"})
        for symbol in recorder.symbols:
            rows = [row for row in recorder.events if row["symbol"] == symbol]
            self.assertEqual([row["kind"] for row in rows], ["CONNECTION", "SESSION", "QUOTE"])
            self.assertEqual(rows[1]["payload"]["session"], "CONTINUOUS")
        recorder.state_change(CLOCK, "reconnected")
        recorder.market({"topic": "quote.VNM", "data": {**QUOTE, "s": "VNM"}}, CLOCK)
        self.assertFalse(any(row["kind"] == "SESSION" and row["symbol"] == "VNM" for row in recorder.events))

    def test_cli_without_credentials_never_starts_collection_or_creates_file(self):
        with tempfile.TemporaryDirectory() as work, patch.dict(os.environ, {}, clear=True),              patch("collector.capture_ssi.load_dotenv"), patch("collector.capture_ssi.collect") as factory,              redirect_stderr(StringIO()) as stderr:
            out = Path(work) / "result.json"
            self.assertEqual(main(["--out", str(out)]), 2)
            self.assertFalse(out.exists())
            self.assertIn("SSI_BLOCKED_BY_API", stderr.getvalue())
            factory.assert_not_called()


class FakeSdk:
    def __init__(self):
        self._ws = SimpleNamespace(on=self.on)
        self.calls = []
        self.handlers = {}

    def on(self, channel, callback):
        self.handlers[channel] = callback

    async def connect(self):
        self.on_connection(SimpleNamespace(state="connected"))

    async def subscribe_market_flag(self, on_response=None):
        self.calls.append("market.flag")
        self.handlers["DATA"]({"topic":"market.flag", "data": {**SESSION, "t": iso(datetime.now(UTC))}})

    async def subscribe_symbol_quote(self, symbols, on_response=None):
        self.calls.append(("quote", symbols))
        self.handlers["DATA"]({"topic":"quote.HPG", "data": {**QUOTE, "t": iso(datetime.now(UTC))}})


class FakeAuth:
    def __init__(self, _cfg):
        self.calls = 0

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return None

    async def authenticate(self):
        self.calls += 1


class FakeContext:
    def __init__(self, sdk):
        self.streaming = sdk

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return None


class ScriptedSocket:
    def __init__(self, drop_after_quote):
        self.incoming = asyncio.Queue()
        self.sent = []
        self.drop_after_quote = drop_after_quote
        self.closed = False

    async def send(self, wire):
        message = json.loads(wire)
        self.sent.append(message)
        if message["method"] != "subscribe":
            return
        topics = message["topics"]
        if "market.flag" in topics:
            self.frame("market.flag", SESSION)
        if any(topic.lower().startswith("quote.hpg") for topic in topics):
            self.frame("quote.HPG", QUOTE)
            if self.drop_after_quote:
                self.incoming.put_nowait(None)

    def frame(self, topic, fields):
        frame = {"channel": "DATA", "topic": topic, "data": {**fields, "t": iso(datetime.now(UTC))}}
        self.incoming.put_nowait(json.dumps(frame))

    def __aiter__(self):
        return self

    async def __anext__(self):
        frame = await self.incoming.get()
        if frame is None:
            raise StopAsyncIteration
        return frame

    async def close(self):
        self.closed = True


class TransportTests(unittest.IsolatedAsyncioTestCase):
    async def test_whole_board_subscribes_only_to_quotes_and_session_flags(self):
        sdk = FakeSdk()

        async def send(request):
            sdk.handlers["DATA"]({"topic": "quote.HOSE@*", "data": {**QUOTE, "t": iso(datetime.now(UTC))}})

        sdk._ws.send = AsyncMock(side_effect=send)
        with patch("collector.capture_ssi.AsyncAuth", return_value=FakeAuth(None)), patch(
            "collector.capture_ssi.AsyncStream", return_value=FakeContext(sdk)
        ):
            body = await collect(None, {}, .03, Profile.parse(PROFILE), board="HOSE")
        self.assertEqual(sdk.calls, ["market.flag"])
        sdk._ws.send.assert_awaited_once_with({"method": "subscribe", "channel": "DATA", "topics": ["quote.HOSE@*"]})
        self.assertEqual([row["kind"] for row in body["events"]], ["CONNECTION", "SESSION", "QUOTE"])

    async def test_sdk_contract_runs_quote_and_session_capture_with_fake_transport(self):
        sdk = FakeSdk()
        auth = FakeAuth(None)
        with patch("collector.capture_ssi.AsyncAuth", return_value=auth),              patch("collector.capture_ssi.AsyncStream", return_value=FakeContext(sdk)):
            body = await collect(None, {"HPG": "HOSE"}, .025, Profile.parse(PROFILE))
        self.assertEqual(auth.calls, 1)
        self.assertEqual(sdk.calls, ["market.flag", ("quote", ["HPG"])])
        self.assertEqual([row["kind"] for row in body["events"]], ["CONNECTION", "SESSION", "QUOTE"])
        self.assertEqual(body["diagnostics"], {})
        self.assertNotIn(CREDENTIAL, json.dumps(body))

    async def test_replay_clock_stops_before_transport_cleanup(self):
        class ObservedClose(FakeContext):
            async def __aexit__(self, *exc):
                self.close_started = iso(datetime.now(UTC))

        context = ObservedClose(FakeSdk())
        with patch("collector.capture_ssi.AsyncAuth", return_value=FakeAuth(None)), patch(
            "collector.capture_ssi.AsyncStream", return_value=context
        ):
            body = await collect(None, {"HPG": "HOSE"}, .025, Profile.parse(PROFILE))
        self.assertLessEqual(body["as_of"], context.close_started)
        self.assertGreaterEqual(body["as_of"], body["events"][-1]["received_timestamp"])

    async def test_installed_sdk_rest_and_socket_contract_restore_market_data_after_drop(self):
        sockets = [ScriptedSocket(True), ScriptedSocket(False)]
        config = Config(api_key=CREDENTIAL, api_secret=CREDENTIAL, retry_delay_ms=1, auto_reconnect=True)
        token = {"data": {"accessToken": CREDENTIAL, "expiresAt": int(time()) + 3600}}
        with patch("ssi_sdk.transport.rest_client.AsyncRestClient.post", return_value=token) as auth, patch(
            "ssi_sdk.transport.websocket_client.ws_async_connect", new_callable=AsyncMock, side_effect=sockets
        ) as connect:
            body = await collect(config, {"HPG": "HOSE"}, .4, Profile.parse(PROFILE))
        self.assertEqual(auth.await_count, 1)
        self.assertEqual(auth.await_args.args[0], EP_ACCESS_TOKEN)
        self.assertEqual(connect.await_count, 2)
        self.assertTrue(all(socket.closed for socket in sockets))
        self.assertTrue(all(message["channel"] == "DATA" for socket in sockets for message in socket.sent))
        self.assertEqual([row["payload"]["status"] for row in body["events"] if row["kind"] == "CONNECTION"],
                         ["CONNECTED", "DISCONNECTED", "RECONNECTED", "RESUBSCRIBED"])
        self.assertEqual([row["kind"] for row in body["events"] if row["kind"] != "CONNECTION"],
                         ["SESSION", "QUOTE", "SESSION", "QUOTE"])
        self.assertNotIn(CREDENTIAL, json.dumps(body))
