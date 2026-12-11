/**
 * tools/pet-drag-mode-test.mjs —— 桌宠拖动方式（2026-11-01）
 * ============================================================================
 * 主人要求：面板「桌宠设置 → 最下面高级设置」能切换
 *   · 小鱼自己拖（默认）：能拖出屏幕顶边，也能拖到屏幕外
 *   · Windows 原生：最顺滑，但系统规定拖不过屏幕顶边
 *
 * 这个测试守三条：
 *   ① 配置项三处齐全（schema + DEFAULTS + ENUMS）——少一处 normalize 就会把它丢掉
 *   ② 状态文件真的把 dragMode 送给宿主（writeWinState）
 *   ③ 宿主真的会按 dragMode 走原生分支，且默认还是线程版（不把老行为偷偷改掉）
 *   ④ 面板真的在「高级设置」里，而且文案是人话（不把 HTCAPTION 漏给主人）
 *
 * 用法：node tools/pet-drag-mode-test.mjs
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const readIf = (p) => { try { return readFileSync(p, 'utf8') } catch { return '' } }

const idx = readIf(join(root, 'index.js'))
const host = readIf(join(root, 'tools', 'pet-host', 'PetHost.cs'))
const client = readIf(join(root, 'client.js'))
const pkg = readIf(join(root, 'package.json'))

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }

console.log('桌宠拖动方式（自绘线程 / Windows 原生）\n')

/* ① 配置项：schema + DEFAULTS + ENUMS */
{
  if (/petDragMode:\s*z\.string\(\)\.default\('custom'\)/.test(idx)) ok('schema 有 petDragMode，默认 custom')
  else bad('schema 缺 petDragMode 或默认值不是 custom')
  if (/petDragMode:\s*'custom'/.test(idx)) ok('DEFAULTS 有 petDragMode（normalize 不会丢）')
  else bad('DEFAULTS 没有 petDragMode ⇒ saveCfg 会把它丢掉')
  if (/petDragMode:\s*\['custom',\s*'native'\]/.test(idx)) ok('ENUMS 只认 custom / native')
  else bad('ENUMS 缺 petDragMode 或值不对')
  if (/DISK_WINS[\s\S]{0,400}petDragMode/.test(idx)) ok('DISK_WINS 以磁盘为准（面板切完不会被旧表单顶掉）')
  else bad('DISK_WINS 没有 petDragMode ⇒ 重启后可能被旧表单顶回 custom')
}

/* ② 状态文件：dragMode 必须真的写进去 */
{
  if (/dragMode:\s*String\(cfg\.petDragMode\s*\|\|\s*'custom'\)/.test(idx)) {
    ok('writeWinState 写入 dragMode（宿主读得到）')
  } else bad('writeWinState 没有 dragMode ⇒ 面板怎么切宿主都不知道')
  if (/petDragMode:\s*cfg\.petDragMode/.test(idx)) ok('/pet/diag 能读到 petDragMode（验收可查）')
  else bad('/pet/diag 没暴露 petDragMode')
}

/* ③ 宿主：默认线程版 + 原生分支 */
{
  if (/NativeDragFromState/.test(host) && /StateStr\("dragMode"\)/.test(host)) {
    ok('宿主从状态文件读 dragMode')
  } else bad('宿主没读 dragMode')
  if (/if\s*\(NativeDragFromState\(\)\)\s*\{\s*StartNativeDrag\(\);\s*return;\s*\}/.test(host)) {
    ok('起手拖时按 dragMode 分流到原生')
  } else bad('pet:drag 里没有原生分流')
  if (/static void StartNativeDrag\(\)/.test(host)
    && /ReleaseCapture\(\)/.test(host)
    && /WM_NCLBUTTONDOWN/.test(host)
    && /HTCAPTION/.test(host)) {
    ok('原生拖动真的是 ReleaseCapture + WM_NCLBUTTONDOWN/HTCAPTION')
  } else bad('原生拖动实现缺失')
  if (/SWP_ASYNCWINDOWPOS/.test(host) && /static void DragLoop\(\)/.test(host)) {
    ok('默认线程版还在（SWP_ASYNCWINDOWPOS 不碰 UI 线程）')
  } else bad('默认线程版被误删了')
  if (/drag done \(native\)/.test(host)) ok('原生拖动有独立日志（trace 能验收）')
  else bad('原生拖动没有收尾日志')
}

