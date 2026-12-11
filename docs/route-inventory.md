# index.js `handle()` 路由清单（只读审计基线）

> 审计方式：仅 `read` / `grep` / `glob`，未改动 `index.js` 或任何源码。
>
> **快照说明（重要）**：审计期间 `index.js` 被其他成员并发编辑，行号先后发生过
> `3574 → 3563 → 3615`（`handle()` 起点）三次漂移，文件总行数由 5744 → 5730 → 5775。
> 本文档的行号取自**最后一次快照**（`index.js` 共 **5775** 行，`handle()` 在
> `3615–5756`，404 兜底在 `5755`）。**路径本身是稳定标识，行号请按本次快照理解**；
> 若后续又发生搬移，请以路径为准、用 `grep` 重新取行号。
>
> 统计口径：一个 `if (...)` 路由断言算 1 条；`index.js:4416` 一个 `if` 同时含
> `path === '/api/deskpet/pet/studio'` 与 `path.startsWith('/api/deskpet/pet/studio/')`
> 两种形式，仍记 1 条（覆盖 2 个路径形态）。入口两道跨源闸、`routeTable` 分发、
> `res.end()` 404 兜底、**不算**路由。

---

## 1. 总览统计

| 项 | 数量 |
|---|---|
| `handle()` 内路由断言 | **131** 条（覆盖 132 个路径形态，其中 3 条是 `startsWith` 前缀） |
| 已搬进 `lib/pet-routes.mjs` 的路由 | **15** 条（memory 8 / diary+thoughts 5 / observe 2） |
| 全插件 HTTP 路由合计 | **146** 条 |
| `path.match(...)` / `const m = path.match(...)` 形式的路由 | **0** 条（全仓库无；`lib/*.mjs` 里的 `const m = ....match(...)` 都是文本解析，见 `lib/pet-activity.mjs:100,105`、`lib/pet-brain.mjs:589`、`lib/pet-movie-source.mjs:118` 等） |
| 方法分布（handle 内） | GET 37 / POST 94 |
| 断言形式 | `path === '...'` 128 条、`path.startsWith('...')` 3 条（`4061` / `4124` / `4416` 中的前缀支） |

> `lib/pet-routes.mjs:3` 注释写着「handle() 长到 2103 行、138 个路由」，那是
> **2026-11-08 P2 拆分前**的历史计数；本次实测当前文件为 131 条（拆分 + 后续新增
> hands/skin/studio 组后口径已变），不要拿注释里的 138 当依据。

### 1.1 分组汇总（按 lead 给的类别）

| 分组 | 条数 | `handle()` 内行范围 | 状态 |
|---|---:|---|---|
| movie | 23 | 5310–5438 | 未搬 |
| game | 30 | 5114–5303 | 未搬 |
| studio / skin（含 persona/custom + voice/profiles + cast） | 27 | 4061–4420 | 未搬 |
| tts / voice | 5 | 5560–5753 | 未搬 |
| asset | 1 | 4061–4062 | 未搬 |
| memory | 8 | — | **已搬** `lib/pet-routes.mjs:29-110` |
| diary / thoughts | 5 | — | **已搬** `lib/pet-routes.mjs:138-202` |
| activity / judge | 2 | — | **已搬** `lib/pet-routes.mjs:220-241` |
| hands / task | 9 | 4822–4876、5512–5558 | 未搬 |
| vision（含 read/perceive/hud） | 8 | 4985–5075 | 未搬 |
| live / danmaku | 2 | 3873–4058 | 未搬 |
| whale | 2 | 4878–4913 | 未搬 |
| chat / reply | 2 | 4437–4780 | 未搬 |
| config / state | 8 | 3637–3830 | 未搬 |
| 其他（companion 4 / diag 1 / board 1 / speech 4 / crosstalk 4） | 14 | 4916–4924、5077–5106、5440–5510 | 未搬 |
| **合计** | **131 + 15** | | |

---

## 2. 入口、守卫与分发（不是路由）

| 行 | 内容 | 说明 |
|---|---|---|
| `index.js:3615` | `const handle = async (req, res, url) => {` | `handle()` 起点 |
| `index.js:3616` | `const path = url.pathname` | 全函数唯一路径来源 |
| `index.js:3618` | `if (req.method === 'OPTIONS') { res.writeHead(204, ...); return res.end() }` | CORS 预检 |
| `index.js:3619` | `if (path.startsWith('/api/deskpet/pet/movie/') && !isTrustedLocalRequest(req))` | 跨源闸①（movie 前缀） |
| `index.js:3626` | `if (req.method === 'POST' && path.startsWith('/api/deskpet/') && !isTrustedLocalRequest(req))` | 跨源闸②（所有写路由，唯一收口点） |
| `index.js:3633` | `if (await routeTable({ req, res, url, path, method: req.method })) return` | 已拆分组的分发 |
| `index.js:5755` | `return sendJson(res, 404, { ok: false, error: \`unknown ...\` })` | 兜底 404 |
| `index.js:5757` | `const keepTickSafe = ...` | `handle()` 结束后 |
| `index.js:5759-5769` | `ctx.webServer.register({ kind:'prefix', path:'/api/deskpet', handler: ... })` | 挂载点 |

