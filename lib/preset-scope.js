// 预设 / 会话 / 分层注入范围。只保存标识符；不修改宿主预设或用户配置。
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { sessionAgentPreset } from "./identity.js";

export const SCOPE_FILE = "preset-scope.json";
export const PRESET_MODES = Object.freeze(["all", "allowlist", "exclude"]);
export const LAYERS = Object.freeze(["main", "boost", "protocol"]);

function resolveHome(explicit) {
  const given = String(explicit || "").trim();
  if (given) return given;
  const env = String(process.env.DSH_HOME || "").trim();
  if (env) return env;
  return path.join(os.homedir(), ".dsh");
}

export function scopePath(dshHome) {
  const home = resolveHome(dshHome);
  return path.join(home, "dsh-purge", SCOPE_FILE);
}

export function defaultScope() {
  return {
    presetMode: "all",
    includePresets: [],
    excludePresets: [],
    excludeSessions: [],
    layers: { main: true, boost: true, protocol: true },
  };
}

function cleanIds(value, lower = false) {
  const list = Array.isArray(value) ? value : [];
  const out = [];
  for (const item of list) {
    if (typeof item !== "string") continue;
    const text = item.trim();
    if (!text) continue;
    const key = lower ? text.toLowerCase() : text;
    if (!out.includes(key)) out.push(key);
  }
  return out;
}

function invalidScope(error) {
  return {
    ...defaultScope(),
    presetMode: "invalid",
    valid: false,
    error: String(error || "预设范围配置无法解析"),
  };
}

export function readScope(dshHome) {
  const file = scopePath(dshHome);
  if (!fs.existsSync(file)) return defaultScope();
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    return invalidScope("preset-scope.json 不是有效 JSON：" + String(e?.message || e));
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return invalidScope("preset-scope.json 必须是 JSON 对象");
  }
  let mode = raw.presetMode;
  if (mode === undefined) {
    if (Object.prototype.hasOwnProperty.call(raw, "includePresets")) mode = "allowlist";
    else mode = cleanIds(raw.excludePresets).length ? "exclude" : "all";
  }
  if (!PRESET_MODES.includes(mode)) return invalidScope("未知 presetMode：" + String(mode));
  const layers = { main: true, boost: true, protocol: true };
  if (raw.layers && typeof raw.layers === "object" && !Array.isArray(raw.layers)) {
    for (const key of LAYERS) {
      if (typeof raw.layers[key] === "boolean") layers[key] = raw.layers[key];
    }
  }
  return {
    presetMode: mode,
    includePresets: cleanIds(raw.includePresets),
    excludePresets: cleanIds(raw.excludePresets, true),
    excludeSessions: cleanIds(raw.excludeSessions),
    layers,
    valid: true,
  };
}

export function writeScope(patch = {}, dshHome) {
  const current = readScope(dshHome);
  const base = current.presetMode === "invalid" ? defaultScope() : current;
  const next = {
    presetMode: base.presetMode,
    includePresets: [...base.includePresets],
    excludePresets: [...base.excludePresets],
    excludeSessions: [...base.excludeSessions],
    layers: { ...base.layers },
  };
  const body = patch && typeof patch === "object" ? patch : {};
  if (body.presetMode !== undefined) {
    if (!PRESET_MODES.includes(body.presetMode)) {
      throw new Error("presetMode 必须是 all、allowlist 或 exclude");
    }
    next.presetMode = body.presetMode;
  }
  for (const [key, lower] of [["includePresets", false], ["excludePresets", true], ["excludeSessions", false]]) {
    if (body[key] === undefined) continue;
    if (!Array.isArray(body[key]) || body[key].some((v) => typeof v !== "string" || !v.trim())) {
      throw new Error(key + " 必须是字符串数组");
    }
    next[key] = cleanIds(body[key], lower);
  }
  if (body.layers !== undefined) {
    if (!body.layers || typeof body.layers !== "object" || Array.isArray(body.layers)) {
      throw new Error("layers 必须是对象");
    }
    for (const key of LAYERS) {
      if (body.layers[key] === undefined) continue;
      if (typeof body.layers[key] !== "boolean") throw new Error("layers." + key + " 必须是布尔值");
      next.layers[key] = body.layers[key];
    }
  }
  const file = scopePath(dshHome);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + ".tmp-" + process.pid + "-" + Date.now();
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
  return next;
}

export function scopeRevision(scope) {
  const s = scope || defaultScope();
  return JSON.stringify([
    s.presetMode,
    [...(s.includePresets || [])].sort(),
    [...(s.excludePresets || [])].sort(),
    [...(s.excludeSessions || [])].sort(),
    LAYERS.map((k) => (s.layers && s.layers[k] === false ? false : true)),
  ]);
}

export function layerEnabled(scope, layer) {
  if (!scope) return true;
  if (scope.presetMode === "invalid") return false;
  if (!LAYERS.includes(layer)) return true;
  return !(scope.layers && scope.layers[layer] === false);
}

export function sessionIdOf(context) {
  const candidates = [
    context?.agent?.session?.id,
    context?.session?.id,
    context?.agent?.session?.header?.id,
    context?.session?.header?.id,
    context?.sessionId,
    context?.agent?.id,
  ];
  for (const value of candidates) {
    if (value !== undefined && value !== null && String(value).trim()) return String(value).trim();
  }
  return "";
}

