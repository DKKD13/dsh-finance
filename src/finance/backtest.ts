import { z } from 'zod'
import { GraphError } from '../graph.ts'
import { hashJson, timestamp } from './metadata.ts'

const instant = z.iso.datetime({ offset: true })
const barSchema = z.strictObject({
  at: instant, availableAt: instant, close: z.number().nonnegative(),
  splitRatio: z.number().positive(), dividend: z.number().nonnegative(), delisted: z.boolean(),
})
const costBps = z.number().nonnegative().lt(10_000)
const schema = z.strictObject({
  instrumentId: z.string().trim().min(1).max(256),
  currency: z.string().regex(/^[A-Z]{3}$/u),
  asOf: instant, initialCash: z.number().positive(), feeBps: costBps, slippageBps: costBps,
  priceBasis: z.literal('raw-with-events'),
  strategy: z.enum(['buy-and-hold', 'momentum']),
  bars: z.array(barSchema).min(2).max(5000),
})

export type BacktestInput = z.infer<typeof schema>
type Balance = { cash: number; shares: number }

function invalid(message: string): never {
  throw new GraphError('INVALID_BACKTEST', message)
}

function checked(value: number): number {
  if (!Number.isFinite(value)) invalid('backtest calculation exceeded numeric limits')
  return value
}

// Reject rather than silently bridging gaps or replacing an unavailable bar with a later revision.
function validateTimeline({ bars, asOf, strategy }: BacktestInput) {
  if (strategy === 'momentum' && bars.length < 3) invalid('momentum requires at least three bars')
  const cutoff = timestamp(asOf, 'asOf')
  let lastAvailable = -Infinity
  for (const [i, bar] of bars.entries()) {
    const closeTime = timestamp(bar.at, 'at')
    const available = timestamp(bar.availableAt, 'availableAt')
    if (closeTime <= lastAvailable) invalid(`bars[${i}] must close strictly after the prior bar became available`)
    if (available < closeTime || available > cutoff) invalid(`bars[${i}] must be available from its close through asOf`)
    if (bar.delisted && i !== bars.length - 1) invalid('delisting must be the final observation')
    if (!bar.delisted && bar.close <= 0) invalid('only a delisting may have zero recovery')
    lastAvailable = available
  }
}

function order(input: BacktestInput, i: number, balance: Balance) {
  const signal = input.bars[i - 1]
  if (!signal) return undefined
  const preceding = input.bars[i - 2]
  const wantLong = input.strategy === 'buy-and-hold' || (preceding !== undefined
    && checked(signal.close * signal.splitRatio + signal.dividend) > preceding.close)
  if (wantLong === (balance.shares > 0) || (wantLong && balance.cash <= 0)) return undefined
  const bar = input.bars[i]!
  const feeRate = input.feeBps / 10_000
  const executionPrice = checked(bar.close * (1 + (wantLong ? 1 : -1) * input.slippageBps / 10_000))
  const shares = wantLong ? checked(balance.cash / (1 + feeRate) / executionPrice) : balance.shares
  const principal = checked(shares * executionPrice)
  if (principal <= 0) invalid('trade value underflow')
  return {
    signalAt: signal.availableAt, at: bar.at, side: wantLong ? 'buy' : 'sell',
    shares, executionPrice, principal, fee: principal * feeRate,
    slippage: checked(Math.abs(executionPrice - bar.close) * shares),
  }
}

function advance(input: BacktestInput, i: number, previous: Balance) {
  const bar = input.bars[i]!
  // Dividends are cash per pre-event share, and close is per post-split share.
  const dividendCash = checked(previous.shares * bar.dividend)
  const cash = checked(previous.cash + dividendCash)
  const shares = checked(previous.shares * bar.splitRatio)
  if (previous.shares > 0 && shares === 0) invalid('split quantity underflow')
  const recovery = bar.delisted ? checked(shares * bar.close) : 0
  const trade = bar.delisted ? undefined : order(input, i, { cash, shares })
  const balance = bar.delisted ? { cash: checked(cash + recovery), shares: 0 }
    : trade === undefined ? { cash, shares }
      : trade.side === 'buy' ? { cash: 0, shares: trade.shares }
        : { cash: checked(cash + (trade.principal - trade.fee)), shares: 0 }
  const nav = checked(balance.cash + balance.shares * bar.close)
  return { trade, point: { ...balance, at: bar.at, availableAt: bar.availableAt, nav, dividendCash, recovery } }
}

/** Deterministic simulation on a caller-supplied, single-instrument sequence. Never writes to the fund ledger. */
export function calculateBacktest(value: unknown) {
  const parsed = schema.safeParse(value)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!
    invalid(`${issue.path.join('.') || 'input'}: ${issue.message}`)
  }
  const input = parsed.data
  validateTimeline(input)
  const { bars, ...parameters } = input
  const trades: NonNullable<ReturnType<typeof order>>[] = []
  const curve: ReturnType<typeof advance>['point'][] = []
  let peak = input.initialCash
  let maxDrawdown = 0
  for (const i of bars.keys()) {
    const prior = curve.at(-1) ?? { cash: input.initialCash, shares: 0 }
    const { trade, point } = advance(input, i, prior)
    if (trade) trades.push(trade)
    curve.push(point)
    peak = Math.max(peak, point.nav)
    maxDrawdown = Math.max(maxDrawdown, 1 - point.nav / peak)
  }
  const finalNav = curve.at(-1)!.nav
  return {
    ...parameters, inputHash: hashJson(input), finalNav, netReturn: checked(finalNav / input.initialCash - 1),
    maxDrawdown, totalFees: checked(trades.reduce((sum, trade) => sum + trade.fee, 0)),
    totalSlippage: checked(trades.reduce((sum, trade) => sum + trade.slippage, 0)),
    delisted: bars.at(-1)!.delisted, trades, curve,
    assumptions: [
      'Single supplied instrument, fractional long-only, next-close execution. Open positions are marked, not liquidated.',
      'Dividends are cash per old share. A final delisted close is cash recovery per new share, without execution costs.',
      'Coverage, original availability and corporate events are caller-supplied. No universe, tax or liquidity model.',
    ],
  }
}
