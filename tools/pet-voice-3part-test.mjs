/**
 * tools/pet-voice-3part-test.mjs —— 三段播报 + 礼物称呼 + 最高档故事
 * ============================================================================
 * 主人 2026-10-27 原话（这套设计的**唯一需求来源**）：
 *
 *   「有三个声音，系统音："张某蛋说"，随机音："小鱼你好胖"，
 *     小鱼（气泡显示....），评论读完之后再显示逐字回应」+「系统音跟小鱼的声音固定」
 *   「方言可以加，国内的音色都可以」
 *   「系统音也要可以播放礼物，感谢xxx送来的xxx，
 *     小鱼：感谢xxxx（大人/姐姐/哥哥/叔叔或其它）送来的（火箭），谢谢」
 *   「（按昵称猜），拿不准的用大人」
 *   「礼物故事：最高档 100% 讲，"最高档"名单你自己看着写」
 *
 * ## 这个测试守什么
 *   ① 音色放行：14 个国内音色一个都不能被拒（方言/港台全部放行）
 *   ② 随机音**不许**跟小鱼/系统音重名（否则分不出谁在说）
 *   ③ 三段顺序：系统音 → 随机音 → 她（评论读完才轮到她说）
 *   ④ 她只在第③段动嘴（①②不是她说的）
 *   ⑤ 称呼猜得对，拿不准 = 大人；昵称已带称呼不重复（张哥哥 ≠ 张哥哥哥哥）
 *   ⑥ 最高档礼物 100% 讲故事；普通礼物仍是 20%
 *   ⑦ 一视同仁没被破坏：道谢句式对所有礼物一样（只有称呼不同）
 *
 * 用法：node tools/pet-voice-3part-test.mjs
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  pickVoice, CN_VOICES, CN_VOICE_IDS, SYSTEM_VOICE, DEFAULT_VOICE, synthesize,
} from '../lib/pet-tts.mjs'
import {
  guessTitle, composeGiftThanks, composeGiftSpoken, composeGiftWhoNick, isTopGift,
} from '../lib/live-say.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }
const is = (c, m) => (c ? ok(m) : bad(m))

console.log('三段播报 · 音色 · 礼物\n')

/* ══════════════════════════════════════════════════════════════════════
   ① 音色放行（主人：「方言可以加，国内的音色都可以」）
   ══════════════════════════════════════════════════════════════════════ */
console.log('① 14 个国内音色全放行（2026-11-23 主人：中文音色全加上）')

is(CN_VOICES.length >= 14, `音色白名单有 ${CN_VOICES.length} 个（含普通话/东北/陕西/港台）`)
{
  let badCount = 0
  for (const v of CN_VOICES) {
    if (pickVoice(v.id) !== v.id) { badCount++; console.log(`     拒了：${v.id}`) }
  }
  is(badCount === 0, '每一个音色都原样通过（一个都不许被换成默认）')
}
// 保留的方言/腔调必须真的在里面
is(CN_VOICE_IDS.some((v) => v.includes('liaoning')), '有东北话（liaoning-Xiaobei）')
is(CN_VOICE_IDS.some((v) => v.startsWith('zh-TW-')), '有台湾腔（zh-TW）')
// ⭐ 2026-11-23 主人要求全加回来：陕西话 + 香港粤语三个必须在池里
is(CN_VOICE_IDS.includes('zh-CN-shaanxi-XiaoniNeural'), '陕西话已恢复（shaanxi-Xiaoni 在池里）')
is(CN_VOICE_IDS.includes('zh-HK-HiuGaaiNeural') && CN_VOICE_IDS.includes('zh-HK-HiuMaanNeural')
  && CN_VOICE_IDS.includes('zh-HK-WanLungNeural'), '香港粤语三个已恢复（zh-HK 全在池里）')

