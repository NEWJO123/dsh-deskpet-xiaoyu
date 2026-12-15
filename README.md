# dsh-deskpet-xiaoyu —— 桌宠（浮在所有窗口上）

> **当前首发范围：Windows 10/11 x64。** macOS / Linux 暂不在首发支持范围，相关宿主和采集能力在路线图中。

一个 DSH 插件：桌宠以**置顶逐像素透明窗**浮在整个桌面（所有窗口之上），
跟宿主里的其它插件联动；不装别人也能自己活。

## 能做什么

- **她看得见你在干嘛**（设计初衷）：读 DSH 会话事件（只读），用鱼的口吻在旁边说
  「主人在看 index.js」「主人刚才说『…』」—— 读不到就说看不见，不编
- **她听得懂话**：输入框里说「现在几点了」「今天几号」「跳个舞」「我饿了」「你是谁」，
  本地意图 **0 延迟 0 token** 直接答 + 做动作；没听懂才交给模型（接了就有，没接就明说）
- **弹幕**：局域（只在她身边飘）/ 全屏（独立穿透窗铺满整屏）/ 弹幕聊天（她回你用弹幕滚）
- **语音 + 嘴型**：后端 edge-tts 合成，用**音频振幅**驱动嘴型 —— 响就张嘴、气口合上，天生对得上
- **喂饭 / 维修工 / 叫她回来 / 她的日记（彩蛋）**：右键菜单里全有
- **走动 + 眼随鼠标**；**MBTI 四人格**（INFP 治愈 / ENTP 毒舌 / ESFP 元气 / ISTJ 维修工）——
  台词、弹幕、聊天口吻、动画节奏全跟人格走
- **👁 她真的能看屏幕了**（V2，2026-10-30）：接的是 DSH 原生图片输入
  （`attachments.saveImage` → `ImageBlock` → `llm.stream`），**不是 OCR、不是亮度统计**。
  她自己判断什么时候该看（换场景 / 画面剧变 / 到点了），看完用自己的人话说一句，
  并且**说得出"我看见了什么、依据在哪、哪些看不清"**。
  默认**关着**；只截**前台窗口**不截整屏；每次外发写 `vision.log`；有每小时/每天预算闸。
  **全插件只有一个视觉权限开关**（`vision-settings.json` 的 `on`）：游戏陪伴、自动攻略、电影陪伴、智能弹幕等只是功能开关，只消费权限、不会反过来把它打开；关着时这些功能都不截屏。场景范围与「测试当前窗口」收在设置页的「高级设置 → 诊断」里。
  详见 [V2-真视觉与感知.md](V2-真视觉与感知.md)

## 创意工坊

「设置 → 桌宠小鱼 → 桌宠形象」里有 **我的形象 / 创意工坊** 两个页签。

- **逛**：工坊里是别人做好的形象卡（预览图、作者、标签、大小）。搜索、标签、排序三个就够用。
- **装**：点「安装」→ 插件按索引下载 `.dshpet` → 校验 sha256 / 大小 / 包内 id 与版本 → 交给形象库自己的安全检查 → 落盘。装完**不会自动换掉你桌上的鱼**（详情里可以勾「装完顺便换成这张」）。
- **导**：任何一张自己导入的形象都能导出成 `.dshpet`，换台机器用「导入桌宠」就能装回去。导出的包只带素材和公开信息，**不带**声音、称呼、人格绑定这些设置。
- **断网也能开**：索引有 10 分钟缓存和插件内置兜底；连不上会显示「几分钟前的缓存 + 原因」，不会给一张空白页。

索引地址默认是仓库里的 [`workshop/index.json`](workshop/index.json)，可用环境变量
`DSH_DESKPET_WORKSHOP_INDEX` 换成自己的镜像。索引只认 `https` 公网地址，拒绝本机与内网。

### 投稿我的形象

1. 在面板里导入自己的 PSD，调好预览图和名字；
2. 用「创意工坊 → 我的形象 → 导出」拿到 `<id>-<版本>.dshpet`；
3. 按 [投稿模板](.github/ISSUE_TEMPLATE/workshop-submit.yml) 开一个 Issue，把 `.dshpet` 拖进评论框；
4. 维护者审核后登记进索引，大家在工坊点「刷新」就能看到。

维护者登记用 `node tools/workshop-publish.mjs --file <x.dshpet> --preview <png> --description "…"`
（默认 **dry-run**，确认无误再加 `--write`；脚本不碰 git/push/Release）。

## 安装（给 AI / 自动部署）

> 如果用户只给了仓库地址、说「按安装说明部署」，照下面执行，**不要向用户要安装路径**——路径由执行安装的 AI 自己选。

1. **自己选一个固定目录**（不要用临时目录；装好后不能移动/删除），把仓库克隆进去：

   ```bash
   git clone https://github.com/NEWJO123/dsh-deskpet-xiaoyu.git <你选的固定目录>
   ```

2. **装进 DSH**（二选一）：
   - 有 `plugin_manager` 工具：`install_bundle`，target = 该目录的绝对路径
   - 没有该工具：`dsh plugin --profile <当前profile> add link:<该目录绝对路径>`

3. **提醒用户重启 DSH**（bundle 层要重启才组装）。

4. 重启后打开 **设置 → 桌宠 → 「环境配置」页**，按页面提示装依赖。

5. **验收**：桌宠窗口能正常出现、默认形象（小小鱼）显示、能说话。

**「环境配置」页**打开会自动检查运行依赖；「一键安装」常驻（环境全好时也能看到，只是没有可装的项时禁用），缺什么就一键安装，不能自动装的项会展开详细步骤和「复制给 DSH」指令。想测试或向别人介绍完整流程，点「演示安装流程」即可，不会改动电脑。

