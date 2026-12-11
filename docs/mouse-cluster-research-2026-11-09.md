# 「鼠标集群」调研：windows-mcp 该不该换、换成什么

日期：2026-11-09
场景：小小鱼（桌宠）要能「看见屏幕 → 操作鼠标键盘」，主人嫌 windows-mcp 太大。

## 0. 一句话结论

- **windows-mcp 确实大**：装完 **219.4MB / 9,948 个文件**，常驻 **约 161MB 内存**；一次 Snapshot 0.6–1.2 秒、约 9k–32k 字，Screenshot 240–300ms、1.7MB base64。
- **你看到的「鼠标集群」= `vercel-labs/agent-desktop` 的 `--multi-agent` 光标 overlay**：每个 `--agent-id` 一个彩色光标，可同时移动、动作串行；核心是 **Accessibility Tree（辅助功能树）**，默认 **headless（不移动真实鼠标、不抢焦点）**。
- **对小小鱼最合适的是 agent-desktop**：19.7k star、Apache-2.0、Rust、2026-11-08 还在更新；npm 装完 **29.3MB**（含全平台二进制，Windows 单文件仅 **3.6MB**），MCP 进程实测 **11.4MB 内存**。它解决「太大」和「可视化」两个问题，而且 headless 从根上避免 Alt 卡住、抢焦点那类事故。
- **但不能全押它**：Accessibility Tree 对 Canvas / 游戏 / 自绘 UI 是瞎的（会 fail closed）。这类场景保留 `pet-grab.ps1` + 视觉模型兜底；日常软件用 agent-desktop。

## 1. 现状实测（本机，2026-11-09）

| 项目 | windows-mcp（当前） |
|---|---|
| 安装体积 | **219.4MB / 9,948 文件**（uv-python 59.1MB + uv-tools 158.4MB + bin） |
| 常驻内存 | python 主进程 **161.1MB** + launcher 4.1MB |
| 启动方式 | HTTP MCP `127.0.0.1:8943/mcp`，需要 token、端口、生命周期管家 |
| Snapshot | **608 / 822 / 1233ms**，文本 **32,175 字**（另一次 9,221 字） |
| Screenshot | **303 / 242 / 240ms**，base64 **1,739,320 字符**（约 1.3MB PNG） |
| DisplayInventory | 8 / 8 / 6ms |
| 问题 | 物理输入（会动真鼠标）、SendKeys 曾把 Alt 卡住、每步核对要 2 次 Snapshot，慢且费 token |

## 2. GitHub 候选对比

