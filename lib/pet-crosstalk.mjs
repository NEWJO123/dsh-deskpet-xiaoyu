// lib/pet-crosstalk.mjs —— 单口喜剧：只读素材 → 编段子 → 串行播
// ============================================================================
// 2026-11-08 整改（主人原话：「现在编的脱口秀不好笑啊，而且没头没尾的」）
//
// ## 三个真因（实机跑出来的，不是猜的）
//   ① prompt 里那句「只能使用素材里的标题、数据、评论；不许编造视频内容、作者、
//      数字或评论」—— 本意是防编造，但它**同时禁掉了比喻、联想、夸张**，
//      而这三样是单口的全部。结果她只能复述，你听到的是
//      「转赞比零点九八五六，全包第一」这种念数据。
//   ② 结构用的是「垫话 → 瓢把儿 → 正活 → 底」—— 那是**相声**骨架（靠捧逗
//      对话制造节奏）。单口是**一个人的逻辑推进**：观察 → 前提 → 递进 → callback。
//      你说「没头没尾」就是因为只有零散的点，没有一条线。
//   ③ 素材给的是数据（转赞比/评赞比/时长），人不会因为一个比例笑。
//      笑点全在评论区，但原来只把它当**引用**念，没当**起点**延伸。
//
// ## 现在的规矩（红线）
//   · 一个阿拉伯数字都不许出现 —— 统计一律翻译成画面
//   · 评论区是起点，不是引用
//   · 可以编比喻/联想/夸张；不许编作者、数字、评论原话、事实性陈述
//   · 结尾必须 callback 落回她自己，不许套话收尾
//   · 生成后跑笑点密度自检，不合格重写一次；硬伤还在就**不播**
//
// 素材来源只读刷B站/刷抖音插件已有的日报接口：
//   GET /api/bili-duty/report?day=YYYY-MM-DD   → { ok, day, exists, text }
//   GET /api/douyin-duty/report?day=...        → 同上
// ============================================================================

import { existsSync, readFileSync, writeFileSync, mkdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { get as httpsGet } from 'node:https'
import { dayKey } from './pet-day.mjs'

export { dayKey }

const clean = (v, n = 200) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n)

/** 不适合当段子的题材（素材和"主人看过的记忆"共用这一条闸）。 */
export const UNSAFE = /(时政|政治|灾难|地震|洪水|疫情|癌症|医疗|医保|股票|基金|赌博|色情|约炮|自杀|杀人|校园暴力|地域黑|男女对立)/i

/* 天 key：统一实现见 ./pet-day.mjs（上面已 import 并 re-export，历史 API 不变）。 */

/* ══════════════════════════════════════════════════════════════════════════
   五个人格的幽默风格（2026-11-08 新增）
   —— 同一段素材，五个人格必须讲出五个**完全不同**的段子，否则就是"换人格白切"。
   ⚠️ 这个表是 `personas/*.json` 里 `humor.style` 的兜底；人格文件优先。
   ══════════════════════════════════════════════════════════════════════════ */
export const HUMOR_STYLES = {
  empathy: {
    id: 'empathy', label: '共情',
    lens: '先看感受，再看事；笑点要落在具体动作、反差或自嘲上，最后才软下来，不能整段都在抒情',
    forbid: ['本庭', '判决', '记录：', '诶嘿'],
    require: ['我'],
  },
  snark: {
    id: 'snark', label: '吐槽',
    lens: '先把事拆穿，再反问一句，最后把矛头转向主人',
    forbid: ['本庭', '判决', '记录：', '呜呜'],
    require: [],
  },
  wild: {
    id: 'wild', label: '脑洞',
    lens: '不评价对错，直接把画面往更荒谬的方向推，越离谱越好',
    forbid: ['本庭', '判决', '记录：'],
    require: [],
  },
  chronicle: {
    id: 'chronicle', label: '纪实',
    lens: '像在写观察日志：先记录客观事实，再给一句克制的结论',
    forbid: ['本庭', '判决', '诶嘿', '笑死'],
    require: ['记录'],
  },
  verdict: {
    id: 'verdict', label: '判词',
    lens: '像在开庭：先陈述事实，再定罪，最后量刑',
    forbid: ['记录：', '诶嘿', '呜呜'],
    require: ['本庭'],
  },
}

/** 人格没写 humor 时按 mbti/id 猜一个（保守，宁可不换风格也别瞎换）。 */
const STYLE_BY_PERSONA = {
  infp: 'empathy', entp: 'snark', esfp: 'wild', istj: 'chronicle', estj: 'verdict',
}

/**
 * 取这次要用的幽默风格。
 * @param {object|string} persona personas/*.json 那份，或人格 id
 * @returns {object} HUMOR_STYLES 里的一项（永远有值）
 */
export function humorStyleOf(persona) {
  let id = ''
  if (persona && typeof persona === 'object') {
    id = String(persona?.humor?.style || '').trim()
    if (!id) id = STYLE_BY_PERSONA[String(persona.id || persona.mbti || '').toLowerCase()] || ''
  } else if (typeof persona === 'string') {
    id = STYLE_BY_PERSONA[persona.toLowerCase()] || ''
  }
  return HUMOR_STYLES[id] || HUMOR_STYLES.empathy
}

/* ══════════════════════════════════════════════════════════════════════════
   数字 → 画面
   ══════════════════════════════════════════════════════════════════════════
   主人：「一个阿拉伯数字都不许念」。
   但光靠 prompt 约束不住模型，所以这里做两道：
     ① 进 prompt 之前，把素材里的统计行**整行删掉**（模型看不到就不会念）
     ② 出稿之后再扫一遍阿拉伯数字，有就重写
   为什么不在出稿后做"自动替换"：机器翻出来的画面一定比模型编的难笑，
   宁可让它重写一次。
   ══════════════════════════════════════════════════════════════════════════ */

/** 素材里的统计行/统计词（整行删掉，或整段替换）。 */
const STAT_LINE = /(📊|转赞比|评赞比|播放量|点赞数|评论数|弹幕数|赞\s*[\d.]+|评\s*[\d.]+|[\d.]+\s*万\s*赞|[\d.]+\s*秒)/

/**
 * 把一段素材正文里的统计信息削掉，只留标题和评论。
 * ⚠️ 标题行是 `**没绷住** · @作者 · 13.9 秒` —— 整行删掉就把标题也丢了，
 *    所以带 `**` 的行只取粗体本身，后面的作者/时长/数据全砍。
 * 🔴 2026-11-08 审计修 P2：原来命中粗体就 `continue`，**粗体后面的正文也一起丢了**：
 *    `**鱼自己一句**：认真劲儿比滤镜更好看。` → 只剩「鱼自己一句」。
 *    ⇒ 现在粗体后面如果还有内容，把剩余部分按 STAT_LINE 判一次，干净就保留。
 */
