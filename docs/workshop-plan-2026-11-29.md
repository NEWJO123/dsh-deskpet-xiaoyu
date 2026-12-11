# 桌宠创意工坊方案

> 日期：2026-11-29　作者：小鱼　状态：**方案，未改代码**
> 目标：让用户能逛、能装别人做的形象；让作者能把自己的 PSD 做成形象并投稿。

---

## 一、结论先行

推荐分两期，不要一上来就做完整社区：

| 版本 | 做什么 | 依赖 | 适合 |
|---|---|---|---|
| **1.0 静态工坊** | 工坊页、浏览、安装、本地导出 `.dshpet`、GitHub Issue 投稿 | 只要 GitHub，无服务器 | 先验证有没有人做形象、有没有人装 |
| **2.0 正式投稿** | 面板内直接上传、审核后台、版本管理、举报 | Cloudflare Worker + R2 + D1 | 真有稳定投稿量后再上 |

**1.0 先把「包格式 + 浏览安装 + 导出」跑通**。这三样是地基，做完之后即使以后换任何后台，插件这边都不用重写。
**2.0 的服务器不要提前建**：现在没有账号、没有审核人力、没有投稿量，先建后台只会多一个要维护的东西。

> 如果主人确定要一步到位、直接让普通网友在面板里上传，那就跳过 1.0 的 Issue 投稿，直接做 2.0；但工期和部署成本会多一截，见第六节。

---

## 二、1.0 产品形态

### 2.1 入口

放在现有「桌宠形象」里面，不新开一个设置大页：

```
设置 → 桌宠小鱼 → 桌宠形象
┌──────────────────────────────────────┐
│ [ 我的形象 ]  [ 创意工坊 ]            │  ← 新增页签
└──────────────────────────────────────┘
```

- 默认仍然是「我的形象」，不改变现有使用习惯。
- 切到「创意工坊」才加载工坊数据；**不塞进每 8 秒一次的 `pull()`**，避免面板一直请求远程。

### 2.2 工坊首页

```
┌──────────────────────────────────────────────────────┐
│ 创意工坊   [搜索形象 / 作者…]   [分类▾] [最新▾]      │
│                                                  [上传我的形象] │
├──────────────────────────────────────────────────────┤
│ 全部 · 治愈 · 搞怪 · 二次元 · 国风 · 原创 · 更多      │
├──────────────┬───────────────────────────────────────┤
│ 分类          │   ┌─────────┐  ┌─────────┐  ┌─────────┐
│ 全部 42       │   │ 预览图   │  │ 预览图   │  │ 预览图   │
│ 治愈系 12     │   │ 春日小鱼 │  │ 黑猫警长 │  │ 像素猫   │
│ 二次元 8      │   │ 作者 阿岚│  │ 作者 小K  │  │ 作者 阿豆│
│ 搞怪 5        │   │ ★4.8 1.2k│  │ 新 320   │  │ ★4.6 890│
│ 国风 3        │   │ [安装]   │  │ [已安装] │  │ [安装]   │
│               │   └─────────┘  └─────────┘  └─────────┘
└──────────────┴───────────────────────────────────────┘
```

卡片优先展示：预览图、名称、作者、标签、下载量/新上架、安装状态。
不搞表格，不搞复杂筛选；搜索 + 标签 + 排序三个就够 1.0 用。

### 2.3 形象详情

点卡片打开详情（弹窗，不跳页）：

```
┌──────────────────────────────┐
│        [大预览 / 动图]         │
│                              │
│ 春日小鱼 · v1.2              │
│ 作者：阿岚   下载：1.2k       │
│ 标签：治愈 / 原创 / 小鱼      │
│ 大小：18.6 MB  画布：1024×1024│
│ 需要插件：≥ 0.1.0             │
│                              │
│ 一套软软的春日配色，眨眼和     │
│ 摸头动作都重新画过。           │
│                              │
│ [安装这张]  [举报]  [版本记录] │
└──────────────────────────────┘
```

