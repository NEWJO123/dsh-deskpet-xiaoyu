# 桌宠「页面轮询 → 宿主推送」审计

审计对象：`9d24af9`（只读审计，未改任何源码）
范围：`index.js` / `tools/pet-page/pet.js` / `tools/pet-host/PetHost.cs`

---

## 0. 一句话结论

**推送管道早就通了，但页面只用了其中一小块。**

宿主已经有一条 **500ms** 的推送快通道（`PushActivity`）+ **2s** 的全量状态推送（`PushState`），
覆盖 `activity` / `activityAt` / `whale` / `marker` / `posReset` / `danmakuForm`。
但页面侧**只接了 2 个接收器**（`__petOnState`、`__petOnActivity`），
其余 6 个 `setInterval` 轮询去问 HTTP，问的东西**绝大部分就在 `PushState` 推的那份状态文件里**。

⇒ 可以去掉的轮询：**6 个中的 4 个**（含最贵的 700ms 和 1000ms×2）。
必须保留的：`/pet/speech/next`（异步结果队列）、`/pet/live`（增量游标）、`/pet/reply`（已空转）。

---

## 1. `index.js` 的 `setInterval`（共 12 个）

**先说重要结论：`index.js` 里 12 个定时器，没有一个是为"让页面拿到新状态"而存在的。**
它们全是宿主侧自己干活（感知/判断/整理/守护窗口）。
页面拿到状态的唯一途径是 **写 `pet-window-state.json`**，再由 PetHost 推给页面。
所以「去掉多余轮询」的战场**全在页面侧和 PetHost 侧**，不在 `index.js`。

| 行号 | 间隔 | 用途 | 是否只为页面拿状态 |
|---|---|---|---|
| 2731 `perceiveTimer` | 60s | `perceiver.tick()` 感知窗口/场景 | ❌ 否，宿主自用 |
| 2839 `activityTimer` | 1s | `activityTracker.tick()` 采集活动 | ❌ 否，产出写进状态文件 |
| 2845 `judgeTimer` | 5s | ESTJ 法官判定（可能调 vision） | ❌ 否 |
| 2891 `memoryTimer` | 30min | 记忆整理（L2 情节摘要） | ❌ 否 |
| 2901 `movieTimer` | 30s | 电影一拍 | ❌ 否 |
| 2906 `movieSmartTimer` | 2s | 电影智能弹幕 | ❌ 否 |
| 2915 `moviePerformanceTimer` | 600ms | 电影表演层出队 | ❌ 否 |
| 2980 `gameTimer` | 1s | 游戏区 tick | ❌ 否 |
| 2991 `companionTimer` | 5s | `companion.tick()` + `mood.tick()` | ❌ 否 |
| 3028 `boardTimer` | 8s | 棋局扫描（board 模式） | ❌ 否 |
| 3391 `keeperTick` | 10s | 窗口进程守护 | ❌ 否 |
| 3395 `thinkTick` | 15s | 她的「眼睛」 | ❌ 否 |

> 附带发现（非本次目标，供参考）：`2906`/`2915`/`2980`/`2839` 四个 ≤2s 的宿主定时器加起来
> 每秒约 **3.5 次 tick**，且 `movieSmartTimer` 即使没开电影也在跑。这是宿主 CPU 的主要来源，
> 但**与页面轮询无关**，改它属于另一件事。

---

## 2. `tools/pet-page/pet.js` 的 `setInterval`（共 12 个）

分三类：**纯渲染**（不用动）、**轮询 HTTP**（本次目标）、**一次性/条件**（不是轮询）。

### 2.1 轮询 HTTP 的（本次目标，6 个）

| 行号 | 间隔 | 调的接口 | 拿什么 | 能否事件驱动 |
|---|---|---|---|---|
| 1770 | 2000ms | **不发 HTTP**，读 `stateRead()`（宿主推送的内存态） | `vision_on`/`danmakuForm`/`on`/`psd_url`/`voice_profile`/`skin_*`/`subtitleMode`… | ✅ **可以**（见 §4-A） |
| 6028 `pollAskOnce` | 1000ms | `GET /pet/hands/state` | `ask.pending[0]`（她的问话） | ✅ **可以**（见 §4-B） |
| 6185 `pollCompanionDm` | 1000ms | `GET /pet/companion/dm?since=N` | 主动弹幕增量队列 | ⚠️ 部分（有游标，见 §4-C） |
| 5948 `pollSpeechOnce` | 700ms | `GET /pet/speech/next?instance=` | 要念的那一条（**异步结果**） | ❌ **必须保留**（见 §5） |
| 4667 `pollLiveOnce` | 2000ms | `GET /pet/live?since=N` | 直播评论增量 | ❌ 保留（增量游标，且只在 live 模式开） |
| 4694 `replyPoll` | 1500ms | `GET /pet/reply?since=N` | 真模型回复 | 🗑 **可以整段删**（见 §4-D） |
| 6186 `refreshCompanionMode` | 10000ms | `GET /pet/companion/state` | `mode`（只为了按钮显示） | ✅ **可以**（见 §4-E） |

