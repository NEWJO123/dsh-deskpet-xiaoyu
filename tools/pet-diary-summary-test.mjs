/**
 * tools/pet-diary-summary-test.mjs —— 「日记正文」回归
 * ============================================================================
 * 主人 2026-11-10：「日记不像是人写的，没有记录总结干嘛」
 * 守的是：
 *   ① 素材只收真实发生过的东西（事件 / 手动记 / 心事 / 聊天里他说的话 / 动手记录）
 *   ② 没素材时写"今天没什么大事，就是陪着你。"，不编
 *   ③ 缓存读写正常，同一天不会重复调模型
 *   ④ prompt 明确要求第一人称、长度随素材、不许技术词、不许编
 */
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const M = await import(pathToFileURL(join(root, 'lib', 'pet-diary-summary.mjs')).href)
const { appendFileSync } = await import('node:fs')

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => (v ? ok(m) : bad(m))

const dir = mkdtempSync(join(tmpdir(), 'pet-diary-summary-'))
const day = new Date()
const key = day.getFullYear() + '-' + String(day.getMonth() + 1).padStart(2, '0') + '-' + String(day.getDate()).padStart(2, '0')

/* 素材 */
const diaryDir = join(dir, 'pet-diary')
mkdirSync(diaryDir, { recursive: true })
appendFileSync(join(diaryDir, key + '.jsonl'), [
  JSON.stringify({ at: new Date().toISOString(), text: '赢啦！我就知道你能行！　（他游戏赢了）', star: true, kind: 'event' }),
  JSON.stringify({ at: new Date().toISOString(), text: '今天想给他煮一杯热牛奶', star: true, kind: 'manual' }),
].join('\n') + '\n', 'utf8')
const thoughtDir = join(dir, 'pet-thoughts')
mkdirSync(thoughtDir, { recursive: true })
appendFileSync(join(thoughtDir, key + '.jsonl'), JSON.stringify({ at: new Date().toISOString(), text: '他打字的样子真认真', mood: 'sweet', star: false }) + '\n', 'utf8')
/* ⭐ 2026-11-15 豆包通话落盘（pet-call/<day>.jsonl）：通话是今天真实发生的对话 */
const callDir = join(dir, 'pet-call')
mkdirSync(callDir, { recursive: true })
appendFileSync(join(callDir, key + '.jsonl'), [
  JSON.stringify({ at: Date.now(), role: 'doubao', text: '今天天气怎么样' }),
  JSON.stringify({ at: Date.now() + 1, role: 'me', text: '外面挺晴朗的，你那边呢' }),
].join('\n') + '\n', 'utf8')
const sessions = join(dir, 'sessions')
mkdirSync(sessions, { recursive: true })
appendFileSync(join(sessions, 'chat-' + key + '.jsonl'), [
  JSON.stringify({ at: Date.now(), role: 'user', content: '我今天升职了' }),
  JSON.stringify({ at: Date.now(), role: 'assistant', content: '感觉外面挺晴朗的' }),
].join('\n') + '\n', 'utf8')
const hands = join(dir, 'hands.log')
/* ⚠️ hands.log 里存的是**标准 UTC ISO**（index.js 用 new Date().toISOString()）。
   第一版这里写成 `new Date(t - tzOffset).toISOString()`（把本地时间伪装成 UTC），
   模块按本地日期分天时就会跨到第二天 ⇒ 测试假红。 */
const now = new Date()
const stamp = now.toISOString().slice(0, 23) + 'Z'
appendFileSync(hands, stamp + '  完成  3 步  →  查好啦，外面在下小雨\n', 'utf8')