安装状态：

- `安装`：本地没有这张卡。
- `已安装`：本地 id 和版本都一致。
- `可更新`：本地有同 id，工坊版本更高。
- `需要新版插件`：`minPluginVersion` 高于当前插件版本。

安装完成后默认**不自动切换**当前形象；详情里提供「安装后设为当前」勾选，默认不勾。这样不会让用户逛一圈工坊，桌面上的鱼突然被换掉。

### 2.4 上传 / 投稿（1.0）

按钮「上传我的形象」打开两步弹窗：

1. **选 PSD**：可拖入 `.psd`，或从「我的形象」里选一张已经导入的。
2. **填信息**：名称、版本、简介、标签、作者名、许可协议、版权确认勾选。
3. **导出投稿包**：生成 `.dshpet` 下载。
4. **去投稿**：打开预填好的 GitHub Issue 模板，作者把 `.dshpet` 拖进 Issue 附件。

1.0 的投稿入口是 GitHub Issue，不是面板内直接上传。原因很简单：没有服务器时，面板拿不到「上传到哪」的地址；先把包做出来，投稿走人工。

### 2.5 我的投稿（1.0 可选）

如果 1.0 时间够，加一个很轻的「最近导出」列表：显示导出的文件名、时间、大小，方便作者找回自己的包。不做账号、不做审核状态同步。

---

## 三、1.0 技术方案

### 3.1 新增/修改文件

| 文件 | 改动 | 说明 |
|---|---|---|
| `lib/pet-skin.mjs` | 新增 `packSkin()` / `exportSkin(id)` / `inspectPackage(buf)` | 包格式和 `unzip()` 放在同一文件；不引入 zip 依赖 |
| `lib/pet-workshop.mjs` | 新建 | 工坊索引读取、缓存、搜索、下载安装、导出 |
| `index.js` | 新增 `handleWorkshopRoutes()` + 实例化 `workshop` | 路由前缀 `/api/deskpet/pet/workshop/`，不混进 skin 路由 |
| `client.js` | `SkinLibrary` 加 `tab` 状态 + 新增 `WorkshopPanel` 组件 + CSS | 复用现有 `h()` / `Seg` / 弹窗样式 |
| `workshop/index.json` | 新建 | 1.0 的工坊清单，放仓库里；可被远端同结构覆盖 |
| `package.json` | `files` 增加 `workshop` | 让内置兜底清单跟着插件包一起发布 |
| `tools/pet-skin-pack-test.mjs` | 新建 | 打包/解包往返测试 |
| `tools/pet-workshop-test.mjs` | 新建 | 索引、缓存、安装校验测试 |
| `selfcheck.mjs` | 加两行自检 | 工坊包往返、工坊安装拦截 |

### 3.2 包格式不变

继续用现有 `.dshpet`：

```
manifest.json
model.psd
preview.png
layers/*.png      （可选）
rig.json          （可选）
expressions.json  （可选）
sfx-*.wav         （可选）
```

现有 `skins.install()` 已经做了：zip 路径安全、扩展名白名单、总大小/单文件上限、PSD 文件头校验、manifest 校验、同 id 拒绝覆盖（除非 `force`）、覆盖时保留原有声音/称呼设置。工坊安装直接复用它，不另写一套安装逻辑。

**需要补的只有打包**：仓库没有 zip 依赖，`packSkin()` 用 Node 内置 `zlib.deflateRawSync` + 手写 CRC32，生成 store/deflate 都支持的 zip；不生成 zip64。

### 3.3 工坊索引 `workshop/index.json`

