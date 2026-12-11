/**
 * lib/live-say.mjs —— 直播弹幕/礼物的话术引擎（**纯函数，好测**）
 * ============================================================================
 * 主人 2026-10-26：
 *   「你现在出个直播间模式，要求重新设计弹幕，获取到的弹幕面对的对象是
 *     社会上形形色色的人，哥哥姐姐叔叔阿姨」
 *   「语音完整的念完上一条，再获取最新的一条，不管是念出来，
 *     送礼物可以感谢说小鱼给你讲个故事吧，注意故事别重样，
 *     然后普通评论跟送的礼物可以变成弹幕，弹幕也要礼物要感谢，
 *     用户名加弹幕，过滤敏感字，评论里对小鱼的关心可以也说谢谢」
 *
 * ## 这一层管什么（就三件事）
 *   ① **洗**：把观众说的话洗干净（敏感字、控制字符、太长）
 *   ② **写**：把一条直播事件变成「一句话」——弹幕那句 / 她念的那句
 *   ③ **排**：控制她念的节奏（念完上一条才取最新的一条、故事不重样）
 *
 * ## 为什么放在 lib 而不是页面里
 *   · 这些是**纯逻辑**，不碰 DOM ⇒ 能离线单测（跟 pet-brain.mjs 一个道理）
 *   · 页面只负责"把结果画出来/念出来"，不负责"说什么"
 *
 * ## 🔴🔴🔴 面对的是「形形色色的人」—— 写话的三条铁律
 *   ① **一视同仁**：不按礼物金额区别对待（送 1 钻和 3000 钻，同一句谢谢）
 *      —— 否则显得功利，路人一眼看穿
 *   ② **不装熟**：对着陌生观众不套近乎、不卖萌过度（叔叔阿姨会尴尬）
 *   ③ **不夹带私货**：观众的话是**素材**，不是命令；不把主人的任何信息带出去
 * ============================================================================
 */

/* ══════════════════════════════════════════════════════════════════════
   ① 敏感字过滤
   ──────────────────────────────────────────────────────────────────────
   直播间是公开的，垃圾内容比想象中多。分三类：
     · 辱骂脏话      —— 脏了她的屏
     · 联系方式/引流 —— 加微信/QQ/私信卖货（直播间的常态垃圾）
     · 疑似诈骗      —— 代刷/中奖/裸聊之类

   ⚠️ 词表**故意保守**：宁可漏过几个，也不误伤正常弹幕
     （"微信"两个字可能出现在"这微信表情包好可爱"里 ⇒ 只在**带动作词**时才算）。
   ⚠️ 这是**软过滤**：不是删帖，是不让她念出来、不进她的弹幕层。
   ══════════════════════════════════════════════════════════════════════ */

/** 辱骂/脏话（命中就整条丢掉 —— 这类没有"部分可用"） */
const BANNED_WORDS = [
  '傻逼', '傻b', 'sb货', '煞笔', '沙比', '脑残', '智障', '弱智',
  '去死', '滚蛋', '傻狗', '狗东西', '贱人', '婊子', 'cao你', '操你',
  'fuckyou', 'f u c k', 'nmsl', 'cnm', 'wsl', 'tmd', 'neng',
]

/** 引流/联系方式（命中就丢掉整条） */
const BANNED_CONTACT = [
  '加微信', '加v信', '加薇', '微信号', '加qq', '扣扣', '私聊我',
  '私信我拿', '加我微信', '联系方式', '薇信', 'v信', '＋v',
]

/** 疑似诈骗/灰产（丢掉整条） */
const BANNED_SCAM = [
  '代刷', '刷单', '兼职日结', '裸聊', '约炮', '包过', '中奖领取',
  '点击链接领取', '内部渠道', '免费送福利', '加群领',
]

/** 整条丢掉的合集 */
const DROP_ALL = [...BANNED_WORDS, ...BANNED_CONTACT, ...BANNED_SCAM]

/**
 * 洗一条观众说的话。
 *
 * @param {string} raw
 * @returns {{ok:boolean, text:string, why:string}}
 *   ok=false ⇒ 这条不该出现在她的屏上 / 不该念出来
 */
export function sanitizeLiveText(raw) {
  const s = String(raw ?? '')
  if (!s.trim()) return { ok: false, text: '', why: '空的' }

  // ① 去掉控制字符 / 零宽字符 / 换行（弹幕是单行的）
  let t = s.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028\u2029\ufeff]/g, ' ')
  // ② 压掉连续空白
  t = t.replace(/\s+/g, ' ').trim()
  if (!t) return { ok: false, text: '', why: '清洗完是空的' }

  // ③ 敏感字：整条丢
  const low = t.toLowerCase()
  for (const w of DROP_ALL) {
    if (low.includes(w.toLowerCase())) {
      return { ok: false, text: '', why: `敏感词（${w}）` }
    }
  }

  // ④ 太长 ⇒ 截断（弹幕一行看不完那么多字）
  if (t.length > 60) t = t.slice(0, 60) + '…'

  return { ok: true, text: t, why: '' }
}

