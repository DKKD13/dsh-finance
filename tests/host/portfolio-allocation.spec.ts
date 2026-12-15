import { describe, expect, it } from 'vitest'
import { portfolioAllocation } from '../../src/finance/portfolio-allocation.ts'
import type { InstrumentInput, PortfolioInput } from '../../src/finance/types.ts'

const asOf = '2026-01-30T21:00:00Z'
const metadata = { provider: 'fixture', asOf, availableAt: asOf, fetchedAt: asOf }
const a = { id: 'instrument:a', title: 'A', currency: 'USD', metadata, sector: 'Tech', themes: ['AI', 'Cloud', ' AI '] }
const b = { id: 'instrument:b', title: 'B', currency: 'USD', metadata, sector: 'Tech', themes: ['Cloud'] }
const c = { id: 'instrument:c', title: 'C', currency: 'USD', metadata }

function lot(id: string, instrument: InstrumentInput, quantity: number, leverage = 1) {
  return { id: 'position:' + id, instrument, price: 10, costBasisPerUnit: 8, metadata, quantity, leverage }
}

const input: PortfolioInput = {
  portfolio: { id: 'portfolio:test', title: 'Test', metadata },
  baseCurrency: 'USD', asOf, metadata, cash: 50, fx: [],
  positions: [lot('1', a, 1), lot('2', a, 2), lot('3', b, -1, 2), lot('4', c, 3)],
}

function allocate(snapshot: PortfolioInput) {
  const rows = snapshot.positions.map(position => {
    const marketValue = position.price * position.quantity
    return { instrumentId: position.instrument.id, base: { marketValue }, exposure: marketValue * (position.leverage ?? 1) }
  })
  return portfolioAllocation(snapshot, rows, rows.reduce((nav, row) => nav + row.base.marketValue, snapshot.cash ?? 0))
}

describe('portfolio allocation (#10)', () => {
  it('computes per-instrument deviations using NAV, including missing holdings and explicit zero targets', () => {
    const targetWeights = { [a.id]: 0.25, [b.id]: 0, 'instrument:new': 0.2 }
    const allocation = allocate({ ...input, targetWeights })
    expect(allocation.instruments).toHaveLength(4)
    const byId = new Map(allocation.instruments.map(row => [row.instrumentId, row]))
    expect(byId.get(a.id)).toMatchObject({ marketValue: 30, currentWeight: 0.3, targetWeight: 0.25, rebalanceAmount: -5 })
    expect(byId.get(a.id)?.deviation).toBeCloseTo(0.05)
    expect(byId.get(b.id)).toMatchObject({ targetWeight: 0, currentWeight: -0.1, deviation: -0.1, rebalanceAmount: 10 })
    expect(byId.get(c.id)).toMatchObject({ targetWeight: null, deviation: null, rebalanceAmount: null })
    expect(byId.get('instrument:new')).toMatchObject({ currentWeight: 0, targetWeight: 0.2, deviation: -0.2, rebalanceAmount: 20 })
  })

  it('groups signed value and leveraged risk, counts each theme once per lot and retains unclassified holdings', () => {
    const allocation = allocate(input)
    const tech = { marketValue: 20, weight: 0.2, netExposure: 10, grossExposure: 50 }
    const missing = { name: null, marketValue: 30, weight: 0.3, netExposure: 30, grossExposure: 30 }
    expect(allocation.sectors).toEqual(expect.arrayContaining([{ name: 'Tech', ...tech }, missing]))
    expect(allocation.themes).toHaveLength(3)
    expect(allocation.themes).toEqual(expect.arrayContaining([
      { name: 'AI', marketValue: 30, weight: 0.3, netExposure: 30, grossExposure: 30 },
      { name: 'Cloud', ...tech }, missing,
    ]))
    expect(allocation.instruments.every(item => item.targetWeight === null)).toBe(true)
    expect(allocation.optimization).toEqual({ status: 'not_run', methods: ['Black-Litterman', 'Kelly', 'risk parity'] })
  })

  it('treats target-only instruments as unheld in an all-cash portfolio', () => {
    const allocation = allocate({ ...input, positions: [], targetWeights: { [a.id]: 0.5 } })
    expect(allocation.instruments[0]).toMatchObject({ marketValue: 0, rebalanceAmount: 25 })
    expect(allocation.sectors).toEqual([])
  })

  it.each([null, [], { a: -0.5 }, { a: 1.01 }, { a: Infinity }, { a: '0.4' }, { a: 0.8, b: 0.3 }, { ' ': 0.1 }, { a: 0.5, ' a': 0.2 }])(
    'rejects malformed or ambiguous targets %#', targetWeights => {
      expect(() => allocate({ ...input, targetWeights } as PortfolioInput)).toThrow(/target/i)
    },
  )

  it('rejects invalid classifications or inconsistent lots before grouping', () => {
    for (const change of [{ sector: 'Banks' }, { themes: 'Cloud' }, { themes: [''] }, { sector: 42 }]) {
      const other = { ...a, ...change } as InstrumentInput
      expect(() => allocate({ ...input, positions: [lot('1', a, 1), lot('2', other, 2)] })).toThrow()
    }
  })
})