| 项目 | 类型 | 安装/运行体积 | Star | 维护 | 视觉/光标 | 结论 |
|---|---|---|---|---|---|---|
| **vercel-labs/agent-desktop** | Rust CLI + MCP，Accessibility Tree | npm **29.3MB**（全平台；Windows exe **3.6MB**），MCP 进程 **11.4MB** | **19,730** | 2026-11-08 活跃 | **有 cursor overlay，多 Agent 彩色光标，可用 PNG 自定义** | **推荐：先换它** |
| CursorTouch/Windows-MCP | Python MCP，UIA | 219.4MB / 161MB | 11,348 | 活跃 | 无（只有截图） | 现状，太重 |
| mrpulor-gh/nuphus-mcp | Rust 单文件 MCP | npm **30.7MB**（exe 16MB + onnx 14.7MB） | 333 | 2026-11-08 活跃 | 无多光标 | 备选；45 个工具 + PaddleOCR 模型，功能过剩 |
| AmrDab/clawdcursor | Node MCP，UIA + OCR | npm **8.0MB** | 407 | 2026-11-08 活跃 | 单个状态 pill，无多光标 | 亚军：比 agent-desktop 更轻、自带 OCR 和确认卡片；但没有「鼠标集群」 |
| zavora-ai/computer-use-mcp | Rust NAPI + Node | 实测装完 **61.2MB / 6,518 文件**（拖 playwright + anthropic SDK） | 91 | 2026-10-27 | 无 | 不算轻，放弃 |
| betrayzl/windows-computer-use-mcp | Rust NAPI MCP | 实测装完 **18.4MB / 3,670 文件**（本体 1.8MB） | 4 | 最后提交 **2026-05-03**，半年没动 | 无 | 太小众/停更，不建议 |
| DigitalDog1/desk-mcp | Node + PowerShell，UIA 优先 | 仓库 2.65MB，npm 未发布 | 8 | 2026-10-09 | 无 | 文本优先，不是视觉路线 |
| TideSparrow/computer-use-dsh | DSH 插件，PowerShell | 44KB | 3 | 2026-09-14 | 截图 | 每次动作起 PowerShell，实测抓屏 1.3–1.6 秒，太慢 |
| datuloar/dsh-computer-use-win | Node + C# 后端 | 301KB | 2 | 2026-10-19 | 有屏幕指示器 + ESC 停 | 交互设计值得借鉴，但小众 |
| pyautogui + mss + pynput | Python 库组合 | **2.1MB**（199 文件） | — | 成熟 | 需自己搭 | 截图 67–85ms，但 **DPI 陷阱**：本机 180% 缩放，进程不声明 DPI 时 GetSystemMetrics=1325×926、真实屏=2388×1668，点击会偏 1/3；且要另起 Python worker |
| nut.js / keysender | Node 原生库 | nut.js 28.7MB；keysender 装不上 | — | — | 无 | 不划算 |
| **PetHost 内置 C#** | 零依赖 | **+0MB** | — | 自维护 | 可做 | 最省，但要自己写 UIA/截图/输入，工作量大 |

### 2.1 agent-desktop 的关键事实（已在本机验证）

- `agent-desktop version` → 2.6 / 1.2.0 / windows x86_64。
- `status` → `accessibility: granted`，`screen_recording: not_required`，平台 windows。
- `session start --cursor --multi-agent` 成功；`cursor-overlay enable --agent-id xiaoyu --label 小小鱼 --fill #FF3B7B --image <whale.png>` 返回 `enabled:true`。
- `list-windows` **71–174ms**；`snapshot --app msedge -i` **603–694ms / 28.6KB JSON / 119 个 ref**；`screenshot --app msedge` **674ms / 86KB PNG**。
- MCP 模式 `agent-desktop mcp`：**67 个工具**，进程 **11.4MB**。
- 多 Agent 语义（官方文档原文）：`session start --cursor --multi-agent` 时，每个不同的 `--agent-id` 得到自己的光标；多个光标可以同时移动；真正占用物理鼠标的动作会排队串行。
- 光标 overlay 参数：`--image` 自定义 PNG、`--hotspot` 点击点、`--pointer-image` 悬停图、`--travel-ms` 移动时长、`--bow` 弧度、`--tremor` 手抖、`--size` 大小。**这就是把小小鱼画成鼠标指针的现成接口。**

### 2.2 踩到的坑（重要）

- `AGENT_DESKTOP_HOME` 放在 `%TEMP%` 下会报：`private file DACL grants an untrusted principal`。状态目录要放 **`%USERPROFILE%\.agent-desktop`** 这类用户私有目录；安装时别用共享/临时目录。
- `cursor-overlay enable` 返回成功不代表马上有光标；多 Agent 模式下光标在**第一次带 `--agent-id` 的动作**时才创建（官方测试脚本也是这么断言的）。
- `screenshot` 默认是 674ms；如果嫌慢，截图可以继续用 `pet-grab.ps1` 的 GDI 路径（本机 GDI 原始抓屏 34ms；PowerShell 进程冷启动 1.3 秒，所以要走常驻 C# 或 agent-desktop 内置）。
- Accessibility Tree 看不到 Canvas / 游戏画面；这些场景仍要截图 + 视觉模型。
- **Notepad 实测**：严格 headless 的 `type` 会被拒（`POLICY_DENIED: Target is not actionable`，因为经典 Edit 控件没有 UIA Text pattern）；但同一个控件 `available_actions` 有 `SetValue`，`set-value` **headless 成功**、中文读回一致。`--headed type` 也成功，并读回 `小小鱼测试中文123 ABC`。⇒ 任务机的 `Type` 适配顺序应是：`desktop_type` → `desktop_set_value` → `--headed type`，不要一上来就 headed。

