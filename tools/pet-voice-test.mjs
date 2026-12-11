/**
 * 语音档案库离线单测（全离线：临时目录，不合成真音频、不联网）。
 * 跑法：node tools/pet-voice-test.mjs
 */
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  normalizePitch, normalizeRate, normalizeProfile, previewParams,
  createVoiceProfiles, DEFAULT_PROFILE_ID,
} from '../lib/pet-voice.mjs'

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const assert = (c, m) => c ? ok(m) : bad(m)
const throws = (fn, kw, m) => {
  try { fn(); bad(m + '（居然没报错）') } catch (e) {
    String(e && e.message).includes(kw) ? ok(m) : bad(m + '（报错内容不对：' + String(e && e.message) + '）')
  }
}

console.log('语音档案：音调 / 语速归一化')
assert(normalizePitch('+10Hz') === '+10Hz', 'pitch +10Hz 原样')
assert(normalizePitch('-5Hz') === '-5Hz', 'pitch -5Hz 原样')
assert(normalizePitch('') === '+0Hz', 'pitch 空值归零')
assert(normalizePitch('999Hz') === '+50Hz', 'pitch 上限夹到 +50Hz')
assert(normalizePitch('-999Hz') === '-50Hz', 'pitch 下限夹到 -50Hz')
assert(normalizeRate('+10%') === '+10%', 'rate +10% 原样')
assert(normalizeRate('-5%') === '-5%', 'rate -5% 原样')
assert(normalizeRate('999%') === '+100%', 'rate 上限夹到 +100%')
assert(normalizeRate('-999%') === '-50%', 'rate 下限夹到 -50%')
throws(() => normalizePitch('10px'), '格式不对', 'pitch 非法格式被拒')
throws(() => normalizeRate('10Hz'), '格式不对', 'rate 非法格式被拒')

console.log('语音档案：档案校验')
const base = { id: 'soft', name: '软软的', voice: 'zh-CN-XiaoyiNeural', provider: 'edge', pitch: '+8Hz', rate: '-5%' }
const p = normalizeProfile(base)
assert(p.id === 'soft' && p.pitch === '+8Hz' && p.rate === '-5%', '合法档案归一化')
assert(normalizeProfile({ name: 'x', voice: 'zh-CN-XiaoyiNeural' }, { generateId: true }).id.startsWith('voice-'), '没给 id 自动生成')
throws(() => normalizeProfile({ ...base, id: '../x' }), 'id', '非法 id 被拒')
throws(() => normalizeProfile({ ...base, name: '' }), '名字', '空名字被拒')
throws(() => normalizeProfile({ ...base, voice: 'zh-CN-X;rm -rf' }), '音色', '音色带命令字符被拒')
throws(() => normalizeProfile({ ...base, provider: 'edge;evil' }), '服务', '非法服务名被拒')

console.log('语音档案：试听参数')
const q = previewParams(p, '试听一下')
assert(q.text === '试听一下' && q.voice === 'zh-CN-XiaoyiNeural', '试听带文本与音色')
assert(q.pitch === '+8Hz' && q.rate === '-5%' && q.provider === 'edge', '试听带音调/语速/服务')
assert(previewParams(p).text.length > 0, '不给文本时用档案里的试听句')

console.log('语音档案：落盘 / 增删改')
const tmp = mkdtempSync(join(tmpdir(), 'pet-voice-test-'))
const stateDir = join(tmp, 'state')
mkdirSync(stateDir, { recursive: true })
try {
  writeFileSync(join(stateDir, 'voice-settings.json'), JSON.stringify({
    voice: 'zh-CN-YunyangNeural', pitch: '+5Hz', rate: '+3%', provider: 'edge',
  }))
  const v = createVoiceProfiles({ stateDir })
  assert(v.list().length === 1 && v.list()[0].id === DEFAULT_PROFILE_ID, '首次读自动建默认档案')
  assert(v.list()[0].voice === 'zh-CN-YunyangNeural' && v.list()[0].pitch === '+5Hz',
    '默认档案跟着全局语音设置走')
  assert(v.list()[0].readonly === true, '默认档案标成不可删')

  v.upsert(base)
  assert(v.list().length === 2 && v.get('soft').name === '软软的', '新增一份档案')
  assert(existsSync(join(stateDir, 'voice-profiles.json')), '档案写进状态目录')
  v.upsert({ ...base, name: '软软的（改）', pitch: '+12Hz' })
  assert(v.get('soft').name === '软软的（改）' && v.get('soft').pitch === '+12Hz', '编辑同一 id 是覆盖不是追加')

  const v2 = createVoiceProfiles({ stateDir })
  assert(v2.get('soft') && v2.get('soft').pitch === '+12Hz', '重开实例后档案还在')
  assert(JSON.parse(readFileSync(join(stateDir, 'voice-profiles.json'), 'utf8')).profiles.length === 2,
    '磁盘上确实是两份')

  throws(() => v.remove(DEFAULT_PROFILE_ID), '默认档案', '默认档案不许删')
  throws(() => v.remove('ghost'), '没有这个', '删不存在的档案有明确提示')
  assert(v.remove('soft').length === 1, '删掉自建档案')

  console.log('语音档案：坏文件不崩')
  writeFileSync(join(stateDir, 'voice-profiles.json'), '{ broken')
  const v3 = createVoiceProfiles({ stateDir })
  assert(v3.list().length === 1 && v3.list()[0].id === DEFAULT_PROFILE_ID, '档案文件坏了自动回默认，不崩')
} finally {
  rmSync(tmp, { recursive: true, force: true })
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail > 0 ? 1 : 0)
