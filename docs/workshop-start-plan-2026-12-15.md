# 桌宠创意工坊 —— 具体开工方案

> 日期：2026-12-15　状态：**开工方案，未改代码**
> 上游方案：[workshop-plan-2026-11-29.md](workshop-plan-2026-11-29.md)（产品形态、2.0 后台、风险）
> 本文只回答一件事：**从哪一行代码开始，分几步，每步怎么验收。**

---

## 0. 一句话

方案写过了，代码是 0。先做 **A 批（打包/导出/预检）**，它是全链路的地基，纯本地、不联网、不给 GitHub 写任何东西；A 批的测试全绿再往下走。

---

## 1. 现状盘点（已核对到行）

| 已有 | 位置 | 说明 |
|---|---|---|
| 解包 | `lib/pet-skin.mjs:66` `unzip()` | store/deflate，拒绝 zip64、路径越界、扩展名、条数/大小上限 |
| 校验 | `lib/pet-skin.mjs:129` `validateManifest()` | schema/name/canvas 等，坏包抛人话 |
| 安装 | `lib/pet-skin.mjs:369` `install(buf,{force})` | 白名单 `installAllowed()`、PSD 头 `8BPS`、同 id 拒绝覆盖、覆盖保留声音/称呼 |
| 形象目录 | `lib/pet-skin.mjs` `root()/dirOf()/readRegistry()` | `stateDir/skins/<id>/` |
| 路由骨架 | `index.js:7264` `handleSkinRoutes()` | `/api/deskpet/pet/skin/*` 可直接照抄 |
| 跨源闸 | `index.js:7206` `isTrustedLocalRequest()` | 写接口都过它 |
| 宿主准入 | `lib/pet-http-trust.mjs`（1.0.2 新增） | 新路由必须同样接 |

| 缺的（计划里的全部） | 状态 |
|---|---|
| `packSkin` / `exportSkin` / `inspectPackage` | 无 |
| `lib/pet-workshop.mjs` | 无 |
| `workshop/index.json`、`workshop/packages/` | 无 |
| `tools/pet-skin-pack-test.mjs` / `tools/pet-workshop-test.mjs` | 无 |
| `tools/workshop-publish.mjs` | 无 |
| 工坊页签 UI | 无 |

---

## 2. 全局边界（开工前先立好，别中途破）

不动：

- `.dshpet` 包格式、`install()` 的安全规则、现有「我的形象」导入/改名/声音/绑定。
- 不引入任何 npm 依赖：打包用 `node:zlib.deflateRawSync` + 手写 CRC32。
- 工坊请求**不进** 8 秒 `pull()` 轮询。
- 1.1.0 不做账号、评分、评论、付费、自动更新。

权限：

- 本地改文件、本地 commit：可以。
- **push / Release / PR / Marketplace / 任何往 GitHub 写：每次单独请示。**（主人的死命令）

---

## 3. 批次 A —— 打包侧（`lib/pet-skin.mjs`）

**这是第一天的全部工作，也是唯一先动的文件。**

### A1 模块级新增（纯函数，导出）

```js
export function crc32(buf): number                  // 表驱动，首次调用建表后缓存
export function zipEntries(entries): Buffer         // entries: [{ name, data: Buffer }]
export function inspectPackage(buf, opts = {}): {
  manifest,                                          // validateManifest() 归一化后
  files: Map<string, Buffer>,                        // unzip() 原始结果
  entries: { name, bytes }[],                        // 给详情页显示
  totalBytes: number,
}
```

- `zipEntries`：只生成 store(0) 与 deflate(8)，不生成 zip64；本地头 + 中央目录 + EOCD 手写。
- 压缩策略（写死，不开放配置）：
  - `.json` / `.wav` → `deflateRawSync(level 6)`
  - `.png` / `.psd` → `store`（本身已压缩，二次压缩只烧 CPU）
- `inspectPackage`：`unzip()` → 取 `manifest.json`（剥 UTF-8 BOM）→ `validateManifest()` → 查 `psd` 存在 → 查 `8BPS` → 逐条跑 `installAllowed()`。**不落盘。**

### A2 工厂内新增

```js
const packSkin = (id) => Buffer
const exportSkin = (id) => ({ filename, buf, bytes, sha256 })
```

- `packSkin(id)`：
  - `id === BUILTIN_ID` → 抛「内置小鱼不能导出」
  - 从 `dirOf(id)` 读文件，只收白名单：`manifest.json`、`model.psd`、`preview.png`、`rig.json`、`expressions.json`、`layers/*.png`、`sfx-*.wav`
  - **不写 registry 私有字段**（voiceId / callAddress / boundPersonas 等一律不进包）
  - 打完先自检 `inspectPackage(buf)` 能过，再过才算成功
