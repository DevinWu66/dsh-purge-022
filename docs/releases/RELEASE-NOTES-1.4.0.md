# dsh-purge-022 1.4.0 发行说明

**2026-12-29 · 适配 DeepSeek Harness 0.4.0-rc.1**

适用宿主：**DeepSeek Harness 0.4.0-rc.1**（`engines.dsh`: `>=0.4.0-rc.1 <0.4.1-0`）。本版承接 `v1.3.0`，完成 0.4.0-rc.1 宿主适配，并追加预设兼容、拒答重试增强、预设范围隔离、自检诊断与安装级备份回滚；原有补丁语义保持不变。

## 修了什么

### 1. 兼容声明

1.3.0 的 `package.json` 写的是 `engines.dsh: >=0.3.0-rc.2 <0.3.1-0`，装到 0.4.0-rc.1 上插件管理器直接判不兼容。本版：

- `engines.dsh` → `>=0.4.0-rc.1 <0.4.1-0`
- `dshTarget` / `dshTargets` → `0.4.0-rc.1`
- `_compat.host` → `0.4.0-rc.1`，`_compat.base` → `1.3.0`
- `version` → `1.4.0`，`dsh.install.tarball` / `zip` → `v1.4.0`
- `peerDependencies.@deepseek-ai/cordis: ^4.0.1` 未动，宿主的 cordis 4.3.0 仍满足

### 2. 补丁表：134 条里只重锚 3 条

新增 `lib/compat-0.4.0.js`，在 `applyCompat030` 之后执行，**只追加**新锚点 / 新落点，不删旧替换：

- **`#60 OFFICIAL_RUN_CODE_APPROVAL_NEUTRAL`**：0.4.0 把 run_code 的沙箱加宽参数描述整体搬进 `dsh-sandbox/lib/index.js` 的 `ESCALATION_SCHEMA_FIELDS.program`（`dsh-tool-registry-ptc` 从这里 import）。`file` 改为 `["escalation","tool-registry-ptc","tool-registry-ptc-types"]`；原第 1、2 条纯文本替换直接在 `dsh-sandbox` 命中；`escalationGuidance` 改成 “this complete program and its nested tool calls”，并新增 `remoteDenialGuidance` 远端说明，各追加一条新措辞锚点。
- **`#93 DESKTOP_MAIN_EXIT_TRACE`**：`lib/main.js` 的单实例入口从 `claimDesktopSingleInstance(app, () => {` 改成 `(data) => {` 并多传 `launchIdentity`。追加新定位锚点，插入的退出追踪代码块与 marker 不变。
- **`#126 COMPACTION_PRESSURE_RAISED`**：`dsh-compaction-basic` 的 `DEFAULT_THRESHOLD_RATIO` 默认值从 `.8` 改成 `.9`（`DEFAULT_RETAIN_RATIO` 仍为 `.16`）。追加 `.9 → .95` 新锚点；保留比例仍由原锚点 `.16 → .5` 处理。
- **`#104 WORKFLOW_RESULT_CHARS_RAISED`**：0.4.0 移除了 `dsh-tool-workflow` / `dsh-workflow*` 整组包，该条在桌面版自然为 `na`（optional），不是锚点失效。

其余 121 条适用补丁在 0.4.0-rc.1 上原样命中，包括 0.3.0 线重锚过的 `#13 #14 #18 #40 #55 #62 #72 #87 #94 #108 #124`。

### 3. 文档与测试

- 新增 [`docs/COMPAT-0.4.0.md`](../COMPAT-0.4.0.md)：逐条根因、新旧锚点、验证数据与边界。
- 新增 `tests/verify-rc230.mjs`（53 项）：包清单、`compat-0.4.0.js` 接线、补丁表断言、0.4.0-rc.1 宿主锚点命中（有解包宿主时自动跑，可用 `DSH040_HOST` 指定 `@deepseek-ai` 目录）。
- `tests/verify-rc216.mjs`、`tests/verify-rc220.mjs` 里写死旧版本号的包清单断言同步到 1.4.0 / 0.4.0-rc.1。

## 验证

在一份真实解包的 0.4.0-rc.1 Windows 桌面宿主副本（模拟 `resources/app` 安装位 + 独立 `DSH_HOME`，不碰真机 profile）上：