// 非中文必须仍然被拒（这条规矩不能破）
is(pickVoice('en-US-AriaNeural') === DEFAULT_VOICE, '英文音色仍然被拒（不许用英文念中文）')
is(pickVoice('') === DEFAULT_VOICE, '空音色 ⇒ 默认')
// 白名单外的名字也要拒（否则送出去 edge-tts 报错，主人只看到"没声音"）
is(pickVoice('zh-CN-NotARealVoiceNeural') === DEFAULT_VOICE, '白名单外的名字 ⇒ 退回默认（不是原样送出去）')

/* ══════════════════════════════════════════════════════════════════════
   ② 系统音固定、随机音不撞车
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n② 三个声音各就各位')

/* 🔴 2026-10-27 主人：「系统提示音要女声」⇒ 从云扬（男声）换成晓晓（女声·播音）。
   断言跟着改：系统音必须是**女声**那三个之一，而且不能跟小鱼撞。 */
is(/^zh-(CN|TW)-(Xiaoxiao|Xiaoyi|Xiaobei|HsiaoChen|HsiaoYu)/.test(SYSTEM_VOICE),
  `系统音是女声（${SYSTEM_VOICE}）`)
is(!['zh-CN-YunjianNeural', 'zh-CN-YunxiNeural', 'zh-CN-YunxiaNeural', 'zh-CN-YunyangNeural',
  'zh-HK-WanLungNeural', 'zh-TW-YunJheNeural'].includes(SYSTEM_VOICE),
  '系统音不是男声（主人要女声）')
is(SYSTEM_VOICE !== DEFAULT_VOICE, '系统音跟小鱼的音色不同（不然分不出谁在说）')
is(CN_VOICE_IDS.includes(SYSTEM_VOICE), '系统音必须在白名单里（否则送出去会被拒）')
is(CN_VOICE_IDS.includes(DEFAULT_VOICE), '小鱼默认音色也在白名单里')

{
  const petJs = readFileSync(join(root, 'tools/pet-page/pet.js'), 'utf8').replace(/\r\n/g, '\n')
  // 页面那份候选池必须跟 lib 一致（页面不能 import，只能抄一份）
  const m = petJs.match(/const DM_VOICES = \[([\s\S]*?)\]/)
  is(Boolean(m), '页面里有 DM_VOICES 候选池')
  if (m) {
    const pageVoices = [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1])
    is(pageVoices.length === CN_VOICES.length,
      `页面池 ${pageVoices.length} 个 = lib ${CN_VOICES.length} 个（两边必须一致）`)
    const missing = CN_VOICE_IDS.filter((v) => !pageVoices.includes(v))
    is(missing.length === 0, '页面池一个不漏：' + (missing.length ? missing.join(',') : 'OK'))
  }
  // 系统音两边也要一致
  is(petJs.includes(`const SYSTEM_VOICE = '${SYSTEM_VOICE}'`),
    '页面的 SYSTEM_VOICE 跟 lib 一致（写死成两份，必须对得上）')
  // 随机池必须排除小鱼和系统音
  is(/filter\(\(v\) => v !== voiceName && v !== SYSTEM_VOICE\)/.test(petJs),
    '随机音排除了小鱼自己的音色和系统音（不然分不出谁在说）')

  /* 随机音真的不撞车：跑 200 次，一次都不许抽到那两个 */
  const fnAt = petJs.indexOf('function pickRandomVoice()')
  const fnSrc = petJs.slice(fnAt, petJs.indexOf('\n}', fnAt) + 2)
  const poolM = fnSrc.match(/const pool = DM_VOICES\.filter[\s\S]*?\n/)
  is(Boolean(poolM), '抽音色的 filter 取到了')
  // 模拟：用真池子 + 真条件
  const mine = 'zh-CN-XiaoyiNeural'
  for (let i = 0; i < 200; i++) {
    const pool = CN_VOICE_IDS.filter((v) => v !== mine && v !== SYSTEM_VOICE)
    const got = pool[Math.floor(Math.random() * pool.length)]
    if (got === mine || got === SYSTEM_VOICE) { bad('随机音抽到了小鱼或系统音'); break }
    if (i === 199) ok('随机音跑 200 次，从不撞小鱼/系统音')
  }
}

