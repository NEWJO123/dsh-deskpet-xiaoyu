# 游戏陪伴 V3 方案（设计稿，待主人点头再动手）

> 日期：2026-11-16　作者：小鱼（Lead）　状态：**只设计，未改代码**
> 背景：主人在 0.8.1 实机玩《饥荒》报了 5 条问题。本方案逐条根因 → 改法 → 验收证据。

---

## 0. 一句话总结

五条问题里，**三条是明确的代码 bug（不是设计如此）**，一条是链路串行累加，
一条是架构缺一层「本地快反应」。全部不吃抓屏（主人判断正确：抓屏 75ms 不是瓶颈，
DXcam 从方案里去掉）。

| # | 问题 | 性质 | 改动量 |
|---|---|---|---|
| 1 | 预设弹幕不该常驻，只该登录出现 | bug（常驻罐头池没关） | 小 |
| 2 | 游戏语音像哑巴 + 每句都加「注意」 | bug（两个独立 bug） | 小 |
| 3 | 弹幕语音跟游戏差 15 秒 | 架构（缺快层，串行累加） | 中 |
| 4 | 自动攻略跟没有一样 + 意图判断 + 【联网搜索】 | bug（白名单+实体双重堵死） | 中 |
| 5 | 调研（已做，见附录） | — | — |

---

## 1. 预设弹幕只在登录/启动出现

### 现状（证据）
- `tools/pet-page/danmaku.html:700-712` `tick()` 循环：只要 `!presetOff`（默认开）就
  **一直** `spawn()` 撒预设台词 —— 这是常驻罐头话。
- `danmaku.html:334` `spawn()` 的文本来自 `LINES[persona]` / `SERVER_LINES[persona]`，
  即写死的人格台词池，与当前画面无关。
- 现有已有「启动演出」`launchBurst`（`lib/pet-game-launch.mjs`，`durationMs` 10.5s/5.6s），
  页面用 `launchBurstActive` 判定（`danmaku.html:148`），演完自动 `false`（`:647`）。

### 改法
1. **预设池只在「一次会话的亮相」里撒**：绑定 `launchBurstActive` 这一段时间。
   - 页面 `tick()` 里撒预设的条件，从 `!presetOff && presetKnown` 改成
     `!presetOff && presetKnown && launchBurstActive`（即只在演出期间撒）。
   - 演出结束后 `tick()` **不再补预设**，只 drain 观众评论 / 她说的话 / 模型弹幕。
2. 但不要退化成「登录没台词很冷清」：`launchBurst` 本身就是登录演出，
   把它当成「登录时刻的预设弹幕」完全够用。
3. 保留 `presetOff` 开关语义（关掉就彻底不撒，包括登录），不破坏旧配置。

### 验收
- 游戏内连续观察 60s：`spawn()` 不带 `opt.text` 的调用（=预设池）在
  `launchBurstActive=false` 之后**必须为 0**。
- 登录/游戏启动那一刻：预设演出照常出现（`burstId` 变了就演一次）。
- 自检加断言：读 `danmaku.html` 源码，`spawn()`（无 opt.text）的调用点必须
  全部被 `launchBurstActive` 包住。

---

## 2a. 游戏语音像哑巴

### 现状（证据）
`lib/pet-game.mjs:1185`
```js
const useSpeech = important && settings.gameBroadcast !== false && typeof deps.queueSpeech === 'function'
```
只有 `important` 才走语音。而 `important`（`:1098`）要求
`importance>=0.7 || highRisk || highEvent || intensity>=0.85`。
**平静画面 intensity 0.1~0.3、importance 0.2~0.4 ⇒ 永远 false ⇒ 一句语音都不出。**

