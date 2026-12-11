/**
 * tools/pet-mood-test.mjs —— 「看屏幕会被内容带动情绪」回归
 * ============================================================================
 * 主人 2026-11-07 第 7 条：看小说恐怖情节、听音乐激情处，
 * 「碎碎念气泡语音怎么说、弹幕怎么飘，情绪会不会被带动？」
 *
 * 守的是：
 *   ① 场景识别真的有「听音乐」（不再只有 game/movie/reading）
 *   ② 情绪状态机：恐怖文字 → scared、激情文字 → excited、安静 → calm
 *   ③ 情绪会衰减（余温，不会永远停在最高点）
 *   ④ 样式表真的影响气泡语速 / 语音音调 / 弹幕颜色字号形式
 *   ⑤ 接线：perceiver 把页面文字喂给它、状态文件推给页面、页面真的用
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createMood, MOOD_STYLE } from '../lib/pet-mood.mjs'
import { classifyScene } from '../lib/pet-companion.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(root, p), 'utf8')
let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const is = (c, m) => (c ? ok(m) : bad(m))

console.log('情绪余温\n')

/* ① 场景：音乐 */
const music = classifyScene({ title: '网易云音乐 - 周杰伦 - 夜曲', proc: 'cloudmusic.exe' })
is(music.kind === 'music', '听音乐被单独识别（不再落到"其他"）')
is(music.activity === '在听音乐', '音乐场景的"在干嘛"说人话')
const novel = classifyScene({ title: '恐怖小说 第12章 停尸房', proc: 'chrome.exe' })
is(novel.kind === 'reading', '小说还是 reading（优先级不被音乐/视频抢走）')
is(novel.genreHint === 'horror', '小说标题带恐怖线索时 genreHint=horror')

/* ② 情绪：恐怖 / 激情 / 安静 */
let t = 1000
const mood = createMood({ now: () => t, log: () => {} })
let s = mood.observe({ sceneKind: 'reading', title: '第12章 停尸房', text: '门后传来一阵尖叫，血从地板缝里渗出来' })
is(s.label === 'scared' && s.arousal >= 0.6, `恐怖文字 → scared（实际 ${s.label} / a=${s.arousal}）`)
is(MOOD_STYLE.scared.bubbleSpeed >= 65, '恐怖时气泡变慢（字一个一个冒）')
/* ⭐ 2026-11-10：语音参数从「绝对值」改成「偏移量」——
   主人原话「语速的调节要克制」。旧版 scared 是 -12%/-8Hz 的**绝对值**，
   页面直接拿它替换主人的设定 ⇒ 同一句话在两个声音之间跳（实测慢 2.2 倍、低 4.8 半音）。
   现在只给偏移，且**只允许 ≤0、最大 6%/3Hz**。 */
is(MOOD_STYLE.scared.rateOffset <= 0 && MOOD_STYLE.scared.rateOffset >= -6,
  `恐怖只做小幅减速（实际 ${MOOD_STYLE.scared.rateOffset}%，上限 -6%）`)
is(MOOD_STYLE.scared.pitchOffset <= 0 && MOOD_STYLE.scared.pitchOffset >= -3,
  `恐怖只做小幅降调（实际 ${MOOD_STYLE.scared.pitchOffset}Hz，上限 -3Hz）`)
is(MOOD_STYLE.calm.rateOffset === 0 && MOOD_STYLE.calm.pitchOffset === 0,
  '平静时**完全不动**主人的语音设定')
is(MOOD_STYLE.neutral.rateOffset === 0 && MOOD_STYLE.neutral.pitchOffset === 0,
  '中性时完全不动')
/* ⭐ 2026-11-10 第二轮：主人纠正「我默认语速跟音调是0没有调整过」——
   基准不是顶格，兴奋**必须**能加快，否则"只许往慢"让她永远表达不出兴奋。 */
is(MOOD_STYLE.excited.rateOffset > 0, '兴奋会加快（基准是 0，不是顶格）')
is(MOOD_STYLE.excited.pitchOffset > 0, '兴奋音调会抬高')
is(!('voiceRate' in MOOD_STYLE.scared) && !('voicePitch' in MOOD_STYLE.scared),
  '不再输出绝对值 voiceRate/voicePitch（那会覆盖主人设定）')

const mood2 = createMood({ now: () => t, log: () => {} })
let s2 = mood2.observe({ sceneKind: 'music', title: '摇滚 电音 鼓点 狂欢', text: '高潮 炸裂 全场爆发' })
is(s2.label === 'excited' && s2.arousal >= 0.6, `激情音乐 → excited（实际 ${s2.label} / a=${s2.arousal}）`)
is(MOOD_STYLE.excited.bubbleSpeed <= 40, '兴奋时气泡变快（短句连发）')
is(MOOD_STYLE.excited.dmEnergy >= 0.85, '兴奋时弹幕字号更大（dmEnergy 高）')

