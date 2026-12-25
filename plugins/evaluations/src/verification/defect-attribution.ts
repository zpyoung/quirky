import type { RecordedStatement } from './verification-ledger'
import {
  isAlongside,
  type Detector,
  type Objection,
  type Report,
  type VerificationHistory,
  type Visit
} from './verification-visits'

export type ObjectionState = 'defect' | 'false-alarm' | 'disputed' | 'flaky' | 'unresolved'
/** Why an earlier look that didn't report a defect does or doesn't count as a miss. */
export type MissReason =
  | 'missed'
  | 'did-not-finish'
  | 'verdict-unknown'
  | 'not-eligible'
  | 'not-present'
  | 'presence-unknown'
  | 'eligibility-unknown'
  | 'finding-undecided'
export type EarlierLook = { visit: Visit; reason: MissReason }
export type JudgedObjection = Objection & { state: ObjectionState; defectKey: string | null }
export type ConfirmedDefect = {
  /** The first record of the objection that was confirmed as a defect of its own. */
  key: string
  name: string
  objections: JudgedObjection[]
  detectors: Detector[]
  /** Several when they reported it at the same moment. */
  firstBy: Detector[]
  firstAt: number
  earlier: EarlierLook[]
}
export type DefectAttribution = {
  visits: readonly Visit[]
  objections: JudgedObjection[]
  defects: ConfirmedDefect[]
}

type Statements = readonly RecordedStatement[]

const haveCommon = (a: readonly string[], b: readonly string[]) =>
  a.some((item) => b.includes(item))
const distinct = (detectors: readonly Detector[]) => [
  ...new Map(detectors.map((detector) => [detector.key, detector])).values()
]

function judge(objections: readonly Objection[], statements: Statements): JudgedObjection[] {
  const byRecord = new Map(
    objections.flatMap((objection) =>
      objection.reports.map(({ recordKey }) => [recordKey, objection] as const)
    )
  )
  const rulings = new Map(
    statements.flatMap(({ recordKey, statement }) => {
      const objection = byRecord.get(recordKey)
      return objection && statement.about === 'objection' ? [[objection, statement.ruling]] : []
    })
  )
  /** A ruling that leads nowhere, such as to a finding that is no longer a defect, settles nothing. */
  const rootOf = (objection: Objection, seen = new Set<Objection>()): Objection | null => {
    const ruling = rulings.get(objection)
    if (ruling?.verdict === 'new-defect') {
      return objection
    }
    const next = ruling?.verdict === 'same-defect' ? byRecord.get(ruling.as) : undefined
    return next && !seen.has(objection) ? rootOf(next, seen.add(objection)) : null
  }
  return objections.map((objection) => {
    const verdict = rulings.get(objection)?.verdict ?? 'unresolved'
    const root = rootOf(objection)
    if (root) {
      return { ...objection, state: 'defect', defectKey: root.key }
    }
    return {
      ...objection,
      state: verdict === 'same-defect' || verdict === 'new-defect' ? 'unresolved' : verdict,
      defectKey: null
    }
  })
}

/** What people said about one defect, whichever of its records they said it about. */
function saidAbout(objections: readonly Objection[], statements: Statements) {
  const own = new Set(
    objections.flatMap(({ reports }) => reports.map(({ recordKey }) => recordKey))
  )
  const presence = new Map<string, boolean>()
  const eligible = new Map<string, boolean>()
  for (const { recordKey, statement } of statements) {
    if (!own.has(recordKey)) {
      continue
    }
    if (statement.about === 'presence') {
      presence.set(statement.input ?? statement.visit, statement.present)
    } else if (statement.about === 'eligibility') {
      eligible.set(statement.detector, statement.eligible)
    }
  }
  return { presence, eligible }
}

/**
 * Looks that came before or alongside a report of a defect and didn't mention it. One is a miss only
 * when the detector should have caught it and the defect was confirmed on that input.
 */
