import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { expect, it, onTestFinished } from 'vitest'
import { FinanceService } from '../../src/finance/service.ts'
import { ResearchGraphService, resolveConfig } from '../../src/service.ts'
import { makeTempDir } from './fixtures.ts'

const recorded = '2026-01-02T00:00:00.000Z'
const due = '2026-01-04T00:00:00.000Z'
const settled = '2026-01-06T00:00:00.000Z'
const id = 'prediction:forecast'
const metadata = { provider: 'fixture', asOf: recorded, availableAt: recorded, fetchedAt: recorded, runId: 'original' }

async function setup() {
  const temp = await makeTempDir('prediction-cutoff')
  const ctx = new Context()
  const graph = new ResearchGraphService(ctx, resolveConfig({ dataDir: join(temp.dir, 'data'), autoIndexSkills: false }, join(temp.dir, 'skills')))
  const finance = new FinanceService(ctx, graph)
  await finance.recordPrediction({ id, title: 'Forecast', resolutionDate: due, prediction: { probability: 0.6 }, metadata })
  return { finance, graph, cleanup: temp.cleanup }
}

it('shows a recorded prediction before maturity without making it due or scoring it', async () => {
  const { finance, cleanup } = await setup()
  onTestFinished(cleanup)
  expect((await finance.recall('2026-01-01')).count).toBe(0)
  expect((await finance.recall(recorded)).memories[0]?.metadata.status).toBe('pending')
  expect((await finance.search('Forecast', { asOf: recorded })).hits).toHaveLength(1)
  expect((await finance.prepareBriefing({ asOf: recorded })).cards[0]).toMatchObject({ id, runId: 'original' })
  expect((await finance.due(recorded)).count).toBe(0)
  expect(await finance.evaluate({ asOf: recorded })).toMatchObject({ due: 0, pendingDue: 0 })
  expect((await finance.due(due)).count).toBe(1)
})

it.each(['resolved', 'error'] as const)('replays a delayed %s without leaking outcome terms, rank or lineage', async (status) => {
  const { finance, graph, cleanup } = await setup()
  onTestFinished(cleanup)
  const prior = await finance.search('Forecast withheld', { asOf: due })
  const priorBriefing = await finance.prepareBriefing({ asOf: due })
  await finance.resolvePrediction({
    id, status, resolvedAt: settled, outcome: { actual: true, reason: 'withheld' }, warnings: ['withheld'],
    metadata: { ...metadata, runId: 'withheld' },
  })
  const saved = await graph.snapshot()
  expect((await finance.search('withheld', { asOf: due })).hits).toEqual([])
  expect((await finance.search('Forecast withheld', { asOf: due })).hits.map(hit => [hit.score, hit.matches, hit.node.metadata]))
    .toEqual(prior.hits.map(hit => [hit.score, hit.matches, hit.node.metadata]))
  expect((await finance.recall(due, 'withheld')).count).toBe(0)
  expect((await finance.recall(recorded)).memories[0]?.metadata.status).toBe('pending')
  expect((await finance.prepareBriefing({ asOf: due })).cards).toEqual(priorBriefing.cards)
  expect((await finance.due(due)).count).toBe(1)
  expect(await finance.evaluate({ asOf: due })).toMatchObject({ due: 1, pendingDue: 1, resolved: 0 })
  expect((await finance.due(settled)).count).toBe(0)
  expect((await finance.recall(settled, 'withheld')).memories[0]?.metadata.status).toBe(status)
  expect(await graph.snapshot()).toEqual(saved)
})
