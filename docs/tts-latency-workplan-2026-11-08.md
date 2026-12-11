# 桌宠语音合成提速 —— 开工方案

日期：2026-11-08
目标：**长回复不再只念前 200 字；第一次出声从约 2.5 秒降到 1 秒内；播放过程不再一段一段空等。**

---

## 0. 基线（先量，再改）

现有实测：

| 场景 | 当前耗时 |
|---|---:|
| 16 字第一次合成 | 2494ms |
| 128 字第一次合成 | 3271ms |
| 同句第二次（缓存命中） | 27~176ms |

结论：**大头是每次 spawn Python + import edge_tts 的冷启动（约 2.3 秒），不是文字长度。**
第二个问题是 `text.slice(0, 200)` 直接截断，长回复后 200 字之后完全没声音。

开工前新增 `tools/pet-tts-bench.mjs`：

- `16 / 80 / 300 / 500` 字各测 3 次
- 记录 `firstSoundMs`（第一次收到可用音频的时间）
- 记录 `totalMs`、`bytes`、`cached`
- 输出 JSON 到 `tools/tts-bench-results.json`（不进发布包）

验收基线必须跑完再改代码。

---

## 1. 工作分解

### Phase 1（0.5~1 天）：文本切分 + 停止截断

**目标：长回复一个字都不丢。**

改动：

1. `lib/pet-tts.mjs`
   - 新增 `export function splitSpeechText(text, { maxChars = 70 } = {})`
   - 规则：按 `。！？；…` 切；逗号仅在超长时切；保留引号/省略号/颜文字；拼回原文必须完全一致
   - 新增 `export function countSpeechChars` 仅用于日志
2. `index.js`
   - `handleChatRoute` 返回新增 `speechParts: splitSpeechText(r.say)`
   - `/pet/tts` 的 `raw.slice(0, MAX_TEXT * 2)` 改为按 `MAX_TEXT`（每段不超过 300 字）；不再静默截断，超长返回 `{ok:false,error:'text-too-long'}`
3. `tools/pet-page/pet.js`
   - `sayIt(text, opt)` 支持 `opt.speechParts`
   - `chatSend` 把 `j.speechParts` 传进去
   - `speak(text, tune, parts)`：有 parts 就逐段入 `voiceQueue`
   - `pumpVoice`、`synthOneSegment`、`prewarmTts` 删除 `text.slice(0, 200)`
4. 测试：`tools/pet-tts-split-test.mjs`
   - 300 字回复切出 ≥3 段
   - 拼接结果 === 原文
   - 引号、省略号、表情、英文、数字不破坏
   - 每段 ≤70 字（除完整单句）
   - `/pet/chat` 响应含 `speechParts`

**Phase 1 验收：** 300 字回复，页面 `voiceQueue` 里能看到 4~5 段；播放时最后一段是真的最后一句。

---

### Phase 2（1~2 天）：常驻 TTS Worker（最大性能收益）

**目标：消掉每次 2.3 秒 Python 冷启动。**

新增 `tools/pet-tts-worker.py`：

```
启动：import edge_tts 一次
循环：读 stdin 一行 JSON
  {id, text, voice, rate, pitch, outDir, timeoutMs}
执行：edge_tts.Communicate(...).save(mp3, srt)
输出：stdout 一行 JSON {id, ok, mp3Path, bytes, ms, error}
```

`lib/pet-tts.mjs`：

```js
export function createTtsWorker({ python, args, log }) {
  return {
    synthesize(req): Promise<Result>,  // 发一行 JSON，等一行结果
    dispose(),
    state(),
  }
}
```

- 第一次语音请求时启动；之后复用
- 内部请求队列 + 并发上限 2（edge-tts 并发多了会限流）
- 30 秒无请求保持存活；崩溃自动重启（最多 2 次）
- worker 起不来 → **自动回退现有 spawn 方案**，不影响老机器
- `synthesize()` 增加 `worker` 参数；`/pet/tts` 创建一次 worker 全局复用
- 不增加任何面板开关；自动使用，失败自动退回

**Phase 2 验收：**

- 16 字首次出声 ≤1000ms（目标 300~800ms）
- 300 字首次出声 ≤1200ms
- worker 崩溃后下次请求自动恢复
- `DSH_TTS_WORKER=0` 可强制回退（排障用，不进 UI）

---

### Phase 3（1 天）：合成/播放流水线

**目标：播第一段时，后面的段已经在合成。**

`tools/pet-page/pet.js`：

```js
const voiceQueue = []          // {text, tune, sessionId, priority}
let voiceSession = 0

function speak(text, tune, parts) {
  const chunks = parts?.length ? parts : splitSpeechText(text)
  voiceQueue.push(...chunks.map((x) => ({ text: x, tune, sessionId: voiceSession })))
  pumpVoice()
}

async function pumpVoice() {
  const item = voiceQueue.shift()
  const audio = await fetchTts(item)          // 第一段立即请求
  prefetchNext(2)                             // 同时预热后两段
  await play(audio)
  // 继续下一段
}
```

