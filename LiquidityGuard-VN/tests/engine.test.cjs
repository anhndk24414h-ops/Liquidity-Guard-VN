"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

require("../dist/engine.js");
const L = globalThis.LiquidityGuard;
const fixture = { ...require("./fixtures/order-books.json"), origin: "LIVE_SSI" };
const python = require("./python-baseline.json");
const clock = "2026-12-01T09:00:00+07:00";
const start = L.timestamp(clock);
const when = seconds => L.toDate(start + L.SECOND * seconds).toISOString();
const quote = {
  bids: [[29950, 2000], [29900, 3000], [29850, 5000]],
  asks: [[30000, 1000], [30050, 1500], [30100, 3500]],
  snapshot_status: "FULL", price_unit: "VND", unit_verified: true, volume_unit: "SHARES",
};
function record(sec, kind, payload, source = when(sec), extras = {}) {
  return { kind, symbol: "HPG", exchange: "HOSE", source_timestamp: source,
    received_timestamp: when(sec), payload, ...extras };
}
const before = [record(0, "CONNECTION", { status: "CONNECTED" }), record(0, "SESSION", { session: "CONTINUOUS" })];
const archive = (events, end = 10, origin = "LIVE_SSI") =>
  ({ schema_version: "1", origin, as_of: when(end), events });
function prepared(events, end = 10, origin) {
  const set = L.combine([archive(events, end, origin)]);
  return L.compileDay([...set.groups.get("HPG").values()][0]);
}
const at = (model, seconds) => L.viewAt(model, L.timestamp(when(seconds)));
const output = (v, n) => L.decimal(v, n);

test("spread, depth and imbalance match independent HPG control values", () => {
  const m = L.calculate(L.bookFrom(quote));
  assert.equal(output(m.absoluteSpread), "50");
  assert.equal(output(m.mid), "29975");
  assert.equal(output(m.spreadBps, 4), "16.6806");
  assert.equal(m.bidDepth, 10000n);
  assert.equal(m.askDepth, 6000n);
  assert.equal(output(m.obi, 2), "0.25");
});

test("BUY and SELL 4,000 use the appropriate best quote as cost basis", () => {
  const book = L.bookFrom(quote);
  const buy = L.sweep(book, "BUY", 4000);
  const sell = L.sweep(book, "SELL", 4000);
  assert.deepEqual([output(buy.vwap, 2), output(buy.sweepCost), output(buy.sweepCostBps, 2)],
                   ["30056.25", "225000", "18.75"]);
  assert.deepEqual([output(sell.vwap), output(sell.sweepCost), output(sell.sweepCostBps, 4)],
                   ["29925", "100000", "8.3472"]);
});

test("a partial sweep does not value shares beyond displayed depth", () => {
  const result = L.sweep(L.bookFrom(quote), "BUY", 9000);
  assert.equal(result.filled, 6000n);
  assert.equal(result.remaining, 3000n);
  assert.equal(result.status, "INSUFFICIENT_DISPLAYED_DEPTH");
  assert.equal(output(result.notional), "180425000");
  assert.equal(output(result.vwap, 2), "30070.83");
  assert.equal(output(L.percentage(result.coverage), 4), "66.6667");
});

test("cost budget capacity is the largest whole quantity inside the exact bps limit", () => {
  const normal = L.bookFrom(quote);
  assert.equal(L.capacityAtCost(normal, "BUY", L.ratio(0n, 1n)), 1000n);
  assert.equal(L.capacityAtCost(normal, "BUY", L.ratio(5n, 1n)), 1428n);
  assert.equal(L.capacityAtCost(normal, "BUY", L.ratio(100n, 1n)), 6000n);
  const observed = {
    bid: L.observedLevels([["99", "3.7"], ["98", "5.2"]], true),
    ask: L.observedLevels([["100", "2.5"], ["101", "4.5"], ["103", "3.25"]], false),
  };
  for (const direction of ["BUY", "SELL"]) {
    for (const budget of [L.ratio(0n, 1n), L.ratio(255n, 10n), L.ratio(125n, 2n), L.ratio(1000n, 1n)]) {
      let expected = 0n;
      for (let quantity = 1n; quantity <= 12n; quantity++) {
        const result = L.sweep(observed, direction, quantity, L.PRICE_SCALE);
        const cost = result.sweepCostBps;
        if (result.status === "FILLED" && cost.num * budget.den <= budget.num * cost.den) expected = quantity;
      }
      assert.equal(L.capacityAtCost(observed, direction, budget, L.PRICE_SCALE), expected);
    }
  }
});

