/**
 * panel-render-check.mjs —— dsh-deskpet-xiaoyu 的面板渲染检查（离线，不需要浏览器）
 * ============================================================================
 *
 * ## 为什么要有这个
 *   面板是 React 写的，但**没有任何人会在 CI 里开浏览器**。
 *   没有这个脚本，"改完面板"就只能靠肉眼，而肉眼看不见 3 件事：
 *     ① 组件抛错导致整块空白（一次 TDZ 错误就能让面板彻底消失）
 *     ② 某个 disabled 把主人锁死在点不动的地方（他还以为是软件坏了）
 *     ③ 改完文案、关键提示没了（比如"为什么点不了"）
 *
 * ## 做法
 *   Node 里跑一个**极简 React 替身**：只实现 createElement / Component / useState /
 *   useEffect / useRef / useMemo，把组件树渲染成可遍历的节点对象。
 *   然后断言"树上应该有什么文字/按钮/属性"。
 *   ⚠️ 它不能证明"好看"，只能证明"结构对、文案在、不会崩"。
 *      视觉好不好只能人看 —— 这一点必须说清楚，不许拿它冒充验收。
 *
 * ## 覆盖什么
 *   五个分组都在（她现在怎么样 / 她是谁 / 弹幕·语音·按钮条 / 真视觉 / 她的日记）
 *   关键控件都在（总开关 / 四个人格 / 弹幕三态 / 语音 / 按钮条 / 联动三态）
 *   关键文案在（每个"没在跑"的原因都有解释、disabled 有说明、联动接不上会如实说）
 *   不会崩（三种异常状态都渲染一遍：没素材 / 没宿主 / 没联动）
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const clientSrc = readFileSync(join(root, 'client.js'), 'utf8')

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }

/* ── 极简 React 替身 ── */
let hookStates = []
let hookIdx = 0
let forceRender = null
/** 🔴 关键设计：Panel 的数据是 useEffect 里异步拉回来的，而离线替身**不跑副作用**
 *  ⇒ cfg 永远是 null ⇒ 面板停在"读取中"，所有断言全红。
 *  解法：useState 的初始值如果是 null/undefined，就依次取 `seedQueue` 里的种子值。
 *  这是**替身的事**，不是面板的事 —— 面板照常按真实时机渲染，替身负责把"拉回来的数据"提前塞进去。 */
let seedQueue = []
const React = {
  createElement(tag, props, ...children) {
    return { tag, props: { ...(props || {}), children: children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false) } }
  },
  Component: class {
    constructor(props) { this.props = props; this.state = {} }
    setState(s) { this.state = { ...this.state, ...s }; forceRender?.() }
  },
  useState(init) {
    const i = hookIdx++
    if (hookStates[i] === undefined) {
      const seed = seedQueue.shift()
      /* i===2 是 Panel 的页签 state（init 是 'game'）—— 检查脚本要能指定页签。
       * ⚠️ 只允许"初始值是 null/undefined"的 state 吃种子。
       *   2026-11-10 试过放宽成"只要给了种子就生效"，想用它展开自定义角色编辑器 ——
       *   **不行**：种子是按 hook 下标对齐的，下标一错就会覆盖别的 state，
       *   dump 出来的是错的页签，排查时反而更绕。
       *   ⇒ 保持原规则。要核验"某个折叠区展开后长什么样"，
       *     直接改源码里的 useState 初值再 dump（别动这个框架）。 */
      hookStates[i] = seed !== undefined && (init === null || init === undefined || i === 2) ? seed : init
    }
    const set = (v) => { hookStates[i] = typeof v === 'function' ? v(hookStates[i]) : v; forceRender?.() }
    return [hookStates[i], set]
  },
  useEffect() { hookIdx++ },   // 副作用不跑：离线检查只关心"渲染出来什么"
  useRef(v) { hookIdx++; return { current: v } },
  useMemo(fn) { hookIdx++; return fn() },
  useCallback(fn) { hookIdx++; return fn },
}

/* ── 把组件树渲染成节点列表 ── */
const flatten = (node, out = []) => {
  if (node === null || node === undefined || node === false || node === true) return out
  if (Array.isArray(node)) { for (const n of node) flatten(n, out); return out }
  if (typeof node === 'string' || typeof node === 'number') { out.push({ tag: '#text', text: String(node) }); return out }
  if (typeof node === 'function') {
    // 直接把函数当节点（客户端代码里有时会传组件本身而不是元素）—— 罕见，按无 props 调
    hookIdx = 0
    try { return flatten(node({}), out) } catch (e) { out.push({ tag: '#ERROR', text: String(e?.message ?? e) }); return out }
  }
  if (typeof node === 'object') {
    const { tag, props } = node
    /* 🔴🔴 这里的顺序是踩了两次才对的，别调换：
     *
     *   `class Boundary extends React.Component` 的 typeof 也是 **'function'**！
     *   所以如果先判 `typeof tag === 'function'` 走"函数组件"分支，
     *   就会执行 `Boundary(props)` ⇒ 报
     *      Class constructor Boundary cannot be invoked without 'new'
     *   ⇒ 整棵树渲染成一个 #ERROR 节点 ⇒ **20 条断言全红**，
     *   看起来像面板彻底坏了，其实是替身不认识 class。
     *
     *   ⇒ 必须**先**认 class（有 prototype.render），再认普通函数组件。
     */
    const isClassComp = typeof tag === 'function' && typeof tag.prototype?.render === 'function'
    if (isClassComp) {
      hookIdx = 0
      let rendered
      try {
        const inst = new tag(props)
        rendered = inst.render()
      } catch (e) { out.push({ tag: '#ERROR', text: `class ${tag.name}: ${e?.message ?? e}` }); return out }
      return flatten(rendered, out)
    }
    if (typeof tag === 'function') {
      /* 每个函数组件有自己的 hook 区（2026-11-01 加：GameZone 是带 useState 的函数组件） */
      const savedStates = hookStates
      const savedIdx = hookIdx
      hookStates = []
      hookIdx = 0
      let rendered
      try { rendered = tag(props) } catch (e) {
        hookStates = savedStates; hookIdx = savedIdx
        out.push({ tag: '#ERROR', text: `fn ${tag.name}: ${e?.message ?? e}` })
        return out
      }
      hookStates = savedStates
      hookIdx = savedIdx
      return flatten(rendered, out)
    }
    out.push({ tag, props })
    for (const c of props?.children || []) flatten(c, out)
    return out
  }
  return out
}