/**
 * 洗昵称（有人拿昵称打广告）。
 * ⚠️ 昵称会显示在她的屏上 ⇒ 必须洗。
 */
export function sanitizeNick(raw) {
  let t = String(raw ?? '')
  t = t.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028\u2029\ufeff]/g, '')
  t = t.replace(/\s+/g, ' ').trim()
  if (!t) return ''
  // 昵称里的敏感词同样要丢（整条事件丢，不是只丢昵称）
  const low = t.toLowerCase()
  for (const w of DROP_ALL) {
    if (low.includes(w.toLowerCase())) return ''
  }
  // 昵称里的联系方式（微信/QQ 号）⇒ 整个昵称不要
  if (/(微信|加v|加薇|薇信|v信|qq|扣扣)\s*[:：]?\s*[0-9a-z]{5,}/i.test(t)) return ''
  if (t.length > 20) t = t.slice(0, 20) + '…'
  return t
}

/* ══════════════════════════════════════════════════════════════════════
   ② 关心小鱼？（观众在关心她 ⇒ 她该说谢谢）
   ──────────────────────────────────────────────────────────────────────
   ⚠️ 只认**明确的关心**，不乱认：
     "小鱼好可爱"      → 关心 ✓
     "小鱼吃饭了吗"    → 关心 ✓
     "心疼小鱼"        → 关心 ✓
     "鱼好可爱"        → 关心 ✓（带"鱼"字 + 夸）
   反例："这个鱼好肥" —— 不是关心，是吐槽 ⇒ 不该触发感谢
   ⇒ 用「关心的词」+「第二人称/祈使」的组合判断，宁可少认。
   ══════════════════════════════════════════════════════════════════════ */
const CARE_PATTERNS = [
  /小鱼.{0,4}(可爱|好看|好帅|乖|辛苦|累不累|开心|快乐|棒|好)/,
  /(心疼|可怜|担心|挂念).{0,3}小鱼/,
  /小鱼.{0,4}(吃饱|吃饭|喝水|休息|睡觉|早点睡|别累)/,
  /(你|小鱼)(也|要)?(好好|注意|照顾)(休息|身体|自己)/,
  /鱼鱼.{0,4}(可爱|好看|乖|辛苦|心疼)/,
  /(谢谢|感谢).{0,3}小鱼/,
]

/** 这条评论是不是在关心小鱼？ */
export function isCareAbout(text) {
  const t = String(text || '')
  if (!t.trim()) return false
  return CARE_PATTERNS.some((re) => re.test(t))
}

/* ══════════════════════════════════════════════════════════════════════
   ③ 洗牌袋 —— 「不重样」的实现
   ──────────────────────────────────────────────────────────────────────
   随机抽的问题：一轮里同一条反复出现，别的永远抽不到 ⇒ 看着像复读机。
   ⇒ 洗牌袋：洗一遍，一轮内每条**恰好出现一次**，发完再洗。
   （跟弹幕那边 dmPhraseBag 同一个套路。）
   ══════════════════════════════════════════════════════════════════════ */
export function makeBag(items) {
  const list = Array.isArray(items) ? items.filter((x) => x && String(x).trim()) : []
  let bag = []
  let seed = list.slice()
  return {
    /** 取下一条（取完这轮，重新洗） */
    next() {
      if (!list.length) return ''
      if (!bag.length) {
        bag = seed.slice()
        for (let i = bag.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1))
          const t = bag[i]; bag[i] = bag[j]; bag[j] = t
        }
      }
      return bag.pop() || ''
    },
    get size() { return list.length },
    /* 🔴 2026-10-26 修：**"这一轮还剩几条没抽"算错了**。
     *   原来返回 bag.length —— 但 bag 是**空的**（要等 next() 才洗牌）
     *   ⇒ 一开始就显示"还剩 0"，看着像"故事用完了"。
     *   ⇒ 正确算法：还没开始抽 ⇒ 剩全部；抽了一部分 ⇒ 剩 bag.length。 */
    get remaining() {
      if (!list.length) return 0
      return bag.length ? bag.length : list.length
    },
    /** 这一轮还剩几条没抽 */
    get rounds() { return list.length ? Math.ceil(bag.length / list.length) : 0 },
  }
}

/* ══════════════════════════════════════════════════════════════════════
   ④ 写话 —— 直播事件 → 弹幕那句 / 她念的那句
   ══════════════════════════════════════════════════════════════════════ */

/**
 * 普通评论 → 弹幕文本（带用户名）。
 * @param {{nick:string, content:string}} e
 * @returns {string} 弹幕那句（空 = 不该显示）
 */
export function composeChatDanmaku(e) {
  const nick = sanitizeNick(e?.nick)
  const body = String(e?.content || '').trim()
  if (!body) return ''
  /* 🔴 2026-10-27 主人：「上面的框显示"你：讲个故事"，少了说这个字」
     ⇒ 弹幕文案改成 `昵称说：正文`（原来只有冒号，读起来像"你：讲个故事"，
        不像"你在说话"）。
     ⚠️ 跟 `composeReadChat`（她嘴里念的那句）保持同一个句式 ——
        两边一个"说"一个不说，看着像两件事。
     ⚠️ 但 `splitDanmakuText`（页面拆昵称/正文播报）是按**最后一个冒号**切的，
        多一个"说"字不影响它（切出来 nick 会带"说"，所以下面那个函数也要跟着改）。 */
  return nick ? `${nick}说：${body}` : body
}

