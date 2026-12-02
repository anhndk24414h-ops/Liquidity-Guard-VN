"use strict";

const L = globalThis.LiquidityGuard;
const A = globalThis.LiquidityAnalysis;
const $ = id => document.getElementById(id);
const set = (id, value) => { $(id).textContent = value; };
const timeOnly = new Intl.DateTimeFormat("vi-VN", {
  timeZone: "Asia/Ho_Chi_Minh", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});
const clock = value => timeOnly.format(L.toDate(value));
const dayText = day => day.split("-").reverse().join("/");
const markTime = value => `${dayText(L.tradingDay(value))} ${clock(value)}`;
const SERIES_PERIOD = 30 * L.MINUTE;
const BOOK_TABLE_LIMIT = 12;
const QUANTITY_ERROR = "Nhập số nguyên từ 1 đến 1.000.000.000.000. Ví dụ 4000 hoặc 4.000.";
const SESSION_LABEL = {
  CONTINUOUS: "Khớp liên tục", ATO: "Định kỳ mở cửa", ATC: "Định kỳ đóng cửa",
  BREAK: "Nghỉ giữa phiên", CLOSED: "Đã đóng cửa", UNKNOWN: "Phiên chưa xác định",
};
const QUALITY = {
  awaiting_connection: "Chưa có kết nối ghi nhận.",
  awaiting_snapshot: "Đang chờ ảnh chụp sổ lệnh đầy đủ.",
  connection_lost: "Tệp ghi nhận mất kết nối.",
  awaiting_resubscription: "Đang chờ kết nối và đăng ký lại.",
  source_timestamp_unverified: "Giờ sự kiện chưa có xác nhận múi giờ.",
  source_timestamp_future: "Giờ nguồn muộn hơn giờ nhận.",
  snapshot_incomplete: "Bản ghi thiếu snapshot đầy đủ.",
  stale_quote: "Bản ghi sổ lệnh đã quá cũ tại mốc đang xem.",
  stale_neo_response: "Giờ phản hồi của NEO nằm ngoài khoảng thời gian chấp nhận.",
  outside_capture: "Mốc đang xem nằm sau thời điểm kết thúc bản ghi.",
  unsupported_session: "Cần phiên khớp liên tục cùng ngày.",
  quote_before_session: "Giờ nguồn của Quote trước thời điểm bắt đầu đợt khớp liên tục đang xem.",
  unverified_units: "Đơn vị giá hoặc khối lượng chưa xác minh.",
  empty_side: "Thiếu mức giá ở một phía sổ lệnh.",
  invalid_level_order: "Thứ tự các mức giá không hợp lệ.",
  crossed_or_locked: "Best Bid cao hơn hoặc bằng Best Ask.",
  exchange_mismatch: "Mã cổ phiếu có sàn không nhất quán.",
};
const QUERY_BOARDS = new Set(["HOSE", "HNX", "UPCOM"]);
const SYMBOL_PATTERN = /^[A-Z0-9]{1,12}$/;
const boardLabel = board => board === "UPCOM" ? "UPCoM" : board;
const MARKET_ERRORS = {
  NEO_AUTH_OR_ACCESS: "NEO từ chối quyền truy cập. Kiểm tra access token và IP đã đăng ký với VPBankS.",
  NEO_RATE_LIMITED: "NEO đang giới hạn yêu cầu. Hãy thử lại sau.",
  NEO_REQUEST_FAILED: "Không lấy được dữ liệu thị trường từ NEO.",
  NEO_TIMEOUT: "NEO phản hồi quá chậm.",
  NEO_INVALID_RESPONSE: "Phản hồi NEO chưa có cấu trúc sổ lệnh đã hỗ trợ.",
  NEO_NO_QUOTE: "NEO chưa trả đủ mức giá mua/bán cho mã và ngày này.",
  NEO_VERIFICATION_PROFILE: "Hồ sơ xác minh dữ liệu NEO chưa hợp lệ.",
  SSI_BACKEND_UNAVAILABLE: "Web chưa kết nối được tới backend tra cứu. Nếu chạy trên máy, hãy mở đúng địa chỉ mà backend in ra.",
  SSI_BLOCKED_BY_API: "Backend chưa có cấu hình Market Data. Kiểm tra tệp collector/.env hoặc biến môi trường của máy chủ.",
  SSI_AUTH_REJECTED: "SSI từ chối xác thực. Kiểm tra khóa và cấu hình Market Data.",
  SSI_ACCESS_DENIED: "Tài khoản SSI chưa có quyền truy cập dữ liệu được yêu cầu.",
  SSI_SUBSCRIPTION_REJECTED: "SSI từ chối đăng ký luồng Quote cho mã này.",
  SSI_RATE_LIMITED: "SSI đang giới hạn yêu cầu. Hãy thử lại sau.",
  SSI_CAPTURE_BUSY: "Backend đang lấy Quote cho yêu cầu khác. Hãy thử lại sau.",
  SSI_CAPTURE_COOLDOWN: "Backend vừa gọi SSI. Hãy thử lại sau ít giây.",
  SSI_NO_QUOTE: "Đã gọi SSI nhưng chưa nhận được Quote của mã này trong thời gian chờ. Hãy thử lại trong giờ giao dịch.",
  SSI_CAPTURE_TIMEOUT: "Backend chờ SSI quá lâu. Hãy thử lại.",
  SSI_CAPTURE_FAILED: "Backend gặp lỗi khi kết nối hoặc nhận Quote từ SSI.",
  SSI_CONNECTION_INTERRUPTED: "Kết nối đến SSI bị ngắt dù đã thử lại. Hãy kiểm tra kết nối mạng và thử lại.",
  SSI_SAVE_FAILED: "Đã nhận dữ liệu nhưng backend gặp lỗi khi ghi vào kho.",
  SSI_CACHE_ERROR: "Backend gặp lỗi khi đọc bản ghi Quote đã lưu.",
  INVALID_VERIFICATION_PROFILE: "Cấu hình xác minh đơn vị và thời gian SSI chưa hợp lệ.",
};
const apiMeta = document.querySelector('meta[name="liquidityguard-local-api"]');
const hasCaptureBackend = apiMeta?.content === "ssi";
const quoteKind = origin => origin === "LIVE_NEO" ? "NEO_SNAPSHOT" : "QUOTE";
const providerName = origin => origin === "LIVE_NEO" ? "NEO" : "SSI";

let dataset;
let model;
let view;
let asOf;
let observedBook;
let observedQuote;
let metric = "spread";
let side = "BUY";
let replayTimer;
let activeLookup;
let catalog = [];
let catalogLoading = true;
let chosenSymbol = "";
let result = null;
let chartCache = null;
let screen;
let comparisonPeer;
let recentLookups = [];
let lastValidIndex = -1;

function showScreen(focusHeading = false) {
  const hash = window.location.hash;
  let next = "overview";
  if (!hash || hash === "#gioi-thieu") next = "welcome";
  else if (["#phan-tich-quy-mo", "#uoc-tinh-chi-phi", "#mo-phong", "#simulate"].includes(hash)) next = "simulation";
  if (hash === "#quality") $("quality").open = true;
  if (next === screen) return;

  if (screen) stopPlayback();
  screen = next;
  const welcome = screen === "welcome";
  $("welcome-view").hidden = !welcome;
  $("workspace-header").hidden = welcome;
  $("main").hidden = welcome;
  globalThis.LiquidityWelcome.setVisible(welcome);
  if (welcome) {
    document.title = "LiquidityGuard VN";
    if (focusHeading) {
      $("welcome-title").focus({ preventScroll: true });
      $("welcome-view").scrollIntoView?.({ block: "start" });
    }
    return;
  }
  const overview = screen === "overview";
  updateWorkspace();
  for (const link of document.querySelectorAll("[data-view]")) {
    if (link.dataset.view === screen) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }

  const title = overview ? "Tổng quan thanh khoản" : "Phân tích quy mô lệnh";
  const heading = $("main-title");
  heading.textContent = title;
  document.title = `${title} | LiquidityGuard VN`;
  if (focusHeading && hash !== "#quality") {
    heading.focus({ preventScroll: true });
    heading.scrollIntoView?.({ block: "start" });
  }
  if (overview && model) {
    paintChart(L.samplesAt(model, asOf));
    paintDepth();
  }
}

