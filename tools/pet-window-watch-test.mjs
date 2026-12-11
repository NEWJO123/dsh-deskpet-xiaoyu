/**
 * tools/pet-window-watch-test.mjs —— 常驻窗口监听（离线）
 * 覆盖：JSON 行解析、空/坏行、前台窗口事件、tops 透传、停止清理。
 */
import { EventEmitter } from 'node:events'
import { parseWindowWatchLine, createWindowWatcher } from '../lib/pet-window-watch.mjs'

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => v ? ok(m) : bad(m)

console.log('窗口监听（离线）\n')

const line = JSON.stringify({
  ok: true,
  title: '测试视频_哔哩哔哩_bilibili',
  proc: 'msedge',
  tops: [{ title: '测试视频_哔哩哔哩_bilibili', proc: 'msedge' }, { title: '', proc: '' }],
})
const evt = parseWindowWatchLine(line)
check(evt && evt.ok === true, '合法 JSON 能解析')
check(evt.fg.title.includes('测试视频') && evt.fg.proc === 'msedge', '前台窗口字段正确')
check(evt.tops.length === 1 && evt.tops[0].proc === 'msedge', 'tops 过滤空窗口')
const playerLine = JSON.stringify({
  ok: true, changed: false, title: '测试视频_哔哩哔哩_bilibili', proc: 'msedge', tops: null,
  player: { sec: 58, duration: 71, paused: true, at: 1793780359598, hwnd: 123456, videoRect: { x: 80, y: 446, w: 1446, h: 814 } },
})
const pevt = parseWindowWatchLine(playerLine)
check(pevt && pevt.changed === false && pevt.player.sec === 58 && pevt.player.duration === 71 && pevt.player.paused === true, '播放器时间字段能解析')
check(pevt.player.hwnd === 123456, 'UIA 窗口句柄能解析')
check(pevt.player.videoRect && pevt.player.videoRect.w === 1446 && pevt.player.videoRect.h === 814, 'UIA 视频矩形能解析')
const videoLine = JSON.stringify({
  ok: true, changed: false, title: '测试视频_哔哩哔哩_bilibili', proc: 'msedge', tops: null, player: null,
  video: { hwnd: 123456, proc: 'msedge', x: 80, y: 446, w: 1205, h: 679 },
})
const vevt = parseWindowWatchLine(videoLine)
check(vevt && vevt.video && vevt.video.w === 1205 && vevt.video.hwnd === 123456, '没有播放器时间时也能带视频矩形')
check(parseWindowWatchLine('not json') === null, '非 JSON 行不抛')
check(parseWindowWatchLine('{"ok":false}') === null, '失败行忽略')
check(parseWindowWatchLine('') === null, '空行忽略')

class FakeChild extends EventEmitter {
  constructor() {
    super()
    this.stdout = new EventEmitter()
    this.stderr = new EventEmitter()
    this.killed = false
  }
  kill() { this.killed = true; this.emit('close') }
}

const heartbeatLine = JSON.stringify({
  ok: true, changed: false, heartbeat: true, title: '知乎 - Microsoft Edge', proc: 'msedge', tops: null,
  idleMs: 1234, idleBucket: 0, input: 'mouse', lastInput: 'keyboard',
  url: 'https://www.zhihu.com/hot', media: { app: 'cloudmusic', playing: true, kind: 'music', title: '夜曲' },
  smtc: { app: 'MSEdge', title: '测试视频_哔哩哔哩_bilibili', sec: 58.2, duration: 71, status: 'Paused', at: 1793780359598, lastUpdatedAt: 1793780350000 },
})
const child = new FakeChild()
const seen = []
const statusSeen = []
const playerSeen = []
const videoSeen = []
const smtcSeen = []
const watcher = createWindowWatcher({
  pluginDir: '.',
  spawnImpl: () => child,
  onEvent: (e) => seen.push(e),
  onStatus: (e) => statusSeen.push(e),
  onPlayerTime: (p) => playerSeen.push(p),
  onVideo: (v) => videoSeen.push(v),
  onSmtc: (s) => smtcSeen.push(s),
})
check(watcher.start() === true, '能启动 watcher')
child.stdout.emit('data', Buffer.from(line + '\n'))
child.stdout.emit('data', Buffer.from(playerLine + '\n'))
child.stdout.emit('data', Buffer.from(videoLine + '\n'))
child.stdout.emit('data', Buffer.from(heartbeatLine + '\n'))
await new Promise((r) => setTimeout(r, 5))
check(seen.length === 1 && seen[0].tops[0].proc === 'msedge', 'stdout 事件能回调')
check(statusSeen.length === 4 && statusSeen[3].idleMs === 1234 && statusSeen[3].url.includes('zhihu'), '每行（含心跳）都走 onStatus，带 idle/url')
check(playerSeen.length === 1 && playerSeen[0].sec === 58 && playerSeen[0].paused === true, '播放器时间单独回调（不触发窗口事件）')
check(videoSeen.length === 1 && videoSeen[0].hwnd === 123456, '视频矩形单独回调')
check(smtcSeen.length === 1 && smtcSeen[0].sec === 58.2 && smtcSeen[0].status === 'Paused' && smtcSeen[0].lastUpdatedAt === 1793780350000, '媒体会话（SMTC）单独回调')
check(watcher.state().running === true && watcher.state().events === 1, '状态记录正确')
check(watcher.state().statusUpdates === 4, '状态样本计数正确')
check(watcher.state().playerUpdates === 1, '播放器更新时间计数正确')
check(watcher.state().videoUpdates === 1, '视频矩形更新计数正确')
check(watcher.state().smtcUpdates === 1, '媒体会话更新计数正确')
watcher.stop()
check(child.killed === true, 'stop 会杀子进程')
check(watcher.state().running === false, 'stop 后状态为停')

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