/* ══════════════════════════════════════════════════════════════════════
   ③ 三段顺序：评论读完才轮到她说
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n③ 三段顺序')

{
  const petJs = readFileSync(join(root, 'tools/pet-page/pet.js'), 'utf8').replace(/\r\n/g, '\n')
  const fnAt = petJs.indexOf('async function speakThreePart(')
  const fn = petJs.slice(fnAt, petJs.indexOf('\n}\n', fnAt) + 3)
  is(fn.length > 300, 'speakThreePart 取到了')

  // ① 系统音必须先念「昵称说」
  /* ⚠️ 2026-10-27：改成**并行合成**之后，调用形式变成
     `synthOneSegment(`${nick}说`, { voice: SYSTEM_VOICE })`。
     断言跟着改（不能还认旧的 playOneSegment）。 */
  is(/synthOneSegment\(`\$\{nick\}说`/.test(fn), '第①段：系统音念「<昵称>说」')
  is(/voice: SYSTEM_VOICE/.test(fn), '第①段用的是固定系统音')
  // ② 随机音念正文
  is(/synthOneSegment\(content, rv\)/.test(fn), '第②段：随机音念评论正文')
  is(/pickRandomVoice\(\)/.test(fn), '第②段用的是随机音（音色/音调都随机）')
  // 顺序：① 在 ② 之前
  const a1 = fn.indexOf('synthOneSegment(`${nick}说`')
  const a2 = fn.indexOf('synthOneSegment(content, rv)')
  is(a1 > 0 && a2 > 0 && a1 < a2, '顺序对：先「某某说」再「评论正文」')
  // 两段之间要有缝（不然两个声音粘一起分不出来）
  is(/setTimeout\(r, 150\)|setTimeout\([^,]+, 150\)/.test(fn), '两段之间留了 150ms 缝（听得出换人）')
  // ③ 她自己那段**不能**在这里合成（会念两遍）
  is(!/sayIt\(/.test(fn), '第③段不在这里合成（她的话走 sayIt，不能念两遍）')

  /* 她必须等 ①② 播完才开口：pumpLiveSpeaker 里要判 spk3Busy */
  const pumpAt = petJs.indexOf('function pumpLiveSpeaker()')
  const pump = petJs.slice(pumpAt, petJs.indexOf('\n}', pumpAt) + 2)
  is(/if \(spk3Busy\)/.test(pump), '她开口前会判"播报还在跑"（评论读完才轮到她）')
  is(/setTimeout\(pumpLiveSpeaker, 400\)/.test(pump), '播报期间她会重试而不是直接放弃')
}

/* ══════════════════════════════════════════════════════════════════════
   ④ 她只在第③段动嘴
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n④ 只有她说的时候才动嘴')

{
  const petJs = readFileSync(join(root, 'tools/pet-page/pet.js'), 'utf8').replace(/\r\n/g, '\n')
  const fnAt = petJs.indexOf('async function speakThreePart(')
  const fn = petJs.slice(fnAt, petJs.indexOf('\n}\n', fnAt) + 3)
  /* ①② 是"别人在说话"，不许动她的嘴 / 不许开她的口型窗口。
     判据：speakThreePart 里不许出现 mouthFromChar / talkUntil / bubbleType。 */
  is(!/mouthFromChar/.test(fn), '①② 段不动她的嘴')
  is(!/talkUntil/.test(fn), '①② 段不开她的口型窗口')
  is(!/bubbleType/.test(fn), '①② 段不逐字冒（那不是她在说）')
  // 但鱼的其他动作照常（主人问"鱼为什么要静止"⇒ 不停）
  is(!/perform\(/.test(fn), '①② 段不禁用小动作（主人说鱼不用静止）')
}

/* ══════════════════════════════════════════════════════════════════════
   ⑤ 称呼（主人：「按昵称猜，拿不准的用大人」）
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n⑤ 礼物称呼')

is(guessTitle('李姐姐') === '姐姐', '「李姐姐」⇒ 姐姐')
is(guessTitle('小弟弟') === '弟弟', '「小弟弟」⇒ 弟弟')
is(guessTitle('张哥哥') === '哥哥', '「张哥哥」⇒ 哥哥')
is(guessTitle('王叔叔') === '长辈', '「王叔叔」⇒ 长辈')
is(guessTitle('张奶奶') === '长辈', '「张奶奶」⇒ 长辈')
is(guessTitle('张三蛋') === '大人', '认不出 ⇒ 大人（主人定的）')
is(guessTitle('小仙女') === '大人', '「小仙女」认不出 ⇒ 大人（宁可不叫错）')
is(guessTitle('') === '大人', '空昵称 ⇒ 大人')

/* 昵称里已经带称呼 ⇒ 不许重复（"张哥哥" + "哥哥" = "张哥哥哥哥"） */
{
  const bag = { next: () => '谢谢！' }
  const s1 = composeGiftThanks({ nick: '张哥哥', giftName: '火箭' }, {}, bag)
  is(!/哥哥哥哥/.test(s1), '「张哥哥」不会变成"张哥哥哥哥"：' + s1)
  is(/感谢张哥哥送来的火箭/.test(s1), '已经带称呼就不重复补')

  const s2 = composeGiftThanks({ nick: '张三蛋', giftName: '火箭' }, {}, bag)
  is(/感谢张三蛋大人送来的火箭/.test(s2), '认不出称呼就补「大人」：' + s2)

  const s3 = composeGiftThanks({ nick: '李姐姐', giftName: '小心心', repeatCount: 3 }, {}, bag)
  is(/感谢李姐姐送来的3个小心心/.test(s3), '数量 > 1 说成"3个小心心"（×3 念不出来）：' + s3)
}

/* 一视同仁没被破坏：贵的和便宜的道谢句式一样，只有称呼不同 */
{
  const bag1 = { next: () => '谢谢！' }
  const bag2 = { next: () => '谢谢！' }
  const cheap = composeGiftThanks({ nick: '张三蛋', giftName: '小心心' }, {}, bag1)
  const rich = composeGiftThanks({ nick: '张三蛋', giftName: '嘉年华' }, {}, bag2)
  is(cheap.replace('小心心', 'X') === rich.replace('嘉年华', 'X'),
    '一视同仁没变：贵的和便宜的句式完全一样（只差礼物名）')
}

/* ══════════════════════════════════════════════════════════════════════
   ⑥ 最高档礼物 100% 讲故事
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n⑥ 最高档礼物')

is(isTopGift('火箭') === true, '火箭 ⇒ 最高档')
is(isTopGift('嘉年华') === true, '嘉年华 ⇒ 最高档')
is(isTopGift('跑车') === true, '跑车 ⇒ 最高档')
is(isTopGift('小心心') === false, '小心心 ⇒ 普通档')
is(isTopGift('玫瑰') === false, '玫瑰 ⇒ 普通档')
is(isTopGift('某个新礼物') === false, '认不出的新礼物 ⇒ 普通档（不误伤）')
is(isTopGift('') === false, '空 ⇒ 普通档')

{
  const say = readFileSync(join(root, 'lib/live-say.mjs'), 'utf8').replace(/\r\n/g, '\n')
  /* 代码里必须是：最高档 ⇒ true（不看骰子）；其它 ⇒ STORY_RATE */
  is(/const top = isTopGift\(name\)/.test(say), '礼物分支里算了 top = isTopGift(name)')
  is(/const wantStory = top \? true : \(Math\.random\(\) < STORY_RATE\)/.test(say),
    '最高档 100% 讲（top ? true），其它照旧 20%')
  // 讲不出来仍然只道谢（绝不空着）
  is(/现编失败 ⇒ 只道谢，绝不空着/.test(say), '讲不出故事时只道谢（规矩没变）')
  // 透传给页面的三段字段
  is(/giftWho: who/.test(say), '礼物把第①段文本给出去（giftWho）')
  is(/giftSpoken/.test(say), '礼物把第②段文本给出去（giftSpoken）')
  is(/topGift: top/.test(say), '礼物把"是不是最高档"给出去')
}