function updateWorkspace() {
  const loaded = Boolean(dataset);
  const overview = screen === "overview";
  $("empty-workspace").hidden = loaded || !$("ohlcv-panel").hidden;
  $("market-context").hidden = !loaded;
  $("quality").hidden = !loaded;
  $("overview-view").hidden = !loaded || !overview;
  $("simulation-view").hidden = !loaded || overview;
  $("simulation-shortcut").hidden = !loaded || !overview;
  $("view-guide").hidden = !loaded || !overview;
}

function localeNumber(value, decimals = 0) {
  const text = L.decimal(value, decimals);
  if (text === null) return "—";
  const [head, tail] = text.split(".");
  return head.replace(/\B(?=(\d{3})+(?!\d))/g, ".") + (tail === undefined ? "" : "," + tail);
}

function orderQuantity(input) {
  const text = input.trim();
  if (text.length > 17 || !/^(?:\d+|\d{1,3}(?:\.\d{3})+)$/.test(text)) {
    throw new L.DataError("invalid_shares");
  }
  const quantity = L.shares(text.replaceAll(".", ""));
  if (quantity < 1n) throw new L.DataError("invalid_shares");
  return quantity;
}

function replaceOptions(select, choices, preferred) {
  select.replaceChildren(...choices.map(([value, label]) => new Option(label, value)));
  if (choices.some(([value]) => value === preferred)) select.value = preferred;
}

function metricNumber(id, value, units = "", precision = 0) {
  const element = $(id);
  element.replaceChildren(document.createTextNode(localeNumber(value, precision)));
  if (value != null && units) {
    const suffix = document.createElement("span");
    suffix.className = "unit";
    suffix.textContent = units;
    element.append(suffix);
  }
}

function setError(id, text) {
  const element = $(id);
  element.textContent = text || "";
  element.hidden = !text;
}

function cancelLookup() {
  if (!activeLookup) return;
  activeLookup.abort();
  activeLookup = undefined;
  $("query-submit").disabled = false;
  setError("capture-status", "");
}

function install(captures, selectedSymbol, selectedDay, exchange) {
  const next = L.combine(captures);
  if (selectedDay) {
    const day = next.groups.get(selectedSymbol)?.get(selectedDay);
    if (!day?.events.some(event => event.kind === quoteKind(next.origin) && event.exchange === exchange)) {
      throw new L.DataError("no_saved_quote");
    }
    const previous = recentLookups.find(item => item.origin === next.origin && item.exchange === exchange &&
      (item.symbol !== selectedSymbol || item.date !== selectedDay));
    recentLookups = [{ origin: next.origin, exchange, symbol: selectedSymbol, date: selectedDay, record: day }];
    if (previous) {
      recentLookups.push(previous);
      const incomingDays = next.groups.get(previous.symbol) ?? new Map();
      if (!incomingDays.has(previous.date)) {
        next.groups.set(previous.symbol, new Map(incomingDays).set(previous.date, previous.record));
      }
    }
  } else {
    recentLookups = [];
  }
  stopPlayback();
  $("ohlcv-panel").hidden = true;
  dataset = next;
  comparisonPeer = undefined;
  const symbols = [...dataset.groups.keys()].sort();
  const preferred = selectedSymbol ?? symbols[0];
  replaceOptions($("symbol"), symbols.map(item => [item, item]), preferred);
  const isNeo = dataset.origin === "LIVE_NEO";
  set("mode-text", isNeo ? "Bản chụp NEO" : "Bản ghi SSI · Phát lại");
  set("source-description", isNeo ? "Bản chụp NEO cung cấp tối đa ba mức giá mỗi phía tại thời điểm phản hồi."
    : "Bản ghi từ SSI FastConnect.");
  setError("import-error", "");
  setError("capture-status", "");
  updateWorkspace();
  setDays(selectedDay);
}

function sourceBookFor(payload) {
  return { bid: L.observedLevels(payload.bids, true), ask: L.observedLevels(payload.asks, false) };
}

function observationAt(event, instant) {
  const receiveAge = dataset.origin === "LIVE_NEO" ? 0 : model.maxAge;
  return event.received <= instant && instant - event.received <= receiveAge &&
    (event.source === null || (event.source <= event.received && event.sourceDay === event.day &&
      instant - event.source <= model.maxAge));
}

function setDays(preferred) {
  if (!dataset) return;
  const days = [...dataset.groups.get($("symbol").value).keys()].sort().reverse();
  replaceOptions($("day"), days.map(day => [day, dayText(day)]), preferred);
  set("file-days", String(days.length));
  setDay();
}

function setDay() {
  if (!dataset) return;
  stopPlayback();
  const ticker = $("symbol").value;
  const group = dataset.groups.get(ticker).get($("day").value);
  model = L.compileDay(group);
  set("ticker", ticker);
  set("exchange", model.exchange);
  const slider = $("timeline");
  slider.max = String(model.points.length - 1);
  slider.value = slider.max;
  const mostRecent = model.frames.findLast(frame => frame.active && L.viewAt(model, frame.time).active);
  lastValidIndex = mostRecent ? model.points.indexOf(mostRecent.time) : -1;
  if (lastValidIndex < 0) {
    const kind = quoteKind(dataset.origin);
    const latest = group.events.findLast(row => row.kind === kind);
    if (latest && (!observationAt(latest, model.asOf) || !L.isTwoSided(sourceBookFor(latest.payload)))) {
      const usable = group.events.findLast(row => row.kind === kind && observationAt(row, row.received) &&
        L.isTwoSided(sourceBookFor(row.payload)));
      if (usable) slider.value = String(model.points.indexOf(usable.received));
    }
  }
  $("play").disabled = model.points.length < 2;
  slider.disabled = model.points.length < 2;
  const [start, end] = A.initialWindow(model, $("day").value);
  $("comparison-from").value = start;
  $("comparison-to").value = end;
  syncComparison();
  render();
}

function decimalPrecision(amount, minimum = 0) {
  const fractional = L.decimal(amount, 6).split(".")[1].replace(/0+$/, "").length;
  return Math.max(minimum, fractional);
}

function moneyText(amount, minimum = 0) {
  return localeNumber(amount, decimalPrecision(amount, minimum));
}

function quantityText(quantity) {
  return typeof quantity === "bigint" ? localeNumber(quantity) : moneyText(quantity);
}

function levelRows(body, levels, peak, isAsk) {
  const fragment = document.createDocumentFragment();
  for (const level of levels.slice(0, BOOK_TABLE_LIMIT)) {
    const tr = document.createElement("tr");
    tr.className = isAsk ? "level ask-level" : "level";
    tr.style.setProperty("--depth", (Number(level.size) / Number(peak) * 100).toFixed(1) + "%");
    tr.insertCell().textContent = moneyText(L.money(level.price));
    tr.insertCell().textContent = localeNumber(level.size);
    fragment.append(tr);
  }
  body.replaceChildren(fragment);
}

