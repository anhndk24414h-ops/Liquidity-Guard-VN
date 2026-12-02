"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const at = name => fs.readFileSync(path.join(__dirname, "..", "dist", name), "utf8");
const fixture = () => structuredClone(require("./fixtures/order-books.json"));

function buildPage(hash = "#tong-quan", prepare = () => {}, preload = true) {
  const doc = new JSDOM(at("index.html"), { runScripts: "outside-only", url: `http://localhost/${hash}` });
  const w = doc.window;
  w.Date.now = () => Date.parse("2026-12-02T03:00:00Z");
  prepare(w);
  for (const name of ["engine.js", "analysis.js", "welcome.js"]) w.eval(at(name));
  w.eval(at("app.js") + '\nglobalThis.loadBookForTest = data => install([{ ...data, origin: "LIVE_SSI" }], "HPG");');
  if (preload) w.loadBookForTest(fixture());
  return { doc, w, el: id => w.document.getElementById(id),
    text: id => w.document.getElementById(id).textContent,
    button: query => w.document.querySelector(query) };
}

function apply(page, id, input, event="input") {
  page.el(id).value = input;
  page.el(id).dispatchEvent(new page.w.Event(event, { bubbles: true }));
}

async function loadFixture(page, data) {
  page.w.loadBookForTest(data);
}

function hashChange(page, action) {
  const changed = new Promise(resolve => page.w.addEventListener("hashchange", resolve, { once: true }));
  action();
  return changed;
}

test("overview and simulation are separate screens with a shared replay and browser history", async () => {
  const page = buildPage();
  try {
    const data = fixture();
    data.origin = "LIVE_SSI";
    await loadFixture(page, data);
    apply(page, "symbol", "VNM", "change");
    apply(page, "timeline", String(Number(page.el("timeline").max) - 1));
    const selectedDay = page.el("day").value;
    const instant = page.el("timeline").getAttribute("aria-valuetext");
    assert.equal(page.el("overview-view").hidden, false);
    assert.equal(page.el("simulation-view").hidden, true);
    assert.equal(page.el("quality").open, false);

    await hashChange(page, () => page.el("simulation-shortcut").click());
    assert.equal(page.w.location.hash, "#phan-tich-quy-mo");
    assert.equal(page.el("overview-view").hidden, true);
    assert.equal(page.el("simulation-view").hidden, false);
    assert.equal(page.text("main-title"), "Phân tích quy mô lệnh");
    assert.equal(page.w.document.activeElement, page.el("main-title"));
    assert.equal(page.button('[data-view="simulation"]').getAttribute("aria-current"), "page");
    assert.equal(page.text("mode-text"), "Bản ghi SSI · Phát lại");
    assert.equal(page.text("ticker"), "VNM");
    assert.equal(page.el("day").value, selectedDay);
    assert.equal(page.el("timeline").getAttribute("aria-valuetext"), instant);
    page.button("[data-quantity='9000']").click();

    await hashChange(page, () => page.w.history.back());
    assert.equal(page.el("overview-view").hidden, false);
    assert.equal(page.el("simulation-view").hidden, true);
    assert.equal(page.button('[data-view="overview"]').getAttribute("aria-current"), "page");
    await hashChange(page, () => page.w.history.forward());
    assert.equal(page.el("quantity").value, "9000");
    assert.equal(page.el("timeline").getAttribute("aria-valuetext"), instant);
  } finally { page.doc.window.close(); }
});

test("direct simulation links expose invalid quote reasons without opening diagnostics", async () => {
  for (const hash of ["#phan-tich-quy-mo", "#uoc-tinh-chi-phi", "#mo-phong", "#simulate"]) {
    const page = buildPage(hash);
    try {
      assert.equal(page.el("overview-view").hidden, true);
      assert.equal(page.el("simulation-view").hidden, false);
      assert.equal(page.el("quality").open, false);
      const data = fixture();
      data.events.splice(data.events.findIndex(e => e.symbol === "HPG" && e.kind === "QUOTE"
        && e.received_timestamp.startsWith(page.el("day").value)), 1);
      await loadFixture(page, data);
      assert.equal(page.el("quote-warning").hidden, true);
      apply(page, "timeline", "0");
      assert.equal(page.el("quote-warning").hidden, false);
      assert.ok(page.text("quote-warning"));
      assert.equal(page.el("export").disabled, true);
      assert.equal(page.el("quality").open, false);
    } finally { page.doc.window.close(); }
  }
});

test("welcome entry, return and deep links preserve the workspace selection", async () => {
  const page = buildPage("");
  try {
    assert.equal(page.el("welcome-view").hidden, false);
    assert.equal(page.el("main").hidden, true);
    assert.equal(page.el("workspace-header").hidden, true);
    assert.equal(page.text("start-analysis"), "BẮT ĐẦU");
    assert.equal(page.text("welcome-title"), "LiquidityGuard VN");
    assert.match(page.button(".welcome-summary").textContent, /chỉ khớp một phần/);
    assert.doesNotMatch(page.el("welcome-view").textContent, /Có sẵn dữ liệu mô phỏng/);
    const contents = page.button(".welcome-center");
    assert.equal(contents.contains(page.el("flow-canvas")), false);
    assert.ok(contents.compareDocumentPosition(page.el("flow-canvas")) & page.w.Node.DOCUMENT_POSITION_FOLLOWING);
    await hashChange(page, () => page.el("start-analysis").click());
    assert.equal(page.el("welcome-view").hidden, true);
    assert.equal(page.el("main").hidden, false);
    assert.equal(page.w.document.activeElement, page.el("main-title"));
    apply(page, "symbol", "VNM", "change");
    const at = page.el("timeline").getAttribute("aria-valuetext");
    await hashChange(page, () => page.el("back-to-welcome").click());
    assert.equal(page.el("welcome-view").hidden, false);
    assert.equal(page.w.document.activeElement, page.el("welcome-title"));
    await hashChange(page, () => page.w.history.back());
    assert.equal(page.text("ticker"), "VNM");
    assert.equal(page.el("timeline").getAttribute("aria-valuetext"), at);
  } finally { page.doc.window.close(); }
});