### 2.2 纯渲染 / 一次性（不用动，不是网络轮询）

| 行号 | 间隔 | 用途 |
|---|---|---|
| 1514 `petReportRects` | 400ms | 上报命中矩形给宿主（`postMessage`，不是 HTTP）。宿主侧拖拽/点击穿透要用，**保留** |
| 2347 | 5000ms | 气泡超时加 `is-stale` 类（纯 DOM） |
| 3100 `pumpDanmaku` | 220ms | 弹幕出队渲染（纯 DOM，只在弹幕开时） |
| 3313 `chomp` | 160ms | 张嘴动画，跑 6 次自清 |
| 3849 `idleCheck` | 300ms | 弹幕队列空了自己 `clearInterval`（一次性） |

---

## 3. 宿主推送机制现状

### 3.1 两个推送通道

`tools/pet-host/PetHost.cs`：

| 行号 | 函数 | 周期 | 做什么 |
|---|---|---|---|
| **753-757** | `Poll`（DispatcherTimer） | **2s** | `PollOnce()` → `PushState()` + `PushActivity()` + `PushDanmakuFormIfChanged()` |
| **761-773** | `actTimer`（DispatcherTimer） | **500ms** | `PushActivity()` + `PushWhale()` + `PushMarker()` + `PushPosReset()` |

- `PollOnce` @ **4733**
- `PushState` @ **4652** → `Wv.CoreWebView2.ExecuteScriptAsync("window.__petOnState && window.__petOnState(<json>);")` @ **4661**
  - 读的就是 `pet-window-state.json` 全文（`ReadSharedText(StateFile)`），**一次性把整份状态推给页面**。
- `PushActivity` @ **4667** → `window.__petOnActivity(act, at)` @ **4681**，且 **@4679 有去重**（`act`/`at` 没变就不推）。

> 关键：`PushState` **每 2 秒把整份状态文件重新推一遍**，字段包括
> `activity, activity_state, activityAt, api, chatViaDanmaku, companionMode, companionScene, danmaku, danmakuForm,
> danmakuMode, danmakuPresetOff, dragMode, gameActive, guide, instance, link, live, liveDoc, marker, mood, on,
> persona, personaDoc, psd_url, skin_actions, skin_expression_mode, skin_expressions, skin_id, skin_rig,
> speech_state, sprite_dir, subtitleMode, toolbar, ts, vision_on, voice, voice_pause_at, voice_profile,
> voiceName, voiceSystem, whale`。

### 3.2 页面侧接收器（只有 2 个）

`tools/pet-page/pet.js`：

| 行号 | 接收器 | 状态 |
|---|---|---|
| **466** | `window.__petOnState = (txt) => adoptStateText(txt)` | ✅ 接了，存进 `pushedState` |
| **468-474** | `chrome.webview.addEventListener('message')` 收 `state:` 前缀 | ✅ 保留（旧通道，防别处还在用） |
| **2344** | `window.__petOnActivity = (text, at) => renderActivity(text, at)` | ✅ 接了 |

**宿主在调、页面根本没定义接收器的（静默失败，`&&` 短路掉，不报错）：**

| 宿主推送 | 页面有没有 |
|---|---|
| `window.__petOnWhale`（`PushWhale` @3735） | ❌ **没有**。`PushWhale` 其实是宿主自己开关窗口，不调页面 JS，只是名字像 |
| `window.__petOnMarker`（`PushMarker` @3992） | 实际调 `window.__markerSet` @4030 —— 页面 `pet.js` 里**没有** `__markerSet`（那是 `whale.js` 的） |
| `window.__petOnPosReset`（`PushPosReset` @3638） | 纯宿主改 `Win.Left/Top`，不调页面 JS |
| `window.__dmSetForm`（`PushDanmakuFormIfChanged` @4198） | 调的是**弹幕窗** `DanmakuWv`，不是主窗 |

