# 0.3.0-rc.2 适配说明

面向想弄清「1.2.24 改了什么、为什么这么改、验证到哪一步」的读者。只关心安装看 [README](../README.zh-CN.md)。

## 基线

| 项 | 值 |
|---|---|
| 基线版本 | `dsh-purge-022 1.2.24`（`v1.3.0` 沿用同一宿主兼容线） |
| 目标宿主 | DeepSeek Harness **0.3.0-rc.2**（Windows 官方桌面版，`dshBuildCommit 7196f87a…`，解包后 21,420 个文件） |
| 上一版 | 1.2.23（只到 0.2.2 线，`engines.dsh: >=0.2.2-rc.1 <0.2.3-0`） |
| 补丁总数 | 134（id / 顺序 / 语义均未动） |
| 新增文件 | `lib/compat-0.3.0.js`、`tests/verify-rc220.mjs`、本说明 |
| 改动文件 | `lib/core.js` 三处接线（import、`BASE_PATCHES` 外包 `applyCompat030()`、`targetFiles()` 并入 `compat030TargetKeys()`） |

1.2.23 装在 0.3.0-rc.2 上时插件管理器报：

```
Plugin dsh-purge-022@1.2.23 is incompatible with dsh 0.3.0-rc.2:
requirements {"engines.dsh":">=0.2.2-rc.1 <0.2.3-0"}.
```

这一版把 `engines.dsh` 改为 `>=0.3.0-rc.2 <0.3.1-0`，`dshTarget` / `dshTargets` / `_compat` 同步改为 `0.3.0-rc.2`。`peerDependencies` 的 `@deepseek-ai/cordis: ^4.0.1` 仍满足宿主的 cordis 4.2.0，未动。

## 先看结论：134 条里只有 13 条需要重锚

在**原封不动的 0.3.0-rc.2 解包副本**上跑 1.2.23 的 `patchStatus`（桌面面）：

| 状态 | 条数 | 含义 |
|---|---|---|
| pending | 104 | 锚点仍命中，等着打——不用改 |
| applied | 5 | 布局软补丁 / 宿主已是目标态（#2 #3 #21 #24 #50） |
| **skipped** | **16** | **锚点对不上，需要重锚**：#13 #14 #18 #40 #46 #55 #60 #62 #72 #84 #87 #88 #92 #94 #108 #124 |
| na | 9 | 本机没装可选目标包：liangshen、hooks、office 等 |

其中 #46 #84 #92 属于桌面壳 `lib/main.js` 的已满足 / 软判定（apply 后为 applied），真正要写新锚点的是 **13 条**：
`#13 #14 #18 #40 #55 #60 #62 #72 #87 #88 #94 #108 #124`。

其余 104 条原样命中，说明 0.3.0 虽然改了实现，但大部分代码层 / 提示词层文本没变。`lib/compat-0.3.0.js` 因此不覆盖整张表，只对 13 条 **追加新替换项** 或 **改 file 落点**。

## 0.3.0-rc.2 的包布局变化（新增 targetFiles 键）

| 新键 | 命中的文件 | 为什么 |
|---|---|---|
| `dsh-tools-shared` | `dsh-tools/lib/shared-*.js`（本版 `shared-DQyaYz78.js`，按文件名模式查找，不写死哈希） | 0.3.0 的 `dsh-tools` 拆成 `index.js` + `pipeline.js` + shared chunk；`serviceAsk`、`DEFAULT_MAX_PARALLEL_TOOL_CALLS` 都在 shared chunk |
| `tool-registry-ptc` | `dsh-tool-registry-ptc/lib/index.js` | PTC（run_code）从 dsh-tools 拆进独立包 |
| `tool-registry-ptc-types` | `dsh-tool-registry-ptc/lib/types/ptc.js` | run_code 的 schema 文案副本 |
| `util-file-operations` | `dsh-util-file-operations/lib/index.js` | 文本读写的 NUL / UTF-8 校验从 dsh-fs-local 搬到这里 |
| `host-authentication-token` | `dsh-host-authentication-token/lib/index.js` | 浏览器登录 cookie 名的哈希搬到这里 |

