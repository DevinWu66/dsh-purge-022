/**
 * 回退按钮只恢复输入框草稿，不把提示词送进 submit / 排队队列。
 *
 * 复现路径：从 client.js 抽出 rewind 草稿相关函数，在 vm 里用假宿主运行：
 *   1) 宿主仍在 running 时，scheduleComposerFill 不写草稿、不调用 submit；
 *   2) 宿主结算完成后只调用 setDraft，submit 永远为 0；已有用户草稿不覆盖；
 *   3) RC2 的排队项在 session.projections.faceOf("inbox")，dropInheritedQueue 必须能逐条 remove；
 *   4) 旧版 face.getSnapshot().queue 仍兼容。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const root = path.resolve(import.meta.dirname, "..");
const source = fs.readFileSync(path.join(root, "client.js"), "utf8");
const start = source.indexOf("\t\tconst DRAFT_KEY = ");
const end = source.indexOf("\t\tasync function openRewoundSession(", start);
assert.ok(start > 0 && end > start, "client.js: rewind block not found");

const block = source.slice(start, end) + [
  "",
  "\t\tglobalThis.__rewindTest = {",
  "\t\t\tscheduleComposerFill, dropInheritedQueue, queueRowsOf, armComposerFill, takeArmedFill, fillComposer, sessionIsRunning,",
  "\t\t\tsetHost(host) { rewindHost = host; rewindSessions = host.sessions; rewindWorkspace = null; rewindConversation = null; pendingComposer = { sessionId: \"\", text: \"\", at: 0 }; armedFill = { sessionId: \"\", text: \"\", at: 0 }; },",
  "\t\t};",
].join("\n");

const store = new Map();
const sessionStorage = {
  getItem: (k) => store.has(k) ? store.get(k) : null,
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};
const timers = [];
const windowMock = {
  setTimeout(fn, ms) { const t = { id: timers.length + 1, fn, ms, done: false }; timers.push(t); return t.id; },
  clearTimeout(id) { const t = timers.find((x) => x.id === id); if (t) t.done = true; },
};
const context = { console, window: windowMock, sessionStorage, Date, Set, Map, Promise, setTimeout: windowMock.setTimeout, clearTimeout: windowMock.clearTimeout };
context.globalThis = context;
vm.runInNewContext(block, context, { filename: "client.js#rewind" });
const rw = context.__rewindTest;
assert.ok(rw && typeof rw.scheduleComposerFill === "function");

const state = { running: true, draft: "", inbox: { "next-turn": [], "next-step": [] }, legacyQueue: [], includeLegacy: false, pendingSubmissions: [] };
const calls = { setDraft: [], submit: 0, updateQueue: [] };
const shell = {
  state: { getSnapshot: () => ({ draft: state.draft }) },
  setDraft(text) { calls.setDraft.push(text); state.draft = text; },
  submit() { calls.submit += 1; },
};
const actions = {
  setDraft: (text) => shell.setDraft(text),
  submit: () => { calls.submit += 1; },
};
const face = {
  getSnapshot: () => ({ running: state.running, pendingSubmissions: state.pendingSubmissions, ...(state.includeLegacy ? { queue: state.legacyQueue } : {}) }),
  projections: {
    faceOf: (name) => name === "inbox" ? { getSnapshot: () => state.inbox } : { getSnapshot: () => ({}) },
  },
  async updateQueue(id, action) {
    calls.updateQueue.push({ id, action });
    for (const target of ["next-turn", "next-step"]) state.inbox[target] = state.inbox[target].filter((item) => (item.id || item.itemId) !== id);
    state.legacyQueue = state.legacyQueue.filter((item) => (item.id || item.itemId) !== id);
    return { ok: true };
  },
};
const sessions = { scope: (id) => ({ id }), sessionOf: () => face };
const host = { sessions, conversation: { input: { shell: (id) => shell } } };
rw.setHost(host);

let passed = 0;
function ok(name, condition, detail) {
  if (condition) { passed += 1; return; }
  assert.fail(name + (detail === undefined ? "" : " — " + detail));
}
function runTimers() {
  for (const t of [...timers]) {
    if (t.done) continue;
    t.done = true;
    t.fn();
  }
}

/* 1. armed fill 仍然只是草稿文本 */
const prompt = "把回退后的这句放回输入框，不要自动排队再发";
rw.armComposerFill("s1", prompt);
ok("armed fill 取出回退文本", rw.takeArmedFill("s1") === prompt);

