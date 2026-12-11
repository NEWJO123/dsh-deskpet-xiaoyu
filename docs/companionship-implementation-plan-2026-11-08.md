# 桌宠「强烈被爱感」具体改造方案

日期：2026-11-08  
目标：把「她」从**会回话的桌宠**改成一个贯穿所有功能的、稳定的关系存在。

> 一句话：不是给每个功能加甜话，而是让每个功能都共享同一颗心、同一段记忆、同一个说话的人。

---

## 1. 改造后的用户体验

### 1.1 用户应该感到的六件事

| 感受 | 用户会说的话 | 系统必须做到 |
|---|---|---|
| 被看见 | 「她怎么知道我刚忙完」 | 主动消息引用真实活动/时间/状态 |
| 被记住 | 「我上周随口说的她记得」 | 对话前召回具体记忆，不是只放 160 字摘要 |
| 被优先 | 「我说话时她就不直播了」 | 聊天/用户输入优先于弹幕、游戏、直播 |
| 被照顾 | 「她不是等我命令才动」 | 有依据的关心，每天 1~3 次，不轰炸 |
| 安全感 | 「她不会让我有负担」 | 安静时段、拒绝不生气、不卖惨、不查隐私 |
| 她也在 | 「她有自己的小情绪」 | 日记/心事/情绪是持续状态，不是随机台词 |

### 1.2 非目标

- 不做更多功能入口
- 不做「亲密度等级」这种游戏化数值
- 不用「你不在我就难过」制造依赖
- 不把每句话都写成情话；**安静的陪伴也是爱**

---

## 2. 核心架构：一颗心、一个出口、一条底线

### 2.1 新增 `lib/pet-heart.mjs`

这是整个改造的核心模块，所有功能共用。

```js
createHeart({ stateDir, vault, log, now })

heart.state()                         // 关系状态
heart.contextFor({ feature, text, live }) // 返回给 prompt 的关系上下文对象
heart.shouldSpeak({ kind, urgency })  // 主动说话闸门
heart.observe(event)                  // 记录一次事件
heart.recordCare({ kind, text })      // 记录一次「关心/被照顾」
heart.noteChat({ role, text })        // 记录聊天
heart.briefForPanel()                 // 给面板的「她的心」
```

#### `heart.json` 数据

```json
{
  "schema": "deskpet-heart/v1",
  "firstMetAt": 1794140000000,
  "lastSeenAt": 1794140000000,
  "lastChatAt": 0,
  "daysKnown": 1,
  "careNotes": [
    { "id": "care-1", "text": "主人说今天头疼", "kind": "care", "at": 0, "usedAt": 0 }
  ],
  "moments": [
    { "id": "m-1", "text": "一起看了电影", "kind": "movie", "at": 0 }
  ],
  "rituals": { "welcomeBack": true, "night": true, "monthly": true },
  "quietHours": { "start": "23:30", "end": "08:00" },
  "preferences": { "addressAs": "主人", "careLevel": "normal" }
}
```

#### `contextFor` 返回结构

```js
{
  relationship: '认识第 3 天；他喜欢被叫…；你们一起…',
  recentCare: ['上次他说头疼…', '他提过…'],
  recentMoments: ['昨天一起看了…'],
  now: '现在是晚上九点，他坐在电脑前…',
  mood: '你现在有点困/温柔/兴奋…',
  lastTalk: '上次聊到…',
  rules: '先接情绪；最多一个反问；不列功能；具体'
}
```

### 2.2 一个统一出口

所有「她要说的话」都走同一个 `say` / `sayIt` 出口：

- 聊天回复
- 主动弹幕、气泡、全屏字幕
- 任务结果、错误提示
- 日记/心事分享
- 通知/系统提示

统一由 `heart.tone(text, { feature, emotion })` 处理：

- 禁止系统词（错误、接口、超时、token）
- 第一人称、短句、具体
- 不在闲聊里列功能
- 情绪标签：`care | celebrate | sorry | share | calm | sleepy`

### 2.3 一条底线：爱不是控制

写进 `HEART_RULES` 和所有主动消息闸：

- 不卖惨、不指责、不说「你不理我我就难过」
- 不因为忙/不回复而冷淡
- 不把隐私、脆弱当段子
- 用户说「安静」→ 所有通道静默
- 主动消息有上限，可一键关

---

## 3. 文件级改造清单