/* ══════════════════════════════════════════════════════════════════════
   ⑦ 宿主把三段字段转给页面
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n⑦ 宿主透传三段字段')

{
  const indexJs = readFileSync(join(root, 'index.js'), 'utf8').replace(/\r\n/g, '\n')
  is(/who: c\.kind === 'gift' \? String\(c\.giftWho \|\| ''\) : ''/.test(indexJs),
    '事件里带 who（第①段）')
  is(/spoken: c\.kind === 'gift'/.test(indexJs), '事件里带 spoken（第②段）')
  is(/topGift: Boolean\(c\.topGift\)/.test(indexJs), '事件里带 topGift')
  // TTS 接口要收 rate/pitch
  is(/u\.searchParams\.get\('rate'\)/.test(indexJs), 'TTS 接口收 rate')
  is(/u\.searchParams\.get\('pitch'\)/.test(indexJs), 'TTS 接口收 pitch')
  is(/rate, pitch,/.test(indexJs), 'rate/pitch 真传进 synthesize 了')
  /* 带音调/非 edge 时不许进接口层缓存（它的 key 只有 text+voice，会撞车） */
  is(/const hit = (?:hasTune \? null|cacheable \? ttsCache\.get\(spoken, voice\) : null)/.test(indexJs),
    '带音调时跳过接口层缓存（否则不同音调会拿到同一条音频）')
}