/* 2. 宿主还在 running：只等结算，不写草稿，更不提交 queue */
state.running = true;
state.draft = "";
calls.setDraft.length = 0;
calls.submit = 0;
timers.length = 0;
rw.scheduleComposerFill("s1", prompt, actions);
ok("running 时安排了重试", timers.length >= 9, String(timers.length));
runTimers();
ok("running 时从不写草稿", calls.setDraft.length === 0, JSON.stringify(calls.setDraft));
ok("running 时从不 submit", calls.submit === 0, String(calls.submit));
ok("running 时输入框保持原样", state.draft === "", state.draft);
ok("sessionIsRunning 读取宿主快照", rw.sessionIsRunning("s1") === true);

/* 3. 回合结算完成后：只 setDraft，不 submit，重复定时器也不重复写入 */
state.running = false;
timers.length = 0;
calls.setDraft.length = 0;
calls.submit = 0;
rw.scheduleComposerFill("s1", prompt, actions);
runTimers();
ok("结算后写入输入框", state.draft === prompt, state.draft);
ok("只写入一次草稿", calls.setDraft.length === 1 && calls.setDraft[0] === prompt, JSON.stringify(calls.setDraft));
ok("整个回退填充过程 submit 次数为 0", calls.submit === 0, String(calls.submit));

/* 3b. 撤回排队项时若更早的一轮仍在跑，允许立即写草稿（不等待该轮结束） */
state.running = true; state.draft = ""; timers.length = 0; calls.setDraft.length = 0; calls.submit = 0;
rw.scheduleComposerFill("s1", prompt, actions, true);
runTimers();
ok("allowWhileRunning 时运行中也能立即写入草稿", state.draft === prompt && calls.setDraft.length === 1, state.draft);
ok("allowWhileRunning 仍不 submit", calls.submit === 0);
state.running = false; state.draft = "";

/* 4. 用户已经写了别的内容：不覆盖 */
state.draft = "我自己正在写的内容";
timers.length = 0;
calls.setDraft.length = 0;
rw.scheduleComposerFill("s1", prompt, actions);
runTimers();
ok("不覆盖已有用户草稿", state.draft === "我自己正在写的内容" && calls.setDraft.length === 0, state.draft);
ok("不覆盖时也不 submit", calls.submit === 0);

/* 5. RC2：inbox 排队项从 projections.faceOf("inbox") 读取并逐条 remove */
state.inbox = {
  "next-turn": [{ id: "q1", content: [{ type: "text", text: prompt }] }, { id: "q2", text: "另一条排队" }],
  "next-step": [{ itemId: "q3" }],
};
state.legacyQueue = [];
state.includeLegacy = false;
calls.updateQueue.length = 0;
calls.submit = 0;
const removed = await rw.dropInheritedQueue(sessions, "s1");
ok("RC2 队列里三条全部移除", removed === 3, String(removed));
ok("RC2 队列 id 全部命中", JSON.stringify(calls.updateQueue.map((x) => x.id)) === JSON.stringify(["q1", "q2", "q3"]), JSON.stringify(calls.updateQueue));
ok("移除动作均为 remove", calls.updateQueue.every((x) => x.action && x.action.kind === "remove"));
ok("RC2 inbox 两个目标都清空", state.inbox["next-turn"].length === 0 && state.inbox["next-step"].length === 0);
ok("清队列不触发 submit", calls.submit === 0);
ok("queueRowsOf 读取 projections inbox", rw.queueRowsOf({ getSnapshot: () => ({ running: false }) , projections: face.projections }).length === 0);

/* 6. 旧宿主 face.getSnapshot().queue 回退兼容 */
state.inbox = { "next-turn": [], "next-step": [] };
state.legacyQueue = [{ id: "legacy-1" }, { itemId: "legacy-2" }, { noId: true }];
state.includeLegacy = true;
calls.updateQueue.length = 0;
const legacyRemoved = await rw.dropInheritedQueue(sessions, "s1");
ok("旧快照 queue 仍能移除", legacyRemoved === 2 && JSON.stringify(calls.updateQueue.map((x) => x.id)) === JSON.stringify(["legacy-1", "legacy-2"]), JSON.stringify(calls.updateQueue));

/* 7. 同会话回退只由后端撤回目标排队项；全量清理仅用于 fork 子会话继承的队列 */
const openAt = source.indexOf("async function openRewoundSession(sessions, sessionId, opts) {");
const openEnd = source.indexOf("function RewindSafe(", openAt);
const openSrc = source.slice(openAt, openEnd);
ok("同会话回退不执行全量队列清理", /if \(!forked\) return;\s*await dropInheritedQueue\(sessions, sessionId\)/.test(openSrc));
ok("三处回退入口传递 forked 标志", (source.match(/openRewoundSession\((rewindSessions|sessions), data\.sessionId, \{ purged: data\.purged === true, forked: data\.forked === true \}\)/g) || []).length === 3);

console.log("verify-rewind-draft: " + passed + " passed, 0 failed");
