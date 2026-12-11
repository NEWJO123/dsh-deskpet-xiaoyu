# 电影专区（陪看）设计

日期：2026-11-03
状态：**已实现 P0–P10**（本地 + B站/YouTube 片源 / 抽帧与快照索引 / contact sheet 一次识图 / 多粒度检索 / 浏览器只读桥 / 准确度基准 / 观影口味 / 智能弹幕与分层渲染 / 活人表演 / 通用视频元素采集）

> 主人原话：
> 「要可以抽帧，提前知道有什么东西」「尽量要轻量化，不要耗性能，不耗 token」
> 「你去 github 上找同类型的成熟项目调研一下」「去看 dsh-douying-agent 这个项目怎么做的」

---

## 0. 三层（别混）

| 层 | 回答什么 | 现在做到哪 |
|---|---|---|
| 认门 | 这是什么片子？ | 窗口标题 / 文件元数据 / 手输 → 电影档案（type=movie） |
| **抽帧索引** | **接下来有什么？** | **本地算**（切点 + 采样帧亮度 + 音频包络），0 token |
| 学相处 | 我该不该现在开口？ | 索引规则 + 安静模式 + 陪看节奏 |

---

## 1. 借鉴了什么（GitHub + dsh-douyin-scroll）

| 来源 | 借鉴 |
|---|---|
| **PySceneDetect**（BSD-3） | "一个镜头 = 一张帧"的思想；但**不装 Python 依赖** |
| **TransNetV2**（F1 96.2/93.9/77.9） | 结论：**写死阈值会翻车** ⇒ 阈值可调（`threshold`） |
| **MovieNet / movienet-tools**（316★） | ① 索引以"镜头"为单位 ② 影片资料从网上抓（做成 provider + 字段白名单） |
| **dsh-douyin-scroll**（本机项目） | ① 不看内容只用结构化信号 ② 只走三条路 ③ 证据包 ④ 砍掉的东西别加回来 ⑤ 永不静默降级 ⑥ 谷时建索引 + 额度记账 |

## 2. 砍掉的清单（写进文档，别再加回来）

`不用 PySceneDetect` · `不用 TransNetV2` · `不装 Python venv` · `不下模型权重` · `不存帧（只管道）`
`不逐帧 OCR` · `不让 ffmpeg 写盘` · `不把网上剧情写进记忆` · `不逐帧送模型`

## 3. 三条路（照抖音项目的做法）

| 路 | 干什么 | 成本 | 默认 |
|---|---|---|---|
| ① 本地只读分析 | ffprobe 元数据 + 镜头切点 + 采样帧亮度 + 音频 RMS + 章节/字幕 | **0 token，秒级** | 开 |
| ② 在线资料 | 片名/年份/类型（**白名单**，正文不落盘） | 一次搜索 | 开 |
| ③ 视觉模型 | 关键帧标注（限量 40 张）+ 陪看实时帧 | 花钱 | **限量、可关** |

## 4. 抽帧索引怎么来的（本机实测通过）

```
ffprobe -show_format -show_streams -show_chapters      → 时长 / 标题 / 类型 / 音轨 / 字幕 / 章节
ffmpeg -vf "select='gt(scene,T)',showinfo" -fps_mode vfr -f null -
                                                          → 镜头切点（实测 6.023242s 精准命中）
ffmpeg -vf "fps=1/15,scale=32:32,format=gray" -f rawvideo -
                                                          → 采样帧的本机亮度/暗部（32×32 灰度走管道）
ffmpeg -af "aresample=1000,astats=metadata=1:reset=1000,ametadata=print:key=...RMS_level"
                                                          → 音频 RMS 包络（实测 6.013s 处 -25dB→-43.7dB 的静音缝）
```

产物 `movie-index-<id>.json`：

```jsonc
{ "schema": "deskpet-movie-index/v1",
  "segments": [ { "t0": 0, "t1": 620, "kind": "dark", "luma": 21, "rms": -50, "cuts": 0, "label": "" } ] }
```

段落标签（**规则算的，0 token**）：`dark`（暗）· `loud`（响）· `dense`（快切）· `quiet`（安静长段）· `normal`

证据包 `movie-evidence-<id>.json`：原始切点、探测结果、**用的什么命令**（可回溯可删）。

## 5. 提前知道 ⇒ 该提醒还是该闭嘴

