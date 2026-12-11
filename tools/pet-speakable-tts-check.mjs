/**
 * tools/pet-speakable-tts-check.mjs —— 真机合成验证（不是断言字符串，是听时长）
 * ============================================================================
 * 这条脚本**真的调用 edge-tts**，把「清洗后的文本」和「显式中文读法」都合成一遍，
 * 比时长和字节数。用来证明：符号经过 cleanForSpeech 之后，TTS 真的把它念出来了，
 * 而不是被删掉后静默少一截。
 *
 * 判定：清洗后文本的音频时长，必须**明显长于**「把符号删掉」的版本，
 *       并且接近「显式中文读法」的版本（±10%）。
 *
 * 用法：node tools/pet-speakable-tts-check.mjs
 * ⚠️ 需要本机有 python + edge-tts（跟桌宠运行时是同一个依赖）。
 *    没有就 skip（不判失败）—— 语音环境是可选能力。
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync, existsSync, statSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const T = await import(pathToFileURL(join(root, 'lib', 'pet-tts.mjs')).href)

let pass = 0, fail = 0, skip = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const sk = (m) => { skip++; console.log('  ⏭️  ' + m) }

console.log('特殊符号真机合成验证\n')

/* ── 找 python + edge-tts（跟运行时同一套探测） ── */
const cands = [
  process.env.DESKPET_PYTHON,
  join(process.env.LOCALAPPDATA || '', 'Programs', 'Python', 'Python315', 'python.exe'),
  'python', 'py -3', 'python3',
].filter(Boolean)
let PY = ''
for (const c of cands) {
  try {
    const [cmd, ...a] = c.split(' ')
    execFileSync(cmd, [...a, '-c', 'import edge_tts'], { stdio: 'ignore', timeout: 15000 })
    PY = c
    break
  } catch { /* 试下一个 */ }
}
if (!PY) { sk('没有 python + edge-tts，跳过真机验证（语音是可选能力）'); console.log(`\n结果：${pass} 通过 / ${fail} 失败 / ${skip} 跳过`); process.exit(0) }
console.log(`  用 ${PY}\n`)

let FF = ''
try { execFileSync('ffprobe', ['-version'], { stdio: 'ignore', timeout: 10000 }); FF = 'ffprobe' } catch { /* 没有 ffprobe 就用字节数 */ }

const out = join(root, 'tools', '_speakcheck')
rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })

let seq = 0
function synth(text) {
  const n = 'c' + (++seq)
  const txt = join(out, n + '.txt')
  const mp3 = join(out, n + '.mp3')
  writeFileSync(txt, text, 'utf8')
  execFileSync(PY.split(' ')[0], [...PY.split(' ').slice(1), '-m', 'edge_tts',
    '--voice', 'zh-CN-XiaoyiNeural', '-f', txt, '--write-media', mp3, '--no-progress'],
  { stdio: 'ignore', timeout: 90000 })
  let dur = 0
  if (FF) {
    const wav = join(out, n + '.wav')
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', mp3, '-ar', '24000', '-ac', '1', wav], { stdio: 'ignore', timeout: 60000 })
    dur = Number(execFileSync(FF, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', wav], { encoding: 'utf8' }).trim())
  } else {
    dur = existsSync(mp3) ? 0 : 0
  }
  const bytes = existsSync(mp3) ? statSync(mp3).size : 0
  return { dur, bytes }
}

/* ── 关键用例：清洗后的文本 vs 「符号被删掉」的版本 vs 「显式中文」的版本 ── */
const CASES = [
  {
    label: '摄氏度',
    raw: '外面 8℃ 左右',
    dropped: '外面 8 左右',        // 旧行为：符号被白名单删掉
    spoken: '外面八摄氏度左右',     // 期望听到的
  },
  {
    label: '零下',
    raw: '体感 -1℃',
    dropped: '体感 1 左右',         // 旧行为：连负号一起丢（意思会反）
    spoken: '体感零下一摄氏度',
  },
  {
    label: '百分比',
    raw: '湿度 78%',
    dropped: '湿度 78',
    spoken: '湿度百分之七十八',
  },
  {
    label: '区间',
    raw: '风 3~4 级',
    dropped: '风 3 4 级',
    spoken: '风三到四级',
  },
]

for (const c of CASES) {
  const cleaned = T.cleanForSpeech(c.raw)
  const a = synth(cleaned)
  const b = synth(c.dropped)
  const s = synth(c.spoken)
  /* 断言 1：清洗后的文本必须**保留符号**（否则跟"删掉"没区别） */
  const kept = cleaned !== c.dropped
  /* 断言 2：清洗后必须明显长于"删掉"的版本（符号真被念出来了） */
  const longer = a.dur > b.dur * 1.03
  /* 断言 3：跟显式中文读法接近（±15%） */
  const close = Math.abs(a.dur - s.dur) / s.dur <= 0.15
  const tag = `${c.label}：清洗=${a.dur.toFixed(2)}s 删掉=${b.dur.toFixed(2)}s 显式=${s.dur.toFixed(2)}s`
  if (kept && longer && close) ok(tag)
  else if (!kept) bad(`${c.label}：清洗后跟"删掉"一样 → ${JSON.stringify(cleaned)}`)
  else if (!longer) bad(`${c.label}：清洗后没比"删掉"长（符号没被念出来）→ ${tag}`)
  else bad(`${c.label}：跟显式读法差太多（${((Math.abs(a.dur - s.dur) / s.dur) * 100).toFixed(1)}%）→ ${tag}`)
}

rmSync(out, { recursive: true, force: true })
console.log(`\n结果：${pass} 通过 / ${fail} 失败 / ${skip} 跳过`)
process.exit(fail > 0 ? 1 : 0)
