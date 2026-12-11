/**
 * 双桌宠实例接线离线单测（静态断言，不启进程 / 不编译 C#）。
 * 跑法：node tools/pet-cast-api-test.mjs
 */
import { readFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const read = (p) => { try { return readFileSync(join(root, p), 'utf8') } catch { return '' } }
const stripComments = (s) => String(s || '').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1 ')
let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const has = (s, re, m) => re.test(s) ? ok(m) : bad(m)

console.log('双桌宠：宿主进程')
const host = read('tools/pet-host/PetHost.cs')
for (const [re, m] of [
  [/--instance/, 'Main 解析 --instance'],
  [/--state-file/, 'Main 解析 --state-file'],
  [/Instance != "main" && Instance != "partner"/, 'instance 只认 main/partner'],
  [/"pet-window-state" \+ Suffix/, '状态文件按实例命名'],
  [/"pet-cmd" \+ Suffix/, '指令文件按实例命名'],
  [/"pet-window-pos" \+ Suffix/, '位置文件按实例命名'],
  [/"pet-host" \+ Suffix/, '日志按实例分开'],
  [/PosFile/, '位置读写统一用 PosFile'],
  [/string path = CmdFile;/, '页面动作写到自己的 CmdFile'],
  [/"deskpet-webview" \+ Suffix/, '窗口标题带实例后缀'],
  [/instance=" \+ Instance/, '页面 URL 带 instance 参数'],
  [/Instance == "main" && HasOtherWindow/, '互斥只针对 main，partner 不受限'],
  [/if \(t == "deskpet-webview"\)/, '只认主宠窗口标题，不误伤搭档'],
  [/,\\"instance\\":\\"" \+ Instance/, '位置上报带实例（B6）'],
  [/Local\\\\deskpet-main-/, '互斥体名带家目录指纹（B11）'],
  [/SHA1\.Create\(\)/, '指纹用 SHA1（B11）'],
  [/bool isMain = \(Instance == "main"\)/, '搭档右键只留无全局副作用的项（B5）'],
  [/danmaku\.html\?instance=" \+ Instance/, '全屏弹幕窗口带实例（B10）'],
  [/pet-udf" \+ Suffix/, '主窗 udf 按实例（B26）'],
  [/pet-udf-danmaku" \+ Suffix/, '弹幕窗 udf 按实例（B26）'],
  [/pet-host-main\.pid/, '宿主落 PID 文件（B19）'],
]) has(host, re, m)
if (/Instance == "main" && HasOtherWindow/.test(host)) ok('主宠 + 搭档可同时显示（互斥没落到 partner 上）')
else bad('互斥没有限定 main')

console.log('双桌宠：后端多进程与独立状态')
const idx = read('index.js')
for (const [re, m] of [
  [/createCast\(/, '初始化名册'],
  [/const children = \{ main: null, partner: null \}/, '两只进程各自管理'],
  [/aliveOf\('partner'\)/, '搭档存活判断'],
  [/spawnOne\('partner'\)/, '会拉起搭档进程'],
  [/\['--instance', 'partner'\]/, '搭档带 --instance 参数'],
  [/cast\.partnerVisible\(crosstalkActive\(\)\)/, '显隐偏好驱动第二只'],
  [/'pet-window-state-' \+ inst/, '搭档独立状态文件'],
  [/const wsFile = inst === 'main'/, 'writeWinState 按实例选文件'],
  [/instance: inst,/, '状态文件带 instance 字段'],
  [/const r = cast\.resolve\(inst/, '每只独立解析形象/人格/语音'],
  [/voice_profile: r\.voiceProfile/, '每只带自己的语音档案'],
  [/writeWinState\(null, 'partner'\)/, '主宠刷新时同步搭档状态'],
  [/\/pet\/cast\/state/, 'GET 名册状态'],
  [/\/pet\/cast\/config/, 'POST 名册配置'],
  [/bindings: cast\.read\(\)\.bindings/, '形象卡绑定表随形象列表下发'],
  [/skin_actions:/, '动作设置随状态文件下推'],
  [/skin_expression_mode:/, '表情模式随状态文件下推'],
  [/performing: crosstalkActive\(\)/, '解析形象时带上是否正在表演'],
  [/\/pet\/skin\/rename/, '形象改名接口'],
  [/\/pet\/skin\/settings/, '卡片设置接口'],
  [/\/pet\/skin\/import-psd/, '原始 PSD 导入接口'],
  [/\/pet\/skin\/preview/, 'PSD 缩略图落盘接口'],
  [/crosstalkUntil = Date\.now\(\)/, '开讲打开表演窗口'],
  [/crosstalkUntil = 0/, '停讲收回搭档'],
  [/partner_alive:/, '诊断报搭档是否在跑'],
  [/const speechPartner = createSpeechQueue\(\)/, '两只各一个语音队列'],
  [/const crosstalkGate = \(item\)/, '双口轮流闸'],
  [/t <= crosstalkAcked/, '拍子在前面的播完才放行（不串声）'],
  [/const enqueueByRole = \(item\)/, '相声按角色投递'],
  [/role === 'partner' \? speechPartner : speech/, 'peng 词归搭档队列'],
  [/clearKindBoth/, '停讲/试听清两只队列'],
  [/speechOf\(u\.searchParams\.get\('instance'\)\)\.next\(crosstalkGate\)/, 'next 按实例分流 + 轮流闸'],
  [/speechOf\(b && b\.instance\)\.ack/, 'ack 按实例分流'],
  [/crosstalkAcked\+\+/, '拍子播完计数'],
  [/crosstalkAcked = 0/, '开讲/停讲重置轮流闸'],
  [/killAdoptedMain/, '卸载/收摊连手动那只一起收（B19）'],
  [/认领手动启动的主宠/, 'keeper 认领手动主宠（B19）'],
  [/partner: speechPartner\.state\(\)/, '诊断报搭档队列'],
  [/const posPartnerFile = join\(stateDir, 'pet-window-pos-partner\.json'\)/, '搭档位置独立文件（B6）'],
  [/body\?\.instance === 'partner' \? posPartnerFile : posFile/, '位置按实例落盘（B6）'],
  [/readRawBody\(req, 2 \* 1024 \* 1024\)/, 'Studio 保存走 2MB raw 通道（B8）'],
  [/writeWinState\(\{ voice_pause_at: Date\.now\(\) \}, 'partner'\)/, '试听暂停同时通知搭档（B9）'],
  [/（B38）相声拍被清了 = 表演中断/, '试听中断表演 ⇒ 当场收搭档（B38）'],
  [/providers: VOICE_PROVIDERS/, '语音服务白名单下发给面板（B20）'],
  [/Date\.now\(\) - Number\(item\.createdAt \|\| 0\) > 90_000/, '轮流闸 90 秒兜底放行（B17）'],
  [/skin_rig:/, 'rig 设置随状态文件下推（B7）'],
  [/!m\.dispatched && !p\.queued && !p\.dispatched/, '两队列空 ⇒ 当场收搭档（B16）'],
  [/clearKindBoth\('crosstalk'\)[\s\S]{0,60}crosstalkAcked = 0/, '开讲先清旧拍（B17）'],
  [/const mainUp = aliveOf\('main'\) \|\| Boolean\(mainPidAlive\(\)\)/, '认领的主宠也算活着（B23）'],
]) has(idx, re, m)

console.log('双桌宠：面板与页面')
const cli = read('client.js')
for (const [re, m] of [
  [/\/pet\/cast\/state/, '面板拉名册状态'],
  [/castConfig/, '名册保存'],
  [/'脱口秀'/, '脱口秀选项'],
  [/开始一段/, '开始一段按钮'],
  [/停止脱口秀/, '停止脱口秀按钮'],
  [/脱口秀角色/, '统一绑定里有脱口秀角色'],
  [/ctPerform/, '开始一段有实现'],
  [/ctStop/, '停止有实现'],
  [/形象卡/, '有形象卡第一屏'],
  [/绑定设置/, '有统一绑定设置'],
  [/按模式设置/, '绑定表支持按模式设置'],
  [/改名/, '形象卡可改名'],
  [/导入桌宠/, '有导入桌宠入口'],
]) has(cli, re, m)
/* 🔴 2026-11-10 主人令：形象卡删掉「动作」「表情」两个下拉。
 *   ⚠️ 先剥注释 —— 我在注释里写着"删掉自定义表情"，不剥会误判。 */
const cliCode = String(cli).replace(/\/\*[\s\S]*?\*\//g, ' ')
if (!/默认表情|自定义表情/.test(cliCode)) ok('形象卡不再有「默认/自定义表情」下拉（主人已删）')
else bad('「默认/自定义表情」又出现在面板上了')
if (!/两只桌宠各自绑形象/.test(cli)) ok('旧版「两只各自绑形象」入口已移除（绑定只在统一设置里）')
else bad('旧版「两只各自绑形象」入口还在 —— 绑定又散回两处了')
if (!/双口相声/.test(stripComments(cli))) ok('双口相声入口已隐藏（只留脱口秀）')
else bad('双口相声入口还在')
if (!/第二只桌宠/.test(stripComments(cli))) ok('第二只桌宠设置已隐藏')
else bad('第二只桌宠设置还在')
const pet = read('tools/pet-page/pet.js')
for (const [re, m] of [
  [/let petInstance/, '页面认自己的 instance'],
  [/window\.__petInstance/, '暴露 instance 给排障/语音分流'],
  [/if \(j\.instance\) petInstance/, '状态文件里也能覆盖 instance'],
  [/speech\/next\?instance=/, '页面按自己的实例取队列'],
  [/instance: petInstance/, 'ack 带实例'],
  [/isPartnerInst && seg && seg\.role === 'partner'/, '搭档窗口自己的词动自己的嘴'],
  [/pitch: myPitch, rate: myRate/, '语音档案的音调/语速带进合成'],
  [/builtin-fallback/, '内置形象与首帧兜底同一个 key（B3）'],
  [/这些开关回主宠/, '搭档窗口不碰全局开关（B5）'],
  [/聊天要在主宠那边说/, '搭档窗口的聊天入口有说明（B5）'],
  [/applySkinLayerSettings/, 'rig 图层设置应用到桌宠（B7）'],
  [/o\('eye' \+ s \+ 'Close'\)/, '锚点偏移与 Anime2.5DRig 同字段（B7）'],
  [/if \(String\(item\.text \|\| ''\)\.trim\(\)\) \{/, '所有语音播报都先冒气泡（B18 升级：不再只搭档）'],
  [/petInstance === 'partner'\) on = false/, '直播弹幕只归主宠（B27）'],
  [/applySkinRigLive/, 'rig 热应用（B22）'],
  [/curVoiceSrc = src/, '播报音源也登记（B31）'],
  [/\{ quiet: true \}/, 'fresh 首帧兜底失败静默（B24）'],
  [/const slots = \[\]/, '图层顺序照 rig 排（B28，2026-11-07 改为只重排登记过的层）'],
  [/for \(const L of layers\) renderer\.dispose\(L\)/, '热切换释放旧纹理（B32）'],
  [/if \(Number\.isFinite\(d\)\) L\.depth = clamp\(d, -10, 10\)/, 'depth=0 不被旧值顶掉（B33）'],
]) has(pet, re, m)
has(existsSync(join(root, 'lib/pet-cast.mjs')) ? 'x' : '', /x/, 'lib/pet-cast.mjs 存在')
const ctLib = read('lib/pet-crosstalk.mjs')
has(ctLib, /turn: beats\.indexOf\(b\)/, '相声 beats 带拍子号（轮流闸依据）')
const spLib = read('lib/pet-speech.mjs')
has(spLib, /const next = \(gate\)/, '队列支持轮流闸（不传 gate 行为不变）')
has(spLib, /x\.status !== 'dispatched' && x\.kind !== 'crosstalk'/, '上限挤压不丢相声拍（B37）')
const skinLib = read('lib/pet-skin.mjs')
has(skinLib, /文件头不是 8BPS/, '坏 PSD 包在导入就被拦（B15）')
has(skinLib, /charCodeAt\(0\) === 0xfeff/, 'manifest BOM 自剥（B13）')
has(skinLib, /auto-selected \(no builtin assets\)/, '全新用户导入即启用（B2）')
has(skinLib, /re-registered from dir/, 'registry 从目录自愈（B12）')
const studioLib = read('lib/pet-studio.mjs')
has(studioLib, /没有这个形象：/, '未知 skinId 拒绝（B4）')
const danHtml = read('tools/pet-page/danmaku.html')
has(danHtml, /&instance=' \+ encodeURIComponent\(petInst\)/, '全屏弹幕按实例取 dm（B10）')
has(danHtml, /petInst === 'partner'\) return/, '陪伴弹幕归主宠窗口（B25）')
const launchCmd = read('tools/pet-host/launch.cmd')
has(launchCmd, /DESKPET_HOME to your deskpet state dir/, 'launch.cmd 家目录缺失有指引（B21）')
const voiceLib = read('lib/pet-voice.mjs')
has(voiceLib, /randomBytes\(3\)/, '语音档案 id 不再毫秒碰撞（B30）')
const bh = read('tools/pet-host/build-host.ps1')
has(bh, /nuget\.org\/api\/v2\/package\/Microsoft\.Web\.WebView2/, '缺 DLL 自动从 NuGet 拉包（B1）')
has(bh, /WebView2Loader\.dll/, 'native loader 落位（B1）')

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail > 0 ? 1 : 0)
