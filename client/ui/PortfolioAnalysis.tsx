import type { Translate } from '../store.ts'
import { asRecord, formatAmount, formatNumber, formatPercent } from './FinanceCommon.tsx'

type Row = Record<string, unknown>
function rows(value: unknown): Row[] {
  return Array.isArray(value) ? value.map(asRecord).filter((item): item is Row => !!item) : []
}

function Table({ headers, values }: { headers: string[]; values: string[][] }) {
  return <div className="rg-finance-table-wrap"><table className="rg-finance-table">
    <thead><tr>{headers.map(label => <th scope="col" key={label}>{label}</th>)}</tr></thead>
    <tbody>{values.map((row, index) => <tr key={index}>{row.map((value, column) =>
      <td key={column}>{value}</td>)}</tr>)}</tbody>
  </table></div>
}

export function PortfolioAnalysis({ result, instruments, t }: {
  result: Row
  instruments: ReadonlyMap<string, string> | undefined
  t: Translate
}) {
  const text = (key: string) => t(`finance.portfolio.${key}`)
  const label = (id: unknown) => instruments?.get(String(id)) || String(id)
  const allocation = asRecord(result.allocation)
  const targets = rows(allocation?.instruments)
  const correlation = asRecord(result.correlation)
  const pairs = rows(correlation?.pairs)
  const currency = String(result.baseCurrency ?? '')
  return <>
    {targets.some(row => typeof row.targetWeight === 'number') && <section className="rg-finance-subsection">
      <h4>{text('targets')}</h4>
      <Table headers={[text('columns.instrument'), text('columns.weight'), text('targets'), text('deviation'), text('rebalance') + ' · ' + currency]}
        values={targets.map(row => [label(row.instrumentId), formatPercent(row.currentWeight), formatPercent(row.targetWeight),
          formatPercent(row.deviation), formatAmount(row.rebalanceAmount)])}/>
      <p>{text('targetHint')}</p>
    </section>}
    {['sector', 'theme'].map(key => {
      const groups = rows(allocation?.[key + 's'])
      if (!groups.some(row => typeof row.name === 'string')) return null
      return <section key={key} className="rg-finance-subsection">
        <h4>{text(key)} · {currency}</h4>
        <Table headers={[text(key), text('columns.weight'), text('marketValue'), text('netExposure'), text('grossExposure')]}
          values={groups.map(row => [typeof row.name === 'string' ? row.name : text('unclassified'), formatPercent(row.weight),
            formatAmount(row.marketValue), formatAmount(row.netExposure), formatAmount(row.grossExposure)])}/>
        {key === 'theme' && <p>{text('overlap')}</p>}
      </section>
    })}
    {correlation && <section className="rg-finance-subsection">
      <h4>{text('correlation')}</h4>
      <p>{text(pairs.length ? 'correlationHint' : 'noCorrelation')}</p>
      {pairs.length > 0 && <Table headers={[text('columns.instrument'), text('samples'), text('correlation')]}
        values={pairs.map(row => [label(row.left) + ' / ' + label(row.right), formatNumber(row.samples), formatNumber(row.correlation)])}/>}
    </section>}
  </>
}
