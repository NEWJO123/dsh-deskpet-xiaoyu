# 游戏陪伴 V2 实施契约（2026-11-15）

本文件是本次实施的**唯一接口契约**。所有改动只允许动游戏链路；视频/日常链路一行不改。
方案原文见 `docs/game-companion-v2-proposal-2026-11-15.md`。

## 0. 文件所有权（严格互斥）

| 负责人 | 只允许改这些文件 |
|---|---|
| vision-core | `lib/pet-vision.mjs` |
| game-core | `lib/pet-game.mjs` |
| websearch-persona | `lib/pet-websearch.mjs`, `lib/pet-persona.mjs`, `personas/*.json`, `lib/pet-speech.mjs` |
| pages | `tools/pet-page/danmaku.html`, `tools/pet-page/pet.js` |
| capture-fast | `lib/pet-game-capture.mjs`（新）, `lib/pet-game-fast.mjs`（新）, `tools/pet-game-capture-worker.ps1`（新） |
| index-ui | `index.js`, `client.js` |

Lead 负责：`package.json`, `CHANGELOG.md`, `selfcheck.mjs`（仅在必须时）, `docs/*`, 最终审查与测试。
任何跨文件接口变化必须先落在本契约里，再通知 Lead。

## 1. 统一数据形状

### 1.1 意图 intent v2

```js
{
  action: 'combat|explore|collect|build|talk|shop|menu|travel|idle|stuck|flee|heal|loot|craft|defend|unknown',
  target: '蜘蛛',
  goal: '砍树收集木材',       // 短目标，3~5 秒；没有证据就 ''
  horizon: 'now|short|long',  // now=当前动作，short=几秒目标，long=任务
  confidence: 0.82,
  evidence: '连续两帧角色朝左移动，左前方有蜘蛛',
  stable: true,               // 本地平滑后：连续两帧一致才 true
  volatile: false             // 动作频繁跳变
}
```

`normalizePlayerIntent(raw)` 必须兼容旧字段 `player_intent.action/target/confidence/evidence`，
并新增中文别名映射（打怪/攻击/砍→combat，捡/采集/砍树→collect，建造/放置→build，
逃跑/躲→flee，吃药/回血→heal，拾取→loot，制作→craft，防守/防御→defend）。

### 1.2 抓帧结果 frame

```js
{
  ok: true,
  at: 1760000000000,        // 抓这一帧的 Unix ms
  w: 960, h: 540,
  bytes: 123456,
  mediaType: 'image/jpeg',
  buffer: Buffer            // 只在 Node 内使用；不落盘
}
```

### 1.3 快感知事件 fastEvent

```js
{
  type: 'scene_change|motion_burst|flash|static|hud_drop|menu|death',
  at: 1760000000000,
  confidence: 0.0~1.0,
  data: { diff: 0.12, motion: 0.2, brightness: 0.4, drop: 0.3, hudId: 'health' }
}
```

### 1.4 弹幕播放元数据（宿主 → 页面）

```js
meta = {
  ...旧字段（energy/mood/event/importance/form/holdMs/density）,
  playoutMs: 1200,     // 这一条之后至少隔多久再放一下条（页面兜底也认）
  maxAgeMs: 5000,      // 超过这个年龄的普通句直接丢
  badge: '小鱼通过网络搜索', // 可选；不支持 badge 的页面直接拼到 text 里
  local: true,         // 本地快层短句（不是模型看出来的）
  source: 'wiki|web|portal|profile|model',
  sourceUrl: 'https://...'
}
```

### 1.5 游戏人格段（personas/*.json 新增）

```json
"game": {
  "cheerStyle": "gentle|hype|sarcastic|commanding|steady",
  "cheer": ["小心！", "快躲开！"],
  "win": ["赢啦！"],
  "lose": ["没事，再来一次"],
  "combat": ["砍他！", "别停！"]
}
```

## 2. 模块接口

### 2.1 `lib/pet-game-capture.mjs`（capture-fast 提供，index-ui 实例化）