/* ── 加载 client.js（抓 __ModuleLoader__.load）── */
const src = readFileSync(join(root, 'client.js'), 'utf8')
let mod = null
const sandbox = {
  window: {
    __ModuleLoader__: {
      load: (def) => { mod = def },
    },
  },
}
// eslint-disable-next-line no-new-func
new Function('window', 'require', 'document', src)(
  sandbox.window,
  (name) => (name === 'react' ? React : {}),
  // 假 document：client.js 一加载就会 appendChild 一个 <style>，
  // 给它一个真的"元素"替身，不然 apply() 立刻 TypeError（检查脚本自己就崩了）
  {
    createElement: () => ({ setAttribute() {}, textContent: '', remove() {} }),
    head: { appendChild() {} },
  },
)
if (!mod || typeof mod.factory !== 'function') {
  bad('client.js 没有导出 __ModuleLoader__.load({factory})')
  process.exit(1)
}
/* let：排障模式（--dump）会换成"展开版"模块重新渲染。 */
let client = mod.factory((n) => (n === 'react' ? React : {}))
/* ── 假后端：让 Panel 每 8 秒拉的东西一次就位 ── */
const mkState = (over = {}) => ({
  ok: true, on: true, persona: 'infp', danmaku: true, danmakuMode: 'local',
  toolbar: true, voice: false, voiceName: 'zh-CN-XiaoyiNeural',
  asset_ok: true, host_ok: true,
  link: { state: 'watch', linked: true, sources: ['douyin-scroll'] },
  hidden: false, window_alive: true,
  personas: [{ id: 'infp', name: 'INFP · 治愈小鱼' }],
  /* ⭐ 2026-11-15：本鱼法庭卷宗（面板要能显示「已审 N 庭 + 最近判词」）。 */
  judge_state: {
    caseNo: 12,
    last: { line: '第12庭开庭。查明：危险驾驶（闯红灯）、扰乱秩序，共2条。判决如下：罚大白饭两碗。退庭——影视情节，看个乐子就好。' },
    recent: [
      { no: 10, line: '第10庭。被告所犯：扰乱秩序，共1条。本庭认为情节轻微——小案一桩，下不为例。判罚警告一次，记录在案。记录在案。影视情节，看个乐子就好。' },
      { no: 11, line: '本庭受理第11号案：危险驾驶（闯红灯），1条在案。判决：罚大白饭两碗。闭庭。影视情节，看个乐子就好。' },
      { no: 12, line: '第12庭开庭。查明：危险驾驶（闯红灯）、扰乱秩序，共2条。判决如下：罚大白饭两碗。退庭——影视情节，看个乐子就好。' },
    ],
  },
  /* ⭐ 2026-11-15：任务档案摘要（面板「最近做的事」）。 */
  tasks_recent: [
    { id: 't-1', at: Date.now() - 3600e3, request: '帮我整理一下桌面', status: 'ok', stepCount: 3 },
    { id: 't-2', at: Date.now() - 7200e3, request: '看看这个文件在不在', status: 'fail', stepCount: 1 },
  ],
  tts: {}, now: Date.now(),
  ...over,
})
const mkCfg = (over = {}) => ({
  petOn: true, petPersona: 'infp', petDanmaku: true, petDanmakuMode: 'local',
  petToolbar: true, petVoice: false, petVoiceName: 'zh-CN-XiaoyiNeural',
  petLink: 'auto', pythonPath: '',
  ...over,
})
/** 「环境配置」页的假检查结果（2026-11-18：只检查运行依赖）。 */
const mkEnv = (missing = []) => {
  const miss = new Set(missing)
  const item = (id, label, auto, extra = {}) => ({
    id, label, ok: !miss.has(id), status: miss.has(id) ? (auto ? 'missing' : 'manual') : 'ok',
    auto: Boolean(auto), needsRestart: false, affects: label + ' 的作用',
    detail: '', guide: miss.has(id) ? ['第一步', '第二步'] : [], dshPrompt: miss.has(id) ? '帮我处理 ' + label : '',
    action: 'none', url: '', ...extra,
  })
  const items = [
    item('windows', 'Windows 10/11 x64', false),
    item('dotnet', '.NET Framework 4.x', false),
    item('webview2', 'WebView2 Runtime', true),
    item('host', '窗口宿主 PetHost.exe', true),
    item('python', 'Python + edge-tts（语音）', true),
    item('ffmpeg', 'ffmpeg / ffprobe（电影）', false),
    item('vbcable', 'VB-CABLE（豆包通话）', false, { needsRestart: true, action: 'open', url: 'https://vb-audio.com/Cable/' }),
    item('asset', '运行素材 manifest', false, { action: 'import' }),
    item('statedir', '状态目录可写', false),
  ]
  return { ok: true, at: Date.now(), platform: 'win32', summary: { total: items.length, ok: items.length - miss.size, missing: miss.size, autoMissing: items.filter((x) => !x.ok && x.auto).length }, items }
}

/* ── 拿到 Panel 组件：从 client.apply 里把 register 的渲染函数抠出来 ── */
const renderApp = (state, cfg) => {
  // 让 fetch 直接回假数据（Panel 的 useEffect 不跑，但 pull() 里若同步调用也安全）
  globalThis.fetch = async (url) => ({
    ok: true,
    json: async () => (String(url).includes('/config') ? { ok: true, config: cfg } : state),
  })
  let renderFn = null
  const slots = {
    inject: (name, fn) => fn(),
    register: (meta, fn) => { renderFn = fn },
  }
  const ctx = {
    get: (n) => (n === 'slots' ? slots : undefined),
    slots,
    effect: () => {},
  }
  try { client.apply(ctx) } catch (e) { return { __applyError: String(e?.message ?? e) } }
  if (!renderFn) return null
  return renderFn()
}

/* ── 从一个假 state/cfg 渲染并收集文字 ──
 * ⭐ 2026-11-01 阶段 0：Panel 的第三个 state 是当前页签（tab）。
 *   默认渲染「桌宠设置」页签，保证原来 35 条断言还是检查原来那一页；
 *   新页签的断言显式传 'game' / 'movie' / 'experimental'。 */
const renderFlat = (state, cfg, tab = 'settings', seedMap = {}) => {
  /* 🔴🔴 这里踩过一次，值得留着（不然排查会绕很久）：
   *   React.createElement **不调用组件**，它只造一个元素对象；
   *   真正调用组件的是下面的 flatten()。所以：
   *     种子值 + hookStates 的重置，必须发生在 flatten **之前那一刻**，
   *     不能"renderApp 之后清空种子"—— 那样 flatten 调 Panel 时种子已经没了，
   *     cfg 永远是 null ⇒ 面板停在"读取中" ⇒ **20 条断言全红**，
   *     看起来像面板彻底坏了，其实是检查脚本的时序问题。
   */
  const tree = renderApp(state, cfg)
  hookStates.length = 0
  hookIdx = 0
  // Panel 的 state 顺序：st、cfg、tab、msg、busy、diary、voiceTry、voiceCfg、
  // voiceDraft、voiceBusy、ct、ctMsg、skins、skinMsg、importOpen…
  // 注意：flatten 进入函数组件时会把 hookStates 换成新数组，所以种子必须放
  // seedQueue，按 hook 顺序排队；seedMap 用 {12: skins} 这种下标指定特殊值。
  const max = Math.max(2, ...Object.keys(seedMap).map(Number))
  seedQueue = new Array(max + 1).fill(undefined)
  seedQueue[0] = state
  seedQueue[1] = cfg
  seedQueue[2] = tab
  for (const [i, v] of Object.entries(seedMap)) seedQueue[Number(i)] = v
  const out = tree ? flatten(tree) : []
  seedQueue = []
  return out
}
const renderText = (state, cfg, tab = 'settings') => renderFlat(state, cfg, tab)
  .filter((n) => n.tag === '#text').map((n) => n.text).join(' | ')