- `prefetchNext(n)` 只发请求不播放，结果进 `ttsCache`/本地 Map
- 预取上限 2，避免一次打爆 edge-tts
- 队列上限从 4 提到 32（按段计），但只保留当前会话
- 新回复到来：`voiceSession++`，停止当前 `AudioBufferSource`，清空旧队列
- 重要播报（直播三段/任务结果）单独 `priority`，不被普通聊天顶掉

**Phase 3 验收：**

- 300 字回复：第一段开始播放时，第二段请求已经发出（日志可证）
- 段与段之间无 `>300ms` 静默空等（用假 TTS 延迟测试）
- 新消息发出后 100ms 内旧语音停止

---

### Phase 4（0.5~1 天）：观测、测试、真机验收

**指标：**

- `firstSoundMs`：从 `sayIt` 到第一段 `src.start()` 的时间
- `chunkCount`：本次回复切了几段
- `cacheHits`：命中几段
- `totalMs`：整段语音播完
- `voiceStats` 暴露到 `window.__voiceStats()`

**测试：**

- `tools/pet-tts-split-test.mjs`：切分（Phase 1）
- `tools/pet-tts-worker-test.mjs`：worker 启动/并发/崩溃重启/回退
- `tools/pet-tts-pipeline-test.mjs`：伪 TTS 延迟 800ms，断言第一段先播、第二段预取
- `tools/pet-tts-bench.mjs`：16/80/300/500 字真实环境测量
- 全量 `selfcheck`、`release-audit`

**真机验收：**

1. 16 字：「在呀，我在」→ 第一声 ≤1s
2. 300 字：完整播完，最后一句不是被截断的半句
3. 连续发送两条：第二条立即打断第一条，不叠音
4. 语音关闭：完全不出声，只做口型
5. worker 被杀：下一次请求仍能出声（回退）

---

## 2. 文件清单

| 文件 | 改动 |
|---|---|
| `lib/pet-tts.mjs` | `splitSpeechText`、`createTtsWorker`、`synthesize` 支持 worker、`MAX_TEXT` 语义 |
| `tools/pet-tts-worker.py` | 新增常驻 edge-tts 进程 |
| `index.js` | `/pet/chat` 返回 `speechParts`；`/pet/tts` 不再截断、创建全局 worker |
| `tools/pet-page/pet.js` | `sayIt/speak/pumpVoice/synthOneSegment/prewarmTts`；session 取消；`voiceStats` |
| `tools/pet-tts-split-test.mjs` | 新增 |
| `tools/pet-tts-worker-test.mjs` | 新增 |
| `tools/pet-tts-pipeline-test.mjs` | 新增 |
| `tools/pet-tts-bench.mjs` | 新增基线/验收 |
| `package.json` | `files` 已含 `tools/pet-*.py`，确认 worker 文件被打包 |
| `selfcheck.mjs` | 新增 3 个测试组 |

**不改 UI，不加配置开关。** worker 自动启用、失败自动回退。

---

## 3. 风险与对策

| 风险 | 对策 |
|---|---|
| worker 卡死 | 30s 超时 kill + 重启；回退 spawn |
| edge-tts 并发限流 | worker 内并发上限 2；失败 chunk 跳过，不阻塞整段 |
| 长文本切得太碎 | 40~70 字/段，完整句子优先；单句可放宽 |
| 切分破坏语义 | 只按标点切，绝不删字；单测拼回原文 |
| 新回复打断旧语音 | sessionId + `AudioBufferSource.stop()`；旧队列清空 |
| 旧机器没 edge-tts | 继续报“没装”，不降级 SAPI（原有红线不变） |
| 缓存膨胀 | chunk LRU 256；超限淘汰最旧 |

---

## 4. 周期

| 天 | 内容 |
|---|---|
| Day 1 | Phase 0 基线 + Phase 1 切分/去截断 |
| Day 2-3 | Phase 2 常驻 worker |
| Day 4 | Phase 3 流水线/取消 |
| Day 5 | Phase 4 测试 + 真机验收 + 提交 |

预计 **4~5 个工作日**，先做 Phase 1+2 就能获得 80% 的体感提升。

---

## 5. 验收数字

| 指标 | 目标 |
|---|---:|
| 16 字首次出声 | ≤1000ms |
| 300 字首次出声 | ≤1200ms |
| 缓存命中 | ≤100ms |
| 长回复完整率 | 100%（切分拼接 === 原文） |
| 段间静默 | ≤300ms |
| 新消息打断 | ≤100ms |
| selfcheck | 全绿 |
