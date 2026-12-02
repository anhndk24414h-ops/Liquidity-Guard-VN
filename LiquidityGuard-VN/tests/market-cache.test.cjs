"use strict";

const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

test("publishing keeps the catalogue independent of saved SSI quotes and removes raw fields", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lg-market-"));
  try {
    const file = name => path.join(root, name);
    const write = (name, data) => fs.writeFileSync(file(name), JSON.stringify(data));
    const asOf = "2026-12-02T00:12:00Z";
    write("catalog.json", { origin: "SSI", source: "SSI_IBOARD", as_of: asOf, instruments: [
      { symbol: "HPG", exchange: "HOSE", name: "Hòa Phát", token: "fixture-private-value" },
      { symbol: "SSI", exchange: "HOSE", name: "SSI" },
    ] });
    const fixture = require("./fixtures/order-books.json");
    const data = { ...fixture, origin: "LIVE_SSI", events: fixture.events.filter(row => row.symbol === "HPG") };
    data.events[0].payload.token = "fixture-private-value";
    write("capture.json", data);
    const row = data.events.find(row => row.kind === "QUOTE");
    const neo = { schema_version: "1", origin: "LIVE_NEO", as_of: row.received_timestamp,
      events: [{ ...row, kind: "NEO_SNAPSHOT", payload: { ...row.payload, token: "fixture-private-value" } }] };
    write("neo.json", neo);
    const build = output => spawnSync(process.execPath, [path.join(__dirname, "../scripts/build-market-cache.cjs"),
      file("catalog.json"), file(output), file("capture.json"), file("neo.json")], { encoding: "utf8" });
    const result = build("published");
    assert.equal(result.status, 0, result.stderr);
    const catalogueText = fs.readFileSync(file("published/catalog.json"), "utf8");
    const catalogue = JSON.parse(catalogueText);
    assert.equal(catalogue.source, "SSI_IBOARD");
    assert.equal(catalogue.as_of, asOf);
    assert.deepEqual(catalogue.instruments.map(row => row.symbol), ["HPG", "SSI"]);
    const published = fs.readFileSync(file("published/HOSE/HPG.json"), "utf8");
    const neoPublished = fs.readFileSync(file("published/NEO/HOSE/HPG.json"), "utf8");
    assert.doesNotMatch(catalogueText + published + neoPublished, /fixture-private-value/);
    assert.ok(JSON.parse(published).captures[0].events.some(row => row.kind === "QUOTE"));
    assert.deepEqual(JSON.parse(neoPublished).captures.map(row => row.origin), ["LIVE_NEO"]);
    assert.deepEqual(JSON.parse(published).captures.map(row => row.origin), ["LIVE_SSI"]);
    assert.equal(fs.existsSync(file("published/HOSE/SSI.json")), false);
    write("capture.json", fixture);
    assert.equal(build("rejected").status, 2);
    assert.equal(fs.existsSync(file("rejected")), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