```json
{
  "schema": "deskpet-workshop/v1",
  "updatedAt": "2026-11-29T12:00:00+08:00",
  "items": [
    {
      "id": "spring-xiaoyu",
      "name": "春日小鱼",
      "author": "阿岚",
      "version": "1.2.0",
      "description": "一套软软的春日配色，眨眼和摸头动作都重新画过。",
      "tags": ["治愈", "原创"],
      "previewUrl": "https://example.com/workshop/spring-xiaoyu/preview.png",
      "downloadUrl": "https://example.com/workshop/spring-xiaoyu-1.2.0.dshpet",
      "sha256": "……",
      "bytes": 19503104,
      "canvas": 1024,
      "minPluginVersion": "0.1.0",
      "license": "CC-BY-NC-4.0",
      "status": "approved",
      "createdAt": "2026-11-20T10:00:00+08:00",
      "updatedAt": "2026-11-29T12:00:00+08:00"
    }
  ]
}
```

字段约束：

- `id`：必须和包内 `manifest.id` 完全一致；只允许小写字母/数字/`_`/`-`，最长 64。
- `version`：建议 `主.次.修订`；同一 id 新版本必须大于旧版本。
- `tags`：最多 5 个，每个 ≤ 12 字。
- `description`：≤ 500 字，纯文本。
- `license`：`CC-BY-4.0` / `CC-BY-NC-4.0` / `CC0` / `All-Rights-Reserved` 等固定枚举。
- `sha256`、`bytes`：安装前必须校验；不匹配直接拦。
- `status`：公开索引只放 `approved`；后台可以使用 `pending/rejected`，但不会下发到插件。

### 3.4 服务端接口

| 方法 | 路径 | 作用 |
|---|---|---|
| `GET` | `/api/deskpet/pet/workshop/status` | 是否配置、索引更新时间、缓存状态 |
| `GET` | `/api/deskpet/pet/workshop/list?q=&tag=&sort=` | 列表（带本地安装状态） |
| `POST` | `/api/deskpet/pet/workshop/install` | `{ id, force?, setCurrent? }` |
| `GET` | `/api/deskpet/pet/workshop/export?id=` | 下载本地形象的 `.dshpet` |
| `POST` | `/api/deskpet/pet/workshop/refresh` | 强制刷新索引（可选） |

写操作统一过现有 `isTrustedLocalRequest(req)` 跨源闸；`export` 也按同源处理，避免任意网页拉走用户本地 PSD。

### 3.5 安装流程

```
点「安装」
  → 检查 minPluginVersion
  → GET downloadUrl（60s 超时，content-length ≤ 50MB）
  → sha256、bytes 校验
  → skins.inspectPackage(buf) 预检 manifest（不落盘）
  → 核对 manifest.id / version 与卡片一致
  → skins.install(buf, { force: 已安装同 id })
  → 可选 skins.use(id, 当前人格)
  → 返回 skin + 本地列表
```

任何一步失败都给具体原因：网络、404、包太大、哈希不对、id 不匹配、PSD 头不对、包里有不允许的文件。不要用「安装失败」四个字糊过去。

### 3.6 导出流程

`skins.exportSkin(id)`：

- 只导出本地已安装形象，内置小鱼不允许导出。
- 读取 `manifest.json`、`model.psd`、`preview.png`、`layers/*.png`、`rig.json`、`expressions.json`、`sfx-*.wav`。
- 只允许现有白名单里的文件，不把 registry 里的私有设置（声音 id、称呼、绑定人格）写进包。
- 打包后走 `GET /pet/workshop/export?id=` 返回二进制，`Content-Disposition` 文件名用 `<id>-<version>.dshpet`。
- 导出的包必须能在另一台机器用现有「导入桌宠」重新装上，预览图、图层、PSD 都完整。

### 3.7 索引缓存与离线

- 缓存文件：`stateDir/workshop/index-cache.json`。
- 缓存内容：`{ fetchedAt, etag, index }`。
- TTL 10 分钟；点「刷新」强制拉。
- 拉取失败：用缓存并显示「工坊连不上，显示的是 xx 分钟前的缓存」。
- 插件包自带一份 `workshop/index.json` 作兜底；没有网络也能看到至少几张小样卡。
- 远端索引地址先写死为仓库 raw 地址，后续可做成配置项：
  `https://raw.githubusercontent.com/NEWJO123/dsh-deskpet-xiaoyu/main/workshop/index.json`

