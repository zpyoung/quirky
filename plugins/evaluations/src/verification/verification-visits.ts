import type { OutcomeObservation } from '../outcomes/outcome-rows'
import { PROBLEM_FACTS } from '../outcomes/outcome-rule'
import type { ArtifactPointer, ProviderStage, VerificationRecord } from '../pipeline-run-client'

/** What looked for defects. Another prompt, skill, agent or model makes it another detector. */
export type Detector = {
  key: string
  /** `pull-request` is the checks of a pull request, `delivery` is trouble after it was delivered. */
  kind: 'review' | 'check' | 'pull-request' | 'delivery'
  id: string
  revision: string | null
  agent: string | null
  model: string | null
}
export type VisitOutcome = 'passed' | 'failed' | 'timed-out' | 'no-verdict' | 'not-run' | 'running'
/** One time a detector looked at one member. */
export type Visit = {
  key: string
  runId: string
  issues: readonly string[]
  stageId: string
  /** Overlapping reviewers of the same work share this. */
  turn: string
  member: string | null
  at: number
  detector: Detector
  outcome: VisitOutcome
  /** Exactly what it looked at, or null when nobody recorded that. */
  input: string | null
  criteria: readonly string[]
  elapsedMs: number | null
  runnerMs: number | null
  chargeIds: readonly string[]
  /** Work that started since this detector's visit before this one. */
  repairs: readonly string[]
  independent: boolean
}
export type Report = {
  /** The stored record or observation that says so. */
  recordKey: string
  at: number
  visit: Visit | null
}
/** Something a detector objected to. Only a person can say whether it was a defect. */
export type Objection = {
  /** The first record that raised it. */
  key: string
  detector: Detector
  issues: readonly string[]
  runId: string | null
  stageId: string | null
  member: string | null
  /** The reviewer's own ID for it, the check, or what went wrong after delivery. */
  name: string
  criterion: string | null
  reports: Report[]
  /** The run moved on without a repeat or an answer. That says nothing about whether it was right. */
  dismissed: 'not-repeated' | 'overridden' | null
  /** The same check also passed on the same input. */
  alsoPassed: boolean
  detail: ArtifactPointer | null
  evidence: string | null
}
export type RunVerification = {
  runId: string
  issues: readonly string[]
  stages: readonly ProviderStage[]
  records: readonly VerificationRecord[]
}
export type ObservedTrouble = { observation: OutcomeObservation; issues: readonly string[] }

type Review = Extract<VerificationRecord, { record: 'review' }>
type Check = Extract<VerificationRecord, { record: 'check' }>
type Session = ProviderStage['sessions'][number]

function detector(
  kind: Detector['kind'],
  id: string,
  revision: string | null,
  session?: Pick<Session, 'agent' | 'model'>
): Detector {
  const agent = session?.agent ?? null
  const model = session?.model ?? null
  return {
    key: JSON.stringify([kind, id, revision, agent, model]),
    kind,
    id,
    revision,
    agent,
    model
  }
}

// Pipelines names a reviewer gate this way. It only repeats the verdict, so it is not a second look.
const isReviewerGate = ({ detector: { id } }: Check | Review) => id.endsWith(':reviewer')
const memberOf = ({ member }: { member: { key: string; host: string } }) =>
  JSON.stringify([member.key, member.host])
const timeOf = (at: string) => {
  const time = Date.parse(at)
  return Number.isNaN(time) ? 0 : time
}

function checkInput({ member, result: { input } }: Check): string | null {
  if (input.kind === 'git-worktree') {
    return JSON.stringify([
      member.key,
      member.host,
      input.head,
      ...(input.changes === 'clean' ? [] : [input.changes])
    ])
  }
  return input.kind === 'folder-manifest'
    ? JSON.stringify([member.key, member.host, 'folder', input.manifest])
    : null
}

const CHECK_OUTCOMES: Record<Check['outcome'], VisitOutcome> = {
  passed: 'passed',
  failed: 'failed',
  'timed-out': 'timed-out',
  skipped: 'not-run',
  canceled: 'not-run',
  unavailable: 'not-run',
  stale: 'not-run',
  pending: 'not-run'
}

function recordedVisits({ runId, issues, stages, records }: RunVerification): Visit[] {
  const sessions = new Map(
    stages.flatMap((stage) => stage.sessions.map((session) => [session.sessionId, session]))
  )
  return records.flatMap((record): Visit[] => {
    if (record.record !== 'review' && (record.record !== 'check' || isReviewerGate(record))) {
      return []
    }
    const { id, revision } = record.detector
    const shared = {
      key: record.key,
      runId,
      issues,
      stageId: record.stageId,
      turn: JSON.stringify([runId, record.stageId, record.attempt, record.round]),
      member: memberOf(record),
      at: timeOf(record.at),
      criteria: record.criteria,
      elapsedMs: record.elapsedMs,
      repairs: record.repairs
    }
    if (record.record === 'check') {
      return [
        {
          ...shared,
          detector: detector('check', id, revision),
          outcome: CHECK_OUTCOMES[record.outcome],
          input: checkInput(record),
          runnerMs: record.runnerMs,
          chargeIds: [],
          independent: true
        }
      ]
    }
    const session = sessions.get(record.sessionId)
    const { member, commit } = record
    return [
      {
        ...shared,
        detector: detector('review', id, revision, session),
        outcome: record.outcome,
        input: commit === null ? null : JSON.stringify([member.key, member.host, commit]),
        runnerMs: null,
        chargeIds: session?.chargeId ? [session.chargeId] : [],
        independent: record.independence === 'checked' && !record.relayed
      }
    ]
  })
}

