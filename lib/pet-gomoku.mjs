// lib/pet-gomoku.mjs —— 桌宠「棋局辅助模式」的五子棋引擎（纯算法、零依赖）
// ============================================================================
// 分工：视觉模块负责从屏幕识别棋盘；本模块只做「棋局表示 / 规则判定 / 推荐落子」，
// 全部输入走参数，无 IO、无时钟，可在 node 里直接单测。
//
// ## 算法依据（为什么长这样）
//   · 推荐落子按「硬规则优先级」走：立即胜 > 挡五 > 挡四 > 我方成四/活三延伸 >
//     挡对方活三 > 两层打分。每条规则都是五子棋的常识（先看能不能赢、再看要不要
//     活命、然后才谈发展），命中即停 —— 保证每条推荐都给得出理由和级别。
//   · 棋型识别用「9 格窗口 + 模式表」：以落点为中心沿一个方向取 9 格（出界当墙），
//     己方='o'、空='-'、对方和墙='x'，从强到弱正则匹配。窗口以落点居中，所以
//     ≥5 格的模式必然穿过落点；4 格模式只用于「贴身棋型」兜底，且总会被更强的
//     穿心模式先命中，不会污染打分。
//   · 棋面不可信返回 null 而不是抛异常：视觉模块可能误读，辅助的底线是
//     「看不清就别乱说」。只有结构非法 / 已有五连 / 满盘算不可信；采集缺子的
//     中盘面依然可算（规则①~⑤全部基于真实棋子，结论不受缺子影响），
//     所以这里不强行校验黑白子数（子数规矩由 boardSummary 报告）。
//   · 候选点只考虑与已有棋子曼哈顿距离 ≤2 的空点：棋型只会在已有棋子附近长出来，
//     远处空点不参与任何含子的 5 格窗，搜了也是白搜。
//
// 坐标约定：board[y][x]，y = 行（从上到下），x = 列（从左到右）。
// ============================================================================

export const BOARD_N = 15

/* 棋型分表（相对量级是关键：连五 > 活四 > 冲四 > 活三 > 眠三 > 活二 > 眠二） */
const SHAPE_SCORE = { five: 1e7, openFour: 1e6, four: 1e5, openThree: 1e4, three: 1e3, openTwo: 500, two: 100, none: 0 }
const SHAPE_RANK = { five: 7, openFour: 6, four: 5, openThree: 4, three: 3, openTwo: 2, two: 1, none: 0 }

/* 模式表：从强到弱逐个试，先命中先算。o=己方 x=对方或墙 -=空。
 * 活四必须两头空（两个成五点）；断四 o_oo 只有一个成五点，算冲四。 */
const SHAPE_TABLE = [
  [/ooooo/, 'five'],
  [/-oooo-/, 'openFour'],
  [/xoooo|oooox|o-ooo|oo-oo|ooo-o/, 'four'],
  [/-ooo-|-o-oo-|-oo-o-/, 'openThree'],
  [/x-ooo|ooo-x|xooo-|-ooox|o-oo|oo-o/, 'three'],
  [/-oo-|-o-o-/, 'openTwo'],
  [/xoo-|-oox|-o-o|o-o-/, 'two'],
]

/* 规则⑥兜底理由按「落子后穿心的最强棋型」生成（理论上 ≤活三 的都会被前面的规则接走，
 * 这里补全是防备候选点被 alternatives 排除后的场景） */
const REASON_6 = {
  five: '这里能冲四，两步内取胜',
  openFour: '这里能冲四，两步内取胜',
  four: '这里下成四，逼对方应一手',
  openThree: '这里可以形成活三',
  three: '这里连成眠三，顺势压制对方',
  openTwo: '这里能做出活二，攻防两顾',
  two: '这里连成两口，留个后手',
  none: '这里进攻和防守都不错',
}

/* 四个连线方向与命名：h 横 / v 竖 / dr 右下斜 / dl 左下斜（即右上斜） */
const WIN_DIRS = [
  { dx: 1, dy: 0, name: 'h' },
  { dx: 0, dy: 1, name: 'v' },
  { dx: 1, dy: 1, name: 'dr' },
  { dx: 1, dy: -1, name: 'dl' },
]

/* 出界 / 脏数据一律按 -1（不是任何一方的子）处理，调用方就不用先信棋盘 */
function cellAt(b, x, y) {
  if (x < 0 || x >= BOARD_N || y < 0 || y >= BOARD_N) return -1
  const v = b[y][x]
  return v === 0 || v === 1 || v === 2 ? v : -1
}