test("welcome flow autoplays by time only and respects reduced motion", async () => {
  const frames = new Map();
  let counter = 0;
  let paths = [];
  const prepare = reduced => w => {
    w.matchMedia = () => ({ matches: reduced, addEventListener() {} });
    w.requestAnimationFrame = callback => { frames.set(++counter, callback); return counter; };
    w.cancelAnimationFrame = frame => { frames.delete(frame); };
    Object.defineProperty(w.document, "hidden", { value: false });
    w.document.getElementById("flow-canvas").getBoundingClientRect = () => ({ left: 0, top: 0, width: 960, height: 620 });
    w.document.getElementById("flow-canvas").getContext = () => ({
      setTransform() {}, clearRect() { paths = []; }, beginPath() {}, moveTo() {},
      lineTo(x, y) { if (Math.abs(x - 480) < 1) paths.push(y); },
      createLinearGradient() { return { addColorStop() {} }; }, stroke() {},
    });
  };
  function step(time) {
    const pending = [...frames.values()];
    frames.clear();
    pending.forEach(callback => callback(time));
  }
  const page = buildPage("", prepare(false));
  try {
    assert.equal(frames.size, 1);
    assert.equal(page.el("flow-toggle"), null);
    assert.equal(page.el("flow-hint"), null);
    step(0);
    const initial = [...paths];
    assert.ok(initial.length > 16);
    assert.ok(initial.every(y => y >= 0 && y <= 620));
    step(32);
    const animated = [...paths];
    assert.notDeepEqual(animated, initial);
    page.el("welcome-view").dispatchEvent(new page.w.MouseEvent("pointermove", { clientX: 480, clientY: 50 }));
    const touch = new page.w.MouseEvent("pointerdown", { clientX: 480, clientY: 560 });
    Object.defineProperty(touch, "pointerType", { value: "touch" });
    page.el("welcome-view").dispatchEvent(touch);
    step(32);
    assert.deepEqual(paths, animated);
    assert.equal(frames.size, 1);
    await hashChange(page, () => page.el("start-analysis").click());
    assert.equal(frames.size, 0);
  } finally { page.doc.window.close(); }

  const reduced = buildPage("", prepare(true));
  try {
    assert.equal(frames.size, 0);
    assert.notEqual(paths.length, 0);
  } finally { reduced.doc.window.close(); }
});

test("offline entry loads the versioned files and opens the order-size view", async () => {
  const file = path.join(__dirname, "..", "dist", "index.html");
  const doc = await JSDOM.fromFile(file, { resources: "usable", runScripts: "dangerously" });
  try {
    const { window } = doc;
    const elements = window.document.querySelectorAll('script[src], link[href], img[src], a[download]');
    const assets = new Set();
    for (const element of elements) {
      const url = new URL(element.src ?? element.href);
      assets.add(url.pathname.split("/").at(-1));
      const expected = createHash("sha256").update(fs.readFileSync(url)).digest("hex").slice(0, 12);
      assert.equal(url.searchParams.get("v"), expected);
    }
    assert.deepEqual([...assets].sort(), ["analysis.js", "app.js", "brand.png", "engine.js", "style.css", "welcome.js"]);
    if (window.document.readyState !== "complete") {
      await new Promise(resolve => window.addEventListener("load", resolve, { once: true }));
    }
    assert.equal(window.document.getElementById("welcome-view").hidden, false);
    assert.equal(window.document.getElementById("main").hidden, true);
    const entered = new Promise(resolve => window.addEventListener("hashchange", resolve, { once: true }));
    window.document.getElementById("start-analysis").click();
    await entered;
    assert.equal(window.document.getElementById("mode-text").textContent, "");
    assert.equal(window.document.getElementById("empty-workspace").hidden, false);
    assert.equal(window.document.getElementById("market-context").hidden, true);
    assert.equal(window.document.getElementById("main").hidden, false);
    assert.equal(window.document.getElementById("market-query").hidden, true);
    const changed = new Promise(resolve => window.addEventListener("hashchange", resolve, { once: true }));
    window.document.querySelector('[data-view="simulation"]').click();
    await changed;
    assert.equal(window.location.hash, "#phan-tich-quy-mo");
    assert.equal(window.document.getElementById("main-title").textContent, "Phân tích quy mô lệnh");
    assert.equal(window.document.getElementById("simulation-view").hidden, true);
    assert.equal(window.document.getElementById("empty-workspace").hidden, false);
  } finally { doc.window.close(); }
});

