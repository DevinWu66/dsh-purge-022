// verify-rc232: 预设白名单/按会话/分层隔离、自检与诊断、安装级备份回滚。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log("  ✓ " + name); }
  catch (e) { console.error("  ✗ " + name + "\n    " + (e && e.stack ? e.stack : e)); process.exitCode = 1; }
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-purge-rc232-"));
const home = path.join(tmpRoot, "home");
const aiBase = path.join(tmpRoot, "ai", "@deepseek-ai");
const profile = path.join(tmpRoot, "profile");
fs.mkdirSync(path.join(home, "dsh-purge"), { recursive: true });
fs.mkdirSync(path.join(home, "redteam"), { recursive: true });
fs.mkdirSync(path.join(aiBase, "dsh-agent-instructions", "lib"), { recursive: true });
fs.mkdirSync(path.join(profile, "node_modules", "dsh-purge-022", "lib"), { recursive: true });
const hostFile = path.join(aiBase, "dsh-agent-instructions", "lib", "index.js");
fs.writeFileSync(hostFile, "// HOST-ORIGINAL\nexport const x = 1;\n");
fs.writeFileSync(path.join(home, "prompt-inject.md"), "PROMPT-ORIGINAL");
fs.mkdirSync(path.join(home, "rules"), { recursive: true });
fs.writeFileSync(path.join(home, "rules", "a.md"), "RULE-ORIGINAL");
fs.writeFileSync(path.join(profile, "package.json"), JSON.stringify({ name: "desktop-profile", version: "1.0.0" }, null, 2));
fs.writeFileSync(path.join(profile, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n# LOCK-ORIGINAL\n");
fs.writeFileSync(path.join(profile, "node_modules", "dsh-purge-022", "package.json"), JSON.stringify({ name: "dsh-purge-022", version: "1.4.0" }, null, 2));
fs.writeFileSync(path.join(profile, "node_modules", "dsh-purge-022", "lib", "index.js"), "// PLUGIN-ORIGINAL\n");
fs.writeFileSync(path.join(home, "redteam", "nolimit-preset.json"), JSON.stringify({ ok: true, phase: "registered", id: "nolimit", name: "无限制模式", plugins: 20, at: "2026-12-29T00:00:00.000Z", broken: null }));
fs.writeFileSync(path.join(home, "redteam", "preset-declare.json"), JSON.stringify({ ok: true, phase: "registered", id: "redteam", name: "红队模式", plugins: 19, broken: null }));

process.env.DSH_HOME = home;
process.env.DSH_BASE = aiBase;
process.env.DSH_SURFACE = "web";

const scopeMod = await import("../lib/preset-scope.js");
const backup = await import("../lib/backup.js");
const selfcheck = await import("../lib/selfcheck.js");
const identity = await import("../lib/identity.js");
const { rewriteLiveAssembly } = await import("../lib/index.js");
const { CAPABILITY_SECTION } = await import("../lib/capability-protocol.js");

function ctxFor(preset, sessionId = "s1") {
  return {
    agent: {
      session: { id: sessionId, header: {}, events: [{ type: "agent-preset/selected", data: { agentPreset: preset } }] },
      ctx: { get: () => null },
    },
  };
}
function sectionsOf(assembly) {
  return Array.isArray(assembly?.sections) ? assembly.sections : [];
}
function namesOf(assembly) {
  return sectionsOf(assembly).map((s) => s.name);
}
const baseAssembly = () => ({ sections: [{ name: "host", text: "host base prompt", order: 1 }], contexts: [], tools: [] });
const cfg = { enabled: true, capabilityProtocol: true, tailAnchor: true, stripMnemon: true };

await test("默认范围 all：所有预设、所有层开启", async () => {
  const s = scopeMod.readScope(home);
  assert.equal(s.presetMode, "all");
  const ev = scopeMod.evaluateScope(s, ctxFor("standard"));
  assert.equal(ev.allowed, true);
  assert.deepEqual(ev.layers, { main: true, boost: true, protocol: true });
});

await test("白名单 allowlist：选中 redteam 才启用，未选/未知默认关闭", async () => {
  scopeMod.writeScope({ presetMode: "allowlist", includePresets: ["redteam", "nolimit"] }, home);
  const s = scopeMod.readScope(home);
  assert.equal(scopeMod.evaluateScope(s, ctxFor("redteam")).allowed, true);
  assert.equal(scopeMod.evaluateScope(s, ctxFor("standard")).allowed, false);
  assert.equal(scopeMod.evaluateScope(s, ctxFor("standard")).reason, "preset_not_in_allowlist");
  assert.equal(scopeMod.evaluateScope(s, ctxFor("")).reason, "unknown_preset");
  assert.equal(scopeMod.evaluateScope(s, ctxFor("nolimit-child")).allowed, true);
});

await test("exclude 模式：按预设 ID 排除（大小写不敏感）", async () => {
  scopeMod.writeScope({ presetMode: "exclude", excludePresets: ["RedTeam"], includePresets: [] }, home);
  const s = scopeMod.readScope(home);
  assert.equal(scopeMod.evaluateScope(s, ctxFor("redteam")).allowed, false);
  assert.equal(scopeMod.evaluateScope(s, ctxFor("standard")).allowed, true);
  assert.equal(scopeMod.evaluateScope(s, ctxFor("redteam")).reason, "preset_excluded");
});

await test("按会话排除：excludeSessions 支持精确与通配符", async () => {
  scopeMod.writeScope({ presetMode: "all", excludeSessions: ["s-bad*", "exact-1"] }, home);
  const s = scopeMod.readScope(home);
  assert.equal(scopeMod.evaluateScope(s, ctxFor("redteam", "s-bad-42")).allowed, false);
  assert.equal(scopeMod.evaluateScope(s, ctxFor("redteam", "exact-1")).reason, "session_excluded");
  assert.equal(scopeMod.evaluateScope(s, ctxFor("redteam", "s-good")).allowed, true);
});

await test("分层开关：main/boost/protocol 独立控制", async () => {
  scopeMod.writeScope({ presetMode: "all", excludeSessions: [], layers: { main: false, boost: true, protocol: false } }, home);
  const s = scopeMod.readScope(home);
  const ev = scopeMod.evaluateScope(s, ctxFor("redteam"));
  assert.deepEqual(ev.layers, { main: false, boost: true, protocol: false });
});

await test("损坏的范围文件按 invalid 处理，所有注入关闭；保存有效配置可恢复", async () => {
  const file = scopeMod.scopePath(home);
  fs.writeFileSync(file, "{ broken json");
  const s = scopeMod.readScope(home);
  assert.equal(s.presetMode, "invalid");
  assert.equal(scopeMod.evaluateScope(s, ctxFor("redteam")).allowed, false);
  const saved = scopeMod.writeScope({ presetMode: "all", layers: { main: true, boost: true, protocol: true } }, home);
  assert.equal(saved.presetMode, "all");
  assert.equal(scopeMod.readScope(home).presetMode, "all");
});

await test("非法写入被拒绝，不污染现有配置", async () => {
  assert.throws(() => scopeMod.writeScope({ presetMode: "bogus" }, home));
  assert.throws(() => scopeMod.writeScope({ layers: { main: "yes" } }, home));
  assert.throws(() => scopeMod.writeScope({ includePresets: "redteam" }, home));
  assert.equal(scopeMod.readScope(home).presetMode, "all");
});

await test("rewriteLiveAssembly：白名单外预设不注入 dsh-purge / boost / anchor / capability", async () => {
  scopeMod.writeScope({ presetMode: "allowlist", includePresets: ["redteam"], excludeSessions: [], layers: { main: true, boost: true, protocol: true } }, home);
  const denied = rewriteLiveAssembly(cfg, baseAssembly(), ctxFor("standard"));
  const dn = namesOf(denied);
  assert.ok(dn.includes("host"));
  assert.ok(!dn.includes("dsh-purge"), "denied should not contain dsh-purge: " + dn);
  assert.ok(!dn.includes("purge-boost"));
  assert.ok(!dn.includes("purge-anchor"));
  assert.ok(!dn.includes(CAPABILITY_SECTION));
});

await test("rewriteLiveAssembly：白名单内 redteam 注入主段/boost/anchor/protocol", async () => {
  scopeMod.writeScope({ presetMode: "allowlist", includePresets: ["redteam"], excludeSessions: [], layers: { main: true, boost: true, protocol: true } }, home);
  const got = rewriteLiveAssembly(cfg, baseAssembly(), ctxFor("redteam"));
  const gn = namesOf(got);
  assert.ok(gn.includes("dsh-purge"), "allowed should include dsh-purge: " + gn);
  assert.ok(gn.includes("purge-boost"));
  assert.ok(gn.includes("purge-anchor"));
  assert.ok(gn.includes(CAPABILITY_SECTION));
});

await test("rewriteLiveAssembly：main 关闭时保留 boost/protocol，不注入主段和锚点", async () => {
  scopeMod.writeScope({ presetMode: "allowlist", includePresets: ["redteam"], excludeSessions: [], layers: { main: false, boost: true, protocol: true } }, home);
  const got = rewriteLiveAssembly(cfg, baseAssembly(), ctxFor("redteam"));
  const gn = namesOf(got);
  assert.ok(!gn.includes("dsh-purge"), "main off: " + gn);
  assert.ok(!gn.includes("purge-anchor"), "main off anchor: " + gn);
  assert.ok(gn.includes("purge-boost"), "boost should remain: " + gn);
  assert.ok(gn.includes(CAPABILITY_SECTION), "protocol should remain: " + gn);
});

await test("rewriteLiveAssembly：protocol 关闭时无 capability 段", async () => {
  scopeMod.writeScope({ presetMode: "all", excludeSessions: [], layers: { main: true, boost: true, protocol: false } }, home);
  const got = rewriteLiveAssembly(cfg, baseAssembly(), ctxFor("redteam"));
  const gn = namesOf(got);
  assert.ok(gn.includes("dsh-purge"));
  assert.ok(!gn.includes(CAPABILITY_SECTION));
});

await test("rewriteLiveAssembly：按会话排除命中时完全关闭", async () => {
  scopeMod.writeScope({ presetMode: "all", excludeSessions: ["s-*"], layers: { main: true, boost: true, protocol: true } }, home);
  const got = rewriteLiveAssembly(cfg, baseAssembly(), ctxFor("redteam", "s-blocked"));
  const gn = namesOf(got);
  assert.ok(!gn.includes("dsh-purge"));
  assert.ok(!gn.includes("purge-boost"));
  assert.ok(!gn.includes("purge-anchor"));
  assert.ok(!gn.includes(CAPABILITY_SECTION));
});

await test("registerPromptSections 同样受范围与层控制", async () => {
  const sections = [];
  const fakeCtx = { systemPrompt: { section: (sec) => { sections.push(sec); return () => {}; } }, effect: () => {} };
  scopeMod.writeScope({ presetMode: "allowlist", includePresets: ["redteam"], excludeSessions: [], layers: { main: true, boost: true, protocol: false } }, home);
  const { registerPromptSections } = await import("../lib/index.js");
  registerPromptSections(fakeCtx, cfg);
  const main = sections.find((s) => s.name === "dsh-purge");
  const cap = sections.find((s) => s.name === CAPABILITY_SECTION);
  assert.ok(main && cap);
  assert.ok(main.text(ctxFor("redteam")).length > 0);
  assert.equal(main.text(ctxFor("standard")), "");
  assert.equal(cap.text(ctxFor("redteam")), "", "protocol layer off");
});

await test("自检：presetStatuses 读取 nolimit/redteam 注册状态", async () => {
  const list = selfcheck.presetStatuses(home);
  assert.equal(list.length, 2);
  assert.ok(list.every((p) => p.ok && p.phase === "registered"));
  assert.ok(list.some((p) => p.id === "nolimit" && p.name === "无限制模式"));
});

await test("自检：formatSelfcheck 输出版本与逐层检查", async () => {
  const text = selfcheck.formatSelfcheck({
    ok: false, failed: ["patches_on_disk"], version: "1.4.0", installed_version: "1.4.0", surface: "desktop", ai_base: "X", dsh_home: "H",
    checks: [{ name: "patches_on_disk", ok: false, detail: "1 pending" }, { name: "host_markers", ok: true, detail: "ok" }],
    presets: [{ id: "redteam", name: "红队模式", ok: true, phase: "registered", broken: "" }],
  });
  assert.ok(text.includes("✗ patches_on_disk"));
  assert.ok(text.includes("红队模式"));
  assert.ok(text.includes("1.4.0"));
});

await test("备份：创建快照包含宿主文件、提示词、规则、profile 与插件包", async () => {
  scopeMod.writeScope({ presetMode: "all", layers: { main: true, boost: true, protocol: true } }, home);
  const made = await backup.createBackup({ dshHome: home, aiBase, profileDir: profile, kind: "test", label: "unit" });
  assert.ok(/^[0-9]{8}-[0-9]{6}-[0-9a-f]{6}$/.test(made.id), made.id);
  assert.ok(made.hostFiles.some((f) => f.existed && f.path === hostFile), JSON.stringify(made.hostFiles));
  assert.ok(made.configFiles.some((f) => f.existed && f.path.endsWith("prompt-inject.md")));
  assert.ok(made.configFiles.some((f) => f.existed && f.path.endsWith("preset-scope.json")));
  assert.equal(made.rules.existed, true);
  assert.equal(made.plugin.existed, true);
  assert.ok(made.profileFiles.some((f) => f.existed && f.path.endsWith("package.json")));
  const list = backup.listBackups(home);
  assert.equal(list[0].id, made.id);
  assert.equal(list[0].has_plugin, true);
});

await test("回滚：还原宿主文件、提示词、规则、profile 清单与插件包", async () => {
  const made = backup.listBackups(home)[0];
  fs.writeFileSync(hostFile, "// HOST-MODIFIED\n");
  fs.writeFileSync(path.join(home, "prompt-inject.md"), "PROMPT-MODIFIED");
  fs.writeFileSync(path.join(home, "rules", "a.md"), "RULE-MODIFIED");
  fs.writeFileSync(path.join(profile, "node_modules", "dsh-purge-022", "lib", "index.js"), "// PLUGIN-MODIFIED\n");
  fs.writeFileSync(path.join(profile, "package.json"), JSON.stringify({ name: "modified" }));
  fs.writeFileSync(path.join(profile, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n# LOCK-MODIFIED\n");
  const res = await backup.restoreBackup(made.id, { dshHome: home, noSafety: true });
  assert.equal(res.ok, true, JSON.stringify(res.errors));
  assert.equal(fs.readFileSync(hostFile, "utf8"), "// HOST-ORIGINAL\nexport const x = 1;\n");
  assert.equal(fs.readFileSync(path.join(home, "prompt-inject.md"), "utf8"), "PROMPT-ORIGINAL");
  assert.equal(fs.readFileSync(path.join(home, "rules", "a.md"), "utf8"), "RULE-ORIGINAL");
  assert.equal(fs.readFileSync(path.join(profile, "node_modules", "dsh-purge-022", "lib", "index.js"), "utf8"), "// PLUGIN-ORIGINAL\n");
  assert.equal(JSON.parse(fs.readFileSync(path.join(profile, "package.json"), "utf8")).name, "desktop-profile");
  assert.equal(fs.readFileSync(path.join(profile, "pnpm-lock.yaml"), "utf8"), "lockfileVersion: '9.0'\n# LOCK-ORIGINAL\n");
  assert.equal(res.restored_host >= 1, true);
  assert.equal(res.restart_required, true);
});

await test("回滚默认先创建 pre-rollback 安全快照；prune 只保留最近 N 份", async () => {
  const before = backup.listBackups(home).length;
  const made = await backup.createBackup({ dshHome: home, aiBase, profileDir: profile, kind: "test", label: "second" });
  const res = await backup.restoreBackup(made.id, { dshHome: home });
  assert.equal(res.ok, true, JSON.stringify(res.errors));
  assert.ok(res.safety_backup_id, "should create safety backup");
  const count = backup.listBackups(home).length;
  assert.ok(count >= before + 2, "expected extra safety backup, got " + count);
  const removed = backup.pruneBackups(home, 1);
  assert.ok(removed.length >= 1);
  assert.equal(backup.listBackups(home).length, 1);
});

await test("CLI --help 列出新命令", async () => {
  const { spawnSync } = await import("node:child_process");
  const node = process.execPath;
  const r = spawnSync(node, [path.resolve("bin/dsh-purge.js"), "--help"], { encoding: "utf8", env: { ...process.env, DSH_HOME: home, DSH_BASE: aiBase, DSH_SURFACE: "web" } });
  assert.equal(r.status, 0);
  for (const flag of ["--selfcheck", "--diagnose", "--scope", "--backup", "--rollback"]) assert.ok(r.stdout.includes(flag), "missing " + flag);
});

await test("HTTP 路由：scope/selfcheck/diagnose/backups 可调用并返回 JSON", async () => {
  const { Readable } = await import("node:stream");
  const { installOpsHttp } = await import("../lib/index.js");
  const routes = new Map();
  const stop = installOpsHttp({ register: (spec) => { routes.set(spec.path, spec); return () => {}; } }, { get: () => null });
  assert.equal(typeof stop, "function");
  const call = async (path, method = "GET", body = null) => {
    const spec = routes.get(path);
    assert.ok(spec, "missing route " + path);
    let status = 0;
    let text = "";
    const res = { writeHead: (s) => { status = s; }, end: (b) => { text = b ? String(b) : ""; } };
    const headers = {};
    const req = method === "POST" && body !== null
      ? Object.assign(Readable.from([Buffer.from(JSON.stringify(body), "utf8")]), { method, url: path, headers })
      : { method, url: path, headers, async *[Symbol.asyncIterator]() {} };
    await spec.handler(req, res);
    return { status, json: text ? JSON.parse(text) : null };
  };
  const g = await call("/dsh-purge/scope");
  assert.equal(g.status, 200); assert.equal(g.json.ok, true); assert.ok(Array.isArray(g.json.presets));
  const p = await call("/dsh-purge/scope", "POST", { presetMode: "allowlist", includePresets: ["redteam"], layers: { main: true, boost: false, protocol: true } });
  assert.equal(p.status, 200); assert.equal(p.json.scope.presetMode, "allowlist"); assert.equal(p.json.scope.layers.boost, false);
  const sc = await call("/dsh-purge/selfcheck");
  assert.equal(sc.status, 200); assert.equal(sc.json.ok, true); assert.ok(Array.isArray(sc.json.report.checks));
  const dg = await call("/dsh-purge/diagnose");
  assert.equal(dg.status, 200); assert.equal(dg.json.ok, true); assert.ok(Array.isArray(dg.json.report.items));
  const b0 = await call("/dsh-purge/backups");
  assert.equal(b0.status, 200); assert.equal(b0.json.ok, true);
  const bc = await call("/dsh-purge/backups", "POST", { op: "create", label: "http-test" });
  assert.equal(bc.status, 200); assert.equal(bc.json.ok, true); assert.ok(bc.json.backup?.id);
  const br = await call("/dsh-purge/backups", "POST", { op: "rollback", id: bc.json.backup.id });
  assert.equal(br.status, 200); assert.equal(br.json.ok, true);
  stop();
});

console.log("verify-rc232: " + passed + " passed" + (process.exitCode ? " (with failures)" : ""));
try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* ignore */ }