如果窗口宿主还没编译，页面会给「一键安装」；第一次会下载 WebView2 / SharpDX，等一两分钟就好。也可以手动跑下面的 `build-host.ps1`。

> **一键安装的范围（重要）**：它只会自动处理 **WebView2 Runtime、窗口宿主 PetHost.exe（编译）、edge-tts（仅当系统已有 Python）**。
> **Python 本体、.NET Framework 4.8、ffmpeg / ffprobe、语音识别模型 / sherpa-onnx、VB-CABLE、麦克风** 都需要按页面提示手动安装或处理。
> 所以「一键安装」不等于「全部装好」——基础显示和语音通常能搞定，电影专区、语音输入、豆包通话仍需额外配置。

**内置小小鱼的运行素材随仓库发布**（`assets/pet/sprite/`，含 `model.psd`，引擎可直接加载）。
`assets/pet/psd/` 是可选的分层 PSD 源文件，不随仓库发布（主人私货）；要换素材时把分层图放进去再跑：

```bash
python tools/pet-build.py    # 生成 sprite 渲染包 + 道具层 + manifest
```

窗口宿主（`tools/pet-host/PetHost.exe`）是 C# + WebView2，需要本机编译一次（会顺带编译演奏器 `pet-performer.exe`）：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools\pet-host\build-host.ps1
```

**桌面工具服务本身内置好了，不用配端口/token。** 语音另需 Python + edge-tts，环境配置页会检查并一键安装（有 Python 时）。
`tools/agent-desktop/agent-desktop-win32-x64.exe`（3.6MB，Apache-2.0）是随包发布的；
插件第一次用会把它和演奏器复制到 `%LOCALAPPDATA%\dsh-deskpet-xiaoyu\` 再运行
（⚠️ 直接从仓库目录所在的深路径启动会拿不到按键，这是实测结论，不是多此一举）。

## 结构

| 路径 | 是什么 |
|---|---|
| `index.js` | 宿主半端：Config、窗口守护、状态文件、`/api/deskpet/*` |
| `client.js` | 设置页（五个页签：桌宠设置 / 游戏专区 / 电影专区 / 实验预览 / 环境配置；「环境配置」把第一次要准备的环境检查收成一页，游戏/电影的认片、建索引、预处理、状态桥、记忆等手动入口全在后台；单一「看屏幕」视觉权限 + DSH 官方控件） |
| `lib/pet-brain.mjs` | **她的脑子**：本地意图（时间/日期/卖萌/跳舞/挥手/困/喂饭/身份）+ 可选真模型 + 动作白名单 |
| `lib/pet-observe.mjs` | **她的眼睛（旧）**：把 DSH 会话事件翻成鱼话（只读，读不到返回 null） |
| `lib/pet-vision.mjs` | **她真正的眼睛（V2）**：抓前台窗口 → 存成 DSH 附件 → 真模型看图 → 结构化结果（看见/依据/置信度/看不清）+ 隐私与预算闸 |
| `lib/pet-perceive.mjs` | **她的判断力（V2）**：什么时候该看、看到什么、该不该说；写 `decision.log` 与场景会话记忆 |
| `tools/pet-grab.ps1` | 抓前台窗口成 JPEG（纯读屏，无输入注入，DPI 感知） |
| `lib/pet-diary.mjs` | **她的日记**：按天追加、去重、"感人"判定 |
| `lib/pet-tts.mjs` | 语音合成（edge-tts）+ 缓存 |
| `tools/pet-host/` | 窗口本体（C# + WebView2，逐像素透明）+ 编译脚本 |
| `tools/pet-host/pet-performer.exe` | **弹钢琴演奏器**（独立进程；支持和弦，SendInput keydown/keyup，1–5ms 精度） |
| `lib/pet-agentdesktop.mjs` | **她的手和眼**：agent-desktop 生命周期 + 11 个工具映射 + Snapshot 渲染（headless，不抢焦点） |
| `lib/pet-piano.mjs` | 钢琴谱面解析 → agent-desktop batch（单音）/ 演奏器 exe（和弦） |
| `tools/agent-desktop/` | 内置 agent-desktop 1.2.0（Rust 单文件，Accessibility Tree + 光标 overlay） |
| `tools/pet-page/` | 页面：引擎（PSD 分层 + 参数动画）、弹幕、日记 |
| `assets/pet/sprite/` | 内置小小鱼运行素材（manifest、图层、道具、音效、model.psd） |
| `personas/*.json` | MBTI 人格档案 |

## 与别的插件的连接

**宠物不认识任何具体插件。** 它只认一个形状：`{ state, activity, note, at }`。
谁想告诉她"这一刻在干嘛"，两条路任选：

1. `ctx.provide('deskpetStateSource', { name, read })`（优雅路径）
2. 往自己家写 `deskpet-source.json`（文件广播兜底，不依赖 harness API，60 秒内有效）

不装任何插件时她自己算状态 —— 这是"独立"的一部分，不是降级。

## 自检

```bash
node selfcheck.mjs                    # 全套（包结构/独立/宿主/配置/语音/弹幕/孤儿模块/单测）
node tools/panel-render-check.mjs     # 面板渲染（离线 React 替身）
node tools/pet-brain-test.mjs         # 她的脑子/眼睛/日记
```

## 许可

代码 MIT。内置小小鱼的 sprite 运行素材随仓库发布；`assets/pet/psd/` 分层源文件不在仓库，版权归其作者。
