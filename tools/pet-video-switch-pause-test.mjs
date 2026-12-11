/**
 * tools/pet-video-switch-pause-test.mjs
 * ============================================================================
 * 主人 2026-11-20：「看视频你得考虑视频是不是切换跟暂停啊」
 *
 * 真机换片实测出来的空窗：
 *   新片索引建好（42 帧）→ 拼图标注「模型没回内容」失败 → labeled=0
 *   → 表演层照样生成 → 模型没画面依据，只能说"普通画面"这种废话
 *   → beat.verified=false → 被事实闸整批丢掉
 *   ⇒ dropped=65 / sent=0 / lastDiscard=unverified ⇒ **换片后一条弹幕都没有**
 *
 * 这个测试锁死：
 *   ① 整部片一条标注都没有时，表演层**不生成**（不产废话弹幕）
 *   ② 整部片有标注、只有当前拍没标注时，**照常生成**（0.9.28 的行为不能被改掉）
 *   ③ 标注失败能重试（上限 4 次、退避 45 秒，不是 2 次/90 秒）
 *   ④ 暂停时后台照样踢标注/建库（换片后按暂停 ⇒ 活照样干）
 *   ⑤ 建库焦点用当前播放位置（不是写死的 0，也不是可能过期的 lastPos）
 *   ⑥ 暂停/恢复：过期的旧货被丢、未来的不丢（不涌旧弹幕）
 *
 * 用法：node tools/pet-video-switch-pause-test.mjs
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const M = await import(pathToFileURL(join(root, 'lib', 'pet-movie.mjs')).href)
const P = await import(pathToFileURL(join(root, 'lib', 'pet-movie-performance.mjs')).href)

let pass = 0
let fail = 0
const check = (ok, label) => {
  if (ok) { pass++; console.log('  ✅ ' + label) }
  else { fail++; console.log('  ❌ ' + label) }
}

const src = readFileSync(join(root, 'lib', 'pet-movie.mjs'), 'utf8')

/* ══════════════════════════════════════════════════════════════════
   ① 整部片没标注 ⇒ 不生成废话弹幕
   ══════════════════════════════════════════════════════════════════ */
