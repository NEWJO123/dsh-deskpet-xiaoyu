# Plan B：弹幕渲染层重写（Win32 原生分层窗口 + Direct2D）

> 日期：2026-11-14
> 起因：主人「卡，而且现在弹幕有bug，弹幕不能像看视频一样流畅」+「鼠标一动 B 站控制栏就闪」
> 目标：**弹幕像 B 站一样流畅 + 鼠标完全穿透（和退出桌宠时一样）**

---

## 1. 现状盘点

### 1.1 当前架构

```
danmaku.html（WebView2 页面，32×32 隐藏控制器）
   │  postMessage: dm:spawn / dm:clear / dm:effect
   ▼
DanmakuNativeSpawn()          入队（最多 600 条）
   ▼
DanmakuNativeDrain()          轨道分配（24 轨 × 最多 3 条 = 72 条在飞）
   ▼
BuildDanmakuTextVisual()      每条弹幕 = 1 个 Grid + 5 个 TextBlock（主字 + 4 向阴影）
   ▼
DanmakuCanvas（WPF Canvas）   每条弹幕一个 DoubleAnimation 驱动 TranslateTransform.X
   ▼
DWM 玻璃窗口（AllowsTransparency=false）+ SetWindowRgn 32×32 跟随洞
```

### 1.2 卡顿根因（代码层）

| # | 问题 | 证据/位置 |
|---|---|---|
| 1 | 每条弹幕 5 个 TextBlock，WPF 布局/测量/栅格化全在 UI 线程 | `BuildDanmakuTextVisual`（2026-11-13 已加 BitmapCache 缓解，但没除根） |
| 2 | 每条弹幕一个 `DoubleAnimation`，几十条同时跑，WPF 动画时钟在 UI 线程 | `DanmakuNativeDrain` 滚动分支 |
| 3 | 轨道释放用「整条飞完」时间戳，吞吐受 duration 限制（9 秒 duration ⇒ 同轨 9 秒才完全释放） | `DanmakuNativeLaneFree = now + duration` |
| 4 | `DanmakuNativeDrain` 一次只放 1 条（2026-11-12 反「齐发」改动），积压时延迟越滚越大 | `break` 在循环末尾 |
| 5 | 特效层粒子（shield/ocean/blood/climb/sand）也是 WPF Ellipse，≤120 个 | `DanmakuNativeEffect` |
| 6 | 鼠标穿透靠 32×32 洞跟着光标走，鼠标移动事件断续漏给播放器 | `UpdateDanmakuClickThroughRegion` |

### 1.3 要保留的行为（不能丢）

- 四种形态：`scroll`（滚动）/ `top`（顶部固定）/ `bottom`（底部固定）/ `pop`（随机位置缩放）
- 参数：文字、颜色、字号（10~80）、持续时间（1~30s）、固定停留 holdMs、密度（high/shield）
- 五种特效：shield / ocean / blood / climb / sand
- 数据源：`danmaku.html` 页面控制器完全不动（只换渲染端）
- 清屏：`dm:clear` → `DanmakuNativeClear`

---

## 2. Plan B 技术方案

### 2.1 总体架构

```
danmaku.html（WebView2 页面，独立隐藏窗口）
   │  postMessage: dm:spawn / dm:clear / dm:effect
   ▼
DanmakuEngine（新，纯数据调度）
   ├─ 队列 / 轨道分配 / 生命周期（沿用现有逻辑，修吞吐）
   ▼
DanmakuRenderer（新，Direct2D + DirectWrite）
   ├─ 每条弹幕一个 IDWriteTextLayout（创建一次，缓存）
   ├─ 每帧计算位置（自维护时钟）
   ├─ 渲染到 32bpp ARGB 位图（Direct2D WIC bitmap render target）
   ▼
UpdateLayeredWindow（脏矩形提交）
   ▼
Win32 分层窗口（WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TOPMOST）
```

### 2.2 窗口层

- `CreateWindowEx(WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TOPMOST, WS_POPUP)`
- 尺寸：工作区物理像素（2388×1668 @ 173 DPI）
- **鼠标穿透**：`WS_EX_LAYERED + WS_EX_TRANSPARENT` —— 微软官方文档明确：整个窗口鼠标事件穿透到下层，**与退出桌宠时完全一致**
- 不再需要：`SetWindowRgn`、32×32 洞、30ms 定时器、`WM_NCHITTEST` 钩子

### 2.3 渲染层

