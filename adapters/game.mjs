// adapters/game.mjs —— 游戏场景
// ============================================================================
// 🔴 诚实说明（别自欺）：
//   现在**还没有**读游戏内部状态的能力 —— 没有 mod 通道、HUD 识别也还没做。
//   所以本适配器声明 `channel: 'vision'`：它给的判断**全部来自模型看图**，
//   置信度本来就低，UI 上必须标"这是猜的"。
//
//   等 HUD 读取做完（读天数/季节/血条那些固定位置的数字），
//   把 channel 改成 'hud'，那时候的结论才是"读到的"，不是"猜的"。
// ============================================================================

export default {
  id: 'game',
  kind: 'game',
  displayName: '玩游戏',
  needs: { screen: 'event', audio: false, uia: false, channel: 'vision' },
  channel: 'vision',

  match(scene) {
    if (!scene) return 0
    if (scene.kind !== 'game') return 0
    return scene.from === 'fingerprint' ? 0.85 : 0.45
  },

  question(scene, state) {
    const bits = [
      '这是主人在玩的游戏画面。请只说你真正看清的内容：',
      '· 当前游戏/场景（如果已经确认过游戏名，直接用它；没确认就别编）',
      '· 画面里的人物、怪物、道具、任务提示、地图/场景和 UI 元素',
      '· 当前正在发生什么（战斗、对话、探索、菜单、过场、暂停）',
      '· 有没有明显的危险信号（血条见底、怪物逼近、倒计时、警告文字）',
      '· 有没有能读出来的数字（等级、金币、时间、数量）——**读不清就说读不清**',
      '· 如果画面里有时间/时钟/状态条：只读你真的看清的；时间不许用画面亮度猜，看不清就写 unknown',
      '· 和上一次相比，画面变化了什么',
    ]
    if (state && state.subjectName) bits.unshift(`【已确认游戏】${state.subjectName}。请结合这个游戏的档案理解画面；档案里没有的不要编。`)
    if (scene && /饥荒|don'?t starve/i.test(String(scene.title) + ' ' + String(scene.label))) {
      bits.push('· 这是《饥荒》：特别注意左上角的天数/季节、左下或右下的血量饥饿理智三条')
    }
    if (state && state.prevSummary) {
      bits.push(`· 上一次你看到的是「${state.prevSummary}」，说说这次变了什么`)
    }
    return bits.join('\n')
  },

  brief(scene) {
    const label = (scene && scene.label) || '游戏'
    return `主人在玩${label}。你在旁边看，可以吐槽和提醒，`
      + `但**不许把猜的当成确定的** —— 看不清就说看不清。`
  },
}
