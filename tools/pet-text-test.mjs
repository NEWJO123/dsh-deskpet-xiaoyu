/**
 * tools/pet-text-test.mjs —— 轻量中文检索纯函数
 * ============================================================================
 * 守：中文二元组、英文词元、相关度、Jaccard、稳定哈希。
 * 全部离线。用法：node tools/pet-text-test.mjs
 */
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const T = await import(pathToFileURL(join(root, 'lib', 'pet-text.mjs')).href)

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }
const eq = (got, want, m) => (JSON.stringify(got) === JSON.stringify(want)
  ? ok(`${m}（${JSON.stringify(got)}）`)
  : bad(`${m}：期望 ${JSON.stringify(want)}，实际 ${JSON.stringify(got)}`))

console.log('轻量中文检索（离线）\n')

eq(T.normalizeText('  Hello\u0000  World  '), 'hello world', 'normalizeText 去控制字符/压空白/小写')
const tk = T.tokens('我喜欢猫和bilibili')
if (tk.includes('我喜') && tk.includes('喜欢') && tk.includes('bilibili')) ok('tokens 中文二元组 + 英文词')
else bad('tokens 结果不对：' + JSON.stringify(tk))
if (!tk.includes('我')) ok('单字不单独成词（避免噪音）')
else bad('单字被当词元了')

const r1 = T.relevance('主人喜欢晚上写代码', '我喜欢什么时候写代码')
const r2 = T.relevance('今天天气不错', '我喜欢什么时候写代码')
if (r1 > r2) ok(`相关度有区分（${r1} > ${r2}）`)
else bad(`相关度没区分：${r1} / ${r2}`)

const j1 = T.jaccard('主人喜欢晚上写代码', '主人喜欢晚上敲代码')
const j2 = T.jaccard('主人喜欢晚上写代码', '今天天气不错')
if (j1 > 0.5 && j2 === 0) ok(`Jaccard 相似度（${j1.toFixed(2)} > ${j2}）`)
else bad(`Jaccard 不对：${j1} / ${j2}`)

eq(T.shortHash('abc'), T.shortHash('abc'), '短哈希稳定')
if (T.shortHash('abc') !== T.shortHash('abd')) ok('不同文本哈希不同')
else bad('不同文本哈希撞了')

/* ── P4.4 去 AI 味（2026-11-09） ── */
{
  const a = T.humanize('**你好呀**，今天过得怎么样？')
  eq(a, '你好呀，今天过得怎么样？', 'humanize 去掉 Markdown 粗体')
  const b = T.humanize('作为一个AI语言模型，我不能这么说话。')
  if (!/AI|语言模型/.test(b)) ok('humanize 删掉 AI 自称')
  else bad('humanize 没删掉 AI 自称：' + b)
  const c = T.humanize('总的来说，今天挺开心的。希望对你有帮助！')
  if (!/总的来说|希望对你有帮助/.test(c)) ok('humanize 删掉客服套话')
  else bad('humanize 没删套话：' + c)
  const long = '好'.repeat(30) + '。' + '后面还有很多很多内容。'.repeat(20)
  const d = T.humanize(long, { maxChars: 60 })
  if (d.length <= 61 && d.endsWith('。')) ok('humanize 超长按句末截断')
  else bad('humanize 截断不对：len=' + d.length + ' tail=' + d.slice(-3))
  eq(T.humanize('嗯，我在呢。'), '嗯，我在呢。', 'humanize 正常句子不动')
  eq(T.humanize(''), '', 'humanize 空输入返回空')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) { console.log('有失败项 —— 文本检索没守住。'); process.exit(1) }
console.log('轻量中文检索全过 ✅')
process.exit(0)
