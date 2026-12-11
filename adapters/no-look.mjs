// adapters/quiet.mjs —— 聊天 / 会议：**看，但只说状态、绝不复述内容**
// ============================================================================
// 文件名 no-look.mjs 是历史遗留：旧版它有权拒看（needs.screen='never'）。
// 2026-10-30 方向纠正后适配器**不再有否决权** —— 现在它的职责是：
//   主人授权看聊天/会议时，把问题问得**足够克制**：
//     · 只描述"在聊天/在开会、几个人、大概什么氛围"
//     · 🔴 绝对不复述聊天内容、别人说的话、别人的名字、会议主题
//   主人的隐私由授权表管；**别人的**隐私由这里的提示词管。
// ============================================================================

const KINDS = ['chat', 'meet']

export default {
  id: 'quiet',
  kind: 'chat',
  displayName: '聊天/会议（只说状态）',
  channel: 'vision',

  match(scene) {
    if (!scene) return 0
    return KINDS.includes(scene.kind) ? 0.9 : 0
  },

  question(scene, state) {
    const kind = (scene && scene.kind) || 'chat'
    const bits = [
      kind === 'meet'
        ? '主人在开会。请只描述：大概几个人、是视频会还是语音、主人在不在说话、屏幕共享了什么**类型**的东西。'
        : '主人在聊天。请只描述：大概几个窗口、聊得热不热闹、主人在打字还是在看。'
        + '🔴 **绝对不要**复述任何聊天内容、别人说的话、任何人的名字、群名、消息原文。',
    ]
    if (state && state.prevSummary) {
      bits.push(`· 上次你看到的是「${state.prevSummary}」，这次有变化吗`)
    }
    return bits.join('\n')
  },

  brief(scene) {
    const k = (scene && scene.kind) || 'chat'
    if (k === 'meet') {
      return '主人在开会。你安静陪着；要说话也是轻轻说。**会议里的事一个字都不外传**。'
    }
    return '主人在聊天。**聊天内容你看见了也烂在肚子里**，只说"在忙着聊呢"这种程度。'
  },
}