function render() {
  if (!model) return;
  asOf = model.points[Number($("timeline").value)];
  view = L.viewAt(model, asOf);
  const active = view.active;
  const valid = Boolean(active);
  const neo = dataset.origin === "LIVE_NEO";
  observedQuote = !active
    ? dataset.groups.get($("symbol").value).get($("day").value).events.findLast(event =>
      event.kind === quoteKind(dataset.origin) && observationAt(event, asOf))
    : null;
  const raw = observedQuote?.payload;
  const rawBook = [raw?.bids, raw?.asks].every(levels => Array.isArray(levels) && levels.length > 0 &&
    levels.every(level => Array.isArray(level) && level.length === 2 &&
      level.every(value => (typeof value === "string" || Number.isSafeInteger(value)) &&
        /^(?:\d{1,18}(?:\.\d{1,6})?|ATO|ATC)$/.test(value))));
  observedBook = raw ? sourceBookFor(raw) : null;
  const analysis = analysisAtMark();
  const metrics = active?.metrics ?? (analysis ? L.calculate(analysis.book, analysis.scale) : null);
  const priceUnit = valid ? "VND" : "đv. giá nguồn";
  set("as-of", clock(asOf));
  $("timeline").setAttribute("aria-valuetext", markTime(asOf));
  set("session", SESSION_LABEL[view.session] || SESSION_LABEL.UNKNOWN);
  set("quote-state", valid ? "Sổ lệnh hợp lệ" : rawBook ? "Sổ lệnh quan sát" : "Chưa có sổ lệnh hợp lệ");
  $("quote-state").classList.toggle("invalid", !valid);
  $("quote-recovery").hidden = valid;
  $("last-valid-quote").hidden = valid || lastValidIndex < 0;
  setError("quote-warning", valid ? "" : QUALITY[view.reason] || "Sổ lệnh không đạt kiểm tra chất lượng.");
  metricNumber("spread", metrics?.absoluteSpread, priceUnit, metrics ? decimalPrecision(metrics.absoluteSpread, 2) : 0);
  set("spread-detail", metrics ? `${localeNumber(metrics.spreadBps, 4)} bps · so với giá giữa`
    : rawBook ? "Chờ xác minh bản ghi để tính spread" : "Cần giá mua và giá bán tốt nhất");
  for (const side of ["bid", "ask"]) {
    const best = analysis?.book[side][0].price;
    set(`best-${side}-quote`, best ? `${moneyText(L.money(best))} ${priceUnit}` : "—");
  }
  for (const side of ["bid", "ask"]) {
    const levels = observedBook?.[side];
    const total = levels?.length ? L.ratio(levels.reduce((sum, level) => sum + level.size, 0n), L.PRICE_SCALE) : null;
    metricNumber(`${side}-depth`, metrics?.[`${side}Depth`] ?? total, valid ? "CP" : "", total ? decimalPrecision(total) : 0);
    set(`${side}-detail`, valid ? `${metrics[`${side}Levels`]} mức · ${localeNumber(metrics[`${side}Notional`])} VND`
      : total ? `${levels.length} mức quan sát · theo đơn vị nguồn` : "—");
  }
  metricNumber("obi", metrics?.obi, "", 4);
  let imbalanceNote = "Cần mức mua và bán hợp lệ";
  if (metrics) {
    const imbalance = metrics.obi.num;
    imbalanceNote = imbalance === 0n ? "Hai bên cân bằng" : `Độ sâu ${imbalance > 0n ? "mua" : "bán"} lớn hơn`;
  }
  set("obi-detail", imbalanceNote);
  set("mid", metrics ? `Giá giữa ${moneyText(metrics.mid, 2)}` : "Giá giữa —");
  const wireTime = neo ? raw?.response_time : raw?.source_fields?.t;
  set("source-time-label", neo ? "Giờ phản hồi NEO" : rawBook && !wireTime ? "Giờ backend nhận" : "Thời gian nguồn");
  set("source-time", active ? markTime(active.source) : wireTime || (rawBook ? markTime(observedQuote.received) : "—"));
  for (const side of ["bid", "ask"]) {
    set(`${side}-price-heading`, rawBook ? "Giá theo nguồn" : "Giá VND");
    set(`${side}-volume-heading`, rawBook ? "Khối lượng theo nguồn" : "Khối lượng CP");
  }
  $("book-tables").hidden = !valid && !rawBook;
  $("book-empty").hidden = valid || rawBook;
  const shortened = valid && Math.max(metrics.bidLevels, metrics.askLevels) > BOOK_TABLE_LIMIT;
  $("book-limit").hidden = !shortened && !neo && !rawBook;
  if (shortened) {
    const counts = [metrics.bidLevels, metrics.askLevels].map(n => `${Math.min(n, BOOK_TABLE_LIMIT)}/${n}`);
    set("book-limit", `Hiển thị ${counts[0]} mức mua và ${counts[1]} mức bán. Phân tích dùng toàn bộ mức trong bản ghi.`);
  }
  if (neo) set("book-limit", "NEO cung cấp tối đa 3 mức giá mỗi bên. Giờ phản hồi là mốc quan sát bản chụp.");
  if (!neo && rawBook) set("book-limit", "Quote SSI đã nhận. Các chỉ số tại mốc quan sát dùng đơn vị nguồn.");
  if (active) {
    const peak = [...active.book.bid, ...active.book.ask].reduce((best, level) => level.size > best ? level.size : best, 1n);
    levelRows($("bids"), active.book.bid, peak, false);
    levelRows($("asks"), active.book.ask, peak, true);
  } else if (rawBook) {
    $("bids").replaceChildren(...raw.bids.slice(0, BOOK_TABLE_LIMIT).map(level => tableRow(level)));
    $("asks").replaceChildren(...raw.asks.slice(0, BOOK_TABLE_LIMIT).map(level => tableRow(level)));
  }
  const samples = L.samplesAt(model, asOf);
  set("points-count", localeNumber(BigInt(samples.length)));
  set("quotes-count", localeNumber(BigInt(view.observed)));
  set("rejected-count", localeNumber(BigInt(view.rejected)));
  paintChart(samples);
  paintDepth();
  renderSimulation();
}

function observedTrend(start) {
  const group = dataset.groups.get($("symbol").value).get($("day").value);
  const kind = quoteKind(dataset.origin);
  const rows = [];
  let includedBucket;
  for (let index = group.events.findLastIndex(event => event.received <= asOf); index >= 0; index--) {
    const event = group.events[index];
    if (event.received < start) break;
    const bucket = Math.floor(event.received / L.SAMPLE_INTERVAL);
    if (event.kind !== kind || bucket === includedBucket || !observationAt(event, event.received)) continue;
    const book = sourceBookFor(event.payload);
    if (!L.isTwoSided(book)) continue;
    rows.push({ time: event.received, metrics: L.calculate(book, L.PRICE_SCALE) });
    includedBucket = bucket;
  }
  return rows.reverse();
}

function paintChart(samples) {
  if (screen !== "overview") return;
  $("chart-tooltip").hidden = true;
  const start = asOf - SERIES_PERIOD;
  const verified = samples.filter(row => row.time >= start);
  const shown = verified.length ? verified : observedTrend(start);
  set("trend-description", !verified.length && shown.length
    ? "Quote quan sát · Giờ backend nhận · Độ sâu theo đơn vị nguồn"
    : "Mỗi 5 giây · Tối đa 30 phút");
  $("chart-empty").hidden = shown.length > 0;
  const element = $("chart");
  const width = element.clientWidth;
  const height = element.clientHeight;
  chartCache = null;
  if (!width || !height) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  element.width = Math.round(width * dpr);
  element.height = Math.round(height * dpr);
  const ctx = element.getContext("2d");
  if (!ctx || !shown.length) return;
  ctx.scale(dpr, dpr);
  const numeric = value => typeof value === "bigint" ? Number(value) : L.asNumber(value);
  const lines = metric === "depth"
    ? [{ color:"#087761", label:"Bid", read: m => numeric(m.bidDepth) },
       { color:"#a24a26", label:"Ask", read: m => numeric(m.askDepth) }]
    : metric === "obi"
      ? [{ color:"#754c98", label:"OBI", read: m => L.asNumber(m.obi) }]
      : [{ color:"#087761", label:"bps", read: m => L.asNumber(m.spreadBps) }];
  const values = shown.flatMap(row => lines.map(line => line.read(row.metrics)));
  const span = Math.max(Math.max(...values) - Math.min(...values), metric === "obi" ? .05 : 1);
  const low = Math.min(...values) - span * .20;
  const high = Math.max(...values) + span * .20;
  const x0 = 57, x1 = Math.max(70, width - 10), y0 = 18, y1 = height - 23;
  const first = Math.min(shown[0].time, asOf - 30 * L.SECOND);
  const x = time => x0 + (time - first) * (x1 - x0) / (asOf - first);
  const y = value => y1 - (value - low) * (y1 - y0) / (high - low);
  ctx.font = "11px system-ui";
  ctx.fillStyle = "#496564";
  ctx.strokeStyle = "#d4e1de";
  ctx.lineWidth = 1;
  for (let i = 0; i <= 3; i++) {
    const yPos = y0 + (y1 - y0) * i / 3;
    const mark = high - (high - low) * i / 3;
    ctx.beginPath();
    ctx.moveTo(x0, yPos);
    ctx.lineTo(x1, yPos);
    ctx.stroke();
    ctx.textAlign = "right";
    ctx.fillText(mark.toLocaleString("vi-VN", {maximumFractionDigits: metric === "depth" && verified.length ? 0 : 2}), x0 - 8, yPos + 4);
  }
  ctx.textAlign = "left";
  ctx.fillText(clock(first), x0, height - 4);
  ctx.textAlign = "right";
  ctx.fillText(clock(asOf), x1, height - 4);
  for (const line of lines) {
    const grouped = [];
    let current = [];
    for (const row of shown) {
      if (current.length && row.time - current.at(-1).time > 5 * L.SECOND) {
        grouped.push(current);
        current = [];
      }
      current.push(row);
    }
    if (current.length) grouped.push(current);
    ctx.strokeStyle = line.color;
    ctx.fillStyle = line.color;
    ctx.lineWidth = 2;
    for (const group of grouped) {
      ctx.beginPath();
      group.forEach((row, i) => {
        const coords = [x(row.time), y(line.read(row.metrics))];
        if (i === 0) ctx.moveTo(...coords);
        else ctx.lineTo(...coords);
      });
      ctx.stroke();
      const last = group.at(-1);
      ctx.beginPath();
      ctx.arc(x(last.time), y(line.read(last.metrics)), 3.2, 0, Math.PI * 2);
      ctx.fill();
    }
    if (lines.length > 1) {
      ctx.textAlign = "left";
      ctx.fillText(line.label, x0 + (line.label === "Bid" ? 3 : 37), 11);
    }
  }
  chartCache = { samples: shown, lines, x };
}

