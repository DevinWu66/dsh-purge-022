# dsh-purge-022 1.2.24 发行说明

**2026-12-18 · 适配 DeepSeek Harness 0.3.0-rc.2**

## 为什么发这一版

1.2.23 的 `package.json` 写的是 `engines.dsh: >=0.2.2-rc.1 <0.2.3-0`。装到 0.3.0-rc.2 上，插件管理器直接判不兼容：

```
Plugin dsh-purge-022@1.2.23 is incompatible with dsh 0.3.0-rc.2:
requirements {"engines.dsh":">=0.2.2-rc.1 <0.2.3-0"}.
It stays installed but profile startup denies it.
```

插件卡片上是「异常 / 不兼容」，profile 启动时跳过它。这一版把兼容声明改到 0.3.0 线，并把 0.3.0-rc.2 源码上对不上的锚点补齐。

## 安装

```powershell
# 插件管理器 / pnpm 装 tarball：
pnpm add "C:\Users\<你>\.dsh\profiles\desktop\.local-packages\dsh-purge-022-1.2.24.tgz"
# 或 GitHub Release（发布资产上传后）：
https://github.com/DevinWu66/dsh-purge-022/releases/download/v1.2.24/dsh-purge-022-1.2.24.tgz
```

0.2.2 用户请不要升级：继续用 [v1.2.23](https://github.com/DevinWu66/dsh-purge-022/releases/tag/v1.2.23)。

## 改了什么

- **兼容声明**：`engines.dsh = ">=0.3.0-rc.2 <0.3.1-0"`，`dshTarget = "0.3.0-rc.2"`，`dshTargets = ["0.3.0-rc.2"]`，`_compat.host = "0.3.0-rc.2"`。
- **新增 `lib/compat-0.3.0.js`**：只补 0.3.0-rc.2 上失效的 13 条（`#13 #14 #18 #40 #55 #60 #62 #72 #87 #88 #94 #108 #124`），其余 104 条原样命中。
- **新增 targetFiles 键**：`dsh-tools-shared`（哈希 chunk 按 `shared-*.js` 找）、`tool-registry-ptc`、`tool-registry-ptc-types`、`util-file-operations`、`host-authentication-token`。
- **新增测试**：`tests/verify-rc220.mjs`（49 项），`pnpm run verify:030`。
- **文档**：新增 [`docs/COMPAT-0.3.0.md`](../COMPAT-0.3.0.md)（逐条根因、新旧锚点、验证边界）。

逐条变化与实测数据见 [CHANGELOG](CHANGELOG.md) 顶部的 v1.2.24 与 [适配说明](../COMPAT-0.3.0.md)。

## 验证结果

在一份真实解包的 0.3.0-rc.2 Windows 桌面宿主副本（模拟 `resources/app` + 独立 `DSH_HOME`）上：

| 项 | 结果 |
|---|---|
| 首次应用 | **applied 125 / na 9**（0 pending / 0 skipped / 0 missing） |
| 二次应用 | already 125（幂等） |
| 剩余 na | `#28 #30 #31 #64 #65 #71 #76 #122 #134` —— liangshen / hooks / user-unrestricted / tool-office 等可选包在官方桌面版里不存在 |
| 被改文件 | 87（77 JS + 10 YAML）；`node --check` 77/77 过；宿主自带 `yaml.parseAllDocuments` 10/10 过 |
| 动态 import | 8 个关键被改 host 包全部可加载 |
| 功能实测 | `approveEscalation` 无审批通道 / 审批返回 rejected 都直接返回目标 mode；`DEFAULT_MAX_PARALLEL_TOOL_CALLS === 24` |
| 新测试 | `tests/verify-rc220.mjs` 49 passed / 0 failed |

## 边界（未验证，别当成保证）

- 本次没有在活着的 sealed `app.asar` 上点「应用」并重启；真机的 `resources/app.asar` 未被修改。0.3.0 的签名 / 换包守卫与旧版是否一致未实测。
- 没有在活 profile 启用 1.2.24 做端到端（运行时 assemble 钩子、红队/无限制预设注册、面板、拒答重试等未在 0.3.0 进程里跑到）。
- macOS / Linux / 0.3.0-rc.3 / rc.4 / 正式版未测；`engines.dsh` 只是范围，不代表逐版本验证过。
- `#94` 只改本地登录 cookie（`dsh-host-authentication-token`）；远端配对的 `dsh-remote-…` cookie 语义不同，未改。
