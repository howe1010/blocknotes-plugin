#!/usr/bin/env node
// 对 site/index.json 做ed25519 分离签名，写出 site/index.json.sig（一行 base64 的 64 字节签名）。
// 私钥种子来自环境变量 BAZAAR_SIGNING_KEY（64 位 hex，只存在 GitHub Actions secret 里）；
// 客户端内嵌对应公钥（rust/src/bazaar.rs 的 SIGNING_PUBKEY）验签。
// 原始 32 字节种子按 RFC 8410 包一层 PKCS8 DER 后交给 Node 原生 crypto，零依赖。

import crypto from "node:crypto";
import fs from "node:fs";

const seedHex = process.env.BAZAAR_SIGNING_KEY || "";
if (!/^[0-9a-fA-F]{64}$/.test(seedHex.trim())) {
  console.error("BAZAAR_SIGNING_KEY 必须是 64 位 hex（32 字节 ed25519 种子）");
  process.exit(1);
}
const der = Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.from(seedHex.trim(), "hex")]);
const key = crypto.createPrivateKey({ key: der, format: "der", type: "pkcs8" });
const data = fs.readFileSync("site/index.json");
const signature = crypto.sign(null, data, key);
fs.writeFileSync("site/index.json.sig", signature.toString("base64") + "\n");
console.log(`已签名 site/index.json（${data.length} 字节）→ site/index.json.sig`);