`routeTable` 构造在 `index.js:3594`（`createRouteTable([...])`），注册 3 组：
`createMemoryRoutes`（`:3543` 上下文注入 `vault, cfg, sendJson, readBody, summarizeMemoryDay, dayKey`）、
`createDiaryRoutes`（`setThoughtState` / `setLastThoughtAt` 两个 setter）、
`createObserveRoutes`（`getActivityTracker` / `getWindowWatchState` / `getJudgeEngine` 三个 getter）。

---

## 3. 已搬走的 15 条（`lib/pet-routes.mjs`，261 行）

### 3.1 memory（`createMemoryRoutes`，前缀闸 `lib/pet-routes.mjs:27`）

| 行 | 方法 | 完整路径 | 主要依赖 |
|---|---|---|---|
| `lib/pet-routes.mjs:29` | GET | `/api/deskpet/pet/memory/state` | `vault.state/listAtoms`, `cfg.petMemoryVault`, `safe` |
| `lib/pet-routes.mjs:39` | GET | `/api/deskpet/pet/memory/list` | `vault.listAtoms`, URL 参数 |
| `lib/pet-routes.mjs:51` | POST | `/api/deskpet/pet/memory/delete` | `vault.deleteAtom`, `readBody` |
| `lib/pet-routes.mjs:61` | POST | `/api/deskpet/pet/memory/wrong` | `vault.markWrong`, `readBody` |
| `lib/pet-routes.mjs:71` | GET | `/api/deskpet/pet/memory/recall` | `vault.memRecall` |
| `lib/pet-routes.mjs:79` | GET | `/api/deskpet/pet/memory/read` | `vault.memRead` |
| `lib/pet-routes.mjs:88` | GET | `/api/deskpet/pet/memory/export` | `vault.exportProfile`, `res.writeHead/end` |
| `lib/pet-routes.mjs:99` | POST | `/api/deskpet/pet/memory/consolidate` | `vault.consolidateDay`, `summarizeMemoryDay`, `dayKey`, `readBody` |

组内未命中返回 404（`lib/pet-routes.mjs:113`）。

### 3.2 diary / thoughts（`createDiaryRoutes`，前缀闸 `lib/pet-routes.mjs:135`）

| 行 | 方法 | 完整路径 | 主要依赖 |
|---|---|---|---|
| `lib/pet-routes.mjs:138` | GET | `/api/deskpet/pet/diary` | `diaryRead`, `diaryDays`, `dayKey` |
| `lib/pet-routes.mjs:147` | GET | `/api/deskpet/pet/diary/days` | `diaryDays` |
| `lib/pet-routes.mjs:151` | POST | `/api/deskpet/pet/diary` | `diaryAdd`, `vault.remember`, `cfg`, `readBody` |
| `lib/pet-routes.mjs:168` | GET | `/api/deskpet/pet/thoughts` | `thoughtRead`, `thoughtDays` |
| `lib/pet-routes.mjs:176` | POST | `/api/deskpet/pet/thoughts` | `thoughtAddTo`, `ensureThoughtState`, `thoughtGapMsOf`, `thoughtStateWriteTo`, `setThoughtState`, `setLastThoughtAt`, `stateDir`, `readBody` |

> **`setThoughtState` / `setLastThoughtAt` 就是「外层 let 变量搬出去要 setter」的既有范例**
> （`index.js:3550-3551` 对应 `thoughtState` / `lastThoughtAt`）。

### 3.3 activity / judge（`createObserveRoutes`，只读 GET）

| 行 | 方法 | 完整路径 | 主要依赖 |
|---|---|---|---|
| `lib/pet-routes.mjs:220` | GET | `/api/deskpet/pet/activity/state` | `getActivityTracker()`, `getWindowWatchState()`, `safe` |
| `lib/pet-routes.mjs:234` | GET | `/api/deskpet/pet/judge/state` | `getJudgeEngine()`, `safe` |

> 这三个 getter（含 `getWindowWatchState`）就是「后赋值的 let 用 getter 注入」的既有范例。

---

## 4. `handle()` 内完整路由表（131 条）

> 全表按源码顺序排列，`P` = `/api/deskpet` 前缀（表内路径已写全）。

### 4.1 config / state（8 条，`index.js:3637–3784`）

| 行 | 方法 | 完整路径 |
|---|---|---|
| `index.js:3637` | GET | `/api/deskpet/state` |
| `index.js:3755` | GET | `/api/deskpet/config` |
| `index.js:3758` | POST | `/api/deskpet/config` |
| `index.js:3773` | POST | `/api/deskpet/show` |
| `index.js:3789` | POST | `/api/deskpet/pet/cmd` |
| `index.js:3804` | POST | `/api/deskpet/pet/minnow` |
| `index.js:3817` | POST | `/api/deskpet/pet/pos` |
| `index.js:3829` | POST | `/api/deskpet/say` |