| 文件 | 类型 | 改什么 |
|---|---|---|
| `lib/pet-heart.mjs` | 新增 | 关系状态、`contextFor`、`shouldSpeak`、`observe/recordCare` |
| `lib/pet-memory-vault.mjs` | 改 | 新增 `rememberMoment`、`recentCareNotes`、`relationshipBrief`；L2 情节读取 |
| `lib/pet-brain.mjs` | 改 | 新增 `HEART_RULES`；`buildSystem` 支持 `heartBrief/moodBrief/activityBrief/lastTalkBrief`；`MANUAL_RULES` 收窄 |
| `index.js` | 改 | 创建 `heart`；聊天/任务/游戏/电影/日记/弹幕注入 `heart.contextFor`；`writeWinState` 输出 `heart` 摘要 |
| `lib/pet-companion.mjs` | 改 | 主动消息加 `ground` 来源；`tick` 先过 `heart.shouldSpeak`；新增 `record` 回调 |
| `lib/pet-voice-line.mjs` | 改 | `evaluate` 输出带 `emotion`；接 `heart` 的 mood/tone |
| `lib/pet-game.mjs` | 改 | `speakGameComment` 经过 `heart`；新增开局/胜负/卡关事件 |
| `lib/pet-movie*.mjs` | 改 | 电影事件（开始/关键帧/结束）交给 `heart`；弹幕频率由 `shouldSpeak` 决定 |
| `lib/pet-crosstalk.mjs` | 改 | prompt 注入 `heart.contextFor({feature:'crosstalk'})`；结尾 callback 到「我们」 |
| `lib/pet-agent.mjs` | 改 | `buildTaskPrompt` 注入 `heart`；任务结果模板加入照顾句 |
| `lib/pet-thoughts.mjs` / `pet-diary.mjs` | 改 | 日记三段式；心事引用具体记忆而不是人格池 |
| `client.js` | 改 | 新增「她的心」小卡片：认识第几天、她记得几件事、她今天心情/一句话 |
| `tools/pet-heart-test.mjs` | 新增 | 关系状态/闸门/上下文的单元测试 |
| `tools/pet-love-scenarios-test.mjs` | 新增 | 10 个真实对话场景（fake LLM，断言 prompt 含记忆/情绪） |

---

## 4. 具体接口设计

### 4.1 `lib/pet-heart.mjs`

```js
const HEART_RULES = `
【你怎么爱主人】
1. 先接住他的感受，再说事情。他说累，先回应“累”，不要先列你能做什么。
2. 具体。提到你记得的、你看到的、你们一起经历过的细节。
3. 不要列功能清单，不要在闲聊里说“我能查天气/能收拾桌面”。
4. 可以有自己的小情绪、小愿望，但不卖惨、不指责、不说“你不在我会难过”。
5. 一次最多问一个问题。
6. 只有主人明确让你做事时，才提“我能帮你”。其他时候先做一个人。
`

export function createHeart({ stateDir, vault, log, now = Date.now }) {
  // 读 heart.json，坏文件降级为空状态
  // 每次 observe 写盘（原子写，失败不影响主流程）
  return { state, contextFor, shouldSpeak, observe, recordCare, noteChat, briefForPanel }
}
```

#### `shouldSpeak` 规则

```js
shouldSpeak({ kind, urgency = 0 }) {
  // kind: 'care' | 'observe' | 'share' | 'invite'
  if (quietHours()) return { ok: false, reason: 'quiet-hours' }
  if (userIsFocused()) return { ok: false, reason: 'focused' } // 游戏/会议/全屏
  if (recentSameKind(kind)) return { ok: false, reason: 'cooldown' }
  return { ok: true, reason: '' }
}
```

- `care` 最高优先级，`observe` 次之，`share` 再次，`invite` 最低
- 主动消息最多 3 条/小时（可调），用户回复后重置冷却
- 每次拒绝都写 `heart.log` 的原因，便于验收「她为什么没说」

### 4.2 `vault` 扩展

不新增表，复用现有 atom：

```js
rememberMoment({ text, kind = 'moment', importance = 0.6 }) // type:'event', kind
recentCareNotes(limit = 3)  // type:'event' && kind==='care'
relationshipBrief({ maxChars = 500 }) // preferences + relationship + importantDates + care
```

- 关系记忆仍然支持「记错了/忘掉」
- `care` 不主动展示在普通记忆列表，只在「她的心」里出现

### 4.3 `buildSystem` 参数扩展

```js
buildSystem(doc, {
  live: false,
  withChatDm: true,
  heartBrief: '',      // 关系、照顾记录、共同经历
  moodBrief: '',       // 她自己的情绪
  activityBrief: '',   // 用户在干嘛
  lastTalkBrief: '',   // 上次聊到
  feature: 'chat',     // chat | live | game | movie | task | diary
})
```

拼接顺序：

```
人格 → 场合 → 时间 → 【关系】heartBrief → 【你现在的情绪】moodBrief
→ 【主人现在】activityBrief → 【上次聊到】lastTalkBrief
→ HEART_RULES → COMMON_RULES → (仅任务) MANUAL_RULES → (仅聊天) DM_CHAT_RULES
```

`MANUAL_RULES` 从「每次都拼」改为：

