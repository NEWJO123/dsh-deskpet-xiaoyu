/**
 * tools/pet-host-danmaku-forms-test.mjs —— 电影弹幕分层渲染（静态守门）
 * ============================================================================
 * 2026-11-04 主人要的电影弹幕：
 *   · form = scroll | top | bottom | pop（滚动 / 顶部固定 / 底部固定 / 随机弹出）
 *   · holdMs = 固定形态停留时长
 *   · dm:effect:{type:'shield|ocean|blood|climb|sand', intensity:0..1, durationMs}
 *
 * 这个测试是**静态**的（PetHost.cs 是 C#，danmaku.html 是网页），守的是：
 *   ① 页面把 form/holdMs 带进 dm:spawn JSON，把 meta.effect 单独发 dm:effect
 *   ② 非 HOST 的 CSS 兜底有 top/bottom/pop 三套 class + 动画
 *   ③ 宿主 DanmakuNativeItem 有 Form/HoldMs；spawn 解析 form/holdMs
 *   ④ 宿主有 scroll/top/bottom/pop 四种渲染分支；顶部/底部 ≥3 槽位、pop 随机网格
 *   ⑤ 宿主消费 dm:effect，五种特效齐全，粒子 ≤120，自动移除
 *   ⑥ 全程不许用 DropShadowEffect（会吃 CPU）
 *
 * 用法：node tools/pet-host-danmaku-forms-test.mjs
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const readIf = (p) => { try { return readFileSync(p, 'utf8') } catch { return '' } }

const cs = readIf(join(root, 'tools', 'pet-host', 'PetHost.cs'))
const dm = readIf(join(root, 'tools', 'pet-page', 'danmaku.html'))

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }
const is = (cond, m) => cond ? ok(m) : bad(m)

/** 取函数/代码块（从 name 起，到下一个空行前的右花括号为止；够静态断言用） */
function blockOf(src, startMarker, maxLen = 4000) {
  const i = src.indexOf(startMarker)
  if (i < 0) return ''
  return src.slice(i, i + maxLen)
}

console.log('电影弹幕分层渲染（form / holdMs / dm:effect）\n')

/* ── ① danmaku.html：spawn 接受 form/holdMs，HOST JSON 带字段 ── */
{
  const spawn = blockOf(dm, 'function spawn(startX, opt)', 5000)
  is(spawn.length > 500, 'danmaku.html：找到 spawn(startX, opt)')
  /* ⭐ 2026-11-07：spawn 现在先走 resolveDanmakuForm(opt)（它内部读 opt.form），
   *   因为要同时服从主人的全局出现方式。断言跟着改，但语义不变。 */
  is(/resolveDanmakuForm\(opt\)/.test(spawn), 'spawn 读出现方式（全局设置优先、opt.form 兜底）')
  is(/DM_FORMS\.indexOf\(explicit\) >= 0\) return explicit/.test(dm), 'resolveDanmakuForm 认得 scroll/top/bottom/pop')
  is(/normalizeHoldMs\(opt && opt\.holdMs, form, opt && opt\.density\)/.test(spawn), 'spawn 读取 opt.holdMs（并按 density 压短停留）')
  is(/form: form,/.test(spawn), 'HOST 的 dm:spawn JSON 带 form')
  is(/holdMs: holdMs,/.test(spawn), 'HOST 的 dm:spawn JSON 带 holdMs')
  is(/if \(form !== 'scroll'\) return spawnFixed\(/.test(spawn), '非滚动形态走 spawnFixed（不吃 9 条滚动轨道）')
}

/* ── ② danmaku.html：CSS 兜底 top/bottom/pop ── */
{
  is(/\.dm\.dm-top, \.dm\.dm-bottom, \.dm\.dm-pop/.test(dm), 'CSS 有 .dm-top/.dm-bottom/.dm-pop 兜底样式')
  is(/@keyframes dmFixed/.test(dm), 'CSS 有固定形态动画 dmFixed（淡入停留淡出）')
  is(/@keyframes dmPop/.test(dm), 'CSS 有弹出形态动画 dmPop（缩放+淡入淡出）')
  is(/function spawnFixed\(form, text, color, fs, holdMs, now, opt\)/.test(dm), '有 spawnFixed 实现')
  is(/const FIXED_SLOTS = 3/.test(dm), 'CSS 兜底：顶部/底部各 3 个槽位')
  is(/topSlotFree/.test(dm) && /bottomSlotFree/.test(dm) && /popCellFree/.test(dm),
    'CSS 兜底：top/bottom/pop 分别有槽位/网格占用表')
  is(/POP_COLS = 4/.test(dm) && /POP_ROWS = 3/.test(dm), 'CSS 兜底：pop 用 4×3 随机网格避免重叠')
}

