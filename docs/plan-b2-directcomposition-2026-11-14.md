# Plan B2 详细规划：DirectComposition + Direct2D 弹幕渲染层

> 日期：2026-11-14
> 目标：**弹幕像 B 站一样流畅（60fps）+ 鼠标完全穿透（和退出桌宠时一样）**
> 结论依据：DirectComposition 官方定位「high-performance bitmap composition engine, hardware-accelerated, high frame rates, dedicated thread separate from UI thread」

---

## 0. 一句话架构

**一个 Win32 分层窗口 + D3D11 交换链 + DirectComposition 合成树 + Direct2D 绘制弹幕 + DirectWrite 排版文字，动画交给 DWM 的独立合成线程。**

```
┌─────────────────────────────────────────────────────────┐
│ Win32 窗口（WS_EX_LAYERED | WS_EX_TRANSPARENT | TOPMOST）│
│  ├─ D3D11 Device / DXGI SwapChain（B8G8R8A8, 双缓冲）    │
│  ├─ DirectComposition Device → Target(HWND) → Visual     │
│  │    └─ Visual content = SwapChain / CompositionSurface│
│  └─ Direct2D DeviceContext（渲染到 swap chain surface）  │
│       ├─ DirectWrite TextLayout（每条弹幕缓存）          │
│       └─ 每帧：清屏 → 画 72 条弹幕 → Present → Commit  │
└─────────────────────────────────────────────────────────┘
```

---

## 1. 技术栈与运行环境

| 组件 | 版本/要求 | 说明 |
|---|---|---|
| OS | Windows 10/11 | DirectComposition 需 Windows 8+ |
| 编译器 | csc.exe v4.0.30319（C# 5） | 现有 build-host.ps1 |
| .NET | Framework 4.8（Win10/11 自带） | 现有 PetHost 运行环境 |
| D3D11 | d3d11.dll（系统自带） | 硬件设备 + WARP 兜底 |
| DXGI | dxgi.dll（系统自带） | `CreateSwapChainForComposition` 需 Win8+ |
| DirectComposition | dcomp.dll（系统自带） | `DCompositionCreateDevice` |
| Direct2D | d2d1.dll（系统自带） | Direct2D 1.0/1.1 |
| DirectWrite | dwrite.dll（系统自带） | 文字排版 |
| 第三方依赖 | **无** | 全部 P/Invoke + 手写 COM interop |

---

## 2. 窗口与鼠标穿透（最大风险项，阶段 0 第一优先验证）

### 2.1 窗口样式候选

| 方案 | 样式 | 预期 | 验证优先级 |
|---|---|---|---|
| **W1** | `WS_EX_LAYERED \| WS_EX_TRANSPARENT \| WS_EX_TOOLWINDOW \| WS_EX_NOACTIVATE \| WS_EX_TOPMOST` + `SetLayeredWindowAttributes(hwnd, 0, 255, LWA_ALPHA)` | 穿透有官方文档保证；DComp 内容能否显示需验证 | ★★★ 第一优先 |
| W2 | `WS_EX_NOREDIRECTIONBITMAP \| WS_EX_TRANSPARENT \| WS_EX_TOOLWINDOW \| WS_EX_NOACTIVATE \| WS_EX_TOPMOST` | DComp 标准窗口；穿透是否跨进程有效需验证 | ★★ 备选 |
| W3 | `WS_EX_LAYERED \| WS_EX_TRANSPARENT` + 不用 DComp（回退 B1） | 穿透 100% 可靠，性能打折 | 兜底 |

### 2.2 验证方法（阶段 0 必做）

写一个 20 行的最小 demo：全屏窗口 + DComp 画一个红色方块，盖在 B 站视频上：
1. 鼠标在方块上移动 → B 站控制栏是否正常（= 穿透成功）
2. 点击方块 → 是否点到 B 站（= 穿透成功）
3. 观察方块是否正常显示（= DComp 渲染成功）

### 2.3 如果 W1 不行
- 试 W2（`WS_EX_NOREDIRECTIONBITMAP`）
- 都不行 → 回退 B1（`WS_EX_LAYERED | WS_EX_TRANSPARENT` + UpdateLayeredWindow），性能风险用「每弹幕一窗口」B3 补

---

## 3. D3D11 / DXGI 初始化（代码级步骤）

