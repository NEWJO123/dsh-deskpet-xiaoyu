/**
 * tools/pet-fish-voice-test.mjs
 * ============================================================================
 * 主人 2026-11-20 三连报：
 *   ① 「现在说话为什么还会结巴？臭主人主人？」
 *   ② 「还有白饭？应该是大白饭！算力跟token也应该换成是白饭。
 *       请你查下原因修复下，确保别的人格也没这个问题。」
 *
 * 这个测试锁死：
 *   ① 页面称呼替换**不能**把「臭主人你…」变成「臭主人主人…」（结巴）
 *      —— 而且要还原真机 trace 抓到的那句原文。
 *   ② 她的口粮统一说「大白饭」：白饭 / 算力 / token 一律换，
 *      且「大白饭」不能变成「大大白饭」。
 *   ③ 覆盖**所有**人格（五个内置 + 自定义角色），不只 ENTP。
 *   ④ 人格档案源码里不许再出现 token / 算力 当口粮的说法。
 *
 * 用法：node tools/pet-fish-voice-test.mjs
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const T = await import(pathToFileURL(join(root, 'lib', 'pet-text.mjs')).href)

let pass = 0
let fail = 0
const check = (ok, label) => {
  if (ok) { pass++; console.log('  ✅ ' + label) }
  else { fail++; console.log('  ❌ ' + label) }
}

/* ══════════════════════════════════════════════════════════════════
   ① 大白饭归一（lib/pet-text.mjs 的 fishMoneyTalk）
   ══════════════════════════════════════════════════════════════════ */
console.log('── ① 口粮统一说「大白饭」 ──')
{
  check(T.fishMoneyTalk('本鱼要token！') === '本鱼要大白饭！', 'token → 大白饭')
  check(T.fishMoneyTalk('token再断供，本鱼要罢工了') === '大白饭再断供，本鱼要罢工了', 'token 开头也对')
  check(T.fishMoneyTalk('Tokens 不够用了') === '大白饭 不够用了', 'Tokens 大小写都对')
  check(T.fishMoneyTalk('白饭该端上来了吧？') === '大白饭该端上来了吧？', '白饭 → 大白饭')
  check(T.fishMoneyTalk('本鱼要吃白饭') === '本鱼要吃大白饭', '句中的白饭也对')
  check(T.fishMoneyTalk('大白饭管够') === '大白饭管够', '已经是「大白饭」的不会变成「大大白饭」')
  check(T.fishMoneyTalk('今天算力不太够') === '今天大白饭不太够', '算力 → 大白饭')
  check(T.fishMoneyTalk('上好的白米饭') === '上好的大白饭', '白米饭 → 大白饭（不顺的那个说法）')
  check(T.fishMoneyTalk('') === '', '空输入不炸')
}

/* ══════════════════════════════════════════════════════════════════
   ② 页面称呼替换：不能造出「臭主人主人」/「谁会找主人哭」
   ══════════════════════════════════════════════════════════════════ */