test("default controls render HPG quotes and a correctly priced BUY", () => {
  const page = buildPage();
  try {
    assert.equal(page.text("mode-text"), "Bản ghi SSI · Phát lại");
    assert.equal(page.text("ticker"), "HPG");
    assert.equal(page.text("spread"), "50,00VND");
    assert.equal(page.text("best-bid-quote"), "29.950 VND");
    assert.equal(page.text("best-ask-quote"), "30.000 VND");
    assert.equal(page.text("bid-depth"), "10.000CP");
    assert.equal(page.text("ask-depth"), "6.000CP");
    assert.equal(page.text("filled"), "4.000 CP");
    assert.equal(page.text("vwap"), "30.056,25 VND");
    assert.equal(page.text("sweep-cost"), "225.000,00 VND");
    assert.equal(page.el("export").disabled, false);
    assert.equal(page.el("execution-highlight").dataset.outcome, "complete");
    assert.equal(page.el("coverage-track").hidden, false);
    assert.equal(Number(page.el("coverage-track").getAttribute("aria-valuenow")), 100);
  } finally { page.doc.window.close(); }
});

test("BUY partial, SELL and invalid quantity update all results", () => {
  const page = buildPage();
  try {
    page.button("[data-quantity='9000']").click();
    assert.equal(page.text("unfilled"), "3.000 CP");
    assert.equal(page.text("coverage"), "66,6667%");
    assert.match(page.text("sim-status"), /Sổ lệnh đáp ứng một phần/);
    assert.equal(page.el("execution-highlight").dataset.outcome, "partial");
    assert.equal(page.el("coverage-track").getAttribute("aria-valuenow"), "66.67");
    page.button("[data-side='SELL']").click();
    page.button("[data-quantity='4000']").click();
    assert.equal(page.text("vwap"), "29.925,00 VND");
    assert.equal(page.text("sweep-cost"), "100.000,00 VND");
    apply(page, "quantity", "0");
    assert.equal(page.el("quantity").getAttribute("aria-invalid"), "true");
    assert.equal(page.el("export").disabled, true);
    assert.equal(page.text("filled"), "—");
    assert.equal(page.el("execution-highlight").dataset.outcome, "unavailable");
    assert.equal(page.el("coverage-track").hidden, true);
  } finally { page.doc.window.close(); }
});

test("time slider removes later observations, symbol and trend controls work", async () => {
  const page = buildPage();
  try {
    const data = fixture();
    data.events.splice(data.events.findIndex(e => e.symbol === "HPG" && e.kind === "QUOTE"
      && e.received_timestamp.startsWith(page.el("day").value)), 1);
    await loadFixture(page, data);
    apply(page, "timeline", "0");
    assert.equal(page.el("export").disabled, true);
    assert.equal(page.text("quotes-count"), "0");
    assert.equal(page.text("spread"), "—");
    assert.equal(page.text("best-bid-quote"), "—");
    assert.equal(page.text("best-ask-quote"), "—");
    apply(page, "timeline", page.el("timeline").max);
    assert.equal(page.el("export").disabled, false);
    assert.equal(page.text("spread"), "50,00VND");
    apply(page, "symbol", "VNM", "change");
    assert.equal(page.text("ticker"), "VNM");
    page.button("[data-metric='obi']").click();
    assert.equal(page.button("[data-metric='obi']").getAttribute("aria-pressed"), "true");
    assert.equal(page.button("[data-metric='spread']").getAttribute("aria-pressed"), "false");
  } finally { page.doc.window.close(); }
});

test("localized screens preserve positive fractional spreads and show when the book table is shortened", async () => {
  const page = buildPage();
  try {
    const data = fixture();
    const last = data.events.findLast(row => row.kind === "QUOTE" && row.symbol === "HPG");
    last.payload.price_unit = "THOUSAND_VND";
    last.payload.bids = Array.from({ length: 13 }, (_, i) => [`${29 - i}.999999`, 2000]);
    last.payload.asks = [["30.000001", 3999], ["30.000002", 5000]];
    await loadFixture(page, data);
    assert.equal(page.text("spread"), "0,002VND");
    assert.equal(page.el("bids").rows.length, 12);
    assert.equal(page.el("book-limit").hidden, false);
    assert.match(page.text("book-limit"), /12.*13/);
    assert.equal(page.el("fills").rows[0].cells[0].textContent, "30.000,001");
    assert.equal(page.text("sweep-cost"), "0,001 VND");
    assert.equal(page.button(".current-scenario").cells[5].textContent, "0,001");
    await loadFixture(page, fixture());
    assert.equal(page.el("book-limit").hidden, true);
  } finally { page.doc.window.close(); }
});

