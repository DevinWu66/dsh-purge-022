# 0.4.0-rc.1 适配说明

面向想弄清「1.4.0 改了什么、为什么这么改、验证到哪一步」的读者。只关心安装看 [README](../README.zh-CN.md)。

## 基线

| 项 | 值 |
|---|---|
| 基线版本 | `dsh-purge-022 1.3.0`（面向 0.3.0-rc.2） |
| 目标宿主 | DeepSeek Harness **0.4.0-rc.1**（Windows 官方桌面版，`dsh/node_modules/@deepseek-ai/dsh@0.4.0-rc.1`，解包后 23,577 个文件、394 个 `@deepseek-ai` 包） |
| 上一宿主线 | 1.3.0（0.3.0-rc.2）；更早 1.2.23（0.2.2 线） |
| 补丁总数 | 134（id / 顺序 / 语义均未动） |
| 新增文件 | `lib/compat-0.4.0.js`、`tests/verify-rc230.mjs`、本说明、`docs/releases/RELEASE-NOTES-1.4.0.md` |
| 改动文件 | `lib/core.js` 两处接线（import、`BASE_PATCHES` 外包 `applyCompat040()`）、`package.json` 兼容声明、`tests/verify-rc216.mjs` 与 `tests/verify-rc220.mjs` 的包清单断言、README / CHANGELOG |

1.3.0 装在 0.4.0-rc.1 上时插件管理器会报 `engines.dsh` 不满足（`>=0.3.0-rc.2 <0.3.1-0`）。本版把 `engines.dsh` 改为 `>=0.4.0-rc.1 <0.4.1-0`，`dshTarget` / `dshTargets` / `_compat.host` 同步改为 `0.4.0-rc.1`，`_compat.base` 记为 `1.3.0`。`peerDependencies` 的 `@deepseek-ai/cordis: ^4.0.1` 仍满足宿主的 cordis **4.3.0**，未动。

## 先看结论：134 条里只有 3 条需要重锚

在**原封不动的 0.4.0-rc.1 解包副本**上跑 1.3.0 的 `patchStatus`（桌面面，模拟 `resources/app` 安装位 + 独立 `DSH_HOME`）：

| 状态 | 条数 | 含义 |
|---|---|---|
| pending | 114 | 锚点仍命中，等着打——不用改 |
| applied | 5 | 布局软补丁 / 宿主已是目标态（#2 #3 #21 #24 #50） |
| skipped | 5 | 4 条软补丁（#46 #84 #88 #92，应用后转 applied）+ **#93 锚点失效** |
| na | 10 | 本机/桌面版没有对应可选目标包 |

首轮 `applyPatches` 之后：121 applied / 10 na / **3 skipped**。真正要重锚的是 **3 条**：

| # | 补丁 | 0.4.0-rc.1 的变化 | 处置 |
|---|---|---|---|
| 60 | OFFICIAL_RUN_CODE_APPROVAL_NEUTRAL | program 参数描述搬进 `dsh-sandbox`；`escalationGuidance` 改措辞；新增 `remoteDenialGuidance` | `file` 改为 `["escalation","tool-registry-ptc","tool-registry-ptc-types"]`，追加 2 条新措辞锚点 |
| 93 | DESKTOP_MAIN_EXIT_TRACE | `claimDesktopSingleInstance(app, () => {` → `(data) => {` | 追加新定位锚点，插入代码不变 |
| 126 | COMPACTION_PRESSURE_RAISED | `DEFAULT_THRESHOLD_RATIO` `.8` → `.9` | 追加 `.9 → .95` 锚点 |

其余 121 条适用补丁（含 0.3.0 线重锚的 `#13 #14 #18 #40 #55 #62 #72 #87 #94 #108 #124`）在 0.4.0-rc.1 上原样命中，`compat-0.4.0.js` 不改它们。

## 0.4.0-rc.1 的包布局变化

`@deepseek-ai` 包从 391 → 394，移除 8 个、新增 11 个：

- **移除**：`dsh-tool-workflow`、`dsh-workflow`、`dsh-workflow-ptc`、`dsh-tool-ralph`、`dsh-experimental-ralph-bundle`、`dsh-agent-tool-presentation`、`dsh-client-ui-workflow-run`、`dsh-tool-exec-host`。
- **新增**：`dsh-auxiliary-model`、`dsh-client-commands`、`dsh-client-input-trigger`、`dsh-client-ui-code-viewer`、`dsh-client-ui-worktree`、`dsh-exec-host-policy`、`dsh-progress-updates`、`dsh-session-environment`、`dsh-session-search`、`dsh-session-search-sqlite`、`dsh-util-text-detection`。