```js
export function createGameCapture(deps = {}) // { log, stateDir, pluginDir, spawnImpl?, now? }
// 返回：
{
  start({ proc, fps = 10, width = 960, quality = 72, maxWidth = 1280 }): { ok, mode, fps, proc, error? },
  stop(): true,
  isRunning(): boolean,
  state(): {
    status: 'idle|starting|active|error|stopped',
    mode: 'worker', fps, proc, startedAt, lastAt, frames, ageMs, error
  },
  // 快感知：只要数值，不要 JPEG；worker 内部算好，不落盘
  captureMetrics({ width = 320, height = 180, regions = [] }): Promise<{
    ok, at, w, h,
    metrics: { brightness, diff, motion, flash, dhash, blocks: number[16], hud: [{id, brightness, r, g, b}] }
  }>,
  // 视觉理解：抓 count 帧（默认 3，间隔 120ms），返回 Buffer（JPEG），不落盘
  captureFrames({ count = 3, intervalMs = 120, width = 960, quality = 72 }): Promise<{
    ok, frames: [{ at, w, h, bytes, mediaType, buffer }], error?
  }>
}
```

实现要求：
- `start()` 只起**一个常驻 PowerShell 进程**（`tools/pet-game-capture-worker.ps1`），Add-Type 只编译一次；
  之后通过 stdin 发 JSON 命令、stdout 读 JSON 行，**禁止每帧 spawn 新进程、禁止写临时 JPEG 到磁盘**。
- 进程退出/超时要能自愈：`state().status='error'`，下一次 `captureMetrics/captureFrames` 自动重启一次。
- `stop()` 发 `{"cmd":"quit"}` 并 kill，清理子进程。
- 所有 stdout 必须按行解析；worker 输出非 JSON 的诊断走 stderr。
- 没有游戏窗口时返回 `{ok:false, code:'no-window'}`，不抓桌面、不抓别的窗口。

### 2.2 `lib/pet-game-fast.mjs`（capture-fast 提供，index-ui 实例化）

```js
export function createGameFast(deps = {}) // { capture, log, now? }
{
  start({ proc, fps = 10 }): { ok, fps, error? },
  stop(): true,
  isRunning(): boolean,
  state(): { running, fps, frames, lastAt, lastEvent, events: fastEvent[], error },
  latest(): metrics|null,
  eventsSince(ts): fastEvent[],
  onEvent(fn): () => void
}
```

判定规则（纯本地、0 token）：
- `scene_change`: dHash 汉明距离 ≥ 10 或 diff ≥ 0.18，且 1.5 秒内不重复；
- `motion_burst`: motion ≥ 0.18，且 1 秒内不重复；
- `flash`: flash ≥ 0.22，且 2 秒内不重复；
- `static`: diff < 0.008 持续 ≥ 4 秒，只报一次；
- `hud_drop`: 传了 HUD 区域时，某区域亮度/颜色比例相对基线下降 ≥ 15%，且 2 秒内不重复；
- `menu`: 连续 3 秒 diff < 0.02 且 dHash 几乎不变（可与 static 合并，不强制）。
事件队列只保留最近 20 条，不无限增长。

### 2.3 `deps` 注入（index-ui 负责）

`createGameHub` 的 deps 新增：

```js
capture: gameCapture,
fast: gameFast,
gameMood: (input) => mood.observe(input),
moodState: () => mood.state(),
applyAddress: (text) => applyAddress(text, personaOf()),
gameVisionModel: () => readVisionStore().gameModel || '',
```

`createVision` 的 `routeOf` 改为接收 `opts`：`routeOf: (opts) => ...`；
当 `opts.sceneKind === 'game'` 且 `readVisionStore().gameModel` 非空时，优先用它（格式 `provider/model`），
否则回退到 `petVisionModel` / 当前会话模型。`/pet/vision/config` 的 POST 增加 `gameModel` 字段。

## 3. 各文件改动清单

### 3.1 vision-core（`lib/pet-vision.mjs`）

1. `normalizePlayerIntent` 升级到 v2（见 1.1），保留旧字段兼容。
2. `GAME_VISION_SYSTEM`：
   - schema 的 `player_intent` 增加 `goal/horizon`，action 枚举加新动作；
   - 增加“根据连续 3 帧判断动作方向/是否在攻击/是否在躲”的规则；
   - 保留原有时间/情绪/重要度规则。
3. 新增 `export const GAME_FAST_SYSTEM`：紧凑 JSON，只输出
   `summary/event/danger/intent/lines`（≤5 句），maxTokens 350~500。
