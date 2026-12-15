import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { VirtualFundManager } from '../../src/finance/virtual-fund.ts'
import { ResearchGraphService, resolveConfig } from '../../src/service.ts'
import { makeTempDir } from './fixtures.ts'

const asOf = '2026-01-01T00:00:00.000Z'
const fundId = 'portfolio:execution'
const price = { symbol: 'AAPL', availableAt: asOf, price: 100, sourceId: 'instrument:execution' }
const request = { fundId, asOf, prices: [price] }
const buy = { symbol: 'AAPL', quantity: 2 }
const sell = { symbol: 'AAPL', quantity: -2 }
const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.()
})

async function setup(observedAt = asOf, initialCash = 1000) {
  const temp = await makeTempDir('virtual-fund-execution')
  cleanups.push(temp.cleanup)
  const config = resolveConfig({ dataDir: join(temp.dir, 'data'), autoIndexSkills: false }, join(temp.dir, 'skills'))
  const graph = new ResearchGraphService(new Context(), config)
  const fund = new VirtualFundManager(graph)
  await fund.configure({ id: fundId, title: 'Paper fund', currency: 'USD', initialCash, startingAt: asOf })
  await graph.applyPlan({
    nodes: [{
      id: price.sourceId, title: 'AAPL', kind: 'instrument', content: 'AAPL',
      metadata: { asOf: observedAt, availableAt: asOf, data: { ...price, currency: 'USD' } },
    }],
    edges: [],
  })
  return { graph, fund }
}

describe('paper ledger execution and mark policy (#6)', () => {
  it('can spend the exact cash balance across decimal fills', async () => {
    const { fund } = await setup(asOf, 100)
    const trades = [90.2, 9.8].map(executionPrice => ({ ...buy, quantity: 1, executionPrice }))
    const { snapshot } = await fund.advance({ ...request, trades })
    expect(snapshot).toMatchObject({ cash: 0, positions: [{ quantity: 2 }] })
  })

  it('can liquidate decimal shares over multiple sales', async () => {
    const { fund } = await setup()
    const trades = [0.3, -0.1, -0.2].map(quantity => ({ ...buy, quantity }))
    const { snapshot } = await fund.advance({ ...request, trades })
    expect(snapshot).toMatchObject({ cash: 1000, positions: [] })
  })

  it('does not forgive genuine small overdrafts or short sales', async () => {
    const { fund } = await setup(asOf, 100)
    await expect(fund.advance({ ...request, trades: [{ ...buy, quantity: 1, fee: 1e-16 }] }))
      .rejects.toMatchObject({ code: 'INSUFFICIENT_CASH' })
    const trades = [0.3, -0.1, -0.20000000000000004].map(quantity => ({ ...buy, quantity }))
    await expect(fund.advance({ ...request, trades })).rejects.toMatchObject({ code: 'INSUFFICIENT_POSITION' })
    expect((await fund.state()).snapshots).toHaveLength(0)
  })

  it('uses the earlier observation time when a quote was published later', async () => {
    const { fund } = await setup('2025-12-30T00:00:00Z')
    await expect(fund.advance({ ...request, maxPriceAgeMs: 86_400_000, trades: [buy] }))
      .rejects.toMatchObject({ code: 'STALE_PRICE' })
  })

  it('persists each fill at its own price, marks the remainder at the source and replays exactly', async () => {
    const { fund, graph } = await setup()
    const trades = [{ ...buy, executionPrice: 101, fee: 1 }, { ...sell, quantity: -1, executionPrice: 105, fee: 2 }]
    const { snapshot } = await fund.advance({ ...request, trades })
    expect(snapshot).toMatchObject({ cash: 900, nav: 1000, positions: [{ quantity: 1, price: 100, value: 100 }] })
    expect(snapshot.metadata).toMatchObject({
      trades, totalFees: 3, turnover: 307,
      executionPolicy: { maxPriceAgeMs: null, shortSelling: false, corporateActions: false, currency: 'USD' },
      marks: [{ ...price, ageMs: 0 }],
    })
    expect((await graph.getNode(snapshot.id))?.metadata).toEqual(snapshot.metadata)
    expect((await fund.advance({ ...request, trades })).snapshot).toEqual(snapshot)
    await expect(fund.advance({ ...request, trades: [buy, { ...sell, quantity: -1 }] }))
      .rejects.toMatchObject({ code: 'DUPLICATE_SNAPSHOT_CONFLICT' })
  })

  it('charges adverse slippage both ways without losing turnover on a flat round trip', async () => {
    const { fund } = await setup()
    const { snapshot } = await fund.advance({ ...request, trades: [buy, sell].map(t => ({ ...t, slippageBps: 100, fee: 1 })) })
    expect(snapshot).toMatchObject({
      cash: 994, nav: 994, positions: [],
      metadata: { trades: [{ executionPrice: 101 }, { executionPrice: 99 }], turnover: 400, totalFees: 2 },
    })
  })

  it('rejects replacing a round trip with a no-trade retry even at identical NAV', async () => {
    const { fund } = await setup()
    await fund.advance({ ...request, trades: [buy, sell] })
    await expect(fund.advance({ ...request, trades: [] })).rejects.toMatchObject({ code: 'DUPLICATE_SNAPSHOT_CONFLICT' })
  })

  it('cannot use later fills to fund overdrafts or cover a short', async () => {
    const { fund } = await setup()
    await expect(fund.advance({ ...request, trades: [sell, buy] })).rejects.toMatchObject({ code: 'INSUFFICIENT_POSITION' })
    await expect(fund.advance({ ...request, trades: [{ ...buy, quantity: 10, fee: 1 }, sell] }))
      .rejects.toMatchObject({ code: 'INSUFFICIENT_CASH' })
    expect((await fund.state()).snapshots).toHaveLength(0)
  })

  it('uses a caller-selected inclusive age bound, including for passive marks', async () => {
    const { fund } = await setup()
    await fund.advance({ ...request, trades: [buy] })
    const next = { ...request, asOf: '2026-01-01T00:00:01.000Z', trades: [] }
    await expect(fund.advance({ ...next, maxPriceAgeMs: 999 })).rejects.toMatchObject({ code: 'STALE_PRICE' })
    expect((await fund.advance({ ...next, maxPriceAgeMs: 1000 })).snapshot.metadata).toMatchObject({
      marks: [{ ageMs: 1000 }], executionPolicy: { maxPriceAgeMs: 1000 },
    })
  })

  it('rejects invalid execution parameters without writing snapshots', async () => {
    const { fund } = await setup()
    for (const invalid of [
      { executionPrice: 0 }, { executionPrice: 101, slippageBps: 1 }, { slippageBps: -1 },
      { slippageBps: 10000 }, { fee: -1 }, { fee: NaN }, { executionPrice: Infinity },
    ]) {
      await expect(fund.advance({ ...request, trades: [{ ...buy, ...invalid }] })).rejects.toMatchObject({ code: 'INVALID_FUND_INPUT' })
    }
    await expect(fund.advance({ ...request, trades: [], maxPriceAgeMs: -1 })).rejects.toMatchObject({ code: 'INVALID_FUND_INPUT' })
    expect((await fund.state()).snapshots).toHaveLength(0)
  })
})