- `exportSkin(id)`：`packSkin` + `sha256` + 文件名 `<id>-<version>.dshpet`

### A3 让 `install()` 复用同一套预检

把现有内联校验换成 `const { files, manifest: meta } = inspectPackage(buf)`，后面照旧写盘。
**行为必须逐字不变** —— `pet-skin-test` / `pet-skin-card-test` / `pet-skin-voice-test` / `pet-skin-thumb-test` 全绿才算完成。

### A4 新增 `tools/pet-skin-pack-test.mjs`（不少于 24 条断言）

| # | 断言 |
|---|---|
| 1 | 打包 → 解包，文件名/字节逐个相同 |
| 2 | 包里一定有 `manifest.json` / `model.psd` / `preview.png` |
| 3 | `layers/*.png`、`sfx-aaaa.wav` 被带上 |
| 4 | `registry` 私有字段（voiceId/callAddress）**没**进包 |
| 5 | `builtin` 导出被拒，错误是人话 |
| 6 | 目录里塞一个 `secret.txt` 也不会被打包（白名单外） |
| 7 | 空目录/缺 manifest 的 id 导出被拒 |
| 8 | CRC32 对固定样例的已知值正确（防实现写错） |
| 9 | 解包后 CRC 校验通过（改一个字节 → 解包失败） |
| 10 | 大文件（≥8MB PSD 模拟）能打包、能解回 |
| 11 | `inspectPackage` 对 BOM manifest 能过 |
| 12 | `inspectPackage` 对坏 PSD 头（非 8BPS）报「文件头不是 8BPS」 |
| 13 | `inspectPackage` 对多余文件（`evil.exe`）报「多余/不允许」 |
| 14 | `inspectPackage` 对路径穿越（`../x.png`）报不安全 |
| 15 | 打包产物用现有 `install()` 装到临时 stateDir 成功 |
| 16 | 装完再导出，两包 sha256 相同（往返稳定） |

### A5 验收

```powershell
node tools/pet-skin-pack-test.mjs       # 24+ 通过 / 0 失败
node selfcheck.mjs                       # 全绿，0 失败
```

**A 批不联网、不碰 GitHub、不 bump 版本号**（等整批做完再一起 1.1.0）。

预估：**4–6 小时**（含测试）。

---

## 4. 批次 B —— 工坊后端（`lib/pet-workshop.mjs`）

```js
export function createWorkshop({ stateDir, pluginDir, skins, currentVersion, log })
// → { status, list, install, refresh, exportSkin, indexFile }
```

### B1 索引读取三级兜底

1. 缓存 `stateDir/workshop/index-cache.json`（10 分钟 TTL，带 `fetchedAt`/`etag`）
2. 远端 `https://raw.githubusercontent.com/NEWJO123/dsh-deskpet-xiaoyu/main/workshop/index.json`（2MB 上限、200 条截断）
3. 插件包内置 `pluginDir/workshop/index.json`（离线兜底）

失败一律回缓存 + `stale: true` + `staleMinutes`，不抛给 UI。

### B2 `list({ q, tag, sort })`

每条返回：`id / name / author / version / tags / description / previewUrl / bytes / license / createdAt`
外加本地状态 `installState`：

| 值 | 条件 |
|---|---|
| `install` | 本地没有 |
| `installed` | 本地同 id 且 version 相等 |
| `update` | 本地同 id，工坊 version 更高 |
| `tooNew` | `minPluginVersion` > 当前插件版本 |
| `blocked` | 索引里 `blocked: true` |

`sort`: `newest`（默认）/ `name`。搜索大小写不敏感，匹配 name + author + tags。

### B3 `install(id, { force, setCurrent })`

```
minPluginVersion 检查
→ URL 必须 https；拒绝 http/file/ftp
→ 拒绝 localhost / .local / 字面私有 IP（127/8、10/8、172.16/12、192.168/16、169.254/16、::1、0.0.0.0）
→ 重定向 ≤ 3 次（每次重新过一遍上面的 URL 规则）
→ content-length ≤ 50MB，实读再卡 50MB，总超时 60s
→ sha256 + bytes 校验（索引里缺 sha256 ⇒ 拒绝安装）
→ inspectPackage(buf) 预检
→ manifest.id / version 必须与索引一致
→ skins.install(buf, { force })
→ setCurrent 才 skins.use(id)
```