/* ── ③ danmaku.html：companionDrainLoop 传 meta，效果单独通道 ── */
{
  const drain = blockOf(dm, 'function companionDrainLoop()', 3000)
  is(/const meta = it\.meta \|\| null/.test(drain), 'companionDrainLoop 取 meta')
  is(/form: meta && meta\.form/.test(drain), 'companionDrainLoop 把 meta.form 传进 spawn')
  is(/holdMs: meta && meta\.holdMs/.test(drain), 'companionDrainLoop 把 meta.holdMs 传进 spawn')
  is(/relayEffect\(meta\.effect, meta\)/.test(drain), 'companionDrainLoop 把 meta.effect 交给单独通道')
  is(/typeof raw === 'string' && meta/.test(dm) && /meta\.effectIntensity/.test(dm),
    '兼容电影模块的 meta.effect 字符串 + effectIntensity')
  is(/window\.chrome\.webview\.postMessage\('dm:effect:' \+ JSON\.stringify\(eff\)\)/.test(dm),
    "页面单独 postMessage('dm:effect:' + JSON)（不是每条弹幕都发）")
  is(/EFFECT_GAP_MS/.test(dm) && /effectLastKey/.test(dm), 'dm:effect 按 effect 变化/时间窗去重')
  is(/EFFECT_TYPES = \['shield', 'ocean', 'blood', 'climb', 'sand'\]/.test(dm),
    '页面认识 shield/ocean/blood/climb/sand 五种特效')
}

/* ── ④ PetHost.cs：DanmakuNativeItem 扩展 Form/HoldMs ── */
{
  const item = blockOf(cs, 'class DanmakuNativeItem', 800)
  is(/public string Form;/.test(item), 'PetHost：DanmakuNativeItem.Form')
  is(/public double HoldMs;/.test(item), 'PetHost：DanmakuNativeItem.HoldMs')
  const spawn = blockOf(cs, 'static void DanmakuNativeSpawn(', 1800)
  is(/string form, double holdMs/.test(spawn), 'DanmakuNativeSpawn 接收 form/holdMs')
  is(/Form = f,/.test(spawn) && /HoldMs = holdMs > 0/.test(spawn), 'DanmakuNativeSpawn 存下 Form/HoldMs')
  is(/f != "scroll" && f != "top" && f != "bottom" && f != "pop"/.test(spawn),
    'form 白名单：scroll/top/bottom/pop')
}

/* ── ⑤ PetHost.cs：四种渲染分支 + 槽位/网格 ── */
{
  /* 2026-11-15：B2 分支 + 轨道注释进来了 ⇒ drain 体变长，窗口 12000 → 16000，
     否则 fade.Completed（offset ~13.7k）被截在窗外误报"没接全"。 */
  const drain = blockOf(cs, 'static void DanmakuNativeDrain()', 16000)
  is(/form == "top" \|\| form == "bottom"/.test(drain), 'Drain：top/bottom 固定槽位分支')
  is(/form == "pop"/.test(drain), 'Drain：pop 随机位置分支')
  is(/form == "scroll"/.test(drain), 'Drain：scroll 保持原滚动逻辑分支')
  is(/const int DanmakuNativeFixedSlots = 4/.test(cs), '顶部/底部槽位常量 = 4（满屏扩容）')
  is(/DanmakuNativeTopFree/.test(cs) && /DanmakuNativeBottomFree/.test(cs),
    '顶部/底部各有一组独立槽位占用表')
  is(/const int DanmakuNativePopCols = 6/.test(cs) && /const int DanmakuNativePopRows = 4/.test(cs),
    'pop 6×4 随机网格（满屏扩容）')
  is(/DanmakuNativePopFree/.test(cs), 'pop 网格占用表（避免重叠）')
  is(/new ScaleTransform\(0\.55, 0\.55\)/.test(drain) && /DoubleAnimationUsingKeyFrames/.test(drain),
    'pop：缩放 + 淡入停留淡出动画')
  is(/fade\.Completed/.test(drain) && /DanmakuCanvas\.Children\.Remove\(item\)/.test(drain),
    '固定形态生命周期结束自动移除')
  is(!/new\s+DropShadowEffect/.test(cs), '没有使用 DropShadowEffect（低成本阴影）')
}

