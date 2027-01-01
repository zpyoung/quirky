// The Pi-Bolt follow-up to a late CI result: a chat whose turn ended while its checks were still
// running goes idle, and this decides whether the result that lands later may wake it. It starts
// no watcher of its own: the observer's CI read is the only read, and this runs when that read
// lands; at the moment of waking it reads CI once more and accepts only the records that exact
// read wrote, so a cached failure from an older attempt or an unavailable read never resumes
// the chat. A correction claimed before a restart is resent only if the fresh evidence is still
// the very failure it was claimed for: same check, run, check-run, attempt and input. Watching
// never starts a run, pushes code or opens anything; the one continuation it can start is the
// correction the chat's own allowance holds.

import type { CheckExpectation } from '../../../packages/plugin-sdk/check-results'
import type { ChatReviewLink } from '../../../shared/native-chat-review'
import type { StructuredAgentSessionLogger } from '../agent-session-wire/structured-agent-session-logger'
import type { CheckCorrections, CheckPlanJournal } from './check-corrections'
import type { CiWatch, CheckPlanRecords, StoredCheck } from './check-plan-records'
import type { CheckPlanService } from './check-plan-service'
import type { JudgedChecks, StandingFailure } from './check-verdicts'
import { digestOf, policyInForce } from './check-policy'
import { latestUserRequest, type UserRequest } from './correction-request'
import { readPolicyText } from './policy-in-force'
import { commitCheckInput, readWorkspaceCheckInput, workspaceCommit } from './workspace-check-input'

export type CiResumeOutcome = 'sent' | 'queued' | 'refused'

/** Sends the correction into the chat. The id is stable per correction, so a resend after a
 *  restart replays the host's recorded answer instead of sending a second message. */
export type CiResumeSend = (input: {
  sessionId: string
  text: string
  clientOperationId: string
}) => Promise<CiResumeOutcome>

type CiResumeDeps = {
  records: CheckPlanRecords
  service: Pick<CheckPlanService, 'judge' | 'readCi'>
  /** Where the chat's agent runs; null when this host has no directory for it. */
  directory: (sessionId: string) => Promise<string | null>
  member: (sessionId: string) => CheckExpectation['member'] | null
  corrections: Pick<CheckCorrections, 'decide' | 'settle'>
  journal: (sessionId: string) => CheckPlanJournal | null
  sendTurn: CiResumeSend
  /** Whether this chat's person turned the check-correction module on; no answer, no wake. */
  correctionTurnedOn: (sessionId: string) => boolean
  /** Whether owners outside this chat still owe a decision on its changes; a held chat stays held. */
  held: (sessionId: string) => Promise<boolean>
  recheck?: (sessionId: string) => void
  logger: StructuredAgentSessionLogger
  now?: () => number
}

const ciRecordId = (commit: string, checkId: string) => `ci:${commit}:${checkId}`

/** A stable host operation id for one correction's message: the same on every resend. */
function sendOperationId(watch: CiWatch): string {
  const stamp = String(Math.trunc(watch.openedAt)).slice(-13).padStart(13, '0')
  return `${stamp}-${digestOf([watch.operationId]).slice(0, 32)}`
}

export function waitingForPerson(journal: CheckPlanJournal): boolean {
  return (
    journal.pendingSubmissions().length > 0 ||
    journal.queuedMessages.list().some(({ state }) => state === 'waiting')
  )
}

/** Whether this judged record is one the confirmation read just wrote, identity included. */
function justWritten(record: StoredCheck, written: readonly StoredCheck[]): boolean {
  return written.some(
    (seen) =>
      seen.id === record.id &&
      seen.result.attempt === record.result.attempt &&
      seen.result.status === record.result.status &&
      seen.result.observedAt === record.result.observedAt &&
      (seen.ciRun?.runId ?? null) === (record.ciRun?.runId ?? null) &&
      (seen.ciRun?.checkRunId ?? null) === (record.ciRun?.checkRunId ?? null)
  )
}

/** The identity a failure was claimed under, as check-corrections keys it. */
function failureKey(failure: StandingFailure<StoredCheck>): string {
  return digestOf([failure.check.id, failure.recorded.result.input])
}

