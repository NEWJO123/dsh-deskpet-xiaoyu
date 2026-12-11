/**
 * tools/pet-voice-3part-reverse.mjs —— 三段播报的反证
 * 把新加的断言逐条**故意弄坏**，确认测试会变红。
 */
import { readFileSync, writeFileSync, copyFileSync, unlinkSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const PET = join(root, 'tools/pet-page/pet.js')
const SAY = join(root, 'lib/live-say.mjs')
const TTS = join(root, 'lib/pet-tts.mjs')
const IDX = join(root, 'index.js')
const BRAIN = join(root, 'lib/pet-brain.mjs')

function run() {
  try {
    const out = execFileSync(process.execPath, [join(root, 'tools/pet-voice-3part-test.mjs')], { encoding: 'utf8' })
    return { code: 0, out }
  } catch (e) { return { code: e.status ?? 1, out: String(e.stdout || '') } }
}
const reds = (out) => out.split('\n').filter((l) => l.includes('❌')).map((l) => l.trim())
let revSeq = 0

function rev(label, file, from, to) {
  /* ⚠️ 备份名必须**按文件区分**（用文件名当后缀）。
     原来所有文件都用 `<file>.rv` 是没问题的（本来就是 file + .rv），
     但同一文件连续反证时，上一次的备份会被下一次覆盖 ——
     更糟的是：如果某次异常退出，恢复用的可能就是"已经改坏的那份"。
     ⇒ 加个递增序号，每轮独立，绝对不串。 */
  const bak = file + '.rv' + (++revSeq)
  copyFileSync(file, bak)
  try {
    /* ⚠️ 换行符必须先统一。`pet-brain.mjs` 是 **CRLF**，
       而我在脚本里写的 `from` 是 LF ⇒ `includes` 恒 false
       ⇒ 反证"跳过"，看着像"这条不用验"（其实啥也没验）。
       ⇒ 统一成 LF 再比，写回时按原来的换行还原。 */
    const raw = readFileSync(file, 'utf8')
    const hadCRLF = raw.includes('\r\n')
    const src = hadCRLF ? raw.replace(/\r\n/g, '\n') : raw
    if (!src.includes(from)) { console.log(`\n⚠️  「${label}」找不到片段，跳过`); return }
    const after = src.replace(from, to)
    if (after === src) { console.log(`\n⚠️  「${label}」替换没生效`); return }
    writeFileSync(file, hadCRLF ? after.replace(/\n/g, '\r\n') : after, 'utf8')
    /* 🔴🔴 2026-10-27 踩的坑：`writeFileSync` 之后**立刻**读回来核对 ——
       这一步不是多余的。实测（⑬ 那条反证）：
         · 单独跑这条反证 ⇒ 测试红 6 条（替换真的生效了）
         · 串在别的反证后面跑 ⇒ 测试全绿（替换"看着生效、其实没进去"）
       原因没有完全定位（可能是 Windows 文件缓冲 / 杀毒软件盯着这个目录），
       但**读回核对**能立刻暴露它 —— 核对不上就明说"这条作废"，
       而不是糊里糊涂当"测试没抓到"。 */
    const written = readFileSync(file, 'utf8')
    const writtenNorm = hadCRLF ? written.replace(/\r\n/g, '\n') : written
    if (writtenNorm === src) {
      console.log(`\n⚠️  「${label}」写完读回来还是原文 ⇒ 这条反证作废（不是测试的问题）`)
      return
    }
    const r = run()
    const red = reds(r.out)
    console.log(`\n── ${label}`)
    if (!red.length) console.log('   🔴 一条都没红 ⇒ 假断言')
    else for (const l of red) console.log('   ' + l)
  } finally {
    copyFileSync(bak, file)
    try { unlinkSync(bak) } catch { }
  }
}

console.log('三段播报 —— 反证')
{
  const r = run()
  const red = reds(r.out)
  console.log(`\n基线：${red.length ? '有红（先修）' : '全绿'}`)
  if (red.length) process.exit(1)
}

rev('① 方言被拒（退回默认音色）', TTS,
  'if (!KNOWN_VOICE_SET.has(canon)) return DEFAULT_VOICE',
  'if (/^zh-CN-[A-Za-z]+Neural$/.test(canon) === false) return DEFAULT_VOICE')

rev('② 随机池不再排除小鱼/系统音', PET,
  'const pool = DM_VOICES.filter((v) => v !== voiceName && v !== SYSTEM_VOICE)',
  'const pool = DM_VOICES.slice()')

rev('③ 第①段改念评论正文（不是"某某说"）', PET,
  'await playOneSegment(`${nick}说`, { voice: SYSTEM_VOICE })',
  'await playOneSegment(content, { voice: SYSTEM_VOICE })')

rev('④ 第②段不用随机音（还用系统音）', PET,
  'await playOneSegment(content, rv)',
  'await playOneSegment(content, { voice: SYSTEM_VOICE })')

rev('⑤ 她抢在播报前开口（不等评论读完）', PET,
  `  if (spk3Busy) {
    setTimeout(pumpLiveSpeaker, 400)
    return
  }`,
  '  // 故意不等')

rev('⑥ 昵称带称呼时重复补（张哥哥哥哥）', SAY,
  'const needTitle = !new RegExp(`[${titleCharSet(title)}]$`).test(nick)',
  'const needTitle = true')

rev('⑦ 最高档礼物也走 20% 骰子', SAY,
  'const wantStory = top ? true : (Math.random() < STORY_RATE)',
  'const wantStory = Math.random() < STORY_RATE')

rev('⑧ 带音调也进接口层缓存（不同音调撞车）', IDX,
  'const hit = hasTune ? null : ttsCache.get(spoken, voice)',
  'const hit = ttsCache.get(spoken, voice)')

rev('⑨ 页面池跟 lib 不一致（少了东北话）', PET,
  "  'zh-CN-liaoning-XiaobeiNeural',",
  '')

rev('⑩ 两段之间没有停顿（声音粘一起）', PET,
  'await new Promise((r) => setTimeout(r, 150))',
  'await new Promise((r) => setTimeout(r, 0))')

/* ══════════════════════════════════════════════════════════════════════
   2026-10-27 三条实测反馈 —— 反证
   ══════════════════════════════════════════════════════════════════════ */
rev('⑪ 弹幕少了"说"字（退回"你：讲个故事"）', SAY,
  'return nick ? `${nick}说：${body}` : body',
  'return nick ? `${nick}：${body}` : body')

rev('⑫ 拆播报时不去"说"（会念成"你说说"）', PET,
  "  if (nick.length > 1 && nick.endsWith('说')) nick = nick.slice(0, -1)",
  '  // 故意不去')

rev('⑬ 「讲个故事」不再是指令（又丢给模型）', BRAIN,
  `  if (/(讲|说|来|编|念).{0,3}(个|段|一个)?故事/.test(t) || /^故事$/.test(t)) {
    return { say: '', anim: 'happy', intent: 'story', story: true }
  }`,
  '  // 故意删掉')

rev('⑭ 直播间不再显示思考中', PET,
  `        startThinking(20000)`,
  '        // 故意不显示')

console.log('\n反证跑完（每次都已恢复原文件）')
