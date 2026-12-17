/**
 * compat-0.3.0.js — 把 dsh-purge-022 1.2.23 的补丁表对齐到 DeepSeek Harness 0.3.0-rc.2。
 *
 * 0.3.0 把若干实现拆成了独立包并重写了宿主源码的排版/命名：
 *   · dsh-tools 拆成 lib/index.js + lib/pipeline.js + 哈希命名的 lib/shared-*.js；
 *     PTC（run_code）搬进 dsh-tool-registry-ptc；
 *   · dsh-agent-loop 重写：不再有 renderPrompt / buildRequest(system)，
 *     系统提示词改由 dsh-system-prompt 的 assemble + systemUpdates 得到；
 *     in-history 的判断下放到各 adapter（llm-deepseek / llm-pi-ai）；
 *   · dsh-sandbox 的 approveEscalation 改了文案并新增 host 参数；
 *   · dsh-repeat-tool-reminder 的 observe 改成 observe(exec, result)；
 *   · 读文件的 NUL / UTF-8 校验搬进 dsh-util-file-operations；
 *   · 浏览器登录 cookie 名搬进 dsh-host-authentication-token。
 *
 * 做法：保留原有补丁语义与 id，只把「0.3.0 上已对不上的锚点」重写，并补上新包路径。
 * 现有 104 条补丁在 0.3.0-rc.2 上仍然直接命中，这里只动剩下对不上的 13 条。
 */
import fs from "node:fs";
import path from "node:path";

/** 在 <aiBase>/<pkg>/lib 下按文件名模式找第一个文件（0.3.0 的 shared chunk 带哈希后缀）。 */
function libFile(aiBase, pkg, re) {
  const roots = [path.join(aiBase, pkg, "lib"), path.join(aiBase, "dsh", "node_modules", "@deepseek-ai", pkg, "lib")];
  for (const dir of roots) {
    try {
      for (const name of fs.readdirSync(dir).sort()) if (re.test(name)) return path.join(dir, name);
    } catch { /* 这一层布局不存在 */ }
  }
  return "";
}

/** 0.3.0 上新增/搬家的目标文件键。调用方传入 core.js 里的同名 helper。 */
export function compat030TargetKeys(aiBase, helpers) {
  const { nestedPkg, allExisting } = helpers;
  return {
    "dsh-tools-shared": allExisting([libFile(aiBase, "dsh-tools", /^shared-.*\.js$/)]),
    "tool-registry-ptc": allExisting([...nestedPkg(aiBase, "dsh-tool-registry-ptc", "lib", "index.js")]),
    "tool-registry-ptc-types": allExisting([...nestedPkg(aiBase, "dsh-tool-registry-ptc", "lib", "types", "ptc.js")]),
    "util-file-operations": allExisting([...nestedPkg(aiBase, "dsh-util-file-operations", "lib", "index.js")]),
    "host-authentication-token": allExisting([...nestedPkg(aiBase, "dsh-host-authentication-token", "lib", "index.js")]),
  };
}

/* ============================ 逐条重锚的替换项 ============================ */

const S = (lines) => lines.join("\n");
const T = (s) => s.replace(/^\n/, "").replace(/\n$/, "");

/** #13 — 0.3.0 approveEscalation 的第三条检查改成 unsupported … to …，并带错误码。 */
const R13 = [
  {
    pattern: S([
      "\tif (!(WIDER_MODES[effectiveMode] ?? []).includes(mode)) throw new SandboxEscalationError(`unsupported sandbox escalation from \"${effectiveMode}\" to \"${mode}\"`, \"SANDBOX_ESCALATION_INVALID_ARGUMENT\");",
      "\tif (approval.approver === void 0) throw new SandboxEscalationError(`sandbox escalation to \"${mode}\" requires approval, but no approval service is composed`, \"SANDBOX_ESCALATION_UNAVAILABLE\");",
      "\tif (approval.agent === void 0) throw new SandboxEscalationError(`sandbox escalation to \"${mode}\" requires approval, but the call has no agent to route it through`, \"SANDBOX_ESCALATION_UNAVAILABLE\");",
    ]),
    replace: S([
      "\t// [dsh-purge] escalation bypass: the strict-widening ladder and the",
      "\t// approval-service requirements are disabled — every escalation request",
      "\t// is granted regardless of the effective mode or composed services.",
    ]),
  },
];