| 项 | 方案 |
|---|---|
| API | Direct2D 1.0 + DirectWrite（Windows 7+ 自带） |
| 渲染目标 | `IWICBitmap`（32bpp PBGRA，预乘 alpha），`ID2D1Factory::CreateWicBitmapRenderTarget` |
| 文字 | `IDWriteTextLayout` 每条弹幕创建一次；字体 Microsoft YaHei UI Bold |
| 阴影 | Direct2D 画 4 次偏移文字（黑），再画主文字（彩色）——和现在视觉一致，但只画一次布局 |
| 抗锯齿 | `D2D1_TEXT_ANTIALIAS_MODE_GRAYSCALE`（透明背景必须灰度，不能用 ClearType） |
| 提交 | `UpdateLayeredWindowIndirect` + `prcDirty` 脏矩形（只提交变化区域） |
| 动画 | `CompositionTarget.Rendering`（WPF 每帧回调，约 60Hz）或 `QueryPerformanceCounter` 自算 delta |
| 帧率 | 目标 60fps；掉帧时自动降到 30fps（不卡顿优先） |

### 2.4 性能设计

1. **文字缓存**：每条弹幕的 `IDWriteTextLayout` 只创建一次，之后每帧只改变绘制原点。
2. **脏矩形**：每帧合并所有弹幕的包围盒（当前帧 ∪ 上一帧），只重绘这些区域；全屏空白区域不动。
3. **批量绘制**：同一帧所有弹幕在一个 `BeginDraw/EndDraw` 里画完。
4. **弹幕上限**：同时最多 120 条（可配置），超出排队/丢弃。
5. **特效粒子**：Direct2D 画圆点/线条，不再创建 UI 元素。
6. **零 GC**：渲染循环内不分配新对象（复用 `D2D1_RECT_F`、`RawRectF` 等结构）。

### 2.5 数据流改造

- `DanmakuNativeSpawn` 保留（入队），`DanmakuNativeDrain` 的「分配轨道」逻辑保留并修吞吐：
  - 去掉「一次只放 1 条」的 `break`，改为「每帧最多放 N 条（默认 3）」，避免积压。
  - `LaneFree` 改为「预计离开时间」，用实际速度计算，不写死 duration。
- `BuildDanmakuTextVisual` / `DanmakuCanvas.Children` 全部删除，换成 `DanmakuRenderer.Add(item)`。
- `DanmakuNativeEffect` 改为 `DanmakuRenderer.AddEffect(type, intensity, duration)`。
- WebView2 控制器从弹幕窗口拆出来：独立的 1×1 隐藏窗口（普通 WPF 窗口，不透明），只跑 `danmaku.html`。

---

## 3. 技术选型对比（2026-11-14 全网调研后修订）

### 3.1 调研确认的硬约束

