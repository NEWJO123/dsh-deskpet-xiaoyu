// tools/apply-humor-persona.mjs —— 一次性：给 personas/*.json 加 humor 段
// ⚠️ 用 node 写（PowerShell 读中文是乱码，改 JSON 会毁文件）。
// ⚠️ 只做**文本插入**（在最后一个 } 前塞一段），不 JSON.stringify 重排 ——
//    否则整个文件会被重新格式化，diff 里全是噪音（实测 60 行变 200 行）。
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const HUMOR = {
  infp: {
    style: 'empathy',
    lens: '先看感受，再看事；笑到一半会突然软下来，想到自己',
    signature: ['我笑完有点难受', '我想到我妈了', '它妈妈是不是也没睡好'],
  },
  entp: {
    style: 'snark',
    lens: '先把事拆穿，再反问一句，最后把矛头转向主人',
    signature: ['这不就是…', '你也没好到哪去', '说真的，这合理吗'],
  },
  esfp: {
    style: 'wild',
    lens: '不评价对错，直接把画面往更荒谬的方向推，越离谱越好',
    signature: ['我也想试试', '要是我就…', '啊啊啊好可爱'],
  },
  istj: {
    style: 'chronicle',
    lens: '像在写观察日志：先记录客观事实，再给一句克制的结论',
    signature: ['记录：', '观察结果：', '建议持续关注'],
  },
  estj: {
    style: 'verdict',
    lens: '像在开庭：先陈述事实，再定罪，最后量刑',
    signature: ['本庭认为', '判决如下', '明显不成比例'],
  },
}

const root = process.argv[2] || '.'
for (const [id, humor] of Object.entries(HUMOR)) {
  const f = join(root, 'personas', id + '.json')
  let raw = readFileSync(f, 'utf8').replace(/^\uFEFF/, '')
  const j = JSON.parse(raw)
  if (j.humor) { console.log('跳过（已有 humor）：' + id); continue }
  const at = raw.lastIndexOf('}')
  if (at < 0) { console.log('❌ 找不到收尾括号：' + id); continue }
  const block = ',\n  "humor": ' + JSON.stringify(humor, null, 2).split('\n').join('\n  ')
  raw = raw.slice(0, at).replace(/\s*$/, '') + block + '\n}\n'
  /* 插完必须还能解析，否则不写（防止把人格文件写坏）。 */
  try {
    const check = JSON.parse(raw)
    if (!check.humor || !check.humor.style) throw new Error('humor 没写进去')
  } catch (e) {
    console.log('❌ ' + id + ' 插入后解析失败，已跳过：' + String(e?.message || e))
    continue
  }
  writeFileSync(f, raw, 'utf8')
  console.log('✅ ' + id + ' → ' + humor.style)
}