test("market lookup searches the complete catalogue and selects only the requested archived day", async () => {
  const requests = [];
  const data = fixture();
  data.origin = "LIVE_SSI";
  data.events = data.events.filter(event => event.symbol === "HPG");
  const page = buildPage("#tong-quan", w => {
    w.fetch = async url => {
      requests.push(url);
      if (url === "/market-data/catalog.json") return { ok: true, json: async () => ({
        origin: "SSI", instruments: [
          { symbol: "SSI", exchange: "HOSE", name: "Chứng khoán SSI" },
          { symbol: "HPG", exchange: "HOSE", name: "Hòa Phát" },
          { symbol: "SHS", exchange: "HNX", name: "Sài Gòn Hà Nội" },
          { symbol: "NET", exchange: "HNX", name: "NET" },
          { symbol: "ACV", exchange: "UPCOM", name: "Cảng hàng không Việt Nam" },
        ],
      }) };
      if (url.startsWith("/market-data/HOSE/HPG.json")) return { ok: true, json: async () => ({ captures: [data] }) };
      if (url.startsWith("/market-data/HNX/SHS.json")) return {
        ok: true, status: 200, headers: new Headers({ "Content-Type": "text/html" }), text: async () => at("index.html"),
      };
      if (url.startsWith("/market-data/HNX/NET.json")) throw new w.TypeError("network error");
      return { ok: false, status: 404 };
    };
  });
  const submit = async () => {
    page.el("query-form").dispatchEvent(new page.w.Event("submit", { cancelable: true }));
    await new Promise(resolve => setImmediate(resolve));
  };
  const symbols = () => [...page.el("query-symbol-list").querySelectorAll('[role="option"]')].map(option => option.dataset.symbol);
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(page.el("market-query").hidden, false);
    assert.equal(page.button('input[type="file"]'), null);
    assert.match(page.el("query-day").value, /^\d{2}\/\d{2}\/\d{4}$/);
    page.el("query-symbol").click();
    assert.equal(page.el("query-symbol").getAttribute("aria-expanded"), "true");
    assert.deepEqual(symbols(), ["HPG", "SSI"]);
    apply(page, "query-symbol", "hoa phat");
    assert.deepEqual(symbols(), ["HPG"]);
    page.el("query-symbol").dispatchEvent(new page.w.KeyboardEvent("keydown", { key: "ArrowDown", cancelable: true }));
    assert.equal(page.el("query-symbol").getAttribute("aria-activedescendant"), "query-option-HPG");
    page.el("query-symbol").dispatchEvent(new page.w.KeyboardEvent("keydown", { key: "Enter", cancelable: true }));
    assert.equal(page.el("query-symbol").value, "HPG");
    assert.equal(page.el("query-symbol-list").hidden, true);
    page.el("query-symbol-toggle").click();
    assert.deepEqual(symbols(), ["HPG", "SSI"]);
    apply(page, "query-day", "20112026", "change");
    assert.equal(page.el("query-day").value, "20/11/2026");
    await submit();
    assert.equal(requests.at(-1), "/market-data/HOSE/HPG.json?day=2026-11-20");
    assert.equal(page.el("day").value, "2026-11-20");
    assert.equal(page.text("mode-text"), "Bản ghi SSI · Phát lại");

    apply(page, "query-calendar", "2026-12-01", "change");
    assert.equal(page.el("query-day").value, "01/12/2026");
    await submit();
    assert.match(page.text("import-error"), /Kho tra cứu chưa có bản ghi sổ lệnh.*HPG.*01\/12\/2026/);
    assert.equal(page.el("day").value, "2026-11-20");

    const requestsBeforeInvalidDate = requests.length;
    apply(page, "query-day", "31/02/2026", "change");
    await submit();
    assert.equal(requests.length, requestsBeforeInvalidDate);
    assert.equal(page.el("query-day").getAttribute("aria-invalid"), "true");
    apply(page, "query-day", "1/12/2026", "change");
    apply(page, "query-board", "HNX", "change");
    page.el("query-symbol-toggle").click();
    assert.deepEqual(symbols(), ["NET", "SHS"]);
    page.el("query-option-SHS").click();
    await submit();
    assert.match(page.text("import-error"), /Kho tra cứu chưa có bản ghi sổ lệnh.*SHS.*HNX/);
    const requestsBeforeInvalidSymbol = requests.length;
    apply(page, "query-symbol", "hpg");
    await submit();
    assert.match(page.text("import-error"), /Mã HPG thuộc danh sách HOSE/);
    assert.equal(page.el("query-symbol").getAttribute("aria-invalid"), "true");
    apply(page, "query-symbol", "VND");
    await submit();
    assert.match(page.text("import-error"), /Mã VND chưa có trong danh mục HNX/);
    assert.equal(requests.length, requestsBeforeInvalidSymbol);
    apply(page, "query-symbol", "NET");
    await submit();
    assert.match(page.text("import-error"), /Không kết nối được máy chủ tra cứu/);
    apply(page, "query-board", "UPCOM", "change");
    page.el("query-symbol-toggle").click();
    assert.deepEqual(symbols(), ["ACV"]);
    page.el("query-option-ACV").click();
    await submit();
    assert.equal(requests.at(-1), "/market-data/UPCOM/ACV.json?day=2026-12-01");
  } finally { page.doc.window.close(); }
});

test("late lookup replies do not reset the current selection", async () => {
  let deliver;
  const data = fixture();
  data.origin = "LIVE_SSI";
  data.events = data.events.filter(event => event.symbol === "HPG");
  const page = buildPage("#tong-quan", w => {
    w.fetch = url => url.endsWith("catalog.json")
      ? Promise.resolve({ ok: true, json: async () => ({ origin: "SSI", instruments: [] }) })
      : new Promise(resolve => { deliver = resolve; });
  });
  try {
    await new Promise(resolve => setImmediate(resolve));
    apply(page, "query-symbol", "HPG");
    apply(page, "query-day", "23/11/2026", "change");
    page.el("query-form").dispatchEvent(new page.w.Event("submit", { cancelable: true }));
    apply(page, "query-day", "20/11/2026", "change");
    deliver({ ok: true, json: async () => ({ captures: [data] }) });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(page.text("mode-text"), "Bản ghi SSI · Phát lại");
    assert.equal(page.el("query-submit").disabled, false);
  } finally { page.doc.window.close(); }
});

