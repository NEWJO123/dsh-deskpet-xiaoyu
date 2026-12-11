/**
 * tools/pet-movie-media-test.mjs —— 浏览器帧拼图 + 真实流时长（需要 ffmpeg）
 * 只测 tileImages：把多张 JPEG 拼成一张 PNG，时间码按输入顺序保留。
 */
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { probeStreamDuration, runBin, tileImages } from '../lib/pet-movie-media.mjs'

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => (v ? ok(m) : bad(m))

const makeJpeg = async (color) => {
  const r = await runBin('ffmpeg', [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', `color=c=${color}:s=320x180:d=1`,
    '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'mjpeg', '-',
  ], { binary: true, timeoutMs: 15000 })
  if (!r.stdoutBuffer?.length) throw new Error('生成测试图失败：' + String(r.stderr || '').slice(0, 120))
  return r.stdoutBuffer
}

console.log('浏览器帧拼图（ffmpeg）\n')
try {
  const colors = ['red', 'green', 'blue', 'white', 'black']
  const frames = []
  for (let i = 0; i < colors.length; i++) frames.push({ bytes: await makeJpeg(colors[i]), time: i * 3 })
  const one = await tileImages(frames, { cols: 3, rows: 2, maxSheets: 1, tileWidth: 160, tileHeight: 90 })
  check(one.ok === true && one.sheets.length === 1, 'tileImages：不足一格用最后一帧补满，输出一张')
  check(one.sheets[0].bytes?.[0] === 0x89 && one.sheets[0].bytes?.[1] === 0x50, 'tileImages：输出是 PNG')
  check(one.sheets[0].times.length === 5 && one.sheets[0].times[4] === 12, 'tileImages：时间码按输入保留')
  check((await tileImages([], {})).ok === false, 'tileImages：空输入明确失败')

  /* 真实流时长：时间轴必须按它排（站点接口说的片长常常只是正片长度）。 */
  const local = join(tmpdir(), 'dsh-media-probe-test.mp4')
  const mk = await runBin('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=10', '-t', '4',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', local,
  ], { timeoutMs: 30000 })
  if (mk.code === 0) {
    const probe = await probeStreamDuration(local, { timeoutMs: 20000 })
    check(probe.ok === true && Math.abs(probe.durationSec - 4) < 0.6, '真实流时长：本地文件能探出时长')
    check((await probeStreamDuration('', {})).ok === false, '真实流时长：没有地址明确失败')
  } else {
    bad('真实流时长：生成测试文件失败')
  }
  try { rmSync(local, { force: true }) } catch { }
} catch (e) {
  bad('测试抛异常：' + String(e?.message || e))
}
console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exitCode = fail ? 1 : 0
