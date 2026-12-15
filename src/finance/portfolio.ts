import { GraphError } from '../graph.ts'
import { assertAvailableBy, timestamp } from './metadata.ts'
import { portfolioAllocation } from './portfolio-allocation.ts'
import { contractTerms, portfolioCorrelation } from './portfolio-risk.ts'
import type { FxRateInput, PortfolioInput, PortfolioPositionInput } from './types.ts'

function finite(value: number, field: string, minimum?: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || (minimum !== undefined && value < minimum)) {
    throw new GraphError('INVALID_NUMBER', `${field} must be finite${minimum === undefined ? '' : ` and at least ${minimum}`}`)
  }
  return value
}

function eligibleFx(input: PortfolioInput, from: string, historical?: FxRateInput) {
  const to = input.baseCurrency
  if (from === to) {
    if (historical !== undefined) throw new GraphError('INVALID_UNITS', 'costFx requires a foreign-currency holding')
    return { from, to, rate: 1, asOf: input.asOf, availableAt: input.asOf, provider: 'identity', inverted: false }
  }
  const cutoff = timestamp(input.asOf, 'portfolio.asOf')
  const candidates = historical === undefined ? input.fx : [historical]
  const selected = candidates.filter(rate =>
    ((rate.from === from && rate.to === to) || (rate.from === to && rate.to === from))
    && timestamp(rate.asOf, 'FX.asOf') <= cutoff && timestamp(rate.availableAt, 'FX.availableAt') <= cutoff,
  ).sort((a, b) => timestamp(b.asOf, 'FX.asOf') - timestamp(a.asOf, 'FX.asOf')
    || Number(b.from === from) - Number(a.from === from))[0]
  if (!selected) throw new GraphError('MISSING_FX', `no ${from}/${to} FX snapshot was available by ${input.asOf}`)
  const { asOf, availableAt, provider } = selected
  if (typeof provider !== 'string' || !provider.trim()) throw new GraphError('INVALID_METADATA', `FX ${from}/${to} provider is required`)
  const quoted = finite(selected.rate, `FX ${from}/${to}.rate`, Number.MIN_VALUE)
  const inverted = selected.from !== from
  const rate = inverted ? finite(1 / quoted, 'inverse FX', Number.MIN_VALUE) : quoted
  return { from, to, rate, asOf, availableAt, provider, inverted }
}

const defaultWarningDays = 7

type Notice = { code: string; message: string; params?: Record<string, string | number> }

// A sum of squared weights can land one ULP above an exact policy boundary.
function exceeds(value: number, limit: number) {
  return value - limit > 4 * Number.EPSILON * Math.max(value, limit)
}

function checkAge(input: PortfolioInput, asOf: string, subject: string, warnings: Notice[]) {
  const age = (timestamp(input.asOf, 'portfolio.asOf') - timestamp(asOf, subject)) / 86_400_000
  if (age <= (input.maxAgeDays ?? defaultWarningDays)) return
  const message = `stale ${subject} as of ${asOf} at portfolio snapshot ${input.asOf}`
  if (input.maxAgeDays !== undefined) throw new GraphError('STALE_DATA', message)
  warnings.push({ code: 'stale', message, params: { subject, asOf } })
}