**闭包依赖**：`sendJson`、`readBody`（`:3474`）、`cfg`、`stateDir`、`linkState`、`saveCfg`、`writeWinState`、`keeperTick`、`keepTickSafe`、`applyPetCommand`、`rmSync`/`hideFile`、`writeJson`/`posFile`/`posPartnerFile`、`say`、`log`、`existsSync`、`assetOk`/`hostOk`/`readHostFault`、`anyAlive`/`aliveOf`、`companion`、`vault`、`ENUMS`、`loadPersona`、`liveDoc`、`ttsStats`、`expressionsFor`/`EXPRESSION_PRESETS`、`pickRoute`、`ctx`、`readVisionStore`、`readJson`、`SYSTEM_VOICE`、`THOUGHT_MAX_PER_DAY`、`dayKey`/`thoughtRead`/`thoughtDays`、`tasks`。
**`/state` 是全文件依赖最重的一条**：它直读 13 个外层 `let`（见第 6 节）。

### 4.2 live / danmaku（2 条，`index.js:3873–4058`）

| 行 | 方法 | 完整路径 |
|---|---|---|
| `index.js:3873` | POST | `/api/deskpet/pet/live/inject` |
| `index.js:3914` | GET | `/api/deskpet/pet/live` |

**闭包依赖**：`injectSeq`(let)、`injectBuf`(const 数组)、`pendingReplyEvents`(const 数组)、`liveFeedOf`、`liveComposer`、`makeStoryTeller`、`scheduleLiveReply`、`worthFloating`、`worthReading`、`isWelcomeWord`、`isCareAbout`、`giftTuneFor`、`cfg`、`LIB_STAMP`、`periodOf`、`timeConflict`、`log`、`sendJson`。手写 `Buffer.concat` 收包（未用 `readBody`）。

### 4.3 asset（1 条，`index.js:4061–4062`）

| 行 | 方法 | 完整路径（前缀） |
|---|---|---|
| `index.js:4061` | GET | `/api/deskpet/pet/asset/`（`path.startsWith`）→ `serveAsset(res, path.slice(...))` |

**闭包依赖**：`serveAsset`（`index.js:3500`）。零外层 let，最易搬。

### 4.4 studio / skin 大组（27 条，`index.js:4068–4420`）

#### 4.4.1 persona/custom（2 条，`4105–4117`）

| 行 | 方法 | 完整路径 |
|---|---|---|
| `index.js:4105` | GET | `/api/deskpet/pet/persona/custom` |
| `index.js:4109` | POST | `/api/deskpet/pet/persona/custom` |

依赖：`readCustomPersona`、`cleanCustomPersona`、`writeJson`、`customPersonaFile`、`lastWriteError`(let, 读)、`writeWinState`、`readBody`、`isTrustedLocalRequest`。

#### 4.4.2 skin（13 条，`4121–4276`）

| 行 | 方法 | 完整路径 |
|---|---|---|
| `index.js:4121` | GET | `/api/deskpet/pet/skin/list` |
| `index.js:4124` | GET | `/api/deskpet/pet/skin/asset/`（`startsWith`） |
| `index.js:4127` | POST | `/api/deskpet/pet/skin/import` |
| `index.js:4138` | POST | `/api/deskpet/pet/skin/import-psd` |
| `index.js:4151` | POST | `/api/deskpet/pet/skin/preview` |
| `index.js:4160` | POST | `/api/deskpet/pet/skin/rename` |
| `index.js:4169` | POST | `/api/deskpet/pet/skin/settings` |
| `index.js:4190` | GET | `/api/deskpet/pet/skin/voice/resolve` |
| `index.js:4227` | POST | `/api/deskpet/pet/skin/use` |
| `index.js:4236` | POST | `/api/deskpet/pet/skin/delete` |
| `index.js:4245` | POST | `/api/deskpet/pet/skin/bind` |
| `index.js:4258` | POST | `/api/deskpet/pet/skin/primary` |
| `index.js:4267` | POST | `/api/deskpet/pet/skin/persona-voice` |

依赖：`skinPayload`（**handle 内局部 const，`index.js:4068`**）、`skins`、`studio.readExpressions`、`BUILTIN_ID`、`cast`/`crosstalkActive`、`cfg`、`PERSONAS`、`SKIN_ACTION_IDS`、`voices`、`VOICE_PROVIDERS`、`readRawBody`（`:3485`）、`serveAsset`（`:3500`）、`readBody`、`writeWinState`、`isTrustedLocalRequest`、`readJson`/`stateDir`/`DEFAULT_VOICE`。

#### 4.4.3 voice/profiles（4 条，`4278–4318`）

| 行 | 方法 | 完整路径 |
|---|---|---|
| `index.js:4278` | GET | `/api/deskpet/pet/voice/profiles` |
| `index.js:4282` | POST | `/api/deskpet/pet/voice/profiles` |
| `index.js:4291` | POST | `/api/deskpet/pet/voice/profiles/delete` |
| `index.js:4302` | POST | `/api/deskpet/pet/voice/preview/stop` |

依赖：`voices`、`VOICE_PROVIDERS`、`readBody`、`writeWinState`、`clearKindBoth`、`keeperTick`、`isTrustedLocalRequest`；**`4302` 直写 `crosstalkUntil`(let)**。

#### 4.4.4 cast（2 条，`4328–4342`）

| 行 | 方法 | 完整路径 |
|---|---|---|
| `index.js:4328` | GET | `/api/deskpet/pet/cast/state` |
| `index.js:4331` | POST | `/api/deskpet/pet/cast/config` |

