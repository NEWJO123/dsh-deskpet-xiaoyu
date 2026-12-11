/**
 * tools/pet-movie-smart-test.mjs —— 电影智能弹幕纯逻辑（离线）
 * 守：事件记忆 / T0 级联 / 动态说话时机 / ComVi 编排 / 防剧透 / 单帧基线对比 / T2 解析。
 */
import {
  createEventMemory, eventsFromIndex, classifyT0Sample, nextSpeakAt,
  selectDanmaku, compareTagPredictions, formForEvent, isShieldEvent,
  normalizeDanmakuList, spoilerSafe,
} from '../lib/pet-movie-smart.mjs'
import { buildT2System, parseT2Json } from '../lib/pet-movie-t2.mjs'

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => { if (v) ok(m); else bad(m); return Boolean(v) }

console.log('电影智能弹幕纯逻辑\n')

/* ── 1. 索引 → 事件 ── */
{
  const index = {
    segments: [
      { i: 0, t0: 0, t1: 20, kind: 'normal', label: '', note: '' },
      { i: 1, t0: 20, t1: 40, kind: 'dark', label: '暗巷', note: '' },
      { i: 2, t0: 40, t1: 45, kind: 'dark', label: '', note: '' },
      { i: 3, t0: 45, t1: 60, kind: 'dense', label: '', note: '' },
      { i: 4, t0: 60, t1: 90, kind: 'quiet', label: '', note: '' },
    ],
  }
  const evs = eventsFromIndex(index)
  check(evs.length === 4, '索引段：相邻同 kind 合并成 4 个事件')
  check(evs[1].type === 'dark' && evs[1].t0 === 20 && evs[1].t1 === 45, '暗段合并范围正确')
  check(evs[2].type === 'action', 'dense 映射成 action')
  check(evs[3].type === 'quiet' && evs[3].importance < 0.2, 'quiet 事件重要度低')
}

/* ── 2. 事件记忆固定预算 ── */
{
  const mem = createEventMemory({ maxActive: 3, recentSec: 60, maxHistory: 10 })
  mem.ingest([
    { id: 'a', type: 'scene', t0: 0, t1: 10 },
    { id: 'b', type: 'dark', t0: 10, t1: 20 },
    { id: 'c', type: 'action', t0: 20, t1: 30 },
  ], 0)
  check(mem.snapshot(15).current?.id === 'b', '事件记忆：当前事件正确')
  const snap = mem.snapshot(15)
  check(snap.recent.length === 1 && snap.recent[0].id === 'a', '事件记忆：最近窗口保留已完成事件')
  mem.ingest([{ id: 'd', type: 'loud', t0: 30, t1: 40 }], 0)
  const s2 = mem.snapshot(35)
  check(s2.events.length <= 3, '事件记忆：活跃事件不超过固定预算')
  check(s2.history >= 1, '事件记忆：超预算事件压进历史')
  const merged = mem.mergeT2('d', { tags: ['loud'], confidence: 0.9, evidence: '响', danmaku: [{ text: '好响' }] }, 100)
  check(merged && merged.tags.includes('loud') && merged.t2At === 100, '事件记忆：T2 结果可合并')
}

/* ── 3. T0 本地级联 ── */
{
  const dark = classifyT0Sample({ luma: 20, darkRatio: 0.6, at: 10 })
  check(dark.ok && dark.type === 'dark' && dark.confidence > 0.6, 'T0：暗画面识别为 dark')
  const loud = classifyT0Sample({ rms: -8, at: 12 })
  check(loud.ok && loud.type === 'loud', 'T0：高音量识别为 loud')
  const cut = classifyT0Sample({ cutRate: 0.6, at: 13 })
  check(cut.ok && cut.type === 'action', 'T0：快切识别为 action')
  const quiet = classifyT0Sample({ luma: 120, rms: -50, cutRate: 0.02, at: 14 })
  check(quiet.ok === false, 'T0：普通画面不硬造事件')
}

/* ── 4. 动态说话时机 ── */
{
  const t0 = nextSpeakAt({ at: 1000, lastAt: 1000, lastText: '你好', event: { type: 'normal' }, baseGapSec: 3 })
  const t1 = nextSpeakAt({ at: 1000, lastAt: 1000, lastText: '这是一条稍微长一点的弹幕内容', event: { type: 'normal' }, baseGapSec: 3 })
  const t2 = nextSpeakAt({ at: 1000, lastAt: 1000, lastText: '你好', event: { type: 'quiet' }, baseGapSec: 3 })
  const t3 = nextSpeakAt({ at: 1000, lastAt: 1000, lastText: '你好', event: { type: 'loud' }, baseGapSec: 3 })
  check(t1 > t0, '动态时机：长句比短句多等')
  check(t2 > t0, '动态时机：安静段冷却更长')
  check(t3 < t2, '动态时机：高能事件冷却更短')
  check(t0 >= 3000, '动态时机：至少等上一句读完')
}

