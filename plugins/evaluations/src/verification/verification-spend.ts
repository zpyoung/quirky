import type { Charge } from '../outcomes/issue-outcomes'
import { totalCost, type CostTotal } from '../overview/run-overview'
import type { ObservedCost, ProviderStage, VerificationRecord } from '../pipeline-run-client'
import type { ConfirmedDefect } from './defect-attribution'
import { isAlongside, type Visit } from './verification-visits'

type Session = ProviderStage['sessions'][number]
/** What a session's charge paid for. `run` is spend that no session accounts for. */
export const SPEND_PARTS = ['verification', 'repair', 'building', 'other', 'run'] as const
export type SpendPart = (typeof SPEND_PARTS)[number]
export type MeasuredTime = { ms: number; measured: number; missing: number }

const NO_COST: ObservedCost = { currency: null, micros: null, quality: 'unavailable' }
const chargeOf = ({ chargeId, sessionId }: Session) => chargeId ?? `session:${sessionId}`

/** Sessions by what they are charged under, so that visits sharing one count it once. */
export type SessionCharges = {
  costs: ReadonlyMap<string, ObservedCost>
  byAttempt: ReadonlyMap<string, string>
}

export function sessionCharges(
  stages: readonly ProviderStage[],
  records: readonly VerificationRecord[]
): SessionCharges {
  return {
    costs: new Map(
      stages.flatMap(({ sessions }) => sessions.map((session) => [chargeOf(session), session.cost]))
    ),
    byAttempt: new Map(
      records.flatMap((record) =>
        record.record === 'launch' && record.attemptKey && record.chargeId
          ? [[record.attemptKey, record.chargeId]]
          : []
      )
    )
  }
}

/** Work that started after a detector objected, until that detector looked again. */
export function repairCharges(
  visits: readonly Visit[],
  { byAttempt }: Pick<SessionCharges, 'byAttempt'>
): Set<string> {
  const latest = new Map<string, Visit>()
  const charges = new Set<string>()
  for (const visit of visits) {
    const place = JSON.stringify([visit.runId, visit.stageId, visit.member, visit.detector.id])
    const before = latest.get(place)
    if (before?.outcome === 'failed') {
      for (const attempt of visit.repairs) {
        const charge = byAttempt.get(attempt)
        if (charge) {
          charges.add(charge)
        }
      }
    }
    // Another reviewer's pass of the same work doesn't undo the objection.
    const isSecondOpinion = before?.outcome === 'failed' && isAlongside(visit, [before])
    if (visit.outcome === 'failed' || (visit.outcome === 'passed' && !isSecondOpinion)) {
      latest.set(place, visit)
    }
  }
  return charges
}

/** Splits a run's cost over its sessions. What they leave is kept, so the parts add up to it. */
function splitRun(
  cost: ObservedCost,
  stages: readonly ProviderStage[],
  repairs: ReadonlySet<string>
): { part: SpendPart; cost: ObservedCost }[] {
  const sessions = [
    ...new Map(
      stages.flatMap((stage) => stage.sessions).map((session) => [chargeOf(session), session])
    ).values()
  ]
  const priced = sessions.reduce((sum, item) => sum + BigInt(item.cost.micros ?? '0'), 0n)
  const left = cost.micros === null ? null : BigInt(cost.micros) - priced
  const oneCurrency = sessions.every(
    (item) => item.cost.micros === null || item.cost.currency === cost.currency
  )
  const parts = sessions.map((session) => ({
    part:
      session.role === 'check'
        ? ('verification' as const)
        : session.role === 'fix' || repairs.has(chargeOf(session))
          ? ('repair' as const)
          : ('building' as const),
    cost: session.cost
  }))
  if (left === null || left < 0n || !oneCurrency || sessions.length === 0) {
    // Checking could be in there, so its cost is unknown and not nothing.
    const hidden = parts.length > 0 ? parts : [{ part: 'verification' as const }]
    return [{ part: 'run', cost }, ...hidden.map(({ part }) => ({ part, cost: NO_COST }))]
  }
  const rest = { ...cost, micros: left.toString() }
  return [...parts, ...(left === 0n ? [] : [{ part: 'run' as const, cost: rest }])]
}