### 3.8 远程下载安全

- 只允许 `https:`，拒绝 `file:`、`http:`、`ftp:`。
- 拒绝 localhost、内网地址、链路本地地址；重定向最多 3 次。
- 响应 `content-length` 上限 50MB；实际读取再卡一次 50MB。
- 校验 `sha256` 和 `bytes`，不匹配不落盘。
- 包内仍然走现有 `unzip()` 的路径安全检查和大小上限。
- 工坊索引最多 2MB、最多 200 条；超出截断并提示。

---

## 四、1.0 投稿与发布流程

### 4.1 作者侧

1. 在插件里导入自己的 PSD，调好预览图、名称。
2. 「上传我的形象」→ 填版本/简介/标签/许可。
3. 导出 `.dshpet`。
4. 点「去投稿」打开 GitHub Issue 模板，填好的内容会自动带进去；把 `.dshpet` 拖进 Issue。

Issue 模板字段：

```
形象名称：
形象 id：
版本：
作者：
简介：
标签：
许可协议：
是否确认拥有发布权：是
```

### 4.2 维护者侧

1. 下载 Issue 附件，本地用「导入桌宠」试装。
2. 检查：预览是否正常、有没有露点/侵权、包大小、manifest id、版本号。
3. 用发布脚本登记：

```
node tools/workshop-publish.mjs --file spring-xiaoyu-1.2.0.dshpet --preview preview.png
```

脚本做：

- 调 `inspectPackage()` 校验包。
- 算 `sha256`、`bytes`。
- 复制到发布目录或提示上传 GitHub Release。
- 更新 `workshop/index.json`，按 id 合并，不重复。

4. 提交/发布 Release，插件点「刷新」即可看到。

### 4.3 下架

从 `workshop/index.json` 移除对应条目即可；已安装的用户本地不受影响。需要强制下架时，在索引里加 `blocked: true`，插件看到后把卡片标成「已下架」并禁止新安装。

---

## 五、2.0 正式投稿（后续）

### 5.1 形态

```
插件面板
  ├─ GET  /v1/index            → 已审核清单
  ├─ POST /v1/submit           → 上传 .dshpet + 元数据
  ├─ GET  /v1/download/<key>   → 下载包
  └─ GET  /v1/my/submissions   → 我的投稿状态（作者令牌）

管理端
  ├─ GET  /v1/admin/pending    → 待审列表
  ├─ POST /v1/admin/approve    → 通过并发布
  └─ POST /v1/admin/reject     → 驳回 + 原因
```

### 5.2 技术栈

- **Cloudflare Worker**：API 入口、鉴权、限流。
- **R2**：存 `.dshpet`、预览图、发布包。
- **D1**：存投稿、版本、审核状态、举报。
- **Turnstile**：挡机器批量上传。

### 5.3 数据表（最小）

```sql
skins(id, name, author, description, tags, license, status, created_at, updated_at)
versions(id, skin_id, version, download_key, sha256, bytes, canvas,
         min_plugin_version, changelog, status, created_at)
submissions(id, skin_id, version, author_name, author_contact,
            status, reject_reason, created_at)
reports(id, skin_id, reason, status, created_at)
```

### 5.4 上传限制

- 单包 ≤ 50MB。
- 每 IP 每小时最多 1 次投稿。
- 必须过 Turnstile。
- 审核前只进 `pending/`，不会出现在公开索引。
- 审核通过后才复制到 `approved/` 并更新索引。

### 5.5 2.0 先不做的

- 不做评分、评论、关注、作者主页。
- 不做付费/分成。
- 不做自动更新（只提示「可更新」，用户手动点）。
- 不做在线 3D 试穿；预览图 + 本地安装已经够。

