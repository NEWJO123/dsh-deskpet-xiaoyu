/**
 * tools/fix-index-utf8.mjs —— 检查 index.html 的中文 + 缓存版本号
 *
 * ## 为什么要这个脚本
 *   2026-11-10 我用 `Set-Content` 改 index.html 的缓存版本号（?v=39→40），
 *   PowerShell 5.1 默认按 **ANSI/GBK** 编码读 UTF-8 文件 ⇒ 中文全部变成乱码，
 *   连 `id="chat-input"` 那个节点都被吃掉 ⇒ pet.js 里 `chatInput.addEventListener`
 *   抛 TypeError ⇒ **整份脚本从那一行往后全不执行**。
 *
 *   从外面看就是"她还站在那儿，但菜单点不开、说话没反应、什么都点不动"。
 *   trace 里只有一行 `act: "undefined"`，非常难查。
 *
 * ## 规矩（写进脚本，防止再犯）
 *   **以后改任何带中文的文件，一律用 node / write 工具，绝不用 PowerShell 的
 *   Set-Content / Out-File。**（`-Encoding UTF8` 在 PS 5.1 里是带 BOM 的 UTF-8，
 *   而且管道传输本身会按控制台代码页转码，中文必坏。）
 *
 * ⚠️⚠️ 2026-11-20 真踩到的地雷
 *   这个脚本原来有一句「检测到中文损坏 ⇒ 整体重建 index.html」，
 *   而 buildIndex() 里存的是**一份过期快照**（还是"日记"按钮那版，
 *   没有 voice-hud 通话卡、没有"开关声音"按钮）。
 *   ⇒ 跑一次就把当前页面回退成老样子，通话卡直接没了。
 *   而且探测词（翻开她的日记 / 她的桌面）当前页面本来就没有
 *   （日记入口早移到右键菜单了）⇒ **每次跑都会触发重建**。
 *
 *   现在改成：**只报不毁**。探测到缺东西就打印缺什么、退出码非 0，
 *   绝不碰文件。真的坏了用 write 工具照着 git 历史改回去，别用脚本重建。
 *   （页面结构一直在长，"整体重建"这条路本身就不该存在。）
 *
 * 用法：node tools/fix-index-utf8.mjs
 *   —— 幂等：已经正确就什么都不改，只报告。
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const file = join(root, 'tools', 'pet-page', 'index.html')

let src = readFileSync(file, 'utf8')
const orig = src
/* 去 BOM（PowerShell 写出来的必然带 BOM；HTML 里留着没坏处但不干净） */
if (src.charCodeAt(0) === 0xfeff) src = src.slice(1)

/* 关键节点：少一个就说明文件被写坏了（不是"某个词变了"）。
   探测词必须跟**当前**页面结构对得上 —— 页面一直在长，
   拿老词去探测会永远误报，然后触发重建（这正是原来的地雷）。 */
const probeWords = ['跟她说话', '跟小鱼说句话', 'id="voice-hud"', 'data-act="voice"', 'id="chat-mic"']
const broken = probeWords.filter((w) => !src.includes(w))
if (broken.length) {
  console.error('⚠️ index.html 缺少这些节点：' + broken.join(' / '))
  console.error('   ⇒ **不自动重建**（重建模板是过期的，会删掉通话卡）。')
  console.error('   请用 write 工具照着 git 历史修，或 git checkout 后手动改。')
  process.exit(1)
}
console.log('结构完好（只检查版本号）')

/* 版本号：从现有文件里读出来，只保证 ≥ 已知最新，不动别的 */
const needCss = 41
const needJs = 134
const cssV = Number((src.match(/pet\.css\?v=(\d+)/) || [])[1] || 0)
const jsV = Number((src.match(/pet\.js\?v=(\d+)/) || [])[1] || 0)
if (cssV < needCss) src = src.replace(/pet\.css\?v=\d+/, 'pet.css?v=' + needCss)
if (jsV < needJs) src = src.replace(/pet\.js\?v=\d+/, 'pet.js?v=' + needJs)

if (src !== orig) {
  writeFileSync(file, src, 'utf8')
  console.log('已写回 tools/pet-page/index.html')
} else {
  console.log('无需改动')
}