/* ── 5. ComVi 编排 / 防剧透 ── */
{
  const ev = { id: 'ev1', type: 'dark', tags: ['horror'], importance: 0.8 }
  const context = { at: 15, currentEvent: ev, recentEvents: [], shownTexts: [] }
  const future = { text: '接下来要出事', eventId: 'ev1', eventType: 'dark', visibleFrom: 20, visibleTo: 30 }
  const good = { text: '这段有点不敢看', eventId: 'ev1', eventType: 'dark', visibleFrom: 14, visibleTo: 18 }
  const repeat = { text: '这段有点不敢看', eventId: 'ev1', eventType: 'dark', visibleFrom: 14, visibleTo: 18 }
  check(spoilerSafe('这段有点不敢看') === true, '防剧透：正常弹幕通过')
  check(spoilerSafe('接下来就是结局了') === false, '防剧透：剧透词被拦')
  check(selectDanmaku([future], context, 1).length === 0, 'ComVi：未来事件不提前显示')
  const picked = selectDanmaku([future, good, repeat], context, 2)
  check(picked.length === 1 && picked[0].text === good.text, 'ComVi：只选一条且去重')
  const picked2 = selectDanmaku([good], { ...context, shownTexts: ['这段有点不敢看'] }, 1)
  check(picked2.length === 0, 'ComVi：已经说过的同文不再选')
}

/* ── 6. 形式 / 护体 / 归一化 ── */
{
  check(formForEvent({ type: 'dark' }) === 'pop', '形式：恐怖/暗段默认弹出')
  check(formForEvent({ type: 'quiet' }) === 'bottom', '形式：安静段默认底部固定')
  check(isShieldEvent({ type: 'dark', tags: ['horror'], importance: 0.8 }, { shieldOn: true }) === true, '护体：恐怖事件触发')
  check(isShieldEvent({ type: 'scene', importance: 0.8 }, { shieldOn: true }) === false, '护体：普通事件不触发')
  const list = normalizeDanmakuList([{ text: '好家伙', form: 'pop', tOffset: 1 }], { id: 'ev1', type: 'dark', t0: 10, t1: 20 }, 10)
  check(list.length === 1 && list[0].form === 'pop' && list[0].visibleFrom === 11, '弹幕归一化：时间和形式正确')
}

/* ── 7. 单帧基线对比 ── */
{
  const r = compareTagPredictions(['dark', 'loud'], ['dark'], ['dark', 'loud'])
  check(r.baseline.recall === 0.5 && r.smart.recall === 1, '基线对比：三帧/事件链召回更高')
  check(r.liftF1 > 0, '基线对比：F1 有提升')
}

/* ── 8. T2 JSON 解析 ── */
{
  const text = '```json\n' + JSON.stringify({
    scene: '暗巷', action: '角色回头', mood: '紧张', tags: ['horror', 'dark'],
    importance: 0.8, confidence: 0.9, evidence: '画面右侧黑影',
    danmaku: [{ text: '别回头啊', form: 'pop', tOffset: 1 }, { text: '接下来要出事', form: 'scroll', tOffset: 2 }],
    effect: { type: 'blood', intensity: 0.7 }, spoilerRisk: 'none',
  }) + '\n```'
  const r = parseT2Json(text, { event: { id: 'ev1', type: 'dark', t0: 10, t1: 20 }, at: 10 })
  check(r.ok && r.tags.includes('horror') && r.tags.includes('dark'), 'T2：标签解析')
  check(r.danmaku.length === 1 && r.danmaku[0].text === '别回头啊', 'T2：剧透候选被过滤')
  check(r.effect.type === 'blood' && r.effect.intensity === 0.7, 'T2：特效解析')
  check(parseT2Json('不是 JSON').ok === false, 'T2：坏 JSON 如实失败')
}

/* ── 9. T2 作品信息校正 ── */
{
  const sys = buildT2System({ name: '小鱼' }, { work: { title: 'iPad mini 8 评测：为什么没有高刷新率？', creator: '钟文泽' } })
  check(sys.includes('iPad mini 8') && sys.includes('钟文泽'), 'T2 system：作品标题/发布者进入画面理解')
  check(sys.includes('不能拿它编画面'), 'T2 system：文字信息只校正，不拿来编画面')
  check(sys.includes('【屏幕上的你】') && sys.includes('不是视频里的角色'), 'T2 system：桌宠自己的形象不能当成视频路人')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