```csharp
// 1. 创建 D3D11 设备（BGRA 支持，硬件优先，WARP 兜底）
D3D11CreateDevice(
    null, D3D_DRIVER_TYPE_HARDWARE, IntPtr.Zero,
    D3D11_CREATE_DEVICE_BGRA_SUPPORT,
    null, 0, D3D11_SDK_VERSION,
    out ID3D11Device device, out D3D_FEATURE_LEVEL level, out ID3D11DeviceContext ctx);

// 2. 拿 DXGI 设备/适配器/工厂
device.QueryInterface(out IDXGIDevice dxgiDevice);
dxgiDevice.GetAdapter(out IDXGIAdapter adapter);
adapter.GetParent(out IDXGIFactory2 factory);

// 3. 创建 composition swap chain（关键：不能绑定 HWND）
var desc = new DXGI_SWAP_CHAIN_DESC1 {
    Width = screenW, Height = screenH,
    Format = DXGI_FORMAT_B8G8R8A8_UNORM,
    SampleDesc = { Count = 1 },
    BufferUsage = DXGI_USAGE_RENDER_TARGET_OUTPUT,
    BufferCount = 2,
    SwapEffect = DXGI_SWAP_EFFECT_FLIP_SEQUENTIAL,
    AlphaMode = DXGI_ALPHA_MODE_PREMULTIPLIED   // 必须有 alpha
};
factory.CreateSwapChainForComposition(device, ref desc, null, out IDXGISwapChain1 swapChain);

// 4. 拿 back buffer 给 D2D
swapChain.GetBuffer(0, out IDXGISurface surface);

// 5. Direct2D 设备上下文
D2D1CreateFactory(D2D1_FACTORY_TYPE_SINGLE_THREADED, out ID2D1Factory1 d2dFactory);
d2dFactory.CreateDevice(dxgiDevice, out ID2D1Device d2dDevice);
d2dDevice.CreateDeviceContext(D2D1_DEVICE_CONTEXT_OPTIONS_NONE, out ID2D1DeviceContext d2dCtx);
d2dCtx.CreateBitmapFromDxgiSurface(surface, new D2D1_BITMAP_PROPERTIES1 {
    PixelFormat = { Format = DXGI_FORMAT_B8G8R8A8_UNORM, AlphaMode = D2D1_ALPHA_MODE_PREMULTIPLIED },
    BitmapOptions = D2D1_BITMAP_OPTIONS_TARGET | D2D1_BITMAP_OPTIONS_CANNOT_DRAW
}, out ID2D1Bitmap1 targetBitmap);
d2dCtx.SetTarget(targetBitmap);
```

---

## 4. DirectComposition 合成树

```csharp
// 1. 创建设备（从 DXGI 设备）
DCompositionCreateDevice(dxgiDevice, __uuidof(IDCompositionDevice), out IDCompositionDevice dcomp);

// 2. 创建 HWND 目标 + 根 visual
dcomp.CreateTargetForHwnd(hwnd, TRUE /*topmost*/, out IDCompositionTarget target);
dcomp.CreateVisual(out IDCompositionVisual rootVisual);
target.SetRoot(rootVisual);

// 3. 把 swap chain 作为 visual 内容
rootVisual.SetContent(swapChain);
dcomp.Commit();
```

**渲染循环**：

```csharp
// 每帧（CompositionTarget.Rendering 或 DispatcherTimer 16ms）
d2dCtx.BeginDraw();
d2dCtx.Clear(new D2D1_COLOR_F { A = 0, R = 0, G = 0, B = 0 });   // 全透明
foreach (var item in activeItems)
    DrawDanmaku(d2dCtx, item);   // DrawTextLayout 4 向阴影 + 主字
d2dCtx.EndDraw();
swapChain.Present(1, 0);          // vsync
```

> 说明：单 swap chain + 每帧重绘，是 B2 的「基础版」。如果 60fps 不够，升级「增强版」——每条弹幕一个 `IDCompositionSurface` + `IDCompositionVisual` + DComp 动画（见 §7.3）。

---

## 5. Direct2D / DirectWrite 文字渲染

