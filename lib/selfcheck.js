// 逐层状态自检与锚点诊断。只读；不写宿主、不重启。
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import * as core from "./core.js";
import * as reapply from "./reapply.js";
import { readTuning } from "./tuning.js";
import { readScope, scopeSummary } from "./preset-scope.js";
import { listBackups, backupStatus } from "./backup.js";
import { resolveProfileDir } from "./self-insert.js";

function resolveHome(explicit) {
  const given = String(explicit || "").trim();
  if (given) return given;
  const env = String(process.env.DSH_HOME || "").trim();
  if (env) return env;
  return path.join(os.homedir(), ".dsh");
}

export function loadedPackageVersion() {
  try {
    return JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")).version || "";
  } catch { return ""; }
}

export function installedPackageVersion(profileDir) {
  if (!profileDir) return "";
  try {
    return JSON.parse(fs.readFileSync(path.join(profileDir, "node_modules", "dsh-purge-022", "package.json"), "utf8")).version || "";
  } catch { return ""; }
}

function readJsonFile(fp) {
  try { return JSON.parse(fs.readFileSync(fp, "utf8")); } catch { return null; }
}

export function presetStatuses(dshHome) {
  const home = resolveHome(dshHome);
  const dir = path.join(home, "redteam");
  const out = [];
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith(".json")); } catch { return out; }
  for (const name of names) {
    if (!/preset/i.test(name)) continue;
    const raw = readJsonFile(path.join(dir, name));
    if (!raw || typeof raw !== "object") continue;
    out.push({
      file: path.join(dir, name),
      id: String(raw.id || ""),
      name: String(raw.name || raw.id || name),
      ok: raw.ok === true,
      phase: String(raw.phase || ""),
      broken: raw.broken ? String(typeof raw.broken === "string" ? raw.broken : raw.broken.message || JSON.stringify(raw.broken)) : "",
      plugins: Number(raw.plugins) || 0,
      at: String(raw.at || ""),
      child: raw.child ? { id: raw.child.id || "", name: raw.child.name || "", broken: raw.child.broken || null } : null,
    });
  }
  return out;
}

/** 逐层自检：宿主定位 → 磁盘补丁 → 宿主标记 → 应用戳 → 进程/安装版本 → 提示词 → 预设 → 范围 → 备份。 */
export async function selfcheck(options = {}) {
  const dshHome = resolveHome(options.dshHome || core.findDshHome());
  const state = await core.gatherState();
  const profileDir = resolveProfileDir();
  const loadedVersion = loadedPackageVersion();
  const installedVersion = installedPackageVersion(profileDir);
  let stamp = null;
  try { stamp = reapply.readAppliedStamp(); } catch { stamp = null; }
  let stampMatch = false;
  try { stampMatch = reapply.patchesMatchInstall(); } catch { stampMatch = false; }
  let appliedAt = "";
  try { appliedAt = String(readJsonFile(path.join(dshHome, "dsh-purge", "applied.json"))?.at || ""); } catch { appliedAt = ""; }
  let hostMarkers = false;
  try { hostMarkers = state.ai_base ? core.hostCleanMarkersPresent(state.ai_base) : false; } catch { hostMarkers = false; }
  let overrideUi = null;
  try { overrideUi = await core.readOverrideForUi(dshHome); } catch { overrideUi = null; }
  const applied = state.display_applied ?? state.patches_applied ?? 0;
  const pending = state.display_pending ?? state.patches_pending ?? 0;
  const total = state.display_total ?? state.patches_total ?? 0;
  const skipped = state.display_skipped ?? state.patches_skipped ?? 0;
  const presets = presetStatuses(dshHome);
  const scope = readScope(dshHome);
  const tuning = readTuning(dshHome);
  const backups = listBackups(dshHome);
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok: !!ok, detail: String(detail || "") });

  add("host_located", !!state.ai_base, state.ai_base || core.missingAiBaseMessage());
  add("patches_on_disk", !!state.ai_base && pending === 0 && applied > 0, `${applied}/${total} applied, ${pending} pending, ${skipped} skipped`);
  add("host_markers", !!state.ai_base && hostMarkers, hostMarkers ? "宿主清洗标记已写入" : "宿主清洗标记缺失");
  add("applied_stamp", stampMatch, stamp ? `${stamp.version || "?"} / ${stamp.sha || "?"}${appliedAt ? " @ " + appliedAt : ""}` : "没有 applied.json");
  add("runtime_version", !installedVersion || loadedVersion === installedVersion, `进程加载 ${loadedVersion || "未知"} / profile 安装 ${installedVersion || "未知"}`);
  add("prompt_inject", !!overrideUi && !overrideUi.empty, overrideUi ? `${overrideUi.path}（${overrideUi.exists ? (overrideUi.customized ? "用户自定义" : "默认稿") : "文件未落盘，使用默认稿"}）` : "读取失败");
  add("presets", presets.length === 0 || presets.every((p) => p.ok), presets.length ? presets.map((p) => `${p.name}:${p.ok ? p.phase || "ok" : "broken"}`).join(" / ") : "尚无预设状态文件");
  add("scope", scope.presetMode !== "invalid", scope.presetMode === "invalid" ? String(scope.error || "配置无效") : `${scope.presetMode}（main/boost/protocol = ${scope.layers.main ? "on" : "off"}/${scope.layers.boost ? "on" : "off"}/${scope.layers.protocol ? "on" : "off"}）`);
  add("backups", true, backups.length ? `${backups.length} 份，最新 ${backups[0].id}` : "尚无安装级快照");

  const failed = checks.filter((c) => !c.ok);
  return {
    ok: failed.length === 0,
    generated_at: new Date().toISOString(),
    surface: state.surface,
    dsh_home: dshHome,
    ai_base: state.ai_base || "",
    desktop_install: state.desktop_install || "",
    profile_dir: profileDir || "",
    version: loadedVersion,
    installed_version: installedVersion,
    checks,
    failed: failed.map((c) => c.name),
    patches: { applied, pending, skipped, total, asar_still_sealed: !!state.asar_still_sealed },
    applied_stamp: stamp,
    presets,
    scope: scopeSummary(scope),
    scope_valid: scope.presetMode !== "invalid",
    tuning,
    backups: { dir: backupStatus(dshHome).dir, count: backups.length, latest: backups[0]?.id || "" },
    override: overrideUi ? { path: overrideUi.path, exists: overrideUi.exists, empty: overrideUi.empty, customized: overrideUi.customized } : null,
  };
}

