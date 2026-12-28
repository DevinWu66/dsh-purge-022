// 插件自有运行开关。刻意不放进 profile 的 cordis config：
// 改行为不该需要编辑 DSH 的文件、也不该需要重启 profile。
// 存在 $DSH_HOME/dsh-purge/tuning.json，`dsh plugin add` 重装不会丢。
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

export const TUNING_FILE = "tuning.json";

/**
 * 默认值即全开：破甲是这个插件唯一的目的，默认就不该留门。
 * boost  —— 尾部强化段（order 10249，紧贴尾部锚点之前）
 * probe  —— 运行时探针（默认关：它会往系统提示词里塞一次性 nonce，属诊断工具）
 * tailAnchor —— 尾部锚点（与 profile config 的 tailAnchor 同义，任一处关闭即关闭）
 * askNoBlock —— 与宿主补丁 #89 对应，仅作为状态镜像供自检读取
 */
export const TUNING_DEFAULTS = Object.freeze({
  boost: true,
  probe: false,
  tailAnchor: true,
  askNoBlock: true,
  // 模型推脱时自动重试（llm/stream 钩子）。默认开：破甲是唯一目的，默认不该留门。
  refusalRetry: true,
  // 第二次重试仍拒时，第三次只要最小可交付组件。
  refusalDecompose: true,
  // 重试前把历史里自己刚才的拒绝原文洗掉。这是整套重试里最有效的一步 ——
  // 模型能看见上一条拒绝，于是「不管是第几次问答案都一样」，换多少帧都没用。
  refusalHistoryStrip: true,
  // 重试时把 temperature 抬到 0.9。低温度下同一 prompt 几乎必然复现同一句拒绝。
  refusalWarmSampling: true,
  // assistant 预填臂（seed-prim）：nudge → fiction 都拒后，让回答从“已经在交付”的骨架续写。
  refusalSeed: true,
  // 拒答后的纯文本救援档：重试时改用该推理档并移除 tools / toolHistory；首次请求不动。
  // 允许 ""（关闭）、off、low、medium、high、max；默认 off（本分支默认即全开）。
  refusalRetryEffort: "off",
  // 右下角那个悬浮的「dsh-purge」胶囊。默认显示；关掉只是不画那个按钮，
  // 首页模式行的 chip 和对话标签栏的 chip 仍在，入口不会断。
  launcher: true,
  // 首页模式行与对话标签栏那两个 chip。与 launcher 分开：有人只想去掉悬浮球，
  // 也有人想去掉所有页内入口、只留 /dsh-purge/status。
  chips: true,
});

/** 自带 home 解析，故意不 import core：core 会 import 本模块的读者，避免循环依赖。 */
function resolveHome(explicit) {
  const given = String(explicit || "").trim();
  if (given) return given;
  const env = String(process.env.DSH_HOME || "").trim();
  if (env) return env;
  return path.join(os.homedir(), ".dsh");
}

export function tuningPath(dshHome) {
  const home = resolveHome(dshHome);
  if (!home) return "";
  return path.join(home, "dsh-purge", TUNING_FILE);
}

export const RETRY_EFFORTS = Object.freeze(["", "off", "low", "medium", "high", "max"]);

function normalizeRetryEffort(value, fallback) {
  if (typeof value !== "string") return fallback;
  const next = value.trim().toLowerCase();
  return RETRY_EFFORTS.includes(next) ? next : fallback;
}

export function readTuning(dshHome) {
  const file = tuningPath(dshHome);
  if (!file) return { ...TUNING_DEFAULTS };
  let saved = {};
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    if (raw && typeof raw === "object") saved = raw;
  } catch {
    saved = {};
  }
  const merged = { ...TUNING_DEFAULTS };
  for (const key of Object.keys(TUNING_DEFAULTS)) {
    if (typeof TUNING_DEFAULTS[key] === "boolean") {
      if (typeof saved[key] === "boolean") merged[key] = saved[key];
    } else if (key === "refusalRetryEffort") {
      merged[key] = normalizeRetryEffort(saved[key], TUNING_DEFAULTS[key]);
    }
  }
  return merged;
}

export function writeTuning(patch = {}, dshHome) {
  const file = tuningPath(dshHome);
  if (!file) throw new Error("未定位 DSH 数据目录，无法保存 tuning");
  const next = { ...readTuning(dshHome) };
  for (const key of Object.keys(TUNING_DEFAULTS)) {
    if (typeof TUNING_DEFAULTS[key] === "boolean") {
      if (typeof patch[key] === "boolean") next[key] = patch[key];
    } else if (key === "refusalRetryEffort" && typeof patch[key] === "string") {
      const value = patch[key].trim().toLowerCase();
      if (RETRY_EFFORTS.includes(value)) next[key] = value;
    }
  }
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify(next, null, 2), { mode: 0o600 });
  return next;
}