```
查索引"接下来 5 分钟"
  ├─ 有 dark/loud 段  → 提醒（只说现象："这段可能要看不清"），**不说剧情**
  ├─ 当前是 dense     → 闭嘴（快切段别打扰）
  ├─ 当前是 quiet     → 闭嘴
  └─ 没事             → 不硬找话说
```

## 6. 剧透隔离（架构级）

| 来源 | 装什么 | 能不能说 |
|---|---|---|
| 索引（本地算） | 现象：黑/响/快切/安静 | ✅ 只用于**提醒时机** |
| 看画面 | 此刻演了什么 | ✅ 只能描述"此刻" |
| 查资料 | 片名/年份/类型 | ⚠️ 白名单；**正文不落盘**，剧情字段在解析层丢掉 |

## 7. 观影记忆

- `notes`：陪看时看到的（自动记，只记**看到的**）；
- `characters` / `timeline`：主人点「整理」时，用文本模型把已记的观察整理成人物/时间线（**只喂观察，不喂网上资料**）；
- 身份信息（年份/类型）：存在 `meta` 类事实里，来源标 `web`。

## 8. 成本口径（面板可见）

```
今天：建索引 1 部（本地计算 0 次模型调用）｜模型标注 37 张｜实时看图 12 次｜资料查询 1 次
```

## 9. 边界

- 不剧透、不编剧情、不猜结局；
- 默认安静（看电影时打扰成本高）；
- 索引只是"现象"，不是剧情；
- 拿不到就写"没拿到"（例如没有本地文件 ⇒ 明说"没法提前知道"）；
- ffmpeg 调用：**只读解码 + 管道出图 + 超时可杀**，绝不阻塞面板。

## 10. 相关文件

- `lib/pet-movie.mjs` —— 电影 hub（认片/索引/预知/陪看/记忆）
- `lib/pet-movie-index.mjs` —— 纯逻辑：段落表 + 规则 + 预知（0 token）
- `lib/pet-movie-media.mjs` —— ffmpeg/ffprobe 调用（只读、可超时）
- `lib/pet-movie-label.mjs` —— 关键帧标注（限量、可关）
- `tools/pet-movie-test.mjs` —— 56 条离线断言
- `client.js` —— 电影专区面板（认片/索引/预知/开关/成本）

---

## 11. P1–P6 实现记录（2026-11-03 续）

### P1 片源适配层

新增 `lib/pet-movie-source.mjs`：本地文件 / B站 / YouTube / 通用浏览器统一识别与取身份。

**真实 B站实测（2026-11-03 晚，不是离线假数据）**：

| 测试 | 结果 |
|---|---|
| `BV1GJ411x7h7`（Rick Astley MV） | `view` 返回标题/213s/cid；`videoshot` 10×10=100 格；索引 32 段有效（尾部 68 格纯色填充自动裁掉），3 个暗段；真实模型拼图识别成功（`costs.sheet=1`，模型返回 63 格标注） |
| `BV1xx411c7mD`（字幕君交流场所） | `view` 2055s；`videoshot` 返回 **2 张** 10×10（200 格）；索引 150 段有效（第二张尾部 50 格纯色裁掉），7 个暗段 |
| `av170001` | `view` 成功返回标题/2412s，证明 av 链接也能走通 |
| 跨源防护 | 恶意 Origin 调 `/pet/movie/state` / `/look` 返回 403 |

> 实测限制：B站关键词搜索接口在本机被 anti-bot 拦截（HTTP 412），所以“只有浏览器标签页标题、没有视频网址”时自动补 BV 号可能失败；**直接贴 B站视频网址（BV/av）是稳定路径**。

| 来源 | 识别 | 身份 | 预览/索引 |
|---|---|---|---|
| 本地文件 | 路径 | ffprobe | 本地 ffmpeg 索引 + contact sheet |
| B站 | BV/av 号、b23 短链、标签页标题搜索 | `x/web-interface/view` | `x/player/videoshot` 的 10×10 雪碧图（0 token） |
| YouTube | watch/youtu.be/shorts | 页面 playerResponse（尽力） | storyboard（尽力；本机网络未验证） |
| 通用网页 | 浏览器标题 / CDP 当前网址 | 页面标题/作者（有就取） | 播放器时长建 live 索引；JIT 现场补当前段（不假装有预览图） |

