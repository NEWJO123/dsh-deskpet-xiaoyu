/**
 * tools/pet-memory-test.mjs —— 统一记忆（L3）的离线单测
 * ============================================================================
 * 方向纠正后点名的缺口：之前 sessions/<天>.jsonl 是**只写不读**的日志。
 * 这个测试守的是"记忆真的被用"：
 *   ① 连续上下文：看两次，第二次的简报里有第一次的内容
 *   ② 跨会话：新实例（=插件重载）从磁盘回放，她还记得
 *   ③ 跨窗口/应用：认过的窗口有笔记，下次直接"认识"
 *   ④ 分层：观察流滚动覆盖（不会把每张截图都攒成长期记忆）
 *   ⑤ 容量与过期：LRU 上限、14 天 TTL
 *
 * 全部离线。用法：node tools/pet-memory-test.mjs
 */
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }
const eq = (got, want, m) => (JSON.stringify(got) === JSON.stringify(want)
  ? ok(`${m}（${JSON.stringify(got)}）`)
  : bad(`${m}：期望 ${JSON.stringify(want)}，实际 ${JSON.stringify(got)}`))

const M = await import(pathToFileURL(join(root, 'lib', 'pet-memory.mjs')).href)

console.log('统一记忆（离线）\n')

console.log('1. 纯函数')
{
  const k1 = M.sceneSlot('video:potplayer:咒怨')
  const k2 = M.sceneSlot('video:potplayer:咒怨')
  eq(k1, k2, '同一个场景键 ⇒ 同一个槽位（跨会话才接得上）')
  const s = M.mergeLook(null, { key: 'k', summary: '在看片', activity: '看电影', confidence: 0.8 }, 1000)
  eq([s.observations, s.lastActivity], [1, '看电影'], '第一次观察并进空记录')
  const s2 = M.mergeLook(s, { key: 'k', summary: '片头完了', activity: '看电影', confidence: 0.8 }, 2000)
  eq(s2.observations, 2, '第二次观察累加')
  eq(s2.recent.length, 2, '观察流两条')
  eq(s2.facts.length, 1, '相同的 activity 去重 ⇒ 事实只记一条')
  const s3 = M.mergeLook(s2, { key: 'k', summary: '开始放恐怖段了', activity: '看恐怖片', confidence: 0.8 }, 3000)
  eq(s3.facts.length, 2, 'activity 变了 ⇒ 新事实')
  eq(s3.lastSummary, '开始放恐怖段了', 'lastSummary 跟到最新')

  /* 观察流封顶：不会把每张截图都攒成长期记忆 */
  let s4 = s3
  for (let i = 0; i < 10; i++) s4 = M.mergeLook(s4, { key: 'k', summary: '第' + i + '帧', activity: '看电影', confidence: 0.8 }, 4000 + i)
  eq(s4.recent.length, 6, '观察流最多 6 条（滚动覆盖，不是无限攒）')

  const brief = M.sceneBriefOf(s4)
  if (brief && brief.summaries.length >= 3 && brief.summaries.some((x) => x.includes('第9帧'))) ok('简报带最近的观察（连续上下文的来源）')
  else bad('简报没带最近观察：' + JSON.stringify(brief).slice(0, 120))
  if (brief.facts.some((f) => f.includes('看电影'))) ok('简报带场景事实')
  else bad('简报没带事实')

  /* 没有记忆 ⇒ null（不编） */
  eq(M.sceneBriefOf(null), null, '没记录 ⇒ null')
  eq(M.sceneBriefOf({ key: 'k' }), null, '空记录 ⇒ null')

  /* LRU/TTL */
  const pruned = M.pruneScenes({
    a: { lastSeen: 900 }, b: { lastSeen: 500 }, c: { lastSeen: 100 },
  }, 1000, 2, 10000)
  eq(Object.keys(pruned), ['a', 'b'], 'LRU：留最近用的，丢最旧的')
  const expired = M.pruneScenes({ a: { lastSeen: 100 } }, 99999, 40, 1000)
  eq(Object.keys(expired), [], '14 天没见 ⇒ 过期')
}