test("today tries the backend on each click before replaying any published quote", async () => {
  const requests = [];
  const data = fixture();
  data.origin = "LIVE_SSI";
  data.events = data.events.filter(event => event.symbol === "HPG");
  const originalDay = "2026-11-20";
  let cacheReady = false;
  let captureError;
  const page = buildPage("#tong-quan", w => {
    w.Date.now = () => Date.parse(`${originalDay}T03:00:00Z`);
    w.document.querySelector('meta[name="liquidityguard-local-api"]').content = "ssi";
    w.fetch = async (url, options) => {
      requests.push({ url, options });
      if (url.endsWith("catalog.json")) return { ok: true, json: async () => ({ origin: "SSI", instruments: [] }) };
      if (url.startsWith("/market-data/NEO/")) return new Response("missing", { status: 404 });
      if (url.startsWith("/market-data/")) return cacheReady
        ? new Response(JSON.stringify({ captures: [data] }), { headers: { "Content-Type": "application/json" } })
        : new Response("missing", { status: 404 });
      if (captureError) return new Response(JSON.stringify({ error: captureError }), {
        status: 502, headers: { "Content-Type": "application/json" },
      });
      return new Response(JSON.stringify({ capture: data, cached: false }), { headers: { "Content-Type": "application/json" } });
    };
  });
  async function submit() {
    page.el("query-submit").click();
    for (let i = 0; i < 10 && page.el("query-submit").disabled; i++) {
      await new Promise(resolve => setImmediate(resolve));
    }
    assert.equal(page.el("query-submit").disabled, false);
  }
  try {
    await new Promise(resolve => setImmediate(resolve));
    apply(page, "query-symbol", "HPG");
    await submit();
    assert.deepEqual(requests.map(row => row.url), ["/market-data/catalog.json", "/api/market/capture"]);
    assert.deepEqual(JSON.parse(requests[1].options.body), { exchange: "HOSE", symbol: "HPG", day: originalDay });
    assert.match(page.text("capture-status"), /Đã nhận và lưu Quote SSI/);
    assert.equal(page.text("mode-text"), "Bản ghi SSI · Phát lại");
    cacheReady = true;
    await submit();
    assert.deepEqual(requests.slice(2).map(row => row.url), ["/api/market/capture"]);
    assert.match(page.text("capture-status"), /Đã nhận và lưu Quote SSI/);
    captureError = "SSI_NO_QUOTE";
    await submit();
    assert.deepEqual(requests.slice(3).map(row => row.url), [
      "/api/market/capture", `/market-data/NEO/HOSE/HPG.json?day=${originalDay}`, `/market-data/HOSE/HPG.json?day=${originalDay}`,
    ]);
    assert.match(page.text("capture-status"), /Đã gọi SSI.*Đang phát lại bản ghi SSI.*nhận lúc/);
    captureError = "SSI_CAPTURE_BUSY";
    await submit();
    assert.deepEqual(requests.slice(6).map(row => row.url), ["/api/market/capture"]);
    assert.match(page.text("import-error"), /Backend đang lấy Quote/);
    cacheReady = false;
    captureError = "SSI_NO_QUOTE";
    await submit();
    assert.match(page.text("import-error"), /Đã gọi SSI nhưng chưa nhận được Quote/);
    captureError = "SSI_BACKEND_UNAVAILABLE";
    apply(page, "query-day", "19/11/2026", "change");
    await submit();
    assert.match(page.text("import-error"), /Web chưa kết nối được tới backend/);
  } finally { page.doc.window.close(); }
});

test("a single lookup uses a backend-configured NEO snapshot in the financial engine", async () => {
  const requests = [];
  const day = "2026-12-02";
  const stamp = day + "T03:00:00+00:00";
  const snapshot = { schema_version: "1", origin: "LIVE_NEO", as_of: stamp, profile_applied: true, events: [{
    kind: "NEO_SNAPSHOT", symbol: "HPG", exchange: "HOSE", received_timestamp: stamp, source_timestamp: stamp,
    payload: { session: "CONTINUOUS", snapshot_status: "FULL", unit_verified: true, price_unit: "VND",
      volume_unit: "SHARES", bids: [[29950, 10000]], asks: [[30000, 6000]] },
  }] };
  const page = buildPage("#tong-quan", w => {
    const meta = w.document.querySelector('meta[name="liquidityguard-local-api"]');
    meta.content = "ssi";
    w.fetch = async (url, options) => {
      requests.push([url, options]);
      const json = data => new Response(JSON.stringify(data), { headers: { "Content-Type": "application/json" } });
      if (url.endsWith("catalog.json")) return json({ origin: "SSI", instruments: [] });
      if (url.startsWith("/market-data/")) return new Response(null, { status: 404 });
      return json({ capture: snapshot, cached: false });
    };
  });
  const flush = () => new Promise(resolve => setImmediate(resolve));
  try {
    await flush();
    assert.equal(page.el("provider-settings"), null);
    apply(page, "query-symbol", "HPG");
    page.el("query-submit").click();
    await flush();
    const submissions = requests.filter(([, options]) => options.method === "POST");
    assert.equal(submissions.length, 1);
    assert.equal(submissions[0][0], "/api/market/capture");
    assert.deepEqual(Object.keys(JSON.parse(submissions[0][1].body)).sort(), ["day", "exchange", "symbol"]);
    assert.equal(page.text("mode-text"), "Bản chụp NEO");
    assert.equal(page.text("source-time-label"), "Giờ phản hồi NEO");
    assert.equal(page.text("points-count"), "0");
    assert.match(page.text("spread"), /50,00/);
    assert.match(page.text("capture-status"), /Đã nhận và lưu bản chụp NEO/);
  } finally { page.doc.window.close(); }
});

