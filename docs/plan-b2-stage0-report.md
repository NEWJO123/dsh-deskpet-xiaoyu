# Plan B2 阶段 0 报告：DComp 探针验证

> 日期：2026-11-14 23:26
> 探针源码：`tools/pet-host/probe/DcompProbe.cs`
> 编译脚本：`tools/pet-host/probe/build-probes.ps1`
> 截图：`docs/probe-dcomp.png`

## 1. 测试环境

| 项 | 值 |
|---|---|
| 屏幕 | 2388×1668 物理像素（DPI 173，1.80x） |
| OS | Windows 10/11 |
| 编译器 | csc.exe v4.0.30319（C# 5） |
| 图形库 | SharpDX 4.2.0（D3D11 + DXGI + D2D + DComp） |
| 窗口样式 | `WS_EX_LAYERED \| WS_EX_TRANSPARENT \| WS_EX_TOOLWINDOW \| WS_EX_NOACTIVATE \| WS_EX_TOPMOST`（W1） |

## 2. 验证结果

### 2.1 四项核心验证

| # | 验证项 | 方法 | 结果 |
|---|---|---|---|
| 1 | **DComp 内容能在 layered 窗口上显示** | 截图 + 像素采样：红方块区域 `pixel(150,120) = RGB(255,26,26)` | ✅ 通过 |
| 2 | **鼠标穿透（跨进程）** | `WindowFromPoint(光标)` 每 2 秒检测：返回下层窗口句柄（如 `0x1E0636`），不是探针自身 `hwnd` | ✅ 通过（全部样本 PASS-THROUGH） |
| 3 | **72 条文字 60fps** | 72 个 GDI+ 文字位图 + D2D DrawBitmap，稳定 60.0fps | ✅ 通过 |
| 4 | **CPU / 内存开销** | 12 秒采样 | ✅ CPU 6.2%（单核），WorkingSet 73.8MB |

### 2.2 截图视觉确认

`docs/probe-dcomp.png`：
- 左上角红色方块（100,100）-（500,400）清晰可见
- 多条白色「测试弹幕消息 Test Danmaku」文字分布在屏幕上
- 文字有轻微运动拖影（截图捕捉 60fps 移动中的帧，正常现象）
- 背景（DSH 界面、桌宠、任务栏）正常显示，未被遮挡

### 2.3 技术链路每一步都跑通

```
CreateWindowEx(W1 样式)                          ✅ hwnd=0x50976
RegisterClassEx                                  ✅ atom=49841
SetLayeredWindowAttributes(LWA_ALPHA)            ✅ True
D3D11CreateDevice (BgraSupport)                  ✅
DXGI Factory2.CreateSwapChainForComposition      ✅
DCompositionCreateDevice + Target + Visual       ✅ Commit ok
D2D DeviceContext + CreateBitmapFromDxgiSurface  ✅
72 个 GDI+ 文字位图 → D2D Bitmap1                 ✅
渲染循环 60fps + Present                         ✅
```

## 3. 关键结论

1. **B2 技术路线成立**：DirectComposition + Direct2D + `WS_EX_LAYERED | WS_EX_TRANSPARENT` 可以同时做到「内容正常显示 + 鼠标完全穿透 + 60fps」。
2. **穿透是跨进程有效的**：`WindowFromPoint` 返回下层浏览器句柄，说明鼠标事件不会被探针窗口截获。
3. **性能余量充足**：72 条文字（真实弹幕量级）只占 6.2% 单核 CPU；全屏 2388×1668 @ 60fps 无压力。
4. **文字渲染路径可行**：GDI+ 预渲染文字位图（一次性）→ D2D DrawBitmap（每帧）。不需要 SharpDX.DirectWrite（该包在镜像缺失），也避开了 GDI+ 在 layered 窗口上的字体 bug（因为我们画到 bitmaps 再走 D2D）。
5. **W2（`WS_EX_NOREDIRECTIONBITMAP`）无需测试**：W1 已全部通过。

## 4. 与 B1 的对比（不做了）

- B1（`UpdateLayeredWindow`）官方文档明确「always updates the entire window」，全屏 16MB/帧全量提交，是已知硬伤。
- B2 已用实测数据证明 60fps + 6.2% CPU，B1 无对比必要。
- B1 保留为兜底：如果正式接入时 DComp 出现兼容性问题（如远程桌面），可退回 B1。

## 5. 对正式实现的启示

1. **文字方案确定**：GDI+ 预渲染文字位图（含 4 向阴影）→ D2D DrawBitmap。每条弹幕创建时渲染一次，之后每帧只 DrawBitmap。
2. **帧率控制**：`timeBeginPeriod(1)` + `Sleep(1)` 循环到 16ms，稳定 60fps。
3. **内存预算**：72 条 × 320×44×4 ≈ 4MB 位图 + D3D/D2D 缓冲 ≈ 74MB 总工作集，可接受。
4. **多显示器/DPI**：探针已验证 2388×1668 物理像素坐标正确。

## 6. 下一步（阶段 1）

正式实现 `DanmakuOverlayB2.cs`：
1. 封装窗口 + D3D11 + DComp + D2D 初始化（从探针搬）
2. 弹幕数据结构 + 轨道调度（沿用现有逻辑）
3. 四种形态动画（scroll/top/bottom/pop）
4. 接入 `DanmakuNativeSpawn/Drain`
5. 帧率自适应（<45fps 降 30fps）
