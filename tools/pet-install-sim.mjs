/**
 * tools/pet-install-sim.mjs —— **模拟不同用户怎么用**，重点是安装/启用那一刻
 * ============================================================================
 * 2026-11-07 主人：「你再仔细找找还有多少隐藏bug，你模拟用户可能会怎样使用，
 *   重点是安装启用的时候，你要模拟不同用户会怎样使用，不能靠用户自己发现bug」
 *
 * 这个脚本**真的把插件跑起来**（不是复刻它的逻辑）：
 *   · import 真 index.js，调真的 apply(ctx, config)
 *   · ctx.effect 照常执行（这样 HTTP 路由会真的注册上）
 *   · config.petOn = false ⇒ keeper 不会拉起第二个桌宠窗口（不打扰主人的屏幕）
 *   · 家目录指向临时目录 ⇒ 不碰主人真的配置
 *   · 全部清理由脚本自己收尾，进程一定退出
 *
 * 模拟的用户：
 *   A. 刚装上、第一次打开设置页（全新空目录）
 *   B. 从老版本升级（老 config.json 缺新字段）
 *   C. 家目录路径带空格和中文（"C:\Users\张三\桌面\桌 宠"）
 *   D. 老 registry（升级前留下的形象库）
 *   E. 家目录不可写（只读 / 没权限）
 *   F. 插件被禁用（后端完全不在）
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, chmodSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const { apply } = await import(pathToFileURL(join(root, 'index.js')).href)

let pass = 0
let fail = 0
const notes = []
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }
const is = (cond, m) => (cond ? ok(m) : bad(m))
const note = (m) => { notes.push(m); console.log(`  📌 ${m}`) }

const cleanups = []

/** 起一个真插件（家目录在 scratch），返回它的 HTTP 调用器。 */
async function boot(home, config = {}, opts = {}) {
  const cleanupsLocal = []
  let route = null
  const ctx = {
    logger: { info: (m) => { if (opts.verbose) console.log('    [log] ' + m) }, warn() {}, error() {} },
    get: (n) => (opts.get && opts.get(n)),
    provide: () => {},
    effect: (fn) => { const c = fn(); if (typeof c === 'function') cleanupsLocal.push(c) },
    webServer: {
      register: (r) => { if (r && r.path === '/api/deskpet') route = r.handler },
      getOrigin: () => 'http://127.0.0.1:52110',
    },
  }
  apply(ctx, { home, petOn: false, ...config })
  cleanups.push(...cleanupsLocal)
  const call = async (method, url, body = null, headers = {}) => {
    if (!route) throw new Error('路由没注册上')
    const chunks = []
    const res = {
      statusCode: 200, headersSent: false, headers: {},
      writeHead(code, h) { this.statusCode = code; this.headers = h || {}; this.headersSent = true },
      write(c) { chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c))) },
      end(c) { if (c) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c))); this.done = true },
      on() {}, once() {}, emit() {},
    }
    const req = {
      method, url, headers: { host: '127.0.0.1:52110', ...headers },
      on() {}, once() {}, removeListener() {},
    }
    let buf = null
    if (body !== null) {
      buf = Buffer.from(JSON.stringify(body))
      req.headers['content-type'] = 'application/json'
      req.headers['content-length'] = String(buf.length)
      /* 插件用 await readBody(req) —— 造一个能读的流 */
      let pos = 0
      req.on = (ev, cb) => {
        if (ev === 'data') cb(buf.subarray(pos)); pos = buf.length
        if (ev === 'end') cb()
        return req
      }
      req[Symbol.asyncIterator] = async function* () { yield buf }
    }
    await route(req, res, new URL(url, 'http://127.0.0.1'))
    const text = Buffer.concat(chunks).toString('utf8')
    let json = null
    try { json = JSON.parse(text) } catch { /* 不是 JSON（静态资源等） */ }
    return { status: res.statusCode, json, text }
  }
  return { call, cleanupsLocal }
}

const scratch = mkdtempSync(join(tmpdir(), 'pet-sim-'))
console.log('模拟不同用户的安装/使用（真插件 + 临时家目录）\n')

