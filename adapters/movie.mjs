// adapters/movie.mjs —— 影视（电影/剧集/本地播放）
// ============================================================================
// 这是"影视场景"的适配器。它解决一个具体的老问题：
//   「能不能提前知道恐怖情节要来了？」
//
// ## 为什么**不能**用网上查到的片单时间点
//   版本不同（导演剪辑/院线版/电视版）、剪辑不同、倍速不同、片头片尾不同
//   ⇒ 网上时间点和你屏幕上这一刻**对不上**，预警会精准地错。
//   ⇒ 本适配器**不用时间轴**，用的是三样可靠的东西：
//     ① 影片身份（窗口标题 + 视觉确认）
//     ② 进度锚点（播放器时间码，或主人手动点一次"从这里开始"）
//     ③ 画面本身（模型看这一帧在演什么）
//
// ## 恐怖预警怎么做才诚实
//   · **秒级预警不靠模型**：靠本机的亮度骤降/帧差突变/音频能量（本地信号，
//     毫秒级、零延迟、不会错位）。这条已经在 companion 的恐怖状态机里。
//   · **模型负责"事后理解"**：这一段在演什么、气氛怎么样、有没有吓人元素。
//     它给的是**内容判断**，不是"还有 30 秒就要吓人了"的倒计时。
//   ⇒ 两者分工明确：本地信号负责"要出事了"，模型负责"这是什么东西"。
//
// ## 进度锚点（手动一次，长期有效）
//   `petMovieAnchor` = "片名@当前时间"，主人看到片头时点一下面板里的
//   「我看到这了」按钮。之后她就能按锚点推算"大概看到哪了"，
//   并且**每次都标成"推算"**，不是"确定的"。
// ============================================================================

export default {
  id: 'video.movie',
  kind: 'video',
  displayName: '影视',
  /* 影视值得看；恐怖预警另走本地信号，不靠模型 */
  needs: { screen: 'event', audio: false, uia: false, channel: 'vision' },
  channel: 'vision',

  match(scene) {
    if (!scene) return 0
    if (scene.kind !== 'video') return 0
    /* 已经有更专门的 video 适配器在前面（它更贴"看视频"），
     * 这里留给"看起来像在放片子"的场景：本地播放器/影院模式 */
    if (scene.from === 'fingerprint' && /potplayer|vlc|mpv|movies/i.test(String(scene.appId || ''))) return 0.55
    return 0.2
  },

  question(scene, state) {
    const bits = [
      '这是主人在看的片子画面。请说清：',
      '· 这一段正在演什么（人物、地点、动作）',
      '· 画面风格像什么类型（恐怖/悬疑/喜剧/动作/爱情/动画）',
      '· 有没有吓人的元素（突然出现的人影、黑暗角落、异常光源）',
    ]
    if (scene && scene.genreHint === 'horror') {
      bits.push('· 这部看起来是恐怖片：重点留意有没有"要出事了"的画面信号')
    }
    if (state && state.prevSummary) {
      bits.push(`· 上一次你看到的是「${state.prevSummary}」，说说这次变了什么`)
    }
    return bits.join('\n')
  },

  brief(scene, state) {
    const title = (scene && scene.title) ? String(scene.title).slice(0, 40) : ''
    const anchor = state && state.anchor ? `（主人说看到「${state.anchor}」了）` : ''
    return `主人在看片子${title ? '：' + title : ''}${anchor}。`
      + '你可以吐槽、评论、陪着看；**别剧透、别编剧情**。'
      + '如果你要说"快到了"这类话，必须基于已经看到的画面，别拿网上的时间点说事。'
  },

  /**
   * 进度锚点：主人手动校一次，之后都是**推算**。
   * @param {object} input { anchor: "片名@时间", now }
   */
  progress(input) {
    const raw = String(input?.anchor || '').trim()
    if (!raw) return null
    const at = raw.indexOf('@')
    const title = at >= 0 ? raw.slice(0, at).trim() : raw
    const stamp = at >= 0 ? raw.slice(at + 1).trim() : ''
    return {
      title,
      stamp,
      at: Number(input?.now) || Date.now(),
      estimated: true,
      note: '这是主人手动给的锚点，之后的位置都是**推算**，不是确定的',
    }
  },
}
