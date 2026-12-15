import { GraphError } from '../graph.ts'

type PriceFields = Record<string, unknown>
interface HistoryInput {
  readonly times: unknown[]
  readonly quote: PriceFields
  readonly adjusted: PriceFields
  readonly interval: string
  readonly fetchedAt: string
  readonly start: number | undefined
  readonly end: number | undefined
}

function numberAt(values: unknown, index: number): number | null {
  const value: unknown = Array.isArray(values) ? values[index] : undefined
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

// With no trusted session calendar use a conservative full interval from bar start.
function intervalEnd(start: number, interval: string): number {
  const periods = Number.parseInt(interval, 10)
  if (interval.endsWith('mo')) {
    const end = new Date(start)
    return end.setUTCMonth(end.getUTCMonth() + periods)
  }
  const minutes = interval.endsWith('wk') ? 10_080 : interval.endsWith('d') ? 1440 : interval.endsWith('h') ? 60 : 1
  return start + periods * minutes * 60_000
}

export function yahooHistory({ times, quote, adjusted, interval, fetchedAt, start, end }: HistoryInput) {
  const observed = Date.parse(fetchedAt)
  const excludedBars = { missingClose: 0, invalidOhlc: 0, duplicate: 0, future: 0 }
  const timestamps = times.map(time => typeof time === 'number' && time > 0 ? Math.trunc(time * 1000) : NaN)
  const counts = new Map<number, number>()
  for (const time of timestamps) counts.set(time, (counts.get(time) ?? 0) + 1)
  const bars = timestamps.flatMap((time, index) => {
    if (!Number.isFinite(time) || (start !== undefined && time < start) || (end !== undefined && time >= end)) return []
    if (time > observed) { excludedBars.future++; return [] }
    // A conflicting duplicate has no authoritative ordering. Reject both.
    if (counts.get(time) !== 1) { excludedBars.duplicate++; return [] }
    const open = numberAt(quote.open, index)
    const high = numberAt(quote.high, index)
    const low = numberAt(quote.low, index)
    const close = numberAt(quote.close, index)
    if (close === null) { excludedBars.missingClose++; return [] }
    if ((high !== null && high < Math.max(open ?? close, close)) || (low !== null && low > Math.min(open ?? close, close))) {
      excludedBars.invalidOhlc++
      return []
    }
    return [{
      timestamp: new Date(time).toISOString(), open, high, low, close,
      volume: numberAt(quote.volume, index), adjustedClose: numberAt(adjusted.adjclose, index),
      ...(intervalEnd(time, interval) > observed ? { incomplete: true } : {}),
    }]
  }).sort((a, b) => a.timestamp.localeCompare(b.timestamp))
  if (!bars.length) throw new GraphError('UNAVAILABLE', 'Yahoo history returned no usable bars after time and OHLC checks')
  return { bars, excludedBars }
}
