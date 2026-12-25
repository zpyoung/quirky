// One Quirky chat on a Mercury session: attached and policy-bound on the client's live connection,
// fed by that connection's events, and reconciled from durable receipts whenever the connection or
// owner changes. A send is recorded before it leaves and goes out again, under its own submission
// id, only if it never left this process.

import {
  MercuryChatUnavailableError,
  type MercuryBindPlan,
  type MercuryChatAvailability,
  type MercuryChatHost,
  type MercuryChatViewer,
  type MercuryLive,
  type MercurySubmitOutcome
} from './mercury-chat-contract'
import { MercuryChatContextRefresh } from './mercury-chat-context-refresh'
import { MercuryChatGrantFence } from './mercury-chat-grant-fence'
import { bindMercuryChatPolicy } from './mercury-chat-policy'
import {
  MercuryChatProjection,
  type MercuryChatItem,
  type MercuryChatUpdate,
  type MercuryCursor,
  type MercuryOpenPrompt,
  type MercuryReceipt
} from './mercury-chat-projection'
import {
  answerMercuryClarification,
  respondToMercuryApproval,
  type MercuryAnswerChat
} from './mercury-chat-answers'
import { MercuryChatRecordKeeper, readMercuryResume } from './mercury-chat-record'
import { statusRow } from './mercury-chat-rows'
import {
  isActiveAdmission,
  MercuryChatSubmissions,
  RECEIPT_NOT_RETAINED
} from './mercury-chat-submissions'
import { MercuryChatView } from './mercury-chat-view'
import { readMercuryPolicyReport, type MercuryPolicyDocument } from './mercury-execution-policy'
import { MercuryRpcError, type MercuryEvent } from './mercury-native-connection'
import {
  trimAdmissions,
  type MercuryStoredAdmission,
  type MercuryStoredSession
} from './mercury-session-store'

export {
  MercuryChatUnavailableError,
  MercuryStalePromptError,
  type MercuryChatAvailability,
  type MercurySubmitOutcome
} from './mercury-chat-contract'
import type { MercurySubmissionSpend } from './mercury-spend-turn'
import { mercuryProjectFor } from '../mercury-learning/mercury-project-binding'

const MAX_ATTACH_BACKLOG = 4096
const CURSOR_FLUSH_MS = 250

export class MercuryChat {
  private projection: MercuryChatProjection | null = null
  private readonly view = new MercuryChatView()
  private readonly submissions: MercuryChatSubmissions
  private readonly keeper: MercuryChatRecordKeeper
  private attachedOn: number | null = null
  private attaching: Promise<void> | null = null
  private backlog: MercuryEvent[] | null = null
  private backlogOverflowed = false
  private policy: MercuryPolicyDocument | null = null
  private availability: MercuryChatAvailability = { state: 'detached' }
  private cursorTimer: ReturnType<typeof setTimeout> | null = null
  private saving: Promise<void> = Promise.resolve()
  private fenced: string | null = null
  private readonly contextRefresh = new MercuryChatContextRefresh()
  private readonly grants = new MercuryChatGrantFence({
    bound: () => {
      const live = this.host.current()
      const sessionId = this.record.sessionId
      return live && this.attachedOn === live.token && this.policy && sessionId
        ? { live, sessionId, policy: this.policy }
        : null
    },
    bindNow: async (live, sessionId, floor) => {
      const plan = await this.planBind(live, sessionId)
      // a planned grant's revision is fixed by its registered digest and already rises per bind
      const grant =
        plan === null && this.host.grant.revision <= floor
          ? { ...this.host.grant, revision: floor + 1 }
          : this.host.grant
      return bindMercuryChatPolicy(live, grant, sessionId, plan)
    },
    adopt: (policy) => {
      this.policy = policy
    },
    revokeTools: () => this.host.revokeTools?.(this.chatKey) ?? Promise.resolve()
  })

