import nodeFs from "node:fs";

import {
  decodeSessionLog,
  dropBackups,
  locateSessionLog,
  purgeProjectionCache,
  truncateSessionLog,
} from "./rewind-truncate.js";

const DRAFT_TTL_MS = 10 * 60 * 1000;
const pendingDrafts = new Map();
let lastPending = null;
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function ignoreSettled(value) {
  Promise.resolve(value).catch(() => {});
}

function errorText(err) {
  if (!err) return "回退失败";
  if (typeof err === "string") return err;
  return err.message || err.code || String(err);
}

/** 追加一行回退审计（只记会话/排队 id/结果，不记提示词正文），便于核对运行时是否走到正确分支。 */
function auditRewind(ctx, payload) {
  try {
    const home = currentDshHome(ctx);
    if (!home) return;
    const dir = `${home}/dsh-purge`;
    nodeFs.mkdirSync(dir, { recursive: true });
    nodeFs.appendFileSync(`${dir}/rewind-audit.jsonl`, `${JSON.stringify({ at: new Date().toISOString(), ...payload })}\n`, "utf8");
  } catch { /* 审计失败不影响回退 */ }
}

function asEventList(events) {
  if (Array.isArray(events)) return events;
  if (events && typeof events[Symbol.iterator] === "function") {
    try {
      return [...events];
    } catch {
      return [];
    }
  }
  return [];
}

function service(ctx, name) {
  if (!ctx || typeof ctx.get !== "function") return undefined;
  try {
    return ctx.get(name);
  } catch {
    return undefined;
  }
}

function userTextFromContent(content) {
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  const parts = [];
  for (const block of content) {
    if (!block) continue;
    if (typeof block === "string") {
      parts.push(block);
      continue;
    }
    if (block.type === "text" || typeof block.text === "string") {
      parts.push(String(block.text ?? ""));
    }
  }
  return parts.join("").trim();
}

function userTextFromEvent(event) {
  const data = event?.data;
  return userTextFromContent(data?.content ?? data?.message?.content);
}

function isPluginDraft(text) {
  const value = String(text || "").trim();
  if (!value) return false;
  return /^\[MNEMON\]/i.test(value)
    || /MNEMON RUNTIME MEMORY SNAPSHOT/i.test(value)
    || /^MNEMON VIEW TOOLS/im.test(value);
}

function isRewindMarkerEvent(event) {
  if (!event || event.type !== "user/message") return false;
  const id = event.data?.id;
  return typeof id === "string" && id.startsWith("rewind-");
}

function isHumanUserEvent(event) {
  if (event?.type !== "user/message") return false;
  const source = event.data?.source;
  if (source?.kind === "plugin") return false;
  if (source?.kind && source.kind !== "user") return false;
  const text = userTextFromEvent(event);
  if (!text || isPluginDraft(text)) return false;
  return true;
}

/** 排队项是宿主 inbox 里的消息（role/content/source），与已落日志的 user/message 同形。 */
function queuedUserText(message) {
  const data = message?.message ?? message;
  const source = data?.source ?? message?.source;
  const kind = source?.kind;
  if (kind === "plugin") return "";
  if (kind && kind !== "user") return "";
  const role = data?.role ?? message?.role;
  if (role && role !== "user") return "";
  const text = userTextFromContent(data?.content ?? message?.content);
  if (!text || isPluginDraft(text)) return "";
  return text;
}

/** 当前还没被宿主领取的真人排队提示词（先 next-turn，后 next-step），供测试与诊断。 */
export function pendingQueuedUserMessages(agent) {
  const nextTurn = Array.isArray(agent?.inbox?.nextTurn) ? agent.inbox.nextTurn : [];
  const nextStep = Array.isArray(agent?.inbox?.nextStep) ? agent.inbox.nextStep : [];
  return [...nextTurn, ...nextStep].filter((message) => Boolean(queuedUserText(message)));
}

/**
 * 从持久化事件重放 inbox：宿主重启后会话可能还没有活 Agent，getAgent() 为空，
 * 但 agent/inbox/spliced 已经记录了排队/领取/取消，必须照样能识别出未发送的排队项。
 */
export function replayInboxQueues(events) {
  const queues = { "next-turn": [], "next-step": [] };
  for (const event of eventsInOrder(events)) {
    if (event.event?.type !== "agent/inbox/spliced") continue;
    const data = event.event.data || {};
    const target = data.target;
    const queue = queues[target];
    if (!Array.isArray(queue)) continue;
    const inserted = Array.isArray(data.inserted) ? data.inserted : [];
    const removedCount = Number.isFinite(Number(data.removedCount)) ? Number(data.removedCount) : 0;
    const rawStart = Number(data.start);
    const start = Number.isFinite(rawStart) ? Math.max(0, Math.min(Math.trunc(rawStart), queue.length)) : queue.length;
    const deleteCount = Math.max(0, Math.min(Math.trunc(removedCount), queue.length - start));
    queue.splice(start, deleteCount, ...inserted);
  }
  return queues;
}

export function pendingQueuedMessagesFromEvents(events) {
  const queues = replayInboxQueues(events);
  return [...queues["next-turn"], ...queues["next-step"]];
}

/**
 * 撤回尚未发送的真人排队提示词：通过宿主 sessionController.updateQueue 从 inbox 真删除，
 * 远端/桌面所有客户端都会同步消失；按排队顺序合并记入内存待取草稿，由当前客户端放进输入框。
 * 一次清掉全部排队项，避免旧版本留下的多条未发送提示词在下一次发送时叠加触发。
 */
async function withdrawQueuedUserMessages(ctx, controller, sessionId, messages) {
  const items = (Array.isArray(messages) ? messages : []).filter((message) => message?.id && queuedUserText(message));
  if (items.length === 0) return { ok: false, error: "没有可撤回的排队提示词" };
  if (!controller || typeof controller.updateQueue !== "function") {
    return { ok: false, error: "当前宿主不支持撤回排队消息" };
  }
  for (const message of items) {
    try {
      await controller.updateQueue({ sessionId, itemId: message.id, action: { kind: "remove" } });
    } catch (err) {
      return { ok: false, error: errorText(err) };
    }
  }
  const live = getAgent(ctx, sessionId);
  const pendingIds = new Set([
    ...(live?.inbox?.nextTurn || []),
    ...(live?.inbox?.nextStep || []),
  ].map((item) => item?.id).filter(Boolean));
  const stillPending = items.filter((message) => pendingIds.has(message.id));
  if (stillPending.length > 0) return { ok: false, error: "排队消息还没撤回，请重试" };
  const texts = items.map((message) => queuedUserText(message)).filter(Boolean);
  const text = texts.join("\n\n");
  const rec = rememberDraft(sessionId, text, sessionId, {
    cut: "queue",
    queueWithdrawn: true,
    itemId: items[0].id,
    itemIds: items.map((message) => message.id),
    withdrawnCount: items.length,
  });
  return { ok: true, archived: false, forked: false, cleared: true, purged: false, ...rec };
}