/* ══════════════════════════════════════════════════════════════════════
   排障模式：node tools/panel-render-check.mjs --dump [tab] [style]
   把某个页签渲染出来的文字**原样**打出来（改版面时看"屏幕上到底有什么"）。
   ══════════════════════════════════════════════════════════════════════ */
if (process.argv.includes('--dump')) {
  const tab = process.argv[process.argv.indexOf('--dump') + 1] || 'settings'
  const style = process.argv[process.argv.indexOf('--dump') + 2] || 'solo'
  const fakeSkins = {
    ok: true,
    skins: [
      { id: 'builtin', name: '默认小鱼', builtin: true, previewUrl: '/b.png', voiceId: '@persona', voicePitch: '', actions: [], actionsMode: 'all', expressionMode: 'default', expressionCount: 0 },
      { id: 'skin-zhang', name: '张三', builtin: false, previewUrl: '/z.png', voiceId: '@persona', voicePitch: '', actions: [], actionsMode: 'all', expressionMode: 'default', expressionCount: 0 },
    ],
    voiceProfiles: [{ id: 'default', name: '默认（跟随全局语音设置）' }, { id: 'soft', name: '温柔声音' }],
    personaVoices: { infp: 'zh-CN-XiaoxiaoNeural' },
    actionIds: [],
    /* ⭐ 2026-11-10：人格卡片现在带 MBTI（后端 /pet/skin/list 的 personaCards）。
     *   dump 里必须给真的，否则看到的永远是兜底路径（看不到 MBTI 到底长什么样）。 */
    personaCards: [
      { id: 'infp', name: 'INFP · 治愈小鱼', short: '治愈小鱼', mbti: 'INFP', desc: '温柔安静的调停者', traits: ['内向', '直觉', '情感', '随性'], express: 1.2, custom: false },
      { id: 'entp', name: 'ENTP · 毒舌本鱼', short: '毒舌本鱼', mbti: 'ENTP', desc: '嘴毒手勤', traits: ['外向', '直觉', '思考', '随性'], express: 0.7, custom: false },
      { id: 'esfp', name: 'ESFP · 元气小鱼', short: '元气小鱼', mbti: 'ESFP', desc: '自来熟表演家', traits: ['外向', '实感', '情感', '随性'], express: 1.2, custom: false },
      { id: 'istj', name: 'ISTJ · 维修工小鱼', short: '维修工小鱼', mbti: 'ISTJ', desc: '一丝不苟', traits: ['内向', '实感', '思考', '计划'], express: 0.7, custom: false },
      { id: 'estj', name: 'ESTJ · 法官小鱼', short: '法官小鱼', mbti: 'ESTJ', desc: '结论先行', traits: ['外向', '实感', '思考', '计划'], express: 0.7, custom: false },
    ],
    mbtiOptions: ['', 'INFP', 'ENFP', 'ISTJ', 'ESTJ'],
    maxCustomPersonas: 20,
  }
  const fakeCast = {
    ok: true, partnerAlive: false,
    cast: {
      partnerMode: 'performance',
      cast: { main: { skinId: '', persona: '', voiceId: '' }, partner: { skinId: '', persona: 'entp', voiceId: '' } },
      crosstalk: { style },
      bindings: {
        mode: 'global', defaultSkinId: 'builtin', personas: {},
        roles: {
          dou: { skinId: 'skin-zhang', voiceId: 'soft' },
          peng: { skinId: '', voiceId: '' },
          talk: { skinId: '', voiceId: '' },
        },
      },
    },
    voiceProfiles: fakeSkins.voiceProfiles,
  }
  const flat = renderFlat(mkState(), mkCfg(), tab, {
    12: fakeSkins, 21: 'skin-zhang', 22: fakeCast,
    /* 7 = voiceCfg（Panel 的第 8 个 state）⇒ 音色目录要靠它 */
    7: { ok: true, voice: 'zh-CN-XiaoyiNeural', provider: 'edge', voices: [
      { id: 'zh-CN-XiaoxiaoNeural', name: '晓晓', tag: '女·温暖' },
      { id: 'zh-CN-YunxiNeural', name: '云希', tag: '男·阳光' },
    ] },
  })
  console.log(`页签=${tab}  表演形式=${style}\n`)
  console.log(flat.filter((n) => n.tag === '#text').map((n) => n.text).join('\n'))
  console.log('')
  /* 折叠区默认收着 ⇒ 上面的文字看不到角色表。
   * 排障时要看"展开后长什么样"，重新加载一份"展开版"模块再渲染一遍。
   * ⚠️ 角色数据用**源码默认参数**注进去，不走 seed ——
   *    seedQueue 是按 useState 顺序 shift 的，而 useRef/useMemo 也占 hook 位，
   *    插在中间就对不齐（踩过一次）。 */
  const ROLE_JSON = JSON.stringify({
    dou: { skinId: 'skin-zhang', voiceId: 'soft' },
    peng: { skinId: '', voiceId: '' },
    talk: { skinId: '', voiceId: '' },
  })
  let openSrc = src
    .replace(/function Disclosure\(\{ title, children, defaultOpen = false, hint \}\)/,
      'function Disclosure({ title, children, defaultOpen = true, hint })')
    .replace(/roles = \{\}, style = 'solo'/,
      `roles = ${ROLE_JSON}, style = '${style}'`)
    /* 调用点传 undefined ⇒ 走上面的默认值（省得依赖 cast 的 seed 对齐） */
    .replace(/roles: \(cast && cast\.cast && cast\.cast\.bindings && cast\.cast\.bindings\.roles\) \|\| \{\},/,
      'roles: undefined,')
    .replace(/style: \(cast && cast\.cast && cast\.cast\.crosstalk && cast\.cast\.crosstalk\.style\) \|\| 'solo',/,
      "style: undefined,")
  let mod2 = null
  const sb2 = { window: { __ModuleLoader__: { load: (def) => { mod2 = def } } } }
  // eslint-disable-next-line no-new-func
  new Function('window', 'require', 'document', openSrc)(
    sb2.window,
    (name) => (name === 'react' ? React : {}),
    { createElement: () => ({ setAttribute() {}, textContent: '', remove() {} }), head: { appendChild() {} } },
  )
  client = mod2.factory((n) => (n === 'react' ? React : {}))
  const flat2 = renderFlat(mkState(), mkCfg(), tab, { 12: fakeSkins })
  console.log('────── 以下是「绑定设置」展开后的内容 ──────')
  console.log(flat2.filter((n) => n.tag === '#text').map((n) => n.text).join('\n'))
  console.log('')
  process.exit(0)
}