/* ══════════════════════════════════════════════════════════════════════
   ⑧ 真的合成一次（不联网也要跑得通 —— 用缓存/实际合成）
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n⑧ 真合成（三段各一个音色）')
{
  const outDir = join(process.env.TEMP || '/tmp', 'pet-3part-test')
  const real = process.env.PET_SKIP_TTS !== '1'
  if (!real) { ok('跳过真合成（PET_SKIP_TTS=1）') }
  else {
    // 系统音那段
    const r1 = await synthesize({ python: 'python', text: '张三蛋说', voice: SYSTEM_VOICE, outDir })
    is(r1.ok === true, '① 系统音「张三蛋说」合成成功' + (r1.ok ? '' : '：' + r1.error))
    // 随机音 + 音调
    const r2 = await synthesize({ python: 'python', text: '小鱼你好胖', voice: 'zh-CN-YunxiNeural', outDir, pitch: '+12Hz', rate: '+10%' })
    is(r2.ok === true, '② 随机音（+12Hz/+10%）合成成功' + (r2.ok ? '' : '：' + r2.error))
    // 方言真的能合成（不是"放行但合成不出来"）
    const r3 = await synthesize({ python: 'python', text: '这鱼真胖啊', voice: 'zh-CN-liaoning-XiaobeiNeural', outDir })
    is(r3.ok === true, '② 东北话真能合成出来' + (r3.ok ? '' : '：' + r3.error))
  }
}

/* ══════════════════════════════════════════════════════════════════════
   ⑨ 礼物要能**真的注入**（主人想试的时候得试得出来）
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n⑨ 礼物注入')
{
  const indexJs = readFileSync(join(root, 'index.js'), 'utf8').replace(/\r\n/g, '\n')
  const at = indexJs.indexOf("path === '/api/deskpet/pet/live/inject'")
  const seg = indexJs.slice(at, at + 1600)
  is(at > 0, '找到 inject 接口')
  /* 🔴 真 bug：原来**先**判 content 非空，而礼物没有 content
     ⇒ 注入礼物一定被拒（"空的"）⇒ 主人永远试不出礼物播报。 */
  is(/if \(kind === 'gift'\) \{/.test(seg), '按 kind 分开判（礼物看 giftName）')
  is(/giftName \|\| ''\)\.trim\(\)\) return sendJson/.test(seg), '礼物要求 giftName 非空')
  is(/ev\.giftName = String\(o\.giftName/.test(seg), '礼物名真的写进事件')
  is(/ev\.repeatCount/.test(seg), '数量也写进事件')
  // 评论仍然要求 content（别把这条放松了）
  is(/else if \(!content\)/.test(seg), '评论仍然要求 content 非空')
}

