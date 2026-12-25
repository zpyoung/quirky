import type { ExportedRunSummary } from '../contracts/pipelines-exports-v1'
import type {
  ExportedRunSummaryV2,
  ExportedStageDetailV2,
  RunsGetResultV2,
  RunsSnapshotResult
} from '../contracts/pipelines-exports-v2'
import type { AttemptRecord, EvidenceRecord, LaunchSnapshot } from '../contracts/replay-records-v2'
import type { PipelineRunStore } from '../engine/run-store'
import { exportStageChecksV1, type RunDetail } from '../history/run-history'
import { REPLAY_PAGE_BYTES } from './evidence-ledger'
import { chargeId } from './stage-records'

export function runSummaryV2(
  runs: PipelineRunStore,
  projectKey: string,
  run: ExportedRunSummary
): ExportedRunSummaryV2 {
  const snapshot = runs.replay.ledger.snapshot(projectKey, run.runId)
  return {
    ...run,
    ...('unknown' in snapshot
      ? { purpose: null, parentRunId: null, parentAttempt: null }
      : snapshot.lineage)
  }
}

type StageSlot = {
  stage: RunDetail['stages'][number]
  /** Null for the stage itself, so a stage without records is still sent. */
  record: object | null
  addTo: (part: ExportedStageDetailV2) => void
}

function stageSlots(stage: RunDetail['stages'][number], runId: string): StageSlot[] {
  const checks = exportStageChecksV1(stage.checks)
  const sessions = stage.sessions.map((session) => ({
    ...session,
    chargeId: chargeId(runId, stage.stageId, session.sessionId)
  }))
  return [
    { stage, record: null, addTo: () => {} },
    ...checks.map((record) => ({
      stage,
      record,
      addTo: (part: ExportedStageDetailV2) => void part.checks.push(record)
    })),
    ...sessions.map((record) => ({
      stage,
      record,
      addTo: (part: ExportedStageDetailV2) => void part.sessions.push(record)
    })),
    ...stage.decisions.map((record) => ({
      stage,
      record,
      addTo: (part: ExportedStageDetailV2) => void part.decisions.push(record)
    }))
  ]
}

/** Every record of every stage, cut into pages by size. The cursor counts records already sent. */
export function runDetailPageV2(
  runs: PipelineRunStore,
  projectKey: string,
  runId: string,
  cursor: string | undefined
): RunsGetResultV2 | null {
  const detail = runs.history.getRunDetail(projectKey, runId, Number.POSITIVE_INFINITY)
  if (!detail) {
    return null
  }
  const start = cursor === undefined ? 0 : Number(/^at_(\d{1,9})$/.exec(cursor)?.[1] ?? Number.NaN)
  const slots = detail.stages.flatMap((stage) => stageSlots(stage, runId))
  if (Number.isNaN(start) || start > slots.length) {
    throw new Error('cursor_expired')
  }
  const stages: ExportedStageDetailV2[] = []
  let bytes = 0
  let at = start
  for (; at < slots.length; at += 1) {
    const { stage, record, addTo } = slots[at]!
    const last = stages.at(-1)
    const open = last?.stageId === stage.stageId ? last : null
    const part = open ?? {
      ...stage,
      continued: record !== null,
      checks: [],
      sessions: [],
      decisions: []
    }
    const size = Buffer.byteLength(JSON.stringify(open ? record : [part, record]))
    if (at > start && bytes + size > REPLAY_PAGE_BYTES) {
      break
    }
    bytes += size
    if (!open) {
      stages.push(part)
    }
    addTo(part)
  }
  return {
    run: runSummaryV2(runs, projectKey, detail.run),
    stages,
    cursor: at < slots.length ? `at_${at}` : null
  }
}

const PARTS_THE_HOST_CANT_REPORT = [
  ['provider', ({ provider }: AttemptRecord) => provider],
  ['runtime', ({ runtime }: AttemptRecord) => runtime],
  ['tools', ({ tools }: AttemptRecord) => tools],
  ['model', ({ model }: AttemptRecord) => model],
  ['checkpoint', ({ checkpoint }: AttemptRecord) => checkpoint],
  ['skill-revision', ({ skill }: AttemptRecord) => skill?.revision ?? '']
] as const

/** The launch snapshot, where each member ended up, and what stands in the way of a repeat. */
export function runSnapshotV2(
  runs: PipelineRunStore,
  projectKey: string,
  runId: string
): RunsSnapshotResult | null {
  if (!runs.getRun(projectKey, runId)) {
    return null
  }
  const { ledger, artifacts } = runs.replay
  const snapshot = ledger.snapshot(projectKey, runId)
  const records = ledger.records(projectKey, runId)
  const missing = new Map<string, { part: string; reason: string; count: number }>()
  const note = (part: string, reason: string) => {
    const entry = missing.get(`${part}:${reason}`) ?? { part, reason, count: 0 }
    missing.set(`${part}:${reason}`, { ...entry, count: entry.count + 1 })
  }

  if ('unknown' in snapshot) {
    note('launch-snapshot', snapshot.unknown)
  }
  for (const { artifact, reason } of artifacts.availability(projectKey, runId)) {
    if (reason !== null) {
      note(artifact.kind, reason)
    } else if (artifact.redacted) {
      note(artifact.kind, 'redacted')
    }
  }
  noteAttempts(records, note)
  for (const record of records) {
    if (record.record === 'unreadable') {
      note('record', record.reason)
    }
    if (record.record === 'output' && record.changes === 'uncommitted') {
      note('output', 'uncommitted_changes')
    }
    if (record.record === 'output' && record.diff !== null && 'unknown' in record.diff) {
      note('diff', record.diff.unknown)
    }
  }
  return {
    runId,
    snapshot,
    members: 'unknown' in snapshot ? [] : finalMembers(snapshot, records),
    replay: { exact: missing.size === 0, missing: [...missing.values()].slice(0, 100) }
  }
}

function noteAttempts(
  records: readonly EvidenceRecord[],
  note: (part: string, reason: string) => void
): void {
  const attempts = records.filter((record): record is AttemptRecord => record.record === 'attempt')
  const launches = records.filter((record) => record.record === 'launch')
  const launched = new Set(launches.map(({ attemptKey }) => attemptKey))
  if (attempts.length === 0) {
    // A workstream's coordinator starts its own agents, and Pipelines never sees what they were told.
    note('attempts', launches.length > 0 ? 'recorded_before_attempts' : 'started_outside_pipelines')
  }
  for (const attempt of attempts) {
    for (const [part, read] of PARTS_THE_HOST_CANT_REPORT) {
      const value = read(attempt)
      if (typeof value === 'object' && 'unknown' in value) {
        note(part, value.unknown)
      }
    }
    for (const { content } of attempt.resources) {
      if (content.state !== 'retained') {
        note('resource', content.state)
      }
    }
    if (!launched.has(attempt.key)) {
      note('attempts', 'start_not_confirmed')
    }
  }
}

function finalMembers(snapshot: LaunchSnapshot, records: readonly EvidenceRecord[]) {
  return snapshot.members.map(({ key }) => {
    const own = records.filter((record) => 'member' in record && record.member.key === key)
    // Only the last hand-over counts: an earlier commit is not where the member ended up.
    const output = own.findLast((record) => record.record === 'output')
    const check = own.findLast((record) => record.record === 'check' && record.review !== null)
    return {
      key,
      finalCommit:
        output?.record === 'output' ? output.head : { unknown: 'workspace_not_observed' },
      review: check?.record === 'check' ? check.review : null
    }
  })
}
