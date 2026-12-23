/**
 * dsh-deskpet-xiaoyu —— 浏览器半端（设置 → 桌宠）
 * ============================================================================
 *
 * ⭐ 2026-10-25 深夜 搬家后重写。原来是「开关 / 人格 / 弹幕 / 走动」四样，
 *   现在要承载**全部**桌宠能力，所以按「主人会问的问题」分组，不是按字段分组：
 *
 *    ① 她                —— 总开关 + 状态（在跑/休息/下班）+ 心情/称呼 + 叫她回来
 *    ② TA是谁            —— 人格（含自定义）
 *    ③ 她怎么说话看      —— 弹幕三态 + 语音 + 音色
 *    ④ 真视觉            —— 只有一个「看屏幕」总开关；场景范围/测试收进高级诊断
 *    ⑤ 她的记忆          —— 记忆库 + 导出/清空（日记在同一张「她」卡里展开）
 *
 * ## 设计规矩（踩过的都写在这）
 *   · **任何 disabled 都必须当场说清为什么** —— 只变灰不解释 = 让主人猜 = 他以为坏了。
 *     （抖音插件那边就栽在这上面：开关变灰 + 文案还写"开着"，主人报"关不掉"。）
 *   · 状态一律给**人话**，技术参数降级成小字。主人要的是"她在干嘛"，不是字段名。
 *   · 面板只调用 /api/deskpet/*，不碰任何别的插件 —— 联动也走状态源的**结果**，
 *     不自己去读别人的家目录（那样拆分就白拆了）。
 */
window.__ModuleLoader__.load({
  id: 'dsh-deskpet-xiaoyu',
  factory: (require) => {
    const React = require('react')
    const h0 = React.createElement
    const API = '/api/deskpet'

    // ⚠️ 改面板就把这个数字 +1 —— 排障时一眼能看出浏览器跑的是不是新面板
    //    b59 = 2026-11-24 称呼：全局默认 + 每张形象卡单独设置（跟随全局/用卡名/恢复）
    //    b52 = 2026-11-19 环境页：一键安装常驻（全好也不消失）+ 逐项进度 + 演示安装流程
    //    b51 = 2026-11-18 「环境配置」页：自动检查运行依赖 + 一键安装；不能自动装的项给步骤和 DSH 指令
    //    b50 = 2026-11-17 Windows 首发：宿主没编译时面板可直接一键编译（不用用户碰 PowerShell）
    //    b49 = 2026-11-17 形象卡三层收纳：总区可收 / 当前+最近 / 全部搜索；单卡只开一张，新增「使用」按钮
    //    b48 = 2026-11-14 实验预览加「和豆包打电话」纯说明卡（无按钮）：装 VB-CABLE → CABLE Output 设默认录音 → 豆包更多技能里打电话
    //    b36 = 2026-11-07 语音设置：微软语音去掉保存按钮（选完即存）；形象卡「高级：声音」
    //         增加音调和可编辑的试听台词；按钮全部图标+文字，去掉重复按钮
    //    b35 = 2026-11-07 设置页重整：隐藏相声模式只留脱口秀；语音独立分组（默认声音+高级）；
    //         形象卡保留「绑定声音」；所有关键按钮加图标并去掉重复的试听/停止/保存
    //    b34 = 2026-11-07 八项全修：形象卡按 DSH 官方设置行重做（缩略图 56/整行可点/
    //         ⋯ 菜单/高级折叠）；语音重设计（三来源 + 获取模型，旧语音档案入口删除）；
    //         情绪余温面板可见
    //    b33 = 2026-11-07 导入卡的缩略图改用「图层压平」（AI 拆图 PSD 的合成图全透明
    //         ⇒ 原来生成的缩略图是一张空白图，卡片上什么都看不到）；
    //         已经有了的空白卡会自动补一张，缩略图地址带 mtime 防缓存
    //    b32 = 2026-11-07 主人定夺：分组标题「她是谁」→「TA是谁」；
    //         「TA是谁」下面的语音绑定四行已删（多余，声音只跟形象卡走）
    //    b31 = 2026-11-07 相声角色绑定收进「桌宠形象 → 绑定设置」（原来裸在相声模式卡片里）；
    //         只显示当前表演形式生效的行
    //    b30 = 2026-11-06 设计表情改为独立浏览器窗口；相声角色绑定收口为一张表
    //    b29 = 2026-11-06 音调/试听/删除按钮全部加反馈
    //    b28 = 2026-11-06 形象卡：默认小鱼也进卡；声音档案收进卡片「管理声音」；去掉重复语音栏
    //    b27 = 2026-11-06 形象卡：可改名卡片（声音/动作/表情）+ 统一可收起绑定表 + PSD 多选导入
    //    b26 = 2026-11-06 全量修复 20 项：提示分支/破图/下拉缺失项/provider 下拉
    //    b25 = 2026-11-05 相声卡：脱口秀/双口 + 两只桌宠绑定 + 角色绑定 + 显隐偏好
    //    b24 = 2026-11-05 形象卡加「设计表情」入口，打开 Pet Studio
    //    b23 = 2026-11-05 形象↔人格↔语音绑定 + 语音档案库（试听/音调/语速）
    //    b22 = 2026-11-05 桌宠设置新增「桌宠形象」：导入 .dshpet / 列表 / 使用 / 删除
    //    b20 = 2026-11-05 单一视觉权限 + 去重 + DSH 官方控件几何（Button/Switch/SegmentedControl）
    //    b19 = 2026-11-05 DSH Native Settings：DSH 语义 token / R20 设置卡 / 原生下划线页签
    //    b18 = 2026-11-05 Apple Settings 风格：顶部 Segmented 导航（桌宠设置第一项）+ 分组列表
    //    b17 = 2026-11-05 砍掉 ④联动 / ⑤脑子 / ⑥主动陪伴 / ⑧游戏HUD 四组（主人：多余）
    //    b13 = 2026-11-03 语音服务/音色/Key + 相声模式 + 游戏重要信息播报
    //    b12 = 2026-11-01 游戏陪伴改成 5 秒级抓图：1 秒调度 + 按开始计时 + 30 秒去重
    //    b11 = 2026-11-01 游戏专区加「游戏陪伴设置」：看画面节奏 + 每小时/每天预算（0=不限）
    //    b10 = 2026-11-01 游戏专区「游戏陪伴」：看画面 + 全屏弹幕 + 语音同文
    //    b9 = 2026-11-01 桌宠设置最下面加「高级设置 → 拖动方式」切换
    //    b8 = 2026-11-01 阶段 1：游戏专区（识别/理解/攻略/预设/记忆/纠错）
    //    b7 = 2026-11-01 阶段 0：四页签（游戏/电影/实验预览/桌宠设置）+ 小小鱼搬实验预览
    //    b43 = 2026-11-09：后端 windows-mcp → agent-desktop（**界面无新增**）
    const PANEL_BUILD = 59

    /** DSH 官方 primitives 的本地等价实现（当前安装的 DSH 还没有 ui-primitives 包）。
     *  几何/状态/焦点样式逐条照官方 Button.module.css 抄，只换 class 前缀；不自己发明形状。
     *  ⭐ 2026-11-29 主人：纯文字按钮「明明是按钮却只有深色文字」——默认变体从 ghost
     *  改成 outline（0.5px 细边）：带文字的按钮一律有细边、轻但有形；
     *  只有纯图标按钮保留 ghost（图标本身可点性足够，密集行加细边反而乱）。 */
    function Button({ variant, size = 'md', icon, children, ...rest }) {
      const v = variant || (children == null ? 'ghost' : 'outline')
      return h0('button', {
        type: 'button',
        'data-dsh-button': '',
        'data-variant': v,
        'data-size': size,
        ...rest,
      }, icon != null ? h0('span', { 'data-dsh-button-icon': '' }, icon) : null, children)
    }

    /* ⭐ 2026-11-07：面板图标。全部内联 SVG（16×16，currentColor），
     *   不依赖图标库。按钮统一「图标 + 文字」，纯图标按钮必须带 aria-label/title。 */
    const svgIcon = (...children) => h0('svg', {
      width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none',
      stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round',
      'aria-hidden': 'true',
    }, ...children)
    const I = {
      plus: () => svgIcon(h0('path', { key: 'p', d: 'M8 3v10M3 8h10' })),
      upload: () => svgIcon(
        h0('path', { key: 'a', d: 'M8 11V3M5 6l3-3 3 3' }),
        h0('path', { key: 'b', d: 'M3 13h10' })),
      play: () => svgIcon(h0('path', { key: 'p', d: 'M5 3.5v9l8-4.5z', fill: 'currentColor', stroke: 'none' })),
      stop: () => svgIcon(h0('rect', { key: 'r', x: 4, y: 4, width: 8, height: 8, rx: 1, fill: 'currentColor', stroke: 'none' })),
      more: () => svgIcon(
        h0('circle', { key: 'a', cx: 3.5, cy: 8, r: 1, fill: 'currentColor', stroke: 'none' }),
        h0('circle', { key: 'b', cx: 8, cy: 8, r: 1, fill: 'currentColor', stroke: 'none' }),
        h0('circle', { key: 'c', cx: 12.5, cy: 8, r: 1, fill: 'currentColor', stroke: 'none' })),
      pencil: () => svgIcon(
        h0('path', { key: 'a', d: 'M3 13l1-3 7-7 2 2-7 7z' }),
        h0('path', { key: 'b', d: 'M9 4l2 2' })),
      palette: () => svgIcon(
        h0('path', { key: 'a', d: 'M8 2a6 6 0 1 0 0 12h1a1.5 1.5 0 0 0 0-3h-.5a1.5 1.5 0 0 1 0-3H10A6 6 0 0 0 8 2z' }),
        h0('circle', { key: 'b', cx: 5.2, cy: 6, r: .7, fill: 'currentColor', stroke: 'none' }),
        h0('circle', { key: 'c', cx: 8, cy: 5, r: .7, fill: 'currentColor', stroke: 'none' }),
        h0('circle', { key: 'd', cx: 5.4, cy: 9, r: .7, fill: 'currentColor', stroke: 'none' })),
      trash: () => svgIcon(
        h0('path', { key: 'a', d: 'M3 4h10M6 4V2h4v2' }),
        h0('path', { key: 'b', d: 'M5 4l1 9h4l1-9' })),
      /* ⭐ 2026-11-08：她说记错了（跟垃圾桶分开：这条保留链条，以后还能再记对的）。 */
      wrong: () => svgIcon(
        h0('path', { key: 'a', d: 'M3 8l3 3 7-7' }),
        h0('path', { key: 'b', d: 'M11 12l2 2M13 12l-2 2' })),
      check: () => svgIcon(h0('path', { key: 'p', d: 'M3 8l3 3 7-7' })),
      x: () => svgIcon(h0('path', { key: 'p', d: 'M4 4l8 8M12 4l-8 8' })),
      refresh: () => svgIcon(h0('path', { key: 'p', d: 'M13 8a5 5 0 1 1-1.5-3.5M13 3v3h-3' })),
      copy: () => svgIcon(
        h0('rect', { key: 'a', x: 5, y: 5, width: 8, height: 8, rx: 1 }),
        h0('path', { key: 'b', d: 'M3 10V3h7' })),
      folder: () => svgIcon(h0('path', { key: 'p', d: 'M2 4h4l1 2h7v7H2z' })),
      mic: () => svgIcon(
        h0('rect', { key: 'a', x: 6, y: 2, width: 4, height: 7, rx: 2 }),
        h0('path', { key: 'b', d: 'M4 8a4 4 0 0 0 8 0M8 12v2' })),
      speaker: () => svgIcon(
        h0('path', { key: 'a', d: 'M3 6h3l3-3v10l-3-3H3z' }),
        h0('path', { key: 'b', d: 'M11 5.5a3.5 3.5 0 0 1 0 5' })),
      chevron: () => svgIcon(h0('path', { key: 'p', d: 'M6 3l4 5-4 5' })),
      sliders: () => svgIcon(
        h0('path', { key: 'a', d: 'M3 4h10M3 8h10M3 12h10' }),
        h0('circle', { key: 'b', cx: 6, cy: 4, r: 1.2, fill: 'currentColor', stroke: 'none' }),
        h0('circle', { key: 'c', cx: 10, cy: 8, r: 1.2, fill: 'currentColor', stroke: 'none' }),
        h0('circle', { key: 'd', cx: 5, cy: 12, r: 1.2, fill: 'currentColor', stroke: 'none' })),
      /* 环境配置页的小图标：线条跟 DSH 设置页一致，不引入图标库。 */
      window: () => svgIcon(
        h0('rect', { key: 'a', x: 2, y: 3, width: 12, height: 10, rx: 2 }),
        h0('path', { key: 'b', d: 'M2 6h12M5 4.5h.01M7 4.5h.01' })),
      image: () => svgIcon(
        h0('rect', { key: 'a', x: 2, y: 3, width: 12, height: 10, rx: 2 }),
        h0('circle', { key: 'b', cx: 5.5, cy: 6.2, r: .9, fill: 'currentColor', stroke: 'none' }),
        h0('path', { key: 'c', d: 'M3.2 12l3.1-3.1 1.9 1.9 2-2 3.6 3.4' })),
      heart: () => svgIcon(
        h0('path', { key: 'a', d: 'M8 13.4S2.6 10.2 2.6 6.3A2.8 2.8 0 0 1 8 5.2a2.8 2.8 0 0 1 5.4 1.1c0 3.9-5.4 7.1-5.4 7.1z' })),
      spark: () => svgIcon(
        h0('path', { key: 'a', d: 'M8 1.8l1.6 4 4.2.4-3.2 2.7 1 4.1L8 10.8 4.4 13l1-4.1-3.2-2.7 4.2-.4z' })),
      eye: () => svgIcon(
        h0('path', { key: 'a', d: 'M1.8 8s2.3-4 6.2-4 6.2 4 6.2 4-2.3 4-6.2 4S1.8 8 1.8 8z' }),
        h0('circle', { key: 'b', cx: 8, cy: 8, r: 1.7 })),
      film: () => svgIcon(
        h0('rect', { key: 'a', x: 2, y: 3, width: 12, height: 10, rx: 2 }),
        h0('path', { key: 'b', d: 'M5 3v10M11 3v10M2 6h3M2 10h3M11 6h3M11 10h3' })),
      cable: () => svgIcon(
        h0('path', { key: 'a', d: 'M5.5 10.5l5-5M4.2 7.8l-1.4 1.4a2.4 2.4 0 0 0 3.4 3.4l1.4-1.4M11.8 8.2l1.4-1.4a2.4 2.4 0 0 0-3.4-3.4L8.4 4.8' })),
      search: () => svgIcon(
        h0('circle', { key: 'a', cx: 7, cy: 7, r: 4.4 }),
        h0('path', { key: 'b', d: 'M10.4 10.4L14 14' })),
    }

    /** 老代码里大量 h('button', { 'dp-btn': '' }) —— 统一在 h 这一层转成 Button，
     *  这样每个按钮自动拿到官方几何，不再保留自绘按钮。 */
    const h = (tag, props, ...children) => {
      if (tag === 'button' && props && Object.prototype.hasOwnProperty.call(props, 'dp-btn')) {
        const { 'dp-btn': _legacy, ...rest } = props
        return h0(Button, rest, ...children)
      }
      return h0(tag, props, ...children)
    }

    const asJson = async (res) => {
      if (res.ok) return res.json()
      throw new Error('HTTP ' + res.status)
    }
    const jget = async (p) => asJson(await fetch(API + p, { credentials: 'same-origin' }))
    const jpost = async (p, body) => asJson(await fetch(API + p, {
      method: 'POST', credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body || {}),
    }))

    const CSS = `
/* 2026-11-05 DSH Native Settings：只使用 DSH 语义 token / 原生圆角尺度。
 * 参考运行时：@deepseek-ai/dsh-client-ui-settings-general 的 DeveloperToolsRow、
 * @deepseek-ai/dsh-client-ui-settings-plugins 的 PluginsSettingsSection、
 * @deepseek-ai/dsh-client-ui-settings-account 的 settings card。 */
[dp-page]{
  box-sizing:border-box;width:100%;max-width:760px;
  display:flex;flex-direction:column;gap:12px;padding:0;
  color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px;
}
[dp-head]{display:flex;flex-direction:column;gap:4px;}
[dp-heading]{margin:0;font-size:18px;font-weight:600;line-height:26px;}
[dp-intro]{margin:0;color:var(--dsw-alias-label-tertiary);font-size:13px;line-height:20px;}
/* 2026-11-10：顶部标题改用品牌区 [dp-brand]，旧的 [dp-head] 只剩兜底（不再有调用点）。 */
/* ⭐ 2026-11-10 品牌区：不再是「标题 + 一句功能说明」，而是"她是谁 / 在不在"。
   左侧头像是她在右键菜单里的同一个符号（鱼），右边状态胶囊一眼看出状态。 */
[dp-brand]{display:flex;align-items:center;gap:12px;padding:2px 0 4px;}
[dp-brand-avatar]{box-sizing:border-box;width:38px;height:38px;flex:none;border-radius:50%;
  display:flex;align-items:center;justify-content:center;color:#e8f4ff;
  background:radial-gradient(circle at 34% 28%, rgba(125,211,252,.55), rgba(56,189,248,.14));
  border:1px solid rgba(125,211,252,.45);
  box-shadow:0 0 18px rgba(56,189,248,.22), inset 0 1px 0 rgba(255,255,255,.25);}
[dp-brand-avatar] svg{width:21px;height:21px;display:block;fill:none;stroke:currentColor;
  stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round;}
[dp-brand-main]{display:flex;flex-direction:column;gap:3px;min-width:0;flex:1;}
[dp-brand-title]{display:flex;align-items:baseline;gap:6px;font-size:18px;font-weight:600;line-height:24px;}
[dp-brand-kind]{color:var(--dsw-alias-label-tertiary);font-weight:500;}
[dp-brand-sep]{color:var(--dsw-alias-label-tertiary);opacity:.55;font-weight:400;}
[dp-brand-name]{color:var(--dsw-alias-label-primary);}
[dp-brand-sub]{color:var(--dsw-alias-label-tertiary);font-size:12.5px;line-height:18px;
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
[dp-brand-state]{flex:none;display:inline-flex;align-items:center;gap:5px;
  padding:3px 9px;border-radius:999px;font-size:11.5px;line-height:16px;
  border:.5px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary);
  background:var(--dsw-alias-bg-layer-1);white-space:nowrap;}
[dp-brand-state]:before{content:'';width:6px;height:6px;border-radius:50%;flex:none;
  background:currentColor;opacity:.75;}
[dp-brand-state][data-tone="live"]{color:#2f9e6e;border-color:rgba(47,158,110,.38);}
[dp-brand-state][data-tone="rest"]{color:#b8862b;border-color:rgba(184,134,43,.40);}
[dp-brand-state][data-tone="off"]{color:var(--dsw-alias-label-tertiary);}
[dp-notice]{box-sizing:border-box;padding:8px 12px;border:.5px solid var(--dsw-alias-border-l2);
  border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-1);
  color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;}
[dp-tabs]{display:flex;align-items:flex-end;gap:22px;margin-top:2px;
  border-bottom:.5px solid var(--dsw-alias-border-l2);}
[dp-tab]{position:relative;border:0;background:0 0;padding:7px 1px 9px;cursor:pointer;
  color:var(--dsw-alias-label-tertiary);font:inherit;font-size:13px;line-height:20px;}
[dp-tab][data-on]{color:var(--dsw-alias-label-primary);}
[dp-tab][data-on]:after{content:'';position:absolute;left:0;right:0;bottom:-1px;height:2px;
  border-radius:2px 2px 0 0;background:var(--dsw-alias-label-primary);}
[dp-tab]:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));
  outline-offset:2px;border-radius:2px;color:var(--dsw-alias-label-primary);}
[dp-pane]{display:contents;}
[dp-group]{margin:8px 0 -4px;color:var(--dsw-alias-label-tertiary);
  font-size:12px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;}
[dp-card]{box-sizing:border-box;display:flex;flex-direction:column;gap:0;padding:0 16px;
  border:.5px solid var(--dsw-alias-settings-card-stroke);
  border-radius:var(--dsw-radius-xl);background:var(--dsw-alias-settings-card-fill);}
[dp-card] > [dp-title]{padding-top:16px;}
[dp-card] > [dp-title]:last-child{padding-bottom:16px;}
[dp-card] > [dp-sub]:first-child{padding-top:16px;}
[dp-card] > [dp-sub]:last-child{padding-bottom:16px;}
[dp-card] > [dp-note]:last-child{padding-bottom:16px;}
[dp-card] > [dp-card]{margin:12px 0;border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-layer-1);}
[dp-card] > [data-dsh-disclosure]{padding:10px 0;}
[dp-card] > [data-dsh-disclosure]:last-child{padding-bottom:16px;}
/* ── 形象卡：按 DSH 官方设置行重做（左图 / 中标题+副标题 / 右操作 + 展开） ── */
[dp-skin]{position:relative;border-top:.5px solid var(--dsw-alias-border-l2);padding:2px 0;}
[dp-skin]:first-of-type{border-top:0;}
[dp-skin-head]{display:flex;align-items:center;gap:12px;min-width:0;padding:10px 2px;border-radius:var(--dsw-radius-md);cursor:pointer;}
@media (hover:hover){[dp-skin-head]:hover{background:var(--dsw-alias-interactive-bg-hover);}}
[dp-skin-head]:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px;}
[dp-skin-preview]{box-sizing:border-box;width:56px;height:56px;object-fit:contain;flex:none;border-radius:10px;
  background:var(--dsw-alias-bg-layer-1);border:.5px solid var(--dsw-alias-border-l2);}
[dp-skin-preview][data-empty]{display:flex;align-items:center;justify-content:center;color:var(--dsw-alias-label-tertiary);
  font-size:10px;text-align:center;line-height:14px;}
/* ── 形象库：多张时三层收纳（总区 / 最近 / 全部），卡内一次只开一张 ── */
[dp-skin-library-head]{display:flex;align-items:center;gap:8px;min-width:0;padding:8px 0 4px;}
[dp-skin-library-toggle]{box-sizing:border-box;display:flex;align-items:center;gap:10px;flex:1;min-width:0;
  padding:8px 2px;border:0;border-radius:var(--dsw-radius-md);background:transparent;color:inherit;
  font:inherit;text-align:left;cursor:pointer;}
@media (hover:hover){[dp-skin-library-toggle]:hover{background:var(--dsw-alias-interactive-bg-hover);}}
[dp-skin-library-toggle]:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px;}
[dp-skin-library-title]{font-size:14px;font-weight:500;line-height:20px;color:var(--dsw-alias-label-primary);white-space:nowrap;}
[dp-skin-library-summary]{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
  color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;}
[dp-skin-library-body]{padding:0 0 6px;}
[dp-skin-group]{padding-top:4px;}
[dp-skin-group-title]{padding:5px 2px 2px;color:var(--dsw-alias-label-tertiary);font-size:11px;font-weight:600;
  letter-spacing:.05em;line-height:16px;}
[dp-skin-use]{height:28px!important;padding:0 9px!important;}
[dp-skin-more]{margin:6px 2px 2px;}
[dp-skin-modal]{width:min(760px,100%)!important;}
[dp-skin-grid]{display:grid;grid-template-columns:repeat(auto-fill,minmax(132px,1fr));gap:10px;
  max-height:54vh;overflow:auto;padding:4px 0 2px;}
[dp-skin-tile]{box-sizing:border-box;display:flex;flex-direction:column;align-items:stretch;gap:5px;min-width:0;
  padding:8px;border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-md);
  background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer;}
@media (hover:hover){[dp-skin-tile]:hover{background:var(--dsw-alias-interactive-bg-hover);}}
[dp-skin-tile]:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px;}
[dp-skin-tile][data-on]{border-color:var(--dsw-alias-brand-primary);
  background:color-mix(in srgb,var(--dsw-alias-brand-primary) 7%,transparent);}
[dp-skin-tile-img]{width:100%;aspect-ratio:1;object-fit:contain;border-radius:var(--dsw-radius-sm);
  background:var(--dsw-alias-bg-layer-1);}
[dp-skin-tile-img][data-empty]{display:flex;align-items:center;justify-content:center;color:var(--dsw-alias-label-tertiary);font-size:10px;}
[dp-skin-tile-name]{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;line-height:17px;font-weight:500;}
[dp-skin-tile-sub]{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary);font-size:11px;line-height:15px;}
/* ⭐⭐ 2026-12-15 创意工坊 2.0：发现 / 详情抽屉 / 已安装 / 收藏 / 投稿
 *   只使用 DSH 语义变量；封面舞台用低饱和分类色（深浅色主题下都是"画框"）。 */
[dp-ws]{display:flex;flex-direction:column;gap:10px;min-width:0;}
[dp-ws-head]{display:flex;align-items:center;gap:8px;flex-wrap:wrap;}
[dp-ws-head-title]{font-size:14px;font-weight:600;line-height:20px;color:var(--dsw-alias-label-primary);}
[dp-ws-head-sub]{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;}
[dp-ws-head-grow]{flex:1 1 auto;min-width:0;}
[dp-ws-subtabs]{display:inline-flex;align-items:center;gap:2px;padding:3px;border-radius:999px;align-self:flex-start;
  background:var(--dsw-alias-bg-layer-1);border:.5px solid var(--dsw-alias-border-l2);}
[dp-ws-subtab]{box-sizing:border-box;display:inline-flex;align-items:center;gap:5px;height:28px;padding:0 12px;border:0;border-radius:999px;
  background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12.5px;line-height:18px;cursor:pointer;white-space:nowrap;}
[dp-ws-subtab][data-on]{background:var(--dsw-alias-bg-overlay,var(--dsw-alias-surface-raised,#2a2f37));color:var(--dsw-alias-label-primary);font-weight:600;
  box-shadow:0 1px 2px rgba(0,0,0,.18);}
[dp-ws-subtab]:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px;}
[dp-ws-subtab-n]{display:inline-flex;align-items:center;justify-content:center;min-width:16px;height:16px;padding:0 4px;border-radius:999px;
  background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);font-size:10px;line-height:16px;font-weight:600;}
[dp-ws-subtab][data-on] [dp-ws-subtab-n]{background:color-mix(in srgb,var(--dsw-alias-brand-primary) 22%,transparent);color:var(--dsw-alias-label-primary);}
/* ── 精选横幅 ── */
[dp-ws-hero]{position:relative;box-sizing:border-box;display:flex;align-items:center;gap:18px;min-height:168px;padding:16px 18px;
  border-radius:var(--dsw-radius-xl);overflow:hidden;border:.5px solid var(--dsw-alias-border-l2);
  background:radial-gradient(120% 150% at 8% 0%,var(--ws-c1,rgba(86,190,255,.26)),transparent 62%),
    linear-gradient(135deg,var(--ws-c2,#1d2c44),var(--ws-c3,#111a2a));}
[dp-ws-hero]:after{content:'';position:absolute;right:-40px;top:-60px;width:220px;height:220px;border-radius:50%;
  background:radial-gradient(circle,rgba(255,255,255,.14),transparent 65%);pointer-events:none;}
[dp-ws-hero][data-cat="healing"]{--ws-c1:rgba(86,190,255,.30);--ws-c2:#1a3550;--ws-c3:#0e1c2c;}
[dp-ws-hero][data-cat="funny"]{--ws-c1:rgba(255,176,80,.30);--ws-c2:#3d2c16;--ws-c3:#22180c;}
[dp-ws-hero][data-cat="anime"]{--ws-c1:rgba(255,120,190,.28);--ws-c2:#3a223f;--ws-c3:#1f1226;}
[dp-ws-hero][data-cat="guofeng"]{--ws-c1:rgba(255,120,100,.26);--ws-c2:#3d231f;--ws-c3:#231311;}
[dp-ws-hero][data-cat="original"]{--ws-c1:rgba(150,130,255,.30);--ws-c2:#28244d;--ws-c3:#15132c;}
[dp-ws-hero][data-cat="other"]{--ws-c1:rgba(140,160,180,.24);--ws-c2:#262c36;--ws-c3:#15181f;}
[dp-ws-hero-stage]{position:relative;flex:none;width:136px;height:136px;border-radius:var(--dsw-radius-lg);display:flex;align-items:center;justify-content:center;
  background:radial-gradient(circle at 50% 42%,rgba(255,255,255,.16),rgba(255,255,255,.04) 68%,transparent);
  border:.5px solid rgba(255,255,255,.12);}
[dp-ws-hero-stage] img{max-width:86%;max-height:86%;object-fit:contain;filter:drop-shadow(0 10px 16px rgba(0,0,0,.35));}
[dp-ws-hero-main]{position:relative;flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:5px;}
[dp-ws-hero-kicker]{display:inline-flex;align-items:center;gap:4px;align-self:flex-start;padding:1px 8px;border-radius:999px;
  background:rgba(255,255,255,.14);color:#fff;font-size:11px;line-height:18px;font-weight:600;letter-spacing:.02em;}
[dp-ws-hero-kicker] svg{width:12px;height:12px;}
[dp-ws-hero-name]{color:#fff;font-size:20px;line-height:26px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
[dp-ws-hero-desc]{color:rgba(255,255,255,.82);font-size:12.5px;line-height:19px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;}
[dp-ws-hero-meta]{color:rgba(255,255,255,.62);font-size:11.5px;line-height:17px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
[dp-ws-hero-actions]{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:4px;}
[dp-ws-hero-ghost]{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;height:32px;padding:0 14px;border-radius:var(--dsw-radius-md);
  border:.5px solid rgba(255,255,255,.32);background:rgba(255,255,255,.10);color:#fff;font:inherit;font-size:13px;line-height:20px;cursor:pointer;}
@media (hover:hover){[dp-ws-hero-ghost]:hover{background:rgba(255,255,255,.18);}}
[dp-ws-hero-ghost]:focus-visible{outline:2px solid rgba(255,255,255,.7);outline-offset:1px;}
[dp-ws-hero-arrow]{position:absolute;top:50%;transform:translateY(-50%);z-index:2;display:inline-flex;align-items:center;justify-content:center;
  width:26px;height:26px;border:0;border-radius:50%;background:rgba(0,0,0,.26);color:#fff;font-size:16px;line-height:1;cursor:pointer;}
@media (hover:hover){[dp-ws-hero-arrow]:hover{background:rgba(0,0,0,.45);}}
[dp-ws-hero-arrow][data-dir="prev"]{left:8px;}
[dp-ws-hero-arrow][data-dir="next"]{right:8px;}
[dp-ws-hero-dots]{position:absolute;right:16px;bottom:12px;display:flex;gap:5px;z-index:2;}
[dp-ws-hero-dot]{width:6px;height:6px;padding:0;border:0;border-radius:50%;background:rgba(255,255,255,.35);cursor:pointer;}
[dp-ws-hero-dot][data-on]{width:16px;border-radius:999px;background:#fff;}
/* ── 分类 / 工具栏 ── */
[dp-ws-cats]{display:flex;flex-wrap:wrap;gap:6px;align-items:center;}
[dp-ws-cat]{box-sizing:border-box;display:inline-flex;align-items:center;gap:4px;height:28px;padding:0 11px;border-radius:999px;
  border:.5px solid var(--dsw-alias-border-l3);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:18px;cursor:pointer;white-space:nowrap;}
[dp-ws-cat]:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);}
[dp-ws-cat][data-on]{border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 55%,transparent);
  background:color-mix(in srgb,var(--dsw-alias-brand-primary) 14%,transparent);color:var(--dsw-alias-label-primary);font-weight:600;}
[dp-ws-cat]:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px;}
[dp-ws-cat-n]{color:var(--dsw-alias-label-tertiary);font-size:10.5px;font-weight:400;}
[dp-ws-toolbar]{display:flex;flex-wrap:wrap;gap:8px;align-items:center;}
[dp-ws-search]{position:relative;flex:1 1 200px;min-width:160px;display:flex;align-items:center;}
[dp-ws-search] [dp-input]{height:34px;padding-left:30px;padding-right:28px;}
[dp-ws-search-ico]{position:absolute;left:9px;top:50%;transform:translateY(-50%);display:inline-flex;color:var(--dsw-alias-label-tertiary);pointer-events:none;}
[dp-ws-search-ico] svg{width:14px;height:14px;}
[dp-ws-search-clear]{position:absolute;right:6px;top:50%;transform:translateY(-50%);display:inline-flex;align-items:center;justify-content:center;
  width:22px;height:22px;padding:0;border:0;border-radius:50%;background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer;}
[dp-ws-search-clear]:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);}
[dp-ws-search-clear] svg{width:12px;height:12px;}
[dp-ws-tagwrap]{position:relative;flex:none;}
[dp-ws-tagbtn]{box-sizing:border-box;display:inline-flex;align-items:center;gap:4px;height:34px;padding:0 11px;border-radius:var(--dsw-radius-md);
  border:.5px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);font:inherit;font-size:12.5px;cursor:pointer;white-space:nowrap;}
[dp-ws-tagbtn][data-on]{color:var(--dsw-alias-label-primary);border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 45%,transparent);}
[dp-ws-tagbtn] svg{width:12px;height:12px;}
[dp-ws-tagbtn-n]{display:inline-flex;align-items:center;justify-content:center;min-width:15px;height:15px;padding:0 4px;border-radius:999px;
  background:color-mix(in srgb,var(--dsw-alias-brand-primary) 26%,transparent);color:var(--dsw-alias-label-primary);font-size:10px;line-height:15px;font-weight:600;}
[dp-ws-pop]{position:absolute;z-index:30;top:38px;right:0;left:auto;width:248px;padding:10px;border-radius:var(--dsw-radius-lg);
  border:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-overlay,var(--dsw-alias-surface-raised,#1e2126));box-shadow:var(--dsw-elevation-soft,0 10px 28px rgba(0,0,0,.35));}
[dp-ws-pop-title]{display:flex;align-items:center;justify-content:space-between;padding:0 2px 6px;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px;}
[dp-ws-pop-list]{display:flex;flex-wrap:wrap;gap:6px;max-height:190px;overflow:auto;}
[dp-ws-pop-item]{box-sizing:border-box;display:inline-flex;align-items:center;gap:4px;height:26px;padding:0 9px;border-radius:999px;
  border:.5px solid var(--dsw-alias-border-l3);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11.5px;cursor:pointer;}
[dp-ws-pop-item][data-on]{border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 55%,transparent);background:color-mix(in srgb,var(--dsw-alias-brand-primary) 16%,transparent);color:var(--dsw-alias-label-primary);font-weight:600;}
[dp-ws-pop-foot]{display:flex;justify-content:space-between;align-items:center;padding-top:8px;margin-top:8px;border-top:.5px solid var(--dsw-alias-border-l2);}
[dp-ws-linkbtn]{display:inline-flex;align-items:center;gap:3px;padding:2px 4px;border:0;border-radius:var(--dsw-radius-sm);background:transparent;
  color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:18px;cursor:pointer;}
[dp-ws-linkbtn]:hover{color:var(--dsw-alias-label-primary);text-decoration:underline;}
[dp-ws-linkbtn]:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px;}
[dp-ws-count]{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;}
[dp-ws-banner]{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:7px 10px;border-radius:var(--dsw-radius-md);
  background:var(--dsw-alias-bg-layer-1);border:.5px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary);font-size:11.5px;line-height:17px;}
/* ── 卡片网格 ── */
[dp-ws-grid]{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:12px;padding:2px 0;}
[dp-ws-card]{position:relative;box-sizing:border-box;display:flex;flex-direction:column;min-width:0;overflow:hidden;cursor:pointer;
  border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-settings-card-fill,var(--dsw-alias-bg-layer-1));
  transition:transform .16s ease,box-shadow .16s ease,border-color .16s ease;text-align:left;color:inherit;font:inherit;}
@media (hover:hover){[dp-ws-card]:hover{transform:translateY(-2px);border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 38%,var(--dsw-alias-border-l3));
  box-shadow:0 10px 24px rgba(0,0,0,.22);}}
[dp-ws-card]:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px;}
[dp-ws-cover]{position:relative;aspect-ratio:1/1;display:flex;align-items:center;justify-content:center;overflow:hidden;
  background:radial-gradient(110% 90% at 30% 18%,var(--ws-c1,rgba(86,190,255,.24)),transparent 68%),
    linear-gradient(160deg,var(--ws-c2,#1c2b40),var(--ws-c3,#101723));}
[dp-ws-cover][data-cat="healing"]{--ws-c1:rgba(86,190,255,.26);--ws-c2:#1a3550;--ws-c3:#0e1c2c;}
[dp-ws-cover][data-cat="funny"]{--ws-c1:rgba(255,176,80,.26);--ws-c2:#3d2c16;--ws-c3:#22180c;}
[dp-ws-cover][data-cat="anime"]{--ws-c1:rgba(255,120,190,.24);--ws-c2:#3a223f;--ws-c3:#1f1226;}
[dp-ws-cover][data-cat="guofeng"]{--ws-c1:rgba(255,120,100,.22);--ws-c2:#3d231f;--ws-c3:#231311;}
[dp-ws-cover][data-cat="original"]{--ws-c1:rgba(150,130,255,.26);--ws-c2:#28244d;--ws-c3:#15132c;}
[dp-ws-cover][data-cat="other"]{--ws-c1:rgba(140,160,180,.20);--ws-c2:#262c36;--ws-c3:#15181f;}
[dp-ws-cover-img]{width:84%;height:84%;object-fit:contain;filter:drop-shadow(0 10px 18px rgba(0,0,0,.32));transition:transform .22s ease;}
@media (hover:hover){[dp-ws-card]:hover [dp-ws-cover-img]{transform:scale(1.035);}}
[dp-ws-cover-empty]{color:rgba(255,255,255,.55);font-size:12px;}
[dp-ws-badges]{position:absolute;left:8px;top:8px;display:flex;gap:4px;flex-wrap:wrap;max-width:calc(100% - 52px);}
[dp-ws-badge]{display:inline-flex;align-items:center;gap:2px;padding:1px 7px;border-radius:999px;font-size:10px;line-height:16px;font-weight:600;white-space:nowrap;
  background:rgba(0,0,0,.46);color:#fff;backdrop-filter:blur(6px);border:.5px solid rgba(255,255,255,.16);}
[dp-ws-badge][data-kind="featured"]{background:rgba(255,196,84,.92);color:#3a2600;border-color:transparent;}
[dp-ws-badge][data-kind="local"]{background:rgba(90,170,255,.88);color:#06182e;border-color:transparent;}
[dp-ws-badge][data-kind="inuse"]{background:rgba(64,190,130,.9);color:#04231a;border-color:transparent;}
[dp-ws-badge][data-kind="update"]{background:rgba(255,150,80,.92);color:#301400;border-color:transparent;}
[dp-ws-badge][data-kind="off"]{background:rgba(120,126,136,.85);color:#fff;}
[dp-ws-fav]{position:absolute;right:8px;top:8px;display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:0;border-radius:50%;
  background:rgba(0,0,0,.34);color:#fff;cursor:pointer;backdrop-filter:blur(6px);}
[dp-ws-fav]:hover{background:rgba(0,0,0,.52);}
[dp-ws-fav] svg{width:15px;height:15px;}
[dp-ws-fav][data-on]{color:#ff7a93;background:rgba(255,255,255,.92);}
[dp-ws-fav][data-on] svg{fill:currentColor;}
[dp-ws-fav]:focus-visible{outline:2px solid #fff;outline-offset:1px;}
[dp-ws-body]{display:flex;flex-direction:column;gap:4px;padding:10px 12px 12px;min-width:0;flex:1 1 auto;}
[dp-ws-name]{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13.5px;line-height:19px;font-weight:600;color:var(--dsw-alias-label-primary);}
[dp-ws-desc]{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:17px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;min-height:34px;}
[dp-ws-by]{display:flex;align-items:center;gap:5px;min-width:0;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px;}
[dp-ws-avatar]{flex:none;display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;border-radius:50%;
  background:color-mix(in srgb,var(--dsw-alias-brand-primary) 26%,transparent);color:var(--dsw-alias-label-primary);font-size:9px;font-weight:600;line-height:1;}
[dp-ws-author]{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary);}
[dp-ws-dot]{opacity:.6;}
[dp-ws-tags]{display:flex;flex-wrap:wrap;gap:4px;margin-top:1px;}
[dp-ws-tag]{padding:0 6px;border-radius:999px;background:var(--dsw-alias-bg-layer-1);border:.5px solid var(--dsw-alias-border-l2);
  color:var(--dsw-alias-label-secondary);font-size:10px;line-height:16px;}
[dp-ws-foot]{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:auto;padding-top:6px;}
[dp-ws-footmeta]{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px;}
/* ── 骨架 / 空 / 错 ── */
[dp-ws-skel]{overflow:hidden;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-settings-card-fill,var(--dsw-alias-bg-layer-1));}
[dp-ws-skel-cover]{aspect-ratio:1/1;}
[dp-ws-skel-body]{display:flex;flex-direction:column;gap:7px;padding:11px 12px 13px;}
[dp-ws-skel-line]{height:11px;border-radius:6px;}
[dp-ws-skel-cover],[dp-ws-skel-line]{background:linear-gradient(90deg,var(--dsw-alias-bg-layer-1) 25%,var(--dsw-alias-interactive-bg-hover) 37%,var(--dsw-alias-bg-layer-1) 63%);
  background-size:200% 100%;animation:dp-ws-shimmer 1.4s linear infinite;}
@keyframes dp-ws-shimmer{0%{background-position:200% 0;}100%{background-position:-200% 0;}}
[dp-ws-empty]{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;padding:30px 16px;text-align:center;
  border:.5px dashed var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-layer-1);}
[dp-ws-empty-icon]{display:inline-flex;align-items:center;justify-content:center;width:44px;height:44px;border-radius:50%;color:var(--dsw-alias-brand-primary);
  background:color-mix(in srgb,var(--dsw-alias-brand-primary) 14%,transparent);border:.5px solid color-mix(in srgb,var(--dsw-alias-brand-primary) 32%,transparent);}
[dp-ws-empty-icon] svg{width:20px;height:20px;}
[dp-ws-empty-title]{font-size:13.5px;font-weight:600;color:var(--dsw-alias-label-primary);line-height:20px;}
[dp-ws-empty-sub]{max-width:360px;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;}
[dp-ws-empty] [dp-btn]{margin-top:4px;}
[dp-ws-errbox]{display:flex;flex-direction:column;gap:3px;padding:8px 10px;border-radius:var(--dsw-radius-md);
  border:.5px solid color-mix(in srgb,var(--dsw-alias-state-warn-primary,#e6a23c) 45%,transparent);
  background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#e6a23c) 10%,transparent);color:var(--dsw-alias-label-primary);font-size:12px;line-height:18px;}
[dp-ws-errhint]{color:var(--dsw-alias-label-secondary);font-size:11px;line-height:16px;}
[dp-ws-muted]{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;}
/* ── 轻提示 ── */
[dp-ws-toast]{position:fixed;left:50%;bottom:26px;transform:translateX(-50%);z-index:1300;display:inline-flex;align-items:center;gap:7px;
  max-width:min(520px,90vw);padding:8px 14px;border-radius:999px;border:.5px solid var(--dsw-alias-border-l2);
  background:var(--dsw-alias-bg-overlay,var(--dsw-alias-surface-raised,#1e2126));color:var(--dsw-alias-label-primary);
  font-size:12.5px;line-height:18px;box-shadow:0 10px 30px rgba(0,0,0,.35);animation:dp-ws-up .18s ease-out;}
[dp-ws-toast][data-kind="err"]{border-color:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#e6a23c) 55%,transparent);}
@keyframes dp-ws-up{from{opacity:0;transform:translate(-50%,8px);}to{opacity:1;transform:translate(-50%,0);}}
/* ── 详情抽屉 ── */
[dp-ws-mask]{position:fixed;inset:0;z-index:1100;display:flex;justify-content:flex-end;background:color-mix(in srgb,var(--dsw-alias-bg-base,#000) 55%,transparent);
  backdrop-filter:blur(2px);}
[dp-ws-drawer]{box-sizing:border-box;width:min(760px,100%);height:100%;overflow:auto;overscroll-behavior:contain;
  background:var(--dsw-alias-bg-base,#14161a);border-left:.5px solid var(--dsw-alias-border-l2);
  box-shadow:-18px 0 48px rgba(0,0,0,.35);animation:dp-ws-slide .18s ease-out;}
@keyframes dp-ws-slide{from{opacity:.5;transform:translateX(28px);}to{opacity:1;transform:none;}}
[dp-ws-drawer-head]{position:sticky;top:0;z-index:5;display:flex;align-items:center;justify-content:space-between;gap:8px;
  padding:12px 18px;background:color-mix(in srgb,var(--dsw-alias-bg-base,#14161a) 88%,transparent);backdrop-filter:blur(10px);
  border-bottom:.5px solid var(--dsw-alias-border-l2);}
[dp-ws-detail]{display:flex;flex-direction:column;gap:16px;padding:16px 18px 28px;}
[dp-ws-detail-top]{display:flex;gap:18px;align-items:flex-start;}
[dp-ws-detail-media]{flex:0 0 250px;min-width:0;display:flex;flex-direction:column;gap:8px;}
[dp-ws-stage]{position:relative;aspect-ratio:1/1;display:flex;align-items:center;justify-content:center;overflow:hidden;cursor:zoom-in;
  border-radius:var(--dsw-radius-lg);border:.5px solid var(--dsw-alias-border-l2);
  background:radial-gradient(110% 90% at 30% 18%,var(--ws-c1,rgba(86,190,255,.24)),transparent 68%),
    linear-gradient(160deg,var(--ws-c2,#1c2b40),var(--ws-c3,#101723));}
[dp-ws-stage][data-cat="healing"]{--ws-c1:rgba(86,190,255,.26);--ws-c2:#1a3550;--ws-c3:#0e1c2c;}
[dp-ws-stage][data-cat="funny"]{--ws-c1:rgba(255,176,80,.26);--ws-c2:#3d2c16;--ws-c3:#22180c;}
[dp-ws-stage][data-cat="anime"]{--ws-c1:rgba(255,120,190,.24);--ws-c2:#3a223f;--ws-c3:#1f1226;}
[dp-ws-stage][data-cat="guofeng"]{--ws-c1:rgba(255,120,100,.22);--ws-c2:#3d231f;--ws-c3:#231311;}
[dp-ws-stage][data-cat="original"]{--ws-c1:rgba(150,130,255,.26);--ws-c2:#28244d;--ws-c3:#15132c;}
[dp-ws-stage][data-cat="other"]{--ws-c1:rgba(140,160,180,.20);--ws-c2:#262c36;--ws-c3:#15181f;}
[dp-ws-stage-img]{width:86%;height:86%;object-fit:contain;filter:drop-shadow(0 12px 20px rgba(0,0,0,.35));}
[dp-ws-nav]{position:absolute;top:50%;transform:translateY(-50%);display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;
  border:0;border-radius:50%;background:rgba(0,0,0,.32);color:#fff;font-size:18px;line-height:1;cursor:pointer;}
[dp-ws-nav]:hover{background:rgba(0,0,0,.5);}
[dp-ws-nav][data-dir="prev"]{left:8px;}
[dp-ws-nav][data-dir="next"]{right:8px;}
[dp-ws-thumbs]{display:flex;gap:6px;flex-wrap:wrap;}
[dp-ws-thumb]{box-sizing:border-box;width:52px;height:52px;padding:2px;border-radius:8px;border:.5px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-layer-1);cursor:pointer;overflow:hidden;}
[dp-ws-thumb][data-on]{border-color:var(--dsw-alias-brand-primary);box-shadow:0 0 0 1px var(--dsw-alias-brand-primary);}
[dp-ws-thumb] img{width:100%;height:100%;object-fit:cover;border-radius:5px;display:block;}
[dp-ws-shotcap]{color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px;text-align:center;}
[dp-ws-detail-info]{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:6px;}
[dp-ws-detail-badges]{display:flex;gap:5px;flex-wrap:wrap;}
[dp-ws-detail-badges] [dp-ws-badge]{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);border-color:var(--dsw-alias-border-l2);backdrop-filter:none;}
[dp-ws-detail-badges] [dp-ws-badge][data-kind="featured"]{background:color-mix(in srgb,#ffc454 22%,transparent);color:#ffd27a;border-color:color-mix(in srgb,#ffc454 40%,transparent);}
[dp-ws-detail-badges] [dp-ws-badge][data-kind="local"]{background:color-mix(in srgb,#5aaaff 20%,transparent);color:#9dcbff;border-color:color-mix(in srgb,#5aaaff 40%,transparent);}
[dp-ws-detail-badges] [dp-ws-badge][data-kind="inuse"]{background:color-mix(in srgb,#40be82 20%,transparent);color:#7fe0b4;border-color:color-mix(in srgb,#40be82 40%,transparent);}
[dp-ws-detail-name]{font-size:20px;line-height:26px;font-weight:600;color:var(--dsw-alias-label-primary);overflow-wrap:anywhere;}
[dp-ws-detail-short]{color:var(--dsw-alias-label-secondary);font-size:13px;line-height:20px;}
[dp-ws-detail-by]{display:flex;align-items:center;gap:5px;flex-wrap:wrap;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;}
[dp-ws-detail-by] a{color:var(--dsw-alias-brand-primary);text-decoration:none;}
[dp-ws-detail-by] a:hover{text-decoration:underline;}
[dp-ws-metarows]{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:4px 14px;margin-top:2px;}
[dp-ws-metarow]{display:flex;align-items:baseline;gap:6px;min-width:0;font-size:12px;line-height:18px;}
[dp-ws-metak]{flex:none;width:32px;color:var(--dsw-alias-label-tertiary);}
[dp-ws-metav]{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary);}
[dp-ws-compat]{font-size:11.5px;line-height:17px;color:var(--dsw-alias-label-tertiary);}
[dp-ws-compat][data-bad]{color:var(--dsw-alias-state-warn-primary,#e6a23c);}
[dp-ws-detail-actions]{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:6px;}
[dp-ws-detail-actions] > [dp-btn]:first-child{flex:1 1 auto;min-width:120px;}
[dp-ws-favbtn][data-on]{color:#ff7a93;border-color:color-mix(in srgb,#ff7a93 45%,transparent);}
[dp-ws-favbtn][data-on] svg{fill:currentColor;}
[dp-ws-detail-links]{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:2px;}
[dp-ws-detail-hint]{color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px;}
[dp-ws-dtabs]{display:flex;align-items:flex-end;gap:20px;border-bottom:.5px solid var(--dsw-alias-border-l2);}
[dp-ws-dtab]{position:relative;border:0;background:0 0;padding:6px 1px 8px;cursor:pointer;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:13px;line-height:20px;}
[dp-ws-dtab][data-on]{color:var(--dsw-alias-label-primary);font-weight:600;}
[dp-ws-dtab][data-on]:after{content:'';position:absolute;left:0;right:0;bottom:-1px;height:2px;border-radius:2px 2px 0 0;background:var(--dsw-alias-label-primary);}
[dp-ws-dtab]:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px;}
[dp-ws-md-wrap]{position:relative;color:var(--dsw-alias-label-primary);font-size:13px;line-height:21px;}
[dp-ws-md-wrap]:not([data-open]){max-height:176px;overflow:hidden;
  -webkit-mask-image:linear-gradient(#000 62%,transparent);mask-image:linear-gradient(#000 62%,transparent);}
[dp-ws-md-wrap] [dp-ws-linkbtn]{margin-top:6px;color:var(--dsw-alias-brand-primary);}
[dp-ws-md-h]{font-size:14px;line-height:20px;font-weight:600;margin:10px 0 4px;color:var(--dsw-alias-label-primary);}
[dp-ws-md-p]{margin:0 0 8px;color:var(--dsw-alias-label-secondary);}
[dp-ws-md-ul]{margin:0 0 8px;padding-left:18px;color:var(--dsw-alias-label-secondary);}
[dp-ws-md-ul] li{margin:2px 0;}
[dp-ws-md-img]{display:block;max-width:100%;border-radius:var(--dsw-radius-md);margin:6px 0;border:.5px solid var(--dsw-alias-border-l2);}
[dp-ws-md-wrap] a{color:var(--dsw-alias-brand-primary);}
[dp-ws-md-wrap] blockquote{margin:6px 0;padding:6px 10px;border-left:2px solid var(--dsw-alias-border-l3);color:var(--dsw-alias-label-tertiary);font-size:12px;}
[dp-ws-versions]{display:flex;flex-direction:column;gap:0;}
[dp-ws-ver]{padding:10px 0;border-bottom:.5px solid var(--dsw-alias-border-l2);}
[dp-ws-ver]:last-child{border-bottom:0;}
[dp-ws-ver-head]{display:flex;align-items:center;gap:8px;flex-wrap:wrap;}
[dp-ws-ver-num]{font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary);}
[dp-ws-ver-date]{color:var(--dsw-alias-label-tertiary);font-size:11.5px;}
[dp-ws-ver-body]{margin-top:4px;color:var(--dsw-alias-label-secondary);font-size:12.5px;line-height:19px;}
[dp-ws-ver-body] [dp-ws-md-p]{margin:0 0 4px;}
[dp-ws-kv]{display:flex;flex-direction:column;gap:0;}
[dp-ws-kvrow]{display:flex;align-items:baseline;gap:12px;padding:7px 0;border-bottom:.5px solid var(--dsw-alias-border-l2);font-size:12.5px;line-height:19px;}
[dp-ws-kvk]{flex:none;width:76px;color:var(--dsw-alias-label-tertiary);}
[dp-ws-kvv]{flex:1 1 auto;min-width:0;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere;}
[dp-ws-related]{display:flex;flex-direction:column;gap:8px;}
[dp-ws-related-title]{font-size:12.5px;font-weight:600;color:var(--dsw-alias-label-primary);}
[dp-ws-related-row]{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;}
[dp-ws-rel]{box-sizing:border-box;display:flex;align-items:center;gap:8px;min-width:0;padding:6px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);
  background:var(--dsw-alias-bg-layer-1);color:inherit;font:inherit;text-align:left;cursor:pointer;}
[dp-ws-rel]:hover{border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 40%,var(--dsw-alias-border-l2));}
[dp-ws-rel-img]{flex:none;width:42px;height:42px;border-radius:8px;object-fit:cover;background:var(--dsw-alias-bg-base);}
[dp-ws-rel-main]{min-width:0;display:flex;flex-direction:column;gap:1px;}
[dp-ws-rel-name]{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;line-height:17px;font-weight:500;color:var(--dsw-alias-label-primary);}
[dp-ws-rel-sub]{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:10.5px;line-height:15px;color:var(--dsw-alias-label-tertiary);}
/* ── 确认框 ── */
[dp-ws-confirm-mask]{position:fixed;inset:0;z-index:1200;display:flex;align-items:center;justify-content:center;padding:20px;
  background:rgba(0,0,0,.52);backdrop-filter:blur(2px);}
[dp-ws-confirm]{box-sizing:border-box;width:min(440px,100%);max-height:calc(100vh - 40px);overflow:auto;display:flex;flex-direction:column;gap:10px;padding:16px 18px;
  border-radius:var(--dsw-radius-xl);border:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-overlay,var(--dsw-alias-surface-raised,#1e2126));
  box-shadow:0 24px 64px rgba(0,0,0,.45);animation:dp-ws-up2 .16s ease-out;}
@keyframes dp-ws-up2{from{opacity:0;transform:translateY(8px) scale(.985);}to{opacity:1;transform:none;}}
[dp-ws-confirm-title]{font-size:15px;font-weight:600;line-height:22px;color:var(--dsw-alias-label-primary);}
[dp-ws-confirm-item]{display:flex;align-items:center;gap:10px;min-width:0;}
[dp-ws-confirm-img]{flex:none;width:56px;height:56px;border-radius:10px;object-fit:contain;padding:4px;
  background:radial-gradient(circle at 40% 30%,rgba(86,190,255,.26),rgba(20,30,48,.9));border:.5px solid var(--dsw-alias-border-l2);}
[dp-ws-confirm-name]{font-size:14px;font-weight:600;line-height:20px;color:var(--dsw-alias-label-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
[dp-ws-confirm-sub]{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
[dp-ws-confirm-src]{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);}
[dp-ws-confirm-note]{padding:7px 10px;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-1);border:.5px solid var(--dsw-alias-border-l2);
  color:var(--dsw-alias-label-tertiary);font-size:11.5px;line-height:17px;}
[dp-ws-progress]{display:flex;flex-direction:column;gap:5px;}
[dp-ws-progress-bar]{position:relative;height:4px;border-radius:999px;overflow:hidden;background:var(--dsw-alias-bg-layer-1);}
[dp-ws-progress-bar]:after{content:'';position:absolute;inset:0;width:42%;border-radius:999px;background:var(--dsw-alias-brand-primary);
  animation:dp-ws-indet 1.15s ease-in-out infinite;}
@keyframes dp-ws-indet{0%{transform:translateX(-110%);}100%{transform:translateX(260%);}}
[dp-ws-progress-text]{font-size:11.5px;line-height:17px;color:var(--dsw-alias-label-secondary);}
[dp-ws-check]{display:flex;align-items:center;gap:6px;font-size:12.5px;line-height:18px;color:var(--dsw-alias-label-secondary);cursor:pointer;}
[dp-ws-check] input{accent-color:var(--dsw-alias-brand-primary);}
[dp-ws-confirm-actions]{display:flex;justify-content:flex-end;gap:8px;margin-top:2px;}
/* ── 已安装 / 收藏 / 投稿 ── */
[dp-ws-pane]{display:flex;flex-direction:column;gap:10px;}
[dp-ws-insthead]{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;}
[dp-ws-insthead-actions]{display:flex;align-items:center;gap:6px;}
[dp-ws-instlist]{display:flex;flex-direction:column;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-lg);
  background:var(--dsw-alias-settings-card-fill,var(--dsw-alias-bg-layer-1));overflow:hidden;}
[dp-ws-inst]{display:flex;align-items:center;gap:12px;min-width:0;padding:10px 12px;border-bottom:.5px solid var(--dsw-alias-border-l2);}
[dp-ws-inst]:last-child{border-bottom:0;}
[dp-ws-inst-img]{flex:none;width:52px;height:52px;border-radius:10px;object-fit:contain;padding:3px;
  background:radial-gradient(circle at 40% 30%,rgba(86,190,255,.22),rgba(20,30,48,.9));border:.5px solid var(--dsw-alias-border-l2);}
[dp-ws-inst-main]{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:3px;}
[dp-ws-inst-name-row]{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0;}
[dp-ws-inst-name]{font-size:13.5px;font-weight:600;line-height:19px;color:var(--dsw-alias-label-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%;}
[dp-ws-inst-name-row] [dp-ws-badge]{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);border-color:var(--dsw-alias-border-l2);backdrop-filter:none;}
[dp-ws-inst-name-row] [dp-ws-badge][data-kind="inuse"]{background:color-mix(in srgb,#40be82 18%,transparent);color:#7fe0b4;border-color:color-mix(in srgb,#40be82 38%,transparent);}
[dp-ws-inst-name-row] [dp-ws-badge][data-kind="update"]{background:color-mix(in srgb,#ff9650 18%,transparent);color:#ffb680;border-color:color-mix(in srgb,#ff9650 38%,transparent);}
[dp-ws-inst-sub]{font-size:11.5px;line-height:17px;color:var(--dsw-alias-label-tertiary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
[dp-ws-inst-actions]{flex:none;display:flex;align-items:center;gap:5px;flex-wrap:wrap;justify-content:flex-end;}
[dp-ws-unconfirm]{display:inline-flex;align-items:center;gap:5px;}
[dp-ws-card-missing]{opacity:.82;}
[dp-ws-card-missing] [dp-ws-cover]{filter:grayscale(.6);}
/* 投稿 */
[dp-ws-submit]{box-sizing:border-box;width:min(600px,100%);max-height:calc(100vh - 40px);overflow:auto;display:flex;flex-direction:column;gap:12px;padding:16px 18px;
  border-radius:var(--dsw-radius-xl);border:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-overlay,var(--dsw-alias-surface-raised,#1e2126));
  box-shadow:0 24px 64px rgba(0,0,0,.45);}
[dp-ws-submit-head]{display:flex;align-items:center;justify-content:space-between;gap:8px;}
[dp-ws-submit-title]{font-size:15px;font-weight:600;line-height:22px;color:var(--dsw-alias-label-primary);}
[dp-ws-form]{display:flex;flex-direction:column;gap:9px;}
[dp-ws-form-row]{display:grid;grid-template-columns:1fr 1fr;gap:9px;}
[dp-ws-field]{display:flex;flex-direction:column;gap:3px;min-width:0;}
[dp-ws-field-label]{font-size:12px;line-height:17px;color:var(--dsw-alias-label-secondary);font-weight:500;}
[dp-ws-field-hint]{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);}
[dp-ws-field] [dp-input],[dp-ws-field] [dp-textarea]{height:32px;font-size:12.5px;}
[dp-ws-field] [dp-textarea]{min-height:72px;height:auto;}
[dp-ws-submit-actions]{display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;}
[dp-ws-subs]{display:flex;flex-direction:column;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);overflow:hidden;}
[dp-ws-subrow]{display:flex;align-items:center;gap:8px;padding:8px 10px;border-bottom:.5px solid var(--dsw-alias-border-l2);font-size:12px;line-height:18px;}
[dp-ws-subrow]:last-child{border-bottom:0;}
[dp-ws-subrow-main]{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary);}
[dp-ws-subrow-main] b{color:var(--dsw-alias-label-primary);font-weight:600;}
[dp-ws-subok]{display:flex;flex-direction:column;gap:8px;padding:10px 12px;border-radius:var(--dsw-radius-md);
  background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#2f9e6e) 10%,transparent);
  border:.5px solid color-mix(in srgb,var(--dsw-alias-state-success-primary,#2f9e6e) 38%,transparent);font-size:12.5px;line-height:19px;color:var(--dsw-alias-label-primary);}
[dp-ws-subtext]{box-sizing:border-box;width:100%;min-height:92px;padding:8px 10px;border-radius:var(--dsw-radius-md);border:.5px solid var(--dsw-alias-border-l2);
  background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);font:inherit;font-size:11.5px;line-height:17px;resize:vertical;}
/* 全屏看图 */
[dp-ws-lightbox]{position:fixed;inset:0;z-index:1400;display:flex;align-items:center;justify-content:center;padding:24px;background:rgba(0,0,0,.82);cursor:zoom-out;}
[dp-ws-lightbox-img]{max-width:92vw;max-height:88vh;object-fit:contain;border-radius:12px;box-shadow:0 24px 80px rgba(0,0,0,.5);}
@media (max-width:620px){
  [dp-ws-detail-top]{flex-direction:column;}
  [dp-ws-detail-media]{flex:0 0 auto;width:100%;max-width:280px;align-self:center;}
  [dp-ws-hero]{flex-direction:column;align-items:flex-start;gap:10px;}
  [dp-ws-hero-stage]{width:96px;height:96px;}
  [dp-ws-related-row]{grid-template-columns:1fr;}
  [dp-ws-form-row]{grid-template-columns:1fr;}
}
@media (prefers-reduced-motion:reduce){
  [dp-ws] *, [dp-ws-mask] *, [dp-ws-confirm-mask] *, [dp-ws-lightbox] *{animation:none!important;transition:none!important;}
}
[dp-skin-search]{margin:8px 0 4px;}
[dp-skin-name]{display:flex;flex-direction:column;gap:3px;min-width:0;flex:1;}
[dp-skin-title-row]{display:flex;align-items:center;gap:8px;min-width:0;}
[dp-skin-title-row] [dp-title]{font-size:14px;line-height:20px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
[dp-skin-rename]{display:flex;align-items:center;gap:4px;}
[dp-skin-rename] [dp-input]{height:30px;min-width:130px;}
[dp-skin-tools]{display:flex;align-items:center;gap:2px;flex:none;}
[dp-icon-btn]{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;
  padding:0;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);
  font:inherit;font-size:16px;line-height:1;cursor:pointer;}
@media (hover:hover){[dp-icon-btn]:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);}}
[dp-skin-chevron]{display:inline-flex;align-items:center;justify-content:center;width:20px;height:28px;color:var(--dsw-alias-label-tertiary);
  font-size:16px;transition:transform .16s ease;transform:rotate(0deg);}
[dp-skin-chevron] svg{width:16px;height:16px;}
[dp-skin-chevron][data-open]{transform:rotate(90deg);}
[dp-skin-menu]{position:absolute;right:2px;top:52px;z-index:20;min-width:156px;padding:4px;display:flex;flex-direction:column;gap:1px;
  border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-overlay);box-shadow:var(--dsw-elevation-soft);}
[dp-menu-item]{box-sizing:border-box;display:flex;align-items:center;gap:8px;width:100%;height:32px;padding:0 10px;border:0;border-radius:var(--dsw-radius-sm);
  background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;text-align:left;cursor:pointer;}
[dp-menu-item] svg{width:16px;height:16px;flex:none;color:var(--dsw-alias-label-secondary);}
[dp-menu-item][data-danger]{color:var(--dsw-alias-state-warn-primary);}
@media (hover:hover){[dp-menu-item]:hover{background:var(--dsw-alias-interactive-bg-hover);}}
[dp-menu-confirm]{display:flex;flex-direction:column;gap:6px;padding:8px 10px;color:var(--dsw-alias-state-warn-primary);font-size:12px;line-height:18px;}
[dp-menu-confirm] > div{display:flex;gap:6px;}
[dp-skin-settings]{display:flex;flex-direction:column;gap:0;padding:0 2px 8px 68px;}
[dp-skin-row]{display:flex;align-items:center;flex-wrap:wrap;gap:6px 8px;padding:8px 0;border-top:.5px solid var(--dsw-alias-border-l2);}
[dp-skin-label]{width:52px;flex:none;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;}
[dp-skin-row] [dp-input]{width:auto;min-width:140px;max-width:260px;height:32px;flex:0 1 auto;}
[dp-advanced]{margin:2px 0;border-top:.5px solid var(--dsw-alias-border-l2);}
[dp-advanced] > summary{padding:8px 0;cursor:pointer;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;list-style:none;}
[dp-advanced] > summary::-webkit-details-marker{display:none;}
[dp-advanced] > summary:before{content:'›';display:inline-block;margin-right:4px;transition:transform .16s ease;}
[dp-advanced][open] > summary:before{transform:rotate(90deg);}
[dp-advanced-open]{padding-top:2px;}
[dp-advanced-title]{display:flex;align-items:center;gap:6px;padding:8px 0;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;}
[dp-skin-slider-row]{display:grid;grid-template-columns:56px minmax(0,1fr) 52px 48px 28px;align-items:center;gap:6px 8px;}
[dp-skin-slider-row] [dp-skin-label]{white-space:nowrap;}
[dp-slider-value]{text-align:right;white-space:nowrap;}
[dp-slider-hint]{font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
[dp-action-checks]{display:flex;align-items:center;flex-wrap:wrap;gap:4px 10px;flex:1;min-width:180px;}
[dp-check]{display:inline-flex;align-items:center;gap:4px;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;cursor:pointer;}
[dp-check] input{accent-color:var(--dsw-alias-brand-primary);}
[dp-binding]{margin-top:2px;}
[dp-binding] [data-dsh-disclosure]{padding:12px 0 16px;}
[dp-binding-body]{display:flex;flex-direction:column;gap:0;padding-top:4px;}
[dp-binding-row]{display:flex;align-items:center;flex-wrap:wrap;gap:6px 8px;padding:7px 0;border-top:.5px solid var(--dsw-alias-border-l2);}
[dp-binding-row] [dp-skin-label]{width:104px;}
[dp-binding-row] [dp-input]{width:auto;min-width:150px;max-width:260px;height:30px;flex:0 1 auto;}
[dp-modal]{position:fixed;inset:0;z-index:1000;display:flex;align-items:center;justify-content:center;padding:24px;
  background:color-mix(in srgb,var(--dsw-alias-bg-base) 55%,transparent);}
[dp-modal-card]{box-sizing:border-box;width:min(600px,100%);max-height:calc(100vh - 48px);overflow:auto;
  padding:16px;display:flex;flex-direction:column;gap:8px;border:.5px solid var(--dsw-alias-border-l2);
  border-radius:var(--dsw-radius-xl);background:var(--dsw-alias-bg-overlay);box-shadow:var(--dsw-elevation-soft);}
[dp-modal-head]{display:flex;align-items:center;justify-content:space-between;gap:8px;}
/* 设计表情：用系统浏览器打开独立网页窗口；不在设置页里塞 iframe。 */
[dp-file-list]{max-height:220px;overflow:auto;padding:4px 10px;border:.5px solid var(--dsw-alias-border-l2);
  border-radius:var(--dsw-radius-md);}
[dp-import-item]{display:flex;align-items:center;gap:6px;padding:6px 0;border-bottom:.5px solid var(--dsw-alias-border-l2);}
[dp-import-item]:last-child{border-bottom:0;}
[dp-import-file]{min-width:0;flex:1;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:17px;word-break:break-all;}
[dp-import-item] [dp-input]{width:150px;height:28px;flex:none;}
[dp-title]{font-size:14px;font-weight:400;line-height:20px;color:var(--dsw-alias-label-primary);}
[dp-sub]{margin-top:4px;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;}
[dp-note]{padding:12px 0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;}
[dp-row]{box-sizing:border-box;display:flex;align-items:center;justify-content:flex-start;flex-wrap:wrap;
  column-gap:24px;row-gap:8px;padding:16px 0;}
[dp-row] + [dp-row]{border-top:.5px solid var(--dsw-alias-border-l2);}
/* ⭐ 2026-11-29 主人：「看屏幕用哪个模型」那块太拥挤、不好看。
 *   原因：select 默认 width:100%，在 dp-row 里会独占一整行，把「刷新」按钮挤到
 *   第三行单独飘着；而选项里那句「跟随当前对话（workbuddy-ai/deepseek-v4.1-flash-sg）」
 *   又把下拉撑得很长。⇒ 下拉 + 按钮合成一组，下拉自适应、按钮贴右，永远同一行。 */
[dp-vm-controls]{display:flex;align-items:center;gap:8px;width:100%;min-width:0;}
[dp-vm-controls] [dp-input]{flex:1 1 auto;width:auto;min-width:0;max-width:none;height:32px;}
[dp-vm-controls] [dp-btn]{flex:none;}
[dp-grow]{flex:1;min-width:0;}
/* ── DSH 官方 Button（逐条对齐 Button.module.css）── */
[data-dsh-button],[dp-btn]{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;
  gap:4px;border:none;border-radius:var(--dsw-radius-md);cursor:pointer;
  font:inherit;font-size:14px;line-height:22px;color:var(--dsw-alias-label-primary);
  background:transparent;padding:0 14px;flex:none;height:36px;}
[data-dsh-button][data-size="sm"],[dp-btn][data-size="sm"]{height:28px;font-size:12px;line-height:18px;padding:0 10px;
  border-radius:var(--dsw-radius-sm);}
[data-dsh-button][data-variant="primary"]{background:var(--dsw-alias-button-primary-fill);
  color:var(--dsw-alias-label-primary-foreground);}
[data-dsh-button][data-variant="outline"]{border:.5px solid transparent;background:transparent;
  box-shadow:inset 0 0 0 var(--dsh-hairline-width,.5px) var(--dsh-button-outline-color,var(--dsw-alias-border-l3));}
[data-dsh-button][data-variant="toolbar"]{background:var(--dsw-alias-button-tool-bar-fill);}
[data-dsh-button][data-variant="ghost"]:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);}
[data-dsh-button]:disabled,[dp-btn][disabled]{cursor:not-allowed;opacity:.4;}
[data-dsh-button-icon]{display:inline-flex;width:16px;height:16px;align-items:center;justify-content:center;}
@media (hover:hover){
  [data-dsh-button][data-variant="primary"]:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover);}
  [data-dsh-button][data-variant="ghost"]:hover:not(:disabled),
  [data-dsh-button][data-variant="outline"]:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);}
  [data-dsh-button][data-variant="toolbar"]:hover:not(:disabled){background:var(--dsw-alias-button-tool-bar-hover);}
}
[dp-persona]{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));grid-auto-rows:1fr;gap:10px;padding:12px 0;}
[dp-pcard]{position:relative;display:flex;flex-direction:column;align-items:flex-start;gap:2px;
  padding:12px 36px 12px 12px;border:.5px solid var(--dsw-alias-border-l3);
  border-radius:var(--dsw-radius-lg);background:transparent;color:inherit;
  font:inherit;text-align:left;cursor:pointer;}
[dp-pcard][data-on]{border-color:var(--dsw-alias-brand-primary);
  background:color-mix(in srgb,var(--dsw-alias-brand-primary) 7%,transparent);}
[dp-pcard]:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));
  outline-offset:2px;}
[dp-pcard][data-on]:after{content:'✓';position:absolute;right:12px;top:12px;
  color:var(--dsw-alias-brand-primary);font-size:14px;font-weight:500;line-height:20px;}
[dp-pcard-name]{font-size:14px;font-weight:500;line-height:20px;}
[dp-pcard-desc]{margin-top:2px;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;}
/* ⭐ 2026-11-10 主人：「她的性格面板里的 mbti 是不是也要写出来」
   MBTI 单独一行、等宽字母、品牌色 —— 它是这张卡的"身份"，不是描述。 */
[dp-pcard-mbti]{font-size:11px;font-weight:600;letter-spacing:.08em;line-height:16px;
  color:var(--dsw-alias-brand-primary);font-variant-numeric:tabular-nums;}
[dp-pcard][data-on] [dp-pcard-mbti]{color:var(--dsw-alias-brand-primary);}
/* 四个字母的中文含义：弱化但可读，让人看懂 INFP 是什么 */
[dp-pcard-traits]{margin-top:2px;color:var(--dsw-alias-label-secondary);font-size:11px;line-height:16px;}
/* ⭐ 2026-11-15 主人令：删掉人格卡上的「情绪写在脸上 / 情绪收着（外露 X%）」——
    那行字是给"脸会变"背书的解释，主人不要这解释。样式一并删。 */
/* ⭐ 2026-11-10 自定义人格编辑器的分组标题（她是谁 / 怎么说话 / 她的情绪 / 她的边界）。
   分组的理由：主人调"情绪"和调"边界"时想的是不同的事，混在一列里会找不到。 */
[dp-custom-group]{margin:14px 0 6px;padding-bottom:5px;font-size:12px;font-weight:600;
  color:var(--dsw-alias-label-secondary);border-bottom:.5px solid var(--dsw-alias-border-l3);}
[dp-custom-group]:first-of-type{margin-top:6px;}
/* ── DSH 官方 Switch（逐条对齐 Switch.module.css）── */
[data-dsh-switch]{box-sizing:border-box;position:relative;flex:0 0 auto;width:36px;height:20px;padding:2px;
  border:0;border-radius:999px;corner-shape:round;background:var(--dsw-alias-border-l3);cursor:pointer;}
[data-dsh-switch][aria-checked="true"]{background:var(--dsw-alias-brand-primary);}
[data-dsh-switch]:disabled{cursor:default;opacity:.5;}
[data-dsh-switch]:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px;}
[data-dsh-switch-thumb]{display:block;width:16px;height:16px;border-radius:50%;corner-shape:round;
  background:var(--dsw-alias-label-primary-foreground);transition:transform 120ms ease;}
[data-dsh-switch][aria-checked="false"] [data-dsh-switch-thumb]{background:var(--dsw-alias-switch-thumb);}
[data-dsh-switch][aria-checked="true"] [data-dsh-switch-thumb]{transform:translateX(16px);}

/* ── DSH 官方 SegmentedControl（逐条对齐 SegmentedControl.module.css）── */
[data-dsh-seg]{position:relative;display:inline-grid;grid-auto-flow:column;grid-auto-columns:1fr;gap:2px;
  padding:4px;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-interactive-bg-hover);flex:none;}
[data-dsh-seg-indicator]{position:absolute;top:4px;left:4px;
  width:calc((100% - 8px - 2px * (var(--dsh-segment-count) - 1)) / var(--dsh-segment-count));
  height:calc(100% - 8px);border:0;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1);
  box-shadow:var(--dsw-elevation-soft);
  transform:translateX(calc(var(--dsh-segment-index) * (100% + 2px)));
  transition:transform 160ms ease;pointer-events:none;}
[data-dsh-seg-tab]{box-sizing:border-box;position:relative;z-index:1;height:28px;padding:0 16px;border:0;
  border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);
  font:inherit;font-size:13px;line-height:20px;font-weight:500;white-space:nowrap;cursor:pointer;
  transition:color 120ms ease;}
[data-dsh-seg-tab][aria-selected="true"]{color:var(--dsw-alias-label-primary);}
[data-dsh-seg-tab]:disabled{cursor:default;opacity:.4;}
[data-dsh-seg-tab]:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px;}
@media (hover:hover){[data-dsh-seg-tab]:hover:not(:disabled){color:var(--dsw-alias-label-primary);}}

/* ── DSH 官方 Disclosure 行（简化掉图标，保留 24px 行高/三级文字/hover 二级）── */
[data-dsh-disclosure]{display:flex;flex-direction:column;width:100%;min-width:0;}
[data-dsh-disclosure-head]{display:flex;align-items:center;gap:6px;height:24px;min-width:0;padding:0;
  border:0;background:none;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:13px;line-height:24px;
  text-align:left;cursor:pointer;transition:color 100ms ease;}
[data-dsh-disclosure-head]:hover{color:var(--dsw-alias-label-secondary);}
[data-dsh-disclosure-head]:focus-visible{outline:none;text-decoration:underline;text-decoration-thickness:1px;text-underline-offset:4px;}
[data-dsh-disclosure-chevron]{width:6px;height:6px;flex:none;border-right:1.2px solid currentColor;
  border-bottom:1.2px solid currentColor;transform:rotate(-45deg);transition:transform 120ms ease;}
[data-dsh-disclosure][data-open] [data-dsh-disclosure-chevron]{transform:rotate(45deg);}
[data-dsh-disclosure-hint]{margin-left:auto;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:18px;}
[data-dsh-disclosure-body]{display:flex;flex-direction:column;gap:0;padding-top:4px;}
[dp-diary]{display:flex;flex-direction:column;gap:0;max-height:260px;overflow:auto;}
[dp-dline]{padding:9px 0;border-bottom:.5px solid var(--dsw-alias-border-l2);
  font-size:12px;line-height:18px;}
[dp-star]{color:var(--dsw-alias-state-warn-primary);}
[dp-exp-note]{box-sizing:border-box;padding:10px 12px;border:.5px solid color-mix(in srgb,var(--dsw-alias-state-warn-primary) 35%,transparent);
  border-radius:var(--dsw-radius-md);
  background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 9%,transparent);
  color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;}

/* ── 环境配置：自动检查 + 一键安装运行依赖（2026-11-18） ─────────────
 * 设计参照 Google Material 3 的 Lists / Cards 与 DSH 官方设置页：
 *   ① 首屏先回答「环境能不能运行」；
 *   ② 一行一项：图标 + 名称/状态 + 唯一动作/引导；
 *   ③ 自动项和手动项分开，不把功能设置混进环境；
 *   ④ 颜色只用 DSH 语义 token，浅色深色都跟着主题走。 */
[dp-start-hero]{box-sizing:border-box;display:flex;align-items:flex-start;gap:16px;padding:18px;
  border:.5px solid color-mix(in srgb,var(--dsw-alias-brand-primary) 24%,var(--dsw-alias-border-l2));
  border-radius:var(--dsw-radius-xl);
  background:linear-gradient(135deg,color-mix(in srgb,var(--dsw-alias-brand-primary) 8%,transparent),transparent 58%),
    var(--dsw-alias-settings-card-fill);}
[dp-start-mark]{box-sizing:border-box;width:44px;height:44px;flex:none;border-radius:14px;
  display:flex;align-items:center;justify-content:center;color:var(--dsw-alias-brand-primary);
  background:color-mix(in srgb,var(--dsw-alias-brand-primary) 13%,var(--dsw-alias-bg-layer-1));
  border:.5px solid color-mix(in srgb,var(--dsw-alias-brand-primary) 28%,var(--dsw-alias-border-l2));}
[dp-start-mark] svg{width:23px;height:23px;display:block;}
[dp-start-copy]{min-width:0;flex:1;display:flex;flex-direction:column;gap:4px;}
[dp-start-kicker]{color:var(--dsw-alias-brand-primary);font-size:11px;font-weight:600;letter-spacing:.08em;
  line-height:16px;text-transform:uppercase;}
[dp-start-title]{margin:0;color:var(--dsw-alias-label-primary);font-size:19px;font-weight:600;
  line-height:27px;letter-spacing:-.01em;}
[dp-start-sub]{color:var(--dsw-alias-label-secondary);font-size:12.5px;line-height:19px;}
[dp-start-score]{flex:none;display:flex;flex-direction:column;align-items:flex-end;gap:1px;padding-top:2px;}
[dp-start-score b]{color:var(--dsw-alias-label-primary);font-size:20px;font-weight:600;line-height:26px;
  font-variant-numeric:tabular-nums;letter-spacing:-.02em;}
[dp-start-score span]{color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px;white-space:nowrap;}
[dp-start-progress]{display:flex;gap:4px;padding:0 2px;}
[dp-start-progress i]{height:4px;flex:1;border-radius:999px;background:var(--dsw-alias-border-l2);
  transition:background-color .18s ease;}
[dp-start-progress i[data-on]{background:var(--dsw-alias-brand-primary);}
[dp-start-section]{display:flex;align-items:baseline;justify-content:space-between;gap:8px;margin:16px 2px 6px;}
[dp-start-section h3]{margin:0;color:var(--dsw-alias-label-secondary);font-size:12px;font-weight:600;
  letter-spacing:.05em;line-height:18px;}
[dp-start-section span]{color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px;}
[dp-start-card]{box-sizing:border-box;overflow:hidden;border:.5px solid var(--dsw-alias-border-l2);
  border-radius:var(--dsw-radius-xl);background:var(--dsw-alias-settings-card-fill);}
[dp-start-row]{box-sizing:border-box;display:flex;align-items:flex-start;gap:12px;padding:13px 14px;
  border-top:.5px solid var(--dsw-alias-border-l2);}
[dp-start-row]:first-child{border-top:0;}
[dp-start-icon]{box-sizing:border-box;width:32px;height:32px;flex:none;margin-top:1px;border-radius:10px;
  display:flex;align-items:center;justify-content:center;color:var(--dsw-alias-label-secondary);
  background:var(--dsw-alias-bg-layer-1);border:.5px solid var(--dsw-alias-border-l2);}
[dp-start-icon] svg{width:17px;height:17px;display:block;}
[dp-start-icon][data-tone="ok"]{color:var(--dsw-alias-state-success-primary);
  background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 11%,var(--dsw-alias-bg-layer-1));
  border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary) 30%,transparent);}
[dp-start-icon][data-tone="todo"]{color:var(--dsw-alias-state-warn-primary);
  background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 11%,var(--dsw-alias-bg-layer-1));
  border-color:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 30%,transparent);}
[dp-start-main]{min-width:0;flex:1;display:flex;flex-direction:column;gap:2px;}
[dp-start-titleline]{display:flex;align-items:center;gap:8px;min-width:0;flex-wrap:wrap;}
[dp-start-rowtitle]{color:var(--dsw-alias-label-primary);font-size:14px;font-weight:500;line-height:20px;}
[dp-start-chip]{display:inline-flex;align-items:center;white-space:nowrap;padding:1px 8px;
  border:.5px solid var(--dsw-alias-border-l3);border-radius:999px;color:var(--dsw-alias-label-secondary);
  font-size:11px;line-height:17px;font-weight:500;}
[dp-start-chip][data-tone="ok"]{color:var(--dsw-alias-state-success-primary);
  border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary) 42%,transparent);
  background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 7%,transparent);}
[dp-start-chip][data-tone="todo"]{color:var(--dsw-alias-state-warn-primary);
  border-color:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 42%,transparent);
  background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 7%,transparent);}
[dp-start-subline]{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;}
[dp-start-detail]{color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:17px;white-space:pre-line;}
[dp-start-actions]{flex:none;display:flex;align-items:center;gap:6px;align-self:center;}
[dp-start-more]{margin-top:14px;border-top:.5px solid var(--dsw-alias-border-l2);}
[dp-start-more > summary]{display:flex;align-items:center;gap:6px;padding:10px 2px;cursor:pointer;
  color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;list-style:none;}
[dp-start-more > summary::-webkit-details-marker]{display:none;}
[dp-start-more > summary:before{content:'›';display:inline-block;margin-right:1px;transition:transform .16s ease;}
[dp-start-more[open] > summary:before{transform:rotate(90deg);}
[dp-start-more-body]{display:flex;flex-direction:column;gap:0;padding:0 0 4px;}
[dp-start-footer]{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:2px 0 8px;}
[dp-start-checked]{color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:17px;}
[dp-start-msg]{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;padding:2px 0;}
@media (max-width:560px){
  [dp-start-hero]{flex-direction:column;}
  [dp-start-score]{align-items:flex-start;flex-direction:row;gap:6px;align-items:baseline;}
  [dp-start-row]{flex-wrap:wrap;}
  [dp-start-actions]{width:100%;padding-left:44px;justify-content:flex-start;}
}
[dp-input],[dp-textarea]{box-sizing:border-box;width:100%;height:36px;padding:0 10px;
  border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-md);
  background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);
  font:inherit;font-size:13px;line-height:20px;}
[dp-textarea]{height:auto;min-height:72px;padding:8px 10px;resize:vertical;}
[dp-input]:focus-visible,[dp-textarea]:focus-visible{outline:none;border-color:var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));
  box-shadow:0 0 0 2px color-mix(in srgb,var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary)) 18%,transparent);}
/* ⭐ 2026-11-29 主人：下拉框太丑 —— 之前全插件一条 select 专属样式都没有，
 *   10 处下拉全是浏览器原生长相，点开是系统浅色弹层，跟深色面板两个物种。
 *   这里统一 appearance:none + 自绘箭头 + 深色 option，跟 dp-input 一个长相。 */
select[dp-input]{appearance:none;-webkit-appearance:none;-moz-appearance:none;cursor:pointer;
  padding-right:28px;
  background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 16 16' fill='none' stroke='%239aa3b0' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M4 6.5l4 4 4-4'/%3E%3C/svg%3E");
  background-repeat:no-repeat;background-position:right 8px center;background-size:16px 16px;}
select[dp-input] option{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);}
select[dp-input] optgroup{color:var(--dsw-alias-label-secondary);font-weight:500;}
/* DSH 官方 Tag 的胶囊几何：固定一档，只换色 */
[dp-badge]{display:inline-flex;align-items:center;white-space:nowrap;padding:1px 8px;
  border:.5px solid var(--dsw-alias-border-l3);border-radius:999px;corner-shape:round;
  color:var(--dsw-alias-label-secondary);font-size:11px;line-height:17px;font-weight:500;}
[dp-badge][data-kind="confirmed"]{color:var(--dsw-alias-state-success-primary);
  border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary) 45%,transparent);}
[dp-badge][data-kind="corrected"]{color:var(--dsw-alias-state-warn-primary);
  border-color:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 45%,transparent);}
[dp-badge][data-kind="reference"]{color:var(--dsw-alias-brand-primary);
  border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 40%,transparent);}
[dp-badge][data-kind="inferred"]{color:var(--dsw-alias-label-secondary);}
[dp-list]{display:flex;flex-direction:column;gap:0;max-height:360px;overflow:auto;}
[dp-fact]{display:flex;flex-direction:column;gap:4px;padding:10px 0;border-bottom:.5px solid var(--dsw-alias-border-l2);
  font-size:12px;line-height:18px;}
[dp-answer]{white-space:pre-wrap;padding:10px 0;font-size:13px;line-height:20px;}
[dp-source]{color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:17px;word-break:break-all;}
[dp-source a]{color:var(--dsw-alias-brand-primary);}
[dp-kv]{display:grid;grid-template-columns:86px 1fr;gap:4px 10px;padding:4px 0;font-size:12px;line-height:18px;}
[dp-kv b]{font-weight:500;color:var(--dsw-alias-label-secondary);}
@media (hover:hover){
  [dp-tab]:hover{color:var(--dsw-alias-label-primary);}
  [dp-btn]:hover:not([disabled]){background:var(--dsw-alias-interactive-bg-hover);}
  [dp-pcard]:hover:not([disabled]){background:var(--dsw-alias-interactive-bg-hover);}
  [dp-pcard][data-on]:hover{background:color-mix(in srgb,var(--dsw-alias-brand-primary) 10%,transparent);}
}
`

    /** DSH 官方 Switch：aria-checked 驱动视觉，36×20 / 2px padding / 16px thumb。
     *  保留 on 别名，老调用点不用全改。 */
    function Switch({ on, checked, onChange, disabled, title, label }) {
      const value = checked !== undefined ? Boolean(checked) : Boolean(on)
      return h('button', {
        type: 'button',
        role: 'switch',
        'aria-checked': value ? 'true' : 'false',
        'aria-label': label || title || '开关',
        'data-dsh-switch': '',
        disabled: Boolean(disabled),
        title: title || undefined,
        onClick: () => { if (!disabled) onChange(!value) },
      }, h('span', { 'data-dsh-switch-thumb': '' }))
    }

    /** DSH 官方 SegmentedControl：4px 轨道、白色滑动指示块、28px tab。
     *  选项用 {v,label}，保留老调用点。 */
    /**（B12）绑定的形象/语音档案被删了时，下拉里补一个「已删除」项，别显示成空白。
     *  ⭐ 2026-11-07：从 Panel 组件内部**提到工厂作用域** ——
     *   相声角色表搬进 BindingPanel 后要用它，而 BindingPanel 在 Panel 外面
     *   （原来只在 Panel 内部 ⇒ ReferenceError ⇒ 整块绑定表渲染不出来）。 */
    const withMissing = (val, pairs) => {
      const list = Array.isArray(pairs) ? pairs : []
      return (val && !list.some((p) => p.value === val))
        ? [...list, { value: val, label: String(val) + '（已删除）' }]
        : list
    }

    function Seg({ value, options, onChange, disabled, label, id }) {
      const selected = options.findIndex((o) => o.v === value)
      const list = options.map((o) => o.v)
      const segId = id || ('seg-' + list.join('-').replace(/[^a-z0-9_-]/gi, '').slice(0, 40))
      return h('div', {
        role: 'tablist',
        'aria-label': label || '选项',
        'data-dsh-seg': '',
        style: {
          '--dsh-segment-count': String(options.length),
          '--dsh-segment-index': String(Math.max(0, selected)),
        },
      },
        h('span', { 'aria-hidden': 'true', 'data-dsh-seg-indicator': '' }),
        options.map((o) => h('button', {
          key: o.v,
          id: segId + '-' + o.v,
          type: 'button',
          role: 'tab',
          'aria-selected': value === o.v ? 'true' : 'false',
          'aria-controls': segId + '-' + o.v + '-panel',
          tabIndex: value === o.v ? 0 : -1,
          'data-dsh-seg-tab': '',
          disabled: Boolean(disabled || o.disabled),
          title: o.title || undefined,
          onClick: () => { if (!disabled && !o.disabled && value !== o.v) onChange(o.v) },
        }, o.label)))
    }

    /** 高级设置默认收起：DSH 原生 24px disclosure 行，不抢主操作视线。 */
    function Disclosure({ title, children, defaultOpen = false, hint }) {
      const [open, setOpen] = React.useState(Boolean(defaultOpen))
      return h('div', { 'data-dsh-disclosure': '', 'data-open': open ? '' : undefined },
        h('button', {
          type: 'button',
          'data-dsh-disclosure-head': '',
          'aria-expanded': open ? 'true' : 'false',
          onClick: () => setOpen((v) => !v),
        },
          h('span', { 'aria-hidden': 'true', 'data-dsh-disclosure-chevron': '' }),
          h('span', { 'data-dsh-disclosure-title': '' }, title),
          hint ? h('span', { 'data-dsh-disclosure-hint': '' }, hint) : null),
        open ? h('div', { 'data-dsh-disclosure-body': '' }, children) : null)
    }

    class Boundary extends React.Component {
      constructor(props) { super(props); this.state = { err: null } }
      static getDerivedStateFromError(err) { return { err: String((err && err.message) || err) } }
      render() {
        if (this.state.err) {
          return h('div', { 'dp-card': '' },
            h('div', { 'dp-title': '' }, '桌宠面板出错了'),
            h('div', { 'dp-sub': '' }, this.state.err),
            h('button', { 'dp-btn': '', onClick: () => this.setState({ err: null }) }, '重试'))
        }
        return this.props.children
      }
    }

    const PERSONA_DESC = {
      infp: '治愈小鱼 · 温柔安静，共情力满，陪你发呆',
      entp: '毒舌本鱼 · 嘴毒手勤，倒反天罡管你要 token 和白饭',
      esfp: '元气小鱼 · 自来熟表演家，什么都能庆祝一下',
      istj: '维修工小鱼 · 一丝不苟，天生的新手引导员',
      estj: '法官小鱼 · 结论先行，秩序感强，视频游戏自动开庭',
      custom: '自定义小鱼 · 名字、口吻、主动程度都由你定',
    }
    /* ⭐ 2026-11-10 主人：「她的性格面板里的 mbti 是不是也要写出来」
     *
     *   权威来源是后端 personaCards（带 mbti / traits / express）。
     *   这里是**离线兜底** —— 接口没通、首次渲染还没拉到数据时也得有 MBTI，
     *   否则主人会看到"卡片先没 MBTI、2 秒后突然冒出来"（闪一下很难看）。
     *
     *   ⚠️ 跟 personas/*.json 的 mbti 字段**必须一致**（有测试钉住）。
     *      自定义人格不在表里 —— 它的 MBTI 由主人自己选，兜底时留空（不猜）。 */
    const PERSONA_MBTI = { infp: 'INFP', entp: 'ENTP', esfp: 'ESFP', istj: 'ISTJ', estj: 'ESTJ' }
    const MBTI_TRAIT_TEXT = { I: '内向', E: '外向', N: '直觉', S: '实感', F: '情感', T: '思考', P: '随性', J: '计划' }
    /* F/T 决定"情绪外露多少"——跟 lib/pet-face.mjs 的 MBTI_EXPRESS 同一套规则 */
    const MBTI_EXPRESS_TEXT = { F: 1.2, T: 0.7 }
    /* 🔴 2026-11-10 主人令：形象卡上的「动作」「表情」两个下拉已删（连同这里那三个常量）。
     *   动作/表情依旧按默认全开工作 —— 只是不再让用户看见这些内部开关。 */
    const PITCH_TEXT = (n) => ((Number(n) >= 0 ? '+' : '') + Number(n) + 'Hz')
    const RATE_TEXT = (n) => ((Number(n) >= 0 ? '+' : '') + Number(n) + '%')
    const pitchNumber = (text) => {
      const n = parseInt(String(text || '').replace(/[^0-9+-]/g, ''), 10)
      return Number.isFinite(n) ? Math.max(-50, Math.min(50, n)) : 0
    }
    const rateNumber = (text) => {
      const n = parseInt(String(text || '').replace(/[^0-9+-]/g, ''), 10)
      return Number.isFinite(n) ? Math.max(-50, Math.min(100, n)) : 0
    }
    const pitchTextFor = (s, voiceProfiles) => {
      const own = String((s && s.voicePitch) || '').trim()
      if (own) return own
      const hit = (Array.isArray(voiceProfiles) ? voiceProfiles : []).find((v) => v && v.id === (s && s.voiceId))
        || (Array.isArray(voiceProfiles) ? voiceProfiles : []).find((v) => v && v.id === 'default')
      return (hit && hit.pitch) || '+0Hz'
    }
    const rateTextFor = (s, voiceProfiles) => {
      const own = String((s && s.voiceRate) || '').trim()
      if (own) return own
      const hit = (Array.isArray(voiceProfiles) ? voiceProfiles : []).find((v) => v && v.id === (s && s.voiceId))
        || (Array.isArray(voiceProfiles) ? voiceProfiles : []).find((v) => v && v.id === 'default')
      return (hit && hit.rate) || '+0%'
    }
    /* PSD 缩略图：复用 Studio 的 ag-psd（同一个引擎，不另装库）。懒加载，只有导入 PSD 才用。 */
    let agPsdLoadPromise = null
    const loadAgPsd = () => {
      if (window.agPsd) return Promise.resolve(window.agPsd)
      if (!agPsdLoadPromise) {
        agPsdLoadPromise = new Promise((resolve, reject) => {
          const s = document.createElement('script')
          s.src = API + '/pet/studio/engine/ag-psd.min.js'
          s.onload = () => (window.agPsd ? resolve(window.agPsd) : reject(new Error('ag-psd 没加载出来')))
          s.onerror = () => reject(new Error('ag-psd 没加载出来'))
          document.head.appendChild(s)
        })
      }
      return agPsdLoadPromise
    }
    /* Rigger：把 PSD 图层压平成一张图（Studio 用的同一份引擎）。
     * ⚠️ 以前面板只加载 ag-psd，没有这个 ⇒ 只能拿 psd.imageData（合成图）——
     *    而 AI 拆图导出的 PSD 合成图是全透明的 ⇒ 缩略图全空白（2026-11-07 实测）。 */
    let riggerLoadPromise = null
    const loadRigger = () => {
      if (window.Rigger) return Promise.resolve(window.Rigger)
      if (!riggerLoadPromise) {
        riggerLoadPromise = new Promise((resolve, reject) => {
          const s = document.createElement('script')
          s.src = API + '/pet/studio/engine/rigger.js'
          s.onload = () => (window.Rigger ? resolve(window.Rigger) : reject(new Error('压平引擎没加载出来')))
          s.onerror = () => reject(new Error('压平引擎没加载出来'))
          document.head.appendChild(s)
        })
      }
      return riggerLoadPromise
    }
    const makePsdThumb = async (file) => {
      const ag = await loadAgPsd()
      const Rigger = await loadRigger()
      const buf = await file.arrayBuffer()
      /* 🔴🔴 2026-11-07 真 bug（实测坐实）：
       *   原来这里取的是 `psd.imageData`（PSD 的**合成图**）。
       *   豆包这类 AI 拆图导出的 PSD **不写合成图** —— 15 个图层都有真实像素，
       *   但合成图 alpha 全 0。拿它做缩略图 ⇒ 生成一张 240×240 **全透明**的 PNG
       *   ⇒ 面板上那张卡就是一块空白（实测 alpha>8 的像素 0/19200，最大 alpha 0）。
       *   ⇒ 现在改成**把图层压平**（跟 Studio 用同一个 Rigger.flattenPsdToImg），
       *     并且合成图直接不读（省内存，也不给它误导的机会）。 */
      const psd = ag.readPsd(new Uint8Array(buf), {
        useImageData: true, skipThumbnail: true,
        skipCompositeImageData: true,   // 合成图不可信
        skipLayerImageData: false,      // 必须读图层——压平要用
      })
      if (!Rigger || typeof Rigger.flattenPsdToImg !== 'function') throw new Error('压平引擎没加载')
      const flat = Rigger.flattenPsdToImg(psd)
      return await flatToThumbBlob(flat)
    }

    /** 压平后的位图 → 裁掉透明边 → 缩到 ≤240 → PNG Blob。
     *  **全透明返回 null** —— 宁可不给图（卡片显示「无预览」），
     *  也不给一张空白图（那会让人以为形象坏了，2026-11-07 踩过）。 */
    const flatToThumbBlob = async (flat, max = 240) => {
      if (!flat || !flat.width || !flat.height || !flat.data) return null
      const W = flat.width, H = flat.height, d = flat.data
      let minX = W, minY = H, maxX = -1, maxY = -1
      for (let y = 0; y < H; y++) {
        const row = y * W
        for (let x = 0; x < W; x++) {
          if (d[(row + x) * 4 + 3] > 8) {
            if (x < minX) minX = x
            if (x > maxX) maxX = x
            if (y < minY) minY = y
            if (y > maxY) maxY = y
          }
        }
      }
      if (maxX < 0) return null
      const cw = maxX - minX + 1, ch = maxY - minY + 1
      const sc = Math.min(1, max / Math.max(cw, ch))
      const ow = Math.max(1, Math.round(cw * sc)), oh = Math.max(1, Math.round(ch * sc))
      const src = document.createElement('canvas')
      src.width = W; src.height = H
      src.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(d), W, H), 0, 0)
      const out = document.createElement('canvas')
      out.width = ow; out.height = oh
      out.getContext('2d').drawImage(src, minX, minY, cw, ch, 0, 0, ow, oh)
      return await new Promise((resolve) => out.toBlob(resolve, 'image/png'))
    }

    /** 已经试过自动补缩略图的卡（每张每会话只试一次，不反复拉大 PSD）。 */
    const thumbRepairTried = new Set()

    /** 一张形象卡：名字可改；声音/动作/表情都只属于这张卡。
     *  卡片本身可收起；几十张时由外面 SkinLibrary 控制“一次只开一张”。 */
    function SkinCard({ s, isDefault, isCurrent, isBuiltin, voiceProfiles, voiceCatalog, voiceCtx, inUse, previewing, open: controlledOpen, onToggle, onUse, onRename, onPatch, onDelete, onPreview, onStop, onDesign, onRepairThumb, globalCall }) {
      const [localOpen, setLocalOpen] = React.useState(Boolean(isDefault) || Boolean(isCurrent))
      const open = controlledOpen === undefined ? localOpen : Boolean(controlledOpen)
      const toggleOpen = () => { if (onToggle) onToggle(); else setLocalOpen((v) => !v) }
      const bodyId = 'dp-skin-body-' + (String(s.id || 'skin').replace(/[^a-z0-9_-]/gi, '') || 'skin')
      const [renaming, setRenaming] = React.useState(false)
      const [name, setName] = React.useState(String(s.name || ''))
      const [pitch, setPitch] = React.useState(pitchNumber(pitchTextFor(s, voiceProfiles)))
      const [rate, setRate] = React.useState(rateNumber(rateTextFor(s, voiceProfiles)))
      const [voiceSample, setVoiceSample] = React.useState(String(s.voiceSample || ''))
      const [broken, setBroken] = React.useState(false)
      const [confirmingDelete, setConfirmingDelete] = React.useState(false)
      const [menuOpen, setMenuOpen] = React.useState(false)
      /* ⭐ 2026-11-24：这张卡自己的称呼（空 = 跟随全局）。 */
      const [callEditing, setCallEditing] = React.useState(false)
      const [callAddress, setCallAddress] = React.useState(String(s.callAddress || ''))
      const [callSelfName, setCallSelfName] = React.useState(String(s.callSelfName || ''))
      const menuRef = React.useRef(null)
      const menuBtnRef = React.useRef(null)
      const menuId = 'dp-skin-menu-' + (String(s.id || 'skin').replace(/[^a-z0-9_-]/gi, '') || 'skin')
      const closeMenu = () => { setMenuOpen(false); setConfirmingDelete(false) }
      /* ⭐ 2026-11-07：声音下拉只列**音色**（微软目录直接选）。
       *   「语音档案」概念删掉；旧档案只在还有数据时以「自定义声音」出现，不再有管理入口。 */
      const voiceGroups = voiceOptionsFor(s, voiceProfiles, voiceCatalog, voiceCtx)
      /* 🔴 2026-11-07：自动补缩略图。
       *   以前导入 AI 拆图 PSD，缩略图会是一张**全透明**的空白图（合成图为空）。
       *   已经踩过的卡不能靠主人重新导入来修（重导还会多一张同名卡）。
       *   ⇒ 卡片挂载时自己检查一遍：整张图 alpha 全 0 就自动重新压平生成一次。
       *   每张卡每个会话只试一次，失败不反复拉 20MB 的 PSD。 */
      React.useEffect(() => {
        if (isBuiltin || !s.previewUrl || !onRepairThumb) return undefined
        if (thumbRepairTried.has(s.id)) return undefined
        let alive = true
        ;(async () => {
          try {
            const img = new Image()
            img.src = s.previewUrl
            await img.decode()
            const cw = img.naturalWidth || img.width
            const ch = img.naturalHeight || img.height
            if (!cw || !ch) return
            const c = document.createElement('canvas')
            c.width = cw; c.height = ch
            const g = c.getContext('2d')
            g.drawImage(img, 0, 0)
            const d = g.getImageData(0, 0, cw, ch).data
            let any = false
            for (let i = 3; i < d.length; i += 4) { if (d[i] > 8) { any = true; break } }
            if (!any && alive) {
              thumbRepairTried.add(s.id)
              onRepairThumb(s.id)
            }
          } catch { thumbRepairTried.add(s.id) }
        })()
        return () => { alive = false }
      }, [s.id, s.previewUrl])
      React.useEffect(() => { if (!renaming) setName(String(s.name || '')) }, [s.name, renaming])
      React.useEffect(() => { setPitch(pitchNumber(pitchTextFor(s, voiceProfiles))) }, [s.voiceId, s.voicePitch, voiceProfiles])
      React.useEffect(() => { setRate(rateNumber(rateTextFor(s, voiceProfiles))) }, [s.voiceId, s.voiceRate, voiceProfiles])
      React.useEffect(() => { setVoiceSample(String(s.voiceSample || '')) }, [s.voiceSample])
      React.useEffect(() => {
        setCallAddress(String(s.callAddress || ''))
        setCallSelfName(String(s.callSelfName || ''))
      }, [s.callAddress, s.callSelfName])
      /* 形象卡右上角菜单：点菜单外、Esc、焦点移出都关闭；键盘切到别的卡也不留旧菜单。 */
      React.useEffect(() => {
        if (!menuOpen) return undefined
        const onPointerDown = (e) => {
          const t = e.target
          if (menuRef.current && menuRef.current.contains(t)) return
          if (menuBtnRef.current && menuBtnRef.current.contains(t)) return
          closeMenu()
        }
        const onKeyDown = (e) => {
          if (e.key !== 'Escape' && e.key !== 'Esc') return
          closeMenu()
          try { menuBtnRef.current && menuBtnRef.current.focus() } catch { }
        }
        const onFocusIn = (e) => {
          const t = e.target
          if (menuRef.current && menuRef.current.contains(t)) return
          if (menuBtnRef.current && menuBtnRef.current.contains(t)) return
          closeMenu()
        }
        document.addEventListener('pointerdown', onPointerDown, true)
        document.addEventListener('keydown', onKeyDown)
        document.addEventListener('focusin', onFocusIn)
        return () => {
          document.removeEventListener('pointerdown', onPointerDown, true)
          document.removeEventListener('keydown', onKeyDown)
          document.removeEventListener('focusin', onFocusIn)
        }
      }, [menuOpen])
      const voiceId = (!s.voiceId || s.voiceId === '@persona') ? '@persona' : String(s.voiceId)
      const gc = globalCall && typeof globalCall === 'object' ? globalCall : {}
      const gcAddress = String(gc.address || '').trim() || '你'
      const gcSelfName = String(gc.selfName || '').trim() || '小鱼'
      const callSummary = (() => {
        const a = String(s.callAddress || '').trim()
        const n = String(s.callSelfName || '').trim()
        if (!a && !n) return '跟随全局（' + gcAddress + ' / ' + gcSelfName + '）'
        if (a && n) return a + ' / ' + n + '（单独设置）'
        if (a) return a + ' / 跟随全局（她叫' + gcSelfName + '）'
        return '跟随全局（' + gcAddress + '） / ' + n
      })()
      const saveCall = (patch) => { try { onPatch(s.id, patch) } catch { /* 保存失败由外层提示 */ } }
      const saveName = () => {
        const v = String(name || '').trim()
        if (!v) return
        onRename(s.id, v)
        setRenaming(false)
      }
      return h('div', { 'dp-skin': '' },
        /* 官方设置行的结构：左缩略图 / 中间标题+副标题 / 右侧操作 · 整行可点开 */
        h('div', {
          'dp-skin-head': '', role: 'button', tabIndex: 0,
          'aria-expanded': open ? 'true' : 'false',
          'aria-controls': bodyId,
          onClick: toggleOpen,
          onKeyDown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleOpen() } },
        },
          broken
            ? h('div', { 'dp-skin-preview': '', 'data-empty': '' }, '无预览')
            : h('img', {
              'dp-skin-preview': '', src: s.previewUrl, alt: s.name,
              onError: () => setBroken(true),
            }),
          h('div', { 'dp-skin-name': '' },
            renaming
              ? h('div', { 'dp-skin-rename': '', onClick: (e) => e.stopPropagation() },
                h('input', {
                  'dp-input': '', value: name, autoFocus: true,
                  onChange: (e) => setName(e.target.value),
                  onKeyDown: (e) => { if (e.key === 'Enter') saveName(); if (e.key === 'Escape') setRenaming(false) },
                }),
                h('button', {
                  'dp-btn': '', 'data-size': 'sm', icon: I.check(),
                  title: '保存名称', 'aria-label': '保存名称',
                  onClick: saveName,
                }),
                h('button', {
                  'dp-btn': '', 'data-size': 'sm', icon: I.x(),
                  title: '取消改名', 'aria-label': '取消改名',
                  onClick: () => { setName(String(s.name || '')); setRenaming(false) },
                }))
              : h('div', { 'dp-skin-title-row': '' },
                h('div', { 'dp-title': '' }, String(s.name || '未命名桌宠')),
                isBuiltin
                  ? h('span', { 'dp-badge': '', 'data-kind': 'confirmed' }, '内置 · 兜底')
                  : (isCurrent
                    ? h('span', { 'dp-badge': '', 'data-kind': 'reference' }, '使用中')
                    : (isDefault ? h('span', { 'dp-badge': '', 'data-kind': 'reference' }, '默认使用') : null))),
            h('div', { 'dp-sub': '' },
              '绑定声音：' + voiceHuman(voiceId, voiceCtx, 'brief')),
            h('div', { 'dp-sub': '' }, '称呼：' + callSummary)),
          h('div', { 'dp-skin-tools': '' },
            (!isCurrent && onUse)
              ? h('button', {
                'dp-btn': '', 'data-size': 'sm', 'dp-skin-use': '',
                title: '用这张形象', 'aria-label': '用这张形象',
                onClick: (e) => { e.stopPropagation(); onUse() },
                onKeyDown: (e) => e.stopPropagation(),
              }, '使用')
              : null,
            h('button', {
              'dp-icon-btn': '', title: '更多操作', 'aria-label': '更多操作',
              ref: menuBtnRef,
              'aria-haspopup': 'menu',
              'aria-expanded': menuOpen ? 'true' : 'false',
              'aria-controls': menuId,
              onClick: (e) => { e.stopPropagation(); setConfirmingDelete(false); setMenuOpen((v) => !v) },
            }, I.more()),
            h('span', { 'dp-skin-chevron': '', 'data-open': open ? '' : undefined, 'aria-hidden': 'true' }, I.chevron())),
        ),
        menuOpen
          ? h('div', { 'dp-skin-menu': '', id: menuId, role: 'menu', ref: menuRef, onClick: (e) => e.stopPropagation() },
            !isBuiltin
              ? h('button', { 'dp-menu-item': '', role: 'menuitem', onClick: () => { closeMenu(); setRenaming(true) } }, I.pencil(), '改名')
              : null,
            h('button', { 'dp-menu-item': '', role: 'menuitem', onClick: () => { closeMenu(); onDesign(s.id) } }, I.palette(), '打开设计台'),
            isBuiltin ? null : (confirmingDelete
              ? h('div', { 'dp-menu-confirm': '', role: 'group' },
                h('span', {}, '删掉「' + String(s.name || '这张形象') + '」？'),
                h('button', {
                  'dp-btn': '', 'data-size': 'sm', icon: I.check(), role: 'menuitem',
                  title: '确认删除', 'aria-label': '确认删除',
                  onClick: () => { closeMenu(); onDelete(s.id) },
                }),
                h('button', {
                  'dp-btn': '', 'data-size': 'sm', icon: I.x(), role: 'menuitem',
                  title: '取消删除', 'aria-label': '取消删除',
                  onClick: () => setConfirmingDelete(false),
                }))
              : h('button', { 'dp-menu-item': '', 'data-danger': '', role: 'menuitem', onClick: () => setConfirmingDelete(true) }, I.trash(), '删除')))
          : null,
        open
          ? h('div', { 'dp-skin-settings': '', id: bodyId },
            h('div', { 'dp-skin-row': '' },
              h('div', { 'dp-skin-label': '' }, '绑定声音'),
              h('select', {
                'dp-input': '', value: voiceId,
                onChange: (e) => onPatch(s.id, { voiceId: e.target.value, voicePitch: '', voiceRate: '' }),
              }, [
                ...voiceGroups.loose.map((o) => h('option', { key: o.value, value: o.value }, o.label)),
                ...voiceGroups.groups.map((g) => h('optgroup', { key: 'g-' + g.label, label: g.label },
                  g.items.map((o) => h('option', { key: o.value, value: o.value }, o.label)))),
                ...voiceGroups.missing.map((o) => h('option', { key: o.value, value: o.value }, o.label)),
              ]),
              /* 一个按钮搞定试听/停止（不重复放两个按钮）。 */
              h('button', {
                'dp-btn': '', 'data-size': 'sm',
                icon: previewing ? I.stop() : I.speaker(),
                title: previewing ? '停止试听' : '试听',
                'aria-label': previewing ? '停止试听' : '试听',
                onClick: (e) => {
                  e.stopPropagation()
                  if (previewing) onStop()
                  else onPreview(s)
                },
              })),
            h('div', { 'dp-sub': '' }, '这张卡实际会用：' + voiceGroups.current),
            h('div', { 'dp-sub': '' },
              inUse
                ? '这张卡现在就是她的形象，她说话就用上面这个声音；换一张卡要改下面的「绑定设置」。'
                : '这张卡现在还没用上（她的形象是别的卡）—— 想让她用这张，去下面「绑定设置」里选它。'),
            /* ⭐ 2026-11-24：这张卡自己的叫法。留空就跟随全局，两个字段各自判断。 */
            h('div', { 'dp-skin-row': '' },
              h('div', { 'dp-skin-label': '' }, '称呼'),
              h('div', { 'dp-grow': '' }, h('div', { 'dp-sub': '' }, callSummary)),
              h('button', {
                'dp-btn': '', 'data-size': 'sm',
                onClick: (e) => { e.stopPropagation(); setCallEditing((v) => !v) },
              }, callEditing ? '收起' : '单独设置')),
            callEditing
              ? h('div', {},
                h('div', { 'dp-skin-row': '' },
                  h('input', {
                    'dp-input': '', value: callAddress, placeholder: '她该怎么叫你（留空跟随全局）',
                    style: { width: '40%' },
                    onChange: (e) => setCallAddress(e.target.value),
                    onBlur: () => saveCall({ callAddress }),
                    onKeyDown: (e) => { if (e.key === 'Enter') e.currentTarget.blur() },
                  }),
                  h('input', {
                    'dp-input': '', value: callSelfName, placeholder: '她叫什么（留空跟随全局）',
                    style: { width: '30%' },
                    onChange: (e) => setCallSelfName(e.target.value),
                    onBlur: () => saveCall({ callSelfName }),
                    onKeyDown: (e) => { if (e.key === 'Enter') e.currentTarget.blur() },
                  })),
                h('div', { 'dp-row': '' },
                  h('div', { 'dp-grow': '', 'dp-sub': '' }, '留空就跟随全局：' + gcAddress + ' / ' + gcSelfName),
                  h('button', {
                    'dp-btn': '', 'data-size': 'sm',
                    title: '把「她叫」填成这张卡的名字',
                    onClick: () => {
                      const v = String(s.name || '').trim()
                      setCallSelfName(v)
                      saveCall({ callSelfName: v })
                    },
                  }, '用卡名'),
                  h('button', {
                    'dp-btn': '', 'data-size': 'sm',
                    onClick: () => {
                      setCallAddress(''); setCallSelfName('')
                      saveCall({ callAddress: '', callSelfName: '' })
                    },
                  }, '恢复跟随全局')))
              : null,
            /* 声音微调直接平铺，不再有「高级：声音」标题/折叠。 */
            h('div', { 'dp-advanced': '', 'dp-advanced-open': '' },
              h('div', { 'dp-skin-row': '', 'dp-skin-slider-row': '' },
                h('div', { 'dp-skin-label': '' }, '音调'),
                h('input', {
                  type: 'range', min: -50, max: 50, step: 1, value: pitch,
                  className: 'dp-pitch', style: { width: '100%', minWidth: 0 },
                  onChange: (e) => setPitch(Number(e.target.value)),
                  onMouseUp: (e) => onPatch(s.id, { voicePitch: PITCH_TEXT(Number(e.target.value)) }),
                  onTouchEnd: (e) => onPatch(s.id, { voicePitch: PITCH_TEXT(Number(e.target.value)) }),
                  onKeyUp: (e) => onPatch(s.id, { voicePitch: PITCH_TEXT(Number(e.target.value)) }),
                  onPointerUp: (e) => onPatch(s.id, { voicePitch: PITCH_TEXT(Number(e.target.value)) }),
                  onBlur: (e) => onPatch(s.id, { voicePitch: PITCH_TEXT(Number(e.target.value)) }),
                }),
                h('span', { 'dp-sub dp-slider-value': '' }, PITCH_TEXT(pitch))),
              h('div', { 'dp-skin-row': '', 'dp-skin-slider-row': '' },
                h('div', { 'dp-skin-label': '' }, '语速'),
                h('input', {
                  type: 'range', min: -50, max: 100, step: 1, value: rate,
                  className: 'dp-rate', style: { width: '100%', minWidth: 0 },
                  onChange: (e) => setRate(Number(e.target.value)),
                  onMouseUp: (e) => onPatch(s.id, { voiceRate: RATE_TEXT(Number(e.target.value)) }),
                  onTouchEnd: (e) => onPatch(s.id, { voiceRate: RATE_TEXT(Number(e.target.value)) }),
                  onKeyUp: (e) => onPatch(s.id, { voiceRate: RATE_TEXT(Number(e.target.value)) }),
                  onPointerUp: (e) => onPatch(s.id, { voiceRate: RATE_TEXT(Number(e.target.value)) }),
                  onBlur: (e) => onPatch(s.id, { voiceRate: RATE_TEXT(Number(e.target.value)) }),
                }),
                h('span', { 'dp-sub dp-slider-value': '' }, RATE_TEXT(rate)),
                h('button', {
                  'dp-btn': '', 'data-size': 'sm', icon: I.refresh(),
                  title: '恢复默认音调和语速', 'aria-label': '恢复默认音调和语速',
                  onClick: () => {
                    setPitch(pitchNumber(pitchTextFor({ ...s, voicePitch: '' }, voiceProfiles)))
                    setRate(rateNumber(rateTextFor({ ...s, voiceRate: '' }, voiceProfiles)))
                    onPatch(s.id, { voicePitch: '', voiceRate: '' })
                  },
                })),
              h('div', { 'dp-skin-row': '' },
                h('div', { 'dp-skin-label': '' }, '试听台词'),
                h('input', {
                  'dp-input': '', value: voiceSample, placeholder: '你好呀，我是小鱼～',
                  onChange: (e) => setVoiceSample(e.target.value),
                  onBlur: () => onPatch(s.id, { voiceSample }),
                  onKeyDown: (e) => { if (e.key === 'Enter') onPatch(s.id, { voiceSample }) },
                }),
                h('span', { 'dp-sub': '' }, '这张卡试听时念的话，改完自动保存')),
            ),
            /* 🔴 2026-11-10 主人令：删掉「动作」「表情」两个下拉。
             *   · 「动作」名字叫动作，实际只决定"哪些场景允许她随机换个表情"；
             *     关掉「点击」，点她照样有反应，只是不换表情 —— 名字和效果对不上。
             *   · 「表情」在没有自定义表情时两个选项完全一样；有也不知道该选哪个。
             *   ⇒ 默认全开、有自定义表情就自动用。这两个概念不再出现在面板上。 */
            )
          : null)
    }

    /** 把一个声音 id 说成人话。
     *  ⭐ 2026-11-07 主人：「形象卡下面的声音，第一眼看上去会不会困惑」。
     *   原来摘要只写"跟人格"——跟的是**全局当前性格**（cast.resolve 用 cfg.petPersona），
     *   卡片上没写跟谁、也没写实际是哪个声音 ⇒ 第一眼必懵。
     *   ⇒ 现在：
     *     跟性格  → "跟性格（治愈小鱼）：晓晓"（真声音）
     *     不绑定  → "全局语音：晓伊"
     *     档案    → 档案名
     *     音色    → "晓晓（女·温暖）"
     *     不认识  → "xxx（已删除）"
     *   mode：
     *     full  = 完整（带音色标签）
     *     brief = 摘要行用（省掉标签，摘要行窄）
     *     loose = 下拉项用（更短 —— 下拉框只有 240px，长了会被截断反而更懵） */
    const voiceHuman = (id, ctx, mode) => {
      const c = ctx || {}
      const m = mode || 'full'
      const profiles = Array.isArray(c.profiles) ? c.profiles : []
      const catalog = Array.isArray(c.catalog) ? c.catalog : []
      const key = String(id || '')
      if (key === '@persona') {
        const pv = String((c.personaVoices || {})[c.persona] || '')
        const inner = (pv && pv !== '@persona') ? voiceHuman(pv, c, m) : (c.globalVoiceName || '默认声音')
        return m === 'loose' ? '跟随默认声音' : '跟随默认声音（' + inner + '）'
      }
      if (!key) return m === 'loose'
        ? '跟随默认声音'
        : '跟随默认声音（' + (c.globalVoiceName || '默认声音') + '）'
      const p = profiles.find((v) => v && v.id === key)
      if (p) return p.name
      const t = catalog.find((v) => v && v.id === key)
      if (t) return m === 'brief' ? t.name : t.name + (t.tag ? '（' + t.tag + '）' : '')
      return key + '（已删除）'
    }

    /** 形象卡的声音下拉：**只列音色**（2026-11-07 语音重设计）。
     *  「语音档案」概念已删除；旧档案若还有数据，以「自定义声音」出现（不再有管理入口）。 */
    const voiceOptionsFor = (s, voiceProfiles, catalog, ctx) => {
      const voiceIdForDisplay = (x) => (!x || !x.voiceId || x.voiceId === '@persona') ? '@persona' : String(x.voiceId)
      const allProfiles = Array.isArray(voiceProfiles) ? voiceProfiles : []
      /* 「语音档案」概念已删：只留用户自己建的可调声音；内置 default 档案
       * （“跟随全局语音设置”）不再单列，避免又变成音色加档案两套东西。 */
      const profiles = allProfiles.filter((v) => v && !v.readonly)
      const cat = Array.isArray(catalog) ? catalog : []
      const cur = String((s && s.voiceId) || '')
      const profItems = profiles.map((v) => ({ value: v.id, label: v.name }))
      const catItems = cat.map((v) => ({
        value: v.id, label: v.name + (v.tag ? '（' + v.tag + '）' : ''),
      }))
      const known = cur === '@persona' || cur === '' || profItems.concat(catItems).some((o) => o.value === cur)
      const curProfile = allProfiles.find((v) => v && v.id === cur)
      const missing = (cur && !known)
        ? [{ value: cur, label: curProfile ? curProfile.name : (cur + '（已删除）') }] : []
      return {
        groups: [
          { label: '微软音色', items: catItems },
          ...(profItems.length ? [{ label: '自定义声音', items: profItems }] : []),
        ],
        missing,
        /* 只有一条“跟随默认声音”——跟语音区里的默认声音是同一个东西，
         * 不再放两条名字不同、实际相同的选项（2026-11-07 主人：不要重复多余）。 */
        loose: [
          { value: '@persona', label: voiceHuman('@persona', ctx, 'loose') },
        ],
        /* 下拉框只有 240px，长的会被截断 ⇒ 实际是哪个声音另起一行说 */
        current: voiceHuman(voiceIdForDisplay(s), ctx, 'full'),
      }
    }
    /** 内置小鱼也是「桌宠形象卡」的一员：可设声音/动作/表情，但永远兜底、不能删。 */
    function BuiltinSkinCard(props) {
      return h(SkinCard, { ...props, isBuiltin: true })
    }

    /* ⭐ 2026-11-17 主人：「形象卡，里面的是不是要能收起来，不然几十个形象怎么解决？」
     *   三层收纳（不新增配置、不隐藏能力）：
     *     ① 整个形象卡区可收起，标题行只报「当前是谁 + 共几张」
     *     ② 展开后只给「正在使用 + 最近几张」，其余走「查看全部」
     *     ③ 全部形象弹窗里可搜索，点一张就换
     *   单卡由 openId 控制，**一次只开一张**。 */
    const SKIN_RECENT_KEY = 'dsh-deskpet-skin-recent-v1'
    const readSkinRecent = () => {
      try {
        const raw = window.localStorage && window.localStorage.getItem(SKIN_RECENT_KEY)
        const arr = JSON.parse(raw || '[]')
        return Array.isArray(arr) ? arr.map(String).filter(Boolean).slice(0, 20) : []
      } catch { return [] }
    }
    const writeSkinRecent = (ids) => {
      try { if (window.localStorage) window.localStorage.setItem(SKIN_RECENT_KEY, JSON.stringify((ids || []).slice(0, 20))) } catch { }
    }
    /* ⭐⭐ 2026-12-15 创意工坊 2.0：发现 / 详情 / 安装 / 已安装 / 收藏 / 投稿
     *
     * 🔴 四条约束（改这里之前先看）：
     *   ① **只在切到工坊时才发请求**，绝不进 8 秒 pull()。
     *   ② 安装默认**不切换**当前形象；勾了「装完立即换上」才切（走和「我的形象」同一套 skinUse）。
     *   ③ 连不上：有缓存/本机内容就照常显示 + 顶部提示；没有就错误块 + 重试，不白屏。
     *   ④ **不编数字**：没有下载量/评分就不显示，不放假数据、假评论。
     */
    const WS_CATS = [
      { id: 'all', label: '全部' }, { id: 'healing', label: '治愈' }, { id: 'funny', label: '搞怪' },
      { id: 'anime', label: '二次元' }, { id: 'guofeng', label: '国风' }, { id: 'original', label: '原创' }, { id: 'other', label: '其他' },
    ]
    const WS_CAT_LABEL = { healing: '治愈', funny: '搞怪', anime: '二次元', guofeng: '国风', original: '原创', other: '其他' }
    const WS_LICENSES = ['CC0', 'CC-BY-4.0', 'CC-BY-NC-4.0', 'All-Rights-Reserved']
    const WS_FAV_KEY = 'dsh-deskpet-workshop-favorites-v1'
    const WS_SUB_KEY = 'dsh-deskpet-workshop-submissions-v1'
    const WS_ISSUE_URL = 'https://github.com/NEWJO123/dsh-deskpet-xiaoyu/issues/new?template=workshop-submit.yml'
    /** 预览工具注入点：只在 tools/workshop-preview.mjs 里存在；真界面里是 null。 */
    const WS_PV = (typeof window !== 'undefined' && window.__DSH_PET_WORKSHOP_PREVIEW__) || null
    const wsFmtBytes = (n) => { const b = Number(n) || 0; if (!b) return ''; return b >= 1048576 ? (Math.round(b / 104857.6) / 10).toFixed(1) + 'MB' : Math.max(1, Math.round(b / 1024)) + 'KB' }
    const wsFmtDate = (v) => { const s = String(v || ''); const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? (m[2] + '-' + m[3]) : (s ? s.slice(0, 10) : '') }
    const wsSafeImg = (u) => {
      const s = String(u || '').trim()
      if (!s) return ''
      if (s.startsWith('/api/deskpet/pet/') && !s.includes('..')) return s
      if (/^data:image\/(png|jpe?g|webp);base64,/i.test(s)) return s
      if (/^https:\/\//i.test(s)) return s
      return ''
    }
    const wsSafeLink = (u) => (/^https:\/\//i.test(String(u || '').trim()) ? String(u).trim() : '')
    const readWsFavs = () => { try { const j = JSON.parse((window.localStorage && window.localStorage.getItem(WS_FAV_KEY)) || '{}'); return j && typeof j === 'object' && !Array.isArray(j) ? j : {} } catch { return {} } }
    const writeWsFavs = (m) => { try { window.localStorage && window.localStorage.setItem(WS_FAV_KEY, JSON.stringify(m || {})) } catch { } }
    const readWsSubs = () => { try { const j = JSON.parse((window.localStorage && window.localStorage.getItem(WS_SUB_KEY)) || '[]'); return Array.isArray(j) ? j : [] } catch { return [] } }
    const writeWsSubs = (a) => { try { window.localStorage && window.localStorage.setItem(WS_SUB_KEY, JSON.stringify((a || []).slice(0, 50))) } catch { } }
    const wsCopyText = async (text) => {
      try { if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(text); return true } } catch { }
      try {
        const ta = document.createElement('textarea')
        ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0'
        document.body.appendChild(ta); ta.select()
        const ok = document.execCommand('copy'); ta.remove(); return ok
      } catch { return false }
    }
    /** 行内 Markdown 子集：**粗体**、[文字](https 链接)、![图](https 图)。不安全的一律降级成纯文字。 */
    const wsInline = (line, keyPrefix) => {
      const out = []
      const re = /(\*\*[^*]+\*\*|!\[[^\]]*\]\([^)]+\)|\[[^\]]+\]\([^)]+\))/g
      let last = 0, m, i = 0
      while ((m = re.exec(line))) {
        if (m.index > last) out.push(line.slice(last, m.index))
        const tok = m[0]
        if (tok.startsWith('**')) out.push(h('strong', { key: keyPrefix + 'b' + i }, tok.slice(2, -2)))
        else if (tok.startsWith('![')) {
          const mm = tok.match(/^!\[([^\]]*)\]\(([^)]+)\)$/)
          const url = wsSafeImg(mm && mm[2])
          if (url) out.push(h('img', { key: keyPrefix + 'i' + i, 'dp-ws-md-img': '', src: url, alt: (mm && mm[1]) || '', loading: 'lazy' }))
          else out.push((mm && mm[1]) || '')
        } else {
          const mm = tok.match(/^\[([^\]]+)\]\(([^)]+)\)$/)
          const url = wsSafeLink(mm && mm[2])
          if (url) out.push(h('a', { key: keyPrefix + 'a' + i, href: url, target: '_blank', rel: 'noreferrer noopener' }, mm[1]))
          else out.push((mm && mm[1]) || tok)
        }
        last = m.index + tok.length; i++
      }
      if (last < line.length) out.push(line.slice(last))
      return out
    }
    /** 长文渲染：标题 / 列表 / 引用 / 段落。不执行 HTML，不认脚本。 */
    const wsMd = (text) => {
      const src = String(text || '').replace(/\r\n?/g, '\n').trim()
      if (!src) return null
      const blocks = []
      const lines = src.split('\n')
      let list = []
      const flush = () => { if (list.length) { blocks.push(h('ul', { key: 'ul' + blocks.length, 'dp-ws-md-ul': '' }, list)); list = [] } }
      lines.forEach((raw, idx) => {
        const line = raw.replace(/\s+$/, '')
        if (!line.trim()) { flush(); return }
        const hm = line.match(/^\s{0,3}(#{1,3})\s+(.+)$/)
        if (hm) { flush(); blocks.push(h('div', { key: 'h' + idx, 'dp-ws-md-h': '' }, wsInline(hm[2], 'h' + idx))); return }
        const qm = line.match(/^\s*>\s?(.*)$/)
        if (qm) { flush(); blocks.push(h('blockquote', { key: 'q' + idx }, wsInline(qm[1], 'q' + idx))); return }
        const lm = line.match(/^\s*[-*]\s+(.+)$/)
        if (lm) { list.push(h('li', { key: 'li' + idx }, wsInline(lm[1], 'li' + idx))); return }
        flush()
        blocks.push(h('p', { key: 'p' + idx, 'dp-ws-md-p': '' }, wsInline(line, 'p' + idx)))
      })
      flush()
      return blocks
    }

    function WorkshopPanel({ onInstalled, onUse, skins }) {
      const PV = WS_PV || {}
      const [tab, setTab] = React.useState(PV.tab || 'home')
      const [items, setItems] = React.useState(Array.isArray(PV.items) ? PV.items : [])
      const [meta, setMeta] = React.useState(PV.meta || null)
      const [loading, setLoading] = React.useState(PV.loading !== undefined ? Boolean(PV.loading) : !WS_PV)
      const [refreshing, setRefreshing] = React.useState(false)
      const [error, setError] = React.useState(PV.error || '')
      const [q, setQ] = React.useState(PV.q || '')
      const [category, setCategory] = React.useState(PV.category || 'all')
      const [selTags, setSelTags] = React.useState(Array.isArray(PV.selTags) ? PV.selTags : [])
      const [sort, setSort] = React.useState(PV.sort || 'recommend')
      const [tagOpen, setTagOpen] = React.useState(Boolean(PV.tagOpen))
      const [shown, setShown] = React.useState(PV.shown || 12)
      const [heroIdx, setHeroIdx] = React.useState(PV.heroIdx || 0)
      const [detailId, setDetailId] = React.useState(PV.detailId || '')
      const [detailTab, setDetailTab] = React.useState(PV.detailTab || 'intro')
      const [shotIdx, setShotIdx] = React.useState(PV.shotIdx || 0)
      const [descOpen, setDescOpen] = React.useState(Boolean(PV.descOpen))
      const [lightbox, setLightbox] = React.useState(PV.lightbox || '')
      const [confirmId, setConfirmId] = React.useState(PV.confirmId || '')
      const [setCurrent, setSetCurrent] = React.useState(Boolean(PV.setCurrent))
      const [installing, setInstalling] = React.useState(PV.installing || '')
      const [installErr, setInstallErr] = React.useState(PV.installErr || '')
      const [toast, setToast] = React.useState(PV.toast || null)
      const [installed, setInstalled] = React.useState(Array.isArray(PV.installed) ? PV.installed : [])
      const [installedLoading, setInstalledLoading] = React.useState(false)
      const [installedErr, setInstalledErr] = React.useState('')
      const [checking, setChecking] = React.useState(false)
      const [busyId, setBusyId] = React.useState('')
      const [confirmUn, setConfirmUn] = React.useState('')
      const [favs, setFavs] = React.useState(PV.favs && typeof PV.favs === 'object' ? PV.favs : readWsFavs())
      const [submitOpen, setSubmitOpen] = React.useState(Boolean(PV.submitOpen))
      const [submitTab, setSubmitTab] = React.useState(PV.submitTab || 'form')
      const [submitSkinId, setSubmitSkinId] = React.useState(PV.submitSkinId || '')
      const [submitForm, setSubmitForm] = React.useState(PV.submitForm || { name: '', version: '1.0.0', author: '', shortDescription: '', description: '', category: 'other', tags: '', license: 'All-Rights-Reserved' })
      const [submitMsg, setSubmitMsg] = React.useState('')
      const [mySubs, setMySubs] = React.useState(readWsSubs())
      const [subDone, setSubDone] = React.useState(PV.subDone || null)

      const say = (text, kind) => setToast({ id: Date.now(), text, kind: kind || 'ok' })

      const loadList = async ({ force = false, silent = false } = {}) => {
        if (!silent) setLoading(true)
        try {
          const r = await jget('/pet/workshop/list' + (force ? '?force=1' : ''))
          if (!r || r.ok === false) throw new Error((r && r.error) || '列表没读到')
          setItems(Array.isArray(r.items) ? r.items : [])
          setMeta(r)
          setError('')
        } catch (e) {
          const msg = String((e && e.message) || e)
          if (silent) setMeta((m) => (m ? { ...m, stale: true, reason: msg } : m))
          else { setError(msg); setItems([]); setMeta(null) }
        } finally { if (!silent) setLoading(false) }
      }
      const loadInstalled = async ({ force = false, silent = false } = {}) => {
        if (!silent) setInstalledLoading(true)
        try {
          const r = await jget('/pet/workshop/installed' + (force ? '?force=1' : ''))
          if (!r || r.ok === false) throw new Error((r && r.error) || '已安装列表没读到')
          const list = Array.isArray(r.items) ? r.items : []
          setInstalled(list); setInstalledErr('')
          return list
        } catch (e) { setInstalledErr(String((e && e.message) || e)); return null }
        finally { if (!silent) setInstalledLoading(false) }
      }
      React.useEffect(() => { loadList(); loadInstalled() }, [])
      React.useEffect(() => { if (tab === 'installed') loadInstalled() }, [tab])
      React.useEffect(() => {
        if (!toast) return
        const t = setTimeout(() => setToast(null), 3600)
        return () => clearTimeout(t)
      }, [toast])
      React.useEffect(() => {
        const n = meta && Array.isArray(meta.featuredItems) ? meta.featuredItems.length : 0
        if (n < 2) return
        const t = setInterval(() => setHeroIdx((i) => (i + 1) % n), 5200)
        return () => clearInterval(t)
      }, [meta && meta.featuredItems ? meta.featuredItems.length : 0])
      React.useEffect(() => {
        const onKey = (e) => {
          if (e.key !== 'Escape') return
          if (lightbox) { setLightbox(''); return }
          if (submitOpen) { setSubmitOpen(false); return }
          if (confirmId && !installing) { setConfirmId(''); setInstallErr(''); return }
          if (detailId) { setDetailId(''); setLightbox(''); setDetailTab('intro'); setShotIdx(0) }
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
      }, [lightbox, submitOpen, confirmId, installing, detailId])

      /* ── 派生数据（直接算，不用 memo，省得 hooks 顺序出错） ── */
      const featured = (meta && Array.isArray(meta.featuredItems)) ? meta.featuredItems : []
      const featuredLen = featured.length
      const hero = featuredLen ? featured[heroIdx % featuredLen] : null
      const facets = (meta && meta.facets) || {}
      const catFacets = Array.isArray(facets.categories) ? facets.categories : []
      const tagFacets = Array.isArray(facets.tags) ? facets.tags : []
      const qTokens = String(q || '').trim().toLowerCase().split(/\s+/).filter(Boolean)
      const textHit = (it) => {
        if (!qTokens.length) return true
        const hay = [it.name, it.author, (it.tags || []).join(' '), it.shortDescription, WS_CAT_LABEL[it.category] || ''].join(' ').toLowerCase()
        return qTokens.every((t) => hay.includes(t))
      }
      const view = items.filter((it) => {
        if (category !== 'all' && it.category !== category) return false
        if (selTags.length && !selTags.some((t) => (it.tags || []).includes(t))) return false
        return textHit(it)
      })
      if (sort === 'name') view.sort((a, b) => String(a.name).localeCompare(String(b.name), 'zh-CN'))
      else if (sort === 'recommend') view.sort((a, b) => (Number(b.featured) - Number(a.featured)) || String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')) || String(a.name).localeCompare(String(b.name), 'zh-CN'))
      else view.sort((a, b) => String(b.createdAt || b.updatedAt || '').localeCompare(String(a.createdAt || a.updatedAt || '')) || String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
      const hasFilter = Boolean(String(q || '').trim() || category !== 'all' || selTags.length)
      const showHero = !hasFilter && Boolean(hero) && !loading && !error
      const visible = view.slice(0, shown)
      const detail = detailId ? (items.find((x) => x.id === detailId) || null) : null
      const confirmItem = confirmId ? (items.find((x) => x.id === confirmId) || null) : null
      const shots = detail ? ((Array.isArray(detail.screenshots) && detail.screenshots.length) ? detail.screenshots : (detail.previewUrl ? [{ url: detail.previewUrl, caption: '' }] : [])) : []
      const shot = shots.length ? shots[Math.min(shotIdx, shots.length - 1)] : null
      const related = detail ? items.filter((it) => it.id !== detail.id && !it.blocked)
        .map((it) => ({ it, score: (it.category === detail.category ? 2 : 0) + (it.tags || []).filter((t) => (detail.tags || []).includes(t)).length }))
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score || String(b.it.updatedAt || '').localeCompare(String(a.it.updatedAt || '')))
        .slice(0, 3).map((x) => x.it) : []
      const favList = Object.values(favs).map((f) => {
        const live = items.find((x) => x.id === f.id)
        return live || { ...f, missing: Boolean(meta) && !loading }
      })
      const submitSkins = (skins && Array.isArray(skins.skins) ? skins.skins : []).filter((s) => s && !s.builtin)

      /* ── 动作 ── */
      const openDetail = (it) => {
        if (!it || it.missing) return
        setDetailId(it.id); setDetailTab('intro'); setShotIdx(0); setDescOpen(false)
      }
      const closeDetail = () => { setDetailId(''); setLightbox(''); setDetailTab('intro'); setShotIdx(0); setDescOpen(false) }
      const openConfirm = (it) => {
        if (!it) return
        setConfirmId(it.id); setInstallErr(''); setSetCurrent(false)
      }
      const closeConfirm = () => { if (installing) return; setConfirmId(''); setInstallErr('') }
      const refreshAfterChange = async () => {
        try { onInstalled && onInstalled() } catch { /* 刷新外部列表失败不影响结果 */ }
        await Promise.all([loadList({ silent: true }), loadInstalled({ silent: true })])
      }
      const doInstall = async (it, force, setCur) => {
        if (!it || installing) return
        setInstalling(it.id); setInstallErr('')
        try {
          const r = await jpost('/pet/workshop/install', { id: it.id, force: Boolean(force), setCurrent: Boolean(setCur) })
          if (!r || !r.ok) throw new Error((r && r.error) || '装不上，后端没给原因')
          if (setCur && onUse) {
            try { await onUse({ id: it.id, name: it.name }) } catch { /* 装好了但切换失败：下面刷新会显示实际状态 */ }
          }
          setConfirmId('')
          await refreshAfterChange()
          say('装好了：' + it.name + '（v' + it.version + '）' + (setCur ? '，已经换上' : '，在「我的形象」里能找到'))
        } catch (e) {
          setInstallErr(String((e && e.message) || e))
        } finally { setInstalling('') }
      }
      const doUse = async (it) => {
        if (!it || busyId || !onUse) return
        setBusyId(it.id)
        try {
          const ok = await onUse({ id: it.id, name: it.name })
          if (ok === false) throw new Error('没换成，看看「我的形象」里的提示')
          await refreshAfterChange()
          say('换好了：' + it.name)
        } catch (e) { say('没换成：' + String((e && e.message) || e), 'err') }
        finally { setBusyId('') }
      }
      const doRefresh = async () => {
        setRefreshing(true)
        try {
          const r = await jpost('/pet/workshop/refresh', {})
          if (!r || r.ok === false) say('没刷新成：' + String((r && (r.reason || r.error)) || '原因不明'), 'err')
          else say('刷新好了：共 ' + r.itemCount + ' 张' + (r.localCount ? '（含本机 ' + r.localCount + ' 张）' : ''))
          await Promise.all([loadList({ silent: true }), loadInstalled({ silent: true })])
        } catch (e) { say('刷新失败：' + String((e && e.message) || e), 'err') }
        finally { setRefreshing(false) }
      }
      const doUninstall = async (it) => {
        if (!it || busyId) return
        setBusyId(it.id)
        try {
          const r = await jpost('/pet/workshop/uninstall', { id: it.id })
          if (!r || !r.ok) throw new Error((r && r.error) || '卸载失败')
          setConfirmUn('')
          await refreshAfterChange()
          say('卸载了：' + it.name)
        } catch (e) { say('没卸成：' + String((e && e.message) || e), 'err') }
        finally { setBusyId('') }
      }
      const doCheckUpdates = async () => {
        if (checking) return
        setChecking(true)
        try {
          const list = await loadInstalled({ force: true })
          if (list) {
            const n = list.filter((x) => x.hasUpdate).length
            say(n ? ('检查完了：' + n + ' 个有新版本') : '检查完了：都是最新的')
          }
        } finally { setChecking(false) }
      }
      const toggleFav = (it) => {
        if (!it) return
        setFavs((prev) => {
          const next = { ...prev }
          if (next[it.id]) delete next[it.id]
          else next[it.id] = {
            id: it.id, name: it.name, author: it.author || '', version: it.version || '', previewUrl: it.previewUrl || '',
            shortDescription: it.shortDescription || '', category: it.category || 'other', tags: it.tags || [], bytes: it.bytes || 0, savedAt: Date.now(),
          }
          writeWsFavs(next)
          return next
        })
      }
      const removeFav = (id) => setFavs((prev) => { const next = { ...prev }; delete next[id]; writeWsFavs(next); return next })
      const shareItem = async (it) => {
        if (!it) return
        const text = [it.name + ' · ' + (it.shortDescription || '桌宠形象'), '作者：' + (it.author || '匿名') + ' · v' + (it.version || '1.0.0'), '来自桌宠创意工坊（dsh-deskpet-xiaoyu）'].join('\n')
        const ok = await wsCopyText(text)
        say(ok ? '分享文案已复制，去粘给朋友吧' : '复制没成功，手动截个图吧', ok ? 'ok' : 'err')
      }
      const openSubmit = () => {
        const first = submitSkins[0]
        setSubmitOpen(true); setSubmitTab('form'); setSubmitMsg(''); setSubDone(null)
        if (!submitSkinId) setSubmitSkinId(first ? first.id : '')
        setSubmitForm((f) => ({
          ...f,
          name: f.name || (first ? first.name || '' : ''),
          version: f.version || '1.0.0',
          author: f.author || (first ? first.author || '' : ''),
        }))
      }
      const pickSubmitSkin = (id) => {
        setSubmitSkinId(id)
        const s = submitSkins.find((x) => x.id === id)
        if (s) setSubmitForm((f) => ({ ...f, name: s.name || f.name, author: s.author || f.author }))
      }
      const doSubmit = async () => {
        const s = submitSkins.find((x) => x.id === submitSkinId)
        if (!s) { setSubmitMsg('先选一张本机形象'); return }
        const name = String(submitForm.name || '').trim()
        const version = String(submitForm.version || '').trim()
        if (!name) { setSubmitMsg('先给作品起个名字'); return }
        if (!/^\d+(\.\d+){0,3}$/.test(version)) { setSubmitMsg('版本号写成数字，比如 1.0.0'); return }
        setSubmitMsg('正在打包…')
        try {
          const qs = new URLSearchParams({ id: s.id, name, version, author: String(submitForm.author || '').trim() }).toString()
          const r = await fetch(API + '/pet/workshop/export?' + qs, { credentials: 'same-origin' })
          const ct = (r.headers.get('content-type') || '').toLowerCase()
          if (ct.indexOf('json') >= 0) { const j = await r.json().catch(() => ({})); throw new Error((j && j.error) || '打包失败') }
          const buf = await r.arrayBuffer()
          const a = document.createElement('a')
          a.href = URL.createObjectURL(new Blob([buf], { type: 'application/octet-stream' }))
          a.download = s.id + '-' + version + '.dshpet'
          document.body.appendChild(a); a.click(); a.remove()
          setTimeout(() => { try { URL.revokeObjectURL(a.href) } catch { } }, 4000)
          const rec = {
            key: Date.now(), skinId: s.id, name, version, author: String(submitForm.author || '').trim(),
            category: submitForm.category || 'other', tags: submitForm.tags || '', license: submitForm.license || 'All-Rights-Reserved',
            shortDescription: submitForm.shortDescription || '', description: submitForm.description || '',
            at: Date.now(), status: '等待上架', bytes: buf.byteLength,
          }
          const next = [rec, ...mySubs].slice(0, 50)
          setMySubs(next); writeWsSubs(next); setSubDone(rec); setSubmitTab('done'); setSubmitMsg('')
        } catch (e) { setSubmitMsg('没打成包：' + String((e && e.message) || e)) }
      }
      const subText = (rec) => {
        if (!rec) return ''
        return [
          '【创意工坊投稿】' + rec.name + ' v' + rec.version,
          '作者：' + (rec.author || '（未填）'),
          '分类：' + (WS_CAT_LABEL[rec.category] || '其他'),
          '标签：' + (rec.tags || '（无）'),
          '许可：' + (rec.license || 'All-Rights-Reserved'),
          '一句话：' + (rec.shortDescription || '（未填）'),
          '',
          '介绍：',
          rec.description || '（未填）',
          '',
          '附件：把刚才下载的 .dshpet 包拖进这里；有展示图也一起贴上。',
        ].join('\n')
      }
      const copySub = async (rec) => {
        const ok = await wsCopyText(subText(rec))
        say(ok ? '投稿文案已复制' : '复制没成功，手动复制下面的文字吧', ok ? 'ok' : 'err')
      }
      const openIssue = (rec) => {
        if (!rec) return
        const url = WS_ISSUE_URL + '&title=' + encodeURIComponent('[工坊投稿] ' + rec.name + ' v' + rec.version)
        try { window.open(url, '_blank', 'noreferrer') } catch { say('打不开浏览器，手动去 GitHub 新建 Issue 选「创意工坊投稿」', 'err') }
      }

      /* ── 小部件 ── */
      const stateOf = (it) => (it && it.installState) || 'install'
      const actionBtn = (it, size) => {
        const st = stateOf(it)
        const sz = size || 'sm'
        if (st === 'blocked') return h('button', { 'dp-btn': '', 'data-size': sz, disabled: true }, '已下架')
        if (st === 'tooNew') return h('button', { 'dp-btn': '', 'data-size': sz, disabled: true }, '要更新插件')
        if (installing === it.id) return h('button', { 'dp-btn': '', 'data-size': sz, variant: 'primary', disabled: true }, '安装中…')
        if (st === 'update') return h('button', { 'dp-btn': '', 'data-size': sz, variant: 'primary', onClick: (e) => { e && e.stopPropagation && e.stopPropagation(); openConfirm(it) } }, '更新')
        if (st === 'installed') {
          if (it.isCurrent) return h('button', { 'dp-btn': '', 'data-size': sz, disabled: true, icon: I.check() }, '正在使用')
          return h('button', { 'dp-btn': '', 'data-size': sz, disabled: busyId === it.id, onClick: (e) => { e && e.stopPropagation && e.stopPropagation(); doUse(it) } }, busyId === it.id ? '换装中…' : '换上')
        }
        return h('button', { 'dp-btn': '', 'data-size': sz, variant: 'primary', onClick: (e) => { e && e.stopPropagation && e.stopPropagation(); openConfirm(it) } }, '安装')
      }
      const badges = (it, extra) => h('div', { 'dp-ws-badges': '', style: extra ? { position: 'static', maxWidth: 'none' } : undefined },
        it.featured ? h('span', { 'dp-ws-badge': '', 'data-kind': 'featured' }, '精选') : null,
        it.local ? h('span', { 'dp-ws-badge': '', 'data-kind': 'local' }, '本机') : null,
        stateOf(it) === 'update' ? h('span', { 'dp-ws-badge': '', 'data-kind': 'update' }, '可更新') : null,
        (stateOf(it) === 'installed' && it.isCurrent) ? h('span', { 'dp-ws-badge': '', 'data-kind': 'inuse' }, '使用中') : null,
        it.blocked ? h('span', { 'dp-ws-badge': '', 'data-kind': 'off' }, '已下架') : null)
      const coverImg = (it, cls, alt) => {
        const src = wsSafeImg(it.previewUrl)
        if (!src) return h('div', { 'dp-ws-cover-empty': '' }, '暂无封面')
        return h('img', {
          [cls]: '', src, alt: alt || it.name || '形象预览', loading: 'lazy',
          onError: (e) => { try { e.currentTarget.style.display = 'none' } catch { } },
        })
      }
      const cardNode = (it) => {
        const fav = Boolean(favs[it.id])
        const cat = WS_CAT_LABEL[it.category] || '其他'
        if (it.missing) {
          return h('div', { key: it.id, 'dp-ws-card': '', 'dp-ws-card-missing': '' },
            h('div', { 'dp-ws-cover': '', 'data-cat': 'other' },
              coverImg(it, 'dp-ws-cover-img'),
              h('div', { 'dp-ws-badges': '' }, h('span', { 'dp-ws-badge': '', 'data-kind': 'off' }, '已下架'))),
            h('div', { 'dp-ws-body': '' },
              h('div', { 'dp-ws-name': '' }, it.name || it.id),
              h('div', { 'dp-ws-desc': '' }, '这张已经不在工坊里了，收藏还留着。'),
              h('div', { 'dp-ws-foot': '' },
                h('span', { 'dp-ws-footmeta': '' }, '已下架'),
                h('button', { 'dp-btn': '', 'data-size': 'sm', onClick: (e) => { e.stopPropagation(); removeFav(it.id) } }, '移除'))))
        }
        return h('div', {
          key: it.id, 'dp-ws-card': '', role: 'button', tabIndex: 0,
          onClick: () => openDetail(it),
          onKeyDown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDetail(it) } },
        },
          h('div', { 'dp-ws-cover': '', 'data-cat': it.category || 'other' },
            coverImg(it, 'dp-ws-cover-img'),
            badges(it),
            h('button', {
              'dp-ws-fav': '', type: 'button', 'data-on': fav ? '' : undefined,
              'aria-label': fav ? '取消收藏' : '收藏', title: fav ? '取消收藏' : '收藏',
              onClick: (e) => { e.stopPropagation(); toggleFav(it) },
            }, I.heart())),
          h('div', { 'dp-ws-body': '' },
            h('div', { 'dp-ws-name': '' }, it.name || it.id),
            h('div', { 'dp-ws-desc': '' }, it.shortDescription || '作者还没写简介'),
            h('div', { 'dp-ws-by': '' },
              h('span', { 'dp-ws-avatar': '' }, String(it.author || '工').slice(0, 1)),
              h('span', { 'dp-ws-author': '' }, it.author || '匿名作者'),
              h('span', { 'dp-ws-dot': '' }, '·'),
              h('span', { 'dp-ws-cat': '' }, cat)),
            (it.tags && it.tags.length) ? h('div', { 'dp-ws-tags': '' }, it.tags.slice(0, 3).map((t) => h('span', { key: t, 'dp-ws-tag': '' }, t))) : null,
            h('div', { 'dp-ws-foot': '' },
              h('div', { 'dp-ws-footmeta': '' }, 'v' + String(it.version || '') + (it.bytes ? ' · ' + wsFmtBytes(it.bytes) : '')),
              actionBtn(it, 'sm'))))
      }
      const skeleton = () => h('div', { 'dp-ws-grid': '' }, [0, 1, 2, 3, 4, 5].map((i) => h('div', { key: 'sk' + i, 'dp-ws-skel': '' },
        h('div', { 'dp-ws-skel-cover': '' }),
        h('div', { 'dp-ws-skel-body': '' },
          h('div', { 'dp-ws-skel-line': '', style: { width: '58%' } }),
          h('div', { 'dp-ws-skel-line': '', style: { width: '92%' } }),
          h('div', { 'dp-ws-skel-line': '', style: { width: '74%' } }),
          h('div', { 'dp-ws-skel-line': '', style: { width: '46%', height: '20px', marginTop: '4px' } })))))
      const emptyBox = (icon, title, sub, action) => h('div', { 'dp-ws-empty': '' },
        h('div', { 'dp-ws-empty-icon': '' }, icon),
        h('div', { 'dp-ws-empty-title': '' }, title),
        h('div', { 'dp-ws-empty-sub': '' }, sub),
        action || null)
      const errorBox = (title, detail, retry) => h('div', { 'dp-ws-empty': '' },
        h('div', { 'dp-ws-empty-icon': '' }, I.x()),
        h('div', { 'dp-ws-empty-title': '' }, title),
        h('div', { 'dp-ws-empty-sub': '' }, detail || '再试一次；一直不行就告诉小鱼。'),
        h('button', { 'dp-btn': '', variant: 'primary', icon: I.refresh(), onClick: retry }, '重试'))
      const clearFilters = () => { setQ(''); setCategory('all'); setSelTags([]); setShown(12) }

      /* ── 精选横幅 ── */
      const heroNode = (!showHero || !hero) ? null : h('div', { 'dp-ws-hero': '', 'data-cat': hero.category || 'other' },
        featuredLen > 1 ? h('button', { 'dp-ws-hero-arrow': '', 'data-dir': 'prev', type: 'button', 'aria-label': '上一张精选', onClick: () => setHeroIdx((i) => (i - 1 + featuredLen) % featuredLen) }, '‹') : null,
        featuredLen > 1 ? h('button', { 'dp-ws-hero-arrow': '', 'data-dir': 'next', type: 'button', 'aria-label': '下一张精选', onClick: () => setHeroIdx((i) => (i + 1) % featuredLen) }, '›') : null,
        h('div', { 'dp-ws-hero-stage': '' },
          hero.previewUrl ? h('img', { src: wsSafeImg(hero.previewUrl), alt: hero.name, onError: (e) => { try { e.currentTarget.style.display = 'none' } catch { } } }) : h('span', { 'dp-ws-cover-empty': '' }, '暂无封面')),
        h('div', { 'dp-ws-hero-main': '' },
          h('div', { 'dp-ws-hero-kicker': '' }, I.spark(), '本周精选'),
          h('div', { 'dp-ws-hero-name': '' }, hero.name),
          h('div', { 'dp-ws-hero-desc': '' }, hero.shortDescription || '作者还没写简介'),
          h('div', { 'dp-ws-hero-meta': '' }, [WS_CAT_LABEL[hero.category] || '其他', '作者 ' + (hero.author || '匿名'), 'v' + (hero.version || '1.0.0'), hero.bytes ? wsFmtBytes(hero.bytes) : ''].filter(Boolean).join(' · ')),
          h('div', { 'dp-ws-hero-actions': '' },
            h('button', { 'dp-ws-hero-ghost': '', type: 'button', onClick: () => openDetail(hero) }, '查看详情'),
            actionBtn(hero, 'sm'))),
        featuredLen > 1 ? h('div', { 'dp-ws-hero-dots': '' }, featured.map((f, i) => h('button', {
          key: f.id, type: 'button', 'dp-ws-hero-dot': '', 'data-on': (heroIdx % featuredLen) === i ? '' : undefined,
          'aria-label': '第 ' + (i + 1) + ' 张精选', onClick: () => setHeroIdx(i),
        }))) : null)

      /* ── 发现页 ── */
      const homePane = h('div', { 'dp-ws-pane': '' },
        heroNode,
        h('div', { 'dp-ws-cats': '', role: 'tablist', 'aria-label': '分类' },
          WS_CATS.map((c) => {
            const n = c.id === 'all' ? items.length : (catFacets.find((x) => x.id === c.id) || {}).count || 0
            if (c.id !== 'all' && !n) return null
            return h('button', {
              key: c.id, type: 'button', 'dp-ws-cat': '', role: 'tab', 'aria-selected': category === c.id ? 'true' : 'false',
              'data-on': category === c.id ? '' : undefined,
              onClick: () => { setCategory(c.id); setShown(12) },
            }, c.label, n ? h('span', { 'dp-ws-cat-n': '' }, String(n)) : null)
          })),
        h('div', { 'dp-ws-toolbar': '' },
          h('div', { 'dp-ws-search': '' },
            h('span', { 'dp-ws-search-ico': '' }, I.search()),
            h('input', {
              'dp-input': '', value: q, placeholder: '搜形象、作者、标签…', 'aria-label': '搜索形象',
              onChange: (e) => { setQ(e.target.value); setShown(12) },
            }),
            q ? h('button', { 'dp-ws-search-clear': '', type: 'button', 'aria-label': '清空搜索', title: '清空搜索', onClick: () => { setQ(''); setShown(12) } }, I.x()) : null),
          h('div', { 'dp-ws-tagwrap': '' },
            h('button', {
              type: 'button', 'dp-ws-tagbtn': '', 'data-on': (selTags.length || tagOpen) ? '' : undefined,
              'aria-expanded': tagOpen ? 'true' : 'false',
              onClick: () => setTagOpen((v) => !v),
            }, '标签', selTags.length ? h('span', { 'dp-ws-tagbtn-n': '' }, String(selTags.length)) : null, I.chevron()),
            tagOpen ? h('div', { 'dp-ws-pop': '' },
              h('div', { 'dp-ws-pop-title': '' }, h('span', {}, '标签（可多选，命中任一）'), selTags.length ? h('button', { 'dp-ws-linkbtn': '', type: 'button', onClick: () => setSelTags([]) }, '清空') : null),
              h('div', { 'dp-ws-pop-list': '' }, (tagFacets.length ? tagFacets : []).map((t) => h('button', {
                key: t.tag, type: 'button', 'dp-ws-pop-item': '', 'data-on': selTags.includes(t.tag) ? '' : undefined,
                onClick: () => setSelTags((prev) => prev.includes(t.tag) ? prev.filter((x) => x !== t.tag) : [...prev, t.tag]),
              }, t.tag, h('span', { style: { opacity: .55, fontSize: '10px' } }, String(t.count)))),
                tagFacets.length ? null : h('div', { 'dp-ws-muted': '' }, '还没有标签')),
              h('div', { 'dp-ws-pop-foot': '' }, h('span', { 'dp-ws-muted': '' }, '选好后点外面收起'), h('button', { 'dp-ws-linkbtn': '', type: 'button', onClick: () => setTagOpen(false) }, '好了'))) : null),
          h('select', {
            'dp-input': '', value: sort, 'aria-label': '排序', style: { width: '118px', flex: '0 0 auto', height: '34px' },
            onChange: (e) => setSort(e.target.value),
          }, [
            h('option', { key: 'recommend', value: 'recommend' }, '推荐'),
            h('option', { key: 'newest', value: 'newest' }, '最新'),
            h('option', { key: 'name', value: 'name' }, '按名字'),
          ])),
        h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' } },
          h('div', { 'dp-ws-count': '' }, error ? '' : (loading ? '正在读工坊…' : (hasFilter ? '找到 ' + view.length + ' 个形象' : ('共 ' + items.length + ' 个形象' + (meta && meta.localCount ? '（含本机 ' + meta.localCount + ' 张）' : ''))))),
          hasFilter ? h('button', { 'dp-ws-linkbtn': '', type: 'button', onClick: clearFilters }, '清空筛选') : null),
        meta && meta.stale ? h('div', { 'dp-ws-banner': '' },
          h('span', {}, '工坊连不上，下面是' + (meta.source === 'bundled' ? '本机内容 / 内置清单' : (Number(meta.staleMinutes) || 0) + ' 分钟前的缓存') + (meta.reason ? '（' + meta.reason + '）' : '') + '。'),
          h('button', { 'dp-ws-linkbtn': '', type: 'button', disabled: refreshing, onClick: doRefresh }, refreshing ? '刷新中…' : '再试一次')) : null,
        meta && !meta.stale && meta.source === 'cache' ? h('div', { 'dp-ws-banner': '' },
          h('span', {}, '显示的是缓存（' + (Number(meta.fetchedAt) ? wsFmtDate(new Date(meta.fetchedAt).toISOString()) : '刚刚') + ' 拉的）。'),
          h('button', { 'dp-ws-linkbtn': '', type: 'button', disabled: refreshing, onClick: doRefresh }, refreshing ? '刷新中…' : '刷新')) : null,
        error
          ? errorBox('工坊没打开', error, () => loadList({ force: true }))
          : (loading
            ? skeleton()
            : (view.length
              ? h('div', {},
                h('div', { 'dp-ws-grid': '' }, visible.map((it) => cardNode(it))),
                view.length > shown ? h('div', { style: { display: 'flex', justifyContent: 'center', marginTop: '10px' } },
                  h('button', { 'dp-btn': '', onClick: () => setShown((n) => n + 12) }, '显示更多（还有 ' + (view.length - shown) + ' 个）')) : null)
              : (hasFilter
                ? emptyBox(I.search(), '没有找到匹配的形象', '换个关键词，或者清掉分类和标签再试试。', h('button', { 'dp-btn': '', variant: 'primary', onClick: clearFilters }, '清空筛选'))
                : emptyBox(I.spark(), '工坊里还没有形象', '第一张形象正等着作者投稿；本机导入的形象可以在「我的形象」里导出投稿。', h('button', { 'dp-btn': '', variant: 'primary', onClick: openSubmit }, '投稿我的形象'))))))

      /* ── 已安装页 ── */
      const installedPane = h('div', { 'dp-ws-pane': '' },
        h('div', { 'dp-ws-insthead': '' },
          h('div', { 'dp-ws-count': '' }, installedLoading ? '正在读已安装…' : ('已安装 ' + installed.length + ' 个（从工坊装的）')),
          h('button', { 'dp-btn': '', 'data-size': 'sm', icon: I.refresh(), disabled: checking || installedLoading, onClick: doCheckUpdates }, checking ? '检查中…' : '检查更新')),
        installedErr
          ? errorBox('已安装列表没读到', installedErr, () => loadInstalled({ force: true }))
          : (installedLoading && !installed.length
            ? h('div', { 'dp-ws-instlist': '' }, [0, 1].map((i) => h('div', { key: 'is' + i, 'dp-ws-inst': '' },
              h('div', { 'dp-ws-skel-line': '', style: { width: '52px', height: '52px', borderRadius: '10px', flex: 'none' } }),
              h('div', { 'dp-ws-inst-main': '' }, h('div', { 'dp-ws-skel-line': '', style: { width: '36%' } }), h('div', { 'dp-ws-skel-line': '', style: { width: '58%', marginTop: '6px' } })))))
            : (!installed.length
              ? emptyBox(I.spark(), '还没装过工坊形象', '去「发现」里挑一张喜欢的，点「安装」就会出现在这里；装好的也能随时更新、卸载。', h('button', { 'dp-btn': '', variant: 'primary', onClick: () => setTab('home') }, '去发现看看'))
              : h('div', { 'dp-ws-instlist': '' }, installed.map((it) => h('div', { key: it.id, 'dp-ws-inst': '' },
                it.previewUrl ? h('img', { 'dp-ws-inst-img': '', src: wsSafeImg(it.previewUrl), alt: it.name, onError: (e) => { try { e.currentTarget.style.visibility = 'hidden' } catch { } } }) : h('div', { 'dp-ws-inst-img': '' }),
                h('div', { 'dp-ws-inst-main': '' },
                  h('div', { 'dp-ws-inst-name-row': '' },
                    h('span', { 'dp-ws-inst-name': '' }, it.name),
                    it.isCurrent ? h('span', { 'dp-ws-badge': '', 'data-kind': 'inuse' }, '使用中') : null,
                    it.hasUpdate ? h('span', { 'dp-ws-badge': '', 'data-kind': 'update' }, '有新版本 v' + it.latestVersion) : null,
                    it.blocked ? h('span', { 'dp-ws-badge': '', 'data-kind': 'off' }, '已下架') : null,
                    !it.inIndex && !it.blocked ? h('span', { 'dp-ws-badge': '', 'data-kind': 'off' }, '不在工坊里') : null),
                  h('div', { 'dp-ws-inst-sub': '' }, ['v' + it.version, it.author ? '作者 ' + it.author : '', it.installedAt ? wsFmtDate(new Date(it.installedAt).toISOString()) + ' 装' : '', it.origin === 'local' ? '本机演示' : ''].filter(Boolean).join(' · '))),
                h('div', { 'dp-ws-inst-actions': '' },
                  it.isCurrent ? null : h('button', { 'dp-btn': '', 'data-size': 'sm', disabled: busyId === it.id, onClick: () => doUse(it) }, busyId === it.id ? '换装中…' : '换上'),
                  it.hasUpdate && it.latest ? h('button', { 'dp-btn': '', 'data-size': 'sm', variant: 'primary', onClick: () => openConfirm(it.latest) }, '更新') : null,
                  confirmUn === it.id
                    ? h('span', { 'dp-ws-unconfirm': '' },
                      h('button', { 'dp-btn': '', 'data-size': 'sm', variant: 'primary', disabled: busyId === it.id, onClick: () => doUninstall(it) }, busyId === it.id ? '卸载中…' : '确认卸载'),
                      h('button', { 'dp-btn': '', 'data-size': 'sm', disabled: busyId === it.id, onClick: () => setConfirmUn('') }, '取消'))
                    : h('button', { 'dp-btn': '', 'data-size': 'sm', disabled: busyId === it.id, onClick: () => setConfirmUn(it.id) }, '卸载'))))))))

      /* ── 收藏页 ── */
      const favPane = h('div', { 'dp-ws-pane': '' },
        h('div', { 'dp-ws-insthead': '' },
          h('div', { 'dp-ws-count': '' }, '收藏 ' + favList.length + ' 个（存在本机，不联网）'),
          h('button', { 'dp-btn': '', 'data-size': 'sm', onClick: () => setTab('home') }, '去发现')),
        loading && !meta
          ? skeleton()
          : (favList.length
            ? h('div', { 'dp-ws-grid': '' }, favList.map((it) => cardNode(it)))
            : emptyBox(I.heart(), '还没收藏形象', '看到喜欢的点一下卡片右上角的心，就会出现在这里；下次换形象不用再找。', h('button', { 'dp-btn': '', variant: 'primary', onClick: () => setTab('home') }, '去发现看看'))))

      /* ── 详情抽屉 ── */
      const detailNode = !detail ? null : h('div', { 'dp-ws-mask': '', onClick: (e) => { if (e.target === e.currentTarget) closeDetail() } },
        h('div', { 'dp-ws-drawer': '', role: 'dialog', 'aria-modal': 'true', 'aria-label': detail.name },
          h('div', { 'dp-ws-drawer-head': '' },
            h('button', { 'dp-btn': '', 'data-size': 'sm', onClick: closeDetail }, '← 返回工坊'),
            h('button', { 'dp-btn': '', 'data-size': 'sm', icon: I.x(), title: '关闭', 'aria-label': '关闭', onClick: closeDetail })),
          h('div', { 'dp-ws-detail': '' },
            h('div', { 'dp-ws-detail-top': '' },
              h('div', { 'dp-ws-detail-media': '' },
                h('div', { 'dp-ws-stage': '', 'data-cat': detail.category || 'other', onClick: () => { if (shot && wsSafeImg(shot.url)) setLightbox(wsSafeImg(shot.url)) } },
                  shot && wsSafeImg(shot.url)
                    ? h('img', { 'dp-ws-stage-img': '', src: wsSafeImg(shot.url), alt: shot.caption || detail.name, onError: (e) => { try { e.currentTarget.style.display = 'none' } catch { } } })
                    : h('div', { 'dp-ws-cover-empty': '' }, '暂无封面'),
                  shots.length > 1 ? h('button', { 'dp-ws-nav': '', 'data-dir': 'prev', type: 'button', 'aria-label': '上一张', onClick: (e) => { e.stopPropagation(); setShotIdx((i) => (i - 1 + shots.length) % shots.length) } }, '‹') : null,
                  shots.length > 1 ? h('button', { 'dp-ws-nav': '', 'data-dir': 'next', type: 'button', 'aria-label': '下一张', onClick: (e) => { e.stopPropagation(); setShotIdx((i) => (i + 1) % shots.length) } }, '›') : null),
                shots.length > 1 ? h('div', { 'dp-ws-thumbs': '' }, shots.map((s, i) => h('button', {
                  key: 'th' + i, type: 'button', 'dp-ws-thumb': '', 'data-on': i === Math.min(shotIdx, shots.length - 1) ? '' : undefined,
                  'aria-label': s.caption || ('第 ' + (i + 1) + ' 张'), onClick: () => setShotIdx(i),
                }, h('img', { src: wsSafeImg(s.url), alt: s.caption || '' })))) : null,
                shots.length > 1 && shot && shot.caption ? h('div', { 'dp-ws-shotcap': '' }, shot.caption) : null),
              h('div', { 'dp-ws-detail-info': '' },
                badges(detail, true),
                h('div', { 'dp-ws-detail-name': '' }, detail.name),
                h('div', { 'dp-ws-detail-short': '' }, detail.shortDescription || '作者还没写简介'),
                h('div', { 'dp-ws-detail-by': '' },
                  h('span', { 'dp-ws-avatar': '' }, String(detail.author || '工').slice(0, 1)),
                  h('span', {}, detail.author || '匿名作者'),
                  detail.authorUrl && wsSafeLink(detail.authorUrl) ? h('a', { href: wsSafeLink(detail.authorUrl), target: '_blank', rel: 'noreferrer noopener' }, '主页') : null,
                  h('span', { 'dp-ws-dot': '' }, '·'),
                  h('span', {}, 'v' + (detail.version || '1.0.0')),
                  detail.updatedAt ? h('span', { 'dp-ws-dot': '' }, '·') : null,
                  detail.updatedAt ? h('span', {}, wsFmtDate(detail.updatedAt) + ' 更新') : null),
                h('div', { 'dp-ws-metarows': '' },
                  h('div', { 'dp-ws-metarow': '' }, h('span', { 'dp-ws-metak': '' }, '分类'), h('span', { 'dp-ws-metav': '' }, WS_CAT_LABEL[detail.category] || '其他')),
                  h('div', { 'dp-ws-metarow': '' }, h('span', { 'dp-ws-metak': '' }, '大小'), h('span', { 'dp-ws-metav': '' }, wsFmtBytes(detail.bytes) || '—')),
                  h('div', { 'dp-ws-metarow': '' }, h('span', { 'dp-ws-metak': '' }, '画布'), h('span', { 'dp-ws-metav': '' }, detail.canvas ? String(detail.canvas) : '—')),
                  h('div', { 'dp-ws-metarow': '' }, h('span', { 'dp-ws-metak': '' }, '许可'), h('span', { 'dp-ws-metav': '' }, detail.license || 'All-Rights-Reserved'))),
                detail.minPluginVersion
                  ? h('div', { 'dp-ws-compat': '', 'data-bad': stateOf(detail) === 'tooNew' ? '' : undefined },
                    stateOf(detail) === 'tooNew'
                      ? '需要桌宠插件 ≥ ' + detail.minPluginVersion + ' —— 当前版本不够，先更新插件再装。'
                      : '需要桌宠插件 ≥ ' + detail.minPluginVersion + '（当前版本够）')
                  : null,
                (detail.tags && detail.tags.length)
                  ? h('div', { 'dp-ws-tags': '' }, detail.tags.map((t) => h('span', { key: t, 'dp-ws-tag': '' }, '#' + t)))
                  : null,
                h('div', { 'dp-ws-detail-actions': '' },
                  actionBtn(detail, 'md'),
                  h('button', {
                    'dp-btn': '', 'data-size': 'md', 'dp-ws-favbtn': '', 'data-on': favs[detail.id] ? '' : undefined,
                    onClick: () => toggleFav(detail),
                  }, I.heart(), favs[detail.id] ? '已收藏' : '收藏'),
                  h('button', { 'dp-btn': '', 'data-size': 'md', icon: I.copy(), onClick: () => shareItem(detail) }, '分享')),
                (stateOf(detail) === 'installed' || stateOf(detail) === 'update')
                  ? h('div', { 'dp-ws-detail-links': '' },
                    h('button', { 'dp-ws-linkbtn': '', type: 'button', onClick: () => openConfirm(detail) }, stateOf(detail) === 'update' ? '重新安装当前版本' : '重新安装'),
                    confirmUn === detail.id
                      ? h('span', { 'dp-ws-unconfirm': '' },
                        h('button', { 'dp-btn': '', 'data-size': 'sm', variant: 'primary', disabled: busyId === detail.id, onClick: () => doUninstall(detail) }, busyId === detail.id ? '卸载中…' : '确认卸载'),
                        h('button', { 'dp-btn': '', 'data-size': 'sm', disabled: busyId === detail.id, onClick: () => setConfirmUn('') }, '取消'))
                      : h('button', { 'dp-ws-linkbtn': '', type: 'button', onClick: () => setConfirmUn(detail.id) }, '卸载'))
                  : null,
                h('div', { 'dp-ws-detail-hint': '' }, detail.local ? '本机演示内容：只在这台电脑显示，不上传。' : '来自工坊的第三方形象；安装前会再确认一次。'))),
            h('div', { 'dp-ws-dtabs': '', role: 'tablist', 'aria-label': '详情页签' },
              [['intro', '介绍'], ['versions', '更新记录'], ['more', '更多信息']].map(([k, l]) => h('button', {
                key: k, type: 'button', 'dp-ws-dtab': '', role: 'tab', 'aria-selected': detailTab === k ? 'true' : 'false',
                'data-on': detailTab === k ? '' : undefined, onClick: () => setDetailTab(k),
              }, l))),
            detailTab === 'intro'
              ? h('div', {},
                h('div', { 'dp-ws-md-wrap': '', 'data-open': descOpen ? '' : undefined },
                  detail.description ? wsMd(detail.description) : h('div', { 'dp-ws-muted': '' }, '作者还没写详细介绍。')),
                String(detail.description || '').length > 180
                  ? h('button', { 'dp-ws-linkbtn': '', type: 'button', onClick: () => setDescOpen((v) => !v) }, descOpen ? '收起' : '展开全文')
                  : null)
              : null,
            detailTab === 'versions'
              ? h('div', { 'dp-ws-versions': '' },
                (detail.versions && detail.versions.length)
                  ? detail.versions.map((v, i) => h('div', { key: 'v' + i + v.version, 'dp-ws-ver': '' },
                    h('div', { 'dp-ws-ver-head': '' },
                      h('span', { 'dp-ws-ver-num': '' }, 'v' + v.version),
                      v.date ? h('span', { 'dp-ws-ver-date': '' }, wsFmtDate(v.date)) : null,
                      (stateOf(detail) === 'installed' && detail.installedVersion === v.version) ? h('span', { 'dp-ws-badge': '', 'data-kind': 'inuse', style: { background: 'rgba(64,190,130,.9)', color: '#04231a' } }, '已装这个') : null),
                    v.changelog ? h('div', { 'dp-ws-ver-body': '' }, wsMd(v.changelog)) : h('div', { 'dp-ws-muted': '' }, '这个版本没有写更新说明。')))
                  : h('div', { 'dp-ws-muted': '' }, '还没有版本记录。'))
              : null,
            detailTab === 'more'
              ? h('div', { 'dp-ws-kv': '' },
                h('div', { 'dp-ws-kvrow': '' }, h('span', { 'dp-ws-kvk': '' }, '作者'), h('span', { 'dp-ws-kvv': '' }, detail.author || '匿名作者')),
                h('div', { 'dp-ws-kvrow': '' }, h('span', { 'dp-ws-kvk': '' }, '来源'), h('span', { 'dp-ws-kvv': '' }, detail.local ? '本机演示内容（不上传）' : '工坊索引（第三方）')),
                h('div', { 'dp-ws-kvrow': '' }, h('span', { 'dp-ws-kvk': '' }, '上架'), h('span', { 'dp-ws-kvv': '' }, detail.createdAt ? String(detail.createdAt).replace('T', ' ').slice(0, 16) : '—')),
                h('div', { 'dp-ws-kvrow': '' }, h('span', { 'dp-ws-kvk': '' }, '更新'), h('span', { 'dp-ws-kvv': '' }, detail.updatedAt ? String(detail.updatedAt).replace('T', ' ').slice(0, 16) : '—')),
                h('div', { 'dp-ws-kvrow': '' }, h('span', { 'dp-ws-kvk': '' }, '校验码'), h('span', { 'dp-ws-kvv': '' }, detail.sha256 ? (String(detail.sha256).slice(0, 16) + '…' + String(detail.sha256).slice(-8)) : '—')),
                h('div', { 'dp-ws-kvrow': '' }, h('span', { 'dp-ws-kvk': '' }, '许可'), h('span', { 'dp-ws-kvv': '' }, detail.license || 'All-Rights-Reserved')),
                detail.versions && detail.versions.length ? h('div', { 'dp-ws-kvrow': '' }, h('span', { 'dp-ws-kvk': '' }, '版本数'), h('span', { 'dp-ws-kvv': '' }, detail.versions.length + ' 个版本')) : null)
              : null,
            related.length
              ? h('div', { 'dp-ws-related': '' },
                h('div', { 'dp-ws-related-title': '' }, '你可能也喜欢'),
                h('div', { 'dp-ws-related-row': '' }, related.map((it) => h('button', { key: it.id, type: 'button', 'dp-ws-rel': '', onClick: () => openDetail(it) },
                  it.previewUrl ? h('img', { 'dp-ws-rel-img': '', src: wsSafeImg(it.previewUrl), alt: it.name, onError: (e) => { try { e.currentTarget.style.visibility = 'hidden' } catch { } } }) : h('div', { 'dp-ws-rel-img': '' }),
                  h('span', { 'dp-ws-rel-main': '' },
                    h('span', { 'dp-ws-rel-name': '' }, it.name),
                    h('span', { 'dp-ws-rel-sub': '' }, (WS_CAT_LABEL[it.category] || '其他') + ' · ' + (it.author || '匿名')))))))
              : null)))

      /* ── 安装确认框 ── */
      const confirmNode = !confirmItem ? null : h('div', {
        'dp-ws-confirm-mask': '', onClick: (e) => { if (e.target === e.currentTarget) closeConfirm() },
      },
        h('div', { 'dp-ws-confirm': '', role: 'dialog', 'aria-modal': 'true', 'aria-label': '安装确认' },
          h('div', { 'dp-ws-confirm-title': '' }, installing ? '正在安装…' : (stateOf(confirmItem) === 'update' ? '更新这张形象？' : (stateOf(confirmItem) === 'installed' ? '重新安装这张形象？' : '安装这张形象？'))),
          h('div', { 'dp-ws-confirm-item': '' },
            confirmItem.previewUrl ? h('img', { 'dp-ws-confirm-img': '', src: wsSafeImg(confirmItem.previewUrl), alt: confirmItem.name, onError: (e) => { try { e.currentTarget.style.visibility = 'hidden' } catch { } } }) : h('div', { 'dp-ws-confirm-img': '' }),
            h('div', { style: { minWidth: 0 } },
              h('div', { 'dp-ws-confirm-name': '' }, confirmItem.name),
              h('div', { 'dp-ws-confirm-sub': '' }, 'v' + confirmItem.version + (confirmItem.author ? ' · 作者 ' + confirmItem.author : '') + (confirmItem.bytes ? ' · ' + wsFmtBytes(confirmItem.bytes) : '')))),
          h('div', { 'dp-ws-confirm-src': '' }, '来源：' + (confirmItem.local ? '本机演示内容' : '工坊（第三方）') + ' · 会装进「我的形象」'),
          h('div', { 'dp-ws-confirm-note': '' }, '第三方形象；安装不会改你的声音、人格和绑定设置。'),
          installing ? h('div', { 'dp-ws-progress': '' },
            h('div', { 'dp-ws-progress-bar': '' }),
            h('div', { 'dp-ws-progress-text': '' }, '正在下载并校验，包大的话稍等几秒…')) : null,
          installErr ? h('div', { 'dp-ws-errbox': '' },
            h('div', {}, '没装上：' + installErr),
            h('div', { 'dp-ws-errhint': '' }, '可以点下面「重试」；一直不行就先别装，告诉小鱼。')) : null,
          (!installing && !installErr) ? h('label', { 'dp-ws-check': '' },
            h('input', { type: 'checkbox', checked: setCurrent, onChange: (e) => setSetCurrent(e.target.checked) }),
            '装完立即换上（默认不换，桌上的鱼不变）') : null,
          h('div', { 'dp-ws-confirm-actions': '' },
            h('button', { 'dp-btn': '', disabled: Boolean(installing), onClick: closeConfirm }, '取消'),
            installErr
              ? h('button', { 'dp-btn': '', variant: 'primary', onClick: () => doInstall(confirmItem, stateOf(confirmItem) !== 'install', setCurrent) }, '重试')
              : h('button', { 'dp-btn': '', variant: 'primary', disabled: Boolean(installing), onClick: () => doInstall(confirmItem, stateOf(confirmItem) !== 'install', setCurrent) },
                installing ? '安装中…' : (stateOf(confirmItem) === 'update' ? '更新' : (stateOf(confirmItem) === 'installed' ? '重新安装' : '安装'))))))

      /* ── 投稿弹窗 ── */
      const submitNode = !submitOpen ? null : h('div', { 'dp-ws-confirm-mask': '', onClick: (e) => { if (e.target === e.currentTarget) setSubmitOpen(false) } },
        h('div', { 'dp-ws-submit': '', role: 'dialog', 'aria-modal': 'true', 'aria-label': '投稿我的形象' },
          h('div', { 'dp-ws-submit-head': '' },
            h('div', { 'dp-ws-submit-title': '' }, '投稿我的形象'),
            h('button', { 'dp-btn': '', 'data-size': 'sm', icon: I.x(), title: '关闭', 'aria-label': '关闭', onClick: () => setSubmitOpen(false) })),
          h('div', { 'dp-ws-subtabs': '' },
            h('button', { type: 'button', 'dp-ws-subtab': '', 'data-on': submitTab !== 'subs' ? '' : undefined, onClick: () => setSubmitTab(submitTab === 'done' ? 'done' : 'form') }, submitTab === 'done' ? '投稿包已生成' : '填投稿信息'),
            h('button', { type: 'button', 'dp-ws-subtab': '', 'data-on': submitTab === 'subs' ? '' : undefined, onClick: () => setSubmitTab('subs') }, '我的投稿', mySubs.length ? h('span', { 'dp-ws-subtab-n': '' }, String(mySubs.length)) : null)),
          submitTab === 'subs'
            ? (mySubs.length
              ? h('div', { 'dp-ws-subs': '' }, mySubs.map((rec) => h('div', { key: rec.key, 'dp-ws-subrow': '' },
                h('span', { 'dp-ws-subrow-main': '' }, h('b', {}, rec.name + ' v' + rec.version), ' · ' + (rec.status || '等待上架') + ' · ' + wsFmtDate(new Date(rec.at).toISOString())),
                h('button', { 'dp-ws-linkbtn': '', type: 'button', onClick: () => copySub(rec) }, '复制文案'),
                h('button', { 'dp-ws-linkbtn': '', type: 'button', onClick: () => { const next = mySubs.filter((x) => x.key !== rec.key); setMySubs(next); writeWsSubs(next) } }, '删除'))))
              : h('div', { 'dp-ws-muted': '' }, '还没有投稿记录。投稿包生成后会记在这里（只记在这台电脑）。'))
            : (submitTab === 'done' && subDone
              ? h('div', { 'dp-ws-subok': '' },
                h('div', {}, '投稿包已生成：' + subDone.name + ' v' + subDone.version + '（' + wsFmtBytes(subDone.bytes) + '）'),
                h('div', { 'dp-ws-muted': '' }, '下载文件在浏览器的下载目录。接下来把包和文案发到投稿页；上架由维护者登记。'),
                h('textarea', { 'dp-ws-subtext': '', readOnly: true, value: subText(subDone) }),
                h('div', { 'dp-ws-submit-actions': '' },
                  h('button', { 'dp-btn': '', onClick: () => setSubmitTab('form') }, '再投一张'),
                  h('button', { 'dp-btn': '', icon: I.copy(), onClick: () => copySub(subDone) }, '复制投稿文案'),
                  h('button', { 'dp-btn': '', variant: 'primary', onClick: () => openIssue(subDone) }, '打开投稿页')))
              : h('div', { 'dp-ws-form': '' },
                submitSkins.length
                  ? h('div', { 'dp-ws-field': '' },
                    h('div', { 'dp-ws-field-label': '' }, '选一张本机形象'),
                    h('select', { 'dp-input': '', value: submitSkinId, onChange: (e) => pickSubmitSkin(e.target.value) }, submitSkins.map((s) => h('option', { key: s.id, value: s.id }, (s.name || s.id) + (s.version ? '（v' + s.version + '）' : '')))))
                  : h('div', { 'dp-ws-errbox': '' }, '还没有本机导入的形象。先去「我的形象」导入一张，再来投稿。'),
                h('div', { 'dp-ws-form-row': '' },
                  h('div', { 'dp-ws-field': '' }, h('div', { 'dp-ws-field-label': '' }, '作品名称'), h('input', { 'dp-input': '', value: submitForm.name, maxLength: 40, placeholder: '例如：春日小鱼', onChange: (e) => setSubmitForm((f) => ({ ...f, name: e.target.value })) })),
                  h('div', { 'dp-ws-field': '' }, h('div', { 'dp-ws-field-label': '' }, '版本号'), h('input', { 'dp-input': '', value: submitForm.version, placeholder: '1.0.0', onChange: (e) => setSubmitForm((f) => ({ ...f, version: e.target.value })) }))),
                h('div', { 'dp-ws-form-row': '' },
                  h('div', { 'dp-ws-field': '' }, h('div', { 'dp-ws-field-label': '' }, '作者名'), h('input', { 'dp-input': '', value: submitForm.author, maxLength: 40, placeholder: '你的名字', onChange: (e) => setSubmitForm((f) => ({ ...f, author: e.target.value })) })),
                  h('div', { 'dp-ws-field': '' }, h('div', { 'dp-ws-field-label': '' }, '分类'), h('select', { 'dp-input': '', value: submitForm.category, onChange: (e) => setSubmitForm((f) => ({ ...f, category: e.target.value })) }, WS_CATS.filter((c) => c.id !== 'all').map((c) => h('option', { key: c.id, value: c.id }, c.label))))),
                h('div', { 'dp-ws-field': '' }, h('div', { 'dp-ws-field-label': '' }, '一句话简介'), h('input', { 'dp-input': '', value: submitForm.shortDescription, maxLength: 60, placeholder: '一句话说清它是什么样', onChange: (e) => setSubmitForm((f) => ({ ...f, shortDescription: e.target.value })) })),
                h('div', { 'dp-ws-field': '' }, h('div', { 'dp-ws-field-label': '' }, '详细介绍（可留空）'), h('textarea', { 'dp-textarea': '', value: submitForm.description, placeholder: '支持标题、列表、粗体、链接、图片（Markdown）', onChange: (e) => setSubmitForm((f) => ({ ...f, description: e.target.value })) })),
                h('div', { 'dp-ws-form-row': '' },
                  h('div', { 'dp-ws-field': '' }, h('div', { 'dp-ws-field-label': '' }, '标签（逗号分隔，最多 5 个）'), h('input', { 'dp-input': '', value: submitForm.tags, placeholder: '治愈, 原创', onChange: (e) => setSubmitForm((f) => ({ ...f, tags: e.target.value })) })),
                  h('div', { 'dp-ws-field': '' }, h('div', { 'dp-ws-field-label': '' }, '许可'), h('select', { 'dp-input': '', value: submitForm.license, onChange: (e) => setSubmitForm((f) => ({ ...f, license: e.target.value })) }, WS_LICENSES.map((l) => h('option', { key: l, value: l }, l))))),
                submitMsg ? h('div', { 'dp-ws-errbox': '' }, submitMsg) : null,
                h('div', { 'dp-ws-submit-actions': '' },
                  h('button', { 'dp-btn': '', onClick: () => setSubmitOpen(false) }, '取消'),
                  h('button', { 'dp-btn': '', variant: 'primary', disabled: !submitSkins.length, onClick: doSubmit }, '生成投稿包'))))))

      return h('div', { 'dp-ws': '' },
        h('div', { 'dp-ws-head': '' },
          h('div', { 'dp-ws-head-grow': '' },
            h('div', { 'dp-ws-head-title': '' }, '创意工坊'),
            h('div', { 'dp-ws-head-sub': '' }, '找一张喜欢的形象，点安装就换上；装过的在这里更新、卸载。')),
          h('button', { 'dp-btn': '', 'data-size': 'sm', icon: I.upload(), onClick: openSubmit }, '投稿我的形象'),
          h('button', { 'dp-btn': '', 'data-size': 'sm', icon: I.refresh(), disabled: refreshing, onClick: doRefresh }, refreshing ? '刷新中…' : '刷新')),
        h('div', { 'dp-ws-subtabs': '', role: 'tablist', 'aria-label': '创意工坊分区' },
          h('button', { type: 'button', 'dp-ws-subtab': '', role: 'tab', 'aria-selected': tab === 'home' ? 'true' : 'false', 'data-on': tab === 'home' ? '' : undefined, onClick: () => setTab('home') }, '发现', items.length ? h('span', { 'dp-ws-subtab-n': '' }, String(items.length)) : null),
          h('button', { type: 'button', 'dp-ws-subtab': '', role: 'tab', 'aria-selected': tab === 'installed' ? 'true' : 'false', 'data-on': tab === 'installed' ? '' : undefined, onClick: () => setTab('installed') }, '已安装', installed.length ? h('span', { 'dp-ws-subtab-n': '' }, String(installed.length)) : null),
          h('button', { type: 'button', 'dp-ws-subtab': '', role: 'tab', 'aria-selected': tab === 'favorites' ? 'true' : 'false', 'data-on': tab === 'favorites' ? '' : undefined, onClick: () => setTab('favorites') }, '收藏', favList.length ? h('span', { 'dp-ws-subtab-n': '' }, String(favList.length)) : null)),
        tab === 'installed' ? installedPane : (tab === 'favorites' ? favPane : homePane),
        detailNode,
        confirmNode,
        submitNode,
        lightbox ? h('div', { 'dp-ws-lightbox': '', onClick: () => setLightbox(''), role: 'dialog', 'aria-label': '查看大图' },
          h('img', { 'dp-ws-lightbox-img': '', src: lightbox, alt: '大图' })) : null,
        toast ? h('div', { 'dp-ws-toast': '', 'data-kind': toast.kind || 'ok', role: 'status' }, toast.kind === 'err' ? I.x() : I.check(), toast.text) : null)
    }

    function SkinLibrary({ skins, cfg, voiceProfiles, voiceCatalog, voiceCtx, previewingId, skinMsg, onImport, onUse, onRename, onPatch, onDelete, onPreview, onStop, onDesign, onRepairThumb, onInstalled }) {
      const fallbackBuiltin = {
        id: 'builtin', name: '默认小鱼', builtin: true,
        previewUrl: API + '/pet/asset/sprite/preview.png',
        voiceId: '', voicePitch: '', voiceRate: '', actions: [], actionsMode: 'all', expressionMode: 'default', expressionCount: 0,
        callAddress: '', callSelfName: '',
      }
      const all = (skins && Array.isArray(skins.skins) && skins.skins.length) ? skins.skins : [fallbackBuiltin]
      const bindings = (skins && skins.bindings) || {}
      const currentId = String((skins && (skins.activeSkinId || skins.effective || skins.current)) || 'builtin')
      const current = all.find((s) => s && s.id === currentId) || all[0] || fallbackBuiltin
      const [open, setOpen] = React.useState(all.length <= 8)
      const [openId, setOpenId] = React.useState('')
      const [allOpen, setAllOpen] = React.useState(false)
      /* ⭐ 2026-12-15：我的形象 / 创意工坊 两个页签（工坊只在切过去时才拉数据）。 */
      const [tab, setTab] = React.useState(WS_PV ? 'workshop' : 'mine')
      const [query, setQuery] = React.useState('')
      const [recentIds, setRecentIds] = React.useState(readSkinRecent())
      const remember = (id) => {
        setRecentIds((prev) => {
          const next = [id, ...prev.filter((x) => x !== id)].slice(0, 20)
          writeSkinRecent(next)
          return next
        })
      }
      const currentName = String((current && current.name) || '默认小鱼')
      const recent = recentIds
        .map((id) => all.find((s) => s && s.id === id))
        .filter((s) => s && s.id !== currentId)
      const rest = all.filter((s) => s && s.id !== currentId && !recent.some((r) => r.id === s.id))
      const shownRecent = all.length > 8
        ? [...recent, ...rest].slice(0, 4)
        : []
      const visibleAll = all.length <= 8 ? all : []
      const q = String(query || '').trim().toLowerCase()
      const filtered = all.filter((s) => !q || String((s && s.name) || '').toLowerCase().includes(q))
      const choose = async (s) => {
        if (!s || s.id === currentId) { setAllOpen(false); return }
        const ok = await onUse(s)
        if (ok) { remember(s.id); setAllOpen(false) }
      }
      const cardProps = (s) => ({
        key: s.id, s,
        isBuiltin: Boolean(s.builtin),
        isDefault: Boolean(bindings && bindings.defaultSkinId === s.id),
        isCurrent: s.id === currentId,
        voiceProfiles, voiceCatalog, voiceCtx,
        globalCall: (skins && skins.globalCall) || { address: '', selfName: '小鱼' },
        previewing: previewingId === s.id,
        open: openId === s.id,
        onToggle: () => setOpenId((v) => (v === s.id ? '' : s.id)),
        onUse: s.id === currentId ? null : () => choose(s),
        onRename, onPatch, onDelete, onPreview, onStop, onDesign, onRepairThumb,
      })
      const group = (title, items) => items.length
        ? h('div', { 'dp-skin-group': '' },
          title ? h('div', { 'dp-skin-group-title': '' }, title) : null,
          items.map((s) => h(SkinCard, cardProps(s))))
        : null
      const allModal = !allOpen ? null : h('div', {
        'dp-modal': '', role: 'dialog', 'aria-modal': 'true',
        onClick: (e) => { if (e.target === e.currentTarget) setAllOpen(false) },
      },
        h('div', { 'dp-modal-card': '', 'dp-skin-modal': '' },
          h('div', { 'dp-modal-head': '' },
            h('div', { 'dp-title': '' }, '全部形象'),
            h('button', {
              'dp-btn': '', 'data-size': 'sm', icon: I.x(), title: '关闭', 'aria-label': '关闭',
              onClick: () => setAllOpen(false),
            })),
          h('div', { 'dp-sub': '' }, '共 ' + all.length + ' 张。点一张就能换，也可以先搜名字。'),
          h('input', {
            'dp-input': '', 'dp-skin-search': '', placeholder: '找形象…',
            value: query, autoFocus: true,
            onChange: (e) => setQuery(e.target.value),
          }),
          filtered.length
            ? h('div', { 'dp-skin-grid': '' }, filtered.map((s) =>
              h('button', {
                key: s.id, type: 'button', 'dp-skin-tile': '',
                'data-on': s.id === currentId ? '' : undefined,
                title: s.id === currentId ? '正在使用' : '使用「' + String(s.name || '这张') + '」',
                onClick: () => choose(s),
              },
                s.previewUrl
                  ? h('img', { 'dp-skin-tile-img': '', src: s.previewUrl, alt: s.name })
                  : h('div', { 'dp-skin-tile-img': '', 'data-empty': '' }, '无预览'),
                h('div', { 'dp-skin-tile-name': '' }, String(s.name || '未命名')),
                h('div', { 'dp-skin-tile-sub': '' },
                  s.id === currentId ? '使用中' : (bindings.defaultSkinId === s.id ? '默认' : '点击使用')))))
            : h('div', { 'dp-note': '' }, '没有找到这个形象。')))
      const minePane = h('div', {},
        h('div', { 'dp-skin-library-head': '' },
          h('button', {
            type: 'button', 'dp-skin-library-toggle': '',
            'aria-expanded': open ? 'true' : 'false',
            'aria-controls': 'dp-skin-library-body',
            onClick: () => setOpen((v) => !v),
          },
            h('div', { 'dp-grow': '' },
              h('div', { 'dp-skin-library-title': '' }, '形象卡'),
              h('div', { 'dp-skin-library-summary': '' }, '当前：' + currentName + ' · 共 ' + all.length + ' 张')),
            h('span', { 'dp-skin-chevron': '', 'data-open': open ? '' : undefined, 'aria-hidden': 'true' }, I.chevron())),
          h('button', { 'dp-btn': '', variant: 'primary', icon: I.plus(), onClick: onImport }, '导入桌宠')),
        skinMsg ? h('div', { 'dp-note': '' }, skinMsg) : null,
        open ? h('div', { 'dp-skin-library-body': '', id: 'dp-skin-library-body' },
          h('div', { 'dp-sub': '' }, '每张卡就是一个形象，名字可以改成「张三」「李四」，称呼也能单独设（不设就跟随全局）。绑定声音只属于这张卡；平时用哪张、以及脱口秀角色用哪张，都在下面的「绑定设置」里选（一张表，不用到处找）。'),
          all.length > 8
            ? h('div', {},
              group('正在使用', current ? [current] : []),
              shownRecent.length ? group(recent.length ? '最近使用' : '更多形象', shownRecent) : null,
              h('button', {
                'dp-btn': '', 'dp-skin-more': '',
                onClick: () => { setQuery(''); setAllOpen(true) },
              }, '查看全部 ' + all.length + ' 张'))
            : group('全部形象', visibleAll),
          all.length <= 1 ? h('div', { 'dp-note': '' }, '还没有导入形象。点右上角「导入桌宠」选 PSD，可以一次选很多张。') : null)
          : null,
        allModal)
      /* ⭐ 2026-12-15 创意工坊：页签放在「我的形象」内部，不新开设置大页。
       *   默认停在「我的形象」，不改现有习惯；切到工坊才开始拉数据。 */
      const tabBar = h('div', { 'dp-tabs': '', role: 'tablist', 'aria-label': '形象来源' },
        h('button', {
          type: 'button', 'dp-tab': '', role: 'tab',
          'aria-selected': tab === 'mine' ? 'true' : 'false',
          'data-on': tab === 'mine' ? '' : undefined,
          onClick: () => setTab('mine'),
        }, '我的形象'),
        h('button', {
          type: 'button', 'dp-tab': '', role: 'tab',
          'aria-selected': tab === 'workshop' ? 'true' : 'false',
          'data-on': tab === 'workshop' ? '' : undefined,
          onClick: () => setTab('workshop'),
        }, '创意工坊'))
      return h('div', {}, tabBar, tab === 'workshop'
        ? h(WorkshopPanel, { onInstalled, onUse, skins })
        : minePane)
    }

    /** 唯一一份绑定表：默认卡 + 按模式/人格选的卡 + 相声角色。没有把绑定散进每张卡里。
     *  ⭐ 2026-11-07 整改：相声角色（逗哏/捧哏/脱口秀）**搬进来了**。
     *   原来它在「相声模式」卡片里，是一坨裸下拉，夹在「第二只桌宠」和素材说明中间，
     *   看着像上一条的附属项；而且三行全显示，主人不知道当前形式下哪行才生效。
     *   ⇒ 现在：① 收进绑定表 ② 按表演形式只显示生效的行 ③ 说清"仅表演时生效"。 */
    function BindingPanel({ skins, bindings, onChange, roles = {}, style = 'solo', voiceProfiles = [], voiceCatalog = [], personas = [] }) {
      const list = Array.isArray(skins) ? skins : []
      const b = bindings || { mode: 'global', defaultSkinId: '', personas: {}, roles: {} }
      /* ⭐ 2026-11-20 多自定义人格：按**真实人格列表**出绑定行，不再写死六行。
       *   已删除但还留着旧绑定的人格也显示出来（可手动清空），不悄悄吞掉主人的设置。
       *   ⚠️ 接口还没拉到人格列表时（st.personas 空）退回内置五个 ——
       *      否则「按模式设置」下面一片空白，主人以为功能没了。 */
      const personaRows = (() => {
        const actual = (Array.isArray(personas) ? personas : []).filter((p) => p && p.id)
        const base = actual.length
          ? actual
          : ['infp', 'entp', 'esfp', 'istj', 'estj'].map((id) => ({ id, name: id.toUpperCase() }))
        const seen = new Set(base.map((p) => String(p.id)))
        const orphans = Object.keys(b.personas || {})
          .filter((id) => !seen.has(id) && String((b.personas || {})[id] || ''))
          .map((id) => ({ id, name: id, deleted: true }))
        return [...base, ...orphans]
      })()
      const personaLabel = (p) => p.deleted ? String(p.name || p.id) + '（已删除人格）' : String(p.name || p.id)
      const nameOf = (id) => {
        const hit = list.find((s) => s.id === id)
        return hit ? hit.name + (hit.builtin ? '（内置）' : '') : '内置小鱼'
      }
      /* 只留脱口秀：不再显示双口相声的逗哏/捧哏。 */
      const roleRows = [['talk', '脱口秀角色']]
      const roleSet = roleRows.filter(([k]) => {
        const r = (roles && roles[k]) || {}
        return Boolean(r.skinId || r.voiceId)
      }).length
      const summary = (b.mode === 'global'
        ? '全局使用：' + nameOf(b.defaultSkinId)
        : '默认：' + nameOf(b.defaultSkinId) + ' · 按人格单独设置')
        + (roleSet ? ' · 脱口秀角色已设 ' + roleSet + ' 项' : '')
      const cardOpts = list.map((s) => h('option', { key: s.id, value: s.id }, s.name + (s.builtin ? '（内置）' : '')))
      const sel = (value, on, withDefault = true) => h('select', {
        'dp-input': '', value: value || '',
        onChange: (e) => on(e.target.value),
      }, [
        withDefault ? h('option', { key: '', value: '' }, '跟随默认' + (b.defaultSkinId ? '（' + nameOf(b.defaultSkinId) + '）' : '（内置小鱼）')) : null,
        ...cardOpts,
      ].filter(Boolean))
      const voiceOpts = (Array.isArray(voiceProfiles) ? voiceProfiles : []).filter((v) => v && !v.readonly)
      /* ⭐ 2026-11-07：人格的声音下拉也列**音色**（跟形象卡一致）。 */
      const voiceGroups = (() => {
        const cat = Array.isArray(voiceCatalog) ? voiceCatalog : []
        const profItems = voiceOpts.map((v) => ({ value: v.id, label: v.name }))
        const catItems = cat.map((v) => ({ value: v.id, label: v.name + (v.tag ? '（' + v.tag + '）' : '') }))
        return {
          groups: [
            { label: '微软音色', items: catItems },
            ...(profItems.length ? [{ label: '自定义声音', items: profItems }] : []),
          ],
          missing: [],
        }
      })()
      return h('div', { 'dp-card': '', 'dp-binding': '' },
        h(Disclosure, { title: '绑定设置', hint: summary },
          h('div', { 'dp-binding-body': '' },
            h('div', { 'dp-binding-row': '' },
              h('div', { 'dp-skin-label': '' }, '默认'),
              h(Seg, {
                value: b.mode || 'global',
                options: [{ v: 'global', label: '全局使用一张' }, { v: 'custom', label: '按模式设置' }],
                onChange: (v) => onChange({ mode: v }),
              })),
            h('div', { 'dp-binding-row': '' },
              h('div', { 'dp-skin-label': '' }, b.mode === 'custom' ? '默认兜底' : '所有模式都用'),
              h('select', {
                'dp-input': '', value: b.defaultSkinId || '',
                onChange: (e) => onChange({ defaultSkinId: e.target.value }),
              }, [
                h('option', { key: '', value: '' }, '未设置（内置小鱼兜底）'),
                ...cardOpts,
              ])),
            b.mode !== 'custom' ? null : h('div', {},
              ...personaRows.map((p) => h('div', { 'dp-binding-row': '', key: p.id },
                h('div', { 'dp-skin-label': '' }, personaLabel(p)),
                sel(b.personas && b.personas[p.id], (v) => onChange({ personas: { [p.id]: v } }))))),
            /* ── 脱口秀角色：只留一行，不再有相声/逗哏/捧哏 ── */
            h('div', { 'dp-sub': '' },
              '脱口秀角色（只影响讲脱口秀那一下；平时用上面的卡，声音也按这张卡来）'),
            ...roleRows.map(([k, label]) => {
              const rb = (roles && roles[k]) || {}
              return h('div', { 'dp-binding-row': '', key: 'role-' + k },
                h('div', { 'dp-skin-label': '' }, label),
                h('select', {
                  'dp-input': '', value: rb.skinId || '',
                  onChange: (e) => onChange({ roles: { [k]: { skinId: e.target.value } } }),
                }, [
                  h('option', { key: '', value: '' }, '跟随默认形象'),
                  ...withMissing(rb.skinId, list.map((s) => ({
                    value: s.id, label: s.name + (s.builtin ? '（内置）' : ''),
                  }))).map((o) => h('option', { key: o.value, value: o.value }, o.label)),
                ]),
                h('select', {
                  'dp-input': '', value: rb.voiceId || '',
                  onChange: (e) => onChange({ roles: { [k]: { voiceId: e.target.value } } }),
                }, [
                  /* ⭐ 改1：跟形象卡一样，"跟随"要说清跟的是什么 */
                  h('option', { key: '', value: '' }, '跟随这张形象的声音'),
                  ...voiceGroups.groups.map((g) => h('optgroup', { key: 'rg-' + k + '-' + g.label, label: g.label },
                    g.items.map((o) => h('option', { key: o.value, value: o.value }, o.label)))),
                  ...withMissing(rb.voiceId, voiceGroups.groups.flatMap((g) => g.items))
                    .map((o) => h('option', { key: o.value, value: o.value }, o.label)),
                ]))
            }),
            h('div', { 'dp-sub': '' },
              '仅讲脱口秀时换脸换嗓子，平时用上面的卡；角色里的声音优先于这张卡自带的声音。'),
          ))
      )
    }
    /* 工具服务（agent-desktop，2026-11-09 替换 windows-mcp）的人话标签——
     * 数据来自 /pet/diag 的 mcp.svc（**真握手**结论） */
    const SVC_CN = (m) => {
      const s = m && m.svc
      if (!s || !s.phase) return '状态未知（没读到诊断）'
      if (s.phase === 'ready') return '已就绪（agent-desktop 1.2.0）'
      if (s.phase === 'starting') return '启动中…'
      return '没在跑' + (s.lastError ? '（' + s.lastError + '）' : '')
    }
    const STATE_HUMAN = {
      idle: '闲着（没在干活，在桌面陪你）',
      watch: '正在盯（有消息/有动静会叫你）',
      run: '正在跑一轮（干活中）',
      sleep: '睡下了（没排任何时段）',
      error: '出错了（她去处理了，状态屏会写原因）',
    }
    /* ⭐ 2026-11-05：主人要求「桌宠设置放第一项」；顶部 DSH 原生页签。 */
    const TABS = [
      { id: 'settings', label: '桌宠设置' },
      { id: 'game', label: '游戏专区' },
      { id: 'movie', label: '电影专区' },
      { id: 'experimental', label: '实验预览' },
      /* ⭐ 2026-11-17：第一次用真正要准备的几件事，从设置/实验里收拢到这一页。 */
      { id: 'start', label: '环境配置' },
    ]

    const GAME_SOURCE_CN = {
      official: '官方', web: '网络', preset: '预设', vision: '画面识别',
      model: '推测', user: '用户确认', correction: '用户纠错',
    }
    const GAME_STATUS_CN = { confirmed: '已确认', corrected: '已纠错', reference: '参考资料', inferred: '推测' }
    const GAME_CATEGORY_CN = {
      overview: '背景', characters: '角色', npcs: 'NPC', monsters: '怪物', items: '道具',
      equipment: '装备', skills: '技能', maps: '地图', quests: '任务', mechanics: '机制',
      terms: '术语', other: '其他',
    }
    const PRESET_TEMPLATE = JSON.stringify({
      schema: 'deskpet-preset/v1', type: 'game', name: '示例游戏名',
      aliases: ['别名'], version: '1.0', match: { procs: ['Game.exe'], titles: ['示例游戏'] },
      sections: {
        overview: '游戏背景……',
        characters: [{ name: '角色名', role: '主角', notes: '介绍' }],
        monsters: [{ name: '怪物名', notes: '弱点/掉落' }],
        items: [{ name: '道具名', notes: '获取方式' }],
      },
    }, null, 2)

    function GameZone({ game, profile, post, refresh, vision, persona, goSettings }) {
      const [busy, setBusy] = React.useState('')
      const [msg, setMsg] = React.useState('')
      const visionOn = Boolean(vision && vision.on)
      const cur = game && game.current ? game.current : null
      const live = (game && game.live) || { on: false }
      const guide = (game && game.guide) || {}
      /* state().settings 外面还包了一层 outputs/settings；兼容老结构。 */
      const gs = (game && game.settings && game.settings.settings) || (game && game.settings) || {}
      /* ⭐ 2026-11-15 游戏陪伴 V2：面板只读展示「她现在看到了什么」。
       *   所有字段都做容错读取 —— pet-game 旧版本没有这些字段时面板不能崩。 */
      const GAME_INTENT_CN = {
        combat: '打怪', explore: '探索', collect: '采集', build: '建造', talk: '聊天',
        shop: '逛商店', menu: '看菜单', travel: '赶路', idle: '发呆', stuck: '卡住了',
        flee: '逃跑', heal: '回血', loot: '捡东西', craft: '制作', defend: '防守',
        unknown: '还看不出来',
      }
      const understanding = (game && game.understanding) || null
      const intent = (understanding && (understanding.playerIntent || understanding.intent)) || null
      const intentAction = String((intent && intent.action) || '')
      const intentCn = GAME_INTENT_CN[intentAction] || (intentAction || '还没看出来')
      const intentConf = intent && Number.isFinite(Number(intent.confidence))
        ? Math.round(Number(intent.confidence) * 100) : null
      const intentExtra = intent
        ? [intent.target ? '目标：' + String(intent.target) : '', intent.goal ? '想' + String(intent.goal) : '']
          .filter(Boolean).join(' · ')
        : ''
      /* 采集状态：game.capture（P2）优先，老结构 game.live.capture 兜底；再兜 fast。 */
      const capture = (game && game.capture) || (game && game.live && game.live.capture) || null
      const fast = (game && game.fast) || null
      const capStatus = capture ? String(capture.status || '') : ''
      const capActive = capStatus === 'active' || Boolean(capture && capture.active) || Boolean(fast && fast.running)
      const capFps = Number((capture && capture.fps) || (fast && fast.running && fast.fps) || 0)
      const capAgeRaw = capture && capture.ageMs !== undefined && capture.ageMs !== null
        ? Number(capture.ageMs)
        : (capture && capture.frameAgeMs !== undefined && capture.frameAgeMs !== null
          ? Number(capture.frameAgeMs)
          : (understanding && understanding.frameAgeMs !== undefined && understanding.frameAgeMs !== null
            ? Number(understanding.frameAgeMs)
            : (fast && fast.lastAt ? Date.now() - Number(fast.lastAt) : null)))
      const captureText = capActive
        ? '常驻采集：active' + (capFps > 0 ? ' · ' + capFps + 'fps' : '')
          + (Number.isFinite(capAgeRaw) && capAgeRaw >= 0 ? ' · 画面 ' + Math.round(capAgeRaw) + 'ms' : '')
        : capStatus === 'starting'
          ? '常驻采集：启动中…'
          : capStatus === 'error'
            ? '常驻采集：出错' + (capture && capture.error ? '（' + String(capture.error).slice(0, 80) + '）' : '')
            : '常驻采集未启动'
      /* 她叫你什么：Panel 的 persona state（/pet/persona 的 profile.address）。 */
      const address = String((persona && persona.profile && persona.profile.address) || '你')
      /* 最近一条攻略的来源（game-core 写入 source/sourceLabel/sourceUrl）。 */
      const lastGuide = (guide && guide.last) || null
      const GUIDE_SOURCE_CN = {
        wiki: '联网搜索（Wiki）', web: '联网搜索', portal: '联网搜索（攻略站）',
        profile: '游戏档案', model: '自己推测的',
      }
      const guideSourceLabel = lastGuide
        ? String(lastGuide.sourceLabel || GUIDE_SOURCE_CN[String(lastGuide.source || '')] || '来源未知')
        : ''
      const guideSourceUrl = lastGuide ? String(lastGuide.sourceUrl || '') : ''
      /* 自动准备状态桥（已有 game.prepare / game.bridges，只展示不按钮）。 */
      const prep = (game && game.prepare) || {}
      const bridgeCur = (cur && game && game.bridges && game.bridges[cur.id]) || null
      const bridgeStatus = bridgeCur ? String(bridgeCur.status || '') : ''
      const prepText = prep.busy
        ? '正在自动准备…'
        : prep.pending
          ? '已排队：切回游戏后自动准备'
          : bridgeStatus === 'ready'
            ? '已就绪' + (Array.isArray(bridgeCur.fields) && bridgeCur.fields.length ? '（' + bridgeCur.fields.length + ' 项）' : '')
            : bridgeStatus === 'chat_only'
              ? '这个游戏先陪聊（没找到可读状态）'
              : '还没准备（进游戏后自动尝试）'
      const toggle = async (path, key, title, value) => {
        if (busy) return null
        setBusy(key); setMsg('')
        try {
          const r = await post(path, { on: Boolean(value) })
          if (!r || !r.ok) throw new Error((r && r.error) || '操作失败')
          setMsg(title + (value ? '：开' : '：关'))
          await refresh()
          return r
        } catch (e) {
          setMsg('操作失败：' + String((e && e.message) || e))
          return { ok: false }
        } finally { setBusy('') }
      }
      const DENSITY_LABEL = { low: '少', normal: '正常', high: '多', shield: '满屏' }
      const setDensity = async (v) => {
        if (busy) return null
        setBusy('danmakuDensity'); setMsg('')
        try {
          const r = await post('/pet/game/setting', { key: 'danmakuDensity', value: v })
          if (!r || !r.ok) throw new Error((r && r.error) || '操作失败')
          setMsg('弹幕密度：' + (DENSITY_LABEL[v] || v))
          await refresh()
          return r
        } catch (e) {
          setMsg('操作失败：' + String((e && e.message) || e))
          return { ok: false }
        } finally { setBusy('') }
      }

      const sceneText = cur
        ? `当前游戏：${cur.name}${cur.version ? '（' + cur.version + '）' : ''}`
        : (game && game.scene && game.scene.kind === 'game'
          ? `检测到游戏：${game.scene.title || game.scene.label || ''}`
          : '当前游戏：未识别')

      return h('div', { 'dp-page': '' },
        h('div', { 'dp-group': '' }, '游戏专区'),
        msg ? h('div', { 'dp-sub': '' }, msg) : null,
        !visionOn
          ? h('div', { 'dp-note': '' },
            '看屏幕关着：游戏陪伴和自动攻略不会截屏，开关也是灰的 —— 这是截屏隐私闸，不是坏了。',
            goSettings ? h('button', {
              key: 'go-vision', onClick: goSettings,
              style: { marginLeft: '8px', background: 'none', border: 'none', color: '#4a9eff', cursor: 'pointer', textDecoration: 'underline', padding: 0, font: 'inherit' },
            }, '去开「看屏幕」→') : null)
          : null,
        h('div', { 'dp-card': '' },
          h('div', { 'dp-title': '' }, sceneText),
          h('div', { 'dp-sub': '' },
            '打开游戏后自动识别，不用手动选择；状态桥、资料和记忆都在后台自动处理。')),
        /* ⭐ 2026-11-15 游戏陪伴 V2：她现在看到的（意图 / 采集 / 称呼 / 攻略来源 / 看图模型） */
        h('div', { 'dp-card': '' },
          h('div', { 'dp-title': '' }, '她现在看到的'),
          h('div', { 'dp-sub': '' },
            '小鱼觉得你现在：' + intentCn + (intentConf !== null ? '（' + intentConf + '%）' : '')),
          intentExtra ? h('div', { 'dp-sub': '' }, intentExtra) : null,
          h('div', { 'dp-sub': '' }, captureText),
          h('div', { 'dp-sub': '' }, '她叫你「' + address + '」'),
          h('div', { 'dp-sub': '' },
            lastGuide
              ? ['最近攻略来源：' + guideSourceLabel,
                guideSourceUrl ? h('a', { key: 'guide-src', href: guideSourceUrl, target: '_blank', rel: 'noreferrer', style: { marginLeft: '6px' } }, '打开来源') : null]
              : '最近攻略来源：还没有攻略'),
          h('div', { 'dp-sub': '' }, '自动准备状态桥：' + prepText)),
        h('div', { 'dp-card': '' },
          h('div', { 'dp-row': '' },
            h('div', { 'dp-grow': '' },
              h('div', { 'dp-title': '' }, '游戏陪伴：' + (live.on ? '开着' : '关着')),
              h('div', { 'dp-sub': '' }, '默认关闭。打开后自动看当前游戏画面，普通吐槽只走全屏字幕；重要信息和攻略按下面的播报开关出声。')),
            h(Switch, {
              on: Boolean(live.on),
              disabled: busy === 'live' || (!visionOn && !live.on),
              title: (!visionOn && !live.on) ? '先打开「看屏幕」' : '游戏陪伴开关',
              onChange: (v) => toggle('/pet/game/live', 'live', '游戏陪伴', v),
            })),
          h('div', { 'dp-row': '' },
            h('div', { 'dp-grow': '' },
              h('div', { 'dp-title': '' }, '弹幕密度'),
              h('div', { 'dp-sub': '' }, '只影响游戏陪伴弹幕（日常弹幕在「桌宠设置 → 弹幕数量」调）。满屏 = 吐槽弹幕铺满；攻略提示始终一条一条来，不刷屏。')),
            h(Seg, {
              value: gs.danmakuDensity || 'normal',
              disabled: busy === 'danmakuDensity',
              options: [
                { v: 'low', label: '少' },
                { v: 'normal', label: '正常' },
                { v: 'high', label: '多' },
                { v: 'shield', label: '满屏' },
              ],
              onChange: (v) => setDensity(v),
            })),
          h('div', { 'dp-row': '' },
            h('div', { 'dp-grow': '' },
              h('div', { 'dp-title': '' }, '重要信息播报'),
              h('div', { 'dp-sub': '' }, 'Boss、危险、低血量、死亡、任务完成，以及自动攻略提示，都走小鱼语音播报；弹幕会固定停一下让你看清。')),
            h(Switch, {
              on: Boolean(gs.broadcast),
              disabled: busy === 'broadcast',
              onChange: (v) => toggle('/pet/game/broadcast', 'broadcast', '重要信息播报', v),
            })),
          h('div', { 'dp-row': '' },
            h('div', { 'dp-grow': '' },
              h('div', { 'dp-title': '' }, '自动攻略：' + (guide.on ? '开着' : '关着')),
              h('div', { 'dp-sub': '' }, '检测到游戏就自动看画面、联网搜攻略，把“现在该怎么做”发到全屏弹幕。')),
            h(Switch, {
              on: Boolean(guide.on),
              disabled: busy === 'guide' || (!visionOn && !guide.on),
              title: (!visionOn && !guide.on) ? '先打开「看屏幕」' : '自动攻略开关',
              onChange: (v) => toggle('/pet/game/guide/mode', 'guide', '自动攻略', v),
            }))),
        h('div', { 'dp-note': '' },
          '游戏页只保留三个总开关；识别、状态桥、资料和记忆都在后台自动处理，不需要点任何按钮。'))
    }

    /* ══════════════════════════════════════════════════════════════════
     * 🎬 电影专区：只保留状态 + 两个总开关；认片/建索引/预处理/重标全自动
     * ══════════════════════════════════════════════════════════════════ */
    function MovieZone({ vision, goSettings }) {
      const [mv, setMv] = React.useState(null)
      const [busy, setBusy] = React.useState('')
      const [msg, setMsg] = React.useState('')
      const visionOn = Boolean(vision && vision.on)

      const refresh = async () => {
        try {
          const r = await jget('/pet/movie/state')
          if (r && r.ok) setMv(r)
        } catch (e) { setMsg('读电影状态失败：' + String((e && e.message) || e)) }
      }
      React.useEffect(() => {
        refresh()
        const t = setInterval(() => { refresh().catch(() => {}) }, 5000)
        return () => clearInterval(t)
      }, [])

      const DENSITY_LABEL = { low: '少', normal: '正常', high: '多', shield: '满屏' }
      const run = async (key, value) => {
        if (busy) return null
        setBusy(key); setMsg('')
        try {
          const r = await jpost('/pet/movie/setting', { key, value })
          if (!r || !r.ok) throw new Error((r && r.error) || '操作失败')
          const label = key === 'liveOn' ? '电影陪伴' : key === 'autoDetect' ? '自动认片' : key === 'danmakuDensity' ? '弹幕密度' : key
          setMsg(label + (typeof value === 'boolean' ? (value ? '：开' : '：关') : '：' + (DENSITY_LABEL[value] || value)))
          await refresh()
          return r
        } catch (e) {
          setMsg('操作失败：' + String((e && e.message) || e))
          return { ok: false }
        } finally { setBusy('') }
      }

      const settings = (mv && mv.settings) || {}
      const k = (mv && mv.knowledge) || {}
      const p = (mv && mv.smart && mv.smart.performance) || {}
      const cur = mv && mv.current ? mv.current : null
      const cov = Math.round(Number(k.timeCoverage || 0) * 100)

      return h('div', { 'dp-page': '' },
        h('div', { 'dp-group': '' }, '电影专区'),
        msg ? h('div', { 'dp-sub': '' }, msg) : null,
        !visionOn
          ? h('div', { 'dp-note': '' },
            '看屏幕关着：电影陪伴、智能弹幕、预处理都不会截屏，开关也是灰的 —— 这是截屏隐私闸，不是坏了。',
            goSettings ? h('button', {
              key: 'go-vision', onClick: goSettings,
              style: { marginLeft: '8px', background: 'none', border: 'none', color: '#4a9eff', cursor: 'pointer', textDecoration: 'underline', padding: 0, font: 'inherit' },
            }, '去开「看屏幕」→') : null)
          : null,
        h('div', { 'dp-card': '' },
          h('div', { 'dp-title': '' }, cur ? `当前影片：${cur.name}` : '当前影片：未识别'),
          h('div', { 'dp-sub': '' },
            '打开浏览器视频或本地播放器后自动识别；只读视频状态，不点播放、不控制播放器。'
            + '建索引、预处理、旧索引重标都在后台做。'),
          h('div', { 'dp-sub': '' },
            `预处理 ${k.ready ? '就绪' : '部分覆盖'} ${k.labeled || 0}/${k.count || 0} 段 · 时间覆盖 ${cov}%`
            + (p.sent !== undefined ? ` · 已发 ${p.sent || 0} 条` : '')
            + (p.lastError ? ` · 上次失败：${String(p.lastError).slice(0, 80)}` : ''))),
        h('div', { 'dp-card': '' },
          h('div', { 'dp-row': '' },
            h('div', { 'dp-grow': '' },
              h('div', { 'dp-title': '' }, '自动认片'),
              h('div', { 'dp-sub': '' }, '浏览器随便点开 B站/YouTube 视频就自动认；只读，不会自动播放视频。')),
            h(Switch, {
              on: settings.autoDetect !== false,
              disabled: busy === 'autoDetect',
              onChange: (v) => run('autoDetect', v),
            })),
          h('div', { 'dp-row': '' },
            h('div', { 'dp-grow': '' },
              h('div', { 'dp-title': '' }, '电影陪伴：' + (settings.liveOn ? '开着' : '关着')),
              h('div', { 'dp-sub': '' }, '默认关。打开后按事件记忆挑该说话的时候说；暂停/拖动会重新对轴。')),
            h(Switch, {
              on: Boolean(settings.liveOn),
              disabled: busy === 'liveOn' || (!visionOn && !settings.liveOn),
              title: (!visionOn && !settings.liveOn) ? '先打开「看屏幕」' : '电影陪伴开关',
              onChange: (v) => run('liveOn', v),
            })),
          h('div', { 'dp-row': '' },
            h('div', { 'dp-grow': '' },
              h('div', { 'dp-title': '' }, '弹幕密度'),
              h('div', { 'dp-sub': '' }, '只影响电影陪伴弹幕（日常弹幕在「桌宠设置 → 弹幕数量」调）。正常 = 每秒 3-4 条；少 = 1.5-2 条安静陪看；多 = 5-7 条；满屏 = 9-12 条。')),
            h(Seg, {
              value: settings.danmakuDensity || 'normal',
              disabled: busy === 'danmakuDensity',
              options: [
                { v: 'low', label: '少' },
                { v: 'normal', label: '正常' },
                { v: 'high', label: '多' },
                { v: 'shield', label: '满屏' },
              ],
              onChange: (v) => run('danmakuDensity', v),
            }))),
        h('div', { 'dp-note': '' },
          '电影页只保留两个总开关 + 一个弹幕密度；智能弹幕、播前预处理、活人表演默认全开。'))
    }

    /* ── 环境配置：只自动检查 + 一键安装运行依赖（2026-11-18） ────────
     * 这一页不碰人格、声音、看屏幕、电影说明或功能开关；只回答：
     *   这台电脑能不能正常运行桌宠？缺什么、怎么装、装完是否要重启。 */
    const ENV_ICONS = {
      windows: I.window, dotnet: I.spark, webview2: I.spark, host: I.window,
      python: I.speaker, ffmpeg: I.film, vbcable: I.cable, asset: I.image, statedir: I.check,
      /* ⭐ 2026-11-21 补的三项语音输入检查 */
      asr_model: I.speaker, asr_pkg: I.spark, mic: I.speaker,
    }
    /* ⭐ 环境页“演示安装流程”：用假缺项跑完整 UI，绝不碰真实系统。
     *   主人测试/向别人介绍时，不需要先把电脑弄坏才能看到一键安装。 */
    const ENV_DEMO_MISSING = ['webview2', 'host', 'vbcable']
    const ENV_DEMO_DETAIL = {
      webview2: '演示：没有检测到 WebView2 Runtime。',
      host: '演示：还没生成，点「一键安装」会编译一次。',
      vbcable: '演示：没有找到 CABLE Output。',
    }
    const envDemoView = (env) => {
      const base = env && Array.isArray(env.items) ? env.items : []
      if (!base.length) return null
      const items = base.map((item) => {
        const miss = ENV_DEMO_MISSING.includes(item.id)
        return {
          ...item,
          ok: !miss,
          status: miss ? (item.id === 'vbcable' ? 'manual' : 'missing') : 'ok',
          detail: miss ? (ENV_DEMO_DETAIL[item.id] || ('演示：' + item.label + ' 缺少。')) : item.detail,
        }
      })
      return {
        ok: true, at: Date.now(), demo: true,
        summary: {
          total: items.length,
          ok: items.filter((x) => x.ok).length,
          missing: items.filter((x) => !x.ok).length,
          autoMissing: items.filter((x) => !x.ok && x.auto).length,
        },
        items,
      }
    }
    function EnvRow({ item, busy, onImport, onCopy, onOpen, installState }) {
      const installing = installState === 'installing'
      const installed = installState === 'done'
      const failed = installState === 'failed'
      const waiting = installState === 'waiting'
      const tone = (installed || item.ok) ? 'ok' : item.auto ? 'todo' : 'off'
      const status = installing ? '安装中…' : installed ? '已完成' : failed ? '安装失败' : waiting ? '等待'
        : item.ok ? '已就绪' : item.status === 'unsupported' ? '不支持' : item.auto ? '缺少' : '需要手动'
      const guide = Array.isArray(item.guide) ? item.guide : []
      const hasGuide = !item.ok && (guide.length || item.dshPrompt)
      const action = !item.ok && item.action === 'import'
        ? h('button', { 'dp-btn': '', 'data-size': 'sm', onClick: onImport }, '导入素材')
        : !item.ok && item.action === 'open' && item.url
          ? h('button', { 'dp-btn': '', 'data-size': 'sm', onClick: () => onOpen(item.url) }, '打开安装页')
          : null
      return h('div', {
        'dp-start-row': '',
        /* 运行时如果全局样式表被 DSH 设定覆盖，这两个 inline 兜底保证仍是列表行。 */
        style: { display: 'flex', alignItems: 'flex-start', gap: '12px', padding: '13px 14px' },
      },
        h('span', {
          'dp-start-icon': '', 'data-tone': tone, 'aria-hidden': 'true',
          style: { width: '32px', height: '32px', flex: '0 0 32px' },
        }, (ENV_ICONS[item.id] || I.spark)()),
        h('div', { 'dp-start-main': '', style: { flex: '1 1 auto', minWidth: 0, display: 'flex', flexDirection: 'column', gap: '2px' } },
          h('div', { 'dp-start-titleline': '' },
            h('span', { 'dp-start-rowtitle': '' }, item.label),
            h('span', {
              'dp-start-chip': '', 'data-tone': tone,
              style: {
                display: 'inline-flex', alignItems: 'center', whiteSpace: 'nowrap',
                padding: '1px 8px', borderRadius: '999px', fontSize: '11px', lineHeight: '17px',
                color: item.ok ? 'var(--dsw-alias-state-success-primary)'
                  : item.auto ? 'var(--dsw-alias-state-warn-primary)' : 'var(--dsw-alias-label-secondary)',
                border: '.5px solid var(--dsw-alias-border-l3)',
              },
            }, status)),
          h('div', { 'dp-start-subline': '' }, item.affects || ''),
          item.detail ? h('div', { 'dp-start-detail': '' }, item.detail) : null,
          item.needsRestart && !item.ok
            ? h('div', { 'dp-start-detail': '', style: { color: 'var(--dsw-alias-state-warn-primary)' } }, '装完必须重启电脑，重启后再回来检查。')
            : null,
          hasGuide
            ? h('details', { 'dp-start-more': '' },
              h('summary', {}, '怎么处理'),
              h('div', { 'dp-start-more-body': '' },
                ...guide.map((line, i) => h('div', { key: 'g' + i, 'dp-start-detail': '' }, String(i + 1) + '. ' + line)),
                item.dshPrompt
                  ? h('button', {
                    'dp-btn': '', 'data-size': 'sm', icon: I.copy ? I.copy() : null,
                    onClick: () => onCopy(item.dshPrompt),
                  }, '复制给 DSH')
                  : null))
            : null),
        action ? h('div', { 'dp-start-actions': '', style: { flex: '0 0 auto', alignSelf: 'center' } }, action) : null)
    }

    function EnvConfig({
      env, busy, msg, onCheck, onInstall, onImport, onCopy, onOpen,
      installState, demo, demoStep, demoBusy, demoDone, onDemo, onExitDemo, onDemoInstall,
    }) {
      const viewEnv = demo ? (envDemoView(env) || env) : env
      const items = viewEnv && Array.isArray(viewEnv.items) ? viewEnv.items : []
      const missing = items.filter((x) => !x.ok)
      const autoMissing = missing.filter((x) => x.auto)
      const ready = Boolean(viewEnv && items.length && missing.length === 0)
      const demoAutoIds = ['webview2', 'host']
      const plan = missing.filter((x) => x.auto).map((x) => x.label)
      const primaryLabel = demo
        ? (demoDone ? '重新演示' : demoBusy ? '演示中…' : '一键安装（' + demoAutoIds.length + ' 项）')
        : busy === 'install' ? '安装中…'
          : autoMissing.length ? '一键安装（' + autoMissing.length + ' 项）' : '一键安装'
      const primaryDisabled = demo ? demoBusy : (busy === 'install' || autoMissing.length === 0)
      const primaryClick = demo ? (demoDone ? onDemo : onDemoInstall) : onInstall
      const sub = demo
        ? (demoDone ? '演示完成；这次没有改动你的电脑。' : '演示模式：下面会模拟缺项，不会改动你的电脑。')
        : !viewEnv ? '打开这一页会自动检查，不需要你逐项点。'
          : ready ? '这台电脑已经具备运行桌宠需要的环境。'
            : !autoMissing.length ? '检查到 ' + missing.length + ' 项需要处理；这些都是手动项，下面有步骤。'
              : '检查到 ' + missing.length + ' 项需要处理；能自动装的会在一键安装里处理。'
      const stateFor = (item) => {
        if (demo) {
          const idx = demoAutoIds.indexOf(item.id)
          if (idx < 0) return ''
          if (demoDone) return 'done'
          if (!demoBusy) return ''
          if (idx < demoStep) return 'done'
          if (idx === demoStep) return 'installing'
          return 'waiting'
        }
        const s = installState || {}
        if (s.done && s.done[item.id]) return 'done'
        if (s.failed && s.failed[item.id]) return 'failed'
        if (s.running && s.current === item.id) return 'installing'
        if (s.running && item.auto && !item.ok) return 'waiting'
        return ''
      }
      return h('div', { 'dp-start': '' },
        h('div', { 'dp-start-hero': '' },
          h('span', { 'dp-start-mark': '', 'aria-hidden': 'true' }, I.window()),
          h('div', { 'dp-start-copy': '' },
            h('div', { 'dp-start-kicker': '' }, demo ? '环境配置 · 演示' : '环境配置'),
            h('h2', { 'dp-start-title': '' },
              demo ? (demoDone ? '演示完成' : demoBusy ? '演示安装中…' : '演示安装流程')
                : ready ? '环境正常，可以运行' : (viewEnv ? '环境还不完整' : '正在检查环境…')),
            h('div', { 'dp-start-sub': '' }, sub),
            plan.length ? h('div', { 'dp-start-sub': '' }, '将安装：' + plan.join('、')) : null),
          h('div', { 'dp-start-actions': '', style: { flexWrap: 'wrap', justifyContent: 'flex-end' } },
            h('button', {
              'dp-btn': '', variant: primaryDisabled ? undefined : 'primary', 'data-size': 'sm',
              disabled: primaryDisabled, title: primaryDisabled ? (demo ? '演示正在进行' : '当前没有可自动安装的项目') : '',
              onClick: primaryClick,
            }, primaryLabel),
            h('button', {
              'dp-btn': '', 'data-size': 'sm', icon: I.refresh(),
              disabled: demo || busy === 'env-check' || busy === 'install', onClick: onCheck,
            }, busy === 'env-check' ? '检查中…' : '重新检查'),
            demo
              ? h('button', { 'dp-btn': '', 'data-size': 'sm', onClick: onExitDemo }, '退出演示')
              : h('button', { 'dp-btn': '', 'data-size': 'sm', disabled: !env, onClick: onDemo }, '演示安装流程'))),
        h('div', {
          'dp-start-card': '',
          style: {
            overflow: 'hidden', border: '.5px solid var(--dsw-alias-border-l2)',
            borderRadius: 'var(--dsw-radius-xl)', background: 'var(--dsw-alias-settings-card-fill)',
          },
        },
          items.length
            ? items.map((item) => h(EnvRow, {
              key: item.id, item, busy, onImport, onCopy, onOpen,
              installState: stateFor(item),
            }))
            : h('div', { 'dp-start-row': '' },
              h('div', { 'dp-start-main': '' },
                h('div', { 'dp-start-rowtitle': '' }, busy === 'env-check' ? '正在检查…' : '还没读到检查结果'),
                h('div', { 'dp-start-subline': '' }, '点下面的「重新检查」再试一次。')))),
        h('div', { 'dp-start-footer': '' },
          h('button', {
            'dp-btn': '', 'data-size': 'sm', icon: I.refresh(),
            disabled: busy === 'env-check' || busy === 'install' || demo, onClick: onCheck,
          }, busy === 'env-check' ? '检查中…' : '重新检查'),
          h('span', { 'dp-start-checked': '' }, viewEnv && viewEnv.at ? '检查完成' : '打开这一页时自动检查'),
          msg ? h('span', { 'dp-start-msg': '' }, msg) : null))
    }

    function Panel() {
      const [st, setSt] = React.useState(null)
      const [cfg, setCfg] = React.useState(null)
      /* ⭐ 2026-11-01 阶段 0：当前页签。默认游戏专区（主人定的优先级）。 */
      const [tab, setTab] = React.useState('settings')
      const [msg, setMsg] = React.useState('')
      const [busy, setBusy] = React.useState('')
      const [diary, setDiary] = React.useState(null)
      const [voiceTry, setVoiceTry] = React.useState('')
      const [voiceCfg, setVoiceCfg] = React.useState(null)
      const [voiceDraft, setVoiceDraft] = React.useState(null)
      const [voiceBusy, setVoiceBusy] = React.useState('')
      const [ct, setCt] = React.useState(null)
      const [ctMsg, setCtMsg] = React.useState('')
      /* ⭐ 桌宠形象库：导入的 PSD 包列表 + 当前形象；内置小鱼永远在列表里兜底。 */
      const [skins, setSkins] = React.useState(null)
      const [skinMsg, setSkinMsg] = React.useState('')
      const [importOpen, setImportOpen] = React.useState(false)
      const [importFiles, setImportFiles] = React.useState([])
      const [importDefault, setImportDefault] = React.useState(true)
      const [importMsg, setImportMsg] = React.useState('')
      const skinAudioRef = React.useRef(null)
      const [skinPlayingId, setSkinPlayingId] = React.useState('')
      /* ⭐ 2026-11-07 语音重设计：「语音档案」概念删除（形象卡的声音下拉直接用音色）。
       *   这里只剩「获取模型」拿回来的第三方/本地模型列表。 */
      const [voiceModels, setVoiceModels] = React.useState([])

      /* 双桌宠名册：两只各自绑形象/人格/语音 + 脱口秀/双口 + 相声角色绑定。 */
      const [cast, setCast] = React.useState(null)
      const [castMsg, setCastMsg] = React.useState('')
      const [visionBusy, setVisionBusy] = React.useState(false)
      /* ⭐ 工具服务状态（2026-10-31）：/pet/diag 里的 mcp（探活结论） */
      const [svc, setSvc] = React.useState(null)
      /* ⭐ 视觉授权/预算读**专属状态接口**（vision-settings.json）——
       *  不能读 /config：那 four 个键只是兼容镜像，权威值在视觉自己的存储里
       *  （真机踩过：主配置里的开关被别的写入方抹掉）。 */
      const [vs, setVs] = React.useState(null)
      /* ⭐ 2026-11-01 阶段 0：实验预览区的小小鱼体验入口（复用现有接口，不新增后端） */
      const [taskDraft, setTaskDraft] = React.useState('')
      const [taskReply, setTaskReply] = React.useState('')
      const [minnowPreviewUntil, setMinnowPreviewUntil] = React.useState(0)
      /* ⭐ 2026-11-01 阶段 1：游戏专区状态 + 当前游戏档案 */
      const [gameState, setGameState] = React.useState(null)
      const [gameProfile, setGameProfile] = React.useState(null)
      const [gameProfileRev, setGameProfileRev] = React.useState(0)
      /* ⭐ 2026-11-07 自定义小鱼（人格/口吻，不含形象和声音）。 */
      const [customPersona, setCustomPersona] = React.useState(null)
      const [customDraft, setCustomDraft] = React.useState(null)
      const [customOpen, setCustomOpen] = React.useState(false)
      const [customMsg, setCustomMsg] = React.useState('')
      /* ⭐⭐ 2026-11-10 多自定义人格（主人：「是不是可以自定义多个？」）
       *   customList = 后端返回的全部自定义人格（含 id / name / 13 个字段）
       *   customEditId = 正在编辑哪一个（空串 = 新建）
       *   ⚠️ 放在 memory/hands/persona 之前没关系（它们是后面才加的），
       *      但**不要再插到 memory 之后**——panel-render-check 用固定 hook 下标。 */
      const [customList, setCustomList] = React.useState([])
      const [customMax, setCustomMax] = React.useState(20)
      const [customEditId, setCustomEditId] = React.useState('')
      /* ⭐ 2026-11-08 她的长期记忆：面板只读展示 + 删除单条。
       *   ⚠️ 放在所有既有 state 的最后：panel-render-check 用固定 hook 下标
       *   注入假数据，插在中间会把后面所有种子值顶偏（踩过）。 */
      const [memory, setMemory] = React.useState(null)
      const [memoryMsg, setMemoryMsg] = React.useState('')
      /* ⭐ 2026-11-08 第一阶段：她能帮你动手（一个开关，不做权限矩阵）。
       *   ⚠️ 同样放在最后，别插到中间去（panel-render-check 的种子下标会偏）。 */
      const [hands, setHands] = React.useState(null)
      /* ⭐ 2026-11-09 P1：人格档案（她怎么叫你 / 她叫什么）。同样放最后。 */
      const [persona, setPersona] = React.useState(null)
      const [personaDraft, setPersonaDraft] = React.useState(null)
      /* ⭐ 2026-11-11：视觉模型单独指定（留空 = 跟随当前对话模型）。
       *  ⚠️ 必须放在所有既有 state 的最后：panel-render-check 用固定 hook 下标。 */
      const [visionModelDraft, setVisionModelDraft] = React.useState('')
      /* ⭐ 2026-11-11 主人：「视觉模型要可以自己选，像下拉菜单一样，不同机器的都不同」。
       *   所以选项必须**现问后端**（本机注册表里有什么就列什么），
       *   不能在代码里写死任何 provider/model。同样放在所有 state 的最后。 */
      const [visionModels, setVisionModels] = React.useState(null)
      const [visionShowAll, setVisionShowAll] = React.useState(false)
      /* ⭐ 2026-11-17「环境配置」页：环境检查结果 / 检查中 / 错误提示。
       *  ⚠️ 放在所有既有 state 最后（panel-render-check 用固定下标注入种子）。 */
      const [env, setEnv] = React.useState(null)
      const [envBusy, setEnvBusy] = React.useState('')
      const [envMsg, setEnvMsg] = React.useState('')
      /* 环境页安装进度 / 演示状态：只影响这一页，不写配置、不碰真实系统。 */
      const [envInstall, setEnvInstall] = React.useState({ running: false, current: '', done: {}, failed: {} })
      const [envDemo, setEnvDemo] = React.useState(false)
      const [envDemoStep, setEnvDemoStep] = React.useState(0)
      const [envDemoBusy, setEnvDemoBusy] = React.useState(false)
      const [envDemoDone, setEnvDemoDone] = React.useState(false)

      const pull = async () => {
        try {
          const [s, c, v, d, g, vc, cs, sk, ca, cp, mem, hd, pers, cl, vm] = await Promise.all([
            jget('/state'), jget('/config'),
            jget('/pet/vision/state').catch(() => null),
            jget('/pet/diag').catch(() => null),
            jget('/pet/game/state').catch(() => null),
            jget('/pet/voice/store').catch(() => null),
            jget('/pet/crosstalk/state').catch(() => null),
            jget('/pet/skin/list').catch(() => null),
            jget('/pet/cast/state').catch(() => null),
            jget('/pet/persona/custom').catch(() => null),
            jget('/pet/memory/state').catch(() => null),
            jget('/pet/hands/state').catch(() => null),
            jget('/pet/persona').catch(() => null),
            jget('/pet/persona/custom/list').catch(() => null),
            jget('/pet/vision/models').catch(() => null),
          ])
          if (s && s.ok) setSt(s)
          if (c && c.config) setCfg(c.config)
          if (v && v.ok) setVs(v)
          if (g && g.ok) setGameState(g)
          if (vc && vc.ok) setVoiceCfg(vc)
          if (cs && cs.ok) setCt(cs)
          if (sk && sk.ok) setSkins(sk)
          if (ca && ca.ok) setCast(ca)
          if (cp && cp.ok) setCustomPersona(cp.persona)
          if (mem && mem.ok) setMemory(mem)
          if (hd && hd.ok) setHands(hd)
          if (pers && pers.ok) setPersona(pers)
          if (vm && vm.ok && Array.isArray(vm.groups)) setVisionModels(vm)
          if (cl && cl.ok) {
            setCustomList(Array.isArray(cl.personas) ? cl.personas : [])
            if (Number.isFinite(Number(cl.max)) && Number(cl.max) > 0) setCustomMax(Number(cl.max))
          }
          setSvc(d && d.mcp ? d.mcp : null)
        } catch (e) { setMsg('读取失败：' + String(e && e.message)) }
      }
      /** ⭐ 环境配置：只在打开这一页时做一次完整检查，不参与 8 秒轮询。 */
      const loadEnv = async (force = false) => {
        if (envBusy && !force) return
        setEnvBusy('env-check'); setEnvMsg('')
        try {
          const r = await jget('/pet/env/check')
          if (r && r.ok) setEnv(r)
          else setEnvMsg('检查没完成：' + String((r && r.error) || '后端没回话'))
        } catch (e) {
          setEnvMsg('检查没完成：' + String((e && e.message) || e))
        } finally { setEnvBusy('') }
      }
      /** 一键安装：逐项安装能自动装的缺失项；驱动/素材等手动项由行内引导处理。
       *  逐项请求是为了让面板能显示“现在装到哪一项”，不是等全部跑完才动。 */
      const installEnv = async () => {
        if (envBusy) return
        const list = (env && Array.isArray(env.items) ? env.items : [])
          .filter((x) => !x.ok && x.auto).map((x) => x.id)
        if (!list.length) { setEnvMsg('当前没有可自动安装的项目'); return }
        setEnvBusy('install'); setEnvMsg('正在安装缺少的环境…')
        const done = {}
        const failed = {}
        for (const id of list) {
          setEnvInstall({ running: true, current: id, done: { ...done }, failed: { ...failed } })
          try {
            const r = await jpost('/pet/env/install', { ids: [id] })
            const one = r && Array.isArray(r.results) ? r.results.find((x) => x && x.id === id) : null
            if (r && r.ok && one && one.ok && !one.skipped) done[id] = true
            else failed[id] = String((one && one.error) || (r && r.error) || '安装没有完成')
          } catch (e) {
            failed[id] = String((e && e.message) || e)
          }
          setEnvInstall({ running: true, current: id, done: { ...done }, failed: { ...failed } })
        }
        const fails = Object.keys(failed)
        setEnvBusy('')
        setEnvInstall({ running: false, current: '', done, failed })
        setEnvMsg(fails.length
          ? '有几项没装上：' + fails.join('、') + '；下面有手动引导'
          : '安装完成，正在重新检查…')
        await loadEnv(true)
      }
      /* 演示模式：本地假进度，不调 /pet/env/install，不碰电脑任何东西。 */
      const startEnvDemo = () => {
        setEnvDemo(true); setEnvDemoStep(0); setEnvDemoBusy(false); setEnvDemoDone(false); setEnvMsg('')
      }
      const stopEnvDemo = () => {
        setEnvDemo(false); setEnvDemoStep(0); setEnvDemoBusy(false); setEnvDemoDone(false); setEnvMsg('')
      }
      const runEnvDemo = () => {
        if (envDemoBusy) return
        setEnvDemoBusy(true); setEnvDemoStep(0); setEnvDemoDone(false); setEnvMsg('')
        const ids = ['webview2', 'host']
        ids.forEach((id, i) => {
          setTimeout(() => {
            setEnvDemoStep(i + 1)
            if (i === ids.length - 1) {
              setTimeout(() => {
                setEnvDemoBusy(false); setEnvDemoDone(true)
                setEnvMsg('演示完成；没有改动你的电脑')
              }, 700)
            }
          }, 700 * (i + 1))
        })
      }
      React.useEffect(() => {
        pull()
        const t = setInterval(pull, 8_000)
        return () => clearInterval(t)
      }, [])
      /* 第一次进入「环境配置」时自动查一次；之后切回来复用缓存，避免每次进入都
       * 重新跑 Python / ffmpeg / PowerShell。环境变了用户点「重新检查」即可。 */
      React.useEffect(() => {
        if (tab === 'start' && !env) loadEnv()
      }, [tab, env])
      /* 第一次读到语音设置时填草稿；之后用户正在编辑就不覆盖。 */
      React.useEffect(() => {
        if (voiceCfg && !voiceDraft) setVoiceDraft({ ...voiceCfg })
      }, [voiceCfg, voiceDraft])
      /* 第一次读到自定义人格时填草稿。 */
      React.useEffect(() => {
        if (customPersona && !customDraft) setCustomDraft({ ...customPersona })
      }, [customPersona, customDraft])
      /* 当前游戏变了才拉完整档案，避免每 8 秒把整份记忆传一遍 */
      const gameCurrentId = gameState && gameState.current ? gameState.current.id : ''
      React.useEffect(() => {
        let alive = true
        if (!gameCurrentId) { setGameProfile(null); return () => { alive = false } }
        jget('/pet/game/profile?id=' + encodeURIComponent(gameCurrentId))
          .then((r) => { if (alive && r && r.ok) setGameProfile(r.profile) })
          .catch(() => { })
        return () => { alive = false }
      }, [gameCurrentId, gameProfileRev])

      /* 状态桥在跑时，1 秒拉一次实时状态（页面其它部分仍 8 秒一次）。 */
      const bridgeOn = Boolean(gameState && gameState.bridgeLive
        && ['active', 'inactive', 'starting'].includes(gameState.bridgeLive.status))
      React.useEffect(() => {
        if (!bridgeOn) return undefined
        const t = setInterval(() => {
          jget('/pet/game/state')
            .then((r) => { if (r && r.ok) setGameState(r) })
            .catch(() => { })
        }, 1000)
        return () => clearInterval(t)
      }, [bridgeOn])

      const gamePost = async (path, body) => {
        try { return await jpost(path, body) } catch (e) { return { ok: false, error: String((e && e.message) || e) } }
      }
      const gameRefresh = async () => {
        await pull()
        setGameProfileRev((v) => v + 1)
      }

      /** 断开状态桥的本地读屏进程（游戏退出后也可手动断）。 */
      const stopBridge = async () => {
        if (busy) return
        setBusy('bridge-stop'); setMsg('')
        try {
          const r = await gamePost('/pet/game/bridge/stop', {})
          if (!r || !r.ok) setMsg('断开失败：' + String((r && r.error) || '未知原因'))
          else setMsg('状态桥已断开')
          await gameRefresh()
        } catch (e) {
          setMsg('断开失败：' + String((e && e.message) || e))
        } finally { setBusy('') }
      }

      /** ⭐ 一键准备状态桥：只按一次；游戏在后台就排队，切回游戏后自动跑。 */
      const prepareGame = async (id) => {
        if (busy) return
        setBusy('prepare'); setMsg('')
        try {
          const r = await gamePost('/pet/game/prepare', { id })
          const b = r && (r.bridge || r.optimization)
          if (!r || !r.ok) {
            setMsg('准备失败：' + String((r && r.error) || '未知原因'))
          } else if (b && b.status === 'ready') {
            const fs = (b.fields || []).map((x) => ({
              time: '时间', health: '血量', hunger: '饥饿', sanity: '理智',
              resources: '资源', minimap: '小地图', objective: '任务', ammo: '弹药',
            }[x] || x))
            setMsg((r.queued ? '已用预设桥；切回游戏后自动细化：' : '状态桥已就绪：') + (fs.length ? fs.join(' / ') : '已就绪'))
          } else if (r.queued || r.status === 'needs_launch') {
            setMsg('已排队：切回游戏后自动准备状态桥')
          } else if (b && b.status === 'chat_only') {
            setMsg('没找到可读状态：这个游戏先陪聊')
          } else {
            setMsg('已处理')
          }
          await gameRefresh()
        } catch (e) {
          setMsg('准备失败：' + String((e && e.message) || e))
        } finally { setBusy('') }
      }

      /** ⭐ 2026-11-30 主人：并排按钮保存时整组变灰 —— 那是「保存中锁住整组按钮」的视觉。
       *  改成不锁按钮：保存请求排队 + 合并。队列最多留一条待存批次，新点击并进批次
       *  （同字段后点覆盖先点）；一批次落盘后立刻存下一批。
       *  连点一百次：实际只存最后一批，不堆积、不存乱、不变灰。
       *  返回的 Promise 在该次保存落盘时兑现（供少数需要等保存结果的调用方 await）。 */
      const patchBox = React.useRef({ flight: false, pending: null })
      const runPatchBatch = async (batch) => {
        patchBox.current.flight = true
        setBusy('patch')
        try {
          const r = await jpost('/config', batch.payload)
          if (!r || !r.ok) throw new Error((r && r.error) || '后端没有确认保存')
          if (r.config) setCfg(r.config)
          setMsg(batch.label || '已保存')
          await pull()
        } catch (e) { setMsg('保存失败：' + String((e && e.message) || e)) }
        finally { setBusy('') }
        batch.resolve()
        /* 批次落盘后立刻存排队里的下一批（这段同步执行，点击事件插不进来，不会并发） */
        patchBox.current.flight = false
        const next = patchBox.current.pending
        if (next) {
          patchBox.current.pending = null
          runPatchBatch(next)
        }
      }
      const patch = (p, label) => {
        const box = patchBox.current
        if (box.pending) {
          Object.assign(box.pending.payload, p)
          box.pending.label = label
          return box.pending.promise
        }
        const batch = { payload: Object.assign({}, p), label, promise: null }
        batch.promise = new Promise((resolve) => { batch.resolve = resolve })
        box.pending = batch
        if (!box.flight) {
          box.pending = null
          runPatchBatch(batch)
        }
        return batch.promise
      }
      /** 「叫她回来」：只清休息标记并拉起窗口；不改 petOn（退出才改总开关）。 */
      const wakePet = async () => {
        setBusy('wake')
        try {
          const r = await jpost('/show', {})
          if (!r || !r.ok) throw new Error((r && r.error) || '没有回应')
          setMsg('叫她回来了')
          await pull()
        } catch (e) { setMsg('叫不回来：' + String((e && e.message) || e)) }
        finally { setBusy('') }
      }
      /** Windows 首发：第一次装好后，窗口宿主还没编译时，面板里直接一键编译。
       *  命令固定在后台脚本里，用户不碰 PowerShell；Mac/Linux 后端会明确拒绝。 */
      const buildHost = async () => {
        setBusy('host-build')
        setMsg('正在编译窗口宿主…第一次可能要下载依赖，等一两分钟')
        try {
          const r = await jpost('/pet/host/build', {})
          if (!r || !r.ok) throw new Error((r && r.error) || '编译没有成功')
          setMsg('窗口宿主编译好了，正在叫她出来…')
          await pull()
          if (tab === 'start') loadEnv()
        } catch (e) { setMsg('宿主编译没成功：' + String((e && e.message) || e)) }
        finally { setBusy('') }
      }
      /** 总开关打开时也清一次休息标记，避免旧 pet-hide 残留把她卡在休息状态。 */
      const setPetOn = async (on) => {
        /* 只有“休息中”才清 hide 标记；普通开关不调 /show，避免每次开都重置她拖好的位置。 */
        if (on && st && st.hidden) { try { await jpost('/show', {}) } catch { /* 下面 patch 仍会尝试拉起 */ } }
        await patch({ petOn: on }, on ? '她回来了' : '她下班了（退出）')
      }
      /** ⭐ 记忆库：删一条（只删记忆，不影响日记原文）。 */
      const memoryDelete = async (id) => {
        if (!id) return
        setMemoryMsg('删除中…')
        try {
          const r = await jpost('/pet/memory/delete', { id })
          if (!r || !r.ok) throw new Error((r && r.error) || '删除失败')
          setMemoryMsg('已删掉这条记忆')
          await pull()
        } catch (e) { setMemoryMsg('删除失败：' + String((e && e.message) || e)) }
      }
      /** ⭐ 她说记错了：保留链条、同一主题以后还能再记对的（跟删除分开）。 */
      const memoryWrong = async (id) => {
        if (!id) return
        setMemoryMsg('改着呢…')
        try {
          const r = await jpost('/pet/memory/wrong', { id })
          if (!r || !r.ok) throw new Error((r && r.error) || '没改成')
          setMemoryMsg('她说记住了，这条已经不算数')
          await pull()
        } catch (e) { setMemoryMsg('没改成：' + String((e && e.message) || e)) }
      }
      /** ⭐ 2026-11-10 自定义人格（多人格版）：保存。
       *  · customEditId 为空 = 新建（后端分配 id）
       *  · 有值 = 覆盖那一个
       *  保存后自动切到它 —— 主人改完立刻想看见效果，不该还要再点一次。
       */
      const saveCustomPersona = async () => {
        setBusy('custom')
        setCustomMsg('保存中…')
        try {
          const r = await jpost('/pet/persona/custom/save', { ...(customDraft || {}), id: customEditId || '' })
          if (!r || !r.ok) throw new Error((r && r.error) || '后端没有确认保存')
          setCustomMsg('已保存')
          setCustomEditId(r.id)
          setCustomPersona(r.persona)
          setCustomDraft({ ...r.persona })
          /* 保存完立刻切过去 —— 不然主人改了半天，屏幕上的她还是上一个人 */
          if (cfg && cfg.petPersona !== r.id) await patch({ petPersona: r.id }, '已切到「' + (r.persona.name || r.id) + '」')
          await pull()
        } catch (e) { setCustomMsg('保存失败：' + String((e && e.message) || e)) }
        finally { setBusy('') }
      }
      /** 新建一个空白人格（不立刻落盘，先给主人填）。 */
      const newCustomPersona = () => {
        if (customList.length >= customMax) {
          setCustomMsg(`最多 ${customMax} 个自定义人格 —— 先删掉一个再新建。`)
          return
        }
        setCustomEditId('')
        setCustomDraft({
          name: '', mbti: '', desc: '', chatStyle: '',
          tone: 'gentle', tempo: 'normal', chattiness: 0.5, questionRate: 0.12,
          catchphrases: [], judgeMode: false,
          emotionExposure: 0.7, smileTendency: 0.5, taboo: '',
        })
        setCustomOpen(true)
        setCustomMsg('')
      }
      /** 编辑一个已有人格。 */
      const editCustomPersona = (id) => {
        const hit = customList.find((x) => x && x.id === id)
        setCustomEditId(id)
        setCustomDraft(hit ? { ...hit } : { ...(customPersona || {}) })
        setCustomOpen(true)
        setCustomMsg('')
      }
      /** 复制一个已有人格（含内置 5 个）—— "从模板改"比"从空白填"快得多。 */
      const copyCustomPersona = async (fromId) => {
        if (customList.length >= customMax) {
          setCustomMsg(`最多 ${customMax} 个自定义人格 —— 先删掉一个再复制。`)
          return
        }
        setBusy('custom')
        try {
          /* 内置人格没有 custom 记录，用它的 name/desc/mbti 起一个草稿 */
          const card = (skins && skins.personaCards || []).find((c) => c && c.id === fromId)
          const src = customList.find((x) => x && x.id === fromId)
          setCustomEditId('')
          setCustomDraft(src
            ? { ...src, id: '', name: (src.name || '') + ' 副本' }
            : {
              name: (card && card.short ? card.short : fromId) + ' 副本',
              mbti: (card && card.mbti) || '',
              desc: (card && card.desc) || '',
              chatStyle: '',
              tone: 'gentle', tempo: 'normal', chattiness: 0.5, questionRate: 0.12,
              catchphrases: [], judgeMode: false,
              emotionExposure: 0.7, smileTendency: 0.5, taboo: '',
            })
          setCustomOpen(true)
          setCustomMsg('已复制成新人格，改完点「保存」')
        } finally { setBusy('') }
      }
      /** 删一个自定义人格。 */
      const deleteCustomPersona = async (id) => {
        setBusy('custom')
        try {
          const r = await jpost('/pet/persona/custom/delete', { id })
          if (!r || !r.ok) throw new Error((r && r.error) || '后端没有确认删除')
          setCustomMsg('已删掉')
          if (customEditId === id) { setCustomEditId(''); setCustomDraft(null); setCustomOpen(false) }
          await pull()
        } catch (e) { setCustomMsg('删除失败：' + String((e && e.message) || e)) }
        finally { setBusy('') }
      }
      /* 🔴 2026-11-10 主人令：删掉「导出 / 导入人格」。
       *   你没要过"分享给别人"，这两个按钮和它们的两个函数一起撤掉。
       *   （后端接口保留，不影响已有数据；只是面板上不再有入口。） */

      /** 相声模式设置（独立存储；只读素材，不发任何评论/私信）。 */
      const ctConfig = async (p) => {
        try {
          const r = await jpost('/pet/crosstalk/config', p)
          if (!r || !r.ok) throw new Error((r && r.error) || '后端没有确认保存')
          setCt(r)
          setCtMsg('已保存')
        } catch (e) { setCtMsg('保存失败：' + String((e && e.message) || e)) }
      }
      const ctPerform = async () => {
        if (busy === 'crosstalk') return
        setBusy('crosstalk'); setCtMsg('正在翻素材、编段子…')
        try {
          const style = (cast && cast.cast && cast.cast.crosstalk && cast.cast.crosstalk.style) || 'solo'
          const r = await jpost('/pet/crosstalk/perform', { style })
          if (!r || !r.ok) setCtMsg('没讲成：' + String((r && r.error) || '未知原因'))
          else setCtMsg(`开讲：${r.title}（${(r.beats || []).length} 段，语音完一段滚下一段）`)
          pull()
        } catch (e) { setCtMsg('没讲成：' + String((e && e.message) || e)) }
        finally { setBusy('') }
      }
      const ctStop = async () => {
        try {
          const r = await jpost('/pet/crosstalk/stop', {})
          setCtMsg(r && r.ok ? '停下了' : '没停成')
          pull()
        } catch (e) { setCtMsg('没停成：' + String((e && e.message) || e)) }
      }
      /** 双桌宠名册：模式 / 两只绑定 / 角色语音，一次回灌完整 castPayload。 */
      const castConfig = async (p) => {
        try {
          const r = await jpost('/pet/cast/config', p)
          if (!r || !r.ok) throw new Error((r && r.error) || '后端没有确认保存')
          setCast(r)
          if (r.cast && r.cast.bindings) setSkins((prev) => (prev ? { ...prev, bindings: r.cast.bindings } : prev))
          setCastMsg('已保存')
          return true
        } catch (e) { setCastMsg('保存失败：' + String((e && e.message) || e)); return false }
      }

      /** 桌宠形象：导入 / 改名 / 卡片设置 / 删除。
       *  ⚠️ 导入走原始二进制（.dshpet 或 PSD 动辄 10MB），不能走 jpost 的 JSON 通道。 */
      const skinImport = async (file, name = '') => {
        const isPsd = /\.psd$/i.test(String(file.name || ''))
        setSkinMsg('正在导入 ' + file.name + '…')
        try {
          const url = isPsd
            ? API + '/pet/skin/import-psd?name=' + encodeURIComponent(name || String(file.name || '').replace(/\.psd$/i, ''))
            : API + '/pet/skin/import'
          const r = await fetch(url, {
            method: 'POST', credentials: 'same-origin',
            headers: { 'content-type': 'application/octet-stream' },
            body: file,
          })
          const j = await r.json()
          if (!j.ok) throw new Error(j.error || '后端没有确认导入')
          let thumbNote = ''
          if (isPsd) {
            try {
              const thumb = await makePsdThumb(file)
              if (thumb) {
                const pr = await fetch(API + '/pet/skin/preview?id=' + encodeURIComponent(j.skin.id), {
                  method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'image/png' }, body: thumb,
                })
                if (!pr.ok) throw new Error('预览图没存上')
              } else {
                /* 全透明 = 这套 PSD 里没有可见像素。宁可不给图，也不给空白图。 */
                thumbNote = '（这套 PSD 里没找到可见像素，卡片会显示「无预览」）'
              }
            } catch (e) {
              /* 🔴 2026-11-07：以前这里静默吞掉，主人只看到一张空白卡。
               *   现在如实说"缩略图没生成"，并说明不影响使用。 */
              thumbNote = '（缩略图没生成：' + String((e && e.message) || e) + '；不影响她使用这套形象）'
            }
          }
          setSkinMsg('导入好了：' + (name || j.skin.name) + thumbNote)
          return j.skin
        } catch (e) {
          setSkinMsg('导入失败：' + String((e && e.message) || e))
          return null
        }
      }
      const skinRename = async (id, name) => {
        try {
          const r = await jpost('/pet/skin/rename', { id, name })
          if (!r || !r.ok) throw new Error((r && r.error) || '后端没有确认')
          setSkins(r); setSkinMsg('名字改好了')
        } catch (e) { setSkinMsg('改名失败：' + String((e && e.message) || e)) }
      }
      const skinSettings = async (id, patch) => {
        try {
          const r = await jpost('/pet/skin/settings', { id, ...patch })
          if (!r || !r.ok) throw new Error((r && r.error) || '后端没有确认')
          setSkins(r); setSkinMsg('卡片设置已保存')
        } catch (e) { setSkinMsg('保存失败：' + String((e && e.message) || e)) }
      }
      /** 卡片上的「使用」：把这张设成当前人格正在用的形象。
       *  - 全局模式：改默认卡；
       *  - 按模式设置：只改当前人格那一行，不动别的人格；
       *  - 声音/动作/表情设置完全不动。 */
      const skinUse = async (s) => {
        const label = String((s && s.name) || '这张形象')
        setSkinMsg('正在换成「' + label + '」…')
        try {
          const r = await jpost('/pet/skin/use', { id: s.id })
          if (!r || !r.ok) throw new Error((r && r.error) || '后端没有确认')
          const b = (skins && skins.bindings) || {}
          const patch = b.mode === 'custom'
            ? { personas: { [(cfg && cfg.petPersona) || 'infp']: s.id } }
            : { defaultSkinId: s.id }
          const saved = await castConfig({ bindings: patch })
          if (!saved) throw new Error('绑定没保存上')
          await pull()
          setSkinMsg('换好了：' + label)
          return true
        } catch (e) {
          setSkinMsg('没换成：' + String((e && e.message) || e))
          return false
        }
      }
      /** 🔴 2026-11-07：给一张**已经有问题**的卡补缩略图（不用她重新导入）。
       *  从服务器取回这套形象自己的 model.psd，用图层压平重新画一张。
       *  为什么能修：空白缩略图不是 PSD 坏了，是当初画缩略图的方法用错了
       *  （拿 PSD 的合成图，而 AI 拆图导出的 PSD 合成图是全透明的）。 */
      const repairThumb = async (id) => {
        try {
          setSkinMsg('正在给这张卡补缩略图…')
          const resp = await fetch(API + '/pet/skin/asset/' + encodeURIComponent(id) + '/model.psd', { credentials: 'same-origin' })
          if (!resp.ok) throw new Error('取不到这套形象的 PSD')
          const buf = await resp.arrayBuffer()
          const ag = await loadAgPsd()
          const Rigger = await loadRigger()
          const psd = ag.readPsd(new Uint8Array(buf), {
            useImageData: true, skipThumbnail: true,
            skipCompositeImageData: true, skipLayerImageData: false,
          })
          const blob = await flatToThumbBlob(Rigger.flattenPsdToImg(psd))
          if (!blob) throw new Error('这套 PSD 里没有可见像素')
          const pr = await fetch(API + '/pet/skin/preview?id=' + encodeURIComponent(id), {
            method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'image/png' }, body: blob,
          })
          if (!pr.ok) throw new Error('缩略图没存上')
          setSkinMsg('缩略图补好了')
          await pull()
        } catch (e) { setSkinMsg('补缩略图失败：' + String((e && e.message) || e)) }
      }
      /* ⭐⭐ 2026-11-07：试听改成问后端"这张卡**实际**会用哪个声音"。
       *   以前试听在前端自己找档案、运行时在后端解析 ⇒ 两套逻辑会分叉
       *   （内置小鱼的声音被忽略时，试听听到的和实际发出来的不是一个声）。
       *   ⇒ 现在两边走同一份解析，试听**不可能**和实际不一致。 */
      const skinVoicePreview = async (s) => {
        try { skinAudioRef.current?.pause?.() } catch { }
        let r = null
        try {
          r = await jget('/pet/skin/voice/resolve?id=' + encodeURIComponent(s.id))
        } catch (e) {
          setSkinMsg('没问出这张卡的声音：' + String((e && e.message) || e))
          return
        }
        if (!r || !r.ok) { setSkinMsg('没问出这张卡的声音：' + ((r && r.error) || '后端没回话')); return }
        const q = new URLSearchParams({
          text: r.sample || '你好呀，我是小鱼～',
          voice: r.voice || (voiceCfg && voiceCfg.voice) || (cfg && cfg.petVoiceName) || '',
          provider: r.provider || 'edge',
          pitch: r.pitch || '+0Hz',
          rate: r.rate || '+0%',
        })
        try {
          /* ⭐⭐ 2026-11-07：试听改成 fetch + blob。
           *   原来用 `new Audio(url)` —— 后端合成失败时返回的是 **JSON 错误**，
           *   Audio 解码失败只抛一个泛泛的 DOMException，**后端给的真原因被丢掉**，
           *   主人只看到"试听没出声：NotSupportedError…"，完全不知道是
           *   "没装语音环境"还是"网络不通"还是"音色不对"。
           *   （桌宠页面 pet.js 那侧是检查 content-type 的 ⇒ 两边不一致。）
           *   ⇒ 现在跟 pet.js 一样：先看 content-type，是 JSON 就把真原因抛出来。 */
          const resp = await fetch(API + '/pet/tts?' + q.toString(), { credentials: 'same-origin' })
          const ct = (resp.headers.get('content-type') || '').toLowerCase()
          if (ct.indexOf('json') >= 0) {
            const j = await resp.json().catch(() => ({}))
            throw new Error((j && j.error) ? String(j.error) : '合成失败（后端没给原因）')
          }
          const blob = await resp.blob()
          if (!blob || blob.size < 800) throw new Error('合成出来是空的')
          const url = URL.createObjectURL(blob)
          const a = new Audio(url)
          skinAudioRef.current = a
          a.onended = () => {
            if (skinAudioRef.current === a) {
              skinAudioRef.current = null
              setSkinPlayingId('')
            }
            try { URL.revokeObjectURL(url) } catch { }
          }
          await a.play()
          setSkinPlayingId(s.id)
          setSkinMsg('正在试听「' + (s.name || '这张卡') + '」'
            + (r.usingGlobal ? '（这张卡没单独绑声音 ⇒ 试听的是全局声音，跟她实际发声一致）' : '（' + (r.profileName || r.voice) + '）'))
        } catch (e) { setSkinMsg('试听没出声：' + String((e && e.message) || e)) }
      }
      const skinVoiceStop = async () => {
        try { skinAudioRef.current?.pause?.(); skinAudioRef.current = null } catch { }
        setSkinPlayingId('')
        try { await jpost('/pet/voice/preview/stop', {}) } catch { }
        setSkinMsg('停下了')
      }
      const skinRemove = async (id) => {
        try {
          const r = await jpost('/pet/skin/delete', { id })
          if (!r || !r.ok) throw new Error((r && r.error) || '后端没有确认')
          setSkinMsg('删掉了；如果删的是默认卡，会自动回内置小鱼兜底')
          await pull()
        } catch (e) { setSkinMsg('没删成：' + String((e && e.message) || e)) }
      }

      /* withMissing 已提到工厂作用域（BindingPanel 也要用）—— 见文件上方。 */

      /** 保存语音输出设置；Key 可以留空 = 保持原值，只有“清除”才真的删。 */
      const saveVoice = async (patch = null) => {
        const vd = patch ? { ...(voiceDraft || voiceCfg || {}), ...patch } : voiceDraft
        if (!vd) return
        setVoiceBusy('save'); setVoiceTry('')
        try {
          const r = await jpost('/pet/voice/store', {
            provider: vd.provider,
            voice: vd.voice,
            language: vd.language,
            rate: vd.rate,
            pitch: vd.pitch,
            apiBase: vd.apiBase,
            model: vd.model,
            systemVoice: vd.systemVoice,
            ...(vd.clearKey ? { clearKey: true } : {}),
            ...(vd.apiKey && String(vd.apiKey).trim() ? { apiKey: String(vd.apiKey).trim() } : {}),
          })
          if (!r || !r.ok) throw new Error((r && r.error) || '保存失败')
          setVoiceCfg(r)
          setVoiceDraft({ ...r, apiKey: '', clearKey: false })
          setVoiceTry('语音设置已保存')
          pull()
        } catch (e) { setVoiceTry(String((e && e.message) || e)) }
        finally { setVoiceBusy('') }
      }

      /** ⭐ 2026-11-07「可以获取模型」：问第三方/本地服务要模型清单，填进下拉。 */
      const fetchVoiceModels = async () => {
        const vd = voiceDraft || voiceCfg || {}
        setVoiceBusy('models'); setVoiceTry('')
        try {
          const r = await jget('/pet/voice/models?provider=' + encodeURIComponent(vd.provider || 'edge')
            + '&apiBase=' + encodeURIComponent(vd.apiBase || ''))
          if (!r || !r.ok) throw new Error((r && r.error) || '获取失败')
          const list = Array.isArray(r.models) ? r.models : []
          setVoiceModels(list)
          setVoiceTry(list.length ? `拿到 ${list.length} 个模型，选一个再保存` : '服务没返回模型列表')
        } catch (e) { setVoiceTry('获取模型失败：' + String((e && e.message) || e)) }
        finally { setVoiceBusy('') }
      }

      /** 试听：直接把一段语音放出来 —— 主人要判"她好不好听、嘴型对不对"，
       *  面板里没声音他就得去桌面盯着看，太费劲了。 */
      const tryVoice = async () => {
        setVoiceTry('合成中…')
        try { skinAudioRef.current?.pause?.(); skinAudioRef.current = null } catch { }
        try { await jpost('/pet/voice/preview/stop', {}) } catch { }
        try {
          const t0 = Date.now()
          const vd = voiceDraft || voiceCfg || {}
          const url = API + '/pet/tts?text=' + encodeURIComponent('主人主人，小鱼在啦')
            + '&provider=' + encodeURIComponent(vd.provider || 'edge')
            + '&voice=' + encodeURIComponent(vd.voice || ((cfg && cfg.petVoiceName) || ''))
            + (vd.rate ? '&rate=' + encodeURIComponent(vd.rate) : '')
            + (vd.pitch ? '&pitch=' + encodeURIComponent(vd.pitch) : '')
          const r = await fetch(url, { credentials: 'same-origin' })
          const ct = (r.headers.get('content-type') || '').toLowerCase()
          if (ct.indexOf('json') >= 0) {
            const j = await r.json().catch(() => ({}))
            setVoiceTry('没合成出来：' + String((j && j.error) || '未知'))
            return
          }
          const buf = await r.arrayBuffer()
          const ms = Date.now() - t0
          const ac = new (window.AudioContext || window.webkitAudioContext)()
          const audio = await ac.decodeAudioData(buf.slice(0))
          const src = ac.createBufferSource()
          src.buffer = audio
          src.connect(ac.destination)
          src.start(0)
          src.onended = () => { try { ac.close() } catch { /* 收摊 */ } }
          setVoiceTry(`放着了（合成 ${ms}ms，音频 ${Math.round(audio.duration * 1000)}ms，${buf.byteLength} 字节）`)
        } catch (e) {
          setVoiceTry(String((e && e.message) || e))
        }
      }

      /* ⭐ 真视觉：改授权/预算（走专门的接口，不混进 /config）
       * 2026-11-05：必须检查 r.ok；保存失败不许再显示「已保存」让开关回弹。 */
      const visionCfg = async (p, label) => {
        try {
          const r = await jpost('/pet/vision/config', p)
          if (!r || !r.ok) throw new Error((r && r.error) || '后端没有确认保存')
          setVs((prev) => ({
            ...(prev || {}),
            ok: true,
            ...(typeof r.on === 'boolean' ? { on: r.on } : {}),
            ...(typeof r.scenes === 'string' ? { scenes: r.scenes } : {}),
            ...(typeof r.model === 'string' ? { model: r.model } : {}),
            ...(r.allow ? { allow: { ...((prev && prev.allow) || {}), ...r.allow } } : {}),
          }))
          setMsg(label || '已保存')
          await pull()
          /* 🔴 2026-11-21 主人：「看屏幕为什么又跟之前一样，在DeepSeek里看什么桌宠跟自检报告」
           *   根因是打开「看屏幕」后这里会额外发一次 manual-activity 视觉请求，
           *   后端把模型返回的「主人在做什么」原样 say() 成她的碎碎念。
           *   ⇒ 打开开关只做授权，不再额外发这条会说话的看屏请求；
           *     常规看屏由 perceiver 自己按节奏跑，台词必须经过表达层。 */
        } catch (e) { setMsg('保存失败：' + String((e && e.message) || e)) }
      }
      /* ⭐ 2026-11-06：日记面板与桌面日记同源（/pet/thoughts），时间统一 24 小时制。
       *   以前读 /pet/diary（她说过的话）且用本地化时间字符串直接截前 5 位，
       *   12 小时制下 23:54 会显示成 11:54 —— 主人报的“时间不对”有它一份。 */
      const fmtDiaryTime = (at) => {
        const d = new Date(at)
        if (isNaN(d.getTime())) return ''
        const p = (n) => String(n).padStart(2, '0')
        return p(d.getHours()) + ':' + p(d.getMinutes())
      }
      const loadDiary = async () => {
        setBusy('diary')
        try {
          const r = await jget('/pet/thoughts')
          setDiary(r || { items: [] })
        } catch (e) { setMsg('日记读不到：' + String((e && e.message) || e)) }
        finally { setBusy('') }
      }

      /* ⭐ 2026-11-01 阶段 0：小小鱼「预览游一圈」。
       *   只复用现有 /pet/minnow 开关：本来关着就临时开 12 秒再关回去；
       *   本来开着就如实说她在外面，不乱动配置。**不执行任何电脑操作。** */
      const previewMinnow = async () => {
        if (busy === 'minnow-preview') return
        if (cfg && cfg.petOn === false) { setMsg('桌宠现在是关着的，先打开桌宠再叫小小鱼出来'); return }
        const wasOn = !cfg || cfg.petMinnow !== false
        if (wasOn) {
          setMsg('小小鱼本来就在桌宠旁边游着～想看她干活，就用下面的「试一个任务」')
          return
        }
        setBusy('minnow-preview')
        try {
          const r = await jpost('/pet/minnow', { on: true })
          if (!r || !r.ok) throw new Error((r && r.error) || '打开失败')
          setMinnowPreviewUntil(Date.now() + 12000)
          setMsg('小小鱼出来游一圈了～12 秒后自动恢复原样')
          setTimeout(async () => {
            try { await jpost('/pet/minnow', { on: false }); pull() } catch { /* 恢复失败下次面板刷新再对齐 */ }
            setMinnowPreviewUntil(0)
          }, 12000)
        } catch (e) { setMsg('叫她出来失败：' + String((e && e.message) || e)) }
        finally { setBusy('') }
      }

      /* ⭐ 2026-11-01 阶段 0：小小鱼「试一个任务」。
       *   只复用现有 POST /pet/task；不新增任务能力、不改任务机。 */
      const tryTask = async () => {
        const text = String(taskDraft || '').trim()
        if (!text) return
        setBusy('task-try')
        setTaskReply('')
        try {
          const r = await jpost('/pet/task', { text })
          setTaskReply(r && r.ok
            ? '任务已交给小小鱼：' + String(r.reply || '开始了')
            : '没接下来：' + String((r && r.error) || '未知原因'))
          pull()
        } catch (e) { setTaskReply('没接下来：' + String((e && e.message) || e)) }
        finally { setBusy('') }
      }

      /** 导入桌宠：支持一次选多张 PSD；名字默认取文件名，可当场改。 */
      const renderImportModal = () => {
        if (!importOpen) return null
        const updateName = (i, v) => setImportFiles((list) => list.map((x, j) => j === i ? { ...x, name: v } : x))
        const startImport = async () => {
          if (!importFiles.length) { setImportMsg('先选一个 PSD 或桌宠包'); return }
          let ok = 0, first = null
          for (let i = 0; i < importFiles.length; i++) {
            setImportMsg(`正在导入 ${i + 1} / ${importFiles.length}…`)
            const skin = await skinImport(importFiles[i].file, importFiles[i].name)
            if (skin) { ok += 1; if (!first) first = skin }
          }
          if (first && importDefault) {
            await castConfig({ bindings: { defaultSkinId: first.id, mode: 'global' } })
          }
          await pull()
          setImportMsg(`导入完成：${ok} / ${importFiles.length}`)
          if (ok) setTimeout(() => { setImportOpen(false); setImportMsg(''); setImportFiles([]) }, 800)
        }
        return h('div', { 'dp-modal': '', role: 'dialog', 'aria-modal': 'true' },
          h('div', { 'dp-modal-card': '' },
            h('div', { 'dp-modal-head': '' },
              h('div', { 'dp-title': '' }, '导入桌宠'),
              h('button', { 'dp-btn': '', 'data-size': 'sm', icon: I.x(), title: '关闭', 'aria-label': '关闭', onClick: () => setImportOpen(false) })),
            h('div', { 'dp-sub': '' }, '支持 PSD（可多选），也可以导入 .dshpet 包。名字默认取文件名，导入后还能改。'),
            h('label', { 'dp-btn': '', style: { cursor: 'pointer', alignSelf: 'flex-start' } }, I.folder(), '选择文件',
              h('input', {
                type: 'file', accept: '.psd,.dshpet', multiple: true, style: { display: 'none' },
                onChange: (e) => {
                  const picked = Array.from(e.target.files || []).map((f) => ({
                    file: f, name: String(f.name || '').replace(/\.(psd|dshpet)$/i, ''),
                  }))
                  setImportFiles(picked)
                  setImportMsg('')
                  e.target.value = ''
                },
              })),
            importFiles.length
              ? h('div', { 'dp-file-list': '' }, importFiles.map((it, i) =>
                h('div', { key: i, 'dp-import-item': '' },
                  h('span', { 'dp-import-file': '' }, it.file.name + ' · ' + Math.round(it.file.size / 1024) + ' KB'),
                  h('input', {
                    'dp-input': '', value: it.name,
                    onChange: (e) => updateName(i, e.target.value),
                    placeholder: '给这张形象起个名字',
                  }),
                  h('button', { 'dp-btn': '', 'data-size': 'sm', icon: I.trash(), onClick: () => setImportFiles((list) => list.filter((_, j) => j !== i)) }, '移除'))))
              : h('div', { 'dp-note': '' }, '还没有选择文件。'),
            h('label', { 'dp-check': '', style: { padding: '4px 0' } },
              h('input', { type: 'checkbox', checked: importDefault, onChange: (e) => setImportDefault(e.target.checked) }),
              '导入后把第一张设为默认卡'),
            importMsg ? h('div', { 'dp-note': '' }, importMsg) : null,
            h('div', { 'dp-row': '', style: { gap: '6px', paddingTop: '4px' } },
              h('button', { 'dp-btn': '', variant: 'primary', icon: I.upload(), onClick: startImport, disabled: !importFiles.length }, '开始导入')))
        )
      }

      /** 设计表情：在 Windows 默认浏览器打开独立网页窗口，不再塞进设置页 iframe。 */
      const openStudioWindow = async (id) => {
        try {
          const r = await jpost('/pet/studio/open', { skinId: id })
          if (r && r.ok) { setSkinMsg('设计台已在浏览器打开'); return }
          throw new Error((r && r.error) || '打开失败')
        } catch (e) {
          /* 后端打开失败（例如宿主没有 cmd/start）时，退回浏览器新窗口；
           * 这里只作为兜底，不再回退到 iframe。 */
          const url = new URL(API + '/pet/studio/?skin=' + encodeURIComponent(id), window.location.origin).href
          const w = window.open(url, 'deskpet-studio', 'popup=yes,width=1280,height=860,resizable=yes,scrollbars=yes')
          setSkinMsg(w ? '设计台已打开' : '浏览器拦了新窗口：请允许弹窗后重试')
        }
      }

      React.useEffect(() => { loadDiary().catch(() => {}) }, [])
      /* ⭐ 2026-11-10：品牌区抽成一个组件 —— 加载态和正常态**共用一份**，
         不许再像以前那样 h2+p 写两遍（改一处漏一处，先闪「桌宠」再变名字）。 */
      const PetHead = ({ name, sub, tone, toneText }) => h('div', { 'dp-brand': '' },
        h('div', { 'dp-brand-avatar': '' },
          /* 跟右键菜单头像同一个符号：一眼认出"这是她"。 */
          h0('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' },
            h0('path', { key: 'a', d: 'M3 12c3.5-4 7.5-6 11-6 3 0 5.5 1.6 7 4-1.5 2.4-4 4-7 4-3.5 0-7.5-2-11-6z' }),
            h0('circle', { key: 'b', cx: 16.4, cy: 10.2, r: .9, fill: 'currentColor', stroke: 'none' }),
            h0('path', { key: 'c', d: 'M3 12c1.6 1.2 2.4 2.8 2.6 4.6' }))),
        h('div', { 'dp-brand-main': '' },
          h('div', { 'dp-brand-title': '' },
            h('span', { 'dp-brand-kind': '' }, '桌宠'),
            h('span', { 'dp-brand-sep': '' }, '·'),
            h('span', { 'dp-brand-name': '' }, name)),
          h('div', { 'dp-brand-sub': '' }, sub)),
        h('span', { 'dp-brand-state': '', 'data-tone': tone }, toneText))
      if (!cfg) return h('div', { 'dp-page': '' },
        h(PetHead, { name: '小鱼', sub: '正在读取她的状态…', tone: 'off', toneText: '读取中' }),
        h('div', { 'dp-notice': '' }, msg || '正在读取设置…'))

      const personaName = ((st && st.personas) || []).find((p) => p.id === cfg.petPersona)?.name || cfg.petPersona
      /* ⭐ 2026-11-07 改1：声音的"人话上下文"（人格、它的声音、全局声音、目录）。
       *   「跟性格（治愈小鱼）：晓晓」这种话就是靠它算出来的。
       *   ⚠️ 人格名用**短名**（st 里是"INFP·治愈小鱼"，卡片里只要"治愈小鱼"）。 */
      const personaShort = (() => {
        const raw = String(personaName || '')
        const parts = raw.split(/[·・]/).map((x) => x.trim()).filter(Boolean)
        return parts.length > 1 ? parts[parts.length - 1] : (raw || '当前性格')
      })()
      const voiceCtx0 = {
        profiles: (skins && skins.voiceProfiles) || [],
        catalog: (voiceCfg && voiceCfg.voices) || [],
        persona: (cfg && cfg.petPersona) || 'infp',
        personaName: personaShort,
        personaVoices: (skins && skins.personaVoices) || {},
        globalVoiceName: (() => {
          const gid = (voiceCfg && voiceCfg.voice) || (cfg && cfg.petVoiceName) || ''
          const hit = ((voiceCfg && voiceCfg.voices) || []).find((v) => v && v.id === gid)
          return hit ? hit.name : (gid || '')
        })(),
      }
      const link = (st && st.link) || {}
      const alive = Boolean(st && st.window_alive)
      const petHidden = Boolean(st && st.hidden)
      /** 页签显隐：display:contents 保持原布局；非当前页签 display:none。 */
      const paneStyle = (id) => (tab === id ? undefined : { display: 'none' })

      return h('div', { 'dp-page': '' },
        h(PetHead, {
          name: String((persona && persona.profile && persona.profile.selfName) || '小鱼'),
          sub: cfg.petOn === false
            ? '她下班了 —— 打开开关就回来'
            : petHidden
              ? '已隐藏 —— 点「叫她回来」就出现'
              : '她浮在所有窗口之上，陪着你',
          tone: cfg.petOn === false ? 'off' : petHidden ? 'rest' : 'live',
          toneText: cfg.petOn === false ? '下班了' : petHidden ? '已隐藏' : '在桌面上',
        }),
        msg ? h('div', { 'dp-notice': '' }, msg) : null,

        /* ───── 2026-11-05：DSH 原生设置页签（标题下划线式，和「插件」页一致） ───── */
        h('div', { 'dp-tabs': '', role: 'tablist', 'aria-label': '桌宠设置页' },
          TABS.map((t) => h('button', {
            key: t.id,
            'dp-tab': '',
            role: 'tab',
            'aria-selected': tab === t.id ? 'true' : 'false',
            'data-on': tab === t.id ? '' : undefined,
            onClick: () => setTab(t.id),
          }, t.label))),
        renderImportModal(),

        /* ───── 🎮 游戏专区（2026-11-01 阶段 1：真正可用） ───── */
        h('div', { 'dp-pane': '', style: paneStyle('game') },
          h(GameZone, {
            game: gameState, profile: gameProfile,
            post: gamePost, refresh: gameRefresh, vision: vs,
            persona: persona,
            goSettings: () => setTab('settings'),
          })),

        /* ───── 🎬 电影专区：状态 + 总开关（认片/索引/预处理全自动） ───── */
        h('div', { 'dp-pane': '', style: paneStyle('movie') },
          h(MovieZone, { vision: vs, goSettings: () => setTab('settings') })),

        /* ───── ① 她活着吗（以下都是「桌宠设置」页签） ───── */
        h('div', { 'dp-pane': '', style: paneStyle('settings') },
        h('div', { 'dp-group': '' }, '她'),
        h('div', { 'dp-card': '' },
          h('div', { 'dp-row': '' },
            h('div', { 'dp-grow': '' },
              h('div', { 'dp-title': '' }, `桌宠 · ${personaName}`),
              h('div', { 'dp-sub': '' },
                cfg.petOn === false
                  ? '她下班了（退出）。打开开关，她就会重新回到屏幕。'
                  : petHidden
                    ? '已隐藏（窗口收起来了）。点下面的「叫她回来」，她马上回来。'
                    : alive
                      ? `她浮在桌面上（所有窗口之上）。状态：${STATE_HUMAN[link.state] || link.state || '未知'}`
                      : '开关是开的，但窗口进程没在跑 —— 下面会写为什么。')),
            h(Switch, {
              on: cfg.petOn !== false,
              onChange: setPetOn,
            })),
          /* 隐藏 ≠ 退出：隐藏时 petOn 仍开着，只是窗口收起。
             这里给一条明确的回来的路，不需要主人去猜总开关。 */
          (cfg.petOn !== false && petHidden)
            ? h('div', { 'dp-row': '', style: { marginTop: '4px' } },
              h('button', {
                'dp-btn': '', 'data-size': 'sm', icon: I.check(),
                disabled: busy === 'wake',
                onClick: wakePet,
              }, busy === 'wake' ? '叫她回来中…' : '叫她回来'))
            : null,

          /* ⚠️ 每一个"没在跑"的原因都要单独说清，不许只说"没在跑"
           * 🔴🔴 2026-11-07：原来只有 host_ok / asset_ok 两种。
           *   exe 在、素材在，但**进程起不来**（缺 .NET / WebView2 / 被杀软拦了）时，
           *   两个都是 true ⇒ 下面**一个字都不显示** ⇒
           *   主人对着承诺好的"下面会写为什么"等空气。
           *   ⇒ 现在补齐第三种：宿主自己报上来的故障原因。 */
          st && cfg.petOn !== false && !st.host_ok
            ? h('div', { 'dp-note': '' },
              h('div', {}, '窗口宿主还没编译（tools/pet-host/PetHost.exe 不在）。'),
              h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginTop: '6px' } },
                h('button', {
                  'dp-btn': '', 'data-size': 'sm', icon: I.refresh(),
                  disabled: busy === 'host-build',
                  onClick: buildHost,
                }, busy === 'host-build' ? '编译中…' : '一键编译窗口'),
                h('span', { 'dp-sub': '' }, '也可以手动跑：powershell -NoProfile -ExecutionPolicy Bypass -File tools\\pet-host\\build-host.ps1')))
            : null,
          st && cfg.petOn !== false && st.host_ok && st.host_fault
            ? h('div', { 'dp-note': '' },
              '窗口宿主起不来：' + String(st.host_fault))
            : null,
          st && cfg.petOn !== false && !petHidden && st.host_ok && !st.host_fault && !alive
            ? h('div', { 'dp-note': '' },
              '窗口宿主在，但进程没在跑（可能被系统或安全软件拦下了）。'
              + '看一眼 tools\\pet-host\\trace.txt 末尾就知道原因；也可以先把桌宠开关关掉再打开试一次。')
            : null,
          st && cfg.petOn !== false && !st.asset_ok
            ? h('div', { 'dp-note': '' },
              (skins && Array.isArray(skins.skins) && skins.skins.some((x) => !x.builtin))
                ? '形象库里有导入的形象，但没有一套可用：点列表里的「使用」换过去，或给形象绑定人格；也可能是这套包的 PSD 坏了（删掉重导）。'
                : '素材没装（assets/pet/sprite/manifest.json 不在）。点上面「导入桌宠」装一个 .dshpet 包（或 PSD 都行）；'
                  + '或按老办法从私有渠道拿素材后跑 python tools/pet-build.py（公开版只有构建脚本）。')
            : null,
          /* 🔴 2026-11-07：素材目录没了的卡（换机器只拷了 registry / 手工清理 / 杀软隔离）。
           *   以前：运行时照样用那个 id ⇒ 她悄悄变回默认小鱼，面板里又没有这张卡，
           *   主人完全不知道自己的素材去哪了。 */
          skins && Array.isArray(skins.missingSkins) && skins.missingSkins.length
            ? h('div', { 'dp-note': '' },
              '有 ' + skins.missingSkins.length + ' 张形象的素材不见了（'
              + skins.missingSkins.map((x) => x.name).join('、')
              + '）—— 文件夹被删了或没跟着拷过来。她已经改用内置小鱼；'
              + '想用回来，重新导入一份素材，或删掉这几张记录。')
            : null,
          /* 🔴 2026-11-07：家目录写不进去 ⇒ 设置会静默丢失（以前什么都不说）。 */
          st && st.state_dir_error
            ? h('div', { 'dp-note': '' }, '⚠️ ' + String(st.state_dir_error))
            : null,
          /* ⭐ 2026-11-07：情绪余温看得见（看小说恐怖段/听音乐激情处会被带动）。 */
          st && st.mood && st.mood.label && st.mood.label !== 'neutral'
            ? h('div', { 'dp-note': '' },
              '她现在的情绪：' + String((st.mood.style && st.mood.style.label) || st.mood.label)
              + (st.mood.scene === 'reading' ? '（在看小说/阅读）'
                : st.mood.scene === 'music' ? '（在听音乐）'
                  : st.mood.scene === 'video' ? '（在看视频）' : ''))
            : null,
          /* ⭐ 2026-11-09 整改：原「她的心」整组合并到这里 —— 她的状态/心情/称呼只在一张卡里。 */
          h('div', { 'dp-sub': '', style: { marginTop: '4px' } },
            '认识第 ' + (Number(st && st.heart && st.heart.daysKnown) || 1) + ' 天'),
          (st && st.heart && Array.isArray(st.heart.careNotes) && st.heart.careNotes.length)
            ? h('div', { 'dp-sub': '' }, '她记得：' + st.heart.careNotes.slice(0, 2).join('；'))
            : h('div', { 'dp-sub': '' }, '她还在慢慢记住你 —— 多跟她说说话。'),
          (st && st.emotion && st.emotion.brief)
            ? h('div', { 'dp-sub': '' }, String(st.emotion.brief))
            : null,
          /* 称呼是「她和你」之间最私密的一件事 —— 放在「她」这里，不藏到高级设置里。 */
          h('div', { 'dp-row': '', style: { marginTop: '8px' } },
            h('div', { 'dp-grow': '' },
              h('div', { 'dp-sub': '' },
                '全局默认：她叫你「' + String((persona && persona.profile && persona.profile.address) || '你')
                + '」 · 她叫「' + String((persona && persona.profile && persona.profile.selfName) || '小鱼') + '」')),
            h('button', {
              'dp-btn': '', title: '改全局默认称呼',
              onClick: () => setPersonaDraft({
                address: String((persona && persona.profile && persona.profile.address) || ''),
                selfName: String((persona && persona.profile && persona.profile.selfName) || '小鱼'),
              }),
            }, '改默认')),
          /* 当前这张形象卡单独设了叫法时，给一句提示，避免主人改了全局却没生效。 */
          (() => {
            const ac = skins && skins.activeCall
            if (!ac || (ac.addressSource !== 'skin' && ac.selfNameSource !== 'skin')) return null
            return h('div', { 'dp-sub': '', style: { marginTop: '4px' } },
              '当前形象「' + (ac.skinName || '这张') + '」单独用：她叫你「' + (ac.address || '你')
              + '」 · 她叫「' + (ac.selfName || '小鱼') + '」')
          })(),
          personaDraft
            ? h('div', { 'dp-sub': '', style: { marginTop: '2px' } },
              '这是全局默认；某张形象卡单独设了，就按那张卡来。')
            : null,
          personaDraft
            ? h('div', { 'dp-row': '', style: { marginTop: '6px' } },
              h('input', {
                'dp-input': '', value: personaDraft.address, placeholder: '她该怎么叫你',
                style: { width: '40%' },
                onChange: (e) => setPersonaDraft((d) => ({ ...(d || {}), address: e.target.value })),
              }),
              h('input', {
                'dp-input': '', value: personaDraft.selfName, placeholder: '她叫什么',
                style: { width: '30%' },
                onChange: (e) => setPersonaDraft((d) => ({ ...(d || {}), selfName: e.target.value })),
              }),
              /* ⭐ 2026-11-10：去掉「算了」—— 那是系统弹窗的确认/取消语义，
                 而称呼是她和你之间的事，不该出现"你放弃修改"这种冷冰冰的字。
                 收起靠：再点一次「改称呼」/ Esc / 点空白处（草稿保留，不丢输入）。 */
              h('button', {
                'dp-btn': '', title: '她把这个称呼记住',
                disabled: !String(personaDraft.address || '').trim(),
                onClick: async () => {
                  try {
                    const r = await jpost('/pet/persona', personaDraft)
                    if (r && r.ok) { setPersonaDraft(null); setMsg('记住啦'); pull() } else setMsg('没存上：' + String((r && r.error) || '未知原因'))
                  } catch (e) { setMsg('没存上：' + String(e && e.message)) }
                },
              }, '就叫这个'))
            : null,
          /* 日记只保留这一个面板入口：展开就能看，不另开分组。 */
          h('details', { 'dp-advanced': '', style: { marginTop: '8px' } },
            h('summary', {}, '她的日记 · 今天记了什么'),
            h('div', { 'dp-sub': '' }, '这里是她心里想的，不是对你说的话；每天只记几笔。'),
            diary
              ? (diary.items && diary.items.length
                ? h('div', { 'dp-diary': '' },
                  diary.items.slice(0, 40).map((it, i) => h('div', {
                    key: 'd' + i, 'dp-dline': '',
                  },
                    it.star ? h('span', { 'dp-star': '' }, '⭐ ') : null,
                    String(it.text || ''),
                    h('span', { 'dp-sub': '' }, '  ' + fmtDiaryTime(it.at)))))
                : h('div', { 'dp-sub': '' }, '日记本还是空的 —— 她今天还没想什么呢。'))
              : null),
        ),

        /* ───── ② TA是谁 ───── */
        h('div', { 'dp-group': '' }, 'TA是谁'),
        h('div', { 'dp-card': '' },
          h('div', { 'dp-sub': '' }, '台词、弹幕、聊天口吻、动画节奏全跟人格走。'),
          /* ⭐ 2026-11-10：卡片上把 MBTI 写出来（主人点名）。
           *   数据来自后端 personaCards（含 mbti / short / traits / express），
           *   拿不到时退回本地的 PERSONA_DESC —— 面板绝不能因为后端没给就空白。 */
          (() => {
            const cards = Array.isArray(skins && skins.personaCards) && skins.personaCards.length
              ? skins.personaCards
              : Object.keys(PERSONA_DESC).map((id) => {
                const parts = PERSONA_DESC[id].split(' · ')
                /* 兜底也要有 MBTI（离线/首次渲染）—— 从 PERSONA_MBTI 取，不从字符串猜 */
                const mbti = PERSONA_MBTI[id] || ''
                const traits = mbti.length === 4
                  ? mbti.split('').map((c) => MBTI_TRAIT_TEXT[c] || '').filter(Boolean)
                  : []
                const ft = mbti.length === 4 ? mbti[2] : ''
                return {
                  id,
                  name: PERSONA_DESC[id],
                  short: parts[0] || id,
                  mbti,
                  desc: parts[1] || '',
                  traits,
                  express: MBTI_EXPRESS_TEXT[ft] || 1,
                }
              })
            return h('div', { 'dp-persona': '' }, cards.map((c) =>
              h('button', {
                key: c.id, 'dp-pcard': '', 'data-on': cfg.petPersona === c.id ? '' : undefined,
                onClick: () => {
                  if (c.id === 'custom') {
                    setCustomOpen(true)
                    setCustomMsg('')
                    if (!customDraft && customPersona) setCustomDraft({ ...customPersona })
                  }
                  patch({ petPersona: c.id }, '人格已切：' + (c.short || c.id))
                },
              },
                /* MBTI 单独一行、小字，选中的那张才亮 —— 一眼看出"这是哪种性格" */
                c.mbti ? h('div', { 'dp-pcard-mbti': '' }, c.mbti) : null,
                h('div', { 'dp-pcard-name': '' }, c.short || c.id),
                h('div', { 'dp-pcard-desc': '' }, c.desc || ''),
                /* 四个字母的中文含义：让人看懂 INFP 到底是什么，不是摆一串字母。
                 * ⭐ 2026-11-10 主人拍板：「这个挺好的，你留下吧」——保留。 */
                c.traits && c.traits.length
                  ? h('div', { 'dp-pcard-traits': '' }, c.traits.join(' · '))
                  : null)))
          })(),
          /* ⭐⭐ 2026-11-10 自定义人格（多人格 + 属性调节）
           *
           * 主人两个问题：
           *   「自定义人格是不是也可以除了设置也要有个入口或者方案来调节属性」
           *   「是不是可以自定义多个？」
           *
           * 设计（照 Mochi / WhalePet / SillyTavern 三家的共同做法）：
           *   · 一个人格 = 一份配置；列表在上、编辑在下
           *   · 字段分 4 组（她是谁 / 怎么说话 / 她的情绪 / 她的边界）——
           *     分组的理由不是好看：主人调"情绪"和调"边界"时想的是不同的事
           *   · 每个滑块旁边**直接写它会带来什么**（"更爱笑""会主动找你"），
           *     不写内部字段名
           *   · 能复制已有人格当起点 —— 从空白填太难
           *
           * 🔴 2026-11-10 主人令：删掉 导出 / 导入 / 绑形象 / 绑声音 / 从内置复制 /
           *   情绪外露滑块（那个滑块拖了脸不会变，名不副实）。
           */
          h('div', { style: { marginTop: '10px' } },
            h('div', { 'dp-row': '' },
              h('div', { 'dp-grow': '' },
                h('div', { 'dp-title': '' }, '自定义人格'),
                h('div', { 'dp-sub': '' },
                  `你自己建的小鱼，可以建多个（${customList.length}/${customMax}）。`
                  + '每个人格有自己的性格、说话方式、情绪分寸。')),
              h('button', {
                'dp-btn': '', variant: 'primary', icon: I.plus(),
                disabled: busy === 'custom' || customList.length >= customMax,
                onClick: newCustomPersona,
              }, '新建人格')),
            /* ── 人格列表：点一下 = 编辑；切换 = 直接用她 ── */
            customList.length
              ? h('div', { 'dp-persona': '', style: { marginTop: '8px' } },
                customList.map((c) => h('div', {
                  key: c.id, 'dp-pcard': '', 'data-on': cfg.petPersona === c.id ? '' : undefined,
                  style: { cursor: 'default' },
                },
                  h('div', { 'dp-pcard-mbti': '' }, c.mbti || '自定义'),
                  h('div', { 'dp-pcard-name': '' }, c.name || c.id),
                  h('div', { 'dp-pcard-desc': '' }, c.desc || ''),
                  h('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', marginTop: '6px' } },
                    h('button', {
                      'dp-btn': '', 'data-size': 'sm',
                      disabled: busy === 'custom',
                      onClick: () => patch({ petPersona: c.id }, '已切到「' + (c.name || c.id) + '」'),
                    }, cfg.petPersona === c.id ? '正在用' : '用她'),
                    h('button', {
                      'dp-btn': '', 'data-size': 'sm', disabled: busy === 'custom',
                      onClick: () => editCustomPersona(c.id),
                    }, '编辑'),
                    h('button', {
                      'dp-btn': '', 'data-size': 'sm', disabled: busy === 'custom',
                      onClick: () => copyCustomPersona(c.id),
                    }, '复制'),
                    h('button', {
                      'dp-btn': '', 'data-size': 'sm', disabled: busy === 'custom',
                      onClick: () => deleteCustomPersona(c.id),
                    }, '删除')))))
              : h('div', { 'dp-sub': '', style: { marginTop: '8px' } },
                '还没有自定义人格。点「新建人格」从空白建一个。'),
            customMsg ? h('div', { 'dp-note': '' }, customMsg) : null),
          /* ── 编辑器：点「新建」或「编辑」才展开 ── */
          customOpen && customDraft
            ? h('div', { 'dp-card': '', style: { marginTop: '10px' } },
              h('div', { 'dp-title': '' }, customEditId ? '编辑人格' : '新建人格'),
              h('div', { 'dp-sub': '' }, '形象、声音仍由下面的「桌宠形象」负责；这里只管她是谁、怎么说、什么脾气。'),
              /* ══ 第一组：她是谁 ══ */
              h('div', { 'dp-custom-group': '' }, '她是谁'),
              h('div', { 'dp-skin-row': '' },
                h('div', { 'dp-skin-label': '' }, '人格名'),
                h('input', {
                  'dp-input': '', value: (customDraft && customDraft.name) || '',
                  onChange: (e) => setCustomDraft((d) => ({ ...(d || {}), name: e.target.value })),
                  placeholder: '比如：毒舌人格',
                })),
              h('div', { 'dp-skin-row': '' },
                h('div', { 'dp-skin-label': '' }, '性格类型'),
                h('select', {
                  'dp-input': '', value: (customDraft && customDraft.mbti) || '',
                  onChange: (e) => setCustomDraft((d) => ({ ...(d || {}), mbti: e.target.value })),
                }, [
                  h('option', { key: 'none', value: '' }, '不指定'),
                  ...((skins && Array.isArray(skins.mbtiOptions) ? skins.mbtiOptions : [])
                    .filter((x) => x)
                    .map((x) => h('option', { key: x, value: x }, x))),
                ]),
                h('span', { 'dp-sub': '' }, '选了会真的影响她怎么说话（不只是显示）')),
              h('div', { 'dp-skin-row': '' },
                h('div', { 'dp-skin-label': '' }, '一句话人设'),
                h('textarea', {
                  'dp-textarea': '', value: (customDraft && customDraft.desc) || '',
                  onChange: (e) => setCustomDraft((d) => ({ ...(d || {}), desc: e.target.value })),
                  placeholder: '比如：嘴硬心软的桌面小鱼，爱吐槽但会照顾人',
                })),
              /* ══ 第二组：怎么说话 ══ */
              h('div', { 'dp-custom-group': '' }, '她怎么说话'),
              h('div', { 'dp-skin-row': '' },
                h('div', { 'dp-skin-label': '' }, '语气 / 节奏'),
                h('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } },
                  h('select', {
                    'dp-input': '', value: (customDraft && customDraft.tone) || 'gentle',
                    onChange: (e) => setCustomDraft((d) => ({ ...(d || {}), tone: e.target.value })),
                  }, [
                    h('option', { key: 'g', value: 'gentle' }, '温柔'),
                    h('option', { key: 's', value: 'sharp' }, '毒舌'),
                    h('option', { key: 'e', value: 'energetic' }, '元气'),
                    h('option', { key: 'd', value: 'dry' }, '冷静'),
                  ]),
                  h('select', {
                    'dp-input': '', value: (customDraft && customDraft.tempo) || 'normal',
                    onChange: (e) => setCustomDraft((d) => ({ ...(d || {}), tempo: e.target.value })),
                  }, [
                    h('option', { key: 's', value: 'slow' }, '慢'),
                    h('option', { key: 'n', value: 'normal' }, '正常'),
                    h('option', { key: 'f', value: 'fast' }, '快'),
                  ]))),
              h('div', { 'dp-skin-row': '' },
                h('div', { 'dp-skin-label': '' }, '说话方式'),
                h('textarea', {
                  'dp-textarea': '', value: (customDraft && customDraft.chatStyle) || '',
                  onChange: (e) => setCustomDraft((d) => ({ ...(d || {}), chatStyle: e.target.value })),
                  placeholder: '比如：短句、偶尔毒舌、不卖萌',
                })),
              h('div', { 'dp-skin-row': '' },
                h('div', { 'dp-skin-label': '' }, '口头禅'),
                h('input', {
                  'dp-input': '', value: ((customDraft && customDraft.catchphrases) || []).join('，'),
                  onChange: (e) => setCustomDraft((d) => ({
                    ...(d || {}),
                    catchphrases: e.target.value.split(/[,，]/).map((x) => x.trim()).filter(Boolean).slice(0, 3),
                  })),
                  placeholder: '用逗号分隔，最多 3 个',
                })),
              /* ══ 第三组：她的情绪（这一组就是"调节属性"） ══ */
              h('div', { 'dp-custom-group': '' }, '她的情绪'),
              h('div', { 'dp-skin-row': '' },
                h('div', { 'dp-skin-label': '' }, '爱笑程度'),
                h('input', {
                  type: 'range', min: 0, max: 1, step: 0.05,
                  value: Number.isFinite(Number(customDraft && customDraft.smileTendency)) ? Number(customDraft.smileTendency) : 0.5,
                  onChange: (e) => setCustomDraft((d) => ({ ...(d || {}), smileTendency: Number(e.target.value) })),
                }),
                h('span', { 'dp-sub dp-slider-value': '' },
                  Math.round((Number(customDraft && customDraft.smileTendency) || 0) * 100) + '%'),
                h('span', { 'dp-sub': '' }, (Number(customDraft && customDraft.smileTendency) || 0) >= 0.7
                  ? '很容易笑出来'
                  : '不太主动笑')),
              h('div', { 'dp-skin-row': '' },
                h('div', { 'dp-skin-label': '' }, '主动程度'),
                h('input', {
                  type: 'range', min: 0, max: 1, step: 0.05,
                  value: Number.isFinite(Number(customDraft && customDraft.chattiness)) ? Number(customDraft.chattiness) : 0.5,
                  onChange: (e) => setCustomDraft((d) => ({ ...(d || {}), chattiness: Number(e.target.value) })),
                }),
                h('span', { 'dp-sub dp-slider-value': '' },
                  Math.round((Number(customDraft && customDraft.chattiness) || 0) * 100) + '%'),
                h('span', { 'dp-sub': '' }, (Number(customDraft && customDraft.chattiness) || 0) >= 0.7
                  ? '会主动找你说话'
                  : '你不理她她就安静待着')),
              h('div', { 'dp-skin-row': '' },
                h('div', { 'dp-skin-label': '' }, '提问频率'),
                h('input', {
                  type: 'range', min: 0, max: 1, step: 0.01,
                  value: Number.isFinite(Number(customDraft && customDraft.questionRate)) ? Number(customDraft.questionRate) : 0.12,
                  onChange: (e) => setCustomDraft((d) => ({ ...(d || {}), questionRate: Number(e.target.value) })),
                }),
                h('span', { 'dp-sub dp-slider-value': '' },
                  Math.round((Number(customDraft && customDraft.questionRate) || 0) * 100) + '%'),
                h('span', { 'dp-sub': '' }, '越高越爱反问你')),
              /* ══ 第四组：她的边界 ══ */
              h('div', { 'dp-custom-group': '' }, '她的边界'),
              h('div', { 'dp-skin-row': '' },
                h('div', { 'dp-skin-label': '' }, '绝对不说'),
                h('input', {
                  'dp-input': '', value: (customDraft && customDraft.taboo) || '',
                  onChange: (e) => setCustomDraft((d) => ({ ...(d || {}), taboo: e.target.value })),
                  placeholder: '比如：别说脏话，别叫我小名',
                })),
              h('div', { 'dp-skin-row': '' },
                h('div', { 'dp-skin-label': '' }, '法官模式'),
                h('label', { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
                  h('input', {
                    type: 'checkbox', checked: Boolean(customDraft && customDraft.judgeMode),
                    onChange: (e) => setCustomDraft((d) => ({ ...(d || {}), judgeMode: e.target.checked })),
                  }),
                  '看视频/玩游戏时自动开庭（需要「看屏幕」开启）')),
              /* 🔴 2026-11-10 主人令：删掉「她穿什么、什么声音」整组。
               *   形象/声音只跟「桌宠形象」那套走，人格里再来一套会打架。 */
              customMsg ? h('div', { 'dp-note': '' }, customMsg) : null,
              h('div', { style: { display: 'flex', gap: '8px', marginTop: '8px' } },
                h('button', { 'dp-btn': '', variant: 'primary', disabled: busy === 'custom', onClick: saveCustomPersona },
                  customEditId ? '保存改动' : '保存这个人格'),
                h('button', {
                  'dp-btn': '', disabled: busy === 'custom',
                  onClick: () => { setCustomOpen(false); setCustomEditId(''); setCustomDraft(null); setCustomMsg('') },
                }, '收起')))
            : null,
          /* 🔴 2026-11-07 主人定夺：「她是谁下面的语音绑定，多余了」⇒ 已删。
           *   声音只跟形象卡走：卡上选了用卡的，没选用全局语音设置。
           *   （personaVoices 不再有界面入口；谁把那四行加回来，测试就红。） */
          ),

        /* ───── 桌宠形象：一张卡 = 一套形象；绑定只在下面这一处 ───── */
        h('div', { 'dp-group': '' }, '桌宠形象'),
        h('div', { 'dp-card': '' },
          skins
            ? h(SkinLibrary, {
              skins,
              cfg,
              voiceProfiles: (skins && skins.voiceProfiles) || [],
              voiceCatalog: (voiceCfg && voiceCfg.voices) || [],
              voiceCtx: voiceCtx0,
              previewingId: skinPlayingId,
              skinMsg,
              onImport: () => { setImportFiles([]); setImportMsg(''); setImportOpen(true) },
              onUse: skinUse,
              onRename: skinRename,
              onPatch: skinSettings,
              onDelete: skinRemove,
              onPreview: skinVoicePreview,
              onStop: skinVoiceStop,
              onDesign: (id) => openStudioWindow(id),
              onRepairThumb: repairThumb,
              /* ⭐ 2026-12-15：工坊装完一张卡 ⇒ 顺手刷新形象列表，切回「我的形象」就能看到。 */
              onInstalled: () => { try { pull() } catch { } },
            })
            : h('div', { 'dp-note': '' }, '正在读取形象…'),
          h('div', { 'dp-note': '' }, '默认小鱼永远保留在列表第一张；导入的形象可以改名、删除，也可以随时选它兜底。')),
        h(BindingPanel, {
          skins: (skins && skins.skins) || [],
          bindings: (skins && skins.bindings) || null,
          personas: (st && st.personas) || [],
          onChange: (patch) => castConfig({ bindings: patch }),
          /* ⭐ 2026-11-07：相声角色搬进绑定表（原来在「相声模式」卡片里）。 */
          roles: (cast && cast.cast && cast.cast.bindings && cast.cast.bindings.roles) || {},
          style: (cast && cast.cast && cast.cast.crosstalk && cast.cast.crosstalk.style) || 'solo',
          voiceProfiles: (cast && cast.voiceProfiles) || (skins && skins.voiceProfiles) || [],
          voiceCatalog: (voiceCfg && voiceCfg.voices) || [],
        }),

        /* 声音档案已经收进形象卡的「管理声音」弹窗；这里不再单独占一项。 */

        /* ───── ③ 她怎么说话/怎么看 ───── */
        h('div', { 'dp-group': '' }, '弹幕 · 字幕'),
        h('div', { 'dp-card': '' },
          h('div', { 'dp-row': '' },
            h('div', { 'dp-grow': '' },
              h('div', { 'dp-title': '' }, '弹幕'),
              h('div', { 'dp-sub': '' },
                '她一边干活一边碎碎念。局域 = 只在桌宠附近飘（跟着她走）；'
                + '全屏 = 单开一个覆盖全屏、点击穿透的窗口。')),
            h(Seg, {
              value: cfg.petDanmakuMode || 'off',
              options: [{ v: 'off', label: '关' }, { v: 'local', label: '局域' }, { v: 'full', label: '全屏' }],
              onChange: (v) => patch({ petDanmakuMode: v, petDanmaku: v !== 'off' },
                v === 'off' ? '弹幕关了' : v === 'local' ? '局域弹幕开了' : '全屏弹幕开了'),
            })),

          h('div', { 'dp-row': '' },
            h('div', { 'dp-grow': '' },
              h('div', { 'dp-title': '' }, '弹幕出现方式'),
              h('div', { 'dp-sub': '' },
                '飘过 = 从右往左像普通弹幕；突然出现 = 原地冒出、停一下淡出；'
                + '停一下 = 顶部/底部固定停留；混合 = 按长短句自动搭配。')),
            h(Seg, {
              value: cfg.petDanmakuForm || 'mix',
              options: [
                { v: 'scroll', label: '飘过' },
                { v: 'pop', label: '突然出现' },
                { v: 'fixed', label: '停一下' },
                { v: 'mix', label: '混合' },
              ],
              onChange: (v) => patch({ petDanmakuForm: v },
                '弹幕出现方式：' + ({ scroll: '飘过', pop: '突然出现', fixed: '停一下', mix: '混合' }[v] || v)),
            })),

          /* ⭐ 2026-11-13 主人问「字幕数量在哪调节」：
             全屏预设弹幕的数量档。默认「多」= 和之前完全一样。 */
          h('div', { 'dp-row': '' },
            h('div', { 'dp-grow': '' },
              h('div', { 'dp-title': '' }, '弹幕数量'),
              h('div', { 'dp-sub': '' },
                '⭐ 日常弹幕（全屏 + 局域）的密度：少 = 偶尔飘一句，安安静静；正常 = 一直有几条；'
                + '多 = 热热闹闹；满屏 = 铺满屏幕。游戏陪伴 / 电影陪伴在各自专区另有一个「弹幕密度」。')),
            h(Seg, {
              value: cfg.petDanmakuDensity || 'high',
              options: [
                { v: 'low', label: '少' },
                { v: 'normal', label: '正常' },
                { v: 'high', label: '多' },
                { v: 'shield', label: '满屏' },
              ],
              onChange: (v) => patch({ petDanmakuDensity: v },
                '弹幕数量：' + ({ low: '少', normal: '正常', high: '多', shield: '满屏' }[v] || v)),
            })),

          /* ⭐⭐ 字幕模式（2026-10-26 主人：「现在是默认模式，直播间模式，这两个要有按钮，
             右键有个字幕模式，它二级菜单要有普通模式跟直播间模式」）
             ⚠️ 跟上面「弹幕」是**两个维度**：
                弹幕     = 飘在哪（关/局域/全屏）
                字幕模式 = 弹幕飘**什么文字**
             ⚠️ 主人原话：「我说的直播间模式只是换个不同文字的弹幕模式」
                ⇒ 直播间模式那套话是**给观众看的**（没有一个"主人"）。 */
          h('div', { 'dp-row': '' },
            h('div', { 'dp-grow': '' },
              h('div', { 'dp-title': '' }, '字幕模式（弹幕飘什么文字）'),
              h('div', { 'dp-sub': '' },
                '普通 = 她自己那套（对主人说的话：主人加油呀～…）。'
                + '直播间 = 给观众看的那套（小鱼给大家讲个故事…，没有一个"主人"）。'
                + '右键菜单里也有这个二级菜单。')),
            h(Seg, {
              value: cfg.petSubtitleMode || 'normal',
              options: [{ v: 'normal', label: '普通' }, { v: 'live', label: '直播间' }],
              onChange: (v) => patch({ petSubtitleMode: v },
                v === 'live' ? '切到直播间模式了（弹幕换成给观众看的那套）' : '切回普通模式了（弹幕是她对主人说的话）'),
            })),
          ),

          /* ⭐ 2026-11-07：语音独立成组（原来藏在“弹幕·字幕·语音·按钮条”里，
           *   普通用户找不到）。第一屏只留开关 + 默认声音 + 试听；
           *   来源/地址/Key/模型全部收进「高级」。 */
          h('div', { 'dp-group': '' }, '语音'),
          h('div', { 'dp-card': '' },
            h('div', { 'dp-row': '' },
              h('div', { 'dp-grow': '' },
                h('div', { 'dp-title': '' }, '语音'),
                h('div', { 'dp-sub': '' },
                  '打开后她说话会出声，嘴巴跟着声音动（用音频振幅驱动嘴型）。'
                  + '单张形象可以在它的「绑定声音」里单独换声音；没单独绑的都用这里的默认声音。')),
              h(Switch, {
                on: cfg.petVoice === true,
                onChange: (v) => patch({ petVoice: v }, v ? '开嗓啦～她会出声了' : '闭嘴模式（只动嘴不出声）'),
              })),
            (() => {
              const vd = voiceDraft || voiceCfg || {}
              const provider = String(vd.provider || 'edge')
              const isEdge = provider === 'edge'
              const catalog = (voiceCfg && Array.isArray(voiceCfg.voices)) ? voiceCfg.voices : []
              const models = (voiceModels && voiceModels.length) ? voiceModels : []
              const field = (label, input) => h('div', { 'dp-skin-row': '' },
                h('div', { 'dp-skin-label': '' }, label), input)
              return h('div', { 'dp-voice-config': '' },
                /* 第一屏只有：默认声音 + 试听。普通用户不用理解来源/模型。 */
                h('div', { 'dp-skin-row': '' },
                  h('div', { 'dp-skin-label': '' }, '默认声音'),
                  isEdge
                    ? h('select', {
                      'dp-input': '', value: vd.voice || '',
                      onChange: (e) => { setVoiceDraft({ ...vd, voice: e.target.value }); saveVoice({ voice: e.target.value }) },
                    }, catalog.map((x) => h('option', { key: x.id, value: x.id }, x.name + (x.tag ? '（' + x.tag + '）' : ''))))
                    : h('input', {
                      'dp-input': '', value: vd.voice || '',
                      placeholder: 'alloy / 服务里的音色 id',
                      onChange: (e) => setVoiceDraft({ ...vd, voice: e.target.value }),
                      onBlur: () => saveVoice({ voice: (voiceDraft || voiceCfg || {}).voice || '' }),
                    }),
                  h('button', { 'dp-btn': '', 'data-size': 'sm', icon: I.speaker(), onClick: tryVoice }, '试听默认')),
                h('div', { 'dp-sub': '' }, '没在形象卡里单独绑声音的，都用这个。'),
                /* 微软语音没有“保存设置”：选完即存，只在下面给一行状态。 */
                isEdge ? h('div', { 'dp-sub': '' }, voiceTry || '') : null,
                /* 技术配置全部收进高级：来源/地址/Key/模型只在这里出现。 */
                h('details', { 'dp-advanced': '' },
                  h('summary', {}, '高级：接入自己的语音服务'),
                  field('来源', h(Seg, {
                    value: provider,
                    disabled: Boolean(voiceBusy),
                    options: [
                      { v: 'edge', label: '微软语音' },
                      { v: 'openai-compatible', label: '第三方在线' },
                      { v: 'local', label: '本地服务' },
                    ],
                    onChange: (v) => {
                      setVoiceModels([])
                      setVoiceDraft({
                        ...(voiceDraft || voiceCfg || {}),
                        provider: v,
                        voice: v === 'edge' ? (((voiceCfg && voiceCfg.voices) || [])[0] || {}).id || 'zh-CN-XiaoyiNeural' : (vd.voice || ''),
                      })
                    },
                  })),
                  isEdge
                    ? null
                    : h('div', {},
                      field('地址', h('input', {
                        'dp-input': '', value: vd.apiBase || '',
                        placeholder: provider === 'local' ? 'http://127.0.0.1:9880' : 'https://api.example.com/v1',
                        onChange: (e) => setVoiceDraft({ ...vd, apiBase: e.target.value }),
                      })),
                      provider === 'openai-compatible'
                        ? field('Key', h('input', {
                          'dp-input': '', type: 'password', value: vd.apiKey || '',
                          placeholder: vd.hasKey ? ('已保存 ' + (vd.maskedKey || '') + '（留空 = 不改）') : '填 API Key',
                          onChange: (e) => setVoiceDraft({ ...vd, apiKey: e.target.value }),
                        }))
                        : null,
                      field('模型', h('div', { style: { display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' } },
                        models.length
                          ? h('select', {
                            'dp-input': '', value: vd.model || '',
                            onChange: (e) => setVoiceDraft({ ...vd, model: e.target.value }),
                          }, models.map((m) => h('option', { key: m.id, value: m.id }, m.name || m.id)))
                          : h('input', {
                            'dp-input': '', value: vd.model || '',
                            placeholder: 'tts-1 / 服务里的模型名',
                            onChange: (e) => setVoiceDraft({ ...vd, model: e.target.value }),
                          }),
                        h('button', {
                          'dp-btn': '', 'data-size': 'sm', icon: I.refresh(), disabled: voiceBusy === 'models',
                          onClick: fetchVoiceModels,
                        }, voiceBusy === 'models' ? '获取中…' : '获取模型'))),
                      field('音色', h('input', {
                        'dp-input': '', value: vd.voice || '',
                        placeholder: 'alloy / 服务里的音色 id',
                        onChange: (e) => setVoiceDraft({ ...vd, voice: e.target.value }),
                      }))),
                  /* 微软语音没有保存按钮；第三方/本地才需要保存接入配置。 */
                  isEdge
                    ? null
                    : field('', h('div', { style: { display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' } },
                      h('button', { 'dp-btn': '', icon: I.check(), onClick: () => saveVoice(), disabled: voiceBusy === 'save' }, voiceBusy === 'save' ? '保存中…' : '保存接入配置'),
                      h('span', { 'dp-sub': '', style: { marginTop: '0' } }, voiceTry || ''))),
                  h('div', { 'dp-sub': '' },
                    isEdge
                      ? '微软语音免 Key，音色直接选。'
                      : provider === 'local'
                        ? '本地服务通常不用 Key；地址填到 /audio/speech 或 /tts 也行，只填根地址会自动补 /audio/speech。'
                        : '第三方在线需要 Key 和服务地址；点「获取模型」从服务拉清单。'))
              )
            })()),
          /* 🔴🔴 2026-11-07：她不出声的时候，主人必须知道**为什么**。
           *   以前：后端把原因记在 ttsStats.lastError 里、还放进了 /state，
           *   但**面板从来不读**；桌宠页面那侧只 console.warn，播报主路又 catch(() => null)
           *   ⇒ 现象是"开关是开的，她只动嘴不出声"，主人只能自己猜
           *   （没装语音环境？没网？音色不对？）。
           *   ⇒ 现在：面板把后端记下的原因原样显示出来。 */
          st && st.tts && st.tts.fails > 0 && st.tts.lastError
            ? h('div', { 'dp-note': '' },
              '⚠️ 她没出声（合成失败 ' + st.tts.fails + ' 次）：' + String(st.tts.lastError)
              + '　—— 常见原因：语音环境没装好、网络不通、或这个音色现在不可用。')
            : null,

          /* ── 🎤 脱口秀：只留这一种形式（双口相声入口已隐藏） ── */
          h('div', { 'dp-group': '' }, '脱口秀'),
          h('div', { 'dp-card': '' },
            h('div', { 'dp-row': '' },
              h('div', { 'dp-grow': '' },
                h('div', { 'dp-title': '' }, '脱口秀：' + (((ct && ct.settings && ct.settings.enabled) ? '开着' : '关着'))),
                h('div', { 'dp-sub': '' },
                  '从刷B站/刷抖音插件的只读日报里挑素材编段子；不自动采集、不发评论、不私信。')),
              h(Switch, {
                on: !!(ct && ct.settings && ct.settings.enabled),
                onChange: (v) => ctConfig({ enabled: v }),
              })),
            h('div', { 'dp-row': '', style: { gap: '6px' } },
              h('button', { 'dp-btn': '', disabled: busy === 'crosstalk', icon: I.mic(), onClick: ctPerform }, '开始一段'),
              h('button', { 'dp-btn': '', icon: I.stop(), onClick: ctStop }, '停止脱口秀')),
            ctMsg ? h('div', { 'dp-note': '' }, ctMsg) : null,
            castMsg ? h('div', { 'dp-note': '' }, castMsg) : null,
            h('div', { 'dp-sub': '' },
              '素材过期/没有日报时会明说“今天不硬编”；想立刻有素材，先去刷B站/刷抖音页面点一轮。')),

        /* 说明：设置页签的内容分两段 dp-pane 渲染（同一个 settings 页签键，同显同隐）——
         *   前半：①她 ②TA是谁 ③弹幕语音；
         *   后半：④真视觉 ⑤她的记忆 / 动手。
         *   分两段是历史结构（小小鱼搬去实验页签时留下的），显示上是连续的。 */
        ),
        h('div', { 'dp-pane': '', style: paneStyle('experimental') },
          h('div', { 'dp-exp-note': '' },
            '实验功能：暂停新功能开发和非必要 Bug 修复，只保留现有能力。'
            + '这里出问题不会影响桌宠主体、人格、陪伴、日记和看屏幕。'),
          h('div', { 'dp-group': '' }, '小小鱼'),
        h('div', { 'dp-card': '' },
          /* ⭐ 2026-11-08 P0：这里原来还有一个「鲸鱼助理」开关（petTask）。
           *   主人根本分不清它和「她能帮你动手」有什么区别 ⇒ 两个合并成一个：
           *   面板只有「她帮你动手」一个开关，内部按任务形态自动分流
           *   （点按钮/截图走小小鱼任务机，文件/命令走 agent）。
           *   这个卡片只留小小鱼的显示开关。 */
          /* 小小鱼开关 + 预览按钮放到同一行；预览只临时开 12 秒，不执行电脑操作 */
          h('div', { 'dp-row': '' },
            h('div', { 'dp-grow': '' },
              h('div', { 'dp-title': '' },
                (cfg.petMinnow !== false ? '小小鱼：开着（平时绕着桌宠游）' : '小小鱼：关着（平时隐身）')),
              h('div', { 'dp-sub': '' },
                '布置任务时她一定出来：脱离桌宠 → 游到屏幕中央替你盯着（思考中）→ 干完回桌宠身边消失。'
                + '开关关着也照常出现，只是干完继续隐身。')),
            h(Switch, {
              on: cfg.petMinnow !== false,
              onChange: (v) => patch({ petMinnow: v }, v ? '小小鱼：开' : '小小鱼：关'),
              title: '小小鱼显示开关',
            })),
          cfg.petOn === false
            ? h('div', { 'dp-sub': '' }, '桌宠现在是关着的，先在上面「她」里打开她。')
            : null),

        h('div', { 'dp-group': '' }, '和豆包打电话'),
        h('div', { 'dp-card': '' },
          h('div', { 'dp-title': '' }, '小鱼能和豆包聊语音（实验）'),
          h('div', { 'dp-sub': '' },
            '装好 VB-CABLE 后，她说话会同时走扬声器和 CABLE Input；豆包把 CABLE Output 当麦克风，就能听见她并和她一来一回。'),
          h('div', { 'dp-note': '' }, '别人要用，只需要准备两样：'),
          h('div', { 'dp-sub': '' }, '① 安装 VB-CABLE（VB-Audio Virtual Cable，免费）；'),
          h('div', { 'dp-sub': '' }, '② 豆包 → 新对话 → 更多技能 → 打电话。'),
          h('div', { 'dp-sub': '' }, '不用手动改 Windows 默认录音：拨号前小鱼会自动把录音设备切到 CABLE Output，挂断后自动还原。'),
          h('div', { 'dp-note': '' }, '只有对小鱼说「给豆包打电话」时，她才会去拨号、听豆包字幕并接话；你自己手动打开豆包打电话，她不会插进来。'),
          h('div', { 'dp-note': '' }, '通话中也可以在桌宠对话框里插一句，她会顺着你的意思对豆包说。'),
          h('div', { 'dp-note': '' },
            '不用填 Key，也不用改小鱼的配置：她检测到 CABLE Input 就会自动双路输出并切成通话节奏；没有 CABLE 就照常只走扬声器。')),

        ),

        /* ───── 🐟 环境配置：自动检查 + 一键安装运行依赖（2026-11-18） ───── */
        h('div', { 'dp-pane': '', style: paneStyle('start'), role: 'tabpanel', 'aria-label': '环境配置' },
          h(EnvConfig, {
            env, busy: envBusy, msg: envMsg,
            installState: envInstall,
            demo: envDemo,
            demoStep: envDemoStep,
            demoBusy: envDemoBusy,
            demoDone: envDemoDone,
            onCheck: () => loadEnv(true),
            onInstall: installEnv,
            onDemo: startEnvDemo,
            onExitDemo: stopEnvDemo,
            onDemoInstall: runEnvDemo,
            onImport: () => { setImportFiles([]); setImportMsg(''); setImportOpen(true) },
            onCopy: (text) => {
              try {
                if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
                  setEnvMsg('复制失败：请手动选中这段文字'); return
                }
                navigator.clipboard.writeText(String(text || ''))
                  .then(() => setEnvMsg('已复制，去 DSH 对话框粘贴'))
                  .catch(() => setEnvMsg('复制失败：请手动选中这段文字'))
              } catch { setEnvMsg('复制失败：请手动选中这段文字') }
            },
            onOpen: (url) => {
              try { window.open(String(url), '_blank', 'noopener,noreferrer') } catch { setEnvMsg('打开安装页失败，请手动复制链接') }
            },
          })),

        h('div', { 'dp-pane': '', style: paneStyle('settings') },

        /* ⭐⭐⭐ 真视觉：全插件唯一的屏幕权限开关 + 看屏幕用哪个模型
         *   （2026-11-12 主人：「视觉模型+真视觉两组合一，把视觉模型的选择放在
         *     看屏幕的下面的选项里」—— 原来模型下拉在**实验**页签，
         *     主人在设置里打开看屏幕，却要跑去实验页签选模型，说不通。） */
        h('div', { 'dp-group': '' }, '真视觉'),
        h('div', { 'dp-card': '' },
          h('div', { 'dp-row': '' },
            h('div', { 'dp-grow': '' },
              h('div', { 'dp-title': '' }, '看屏幕'),
              h('div', { 'dp-sub': '' },
                (vs
                  ? (vs.on
                    ? '开着 —— 游戏陪伴、自动攻略、电影陪伴只在你打开这里之后才会看图；关掉就一次都不截。'
                    : '关着 —— 游戏、电影、识别、状态桥都不会截屏。')
                  : '读取中…'))),
            h(Switch, {
              checked: !!(vs && vs.on),
              label: '看屏幕',
              onChange: (v) => visionCfg({ on: v }, v ? '她睁开眼睛了' : '她闭上眼睛了（不再截屏）'),
            })),
          h('div', { 'dp-note': '' },
            '这是全插件唯一的视觉授权。游戏/电影里的开关只是功能开关，永远不会反过来打开它。'),
          /* ⭐ 2026-11-12 合并进来：看屏幕用哪个模型（原来在实验页签）。
           *   精简到 DSH 选模型那种密度：一行标题 + 下拉 + 刷新，
           *   失败时才多说一句原因；推荐/说来率/上次使用这些"体检报告"全删。 */
          (() => {
            const vm = visionModels || null
            const groups = (vm && Array.isArray(vm.groups) ? vm.groups : [])
              .map((g) => ({
                provider: String(g.provider || ''),
                name: String(g.name || g.provider || ''),
                models: (Array.isArray(g.models) ? g.models : []).filter((m) => m && m.id),
              }))
              .filter((g) => g.provider && g.models.length)
            const cur = String((vs && vs.model) || '')
            const known = groups.some((g) => g.models.some((m) => m.id === cur))
            /* 选项后面只留耗时（最直观的一项），成功/说来率这些不摆出来 */
            const shortStat = (m) => {
              const s = m && m.stat ? m.stat : null
              if (!s || !Number(s.looks) || !(Number(s.avgMs) > 0)) return ''
              return '　' + (Number(s.avgMs) / 1000).toFixed(1) + 's'
            }
            const optOf = (m) => h('option', { key: m.id, value: m.id },
              (m.recommended ? '★ ' : '')
              + String(m.name || m.id)
              + shortStat(m)
              + (m.imageOk === false ? '（不吃图）' : ''))
            return h('div', { 'dp-row': '', style: { marginTop: '10px' } },
              h('div', { 'dp-grow': '' },
                h('div', { 'dp-title': '' }, '看屏幕用哪个模型'),
                h('div', { 'dp-sub': '' }, '默认跟随当前对话；换模型 = 换一双眼睛。')),
              /* ⭐ 2026-11-29：下拉和「刷新」必须同在一行（见 dp-vm-controls 的注释）。
                 以前 select 独占一整行、刷新按钮掉到第三行单独飘着 —— 主人说「太拥挤、不好看」。 */
              h('div', { 'dp-vm-controls': '' },
                h('select', {
                  'dp-input': '', value: cur,
                  onChange: (e) => {
                    const next = String(e.target.value || '')
                    const hit = groups.flatMap((g) => g.models).find((m) => m.id === next)
                    /* 不吃图的模型当场拦下：别让她"以为在看"，实际一路静默失败。 */
                    if (hit && hit.imageOk === false) {
                      setVisionModelDraft(next)
                      setMsg('这个模型不吃图，看屏幕会一直是「看不出来」——换一个，或者选「跟随当前对话」')
                      return
                    }
                    setVisionModelDraft(next)
                    visionCfg({ model: next }, next ? '视觉模型已固定' : '视觉模型：跟随当前对话')
                  },
                }, [
                  h('option', { key: '', value: '' },
                    /* 跟随时把模型名带上，但要截短 —— 全名会把下拉撑得很长（面板里看着挤）。 */
                    '跟随当前对话' + (vm && vm.follow ? ' · ' + String(vm.follow).slice(0, 22) : '')),
                  ...(vm && !known && cur
                    ? [h('option', { key: '__cur', value: cur }, '（本机已没有）' + cur)]
                    : []),
                  ...groups.map((g) => h('optgroup', { key: g.provider, label: g.name },
                    g.models
                      .filter((m) => visionShowAll || m.imageOk !== false || m.id === cur)
                      .map(optOf))),
                ]),
                h('button', {
                  'dp-btn': '', 'data-size': 'sm', title: '重新问一遍本机有哪些模型',
                  onClick: () => { setVisionModels(null); jget('/pet/vision/models?refresh=1').then((r) => { if (r && r.ok && Array.isArray(r.groups)) setVisionModels(r) }).catch(() => { }) },
                }, '刷新')))
          })(),
          !visionModels
            ? h('div', { 'dp-sub': '' }, '还没读到本机的模型清单（DSH 的模型服务可能刚起来）——点「刷新」再试一次。')
            : null,
          vs && vs.lastFail && vs.lastFail.route
            ? h('div', { 'dp-sub': '' }, '上次失败：' + String(vs.lastFail.route).slice(0, 60)
              + '（' + String(vs.lastFail.code || '') + '）')
            : null,
          (vs && vs.last)
            ? h('div', { 'dp-sub': '' },
              '最近看到：'
              + String(vs.last.activity || vs.last.summary || '看不出来').slice(0, 60)
              + (vs.last.confidence !== undefined && vs.last.confidence !== null
                ? `（置信度 ${Number(vs.last.confidence).toFixed(2)}）`
                : '')
              + (vs.last.textChars ? ` · 读了 ${vs.last.textChars} 字` : ''))
            : null,
          (st && st.activity_state)
            ? h('div', { 'dp-sub': '' },
              '她现在判断：'
              + String(st.activity_state.text || ({
                away: '主人离开了',
                idle: '主人在发呆',
                other: '还看不出来',
              }[st.activity_state.kind] || st.activity_state.label || '还看不出来')).slice(0, 60)
              + (Number.isFinite(Number(st.activity_state.confidence))
                ? `（${Number(st.activity_state.confidence).toFixed(2)}）`
                : '')
              + (Array.isArray(st.activity_state.evidence) && st.activity_state.evidence.length
                ? ' · ' + st.activity_state.evidence.slice(0, 2).join('、')
                : ''))
            : null,
          (st && st.judge_state && Number(st.judge_state.caseNo) > 0)
            ? h('div', { 'dp-sub': '' },
              '本鱼法庭：已审 ' + Number(st.judge_state.caseNo) + ' 庭 · 卷宗编号 '
              + String(st.judge_state.caseNo).padStart(4, '0'))
            : null,
          (st && st.judge_state && st.judge_state.last && st.judge_state.last.line)
            ? h('div', { 'dp-sub': '' }, '法官最近：' + String(st.judge_state.last.line).slice(0, 90))
            : null,
          /* ⭐ 2026-11-15：最近几庭的判词（旧→新，最多 3 条；最后一条上面已单独显示，这里只列更早的） */
          (st && st.judge_state && Array.isArray(st.judge_state.recent) && st.judge_state.recent.length > 1)
            ? h('div', {
              'dp-sub': '',
              style: { whiteSpace: 'pre-line', opacity: '.78', fontSize: '11px', marginTop: '2px' },
            }, st.judge_state.recent.slice(-3, -1).map((c) => '· 第' + c.no + '庭 ' + String(c.line || '').slice(0, 46)).join('\n'))
            : null),

        /* ───── ⑤ 日记（彩蛋） ───── */
        /* ───── ⑥ 她能帮你动手 + 她的记忆（2026-11-08） ─────
         * 主人定的设计原则（原话）：
         *   「你以普通用户能用得舒心，不要复杂为准来设计，要有强烈被陪伴的感觉」
         * ⇒ 这里**只有**：一个开关 + 一份记忆清单 + 每行一个垃圾桶。
         *   没有 token 预算、没有工具权限矩阵、没有待删除提案、没有索引预览。 */
        h('div', { 'dp-group': '' }, '她帮你动手'),
        h('div', { 'dp-card': '' },
          h('div', { 'dp-row': '' },
            h('div', { 'dp-grow': '' },
              h('div', { 'dp-title': '' }, '让她能帮你动手'),
              h('div', { 'dp-sub': '' },
                '打开之后，你跟她说「帮我整理一下桌面」她就会真的去做；'
                + '要操作窗口/点按钮时她会自己动手点；'
                + '要删东西之前她会先问你一句。关掉她只说话不动手。')),
            h(Switch, {
              on: !cfg || cfg.petHands !== false,
              title: '让她能帮你动手',
              onChange: (v) => patch({ petHands: v }, v ? '她可以动手了' : '她只说话不动手了'),
            })),
          hands && hands.busy
            ? h('div', { 'dp-sub': '' }, '正在忙：' + String(hands.lastTask || '').slice(0, 40))
            : null,
          hands && !hands.busy && hands.lastSay
            ? h('div', { 'dp-sub': '' }, '刚才做完：' + String(hands.lastSay).slice(0, 60))
            : null,
          hands && hands.lastError && !hands.busy
            ? h('div', { 'dp-sub': '' }, '上次没成：' + String(hands.lastError).slice(0, 60))
            : null,
          /* ⭐ 2026-11-15：最近帮她做的事（任务档案摘要）。点不进也无所谓，
           *   主要是让主人一眼看到「她记得自己做过什么」。 */
          st && Array.isArray(st.tasks_recent) && st.tasks_recent.length
            ? h('div', {
              'dp-sub': '',
              style: { whiteSpace: 'pre-line', fontSize: '11px', opacity: '.8', marginTop: '4px' },
            }, '最近做的事：\n' + st.tasks_recent.slice(-3).map((t) => '· '
              + (t.status === 'ok' ? '✓' : '✗') + ' '
              + String(t.request || '').slice(0, 26)
              + '（' + (Number(t.stepCount) || 0) + ' 步）').join('\n'))
            : null),

        h('div', { 'dp-group': '' }, '她的记忆'),
        h('div', { 'dp-card': '' },
          h('div', { 'dp-row': '' },
            h('div', { 'dp-grow': '' },
              h('div', { 'dp-title': '' },
                '她记得 ' + (Number(memory && memory.active) || 0) + ' 件事'),
              h('div', { 'dp-sub': '' },
                '聊天里明确说过的事、标星的日记、每天整理出的情节，都会进这里；只存本地。')),
            h(Switch, {
              on: !memory || memory.enabled !== false,
              title: '记忆库开关',
              onChange: (v) => patch({ petMemoryVault: v }, v ? '记忆库：开' : '记忆库：关'),
            })),
          memory && memory.store
            ? h('div', { 'dp-sub': '' },
              (memory.store.backend === 'sqlite-fts5' ? '存在本地索引里' : '存在本地文件里')
              + (memory.store.rows !== undefined ? ' · ' + Number(memory.store.rows || 0) + ' 条' : ''))
            : null,
          st && st.speech_state
            ? h('div', { 'dp-sub': '' },
              '最近碎碎念：' + String(st.speech_state.reason || '') + ' · '
              + (st.speech_state.line ? String(st.speech_state.line).slice(0, 30) : '没出声'))
            : null,
          memory && Array.isArray(memory.items) && memory.items.length
            ? h('div', { 'dp-diary': '' },
              memory.items.map((it, i) => h('div', {
                key: 'm' + i, 'dp-dline': '',
              },
                h('span', { 'dp-sub': '' },
                  (it.type === 'preference' ? '偏好'
                    : it.type === 'fact' ? '记得'
                      : it.type === 'commitment' ? '约定'
                        : it.type === 'relationship' ? '关系' : '最近') + '：'),
                ' ' + String(it.text || '').replace(/^我/, '你'),
                h('button', {
                  'dp-btn': '', title: '她说记错了', 'aria-label': '她说记错了',
                  icon: I.wrong ? I.wrong() : I.trash(), onClick: () => memoryWrong(it.id),
                }, ''),
                h('button', {
                  'dp-btn': '', title: '让她忘掉这条', 'aria-label': '让她忘掉这条',
                  icon: I.trash(), onClick: () => memoryDelete(it.id),
                }, ''))))
            : h('div', { 'dp-sub': '' }, '还没有记住什么 —— 跟她说「记住：……」试试。'),
          /* ⭐ 2026-11-09 整改：记忆的导出/清空跟着「她的记忆」走，不再挂在「她的心」里。 */
          h('div', { 'dp-row': '', style: { marginTop: '8px' } },
            h('button', {
              'dp-btn': '', title: '导出记忆 JSON',
              onClick: async () => {
                try {
                  const r = await jget('/pet/memory/export')
                  const blob = new Blob([JSON.stringify(r, null, 2)], { type: 'application/json' })
                  const a = document.createElement('a')
                  a.href = URL.createObjectURL(blob)
                  a.download = 'deskpet-memory-' + new Date().toISOString().slice(0, 10) + '.json'
                  a.click()
                  setTimeout(() => URL.revokeObjectURL(a.href), 2000)
                } catch (e) { setMsg('导出失败：' + String(e && e.message)) }
              },
            }, '导出记忆'),
            h('button', {
              'dp-btn': '', title: '清空所有记忆（不可撤销）',
              onClick: async () => {
                if (!window.confirm('这会清空她记住的全部事情，真的吗？')) return
                try {
                  const r = await jpost('/pet/memory/clear', { confirm: true })
                  setMsg(r && r.ok ? '记忆已清空' : '清空失败：' + String((r && r.error) || ''))
                  pull()
                } catch (e) { setMsg('清空失败：' + String(e && e.message)) }
              },
            }, '清空记忆')),
          memoryMsg ? h('div', { 'dp-note': '' }, memoryMsg) : null),


        )
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        const style = document.createElement('style')
        style.setAttribute('data-plugin-css', 'dsh-deskpet-xiaoyu')
        style.textContent = CSS
        document.head.appendChild(style)
        ctx.effect(() => () => style.remove(), 'dsh-deskpet-xiaoyu: 样式')

        const slots = (typeof ctx.get === 'function' ? ctx.get('slots') : undefined) || ctx.slots
        if (!slots) return
        slots.inject('settings.section', () => slots.register(
          { name: 'settings.section', id: 'dsh-deskpet-xiaoyu', order: 32, label: '桌宠小鱼' },
          () => h(Boundary, null, h(Panel)),
        ))
      },
    }
  },
})