/** 这一轮真正发出去的那句。手打是 user；goal 各轮也算（含 round 0 的首轮 goal）。 */
function isRoundPromptEvent(event) {
  if (!event || event.type !== "user/message" || isRewindMarkerEvent(event)) return false;
  const source = event.data?.source;
  const kind = source?.kind;
  if (kind === "plugin") return false;
  const text = userTextFromEvent(event);
  if (!text || isPluginDraft(text)) return false;
  if (!kind || kind === "user") return true;
  if (kind === "goal") return Number.isFinite(Number(source.round)) && Number(source.round) >= 0;
  return false;
}

/** 最近一轮已经 turn/end 的边界。用 turn 窗口找提示，避免第二轮完成却退回第一句。 */
function lastClosedTurnBounds(events) {
  const list = asEventList(events);
  let endIdx = -1;
  for (let i = list.length - 1; i >= 0; i -= 1) {
    if (list[i]?.type === "turn/end") {
      endIdx = i;
      break;
    }
  }
  if (endIdx < 0) return null;
  const endEvent = list[endIdx];
  const endSeq = Number(endEvent.seq);
  const turnNum = endEvent.data?.turn;
  let floorSeq = -1;
  for (let i = 0; i < endIdx; i += 1) {
    if (list[i]?.type === "turn/end") floorSeq = Math.max(floorSeq, Number(list[i].seq));
  }
  let startSeq = -1;
  if (turnNum != null) {
    for (const e of list) {
      if (e?.type !== "turn/start" || e.data?.turn !== turnNum) continue;
      const seq = Number(e.seq);
      if (seq <= endSeq && seq > floorSeq) startSeq = seq;
    }
  }
  return { turn: turnNum, startSeq, endSeq, floorSeq };
}

function eventsInOrder(events) {
  return asEventList(events)
    .map((event, index) => ({ event, seq: Number.isFinite(Number(event?.seq)) ? Number(event.seq) : index }))
    .sort((left, right) => left.seq - right.seq);
}

function lastOpenTurn(events) {
  const list = asEventList(events);
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const type = list[i]?.type;
    if (type === "turn/start") return list[i];
    if (type === "turn/end") return null;
  }
  return null;
}

function isSubagentHeader(header) {
  if (!header) return false;
  return header.origin === "subagent" || (header.delegationDepth ?? 0) > 0;
}