/**
 * 校验并规整棋盘：必须是 15×15 的二维数组，值只能是数字 0/1/2。
 * 成功返回深拷贝（调用方改原棋盘不影响已规整的副本）；任何不合法返回 null，绝不抛异常。
 */
export function normalizeBoard(raw) {
  if (!Array.isArray(raw) || raw.length !== BOARD_N) return null
  const out = []
  for (let y = 0; y < BOARD_N; y++) {
    const row = raw[y]
    if (!Array.isArray(row) || row.length !== BOARD_N) return null
    const r = new Array(BOARD_N)
    for (let x = 0; x < BOARD_N; x++) {
      const v = row[x]
      // 严格 === 才能挡住 '1'、false、null 这类视觉侧的脏值
      if (v !== 0 && v !== 1 && v !== 2) return null
      r[x] = v
    }
    out.push(r)
  }
  return out
}

/**
 * 在 (x,y) 落 color 后是否连成 ≥5 子：返回连成方向数组（'h'|'v'|'dr'|'dl'），没赢返回 []。
 * (x,y) 按「刚落下的这颗子」对待（不要求棋盘上已有）；从该点向两侧数连续同色，
 * 天然覆盖 oo_oo 这类断五（落在断点处两侧接上）。≥5 即胜（无禁手，长连也算赢）。
 */
export function checkWin(board, x, y, color) {
  const b = board
  if (!Array.isArray(b) || b.length !== BOARD_N) return []
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || x >= BOARD_N || y < 0 || y >= BOARD_N) return []
  if (color !== 1 && color !== 2) return []
  const hits = []
  for (const { dx, dy, name } of WIN_DIRS) {
    let n = 1
    for (let k = 1; k <= 4; k++) { if (cellAt(b, x + dx * k, y + dy * k) === color) n++; else break }
    for (let k = 1; k <= 4; k++) { if (cellAt(b, x - dx * k, y - dy * k) === color) n++; else break }
    if (n >= 5) hits.push(name)
  }
  return hits
}

/**
 * 统计双方子数与下一个该谁走：黑先、黑白轮流 —— 黑=白时黑走，黑多一颗时白走，
 * 其余说明棋面被误读了，nextColor 返回 null。棋盘不合法返回 null。
 */
export function boardSummary(board) {
  const b = normalizeBoard(board)
  if (!b) return null
  let black = 0
  let white = 0
  for (let y = 0; y < BOARD_N; y++) {
    for (let x = 0; x < BOARD_N; x++) {
      if (b[y][x] === 1) black++
      else if (b[y][x] === 2) white++
    }
  }
  const diff = black - white
  return { black, white, total: black + white, nextColor: diff === 0 ? 1 : diff === 1 ? 2 : null }
}

/* 盘面上是否已经存在五连（任一颜色）：只从连头数，防止同一条连被重复扫 */
function findExistingFive(b) {
  for (let y = 0; y < BOARD_N; y++) {
    for (let x = 0; x < BOARD_N; x++) {
      const c = b[y][x]
      if (c === 0) continue
      for (const { dx, dy } of WIN_DIRS) {
        if (cellAt(b, x - dx, y - dy) === c) continue
        let n = 1
        while (cellAt(b, x + dx * n, y + dy * n) === c) n++
        if (n >= 5) return { x, y, color: c }
      }
    }
  }
  return null
}

/* color 的全部「一手成五点」：在空点落子后，穿过该点的连续同色 ≥5。
 * 从落点往两侧数，断型 oo_oo 的成五点也能被找到（落下去正好接上）。 */
function winPoints(b, color) {
  const pts = []
  for (let y = 0; y < BOARD_N; y++) {
    for (let x = 0; x < BOARD_N; x++) {
      if (b[y][x] !== 0) continue
      for (const { dx, dy } of WIN_DIRS) {
        let n = 1
        for (let k = 1; k <= 4; k++) { if (cellAt(b, x + dx * k, y + dy * k) === color) n++; else break }
        for (let k = 1; k <= 4; k++) { if (cellAt(b, x - dx * k, y - dy * k) === color) n++; else break }
        if (n >= 5) { pts.push({ x, y, key: y * BOARD_N + x }); break }
      }
    }
  }
  return pts
}

/* 生成盘面上所有长度 ≥5 的直线（行、列、两向斜线），供 5 格窗扫描用。
 * 斜线按 y−x=d / x+y=c 枚举，只留长度够的，天然不重不漏。 */