const outputs = ["filled","unfilled","coverage","vwap","sweep-cost","sweep-bps","best-price","sim-notional"];
const presetButtons = [...document.querySelectorAll("[data-quantity]")];
const presets = presetButtons.map(button => L.shares(button.dataset.quantity));

function tableRow(values) {
  const row = document.createElement("tr");
  const heading = document.createElement("th");
  heading.scope = "row";
  heading.textContent = values[0];
  row.append(heading);
  for (const value of values.slice(1)) row.insertCell().textContent = value;
  return row;
}

function analysisAtMark() {
  if (view?.active) return { book: view.active.book, scale: 1n };
  return L.isTwoSided(observedBook) ? { book: observedBook, scale: L.PRICE_SCALE } : null;
}

function renderCostBudget(analysis, quantity) {
  const input = $("cost-budget");
  const match = /^(\d{1,5})(?:[,.](\d{1,4}))?$/.exec(input.value.trim());
  const budget = match && L.ratio(BigInt(match[1] + (match[2] ?? "").padEnd(4, "0")), 10_000n);
  const valid = budget && budget.num <= 10_000n * budget.den;
  input.setAttribute("aria-invalid", String(!valid));
  renderLiquidityConclusion(analysis, valid ? budget : null, result);
  if (!valid || !analysis) {
    set("budget-capacity", "—");
    set("budget-excess", "—");
    set("budget-summary", !valid ? "Nhập giới hạn từ 0 đến 10.000 bps, tối đa 4 chữ số thập phân."
      : "Cần sổ lệnh tại mốc đang xem để tính khối lượng.");
    return;
  }
  const capacity = L.capacityAtCost(analysis.book, side, budget, analysis.scale);
  const excess = quantity != null && quantity > capacity ? quantity - capacity : 0n;
  const unit = analysis.scale === 1n ? "CP" : "đv. KL nguồn";
  set("budget-capacity", `${localeNumber(capacity)} ${unit}`);
  set("budget-excess", quantity == null ? "—" : `${localeNumber(excess)} ${unit}`);
  const check = quantity == null ? "" : excess > 0n ? " Khối lượng yêu cầu vượt mức này." : " Khối lượng yêu cầu nằm trong mức này.";
  set("budget-summary", `Chi phí quét bình quân so với giá đối ứng tốt nhất, tối đa ${localeNumber(budget, decimalPrecision(budget))} bps.${check}`);
}

function renderLiquidityConclusion(analysis, budget, sweep) {
  const panel = $("risk-conclusion");
  function show(state, title, detail) {
    panel.dataset.risk = state;
    set("risk-result", title);
    set("risk-detail", detail);
  }
  if (!sweep) {
    show("pending", "Chưa đủ dữ liệu để kết luận", analysis
      ? "Nhập khối lượng yêu cầu hợp lệ."
      : "Chọn một mốc có sổ lệnh hợp lệ.");
    return;
  }
  const unit = analysis.scale === 1n ? "CP" : "đv. KL nguồn";
  if (sweep.status === "INSUFFICIENT_DISPLAYED_DEPTH") {
    show("depth", "Thiếu độ sâu",
      `Các mức hiển thị đáp ứng ${localeNumber(L.percentage(sweep.coverage), 2)}%. Còn thiếu ${quantityText(sweep.remaining)} ${unit}.`);
    return;
  }
  if (!budget) {
    show("pending", "Đủ độ sâu · Chờ kiểm tra chi phí", "Nhập giới hạn chi phí quét hợp lệ.");
    return;
  }
  const cost = sweep.sweepCostBps;
  const over = cost.num * budget.den > budget.num * cost.den;
  show(over ? "cost" : "within", over ? "Đủ độ sâu · Vượt giới hạn chi phí" : "Đủ độ sâu trong giới hạn chi phí",
    `Chi phí quét ${localeNumber(cost, 4)} bps. Giới hạn đã chọn ${localeNumber(budget, decimalPrecision(budget))} bps.`);
}

function renderScenarios(analysis) {
  $("scenario-output").hidden = !analysis;
  $("scenario-empty").hidden = Boolean(analysis);
  if (!analysis) {
    $("scenario-rows").replaceChildren();
    return;
  }
  const quantities = [...new Set([...presets, ...(result ? [result.requested] : [])])];
  quantities.sort((a, b) => Number(a - b));
  $("scenario-rows").replaceChildren(...quantities.map(quantity => {
    const run = result?.requested === quantity ? result : L.sweep(analysis.book, side, quantity, analysis.scale);
    const row = tableRow([
      localeNumber(run.requested), quantityText(run.filled), quantityText(run.remaining),
      `${localeNumber(L.percentage(run.coverage), 2)}%`, localeNumber(run.vwap, 2),
      moneyText(run.sweepCost, 2), localeNumber(run.sweepCostBps, 4),
    ]);
    row.classList.toggle("current-scenario", result?.requested === quantity);
    if (run.status === "INSUFFICIENT_DISPLAYED_DEPTH") row.cells[2].classList.add("partial-quantity");
    return row;
  }));
}

function renderSimulation() {
  const analysis = analysisAtMark();
  const source = analysis?.scale === L.PRICE_SCALE;
  const volumeUnit = source ? "đv. KL nguồn" : "CP";
  const priceUnit = source ? "đv. giá nguồn" : "VND";
  const costUnit = source ? "giá × KL nguồn" : "VND";
  for (const element of document.querySelectorAll("[data-volume-unit]")) element.textContent = volumeUnit;
  for (const element of document.querySelectorAll("[data-price-unit]")) element.textContent = priceUnit;
  for (const element of document.querySelectorAll("[data-cost-unit]")) element.textContent = costUnit;
  setError("sim-source-note", source
    ? "Phân tích tĩnh theo các mức quan sát. Nhập khối lượng theo đơn vị nguồn. Giá trị và chi phí dùng tích giá × khối lượng nguồn."
    : "");
  let quantity;
  result = null;
  try {
    quantity = orderQuantity($("quantity").value);
    setError("quantity-error", "");
    $("quantity").removeAttribute("aria-invalid");
  } catch {
    setError("quantity-error", QUANTITY_ERROR);
    $("quantity").setAttribute("aria-invalid", "true");
  }

  if (analysis && quantity) result = L.sweep(analysis.book, side, quantity, analysis.scale);
  renderCostBudget(analysis, quantity);
  renderScenarios(analysis);
  $("export").disabled = !result;
  const status = $("sim-status");
  const progress = $("coverage-track");
  const highlight = $("execution-highlight");
  progress.hidden = !result;
  $("fill-detail").hidden = !result;
  if (!result) {
    highlight.dataset.outcome = "unavailable";
    status.textContent = analysis ? "Cần nhập khối lượng hợp lệ." : "Cần mức mua và bán hợp lệ tại mốc đang xem.";
    outputs.forEach(id => set(id, "—"));
    progress.firstElementChild.style.width = "0%";
    progress.setAttribute("aria-valuenow", "0");
    $("fills").replaceChildren();
    return;
  }
  const partial = result.status === "INSUFFICIENT_DISPLAYED_DEPTH";
  highlight.dataset.outcome = partial ? "partial" : "complete";
  status.textContent = partial ? "Sổ lệnh đáp ứng một phần. Chi phí chỉ tính trên phần được đáp ứng."
    : "Sổ lệnh đáp ứng đủ khối lượng yêu cầu.";
  set("filled", `${quantityText(result.filled)} ${volumeUnit}`);
  set("unfilled", `${quantityText(result.remaining)} ${volumeUnit}`);
  set("coverage", `${localeNumber(L.percentage(result.coverage), 4)}%`);
  set("vwap", `${localeNumber(result.vwap, 2)} ${priceUnit}`);
  set("sweep-cost", `${moneyText(result.sweepCost, 2)} ${costUnit}`);
  set("sweep-bps", `${localeNumber(result.sweepCostBps, 4)} bps`);
  set("best-price", `Giá ${side === "BUY" ? "bán" : "mua"} tốt nhất ${moneyText(result.best, 2)} ${priceUnit}`);
  set("sim-notional", `Giá trị phần khớp ${moneyText(result.notional, 2)} ${costUnit}`);
  const percent = L.decimal(L.percentage(result.coverage), 2);
  progress.firstElementChild.style.width = percent + "%";
  progress.setAttribute("aria-valuenow", percent);
  const table = document.createDocumentFragment();
  for (const fill of result.fills) {
    const row = document.createElement("tr");
    row.insertCell().textContent = moneyText(fill.price);
    row.insertCell().textContent = quantityText(fill.size);
    table.append(row);
  }
  $("fills").replaceChildren(table);
}

