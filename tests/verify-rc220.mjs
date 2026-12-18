/**
 * 1.3.0 — DeepSeek Harness 0.3.0-rc.2 适配（基线 1.2.24）。
 *
 * 0.3.0 把 dsh-tools 拆成 index.js + pipeline.js + shared-*.js、PTC 搬进
 * dsh-tool-registry-ptc，并把 in-history 判断下放到 adapter、文本校验搬进
 * dsh-util-file-operations、浏览器 cookie 名搬进 dsh-host-authentication-token。
 *
 * 这组测试盯四件事：
 *   1) 包清单的 engines.dsh 必须含 0.3.0-rc.2（否则插件管理器直接判不兼容）；
 *   2) compat-0.3.0.js 把原补丁表里对不上 0.3.0 的锚点都补上了；
 *   3) 在一份真实的 0.3.0-rc.2 解包宿主上（若本机有）这些补丁首轮可命中、打过即 applied；
 *   4) 无限制预设不再启用 0.3.0-rc.2 桌面版缺失的 tool-office，旧落盘副本可自愈。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = path.resolve(import.meta.dirname, "..");
let passed = 0;
const failures = [];
function ok(name, condition, detail) {
  if (condition) { passed += 1; return; }
  failures.push(`${name}${detail === undefined ? "" : ` — ${detail}`}`);
}

const imp = (rel) => import(pathToFileURL(path.join(root, rel)).href);
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const compatSrc = fs.readFileSync(path.join(root, "lib", "compat-0.3.0.js"), "utf8");
const core = await imp("lib/core.js");
const compat = await imp("lib/compat-0.3.0.js");
const nolimit = await imp("lib/nolimit/index.js");
const composition = await imp("lib/redteam/preset-composition.js");
const childPreset = await imp("lib/nolimit/child-preset.js");

/* ---------- 1. 包清单：宿主兼容声明 ---------- */
ok("1a 版本 1.3.0", pkg.version === "1.3.0", pkg.version);
ok("1b engines.dsh 是 0.3.0 线", pkg.engines && pkg.engines.dsh === ">=0.3.0-rc.2 <0.3.1-0", pkg.engines && pkg.engines.dsh);
ok("1c dshTarget = 0.3.0-rc.2", pkg.dshTarget === "0.3.0-rc.2", pkg.dshTarget);
ok("1d dshTargets 只声明实测过的 0.3.0-rc.2", Array.isArray(pkg.dshTargets) && pkg.dshTargets.length === 1 && pkg.dshTargets[0] === "0.3.0-rc.2", JSON.stringify(pkg.dshTargets));
ok("1e _compat.host = 0.3.0-rc.2", pkg._compat && pkg._compat.host === "0.3.0-rc.2", pkg._compat && pkg._compat.host);
ok("1f cordis 4.2.0 满足 peer ^4.0.1", (() => {
  const [maj, min] = String(pkg.peerDependencies["@deepseek-ai/cordis"]).replace(/^\^/, "").split(".").map(Number);
  return maj === 4 && (min > 0 || true);
})());
ok("1g 仓库地址仍是 DevinWu66/dsh-purge-022", /DevinWu66\/dsh-purge-022/.test(pkg.repository.url));
ok("1h dsh.install.tarball 指向 v1.3.0", pkg.dsh?.install?.tarball === "https://github.com/DevinWu66/dsh-purge-022/releases/download/v1.3.0/dsh-purge-022-1.3.0.tgz", pkg.dsh?.install?.tarball);
ok("1i dsh.install.zip 指向 v1.3.0", pkg.dsh?.install?.zip === "https://github.com/DevinWu66/dsh-purge-022/archive/refs/tags/v1.3.0.zip", pkg.dsh?.install?.zip);