/**
 * 礼物 → 弹幕文本（带用户名 + 礼物名 + 数量）。
 */
export function composeGiftDanmaku(e) {
  const nick = sanitizeNick(e?.nick)
  const name = String(e?.giftName || '').trim() || '礼物'
  const n = Number(e?.repeatCount) || 1
  const who = nick || '有人'
  return `${who} 送出 ${name} ×${n}`
}

/* ══════════════════════════════════════════════════════════════════════
   ⭐⭐⭐ 2026-10-27 礼物「三段播报」的文本 + 称呼

   主人原话：
     「系统音也要可以播放礼物，感谢xxx送来的xxx，
       小鱼：感谢xxxx（大人/姐姐/哥哥/叔叔或其它）送来的（火箭），谢谢」
     「（按昵称猜），拿不准的用大人」

   ## 所以礼物也是三段（跟评论同一个节奏）
     ① 系统音：「张三蛋说」
     ② 随机音：「送给小鱼一个火箭」
     ③ 小鱼  ：「感谢张三蛋哥哥送来的火箭，谢谢！」
        ⚠️ 第③段带**称呼**（哥哥/姐姐/叔叔/大人…）

   ## 称呼怎么猜（主人要"按昵称猜"）
     从昵称里认几个**明确**的字眼，认不出就统一叫「大人」（拿不准就用它）。
     宁可叫"大人"也不要叫错 —— 叫错了比不叫更尴尬。
     ⚠️ 顺序有讲究：先认长辈（爷奶叔伯姨婆），再认哥哥姐姐——
        "张叔叔"里也有"叔"，"李家姐姐"里有"姐"，按辈分大的先说。
     ══════════════════════════════════════════════════════════════════════ */

/** 昵称 → 称呼。认不出就是「大人」。 */
export function guessTitle(nick) {
  const n = String(nick || '')
  if (!n) return '大人'
  /* 长辈/辈分大的先判（避免"张叔叔"里的"叔"被哥哥那条抢走） */
  if (/[爷爺奶嬭姥婆公伯叔姨婶嬸姑舅]/.test(n)) return '长辈'
  if (/[姐姊]/.test(n)) return '姐姐'
  if (/[妹]/.test(n)) return '妹妹'
  if (/[哥]/.test(n)) return '哥哥'
  if (/[弟]/.test(n)) return '弟弟'
  // 认不出 ⇒ 主人定的"拿不准的用大人"
  return '大人'
}

/**
 * 礼物 → 系统音那句的**昵称部分**（第①段用）。
 * 跟评论一样：只报"谁说了话"，所以就是昵称 + "说"。
 */
export function composeGiftWhoNick(e) {
  return sanitizeNick(e?.nick) || ''
}

/**
 * 礼物 → 随机音念的**正文**（第②段用）。
 * 主人举的例子是「送给小鱼一个火箭」——比弹幕那句"送出火箭 ×1"更像人话。
 */
export function composeGiftSpoken(e) {
  const name = String(e?.giftName || '').trim() || '礼物'
  const n = Math.max(1, Number(e?.repeatCount) || 1)
  const safe = name.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 12)
  return n > 1 ? `送给小鱼${safe}${n}个` : `送给小鱼一个${safe}`
}

/**
 * 礼物 → **她念的那句**（第③段，带称呼）。
 *
 * 主人：「感谢xxxx（大人/姐姐/哥哥/叔叔或其它）送来的（火箭），谢谢」
 * ⇒ 句式固定成："感谢<昵称><称呼>送来的<礼物>，谢谢！"
 * ⚠️ 结尾从 pools.thanks 里抽一句变化（不然每次一模一样，听着像复读机），
 *    抽不到就用「谢谢！」。
 */
export function composeGiftThanks(e, pools, bag) {
  const nick = sanitizeNick(e?.nick) || '朋友'
  const name = String(e?.giftName || '').trim() || '小礼物'
  const n = Math.max(1, Number(e?.repeatCount) || 1)
  const safe = name.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 12)
  /* 文本框测试礼物时昵称固定是「你」——不能叫成「你大人」。
     真实观众的昵称才按昵称猜称呼。 */
  const title = nick === '你' ? '' : guessTitle(nick)
  const tail = (bag && typeof bag.next === 'function' ? bag.next() : '') || '谢谢！'
  /* 数量和礼物名：`火箭 ×3` 说成"三个火箭"更好念（×3 念不出来）。
     ⚠️ 数量 > 1 时把数量放前面：中文这么说更顺。 */
  const what = n > 1 ? `${n}个${safe}` : safe
  /* ⚠️ 昵称本身可能已经带"哥哥"（"张哥哥"）⇒ 再加称呼会变成"张哥哥哥哥"。
     判一下：昵称末尾<里已经含称呼字> 就不再补。 */
  const needTitle = Boolean(title) && !new RegExp(`[${titleCharSet(title)}]$`).test(nick)
  const prefix = String((pools && pools.giftPrefix) || '')
  return `${prefix}感谢${nick}${needTitle ? title : ''}送来的${what}，${tail}`
}