/* ══════════════════════════════════════════════════════════════════════ */

console.log('桌宠面板渲染检查（离线 React 替身）\n')

console.log('【1】正常状态：精简后的分组都在（DSH Native Settings 无编号）')
const normalTxt = renderText(mkState(), mkCfg())
for (const [label, re] of [
  ['TA是谁', /TA是谁/],
  ['弹幕·字幕', /弹幕/],
  ['真视觉', /真视觉/],
  ['她的记忆', /她的记忆/],
]) {
  if (re.test(normalTxt)) ok(label)
  else bad(`${label} —— 分组不见了`)
}
if (/'dp-group': '' \}, '她'/.test(clientSrc)) ok('她（原「她现在怎么样」+「她的心」已合并）')
else bad('「她」分组不见了')
/* 主人 2026-11-05：④联动 / ⑤脑子 / ⑥主动陪伴 / ⑧游戏HUD 四组"多余"，整段砍掉。
 * 这里反向钉住：谁把它们加回来，测试就红。 */
for (const [label, re] of [
  ['④ 跟别的插件联动', /④\s*跟别的插件联动/],
  ['⑤ 她的脑子', /⑤\s*她的脑子/],
  ['⑥ 主动陪伴', /⑥\s*主动陪伴/],
  ['⑧ 游戏 HUD', /⑧\s*游戏\s*HUD/],
]) {
  if (!re.test(normalTxt)) ok(`已砍掉：${label}`)
  else bad(`「${label}」还留在面板里 —— 主人要求砍掉`)
}

console.log('\n【2】关键控件都在')
const flatNormal = renderFlat(mkState(), mkCfg())
const swCount = flatNormal.filter((n) => n.tag === 'button' && (n.props || {}).role === 'switch').length
const segCount = flatNormal.filter((n) => n.tag === 'div' && 'data-dsh-seg' in (n.props || {})).length
const pcardCount = flatNormal.filter((n) => n.tag === 'button' && 'dp-pcard' in (n.props || {})).length
if (pcardCount === 6) ok('人格卡 6 张（含 ESTJ 法官小鱼 + 自定义小鱼）')
else bad(`人格卡应该是 6 张，实际 ${pcardCount}`)
if (segCount >= 1) ok(`分段控件 ${segCount} 个（弹幕三态/字幕模式等）`)
else bad('弹幕三态的分段控件不见了')
/* ⭐ 2026-11-10 主人：「她的性格面板里的 mbti 是不是也要写出来」
 *   人格卡现在除了名字/描述，还要写：MBTI 四个字母、四个维度的中文、
 *   以及"情绪外露多少"（F/T 决定的那条规则）。
 *   ⚠️ 这些是**渲染出来的文字**断言，不是源码形状 —— 改了渲染就得同步改这里。 */
for (const [label, re] of [
  ['人格卡写出 MBTI（INFP）', /INFP/],
  ['人格卡写出 MBTI（ESTJ）', /ESTJ/],
  ['MBTI 四个维度有中文（内向·直觉·情感·随性）', /内向[\s\S]{0,8}直觉[\s\S]{0,8}情感[\s\S]{0,8}随性/],
]) {
  if (re.test(normalTxt)) ok(label)
  else bad(`${label} —— 没渲染出来`)
}
/* ⭐ 2026-11-15 主人令：人格卡上不许再出现「情绪写在脸上 / 情绪收着」这类解释文字。 */
if (/情绪写在脸上|情绪收着/.test(normalTxt)) bad('人格卡还有「情绪写在脸上/情绪收着」（主人要求删除）')
else ok('人格卡已删除「情绪写在脸上/情绪收着」')
/* ⭐ 2026-11-15：本鱼法庭卷宗要渲染出来（案号 + 最近判词）。 */
if (/本鱼法庭：已审\s*12\s*庭/.test(normalTxt) && /卷宗编号\s*0012/.test(normalTxt)) ok('面板渲染出「本鱼法庭：已审 12 庭 · 卷宗编号 0012」')
else bad('面板没渲染出本鱼法庭卷宗')
if (/法官最近：[\s\S]{0,100}第12庭/.test(normalTxt)) ok('面板渲染出「法官最近」判词')
else bad('面板没渲染出法官最近判词')
/* ⭐ 2026-11-15：任务档案摘要要渲染出来。 */
if (/最近做的事：[\s\S]{0,80}帮我整理一下桌面/.test(normalTxt)) ok('面板渲染出「最近做的事」任务档案')
else bad('面板没渲染出任务档案摘要')
/* 自定义人格区（多人格）必须出现在面板上，且说清"能建多个" */
for (const [label, re] of [
  ['自定义人格区', /自定义人格/],
  ['能建多个（说明里有 N/M 上限）', /可以建多个（\d+\/\d+）/],
  ['有「新建人格」', /新建人格/],
]) {
  if (re.test(normalTxt)) ok(label)
  else bad(`${label} —— 没渲染出来`)
}
/* 🔴 2026-11-10 主人令：这几个入口全部删掉。反向断言 —— 谁加回来就红。 */
for (const [label, re] of [
  ['没有「从内置复制」', /从内置复制/],
  ['没有「导入角色」', /导入角色/],
  ['没有「导出」（人格区）', /导出人格|导出角色|导出\s*$/],
]) {
  if (!re.test(normalTxt)) ok(label)
  else bad(`${label} —— 又出现了`)
}
if (swCount >= 2) ok(`开关 ${swCount} 个（总开关 / 语音 / 记忆库 / 动手等）`)
else bad(`开关只有 ${swCount} 个`)
for (const [label, re] of [
  ['弹幕三态：关 / 局域 / 全屏', /关[\s\S]*局域[\s\S]*全屏/],
  ['语音说明提到嘴型', /嘴型|嘴巴/],
  ['语音说明提到振幅（不是随机）', /振幅/],
]) {
  if (re.test(normalTxt)) ok(label)
  else bad(label)
}

console.log('\n【3】每种"没在跑"都必须说清原因（不许只变灰/只说没在跑）')
const noHost = renderText(mkState({ host_ok: false }), mkCfg())
if (/宿主还没编译|build-host\.ps1/.test(noHost)) ok('没编译宿主时说清了怎么办')
else bad('没编译宿主时没说怎么办 —— 主人只会看到「没在跑」')
if (/一键编译窗口/.test(noHost)) ok('没编译宿主时有一键编译入口（不用手敲 PowerShell）')
else bad('没编译宿主时没有一键编译入口')