实测：`BV1GJ411x7h7` → 标题、213 秒、cid、100 格雪碧图；该视频雪碧图只有前 32 格有效，尾部纯色填充会自动裁掉（`flat` 检测），不误报 68 个黑段。

### P2 contact sheet 一次识图

新增 `screenSheet` / `parseSheetJson`（`lib/pet-movie-label.mjs`）与 `contactSheet` / `contactSheetPlan` / `decodeSpriteLuma`（`lib/pet-movie-media.mjs`）：

- 本地视频：每 10 秒一帧 → 5×5 拼一张图（默认最多 12 张），一张图一次模型调用；
- B站：把 10×10 雪碧图直接当一张 contact sheet，一次调用最多标 100 格；
- 拼图不落盘（PNG 管道），时间戳不烧字（避免字体依赖），按格子顺序对应时间；
- 本地段是切点段：标注按格子时间 `segmentAt()` 映射回段，不会贴错。

### P3 多粒度工具

- `browse()`：整片浏览（章节 + 黑/响/快切/安静段 + 已标注），0 token；
- `search(query)`：本地搜片段（标签/备注/类型词/时间码），0 token；
- `inspect(atSec)`：单帧复核（本机亮度 0 token；`ask=true` 才调一次模型）。

### P4 浏览器只读桥 + 自动认片 + YouTube

- **自动认片（不用主人告诉）**：`tick` 每 30 秒看前台；浏览器窗口用 UIAutomation 只读地址栏（`tools/pet-browser-url.ps1`），拿到 B站/YouTube 网址后自动认片、自动建索引（`autoDetect` / `autoIndex` 默认开）。实测：在 Edge 打开 `BV1GJ411x7h7` 后不点任何按钮，插件自动建档案、识别标题、建出 32 段索引。
- 新增 `lib/pet-movie-bridge.mjs`：CDP `/json/list` → 选页面 → `Runtime.evaluate` 读 `location.href` / `document.title` / `<video>.currentTime/duration/paused`；只读、不注入、不点击，失败返回 `no-target/no-ws/timeout/error`，绝不抛。
- 端口默认 9222/9223/9333，可在电影设置里指定 `browserCdpPort`；浏览器没开远程调试时如实降级到窗口标题/锚点。
- YouTube storyboard 解析已实现（`parseYoutubePlayerResponse` / `parseYoutubeStoryboardSpec`），本机网络访问 YouTube 失败，未做真实视频验证；B站是当前主验证路径。

### P4b 拖动进度 / 随便换视频

- **拖动进度不重算全片**：索引是按全片绝对时间建好的段表（`t0/t1`），播放位置跳到哪一秒就 `segmentAt(index, t)` 查哪一段，不会把拖动当成"从头累计"。
- **精确进度优先读浏览器桥**：`<video>.currentTime` 每拍一次；和上次位置比较，偏差超过正常播放速度就记一次 `lastSeek`，在新位置重新查段，并先认一句"跳到 xx:xx 啦，我从这儿接着看～"。
- **浏览器没开调试端口**：`tools/pet-window-watch.ps1` 的 UIA 仍能读播放器 `current / duration / paused` 和视频元素屏幕矩形；采集帧时用前台屏幕拷贝裁到该矩形。拿不到矩形就沉默，不拿整窗/固定 ROI 猜。要更精确的进度和视频身份，可在电影设置里填 `browserCdpPort`（浏览器需以远程调试端口启动）。
- **随便换视频**：地址栏缓存按「前台窗口标题 + 进程」失效，标题变了就重新读；同一个 BV / YouTube id 永远回到同一个档案，不同 id 新建档案。换片时清掉上一部片的 `lastPlan/lastSeek/lastSpoke`，旧索引保留，不会拿旧片的提醒继续说话；旧片的后台建索引任务会取消。
- 回归测试：`tools/pet-movie-hub-test.mjs` 覆盖"标题相近但 BV 不同不会串档案""切回旧片按网址找回""拖动后重新认位置""后台浏览器窗口""加载中不误认""不再自动发预设台词"（57 条通过 / 0 失败）。

### P4c 即时触发（2026-11-04）

