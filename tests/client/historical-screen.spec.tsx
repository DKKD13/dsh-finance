import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { en } from '../../client/locales.ts'
import { ResearchStore } from '../../client/research-store.ts'
import { historicalScreen } from '../../client/historical-screen.ts'
import { HypothesesPanel } from '../../client/ui/HypothesesPanel.tsx'
import { ScreenerPanel } from '../../client/ui/FinanceScreening.tsx'
import { executeGraphRequest } from '../../src/protocol.ts'
import { ResearchGraphService, resolveConfig } from '../../src/service.ts'
import { makeTempDir } from '../host/fixtures.ts'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({ MarkdownText: () => null }))

const early = { asOf: '2023-04-01', availableAt: '2023-05-03', pe: 12, sector: 'Energy' }
const vintage = {
  id: 'old', symbol: 'EX', name: 'Old issuer', listedAt: '2020-01-01', delistedAt: '2024-01-01',
  observations: [{ ...early, availableAt: '2023-06-01', pe: 30 }, early],
}
const reused = { id: 'new', symbol: 'EX', name: 'Another issuer', listedAt: '2024-02-01', observations: [] }
const rows = JSON.stringify([vintage, reused])

describe('historical screener and review dates (#13)', () => {
  it('includes later delisted members, separates reused symbols and excludes unpublished revisions', () => {
    expect(historicalScreen(rows, '2019-12-31')).toEqual([])
    expect(historicalScreen(rows, '2020-01-01')).toMatchObject([{ id: 'old', pe: null, sector: '' }])
    expect(historicalScreen(rows, '2023-05-03')).toMatchObject([{ id: 'old', pe: 12, sector: 'Energy' }])
    expect(historicalScreen(rows, '2023-06-01')).toMatchObject([{ id: 'old', pe: 30 }])
    expect(historicalScreen(rows, '2024-01-01')).toEqual([])
    expect(historicalScreen(rows, '2024-02-01')).toMatchObject([{ id: 'new', pe: null }])
  })

  it('rejects missing time evidence, ambiguous observations and invalid listings without falling back to current assets', () => {
    for (const record of [
      { ...vintage, observations: [{ pe: 1 }] },
      { ...vintage, observations: [early, early] },
      { ...vintage, observations: [{ ...early, pe: 'unknown' }] },
      { ...vintage, listedAt: '2023-02-29' },
      { ...vintage, delistedAt: '2019-12-31' },
    ]) expect(() => historicalScreen(JSON.stringify([record]), '2023-05-05')).toThrow()
    expect(() => historicalScreen(JSON.stringify([vintage, vintage]), '2023-05-05')).toThrow()
    expect(() => historicalScreen(rows, '2023-02-30')).toThrow()
    expect(() => historicalScreen('not JSON', '2023-05-05')).toThrow()
  })

  it('offers a separate historical input and discloses sample limits', () => {
    const html = renderToStaticMarkup(<ScreenerPanel nodes={[]} demo={false} onOpenSymbol={vi.fn()} onResearch={vi.fn()}/>)
    expect(html).toContain('历史样本')
    expect(html).toContain('delistedAt')
    expect(html).toContain('全市场')
  })

  it('persists a valid review date, rejects calendar rollover and shows overdue open theses on reload', async () => {
    const temp = await makeTempDir('hypothesis-deadline')
    onTestFinished(temp.cleanup)
    const config = resolveConfig({ dataDir: join(temp.dir, 'data'), autoIndexSkills: false }, join(temp.dir, 'skills'))
    const graph = new ResearchGraphService(new Context(), config)
    await graph.createNode({ id: 'source:a', kind: 'source', title: 'Filing' })
    const research = new ResearchStore({ request: req => executeGraphRequest(graph, req) }, { run: vi.fn() }, vi.fn())
    const input = { kind: 'claim', status: 'open', thesis: 'Check margin', killCriteria: ['Below 10%'], evidenceId: 'source:a', direction: 'supports' } as const
    expect(await research.createHypothesis({ ...input, reviewDate: '2023-02-29' })).toBeNull()
    expect(await graph.currentRevision()).toBe(1)
    const id = await research.createHypothesis({ ...input, reviewDate: '2020-02-29' })
    const saved = await new ResearchGraphService(new Context(), config).snapshot()
    expect(saved.nodes.find(n => n.id === id)?.metadata.reviewDate).toBe('2020-02-29')
    research.beginHypothesis({ mode: 'create', evidenceId: 'source:a' })
    const html = renderToStaticMarkup(<HypothesesPanel research={research} t={key => en[key as keyof typeof en] ?? key}
      nodes={saved.nodes} edges={saved.edges} graphPhase="ready" graphError={null}
      onRefreshGraph={vi.fn()} onOpenGraph={vi.fn()} onOpenReport={vi.fn()} onOpenLibrary={vi.fn()}/>)
    expect(html).toContain('type="date"')
    expect(html).toContain('2020-02-29')
    expect(html).toContain('Overdue')
  })
})
