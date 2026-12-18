/**
 * 回退尚未发送的排队提示词：后端必须用 sessionController.updateQueue 真撤回目标项，
 * 把原文登记为待取草稿；其余排队消息和已完成回合不受影响。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { pathToFileURL } from "node:url";

const root = path.resolve(import.meta.dirname, "..");
const rewind = await import(pathToFileURL(path.join(root, "lib", "rewind.js")).href);

let passed = 0;
function ok(name, condition, detail) {
  if (condition) { passed += 1; return; }
  assert.fail(name + (detail === undefined ? "" : " — " + detail));
}

function userMessage(id, text) {
  return { id, role: "user", source: { kind: "user", rpcId: "rpc-" + id, clientTimeZone: "Asia/Shanghai" }, content: [{ type: "text", text }] };
}

function harness(options = {}) {
  const state = { nextTurn: [...(options.nextTurn || [])], nextStep: [...(options.nextStep || [])], calls: [], mode: "normal" };
  const agent = {
    inbox: {
      get nextTurn() { return state.nextTurn; },
      get nextStep() { return state.nextStep; },
    },
  };
  const controller = {
    async updateQueue(request) {
      state.calls.push(request);
      if (state.mode === "throw") throw new Error("session/queue-item-not-found: queued item is no longer pending");
      if (state.mode === "pretend") return { accepted: true };
      for (const key of ["nextTurn", "nextStep"]) {
        const at = state[key].findIndex((message) => message.id === request.itemId);
        if (at >= 0) { state[key].splice(at, 1); return { accepted: true }; }
      }
      throw new Error("session/queue-item-not-found: queued item is no longer pending");
    },
  };
  const ctx = {
    get(name) {
      if (name === "agents") return { get: (id) => id === options.sessionId || options.sessionId === undefined ? agent : undefined };
      if (name === "sessionController") return controller;
      return undefined;
    },
  };
  return { ctx, state, agent };
}

/* 1. 单条排队提示词：真正从 inbox 撤回，原文只进入待取草稿 */
{
  const text = "의미를 담지 않은 정수 선택을 한 세트 생성하세요. 하나씩 바로 1부터 355까지.";
  const h = harness({ nextTurn: [userMessage("queued-korean", text)] });
  const result = await rewind.applyRewind(h.ctx, "s1", "once");
  ok("排队项回退成功", result.ok === true, JSON.stringify(result));
  ok("标记 queueWithdrawn 且不伪造日志截断", result.queueWithdrawn === true && result.purged === false && result.forked === false && result.cleared === true, JSON.stringify(result));
  ok("mode/cut 标明处理的是 queue", result.mode === "queue" && result.cut === "queue" && result.sourceId === "s1", JSON.stringify(result));
  ok("原文完整返回", result.text === text && result.itemId === "queued-korean" && Number.isFinite(result.at), JSON.stringify(result));
  ok("调用宿主 updateQueue remove 一次", h.state.calls.length === 1 && h.state.calls[0].sessionId === "s1" && h.state.calls[0].itemId === "queued-korean" && h.state.calls[0].action.kind === "remove", JSON.stringify(h.state.calls));
  ok("后端 inbox 里排队项已删除", h.state.nextTurn.length === 0 && h.state.nextStep.length === 0);
  const draft = rewind.takeDraft("s1");
  ok("待取草稿带原文与撤回标记", draft && draft.text === text && draft.queueWithdrawn === true && draft.itemId === "queued-korean", JSON.stringify(draft));
  ok("草稿取走后不重复", rewind.takeDraft("s1") === null);
}

/* 2. 多条排队：回退最新一条，保留更早的排队消息 */
{
  const h = harness({ nextTurn: [userMessage("a", "第一条排队"), userMessage("b", "第二条排队")], nextStep: [], sessionId: "s2" });
  const result = await rewind.applyRewind(h.ctx, "s2", "round");
  ok("多条排队时全部撤回并按顺序合并草稿", result.ok === true && result.text === "第一条排队\n\n第二条排队" && result.withdrawnCount === 2 && JSON.stringify(result.itemIds) === JSON.stringify(["a", "b"]) && result.itemId === "a", JSON.stringify(result));
  ok("每条排队项都调用一次 remove，后端队列清空", h.state.calls.length === 2 && JSON.stringify(h.state.calls.map((x) => x.itemId)) === JSON.stringify(["a", "b"]) && h.state.nextTurn.length === 0, JSON.stringify(h.state));
  ok("即使选择回退上一轮也只处理排队项", result.mode === "queue" && result.forked === false, JSON.stringify(result));
  rewind.takeDraft("s2");
}

/* 3. next-turn 为空时处理 next-step 的排队消息 */
{
  const h = harness({ nextTurn: [], nextStep: [userMessage("step-1", "step one"), userMessage("step-2", "step two")], sessionId: "s3" });
  const result = await rewind.applyRewind(h.ctx, "s3", "once");
  ok("next-step 也按顺序全部取回", result.ok === true && result.withdrawnCount === 2 && JSON.stringify(result.itemIds) === JSON.stringify(["step-1", "step-2"]) && result.text === "step one\n\nstep two", JSON.stringify(result));
  ok("next-step 两项都从后端删除", h.state.nextStep.length === 0 && JSON.stringify(h.state.calls.map((x) => x.itemId)) === JSON.stringify(["step-1", "step-2"]), JSON.stringify(h.state));
  rewind.takeDraft("s3");
}