⇒ **推送覆盖面很广，但页面只消费了 `state` 和 `activity` 两项。**
这就是"轮询还在"的根因：状态明明已经推过来了，页面却还在用 `setInterval` 去 HTTP 问别的东西。

---

## 4. 精确替换方案

### A. `pet.js:1770`（2000ms 状态同步）→ 改成 `__petOnState` 里直接跑

**现状**：这个 `setInterval` 根本不发 HTTP，它读的是 `stateRead()` = `pushedState`（**宿主推来的内存对象**）。
也就是说：**数据已经推到了，页面却每 2 秒才主动去看一眼**。

**改法**：把 `setInterval` 的回调体抽成 `applyPushedState(j)`，然后

```js
// 466 行
window.__petOnState = (txt) => {
  adoptStateText(txt)
  try { applyPushedState(pushedState) } catch (e) { console.warn('[state] apply 失败', e) }
}
```

**收益**：状态生效从「最坏 2s」变成「推送即生效」（≤2s 的宿主拍，但页面 0 延迟）。
**注意**：`applyPushedState` 里有 `localChangedAt` 宽限期（`LOCAL_GRACE_MS = 20_000`，`pet.js:1110`），
逐帧执行时必须保留这些宽限判断，否则主人刚点的开关会被立刻推回旧值 —— 原代码就是为此写的。
**保留 fallback**：`setInterval` 不要直接删，降到 **10s** 作为"推送丢包兜底"（`PushState` 有 `File.Exists` 早退 @4657，
状态文件暂时不在时页面会永远收不到）。

### B. `pet.js:6028` `pollAskOnce`（1000ms）→ 改成推送

**现状**：每秒 `GET /pet/hands/state`，只为拿 `ask.pending[0]`（她的问话 + 两个按钮）。

**改法**：`askQueue.ask()` 的 `onAsk` 回调里已经有挂点了 —— `lib/pet-agent.mjs` 的
`createAskQueue({ timeoutMs, onAsk })`（`index.js:2027` 建队列时没传 `onAsk`）。
给它补一个 `onAsk`，把问话写进状态文件（`writeWinState({ ask: {...} })`），
页面在 `applyPushedState` 里读 `j.ask` 直接 `renderAsk(j.ask)`。

**收益**：1s → 0（顺带解决当前 `pollAskOnce` 的 1s 延迟 + 之前修过的"点完又弹回来"竞态）。
**保留 fallback**：问话是**阻塞主人决策**的，建议留一个 **3s** 的低频兜底，别赌推送 100% 送达。

### C. `pet.js:6185` `pollCompanionDm`（1000ms）→ 改推送 + 保留游标

**现状**：`GET /pet/companion/dm?since=N`，拿主动弹幕增量（`companion.pollDm(seq)`，`index.js:5056-5059`）。

**为什么不能纯推送**：它是**增量队列**，有 `since` 游标 + `epoch` 重置逻辑（`pet.js:5796-5798`），
纯推送会丢"页面不在时积压的那几条"。

**改法（折中）**：状态文件里已经有 `companionMode` / `companionScene`，但**没有**弹幕队列。
在 `companion` 产出弹幕时（`index.js` 的 `queueSpeech` / `enqueueByRole` 附近）往状态文件写一个
`companionDmSeq` 单调计数器；页面在 `applyPushedState` 里发现 `seq` 变了才去 `GET /pet/companion/dm?since=` 拉一次。
⇒ **1s 定频轮询 → 事件触发的一次拉取**。

### D. `pet.js:4694` `replyPoll`（1500ms）→ **整段删**

**现状**：`GET /pet/reply?since=N`，但 `index.js:4742-4748` 明确写着：

```js
/* ── /pet/reply：宠物没有"会话"概念 ⇒ 恒定回空。 */
return sendJson(res, 200, { ok: true, replies: [], nextSeq: since })
```

**这是纯空转**：每 1.5 秒一次 HTTP，服务端永远回空数组。
而且它只在 `chatSend()` 里 `startReplyPoll()` 一次（`pet.js:3584`），之后**没人 `stopReplyPoll`**
⇒ 只要主人聊过一句，这个 1.5s 轮询就**永久跑下去**（`replyPollTimer` 只在 `if (replyPollTimer) return` 处挡重复）。

