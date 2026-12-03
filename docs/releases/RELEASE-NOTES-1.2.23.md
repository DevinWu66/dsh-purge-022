# dsh-purge 1.2.23

一句话：修剪预算从 50000 降回 16384，仓库迁到 `DevinWu66`。

## 为什么改修剪预算

1.2.7 的 #127 把工具结果修剪阈值从出厂的 8192/4096/1024 抬到 50000/32768/8192，目的是别把长输出裁成碎渣。当时没算过它对上游缓存的影响。

抬高的代价是：单条工具结果长期占住几十 KB，历史被推过上游的缓存深度（实测约 102K tokens），**超出部分每一轮都按原价重算**。

实测数据（`session-c813cc7c`，6684K 字符工具结果）：

| 项 | 数值 |
|---|---|
| >8K 的工具结果 | 59 条，共 1798K 字符 |
| 按出厂阈值裁能省 | 1326K 字符 ≈ **617K tokens** |
| `input ≤ 102K` 的平均命中 | **95.0%**（n=61） |
| `input > 102K` 的平均命中 | **74.2%**（n=746） |

现在降到 16384/8192/2048 —— 与 #19 的 `DEFAULTS` 一致，长输出仍比出厂多留一倍，但不会无限膨胀。

补丁带 50000 → 16384 的迁移条目，装过 1.2.7–1.2.22 的机器会被自动降回来。

## 为什么迁账号

旧账号 `devin667` 被封（GitHub 申诉中），中途用过 `Luckinchan7`，现在统一到 `DevinWu66`。

改了 51 处，全部是「当前指向」：

| 文件 | 处数 | 内容 |
|---|---|---|
| `lib/update.js` | 2 | `REPO` 常量、报错示例文案 |
| `lib/redteam/ui.js` | 1 | `githubRepoOf()` 兜底 |
| `client.js` | 2 | `welcome.repo` 中英各一 |
| `package.json` | 6 | `repository` / `homepage` / `bugs` / `publishConfig` |
| `README.md` | 16 | badge、链接、安装命令、更新源说明 |
| `README.zh-CN.md` | 12 | 同上 |
| `tests/verify-rc216.mjs` | 10 | 断言基线 |
| `docs/CHANGELOG.md` | 2 | 本版说明 |

`docs/releases/RELEASE-NOTES-1.2.5.md` / `1.2.6.md` / `1.2.20.md` / `1.2.21.md` 里还留着 `Luckinchan7` —— 那是**历史发行记录**，当时确实发在那个账号，不改。

## 内部标识一个没动

| 项 | 值 |
|---|---|
| 配置目录 | `$DSH_HOME/dsh-purge` |
| 路由 | `/dsh-purge/*` |
| npm 包名 | `dsh-purge-022` |
| Cordis section 名 | 原样 |

这样老用户的 `tuning.json` / `unpacked-asar.json` / `refusal-log.jsonl` 不会失联。

## 装了会怎样

- **面板**：版本号显示 1.2.23，「已写入」条数不变（119 条，与 1.2.22 相同）。
- **修剪预算**：重开客户端后 `cordis.patch.yml` 的 `thresholdChars` 是 16384。已经在 50000 的机器会被迁移条目降回来。
- **更新检查**：指向 `DevinWu66/dsh-purge-022`。仓库刚建，第一次检查会报「读不到」，这是正常的 —— 推上去就好了。

## 自检

```
tests/verify-rc217.mjs   597 项全过
tests/verify-rc218.mjs    52 项全过
tests/verify-rc219.mjs    48 项全过
tests/verify-rc216.mjs   除「默认源可读」外全过（仓库还没推）
```

## 回滚

```bash
git revert <this-commit>
# 或
pnpm install dsh-purge-022@1.2.22 --force
```

修剪预算想回 50000：改 `lib/limits.js` 里 #127 的 `replace`，重跑「应用补丁」。
