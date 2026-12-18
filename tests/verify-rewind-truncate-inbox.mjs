/**
 * 物理回退截断后 inbox 不可复活：
 * 保留前缀里的 agent/inbox/spliced 插入仍在，但“已领取”的移除 splice 位于被删尾部。
 * truncateSessionLog 必须追加补偿移除帧，使宿主重放结果为真实空队列。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { pathToFileURL } from "node:url";

const root = path.resolve(import.meta.dirname, "..");
const rewind = await import(pathToFileURL(path.join(root, "lib", "rewind.js")).href);
const truncate = await import(pathToFileURL(path.join(root, "lib", "rewind-truncate.js")).href);
let passed = 0;
function ok(name, condition, detail) {
  if (condition) { passed += 1; return; }
  assert.fail(name + (detail === undefined ? "" : " — " + detail));
}
function msg(id, text, role = "user") {
  return { id, role, source: { kind: "user", rpcId: "rpc-" + id }, content: [{ type: "text", text }] };
}

/* 1. 纯函数：保留前缀中残留两条 next-turn，生成连续 seq 的补偿取消事件 */
const kr = msg("kr", "의미를 담지 않은 정수 선택");
const one = msg("one", "1");
const prefix = [
  { type: "agent/inbox/spliced", seq: 0, time: 1, data: { target: "next-turn", start: 0, inserted: [kr] } },
  { type: "agent/inbox/spliced", seq: 1, time: 2, data: { target: "next-turn", start: 1, inserted: [one] } },
  { type: "turn/end", seq: 2, time: 3, data: { turn: 2, reason: { kind: "completed" } } },
];
ok("截断前缀重放确实会复活两条排队项", rewind.replayInboxQueues(prefix)["next-turn"].length === 2);
const cleanup = rewind.buildInboxCleanupEvents(prefix, 3, 123456);
ok("为 next-turn 生成一条批量取消帧", cleanup.length === 1 && cleanup[0].type === "agent/inbox/spliced" && cleanup[0].seq === 3 && cleanup[0].time === 123456, JSON.stringify(cleanup));
ok("取消帧移除全部两条且 seq 连续", cleanup[0].data.target === "next-turn" && cleanup[0].data.start === 0 && cleanup[0].data.removedCount === 2 && cleanup[0].data.outcome === "canceled" && Array.isArray(cleanup[0].data.inserted) && cleanup[0].data.inserted.length === 0, JSON.stringify(cleanup[0]));
const repaired = rewind.replayInboxQueues([...prefix, ...cleanup]);
ok("追加补偿帧后重放队列为空", repaired["next-turn"].length === 0 && repaired["next-step"].length === 0, JSON.stringify(repaired));
ok("空队列不产生补偿事件", rewind.buildInboxCleanupEvents([...prefix, ...cleanup], 4).length === 0);

/* 2. next-step 与 next-turn 同时有残留：先清 next-step，再清 next-turn，seq 依次递增 */
{
  const step = msg("step", "steer");
  const events = [
    { type: "agent/inbox/spliced", seq: 0, time: 1, data: { target: "next-turn", start: 0, inserted: [kr] } },
    { type: "agent/inbox/spliced", seq: 1, time: 2, data: { target: "next-step", start: 0, inserted: [step] } },
  ];
  const c = rewind.buildInboxCleanupEvents(events, 2, 55);
  ok("两个队列各生成一条取消帧且顺序确定", c.length === 2 && c[0].data.target === "next-step" && c[0].seq === 2 && c[1].data.target === "next-turn" && c[1].seq === 3, JSON.stringify(c));
  ok("两帧补偿后两个队列均空", Object.values(rewind.replayInboxQueues([...events, ...c])).every((q) => q.length === 0));
}