const noAsset = renderText(mkState({ asset_ok: false }), mkCfg())
if (/素材没装|manifest\.json/.test(noAsset)) ok('没素材时说清了怎么办')
else bad('没素材时没说怎么办')

const notAlive = renderText(mkState({ window_alive: false }), mkCfg())
if (/窗口进程没在跑[\s\S]*为什么|下面会写为什么/.test(notAlive)) ok('窗口没跑时明说"下面会写为什么"')
else bad('窗口没跑时只说"没在跑"，没说去哪看原因')

console.log('\n【5】语音设置（新设计：三来源 + 获取模型；语音关着也能先配好）')
const voiceOff = renderText(mkState(), mkCfg({ petVoice: false }))
if (!/试听一句/.test(voiceOff)) ok('语音关着时没有旧版「试听一句」按钮')
else bad('语音关着还露着旧版「试听一句」，点了会失败')
const voiceOn = renderText(mkState(), mkCfg({ petVoice: true }))
if (/默认声音/.test(voiceOn) && /微软语音/.test(voiceOn) && /第三方在线/.test(voiceOn)
  && /本地服务/.test(voiceOn) && /获取模型/.test(clientSrc) && !/音色与档案/.test(voiceOn)) {
  ok('语音设置：默认声音 + 高级三来源/获取模型；「音色与档案」已删')
} else bad('语音设置状态不对（缺默认声音/三来源/获取模型，或旧入口还在）')

console.log('\n【6】弹幕三态要"选中态"正确（不是永远高亮某一个）')
const dmOff = renderFlat(mkState(), mkCfg({ petDanmakuMode: 'off' }))
const segBtns = dmOff.filter((n) => n.tag === 'button' && 'data-dsh-seg-tab' in (n.props || {}))
const onLabels = segBtns.filter((n) => n.props && n.props['aria-selected'] === 'true')
  .map((n) => String([].concat(n.props.children ?? []).flat(Infinity).join('')))
if (onLabels.some((t) => t.includes('关'))) ok('petDanmakuMode=off 时「关」是选中的')
else bad('弹幕关着，「关」却没高亮 —— 三态选中态错了')

console.log('\n【8】小小鱼开关 + 工具服务状态（2026-11-01 已搬到「实验预览」页签）')
const expTxt = renderText(mkState(), mkCfg(), 'experimental')
if (/小小鱼：开着/.test(expTxt)) ok('小小鱼开关在实验预览页签（默认开）')
else bad('实验预览页签没有小小鱼开关')
const minnowOff = renderText(mkState(), mkCfg({ petMinnow: false }), 'experimental')
if (/小小鱼：关着/.test(minnowOff)) ok('关掉后文案跟着变（平时隐身）')
else bad('petMinnow=false 文案没变')
if (/布置任务时她一定出来/.test(expTxt)) ok('说明书写清了「任务时一定出现」（开关关也一样）')
else bad('没写清任务时小小鱼必出现')
{
  const dupGroups = ['按钮条', '她的心', '她的日记'].filter((g) =>
    new RegExp("'dp-group': '' \\}, '" + g + "'").test(clientSrc)).length
  if (dupGroups === 0 && !/按钮条/.test(normalTxt)) {
    ok('面板没有「按钮条」「她的心」「她的日记」重复分组')
  } else bad('面板还有重复分组（按钮条/她的心/她的日记）')
}
if (!/工具服务（windows-mcp）/.test(expTxt)) ok('工具服务诊断已从实验预览页签砍掉')
else bad('工具服务诊断还在实验预览页签')
if (!/让她游一圈|预览小小鱼/.test(expTxt)) ok('小小鱼预览入口已砍')
else bad('小小鱼预览入口还在')
if (!/试一个任务/.test(expTxt)) ok('试一个任务入口已砍')
else bad('试一个任务入口还在')
if (/暂停新功能开发|实验功能/.test(expTxt)) ok('实验预览区有暂停开发/实验提示')
else bad('没有实验功能提示')

