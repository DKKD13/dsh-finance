import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { ResearchStore } from '../../client/research-store.ts'
import { HypothesesPanel } from '../../client/ui/HypothesesPanel.tsx'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({ MarkdownText: () => null }))

it('requires nonempty kill criteria on new views without blocking links to existing ones', () => {
  const research = new ResearchStore({ request: vi.fn() }, { run: vi.fn() }, vi.fn())
  const render = () => renderToString(createElement(HypothesesPanel, {
    research, t: key => key, nodes: [], edges: [], graphPhase: 'ready', graphError: null,
    onRefreshGraph: vi.fn(), onOpenGraph: vi.fn(), onOpenReport: vi.fn(), onOpenLibrary: vi.fn(),
  }))
  research.beginHypothesis({ mode: 'create', evidenceId: 'source:a' })
  const form = render().split('rg-hypothesis-action')[1]!.split('</form>')[0]!
  expect(form).toMatch(/hypotheses\.killCriteria[^]*?<textarea[^>]*required/u)
  expect(form).toMatch(/<button type="submit"[^>]*disabled/u)
  research.beginHypothesis({ mode: 'link', evidenceId: 'source:a' })
  expect(render()).not.toContain('hypotheses.killCriteriaHint')
})