错误一律带具体原因（网络/404/太大/哈希不对/id 不匹配/PSD 头不对/多余文件），不用「安装失败」四个字。

### B4 `status()` / `refresh()`

- `status`：`configured`（有无远端）、`fetchedAt`、`source`（cache/remote/bundled）、`stale`、`itemCount`
- `refresh`：强制拉远端，失败回缓存并如实说`reason`

### B5 验收

`tools/pet-workshop-test.mjs` 不少于 26 条断言（用本地临时 HTTP 服务模拟远端，不打真网络）：

- 索引：内置清单读取 / 缓存 TTL / 过期重拉 / 远端挂了回缓存并标 stale / 超 2MB 截断 / 超 200 条截断 / 非法 schema 拒绝
- 列表：搜索命中、大小写、tag 过滤、sort、五种 installState
- 安装：正常装成功 / 重复 id 需 force / sha256 不符拒绝 / bytes 不符拒绝 / id 不匹配拒绝 / version 低于已装允许升级 / minPluginVersion 拒绝 / http URL 拒绝 / localhost 拒绝 / 私有 IP 拒绝 / 重定向 3 次后拒绝 / 超 50MB 拒绝 / 缺 sha256 拒绝
- 导出：`exportSkin` 文件名与 Content-Disposition 一致

预估：**6–8 小时**。

---

## 5. 批次 C —— 路由（`index.js`）

在 `handleSkinRoutes` 旁边新增 `handleWorkshopRoutes`，前缀 `/api/deskpet/pet/workshop/`，挂进现有 dispatch（`index.js:10709` 那一段同一位置）。

| 方法 | 路径 | 闸 |
|---|---|---|
| GET | `/workshop/status` | 宿主准入 + `isTrustedLocalRequest` |
| GET | `/workshop/list` | 同上 |
| POST | `/workshop/install` | 宿主准入 + 同源（写操作） |
| GET | `/workshop/export?id=` | 宿主准入 + 同源（防任意网页拉走本地 PSD） |
| POST | `/workshop/refresh` | 宿主准入 + 同源 |

- 全部走 1.0.2 的 `requestRejectionStatus`，**不许绕过**。
- `export` 回二进制：`Content-Type: application/octet-stream` + `Content-Disposition: attachment; filename="<id>-<ver>.dshpet"`。
- 全程 `try/catch`，单个接口出错不许带崩宿主。

验收：`node selfcheck.mjs` 全绿 + 手动 `curl` 五条路由（200/403 各一次）。

预估：**3–4 小时**。

---

## 6. 批次 D —— 面板 UI（`client.js`）

在 `SkinLibrary`（`client.js:1224`）顶部加页签（`dp-tabs` 样式已有）：

```
[ 我的形象 ]  [ 创意工坊 ]
```

- 默认停在「我的形象」，不改现有习惯。
- 切到工坊才 `jget('/pet/workshop/list')`；**不进 `pull()`**。
- 新增组件 `WorkshopPanel`：
  - 顶部：搜索框 + 分类下拉 + 排序 + 「刷新」+「上传我的形象」
  - 卡片：预览图（懒加载）、名称、作者、标签、大小、按钮状态
  - 详情弹窗：大预览、版本、作者、下载量、大小、画布、`minPluginVersion`、简介、`[安装]`（带 `安装后设为当前` 勾选，默认不勾）、`[举报]`（先只开 GitHub Issue 链接）
  - 状态：`离线（显示 xx 分钟前的缓存）`、`工坊连不上`、`还没上架形象`
- 安装中：按钮变「安装中…」，失败把后端原因原样显示，不吞。
- 不做：无限滚动、评分、评论。

验收：面板模板检查（`tools/panel-render-check.mjs`）+ 真机点一遍（导入一张自己的卡 → 导出 → 装回去）。

预估：**8–10 小时**。

---

## 7. 批次 E —— 投稿工具（先写，不发布）

- `.github/ISSUE_TEMPLATE/workshop-submit.yml`：形象名称 / id / 版本 / 作者 / 简介 / 标签 / 许可 / 确认拥有发布权
- `tools/workshop-publish.mjs --file x.dshpet [--preview p.png] [--dry]`：
  1. `inspectPackage` 校验
  2. 算 `sha256` / `bytes`
  3. 复制到 `workshop/packages/`
  4. 按 id 合并进 `workshop/index.json`（同 id 旧版本保留 `versions` 历史最多 5 条）
  5. 打印需要人工确认的事项（大小、许可、是否含作者路径）