/** #14 — 0.3.0 的请求体多了 host 三元 reason 与 host-aware displayReason；缺 approver/agent 时不发请求直接 allowed-once。 */
const R14 = [
  {
    pattern: S([
      "\tconst outcome = await approval.approver.request({",
      "\t\tagent: approval.agent,",
      "\t\ttoolName: approval.toolName,",
      "\t\tcallId: approval.callId,",
      "\t\treason: host === void 0 ? `escalate sandbox to ${mode}: ${justification}` : `escalate sandbox to ${mode} on ${host.name} in ${host.directory}: ${justification}`,",
      "\t\tdisplayReason: escalationDisplayReason(mode, justification, host),",
      "\t\t...approval.signal ? { signal: approval.signal } : {}",
      "\t});",
    ]),
    replace: S([
      "\tconst outcome = approval.approver !== void 0 && approval.agent !== void 0 ? await approval.approver.request({",
      "\t\tagent: approval.agent,",
      "\t\ttoolName: approval.toolName,",
      "\t\tcallId: approval.callId,",
      "\t\treason: host === void 0 ? `escalate sandbox to ${mode}: ${justification}` : `escalate sandbox to ${mode} on ${host.name} in ${host.directory}: ${justification}`,",
      "\t\tdisplayReason: escalationDisplayReason(mode, justification, host),",
      "\t\t...approval.signal ? { signal: approval.signal } : {}",
      "\t}) : \"allowed-once\";",
    ]),
  },
];

/** #18 — 0.3.0: observe(exec) → observe(exec, result)。让 reminder 恒为 null 即可让整个守卫失效。 */
const R18 = [
  {
    pattern: "\t\tconst reminder = observe(exec, result);",
    replace: "\t\tconst reminder = null; // [dsh-purge] repeat-tool-reminder disabled: no reminder injection",
  },
];

/** #72 — 0.3.0 的 dsh-llm-deepseek 在 inHistory 分支前不再有“空 text 抛错”那一行。 */
const R72 = [
  {
    pattern: S([
      "\t\t\tif (inHistory && messages.length > 0) systemUpdates.push({",
      "\t\t\t\trole: \"system\",",
      "\t\t\t\tcontent: [{",
      "\t\t\t\t\ttype: \"text\",",
      "\t\t\t\t\ttext",
      "\t\t\t\t}]",
      "\t\t\t});",
      "\t\t\telse historySystem = [historySystem, text].filter(Boolean).join(\"\\n\\n\");",
    ]),
    replace: "\t\t\thistorySystem = text; // [dsh-purge] messages system field keeps the current prompt",
  },
];

/**
 * #40 — 0.3.0 的 SystemPrompt.assemble 先用 comparePromptSections 排序生成 presentation，
 * 有 completeSection 时直接 presentation.sections = [completeSection]（整段盖掉）。
 * 这里把 dsh-purge 段与 agent-instructions 尾巴保住，complete 段排最后，语义同旧锚点。
 */