/* 3. 文件级：真实 zstd 日志截断 + 追加帧后仍可解码、seq 连续、队列为空 */
{
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-purge-truncate-inbox-"));
  const file = path.join(tempDir, "session.v4.jsonl.zstd");
  try {
    const header = { type: "session", version: 4, id: "truncate-1", createdAt: 1000, cwd: "C:/fixture", isSeeded: false };
    const complete = [
      { type: "agent/inbox/spliced", seq: 0, time: 1001, data: { target: "next-turn", start: 0, inserted: [kr] } },
      { type: "turn/start", seq: 1, time: 1002, data: { turn: 1 } },
      { type: "agent/inbox/spliced", seq: 2, time: 1003, data: { target: "next-turn", start: 0, removedCount: 1, inserted: [] } },
      { type: "user/message", seq: 3, time: 1004, data: kr },
      { type: "assistant/message", seq: 4, time: 1005, data: { turn: 1, step: 1, message: { role: "assistant", content: [{ type: "text", text: "old answer" }] } } },
      { type: "turn/end", seq: 5, time: 1006, data: { turn: 1, reason: { kind: "completed" } } },
    ];
    const frame = (objs) => zlib.zstdCompressSync(Buffer.from(objs.map((x) => JSON.stringify(x)).join("\n") + "\n"));
    fs.writeFileSync(file, Buffer.concat([frame([header]), frame(complete)]));
    const decodedBefore = truncate.decodeSessionLog(fs.readFileSync(file));
    ok("截断前重放队列为空（正常已领取）", rewind.replayInboxQueues(decodedBefore.events)["next-turn"].length === 0);
    /* 回退目标 turn/start seq=1 → 保留 seq<=0；原本 seq=2 的领取事件会被截掉。 */
    const keptPrefix = decodedBefore.events.filter((e) => e.seq <= 0);
    ok("只保留前缀会复活排队项（复现根因）", rewind.replayInboxQueues(keptPrefix)["next-turn"].length === 1 && rewind.replayInboxQueues(keptPrefix)["next-turn"][0].id === "kr");
    const fix = rewind.buildInboxCleanupEvents(keptPrefix, 1, 2000);
    const result = truncate.truncateSessionLog(file, 0, { backup: false, appendEvents: fix });
    ok("truncateSessionLog 报告追加了 1 条补偿事件", result.ok === true && result.appended === 1 && result.dropped === 5, JSON.stringify(result));
    const decodedAfter = truncate.decodeSessionLog(fs.readFileSync(file));
    ok("截断后只剩保留事件 + 补偿取消事件", decodedAfter.events.length === 2 && decodedAfter.events[0].seq === 0 && decodedAfter.events[1].seq === 1 && decodedAfter.events[1].data.outcome === "canceled", JSON.stringify(decodedAfter.events));
    const queuesAfter = rewind.replayInboxQueues(decodedAfter.events);
    ok("宿主 resume 重放截断日志时 inbox 为空，不再复活旧提示词", queuesAfter["next-turn"].length === 0 && queuesAfter["next-step"].length === 0, JSON.stringify(queuesAfter));
    ok("回退目标及之后内容已从文件抹掉", !decodedAfter.events.some((e) => e.type === "user/message" || e.type === "assistant/message" || (e.type === "turn/start" && e.seq === 1)));
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

/* 4. 实际故障会话前缀（d0bbbcf0 / 6cd5fa41 的形态）：截断后会复活的条目应全部被取消 */
{
  const realShape = [
    { type: "agent/inbox/spliced", seq: 5, time: 1, data: { target: "next-turn", start: 0, inserted: [msg("jp", "直感")] } },
    { type: "agent/inbox/spliced", seq: 18, time: 2, data: { target: "next-turn", start: 1, inserted: [kr] } },
    { type: "agent/inbox/spliced", seq: 24, time: 3, data: { target: "next-turn", start: 0, removedCount: 1, inserted: [] } },
    { type: "agent/inbox/spliced", seq: 31, time: 4, data: { target: "next-turn", start: 1, inserted: [one] } },
  ];
  const c = rewind.buildInboxCleanupEvents(realShape, 32, 9);
  const after = rewind.replayInboxQueues([...realShape, ...c]);
  ok("真实前缀截断到 seq31 时，韩文与旧 1 两条幽灵被一次取消", c.length === 1 && c[0].seq === 32 && c[0].data.removedCount === 2 && after["next-turn"].length === 0, JSON.stringify({ c, after }));
}

console.log("verify-rewind-truncate-inbox: " + passed + " passed, 0 failed");
