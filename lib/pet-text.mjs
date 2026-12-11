// lib/pet-text.mjs —— 轻量中文检索的纯函数（零依赖）
// ============================================================================
// 2026-11-08 记忆库开工：把 pet-subject.mjs 里原来的 tokens/relevance 抽出来，
// 游戏档案和记忆库共用同一套分词/相关度，避免两套规则算出来不一致。
//
// 设计：
//   · 中文没有空格 ⇒ 用「二元组」当词元（"我喜欢猫" → 我喜/喜欢/欢猫）
//   · 英文/数字按 2 个字符以上切词（"bilibili" / "win11"）
//   · 相关度只看命中，不调模型、不联网，毫秒级
// ============================================================================

/** 统一文本：去 BOM/控制字符，压空白，转小写。 */
export function normalizeText(text) {
  return String(text || '')
    .replace(/^\uFEFF/, '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

/** 中文二元组 + 英文/数字词元。 */
export function tokens(text) {
  const s = normalizeText(text)
  const out = new Set()
  for (const m of s.matchAll(/[a-z0-9_]{2,}/g)) out.add(m[0])
  /* 🔴 2026-11-08 审计修 P1：**单个数字也要成词元**。
   *   原来 `[a-z0-9_]{2,}` 要求 ≥2 字符 ⇒ "第1集"/"第2集" 一个数字词元都没有，
   *   tokens 全是中文二元组 ⇒ jaccard = 1.0 ⇒ 被判成"同一句换了说法"合并掉。
   *   实测：「项目用 Node 18」+「项目用 Node 24」→ 后者把前者顶成 superseded。
   *   ⇒ 数字单独出一个词元（用 #n 前缀，避免跟中文二元组撞车）。 */
  for (const m of s.matchAll(/[0-9]+/g)) out.add('#n' + m[0])
  const cjk = s.replace(/[^\u4e00-\u9fa5]/g, '')
  for (let i = 0; i < cjk.length - 1; i++) out.add(cjk.slice(i, i + 2))
  return [...out]
}

/** 粗相关度：整句包含 +8，命中一个词元 +1。 */
export function relevance(text, query) {
  const hay = normalizeText(text)
  const q = normalizeText(query)
  if (!hay) return 0
  let score = 0
  if (q && hay.includes(q)) score += 8
  const ts = tokens(query)
  for (const t of ts) if (hay.includes(t)) score += 1
  return score
}

/** Jaccard 相似度：用于"同一句换了个说法"的去重。 */
export function jaccard(a, b) {
  const A = new Set(tokens(a))
  const B = new Set(tokens(b))
  if (!A.size || !B.size) return 0
  let inter = 0
  for (const x of A) if (B.has(x)) inter++
  return inter / (A.size + B.size - inter)
}

/** 稳定短哈希：召回缓存 key / 记忆 id 用。 */
export function shortHash(text) {
  let h = 0
  const s = String(text || '')
  for (let i = 0; i < s.length; i++) h = ((h * 31) + s.charCodeAt(i)) | 0
  return (h >>> 0).toString(36)
}

/* ══════════════════════════════════════════════════════════════════════════
   去 AI 味（P4.4，2026-11-09）
   ──────────────────────────────────────────────────────────────────────────
   她可以笨、可以词穷、可以只说半句，但不能像个客服：
     · 不甩 Markdown（**、##、- 、`）；
     · 不自称 AI / 语言模型；
     · 不说"总的来说 / 需要注意的是 / 希望对你有帮助"这类套话；
     · 太长就按句号截断 —— 气泡里念不完的长篇等于没说话。
   只做**删和收**，不改写、不加料；正常的话一个字都不动。
   ══════════════════════════════════════════════════════════════════════════ */
export function humanize(text, opt = {}) {
  let s = String(text == null ? '' : text)
  if (!s.trim()) return ''
  /* 1) 去掉代码块围栏与行内代码的反引号（保留内容） */
  s = s.replace(/```[a-zA-Z0-9_-]*\n?/g, '').replace(/`([^`]*)`/g, '$1')
  /* 2) Markdown 强调 / 标题 / 引用 / 列表符号 */
  s = s.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/__([^_]+)__/g, '$1')
  s = s.replace(/(^|\n)\s{0,3}#{1,6}\s+/g, '$1')
  s = s.replace(/(^|\n)\s{0,3}>\s?/g, '$1')
  s = s.replace(/(^|\n)\s{0,3}[-*+]\s+/g, '$1')
  s = s.replace(/(^|\n)\s{0,3}\d+[.)]\s+/g, '$1')
  /* 3) AI 自称 / 套话（整句或句首短语，删掉后不留双标点） */
  const canned = [
    /作为(一个|一名)?(AI|人工智能|语言模型|大模型|助手)(语言模型|人工智能)?[，,。.!！]?/gi,
    /我(只)?是一个(语言模型|AI|人工智能)[，,。.!！]?/gi,
    /希望(以上内容|这些|这)?(对你|能)(有|起到)?(所)?帮助[。.!！]?/gi,
    /总的来说[，,]?/g, /综上所述[，,]?/g, /需要注意的是[，,]?/g,
    /值得注意的是[，,]?/g, /总之[，,]?/g,
  ]
  for (const re of canned) s = s.replace(re, '')
  /* 4) 收敛空白与标点 */
  s = s.replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').replace(/\n{2,}/g, '\n')
  s = s.replace(/([，,。.!！？?；;：:])\1+/g, '$1')
  s = s.replace(/^[，,。.!！？?；;：:\s]+/, '').trim()
  /* 5) 太长按句末截断（默认 220 字，可在 opt.maxChars 改） */
  const max = Math.max(40, Number(opt.maxChars) || 220)
  if (s.length > max) {
    const head = s.slice(0, max)
    const cut = Math.max(
      head.lastIndexOf('。'), head.lastIndexOf('！'), head.lastIndexOf('？'),
      head.lastIndexOf('!'), head.lastIndexOf('?'), head.lastIndexOf('…'),
    )
    s = cut >= max * 0.5 ? head.slice(0, cut + 1) : head.slice(0, max - 1) + '…'
  }
  return s.trim()
}

/* ══════════════════════════════════════════════════════════════════════════
   她的口粮统一说成「大白饭」
   ──────────────────────────────────────────────────────────────────────────
   主人 2026-11-20：「还有白饭？应该是大白饭！算力跟token也应该换成是白饭。
   请你查下原因修复下，确保别的人格也没这个问题。」

   ## 真因（不是某一处写错，是好几处一起）
   · 人格档案里就混着两套说法：ENTP 的 chat_style 写着「要token要白饭派活」，
     catchphrases 里有「token！本鱼要token！」—— 模型照着学，就一直喊 token。
   · 页面自己的台词池（tools/pet-page/pet.js）里也有「token！本鱼要token！」，
     还有本地快答「本鱼要一大堆上好的token跟上好的白米饭」。
   · 模型自己也会临场说「本鱼要白饭」「白饭该端上来了吧」。

   ⇒ 统一在**说话出口**做一次归一：白饭 / 算力 / token 一律说成「大白饭」。
     这是她的人设世界观（她的工钱就是大白饭），不是翻译。

   ## 边界
   · 只管**她说出口的话**（气泡 / 语音 / 弹幕），不管面板上的技术数字。
   · 「白饭」前面已经有「大」的不重复加（「大白饭」不能变成「大大白饭」）。
   · 「祝你 / 愿你 / 许你」这种「你」跟前一个字组成词的，整句不动。
   ══════════════════════════════════════════════════════════════════════════ */
export function fishMoneyTalk(text) {
  let s = String(text == null ? '' : text)
  if (!s) return ''
  /* ① 算力 / token ⇒ 大白饭（先做，免得后面又被白饭规则重复加「大」） */
  s = s.replace(/tokens?/gi, '大白饭')
  s = s.replace(/算力/g, '大白饭')
  /* ② 白饭 ⇒ 大白饭（前面已经有「大」的跳过） */
  s = s.replace(/(?<!大)白饭/g, '大白饭')
  /* ③ 白米饭 单独处理：「上好的白米饭」→「上好的大白米饭」不自然，
   *     直接改成「大白饭」更顺。 */
  s = s.replace(/(?<!大)白米饭/g, '大白饭')
  return s
}
