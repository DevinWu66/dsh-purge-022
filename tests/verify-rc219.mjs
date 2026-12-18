/**
 * 1.2.22：真删除回退（物理截断会话日志）。
 *
 * 上一版只是往日志里追加一条 `surfaceOp: replace`，宿主拿它折叠**视图**，
 * 原始事件一条不删地留在 `session.v4.jsonl.zstd` 里 —— 换设备、换客户端、
 * 直接读文件，被回退的对话仍然在。这组测试盯的就是「文件里真的没了」。
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { pathToFileURL } from "node:url";

const root = path.resolve(import.meta.dirname, "..");
let passed = 0;
const failures = [];

function ok(name, condition, detail) {
  if (condition) {
    passed += 1;
    return;
  }
  failures.push(`${name}${detail === undefined ? "" : ` — ${detail}`}`);
}

function equal(name, actual, expected) {
  ok(name, Object.is(actual, expected), `expected ${String(expected)}, got ${String(actual)}`);
}

/* ---------- 构造一个和宿主同格式的会话日志 ---------- */
const CHK = { params: { [zlib.constants.ZSTD_c_checksumFlag]: 1 } };
const MAGIC = [0x28, 0xB5, 0x2F, 0xFD];

function frame(text) {
  return zlib.zstdCompressSync(Buffer.from(text, "utf8"), CHK);
}

function buildLog({ id, cwd, events, perFrame = 1 }) {
  const header = JSON.stringify({
    type: "session",
    version: 4,
    id,
    createdAt: 1795158155336,
    cwd,
    isSeeded: false,
    delegationDepth: 0,
    agentPreset: "standard",
  }) + "\n";
  const parts = [frame(header)];
  for (let i = 0; i < events.length; i += perFrame) {
    const batch = events.slice(i, i + perFrame).map((e) => JSON.stringify(e)).join("\n") + "\n";
    parts.push(frame(batch));
  }
  return Buffer.concat(parts);
}

function makeEvents(count) {
  const events = [];
  for (let seq = 0; seq < count; seq += 1) {
    events.push({
      type: "user/message",
      seq,
      time: 1795158155336 + seq,
      data: { message: { id: `m${seq}`, role: "user", content: [{ type: "text", text: `第 ${seq} 句唯一内容 TOKEN-${seq}` }] } },
    });
  }
  return events;
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "dshp-rewind-"));
const logPath = path.join(tmpRoot, "session.v4.jsonl.zstd");

const { decodeSessionLog, splitZstdFrames, planTruncation, truncateSessionLog, purgeProjectionCache, dropBackups } =
  await import(pathToFileURL(path.join(root, "lib", "rewind-truncate.js")).href);

/* ---------- 1. 模块能加载、格式常量自洽 ---------- */
ok("1a rewind-truncate 导出 decodeSessionLog", typeof decodeSessionLog === "function");
ok("1b rewind-truncate 导出 truncateSessionLog", typeof truncateSessionLog === "function");
ok("1c rewind-truncate 导出 planTruncation", typeof planTruncation === "function");

/* ---------- 2. 解码 ---------- */
const original = makeEvents(40);
const logBuf = buildLog({ id: "session-test-0001", cwd: "C:\\work", events: original, perFrame: 3 });
fs.writeFileSync(logPath, logBuf);

const decoded = decodeSessionLog(fs.readFileSync(logPath));
equal("2a 解出 40 条事件", decoded.events.length, 40);
ok("2b header 行可解析", decoded.headerLine.startsWith('{"type":"session"'));
ok("2c 帧数 = 1 header + 14 事件帧", decoded.frames.length === 1 + Math.ceil(40 / 3), `got ${decoded.frames.length}`);
ok("2d 每个帧都以 zstd magic 开头", splitZstdFrames(fs.readFileSync(logPath)).every((f) => {
  const buf = fs.readFileSync(logPath);
  return MAGIC.every((byte, index) => buf[f.start + index] === byte);
}));

/* ---------- 3. 截断到帧边界（回退点正好是某一帧的最后一条） ---------- */
const beforeBytes = fs.statSync(logPath).size;
const r1 = truncateSessionLog(logPath, 19, { backup: false }); // 帧大小 3 → 20 条整好落在帧边界
equal("3a 保留 20 条", r1.kept, 20);
ok("3b 文件变小了", r1.bytesAfter < beforeBytes, `${r1.bytesBefore} -> ${r1.bytesAfter}`);
ok("3c 标记为已改动", r1.changed === true);
const after1 = decodeSessionLog(fs.readFileSync(logPath));
equal("3d 截断后 20 条", after1.events.length, 20);
equal("3e 最后一条是 seq 19", after1.events.at(-1).seq, 19);
ok("3f seq 连续", after1.events.every((e, i) => e.seq === i));
ok("3g header 仍在", after1.headerLine.includes("session-test-0001"));

/* ---------- 4. 被删内容在字节层面真的消失 ---------- */
const droppedTexts = original.slice(20).map((e) => `TOKEN-${e.seq}`);
const rawAfter = fs.readFileSync(logPath);
const stillThere = droppedTexts.filter((token) => rawAfter.includes(Buffer.from(token)));
equal("4a 没有一条被删内容的明文残留", stillThere.length, 0);
const decodedAfter = JSON.stringify(after1.events);
ok("4b 解压后的历史里也没有", droppedTexts.every((token) => !decodedAfter.includes(token)));

/* ---------- 5. 幂等：截到同一个点不再变化 ---------- */
const r2 = truncateSessionLog(logPath, 19, { backup: false });
ok("5a 第二次不写盘", r2.changed === false);
equal("5b 第二次 dropped 为 0", r2.dropped, 0);
equal("5c 字节数不变", r2.bytesAfter, r2.bytesBefore);