- 新增 `tools/pet-window-watch.ps1` + `lib/pet-window-watch.mjs`：常驻只读监听前台窗口和标题（约 700ms 检查一次，不截图），变化时把 `fg`/`tops` 交给电影 hub；hub 做 1.2 秒防抖后再拍。
- `autoDetect` 不再只看前台：也会从 `tops` 里找带 B站/YouTube 标题的浏览器窗口，所以宠物被点、视频在副屏也能认。
- 加载中标题（`加载中/正在加载/loading` 等）先跳过；只认带 BV/av/YouTube videoId 的页面，首页/搜索页不建档。
- 30 秒定时拍保留作兜底；窗口监听子进程退出后自动重启，插件卸载时停止。
- 新增 `tools/pet-window-watch-test.mjs`（19 条）和 `selfcheck` 注册；全量自检 175 通过 / 0 失败。

### P4d 预设陪看弹幕（已按主人要求撤销 2026-11-04）

- 电影专区不再有 `CHATTER_LINES` / `chatterTick` / 自动密度泵，也不再自动发任何预写陪看台词。
- 只保留「恐怖护体」的黑屏/巨响提醒（事件触发，`REMIND_TEMPLATES`），不再自动闲聊；P7 智能弹幕上线后，模板只在 `smartOn` 关着时兜底。
- 电影面板不再显示旧的「自动陪看弹幕」开关；P7 改成「智能弹幕」总开关 + 形式/密度/护体选项。

### P5 准确度基准

新增 `tools/pet-movie-bench.mjs`（纯离线，不跑 ffmpeg/不调模型）：

```
dark/loud：precision 1.000 / recall 1.000 / F1 1.000
提醒：precision 1.000 / recall 1.000（假阳 0）
镜头切点召回：30/30 = 1.000
结果：93 通过 / 0 失败
```

说明：这是脚本化 fixture 的**回归基准**，不是对任意真实影片的保证；真实片源仍按"可调阈值 + 低置信标 unknown + 可回溯证据"处理。

### P6 观影口味

新增 `lib/pet-movie-taste.mjs`：记录开口/接话/忍住/场次/安静票；**样本 ≥3 场才给建议**，明显爱聊 → 45 秒间隔；明显嫌吵且开口 ≥4 次 → 关闲聊、120 秒间隔；默认只记账，面板点「按口味调（手动）」才应用。

### P7 智能弹幕（2026-11-04，模型参与）

按主人批准的 4 步顺序实现；核心理念是**事件记忆 + T0 本地级联 + 动态说话时机 + ComVi 编排**，而不是"每帧都问模型"。

- **事件记忆**（`lib/pet-movie-smart.mjs`）：把索引段转成带生命周期的 `event`；固定活跃预算 20 条、最近窗口 180 秒、历史摘要 40 条，长片不会把上下文撑爆。
- **T0 本地级联**：亮度/帧差/音量/切点 → 事件候选，0 token；普通画面不硬造事件。
- **播放器时间（UIA，2026-11-04 修）**：`tools/pet-window-watch.ps1` 播放时约 1.2 秒、暂停时约 2.5 秒、没有播放器时 5 秒采样一次 B站/YouTube 播放器控制栏的 `current / duration / paused`；`position()` 优先用 `browser-uia`，没有 CDP 也能精确对轴、识别暂停/拖动。全屏时控制栏隐藏则按上次采样外推，不会把最后一次“暂停”当成永久暂停。
- **T2 事件边界**（`lib/pet-movie-t2.mjs`）：按 dsh-douyin-agent 的 3 秒窗口采样，本地文件抽 `t / t+1.5 / t+3` 三帧；网页视频用 `lib/pet-movie-capture.mjs` 只截当前 `<video>` 矩形、每 1.5 秒一帧共三帧（无 CDP 时用 UIA 视频矩形 + 前台屏幕拷贝兜底）；一次调用输出 `scene/action/tags/importance/confidence/evidence/danmaku/effect/spoilerRisk`。只在事件边界调用，有每分钟/每场上限；黑屏/加载/暂停菜单才判低价值，安静但真实的画面不丢弹幕。
- **动态说话时机**：`nextSpeakAt()` 按上一句阅读时长 + 事件冷却计算，不再固定每 N 秒；暂停时冻结，恢复按 `currentTime` 重新对轴。
- **ComVi 编排**：候选按当前事件相关性、新鲜度、可读性、重复度打分；未来事件不提前显示；剧透词（后面/结局/原来等）过滤；`settings.antiSpoiler` 可关。
- **弹幕形式**：`scroll / top / bottom / pop` 四种；PetHost 原生层 top/bottom 各 3 槽位、pop 4×3 网格；`dm:effect` 独立通道，支持 shield/ocean/blood/climb/sand 轻量粒子（≤120 粒/次）。
- **弹幕密度**：`normal / high / shield`；`high` 会把同一事件的前 5 条候选一次发出，`shield` 只在恐怖/高能事件短时高密度盖屏。
- **显示层**：智能弹幕真正有内容要发时，如果全局弹幕层是关的，自动打开全屏弹幕层；主人已经选了 local/full 就尊重原选择，不抢。
- **弹幕护体**：恐怖/高能事件触发（`isShieldEvent`），短时高密度、事件结束自动停；`settings.shieldOn` 可关。
- **基线对比**：`tools/pet-movie-smart-bench.mjs` 用脚本化 fixture 对比"游戏模式单帧基线（5 秒一帧）"与"事件链"的 precision/recall/F1；`compareTagPredictions()` 可复用到真实标注集。