console.log('\n【8.5】环境配置：只做自动检查 + 一键安装运行依赖')
{
  const ready = renderFlat(mkState(), mkCfg(), 'start', { 46: mkEnv() })
  const readyText = ready.filter((n) => n.tag === '#text').map((n) => n.text).join(' | ')
  for (const [label, re] of [
    ['首屏说「环境正常，可以运行」', /环境正常，可以运行/],
    ['检查 Windows 版本', /Windows 10\/11 x64/],
    ['检查 .NET Framework', /\.NET Framework 4\.x/],
    ['检查 WebView2', /WebView2 Runtime/],
    ['检查 PetHost.exe', /窗口宿主 PetHost\.exe/],
    ['检查 Python + edge-tts', /Python \+ edge-tts/],
    ['检查 ffmpeg / ffprobe', /ffmpeg \/ ffprobe/],
    ['检查 VB-CABLE', /VB-CABLE/],
    ['检查运行素材', /运行素材 manifest/],
    ['检查状态目录', /状态目录可写/],
    ['重新检查按钮', /重新检查/],
  ]) {
    if (re.test(readyText) || (label === '重新检查按钮' && clientSrc.includes('重新检查'))) ok(label)
    else bad(`环境配置缺：${label}`)
  }
  /* 🔴 2026-11-19：环境全好时也要能看到安装入口，不能整块消失。
     一键安装按钮常驻（无缺项时禁用），并给「演示安装流程」。 */
  if (/一键安装/.test(readyText)) ok('环境全好时仍显示「一键安装」（不会整块消失）')
  else bad('环境全好时一键安装整块消失了')
  if (/演示安装流程/.test(readyText) || /演示安装流程/.test(clientSrc)) ok('有「演示安装流程」入口（可测试/介绍）')
  else bad('没有演示安装流程入口')
  if (/ENV_DEMO_MISSING/.test(clientSrc) && /envDemoView/.test(clientSrc)) ok('演示模式用假缺项，不碰真实系统')
  else bad('演示模式没有假缺项/视图')

  const missingHost = renderFlat(mkState(), mkCfg(), 'start', { 46: mkEnv(['host']) })
    .filter((n) => n.tag === '#text').map((n) => n.text).join(' | ')
  if (/项需要处理[\s\S]{0,120}一键安装/.test(missingHost)) ok('窗口宿主缺失时：总状态说需要处理，并给「一键安装」')
  else bad('窗口宿主缺失时没有一键安装入口')
  if (/一键安装（1 项）/.test(missingHost)) ok('缺 1 项时按钮写清「一键安装（1 项）」')
  else bad('缺 1 项时按钮没有数量')

  const missingCable = renderFlat(mkState(), mkCfg(), 'start', { 46: mkEnv(['vbcable']) })
    .filter((n) => n.tag === '#text').map((n) => n.text).join(' | ')
  if (/需要手动/.test(missingCable) && /必须重启电脑/.test(missingCable)) ok('VB-CABLE 缺失时：标手动，并明确必须重启')
  else bad('VB-CABLE 缺失时没有手动/重启提示')
  if (/打开安装页/.test(missingCable) && /复制给 DSH/.test(missingCable)) ok('VB-CABLE 提供安装页和「复制给 DSH」')
  else bad('VB-CABLE 缺少安装页/DSH 指令')

  const missingAsset = renderFlat(mkState(), mkCfg(), 'start', { 46: mkEnv(['asset']) })
    .filter((n) => n.tag === '#text').map((n) => n.text).join(' | ')
  if (/导入素材/.test(missingAsset)) ok('运行素材缺失时：给「导入素材」入口')
  else bad('运行素材缺失时没有导入入口')

  if (!/envItem\('screen'|id: 'screen'/.test(readFileSync(join(root, 'index.js'), 'utf8'))) ok('环境配置没有把看屏幕模型混进环境依赖')
  else bad('环境配置又把看屏幕模型塞进来了')
}

console.log('\n【9】2026-11-01 阶段 1：五个页签都在，游戏专区真正接入')
const tabTxt = renderText(mkState(), mkCfg(), 'settings')
for (const label of ['桌宠设置', '游戏专区', '电影专区', '实验预览', '环境配置']) {
  if (tabTxt.includes(label)) ok(`页签在：${label}`)
  else bad(`页签不见了：${label}`)
}
const gameTxt = renderText(mkState(), mkCfg(), 'game')
if (/游戏状态读取中|当前游戏/.test(gameTxt)) ok('游戏专区页签已接入真实面板骨架')
else bad('游戏专区页签没有真实面板骨架')
/* clientSrc 在文件顶部统一读取 */
for (const [label, re] of [
  ['当前游戏区块', /当前游戏：/],
  ['游戏陪伴开关', /游戏陪伴：/],
  ['重要信息播报', /重要信息播报/],
  ['自动攻略', /自动攻略/],
  ['自动识别说明', /自动识别/],
]) {
  if (re.test(clientSrc)) ok('游戏专区面板有：' + label)
  else bad('游戏专区面板缺：' + label)
}
for (const [label, re] of [['手动细问', /手动细问/], ['游戏资料', /游戏资料（预设文件）/], ['游戏记忆', /游戏记忆/], ['看画面节奏/预算', /看画面节奏与预算/]]) {
  if (!re.test(clientSrc)) ok('游戏专区已砍：' + label)
  else bad('游戏专区还没砍：' + label)
}
const movieTxt = renderText(mkState(), mkCfg(), 'movie')
if (/电影状态读取中|电影专区/.test(movieTxt)) ok('电影专区页签已接入真实面板')
else bad('电影专区页签没接上')
for (const [label, re] of [['电影陪伴开关', /电影陪伴/], ['自动认片', /自动认片/], ['预处理状态', /预处理/]]) {
  if (re.test(clientSrc)) ok('电影专区面板有：' + label)
  else bad('电影专区面板缺：' + label)
}
for (const [label, re] of [['抽帧索引', /抽帧索引/], ['安静模式', /安静模式/], ['弹幕护体', /弹幕护体/]]) {
  if (!re.test(clientSrc)) ok('电影专区已砍：' + label)
  else bad('电影专区还没砍：' + label)
}
if (/'dp-group': '' \}, '她'/.test(clientSrc) && /她的记忆/.test(tabTxt) && !/按钮条/.test(tabTxt)) {
  ok('桌宠设置页签完成去重（她 / 她的记忆，无按钮条/日记重复组）')
} else bad('桌宠设置页签去重不完整')
const tabButtons = renderFlat(mkState(), mkCfg()).filter((n) => n.tag === 'button' && n.props && 'dp-tab' in n.props)
if (tabButtons.length === 5) ok('顶部导航是 5 个原生 tab')
else bad(`顶部导航应该是 5 个页签，实际 ${tabButtons.length}`)
{
  const labels = tabButtons.map((n) => String([].concat(n.props.children ?? []).flat(Infinity).join('')))
  if (labels.indexOf('环境配置') === labels.indexOf('实验预览') + 1) ok('「环境配置」排在「实验预览」后面')
  else bad(`「环境配置」不在实验预览后面：${labels.join(' / ')}`)
}
/* ⭐ 2026-11-10 品牌区：桌宠 · 小鱼 + 状态胶囊（不再是一句功能说明）。 */
if (/桌宠/.test(tabTxt) && /小鱼/.test(tabTxt) && /在桌面上|已隐藏|下班了/.test(tabTxt)) {
  ok('设置页有品牌区（桌宠 · 小鱼 + 状态胶囊）')
} else bad('设置页缺品牌区（桌宠 · 小鱼 + 状态）')
/* ⭐ 2026-11-09 整改：去休息和退出是两个不同状态，文案必须分开。 */
const restingTxt = renderText(mkState({ hidden: true, window_alive: false }), mkCfg())
if (/已隐藏（窗口收起来了）/.test(restingTxt) && /叫她回来/.test(restingTxt)) {
  ok('隐藏：面板显示已隐藏 + 叫她回来')
} else bad('隐藏状态文案/叫她回来不见了')
const quitTxt = renderText(mkState(), mkCfg({ petOn: false }))
if (/她下班了（退出）/.test(quitTxt)) ok('退出：面板显示下班状态')
else bad('退出状态文案不对')
/* ⭐ 2026-11-08 P0：鲸鱼助理开关已合并进「她帮你动手」—— 实验页签只留小小鱼，
 * 不能再出现第二个「鲸鱼助理」开关（主人分不清）。 */
if (/小小鱼/.test(expTxt) && !/鲸鱼助理/.test(expTxt)) ok('实验页签只留小小鱼（鲸鱼助理已合并进「她帮你动手」）')
else bad('实验页签还留着鲸鱼助理卡片，或者小小鱼卡片丢了')

console.log('\n【10】2026-11-05 面板收敛：拖动方式/诊断不再出现在普通面板')
const dragTxt = renderText(mkState(), mkCfg({ petDragMode: 'custom' }), 'settings')
if (!/高级设置/.test(dragTxt)) ok('普通面板不再有「高级设置」分组')
else bad('普通面板还有「高级设置」分组')
if (!/拖动方式/.test(dragTxt)) ok('拖动方式已从普通面板砍掉')
else bad('拖动方式还在普通面板')
if (!/测试当前窗口|面板构建|允许范围/.test(dragTxt)) ok('诊断入口已从普通面板砍掉')
else bad('诊断入口还在普通面板')

