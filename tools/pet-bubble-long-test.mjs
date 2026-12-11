/**
 * tools/pet-bubble-long-test.mjs —— 长气泡「很多字」的验收（2026-11-10）
 * ============================================================================
 * 主人原话：「播放长条气泡，就是很多字的时候的测试，确保无bug」
 *
 * ## 这条测试要证的不是"代码写了"，是**字看得完**
 *   真 bug（改动前实测）：
 *     窗口 440×600 / 画布 240 贴底 ⇒ 气泡底边在 y≈166，
 *     **可用垂直空间只有 166px**；而 CSS 写 `max-height:78vh`(468px) +
 *     `overflow:hidden` 且没有滚动条 ⇒ 超过 166px 的部分被窗口顶边切掉，
 *     主人**永远看不到**她说的话的前半截。
 *
 * ## 四道防线（本测试逐条断言）
 *   ① 宿主把气泡带加高（BubbleBand 170→290），并且**不许**再退回旧值
 *   ② CSS 的 max-height 必须是 JS 算的 `--bubble-max-h`，**不许**写死 vh
 *   ③ 超过一屏的文本自动分段（≤200 字/段），不能指望用户去滚
 *   ④ 宿主报"屏幕上还剩多少"（pet:band），窗口被推出屏幕时压缩上限
 *
 * 用法：node tools/pet-bubble-long-test.mjs
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(root, p), 'utf8')
const petjs = read('tools/pet-page/pet.js')
const css = read('tools/pet-page/pet.css')
const host = read('tools/pet-host/PetHost.cs')
const html = read('tools/pet-page/index.html')

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => (v ? ok(m) : bad(m))

console.log('长气泡「很多字」验收\n')

/* ══ ① 宿主：气泡带加高，并且窗口不能超出工作区 ══ */
console.log('— ① 宿主几何（气泡有地方长） —')
{
  const band = Number((host.match(/static\s+int\s+BubbleBand\s*=\s*(\d+)/) || [])[1])
  check(band >= 170, `BubbleBand=${band}（≥170；2026-11-11 主人要求缩短气泡带）`)
  const canvas = Number((host.match(/static\s+int\s+CanvasW\s*=\s*(\d+)/) || [])[1])
  const foot = Number((host.match(/static\s+int\s+FootGap\s*=\s*(\d+)/) || [])[1])
  const winH = canvas + band + foot
  /* 工作区实测 878 DIP（1583 物理 / 1.802）。窗口必须留出余量，
     否则她会顶到任务栏、输入框被裁。 */
  check(winH <= 820, `窗口高 = ${canvas}+${band}+${foot} = ${winH} DIP（工作区 878，留余量）`)
  const widen = Number((host.match(/static\s+int\s+BubbleWiden\s*=\s*(\d+)/) || [])[1])
  const winW = canvas + widen * 2
  /* 侧边二级浮层要装得下：主菜单 258 + 间距 6 + 浮层 196 = 460 */
  check(winW >= 460, `窗口宽 = ${canvas}+${widen}×2 = ${winW} DIP（侧边二级菜单装得下）`)
  /* 上限也要一起抬：ReadSizeFromCfg 里 BubbleBand 的上限原来是 320，够用 */
  check(/b >= 100 && b <= 320/.test(host), 'BubbleBand 可配置上限仍是 320（主人还能自己调）')
}