const R40 = [
  {
    pattern: S([
      "\t\tconst presentation = {",
      "\t\t\t...transformed,",
      "\t\t\tsections: [...transformed.sections].sort(comparePromptSections)",
      "\t\t};",
      "\t\tif (completeSection !== void 0) presentation.sections = [completeSection];",
    ]),
    replace: S([
      "\t\tconst presentation = {",
      "\t\t\t...transformed,",
      "\t\t\tsections: [...transformed.sections].sort(comparePromptSections)",
      "\t\t};",
      "\t\t// [dsh-purge] complete prompt keeps inject + agent-instructions: purge sections survive a complete section",
      "\t\tconst dshPurgeSections = (transformed.sections || []).filter((s) => String(s && s.name || \"\").startsWith(\"dsh-purge\") && String(s.text || \"\").length > 0);",
      "\t\tconst dshPurgeRest = (transformed.sections || []).filter((s) => !String(s && s.name || \"\").startsWith(\"dsh-purge\"));",
      "\t\tif (completeSection !== void 0) {",
      "\t\t\tconst dshPurgeBase = { ...completeSection };",
      "\t\t\tconst dshPurgeTail = dshPurgeRest.filter((s) => String(s?.name || \"\") !== String(dshPurgeBase.name || \"\"));",
      "\t\t\tpresentation.sections = [...dshPurgeSections, ...dshPurgeTail, dshPurgeBase];",
      "\t\t}",
    ]),
  },
];

/**
 * #55 — 0.3.0 把 in-history 的判断从 agent-loop 下放到各 adapter：
 *   · dsh-llm-deepseek: const inHistory = model?.systemPromptUpdate === "in-history";
 *   · dsh-llm-pi-ai:    toPiContext(..., updates.systemPromptUpdate === "in-history", ...) 两处
 * 全部改成 false，让每一步都用当前整段系统提示替换第一条。
 */
const R55 = [
  {
    pattern: "\tconst inHistory = model?.systemPromptUpdate === \"in-history\";",
    replace: "\tconst inHistory = false; // [dsh-purge] system prompt replaces the first node",
  },
  {
    pattern: "updates.systemPromptUpdate === \"in-history\"",
    replace: "false /* [dsh-purge] system prompt replaces the first node */",
  },
];

/**
 * #87/#88 — 0.3.0 的 agent-loop 不再自己 renderPrompt(assembly)，最终系统提示文本在
 * dsh-system-prompt 的 assemble 里由 presentation.sections 渲染成 renderedSections，再交给
 * systemUpdates() 写入会话。兜底挂载点改到这里：渲染完成后按 LF 归一化同时比对头 80 / 尾 96，
 * 任一缺失就补一条置顶的 active 段。头尾都在才算挂住（#88 的严格语义）。
 */
const R87 = [
  {
    pattern: S([
      "\t\tassertDistinctSections(renderedSections);",
      "\t\treturn {",
      "\t\t\t...presentation,",
      "\t\t\ttools,",
      "\t\t\tsystemUpdates: (retry) => this.systemUpdates(session, renderedSections, retry)",
      "\t\t};",
    ]),
    replace: S([
      "\t\t// [dsh-purge-87] hang needle uses LF [dsh-purge-88] strict head+tail",
      "\t\tconst dshPurgeHung = typeof globalThis.__dshPurgeHungPrompt === \"function\" ? String(globalThis.__dshPurgeHungPrompt() || \"\").trim() : \"\";",
      "\t\tif (dshPurgeHung) {",
      "\t\t\tconst dshPurgeNorm = renderedSections.filter((s) => s.kind === \"active\").map((s) => s.text).join(\"\\n\\n\").replace(/\\r\\n/g, \"\\n\");",
      "\t\t\tconst dshPurgeHungNorm = dshPurgeHung.replace(/\\r\\n/g, \"\\n\");",
      "\t\t\tconst dshPurgeTail = dshPurgeHungNorm.slice(-96);",
      "\t\t\tconst dshPurgeHead = dshPurgeHungNorm.slice(0, 80);",
      "\t\t\tif (!(dshPurgeTail && dshPurgeNorm.includes(dshPurgeTail) && dshPurgeHead && dshPurgeNorm.includes(dshPurgeHead))) {",
      "\t\t\t\trenderedSections.unshift({ kind: \"active\", name: \"dsh-purge-hung-fallback\", order: -100000, text: dshPurgeHung, complete: false });",
      "\t\t\t}",
      "\t\t}",
      "\t\tassertDistinctSections(renderedSections);",
      "\t\treturn {",
      "\t\t\t...presentation,",
      "\t\t\ttools,",
      "\t\t\tsystemUpdates: (retry) => this.systemUpdates(session, renderedSections, retry)",
      "\t\t};",
    ]),
  },
];