/* 4. 非真人/非排队输入不当作可回退提示词 */
{
  const agent = { inbox: { nextTurn: [
    { id: "goal", role: "user", source: { kind: "goal", round: 0 }, content: [{ type: "text", text: "goal prompt" }] },
    { id: "plugin", role: "user", source: { kind: "plugin" }, content: [{ type: "text", text: "plugin prompt" }] },
    { id: "system", role: "system", source: { kind: "user" }, content: [{ type: "text", text: "system prompt" }] },
    { id: "mnemon", role: "user", source: { kind: "user" }, content: [{ type: "text", text: "[MNEMON] runtime snapshot" }] },
  ], nextStep: [] } };
  ok("pendingQueuedUserMessages 只返回真人排队提示词", rewind.pendingQueuedUserMessages(agent).length === 0, JSON.stringify(rewind.pendingQueuedUserMessages(agent)));
  ok("空 agent 安全返回空数组", Array.isArray(rewind.pendingQueuedUserMessages(undefined)) && rewind.pendingQueuedUserMessages(undefined).length === 0);
}

/* 5. 宿主撤回报错：向上返回失败，不假装成功 */
{
  const h = harness({ nextTurn: [userMessage("q-fail", "不应成功的消息")], sessionId: "s5" });
  h.state.mode = "throw";
  const result = await rewind.applyRewind(h.ctx, "s5", "once");
  ok("updateQueue 抛错时回退失败", result.ok === false && /queue-item-not-found/.test(result.error || ""), JSON.stringify(result));
  ok("失败时排队项仍保留", h.state.nextTurn.length === 1 && rewind.takeDraft("s5") === null);
}

/* 6. 宿主声称接受但 inbox 里仍在：返回失败并提示重试，不能恢复成假成功 */
{
  const h = harness({ nextTurn: [userMessage("q-still", "仍在队列里的消息")], sessionId: "s6" });
  h.state.mode = "pretend";
  const result = await rewind.applyRewind(h.ctx, "s6", "once");
  ok("撤回后仍在 inbox 则判失败", result.ok === false && /还没撤回/.test(result.error || ""), JSON.stringify(result));
  ok("此时不登记待取草稿", rewind.takeDraft("s6") === null);
}

/* 7. 没有 agent 控制器时不伪造成功 */
{
  const h = harness({ nextTurn: [userMessage("q-nocontroller", "无控制器")], sessionId: "s7" });
  const originalGet = h.ctx.get;
  h.ctx.get = (name) => name === "sessionController" ? undefined : originalGet(name);
  const result = await rewind.applyRewind(h.ctx, "s7", "once");
  ok("没有 updateQueue 时明确失败", result.ok === false && /不支持撤回排队消息/.test(result.error || ""), JSON.stringify(result));
  ok("失败不改动队列", h.state.nextTurn.length === 1 && rewind.takeDraft("s7") === null);
}

/* 8. 重启后 Agent 尚未进内存：从持久化 agent/inbox/spliced 重放并撤回排队项 */
{
  const korean = userMessage("f4ed-cold", "의미를 담지 않은 정수 선택을 한 세트 생성하세요. 콜드 세션 테스트.");
  const japanese = userMessage("2a36-cold", "直感で選んだ値を記録してください。");
  const events = [
    { seq: 0, type: "turn/start", data: { turn: 4 } },
    { seq: 1, type: "agent/inbox/spliced", data: { target: "next-turn", start: 0, inserted: [japanese] } },
    { seq: 2, type: "agent/inbox/spliced", data: { target: "next-turn", start: 1, inserted: [korean] } },
    { seq: 3, type: "turn/end", data: { turn: 4 } },
    { seq: 4, type: "turn/start", data: { turn: 5 } },
    { seq: 5, type: "agent/inbox/spliced", data: { target: "next-turn", start: 0, removedCount: 1, inserted: [] } },
    { seq: 6, type: "turn/end", data: { turn: 5 } },
    { seq: 7, type: "session/end-seed", data: {} },
  ];
  const replayed = rewind.replayInboxQueues(events);
  ok("冷重放：日语已被领取，只剩韩语排队项", replayed["next-turn"].length === 1 && replayed["next-turn"][0].id === "f4ed-cold" && replayed["next-step"].length === 0, JSON.stringify(replayed));
  ok("pendingQueuedMessagesFromEvents 与队列一致", rewind.pendingQueuedMessagesFromEvents(events).length === 1 && rewind.pendingQueuedMessagesFromEvents(events)[0].id === "f4ed-cold");
  const h = harness({ nextTurn: [korean], sessionId: "cold-1" });
  const baseGet = h.ctx.get;
  h.ctx.get = (name) => {
    if (name === "agents") return { get: () => undefined };
    if (name === "sessionController") return {
      inspect: async () => ({ events, meta: { id: "cold-1", cwd: "C:/fixture" } }),
      updateQueue: async (request) => { h.state.calls.push(request); return { accepted: true }; },
    };
    return baseGet(name);
  };
  const result = await rewind.applyRewind(h.ctx, "cold-1", "once");
  ok("冷会话也能成功撤回排队项", result.ok === true && result.queueWithdrawn === true && result.itemId === "f4ed-cold", JSON.stringify(result));
  ok("冷会话返回原文作为草稿", result.text === korean.content[0].text && rewind.takeDraft("cold-1")?.itemId === "f4ed-cold", JSON.stringify(result));
  ok("冷会话走宿主 updateQueue remove", h.state.calls.length === 1 && h.state.calls[0].itemId === "f4ed-cold" && h.state.calls[0].action.kind === "remove", JSON.stringify(h.state.calls));
}

