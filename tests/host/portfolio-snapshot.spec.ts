import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import { calculatePortfolio } from '../../src/finance/portfolio.ts'
import { FinanceService } from '../../src/finance/service.ts'
import type { PortfolioInput, PortfolioPositionInput } from '../../src/finance/types.ts'
import { ResearchGraphService, resolveConfig } from '../../src/service.ts'
import { makeTempDir } from './fixtures.ts'

const at = '2026-01-31T00:00:00Z'
const old = '2026-01-01T00:00:00Z'
const metadata = { provider: 'fixture', asOf: at, availableAt: at, fetchedAt: at }
const fx = { from: 'USD', to: 'EUR', provider: 'fixture', rate: 0.8, asOf: at, availableAt: at }

function lot(id: string, instrument = 'a', currency = 'USD'): PortfolioPositionInput {
  return {
    id: 'position:' + id, metadata, price: 20, costBasisPerUnit: 16, quantity: 1,
    instrument: { id: 'instrument:' + instrument, title: instrument, currency, metadata },
  }
}

function snapshot(overrides: Partial<PortfolioInput> = {}): PortfolioInput {
  return {
    portfolio: { id: 'portfolio:test', title: 'Test', metadata },
    asOf: at, baseCurrency: 'USD', metadata, cash: 60, fx: [], positions: [lot('1'), lot('2')],
    ...overrides,
  }
}

describe('portfolio snapshot conventions (#5)', () => {
  it('groups lots by instrument before comparing thresholds, and includes base cash in NAV', () => {
    const result = calculatePortfolio(snapshot())
    expect(result.positions.map(row => row.weight)).toEqual([0.2, 0.2])
    expect(result.totals).toEqual({ marketValue: 100, costBasis: 92, unrealizedPnl: 8 })
    expect(result.concentration.top1Weight).toBe(0.4)
    expect(result.concentration.hhi).toBeCloseTo(0.16)
    expect(result.warnings.join(' ')).toContain('25%')
    const custom = calculatePortfolio(snapshot({ concentrationLimits: { top1Weight: 0.5, hhi: 0.1 } }))
    expect(custom.warnings.join(' ')).not.toContain('25%')
    expect(custom.warnings.join(' ')).toContain('HHI')
  })

  it('does not flag exact limits or count idle cash as additional holdings', () => {
    const result = calculatePortfolio(snapshot({
      positions: [lot('1'), lot('2'), lot('3', 'b')], cash: 40,
      concentrationLimits: { top1Weight: 0.4, hhi: 0.2 },
    }))
    expect(result.warnings).toEqual([])
    expect(result.concentration.effectivePositions).toBeCloseTo(1.8)
    expect(result.concentration.hhi).toBeCloseTo(0.2)
  })

  it('persists two lots as two linked positions and one instrument, but rejects conflicting instruments', async () => {
    const temp = await makeTempDir('lots')
    try {
      const ctx = new Context()
      const config = resolveConfig({ dataDir: join(temp.dir, 'data'), autoIndexSkills: false }, join(temp.dir, 'skills'))
      const graph = new ResearchGraphService(ctx, config)
      const finance = new FinanceService(ctx, graph)
      await finance.portfolio(snapshot())
      const saved = await graph.snapshot()
      expect(saved.nodes.filter(node => node.kind === 'instrument')).toHaveLength(1)
      expect(saved.nodes.filter(node => node.kind === 'position')).toHaveLength(2)
      expect(saved.edges.filter(edge => edge.kind === 'exposure_to')).toHaveLength(2)
      await expect(finance.portfolio(snapshot({ positions: [lot('1'), lot('2', 'a', 'EUR')], fx: [fx] }))).rejects.toThrow()
      expect(await graph.currentRevision()).toBe(1)
    } finally {
      await temp.cleanup()
    }
  })

  it('selects an available inverse quote, and uses historical FX for cost only', () => {
    const costFx = { ...fx, rate: 1, asOf: old, availableAt: old }
    const positions = [{ ...lot('1', 'a', 'EUR'), costFx }]
    const result = calculatePortfolio(snapshot({ positions, maxAgeDays: 0, fx: [fx] }))
    expect(result.positions[0]?.fx.rate).toBe(1.25)
    expect(result.positions[0]?.base).toMatchObject({ marketValue: 25, costBasis: 16, unrealizedPnl: 9 })
    const fallback = calculatePortfolio(snapshot({ positions: [lot('1', 'a', 'EUR')], fx: [fx] }))
    expect(fallback.positions[0]?.base.unrealizedPnl).toBe(5)
    expect(fallback.warnings.join(' ')).toMatch(/cost.*FX/i)
    for (const invalid of [{ ...costFx, availableAt: '2026-02-01' }, { ...costFx, from: 'GBP' }, { ...costFx, rate: 0 }]) {
      expect(() => calculatePortfolio(snapshot({ positions: [{ ...positions[0]!, costFx: invalid }], fx: [fx] }))).toThrow()
    }
  })

  it('warns on stale prices by default and rejects prices and FX beyond explicit age limits', () => {
    const positions = [{ ...lot('1'), metadata: { ...metadata, asOf: old } }]
    expect(calculatePortfolio(snapshot({ positions })).warnings.join(' ')).toMatch(/stale/i)
    expect(() => calculatePortfolio(snapshot({ positions, maxAgeDays: 29 }))).toThrow(/stale/i)
    expect(() => calculatePortfolio(snapshot({ positions, maxAgeDays: 30 }))).not.toThrow()
    expect(() => calculatePortfolio(snapshot({
      positions: [lot('1', 'a', 'EUR')], fx: [{ ...fx, asOf: old }], maxAgeDays: 7,
    }))).toThrow(/stale/i)
  })

  it('separates signed market weights from leveraged underlying exposure and records drawdown as unknown', () => {
    const result = calculatePortfolio(snapshot({
      cash: 100, positions: [lot('1'), { ...lot('2', 'b'), quantity: -1, leverage: 3, underlyingId: 'instrument:a' }],
    }))
    expect(result.positions.map(row => row.weight)).toEqual([0.2, -0.2])
    expect(result.exposure.byUnderlying['instrument:a']).toMatchObject({ net: -40, gross: 80 })
    expect(result.exposure.grossLeverage).toBe(0.8)
    expect(result.drawdown).toBeNull()
  })

  it('supports fully liquid portfolios and guards invalid policy values and nonpositive NAV', () => {
    const liquid = calculatePortfolio(snapshot({ positions: [] }))
    expect(liquid.concentration).toMatchObject({ top1Weight: 0, hhi: 0, effectivePositions: null })
    expect(liquid.totals.marketValue).toBe(60)
    for (const overrides of [
      { cash: NaN }, { cash: -40 }, { maxAgeDays: -1 }, { concentrationLimits: { hhi: -1 } },
      { positions: [{ ...lot('1'), leverage: Infinity }] },
    ]) expect(() => calculatePortfolio(snapshot(overrides))).toThrow()
  })
})
