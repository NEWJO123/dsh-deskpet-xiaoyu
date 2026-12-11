/**
 * tools/pet-movie-voice-test.mjs
 * ============================================================================
 * 小鱼化（加分项）的规则闸：
 *   ① 改写必须保住原句里的具体东西，否则丢弃（宁可安静，不许云里雾里）
 *   ② 解析容忍围栏 / 数组 / 多余文字
 *   ③ 后台异步、并发只有一条；失败不抛、不阻塞
 *
 * 用法：node tools/pet-movie-voice-test.mjs
 */
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, join } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const V = await import(pathToFileURL(join(root, 'lib', 'pet-movie-voice.mjs')).href)

let pass = 0
let fail = 0
const check = (ok, label) => {
  if (ok) { pass++; console.log('  ✅ ' + label) }
  else { fail++; console.log('  ❌ ' + label) }
}

/* ① 保住具体东西 */
console.log('── ① 改写必须落在原句的具体东西上 ──')
{
  check(V.keepsAnchor('这猫比狗有出息', '这猫确实比狗会来事'), '保住「猫/狗」的改写放行')
  check(V.keepsAnchor('她穿白色衬衫', '白衬衫真好看，我也想要'), '保住「衬衫/白色」的改写放行')
  check(!V.keepsAnchor('这猫比狗有出息', '好可爱呀'), '换成空泛的词一律丢弃')
  check(!V.keepsAnchor('她穿白色衬衫', '氛围感拉满了'), '空词一律丢弃')
  check(!V.keepsAnchor('这猫比狗有出息', ''), '空串丢弃')
  check(!V.keepsAnchor('这猫比狗有出息', '这句话特别特别特别长'.repeat(3)), '太长丢弃')
  check(V.keepsAnchor('好耶', '好耶！'), '原句本身没具体词时不强制')
  const toks = V.anchorTokensOf('红色跑车开过桥')
  check(toks.has('红色') && toks.has('跑车') && toks.has('过桥'), '中文 2 字片段能切出来')
  /* ⭐ 2026-11-22 主人：「你确定现在的弹幕是小鱼发的？」
   *   只删字/加「～」的假改写不算小鱼，必须挡掉。 */
  check(V.tooCloseToOriginal('我有5090我不急', '我有5090不急～'), '只删字加语气词判成复读')
  check(V.tooCloseToOriginal('xsx二手的', 'XSX买二手的'), '只补一个字判成近复读')
  check(!V.tooCloseToOriginal('xsx二手的', '二手XSX也能跑起来嘛～'), '真正换了说法放行')
  check(!V.hasVoiceFlavor('XSX买二手的'), '观众原句没有小鱼味')
  check(V.hasVoiceFlavor('二手XSX也能跑起来嘛～'), '有小鱼语气才算她的')
  check(V.voicePersona({ name: 'INFP · 治愈小鱼', live: { selfName: '小鱼' }, chat_style: '软软的' }).name === '小鱼', '人格名取 live.selfName，不拿面板长名')
}

/* ② 解析 */
console.log('')
console.log('── ② 模型回复解析：围栏/数组/多余文字都要接住 ──')
{
  const a = V.parseVoiceReply('{"lines":[{"i":0,"text":"这猫真会挑地方"},{"i":2,"text":"白衬衫好看"}]}')
  check(a.ok && a.lines.length === 2 && a.lines[0].i === 0, '标准 JSON 能解析')
  const b = V.parseVoiceReply('好的，这是改写：\n```json\n{"lines":[{"i":1,"text":"这狗真会来事"}]}\n```\n希望你喜欢')
  check(b.ok && b.lines[0].text === '这狗真会来事', '围栏 + 前后废话能解析')
  const c = V.parseVoiceReply('[{"i":3,"text":"红车开过去了"}]')
  check(c.ok && c.lines[0].i === 3, '纯数组也能解析')
  const d = V.parseVoiceReply('模型没按格式回')
  check(!d.ok, '乱回判失败（不硬猜）')
}

