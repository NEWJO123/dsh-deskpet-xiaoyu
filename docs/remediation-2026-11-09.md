# 整改方案：把「多出来的那只鱼」和「多出来的功能入口」撤掉

日期：2026-11-09
起因：主人指出 —— 「我要的改的是后端，没说我前端的小小鱼要更换吧？」
结论：**上一版改造越界了。前端应该一个字都不变。**

---

## 0. 判断标准（以后每次改都先过这一条）

> **这个改动，主人会在屏幕上看见吗？**
> 会看见 → 那不是后端改造，先问再做。

- 后端改造 = 换执行者，**看不见**
- 前端改动 = 新形象 / 新入口 / 新按钮，**看得见**，必须先问

---

## 1. 我犯的错（逐条）

| # | 错误 | 事实 | 该怎么做 |
|---|---|---|---|
| 1 | 把「可视化」当成缺失功能去补 | 小小鱼**早就是**可视化载体：`goto` 游到目标 → `waitWhaleArrive` 等到位 → 才真操作 | 什么都不用加，保住它 |
| 2 | 新造了第二个指针 | agent-desktop 的 `cursor-overlay` 是给**多个子 Agent 并行**用的多光标；主人只有**一只**鱼 | 不用这个功能 |
| 3 | 没算性能账 | 官方文档写明 `cursor-overlay` 每次动作 **+355ms**；而小小鱼的游动是页面动画，**不占输入路径** | 开了反而更慢 |
| 4 | 形象不统一 | 粉色像素鱼 vs 蓝色 Q 版鱼，同屏两只风格不同的鱼 | 不该有第二只 |
| 5 | 擅自加功能入口 | 面板「弹钢琴」卡 —— 主人问的是「能不能弹」，不是「给我做入口」 | 能力留在后端，界面不加 |

### 真正的可视化收益（本来就该是这些）

- **旧方案**：windows-mcp 会真的移动你的鼠标、占用桌面、还可能卡住 Alt
- **新方案**：真鼠标**完全不动**
- ⇒ 屏幕上**只有小小鱼一个指针**，她指哪就是哪

**这才是「以可视化的角度操作电脑」的完整意思。** 我加光标等于把「第二个指针」又请回来了，正好反着做。

---

## 2. 整改清单

### 2.1 撤掉：粉色光标整套

| 动作 | 文件 / 位置 |
|---|---|
| 删除两张 PNG | `assets/cursor/xiaoyu-cursor.png`、`assets/cursor/xiaoyu-pointer.png` |
| 删 `enableCursor()` 函数 | `lib/pet-agentdesktop.mjs`（约 310–325 行） |
| 删 `cursorCfg` 块 + `cursor` 入参 | `lib/pet-agentdesktop.mjs`（约 91、146–154 行） |
| 删调用点 | `lib/pet-agentdesktop.mjs` 第 299 行 `if (cursorCfg.enabled) await enableCursor()` |
| 删配置项 schema + DEFAULTS | `index.js`：`petAgentDesktopCursor`（2 处） |
| 删创建时的 cursor 参数 | `index.js` 约 1959–1970 行 |
| 删 diag 里的字段 | `index.js` 约 5519 行 |
| 删 package.json files 条目 | 2 行 |
| 删测试断言 | `tools/pet-agentdesktop-test.mjs` 19–21 行 |

> ⚠️ 注意：`session start --cursor --multi-agent` 里的 `--cursor` 也要去掉
> —— 否则 agent-desktop 仍会自己画一个默认蓝色光标。
> 但 `--multi-agent` **保留**：它让「桌面动作必须带 agent-id」，是我们 session 隔离的依据。

### 2.2 撤掉：面板「弹钢琴」卡