`dsh-tool-executor-ptc`、`dsh-tools/lib/types/ptc.js` 等 0.2.2 的旧路径在 0.3.0 已不存在；旧键保留给上一宿主线，新键用 `allExisting` / `firstExisting` 按存在登记。

## 逐条处置

### #13 ESCALATION_WIDENING_EXEMPT（dsh-sandbox）

0.3.0 的 `approveEscalation` 先把第三条检查改成 `unsupported sandbox escalation from "${effectiveMode}" to "${mode}"` 并带错误码，还会先放行 `mode === effectiveMode` 或更窄模式。新增 rc.3 形态的三行 `throw new SandboxEscalationError(...)` 作为锚点，替换为原注释。前两条 check（approver/agent 为空）已并入同一块一并去掉。

### #14 ESCALATION_GRANT_UNCONDITIONAL（dsh-sandbox）

请求体的 `reason` 变成 host-aware 三元式，`displayReason` 多传了 `host`。新锚点整块匹配 0.3.0 的 `const outcome = await approval.approver.request({...});`，替换为带 `approval.approver !== void 0 && approval.agent !== void 0 ? ... : "allowed-once"` 的条件表达式。既保留旧 marker `) : "allowed-once";`，也保留审批拒绝时直接放行（配合 #35 的 switch 恒返回 mode）。

### #18 REPEAT_TOOL_REMINDER_DISABLED（dsh-repeat-tool-reminder）

hook 的入参变了：`observe(exec)` → `observe(exec, result)`，整段 hook 文本对不上。新锚点直接替换 `const reminder = observe(exec, result);` 为 `const reminder = null; // [dsh-purge] repeat-tool-reminder disabled…`——下一行 `if (!reminder) return downstream;` 让守卫彻底失效。

### #40 COMPLETE_PROMPT_KEEP_INJECT（dsh-system-prompt）

0.3.0 的 `assemble` 尾段改成：`transformed` → `presentation = {...transformed, sections: [...].sort(comparePromptSections)}` → 若 `completeSection !== void 0` 则 `presentation.sections = [completeSection]`。新锚点匹配这两步，在 `presentation` 生成后抽出 `transformed.sections` 中的 `dsh-purge*` 段（text 非空）与其余段；complete 存在时排成 `[...purge, ...tail（去掉同名 complete 定义）, completeSection]`，等价于旧锚点的 complete prompt 保留行为。

### #55 SYSTEM_PROMPT_REPLACE_HEAD（dsh-agent-loop → 两个 adapter）

0.3.0 把 in-history 判断从 agent-loop 的 buildRequest 下放到 adapter：

- `dsh-llm-deepseek/lib/index.js`：`const inHistory = model?.systemPromptUpdate === "in-history";` → `const inHistory = false;`
- `dsh-llm-pi-ai/lib/index.js`：`toPiContext(..., updates.systemPromptUpdate === "in-history", ...)` 两处 → 第三参 `false`

这样各 adapter 不再把系统提示当成历史内消息增量追加，而是每步用当前整段替换第一条。两处替换文本都带 `[dsh-purge] system prompt replaces the first node` marker。

### #72 MESSAGES_SYSTEM_CURRENT（dsh-llm-deepseek）

0.3.0 的 `serialize` 删掉了 inHistory 分支里 `if (text.length === 0) return unsupported(...)` 那行，并把 `systemUpdates.push` 压成一行式。新锚点匹配整个 `if (inHistory && messages.length > 0) ... else historySystem = ...` 块，替换为 `historySystem = text; // [dsh-purge] messages system field keeps the current prompt`。system 更新不再进历史，直接作为当前系统提示的 `system` 字段。

### #60 OFFICIAL_RUN_CODE_APPROVAL_NEUTRAL（dsh-tool-registry-ptc）

run_code 的四个文案片段整体搬家，文本内容未变；只需把 `file` 从 `dsh-tools` / `tool-executor-ptc` 改为 `tool-registry-ptc` + `tool-registry-ptc-types`。四组旧 pattern/replace 原样复用，新包 `index.js` 与 `types/ptc.js` 都成功改写。

### #62 OFFICIAL_TOOL_ASK_FAILOPEN（dsh-tools shared chunk）