function paintDepth() {
  if (screen !== "overview") return;
  const analysis = analysisAtMark();
  const verified = analysis?.scale === 1n;
  const visible = Boolean(analysis);
  $("depth-wrap").hidden = !visible;
  $("depth-empty").hidden = visible;
  set("depth-description", visible && !verified ? "Cộng dồn các mức quan sát. Giá và khối lượng theo đơn vị nguồn."
    : "Khối lượng cộng dồn từ mức giá tốt nhất của mỗi bên.");
  if (!visible) return;

  const bid = A.depthCurve(analysis.book.bid);
  const ask = A.depthCurve(analysis.book.ask);
  const element = $("depth-chart");
  const volumeScale = analysis.scale;
  const volumeLabel = total => moneyText(L.ratio(total, volumeScale));
  const unit = verified ? " CP" : " theo đơn vị nguồn";
  element.setAttribute("aria-label", `Độ sâu tích lũy. Mua ${volumeLabel(bid.at(-1).total)}${unit}. Bán ${volumeLabel(ask.at(-1).total)}${unit}.`);
  const { clientWidth: width, clientHeight: height } = element;
  if (!width || !height) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  element.width = Math.round(width * dpr);
  element.height = Math.round(height * dpr);
  const ctx = element.getContext("2d");
  if (!ctx) return;

  const low = bid.at(-1).price;
  const high = ask.at(-1).price;
  const scale = Number(volumeScale);
  const peak = Math.max(Number(bid.at(-1).total), Number(ask.at(-1).total)) / scale;
  const x0 = Math.min(width * .27, Math.max(68, String(peak).length * 8 + 16));
  const x1 = width - 16, top = 16, base = height - 28;
  const x = price => x0 + Number(price.num - low.num) / Number(high.num - low.num) * (x1 - x0);
  const y = shares => base - Number(shares) / peak * (base - top);
  ctx.scale(dpr, dpr);
  ctx.font = "11px system-ui";
  ctx.fillStyle = "#496564";
  ctx.strokeStyle = "#d4e1de";
  ctx.textAlign = "right";
  for (let step = 0; step <= 3; step += 1) {
    const volume = peak * step / 3;
    const pos = y(volume);
    ctx.beginPath();
    ctx.moveTo(x0, pos);
    ctx.lineTo(x1, pos);
    ctx.stroke();
    ctx.fillText(volume.toLocaleString("vi-VN", { maximumFractionDigits: verified ? 0 : 6 }), x0 - 8, pos + 4);
  }
  ctx.textAlign = "left";
  ctx.fillText(`${moneyText(low)}${verified ? " VND" : ""}`, x0, height - 7);
  ctx.textAlign = "right";
  ctx.fillText(`${moneyText(high)}${verified ? " VND" : ""}`, x1, height - 7);
  for (const [curve, stroke, fill] of [[bid, "#087761", "#1b95772b"], [ask, "#a24a26", "#c4774c31"]]) {
    const first = x(curve[0].price);
    const last = x(curve.at(-1).price);
    const trace = () => {
      ctx.moveTo(first, base);
      let previous = base;
      for (const point of curve) {
        const atPrice = x(point.price);
        ctx.lineTo(atPrice, previous);
        previous = y(Number(point.total) / scale);
        ctx.lineTo(atPrice, previous);
      }
    };
    ctx.beginPath();
    trace();
    ctx.lineTo(last, base);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.beginPath();
    trace();
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 2;
    ctx.stroke();
  }
}

function syncComparison() {
  if (!dataset) return;
  const byDay = $("comparison-mode").value === "day";
  const symbol = $("symbol").value;
  const day = $("day").value;
  const peer = $("comparison-peer");
  const candidates = byDay
    ? [...dataset.groups.get(symbol).keys()].filter(date => date !== day).sort().reverse()
    : [...dataset.groups.keys()].filter(ticker => ticker !== symbol && dataset.groups.get(ticker).has(day)).sort();
  set("comparison-peer-label", byDay ? "Phiên đối chiếu" : "Mã đối chiếu");
  replaceOptions(peer, candidates.map(value => [value, byDay ? dayText(value) : value]), peer.value);
  peer.disabled = candidates.length === 0;
  renderComparison();
}

function renderComparison() {
  if (!model) return;
  const peer = $("comparison-peer").value;
  $("comparison-output").hidden = true;
  setError("comparison-error", "");
  if (!peer) {
    setError("comparison-error", $("comparison-mode").value === "day"
      ? "Mã đang xem cần dữ liệu của một phiên khác để so sánh."
      : "Phiên đang xem cần dữ liệu của một mã khác để so sánh.");
    return;
  }

  const symbol = $("symbol").value;
  const day = $("day").value;
  const byDay = $("comparison-mode").value === "day";
  const peerDay = byDay ? peer : day;
  const peerSymbol = byDay ? symbol : peer;
  const group = dataset.groups.get(peerSymbol).get(peerDay);
  const quantityInput = $("comparison-quantity");
  let comparison;
  try {
    const quantity = orderQuantity(quantityInput.value);
    quantityInput.removeAttribute("aria-invalid");
    if (comparisonPeer?.group !== group) comparisonPeer = { group, model: L.compileDay(group) };
    comparison = A.compareWindow(
      { day, samples: model.samples }, { day: peerDay, samples: comparisonPeer.model.samples },
      $("comparison-from").value, $("comparison-to").value, $("comparison-side").value, quantity,
    );
  } catch (error) {
    if (!(error instanceof L.DataError) || !["invalid_shares", "invalid_window"].includes(error.message)) throw error;
    if (error.message === "invalid_shares") quantityInput.setAttribute("aria-invalid", "true");
    setError("comparison-error", error.message === "invalid_shares"
      ? QUANTITY_ERROR
      : "Chọn giờ bắt đầu trước giờ kết thúc.");
    return;
  }

  const { coverage, expected, shared, minuteCount, fullyCovered, summaries } = comparison;
  const names = [`${symbol} · ${dayText(day)}`, `${peerSymbol} · ${dayText(peerDay)}`];
  $("comparison-coverage").replaceChildren(...coverage.map(({ valid, first, last }, index) => tableRow([
    names[index], `${valid.toLocaleString("vi-VN")} / ${expected.toLocaleString("vi-VN")}`,
    `${localeNumber(L.ratio(BigInt(valid) * 100n, BigInt(expected)), 1)}%`,
    first === null ? "—" : `${clock(first)} – ${clock(last)}`,
  ])));
  set("comparison-matched", shared === 0 ? "Không có mốc hợp lệ chung trong khung giờ đã chọn."
    : `${shared.toLocaleString("vi-VN")} mốc chung trên ${minuteCount} phút · ${fullyCovered.toLocaleString("vi-VN")} mốc cả hai khớp đủ`);
  setError("comparison-cost-note", shared > 0 && fullyCovered === 0
    ? "Chưa có mốc cả hai khớp đủ để so sánh chi phí. Bạn có thể thử giảm khối lượng." : "");
  $("comparison-metrics").hidden = shared === 0;
  set("comparison-first", names[0]);
  set("comparison-second", names[1]);
  const fields = [
    ["Spread (bps)", "spread", 4], ["Độ sâu mua (CP)", "bidDepth", 2], ["Độ sâu bán (CP)", "askDepth", 2],
    ["OBI", "obi", 4], ["Tỷ lệ khớp (%)", "fill", 2], ["Chi phí khi khớp đủ (bps)", "cost", 4],
  ];
  $("comparison-values").replaceChildren(...fields.map(([label, metric, decimals]) => tableRow([
    label, ...summaries.map(row => localeNumber(metric === "fill" ? L.percentage(row[metric]) : row[metric], decimals)),
  ])));
  $("comparison-output").hidden = false;
}

