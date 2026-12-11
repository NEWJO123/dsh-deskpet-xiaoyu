/**
 * tools/pet-live-chatter-test.mjs —— 直播碎碎念 / 关心句 / 礼物音调
 * ============================================================================
 * 主人 2026-10-28：
 *   「碎碎念的内容也要切换成可以直播的，为什么我还能看到主人两个字，
 *     多点小鱼的兴趣爱好，喜欢吃大白饭，之类的」
 *   「怎么普通模式怎么关心的，照搬过来，把主人改成哥哥姐姐们」
 *   「收到礼物后小鱼的音调应该兴奋点，要像个真人一样，符合人格设定」
 *
 * 守：
 *   ① 直播模式下的碎碎念走 `live.chatter`，不再读主人的 DSH 会话；
 *   ② 直播碎碎念 / careAll 里一个「主人」都不许有；
 *   ③ careAll 是普通模式 INFP 关心句的原样镜像（主人→哥哥姐姐们）；
 *   ④ 礼物感谢按人格有兴奋文案 + 音调档位；
 *   ⑤ 礼物音调真的进了 voiceQueue / TTS URL，礼物表情不是随机「担心」。
 *
 * 用法：node tools/pet-live-chatter-test.mjs
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { composeGiftThanks, makeBag, makeLiveComposer } from '../lib/live-say.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const readIf = (p) => { try { return readFileSync(p, 'utf8') } catch { return '' } }
const read = (p) => readIf(join(root, p)).replace(/\r\n/g, '\n')
const strip = (s) => String(s || '')
  .replace(/\/\*[\s\S]*?\*\//g, ' ')
  .replace(/(^|[^:])\/\/[^\n]*/g, '$1 ')

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }

console.log('直播碎碎念 / 关心句 / 礼物音调\n')

/* ── ① 每个人格的直播碎碎念：有爱好、有观众称呼、没有一个「主人」 ── */
for (const id of ['infp', 'entp', 'esfp', 'istj']) {
  const doc = JSON.parse(read('personas/' + id + '.json'))
  const chatter = doc.live && Array.isArray(doc.live.chatter) ? doc.live.chatter : []
  const hasHobby = chatter.some((t) => /大白饭|晒太阳|云|泡泡|尾巴|听大家/.test(t))
  const hasAudience = chatter.some((t) => /哥哥姐姐们|大家|你们/.test(t))
  if (chatter.length >= 10) ok(`${id}：直播碎碎念 ${chatter.length} 条`)
  else bad(`${id}：直播碎碎念不够（${chatter.length} 条）`)
  if (hasHobby) ok(`${id}：碎碎念有小鱼自己的爱好（大白饭/晒太阳/云/泡泡…）`)
  else bad(`${id}：碎碎念没有生活气（看不到爱好）`)
  if (hasAudience) ok(`${id}：碎碎念会对着观众说话`)
  else bad(`${id}：碎碎念没有观众称呼`)
  if (Array.isArray(doc.hobbies) && doc.hobbies.length >= 3) ok(`${id}：人格预设了 ${doc.hobbies.length} 个爱好`)
  else bad(`${id}：人格文件没有预设 hobbies`)
  const hits = chatter.filter((t) => String(t).includes('主人'))
  if (!hits.length) ok(`${id}：直播碎碎念没有「主人」`)
  else bad(`${id}：直播碎碎念还有「主人」：${hits[0]}`)
}

