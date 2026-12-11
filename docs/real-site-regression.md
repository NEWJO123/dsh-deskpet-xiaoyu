# 真实站点回归记录（P13a，2026-11-05）

方法：headless Edge（`--headless=new --remote-debugging-port`，一次性临时 profile）+ 插件自己的
`lib/pet-movie-bridge.mjs`（probe = 页面内 `<video>` 探针；captureFrames = CDP 只截视频矩形）。
**全程无头、无窗口，不碰真机前台。**

## 结果

| 站点 | probe | `<video>` | duration | 可信截图 | 备注 |
|---|---|---|---|---|---|
| B站（对照组） | ✅ | ✅ | 213s（正确） | ✅ 2 帧 | readyState 0 / paused（未点播），时长与矩形仍可读 |
| 腾讯视频 | ✅ | ✅ | 15s | ✅ 2 帧 | **实际在播**（currentTime 前进、paused=false）——15s 疑为片头广告/试看时长 |
| 爱奇艺 | ✅ | ✅ | 30s | ✅ 2 帧 | **实际在播**（currentTime 前进）——30s 同样疑为试看片头 |
| 芒果TV | ✅（页面加载） | ❌ | 0 | — | 页面标题正确但 `<video>` 未出现：需交互点播或播放器在跨域 iframe（探针只递归同源 iframe） |
| 优酷 | — | — | — | — | **拿不到真实视频页 URL**：首页/频道/搜索页全部纯 JS 懒加载，headless dump-dom 无视频链接；待真机会话用地址栏补测 |
| YouTube / Vimeo | — | — | — | — | 本机网络不可达（超时），无法回归 |

## 结论与已知局限

1. **通用 `generic` live 索引在腾讯/爱奇艺上端到端可用**：自动认片（URL 识别）→ `<video>` 探针（时长/进度/矩形）→ CDP 只截视频矩形（2 帧、进度校验通过）。
2. **广告/试看时长会污染 live 索引**：`<video>.duration` 在片头阶段是广告时长（15s/30s）。这是通用站点的已知局限 —— 索引会在播正片后发现时长变化，建索引时如果拿的是广告时长，段落表就只有片头。后续可选优化：播放中监测 duration 变化自动重建 live 索引。
3. **芒果TV**：真机需要确认是否要点一下播放才出现 `<video>`（headless 无法模拟交互，按设计不点击）。
4. **优酷/YouTube/Vimeo**：分别受 URL 获取与网络限制，本次未回归；不假装测过。

## P13b-1 真实 CDP 验证（2026-11-05）

环境：headless Edge（`--headless=new --remote-debugging-port=9222`，一次性临时 profile），
打开已知测试片 BV1Tf4w6REJQ。

- `POST /api/deskpet/pet/movie/bridge/probe` → `ok:true`、`hasVideo:true`、`duration:95`、`videoKey` 为 blob URL、rect 正常；
- `lib/pet-movie-bridge.captureFrames` → `ok:true`，2 帧 JPEG（22182 / 22709 字节），
  `currentTime` 9.69→10.29 前进（真实播放中）；
- 说明：CDP 只截 `<video>` rect，进度前进通过校验，不截整窗。

## P13b-2 UIA 视频矩形截图兜底（2026-11-05）

环境：可见 Edge（独立临时 profile，**不开 CDP 端口**），前台播放 BV1FRnn6UESy。

- `pet-window-watch.ps1` 读出 `videoRect = 173,464,1287,726`、`hwnd = 12649784`；
- `captureScreenVideoFrames` → `ok:true`、`trusted:true`、`source:uia-screen-rect`，
  2 帧 JPEG（50866 / 69067 字节）；
- 说明：只在“前台窗口 + UIA 视频矩形 + 屏幕拷贝”三件事同时成立时才可信；
  不开 CDP 也能工作，但切后台/矩形过期必须明确失败（代码里有 15 秒新鲜度闸）。

## P13b-3 智能弹幕暂停 / 拖动 / 恢复（2026-11-05）

环境：可见 Edge + CDP 9223 仅用于控制媒体元素（暂停/播放/改 currentTime），
播放器时间仍走 UIA / 插件自己的时钟。

- 暂停：`lastPause` from 35.525 → 34，`smart.epoch` 14，`performance.lastInvalidation.reason=pause`；
- 恢复：`lastResume` from 33.438 → 46.093，`smart.epoch` 15；
- 拖动：`lastSeek` from 60.854 → 7.236（delta -53.618，kind=seek，big=true），`smart.epoch` 16；
- 观测指标：beats 58、labeled 42、coverage 0.72、generated 20、sent 12、dropped 8、
  linesPerMinute 3、lastParsed.lines 2（高密度下没有堆句）；
- 结论：暂停/恢复/拖动都会推进 epoch、清空旧弹幕并触发 performance 失效；不是“旧台词继续飘”。

## 复跑方式

PowerShell 里跑探测脚本（临时 profile + 9341 起的调试端口，测完 taskkill 回收），或真机开
`--remote-debugging-port=9222` 后在电影面板点「测一下浏览器桥」。