  constructor(
    readonly chatKey: string,
    private readonly record: MercuryStoredSession,
    private readonly host: MercuryChatHost
  ) {
    this.keeper = new MercuryChatRecordKeeper(record, () => host.now())
    this.submissions = new MercuryChatSubmissions({
      record,
      host,
      attach: () => this.attach(),
      reattach: () => this.reattach(),
      attached: () => this.requireAttached(),
      attachedOn: (live) => this.attachedOn === live.token && this.host.current() === live,
      sessionId: () => this.requireSessionId(),
      beforeNewWork: (live) =>
        this.contextRefresh.beforeNewWork(live, this.requireSessionId(), this.policy),
      save: () => this.save(),
      showUnconfirmed: (admission) => this.showUnconfirmed(admission),
      noteCancelRequested: (admissionId) => this.projection?.noteCancelRequested(admissionId),
      receiptApplied: (admission, receipt) => this.receiptApplied(admission, receipt)
    })
  }

  get sessionId(): string | null {
    return this.record.sessionId
  }

  get status(): MercuryChatAvailability {
    return this.availability
  }

  /** Whether this chat was stopped for good, so only a new client's chat can carry on. */
  get isFenced(): boolean {
    return this.fenced !== null
  }

  /** Whether the owner holds work of this chat that may still run or wait on a decision, so it
   *  must not be reclaimed as idle. */
  get holdsOwner(): boolean {
    return (
      this.record.prompts.length > 0 ||
      this.record.admissions.some(
        (admission) =>
          isActiveAdmission(admission.state) ||
          (admission.state === 'unknown' && admission.outcome !== RECEIPT_NOT_RETAINED) ||
          this.submissions.holdsUnanswered(admission.submissionId)
      )
    )
  }

  admissions(): MercuryStoredAdmission[] {
    return structuredClone(this.record.admissions)
  }

  openPrompts(): MercuryOpenPrompt[] {
    return this.projection?.openPrompts() ?? []
  }

  /** The rows the chat shows now, for a viewer that joins late. */
  rows(): MercuryChatItem[] {
    return this.view.rows()
  }

  /** A viewer leaving is only a viewer leaving: the owner is told nothing and work continues. */
  subscribe(viewer: MercuryChatViewer): () => void {
    return this.view.subscribe(viewer)
  }

  async attach(): Promise<void> {
    for (;;) {
      if (this.fenced) {
        throw new MercuryChatUnavailableError(this.fenced)
      }
      const live = await this.host.live()
      if (this.attachedOn === live.token) {
        return
      }
      if (!this.attaching) {
        this.attaching = this.attachOn(live).finally(() => {
          this.attaching = null
        })
      }
      await this.attaching
      if (this.attachedOn === live.token) {
        return
      }
      if (this.availability.state === 'unavailable') {
        throw new MercuryChatUnavailableError(this.availability.reason)
      }
    }
  }

  /** The connection ended: bindings and subscriptions made on it are gone with it. When the owner
   *  itself changed, every prompt it offered is gone too. */
  detach(ownerChanged: boolean): void {
    this.attachedOn = null
    this.policy = null
    this.backlog = null
    if (this.availability.state === 'attached') {
      this.availability = { state: 'detached' }
    }
    if (ownerChanged && this.record.prompts.length > 0) {
      this.publish(this.projection?.expirePrompts() ?? [])
      this.record.prompts = []
      void this.save()
    }
  }

  markUnavailable(reason: string): void {
    this.attachedOn = null
    this.availability = { state: 'unavailable', reason }
  }

  /** Stops this chat for good, as a newer policy revision's client takes the session over: it
   *  sends nothing more and saves nothing more, so it can't overwrite its successor's record. */
  async fence(reason: string): Promise<void> {
    await this.flush()
    await this.saving
    this.fenced = reason
    this.markUnavailable(reason)
  }

  /** A fresh resume on the live connection, which reconciles every unsettled send again. */
  async reattach(): Promise<void> {
    await this.attaching?.catch(() => {})
    this.attachedOn = null
    await this.attach()
  }