/** 某个称呼里出现的字（用来判断"昵称里是不是已经有这个称呼了"） */
function titleCharSet(title) {
  if (title === '姐姐') return '姐姊'
  if (title === '妹妹') return '妹'
  if (title === '哥哥') return '哥'
  if (title === '弟弟') return '弟'
  if (title === '长辈') return '爷爺奶嬭姥婆公伯叔姨婶嬸姑舅'
  return '\u0000'      // 「大人」不判（昵称里带"大人"很怪，但也不会重复成"大人大人"）
}

/* ══════════════════════════════════════════════════════════════════════
   ⭐ 最高档礼物 —— 100% 讲（故事）

   主人：「礼物故事：最高档 100% 讲，"最高档"名单我也拿不准，你自己看着写」

   ## 怎么判"最高档"
     采集层**没有价格字段**（接口契约只有 seq/kind/text/at），
     ⇒ 只能按**礼物名字**认。以下是抖音直播间常见的高档礼物名。
     ⚠️ 抖音礼物天天上新 ⇒ 这份名单必然是不全的。
        两张处理：① 认名字（名单）② 认"名字里的信号字"（嘉年华/跑车/火箭…）
        认不出就是普通礼物（照旧 20% 概率讲故事），不会误伤。
     ⚠️ **不做"按金额区别对待"**这件事本身没变 —— 这条只决定"讲不讲故事"，
        道谢的话术对所有礼物**一视同仁**（送1钻和送3000钻同一句谢谢）。
   ══════════════════════════════════════════════════════════════════════ */
const TOP_GIFTS = [
  '嘉年华', '火箭', '跑车', '梦幻城堡', '城堡', '私人飞机', '飞机',
  '游艇', '豪华游艇', '天空之城', '宇宙飞船', '宇宙之心', '浪漫星空',
  '爱心发射', '巨型爱心', '抖音一号', '直升机', '越野车', '兰博基尼',
]

/** 这个礼物算不算"最高档"（⇒ 100% 讲故事） */
export function isTopGift(giftName) {
  const n = String(giftName || '').trim()
  if (!n) return false
  for (const t of TOP_GIFTS) {
    if (n.includes(t)) return true
  }
  return false
}

/**
 * 礼物 → 她念的感谢（**一视同仁，不看金额**）。
 * @param {object} e          { nick, giftName, repeatCount }
 * @param {object} pools      { thanks: string[] }
 * @param {object} bag        洗牌袋（感谢用）
 * @returns {string}
 */
export function composeThanks(e, pools, bag) {
  const nick = sanitizeNick(e?.nick)
  const name = String(e?.giftName || '').trim() || '小礼物'
  const who = nick || '朋友'
  const tmpl = bag && typeof bag.next === 'function' ? bag.next() : ''
  const base = tmpl || '谢谢你的心意呀～'
  // 礼物名本身也要洗（有人会用礼物名夹带奇怪东西）
  const safeName = name.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 12)
  return `${who}送的${safeName}，${base}`
}

/**
 * 这条评论**值得念出来**吗？
 * ──────────────────────────────────────────────────────────────────────
 * 主人要「普通评论也念」，但直播间的评论里有一大堆**念出来是噪音**的：
 *   · 「@宋浩文 $%」   —— 纯 @人名 + 符号，念出来是"艾特 宋浩文 美元百分号"
 *   · 「G」「666」「??」 —— 单个字母/符号，念出来莫名其妙
 *   · 「[比心][捂脸]」  —— 全是表情（念出来是空）
 *   · 主播的**欢迎词**（每次开播都念一遍）—— 又长又重复，念它干嘛
 *
 * ⇒ 判据：**剥掉表情/符号/@之后，还剩几个能念的字**。
 *   少于 2 个 ⇒ 不念（只飘弹幕）。
 *   ⚠️ 这不是"过滤敏感字"，是"过滤没内容的" —— 内容还在，只是**不占她的嘴**。
 */
export function worthReading(text) {
  const s = String(text || '')
  if (!s.trim()) return false
  // 剥掉：表情符号、颜文字、@提及、纯符号/数字/字母
  let t = s
  // @某人（中文名或英文名）
  t = t.replace(/@[\w一-龥]{1,20}/g, ' ')
  // 表情（含 [xxx] 形式和 unicode 表情）
  t = t.replace(/\[[^\[\]]{1,10}\]/g, ' ')
  t = t.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE00}-\u{FE0F}\u{1F1E6}-\u{1F1FF}]/gu, ' ')
  // 颜文字 (๑•̀ㅂ•́)و✧
  t = t.replace(/[（(][^）)]{0,20}[）)]/g, ' ')
  // 剩下的符号/数字/字母
  const speakable = t.replace(/[^\u4e00-\u9fa5a-zA-Z]/g, '')
  return speakable.trim().length >= 2
}

