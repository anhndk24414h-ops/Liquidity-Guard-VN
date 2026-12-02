"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
require("../dist/engine.js");
require("../dist/analysis.js");
const L = globalThis.LiquidityGuard;
const A = globalThis.LiquidityAnalysis;

const firstDay = "2026-11-23";
const otherDay = "2026-11-20";

function book(bidDepth = 10, askDepth = 6) {
  return L.bookFrom({
    snapshot_status: "FULL", unit_verified: true, volume_unit: "SHARES", price_unit: "VND",
    bids: [[99, bidDepth]], asks: [[100, 2], [101, askDepth - 2]],
  });
}

function series(day, rows) {
  const start = L.timestamp(day + "T09:15:00+07:00");
  return { day, samples: rows.map(([offset, bidDepth, askDepth]) => {
    const snapshot = book(bidDepth, askDepth);
    return { time: start + offset * L.SECOND, metrics: L.calculate(snapshot), book: snapshot };
  }) };
}

test("depth starts at the best available price and accumulates each observed level", () => {
  const snapshot = L.bookFrom({
    snapshot_status: "FULL", unit_verified: true, volume_unit: "SHARES", price_unit: "VND",
    bids: [[29950,2000],[29900,3000],[29850,5000]], asks: [[30000,1000],[30050,1500],[30100,3500]],
  });
  for (const [direction, expected] of [
    ["bid", [["29950",2000n], ["29900",5000n], ["29850",10000n]]],
    ["ask", [["30000",1000n], ["30050",2500n], ["30100",6000n]]],
  ]) {
    assert.deepEqual(A.depthCurve(snapshot[direction]).map(({price, total}) => [L.decimal(price), total]), expected);
  }
});

test("daily indicators use five prior session volumes and the immediately preceding close", () => {
  const reference = [100, 110, 75, 90, 80].map(volume => ({ volume, close: 100 }));
  const current = { volume: 180, open: 100, high: 105, low: 99, close: 104 };
  const result = A.dailyIndicators(current, reference);
  assert.equal(L.decimal(result.volumeMedian), "90");
  assert.equal(L.decimal(result.volumeRatio, 2), "2.00");
  assert.equal(result.closeChange.toFixed(2), "4.00");
  assert.equal(result.tradingRange, 6);
  assert.equal(A.dailyIndicators(current, reference.slice(0, 4)).volumeRatio, null);
  assert.equal(A.dailyIndicators(null, reference).closeChange, null);
  assert.equal(A.dailyIndicators(current, reference.map(row => ({ ...row, volume: 0 }))).volumeRatio, null);
});

test("comparisons align dates by local time, exclude the end and use equal weights per shared minute", () => {
  const a = series(firstDay, [[0,10],[5,10],[10,10],[25,1000],[60,100],[120,1000]]);
  const b = series(otherDay, [[0,20],[5,20],[10,20,4],[15,2000],[60,200]]);
  const result = A.compareWindow(a, b, "09:15", "09:17", "BUY", 5n);
  assert.equal(result.expected, 24);
  assert.deepEqual(result.coverage.map(row => row.valid), [5, 5]);
  assert.equal(result.coverage[0].last, L.timestamp(firstDay + "T09:16:00+07:00"));
  assert.equal(result.shared, 4);
  assert.equal(result.minuteCount, 2);
  assert.equal(result.fullyCovered, 3);
  assert.deepEqual(result.summaries.map(row => L.decimal(row.bidDepth)), ["55", "110"]);
  assert.deepEqual(result.summaries.map(row => L.decimal(row.cost)), ["60", "60"]);
});

test("disjoint series preserve individual coverage, and partial fills never produce comparative costs", () => {
  const a = series(firstDay, [[0,10]]);
  const b = series(otherDay, [[5,20]]);
  const none = A.compareWindow(a, b, "09:15", "09:16", "BUY", 5n);
  assert.equal(none.shared, 0);
  assert.deepEqual(none.coverage.map(row => row.valid), [1, 1]);
  assert.deepEqual(none.summaries.map(row => row.spread), [null, null]);

  const partial = A.compareWindow(a, a, "09:15", "09:16", "BUY", 10n);
  assert.equal(partial.shared, 1);
  assert.equal(partial.fullyCovered, 0);
  assert.deepEqual(partial.summaries.map(row => row.cost), [null, null]);
  assert.equal(L.decimal(L.percentage(partial.summaries[0].fill)), "60");
  assert.throws(() => A.compareWindow(a, b, "09:16", "09:15", "BUY", 1n), /invalid_window/);
});