### 改法
把「说语音」和「说重要信息」解耦，引入**语音节奏**（不是每句都念，也不是只有危险才念）：
1. 新增 `gameVoice` 配置（默认 **on**，因为主人明确说“要说话”）。
2. 语音候选 = 每帧的 say_lines（第一句为主），但走一个**限速器**：
   - 最短间隔 `VOICE_MIN_GAP_MS`（建议 2500ms，避免刷屏式念台词）；
   - 正在播时跳过（沿用现有 `speechBusy` 串行）；
   - `important` 的句子**插队**（立刻念，不能被限速憋住）。
3. 平静时也念 1 句陪伴话（本来就是 say_lines 里有的），危险时念提醒。
4. 与 `gameBroadcast`（重要播报）关系：
   - `gameBroadcast` 管“重要信息一定要念”
   - `gameVoice` 管“平时也陪你说两句”
   - 两个都关 = 完全静音（保留主人选择）

### 验收
- 平静画面观察 60s：语音队列 `dispatched` ≥ 4（约每 10~15 秒一句），不再是 0。
- 危险画面：important 句立刻念，不等限速。
- 自检断言：`useSpeech` 拆成 `wantVoice(important)`，普通句也返回 true（受限速）。

---

## 2b. 每句都加「注意」

### 现状（证据）
`lib/pet-game.mjs:1219-1221`
```js
if (i === 0 && (highRisk || ['boss','danger','fail'].includes(event))) {
  segments.push({ role: 'system', text: '注意' })   // 每帧第一条硬塞「注意」
}
```
只要危险/事件画面，**每帧第一条语音都强制加「注意」**。

### 改法
1. **删掉这个无条件前缀**。语气靠人格和句子本身表达（“小心！血少了”已经够紧张）。
2. 如果想保留“提醒感”，改成**稀有触发**：
   - 同一局里「注意」最多每 `ATTENTION_COOLDOWN`（建议 60s）出现一次；
   - 或只在 `danger.level==='high'` 且上一句不是提醒时才加。
3. 默认建议：**直接去掉**（主人明确嫌它烦）。留一个 `attentionPrefix` 开关（默认 off）。

### 验收
- 连续 20 帧危险画面：语音里「注意」出现次数 ≤ 1（或 0，按开关）。
- 自检断言：拼 segments 的函数里，不再有“无条件 i===0 塞 system 注意”的分支。

---

## 3. 15 秒延迟：加一层「本地快反应」

### 现状（证据 + 实测）
串行链路：`每 4 秒看一次 → 模型 3~15 秒 → 语音队列一条条播`。
实测模型慢的时候 `ms=15794 / frameAgeMs=16445`，为了不丢整拍我把 `staleAfterMs`
放到了 20 秒（`pet-game.mjs` `GAME_STALE_AFTER_MS=20000`）——
**代价就是允许播 20 秒前的画面**，这正是主人感觉的 15 秒时差。

### 调研依据（附录 A）
`shaw-s-yu/realtime-game-vision` 明确：一个大 VLM 每帧 300~800ms，**不适合实时**；
正解是「本地快层（差分/OCR/跟踪，毫秒级）做实时感知，VLM 后台补语义」。

### 改法（关键：快层先说、慢层后补、过时结论不播）
1. **快层先给一句**（已有 `pet-game-fast.mjs` 的事件：scene_change/motion_burst/flash/
   hud_drop/menu）。事件触发时**立即**用本地短句（人格 `game.cheer`）补一句语音，
   meta 标 `local:true`。时延 = 抓屏 + 差分 ≈ 100ms 级。
2. **慢层结果回来时先验鲜**：`frameAgeMs` 超过 `STALE_SPEAK_MS`（建议 8000ms）
   的结论**不播语音**（弹幕可以补，语音不行——和 0.8.1 语音超龄闸同口径）。
   这样“你死了”这种结论不会在复活后才念出来。
3. **`staleAfterMs` 回到 8 秒**（和上面一致），不再纵容 20 秒旧闻。
4. 慢层仍然有用：它的深度描述进弹幕（弹幕能容忍旧一点点），语音只让快层和
   “新鲜”的慢层结果进。