- 探测：`114 pending / 5 applied / 10 na / 5 skipped`
- 首轮 apply：**124 applied / 10 na / 0 pending / 0 skipped**
- 二次 apply：`already 124`（幂等，无文件被再次改写）
- 85 个被改文件（75 JS + 10 YAML）：`node --check` 75/75 通过、YAML 解析 10/10 通过
- 10 个关键 host 包动态 import 成功
- 行为抽查：`approveEscalation` 无 approver 时返回目标 mode；`ESCALATION_SCHEMA_FIELDS.program` 两段 description 已变为 `Approval is auto-granted`；`dsh-compaction-basic` 同时存在 `DEFAULT_THRESHOLD_RATIO = .95` 与 `DEFAULT_RETAIN_RATIO = .5`；`lib/main.js` 含 `[dsh-purge] desktop exit trace` 且语法通过
- 测试：`verify-rc230: 53 passed`、`verify-rc220: 61 passed`、`verify-rc216: 64 通过`、`verify-rc213` 26、`verify-rc214` 6、`verify-rc2142` 9、`verify-rc120` 22、`verify-rc219` 48 项、`verify-rewind-draft` 22、`verify-rewind-queued` 32、`verify-rewind-truncate-inbox` 14、`verify-pack` 通过
- `verify-migration-yaml` 本机因硬编码 `D:\DSH_DESKTOP\resources\app\dsh\node_modules\yaml`（本机为 sealed `app.asar`）报 `ERR_MODULE_NOT_FOUND`，改动前即如此，与本次无关

**真机复测（后续）**：已在官方 0.4.0-rc.1 桌面端重启后验证：进程与安装版本均为 1.4.0，补丁 0 pending，三套预设注册成功，`--selfcheck` 通过。macOS / Linux / 0.4.0 其他 rc 与正式版未测。详见 [适配说明](../COMPAT-0.4.0.md)。

## 版本与安装

- `package.json`：`version` → `1.4.0`；`dsh.install.tarball` / `zip` → `v1.4.0`。
- 完整变更见 [CHANGELOG](../CHANGELOG.md)。

```bash
dsh plugin --profile desktop add --ignore-scripts \
  https://github.com/DevinWu66/dsh-purge-022/releases/download/v1.4.0/dsh-purge-022-1.4.0.tgz
```

已安装 1.3.0 的机器：先用 1.4.0 tarball 覆盖安装或通过插件面板更新，再完整退出（含托盘）并重启宿主。1.3.0 的补丁残留由既有 revert/自愈流程处理；如担心跨宿主线残留，可先在旧面板点「还原」再升级。

## 1.4.0 追加修复（2026-12-29，同版本重打包）

- 修复 0.4.0-rc.1 下 `redteam` / `nolimit` 主预设因缺少 `workflow-ptc`、`tool-workflow`、`tool-ralph` 而 `registered-broken` 的问题：新增 `lib/preset-compat.js`，只在内存声明里禁用当前宿主未提供的可选行，不改磁盘 YAML。模式下拉恢复三套预设：红队模式、无限制模式、无限制模式 · 子任务。
- 拒答重试增强（移植自 dsh-purge-community 1.9.6）：`refusalSeed` seed-prime 续写骨架（默认开）；`CONTENT_REFUSED` 结构化拒答也进入重试链；`refusalRetryEffort` 拒答后纯文本救援档（默认值 `off` 即启用 Off 档救援；空字符串关闭；图像任务保留工具，带工具历史不套用）；压缩摘要调用跳过重试。
- 新增 `tests/verify-rc231.mjs` 44 项；tarball 重新打包，SHA-256 见 `docs/releases/SHA256SUMS-1.4.0`。

## 1.4.0 追加能力（2026-12-29，同版本重打包）

- 预设白名单与按会话/按层隔离：`lib/preset-scope.js`，配置在 `$DSH_HOME/dsh-purge/preset-scope.json`；`all`/`allowlist`/`exclude`，`excludeSessions` 支持通配，`layers.main/boost/protocol` 独立开关；未选/新建/未知预设默认关闭；损坏配置按 `invalid` 关闭注入。
- 自检与诊断：`lib/selfcheck.js`，逐层自检与 pending 补丁锚点诊断。
- 安装级备份回滚：`lib/backup.js`，应用前自动快照；快照含宿主补丁文件、提示词/配置、规则目录、profile 清单与插件包；回滚前自动安全快照。
- CLI/HTTP/设置页入口：`--selfcheck`、`--diagnose`、`--scope`、`--backup`、`--backups`、`--rollback`、`--prune-backups`；`/dsh-purge/scope`、`/dsh-purge/selfcheck`、`/dsh-purge/diagnose`、`/dsh-purge/backups`。
- 新增 `tests/verify-rc232.mjs` 20 项，既有回归测试通过；tarball 重新打包。
