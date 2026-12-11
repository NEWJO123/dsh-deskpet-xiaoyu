// tools/pet-gomoku-test.mjs —— 五子棋引擎的离线实测（不碰浏览器、不碰网络，纯算法）
// ============================================================================
// 覆盖验收点：
//   ① normalizeBoard：合法性校验 + 规整为深拷贝（改原盘不影响）
//   ② checkWin：横/竖/两斜连五、断五补口、四连不误判、脏输入
//   ③ boardSummary：黑白子数与下一个该谁走（子数不合常规 → null）
//   ④ recommend 硬规则：立即胜 / 必挡 / 活三延伸 / 挡活三 / 空盘天元 / 已分胜负 → null
//   ⑤ 建议有效性：move 与 alternatives 全部在界内、落在空点、不重复（每个局面都验）
//   ⑥ 性能：单次 recommend < 500ms（中盘 + 稠密盘各测一次）
// 跑法：node tools/pet-gomoku-test.mjs
// ============================================================================
import assert from 'node:assert/strict'
import { BOARD_N, normalizeBoard, checkWin, boardSummary, recommend } from '../lib/pet-gomoku.mjs'

let passN = 0
const ok = (name) => { passN++; console.log('  ✓ ' + name) }
const section = (s) => console.log('\n== ' + s + ' ==')

const emptyBoard = () => Array.from({ length: BOARD_N }, () => new Array(BOARD_N).fill(0))
const put = (b, stones, color) => { for (const [x, y] of stones) b[y][x] = color; return b }
const inBounds = (x, y) => x >= 0 && x < BOARD_N && y >= 0 && y < BOARD_N

/** 每个出建议的测试局面都过一遍：move/alternatives 必须在界内、落在空点、不重复 */
function expectSuggestion(b, myColor, tag) {
  const r = recommend(b, myColor)
  assert.ok(r, tag + '：应有推荐')
  assert.ok(Number.isInteger(r.move.x) && Number.isInteger(r.move.y), tag + '：move 必须是整数坐标')
  assert.ok(inBounds(r.move.x, r.move.y), tag + '：move 必须在界内')
  assert.equal(b[r.move.y][r.move.x], 0, tag + '：推荐点必须是空点')
  assert.ok(typeof r.reason === 'string' && r.reason.length > 0, tag + '：reason 必须是非空字符串')
  assert.ok(['win', 'block', 'attack', 'develop'].includes(r.level), tag + '：level=' + r.level)
  assert.ok(typeof r.score === 'number' && Number.isFinite(r.score), tag + '：score 必须是有限数字')
  assert.ok(Array.isArray(r.alternatives) && r.alternatives.length <= 2, tag + '：alternatives 最多 2 条')
  for (const a of r.alternatives) {
    assert.ok(inBounds(a.x, a.y) && b[a.y][a.x] === 0, tag + '：备选点必须在界内且为空')
    assert.ok(a.x !== r.move.x || a.y !== r.move.y, tag + '：备选不得与主选重复')
    assert.ok(typeof a.reason === 'string' && a.reason.length > 0, tag + '：备选也要给理由')
  }
  return r
}

/* ── ① normalizeBoard ── */
section('normalizeBoard：校验与规整')
{
  const raw = emptyBoard()
  raw[7][7] = 1
  raw[7][8] = 2
  const n = normalizeBoard(raw)
  assert.ok(Array.isArray(n) && n.length === 15 && n[0].length === 15)
  assert.equal(n[7][7], 1)
  assert.equal(n[7][8], 2)
  ok('合法棋盘通过，15×15 保留原值')
  raw[7][7] = 9
  assert.equal(n[7][7], 1)
  ok('规整返回深拷贝，事后改原盘不影响')
}
assert.equal(normalizeBoard(null), null)
assert.equal(normalizeBoard('15x15'), null)
assert.equal(normalizeBoard(42), null)
assert.equal(normalizeBoard([[]]), null)
ok('非数组（null/字符串/数字/超短数组）→ null')
{
  const bad = emptyBoard()
  bad[0][0] = 3
  assert.equal(normalizeBoard(bad), null)
  ok('越界值 3 → null')
}
{
  const bad = emptyBoard()
  bad[0][0] = '1'
  assert.equal(normalizeBoard(bad), null)
  ok('数字串 "1" 也不收 → null')
}
{
  const bad = emptyBoard().slice(0, 14)
  assert.equal(normalizeBoard(bad), null)
  ok('只有 14 行 → null')
}
{
  const bad = emptyBoard()
  bad[7] = bad[7].slice(0, 14)
  assert.equal(normalizeBoard(bad), null)
  ok('某行只有 14 格 → null')
}
{
  const bad = emptyBoard()
  bad[7] = 'not-an-array'
  assert.equal(normalizeBoard(bad), null)
  ok('某行不是数组 → null')
}

