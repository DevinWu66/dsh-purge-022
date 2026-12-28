// 安装级备份 / 回滚：宿主补丁文件、插件配置、规则目录、profile 清单与当前插件包。
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import * as core from "./core.js";
import * as rules from "./rules.js";
import { resolveProfileDir } from "./self-insert.js";

export const BACKUP_SCHEMA = 1;
export const BACKUP_DIRNAME = "backups";
export const DEFAULT_KEEP = 12;
const PLUGIN_PACKAGE = "dsh-purge-022";

function resolveHome(explicit) {
  const given = String(explicit || "").trim();
  if (given) return given;
  const env = String(process.env.DSH_HOME || "").trim();
  if (env) return env;
  return path.join(os.homedir(), ".dsh");
}

export function backupsRoot(dshHome) {
  return path.join(resolveHome(dshHome), "dsh-purge", BACKUP_DIRNAME);
}

function newId() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  return `${stamp}-${crypto.randomBytes(3).toString("hex")}`;
}

function sha256File(fp) {
  try {
    return crypto.createHash("sha256").update(fs.readFileSync(fp)).digest("hex");
  } catch { return ""; }
}

function dirBytes(dir) {
  let total = 0;
  try {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const fp = path.join(dir, ent.name);
      if (ent.isDirectory()) total += dirBytes(fp);
      else if (ent.isFile()) { try { total += fs.statSync(fp).size; } catch { /* ignore */ } }
    }
  } catch { /* ignore */ }
  return total;
}

function copyInto(src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
}

function copyTree(src, dest) {
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.cpSync(src, dest, { recursive: true, dereference: false });
}

function listTargets(files) {
  const out = [];
  for (const value of Object.values(files || {})) {
    const list = Array.isArray(value) ? value : [value];
    for (const fp of list) {
      if (typeof fp === "string" && fp && !out.includes(fp)) out.push(fp);
    }
  }
  return out;
}