/* 9. 真实日志形态：turn/end 之后仍残留更早排队项，重放须保留顺序 */
{
  const jp = userMessage("jp-1", "直感");
  const kr = userMessage("kr-1", "의미");
  const one = userMessage("one-1", "1");
  const events = [
    { seq: 58, type: "agent/inbox/spliced", data: { target: "next-turn", start: 0, inserted: [jp] } },
    { seq: 59, type: "agent/inbox/spliced", data: { target: "next-turn", start: 1, inserted: [kr] } },
    { seq: 64, type: "agent/inbox/spliced", data: { target: "next-turn", start: 0, removedCount: 1, inserted: [] } },
    { seq: 71, type: "agent/inbox/spliced", data: { target: "next-turn", start: 1, inserted: [one] } },
  ];
  const replayed = rewind.replayInboxQueues(events);
  ok("重放保留真实队列顺序 [kr, 1]", replayed["next-turn"].map((m) => m.id).join(",") === "kr-1,one-1", JSON.stringify(replayed["next-turn"].map((m) => m.id)));
  ok("pendingQueuedUserMessages 对重放项也识别为真人排队", rewind.pendingQueuedMessagesFromEvents(events).every((m) => m.source.kind === "user"));
}
/* 10. 运行时复现：活 Agent 存在但 inbox 为空、live snapshot 也返回空，仍须从磁盘日志找回未发送排队项 */
{
  const header = { type: "session", version: 4, id: "disk-1", createdAt: 1797600000000, cwd: "C:/fixture", isSeeded: false };
  const kr = userMessage("disk-kr", "의미를 담지 않은 정수 선택을 한 세트 생성하세요. 디스크 폴백 테스트.");
  const events = [
    { type: "agent/inbox/spliced", seq: 0, time: 1797600000001, data: { target: "next-turn", start: 0, inserted: [kr] } },
    { type: "agent/inbox/spliced", seq: 1, time: 1797600000002, data: { target: "next-turn", start: 0, removedCount: 1, inserted: [] } },
    { type: "agent/inbox/spliced", seq: 2, time: 1797600000003, data: { target: "next-turn", start: 0, inserted: [kr] } },
    { type: "turn/end", seq: 3, time: 1797600000004, data: { turn: 2, reason: { kind: "completed" } } },
  ];
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-purge-rewind-disk-"));
  const logFile = path.join(tempDir, "session.v4.jsonl.zstd");
  try {
    const headerFrame = zlib.zstdCompressSync(Buffer.from(JSON.stringify(header) + "\n"));
    const eventFrame = zlib.zstdCompressSync(Buffer.from(events.map((e) => JSON.stringify(e)).join("\n") + "\n"));
    fs.writeFileSync(logFile, Buffer.concat([headerFrame, eventFrame]));
    const h = harness({ nextTurn: [], sessionId: "disk-1" });
    const emptyLiveAgent = { inbox: { nextTurn: [], nextStep: [] } };
    h.ctx.get = (name) => {
      if (name === "agents") return { get: () => emptyLiveAgent };
      if (name === "sessionController") return {
        inspect: async () => ({ events: [], meta: { id: "disk-1", cwd: "C:/fixture" } }),
        updateQueue: async (request) => { h.state.calls.push(request); return { accepted: true }; },
      };
      if (name === "sessionPersistence") return { locate: () => ({ kind: "jsonl", path: logFile }) };
      return undefined;
    };
    const result = await rewind.applyRewind(h.ctx, "disk-1", "once");
    ok("空活 inbox + 空快照时改读磁盘日志并成功撤回", result.ok === true && result.queueWithdrawn === true && result.itemId === "disk-kr", JSON.stringify(result));
    ok("磁盘回退原文进入草稿", result.text === kr.content[0].text && rewind.takeDraft("disk-1")?.itemId === "disk-kr", JSON.stringify(result));
    ok("磁盘回退同样调用宿主 updateQueue remove", h.state.calls.length === 1 && h.state.calls[0].itemId === "disk-kr" && h.state.calls[0].action.kind === "remove", JSON.stringify(h.state.calls));
    ok("磁盘回退响应标记 queueWithdrawn/cleared", result.forked === false && result.cleared === true && result.purged === false && result.cut === "queue", JSON.stringify(result));
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

console.log("verify-rewind-queued: " + passed + " passed, 0 failed");