/* ── ② 共用直播库：chatter / careAll / giftThanks ── */
{
  const doc = JSON.parse(read('personas/live/phrases.json'))
  const chatter = Array.isArray(doc.chatter) ? doc.chatter : []
  const careAll = Array.isArray(doc.careAll) ? doc.careAll : []
  const giftThanks = Array.isArray(doc.giftThanks) ? doc.giftThanks : []
  if (chatter.length >= 8) ok(`共用直播库有 chatter（${chatter.length} 条）`)
  else bad('共用直播库缺 chatter / 条数不够')
  if (careAll.length >= 20) ok(`共用直播库有 careAll（${careAll.length} 条）`)
  else bad('共用直播库缺 careAll / 条数不够')
  if (giftThanks.length >= 6) ok(`共用直播库有 giftThanks（${giftThanks.length} 条）`)
  else bad('共用直播库缺 giftThanks / 条数不够')
  const all = [...chatter, ...careAll, ...giftThanks]
  const hits = all.filter((t) => String(t).includes('主人'))
  if (!hits.length) ok('chatter / careAll / giftThanks 里一个「主人」都没有')
  else bad(`直播碎碎念/关心/礼物文案里还有「主人」：${hits[0]}`)

  /* 主人原话：「普通模式怎么关心的，照搬过来，把主人改成哥哥姐姐们」 */
  const infp = JSON.parse(read('personas/infp.json'))
  const normalCare = [
    ...(infp.danmaku || []),
    ...((infp.lines?.quip || []).filter((t) => /喝水|照顾|休息|熬夜|眼睛|肩膀|吃饭|衣服|慢慢/.test(t))),
  ]
  const expected = normalCare.map((t) => String(t).replace(/主人/g, '哥哥姐姐们'))
  const missing = expected.filter((t) => !careAll.includes(t))
  if (expected.length && !missing.length) {
    ok(`careAll 照搬普通模式 ${expected.length} 条关心句（主人→哥哥姐姐们）`)
  } else bad(`careAll 没照搬全：缺 ${missing.slice(0, 2).join('、')}`)
}