### 5.1 字体与样式
- 字族：`Microsoft YaHei UI`（fallback `Microsoft YaHei`），Bold
- 字号：10~80（沿用现有参数）
- 颜色：`#RRGGBB` 转 `D2D1_COLOR_F`
- 抗锯齿：`D2D1_TEXT_ANTIALIAS_MODE_GRAYSCALE`（透明背景不能用 ClearType）
- 阴影：4 向偏移黑字（偏移量 = max(1.2, min(2.2, fontSize/16))），再画主字

### 5.2 TextLayout 缓存
```csharp
// 每条弹幕只创建一次
dwriteFactory.CreateTextLayout(text, text.Length, textFormat, maxWidth, maxHeight, out IDWriteTextLayout layout);
// 之后每帧只 DrawTextLayout(layout, origin, brush)
```
- `IDWriteTextFormat` 按字号缓存（Dictionary<float, IDWriteTextFormat>），避免每条弹幕创建
- `IDWriteTextLayout` 随弹幕销毁释放

### 5.3 绘制一条弹幕
```csharp
void DrawDanmaku(ID2D1DeviceContext ctx, DanmakuItem it)
{
    ctx.DrawTextLayout(new D2D1_POINT_2F(it.X - s, it.Y), it.Layout, shadowBrush);
    ctx.DrawTextLayout(new D2D1_POINT_2F(it.X + s, it.Y), it.Layout, shadowBrush);
    ctx.DrawTextLayout(new D2D1_POINT_2F(it.X, it.Y - s), it.Layout, shadowBrush);
    ctx.DrawTextLayout(new D2D1_POINT_2F(it.X, it.Y + s), it.Layout, shadowBrush);
    ctx.DrawTextLayout(new D2D1_POINT_2F(it.X, it.Y), it.Layout, it.Brush);
}
```
- `shadowBrush` 黑色 0.95 不透明
- `it.Brush` 按颜色缓存（Dictionary<uint, ID2D1SolidColorBrush>）

---

## 6. 弹幕数据结构与调度

### 6.1 数据结构（沿用现有字段）
```csharp
class DanmakuItem
{
    string Text;
    uint Color;              // 0xRRGGBB
    float FontSize;
    double DurationMs;
    string Form;             // scroll | top | bottom | pop
    double HoldMs;
    int Lane;                // -1 = 自动
    IDWriteTextLayout Layout; // 缓存
    ID2D1SolidColorBrush Brush;
    float TextW, TextH;
    // 运行时
    double StartMs, X, Y, Opacity, Scale;
    bool Alive;
}
```

### 6.2 调度
- 保留现有 `DanmakuNativeSpawn` 入队 + `DanmakuNativeDrain` 轨道分配逻辑（已验证的轨道/密度算法不动）
- 只把「创建 WPF 元素 + DoubleAnimation」换成「创建 DanmakuItem + 计算初始位置」
- 轨道释放时间：按实际速度计算 `duration`，不写死

### 6.3 动画计算（每帧）
```csharp
double t = (nowMs - item.StartMs) / item.DurationMs;  // 0..1
if (form == "scroll")
    item.X = screenW - t * (screenW + item.TextW + 80);
else if (form == "top" || form == "bottom")
    item.Opacity = FadeCurve(t, holdMs);   // 淡入-停留-淡出
else if (form == "pop")
    item.Scale = PopCurve(t, holdMs);
```
- 位置用 `double`，最后转 float
- `CompositionTarget.Rendering` 提供帧回调，用 `Stopwatch` 算 delta

### 6.4 性能优化
- **零分配**：渲染循环内不 new（预分配数组、复用 RectF）
- **文字缓存**：TextLayout 只创建一次
- **颜色缓存**：Brush 按颜色复用
- **弹幕上限**：同时最多 120 条
- **降级**：帧率 < 45fps 持续 2 秒 → 自动降到 30fps 渲染（视觉仍平滑）

---

## 7. 线程模型

### 7.1 基础版（阶段 1）
- 全部在 PetHost 的 WPF UI 线程（`CompositionTarget.Rendering`）
- D2D/D3D 调用很快（GPU 提交），每帧 < 2ms
- 风险：UI 线程忙时掉帧

### 7.2 增强版（阶段 2，可选）
- 独立渲染线程（Thread + 自己的消息循环 + `SetTimer` 或 `WaitForSingleObject` 16ms）
- D3D11 设备创建时 `D3D11_CREATE_DEVICE_SINGLETHREADED` 不能加，用多线程保护
- DComp 独立于 UI 线程（官方卖点）
- 风险：线程同步复杂

