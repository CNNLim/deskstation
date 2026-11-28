/**
 * 统一判定工具：让每套测试都真的能"失败"。
 * 用法：
 *   import { check, finish } from './lib/check.mjs'
 *   check('某某必须成立', cond, '实际值')
 *   finish()   // 有任一失败 → 退出码 1
 */
const results = []

export function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail })
  console.log(`  ${ok ? '[ok]  ' : '[FAIL]'} ${name}${detail ? ' — ' + detail : ''}`)
  return !!ok
}

/** 断言相等，失败时打印期望值与实际值 */
export function equals(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  return check(name, ok, ok ? '' : `期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`)
}

/** 断言数值落在区间内 */
export function between(name, actual, min, max) {
  const ok = typeof actual === 'number' && actual >= min && actual <= max
  return check(name, ok, `实际 ${actual}，要求 ${min}–${max}`)
}

export function summary() {
  const failed = results.filter((r) => !r.ok)
  console.log('\n=== SUMMARY ===')
  console.log(JSON.stringify({ total: results.length, failed: failed.map((f) => f.name) }, null, 2))
  return failed
}

export function finish() {
  const failed = summary()
  if (results.length === 0) {
    console.log('没有任何断言 —— 视为失败（不允许空跑通过）')
    process.exit(1)
  }
  if (failed.length === 0) {
    console.log('全部通过')
    process.exit(0)
  }
  console.log(`有 ${failed.length} 项失败`)
  process.exit(1)
}