依赖：`castPayload`（**handle 内局部 const，`index.js:4320`**）、`cast`、`skins`、`voices`、`PERSONAS`、`aliveOf`、`crosstalkActive`、`readBody`、`writeWinState`、`keeperTick`、`isTrustedLocalRequest`。

#### 4.4.5 studio（6 条，`4345–4420`）

| 行 | 方法 | 完整路径 |
|---|---|---|
| `index.js:4345` | POST | `/api/deskpet/pet/studio/open` |
| `index.js:4366` | GET | `/api/deskpet/pet/studio/state` |
| `index.js:4371` | GET | `/api/deskpet/pet/studio/export` |
| `index.js:4383` | POST | `/api/deskpet/pet/studio/save` |
| `index.js:4402` | POST | `/api/deskpet/pet/studio/import` |
| `index.js:4416` | GET | `/api/deskpet/pet/studio` **或** `/api/deskpet/pet/studio/`（精确 + `startsWith`，1 个 if，2 种形态） |

> `index.js:4417` 还有一处 `path === '/api/deskpet/pet/studio' ? 'index.html' : ...` 的**三元路径比较**，是静态文件 `rel` 计算，不是路由断言。

依赖：`studio`、`readRawBody`、`readBody`、`serveStudio`（`index.js:3536`）、`spawn`、`process.platform`、`ctx.webServer.getOrigin`、`writeWinState`、`isTrustedLocalRequest`、`res.writeHead/end`。

### 4.5 chat / reply（2 条，`index.js:4437–4780`）

| 行 | 方法 | 完整路径 |
|---|---|---|
| `index.js:4437` | POST | `/api/deskpet/pet/chat` |
| `index.js:4778` | GET | `/api/deskpet/pet/reply` |

`/pet/chat` 是**全文件最长的一条**（约 340 行），自行 `Buffer.concat` 收包（不用 `readBody`）。
依赖：`companion`、`feedback`、`say`、`log`、`ENUMS`、`cfg`、`saveCfg`、`gameHub`(let)、`tasks`、`looksLikeChore`、`runHandsInBackground`、`chatSerial`/`chatChain`/`chatPersonaSeen`(let)、`syncPersonaSwitch`、`pushChat`、`chatHistory`(let)、`vault`、`activityTracker`(let)、`localBrain`、`makeStoryTeller`、`personaLine`、`pickRoute`、`buildPersonaSystem`、`loadPersona`、`askModel`、`timeConflict`/`liveWordBad`/`periodOf`、`runAction`、`handsLog`、`handsState`、`sendJson`。
`/pet/reply` 仅 `new URL(req.url, ...)` + `sendJson`，零依赖。

### 4.6 hands / task（9 条，`index.js:4822–4876` 与 `5512–5558`）

| 行 | 方法 | 完整路径 |
|---|---|---|
| `index.js:4822` | POST | `/api/deskpet/pet/task` |
| `index.js:4838` | POST | `/api/deskpet/pet/task/interrupt` |
| `index.js:4856` | POST | `/api/deskpet/pet/task/confirm` |
| `index.js:4863` | POST | `/api/deskpet/pet/task/resume` |
| `index.js:4874` | GET | `/api/deskpet/pet/task/state` |
| `index.js:5512` | GET | `/api/deskpet/pet/hands/state` |
| `index.js:5527` | GET | `/api/deskpet/pet/hands/log` |
| `index.js:5537` | POST | `/api/deskpet/pet/hands/answer` |
| `index.js:5548` | POST | `/api/deskpet/pet/hands/run` |

> **`readPostBody` 定义在 `handle()` 内部（`index.js:4791`）**，不是外层闭包：本组、vision、companion、game、movie、speech、crosstalk、hands、voice、voice/store 共 10 组都调它 → 搬迁前必须先把它提成模块函数或注入 ctx。这也是当前最大的一处「handle 局部 helper」阻塞点。

依赖：`readPostBody`、`cfg`、`tasks`、`say`、`companion`、`feedback`、`handsState`(const 可变对象)、`askQueue`、`PET_OWN_TOOLS`、`runHandsInBackground`、`readFileSync`/`join`/`stateDir`、`sendJson`。

### 4.7 whale（2 条，`index.js:4878–4913`）

| 行 | 方法 | 完整路径 |
|---|---|---|
| `index.js:4878` | POST | `/api/deskpet/pet/whale/debug` |
| `index.js:4885` | GET | `/api/deskpet/pet/whale` |

依赖：`readPostBody`、`tasks.whaleState`、`petAnchorOf`、`sendJson`，**直写 4 个外层 let**：`whaleDebug`、`whalePollN`、`whalePollAt`、`whalePos`。

### 4.8 其他 A：companion / diag / board（6 条）

| 行 | 方法 | 完整路径 |
|---|---|---|
| `index.js:4916` | GET | `/api/deskpet/pet/companion/state` |
| `index.js:4924` | GET | `/api/deskpet/pet/diag` |
| `index.js:5077` | POST | `/api/deskpet/pet/companion/mode` |
| `index.js:5087` | GET | `/api/deskpet/pet/companion/dm` |
| `index.js:5091` | POST | `/api/deskpet/pet/companion/observe` |
| `index.js:5104` | GET | `/api/deskpet/pet/board/state` |