function stopPlayback() {
  clearInterval(replayTimer);
  replayTimer = undefined;
  $("play").setAttribute("aria-pressed", "false");
  set("play", "Phát");
}

$("play").addEventListener("click", () => {
  if (!model) return;
  if (replayTimer) { stopPlayback(); return; }
  const slider = $("timeline");
  if (slider.value === slider.max) { slider.value = "0"; render(); }
  set("play", "Dừng");
  $("play").setAttribute("aria-pressed", "true");
  replayTimer = setInterval(() => {
    if (slider.value === slider.max) { stopPlayback(); return; }
    slider.value = String(Number(slider.value) + 1);
    render();
  }, 340);
});
$("timeline").addEventListener("input", () => { stopPlayback(); render(); });
$("last-valid-quote").addEventListener("click", () => {
  if (lastValidIndex < 0) return;
  stopPlayback();
  const slider = $("timeline");
  slider.value = String(lastValidIndex);
  slider.focus({ preventScroll: true });
  render();
});
$("symbol").addEventListener("change", () => {
  cancelLookup();
  setDays($("day").value);
});
$("day").addEventListener("change", () => {
  cancelLookup();
  setDay();
});
$("comparison-mode").addEventListener("change", syncComparison);
for (const id of ["comparison-peer", "comparison-from", "comparison-to", "comparison-side"]) {
  $(id).addEventListener("change", renderComparison);
}
$("comparison-quantity").addEventListener("input", renderComparison);
$("comparison-form").addEventListener("submit", event => {
  event.preventDefault();
  renderComparison();
});

function searchKey(text) {
  return text.normalize("NFD").replace(/\p{Mark}/gu, "").replace(/đ/gi, "d").toUpperCase();
}

function renderCatalog() {
  const exchange = $("query-board").value;
  const input = $("query-symbol");
  const typed = input.value.trim();
  const term = typed === chosenSymbol ? "" : searchKey(typed);
  const available = catalog.filter(row => row.exchange === exchange);
  const matching = available.filter(row => searchKey(row.symbol + " " + row.name).includes(term));
  const list = $("query-symbol-list");
  input.removeAttribute("aria-activedescendant");
  if (!list.hidden) {
    const choices = matching.map(row => {
      const option = document.createElement("li");
      option.id = `query-option-${row.symbol}`;
      option.dataset.symbol = row.symbol;
      option.setAttribute("role", "option");
      option.setAttribute("aria-selected", "false");
      const code = document.createElement("strong");
      code.textContent = row.symbol;
      option.append(code);
      if (row.name) {
        const name = document.createElement("span");
        name.textContent = row.name;
        option.append(name);
      }
      return option;
    });
    if (!choices.length) {
      const empty = document.createElement("li");
      empty.setAttribute("role", "presentation");
      empty.textContent = available.length ? "Không có mã phù hợp." : "Danh sách mã chưa có dữ liệu.";
      choices.push(empty);
    }
    list.replaceChildren(...choices);
    list.scrollTop = 0;
  }
  const board = boardLabel(exchange);
  let status = `Chưa tải được danh sách ${board}. Có thể nhập mã trực tiếp.`;
  if (catalogLoading) status = "Đang tải danh sách mã…";
  else if (available.length) status = term
    ? `${matching.length.toLocaleString("vi-VN")} / ${available.length.toLocaleString("vi-VN")} mã trên ${board}`
    : `${available.length.toLocaleString("vi-VN")} mã cổ phiếu trên ${board}`;
  set("catalog-status", status);
}

function showSymbolList(open) {
  const list = $("query-symbol-list");
  const input = $("query-symbol");
  const toggle = $("query-symbol-toggle");
  list.hidden = !open;
  input.setAttribute("aria-expanded", String(open));
  toggle.setAttribute("aria-expanded", String(open));
  toggle.setAttribute("aria-label", open ? "Đóng danh sách mã" : "Mở danh sách mã");
  if (open) renderCatalog();
  else input.removeAttribute("aria-activedescendant");
}

function chooseSymbol(option) {
  cancelLookup();
  setError("import-error", "");
  chosenSymbol = option.dataset.symbol;
  const input = $("query-symbol");
  input.value = chosenSymbol;
  input.removeAttribute("aria-invalid");
  input.focus();
  showSymbolList(false);
  renderCatalog();
}

function handleSymbolKeys(event) {
  const list = $("query-symbol-list");
  const options = [...list.querySelectorAll('[role="option"]')];
  const current = options.findIndex(option => option.id === event.target.getAttribute("aria-activedescendant"));
  if (event.key === "Escape" && !list.hidden) {
    event.preventDefault();
    showSymbolList(false);
  } else if (event.key === "Enter" && !list.hidden && (current >= 0 || options.length === 1)) {
    event.preventDefault();
    chooseSymbol(options[current >= 0 ? current : 0]);
  } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    if (list.hidden) showSymbolList(true);
    const choices = [...list.querySelectorAll('[role="option"]')];
    if (!choices.length) return;
    const next = event.key === "ArrowDown" ? Math.min(current + 1, choices.length - 1)
      : current < 0 ? choices.length - 1 : Math.max(current - 1, 0);
    choices[current]?.setAttribute("aria-selected", "false");
    choices[next].setAttribute("aria-selected", "true");
    event.target.setAttribute("aria-activedescendant", choices[next].id);
    choices[next].scrollIntoView?.({ block: "nearest" });
  }
}

