import * as z from 'zod'

const metric = z.number().nullish()
const label = z.string().trim().min(1).max(200)
const observation = z.strictObject({
  asOf: z.iso.date(), availableAt: z.iso.date(),
  sector: label.nullish(), marketCapBillions: metric, pe: metric,
  changePercent: metric, revenueGrowthPercent: metric, distanceFrom52WeekLowPercent: metric,
}).refine(point => point.availableAt >= point.asOf, { path: ['availableAt'], message: 'availableAt < asOf' })

const listing = z.strictObject({
  id: label, symbol: label, name: label, listedAt: z.iso.date(), delistedAt: z.iso.date().nullish(),
  observations: z.array(observation),
}).refine(row => !row.delistedAt || row.delistedAt > row.listedAt, { path: ['delistedAt'], message: 'delistedAt <= listedAt' })

function latestObservation(points: z.infer<typeof observation>[], cutoff: string) {
  const seen = new Set<string>()
  let latest: z.infer<typeof observation> | undefined
  for (const point of points) {
    const key = point.asOf + '/' + point.availableAt
    if (seen.has(key)) throw new Error('Duplicate asOf / availableAt ' + key)
    seen.add(key)
    if (point.asOf > cutoff || point.availableAt > cutoff) continue
    if (!latest || point.asOf > latest.asOf || (point.asOf === latest.asOf && point.availableAt > latest.availableAt)) latest = point
  }
  return latest
}

/** Daily snapshots, inclusive listing and exclusive delisting. Omitted fields stay unknown. */
export function historicalScreen(source: string, cutoff: string) {
  z.iso.date().parse(cutoff)
  const members = z.array(listing).min(1).max(20000).parse(JSON.parse(source))
  const identities = new Set<string>()
  return members.flatMap(row => {
    if (identities.has(row.id)) throw new Error('Duplicate listing id ' + row.id)
    identities.add(row.id)
    if (row.listedAt > cutoff || (row.delistedAt && row.delistedAt <= cutoff)) return []
    const point = latestObservation(row.observations, cutoff)
    return [{
      id: row.id, name: row.name, symbol: row.symbol, sector: point?.sector ?? '', price: null,
      cap: point?.marketCapBillions ?? null, change: point?.changePercent ?? null, pe: point?.pe ?? null,
      lowDistance: point?.distanceFrom52WeekLowPercent ?? null, growth: point?.revenueGrowthPercent ?? null,
      asOf: point?.asOf, availableAt: point?.availableAt,
    }]
  })
}