console.log('\n2. 真实例（连续上下文 + 跨会话）')
{
  const dir = mkdtempSync(join(tmpdir(), 'deskpet-mem-'))
  /* 会话 1：看两次 */
  const m1 = M.createMemory({ stateDir: dir, log: () => {}, now: () => 1000 })
  m1.recordLook('video:potplayer:咒怨', { summary: '走廊里有人影', activity: '在看恐怖片', confidence: 0.8, appId: 'video.potplayer', title: '咒怨' })
  m1.recordLook('video:potplayer:咒怨', { summary: '她躲进了衣柜', activity: '在看恐怖片', confidence: 0.85, appId: 'video.potplayer', title: '咒怨' })
  const b1 = m1.getSceneBrief('video:potplayer:咒怨')
  if (b1 && b1.lastSummary === '她躲进了衣柜') ok('同一次会话内，第二次带着第一次的记录')
  else bad('会话内连续性断了：' + JSON.stringify(b1))

  /* 会话 2（= 插件重载后的她）：同一份磁盘 */
  const m2 = M.createMemory({ stateDir: dir, log: () => {}, now: () => 9000 })
  const b2 = m2.getSceneBrief('video:potplayer:咒怨')
  if (b2 && b2.observations === 2 && b2.lastSummary === '她躲进了衣柜') ok('**跨会话**：重载后她还记得这个场景看过 2 次')
  else bad('跨会话记忆丢了：' + JSON.stringify(b2))
  if (b2 && b2.lastActivity === '在看恐怖片') ok('主人在做什么（activity）也记住了')
  else bad('activity 没记住')

  /* 认识的软件：应用笔记 */
  m2.noteApp('clashverge', 'Clash Verge', '代理工具，主人在切换节点')
  const m3 = M.createMemory({ stateDir: dir, log: () => {}, now: () => 9500 })
  const app = m3.getApp('clashverge', 'Clash Verge')
  if (app && String(app.what).includes('代理')) ok('**认识的软件**跨会话记住：' + app.what)
  else bad('应用笔记丢了')

  /* 记忆里不许有截图 */
  const raw = readFileSync(join(dir, 'memory', 'scenes.json'), 'utf8')
  if (!/base64|data:image|\.jpe?g/i.test(raw)) ok('场景记忆里**没有截图**（只有文字与数字）')
  else bad('场景记忆混进了图片数据')

  rmSync(dir, { recursive: true, force: true })
}

console.log('\n3. 接线（记忆要真的被用）')
{
  const per = (await import('node:fs')).readFileSync(join(root, 'lib', 'pet-perceive.mjs'), 'utf8')
  if (/deps\.memory\.getSceneBrief/.test(per)) ok('perceiver 看之前先取场景记忆（写好不用 = 白写）')
  else bad('perceiver 没读记忆')
  if (/deps\.memory\.recordLook/.test(per)) ok('看完之后真的记了一笔')
  else bad('看完没有记录')
  if (/memoryLine/.test(per) && /你记得的事/.test(per)) ok('记忆以【你记得的事】进了给模型的问题（不是只存不用）')
  else bad('记忆没有进 prompt')
  if (/deps\.memory\.noteApp/.test(per)) ok('没指纹的窗口会记应用笔记（下次认识它）')
  else bad('应用学习没接上')
  const idx = (await import('node:fs')).readFileSync(join(root, 'index.js'), 'utf8')
  if (/createMemory\(/.test(idx) && /memory,/.test(idx)) ok('index.js 建了记忆并传给 perceiver')
  else bad('记忆没接进 index.js')
  /* worth_saying：主动开口从定时器转向事件驱动 */
  if (/worthFloor/.test(per) && /worth >= worthFloor\(\)/.test(per)) ok('开口要过"值得说"门槛（模型自己判断 + 人格修正）')
  else bad('没有 worth 门槛 —— 还是定时器到点就说')
  if (/personaMind/.test(per)) ok('人格的心智参数（chattiness）参与决策')
  else bad('人格只影响文本，不影响决策')
  const vis = (await import('node:fs')).readFileSync(join(root, 'lib', 'pet-vision.mjs'), 'utf8')
  if (/worth_saying/.test(vis) && /activity/.test(vis)) ok('视觉输出带 worth_saying 与 activity 字段')
  else bad('视觉输出缺 worth_saying/activity')
  /* 未知应用默认放行（通用理解是核心能力；授权默认 *，适配器无否决权） */
  if (/\*['"]?\)?\.extra\('volatile'/.test(idx) || /petVisionScenes: z\.string\(\)\.default\('\*'\)/.test(idx)) ok('默认授权 *（没适配过的软件也在通用理解范围内）')
  else bad('默认授权不含未知软件 —— 通用理解会瞎')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) { console.log('有失败项 —— 记忆没守住。'); process.exit(1) }
console.log('统一记忆全过 ✅')
process.exit(0)
