// adapters/reading.mjs —— 小说 / 阅读器场景
// ============================================================================
// 2026-11-05 主人：「如果我在看小说的话，你怎么解决？」
//
// 这一层不自己读屏：perceiver 先把当前页可见文字（UIA / OCR）拿到，
// 再把文字作为上下文交给 vision。适配器只负责把问题问对：
//   · 主人在看什么书、看到哪一段
//   · 这一页/这一段的剧情和人物关系
//   · 不剧透、不续写、不编没读到的字
// ============================================================================

export default {
  id: 'reading',
  kind: 'reading',
  displayName: '看小说',
  needs: { screen: 'event', audio: false, uia: true, channel: 'vision' },
  channel: 'vision',

  match(scene) {
    if (!scene) return 0
    if (scene.kind !== 'reading') return 0
    return scene.from === 'fingerprint' || scene.from === 'url' ? 0.95 : 0.6
  },

  question(scene, state) {
    const bits = [
      '主人在看小说/阅读页。请先说清主人在做什么，再基于随附的【当前页可见文字】回答：',
      '· 主人在看什么书/什么类型的阅读内容',
      '· 当前这一页/这一段讲到哪里（人物、动作、发生了什么）',
      '· 如果有对话或关键句，可以概括，不要整段照抄',
      '🔴 不剧透后文、不续写、不编造没读到的文字；文字为空就明确说“这页没读出来”。',
    ]
    if (state && state.prevSummary) {
      bits.push(`· 上次你看到的是「${state.prevSummary}」，这次翻到哪了`)
    }
    return bits.join('\n')
  },

  brief(scene) {
    const label = (scene && scene.label) || '小说'
    return `主人在看${label}。你是趴在旁边一起看的人：可以聊当前段落、人物和感受，`
      + '但不许剧透、不许假装读到了没读出来的内容。'
  },
}