export class CiResume {
  private readonly tails = new Map<string, Promise<void>>()

  constructor(private readonly deps: CiResumeDeps) {}

  /** One CI read landed for this chat. Serialized per chat, so duplicate wakes queue behind the first. */
  observe(sessionId: string, review: ChatReviewLink): Promise<void> {
    const tail = this.tails.get(sessionId) ?? Promise.resolve()
    const next = tail
      .then(() => this.reconcile(sessionId, review))
      .catch((error: unknown) => {
        this.deps.logger.warn('resuming a chat from a late CI result failed', {
          scope: 'check-plan-ci-resume',
          sessionId,
          error
        })
      })
    this.tails.set(sessionId, next)
    void next.finally(() => {
      if (this.tails.get(sessionId) === next) {
        this.tails.delete(sessionId)
      }
    })
    return next
  }

  private async reconcile(sessionId: string, review: ChatReviewLink): Promise<void> {
    const { records } = this.deps
    if (!this.deps.correctionTurnedOn(sessionId)) {
      return
    }
    const journal = this.deps.journal(sessionId)
    if (!journal) {
      return
    }
    const ctx = await this.context(sessionId)
    if (!ctx) {
      return
    }
    const request = latestUserRequest(journal, records.correctionIds(sessionId), this.now())
    if (!request) {
      return
    }
    let watch = records.ciWatch(sessionId)
    if (
      watch &&
      (watch.commit !== ctx.commit ||
        watch.host !== ctx.host ||
        watch.requestId !== request.id ||
        watch.review.provider !== review.provider ||
        watch.review.url !== review.url ||
        watch.inputDigest !== digestOf(ctx.input))
    ) {
      if (watch.state === 'delivering') {
        this.settleUndelivered(sessionId, watch, 'superseded')
      }
      watch = null
    }
    if (watch?.state === 'delivering') {
      await this.redeliver(sessionId, watch, request, journal, review)
      return
    }
    if (request.turn.state !== 'completed') {
      // Still running or stopped by the person: a late result changes nothing.
      return
    }
    watch ??= {
      commit: ctx.commit,
      host: ctx.host,
      review: { provider: review.provider, url: review.url },
      requestId: request.id,
      inputDigest: digestOf(ctx.input),
      checks: ctx.checks.map(({ id }) => this.boundCheck(sessionId, ctx.commit, id)),
      state: 'following',
      operationId: null,
      message: null,
      reason: null,
      openedAt: this.now()
    }
    if (watch.state === 'delivered' || watch.state === 'closed') {
      return
    }
    records.saveCiWatch(sessionId, watch)
    if (await this.deps.held(sessionId)) {
      // Owners outside this chat still owe a decision: the watch follows, nothing is sent, and
      // the recheck their answer triggers judges this again.
      return
    }
    const written = await this.deps.service.readCi(sessionId, review, watch.commit)
    watch = this.rebind(sessionId, watch)
    const judged = await this.deps.service.judge(sessionId)
    if (!judged) {
      return
    }
    const failures = this.ciFailures(watch, judged)
    if (failures.length === 0) {
      if (this.settled(watch, judged) && this.allJustWritten(watch, written)) {
        records.saveCiWatch(sessionId, { ...watch, state: 'closed', reason: 'settled' })
      }
      return
    }
    if (!failures.every((failure) => justWritten(failure.recorded, written))) {
      // The confirmation read wrote no such failure (CI unavailable or moved on): a cached
      // failure from before it holds, however recent it looks.
      return
    }
    const decision = await this.deps.corrections.decide(sessionId, {
      source: 'late-ci',
      turnId: null,
      calls: [],
      stop: new AbortController().signal,
      messageTakenAt: null,
      messageWaiting: () => waitingForPerson(journal)
    })
    if (decision.action === 'finish') {
      // Busy, gone or still pending may pass: the next read judges again. Everything else has
      // spent or refused this watch for good, so a duplicate wake cannot ask twice.
      if (!['waiting', 'nothing-failed', 'busy', 'unavailable'].includes(decision.reason)) {
        records.saveCiWatch(sessionId, {
          ...watch,
          state: 'delivered',
          reason: decision.reason,
          operationId: decision.operationId
        })
      }
      return
    }
    watch = {
      ...watch,
      state: 'delivering',
      operationId: decision.operationId,
      message: decision.message
    }
    records.saveCiWatch(sessionId, watch)
    await this.deliver(sessionId, watch, journal)
  }