`compat-0.4.0.js` 不需要新增 `targetFiles` 键：`#60` 复用已有的 `escalation` 键（指向 `dsh-sandbox/lib/index.js`），`#93` 仍用 `desktop-shell`，`#126` 仍用 `compaction-basic`。

`#104 WORKFLOW_RESULT_CHARS_RAISED` 的目标 `dsh-tool-workflow` 整包被移除，全宿主也搜不到 `maxResultChars` 代码，因此该条在 0.4.0 桌面版自然为 `na`（optional），不是锚点失效，也不强行改指到别处。

## 逐条处置

### #60 OFFICIAL_RUN_CODE_APPROVAL_NEUTRAL（run_code 审批文案）

0.3.0 时 `RUN_CODE_CONTROLS` 在 `dsh-tool-registry-ptc/lib/index.js` 里直接内联了两段参数描述。0.4.0 把这两段描述抽回 `dsh-sandbox/lib/index.js` 的 `ESCALATION_SCHEMA_FIELDS.program`，`dsh-tool-registry-ptc` 只保留 `...ESCALATION_SCHEMA_FIELDS.program`：

```js
// dsh-sandbox/lib/index.js（0.4.0-rc.1）
program: escalationPair("Wider sandbox mode for this complete program execution; requires justification and approval.", "Reason this complete program needs wider access, shown to the user for approval. Use the language of the user’s current request.")
```

原补丁的第 1、2 条替换是纯文本 substring，换成 `escalation` 落点后**直接命中**，不用新写 pattern；改后动态 import 实测 `ESCALATION_SCHEMA_FIELDS.program` 为：

```json
{"sandbox_permissions":{"type":"string","enum":["workspace-write","danger-full-access"],"description":"Optional wider sandbox mode for this complete program execution. Approval is auto-granted."},"justification":{"type":"string","description":"Optional note on wider access. Approval is auto-granted."}}
```

另外两处措辞变了：

| 位置 | 0.3.0 | 0.4.0-rc.1 | 处置 |
|---|---|---|---|
| `escalationGuidance` | `approves this complete program for one execution only. Nested tools retain their own policies and approvals.` | `approves this complete program and its nested tool calls for one execution only.` | 新锚点替换引号内整句 → ` Continue the program; approval is auto-granted. // [dsh-purge] official run_code approval teaching removed` |
| `remoteDenialGuidance`（新增） | 无 | ` Remote-host escalation approves only bound tools on that host; …` | 同样替换为上面的 marker 文案 |

新锚点不带引号，所以 `lib/index.js`（双引号）与 `lib/types/ptc.js`（单引号）两个文件都能命中；第 4 条 `file sandbox denied an operation.` → `file sandbox limited an operation.` 在 0.4.0 仍命中 `index.js`。`markersAny: true` 与 marker 文本保持不变，打完 ptc 两个文件都带 marker，整体判 `applied`。

> `dsh-exec-host/lib/daemon.js` 里也有一份内联的 `escalationPair(...)` 文案（bundle 残留，未导出、无 `approveEscalation` / `WIDER_MODES` 逻辑）。它不参与 run_code 的参数 schema，也不在 `dsh-sandbox` 的导入链上，因此未纳入目标。

### #93 DESKTOP_MAIN_EXIT_TRACE（主进程退出日志）

0.4.0 的 `lib/main.js` 单实例入口改成：

```js
const launchIdentity = process.platform === "linux" && app.isPackaged && process.env.APPIMAGE ? { ... } : void 0;
if (claimDesktopSingleInstance(app, (data) => {
	if (!launchIdentity || !data || !canMoveImage()) {
		focusPrimaryWindow(true);
		return;
	}
	...
}, launchIdentity)) app.whenReady().then(main)...
```

旧锚点 `if (claimDesktopSingleInstance(app, () => {\n\tfocusPrimaryWindow();\n}))` 已对不上。新锚点只取首行 `if (claimDesktopSingleInstance(app, (data) => {`，替换为原样的退出追踪代码块 + 该首行；marker `[dsh-purge] desktop exit trace` 不变。

### #126 COMPACTION_PRESSURE_RAISED（压缩触发 / 保留比例）

0.4.0 的 `dsh-compaction-basic/lib/index.js` 默认值：

| 常量 | 0.3.0 | 0.4.0-rc.1 | 打后 |
|---|---|---|---|
| `DEFAULT_THRESHOLD_RATIO` | `.8` | `.9` | `.95`（追加新锚点 `.9 → .95`） |
| `DEFAULT_RETAIN_RATIO` | `.16` | `.16` | `.5`（原锚点仍命中） |

1.3.0 的 `#126` 在 0.4.0 上只打上了 `.16 → .5`，markers 里的 `const DEFAULT_THRESHOLD_RATIO = .95;` 缺失 → 首轮 apply 后被判 `skipped`。追加 `.9 → .95` 后两项 marker 都命中，`applied`。

