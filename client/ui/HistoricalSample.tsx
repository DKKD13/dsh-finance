import { useState } from 'react'
import * as z from 'zod'
import { historicalScreen } from '../historical-screen.ts'

export type Sample = { date: string; rows: ReturnType<typeof historicalScreen> }

const example = JSON.stringify([{
  id: 'demo-1', symbol: 'EX', name: 'Example', listedAt: '2019-01-01', delistedAt: '2025-01-01',
  observations: [{ asOf: '2023-12-31', availableAt: '2024-02-01', sector: 'Technology', marketCapBillions: 3,
    pe: 14, changePercent: 1, revenueGrowthPercent: 12, distanceFrom52WeekLowPercent: 8 }],
}], null, 2)

export function HistoricalSample({ zh, onChange }: {
  readonly zh: boolean
  readonly onChange: (value: Sample | null) => void
}) {
  const text = (cn: string, en: string) => zh ? cn : en
  const [date, setDate] = useState('')
  const [source, setSource] = useState('')
  const [error, setError] = useState('')
  const clear = () => { setError(''); onChange(null) }
  return <details className="rg-screen-history">
    <summary>{text('按日期筛选历史样本', 'Screen a historical sample')}</summary>
    <p>{text('仅涵盖你粘贴的样本，不代表全市场。请包含已退市标的，用唯一上市编号区分代码复用。数据仅保留在当前页面。', 'Only the pasted sample is covered. Include delisted securities and use a unique listing ID for each reuse of a ticker. Data stays on this page.')}</p>
    <details>
      <summary>{text('查看 JSON 格式与示例', 'JSON format and example')}</summary>
      <p>{text('按 UTC 日末筛选，含上市日，不含退市日。未退市可省略 delistedAt。每条 observations 记录是完整指标快照，取截至当日已公布的最新一期，再按 availableAt 取最新修订。缺失指标留空，市值单位为十亿美元。以下为虚构数据。', 'UTC end of day. Include the listing date and exclude the delisting date. Omit delistedAt for active listings. Each observation is a complete snapshot. The latest published period and then latest available revision win. Omitted metrics stay unknown. Cap is in USD billions. Synthetic example below.')}</p>
      <pre>{example}</pre>
    </details>
    <form onSubmit={event => {
      event.preventDefault()
      try {
        const rows = historicalScreen(source, date)
        setError('')
        onChange({ date, rows })
      } catch (reason) {
        onChange({ date, rows: [] })
        const issue = reason instanceof z.ZodError ? reason.issues[0] : undefined
        const detail = issue ? issue.path.join('.') + ' ' + issue.message : reason instanceof Error ? reason.message : ''
        setError(text('无法读取样本，请核对日期、编号和 JSON 格式。', 'Check dates, listing IDs and JSON format. ') + detail)
      }
    }}>
      <label>{text('截止日（UTC）', 'Cutoff (UTC)')}<input type="date" required value={date} onChange={event => { setDate(event.target.value); clear() }}/></label>
      <label>{text('历史样本 JSON', 'Historical sample JSON')}<textarea rows={4} maxLength={4_000_000} required value={source} onChange={event => { setSource(event.target.value); clear() }}/></label>
      {error && <p role="alert">{error}</p>}
      <div className="rg-screen-filter-actions">
        <button type="submit" className="rg-screen-button">{text('应用历史样本', 'Apply sample')}</button>
        <button type="button" className="rg-btn" onClick={clear}>{text('切回资料库', 'Use library records')}</button>
      </div>
    </form>
  </details>
}