  /** An event from the live connection; held while this chat attaches, then applied in order. */
  receive(event: MercuryEvent): void {
    if (this.backlog !== null) {
      if (this.backlog.length >= MAX_ATTACH_BACKLOG) {
        this.backlog = []
        this.backlogOverflowed = true
        return
      }
      this.backlog.push(event)
      return
    }
    const live = this.host.current()
    if (live && this.attachedOn === live.token) {
      this.apply(event)
    }
  }

  async submit(
    text: string,
    options: { queue?: boolean; submissionId?: string; spend?: MercurySubmissionSpend } = {}
  ): Promise<MercurySubmitOutcome> {
    await this.grants.settled()
    return this.submissions.submit(text, options)
  }

  /**
   * Takes this chat's bound grants back on the owner at once and binds what its grant sources
   * give now, before any further send; a bind already under way is taken back when it lands. A
   * failed revocation closes the connection, which ends every binding on it.
   */
  async revokeGrants(reason: string): Promise<void> {
    try {
      await this.grants.revoke(reason)
    } catch (error) {
      this.markUnavailable(
        error instanceof MercuryChatUnavailableError ? error.reason : 'policy_revoke_failed'
      )
      throw error
    }
  }

  /** Asks the owner again about a send whose answer was lost. It goes out again, under its own
   *  id, only if it never left this process; otherwise MercuryUnconfirmedSendError. */
  async retrySubmission(submissionId: string, text: string): Promise<MercurySubmitOutcome> {
    await this.grants.settled()
    return this.submissions.retry(submissionId, text)
  }

  respondToApproval(promptId: string, choice: 'once' | 'deny'): Promise<void> {
    return respondToMercuryApproval(this.answers(), promptId, choice)
  }

  answerClarification(promptId: string, answer: string): Promise<void> {
    return answerMercuryClarification(this.answers(), promptId, answer)
  }

  /** Stops one submission at its own generation, so a stop can never land on a newer turn. */
  cancel(submissionId: string): Promise<void> {
    return this.submissions.cancel(submissionId)
  }

  /** Records an unknown outcome as interrupted, after a person checked its effects. */
  resolveUnknown(submissionId: string): Promise<void> {
    return this.submissions.resolveUnknown(submissionId)
  }

  /** Saves the cursor now; a quit calls this so the next start resumes where this one stopped. */
  async flush(): Promise<void> {
    if (this.cursorTimer) {
      clearTimeout(this.cursorTimer)
      this.cursorTimer = null
    }
    await this.save()
  }

  private async attachOn(live: MercuryLive): Promise<void> {
    try {
      const recorded = this.record.sessionId !== null
      const sessionId = await this.ensureSession(live)
      this.contextRefresh.attachedSession(live, recorded)
      if (
        this.record.prompts.some(
          (prompt) =>
            prompt.authorityEpoch !== live.lease.authorityEpoch ||
            prompt.instanceId !== live.lease.instanceId
        )
      ) {
        this.detach(true)
      }
      const cursor = this.resumeCursor(sessionId)
      this.backlog = []
      const snapshot = await live.connection.request('session.resume', {
        session_id: sessionId,
        omit_messages: true,
        ...(cursor ? { last_sequence: cursor.lastSequence, replay_epoch: cursor.replayEpoch } : {})
      })
      this.adoptSnapshot(sessionId, snapshot, cursor)
      this.policy = await this.grants.bind(live, sessionId)
      this.attachedOn = live.token
      const held = this.backlog ?? []
      this.backlog = null
      if (this.backlogOverflowed) {
        // what arrived while attaching outgrew the buffer, so only a fresh resume is trustworthy
        this.backlogOverflowed = false
        this.handle([{ kind: 'resync', reason: 'overflow' }])
      } else {
        for (const event of held) {
          this.apply(event)
        }
      }
      this.availability = { state: 'attached' }
      await this.submissions.reconcile(live, snapshot)
      await this.contextRefresh.whenIdle(live, sessionId, this.record, this.policy)
    } catch (error) {
      this.backlog = null
      // only the owner's own refusal makes the chat unavailable; a lost connection reattaches
      const reason =
        error instanceof MercuryChatUnavailableError && error.reason !== 'not_attached'
          ? error.reason
          : error instanceof MercuryRpcError
            ? (error.reason ?? 'refused')
            : null
      if (reason) {
        this.markUnavailable(reason)
      }
      throw error
    }
  }