function* boardLines() {
  for (let y = 0; y < BOARD_N; y++) {
    const L = []
    for (let x = 0; x < BOARD_N; x++) L.push({ x, y })
    yield L
  }
  for (let x = 0; x < BOARD_N; x++) {
    const L = []
    for (let y = 0; y < BOARD_N; y++) L.push({ x, y })
    yield L
  }
  for (let d = -10; d <= 10; d++) {
    const L = []
    for (let x = Math.max(0, -d); x < BOARD_N && x + d < BOARD_N; x++) L.push({ x, y: x + d })
    if (L.length >= 5) yield L
  }
  for (let c = 4; c <= 2 * (BOARD_N - 1) - 4; c++) {
    const L = []
    for (let x = Math.max(0, c - (BOARD_N - 1)); x < BOARD_N && c - x >= 0; x++) L.push({ x, y: c - x })
    if (L.length >= 5) yield L
  }
}

/* color 的「四棋型」成五点：5 格窗内恰有 4 颗 color + 1 空格且无对方子 → 空格即成五点。
 * 数学上与 winPoints 同集合，保留独立实现作为规则③的兜底（防漏扫），同时它给出
 * 「对方已成四」这条理由的判定依据。 */
function fourPoints(b, color) {
  const seen = new Set()
  const pts = []
  for (const line of boardLines()) {
    for (let i = 0; i + 5 <= line.length; i++) {
      let stones = 0
      let empty = -1
      let clean = true
      for (let j = 0; j < 5; j++) {
        const p = line[i + j]
        const v = b[p.y][p.x]
        if (v === color) stones++
        else if (v === 0) empty = j
        else { clean = false; break }
      }
      if (clean && stones === 4) {
        const p = line[i + empty]
        const key = p.y * BOARD_N + p.x
        if (!seen.has(key)) { seen.add(key); pts.push({ x: p.x, y: p.y, key }) }
      }
    }
  }
  return pts
}

/* color 的活三/断三的挡点。从连头扫（前一颗不是己方子）避免重复上报。
 *   · 严格活三 _ooo_：挡任一头都能拆掉（它下一手最多成冲四，不会再是活四）；
 *   · 断三 o_oo / oo_o：只有两头都空才算「活三势头」（补上断口才是活四），
 *     断口和两头都是挡点。眠三不在此列 —— 还轮不到非挡不可。 */
function openThreeBlockPoints(b, color) {
  const seen = new Set()
  const pts = []
  const add = (x, y) => {
    if (x < 0 || x >= BOARD_N || y < 0 || y >= BOARD_N) return
    if (b[y][x] !== 0) return
    const key = y * BOARD_N + x
    if (!seen.has(key)) { seen.add(key); pts.push({ x, y, key }) }
  }
  for (let y = 0; y < BOARD_N; y++) {
    for (let x = 0; x < BOARD_N; x++) {
      if (b[y][x] !== color) continue
      for (const { dx, dy } of WIN_DIRS) {
        const at = (k) => cellAt(b, x + dx * k, y + dy * k)
        const prev = at(-1)
        if (prev === color) continue // 不是连头，等连头那颗来报
        const m1 = at(1)
        const m2 = at(2)
        const m3 = at(3)
        const m4 = at(4)
        if (m1 === color && m2 === color && prev === 0 && m3 === 0) {
          add(x - dx, y - dy)
          add(x + 3 * dx, y + 3 * dy)
        }
        if (prev === 0 && m1 === 0 && m2 === color && m3 === color && m4 === 0) {
          add(x - dx, y - dy)
          add(x + dx, y + dy)
          add(x + 4 * dx, y + 4 * dy)
        }
        if (prev === 0 && m1 === color && m2 === 0 && m3 === color && m4 === 0) {
          add(x - dx, y - dy)
          add(x + 2 * dx, y + 2 * dy)
          add(x + 4 * dx, y + 4 * dy)
        }
      }
    }
  }
  return pts
}

/* 中心权重：离天元越近位置价值略高。幅度 0~14，远小于最小棋型分 100，
 * 只在棋型同档时起决胜作用，不会盖过棋型。 */
const centerWeight = (x, y) => (BOARD_N - 1) - Math.abs(x - 7) - Math.abs(y - 7)

/* 假设 color 落在 (x,y)：以该点为中心沿四向各取 9 格成串，查模式表定棋型。
 * 出界当墙（'x'），这样贴近棋盘边的棋型不会被高估。 */
