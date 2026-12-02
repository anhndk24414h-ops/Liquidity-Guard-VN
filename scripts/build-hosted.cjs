"use strict";

const fs = require("node:fs");
const path = require("node:path");

const site = "dist";
const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
};

const [output] = process.argv.slice(2);
if (!output) throw new Error("Usage: node scripts/build-hosted.cjs OUTPUT_DIRECTORY");
const assets = {};
for (const file of fs.readdirSync(site, { recursive: true }).sort()) {
  const filename = path.join(site, file);
  if (!fs.statSync(filename).isFile()) continue;
  const ext = path.extname(file);
  if (!types[ext]) throw new Error(`Unsupported public asset: ${file}`);
  const binary = ext === ".png";
  let contents = fs.readFileSync(filename, binary ? "base64" : "utf8");
  if (file === "index.html") {
    contents = contents.replace('name="liquidityguard-local-api" content="offline"',
      'name="liquidityguard-local-api" content="ssi"');
  }
  assets[`/${file.split(path.sep).join("/")}`] = [types[ext], contents, binary];
}

fs.mkdirSync(path.join(output, ".openai"), { recursive: true });
fs.copyFileSync(".openai/hosting.json", path.join(output, ".openai/hosting.json"));
fs.mkdirSync(path.join(output, "dist", "server"), { recursive: true });
const worker = fs.readFileSync("hosting/worker.mjs", "utf8");
fs.writeFileSync(path.join(output, "dist", "server", "index.js"),
  `${worker}\nexport default createSite(${JSON.stringify(assets)});\n`);