4. `look(opts)`：
   - 支持 `opts.frames`（预抓帧数组）——有 frames 时不再 `grab()`；逐帧 `attachments.saveImage`；
   - 记录 `captureAt = opts.captureAt || 最早帧 at || t0`，`modelDoneAt = now()`，
     `frameAgeMs = modelDoneAt - captureAt`，`stale = frameAgeMs > (opts.staleAfterMs || 3000)`；
   - 返回和 `vision.log` 都带 `captureAt/modelDoneAt/frameAgeMs/stale`；
   - `opts.mode === 'fast'` 时用 `GAME_FAST_SYSTEM`，maxTokens 下限 350；
   - `routeOf` 调用改成 `deps.routeOf?.(opts)`；
   - `buildLookQuestion` 支持 `frameCount`：多帧时加“这是最近 N 帧，注意运动方向/前后变化”。
5. `state().last` 增加 captureAt/frameAgeMs/stale，便于面板排障。
6. 不改变非游戏场景行为；`VISION_SYSTEM`/`READING_SYSTEM`/法官路径保持原样。

### 3.2 game-core（`lib/pet-game.mjs`）

**P0**
1. 新增 `PLAYOUT` 常量（low/normal/high/shield：gapMs 1800/1200/700/380，maxAgeMs 6000/5000/4000/3000，maxLines 3/12/20/30）。
2. 新增宿主侧 `commentaryBuffer` + `pumpCommentary()`（setTimeout 链）：
   - `speakGameComment` 不再直接 `queueDm/queueSpeech` 全部，而是按条入 buffer；
   - 每 `gapMs` 放一条；普通句 `age > maxAgeMs` 丢弃；重要句保留；
   - buffer 上限 60，满了丢最旧普通句；
   - 同一帧 `important` 最多 1 条走 `top + holdMs`，其余按普通句；
   - 页面 `meta.playoutMs/maxAgeMs` 一起带上（页面兜底）。
3. `lastSpoken` 去重从整批 sig 改为逐句 `S.lastLineSigs`（Map，10~30 秒；普通 20s，重要 30s）。
4. `maybeAutoGuide`：
   - `guideMeta.source = sr.via`、`sourceLabel='小鱼通过网络搜索'`、`sourceUrl`；
   - 联网来源（wiki/web/portal）弹幕正文先截 46 字，再拼 `【小鱼通过网络搜索】`；语音 segments 用干净正文；
   - `S.lastGuide` 带 source/sourceUrl/sourceLabel；
   - 修 `focus` 未定义（改为 `entity || sceneText`）；
   - 实体抽取加 `looksLikeEntity()` 校验（≤10 字、不含“站/走/看/说/在/了/的/很/有/没/我/他/她/角色/画面/左下角…”等），不合格就不搜；
   - `intent.action` 为 `combat` 时**不搜攻略**，只允许 stuck/idle/explore/build/collect 且实体明确时搜。
5. 称呼：`speakGameComment`、攻略 `guideText` 出口统一过 `deps.applyAddress?.(text)`；`guideMeta` 也带应用后的文本。
6. stale：`understandNow` 拿到 `r.stale === true` 时仍然记 `S.lastUnderstand`（供背景），但**不播报、不自动攻略**；日志写明 frameAgeMs。
7. `state()` 的 `understanding` 增加 `frameAgeMs/stale/intent`（intent 用平滑后的）。

**P1**
8. 意图平滑：`S.intentHistory`，最近 5 个有效 intent；连续 2 帧一致才 `stable:true`；动作频繁跳变标 `volatile:true`；confidence <0.55 归 unknown。`understandNow` 写入 `rec.player_intent = smoothIntent(...)`；`buildQuestion` 增加 `【当前意图】` 行（不是“上一帧”）。
9. `buildQuestion` 增加 `【情绪余温】` 行（从 `S.arousal`/`S.lastMood`）和 `【本地快感知】` 行（`deps.fast?.latest()` + 最近事件）。
10. 人格卡：`buildQuestion` 注入 `gamePersonaBrief(deps.persona?.(), address)`（从 `pet-persona.mjs` 导入，最多 500 字）；`speakGameComment` 的本地快层用 `localCheerLine(deps.persona?.(), kind)`。
11. `speakGameComment` 调 `deps.gameMood?.({ sceneKind:'game', mood, intensity, event })`；`S.lastMood` 保留，`S.arousal` 继续衰减。
12. 新增 `speakLocalReaction(kind, data)`：仅 `settings.gameChatter && density !== 'low'` 时启用；从人格 `game` 段取短句，2.2 秒冷却、逐句去重，`meta.local=true`，进 commentaryBuffer；事件 `hud_drop` → 危险短句，`motion_burst`/`flash` → 战斗/惊呼短句，`static` → 不补。
13. `tick()`：
    - 游戏前台且 live/guide 开启：若 `deps.fast` 未跑，`deps.fast.start({ proc: sc.proc, fps: 10 })`；退出前台/关闭时 stop；
    - `understandNow` 前若 fast 有最新 metrics，把它拼进 prompt；
    - 自动 HUD 标定：当前游戏 `optOf(id).status !== 'ready'` 且 `S.fgScene` 是同一游戏、`!S.liveBusy && !S.prepareBusy`、距上次自动准备 >10 分钟 ⇒ 后台 `prepare(id)` 一次（每游戏记住已尝试）。
    - `tick` 保持 1 秒节拍，不能阻塞。

