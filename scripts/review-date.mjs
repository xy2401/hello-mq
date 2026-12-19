// Use the same calendar day on a local workstation and in UTC-based Actions.
const calendar = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' })

function isDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false
  const date = new Date(value + 'T00:00:00Z')
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export function reviewDate(text, today = new Date()) {
  const cutoff = today instanceof Date ? calendar.format(today) : today
  if (!isDate(cutoff)) throw new RangeError('核对基准日应为有效的 YYYY-MM-DD 日期')
  for (const [, date] of text.matchAll(/资料核对日期：(\d{4}-\d{2}-\d{2})。/g)) {
    if (date <= cutoff && isDate(date)) return date
  }
  return null
}