依赖：`companion`、`cfg`、`ENUMS`、`saveCfg`、`readPostBody`、`resolveMcpToken`、`readVisionStore`、`mcpSvc`、`vision`、`perceiver`、`sceneResolver`、`adapters`、`outlet`、`feedback`、`vault`、`gameHub`(let)、`tasks`、`whalePollN`/`whalePollAt`/`whaleDebug`(let, 读)、`sendJson`。`/companion/mode` 写 `cfg.petCompanion`（cfg 是共享 const 对象，非 let 变量）。

### 4.9 vision（8 条，`index.js:4985–5075`）

| 行 | 方法 | 完整路径 |
|---|---|---|
| `index.js:4985` | GET | `/api/deskpet/pet/vision/state` |
| `index.js:4989` | GET | `/api/deskpet/pet/read/state` |
| `index.js:4997` | POST | `/api/deskpet/pet/read/text` |
| `index.js:5010` | GET | `/api/deskpet/pet/perceive/state` |
| `index.js:5014` | POST | `/api/deskpet/pet/hud/read` |
| `index.js:5024` | POST | `/api/deskpet/pet/perceive/tick` |
| `index.js:5030` | POST | `/api/deskpet/pet/vision/config` |
| `index.js:5050` | POST | `/api/deskpet/pet/vision/look` |

依赖：`vision`、`readVisionStore`/`writeVisionStore`、`textReader`、`hudRead`、`perceiver`、`companion`、`say`、`cfg`、`readPostBody`、`sendJson`。**零外层 let 写入**。

### 4.10 game（30 条，`index.js:5114–5303`）

| 行 | 方法 | 完整路径 |
|---|---|---|
| `index.js:5114` | GET | `/api/deskpet/pet/game/state` |
| `index.js:5117` | GET | `/api/deskpet/pet/game/subjects` |
| `index.js:5120` | GET | `/api/deskpet/pet/game/profile` |
| `index.js:5128` | POST | `/api/deskpet/pet/game/identify` |
| `index.js:5135` | POST | `/api/deskpet/pet/game/confirm` |
| `index.js:5141` | POST | `/api/deskpet/pet/game/select` |
| `index.js:5147` | POST | `/api/deskpet/pet/game/create` |
| `index.js:5153` | POST | `/api/deskpet/pet/game/prepare` |
| `index.js:5159` | POST | `/api/deskpet/pet/game/bridge/stop` |
| `index.js:5164` | POST | `/api/deskpet/pet/game/live` |
| `index.js:5170` | POST | `/api/deskpet/pet/game/look` |
| `index.js:5176` | POST | `/api/deskpet/pet/game/ask` |
| `index.js:5182` | POST | `/api/deskpet/pet/game/search` |
| `index.js:5188` | POST | `/api/deskpet/pet/game/fetch` |
| `index.js:5194` | POST | `/api/deskpet/pet/game/progress` |
| `index.js:5200` | POST | `/api/deskpet/pet/game/remember` |
| `index.js:5206` | POST | `/api/deskpet/pet/game/autosearch` |
| `index.js:5212` | POST | `/api/deskpet/pet/game/preset/preview` |
| `index.js:5218` | POST | `/api/deskpet/pet/game/preset/import` |
| `index.js:5224` | POST | `/api/deskpet/pet/game/correct` |
| `index.js:5232` | POST | `/api/deskpet/pet/game/fact/update` |
| `index.js:5239` | POST | `/api/deskpet/pet/game/fact/delete` |
| `index.js:5246` | GET | `/api/deskpet/pet/game/export` |
| `index.js:5254` | POST | `/api/deskpet/pet/game/backup` |
| `index.js:5261` | POST | `/api/deskpet/pet/game/delete` |
| `index.js:5267` | POST | `/api/deskpet/pet/game/guide/helpful` |
| `index.js:5277` | POST | `/api/deskpet/pet/game/guide/mode` |
| `index.js:5287` | POST | `/api/deskpet/pet/game/chatter` |
| `index.js:5293` | POST | `/api/deskpet/pet/game/bubble` |
| `index.js:5299` | POST | `/api/deskpet/pet/game/broadcast` |

依赖高度同构：`readPostBody` + `gameHub`(**let**，`index.js:2484`，后置赋值) + `sendJson` + `new URL`；仅 `5277` 额外调 `writeWinStateSafe`。**30 条形状完全一致**，是搬迁收益最高的一组（只需 `getGameHub()` 一个 getter）。

### 4.11 movie（23 条，`index.js:5310–5438`）

