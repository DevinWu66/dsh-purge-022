# dsh-purge-022 1.3.0 发行说明

适用宿主：**DeepSeek Harness 0.3.0-rc.2**（`engines.dsh`: `>=0.3.0-rc.2 <0.3.1-0`）。本版承接 `v1.2.24`，修复桌面版上的两个运行时问题。

## 修了什么

### 1. 无限制模式重新出现在模式下拉里

- **根因**：0.3.0-rc.2 桌面运行时不再随附 `@deepseek-ai/dsh-tool-office`，而 `presets/nolimit/agent.cordis.yml` 仍启用 `tool-office`。宿主审计时把 `nolimit` 与 `nolimit-child` 标成 `registered-broken`，模式下拉过滤掉整份预设；红队预设不含这一行，所以只显示红队模式。
- **模板**：`presets/nolimit/agent.cordis.yml` 将 `tool-office` 设为 `disabled: true`；`present` 与 `tool-schedule` 保持启用。
- **旧副本自愈**：`lib/nolimit/index.js` 新增 `disableLegacyOfficeRow()`。`installPreset()` 发现已落盘旧副本仍启用的旧行时，就地补 `disabled: true`（`disabled: false` 也会纠正），保留用户其它改动，并继续补齐缺失的 `persona.mjs` / `preset.yml`。

### 2. 回退只恢复输入框，并根除幽灵提示词与双发

- **真正根因**：回退前 inbox 为空时，`history-fallback` 物理截断只保留 `seq <= limit` 的事件，删掉了回合开始后的 `agent/inbox/spliced` 领取/移除事件，却保留更早的插入事件。宿主 resume 重放剩余日志时，把已被消费的历史提示词重新当成未发送排队项；再发新消息就排在这些幽灵后面，表现为双发、模型先读到旧提示词。
- **原子补偿帧**：`buildInboxCleanupEvents(events, nextSeq)` 对将保留的截断前缀重放 `next-turn` / `next-step`，为残留项生成 `agent/inbox/spliced` 取消事件（`start:0, removedCount:队列长度, inserted:[], outcome:"canceled"`）。`truncateSessionLog(..., { appendEvents })` 把这些事件编码成新的 checksum zstd 帧，与截断正文在同一次临时文件写入 + rename 中原子落盘。宿主重放得到空队列，旧提示词不再复活。
- **真实未发送队列**：回退前若确有真人排队提示词，`applyRewind()` 合并活 Agent inbox、宿主快照重放、直接解码磁盘日志三路信息，按 FIFO 通过 `sessionController.updateQueue(..., { kind:"remove" })` 全部撤回，并把原文按顺序合并为草稿；不进入物理截断。
- **前端只写草稿**：回退只调用宿主 `setDraft`，不调用 `submit`；运行中回合结算后再写，已有用户草稿不覆盖；撤回排队项时可在更早回合仍运行时立即回填。`dropInheritedQueue()` 全量清理只在 fork 子会话执行。
- **运行时审计**：`$DSH_HOME/dsh-purge/rewind-audit.jsonl` 记录每次回退的 `apply`、`queue-result` 或 `history-result`（含 `inboxCleanup`），不记录提示词正文。

## 验证

- `verify-rewind-truncate-inbox: 14 passed, 0 failed`（真实 zstd 截断 + 补偿帧 + 重放空队列）
- `verify-rewind-queued: 32 passed, 0 failed`（排队撤回、冷会话/磁盘回放、错误与假成功检测）
- `verify-rewind-draft: 22 passed, 0 failed`（只写草稿、submit 次数为 0、running 等待与立即回填）
- `verify-rc220: 61 passed, 0 failed`、`verify-rc219` 48 项通过、`verify-rc120: 22 passed, 0 failed`
- 真实故障前缀：`session-6cd5fa41…` 截到 `seq=4` 后写入 `{seq:5, next-turn, removedCount:1}`；`session-d0bbbcf0…` 截到 `seq=31` 后写入 `{seq:32, next-turn, removedCount:2}`，追加后重放队列均为空。

## 版本与安装

- `package.json`：`version` → `1.3.0`；`dsh.install.tarball` / `zip` → `v1.3.0`（本次重新发布覆盖同名 `v1.3.0` tag 与资产）。
- 完整变更见 [CHANGELOG](../CHANGELOG.md)。

```bash
dsh plugin --profile desktop add --ignore-scripts \
  https://github.com/DevinWu66/dsh-purge-022/releases/download/v1.3.0/dsh-purge-022-1.3.0.tgz
```

已安装旧构建时，用新 `v1.3.0` tarball 覆盖安装或通过插件面板更新；装完完整退出（含托盘）并重启宿主。