function valuePosition(input: PortfolioInput, position: PortfolioPositionInput, warnings: Notice[]) {
  const { id, quantity, price, costBasisPerUnit, instrument } = position
  const { currency } = instrument
  finite(quantity, `${id}.quantity`)
  finite(price, `${id}.price`, 0)
  finite(costBasisPerUnit, `${id}.costBasisPerUnit`, 0)
  assertAvailableBy(position.metadata, input.asOf, `position "${id}"`)
  assertAvailableBy(instrument.metadata, input.asOf, `instrument "${instrument.id}"`)
  checkAge(input, position.metadata.asOf, `${id} price`, warnings)
  const fx = eligibleFx(input, currency)
  if (currency !== input.baseCurrency) {
    checkAge(input, fx.asOf, `FX ${currency}/${input.baseCurrency}`, warnings)
    if (position.costFx === undefined) warnings.push({
      code: 'costFx', message: `${id} cost uses snapshot FX, excluding holding-period FX P&L`, params: { id },
    })
  }
  const costFx = position.costFx === undefined ? fx : eligibleFx(input, currency, position.costFx)
  const leverage = position.leverage === undefined ? 1 : finite(position.leverage, 'leverage')
  const terms = contractTerms(instrument, leverage)
  if (terms.assetType === 'option') warnings.push({ code: 'premium', message: 'option exposure uses premium only, excluding underlying notional and delta' })
  if (terms.assetType === 'leveraged-etf' && position.leverage === undefined) warnings.push({ code: 'leverage', message: `${id} has no leverage factor, exposure uses market value`, params: { id } })
  const units = finite(quantity * terms.contractMultiplier, 'units')
  const marketValue = finite(units * price, 'marketValue')
  const cost = finite(units * costBasisPerUnit, 'costBasis')
  const baseMarketValue = finite(marketValue * fx.rate, 'base.marketValue')
  const baseCost = finite(cost * costFx.rate, 'base.costBasis')
  if (leverage === 0) throw new GraphError('INVALID_NUMBER', 'leverage cannot be zero')
  const underlyingId = position.underlyingId === undefined ? instrument.id : position.underlyingId
  if (typeof underlyingId !== 'string' || !underlyingId.trim()) throw new GraphError('INVALID_METADATA', 'underlyingId must be nonempty')
  return {
    id, instrumentId: instrument.id, instrumentTitle: instrument.title, currency, fx, costFx, leverage, underlyingId, ...terms,
    exposure: finite(baseMarketValue * leverage, 'exposure'),
    original: { quantity, price, costBasis: cost, marketValue, unrealizedPnl: marketValue - cost },
    base: { currency: input.baseCurrency, costBasis: baseCost, marketValue: baseMarketValue, unrealizedPnl: baseMarketValue - baseCost },
  }
}

type ValuedPosition = ReturnType<typeof valuePosition>

function concentrationOf(input: PortfolioInput, rows: ValuedPosition[], total: number, warnings: Notice[]) {
  const limits = input.concentrationLimits
  if (limits !== undefined && (typeof limits !== 'object' || !limits || Array.isArray(limits))) {
    throw new GraphError('INVALID_METADATA', 'concentrationLimits must be an object')
  }
  const top1Limit = limits?.top1Weight === undefined ? 0.25 : finite(limits.top1Weight, 'top1Weight', 0)
  const hhiLimit = limits?.hhi === undefined ? 0.2 : finite(limits.hhi, 'hhi', 0)
  const byInstrument = new Map<string, number>()
  for (const row of rows) {
    byInstrument.set(row.instrumentId, (byInstrument.get(row.instrumentId) ?? 0) + row.base.marketValue)
  }
  const weights = Array.from(byInstrument.values(), value => Math.abs(value) / total).sort((a, b) => b - a)
  const hhi = finite(weights.reduce((sum, weight) => sum + weight * weight, 0), 'hhi')
  const top1Weight = weights[0] ?? 0
  if (exceeds(top1Weight, top1Limit)) warnings.push({
    code: 'weight', message: `largest instrument exceeds ${top1Limit * 100}% of NAV`, params: { limit: top1Limit * 100 },
  })
  if (exceeds(hhi, hhiLimit)) warnings.push({
    code: 'hhi', message: `portfolio HHI exceeds ${hhiLimit}`, params: { limit: hhiLimit },
  })
  const invested = weights.reduce((sum, weight) => sum + weight, 0)
  return {
    basis: 'absolute net market value per instrument divided by NAV, excluding cash from the numerator',
    limits: { top1Weight: top1Limit, hhi: hhiLimit },
    top1Weight, top5Weight: weights.slice(0, 5).reduce((sum, weight) => sum + weight, 0),
    hhi, effectivePositions: hhi > 0 ? finite(invested ** 2 / hhi, 'effectivePositions') : null,
    effectivePositionsBasis: 'inverse HHI after normalizing absolute instrument weights to exclude idle cash',
  }
}