5. 播放节奏保持 0.8s/条（0.8.1 已调），不回到 1.2s。

### 验收
- 打怪/被围 10 秒内，语音里出现**本地即时反应**（“小心/后退/加油”）≥ 2 次，
  且这些句子的 `at` 距画面 `frameAgeMs ≤ 2000`。
- 死亡画面出现后 8 秒内，**没有**“你死了/血少了”这类语音（因为画面已变，
  旧结论被鲜度闸拦掉）。
- 端到端：从画面变化到第一句语音 ≤ 3 秒（快层路径）。
- 自检断言：`speakGameComment` 里语音投递前检查 `frameAgeMs <= STALE_SPEAK_MS`。

---

## 4. 自动攻略：意图驱动 + 实体兜底 + 【联网搜索】

### 现状（铁证）
`guide.on=true` 但 `lastAt=0、last=null`——**启动至今一次都没成功过**。
两个堵点：

**堵点 A（白名单）** `pet-game.mjs:1851-1853`
```js
const GUIDE_INTENTS = new Set(['stuck','idle','explore','build','collect'])
if (guideAction && guideAction !== 'unknown' && !GUIDE_INTENTS.has(guideAction))
  return { ok:false, skipped:'intent-'+guideAction }   // menu/combat/travel/defend 全跳过
```
实测画面意图恒为 `menu`（死亡结算）⇒ 直接跳过。而 combat/travel/defend 也不在白名单，
等于**大部分时间它都在自动跳过自己**。

**堵点 B（实体）** `pet-game.mjs:1893-1897`
```js
if (!entity || !looksLikeEntity(entity)) return { ok:false, skipped:'no-entity' }
```
实测 `entity` 6 次全空 ⇒ 永久跳过。

**标签** `pet-game.mjs:1949,1955` 打的是 `【小鱼通过网络搜索】`（10 字），
**不是【联网搜索】**。

### 改法（意图决定“搜什么/要不要搜”，不是当否决权）
1. **意图 → 攻略策略映射**（替换白名单）：
   | 意图 | 动作 |
   |---|---|
   | `combat` | **不搜攻略**，改播“怎么打/怪弱点”短提示（可查 boss/怪名弱点一次） |
   | `stuck` | 搜「怎么办 / 怎么过」（最高优先） |
   | `idle` | 轻量搜或跳过（看画面实体） |
   | `explore`/`travel` | 搜「去哪 / 路线 / 这个区域」 |
   | `build`/`craft` | 搜「怎么造 / 材料」 |
   | `collect`/`loot` | 搜「这东西有什么用」 |
   | `menu` | 不搜；但**只在真的没有实体且没有画面可搜时要跳过**，不是一律跳过 |
   | `unknown` | 保留旧“有实体才搜”行为 |
2. **实体兜底（不因抽不出名词就放弃）**：三级 query 回退
   - 一级：`entity`（现在这条）
   - 二级：`游戏名 + 关键细节`（details 里最像名词的两三个词）
   - 三级：`游戏名 + 意图中文标签 + summary 去掉时间词`
   —— 只有在三级都“空到没有任何可搜内容”（详情/摘要都空）时才 `skip`。
3. **标签统一为【联网搜索】**：`sourceLabel`/`badge` 两处改成 `联网搜索`，
   正文只显示干净文本（TTS 不读标签，已有机制）。
4. **去重键**沿用（同画面 3 分钟不重复搜），但键里加入意图，避免 combat→idle 被误判同画面。

### 验收
- 游戏内 3 分钟：`guide.last` 非空至少 1 次，且 `last.source==='web'|'wiki'`。
- 弹幕里出现带 **【联网搜索】** 标签的攻略句。
- combat 场景：不产生“wiki 攻略”长文，只产生短战术提示。
- 自检断言：
  - `GUIDE_INTENTS` 白名单删除，改成意图→策略函数；
  - 三级 query 回退有单测；
  - `sourceLabel` 文案 === `联网搜索`。