function earlierLooks(
  objections: readonly JudgedObjection[],
  history: { visits: readonly Visit[]; undecided: ReadonlySet<string> },
  statements: Statements
): EarlierLook[] {
  const reports = objections.flatMap((objection) => objection.reports)
  const seen = reports.flatMap(({ visit }) => visit ?? [])
  const seenBy = new Set(seen.map(({ detector, input }) => JSON.stringify([detector.key, input])))
  const caughtBy = new Set(objections.map(({ detector }) => detector.key))
  const issues = objections.flatMap((objection) => objection.issues)
  const members = new Set(objections.flatMap(({ member }) => member ?? []))
  const runs = new Set(seen.map(({ runId }) => runId))
  const lastAt = Math.max(...reports.map(({ at }) => at))
  const inputs = new Set(seen.flatMap(({ input }) => input ?? []))
  const criteria = objections.flatMap(({ criterion }) => criterion ?? [])
  const { presence, eligible } = saidAbout(objections, statements)

  const isEligible = ({ detector, criteria: covered }: Visit): boolean | null => {
    const said = eligible.get(detector.key)
    if (said !== undefined || caughtBy.has(detector.key)) {
      return said ?? true
    }
    return criteria.length === 0 || covered.length === 0 ? null : haveCommon(covered, criteria)
  }
  const reasonFor = (visit: Visit): MissReason => {
    if (visit.outcome !== 'passed' && visit.outcome !== 'failed' && visit.outcome !== 'unknown') {
      return 'did-not-finish'
    }
    const canCatch = isEligible(visit)
    if (canCatch === false) {
      return 'not-eligible'
    }
    if (visit.outcome === 'unknown') {
      return 'verdict-unknown'
    }
    const wasThere =
      visit.input !== null && inputs.has(visit.input)
        ? true
        : presence.get(visit.input ?? visit.key)
    if (wasThere !== true) {
      return wasThere === false ? 'not-present' : 'presence-unknown'
    }
    if (canCatch === null) {
      return 'eligibility-unknown'
    }
    return history.undecided.has(visit.key) ? 'finding-undecided' : 'missed'
  }
  return history.visits
    .filter(
      (visit) =>
        visit.outcome !== 'running' &&
        // Its verdict is a look of its own, without a name.
        visit.outcome !== 'unmatched' &&
        !seen.includes(visit) &&
        (visit.at < lastAt || isAlongside(visit, seen)) &&
        haveCommon(visit.issues, issues) &&
        // Another run has a workspace of its own for the same work.
        (visit.member === null ||
          members.size === 0 ||
          members.has(visit.member) ||
          !runs.has(visit.runId)) &&
        !(visit.input !== null && seenBy.has(JSON.stringify([visit.detector.key, visit.input])))
    )
    .map((visit) => ({ visit, reason: reasonFor(visit) }))
}

/** Groups what people confirmed as one defect, and says who found it and who should have. */
export function attributeDefects(
  { visits, objections }: VerificationHistory,
  statements: Statements
): DefectAttribution {
  const judged = judge(objections, statements)
  const undecided = new Set(
    judged
      .filter(({ state }) => state === 'unresolved' || state === 'disputed')
      .flatMap(({ reports }) => reports.flatMap(({ visit }) => visit?.key ?? []))
  )
  const defects = judged
    .filter((objection) => objection.defectKey === objection.key)
    .map((root): ConfirmedDefect => {
      const same = judged.filter(({ defectKey }) => defectKey === root.key)
      const firstReport = ({ reports }: { reports: readonly Report[] }) =>
        Math.min(...reports.map(({ at }) => at))
      const firstAt = Math.min(...same.map(firstReport))
      return {
        key: root.key,
        name: root.name,
        objections: same,
        detectors: distinct(same.map(({ detector }) => detector)),
        firstBy: distinct(
          same.filter((item) => firstReport(item) === firstAt).map(({ detector }) => detector)
        ),
        firstAt,
        earlier: earlierLooks(same, { visits, undecided }, statements)
      }
    })
  return { visits, objections: judged, defects }
}