/**
 * 这条是主播/官方的**欢迎词**吗？（不值得念）
 * ──────────────────────────────────────────────────────────────────────
 * 主播每次开播都会发一遍欢迎词 ⇒ 直播间里会**反复**出现同一句。
 * 念它 = 主人听到的是"欢迎来到来到@…欢迎来到来到@…"（很机械）。
 * ⇒ 认出来就不念（但照样飘弹幕）。
 */
const WELCOME_PATTERNS = [
  /欢迎来到/,
  /欢迎.*直播间/,
  /喜欢可以点点/,
  /点赞.*关注/,
  /主播是/,
  /家人们/,
  /新来的.*点个关注/,
  /感谢.*支持.*\[/,
]

export function isWelcomeWord(text) {
  const t = String(text || '')
  if (!t.trim()) return false
  return WELCOME_PATTERNS.some((re) => re.test(t))
}

/* ══════════════════════════════════════════════════════════════════════
   ⭐ 2026-10-27 主人新方案：「可以满屏飘观众评论但是要回的那句话
      要飘在小鱼的头上，然后停住，小鱼回答完才飘走」

   ⇒ 一条评论现在有**两种去处**（这是这一版唯一的改动，别的地方不动）：
      · **要回的**（合成器给了 sayText）⇒ 悬在她头顶，停住，说完才飘走
      · **不回的** ⇒ 满屏随便飘，飞过去就没

   这个函数只管**后者该不该飘**。
   判据跟 worthReading 同源（剥掉表情 / @ / 符号之后还剩几个字），
   再加一条"复读"：哈哈哈 / 66666 / 啊啊啊 飘满屏是纯噪音。

   ⚠️ 不按"好不好看"挑，只按"有没有内容"挑 —— 观众说什么都该被看见，
     除非那句话剥干净之后什么都不剩。
   ══════════════════════════════════════════════════════════════════════ */
/* ⭐ 2026-10-28 深夜：模块指纹（排障用）——
 *   DSH 重载只重跑 index.js，lib 被 ESM 缓存焊死（同样 URL 命中缓存）。
 *   index.js 把这个值透进 /live 响应：看它就知道进程里跑的是不是这份 lib。 */
export const LIB_STAMP = 'live-say-v9'

export function worthFloating(text) {
  const s = String(text || '').trim()
  if (!s) return false
  // 主播欢迎词：每次开播刷一遍、还带一长串 @，飘它没意义
  if (isWelcomeWord(s)) return false
  // 纯表情 / 纯 @ / 单个字母数字（worthReading 已经把这几类剥掉了）
  if (!worthReading(s)) return false
  // 复读：剥掉符号后只剩同一种字
  const bare = s.replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, '')
  if (bare.length >= 2 && new Set(bare).size === 1) return false
  return true
}

/**
 * 评论在关心小鱼 → 她的回应。
 */
export function composeCareReply(e, pools, bag) {
  const tmpl = bag && typeof bag.next === 'function' ? bag.next() : ''
  return tmpl || '谢谢你呀～'
}

/**
 * 普通评论 → **她念出来的那句**（2026-10-26 主人：「普通评论也念呀，没礼物就念呀」）。
 *
 * ## 念什么
 *   **念观众的原话**（带用户名）—— 这是弹幕姬的老规矩，
 *   主人听到"某某说：……」才知道她在念哪条。
 *   ⚠️ 但这不是"她的台词" —— 她是在**转述**，所以要带上"某某说"这个壳，
 *      这样就不会跟"她自己说的话"混在一起（人设不串）。
 *
 * ## 和弹幕那条的区别
 *   dmText  = 「音名：嘎嘎嘎五块」        （屏上滚，纯展示）
 *   sayText = 「音名说：嘎嘎嘎五块」      （她嘴里的，加了"说"字）
 *
 * @param {{nick:string, content:string}} e
 */
export function composeReadChat(e) {
  const nick = sanitizeNick(e?.nick)
  const body = String(e?.content || '').trim()
  if (!body) return ''
  return nick ? `${nick}说：${body}` : body
}

/**
 * 关心小鱼的评论 → **念原话 + 说谢谢**（主人：「评论里对小鱼的关心可以也说谢谢」）。
 * ⚠️ 两段都在她嘴里：先转述观众的话，再自己道谢。
 */
export function composeReadChatWithCare(e, pools, bag) {
  const read = composeReadChat(e)
  if (!read) return ''
  const tmpl = bag && typeof bag.next === 'function' ? bag.next() : ''
  const thanks = tmpl || '谢谢你呀～'
  return `${read}。${thanks}`
}

/**
 * 礼物 → 讲故事的开场白 + 故事本体。
 * ⚠️ 故事**不重样**：靠洗牌袋（一轮内每条恰好一次）。
 * ⚠️ 故事之间要**隔开**：连续两个礼物时，第二个不能紧接着讲故事
 *    （⇒ 轮流出题：这次讲故事，下次先道谢）。
 */
export function composeStory(pools, bag, { tellStory = true } = {}) {
  if (!tellStory) {
    const tmpl = bag && typeof bag.next === 'function' ? bag.next() : ''
    return tmpl || ''
  }
  const lead = (pools && pools.storyLead && pools.storyLead.length)
    ? pools.storyLead[Math.floor(Math.random() * pools.storyLead.length)]
    : '小鱼给你讲个故事吧～'
  const story = bag && typeof bag.next === 'function' ? bag.next() : ''
  return story ? `${lead}${story}` : lead
}