  /** A correction claimed before a restart: send it only if the fresh evidence is still the failure it was claimed for. */
  private async redeliver(
    sessionId: string,
    watch: CiWatch,
    request: UserRequest,
    journal: CheckPlanJournal,
    review: ChatReviewLink
  ): Promise<void> {
    if (request.turn.state === 'interrupted') {
      this.settleUndelivered(sessionId, watch, 'stopped')
      return
    }
    if (request.turn.state !== 'completed' || waitingForPerson(journal)) {
      return
    }
    if (await this.deps.held(sessionId)) {
      return
    }
    const written = await this.deps.service.readCi(sessionId, review, watch.commit)
    const judged = await this.deps.service.judge(sessionId)
    if (!judged) {
      return
    }
    const failures = this.ciFailures(watch, judged)
    if (failures.length === 0) {
      if (this.settled(watch, judged) && this.allJustWritten(watch, written)) {
        this.settleUndelivered(sessionId, watch, 'evidence_changed')
      }
      return
    }
    if (!failures.every((failure) => justWritten(failure.recorded, written))) {
      return
    }
    if (!this.sameAttempt(watch, failures) || !this.sameFailures(sessionId, watch, failures)) {
      // A rerun on the same commit, or a different failure: the saved message was written for
      // the attempt it was claimed on, and must not be sent for this one.
      this.settleUndelivered(sessionId, watch, 'attempt_superseded')
      return
    }
    await this.deliver(sessionId, watch, journal)
  }

  /** Whether each fresh failure carries exactly the bound run, check-run and attempt of its check. */
  private sameAttempt(watch: CiWatch, failures: StandingFailure<StoredCheck>[]): boolean {
    return failures.every((failure) => {
      const bound = watch.checks.find(({ checkId }) => checkId === failure.check.id)
      if (!bound || bound.attempt !== failure.recorded.result.attempt) {
        return false
      }
      const seen = failure.recorded.ciRun
      return (
        bound.runId === (seen?.runId ?? null) && bound.checkRunId === (seen?.checkRunId ?? null)
      )
    })
  }

  /** Whether every fresh failure was among the failures the saved correction was claimed for. */
  private sameFailures(
    sessionId: string,
    watch: CiWatch,
    failures: StandingFailure<StoredCheck>[]
  ): boolean {
    const claimed = this.deps.records
      .corrections(sessionId)
      .find(({ operationId }) => operationId === watch.operationId)
    return (
      claimed !== undefined &&
      failures.every((failure) => claimed.failures.includes(failureKey(failure)))
    )
  }

  /** The claimed correction will not be sent; settle it spent so nothing asks twice. */
  private settleUndelivered(sessionId: string, watch: CiWatch, reason: string): void {
    if (watch.operationId) {
      this.deps.corrections.settle(sessionId, watch.operationId, 'not-continued')
    }
    this.deps.records.saveCiWatch(sessionId, { ...watch, state: 'delivered', reason })
    this.deps.recheck?.(sessionId)
  }