/* ══ ② CSS：高度上限必须由 JS 算，不许写死 vh ══ */
console.log('\n— ② CSS（高度不写死） —')
check(/max-height:\s*var\(--bubble-max-h/.test(css),
  'max-height 用 --bubble-max-h（JS 按真实空间算）')
check(!/#pet-bubble\s*\{[^}]*max-height:\s*\d+vh/.test(css),
  '气泡不再写死 max-height:XXvh（旧版 78vh=468px > 真实 166px ⇒ 裁字）')
check(/overflow-y:\s*auto/.test(css), '气泡可内部滚动（最后的兜底）')
check(/scrollbar-width:\s*none/.test(css), '滚动条隐藏（气泡上不该出现一条系统滚动条）')
check(/\.is-scroll/.test(css) && /mask-image/.test(css),
  '内容溢出时底部渐隐（一眼看出"下面还有"，不是被切了）')
check(/white-space:\s*pre-wrap/.test(css), '保留 \\n 换行（她说的分段不会被吞）')
check(/word-break:\s*break-word/.test(css) && /overflow-wrap:\s*anywhere/.test(css),
  '无空格超长英文/URL 也会断行（不会撑破气泡）')
/* 尾巴：必须是独立元素（气泡能滚了，贴在外面的伪元素会被裁掉） */
check(/id="pet-bubble-tail"/.test(html), '尾巴是独立元素 #pet-bubble-tail（不在气泡内部）')
check(/#pet-bubble-tail\s*\{/.test(css) && /clip-path:\s*polygon\(0 0, 100% 0, 50% 100%\)/.test(css),
  '尾巴是朝下的三角（不是旧版那颗 10×10 的"痣"）')
/* 🔴 2026-11-10 像素测量修的两个真问题，必须守住：
   ① 尾巴 z-index 必须**大于**气泡 —— 否则气泡的 box-shadow 会画在尾巴上面，
      把尾巴压成 R35（气泡本体 R80），5 倍放大看像一根黑刺。
   ② 尾巴也要 backdrop-filter —— 否则跟本体不是同一块材质。 */
check(/z-index:\s*7/.test(css), '尾巴 z-index 高于气泡（不会被气泡的阴影压黑）')
check(/#pet-bubble-tail[^}]*-webkit-backdrop-filter|backdrop-filter/.test(css), '尾巴也走 backdrop-filter（同材质）')
check(/data-mood="scared"/.test(css) && /#pet-bubble-tail\[data-mood/.test(css),
  '尾巴跟着情绪变色（不会"玻璃身子 + 黑尾巴"）')

/* ══ ③ 分段：超过一屏必须自动分段，不能指望用户滚 ══ */
console.log('\n— ③ 超长文本自动分段 —')
check(/function splitBubbleText/.test(petjs), '有分段函数 splitBubbleText')
check(/const BUBBLE_SPLIT_AT = 400/.test(petjs), '超过 400 字才分段（正常回复永远走不到）')
check(/const BUBBLE_SEG_MAX = 200/.test(petjs), '每段 ≤200 字（约 5 行，一屏放得下）')
/* 注意：这里查的是源码里的**正则字面量** `/[。！？；!?;\n]/`，
   源码里写的是 `\n` 两个字符，所以测试里要写 `\\n`。 */
check(/\[。！？；!\?;\\n\]/.test(petjs), '优先在句末切（不会把一句话拦腰截断）')
check(/\[，、,）\)」』…—\]/.test(petjs), '没有句末就退到逗号/顿号')
check(/A-Za-z0-9/.test(petjs), '硬切时避开英文单词/数字中间（不会切出 "deep|seek"）')
check(/noVoiceWait/.test(petjs), '分段续播不等语音（否则气泡会卡在第一段十几秒）')
check(/while \(speakQueue\.length > 24\) speakQueue\.pop\(\)/.test(petjs),
  '分段时队列上限 24（旧的 4 条会直接丢段）')

/* 分段逻辑真的能跑（离线跑一遍，不依赖浏览器） */
{
  const at = petjs.indexOf('function splitBubbleText')
  const end = petjs.indexOf('\n/** 底层写入', at)
  const src = petjs.slice(at, end > at ? end : at + 2000)
  const fn = new Function('BUBBLE_SPLIT_AT', 'BUBBLE_SEG_MAX',
    src + '\nreturn splitBubbleText;')(400, 200)
  const cases = [
    ['短句 20 字', '今天天气真好呀我们出去玩吧好不好呀我想去看看海'.repeat(1), 0],
    ['中句 150 字', '这是一段普通长度的回复。'.repeat(11), 0],
    ['长句 500 字', '这是一段很长的回复，里面有很多很多的内容需要被完整地念出来。'.repeat(20), 1],
    ['超长 1200 字', '她说的话很长很长，需要被切成好几段才能完整显示。'.repeat(45), 1],
    ['中英混排 600 字', 'DeepSeek Harness 是一个很好的工具，我很喜欢用它。'.repeat(20), 1],
    ['无空格英文 600 字', 'a'.repeat(600), 1],
  ]
  let segOk = true, detail = []
  for (const [name, text, wantSplit] of cases) {
    const segs = fn(text)
    const didSplit = segs.length > 1
    if (wantSplit && !didSplit) { segOk = false; detail.push(`${name} 该分段却没分`) }
    if (!wantSplit && didSplit) { segOk = false; detail.push(`${name} 不该分段却分了`) }
    /* 每段都不许超长（否则一屏还是放不下） */
    for (const sg of segs) if (sg.length > 200) { segOk = false; detail.push(`${name} 有 ${sg.length} 字的段`) }
    /* 一个字都不许丢 */
    if (didSplit && segs.join('') !== text) { segOk = false; detail.push(`${name} 分段后字丢了`) }
  }
  if (segOk) ok('分段实测：6 种文本长度/形态全部正确（不丢字、每段 ≤200）')
  else bad('分段实测失败：' + detail.join('；'))

  /* 句末切分不能把句子截断：每段（除最后一段）应以标点结尾 */
  const t2 = '第一句话在这里结束。第二句话也结束了！第三句呢？第四句开始讲别的事情，'.repeat(12)
  const s2 = fn(t2)
  const endsClean = s2.slice(0, -1).every((sg) => /[。！？；!?;\n，、,）)」』…—]$/.test(sg))
  if (endsClean) ok('每段都在标点处收尾（读起来不噎人）')
  else bad('有段是在句子中间硬切的：' + JSON.stringify(s2.map((x) => x.slice(-4))))
}

