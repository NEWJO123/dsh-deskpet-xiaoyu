# 创意工坊 2.0 —— 交付记录（2026-12-15）

> 状态：已推到 GitHub main（2026-12-23）。公开索引收录「小小鱼」；本机演示截图 / 本机形象名字不入库。
> 方案：[workshop-v2-plan-2026-12-15.md](workshop-v2-plan-2026-12-15.md)

## 交付了什么

| 块 | 在哪 |
|---|---|
| 发现页（精选横幅 / 分类 / 搜索 / 标签多选 / 排序 / 卡片 / 骨架 / 空·错状态 / 显示更多） | `client.js` `WorkshopPanel` |
| 详情大抽屉（多图轮播 / 长文 / 更新记录 / 更多信息 / 相关推荐 / 收藏 / 分享） | 同上 |
| 安装确认 / 进度 / 成功轻提示 / 失败重试 | 同上 |
| 已安装（检查更新 / 更新 / 卸载两步确认 / 换上） | 同上 |
| 收藏（本机 localStorage / 失效收藏可移除） | 同上 |
| 投稿我的形象（三步表单 → 生成投稿包 → 复制文案 → 打开投稿页 → 我的投稿） | 同上 |
| 索引 v2（分类/一句话/长文/多图/版本记录/精选）+ 老 v1 兼容 | `lib/pet-workshop.mjs` |
| 本机内容源、安装记录、已安装/卸载/详情/local-media 路由 | `lib/pet-workshop.mjs`、`index.js` |
| 导出可覆盖 name/author/version（投稿用） | `lib/pet-skin.mjs` |
| 本机 6 张演示内容（只在本机） | `<stateDir>/workshop/local/`（6 包 + index.json + media，约 100MB） |
| 界面预览图（本机生成，不入库） | `tools/workshop-preview.mjs` |
| 预览工具 | `tools/workshop-preview.mjs` |

## 怎么在真界面看到

1. 重启 DSH（插件宿主要重新加载 `index.js`；`client.js` 的界面会一起刷新）。
2. 设置 → 桌宠小鱼 → 桌宠形象 → **创意工坊**。
3. 第一次打开是「发现」：6 张本机演示内容（只在本机）。
   - 这 6 张本来就在「我的形象」里，所以状态显示「已安装 / 换上」；在「已安装」里卸载一张，回「发现」就变成「安装」。
   - 「已安装」页：检查更新 / 更新 / 卸载（两步确认）/ 换上。
   - 点卡片 → 详情大抽屉（3 张图轮播 + 长文 + 更新记录）。
   - 「投稿我的形象」→ 选形象填表 → 生成投稿包。
4. 若索引有更新或挂了：显示缓存/本机内容 + 顶部提示 + 重试，不白屏。

## 测试（本次跑）

- `node tools/pet-workshop-test.mjs`：107 通过 / 0 失败（原 62 + 新 45）
- `node tools/pet-workshop-ui-test.mjs`：22 通过 / 0 失败（16 个界面状态）
- `node tools/panel-render-check.mjs`：137 项全过
- `node selfcheck.mjs`：全绿（含以上）
- `node tools/release-audit.mjs`：见运行记录

## 没做的事（要主人点头）

- **没 push、没发 Release**：本地 commit 已做（1.2.0），push 之前单独请示。
- **没改公开的 workshop/index.json**（现在还是空的）：公开首发内容（选哪几张、作者、许可）等主人点头。
- 评分/评论/下载量：没做，也不放假数字。
