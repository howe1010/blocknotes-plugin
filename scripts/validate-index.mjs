#!/usr/bin/env node
// 校验 index.json 与改动条目：结构规则与客户端逐条一致（坏的条目客户端会整条丢弃，
// 这里直接算未通过），资产条目要实下 Release 附件核对 SHA-256 / 体积 / 包内 plugin.json.name，
// 并跑静态扫描把未桥接 API 与外联域名写进报告。PR 一次只许改一个条目。
//
// 环境变量：GITHUB_TOKEN（下载资产用）；VALIDATE_MODE=pr|main（pr 才做一次一条限制）；
//          BASE_SHA（pr 模式下基线提交，缺省回退 origin/main）。
// 产出：validate-comment.md（PR 评论）+ 退出码（0 通过 / 1 未通过）。

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const NAME_RE = /^[A-Za-z0-9_-]{1,128}$/;
const SHA_RE = /^[0-9a-f]{64}$/;
const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,37}[A-Za-z0-9]$/;
const REPO_NAME_RE = /^[A-Za-z0-9_.-]{1,100}$/;
const COMPAT = new Set(["verified", "adapted", "unknown"]);
const MAX_ASSET_BYTES = 128 * 1024 * 1024;

const mode = process.env.VALIDATE_MODE === "pr" ? "pr" : "main";
const baseSha = process.env.BASE_SHA || "";
const violations = [];
const notes = [];
const entryReports = [];

const run = (cmd, args, options = {}) => execFileSync(cmd, args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, ...options }).trim();
const runAllowFail = (cmd, args, options = {}) => { try { return run(cmd, args, options); } catch { return null; } };

// ---------- 结构校验（与 rust/src/bazaar.rs parse_entry 逐条对齐） ----------

function validateEntry(entry, where) {
  const problems = [];
  const name = String(entry.name ?? "").trim();
  if (!NAME_RE.test(name)) problems.push(`name 非法：${JSON.stringify(entry.name)}（须匹配 ^[A-Za-z0-9_-]{1,128}$）`);
  const kind = String(entry.kind ?? "plugin").trim() || "plugin";
  if (!["plugin", "icons"].includes(kind)) problems.push(`kind 只能是 plugin / icons，收到「${entry.kind}」`);
  const version = String(entry.version ?? "").trim();
  if (!version || version.length > 32) problems.push("version 缺失或超过 32 字符");
  if (entry.compat !== undefined && !COMPAT.has(entry.compat)) problems.push(`compat 只能是 verified / adapted / unknown，收到「${entry.compat}」`);
  if (entry.repo !== undefined && entry.repo !== null && String(entry.repo) !== "" && !/^[A-Za-z0-9][A-Za-z0-9-]{0,37}[A-Za-z0-9]\/[A-Za-z0-9_.-]{1,100}$/.test(String(entry.repo))) {
    problems.push(`repo 不是 owner/repo 形式：「${entry.repo}」`);
  }
  const pkg = entry.package;
  if (!pkg || typeof pkg !== "object" || Array.isArray(pkg)) {
    problems.push("缺少 package 对象");
    return { name, problems };
  }
  if (String(pkg.type) === "local") problems.push("local 条目只允许出现在应用内置目录里，远程索引不接受");
  const sha = String(pkg.sha256 ?? "").toLowerCase();
  if (!SHA_RE.test(sha)) problems.push("package.sha256 缺失或不是 64 位十六进制（客户端会整条丢弃缺哈希的条目）");
  if (pkg.size !== undefined && (!Number.isInteger(pkg.size) || pkg.size <= 0)) problems.push(`package.size 必须是正整数，收到「${pkg.size}」`);
  if (String(pkg.type) === "url") {
    const url = String(pkg.url ?? "").trim();
    if (!url || url.length > 2048) problems.push("package.url 缺失或超过 2048 字符");
    if (url.startsWith("/") || url.split("/").some((segment) => segment === "..")) problems.push(`package.url 必须相对基址且不含上级目录：「${url}」`);
  } else if (String(pkg.type) === "asset") {
    const [owner, repoName] = String(pkg.repo ?? "").split("/");
    if (!REPO_RE.test(owner || "") || !REPO_NAME_RE.test(repoName || "") || repoName.startsWith(".")) problems.push(`package.repo 不是 owner/repo 形式：「${pkg.repo}」`);
    if (!Number.isInteger(pkg.assetId) || pkg.assetId <= 0) problems.push(`package.assetId 必须是正整数，收到「${pkg.assetId}」`);
    if (!String(pkg.tag ?? "").trim()) problems.push("package.tag 缺失");
  } else if (String(pkg.type) !== "local") {
    problems.push(`package.type 只能是 url / asset，收到「${pkg.type}」`);
  }
  return { name, problems };
}

