"use strict";

const fs = require("node:fs");
const path = require("node:path");
require("../dist/engine.js");

const L = globalThis.LiquidityGuard;
const BOARDS = new Set(["HOSE", "HNX", "UPCOM"]);
const SYMBOL = /^[A-Z0-9]{1,12}$/;
const QUANTITY = /^\d{1,18}(?:\.\d{1,6})?$/;
const SESSION = new Set(["CONTINUOUS", "ATO", "ATC", "BREAK", "CLOSED", "UNKNOWN"]);
const CONNECTION = new Set(["CONNECTED", "DISCONNECTED", "RECONNECTED", "RESUBSCRIBED"]);
const QUOTE_KIND = { LIVE_NEO: "NEO_SNAPSHOT", LIVE_SSI: "QUOTE" };

function readJson(filename) {
  return JSON.parse(fs.readFileSync(filename, "utf8"));
}

function cleanLevels(rows) {
  if (!Array.isArray(rows) || rows.length > 500) return null;
  if (!rows.every(pair => Array.isArray(pair) && pair.length === 2 && pair.every((value, index) =>
    (typeof value === "string" || Number.isSafeInteger(value)) &&
    (QUANTITY.test(value) || (index === 0 && ["ATO", "ATC"].includes(value)))))) return null;
  return rows;
}

function cleanPayload(kind, payload) {
  if (kind === "CONNECTION") return { status: CONNECTION.has(payload.status) ? payload.status : "UNKNOWN" };
  if (kind === "SESSION") return { session: SESSION.has(payload.session) ? payload.session : "UNKNOWN" };
  return { bids: cleanLevels(payload.bids), asks: cleanLevels(payload.asks),
    snapshot_status: payload.snapshot_status === "FULL" ? "FULL" : "UNKNOWN",
    unit_verified: payload.unit_verified === true,
    price_unit: ["VND", "THOUSAND_VND"].includes(payload.price_unit) ? payload.price_unit : null,
    volume_unit: payload.volume_unit === "SHARES" ? "SHARES" : null,
    ...(SESSION.has(payload.session) ? { session: payload.session } : {}),
    ...(kind === "NEO_SNAPSHOT" && typeof payload.response_time === "string" &&
      /^[\dT: .+/Z-]{8,40}$/.test(payload.response_time) ? { response_time: payload.response_time } : {}),
  };
}

function build(catalogFile, output, captureFiles) {
  const catalog = readJson(catalogFile);
  if (catalog.origin !== "SSI" || !Array.isArray(catalog.instruments)) throw new Error("invalid_catalog");
  const catalogMetadata = { origin: "SSI" };
  if (catalog.source === "SSI_IBOARD") catalogMetadata.source = catalog.source;
  if (typeof catalog.as_of === "string") {
    L.timestamp(catalog.as_of);
    catalogMetadata.as_of = catalog.as_of;
  }
  const instruments = new Map();
  for (const row of catalog.instruments) {
    if (typeof row?.symbol !== "string" || !SYMBOL.test(row.symbol) || !BOARDS.has(row.exchange)) {
      throw new Error("invalid_catalog_row");
    }
    instruments.set(`${row.exchange}/${row.symbol}`, {
      symbol: row.symbol, exchange: row.exchange, name: typeof row.name === "string" ? row.name.slice(0, 160) : "",
    });
  }

  const byInstrument = new Map();
  for (const filename of captureFiles) {
    const data = readJson(filename);
    if (!Object.hasOwn(QUOTE_KIND, data.origin)) throw new Error("unsupported_capture_origin");
    const quote = QUOTE_KIND[data.origin];
    L.readCapture(data);
    const groups = new Map();
    for (const row of data.events) {
      if (!BOARDS.has(row.exchange) || ![quote, "SESSION", "CONNECTION"].includes(row.kind)) continue;
      const key = `${row.exchange}/${row.symbol}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push({ kind: row.kind, symbol: row.symbol, exchange: row.exchange,
        received_timestamp: row.received_timestamp, source_timestamp: row.source_timestamp ?? null,
        payload: cleanPayload(row.kind, row.payload) });
    }
    for (const [key, events] of groups) {
      if (!events.some(row => row.kind === quote)) continue;
      const storageKey = data.origin === "LIVE_NEO" ? `NEO/${key}` : key;
      if (!byInstrument.has(storageKey)) byInstrument.set(storageKey, []);
      byInstrument.get(storageKey).push({ schema_version: "1", origin: data.origin, as_of: data.as_of, events });
      if (!instruments.has(key)) {
        const [exchange, symbol] = key.split("/");
        instruments.set(key, { symbol, exchange, name: "" });
      }
    }
  }
  for (const captures of byInstrument.values()) L.combine(captures);

  fs.mkdirSync(output);
  for (const [key, captures] of byInstrument) {
    const filename = path.join(output, `${key}.json`);
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    fs.writeFileSync(filename, JSON.stringify({ captures }) + "\n");
  }
  const ordered = [...instruments.keys()].sort().map(key => instruments.get(key));
  fs.writeFileSync(path.join(output, "catalog.json"), JSON.stringify({ ...catalogMetadata, instruments: ordered }) + "\n");
  process.stdout.write(`${ordered.length} mã trong danh sách, ${byInstrument.size} mã có sổ lệnh đã lưu.\n`);
}

const [catalog, output, ...captures] = process.argv.slice(2);
if (!catalog || !output) {
  console.error("Usage: node scripts/build-market-cache.cjs CATALOG NEW_OUTPUT_DIRECTORY CAPTURE...");
  process.exitCode = 2;
} else {
  try { build(catalog, output, captures); }
  catch (error) {
    console.error(error instanceof L.DataError ? error.message : error.code || "market_cache_failed");
    process.exitCode = 2;
  }
}
