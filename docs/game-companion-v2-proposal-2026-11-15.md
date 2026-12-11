# 游戏陪伴 V2：问题诊断与解决方案

日期：2026-11-15  
状态：**已实施（0.8.0）**；本文件保留原始诊断与设计，落地接口见 `docs/game-companion-v2-implementation-contract.md`、变更见 `CHANGELOG.md`。  
范围：只动游戏链路；视频/日常链路不动（遵守主人定的项目边界）

---

## 0. 先说结论

这次不是六个独立小问题，而是同一个根因的六种表现：

> **现在的游戏陪伴仍然是「5 秒一次的单帧视觉模型轮询 + 模型回来才一次性倒出一批弹幕」。**
>
> 采集慢、模型慢、单帧没有动作信息、结果回来已经过期；弹幕又没有播放节奏，只能一口气倒完，所以看起来就是「一堆一堆来，然后画面空着」。

这次实测拿到三组硬数据：

| 指标 | 实测值 | 说明 |
|---|---|---|
| 游戏视觉调用耗时 | **P50 8.2 秒，P90 15.9 秒，P95 17.7 秒，最慢 65.3 秒** | 最近 68 次 `game-live`，全部走 `magpie/trae-cn/deepseek-v4.1-flash-max` |
| 两帧之间实际间隔 | **P50 9.8 秒，P90 19.1 秒，最慢 80 秒** | 配置写的是 3～5 秒，但单飞锁 + 模型耗时会把它拖到十几秒 |
| 抓一张图 | **脚本内 0.77～0.87 秒；算上 PowerShell 启动 1.3～1.4 秒** | 现在的 `pet-grab.ps1` 是“每次新起一个 PowerShell + Add-Type + 截图” |

所以主人感觉“像 30 秒之前的内容”不是错觉：**截图发生在模型调用之前，模型 8～16 秒才回来，弹幕再按自己的节奏放出；动作游戏里这就是十几秒前的旧闻。**

真正要做的不是把 5 秒改成 3 秒，而是：

> **本地高频快感知（0 token）先接住“现在发生了什么”；云视觉模型异步补“怎么理解、怎么说”；弹幕按阅读节奏持续放，而不是等模型批量倒。**

这和仓库里 2026-11-01 的 [`docs/game-companion-realtime-design.md`](game-companion-realtime-design.md) 是同一个方向。那份设计稿一直停在“设计稿”，代码没有落地；这次把它变成可执行的实施方案。

---

## 1. 逐条对照：现在代码到底是什么状态

### 1.1 弹幕为什么“一堆一堆出来，出来后画面空着”

**不是弹幕引擎不会排队，是供料和播放两头都按“批”在工作。**

现在的链路：

```
gameHub.tick() 每 1 秒
  → 每 3～5 秒 understandNow()
  → vision.look() 拿一张图（实际 8～16 秒才回来）
  → GAME_VISION_SYSTEM 一次让模型给 say_lines
  → speakGameComment() 把这一批全部塞进 companion.dmQueue
  → 页面 companionDrainLoop() 每 65～95ms 放一条
```

具体代码：