| 动作 | 文件 / 位置 |
|---|---|
| 删卡片 JSX | `client.js` 约 2454–2464 行 |
| 删 `playPiano` / `stopPiano` | `client.js` 约 1777–1790 行 |
| 删 `pianoMsg` state | `client.js` 1255 行 |
| 删 `petPianoMode` 配置项 | `index.js` 2 处 + diag 1 处 |
| **保留** `POST /pet/piano` 接口 | 后端能力留着，只是界面不暴露 |
| **保留** `lib/pet-piano.mjs` + `pet-performer.exe` | 主人以后要的时候能直接用 |
| **保留** `pet-piano-test.mjs` | 能力不能烂掉 |

### 2.3 保留：一个字不动

| 文件 | 说明 |
|---|---|
| `tools/pet-page/whale.html` | 蓝色 Q 版小鱼本体 |
| `tools/pet-page/whale.js` | 摆尾 / 游速 / 啄击 / 10 种模式 |
| `tools/pet-page/whale.css` | 样式 |
| `lib/pet-task.mjs` 的 `setWhale` + `waitWhaleArrive` | 「游到位才动手」这条链 |
| agent-desktop 后端 | 真鼠标不动 + 语义操作 |

### 2.4 保留但需确认：`petToolProvider`

- 目前是配置项，值 `agent-desktop`，**面板不显示**
- 作用：万一以后要回滚
- 如果主人觉得这个也该删，我就删（但删了就没有回滚开关了）

---

## 3. 整改后应该长这样

### 屏幕上的变化

| | 整改前 | 整改后 |
|---|---|---|
| 平时 | 蓝色小小鱼绕游（`petMinnow` 开时） | **一样** |
| 干活时 | 蓝色小小鱼游到目标 **+ 粉色光标跟着鼠标** | **只有蓝色小小鱼** |
| 真鼠标 | 不动 | 不动 |
| 面板 | 多一张「弹钢琴」卡 | **没有这张卡** |

### 体积/内存（不变）

- 安装：内置 agent-desktop **3.65MB**（原 219.4MB）
- 内存：**11MB**（原 161MB）
- 且**省掉** cursor-overlay 的 +355ms/动作

---

## 4. 验收标准

### 必须全绿

1. `node selfcheck.mjs` —— **244 通过 / 0 失败**
2. `node tools/panel-render-check.mjs` —— 83 项全过
3. `node tools/release-audit.mjs` —— 隐私审计通过
4. `node tools/pet-agentdesktop-test.mjs` —— 去掉光标断言后仍全过
5. `node tools/pet-piano-test.mjs` —— 8 项全过（能力没烂）

### 真机验收

6. `node tools/pet-agentdesktop-live-test.mjs` —— 计算器 2+3=5 / 不抢焦点 / 无按键残留
7. `node tools/pet-piano-live-test.mjs` —— 和弦 a+s+d → asd
8. **屏幕上截图确认**：干活时只有一只蓝色小鱼，没有粉色光标
9. **面板截图确认**：没有「弹钢琴」卡

### 反向验证（证明真的撤掉了）

10. `grep -r "cursor-overlay" lib/ index.js` → 无结果
11. `grep -r "petAgentDesktopCursor" .` → 无结果
12. `grep -r "弹钢琴" client.js` → 无结果
13. `assets/cursor/` 目录不存在

---

## 5. 执行顺序

1. 写本文档（已完成）
2. 撤光标：`lib/pet-agentdesktop.mjs` → `index.js` → `package.json` → 测试
3. 撤面板卡：`client.js` → `index.js` 配置 → diag
4. 删 `assets/cursor/`
5. 跑离线测试（selfcheck / panel / audit / 两组单测）
6. 跑真机测试（agentdesktop-live / piano-live）
7. 重载插件，截图给主人看
8. 提交

---

## 6. 风险

| 风险 | 对策 |
|---|---|
| 删 `--cursor` 后 agent-desktop 仍画默认光标 | 实测确认：不传 `--cursor` 就不画；截图验证 |
| 删配置项导致老配置残留报错 | normalize 按 DEFAULTS 键过滤，未知键自动丢弃 |
| 面板删卡片后布局错乱 | `panel-render-check.mjs` 有 83 项布局断言 |
| 主人以后想要光标 | 后端 `cursor-overlay` 能力仍在 agent-desktop 里，加回来只需改一处 |
