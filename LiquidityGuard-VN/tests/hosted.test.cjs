"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

const siteOrigin = "https://site.example";
const backendOrigin = "https://backend.example";
const capturePath = "/api/market/capture";
const payload = { exchange: "HOSE", symbol: "HPG", day: "2026-12-02" };
const env = { SSI_BACKEND_ORIGIN: backendOrigin, SSI_BACKEND_TOKEN: "test-only" };

function query(data = payload, origin = siteOrigin) {
  return new Request(siteOrigin + capturePath, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
}

test("the hosted relay forwards a bounded same-origin selection and keeps secrets server-side", async () => {
  const { createSite } = await import("../hosting/worker.mjs");
  const calls = [];
  const app = createSite({}, async (url, options) => {
    calls.push({ url, options });
    return new Response(JSON.stringify({ error: "SSI_DAY_NOT_AVAILABLE" }), {
      status: 404, headers: { "Content-Type": "application/json" },
    });
  });
  assert.equal((await app.fetch(query(payload, "https://unrelated.example"), env)).status, 403);
  const settings = new Request(siteOrigin + "/api/market/settings", { method: "POST" });
  assert.equal((await app.fetch(settings, env)).status, 405);
  assert.equal((await app.fetch(query({ ...payload, day: "2026-02-30" }), env)).status, 400);
  assert.equal((await app.fetch(query({ ...payload, padding: "a".repeat(600) }), env)).status, 400);
  const unavailable = await app.fetch(query());
  assert.equal(unavailable.status, 503);
  assert.equal((await unavailable.json()).error, "SSI_BACKEND_UNAVAILABLE");
  assert.equal(calls.length, 0);

  const response = await app.fetch(query({ ...payload, unwanted: "not forwarded" }), env);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url.href, backendOrigin + "/api/ssi/capture");
  assert.equal(calls[0].options.headers.Authorization, "Bearer test-only");
  assert.equal(calls[0].options.redirect, "error");
  assert.deepEqual(JSON.parse(calls[0].options.body), payload);
  assert.equal(response.status, 404);
  assert.equal(response.headers.get("Authorization"), null);
  assert.deepEqual(await response.json(), { error: "SSI_DAY_NOT_AVAILABLE" });
});
