/**
 * 1.4.0 — DeepSeek Harness 0.4.0-rc.1 适配（基线 1.3.0）。
 *
 * 0.4.0-rc.1 在 0.3.0 的基础上继续改了三处补丁锚点：
 *   · #60 run_code 加宽参数描述搬进 dsh-sandbox 的 ESCALATION_SCHEMA_FIELDS.program，
 *     escalationGuidance 改写成 “this complete program and its nested tool calls”，
 *     并新增 remoteDenialGuidance 的远端说明；
 *   · #93 桌面壳单实例回调从 `claimDesktopSingleInstance(app, () => {` 改成 `(data) => {`；
 *   · #126 dsh-compaction-basic 的默认压缩阈值从 .8 改成 .9（保留比例仍为 .16）。
 * 另外 dsh-tool-workflow 整包移除，#104 在 0.4.0 上自然为 na。
 *
 * 这组测试盯四件事：
 *   1) 包清单的 engines.dsh 必须含 0.4.0-rc.1（否则插件管理器直接判不兼容）；
 *   2) compat-0.4.0.js 已接入 BASE_PATCHES，只追加 0.4.0 形态的新锚点 / 新落点；
 *   3) 在一份真实的 0.4.0-rc.1 解包宿主上（若本机有）新锚点都能在原文件里找到；
 *   4) 134 条补丁 id / 顺序不变，旧锚点保留（append-only）。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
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
const coreSrc = fs.readFileSync(path.join(root, "lib", "core.js"), "utf8");
const compatSrc = fs.readFileSync(path.join(root, "lib", "compat-0.4.0.js"), "utf8");
const core = await imp("lib/core.js");
const compat = await imp("lib/compat-0.4.0.js");

/* ---------- 1. 包清单：宿主兼容声明 ---------- */
ok("1a 版本 1.4.0", pkg.version === "1.4.0", pkg.version);
ok("1b engines.dsh 是 0.4.0 线", pkg.engines && pkg.engines.dsh === ">=0.4.0-rc.1 <0.4.1-0", pkg.engines && pkg.engines.dsh);
ok("1c dshTarget = 0.4.0-rc.1", pkg.dshTarget === "0.4.0-rc.1", pkg.dshTarget);
ok("1d dshTargets 只声明实测过的 0.4.0-rc.1", Array.isArray(pkg.dshTargets) && pkg.dshTargets.length === 1 && pkg.dshTargets[0] === "0.4.0-rc.1", JSON.stringify(pkg.dshTargets));
ok("1e _compat.host = 0.4.0-rc.1", pkg._compat && pkg._compat.host === "0.4.0-rc.1", pkg._compat && pkg._compat.host);
ok("1f _compat.base = 1.3.0", pkg._compat && pkg._compat.base === "1.3.0", pkg._compat && pkg._compat.base);
ok("1g cordis 4.3.0 满足 peer ^4.0.1", (() => {
  const req = String(pkg.peerDependencies["@deepseek-ai/cordis"] || "");
  return /^\^4\./.test(req) && req === "^4.0.1";
})(), pkg.peerDependencies["@deepseek-ai/cordis"]);
ok("1h 仓库地址仍是 DevinWu66/dsh-purge-022", /DevinWu66\/dsh-purge-022/.test(pkg.repository.url));
ok("1i dsh.install.tarball 指向 v1.4.0", pkg.dsh?.install?.tarball === "https://github.com/DevinWu66/dsh-purge-022/releases/download/v1.4.0/dsh-purge-022-1.4.0.tgz", pkg.dsh?.install?.tarball);
ok("1j dsh.install.zip 指向 v1.4.0", pkg.dsh?.install?.zip === "https://github.com/DevinWu66/dsh-purge-022/archive/refs/tags/v1.4.0.zip", pkg.dsh?.install?.zip);
ok("1k verify:040 脚本已登记", pkg.scripts?.["verify:040"] === "node tests/verify-rc230.mjs", pkg.scripts?.["verify:040"]);