/** 创建一份快照。默认在 $DSH_HOME/dsh-purge/backups/<id> 下保存 manifest 与副本。 */
export async function createBackup(options = {}) {
  const dshHome = resolveHome(options.dshHome || core.findDshHome());
  if (!dshHome) throw new Error("未定位 DSH 数据目录");
  let state = null;
  try { state = await core.gatherState(); } catch { state = null; }
  const aiBase = options.aiBase !== undefined ? options.aiBase : (state?.ai_base || "");
  const profileDir = options.profileDir !== undefined ? options.profileDir : resolveProfileDir();
  const id = options.id || newId();
  if (!/^[A-Za-z0-9._-]+$/.test(id)) throw new Error("无效的备份 id");
  const root = backupsRoot(dshHome);
  const dir = path.join(root, id);
  if (fs.existsSync(dir)) throw new Error("备份已存在：" + id);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });

  const manifest = {
    schema: BACKUP_SCHEMA,
    id,
    at: new Date().toISOString(),
    kind: String(options.kind || "manual"),
    label: String(options.label || ""),
    version: (() => { try { return JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")).version || ""; } catch { return ""; } })(),
    dshHome,
    aiBase: aiBase || "",
    profileDir: profileDir || "",
    hostFiles: [],
    configFiles: [],
    profileFiles: [],
    rules: { path: "", existed: false, stored: "" },
    plugin: { path: "", existed: false, stored: "", version: "" },
  };

  let index = 0;
  for (const fp of (aiBase ? listTargets(core.targetFiles(aiBase, dshHome)) : [])) {
    const stored = `host/${String(index++).padStart(3, "0")}-${path.basename(fp)}`;
    if (fs.existsSync(fp) && fs.statSync(fp).isFile()) {
      copyInto(fp, path.join(dir, stored));
      manifest.hostFiles.push({ path: fp, stored, existed: true, sha256: sha256File(fp), bytes: fs.statSync(fp).size });
    } else {
      manifest.hostFiles.push({ path: fp, stored: "", existed: false });
    }
  }

  const configPaths = [
    core.findOverrideFile ? core.findOverrideFile(dshHome) : "",
    path.join(dshHome, "dsh-purge", "tuning.json"),
    path.join(dshHome, "dsh-purge", "preset-scope.json"),
    path.join(dshHome, "dsh-purge", "refusal-patterns.json"),
    path.join(dshHome, "dsh-purge", "applied.json"),
  ].filter((fp, i, arr) => typeof fp === "string" && fp && arr.indexOf(fp) === i);
  index = 0;
  for (const fp of configPaths) {
    const stored = `config/${String(index++).padStart(3, "0")}-${path.basename(fp)}`;
    if (fs.existsSync(fp) && fs.statSync(fp).isFile()) {
      copyInto(fp, path.join(dir, stored));
      manifest.configFiles.push({ path: fp, stored, existed: true, sha256: sha256File(fp), bytes: fs.statSync(fp).size });
    } else {
      manifest.configFiles.push({ path: fp, stored: "", existed: false });
    }
  }

  try {
    const rdir = rules.rulesDir(dshHome);
    if (rdir && fs.existsSync(rdir) && fs.statSync(rdir).isDirectory()) {
      copyTree(rdir, path.join(dir, "rules"));
      manifest.rules = { path: rdir, existed: true, stored: "rules" };
    } else if (rdir) {
      manifest.rules = { path: rdir, existed: false, stored: "" };
    }
  } catch { /* 规则目录不可读时跳过 */ }

  if (profileDir && fs.existsSync(profileDir)) {
    index = 0;
    for (const name of ["package.json", "pnpm-lock.yaml", "cordis.patch.yml", "pnpm-workspace.yaml"]) {
      const fp = path.join(profileDir, name);
      const stored = `profile/${String(index++).padStart(3, "0")}-${name}`;
      if (fs.existsSync(fp) && fs.statSync(fp).isFile()) {
        copyInto(fp, path.join(dir, stored));
        manifest.profileFiles.push({ path: fp, stored, existed: true, sha256: sha256File(fp), bytes: fs.statSync(fp).size });
      } else {
        manifest.profileFiles.push({ path: fp, stored: "", existed: false });
      }
    }
    const pluginDir = path.join(profileDir, "node_modules", PLUGIN_PACKAGE);
    if (fs.existsSync(pluginDir) && fs.statSync(pluginDir).isDirectory()) {
      copyTree(pluginDir, path.join(dir, "plugin"));
      let pv = "";
      try { pv = JSON.parse(fs.readFileSync(path.join(pluginDir, "package.json"), "utf8")).version || ""; } catch { /* ignore */ }
      manifest.plugin = { path: pluginDir, existed: true, stored: "plugin", version: pv };
    } else {
      manifest.plugin = { path: pluginDir, existed: false, stored: "", version: "" };
    }
  }

  manifest.bytes = dirBytes(dir);
  fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(manifest, null, 2), { mode: 0o600 });
  try { pruneBackups(dshHome, options.keep || DEFAULT_KEEP, id); } catch { /* 清理失败不影响本次快照 */ }
  return { ...manifest, dir };
}

function readManifest(dir) {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
    if (!m || typeof m !== "object" || !m.id) return null;
    return m;
  } catch { return null; }
}

export function listBackups(dshHome) {
  const root = backupsRoot(dshHome);
  let entries = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch { return []; }
  const out = [];
  for (const name of entries) {
    if (!/^[A-Za-z0-9._-]+$/.test(name)) continue;
    const dir = path.join(root, name);
    const m = readManifest(dir);
    if (!m) continue;
    out.push({
      id: m.id,
      at: m.at,
      kind: m.kind,
      label: m.label,
      version: m.version,
      host_files: Array.isArray(m.hostFiles) ? m.hostFiles.filter((f) => f.existed).length : 0,
      config_files: Array.isArray(m.configFiles) ? m.configFiles.filter((f) => f.existed).length : 0,
      has_rules: !!m.rules?.existed,
      has_plugin: !!m.plugin?.existed,
      plugin_version: m.plugin?.version || "",
      bytes: typeof m.bytes === "number" ? m.bytes : dirBytes(dir),
    });
  }
  out.sort((a, b) => String(b.at || "").localeCompare(String(a.at || "")));
  return out;
}