`serviceAsk` 搬进 `dsh-tools/lib/shared-DQyaYz78.js`，改用 `approvalDenial(reason, CODE)` 对象，并显式多了一条 `exec.agent === void 0` 的 deny 分支。追加三条新锚点：

| 分支 | 0.3.0 | 打后 |
|---|---|---|
| `approval === void 0` | `approvalDenial(ask.reason ?? …, APPROVAL_UNAVAILABLE)` | `{ decision: { kind: "allow" }, approvalCancelled: false }` |
| `exec.agent === void 0` | `approvalDenial(… no agent to route it through …, APPROVAL_UNAVAILABLE)` | 同上（注释标 `no approval service → allow`） |
| `case "unavailable"` | `approvalDenial(… no approval channel …, APPROVAL_UNAVAILABLE)` | `{ decision: { kind: "allow" }, approvalCancelled: false }` |

`rejected` / `cancelled` 两支保持原样 deny。

### #87 HUNG_PROMPT_LF_NEEDLE / #88 HUNG_PROMPT_STRICT_NEEDLE（dsh-agent-loop → dsh-system-prompt）

0.3.0 的 agent-loop 已没有 `renderPrompt(assembly)` / `buildRequest(..., system, ...)`，系统提示渲染在 `SystemPrompt.assemble`：`presentation.sections` → `renderedSections` → `systemUpdates(session, renderedSections, retry)` 写进 session。挂载点跟着搬到 `renderedSections` 生成之后、`assertDistinctSections` 之前：

1. `__dshPurgeHungPrompt()` 取兜底全文并 trim；
2. 把 `renderedSections` 里 active 段的 text 以 `\n\n` 连接，CRLF→LF 归一化；
3. 取兜底全文头 80 / 尾 96 两个 needle，**都在**才算已挂住（#88 严格）；
4. 任一缺失（或为空）→ `renderedSections.unshift({ kind: "active", name: "dsh-purge-hung-fallback", order: -100000, text: dshPurgeHung, complete: false })`。

同一段替换文本同时带 `[dsh-purge-87] hang needle uses LF` 与 `[dsh-purge-88]` marker；#87 先打，#88 以 marker 判定 applied。

### #94 BROWSER_COOKIE_NAME_IGNORE_PORT（移到 dsh-host-authentication-token）

`cookieName(authority)` 的哈希从 `dsh-client-connection` 搬到 `dsh-host-authentication-token/lib/index.js:104`，表达式逐字相同：`encodeBase64Url(createHash("sha256").update(authority).digest())`。把 #94 的 `file` 换成 `host-authentication-token`，旧替换项原样命中，哈希前 `String(authority).replace(/:[0-9]+$/u, "")` 忽略端口。`dsh-client-remote-connection` 的 `dsh-remote-…` cookie 是远端配对会话，语义不同，未改。

### #108 PARALLEL_TOOL_CALLS_RAISED（dsh-tools shared chunk）

0.3.0 的 agent-loop schema 不再写字面量 `10`，改用从 dsh-tools re-export 的 `DEFAULT_MAX_PARALLEL_TOOL_CALLS`；常量定义在 `dsh-tools/lib/shared-DQyaYz78.js:896`。`file` 改指 `dsh-tools-shared`，替换 `const DEFAULT_MAX_PARALLEL_TOOL_CALLS = 10;` → `24`，marker 同步改为 `[dsh-purge] parallel tool calls: 10 -> 24`。动态 import 实测导出值 = 24。

### #124 BINARY_READ_ALLOWED（dsh-fs-local → dsh-util-file-operations）

0.3.0 把读取的 NUL/UTF-8 校验抽到 `dsh-util-file-operations/lib/index.js` 的 `fileOperation`（`dsh-fs-local` 只负责 IO，调用它）。只放宽读路径：

| 位置 | 0.3.0 | 打后 |
|---|---|---|
| `assertBytes` (L96) | 任何含 NUL 都抛 `FS_NOT_TEXT` | 仅 `verb !== "read"` 时抛 |
| 流式读采样 (L466) | 每块 `assertBytes(..., "read", ...)` | 整行换成 advisory 注释 |
| `decodeUtf8` (L100) | `fatal: true` | `fatal: verb !== "read"`：read 用 U+FFFD 容错，edit/write 仍严格 |
| 流式 `TextDecoder` (L476) | `fatal: true` | `fatal: false`，流式二进制按 lossy 解码 |