/* ══════════════ A. 刚装上、第一次打开设置页 ══════════════ */
console.log('A. 新用户：全新安装，什么都没有')
{
  const home = join(scratch, 'A-fresh')
  const { call } = await boot(home)
  const st = await call('GET', '/api/deskpet/state')
  is(st.status === 200 && st.json && st.json.ok === true, '第一次打开设置页：/state 正常')
  is(st.json && st.json.persona === 'infp', '默认人格是 infp')

  const skins = await call('GET', '/api/deskpet/pet/skin/list')
  is(skins.status === 200 && skins.json && skins.json.ok === true, '形象库接口正常（空列表也不报错）')
  is(skins.json && Array.isArray(skins.json.skins) && skins.json.skins.length >= 1,
    '至少给一张内置小鱼兜底（不让主人面对空白）')

  const cast = await call('GET', '/api/deskpet/pet/cast/state')
  is(cast.status === 200 && cast.json && cast.json.ok === true, '双桌宠名册接口正常')

  const voice = await call('GET', '/api/deskpet/pet/voice/store')
  is(voice.status === 200 && voice.json && voice.json.ok === true, '语音设置接口正常')

  const diary = await call('GET', '/api/deskpet/pet/diary')
  is(diary.status === 200 && diary.json && diary.json.ok === true, '日记接口正常（新用户是空的，不是报错）')

  const thoughts = await call('GET', '/api/deskpet/pet/thoughts')
  is(thoughts.status === 200 && thoughts.json && thoughts.json.ok === true, '心事接口正常')

  const cfg = await call('GET', '/api/deskpet/config')
  is(cfg.status === 200 && cfg.json && cfg.json.ok === true, '配置接口正常')
  is(cfg.json && cfg.json.config && typeof cfg.json.config.petPersona === 'string', '配置里有值（面板不是空的）')

  /* 新用户改一个设置 → 落盘 → 再读 */
  const patch = await call('POST', '/api/deskpet/config', { petPersona: 'entp' })
  is(patch.status === 200, '第一次改设置成功')
  const cfg2 = await call('GET', '/api/deskpet/config')
  is(cfg2.json && cfg2.json.config.petPersona === 'entp', '改完立刻能读回来')
  is(existsSync(join(home, 'config.json')), '配置落盘了（重开还在）')
}

/* ══════════════ B. 从老版本升级 ══════════════ */
console.log('\nB. 老用户升级：老配置里没有新加的字段')
{
  const home = join(scratch, 'B-upgrade')
  mkdirSync(home, { recursive: true })
  /* 2026-10 的老配置：没有 petDanmakuForm / petDanmakuPresetOff / petDragMode / petMinnow */
  writeFileSync(join(home, 'config.json'), JSON.stringify({
    petOn: true, petPersona: 'entp', petDanmaku: true, petDanmakuMode: 'full',
    petSubtitleMode: 'live', petVoice: true, petVoiceName: 'zh-CN-XiaoxiaoNeural',
    petLink: 'auto', petToolbar: false,
  }, null, 2), 'utf8')
  const { call } = await boot(home, { petPersona: 'infp', petDanmakuMode: 'off', petSubtitleMode: 'normal' })
  const cfg = await call('GET', '/api/deskpet/config')
  const c = cfg.json.config
  is(c.petPersona === 'entp', `老用户的人格没被表单默认值冲掉（entp，实际 ${c.petPersona}）`)
  is(c.petDanmakuMode === 'full', `老用户的弹幕模式没被冲掉（full，实际 ${c.petDanmakuMode}）`)
  is(c.petSubtitleMode === 'live', `老用户的字幕模式没被冲掉（live，实际 ${c.petSubtitleMode}）`)
  is(c.petVoice === true, '老用户的语音开关没被冲掉')
  is(c.petToolbar === false, '老用户"藏按钮条"没被冲掉')
  /* 新字段要有默认值，不能是 undefined（面板会显示空） */
  is(typeof c.petDanmakuForm === 'string' && c.petDanmakuForm !== '', `新字段 petDanmakuForm 有默认值（${c.petDanmakuForm}）`)
  is(typeof c.petDanmakuPresetOff === 'boolean', '新字段 petDanmakuPresetOff 有默认值')
  is(typeof c.petDragMode === 'string' && c.petDragMode !== '', `新字段 petDragMode 有默认值（${c.petDragMode}）`)
  is(typeof c.petMinnow === 'boolean', '新字段 petMinnow 有默认值')
}