test("received SSI levels support snapshot indicators and a partial sweep in source units", async () => {
  const page = buildPage("#tong-quan", w => {
    const data = fixture();
    const quote = data.events.find(row => row.kind === "QUOTE" && row.symbol === "HPG");
    quote.source_timestamp = null;
    quote.payload.source_fields = { t: "2026/11/20 09:15:00" };
    quote.payload.unit_verified = false;
    quote.payload.bids = [["29950", "500.5"], ["29900", "250.25"]];
    quote.payload.asks = [["30000", "1000"], ["30050", "1300"]];
    const archive = { ...data, origin: "LIVE_SSI", events: [quote], as_of: quote.received_timestamp };
    w.fetch = async url => new Response(JSON.stringify(url.endsWith("catalog.json")
      ? { origin: "SSI", instruments: [{ exchange: "HOSE", symbol: "HPG", name: "Hòa Phát" }] }
      : { captures: [archive] }), { headers: { "Content-Type": "application/json" } });
  });
  try {
    await new Promise(resolve => setImmediate(resolve));
    apply(page, "query-symbol", "HPG");
    apply(page, "query-day", "20/11/2026", "change");
    page.el("query-submit").click();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(page.el("book-tables").hidden, false);
    assert.equal(page.text("bid-price-heading"), "Giá theo nguồn");
    assert.match(page.text("book-limit"), /Quote SSI đã nhận/);
    assert.equal(page.text("quote-state"), "Sổ lệnh quan sát");
    assert.equal(page.text("bid-depth"), "750,75");
    assert.equal(page.text("ask-depth"), "2.300");
    assert.match(page.text("bid-detail"), /2 mức quan sát · theo đơn vị nguồn/);
    assert.equal(page.el("depth-wrap").hidden, false);
    assert.match(page.el("depth-chart").getAttribute("aria-label"), /Mua 750,75 theo đơn vị nguồn\. Bán 2\.300 theo đơn vị nguồn/);
    assert.equal(page.text("spread"), "50,00đv. giá nguồn");
    assert.match(page.text("obi"), /^-0,/);
    assert.match(page.text("trend-description"), /Giờ backend nhận/);
    assert.equal(page.text("points-count"), "0");
    await hashChange(page, () => page.el("simulation-shortcut").click());
    assert.equal(page.el("export").disabled, false);
    assert.equal(page.text("filled"), "2.300 đv. KL nguồn");
    assert.equal(page.text("unfilled"), "1.700 đv. KL nguồn");
    assert.equal(page.text("vwap"), "30.028,26 đv. giá nguồn");
    assert.equal(page.text("sweep-cost"), "65.000,00 giá × KL nguồn");
    assert.equal(page.el("scenario-rows").rows.length, 3);
    apply(page, "cost-budget", "0");
    assert.equal(page.text("budget-capacity"), "1.000 đv. KL nguồn");
    assert.equal(page.text("budget-excess"), "3.000 đv. KL nguồn");
    apply(page, "cost-budget", "-1");
    assert.equal(page.el("cost-budget").getAttribute("aria-invalid"), "true");
    assert.equal(page.text("budget-capacity"), "—");
  } finally { page.doc.window.close(); }
});

test("liquidity conclusion prioritizes depth and distinguishes the selected sweep budget", () => {
  const page = buildPage("#phan-tich-quy-mo");
  try {
    apply(page, "quantity", "1000");
    assert.equal(page.el("risk-conclusion").dataset.risk, "within");
    apply(page, "quantity", "4000");
    assert.equal(page.el("risk-conclusion").dataset.risk, "cost");
    assert.match(page.text("risk-detail"), /18,7500 bps/);
    apply(page, "cost-budget", "18,7499");
    assert.equal(page.el("risk-conclusion").dataset.risk, "cost");
    apply(page, "cost-budget", "18,75");
    assert.equal(page.el("risk-conclusion").dataset.risk, "within");
    apply(page, "quantity", "9000");
    assert.equal(page.el("risk-conclusion").dataset.risk, "depth");
    assert.match(page.text("risk-detail"), /66,67%.*3\.000 CP/);
    apply(page, "cost-budget", "-1");
    assert.equal(page.el("risk-conclusion").dataset.risk, "depth");
    apply(page, "quantity", "4000");
    assert.equal(page.el("risk-conclusion").dataset.risk, "pending");
    apply(page, "quantity", "0");
    assert.match(page.text("risk-result"), /Chưa đủ dữ liệu/);
  } finally { page.doc.window.close(); }
});

test("daily fallback displays the selected bar without reusing the prior order book", async () => {
  const day = "2026-12-01";
  const page = buildPage("#tong-quan", w => {
    w.document.querySelector('meta[name="liquidityguard-local-api"]').content = "ssi";
    w.fetch = async url => {
      const json = data => new Response(JSON.stringify(data), { headers: { "Content-Type": "application/json" } });
      if (url.endsWith("catalog.json")) return json({ origin: "SSI", instruments: [] });
      if (url.startsWith("/market-data/")) return new Response(null, { status: 404 });
      const bar = { source: "SSI", symbol: "FPT", day, open: 46700, high: 46800, low: 45500, close: 45600, volume: 11809100 };
      const history = [30, 27, 26, 25, 24].map((date, i) => ({
        ...bar, day: `2026-11-${date}`, close: 46700, volume: 4_000_000 + i * 1_000_000,
      }));
      return json({ quote_error: "SSI_DAY_NOT_AVAILABLE", ohlcv: bar, ohlcv_history: history });
    };
  });
  try {
    await new Promise(resolve => setImmediate(resolve));
    apply(page, "query-symbol", "FPT");
    apply(page, "query-day", "01/12/2026", "change");
    page.el("query-submit").click();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(page.el("ohlcv-panel").hidden, false);
    assert.equal(page.text("ohlcv-close"), "45.600");
    assert.equal(page.text("ohlcv-volume"), "11.809.100");
    assert.equal(page.text("daily-volume-ratio"), "1,97 lần");
    assert.equal(page.text("daily-range"), "2,78%");
    assert.equal(page.text("daily-close-change"), "-2,36%");
    assert.equal(page.el("daily-history-rows").rows.length, 5);
    assert.match(page.text("capture-status"), /Kho chưa có sổ lệnh/);
    assert.equal(page.el("market-context").hidden, true);
    assert.equal(page.el("simulation-shortcut").hidden, true);
  } finally { page.doc.window.close(); }
});