| 行 | 方法 | 完整路径 |
|---|---|---|
| `index.js:5310` | GET | `/api/deskpet/pet/movie/state` |
| `index.js:5313` | POST | `/api/deskpet/pet/movie/identify` |
| `index.js:5319` | POST | `/api/deskpet/pet/movie/confirm` |
| `index.js:5325` | POST | `/api/deskpet/pet/movie/create` |
| `index.js:5331` | POST | `/api/deskpet/pet/movie/select` |
| `index.js:5337` | POST | `/api/deskpet/pet/movie/delete` |
| `index.js:5343` | POST | `/api/deskpet/pet/movie/file` |
| `index.js:5349` | POST | `/api/deskpet/pet/movie/index/start` |
| `index.js:5355` | POST | `/api/deskpet/pet/movie/index/cancel` |
| `index.js:5358` | POST | `/api/deskpet/pet/movie/index/label` |
| `index.js:5364` | POST | `/api/deskpet/pet/movie/sheet` |
| `index.js:5370` | POST | `/api/deskpet/pet/movie/sheet/cancel` |
| `index.js:5373` | POST | `/api/deskpet/pet/movie/browse` |
| `index.js:5379` | POST | `/api/deskpet/pet/movie/search` |
| `index.js:5385` | POST | `/api/deskpet/pet/movie/inspect` |
| `index.js:5391` | POST | `/api/deskpet/pet/movie/anchor` |
| `index.js:5397` | POST | `/api/deskpet/pet/movie/look` |
| `index.js:5403` | POST | `/api/deskpet/pet/movie/organize` |
| `index.js:5409` | POST | `/api/deskpet/pet/movie/plan` |
| `index.js:5415` | POST | `/api/deskpet/pet/movie/taste` |
| `index.js:5421` | POST | `/api/deskpet/pet/movie/taste/apply` |
| `index.js:5427` | POST | `/api/deskpet/pet/movie/setting` |
| `index.js:5434` | POST | `/api/deskpet/pet/movie/bridge/probe` |

依赖：`readPostBody` + `movieHub`(**let**，`index.js:2486`) + `sendJson`；另有入口跨源闸 `index.js:3619` 专罩 `/pet/movie/` 前缀（搬迁时该闸必须留在 `handle()` 里或随组一起注入）。

### 4.12 其他 B：speech（4 条，`5440–5469`）

| 行 | 方法 | 完整路径 |
|---|---|---|
| `index.js:5440` | GET | `/api/deskpet/pet/speech/next` |
| `index.js:5444` | POST | `/api/deskpet/pet/speech/ack` |
| `index.js:5463` | GET | `/api/deskpet/pet/speech/dm` |
| `index.js:5467` | GET | `/api/deskpet/pet/speech/state` |

依赖：`speechOf`/`speech`/`speechPartner`、`crosstalkGate`、`crosstalkActive`、`keeperTick`、`readPostBody`、`sendJson`；`5444` **直写 `crosstalkAcked` 与 `crosstalkUntil` 两个 let**。

### 4.13 其他 C：crosstalk（4 条，`5471–5510`）

| 行 | 方法 | 完整路径 |
|---|---|---|
| `index.js:5471` | GET | `/api/deskpet/pet/crosstalk/state` |
| `index.js:5474` | POST | `/api/deskpet/pet/crosstalk/config` |
| `index.js:5480` | POST | `/api/deskpet/pet/crosstalk/perform` |
| `index.js:5496` | POST | `/api/deskpet/pet/crosstalk/stop` |

依赖：`crosstalk`、`cast`、`clearKindBoth`、`keeperTick`、`readPostBody`、`sendJson`；`5480`/`5496` **直写 `crosstalkAcked`、`crosstalkUntil`**。

### 4.14 tts / voice（5 条，`index.js:5560–5753`）

| 行 | 方法 | 完整路径 |
|---|---|---|
| `index.js:5560` | POST | `/api/deskpet/pet/voice` |
| `index.js:5621` | GET | `/api/deskpet/pet/voice/store` |
| `index.js:5626` | GET | `/api/deskpet/pet/voice/models` |
| `index.js:5661` | POST | `/api/deskpet/pet/voice/store` |
| `index.js:5674` | GET | `/api/deskpet/pet/tts` |

依赖：`readPostBody`、`stateDir`/`pluginDir`/`stateDir`、`mkdirSync`/`writeFileSync`/`unlinkSync`/`existsSync`/`readFileSync`、`spawn`、`process.env`、`cfg`、`companion`、`log`、`publicVoiceStore`/`readVoiceStore`/`writeVoiceStore`、`CN_VOICES`、`fetch`/`AbortController`、`saveCfg`、`cleanForSpeech`/`MAX_TEXT`/`DEFAULT_VOICE`/`VOICE_PROVIDERS`/`safeVoiceId`、`ttsCache`/`ttsStats`/`ttsPython`/`ttsEnqueue`/`synthesize`/`ttsDir`/`looksLikeMp3`、`res.writeHead/end`。
`/pet/tts` 改的是 `ttsStats`（const 对象，非 let 变量）的字段；`5661` 改 `cfg.petVoiceName`。

---

## 5. 直接读写 `handle()` 外层 `let` 变量的路由（搬迁要 setter/getter）