---

## 六、实施计划

### 1.0（推荐先做）

| 阶段 | 内容 | 预估 |
|---|---|---|
| P0 | `packSkin` / `exportSkin` / `inspectPackage` + 往返测试 | 0.5–1 天 |
| P1 | `pet-workshop.mjs`：索引、缓存、搜索、下载安装 | 1 天 |
| P2 | `index.js` 路由 + 安全校验 | 0.5 天 |
| P3 | `client.js`：工坊页签、卡片、详情、安装状态 | 1.5 天 |
| P4 | 上传/导出弹窗 + GitHub Issue 模板 + 发布脚本 | 0.5–1 天 |
| P5 | 自检、回归、文档 | 1 天 |
| **合计** | | **约 5 个工作日** |

### 2.0（有投稿量后再做）

- Worker + R2 + D1 搭建：1–2 天。
- 投稿/审核接口：1 天。
- 面板内上传 + 我的投稿：1 天。
- 管理端审核页：1 天。
- 部署、域名、备案/网络测试：1–3 天（取决于国内访问方案）。
- **合计约 5–7 个工作日**，不含内容审核人力。

---

## 七、验收标准

### 1.0

- [ ] 无网络时工坊页仍能打开，显示内置样例和「离线」提示。
- [ ] 有网络时列表能按搜索/标签/排序筛选。
- [ ] 安装成功；重复安装同一 id 不会静默覆盖，必须确认。
- [ ] 更新版本能覆盖安装，并保留原来的声音/称呼设置。
- [ ] 哈希不对、id 不匹配、包太大、PSD 头不对的包全部被拦，错误信息是人话。
- [ ] 本地形象能导出 `.dshpet`，在另一台机器重新导入成功。
- [ ] 工坊远程请求不进入现有 8 秒 `pull()`。
- [ ] 现有形象库测试全过，无回归。

### 2.0

- [ ] 面板内能上传 PSD 并提交。
- [ ] 审核通过前不可见，通过后插件刷新可见。
- [ ] 驳回有原因，作者能看到状态。
- [ ] 举报能进后台队列。
- [ ] 上传接口有限流和 Turnstile。

---

## 八、风险与要主人定的事

### 风险

1. **国内访问**：GitHub raw / Releases 在部分网络下慢或打不开。1.0 先实测；如果目标用户主要在国内，2.0 建议直接上 Cloudflare R2 或国内对象存储 + 备案域名。
2. **版权/NSFW**：必须人工审核；作者提交时勾选「拥有发布权」，工坊保留下架权。
3. **PSD 隐私**：PSD 可能带作者名、电脑路径、历史记录。1.0 在投稿弹窗明确提示；2.0 可加「清除 PSD 元数据」选项。
4. **包大小**：PSD 动辄几十 MB，50MB 上限会挡掉一部分高清图；先按 50MB，不够再放宽到 80MB。
5. **作者身份**：1.0 无账号，作者名只是显示名，无法验证；2.0 再考虑 GitHub 登录或作者令牌。

### 需要主人拍板

1. **1.0 投稿走 GitHub Issue，还是直接上 2.0 的 Worker 上传？**
   - 推荐先 Issue，省服务器；如果面向普通网友，直接 2.0。
2. **包放哪里？** GitHub Releases / Cloudflare R2 / 国内对象存储。
3. **审核规则**：只审版权和 NSFW，还是也审画质/完成度？
4. **许可协议**：只允许 CC 系，还是允许「保留所有权利」？

---

## 九、不动的东西

- 不改现有 `.dshpet` 包格式和 `skins.install()` 的安全逻辑。
- 不改现有「我的形象」的导入、改名、声音、绑定流程。
- 不把工坊请求塞进 8 秒轮询。
- 不在 1.0 做账号、评论、评分、付费、自动更新。
- 不 push GitHub，发布前给主人看 diff 和包。