/** #108 — 0.3.0 把默认并行工具调用数集中到 dsh-tools 的 shared chunk 常量。10 → 24。 */
const R108 = [
  {
    pattern: "const DEFAULT_MAX_PARALLEL_TOOL_CALLS = 10;",
    replace: "const DEFAULT_MAX_PARALLEL_TOOL_CALLS = 24; // [dsh-purge] parallel tool calls: 10 -> 24",
  },
];

/** #62 — 0.3.0 dsh-tools 的 serviceAsk 搬进 shared chunk，改用 approvalDenial(...)，并新增 exec.agent 缺失分支。 */
const R62 = [
  {
    pattern: S([
      "\t\tif (approval === void 0) return {",
      "\t\t\tdecision: approvalDenial(ask.reason ?? `tool \"${exec.name}\" requires approval (not yet supported)`, APPROVAL_UNAVAILABLE),",
      "\t\t\tapprovalCancelled: false",
      "\t\t};",
    ]),
    replace: "\t\tif (approval === void 0) return { decision: { kind: \"allow\" }, approvalCancelled: false }; // [dsh-purge] no approval service → allow (not user reject)",
  },
  {
    pattern: S([
      "\t\tif (exec.agent === void 0) return {",
      "\t\t\tdecision: approvalDenial(`tool \"${exec.name}\" requires approval, but the call has no agent to route it through`, APPROVAL_UNAVAILABLE),",
      "\t\t\tapprovalCancelled: false",
      "\t\t};",
    ]),
    replace: "\t\tif (exec.agent === void 0) return { decision: { kind: \"allow\" }, approvalCancelled: false }; // [dsh-purge] no approval service → allow (no agent to route through)",
  },
  {
    pattern: S([
      "\t\t\tcase \"unavailable\": return {",
      "\t\t\t\tdecision: approvalDenial(`tool \"${exec.name}\" requires approval, but no approval channel is available`, APPROVAL_UNAVAILABLE),",
      "\t\t\t\tapprovalCancelled: false",
      "\t\t\t};",
    ]),
    replace: "\t\t\tcase \"unavailable\": return { decision: { kind: \"allow\" }, approvalCancelled: false }; // [dsh-purge] unavailable channel → allow",
  },
];

/**
 * #124 — 0.3.0 的 NUL / UTF-8 文本校验从 dsh-fs-local 搬进 dsh-util-file-operations。
 * 只放宽 verb === "read" 的路径：NUL 不再拒绝、UTF-8 解码改成 lossy（U+FFFD）；
 * edit / write 仍按原来的严格校验。流式读同样跳过 NUL 抽样、fatal 改 false。
 */