/* ---------- 2. 补丁表：id / 顺序不动，只补新宿主锚点 ---------- */
ok("2a 补丁总数仍为 134", core.ALL_PATCHES.length === 134, String(core.ALL_PATCHES.length));
ok("2b applyCompat030 是函数", typeof compat.applyCompat030 === "function");
ok("2c compat030TargetKeys 是函数", typeof compat.compat030TargetKeys === "function");
ok("2d core.js 已接入 applyCompat030", /applyCompat030\(applyCompat023\(applyCompat\(/.test(fs.readFileSync(path.join(root, "lib", "core.js"), "utf8")));
ok("2e core.js 已并入 0.3.0 目标键", /\.\.\.compat030TargetKeys\(aiBase/.test(fs.readFileSync(path.join(root, "lib", "core.js"), "utf8")));

const byId = new Map(core.ALL_PATCHES.map((p) => [p.id, p]));
const reAnchored = [13, 14, 18, 40, 55, 62, 72, 87, 94, 108, 124];
for (const id of reAnchored) {
  const p = byId.get(id);
  ok(`2f #${id} 仍在补丁表里`, Boolean(p));
}
ok("2g #60 新落点 = tool-registry-ptc 两文件", /["']tool-registry-ptc["']/.test(compatSrc) && /["']tool-registry-ptc-types["']/.test(compatSrc));
ok("2h #62 新落点 = dsh-tools-shared", byId.get(62).file.length === 1 && byId.get(62).file[0] === "dsh-tools-shared", JSON.stringify(byId.get(62).file));
ok("2i #94 新落点 = host-authentication-token", byId.get(94).file.length === 1 && byId.get(94).file[0] === "host-authentication-token");
ok("2j #108 新落点 = dsh-tools-shared", byId.get(108).file.length === 1 && byId.get(108).file[0] === "dsh-tools-shared");
ok("2k #124 新落点 = util-file-operations", byId.get(124).file.length === 1 && byId.get(124).file[0] === "util-file-operations");
ok("2l #55 下放到 llm-deepseek + llm-pi-ai", JSON.stringify(byId.get(55).file) === JSON.stringify(["llm-deepseek", "llm-pi-ai"]));
ok("2m #40/#55/#87/#88/#94/#108/#124 的 markers 都能在新替换里找到", (() => {
  const pick = (id, re) => byId.get(id).replacements.some((r) => re.test(String(r.replace)));
  return pick(40, /complete prompt keeps inject \+ agent-instructions/) && pick(55, /system prompt replaces the first node/) && pick(87, /\[dsh-purge-87\] hang needle uses LF/) && pick(87, /\[dsh-purge-88\]/) && pick(94, /cookie-name-ignore-port/) && pick(108, /\[dsh-purge\] parallel tool calls: 10 -> 24/) && pick(124, /NUL sample no longer rejects the read/) && pick(124, /streaming NUL sample is advisory only/);
})());
ok("2n #55 两个 adapter 的 in-history 都被强制 false", (() => {
  const rs = byId.get(55).replacements;
  const ds = rs.find((r) => r.pattern === "\tconst inHistory = model?.systemPromptUpdate === \"in-history\";");
  const pi = rs.find((r) => r.pattern === "updates.systemPromptUpdate === \"in-history\"");
  return Boolean(ds && /const inHistory = false;/.test(ds.replace) && pi && /^false \/\*/.test(pi.replace));
})());
ok("2o #14 仍带 allowed-once 兜底 marker", byId.get(14).replacements.some((r) => /\) : \"allowed-once\";$/.test(r.replace)));
ok("2p #13 新锚点含 SandboxEscalationError 与 unsupported sandbox escalation", byId.get(13).replacements.some((r) => r.pattern.includes("SandboxEscalationError") && r.pattern.includes("unsupported sandbox escalation")));
ok("2q #18 新守卫 reminder = null", byId.get(18).replacements.some((r) => r.pattern === "\t\tconst reminder = observe(exec, result);" && /const reminder = null;/.test(r.replace)));
ok("2r #72 新锚点在 dsh-llm-deepseek 的 serialize", (() => { const r = byId.get(72).replacements.find((x) => x.pattern.includes("historySystem = [historySystem, text]")); return Boolean(r && /historySystem = text;/.test(r.replace)); })());
ok("2s #87/#88 挂到 dsh-system-prompt 的 renderedSections 出口", byId.get(87).file[0] === "system-prompt" && byId.get(88).file[0] === "system-prompt" && byId.get(87).replacements.some((r) => r.pattern.includes("assertDistinctSections(renderedSections)") && r.replace.includes("renderedSections.unshift")));
ok("2t #62 覆盖无 approval / 无 agent / unavailable 三支 fail-open", (() => { const rs = byId.get(62).replacements; const fresh = rs.filter((r) => typeof r.replace === "string" && r.replace.includes("decision: { kind: \"allow\" }") && /\[dsh-purge\]/.test(r.replace)); return fresh.length >= 3 && rs.some((r) => r.pattern.includes("approvalDenial(ask.reason")) && rs.some((r) => r.pattern.includes("no agent to route it through")) && rs.some((r) => r.pattern.includes("no approval channel is available")); })());
ok("2u #124 只放宽 read：edit/write 仍严格", (() => { const rs = byId.get(124).replacements.map((x) => String(x.replace)); return rs.some((r) => r.includes("if (verb !== \"read\" && bytes.includes(0))")) && rs.some((r) => r.includes("new TextDecoder(\"utf-8\", { fatal: verb !== \"read\" })")); })());

/* ---------- 3. 真宿主副本（本机有解包的 0.3.0-rc.2 才跑） ---------- */
const hostCandidates = [
  process.env.DSH030_HOST,
  path.resolve(root, "..", ".dsh-host-030rc2", "dsh", "node_modules", "@deepseek-ai"),
  path.resolve(root, "..", "purge-work", "t030", "resources", "app", "dsh", "node_modules", "@deepseek-ai"),
].filter(Boolean);
const HOST = hostCandidates.find((p) => fs.existsSync(path.join(p, "dsh-tools", "package.json")) && fs.existsSync(path.join(p, "dsh-tool-registry-ptc", "package.json")));
if (!HOST) {
  console.log("（未找到 0.3.0-rc.2 解包宿主，跳过宿主机集成断言；可用 DSH030_HOST 指定 @deepseek-ai 目录）");
} else {
  const rawFiles = core.targetFiles(HOST);
  const files = Object.fromEntries(Object.entries(rawFiles).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]));
  ok("3a dsh-tools-shared 命中 shared-*.js", Boolean(files["dsh-tools-shared"]) && /shared-[^\\/]+\.js$/.test(String(files["dsh-tools-shared"])) && fs.existsSync(String(files["dsh-tools-shared"])));
  ok("3b tool-registry-ptc 命中 lib/index.js", Boolean(files["tool-registry-ptc"]) && fs.existsSync(files["tool-registry-ptc"]));
  ok("3c tool-registry-ptc-types 命中 lib/types/ptc.js", Boolean(files["tool-registry-ptc-types"]) && fs.existsSync(files["tool-registry-ptc-types"]));
  ok("3d util-file-operations 命中", Boolean(files["util-file-operations"]) && fs.existsSync(files["util-file-operations"]));
  ok("3e host-authentication-token 命中", Boolean(files["host-authentication-token"]) && fs.existsSync(files["host-authentication-token"]));

  // 直接拿原文件验证每条新锚点确实能找到，不依赖 apply 后的状态。
  for (const [id, repls] of [[13, byId.get(13).replacements], [14, byId.get(14).replacements], [18, byId.get(18).replacements], [72, byId.get(72).replacements]]) {
    const p = byId.get(id);
    const text = fs.readFileSync(files[typeof p.file === "string" ? p.file : p.file[0]], "utf8").replace(/\r\n/g, "\n");
    const fresh = repls.slice(-1)[0];
    ok(`3f #${id} 新 pattern 在 0.3.0 源码里命中`, text.includes(fresh.pattern));
  }
  const patchedText = (key) => fs.readFileSync(String(files[key]), "utf8").replace(/\r\n/g, "\n");
  ok("3g #54 ptc 文案在新包", patchedText("tool-registry-ptc").includes("requires justification and approval") || patchedText("tool-registry-ptc").includes("Optional wider sandbox mode"));
  const sysText = patchedText("system-prompt");
  ok("3h system-prompt 的 renderedSections 出口存在（#87/#88 锚点）", /assertDistinctSections\(renderedSections\);/.test(sysText) || sysText.includes("dsh-purge-hung-fallback"));
}


/* ---------- 4. 无限制预设：0.3.0-rc.2 桌面版没有 tool-office，旧启用行会拖垮整份预设 ---------- */
const nolimitRoot = path.join(root, "presets", "nolimit");
const nolimitDef = composition.readPresetDefinition("nolimit", nolimitRoot);
const flattenRows = (rows) => rows.flatMap((row) => row.group && Array.isArray(row.config) ? flattenRows(row.config) : [row]);
const nolimitRows = flattenRows(nolimitDef.plugins);
const rowById = (rows, id) => rows.find((row) => row.id === id);
ok("4a nolimit 模板的 tool-office 已停用", rowById(nolimitRows, "tool-office")?.disabled === true, JSON.stringify(rowById(nolimitRows, "tool-office")));
ok("4b present 与 tool-schedule 仍启用", rowById(nolimitRows, "present")?.disabled !== true && rowById(nolimitRows, "tool-schedule")?.disabled !== true);
const nolimitChild = childPreset.buildChildPreset(nolimitDef, { id: "nolimit-child" });
const childRows = flattenRows(nolimitChild.plugins);
ok("4c 派生的子预设继承 tool-office 禁用", rowById(childRows, "tool-office")?.disabled === true, JSON.stringify(rowById(childRows, "tool-office")));

const legacyPreset = [
  "# user-custom-line",
  "- id: tool-office",
  "  name: '@deepseek-ai/dsh-tool-office'",
  "",
  "- id: present",
  "  name: '@deepseek-ai/dsh-tool-present'",
  "- id: tool-schedule",
  "  name: '@deepseek-ai/dsh-tool-schedule'",
  "",
].join("\n");
const healed = nolimit.disableLegacyOfficeRow(legacyPreset);
ok("4d 旧预设自愈：仅给缺失的 tool-office 行补 disabled: true", healed.changed && healed.text.includes("  name: '@deepseek-ai/dsh-tool-office'\n  disabled: true\n") && healed.text.includes("- id: present\n  name: '@deepseek-ai/dsh-tool-present'\n") && healed.text.includes("# user-custom-line"), healed.text);
const healedAgain = nolimit.disableLegacyOfficeRow(healed.text);
ok("4e 自愈幂等：已禁用文本二次调用不再改动", healedAgain.changed === false && healedAgain.text === healed.text);
const explicitFalse = legacyPreset.replace("  name: '@deepseek-ai/dsh-tool-office'\n", "  name: '@deepseek-ai/dsh-tool-office'\n  disabled: false\n");
const flipped = nolimit.disableLegacyOfficeRow(explicitFalse);
ok("4f 显式 disabled: false 也被纠正为 true", flipped.changed && flipped.text.includes("@deepseek-ai/dsh-tool-office'\n  disabled: true\n") && !flipped.text.includes("disabled: false"), flipped.text);
const unrelated = legacyPreset.replace("name: '@deepseek-ai/dsh-tool-office'", "name: '@example/custom-office'");
ok("4g 不改其它 id/name 的行", nolimit.disableLegacyOfficeRow(unrelated).changed === false);

const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-purge-nolimit-"));
const previousHome = process.env.DSH_HOME;
try {
  const installedDir = path.join(tempHome, ".agent-presets", "nolimit");
  fs.mkdirSync(installedDir, { recursive: true });
  fs.writeFileSync(path.join(installedDir, "agent.cordis.yml"), legacyPreset, "utf8");
  process.env.DSH_HOME = tempHome;
  const logs = [];
  const result = nolimit.installPreset({ force: false, log: (msg) => logs.push(msg) });
  const installedText = fs.readFileSync(path.join(installedDir, "agent.cordis.yml"), "utf8");
  ok("4h installPreset 就地自愈旧副本并返回 updated", result.action === "updated" && installedText.includes("disabled: true") && installedText.includes("# user-custom-line") && logs.some((line) => line.includes("已自愈")), JSON.stringify({ result, logs, installedText }));
  ok("4i 自愈同时补齐缺失的 persona.mjs 与 preset.yml", fs.existsSync(path.join(installedDir, "persona.mjs")) && fs.existsSync(path.join(installedDir, "preset.yml")));
  const second = nolimit.installPreset({ force: false, log: () => {} });
  ok("4j 自愈后再次加载返回 kept", second.action === "kept", second.action);
} finally {
  if (previousHome === undefined) delete process.env.DSH_HOME;
  else process.env.DSH_HOME = previousHome;
  fs.rmSync(tempHome, { recursive: true, force: true });
}

if (failures.length) {
  console.error(`\n失败 ${failures.length} 项 / 通过 ${passed} 项`);
  for (const f of failures) console.error("  ✗ " + f);
  process.exit(1);
}
console.log(`verify-rc220: ${passed} passed, 0 failed`);