/** 锚点诊断：对 pending / unmatched / missing_file 的补丁逐个报告目标文件、pattern 是否还在、.dshpurge.bak 是否存在。 */
export async function diagnose(options = {}) {
  const dshHome = resolveHome(options.dshHome || core.findDshHome());
  const state = await core.gatherState();
  const aiBase = state.ai_base || "";
  const files = aiBase ? core.targetFiles(aiBase, dshHome) : {};
  const textCache = new Map();
  const readText = (fp) => {
    if (textCache.has(fp)) return textCache.get(fp);
    let text = "";
    try { text = fs.readFileSync(fp, "utf8"); } catch { text = ""; }
    textCache.set(fp, text);
    return text;
  };
  const items = [];
  for (const p of core.ALL_PATCHES) {
    const st = state.patch_status?.[p.id];
    if (st !== "pending" && st !== "unmatched" && st !== "missing_file") continue;
    const keys = Array.isArray(p.file) ? p.file : [p.file];
    const replacements = Array.isArray(p.replacements)
      ? p.replacements
      : (Array.isArray(p.patterns) ? p.patterns : []).map((pattern) => ({ pattern, replace: p.replace || "" }));
    const targets = [];
    for (const key of keys) {
      const value = files[key];
      const list = Array.isArray(value) ? value : [value];
      for (const fp of list) {
        if (typeof fp !== "string" || !fp) continue;
        const exists = fs.existsSync(fp);
        let bytes = 0;
        let patternPresent = false;
        let backup = false;
        if (exists) {
          try { bytes = fs.statSync(fp).size; } catch { bytes = 0; }
          const text = readText(fp);
          patternPresent = replacements.some((r) => typeof r.pattern === "string" && r.pattern && text.includes(r.pattern));
          backup = fs.existsSync(fp + ".dshpurge.bak");
        }
        targets.push({ file: fp, exists, bytes, pattern_present: patternPresent, backup });
      }
    }
    items.push({
      id: p.id,
      name: p.name,
      layer: p.layer,
      status: st,
      optional: !!p.optional,
      target_keys: keys,
      replacements: replacements.length,
      targets,
      hint: targets.some((t) => t.pattern_present)
        ? "目标文件存在且至少一个锚点仍在；可重新应用，或查看该文件权限/只读状态。"
        : "锚点未命中：宿主版本可能变了，检查目标文件是否缺失、被上游改名或路径不对。",
    });
  }
  return {
    ok: items.length === 0,
    generated_at: new Date().toISOString(),
    ai_base: aiBase,
    pending_count: items.length,
    items,
    note: items.length === 0 ? "没有待处理补丁；所有可应用补丁都已落盘或为 na。" : "逐条列出待处理补丁的锚点与备份状态。",
  };
}

export function formatSelfcheck(report) {
  const out = [];
  out.push("dsh-purge 自检 / Selfcheck");
  out.push(`  总体: ${report.ok ? "✓ 通过" : "✗ 有失败项"}（${report.failed.length ? report.failed.join(", ") : "无"}）`);
  out.push(`  版本: 进程 ${report.version || "?"} / 安装 ${report.installed_version || "?"}`);
  out.push(`  宿主: ${report.surface}  ${report.ai_base || "未定位"}`);
  out.push(`  DSH_HOME: ${report.dsh_home}`);
  for (const c of report.checks) out.push(`  ${c.ok ? "✓" : "✗"} ${c.name}: ${c.detail}`);
  if (report.presets.length) {
    out.push("  预设:");
    for (const p of report.presets) out.push(`    ${p.ok ? "✓" : "✗"} ${p.name}（${p.id}）: ${p.ok ? p.phase || "ok" : p.broken || "broken"}`);
  }
  return out.join("\n");
}

export function formatDiagnose(report) {
  const out = [];
  out.push(`dsh-purge 锚点诊断 / Diagnose: ${report.pending_count} 条待处理`);
  for (const item of report.items) {
    out.push(`  #${item.id} ${item.name} [${item.status}]`);
    for (const t of item.targets) {
      out.push(`    ${t.exists ? "✓" : "✗"} ${t.file}（pattern=${t.pattern_present ? "在" : "不在"}, bak=${t.backup ? "有" : "无"}）`);
    }
    out.push(`    → ${item.hint}`);
  }
  if (!report.items.length) out.push("  ✓ 无待处理补丁");
  return out.join("\n");
}
