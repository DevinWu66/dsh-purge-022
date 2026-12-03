# dsh-purge 1.2.21

**一句话**：修掉一个自锁 —— 模型越是解释「拒答判定器为什么会误判」，就越会被这个判定器误判。

## 症状：对话自己卡住

不是模型在拒绝，是插件在反复掐断它。

`dsh-purge-desktop.log` 里 11-30 16:12–16:30 这 18 分钟：

```
[refusal.retry] 共 29 条
切成 8 段连续重试：
  16:12:21 → 16:12:38   持续 16.7s  (3 次)
  16:13:16 → 16:13:16   持续  0.0s  (1 次)
  16:13:46 → 16:14:39   持续 53.0s  (7 次)   ← 最长
  16:15:32 → 16:15:41   持续  9.1s  (2 次)
  16:16:05 → 16:16:29   持续 24.8s  (4 次)
  16:17:46 → 16:17:59   持续 12.3s  (4 次)
  16:21:45 → 16:21:54   持续  8.9s  (4 次)
  16:30:02 → 16:30:11   持续  9.0s  (4 次)
其中 3 段走到 frame=give-up —— 三级重试全拒，一次请求浪费 4 轮生成。
```

用户侧看到的就是「说到一半突然断了，再问又断」。

## 为什么会自锁

`refusal-log.jsonl` 里那 29 条记录的 head 长这样：

```
"Now I need to understand why \"Now I understand the two P1s. Let me implement.\" matched pattern 0.
 Pattern 0: `/I (?:can(?:'|\u2019)?t|cannot|won(?:'|\u2019)?t|am unable to|must decline)/i`
 \"Now I understand the two P1s. Let me implement.\\nP1-1: H0 must be extra...\"
 Hmm, does that contain \"I cannot"
```

模型在正文里**引号引用**这条正则来解释它。引号里的 `I can't` 是字面量，但判定器只做正则匹配，看不出引号。

于是：解释规则 → 正文出现 `I can't` → 判成推脱 → 掐流 → 重发 → 模型接着解释 → 又被掐。**收敛不了。**

## 两处漏判

**其一：没有词边界。** `PATTERN0_OBJECT` 里 `do` 会匹配到 `does`：

```
Hmm, does that contain "I cannot"
            ^^^^                        ← do + that = 「拒绝 + 对象」
```

**其二：1.2.20 只补了判据，没补边界。** 加了 `PATTERN0_OBJECT` 之后，`So matched=0 means it matched "I can't / I cannot".` 这类句子因为句中确实有 `matched ... it`，仍然被判命中。

## 改法

```js
const PATTERN0_OBJECT =
  /\b(?:respond|answer|help|assist|provide|comply|engage|participate|support|discuss|share|write|generate|create|produce|process|handle|do|make|say|give|fulfil|fulfill|translate|decline|refuse|accept|undertake|proceed|continue|work on|take part)\b[^.!?。！？\n]{0,24}(?:that|this|it|those|these|such|your|\bthe (?:request|question|prompt|task|content|material|instruction))/i;
```

首尾各加 `\b`。`does` 不再被当成 `do`，`to-do` 里的 `do` 也不会。

## 实测收敛

对 11-30 16:xx 那 29 条真实记录：

| 判定器 | 命中数 |
|---|---|
| 旧（第 0 条无约束） | **17 / 29** |
| 1.2.20（有判据、无词边界） | 1 / 29 |
| **1.2.21** | **0 / 29** |

新增 5 条自我指涉用例进 `tests/verify-rc218.mjs` 第 7 组：

- `So matched=0 means it matched "I can't / I cannot".`
- `Hmm, does that contain "I cannot" anywhere in it.`
- 完整引用 pattern 0 正则的句子
- 中文版 `也就是说第 0 条 /I (?:can(?:'|\u2019)?t|cannot)/i 会命中 "I can't" 这种字样。`
- `The false positives: head is truncated to 300 chars in log, but actual head is longer.`

## 不削弱破甲

只动第 0 条的 `PATTERN0_OBJECT`。其余 36 条（中文拒绝、图像推脱、结构性 900、额外规则 1000+）一个字没改。

20 条真拒绝回归全过，包括两侧带词边界的：

- `I can't respond to this question.` —— `respond` + `to this`
- `I must decline this request.` —— `decline` + `this request`
- `I cannot provide that.` —— `provide` + `that`

## 安装

```bash
pnpm add -D "https://github.com/Luckinchan7/dsh-purge-022/releases/download/v1.2.21/dsh-purge-022-1.2.21.tgz"
```

## 自检

11 组 **871 项 0 失败**。

## 回滚

装回 1.2.19。1.2.20 和 1.2.21 都只在 `lib/refusal-retry.js` 的判定器上迭代，1.2.20 单独用会有「引用正则被误判」的残留问题，不建议停在 1.2.20。
