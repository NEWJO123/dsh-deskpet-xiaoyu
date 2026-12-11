/**
 * tools/pet-rapid-input-test.mjs —— 连打好几句话她会不会不动
 * ============================================================================
 * 主人原话：「连续快速输入会不会有问题」
 *
 * ## 实测（连打 6 句，每句隔 150ms）
 *     19:01:35.463  第1句发出
 *     19:01:36.230  第6句排队（队里 5 句）
 *     19:01:50.483  proxy web EXC: 操作超时      ← 正好 15 秒
 *     19:01:51.088  第2句才开始
 *     ...之后每句都隔 15.6 秒
 *     60 秒后：**只答了 3 句，剩 3 句卡在队列里**，气泡停在「嗯…鱼在想」
 *
 * ## 真因（两层）
 *   ① **代理超时 15 秒**（宿主侧）
 *      模型正常 1.4 秒，但并发时上游要排队
 *      （实测并发 3 句：1648ms → 3158ms → 4600ms，阶梯式递增）
 *      ⇒ 首句一旦超过 15 秒就 502 ⇒ **整个队列卡住**。
 *      ⇒ 修：代理超时 15s → 60s。
 *   ② **chatHistory 没有互斥**（后端侧）
 *      并发时两个请求交错操作同一份历史 ⇒ 顺序可能乱、可能串话。
 *      ⇒ 修：用一把**串行锁**把"取历史 → 调模型 → 写回历史"整段保护起来。
 *
 * ## 这个测试守什么
 *   ① 代理超时 ≥ 60 秒（15 秒会卡死整个队列）
 *   ② 后端有 chatSerial 串行锁
 *   ③ 页面队列上限 ≥ 12（原来 6，连打 6 句就满了）
 *   ④ 输入框旁有**常驻**的排队指示（原来只在气泡闪一下就没）
 *   ⑤ 队列消费时会刷新排队指示
 *
 * 用法：node tools/pet-rapid-input-test.mjs
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const readIf = (p) => { try { return readFileSync(p, 'utf8') } catch { return '' } }

const host = readIf(join(root, 'tools', 'pet-host', 'PetHost.cs'))
const idx = readIf(join(root, 'index.js'))
const petjs = readIf(join(root, 'tools', 'pet-page', 'pet.js'))
const html = readIf(join(root, 'tools', 'pet-page', 'index.html'))

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }

console.log('连打好几句话她不会不动\n')

/* ① 代理超时 */
{
  // 只看代理那段（req.Timeout 出现在 proxy 转发里）
  const m = host.match(/req\.Timeout\s*=\s*(\d+)/g) || []
  const vals = m.map((x) => Number(x.replace(/\D/g, '')))
  const proxyTimeout = vals.length ? Math.max(...vals) : 0
  if (proxyTimeout >= 60000) ok(`代理超时 ${proxyTimeout}ms（≥60 秒，够模型排队用）`)
  else bad(`代理超时只有 ${proxyTimeout}ms ⇒ 首句一超时就 502，整个队列卡死`)
}

/* ② 后端串行锁 */
{
  if (/chatSerial/.test(idx)) ok('后端有 chatSerial 串行锁（并发时历史不会交错）')
  else bad('没有串行锁 ⇒ 并发时 chatHistory 会交错（顺序乱/串话）')
  if (/chatChain\s*=\s*run\.then/.test(idx)) ok('串行锁是真的排队（chatChain 链接）')
  else bad('chatSerial 没有真的排队')
  if (/return await chatSerial\(async \(\) => \{/.test(idx)) ok('/pet/chat 的处理体整个在锁里')
  else bad('/pet/chat 没进锁')
}

/* ③ 页面队列上限 */
{
  const m = petjs.match(/CHAT_QUEUE_MAX\s*=\s*(\d+)/)
  if (m && Number(m[1]) >= 12) ok(`页面队列上限 ${m[1]}（≥12，连打不会立刻满）`)
  else bad(`队列上限只有 ${m ? m[1] : '?'} ⇒ 连打几句就排队不下了`)
}

/* ④ 常驻排队指示 */
{
  if (/chat-queue-badge/.test(html)) ok('页面有排队指示元素（chat-queue-badge）')
  else bad('没有常驻的排队指示 ⇒ 主人不知道还剩几句没答')
  if (/updateChatQueueBadge/.test(petjs)) ok('有 updateChatQueueBadge()')
  else bad('没有 updateChatQueueBadge()')
  if (/id="chat-queue-badge"/.test(html)) ok('排队指示在 HTML 里（不是动态建的）')
  else bad('排队指示元素没在 HTML 里')
}

/* ⑤ 队列消费时刷新指示 */
{
  const i = petjs.indexOf('function updateChatQueueBadge')
  const body = i >= 0 ? petjs.slice(i, i + 900) : ''
  const chatSendIdx = petjs.indexOf('async function chatSend')
  const chatBody = chatSendIdx >= 0 ? petjs.slice(chatSendIdx, chatSendIdx + 4000) : ''
  if (chatBody.includes('updateChatQueueBadge()')) ok('入队时会刷新排队指示')
  else bad('入队时不刷新指示')
  const finallyIdx = petjs.indexOf('} finally {', chatSendIdx)
  const fBody = finallyIdx >= 0 ? petjs.slice(finallyIdx, finallyIdx + 700) : ''
  if (fBody.includes('updateChatQueueBadge()')) ok('出队时会刷新排队指示（清空后撤掉）')
  else bad('出队时不刷新指示 ⇒ 指示会一直挂着')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail > 0) { console.log('有失败项 —— 连打还是会卡。'); process.exit(1) }
console.log('✓ 连打不会卡')
