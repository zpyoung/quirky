import type {
  RecheckExportRecord,
  RecheckRecord,
  RunsRechecksResult
} from '../contracts/pipelines-rechecks-v1'
import type { EvidenceRecord } from '../contracts/replay-records-v2'
import { pipelineUsesRechecks } from '../domain/pipeline-schema'
import type { PipelineRunRecord, StageRecheck } from '../engine/run-state'
import { sha256Hex } from '../store/pipelines-db'
import { REPLAY_PAGE_BYTES } from './evidence-ledger'
import { recheckFindings, requirementRecords } from './requirement-proof'
import { checkKey } from './stage-records'

export const UNTRACKED = 'untracked'

/** What each attempt really inherited, by its key. */
export function strategyByAttempt(records: readonly EvidenceRecord[]): Map<string, string> {
  return new Map(
    records.flatMap((record) =>
      record.record === 'attempt' ? [[record.key, record.policy.effective] as const] : []
    )
  )
}

export function repairStrategy(
  repairs: readonly string[],
  strategies: ReadonlyMap<string, string>
): string {
  return strategies.get(repairs.at(-1) ?? '') ?? UNTRACKED
}

/** A check that a restart cut short is still saved as running, and its stage may never check again. */
function outcomeNow(run: PipelineRunRecord, { outcome, neededBy }: StageRecheck) {
  const isChecking =
    run.status === 'running' && run.stages[neededBy.stageId]?.status === 'checking-gate'
  return outcome === 'running' && !isChecking ? 'interrupted' : outcome
}

export function recheckRecords(
  run: PipelineRunRecord,
  evidence: readonly EvidenceRecord[]
): RecheckRecord[] {
  const strategies = strategyByAttempt(evidence)
  return run.definition.stages
    .flatMap(({ id }) =>
      (run.stages[id]?.rechecks ?? []).map((recheck): RecheckRecord => ({
        record: 'recheck',
        key: recheck.id,
        stageId: id,
        member: { key: recheck.memberKey, host: recheck.hostId },
        neededBy: recheck.neededBy,
        reasons: recheck.reasons.slice(0, 32),
        from: recheck.from,
        to: recheck.to,
        repairs: recheck.repairs,
        strategy: recheck.keptSession ? 'continue' : repairStrategy(recheck.repairs, strategies),
        requirements: recheck.requirements ?? null,
        outcome: outcomeNow(run, recheck),
        checkKey: recheck.result === undefined ? null : checkKey(run.runId, id, recheck.result),
        startedAt: recheck.startedAt,
        finishedAt: recheck.finishedAt,
        elapsedMs: recheck.outcome === 'reused' ? 0 : (recheck.elapsedMs ?? null),
        runnerMs: recheck.outcome === 'reused' ? 0 : (recheck.runnerMs ?? null)
      }))
    )
    .sort((a, b) => (a.startedAt < b.startedAt ? -1 : a.startedAt > b.startedAt ? 1 : 0))
}

/** Rechecks, requirement states and findings of a run that asks for rechecks; none for any other. */
export function runRecheckRecords(
  run: PipelineRunRecord,
  evidence: readonly EvidenceRecord[]
): RecheckExportRecord[] {
  return pipelineUsesRechecks(run.definition)
    ? [...recheckRecords(run, evidence), ...requirementRecords(run), ...recheckFindings(run)]
    : []
}

const SHOWN_IN_PANEL = 50

/** The newest rechecks and where each requirement stands; empty for a run that asks for neither. */
export function recheckSummary(run: PipelineRunRecord, evidence: () => readonly EvidenceRecord[]) {
  return pipelineUsesRechecks(run.definition)
    ? {
        rechecks: recheckRecords(run, evidence()).slice(-SHOWN_IN_PANEL),
        requirements: requirementRecords(run).map(({ id, state }) => ({ id, state }))
      }
    : {}
}

export function recheckPage(
  run: PipelineRunRecord,
  evidence: readonly EvidenceRecord[],
  cursor: string | undefined
): RunsRechecksResult {
  const all = runRecheckRecords(run, evidence)
  const version = sha256Hex(JSON.stringify(all)).slice(0, 16)
  const [seen, start = '0'] = cursor?.split(':') ?? [version]
  const from = /^\d{1,9}$/.test(start) ? Number(start) : -1
  if (seen !== version || from < 0 || from > all.length) {
    throw new Error('cursor_expired')
  }
  let at = from
  for (let bytes = 0; at < all.length; at += 1) {
    bytes += Buffer.byteLength(JSON.stringify(all[at]), 'utf8')
    if (at > from && bytes > REPLAY_PAGE_BYTES) {
      break
    }
  }
  return {
    runId: run.runId,
    enabled: pipelineUsesRechecks(run.definition),
    records: all.slice(from, at),
    cursor: at < all.length ? `${version}:${at}` : null
  }
}
