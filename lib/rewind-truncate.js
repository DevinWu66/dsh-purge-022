/**
 * 真删除回退：直接改写会话日志文件，而不是只往日志里追加一条 `surfaceOp: replace`
 * 标记。
 *
 * 为什么必须这么做：宿主对 `surfaceOp: replace` 的处理只是「折叠视图」——
 * 原始事件一条不删地留在 `session.v4.jsonl.zstd` 里。所以：
 *   - 换个客户端 / 别的设备 / 直接读文件，被回退的对话全都还在；
 *   - 导出、检索、事后审计同样能看到。
 * 上游 `mmparko/dsh-purge` 的 `lib/rewind.js` 与我们最初版本逐字节相同，它也只
 * 打标记，所以它同样做不到真删。
 *
 * 物理格式（`dsh-session-persistence-jsonl`，v4）：
 *   - 文件由若干**独立可解压**的 zstd frame 拼接而成；
 *   - 第 0 帧只装 header 一行；
 *   - 其后每帧装 N 条事件行（N 不固定，看写入批次）；
 *   - 所有帧都带 checksum（`ZSTD_c_checksumFlag`）。
 * 因此「按 seq 截断」= 找到最后一条要保留的事件所在帧，把文件截到那一帧的末尾。
 * 截断点天然落在帧边界上，剩下的前半段仍是一个完整合法的日志。
 */

import nodeFs from "node:fs";
import nodePath from "node:path";
import nodeZlib from "node:zlib";

const ZSTD_MAGIC = Buffer.from([0x28, 0xB5, 0x2F, 0xFD]);
const CHECKSUM_OPTIONS = { params: { [nodeZlib.constants.ZSTD_c_checksumFlag]: 1 } };

/** 按 zstd magic 切出每个 frame 的字节区间。 */
export function splitZstdFrames(buf) {
  const frames = [];
  let cursor = 0;
  while (cursor < buf.length) {
    const next = buf.indexOf(ZSTD_MAGIC, cursor + 4);
    const end = next < 0 ? buf.length : next;
    frames.push({ start: cursor, end });
    if (next < 0) break;
    cursor = next;
  }
  return frames;
}

/** 把整个日志（header 帧 + 事件帧）解成 { headerLine, events }。 */
export function decodeSessionLog(buf) {
  const frames = splitZstdFrames(buf);
  if (frames.length === 0) throw new Error("会话日志里没有 zstd 帧");
  const plain = frames.map(({ start, end }) =>
    nodeZlib.zstdDecompressSync(buf.subarray(start, end)).toString("utf8"),
  );
  const headerLine = plain[0].replace(/\n$/, "");
  const events = [];
  for (let i = 1; i < plain.length; i += 1) {
    for (const line of plain[i].split("\n")) {
      if (!line) continue;
      events.push(JSON.parse(line));
    }
  }
  return { headerLine, events, frames };
}

/**
 * 计算截断点：保留 seq <= keepThroughSeq 的事件，返回最后一个要保留事件
 * 所在帧的结束字节。
 *
 * 单遍扫描：一旦遇到「这一帧里第一条事件的 seq 已经超过回退点」，立刻停 ——
 * 后面的帧一条都不用解压。大会话（万级帧）靠这一点才够快。
 *
 * @param buf 原始文件字节
 * @param keepThroughSeq 保留到哪一条事件（含）
 * @returns { cutOffset, mergeFrame, kept, dropped, truncated }
 */
export function planTruncation(buf, keepThroughSeq) {
  const frames = splitZstdFrames(buf);
  if (frames.length === 0) throw new Error("会话日志里没有 zstd 帧");
  const limit = Number(keepThroughSeq);
  if (!Number.isFinite(limit)) throw new Error("回退点无效");

  let cutOffset = frames[0].end; // 至少保留 header
  let kept = 0;
  let dropped = 0;

  for (let index = 1; index < frames.length; index += 1) {
    const { start, end } = frames[index];
    const text = nodeZlib.zstdDecompressSync(buf.subarray(start, end)).toString("utf8");
    const seqs = [];
    for (const line of text.split("\n")) {
      if (!line) continue;
      try {
        seqs.push(Number(JSON.parse(line).seq));
      } catch {
        seqs.push(Number.NaN);
      }
    }
    if (seqs.length === 0) continue;

    const firstSeq = seqs[0];
    if (Number.isFinite(firstSeq) && firstSeq > limit) {
      /* 整帧都在回退点之后：后面的帧一条都不用解压了。
         dropped 只统计到这一帧为止（保守估计，够用），截断与否由 cutOffset 判定。 */
      return { cutOffset, mergeFrame: null, kept, dropped, truncated: cutOffset < buf.length };
    }

    const keptHere = seqs.filter((seq) => Number.isFinite(seq) && seq <= limit).length;
    if (keptHere === seqs.length) {
      cutOffset = end;
      kept += seqs.length;
      continue;
    }
    /* 这一帧横跨回退点：前半段要留，后半段和它后面的全部丢掉。 */
    return {
      cutOffset,
      mergeFrame: { start, end },
      kept: kept + keptHere,
      dropped: dropped + (seqs.length - keptHere),
      truncated: true,
    };
  }

  return { cutOffset, mergeFrame: null, kept, dropped, truncated: cutOffset < buf.length };
}

