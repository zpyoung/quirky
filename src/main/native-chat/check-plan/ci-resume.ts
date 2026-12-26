// The Pi-Bolt follow-up to a late CI result: a chat whose turn ended while its checks were still
// running goes idle, and this decides whether the result that lands later may wake it. It starts
// no watcher of its own: the observer's CI read is the only read, and this runs when that read
// lands; at the moment of waking it reads CI once more to confirm, so a cached failure from an
// older attempt or an unavailable read never resumes the chat. Watching never starts a run,
// pushes code or opens anything; the one continuation it can start is the correction the chat's
// own allowance still holds.

import type { CheckExpectation } from '../../../packages/plugin-sdk/check-results'
import type { ChatReviewLink } from '../../../shared/native-chat-review'
import type { StructuredAgentSessionLogger } from '../agent-session-wire/structured-agent-session-logger'
import type { CheckCorrections, CheckPlanJournal } from './check-corrections'
import type { CiWatch, CheckPlanRecords, StoredCheck } from './check-plan-records'
import type { CheckPlanService } from './check-plan-service'
import type { JudgedChecks } from './check-verdicts'
import { digestOf } from './check-policy'
import { latestUserRequest, type UserRequest } from './correction-request'
import { policyInForce, readPolicyText } from './policy-in-force'
import { commitCheckInput, workspaceCommit } from './workspace-check-input'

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

function waitingForPerson(journal: CheckPlanJournal): boolean {
  return (
    journal.pendingSubmissions().length > 0 ||
    journal.queuedMessages.list().some(({ state }) => state === 'waiting')
  )
}

/** Whether this record was written by the confirmation read at `since`, not cached from before. */
function confirmedAt(record: StoredCheck, since: number): boolean {
  return Date.parse(record.result.observedAt) >= since - 5_000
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
    const since = this.now()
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
      await this.redeliver(sessionId, watch, request, journal, review, since)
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
    await this.deps.service.readCi(sessionId, review, watch.commit)
    watch = this.rebind(sessionId, watch)
    const judged = await this.deps.service.judge(sessionId)
    if (!judged) {
      return
    }
    const failures = this.ciFailures(watch, judged)
    if (failures.length === 0) {
      if (this.settled(watch, judged) && this.allConfirmed(sessionId, watch, since)) {
        records.saveCiWatch(sessionId, { ...watch, state: 'closed', reason: 'settled' })
      }
      return
    }
    if (!failures.every((failure) => confirmedAt(failure.recorded, since))) {
      // The confirmation read could not be made (CI unavailable): a cached failure holds.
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

  /** A correction claimed before a restart: send it only if everything it was claimed for still holds. */
  private async redeliver(
    sessionId: string,
    watch: CiWatch,
    request: UserRequest,
    journal: CheckPlanJournal,
    review: ChatReviewLink,
    since: number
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
    await this.deps.service.readCi(sessionId, review, watch.commit)
    watch = this.rebind(sessionId, watch)
    const judged = await this.deps.service.judge(sessionId)
    if (!judged) {
      return
    }
    const failures = this.ciFailures(watch, judged)
    if (failures.length === 0) {
      if (this.settled(watch, judged) && this.allConfirmed(sessionId, watch, since)) {
        this.settleUndelivered(sessionId, watch, 'evidence_changed')
      }
      return
    }
    if (!failures.every((failure) => confirmedAt(failure.recorded, since))) {
      return
    }
    await this.deliver(sessionId, watch, journal)
  }

  /** The claimed correction will not be sent; settle it spent so nothing asks twice. */
  private settleUndelivered(sessionId: string, watch: CiWatch, reason: string): void {
    if (watch.operationId) {
      this.deps.corrections.settle(sessionId, watch.operationId, 'not-continued')
    }
    this.deps.records.saveCiWatch(sessionId, { ...watch, state: 'delivered', reason })
    this.deps.recheck?.(sessionId)
  }

  /** Sends the claimed correction after a last look at the chat, then settles what became of it. */
  private async deliver(
    sessionId: string,
    watch: CiWatch,
    journal: CheckPlanJournal
  ): Promise<void> {
    const { records, corrections } = this.deps
    if (!watch.operationId || !watch.message) {
      return
    }
    const request = latestUserRequest(journal, records.correctionIds(sessionId), this.now())
    if (!request || request.id !== watch.requestId || request.turn.state !== 'completed') {
      this.settleUndelivered(sessionId, watch, 'superseded')
      return
    }
    if (waitingForPerson(journal)) {
      return
    }
    const outcome = await this.deps.sendTurn({
      sessionId,
      text: watch.message,
      clientOperationId: sendOperationId(watch)
    })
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

  /** Latest evidence rebinds the watch: a rerun is the current attempt, and only it may continue. */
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

  /** Every watched check's record was written by the confirmation read, not cached from before. */
  private allConfirmed(sessionId: string, watch: CiWatch, since: number): boolean {
    return watch.checks.every(({ checkId }) => {
      const record = this.record(sessionId, watch.commit, checkId)
      return record === undefined || confirmedAt(record, since)
    })
  }

  private record(sessionId: string, commit: string, checkId: string): StoredCheck | undefined {
    return this.deps.records
      .results(sessionId)
      .find(({ id }) => id === ciRecordId(commit, checkId))
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }
}
