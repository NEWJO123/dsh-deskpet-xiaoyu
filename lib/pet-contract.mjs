// lib/pet-contract.mjs —— 底层绝对禁令：陪伴感第一
// ============================================================================
// ⛔ 这不是建议，是底线。任何功能、文案、配置、交互，违反下面这条就算错。
//
// 主人 2026-11-11 原话：
//   「要有强烈被陪伴的感觉，让用户感受的爱跟被爱，用户体验跟使用感受极好，
//     没有复杂的配置，没有多余的配置，没有看不懂的词，这是最重要的，
//     以此为所有的判断标准。」
//
// 判断顺序永远是：
//   ① 用户会不会更明显地感觉到“她在陪我、她在乎我”？
//   ② 会不会让用户更累、更多配置、更多看不懂的词？
//   ③ 如果②成立，就算功能再“正确”，也不做。
// ============================================================================

export const COMPANION_FIRST = Object.freeze({
  id: 'companion-first',
  level: 'absolute-prohibition',
  rule: '要有强烈被陪伴的感觉，让用户感受到爱与被爱；用户体验和使用感受必须极好；没有复杂的配置，没有多余的配置，没有看不懂的词。',
  checks: Object.freeze([
    '她说的每一句话，都必须是“在乎你的人”会说的话，不是系统、状态、模型、参数、阈值的播报。',
    '用户看到的任何界面、提示、默认行为，先问：这会让他更被陪伴，还是更累？更累就不做。',
    '不新增用户看不懂、用不上的配置；能默认做好就不让用户选。',
    '判断标准不是“代码跑通了”，而是“用户用起来是不是真的觉得被陪着、被爱着”。',
  ]),
})

/** 启动时自检：底线条目不能为空、不能被悄悄删掉。 */
export function assertCompanionFirst(contract = COMPANION_FIRST) {
  if (!contract || contract.level !== 'absolute-prohibition') {
    throw new Error('陪伴第一底线缺失或被改动')
  }
  if (!String(contract.rule || '').includes('被陪伴') || !String(contract.rule || '').includes('没有看不懂的词')) {
    throw new Error('陪伴第一底线内容不完整')
  }
  if (!Array.isArray(contract.checks) || contract.checks.length < 4) {
    throw new Error('陪伴第一底线的判断标准不完整')
  }
  return true
}

export default COMPANION_FIRST