export function pendingInboxInserts(events) {
  const list = Array.isArray(events) ? events : [];
  let lastEnd = -1;
  let lastStart = -1;
  for (const event of list) {
    if (event?.type === "turn/end") lastEnd = event.seq;
    if (event?.type === "turn/start") lastStart = event.seq;
  }
  const after = lastEnd >= 0 ? lastEnd : -1;
  const ids = [];
  const seen = new Set();
  for (const event of list) {
    if (!event || event.seq <= after) continue;
    if (lastStart > after && event.seq >= lastStart) continue;
    if (event.type !== "agent/inbox/spliced") continue;
    if (event.data?.target && event.data.target !== "next-turn") continue;
    for (const message of event.data?.inserted || []) {
      const id = message?.id;
      if (!id || seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
}

export function lastTurnSubagentIds(events, fromSeq = -1) {
  const list = Array.isArray(events) ? events : [];
  let floor = Number(fromSeq);
  if (!Number.isFinite(floor) || floor < 0) {
    floor = -1;
    for (let i = list.length - 1; i >= 0; i -= 1) {
      if (list[i]?.type === "turn/start") {
        floor = list[i].seq;
        break;
      }
    }
  }
  if (floor < 0) return [];
  const ids = [];
  const seen = new Set();
  for (const event of list) {
    if (!event || event.seq < floor) continue;
    if (event.type !== "subagent/catalog" && event.type !== "subagent/descriptor") continue;
    const id = event.data?.childId || event.data?.sessionId || event.data?.id;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

/**
 * 当前画面上还在的 seq 集合。节点列表缺失（或不是数组）时返回 null，
 * 表示「无法判断可见性」，调用方退回按原始日志判断的老行为。
 */
function visibleSeqSet(nodes) {
  if (!Array.isArray(nodes)) return null;
  const set = new Set();
  for (const raw of nodes) {
    const seq = Number(raw);
    if (Number.isFinite(seq)) set.add(seq);
  }
  return set;
}

/**
 * 挑出「回退一次」要撤掉的那一句。
 *
 * `options.surfaceNodes` 是当前 поверхность（`session.surface.nodes`）。**必须传**：
 * 回退过一次之后，被撤掉那一轮的提示还在原始日志里，但已经被更早的
 * `rewind-` 标记从画面上盖掉了。拿它当目标时 `cutSurfaceNodes` 会从它的 seq
 * 往后找第一个「还在画面上」的节点 —— 找到的正是那条标记本身，于是只切掉
 * 一个空标记、真正的对话一个字没动，函数却回报 `cleared: true`。
 * 界面显示回退成功、历史毫无变化，就是这个。
 */
export function planRewind(events, options = {}) {
  const ordered = eventsInOrder(events);
  const bounds = lastClosedTurnBounds(events);
  const visible = visibleSeqSet(options && options.surfaceNodes);
  const onSurface = (seq) => visible === null || visible.has(Number(seq));

  let candidates = ordered.filter((row) => isRoundPromptEvent(row.event) && onSurface(row.seq));
  if (bounds) {
    /* 优先取「最近这一轮」里的句子；那一轮的提示若已被上一条回退盖掉，
       inTurn 会是空的 —— 这时不要立刻判定失败，退到画面上最后一个可见句子。 */
    const inTurn = candidates.filter((row) => row.seq > bounds.floorSeq && row.seq <= bounds.endSeq);
    if (inTurn.length > 0) candidates = inTurn;
  }
  const last = candidates.at(-1);
  if (!last) {
    return {
      ok: false,
      error: visible !== null && visible.size > 0
        ? "这一轮的句子已经不在当前对话里了，换成「回退上一轮」或手动删改"
        : "没有可回退的上一句",
    };
  }
  const insideBounds = Boolean(bounds) && last.seq > bounds.floorSeq && last.seq <= bounds.endSeq;
  const fromSeq = insideBounds && bounds.startSeq >= 0 ? bounds.startSeq : last.seq;
  return {
    ok: true,
    mode: "input",
    text: userTextFromEvent(last.event),
    fromSeq,
  };
}

/** 回退标记只占表面位置，不能再进下一轮模型请求。 */
export function isRewindDerivedMessage(message) {
  if (!message) return true;
  const id = message.id;
  return typeof id === "string" && id.startsWith("rewind-");
}

/** 只拿掉 fromSeq 及之后的表面节点。系统提示停在节点 0 时不动它。前面连续的回退空标记一并清掉，避免下一次发送还带着上一轮。 */
export function cutSurfaceNodes(nodes, fromSeq, eventAt) {
  const list = (Array.isArray(nodes) ? nodes : []).map((seq) => Number(seq));
  const floor = Number(fromSeq);
  let startIdx = list.findIndex((seq) => Number.isFinite(floor) ? seq >= floor : true);
  if (startIdx < 0) return [];
  const lookup = typeof eventAt === "function" ? eventAt : () => null;
  if (startIdx === 0 && lookup(list[0])?.type === "system/message") startIdx = 1;
  while (startIdx > 0) {
    const prev = lookup(list[startIdx - 1]);
    if (!prev || prev.type === "system/message" || !isRewindMarkerEvent(prev)) break;
    startIdx -= 1;
  }
  if (startIdx === 0 && lookup(list[0])?.type === "system/message") startIdx = 1;
  if (startIdx >= list.length) return [];
  return list.slice(startIdx);
}

/**
 * 物理截断会连同“领取/删除 inbox 项”的 splice 一起丢掉；若只保留插入事件，宿主 resume 时会把
 * 已被消费的历史提示词重新当成未发送排队项。这里按保留前缀重放出的队列生成补偿移除事件，
 * 作为普通 agent/inbox/spliced(outcome=canceled) 帧追加在截断日志末尾，让宿主投影重建为空队列。
 */
export function buildInboxCleanupEvents(events, nextSeq, now = Date.now()) {
  const queues = replayInboxQueues(events);
  const out = [];
  let seq = Number(nextSeq);
  if (!Number.isInteger(seq) || seq < 0) throw new Error("inbox 清理事件 seq 无效");
  for (const target of ["next-step", "next-turn"]) {
    const count = queues[target].length;
    if (count === 0) continue;
    out.push({
      type: "agent/inbox/spliced",
      seq: seq++,
      time: now,
      data: { target, start: 0, removedCount: count, inserted: [], outcome: "canceled" },
    });
  }
  return out;
}

function rememberDraft(sessionId, text, parentId, extra = {}) {
  const rec = {
    sessionId,
    parentId,
    text: text || "",
    at: Date.now(),
    ...extra,
  };
  pendingDrafts.set(sessionId, rec);
  lastPending = rec;
  const now = Date.now();
  for (const [id, row] of pendingDrafts) {
    if (now - row.at > DRAFT_TTL_MS) pendingDrafts.delete(id);
  }
  return rec;
}

export function getDraft(sessionId) {
  if (!sessionId) return null;
  const rec = pendingDrafts.get(sessionId);
  if (!rec) return null;
  if (Date.now() - rec.at > DRAFT_TTL_MS) {
    pendingDrafts.delete(sessionId);
    return null;
  }
  return rec;
}

export function takeDraft(sessionId) {
  const rec = getDraft(sessionId);
  if (rec) pendingDrafts.delete(sessionId);
  return rec;
}

export function getPending() {
  if (!lastPending) return null;
  if (Date.now() - lastPending.at > DRAFT_TTL_MS) {
    lastPending = null;
    return null;
  }
  return lastPending;
}

export function lastHumanUserText(events) {
  const list = Array.isArray(events) ? events : [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    if (isHumanUserEvent(list[i])) return userTextFromEvent(list[i]);
  }
  return "";
}

export async function readLastUserText(ctx, sessionId) {
  if (!sessionId) return { ok: false, text: "", error: "没有当前会话" };
  try {
    const log = await readSessionLog(ctx, sessionId);
    return { ok: true, text: lastHumanUserText(log.events) };
  } catch (err) {
    return { ok: false, text: "", error: errorText(err) };
  }
}

function disposeObservation(observed) {
  try {
    observed?.[Symbol.dispose]?.();
  } catch {
    /* ignore */
  }
}

async function readSessionLog(ctx, sessionId) {
  const store = service(ctx, "sessions");
  const live = store?.get?.(sessionId);
  if (live?.snapshotEvents) {
    return {
      events: asEventList(live.snapshotEvents()),
      header: live.header,
      cwd: live.header?.cwd,
    };
  }

  const controller = service(ctx, "sessionController");
  if (typeof controller?.inspect === "function") {
    const inspected = await controller.inspect(sessionId);
    return {
      events: asEventList(inspected?.events),
      header: inspected?.meta || inspected?.header,
      cwd: inspected?.meta?.cwd || inspected?.header?.cwd,
    };
  }

  const query = service(ctx, "sessionQuery");
  if (typeof query?.observeSession === "function") {
    const observed = await query.observeSession(sessionId, { projectionMode: "none" });
    try {
      return {
        events: asEventList(observed?.events),
        header: observed?.header,
        cwd: observed?.header?.cwd,
      };
    } finally {
      disposeObservation(observed);
    }
  }

  throw new Error("找不到当前会话");
}

async function waitTurnClosed(ctx, sessionId, timeoutMs = 8000) {
  const started = Date.now();
  let last = await readSessionLog(ctx, sessionId);
  while (lastOpenTurn(last.events)) {
    if (Date.now() - started >= timeoutMs) {
      throw new Error("回合还在进行，请先点停止再回退");
    }
    await sleep(80);
    last = await readSessionLog(ctx, sessionId);
  }
  return last;
}

function getAgent(ctx, sessionId) {
  const agents = service(ctx, "agents");
  try {
    return agents?.get?.(sessionId) || agents?.agent?.(sessionId) || undefined;
  } catch {
    return undefined;
  }
}

/** 回退后下一句按新请求开，不要接着上一轮的 request/header series。 */
function resetRequestSeries(ctx, sessionId) {
  const agent = getAgent(ctx, sessionId);
  if (!agent) return;
  try { agent.requestHeaderLogged = false; } catch { /* ignore */ }
  try { agent.requestSurfaceGeneration = -1; } catch { /* ignore */ }
  try { agent.frozenMessages?.clear?.(); } catch { /* ignore */ }
}

/** surface replace 后强制丢掉 derive 缓存，避免仍带着被切掉的旧消息。 */
function invalidateDerivedCache(session) {
  if (!session) return;
  try { session.derived = []; } catch { /* ignore */ }
  try { session.derivedNodes = 0; } catch { /* ignore */ }
  try { session.derivedGeneration = -1; } catch { /* ignore */ }
}

/**
 * 把任意形态的 content 收敛成宿主认识的 block 数组。
 *
 * 宿主（`dsh-llm` / `dsh-llm-pi-ai`）对 content 的假设是**永远数组**：
 *   - `dsh-llm-pi-ai/lib/index.js` → `message.content.some(...)`
 *   - `dsh-llm/lib/index.js`       → `contentHasFile(message.content)` → `content.some(...)`
 * 一旦历史里留下字符串 content，**下一次请求在发出去之前**就抛
 * `TypeError: message.content.some is not a function`，界面只显示
 * 「本轮的运行失败」。而且那条畸形消息已经写进会话，后面每一轮都会再炸一次。
 *
 * 这里复制一份实现（不 import refusal-retry.js）：deriveMessages 会在每次请求前跑，
 * 是整条链路最后一个能改历史的地方，不应该为此引入一条可能循环的依赖边。
 */
function asMessageContent(content) {
  if (Array.isArray(content)) return content;
  if (typeof content === "string") return content === "" ? [] : [{ type: "text", text: content }];
  if (content === null || content === undefined) return [];
  return [{ type: "text", text: String(content) }];
}

/** @returns {{messages: any[], repaired: number}} 修好的消息与修复条数。 */
export function repairMessageShapes(messages) {
  if (!Array.isArray(messages)) return { messages: [], repaired: 0 };
  let repaired = 0;
  const out = messages.map((message) => {
    if (!message || typeof message !== "object") return message;
    if (Array.isArray(message.content)) return message;
    repaired += 1;
    return { ...message, content: asMessageContent(message.content) };
  });
  return { messages: out, repaired };
}

/* ── 体积保险丝 ────────────────────────────────────────────────────────────
   为什么必须有这一层
   ------------------
   上游（billion-context）会拒绝 DSH 自己的压缩：`dsh_compaction_refused`
   —— "bili owns compression on this lane"。也就是说 **DSH 侧的压缩 checkpoint
   永远落不了地**，历史只能靠「工具结果修剪」这一个阀门控制。
   实测一次普通会话在阀门被关掉后涨到 5394 条消息、正文 ~5.9MB，代理侧
   preflight 按 ~7.5 bytes/token 判出 ~78 万 tokens > 窗口 75 万，直接 413
   `preflight_compress_failed` 拒绝转发 —— 用户看到的是「本轮的运行失败」，
   而且每轮重发都失败，会话彻底卡死。

   这一层是**确定性**的兜底：只看这次要发出去的字节数，超预算就把最老的
   超大文本块从中间裁掉。只改派生出来的请求，不动会话里存的消息，
   所以刷新后原文仍在，不会丢数据；轮到下一轮请求时再按同样的规则裁一次。 */
const PAYLOAD_SOFT_BYTES = 2_400_000; // 超过这个总字节数才开始裁
const PAYLOAD_TARGET_BYTES = 1_600_000; // 裁到低于这个值就停手
const TOOL_RESULT_HEAD_CHARS = 4096;
const TOOL_RESULT_TAIL_CHARS = 1024;
const TRIM_MARKER = "\n\n[... dsh-purge 体积保险丝：这段工具结果过长，已裁掉中间部分 ...]\n\n";
const KEEP_RECENT_MESSAGES = 6;

function textBytesOf(content) {
  if (typeof content === "string") return Buffer.byteLength(content, "utf8");
  if (!Array.isArray(content)) return 0;
  let n = 0;
  for (const block of content) {
    if (block && block.type === "text" && typeof block.text === "string") n += Buffer.byteLength(block.text, "utf8");
  }
  return n;
}

function codePointSlice(points, from, to) {
  return points.slice(from, to).join("");
}

/** 把一条消息里最大的那个 text block 从中间裁掉。返回新消息，无需裁剪时返回 null。 */
function shrinkMessageContent(content, headChars, tailChars) {
  const blocks = Array.isArray(content) ? content : asMessageContent(content);
  let bestIdx = -1;
  let bestPoints = null;
  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i];
    if (!block || block.type !== "text" || typeof block.text !== "string") continue;
    const points = Array.from(block.text);
    if (!bestPoints || points.length > bestPoints.length) { bestIdx = i; bestPoints = points; }
  }
  if (bestIdx < 0 || !bestPoints) return null;
  if (bestPoints.length <= headChars + tailChars + Array.from(TRIM_MARKER).length) return null;
  const next = blocks.slice();
  next[bestIdx] = {
    ...blocks[bestIdx],
    text: codePointSlice(bestPoints, 0, headChars) + TRIM_MARKER + codePointSlice(bestPoints, Math.max(0, bestPoints.length - tailChars), bestPoints.length),
  };
  return next;
}

/**
 * 保证这次请求的正文不会大到被上游直接拒收。
 *
 * @param {any[]} messages 派生出来的请求消息
 * @param {{soft?:number, target?:number}} [options]
 * @returns {{messages:any[], trimmed:number, bytes:number}} 裁剪后的消息与信息
 */
export function trimOversizedHistory(messages, options = {}) {
  if (!Array.isArray(messages) || messages.length === 0) return { messages, trimmed: 0, bytes: 0 };
  const soft = Number.isFinite(options.soft) ? options.soft : PAYLOAD_SOFT_BYTES;
  const target = Number.isFinite(options.target) ? options.target : PAYLOAD_TARGET_BYTES;
  const sizes = messages.map((message) => textBytesOf(message?.content));
  let total = sizes.reduce((a, b) => a + b, 0);
  if (total <= soft) return { messages, trimmed: 0, bytes: total };

  const out = messages.slice();
  const recentFloor = Math.max(0, out.length - KEEP_RECENT_MESSAGES);
  /* system 消息一个字都不能动：那是身份/指令区，裁掉中间会让模型丢掉关键约束，
     而且它不在「对话历史」的语义里，本来也不该由体积保险丝负责。 */
  const trimmable = (message) => Boolean(message) && Boolean(message.content) && message.role !== "system";
  let trimmed = 0;
  /* 从最老的开始裁 —— 最近几轮是模型正在推理的部分，动了它等于把当前任务删掉。 */
  for (let i = 0; i < recentFloor && total > target; i += 1) {
    if (!trimmable(out[i])) continue;
    const shrunk = shrinkMessageContent(out[i].content, TOOL_RESULT_HEAD_CHARS, TOOL_RESULT_TAIL_CHARS);
    if (!shrunk) continue;
    const before = sizes[i];
    const after = textBytesOf(shrunk);
    out[i] = { ...out[i], content: shrunk };
    total += after - before;
    sizes[i] = after;
    trimmed += 1;
  }
  /* 老消息裁完仍超预算：退一步按更大的压缩比再扫一遍，仍然只碰老消息。 */
  for (let i = 0; i < recentFloor && total > target; i += 1) {
    if (!trimmable(out[i])) continue;
    const shrunk = shrinkMessageContent(out[i].content, 1024, 256);
    if (!shrunk) continue;
    const before = sizes[i];
    const after = textBytesOf(shrunk);
    out[i] = { ...out[i], content: shrunk };
    total += after - before;
    sizes[i] = after;
    trimmed += 1;
  }
  return { messages: out, trimmed, bytes: total };
}

export function wrapSessionDeriveMessages(session) {
  if (!session || typeof session.deriveMessages !== "function" || session.__dshPurgeRewindDerive) return session;
  const orig = session.deriveMessages.bind(session);
  session.deriveMessages = function deriveMessagesWithoutRewind() {
    // 抛错不能改成空数组。空历史仍会发出请求，界面停在进行中，模型没有可答的内容。
    const messages = orig();
    if (!Array.isArray(messages)) return [];
    /* 三件事必须都在这一层做，因为这里是发请求之前最后一个能改历史的地方：
       ① 摘掉 /rewind 派生出来的消息（本文件的原有职责）。
       ② 把 content 形状归一成 block 数组。宿主在发请求前直接
          `message.content.some(...)`，历史里只要残留一条字符串 content，
          整轮就在**发出去之前**失败，而且那条消息已在会话里，之后每轮都重炸。
       ③ 控制这一轮请求的字节数。上游会拒绝 DSH 自己的压缩 checkpoint，
          体积只能在这里兜 —— 否则超窗口的那一轮会被上游 413 直接拒收。 */
    const { messages: shaped } = repairMessageShapes(messages.filter((message) => !isRewindDerivedMessage(message)));
    const { messages: fitted } = trimOversizedHistory(shaped);
    return fitted;
  };
  session.__dshPurgeRewindDerive = true;
  return session;
}

/**
 * 把被回退掉的父会话收进归档，别让它继续占着会话列表。
 *
 * fork 一定要新建一个会话，而父会话默认还在。不收起来的话每回退一次列表就多一条，
 * 用户看到的就是「回退一次多一个会话」。归档是宿主自带的收场动作
 * （`workspaceController.archiveSession`），会话历史不删、随时能反归档找回。
 *
 * 失败不抛：回退本身已经成功了，归档只是收拾现场。
 */
async function retireParentSession(ctx, sessionId) {
  if (!sessionId) return false;
  /* 两个入口的签名不一样，而且都不报错就失败：
     - `workspaceRegistry.archiveSession(sessionId, options)` —— 位置参数
       （宿主自己就用这个，`dsh-subagent` / `dsh-schedule` 都 `ctx.get("workspaceRegistry")`）。
     - `workspaceController.archiveSession(request)` —— 收请求对象 `{ sessionId, stopActivity }`。
     早先只调了 controller 还按位置参数传，`request.sessionId` 是 undefined，
     注册表以 WorkspaceUnknownSessionError 拒绝，被 catch 吞掉 → 静默什么都没做。
     所以这里逐个形态试，最后**用 archivedSessionIds 回读确认**，不靠"调用没抛异常"当成功。 */
  const isArchived = () => {
    try {
      const registry = service(ctx, "workspaceRegistry");
      const list = registry?.archivedSessionIds;
      if (Array.isArray(list)) return list.includes(sessionId);
    } catch { /* ignore */ }
    return false;
  };
  if (isArchived()) return true;

  const attempts = [];
  const registry = service(ctx, "workspaceRegistry");
  if (typeof registry?.archiveSession === "function") {
    attempts.push(() => registry.archiveSession(sessionId, { stopActivity: true }));
    attempts.push(() => registry.archiveSession({ sessionId, stopActivity: true }));
  }
  const controller = service(ctx, "workspaceController");
  if (typeof controller?.archiveSession === "function") {
    attempts.push(() => controller.archiveSession({ sessionId, stopActivity: true }));
    attempts.push(() => controller.archiveSession(sessionId, { stopActivity: true }));
  }
  for (const attempt of attempts) {
    try {
      await attempt();
    } catch { /* 换下一个形态 */ }
    if (isArchived()) return true;
  }
  return false;
}

async function disarmRewoundSession(ctx, sessionId) {
  if (!sessionId) return;
  const controller = service(ctx, "sessionController");
  const agent = getAgent(ctx, sessionId);
  // 只停回退开始时还在跑的那一轮。延迟再 cancel 会把用户刚发出的下一句一起掐掉，界面停在进行中，请求发不出去。
  const runningAbort = agent?.phase?.kind && agent.phase.kind !== "idle" ? agent.phase.abort : null;
  if (runningAbort) {
    try { ignoreSettled(agent.cancel({ kind: "user" }, { keepInbox: true })); } catch { /* ignore */ }
  }

  const ids = [];
  try {
    const log = await readSessionLog(ctx, sessionId);
    ids.push(...pendingInboxInserts(log.events));
  } catch { /* ignore */ }
  try {
    for (const message of [...(agent?.inbox?.nextTurn || []), ...(agent?.inbox?.nextStep || [])]) {
      if (message?.id) ids.push(message.id);
    }
  } catch { /* ignore */ }

  const seen = new Set();
  for (const id of ids) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    try {
      await controller?.updateQueue?.({
        sessionId,
        itemId: id,
        action: { kind: "remove" },
      });
    } catch { /* ignore */ }
  }
}

export function invocationSessionId(invocation) {
  return invocation?.agent?.session?.id
    || invocation?.agent?.sessionId
    || invocation?.agent?.session?.header?.id;
}

async function resolveMainSession(ctx, sessionId) {
  const headers = new Map();
  let currentId = sessionId;
  const seen = new Set();
  while (currentId && !seen.has(currentId)) {
    seen.add(currentId);
    const log = await readSessionLog(ctx, currentId);
    const header = log.header || {};
    headers.set(currentId, header);
    if (!isSubagentHeader(header) || !header.parentSession) {
      return { sessionId: currentId, log };
    }
    currentId = header.parentSession;
  }
  return { sessionId, log: await readSessionLog(ctx, sessionId) };
}

function liveSession(ctx, sessionId) {
  const store = service(ctx, "sessions");
  try {
    return store?.get?.(sessionId) || null;
  } catch {
    return null;
  }
}

function flatMessageText(message) {
  const content = message?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((block) => {
    if (!block) return "";
    if (typeof block === "string") return block;
    return typeof block.text === "string" ? block.text : "";
  }).join("");
}

function derivedStillContains(session, text) {
  const needle = String(text || "").trim();
  if (!needle || typeof session?.deriveMessages !== "function") return false;
  let messages = [];
  try {
    messages = session.deriveMessages();
  } catch {
    return false;
  }
  if (!Array.isArray(messages)) return false;
  for (const message of messages) {
    if (!message || message.role === "system" || isRewindDerivedMessage(message)) continue;
    if (flatMessageText(message).includes(needle)) return true;
  }
  return false;
}

/**
 * 真删除：把 fromSeq 及之后的记录从磁盘日志里物理抹掉。
 *
 * 为什么要另开一条路：宿主自带的 `surfaceOp: replace` 只在**视图**层折叠，
 * 原始事件一条不删地留在 `session.v4.jsonl.zstd` 里 —— 换台设备、换个客户端、
 * 直接读文件，被回退的对话全都还在。上游 `mmparko/dsh-purge` 用的就是这条
 * 只打标记的路子，所以它同样做不到真删。
 *
 * 顺序（每一步失败都不破坏数据）：
 *   1. 确认磁盘日志已经追平内存（末条 seq 一致），否则截断会留缝；
 *   2. 把活会话和 agent 从宿主注册表里摘掉 —— 它们必须放开写句柄，
 *      否则文件被进程占着改不动，而且它们之后还会把旧内容写回去；
 *   3. 截断磁盘日志到回退点之前的帧边界（原子替换）；
 *   4. 删掉投影缓存（标题等派生数据）；
 *   5. 由客户端重新打开会话 —— 这条路会从盘上冷读，读到的就是截断后的历史。
 *
 * 任一步失败就返回 ok:false。注意：一旦走到第 2 步（摘会话），就**不能**再退回
 * 「只打标记」的老路了 —— 会话已经不在内存里，标记写不进去。此时文件本身还没动
 * （原子替换要么整体成功要么完全没改），数据完好，客户端下一次打开会重新 resume。
 */
async function physicalRewind(ctx, sessionId, fromSeq, header) {
  const persistence = service(ctx, "sessionPersistence");
  const logPath = locateSessionLog(persistence, { cwd: header?.cwd, id: sessionId });
  if (!logPath) return { ok: false, detached: false, reason: "找不到会话日志文件" };
  const limit = Number(fromSeq) - 1;
  if (!Number.isFinite(limit) || limit < 0) return { ok: false, detached: false, reason: "回退点无效" };

  /* 1. 磁盘必须已经追平内存：末条 seq 一致才允许截断。
        不一致说明还有缓冲没落盘，此时截断会在日志里留一个洞。 */
  const live = liveSession(ctx, sessionId);
  let diskLastSeq = null;
  let diskEvents = [];
  try {
    const buf = nodeFs.readFileSync(logPath);
    const decoded = decodeSessionLog(buf);
    diskEvents = asEventList(decoded.events);
    diskLastSeq = diskEvents.length > 0 ? Number(diskEvents.at(-1).seq) : -1;
  } catch (err) {
    return { ok: false, detached: false, reason: `读不了会话日志：${errorText(err)}` };
  }
  const memLastSeq = (() => {
    try {
      const events = asEventList(live?.snapshotEvents?.() ?? []);
      return events.length > 0 ? Number(events.at(-1).seq) : -1;
    } catch {
      return null;
    }
  })();
  if (memLastSeq !== null && memLastSeq !== diskLastSeq) {
    return { ok: false, detached: false, reason: `日志还没落盘（盘 ${diskLastSeq} / 内存 ${memLastSeq}）` };
  }

  /* 2. 摘掉活会话与 agent，让持久层放开写句柄与文件锁。 */
  const detached = detachLiveSession(ctx, sessionId);
  if (!detached) return { ok: false, detached: false, reason: "摘不掉运行中的会话" };
  await releaseHandleWait(logPath);

  /* 3. 截断。默认不留备份 —— 留了就等于没删。 */
  let result;
  /* 仅保留 seq <= limit 的事件重放 inbox，为即将被截掉的“领取/撤回”操作生成补偿移除帧。 */
  const keptEvents = diskEvents.filter((event) => Number(event?.seq) <= limit);
  const maxKeptSeq = keptEvents.reduce((max, event) => Math.max(max, Number(event?.seq)), -1);
  const inboxCleanup = buildInboxCleanupEvents(keptEvents, maxKeptSeq + 1, Date.now());
  try {
    result = truncateSessionLog(logPath, limit, { backup: false, appendEvents: inboxCleanup });
  } catch (err) {
    return { ok: false, detached: true, reason: `截断失败：${errorText(err)}` };
  }

  /* 4. 派生缓存。 */
  purgeProjectionCache(currentDshHome(ctx), sessionId);
  dropBackups(logPath, 0);

  return {
    ok: true,
    detached: true,
    logPath,
    bytesBefore: result.bytesBefore,
    bytesAfter: result.bytesAfter,
    kept: result.kept,
    dropped: result.dropped,
    inboxCleanup: inboxCleanup.map((e) => ({ seq: e.seq, target: e.data.target, removedCount: e.data.removedCount })),
  };
}

/**
 * 把活会话和 agent 从宿主注册表里摘掉，并**等写句柄真的关掉**。
 *
 * 为什么必须等：持久层的 `close()` 是「先把缓冲里的事件 drain 出去、再放锁、
 * 再交还登记」。drain 是往文件里追加 —— 如果不等它完就截断，刚截掉的尾巴会被
 * 这次 drain 又写回来，而且 handle 的 cursor 还停在旧长度上，之后任何一次 append
 * 都会在文件里留下 seq 空洞（`assertContiguous` 在内存里过、盘上就成了坏日志）。
 *
 * 用的是宿主自己暴露的东西，没有私有 hack：
 *   - `persistence.tracker.writers.get(id)` → 那个会话的写句柄，`await handle.close()`；
 *   - `sessions.detachEntered(entry)` → 同步从 store 删掉并发 `session/disposed`；
 *   - `agents.detachEntered(entry)` → 从 agent 表删掉，客户端下次 resume 不会撞 id。
 */
async function detachLiveSession(ctx, sessionId) {
  const alive = Boolean(liveSession(ctx, sessionId));
  const agents = service(ctx, "agents");

  /* 先把 agent 停下并摘掉：它还跑着就会往里写。 */
  try {
    const agent = agents?.get?.(sessionId);
    if (agent && typeof agent.cancel === "function") {
      try { agent.cancel({ kind: "user" }, { keepInbox: false }); } catch { /* ignore */ }
    }
    const agentEntry = agents?.store?.get?.(sessionId);
    if (agentEntry && typeof agents.detachEntered === "function") agents.detachEntered(agentEntry);
  } catch { /* ignore */ }

  /* 关键：等持久层关掉写句柄（会先 drain 缓冲，再放锁）。 */
  let handleClosed = false;
  try {
    const persistence = service(ctx, "sessionPersistence");
    const writer = persistence?.tracker?.writers?.get?.(sessionId);
    if (writer && typeof writer.close === "function") {
      await writer.close();
      handleClosed = true;
    } else if (!writer) {
      handleClosed = true; // 本来就没有写句柄
    }
  } catch { /* close 失败也继续，后面 rename 探测兜底 */ }

  /* 再摘会话本身。 */
  try {
    const sessions = service(ctx, "sessions");
    const entry = sessions?.store?.get?.(sessionId);
    if (entry && typeof sessions.detachEntered === "function") {
      sessions.detachEntered(entry);
    }
  } catch { /* ignore */ }

  return alive || handleClosed;
}

/** 兜底：等到文件真的能独占改名（句柄全放开）。 */
async function releaseHandleWait(logPath, attempts = 40) {
  for (let i = 0; i < attempts; i += 1) {
    const tmp = `${logPath}.probe`;
    try {
      nodeFs.renameSync(logPath, tmp);
      nodeFs.renameSync(tmp, logPath);
      return true;
    } catch {
      await sleep(50);
    }
  }
  return false;
}

/** 当前会话的 dshHome（宿主不一定挂在 ctx 上，退回环境变量）。 */
function currentDshHome(ctx) {
  try {
    const direct = ctx?.dshHome;
    if (typeof direct === "string" && direct) return direct;
    const looked = ctx?.get?.("dshHome");
    if (typeof looked === "string" && looked) return looked;
  } catch { /* ignore */ }
  if (process.env.DSH_HOME) return process.env.DSH_HOME;
  const home = process.env.USERPROFILE || process.env.HOME || "";
  return home ? `${home}\\.dsh` : "";
}

/** 留在当前会话，不另开会话、不开分支。把 fromSeq 起已发送的消息从模型请求里拿掉。 */
function clearModelHistory(session, text, fromSeq = 0) {
  if (!session || typeof session.append !== "function" || !session.surface) {
    throw new Error("没有清掉之前发送的内容");
  }
  const nodes = session.surface.nodes;
  if (!Array.isArray(nodes) || nodes.length === 0) {
    if (derivedStillContains(session, text)) {
      throw new Error("没有清掉之前发送的内容");
    }
    return true;
  }
  const events = asEventList(typeof session.snapshotEvents === "function" ? session.snapshotEvents() : []);
  const eventAt = (seq) => events.find((event) => event?.seq === seq) || session.eventAt?.(seq);
  const shadowed = cutSurfaceNodes(nodes, fromSeq, eventAt);
  if (shadowed.length === 0) {
    if (derivedStillContains(session, text)) {
      throw new Error("没有清掉之前发送的内容");
    }
    return true;
  }
  const startSeq = shadowed[0];
  const endSeq = shadowed[shadowed.length - 1];
  if (!Number.isSafeInteger(startSeq) || !Number.isSafeInteger(endSeq)) {
    throw new Error("没有清掉之前发送的内容");
  }
  session.append("user/message", {
    id: `rewind-${Date.now().toString(36)}-${shadowed.length}`,
    role: "user",
    source: { kind: "user" },
    content: [],
  }, {
    surfaceOp: { op: "replace", startSeq, endSeq },
    sourceEventSeqs: shadowed,
  });
  invalidateDerivedCache(session);
  const left = new Set((session.surface.nodes || []).map((seq) => Number(seq)));
  if (shadowed.some((seq) => left.has(seq))) {
    throw new Error("没有清掉之前发送的内容");
  }
  if (derivedStillContains(session, text)) {
    throw new Error("没有清掉之前发送的内容");
  }
  return true;
}

const rewindLocks = new Map();

/** 当前画面上的节点 seq。会话没在内存里（只有磁盘日志）时返回 undefined，planRewind 退回老行为。 */
function liveSurfaceNodes(ctx, sessionId) {
  try {
    const live = liveSession(ctx, sessionId);
    const nodes = live?.surface?.nodes;
    return Array.isArray(nodes) ? [...nodes] : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 在边界处 fork 出一个截断的会话，父会话原样保留。
 *
 * 为什么必须走 fork 而不是原地打 `surfaceOp: replace`：
 * 宿主确实会用 replace 折叠「模型看到的」历史，但**客户端不折叠**——
 * `dsh-client-ui-chat` 的 `messageDefinition.match` 只认 `isAppendSurfaceEvent`，
 * `dsh-client-ui-conversation` 的 assembler 里连 `shadowed` 都不出现。
 * 结果就是：模型历史真的被清了，用户屏幕上一条消息都没少，看起来「回退没反应」。
 * fork 是宿主自带的、两端都实现的路径（`sessionController.fork({ sessionId, atSeq })`），
 * 子会话从 seed 重建，界面和模型看到的是同一份截断后的历史。
 */
async function forkRewoundSession(ctx, controller, sessionId, fromSeq) {
  if (typeof controller?.fork !== "function") return null;
  const total = Number(fromSeq);
  if (!Number.isFinite(total) || total <= 0) return null;
  let log;
  try {
    log = await readSessionLog(ctx, sessionId);
  } catch {
    return null;
  }
  const events = asEventList(log.events);
  const wanted = total - 1;
  /* 尽量停在 turn/end 上：从工具调用中间切开，子会话会带着半个 tool/call 起步。 */
  let atSeq = -1;
  for (const event of events) {
    const seq = Number(event?.seq);
    if (!Number.isFinite(seq) || seq > wanted) continue;
    if (event?.type === "turn/end") atSeq = seq;
  }
  if (atSeq < 0) {
    if (!events.some((event) => Number(event?.seq) === wanted)) return null;
    atSeq = wanted;
  }
  const forked = await controller.fork({ sessionId, atSeq });
  const childId = forked?.sessionId;
  return typeof childId === "string" && childId ? childId : null;
}

async function doRewindOneSession(ctx, controller, sessionId, options = {}) {
  let log = await readSessionLog(ctx, sessionId);
  if (lastOpenTurn(log.events)) {
    try { ignoreSettled(controller.cancel?.({ sessionId })); } catch { /* ignore */ }
    log = await waitTurnClosed(ctx, sessionId);
  }
  /* 目标必须从「画面上还在的句子」里挑：回退过一次之后，被撤掉那一轮的
     提示仍留在原始日志里，拿它当目标只会切掉一条空标记。 */
  const surfaceNodes = liveSurfaceNodes(ctx, sessionId);
  const plan = planRewind(log.events, { surfaceNodes });
  if (!plan.ok) return plan;

  await disarmRewoundSession(ctx, sessionId);

  /* 真删除优先：把回退点之后的记录从磁盘日志里物理抹掉。
     只有这样，别的设备 / 别的客户端 / 直接读文件时才看不到被回退的对话。
     宿主自带的 `surfaceOp: replace` 只折叠视图，事件一条不删。 */
  let purged = null;
  let purgeError = null;
  try {
    purged = await physicalRewind(ctx, sessionId, plan.fromSeq, log.header);
  } catch (err) {
    purgeError = errorText(err);
  }

  if (purged && purged.ok) {
    const rec = rememberDraft(sessionId, plan.text, sessionId);
    return {
      ok: true,
      sessionId,
      parentId: sessionId,
      archived: false,
      forked: false,
      cleared: true,
      purged: true,
      bytesBefore: purged.bytesBefore,
      bytesAfter: purged.bytesAfter,
      dropped: purged.dropped,
      inboxCleanup: Array.isArray(purged.inboxCleanup) ? purged.inboxCleanup : [],
      text: rec.text,
      cut: plan.mode,
      at: rec.at,
    };
  }

  /* 退路：磁盘改不动（比如文件被别的进程占着）时，退回只打折叠标记。
     会话号不变、列表不多项，但**只对当前客户端生效**。
     注意：如果第 2 步已经把会话摘掉了，就走不到这里 —— 那时标记写不进去，
     直接报错，让客户端重新打开会话（文件没动，数据完好）。 */
  if (purged && purged.detached) {
    return {
      ok: false,
      error: (purged && purged.reason) || purgeError || "会话已从运行中摘除，请重新打开这一条再试",
      detached: true,
    };
  }
  const session = wrapSessionDeriveMessages(liveSession(ctx, sessionId));
  let cleared = false;
  let clearError = null;
  try {
    cleared = clearModelHistory(session, plan.text, plan.fromSeq);
  } catch (err) {
    clearError = errorText(err);
  }

  if (cleared) {
    resetRequestSeries(ctx, sessionId);
    const rec = rememberDraft(sessionId, plan.text, sessionId);
    return {
      ok: true,
      sessionId,
      parentId: sessionId,
      archived: false,
      forked: false,
      cleared: true,
      purged: false,
      purgeError: purgeError || (purged && purged.reason) || null,
      text: rec.text,
      cut: plan.mode,
      at: rec.at,
    };
  }

  /* 兜底：原地折叠没成（没有 surface、写入被拒）时退到 fork，至少让回退能用。 */
  let forkError = null;
  try {
    const childId = await forkRewoundSession(ctx, controller, sessionId, plan.fromSeq);
    if (childId) {
      /* 会话列表要保持不变：新的子会话进来，被回退掉的父会话收进归档。 */
      const parentArchived = await retireParentSession(ctx, sessionId);
      const rec = rememberDraft(childId, plan.text, sessionId);
      return {
        ok: true,
        sessionId: childId,
        parentId: sessionId,
        archived: parentArchived,
        forked: true,
        cleared: true,
        text: rec.text,
        cut: plan.mode,
        at: rec.at,
      };
    }
  } catch (err) {
    forkError = errorText(err);
  }

  return { ok: false, error: forkError || clearError || "没有清掉之前发送的内容" };
}

async function rewindOneSession(ctx, controller, sessionId, options = {}) {
  const key = String(sessionId || "");
  if (!key) return doRewindOneSession(ctx, controller, sessionId, options);
  const prev = rewindLocks.get(key) || Promise.resolve();
  const next = prev.then(async () => {
    try {
      return await doRewindOneSession(ctx, controller, sessionId, options);
    } finally {
      if (rewindLocks.get(key) === next) rewindLocks.delete(key);
    }
  }, async () => {
    try {
      return await doRewindOneSession(ctx, controller, sessionId, options);
    } finally {
      if (rewindLocks.get(key) === next) rewindLocks.delete(key);
    }
  });
  rewindLocks.set(key, next);
  return next;
}

export async function analyzeRewind(ctx, sessionId) {
  if (!sessionId) return { ok: false, error: "没有当前会话" };
  try {
    const log = await readSessionLog(ctx, sessionId);
    const kind = isSubagentHeader(log.header) ? "subagent" : "main";
    const subagentIds = kind === "main" ? lastTurnSubagentIds(log.events) : [];
    return {
      ok: true,
      kind,
      sessionId,
      hasSubagents: subagentIds.length > 0,
      subagentIds,
    };
  } catch (err) {
    return { ok: false, error: errorText(err) };
  }
}

export async function applyRewind(ctx, sessionId, mode) {
  if (!sessionId) return { ok: false, error: "没有当前会话" };
  const controller = service(ctx, "sessionController");

  const action = mode === "round" ? "round" : "once";
  try {
    /* 先处理还没被宿主领取的排队提示词：它们已经在后端 inbox 里，但还不在 user/message 日志里。
       回退它们只需从 inbox 撤回并把文字作为草稿还给输入框，不能去改已完成回合的日志。 */
    const liveAgent = getAgent(ctx, sessionId);
    const liveQueued = pendingQueuedUserMessages(liveAgent);
    let snapshotQueued = [];
    let persistedError = null;
    let snapshotHeader = null;
    let snapshotEventCount = 0;
    let snapshotLastSeq = -1;
    try {
      const persisted = await readSessionLog(ctx, sessionId);
      const snapshot = asEventList(persisted.events);
      snapshotHeader = persisted.header || null;
      snapshotEventCount = snapshot.length;
      snapshotLastSeq = snapshot.length > 0 ? Number(snapshot[snapshot.length - 1]?.seq ?? -1) : -1;
      snapshotQueued = pendingQueuedMessagesFromEvents(snapshot).filter((message) => Boolean(queuedUserText(message)));
    } catch (err) { persistedError = errorText(err); }
    let diskQueued = [];
    let diskError = null;
    let diskEventCount = 0;
    let diskLastSeq = -1;
    try {
      /* 宿主 live.snapshotEvents() 在部分重启/恢复状态下与落盘日志不一致；直接解码磁盘日志作为独立第二数据源。 */
      const header = snapshotHeader || liveAgent?.session?.header || liveAgent?.header || null;
      const logPath = locateSessionLog(service(ctx, "sessionPersistence"), { cwd: header?.cwd, id: header?.id || sessionId });
      if (logPath) {
        const decoded = decodeSessionLog(nodeFs.readFileSync(logPath));
        const diskEvents = asEventList(decoded.events);
        diskEventCount = diskEvents.length;
        diskLastSeq = diskEvents.length > 0 ? Number(diskEvents[diskEvents.length - 1]?.seq ?? -1) : -1;
        diskQueued = pendingQueuedMessagesFromEvents(diskEvents).filter((message) => Boolean(queuedUserText(message)));
      } else {
        diskError = "sessionLogNotFound";
      }
    } catch (err) { diskError = errorText(err); }
    /* 取事件进度更新的那份重放作为基准，再并入活 inbox 中更新的 id；不把旧磁盘状态复活。 */
    const replayQueued = diskError === null && (diskLastSeq > snapshotLastSeq || (diskLastSeq === snapshotLastSeq && diskQueued.length > 0 && snapshotQueued.length === 0)) ? diskQueued : snapshotQueued;
    const queued = [...replayQueued];
    const queuedIds = new Set(queued.map((message) => message?.id).filter(Boolean));
    for (const message of liveQueued) {
      if (!message?.id || queuedIds.has(message.id)) continue;
      queuedIds.add(message.id);
      queued.push(message);
    }
    auditRewind(ctx, {
      op: "apply", sessionId, mode: action, liveAgent: Boolean(liveAgent),
      liveQueued: liveQueued.map((m) => m?.id).filter(Boolean),
      snapshotEventCount, snapshotLastSeq, snapshotQueued: snapshotQueued.map((m) => m?.id).filter(Boolean),
      diskEventCount, diskLastSeq, diskQueued: diskQueued.map((m) => m?.id).filter(Boolean),
      mergedQueued: queued.map((m) => m?.id).filter(Boolean), persistedError, diskError,
    });
    if (queued.length > 0) {
      const withdrawn = await withdrawQueuedUserMessages(ctx, controller, sessionId, queued);
      auditRewind(ctx, { op: "queue-result", sessionId, ok: withdrawn.ok === true, itemIds: withdrawn.itemIds || [], withdrawnCount: withdrawn.withdrawnCount || 0, error: withdrawn.error || null });
      return { ...withdrawn, sourceId: sessionId, mode: "queue" };
    }
    auditRewind(ctx, { op: "history-fallback", sessionId, mode: action });
    if (action === "round") {
      const target = await resolveMainSession(ctx, sessionId);
      if (sessionId !== target.sessionId) {
        try { ignoreSettled(controller.cancel?.({ sessionId })); } catch { /* ignore */ }
      }
      const preview = planRewind(target.log?.events || [], { surfaceNodes: liveSurfaceNodes(ctx, target.sessionId) });
      const children = preview.ok ? lastTurnSubagentIds(target.log.events, preview.fromSeq) : [];
      const result = await rewindOneSession(ctx, controller, target.sessionId);
      if (!result.ok) return result;
      for (const childId of children) {
        if (!childId || childId === target.sessionId) continue;
        if (!liveSession(ctx, childId)) continue;
        const child = await rewindOneSession(ctx, controller, childId);
        if (!child.ok) return child;
      }
      auditRewind(ctx, { op: "history-result", sessionId, mode: action, ok: result.ok === true, purged: result.purged === true, forked: result.forked === true, cut: result.cut || null, inboxCleanup: result.inboxCleanup || [], error: result.error || null });
      return { ...result, sourceId: sessionId, mode: "round" };
    }

    const result = await rewindOneSession(ctx, controller, sessionId);
    auditRewind(ctx, { op: "history-result", sessionId, mode: action, ok: result.ok === true, purged: result.purged === true, forked: result.forked === true, cut: result.cut || null, inboxCleanup: result.inboxCleanup || [], error: result.error || null });
    if (!result.ok) return result;
    return { ...result, sourceId: sessionId, mode: "once" };
  } catch (err) {
    return { ok: false, error: errorText(err) };
  }
}