export function pruneBackups(dshHome, keep = DEFAULT_KEEP, protectId = "") {
  const n = Number.isFinite(keep) && keep >= 1 ? Math.floor(keep) : DEFAULT_KEEP;
  const all = listBackups(dshHome);
  const root = backupsRoot(dshHome);
  const removed = [];
  for (const item of all.slice(n)) {
    if (protectId && item.id === protectId) continue;
    const dir = path.join(root, item.id);
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      removed.push(item.id);
    } catch { /* 删除失败保留 */ }
  }
  return removed;
}

function restoreOneFile(baseDir, entry) {
  if (!entry || typeof entry.path !== "string" || !entry.path) return;
  if (entry.existed) {
    const src = path.join(baseDir, entry.stored);
    if (!fs.existsSync(src)) throw new Error("备份副本缺失：" + entry.stored);
    fs.mkdirSync(path.dirname(entry.path), { recursive: true });
    fs.copyFileSync(src, entry.path);
    const got = sha256File(entry.path);
    if (entry.sha256 && got !== entry.sha256) throw new Error("还原校验失败：" + entry.path);
  } else {
    fs.rmSync(entry.path, { force: true });
  }
}

/** 还原一份快照；默认先给当前状态再拍一份 pre-rollback 快照。 */
export async function restoreBackup(id, options = {}) {
  const dshHome = resolveHome(options.dshHome || core.findDshHome());
  if (!/^[A-Za-z0-9._-]+$/.test(String(id || ""))) throw new Error("无效的备份 id");
  const root = backupsRoot(dshHome);
  const dir = path.join(root, id);
  const manifest = readManifest(dir);
  if (!manifest) throw new Error("找不到备份：" + id);
  let safety = null;
  if (!options.noSafety) {
    try {
      safety = await createBackup({ kind: "pre-rollback", label: "回滚前自动快照", dshHome, aiBase: manifest.aiBase, profileDir: manifest.profileDir });
    } catch { safety = null; }
  }
  const errors = [];
  let restoredHost = 0;
  let restoredConfig = 0;
  let restoredProfile = 0;
  for (const entry of manifest.hostFiles || []) {
    try { restoreOneFile(dir, entry); restoredHost += 1; } catch (e) { errors.push(String(e?.message || e)); }
  }
  for (const entry of manifest.configFiles || []) {
    try { restoreOneFile(dir, entry); restoredConfig += 1; } catch (e) { errors.push(String(e?.message || e)); }
  }
  for (const entry of manifest.profileFiles || []) {
    try { restoreOneFile(dir, entry); restoredProfile += 1; } catch (e) { errors.push(String(e?.message || e)); }
  }
  if (manifest.rules?.path) {
    try {
      const src = path.join(dir, manifest.rules.stored || "rules");
      if (manifest.rules.existed) {
        if (!fs.existsSync(src)) throw new Error("规则备份副本缺失");
        copyTree(src, manifest.rules.path);
      } else {
        fs.rmSync(manifest.rules.path, { recursive: true, force: true });
      }
    } catch (e) { errors.push("rules: " + String(e?.message || e)); }
  }
  if (manifest.plugin?.path) {
    try {
      const src = path.join(dir, manifest.plugin.stored || "plugin");
      if (manifest.plugin.existed) {
        if (!fs.existsSync(src)) throw new Error("插件包备份副本缺失");
        copyTree(src, manifest.plugin.path);
      } else {
        fs.rmSync(manifest.plugin.path, { recursive: true, force: true });
      }
    } catch (e) { errors.push("plugin: " + String(e?.message || e)); }
  }
  return {
    ok: errors.length === 0,
    id,
    restored_host: restoredHost,
    restored_config: restoredConfig,
    restored_profile: restoredProfile,
    safety_backup_id: safety?.id || "",
    errors,
    restart_required: true,
    note: "回滚完成。请完全退出 DSH（含托盘）后重开，宿主文件与插件版本才会重新加载。",
  };
}

export function backupStatus(dshHome) {
  const root = backupsRoot(dshHome);
  const backups = listBackups(dshHome);
  return { dir: root, count: backups.length, latest: backups[0]?.id || "", backups };
}
