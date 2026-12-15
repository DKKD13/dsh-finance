import { describe, expect, it } from 'vitest'
import { calculateBacktest, GraphError } from '../../src/index.ts'

function bar(day: number, close: number, splitRatio = 1, dividend = 0, delisted = false) {
  const at = `2026-01-${String(day).padStart(2, '0')}T21:00:00Z`
  return { at, availableAt: at, close, splitRatio, dividend, delisted }
}

const input = {
  instrumentId: 'instrument:fixture', currency: 'USD', asOf: bar(9, 1).at, initialCash: 1020.1,
  feeBps: 100, slippageBps: 100, strategy: 'buy-and-hold', priceBasis: 'raw-with-events',
  bars: [bar(5, 90), bar(6, 100), bar(7, 50, 2, 1), bar(8, 25, 1, 0, true)],
}

describe('point-in-time historical backtest (#12)', () => {
  it('executes on the next close, accounts for corporate actions and settles delisting without a fictitious sale', () => {
    const result = calculateBacktest(input)
    expect(result).toEqual(calculateBacktest(input))
    expect(result.curve[0]).toMatchObject({ shares: 0, nav: 1020.1 })
    expect(result.trades).toHaveLength(1)
    expect(result.trades[0]).toMatchObject({ signalAt: bar(5, 90).at, at: bar(6, 100).at, side: 'buy', executionPrice: 101 })
    expect(result.totalFees).toBeCloseTo(10.1)
    expect(result.totalSlippage).toBeCloseTo(10)
    expect(result.curve[2]?.shares).toBeCloseTo(20)
    expect(result.curve[2]?.nav).toBeCloseTo(1010)
    expect(result.curve[3]?.shares).toBe(0)
    expect(result.finalNav).toBeCloseTo(510)
    expect(result.netReturn).toBeCloseTo(510 / 1020.1 - 1)
    expect(result.maxDrawdown).toBeCloseTo(1 - 510 / 1020.1)
    const wiped = calculateBacktest({ ...input, bars: [bar(5, 90), bar(6, 100), bar(7, 0, 1, 0, true)] })
    expect(wiped.netReturn).toBe(-1)
  })

  it('trades one-period total-return momentum without using the execution close to make a decision', () => {
    const bars = [bar(5, 99), bar(6, 50, 2), bar(7, 40), bar(8, 42)]
    const result = calculateBacktest({ ...input, strategy: 'momentum', bars })
    expect(result.trades.map(t => [t.side, t.at])).toEqual([['buy', bars[2]!.at], ['sell', bars[3]!.at]])
    expect(result.finalNav).toBeCloseTo(1020.1 / (40 * 1.01 * 1.01) * 42 * 0.99 * 0.99)
    const alternate = calculateBacktest({ ...input, strategy: 'momentum', bars: [...bars.slice(0, 3), bar(8, 500)] })
    expect(alternate.curve.slice(0, 3)).toEqual(result.curve.slice(0, 3))
    expect(alternate.trades[1]?.side).toBe('sell')
  })

  it.each([
    { asOf: bar(7, 1).at },
    { bars: [{ ...bar(5, 100), availableAt: bar(6, 100).at }, bar(6, 100)] },
    { bars: [bar(5, 90), { ...bar(6, 100), availableAt: bar(5, 100).at }] },
    { bars: [bar(5, 100), bar(5, 101)] },
    { bars: [bar(5, 100), bar(6, 0)] },
    { bars: [bar(5, 100), bar(6, 0, 1, 0, true), bar(7, 100)] },
    { bars: [bar(5, 90), { ...bar(6, 100), incomplete: true }] },
    { bars: [bar(5, 90), { ...bar(6, 100), dividend: undefined }] },
    { bars: [bar(5, 90), bar(6, 1e-320)] },
    { priceBasis: 'adjustedClose' },
    { feeBps: -1 }, { slippageBps: 10_000 }, { feeBps: undefined }, { strategy: 'custom code' },
  ])('rejects late, conflicting or incomplete inputs (case %#)', overrides => {
    expect(() => calculateBacktest({ ...input, ...overrides })).toThrow(GraphError)
  })
})