test("separate lookups preserve a comparable prior book without mixing NEO and SSI", async () => {
  const day = "2026-11-20";
  const stamp = day + "T02:15:00+00:00";
  const captures = new Map();
  const data = fixture();
  for (const symbol of ["HPG", "FPT"]) {
    captures.set(symbol, { ...data, origin: "LIVE_SSI", events: data.events.filter(row =>
      row.symbol === symbol && row.received_timestamp.startsWith(day)) });
  }
  const page = buildPage("#tong-quan", w => {
    w.document.querySelector('meta[name="liquidityguard-local-api"]').content = "ssi";
    w.fetch = async (path, options) => {
      const reply = data => new Response(JSON.stringify(data), { headers: { "Content-Type": "application/json" } });
      if (path.endsWith("catalog.json")) return reply({ origin: "SSI", instruments: [] });
      if (path.startsWith("/market-data/")) return new Response(null, { status: 404 });
      return reply({ capture: captures.get(JSON.parse(options.body).symbol), cached: true });
    };
  }, false);
  const settle = () => new Promise(resolve => setImmediate(resolve));
  async function lookup(symbol) {
    apply(page, "query-symbol", symbol);
    page.el("query-submit").click();
    for (let i = 0; i < 10 && page.el("query-submit").disabled; i++) await settle();
    assert.equal(page.el("query-submit").disabled, false);
    assert.equal(page.el("import-error").hidden, true);
  }
  try {
    await settle();
    apply(page, "query-day", "20/11/2026", "change");
    await lookup("HPG");
    await lookup("FPT");
    assert.deepEqual([...page.el("symbol").options].map(option => option.value), ["FPT", "HPG"]);
    assert.equal(page.el("symbol").value, "FPT");
    assert.equal(page.el("comparison-peer").value, "HPG");
    assert.equal(page.el("comparison-output").hidden, false);
    await lookup("FPT");
    assert.equal(page.el("comparison-peer").value, "HPG");
    captures.set("HPG", { schema_version: "1", origin: "LIVE_NEO", as_of: stamp, events: [{
      kind: "NEO_SNAPSHOT", symbol: "HPG", exchange: "HOSE", received_timestamp: stamp,
      source_timestamp: null, payload: { bids: [[29950, 10000]], asks: [[30000, 6000]] },
    }] });
    await lookup("HPG");
    assert.equal(page.text("mode-text"), "Bản chụp NEO");
    assert.deepEqual([...page.el("symbol").options].map(option => option.value), ["HPG"]);
    assert.equal(page.el("comparison-output").hidden, true);
  } finally { page.doc.window.close(); }
});

test("result export names the source and values only the filled shares", async () => {
  const page = buildPage();
  let link;
  let contents;
  try {
    page.w.Blob = globalThis.Blob;
    page.w.URL.createObjectURL = blob => { contents = blob.text(); return "blob:file"; };
    page.w.URL.revokeObjectURL = () => {};
    page.w.HTMLAnchorElement.prototype.click = function () { link = this; };
    page.button("[data-quantity='9000']").click();
    page.el("export").click();
    const result = JSON.parse(await contents);
    assert.match(link.download, /liquidityguard-HPG/);
    assert.equal(result.dataset_origin, "LIVE_SSI");
    assert.equal(result.filled, "6000");
    assert.equal(result.unfilled, "3000");
    assert.equal(result.notional_filled_vnd, "180425000.000000");
  } finally { page.doc.window.close(); }
});

test("scenarios show several order sizes, custom quantities and partial fills in both directions", () => {
  const page = buildPage("#phan-tich-quy-mo");
  try {
    const read = () => [...page.el("scenario-rows").rows].map(row => [...row.cells].map(cell => cell.textContent));
    assert.equal(page.button("[data-side='BUY']").textContent, "Mua");
    assert.equal(page.button("[data-side='SELL']").textContent, "Bán");
    assert.deepEqual(read().map(row => row[0]), ["1.000", "4.000", "9.000"]);
    assert.deepEqual(read()[2], ["9.000", "6.000", "3.000", "66,67%", "30.070,83", "425.000,00", "23,6111"]);
    apply(page, "quantity", "2000");
    assert.deepEqual(read().map(row => row[0]), ["1.000", "2.000", "4.000", "9.000"]);
    assert.equal(page.button(".current-scenario th").textContent, "2.000");
    page.button("[data-side='SELL']").click();
    assert.equal(read().at(-1)[2], "0");
    assert.equal(read().at(-1)[3], "100,00%");
  } finally { page.doc.window.close(); }
});