/* ── ② checkWin ── */
section('checkWin：四向连五判定')
{
  const b = emptyBoard()
  put(b, [[3, 7], [4, 7], [5, 7], [6, 7], [7, 7]], 1)
  assert.deepEqual(checkWin(b, 7, 7, 1), ['h'])
  assert.deepEqual(checkWin(b, 5, 7, 1), ['h'])
  ok('横五 → h（从连尾和连中都判得出）')
}
{
  const b = emptyBoard()
  put(b, [[7, 3], [7, 4], [7, 5], [7, 6], [7, 7]], 2)
  assert.deepEqual(checkWin(b, 7, 7, 2), ['v'])
  ok('竖五 → v')
}
{
  const b = emptyBoard()
  put(b, [[3, 3], [4, 4], [5, 5], [6, 6], [7, 7]], 1)
  assert.deepEqual(checkWin(b, 7, 7, 1), ['dr'])
  ok('右下斜五 → dr')
}
{
  const b = emptyBoard()
  put(b, [[11, 3], [10, 4], [9, 5], [8, 6], [7, 7]], 2)
  assert.deepEqual(checkWin(b, 7, 7, 2), ['dl'])
  ok('左下斜五 → dl')
}
{
  const b = emptyBoard()
  put(b, [[3, 7], [4, 7], [6, 7], [7, 7]], 1)
  assert.deepEqual(checkWin(b, 5, 7, 1), ['h'])
  ok('断五 oo_oo 补上断口 → 命中')
}
{
  const b = emptyBoard()
  put(b, [[3, 7], [4, 7], [5, 7], [6, 7]], 1)
  assert.deepEqual(checkWin(b, 6, 7, 1), [])
  assert.deepEqual(checkWin(b, 8, 7, 1), [])
  ok('四连本身 → 不命中（从连中数只有 4）')
  assert.deepEqual(checkWin(b, 7, 7, 1), ['h'])
  ok('「落子后」语义：在四连空端落子即成五 → 命中')
}
{
  const b = emptyBoard()
  assert.deepEqual(checkWin(b, -1, 0, 1), [])
  assert.deepEqual(checkWin(b, 0, 15, 1), [])
  assert.deepEqual(checkWin(b, 7, 7, 3), [])
  ok('越界坐标 / 非法颜色 → []')
}

/* ── ③ boardSummary ── */
section('boardSummary：子数与轮次')
assert.deepEqual(boardSummary(emptyBoard()), { black: 0, white: 0, total: 0, nextColor: 1 })
ok('空盘 → 黑先')
{
  const b = emptyBoard()
  b[7][7] = 1
  assert.deepEqual(boardSummary(b), { black: 1, white: 0, total: 1, nextColor: 2 })
  ok('一黑 → 轮白')
}
{
  const b = emptyBoard()
  b[7][7] = 1
  b[3][3] = 2
  assert.deepEqual(boardSummary(b), { black: 1, white: 1, total: 2, nextColor: 1 })
  ok('一黑一白 → 轮黑')
}
{
  const b = emptyBoard()
  b[7][7] = 1
  b[3][3] = 2
  b[3][4] = 2
  assert.equal(boardSummary(b).nextColor, null)
  ok('白比黑多（不合常规）→ nextColor null')
}
assert.equal(boardSummary(null), null)
assert.equal(boardSummary([[0]]), null)
ok('非法棋盘 → null')

/* ── ④ recommend：硬规则 ── */
section('recommend：我方四子带空端 → 立即胜')
{
  const b = emptyBoard()
  put(b, [[3, 7], [4, 7], [5, 7], [6, 7]], 1)
  put(b, [[2, 7], [10, 2]], 2)
  const r = expectSuggestion(b, 1, '立即胜')
  assert.equal(r.level, 'win')
  assert.deepEqual([r.move.x, r.move.y], [7, 7])
  assert.ok(r.reason.includes('获胜'), 'reason=' + r.reason)
  ok('一头空的四 → win 落 (7,7)，理由带「获胜」')
  assert.ok(r.alternatives.length >= 1, 'alternatives=' + JSON.stringify(r.alternatives))
  ok('同时给了 ' + r.alternatives.length + ' 个次优备选')
}
{
  const b = emptyBoard()
  put(b, [[3, 7], [4, 7], [6, 7], [7, 7]], 1)
  put(b, [[2, 7], [10, 2]], 2)
  const r = expectSuggestion(b, 1, '断四胜')
  assert.equal(r.level, 'win')
  assert.deepEqual([r.move.x, r.move.y], [5, 7])
  ok('断四 oo_oo → win 补断口 (5,7)')
}

section('recommend：对方四子 → 必挡')
{
  const b = emptyBoard()
  put(b, [[3, 7], [4, 7], [5, 7], [6, 7]], 2)
  put(b, [[2, 7], [10, 2]], 1)
  const r = expectSuggestion(b, 1, '挡四')
  assert.equal(r.level, 'block')
  assert.deepEqual([r.move.x, r.move.y], [7, 7])
  assert.ok(r.reason.includes('挡'), 'reason=' + r.reason)
  ok('对方四子带空端 → block 落 (7,7)，理由带「挡」')
}
{
  const b = emptyBoard()
  put(b, [[4, 7], [5, 7], [7, 7], [8, 7]], 2)
  put(b, [[2, 2], [10, 2], [12, 12], [3, 12]], 1)
  const r = expectSuggestion(b, 1, '挡断四')
  assert.equal(r.level, 'block')
  assert.deepEqual([r.move.x, r.move.y], [6, 7])
  ok('对方断四 oo_oo → block 挡断口 (6,7)')
}

