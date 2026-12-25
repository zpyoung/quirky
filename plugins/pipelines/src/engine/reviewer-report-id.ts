import { randomUUID } from 'node:crypto'
import type { ScopeStartWorkerRequest } from '../contracts/workstreams-scope-v1'
import type { PipelineStage } from '../domain/pipeline-schema'
import { stageUsesHandoffs } from '../domain/stage-sides'
import { sha256Hex } from '../store/pipelines-db'
import { AUTHOR_REPORTED } from '../gates/gate-member-results'
import type { OneOffMetadata, PipelineRunRecord, StageSessionRole, StageVerdict } from './run-state'
import type { PipelineRunStore } from './run-store'

/**
 * Stands for a reviewer's `handoffId` in every prompt that is saved, because other agents can read
 * those. At least as long as an ID, so putting the ID in never makes a prompt too long.
 */
export const HIDDEN_REPORT_ID = '[handoffId shown only to this session]'

/** Takes whole lines of a saved copy first, because an agent must get those as they were approved. */
const COPIED_LINE_OR_PLACE = /^\| .*$|\[handoffId shown only to this session\]/gm

/** Puts an ID in every place kept for it, and never in the text of an exact copy. */
export const withReportId = (prompt: string, reportId: string): string =>
  prompt.replace(COPIED_LINE_OR_PLACE, (found) => (found === HIDDEN_REPORT_ID ? reportId : found))

export const hasReportIdPlace = (prompt: string): boolean => withReportId(prompt, '') !== prompt

// No word boundaries: in JSON, an ID on a new line follows the "n" of its escape.
const REPORT_ID = /rvr_[0-9a-f]{32}/g

/** A session that is asked for a verdict. */
export function startsReviewer(stage: PipelineStage, role: StageSessionRole): boolean {
  return role === 'check' && stage.gate.kind === 'reviewer'
}

/**
 * Whether a reviewer gets an ID to record its verdict with. A one-off from an earlier release gives
 * none, because the host refuses a start it may already have made if its instructions change.
 */
export function givesReportId(
  { oneOff }: { oneOff?: Pick<OneOffMetadata, 'launchFence'> | null },
  stage: PipelineStage,
  role: StageSessionRole
): boolean {
  const isFromEarlierRelease = oneOff != null && !oneOff.launchFence && !stageUsesHandoffs(stage)
  return startsReviewer(stage, role) && !isFromEarlierRelease
}

/** What a run keeps of an ID: enough to recognize it, and useless for reporting. */
export function reportKey(reportId: string): string {
  return sha256Hex(reportId)
}

/**
 * The ID that takes the placeholder's place in what is sent, or null when the saved instructions have
 * none. Kept apart from the run, which tools answer with. The same start always gets the same ID.
 */
export function sentReportId(
  runs: PipelineRunStore,
  { projectKey, runId }: PipelineRunRecord,
  { operationId, role, prompt }: Pick<ScopeStartWorkerRequest, 'operationId' | 'role' | 'prompt'>,
  nowIso: string
): string | null {
  if (role !== 'check' || !hasReportIdPlace(prompt)) {
    return null
  }
  const kind = 'reviewer.report-id'
  const owner = sha256Hex(JSON.stringify([runId, operationId]))
  const saved = runs.getReceipt<string>(projectKey, owner, kind)?.result
  if (saved) {
    return saved
  }
  const reportId = `rvr_${randomUUID().replaceAll('-', '')}`
  runs.saveReceipt(projectKey, owner, kind, 'committed', {}, reportId, Date.parse(nowIso))
  return reportId
}

/** Drops an ID that an agent repeated in its own words. */
export function withoutReportIds(value: Record<string, unknown>): Record<string, unknown> {
  return JSON.parse(JSON.stringify(value).replace(REPORT_ID, 'hidden-handoff-id'))
}

/** Which launch reported, as the agent itself says. It is no proof of who the agent is. */
export function declaredReporter(
  run: PipelineRunRecord,
  stageId: string,
  declared: string
): Pick<StageVerdict, 'handoffId' | 'reporter'> {
  const key = reportKey(declared)
  const { sessions = [], startingHandoff } = run.stages[stageId] ?? {}
  const reviewer = sessions.find((session) => session.reportKey === key)
  if (reviewer) {
    return {
      ...(reviewer.handoff ? { handoffId: reviewer.handoff.id } : {}),
      reporter: { sessionId: reviewer.sessionId }
    }
  }
  if (startingHandoff?.reportKey === key) {
    // Its start was never confirmed. Once it is, the handoff still says a reviewer wrote this.
    return { handoffId: startingHandoff.id, reporter: { unresolved: 'start_not_confirmed' } }
  }
  if (startingHandoff?.id === declared && startingHandoff.role !== 'check') {
    return { handoffId: declared, reporter: { unresolved: AUTHOR_REPORTED } }
  }
  if (sessions.some(({ handoff, role }) => handoff?.id === declared && role !== 'check')) {
    return { handoffId: declared, reporter: { unresolved: AUTHOR_REPORTED } }
  }
  const isFromAnotherStage = Object.values(run.stages).some((stage) =>
    stage.sessions.some((session) => session.reportKey === key || session.handoff?.id === declared)
  )
  return {
    reporter: {
      unresolved: isFromAnotherStage ? 'handoff_id_of_another_stage' : 'handoff_id_unknown'
    }
  }
}