function pointTiers(b, x, y, color) {
  return WIN_DIRS.map(({ dx, dy }) => {
    let s = ''
    for (let k = -4; k <= 4; k++) {
      if (k === 0) { s += 'o'; continue }
      const xx = x + dx * k
      const yy = y + dy * k
      if (xx < 0 || xx >= BOARD_N || yy < 0 || yy >= BOARD_N) { s += 'x'; continue }
      const v = b[yy][xx]
      s += v === 0 ? '-' : v === color ? 'o' : 'x'
    }
    for (const [re, name] of SHAPE_TABLE) if (re.test(s)) return name
    return 'none'
  })
}

/* 落子后的静态分 = 四向棋型分之和 + 中心权重（双向棋型叠加自然给出「双三」「四三」的高分） */
function pointStaticScore(b, x, y, color) {
  let s = centerWeight(x, y)
  for (const t of pointTiers(b, x, y, color)) s += SHAPE_SCORE[t]
  return s
}

/* 曼哈顿距离 ≤2 的邻近偏移（12 个） */
const NEAR_OFFSETS = [
  [1, 0], [-1, 0], [0, 1], [0, -1],
  [2, 0], [-2, 0], [0, 2], [0, -2],
  [1, 1], [1, -1], [-1, 1], [-1, -1],
]

/* 候选点：与任意已有棋子曼哈顿距离 ≤2 的空点，按 y,x 顺序输出保证确定性 */
function candidatePoints(b) {
  const marks = new Set()
  for (let y = 0; y < BOARD_N; y++) {
    for (let x = 0; x < BOARD_N; x++) {
      if (b[y][x] === 0) continue
      for (const [dx, dy] of NEAR_OFFSETS) {
        const xx = x + dx
        const yy = y + dy
        if (xx >= 0 && xx < BOARD_N && yy >= 0 && yy < BOARD_N && b[yy][xx] === 0) marks.add(yy * BOARD_N + xx)
      }
    }
  }
  const pts = []
  for (const k of [...marks].sort((a, b2) => a - b2)) pts.push({ x: k % BOARD_N, y: Math.floor(k / BOARD_N), key: k })
  return pts
}

/* 同一批点里挑「我方落子后静态分最高」的：挡子顺手搭自己的型，才是好挡 */
function bestForUs(b, pts, myColor) {
  let best = null
  let bestScore = -Infinity
  for (const p of pts) {
    const s = pointStaticScore(b, p.x, p.y, myColor)
    if (s > bestScore) { bestScore = s; best = p }
  }
  return best ? { x: best.x, y: best.y, score: bestScore } : null
}

/**
 * 硬规则优先级评估（返回第一个命中者）。exclude 里的点直接跳过 ——
 * alternatives 就是靠带着排除集重复调它「同一套规则往下找」生成的。
 */