**P2**
14. `understandNow`：
    - 若 `deps.capture?.isRunning?.()`：`const pkt = await deps.capture.captureFrames({count:3, intervalMs:120, width:960, quality:72})`；把 `pkt.frames` 传给 `deps.vision.look({ frames, captureAt: pkt.frames[0].at, mode: 'fast'? })`。
    - 视觉调用仍是**单飞**（保留 `S.liveBusy`）；抓帧失败自动回退到 `vision.look` 普通抓屏；
    - `r.frameAgeMs > 3000` 或 `r.stale` ⇒ 不播报、不攻略（见 P0-6）。
15. `speakLocalReaction` 接入 `deps.fast.onEvent`（在 createGameHub 内注册一次），事件只保留最新；模型 THINKING 期间快层继续。
16. `state()` 增加 `capture`（`deps.capture?.state?.()`）、`fast`（`deps.fast?.state?.()`）字段。

**兼容**
- 不改 `pet-movie`/`pet-companion` 的任何行为；所有新逻辑必须挂在 `gameHub` 内部。
- 原有导出的函数（`gameMaxLinesFor`, `gameHoldMsFor`, `looksLikeGuideQuestion`）保留签名。

### 3.3 websearch-persona

**`lib/pet-websearch.mjs`**
1. 新增 `export function isWikiContent(text)`：空壳判定
   `/本页面目前没有内容|没有权限创建此页面|This page does not exist|There is currently no text|页面不存在|暂无内容/i`，
   且 `text.length < 80` 视为空；用于替换 `wikiSearch` 三处 `text.length >= 20`。
2. 空壳页继续尝试候选，全部失败返回 `{ok:false, code:'wiki-empty'}`，不得把空壳当成功。

**`lib/pet-persona.mjs`**
1. 新增 `export function gamePersonaCard(persona, address)`（对象，字段见方案 5.1）。
2. 新增 `export function gamePersonaBrief(persona, address)`：≤500 字中文提示，包含
   `【你现在的性格】…【你怎么叫他】你叫他「address」，不许写“主人”…【起哄规则】战斗/危险先喊 1 句≤10字…【反应风格】…`。
3. 新增 `export function localCheerLine(persona, kind, seed)`：从 `persona.game` 的 cheer/combat/win/lose 里取一句；没有就返回 ''。
4. `applyAddress` 保持不变（已有）。

**`personas/*.json`**
给 infp/esfp/entp/estj/istj 五份都加 `game` 段（cheerStyle + cheer/win/lose/combat 各 3~5 句，风格差异明显）。

**`lib/pet-speech.mjs`**
1. `enqueue` 保留 `meta` 原样透传（已支持）；确认 `ack` 产生的 dm 带 `meta.badge/source`。
2. 不需要改队列逻辑；只补 `meta` 字段透传测试。若无可改，保持原样并在报告里说明。

### 3.4 pages

**`tools/pet-page/danmaku.html`**
1. `companionDrainLoop()`：
   - 每条 `meta.playoutMs` 优先作为下一条间隔（夹 80~3000ms）；否则保留现有 dense 65~95ms（但游戏类如果没有 playoutMs 用 1200ms 兜底）；
   - `meta.maxAgeMs` 且 `it.at` 存在时，超过年龄的普通句直接 shift 丢弃；重要句不丢；
   - 支持 `meta.badge`：如果 `text` 末尾没有该标签，在 spawn 前拼上 `【badge】`（P0 先拼文本，不要求原生 badge）。