  private planBind(live: MercuryLive, sessionId: string): Promise<MercuryBindPlan | null> {
    return this.host.planBind?.({ chatKey: this.chatKey, sessionId, live }) ?? Promise.resolve(null)
  }

  private async ensureSession(live: MercuryLive): Promise<string> {
    if (this.record.sessionId) {
      return this.record.sessionId
    }
    const projectId = this.record.cwd
      ? await mercuryProjectFor(live.connection, this.record.cwd)
      : null
    // the stable request id makes a create whose answer was lost return the same session
    const created = await live.connection.request('session.create', {
      request_id: this.record.createRequestId,
      source: 'gui',
      title: this.record.title,
      ...(this.record.cwd ? { cwd: this.record.cwd } : {}),
      ...(projectId ? { project_id: projectId } : {})
    })
    const sessionId = typeof created.session_id === 'string' ? created.session_id : null
    if (!sessionId) {
      throw new Error('Mercury created no session.')
    }
    this.record.sessionId = sessionId
    await this.save()
    return sessionId
  }

  /** What this process last applied, else what was saved: resuming from an older cursor would
   *  replay events the view already shows. */
  private resumeCursor(sessionId: string): MercuryCursor | null {
    if (this.projection?.sessionId === sessionId && this.projection.position) {
      return this.projection.position
    }
    return this.record.cursor
  }

  private adoptSnapshot(
    sessionId: string,
    snapshot: Record<string, unknown>,
    cursor: MercuryCursor | null
  ): void {
    const { lastSequence, replayEpoch, prompts, replayFrom } = readMercuryResume(snapshot, cursor)
    const projection =
      this.projection?.sessionId === sessionId
        ? this.projection
        : new MercuryChatProjection(
            sessionId,
            {
              endedAdmissions: this.record.admissions.flatMap((admission) =>
                admission.state === 'terminal' && admission.admissionId
                  ? [admission.admissionId]
                  : []
              )
            },
            () => this.host.now()
          )
    this.projection = projection
    this.keeper.keepOffered(prompts)
    this.handle(projection.restart(replayFrom ?? { lastSequence, replayEpoch }, prompts))
    this.record.cursor = projection.position
  }

  private receiptApplied(admission: MercuryStoredAdmission, receipt: MercuryReceipt): void {
    this.keeper.settleEarlyEnding(admission)
    if (admission.cancelRequested) {
      this.projection?.noteCancelRequested(receipt.admissionId)
    }
    if (this.projection) {
      this.handle(this.projection.applyReceipt(receipt))
    }
  }

  private apply(event: MercuryEvent): void {
    if (!this.projection) {
      return
    }
    this.submissions.observe(event)
    const updates = this.projection.ingest(event)
    this.record.cursor = this.projection.position
    const admission = event.admissionId
      ? this.record.admissions.find((entry) => entry.admissionId === event.admissionId)
      : undefined
    if (admission && event.seq !== null && event.replayEpoch) {
      admission.cursor = { lastSequence: event.seq, replayEpoch: event.replayEpoch }
      if (admission.state === 'queued' && event.type === 'message.start') {
        admission.state = 'started'
      }
    }
    this.handle(updates)
    this.scheduleSave()
  }

