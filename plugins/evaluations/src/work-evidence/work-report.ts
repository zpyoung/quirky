import { costPerSuccess, sharedCharges, totalCharges } from '../outcomes/outcome-report'
import { median } from '../overview/run-overview'
import type { HeldRecord } from './work-evidence-store'
import type { Delivery, WorkTask } from './work-tasks'

const GROUP_LIMIT = 12
const DELIVERIES: Delivery[] = ['merged', 'accepted', 'open', 'closed', 'reverted', 'unknown']

const countOf = <T>(items: readonly T[], matches: (item: T) => boolean): number =>
  items.filter(matches).length

/** Every task is in the denominator, whatever is missing about it. */
export function measureTasks(tasks: readonly WorkTask[]) {
  const states = {
    verified: countOf(tasks, ({ state }) => state === 'verified'),
    failed: countOf(tasks, ({ state }) => state === 'failed'),
    unknown: countOf(tasks, ({ state }) => state === 'unknown')
  }
  const cost = totalCharges(sharedCharges(tasks.map(({ charges }) => charges)))
  const attempts = [
    ...new Map(tasks.flatMap((task) => task.attempts).map((one) => [one.id, one])).values()
  ]
  const verified = tasks.filter(({ state }) => state === 'verified')
  const times = verified.flatMap(({ elapsedMs }) => elapsedMs ?? [])
  const attended = tasks.flatMap(({ interventions }) => interventions ?? [])
  const minutes = tasks.flatMap((task) => task.minutes ?? [])
  return {
    tasks: tasks.length,
    states,
    firstPass: {
      passed: countOf(tasks, ({ firstPass }) => firstPass === true),
      failed: countOf(tasks, ({ firstPass }) => firstPass === false),
      unknown: countOf(tasks, ({ firstPass }) => firstPass === null)
    },
    escaped: countOf(tasks, ({ escaped }) => escaped.length > 0),
    deliveries: DELIVERIES.map((name) => ({
      name,
      tasks: countOf(tasks, ({ delivery }) => delivery === name)
    })).filter((group) => group.tasks > 0),
    cost,
    perVerified: costPerSuccess(cost, {
      confirmed: states.verified,
      failed: states.failed,
      pending: 0,
      unknown: states.unknown
    }),
    time: { medianMs: median(times), measured: times.length, verified: verified.length },
    people: {
      /** Tasks that a person stepped into, of those where that was recorded for every attempt. */
      attended: countOf(attended, (count) => count > 0),
      counted: attended.length,
      missing: tasks.length - attended.length,
      minutes: minutes.length === 0 ? null : minutes.reduce((sum, value) => sum + value, 0),
      withMinutes: minutes.length
    },
    corrected: countOf(tasks, ({ corrections }) => (corrections ?? 0) > 0),
    attempts: {
      total: attempts.length,
      verified: countOf(attempts, ({ verdict }) => verdict?.state === 'verified'),
      failed: countOf(attempts, ({ verdict }) => verdict?.state === 'failed'),
      unknown: countOf(attempts, ({ verdict }) => verdict?.state === 'unknown'),
      /** Another attempt took over, so what became of the work isn't theirs. */
      replaced: countOf(attempts, ({ verdict }) => verdict === null),
      cost: totalCharges(sharedCharges(attempts.map(({ charges }) => charges)))
    }
  }
}

function grouped<Item, Name>(items: readonly Item[], nameOf: (item: Item) => Name) {
  const groups = new Map<string, { name: Name; items: Item[] }>()
  for (const item of items) {
    const name = nameOf(item)
    const key = JSON.stringify(name)
    const group = groups.get(key) ?? { name, items: [] }
    group.items.push(item)
    groups.set(key, group)
  }
  return [...groups.values()].toSorted((left, right) => right.items.length - left.items.length)
}

/** What was seen together. Nobody assigned it at random, so it never shows an effect. */
function associations(tasks: readonly WorkTask[], records: readonly HeldRecord[]) {
  const names = new Map(
    records.flatMap(({ configurations }) => configurations.map((one) => [one.id, one]))
  )
  const row = (group: readonly WorkTask[]) => ({
    tasks: group.length,
    verified: countOf(group, ({ state }) => state === 'verified'),
    failed: countOf(group, ({ state }) => state === 'failed'),
    unknown: countOf(group, ({ state }) => state === 'unknown'),
    escaped: countOf(group, ({ escaped }) => escaped.length > 0)
  })
  const byConfiguration = grouped(tasks, ({ configuration }) => configuration)
  return {
    configurations: byConfiguration.slice(0, GROUP_LIMIT).map((group) => {
      const found = group.name === null ? undefined : names.get(group.name)
      return {
        configuration: found
          ? { harness: found.harness, version: found.version, modules: found.modules }
          : null,
        ...row(group.items)
      }
    }),
    configurationCount: byConfiguration.length,
    corrections: grouped(tasks, ({ corrections }) =>
      corrections === null ? null : corrections > 0
    ).map((group) => ({ corrected: group.name, ...row(group.items) }))
  }
}

function traceGaps(records: readonly HeldRecord[]) {
  return grouped(
    records.filter(({ source }) => source === 'chat').flatMap(({ attempts }) => attempts),
    ({ trace }) => trace.state
  ).map(({ name, items }) => ({ state: name, attempts: items.length }))
}

export function workReport(tasks: readonly WorkTask[], records: readonly HeldRecord[]) {
  const work = tasks.filter(({ benchmark }) => benchmark === null)
  const benchmarks = tasks.filter(({ benchmark }) => benchmark !== null)
  return {
    work: measureTasks(work),
    benchmarks: grouped(benchmarks, ({ benchmark }) => [benchmark?.set, benchmark?.arm])
      .slice(0, GROUP_LIMIT)
      .map(({ name: [set, arm], items: group }) => ({ set, arm, ...measureTasks(group) })),
    associations: associations(work, records),
    traces: traceGaps(records)
  }
}