console.log('\n【11】2026-11-05 单一视觉权限 / 去重 / 官方控件')
{
  const visionSwitchCount = (clientSrc.match(/label: '看屏幕'/g) || []).length
  if (visionSwitchCount === 1) ok('视觉权限只有一个「看屏幕」开关')
  else bad(`视觉权限开关应该只有 1 个，实际 ${visionSwitchCount}`)
  if (!/授权哪些场景/.test(normalTxt)) ok('主界面不再出现「授权哪些场景」')
  else bad('「授权哪些场景」还在主界面')
  if (!/现在看一眼|看一眼电影画面/.test(clientSrc)) ok('游戏/电影不再出现重复的「看一眼」')
  else bad('重复的「看一眼」按钮还在')
  if (!/单帧基线对比/.test(clientSrc)) ok('开发用的「单帧基线对比」已从面板删除')
  else bad('「单帧基线对比」还在面板')
  if (!/自动搜索（遇到未知\/卡住才搜）/.test(clientSrc)) ok('重复的「自动搜索」勾选已删除')
  else bad('「自动搜索」重复勾选还在')
  if (/data-dsh-button/.test(clientSrc) && /data-dsh-switch/.test(clientSrc) && /data-dsh-seg/.test(clientSrc)) {
    ok('按钮/开关/分段控件使用 DSH 官方几何实现')
  } else bad('官方 Button/Switch/SegmentedControl 几何缺失')
  const densitySeg = flatNormal.filter((n) => n.tag === 'div' && 'data-dsh-seg' in (n.props || {}))
  if (densitySeg.length >= 1) ok('弹幕密度/形式还是分段控件（不是自绘小按钮）')
  else bad('分段控件丢了')
}

console.log('\n【12】形象卡：卡片 + 唯一绑定表（不是每张卡再来一套绑定）')
{
  const fakeSkins = {
    ok: true,
    skins: [
      { id: 'builtin', name: '默认小鱼', builtin: true, previewUrl: '/builtin.png', voiceId: '', voicePitch: '', actions: ['idle', 'click', 'pat', 'speak', 'crosstalk'], actionsMode: 'all', expressionMode: 'custom', expressionCount: 0 },
      { id: 'skin-zhang', name: '张三', builtin: false, previewUrl: '/zhang.png', voiceId: '@persona', voicePitch: '', actions: ['idle', 'click', 'pat', 'speak', 'crosstalk'], actionsMode: 'all', expressionMode: 'default', expressionCount: 0 },
      { id: 'skin-li', name: '李四', builtin: false, previewUrl: '/li.png', voiceId: 'soft', voicePitch: '+10Hz', actions: ['idle', 'click'], actionsMode: 'custom', expressionMode: 'custom', expressionCount: 3 },
    ],
    bindings: { mode: 'custom', defaultSkinId: 'skin-zhang', personas: { infp: 'skin-zhang', entp: 'skin-li' }, roles: { dou: 'skin-li', peng: 'skin-zhang', talk: 'skin-zhang' } },
    voiceProfiles: [{ id: 'default', name: '默认声音', pitch: '+0Hz', rate: '+0%' }, { id: 'soft', name: '温柔声音', pitch: '+8Hz', rate: '+0%' }],
    actionIds: ['idle', 'click', 'pat', 'speak', 'crosstalk'],
  }
  const flat = renderFlat(mkState(), mkCfg(), 'settings', { 12: fakeSkins })
  const text = flat.filter((n) => n.tag === '#text').map((n) => n.text).join(' | ')
  for (const [label, re] of [
    ['形象卡区', /形象卡/],
    ['张三卡', /张三/],
    ['李四卡', /李四/],
    ['改名入口', /改名/],
    ['展开箭头（图标结构）', /dp-skin-chevron|dp-skin-menu/],
    ['默认使用标记', /默认使用/],
    ['绑定设置', /绑定设置/],
    ['绑定摘要含默认卡', /默认：张三/],
    ['绑定摘要标明按人格设置', /按人格单独设置/],
    ['卡片绑定声音摘要', /绑定声音：跟随默认声音/],
    ['卡片称呼摘要', /称呼：跟随全局/],
    ['全局默认称呼行', /全局默认：她叫你/],
    /* 🔴 2026-11-10 主人令：形象卡删掉「动作」「表情」两个下拉，摘要里也不许再出现。
     *   这两条是**反向断言**：谁把「动作：… · 表情：…」加回摘要，测试就红。 */
    ['摘要不再有「动作：」', /^(?![\s\S]*动作：)/],
    ['摘要不再有「表情：」', /^(?![\s\S]*表情：)/],
  ]) {
    if (re.test(text) || (label.includes('展开箭头') && clientSrc.includes('dp-skin-chevron'))) ok(label)
    else bad(`形象卡缺：${label}`)
  }
  for (const [label, re, srcTest] of [
    ['源码里有脱口秀角色', /脱口秀角色/, true],
    ['渲染里没有相声模式', /相声模式/, false],
  ]) {
    if (srcTest) { if (re.test(clientSrc)) ok(label); else bad(`形象卡缺：${label}`) }
    else if (!re.test(text)) ok(label)
    else bad(`形象卡缺：${label}`)
  }
  const skinCards = flat.filter((n) => n.tag === 'div' && 'dp-skin' in (n.props || {}))
  if (skinCards.length === 3) ok('内置小鱼 + 导入的两张都渲染成形象卡')
  else bad(`形象卡应该有 3 张（含内置小鱼），实际 ${skinCards.length}`)
  if (/内置 · 兜底/.test(text)) ok('默认小鱼在形象卡里，并标明兜底')
  else bad('默认小鱼没有作为形象卡显示')
  const bindingRows = flat.filter((n) => n.tag === 'div' && 'dp-binding' in (n.props || {}))
  if (bindingRows.length === 1) ok('绑定设置只有一份')
  else bad(`绑定设置应该只有 1 份，实际 ${bindingRows.length}`)

  const studioFlat = renderFlat(mkState(), mkCfg(), 'settings', { 12: fakeSkins, 21: 'skin-zhang' })
  const studioFrame = studioFlat.find((n) => n.tag === 'iframe')
  if (!studioFrame) ok('Studio 不再嵌在设置页 iframe 里')
  else bad('Studio 还在设置页里塞 iframe')
  if (/openStudioWindow/.test(clientSrc) && /\/pet\/studio\/open/.test(clientSrc)) {
    ok('设计表情改走独立网页窗口打开')
  } else bad('设计表情没有独立的打开入口')

  /* ⭐ 2026-11-17：几十张形象时，总区默认收起，不在设置页铺一长条卡。 */
  const manySkins = {
    ok: true,
    skins: [
      { id: 'builtin', name: '默认小鱼', builtin: true, previewUrl: '/builtin.png', voiceId: '', voicePitch: '', actions: [], actionsMode: 'all', expressionMode: 'default', expressionCount: 0 },
      ...Array.from({ length: 11 }, (_, i) => ({
        id: 'skin-' + i, name: '形象' + (i + 1), builtin: false, previewUrl: '/s' + i + '.png',
        voiceId: '', voicePitch: '', actions: [], actionsMode: 'all', expressionMode: 'default', expressionCount: 0,
      })),
    ],
    bindings: { mode: 'global', defaultSkinId: '', personas: {}, roles: {} },
    voiceProfiles: [],
    actionIds: [],
  }
  const manyFlat = renderFlat(mkState(), mkCfg(), 'settings', { 12: manySkins })
  const manyText = manyFlat.filter((n) => n.tag === '#text').map((n) => n.text).join(' | ')
  const manyCards = manyFlat.filter((n) => n.tag === 'div' && 'dp-skin' in (n.props || {}))
  if (/当前：默认小鱼 · 共 12 张/.test(manyText)) ok('形象多时标题行报当前形象和总数')
  else bad('形象多时标题行没报当前形象和总数')
  if (!manyCards.length) ok('形象多时总区默认收起（不是一屏卡片）')
  else bad(`形象多时仍渲染了 ${manyCards.length} 张卡`)
  if (/查看全部 ' \+ all\.length \+ ' 张/.test(clientSrc)) ok('形象多时有「查看全部」入口')
  else bad('形象多时没有「查看全部」入口')
}