---

## 5. 改动清单（按文件）

| 文件 | 改什么 | 对应 |
|---|---|---|
| `tools/pet-page/danmaku.html` | `tick()` 预设只在 `launchBurstActive`；删常驻补预设 | ① |
| `lib/pet-game.mjs` | 拆 `useSpeech`→`wantVoice`+限速器；删「注意」前缀 | ②a ②b |
| `lib/pet-game.mjs` | 快层事件→即时语音；慢层鲜度闸 8s；`staleAfterMs`=8s | ③ |
| `lib/pet-game.mjs` | 意图→策略映射替换白名单；三级 query 回退；标签改【联网搜索】 | ④ |
| `lib/pet-vision.mjs` | 确认 `player_intent`/`entity` 字段稳定（必要时补 prompt 强调） | ③④ |
| `index.js` | 新增 `gameVoice` 配置；`applyAddress` 不变 | ②a |
| 测试 | `pet-game-v2-test` / `pet-game-density-test` / 新增攻略策略测试 | 全部 |
| `CHANGELOG.md` / `package.json` | 0.8.2 | — |

---

## 附录 A：调研结论（GitHub，via API + jsdelivr CDN）

> `web_search` 不可用（走 DeepSeek chat endpoint，API key 失效），改用 GitHub API + CDN 直读。

