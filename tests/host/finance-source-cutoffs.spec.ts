import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import { effectiveAvailableAt, isYahooHistoryNode } from '../../src/finance/metadata.ts'
import { FinanceService } from '../../src/finance/service.ts'
import { FinanceDataPlane } from '../../src/finance/sources.ts'
import type { FinanceDataDependencies } from '../../src/finance/sources.ts'
import type { GraphNode } from '../../src/graph.ts'
import { ResearchGraphService, resolveConfig } from '../../src/service.ts'
import { makeTempDir } from './fixtures.ts'

const now = '2026-02-10T16:02:30.000Z'
const cutoff = '2026-01-10T00:00:00.000Z'
const config = { secContact: 'research@example.com', openbbBaseUrl: 'http://localhost:8000' }
function transport(payload: unknown): FinanceDataDependencies {
  return {
    now: () => now,
    lookup: async hostname => [{ address: hostname === 'localhost' ? '127.0.0.1' : '93.184.216.34', family: 4 }],
    fetch: async () => Response.json(payload),
  }
}
function raw(metadata: GraphNode['metadata']): GraphNode {
  return { id: 'raw:cutoff', kind: 'raw', title: 'source', content: '', createdAt: 1, updatedAt: 1, metadata }
}
const units = { USD: [
  { filed: '2026-01-02', val: 42, accn: 'first' },
  { filed: '2026-02-03', val: 99, accn: 'future-amendment' },
  { filed: '2026-01-35', val: 999 },
  { val: 1000 },
] }
const company = { entityName: 'future-name', facts: { 'us-gaap': {
  Revenues: { units, description: 'future-description' },
  Later: { units: { USD: [{ filed: '2026-02-03', val: 123 }] } },
} } }

describe('provider point-in-time cutoffs (#7)', () => {
  it('gates new and legacy OpenBB observations on fetch time, including revisions', async () => {
    const plane = new FinanceDataPlane(config, transport({ results: [{ date: '2025-01-01', close: 12 }] }))
    const { items } = await plane.fetch({ source: 'openbb', route: '/api/v1/equity/price/historical', asOf: cutoff })
    expect(items[0]?.availableAt).toBe(now)
    const node = raw({ provider: 'openbb', availableAt: cutoff, fetchedAt: now })
    expect(effectiveAvailableAt(node)?.value).toBe(now)
  })

  it('recognizes the actual Yahoo marker and flags unfinished bars while removing invalid and duplicate observations', async () => {
    const t = Date.parse('2026-02-10T16:00:00Z') / 1000
    const plane = new FinanceDataPlane(config, transport({ chart: { result: [{
      timestamp: [t - 120, t - 60, t, t + 60, t + 60, t + 120, t + 180],
      indicators: { quote: [{
        open: [2, 2, 2, 2, 2, 2, 2], high: [3, 3, 3, 3, 3, 3, 3], low: [1, 1, 1, 1, 1, 1, 1],
        close: [null, 4, 2, 3, 2, 2, 2],
      }] },
    }] } }))
    const { items } = await plane.fetch({ source: 'yahoo', kind: 'history', symbol: 'TEST', interval: '1m' })
    const item = items[0]!
    expect(isYahooHistoryNode(raw(item))).toBe(true)
    expect(item.data).toMatchObject({ bars: [
      { timestamp: '2026-02-10T16:00:00.000Z', close: 2 },
      { timestamp: '2026-02-10T16:02:00.000Z', incomplete: true },
    ] })
    expect(item.provenance).toMatchObject({ excludedBars: { missingClose: 1, invalidOhlc: 1, duplicate: 2, future: 1 } })
  })

  it.each([
    { kind: 'companyfacts', payload: company },
    { kind: 'xbrl', payload: { units, entityName: 'future-name' }, fact: 'Revenues' },
  ])('slices $kind before serializing or hashing, even when the response contains amendments', async ({ payload, ...request }) => {
    const plane = new FinanceDataPlane(config, transport(payload))
    const { items } = await plane.fetch({ source: 'sec', ...request, cik: '1234', asOf: cutoff })
    expect(items).toHaveLength(1)
    expect(items[0]?.content).toContain('"val":42')
    expect(JSON.stringify(items)).not.toMatch(/future-|Later|"val":99|"val":1000/)
    expect(JSON.parse(items[0]!.content)).toEqual(items[0]?.data)
    await expect(plane.fetch({ source: 'sec', ...request, cik: '1234', asOf: '2026-01-02T15:00:00Z' }))
      .rejects.toMatchObject({ code: 'UNAVAILABLE' })
  })

  it('keeps current ticker mapping out of historical CIK resolution', async () => {
    const plane = new FinanceDataPlane(config, transport({ '0': { ticker: 'TEST', cik_str: 1234 } }))
    const { items } = await plane.fetch({ source: 'sec', kind: 'ticker', symbol: 'TEST' })
    expect(items[0]).toMatchObject({ availableAt: now, provenance: { tickerMapping: 'current-only' } })
    await expect(plane.fetch({ source: 'sec', kind: 'companyfacts', symbol: 'TEST', asOf: cutoff }))
      .rejects.toMatchObject({ code: 'HISTORICAL_CIK_REQUIRED' })
  })

  it('retrieves earlier filings from a current import without leaking later facts into briefing or search', async () => {
    const temp = await makeTempDir('finance-sec-cutoff')
    try {
      const ctx = new Context()
      const graph = new ResearchGraphService(ctx, resolveConfig({ dataDir: join(temp.dir, 'data'), autoIndexSkills: false }, join(temp.dir, 'skills')))
      const finance = new FinanceService(ctx, graph, config, transport(company))
      const batch = await finance.fetchSources({ source: 'sec', kind: 'companyfacts', cik: '1234', dryRun: false })
      expect(batch.counts.accepted).toBe(2)
      const briefing = await finance.prepareBriefing({ asOf: cutoff, kinds: ['raw'] })
      expect(briefing.content).toContain('"val":42')
      expect(JSON.stringify(briefing)).not.toMatch(/future-|Later|"val":99/)
      expect((await finance.search('future-amendment', { asOf: cutoff })).hits).toHaveLength(0)
      expect((await finance.search('future-amendment', { asOf: now })).hits).toHaveLength(1)
    } finally {
      await temp.cleanup()
    }
  })
})