export function stripStats(raw) {
  const lines = String(raw || '').split(/\r?\n/)
  const kept = []
  for (const line of lines) {
    const t = line.trim()
    if (!t) continue
    /* 纯链接行（可能带 🔗 之类的前缀）整行去掉：模型不需要，还会被当成事实。 */
    if (/^[^\w\u4e00-\u9fa5]{0,4}https?:\/\//i.test(t)) continue
    const bold = /\*\*(.+?)\*\*/.exec(t)
    if (bold) {
      kept.push(bold[1].trim())
      /* 粗体后面的剩余部分：去掉分隔符后，干净（不像统计）就保留。 */
      const rest = t.slice(bold.index + bold[0].length).replace(/^[\s·:：|—-]+/, '').trim()
      if (rest && !STAT_LINE.test(rest)) kept.push(rest)
      continue
    }
    if (STAT_LINE.test(t)) continue
    kept.push(t)
  }
  return kept.join('\n')
}

/** 0–9999 的整数 → 中文数词（"42" → "四十二"）。 */
export function intToChinese(n) {
  const num = Math.trunc(Number(n))
  if (!Number.isFinite(num) || num < 0 || num > 9999) return ''
  const D = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九']
  if (num === 0) return '零'
  const units = ['', '十', '百', '千']
  const s = String(num)
  let out = ''
  let zero = false
  for (let i = 0; i < s.length; i++) {
    const d = Number(s[i])
    const u = units[s.length - 1 - i]
    if (d === 0) { zero = true; continue }
    if (zero && out) out += '零'
    zero = false
    out += D[d] + u
  }
  /* 「一十二」→「十二」；但「一百一十二」的十不能省。 */
  if (/^一十/.test(out)) out = out.slice(1)
  return out
}

/**
 * 把文本里的阿拉伯数字换成中文数词。
 * 为什么：素材评论里本来就有「42码」「205赞」，模型照抄就会被数字闸拦下重写；
 * 提前换成「四十二码」既符合"中文数词可以"，也让模型自然地说人话。
 *
 * 🔴 2026-11-08 审计修 P1：原来的边界只管前后不是数字/点，**不管夹在字母里**：
 *   `BV1auHA6JEB2` → `BV一auHA六JEB二`、`1920x1080` → `一千九百二十x一千零八十`、
 *   `U2` → `U二`、`4K` → `四K`。这些都会被写进 prompt 给模型看。
 * ⇒ 边界改成 `(?<![A-Za-z\d.])[\d]{1,4}(?![A-Za-z\d.%])`：紧贴字母的一律不动。
 */
export function arabicToChinese(text) {
  return String(text || '').replace(/(?<![A-Za-z\d.])[\d]{1,4}(?![A-Za-z\d.%])/g, (m) => {
    const cn = intToChinese(m)
    return cn || m
  })
}

/**
 * 稿子里出现阿拉伯数字了吗？返回命中的片段（给自检和重写用）。
 *
 * 🔴 2026-11-08 审计修 P1：原来是裸数字正则，把 `Win11` / `U2` / `4K` / `B站` 也当硬伤
 *   ⇒ checkJokeDensity 判 hard=true ⇒ 重写一次还命中就**整段不播**。
 *   实测「主人你这台 Win11 的机器」这种正常稿会被拦下，今天就不讲脱口秀了。
 *
 * ⇒ 现在只抓「像统计」的数字：
 *   ① 小数（0.9856 / 13.9）
 *   ② 带量词的数字（40.4万 / 205赞 / 13秒 / 42码）
 *   ③ 纯裸整数（205 / 1.82）—— 但**排除**紧贴英文字母的（Win11 / U2 / BV1au… / MP3）
 */
export function findArabicNumbers(text) {
  const out = []
  const s = String(text || '')
  /* ① 小数 + ② 带量词：这两类一律算统计。 */
  const statRe = /[0-9０-９]+[.．][0-9０-９]+|[0-9０-９]+\s*(?:%|％|万|千|亿|秒|分钟|赞|评论|播放|次|码|岁)/g
  let m
  while ((m = statRe.exec(s))) {
    const hit = String(m[0]).trim()
    if (hit) out.push(hit)
    if (out.length >= 12) break
  }
  /* ③ 裸整数：排除被英文字母包住的（Win11 / U2 / BV1auHA6JEB2 / MP3 / 4K）。 */
  if (out.length < 12) {
    const bareRe = /(?<![A-Za-z0-9])[0-9０-９]{1,4}(?![A-Za-z0-9])/g
    while ((m = bareRe.exec(s))) {
      const hit = String(m[0]).trim()
      if (hit) out.push(hit)
      if (out.length >= 12) break
    }
  }
  return out
}

/* ══════════════════════════════════════════════════════════════════════════
   日报解析 + 选材
   ══════════════════════════════════════════════════════════════════════════ */

/**
 * 从日报 Markdown 里按 `### 视频ID` 分条。
 * 只做"保守提取"：标题/链接/正文都保留原文，找不到就跳过，不硬造。
 */
export function parseReport(text, source = '') {
  const raw = String(text || '')
  const re = /^###\s+(BV[0-9A-Za-z]{10}|\d{10,})\s*$/gm
  const heads = []
  let m
  while ((m = re.exec(raw))) heads.push({ id: m[1], index: m.index, end: re.lastIndex })
  const items = []
  for (let i = 0; i < heads.length; i++) {
    const h = heads[i]
    const block = raw.slice(h.end, i + 1 < heads.length ? heads[i + 1].index : raw.length).trim()
    if (!block) continue
    const titleLine = block.split(/\r?\n/).find((x) => x.trim()) || ''
    const titleMatch = /\*\*(.+?)\*\*/.exec(titleLine)
    const title = clean(titleMatch ? titleMatch[1] : titleLine.replace(/^[*#\s]+/, ''), 100)
    const urlMatch = /https?:\/\/[^\s)]+/.exec(block)
    const url = urlMatch ? urlMatch[0] : ''
    items.push({
      id: h.id,
      title: title || h.id,
      url,
      raw: block.slice(0, 2000),
      /* ⭐ 2026-11-08：评论单独抽出来 —— 它们是**起点**，不是引用。 */
      comments: extractComments(block),
      source,
    })
  }
  return items
}

/** 从一条素材块里抽评论行（去掉编号/赞数，只留正文）。 */
export function extractComments(block) {
  const out = []
  for (const line of String(block || '').split(/\r?\n/)) {
    const t0 = line.trim()
    if (!t0) continue
    /* ⚠️ 必须形如「评论区：xxx」/「热评 1：xxx」——只看有没有"评论"两个字会把
     *   「这条没有评论」这种说明行也当成评论（实测踩过）。 */
    const m = /^(?:评论区|热评|网友|弹幕|神回复)[^\n：:]{0,20}[：:]\s*(.+)$/.exec(t0)
    if (!m) continue
    let t = m[1]
    // 去掉行尾的赞数
    t = t.replace(/[，,、\s]*[\d.]+ ?万? ?赞.*$/, '')
    t = clean(t, 160)
    if (t.length >= 6) out.push(t)
    if (out.length >= 6) break
  }
  return out
}

/** 选材：先排除明显不合适的，再按反差/评论区/题材打分；同分保持原顺序。 */
export function selectMaterial(items, { max = 3 } = {}) {
  const scored = []
  for (const it of Array.isArray(items) ? items : []) {
    if (!it || !it.id) continue
    const text = `${it.title || ''} ${it.raw || ''}`
    if (UNSAFE.test(text)) continue
    let score = 0
    if (/没绷住|笑死|离谱|翻车|神回复|哈哈哈哈|绷不住|整活|抽象|反杀|逆天/.test(text)) score += 5
    if (/猫|狗|宠物|动物|萌|可爱/.test(text)) score += 2
    if (/美食|做饭|探店|手工|DIY|游戏|动画|舞蹈|宅舞|cos/.test(text)) score += 2
    if (/评论|热评|网友|弹幕/.test(text)) score += 1
    /* ⭐ 2026-11-08：有具体评论的素材更值得讲（评论是单口的起点）。
     *   只有标题、没有画面的素材讲出来一定是干巴巴的。 */
    const nComments = Array.isArray(it.comments) ? it.comments.length : extractComments(it.raw).length
    if (nComments >= 1) score += 2
    if (nComments >= 2) score += 1
    if (/广告|带货|品牌|合作|抽奖|促销/.test(text)) score -= 3
    if (/新闻|通告|发布会|官方通报/.test(text)) score -= 2
    if (String(it.raw || '').length > 120) score += 1
    scored.push({ item: it, score })
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, Math.max(1, Math.min(6, Number(max) || 3))).map((x) => x.item)
}

/* ══════════════════════════════════════════════════════════════════════════
   ⭐ 2026-11-12 主人：「没素材就自己去找」
   ══════════════════════════════════════════════════════════════════════════
   🔴 不依赖 DSH 的 web.search —— 实测它的 API key 已失效（401），
      而且那属于平台层，不该让小鱼的功能卡在别人的配置上。
   ⇒ 用 Node 原生 https 直连**实测可用的公开源**：零依赖、零配置、不碰平台。

   实测（2026-11-12）：
     ✅ 煎蛋首页 200，稳定抽到 ~35 条中文标题（本身就是"有趣科普/怪事"，天然有画面）
     ❌ B站搜索 412 风控 / 知乎 401 / 微博 403 / 糗事百科 超时
   规矩：只读公开页面、只发一个普通 UA、8 秒超时、失败就静默返回空。 */
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36'

function httpGet(url, timeoutMs = 8000) {
  return new Promise((resolve) => {
    let done = false
    const finish = (v) => { if (!done) { done = true; resolve(v) } }
    try {
      const req = httpsGet(url, { headers: { 'User-Agent': UA }, timeout: timeoutMs }, (res) => {
        if (res.statusCode !== 200) { try { res.resume() } catch { } return finish('') }
        let d = ''
        res.setEncoding('utf8')
        res.on('data', (c) => { d += c })
        res.on('end', () => finish(d))
        res.on('error', () => finish(''))
      })
      req.on('error', () => finish(''))
      req.on('timeout', () => { try { req.destroy() } catch { } ; finish('') })
    } catch { finish('') }
  })
}

/** 从公开源抓「好玩标题」。返回 parseReport 同款素材结构。 */
export async function grabWebMaterial() {
  const out = []
  /* 主源：煎蛋。标题就是「猫为什么喵喵叫」「AI全权构思反而写不出好故事」这种。 */
  const jandan = await httpGet('https://jandan.net/')
  if (jandan) {
    const titles = [...String(jandan).matchAll(/<h2[^>]*>\s*<a[^>]*>([^<]{6,60})<\/a>/g)]
      .map((m) => m[1].replace(/&[a-z]+;/gi, ' ').trim())
      .filter((t) => t && t.length >= 6 && !UNSAFE.test(t))
    for (const t of titles.slice(0, 12)) {
      out.push({ id: 'web-' + out.length, title: t, url: 'https://jandan.net/', raw: t, comments: [], source: '煎蛋' })
    }
  }
  /* 备源：头条热榜（时政多，UNSAFE 会滤掉；滤完还有才用）。 */
  if (out.length < 4) {
    const tt = await httpGet('https://www.toutiao.com/hot-event/hot-board/?origin=toutiao_pc')
    if (tt) {
      try {
        const j = JSON.parse(tt)
        for (const x of (j?.data || [])) {
          const t = clean(x?.Title, 60)
          if (!t || t.length < 6 || UNSAFE.test(t)) continue
          out.push({ id: 'web-' + out.length, title: t, url: '', raw: t, comments: [], source: '头条热榜' })
          if (out.length >= 12) break
        }
      } catch { /* 格式变了就当没有 */ }
    }
  }
  return out
}

/* ══════════════════════════════════════════════════════════════════════════
   Prompt（这次整改的核心）
   ══════════════════════════════════════════════════════════════════════════ */

/** 单口五段结构（写进 prompt 的硬骨架）。
 *  ⭐ 2026-11-12 调研整改（依据「不开玩笑」创作体系：态度→观点→解释→陌生化→场景化）：
 *  · 补「态度」——第一句先给反应，不是描述。没有态度就没有「自我」，听起来像播报员。
 *  · 补「陌生化」——换视角/类比/What if，这是"好笑"的引擎；原来只有笼统的"可以编比喻"。
 *  · callback 收紧——不是"出现我就"，是"回到开头但意思变了"。 */
export const SOLO_STRUCTURE = [
  ['态度', '第一句先说你的反应，不要描述事情：这事让你觉得奇怪/可怕/难/蠢。态度要具体、带情绪，最好反常（别人觉得正常，你觉得离谱）'],
  ['观察', '再说你看到的那件反常小事，必须带具体画面和细节（谁、在哪、做了什么、什么颜色什么牌子）'],
  ['陌生化', '换一个视角看它，三选一：① 外来者视角（你不是人）② 类比「A 就像 B，唯一的区别是 C」③ What if 推到极致'],
  ['递进', '越推越荒谬。每一拍只加一个新画面，不要把同一个意思换词再说一遍'],
  ['callback', '回到开头那个点，但意思变了 —— 最后落回你自己（你的感受、你的困境、你的联想），不是评别人'],
]

/**
 * 拼这次生成的 prompt。
 *
 * @param {object} opt
 *   items    selectMaterial 的结果
 *   style    'solo' | 'duo'
 *   length   'short' | 'medium' | 'long'
 *   persona  人格对象（personas/*.json 那份）或人格名（旧签名，仍兼容）
 *   memory   [{text}] 主人最近看过的（脱口秀 × 记忆联动，最多用 1 条）
 */
export function buildCrosstalkPrompt({ items, style = 'solo', length = 'medium', persona = '', memory = [], heartBrief = '' } = {}) {
  /* 五段结构至少要 5 拍，4 拍必然缺一步（2026-11-12） */
  const beats = length === 'short' ? '5~6' : length === 'long' ? '8~10' : '6~8'
  const humor = humorStyleOf(persona)
  const pName = typeof persona === 'object' && persona
    ? clean(persona.name || '', 40)
    : clean(persona || '', 40)
  const pStyle = typeof persona === 'object' && persona ? clean(persona.chat_style || '', 120) : ''
  /* ⭐ 2026-11-12：把「她是谁」和「她的招牌句」喂进去。
   *  以前 prompt 只有名字 + 说话方式 —— 模型不知道她是谁，只能写通用段子；
   *  personas/*.json 里五个人格都写了 humor.signature，但代码里搜 signature 零命中（死字段）。 */
  const pDesc = typeof persona === 'object' && persona ? clean(persona.desc || '', 160) : ''
  const pSig = (typeof persona === 'object' && persona && Array.isArray(persona.humor?.signature))
    ? persona.humor.signature.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 3)
    : []
  const lines = [
    `你是${pName ? `「${pName}」` : '桌宠小鱼'}，现在给主人说一段**单口喜剧**（不是相声、不是念新闻）。`,
    heartBrief ? `【你和主人的关系】${String(heartBrief).slice(0, 400)}` : '',
    '【这段只讲给主人一个人听，不是对着观众表演】结尾要落回你们俩，不要用“我这条小鱼先撤”这类套话。',
    pDesc ? `【你是谁】${pDesc}` : '',
    pStyle ? `【你的说话方式】${pStyle}` : '',
    `【你的幽默风格】${humor.label}：${humor.lens}`,
    pSig.length ? `【你的口头禅】${pSig.join('、')}——自然的时候用一句就够了，别硬塞，也别每句都带。` : '',
    '',
    '【结构｜必须按这五段推进，一段都不能省】',
    ...SOLO_STRUCTURE.map(([k, v], i) => `${i + 1}. ${k}：${v}`),
    '',
    '【可以编】你自己的联想、比喻、脑补的画面、夸张的反应（"我笑到从椅子上滑下去"）、对主人的调侃、从评论延伸出去的想象。',
    '【不许编】视频作者 / UP主 / 明星的言行；任何具体数字；别人的评论原话（可以当起点延伸，不能原样引用）；事实性陈述（哪年拍的、在哪、是谁）。',
    '',
    '【一个阿拉伯数字都不许出现】素材里的统计数据（点赞、播放、比例、时长、评论数）一律翻译成画面：',
    '  · 转发率极高 → 「几乎每个看的人都忍不住点了转发」',
    '  · 评论很多 → 「评论区比视频还热闹」',
    '  · 时长很短 → 「短得你还没反应过来就完了」',
    '  · 排在最上面 → 「排在最上面那条」',
    '（中文数词可以，比如"四十二码""三秒"。阿拉伯数字一律不行。）',
    '',
    '【评论区怎么用】下面给的评论是**起点**，不是引用。从里面挑一个最有画面的，然后往你自己的方向推。',
    '  原样念评论 = 这段就废了。',
    '',
    '【好笑是硬指标】每两拍里至少有一个具体笑点：自嘲、反差、夸张、荒诞联想或 callback。',
    '  只有温柔、感慨、讲道理，不算单口喜剧；宁可短一点，也要有一处让人真的笑出来。',
    '【不许用难过当转折】“我笑完有点难受/突然心酸/想哭”这类话最多放在最后一句轻轻带一下；',
    '  中间每一拍都继续用具体画面、自嘲或夸张往前推，不要写成情感散文。',
    '',
    '【素材里没有笑点怎么办】不要硬编，也不要评论"这个没什么好笑的"。换个角度：这件事让你想到了什么。',
    '',
    `【节奏】每拍 ≤ 40 字（短句），但每拍至少一个具体细节（颜色/牌子/动作/声音）；总共 ${beats} 拍。`,
    '【不许报幕】不要出现「我给你讲个段子」「接下来」「这段怎么样」「说个事」这类话，第一句直接就是内容。',
    /* ⭐ 2026-11-12 主人：「要脱口秀说明出处，不然听得云里雾里的」
     *  —— 这是**让人听懂**，不是报幕。区别：
     *     报幕 = 「接下来我给大家讲一个关于…的故事」（空转，浪费时间）
     *     交代 = 「刷到一只猫，被它妈一脚踹飞」（一句话说清是什么事，然后才开始讲） */
    '【必须交代是什么事】主人没看过你刷到的东西，所以前两拍里要**自然地说清**：',
    '  这是什么事、谁干的、大概什么画面。一句话带过就够，不要拖成背景介绍。',
    '  ✅ 「刷到一只猫，被它妈一脚踹飞」  ✅ 「看到个研究，说让AI全权构思反而写不好故事」',
    '  ❌ 「接下来我要讲一个关于一只猫的故事」（这是报幕，不许）',
    '  ❌ 一上来就评论「这也太离谱了」，主人还不知道你在说啥（这是"云里雾里"）',
    '【可以点出处，但不许念网址】说「网上看到的」「刷到个视频」「有条热搜」就够了；',
    '  不许念平台名、URL、作者名、账号名（那是台账，不是说话）。',
    '【收尾】不许用「我这条小鱼先撤」这类套话；callback 必须落回你自己。',
    '【安全】不涉及时政、灾难、医疗、金融、低俗、人身攻击。不合适就不讲。',
    '',
    '只输出一个 JSON 对象，不要任何解释：',
    '{"title":"段子标题","beats":[{"role":"dou","text":"台词"}],"source_ids":["..."]}',
    style === 'duo' ? '对口才用 dou/peng 交替；单口全部 role=dou。' : '全部用 role=dou。',
  ].filter((x) => x !== '')

  const blocks = (Array.isArray(items) ? items : []).map((it, i) => {
    const cm = Array.isArray(it.comments) && it.comments.length ? it.comments : extractComments(it.raw)
    /* 🔴 2026-11-08 审计修 P1：**正文和评论必须用同一套转换**。
     *   原来只对评论跑 arabicToChinese，正文（含标题）原样进去 ⇒
     *   prompt 里既有「标题：第3集」又有「42码」，而数字闸又不许模型输出数字 ——
     *   模型照着标题说「第3集」就会被判 hard 不播。自相矛盾。
     *   ⇒ 先 stripStats（砍掉统计行），再 arabicToChinese（把剩下的整数变中文）。
     *
     * 另外三处也一起改了（都是"别让模型念出数字/ID"）：
     *   · 素材编号用中文（【素材 一】不是【素材 1】）
     *   · 不再把视频 ID 拼进 prompt（19 位数字，模型复述出来就是硬伤）
     *   · 正文里已经单列过的评论行去掉（否则同一句评论出现两遍，模型容易直接照抄） */
    const bodyRaw = stripStats(it.raw)
      .split(/\r?\n/)
      .filter((line) => !/^(评论区|热评|网友|弹幕|神回复)[^\n：:]{0,20}[：:]/.test(line.trim()))
      .join('\n')
    const body = arabicToChinese(bodyRaw).slice(0, 500)
    const title = arabicToChinese(it.title || '')
    const cnNo = ['一', '二', '三', '四', '五', '六'][i] || String(i + 1)
    return [
      `【素材 ${cnNo}｜${it.source || ''}】`,
      `标题：${title}`,
      body ? `正文（已去掉统计）：${body}` : '',
      cm.length
        ? '评论区（**这些是起点，不要原样念**）：\n' + cm.map((c) => '  - ' + arabicToChinese(c)).join('\n')
        : '（这条没有可用评论，只能从标题推）',
    ].filter(Boolean).join('\n')
  }).join('\n\n')

  /* 脱口秀 × 记忆：最多引用 1 条"主人最近看过的"，不能变流水账。
   * 🔴 2026-11-08 审计修 P1：**记忆这一路也必须过 UNSAFE**。
   *   原来 UNSAFE 只用在 selectMaterial 过滤素材，memory 完全没管 ——
   *   而记忆里可能是视觉层看到的窗口标题（「主人在看『我的抑郁症康复日记』」），
   *   isSensitive 不拦这种（它不是密码），拼进 prompt 就会被当段子讲出来。
   *   台词里那句"不要提主人的私人信息"只是口头约束，靠不住。 */
  const yours = (Array.isArray(memory) ? memory : [])
    .map((x) => clean(typeof x === 'string' ? x : x?.text, 80))
    .filter((x) => x && !UNSAFE.test(x))
    .slice(0, 1)
  const memLine = yours.length
    ? `\n【可以提一句】主人最近看过：${yours[0]}。如果自然，最多提一句（"你上次看那个…"），不要变成流水账，也不要提主人的私人信息。`
    : ''

  return {
    system: lines.join('\n'),
    user: `请根据下面素材编一段${style === 'duo' ? '对口' : '单口'}喜剧。\n\n${blocks}${memLine}`,
    humor: humor.id,
  }
}

/* ══════════════════════════════════════════════════════════════════════════
   解析 + 自检
   ══════════════════════════════════════════════════════════════════════════ */

/** 每拍停顿（TTS 友好）：越往后越慢，最后一拍（callback）留白。
 *  🔴 2026-11-08 审计修 P2：**不再信模型自报的 pauseMs**。
 *   原来 `Number(b.pauseMs) || pauseForRole(...)` —— 而 prompt 里的 JSON 示例
 *   就写着 `pauseMs:400`，模型永远给 400 ⇒ callback 也没留白，听感像连珠炮。
 *   现在按位置给（观察/前提 400、递进 250、callback 800），模型给的直接忽略。 */
function pauseForRole(index, total) {
  if (index >= total - 1) return 800        // callback 留白
  if (index === 0) return 400               // 观察：起手慢一点
  if (index === 1) return 400               // 前提：也要留气口
  return 250                                 // 递进：加速
}

export function parseCrosstalkScript(raw) {
  const text = String(raw || '').trim()
  if (!text) return { ok: false, error: '模型没有返回内容' }
  const tryParse = (s) => { try { return JSON.parse(s) } catch { return null } }
  let j = tryParse(text)
  if (!j) {
    const noFence = text.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim()
    j = tryParse(noFence)
    if (!j) {
      const a = noFence.indexOf('{'); const b = noFence.lastIndexOf('}')
      if (a >= 0 && b > a) j = tryParse(noFence.slice(a, b + 1))
    }
  }
  if (!j || typeof j !== 'object') return { ok: false, error: '模型输出不是 JSON' }
  const rawBeats = Array.isArray(j.beats) ? j.beats : []
  const total = Math.min(rawBeats.length, 10)
  const beats = rawBeats.map((b, i) => ({
    role: b && b.role === 'peng' ? 'peng' : 'dou',
    text: clean(b && b.text, 220),
    /* ⚠️ 停顿按**位置**给，忽略模型自报的 pauseMs（见 pauseForRole 的注释）。 */
    pauseMs: pauseForRole(i, total),
  })).filter((b) => b.text).slice(0, 10)
  if (beats.length < 2) return { ok: false, error: '段子太短或没有有效 beats' }
  return {
    ok: true,
    script: {
      title: clean(j.title || '小鱼说段子', 80),
      beats,
      source_ids: Array.isArray(j.source_ids) ? j.source_ids.map((x) => clean(x, 30)).filter(Boolean).slice(0, 8) : [],
    },
  }
}

/* 笑点密度的四条规则（不看你写得美不美，只看有没有"梗的形状"）。 */
const IMAGERY = /像|好像|仿佛|想到|想起|要是|会不会|感觉|看起来|画面|想象|结果它|然后它/
const TURN = /但|可是|然而|然后我就|结果|突然|笑不出|反而|没想到/
/* callback：最后一句要落回她自己。
 * ⚠️ 2026-11-12 真机踩了两次：
 *   ① 「我叫你不是工单，就是想看看你还在～」—— 非常好的 callback，但旧正则只认
 *      「我+就/想到/…」开头，判成不合格。
 *   ② 改成"我后 12 字内跟主观动词"仍不够：「就是」跨了逗号，超出 12 字。
 *   ⇒ 现在：只要**句中出现「我」**（第一人称）就算落回自己 —— 这是"落回自己"的
 *      本质（说的是我，不是事），不再要求固定词序。 */
const CLOSER = /我/

/**
 * 笑点密度自检。
 * @param {{title:string, beats:Array<{text:string}>}} script
 * @param {object} humor humorStyleOf() 的结果
 * @returns {{ok:boolean, hard:boolean, problems:Array<{code:string,detail:string}>}}
 *   hard=true 表示有硬伤（数字/太短/人格串味）⇒ 不许播
 */
export function checkJokeDensity(script, humor) {
  const beats = Array.isArray(script?.beats) ? script.beats : []
  const all = beats.map((b) => String(b.text || '')).join('\n')
  const problems = []
  let hard = false

  /* 硬伤 ①：阿拉伯数字 */
  const nums = findArabicNumbers(all)
  if (nums.length) {
    hard = true
    problems.push({ code: 'number', detail: '出现阿拉伯数字：' + nums.slice(0, 4).join('、') })
  }
  /* 硬伤 ②：拍数太少（撑不起五段结构） */
  if (beats.length < 4) {
    hard = true
    problems.push({ code: 'short', detail: `只有 ${beats.length} 拍，撑不起"态度→观察→陌生化→递进→callback"` })
  }
  /* 硬伤 ③：人格串味（ESTJ 说"诶嘿"这种） */
  const h = humor && humor.forbid ? humor : humorStyleOf('')
  const bad = (h.forbid || []).find((w) => all.includes(w))
  if (bad) {
    hard = true
    problems.push({ code: 'persona', detail: `不该出现的口吻：「${bad}」` })
  }

  /* 软伤 ①：具体画面（比喻/联想） */
  const imagery = (all.match(new RegExp(IMAGERY.source, 'g')) || []).length
  if (imagery < 2) problems.push({ code: 'imagery', detail: `只有 ${imagery} 处比喻/联想，至少要 2 处` })
  /* 软伤 ②：意外转折 */
  if (!TURN.test(all)) problems.push({ code: 'turn', detail: '没有转折（"然后我就…""结果…""可是…"）' })
  /* 软伤 ③：callback 落回自己 */
  const last = String(beats[beats.length - 1]?.text || '')
  if (!CLOSER.test(last)) problems.push({ code: 'callback', detail: '最后一句没有落回你自己' })
  else if (last.length < 10) problems.push({ code: 'callback', detail: '最后一句太短，要真的落回你自己的感受' })
  /* 软伤 ④：第一句必须是态度，不是描述（2026-11-12 五段结构）
   *  ⚠️ 真机踩过：模型写「猫冲你喵喵叫，我原以为是撒娇——结果是派活，我听完有点心慌」
   *    ——这是**合格的态度**（有反转、有反应），但我的词表里没有"原以为/结果/心慌"。
   *    ⇒ 补上"反应类"词：心慌/后怕/没想到/原来/以为是/竟/才不是/白高兴… */
  const ATTITUDE = /(奇怪|离谱|要命|可怕|吓人|太难|蠢|傻|烦|气人|好笑|荒唐|荒谬|居然|竟然|凭什么|怎么会有|受不了|原以为|以为|没想到|结果|原来|心慌|后怕|白高兴|才不是|根本不是|要命)/
  if (!ATTITUDE.test(String(beats[0]?.text || ''))) {
    problems.push({ code: 'attitude', detail: '第一句没有态度（先说你的反应，再说是啥事）' })
  }
  /* 软伤 ⑤：人格招牌口吻（HUMOR_STYLES.require 以前是死字段，只定义了没人查） */
  const need = (h.require || []).find((w) => w && !all.includes(w))
  if (need) problems.push({ code: 'voice', detail: `少了「${need}」这个口吻` })
  /* 软伤 ⑥：不要变成念评论（首拍不该是引号包着的整句） */
  if (/^[「“"]/.test(String(beats[0]?.text || ''))) {
    problems.push({ code: 'quote', detail: '开头像是在念别人的原话' })
  }
  /* 软伤 ⑦：必须交代"是什么事"（主人没看过素材，光有态度会听得云里雾里）
   *  前两拍里要有具体对象/动作，不能全是评价。 */
  const firstTwo = String(beats[0]?.text || '') + String(beats[1]?.text || '')
  const CONCRETE = /(猫|狗|鸟|鱼|虫|动物|人|他|她|它|视频|研究|新闻|热搜|网上|刷到|看到|有个|一只|一条|一张|一段|说法|规定|新闻)/
  if (!CONCRETE.test(firstTwo)) {
    problems.push({ code: 'context', detail: '前两句没说清是什么事（主人没看过，会听不懂）' })
  }
  /* 硬伤 ④：不许念网址/平台账号（交代可以说"网上看到的"，但不许念 URL） */
  if (/https?:\/\/|www\.|\.com|\.cn\/|@[A-Za-z0-9_]{3,}/i.test(all)) {
    hard = true
    problems.push({ code: 'url', detail: '出现了网址/账号，不许念出来' })
  }

  /* 软伤 ⑧：中间拍用"难受/心酸"代替笑点（脱口秀不是情感散文） */
  const SAP = /(难受|心酸|想哭|鼻酸|眼眶)/
  if (beats.slice(0, -1).some((b) => SAP.test(String(b.text || '')))) {
    problems.push({ code: 'soft', detail: '中间拍用难过/心酸代替笑点，把柔软留到最后一句' })
  }

  return { ok: problems.length === 0, hard, problems }
}

/** 把自检问题翻成给模型看的一段"重写要求"。 */
export function rewriteHint(problems) {
  const map = {
    number: '有阿拉伯数字，全部翻译成画面（"几乎每个看的人都点了转发"这种），一个数字都不许留',
    short: '拍数不够，按"态度→观察→陌生化→递进→callback"补到 5 拍以上',
    persona: '有不是你这个性格会说的话，全部换成你自己的口吻',
    imagery: '比喻/联想太少，至少加两处"像…""让我想到…""要是…"',
    turn: '缺一个转折，中间要有"然后我就笑不出来了"这种反转',
    callback: '最后一句要落回你自己的感受（"我就…""我想到…"），而且要比开头那句更有分量，不要停在事上',
    quote: '开头不要念别人的原话，从你自己的观察起头',
    attitude: '第一句先给你的反应（奇怪/离谱/可怕/难），不要一上来就描述事情',
    voice: '用一句你这个性格的招牌说法（比如「本庭认为」「记录：」），一句就够',
    context: '前两句要自然说清是什么事（刷到一只猫、看到个研究），不然主人听不懂你在讲什么',
    soft: '中间拍不要用“难受/心酸/想哭”代替笑点；把柔软留到最后一句，中间继续用具体画面或自嘲推进',
    url: '念出网址/账号了，去掉——说「网上看到的」就够了',
  }
  return (Array.isArray(problems) ? problems : [])
    .map((p) => '· ' + (map[p.code] || p.detail))
    .join('\n')
}

/* ══════════════════════════════════════════════════════════════════════════
   运行时
   ══════════════════════════════════════════════════════════════════════════ */

const DEFAULT_SETTINGS = {
  enabled: false,
  source: 'both',          // both | bili | douyin
  style: 'solo',           // solo | duo
  length: 'medium',        // short | medium | long
  freshDays: 3,
  maxItems: 3,
}

/**
 * @param {object} deps
 *   log, stateDir, origin() -> http://127.0.0.1:port, fetchImpl?, askModel,
 *   getLlm, routeOf, persona() -> personas/*.json 那份（或人格名）, queueSpeech, now,
 *   yourVideos() -> [{text}] 主人最近看过的（脱口秀 × 记忆联动，可省）
 */
export function createCrosstalk(deps = {}) {
  const log = (m) => { try { deps.log?.(`[crosstalk] ${m}`) } catch { } }
  const heart = deps.heart || null
  const now = () => (deps.now ? deps.now() : Date.now())
  const stateDir = deps.stateDir || '.'
  const file = join(stateDir, 'crosstalk-settings.json')
  const readJson = (p, fb) => { try { return JSON.parse(String(readFileSync(p, 'utf8')).replace(/^\uFEFF/, '')) } catch { return fb } }
  const writeJson = (p, o) => { try { mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, JSON.stringify(o, null, 1), 'utf8'); return true } catch { return false } }
  const settings = { ...DEFAULT_SETTINGS, ...(readJson(file, {}) || {}) }
  const save = () => writeJson(file, settings)
  let last = null
  let lastError = ''
  let lastQuality = null
  let performBusy = false

  const originOf = () => {
    try {
      const o = deps.origin?.() || ''
      return String(o).replace(/\/+$/, '')
    } catch { return '' }
  }
  const fetchJson = async (url) => {
    const f = typeof deps.fetchImpl === 'function' ? deps.fetchImpl : fetch
    const r = await f(url, { cache: 'no-store' })
    if (!r || !r.ok) return null
    return await r.json().catch(() => null)
  }

  /** 读最近一份存在的日报（从今天往回找 freshDays 天）。 */
  const readReports = async () => {
    const origin = originOf()
    if (!origin) return { ok: false, error: '宿主地址不可用' }
    const lookback = Math.max(1, Math.min(30, Number(settings.freshDays) || 3))
    const days = Array.from({ length: lookback }, (_, i) => dayKey(Number(now()) - i * 86400_000))
    const sources = []
    const wanted = settings.source === 'bili' ? ['bili'] : settings.source === 'douyin' ? ['douyin'] : ['bili', 'douyin']
    const paths = { bili: '/api/bili-duty/report', douyin: '/api/douyin-duty/report' }
    for (const src of wanted) {
      let got = null
      for (const d of days) {
        try {
          const j = await fetchJson(`${origin}${paths[src]}?day=${encodeURIComponent(d)}`)
          if (j && j.ok && j.exists && String(j.text || '').trim()) { got = { src, day: d, text: String(j.text) }; break }
        } catch { /* source missing: continue */ }
      }
      if (got) sources.push(got)
    }
    /* ⭐ 2026-11-12 超轻量素材收件箱（agent 采集 → 插件零网络读取）
     *  主人：「你自己指挥这两个插件或者自己去网上收集你觉得好玩的资料」。
     *  做法：agent（我）把挑好的素材按**日报同款格式**写进 stateDir/joke-inbox.md，
     *  插件这里直接读 —— 不开服务、不开端口、不加配置、不加 UI。
     *  格式：`### <作品ID>` + `**标题**` + `评论区：…`（与 parseReport 完全一致）。
     *  文件不存在 / 为空 / 超过新鲜期 ⇒ 什么也不做（行为与没有这个机制时一模一样）。 */
    try {
      const inbox = join(stateDir, 'joke-inbox.md')
      if (existsSync(inbox)) {
        const st = statSync(inbox)
        const ageDays = (Number(now()) - st.mtimeMs) / 86_400_000
        if (ageDays <= lookback) {
          const text = String(readFileSync(inbox, 'utf8') || '').trim()
          if (text) sources.push({ src: 'agent', day: dayKey(st.mtimeMs), text })
        }
      }
    } catch { /* 收件箱读不到不影响日报 */ }
    return { ok: true, sources }
  }

  const state = () => ({
    ok: true,
    settings: { ...settings },
    last,
    lastError,
    lastQuality,
    sources: ['bili', 'douyin'],
  })

  const setConfig = (patch = {}) => {
    if (typeof patch.enabled === 'boolean') settings.enabled = patch.enabled
    if (['both', 'bili', 'douyin'].includes(String(patch.source || ''))) settings.source = String(patch.source)
    if (['solo', 'duo'].includes(String(patch.style || ''))) settings.style = String(patch.style)
    if (['short', 'medium', 'long'].includes(String(patch.length || ''))) settings.length = String(patch.length)
    if (patch.freshDays !== undefined) settings.freshDays = Math.max(1, Math.min(30, Number(patch.freshDays) || 3))
    if (patch.maxItems !== undefined) settings.maxItems = Math.max(1, Math.min(6, Number(patch.maxItems) || 3))
    save()
    return state()
  }

  /* perform 要跑最多 30×2 次日报 HTTP + 最多两次模型调用，
   * 没有重入保护的话面板连点两次就并行跑两整趟、语音队列排两份段子。 */
  const perform = async ({ style, length } = {}) => {
    if (performBusy) return { ok: false, error: '上一段还没编完，稍等一下' }
    performBusy = true
    try {
      return await performNow({ style, length })
    } finally { performBusy = false }
  }

  /** 调一次模型出稿。 */
  const draft = async ({ route, sys, user, maxTokens = 1600 }) => {
    const out = await deps.askModel({
      llm: (() => { try { return deps.getLlm?.() || null } catch { return null } })(),
      route, text: user, system: sys, history: [], maxTokens,
    })
    return parseCrosstalkScript(out?.say || out || '')
  }

  const performNow = async ({ style, length } = {}) => {
    const st = String(style || settings.style || 'solo')
    const ln = String(length || settings.length || 'medium')
    lastError = ''
    if (!settings.enabled) return { ok: false, error: '脱口秀没打开，先在设置里打开' }
    const rr = await readReports()
    if (!rr.ok) return { ok: false, error: rr.error }
    /* ⚠️ 2026-11-12：这里原来「没有日报就 return 报错」——那会**抢在自找素材之前**退出，
     *   等于"没素材就自己去找"永远走不到。现在放行：没有日报也继续往下走，
     *   下面那段会在 picked 为空时自己去网上抓。 */
    const cutoff = now() - Math.max(1, Number(settings.freshDays) || 3) * 86400_000
    const all = []
    for (const s of rr.sources) {
      const t = new Date(s.day + 'T12:00:00').getTime()
      if (Number.isFinite(t) && t < cutoff) continue
      all.push(...parseReport(s.text, s.src))
    }
    let picked = selectMaterial(all, { max: settings.maxItems })
    /* ⭐ 2026-11-12 主人：「没素材就自己去找」—— 一个日报都没有时，她自己去网上抓。
     *  只在**真的没有素材**时才联网（有素材时零网络，不多余）。 */
    if (!picked.length) {
      try {
        const web = await grabWebMaterial()
        if (web.length) {
          log(`没有素材 ⇒ 自己去网上找了 ${web.length} 条（${web[0].source}）`)
          all.push(...web)
          picked = selectMaterial(all, { max: settings.maxItems })
        }
      } catch { /* 联网失败就当没找到，不打扰主人 */ }
    }
    if (!picked.length) return { ok: false, error: '今天真没找到好玩的，明天再说吧' }
    const route = (() => { try { return deps.routeOf?.() || null } catch { return null } })()
    if (!route) return { ok: false, error: '当前没有可用模型路由' }

    const persona = (() => { try { return deps.persona?.() || '' } catch { return '' } })()
    const humor = humorStyleOf(persona)
    /* 脱口秀 × 记忆：主人最近看过的，最多 1 条。取不到就不提。 */
    const memory = (() => { try { return deps.yourVideos?.() || [] } catch { return [] } })()
    const p = buildCrosstalkPrompt({
      items: picked, style: st, length: ln, persona, memory,
      heartBrief: (() => { try { return String(deps.heartBrief?.() || '').trim() } catch { return '' } })(),
    })

    let parsed = null
    try {
      parsed = await draft({ route, sys: p.system, user: p.user })
    } catch (e) {
      lastError = '模型调用失败：' + String(e?.message || e).slice(0, 120)
      return { ok: false, error: lastError }
    }
    /* ⭐ 2026-11-08：模型偶尔不按 JSON 输出（实测一次「模型输出不是 JSON」整段就废了）。
     * 这里只补一次"只输出 JSON"的重试，仍失败就如实说，不吞。 */
    if (!parsed.ok) {
      log(`解析失败（${parsed.error}）⇒ 让它只输出 JSON 再试一次`)
      try {
        const retry = await draft({
          route, sys: p.system,
          user: p.user + '\n\n————\n你上一次的输出不是合法 JSON。这次只输出一个 JSON 对象，'
            + '不要解释、不要 markdown、不要前后废话。格式：{"title":"…","beats":[{"text":"…"}],"source_ids":[]}',
        })
        if (retry.ok) parsed = retry
        else lastError = retry.error || parsed.error
      } catch (e) {
        lastError = '模型调用失败：' + String(e?.message || e).slice(0, 120)
      }
    }
    if (!parsed.ok) {
      lastError = lastError || parsed.error || '模型输出不是 JSON'
      return { ok: false, error: lastError }
    }
    let quality = checkJokeDensity(parsed.script, humor)

    /* 不合格 ⇒ 重写一次（只一次，不无限重试 —— 会烧 token 且越改越僵）。 */
    if (!quality.ok) {
      log(`自检不过（${quality.problems.map((x) => x.code).join(',')}）⇒ 重写一次`)
      const hint = rewriteHint(quality.problems)
      try {
        const retry = await draft({
          route,
          sys: p.system,
          user: p.user + `\n\n————\n上一稿不合格，按下面这几条重写：\n${hint}\n只输出 JSON。`,
        })
        if (retry.ok) {
          const q2 = checkJokeDensity(retry.script, humor)
          /* 新稿更差就留旧稿：比"problem 数"和硬伤。 */
          const better = (q2.hard ? 1 : 0) < (quality.hard ? 1 : 0)
            || ((q2.hard ? 1 : 0) === (quality.hard ? 1 : 0) && q2.problems.length < quality.problems.length)
          if (better) { parsed = retry; quality = q2 }
        }
      } catch (e) { log('重写失败：' + String(e?.message || e)) }
    }

    /* 硬伤还在 ⇒ 宁可今天不讲，也不讲一段念数据的。 */
    if (quality.hard) {
      lastQuality = { at: now(), ok: false, problems: quality.problems }
      lastError = '这段我讲不好：' + quality.problems.filter((x) => ['number', 'short', 'persona'].includes(x.code)).map((x) => x.detail).join('；')
      return { ok: false, error: lastError }
    }
    lastQuality = { at: now(), ok: quality.ok, problems: quality.problems }

    const script = parsed.script
    const beats = script.beats.map((b, i) => {
      const role = st === 'duo' && b.role === 'peng' ? 'partner' : 'main'
      return { ...b, segments: [{ role, text: b.text }] }
    })
    for (const b of beats) {
      try {
        deps.queueSpeech?.({
          kind: 'crosstalk',
          text: b.text,
          segments: b.segments,
          priority: 40,
          /* pauseMs 放进 meta：页面在 ack 前等这么久 ⇒ 两拍之间才有呼吸。
           * 不传的话 700ms 轮询间隔对 callback 来说太赶，听感像连珠炮。 */
          meta: { crosstalk: true, title: script.title, turn: beats.indexOf(b), pauseMs: b.pauseMs },
        })
      } catch { /* 单条失败不阻塞后面的段子 */ }
    }
    last = {
      at: now(), title: script.title, beats, humor: humor.id, quality: quality.problems,
      sources: picked.map((x) => ({ id: x.id, title: x.title, url: x.url, source: x.source })),
    }
    try { heart?.observe?.({ type: 'crosstalk', text: script.title }) } catch { }
    log(`生成：${script.title}（${beats.length} beats / ${picked.length} 素材 / ${humor.label}${quality.ok ? '' : ' / 软伤:' + quality.problems.map((x) => x.code).join(',')}）`)
    return { ok: true, ...last }
  }

  return { state, setConfig, perform, _settings: settings }
}