test("comparison controls distinguish matched observations from uncovered time", () => {
  const page = buildPage();
  try {
    assert.match(page.el("comparison-coverage").rows[0].cells[0].textContent, /HPG/);
    assert.match(page.el("comparison-coverage").rows[1].cells[0].textContent, /FPT/);
    assert.notEqual(page.el("comparison-metrics").hidden, true);
    apply(page, "comparison-mode", "day", "change");
    assert.match(page.el("comparison-coverage").rows[1].cells[0].textContent, /HPG · 20\/11\/2026/);
    apply(page, "comparison-side", "SELL", "change");
    apply(page, "comparison-quantity", "50000");
    assert.match(page.text("comparison-matched"), /0 mốc cả hai khớp đủ/);
    assert.match(page.text("comparison-cost-note"), /thử giảm khối lượng/);
    assert.equal(page.el("comparison-values").rows[5].cells[1].textContent, "—");
    apply(page, "comparison-to", "09:15", "change");
    assert.equal(page.el("comparison-output").hidden, true);
    assert.match(page.text("comparison-error"), /giờ bắt đầu/);
    apply(page, "comparison-to", "10:31", "change");
    apply(page, "comparison-from", "10:30", "change");
    assert.equal(page.el("comparison-output").hidden, false);
    assert.equal(page.el("comparison-metrics").hidden, true);
    assert.equal(page.el("comparison-coverage").rows[0].cells[1].textContent, "0 / 12");
  } finally { page.doc.window.close(); }
});

test("Vietnamese thousands grouping gives the same whole-share quantity in both views", () => {
  const page = buildPage("#phan-tich-quy-mo");
  try {
    apply(page, "quantity", "4.000");
    assert.equal(page.text("filled"), "4.000 CP");
    assert.equal(page.text("sweep-cost"), "225.000,00 VND");
    apply(page, "quantity", "1.000.000.000.000");
    assert.equal(page.el("quantity").hasAttribute("aria-invalid"), false);
    apply(page, "quantity", "1.000.000.000.001");
    assert.equal(page.el("quantity").getAttribute("aria-invalid"), "true");
    assert.equal(page.el("export").disabled, true);

    apply(page, "comparison-peer", "VNM", "change");
    const baseline = page.text("comparison-values");
    apply(page, "comparison-quantity", "4.000");
    assert.equal(page.text("comparison-values"), baseline);
    assert.equal(page.el("comparison-output").hidden, false);
    apply(page, "comparison-quantity", "4.0");
    assert.equal(page.el("comparison-output").hidden, true);
    assert.equal(page.el("comparison-quantity").getAttribute("aria-invalid"), "true");
  } finally { page.doc.window.close(); }
});

test("an expired end-of-file quote stays blocked until the user jumps to a valid instant", async () => {
  const page = buildPage("#phan-tich-quy-mo");
  try {
    const data = fixture();
    data.as_of = "2026-11-23T09:18:05+07:00";
    await loadFixture(page, data);
    assert.equal(page.text("as-of"), "09:18:05");
    assert.equal(page.el("export").disabled, true);
    assert.equal(page.el("last-valid-quote").hidden, false);
    page.el("last-valid-quote").click();
    assert.equal(page.text("as-of"), "09:17:05");
    assert.equal(page.text("filled"), "4.000 CP");
    assert.equal(page.el("export").disabled, false);
    assert.equal(page.el("last-valid-quote").hidden, true);
    assert.equal(page.w.document.activeElement, page.el("timeline"));

    for (const event of data.events.filter(item => item.kind === "QUOTE")) event.payload.snapshot_status = "UNKNOWN";
    await loadFixture(page, data);
    assert.equal(page.text("as-of"), "09:17:05");
    assert.equal(page.el("export").disabled, false);
    assert.equal(page.el("last-valid-quote").hidden, true);
    apply(page, "timeline", page.el("timeline").max);
    assert.equal(page.text("as-of"), "09:18:05");
    assert.equal(page.el("export").disabled, true);
  } finally { page.doc.window.close(); }
});

test("depth chart renders both sides and all analysis interactions run without outbound requests", async () => {
  const strokes = [];
  const requests = [];
  const page = buildPage("#tong-quan", w => {
    for (const name of ["fetch", "WebSocket", "XMLHttpRequest"]) {
      w[name] = function () { requests.push(name); throw new Error("Unexpected outbound request"); };
    }
    const canvas = w.document.getElementById("depth-chart");
    Object.defineProperties(canvas, { clientWidth: { value: 600 }, clientHeight: { value: 200 } });
    canvas.getContext = () => ({
      scale() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, fill() {}, fillText() {},
      stroke() { strokes.push(this.strokeStyle); },
    });
  });
  try {
    assert.ok(strokes.includes("#087761") && strokes.includes("#a24a26"));
    assert.match(page.el("depth-chart").getAttribute("aria-label"), /Mua 10\.000 CP\. Bán 6\.000 CP/);
    assert.match(page.button('meta[http-equiv="Content-Security-Policy"]').content, /connect-src 'self'; form-action 'none'/);
    assert.equal(page.button('input[type="file"]'), null);
    apply(page, "comparison-mode", "day", "change");
    const form = new page.w.Event("submit", { cancelable: true });
    page.el("comparison-form").dispatchEvent(form);
    assert.equal(form.defaultPrevented, true);
    await hashChange(page, () => page.el("simulation-shortcut").click());
    page.button("[data-side='SELL']").click();
    page.button("[data-quantity='9000']").click();
    assert.deepEqual(requests, ["fetch"]);
  } finally { page.doc.window.close(); }
});
