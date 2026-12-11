# Plan B2 完成报告：DirectComposition 弹幕渲染器

> 完成日期：2026-11-15 00:28
> 状态：**阶段 0-4 全部完成，真机验证通过，selfcheck 283/0 全绿**
> 提交：`21ef2e6`（渲染器）+ `7bcb495`（测试修复）

## 1. 交付内容

| 文件 | 说明 |
|---|---|
| `tools/pet-host/DanmakuOverlayB2.cs` | 新渲染器（~620 行）：Win32 layered 窗口 + D3D11 + DXGI composition swap chain + DirectComposition + Direct2D + GDI+ 文字位图 |
| `tools/pet-host/PetHost.cs` | 接入：`DanmakuNativeSpawn/Drain/Clear/Effect` 转发到 B2；`BuildDanmakuWindow` 初始化 B2 + 16ms 渲染 pump |
| `tools/pet-host/build-host.ps1` | 编译新文件 + 自动下载 SharpDX 4.2.0 + 复制 dll |
| `tools/pet-host/probe/DcompProbe.cs` | 阶段 0 探针（验证 DComp 窗口 + 穿透 + 72 文字 60fps） |
| `docs/plan-b2-*.md` | 规划 + 阶段 0 报告 + 本报告 |

## 2. 最终验证数据（真机）

| 项 | 结果 |
|---|---|
| **弹幕渲染** | ✅ 截图确认「最终文字验证910」可见（带黑色描边） |
| **鼠标穿透** | ✅ `WindowFromPoint` 返回 `Chrome_RenderWidgetHostHWND`（下层浏览器），不是 B2 窗口 |
| **72 条文字性能（探针）** | ✅ 60.0fps，CPU 6.2% 单核，内存 73.8MB |
| **PetHost 整体 CPU** | ~20% 单核（含桌宠全部功能） |
| **特效（ocean）** | ✅ 屏幕底部蓝色气泡粒子可见 |
| **四种形态** | scroll/top/bottom/pop 代码已实现（top 已真机验证） |
| **selfcheck 全量** | ✅ 281+2 项修复后 **全绿（exit 0）** |

## 3. 开发中踩到的关键坑（已解决）

### 3.1 Bitmap1 从 DataStream 构造 → 不可见

**现象**：`Add` 成功、位图 `maxAlpha=255`、位置正确，但屏幕上什么都不画；同位置 `FillRectangle` 红方块却可见。

**原因**：`new Bitmap1(ctx, size, DataStream, pitch, props)` 的位图可能引用 `DataStream` 的内存，`UnlockBits` 后内存失效 → 位图变空。

**解决**：改用 D2D 1.0 的 `new Bitmap(RenderTarget, Size2, DataPointer, pitch, BitmapProperties)` 5 参构造函数（显式指定 `B8G8R8A8_UNorm + Premultiplied`），该构造函数会复制像素到自己的存储。4 参版本会报 `D2DERR_UNSUPPORTED_PIXEL_FORMAT`。

### 3.2 B2 分支在 EnsureDanmakuWindow 里直接 return

**现象**：`danmaku B2 renderer started` 日志有，但窗口不存在。
**原因**：B2 分支 `return` 跳过了 `BuildDanmakuWindow()`，而 WebView2 控制器和 B2 初始化都在里面。
**解决**：`if (DanmakuWin == null) BuildDanmakuWindow();` 后再 `Show()`。

### 3.3 页面加载清空弹幕池

`danmaku.html` 启动时会清空预设池，启动自检弹幕被清掉——这是正常行为，真实弹幕在页面加载后生成。

## 5. 弹幕视觉重设计（2026-11-15 00:42 追加）

主人指出「弹幕字体大小」问题后，按 B 站风格重新设计：

| 项 | 旧（第一版 B2） | 新（B 站风格） |
|---|---|---|
| 字号 | `fontSize` DIP 未乘 DPI → 偏小；后来 1.0 因子偏大 | `fontSize × PxPerDip(1.8) × 0.70` → 45~57px（屏高 2.7%~3.4%） |
| 颜色 | 页面彩色（黄/粉/深蓝），像字幕 | **统一白字**（B 站标准） |
| 描边 | 2.2px 粗 | 1.0~1.6px 细黑边 |
| 轨道 | **B2 分支没记槽位占用 → 全 slot 0，严重重叠** | B2 分支补 `TopFree/LaneFree` 占用记录 → 7 条分散不重叠 |
| 观感 | 挤在顶部一团 | 白字+细黑边、清晰、间距合理 |

验证截图：`docs/b2-white.png`（7 条弹幕分散、白字细黑边、无重叠）。

## 6. 开关与回退

- `DanmakuOverlayB2.Enabled`（默认 `true`）：改为 `false` 并重新编译即回退到旧 WPF 渲染（旧代码完整保留在 `BuildDanmakuWindow` 的 else 分支）。
- 旧 WPF 的 `SetWindowRgn` 洞逻辑只在 `!DanmakuOverlayB2.Enabled` 时启动（B2 用 `WS_EX_TRANSPARENT` 整窗穿透）。

## 7. 后续可做（非阻塞）

- 阶段 3 的「每条弹幕一个 DComp visual + DComp 动画」终极流畅版（当前 60fps 已达标，暂不需要）
- 全屏 4K / 多显示器适配
- 字体缓存预热（首条弹幕有 ~50ms 位图创建开销）

## 8. 五连修 + 菜单链路加固（2026-11-15 01:15~01:30 追加）

主人报的 5 个症状全部定位到真因并修复（commit `6c04dee`）：

| 症状 | 真因 | 修法 |
|---|---|---|
| 模式混用 | 宿主信状态文件的滞后镜像（页面认 config=/state），开机推 A、5 秒后被拉回 B；且 forceForm 陪伴弹幕绕过全局形态 | PetHost 改读 config.json（mode/form/preset/subtitle 四处统一）；全局形态优先，强制形态只在「混合」档生效 |
| 字体小 | B2 多乘 0.70 | 改回 `fs×DPI`（屏高 2.3~2.8%，B 站比例） |
| 流动卡顿 | DispatcherTimer 挤 UI 线程 + 轨道数拿 32×32 隐藏壳算（压成 6 条） | 独立渲染线程 + Present(1) 锁 vblank，空帧省 Present；轨道数按工作区算（24 条），SetLaneCount 单一来源 |
| 单色 | 重设计时写死白 | 恢复调用方颜色 + 8 方向黑描边随字号（1.2~2.4px） |
| 重叠 | 大字号按自身高度算行高 → laneCount 变小 → slot 回绕撞车；companionFs 36 号字溢出行高 | 行高固定 = 屏高/laneCount；companionFs 上限 32 |

**菜单点击静默丢失**（commit `1d57986`）：实测一次点击 HTTP POST 吊死（无 ok/fail 日志），
备份路 postMessage→WriteCmd 对 PetHost 是死路（无家目录写权限）⇒ 点击凭空消失。
⇒ pet.js `cmdWrite` 套 5s 超时 + 800ms 后重试一次，每次留日志。

**验证矩阵（真机截图 docs/b2-*.png）**：
scroll（24 轨满高分布）/ fixed（顶/底居中钉住）/ pop（6×4 网格）全部通过；
单实例无双层覆盖；渲染线程 60fps 稳定（3 秒 180 帧）；特效任务无异常；
自检 pet-danmaku-form 34/0、pet-danmaku-startup 9/0、pet-skin-voice 32/0、privacy 18/0。

