// adapters/donotstarve.mjs —— 《饥荒》专属适配器
// ============================================================================
// 这是"游戏适配器"的第一份**具体**实现，用来证明一件事：
//   不同游戏需要不同的理解策略，不能假设所有游戏都能直接读内部状态。
//
// ## 饥荒能读到什么、读不到什么（诚实分层）
//   ① 天数/季节（右上角的第 N 天 + 季节钟）
//      · HUD 上的**数字**：可以用「裁一小块 + 视觉模型读」拿到 —— 属于 vision 级
//      · 也可以靠**季节图标颜色**判断 —— 那属于 hud 级（算出来的）
//   ② 血量/饥饿/理智
//      · 饥荒 UI 上是三个**图标化的表**（心/胃/脑），没有数字
//      · 表的填充比例可以按颜色/明暗量出来 —— hud 级
//   ③ 背包、装备、角色属性
//      · 要开背包 UI 才看得到 ⇒ **不读**（不模拟按键、不越权操作）
//
// ## 🔴 三条硬规矩
//   1. 通道必须分开标：
//      `hud`  = 本机算出来的（颜色/像素比例）—— 可靠
//      `vision` = 模型看图读的（天数数字）—— 可能有误，置信度要低
//      UI 上要分开显示，不许混成一句"她知道我的血量"。
//   2. **不装 mod**（主人明令第一阶段只做 HUD 读取）。
//      以后要更准，唯一正路是 mod 导出状态 —— 那是 `channel:'mod'`，要主人点头。
//   3. 读不到就说读不到。她不会为了显得有用而编一个血量。
//
// ## 需要的配置
//   `petHudRegion` = HUD 那块的屏幕区域 "x,y,w,h"（主人对着屏幕量一次）
//   没设 ⇒ 这个适配器只做 vision 级（整屏看），不量颜色。
// ============================================================================

export default {
  id: 'game.donotstarve',
  kind: 'game',
  displayName: '饥荒',
  needs: { screen: 'event', audio: false, uia: false, channel: 'hud' },
  channel: 'hud',

  /** 只接管《饥荒》本体（appId 是指纹库认出来的，不是"随便一个游戏"） */
  match(scene) {
    if (!scene) return 0
    if (scene.appId === 'game.donotstarve') return 0.98
    if (scene.kind !== 'game') return 0
    /* 标题里出现"饥荒"也算（指纹没命中时的兜底） */
    if (/饥荒|don'?t starve/i.test(String(scene.title || '') + String(scene.label || ''))) return 0.8
    return 0
  },

  question(scene, state) {
    const bits = [
      '这是《饥荒》的画面。请只回答你**真正看清**的东西：',
      '· **如果第二张图是右上角时钟放大图：先读钟盘的指针/高亮段和分段颜色**',
      '  - 黄色段=白天（day），橙色段=黄昏（dusk），深蓝色段=夜晚（night）',
      '  - 看不清指针/分段就写 time.phase=unknown，**不要用画面亮不亮猜时间**',
      '· 右上角的「第几天」（如果你看得清就给数字，看不清就说看不清）',
      '· 现在的季节（春夏秋冬，能从图标/颜色判断就说，判断不了就说看不出来）',
      '· 屏幕上有几个角色、他们在做什么',
      '· 有没有明显的危险（怪物、火灾、尸体、掉血）',
    ]
    if (state && state.prevSummary) {
      bits.push(`· 上一次你看到的是「${state.prevSummary}」，这次变了什么`)
    }
    return bits.join('\n')
  },

  /** 给模型的局部放大区域（归一化到游戏窗口）。饥荒的时钟/天数在右上角。
   *  真机量过：时钟只占右上角约 11% 宽、11.5% 高；框太大时树木/生命图标
   *  会污染颜色和指针检测，天数 OCR 也会被裁掉。 */
  roi(scene) {
    return { x: 0.89, y: 0.01, w: 0.11, h: 0.115, label: '右上角时钟/天数' }
  },

  /** 给模型的场景简报：让她知道这是《饥荒》，并且知道自己的"数数"是弱项 */
  brief(scene) {
    return '主人在玩《饥荒》。'
      + '右上角有时钟和天数；**时间只能从右上角钟盘读，环境亮不亮不算证据**。'
      + '你可以陪玩、吐槽、在危险时提醒，但**血量/天数你多半看不清** —— '
      + '看不清就直说"看不清"，这比编一个数字有用得多。'
  },

  /**
   * HUD 级观察：本机量颜色（可验证的测量）。
   * @param {object} input
   *   { region }  "x,y,w,h"（主人设的 HUD 区域），没设就返回 null
   * @param {object} tools
   *   hudRead(region) -> Promise<{colors:{red,amber,violet,green,blue,other}, luma, darkRatio, ...}>
   */
  async hud(input, tools) {
    const region = String(input?.region || '').trim()
    if (!region || typeof tools?.hudRead !== 'function') return null
    try {
      const r = await tools.hudRead(region)
      if (!r || !r.ok) return null
      const c = r.colors || {}
      /* 只报**测量到的比例**，不翻译成"血量 62%"——
       * 那个映射需要真机标定，没标定就报比例，诚实。 */
      return {
        region,
        sample: r.sample,
        ratios: {
          red: c.red, amber: c.amber, violet: c.violet,
          green: c.green, blue: c.blue, other: c.other,
        },
        luma: r.luma,
        darkRatio: r.darkRatio,
        calibrated: false,
        note: '这些是 HUD 区域里的颜色占比（量出来的），还没标定成血量/饥饿/理智',
      }
    } catch {
      return null
    }
  },
}
