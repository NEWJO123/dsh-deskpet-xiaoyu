/**
 * lib/pet-call.mjs —— 「她叫你什么 / 她叫什么」
 * ============================================================================
 * 2026-11-24 主人：
 *   「她叫你『主人』·她叫『小鱼』这一项是不是可以当成是全局默认的，
 *    然后在每个形象卡下面，有这个自定义选项」
 *
 * ## 规则（只有一个来源，不再让三套名字打架）
 *   全局默认 = persona.json 的 address / selfName
 *   形象卡   = registry 里的 callAddress / callSelfName（可选）
 *   实际生效 = 卡上填了用卡，没填用全局；两个字段**各自判断**
 *
 * ## 为什么单独一层
 *   以前名字散在 persona.json、人格 JSON 的 live.selfName、页面台词三处：
 *   面板改了全局，聊天提示词还自称「本鱼」，页面气泡还写「小鱼」。
 *   ⇒ 现在所有出口都从这里取一份合并结果；人格 JSON 里的旧 selfName
 *      只当兜底，不再压过全局/形象卡。
 *
 * 纯函数模块：只依赖 pet-persona 的 applyAddress，不碰文件/进程/HTTP。
 * ============================================================================
 */
import { applyAddress } from './pet-persona.mjs?v=7'

/** 称呼最长 12 个字（跟全局 personaStore 一致）；去掉换行/多余空白。 */
export function cleanCallName(value) {
  return Array.from(String(value ?? '')
    .replace(/[\r\n\t]+/g, '')
    .replace(/\s+/g, ' ')
    .trim())
    .slice(0, 12)
    .join('')
    .trim()
}

/**
 * 合并全局档案和一张形象卡的叫法。
 * @param {object} profile personaStore 的 profile（address / selfName）
 * @param {object} skin    registry 里的一张卡（callAddress / callSelfName）
 * @returns {{address:string,selfName:string,addressSource:'skin'|'global',selfNameSource:'skin'|'global'}}
 */
export function resolveCall(profile, skin) {
  const p = profile && typeof profile === 'object' ? profile : {}
  const s = skin && typeof skin === 'object' ? skin : {}
  const globalAddress = cleanCallName(p.address)
  const globalSelfName = cleanCallName(p.selfName) || '小鱼'
  const skinAddress = cleanCallName(s.callAddress)
  const skinSelfName = cleanCallName(s.callSelfName)
  return {
    address: skinAddress || globalAddress,
    selfName: skinSelfName || globalSelfName,
    addressSource: skinAddress ? 'skin' : 'global',
    selfNameSource: skinSelfName ? 'skin' : 'global',
  }
}

/**
 * 把「全局 + 当前形象卡」合并进一份人格文档。
 * 让聊天提示词、日记、游戏、电影等所有下游都拿到同一份 selfName/address。
 * 只动名字字段，不动人格内容。
 */
export function personaWithCall(doc, call) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return doc
  const c = call && typeof call === 'object' ? call : {}
  const selfName = cleanCallName(c.selfName)
    || cleanCallName(doc.selfName)
    || cleanCallName(doc.live && doc.live.selfName)
    || cleanCallName(doc.speech && doc.speech.selfName)
    || '小鱼'
  const address = cleanCallName(c.address)
    || cleanCallName(doc.address)
    || cleanCallName(doc.speech && doc.speech.address)
    || ''
  return {
    ...doc,
    selfName,
    address,
    live: { ...(doc.live || {}), selfName },
    speech: { ...(doc.speech || {}), selfName, address },
  }
}

/**
 * 出口统一换称呼：{userName} / 主人 → 他起的称呼；{selfName} / 旧「小鱼」→ 她现在的名字。
 * 「小鱼群 / 小鱼干 / 小鱼儿 / 小鱼虾」这类比喻不换，别把普通的鱼也改成她的名字。
 */
export function applyCallText(text, call) {
  const c = call && typeof call === 'object' ? call : {}
  let out = applyAddress(text, c)
  const name = cleanCallName(c.selfName)
  if (name && name !== '小鱼') {
    out = out.replace(/小鱼(?!群|干|儿|虾|苗|缸|塘)/g, name)
  }
  return out
}

export default { cleanCallName, resolveCall, personaWithCall, applyCallText }