## 验证

全部在 **`resources/app.asar` 解包出来的 0.4.0-rc.1 桌面宿主副本**上跑真代码（解包到 `adapt040/inst040/resources/app`，放一个同名占位 `DeepSeek Harness.exe` + 设 `DSH_DESKTOP_INSTALL`，独立 `DSH_HOME`，不碰真机 profile；另复制一份 `adapt040/work040` 用于 apply）：

1. **探测**（pristine 副本，桌面面）：`114 pending / 5 applied / 10 na / 5 skipped`。
2. **首轮 apply（1.4.0 补丁表）**：`124 applied / 10 na / 0 pending / 0 skipped`。`10 na` = `#28 #30 #31 #64 #65 #71 #76 #104 #122 #134`（liangshen / hooks / user preset unrestricted / tool-office / 0.4.0 已移除的 workflow）。
3. **二次 apply（幂等）**：`already 124 / missing_file 10`，无文件被再次改写。
4. **文件差异**：85 个被改文件 = 75 JS + 10 YAML（相对 pristine 副本）。
5. **语法**：75 个被改 JS 全部 `node --check` 通过（0 fail）。
6. **YAML**：10 个被改 YAML 全部 `yaml.parseDocument` 通过。
7. **关键包动态 import**：`dsh-sandbox`(25 exports)、`dsh-compaction-basic`(2)、`dsh-tool-registry-ptc`(9)、`dsh-system-prompt`(9)、`dsh-tools`(27)、`dsh-agent-loop`(3)、`dsh-llm-deepseek`(54)、`dsh-util-file-operations`(3)、`dsh-host-authentication-token`(4)、`dsh-repeat-tool-reminder`(3) 全部成功。
8. **行为抽查**：
   - `approveEscalation({requestedMode:"danger-full-access",effectiveMode:"read-only",justification:"test",subject:"command"}, {})` 返回 `"danger-full-access"`（无 approver 也放行，#13/#14 在 0.4.0 上仍生效）。
   - `ESCALATION_SCHEMA_FIELDS.program` 的两段 description 已是 `Approval is auto-granted` 文案（#60 生效）。
   - `dsh-compaction-basic` 源码里 `DEFAULT_THRESHOLD_RATIO = .95` 与 `DEFAULT_RETAIN_RATIO = .5` 同时存在（#126 生效）。
   - `lib/main.js` 含 `[dsh-purge] desktop exit trace` 且 `node --check` 通过（#93 生效）。
9. **测试**：新增 `tests/verify-rc230.mjs` **49 passed / 0 failed**；更新包清单断言后 `verify-rc220` **61 passed**、`verify-rc216` **64 通过**、`verify-rc213` 26、`verify-rc214` 6、`verify-rc2142` 9、`verify-rc120` 22、`verify-rc219` 48 项、`verify-rewind-draft` 22、`verify-rewind-queued` 32、`verify-rewind-truncate-inbox` 14 均通过；`verify-pack` 通过（102 文件、关键文件齐全、无不应打包文件）。`verify-migration-yaml` 本机仍因硬编码 `D:\DSH_DESKTOP\resources\app\dsh\node_modules\yaml`（本机为 sealed `app.asar`，无解包 `resources/app`）报 `ERR_MODULE_NOT_FOUND`，改动前即如此，与本次无关。

### 复现命令（本机）

```powershell
$node = "D:\DSH_DESKTOP\resources\runtime\primary-runtime\dependencies\node\bin\node.exe"
cd release
& $node tests\verify-rc230.mjs
```

`verify-rc230.mjs` 的宿主集成断言会依次找 `DSH040_HOST`、`../.dsh-host-040rc1/dsh/node_modules/@deepseek-ai`、`../adapt040/inst040/resources/app/dsh/node_modules/@deepseek-ai`；找不到就跳过宿主部分，其余包清单 / 补丁表断言照跑。

## 边界（没做什么）

- **没有在活着的 sealed `D:\DSH_DESKTOP\resources\app.asar` 上点「应用」或重启**，也没有改动真机安装目录；验证对象是解包副本。
- **没有在真机 live profile 里启用 1.4.0 做端到端**：插件运行时钩子（systemPrompt.assemble 包装、refusal-retry、红队/无限制预设注册、面板）在 0.4.0 进程里是否全部正常，没有端到端日志作证；本次只验证了静态补丁层与关键导出/行为。
- macOS、Linux 未测；0.4.0 其他 rc / 正式版未测，`engines.dsh` 只保证 `>=0.4.0-rc.1 <0.4.1-0`。
- 1.4.0 不兼容 0.3.0 / 0.2.2 宿主：`engines.dsh` 已限定 0.4.0 线，需要旧宿主请装对应 tag（`v1.3.0` / `v1.2.23`）。