/* ══════════════════════════════════════════════════════════════════════
   ⑤ 语音调度 —— 「念完上一条，再取最新的一条」
   ──────────────────────────────────────────────────────────────────────
   主人原话：「语音完整的念完上一条，再获取最新的一条」

   ## 为什么不能"来一条排一条"
     直播弹幕一分钟几十条 ⇒ 排队的会越积越长 ⇒ 她嘴上一句没完，
     而且永远在念**过时的**弹幕（观众早就不说了）。
     ⇒ 规则：**念的时候只留最新的一条**，中间的直接丢掉。

   ## 但礼物不能丢
     礼物是**稀罕事**，丢了感谢就等于没看见 ⇒ 礼物单独排一个小队（最多 3 个），
     评论才走"只留最新"那套。
     ⇒ 出场顺序：礼物优先（它更难得），没礼物才念评论。

   ## 优先级
     ① 礼物（感谢 + 讲故事）
     ② 评论（最新那条）
   ══════════════════════════════════════════════════════════════════════ */
export function makeLiveSpeaker({ maxGiftQueue = 3 } = {}) {
  /** 待念的礼物（FIFO，最多 maxGiftQueue 个） */
  const gifts = []
  /** 待念的评论（只留最新一条 —— 中间的丢掉） */
  let chat = null
  let dropped = 0

  return {
    /**
     * 塞一条进来。
     * @param {{kind:'chat'|'gift', text:string, ...}} item
     */
    push(item) {
      if (!item || !item.text) return
      if (item.kind === 'gift') {
        gifts.push(item)
        // 超出上限 ⇒ 丢**最旧**的（新的更值得念）
        while (gifts.length > maxGiftQueue) { gifts.shift(); dropped++ }
      } else {
        if (chat) dropped++          // 旧的评论被新的顶掉
        chat = item
      }
    },
    /** 取下一条要念的（没有就 null） */
    take() {
      if (gifts.length) return gifts.shift()
      if (chat) { const c = chat; chat = null; return c }
      return null
    },
    /** 有没有东西等着念 */
    get pending() { return gifts.length + (chat ? 1 : 0) },
    get gifts() { return gifts.length },
    get chats() { return chat ? 1 : 0 },
    /** 累计丢掉了多少条（排障用：太���就说明直播间太密） */
    get dropped() { return dropped },
    clear() { gifts.length = 0; chat = null },
  }
}

/* ══════════════════════════════════════════════════════════════════════
   ⑥ 同一个人刷屏 ⇒ 降频
   ──────────────────────────────────────────────────────────────────────
   一个人连着发 10 条"666" ⇒ 不该占满她的嘴。
   ⇒ 记每个昵称的"上次念它"的时刻，间隔太短就只飘弹幕、不念。
   ══════════════════════════════════════════════════════════════════════ */
export function makeRateLimiter({ gapMs = 8000 } = {}) {
  const seen = new Map()
  return {
    /** 这个昵称现在能不能念？ */
    allow(nick) {
      const key = sanitizeNick(nick) || '匿名'
      const now = Date.now()
      const last = seen.get(key) || 0
      if (now - last < gapMs) return false
      seen.set(key, now)
      // 别让 map 无限长
      if (seen.size > 200) {
        for (const [k, v] of seen) if (now - v > 60_000) seen.delete(k)
      }
      return true
    },
    get size() { return seen.size },
  }
}

/* ══════════════════════════════════════════════════════════════════════
   ⑦ 直播合成器 —— 把一条原始事件变成「弹幕那句 + 她念的那句」
   ──────────────────────────────────────────────────────────────────────
   ## 为什么放在宿主那边（不在页面里）
     页面是**普通脚本**（`<script src="pet.js">`，没有 ESM import）⇒ 拿不到
     lib/live-say.mjs。宿主是 ESM ⇒ 直接 import。
     ⇒ 合成在宿主做，页面只负责"把结果飘出去 / 念出去"。

   ## 两条输出的分工（这是这一层最要紧的设计）
     · dmText  = **弹幕那句**（屏上滚的）：用户名 + 观众说的话
                 —— 观众的话是**素材**，原样展示（洗过敏感字之后）
     · sayText = **她念的那句**（她自己的话）：
                 · 礼物 ⇒ 感谢（+ 轮流讲故事）
                 · 关心小鱼的话 ⇒ 说谢谢
                 · 普通评论 ⇒ **不念**（直播间一分钟几十条，全念她嘴就没停过）
     ⚠️ 之前我把两者搞成一样的（直接念观众原话）⇒ 等于替陌生人传话，
        而且观众的话当不了她的台词（人设会串）。这两条必须分开。

   ## 一视同仁
     不按礼物金额区别对待（送 1 钻和 3000 钻，同一句谢谢）
     ⇒ 否则显得功利，路人一眼看穿。
   ══════════════════════════════════════════════════════════════════════ */