/* ══════════════ C. 家目录路径带空格和中文 ══════════════ */
console.log('\nC. 路径带空格和中文的用户（"C:\\Users\\张三\\桌面\\桌 宠"）')
{
  const home = join(scratch, 'C 路径 张三 桌 宠')
  const { call } = await boot(home)
  const patch = await call('POST', '/api/deskpet/config', { petPersona: 'esfp' })
  is(patch.status === 200, '带空格的路径能写配置')
  const cfg = await call('GET', '/api/deskpet/config')
  is(cfg.json && cfg.json.config.petPersona === 'esfp', '带空格的路径能读回配置')
  const skins = await call('GET', '/api/deskpet/pet/skin/list')
  is(skins.status === 200, '带空格的路径能读形象库')
}

/* ══════════════ D. 升级前留下的老 registry ══════════════ */
console.log('\nD. 老 registry（升级前的老形象库）')
{
  const home = join(scratch, 'D-old-registry')
  mkdirSync(join(home, 'skins'), { recursive: true })
  /* 老 registry：没有 builtin、没有 personaVoices、skins 里的卡没有 voiceId。
     ⚠️ 目录也得有 —— 现实里升级时素材目录是在的（只有 registry 是老的）。 */
  mkdirSync(join(home, 'skins', 'old-fish'), { recursive: true })
  writeFileSync(join(home, 'skins', 'old-fish', 'manifest.json'),
    JSON.stringify({ id: 'old-fish', name: '老鱼', psd: 'model.psd' }), 'utf8')
  writeFileSync(join(home, 'skins', 'registry.json'), JSON.stringify({
    schema: 'deskpet-skins/v1', current: 'old-fish',
    skins: { 'old-fish': { id: 'old-fish', name: '老鱼', psd: 'model.psd', boundPersonas: ['infp'] } },
  }, null, 2), 'utf8')
  const { call } = await boot(home)
  const skins = await call('GET', '/api/deskpet/pet/skin/list')
  is(skins.status === 200 && skins.json.ok, '老 registry 不炸')
  const list = skins.json.skins || []
  is(list.some((s) => s.id === 'old-fish'), '老形象还在列表里（没被升级吃掉）')
  is(list.some((s) => s.builtin), '内置小鱼也补上了（老 registry 没有 builtin 字段）')
  is(skins.json.personaVoices && typeof skins.json.personaVoices === 'object', 'personaVoices 有值（老 registry 没有这字段）')
  is(skins.json.bindings && skins.json.bindings.roles, 'bindings.roles 有结构（角色表不会因为老 registry 而缺块）')
}

/* ══════════════ E. 家目录不可写 ══════════════ */
console.log('\nE. 家目录没权限 / 不可写')
{
  const home = join(scratch, 'E-readonly')
  mkdirSync(home, { recursive: true })
  let crashed = null
  let call = null
  try {
    const b = await boot(home)
    call = b.call
    const r = await call('POST', '/api/deskpet/config', { petPersona: 'istj' })
    is(r.status === 200, '目录可写时配置能存')
  } catch (e) {
    crashed = e
  }
  if (crashed) {
    bad('家目录有问题时插件直接崩了：' + String(crashed.message || crashed))
    note('主人遇到的是"面板整个空白/插件报错"，不是一句人话提示')
  } else {
    /* 目录变成只读再试 */
    try { chmodSync(home, 0o555) } catch { }
    try {
      const r2 = await call('POST', '/api/deskpet/config', { petPersona: 'istj' })
      if (r2.status === 200) ok('目录只读时也没崩（返回了正常响应）')
      else bad('目录只读时返回了 ' + r2.status + '（主人会看到"保存失败"？）')
    } catch (e) {
      bad('目录只读时崩了：' + String(e.message || e))
    }
    try { chmodSync(home, 0o755) } catch { }
  }
}

