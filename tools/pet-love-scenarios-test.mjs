// tools/pet-love-scenarios-test.mjs —— 陪伴感改造的跨模块契约
// 不是测「某句话甜不甜」，是测所有功能有没有接同一颗心：
//   关系上下文、HEART_RULES、任务照顾句、主动闸门、聊天兜底。
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildSystem } from '../lib/pet-brain.mjs'
import { buildTaskPrompt } from '../lib/pet-agent.mjs'
import { createHeart } from '../lib/pet-heart.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
let ok = 0, bad = 0
const t = (name, cond, extra = '') => {
  if (cond) { ok++; console.log('  ✅ ' + name) } else { bad++; console.log('  ❌ ' + name + (extra ? '：' + extra : '')) }
}

console.log('【一】聊天 system 的关系层')
const sys = buildSystem({ name: '小鱼', chat_style: '软软的' }, {
  heartBrief: '你和主人认识第 3 天。他喜欢晚上写代码。',
  moodBrief: '你现在的心情是「温柔」',
  activityBrief: '主人在写代码',
  lastTalkBrief: '上次聊到他养的猫',
})
t('注入关系', /你和主人的关系/.test(sys) && /认识第 3 天/.test(sys))
t('注入情绪', /你现在的情绪/.test(sys) && /温柔/.test(sys))
t('注入当前活动', /主人现在/.test(sys) && /写代码/.test(sys))
t('注入上次聊到', /上次聊到/.test(sys) && /猫/.test(sys))
t('注入 HEART_RULES', /你怎么爱主人/.test(sys))
t('HEART_RULES 禁止功能清单', /不要列功能清单/.test(sys))
t('HEART_RULES 不卖惨', /不卖惨/.test(sys))

console.log('\n【二】任务 prompt 的关系层')
const task = buildTaskPrompt('帮主人整理桌面', { name: '小鱼' }, { heartBrief: '认识第 3 天；他喜欢晚上写代码' })
t('任务 prompt 带关系', /你和主人的关系/.test(task) && /认识第 3 天/.test(task))
t('任务 prompt 带照顾句要求', /加一句照顾/.test(task) && /别熬太晚/.test(task))
t('任务 prompt 失败要道歉', /我没弄好，别怪自己/.test(task))

console.log('\n【三】主动闸门')
const dir = mkdtempSync(join(tmpdir(), 'pet-love-'))
const heart = createHeart({
  stateDir: dir, vault: {}, log: () => { },
  now: () => new Date('2026-11-08T23:45:00+08:00').getTime(),
})
t('安静时段不主动说话', heart.shouldSpeak({ kind: 'observe' }).ok === false)
const heartDay = createHeart({
  stateDir: mkdtempSync(join(tmpdir(), 'pet-love2-')), vault: {}, log: () => { },
  now: () => new Date('2026-11-08T15:00:00+08:00').getTime(),
})
t('正常时段可以关心', heartDay.shouldSpeak({ kind: 'care', urgency: 1 }).ok === true)

console.log('\n【四】聊天兜底')
const idx = readFileSync(join(root, 'index.js'), 'utf8')
t('在吗有温暖兜底', /在呀，我在/.test(idx))
t('聊天接关系心脏', /heartCtx\.relationship/.test(idx) && /heart\?\.noteChat/.test(idx))
t('聊天前用 memRecall 召回具体记忆', /vault\.memRecall\(\{ query: q, limit: 3 \}\)/.test(idx))

console.log('\n【五】陪伴闸门接到主动弹幕')
const comp = readFileSync(join(root, 'lib', 'pet-companion.mjs'), 'utf8')
t('主动弹幕先过 heart.shouldSpeak', /heart\.shouldSpeak\?\.\(\{ kind:/.test(comp))
t('主动弹幕记录 markSpoke', /heart\?\.markSpoke\?\./.test(comp))

try { rmSync(dir, { recursive: true, force: true }) } catch { }
console.log(`\n结果：${ok} 通过 / ${bad} 失败`)
if (bad) { console.log('陪伴感链路有断点 —— 先看上面标红的。'); process.exit(1) }
console.log('陪伴感场景全过 ✅')
process.exit(0)