  /** Sends the claimed correction after a last look at the chat and its files, then settles what became of it. */
  private async deliver(
    sessionId: string,
    watch: CiWatch,
    journal: CheckPlanJournal
  ): Promise<void> {
    const { records, corrections } = this.deps
    if (!watch.operationId || !watch.message) {
      return
    }
    const stillOurs = (): boolean => {
      const request = latestUserRequest(journal, records.correctionIds(sessionId), this.now())
      return (
        request !== null &&
        request.id === watch.requestId &&
        request.turn.state === 'completed' &&
        !waitingForPerson(journal)
      )
    }
    if (!stillOurs()) {
      this.settleUndelivered(sessionId, watch, 'superseded')
      return
    }
    const directory = await this.deps.directory(sessionId)
    if (directory === null) {
      return
    }
    // Files edited since the evidence was judged (including during the confirmation read)
    // are not the files CI failed on.
    const read = await readWorkspaceCheckInput(directory)
    if (digestOf(read.input) !== watch.inputDigest) {
      this.settleUndelivered(sessionId, watch, 'input_changed')
      return
    }
    // The file read took time: HEAD, the newest request and any waiting message are judged
    // again after it, so a same-tree new commit or a message that arrived meanwhile holds.
    if (!stillOurs() || (await workspaceCommit(directory)) !== watch.commit) {
      this.settleUndelivered(sessionId, watch, 'superseded')
      return
    }
    const clientOperationId = sendOperationId(watch)
    records.carryCorrectionIn(sessionId, watch.operationId, clientOperationId)
    const outcome = await this.deps.sendTurn({ sessionId, text: watch.message, clientOperationId })
    const progress =
      outcome === 'sent' ? 'started' : outcome === 'queued' ? 'overtaken' : 'not-continued'
    corrections.settle(sessionId, watch.operationId, progress)
    records.saveCiWatch(sessionId, {
      ...watch,
      state: 'delivered',
      reason: progress === 'started' ? null : progress
    })
    this.deps.recheck?.(sessionId)
  }

  /** What a late result must match: the commit at HEAD, its tree input, the owning host and CI's checks. */
  private async context(sessionId: string) {
    const { records } = this.deps
    const directory = await this.deps.directory(sessionId)
    const stored = records.plan(sessionId)
    if (directory === null || !stored) {
      return null
    }
    const { policy } = policyInForce(stored.baseline.policyText, await readPolicyText(directory))
    const checks = (policy?.checks ?? []).filter(({ ci }) => ci)
    const host = this.deps.member(sessionId)?.host
    if (checks.length === 0 || !host) {
      return null
    }
    const commit = await workspaceCommit(directory)
    const input = commit && (await commitCheckInput(directory, commit))
    return input ? { commit, input, host, checks } : null
  }

  private boundCheck(sessionId: string, commit: string, checkId: string) {
    const record = this.record(sessionId, commit, checkId)
    return {
      checkId,
      runId: record?.ciRun?.runId ?? null,
      checkRunId: record?.ciRun?.checkRunId ?? null,
      attempt: record?.result.attempt ?? 0
    }
  }

  /** Latest evidence rebinds a following watch: a rerun is the current attempt, and only it may be claimed for. */
  private rebind(sessionId: string, watch: CiWatch): CiWatch {
    const checks = watch.checks.map((bound) => ({
      ...bound,
      ...this.boundCheck(sessionId, watch.commit, bound.checkId)
    }))
    const changed = checks.some(
      (bound, at) =>
        bound.runId !== watch.checks[at]?.runId ||
        bound.checkRunId !== watch.checks[at]?.checkRunId ||
        bound.attempt !== watch.checks[at]?.attempt
    )
    if (!changed) {
      return watch
    }
    const rebound = { ...watch, checks }
    this.deps.records.saveCiWatch(sessionId, rebound)
    return rebound
  }

  /** Standing failures that are CI's, on this watch's commit and checks. */
  private ciFailures(watch: CiWatch, judged: JudgedChecks<StoredCheck>) {
    return judged.failures.filter(
      (failure) =>
        failure.recorded.id.startsWith(`ci:${watch.commit}:`) &&
        watch.checks.some(({ checkId }) => checkId === failure.check.id)
    )
  }

  /** Every watched check ended passed, skipped or canceled in this judgement. */
  private settled(watch: CiWatch, judged: JudgedChecks<StoredCheck>): boolean {
    return watch.checks.every(({ checkId }) => {
      const status = judged.checklist.items.find((item) => item.id === `check:${checkId}`)?.status
      return status === 'passed' || status === 'skipped' || status === 'canceled'
    })
  }

  /** Every watched check has a record this exact read wrote; a missing one is not confirmation. */
  private allJustWritten(watch: CiWatch, written: readonly StoredCheck[]): boolean {
    return watch.checks.every(({ checkId }) =>
      written.some((seen) => seen.id === ciRecordId(watch.commit, checkId))
    )
  }

  private record(sessionId: string, commit: string, checkId: string): StoredCheck | undefined {
    return this.deps.records.results(sessionId).find(({ id }) => id === ciRecordId(commit, checkId))
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }
}