/* ══════════════ F. 插件被禁用（后端完全不在） ══════════════ */
console.log('\nF. 插件被禁用时，面板会怎样')
{
  /* 面板用的是 fetch；后端不在 ⇒ fetch 抛错 / 返回非 JSON。
     这里断言 client.js 对"读不到后端"的处理（源码层面）。 */
  const client = readFileSync(join(root, 'client.js'), 'utf8')
  is(/catch/.test(client), '面板对请求失败有兜底')
  is(/读取中/.test(client), '面板有"读取中"状态（不会白屏无反馈）')
  is(/'dp-boundary'/.test(client) || /Boundary/.test(client), '面板有错误边界（一个组件炸了不会整块空白）')
}

/* ══════════════ G. 写盘失败：主人以为存上了，其实没有 ══════════════ */
console.log('\nG. 家目录写不进去（磁盘满 / 只读 / 被杀软锁）')
{
  const home = join(scratch, 'G-writefail')
  mkdirSync(home, { recursive: true })
  const { call } = await boot(home)
  await call('POST', '/api/deskpet/config', { petPersona: 'entp' })
  /* 让 config.json 变成一个**目录** ⇒ 写它必然失败（EISDIR），跨平台可复现 */
  rmSync(join(home, 'config.json'), { force: true })
  mkdirSync(join(home, 'config.json'), { recursive: true })
  const r = await call('POST', '/api/deskpet/config', { petPersona: 'istj' })
  const told = r.json && r.json.ok === true
  if (told) {
    bad('写盘失败时接口仍然回 ok:true ⇒ 面板会说"已保存"，重启后设置全丢，主人零提示')
    note('实测链：改设置 → 面板说"已保存" → 重启 DSH → 设置全没了，全程没有任何提示')
  } else {
    ok('写盘失败时接口如实报告失败')
  }
  const g = await call('GET', '/api/deskpet/config')
  note('写盘失败后内存里的值 = ' + (g.json && g.json.config && g.json.config.petPersona) + '（内存改了、盘上没改）')
}

/* ══════════════ H. registry 里的卡，素材目录没了 ══════════════ */
console.log('\nH. 素材目录没了（换机器只拷了 registry / 手工清理 / 被杀软隔离）')
{
  const home = join(scratch, 'H-ghost')
  mkdirSync(join(home, 'skins'), { recursive: true })
  writeFileSync(join(home, 'skins', 'registry.json'), JSON.stringify({
    schema: 'deskpet-skins/v1', current: 'ghost',
    skins: { ghost: { id: 'ghost', name: '幽灵卡', psd: 'model.psd' } },
  }), 'utf8')
  const { call } = await boot(home)
  await new Promise((r) => setTimeout(r, 2500))
  let ws = null
  try { ws = JSON.parse(readFileSync(join(home, 'pet-window-state.json'), 'utf8')) } catch { }
  const list = await call('GET', '/api/deskpet/pet/skin/list')
  const ids = (list.json.skins || []).map((s) => s.id)
  is(!ids.includes('ghost'), '目录没了的卡不会出现在面板列表里（不假装它还在）')
  if (ws) {
    /* 🔴 这是**bug**：运行时还在用那个已经不存在的 id，
     *   素材回退成内置小鱼 ⇒ 主人看到的是"我那张卡不见了，她变回默认小鱼了"，
     *   而面板里根本没有这张卡，也没有任何解释。
     *   正确做法：运行时应该只认**目录真在**的卡，回落到内置小鱼，并说一声。 */
    is(ws.skin_id !== 'ghost', '运行时不再用一张目录已经没了的卡（她要么用回内置小鱼，要么被清掉）')
    /* 面板要能说出"有几张形象的素材不见了" */
    is(Array.isArray(list.json.missingSkins) && list.json.missingSkins.length > 0,
      '面板能拿到"素材不见了的卡"清单（能告诉主人他的卡去哪了）')
    note('现象：主人说"我那张卡不见了，她变回默认小鱼了"，而面板里根本没有这张卡，也没有任何解释')
  }
}