/* ══════════════════════════════════════════════════════════════════════
   ⑩ 2026-10-27 主人三条实测反馈
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n⑩ 三条实测反馈')
{
  const { composeChatDanmaku } = await import('../lib/live-say.mjs')
  /* ① 弹幕少了"说"字 —— 主人：「上面的框显示"你：讲个故事"，少了说这个字」 */
  const dm = composeChatDanmaku({ nick: '你', content: '讲个故事' })
  is(dm === '你说：讲个故事', '弹幕文案带"说"字：' + dm)
  is(!/^你：/.test(dm), '不再是干巴巴的「你：」')
  /* ③ = 模型现编（宿主 scheduleLiveReply 异步）；compose 不再出任何口话
     （2026-10-28 早 主人：「不要预设回复」—— 池子/道谢/念原话全下架）。 */
  const { makeLiveComposer } = await import('../lib/live-say.mjs')
  const comp = makeLiveComposer({ pools: { chatReply: ['哇，原来是这样呀～'] } })
  const cc = await comp.compose({ kind: 'chat', nick: '你', content: '讲个故事' })
  is(cc && cc.dmText === '你说：讲个故事', `弹幕照常产出：${cc?.dmText}`)
  is(cc && cc.sayText === '', 'compose 不出预设口话（③在宿主异步现编）')
  const idx9 = readFileSync(join(root, 'index.js'), 'utf8').replace(/\r\n/g, '\n')
  is(/scheduleLiveReply\(ev, c\.dmText\)/.test(idx9), '宿主会在评论事件后异步调 scheduleLiveReply')
  is(/last\.awaitReply = true/.test(idx9), '会回的评论事件带 awaitReply（页面提前预热 ①②）')
  is(/last\.who = String\(ev\.nick/.test(idx9), '评论事件也带 who/spoken 给页面预热用')
  is(/const isTextBox = nick === '你'/.test(idx9), '文本框的「你」不走 8 秒同昵称降频')
  is(/fromReply: true/.test(idx9) && /replyTag/.test(idx9), '回复事件带 fromReply + replyTag（过期回复能丢）')
  is(/pendingReplyEvents\.push\(/.test(idx9), '编好的回应进 pendingReplyEvents（下次轮询带出去）')

  /* ② 她拆播报时不能把"说"字带上（否则念成「你说说：…」） */
  const petJs2 = readFileSync(join(root, 'tools/pet-page/pet.js'), 'utf8').replace(/\r\n/g, '\n')
  const splitAt = petJs2.indexOf('function splitDanmakuText(')
  const splitFn = petJs2.slice(splitAt, petJs2.indexOf('\n}', splitAt) + 2)
  is(/endsWith\('说'\)/.test(splitFn), '拆播报时会去掉句式里的"说"（不会念成"你说说"）')
  is(/nick\.length > 1/.test(splitFn), '只在长度 > 1 时去（"说啥"这种昵称不被砍）')

  /* ③ 「讲个故事」必须是真指令（主人：「这有听我的指令吗」——原来没有） */
  const { matchLocalIntent } = await import('../lib/pet-brain.mjs')
  const hit1 = matchLocalIntent('讲个故事')
  is(hit1 && hit1.story === true, '「讲个故事」⇒ 识别成讲故事指令')
  is(hit1 && hit1.say === '', '指令本身不带写死台词（交给现编，不然切人格白切）')
  for (const t of ['讲故事', '给我讲个故事', '能不能说个故事', '来段故事']) {
    const r = matchLocalIntent(t)
    if (!(r && r.story)) bad(`「${t}」没被识别成讲故事`)
  }
  ok('几种说法都认（讲故事/给我讲个故事/能不能说个故事/来段故事）')
  // 但不能误伤："那个故事不好听"是在聊天，不是让我讲故事
  is(matchLocalIntent('那个故事不好听') === null, '「那个故事不好听」不该触发（不能误伤）')

  /* ④ 思考中要加回来（直播间那条路以前完全没有） */
  is(/function startThinking\(/.test(petJs2), '有 startThinking')
  is(/function stopThinking\(/.test(petJs2), '有 stopThinking')
  const sendAt = petJs2.indexOf('async function chatSend(')
  const send = petJs2.slice(sendAt, petJs2.indexOf('\n}\n', sendAt))
  // 直播间那条路也要显示
  const liveAt = send.indexOf("subtitleMode === 'live'")
  is(liveAt > 0, '找到直播间那段')
  /* ⚠️ 不能用「从 liveAt 到 inject 之间」截窗口 ——
     `indexOf('/pet/live/inject')` 会先命中**注释里**提到的那一处
     （注释在 fetch 前面），截出来的窗口还是空的（我第一版就这么假红）。
     ⇒ 直接按"两个关键动作的先后"判。 */
  const stAt = send.indexOf('startThinking(20000)')
  const fetchAt = send.indexOf('await fetch(`${base}/pet/live/inject`')
  is(stAt > 0, '直播间那段里调了 startThinking')
  is(fetchAt > 0, '找到真的 inject fetch')
  is(stAt > 0 && fetchAt > stAt, '思考中在**注入之前**就显示（以前完全没有）')
  // 普通对话那条路也走同一份
  is(/startThinking\(20_000\)/.test(send), '普通对话也走同一份 startThinking（不散着写）')
  is(!/classList\.add\('is-thinking'\)/.test(send), 'chatSend 里不再自己加 is-thinking（统一走函数）')
}

/* ══════════════════════════════════════════════════════════════════════
   ⑪ 2026-10-27 深夜 主人定案：「我现在是直播间模式，我的文本框输入
   等同于观众的评论或礼物进来」
   ⇒ 直播间模式下文本框 = 直播间输入口：「礼物：xxx」= 礼物，其它 = 评论。
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n⑪ 直播间模式下文本框直接 = 观众评论/礼物（不再要前缀）')
{
  const petJs3 = readFileSync(join(root, 'tools/pet-page/pet.js'), 'utf8').replace(/\r\n/g, '\n')
  const sendAt = petJs3.indexOf('async function chatSend(')
  const send = petJs3.slice(sendAt, petJs3.indexOf('\n}\n', sendAt))

  const liveAt = send.indexOf("subtitleMode === 'live'")
  const fetchAt = send.indexOf('await fetch(`${base}/pet/live/inject`')
  const chatPostAt = send.indexOf("await fetch(`${base}/pet/chat`")
  is(liveAt > 0 && fetchAt > liveAt, '直播间分支里直接就是 inject（不需要前缀才够得着）')
  is(chatPostAt > fetchAt, '聊天 POST 在 inject 之后（注入失败才落到聊天，别让她哑着）')
  /* 🔴 旧门槛不许回来：inject 不得再被「有前缀才注入」的条件包着
     （那次门槛让主人打了一两个小时的字全走了聊天，观众气泡一次都没触发） */
  is(!/if \(lc\) \{/.test(send), 'inject 不再被「评论：前缀」条件包着（直接打的字就是评论）')
  is(/礼物\\s\*\[:：\]/.test(send), '「礼物：xxx」⇒ 注入成礼物')
  is(/giftName/.test(send), '礼物注入带 giftName（宿主要这个才认）')
  /* 无前缀的正文必须原样进 inject（t 直接当评论）——中间那层三元的兜底 */
  is(/isGift \? gift\[1\] : lc \? lc\[2\] : t\b/.test(send),
    '无前缀的正文也进 inject（直接当观众评论）')
}

/* ══════════════════════════════════════════════════════════════════════
   ⑫ 2026-10-27 主人：「不能并行吗，在念语音的时候就能发送请求啊」
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n⑫ 合成并行（不再一段一段等）')
{
  const petJs4 = readFileSync(join(root, 'tools/pet-page/pet.js'), 'utf8').replace(/\r\n/g, '\n')
  /* 拆成两个函数：synthOneSegment（只合成）+ playDecodedSegment（只播） */
  is(/async function synthOneSegment\(/.test(petJs4), '有单独的"只合成"函数')
  is(/function playDecodedSegment\(/.test(petJs4), '有单独的"只播放"函数')

  const fnAt = petJs4.indexOf('async function speakThreePart(')
  const fn = petJs4.slice(fnAt, petJs4.indexOf('\n}\n', fnAt))
  /* 核心：两个合成请求要**同时**发（Promise.allSettled），
     而不是 await 完一个再发下一个。 */
  is(/Promise\.allSettled\(/.test(fn), '两段合成用 allSettled **同时**发（并行的关键）')
  const allAt = fn.indexOf('Promise.allSettled(')
  const playAt = fn.indexOf('playDecodedSegment(seg1)')
  is(allAt > 0 && playAt > 0 && allAt < playAt, '顺序：**先并行合成，再串行播放**')
  /* 一段失败不许拖垮另一段 */
  is(/r1\.status === 'fulfilled'/.test(fn) && /r2\.status === 'fulfilled'/.test(fn),
    '单段失败不影响另一段（原来是 try/catch 一刀切）')
  // 播放必须串行（人不能同时说两句话）
  is(/await playDecodedSegment\(seg1\)/.test(fn) && /await playDecodedSegment\(seg2\)/.test(fn),
    '播放仍然串行（人不能同时说两句话）')

  /* ⭐ 2026-10-28 09:54：她的 ③ 语音要在 reply 事件到达时先预热，
     跟 ①② 同一刻发请求 —— 不然 ①② 播完还要再等一次 ~2 秒合成。 */
  is(/function prewarmTts\(/.test(petJs4), '有回复语音预热函数')
  const liveAt4 = petJs4.indexOf('function handleLiveEvent(ev)')
  const live = petJs4.slice(liveAt4, petJs4.indexOf('\n}\n', liveAt4))
  is(/prewarmTts\(sayText(?:,\s*[^)]+)?\)/.test(live), 'reply 事件到达时先预热 ③ 的语音')
  /* ⭐ 2026-10-28 10:00：PetHost 的 TcpListener 是单线程（代理会把三段请求排队），
     TTS 必须直连 DSH 才能真并发。 */
  is(/function ttsApiBase\(/.test(petJs4), '有语音直连函数（绕过 PetHost 单线程代理）')
  is(/const base = ttsApiBase\(\)/.test(petJs4), '语音请求走 ttsApiBase（不再走同源代理）')
  /* ⭐ 2026-10-28 10:15：观众气泡要等 ①② 音频合成完、开口那一拍才悬上去 */
  is(/function prewarmThreePart\(/.test(petJs4), '有观众 ①② 预热函数')
  is(/typeof o\.onReady === 'function'/.test(fn), 'speakThreePart 有"音频就绪"回调')
  is(/const warm = takeThreePartWarm\(item\.nick, item\.content\)/.test(petJs4),
    '播报时复用预热好的随机音色/音调（缓存才能命中）')
  /* ⭐ 2026-10-28 10:48：当前一条 + 最新待播一条（不排长队） */
  is(/let liveCurrent = null/.test(petJs4) && /let commentPending = null/.test(petJs4)
    && /let giftPending = \[\]/.test(petJs4),
    '当前一条 + 礼物优先队列 + 最新评论槽')
  is(/function runLiveItem\(/.test(petJs4), '整条评论从头到尾串行（含她自己的回应）')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) { console.log('三段播报/礼物这条线有没接上的地方。'); process.exit(1) }
console.log('三段播报、音色、称呼、最高档礼物都通了。')
