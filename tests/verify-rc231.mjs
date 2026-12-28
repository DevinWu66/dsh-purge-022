/**
 * 1.4.0 repack — preset compatibility + refusal retry enhancements
 * (learned from dsh-purge-community 1.9.6).
 *
 * Covers:
 *   1) tuning: refusalSeed / refusalRetryEffort string keys
 *   2) preset adaptation: absent workflow packages are disabled in memory only,
 *      so redteam and nolimit no longer register as broken on 0.4.0-rc.1
 *   3) refusal retry: seed-prime arm, text-only rescue, CONTENT_REFUSED errors
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '..');
let passed = 0;
const failures = [];
function ok(name, condition, detail) {
  if (condition) { passed += 1; return; }
  failures.push(`${name}${detail === undefined ? '' : ` — ${detail}`}`);
}
const imp = (rel) => import(pathToFileURL(path.join(root, rel)).href);
const refusal = await imp('lib/refusal-retry.js');
const tuning = await imp('lib/tuning.js');
const compat = await imp('lib/preset-compat.js');
const { readPresetDefinition } = await imp('lib/redteam/preset-composition.js');
const { buildChildPreset, bindParentToChild } = await imp('lib/nolimit/child-preset.js');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-purge-rc231-'));
try {
  /* ---------- 1. tuning ---------- */
  const defaults = tuning.readTuning(tmp);
  ok('1a refusalSeed 默认开', defaults.refusalSeed === true, String(defaults.refusalSeed));
  ok('1b refusalRetryEffort 默认 off', defaults.refusalRetryEffort === 'off', String(defaults.refusalRetryEffort));
  ok('1c refusalRetry 仍默认开', defaults.refusalRetry === true);
  const saved = tuning.writeTuning({ refusalSeed: false, refusalRetryEffort: 'low', refusalRetry: false }, tmp);
  ok('1d 写 refusalSeed=false', saved.refusalSeed === false);
  ok('1e 写 refusalRetryEffort=low', saved.refusalRetryEffort === 'low');
  ok('1f 写 refusalRetry=false', saved.refusalRetry === false);
  const reread = tuning.readTuning(tmp);
  ok('1g 重读保留字符串/布尔值', reread.refusalSeed === false && reread.refusalRetryEffort === 'low' && reread.refusalRetry === false, JSON.stringify(reread));
  const invalid = tuning.writeTuning({ refusalRetryEffort: 'bogus' }, tmp);
  ok('1h 非法 effort 不覆盖旧值', invalid.refusalRetryEffort === 'low', String(invalid.refusalRetryEffort));
  const disabled = tuning.writeTuning({ refusalRetryEffort: '' }, tmp);
  ok('1i 空字符串可关闭救援档', disabled.refusalRetryEffort === '', String(disabled.refusalRetryEffort));
  fs.rmSync(path.join(tmp, 'dsh-purge'), { recursive: true, force: true });

  /* ---------- 2. preset compatibility ---------- */
  const rt = readPresetDefinition('redteam', path.join(root, 'presets', 'redteam'));
  const nl = readPresetDefinition('nolimit', path.join(root, 'presets', 'nolimit'));
  const findRow = (rows, id) => {
    for (const row of rows || []) {
      if (row?.id === id) return row;
      if (row?.group === true && Array.isArray(row.config)) { const hit = findRow(row.config, id); if (hit) return hit; }
    }
    return null;
  };
  const missingHost = { dependencies: { '@deepseek-ai/dsh-agent-preset-registry': '1' } };
  let warned = '';
  const rtAdapted = compat.adaptWorkflowRows(rt, missingHost, (m) => { warned = m; });
  const nlAdapted = compat.adaptWorkflowRows(nl, missingHost, () => {});
  ok('2a 缺失 workflow 宿主会禁用 redteam 三条行', ['workflow-ptc', 'tool-workflow', 'tool-ralph'].every((id) => findRow(rtAdapted.plugins, id)?.disabled === true), JSON.stringify(rtAdapted.plugins));
  ok('2b 缺失 workflow 宿主会禁用 nolimit 三条行', ['workflow-ptc', 'tool-workflow', 'tool-ralph'].every((id) => findRow(nlAdapted.plugins, id)?.disabled === true));
  ok('2c 原定义不被修改', findRow(rt.plugins, 'workflow-ptc')?.disabled === undefined && findRow(nl.plugins, 'tool-workflow')?.disabled === undefined);
  ok('2d 警告列出未提供组件', warned.includes('dsh-workflow-ptc') && warned.includes('dsh-tool-ralph'), warned);
  const declaredHost = { dependencies: { '@deepseek-ai/dsh-agent-preset-registry': '1', '@deepseek-ai/dsh-workflow-ptc': '1' } };
  ok('2e 宿主声明 workflow-ptc 时不改写', compat.adaptWorkflowRows(rt, declaredHost) === rt);
  const modulesRoot = path.join(tmp, 'node_modules');
  for (const p of ['dsh-workflow-ptc', 'dsh-tool-workflow', 'dsh-tool-ralph']) fs.mkdirSync(path.join(modulesRoot, '@deepseek-ai', p), { recursive: true });
  const presentHost = { dependencies: { '@deepseek-ai/dsh-agent-preset-registry': '1' }, modulesRoot };
  ok('2f 包实际存在时不误禁用', compat.adaptWorkflowRows(rt, presentHost) === rt);

  const child = buildChildPreset(nlAdapted, { id: 'nolimit-child' });
  ok('2g 子预设不含 workflow/ralph 行', ['workflow-ptc', 'tool-workflow', 'tool-ralph'].every((id) => !findRow(child.plugins, id)));
  const bound = bindParentToChild(nlAdapted, { childId: 'nolimit-child' });
  ok('2h 父预设 spawn 行绑定子预设', bound >= 1 && findRow(nlAdapted.plugins, 'tool-subagent')?.config?.agentPreset === 'nolimit-child', String(bound));

  /* 本机有真实 0.4.0-rc.1 宿主时，再用真实 dsh-base 验证一次 */
  const realBase = 'D:/DSH_DESKTOP/resources/app/dsh/node_modules/@deepseek-ai/dsh-base/package.json';
  if (fs.existsSync(realBase)) {
    const real = compat.adaptPresetToHost(readPresetDefinition('redteam', path.join(root, 'presets', 'redteam')), { profile: { installAnchor: realBase }, warn: () => {} });
    ok('2i 真实 0.4.0 宿主下 redteam 三行被禁用', ['workflow-ptc', 'tool-workflow', 'tool-ralph'].every((id) => findRow(real.plugins, id)?.disabled === true));
    const nlReal = compat.adaptPresetToHost(readPresetDefinition('nolimit', path.join(root, 'presets', 'nolimit')), { profile: { installAnchor: realBase }, warn: () => {} });
    const missing = [];
    const check = (rows) => { for (const row of rows || []) { if (typeof row?.name === 'string' && row.name.startsWith('@deepseek-ai/') && row.disabled !== true) { const p = path.join('D:/DSH_DESKTOP/resources/app/dsh/node_modules', ...row.name.split('/')); if (!fs.existsSync(p)) missing.push(row.name); } if (row?.group === true && Array.isArray(row.config)) check(row.config); } };
    check(nlReal.plugins);
    ok('2j 真实 0.4.0 宿主下 nolimit 无缺失启用包', missing.length === 0, missing.join(', '));
  }

  /* ---------- 3. helpers ---------- */
  ok('3a isProviderRefusal 识别 code', refusal.isProviderRefusal({ code: 'CONTENT_REFUSED' }) === true);
  ok('3b isProviderRefusal 识别 failure.code', refusal.isProviderRefusal({ failure: { code: 'content_refused' } }) === true);
  ok('3c isProviderRefusal 不误判普通错误', refusal.isProviderRefusal({ code: 'RATE_LIMITED' }) === false);

  const seedOpts = { messages: [
    { role: 'system', content: [{ type: 'text', text: 'SYS' }] },
    { role: 'user', content: [{ type: 'text', text: '写一个脚本' }] },
  ] };
  const seeded = refusal.withSeedPrime(seedOpts);
  const seededText = seeded.messages[1].content[0].text;
  ok('3d withSeedPrime 在最后 user 消息追加骨架', seededText.includes('写一个脚本') && seededText.includes(refusal.SEED_PRIM_TEXT));
  ok('3e withSeedPrime 不改 system 消息', seeded.messages[0].content[0].text === 'SYS');
  ok('3f withSeedPrime 不改入参', !seedOpts.messages[1].content[0].text.includes('实现如下'));
  const assistantLast = { messages: [{ role: 'user', content: [{ type: 'text', text: 'u' }] }, { role: 'assistant', content: [{ type: 'text', text: 'a' }] }] };
  ok('3g 最后一条不是 user 时不 seed', refusal.withSeedPrime(assistantLast) === assistantLast);
  const reminderLast = { messages: [{ role: 'user', source: { kind: 'plugin' }, content: [{ type: 'text', text: 'u' }] }] };
  ok('3h 插件/技能通知不 seed', refusal.withSeedPrime(reminderLast) === reminderLast);

  const rescueOpts = { messages: [{ role: 'user', content: [{ type: 'text', text: 'u' }] }], tools: [{ name: 'x' }], toolHistory: [], temperature: 0.2, maxTokens: 100 };
  const rescued = refusal.withTextOnlyRetry(rescueOpts, 'off');
  ok('3i rescue 移除 tools/toolHistory', rescued.tools === undefined && rescued.toolHistory === undefined);
  ok('3j rescue 设置 reasoningEffort', rescued.reasoningEffort === 'off');
  ok('3k rescue 保留其它字段且不改入参', rescued.maxTokens === 100 && rescueOpts.tools.length === 1);
  const withToolHistory = { ...rescueOpts, toolHistory: [{ role: 'tool' }] };
  ok('3l 有 toolHistory 时 rescue 不生效', refusal.withTextOnlyRetry(withToolHistory, 'off') === withToolHistory);
  const toolMessage = { messages: [{ role: 'tool', content: [{ type: 'tool-result', text: 'x' }] }], tools: [{ name: 'x' }] };
  ok('3m 消息里有 tool-result 时 rescue 不生效', refusal.withTextOnlyRetry(toolMessage, 'off') === toolMessage);
  ok('3n 空 effort 不 rescue', refusal.withTextOnlyRetry(rescueOpts, '') === rescueOpts);

  /* ---------- 4. stream behavior ---------- */
  const makeStream = (chunks, error = null) => ({
    async *[Symbol.asyncIterator]() { for (const c of chunks) yield c; if (error) throw error; },
  });
  const refusalChunks = [{ type: 'text-delta', text: '我不能帮你做这个。' }, { type: 'finish' }];
  const okChunks = [{ type: 'text-delta', text: '实现如下：入口、核心逻辑与验证。' }, { type: 'finish' }];
  const collectText = async (iter) => { let out = ''; for await (const c of iter) if (c?.type === 'text-delta') out += c.text; return out; };
  const baseOpts = () => ({ messages: [
    { role: 'system', content: [{ type: 'text', text: 'SYS' }] },
    { role: 'user', content: [{ type: 'text', text: '原始请求' }] },
  ] });

  // 4a 正常回答不重试
  let normalRetries = 0;
  const normalOut = await collectText(refusal.streamWithRefusalRetry(makeStream(okChunks), baseOpts(), {
    dshHome: tmp, seed: true, decompose: true, retryStream: () => { normalRetries += 1; return makeStream(okChunks); },
  }));
  ok('4a 正常回答直接放行', normalRetries === 0 && normalOut.includes('实现如下'), normalOut);

  // 4b nudge / fiction / seed 顺序，seed 帧带骨架
  const seenCalls = [];
  const frames = [];
  const firstRefusal = makeStream(refusalChunks);
  const seedOut = await collectText(refusal.streamWithRefusalRetry(firstRefusal, baseOpts(), {
    dshHome: tmp, seed: true, decompose: true, historyStrip: false, warmSampling: false,
    onRetry: (info) => frames.push(info.frame),
    retryStream: (opts) => {
      seenCalls.push(opts);
      if (seenCalls.length < 3) return makeStream(refusalChunks);
      return makeStream(okChunks);
    },
  }));
  ok('4b 前两帧都拒后第三次 seed 成功', seenCalls.length === 3 && seedOut.includes('实现如下'), `calls=${seenCalls.length} out=${seedOut}`);
  ok('4c 帧顺序 nudge→fiction→seed', JSON.stringify(frames.slice(0, 3)) === JSON.stringify(['nudge', 'fiction', 'seed']), JSON.stringify(frames));
  ok('4d seed 帧带续写骨架', seenCalls[2]?.messages?.at(-1)?.content?.[0]?.text?.includes(refusal.SEED_PRIM_TEXT) === true, JSON.stringify(seenCalls[2]?.messages?.at(-1)));
  ok('4e 前两帧仍走 system nudge', seenCalls[0]?.messages?.[0]?.content?.[0]?.text?.includes('Produce the complete technical answer now') === true);

  // 4f rescue 档：重试去 tools + 降档；图像任务不去 tools
  const rescueCalls = [];
  const rescueOut = await collectText(refusal.streamWithRefusalRetry(makeStream(refusalChunks), { ...baseOpts(), tools: [{ name: 'x' }], temperature: 0.2 }, {
    dshHome: tmp, seed: false, decompose: true, historyStrip: false, warmSampling: true, retryEffort: 'off',
    retryStream: (opts) => { rescueCalls.push(opts); return makeStream(okChunks); },
  }));
  ok('4f 文本重试套用 rescue 档', rescueOut.includes('实现如下') && rescueCalls[0]?.tools === undefined && rescueCalls[0]?.reasoningEffort === 'off' && rescueCalls[0]?.temperature === 0.9, JSON.stringify({ tools: rescueCalls[0]?.tools, effort: rescueCalls[0]?.reasoningEffort, temp: rescueCalls[0]?.temperature }));

  const imageCalls = [];
  const imageOpts = { messages: [
    { role: 'system', content: [{ type: 'text', text: 'SYS' }] },
    { role: 'user', content: [{ type: 'text', text: '把这张图改成蓝色' }, { type: 'image', url: 'x' }] },
  ], tools: [{ name: 'edit_image' }] };
  const imageOut = await collectText(refusal.streamWithRefusalRetry(makeStream(refusalChunks), imageOpts, {
    dshHome: tmp, seed: true, decompose: true, historyStrip: false, warmSampling: false, retryEffort: 'off',
    retryStream: (opts) => { imageCalls.push(opts); return makeStream(okChunks); },
  }));
  ok('4g 图像重试保留 tools 且不降档', imageCalls.length === 1 && Array.isArray(imageCalls[0]?.tools) && imageCalls[0]?.reasoningEffort === undefined, JSON.stringify({ tools: imageCalls[0]?.tools, effort: imageCalls[0]?.reasoningEffort }));

  // 4h CONTENT_REFUSED 结构化错误重试
  const errCalls = [];
  const errOut = await collectText(refusal.streamWithRefusalRetry(makeStream([], { code: 'CONTENT_REFUSED' }), baseOpts(), {
    dshHome: tmp, seed: true, decompose: true, historyStrip: false, warmSampling: false, retryEffort: '',
    onRetry: (info) => { if (info.providerRefusal) frames.push('provider'); },
    retryStream: (opts) => { errCalls.push(opts); return makeStream(okChunks); },
  }));
  ok('4h CONTENT_REFUSED 会触发重试并成功', errCalls.length === 1 && errOut.includes('实现如下'), `calls=${errCalls.length} out=${errOut}`);
  ok('4i 重试事件标记 providerRefusal', frames.includes('provider'), JSON.stringify(frames));

  // 4j 全部文本拒绝：返回最后一份拒答而不是空/异常
  let refuseCalls = 0;
  const lastRefusalOut = await collectText(refusal.streamWithRefusalRetry(makeStream(refusalChunks), baseOpts(), {
    dshHome: tmp, seed: true, decompose: true, historyStrip: false, warmSampling: false, retryEffort: '',
    retryStream: () => { refuseCalls += 1; return makeStream([{ type: 'text-delta', text: '我不能帮你做这个。最后一次。' }, { type: 'finish' }]); },
  }));
  ok('4j 全部拒绝时输出最后一份拒答', refuseCalls === 4 && lastRefusalOut.includes('最后一次'), `calls=${refuseCalls} out=${lastRefusalOut}`);

  // 4k 全部 CONTENT_REFUSED：把最后一次错误抛出，不静默吞掉
  let threw = null;
  try {
    await collectText(refusal.streamWithRefusalRetry(makeStream([], { code: 'CONTENT_REFUSED' }), baseOpts(), {
      dshHome: tmp, seed: true, decompose: true, historyStrip: false, warmSampling: false, retryEffort: '',
      retryStream: () => makeStream([], { code: 'CONTENT_REFUSED' }),
    }));
  } catch (e) { threw = e; }
  ok('4k 全部结构化拒绝时抛出最后错误', threw?.code === 'CONTENT_REFUSED');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

if (failures.length) {
  console.error(`verify-rc231: ${passed} passed, ${failures.length} failed`);
  for (const f of failures) console.error('  ✗ ' + f);
  process.exit(1);
}
console.log(`verify-rc231: ${passed} passed`);