/* ── ③ 宿主：直播模式不再读主人的会话，改用直播池 ── */
{
  const idx = strip(read('index.js'))
  const thinkAt = idx.indexOf('const thinkTick = async () => {')
  const think = thinkAt >= 0 ? idx.slice(thinkAt, thinkAt + 2200) : ''
  if (!think) bad('找不到 thinkTick')
  else {
    if (/if \(cfg\.petSubtitleMode === 'live'\) \{[\s\S]{0,400}liveChatterLine\(\)/.test(think)) {
      ok('直播模式下碎碎念先走 liveChatterLine()')
    } else bad('直播模式下碎碎念没有切到 liveChatterLine()')
    const liveAt = think.indexOf("if (cfg.petSubtitleMode === 'live')")
    const obAt = think.indexOf('observeMaster()')
    if (liveAt >= 0 && obAt > liveAt) ok('直播分支在 observeMaster() 之前（不再读主人会话）')
    else bad('直播分支没挡住 observeMaster()')
  }
  if (/const liveChatterLine = \(\) =>/.test(idx) && /pl\.chatter/.test(idx) && /common\.chatter/.test(idx)) {
    ok('liveChatterLine 优先人格 live.chatter，共用库兜底')
  } else bad('liveChatterLine 没接人格/共用池')
}

/* ── ④ 页面：直播过滤 + careAll 进池 + 礼物音调/表情 ── */
{
  const pet = strip(read('tools/pet-page/pet.js'))
  const renderAt = pet.indexOf('function renderActivity(text, at) {')
  const render = renderAt >= 0 ? pet.slice(renderAt, renderAt + 1800) : ''
  if (/isLiveSubtitle\(\) && \/主人\/\.test\(text\)/.test(render)) {
    ok('renderActivity：直播模式含「主人」直接跳过')
  } else bad('renderActivity 没有直播「主人」闸')
  if (/liveSubtitleAt/.test(render)) ok('renderActivity：切直播前的旧 activity 会丢掉')
  else bad('renderActivity 没挡切直播前的旧 activity')

  const sayAt = pet.indexOf('function sayIt(text, opt = {})')
  const say = sayAt >= 0 ? pet.slice(sayAt, sayAt + 1600) : ''
  if (/isLiveSubtitle\(\) && \/主人\/\.test\(t\)/.test(say)) ok('sayIt：直播模式含「主人」直接跳过')
  else bad('sayIt 没有直播「主人」闸')

  if (/for \(const k of \['chatReply', 'thanks', 'care', 'careAll'\]\)/.test(pet)) {
    ok('局域弹幕池把 careAll 接进来了')
  } else bad('局域弹幕池没接 careAll')
  if (/personaKeys = \['reply', 'thanks', 'care', 'greet', 'careAll'\]/.test(read('tools/pet-page/danmaku.html'))
    && /live\.careAll/.test(read('tools/pet-page/danmaku.html'))) {
    ok('全屏弹幕窗也接了 careAll')
  } else bad('全屏弹幕窗没接 careAll')

  /* ⚠️ 2026-11-08 语音提速后，队列项多了 sessionId（用来打断上一轮），
   *   TTS 参数也从"直接拼 URLSearchParams"改成 voiceOptOf() 统一翻译。
   *   ⇒ 断言改成"**行为还在**"（tune 跟着入队 / pitch&rate 真的进请求），
   *     不再死抠某一行字面量（否则改一次结构就得改一次测试，测试反而成了负担）。 */
  if (/voiceQueue\.push\(\{[^}]*tune:\s*tune \|\| null/.test(pet)) {
    ok('语音队列能带礼物音调')
  } else bad('语音队列没带 tune')
  {
    const optAt = pet.indexOf('function voiceOptOf(')
    const optBody = optAt >= 0 ? pet.slice(optAt, optAt + 3000) : ''
    /* ⭐ 2026-11-10：语音参数改成「主人基准 + 情绪偏移」——
       情绪不再直接给 pitch/rate 绝对值，而是 pitchOffset/rateOffset。
       老形状（tune.pitch / tune.rate）保留兼容，所以两种都算接上了。 */
    const pitchOk = /tune\.pitchOffset/.test(optBody) || /tune\.pitch/.test(optBody)
    const rateOk = /tune\.rateOffset/.test(optBody) || /tune\.rate/.test(optBody)
    /* 光在 voiceOptOf 里翻译还不够 —— 真发请求那段必须把 pitch/rate 塞进查询串 */
    const sendAt = pet.indexOf('function fetchVoiceAudio(')
    const sendBody = sendAt >= 0 ? pet.slice(sendAt, sendAt + 1400) : ''
    const wired = /q\.set\('pitch', o\.pitch\)/.test(sendBody) && /q\.set\('rate', o\.rate\)/.test(sendBody)
    if (pitchOk && rateOk && wired) ok('礼物音调/语速真的进了 TTS 请求')
    else bad('TTS 请求没接 pitch/rate')
  }
  if (/function giftExpressionName\(\)/.test(pet) && /GIFT_HAPPY_PRIORITY/.test(pet)
    && !/const GIFT_EXPRESSION\s*=/.test(pet)) {
    ok('礼物表情从当前人格表情表选开心的（不随机到担心、也不写死某一张脸）')
  } else bad('礼物表情没有按人格表情表选')
  if (!/voiceSegments|sayParts/.test(pet) && /speak\(t, voiceTune, opt\.speechParts/.test(pet)) {
    ok('礼物整段只合成一次，不再拆两段语音')
  } else bad('礼物还在拆两段语音')
  if (/if \(voiceOn && audioCtx && analyser && voiceBusy && !spk3Busy\)/.test(pet)) {
    ok('只有她自己的③ TTS 驱动嘴型，①②系统音不驱动')
  } else bad('系统音还在驱动嘴型')
  /* ⭐ 2026-11-14：嘴型改动 —— 语音开着时**不再**把逐字驱动关死；
     否则 RMS 一旦读不到（ AudioContext suspended / 设备切换），就是"有声音、嘴不动"。
     现在逐字是兜底假口型，RMS 有值时用 Math.max 盖过它。 */
  if (!/if \(voiceOn\) \{ talkTgt = 0; return \}/.test(pet)
    && /tgt\.mouthOpen = Math\.max\(tgt\.mouthOpen, talkV, envOpen\)/.test(pet)) {
    ok('语音开着时也保留逐字口型兜底（RMS 读不到也不会嘴僵）')
  } else bad('语音开着时把逐字口型关死了（RMS 一断就嘴不动）')
  if (/const GIFT_PENDING_MAX = 3/.test(pet) && /function enqueueGift/.test(pet)
    && /function enqueueComment/.test(pet)
    && /if \(giftPending\.length\) return giftPending\.shift\(\)/.test(pet)
    && /commentPending = item/.test(pet)) {
    ok('礼物优先队列 + 最新评论槽已分开（礼物不会被评论覆盖）')
  } else bad('礼物/评论还在共用一个待播槽')
  const spkAt = pet.indexOf('function pumpLiveSpeaker()')
  const spkEnd = pet.indexOf('function pollLiveOnce()', spkAt)
  const spk = spkAt >= 0 ? pet.slice(spkAt, spkEnd > spkAt ? spkEnd : spkAt + 6000) : ''
  if ((spk.match(/sayIt\(text/g) || []).length === 1 && !/for \(let i = 0; i < parts\.length/.test(spk)) {
    ok('礼物故事只调一次 sayIt（不会再切两个气泡）')
  } else bad('礼物故事还在按段切气泡')
}

/* ── ⑤ 礼物文案 / 音调档位 ── */
{
  const idx = strip(read('index.js'))
  if (/const selfName = String\(\(persona\.live/.test(idx) && /故事里必须出现/.test(idx)) {
    ok('故事 prompt 要求小鱼必须出场')
  } else bad('故事 prompt 没要求小鱼出场')
  const brain = strip(read('lib/pet-brain.mjs'))
  if (/d\.hobbies/.test(brain) && /的爱好】/.test(brain)) ok('人格爱好写进了 system prompt')
  else bad('人格爱好没进 system prompt')
  if (/const mentionsSelf = s\.includes\(selfName\) \|\| s\.includes\('小鱼'\) \|\| \/我\/\.test\(s\)/.test(idx)) {
    ok('故事生成后有「小鱼出场」兜底检查')
  } else bad('故事生成后没检查小鱼出场')
  if (/const giftTuneFor = \(pid\) =>/.test(idx) && /giftTone/.test(idx)) {
    ok('宿主有按人格读 giftTone 的音调函数')
  } else bad('宿主没有 giftTone 音调函数')
  if (/giftTune: c\.kind === 'gift' \? giftTuneFor\(cfg\.petPersona\) : undefined/.test(idx)) {
    ok('礼物事件带 giftTune 给页面')
  } else bad('礼物事件没带 giftTune')
  const live = strip(read('lib/live-say.mjs'))
  if (/const giftThankBag = makeBag\(pools\.giftThanks \|\| pools\.thanks \|\| \[\]\)/.test(live)) {
    ok('礼物感谢用 giftThanks 专用池')
  } else bad('礼物感谢没用 giftThanks')
  if (!/sayParts/.test(live)) ok('礼物故事不再拆两段语音（整段统一音调）')
  else bad('礼物故事还在拆 sayParts')
  const t = composeGiftThanks(
    { nick: '你', giftName: '火箭' },
    { giftPrefix: '哇！', thanks: ['谢谢！'] },
    makeBag(['小鱼开心得尾巴都拍水啦！']),
  )
  if (t.startsWith('哇！感谢你送来的火箭') && !t.includes('你大人')) {
    ok(`文本框礼物昵称「你」不会被叫成「你大人」：${t}`)
  } else bad(`文本框礼物昵称处理不对：${t}`)

  // 完整合成器：礼物文案确实用 giftThanks，且前缀/后缀保留模板
  const comp = makeLiveComposer({
    pools: {
      giftPrefix: '哇！',
      giftThanks: ['小鱼开心得尾巴都拍水啦！'],
      thanks: ['谢谢你的心意呀～'],
      stories: ['从前有只小狐狸。'],
    },
  })
  const out = await comp.compose({ kind: 'gift', nick: '小红', giftName: '小心心', repeatCount: 1 })
  if (out && out.sayText.includes('小鱼开心得尾巴都拍水啦')) {
    ok(`礼物合成器真的用了 giftThanks：${out.sayText}`)
  } else bad(`礼物合成器没用 giftThanks：${out && out.sayText}`)
}

/* ── ⑥ 被问到「你主人呢」⇒ 固定那一句（主人 2026-10-28 亲口定的措辞） ── */
{
  const { matchLocalIntent, buildSystem, OWNER_LINE } = await import('../lib/pet-brain.mjs')
  const hits = ['你主人呢', '你主人是谁', '主人呢', '谁在养你', '你老板呢']
  const miss = hits.filter((t) => {
    const r = matchLocalIntent(t, { live: true })
    return !r || r.say !== OWNER_LINE
  })
  if (!miss.length) ok(`直播间问「主人」⇒ 固定答「${OWNER_LINE}」（${hits.length} 种问法）`)
  else bad(`直播间问主人没答那句：${miss.join('、')}`)

  // 普通模式不拦：那是主人本人在问，交给模型（人格自己说人话）
  const normalHit = matchLocalIntent('你主人呢', {})
  if (!normalHit) ok('普通模式不拦「你主人呢」（交给模型说，不拿直播间那句糊弄主人）')
  else bad(`普通模式也拦了：${JSON.stringify(normalHit)}`)

  // system 里要有这条规则（直播 / 普通两套说法）
  const liveSys = buildSystem({ name: 'INFP', live: { selfName: '小鱼' } }, { live: true })
  if (liveSys.includes(OWNER_LINE) && liveSys.includes('问到主人')) {
    ok('直播间 system 里写死了这句，并注明"不编主人隐私、别的话里不许出现主人"')
  } else bad('直播间 system 里没有「问到主人」这条规则')
  const normalSys = buildSystem({ name: 'INFP', live: { selfName: '小鱼' } }, {})
  if (normalSys.includes('就是你呀') && !normalSys.includes(OWNER_LINE)) {
    ok('普通模式说「就是你呀」（不把直播间那句说给主人听）')
  } else bad('普通模式的「问到主人」规则不对')

  /* 页面那道闸必须单独放行这一句 —— 否则直播模式下会被
     sayIt / bubble / renderActivity 三道闸直接拦掉（主人根本看不到）。 */
  const petjs = strip(read('tools/pet-page/pet.js'))
  if (/function isOwnerLine\(t\)/.test(petjs) && /就是这个账号的主人/.test(petjs)) {
    ok('页面有 isOwnerLine()：只放行这一句')
  } else bad('页面没有 isOwnerLine()（这句会被直播模式的闸拦掉）')
  const gates = (petjs.match(/&& !isOwnerLine\(/g) || []).length
  if (gates >= 3) ok(`sayIt / bubble / activity 三道闸都加了例外（${gates} 处）`)
  else bad(`只找到 ${gates} 处例外，应该 ≥3 处（sayIt/bubble/activity）`)
  // 闸本身不许拆：三处「直播模式 + 含主人」的判断还得在
  const guards = (petjs.match(/isLiveSubtitle\(\)\s*&&\s*\/主人\/\.test/g) || []).length
  if (guards >= 3) ok(`直播模式「不许出现主人」的闸还在（${guards} 处）`)
  else bad(`闸被拆了：只剩 ${guards} 处`)
}

/* ── ⑦ 直播模式不许说「桌角」，要说「屏幕里」（主人 2026-10-28） ── */
{
  const BAD = ['桌角', '桌子', '桌面', '桌上']
  const hits = []
  for (const id of ['infp', 'entp', 'esfp', 'istj']) {
    const p = JSON.parse(read('personas/' + id + '.json'))
    for (const [k, v] of Object.entries(p.live || {})) {
      if (!Array.isArray(v)) continue
      for (const s of v) {
        if (typeof s !== 'string') continue
        const w = BAD.find((x) => s.includes(x))
        if (w) hits.push(`${id}.live.${k}：${s}`)
      }
    }
  }
  const common = JSON.parse(read('personas/live/phrases.json'))
  for (const [k, v] of Object.entries(common)) {
    if (!Array.isArray(v) || k === 'stories') continue   // 故事是虚构，不查
    for (const s of v) {
      if (typeof s !== 'string') continue
      const w = BAD.find((x) => s.includes(x))
      if (w) hits.push(`共用库.${k}：${s}`)
    }
  }
  if (!hits.length) ok('直播池（四个人格 + 共用库）里一个「桌角/桌面」都没有了')
  else bad(`直播池还有 ${hits.length} 条带桌角/桌面：${hits.slice(0, 2).join(' | ')}`)

  const { buildSystem, liveWordBad } = await import('../lib/pet-brain.mjs')
  const liveSys = buildSystem({ name: 'INFP', live: { selfName: '小鱼' } }, { live: true })
  if (liveSys.includes('屏幕里') && /不许\*\*说桌角|不许.*桌角/.test(liveSys)) {
    ok('直播 system 里写了「你在屏幕里，不许说桌角/桌子/桌面」')
  } else bad('直播 system 里没写「说屏幕里」这条规则')

  const cases = [
    ['本鱼在桌角巡逻', '桌角'],
    ['本鱼在屏幕里巡逻', ''],
    ['趴在桌面上', '桌面'],
    ['屏幕里挺好的', ''],
  ]
  const wrong = cases.filter(([t, want]) => liveWordBad(t) !== want)
  if (!wrong.length) ok(`liveWordBad ${cases.length} 个正反例全对`)
  else bad(`liveWordBad 判错：${wrong.map(([t]) => `「${t}」`).join('、')}`)

  const idx = strip(read('index.js'))
  if (/liveWordBad\(gotSay\)/.test(idx) && /liveWordBad\(say\)/.test(idx)) {
    ok('index.js 直播回应两道（现编 + 兜底）都查了桌角')
  } else bad('index.js 没在直播回应里查桌角')
}

/* ── ⑧ 表情绑定不同句子 + 直播专用（主人 2026-10-28：「表情是不是也该绑定不同的句子」） ── */
{
  const bads = []
  for (const id of ['infp', 'entp', 'esfp', 'istj']) {
    const p = JSON.parse(read('personas/' + id + '.json'))
    const ex = Array.isArray(p.expressions) ? p.expressions : []
    if (!ex.length) { bads.push(`${id} 没有表情`); continue }
    for (const e of ex) {
      const say = e.say
      const sayLive = e.sayLive
      if (!Array.isArray(say) || say.length < 2) bads.push(`${id}.${e.name} 普通台词不是多变体`)
      if (!Array.isArray(sayLive) || !sayLive.length) bads.push(`${id}.${e.name} 缺直播台词`)
      /* ⚠️ 普通台词**可以**有「主人」（私下说的）；只有**直播台词**不许有 */
      for (const t of Array.isArray(sayLive) ? sayLive : []) {
        if (typeof t === 'string' && t.includes('主人')) bads.push(`${id}.${e.name} 直播台词含"主人"：${t}`)
      }
    }
    const lc = p.live && p.live.click
    if (!Array.isArray(lc) || !lc.length) bads.push(`${id} 缺 live.click`)
    for (const t of Array.isArray(lc) ? lc : []) {
      if (typeof t === 'string' && t.includes('主人')) bads.push(`${id}.live.click 含"主人"：${t}`)
    }
  }
  if (!bads.length) ok('四个人格：每个表情都有 2+ 句普通台词 + 直播台词，且都不含"主人"')
  else bad(`表情台词有问题（${bads.length}）：${bads.slice(0, 3).join(' | ')}`)

  const petjs = strip(read('tools/pet-page/pet.js'))
  if (/pickSay/.test(petjs) && /e\.sayLive/.test(petjs) && /Array\.isArray\(v\)/.test(petjs)) {
    ok('doExpression 支持台词数组 + 直播优先 sayLive')
  } else bad('doExpression 没接台词数组/直播台词')
  if (/liveLines\('click'\)/.test(petjs) && /filter\(\(t\) => !\/主人\/\.test\(t\)\)/.test(petjs)) {
    ok('点她的台词直播模式走 live.click（并过滤"主人"兜底）')
  } else bad('点她的台词没做直播兜底')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail > 0) {
  console.log('有失败项 —— 直播碎碎念/礼物音调没接全。')
  process.exit(1)
}
console.log('直播碎碎念、关心句、礼物音调都接上了 ✓')