test("monetary scale conversion and decimal arithmetic are exact", () => {
  const q = { ...quote, bids: [["29.999999", 10]], asks: [["30.000001", 10]], price_unit: "THOUSAND_VND" };
  const b = L.bookFrom(q);
  assert.equal(output(L.calculate(b).absoluteSpread, 3), "0.002");
  assert.equal(output(L.sweep(b, "BUY", 3).notional, 3), "90000.003");
  assert.throws(() => L.bookFrom({ ...q, unit_verified: false }), /unverified_units/);
});

test("invalid, missing, auction and unordered book levels are excluded", () => {
  for (const fields of [{ asks: [] }, { asks: [[29950, 5]] }, { bids: [[29900, 2], [29930, 2]] },
                        { asks: [["ATO", 10]] }, { asks: [[30000, -1]] }, { asks: [[30000, 0]] },
                        { snapshot_status: "DELTA" }, { asks: [[30000.01, 1]] }]) {
    assert.throws(() => L.bookFrom({ ...quote, ...fields }), L.DataError);
  }
});

test("simulation rejects invalid direction and invalid quantities", () => {
  const b = L.bookFrom(quote);
  for (const value of ["0", "-1", "1.25", 1000000000001n]) assert.throws(() => L.sweep(b, "BUY", value), L.DataError);
  assert.throws(() => L.sweep(b, "buy", "4000"), /invalid_side/);
});

test("source instants preserve microseconds and reject invalid dates or missing timezone", () => {
  assert.equal(L.timestamp("2026-12-01T09:00:00.000001+07:00"), L.timestamp("2026-12-01T02:00:00Z") + 1);
  assert.throws(() => L.timestamp("2026-02-30T09:00:00Z"), /timestamp_invalid_date/);
  assert.throws(() => L.timestamp("2026-12-01T09:00:00"), /timestamp_requires_offset/);
  const events = before.concat(record(1, "QUOTE", quote, "2026-12-01T02:00:01.000001Z"));
  assert.equal(at(prepared(events), 4).reason, "source_timestamp_future");
});

test("capability is blocked for auction, stale quote and unverified timestamp", () => {
  let m = prepared(before.concat(record(2, "SESSION", { session: "ATC" }), record(3, "QUOTE", quote)));
  assert.equal(at(m, 4).reason, "unsupported_session");
  m = prepared(before.concat(record(2, "QUOTE", quote)), 30);
  assert.equal(at(m, 17).active !== null, true);
  assert.equal(at(m, 18).reason, "stale_quote");
  m = prepared(before.concat(record(2, "QUOTE", quote, null)), 10, "LIVE_SSI");
  assert.equal(at(m, 4).reason, "source_timestamp_unverified");
});

test("replay hides later data, preserves gaps and uses a fixed sample grid", () => {
  const next = { ...quote, asks: [[30100, 1000], [30150, 1500]] };
  const m = prepared(before.concat(record(2, "QUOTE", quote), record(31, "QUOTE", next)), 41);
  assert.equal(at(m, 1).active, null);
  assert.equal(output(at(m, 10).active.metrics.absoluteSpread), "50");
  assert.equal(at(m, 30).active, null);
  assert.equal(output(at(m, 31).active.metrics.absoluteSpread), "150");
  assert.deepEqual(L.samplesAt(m, L.timestamp(when(30))).map(s => (s.time - start) / L.SECOND), [5, 10, 15]);
});

test("late and repeated quotes cannot renew market-clock freshness", () => {
  const m = prepared(before.concat(
    record(2, "QUOTE", quote, when(2), { event_id: "same" }),
    record(12, "QUOTE", quote, when(2), { event_id: "same" }),
    record(13, "QUOTE", { ...quote, asks: [[30500, 500]] }, when(1))
  ), 18);
  assert.equal(at(m, 14).rejected, 2);
  assert.equal(at(m, 14).active.source, L.timestamp(when(2)));
  assert.equal(at(m, 18).reason, "stale_quote");
});

test("reconnect and new session require a fresh verified complete quote", () => {
  const m = prepared(before.concat(
    record(1, "QUOTE", quote), record(2, "CONNECTION", { status: "DISCONNECTED" }),
    record(3, "CONNECTION", { status: "RECONNECTED" }), record(4, "QUOTE", quote),
    record(5, "CONNECTION", { status: "RESUBSCRIBED" }),
    record(6, "SESSION", { session: "CONTINUOUS" }),
    record(7, "QUOTE", { ...quote, snapshot_status: "DELTA" }), record(8, "QUOTE", quote)
  ));
  assert.equal(at(m, 2).active, null);
  assert.equal(at(m, 4).reason, "awaiting_resubscription");
  assert.equal(at(m, 5).active, null);
  assert.equal(at(m, 7).reason, "snapshot_incomplete");
  assert.notEqual(at(m, 8).active, null);
});

