import { describe, expect, it, vi } from 'vitest'
import { FinanceStore } from '../../client/finance-store.ts'
import { readMarketHistory } from '../../client/chart-data.ts'

const active = {
  id: 'recurring', title: 'AAPL coverage', status: 'active', kind: 'daily', scheduledAt: '2026-01-10T00:00:00Z',
  updatedAt: '2026-01-08T00:00:00Z', target: { kind: 'session', sessionId: 'session-a' },
}
const paused = { ...active, status: 'paused' }
const response = <T,>(value: T) => ({ ok: true as const, value })

function setup(before = active, after = paused) {
  const view = vi.fn().mockResolvedValueOnce(response(before)).mockResolvedValue(response(after))
  const edit = vi.fn().mockResolvedValue(response(paused))
  const store = new FinanceStore({ request: vi.fn() }, key => key, undefined, { view, edit, list: vi.fn() })
  return { store, view, edit }
}

describe('coverage pause reconciliation', () => {
  it('only patches the bound task and confirms paused through a new host read', async () => {
    const { store, view, edit } = setup()
    expect(await store.pauseSchedule('session-a', 'recurring')).toEqual(response([paused]))
    expect(view.mock.calls).toEqual([[{ id: 'recurring' }], [{ id: 'recurring' }]])
    expect(edit.mock.calls).toEqual([[{
      action: 'update', id: 'recurring', expectedUpdatedAt: active.updatedAt, patch: { active: false },
    }]])
  })
  it.each([paused, { ...active, id: 'someone-else' }, { ...active, target: { kind: 'session', sessionId: 'other' } }])('refuses a stale or unrelated binding %#', async task => {
    const { store, edit } = setup(task)
    expect((await store.pauseSchedule('session-a', 'recurring')).ok).toBe(false)
    expect(edit).not.toHaveBeenCalled()
  })
  it('does not trust optimistic responses when the task remains active', async () => {
    const { store } = setup(active, active)
    expect((await store.pauseSchedule('session-a', 'recurring')).ok).toBe(false)
  })
  it('surfaces conflicts and host failures without retrying mutations', async () => {
    const { store, edit } = setup()
    edit.mockResolvedValueOnce(response({ id: active.id, code: 'schedule_conflict' }))
    expect(await store.pauseSchedule('session-a', 'recurring')).toMatchObject({ ok: false, error: { code: 'schedule_conflict' } })
    expect(edit).toHaveBeenCalledTimes(1)
  })
  it('does not delete a schedule on legacy hosts', async () => {
    const legacy = { list: vi.fn().mockResolvedValue(response([active])), delete: vi.fn() }
    const store = new FinanceStore({ request: vi.fn() }, key => key, undefined, legacy)
    expect(await store.readSchedules('session-a', active.id)).toEqual(response([active]))
    expect((await store.pauseSchedule('session-a', active.id)).ok).toBe(false)
    expect(legacy.delete).not.toHaveBeenCalled()
  })
  it('excludes incomplete bars from market history', () => {
    const bars = [{ timestamp: '2026-01-01', close: 99 }, { timestamp: '2026-01-02', close: 500, incomplete: true }]
    expect(readMarketHistory({ bars }).bars.map(bar => bar.close)).toEqual([99])
  })
})