/* ══════════════ K. 语音合成失败，主人知道吗 ══════════════ */
console.log('\nK. 语音合成失败时，主人能不能知道原因')
{
  const client = readFileSync(join(root, 'client.js'), 'utf8')
  const idx = readFileSync(join(root, 'index.js'), 'utf8')
  /* 后端已经记了失败原因，还放进 /state 了 */
  is(/lastError/.test(idx), '后端记了语音失败原因（ttsStats.lastError）')
  is(/tts: \{ \.\.\.ttsStats \}/.test(idx), '后端把 tts 统计放进 /state 了')
  /* 但面板不读 ⇒ 主人永远不知道 */
  is(/st\.tts|st\?\.tts/.test(client), '面板读 st.tts，把"她没出声"的原因告诉主人')
  /* 试听失败时，后端给的真原因不能被丢掉 */
  is(/content-type/.test(client) || /r\.json\(\)/.test(client),
    '面板试听失败时读后端的错误正文（别只抛一个泛泛的解码错误）')
}

/* ══════════════ I. 家目录路径被占 / 建不出来 ══════════════ */
console.log('\nI. 家目录路径有问题（路径被一个文件占了）')
{
  const asFile = join(scratch, 'I-not-a-dir')
  writeFileSync(asFile, 'x')
  let crashed = null
  try {
    await boot(asFile)
  } catch (e) { crashed = e }
  if (crashed) {
    bad('家目录建不出来时 apply 直接抛异常 ⇒ 插件整个加载失败，主人看到的是 DSH 的通用报错')
    note('实测：EEXIST: file already exists, mkdir …（没有任何人话提示）')
  } else {
    ok('家目录建不出来时插件没有崩')
  }
}

/* ══════════════ J. 没有 APPDATA / DSH_HOME ══════════════ */
console.log('\nJ. 服务/计划任务场景：APPDATA 和 DSH_HOME 都没设')
{
  const oldA = process.env.APPDATA
  const oldH = process.env.DSH_HOME
  const oldU = process.env.USERPROFILE
  delete process.env.APPDATA
  delete process.env.DSH_HOME
  /* 把"用户主目录"也指到临时目录，免得真往主人的家目录里写东西 */
  const fakeHome = join(scratch, 'J-fakehome')
  mkdirSync(fakeHome, { recursive: true })
  process.env.USERPROFILE = fakeHome
  try {
    const { call } = await boot(undefined, {})   // **没有 home**
    /* stateDirOf 会落到某个兜底位置 —— /config 的 GET 会回 home（真实路径） */
    const g = await call('GET', '/api/deskpet/config')
    const fell = (g.json && g.json.home) || '(没回)'
    /* 🔴 2026-11-07 修：以前会落到**当前工作目录**下的 deskpet/
     *   （插件仓库里就会凭空长出一个 deskpet/；DSH 里 cwd 可能是 Program Files，
     *    写不进去 ⇒ 静默丢设置）。现在兜底到用户主目录。 */
    is(!String(fell).startsWith(process.cwd()), '没有 home 时不会落到当前工作目录（不往 DSH 安装目录里写）')
    is(String(fell).startsWith(fakeHome), '没有 home 时落到用户主目录（可写的地方）')
    note('没有 home 且没有 APPDATA/DSH_HOME 时，状态目录落到：' + fell)
    await call('GET', '/api/deskpet/state')
  } catch (e) {
    note('没有 home 时 apply 抛了：' + String(e.message || e).slice(0, 100))
  } finally {
    if (oldA !== undefined) process.env.APPDATA = oldA
    if (oldH !== undefined) process.env.DSH_HOME = oldH
    if (oldU !== undefined) process.env.USERPROFILE = oldU
  }
}

console.log('\n──────────────── 结论 ────────────────')
console.log(`${pass} 通过 / ${fail} 失败`)
if (notes.length) {
  console.log('\n📌 现场观察：')
  for (const n of notes) console.log('   ' + n)
}
for (const c of cleanups) { try { c() } catch { } }
try { rmSync(scratch, { recursive: true, force: true }) } catch { }
process.exit(fail ? 1 : 0)