## 3. 推荐架构

### 3.1 方案 A（推荐）：agent-desktop 当「手和眼」，windows-mcp 退居可选

```
桌宠页面 / DSH 插件 (Node)
        │  stdio MCP（无端口、无 token）
        ▼
agent-desktop mcp --session <sid> --agent-id xiaoyu
        │
        ├─ desktop_snapshot   → UIA 树 + @ref（不截图、不抢焦点）
        ├─ desktop_click      → 按 ref 语义点击（headless）
        ├─ desktop_type       → 按 ref 输入（支持中文，--stdin）
        ├─ desktop_press      → 组合键（headless，自动释放）
        ├─ desktop_launch     → 开软件
        ├─ desktop_list_windows / desktop_focus_window
        ├─ desktop_screenshot → 需要看图时（674ms / 86KB PNG）
        └─ cursor-overlay     → 小小鱼 PNG 光标 + 彩色涟漪
```

- **体积**：从 219.4MB → 29.3MB npm（或只带 Windows exe 3.6MB）；内存 161MB → 11.4MB。
- **安全**：默认 headless，不移动真实鼠标、不抢焦点；`press` 失败会释放按键，不会重演 Alt 卡住。
- **可视化**：`--multi-agent` 每个子 Agent 一个彩色光标；小小鱼用 `--image` 换成鲸鱼 PNG，`--label 小小鱼`，动作时自动画移动轨迹 + 点击涟漪。
- **接入改动**：
  1. `lib/pet-mcpsvc.mjs` → 新增 `lib/pet-agentdesktop.mjs`：管理 `agent-desktop mcp` 子进程（stdio），启动时 `session start --cursor --multi-agent`，插件关闭时 `session end`。
  2. `lib/pet-task.mjs`：把 `Screenshot/Snapshot/Click/Type/Scroll/Shortcut/App` 映射到 `desktop_*`；`Snapshot` 改成解析 agent-desktop 的 JSON 树并生成 ref 行；`Click/Type/Scroll` 接受 `ref`（由 Snapshot 行给出），不再用 `loc:[x,y]`。
  3. `lib/pet-verify.mjs`：新增 `parseAgentSnapshot(json)`（焦点窗口 / 窗口清单 / 元素指纹），保留旧 parser 兼容。
  4. 保留 `pet-grab.ps1` + `pet-vision` 作为 Canvas/游戏兜底；`petTask` 里加 `provider: 'agent-desktop' | 'windows-mcp'` 开关。
- **验收**：Notepad 打开→输入中文→读回文字→关闭；计算器 2+3=5；Edge 搜索一次；全程不移动真实鼠标、不抢焦点；中断后无按键残留；内存增量 <20MB。

### 3.2 方案 B（不推荐）：继续 windows-mcp，只加 agent-desktop 光标

双进程、双 MCP、双状态，体积不降，复杂度反升。除非一周内就要上线且不想改任务机。

### 3.3 方案 C（备选）：PetHost 内置原生键鼠

+0MB、34ms 抓屏、无外部依赖；但没有 Accessibility Tree 和多光标，得自己写 UIA/截图/输入，工作量大。适合以后把 agent-desktop 也省掉的长期方案。

## 4. 建议的落地顺序