let entries = [];
let raw;
try {
  raw = fs.readFileSync("index.json", "utf8");
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed.entries)) violations.push("index.json 的 entries 不是数组");
  entries = Array.isArray(parsed.entries) ? parsed.entries : [];
} catch (error) {
  violations.push(`index.json 不是合法 JSON：${error.message}`);
}

const seen = new Map();
for (const [index, entry] of entries.entries()) {
  const { name, problems } = validateEntry(entry, `entries[${index}]`);
  if (name && seen.has(name)) violations.push(`条目「${name}」重复出现（第 ${seen.get(name) + 1} 与第 ${index + 1} 处）`);
  if (name) seen.set(name, index);
  for (const problem of problems) violations.push(`条目「${name || `#${index}`}」：${problem}`);
}

// ---------- 与基线比较：PR 一次只改一个条目 ----------

function baselineIndex() {
  if (mode !== "pr") return null;
  const refs = [baseSha, "origin/main", "main"].filter(Boolean);
  for (const ref of refs) {
    const text = runAllowFail("git", ["show", `${ref}:index.json`]);
    if (text !== null) {
      try { return JSON.parse(text); } catch { return null; }
    }
  }
  return null;
}

const baseline = baselineIndex();
const changedNames = [];
if (baseline && Array.isArray(baseline.entries)) {
  const before = new Map(baseline.entries.map((entry) => [entry.name, JSON.stringify(entry.package || {}) + "|" + entry.version]));
  const after = new Map(entries.map((entry) => [entry.name, JSON.stringify(entry.package || {}) + "|" + entry.version]));
  for (const [name, value] of after) if (before.get(name) !== value) changedNames.push(name);
  for (const name of before.keys()) if (!after.has(name)) changedNames.push(name);
  if (changedNames.length > 1) violations.push(`PR 一次只改一个条目，这次改了 ${changedNames.length} 个：${changedNames.join("、")}`);
}

// ---------- 资产条目：实下附件核对，再静态扫描 ----------

const workDir = fs.mkdtempSync("bn-validate-");
const targets = mode === "pr" && changedNames.length
  ? entries.filter((entry) => changedNames.includes(entry.name))
  : entries;

const haveGh = runAllowFail("gh", ["--version"]) !== null;
for (const entry of targets) {
  const name = String(entry.name ?? "?");
  const report = { name, checks: [], scan: null };
  const pkg = entry.package || {};
  let zipPath = null;
  if (pkg.type === "asset" && haveGh) {
    zipPath = path.join(workDir, `${name}.zip`);
    try {
      execFileSync("gh", ["api", `repos/${pkg.repo}/releases/assets/${pkg.assetId}`, "-H", "Accept: application/octet-stream"], { stdio: ["ignore", fs.openSync(zipPath, "w"), "inherit"], maxBuffer: Infinity, env: process.env });
    } catch (error) {
      report.checks.push(`⚠️ 无法下载 Release 附件 ${pkg.repo}#${pkg.assetId}：${String(error.message).split("\n")[0]}`);
    }
  } else if (pkg.type === "url") {
    // url 条目的包通常随条目一起提交进仓库；在仓库里就核对，不在就留给评审人
    const inRepo = fs.existsSync(pkg.url) ? pkg.url : (runAllowFail("git", ["cat-file", "-e", `HEAD:${pkg.url}`]) === "" ? null : null);
    if (inRepo) zipPath = inRepo;
    else report.checks.push("ℹ️ url 指向的包不在仓库里（随 Pages 发布后由客户端按 sha256 校验）");
  }
  if (zipPath && fs.existsSync(zipPath)) {
    const body = fs.readFileSync(zipPath);
    const digest = crypto.createHash("sha256").update(body).digest("hex");
    const declaredSha = String(pkg.sha256 ?? "").toLowerCase();
    if (SHA_RE.test(declaredSha)) {
      const ok = digest === declaredSha;
      report.checks.push(ok ? `✅ SHA-256 与附件一致（${digest.slice(0, 12)}…，${body.length} 字节）` : `❌ SHA-256 不符：目录声明 ${declaredSha.slice(0, 12)}…，附件实际 ${digest.slice(0, 12)}…`);
      if (!ok) violations.push(`条目「${name}」：package.sha256 与实际附件不符`);
    }
    if (Number.isInteger(pkg.size) && body.length !== pkg.size) {
      violations.push(`条目「${name}」：package.size 声明 ${pkg.size}，附件实际 ${body.length}`);
      report.checks.push(`❌ 体积不符：声明 ${pkg.size}，实际 ${body.length}`);
    }
    const manifest = runAllowFail("unzip", ["-p", zipPath, "plugin.json"]);
    if (manifest) {
      try {
        const pluginName = JSON.parse(manifest).name;
        const ok = pluginName === name;
        report.checks.push(ok ? `✅ 包内 plugin.json.name 与条目一致（${pluginName}）` : `❌ 包内 plugin.json.name 是「${pluginName}」，与条目「${name}」不一致`);
        if (!ok) violations.push(`条目「${name}」：包内 plugin.json.name 是「${pluginName}」`);
      } catch {
        report.checks.push("⚠️ 包内 plugin.json 解析失败");
      }
    }
    const extractDir = path.join(workDir, `x-${name}`);
    fs.mkdirSync(extractDir, { recursive: true });
    runAllowFail("unzip", ["-o", "-q", zipPath, "-d", extractDir]);
    try {
      report.scan = JSON.parse(run("node", [path.join("scripts", "scan-plugin.mjs"), extractDir]));
      const unsupported = Object.keys(report.scan.unsupportedApiCalls || {});
      if (unsupported.length) {
        report.checks.push(`🔎 未桥接的内核 API ${unsupported.length} 个（${unsupported.slice(0, 5).join("、")}${unsupported.length > 5 ? "…" : ""}）——compat 与实测才是门槛，请评审人确认 compat 标注`);
      } else {
        report.checks.push(`🔎 内核 API 全部在桥接清单内（${Object.keys(report.scan.bridgedApiCalls || {}).length} 种调用）`);
      }
      const hosts = Object.keys(report.scan.externalHosts || {});
      if (hosts.length) report.checks.push(`🌐 外联域名：${hosts.join("、")}`);
    } catch (error) {
      report.checks.push(`⚠️ 静态扫描失败：${String(error.message).split("\n")[0]}`);
    }
  } else if (pkg.type === "asset" && !haveGh) {
    report.checks.push("⚠️ 运行环境没有 gh，跳过附件核对");
  }
  entryReports.push(report);
}
fs.rmSync(workDir, { recursive: true, force: true });

// ---------- 报告 ----------

const lines = [];
lines.push(mode === "pr" ? "## 目录条目校验" : "## 目录发布前校验");
lines.push("");
lines.push(`条目共 ${entries.length} 个${mode === "pr" && changedNames.length ? `，本次改动：${changedNames.map((name) => `\`${name}\``).join("、")}` : ""}`);
if (entryReports.length) {
  lines.push("");
  for (const report of entryReports) {
    lines.push(`### ${report.name}`);
    for (const check of report.checks) lines.push(`- ${check}`);
    lines.push("");
  }
}
if (notes.length) { lines.push("**备注**"); for (const note of notes) lines.push(`- ${note}`); lines.push(""); }
lines.push(violations.length ? `**❌ 未通过：${violations.length} 项**` : "**✅ 通过**");
for (const violation of violations) lines.push(`- ❌ ${violation}`);
const comment = lines.join("\n");
fs.writeFileSync("validate-comment.md", comment);
console.log(comment);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, comment + "\n");
process.exit(violations.length ? 1 : 0);
