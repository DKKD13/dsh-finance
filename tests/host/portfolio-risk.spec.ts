import { describe, expect, it } from 'vitest'
import { calculatePortfolio } from '../../src/finance/portfolio.ts'
import type { InstrumentInput, PortfolioInput, PortfolioPositionInput } from '../../src/finance/types.ts'

const asOf = '2026-01-04T00:00:00Z'
const metadata = { provider: 'fixture', asOf, availableAt: asOf, fetchedAt: asOf }
function lot(id: string, fields: Partial<InstrumentInput> = {}): PortfolioPositionInput {
  return {
    id: 'position:' + id, metadata, quantity: 2, price: 3, costBasisPerUnit: 2,
    instrument: { id, title: id, currency: 'USD', metadata, ...fields },
  }
}
function snapshot(overrides: Partial<PortfolioInput> = {}) {
  return calculatePortfolio({
    portfolio: { id: 'portfolio:test', title: 'Test', metadata }, baseCurrency: 'USD', metadata,
    asOf, fx: [], positions: [lot('a'), lot('b')], ...overrides,
  })
}
function series(...values: number[]) {
  return values.map((value, i) => {
    const time = `2026-01-0${i + 1}T00:00:00Z`
    return { asOf: time, availableAt: time, value }
  })
}

describe('contract units and pairwise return risk (#11)', () => {
  it('scales premium, cost, weight and exposure before FX and distinguishes premium from notional', () => {
    const option = lot('call', { assetType: 'option', contractMultiplier: 50, currency: 'EUR' })
    const result = snapshot({
      cash: 300, positions: [option], fx: [{ from: 'EUR', to: 'USD', rate: 1.5, provider: 'fixture', asOf, availableAt: asOf }],
    })
    expect(result.positions[0]).toMatchObject({
      assetType: 'option', contractMultiplier: 50, exposure: 450, weight: 0.6,
      original: { quantity: 2, price: 3, marketValue: 300, costBasis: 200, unrealizedPnl: 100 },
      base: { marketValue: 450, costBasis: 300, unrealizedPnl: 150 },
    })
    expect(result.positions[0]?.exposureBasis).toMatch(/premium/i)
    expect(result.exposure.byUnderlying.call).toEqual({ gross: 450, net: 450 })
    expect(result.totals).toEqual({ marketValue: 750, costBasis: 600, unrealizedPnl: 150 })
    expect(result.concentration.top1Weight).toBe(0.6)
  })

  it('rejects missing or invalid multipliers and refuses to guess option leverage', () => {
    for (const fields of [{ assetType: 'option' }, { assetType: 'contract' }, { assetType: 'stock', contractMultiplier: 50 },
      ...[0, -1, NaN, Infinity].map(contractMultiplier => ({ assetType: 'option' as const, contractMultiplier }))] as const) {
      expect(() => snapshot({ positions: [lot('x', fields)] })).toThrow(/multiplier/i)
    }
    expect(() => snapshot({ positions: [{ ...lot('call', { assetType: 'option', contractMultiplier: 10 }), leverage: 2 }] })).toThrow(/leverage/i)
    expect(snapshot().positions[0]?.contractMultiplier).toBe(1)
  })

  it('aligns instants rather than row numbers and excludes unavailable revisions and future returns', () => {
    const a = series(-0.2, 0, 0.2, 100, 500)
    const b = series(0.3, 0.1, -0.1, 100, 500).reverse()
    a[3] = { ...a[3]!, availableAt: a[4]!.asOf }
    a[0] = { ...a[0]!, asOf: '2026-01-01T08:00:00+08:00' }
    const { correlation } = snapshot({
      positions: [lot('a'), { ...lot('a'), id: 'another' }, lot('b'), lot('c')],
      returnSeries: { a, b, c: series(-0.1, 0, 0.1) },
    })
    expect(correlation.status).toBe('available')
    expect(correlation.pairs).toHaveLength(3)
    expect(correlation.pairs[0]).toMatchObject({ left: 'a', right: 'b', samples: 3 })
    expect(correlation.pairs[0]?.correlation).toBeCloseTo(-1)
    expect(correlation.pairs[1]?.correlation).toBeCloseTo(1)
  })

  it('reports missing inputs, no overlap, insufficient overlap and constant series without inventing zero', () => {
    expect(snapshot().correlation).toMatchObject({ status: 'unavailable', pairs: [] })
    for (const [b, samples] of [[series(1, 2, 3, 4).slice(3), 0], [series(1, 2), 2], [series(1, 1, 1), 3]] as const) {
      const { correlation } = snapshot({ returnSeries: { a: series(1, 2, 3), b } })
      expect(correlation.status).toBe('unavailable')
      expect(correlation.pairs[0]).toMatchObject({ samples, correlation: null, reason: expect.any(String) })
    }
    expect(snapshot({ positions: [lot('a'), lot('b'), lot('c')], returnSeries: {
      a: series(1, 2, 3), b: series(1, 2, 3),
    } }).correlation.status).toBe('partial')
  })

  it('fails closed on duplicate observations, nonfinite values and impossible publication times', () => {
    const a = series(1, 2, 3)
    for (const invalid of [[...a, a[0]!], series(Infinity), [{ ...a[1]!, availableAt: a[0]!.asOf }]]) {
      expect(() => snapshot({ returnSeries: { a: invalid, b: a } })).toThrow()
    }
  })
})
