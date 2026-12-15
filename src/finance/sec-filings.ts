import { GraphError } from '../graph.ts'

type RecordValue = Record<string, unknown>
type Units = Map<string, RecordValue[]>
type Taxonomies = Map<string, Map<string, Units>>

function object(value: unknown): RecordValue {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as RecordValue : {}
}

function getOrCreate<K, V>(map: Map<K, V>, key: K, make: () => V): V {
  const found = map.get(key)
  if (found !== undefined) return found
  const value = make()
  map.set(key, value)
  return value
}

// SEC gives a filing day, not an acceptance time. Use the following midnight
// at a fixed UTC-05:00, conservatively one hour late during daylight saving.
function filingCutoff(filed: unknown): number | undefined {
  if (typeof filed !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(filed)) return undefined
  const date = Date.parse(filed)
  if (!Number.isFinite(date) || new Date(date).toISOString().slice(0, 10) !== filed) return undefined
  return date + 29 * 3_600_000
}

function filingFacts(payload: unknown, concept: string | undefined) {
  if (concept !== undefined) return [{ taxonomy: '', name: concept, units: object(object(payload).units) }]
  return Object.entries(object(object(payload).facts)).flatMap(([taxonomy, facts]) =>
    Object.entries(object(facts)).map(([name, entry]) => ({ taxonomy, name, units: object(object(entry).units) })))
}

function serializeFacts(taxonomies: Taxonomies, concept: string | undefined) {
  if (concept !== undefined) return { units: Object.fromEntries(taxonomies.get('')!.get(concept)!) }
  return { facts: Object.fromEntries([...taxonomies].map(([taxonomy, concepts]) => [
    taxonomy, Object.fromEntries([...concepts].map(([name, units]) => [name, { units: Object.fromEntries(units) }])),
  ])) }
}

const factKeys = ['start', 'end', 'val', 'accn', 'fy', 'fp', 'form', 'filed', 'frame']

/** Never carry current entity descriptions or unrelated facts into a historical raw node. */
export function secFilings(payload: unknown, concept: string | undefined, cutoff: number) {
  const groups = new Map<number, Taxonomies>()
  for (const { taxonomy, name, units } of filingFacts(payload, concept)) {
    for (const [unit, entries] of Object.entries(units)) {
      if (!Array.isArray(entries)) continue
      for (const entry of entries) {
        const fact = object(entry)
        const available = filingCutoff(fact.filed)
        if (available === undefined || available > cutoff || !Number.isFinite(fact.val)) continue
        const taxonomies = getOrCreate(groups, available, () => new Map())
        const concepts = getOrCreate(taxonomies, taxonomy, () => new Map())
        const unitMap = getOrCreate(concepts, name, () => new Map())
        const rows = getOrCreate(unitMap, unit, () => [])
        rows.push(Object.fromEntries(factKeys.filter(key => ['number', 'string'].includes(typeof fact[key])).map(key => [key, fact[key]])))
      }
    }
  }
  if (!groups.size) throw new GraphError('UNAVAILABLE', 'SEC returned no dated XBRL facts available at this cutoff')
  return [...groups].sort(([a], [b]) => a - b).map(([available, taxonomies]) => ({
    filed: new Date(available - 29 * 3_600_000).toISOString().slice(0, 10),
    availableAt: new Date(available).toISOString(),
    data: serializeFacts(taxonomies, concept),
  }))
}