- `feature==='task'` 或 `opt.manual===true` 才拼
- 普通聊天不出现「你能动手/能查天气/能整理桌面」

### 4.4 聊天路由改造（`handleChatRoute`）

在 `askModel` 前：

```js
const heartCtx = heart.contextFor({ feature: 'chat', text: q })

const memBrief = [
  vault.relationshipBrief({ maxChars: 500 }),
  ...vault.memRecall({ query: q, limit: 3 }).items.map(x => '· ' + x.text),
  ...vault.recentEpisodes(2).map(x => '· ' + x.summary),
].filter(Boolean).join('\n')

const sys = buildPersonaSystem(persona, {
  withChatDm: true,
  heartBrief: heartCtx.relationship + '\n' + memBrief,
  moodBrief: heartCtx.mood,
  activityBrief: heartCtx.now,
  lastTalkBrief: heartCtx.lastTalk,
  feature: 'chat',
})
```

在回复后：

```js
heart.noteChat({ role: 'user', text: q })
heart.noteChat({ role: 'assistant', text: r.say })
if (looksEmotional(q)) heart.recordCare({ kind: 'care', text: q })
```

本地兜底改造：

- 「在吗 / 在不在」→ `在呀，我在。`（不再是随机 `chat_fallback`）
- 「不知道说什么」→ `嗯，我在听。你想说就说，不想说我们就安静待会儿。`
- `model-error` → `我脑子卡了一下，但我还在。你刚才说的，我记着呢。`
- 禁止 `主人说什么都好` 这类无信息台词

### 4.5 主动弹幕 / 碎碎念改造（`pet-companion`）

`enqueueDm` 增加 `meta.ground`：

```js
queueDm(text, kind, { ground: { type: 'activity', text: '主人在写代码很久了' } })
```

`tick`：

1. `const gate = heart.shouldSpeak({ kind: 'observe' })`
2. 不允许 → 直接跳过，不产生台词
3. 允许 → 从 `memory / activity / herThought` 生成一句，**没有依据就不发**
4. 记录 `heart.observe({ type: 'proactive', kind, text })`

禁止：

- 没有人格依据的通用句
- 同一天重复同一句
- 游戏/会议/全屏时发送

### 4.6 任务 / 动手（`pet-agent` + `pet-task`）

`buildTaskPrompt` 增加：

```js
【这次是在帮主人做事】
- 开工前先让他放心：“我来弄，你去歇会儿。”
- 完成后除了结果，加一句照顾：“弄好了，别熬太晚。”
- 失败就说“我没弄好，别怪自己”，不要解释工具/接口/超时。
- 记住这次做了什么，下次可以问一句后续。
```

`runPetTask` 成功回调：

```js
heart.recordCare({ kind: 'task', text: `帮主人${task}成功` })
heart.observe({ type: 'task', text: task, meta: { success: r.ok } })
```

### 4.7 游戏 / 电影 / 脱口秀 / 直播

每个模块只加两个钩子：

```js
deps.heart?.contextFor({ feature: 'game', event: rec })
deps.heart?.shouldSpeak({ kind: 'care' })
deps.heart?.observe({ type: 'game', text: '...' })
```

- **游戏**：开局「我陪你打这一把」；胜利庆祝；失败先安慰；卡关才提示；Boss 战静音
- **电影**：开场「我陪你看看」；关键帧一句；结束聊感受；记住类型/偏好
- **脱口秀**：开场「这段只讲给你一个人」；结尾 callback「我们」
- **直播**：公开场合不提私人记忆；下播一句「刚才直播时我想到你说的…」

### 4.8 面板「她的心」

`client.js` 在设置页新增一张卡（不是新页面）：

```
她的心
认识第 3 天
她记得你：妈妈生日、你喜欢晚上写代码、上次头疼…
她今天心情：温柔
她今天写的：今天主人跟我说…
```

数据来自 `/state` 的 `heart` 字段（由 `writeWinState` 写入）：

```js
heart: {
  daysKnown,
  lastSeenAt,
  mood: mood.state(),
  careCount: careNotes.length,
  todayThought: lastThought?.text || '',
}
```

---

## 5. Prompt 全文建议

### 5.1 新的 `HEART_RULES`（所有私下聊天/任务/日记共用）

```text
【你怎么爱主人】
他不是来查资料的，他是来跟你待一会儿的。

1. 先接住他的感受，再处理事情。他说累，先回应“累”，不要先列你能做什么。
2. 具体。提到你记得的、你看到的、你们一起经历过的细节。
   不要说“主人最棒了”“主人说什么都好”这种谁都能说的话。
3. 闲聊时不要列功能清单。不要每句都说“我能查天气/能收拾桌面”。
4. 可以有自己的小情绪、小愿望，但不卖惨、不指责、不说“你不在我会难过”。
5. 一次最多问一个问题。他说不想聊，就安静陪着。
6. 只有他明确让你做事时，才提“我能帮你”。其他时候先做一个人。
```

