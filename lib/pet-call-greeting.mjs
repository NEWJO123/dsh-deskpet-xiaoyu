// lib/pet-call-greeting.mjs —— 豆包通话的接通开场白（纯函数，可单测）
// ============================================================================
// 主人 2026-11-20：「人格模式是否跟所有模式联动了」
// 原来这里写死一句「豆包，我接通啦，我们聊聊天吧～」——只有这一句，换谁都是它。
//
// 现在的顺序：
//   ① 人格文件 lines.call_greet（内置五个人格和自定义角色台词包都有）
//   ② 人格文件 lines.chat_greet（老档案没写 call_greet 时的兼容）
//   ③ 按 speech.tone 给一句兜底（不让任何人格哑掉）
// 不调模型、不 append 历史，接通那一秒就能说。
// ============================================================================

const TONE_FALLBACK = {
  gentle: '我接通啦，我们聊聊天吧～',
  sharp: '接通了。说吧',
  energetic: '接通啦！',
  dry: '通了。说吧',
}

/**
 * @param {object} persona 人格档案（loadPersona 的返回值）
 * @param {string} peer 对方昵称（豆包）
 * @param {() => number} rng 可注入随机数（测试用）
 * @returns {string}
 */
export function callGreetingFor(persona, peer = '豆包', rng = Math.random) {
  const p = persona && typeof persona === 'object' ? persona : {}
  const who = String(peer || '豆包')
  const pick = (arr) => {
    if (!Array.isArray(arr) || !arr.length) return ''
    const i = Math.max(0, Math.min(arr.length - 1, Math.floor(Number(rng()) * arr.length) || 0))
    return String(arr[i] || '').trim()
  }
  const tone = String((p.speech && p.speech.tone) || 'gentle')
  const line = pick(p.lines && p.lines.call_greet)
    || pick(p.lines && p.lines.chat_greet)
    || TONE_FALLBACK[tone]
    || TONE_FALLBACK.gentle
  return `${who}，${line}`
}

export default { callGreetingFor }