test("a delayed auction quote cannot be used in the continuous session", () => {
  const m = prepared([
    before[0], record(0, "SESSION", { session: "ATO" }),
    record(5, "SESSION", { session: "CONTINUOUS" }),
    record(6, "QUOTE", quote, when(4)),
    record(7, "SESSION", { session: "CONTINUOUS" }),
    record(8, "QUOTE", quote, when(6)),
  ], 12);
  assert.equal(at(m, 6).reason, "quote_before_session");
  assert.equal(at(m, 6).active, null);
  assert.notEqual(at(m, 8).active, null);
});

test("source cannot be switched, files cannot overlap and a new capture needs its own session", () => {
  const a = archive(before.concat(record(2,"QUOTE",quote)), 10, "LIVE_SSI");
  const b = archive([record(5,"QUOTE",quote)], 16, "LIVE_SSI");
  const c = archive([record(11,"QUOTE",quote)], 16, "LIVE_NEO");
  assert.throws(() => L.combine([a,b]), /overlapping_files/);
  assert.throws(() => L.combine([a,c]), /mixed_source/);
  const set = L.combine([a, {...c, origin: "LIVE_SSI"}]);
  const group = [...set.groups.get("HPG").values()][0];
  assert.equal(at(L.compileDay(group), 13).reason, "awaiting_resubscription");
});

test("quotes and grid samples stop at the end of the earlier capture", () => {
  const first = archive(before.concat(record(2, "QUOTE", quote)), 8, "LIVE_SSI");
  const second = archive([record(20, "CONNECTION", {status: "CONNECTED"}),
    record(20, "SESSION", {session: "CONTINUOUS"}), record(23, "QUOTE", quote)], 30, "LIVE_SSI");
  const dataset = L.combine([second, first]);
  const m = L.compileDay([...dataset.groups.get("HPG").values()][0]);
  assert.notEqual(at(m, 8).active, null);
  assert.equal(at(m, 9).active, null);
  assert.equal(at(m, 19).active, null);
  assert.notEqual(at(m, 23).active, null);
  assert.deepEqual(m.samples.map(s => (s.time - start) / L.SECOND), [5, 25, 30]);
  assert.equal(at(m, 31).active, null);
  assert.equal(at(m, 31).reason, "outside_capture");
});

test("all 36 sweeps and 18 book metrics match the independently run Python implementation", () => {
  const dataset = L.combine([fixture]);
  for (const [ticker, expected] of Object.entries(python)) {
    const day = L.compileDay(dataset.groups.get(ticker).get("2026-11-23"));
    const { book, metrics } = L.viewAt(day, day.asOf).active;
    for (const [metric, value] of Object.entries(expected)) {
      if (metric === "sweeps") continue;
      assert.equal(output(metrics[metric], metric.endsWith("Depth") ? 0 : 6), value, ticker + metric);
    }
    for (const [input, expectedSweep] of Object.entries(expected.sweeps)) {
      const [side, shares] = input.split(":");
      const result = L.sweep(book, side, shares);
      for (const [metric, value] of Object.entries(expectedSweep)) {
        const actual = metric === "status" ? result.status : output(result[metric], ["filled","remaining"].includes(metric) ? 0 : 6);
        assert.equal(actual, value, ticker + input + metric);
      }
    }
  }
});

test("600 deterministic BUY/SELL property cases match a share-by-share reference", () => {
  let seed = 123456;
  const rand = n => ((seed = (Math.imul(1664525,seed) + 1013904223) >>> 0) >>> 8) % n;
  for (let i = 0; i < 300; i++) {
    const bids = Array.from({length: 1 + rand(6)}, (_, n) => [95 - n * 2, 1 + rand(9)]);
    const asks = Array.from({length: 1 + rand(6)}, (_, n) => [105 + n * 2, 1 + rand(9)]);
    const book = L.bookFrom({...quote,bids,asks});
    for (const side of ["BUY","SELL"]) {
      const requested = 1 + rand(70);
      const levels = side === "BUY" ? asks : bids;
      const prices = levels.flatMap(([p,q]) => Array(q).fill(p)).slice(0,requested);
      const value = prices.reduce((sum,p) => sum + p,0);
      const ref = levels[0][0] * prices.length;
      const result = L.sweep(book,side,requested);
      assert.equal(result.filled, BigInt(prices.length));
      assert.equal(result.filled + result.remaining, BigInt(requested));
      assert.equal(output(result.notional), String(value));
      assert.equal(output(result.sweepCost), String(side === "BUY" ? value-ref : ref-value));
      assert.equal(result.fills.reduce((total, f) => total + f.size, 0n), result.filled);
    }
  }
});