/* ── ⑥ PetHost.cs：dm:effect 消费 + 五种特效 + ≤120 粒子 + 自动移除 ── */
{
  is(/dm\.StartsWith\("dm:effect:", StringComparison\.Ordinal\)/.test(cs), '宿主消费 dm:effect 消息')
  is(/static void DanmakuNativeEffect\(string type, double intensity, double durationMs\)/.test(cs),
    '有 DanmakuNativeEffect 入口')
  const fx = blockOf(cs, 'static void DanmakuNativeEffect(', 9000)
  is(/t != "shield" && t != "ocean" && t != "blood" && t != "climb" && t != "sand"/.test(fx),
    '特效类型齐全：shield/ocean/blood/climb/sand')
  is(/Math\.Min\(120, Math\.Max\(4, \(int\)Math\.Round\(120 \* intensity\)\)\)/.test(fx),
    '粒子数量按 intensity 限制 ≤120')
  is(/DanmakuCanvas\.Children\.Add\(layer\)/.test(fx), '特效复用 DanmakuCanvas（点击穿透层）')
  is(/layer\.Children\.Clear\(\)/.test(fx) && /DanmakuCanvas\.Children\.Remove\(layer\)/.test(fx),
    '特效生命周期结束自动移除整层')
  is(/if \(DanmakuCanvas == null\) return;/.test(fx), '没有画布/没有特效时安静返回，不报错')
  is(/IsHitTestVisible = false/.test(fx), '特效层不接鼠标（点击穿透）')
}

/* ── ⑥b PetHost.cs：字体/描边/清晰度（2026-11-05） ── */
{
  const visual = blockOf(cs, 'static FrameworkElement BuildDanmakuTextVisual(', 5000)
  is(/Microsoft YaHei UI/.test(visual), '字体用稳定的 Microsoft YaHei UI（不再只写 Noto Sans SC）')
  is(/TextFormattingMode\.Display/.test(visual), '文字排版用 Display（小字号不糊）')
  is(/double\[,\] offsets/.test(visual) && /TranslateTransform\(offsets\[i, 0\], offsets\[i, 1\]\)/.test(visual),
    '四向廉价阴影（白字亮背景也有轮廓）')
  is(!/new\s+DropShadowEffect/.test(visual), '字体阴影不用 DropShadowEffect（不吃 CPU）')
}

/* ── ⑦ PetHost.cs：dm:spawn 解析 form/holdMs ── */
{
  const msg = blockOf(cs, 'dm.StartsWith("dm:spawn:", StringComparison.Ordinal)', 2600)
  is(/o\.ContainsKey\("form"\)/.test(msg), '宿主解析 dm:spawn 的 form')
  is(/o\.ContainsKey\("holdMs"\)/.test(msg), '宿主解析 dm:spawn 的 holdMs')
  is(/o\.ContainsKey\("density"\)/.test(msg), '宿主解析 dm:spawn 的 density（满屏档）')
  is(/o\.ContainsKey\("kind"\)/.test(msg), '宿主解析 dm:spawn 的 kind（按来源清屏）')
  is(/DanmakuNativeSpawn\(text, color, fs, dur, op, form, holdMs, lane, slot, density, kind\)/.test(msg),
    '解析出的 form/holdMs/density/lane/slot/kind 传给 DanmakuNativeSpawn')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail > 0) {
  console.log('有失败项 —— 电影弹幕分层渲染没接全。')
  process.exit(1)
}
console.log('✓ 电影弹幕：滚动/顶部/底部/弹出 + 特效通道都接好了')