function exposures(rows: ValuedPosition[], total: number) {
  const buckets = new Map<string, { net: number; gross: number }>()
  for (const { underlyingId, exposure } of rows) {
    const bucket = buckets.get(underlyingId) ?? { net: 0, gross: 0 }
    buckets.set(underlyingId, { net: bucket.net + exposure, gross: bucket.gross + Math.abs(exposure) })
  }
  const gross = rows.reduce((sum, row) => sum + Math.abs(row.exposure), 0)
  return {
    basis: 'signed market value times supplied leverage (default 1), grouped by underlyingId or instrument id',
    byUnderlying: Object.fromEntries(buckets), grossLeverage: finite(gross / total, 'grossLeverage'),
  }
}

function currencyTotals(rows: ValuedPosition[]) {
  const totals = new Map<string, { marketValue: number; costBasis: number; unrealizedPnl: number }>()
  for (const { currency, original } of rows) {
    const previous = totals.get(currency) ?? { marketValue: 0, costBasis: 0, unrealizedPnl: 0 }
    totals.set(currency, {
      marketValue: previous.marketValue + original.marketValue,
      costBasis: previous.costBasis + original.costBasis,
      unrealizedPnl: previous.unrealizedPnl + original.unrealizedPnl,
    })
  }
  return Object.fromEntries(totals)
}

/** A NAV snapshot with optional base cash. A time series is required to measure drawdown. */
export function calculatePortfolio(input: PortfolioInput) {
  timestamp(input.asOf, 'portfolio.asOf')
  if (!input.baseCurrency) throw new GraphError('INVALID_UNITS', 'baseCurrency is required')
  const cash = input.cash === undefined ? 0 : finite(input.cash, 'cash')
  if (!Array.isArray(input.positions) || (input.positions.length === 0 && cash <= 0)) {
    throw new GraphError('EMPTY_PORTFOLIO', 'portfolio requires a position or positive cash')
  }
  if (input.maxAgeDays !== undefined) finite(input.maxAgeDays, 'maxAgeDays', 0)
  const warnings: Notice[] = []
  if (input.cash === undefined) warnings.push({ code: 'cash', message: 'base cash not supplied, weights exclude cash' })
  const ids = new Set<string>()
  const rows = input.positions.map(position => {
    if (ids.has(position.id)) throw new GraphError('DUPLICATE_POSITION', `position "${position.id}" occurs more than once`)
    ids.add(position.id)
    return valuePosition(input, position, warnings)
  })
  const total = finite(rows.reduce((sum, row) => sum + row.base.marketValue, cash), 'NAV')
  if (total <= 0) throw new GraphError('NON_POSITIVE_PORTFOLIO', 'base net asset value must be positive to compute weights')
  const positions = rows.map(row => ({ ...row, weight: finite(row.base.marketValue / total, 'weight') }))
  const concentration = concentrationOf(input, rows, total, warnings)
  const notices = new Map(warnings.map(notice => [notice.message, notice]))
  return {
    asOf: input.asOf, baseCurrency: input.baseCurrency, positions, cash, cashIncluded: input.cash !== undefined, cashWeight: finite(cash / total, 'cashWeight'),
    originalCurrencyTotals: currencyTotals(rows),
    totals: {
      marketValue: total,
      costBasis: finite(rows.reduce((sum, row) => sum + row.base.costBasis, cash), 'total cost'),
      unrealizedPnl: finite(rows.reduce((sum, row) => sum + row.base.unrealizedPnl, 0), 'total P&L'),
    },
    concentration,
    exposure: exposures(rows, total),
    allocation: portfolioAllocation(input, positions, total),
    correlation: portfolioCorrelation(input),
    freshness: { maxAgeDays: input.maxAgeDays ?? defaultWarningDays, policy: input.maxAgeDays === undefined ? 'warn' : 'reject' },
    drawdown: null,
    drawdownReason: 'a single snapshot does not provide a NAV history',
    warnings: [...notices.keys()], notices: [...notices.values()],
  }
}
