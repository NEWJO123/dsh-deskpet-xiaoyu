/**
 * tools/pet-memory-db-test.mjs —— SQLite FTS5 记忆索引回归
 * 守：
 *   ① node:sqlite 可用时，2 万条仍能建索引、中文/英文都能查；
 *   ② 插入/查询是毫秒级，不再是逐条 JSONL 全扫；
 *   ③ JSONL → SQLite 迁移后，旧记忆仍能召回；
 *   ④ SQLite 不可用时 createMemoryDb 返回 null（由上层回退）。
 */
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => v ? ok(m) : bad(m)
const eq = (a, b, m) => check(JSON.stringify(a) === JSON.stringify(b), `${m}（${JSON.stringify(a)}）`)

const D = await import(pathToFileURL(join(root, 'lib', 'pet-memory-db.mjs')).href)
const V = await import(pathToFileURL(join(root, 'lib', 'pet-memory-vault.mjs')).href)

console.log('记忆 SQLite FTS5\n')
check(D.isMemoryDbAvailable(), '当前 Node 有 node:sqlite')

console.log('1. 2 万条容量')
{
  const dir = mkdtempSync(join(tmpdir(), 'deskpet-mdb-'))
  const db = D.createMemoryDb({ file: join(dir, 'vault.sqlite') })
  check(Boolean(db), '打开数据库')
  const atoms = Array.from({ length: 20_000 }, (_, i) => ({
    id: 'm' + i,
    text: i % 2
      ? `第${i}条记忆：主人喜欢晚上写代码`
      : `第${i}条项目笔记：bug 编号 ${i}`,
    status: 'active',
    importance: (i % 5) / 5,
    createdAt: i,
  }))
  const t0 = Date.now()
  const n = db.replaceAll(atoms)
  const insertMs = Date.now() - t0
  eq(n, 20_000, '批量写入 2 万条')
  eq(db.count(), 20_000, '数据库行数 = 2 万')

  const t1 = Date.now()
  const bug = db.search('bug', { limit: 20 })
  const queryMs = Date.now() - t1
  check(bug.length > 0, '英文关键词 bug 可查')
  const t2 = Date.now()
  const zh = db.search('晚上写代码', { limit: 20 })
  const zhMs = Date.now() - t2
  check(zh.length > 0, '中文关键词「晚上写代码」可查')
  check(insertMs < 5000, `2 万条导入耗时可接受（${insertMs}ms）`)
  check(queryMs < 500, `英文查询毫秒级（${queryMs}ms）`)
  check(zhMs < 500, `中文查询毫秒级（${zhMs}ms）`)

  db.upsert({ ...atoms[0], text: '第0条项目笔记：bug 已修好', importance: 1 })
  check(db.search('修好').some((x) => x.id === atoms[0].id), 'upsert 后 FTS 索引同步')
  db.close()
  rmSync(dir, { recursive: true, force: true })
}

console.log('\n2. JSONL → SQLite 迁移')
{
  const dir = mkdtempSync(join(tmpdir(), 'deskpet-mdb-mig-'))
  mkdirSync(join(dir, 'memory'), { recursive: true })
  const atom = {
    id: 'm-old-1', type: 'preference', text: '主人喜欢晚上写代码', entities: [],
    source: 'user', confidence: 0.9, importance: 0.8, status: 'active',
    validFrom: 1000, validTo: 0, supersededBy: '', createdAt: 1000, lastUsedAt: 0,
    useCount: 0, day: '2026-11-08', contextKind: 'coding', contextDetail: 'index.js',
  }
  writeFileSync(join(dir, 'memory', 'atoms.jsonl'), JSON.stringify(atom) + '\n', 'utf8')

  let clock = new Date('2026-11-08T10:00:00+08:00').getTime()
  const v = V.createMemoryVault({ stateDir: dir, log: () => {}, now: () => clock })
  const st = v.state()
  eq(st.store.backend, 'sqlite-fts5', '启动后使用 SQLite FTS5')
  eq(st.store.rows, 1, 'JSONL 里的旧记忆迁进 SQLite')
  const hit = v.recall('晚上写代码')
  check(hit.items.some((x) => x.id === 'm-old-1'), '迁移后的旧记忆仍可召回')
  const byScene = v.recallForActivity({ kind: 'coding', detail: 'index.js' })
  check(byScene.items.some((x) => x.id === 'm-old-1'), '迁移后仍按场景召回')
  v.close()
  rmSync(dir, { recursive: true, force: true })
}

console.log('\n3. 回退契约')
{
  check(typeof D.createMemoryDb === 'function', 'createMemoryDb 是函数')
  eq(D.createMemoryDb({ file: '' }), null, '没有路径时安全返回 null')
}

console.log('\n4. 场景召回（碎碎念 follow_up 的素材）')
{
  const dir = mkdtempSync(join(tmpdir(), 'deskpet-mdb-scene-'))
  let clock = new Date('2026-11-08T10:00:00+08:00').getTime()
  const v = V.createMemoryVault({ stateDir: dir, log: () => {}, now: () => clock })
  v.remember({
    text: '我喜欢晚上写代码', type: 'preference', source: 'user', importance: 0.8,
    contextKind: 'coding', contextDetail: 'index.js',
  })
  v.remember({ text: '主人怕恐怖片', type: 'preference', source: 'user', importance: 0.8 })
  v.remember({
    text: '今天她记了很多：修插件、看视频、发呆', type: 'event', source: 'diary',
    importance: 0.55, kind: 'episode', day: '2026-11-08',
  })

  const coding = v.recallForActivity({ kind: 'coding', detail: 'index.js' })
  check(coding.items.some((x) => x.text.includes('晚上写代码')), '同场景记忆能召回（即使正文是中文、query 带英文）')
  check(coding.items.every((x) => x.kind !== 'episode'), 'L2 情节摘要不混进 follow_up 素材')
  check(coding.items.length <= 3, '碎碎念素材最多 3 条')
  check(coding.text.length <= 300, '碎碎念素材 ≤300 字')

  const reading = v.recallForActivity({ kind: 'reading', detail: 'book.txt' })
  eq(reading.items.length, 0, '不相关场景不硬凑记忆')

  v.close()
  rmSync(dir, { recursive: true, force: true })
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
