# 1.2.22 — 回退变成真删除

## 一句话

回退现在会**改写会话日志文件本身**，把回退点之后的记录从磁盘上抹掉。换台设备、换个客户端、直接打开 `session.v4.jsonl.zstd` 都看不到了。

## 你遇到的问题

你说：「回退功能没有实现真正的回退，只是在页面不显示了，底层或者在其他设备远控还是可以看到回退的对话」。

说得对。1.2.18 走的是宿主自带的 `surfaceOp: replace`：

```js
session.append("user/message", { id: `rewind-...`, role: "user", content: [] },
  { surfaceOp: { op: "replace", startSeq, endSeq }, sourceEventSeqs: shadowed });
```

这条事件的语义是「**视图**上把 `startSeq..endSeq` 这一段折叠掉」。原始事件一条都没删，全都还躺在 `session.v4.jsonl.zstd` 里。宿主读日志时按这条标记重建画面，所以当前客户端看起来是真的没了 —— 但文件里还在。

## 上游那个仓库也是这么做的

你给的 `https://github.com/mmparko/dsh-purge` 我拉下来了。它的 `lib/rewind.js` 是 **645 行、20,787 字节**，和我们项目 2026-11-13 的首次提交（`767624a`）**逐字节完全相同**：

```
$ diff /tmp/ours-first.js /tmp/up-rewind.js
=== 与第一版完全相同 ===
```

它里面的 `clearModelHistory()` 就是上面那段 `surfaceOp: replace`。整个仓库 122 个文件里 `grep -i "rewind|undo|revert"` 只命中 `lib/rewind.js` 一个，客户端 `client.js` 里 `grep -c "surfaceOp"` 返回 **0**。

所以它同样做不到真删 —— 这不是我们实现的问题，是「只打标记」这条路的天花板。要做真回退，只能改文件。

## 1.2.22 怎么做

宿主的日志格式刚好允许这么做。

`dsh-session-persistence-jsonl` 写的是**多帧拼接的 zstd**：

- 第 0 帧只装 header 一行；
- 其后每帧装一批事件行（每批条数不固定）；
- 每帧独立可解压、各自带 checksum。

所以「按 seq 截断」＝ 找到最后一条要保留的事件所在帧，把文件截到那一帧的末尾。截断点天然落在帧边界上，剩下的前半段仍是一个完整合法的日志 —— 不需要重写整个文件。

新增 `lib/rewind-truncate.js`（7.5 KB）：

| 函数 | 作用 |
|---|---|
| `splitZstdFrames(buf)` | 按 magic `28 B5 2F FD` 切帧 |
| `decodeSessionLog(buf)` | 解成 `{ headerLine, events, frames }` |
| `planTruncation(buf, keepThroughSeq)` | 单遍扫帧找截断点，遇到「这一帧第一条已经超过回退点」就停 |
| `truncateSessionLog(path, seq, {backup})` | 原子替换（同目录临时文件 + rename） |
| `purgeProjectionCache(home, id)` | 删掉 `session_projcache` 里那条缓存 |

`lib/rewind.js` 新增 `physicalRewind()`，五步：

1. **校验磁盘已追平内存** —— 末条 seq 不一致就拒绝（否则截断会在日志里留洞）；
2. **摘掉活会话与 agent** —— 先 `await writer.close()`（这一步会 drain 缓冲再放锁），再 `sessions.detachEntered(entry)`；
3. **等文件句柄真的放开** —— rename 探测，最多 2 秒；
4. **截断** —— 默认 `backup: false`，留了备份等于没删；
5. **清投影缓存**。

`doRewindOneSession` 改成物理截断优先；磁盘改不动才退回打标记（并且会明确告诉你这次只是折叠）。

## 关键的安全边界

摘要会被截断，所以这里写清楚：

- **先校验再动手。** 磁盘末条 seq 和内存末条 seq 不一致时直接返回失败，不动文件。
- **原子替换。** 临时文件写好再 rename，中途被中断原文件不受影响。
- **摘掉会话之后不再退回打标记。** 那时写不进去标记，直接报错让客户端重开（文件没动，数据完好）。
- **默认不留备份。** 想留就传 `{ backup: true }`，文件名带 `.before-rewind-<时间戳>`。

## 客户端也改了

磁盘截断后，客户端手里还留着旧窗口（旧事件 + 旧 `baseSeq`）。`client.js` 的 `openRewoundSession()` 新增：

```js
if (purged) {
  const face = sessions.sessionOf(sessions.scope(sessionId));
  if (face && typeof face.resync === "function") await face.resync();
}
```

`resync()` 是宿主自己的方法（`dsh-api-session-controller/lib/types/client/sessions/session.js:509`）：dispose 旧的 history 流、把 `openState` 打回 `cold`、再从盘上冷读。不做这一步界面还会显示已经删掉的内容。

## 验证

新增 `tests/verify-rc219.mjs`：**48 项**。覆盖解码、帧边界截断、帧中间截断、幂等、截到 0、超过全部事件、备份开关、缓存清理，以及「被删内容的明文在文件里搜不到」。

用**宿主自己的 `Session` 类**验收截断结果 —— 在 30% / 50% / 77% / 95% 四个位置各截一次，每次都能被装回去：

```
[对照] 原样装载 OK | seq 1722 | surface 238 | derived 236
[截断 30%] cut=516  bytes 1514242->589154  | 装载 OK seq=518  surface=85  derived=84
[截断 50%] cut=861  bytes 1514242->837879  | 装载 OK seq=863  surface=191 derived=190
[截断 77%] cut=1325 bytes 1514242->1216509 | 装载 OK seq=1327 surface=329 derived=328
[截断 95%] cut=1635 bytes 1514242->1478791 | 装载 OK seq=1637 surface=211 derived=209
```

大会话（24 MB / 3 万条 / 1.68 万帧）实测：解码 1.3 秒、截断 0.8 秒。

**明文残留检查**：截断后在文件字节里搜被删的那段正文 —— `false`。解压后的历史里搜 —— 也是 `false`。

全量测试 11 组 **960 项 0 失败**。

## 没做的

- **不重写整个文件**。截断点落在帧边界上就不重压；只有回退点正好在一帧中间时，才把那一帧的前半段重压一次。
- **不动 `workspace.json`** 和会话列表 —— 会话号不变，不新建、不归档。
- **不改宿主的日志格式**，也不 hook 它的读写。

## 安装

```bash
# 已经装好的，等宿主重启后生效；手动装：
pnpm add -D ~/.dsh/profiles/desktop/.local-packages/dsh-purge-022-1.2.22.tgz --offline
```

## 回滚

1.2.21 的包还在 `.local-packages/` 里，把 `dependencies["dsh-purge-022"]` 指回它再 `pnpm install --offline --force` 即可。日志文件本身不会被降级破坏 —— 截断是不可逆的，但格式没变，任何版本都能读。