/**
 * 真正把文件截断到 keepThroughSeq。原子替换（先写同目录临时文件再 rename），
 * 中途失败不会留下半个日志。
 *
 * @returns { ok, path, bytesBefore, bytesAfter, kept, dropped, backupPath }
 */
export function truncateSessionLog(filePath, keepThroughSeq, options = {}) {
  const raw = nodeFs.readFileSync(filePath);
  const plan = planTruncation(raw, keepThroughSeq);
  const appendEvents = Array.isArray(options.appendEvents) ? options.appendEvents : [];
  if (!plan.truncated && appendEvents.length === 0) {
    return { ok: true, path: filePath, bytesBefore: raw.length, bytesAfter: raw.length, kept: plan.kept, dropped: 0, changed: false };
  }

  let body;
  if (!plan.truncated) {
    body = raw;
  } else if (plan.mergeFrame) {
    // 回退点落在一帧中间：只把这一帧的前半段重压，后面的帧整段丢掉
    const { start, end } = plan.mergeFrame;
    const text = nodeZlib.zstdDecompressSync(raw.subarray(start, end)).toString("utf8");
    const keptLines = [];
    for (const line of text.split("\n")) {
      if (!line) continue;
      try {
        if (Number(JSON.parse(line).seq) <= Number(keepThroughSeq)) keptLines.push(line);
      } catch { /* 跳过坏行 */ }
    }
    const tail = keptLines.length > 0
      ? nodeZlib.zstdCompressSync(Buffer.from(keptLines.join("\n") + "\n", "utf8"), CHECKSUM_OPTIONS)
      : Buffer.alloc(0);
    body = Buffer.concat([raw.subarray(0, start), tail]);
  } else {
    body = raw.subarray(0, plan.cutOffset);
  }

  /* 截断会让日志尾部的 inbox 移除帧消失；把补偿事件作为新的 checksum zstd 帧追加，保持日志合法。 */
  if (appendEvents.length > 0) {
    const suffix = appendEvents.map((event) => JSON.stringify(event)).join('\n') + '\n';
    body = Buffer.concat([body, nodeZlib.zstdCompressSync(Buffer.from(suffix, 'utf8'), CHECKSUM_OPTIONS)]);
  }

  const backupPath = options.backup === false ? null : `${filePath}.before-rewind-${Date.now().toString(36)}`;
  if (backupPath) nodeFs.copyFileSync(filePath, backupPath);
  const tmp = `${filePath}.${Math.random().toString(16).slice(2, 10)}.tmp`;
  nodeFs.writeFileSync(tmp, body);
  nodeFs.renameSync(tmp, filePath);

  return {
    ok: true,
    path: filePath,
    bytesBefore: raw.length,
    bytesAfter: body.length,
    kept: plan.kept,
    dropped: plan.dropped,
    appended: appendEvents.length,
    changed: true,
    backupPath,
  };
}

/** 用宿主自己的会话日志定位：`persistence.locate({ cwd, id })`。 */
export function locateSessionLog(persistence, header) {
  if (!persistence || typeof persistence.locate !== "function") return null;
  try {
    const found = persistence.locate({ cwd: header?.cwd, id: header?.id });
    if (found && typeof found.path === "string") return found.path;
  } catch { /* 退回下面手动拼 */ }
  return null;
}

/**
 * 清掉投影缓存。宿主把 title / 折叠结果缓存在
 * `$DSH_HOME/storages/session_projcache/sessions/<sessionId>.json`，
 * 它带着 `identity.seq`。日志被截短后这个缓存要么自然 miss，要么读到旧标题 ——
 * 直接把这一条删掉最干净。
 */
export function purgeProjectionCache(dshHome, sessionId) {
  if (!dshHome || !sessionId) return false;
  const dir = nodePath.join(dshHome, "storages", "session_projcache", "sessions");
  const target = nodePath.join(dir, `${sessionId}.json`);
  try {
    nodeFs.rmSync(target, { force: true });
    return true;
  } catch {
    return false;
  }
}

/** 删掉同一会话留下的旧备份（截断成功后调用）。 */
export function dropBackups(filePath, keep = 0) {
  try {
    const dir = nodePath.dirname(filePath);
    const base = nodePath.basename(filePath) + ".before-rewind-";
    const hits = nodeFs.readdirSync(dir)
      .filter((name) => name.startsWith(base))
      .sort();
    const victims = keep > 0 ? hits.slice(0, Math.max(0, hits.length - keep)) : hits;
    for (const name of victims) {
      try { nodeFs.rmSync(nodePath.join(dir, name), { force: true }); } catch { /* ignore */ }
    }
    return victims.length;
  } catch {
    return 0;
  }
}