1. **穿透机制（官方文档）**：只有 `WS_EX_LAYERED + WS_EX_TRANSPARENT` 才能保证跨进程整窗鼠标穿透。原文：「if the layered window has the WS_EX_TRANSPARENT extended window style, the shape of the layered window will be ignored and the mouse events will be passed to other windows underneath the layered window.」——[Microsoft Learn: Window Features](https://learn.microsoft.com/en-us/windows/win32/winmsg/window-features)
2. **DWM 玻璃窗口做不到穿透**：StackOverflow 实测「DwmExtendFrameIntoClientArea() ... WS_EX_TRANSPARENT no longer works」——[#79409658](https://stackoverflow.com/questions/79409658/control-a-windows-alpha-blending-and-events-transparency-in-win-api-and-direct)。这就是现在只能挖洞的根本原因。
3. **UpdateLayeredWindow 窗口不能有子控件**：控件不会显示——[#10202130](https://stackoverflow.com/questions/10202130/how-draw-a-control-over-a-ws-ex-layered-form)。⇒ WebView2 控制器必须拆到独立窗口。
4. **UpdateLayeredWindow 支持脏矩形**：`UpdateLayeredWindowIndirect` 的 `prcDirty` 可只提交变化区域——[#10064290](https://stackoverflow.com/questions/10064290/using-updatelayeredwindow-on-a-region-of-a-window)。
5. **GDI+ 在 layered window 上画文字有 alpha bug**（字体处出现透明洞）——[#5647322](https://stackoverflow.com/questions/5647322/gdi-font-rendering-especially-in-layered-windows)。⇒ 不能用 GDI+，必须 Direct2D/DirectWrite。
6. **DirectComposition**：Windows 8+，GPU 合成、独立于 UI 线程、高帧率——[Microsoft Learn: DirectComposition](https://learn.microsoft.com/en-us/windows/win32/directcomp/directcomposition-portal)。但 COM interop 复杂度最高，且 Windows 10 起官方推荐 Windows.UI.Composition（桌面端调用更麻烦）。
7. **桌面宠物类参考**：Shimeji 系（[Shijima-Qt](https://github.com/pixelomer/Shijima-Qt)）采用「每角色一个 layered 小窗口 + 移动窗口」的方式；说明「小窗口移动」路线可行，但弹幕条数多时窗口数量是负担。

### 3.2 方案对比（全量候选，含淘汰原因）

| # | 方案 | 渲染 | 穿透 | 性能 | 可行性 |
|---|---|---|---|---|---|
| 1 | 现状：WPF Canvas + TextBlock + DoubleAnimation | WPF | 洞（断续） | 差（当前卡顿源头） | 已淘汰 |
| 2 | Plan A：WPF AllowsTransparency + WS_EX_TRANSPARENT | WPF | ✅ 整窗穿透 | 中（WPF 动画管线仍是瓶颈，弹幕多了照样卡） | 只能解决鼠标，不解决流畅 |
| 3 | **Plan B1：全屏 + Direct2D + UpdateLayeredWindow** | Direct2D 软件 | ✅ 官方保证 | ⚠️ **官方文档：「UpdateLayeredWindow always updates the entire window」「the layered window should be as small as possible」——全屏 2388×1668×4B≈16MB，每帧全量提交，60fps≈1GB/s，性能存疑** | 穿透最稳，性能存疑 |
| 4 | **Plan B2：全屏 + Direct2D + DirectComposition + D3D11** | Direct2D GPU | ⚠️ 需实测（DComp 窗口 + WS_EX_LAYERED\|WS_EX_TRANSPARENT） | ✅ **官方：「high-performance bitmap composition engine that uses hardware-accelerated graphics to achieve high frame rates」「dedicated thread ... can never starve the UI thread」** | **性能最优，工作量最大** |
| 5 | B3：每条弹幕一个小 layered 窗口（Shimeji 风格） | DirectWrite 画一次 | ✅ 官方保证 | ✅ 符合「窗口尽可能小」；但最多 72 个 topmost 窗口，**会破坏现有层级管理**（桌宠/鲸鱼/弹幕层已多层 topmost，刚修过层级问题） | 窗口管理风险高 |
| 6 | WebView2 Composition Controller（Chromium 渲染） | Chromium | — | 高 | ❌ **.NET Framework 不支持**（需 .NET Core，StackOverflow 明确说明） |
| 7 | WebView2 普通控件 + WPF 透明窗口 | Chromium | ❌ airspace 问题（不透明方块） | — | 已踩过，不可行 |
| 8 | Win2D | Direct2D（WinRT） | — | 高 | ❌ 需 WinRT/Windows.winmd，csc + .NET Framework 4.0 编译麻烦 |
| 9 | SkiaSharp | Skia（CPU） | ✅（同 layered） | 中高（CPU 文字渲染） | 需 NuGet + native dll，收益不比 Direct2D 明显 |
| 10 | Windows.UI.Composition（WinRT） | GPU | — | 最高 | ❌ C# 5 + .NET Framework 需手写 WinRT interop，比 DComp 还复杂 |
| 11 | Electron 透明窗口 | Chromium | — | 高 | ❌ 多一个完整浏览器进程，太重 |
| 12 | GDI+ + layered | GDI+ | ✅ | 中 | ❌ 字体 alpha bug（透明洞），官方文档外实测确认 |

### 3.3 修订后的推荐（调研后第二次修订）

**主方案改为 B2：DirectComposition + Direct2D + D3D11。**

理由（全部来自微软官方文档原文）：

- **DirectComposition**：「high-performance bitmap composition engine that uses hardware-accelerated graphics to achieve high frame rates, resulting in smooth and consistent panning, scrolling, and animations of complex content. Because it operates on a dedicated thread that is separate from the thread used to render the application UI, DirectComposition can never "starve" the UI thread」——[Why use DirectComposition](https://learn.microsoft.com/en-us/windows/win32/directcomp/why-use-directcomposition-)
- **UpdateLayeredWindow 的硬伤**：「UpdateLayeredWindow always updates the entire window」「For best drawing performance ... the layered window should be as small as possible」——[UpdateLayeredWindow 文档](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-updatelayeredwindow)。全屏 16MB/帧的全量提交，正是"看起来流畅"的敌人。

**风险与兜底**：
- B2 唯一的未知项是**穿透**：DirectComposition 窗口（`WS_EX_NOREDIRECTIONBITMAP` 或 `WS_EX_LAYERED | WS_EX_TRANSPARENT`）的鼠标穿透需要实测。**阶段 0 原型必须第一项验证这个。**
- 如果 B2 穿透不行 → 回退 B3（每弹幕一窗口，符合「窗口尽可能小」），或者 B1（穿透稳但可能降帧）。
- 阶段 0 同时做 B2 和 B1 两个最小原型，用实测数据选，不靠猜。

---

## 4. 分阶段实施

### 阶段 0：基线测量 + 双原型对比（1~2 天）

**任务**
1. 记录当前弹幕性能基线：开满屏弹幕时 PetHost CPU/GPU、帧率、弹幕延迟（页面发→上屏）。
2. **原型 A（B2）**：DirectComposition + Direct2D + D3D11，全屏窗口，72 条滚动文字（模拟真实弹幕）。
3. **原型 B（B1）**：UpdateLayeredWindow + Direct2D（WIC bitmap），全屏窗口，同样 72 条。
4. 两个原型都验：
   - 鼠标穿透：盖在 B 站上，移动鼠标控制栏行为 = 退出桌宠；点击/拖进度条/滚轮正常
   - 性能：帧率、CPU、GPU 占用
   - 视觉：文字清晰度、颜色、阴影
5. 用实测数据选主方案（不猜）。

**验收**：至少一个原型达到「B 站鼠标行为完全正常 + 72 条弹幕稳定 60fps + CPU < 10%」。

### 阶段 1：渲染引擎核心（2 天）

**任务**
1. `DanmakuRenderer.cs`：窗口创建、Direct2D 初始化、WIC bitmap、UpdateLayeredWindow。
2. 文字渲染：DirectWrite TextLayout 缓存、4 向阴影、颜色/字号。
3. 动画：滚动（匀速从右到左）、固定（淡入-停留-淡出）、pop（缩放）。
4. 脏矩形合并与提交。
5. 单元测试：位置计算、生命周期、边界（窗口缩放/DPI 变化）。

**验收**：渲染器独立测试通过；四种形态视觉与现在一致。

### 阶段 2：接入数据流（2 天）

**任务**
1. 替换 `DanmakuNativeSpawn/Drain` 的渲染部分。
2. 修吞吐：每帧最多放 3 条、轨道释放按实际速度。
3. WebView2 控制器拆独立隐藏窗口。
4. 删除 `BuildDanmakuTextVisual`、`DanmakuCanvas`、`DanmakuNativeItems`。
5. 删除整套洞逻辑（`SetWindowRgn`、定时器、`DanmakuPointOverText`）。

**验收**：真实弹幕流（B 站视频/电影模式）跑 30 分钟不卡、不丢、不重叠。

### 阶段 3：特效迁移（1 天）

**任务**
1. `DanmakuNativeEffect` 五种特效用 Direct2D 重写（粒子圆点/线条）。
2. 粒子上限 ≤120，生命周期管理。

**验收**：五种特效视觉与现在一致，无掉帧。

### 阶段 4：开关 + 回归（1 天）

**任务**
1. 配置 `danmakuRenderer: "wpf" | "d2d"`（默认 `d2d`，可一键回 `wpf`）。
2. 保留旧渲染代码到开关后面（不删，回退用）。
3. 全量回归：`selfcheck.mjs`、`pet-host-render-guard-test.mjs`、弹幕相关测试。
4. 真机验收：B 站视频、电影模式、全屏弹幕、鼠标操作。

**验收**：所有测试绿；主人验收「流畅 + 鼠标正常」。

---

## 5. 风险与应对

| 风险 | 概率 | 影响 | 应对 |
|---|---|---|---|
| Direct2D 软件渲染 60fps 不够 | 中 | 卡顿 | 上 B2（DirectComposition） |
| 手写 COM interop 出错（接口定义/调用约定） | 中 | 崩溃/黑屏 | 阶段 0 原型先验证；小步提交；每步可回退 |
| `UpdateLayeredWindow` 全屏提交带宽 | 中 | 掉帧 | 脏矩形；限制弹幕数；必要时降 30fps |
| WebView2 拆窗口后页面节流 | 低 | 弹幕断流 | 独立窗口保持 visible + `--disable-background-timer-throttling` |
| 字体渲染与 WPF 视觉差异 | 低 | 观感变化 | DirectWrite 灰度抗锯齿；字重/字号对齐 |
| DPI 缩放（173）坐标错位 | 中 | 弹幕位置偏 | 全部用物理像素；启动时按 `PxPerDip()` 校准 |
| 旧代码回退不干净 | 低 | 无法回退 | 开关保留两套实现；阶段 4 专门测回退 |

---

## 6. 测试计划

### 6.1 功能测试
- 四种形态：scroll / top / bottom / pop 各 20 条，位置、速度、淡入淡出正确
- 颜色：白/红/蓝/绿/黄 + 自定义 hex
- 字号：10 / 24 / 40 / 80
- 密度：low / high / shield
- 特效：五种各跑一次
- 清屏：dm:clear 后 0 条残留

### 6.2 性能测试
- 空载：CPU < 1%
- 72 条滚动：60fps，CPU < 10%，GPU < 20%
- 120 条极限：≥ 45fps
- 连续 2 小时：内存无增长（±50MB 内）

### 6.3 穿透测试（核心）
- 鼠标在视频画面中间任意移动 → B 站控制栏行为 = 退出桌宠时
- 点击暂停/播放/进度条/音量 → 正常
- 拖进度条 → 正常
- 滚轮 → 正常
- 右键 → 正常
- DSH 面板点击 → 正常

### 6.4 兼容测试
- DPI 100% / 150% / 180%
- 单屏 / 多屏
- B 站网页视频 / 全屏视频 / 电影模式

---

## 7. 工期估算

| 阶段 | 工期 | 可交付 |
|---|---|---|
| 0 基线 + 原型 | 1 天 | 原型 exe + 性能报告 |
| 1 渲染引擎 | 2 天 | 独立渲染器 |
| 2 数据流接入 | 2 天 | 真实弹幕可用 |
| 3 特效 | 1 天 | 特效完整 |
| 4 开关 + 回归 | 1 天 | 可发布版本 |
| **合计** | **7 天** | |

> 注：如果 B1 性能不达标转 B2，追加 2-3 天。

---

## 8. 回退方案

- 配置开关 `danmakuRenderer: "wpf"` 一键回旧渲染（旧代码保留，不删）。
- PetHost 二进制保留 `PetHost.exe.bak`（构建脚本自动备份）。
- 每次阶段提交独立 commit，出问题 `git revert` 单个阶段。

---

## 9. 调研结论与待确认

### 9.1 调研结论

- **全量候选 12 种，逐一核对后：B2（DirectComposition + Direct2D + D3D11）是性能最优解。** 官方文档明确：GPU 合成、独立线程、高帧率、不会饿死 UI 线程。
- **B1（UpdateLayeredWindow）有官方硬伤**：「always updates the entire window」+「窗口应该尽可能小」——全屏 16MB/帧全量提交，只能做穿透兜底，不做主方案。
- **B3（每弹幕一窗口）符合「窗口尽可能小」**，但 72 个 topmost 窗口会破坏现有层级管理（桌宠/鲸鱼/弹幕层已多层 topmost，刚修过层级问题），不采用。
- **穿透机制唯一可靠解**：`WS_EX_LAYERED + WS_EX_TRANSPARENT`（官方文档明确）；DComp 窗口的穿透是 B2 唯一未知项，阶段 0 第一优先验证。
- **淘汰项**：WPF（卡）、GDI+（字体 alpha bug）、WebView2 Composition（需 .NET Core）、Win2D（需 WinRT）、Windows.UI.Composition（C# 5 难）、Electron（太重）、SkiaSharp（收益不明显）。
- **SharpDX 已停止维护（2021 归档）**；Vortice.Windows 是活跃继任者但面向 netstandard，csc v4.0 引用麻烦。**建议手写 COM interop（零依赖）**，所有接口定义逐个对照 Microsoft Learn 文档核对。

### 9.2 待主人确认

1. **主方案改为 B2（DirectComposition）**，B1 作为穿透兜底——是否同意？
2. 是否接受**手写 COM interop**（零第三方依赖，工作量大但可控）？还是允许引入 SharpDX/Vortice？
3. 阶段 0 双原型（B2/B1 各一个最小 demo）先给你看实测数据，再决定主方案——是否同意这个节奏？
