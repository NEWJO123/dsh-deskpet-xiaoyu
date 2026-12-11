/**
 * tools/pet-speech-bubble-test.mjs —— 「只要出声，头上一定要有字」回归
 * ============================================================================
 * 2026-11-07 主人定规矩：
 *   「小鱼只要出声，她的头上一定要有气泡，显示她说什么的文字」
 *
 * 审计出的三条漏网：
 *   ① 重要信息播报（游戏/相声）只有语音，没气泡（只给搭档的相声词补过）
 *   ② 全屏弹幕模式：只有全屏字，头顶没字
 *   ③ speak() 被直接调用时没人保证气泡存在
 * 另外：导入形象头顶位置不同，气泡要跟着真实包围盒顶部走（--bubble-lift）。
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(root, p), 'utf8')
let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const is = (c, m) => (c ? ok(m) : bad(m))

console.log('出声必有气泡\n')

const pet = read('tools/pet-page/pet.js')
const pollAt = pet.indexOf('async function pollSpeechOnce(')
const poll = pet.slice(pollAt, pollAt + 4200)
is(/bubble\(String\(item\.text \|\| ''\), Math\.max\(2500, Math\.round\(totalAudioMs\) \+ 1200\)/.test(poll),
  'pollSpeechOnce：真正出声前把她的原话冒成气泡（所有实例，不再只给搭档）')
is(/totalAudioMs/.test(poll), '气泡时长按真实音频总长算（合成慢也不会声音还在放、头上没字）')
is(!/petInstance === 'partner' && item\.meta && item\.meta\.crosstalk\) \{\s*try \{ bubble/.test(poll),
  '旧的"只给搭档相声补气泡"逻辑已替换')
is(!/if \(danmakuMode !== 'full'\) \{\s*try \{\s*emitDanmaku/.test(poll) || /bubble\(String\(item\.text/.test(poll),
  '全屏弹幕模式下气泡照常显示（气泡和弹幕是两层）')

const speakAt = pet.indexOf('async function speak(')
const speakFn = pet.slice(speakAt, speakAt + 900)
is(/const noTyping = typeof bubbleTyping === 'undefined' \|\| !bubbleTyping/.test(speakFn),
  'speak() 兜底：没有气泡在显示就先冒一句再出声（离线单测也安全）')
is(/bubble\(t, Math\.max\(2200/.test(speakFn), 'speak() 的气泡兜底真的调了 bubble')
is(!/speak\('主人，小鱼出声啦'\)/.test(pet), '语音开关的提示音和气泡是同一句（不再各说各的）')

is(/--bubble-lift/.test(pet), '气泡位置读 --bubble-lift（跟真实头顶走）')
is(/bubbleEl\.style\.setProperty\('--bubble-lift'/.test(pet), '页面把包围盒顶部换算成 --bubble-lift')
const css = read('tools/pet-page/pet.css')
is(/bottom: calc\(100% - var\(--bubble-lift, 0px\)\)/.test(css), 'CSS 用 --bubble-lift 定位气泡')
is(/data-mood="scared"/.test(css), '气泡有情绪外观（恐怖=暗红）')
const html = read('tools/pet-page/index.html')
is(/pet\.js\?v=(\d+)/.test(html) && Number(RegExp.$1) >= 30, 'pet.js 版本号已升（>=30）')

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail > 0 ? 1 : 0)
