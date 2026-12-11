# 通用游戏观察基线（2026-11-03）

## 这次做了什么

新增一层**通用游戏观察**，核心不绑定任何具体游戏：

- `lib/pet-game-observation.mjs`
  - 把状态桥的 HUD 读数（OCR 数字/文本/颜色）和视觉模型的 `game_state` 合成统一结构 `GameObservation`；
  - 字段明确标 `source` / `confidence` / `unknown`，读不到不硬编；
  - 本地事件检测：`scene_change` / `flash` / `darkness` / `hud_change` / `vision_event` / `static`。
- `lib/pet-game-eval.mjs`
  - 纯函数评分：场景身份、菜单/场景、数值字段、事件 precision/recall/F1、unknown 命中率。
- `tools/pet-game-baseline-test.mjs`
  - 40 条离线断言，跑通上面两层，并打印合成样例基线。
- `lib/pet-game-library.mjs`
  - 本地游戏库 provider：目前 Steam（libraryfolders.vdf / appmanifest / common）+ Epic（.item manifest）；
  - 生成“进程名 + 窗口标题 → 游戏身份”的本地指纹；
  - **不需要主人确认**，也不要求每款游戏手写规则；一个 provider 失败不影响其他。
- `lib/pet-game.mjs`
  - `state()` 新增只读字段 `observation` 和 `events`；
  - `tick()` / `understandNow()` 会刷新观察，不改变原有播报、攻略和状态桥行为；
  - 本地游戏库识别出的 Steam 游戏会自动建/复用游戏档案。

## 合成样例基线

运行：

```bash
node tools/pet-game-baseline-test.mjs
```

当前输出：

```text
- 已知游戏场景识别：3/3（100.0%）
- 未收录游戏（应识别为 game）：0/3（0.0%）
- 场景/菜单识别：6/6（100.0%）
- 数值字段读取：5/5（100.0%）；unknown 0
- 事件检测：precision 100.0% / recall 100.0% / F1 100.0%（TP 6，FP 0，FN 0）
- unknown 标记：2/2（100.0%）
```

## 本地游戏库（不需要确认）

启动时会只读扫描本机平台的游戏清单，目前有两个 provider：

```text
Steam: libraryfolders.vdf → appmanifest_*.acf → steamapps/common/<游戏目录>
Epic : EpicGamesLauncher/Data/Manifests/*.item
```

自动得到进程名/窗口标题指纹。本机实测 Steam 可自动识别 19 个游戏条目，例如：

```text
DAVE THE DIVER / Thronefall / Slay The Spire / The Binding of Isaac: Rebirth
Oxygen Not Included / Don't Starve Together / Don't Starve / Subnautica ...
```

`Wallpaper Engine`、`Lossless Scaling`、`Steamworks Shared` 等工具目录会被排除，不会冒充游戏。识别结果来自游戏自己的安装清单，不需要主人点确认。

## 怎么读这份基线

1. **这是测试夹具，不是真实游戏精度。** 它证明数据结构和评分公式是通的，不代表在真实游戏画面上也能 100%。
2. **真正的缺口已经暴露：未收录游戏识别 0/3。** 当前 `scene.mjs` 只内置了《饥荒》《Minecraft》《纸牌》等少量指纹；没收录的游戏会被归到 `other`，根本进不了游戏陪伴。
3. **状态桥能提升的是“看懂画面/事件”，不是“认出游戏名”。** 游戏身份要靠指纹库或用户确认，是另一条线。
4. **数值精度**目前测的是“桥已经给出数字后，观察层有没有正确归类”；真实 OCR 准确率要用真实 HUD 录制帧另测。

## 下一步（按通用优先）

1. 用真实游戏画面录制一组带标注的帧，替换合成夹具，跑同一套评分；
2. 补“未收录游戏”的通用候选识别（全屏 + 非已知应用 + 用户确认），先不急着自动当成游戏；
3. 在真实数据上对比多帧采样/区域放大前后的数值字段准确率。