### 7.3 终极版（阶段 3，如果基础版不够）
**每条弹幕一个 `IDCompositionSurface` + `IDCompositionVisual` + DComp 动画**：
- 弹幕创建时：`dcomp.CreateSurface(w, h, B8G8R8A8, PREMULTIPLIED, &surface)` → `surface.BeginDraw` 画文字 → `EndDraw` → `visual.SetContent(surface)` → `visual.SetOffsetX(animation)` → `Commit`
- 动画由 DWM 独立线程插值，**渲染线程零负担**
- 72 条弹幕 = 72 个 surface（每个约 300×40×4 = 48KB，共 3.4MB）
- 这是 DComp 的最强形态，也是「像看视频一样流畅」的终极保证
- 复杂度最高，作为阶段 3 的升级项

---

## 8. 代码文件结构

```
tools/pet-host/
├── PetHost.cs                 # 现有，改：DanmakuNativeSpawn/Drain 转发到新渲染器
├── DanmakuOverlayB2.cs        # 新增：窗口 + D3D11 + DComp + D2D 渲染器（~1200 行）
├── DanmakuInterop.cs          # 新增：COM 接口定义 + P/Invoke（~600 行）
└── build-host.ps1             # 改：编译时加入两个新 .cs
```

### 8.1 DanmakuInterop.cs 接口清单

| 接口 | 用途 | 方法数 |
|---|---|---|
| `ID3D11Device` / `ID3D11DeviceContext` | D3D 设备 | ~10 |
| `IDXGIDevice` / `IDXGIAdapter` / `IDXGIFactory2` / `IDXGISwapChain1` / `IDXGISurface` | DXGI | ~15 |
| `IDCompositionDevice` / `IDCompositionTarget` / `IDCompositionVisual` / `IDCompositionSurface` / `IDCompositionAnimation` | DComp | ~20 |
| `ID2D1Factory1` / `ID2D1Device` / `ID2D1DeviceContext` / `ID2D1Bitmap1` / `ID2D1SolidColorBrush` | D2D | ~20 |
| `IDWriteFactory` / `IDWriteTextFormat` / `IDWriteTextLayout` | DirectWrite | ~10 |

**注意**：所有接口方法必须按 vtable 顺序精确声明（COM interop 的硬要求），逐个对照 Microsoft Learn 文档核对。建议每个接口先写「只有 QueryInterface/AddRef/Release + 1 个方法」的最小版本，跑通再补全。

---

## 9. 分阶段实施（详细任务）

### 阶段 0：双原型验证（1~2 天）

| # | 任务 | 验收 |
|---|---|---|
| 0.1 | 记录当前弹幕性能基线（CPU/GPU/帧率/延迟） | 数据表 |
| 0.2 | 写 `DcompProbe.exe`：全屏 W1 窗口 + DComp 红方块 | 方块显示 + 穿透（B 站控栏正常） |
| 0.3 | 若 W1 不行，试 W2；都不行记录失败原因 | 明确结论 |
| 0.4 | 写 `LayeredProbe.exe`：B1 全屏 UpdateLayeredWindow + D2D 72 条文字 | 帧率/CPU 数据 |
| 0.5 | 对比两个原型，出选型报告 | 主方案确定 |

**阶段 0 产出：`docs/plan-b2-probe-report.md`（含截图 + 数据）**

### 阶段 1：B2 渲染器核心（2~3 天）

| # | 任务 | 验收 |
|---|---|---|
| 1.1 | `DanmakuInterop.cs`：D3D11/DXGI 接口 + 设备创建 | `D3D11CreateDevice` 成功 |
| 1.2 | DXGI swap chain（composition 模式） | `CreateSwapChainForComposition` 成功 |
| 1.3 | DComp 设备/target/visual 挂载 | 窗口显示 D2D 清屏色 |
| 1.4 | D2D 设备上下文 + 目标 bitmap | 画一个矩形成功 |
| 1.5 | DirectWrite TextFormat/TextLayout | 画一行中文成功 |
| 1.6 | 渲染循环（CompositionTarget.Rendering） | 60fps 空转 |
| 1.7 | 72 条滚动弹幕（假数据） | 60fps，CPU < 10% |
| 1.8 | 弹幕生命周期（创建/移动/销毁） | 无泄漏 |