**改法**：删掉 `startReplyPoll()` 调用（3584）+ `replyPollTimer` 整块（3666、4693-4726）。
`afterSeq` / `lastSeenSeq` 的赋值（3582-3583）可以一并清掉（`afterSeq` 恒为 0，无意义）。
**这是本次性价比最高的一条**：零风险、零功能损失。

### E. `pet.js:6186` `refreshCompanionMode`（10000ms）→ 改成读推送

**现状**：每 10s `GET /pet/companion/state`，**只为**同步一个 `mode` 字符串给按钮显示
（`refreshCompanionMode` @6063，逻辑就是 `if (j.mode !== companionModeCache) updateCompanionButton()`）。

**改法**：状态文件里**已经有 `companionMode` 字段**（见 §3.1 字段表）。
在 `applyPushedState` 里加：

```js
if (typeof j.companionMode === 'string' && j.companionMode !== companionModeCache) {
  companionModeCache = j.companionMode
  updateCompanionButton()
}
```

⇒ 10s 轮询整个删掉，按钮跟推送走（还更快）。

---

## 5. 必须保留的轮询（别动）

| 位置 | 间隔 | 为什么必须留 |
|---|---|---|
| `pet.js:5948` `pollSpeechOnce` → `/pet/speech/next` | 700ms | **异步结果队列**。她说的话由宿主侧多个生产者（相声/游戏/电影/陪伴）随时入队，页面是**消费者**。这是 pull 模型，改成 push 要重做整个 SpeechQueue 语义（还要处理 `speechBusy`/`bubbleTyping`/`liveCurrent` 的互斥，`pet.js:5863`）。**收益低风险高，保留。** |
| `pet.js:4667` `pollLiveOnce` → `/pet/live?since=` | 2000ms | 增量游标 + 采集端重启后 seq 归零的自愈逻辑（`pet.js:4614+` 那段注释）。而且**只在 `subtitleMode === 'live'` 时才开**（`pet.js:1971-1972`），平时不跑。保留。 |
| `pet.js:1514` `petReportRects` | 400ms | `postMessage` 上报命中矩形，宿主拖拽/点击穿透依赖它。不是 HTTP，保留。 |
| `pet.js:3100` `pumpDanmaku` | 220ms | 纯 DOM 渲染节拍，保留。 |

---

## 6. 落地顺序（按性价比）

| 序 | 改动 | 去掉的轮询 | 风险 | 预估 |
|---|---|---|---|---|
| 1 | 删 `replyPoll`（§4-D） | 1500ms × ∞ | **零**（服务端恒回空） | 10 分钟 |
| 2 | `refreshCompanionMode` → 读 `j.companionMode`（§4-E） | 10000ms | 低（字段已有） | 15 分钟 |
| 3 | `__petOnState` 里跑 `applyPushedState`（§4-A） | 2000ms → 10000ms 兜底 | 中（`LOCAL_GRACE_MS` 必须保留） | 1 小时 |
| 4 | `onAsk` 写状态 + 页面读 `j.ask`（§4-B） | 1000ms → 3000ms 兜底 | 中（阻塞决策，必须留兜底） | 1 小时 |
| 5 | `companionDmSeq` 计数器（§4-C） | 1000ms → 事件触发 | 中（要动 `companion` 产出侧） | 1.5 小时 |

**做完 1+2 就已经去掉两个常驻轮询（1.5s + 10s），零风险。**
**做完 1+2+3 页面侧常驻轮询从 6 个降到 3 个（speech/live/ask 兜底），且状态生效更快。**

---

## 7. 附：一个顺带发现的隐患（不在本次范围，但会咬人）

`pet.js:4693` `startReplyPoll()` **没有对应的 stop**，而 `index.js` 的 `/pet/reply` 恒回空。
即使不删这个轮询，也该给它加一个"连续 N 次空结果就自己停"的熔断 ——
否则主人聊过一句之后，这个 1.5s 的 HTTP 就永久空转到页面关闭。

另外 `PetHost.cs:1938-1939`（`ProxyToDsh`）是**同步内联**在单线程 accept 循环里的
（详见上一轮审计的 P0），页面任何一个慢请求都会把后面所有轮询堵住 ——
**这会让"轮询开销"被放大成"页面整体卡顿"**。降轮询的同时，这个也该修。