/** Reviewers that never gave a verdict. One that timed out has not passed anything. */
function silentVisits({ runId, issues, stages, records }: RunVerification): Visit[] {
  const heard = new Set(
    records.flatMap((record) => (record.record === 'review' ? [record.sessionId] : []))
  )
  const revisions = new Map(
    records.flatMap((record) =>
      record.record === 'review' || (record.record === 'check' && isReviewerGate(record))
        ? [[record.stageId, record.detector.revision]]
        : []
    )
  )
  return stages.flatMap(({ stageId, sessions }) =>
    sessions
      .filter(({ role, sessionId }) => role === 'check' && !heard.has(sessionId))
      .map((session): Visit => {
        const { startedAt, endedAt, attempt, round } = session
        const outcome =
          session.outcome === 'timeout' || session.outcome === 'timed-out'
            ? 'timed-out'
            : endedAt === null
              ? 'running'
              : 'no-verdict'
        return {
          key: `session:${session.sessionId}`,
          runId,
          issues,
          stageId,
          turn: JSON.stringify([runId, stageId, attempt, round]),
          member: null,
          at: timeOf(endedAt ?? startedAt),
          detector: detector(
            'review',
            `${stageId}:reviewer`,
            revisions.get(stageId) ?? null,
            session
          ),
          outcome,
          input: null,
          criteria: [],
          elapsedMs: endedAt === null ? null : Math.max(0, timeOf(endedAt) - timeOf(startedAt)),
          runnerMs: null,
          chargeIds: session.chargeId ? [session.chargeId] : [],
          repairs: [],
          independent: false
        }
      })
  )
}

export function runVisits(run: RunVerification): Visit[] {
  return [...recordedVisits(run), ...silentVisits(run)].sort((a, b) => a.at - b.at)
}

/** Repeats of one objection by the same detector. Pipelines keeps the reviewer's ID for it. */
function runObjections(run: RunVerification, visits: ReadonlyMap<string, Visit>): Objection[] {
  const groups = new Map<string, Objection>()
  const objectionOf = new Map<string, Objection>()
  const add = (
    place: readonly (string | null)[],
    visit: Visit,
    recordKey: string,
    found: Pick<Objection, 'name' | 'criterion' | 'detail'>
  ) => {
    const group = JSON.stringify([...place, visit.stageId, visit.member, visit.detector.key])
    const objection = groups.get(group) ?? {
      key: recordKey,
      detector: visit.detector,
      issues: run.issues,
      runId: run.runId,
      stageId: visit.stageId,
      member: visit.member,
      reports: [],
      dismissed: null,
      alsoPassed: false,
      evidence: null,
      ...found
    }
    objection.reports.push({ recordKey, at: visit.at, visit })
    objection.detail = found.detail
    groups.set(group, objection)
    objectionOf.set(recordKey, objection)
  }
  for (const record of run.records) {
    if (record.record === 'finding') {
      const visit = visits.get(record.review)
      if (visit) {
        const { findingId, criterion, detail } = record
        add(['finding', findingId], visit, record.key, { name: findingId, criterion, detail })
      }
    } else if (record.record === 'check') {
      const visit = visits.get(record.key)
      if (visit?.outcome === 'failed') {
        add(['check', visit.input ?? visit.key], visit, record.key, {
          name: visit.detector.id,
          criterion: null,
          detail: null
        })
      }
    }
  }
  for (const record of run.records) {
    const objection = record.record === 'resolution' ? objectionOf.get(record.finding) : undefined
    if (record.record === 'resolution' && objection?.reports.at(-1)?.recordKey === record.finding) {
      objection.dismissed = record.outcome === 'review-passed' ? null : record.outcome
    }
  }
  const objections = [...groups.values()]
  for (const objection of objections.filter(({ detector: { kind } }) => kind === 'check')) {
    const input = objection.reports[0]?.visit?.input ?? null
    objection.alsoPassed =
      input !== null &&
      [...visits.values()].some(
        (visit) =>
          visit.detector.key === objection.detector.key &&
          visit.input === input &&
          visit.outcome === 'passed'
      )
  }
  return objections
}

const isTrouble = (fact: string) => PROBLEM_FACTS.some((problem) => problem === fact)

/** What the pull request's own checks and the time after delivery brought up. */
function laterObjection({ observation, issues }: ObservedTrouble): Objection[] {
  const { id, fact, value, occurredAt, evidence } = observation
  const failedChecks = fact === 'checks' && value === 'failure'
  if (!failedChecks && !isTrouble(fact)) {
    return []
  }
  return [
    {
      key: id,
      detector: failedChecks
        ? detector('pull-request', 'pull-request-checks', null)
        : detector('delivery', 'after-delivery', null),
      issues,
      runId: null,
      stageId: null,
      member: null,
      name: failedChecks ? 'pull-request-checks' : fact,
      criterion: null,
      reports: [{ recordKey: id, at: occurredAt, visit: null }],
      dismissed: null,
      alsoPassed: false,
      detail: null,
      evidence
    }
  ]
}

export type VerificationHistory = { visits: Visit[]; objections: Objection[] }

export function verificationHistory(
  runs: readonly RunVerification[],
  troubles: readonly ObservedTrouble[]
): VerificationHistory {
  const byRun = runs.map((run) => {
    const visits = runVisits(run)
    return {
      visits,
      objections: runObjections(run, new Map(visits.map((visit) => [visit.key, visit])))
    }
  })
  return {
    visits: byRun.flatMap(({ visits }) => visits),
    objections: [
      ...byRun.flatMap(({ objections }) => objections),
      ...troubles.flatMap(laterObjection)
    ]
  }
}