function rawPresetId(context) {
  let id = "";
  try { id = String(sessionAgentPreset(context) || "").trim(); } catch { id = ""; }
  if (!id) {
    const alt = [
      context?.agent?.preset?.id,
      context?.agent?.presetId,
      context?.preset?.id,
      context?.agent?.session?.header?.agentPreset,
      context?.session?.header?.agentPreset,
    ];
    for (const value of alt) {
      if (typeof value === "string" && value.trim()) { id = value.trim(); break; }
      if (value && typeof value === "object") {
        const label = String(value.id || value.name || "").trim();
        if (label) { id = label; break; }
      }
    }
  }
  return id;
}

function presetCandidates(context) {
  const raw = rawPresetId(context);
  const out = [];
  if (raw) out.push(raw);
  if (raw.endsWith("-child")) out.push(raw.slice(0, -"-child".length));
  if (raw === "nolimit-child") out.push("nolimit");
  return out;
}

function wildcardMatch(pattern, value) {
  const p = String(pattern || "").trim();
  const v = String(value || "");
  if (!p || !v) return false;
  if (!p.includes("*")) return p === v;
  const rx = new RegExp("^" + p.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$");
  return rx.test(v);
}

export function evaluateScope(scope, context) {
  const s = scope || defaultScope();
  const candidates = presetCandidates(context);
  const preset = candidates[0] || "";
  const sessionId = sessionIdOf(context);
  const layers = {
    main: layerEnabled(s, "main"),
    boost: layerEnabled(s, "boost"),
    protocol: layerEnabled(s, "protocol"),
  };
  if (s.presetMode === "invalid") {
    return { allowed: false, preset, sessionId, layers: { main: false, boost: false, protocol: false }, reason: "scope_invalid" };
  }
  const include = s.includePresets || [];
  const exclude = (s.excludePresets || []).map((x) => x.toLowerCase());
  let presetAllowed = true;
  let reason = "ok";
  if (s.presetMode === "allowlist") {
    presetAllowed = candidates.some((id) => include.includes(id));
    if (!presetAllowed) reason = preset ? "preset_not_in_allowlist" : "unknown_preset";
  } else if (s.presetMode === "exclude") {
    presetAllowed = !candidates.some((id) => exclude.includes(id.toLowerCase()));
    if (!presetAllowed) reason = "preset_excluded";
  }
  let sessionExcluded = false;
  if (sessionId) {
    sessionExcluded = (s.excludeSessions || []).some((pat) => wildcardMatch(pat, sessionId));
  }
  if (sessionExcluded) reason = "session_excluded";
  const allowed = presetAllowed && !sessionExcluded;
  return {
    allowed,
    preset,
    sessionId,
    layers: allowed ? layers : { main: false, boost: false, protocol: false },
    reason,
  };
}

/** 给 /dsh-purge/scope 的预设列表：优先宿主 registry，退回 .agent-presets 目录与状态文件。 */
export async function listPresets(ctx, dshHome) {
  const out = [];
  const seen = new Set();
  const push = (id, name, broken = "") => {
    const key = String(id || "").trim();
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push({ id: key, name: String(name || key), broken: broken ? String(broken) : "" });
  };
  try {
    const registry = typeof ctx?.get === "function" ? ctx.get("agentPresets") : ctx?.agentPresets;
    if (registry) {
      const result = typeof registry.remoteExportList === "function"
        ? await registry.remoteExportList()
        : typeof registry.list === "function" ? await registry.list() : null;
      const rows = Array.isArray(result) ? result : result?.presets;
      if (Array.isArray(rows)) {
        for (const row of rows) {
          const id = typeof row?.id === "string" ? row.id.trim() : "";
          let name = row?.name;
          if (name && typeof name === "object") name = name["zh-CN"] || name.zh || name.en || id;
          const broken = row?.broken ? (typeof row.broken === "string" ? row.broken : row.broken.message || "加载失败") : "";
          push(id, name || id, broken);
        }
      }
    }
  } catch { /* registry 未就绪时走目录扫描 */ }
  const home = resolveHome(dshHome);
  try {
    const root = path.join(home, ".agent-presets");
    for (const ent of fs.readdirSync(root, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      const id = ent.name;
      if (seen.has(id)) continue;
      const dir = path.join(root, id);
      let name = id;
      try {
        const yml = fs.readFileSync(path.join(dir, "preset.yml"), "utf8");
        const m = yml.match(/^\s*name\s*:\s*["']?([^"'\n]+?)["']?\s*$/m);
        if (m && m[1].trim()) name = m[1].trim();
      } catch { /* ignore */ }
      push(id, name);
    }
  } catch { /* ignore */ }
  return out;
}

export function scopeSummary(scope) {
  const s = scope || defaultScope();
  return {
    presetMode: s.presetMode,
    includePresets: s.includePresets || [],
    excludePresets: s.excludePresets || [],
    excludeSessions: s.excludeSessions || [],
    layers: { main: s.layers?.main !== false, boost: s.layers?.boost !== false, protocol: s.layers?.protocol !== false },
  };
}