function queryDateISO(text) {
  const parts = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text.trim()) ?? /^(\d{2})(\d{2})(\d{4})$/.exec(text.trim());
  if (!parts) return null;
  const [, day, month, year] = parts;
  const iso = `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
  try { L.timestamp(`${iso}T00:00:00+07:00`); }
  catch { return null; }
  return iso;
}

function setQueryDay(iso) {
  $("query-calendar").value = iso;
  $("query-day").value = dayText(iso);
  $("query-day").removeAttribute("aria-invalid");
}

async function loadCatalog() {
  try {
    const response = await fetch("/market-data/catalog.json", { cache: "no-store", signal: AbortSignal.timeout(8_000) });
    if (!response.ok) throw new Error("catalog_unavailable");
    const data = await response.json();
    if (data.origin !== "SSI" || !Array.isArray(data.instruments)) throw new Error("invalid_catalog");
    catalog = data.instruments.filter(row => row && typeof row.symbol === "string" && SYMBOL_PATTERN.test(row.symbol)
      && QUERY_BOARDS.has(row.exchange) && typeof row.name === "string")
      .sort((a, b) => a.symbol.localeCompare(b.symbol, "vi"));
  } catch {
    catalog = [];
  }
  catalogLoading = false;
  $("query-submit").disabled = false;
  renderCatalog();
}

function installQuotes(captures, symbol, day, exchange, origin) {
  if (!Array.isArray(captures) || !captures.length ||
      !["LIVE_NEO", "LIVE_SSI"].includes(origin) ||
      captures.some(file => file?.origin !== origin || !Array.isArray(file.events) ||
        file.events.some(row => row?.symbol !== symbol || row?.exchange !== exchange))) {
    throw new L.DataError("invalid_saved_quote");
  }
  install(captures, symbol, day, exchange);
}

async function readSavedQuotes(exchange, symbol, day, signal, origin) {
  const prefix = origin === "LIVE_NEO" ? "NEO/" : "";
  const response = await fetch(`/market-data/${prefix}${exchange}/${symbol}.json?day=${day}`, { cache: "no-store", signal });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error("request_failed");
  if (response.headers?.get("content-type")?.toLowerCase().includes("text/html")) {
    if ((await response.text()).includes('id="market-query"')) return null;
    throw new L.DataError("invalid_saved_quote");
  }
  return response.json();
}

async function requestQuote(exchange, symbol, day, signal) {
  const response = await fetch("/api/market/capture", {
    method: "POST", cache: "no-store", signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ exchange, symbol, day }),
  });
  if (!response.headers?.get("content-type")?.includes("application/json")) {
    throw new L.DataError("SSI_BACKEND_UNAVAILABLE");
  }
  const data = await response.json();
  if (!response.ok) {
    const error = new L.DataError(data.error === "NOT_FOUND" ? "SSI_BACKEND_UNAVAILABLE" : data.error);
    error.neoStatus = data.neo_status;
    throw error;
  }
  return data;
}

function replayStatus(origin, symbol, day, reason) {
  const group = dataset.groups.get(symbol).get(day);
  const last = group.events.findLast(event => event.kind === quoteKind(origin));
  const detail = Object.hasOwn(MARKET_ERRORS, reason) ? MARKET_ERRORS[reason] : "Nguồn trực tiếp chưa trả sổ lệnh.";
  const note = reason ? detail + " " : "";
  setError("capture-status", `${note}Đang phát lại bản ghi ${providerName(origin)} của ${symbol}, nhận lúc ${markTime(last.received)}.`);
}

async function showPublishedQuote(exchange, symbol, day, controller, reason) {
  const origins = hasCaptureBackend ? ["LIVE_NEO", "LIVE_SSI"] : ["LIVE_SSI"];
  for (const origin of origins) {
    try {
      const saved = await readSavedQuotes(exchange, symbol, day, controller.signal, origin);
      if (activeLookup !== controller) return false;
      if (saved === null) continue;
      installQuotes(saved.captures, symbol, day, exchange, origin);
      replayStatus(origin, symbol, day, reason);
      return true;
    } catch (error) {
      if (!reason && error.message !== "no_saved_quote") throw error;
    }
  }
  return false;
}

function showDailyBar(bar, history, symbol, day, quoteError) {
  const prices = ["open", "high", "low", "close"];
  const valid = row => row?.source === "SSI" && row.symbol === symbol &&
    typeof row.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(row.day) &&
    prices.every(field => Number.isFinite(row[field]) && row[field] > 0) &&
    Number.isSafeInteger(row.volume) && row.volume >= 0;
  if ((bar && (!valid(bar) || bar.day !== day)) || !Array.isArray(history) || history.length > 5 ||
      history.some((row, index) => !valid(row) || row.day >= day || (index > 0 && history[index - 1].day <= row.day)) ||
      (!bar && !history.length)) throw new L.DataError("invalid_daily_bar");
  stopPlayback();
  dataset = model = view = observedBook = observedQuote = null;
  $("ohlcv-panel").hidden = false;
  set("ohlcv-caption", `SSI · ${symbol} · ${dayText(day)} · Đơn vị theo nguồn`);
  const format = (n, decimals = 6) => n.toLocaleString("vi-VN", { maximumFractionDigits: decimals });
  $("ohlcv-selected").hidden = !bar;
  if (bar) {
    for (const field of [...prices, "volume"]) set(`ohlcv-${field}`, format(bar[field]));
  }
  const indicators = A.dailyIndicators(bar, history);
  set("daily-volume-ratio", indicators.volumeRatio ? `${localeNumber(indicators.volumeRatio, 2)} lần` : "—");
  set("daily-range", indicators.tradingRange === null ? "—" : `${format(indicators.tradingRange, 2)}%`);
  const change = indicators.closeChange;
  set("daily-close-change", change === null ? "—" : `${change > 0 ? "+" : ""}${format(change, 2)}%`);
  const reference = indicators.volumeMedian ? `Trung vị khối lượng 5 phiên trước là ${localeNumber(indicators.volumeMedian)} theo đơn vị nguồn.`
    : `Có ${history.length}/5 phiên làm mốc đối chiếu khối lượng.`;
  set("daily-reference", bar ? reference : `SSI chưa có nến ngày đã chọn. ${reference}`);
  $("daily-history").hidden = !history.length;
  $("daily-history-rows").replaceChildren(...history.map(row => tableRow([
    dayText(row.day), format(row.close), format(row.volume),
  ])));
  const reason = Object.hasOwn(MARKET_ERRORS, quoteError) ? MARKET_ERRORS[quoteError]
    : "Kho chưa có sổ lệnh cho mã và ngày đã chọn.";
  setError("capture-status", `Đã lấy dữ liệu giá và khối lượng từ SSI. ${reason}`);
  updateWorkspace();
}

async function lookupQuote(event) {
  event.preventDefault();
  if (catalogLoading) return;
  const exchange = $("query-board").value;
  const input = $("query-symbol");
  const symbol = input.value.trim().toUpperCase();
  const day = queryDateISO($("query-day").value);
  showSymbolList(false);
  setError("import-error", "");
  if (!QUERY_BOARDS.has(exchange) || !SYMBOL_PATTERN.test(symbol)) {
    input.setAttribute("aria-invalid", "true");
    setError("import-error", "Chọn sàn và nhập hoặc chọn mã cổ phiếu.");
    return;
  }
  const available = catalog.filter(row => row.exchange === exchange);
  if (!available.some(row => row.symbol === symbol)) {
    const otherBoard = catalog.find(row => row.symbol === symbol)?.exchange;
    if (otherBoard || available.length) {
      input.setAttribute("aria-invalid", "true");
      setError("import-error", otherBoard
        ? `Mã ${symbol} thuộc danh sách ${boardLabel(otherBoard)}. Hãy chọn sàn ${boardLabel(otherBoard)} để tra cứu.`
        : `Mã ${symbol} chưa có trong danh mục ${boardLabel(exchange)}. Hãy chọn mã từ danh sách.`);
      return;
    }
  }
  input.removeAttribute("aria-invalid");
  if (!day) {
    $("query-day").setAttribute("aria-invalid", "true");
    setError("import-error", "Nhập ngày giao dịch hợp lệ theo định dạng ngày/tháng/năm, ví dụ 02/12/2026.");
    return;
  }
  const today = L.tradingDay(Date.now() * 1000);
  const currentDay = day === today;
  if (day > today) {
    $("query-day").setAttribute("aria-invalid", "true");
    setError("import-error", "Ngày giao dịch đã chọn chưa đến.");
    return;
  }
  setQueryDay(day);
  cancelLookup();
  const controller = new AbortController();
  activeLookup = controller;
  let timer = setTimeout(() => controller.abort(), 12_000);
  $("query-submit").disabled = true;
  setError("capture-status", `Đang tra sổ lệnh ${symbol} ngày ${dayText(day)}…`);
  try {
    if (!currentDay || !hasCaptureBackend) {
      if (await showPublishedQuote(exchange, symbol, day, controller, currentDay ? "SSI_BACKEND_UNAVAILABLE" : "")) return;
    }
    if (activeLookup !== controller) return;
    if (!hasCaptureBackend) throw new L.DataError(day === today ? "SSI_BACKEND_UNAVAILABLE" : "no_saved_quote");
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(), 60_000);
    setError("capture-status", currentDay
      ? `Đang lấy sổ lệnh trực tiếp của ${symbol}…`
      : `Đang tra kho backend cho phiên ${dayText(day)}…`);
    let result;
    try {
      result = await requestQuote(exchange, symbol, day, controller.signal);
    } catch (error) {
      const canReplay = currentDay && activeLookup === controller && !controller.signal.aborted &&
        !["SSI_CAPTURE_BUSY", "SSI_CAPTURE_COOLDOWN"].includes(error.message);
      if (canReplay && await showPublishedQuote(exchange, symbol, day, controller,
        error instanceof TypeError ? "SSI_BACKEND_UNAVAILABLE" : error.message)) return;
      throw error;
    }
    if (activeLookup !== controller) return;
    if (result.ohlcv || result.ohlcv_history?.length) {
      if (currentDay && await showPublishedQuote(exchange, symbol, day, controller, result.quote_error || "SSI_NO_QUOTE")) return;
      if (activeLookup !== controller) return;
      showDailyBar(result.ohlcv, result.ohlcv_history ?? [], symbol, day, result.quote_error);
      return;
    }
    const origin = result.capture?.origin;
    installQuotes([result.capture], symbol, day, exchange, origin);
    if (result.cached) {
      replayStatus(origin, symbol, day, result.quote_error || (currentDay ? "SSI_NO_QUOTE" : ""));
      return;
    }
    const provider = providerName(origin);
    const status = result.save_error
      ? `Đã nhận trực tiếp dữ liệu ${provider} của ${symbol}. ${MARKET_ERRORS.SSI_SAVE_FAILED}`
      : `Đã nhận và lưu ${origin === "LIVE_NEO" ? "bản chụp" : "Quote"} ${provider} của ${symbol} ngày ${dayText(day)}.`;
    let note = "";
    if (result.capture.profile_applied === false) {
      note = " Phân tích tại mốc quan sát dùng giá và khối lượng theo đơn vị nguồn.";
    } else if (result.capture.diagnostics?.no_session_flag_observed) {
      note = " Bản ghi thiếu cờ phiên. Phân tích tại mốc quan sát dùng đơn vị nguồn.";
    }
    const fallback = result.neo_status && Object.hasOwn(MARKET_ERRORS, result.neo_status) ? ` ${MARKET_ERRORS[result.neo_status]} Đã dùng SSI.` : "";
    setError("capture-status", status + note + fallback);
  } catch (error) {
    if (activeLookup !== controller) return;
    setError("capture-status", "");
    let message = "Không đọc được dữ liệu sổ lệnh từ máy chủ.";
    if (error.message === "no_saved_quote" || error.message === "SSI_DAY_NOT_AVAILABLE") {
      message = `Kho tra cứu chưa có bản ghi sổ lệnh của ${symbol} trên ${boardLabel(exchange)} ngày ${dayText(day)}.`;
      if (day < today) message += " Tra cứu ngày đã qua dùng dữ liệu đã lưu.";
    } else if (controller.signal.aborted) message = "Máy chủ phản hồi chậm. Hãy thử lại.";
    else if (Object.hasOwn(MARKET_ERRORS, error.message)) message = MARKET_ERRORS[error.message];
    else if (error instanceof TypeError) message = "Không kết nối được máy chủ tra cứu. Hãy thử lại.";
    if (Object.hasOwn(MARKET_ERRORS, error.neoStatus)) message = `${MARKET_ERRORS[error.neoStatus]} ${message}`;
    setError("import-error", message);
  } finally {
    clearTimeout(timer);
    if (activeLookup === controller) {
      activeLookup = undefined;
      $("query-submit").disabled = false;
    }
  }
}

if (["http:", "https:"].includes(window.location.protocol) && typeof fetch === "function") {
  $("market-query").hidden = false;
  setQueryDay(L.tradingDay(Date.now() * 1000));
  const input = $("query-symbol");
  const list = $("query-symbol-list");
  input.addEventListener("click", () => { if (list.hidden) showSymbolList(true); });
  input.addEventListener("input", () => {
    cancelLookup();
    setError("import-error", "");
    input.removeAttribute("aria-invalid");
    chosenSymbol = "";
    showSymbolList(true);
  });
  input.addEventListener("keydown", handleSymbolKeys);
  $("query-symbol-toggle").addEventListener("click", () => {
    input.focus();
    showSymbolList(list.hidden);
  });
  list.addEventListener("mousedown", event => {
    if (event.target.closest('[role="option"]')) event.preventDefault();
  });
  list.addEventListener("click", event => {
    const option = event.target.closest('[role="option"]');
    if (option) chooseSymbol(option);
  });
  $("symbol-picker").addEventListener("focusout", event => {
    if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) showSymbolList(false);
  });
  document.addEventListener("pointerdown", event => {
    if (!list.hidden && !$("symbol-picker").contains(event.target)) showSymbolList(false);
  });
  $("query-board").addEventListener("change", () => {
    cancelLookup();
    setError("import-error", "");
    input.value = "";
    input.removeAttribute("aria-invalid");
    chosenSymbol = "";
    showSymbolList(false);
    renderCatalog();
  });
  const dateInput = $("query-day");
  const calendar = $("query-calendar");
  dateInput.addEventListener("input", () => {
    cancelLookup();
    dateInput.removeAttribute("aria-invalid");
  });
  dateInput.addEventListener("change", () => {
    cancelLookup();
    const day = queryDateISO(dateInput.value);
    if (day) setQueryDay(day);
  });
  if (typeof calendar.showPicker === "function") {
    const toggle = $("query-calendar-toggle");
    toggle.hidden = false;
    toggle.parentElement.classList.add("with-calendar");
    toggle.addEventListener("click", () => {
      calendar.value = queryDateISO(dateInput.value) ?? "";
      try { calendar.showPicker(); }
      catch { dateInput.focus(); }
    });
  }
  calendar.addEventListener("change", () => {
    cancelLookup();
    if (calendar.value) setQueryDay(calendar.value);
  });
  $("query-form").addEventListener("submit", lookupQuote);
  void loadCatalog();
} else {
  set("empty-guide", "Mở LiquidityGuard VN qua địa chỉ web hoặc backend cục bộ để tra cứu sổ lệnh.");
}
$("trend-modes").addEventListener("click", event => {
  const clicked = event.target.closest("[data-metric]");
  if (!clicked) return;
  metric = clicked.dataset.metric;
  for (const button of $("trend-modes").querySelectorAll("button")) button.setAttribute("aria-pressed", String(button === clicked));
  if (model) paintChart(L.samplesAt(model, asOf));
});
$("side").addEventListener("click", event => {
  const clicked = event.target.closest("[data-side]");
  if (!clicked) return;
  side = clicked.dataset.side;
  for (const button of $("side").querySelectorAll("button")) button.setAttribute("aria-pressed", String(button === clicked));
  renderSimulation();
});
for (const button of presetButtons) button.addEventListener("click", () => {
  $("quantity").value = button.dataset.quantity;
  renderSimulation();
});
$("quantity").addEventListener("input", renderSimulation);
$("cost-budget").addEventListener("input", () => renderCostBudget(analysisAtMark(), result?.requested));
$("chart").addEventListener("pointermove", event => {
  const tip = $("chart-tooltip");
  if (!chartCache) return;
  const { samples, lines, x } = chartCache;
  const position = event.clientX - $("chart").getBoundingClientRect().left;
  const nearest = samples.reduce((best, candidate) =>
    Math.abs(x(candidate.time)-position) < Math.abs(x(best.time)-position) ? candidate : best);
  if (Math.abs(x(nearest.time) - position) > 24) { tip.hidden = true; return; }
  tip.textContent = clock(nearest.time) + " · " + lines.map(line =>
    line.read(nearest.metrics).toLocaleString("vi-VN", { maximumFractionDigits: 4 }) + " " + line.label).join(" / ");
  tip.hidden = false;
});
$("chart").addEventListener("pointerleave", () => { $("chart-tooltip").hidden = true; });
$("export").addEventListener("click", () => {
  const analysis = analysisAtMark();
  if (!result || !analysis) return;
  const verified = analysis.scale === 1n;
  const m = view.active?.metrics ?? L.calculate(analysis.book, analysis.scale);
  const quantity = value => L.decimal(value, decimalPrecision(value));
  const clean = {
    dataset_origin: dataset.origin, symbol: $("symbol").value, exchange: model.exchange,
    as_of: L.utcText(asOf),
    side, status: result.status, requested: String(result.requested), filled: quantity(result.filled),
    unfilled: quantity(result.remaining), coverage_percent: L.decimal(L.percentage(result.coverage), 6),
    spread_bps: L.decimal(m.spreadBps, 6), bid_depth: quantity(m.bidDepth), ask_depth: quantity(m.askDepth),
    obi: L.decimal(m.obi, 6), sweep_cost_bps: L.decimal(result.sweepCostBps, 6),
    method: "STATIC_DISPLAYED_BOOK",
  };
  if (verified) {
    Object.assign(clean, {
      quote_time: L.utcText(view.active.source),
      spread_vnd: L.decimal(m.absoluteSpread, 6), vwap_partially_filled_vnd: L.decimal(result.vwap, 6),
      notional_filled_vnd: L.decimal(result.notional, 6), sweep_cost_vnd: L.decimal(result.sweepCost, 6),
    });
  } else {
    Object.assign(clean, {
      analysis_mode: "OBSERVED_SOURCE_UNITS", quote_received_at: L.utcText(observedQuote.received),
      price_unit: "SOURCE", volume_unit: "SOURCE", value_unit: "SOURCE_PRICE_TIMES_SOURCE_VOLUME",
      spread_source_units: L.decimal(m.absoluteSpread, 6), vwap_source_units: L.decimal(result.vwap, 6),
      notional_source_units: L.decimal(result.notional, 6), sweep_cost_source_units: L.decimal(result.sweepCost, 6),
    });
  }
  const url = URL.createObjectURL(new Blob([JSON.stringify(clean, null, 2)], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `liquidityguard-${clean.symbol}-${$("day").value}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

showScreen();
window.addEventListener("hashchange", () => showScreen(true));
if (window.ResizeObserver) {
  const trendObserver = new ResizeObserver(() => {
    if (model) paintChart(L.samplesAt(model, asOf));
  });
  trendObserver.observe($("chart").parentElement);
  new ResizeObserver(paintDepth).observe($("depth-wrap"));
}