console.log('── ① 换片后没标注就走「陪看模式」，不产废话弹幕 ──')
{
  check(/Number\(k\.labeled \|\| 0\) <= 0/.test(src), '整部片 labeled=0 时有专门处理')
  /* 关键：labeled=0 时**不能直接 return**（那又变成"换片后一句话没有"） */
  const gateAt = src.indexOf('Number(k.labeled || 0) <= 0')
  const genAt = src.indexOf('runPerformanceGeneration(batch, atSec, p)')
  check(gateAt > 0 && genAt > 0 && gateAt < genAt, '处理在实时生成**之前**')
  const afterGate = src.slice(gateAt, genAt)
  check(!/return\s*\{[\s\S]{0,300}?waitingLabels/.test(afterGate), 'labeled=0 时**不直接 return**（陪看模式接管，她不会缺席）')
  check(/maybeKickKnowledgeScan\(idx\)/.test(afterGate), '同时把标注再踢一次')

  /* 单拍没标注的 JIT 补课在闸之前（那一条仍照常生成） */
  const jitAt = src.indexOf('maybeJitBeat(current, atSec)')
  check(jitAt > 0 && jitAt < gateAt, '单拍没标注的 JIT 补课在闸之前（那一条仍照常生成）')

  /* 陪看模式：prompt 不许描述画面 + verified 放行 */
  const perf = readFileSync(join(root, 'lib', 'pet-movie-performance.mjs'), 'utf8')
  check(/hasVisual/.test(perf), '批量 prompt 按"有没有画面依据"分两种')
  check(/不许描述画面/.test(perf), '陪看模式的 prompt 明确不许描述画面')
  check(/只看到普通画面/.test(perf), '原来那句"（只看到普通画面）"还在（有画面时用它）')
  check(/verified: beat\.verified !== false \|\| !hasVisualInfo\(beat\)/.test(src), '陪看模式的台词 verified 放行（不声称画面事实）')
  check(/const hasVisualInfo = \(beat = \{\}\)/.test(src), '有 hasVisualInfo 辅助函数')
  /* 事实闸本身不能被放松 */
  check(/checkPerformanceLine/.test(perf), '事实闸（剧透/身份/关系/颜色/读心）照旧在')
}

/* ══════════════════════════════════════════════════════════════════
   ② 单拍没标注仍照常生成（0.9.28 的行为）
   ══════════════════════════════════════════════════════════════════ */
console.log('')
console.log('── ② 单拍没标注仍照常生成 ──')
{
  /* 0.9.28 的改动：补课之后**不再 return** */
  const jitAt = src.indexOf('maybeJitBeat(current, atSec)')
  const jitBlock = jitAt >= 0 ? src.slice(Math.max(0, jitAt - 800), jitAt + 200) : ''
  check(jitAt >= 0, '找得到现场补课的调用点')
  check(!/return\s*\{[^}]*jit:\s*true/.test(jitBlock), '单拍没标注时不再直接 return')
  check(/不再 return/.test(jitBlock), '有注释说明为什么不再 return')
}

/* ══════════════════════════════════════════════════════════════════
   ③ 标注失败能重试
   ══════════════════════════════════════════════════════════════════ */
console.log('')
console.log('── ③ 标注失败能重试 ──')
{
  check(/const kickTries = Number\(S\.performance\.knowledgeKickTries \|\| 0\)/.test(src)
    && /if \(kickTries >= 4\)/.test(src), '自动重标上限 4 次（不是 2 次）')
  check(/knowledgeKickAt && now\(\) - S\.performance\.knowledgeKickAt < 45_000/.test(src), '退避 45 秒（不是 90 秒）')
  check(/lastSheetError = job\.error/.test(src), '失败原因会落到状态里（主人能查）')
}

/* ══════════════════════════════════════════════════════════════════
   ④ 暂停时后台照样干活
   ══════════════════════════════════════════════════════════════════ */
console.log('')
console.log('── ④ 暂停时后台照样干活 ──')
{
  const pausedBlock = src.slice(src.indexOf('if (p?.paused === true) {'), src.indexOf('if (p?.paused === true) {') + 900)
  check(/maybeKickKnowledgeScan\(idx0\)/.test(pausedBlock), '暂停时也踢标注')
  check(/paused:\s*true/.test(pausedBlock), '暂停状态照常返回（状态里看得出来）')
}

/* ══════════════════════════════════════════════════════════════════
   ⑤ 建库焦点 = 当前播放位置
   ══════════════════════════════════════════════════════════════════ */
console.log('')
console.log('── ⑤ 建库焦点用当前播放位置 ──')
{
  check(/startBankBuild\(\{ id: pid, focusSec: focus, windowSec: 120 \}\)/.test(src), '标注完成后建库用实时位置')
  check(!/startBankBuild\(\{ id: pid, focusSec: Number\(S\.lastPos\?\.sec\) \|\| 0/.test(src), '不再用可能过期的 S.lastPos')
  check(/focusSec: focus, windowSec: 120/.test(src), 'warmPerformance 里也是 focus')
  check(!/startBankBuild\(\{ id: S\.currentId, focusSec: 0, windowSec: 120 \}\)/.test(src), '没有写死 focusSec: 0 的写法')
  const warm = src.slice(src.indexOf('function warmPerformance'), src.indexOf('function warmPerformance') + 3200)
  check(/refillFromBank\(startSec, 30, k\)/.test(warm), 'warmPerformance 从当前秒补 30 秒')
  check(/bankRunwayEnd\(bank, startSec, k\)/.test(warm), 'warmPerformance 的覆盖计算也用当前秒')
  check(!/refillFromBank\(0, 30, k\)/.test(warm), '不再从 0 秒补旧词')
}

/* ══════════════════════════════════════════════════════════════════
   ⑥ 暂停/恢复：过期的丢、未来的留（不涌旧货）
   ══════════════════════════════════════════════════════════════════ */
console.log('')
console.log('── ⑥ 暂停恢复不涌旧弹幕 ──')
{
  /* isPerformanceItemCurrent 的时间窗判定 */
  const cur = P.isPerformanceItemCurrent
  const item = { beatT0: 100, beatT1: 103, dueSec: 101, epoch: 1, pid: 'p1', verified: true }
  check(cur(item, 101, { epoch: 1, pid: 'p1' }).ok === true, '正好播到的那一拍 → 发')
  check(cur(item, 101, { epoch: 1, pid: 'p1', paused: true }).ok === false, '暂停时 → 不发')
  check(cur(item, 101, { epoch: 1, pid: 'p1', paused: true }).reason === 'paused', '暂停的理由写明是 paused')
  /* 暂停很久后恢复：位置没变 ⇒ 这一拍还是当前的（能接着播） */
  check(cur(item, 101, { epoch: 1, pid: 'p1' }).ok === true, '恢复后位置没变 → 接着播这一拍')
  /* 位置已经过去很久 → 旧的丢掉（after-beat） */
  check(cur(item, 130, { epoch: 1, pid: 'p1' }).reason === 'after-beat', '过去太久的旧货被丢（after-beat）')
  /* 未来的留着（before-beat 不丢） */
  check(cur(item, 95, { epoch: 1, pid: 'p1' }).reason === 'before-beat', '未来的条目留着（不是丢掉）')
  /* 换片了 → 旧片的条目一律丢 */
  check(cur(item, 101, { epoch: 1, pid: 'p2' }).reason === 'film', '换片后旧片的条目被丢')
  check(cur(item, 101, { epoch: 2, pid: 'p1' }).reason === 'epoch', '表演层换代后旧条目被丢')
}

/* ══════════════════════════════════════════════════════════════════
   ⑦ 标注调用不许挂死（旧片卡住会把新片一起卡死）
   ══════════════════════════════════════════════════════════════════ */
console.log('')
console.log('── ⑦ 标注调用有超时 + 看门狗 ──')
{
  const label = readFileSync(join(root, 'lib', 'pet-movie-label.mjs'), 'utf8')
  check(/AbortController/.test(label), '标注调用用了 AbortController')
  check(/setTimeout\(\(\) => \{ try \{ ac\.abort/.test(label), '标注调用有硬超时（abort）')
  check(/Number\(deps\.timeoutMs\) \|\| 100_000/.test(label), '默认超时 100 秒')
  check(/标注超时/.test(label), '超时会被报出来（不是静默卡住）')

  check(/startedAt: now\(\)/.test(src), 'sheetJob 记了开始时刻')
  check(/startedAt && now\(\) - startedAt > 180_000/.test(src), '旧片的标注卡超过 3 分钟会被撤掉')
  check(/上一部片的标注卡住了/.test(src), '撤掉时有日志说明')
}

/* ══════════════════════════════════════════════════════════════════
   ⑧ 推理型模型空回（标注返回"模型没回内容"的真凶）
   ══════════════════════════════════════════════════════════════════ */
console.log('')
console.log('── ⑧ 标注对付推理型模型空回 ──')
{
  const label = readFileSync(join(root, 'lib', 'pet-movie-label.mjs'), 'utf8')
  check(/chunk\.reason\?\.kind === 'error'/.test(label), '接住了 finish 里的 error（之前完全没接）')
  check(/只输出 JSON，不要思考、不要解释/.test(label), '空回时用「最省的问法」再问一次（照搬视觉层的老办法）')
  check(/const second = await callModel\(minimal/.test(label), '确实有第二次调用')
  check(/模型两次都没回内容/.test(label), '两次都空才报错（说清楚是"预算花在思考上"）')

  /* 一张失败不拖垮整场 */
  check(/else \{ failed = failed \|\| \(r\.error \|\| '这张没标出来'\) \}/.test(label), '单张失败继续标后面的（不 break）')
  check(/if \(!r\.cells \|\| !r\.cells\.length\) throw new Error/.test(src), '标注层：一张都没标出来才算失败')
}

/* ══════════════════════════════════════════════════════════════════
   ⑨ 大雪碧图切块 + 按模型耗时预生成
   ══════════════════════════════════════════════════════════════════ */
console.log('')
console.log('── ⑨ 大图切块 + 按耗时预生成 ──')
{
  const media = readFileSync(join(root, 'lib', 'pet-movie-media.mjs'), 'utf8')
  check(/export async function cropSpriteRegion/.test(media), '有切雪碧图的函数')
  check(/crop=/.test(media), '用 ffmpeg 管道裁剪（不落盘）')
  check(/cropSpriteRegion,/.test(src), 'movie.mjs 的默认 media 对象里带上了它（少了会报 not a function）')

  /* 切块 */
  /* 🔴🔴 2026-11-22 真机实测（B站）：3×3（9 格）时 48 块里 10 块直接失败
   *   （模型输出不是 JSON），成功块平均只标 3.6 格 ⇒ 覆盖率只有 59%。
   *   ⇒ 改成 2×2（4 格）：模型一次能标全。 */
  check(/const TILE_COLS = 2/.test(src) && /const TILE_ROWS = 2/.test(src), '切成 2×2 一块（模型一次能标全）')
  /* 🔴🔴 2026-11-22：模型会**漏标** ⇒ 漏格必须补问，否则那些拍没有画面依据
   *   ⇒ 弹幕只能写通用情绪句 ⇒ **弹幕跟视频对不上**（主人的核心不满）。 */
  const lbl = readFileSync(new URL('../lib/pet-movie-label.mjs', import.meta.url), 'utf8')
  check(/missing\.length >= Math\.max\(1, Math\.ceil\(maxCells \* 0\.34\)\)/.test(lbl), '漏掉三分之一以上的格子 ⇒ 要补问一次')
  check(/刚才漏了几格/.test(lbl), '补问时点名要哪几格')
  check(/cells = cells\.concat\(extra\)/.test(lbl), '补问的结果要并进去')
  /* 🔴🔴 2026-11-22 真机实测：提示词里「没看清就不写」会让模型**整格跳过**
   *   （实测 48 块平均只标 3.2 格）⇒ 那些格子没有画面依据 ⇒ 弹幕瞎猜。
   *   ⇒ 提示词必须要求「每一格都给，看不清就写看不清」。 */
  check(/每一格都必须给一行/.test(lbl), '提示词要求每一格都给（不许漏格）')
  check(/label="看不清"/.test(lbl), '看不清就照实写「看不清」（而不是跳过）')
  check(/bigSprite/.test(src), '大图才切（小图不切，省事）')
  check(/indexMap/.test(src), '块内序号 → 全局格子号有映射')
  check(/indexMap/.test(readFileSync(join(root, 'lib', 'pet-movie-label.mjs'), 'utf8')), '标注层认这个映射')

  /* 按耗时预生成 */
  check(/S\.perfLatencyMs/.test(src), '模型耗时记在 hub 级（换片不清零）')
  check(/pf\.lastGenMs \|\| S\.perfLatencyMs/.test(src), '预生成按这个耗时往前推')
  check(/latencySec - 1/.test(src), '预生成起点 = 当前位置 + 预测延迟')
  /* 实测：模型一批要 17~45 秒 */
  check(/cur > t1 \+ 8/.test(readFileSync(join(root, 'lib', 'pet-movie-performance.mjs'), 'utf8')), 'after-beat 窗口放宽到 8 秒（慢模型下 4 秒太紧）')
}

/* ══════════════════════════════════════════════════════════════════
   ⑩ 弹幕要跟**这部片子**有关，而且不重复
   ══════════════════════════════════════════════════════════════════ */
console.log('')
console.log('── ⑩ 弹幕跟片子有关 + 不重复 ──')
{
  const perf = readFileSync(join(root, 'lib', 'pet-movie-performance.mjs'), 'utf8')
  /* 只看代码（注释里提到老写法不算数 —— 之前的教训） */
  const perfCode = perf.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

  /* 陪看模式：说这部片子，不许跟主人互动 */
  check(/你在陪主人看的是/.test(perfCode), '陪看模式的 prompt 带上了作品信息（标题/UP主/简介）')
  check(/不许跟主人说话/.test(perfCode), '明令不许跟主人说话（实测全是"夸我/催我说话"）')
  check(!/你对主人的小声嘀咕/.test(perfCode), '删掉了"对主人的小声嘀咕"（那是跟片子无关的根源）')
  check(/不许提"主人"/.test(perfCode), '不许提"主人"')
  check(/只说跟这部片子有关的话/.test(perfCode), '改成"只说跟这部片子有关的话"')

  /* 作品信息真的传进去了 */
  check(/work: workInfoOf\(indexOf\(\)\)/.test(src), 'runPerformanceGeneration 传了 workInfoOf（标题/UP主/简介）')

  /* 不重复：生成侧窗口放宽 + 发出侧原句闸 */
  check(/opt\.recentLines\.slice\(dense \? -60 : -48\)/.test(perf), 'normal 档的"最近说过"窗口 24 → 48')
  check(/pf\.sentTexts/.test(src), '有"最近说过的原句"记录')
  check(/saidRecently\.has\(lineText\)/.test(src), '入队时就挡掉 90 秒内的原句')
  check(/lastDiscard = 'repeat'/.test(src), '挡掉时记为 repeat（好查）')
}

/* ══════════════════════════════════════════════════════════════════
   ⑪ 画面弹幕本身要跟画面有关（这一条是主人的核心诉求）
   ══════════════════════════════════════════════════════════════════ */
console.log('')
console.log('── ⑪ 有画面标注时，弹幕必须回指画面 ──')
{
  const perf = readFileSync(join(root, 'lib', 'pet-movie-performance.mjs'), 'utf8')
  /* 有画面依据时走原来的 prompt（那一行写着"画面：xxx"） */
  check(/画面：\$\{scene/.test(perf), '有画面依据时 prompt 照旧带「画面：…」')
  check(/每一句都要提到该片段画面里的具体东西/.test(perf), 'prompt 要求每一句都提到画面里的具体东西（不许空词凑数）')
  check(/禁止空词凑数/.test(perf), 'prompt 明确禁止空词凑数')
  /* 锚点闸：有画面依据时，台词必须能回指画面（这是"跟视频有关"的硬保证） */
  /* 🔴 2026-11-22 主人：「别老拿预设的词语来敷衍我」
   *   ⇒ 锚点闸取消所有豁免：没有画面依据 ⇒ 整拍不说话。 */
  check(/if \(!factAnchorOk && !anchors\.length && !anchorTokens\.length\) continue/.test(perf), '锚点闸：没有依据的拍直接不说话')
  /* 而"陪看模式"（没画面依据）不适用锚点闸 —— 但它有"不许描述画面"的 prompt 约束 */
  check(/hasVisual/.test(perf), '两种模式按"有没有画面依据"分开')
}

console.log('')
console.log(`结果：${pass} 通过 / ${fail} 失败`)
if (fail > 0) process.exit(1)
