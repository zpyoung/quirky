// One Quirky chat on a Mercury session: attached and policy-bound on the client's live connection,
// fed by that connection's events, and reconciled from durable receipts whenever the connection or
// owner changes. A send is recorded before it leaves, retried only under its own submission id,
// and never sent again once Quirky has lost the text it was sent with.

import {
  MercuryChatUnavailableError,
  MercuryStalePromptError,
  type MercuryChatAvailability,
  type MercuryChatHost,
  type MercuryChatViewer,
  type MercuryLive,
  type MercurySubmitOutcome
} from './mercury-chat-contract'
import { bindMercuryChatPolicy } from './mercury-chat-policy'
import {
  MercuryChatProjection,
  readMercuryPrompt,
  type MercuryChatItem,
  type MercuryChatUpdate,
  type MercuryCursor,
  type MercuryOpenPrompt,
  type MercuryReceipt
} from './mercury-chat-projection'
import { isActiveAdmission, MercuryChatSubmissions } from './mercury-chat-submissions'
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

const MAX_ATTACH_BACKLOG = 4096
const MAX_EARLY_ENDINGS = 64
const CURSOR_FLUSH_MS = 250

export class MercuryChat {
  private projection: MercuryChatProjection | null = null
  private readonly view = new MercuryChatView()
  private readonly submissions: MercuryChatSubmissions
  /** Turns the stream ended before their submit's receipt named them, by admission id. */
  private readonly earlyEndings = new Map<string, string>()
  private attachedOn: number | null = null
  private attaching: Promise<void> | null = null
  private backlog: MercuryEvent[] | null = null
  private backlogOverflowed = false
  private policy: MercuryPolicyDocument | null = null
  private availability: MercuryChatAvailability = { state: 'detached' }
  private cursorTimer: ReturnType<typeof setTimeout> | null = null
  private saving: Promise<void> = Promise.resolve()