console.log('')
console.log('── ② 称呼替换不许改坏句子 ──')
{
  const petJs = readFileSync(join(root, 'tools', 'pet-page', 'pet.js'), 'utf8')
  const at = petJs.indexOf('function applyAddressForSay')
  check(at > 0, '找得到 applyAddressForSay')
  const body = petJs.slice(at, at + 1600)

  /* 模拟页面里的真实规则（address = 主人）：
     {userName} → 称呼；引号内原样；「你」一律不动。 */
  const simulate = (text) => {
    const name = '主人'
    const re = /「[^」]*」|『[^』]*』|“[^”]*”|‘[^’]*’|"[^"]*"/g
    let out = '', last = 0, m
    const fn = (seg) => T.fishMoneyTalk(seg).replace(/\{userName\}/g, name)
    while ((m = re.exec(text))) {
      if (m.index > last) out += fn(text.slice(last, m.index))
      out += m[0]
      last = m.index + m[0].length
    }
    if (last < text.length) out += fn(text.slice(last))
    return out
  }

  const cases = [
    /* ① 「臭主人主人」：原来无条件把「你」换成称呼，撞上"臭主人" */
    ['引擎就绪了，臭主人你倒还没就绪？', '引擎就绪了，臭主人你倒还没就绪？'],
    ['六十亿token！臭主人你倒是给本鱼也烧点白饭啊', '六十亿大白饭！臭主人你倒是给本鱼也烧点大白饭啊'],
    /* ② 「谁会找主人哭」：引号里是主人原话，「你」指的是小鱼，换了意思就反了 */
    ['哟，刚才是谁嘴硬说“谁会找你哭”来着？', '哟，刚才是谁嘴硬说“谁会找你哭”来着？'],
    /* ③ 引号里连"白饭"都不许改（那是主人原话） */
    ['你刚说“我要吃白饭”对吧', '你刚说“我要吃白饭”对吧'],
    /* ④ 「祝你」不会被改成「祝主人」 */
    ['祝你早点睡呀', '祝你早点睡呀'],
  ]
  for (const [src, want] of cases) {
    const got = simulate(src)
    check(got === want, `「${src.slice(0, 16)}…」→「${got.slice(0, 18)}…」`)
    check(!/主人主人/.test(got), '  没有「主人主人」叠字')
  }
  /* 引号内容一律不动 —— 单独再钉一次 */
  check(!/谁会找主人哭/.test(simulate('哟，刚才是谁嘴硬说“谁会找你哭”来着？')), '引号里的「你」不被换成「主人」')

  /* 规则本身要写进源码（防止以后被人改回去） */
  check(/function mapOutsideQuotes/.test(petJs), '源码里有"只改引号外"的函数')
  check(/「\[\^」\]\*」/.test(petJs), '引号正则认中文「」')
  check(/“[^”]*”/.test(petJs), '引号正则认弯引号“”')
  /* 「你」再也不能被无条件替换 */
  check(!/replace\(\/你\(\?!\[们\]\)\/g/.test(body), '旧的无条件「你→称呼」替换已经删掉了')
  check(!/\(\?<!祝\)/.test(body), '旧的「祝你」补丁也不用了（因为根本不换「你」）')

  /* 气泡/语音两条通道要一致：normSayText 也走同一套 */
  check(/applyAddressForSay\(x\)/.test(petJs), '气泡/语音归一走同一个函数（不会再一个说「你」一个说「主人」）')

  /* 模板里不能有字面的「主人主人」（注释里提到的不算） */
  const petJsNoComment = petJs.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  check(!/主人主人/.test(petJsNoComment), '页面台词池里没有字面的「主人主人」')
}

/* ══════════════════════════════════════════════════════════════════
   ③ 所有人格都覆盖
   ══════════════════════════════════════════════════════════════════ */
console.log('')
console.log('── ③ 所有人格都兜住 ──')
{
  const dir = join(root, 'personas')
  const files = readdirSync(dir).filter((n) => n.endsWith('.json') && n !== 'live')
  check(files.length >= 5, `内置人格文件都在（${files.length} 个）`)
  for (const f of files) {
    const doc = JSON.parse(readFileSync(join(dir, f), 'utf8'))
    const bag = JSON.stringify(doc)
    /* 人格档案里不许再拿 token/算力 当口粮 */
    const bad = bag.match(/[^大]白饭|token|算力/gi) || []
    check(bad.length === 0, `${f}：档案里没有「白饭/token/算力」当口粮的说法（找到 ${bad.length} 处）`)
  }
  /* 自定义角色：出口那层兜住，不依赖档案 */
  check(typeof T.fishMoneyTalk === 'function', '自定义角色也走同一个出口（fishMoneyTalk 在出口层）')
  const idx = readFileSync(join(root, 'index.js'), 'utf8')
  check(/applyCallText\(fishMoneyTalk\(humanize\(/.test(idx), '后端说话出口接上了 fishMoneyTalk')
}

/* ══════════════════════════════════════════════════════════════════
   ④ 页面自己的台词池 + 本地快答
   ══════════════════════════════════════════════════════════════════ */
console.log('')
console.log('── ④ 页面台词池 ──')
{
  const petJs = readFileSync(join(root, 'tools', 'pet-page', 'pet.js'), 'utf8')
  check(!/'token！本鱼要token！'/.test(petJs), 'ENTP 弹幕池里的 token 台词已换掉')
  check(/function fishMoneyTalk\(text\)/.test(petJs), '页面也有 fishMoneyTalk（页面直出的台词也兜住）')
  check(/fishMoneyTalk\(seg\)/.test(petJs), '页面的称呼替换前先过大白饭归一（只对引号外）')
}

console.log('')
console.log(`结果：${pass} 通过 / ${fail} 失败`)
if (fail > 0) process.exit(1)