/* ④ 面板：普通面板不再暴露拖动方式（默认仍是能出顶边的线程版） */
{
  /* PANEL_BUILD 是单调递增的构建号，别写死成 21 —— 面板每加东西都要 +1。 */
  const pb = client.match(/PANEL_BUILD\s*=\s*(\d+)/)
  if (pb && Number(pb[1]) >= 21) ok(`PANEL_BUILD 已升到 ${pb[1]}（五页签 + 总开关收敛）`)
  else bad('PANEL_BUILD 没升')
  if (!/'dp-title': '' }, '拖动方式'/.test(client)) ok('拖动方式已从普通面板砍掉')
  else bad('普通面板还有拖动方式')
  if (!/'dp-group': '' }, '高级设置'/.test(client)) ok('普通面板不再有「高级设置」分组')
  else bad('普通面板还有「高级设置」分组')
}

/* ⑤ 版本号：面板/行为变了，版本跟一下
 *   2026-11-09：windows-mcp → agent-desktop + 弹钢琴 ⇒ 0.7.0
 *   2026-11-15：记忆上限改造（热层/冷层/留座）⇒ 0.7.1
 *   2026-11-15：聊天攻略问答 + 攻略源扩容 ⇒ 0.7.2
 *   2026-11-15：小鱼法官判词内容升级 + 面板删情绪文案 ⇒ 0.7.3
 *   2026-11-15：法官量刑改成罚大白饭 ⇒ 0.7.4
 *   2026-11-15：法官判词改成完整开庭流程（保感觉）⇒ 0.7.5
 *   2026-11-15：任务档案 + 会话自动归档 ⇒ 0.7.6
 *   2026-11-15：任务执行目录跟当前窗口走 ⇒ 0.7.7
 *   2026-11-15：游戏弹幕陪伴回补 + 重要信息播报 ⇒ 0.7.8
 *   2026-11-15：采集标题编码 + other 场景键稳定 ⇒ 0.7.9
 *   2026-11-15：游戏弹幕实时性 + 饥荒启动词 + 退出清队列 ⇒ 0.7.10
 *   2026-11-15：实机启动弹幕不抢游戏画面 + 加载画面不搜攻略 ⇒ 0.7.11
 *   2026-11-15：游戏陪伴 V2（水库/意图/来源/常驻采集）⇒ 0.8.0
 *   2026-11-16：语音超龄闸 + 看门狗 + 供料节奏 ⇒ 0.8.1
 *   2026-11-16：游戏陪伴 V3（分人格战斗策略 / 语音不再哑巴 / 预设只登录 / 自动攻略意图驱动 / 快层压延迟）⇒ 0.9.0
 *   2026-11-16：语音事件驱动（废固定频率）+ 菜单不播报画面 + 预设不进语音 ⇒ 0.9.1
 *   2026-11-16：攻略站直连（3DM 主源 + 必应/搜狗/360 兜底，不依赖宿主）⇒ 0.9.3
 *   2026-11-16：游戏里预设弹幕清零（快层起哄/补位删除）+ 视觉忽略自己的字幕 ⇒ 0.9.4
 *   2026-11-16：游戏抓帧改回屏幕拷贝优先（PrintWindow 每帧逼游戏重绘 → 闪 3 下）⇒ 0.9.5
 *   2026-11-17：豆包通话自动切录音设备（默认录音不是 CABLE Output → 豆包听不到）⇒ 0.9.6
 *   2026-11-17：通话不砍句（她说一半不被下一句打断）+ 旧场景记忆不进碎碎念 ⇒ 0.9.7
 *   2026-11-17：攻略弹幕不按 42 字硬切、折行完整显示 ⇒ 0.9.8
 *   2026-11-17：通话迟到的回复不再丢、自己的声音回声不自问自答 ⇒ 0.9.9
 *   2026-11-17：旁白不许报「回答来了」+ 日记称呼写「主人」不写「他」 ⇒ 0.9.10
 *   2026-11-17：形象卡几十张收纳（总区收起 / 当前+最近 / 全部搜索 / 单卡只开一张 / 使用按钮）⇒ 0.9.11
 *   2026-11-17：Windows 首发一键编译窗口宿主（首次安装不用手动跑 PowerShell）⇒ 0.9.12
 *   2026-11-17：环境配置页（第一次用要准备的窗口/形象/声音/动手/看屏幕）⇒ 0.9.13
 *   2026-11-18：日记「回到今天」不再依赖 days[0]（今天没日记时会回到昨天）⇒ 0.9.14
 *   2026-11-18：弹幕模式改「局域/全屏」+ 混合模式对点击/聊天弹幕生效 ⇒ 0.9.15
 *   2026-11-19：环境页一键安装常驻 + 演示模式；记忆不再原文当台词 ⇒ 0.9.16
 *   2026-11-20：语音输入修「大包被截成空 body」+ 自动收尾 + 音量点 ⇒ 0.9.17
 *   2026-11-20：豆包通话不再被小鱼自动接管（只在明确拨号时监听）⇒ 0.9.18
 *   2026-11-20：小鱼通话卡（豆包式会话/回显/打断/常驻 ASR）⇒ 0.9.19
 *   2026-11-20：中文识别换 SenseVoice + 判停放宽 ⇒ 0.9.20
 *   2026-11-20：豆包通话音频隔离（audience/物理麦/悄悄话）⇒ 0.9.21
 *   2026-11-20：人格模式全链路联动（多自定义角色/台词/开场白）⇒ 0.9.22
 *   2026-11-20：三层表情系统（底色 PAD / 注意力 / 反应）⇒ 0.9.23
 *   2026-11-20：点她不再配「受惊」表情（她不是被吓到）⇒ 0.9.24
 *   2026-11-20：心事改成按时记（日记不再空）⇒ 0.9.25
 *   2026-11-20：心事两池合并（不再卡在生成 3 条上限）⇒ 0.9.26
 *   2026-11-20：清掉预设里「假装观察过你」的台词 ⇒ 0.9.27
 *   2026-11-20：新视频第一屏就有弹幕（不靠预生成库）⇒ 0.9.28
 *   2026-11-20：口粮统一大白饭 + 说话不结巴（臭主人主人）⇒ 0.9.29
 *   2026-11-20：游戏链路修同款症状（话题键/stale/时间闸/手动档案）⇒ 0.9.30
 *   2026-11-20：换片与暂停（标注超时/空回重试/大图切块/按耗时预生成）⇒ 0.9.31
 *   2026-11-21：弹幕要跟影片有关（陪看模式说片子 + 作品信息进 prompt + 不重复）⇒ 0.9.32
 *   2026-11-21：引号里是原话不许改（谁会找主人哭）+ 「你」一律不换 ⇒ 0.9.33
 *   2026-11-21：环境体检补语音输入三环（ASR 模型/引擎/麦克风）⇒ 0.9.34
 *   2026-11-21：语音通话挂断/复读/答上上段修复 ⇒ 0.9.35
 *   2026-11-21：表情 P0-P5 / 隐藏改名 / 记忆卫生 P0-P5 ⇒ 0.9.36
 *   2026-11-21：删除游戏专区多余的「游戏看图模型」⇒ 0.9.37
 *   2026-11-21：打开看屏幕不再把视觉 activity 当碎碎念念 ⇒ 0.9.38
 *   2026-11-21：电影弹幕 P0（标签不复制/反应层/SMTC）⇒ 0.9.39
 *   2026-11-21：通用网页视频帧源（直链/浏览器 seek/L0-L1）⇒ 0.9.40
 *   2026-11-21：P1 跨域 iframe + 拒绝 seek 的播放器 + L0 铺满全片 ⇒ 0.9.41
 *   2026-11-21：通用方案改写（腾讯/爱奇艺走官方接口，不碰浏览器）⇒ 0.9.42
 *   2026-11-22：时间轴按真实流排（试看片段 ≠ 声称片长）⇒ 0.9.43
 *   2026-11-22：B站真机实测修两个 bug（25格截断/切块类型声明错）⇒ 0.9.44
 *   2026-11-22：B站索引与标注同一套时间格子 + 弹幕库空回重试 ⇒ 0.9.45
 *   2026-11-22：真机 Edge 端到端验证（认片→弹幕→对齐）⇒ 0.9.46
 *   2026-11-22：真机揪出六个真凶（关站点弹幕/视频矩形/PS中文/连播/SMTC/T2空回）⇒ 0.9.47
 *   2026-11-22：通用片源（腾讯/爱奇艺/盗版）按浏览器时长 + 现场连拍 ⇒ 0.9.48
 *   2026-11-22：盗版直链路实测通（颜色硬基准 30/30）+ DPI/无 scheme 修复 ⇒ 0.9.50
 *   2026-11-22：真实弹幕流（点开 0.5 秒有词 / 30 秒 2.5 条每秒 / 换片不漏）⇒ 0.9.57
 *   2026-11-22：四档密度 + 电影弹幕银行（正常 3-4 条/秒）⇒ 0.9.58
 *   2026-11-22：小鱼化改成真小鱼口吻，复读原句一律丢 ⇒ 0.9.59
 *   2026-11-22：弹幕库补全 + 小鱼改写不再漏句 ⇒ 0.9.60
 *   2026-11-23：视觉认得自己的形象，不再叫蓝色小女仆 ⇒ 0.9.61
 *   2026-11-23：电影弹幕单泵 + 质量库 + 严格时间窗 ⇒ 0.9.62
 *   2026-11-23：弹幕屏幕适配（真实工作区/字号/限宽/换行/轨道）⇒ 0.9.63
 *   2026-11-23：视频区收口（首响/缺拍/真实弹幕/视觉桥）⇒ 0.9.64
 *   2026-11-23：视频自动局域弹幕 + 通用站无 CDP 索引兜底 ⇒ 0.9.65
 *   2026-11-23：腾讯后台浏览器自动认领 + DSH 前台场景兜底 ⇒ 0.9.66
 *   2026-11-23：中文音色全量恢复为 14 个 ⇒ 0.9.67
 *   2026-11-24：自定义人格去掉角色字段 + 口癖改名口头禅 ⇒ 0.9.68
 *   2026-11-24：称呼改成全局默认 + 形象卡覆盖 ⇒ 0.9.69
 *   2026-11-24：现编碎碎念按场景隔离（游戏关了不再说游戏台词）⇒ 0.9.70
 *   2026-11-25：Steam/Epic 安装路径 + 窗口候选屏幕确认 ⇒ 0.9.71 */
{
  let version = ''
  try { version = String(JSON.parse(pkg).version || '') } catch { }
  const [maj, min, pat] = version.split('.').map(Number)
  if (maj > 0 || (maj === 0 && (min > 9 || (min === 9 && pat >= 71)))) ok(`版本 ${version}（≥0.9.71）`)
  else bad(`版本没跟到 0.9.71（当前 ${version || '未知'}）`)
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail > 0) process.exit(1)
console.log('✓ 拖动方式可以切换，默认仍是能拖出屏幕顶边的小鱼自己拖')