1. **先做最小闭环（半天）**：安装 agent-desktop，`session start --cursor --multi-agent`，用小小鱼 PNG 做 `cursor-overlay enable`，手动跑 `snapshot → click → type` 验证 Windows 上光标/点击/中文输入都正常。
2. **接任务机（1 天）**：写 `pet-agentdesktop.mjs` + `pet-task` 适配层，保留 windows-mcp 开关；跑 Notepad/计算器/Edge 三条真机用例。
3. **切换默认 + 瘦身（半天）**：默认 provider 改 agent-desktop；windows-mcp 改成可选安装；面板显示「工具服务：内置（推荐）/ windows-mcp（兼容）」。
4. **补兜底（半天）**：Canvas/游戏场景继续走 `pet-grab.ps1` + 视觉模型；加「看不到 UI 树时自动截图」策略。

## 5. 能弹钢琴吗（本机实测）

先说结论：**单音旋律能弹，和弦/踏板/真正钢琴手感不行。**

| 方式 | 实测 | 折算 | 能不能弹 |
|---|---|---|---|
| `press` 批量（App 已聚焦，不带 `--headed`） | 20 个键 **161ms**（墙钟 249ms） | **约 8ms/键，125 键/秒** | 能弹单音旋律，节奏足够 |
| `mouse-click` 批量（`--headed`，坐标点琴键） | 20 次点击 **681ms**（墙钟 769ms） | **约 34ms/次，29 次/秒** | 能弹鼠标钢琴的单音旋律 |
| `press --headed`（每次重新聚焦） | 20 个键 **2,192ms** | 约 110ms/键 | 能弹，但慢，适合慢速 |
| `click`（UIA 语义点按钮） | 官方/实测约 400–800ms/次 | 1–2 次/秒 | 只能极慢单音，不算弹琴 |
| 和弦 / 延音 / 力度 | — | — | **不行**：`press` 只能是「修饰键 + 一个主键」，`key-down`/`key-up` 在 stateless 模式直接拒绝，无法同时按住 3 个音，也没有 MIDI velocity |

补充：
- `batch` 最多 64 个 entry，一个 batch 约 0.5–0.8 秒的快速音符；长曲要分段，段间有约 80–150ms 的进程启动间隙。
- `cursor-overlay` 每次动作约 +355ms；弹琴时必须关掉 overlay，或把「小小鱼游动」做成 PetHost 自己的动画层，不要让它挡住输入路径。
- 如果钢琴 App 是 Canvas/自绘键盘（UIA 看不到键），就用 `mouse-click` 批量点坐标；先截一张图定位每个键的中心，再按谱面批量点击。
- 如果真要「像钢琴家一样弹」：需要加一个 **native 演奏模式**（PetHost C# `SendInput` 的 keydown/keyup + 高精度计时，或直接 MIDI `midiOutShortMsg`）。agent-desktop 负责打开/定位钢琴 App 和视觉光标，演奏模式负责音符时序；这是两件事，不要混在一个 UIA 循环里。

## 6. 参考

- [vercel-labs/agent-desktop](https://github.com/vercel-labs/agent-desktop)（19.7k★，Apache-2.0）
- [agent-desktop MCP 指南](https://github.com/vercel-labs/agent-desktop/blob/main/apps/docs/content/docs/guides/mcp.mdx)
- [agent-desktop Sessions（`--multi-agent` 光标语义）](https://github.com/vercel-labs/agent-desktop/blob/main/apps/docs/content/docs/sessions.mdx)
- [agent-desktop Windows cursor overlay 文档](https://github.com/vercel-labs/agent-desktop/blob/main/skills/agent-desktop-windows/references/shell-and-overlay.md)
- [CursorTouch/Windows-MCP](https://github.com/CursorTouch/Windows-MCP)（当前方案）
- [mrpulor-gh/nuphus-mcp](https://github.com/mrpulor-gh/nuphus-mcp)（备选轻量 MCP）
- [AmrDab/clawdcursor](https://github.com/AmrDab/clawdcursor)（亚军：8MB，UIA+OCR，单光标）
