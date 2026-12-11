/**
 * tools/pet-persona-test.mjs —— 「第一次见面 / 称呼 / 纪念日」离线单测
 * ============================================================================
 * 守 P1：
 *   ① 出厂空白：不预设「主人」，没确认过走引导；
 *   ② 老用户迁移：custom-persona.json 有称呼/名字就视为已确认，沿用「主人」；
 *   ③ 两步引导：先问怎么称呼，再问她叫什么；抽名字覆盖 3 种说法；
 *   ④ applyAddress：{userName} / 主人 / 空地址 → 你；{selfName} → 她的名字；
 *   ⑤ 纪念日：7/30/100/365 天；⑥ 预设包结构；⑦ 持久化与坏 JSON 容错。
 *
 * 用法：node tools/pet-persona-test.mjs
 * ============================================================================
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  DEFAULT_SELF_NAME, systemUserName, blankProfile, PRIVATE_PRESETS,
  createPersonaStore, applyAddress,
} from '../lib/pet-persona.mjs'
import { profileOf } from '../lib/pet-voice-line.mjs'
import { CUSTOM_DEFAULTS, cleanCustomPersona } from '../lib/pet-custom-persona.mjs'

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }
const assert = (c, m) => c ? ok(m) : bad(m)
const eq = (got, want, m) => {
  const a = JSON.stringify(got), b = JSON.stringify(want)
  a === b ? ok(`${m}（${a}）`) : bad(`${m}：期望 ${b}，实际 ${a}`)
}

const tmpRoot = mkdtempSync(join(tmpdir(), 'pet-persona-test-'))
let seq = 0
const newDir = (label) => {
  const d = join(tmpRoot, `${label}-${++seq}`)
  mkdirSync(d, { recursive: true })
  return d
}
const DAY = 86_400_000

try {
  console.log('人格空白：出厂默认')
  {
    const b = blankProfile()
    eq(b, {
      selfName: '小鱼', address: '', metAt: 0, onboarded: false, preset: '', updatedAt: 0,
    }, 'blankProfile 是空白档案')
    assert(b.address === '', '默认不叫「主人」')
    assert(b.onboarded === false, '默认未完成引导')
    assert(DEFAULT_SELF_NAME === '小鱼', '默认自称是小鱼')
    const b2 = blankProfile()
    b2.address = '改坏了'
    eq(blankProfile().address, '', 'blankProfile 每次返回新对象')
  }

  console.log('\n系统用户名')
  {
    const u = systemUserName()
    assert(typeof u === 'string' && Array.from(u).length <= 12, `systemUserName ≤12 字（${u || '(空)'}）`)
    assert(!/[\\/@\s]/.test(u), 'systemUserName 不含域名前缀/特殊字符')
  }

  console.log('\n预设包')
  {
    assert(PRIVATE_PRESETS.length >= 2, `至少两个预设包（${PRIVATE_PRESETS.length} 个）`)
    for (const p of PRIVATE_PRESETS) {
      assert(Boolean(p.id && p.name && p.desc), `预设 ${p.id} 有 id/name/desc`)
      const keysOK = p.lines && ['intro', 'care', 'miss'].every((k) => {
        const v = p.lines[k]
        return Array.isArray(v) ? v.length > 0 : String(v || '').trim().length > 0
      })
      assert(keysOK, `预设 ${p.id} 的 lines 含 intro/care/miss`)
    }
    assert(blankProfile().preset === '', '预设默认不启用')
  }

  console.log('\napplyAddress 称呼替换')
  {
    eq(applyAddress('{userName}，早呀。主人今天好吗？', { address: '小林', selfName: '小鱼' }),
      '小林，早呀。小林今天好吗？', '{userName} 和 主人 都换成称呼')
    eq(applyAddress('主人，{selfName}在呢', { address: '', selfName: '小鲸' }),
      '你，小鲸在呢', '地址为空时换成「你」')
    eq(applyAddress('{selfName} 和 {userName}', { address: ' 小林 ', selfName: ' 小鲸 ' }),
      '小鲸 和 小林', 'profile 首尾空白被收掉')
    eq(applyAddress(undefined, undefined), '', 'undefined 不崩、返回空串')
    eq(applyAddress('没有占位符', {}), '没有占位符', '无占位符原样返回')
  }

  console.log('\n空白仓库与第一次见面')
  let clock = 1_760_000_000_000
  {
    const st = createPersonaStore({ stateDir: newDir('blank'), now: () => clock })
    eq(st.get(), blankProfile(), '没有 persona.json 时返回空白档案')
    assert(st.needsOnboarding() === true, '空白档案需要引导')
    eq(st.onboardingPrompt(), '我叫小鱼。你呢，我该怎么叫你呀？', '第一步引导台词')
    const first = st.ensureFirstMeet()
    assert(first.metAt === clock, 'ensureFirstMeet 写入首次见面时间')
    clock += 5000
    assert(st.ensureFirstMeet().metAt === first.metAt, '重复 ensureFirstMeet 不覆盖 metAt')
  }

  console.log('\n两步引导：抽名字')
  {
    const cases = [
      ['我叫阿青', '阿青'],
      ['我是小周', '小周'],
      ['叫我阿福', '阿福'],
      ['你可以叫我小林', '小林'],
    ]
    for (const [text, want] of cases) {
      const st = createPersonaStore({ stateDir: newDir('extract'), now: () => clock })
      const r = st.handleOnboardingReply(text)
      eq(r.address, want, `从「${text}」抽出称呼`)
      assert(r.done === false, `「${text}」还停留在第一步`)
      assert(r.reply.includes('好呀，' + want), `「${text}」回复包含称呼`)
      eq(st.get().address, want, `「${text}」称呼已落盘`)
    }
    const stFail = createPersonaStore({ stateDir: newDir('extract-fail'), now: () => clock })
    const rFail = stFail.handleOnboardingReply('随便')
    assert(rFail.done === false && !rFail.address, '抽不出名字时不瞎填')
    eq(rFail.reply, '那我该怎么叫你呀？直接告诉我一个名字就好。', '抽不出名字的追问台词')
    eq(stFail.get().address, '', '失败后地址仍为空')
  }

  console.log('\n两步引导：取名与完成')
  {
    const st = createPersonaStore({ stateDir: newDir('onboard'), now: () => clock })
    st.ensureFirstMeet()
    st.handleOnboardingReply('你可以叫我小林')
    const r = st.handleOnboardingReply('你就叫小鲸吧')
    assert(r.done === true, '第二步完成')
    eq(st.get().selfName, '小鲸', '她的名字改成小鲸')
    eq(st.get().address, '小林', '称呼保持小林')
    eq(st.get().onboarded, true, 'onboarded 置 true')
    eq(r.reply, '嗯，我记住了。以后我就是小鲸，你是小林。', '完成台词')
    assert(st.needsOnboarding() === false, '完成后不再走引导')

    const st2 = createPersonaStore({ stateDir: newDir('onboard-reject'), now: () => clock })
    st2.handleOnboardingReply('我叫小林')
    const r2 = st2.handleOnboardingReply('不用啦，就叫小鱼')
    assert(r2.done === true && st2.get().selfName === '小鱼', '拒绝取名时保持默认小鱼')
    assert(st2.get().onboarded === true, '拒绝取名也完成引导')
  }

  console.log('\nupdate 清洗与状态闸')
  {
    const st = createPersonaStore({ stateDir: newDir('update'), now: () => clock })
    const u = st.update({ address: '  小\n林  ', selfName: ' 小\r\n鲸 ' })
    eq(u.address, '小林', 'address 去换行/trim')
    eq(u.selfName, '小鲸', 'selfName 去换行/trim')
    eq(st.update({ onboarded: false }).onboarded, false, 'onboarded 不能被改回 false')
    eq(st.update({ onboarded: true }).onboarded, true, 'onboarded 可以改 true')
    eq(st.update({ onboarded: false }).onboarded, true, '已确认后保持 true')
    const long = st.update({ address: '一二三四五六七八九十十一十二' })
    eq(Array.from(long.address).length, 12, '超长称呼截到 12 字')
    eq(st.update({ preset: 'whale' }).preset, 'whale', '合法预设可启用')
    eq(st.update({ preset: 'ghost' }).preset, '', '未知预设被清空')
  }

  console.log('\n持久化读写')
  {
    const dir = newDir('persist')
    const st = createPersonaStore({ stateDir: dir, now: () => clock })
    st.update({ address: '小林', selfName: '小鲸', onboarded: true })
    assert(existsSync(join(dir, 'persona.json')), 'persona.json 已写入')
    const st2 = createPersonaStore({ stateDir: dir, now: () => clock })
    eq(st2.get().address, '小林', '新实例读到称呼')
    eq(st2.get().selfName, '小鲸', '新实例读到名字')
    const raw = JSON.parse(readFileSync(join(dir, 'persona.json'), 'utf8'))
    eq(raw.address, '小林', '磁盘 JSON 内容正确')
    eq(readdirSync(dir).filter((name) => name.includes('.tmp-')), [], '原子写临时文件不残留')
  }

  console.log('\n旧 custom-persona 迁移')
  {
    const dir = newDir('migrate')
    writeFileSync(join(dir, 'custom-persona.json'), JSON.stringify({
      name: '自定义小鱼', selfName: '小鱼', address: '主人', tone: 'gentle',
    }), 'utf8')
    const st = createPersonaStore({ stateDir: dir, now: () => clock })
    const p = st.get()
    eq(p.address, '主人', '老用户「主人」称呼原样保留')
    eq(p.selfName, '小鱼', '老用户名字保留')
    eq(p.onboarded, true, '老用户视为已确认')
    assert(p.metAt > 0, '迁移写入 metAt（文件 mtime 或 now）')
    assert(st.needsOnboarding() === false, '老用户不重新引导')
    assert(existsSync(join(dir, 'persona.json')), '迁移结果落到 persona.json')

    const dir2 = newDir('migrate2')
    writeFileSync(join(dir2, 'custom-persona.json'), JSON.stringify({ selfName: '小鲸', address: '' }), 'utf8')
    eq(createPersonaStore({ stateDir: dir2, now: () => clock }).get().onboarded, true,
      '旧文件只有 selfName 也算已确认')

    const dir3 = newDir('migrate-empty')
    writeFileSync(join(dir3, 'custom-persona.json'), JSON.stringify({ selfName: '', address: '' }), 'utf8')
    const p3 = createPersonaStore({ stateDir: dir3, now: () => clock }).get()
    assert(p3.onboarded === false && p3.address === '', '旧文件没填过称呼/名字则不迁移')
  }

  console.log('\n坏 JSON 容错')
  {
    const dir = newDir('broken')
    writeFileSync(join(dir, 'persona.json'), '{ broken', 'utf8')
    const st = createPersonaStore({ stateDir: dir, now: () => clock })
    eq(st.get(), blankProfile(), 'persona.json 坏掉回空白档案')
    assert(st.needsOnboarding() === true, '坏文件不会误判成已确认')
  }

  console.log('\n纪念日')
  {
    const dir = newDir('anniversary')
    const t0 = 1_760_000_000_000
    let nowMs = t0
    const st = createPersonaStore({ stateDir: dir, now: () => nowMs })
    st.ensureFirstMeet()
    for (const [daysElapsed, wantDay] of [[6, 7], [29, 30], [99, 100], [364, 365]]) {
      nowMs = t0 + daysElapsed * DAY
      const line = st.anniversaryLine()
      assert(line.includes(`第 ${wantDay} 天`), `认识第 ${wantDay} 天提醒（${line || '空'}）`)
    }
    nowMs = t0 + 3 * DAY
    eq(st.anniversaryLine(), '', '普通日子不提醒')
    const blank = createPersonaStore({ stateDir: newDir('anniversary-blank'), now: () => nowMs })
    eq(blank.anniversaryLine(), '', 'metAt=0 不提醒')
  }

  console.log('\n跨模块默认值收口')
  {
    eq(profileOf({}).address, '', 'pet-voice-line 默认 address 为空')
    eq(profileOf({ speech: { address: '' } }).address, '', 'profileOf 保留空 address（不 fallback 主人）')
    eq(CUSTOM_DEFAULTS.address, undefined, 'pet-custom-persona 不再带 address（0.9.68 已删）')
    eq(cleanCustomPersona({}).address, undefined, 'cleanCustomPersona 不再写 address（0.9.68 已删）')
  }
} finally {
  rmSync(tmpRoot, { recursive: true, force: true })
}

console.log(`\nRESULT: pass=${pass} fail=${fail}`)
if (fail > 0) process.exit(1)