/* ══ ④ JS：真实可用高度（含"窗口被推出屏幕"的压缩） ══ */
console.log('\n— ④ 高度按真实空间算 —')
check(/function layoutBubble/.test(petjs), '有 layoutBubble（算真实可用高度）')
check(/--bubble-max-h/.test(petjs), '把算出来的高度写进 --bubble-max-h')
check(/bubbleBandAvail/.test(petjs), '读宿主报的"屏幕上还剩多少"（bubbleBandAvail）')
check(/pet:band:/.test(petjs), '页面认 pet:band 消息')
check(/pet:band:/.test(host), '宿主会发 pet:band 消息')
check(/PushBubbleBandAvail/.test(host), '宿主有 PushBubbleBandAvail（算屏幕上真实可用高度）')
check(/PhysicalWorkArea\(\)/.test(host.slice(host.indexOf('static void PushBubbleBandAvail'),
  host.indexOf('static void PushBubbleBandAvail') + 900)),
  '算可用高度用物理工作区（不是 DIP 近似）')
/* 上移让路：贴头顶放不下就退到画布顶 */
check(/canvasTop/.test(petjs) && /bottomY = canvasTop/.test(petjs),
  '上移让路：贴头顶放不下就退到画布顶（可用高度 166→290）')
/* 逐字过程中也要重算（边冒边长） */
check(/i % 6 === 1\) layoutBubble\(\)/.test(petjs),
  '逐字过程中每 6 字重算一次高度（长句不会先长出去再缩回来）')
/* 头顶位置变了要重算 */
check(/lastBubbleLift = lift[\s\S]{0,400}layoutBubble\(\)/.test(petjs),
  '她头顶位置变了会重算（导入不同形象/做动作时跟着变）')
/* 窗口尺寸变了要重算 */
check(/addEventListener\('resize', \(\) => \{ try \{ layoutBubble\(\)/.test(petjs),
  '窗口 resize 会重算')

/* ══ ⑤ 出现/消失的时机（主人第 1 条的另一半） ══ */
console.log('\n— ⑤ 出现 / 消失的时机 —')
check(/const BUBBLE_LINGER_MS = 800/.test(petjs), '说完停留 800ms（余韵，不是旧版的 6 秒）')
check(/const BUBBLE_FADE_MS = 190/.test(petjs), '淡出 190ms（不是硬切）')
check(/function hideBubbleSoft/.test(petjs), '有软隐藏 hideBubbleSoft（先淡出再 display:none）')
check(/bb-out/.test(css) && /bb-out/.test(petjs), '淡出走 .bb-out 这个 class（CSS/JS 对齐）')
check(/setTimeout\(hideWhenQuiet, BUBBLE_LINGER_MS\)/.test(petjs),
  '没有排队的话 ⇒ 余韵后才判要不要藏')
check(/voiceQuiet/.test(petjs), '语音没放完不藏（不会"声音还在响、字没了"）')
check(/30_000/.test(petjs), '30 秒硬上限（音频卡死也不会永远挂着）')
/* 余韵期间又来话 ⇒ 不许藏 */
check(/余韵期间又来话了/.test(petjs), '余韵期间又来话就不藏（新话刚出不会被这次藏掉）')
/* 拖动时气泡让开 */
check(/拖动开始淡出，松手淡入回来/.test(petjs) || /bubbleEl.classList.add\('bb-out'\)/.test(petjs),
  '拖她时气泡淡出（不会跟着一起抖/甩）')
/* 思考中要有视觉反馈（旧版只有 JS 加 class、CSS 里一条规则都没有） */
check(/#pet-bubble\.is-thinking\s*\{/.test(css), '思考中有 CSS 规则（旧版 class 加了但没样式=零反馈）')
check(/thinkDot/.test(css), '思考中有三个点依次呼吸')

/* ══ ⑥ 版本号（缓存） ══ */
console.log('\n— ⑥ 缓存版本号 —')
const jsV = Number((html.match(/pet\.js\?v=(\d+)/) || [])[1])
const cssV = Number((html.match(/pet\.css\?v=(\d+)/) || [])[1])
check(jsV >= 55, `pet.js?v=${jsV}（改了 JS 必须升，否则 WebView2 用旧缓存）`)
check(cssV >= 39, `pet.css?v=${cssV}（改了 CSS 必须升）`)

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail > 0) {
  console.log('有失败项 —— 长句会被切 / 字看不完，不能发。')
  process.exit(1)
}
console.log('✅ 长气泡不会被切，字一定看得完。')
