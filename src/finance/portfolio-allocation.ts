import { GraphError } from '../graph.ts'
import type { InstrumentInput, PortfolioInput } from './types.ts'

interface ValuedLot {
  readonly instrumentId: string
  readonly base: { readonly marketValue: number }
  readonly exposure: number
}

interface Classification {
  readonly sector: string | null
  readonly themes: readonly string[]
}

interface Exposure {
  readonly marketValue: number
  readonly netExposure: number
  readonly grossExposure: number
}

function finite(value: number): number {
  if (!Number.isFinite(value)) throw new GraphError('INVALID_NUMBER', 'allocation calculation exceeds numeric limits')
  return value
}

function targetsOf(input: PortfolioInput) {
  const weights = input.targetWeights
  const targets = new Map<string, number>()
  if (weights === undefined) return targets
  if (weights === null || typeof weights !== 'object' || Array.isArray(weights)) {
    throw new GraphError('INVALID_TARGET', 'targetWeights must map instrument ids to fractions')
  }
  let total = 0
  for (const [id, value] of Object.entries(weights)) {
    if (!id || id !== id.trim() || !Number.isFinite(value) || value < 0 || value > 1) {
      throw new GraphError('INVALID_TARGET', 'each target requires an unpadded instrument id and a fraction in [0, 1]')
    }
    targets.set(id, value)
    total += value
  }
  if (total > 1 + 1e-12) throw new GraphError('INVALID_TARGET', 'target weights exceed 100% of NAV')
  return targets
}

function label(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new GraphError('INVALID_CLASSIFICATION', 'sector and theme names must be nonempty strings')
  }
  return value.trim()
}

function classification({ sector, themes }: InstrumentInput): Classification {
  if (themes !== undefined && !Array.isArray(themes)) {
    throw new GraphError('INVALID_CLASSIFICATION', 'themes must be an array')
  }
  return {
    sector: sector === undefined ? null : label(sector),
    themes: [...new Set((themes ?? []).map(label))].sort(),
  }
}

function classifications(input: PortfolioInput) {
  const known = new Map<string, Classification>()
  for (const { instrument } of input.positions) {
    const value = classification(instrument)
    const previous = known.get(instrument.id)
    if (previous && (previous.sector !== value.sector || previous.themes.length !== value.themes.length
      || previous.themes.some((name, i) => name !== value.themes[i]))) {
      throw new GraphError('CONFLICTING_INSTRUMENT', 'inconsistent sector or themes for the same instrument')
    }
    known.set(instrument.id, value)
  }
  return known
}

type Buckets = Map<string | null, Exposure>

function add(buckets: Buckets, name: string | null, row: ValuedLot) {
  const prior = buckets.get(name)
  buckets.set(name, {
    marketValue: finite((prior?.marketValue ?? 0) + row.base.marketValue),
    netExposure: finite((prior?.netExposure ?? 0) + row.exposure),
    grossExposure: finite((prior?.grossExposure ?? 0) + Math.abs(row.exposure)),
  })
}

function groups(buckets: Buckets, total: number) {
  return Array.from(buckets, ([name, values]) => ({ name, ...values, weight: finite(values.marketValue / total) }))
}

/** Compare only explicit targets. Untargeted holdings must not imply a liquidation. */
export function portfolioAllocation(input: PortfolioInput, positions: readonly ValuedLot[], total: number) {
  const targets = targetsOf(input)
  const known = classifications(input)
  const values = new Map<string, number>()
  const sectors: Buckets = new Map()
  const themes: Buckets = new Map()
  for (const row of positions) {
    const info = known.get(row.instrumentId)
    if (!info) throw new GraphError('MISSING_INSTRUMENT', 'missing allocation instrument')
    values.set(row.instrumentId, finite((values.get(row.instrumentId) ?? 0) + row.base.marketValue))
    add(sectors, info.sector, row)
    for (const name of info.themes.length ? info.themes : [null]) add(themes, name, row)
  }
  const ids = new Set([...values.keys(), ...targets.keys()])
  const instruments = Array.from(ids, instrumentId => {
    const marketValue = values.get(instrumentId) ?? 0
    const currentWeight = finite(marketValue / total)
    const targetWeight = targets.get(instrumentId) ?? null
    return {
      instrumentId, marketValue, currentWeight, targetWeight,
      deviation: targetWeight === null ? null : currentWeight - targetWeight,
      rebalanceAmount: targetWeight === null ? null : finite(targetWeight * total - marketValue),
    }
  })
  return {
    instruments, sectors: groups(sectors, total), themes: groups(themes, total),
    basis: 'Signed market value / NAV. Deviation = current minus target. Rebalance = target value minus current value in base currency before costs. Themes overlap at full exposure. Null classification means unassigned.',
    optimization: { status: 'not_run', methods: ['Black-Litterman', 'Kelly', 'risk parity'] },
  }
}
