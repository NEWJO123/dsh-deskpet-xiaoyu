/**
 * tools/pet-tts-split-test.mjs —— 文本切分（splitSpeechText）测试
 * ============================================================================
 * 2026-11-08 主人：「一大段文字你是怎么处理的？」
 * 查出来页面 `slice(0, 200)` ⇒ **300 字回复后 100 多字根本没声音**。
 * 修法是把长文本切成小段，第一段先合成先播，后面的边播边合成。
 *
 * 这一层的铁律只有一条：**只切、不改**。
 *   splitSpeechText(s).join('') === s  ← 一个字都不许丢、不许加
 * 因为语音是"念出来给主人听"的，切分一旦偷字，主人听到的就是缺句的话，
 * 而且从代码上完全看不出来（这比报错难查得多）。
 *
 * 用法：node tools/pet-tts-split-test.mjs
 * ============================================================================
 */
import { splitSpeechText, countSpeechChars } from '../lib/pet-tts.mjs'

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }

console.log('文本切分（只切不改）\n')

/* ── 1. 往返：拼回去必须一字不差 ── */
{
  const cases = [
    ['空串', ''],
    ['单句', '今天天气不错。'],
    ['两句', '今天天气不错。我们出去走走吧！'],
    ['省略号 + 引号', '他说：「好呀。」然后走了……真的走了。'],
    ['问号感叹号混排', '你去哪了？！我找了你半天！！'],
    ['分号', '第一件事是这个；第二件事是那个；第三件是别的。'],
    ['无标点长串', '没有标点'.repeat(40)],
    ['纯英文', 'This is a test. It should be split into pieces! Right?'],
    ['中英混排', 'Git push 之后 CI 会跑 3 分钟。等一下就好。'],
    ['数字和单位', '今天走了 12000 步，花了 1.5 小时。'],
    ['换行', '第一段\n第二段\n第三段'],
    ['颜文字', '今天好开心(๑•̀ㅂ•́)و✧ 真的！'],
    ['表情', '哈哈哈😂太好笑了！'],
    ['结尾没标点', '这句话没有句号'],
    ['连续标点', '真的吗？？？不可能！！！'],
  ]
  for (const [label, s] of cases) {
    const parts = splitSpeechText(s)
    const back = parts.join('')
    if (back === s) ok(`${label}：${s.length} 字 → ${parts.length} 段，拼回原文一致`)
    else bad(`${label}：拼不回原文！原文 ${JSON.stringify(s.slice(0, 40))}，拼回 ${JSON.stringify(back.slice(0, 40))}`)
  }
}

/* ── 2. 长回复必须真的被切开（否则还是整段等 3~8 秒） ── */
{
  const long = '小鱼今天在窗边看云，风把窗帘吹起来又放下，她觉得这样的下午很适合说说话。'
    .repeat(4)      // ≈ 160 字
  const parts = splitSpeechText(long)
  if (parts.length >= 3) ok(`160 字切出 ${parts.length} 段（≥3）`)
  else bad(`160 字只切出 ${parts.length} 段 —— 太长，等于没切`)
  const maxLen = Math.max(...parts.map((p) => p.length))
  if (maxLen <= 70) ok(`最长一段 ${maxLen} 字（≤70）`)
  else bad(`最长一段 ${maxLen} 字（>70，还是长句）`)
  if (parts.join('') === long) ok('切完拼回去 === 原文（长文本也不丢字）')
  else bad('长文本切完丢字了')

  /* 300 字（页面原来正好卡在这个长度） */
  const p300 = splitSpeechText('这句话会重复很多遍。'.repeat(30))   // 300 字
  if (p300.length >= 4) ok(`300 字切出 ${p300.length} 段（≥4，能边播边合成）`)
  else bad(`300 字只切出 ${p300.length} 段`)
  if (p300.join('') === '这句话会重复很多遍。'.repeat(30)) ok('300 字拼回原文一致')
  else bad('300 字丢字了')
}

/* ── 3. 短句不许被切碎（一句话就一段，别搞成两个字一段） ── */
{
  const short = '在呀，我在。'
  const parts = splitSpeechText(short)
  if (parts.length === 1) ok(`短句不切：${JSON.stringify(short)} → 1 段`)
  else bad(`短句被切碎了：${parts.length} 段 ${JSON.stringify(parts)}`)
  const s2 = '好呀。'
  if (splitSpeechText(s2).length === 1) ok('两个字的短句也是 1 段')
  else bad('两个字的短句被切了')
}

/* ── 4. 标点必须留在上一段（不能出现"句首是句号"） ── */
{
  const parts = splitSpeechText('第一句话。第二句话。第三句话。')
  const badStarts = parts.filter((p) => /^[。！？；…，、]/.test(p))
  if (!badStarts.length) ok('没有一段以标点开头（切在标点之后）')
  else bad(`有段以标点开头：${JSON.stringify(badStarts)}`)
  const allEnd = parts.slice(0, -1).every((p) => /[。！？；…]$/.test(p))
  if (allEnd) ok('除最后一段，每段都以句末标点结尾（TTS 会自然停顿）')
  else bad(`有段没落在句末标点上：${JSON.stringify(parts)}`)
}

