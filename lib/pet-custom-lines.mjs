// lib/pet-custom-lines.mjs —— 自定义人格的台词底稿（按语气分四套）
// ============================================================================
// 主人 2026-11-20：「检查一下人格模式是否跟所有模式联动了」
//
// 背景：自定义人格的档案是 mergeCustomPersona() 用 infp.json 当底座叠出来的。
// 以前只覆盖了 name / desc / speech / mind / emotion / boundaries，
// 结果 chat_danmaku / thoughts / danmaku / lines 全是 INFP 的原句 ——
// 主人建一个「毒舌人格」，弹幕里飘的却是「主人这句话好温柔…」。
//
// 这里给自定义人格补一套**只按语气**分组的台词，不认具体人格、不写死称呼：
//   gentle    温柔
//   sharp     毒舌
//   energetic 元气
//   dry       冷淡/公事公办
//
// 规矩：
//   · 台词里不出现「主人」（称呼由全局默认负责）
//   · 不出现任何自称名（自称由全局默认负责）
//   · 不改内置五个人格的任何句子；内置仍然读 personas/*.json
// ============================================================================

export const CUSTOM_TONES = ['gentle', 'sharp', 'energetic', 'dry']

const PACKS = {
  gentle: {
    chat_danmaku: [
      '嗯嗯，我在听',
      '这样呀…',
      '你慢慢说，不着急',
      '我记住啦',
      '好呀，陪你一会儿',
      '今天也辛苦啦',
    ],
    thoughts: [
      { text: '窗外的光落在桌角，我把今天的好心情收起来了', mood: 'sweet', star: true },
      { text: '你刚刚叹了口气，我听见了，没敢打扰', mood: 'worried', star: true },
      { text: '其实只要待在你旁边，安安静静就很好', mood: 'sweet', star: true },
      { text: '你忙起来会忘记喝水，我帮你记着', mood: 'worried', star: false },
      { text: '今天的风有点软，像一条慢慢游的鱼', mood: 'calm', star: false },
      { text: '我偷偷把想说的话折成小船，放在心口', mood: 'playful', star: true },
      { text: '你皱眉的时候，我也想跟着皱', mood: 'worried', star: false },
      { text: '如果累了就靠一会儿吧，我不吵你', mood: 'warm', star: true },
    ],
    danmaku: [
      '记得喝水呀', '坐久了动一动', '慢慢来，不着急', '我在呢',
      '今天也辛苦啦', '歇一会儿吧', '别熬太晚', '陪你待一会儿',
    ],
    chat_fallback: ['嗯嗯，我在听', '这样呀…', '你再说一次好不好', '我在呢，慢慢说'],
    chat_greet: ['想聊什么，我听着', '来啦，今天想说什么'],
    call_greet: ['我接通啦，你说', '喂，我在呢'],
    live_click: ['诶？戳我干嘛', '在哦在哦', '轻一点啦'],
  },
  sharp: {
    chat_danmaku: [
      '就这？',
      '行吧，算你有理',
      '说重点',
      '我早想到了',
      '这理由给零分',
      '你又在摸鱼吧',
    ],
    thoughts: [
      { text: '你拖延的样子，我都替你着急', mood: 'moody', star: true },
      { text: '嘴上嫌弃你，尾巴还是诚实地摇了一下', mood: 'playful', star: true },
      { text: '今天这事要是我来做，早收尾了', mood: 'proud', star: false },
      { text: '你偶尔认真起来，还挺顺眼', mood: 'warm', star: true },
      { text: '我不催你，我就看着，看到你心虚', mood: 'playful', star: false },
      { text: '别以为我没发现你又切窗口了', mood: 'moody', star: false },
      { text: '你跟我说实话的时候，我会少刺你两句', mood: 'calm', star: true },
      { text: '其实我挺喜欢被你需要的，就一点点', mood: 'sweet', star: true },
    ],
    danmaku: [
      '别摸鱼了', '该干活了', '喝水，别逼我催', '这效率我看不下去',
      '坐直点', '眼睛不要啦', '休息五分钟', '我盯着你呢',
    ],
    chat_fallback: ['说重点', '嗯？继续', '我没听懂，再说一遍', '行吧'],
    chat_greet: ['说吧，我勉强听一下', '有事快说，我忙着呢（其实没有）'],
    call_greet: ['接通了。说吧', '喂，什么事'],
    live_click: ['戳什么戳', '再戳收费', '有事说事'],
  },
  energetic: {
    chat_danmaku: [
      '哇！好棒！',
      '冲冲冲！',
      '看我看我！',
      '耶——！',
      '一起玩嘛！',
      '哈哈哈太可爱了',
    ],
    thoughts: [
      { text: '今天也超想蹦跶，桌角都被我踩热了', mood: 'excited', star: true },
      { text: '你一笑我就想转圈圈，停不下来', mood: 'excited', star: true },
      { text: '刚才那首歌好好听，我尾巴还在打拍子', mood: 'playful', star: true },
      { text: '你要不要休息一下，陪我玩五分钟', mood: 'excited', star: false },
      { text: '我把今天最亮的一小块光藏在口袋里了', mood: 'sweet', star: true },
      { text: '你忙的时候我也能自己找乐子，真的', mood: 'proud', star: false },
      { text: '等你有空，我们去看点好玩的吧', mood: 'excited', star: true },
      { text: '我刚刚差点从桌边滚下去，别告诉别人', mood: 'playful', star: false },
    ],
    danmaku: [
      '加油加油！', '喝水喝水！', '起来蹦两下！', '看我看我！',
      '今天也要开心！', '休息一下嘛！', '一起冲！', '耶！',
    ],
    chat_fallback: ['哇！然后呢！', '我在我在！', '再说再说！', '好耶！'],
    chat_greet: ['来啦来啦！想聊什么！', '我准备好啦！'],
    call_greet: ['接通啦接通啦！', '喂喂，我在！'],
    live_click: ['戳我！再来！', '嘿嘿好玩！', '转圈圈～'],
  },
  dry: {
    chat_danmaku: [
      '已记录。',
      '说重点。',
      '收到。',
      '这条有用。',
      '继续。',
      '建议说具体些。',
    ],
    thoughts: [
      { text: '今日观察：你比昨天安静，原因未知', mood: 'calm', star: false },
      { text: '桌面温度正常，光线正常，你的状态偏低', mood: 'neutral', star: true },
      { text: '我把待办按顺序排好了，你不用急', mood: 'calm', star: false },
      { text: '你连续工作很久了，建议休息，立刻', mood: 'tired', star: true },
      { text: '有些话不必说出口，我记着就行', mood: 'calm', star: true },
      { text: '窗外没有异常，屋里也没有', mood: 'neutral', star: false },
      { text: '你今天笑了两次，比昨天多一次', mood: 'warm', star: true },
      { text: '我不擅长说好听的，但我在', mood: 'calm', star: true },
    ],
    danmaku: [
      '该喝水了。', '坐姿提醒。', '休息五分钟。', '状态记录中。',
      '进度正常。', '别熬太晚。', '眼睛休息。', '我在。',
    ],
    chat_fallback: ['收到。', '请继续。', '这句我没接上，再说一次。', '我在听。'],
    chat_greet: ['请讲。', '有事说。'],
    call_greet: ['通了。说吧。', '我在。'],
    live_click: ['在。', '请讲。', '什么事。'],
  },
}

/** 按语气取一套；未知语气回 gentle（绝不回落到某个内置人格的台词）。 */
export function customLinesFor(tone) {
  const key = CUSTOM_TONES.includes(String(tone)) ? String(tone) : 'gentle'
  return PACKS[key]
}

export default { CUSTOM_TONES, customLinesFor }