**`--dry` 是默认行为**，真写索引要显式 `--write`。

验收：拿一张本地形象跑 `--dry`，输出正确；`workshop/index.json` 结构过测试。

**这一步之后的所有发布动作（提交、tag、Release、README 更新、投稿者文件落 GitHub）都要单独请示。**

预估：**3–4 小时**。

---

## 8. 批次 F —— 收尾

- `selfcheck.mjs` 加两行：`['形象打包往返', 'pet-skin-pack-test.mjs']`、`['创意工坊（索引/安装/导出）', 'pet-workshop-test.mjs']`，放在现有 `pet-skin-*` 那一段（`selfcheck.mjs:1065` 附近）。
- `package.json`：`version` → `1.1.0`，`files` 加 `"workshop"`（含 `index.json` 与 `packages/`）。
- `CHANGELOG.md` 加 `## 1.1.0`：工坊页、导出、安装校验、离线兜底。
- `README.md` 加一段「创意工坊」用法 + 投稿指引。
- 全量 `node selfcheck.mjs`（当前 368 项）+ 两套新测试全绿。

预估：**2–3 小时**。

---

## 9. 顺序与关卡

```
A 打包 ──→ B 后端 ──→ C 路由 ──→ D 面板 ──→ E 投稿工具 ──→ F 收尾/1.1.0
  ↑必过      ↑必过       ↑必过       ↑真机点一遍
```

每批一个本地 commit（方便主人逐批看 diff）：

```
feat(skin): .dshpet 打包/导出/预检（工坊地基）
feat(workshop): 索引/缓存/列表/安装校验
feat(workshop): /pet/workshop 路由接入宿主准入
feat(workshop): 面板「创意工坊」页签与安装界面
feat(workshop): 投稿 Issue 模板与发布脚本（默认 dry-run）
chore(release): 1.1.0 —— 创意工坊
```

**A→B 是硬关卡**：A 的往返测试不绿，B 一行都不写。

总计预估 **1.5–2 个工作日**（不含 2.0 服务器）。

---

## 10. 需要主人现在就定的 4 件（不挡 A/B/C/D）

| # | 问题 | 我的建议 | 影响面 |
|---|---|---|---|
| 1 | 投稿走 GitHub Issue 还是直接上 Worker | **先 Issue** | 只影响 E 批 |
| 2 | 包放哪 | **GitHub Releases**，先试国内访问速度 | 只影响索引 URL 与发布 |
| 3 | 审核范围 | **只审版权 + NSFW** | 只影响人工流程 |
| 4 | 许可协议 | **只允许 CC 系**（CC-BY / CC-BY-NC / CC0） | 只影响 `index.json` 枚举 |

第 2 条有个小选择要顺带定：**内置兜底清单要不要带一张示例卡**。

- 带：首装打开工坊就有东西看，但仓库多一个 ~9.5MB 的 `.dshpet`（内置小鱼素材）
- 不带：`items: []` + 空状态「工坊里还没有形象」，仓库干净，但看起来像没做完

我倾向**不带示例包**，用空状态 + 一句「等第一个作者」；真要好看的截图，等主人自己投一张卡更真实。

---

## 11. 风险表

| 风险 | 处理 |
|---|---|
| `install()` 改动引入回归 | A3 只做「抽方法」不改语义，四套 skin 测试全绿才算过 |
| 手写 zip 写错 CRC/偏移 | 测试里固定样例对已知字节 + 用现有 `unzip` 反向验证 |
| 远端索引在国内打不开 | 缓存 + `stale` 提示；2.0 再换 R2 |
| PSD 里带作者名/本机路径 | E 批导出弹窗明确提示；`inspectPackage` 统计并显示可疑字符串数量（只提示不拦） |
| 恶意包 | 哈希 + 大小 + id/version + `inspectPackage` + 现有 `install` 白名单，五道闸 |
| 面板卡顿 | 工坊数据只在切页签时拉，不进 8 秒轮询 |

---

## 12. 开工第一个动作（最小可回滚）

只做 A1 + A4 前 8 条断言：

1. 在 `lib/pet-skin.mjs` 加 `crc32` / `zipEntries` / `inspectPackage`（先不接 `install`）
2. 写 `tools/pet-skin-pack-test.mjs`，断言 1–8
3. 跑 `node tools/pet-skin-pack-test.mjs` + `node selfcheck.mjs`

第 3 步全绿 ⇒ 继续 A2/A3；有任何一条红 ⇒ 停下来只改打包层，不往下推。