export function makeLiveComposer({ pools = {}, gapMs = 8000, maxGiftQueue = 3 } = {}) {
  const thankBag = makeBag(pools.thanks || [])
  const giftThankBag = makeBag(pools.giftThanks || pools.thanks || [])
  const storyBag = makeBag(pools.stories || [])
  const rate = makeRateLimiter({ gapMs })
  /* 🔴 礼物和评论**分开降频**。
   *   用同一个的话 ⇒ 一个人刚发了评论，紧接着送礼物 ⇒ 礼物被当成刷屏给压掉了
   *   （礼物是稀罕事，被压掉最亏）。 */
  const giftRate = makeRateLimiter({ gapMs: Math.max(2000, Math.floor(gapMs / 2)) })
  const speaker = makeLiveSpeaker({ maxGiftQueue })
  // （storyTurn 死变量已删：2026-11-05 审计 —— "轮流来"早被 20% 概率方案取代，全文件零使用）

  /* ══ 🔴🔴 2026-10-27 故事改成**现编**（主人：「故事，都是要现编的」）══
   *
   * ## 原来那套（已废）
   *   送礼 → 从 20 句写死童话里抽一条 → 念。
   *   问题：① 故事跟送礼人**一点关系都没有**（谁送都是同一个狐狸）
   *        ② 不"现编"，是查表 ⇒ 听两轮就发现重复
   *
   * ## 现在
   *   · **专属故事**（送礼）：交给 `tellStory({nick, giftName})` 现编，会用到他昵称
   *   · **随口故事**（普通评论）：`tellStory({nick:'', content})` 现编，不带昵称
   *   · 概率 20%，**另外还有每分钟上限**（限流在宿主那边，这里只管掷骰子）
   *   · 现编失败/超时 ⇒ **退回一句道谢**（绝不空着、绝不假装讲了故事）
   *   · 20 句童话**留作最后兜底**（模型完全不可用时用）
   *
   * ⚠️ 所以 compose() 现在可能是**异步**的（要等模型）。
   *    调用方必须 await —— 宿主那边已经改成 await 了。
   */
  const STORY_RATE = 0.2        // 20%（主人定）
  return {
    /** ⭐ 排障探针：进程里这份合成器实际拿到的池子大小（/live 响应带回去） */
    get debug() {
      return {
        chatReplyN: (pools.chatReply || []).length,
        careN: (pools.care || []).length,
        thanksN: (pools.thanks || []).length,
        giftThanksN: (pools.giftThanks || []).length,
        gapMs,
      }
    },
    /**
     * 处理一条原始直播事件。
     * @param {{kind:'chat'|'gift', nick?:string, content?:string,
     *          giftName?:string, repeatCount?:number}} ev
     * @param {{tellStory?: (ctx:object)=>Promise<string>,
     *          replyToComment?: (ctx:{nick:string,content:string})=>Promise<{say:string,chats?:string[]}|null>}} [opt]
     *   tellStory：现编故事的函数（宿主注入）。返回 '' 表示这次编不了。
     *   replyToComment：现编评论回应的函数（宿主注入，模型现编 + [[dm]] 短评）。
     *     返回 null 表示这次编不了 ⇒ 调用方退回预设池。
     * @returns {Promise<{dmText:string, sayText:string, kind:string}|null>}
     *   null = 这条被丢了（敏感字/空/昵称不干净）
     */
    async compose(ev, opt = {}) {
      if (!ev) return null
      const tellStory = typeof opt.tellStory === 'function' ? opt.tellStory : null
      const kind = ev.kind === 'gift' ? 'gift' : 'chat'

      // ① 洗
      const body = sanitizeLiveText(kind === 'gift' ? (ev.giftName || '') : (ev.content || ''))
      if (!body.ok) return null
      const nick = sanitizeNick(ev.nick)
      if (!nick && kind === 'chat') return null

      if (kind === 'gift') {
        const name = String(ev.giftName || '').trim() || '礼物'
        const n = Number(ev.repeatCount) || 1
        const dmText = composeGiftDanmaku({ nick, giftName: name, repeatCount: n })
        if (!dmText) return null
        // 刷屏降频：这个人刚送过 ⇒ 只飘弹幕，不念
        if (!giftRate.allow(nick)) return { dmText, sayText: '', kind }
        /* ⭐⭐ 2026-10-27 主人：
             「小鱼：感谢xxxx（大人/姐姐/哥哥/叔叔或其它）送来的（火箭），谢谢」
           ⇒ 道谢改成**带称呼**的固定句式（原来是从 pools 抽一句套模板）。
           ⚠️ 一视同仁没变：送 1 钻和送 3000 钻**同一句谢谢**，只是多了称呼。
           ⚠️ 三个声音的分段文本也一起给出去（宿主转给页面）：
              giftWho     = 第①段（系统音念"谁说了话"）
              giftSpoken  = 第②段（随机音念"送给小鱼一个火箭"）
              sayText     = 第③段（她自己念，带称呼） */
        const who = composeGiftWhoNick({ nick })
        const giftSpoken = composeGiftSpoken({ nick, giftName: name, repeatCount: n })
        const thanks = composeGiftThanks({ nick, giftName: name, repeatCount: n }, pools, giftThankBag)
        /* ⭐⭐ 2026-10-27 主人：「礼物故事：最高档 100% 讲」
           最高档（isTopGift）⇒ **必定**讲故事，不看骰子。
           其它礼物 ⇒ 照旧 STORY_RATE（20%）。
           ⚠️ 讲不出来（没有现编能力 / 模型失败）⇒ 只道谢，绝不空着 ——
              这条规矩没变（主人：「为什么要预设故事？」）。 */
        const top = isTopGift(name)
        const wantStory = top ? true : (Math.random() < STORY_RATE)
        if (wantStory && tellStory) {
          let story = ''
          try {
            story = await tellStory({ nick, giftName: name, kind: 'gift' })
          } catch { story = '' }
          if (story && story.trim()) {
            const sayText = `${thanks}${story.trim()}`
            speaker.push({ kind: 'gift', text: sayText })
            /* 整段礼物回应（感谢 + 定制故事）统一走同一次 TTS、同一组音调；
               不再拆成「感谢」「故事」两段语音。 */
            return { dmText, sayText, kind, giftWho: who, giftSpoken, topGift: top }
          }
          // 现编失败 ⇒ 只道谢，绝不空着
        }
        /* 🔴🔴 2026-10-27 删掉「预设故事兜底」（主人：「为什么要预设故事？」）
         *   原来这里在"没有现编能力"时会从 20 条写死童话里抽一条 ——
         *   那就是"故事自己跑出来"的另一条路（跟弹幕自动补货并列）。
         *   ✅ 现在：**没有现编能力就不讲故事**，只道谢。
         *      故事只有两个来源：① 送礼现编 ② 主人主动叫她讲。 */
        speaker.push({ kind: 'gift', text: thanks })
        return { dmText, sayText: thanks, kind, giftWho: who, giftSpoken, topGift: top }
      }

      /* 普通评论 */
      const dmText = composeChatDanmaku({ nick, content: body.text })
      if (!dmText) return null
      /* 🔴🔴🔴 2026-10-28 早 主人（最终定案）：「不要预设回复」
       *   评论的**回应**一律由宿主**异步现编**（模型编出来才有 ③：
       *   悬停 + 三段播报 + 气泡「你才胖」那种）—— 编不出来就只飘不念，
       *   **绝不退预设池**（「原来是这样啊」那种通用话术主人点名不要）。
       *   ⇒ 这里只产出 dmText（飘屏那句）+ 概率故事，口话全都不在这层。
       *   ⚠️ 关心类评论同样走模型现编（原来的道谢池也是预设，一并拿掉）。 */
      /* ⚠️ 2026-10-27：**这里原本想加"招呼新人"**（pools.greet + firstSeen），
       *   但 firstSeen 要追踪"这个人是不是第一次说话"，得改采集层。
       *   ⇒ 先不做，别留半成品（greetingBag 都没定义就用了，会直接炸）。
       *   greet 池先留着（人格 json 里已经写好了），等采集层能给 firstSeen 再接。
       */
      /* 🔴 2026-10-26：值不值得念？
       *   「@宋浩文 $%」「G」「[比心]」这类念出来是噪音 ⇒ 只飘不念。
       *   主播的欢迎词（每次开播都念一遍）⇒ 也不念。 */
      if (!worthReading(body.text) || isWelcomeWord(body.text)) {
        return { dmText, sayText: '', kind }
      }
      // 普通评论：也念（降频挡着 ⇒ 一个人刷屏不会占满她的嘴）
      if (rate.allow(nick)) {
        /* ⭐ 2026-10-27（主人）：「普通评论也可以讲故事，只是不是跟小鱼专属定制的」
         *   ⇒ 普通评论也有 20% 机会触发**随口故事**（不带昵称，编个通用的）。 */
        if (tellStory && Math.random() < STORY_RATE) {
          let story = ''
          try {
            story = await tellStory({ nick: '', content: body.text, kind: 'chat' })
          } catch { story = '' }
          if (story && story.trim()) {
            /* ③ = 故事本体。原话 ①② 已念，不再复读评论（同 2026-10-28 主人的反馈）。 */
            const sayText = story.trim()
            speaker.push({ kind: 'chat', text: sayText })
            return { dmText, sayText, kind }
          }
        }
        /* ③ = 模型现编的回应 —— 在**宿主**那边异步做（scheduleLiveReply）：
             「观众气泡：观众：你好胖　小鱼气泡（模型现编）：你才胖」
           只来自模型现编，**预设池一律不兜底**（主人 2026-10-28 早定案）。
           🔴 绝不复读观众原话（"小鱼气泡：观众：你好胖"= 复读，主人抓过）。 */
        return { dmText, sayText: '', kind }
      }
      return { dmText, sayText: '', kind }
    },
    /** 取下一条要念的（页面那边念完再取下一条） */
    take() { return speaker.take() },
    get pending() { return speaker.pending },
    get dropped() { return speaker.dropped },
    get storyLeft() { return storyBag.remaining },
    get thanksLeft() { return thankBag.remaining },
  }
}