/* ③ 问题里必须写清规矩 */
console.log('')
console.log('── ③ 给模型的规矩写清楚了 ──')
{
  const q = V.buildVoiceQuestion([{ index: 0, text: '这猫比狗有出息' }], { name: '小鱼' })
  check(/必须提到原句里那个具体的东西/.test(q), '要求保留具体东西')
  check(/纯打卡 \/ 广告/.test(q) || /广告/.test(q), '要求跳过广告/打卡')
  check(/"i":0/.test(q), '输出格式给了 JSON 示例')
  const sys = V.buildVoiceSystem({ name: '小鱼', chat_style: '短句、爱撒娇' })
  check(/禁止「啊这」/.test(sys), 'system 里明确禁空词')
  check(/只描述你\*\*确实看到\/听到\*\*的东西/.test(sys), 'system 里要求不编')
}

/* ④ 改写器：后台、并发一条、失败不抛 */
console.log('')
console.log('── ④ 改写器：后台跑、并发只有一条、失败不阻塞 ──')
{
  const v2 = V.createVoiceRewriter({ persona: () => ({ name: '小鱼' }), log: () => {} })
  let release2 = null
  const ask = async () => {
    await new Promise((r) => { release2 = r })
    return { say: JSON.stringify({ lines: [{ i: 0, text: '这猫确实比狗会来事' }, { i: 1, text: '好可爱呀' }] }) }
  }
  const ok1 = v2.request({ id: 'm1', items: [{ index: 0, text: '这猫比狗有出息' }, { index: 1, text: '这狗真会来事' }], askModel: ask })
  const ok2 = v2.request({ id: 'm1', items: [{ index: 2, text: '红车开过桥' }], askModel: ask })
  check(ok1 === true, '第一条请求发起')
  check(ok2 === false, '还在跑时不发第二条（并发只有一条）')
  await new Promise((r) => setTimeout(r, 10))
  check(typeof release2 === 'function', '模型真的被调用了')
  if (release2) release2()
  await new Promise((r) => setTimeout(r, 10))
  const info = v2.info('m1')
  check(info.rewritten === 1, `只有保住具体东西的 1 条被采用（采用 ${info.rewritten} 条）`)
  check(info.failed >= 1, '跑题的那条被记成丢弃')
  check(v2.textFor('m1', 0) === '这猫确实比狗会来事', '采用的那条能按流下标取回')
  check(v2.textFor('m1', 1) === '', '被丢弃的那条取不到（不会拿原话冒充）')
  check(v2.textFor('m2', 0) === '', '别的片取不到（不串片）')

  /* 模型偷懒把观众原句原样/近原样吐回来：一条都不许进队列。 */
  const v4 = V.createVoiceRewriter({ persona: () => ({ name: '小鱼' }), log: () => {} })
  v4.request({
    id: 'm4',
    items: [{ index: 0, text: '我有5090我不急' }, { index: 1, text: '新西兰人狂喜' }],
    askModel: async () => ({ say: JSON.stringify({ lines: [{ i: 0, text: '我有5090不急～' }, { i: 1, text: '新西兰人狂喜' }] }) }),
  })
  await new Promise((r) => setTimeout(r, 10))
  const i4 = v4.info('m4')
  check(i4.rewritten === 0 && i4.rawCopies >= 2, `复读原句全丢（rawCopies=${i4.rawCopies}）`)

  /* 推理模型偶尔空回：补一次「只输出 JSON」，不能整段没词。 */
  const v5 = V.createVoiceRewriter({ persona: () => ({ name: '小鱼' }), log: () => {} })
  let calls5 = 0
  v5.request({
    id: 'm5',
    items: [{ index: 0, text: '这猫比狗有出息' }, { index: 1, text: '红车开过桥' }],
    askModel: async () => {
      calls5++
      if (calls5 === 1) return { say: '' }
      return { say: JSON.stringify({ lines: [{ i: 0, text: '这猫确实比狗会来事' }, { i: 1, text: '桥上一辆红车，好拉风呀' }] }) }
    },
  })
  await new Promise((r) => setTimeout(r, 20))
  const i5 = v5.info('m5')
  check(i5.retried === 1 && i5.rewritten === 2, `空回自动补一次（retried=${i5.retried}，采用 ${i5.rewritten} 条）`)

  /* 失败：不抛、状态里看得见 */
  const v3 = V.createVoiceRewriter({ persona: () => ({ name: '小鱼' }), log: () => {} })
  v3.request({ id: 'm3', items: [{ index: 0, text: '这猫比狗有出息' }, { index: 1, text: '红车开过桥' }], askModel: async () => { throw new Error('模型挂了') } })
  await new Promise((r) => setTimeout(r, 10))
  const i3 = v3.info('m3')
  check(i3.failed >= 1 && /模型挂了/.test(i3.lastError), '模型失败不抛异常，状态里能看到原因')
  check(i3.inFlight === false, '失败后能继续排下一批')
}