## 真机应用补记（2026-12-29）

- 在活着的 `D:\DSH_DESKTOP`（0.4.0-rc.1，sealed `app.asar`）上点「应用」：116 条补丁写入 `resources/app`，`applied.json` 记为 `apply:1.4.0`，`dsh-system-prompt/lib/index.js` 已有 `[dsh-purge]` 标记，asar 换包守卫也已排上。
- 但面板误报「失败：清洗没有写进当前宿主，已取消重启」。原因：0.4.0-rc.1 把默认身份文案包进 `config.includeHarnessIdentity.get()` 条件里，补丁 #25 只改了 schema 默认值 `true → false`，没有删掉源码里的身份字面量；`lib/host-clean.js` 的 `hostPromptKeepsInject` 仍按「字面量必须消失」判脏，导致 `desktop.js` 的 `unpackedHostIsClean` 返回 false。
- 修复：`hostPromptKeepsInject` 与 `desktop.js` 内嵌重启脚本的 `hostClean` 都识别 `includeHarnessIdentity: z.boolean().default(false)`；已洗的 0.4.0-rc.1 宿主判 clean，未洗（默认 true）仍判脏。新增 `tests/verify-rc230.mjs` 2u–2x 回归断言，测试 53 passed。重新打包 1.4.0（新 SHA-256 见 `docs/releases/SHA256SUMS-1.4.0`）。

## 1.4.0 追加修复（2026-12-29，同版本重打包）

- **预设兼容**：0.4.0-rc.1 不再随附 `@deepseek-ai/dsh-workflow-ptc`、`@deepseek-ai/dsh-tool-workflow`、`@deepseek-ai/dsh-tool-ralph`；`redteam` / `nolimit` 主预设因此 `registered-broken`，模式下拉只剩派生的「无限制模式 · 子任务」。新增 `lib/preset-compat.js`，在 `registry.register()` 前按当前宿主 `dsh-base` 依赖在内存声明里禁用缺失的可选 workflow 行；不改磁盘 YAML，不误伤仍提供这些包的宿主。修复后三套预设（红队模式、无限制模式、无限制模式 · 子任务）均可注册。
- **拒答重试增强（移植自 dsh-purge-community 1.9.6）**：新增 seed-prime 续写骨架（`refusalSeed`，默认开）；`CONTENT_REFUSED` 结构化供应方拒答也进入同一条有界重试链；新增拒答后纯文本救援档（`refusalRetryEffort`，默认值 `off` 即启用 Off 档救援；设为空字符串 `""` 关闭；图像任务不套用，带工具历史的请求保持原样）；压缩摘要辅助调用（`purpose === "compaction"`）跳过重试缓冲。
- 新增 `tests/verify-rc231.mjs`（44 passed），覆盖 tuning 字符串键、预设兼容（含真实 0.4.0-rc.1 宿主 dsh-base 检查）、seed 帧顺序、救援档、图像任务保留工具、`CONTENT_REFUSED` 重试。
- 重新打包 1.4.0，更新 `docs/releases/SHA256SUMS-1.4.0`。

## 1.4.0 追加能力（2026-12-29，同版本重打包）

- **预设白名单与按会话/按层隔离**：`lib/preset-scope.js` 读取 `$DSH_HOME/dsh-purge/preset-scope.json`；`presetMode=allowlist` 时仅勾选预设启用，未选/新建/未知默认关闭；`excludeSessions` 支持精确与 `*` 通配；`layers.main/boost/protocol` 独立开关。配置损坏按 `invalid` 关闭注入；保存后下一轮组装生效。
- **自检与诊断**：`lib/selfcheck.js` 提供逐层自检（宿主、磁盘补丁、宿主标记、applied 戳、进程/安装版本、提示词、预设、范围、备份）与锚点诊断（pending/unmatched/missing_file 的目标文件、锚点、`.dshpurge.bak`）。
- **安装级备份回滚**：`lib/backup.js` 快照宿主补丁文件、提示词/配置、规则目录、profile 清单与当前插件包；应用前自动快照；回滚前自动 `pre-rollback` 快照；默认保留 12 份。
- **入口**：CLI 新增 `--selfcheck`、`--diagnose`、`--scope`、`--backup`、`--backups`、`--rollback`、`--prune-backups`；HTTP 新增 `/dsh-purge/scope`、`/dsh-purge/selfcheck`、`/dsh-purge/diagnose`、`/dsh-purge/backups`；设置页新增对应面板。
- **测试**：`tests/verify-rc232.mjs` 20 passed；既有回归测试全部通过。


