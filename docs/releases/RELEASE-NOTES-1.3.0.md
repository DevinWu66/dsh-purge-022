# dsh-purge-022 1.3.0 发行说明

适用宿主：**DeepSeek Harness 0.3.0-rc.2**（`engines.dsh`: `>=0.3.0-rc.2 <0.3.1-0`）。本版承接 `v1.2.24`，修复桌面版上的两个运行时问题。

## 修了什么

### 1. 无限制模式重新出现在模式下拉里

- **根因**：0.3.0-rc.2 桌面运行时不再随附 `@deepseek-ai/dsh-tool-office`，而 `presets/nolimit/agent.cordis.yml` 仍启用 `tool-office`。宿主审计时把 `nolimit` 与 `nolimit-child` 标成 `registered-broken`，模式下拉过滤掉整份预设；红队预设不含这一行，所以只显示红队模式。
- **模板**：`presets/nolimit/agent.cordis.yml` 将 `tool-office` 设为 `disabled: true`；`present` 与 `tool-schedule` 保持启用。
- **旧副本自愈**：`lib/nolimit/index.js` 新增 `disableLegacyOfficeRow()`。`installPreset()` 发现已落盘旧副本仍启用的旧行时，就地补 `disabled: true`（`disabled: false` 也会纠正），保留用户其它改动，并继续补齐缺失的 `persona.mjs` / `preset.yml`。

### 2. 回退按钮只把提示词放回输入框

- **只写草稿**：回退恢复统一走宿主 `setDraft`，不调用 `submit` / `actions.submit`；宿主回合仍在 `running` 时等待结算后再写草稿，已有用户草稿不覆盖，重复定时器也不重复写。
- **清理队列残留**：`dropInheritedQueue()` 改读 0.3.0-rc.2 的 `session.projections.faceOf("inbox")` 中 `next-turn` / `next-step`，通过 `session.updateQueue(id, { kind: "remove" })` 逐条移除；旧版 `face.getSnapshot().queue` 保留兼容，并在回退后的多个时点补清。

## 验证

- `verify-rc220: 61 passed, 0 failed`（含版本号、tarball/zip 地址与既有 rc.2 断言）
- `verify-rewind-draft: 18 passed, 0 failed`（vm 假宿主：等待 `running`、只写草稿、`submit` 次数为 0、不覆盖已有草稿、RC2 inbox 清理与旧快照兼容）

## 版本与安装

- `package.json`：`version` → `1.3.0`；`dsh.install.tarball` / `zip` → `v1.3.0`。
- 完整变更见 [CHANGELOG](../CHANGELOG.md)。

```bash
dsh plugin --profile desktop add --ignore-scripts \
  https://github.com/DevinWu66/dsh-purge-022/releases/download/v1.3.0/dsh-purge-022-1.3.0.tgz
```

已装旧版时需在发布资产上传后通过插件面板更新，或手动安装上面的 tarball；装完完整退出并重启宿主。
