import asyncio
import unittest
from unittest.mock import patch

import httpx

from collector.capture_neo import capture_neo
from collector.capture_ssi import CaptureError, Profile


class NeoCaptureTests(unittest.TestCase):
    def use_transport(self, respond):
        client = httpx.AsyncClient
        return patch("collector.capture_neo.httpx.AsyncClient",
                     side_effect=lambda **kwargs: client(transport=httpx.MockTransport(respond), **kwargs))

    def test_uses_only_documented_market_requests_and_keeps_observation_time_distinct(self):
        calls = []

        def respond(request):
            calls.append(request)
            if request.url.path.endswith("/marketStatus"):
                return httpx.Response(200, json={"status": 1, "timestamp": "2026-12-02 10:00:00",
                                                 "data": [{"marketCode": "HOSE", "marketStatus": "LO"}]})
            stock = {"symbol": "HPG", "stockType": "ST", "marketCode": "HOSE", "tradingDate": "02/12/2026",
                     "tradingStatus": "NORMAL", "tradingSession": "", "secret_field": "omit-me"}
            for i, prices in enumerate([(29950, "30000.00"), (29900, 30050.25), (29850, 30100)], 1):
                stock[f"bidPrice{i}"], stock[f"askPrice{i}"] = prices
                stock[f"bidVol{i}"] = stock[f"askVol{i}"] = 2000
            return httpx.Response(200, json={"status": 1, "timestamp": "2026-12-02 10:00:01",
                                             "data": {"content": [stock]}})

        profile = Profile.parse({"source": "NEO", "source_timezone": "Asia/Ho_Chi_Minh", "price_unit": "VND",
                                 "volume_unit": "SHARES", "full_book": True, "evidence": "test fixture"}, "NEO")
        with self.use_transport(respond), patch("collector.capture_neo.iso",
                                                return_value="2026-12-02T03:00:02.000000+00:00"):
            result = asyncio.run(capture_neo("HPG", "HOSE", "2026-12-02", "fixture.jwt.token", profile))
        self.assertEqual([req.method for req in calls], ["GET", "GET"])
        self.assertEqual([req.url.path for req in calls], ["/neo-api/market/marketStatus", "/neo-api/stock/stockDetail"])
        self.assertEqual(calls[1].url.params["symbols"], "HPG")
        self.assertEqual(calls[1].headers["Authorization"], "Bearer fixture.jwt.token")
        event = result["events"][0]
        self.assertEqual((result["origin"], event["kind"]), ("LIVE_NEO", "NEO_SNAPSHOT"))
        self.assertEqual(event["source_timestamp"], "2026-12-02T03:00:01.000000+00:00")
        self.assertEqual(event["payload"]["session"], "CONTINUOUS")
        self.assertEqual(event["payload"]["asks"][1], ["30050.25", "2000"])
        self.assertNotIn("omit-me", str(result))
        self.assertNotIn("fixture.jwt.token", str(result))

    def test_never_sends_bearer_to_a_redirect_and_maps_denial_safely(self):
        for status, code in [(403, "NEO_AUTH_OR_ACCESS"), (302, "NEO_REQUEST_FAILED")]:
            calls = []

            def respond(request):
                calls.append(request.url.host)
                return httpx.Response(status, headers={"Location": "https://unrelated.example/"})
            with self.subTest(status=status), self.use_transport(respond), self.assertRaisesRegex(CaptureError, code):
                asyncio.run(capture_neo("HPG", "HOSE", "2026-12-02", "fixture.jwt.token", None))
            self.assertEqual(calls, ["neoapi.vpbanks.com.vn"])