const m = M.collectDayMaterials(dir, key, { sessionsDir: sessions, handsLogFile: hands })
check(m.events.length === 1 && /赢啦/.test(m.events[0].text), '收集到「他游戏赢了」事件')
check(typeof m.events[0].at === 'string' && /^\d{2}:\d{2}$/.test(m.events[0].at), '事件带 [HH:mm] 时刻（时效性：分日期防串）')
check(m.manual.length === 1, '收集到手动记的日记')
check(m.thoughts.length === 1, '收集到心事')
check(m.chat.length === 2, '收集到聊天记录')
check(m.calls.length === 2 && m.calls[0].role === 'doubao', '收集到豆包通话（含两侧对话）')
check(m.tasks.length === 1 && /完成/.test(m.tasks[0]), '收集到动手记录')
check(M.hasMaterial(m), '有素材 ⇒ 该写正文')

const prompt = M.buildSummaryPrompt({ name: '小鱼', chat_style: '软软的' }, m)
check(/第一人称/.test(prompt.system) && /50~110|100~160|150~250/.test(prompt.system), 'prompt 要求第一人称、长度随素材（1个瞬间可以写短）')
check(/不许编/.test(prompt.system) || /不许编|一个字不要写/.test(prompt.system), 'prompt 明确不许编')
check(/主人今天跟我说/.test(prompt.text), 'prompt 用「主人今天跟我说」而不是「他」')
check(!/(?<!其)他/.test(prompt.text), '日记素材里没有指代不明的「他」')
check(/今天和豆包通话/.test(prompt.text) && /豆包：今天天气怎么样/.test(prompt.text), 'prompt 带上豆包通话（真实对话进日记）')
check(!/感觉外面挺晴朗/.test(prompt.text), '她的猜测不进入日记素材')
check(/\[\d{2}:\d{2}\]/.test(prompt.text) === false, '日记 prompt 不出现 [HH:mm]（不喂具体钟点）')
check(/\[(深夜|早上|中午|下午|晚上)\]/.test(prompt.text), '素材带 [时段] 词（模型分得清时段）')
check(/日记范文/.test(prompt.system) && /四句左右/.test(prompt.system), 'prompt 带范文 + 四句骨架（文笔要求）')
check(/我一直都在/.test(prompt.system) && /不要照抄/.test(prompt.system), 'prompt 明令删套话、听不懂的话不照抄')
check(/分日期铁律/.test(prompt.system), 'prompt 有分日期铁律（旧话只能「想起」，禁现场化）')
check(/时效/.test(prompt.system), 'prompt 注入当前时段约束（21 点前禁晚安）')

const empty = M.collectDayMaterials(dir, '2000-01-01', { sessionsDir: sessions, handsLogFile: hands })
check(!M.hasMaterial(empty), '没素材 ⇒ hasMaterial=false')
const fb = M.fallbackSummary({ name: '小鱼' }, empty)
check(fb.today === '今天没什么大事，就是陪着你。', '空状态像人话，不硬编')

const rec = M.writeDiarySummary(dir, key, { today: '今天我陪他打游戏，他赢了，我比他还高兴。', did: ['陪他打了一晚上游戏'] })
check(rec && rec.today.length > 0, '总结落盘成功')
const back = M.readDiarySummary(dir, key)
check(back && back.today === rec.today && back.did.length === 1, '总结能读回来（缓存）')

/* ⭐ 2026-11-29：正文报点清洗 */
check(M.sanitizeDiaryText('00:08，主人忽然念了一句。') === '主人忽然念了一句。', '开头「00:08，」被清掉')
const clean2 = M.sanitizeDiaryText('22:24 的时候，主人问了我一句。后来 22:29 主人只回了一个「嗯」。')
check(!/\d{1,2}[:：]\d{2}/.test(clean2) && /那时候/.test(clean2) && /后来主人/.test(clean2), '句中「22:24 的时候 / 22:29」换成自然时间词')
const recTime = M.writeDiarySummary(dir, key, { today: '00:08，主人念了一句。', did: [] })
check(recTime && recTime.today === '主人念了一句。', '写盘前兜底：正文开头时间不会落盘')

rmSync(dir, { recursive: true, force: true })
console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail > 0 ? 1 : 0)
