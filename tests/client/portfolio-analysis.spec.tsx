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
