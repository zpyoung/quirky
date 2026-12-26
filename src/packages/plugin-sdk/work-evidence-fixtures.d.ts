import type { WorkClaim, WorkEvidenceRecord, WorkTrace } from './work-evidence.js'

/** 2026-08-01T10:00:00Z, when the first of the fixtures starts. */
export const WORK_EVIDENCE_START: number

/** All of `checks` at one status on `input`, claimed `at` minutes after the start. */
export function workClaim(
  id: string,
  at: number,
  status?: WorkClaim['standings'][number]['status'],
  input?: string
): WorkClaim

/** A whole trace of one attempt that a provider charged `micros` US dollars for. */
export function workTrace(
  attempt: string,
  micros: number
): Extract<WorkTrace, { collection: string }>

/** A chat with one attempt that ended well, unless `changes` says something else. */
export function workChat(
  sessionId: string,
  changes?: Partial<Omit<WorkEvidenceRecord, 'run'>> & { run?: Partial<WorkEvidenceRecord['run']> }
): WorkEvidenceRecord

/** One try at a benchmark task. Every try of the same repetition has the same `task`. */
export function workBenchmarkTry(
  id: string,
  startedAt: number,
  verdict: 'passed' | 'failed' | 'interrupted',
  micros: number
): WorkEvidenceRecord

/** What a host exports, by what the case is about. A producer and a consumer both read all of them. */
export const WORK_EVIDENCE_FIXTURES: {
  /** A chat of its own, whose work was verified and never delivered as far as anyone knows. */
  standaloneChat: WorkEvidenceRecord
  /** Its agent died before it claimed anything. */
  interruptedAttempt: WorkEvidenceRecord
  /** A chat that a pipeline started next, which finished the work. */
  replacementAttempt: WorkEvidenceRecord
  /** A chat whose agent lost its conversation and went on in a new one, which claimed the work. */
  replacedConversation: WorkEvidenceRecord
  /** A chat that opened a pull request on which CI passed. */
  openedPullRequest: WorkEvidenceRecord
  /** A specialist that `standaloneChat` handed a part of its work, by what its agent said it cost. */
  delegatedSpecialist: WorkEvidenceRecord
  /** The chat in which a person had the request of `interruptedAttempt` started over. */
  freshlyStartedChat: WorkEvidenceRecord
  /** The first try ended early and the second one passed. */
  retriedBenchmark: [WorkEvidenceRecord, WorkEvidenceRecord]
}