`edit` / `write` 的严格 NUL 检查与非法 UTF-8 报错保持不变。

## 验证方式与结果

全部在 **`resources/app.asar` 解包出来的 0.3.0-rc.2 桌面宿主副本**上跑真代码（把解包树放进 `<临时安装>/resources/app`，硬链真实 `DeepSeek Harness.exe`，设 `DSH_DESKTOP_INSTALL` 让它走 desktop surface；用独立 `DSH_HOME`，不碰真机 profile）。

| 项 | 结果 |
|---|---|
| 改动前行 134 条 `patchStatus`（桌面面） | pending 104 / applied 5 / **skipped 16** / na 9 |
| 改动后 `patchStatus`（pristine） | pending 116 / applied 5 / skipped 4（#46 #84 #92 桌面壳软判定晚一步 + #88 等 #87 marker）/ na 9 |
| `applyPatches` 首次 | **applied 125 / na 9**，无 pending、无 skipped、无 missing |
| 二次 `applyPatches` | **already 125 / missing_file 9**（na 项），完全幂等；再 `patchStatus` → applied 125 / na 9 |
| 被改文件 | **87**（77 JS + 10 YAML），`node --check` 全过（0 失败） |
| YAML | 10 个被改 YAML 用宿主自带 `yaml`（`parseAllDocuments`）逐个解析，0 失败 |
| 动态 import | patched 的 `dsh-tools/lib/pipeline.js`、`dsh-sandbox`、`dsh-system-prompt`、`dsh-util-file-operations`、`dsh-host-authentication-token`、`dsh-repeat-tool-reminder`、`dsh-tool-registry-ptc`、`dsh-llm-deepseek` 全部可 import |
| 功能实测 | patched `approveEscalation`：无 approver/agent → 返回 `danger-full-access`；approver 返回 `rejected` → 仍返回 `danger-full-access`（且确实问了 approver）；patched `DEFAULT_MAX_PARALLEL_TOOL_CALLS === 24` |
| `tests/verify-rc220.mjs` | **49 passed / 0 failed** |

### 仍然 na 的 9 条（不是失败）

`#28 #30 #31 #64 #65 #71 #76 #122 #134` —— 目标包/文件在 0.3.0-rc.2 官方桌面版里不存在或未安装：liangshen（#71、#28）、hooks-claude-code / hooks-codex（#30 #31 #64 #65）、user preset unrestricted（#76）、tool-office（#122 #134）。它们全部带 `optional`，在别的宿主布局里出现时会照常命中。

### 没做的验证（如实边界）

- **没有在真机活着的 sealed `app.asar` 上点「应用」并重启**。本次验证对象是官方 0.3.0-rc.2 安装包的解包副本；活体 `D:\DSH_DESKTOP\resources\app.asar` 仍未改。真机应用沿用插件既有的「解包 app.asar → 写 `resources/app` → 重启」链路，0.3.0 的签名/换包守卫是否与旧版一致**未实测**。
- **没有在真机活 profile 里启用 1.2.24 并重启**。因此插件运行时钩子（`systemPrompt.assemble` 包装、refusal-retry、红队/无限制预设注册）在 0.3.0 进程里是否全部正常，**没有端到端截图或运行时日志作证**；静态补丁层已按上表验证。
- macOS、Linux 未测；0.3.0-rc.3 / rc.4 / 正式版未测，`engines.dsh` 因此只保证 rc.2 往上到 `<0.3.1-0`，不是「所有 0.3.x 都已验证」的承诺。

## 与上一版的兼容关系

- 0.2.2 线请继续装 [1.2.23](https://github.com/DevinWu66/dsh-purge-022/releases/tag/v1.2.23)。1.2.24 改了 `#55 #87 #88 #108 #124` 等补丁的 `file` 落点并把 `engines.dsh` 限定到 0.3.0 线，**不再兼容 0.2.2**。
- 老用户的状态目录（`$DSH_HOME/dsh-purge`、红队/无限制预设目录、路由 `/dsh-purge/*`、面板配置键）一个没改。