/* ---------- 2. 补丁表：id / 顺序不动，只补 0.4.0 新锚点 ---------- */
ok("2a 补丁总数仍为 134", core.ALL_PATCHES.length === 134, String(core.ALL_PATCHES.length));
ok("2b applyCompat040 是函数", typeof compat.applyCompat040 === "function");
ok("2c core.js 已 import applyCompat040", /import \{ applyCompat040 \} from "\.\/compat-0\.4\.0\.js"/.test(coreSrc));
ok("2d BASE_PATCHES 已包 applyCompat040", /applyCompat040\(applyCompat030\(applyCompat023\(applyCompat\(/.test(coreSrc));
ok("2e compat-0.4.0.js 只追加新锚点 / 覆盖 file，不删旧替换", /APPEND_REPLACEMENTS/.test(compatSrc) && /p\.replacements = \[\.\.\.list, \.\.\.extra\]/.test(compatSrc));

const byId = new Map(core.ALL_PATCHES.map((p) => [p.id, p]));
ok("2f #60 仍在补丁表里", Boolean(byId.get(60)));
ok("2g #93 仍在补丁表里", Boolean(byId.get(93)));
ok("2h #126 仍在补丁表里", Boolean(byId.get(126)));
ok("2i #13/#14 仍在补丁表里", Boolean(byId.get(13)) && Boolean(byId.get(14)));

const p60 = byId.get(60);
ok("2j #60 落点 = escalation + tool-registry-ptc 两文件", JSON.stringify(p60.file) === JSON.stringify(["escalation", "tool-registry-ptc", "tool-registry-ptc-types"]), JSON.stringify(p60.file));
ok("2k #60 新 escalationGuidance 锚点（and its nested tool calls）", p60.replacements.some((r) => typeof r.pattern === "string" && r.pattern.includes("approves this complete program and its nested tool calls for one execution only")));
ok("2l #60 新 remoteDenialGuidance 锚点", p60.replacements.some((r) => typeof r.pattern === "string" && r.pattern.includes("Remote-host escalation approves only bound tools on that host")));
ok("2m #60 旧锚点仍在（append-only）", p60.replacements.some((r) => r.pattern === "Wider sandbox mode for this complete program execution; requires justification and approval."));
ok("2n #60 marker 仍是旧文案", p60.markers.includes("Continue the program; approval is auto-granted. // [dsh-purge] official run_code approval teaching removed") && p60.markersAny === true);

const p93 = byId.get(93);
ok("2o #93 新锚点 = claimDesktopSingleInstance(app, (data) => {", p93.replacements.some((r) => r.pattern === "if (claimDesktopSingleInstance(app, (data) => {" && /\[dsh-purge\] desktop exit trace/.test(r.replace)));
ok("2p #93 旧锚点保留（append-only）", p93.replacements.some((r) => typeof r.pattern === "string" && r.pattern.includes("focusPrimaryWindow();")));
ok("2q #93 marker 不变", JSON.stringify(p93.markers) === JSON.stringify(["[dsh-purge] desktop exit trace"]));

const p126 = byId.get(126);
ok("2r #126 新锚点 = DEFAULT_THRESHOLD_RATIO = .9 → .95", p126.replacements.some((r) => r.pattern === "const DEFAULT_THRESHOLD_RATIO = .9;" && r.replace.includes("const DEFAULT_THRESHOLD_RATIO = .95;")));
ok("2s #126 旧 .8 锚点保留（append-only）", p126.replacements.some((r) => r.pattern === "const DEFAULT_THRESHOLD_RATIO = .8;"));
ok("2t #126 markers 仍是 .95 + .5 两项全中", JSON.stringify(p126.markers) === JSON.stringify(["const DEFAULT_THRESHOLD_RATIO = .95;", "const DEFAULT_RETAIN_RATIO = .5;"]));

/* ---------- 2.5 重启前的宿主清洗判定：0.4.0 的身份默认值在 schema 里，不在字面量上 ---------- */
const { hostPromptKeepsInject } = await imp("lib/host-clean.js");
const rc1PatchedShape = [
  "\t\tincludeHarnessIdentity: z.boolean().default(false).volatile(),",
  "\t\t\ttext: () => config.includeHarnessIdentity.get() ? \"You are an AI agent powered by DeepSeek Harness.\" : \"\"",
  "\t\tconst transformed = await this.ctx.waterfall(scopeTarget(this, scope), \"system-prompt/assemble\", assembly, context, () => Promise.resolve(assembly));",
  "\t\t// [dsh-purge] complete prompt keeps inject + agent-instructions: purge sections survive a complete section",
].join("\n");
const rc1OriginalShape = rc1PatchedShape.replace("default(false)", "default(true)");
ok("2u 0.4.0-rc.1 已洗宿主（身份默认 false、保留 inject 标记）判定为 clean", hostPromptKeepsInject(rc1PatchedShape) === true);
ok("2v 0.4.0-rc.1 未洗宿主（身份默认 true）仍判定为脏", hostPromptKeepsInject(rc1OriginalShape) === false);
ok("2w 旧版 identity stripped + keeps inject 双标记仍判定为 clean", hostPromptKeepsInject("// [dsh-purge] identity stripped\n// [dsh-purge] complete prompt keeps inject\n") === true);
ok("2x 非系统提示词模块不误判为 clean", hostPromptKeepsInject("hello") === false);

/* ---------- 3. 真宿主副本（本机有解包的 0.4.0-rc.1 才跑） ---------- */
const hostCandidates = [
  process.env.DSH040_HOST,
  path.resolve(root, "..", ".dsh-host-040rc1", "dsh", "node_modules", "@deepseek-ai"),
  path.resolve(root, "..", "adapt040", "inst040", "resources", "app", "dsh", "node_modules", "@deepseek-ai"),
].filter(Boolean);
const HOST = hostCandidates.find((p) => fs.existsSync(path.join(p, "dsh-tool-registry-ptc", "package.json")) && fs.existsSync(path.join(p, "dsh-sandbox", "package.json")) && fs.existsSync(path.join(p, "dsh-compaction-basic", "package.json")));
if (!HOST) {
  console.log("（未找到 0.4.0-rc.1 解包宿主，跳过宿主机集成断言；可用 DSH040_HOST 指定 @deepseek-ai 目录）");
} else {
  const rawFiles = core.targetFiles(HOST);
  const one = (k) => { const v = rawFiles[k]; return Array.isArray(v) ? v[0] : v; };
  ok("3a dsh-tools-shared 命中 shared-*.js", Boolean(one("dsh-tools-shared")) && /shared-[^\\/]+\.js$/.test(String(one("dsh-tools-shared"))) && fs.existsSync(String(one("dsh-tools-shared"))));
  ok("3b tool-registry-ptc 命中 lib/index.js", Boolean(one("tool-registry-ptc")) && fs.existsSync(one("tool-registry-ptc")));
  ok("3c tool-registry-ptc-types 命中 lib/types/ptc.js", Boolean(one("tool-registry-ptc-types")) && fs.existsSync(one("tool-registry-ptc-types")));
  ok("3d escalation 命中 dsh-sandbox/lib/index.js", /dsh-sandbox[\\/]lib[\\/]index\.js$/.test(String(one("escalation"))) && fs.existsSync(String(one("escalation"))));
  ok("3e util-file-operations 命中", Boolean(one("util-file-operations")) && fs.existsSync(one("util-file-operations")));
  ok("3f host-authentication-token 命中", Boolean(one("host-authentication-token")) && fs.existsSync(one("host-authentication-token")));
  ok("3g compaction-basic 命中", Boolean(one("compaction-basic")) && fs.existsSync(one("compaction-basic")));

  const text = (k) => fs.readFileSync(String(one(k)), "utf8").replace(/\r\n/g, "\n");
  const sandbox = text("escalation");
  ok("3h #60 旧替换 1/2 能命中 dsh-sandbox 的 program 描述", sandbox.includes("Wider sandbox mode for this complete program execution; requires justification and approval.") && sandbox.includes("Reason this complete program needs wider access, shown to the user for approval. Use the language of the user’s current request."));
  const ptc = text("tool-registry-ptc");
  ok("3i #60 新 escalationGuidance 锚点在 ptc index", ptc.includes(" A sandbox escalation approves this complete program and its nested tool calls for one execution only. Request wider access only after evidence of a denial. Earlier effects may already have completed: inspect them before explicitly retrying. Programs are never replayed automatically."));
  ok("3j #60 新 remoteDenialGuidance 锚点在 ptc index", ptc.includes(" Remote-host escalation approves only bound tools on that host; this program stays in its local standing sandbox mode, so re-escalating run_code will not widen local access. Use bound remote tools or ask the user to switch the session permission mode instead. Earlier effects may already have completed: inspect them before explicitly retrying. Programs are never replayed automatically."));
  ok("3k #60 新 escalationGuidance 锚点在 ptc types", text("tool-registry-ptc-types").includes(" A sandbox escalation approves this complete program and its nested tool calls for one execution only."));
  ok("3l #60 旧 denial 文案仍在 ptc index", ptc.includes("file sandbox denied an operation."));

  const appDir = path.resolve(HOST, "..", "..", "..");
  const mainPath = path.join(appDir, "lib", "main.js");
  ok("3m 桌面壳 lib/main.js 存在", fs.existsSync(mainPath));
  if (fs.existsSync(mainPath)) {
    const main = fs.readFileSync(mainPath, "utf8").replace(/\r\n/g, "\n");
    ok("3n #93 新锚点在 0.4.0 main.js 命中", main.includes("if (claimDesktopSingleInstance(app, (data) => {"));
    ok("3o #93 旧锚点已不在 main.js", !main.includes("if (claimDesktopSingleInstance(app, () => {\n\tfocusPrimaryWindow();\n}))"));
  }

  const compaction = text("compaction-basic");
  ok("3p #126 .9 默认阈值在 0.4.0 compaction-basic 里", compaction.includes("const DEFAULT_THRESHOLD_RATIO = .9;"));
  ok("3q #126 .16 保留比例仍在（旧替换可命中）", compaction.includes("const DEFAULT_RETAIN_RATIO = .16;"));
  ok("3r #126 0.4.0 原文件尚无 .95 / .5 marker", !compaction.includes("const DEFAULT_THRESHOLD_RATIO = .95;") && !compaction.includes("const DEFAULT_RETAIN_RATIO = .5;"));
}

if (failures.length) {
  console.error(`\n失败 ${failures.length} 项 / 通过 ${passed} 项`);
  for (const f of failures) console.error("  ✗ " + f);
  process.exit(1);
}
console.log(`verify-rc230: ${passed} passed, 0 failed`);
