"use strict";

const { createHash } = require("node:crypto");
const { readFileSync, writeFileSync } = require("node:fs");
const path = require("node:path");

const output = path.join(__dirname, "..", "dist");
const entry = path.join(output, "index.html");
const localAssets = /\b(src|href)="((?:engine|analysis|welcome|app)\.js|style\.css|brand\.png)(?:\?v=[a-f0-9]+)?"/g;

const html = readFileSync(entry, "utf8");
const stamped = html.replace(localAssets, (_attribute, kind, name) => {
  const contents = readFileSync(path.join(output, name));
  const version = createHash("sha256").update(contents).digest("hex").slice(0, 12);
  return `${kind}="${name}?v=${version}"`;
});
if (stamped !== html) writeFileSync(entry, stamped);