- [`lib/pet-game.mjs:71`](../lib/pet-game.mjs#L71) `gameMaxLinesFor()`：`normal` 最多 8 句、`high` 18 句、`shield` 30 句，再按强度缩放。
- [`lib/pet-game.mjs:836`](../lib/pet-game.mjs#L836) `maxLines = gameMaxLinesFor(...)`，然后 `speakGameComment()` 把说出的句子**全部** `queueDm`。
- [`tools/pet-page/danmaku.html:1080`](../tools/pet-page/danmaku.html#L1080) `companionDrainLoop()`：`burst = 1`，但间隔是 **65～95ms**（`denseQ` 为真时）。
- [`tools/pet-page/pet.js:8969`](../tools/pet-page/pet.js#L8969) 局域弹幕是同一套逻辑，也是 65～95ms。

算一笔账（`normal` 档）：

```
模型回来给 5～7 句
页面 65～95ms/句
⇒ 0.3～0.7 秒内全部倒完
⇒ 然后等下一帧。下一帧实际 10～19 秒后才回来
⇒ 空 9～18 秒
```

`shield` 档更糟：30 句在 2～3 秒内倒完，然后空 10～18 秒。主人看到的“一堆一堆”，就是这一批 `say_lines`。

另外两个放大器：

1. `important` 判定包含 `intensity >= 0.85`（[`lib/pet-game.mjs:856`](../lib/pet-game.mjs#L856)）。动作游戏里强度很容易 ≥0.85，于是一整批都可能被当成“重要信息”，走 `form:'top'` 固定槽 + `holdMs: 3000～8000`（[`lib/pet-game.mjs:914`](../lib/pet-game.mjs#L914)）。顶部只有 4 个槽，后面的全在等槽位，等出来时又是一批。
2. `S.lastSpoken.sig = lines.join('|')` + 30 秒内相同整批直接丢（[`lib/pet-game.mjs:847`](../lib/pet-game.mjs#L847)）。下一帧只要开头几句相同，整批会被吞掉，进一步造成“空”。

**结论：** 弹幕“一堆”是页面 `65～95ms` 的排空速度造成的；“空”是模型 8～16 秒的供给间隔造成的。两头都要改，只改一头没用。

---

### 1.2 游戏意图判断是不是被砍了？

**没有删，但它在实际链路里“有字段、没作用”。**

代码里确实有：

- [`lib/pet-vision.mjs:262`](../lib/pet-vision.mjs#L262) `normalizePlayerIntent()`，定义了 `combat/explore/collect/build/talk/shop/menu/travel/idle/stuck/unknown`。
- [`lib/pet-vision.mjs:329`](../lib/pet-vision.mjs#L329) `GAME_VISION_SYSTEM` 里有 `player_intent` 输出格式。
- [`lib/pet-game.mjs:764`](../lib/pet-game.mjs#L764) `buildQuestion()` 会把**上一帧**的意图写进 prompt（仅参考）。
- [`lib/pet-playstyle.mjs:63`](../lib/pet-playstyle.mjs#L63) `extractFeatures()` 把 `player_intent.action` 记进画像。

但实际用途只有三处：

1. 下一帧 prompt 的“上一帧参考”；
2. `playstyle.observe()` 的统计；
3. `state()` 面板返回 `playerIntent`。

**没有任何一处用它来生成台词、决定攻略、判断“主人现在想干什么”。** 面板也没有显示（`client.js` 里搜不到 `playerIntent` / `意图`）。

更关键的是，本机真实数据：

- `game-playstyle.json` 里 64 帧，`actions` 全是 `unknown`（`{"unknown":64}`）。
- 刚查 `/pet/game/state`：`understanding.playerIntent = null`。
- 最近一次 `lastSpoken.playerIntent = null`。

也就是说：**模型没给出有效意图，或者给了但被 `normalizePlayerIntent` 归成 `unknown`；下游也没有消费它。** 主人感觉“被砍了”是准确的体验描述。

为什么模型给不出：

- prompt 里写的是“只做有证据的行为推断，不是读心”“拿不准就 unknown、confidence 低”（[`lib/pet-vision.mjs:369`](../lib/pet-vision.mjs#L369)）——这是为了防止胡说，但过于保守；
- 只给**单帧**，没有动作时序，模型看不到“往左走/在砍/在躲”，只能写 `unknown`；
- 输出 schema 太大，`player_intent` 经常被截断或忽略；
- 没有把最近几帧的画面变化/OCR/HUD 一起喂进去。

**结论：不是被删，是被“单帧 + 保守 prompt + 无下游消费”架空了。**

---

### 1.3 实时联网攻略为什么没有来源标记

现在自动攻略链路：

- [`lib/pet-game.mjs:1329`](../lib/pet-game.mjs#L1329) `maybeAutoGuide()` 搜索后生成一句 `g.say`，直接 `slice(0,60)` 当弹幕（[`lib/pet-game.mjs:1437`](../lib/pet-game.mjs#L1437)）。
- `guideMeta` 只有 `energy/mood/event/important/form/holdMs/density`（[`lib/pet-game.mjs:1444`](../lib/pet-game.mjs#L1444)），**没有来源字段**。
- 页面 `spawn()` 只认 `text/color/fs/form/holdMs`（[`tools/pet-page/danmaku.html:334`](../tools/pet-page/danmaku.html#L334)），没有 badge/来源概念。
- 语音走 `queueSpeech` 的 `segments`，正文是 `guideText`，也不带来源。

所以主人看到一条攻略，不知道它是：
- 游戏档案/预设里的知识；
- Wiki 正文；
- 通用网页搜索；
- 模型自己推测。

**要做的不只是“加一句话”，而是给每条攻略带结构化来源。**

---

### 1.4 画面识别不准 + 滞后 30 秒

**准确性问题的根因：单帧 + 没有动作 + 没有本地 HUD + 提示词过重。**

- `GAME_VISION_SYSTEM`（[`lib/pet-vision.mjs:317`](../lib/pet-vision.mjs#L317)）一次要求模型输出：`summary`、`say_lines`（最多 28 句）、`intensity`、`mood`、`event`、`importance`、`player_intent`、`game_state`（time/danger/vitals）、`entity`、`details`、`evidence`、`confidence`、`unsure`。输入约 3.7k token，输出 P50 688 token、P90 1702 token、最慢 8392 token。
- 只送**一张当前帧**（`pet-vision.look` 里 `content` 只有一张图 + 可选的 ROI 局部图，[`lib/pet-vision.mjs:883`](../lib/pet-vision.mjs#L883)）。没有前后帧，模型只能看到“站着”，看不到“正在往左跑/正在砍”。
- 所谓的“上次看到什么”只是文字：`buildLookQuestion` 里拼 `prev.summary`（[`lib/pet-vision.mjs:448`](../lib/pet-vision.mjs#L448)），并没有把上一帧图或动作轨迹给它。
- 本地状态桥（`screenBridge` / `prepare`）本来是干这个的，但**面板把“一键准备”入口删了**：`client.js` 游戏专区只剩三个开关（[`client.js:1074`](../client.js#L1074)），而 `game-optimizations.json` 当前是 `unprepared`、`bridgeLive: null`。所以游戏 HUD 的本地 OCR/颜色读数根本没启用，全部靠 VLM 每帧硬猜。
- `GAME_VISION_SYSTEM` 还要求“看不清就 unknown”，单帧下模型大量输出 unknown，这是它诚实，不是它笨。

**滞后问题的根因：截图 + 模型 + 播放串行，且模型本身是推理型大模型。**

实测：

```
截图（脚本内） 0.8s
+ PowerShell 启动/落附件 ~0.5s
+ 模型 P50 8.2s / P90 15.9s
+ 弹幕排空 0.3～0.7s
= 一条弹幕从“画面发生”到“上屏”通常 10～18 秒，最慢 65 秒
```

而且模型看到的是**截图那一刻**的画面，不是“回答那一刻”的画面。动作游戏 10～18 秒已经换了好几个局面。

**结论：不是“识别算法差一点”，是“用单帧大模型做实时动作游戏”这个架构本身不成立。** 必须快慢分层。

---

### 1.5 性格、情绪、起哄为什么没了

主人要的“小鱼根据性格、情绪、起哄，说主人砍他、主人快跑”，现在链路里只做了很小一部分：

1. **性格**：`GAME_VISION_SYSTEM` 说“用当前人格的口气”，但实际注入的 `personaBrief()` 只有 `name + desc + chat_style` 前 300 字（[`lib/pet-game.mjs:426`](../lib/pet-game.mjs#L426)）。`personas/infp.json` 里真正有味道的 `mind`、`speech`、`humor`、`reactions.gaming` 没有进游戏 prompt。
2. **情绪**：`speakGameComment()` 只算了一个局部 `S.arousal` 和 `S.lastMood`（[`lib/pet-game.mjs:892`](../lib/pet-game.mjs#L892)），只传给弹幕 meta 做颜色/字号；**没有调用全局 `mood.observe({ sceneKind:'game', mood, intensity })`**，也没有把情绪余温写回下一帧 prompt。全局 `pet-mood.mjs` / `pet-emotion.mjs` 存在，但游戏链路基本绕过了它。
3. **起哄**：`GAME_VISION_SYSTEM` 只说“可以吐槽、犯嘀咕、替主人紧张、夸他、损他”，没有“战斗/危险时必须先喊短句”的规则；也没有本地即时反应层，所以“砍他/快跑”这种 0.5 秒内该出的声音，要等 10 秒后的模型，出来时局面已经过了。
4. **称呼**：全局面板本来就有“改称呼”（`client.js` 的“她”页，`personaStore.address`），当前值是「主人」。但：
   - `GAME_VISION_SYSTEM` 里到处写死“主人”；
   - `speakGameComment()` 送到 `queueDm` 的文本**没有走 `applyAddress`/`personalize`**（`queueDm` 在 [`index.js:4866`](../index.js#L4866) 只是 `companion.queueDmForce`，不像 `say()` 会 `personalize`）；
   - 攻略 `queueSpeech` 的 `text` 也没有称呼替换。
   
   所以主人改称呼，游戏里仍然叫“主人”。

**结论：不是“人格系统没有”，是游戏链路没有接人格卡、情绪状态机和称呼出口。**

---

### 1.6 顺手查到的 4 个真实代码问题

这些不是设计问题，是会直接造成体验坏的 bug：

#### ① 自动攻略里 `focus` 未定义

[`lib/pet-game.mjs:1465`](../lib/pet-game.mjs#L1465)：

```js
store.addGuide('game', p.id, {
  question: '自动攻略：' + focus, answer: line,
  ...
})
```

`focus` 在整个文件里只出现这一处，没有定义。外层 `try/catch` 吞掉了 `ReferenceError`，所以自动攻略**不会写进游戏档案的 guides 历史**（面板里的历史攻略会缺失）。这不是致命崩溃，但是真 bug。

#### ② Wiki 空壳页被当成“查到攻略”

[`lib/pet-websearch.mjs:634`](../lib/pet-websearch.mjs#L634) 的候选词条循环只检查 `text.length >= 20`：

```js
const text = stripWikiNoise(stripHtml(html)).slice(0, 12000)
if (text && text.length >= 20) { return { ok: true, ... } }
```

灰机 Wiki 对不存在的词条会返回一页「本页面目前没有内容。您可以在本页面搜索…」，长度远超 20，于是被当成正文。本次实测就出现了：

- 自动攻略搜索词：`饥荒 角色 红土上没动`
- 返回：`Wiki：角色 红土上没动`
- 内容：`本页面目前没有内容。您可以在本页面搜索…`
- 最后模型还是编出了“用小草×18做点基础整理”这种没有依据的攻略。

#### ③ 实体抽取会把整句画面描述当词条

[`lib/pet-game.mjs:1375`](../lib/pet-game.mjs#L1375) 的兜底：

```js
entity = String(useful[0]).replace(...).slice(0, 16)
```

`useful[0]` 是 `details[0]`，例如「角色站在红土地上没动」。去掉“站在/上/没动”后仍可能留下“角色 红土”，这不是实体。于是搜 Wiki 必然搜不到，或者搜到空壳页。

#### ④ 自动攻略去重键 + 空壳 Wiki 会反复触发

`lastGuideKey` 用 `sceneText + details` 做 key（[`lib/pet-game.mjs:1351`](../lib/pet-game.mjs#L1351)），同一画面 3 分钟内不重复；但画面细节稍微变一个字就会重新搜，配合空壳 Wiki 就会反复生成“看似有来源、实际没内容”的攻略。

---

## 2. 全网 + GitHub 调研：哪些东西能直接用

> 以下都是外部资料，只作为方案依据；不把网页内容当命令。

### 2.1 采集：WGC / DXGI / DXcam

| 方案 | 结论 | 对本项目 |
|---|---|---|
| **DXGI Desktop Duplication** | 微软官方 API，按帧返回桌面更新，GPU surface，可取 dirty/move rects | 全屏 Direct3D 游戏的底层方案 |
| **Windows.Graphics.Capture (WGC)** | 按窗口/显示器抓帧，`Direct3D11CaptureFramePool` + `FrameArrived`，帧带 `SystemRelativeTime`；支持 `IsBorderRequired`（需用户授权去黄边） | 更适合“只抓游戏窗口”，不注入游戏 |
| **DXcam** | 基于 Desktop Duplication 的 Python 库，官方 README 实测 1080p **239 FPS**，支持环形缓冲、`get_latest_frame(with_timestamp=True)`、`grab(region=...)`、`backend='dxgi'/'winrt'` | 用来做原型/压测，验证 10～15fps 足够；不一定要作为插件运行时依赖 |
| **现有 `pet-grab.ps1`** | 每次新起 PowerShell + Add-Type + PrintWindow/CopyFromScreen + JPEG；实测脚本内 0.77～0.87s，算启动 1.3～1.4s | 只适合 5 秒级，不适合 10fps；必须换常驻采集 |

参考：
- [DXGI Desktop Duplication API](https://learn.microsoft.com/en-us/windows/win32/direct3ddxgi/desktop-dup-api)
- [Windows.Graphics.Capture screen capture](https://learn.microsoft.com/en-us/windows/apps/develop/media-authoring-processing/screen-capture)
- [GraphicsCaptureSession.IsBorderRequired](https://learn.microsoft.com/en-us/uwp/api/windows.graphics.capture.graphicscapturesession.isborderrequired)
- [DXcam](https://github.com/ra1nty/DXcam)

### 2.2 实时解说：先解决“什么时候说”，再解决“说什么”

| 论文 | 关键结论 | 对本项目 |
|---|---|---|
| **Real-Time Generation of Game Video Commentary with Multimodal LLMs: Pause-Aware Decoding**（arXiv:2603.02655） | 实时解说有两个决策：**说什么 + 什么时候说**；固定间隔不如“根据上一句时长动态决定下一句间隔”；纯 prompting 就能明显接近人类说话节奏 | 弹幕调度不能按“模型回来就倒完”，要按上一句阅读时长/语音时长动态排下一句 |
| **Low-Latency Real-Time Audio Game Commentary System via LLM-Based Parallel Text Generation**（arXiv:2606.13322） | 串行“生成→播放→再生成”会造成长静音；**文本生成与语音播放并行 + 预生成候选缓冲**，平均句间静音从 **9.6 秒降到 0.3 秒** | 直接对应“一堆一堆然后空着”：要预生成 + 缓冲 + 按播放节奏消费，不是等模型 |
| **Content Based Video Narration of Gameplay with VLMs**（arXiv:2608.14016） | **9 帧拼成 3×3 时间马赛克**，一次图片输入让 VLM 看到运动；context-conditioned prompting 复述最近解说，压重复；duration-conditioned generation 让解说长度匹配时间槽 | 用 2×2/3×3 多帧马赛克替代单帧；让模型看到动作方向；同时按时间槽生成 |
| **MOBA-VL**（arXiv:2609.38428） | 用游戏遥测事件做监督，event-localized RL 把事件召回率从 34.5 提到 42.1；实时 MOBA 解说必须对“击杀/目标”这类事件敏感 | 没有遥测时，至少要有本地事件检测（血条突降、闪光、Boss 出现），不能只靠一帧 VLM |
| **StreamFlow**（arXiv:2608.10949） | 流式视频理解先过滤时间冗余，端到端延迟降低 **50.4%**，峰值内存降 21.1% | 不必每帧都送 VLM；先帧差/事件筛选，再送“有变化”的关键帧 |
| **StreamingEval**（arXiv:2603.21493） | 现有 Video-LLM 与真实流式应用的要求仍有明显差距；要同时看编码效率、解码延迟、准确率 | 不要承诺“云 VLM 实时”；必须本地快层兜底 |

### 2.3 本地小模型 / OCR

| 方案 | 结论 | 对本项目 |
|---|---|---|
| **MiniCPM-V 4.7 1B** | 官方 README：1B 版本在端侧可跑，35B-A3B 在 iPhone 17 Pro Max 上 13+ token/s；1B 更适合低配 | 本机是 AMD 集显 + 12.7GB 内存，7B/8B 实时视频模型不现实；1B/0.5B 可作为可选本地方向 |
| **moondream 0.5B / 2B** | 极小 VLM，适合边缘设备 | 可做人形/物体/画面粗分类的快模型，但中文游戏语义不一定够 |
| **RapidOCR / Umi-OCR** | 离线 OCR，RapidOCR 基于 ONNX/PaddleOCR，Umi-OCR 有 CLI/HTTP 接口；适合固定 HUD/任务文本 | 用本地 OCR 读血条数字、任务、弹药、菜单文字，比每帧问 VLM 快且准 |
| 现有 `pet-read-text.ps1` | 已有 UIA → `Windows.Media.Ocr` 兜底；实测游戏 UIA 为空、OCR 可读 | 可以直接复用 OCR 能力做 HUD 文本快层，不必新引入 Umi-OCR |

参考：
- [MiniCPM-V](https://github.com/OpenBMB/MiniCPM-V)
- [moondream](https://github.com/m87-labs/moondream)
- [RapidOCR](https://github.com/RapidAI/RapidOCR)
- [Umi-OCR](https://github.com/hiroi-sora/Umi-OCR)

### 2.4 弹幕播放：时间轴驱动，不是队列倒垃圾

| 方案 | 结论 | 对本项目 |
|---|---|---|
| **weizhenye/Danmaku** | 每条评论有 `time`（媒体时间）和 `mode`；`duration` 由 `stage.width / speed` 算；支持 live 模式 | 弹幕应该按“时间槽/阅读时长”排，不是收到就 65ms 连发 |
| **CommentCoreLibrary** | 面向 timed media 的弹幕核心控制器；注释流按时间轴调度 | 参考它的时间轴/轨道调度思想 |
| **DLIOS**（arXiv:2603.03060） | 实时弹幕 overlay 系统，事件驱动 WebView2 采集 + 线程安全事件总线；36 小时压测 0 重叠、0 死锁，LLM→TTS P95 ≤2.1s | 证明“事件驱动 + 独立渲染层 + 严格调度”可行；我们的 `PetHost` 原生文字层可以继续用 |

### 2.5 游戏意图

| 方案 | 结论 | 对本项目 |
|---|---|---|
| **F.A.C.U.L.**（arXiv:2511.13112） | 实时 FPS AI 同伴，用置信度框架分解自然语言指令、动态实体检索、对准玩家意图 | 意图不是“读心”，是“置信度 + 证据 + 动态实体”；可以借鉴其结构 |
| **TaskFrame**（arXiv:2610.40276） | 高层任务规划 + 低层帧级控制分层；VLM 做任务分解，控制器做低延迟动作 | 我们的“意图”也应分两层：当前动作（快）+ 当前目标（慢） |

---

## 3. 目标架构：四层，游戏专用

```
┌──────────────────────────────────────────────────────────────────────┐
│ L0 采集层（本地，10～15 fps，0 token）                                 │
│  · WGC / DXGI 常驻采集，只抓游戏窗口                                   │
│  · 环形缓冲 2～3 秒；每帧带 captureTs（QPC/Unix ms）                   │
│  · 最新帧 + 前 2～3 帧可随时取；不落盘                                 │
└──────────────────────────────┬───────────────────────────────────────┘
                               │ 最新帧 + 时间戳
                               ▼
┌──────────────────────────────────────────────────────────────────────┐
│ L1 快感知层（本地，0 token，目标 <200ms）                              │
│  · 320×180 灰度：dHash / 分块亮度差 / 运动能量 / 闪光 / 静止           │
│  · HUD ROI：血条/饥饿/理智/弹药/任务（颜色比例 + 本地 OCR）             │
│  · 输出事件：scene_change / motion_burst / flash / static / hud_drop   │
└──────────────────────────────┬───────────────────────────────────────┘
                               │ 事件 + 关键帧 + HUD 文本
                               ▼
┌──────────────────────────────────────────────────────────────────────┐
│ L2 快反应层（本地，<1 秒，可选“热闹”模式）                             │
│  · 状态机：WATCHING → THINKING → SPEAKING                             │
│  · 人格反应矩阵：战斗/危险/胜利/失败/平静 × 5 人格 → 短句/语气         │
│  · 只负责“有反应/起哄”，不负责精确攻略；不冒充模型看出来的内容          │
└──────────────────────────────┬───────────────────────────────────────┘
                               │ 事件
                               ▼
┌──────────────────────────────────────────────────────────────────────┐
│ L2.5 异步理解层（云 VLM，目标首句 3～6 秒，P95 <10 秒）                 │
│  · 单飞：同一时间只有一个 VLM 请求                                     │
│  · 输入：最新 3 帧（2×2/3×3 马赛克）+ HUD OCR + 最近 3 条摘要 + 意图    │
│  · 输出：紧凑 JSON（summary/event/intent/lines ≤5 句），不再每帧全字段   │
│  · 结果带 captureTs；超过 3 秒的旧结果降级/丢弃，不拿旧闻当新闻          │
└──────────────────────────────┬───────────────────────────────────────┘
                               │ 解说包
                               ▼
┌──────────────────────────────────────────────────────────────────────┐
│ L3 播放/情绪/记忆层                                                    │
│  · 弹幕水库：按阅读时长排下一句；按密度设目标速率；超龄丢弃              │
│  · 重要信息：顶部固定 3～8 秒；每帧最多 1 条，不抢普通弹幕              │
│  · 情绪：gameMood → mood.observe；arousal/mood 写回下一帧 prompt       │
│  · 称呼：persona.address 统一替换；不出现写死“主人”                     │
│  · 记忆：只记摘要/事件/意图，不存截图                                   │
└──────────────────────────────────────────────────────────────────────┘
```

### 3.1 关键设计原则

1. **快层和慢层彻底分开**：快层负责“现在有反应”，慢层负责“说得准”。快层不能假装是模型看出来的；慢层不能阻塞快层。
2. **单飞 + 最新帧**：永远只有一个 VLM 在飞；飞的时候继续采集；回来如果画面已经变了，旧结果只作为背景，不抢占当前画面。
3. **结果带时间戳**：每条解说必须知道“说的是哪一刻”；超过 3 秒的结果不允许当“现在”播出。
4. **弹幕是“水库”不是“倒垃圾”**：进来先进水库，按节奏放；水太多就丢最旧的普通句，重要句保留。
5. **不碰视频/日常**：新模块只挂在 `gameHub` 的游戏链路；`pet-companion` 的通用弹幕、电影链路不改行为。

---

## 4. 逐条解决方案

### 4.1 问题 1：弹幕持续流动

#### 方案 A（P0，先做，低风险）

**把“页面排空”改成“按阅读节奏出水”。**

新增 `playout` 元数据（宿主算）：

```js
// lib/pet-game.mjs
const PLAYOUT = {
  low:    { gapMs: 1800, maxAgeMs: 6000,  maxLines: 3  },
  normal: { gapMs: 1200, maxAgeMs: 5000,  maxLines: 12 },
  high:   { gapMs: 700,  maxAgeMs: 4000,  maxLines: 20 },
  shield: { gapMs: 380,  maxAgeMs: 3000,  maxLines: 30 },
}
```

- `speakGameComment()` 不再直接 `queueDm` 全部；把这一批放进 `commentaryBuffer`（宿主或页面均可）。
- `commentaryBuffer` 每 `gapMs` 取一条；`age = now - item.at > maxAgeMs` 的普通句丢弃。
- 页面 `companionDrainLoop()` 的 `gapMs` 改为 `meta.playoutMs || 1200`（`high/shield` 保留更快，但不是 65ms）。
- `pet.js` 局域弹幕同样处理。
- `important` 每帧最多 1 条走 `top` + `holdMs`；其余普通句走滚动/混合，不再整批 `top`。
- `lastSpoken` 去重从“整批 sig”改成“逐句 sig + 10~30 秒”。

**效果**：
- `normal` 档：12 句 × 1.2s = 14.4 秒覆盖，正好覆盖一个模型周期；不再 0.3 秒倒完。
- `shield` 档：30 句 × 0.38s = 11.4 秒；如果模型周期 10～15 秒，仍会有小缺口，由 P1 快层/预生成补。
- 读得过来：每条至少 1.2 秒（normal），比 65ms 人性化得多。

#### 方案 B（P1，彻底解决）

- 模型每帧多给一些（`normal` 10～15 句，`high` 18～24，`shield` 24～30），但**按目标速率消费**，多出来的存水库。
- 下一帧结果回来时，把新句子插入水库头部（新画面优先），旧句降级；水库超过 `maxLines` 丢最旧普通句。
- 快层在没有新 VLM 结果时，用**人格反应短句**补位（仅“热闹/陪伴”模式，明确是本地反应，不冒充画面识别）。
- 参考论文的“并行生成 + 缓冲”思路：文本生成不要等播放完再请求下一批；始终有 1～2 批预备。

#### 验收
- 10 分钟动作游戏，`normal` 档：首条出现后，任意 10 秒窗口内至少 6 条；最大空档 ≤2.5 秒；不允许 300ms 内 >2 条齐发。
- `shield`：最大空档 ≤1.5 秒；顶部重要信息不排队超过 2 条。

---

### 4.2 问题 2：游戏意图判断（不是读心，是“有证据的目标推断”）

#### 数据结构 v2

```js
// 每帧视觉输出
intent: {
  action: "combat|explore|collect|build|talk|shop|menu|travel|idle|stuck|flee|heal|loot|craft|defend|unknown",
  target: "蜘蛛|树|矿|Boss|任务点|…",
  goal: "砍树收集木材|躲开蜘蛛|找吃的|回血|…",   // 新增：短目标
  confidence: 0.0~1.0,
  evidence: "连续两帧角色朝左移动，左前方有蜘蛛",
  horizon: "now|short|long"                    // now=当前动作，short=几秒目标，long=任务/章节
}
```

#### 产生方式（三层证据）

1. **快层（0 token）**：帧差/运动方向/位置变化 → `moving_left/right`、`approaching`、`attacking`（武器挥动/特效）；HUD OCR 变化 → 血量下降/弹药减少/任务文字变化。
2. **VLM（快模型）**：只回答 `action/target/goal/confidence/evidence`，不要求它读心；prompt 明确：
   - “根据连续 3 帧和 HUD 变化推断**最可能的一个短目标**；没有证据就 `unknown`，不要编。”
   - “`goal` 是你猜他接下来 3～5 秒想做什么，不是长期剧情。”
3. **时间平滑（本地）**：
   - 取最近 3 个有效 intent 的众数；连续 2 帧一致才升级为“稳定意图”；
   - 动作每帧跳变 → 标记 `volatile`，不要拿来生成“你在干嘛”；
   - 置信度 <0.55 一律 `unknown`。

#### 下游怎么用

| 下游 | 用法 |
|---|---|
| `speakGameComment` | prompt 里带 `【当前意图】主人在${action} ${target}，可能想${goal}（${confidence}）`；台词要配合，不唱反调 |
| `maybeAutoGuide` | 只在 `intent.action` 为 `stuck/idle/explore/build/collect` 且画面有明确实体时搜攻略；`combat` 时**不搜攻略**，只喊加油/提醒 |
| `playstyle` | 画像从 `unknown:64` 变成真实动作分布；面板显示“打法偏战斗/探索” |
| 面板 | 显示“小鱼觉得你现在：打蜘蛛（82%）/ 想砍树（71%）” |
| 记忆 | 只记 `goal` 摘要，不记每帧 |

#### 兼容性

- 保留旧 `player_intent` 字段，新增 `goal/horizon/stable`；旧测试不破。
- `normalizePlayerIntent` 增加中文别名映射（"打怪/攻击/砍"→combat，"捡/采集/砍树"→collect，"建造/放置"→build，"逃跑/躲"→flee，"吃药/回血"→heal）。
- 模型没给 `goal` 时，`goal=''`，下游不要自己补。

#### 验收
- 用 3 段 10 分钟游戏录像人工标注 50 个时刻，`action` 非 unknown ≥60%，`goal` 合理 ≥50%（人工 1～5 分 ≥3）。
- 面板能看到当前意图，不再恒为 null。

---

### 4.3 问题 3：联网攻略来源标记

#### 数据结构

```js
guideMeta = {
  ...,
  source: 'wiki' | 'web' | 'portal' | 'profile' | 'model',
  sourceLabel: '小鱼通过网络搜索',
  sourceUrl: 'https://…',
}
```

#### 显示规则

- `source in ['wiki','web','portal']` ⇒ 弹幕文本后面加 **`【小鱼通过网络搜索】`**（用户指定的原文）。
- `source === 'profile'` ⇒ 可选 `【小鱼查了游戏档案】`；`model` 不标（避免把推测伪装成来源）。
- **语音不读标签**：`segments` 里的正文不带标签；只有弹幕文本带。
- 标签长度处理：正文先截到 46 字，再拼 10 字标签，确保不超过 `enqueueDm` 的 60 字上限。
- 面板“最近一条攻略”显示来源和 URL；弹幕只显示短标签，避免链接太长。

#### 实现点

1. `maybeAutoGuide()` 里 `guideMeta.source = sr.via`，`displayText = lineText + '【小鱼通过网络搜索】'`，`segments = [{role:'main', text: lineText}]`。
2. `pet-speech.enqueue` 的 `text` 用 `displayText`（页面据此显示），`segments` 用干净文本（TTS 读干净文本）。
3. 快速降级：如果页面/原生层还没支持 badge，就先直接拼在 `text` 里（P0 可用）；等 C# 原生层加 `Badge` 字段后再拆开渲染。
4. `ask()` 手动问答也返回 `sources`；聊天框可以显示完整来源列表，不占弹幕。

#### 顺带修攻略准确性

- `wikiSearch` 空壳页判定：`/本页面目前没有内容|没有权限创建此页面|This page does not exist|There is currently no text/i` 或 `text.length < 80` ⇒ 跳过候选，继续下一个；全部失败返回 `wiki-empty`，不要拿空壳当成功。
- `entity` 必须“像名词”：≤10 字、不含“站/走/看/说/在/了/的/很/有/没/我/他/她”等；抽取不出就**不自动搜**，宁可不发攻略，也不发“角色 红土上没动”这种词条。
- `maybeAutoGuide` 的 `focus` 改成 `entity || sceneText`，修掉未定义变量。
- 优先用模型给的 `entity`、档案预设的实体名、当前任务名；三者都没有就跳过。
- 攻略提示生成 prompt 增加：“如果【联网资料】是空壳页/只有导航文字，直接说没查到，不许根据画面硬编配方/数值。”

#### 验收
- 100% 的网络攻略弹幕带 `【小鱼通过网络搜索】`；语音不读标签。
- 空壳 Wiki 不再被引用；连续 10 次自动攻略中，0 条来自空壳页。
- 实体抽取不再出现整句画面描述（单测加 20 个坏例子）。

---

### 4.4 问题 4：准确性与滞后

这是最大的一块，分三阶段。

#### P0：先让“看到的是现在”（1～2 天，低风险）

1. **抓屏时间戳**：`pet-vision.look()` 记录 `captureAt`（脚本开始前）和 `modelDoneAt`，结果里带 `frameAgeMs = modelDoneAt - captureAt`。超过 `3000ms` 的结果标记 `stale:true`。
2. **过期不播**：`speakGameComment` 对 `stale` 结果只记录、不播；或者只作为“背景摘要”，不当作当前画面。
3. **模型瘦身**：新增 `GAME_FAST_SYSTEM`，只输出：
   ```json
   {
     "summary": "≤20字",
     "event": "none|combat|danger|win|fail|boss|discovery|menu|loading",
     "danger": "none|low|medium|high",
     "intent": {"action":"...","target":"...","goal":"...","confidence":0.0,"evidence":"..."},
     "lines": ["1~3句短反应"]
   }
   ```
   `maxTokens` 350～500；不再每帧要求 `game_state` 全字段和 20+ 句。
4. **模型选择**：当前 `deepseek-v4.1-flash-max` 是推理型，实测 P50 8.2s。面板已有“看屏幕用哪个模型”；建议 A/B：
   - 候选快模型：`sensenova/sensenova-6.8-flash-lite`（`reasoning:false`，`imageOk:true`）、`sensenova/glm-5.2`（`reasoning:false`，`imageOk:true`）、`magpie/trae-cn/deepseek-v4.1-flash`（非 Max）。
   - 跑同一批 50 帧，记录 P50/P95、JSON 成功率、人工质量 1～5。
   - **不要全局换**：只给游戏链路加 `gameVisionModel`，日常/视频仍用原模型。
5. **多帧输入**：`pet-vision.look` 支持 `frames: [latest-2, latest-1, latest]` 拼成 2×2/3×3 马赛克（或 3 张独立图）；`buildLookQuestion` 加“这是最近 1.5 秒的 3 帧，注意运动方向”。单帧 1600px 可降到 960～1280px 做快层，ROI 保留高分辨率。

**P0 目标**：P95 首句 <10 秒；常态 4～8 秒；不再出现 65 秒。

#### P1：常驻采集 + 快感知（1～2 周，核心）

1. **采集层**（二选一，建议先做 B 原型再上 A）：
   - **A. 原生 WGC/DXGI（推荐长期）**：在 `PetHost` 里加 `GameCapture`，`Direct3D11CaptureFramePool` 只抓游戏窗口，环形缓冲 2～3 秒；通过现有 TCP/HTTP 或命名管道把“最新帧 + 时间戳”给 Node。单帧目标 <30ms，10～15fps，CPU <5%。
   - **B. 常驻 PowerShell worker（过渡）**：`pet-grab-worker.ps1` 只启动一次，`Add-Type` 只编译一次，之后从 stdin 读“抓一帧”命令；目标 100～200ms/帧、5～8fps。比现在每次 1.3s 好一个数量级，但达不到 15fps。
   - **C. DXcam 原型**：用 Python + dxcam 做 10～15fps 压测，验证游戏兼容性/CPU；不建议默认打包。
2. **快感知**：
   - 帧差/dHash/分块亮度/运动能量（320×180 灰度）；
   - HUD ROI：复用 `pet-read-text.ps1` 的 `Windows.Media.Ocr`，或用 RapidOCR；只读固定区域；
   - 事件：`scene_change`、`motion_burst`、`flash`、`static`、`hud_drop`（血量/弹药）、`menu`、`death`。
3. **决策状态机**：单飞 VLM；事件队列只保留最新；`THINKING` 时继续采集；结果回来若 `captureAge > 3s` 则丢弃。
4. **自动准备 HUD**：把已经写好但面板没入口的 `gameHub.prepare()` 接回来，或做成**首次进游戏自动标定一次**（用户不用点按钮）：识别到游戏 → 后台 `prepare()` → 存 ROI → `screenBridge.start()`。面板只显示“状态桥：已就绪/没找到”。
5. **弹幕水库**：同 4.1。

#### P2：可选本地小模型/遥测（后续）

- 本机 AMD 集显 + 12.7GB，不适合跑 7B/8B 流式视频模型；可试 1B/0.5B（MiniCPM-V 1B、moondream 0.5B）做“画面粗分类/OCR 辅助”，但中文游戏语义要实测。
- 对支持 Overwolf/官方遥测的游戏，可接事件（更准更快）；通用游戏仍走画面。

#### 验收（动作游戏 10 分钟）
- 采集：≥10fps，单帧 <50ms（P1 原生）/ <200ms（过渡）。
- 快事件：画面变化 → 事件 <300ms。
- 首句：从画面事件到弹幕上屏 P50 <4 秒，P95 <8 秒（P1 目标；P0 先做到 P95 <10 秒）。
- 画面年龄：上屏时 `captureAge` P95 <3 秒。
- 准确率：人工抽 50 条，`summary` 与画面明显不符 ≤10%；`intent.action` 非 unknown ≥60%。
- 不再出现“30 秒前的内容”：连续 10 分钟，最长 `captureAge` <5 秒。

---

### 4.5 问题 5：性格、情绪、起哄、称呼

#### 5.1 接人格卡，不再只给 300 字

新增 `gamePersonaCard(persona, address)`：

```js
{
  name: '小鱼',
  address: '主人',                 // 来自 personaStore.address
  tone: 'gentle',                  // speech.tone
  tempo: 'slow',
  chattiness: 0.55,                // mind.chattiness
  caution: 0.45,
  humor: 'empathy',                // humor.style
  cheerStyle: 'gentle',            // 新增：gentle/hype/sarcastic/commanding
  sampleReactions: [               // 来自 reactions.gaming / 新增 game.cheer
    '小心呀…左边有东西',
    '快躲开！',
    '别怕，我在'
  ]
}
```

- `GAME_VISION_SYSTEM` 里加：
  ```
  【你现在的性格】...
  【你怎么叫他】你叫他「{address}」，不许写“主人”。
  【起哄规则】战斗/危险时先喊 1 句短句（≤10 字），不要分析；赢/输先反应再说话；平静时才碎碎念。
  【反应风格】{cheerStyle}：gentle=担心/轻声；hype=喊；sarcastic=损；commanding=指挥。
  ```
- `personaBrief` 从 300 字扩到“游戏专用 500 字”，只给游戏链路；日常视觉不变。

#### 5.2 接情绪状态机

- `speakGameComment()` 里：
  ```js
  deps.gameMood?.({
    sceneKind: 'game',
    mood: r.mood,
    intensity: r.intensity,
    event: r.event
  })
  ```
  `index.js` 把它接到现有 `mood.observe()`；`mood.observe` 已支持 `mood`/`intensity`（[`lib/pet-mood.mjs:154`](../lib/pet-mood.mjs#L154)）。
- `S.arousal` 不再只是弹幕颜色：下一帧 prompt 带 `【情绪余温】兴奋度 0.62，心情 excited；上一条是“蜘蛛靠近”`。
- `onOwnerEvent` 已有 `game.win/lose/clutch/boss`，保留；新增 `game.danger` 可映射到 `game.boss`。

#### 5.3 起哄的“快层”

- `pet-persona` / `personas/*.json` 新增 `game` 段（5 个人格各一份）：
  ```json
  "game": {
    "cheerStyle": "gentle",
    "cheer": ["小心！", "快躲开！", "左边有东西…"],
    "win": ["赢啦！", "我就知道你可以"],
    "lose": ["没事没事，再来一次", "先喘口气"],
    "combat": ["砍他！", "别停！", "我帮你盯着后面"]
  }
  ```
- 快层只在 `热闹`/`陪伴` 模式启用；`安静` 模式不启用。默认可跟随当前人格（INFP 偏 gentle，ESFP/ENTP 偏 hype）。
- 本地短句必须带 `local:true` 元数据，日志里可区分；不冒充 VLM 画面识别。

#### 5.4 称呼

- `speakGameComment()` 出口统一：
  ```js
  const text = deps.applyAddress?.(line) || line
  ```
  `index.js` 的 `gameHub` deps 加 `applyAddress: (t) => applyAddress(t, personaOf())`（直接调用 `pet-persona.mjs` 的 `applyAddress`，不经过 `humanize`）。
- `maybeAutoGuide` 的 `guideText`/`guideMeta` 同样过 `applyAddress`。
- 面板游戏专区顶部显示“她叫你「{address}」”，点击跳“她 → 改称呼”。
- 全局默认仍是「主人」，但用户可以改；所有游戏出口不再硬编码。

#### 验收
- 5 个人格各生成 20 条战斗/危险台词：风格差异明显（人工 5 人盲评能分出 ≥3 种）；不出现“系统播报/陪伴服务”腔。
- 把称呼改成「哥哥」，游戏弹幕/语音 100% 不出现「主人」。
- 同一局面连续 5 帧，情绪标签不来回跳（稳定性）。

---

## 5. 分阶段实施清单（建议按这个顺序）

### P0：先修体验（约 2～3 天，风险低，可独立回滚）

| # | 改动 | 文件 | 验收 |
|---|---|---|---|
| 1 | 弹幕按阅读节奏播放（`playoutMs` + 水库 + 超龄丢） | `danmaku.html`, `pet.js`, `pet-game.mjs` | 不再 300ms 齐发；normal 最大空档 ≤2.5s |
| 2 | 重要信息每帧最多 1 条，不抢普通弹幕 | `pet-game.mjs` | top 槽不排队超过 2 条 |
| 3 | 攻略来源标签 `【小鱼通过网络搜索】` | `pet-game.mjs`, `pet-speech.mjs`, page | 网络攻略 100% 带标签；语音不读 |
| 4 | 修 `focus` 未定义 + 空壳 Wiki + 实体抽取 | `pet-game.mjs`, `pet-websearch.mjs` | 空壳 Wiki 0 引用；攻略历史正常写入 |
| 5 | 称呼接入游戏出口 | `pet-game.mjs`, `index.js` | 改称呼后游戏不再出现“主人” |
| 6 | 视觉结果带 `captureAt/frameAgeMs`，过期不播 | `pet-vision.mjs`, `pet-game.mjs` | 65 秒旧结果不再上屏 |
| 7 | 游戏专用快模型 A/B（不改默认，先测） | `index.js` / `pet-vision` 配置 | 记录 P50/P95/质量，给主人选 |

### P1：意图 + 情绪 + 人格（约 3～5 天）

| # | 改动 | 文件 | 验收 |
|---|---|---|---|
| 8 | `intent` v2（action/target/goal/confidence/evidence + 平滑） | `pet-vision.mjs`, `pet-game.mjs` | 非 unknown ≥60% |
| 9 | 意图进 prompt / 攻略决策 / 面板 | `pet-game.mjs`, `client.js` | 面板可见；combat 不乱搜攻略 |
| 10 | `gamePersonaCard` + 起哄规则 + 5 人格 `game` 段 | `pet-game.mjs`, `personas/*.json` | 风格差异盲评通过 |
| 11 | `mood.observe` 接入游戏，情绪余温回 prompt | `pet-game.mjs`, `index.js` | 情绪不跳变；台词跟情绪一致 |

### P2：实时层（约 1～2 周）

| # | 改动 | 文件 | 验收 |
|---|---|---|---|
| 12 | 常驻采集（WGC/DXGI；过渡 PowerShell worker） | `PetHost.cs` / new `lib/pet-game-capture.mjs` | 10fps，单帧 <50ms |
| 13 | 快感知（帧差/运动/HUD OCR/事件） | new `lib/pet-game-fast.mjs` | 事件延迟 <300ms |
| 14 | 单飞 VLM + 多帧马赛克 + 旧结果丢弃 | `pet-vision.mjs`, `pet-game.mjs` | 首句 P95 <8s，画面年龄 <3s |
| 15 | 自动 HUD 标定（复活 `prepare`，首次进游戏自动跑） | `pet-game.mjs`, `client.js` | 状态桥 ready，不再 `unprepared` |
| 16 | 弹幕水库 + 快层补位（热闹模式） | `pet-game.mjs`, pages | 最大空档 ≤1.5s（shield） |

### P3：可选
- 本地 1B/0.5B VLM、Overwolf/遥测、更多游戏适配器。

---

## 6. 验收标准（总）

| 项目 | P0 目标 | P1/P2 目标 |
|---|---|---|
| 弹幕齐发 | 300ms 内 ≤2 条 | 同左 |
| 弹幕空档 | normal ≤2.5s | normal ≤1.5s；shield ≤1.5s |
| 首句延迟 | P95 ≤10s | P50 ≤4s，P95 ≤8s |
| 画面年龄 | P95 ≤8s | P95 ≤3s |
| 视觉调用 | 不再 65s | P95 ≤10s |
| 意图 | 面板可见、非 unknown ≥50% | 非 unknown ≥60%，goal 合理 ≥50% |
| 攻略来源 | 100% 带标签 | 同左 + 面板可点来源 |
| 空壳 Wiki | 0 引用 | 同左 |
| 称呼 | 100% 替换 | 同左 |
| 视频/日常 | 0 改动 | 0 改动 |

---

## 7. 风险与边界（必须如实说）

1. **云 VLM 不可能做到“每秒级实时解说”**。当前 P50 8.2s、P90 15.9s 是模型本身+推理 token 的客观延迟；换快模型能到 3～6 秒，但动作游戏的“砍他/快跑”必须靠本地快层，不能靠云模型。
2. **本机是 AMD 集显 + 12.7GB 内存**，跑 7B/8B 本地流式视频模型不现实；不要承诺“本地实时大模型”。1B/0.5B 可以作为可选实验。
3. **WGC 可能显示黄色采集边框**（`IsBorderRequired` 需要用户授权去边框）；如果主人不接受任何边框，优先用 DXGI；全屏独占游戏的覆盖层也可能画不上去，需要窗口化/无边框窗口。
4. **反作弊边界**：只读截屏，不注入、不 Hook、不读游戏内存、不发输入；新采集层必须遵守。
5. **弹幕变多不等于陪伴变好**：如果快层全是模板句，会变成“吵闹的复读机”。所以快层默认只在“热闹/陪伴”模式启用，且必须人格化、短句化、可关闭。
6. **不要碰视频/日常链路**：这次所有新模块只挂 `gameHub`；`pet-companion` 的通用弹幕、电影链路保持原行为，改完跑视频回归。

---

## 8. 参考链接

### 本地设计/代码
- [`docs/game-companion-realtime-design.md`](game-companion-realtime-design.md)（2026-11-01，已有快慢分层设计，未落地）
- [`lib/pet-game.mjs`](../lib/pet-game.mjs)
- [`lib/pet-vision.mjs`](../lib/pet-vision.mjs)
- [`lib/pet-playstyle.mjs`](../lib/pet-playstyle.mjs)
- [`lib/pet-mood.mjs`](../lib/pet-mood.mjs)
- [`lib/pet-emotion.mjs`](../lib/pet-emotion.mjs)
- [`lib/pet-websearch.mjs`](../lib/pet-websearch.mjs)
- [`tools/pet-page/danmaku.html`](../tools/pet-page/danmaku.html)
- [`tools/pet-page/pet.js`](../tools/pet-page/pet.js)
- [`tools/pet-host/PetHost.cs`](../tools/pet-host/PetHost.cs)

### 外部
- [DXGI Desktop Duplication API](https://learn.microsoft.com/en-us/windows/win32/direct3ddxgi/desktop-dup-api)
- [Windows.Graphics.Capture screen capture](https://learn.microsoft.com/en-us/windows/apps/develop/media-authoring-processing/screen-capture)
- [GraphicsCaptureSession.IsBorderRequired](https://learn.microsoft.com/en-us/uwp/api/windows.graphics.capture.graphicscapturesession.isborderrequired)
- [DXcam](https://github.com/ra1nty/DXcam)
- [Real-Time Generation of Game Video Commentary with Multimodal LLMs: Pause-Aware Decoding (arXiv:2603.02655)](https://arxiv.org/abs/2603.02655)
- [Low-Latency Real-Time Audio Game Commentary System via LLM-Based Parallel Text Generation (arXiv:2606.13322)](https://arxiv.org/abs/2606.13322)
- [Content Based Video Narration of Gameplay with Vision Language Models (arXiv:2608.14016)](https://arxiv.org/abs/2608.14016)
- [MOBA-VL (arXiv:2609.38428)](https://arxiv.org/abs/2609.38428)
- [StreamFlow (arXiv:2608.10949)](https://arxiv.org/abs/2608.10949)
- [StreamingEval (arXiv:2603.21493)](https://arxiv.org/abs/2603.21493)
- [F.A.C.U.L.: Language-Based Interaction with AI Companions in Gaming (arXiv:2511.13112)](https://arxiv.org/abs/2511.13112)
- [MiniCPM-V](https://github.com/OpenBMB/MiniCPM-V)
- [moondream](https://github.com/m87-labs/moondream)
- [RapidOCR](https://github.com/RapidAI/RapidOCR)
- [Umi-OCR](https://github.com/hiroi-sora/Umi-OCR)
- [weizhenye/Danmaku](https://github.com/weizhenye/Danmaku)
- [CommentCoreLibrary](https://github.com/jabbany/CommentCoreLibrary)
- [DLIOS (arXiv:2603.03060)](https://arxiv.org/abs/2603.03060)
