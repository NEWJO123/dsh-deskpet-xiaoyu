// adapters/board.mjs —— 五子棋（复用已有的棋盘识别，**不需要视觉模型**）
// ============================================================================
// 这是"通道等级"最好的例子：
//   棋盘识别的结论来自 tools/board-scan.ps1 的图像算法（Otsu + 网格拟合），
//   是**算出来的**，不是模型猜的 ⇒ channel: 'hud'（读屏幕上的确定信息）。
//   所以这个适配器 `needs.screen: 'never'` —— 它压根不需要 vision.look()。
// ============================================================================

export default {
  id: 'board',
  kind: 'board',
  displayName: '下棋',
  needs: { screen: 'never', audio: false, uia: false, channel: 'hud' },
  channel: 'hud',

  match(scene) {
    if (!scene) return 0
    if (scene.kind !== 'board') return 0
    return scene.from === 'fingerprint' ? 0.95 : 0.6
  },

  /* 不需要看图 —— 棋盘识别走 board-scan.ps1，这里返回空表示"别为我看图" */
  question() { return '' },

  brief(scene) {
    return `主人在下五子棋。棋盘由本机的棋盘识别脚本读（不是猜的），`
      + `需要建议时给坐标和理由，别乱支招。`
  },
}
