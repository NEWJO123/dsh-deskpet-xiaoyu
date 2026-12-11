/**
 * tools/pet-video-sites-test.mjs —— 常用视频网站适配表 + 本地学习（离线）
 * 守：站点识别、标题后缀清理、按域名学习、学习摘要不暴露完整 URL。
 */
import {
  VIDEO_SITE_ADAPTERS, adapterForUrl, cleanAdapterTitle, hostOf,
  isKnownVideoSite, learnedTitleSuffix, learningKey, mergeSiteObservation,
  siteLearningSummary, titleSuffixFrom,
} from '../lib/pet-video-sites.mjs'

let pass = 0, fail = 0
const ok = (m) => { pass++; console.log('  ✅ ' + m) }
const bad = (m) => { fail++; console.log('  ❌ ' + m) }
const check = (v, m) => { if (v) ok(m); else bad(m); return Boolean(v) }

console.log('常用视频网站适配（离线）\n')
try {
  check(VIDEO_SITE_ADAPTERS.some((x) => x.id === 'vimeo') && VIDEO_SITE_ADAPTERS.some((x) => x.id === 'tencent'), '适配表：包含常用站点')
  check(adapterForUrl('https://www.bilibili.com/video/BV1').id === 'bilibili', '识别：B站')
  check(adapterForUrl('https://youtu.be/abc').id === 'youtube', '识别：YouTube')
  check(adapterForUrl('https://vimeo.com/123').id === 'vimeo', '识别：Vimeo')
  check(adapterForUrl('https://v.qq.com/x/cover/abc.html').id === 'tencent', '识别：腾讯视频')
  check(adapterForUrl('https://www.iqiyi.com/v_abc.html').id === 'iqiyi', '识别：爱奇艺')
  check(adapterForUrl('https://v.youku.com/v_show/id_x.html').id === 'youku', '识别：优酷')
  check(adapterForUrl('https://www.mgtv.com/b/123.html').id === 'mgtv', '识别：芒果TV')
  check(adapterForUrl('https://www.ixigua.com/123').id === 'xigua', '识别：西瓜视频')
  check(adapterForUrl('https://www.douyin.com/video/123').id === 'douyin', '识别：抖音网页版')
  check(adapterForUrl('https://www.xiaohongshu.com/explore/123').id === 'xiaohongshu', '识别：小红书')
  check(adapterForUrl('https://weibo.com/tv/show/123').id === 'weibo', '识别：微博')
  check(adapterForUrl('https://example.com/video/1').id === 'generic', '未知站：generic 兜底')
  check(hostOf('https://www.vimeo.com/123') === 'vimeo.com', 'host 去 www')

  check(cleanAdapterTitle('一段视频 - Vimeo', adapterForUrl('https://vimeo.com/1')) === '一段视频', '标题：去 Vimeo 后缀')
  check(cleanAdapterTitle('一段视频_腾讯视频', adapterForUrl('https://v.qq.com/x')) === '一段视频', '标题：去腾讯视频后缀')
  check(cleanAdapterTitle('标题 - Google Chrome', adapterForUrl('https://example.com/x')) === '标题', '标题：去浏览器后缀')
  check(titleSuffixFrom('一段视频 - Vimeo', '一段视频') === '- Vimeo', '学习：从标题/og:title 猜网站后缀')
  check(titleSuffixFrom('一段视频', '一段视频') === '', '学习：相同标题不猜后缀')

  let book = mergeSiteObservation({}, {
    url: 'https://vimeo.com/123', adapter: adapterForUrl('https://vimeo.com/123'),
    title: '一段视频', titleSuffix: '- Vimeo', durationSec: 120, ok: true, at: 100,
  })
  check(book['vimeo.com'].uses === 1 && book['vimeo.com'].ok === 1, '学习：第一次记录 uses/ok')
  book = mergeSiteObservation(book, { url: 'https://vimeo.com/456', title: '另一段', durationSec: 90, ok: true, at: 200 })
  check(book['vimeo.com'].uses === 2 && book['vimeo.com'].ok === 2 && book['vimeo.com'].lastDurationSec === 90, '学习：同域名累计复用')
  check(learnedTitleSuffix(book, 'https://vimeo.com/789') === '- Vimeo', '学习：下次能取回标题后缀')
  check(isKnownVideoSite('https://vimeo.com/1', {}) === true, '学习：内置常用站算已知')
  check(isKnownVideoSite('https://new-site.example/v/1', book) === false, '学习：未知站没学过不算已知')
  const learnedBook = mergeSiteObservation(book, { url: 'https://new-site.example/v/1', title: '新站视频', ok: true })
  check(isKnownVideoSite('https://new-site.example/v/1', learnedBook) === true, '学习：新站成功一次后算已知，下次可自动处理')
  const summary = siteLearningSummary(book)
  check(summary.count >= 1 && summary.items[0].host === 'vimeo.com', '摘要：按最近使用排，带域名')
  check(!JSON.stringify(summary).includes('https://vimeo.com/123'), '摘要：不暴露完整 URL')
} catch (e) {
  bad('测试抛异常：' + String(e?.message || e))
}
console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exitCode = fail ? 1 : 0
