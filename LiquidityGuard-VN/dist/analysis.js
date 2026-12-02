/* Comparisons of validated replay samples. No I/O. */
(function (root) {
  "use strict";

  const L = root.LiquidityGuard;
  const MINUTES_IN_DAY = 24 * 60;
  const SAMPLES_PER_MINUTE = L.MINUTE / L.SAMPLE_INTERVAL;

  function depthCurve(levels) {
    let total = 0n;
    return levels.map(({ price, size }) => {
      total += size;
      return { price: L.money(price), total };
    });
  }

  function median(values) {
    if (!values.length) return null;
    const sorted = values.map(value => typeof value === "bigint" ? L.ratio(value, 1n) : value);
    sorted.sort((a, b) => {
      const diff = a.num * b.den - b.num * a.den;
      return diff === 0n ? 0 : diff > 0n ? 1 : -1;
    });
    const middle = Math.floor(sorted.length / 2);
    const high = sorted[middle];
    if (sorted.length % 2) return high;
    const low = sorted[middle - 1];
    return L.ratio(low.num * high.den + high.num * low.den, 2n * low.den * high.den);
  }

  function dailyIndicators(bar, previousSessions) {
    const volumeMedian = previousSessions.length === 5
      ? median(previousSessions.map(session => BigInt(session.volume)))
      : null;
    const priorClose = previousSessions[0]?.close;
    return {
      volumeMedian,
      volumeRatio: bar && volumeMedian ? L.ratio(BigInt(bar.volume) * volumeMedian.den, volumeMedian.num) : null,
      closeChange: bar && priorClose ? (bar.close / priorClose - 1) * 100 : null,
      tradingRange: bar ? (bar.high - bar.low) / bar.open * 100 : null,
    };
  }

  function minuteOfDay(text) {
    const match = /^(\d{2}):(\d{2})$/.exec(text);
    if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) {
      throw new L.DataError("invalid_window");
    }
    return Number(match[1]) * 60 + Number(match[2]);
  }

  function minutesText(minutes) {
    return [Math.floor(minutes / 60), minutes % 60].map(n => String(n).padStart(2, "0")).join(":");
  }

  function localMidnight(day) {
    return L.timestamp(day + "T00:00:00+07:00");
  }

  function initialWindow(model, day) {
    const midnight = localMidnight(day);
    const first = model.samples[0]?.time ?? model.points[0];
    const last = model.samples.at(-1)?.time ?? model.points.at(-1);
    const start = Math.min(MINUTES_IN_DAY - 2, Math.floor((first - midnight) / L.MINUTE));
    const end = Math.min(MINUTES_IN_DAY - 1, start + 30, Math.floor((last - midnight) / L.MINUTE) + 1);
    return [minutesText(start), minutesText(end)];
  }

  function samplesInWindow({ day, samples }, from, to) {
    const midnight = localMidnight(day);
    const start = midnight + from * L.MINUTE;
    const end = midnight + to * L.MINUTE;
    return new Map(samples.filter(sample => sample.time >= start && sample.time < end)
      .map(sample => [sample.time - midnight, sample]));
  }

  function slotMetrics(row, execution, bothFilled) {
    return {
      spread: row.metrics.spreadBps,
      bidDepth: row.metrics.bidDepth,
      askDepth: row.metrics.askDepth,
      obi: row.metrics.obi,
      fill: execution.coverage,
      cost: bothFilled ? execution.sweepCostBps : null,
    };
  }

  function metricsMedian(rows) {
    return Object.fromEntries(["spread", "bidDepth", "askDepth", "obi", "fill", "cost"].map(key =>
      [key, median(rows.map(row => row[key]).filter(value => value != null))]));
  }

  function compareWindow(first, second, start, end, side, quantity) {
    const from = minuteOfDay(start);
    const to = minuteOfDay(end);
    if (to <= from) throw new L.DataError("invalid_window");
    const expected = (to - from) * SAMPLES_PER_MINUTE;
    const [left, right] = [first, second].map(group => samplesInWindow(group, from, to));
    const minutes = new Map();
    let shared = 0;
    let fullyCovered = 0;
    for (const [offset, a] of left) {
      const b = right.get(offset);
      if (!b) continue;
      const aSweep = L.sweep(a.book, side, quantity);
      const bSweep = L.sweep(b.book, side, quantity);
      const bothFilled = aSweep.remaining === 0n && bSweep.remaining === 0n;
      const minute = Math.floor(offset / L.MINUTE);
      if (!minutes.has(minute)) minutes.set(minute, [[], []]);
      const [aRows, bRows] = minutes.get(minute);
      aRows.push(slotMetrics(a, aSweep, bothFilled));
      bRows.push(slotMetrics(b, bSweep, bothFilled));
      shared += 1;
      if (bothFilled) fullyCovered += 1;
    }
    const summaryByMinute = [...minutes.values()].map(pair => pair.map(metricsMedian));
    const summaries = [0, 1].map(index => metricsMedian(summaryByMinute.map(pair => pair[index])));
    const coverage = [left, right].map(rows => {
      const values = [...rows.values()];
      return { valid: rows.size, first: values[0]?.time ?? null, last: values.at(-1)?.time ?? null };
    });
    return { expected, shared, fullyCovered, minuteCount: minutes.size, coverage, summaries };
  }

  root.LiquidityAnalysis = Object.freeze({ depthCurve, dailyIndicators, initialWindow, compareWindow });
})(globalThis);