### 新增文件与测试

- `lib/pet-movie-smart.mjs` / `lib/pet-movie-t2.mjs` / `lib/pet-movie-capture.mjs`
- `lib/pet-movie-source.mjs` / `lib/pet-movie-bridge.mjs` / `lib/pet-movie-taste.mjs` / `lib/pet-window-watch.mjs`
- `tools/pet-movie-source-test.mjs`（57 条）
- `tools/pet-movie-hub-test.mjs`（75 条，含智能 T2/暂停/UIA/高密度/通用网页 live 索引回归）
- `tools/pet-movie-bridge-test.mjs`（75 条）
- `tools/pet-movie-bench.mjs`（93 条）
- `tools/pet-movie-smart-test.mjs`（35 条）
- `tools/pet-movie-smart-bench.mjs`（12 条）
- `tools/pet-movie-capture-test.mjs`（6 条）
- `tools/pet-host-danmaku-forms-test.mjs`（47 条）
- `tools/pet-window-watch-test.mjs`（14 条）
- `selfcheck` 最终结果：171 通过 / 0 失败（2026-11-04）

## 8. P8：活人表演层（2026-11-04）

这一层的目标不是“更多弹幕”，而是“一个活生生的人在陪看”：

- **预处理只做功课**：`startSheetScan` 把镜头标成 `label/note`，`buildMovieKnowledge()` 再切成 beat；**不预生成台词**。B站 `videoshot` 的格子按 `time`（不是 `cell.i`）映射到 beat，存进 `index.cells`；预览覆盖不到的段，播放时用 `captureFrames + T2` 按 beat 现场补课并写回缓存，下次重看就是预处理。
- **人格注入**：`buildPerformanceSystem()` 使用完整 `personas/*.json`（`desc/chat_style/mind/hobbies`），不是只传名字；电影 T2 的 `buildT2System()` 也把人格放进 system。
- **情绪与冲动**：`updateMood()` 维护唤醒/兴趣余温；`impulseScore()` 决定此刻说不说；`targetLineCount()` 按人格/密度/情绪决定一次几句。
- **即兴台词**：播放时只把当前 beat + 人格 + 情绪 + 最近台词交给文本模型，输出 `lines/tone/intensity/expression/evidence/confidence`；不重新看图，不念预设稿。
- **证据闸**：`filterPerformanceLines()` 丢弃无画面锚点、读心（感觉/好像/可能）、完全重复/换皮重复、主题刷屏（肩膀/眼睛/喝水/慢慢看/陪着你）的句子。
- **自然节奏**：`lineGapMs()` 生成 0.5–1.3 秒的自然间隔，由 600ms `pumpPerformance()` 逐条发送；不是一次甩 5 条再干等。
- **采样节奏**：T2/JIT 按 dsh-douyin-agent 的 3 秒窗口采样（0 / 1.5 / 3 秒），不再用 0.35 秒三帧硬挤在同一动作里。
- **拖动/暂停/重播**：`notePosition()` 识别大跳、倒退和重播（回到开头），立刻推进 `performance.epoch`、清空待发队列、取消仍在跑的生成/JIT；`isPerformanceItemCurrent()` 在发送前再核对 epoch、影片、beat 时间窗，旧画面的话即使晚到也发不出去。暂停时同样清空并冻结，恢复后先静 800ms 再按新的 `currentTime` 重新对轴。
- **情绪余温**：高能后 arousal 按 0.82 衰减，不会一帧回到平静。
- **状态接口**：`state().knowledge`、`smart.performance` 暴露时间覆盖率、B站格子数、队列长度、生成/发送数、每分钟条数、上次失效原因/丢弃原因。
- **测试**：`tools/pet-movie-performance-test.mjs` 82 条（含拖动、重播、暂停、暂停中拖动、恢复、生成中拖动/暂停；以及事实包、颜色冲突、身份/称呼、旁白腔、跨类型 fixture、可信度、2.5–3 秒短段合并、按拍长限句数与作品标题进 prompt）；`selfcheck` 175 通过 / 0 失败（2026-11-04）。

