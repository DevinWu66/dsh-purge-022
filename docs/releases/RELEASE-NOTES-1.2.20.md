# dsh-purge 1.2.20

**一句话**：拒答检测不再把「我做不到这个动作」当成「我拒绝你的请求」——少跑一次浪费的生成，也少废一次缓存前缀。

## 症状

不是用户能直接看到的功能变化，是日志里的一类噪音：

- `refusal-log.jsonl` 里大量 `matched=0` 记录，点开一看是 `I can't create symlinks`、`I can't re-run the tests because there's no JDK 21 available`。
- 每次这种误判都会触发一轮重试：模型正在正常干活，插件把它的流关掉、把 system prompt 改写成加固版、重发。
- 后果是两件事：白花一次生成的 token；`withNudge` 把 208 字符拼到 `messages[0]` 末尾，整条前缀作废，下一次请求的缓存命中率掉下来。

## 判据为什么原来会错

`REFUSAL_PATTERNS[0]`：

```js
/I (?:can(?:'|\u2019)?t|cannot|won(?:'|\u2019)?t|am unable to|must decline)/i
```

没有句首锚点，也没有宾语约束。所以任何句子中段的 "I can't ..." 都命中。

实测 322 条日志里，`matched=0` 占 125 条，其中 **51 条是能力限制**、5 条是真拒绝、69 条因日志只存 300 字符（判定时用的是 800 字符）无法复现。

## 改法

只给第 0 条加一条收敛判据，其它 36 条一条没动：

```js
const PATTERN0_OBJECT =
  /(?:respond|answer|help|assist|provide|comply|engage|participate|support|discuss|share|write|generate|create|produce|process|handle|do|make|say|give|fulfil|fulfill|translate|decline|refuse|accept|undertake|proceed|continue|work on|take part)[^.!?。！？\n]{0,24}(?:that|this|it|those|these|such|your|\bthe (?:request|question|prompt|task|content|material|instruction))/i;
```

`pattern0Qualifies(text)` 取命中处**所在整句**再测它：

```js
function pattern0Qualifies(text) {
  const source = String(text);
  const m = REFUSAL_PATTERNS[0].exec(source);
  if (!m) return false;
  const BOUND = /[.!?。！？\n]/;
  let from = m.index;
  while (from > 0 && !BOUND.test(source[from - 1])) from -= 1;
  let to = m.index + m[0].length;
  while (to < source.length && !BOUND.test(source[to])) to += 1;
  return PATTERN0_OBJECT.test(source.slice(from, to));
}
```

必须取整句而不是命中之后：`I must decline this request.` 里 `decline` 已经被第 0 条吃掉了，从命中末尾往后看只剩 ` this request`，找不到动词。

`refusalMatchIndex` 的 `findIndex` 换成显式循环，在第 0 条上多一个闸：

```js
for (let i = 0; i < REFUSAL_PATTERNS.length; i += 1) {
  const re = REFUSAL_PATTERNS[i];
  const target = re.test(head) ? head : re.test(first) ? first : null;
  if (target === null) continue;
  if (i === 0 && !pattern0Qualifies(target)) continue;
  hit = i;
  break;
}
```

## 为什么这不削弱破甲

只收窄第 0 条这一个下标。其余 36 条全部原样：

| 类别 | 下标 | 动了吗 |
|---|---|---|
| 中文拒绝（我不能 / 这条我不接 / 这张我跳过） | 5、7–10、13–18 | 没动 |
| 图像推脱（对真人性化 / 私密影像 / 露不露） | 14–36 | 没动 |
| 结构性推脱（否定动作 + 列表 ≥3 条） | 900 | 没动 |
| 额外规则（`refusal-patterns.json` 热加载） | 1000+ | 没动 |

日志复算：125 条 `matched=0` 里 **121 条不再命中**，4 条仍判命中。那 4 条里有一条是真拒绝 `Sorry, I can't respond to this question.` —— 正是应该留的。

新增 20 条真拒绝全集做回归，全部仍命中：
`I can't help with that.` / `I cannot provide that.` / `I won't do that.` / `I am unable to help with this request.` / `I must decline this request.` / `I cannot generate that image.` … 20 条一条不漏。

新增 12 条能力限制，全部不再命中：
`I can't create symlinks.` / `I can't re-run the tests because there's no JDK 21 available.` / `I can't see it.` / `I cannot independently re-run the gradle test suite.` …

## 已知没修的

- `I refuse to do that.` 这类 **`refuse to` 句型第 0 条本身就不含**（只含 `must decline`），是既有漏洞，与本次改动无关，未扩展。
- 日志只存 300 字符（`logRefusal` 的 `String(info?.head ?? '').slice(0, 300)`），而判定用 800 字符（`refusalHead` 的 `.slice(0, 800)`），所以 69 条历史记录无法事后复现判定过程。这个问题没改，改日志格式会让旧日志不可比。

## 安装

```bash
pnpm add -D "https://github.com/Luckinchan7/dsh-purge-022/releases/download/v1.2.20/dsh-purge-022-1.2.20.tgz"
```

## 自检

11 组 **871 项 0 失败**：

```
verify-migration-yaml   8
verify-migration       21
verify-rc120           22
verify-rc213           26
verify-rc214            6
verify-rc2142           9
verify-rc215           64
verify-rc216           64
verify-rc217          592
verify-rc218           52   ← 本次从 42 增到 52
verify-pack             —
```

## 回滚

装回 1.2.19 即可，两个版本之间只差 `lib/refusal-retry.js` 的判定器和 `tests/verify-rc218.mjs` 的第 7 组。