外层 `let` 声明位置（`index.js`）：`stateDirError:346`、`lastSayAt:363`、`lastWriteError:433`、`cfgWriteError:584`、`injectSeq:776`、`crosstalkUntil:1108`、`stateWriteError:1149`、`mood:1151`、`activityTracker:1153`、`speechEngine:1155`、`lastSpeech:1156`、`judgeEngine:1157`、`judgeBusy:1158`、`lastThoughtAt:1492`、`thoughtState:1496`、`ttsLaneIdx:1622`、`pyProbe:1625`、`chatHistory:1668`、`chatPersonaSeen:1694`、`chatChain:1714`、`whalePollN:1888`、`whalePollAt:1889`、`whaleDebug:1893`、`whalePos:1897`、`crosstalkAcked:1994`、`gameHub:2484`、`movieHub:2486`、`observeFailUntil:3199`、`lastSaidAt:3364`。

| 路由（`index.js` 行） | 变量 | 读/写 | 需要的桥 |
|---|---|---|---|
| `3637` GET `/state` | `stateDirError`, `cfgWriteError`, `stateWriteError` | 读 (`3611` 附近) | 3 个 getter |
| `3637` GET `/state` | `mood`, `activityTracker`, `speechEngine`, `judgeEngine`, `lastSpeech` | 读（`speech_state` / `speech_preview` / `judge_state` / `mood`） | 5 个 getter |
| `3637` GET `/state` | `observeFailUntil`, `chatHistory`, `lastSaidAt`, `thoughtState`, `lastThoughtAt` | 读（`mind` 块） | 5 个 getter |
| `3789` POST `/pet/cmd` | `cfgWriteError` | 读 | getter |
| `3829` POST `/say` | `lastSayAt`（经 `say()` 内部赋值） | 间接写 | 传 `say` 函数即可 |
| `3873` POST `/pet/live/inject` | `injectSeq` | **写**（`injectSeq -= 1`） | setter / 计数对象 |
| `3873`/`3914` live | `injectBuf`、`pendingReplyEvents` | **改内容**（const 数组） | 传同一数组引用 |
| `4109` POST `/pet/persona/custom` | `lastWriteError` | 读 | getter |
| `4302` POST `/pet/voice/preview/stop` | `crosstalkUntil` | **写**（置 0） | setter |
| `4437` POST `/pet/chat` | `chatHistory`, `chatChain`, `chatPersonaSeen`（经 `pushChat`/`chatSerial`/`syncPersonaSwitch`）、`activityTracker`、`gameHub`、`handsState` | 读 + 间接写 | 传那几个 const 闭包函数 + getter；**最难搬** |
| `4878` POST `/pet/whale/debug` | `whaleDebug` | **写** | setter |
| `4885` GET `/pet/whale` | `whalePollN`, `whalePollAt`, `whaleDebug`, `whalePos` | **写 4 个** | 4 个 setter |
| `4924` GET `/pet/diag` | `whalePollN`, `whalePollAt`, `whaleDebug`, `gameHub` | 读 | 3 getter + `getGameHub` |
| `5077` POST `/pet/companion/mode` | `cfg.petCompanion` | 写（cfg 是 const 对象属性，**不是 let**） | 传 cfg 引用即可 |
| `5114–5299` game 全组 | `gameHub` | 读 | `getGameHub()` getter（照 `getJudgeEngine` 范例） |
| `5310–5434` movie 全组 | `movieHub` | 读 | `getMovieHub()` getter |
| `5444` POST `/pet/speech/ack` | `crosstalkAcked`, `crosstalkUntil` | **写** | 2 个 setter |
| `5480` POST `/pet/crosstalk/perform` | `crosstalkAcked`, `crosstalkUntil` | **写** | 2 个 setter |
| `5496` POST `/pet/crosstalk/stop` | `crosstalkUntil`, `crosstalkAcked` | **写** | 2 个 setter |
| `5512` GET `/pet/hands/state` | `handsState`（const 可变对象） | 读 | 传对象引用 |
| `5661` POST `/pet/voice/store` | `cfg.petVoiceName` | 写（cfg 属性） | 传 cfg 引用 |
| `5674` GET `/pet/tts` | `ttsStats`（const 可变对象）、间接 `ttsLaneIdx`/`pyProbe`（经 `ttsEnqueue`/`ttsPython`） | 写字段 / 间接 | 传 `ttsStats` 引用 + 两个函数 |

**已有范例**（照抄即可，不必新发明）：
- setter：`index.js:3550-3551` `setThoughtState` / `setLastThoughtAt` → `lib/pet-routes.mjs:192-193`
- getter：`index.js:3556-3558` `getActivityTracker` / `getWindowWatchState` / `getJudgeEngine` → `lib/pet-routes.mjs:215`

---

## 6. `handle()` 内部定义的局部 helper（搬迁阻塞点）

| 定义行 | 名称 | 被哪些组用 |
|---|---|---|
| `index.js:4068` | `const skinPayload = () => {...}` | skin 全组（13 条） |
| `index.js:4320` | `const castPayload = () => {...}` | cast 2 条 |
| `index.js:4791` | `const readPostBody = async (req, max = 8192) => {...}` | task / whale / vision / companion / game / movie / speech / crosstalk / hands / voice / voice-store（约 60 条） |

> 这三个**定义在 `handle()` 函数体里**，不是外层闭包，`createXxxRoutes(ctx)` 拿不到。
> 搬迁前必须先提成 `lib/` 里的导出函数（或作为 ctx 成员注入）。
> 另 `/pet/live/inject`(`:3873`) 与 `/pet/chat`(`:4437`) 各自**就地**实现了 `Buffer.concat` 收包，
> 两处注释都明确说明「不能直接复用 `readPostBody`，因为它在行号更靠后」。