  /** Records what an update means for the chat's durable state, then shows it to viewers. */
  private handle(updates: MercuryChatUpdate[]): void {
    const live = this.host.current()
    const owner = live
      ? { instanceId: live.lease.instanceId, authorityEpoch: live.lease.authorityEpoch }
      : null
    if (this.keeper.apply(updates, owner)) {
      void this.save().catch(warn('a session record could not be saved'))
      this.host.onSettlementChanged()
    }
    for (const update of updates) {
      if (update.kind === 'resync') {
        queueMicrotask(() => void this.resync().catch(warn('a session could not be resumed')))
      } else if (update.kind === 'policy') {
        queueMicrotask(
          () => void this.onPolicyReport(update.report).catch(warn('a policy could not be bound'))
        )
      }
    }
    this.publish(updates)
  }

  /** The stream can't be trusted past a gap: resume from the cursor, or from a fresh snapshot. */
  private async resync(): Promise<void> {
    const live = this.host.current()
    if (!live || this.attachedOn !== live.token) {
      return
    }
    this.attachedOn = null
    await this.attach()
  }

  private async onPolicyReport(report: unknown): Promise<void> {
    const read = readMercuryPolicyReport(report)
    const live = this.host.current()
    if (
      read.state === 'active' ||
      // a report on a revision this chat has since replaced, such as one it revoked itself
      (read.revision !== null && read.revision !== this.policy?.revision) ||
      !live ||
      !this.policy ||
      this.attachedOn !== live.token
    ) {
      return
    }
    if (read.state === 'revoked') {
      this.markUnavailable('policy_revoked')
      return
    }
    // a configuration or tool refresh invalidates the binding until the host binds it again
    try {
      this.policy = await this.grants.bind(live, this.requireSessionId())
    } catch (error) {
      this.markUnavailable(
        error instanceof MercuryChatUnavailableError ? error.reason : 'policy_unavailable'
      )
    }
  }

  private publish(updates: MercuryChatUpdate[]): void {
    this.view.publish(updates)
  }

  private answers(): MercuryAnswerChat {
    return {
      record: this.record,
      attachedLive: () => {
        const live = this.host.current()
        return live && this.attachedOn === live.token ? live : null
      },
      sessionId: () => this.requireSessionId(),
      openPrompts: () => this.openPrompts(),
      withdraw: (promptId: string) => this.projection?.withdrawPrompt(promptId) ?? [],
      handle: (updates: MercuryChatUpdate[]) => this.handle(updates),
      save: () => this.save()
    }
  }

  private showUnconfirmed(admission: MercuryStoredAdmission): void {
    const text = admission.unconfirmed
      ? "Mercury never answered this message, and Quirky can't prove whether it ran, so it wasn't sent again."
      : 'Mercury confirmed it received this message.'
    const tone = admission.unconfirmed ? 'warning' : 'info'
    const row = statusRow(`mercury:submission:${admission.submissionId}`, null, text, tone)
    this.publish([{ kind: 'item', item: row }])
  }

  private scheduleSave(): void {
    if (this.cursorTimer) {
      return
    }
    this.cursorTimer = setTimeout(() => {
      this.cursorTimer = null
      void this.save().catch(warn('a session cursor could not be saved'))
    }, CURSOR_FLUSH_MS)
    this.cursorTimer.unref()
  }

  /** Writes the whole record; writes queue in call order, so the last one carries the latest. */
  private save(): Promise<void> {
    if (this.fenced) {
      return Promise.resolve()
    }
    trimAdmissions(this.record)
    const run = this.saving.then(() => this.host.store.saveSession(this.chatKey, this.record))
    this.saving = run.catch(() => {})
    return run
  }

  private requireAttached(): MercuryLive {
    const live = this.host.current()
    if (!live || this.attachedOn !== live.token) {
      throw new MercuryChatUnavailableError(
        this.availability.state === 'unavailable' ? this.availability.reason : 'not_attached'
      )
    }
    return live
  }

  private requireSessionId(): string {
    if (!this.record.sessionId) {
      throw new MercuryChatUnavailableError('no_session')
    }
    return this.record.sessionId
  }
}

function warn(what: string): (error: unknown) => void {
  return (error) => console.warn(`[mercury] ${what}:`, describe(error))
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