/* ── 5. maxChars 参数真的生效 ── */
{
  const long = 'abcdefghij'.repeat(10)     // 100 字无标点
  const p40 = splitSpeechText(long, { maxChars: 40, firstMaxChars: 0 })
  if (Math.max(...p40.map((x) => x.length)) <= 40) ok('maxChars=40 生效（最长 40）')
  else bad(`maxChars=40 没生效：最长 ${Math.max(...p40.map((x) => x.length))}`)
  if (p40.join('') === long) ok('自定义 maxChars 也不丢字')
  else bad('自定义 maxChars 丢字了')
  const p200 = splitSpeechText('短句。'.repeat(10), { maxChars: 200, firstMaxChars: 0 })
  if (p200.length === 1) ok('maxChars 很大时不切（10 个字一段）')
  else bad(`maxChars=200 还是切了 ${p200.length} 段`)
}

/* ── 5b. 首段要短（第一声快不快几乎只取决于它） ──
 * 实测：edge-tts 服务端握手固定成本 1.3~2 秒，20 字段中位 2077ms、70 字 2568ms
 * ⇒ 首段单独用 firstMaxChars（默认 26 字），后面才用 70。
 * ⚠️ 这是"优先在第一句就断开"，不是硬砍 —— 拼回原文必须仍然一字不差。 */
{
  const reply = '一整天基本就趴在你屏幕边上。你修桌宠插件的时候在 DeepSeek 里一条条跑检查命令，'
    + '我就跟着看，看不懂也看着；中间你翻 Switch 无线投屏教程，又刷了会儿格斗游戏视频，'
    + '小鱼就吐着泡泡在旁边数你切了几个窗口。对了，还替你查过天气，也看过插件现在的状态。'
  const parts = splitSpeechText(reply)
  if (parts.length >= 2) {
    if (parts[0].length <= 26) ok(`首段只有 ${parts[0].length} 字（≤26，第一声能更快）`)
    else bad(`首段 ${parts[0].length} 字（>26）—— 第一声会白等`)
    /* 后面几段可以长，但不能超过 maxChars */
    const rest = parts.slice(1)
    if (rest.every((p) => p.length <= 70)) ok(`后面 ${rest.length} 段都 ≤70 字（不会被后端 300 字上限拒）`)
    else bad('有后续段超过 70 字')
    if (parts.join('') === reply) ok('首段变短之后，拼回原文仍然一字不差')
    else bad('首段变短把原文弄丢字了')
    /* 第二段必须接着第一段（不是重复/跳过） */
    if (reply.indexOf(parts[0]) === 0 && reply.indexOf(parts[1]) === parts[0].length) {
      ok('第 2 段紧接第 1 段（没有重复或跳字）')
    } else bad('段落顺序乱了 —— 听起来会像倒带')
  } else {
    bad('这段回复没被切成多段（测试构造失败）')
  }
  /* firstMaxChars=0 ⇒ 关掉"首段优先短"（老行为） */
  const off = splitSpeechText(reply, { firstMaxChars: 0 })
  if (off[0].length > parts[0].length) ok(`firstMaxChars=0 关掉后首段变长（${off[0].length} 字，老行为可回退）`)
  else bad('firstMaxChars=0 没关掉首段优化')
  if (off.join('') === reply) ok('关掉首段优化也不丢字')
  else bad('关掉首段优化后丢字了')
}

/* ── 6. 脏输入不许抛 ── */
{
  for (const v of [null, undefined, 0, 123, {}, [], true]) {
    let threw = ''
    let out = null
    try { out = splitSpeechText(v) } catch (e) { threw = e.message }
    if (threw) bad(`splitSpeechText(${JSON.stringify(v)}) 抛了：${threw}`)
    else if (!Array.isArray(out)) bad(`splitSpeechText(${JSON.stringify(v)}) 没返回数组`)
  }
  ok('脏输入（null/undefined/数字/对象/数组/布尔）都不抛，返回数组')
  /* 数字要变成字符串再切 —— 不许返回空数组把内容吃掉 */
  if (splitSpeechText(12345).join('') === '12345') ok('数字被当成字符串切（内容不丢）')
  else bad('数字输入把内容吃了')
}

/* ── 7. countSpeechChars 只用于日志 ── */
{
  if (countSpeechChars(' 你 好 啊 ') === 3) ok('countSpeechChars 不算空白（3）')
  else bad('countSpeechChars 算错了：' + countSpeechChars(' 你 好 啊 '))
  if (countSpeechChars('') === 0 && countSpeechChars(null) === 0) ok('countSpeechChars 空输入是 0')
  else bad('countSpeechChars 空输入不是 0')
}

/* ── 8. 真实形态：她的回复（带 markdown 残留）也要能切 ── */
{
  const reply = '嗯…我看了一下。你说的那个报错是 `path is not defined`，'
    + '说明有个变量没传进去。要不要我帮你查一下具体在哪个文件？'
    + '不过话说回来，你今天是不是有点累了，先歇会儿也行。'
  const parts = splitSpeechText(reply)
  if (parts.join('') === reply) ok(`真实回复（${reply.length} 字）切 ${parts.length} 段且不丢字`)
  else bad('真实回复切完丢字了')
  if (parts.length >= 2) ok('真实回复被切成多段（能边播边合成）')
  else bad('真实回复没被切')
}

console.log(fail ? `\n结果：${pass} 通过 / ${fail} 失败` : `\n结果：${pass} 通过 / 0 失败 ✓ 切分只切不改`)
console.log(`RESULT: pass=${pass} fail=${fail}`)
process.exit(fail ? 1 : 0)
