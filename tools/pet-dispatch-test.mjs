// tools/pet-dispatch-test.mjs —— 「她能动手」统一分流：GUI 任务 vs agent 任务
import { pickExecutor, looksLikeGuiTask } from '../lib/pet-dispatch.mjs'

let ok = 0, bad = 0
const t = (name, cond, extra = '') => {
  if (cond) { ok++; console.log('  ✅ ' + name) } else { bad++; console.log('  ❌ ' + name + (extra ? '：' + extra : '')) }
}

console.log('【一】文件/命令/查询 → agent（hands）')
const handsCases = [
  '帮我把 D 盘那个文件删了',
  '帮我看下天气预报',
  '帮我查一下 Node 版本',
  '帮我整理一下桌面上的文件',
  '帮我写个 Python 脚本',
  '帮我记一下明天要交房租',
  '帮我看看这个项目里有多少个 mjs',
  '帮我下载那个网页的内容',
  '帮我算一下 123 乘 456',
]
for (const s of handsCases) t(s, pickExecutor(s) === 'hands', 'got=' + pickExecutor(s))

console.log('\n【二】GUI 操作 → 任务机（task）')
const taskCases = [
  '帮我点击一下保存按钮',
  '双击那个图标',
  '在游戏里点开始',
  '帮我把微信窗口拖到右边',
  '截图看看我现在在干嘛',
  '看看屏幕上写了什么',
  '帮我右键菜单里选刷新',
  '在浏览器里点那个下载按钮',
  '帮我最小化这个窗口',
  '在 Excel 里输入这一行',
]
for (const s of taskCases) t(s, pickExecutor(s) === 'task', 'got=' + pickExecutor(s))

console.log('\n【三】别把"桌面/打开软件"误判成 GUI')
t('「桌面上的文件整理一下」是文件活', !looksLikeGuiTask('桌面上的文件整理一下'))
t('「打开记事本」可以由命令行开', !looksLikeGuiTask('打开记事本'))
t('「打开浏览器」可以由命令行开', !looksLikeGuiTask('打开浏览器'))

console.log('\n【四】开关组合')
t('全关 → null', pickExecutor('帮我查天气', { handsOn: false, taskOn: false }) === null)
t('只开 task → task', pickExecutor('帮我查天气', { handsOn: false, taskOn: true }) === 'task')
t('只开 hands → hands', pickExecutor('帮我点按钮', { handsOn: true, taskOn: false }) === 'hands')
t('默认全开，GUI 走 task', pickExecutor('帮我点按钮') === 'task')
t('空字符串 → null', pickExecutor('') === null)
t('非字符串安全', pickExecutor(null) === null)

console.log(`\n结果：${ok} 通过 / ${bad} 失败`)
process.exit(bad ? 1 : 0)
