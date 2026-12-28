/** 重启前看系统提示词文件：标记写上了，或者当前原文里已经没有那两处旧拦截。 */
export function hostPromptKeepsInject(text) {
  const body = String(text || "");
  const identityMarked = body.includes("[dsh-purge] identity stripped");
  const injectMarked = body.includes("[dsh-purge] complete prompt keeps waterfall inject")
    || body.includes("[dsh-purge] complete prompt keeps inject");
  if (identityMarked && injectMarked) return true;
  // 空文件或不是这份模块，不能当成已经洗过。
  if (!body.includes("system-prompt/assemble")) return false;
  // 0.4.0-rc.1 把身份文案包进 config.includeHarnessIdentity.get() 条件里：
  // 补丁 #25 只把 schema 默认值改成 false，不再删源码里的字面量。
  // 只看字面量还在就判「没洗」会误报，应用后的重启被取消。
  const identityOff = body.includes("includeHarnessIdentity: z.boolean().default(false)");
  const identityLeft = body.includes("You are an AI agent powered by DeepSeek Harness.") && !identityOff;
  const dropsInject = body.includes("transformed.sections : [completeSection]");
  return !identityLeft && !dropsInject;
}