### 阶段 2：接入真实数据流（2 天）

| # | 任务 | 验收 |
|---|---|---|
| 2.1 | `DanmakuNativeSpawn/Drain` 改为调用新渲染器 | 真实弹幕上屏 |
| 2.2 | 四种形态（scroll/top/bottom/pop） | 视觉与现有一致 |
| 2.3 | 颜色/字号/密度/停留时间 | 全部参数生效 |
| 2.4 | WebView2 控制器拆独立隐藏窗口 | 页面不节流、弹幕不断流 |
| 2.5 | 删除 WPF Canvas/TextBlock/DoubleAnimation 代码 | 代码净减少 |
| 2.6 | 删除整套洞逻辑 | 无 `SetWindowRgn` 调用 |

### 阶段 3：特效 + 增强（1~2 天）

| # | 任务 | 验收 |
|---|---|---|
| 3.1 | 五种特效（shield/ocean/blood/climb/sand）用 D2D 重写 | 视觉一致 |
| 3.2 | （可选）DComp 每弹幕 visual 动画升级 | 渲染线程零负担 |
| 3.3 | 帧率自适应（<45fps 降 30fps） | 不卡顿 |

### 阶段 4：开关 + 回归（1 天）

| # | 任务 | 验收 |
|---|---|---|
| 4.1 | 配置 `danmakuRenderer: "wpf" \| "d2d"` | 一键切换 |
| 4.2 | 旧渲染代码保留在开关后 | 可回退 |
| 4.3 | 全量测试（selfcheck + 新增测试） | 全绿 |
| 4.4 | 真机验收（B 站视频/电影模式/全屏） | 主人确认 |

---

## 10. 风险与应对

| 风险 | 概率 | 影响 | 应对 |
|---|---|---|---|
| **DComp 窗口穿透不成功** | **中** | **方案不成立** | 阶段 0 第一项验证；W1/W2 两套样式；失败回退 B1 |
| COM interop vtable 顺序错误 | 高 | 崩溃/黑屏 | 每个接口最小化验证；逐个方法加；不一次写全 |
| D3D11 设备创建失败（旧显卡/远程桌面） | 低 | 黑屏 | WARP 软件设备兜底 |
| 全屏 swap chain 性能不够 | 低 | 掉帧 | 降 30fps；升级 DComp 每弹幕 visual |
| 与 WPF 的 D3D 互操作冲突 | 中 | 渲染异常 | PetHost 是 WPF 应用但 D3D 独立设备，通常无冲突；阶段 0 验证 |
| 多显示器/DPI 坐标 | 中 | 弹幕偏移 | 全部物理像素；`PxPerDip()` 校准 |
| 内存泄漏（surface/bitmap/brush） | 中 | 越跑越卡 | 每条弹幕 dispose；定时 GC 检测 |

---

## 11. 测试计划

### 11.1 功能
- 四种形态各 20 条
- 颜色/字号/密度/停留时间全参数
- 五种特效
- `dm:clear` 清屏无残留

### 11.2 性能
- 空载：CPU < 1%
- 72 条：60fps，CPU < 10%，GPU < 20%
- 120 条：≥ 45fps
- 连续 2 小时：内存 ±50MB

### 11.3 穿透（核心）
- 鼠标移动：B 站控制栏行为 = 退出桌宠
- 点击/拖进度条/滚轮/右键：正常
- DSH 面板点击：正常

### 11.4 兼容
- DPI 100%/150%/180%
- 单屏/多屏
- B 站网页/全屏/电影模式

---

## 12. 工期

| 阶段 | 工期 |
|---|---|
| 0 双原型 | 1~2 天 |
| 1 渲染器核心 | 2~3 天 |
| 2 接入 | 2 天 |
| 3 特效+增强 | 1~2 天 |
| 4 开关+回归 | 1 天 |
| **合计** | **7~10 天** |

---

## 13. 与 B1/B3 的关系

| 方案 | 定位 |
|---|---|
| **B2（本规划）** | 主方案：性能最优 |
| B1（UpdateLayeredWindow） | 阶段 0 对比原型；B2 穿透失败时的兜底 |
| B3（每弹幕一窗口） | B2/B1 都失败时的最后兜底（符合「窗口尽可能小」） |