section('recommend：我方活三 → 延伸成活四')
{
  const b = emptyBoard()
  put(b, [[5, 7], [6, 7], [7, 7]], 1)
  put(b, [[2, 2], [12, 3]], 2)
  const r = expectSuggestion(b, 1, '活三延伸')
  assert.equal(r.level, 'attack')
  assert.ok(r.move.y === 7 && (r.move.x === 4 || r.move.x === 8), 'move=' + JSON.stringify(r.move))
  assert.ok(r.reason.includes('活三') || r.reason.includes('冲四'), 'reason=' + r.reason)
  ok('活三 → 延伸一头成活四 (' + r.move.x + ',' + r.move.y + ')，理由带「活三/冲四」')
}

section('recommend：对方活三 → 挡一头')
{
  const b = emptyBoard()
  put(b, [[5, 7], [6, 7], [7, 7]], 2)
  put(b, [[2, 2], [10, 3], [5, 11]], 1)
  const r = expectSuggestion(b, 1, '挡活三')
  assert.equal(r.level, 'block')
  assert.ok(r.move.y === 7 && (r.move.x === 4 || r.move.x === 8), 'move=' + JSON.stringify(r.move))
  assert.ok(r.reason.includes('对方'), 'reason=' + r.reason)
  ok('对方活三 → 压一头 (' + r.move.x + ',' + r.move.y + ')')
}

section('recommend：空盘 → 天元；已分胜负 / 满盘 → null')
{
  const r = expectSuggestion(emptyBoard(), 1, '空盘')
  assert.deepEqual(r.move, { x: 7, y: 7 })
  assert.equal(r.reason, '先占天元')
  ok('空盘 → 天元 (7,7)')
}
{
  const b = emptyBoard()
  put(b, [[3, 7], [4, 7], [5, 7], [6, 7], [7, 7]], 1)
  put(b, [[2, 2], [10, 3], [5, 11], [12, 12]], 2)
  assert.equal(recommend(b, 1), null)
  assert.equal(recommend(b, 2), null)
  ok('黑已连五 → 无论问哪方都如实返回 null')
}
{
  const b = emptyBoard()
  for (let y = 0; y < BOARD_N; y++) {
    for (let x = 0; x < BOARD_N; x++) b[y][x] = (x + y) % 2 === 0 ? 1 : 2
  }
  assert.equal(recommend(b, 1), null)
  ok('满盘（无空点）→ null')
}
{
  assert.equal(recommend(null, 1), null)
  assert.equal(recommend(emptyBoard(), 3), null)
  assert.equal(recommend(emptyBoard(), 0), null)
  ok('非法棋盘 / 非法颜色 → null')
}

/* ── ⑤+⑥ 真实局面：建议有效性 + 性能 ── */
section('性能与有效性：中盘（8v8，走两层打分路径）')
{
  // 双方只有散子和斜对子，谁都没有三连、也没有隔一空的对子 —— 逼引擎走最重的规则⑥两层打分
  const b = emptyBoard()
  put(b, [[7, 7], [8, 8], [4, 4], [12, 8], [6, 11], [9, 3], [3, 9], [11, 4]], 1)
  put(b, [[8, 7], [6, 6], [9, 9], [5, 5], [10, 7], [7, 3], [4, 10], [11, 9]], 2)
  const t0 = Date.now()
  const r = expectSuggestion(b, 1, '中盘')
  const dt = Date.now() - t0
  assert.equal(r.level, 'develop')
  assert.ok(r.reason.length > 0, 'reason=' + r.reason)
  assert.ok(dt < 500, '中盘 recommend 耗时 ' + dt + 'ms ≥ 500ms')
  ok('中盘局面单次 ' + dt + 'ms < 500ms')
}
{
  // 稠密盘：150 颗子铺满三分之二棋盘，且按构造不存在现成五连（最长连 2）
  const b = emptyBoard()
  for (let y = 0; y < BOARD_N; y++) {
    for (let x = 0; x < BOARD_N; x++) {
      const v = (x * x + y) % 3
      if (v !== 2) b[y][x] = v === 0 ? 1 : 2
    }
  }
  const t0 = Date.now()
  expectSuggestion(b, 1, '稠密盘')
  const dt = Date.now() - t0
  assert.ok(dt < 500, '稠密盘 recommend 耗时 ' + dt + 'ms ≥ 500ms')
  ok('稠密局面（150 子）单次 ' + dt + 'ms < 500ms')
}

console.log('\n全部通过：' + passN + ' 项')