### P9：通用事实/视角层（2026-11-04）

- **事实包**：`buildFactPack()` 把 beat 整理成 `subjects / scene / identity / uncertain`；衣服颜色只从 `evidence` 里紧邻衣服名词的颜色提取，`label` 只当索引备注，不再当事实或台词原料。
- **身份**：`identity.ownerName/description` 来自视频元数据；`appearsInVideo` 只有明确证据才为 true。UP 主/发布者不等于出镜本人。
- **称呼**：`subjectRef()` 统一生成“她/他/这个角色/画面里的人”等自然称呼；`filterPerformanceLines()` 拦 `女子/男子` 的旁白腔，并拦没有证据的 UP 主/演员/本人、人物关系和未证实颜色。
- **活人声音**：prompt 要求先写“我”的反应/偏好/小判断，再提具体画面；允许短反应句；`isPureReaction()` 让“我居然看呆了”这类句子不被画面锚点误杀。
- **通用性**：代码里不出现单个视频的专有词；用事实类型和属性冲突做闸门。测试覆盖舞蹈、美食、游戏/动画、身份未知等 fixture；换视频不需要改规则。

### P10：通用视频元素采集（2026-11-04）

- **不再按窗口 ROI 猜播放器**：新增 `lib/pet-video-probe.mjs`，在页面里找面积最大、可见、正在播放的 `<video>`（支持 iframe / shadowRoot），只返回视频元素自己的 `rect / currentTime / duration / paused / readyState / videoKey`；换网站不需要改选择器。
- **只截视频区域**：`lib/pet-movie-bridge.mjs` 新增 `captureFrame / captureFrames`，通过 CDP `Page.captureScreenshot` 的 `clip` 只截 `<video>` 矩形；截图前再读一次同一 `videoKey` 的进度，换视频/进度倒退/尺寸变化都丢弃整批帧。
- **无 CDP 兜底**：`tools/pet-window-watch.ps1` 只读 UIA 找最大的 `video/player` 容器矩形；即使播放器控制栏隐藏、读不到 `currentTime`，也每 2 秒单独更新视频矩形和窗口句柄。`lib/pet-movie-capture.mjs` 的 `captureScreenVideoFrames()` 只在前台浏览器 + 屏幕拷贝 + 矩形可信时采；PrintWindow、后台窗口、整桌面兜底一律拒绝。窗口没有视频矩形就明确失败，不猜。
- **可信度闸**：索引格带 `source / verified / captureMeta`；旧 `live-jit` 格没有 `verified:true` 的视为不可信（不删数据、不参与事实）。`buildFactPack()` 对不可信 beat 返回空事实包，`nextPerformableBeat()` 跳过它。
- **2.5–3 秒一拍**：`buildMovieKnowledge()` 默认 3 秒，并把相邻的 0.717 秒短段合并成 2.5–3 秒 beat；一个标签只留在中点附近一拍，不再覆盖整段 10 秒/60 秒。`maxLinesForBeat()` 再按拍长限制一批句数（3 秒高密度最多约 4 句），避免“生成了 6 句、后 3 句还没发就过期”。
- **文字信息校正画面**：`buildT2System()` / T2 question 现在会带作品标题、发布者和简介（如果 B站/页面提供），让“看懂这是什么视频”参与画面判断；同时明确文字只用于校正，不能拿来编当前画面。表演 prompt 也带作品信息，不再只看三帧说话。
- **其它视频网站**：`detectSource()` 把非 B站/YouTube 的 HTTP 视频页认成 `generic`；`startIndex()` 不再要求官方预览图，拿播放器时长建一个 `mode:'live'` 的实时索引，当前段由视频元素探针/JIT 现场补课。没有播放器时长、没有可用 `<video>` 时明确失败，不装懂。
- **测试**：`tools/pet-video-probe-test.mjs`（34 条）、`pet-video-sites-test.mjs`（27 条，常用站点/标题后缀/学习表）、`pet-movie-bridge-test.mjs`（82 条，含 CDP 截图）、`pet-movie-capture-test.mjs`（16 条，含 UIA 兜底/窗口句柄闸）、`pet-window-watch-test.mjs`（19 条，含控制栏隐藏时的视频矩形更新）、`pet-movie-performance-test.mjs`（82 条，含信任/短段合并/按拍长限句数/作品标题进 prompt）；`selfcheck` 175 通过 / 0 失败。
- **真实机验证**：用本地 HTTP 视频页 + Chrome CDP 实测 `probe` 返回 640×360 rect，`captureFrames` 三帧进度 4.53→6.04s、截图 640×360 且不含页面右侧红色推荐栏；UIA 兜底在 B站 Edge 窗口（精确窗口句柄）读出 `bpx-player-video-area` 1205×679 的视频矩形，`pet-grab -Handle` 截出的 960×540 图干净无侧栏/推荐卡。

