# blocknotes-plugin · 印记插件集市

印记（blocknotes）思源插件兼容层的官方插件目录。本仓库只放**目录清单**（`index.json`），
不放插件包：第三方插件只引用作者仓库 Release 里的 `package.zip`，不转载。

客户端（印记 Rust 后端）从这里拉目录：

```
https://howe1010.github.io/blocknotes-plugin/index.json
```

由 GitHub Pages（`main` 分支根目录）发布。客户端带 6 小时 TTL 缓存，拉不到时沿用旧目录并如实标注过期。

## index.json 格式

```json
{
  "name": "blocknotes-bazaar",
  "updated": "2026-12-06T00:00:00Z",
  "entries": [
    {
      "name": "siyuan-notehelper",
      "kind": "plugin",
      "displayName": { "default": "笔记同步助手" },
      "description": { "default": "……", "en_US": "……" },
      "version": "1.8.59",
      "author": "notesynchelper",
      "repo": "notesynchelper/siyuan-notehelper",
      "homepage": "https://github.com/notesynchelper/siyuan-notehelper",
      "category": "精选",
      "keywords": ["微信", "同步"],
      "compat": "verified",
      "package": {
        "type": "asset",
        "repo": "notesynchelper/siyuan-notehelper",
        "assetId": 814658023,
        "tag": "v1.8.59",
        "sha256": "……64 位十六进制……",
        "size": 212979
      }
    }
  ]
}
```

字段要求：

- `name` 必须等于包内 `plugin.json.name`，且匹配 `^[A-Za-z0-9_-]{1,128}$`。
- `kind`：`plugin`（JS 插件，缺省）或 `icons`（图标包）。
- `compat`：`verified`（在印记实测可用）／ `adapted`（为印记适配过）／ `unknown`。
- `package.type`：
  - `asset`：GitHub Release 附件。`repo` + `assetId`（附件数字 id）+ `tag` + **`sha256`（必填）** + `size`（字节数，建议）。
  - `url`：相对本仓库基址的 zip 路径，**`sha256` 必填**。
  - `local`：只允许印记应用内置目录使用，远程索引不接受。

条目缺合法 `sha256`、或 `name`/`version` 不合规时，会被客户端整条丢弃并计入 `invalid`，
不影响其余条目。

## 上架与更新流程

1. 开一个 PR，**一次只加（或改）一个条目**，并附实测说明（哪台设备、哪个印记版本、核心功能逐条过）。
2. `compat` 如实填：没实测过就 `unknown`，不要标 `verified`。
3. 更新版本：只改 `version` 与 `package` 的 `tag` / `assetId` / `sha256` / `size`，其余字段不动。
4. 合并后 Pages 自动重新发布，客户端最迟 6 小时后看到新目录；也可在「插件管理 → 市场」里手动刷新。

## 自动化与签名

- **PR 校验**（`validate.yml`）：结构规则与客户端逐条一致、PR 一次只改一个条目、`asset` 条目实下
  Release 附件核对 SHA-256 / 体积 / 包内 `plugin.json.name`，并静态扫描包内 JS——数出未桥接的
  内核 API（对照 `scripts/bridged-apis.json`，即印记兼容层已桥接的 18 个端点）与外联域名。
  扫描结果给评审人看，不是上架门槛。
- **发布**（`publish.yml`，push 到 `main` 自动触发）：发布前校验全部条目 → 用 ed25519 私钥
  （Actions secret `BAZAAR_SIGNING_KEY`）对 `index.json` 原始字节签出 `index.json.sig`（一行 base64）
  → 部署到 Pages。
- **验签**：客户端内嵌公钥（印记 `rust/src/bazaar.rs` 的 `SIGNING_PUBKEY`），非本机基址的目录必须
  验签通过才收；因此第三方镜像只要**原样搬运** `index.json` 与 `index.json.sig` 即可作自定义远程镜像，
  改一个字节都会被整份拒收。
- 私钥种子只存在 Actions secret 里（无法读回）。丢失即换钥匙：生成新密钥对、更新客户端内嵌公钥并
  发版，同时重签部署。

## 设计文档

背景与取舍（为什么只做精选、镜像为何要等索引签名、安全模型）见
[buddy 仓库](https://git.kelvins.top/kelvins/buddy) 的
`docs/2026-12-06-blocknotes-plugin-marketplace-design.zh-CN.md`。