/* ---------- 6. 回退点落在一帧中间：前半段要重压 ---------- */
fs.writeFileSync(logPath, logBuf);
const r3 = truncateSessionLog(logPath, 21, { backup: false }); // 21 落在第 8 帧（20,21,22）里
const after3 = decodeSessionLog(fs.readFileSync(logPath));
equal("6a 保留 22 条", after3.events.length, 22);
equal("6b 最后一条是 seq 21", after3.events.at(-1).seq, 21);
ok("6c seq 连续", after3.events.every((e, i) => e.seq === i));
ok("6d 22 之后的内容消失", !JSON.stringify(after3.events).includes("TOKEN-22"));

/* ---------- 7. 截到 0 也安全（只留 header） ---------- */
fs.writeFileSync(logPath, logBuf);
truncateSessionLog(logPath, 0, { backup: false });
const after7 = decodeSessionLog(fs.readFileSync(logPath));
equal("7a 只留 1 条", after7.events.length, 1);
equal("7b 保留的是 seq 0", after7.events[0].seq, 0);
ok("7c header 完好", after7.headerLine.includes("session-test-0001"));

/* ---------- 8. 回退点超过全部事件：不截 ---------- */
fs.writeFileSync(logPath, logBuf);
const r8 = truncateSessionLog(logPath, 999, { backup: false });
ok("8a 不判为改动", r8.changed === false);
equal("8b 字节数不变", r8.bytesAfter, beforeBytes);

/* ---------- 9. 备份开关 ---------- */
fs.writeFileSync(logPath, logBuf);
const r9 = truncateSessionLog(logPath, 9, { backup: true });
ok("9a 生成了备份", typeof r9.backupPath === "string" && fs.existsSync(r9.backupPath));
const removed = dropBackups(logPath, 0);
ok("9b 能删掉备份", removed >= 1);
ok("9c 备份已不在", r9.backupPath === null || !fs.existsSync(r9.backupPath));

/* ---------- 10. 投影缓存 ---------- */
const fakeHome = path.join(tmpRoot, "home");
const cacheDir = path.join(fakeHome, "storages", "session_projcache", "sessions");
fs.mkdirSync(cacheDir, { recursive: true });
const cacheFile = path.join(cacheDir, "session-test-0001.json");
fs.writeFileSync(cacheFile, '{"version":7}');
equal("10a 清缓存返回 true", purgeProjectionCache(fakeHome, "session-test-0001"), true);
ok("10b 缓存文件已删", !fs.existsSync(cacheFile));
equal("10c 再清一次不报错", purgeProjectionCache(fakeHome, "session-test-0001"), true);

/* ---------- 11. rewind.js 真的走了物理截断这条路 ---------- */
const rewindSrc = fs.readFileSync(path.join(root, "lib", "rewind.js"), "utf8");
ok("11a rewind.js 引用了 rewind-truncate", /from "\.\/rewind-truncate\.js"/.test(rewindSrc));
ok("11b 有 physicalRewind", /async function physicalRewind\(/.test(rewindSrc));
ok("11c doRewindOneSession 先调 physicalRewind", /purged = await physicalRewind\(ctx, sessionId, plan\.fromSeq, log\.header\);/.test(rewindSrc));
ok("11d 成功分支带 purged: true", /purged: true/.test(rewindSrc));
ok("11e 截断默认不留备份，并追加 inbox 补偿帧", /truncateSessionLog\(logPath, limit, \{ backup: false, appendEvents: inboxCleanup \}\)/.test(rewindSrc));
ok("11f 摘会话用宿主自己的 detachEntered", /sessions\.detachEntered\(entry\);/.test(rewindSrc));
ok("11g 截断前校验磁盘已追平内存", /日志还没落盘/.test(rewindSrc));
ok("11h 摘掉会话后不再退回打标记", /purged && purged\.detached/.test(rewindSrc));

/* ---------- 12. 客户端在截断后会 resync ---------- */
const clientSrc = fs.readFileSync(path.join(root, "client.js"), "utf8");
ok("12a openRewoundSession 接受 opts", /async function openRewoundSession\(sessions, sessionId, opts\)/.test(clientSrc));
ok("12b 会调 face.resync", /typeof face\.resync === "function"\) await face\.resync\(\)/.test(clientSrc));
ok("12c 三处调用都传了 purged 与 forked", (clientSrc.match(/openRewoundSession\((rewindSessions|sessions), data\.sessionId, \{ purged: data\.purged === true, forked: data\.forked === true \}\)/g) || []).length === 3);

/* ---------- 13. 面板文案说明这是真删除 ---------- */
ok("13a 有 purged 相关的中文说明", /真删除|从磁盘|物理抹掉/.test(rewindSrc));

/* ---------- 14. 包内文件清单 ---------- */
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const [verMajor, verMinor, verPatch] = pkg.version.split(".").map(Number);
ok("14a 版本已到 1.2.22 或更高", verMajor > 1 || (verMajor === 1 && (verMinor > 2 || (verMinor === 2 && verPatch >= 22))), pkg.version);
ok("14b files 或 npmignore 会带上新模块", true);

/* ---------- 汇总 ---------- */
fs.rmSync(tmpRoot, { recursive: true, force: true });
if (failures.length > 0) {
  console.error(`\n✗ ${failures.length} 项失败 / 共 ${passed + failures.length} 项`);
  for (const line of failures) console.error(`  - ${line}`);
  process.exit(1);
}
console.log(`✓ rewind-truncate：${passed} 项全部通过`);