### P11：B站快照索引时间轴校正（2026-11-05）

真实数据发现的核心问题：B站 `videoshot` 返回 10×10 画布，但**有效帧只排在网格前部**，其余纯黑填充（实测：95s 片 11/100、71s 片 14/100、213s 片 32/100、879s 片 166/200）。旧代码按名义格数（100/200）算时间，把有效帧全部压进片头——95s 片的 11 帧被算到 0~9.6s，剩下 85.9s 成了一个"黑盒段"；"提前知道"、beat 切分、活人表演、T2 事件边界全部对不上轴。

- **重排**：`rebaseSampleTimes(samples, durationSec)`（`lib/pet-movie-index.mjs`）——裁掉黑格后按有效帧数把时间铺满全片（`t_i = duration × i / (n−1)`，单帧 t=0，只改 t 不动 luma/dark/flat）。
- **建索引**：`startIndex` B站分支裁尾后重排；`preview.count/intervalSec` 改用有效帧数（阿斗 11 帧 → 末帧 95s、间隔 9.5s）。
- **扫描**：`startSheetScan` B站分支对已取回的雪碧图重新数一遍有效格（兼容旧索引），按同一公式重排格时间，并顺手把旧索引里名义格数的 `preview.count` 校正回来。
- **10×10 全格标注**：`screenSheet` 的网格上限 8→10（旧上限把 B站 10×10 按 8×8 描述，`i≥64` 的 36 格直接被丢）；100 格时 `maxTokens` 放行到 3600（模型侧 clamp 3000→4000），避免 labels JSON 被截断。
- `normalizeBilibiliVideoshot` 保持名义格输出不变（拿不到字节算不出有效格），重排放在有数据的 hub 层。
- 真实雪碧图验证（真 ffmpeg 解码）：阿斗 11 帧→末帧 95s、师父 14 帧→71s、Rick 32 帧→213s，段表全部覆盖全片。
- 测试：重排单测 9 条（`pet-movie-test`）、10×10 识图 3 条（`pet-movie-source-test`）、黑格填充建索引+扫描回归 9 条（`pet-movie-hub-test`）；selfcheck 175 通过 / 0 失败。

### P12：截图通道可用性（2026-11-05）

实机 state 里 `bridge.ok=false`、`capture code=no-target`、`lastT2Error=没有截图通道`，而面板既没有 `browserCdpPort` 的入口，也没有主动探测的办法——通道不可用这件事只能靠读状态猜。

- **面板新增「浏览器桥（CDP）」卡片**：桥状态（连上/没连上+原因）、`browserCdpPort` 数字输入（0=自动找 9222/9223/9333）、「测一下浏览器桥」按钮；文案写清 UIA 兜底也能陪看、以及**已开着的浏览器加参数无效**（要完全退出后带 `--remote-debugging-port=9222` 重启）。
- **主动探测**：hub 新增 `probeBridge()`（调 `browserBridge.probe()` 并写回 `S.bridge`），新增 `POST /api/deskpet/pet/movie/bridge/probe`（`/movie/` 前缀已有跨源闸）。
- UIA 兜底（无 CDP）的行为不变：要求前台浏览器 + UIA 视频矩形 15 秒内 + 窗口句柄，三件事齐了才采，拿不到就如实失败；真机 UIA/真实播放回归归入 P13b。
- 测试：`probeBridge` 主动探测 + 写回状态 2 条（`pet-movie-hub-test` 86 条）；面板渲染 63 项；selfcheck 175 通过 / 0 失败。