function pickByRules(b, myColor, opp, exclude) {
  // ① 立即获胜：任意空点落子即连五
  const myWins = winPoints(b, myColor).filter((p) => !exclude.has(p.key))
  if (myWins.length) {
    const p = bestForUs(b, myWins, myColor)
    return { x: p.x, y: p.y, level: 'win', reason: '当前有直接获胜机会', score: p.score }
  }
  // ② 必挡：对方任意空点落子即连五（一头空的四、断四都在内）
  const oppWins = winPoints(b, opp).filter((p) => !exclude.has(p.key))
  if (oppWins.length) {
    const p = bestForUs(b, oppWins, myColor)
    return { x: p.x, y: p.y, level: 'block', reason: '对方下一步就要连成五，必须挡', score: p.score }
  }
  // ③ 对方已成四（活四/冲四/断四）：挡其成五点。正常情况②已抓住同一批点，
  //    这里是兜底；真走到它，说明该用「已成四」的措辞提醒。
  const oppFours = fourPoints(b, opp).filter((p) => !exclude.has(p.key))
  if (oppFours.length) {
    const p = bestForUs(b, oppFours, myColor)
    return { x: p.x, y: p.y, level: 'block', reason: '对方已成四，先挡这一手', score: p.score }
  }
  // ④ 我方延伸：落子后成活四（两步内取胜）> 冲四（逼对方应）> 活三；同档取分高者
  const cands = candidatePoints(b).filter((p) => !exclude.has(p.key))
  let ext = null
  for (const p of cands) {
    const tiers = pointTiers(b, p.x, p.y, myColor)
    let tier = 'none'
    for (const t of tiers) if (SHAPE_RANK[t] > SHAPE_RANK[tier]) tier = t
    if (SHAPE_RANK[tier] < SHAPE_RANK.openThree) continue
    const score = pointStaticScore(b, p.x, p.y, myColor)
    if (!ext || SHAPE_RANK[tier] > SHAPE_RANK[ext.tier] || (SHAPE_RANK[tier] === SHAPE_RANK[ext.tier] && score > ext.score)) {
      ext = { x: p.x, y: p.y, tier, score }
    }
  }
  if (ext) {
    const reason = ext.tier === 'openFour' ? '这里能冲四，两步内取胜'
      : ext.tier === 'four' ? '这里下成四，逼对方应一手'
        : '这里可以形成活三'
    return { x: ext.x, y: ext.y, level: 'attack', reason, score: ext.score }
  }
  // ⑤ 挡对方活三/断三：先压一头；多个挡点时挑我方落子后分最高的（挡中带建）
  const blocks = openThreeBlockPoints(b, opp).filter((p) => !exclude.has(p.key))
  if (blocks.length) {
    const p = bestForUs(b, blocks, myColor)
    return { x: p.x, y: p.y, level: 'block', reason: '对方有三连的势头，先压一头', score: p.score }
  }
  // ⑥ 两层打分：我方分 = 落子后我方棋型分 − 对方最佳回应的威胁分。
  //    两层搜索只跑静态分前 24 名（静态序已覆盖真实最优点，兜住稠密盘的耗时）。
  const statics = cands
    .map((p) => ({ x: p.x, y: p.y, key: p.key, mine: pointStaticScore(b, p.x, p.y, myColor) }))
    .sort((a, b2) => b2.mine - a.mine || a.y - b2.y || a.x - b2.x)
    .slice(0, 24)
  let best = null
  for (const p of statics) {
    b[p.y][p.x] = myColor
    let oppBest = 0
    for (const o of candidatePoints(b)) {
      const s = pointStaticScore(b, o.x, o.y, opp)
      if (s > oppBest) oppBest = s
    }
    b[p.y][p.x] = 0
    const total = p.mine - oppBest
    if (!best || total > best.total) {
      let tier = 'none'
      for (const t of pointTiers(b, p.x, p.y, myColor)) if (SHAPE_RANK[t] > SHAPE_RANK[tier]) tier = t
      best = { x: p.x, y: p.y, total, tier }
    }
  }
  if (best) return { x: best.x, y: best.y, level: 'develop', reason: REASON_6[best.tier] || REASON_6.none, score: best.total }
  return null
}

/**
 * 核心入口：给当前局面推荐落子。
 * 返回 null = 棋面不可信（结构非法 / 已有人连五 / 满盘）；
 * 否则 { move:{x,y}, reason, level:'win'|'block'|'attack'|'develop', alternatives:[{x,y,reason}], score }。
 */
export function recommend(board, myColor) {
  const b = normalizeBoard(board)
  if (!b) return null
  if (myColor !== 1 && myColor !== 2) return null
  if (findExistingFive(b)) return null // 已有五连：胜负已分，再推荐就是胡说
  let stoneN = 0
  for (let y = 0; y < BOARD_N; y++) {
    for (let x = 0; x < BOARD_N; x++) if (b[y][x] !== 0) stoneN++
  }
  if (stoneN >= BOARD_N * BOARD_N) return null // 满盘无处落子
  if (stoneN === 0) {
    // 空盘：先占天元，五子棋的通例
    return { move: { x: 7, y: 7 }, reason: '先占天元', level: 'develop', alternatives: [], score: centerWeight(7, 7) }
  }
  const opp = myColor === 1 ? 2 : 1
  const primary = pickByRules(b, myColor, opp, new Set())
  if (!primary) return null // 有子必有候选点，理论到不了这里；真到不了就如实说不可信
  const alternatives = []
  const exclude = new Set([primary.y * BOARD_N + primary.x])
  while (alternatives.length < 2) {
    const alt = pickByRules(b, myColor, opp, exclude)
    if (!alt) break
    alternatives.push({ x: alt.x, y: alt.y, reason: alt.reason })
    exclude.add(alt.y * BOARD_N + alt.x)
  }
  return {
    move: { x: primary.x, y: primary.y },
    reason: primary.reason,
    level: primary.level,
    alternatives,
    score: primary.score,
  }
}
