import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { en, zh } from '../../client/locales.ts'
import { PortfolioResult } from '../../client/ui/FinanceData.tsx'
import { PortfolioEntryForm } from '../../client/ui/PortfolioEntryForm.tsx'
import { calculatePortfolio } from '../../src/finance/portfolio.ts'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({ MarkdownText: ({ text }: { text: string }) => text }))

const at = '2026-01-31T00:00:00Z'
const metadata = { provider: 'fixture', asOf: at, availableAt: at, fetchedAt: at }
const input = {
  portfolio: { id: 'portfolio:test', title: 'Test', metadata }, metadata,
  asOf: at, baseCurrency: 'USD', cash: 120, fx: [],
  positions: [{
    id: 'position:short', metadata, price: 20, costBasisPerUnit: 16, quantity: -1,
    instrument: { id: 'instrument:a', title: 'A', currency: 'USD', metadata },
  }],
}

function translate(dictionary: Record<string, string>) {
  return (key: string) => dictionary[key] ?? key
}

describe('portfolio entry and saved analysis', () => {
  it('accepts base cash and signed positions without allowing negative prices', () => {
    const html = renderToStaticMarkup(<PortfolioEntryForm busy={false} t={translate(en)} onSubmit={async () => true}/>)
    expect(html).toContain('Base currency cash')
    expect(html).not.toMatch(/aria-label="Quantity 1"[^>]*min="0"/)
    expect(html).toMatch(/aria-label="Price per unit 1"[^>]*min="0"/)
  })

  it('shows signed short weights and leverage alongside NAV in both languages', () => {
    const value = calculatePortfolio(input)
    for (const dictionary of [en, zh]) {
      const html = renderToStaticMarkup(<PortfolioResult value={value} t={translate(dictionary)}/>)
      expect(html).toContain(dictionary === en ? 'Net asset value' : '净资产')
      expect(html).toContain(dictionary === en ? 'Gross leverage' : '总杠杆')
      expect(html).toContain('-20%')
      expect(html).toMatch(/class="rg-chart-weight"[^>]*data-direction="negative"[^>]*width="[1-9]/)
    }
  })
})

it('connects contract valuation, allocation, classification and pairwise risk to the same snapshot', () => {
  const series = [0.1, -0.2, 0.03].map((value, i) => {
    const date = `2026-01-0${i + 1}`
    return { asOf: date, availableAt: date, value }
  })
  const first = input.positions[0]!
  const value = calculatePortfolio({
    ...input, cash: 40,
    positions: [
      { ...first, id: 'a', quantity: 1, price: 0.4, costBasisPerUnit: 0.35, instrument: {
        ...first.instrument, assetType: 'option', contractMultiplier: 100, sector: 'Software', themes: ['Cloud'],
      } },
      { ...first, id: 'b', quantity: 1, price: 20, instrument: { ...first.instrument, id: 'instrument:b' } },
    ],
    returnSeries: { 'instrument:a': series, 'instrument:b': series },
    targetWeights: { 'instrument:a': 0.25, 'instrument:c': 0.1 },
  })
  expect(value.allocation.instruments[0]).toMatchObject({ marketValue: 40, currentWeight: 0.4, rebalanceAmount: -15 })
  expect(value.allocation.themes[0]).toMatchObject({ name: 'Cloud', grossExposure: 40 })
  const html = renderToStaticMarkup(<PortfolioResult value={value} t={translate(zh)}/>)
  expect(html).toContain('期权按权利金计算')
  for (const text of ['目标权重', '调仓差额', '-15', 'Software', 'Cloud', '持仓相关性', '共同样本', '合约乘数', 'instrument:c']) {
    expect(html).toContain(text)
  }
})
