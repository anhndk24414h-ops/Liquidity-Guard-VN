import http.client
from contextlib import redirect_stderr
from datetime import date, timedelta
import errno
from io import StringIO
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from ssi_sdk.exceptions import APIError

from collector.capture_ssi import CaptureError
from collector.serve import CAPTURE_PATH, MARKET_CAPTURE_PATH, LocalHandler, LocalServer, select_daily_history, trading_day


class LocalServerTests(unittest.TestCase):
    def setUp(self):
        self.work = TemporaryDirectory()
        self.addCleanup(self.work.cleanup)
        self.output = Path(self.work.name) / "captures"
        fetch_bar = patch("collector.serve.fetch_daily_history", return_value=None)
        self.fetch_bar = fetch_bar.start()
        self.addCleanup(fetch_bar.stop)
        self.server = LocalServer(0, None, self.output)
        self.server.neo_token = ""
        self.today = trading_day()
        self.origin = f"http://127.0.0.1:{self.server.server_port}"
        listener = Thread(target=self.server.serve_forever, kwargs={"poll_interval": .01}, daemon=True)
        listener.start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def request(self, method, path, payload=None, **headers):
        connection = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=3)
        try:
            connection.request(method, path, body=json.dumps(payload) if payload is not None else None, headers=headers)
            response = connection.getresponse()
            return response.status, response.read().decode()
        finally:
            connection.close()

    def capture(self, origin=None, day=None, **headers):
        return self.request("POST", CAPTURE_PATH, {"symbol": "FPT", "exchange": "HOSE", "day": day or self.today},
                            Origin=origin or self.origin, **{"Content-Type": "application/json", **headers})

    def fixture_capture(self, day=None):
        day = day or self.today
        return {"schema_version": "1", "origin": "LIVE_SSI", "profile_applied": False,
                "as_of": f"{day}T02:10:10+00:00",
                "events": [{"symbol": "FPT", "exchange": "HOSE", "kind": "QUOTE",
                            "received_timestamp": f"{day}T02:10:10+00:00", "source_timestamp": None,
                            "payload": {"bids": [["45250", "8800"]], "asks": [["45300", "41500"]]}}]}

    def test_local_root_enables_api_and_keeps_collector_config_outside_web_root(self):
        status, html = self.request("GET", "/")
        self.assertEqual(status, 200)
        self.assertIn('name="liquidityguard-local-api" content="ssi"', html)
        self.assertNotIn('id="provider-settings"', html)
        self.assertIn("connect-src 'self'; form-action 'none'", html)
        self.assertEqual(self.request("GET", "/collector/.env")[0], 404)

    def test_backend_configured_neo_precedes_ssi(self):
        token = "neo-local.test-token"
        content = {"Content-Type": "application/json"}
        with patch.dict(os.environ, {"NEO_ACCESS_TOKEN": token}), LocalServer(0, None, self.output) as configured:
            self.server.neo_token = configured.neo_token
        self.assertNotIn(token, self.request("GET", "/")[1])
        self.assertFalse(self.output.exists())
        body = {**self.fixture_capture(), "origin": "LIVE_NEO"}
        body["events"][0]["kind"] = "NEO_SNAPSHOT"
        with patch("collector.serve.capture_neo", return_value=body) as neo, patch("collector.serve.capture_symbol") as ssi:
            status, reply = self.request("POST", MARKET_CAPTURE_PATH,
                                         {"symbol": "FPT", "exchange": "HOSE", "day": self.today},
                                         Origin=self.origin, **content)
            self.assertEqual((status, json.loads(reply)), (200, {"capture": body, "cached": False}))
            neo.assert_awaited_once_with("FPT", "HOSE", self.today, token, None)
            ssi.assert_not_called()
            status, reply = self.capture()
            self.assertEqual((status, json.loads(reply)), (200, {"capture": body, "cached": False}))
            self.assertEqual(neo.await_count, 2)
        self.assertEqual(self.request("POST", "/api/market/settings", {"provider": "NEO", "token": token},
                                      Origin=self.origin, **content)[0], 404)

    def test_failed_neo_attempt_falls_back_to_ssi_without_mixing_sources(self):
        self.server.neo_token = "expired.test"
        body = self.fixture_capture()
        with patch("collector.serve.capture_neo", side_effect=CaptureError("NEO_AUTH_OR_ACCESS")) as neo, patch(
            "collector.serve.capture_symbol", return_value=body
        ) as ssi:
            status, reply = self.capture()
            self.assertEqual((status, json.loads(reply)),
                             (200, {"capture": body, "cached": False, "neo_status": "NEO_AUTH_OR_ACCESS"}))
            neo.assert_awaited_once()
            ssi.assert_awaited_once()
        self.assertFalse((self.output / "on-demand" / "NEO").exists())

    def test_today_calls_twice_and_returns_latest_archive_only_after_no_live_quote(self):
        body = self.fixture_capture()
        later = self.fixture_capture()
        later["as_of"] = later["events"][0]["received_timestamp"] = f"{self.today}T03:20:00+00:00"
        later["events"][0]["payload"]["bids"][0][1] = "9900"
        settings = {"SSI_API_KEY": "fixture-market-key", "SSI_API_SECRET": "fixture-market-secret", "SSI_CLIENT_ID": ""}
        with patch.dict(os.environ, settings), patch("collector.serve.collect",
                side_effect=[body, later, {"events": []}]) as capture:
            status, result = self.capture()
            second_status, second_result = self.capture()
            saved_status, saved_result = self.capture()
            self.assertEqual(capture.await_count, 3)
            self.assertEqual(capture.await_args.args[1], {"FPT": "HOSE"})
            self.assertEqual(capture.await_args.args[0].api_key, settings["SSI_API_KEY"])
            self.assertEqual(capture.await_args.args[0].api_secret, settings["SSI_API_SECRET"])
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(result), {"capture": body, "cached": False})
        self.assertEqual((second_status, json.loads(second_result)), (200, {"capture": later, "cached": False}))
        self.assertEqual((saved_status, json.loads(saved_result)), (200, {
            "capture": later, "cached": True, "quote_error": "SSI_NO_QUOTE",
        }))
        saved = self.output / "on-demand" / self.today / "HOSE" / "FPT.json"
        self.assertEqual(json.loads(saved.read_text()), body)
        [revision] = saved.with_suffix("").glob("*.json")
        self.assertEqual(json.loads(revision.read_text()), later)
        self.fetch_bar.assert_not_called()

    def test_past_lookup_reads_the_cache_and_never_collects_live(self):
        previous = (date.fromisoformat(self.today) - timedelta(days=1)).isoformat()
        filename = self.output / "on-demand" / previous / "HOSE" / "FPT.json"
        body = self.fixture_capture(previous)
        with patch("collector.serve.capture_symbol") as capture:
            status, result = self.capture(day=previous)
            self.assertEqual((status, json.loads(result)), (404, {"error": "SSI_DAY_NOT_AVAILABLE"}))
            filename.parent.mkdir(parents=True)
            filename.write_text(json.dumps(body))
            status, result = self.capture(day=previous)
            self.assertEqual((status, json.loads(result)), (200, {"capture": body, "cached": True}))
            capture.assert_not_called()

    def test_daily_fallback_preserves_missing_book_reason_without_saving_it_as_quote(self):
        previous = (date.fromisoformat(self.today) - timedelta(days=1)).isoformat()
        bar = {"source": "SSI", "symbol": "FPT", "day": previous,
               "open": 46700, "high": 46800, "low": 45500, "close": 45600, "volume": 11809100}
        self.fetch_bar.return_value = {"ohlcv": bar, "ohlcv_history": []}
        with patch("collector.serve.capture_symbol") as quote:
            status, response = self.capture(day=previous)
        self.assertEqual((status, json.loads(response)), (200, {
            "ohlcv": bar, "ohlcv_history": [], "quote_error": "SSI_DAY_NOT_AVAILABLE",
        }))
        self.fetch_bar.assert_awaited_once_with("FPT", previous)
        quote.assert_not_called()
        self.assertFalse(self.output.exists())

    def test_daily_history_uses_five_prior_sessions_and_omits_conflicting_dates(self):
        def wire(day, volume=200, symbol="FPT"):
            return SimpleNamespace(symbol=symbol, trading_date=day, open_price=100, high_price=102,
                                   low_price=98, close_price=101, volume=volume)

        rows = [wire(day) for day in ("2026/11/20", "2026/11/23", "2026/11/24",
                                    "2026/11/25", "2026-11-26", "2026/11/27", "2026/11/30")]
        rows.extend([wire("2026/11/30", 300), wire("2026/11/27"), wire("2026/12/01"),
                     wire("2026/12/02", symbol="VNM")])
        result = select_daily_history(rows, "FPT", "2026-12-01", "2026-11-01")
        self.assertEqual(result["ohlcv"]["day"], "2026-12-01")
        self.assertEqual([row["day"] for row in result["ohlcv_history"]],
                         ["2026-11-27", "2026-11-26", "2026-11-25", "2026-11-24", "2026-11-23"])
        no_anchor = select_daily_history(rows, "FPT", "2026-11-29", "2026-11-01")
        self.assertIsNone(no_anchor["ohlcv"])
        self.assertEqual(no_anchor["ohlcv_history"][0]["day"], "2026-11-27")

    def test_aborted_http_socket_does_not_log_a_traceback_or_stop_the_server(self):
        terminal = StringIO()
        with redirect_stderr(terminal), patch.object(LocalHandler, "end_headers",
                side_effect=ConnectionAbortedError(errno.ECONNABORTED, "WinError 10053")):
            with self.assertRaises(http.client.RemoteDisconnected):
                self.request("GET", "/")
        self.assertEqual(terminal.getvalue(), "")
        self.assertEqual(self.request("GET", "/")[0], 200)

    def test_interrupted_upstream_transport_gets_one_retry(self):
        body = self.fixture_capture()
        with patch("collector.serve.market_config"), patch("collector.serve.collect",
                side_effect=[ConnectionAbortedError(errno.ECONNABORTED, "WinError 10053"), body]) as collect:
            status, response = self.capture()
        self.assertEqual((status, json.loads(response)), (200, {"capture": body, "cached": False}))
        self.assertEqual(collect.await_count, 2)
        self.fetch_bar.assert_not_called()

    def test_malformed_history_does_not_return_the_wrong_symbol_or_start_a_live_request(self):
        previous = (date.fromisoformat(self.today) - timedelta(days=1)).isoformat()
        filename = self.output / "on-demand" / previous / "HOSE" / "FPT.json"
        filename.parent.mkdir(parents=True)
        cases = [[], [{"kind": "QUOTE"}], self.fixture_capture(previous)["events"]]
        cases[-1][0]["symbol"] = "HPG"
        with patch("collector.serve.capture_symbol") as collect:
            for events in cases:
                with self.subTest(events=events):
                    filename.write_text(json.dumps({**self.fixture_capture(previous), "events": events}))
                    status, result = self.capture(day=previous)
                    self.assertEqual((status, json.loads(result)), (500, {"error": "SSI_CACHE_ERROR"}))
            collect.assert_not_called()

    def test_server_does_not_store_a_quote_with_a_source_time_from_another_day(self):
        body = self.fixture_capture()
        body["events"][0]["source_timestamp"] = "2020-01-02T02:00:00+00:00"
        with patch("collector.serve.capture_symbol", return_value=body):
            status, result = self.capture()
        self.assertEqual((status, json.loads(result)), (502, {"error": "SSI_NO_QUOTE"}))
        self.assertFalse(self.output.exists())

        wire = self.fixture_capture()
        wire["events"][0]["payload"]["source_fields"] = {"t": "2020/01/02 09:00:00"}
        with patch("collector.serve.capture_symbol", return_value=wire):
            status, result = self.capture()
        self.assertEqual((status, json.loads(result)), (502, {"error": "SSI_NO_QUOTE"}))
        self.assertFalse(self.output.exists())

    def test_quote_for_requested_symbol_survives_recorded_subscription_incident(self):
        body = self.fixture_capture()
        body["diagnostics"] = {"stream_rejected": 1}
        with patch("collector.serve.capture_symbol", return_value=body):
            status, response = self.capture()
        self.assertEqual((status, json.loads(response)), (200, {"capture": body, "cached": False}))
        self.assertEqual(len(list(self.output.rglob("*.json"))), 1)

    def test_cross_origin_and_invalid_host_do_not_reach_ssi(self):
        with patch("collector.serve.capture_symbol") as capture:
            self.assertEqual(self.capture("https://other.example")[0], 403)
            self.assertEqual(self.capture(Host="other.example")[0], 403)
            capture.assert_not_called()

    def test_hosted_mode_requires_the_bridge_token_and_throttles_live_calls(self):
        self.server.bridge_token = "test-only-bridge-token"
        with patch("collector.serve.capture_symbol", return_value={"events": []}) as capture:
            self.assertEqual(self.capture()[0], 403)
            self.assertEqual(self.capture(Authorization="Bearer invalid")[0], 403)
            self.assertEqual(self.capture(Authorization="Bearer test-only-bridge-token")[0], 502)
            status, result = self.capture(Authorization="Bearer test-only-bridge-token")
            self.assertEqual((status, json.loads(result)), (429, {"error": "SSI_CAPTURE_COOLDOWN"}))
            capture.assert_awaited_once()

    def test_missing_keys_and_missing_quotes_do_not_create_archives(self):
        with patch("collector.serve.capture_symbol", side_effect=CaptureError("SSI_BLOCKED_BY_API")):
            status, body = self.capture()
        self.assertEqual((status, json.loads(body)), (503, {"error": "SSI_BLOCKED_BY_API"}))
        with patch("collector.serve.capture_symbol", return_value={"events": []}):
            status, body = self.capture()
        self.assertEqual((status, json.loads(body)), (502, {"error": "SSI_NO_QUOTE"}))
        self.assertFalse(self.output.exists())

    def test_overlapping_requests_do_not_start_a_second_capture(self):
        with self.server.capture_lock, patch("collector.serve.capture_symbol") as capture:
            status, body = self.capture()
            capture.assert_not_called()
        self.assertEqual((status, json.loads(body)), (409, {"error": "SSI_CAPTURE_BUSY"}))

    def test_timeout_and_access_denied_have_distinct_errors(self):
        with patch("collector.serve.capture_symbol", side_effect=TimeoutError):
            status, body = self.capture()
        self.assertEqual((status, json.loads(body)), (504, {"error": "SSI_CAPTURE_TIMEOUT"}))
        denied = {"events": [], "diagnostics": {"subscription_rejected": 1}}
        with patch("collector.serve.capture_symbol", return_value=denied):
            status, body = self.capture()
        self.assertEqual((status, json.loads(body)), (502, {"error": "SSI_SUBSCRIPTION_REJECTED"}))
        self.assertFalse(self.output.exists())

    def test_upstream_http_errors_report_safe_actionable_codes(self):
        for upstream, status, code in ((401, 502, "SSI_AUTH_REJECTED"), (403, 502, "SSI_ACCESS_DENIED"),
                                       (429, 503, "SSI_RATE_LIMITED")):
            with self.subTest(upstream=upstream), patch(
                "collector.serve.capture_symbol", side_effect=APIError("fixture-private-detail", status_code=upstream)
            ):
                actual_status, body = self.capture()
            self.assertEqual((actual_status, json.loads(body)), (status, {"error": code}))

    def test_storage_failure_returns_fresh_quote_with_a_save_warning(self):
        data = self.fixture_capture()
        with patch("collector.serve.capture_symbol", return_value=data), patch(
            "collector.serve.save", side_effect=PermissionError("fixture-local-path")
        ):
            status, body = self.capture()
        self.assertEqual((status, json.loads(body)), (200, {
            "capture": data, "cached": False, "save_error": "SSI_SAVE_FAILED",
        }))
