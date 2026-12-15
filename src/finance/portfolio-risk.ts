import { GraphError } from '../graph.ts'
import { timestamp } from './metadata.ts'
import type { InstrumentInput, PortfolioInput } from './types.ts'

export function contractTerms(instrument: InstrumentInput, leverage: number) {
  const assetType = instrument.assetType === undefined ? 'other' : instrument.assetType
  if (!['stock', 'etf', 'leveraged-etf', 'option', 'contract', 'other'].includes(assetType)) {
    throw new GraphError('INVALID_UNITS', 'unknown instrument assetType')
  }
  const contract = assetType === 'option' || assetType === 'contract'
  const multiplier = !contract && instrument.contractMultiplier === undefined ? 1 : instrument.contractMultiplier
  if (typeof multiplier !== 'number' || !Number.isFinite(multiplier) || multiplier <= 0
    || (!contract && multiplier !== 1 && instrument.assetType !== undefined)) {
    throw new GraphError('INVALID_UNITS', 'option and contract assets require a positive contractMultiplier, other types use 1')
  }
  if (assetType === 'option' && leverage !== 1) {
    throw new GraphError('INVALID_UNITS', 'option premium cannot be converted to underlying exposure with leverage')
  }
  return {
    assetType: instrument.assetType === undefined && multiplier !== 1 ? 'contract' : assetType,
    contractMultiplier: multiplier,
    exposureBasis: assetType === 'option' ? 'premium only, excludes underlying notional and delta' : 'market value times leverage',
  }
}

type Returns = Map<number, number>
type Pair = { left: string; right: string; samples: number; correlation: number | null; reason: string | null }

function observations(points: NonNullable<PortfolioInput['returnSeries']>[string], cutoff: number): Returns {
  if (!Array.isArray(points) || points.length > 5000) {
    throw new GraphError('INVALID_RETURNS', 'each return series must be an array with at most 5000 points')
  }
  const result: Returns = new Map()
  for (const point of points) {
    const at = timestamp(point?.asOf, 'return.asOf')
    const availableAt = timestamp(point.availableAt, 'return.availableAt')
    if (availableAt < at) throw new GraphError('INVALID_RETURNS', 'return cannot be available before the period ends')
    if (availableAt > cutoff) continue
    if (!Number.isFinite(point.value) || result.has(at)) {
      throw new GraphError('INVALID_RETURNS', 'returns must be finite with one available value per instant')
    }
    result.set(at, point.value)
  }
  return result
}

// Scale before centering so even extreme finite input cannot overflow the sums of squares.
function normalized(values: number[]) {
  const scale = Math.max(...values.map(Math.abs))
  if (!scale) return null
  const scaled = values.map(value => value / scale)
  const mean = scaled.reduce((sum, value) => sum + value, 0) / scaled.length
  const centered = scaled.map(value => value - mean)
  const length = Math.hypot(...centered)
  return length === 0 ? null : centered.map(value => value / length)
}

function correlate(left: string, right: string, series: Map<string, Returns>): Pair {
  const xs = series.get(left)
  const ys = series.get(right)
  const aligned = xs && ys ? [...xs.keys()].filter(at => ys.has(at)).sort((a, b) => a - b) : []
  const pair = { left, right, samples: aligned.length, correlation: null }
  if (!xs || !ys) return { ...pair, reason: 'missing series' }
  if (aligned.length < 3) return { ...pair, reason: 'fewer than three shared observations' }
  const x = normalized(aligned.map(at => xs.get(at)!))
  const y = normalized(aligned.map(at => ys.get(at)!))
  if (!x || !y) return { ...pair, reason: 'zero variance' }
  const coefficient = x.reduce((sum, value, i) => sum + value * y[i]!, 0)
  return { ...pair, correlation: Math.max(-1, Math.min(1, coefficient)), reason: null }
}

export function portfolioCorrelation(input: PortfolioInput) {
  const basis = 'Pearson on supplied instrument returns with matching period ends, available by asOf. Excludes position direction.'
  const missing = (reason: string, pairs: Pair[] = []) => ({ basis, status: 'unavailable' as const, pairs, reason })
  const raw = input.returnSeries
  if (raw === undefined) return missing('return series not supplied')
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new GraphError('INVALID_RETURNS', 'returnSeries must be keyed by instrument id')
  const ids = [...new Set(input.positions.filter(p => p.quantity !== 0).map(p => p.instrument.id))].sort()
  if (ids.length < 2) return missing('fewer than two distinct instruments')
  if (ids.length > 100) return missing('pairwise correlation supports up to 100 instruments')
  const series = new Map<string, Returns>()
  const cutoff = timestamp(input.asOf, 'portfolio.asOf')
  for (const id of ids) {
    if (Object.hasOwn(raw, id)) series.set(id, observations(raw[id]!, cutoff))
  }
  const pairs = ids.flatMap((left, i) => ids.slice(i + 1).map(right => correlate(left, right, series)))
  const valid = pairs.filter(pair => pair.correlation !== null).length
  if (!valid) return missing('no estimable pairs', pairs)
  return valid === pairs.length ? { basis, pairs, status: 'available' as const, reason: null }
    : { basis, pairs, status: 'partial' as const, reason: 'some pairs unavailable' }
}
