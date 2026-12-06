#!/usr/bin/env node
// 静态扫描插件包：数一数代码里用到的内核 API 哪些还没被印记桥接、对外要连哪些域名。
// 用法：node scripts/scan-plugin.mjs <解包后的插件目录>
// 输出 JSON 报告（stdout）。扫描是给评审人看的，不做上架门槛：印记的兼容层在持续补，
// 「未桥接」≠ 不能上架，compat 标注加人工实测才是门槛。

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const bridged = new Set(JSON.parse(fs.readFileSync(path.join(__dirname, "bridged-apis.json"), "utf8")));
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_TOTAL_BYTES = 20 * 1024 * 1024;
const EXTS = new Set([".js", ".mjs", ".cjs"]);
const SKIP_DIRS = new Set(["node_modules", ".git", "dist-min", ".github"]);

function walk(dir, files = []) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return files; }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(full, files);
    } else if (entry.isFile() && EXTS.has(path.extname(entry.name).toLowerCase()) && entry.name !== "plugin.json") {
      files.push(full);
    }
  }
  return files;
}

const root = process.argv[2];
if (!root || !fs.existsSync(root)) {
  console.error("用法：node scripts/scan-plugin.mjs <解包后的插件目录>");
  process.exit(2);
}

const apiPattern = /\/api\/[a-z][a-zA-Z0-9]*(?:\/[a-zA-Z0-9_.-]+)?/g;
const hostPattern = /https?:\/\/[a-zA-Z0-9][a-zA-Z0-9._-]*(?::\d+)?/g;
const apiCalls = new Map();
const hosts = new Map();
let scannedFiles = 0;
let scannedBytes = 0;
let truncated = false;

for (const file of walk(root)) {
  let stat;
  try { stat = fs.statSync(file); } catch { continue; }
  if (stat.size > MAX_FILE_BYTES) { truncated = true; continue; }
  if (scannedBytes + stat.size > MAX_TOTAL_BYTES) { truncated = true; break; }
  const text = fs.readFileSync(file, "utf8");
  scannedFiles += 1;
  scannedBytes += stat.size;
  for (const match of text.match(apiPattern) || []) {
    const call = match.replace(/[.,;)\]}'"]+$/, "");
    apiCalls.set(call, (apiCalls.get(call) || 0) + 1);
  }
  for (const match of text.match(hostPattern) || []) {
    try { hosts.set(new URL(match).host, (hosts.get(new URL(match).host) || 0) + 1); } catch { /* 不是完整 URL */ }
  }
}

const counts = (map) => Object.fromEntries([...map].sort((a, b) => b[1] - a[1]));
const bridgedCalls = {};
const unsupportedCalls = {};
for (const [call, count] of apiCalls) (bridged.has(call) ? bridgedCalls : unsupportedCalls)[call] = count;

const report = {
  files: scannedFiles,
  bytes: scannedBytes,
  truncated,
  bridgedApiCalls: counts(new Map(Object.entries(bridgedCalls))),
  unsupportedApiCalls: counts(new Map(Object.entries(unsupportedCalls))),
  externalHosts: counts(hosts),
};
console.log(JSON.stringify(report, null, 2));
