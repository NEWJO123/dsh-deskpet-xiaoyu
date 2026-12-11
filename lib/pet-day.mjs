// lib/pet-day.mjs —— 全插件唯一的「天 key」实现
// ============================================================================
// 2026-11-08 统一：原来有 5 份各自复制的实现，分散在
//   pet-crosstalk.mjs / pet-memory-vault.mjs / pet-diary.mjs /
//   pet-thoughts.mjs / pet-vision.mjs
//
// 它们逻辑完全一样（本地时区、两位补零、`YYYY-MM-DD`），但入参形态不同：
//   · pet-crosstalk / pet-memory-vault / pet-vision：吃毫秒时间戳（ts = Date.now()）
//   · pet-diary / pet-thoughts：吃 Date 对象（d = new Date()）
//
// 这份统一实现两种都吃：Date 原样用；数字（或可转成数字的值）按毫秒时间戳；
// 空值 / 坏值退回当前时间。时区一律用**本地时间**，不用 UTC —— 凌晨算今天，
// 跟主人作息一致（日记 / 心事 / 记忆都靠这条对齐）。
//
// ⚠️ 全插件唯一实现，改这里就够了 —— 不要再往别的文件里复制一份，避免 5 份漂移。
// ============================================================================

/** 入参归一成 Date：Date 原样；其余按毫秒时间戳（保留旧 `Number(ts) || Date.now()` 语义）。 */
function toDate(value) {
  if (value instanceof Date) return value
  const n = Number(value)
  return new Date(n || Date.now())
}

/** 本地日 key：'YYYY-MM-DD'。 */
export function dayKey(date = new Date()) {
  const d = toDate(date)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** 历史别名：日记 / 心事里叫 todayKey，跟 dayKey 是同一个实现。 */
export const todayKey = dayKey