  constructor(
    readonly chatKey: string,
    private readonly record: MercuryStoredSession,
    private readonly host: MercuryChatHost
  ) {
    this.submissions = new MercuryChatSubmissions({
      record,
      host,
      attach: () => this.attach(),
      attached: () => this.requireAttached(),
      attachedOn: (live) => this.attachedOn === live.token && this.host.current() === live,
      sessionId: () => this.requireSessionId(),
      save: () => this.save(),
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

  /** Whether the owner holds work of this chat that may still run or wait on a decision, so it
   *  must not be reclaimed as idle. */
  get holdsOwner(): boolean {
    return (
      this.record.prompts.length > 0 ||
      this.record.admissions.some(
        (admission) =>
          isActiveAdmission(admission.state) ||
          admission.state === 'unknown' ||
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

  submit(text: string, options: { queue?: boolean } = {}): Promise<MercurySubmitOutcome> {
    return this.submissions.submit(text, options)
  }

  /** Sends a submission again under its own id, as an explicit choice once its answer was lost;
   *  the owner returns the original receipt if it had admitted it. */
  retrySubmission(submissionId: string, text: string): Promise<MercurySubmitOutcome> {
    return this.submissions.retry(submissionId, text)
  }

  async respondToApproval(promptId: string, choice: 'once' | 'deny'): Promise<void> {
    const { live, prompt, sessionId } = this.livePrompt(promptId, 'approval')
    if (!prompt.choices.includes(choice)) {
      throw new Error('Mercury did not offer that choice.')
    }
    await this.answer(live, promptId, 'approval.respond', {
      session_id: sessionId,
      prompt_id: promptId,
      execution_generation: prompt.executionGeneration,
      choice
    })
  }

  async answerClarification(promptId: string, answer: string): Promise<void> {
    const { live, prompt, sessionId } = this.livePrompt(promptId, 'clarification')
    await this.answer(live, promptId, 'clarify.respond', {
      session_id: sessionId,
      request_id: promptId,
      execution_generation: prompt.executionGeneration,
      answer
    })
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
      const sessionId = await this.ensureSession(live)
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
      this.policy = await bindMercuryChatPolicy(live, this.host.grant, sessionId)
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

  private async ensureSession(live: MercuryLive): Promise<string> {
    if (this.record.sessionId) {
      return this.record.sessionId
    }
    // the stable request id makes a create whose answer was lost return the same session
    const created = await live.connection.request('session.create', {
      request_id: this.record.createRequestId,
      source: 'gui',
      title: this.record.title,
      ...(this.record.cwd ? { cwd: this.record.cwd } : {})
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
    const lastSequence = Number.isSafeInteger(snapshot.last_sequence)
      ? Number(snapshot.last_sequence)
      : 0
    const replayEpoch = typeof snapshot.replay_epoch === 'string' ? snapshot.replay_epoch : null
    if (!replayEpoch) {
      throw new Error('Mercury resumed the session without a replay epoch.')
    }
    const prompts = (Array.isArray(snapshot.prompts) ? snapshot.prompts : [])
      .map((row) => readMercuryPrompt(row, null, null))
      .filter((prompt): prompt is MercuryOpenPrompt => prompt !== null)
    const replayFrom =
      snapshot.snapshot_required !== true &&
      cursor !== null &&
      cursor.replayEpoch === replayEpoch &&
      cursor.lastSequence <= lastSequence
        ? cursor
        : null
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
    const offered = new Set(prompts.map((prompt) => prompt.promptId))
    this.record.prompts = this.record.prompts.filter((prompt) => offered.has(prompt.promptId))
    this.handle(projection.restart(replayFrom ?? { lastSequence, replayEpoch }, prompts))
    this.record.cursor = projection.position
  }

  private receiptApplied(admission: MercuryStoredAdmission, receipt: MercuryReceipt): void {
    const ended = this.earlyEndings.get(receipt.admissionId)
    if (ended !== undefined) {
      // a fast turn can finish on the stream before its submit is answered
      this.earlyEndings.delete(receipt.admissionId)
      admission.state = 'terminal'
      admission.outcome = ended
    }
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
    let settlement = false
    let durable = false
    for (const update of updates) {
      switch (update.kind) {
        case 'turn-ended': {
          const admission = this.record.admissions.find(
            (entry) => entry.admissionId === update.admissionId
          )
          const outcome = update.outcome ?? update.state
          if (!admission) {
            this.earlyEndings.set(update.admissionId, outcome)
            trimOldest(this.earlyEndings, MAX_EARLY_ENDINGS)
          } else if (admission.state !== 'terminal') {
            admission.state = 'terminal'
            admission.outcome = outcome
            admission.updatedAt = this.host.now()
          }
          settlement = durable = true
          break
        }
        case 'prompt-opened': {
          const live = this.host.current()
          if (live) {
            this.record.prompts = this.record.prompts.filter(
              (prompt) => prompt.promptId !== update.prompt.promptId
            )
            this.record.prompts.push({
              promptId: update.prompt.promptId,
              kind: update.prompt.kind,
              admissionId: update.prompt.admissionId,
              executionGeneration: update.prompt.executionGeneration,
              authorityEpoch: live.lease.authorityEpoch,
              instanceId: live.lease.instanceId
            })
          }
          settlement = durable = true
          break
        }
        case 'prompt-closed':
          this.record.prompts = this.record.prompts.filter(
            (prompt) => prompt.promptId !== update.promptId
          )
          settlement = durable = true
          break
        case 'resync':
          queueMicrotask(() => void this.resync().catch(warn('a session could not be resumed')))
          break
        case 'policy':
          queueMicrotask(
            () => void this.onPolicyReport(update.report).catch(warn('a policy could not be bound'))
          )
          break
        case 'item':
          break
      }
    }
    if (durable) {
      void this.save().catch(warn('a session record could not be saved'))
    }
    if (settlement) {
      this.host.onSettlementChanged()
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
    if (read.state === 'active' || !live || !this.policy || this.attachedOn !== live.token) {
      return
    }
    if (read.state === 'revoked') {
      this.markUnavailable('policy_revoked')
      return
    }
    // a configuration or tool refresh invalidates the binding until the host binds it again
    try {
      this.policy = await bindMercuryChatPolicy(live, this.host.grant, this.requireSessionId())
    } catch (error) {
      this.markUnavailable(
        error instanceof MercuryChatUnavailableError ? error.reason : 'policy_unavailable'
      )
    }
  }

  private livePrompt(
    promptId: string,
    kind: MercuryOpenPrompt['kind']
  ): { live: MercuryLive; prompt: MercuryOpenPrompt; sessionId: string } {
    const live = this.host.current()
    const stored = this.record.prompts.find((prompt) => prompt.promptId === promptId)
    const prompt = this.projection?.openPrompts().find((entry) => entry.promptId === promptId)
    if (
      !live ||
      this.attachedOn !== live.token ||
      !stored ||
      !prompt ||
      prompt.kind !== kind ||
      stored.authorityEpoch !== live.lease.authorityEpoch ||
      stored.instanceId !== live.lease.instanceId ||
      stored.executionGeneration !== prompt.executionGeneration
    ) {
      throw new MercuryStalePromptError()
    }
    return { live, prompt, sessionId: this.requireSessionId() }
  }

  private async answer(
    live: MercuryLive,
    promptId: string,
    method: string,
    params: Record<string, unknown>
  ): Promise<void> {
    try {
      await live.connection.request(method, params)
    } catch (error) {
      if (
        error instanceof MercuryRpcError &&
        (error.reason === 'prompt_stale' ||
          error.reason === 'stale_generation' ||
          error.reason === 'not_found')
      ) {
        this.handle(this.projection?.withdrawPrompt(promptId) ?? [])
        this.record.prompts = this.record.prompts.filter((prompt) => prompt.promptId !== promptId)
        await this.save()
        throw new MercuryStalePromptError()
      }
      throw error
    }
  }

  private publish(updates: MercuryChatUpdate[]): void {
    this.view.publish(updates)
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

function trimOldest(map: Map<string, unknown>, limit: number): void {
  while (map.size > limit) {
    const oldest = map.keys().next().value
    if (oldest === undefined) {
      return
    }
    map.delete(oldest)
  }
}