/** The delivery charges of the outcomes report, each once, by what they paid for. */
export function splitSpend(
  charges: readonly Charge[],
  stagesOf: (runId: string) => readonly ProviderStage[],
  repairs: ReadonlySet<string>
): Record<SpendPart, CostTotal> {
  const parts = charges.flatMap((charge): { part: SpendPart; cost: ObservedCost }[] => {
    if (charge.kind === 'run') {
      return splitRun(charge.cost, stagesOf(charge.id.slice('run:'.length)), repairs)
    }
    return [{ part: charge.kind === 'verification' ? 'verification' : 'other', cost: charge.cost }]
  })
  const total = (part: SpendPart) =>
    totalCost(parts.filter((item) => item.part === part).map(({ cost }) => cost))
  return {
    verification: total('verification'),
    repair: total('repair'),
    building: total('building'),
    other: total('other'),
    run: total('run')
  }
}

export function totalOf(
  chargeIds: readonly string[],
  costs: ReadonlyMap<string, ObservedCost>
): CostTotal {
  return totalCost([...new Set(chargeIds)].map((id) => costs.get(id) ?? NO_COST))
}

export function addTimes(times: readonly (number | null)[]): MeasuredTime {
  const known = times.filter((time) => time !== null)
  return {
    ms: known.reduce((sum, time) => sum + time, 0),
    measured: known.length,
    missing: times.length - known.length
  }
}

/** How long runs were held up. Looks that overlapped held it up once. */
export function waitingTime(visits: readonly Visit[]): MeasuredTime {
  let ms = 0
  let measured = 0
  const reached = new Map<string, number>()
  const spans = visits
    .flatMap(({ runId, at, elapsedMs }) =>
      elapsedMs === null ? [] : [{ runId, from: at - elapsedMs, to: at }]
    )
    .sort((a, b) => a.from - b.from)
  for (const { runId, from, to } of spans) {
    const known = reached.get(runId) ?? from
    ms += Math.max(0, to - Math.max(from, known))
    reached.set(runId, Math.max(known, to))
    measured += 1
  }
  return { ms, measured, missing: visits.length - measured }
}

export type Repair = {
  /** `unchecked` when it passed again, but nobody knows whether the reviewer was the author. */
  state: 'verified' | 'unchecked' | 'open'
  ms: number | null
  /** The repair work and the looks up to the pass. */
  chargeIds: string[]
}

/** From the first report of a defect to the first pass by a detector that had reported it. */
export function repairOf(
  defect: ConfirmedDefect,
  visits: readonly Visit[],
  { byAttempt }: Pick<SessionCharges, 'byAttempt'>
): Repair | null {
  const seen = defect.objections.flatMap(({ reports }) =>
    reports.flatMap(({ visit }) => visit ?? [])
  )
  if (seen.length === 0) {
    return null
  }
  const places = new Set(
    seen.map(({ runId, member, detector }) => JSON.stringify([runId, member, detector.id]))
  )
  // It wasn't repaired if it came back later, such as after delivery.
  const lastSeen = Math.max(
    ...defect.objections.flatMap(({ reports }) => reports.map(({ at }) => at))
  )
  const inputs = new Set(seen.flatMap(({ input }) => input ?? []))
  const first = seen.filter(({ at }) => at === defect.firstAt)
  const later = visits.filter((visit) => {
    const { runId, member, detector, at } = visit
    return (
      at > defect.firstAt &&
      places.has(JSON.stringify([runId, member, detector.id])) &&
      !isAlongside(visit, first)
    )
  })
  const passes = later.filter(
    (visit) =>
      visit.outcome === 'passed' &&
      visit.at > lastSeen &&
      (visit.input === null ? !isAlongside(visit, seen) : !inputs.has(visit.input))
  )
  const verified = passes.find(({ independent }) => independent)
  const end = verified ?? passes[0]
  const until = later.filter(({ at }) => at <= (end?.at ?? Infinity))
  return {
    state: verified ? 'verified' : end ? 'unchecked' : 'open',
    ms: end ? end.at - defect.firstAt : null,
    chargeIds: [
      ...new Set(
        until.flatMap((visit) => [
          ...visit.chargeIds,
          ...visit.repairs.flatMap((attempt) => byAttempt.get(attempt) ?? [])
        ])
      )
    ]
  }
}
