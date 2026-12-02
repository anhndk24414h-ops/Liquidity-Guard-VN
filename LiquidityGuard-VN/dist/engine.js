/* LiquidityGuard finance and capture logic. No DOM, network or storage dependencies. */
(function (root) {
  "use strict";

  const PRICE_SCALE = 1_000_000n;
  const SECOND = 1_000_000;
  const MINUTE = 60 * SECOND;
  const ORIGINS = new Set(["LIVE_SSI", "LIVE_NEO"]);
  const EXCHANGES = new Set(["HOSE", "HNX", "UPCOM", "UNKNOWN"]);
  const SESSIONS = new Set(["CONTINUOUS", "ATO", "ATC", "BREAK", "CLOSED", "UNKNOWN"]);
  const LIMIT_EVENTS = 150_000;
  const EXPECTED_AGE = 15 * SECOND;
  const SAMPLE_INTERVAL = 5 * SECOND;
  const vnDay = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Ho_Chi_Minh", year: "numeric", month: "2-digit", day: "2-digit",
  });

  class DataError extends Error {}

  function timestamp(text) {
    if (typeof text !== "string") throw new DataError("timestamp_invalid");
    const match = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?(Z|([+-])(\d{2}):(\d{2}))$/.exec(text);
    if (!match) throw new DataError("timestamp_requires_offset");
    const [, year, month, day, hours, minutes, seconds, fraction, zone, sign, offHours, offMinutes] = match;
    const parts = [year, month, day, hours, minutes, seconds].map(Number);
    if (parts[0] < 1990 || parts[0] > 2100 || parts[3] > 23 || parts[4] > 59 || parts[5] > 59
        || Number(offHours || 0) > 23 || Number(offMinutes || 0) > 59) throw new DataError("timestamp_invalid");
    const utc = Date.UTC(parts[0], parts[1] - 1, ...parts.slice(2));
    const check = new Date(utc);
    if (check.getUTCFullYear() !== parts[0] || check.getUTCMonth() + 1 !== parts[1]
        || check.getUTCDate() !== parts[2]) throw new DataError("timestamp_invalid_date");
    const offsetSeconds = zone === "Z" ? 0 : (Number(offHours) * 3600 + Number(offMinutes) * 60) * (sign === "+" ? 1 : -1);
    return utc * 1000 + Number((fraction || "").padEnd(6, "0")) - offsetSeconds * SECOND;
  }

  function tradingDay(value) {
    return vnDay.format(value / 1000);
  }

  function toDate(value) {
    return new Date(Math.floor(value / 1000));
  }

  function utcText(value) {
    const seconds = Math.floor(value / SECOND);
    const micros = String(value - seconds * SECOND).padStart(6, "0");
    return new Date(seconds * 1000).toISOString().replace(".000Z", "." + micros + "Z");
  }

  function exactText(value) {
    if (typeof value === "number" && Number.isSafeInteger(value)) return String(value);
    if (typeof value === "string") return value;
    throw new DataError("invalid_decimal");
  }

  function priceValue(raw, multiplier = 1n) {
    const match = /^(\d{1,18})(?:\.(\d{1,6}))?$/.exec(exactText(raw));
    if (!match) throw new DataError("invalid_price");
    return (BigInt(match[1]) * PRICE_SCALE + BigInt((match[2] || "").padEnd(6, "0"))) * multiplier;
  }

  function shares(raw) {
    const match = /^(\d{1,13})(?:\.0{1,6})?$/.exec(exactText(raw));
    if (!match || BigInt(match[1]) > 1_000_000_000_000n) throw new DataError("invalid_shares");
    return BigInt(match[1]);
  }

  function validateLevels(rows, bid, multiplier, quantityValue = shares) {
    if (!Array.isArray(rows) || rows.length === 0) throw new DataError("empty_side");
    if (rows.length > 500) throw new DataError("too_many_levels");
    let previous;
    return rows.map(pair => {
      if (!Array.isArray(pair) || pair.length !== 2) throw new DataError("invalid_level");
      const price = priceValue(pair[0], multiplier);
      const size = quantityValue(pair[1]);
      if (price <= 0n || size <= 0n) throw new DataError("empty_level");
      if (previous !== undefined && (bid ? previous <= price : previous >= price)) throw new DataError("invalid_level_order");
      previous = price;
      return { price, size };
    });
  }

  // Keep observed quantities in source units at the same fixed precision as prices.
  function observedLevels(rows, bid) {
    try {
      return validateLevels(rows, bid, 1n, priceValue);
    } catch (error) {
      if (!(error instanceof DataError)) throw error;
      return [];
    }
  }

  function isTwoSided(book) {
    return Boolean(book?.bid.length && book.ask.length && book.bid[0].price < book.ask[0].price);
  }

  function bookFrom(payload) {
    if (payload.snapshot_status !== "FULL") throw new DataError("snapshot_incomplete");
    if (payload.unit_verified !== true || payload.volume_unit !== "SHARES"
        || !["VND", "THOUSAND_VND"].includes(payload.price_unit)) throw new DataError("unverified_units");
    const multiplier = payload.price_unit === "THOUSAND_VND" ? 1000n : 1n;
    const bid = validateLevels(payload.bids, true, multiplier);
    const ask = validateLevels(payload.asks, false, multiplier);
    if (!isTwoSided({ bid, ask })) throw new DataError("crossed_or_locked");
    return { bid, ask };
  }

  const ratio = (num, den) => den === 0n ? null : { num, den };
  const money = (value, quantityScale = 1n) => ratio(value, PRICE_SCALE * quantityScale);
  const quantityValue = (value, scale) => scale === 1n ? value : ratio(value, scale);
  const totalShares = levels => levels.reduce((sum, item) => sum + item.size, 0n);
  const totalMoney = levels => levels.reduce((sum, item) => sum + item.size * item.price, 0n);

  function calculate(book, quantityScale = 1n) {
    const bid = book.bid[0].price;
    const ask = book.ask[0].price;
    const bidDepth = totalShares(book.bid);
    const askDepth = totalShares(book.ask);
    return {
      absoluteSpread: money(ask - bid), mid: ratio(ask + bid, 2n * PRICE_SCALE),
      relativeSpread: ratio(2n * (ask - bid), ask + bid),
      spreadBps: ratio(20_000n * (ask - bid), ask + bid),
      bidDepth: quantityValue(bidDepth, quantityScale), askDepth: quantityValue(askDepth, quantityScale),
      bidNotional: money(totalMoney(book.bid), quantityScale), askNotional: money(totalMoney(book.ask), quantityScale),
      bidLevels: book.bid.length, askLevels: book.ask.length,
      obi: ratio(bidDepth - askDepth, bidDepth + askDepth),
    };
  }

  function sweep(book, side, inputQuantity, quantityScale = 1n) {
    if (side !== "BUY" && side !== "SELL") throw new DataError("invalid_side");
    const requested = typeof inputQuantity === "bigint" ? inputQuantity : shares(inputQuantity);
    if (requested < 1n || requested > 1_000_000_000_000n) throw new DataError("invalid_shares");
    const levels = side === "BUY" ? book.ask : book.bid;
    const requestedSize = requested * quantityScale;
    let remaining = requestedSize;
    let value = 0n;
    const fills = [];
    for (const { price, size } of levels) {
      const taken = remaining < size ? remaining : size;
      if (taken === 0n) break;
      value += price * taken;
      remaining -= taken;
      fills.push({ price: money(price), size: quantityValue(taken, quantityScale) });
    }
    const filled = requestedSize - remaining;
    const best = levels[0].price;
    const baseline = best * filled;
    const cost = side === "BUY" ? value - baseline : baseline - value;
    return {
      requested, filled: quantityValue(filled, quantityScale), remaining: quantityValue(remaining, quantityScale),
      coverage: ratio(filled, requestedSize),
      status: remaining ? "INSUFFICIENT_DISPLAYED_DEPTH" : "FILLED",
      vwap: ratio(value, filled * PRICE_SCALE), notional: money(value, quantityScale),
      best: money(best), sweepCost: money(cost, quantityScale), sweepCostBps: ratio(cost * 10_000n, baseline),
      sizeToDepth: ratio(requestedSize, totalShares(levels)), fills,
    };
  }

  function capacityAtCost(book, side, budgetBps, quantityScale = 1n) {
    if (side !== "BUY" && side !== "SELL") throw new DataError("invalid_side");
    const levels = side === "BUY" ? book.ask : book.bid;
    const best = levels[0].price;
    const budgetPerUnit = best * budgetBps.num;
    const costScale = 10_000n * budgetBps.den;
    let accepted = 0n;
    let headroom = 0n;
    for (const { price, size } of levels) {
      const priceGap = side === "BUY" ? price - best : best - price;
      const extraPerUnit = priceGap * costScale - budgetPerUnit;
      if (extraPerUnit > 0n && extraPerUnit * size > headroom) {
        return (accepted + headroom / extraPerUnit) / quantityScale;
      }
      accepted += size;
      headroom -= extraPerUnit * size;
    }
    return accepted / quantityScale;
  }

  function decimal(value, places = 0) {
    if (value === null || value === undefined) return null;
    const num = typeof value === "bigint" ? value : value.num;
    const den = typeof value === "bigint" ? 1n : value.den;
    const sign = num < 0n ? -1n : 1n;
    const scale = 10n ** BigInt(places);
    const abs = num * sign * scale;
    const scaled = (2n * abs + den) / (2n * den);
    const digits = String(scaled).padStart(places + 1, "0");
    const unsigned = places ? digits.slice(0, -places) + "." + digits.slice(-places) : digits;
    return (sign < 0n && scaled > 0n ? "-" : "") + unsigned;
  }

  const percentage = value => value && ratio(value.num * 100n, value.den);
  const asNumber = value => Number(value.num) / Number(value.den);

  function readCapture(input) {
    if (!input || typeof input !== "object" || input.schema_version !== "1" || !ORIGINS.has(input.origin)) {
      throw new DataError("invalid_manifest");
    }
    if (!Array.isArray(input.events) || input.events.length > LIMIT_EVENTS) throw new DataError("invalid_event_count");
    const asOf = timestamp(input.as_of);
    let previous = -Infinity;
    const events = input.events.map(row => {
      if (!row || typeof row.symbol !== "string" || !/^[A-Z0-9]{1,12}$/.test(row.symbol)
          || !EXCHANGES.has(row.exchange) || typeof row.kind !== "string" || !/^[A-Z0-9_]{1,32}$/.test(row.kind)
          || !row.payload || typeof row.payload !== "object" || Array.isArray(row.payload)
          || (row.kind === "NEO_SNAPSHOT" && input.origin !== "LIVE_NEO")
          || (row.event_id != null && (typeof row.event_id !== "string" || !row.event_id || row.event_id.length > 128))) {
        throw new DataError("invalid_event");
      }
      const received = timestamp(row.received_timestamp);
      if (received < previous || received > asOf) throw new DataError("invalid_event_order");
      previous = received;
      const source = row.source_timestamp == null ? null : timestamp(row.source_timestamp);
      const sourceDay = source === null ? null : tradingDay(source);
      const day = tradingDay(received);
      return { symbol: row.symbol, exchange: row.exchange, kind: row.kind, payload: row.payload,
        id: row.event_id ?? null, received, source, sourceDay, day };
    });
    return { origin: input.origin, asOf, events };
  }

  function combine(captures) {
    if (!Array.isArray(captures) || !captures.length) throw new DataError("empty_capture");
    const ordered = captures.map(readCapture).sort((a, b) =>
      (a.events[0]?.received ?? a.asOf) - (b.events[0]?.received ?? b.asOf));
    const origin = ordered[0].origin;
    const groups = new Map();
    let end = -Infinity;
    let count = 0;
    let observed = false;
    for (const [fileNumber, file] of ordered.entries()) {
      if (origin !== file.origin) throw new DataError("mixed_source");
      if (file.events.length && file.events[0].received <= end) throw new DataError("overlapping_files");
      end = Math.max(end, file.asOf);
      count += file.events.length;
      if (count > LIMIT_EVENTS) throw new DataError("too_many_events");
      const exchanges = new Map();
      for (const event of file.events) {
        observed = true;
        const days = groups.get(event.symbol) || new Map();
        groups.set(event.symbol, days);
        const day = days.get(event.day) || { events: [], asOf: event.received };
        days.set(event.day, day);
        day.events.push({ ...event, fileNumber, fileEnd: file.asOf });
        day.asOf = event.received;
        if (!exchanges.has(event.symbol)) exchanges.set(event.symbol, event.exchange);
      }
      // Give the last day of this file its recorded evaluation clock.
      for (const symbol of exchanges.keys()) {
        const day = groups.get(symbol).get(tradingDay(file.asOf));
        if (day) day.asOf = Math.max(day.asOf, file.asOf);
      }
    }
    if (!observed) throw new DataError("empty_capture");
    return { origin, groups, count };
  }

  function identity(event, generation) {
    if (event.id !== null) return JSON.stringify([generation, event.sourceDay, event.id]);
    const p = event.payload;
    return JSON.stringify([generation, event.source, p.snapshot_status, p.price_unit,
      p.unit_verified, p.volume_unit, p.session, p.bids, p.asks]);
  }

  function compileDay(group, maxAge = EXPECTED_AGE) {
    const { events, asOf } = group;
    const frames = [];
    const samples = [];
    const quotesSeen = new Set();
    const watermark = new Map();
    const exchange = events[0]?.exchange;
    let connection = "UNKNOWN";
    let session = "UNKNOWN";
    let sessionDay;
    let sessionStart;
    let active = null;
    let generation = 0;
    let reason = "awaiting_connection";
    let tick = null;
    let observed = 0;
    let rejected = 0;
    let fileNumber = events[0]?.fileNumber;
    let fileEnd = events[0]?.fileEnd;

    function clear(nextReason) {
      active = null;
      tick = null;
      reason = nextReason;
    }

    function sampleUntil(until, inclusive) {
      while (tick !== null && (tick < until || (inclusive && tick === until))) {
        if (!active || tick - active.source > maxAge) {
          tick = null;
          break;
        }
        samples.push({ time: tick, metrics: active.metrics, book: active.book });
        tick += SAMPLE_INTERVAL;
      }
    }

    for (const e of events) {
      if (e.fileNumber !== fileNumber) {
        sampleUntil(fileEnd, true);
        const gapStart = fileEnd + 1;
        fileNumber = e.fileNumber;
        fileEnd = e.fileEnd;
        connection = "UNKNOWN";
        session = "UNKNOWN";
        sessionDay = undefined;
        generation += 1;
        watermark.clear();
        clear("awaiting_connection");
        if (gapStart < e.received) {
          frames.push({ time: gapStart, active, reason, connection, session, observed, rejected });
        }
      } else {
        sampleUntil(e.received, false);
      }
      if (e.kind === "QUOTE" || e.kind === "NEO_SNAPSHOT") observed += 1;
      if (e.exchange !== exchange) {
        rejected += 1;
        clear("exchange_mismatch");
      } else if (e.source === null || e.source > e.received) {
        if (["QUOTE", "NEO_SNAPSHOT", "SESSION", "CONNECTION"].includes(e.kind)) {
          rejected += 1;
          if (e.kind === "SESSION") { session = "UNKNOWN"; sessionDay = undefined; }
          if (e.kind === "CONNECTION") { connection = "UNKNOWN"; session = "UNKNOWN"; sessionDay = undefined; }
          clear(e.source === null ? "source_timestamp_unverified" : "source_timestamp_future");
        }
      } else if (e.source < (watermark.get(e.kind) ?? -Infinity)) {
        rejected += 1;
      } else {
        watermark.set(e.kind, e.source);
        switch (e.kind) {
          case "CONNECTION": {
            const status = e.payload.status;
            if (status === "DISCONNECTED" || status === "RECONNECTED") {
              connection = status === "RECONNECTED" ? "SUBSCRIBING" : status;
              session = "UNKNOWN";
              sessionDay = undefined;
              clear(status === "RECONNECTED" ? "awaiting_resubscription" : "connection_lost");
            } else if (status === "RESUBSCRIBED" || (status === "CONNECTED" && ["UNKNOWN", "CONNECTED"].includes(connection))) {
              if (connection !== "CONNECTED" || status === "RESUBSCRIBED") {
                generation += 1;
                clear("awaiting_snapshot");
              }
              connection = "CONNECTED";
            } else {
              connection = "UNKNOWN";
              session = "UNKNOWN";
              sessionDay = undefined;
              clear("invalid_connection_state");
              rejected += 1;
            }
            break;
          }
          case "SESSION": {
            const next = SESSIONS.has(e.payload.session) ? e.payload.session : "UNKNOWN";
            if (session !== next || sessionDay !== e.sourceDay) {
              sessionStart = e.source;
              clear("awaiting_snapshot");
            }
            session = next;
            sessionDay = e.sourceDay;
            if (session !== "CONTINUOUS") clear("unsupported_session");
            break;
          }
          case "QUOTE": {
            const key = identity(e, generation);
            if (quotesSeen.has(key)) { rejected += 1; break; }
            quotesSeen.add(key);
            try {
              if (connection !== "CONNECTED") throw new DataError("awaiting_resubscription");
              if (session !== "CONTINUOUS" || sessionDay !== e.sourceDay || e.sourceDay !== e.day
                  || (e.payload.session != null && e.payload.session !== "CONTINUOUS")) throw new DataError("unsupported_session");
              if (e.source < sessionStart) throw new DataError("quote_before_session");
              if (e.received - e.source > maxAge) throw new DataError("stale_quote");
              const book = bookFrom(e.payload);
              active = { book, metrics: calculate(book), source: e.source, received: e.received };
              reason = null;
              tick = Math.ceil(e.received / SAMPLE_INTERVAL) * SAMPLE_INTERVAL;
            } catch (error) {
              if (!(error instanceof DataError)) throw error;
              rejected += 1;
              clear(error.message);
            }
            break;
          }
          case "NEO_SNAPSHOT": {
            session = SESSIONS.has(e.payload.session) ? e.payload.session : "UNKNOWN";
            try {
              if (session !== "CONTINUOUS" || e.sourceDay !== e.day) throw new DataError("unsupported_session");
              if (e.received - e.source > maxAge) throw new DataError("stale_neo_response");
              const book = bookFrom(e.payload);
              active = { book, metrics: calculate(book), source: e.source, received: e.received, snapshot: true };
              reason = null;
              tick = null;
            } catch (error) {
              if (!(error instanceof DataError)) throw error;
              rejected += 1;
              clear(error.message);
            }
            break;
          }
          case "TRADE":
          case "OHLCV":
          case "OBSERVATION":
            break;
          default:
            rejected += 1;
            clear("unknown_schema");
        }
      }
      frames.push({ time: e.received, active, reason, connection, session, observed, rejected });
    }
    sampleUntil(asOf, true);
    const points = [...new Set([...frames.map(item => item.time), asOf])];
    return { frames, samples, points, exchange, maxAge, asOf };
  }

  function upperBound(items, cutoff, field = "time") {
    let lo = 0;
    let hi = items.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (items[mid][field] <= cutoff) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  function viewAt(day, cutoff) {
    const idx = upperBound(day.frames, cutoff) - 1;
    if (idx < 0) return { active: null, reason: "awaiting_connection", session: "UNKNOWN", observed: 0, rejected: 0 };
    const view = day.frames[idx];
    if (cutoff > day.asOf) return { ...view, active: null, reason: "outside_capture" };
    if (view.active?.snapshot && cutoff !== view.time) return { ...view, active: null, reason: "outside_capture" };
    if (view.active && cutoff - view.active.source > day.maxAge) return { ...view, active: null, reason: "stale_quote" };
    return view;
  }

  function samplesAt(day, cutoff) {
    return day.samples.slice(0, upperBound(day.samples, cutoff));
  }

  root.LiquidityGuard = Object.freeze({
    DataError, PRICE_SCALE, SECOND, MINUTE, SAMPLE_INTERVAL, LIMIT_EVENTS, timestamp, toDate, utcText, tradingDay,
    bookFrom, observedLevels, isTwoSided, calculate, sweep, capacityAtCost, decimal, ratio, money, shares, percentage, asNumber,
    readCapture, combine, compileDay, viewAt, samplesAt,
  });
})(typeof globalThis === "undefined" ? window : globalThis);
