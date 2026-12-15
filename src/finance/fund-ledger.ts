import { GraphError } from '../graph.ts'
import type { JsonValue } from '../graph.ts'
import { canonicalJson } from './metadata.ts'
import type { FundPriceInput, FundSnapshotView, FundTradeInput, FundView } from './virtual-fund.ts'

// JSON numbers enter as their shortest round-trippable decimal strings.
// Keep exact decimal balances while checking every fill. A fixed tolerance
// would also forgive real, very small overdrafts and fractional short sales.
type Decimal = { readonly units: bigint; readonly exponent: number }

function decimal(value: number): Decimal {
  const [mantissa, exponent = '0'] = String(value).split('e')
  const [whole, fraction = ''] = mantissa!.split('.')
  return { units: BigInt(whole! + fraction), exponent: Number(exponent) - fraction.length }
}

function add(a: Decimal, b: Decimal): Decimal {
  const exponent = Math.min(a.exponent, b.exponent)
  const scale = (n: Decimal) => n.units * 10n ** BigInt(n.exponent - exponent)
  return { units: scale(a) + scale(b), exponent }
}

function multiply(a: Decimal, b: Decimal): Decimal {
  return { units: a.units * b.units, exponent: a.exponent + b.exponent }
}

function amount(n: Decimal, field: string): number {
  const value = Number(`${n.units}e${n.exponent}`)
  if (!Number.isFinite(value) || (value === 0 && n.units !== 0n)) {
    throw new GraphError('INVALID_FUND_INPUT', `${field} exceeds the supported numeric range`)
  }
  return value
}

function markFor(prices: ReadonlyMap<string, FundPriceInput>, symbol: string) {
  const mark = prices.get(symbol)
  if (!mark) throw new GraphError('MISSING_PRICE', `missing price for held or traded symbol ${symbol}`)
  return mark
}

function fill(trade: FundTradeInput, mark: FundPriceInput) {
  const { symbol, quantity, fee = 0, slippageBps = 0 } = trade
  const adjustment = multiply(decimal(Math.sign(quantity) * slippageBps), decimal(0.0001))
  const price = trade.executionPrice === undefined
    ? multiply(decimal(mark.price), add(decimal(1), adjustment))
    : decimal(trade.executionPrice)
  const principal = multiply(decimal(quantity), price)
  const cost = add(principal, decimal(fee))
  const cashDelta = { units: -cost.units, exponent: cost.exponent }
  return {
    cashDelta, principal,
    record: {
      symbol, quantity, markPrice: mark.price, executionPrice: amount(price, 'executionPrice'), fee, slippageBps,
      priceBasis: trade.executionPrice !== undefined ? 'supplied' : slippageBps ? 'simulated' : 'mark',
      principal: amount(principal, 'trade principal'), cashChange: amount(cashDelta, 'trade cash change'),
    },
  }
}

export function executeFundLedger(
  fund: FundView,
  previous: FundSnapshotView | undefined,
  prices: ReadonlyMap<string, FundPriceInput>,
  orders: readonly FundTradeInput[],
) {
  const quantities = new Map(previous?.positions.map(p => [p.symbol, decimal(p.quantity)]))
  let balance = decimal(previous?.cash ?? fund.initialCash)
  let gross = decimal(0)
  let fees = decimal(0)
  const trades = orders.map(order => {
    const { symbol, quantity } = order
    const { record, cashDelta, principal } = fill(order, markFor(prices, symbol))
    const next = add(quantities.get(symbol) ?? decimal(0), decimal(quantity))
    if (next.units < 0n) throw new GraphError('INSUFFICIENT_POSITION', `trade would short ${symbol}: resulting quantity ${amount(next, 'quantity')}`)
    balance = add(balance, cashDelta)
    if (balance.units < 0n) throw new GraphError('INSUFFICIENT_CASH', `advance requires ${-amount(balance, 'cash')} more ${fund.currency}`)
    if (next.units === 0n) quantities.delete(symbol)
    else quantities.set(symbol, next)
    gross = add(gross, principal.units < 0n ? { ...principal, units: -principal.units } : principal)
    fees = add(fees, decimal(record.fee))
    return record
  })
  let equity = balance
  const positions = [...quantities.keys()].sort().map(symbol => {
    const quantity = amount(quantities.get(symbol)!, 'quantity')
    const { price } = markFor(prices, symbol)
    // Persist the same quantity * price identity checked by the snapshot reader.
    const value = quantity * price
    if (!Number.isFinite(value) || value === 0) throw new GraphError('INVALID_FUND_INPUT', 'position value exceeds the supported numeric range')
    equity = add(equity, decimal(value))
    return { symbol, quantity, price, value }
  })
  return {
    nav: amount(equity, 'nav'), cash: amount(balance, 'cash'), positions, trades,
    turnover: amount(gross, 'turnover'), totalFees: amount(fees, 'totalFees'),
  }
}

// Preserve legacy retries that merely split a fee-free, mark-priced trade in
// the same direction. Never collapse opposing trades or supplied executions.
function retryTrades(value: JsonValue | undefined) {
  if (!Array.isArray(value)) return null
  const result: JsonValue[] = []
  for (const trade of value) {
    if (!trade || typeof trade !== 'object' || Array.isArray(trade)
      || typeof trade.quantity !== 'number' || typeof trade.symbol !== 'string') return null
    const last = result.at(-1)
    if (trade.priceBasis === 'mark' && trade.fee === 0 && last && typeof last === 'object' && !Array.isArray(last)
      && last.priceBasis === 'mark' && last.symbol === trade.symbol && last.fee === 0
      && typeof last.quantity === 'number' && Math.sign(last.quantity) === Math.sign(trade.quantity)) {
      result[result.length - 1] = { ...last, quantity: amount(add(decimal(last.quantity), decimal(trade.quantity)), 'quantity') }
    } else if (trade.priceBasis === 'mark' && trade.fee === 0) {
      result.push({ symbol: trade.symbol, quantity: trade.quantity, fee: 0, priceBasis: 'mark' })
    } else result.push(trade)
  }
  return canonicalJson(result)
}

export function sameFundExecution(left: FundSnapshotView, right: FundSnapshotView): boolean {
  const original = left.metadata
  const replay = right.metadata
  // Old snapshots stored only terminal balances. Do not pretend an explicit
  // fill, fee, slippage or age policy can be verified against those records.
  if (original.trades === undefined) {
    const policy = replay.executionPolicy
    return !!policy && typeof policy === 'object' && !Array.isArray(policy) && policy.maxPriceAgeMs === null
      && Array.isArray(replay.trades) && replay.trades.every(t => t && typeof t === 'object' && !Array.isArray(t)
        && t.priceBasis === 'mark' && t.fee === 0)
  }
  return retryTrades(original.trades) === retryTrades(replay.trades)
    && canonicalJson(original.executionPolicy ?? null) === canonicalJson(replay.executionPolicy ?? null)
    && canonicalJson(original.marks ?? null) === canonicalJson(replay.marks ?? null)
}