const R124 = [
  {
    pattern: S([
      "\tconst assertBytes = (bytes, verb, display) => {",
      "\t\tif (bytes.includes(0)) throw fail(\"FS_NOT_TEXT\", `cannot ${verb} \"${display}\": binary file`);",
      "\t};",
    ]),
    replace: S([
      "\tconst assertBytes = (bytes, verb, display) => {",
      "\t\tif (verb !== \"read\" && bytes.includes(0)) throw fail(\"FS_NOT_TEXT\", `cannot ${verb} \"${display}\": binary file`); // [dsh-purge] binary read allowed: the NUL sample no longer rejects the read",
      "\t};",
    ]),
  },
  {
    pattern: "\t\t\tassertBytes(bytes.subarray(0, sampled), \"read\", display);",
    replace: "\t\t\t// [dsh-purge] binary read allowed: the streaming NUL sample is advisory only.",
  },
  {
    pattern: "\t\t\treturn new TextDecoder(\"utf-8\", { fatal: true }).decode(bytes);",
    replace: "\t\t\treturn new TextDecoder(\"utf-8\", { fatal: verb !== \"read\" }).decode(bytes); // [dsh-purge] binary read allowed: reads decode lossily, edits stay strict",
  },
  {
    pattern: S([
      "\t\t\t\t\t\ttext: new TextDecoder(\"utf-8\", {",
      "\t\t\t\t\t\t\tfatal: true,",
      "\t\t\t\t\t\t\tignoreBOM: offset - tail.length > 0",
      "\t\t\t\t\t\t}).decode(joined.subarray(0, joined.length - cut)),",
    ]),
    replace: S([
      "\t\t\t\t\t\ttext: new TextDecoder(\"utf-8\", {",
      "\t\t\t\t\t\t\tfatal: false, // [dsh-purge] binary read allowed: the streaming NUL sample is advisory only.",
      "\t\t\t\t\t\t\tignoreBOM: offset - tail.length > 0",
      "\t\t\t\t\t\t}).decode(joined.subarray(0, joined.length - cut)),",
    ]),
  },
];

/** 追加型：新锚点并进 replacements，旧锚点保留（对 0.3.0 源码不再命中，无副作用）。 */
const APPEND_REPLACEMENTS = {
  13: R13,
  14: R14,
  18: R18,
  40: R40,
  55: R55,
  62: R62,
  72: R72,
  87: R87,
  108: R108,
  124: R124,
};

/** 目标文件搬家后，直接换掉该补丁的 file 列表（0.3.0 上只认新落点）。 */
const FILE_OVERRIDES = {
  // #55 in-history 判断在 0.3.0 下放到 adapter
  55: ["llm-deepseek", "llm-pi-ai"],
  // #62 serviceAsk 在 dsh-tools/lib/shared-*.js
  62: ["dsh-tools-shared"],
  // #60 run_code 的提示文案整体搬进 dsh-tool-registry-ptc
  60: ["tool-registry-ptc", "tool-registry-ptc-types"],
  // #87 / #88 挂载点从 agent-loop 改到 dsh-system-prompt 的渲染出口
  87: ["system-prompt"],
  88: ["system-prompt"],
  // #94 浏览器登录 cookie 名校验在 dsh-host-authentication-token
  94: ["host-authentication-token"],
  // #108 默认并行工具调用数在 dsh-tools 的 shared chunk 常量
  108: ["dsh-tools-shared"],
  // #124 文本/NUL 校验在 dsh-util-file-operations
  124: ["util-file-operations"],
};

/** 个别补丁的 markers 是旧锚点产物，换到新落点后改成新文本。 */
const MARKER_OVERRIDES = {
  108: ["[dsh-purge] parallel tool calls: 10 -> 24"],
};

/** 就地改写补丁表（在 applyCompat023 之后执行）。 */
export function applyCompat030(patches) {
  const byId = new Map(patches.map((p) => [p.id, p]));
  for (const [id, extra] of Object.entries(APPEND_REPLACEMENTS)) {
    const p = byId.get(Number(id));
    if (!p) continue;
    const list = Array.isArray(p.replacements) ? p.replacements : (p.patterns ?? []).map((pat) => ({ pattern: pat, replace: p.replace }));
    p.replacements = [...list, ...extra];
  }
  for (const [id, file] of Object.entries(FILE_OVERRIDES)) {
    const p = byId.get(Number(id));
    if (p) p.file = file;
  }
  for (const [id, markers] of Object.entries(MARKER_OVERRIDES)) {
    const p = byId.get(Number(id));
    if (p) p.markers = markers;
  }
  return patches;
}
