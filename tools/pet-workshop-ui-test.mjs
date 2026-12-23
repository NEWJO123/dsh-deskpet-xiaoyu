/**
 * tools/pet-workshop-ui-test.mjs —— 创意工坊 2.0 界面离线渲染检查
 * ============================================================================
 * 不打开浏览器：用离线 React 替身跑 client.js 里的真组件（WorkshopPanel），
 * 把 16 个界面状态各渲染一遍，断言关键文案/按钮都在、没有抛错、没有 undefined。
 *
 * 数据用临时目录里的假本机内容（不依赖主人的真实形象）。
 * 跑法：node tools/pet-workshop-ui-test.mjs
 */
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { buildPreviewData, renderView } from './workshop-preview.mjs'

const here = dirname(fileURLToPath(import.meta.url))
let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const assert = (c, m) => (c ? ok(m) : bad(m))

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
const stateDir = mkdtempSync(join(tmpdir(), 'pet-workshop-ui-'))
try {
  const localDir = join(stateDir, 'workshop', 'local')
  mkdirSync(join(localDir, 'media'), { recursive: true })
  const defs = [
    { id: 'ui-1', name: '明月小鱼', cat: 'healing', tags: ['治愈', '原创'], featured: true },
    { id: 'ui-2', name: '清风小鱼', cat: 'healing', tags: ['治愈', '原创'], featured: false },
    { id: 'ui-3', name: '抽象小鱼', cat: 'funny', tags: ['搞怪', '抽象'], featured: true },
    { id: 'ui-4', name: '鲸鱼小鱼', cat: 'anime', tags: ['二次元', '鲸鱼'], featured: false },
    { id: 'ui-5', name: '古风小鱼', cat: 'guofeng', tags: ['国风', '古风'], featured: true },
    { id: 'ui-6', name: '企鹅小鱼', cat: 'funny', tags: ['搞怪', '企鹅'], featured: false },
  ]
  const items = defs.map((d) => {
    for (const suf of ['', '-desk', '-light']) writeFileSync(join(localDir, 'media', d.id + suf + '.png'), PNG)
    return {
      id: d.id, name: d.name, author: '本机', version: '1.0.0', category: d.cat, tags: d.tags,
      shortDescription: '一句话简介：' + d.name, description: '## 关于这张形象\n\n- 画布：1024\n- 适合：测试\n\n> 本机演示内容',
      license: 'All-Rights-Reserved',
      previewUrl: '/api/deskpet/pet/workshop/local-media/' + d.id + '.png',
      screenshots: [
        { url: '/api/deskpet/pet/workshop/local-media/' + d.id + '.png', caption: '封面' },
        { url: '/api/deskpet/pet/workshop/local-media/' + d.id + '-desk.png', caption: '桌面效果' },
        { url: '/api/deskpet/pet/workshop/local-media/' + d.id + '-light.png', caption: '浅色展示' },
      ],
      localFile: d.id + '-1.0.0.dshpet', sha256: 'a'.repeat(64), bytes: 21000000, canvas: 1024,
      featured: d.featured, blocked: false,
      versions: [{ version: '1.0.0', date: '2026-12-15', changelog: '首次上架（本机演示）' }],
      createdAt: '2026-12-15T00:00:00+08:00', updatedAt: '2026-12-15T00:00:00+08:00',
    }
  })
  writeFileSync(join(localDir, 'index.json'), JSON.stringify({ schema: 'deskpet-workshop/v2', updatedAt: '2026-12-15T00:00:00+08:00', items }))
  const { views } = buildPreviewData(stateDir)
  const expect = {
    home: ['创意工坊', '本周精选', '共 6 个形象', '已安装', '收藏', '换上', '正在使用', '本机'],
    'home-mixed': ['安装', '更新', '可更新', '换上', '正在使用'],
    'home-tagmenu': ['标签（可多选，命中任一）', '找到 2 个形象', '清空', '好了'],
    'home-search-empty': ['没有找到匹配的形象', '清空筛选'],
    'home-empty': ['工坊里还没有形象', '投稿我的形象'],
    'home-error': ['工坊没打开', '重试', 'HTTP 404'],
    'home-skeleton': ['dp-ws-skel'],
    detail: ['返回工坊', '介绍', '更新记录', '更多信息', '你可能也喜欢', '本机演示内容', '已收藏', '分享', '封面'],
    'detail-versions': ['已装这个', '首次上架（本机演示）', 'v1.0.0'],
    confirm: ['安装这张形象？', '装完立即换上', '本机演示内容', '取消', '安装'],
    installing: ['正在安装…', '正在下载并校验', '安装中…'],
    'install-error': ['没装上', '重试', '下载超时'],
    installed: ['已安装 3 个', '检查更新', '有新版本', '更新', '卸载', '换上', '使用中'],
    favorites: ['收藏 2 个', '明月小鱼', '古风小鱼', '正在使用'],
    submit: ['投稿我的形象', '选一张本机形象', '生成投稿包', '作品名称', '版本号', '许可', '标签（逗号分隔'],
    'submit-done': ['投稿包已生成', '复制投稿文案', '打开投稿页', '再投一张', '【创意工坊投稿】'],
  }
  console.log('\n创意工坊界面离线渲染检查')
  for (const name of Object.keys(views)) {
    let html = ''
    try { html = renderView(views[name]) } catch (e) { bad(name + ' 渲染抛错：' + String(e && e.message || e)); continue }
    const errs = []
    if (html.includes('#ERROR')) errs.push('组件抛错')
    if (html.includes('>undefined<') || html.includes('>NaN<')) errs.push('出现 undefined/NaN')
    if (!/<[a-z]/.test(html)) errs.push('没有渲染出任何元素')
    const miss = (expect[name] || []).filter((t) => !html.includes(t))
    if (miss.length) errs.push('缺文案：' + miss.join('、'))
    if (errs.length) bad(name + '：' + errs.join('；'))
    else ok(name + '（' + (expect[name] || []).length + ' 条文案都在）')
  }
  /* 额外：关键交互元素确实是按钮/输入框，不是纯文字 */
  const home = renderView(views.home)
  assert((home.match(/<button/g) || []).length >= 20, '发现页有足够多的可点按钮（≥20）')
  assert(/<input[^>]*placeholder="搜形象、作者、标签…"/.test(home), '搜索框在（带占位文案）')
  const detail = renderView(views.detail)
  assert((detail.match(/dp-ws-thumb/g) || []).length >= 3, '详情页有 3 张缩略图')
  assert(detail.includes('dp-ws-stage-img'), '详情页大图舞台在')
  const confirm = renderView(views.confirm)
  assert(/type="checkbox"/.test(confirm), '确认框有「装完立即换上」勾选')
  const installed = renderView(views.installed)
  assert(installed.includes('确认卸载') === false, '卸载默认不直接显示确认（要两步）')
} catch (e) {
  bad('测试自己炸了：' + String(e && e.stack || e))
} finally {
  rmSync(stateDir, { recursive: true, force: true })
}
console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败')
process.exit(fail ? 1 : 0)
