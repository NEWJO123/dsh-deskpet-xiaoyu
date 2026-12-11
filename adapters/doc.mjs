// adapters/doc.mjs —— 文档 / 表格 / PDF 的**增强**适配器
// ============================================================================
// 🔴 2026-10-30 方向纠正：不再硬拦（旧版 needs.screen='never' 已废）。
//    看不看由主人的授权表决定；适配器只把问题问得更好。
//    隐私分寸由提示词承担：描述"在看什么类型的东西、进行到哪"，
//    **不念正文、不念标题里的私人内容**。
// ============================================================================

export default {
  id: 'doc',
  kind: 'doc',
  displayName: '看文档',
  channel: 'vision',

  match(scene) {
    if (!scene) return 0
    if (scene.kind !== 'doc') return 0
    return scene.from === 'fingerprint' ? 0.9 : 0.5
  },

  question(scene, state) {
    const bits = [
      '主人在看文档/表格/PDF。请描述：',
      '· 主人在做什么（在读/在编辑/在填表/在对比）',
      '· 什么软件、在看什么**类型**的东西（报告/账表/合同/说明书）',
      '· 进行到哪了（刚打开/看到一半/在编辑/快看完）',
      '· 有没有明显的状态（全屏阅读/对比两个窗口/打印预览）',
      '🔴 **不要念出文档正文和标题原文** —— 说类型、活动和进度就够',
    ]
    if (state && state.prevSummary) {
      bits.push(`· 上次你看到的是「${state.prevSummary}」，这次变了什么`)
    }
    return bits.join('\n')
  },

  brief(scene) {
    const label = (scene && scene.label) || '文档'
    return `主人在看${label}。陪着就好，可以提醒休息；**别复述内容**。`
  },
}
