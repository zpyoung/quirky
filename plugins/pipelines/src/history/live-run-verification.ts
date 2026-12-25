import { z } from 'zod'
import type { MemberGateCheckResult } from '../engine/run-state'
import { sha256Hex, type PipelinesDb } from '../store/pipelines-db'
import { readRunPositions } from '../store/run-live-positions'
import type { LiveRunRecords } from './live-run-records'
import {
  liveVerificationSchema,
  type LiveCheck,
  type LiveVerification
} from './run-delivery-sources'
import { savedProof, standingCheckResults } from './stage-completion'

const savedRun = z.object({
  definition: z.object({
    stages: z.array(
      z.object({
        id: z.string(),
        gate: z.object({ kind: z.string(), check: z.string().optional() }),
        recheck: z.unknown().optional()
      })
    )
  }),
  state: z.object({
    stages: z.record(
      z.string(),
      z.object({
        passedBy: liveVerificationSchema.shape.passedBy.default(null),
        sessions: z.array(
          z.object({
            memberKey: z.string().nullable().default(null),
            role: z.string(),
            taintedAsAuthor: z.boolean().default(false),
            startedAt: z.string()
          })
        ),
        gateResults: z.array(
          z.object({
            memberKey: z.string(),
            hostId: z.string(),
            outcome: z.string(),
            reason: z.string(),
            inputFingerprint: z.string().nullable(),
            attempt: z.number(),
            round: z.number(),
            at: z.string()
          })
        ),
        attempts: z.number(),
        round: z.number(),
        rechecks: z
          .array(
            z.object({
              memberKey: z.string(),
              hostId: z.string(),
              outcome: z.string(),
              result: z.number().optional()
            })
          )
          .optional(),
        applicability: z
          .record(
            z.string(),
            z.object({ applicability: z.string(), at: z.string(), result: z.number().optional() })
          )
          .optional()
      })
    )
  }),
  startedAt: z.string()
})
type SavedCheck = Pick<
  MemberGateCheckResult,
  'memberKey' | 'hostId' | 'reason' | 'inputFingerprint' | 'attempt' | 'round' | 'at'
> & { outcome: string }

/** A member key can hold a workspace path. */
export function liveMemberId(runId: string, memberKey: string): string {
  return sha256Hex(`${runId}\0${memberKey}`).slice(0, 16)
}

function outcomeOf(
  { outcome, reason, inputFingerprint }: SavedCheck,
  proof: ReturnType<typeof savedProof>
): LiveCheck['outcome'] {
  if (outcome === 'failed' || outcome === 'skipped') {
    return outcome
  }
  // The engine sends a relayed pass to the owner, so it doesn't count as a verified one.
  const isProven = inputFingerprint !== null && reason !== 'reviewer_pass_relayed'
  if (outcome !== 'verified' || !isProven || proof === 'unknown') {
    return 'unverified'
  }
  return proof === 'stale' ? 'stale' : 'verified'
}

function liveCheck(
  runId: string,
  check: SavedCheck,
  proof: ReturnType<typeof savedProof>
): LiveCheck {
  const { memberKey, hostId, inputFingerprint, attempt, round, at } = check
  return {
    memberId: liveMemberId(runId, memberKey),
    hostId: hostId === 'local' ? hostId : liveMemberId(runId, hostId),
    outcome: outcomeOf(check, proof),
    attempt,
    round,
    digest: inputFingerprint,
    at
  }
}

type SavedStage = z.infer<typeof savedRun>['state']['stages'][string]

/** When the engine last confirmed each workspace for a stage that repeats its check. */
function confirmedAt({ definition, state }: z.infer<typeof savedRun>): ReadonlyMap<string, number> {
  const confirmed = new Map<string, number>()
  for (const { id, recheck } of definition.stages) {
    const saved = recheck ? Object.entries(state.stages[id]?.applicability ?? {}) : []
    for (const [memberKey, { applicability, at }] of saved) {
      if (applicability === 'applies') {
        confirmed.set(memberKey, Math.max(Date.parse(at), confirmed.get(memberKey) ?? -Infinity))
      }
    }
  }
  return confirmed
}

/** Work counts as confirmed once every checked workspace it may have changed has been. */
function hasNewerWork(
  { sessions, gateResults }: SavedStage,
  confirmed: ReadonlyMap<string, number>,
  checked: readonly string[]
): boolean {
  const newest = Math.max(-Infinity, ...gateResults.slice(-1).map(({ at }) => Date.parse(at)))
  const latest = Math.max(-Infinity, ...confirmed.values())
  return sessions.some(({ memberKey, role, taintedAsAuthor, startedAt }) => {
    const confirmations = checked
      .filter((key) => memberKey === null || key === memberKey)
      .map((key) => confirmed.get(key) ?? -Infinity)
    return (
      (role !== 'check' || taintedAsAuthor) &&
      Date.parse(startedAt) > Math.max(newest, Math.min(latest, ...confirmations))
    )
  })
}

/** What the engine said of each workspace, unless one with no result keeps the whole stage open. */
function proofOfEach(
  stage: Parameters<typeof savedProof>[0],
  { applicability = {} }: SavedStage,
  checks: readonly SavedCheck[]
): (check: SavedCheck) => ReturnType<typeof savedProof> {
  const isAnswered = Object.entries(applicability).every(
    ([key, entry]) =>
      entry.applicability === 'applies' || checks.some(({ memberKey }) => memberKey === key)
  )
  const ofStage = savedProof(stage, applicability)
  return ({ memberKey }) => {
    const own = applicability[memberKey]
    return own && isAnswered ? savedProof(stage, { [memberKey]: own }) : ofStage
  }
}

/** What each stage's gate found last, without commands, output or anything that names a place. */
export function readLiveVerification(
  store: PipelinesDb,
  projectKey: string,
  runId: string
): LiveRunRecords | null {
  const row = store.db
    .prepare(
      `SELECT definition_json AS definition, state_json AS state, started_at AS startedAt
       FROM runs WHERE project_key = ? AND run_id = ?`
    )
    .get(projectKey, runId)
  if (!row) {
    return null
  }
  const run = savedRun.parse({
    ...row,
    definition: JSON.parse(String(row.definition)),
    state: JSON.parse(String(row.state))
  })
  const { definition, state, startedAt } = run
  // History keeps neither digests nor who passed a stage, so only the run's position covers both.
  // It is also the revision of `run-status`, which shows whether two reads are of one commit.
  const { newest: revision } = readRunPositions(store.db, projectKey, runId, 'progress')
  const confirmed = confirmedAt(run)
  const checked = Object.values(state.stages)
    .flatMap((saved) => standingCheckResults(saved))
    .map(({ memberKey }) => memberKey)
  const records = definition.stages.flatMap(({ id, gate }, ordinal) => {
    const saved = state.stages[id]
    if (!saved) {
      return []
    }
    const checks = standingCheckResults(saved)
    const proofOf = proofOfEach({ gate }, saved, checks)
    const value: LiveVerification = {
      stageId: id,
      ordinal,
      check: gate.kind === 'reviewer' ? gate.kind : (gate.check ?? null),
      testsBaseline: gate.check === 'test-fails-now',
      passedBy: saved.passedBy,
      hasNewerWork: hasNewerWork(saved, confirmed, checked),
      checks: checks.map((check) => liveCheck(runId, check, proofOf(check)))
    }
    return [{ id: `stage.${ordinal}`, position: revision, value }]
  })
  return { revision, records, cost: null, startedAt }
}