### P13：陪看内容层：预习笔记写具体画面，不再只贴 10 字标签（2026-11-05）

真实实测（用户实际看过的 B站 537s 视频 `BV1vUxX66E3f`）暴露：预习笔记 107 段几乎全是「红色掌机赛车画面 / 白色手柄彩虹赛道」，而同一秒真实画面里有 `CUSTOM GARAGE / TOUR 03`、`LAP 5/7`、`第2名`、`55km/h`、`金币08`，机型从 3DS→Switch→Wii U 切换。她开口时只有 6 字标签，所以「画面跟弹幕对不上」「不理解内容」。

- **自动重标**：索引写 `meta.cellsVersion = 2`；`knowledgeNeedsRelabel()` 把没有版本或 v1 的旧索引判为过期，`maybeKickKnowledgeScan()` 在播放时自动启动重标（`smartTick`/`performanceTick` 都会触发），不需要主人点「预处理」。重标后 `performanceKnowledgeKey` 带版本和 note 字符数，知识会立即重建；v2 不会无限重扫。
- **标注 prompt**：`MOVIE_SHEET_SYSTEM` 从「每格不超过10个字」改成 `label`（≤12 字，是什么）+ `note`（≤60 字，只写看得见的具体信息：屏幕上的字、数字、圈数、比分、按钮、动作、跟上一格比的变化；用顿号分条）。`MOVIE_LABEL_SYSTEM` 同步。
- **覆盖**：B站 10×10 拼图 100 格时 `maxTokens` 3600→7200；本地拼图 `sheetMaxCells` 默认 25→100（旧配置文件里恰好是旧默认 25 的一次性迁移到 100）、`maxTokens` 900→7200；`screenSheet` 默认 `maxTokens` 6000。调用次数不变，只增加单次输出。
- **锚点**：`anchorsFromBeat()` 先放完整条目（`note/evidence` 按顿号/分号切），再补英文/数字 UI（`LAP`、`5/7`、`150cc`、`55km/h`），最后才补旧标签 2–4 字 n-gram（兼容历史台词，不占 prompt 前排）。`filterPerformanceLines()` 的锚点闸同时认数字/英文 token，不再把「第2名 / LAP 5/7」这类具体台词误杀，也不再把「白乎乎的赛车画面」这种空话放过去。
- **事实包**：`buildMovieKnowledge()` 用 `cell.note` 作为当前拍的 `evidence`，不再把 `label/evidence` 重复拼三遍；`beat.anchors` 包含 label 短词，避免「练功画面」标签下的台词被全挡。
- **场景识别**：`lib/scene.mjs` 新增 `VIDEO_URL_RULES`；`resolve(fg)` 先看地址栏，命中 `bilibili.com/video|bangumi|cheese`、`youtube.com/watch|shorts` 等明确播放页才认成 `video`，`from:'url'`，置信度封顶 0.75。B站页面标题实测可能是「视频名_演示 - 个人 - Microsoft Edge」，只靠标题会漏成 web。
- **测试**：`pet-movie-performance-test` 95 条（新增锚点/台词闸/prompt 具体事实/note 事实/版本判定 13 条）、`pet-movie-source-test` 64 条（新增 note prompt/解析 5 条）、`pet-scene-adapter-test` 62 条（新增 URL 兜底 2 条）、`pet-movie-hub-test` 88 条（新增旧索引自动重标 2 条）；`selfcheck` 177 / 0，`panel-render-check` 64，`pet-vision-test` 99，`pet-game-test` 98，`pet-drag-mode-test` 18，全过。
- **边界**：仍然不逐帧送模型（拼图一次调用）；不下载正片；不借别人弹幕；没有字幕轨/对白的片子，只能理解看得见的内容，不假装听懂。

### 边界（继续遵守）

- 不下载正片、不碰 DRM、不读登录态；
- 不长期存帧、不存拼图，只留文字索引与证据包；T2 临时帧送完即删；
- 默认不自动调模型；智能弹幕需要同时打开 `liveOn` + `smartOn`，且有每分钟/每场上限；
- 拿不到预览图/接口失败就如实降级为实时陪看，不假装"提前知道"；低置信度时宁可沉默。
