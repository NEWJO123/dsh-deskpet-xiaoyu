/**
 * tools/pet-multiturn-test.mjs —— 多轮对话（主人：「不能持续的多轮对话」）
 * ============================================================================
 * 主人原话：「跟她聊天还是有问题，不能持续的多轮对话」
 *
 * ## 真因（实测抓到的，不是猜的）
 *   dsh-llm-pi-ai/lib/index.js 第 239-241 行：
 *       function toPiAssistant(message, onDegrade) {
 *           const source = message.source;
 *           if (source.replayState === void 0) return foreignAssistant(message);
 *   ⇒ 它**直接读 message.source.replayState**。
 *   而放进 history 的 assistant 消息**没有 source** ⇒ source 是 undefined
 *   ⇒ 读 .replayState 直接抛 "Cannot read properties of undefined"
 *   ⇒ 适配器把它包成 finish chunk（reason.kind === 'error'）
 *   ⇒ 页面看到的就是"空回复" ⇒ 她只会说「嗯嗯，我在听」这种兜底台词。
 *
 *   为什么**第 1 句没事**：那时 history 里只有 user 消息，
 *   toPiAssistant 压根没被调用。**只要有过一轮对话，之后每句都炸。**
 *
 * ## 这个测试守什么
 *   ① assistant 消息必须带 source（kind: 'model' + provider + model）
 *   ② 当前这句不能重复发给模型（原来会发两遍）
 *   ③ 上下文窗口要够长（原来 8 条 = 4 轮，聊到第 5 轮她就忘了）
 *   ④ 模型**报错**要如实报（不能伪装成"空回复"）
 *   ⑤ 真的有 askModel / matchLocalIntent 接线
 *
 * 用法：node tools/pet-multiturn-test.mjs
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const readIf = (p) => { try { return readFileSync(p, 'utf8') } catch { return '' } }
const strip = (s) => String(s || '')
  .replace(/\/\*[\s\S]*?\*\//g, ' ')
  .replace(/(^|[^:])\/\/[^\n]*/g, '$1 ')

const brain = strip(readIf(join(root, 'lib', 'pet-brain.mjs')))
const idx = strip(readIf(join(root, 'index.js')))

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }

console.log('多轮对话（她能不能一直聊下去）\n')

/* ① assistant 消息必须带 source —— 这是那个真凶 */
{
  if (/source:\s*\{\s*kind:\s*'model'/.test(brain)) {
    ok("assistant 消息带 source { kind: 'model' }（适配器要读 source.replayState）")
  } else {
    bad('assistant 消息没有 source ⇒ 第 2 句开始整个请求就炸（replayState of undefined）')
  }
  if (/provider:\s*route\.provider/.test(brain) && /model:\s*route\.model/.test(brain)) {
    ok('source 里带上了 provider + model')
  } else {
    bad("source 缺 provider/model（MessageSourceMap 的 model 源要这两个）")
  }
}

/* ② 当前这句不能重复发 */
{
  if (/alreadyThere/.test(brain)) ok('当前这句不会重复发给模型（原来会发两遍）')
  else bad('当前这句被重复发送了（白烧 token，还容易答歪）')
}

/* ③ 上下文窗口 */
{
  const m = idx.match(/chatHistory\.length > (\d+)/)
  if (m && Number(m[1]) >= 16) ok(`后端保留 ${m[1]} 条上下文（≥8 轮）`)
  else bad(`后端只保留 ${m ? m[1] : '?'} 条 ⇒ 聊到第 5 轮她就忘了`)

  const s = brain.match(/history\.slice\(-(\d+)\)/)
  if (s && Number(s[1]) >= 10) ok(`发给模型最近 ${s[1]} 条（≥5 轮）`)
  else bad(`发给模型只有 ${s ? s[1] : '?'} 条 ⇒ 追问"我刚才说什么"她答不上`)
}

/* ④ 模型报错要如实报 */
{
  if (/brain:\s*'model-error'/.test(idx)) ok('模型报错有专门的 brain（不跟"空回复"混）')
  else bad('模型报错跟"吐空串"混在一起 ⇒ 主人看不出模型炸了')
  if (/finishReason|kind === 'error'/.test(brain) || /chunk\.reason/.test(brain)) {
    ok('会读 finish chunk 里的真实错误（不是只看"有没有文本"）')
  } else {
    bad('不看 finish 的错误 ⇒ 适配器报什么都当成"空回复"')
  }
}

/* ⑤ 接线 */
{
  if (/askModel\(/.test(idx)) ok('index.js 调 askModel（真模型接上了）')
  else bad('没调 askModel')
  if (/chatHistory/.test(idx)) ok('有对话历史（多轮的前提）')
  else bad('没有对话历史')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail > 0) { console.log('有失败项 —— 她聊不到第二轮。'); process.exit(1) }
console.log('✓ 多轮对话能一直聊下去了')