2. `companionEnqueue` 对游戏类 `meta.playoutMs` 正常入队；`COMPANION_Q_MAX` 600 保留。
3. 增加 `window.__dmGameQueue = () => ...` 排障：队列长度、下一条 age、playoutMs。

**`tools/pet-page/pet.js`**
1. `companionDmFlush()` 同样认 `meta.playoutMs/maxAgeMs/badge`；没有 playoutMs 的游戏类用 1200ms 兜底，不再 65ms 连发。
2. `companionDmEnqueue()` 保留 `meta`；`companionDmQ` 上限 600 dense 不变。
3. `pollCompanionDm` 从 25 秒旧线改为按 `line.meta.maxAgeMs` 丢弃（默认游戏 5000ms，重要 15000ms）。
4. 增加 `window.__petDmQueue` 排障。

### 3.5 capture-fast

1. `tools/pet-game-capture-worker.ps1`：常驻 worker，`Add-Type` 一次；stdin 读 JSON 行：
   `{"cmd":"metrics","proc":"Game","width":320,"height":180,"regions":[...]}`
   `{"cmd":"frames","proc":"Game","count":3,"intervalMs":120,"width":960,"quality":72}`
   `{"cmd":"quit"}`。
   - 用 GDI `CopyFromScreen` 抓指定进程窗口（枚举窗口找可见、非最小化、非 PetHost 的窗口）；
   - metrics 在 C# 内算：亮度、帧差、运动像素比例、闪光、dHash、4×4 block 亮度、可选 HUD 区域均值；
   - frames 输出 base64 JPEG（内存编码，不落盘）；
   - 中文错误信息不要输出到 stdout（stdout 只放 ASCII JSON）；stderr 可诊断。
2. `lib/pet-game-capture.mjs`：按 2.1 实现；进程守护、行解析、超时（metrics 2s/frames 5s）、自动重启一次。
3. `lib/pet-game-fast.mjs`：按 2.2 实现；纯 JS 状态机 + 事件去重。

### 3.6 index-ui

1. 顶部 import：`createGameCapture`、`createGameFast`；bump 被改模块的 `?v=`（pet-vision/pet-game/pet-persona/pet-websearch/pet-speech 各自 +1）。
2. 在 gameHub 创建前实例化 capture/fast，传给 gameHub deps（见 2.3）；`gameMood` 接 `mood.observe`；`applyAddress` 接 `personaOf()`。
3. `readVisionStore/writeVisionStore` 增加 `gameModel`；`/pet/vision/config` POST 接受 `gameModel`；`/pet/vision/state` 返回 `gameModel`。
4. `visionCore` 的 `routeOf` 接收 `opts`，游戏场景优先 `gameModel`（格式 provider/model），失败回退原逻辑。
5. `client.js` GameZone：
   - 显示当前意图（`game.understanding.playerIntent`: action 中文 + confidence；无则“还没看出来”）；
   - 显示画面年龄/采集状态（`game.live.capture`/`game.capture`：worker active + fps + frameAgeMs；没有就“常驻采集未启动”）；
   - 显示“她叫你「address」”，address 从 `persona` prop（Panel 的 `persona` state）取；
   - 显示最近一条攻略来源（`game.guide.last.sourceLabel/sourceUrl`）；
   - 游戏看图模型下拉：数据用 `visionModels` prop，当前值 `vision.gameModel`，保存走 `post('/pet/vision/config',{gameModel:value})`；
   - 增加“自动准备状态桥”状态展示（已有 `game.prepare`/`game.bridges`），不强制按钮。
6. `Panel` 传 `persona`/`visionModels` 给 GameZone；如果新增 `useState` 必须放在既有 state 最后（panel-render-check 有固定 hook 下标）。

## 4. 质量门槛

- 只允许动上表文件；不得动 `lib/pet-movie*`, `lib/pet-companion.mjs`, `lib/pet-perceive.mjs` 等视频/日常链路。
- 所有新逻辑默认对旧行为兼容：没有 `meta.playoutMs` 的普通弹幕保持原节奏。
- 每个负责人至少跑自己相关测试；Lead 最后跑 `npm run check` 全量。
- 禁止 `git push`；本地 commit 由 Lead 统一做。
- 完成后在报告里列出：改了哪些文件、关键行为、跑过哪些测试、还有什么风险/未完成。