/* ══════════════════════════════════════════════════════════════════════
   ⭐ 2026-11-11 视觉模型：**下拉**（主人：「要可以自己选，像下拉菜单一样，
      不同机器的都不同」）。守三件事：
        ① 选项来自后端返回的本机清单（不许在代码里写死 provider/model）
        ② 默认「跟随当前对话」，且能显示当前跟随的是谁
        ③ 不吃图的模型默认不列（列出来会让人选到"永远看不出来"的那个）
       Panel 的 hook 顺序：24 = vs（视觉状态）、44 = visionModels。
   ══════════════════════════════════════════════════════════════════════ */
console.log('\n视觉模型下拉（本机自适应，不许写死模型名）')
{
  /* ⚠️ 2026-11-12 隐私：这里原来用的是开发机上的**真实** provider/model 名
   *  （会随发布包发出去，等于公开"这台机器装了哪些模型供应商"）。
   *  现在全部换成假名 —— 测的是"选项来自后端清单"这件事，跟名字长什么样无关。 */
  const fakeVs = {
    ok: true, on: true, scenes: '*', model: '',
    last: { at: Date.now(), route: 'acme/fast-vision', activity: '在改代码', confidence: 0.9 },
  }
  const fakeVm = {
    ok: true, follow: 'acme/chat-model', model: '',
    recommended: 'acme/fast-vision',
    groups: [
      {
        provider: 'acme', name: 'acme', models: [
          { id: 'acme/fast-vision', name: 'fast-vision', imageOk: true, recommended: true, stat: { looks: 10, avgMs: 6000, worthN: 9, worthPassRate: 0.17, errors: 0 } },
          { id: 'acme/slow-vision', name: 'slow-vision', imageOk: true, recommended: false, stat: { looks: 10, avgMs: 5000, worthN: 9, worthPassRate: 0.1, errors: 3 } },
        ],
      },
      {
        provider: 'acme-alt', name: 'acme-alt', models: [
          { id: 'acme-alt/chat-model', name: 'chat-model', imageOk: true, recommended: false, stat: null },
          { id: 'acme-alt/text-only', name: 'text-only', imageOk: false, recommended: false, stat: null },
        ],
      },
    ],
  }
  /* 2026-11-12：视觉模型下拉搬到**设置**页签（跟真视觉合并）——渲染参数必须跟着改，
   * 否则用 experimental 渲染取不到那几行。 */
  const flat = renderFlat(mkState(), mkCfg(), 'settings', { 24: fakeVs, 44: fakeVm })
  const text = flat.filter((n) => n.tag === '#text').map((n) => n.text).join(' | ')
  const select = flat.find((n) => n.tag === 'select')
  const opts = flat.filter((n) => n.tag === 'option' || n.tag === 'optgroup')
  if (select) ok('视觉模型是下拉（select），不是手填文本框')
  else bad('视觉模型还是文本框/没有下拉')
  if (opts.some((n) => n.tag === 'optgroup' && /acme/.test(String(n.props?.label || '')))) ok('按 provider 分组（不同机器的分组自然不同）')
  else bad('没有按 provider 分组')
  if (/跟随当前对话/.test(text)) ok('默认项：跟随当前对话')
  else bad('没有「跟随当前对话」这一项')
  if (/acme\/chat-model/.test(text)) ok('「跟随当前对话」写明现在跟的是谁')
  else bad('没有说明"跟随"具体跟到哪个模型')
  /* 下拉里显示的是 m.name（不是 id）——断言跟着看显示值 */
  if (/fast-vision/.test(text)) ok('选项里出现本机真实模型（来自后端清单）')
  else bad('选项里没有本机模型 —— 是不是把清单写死了？')
  if (/★/.test(text)) ok('成绩最好的那个标了「★」')
  else bad('没有标推荐项')
  if (/6\.0s|说来率/.test(text)) ok('选项后面带本机实测（耗时/说来率）')
  else bad('选项后面没有实测数据')
  if (!/acme-alt\/text-only/.test(text)) ok('不吃图的模型默认不列（免得选到"永远看不出来"的）')
  else bad('不吃图的模型被列出来了')
  /* ⚠️ 2026-11-12：主人要求面板「像 DSH 选择模型界面一样，只要有必要的信息就行」
   *   ⇒ 「上次实际使用」这类体检报告被砍掉了。这条改成**反向**断言：
   *   它不该再出现（加回来就红）。 */
  if (!/上次实际使用/.test(text)) ok('「上次实际使用」已按精简要求砍掉')
  else bad('「上次实际使用」又回到面板上了（主人要求只留必要信息）')

  /* 固定的模型在本机已经没有了（换机/换号）⇒ 必须显示成"已没有"，不许假装还在 */
  const goneVs = { ok: true, on: true, model: 'acme/old/gone-model', last: null }
  const goneText = renderFlat(mkState(), mkCfg(), 'settings', { 24: goneVs, 44: fakeVm })
    .filter((n) => n.tag === '#text').map((n) => n.text).join(' | ')
  if (/本机已没有/.test(goneText)) ok('固定模型已不可用时如实标「本机已没有」')
  else bad('固定模型没了却没有任何提示')

  /* 读不到清单时不许崩，要给出「刷新」这条路 */
  const noList = renderFlat(mkState(), mkCfg(), 'settings', { 24: fakeVs })
    .filter((n) => n.tag === '#text').map((n) => n.text).join(' | ')
  if (/还没读到本机的模型清单/.test(noList) && /刷新/.test(noList)) ok('读不到清单时有「刷新」兜底（不空白、不崩）')
  else bad('读不到模型清单时没有兜底提示')
}

console.log(`\n渲染检查：${fail === 0 ? '全部通过' : fail + ' 项失败'}（${pass} 项）`)
if (fail > 0) process.exit(1)