/* ⭐ 2026-11-22：模型只回一半时，没回的必须继续补，不能永远沉底。 */
console.log('')
console.log('── ⑤ 漏句回归：模型回一半，剩下的下一批继续补 ──')
{
  const v6 = V.createVoiceRewriter({ persona: () => ({ name: '小鱼' }), log: () => {} })
  const items = Array.from({ length: 40 }, (_, i) => ({
    index: i,
    text: `小橘猫在窗台上第${i}次`,
  }))
  let calls6 = 0
  let maxAsked = 0
  const askHalf = async ({ text }) => {
    calls6 += 1
    const asked = [...String(text || '').matchAll(/^(\d+)\. (.+)$/gm)]
      .map((m) => ({ i: Number(m[1]), text: m[2] }))
    maxAsked = Math.max(maxAsked, asked.length)
    const half = asked.slice(0, Math.max(1, Math.ceil(asked.length / 2)))
    return {
      say: JSON.stringify({
        lines: half.map((x) => ({ i: x.i, text: `看到${x.text.slice(0, 2)}，我有点好奇呀` })),
      }),
    }
  }
  for (let round = 0; round < 12; round++) {
    v6.request({ id: 'm6', items, askModel: askHalf })
    await new Promise((r) => setTimeout(r, 20))
    if (v6.info('m6').pending === 0) break
  }
  const i6 = v6.info('m6')
  check(i6.rewritten === 40, `40 条全部补回来（采用 ${i6.rewritten} 条）`)
  check(i6.pending === 0, `没有永远沉底的句子（pending=${i6.pending}）`)
  check(i6.dropped === 0, `没有误判成永久丢弃（dropped=${i6.dropped}）`)
  check(maxAsked <= 28, `一次最多请求 28 条（实际 ${maxAsked} 条）`)
  check(calls6 >= 2, `模型回一半时确实补了多批（${calls6} 批）`)
  check(items.every((x) => Boolean(v6.textFor('m6', x.index))), '每一条都能按流下标取回')
}

/* ⭐ 2026-11-22：片尾只剩一条也要请求，不能因为 <2 永远不补。 */
console.log('')
console.log('── ⑥ 片尾最后一条也要补 ──')
{
  const v7 = V.createVoiceRewriter({ persona: () => ({ name: '小鱼' }), log: () => {} })
  let called7 = 0
  const ok7 = v7.request({
    id: 'tail', items: [{ index: 999, text: '最后一秒有一只橘猫跑过去' }],
    askModel: async ({ text }) => {
      called7 += 1
      const m = String(text || '').match(/^(\d+)\. /m)
      return { say: JSON.stringify({ lines: [{ i: Number(m?.[1] || 999), text: '橘猫跑过去，我有点舍不得呀' }] }) }
    },
  })
  check(ok7 === true, '只剩一条也发起请求（旧版 <2 会拒绝）')
  await new Promise((r) => setTimeout(r, 20))
  check(called7 === 1 && Boolean(v7.textFor('tail', 999)), '最后一条真的被改写出来了')
}

console.log('')
console.log(`结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