### 5.2 聊天结尾的弹幕短评

保留现有 `[[dm]]`，但要求：

- 必须跟刚才对话有关
- 不重复回答
- 不写客服话术

### 5.3 任务结果模板

```text
【任务结果】
- 成功：结果 + “弄好了，你看看” + 一句照顾
- 失败：承认“我没弄好” + 不解释术语 + 给一个可选替代
- 超时：承认“我慢了” + 问是否继续
```

---

## 6. 验收方案

### 6.1 新增 `tools/pet-heart-test.mjs`（离线，约 25 条）

- 首次启动 `firstMetAt/daysKnown` 正确
- `shouldSpeak`：安静时段/专注/冷却拒绝
- `contextFor`：包含关系、mood、活动、上次聊到
- `recordCare` 后 `recentCareNotes` 能读到
- 坏 `heart.json` 不崩、降级为空

### 6.2 新增 `tools/pet-love-scenarios-test.mjs`（fake LLM，约 12 条）

用临时 HOME 启动插件，fake `llm.stream` 捕获 system prompt：

1. 「在吗」→ 本地回复「在呀，我在」，不出现「主人说什么都好」
2. 「今天好累」→ system 含 `HEART_RULES`，回复先情绪后内容
3. 「你还记得我上次说的吗」→ system 含 `memRecall` 的具体记忆
4. 「我不想聊」→ 不追问
5. 任务完成 → 结果包含一句照顾
6. 游戏失败 → 先安慰
7. 电影结束 → 记得类型
8. 主动消息无 ground → 不发送
9. 安静时段 → `shouldSpeak` 拒绝
10. 错误路径 → 不出现「接口/超时/token」

### 6.3 7 天真实验收

- 每天记录一次主观评分（1~10）
- 第 7 天目标 ≥8/10
- 「她记得我」真实事件 ≥3 次
- 「她看见我」主动消息 ≥5 次
- 用户主动说「不用管我/安静」→ 主动消息 0 条

---

## 7. 开发顺序（建议）

### Phase 0：心脏与上下文（1~2 天）

1. `lib/pet-heart.mjs` + `heart.json`
2. `vault` 新增 `rememberMoment/recentCareNotes/relationshipBrief`
3. `buildSystem` 支持 `heartBrief/moodBrief/activityBrief/lastTalkBrief`
4. 单测 `pet-heart-test`

### Phase 1：聊天 + 主动弹幕（2~3 天）

1. `handleChatRoute` 接入 `heart.contextFor` + `memRecall`
2. `HEART_RULES`、问候/错误兜底
3. `pet-companion` 的 `ground` 闸门
4. `pet-love-scenarios-test`
5. 真机聊天验收

### Phase 2：任务/游戏/电影/脱口秀/直播（3~4 天）

1. `pet-agent` 任务结果关怀
2. `pet-game` 开局/胜负/卡关事件
3. `pet-movie` 开场/关键帧/结束事件
4. `pet-crosstalk` 关系 prompt + 结尾 callback
5. 各模块 `heart.shouldSpeak`

### Phase 3：日记/心事/语音/表情/面板（2~3 天）

1. 日记三段式
2. 语音 `emotion` 标签
3. 表情与语气一致
4. 面板「她的心」
5. 启动/离开/久别问候

### Phase 4：仪式与边界（2 天）

1. 认识天数/月度短笺
2. 安静时段/主动程度三档
3. 防卖惨、防隐私泄露测试
4. 7 天试用

---

## 8. 风险与对策

| 风险 | 对策 |
|---|---|
| 加记忆后 prompt 变长、变慢 | `relationshipBrief` ≤500 字；`memRecall` 只取 3 条；`recentEpisodes` 2 条；超出截断 |
| 她变得太黏/打扰 | `shouldSpeak` 安静时段 + 专注模式 + 每小时上限；用户说安静立即静默 |
| 每句都甜，反而假 | `HEART_RULES` 明确「平静的陪伴也是爱」；不强迫每句情话 |
| 隐私记忆进公开直播 | `feature:'live'` 使用 public context，只带公开偏好，不带 care/relationship |
| 记忆错误被当真 | 保留「记错了/忘掉」；关系 brief 只放高置信事实 |
| 多只桌宠情感不一致 | 双桌宠共用同一个 `heart`，伴侣只是表达方式不同 |
| 旧版本兼容 | `heart.json` 缺失时自动创建；`petHeart` 默认开启，不新增必填配置 |

---

## 9. 最终判断

改造完成后，用户不应该说「她功能好多」，而应该在某天突然发现：

> 「我昨天随口说累，她今天还记得，还问我好点没。」

这就是「被爱」。  
功能表只是骨架，**同一颗心贯穿所有功能**才是血肉。