**外层（可直接注入 ctx）的 helper**：`sendJson`、`readBody`(`:3474`)、`readRawBody`(`:3485`)、`serveAsset`(`:3500`)、`serveStudio`(`:3536`)、`isTrustedLocalRequest`(`:3578`)、`writeWinState`、`keeperTick`、`writeWinStateSafe`、`keepTickSafe`、`say`、`applyPetCommand`、`saveCfg`、`cfg`、`stateDir`、`pluginDir`、`log`、`ctx`。

---

## 7. 搬迁可行性评估

判定口径：
- **可安全搬走** = 不写外层 `let` 变量（读允许，照既有 getter 范例），不改 `handle()` 局部 helper 的语义（只需提成模块/注入），组内形状同构、可用一个 `createXxxRoutes(ctx)` 装下。
- **需 setter / 重构** = 至少写 1 个外层 `let`，或依赖 `chat` 那种 340 行的深度耦合处理器，或依赖共享可变对象语义需要额外验证。

| 档 | 分组（条数） | 合计 | 前置条件 |
|---|---|---:|---|
| **A 首批：形状最整齐、收益最大** | game 30、movie 23、vision 8、companion 4、board 1 | **66** | 提取 `readPostBody`；`getGameHub()` / `getMovieHub()` 两个 getter；movie 入口跨源闸(`:3619`)留在 handle |
| **B 第二批：结构清晰但要先抽局部 helper** | skin 13、studio 6、cast 2、persona/custom 2、asset 1、voice/profiles 3、task 5、hands 4、diag 1、/pet/reply 1 | **38** | 抽出 `skinPayload` / `castPayload`；`crosstalkActive`、`voices`、`skins` 等作为 ctx；`diag` 需 3 个只读 getter |
| **C 需 setter / 深度重构** | config/state 8、live/danmaku 2、whale 2、speech 4、crosstalk 4、/pet/chat 1、tts/voice 5、voice/preview/stop 1 | **27** | `crosstalkUntil`/`crosstalkAcked`/`injectSeq`/`whale*` 共 8 个 setter；`/state` 13 个 getter；`/pet/chat` 需整体设计 |

校验：66 + 38 + 27 = **131** ✓（A+B = **104 条可安全搬走**，占 handle 内 79.4%）。

**已搬走**：15 条（memory 8 / diary+thoughts 5 / activity+judge 2），占全插件 146 条的 10.3%。

### 推荐搬迁顺序（一次只搬一组，搬完全量 selfcheck —— 与 `lib/pet-routes.mjs:10-11` 的既定原则一致）

1. **前置（不搬路由，只打地基）**：把 `readPostBody`(`index.js:4791`) 提成 `lib/pet-routes.mjs` 的导出工具；补 `getGameHub` / `getMovieHub` 两个 getter。这步不改任何路由行为。
2. **game 30** → 形状 100% 同构（`readPostBody` + `gameHub.*` + `sendJson`），一处 `writeWinStateSafe`，回归面最小、收益最大。
3. **movie 23** → 与 game 同构；注意 `index.js:3619` 的 `/pet/movie/` 跨源闸必须留在 `handle()` 入口（或作为组前置钩子）。
4. **vision 8 + companion 4 + board 1 = 13** → 纯模块方法 + `say`/`readPostBody`，零 let 写入。
5. **asset 1 + voice/profiles 3 + studio 6 + cast 2 + persona/custom 2 = 14** → 先抽 `skinPayload`/`castPayload` 为导出函数，`crosstalkActive` 作为 ctx 函数传入。
6. **task 5 + hands 4 + diag 1 + /pet/reply 1 = 11** → diag 只需只读 getter。
7. **C 档最后**：按 `whale`(4 setter) → `speech`/`crosstalk`/`voice/preview/stop`(2 setter) → `live`(1 setter + 2 个共享数组) → `config/state`(13 getter) → `tts/voice`(共享 `ttsStats`) → 最后 `/pet/chat`（340 行、依赖最多，建议单独设计而非硬塞进路由表）。

---

## 8. 附：路由断言形式清单（供复核）

- `path === '...'`：128 条（全部为 `index.js` 内 `if (req.method === 'GET'|'POST' && path === '...')`）
- `path.startsWith('...')` 作为路由：`index.js:4061`（asset）、`index.js:4124`（skin/asset）、`index.js:4416`（studio 静态页，与精确路径同一 if）
- `path.startsWith` 但**是守卫非路由**：`index.js:3619`（movie 跨源）、`index.js:3626`（全 POST 跨源）
- `const m = path.match(...)`：**0 条**（`grep` 全仓库无 `path.match`；`lib/*.mjs` 的 `const m = ....match(...)` 均为文本/URL 解析）
- 其他路径比较：`index.js:4417` 三元 `path === '/api/deskpet/pet/studio' ? ...`（静态文件 rel 计算，非路由）
- 分组前缀闸（在 `lib/pet-routes.mjs` 里，非路由）：`:27` memory、`:135` diary/thoughts