const mood3 = createMood({ now: () => t, log: () => {} })
let s3 = mood3.observe({ sceneKind: 'music', title: '轻音乐 钢琴 雨声 安静', text: '舒缓 放松' })
is(s3.label === 'calm', `舒缓音乐 → calm（实际 ${s3.label}）`)
is(MOOD_STYLE.calm.dmEnergy <= 0.3, '平静时弹幕收着（字号小、颜色淡）')

/* ③ 衰减 */
const before = mood.state().arousal
for (let i = 0; i < 8; i++) mood.tick()
is(mood.state().arousal < before, '没有新刺激时情绪会衰减（余温）')
is(['neutral', 'calm', 'nervous', 'sad', 'scared'].includes(mood.state().label), '衰减后仍是合法情绪标签')

/* ④ 接线 */
const idx = read('index.js')
is(/from '\.\/lib\/pet-mood\.mjs\?v=1'/.test(idx), 'index.js 真 import 情绪模块')
is(/mood = createMood\(\{ log \}\)/.test(idx), '插件启动时创建情绪状态机')
is(/mood: \(\(\) => \{ try \{ return mood \? mood\.state\(\) : null \}/.test(idx), '状态文件带 mood')
is(/mood\.tick\(\)/.test(idx), '每拍衰减真的被调度')
is(/deps\.mood\?\.observe/.test(read('lib/pet-perceive.mjs')), 'perceiver 把"看到的文字+模型情绪"喂给状态机')
is(/onScene: \(x\) => \{ try \{ mood\.observe\(x\)/.test(idx), '陪伴观察的场景也喂给状态机')
is(/PERSONA_SPEED_BASE/.test(idx) && /speech\?\.tempo/.test(idx), '人格 speech.tempo 真的被读来算气泡速度（不再是死字段）')
is(/scaleMoodStyleForPersona/.test(idx), '气泡速度按「人格基础 × 情绪系数」缩放')
is(!/PERSONA_VOICE_BASE/.test(idx), '后端**不再**算 TTS 的 rate（那是主人的设定，情绪偏移在页面叠加）')
is(/moodState: \(\) => \{ try \{ return mood\.state\(\)/.test(idx), '主动弹幕带上情绪（全屏弹幕页也能变色）')

const pet = read('tools/pet-page/pet.js')
is(/function applyMood\(m\)/.test(pet), '页面会接收 mood')
is(/const speed = Number\(opt\.speed\) \|\| \(curMoodStyle && Number\(curMoodStyle\.bubbleSpeed\)\)/.test(pet), '气泡逐字速度受情绪影响')
is(/function moodTuneOffset\(\)/.test(pet), '情绪给的是**偏移量**（moodTuneOffset），不是绝对值')
is(/function voiceOptOf\(tune\)/.test(pet) && /baseRate \+ dRate/.test(pet),
  '语音参数 = 主人基准 + 情绪偏移（不再替换）')
is(/MOOD_TUNE_MAX_RATE = 6/.test(pet) && /MOOD_TUNE_MAX_PITCH = 3/.test(pet),
  '偏移硬钳在 ±6% / ±3Hz（实测可感知阈值内，双向）')
is(/JUMP_MAX = 2/.test(pet) && /__petTuneMem/.test(pet), '相邻两句偏移差过大时平滑（不跳变）')
is(/curMoodStyle\.expression/.test(pet), '表情受情绪影响')
is(/curMoodStyle && curMoodStyle\.dmColor/.test(pet), '弹幕颜色受情绪影响')
is(/curMoodStyle\.dmForm/.test(pet), '弹幕出现形式受情绪影响')

/* ⑤ 共情层：主人身上的事 → 她的情绪（带对象） */
const m4 = createMood({ now: () => t, log: () => {} })
const rWin = m4.ownerEvent({ kind: 'game.win', confidence: 0.8, evidence: '他赢了' })
is(rWin.ok && rWin.about === 'owner', '共情：游戏胜利 → about=owner（这是"为他"）')
is(['excited', 'warm'].includes(m4.state().label), `共情：赢了她会高兴（实际 ${m4.state().label}）`)
const m5 = createMood({ now: () => t, log: () => {} })
const rOk = m5.ownerEvent({ kind: 'task.ok', confidence: 1 })
is(rOk.label === 'relieved' && m5.state().style.label === '松口气', '共情：任务做成 → 松口气')
is(MOOD_STYLE.relieved.bubbleSpeed > MOOD_STYLE.excited.bubbleSpeed, '松口气比兴奋慢下来（不是一直飙车）')
const m6 = createMood({ now: () => t, log: () => {} })
is(m6.ownerEvent({ kind: 'game.win', confidence: 0.2 }).ok === false, '共情：置信度不够 → 不反应（不编）')
const m7 = createMood({ now: () => t, log: () => {} })
m7.ownerEvent({ kind: 'return', confidence: 1 })
is(m7.state().label === 'relieved', '共情：他回来 → 松口气')

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail > 0 ? 1 : 0)