| 仓库 | 星 | 关键结论 |
|---|---|---|
| [ra1nty/DXcam](https://github.com/ra1nty/DXcam) | 802 | Desktop Duplication，1080p 240fps，~8ms/帧。**本方案不采用**（主人判断抓屏不是瓶颈） |
| [shaw-s-yu/realtime-game-vision](https://github.com/shaw-s-yu/realtime-game-vision) | — | **核心依据**：大 VLM 300~800ms 不适合实时；模块化流水线 <100ms；VLM 每 3 帧跑、后台线程、OCR 只跑变化区域 |
| [BjornBrorsson/GameCLI-Agent](https://github.com/BjornBrorsson/GameCLI-Agent) | 7 | OCR 阶段检测（战斗/地图/商店/事件）驱动决策，而不是靠抽完美实体名词；分层记忆 |

**三仓库共识**：
1. 别每帧等大模型；本地快层做实时，VLM 后台补语义。
2. 决策按「意图/阶段」，不是靠抽一个实体名词。
3. 处理不过来就丢旧帧，永远处理最新帧。

---

## 附录 B：优先级与顺序

1. **P0（立即可感知，改动小）**：②a ②b ①
2. **P0**：④（自动攻略——主人第三次强调了）
3. **P1**：③（延迟，需快层接入，改动中）
4. **不做**：DXcam（主人已否决）

---

## 主人已拍板（2026-11-16）

1. **语音节奏 = A（10~15 秒一句，安静陪伴）**
2. **「注意」不删，收敛**：只留给「特别特别重要」的少数场景，其余靠人格语气表达
3. **combat 按人格分开，不统一处理** —— 见下方新增「§6 分人格战斗策略」

---

## 6. 分人格战斗策略（主人口头要求："每种人格的小鱼会怎样做"）

### 现状
- 5 个人格已各有 `game.cheerStyle`（gentle/hype/sarcastic/commanding/steady）和
  `game.cheer` / `game.combat` 各 4 句（`personas/*.json`）。
- **但**：现在 `localCheerLine` 只在**快层补位**时用（`pet-game.mjs:558`、
  `speakLocalReaction:1317`），**且顺序并不真正按人格“行为策略”，只是换台词风格**。
  combat 的主链路（`speakGameComment`）走的是模型，模型 prompt 里只塞了人格卡，
  **没有“这个人格遇到战斗该做什么”的行为差异**。

### 设计：把「风格」升级成「行为策略」

每个人格在 combat 下不只是措辞不同，**行为也不同**：说什么、说不说、说不说战术。
用一张 `COMBAT_POLICY_BY_STYLE` 表驱动：

| cheerStyle | 人格 | 战斗时行为 | 语音节奏 | 「注意」级别 | 攻略 |
|---|---|---|---|---|---|
| `gentle` | INFP 治愈小鱼 | **先护人、不指挥**，说担心/陪伴（"我在这儿看着呢"），**不给战术**（她怕给错） | 慢，只在真的危险时轻声提醒 | 仅死亡/暴毙 | 不搜（她怕误导），只安抚 |
| `hype` | ESFP 元气小鱼 | **全力起哄打气**，短促高频（"冲鸭！""砍它！"），**不管战术对错**先造气氛 | 快，可以连着喊 | 几乎不用（用感叹号代替） | 不搜（她不看攻略，只加油） |
| `sarcastic` | ENTP 毒舌本鱼 | **先损一句再给真的战术**（"就这走位…算了左边躲"），损完必须干活（真给方向） | 中，损完即走 | 不用（损本身就是提醒） | **搜**：她嘴上嫌弃心里想知道怎么打，卡关时查一次 |
| `commanding` | ESTJ 法官小鱼 | **短促指挥**（"攻击。""撤到掩体。"），**先报危险再给动作**，最像教练 | 中，命令式短句 | 用得最多的一个（她本来就讲秩序） | **搜**：按意图查战术（combat 查“这怪怎么打”） |
| `steady` | ISTJ 维修工小鱼 | **按流程提示步骤**（"先清小怪，再打大的""攻击间隔注意"），像新手引导 | 中，一条一条 | 适度（"注意"是她的口头禅，但收敛到重要时） | **搜**：查配方/机制（她最像会翻手册的） |

**自定义人格**：走兜底——按 `speech.tone` 映射到上面最近的一档
（`energetic→hype`、`sharp→sarcastic`、`dry→steady`、`gentle→gentle`，无则 `gentle`）；
配置文件如果显式写了 `game.cheerStyle` 就用它。

### 具体落地（不靠模型也能体现差异）
1. 新增 `combatPolicyOf(persona)` → 返回 `{ speakMode, tactic, attention, searchGuide }`。
2. **语音**：combat 帧不只念模型台词，**先念一句本人格的 localCheer('combat')**
   （已有 4 句/人格，够轮换），再按 `speakMode` 决定要不要补模型的深度句：
   - `gentle`/`hype`：localCheer 就够，模型句只进弹幕不念（她们不靠战术）
   - `sarcastic`/`commanding`/`steady`：localCheer + 模型战术句都念（限速内）
3. **攻略**：`searchGuide` 决定 combat 时搜不搜（见 §4 意图映射的 combat 行，
   改成读这个人格的 policy，而不是一律“不搜”）。
4. **「注意」前缀**：`attention: 'rare' | 'never' | 'normal'` 控制——
   - ESTJ `normal`：重要时加，普通不加
   - ISTJ `normal`：同上（"注意"是她口头禅，但只重要时用）
   - 其他 `rare`：只有“特别特别重要”（死亡/Boss 现身/血条见底）才加
   - ESFP `never`：用感叹号代替
5. **模型 prompt**：`gamePersonaBrief` 把 policy 的一句话也塞进去
   （"你现在战斗时：先护人不指挥"），让模型台词**也**贴人格。

### 验收
- 同一段 combat 录像，切 5 个人格，语音/弹幕风格 + 是否给战术 + 是否搜攻略
  都不同（人工 + 断言：policy 表 5 档齐全）。
- ESFP combat 语音 ≥ 3 句/30s（热闹）；INFP combat 语音 ≤ 2 句/30s（安静护人）。
- ESTJ/ISTJ 卡关时能搜出攻略并带【联网搜索】；INFP/ESFP 不搜。

