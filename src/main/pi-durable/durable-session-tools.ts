import type { CorrectionDecision, CorrectionRun } from '../native-chat/check-plan/check-corrections'
import type { CorrectionProgress } from '../native-chat/check-plan/check-plan-records'
import type { VerificationChecklist } from '../../shared/verification-checklist'
import type {
  OwnerApprovalChangesParams,
  OwnerApprovalChangesResult,
  OwnerApprovalSubmitParams,
  OwnerApprovalWithdrawParams
} from '../../shared/plugins/owner-approvals'
import { JsonlRpcResponseError } from '../jsonl-rpc/peer'
import type { JsonlRpcTimelineLane } from '../jsonl-rpc/timeline-lane'
import { PiDurableToolApprovals } from './durable-tool-approvals'
import { PiDurableToolExecutor } from './durable-tool-executor'
import { PiDurableToolReceipts, type PiDurableChildRoot } from './durable-tool-receipts'
import { watchDurableVerification } from './durable-verification-wakes'
import type { PiDurableChildFrame } from './durable-child-ledger'
import {
  PiDurableToolRefusal,
  PiDurableToolScopeResolver,
  durableScopeKey
} from './durable-tool-scope'
import {
  durableCorrectionAllowed,
  durablePersonWaiting,
  durableVerificationVerdict,
  type PiDurablePersonWaitingRead,
  type PiDurableVerificationVerdict
} from './durable-verification'
import type {
  PiDurableApprovalNeeded,
  PiDurableFrame,
  PiDurableToolRequest
} from './durable-worker-protocol'

/** The reader of the host check plan a verification verdict is judged from. */
export type PiDurableCheckPlanReader = {
  current: () => Promise<VerificationChecklist | null>
  files: () => Promise<string | null>
  decideCorrection?: (run: CorrectionRun) => Promise<CorrectionDecision>
  settleCorrection?: (operationId: string, state: CorrectionProgress) => void
}

/** The Needs You broker port a parked write submits through; answers stay recoverable
 *  until this host acknowledges them. */
export type PiDurableOwnerApprovalsPort = {
  submit: (params: OwnerApprovalSubmitParams) => Promise<unknown>
  withdraw: (params: OwnerApprovalWithdrawParams) => Promise<unknown>
  changes: (params: OwnerApprovalChangesParams) => OwnerApprovalChangesResult
  acknowledge: (params: { projectKey: string; deliveryIds: readonly string[] }) => number
  /** The questions whose answer nobody confirmed yet. */
  answered: () => readonly { projectKey: string; correlationId: string }[]
  /** Called when a person answered one outside its chat. Returns the unsubscribe. */
  onAnswer: (listener: () => void) => () => void
}

/** The host ports scoped tools need; absent, every scoped tool refuses. */
export type PiDurableSessionToolDeps = {
  resolveWorkspacePath: (workspaceId: string) => Promise<string>
  pinnedPath: (sessionId: string) => string | null
  projectKey?: (workspaceId: string) => string | null | Promise<string | null>
  readCheckPlan?: (sessionId: string) => PiDurableCheckPlanReader | null
  correctionsLeft?: (sessionId: string) => number | null
  personMessageWaiting?: PiDurablePersonWaitingRead // live predicate or null when unreadable (fail-closed); absent is the legacy path
  ownerApprovals?: PiDurableOwnerApprovalsPort
  /** Records one durable child frame; resolves to its ledger root id for persistence. */
  recordChild?: (
    sessionId: string,
    frame: PiDurableChildFrame,
    roots: PiDurableChildRoot[]
  ) => string | null | Promise<string | null>
  /** Cancels a session's required durable children; monitors carry on. */
  cancelChildren?: (sessionId: string, roots: PiDurableChildRoot[]) => void
  /** Pre-admits one durable child before the worker creates it; resolves to its ledger root id. */
  admitChild?: (
    sessionId: string,
    parentTaskId: string,
    detached: boolean,
    roots: PiDurableChildRoot[]
  ) => string | Promise<string>
  /** Closes a session's child roots when every child ended; run-end only. */
  deliverChildren?: (sessionId: string, roots: PiDurableChildRoot[]) => void
}

export type PiDurableToolReply =
  | { call: string; ok: true; result: unknown }
  | { call: string; ok: false; code: string; message: string }

/**
 * Everything scoped tools need on this host: the scope resolver, the receipt store, the owner
 * approval cards and the executor, plus the dispatch a worker's tool request is answered by.
 * Built beside the session, independently of its lifecycle hooks, so another owner of the
 * session file can keep both.
 */
export class PiDurableSessionTools {
  readonly approvals: PiDurableToolApprovals
  private readonly executor: PiDurableToolExecutor
  private readonly receipts: PiDurableToolReceipts
  private readonly resolver: PiDurableToolScopeResolver
  private readonly wakeScopeKey = crypto.randomUUID()
  private readonly pendingCorrections = new Map()
  private readonly verificationWakes = new Map<
    string,
    { revisionDigest: string | null; unwatch: () => void }
  >()
  private stopped = false
  private stopController = new AbortController()

  constructor(
    private readonly deps: {
      tools: PiDurableSessionToolDeps
      hostId: string
      workspaceId: string
      sessionId: string
      directory: string
      toolBuild: string
      lane: JsonlRpcTimelineLane
      isActive: () => boolean
      request: (command: string, payload: Record<string, unknown>) => Promise<unknown>
      noteVerification: (text: string) => void
      noteChild: (child: string, state: string, detached: boolean) => void
      onToolFailure: (error: unknown) => void
      turnId?: () => string | null
      onReceiptFailed?: (error: unknown) => void
      onDeliveryFailure?: (what: string, error: unknown) => void
      noteApproval?: (taskId: string, allow: boolean, actor: string | null) => void
    }
  ) {
    const { tools, lane } = deps
    this.receipts = new PiDurableToolReceipts(deps.directory)
    const ownerApprovals = tools.ownerApprovals
    this.approvals = new PiDurableToolApprovals(
      lane,
      this.receipts,
      async (need, allow) => {
        await deps.request('tool-approval', {
          taskId: need.taskId,
          digest: need.digest,
          allow,
          expiresAt: need.expiresAt
        })
      },
      ownerApprovals
        ? {
            submit: (params) => ownerApprovals.submit(params),
            withdraw: (projectKey, correlationId) =>
              ownerApprovals.withdraw({ projectKey, correlationId }),
            changes: (projectKey, cursor) =>
              ownerApprovals.changes({ projectKey, cursor, acknowledges: true }),
            acknowledge: (projectKey, deliveryIds) =>
              ownerApprovals.acknowledge({ projectKey, deliveryIds })
          }
        : undefined,
      (error) => deps.onDeliveryFailure?.('Owner approval delivery failed', error),
      (need, allow, actor) => deps.noteApproval?.(need.taskId, allow, actor)
    )
    const resolver = new PiDurableToolScopeResolver(
      {
        hostId: deps.hostId,
        resolveWorkspacePath: tools.resolveWorkspacePath,
        pinnedPath: () => tools.pinnedPath(deps.sessionId),
        projectKey: tools.projectKey
      },
      deps.workspaceId
    )
    this.resolver = resolver
    this.executor = new PiDurableToolExecutor({
      resolveScope: () => resolver.resolve(),
      receipts: this.receipts,
      isActive: () => !this.stopped && deps.isActive(),
      // The stop controller is the epoch: revive after a stop replaces it, so writes admitted
      // under the stopped controller stay refused even once the chat is active again.
      activityToken: () => this.stopController,
      toolBuild: deps.toolBuild,
      consumeApproval: (request, scopeKey) =>
        this.approvals.consume(request.taskId, request.inputDigest, scopeKey),
      onReceiptFailed: deps.onReceiptFailed
    })
    // A restart rebinds the open correction reservations that the receipt store persisted.
    for (const open of this.receipts.openCorrectionReservations()) {
      this.pendingCorrections.set(open.requestKey, open.operationId)
    }
  }

  private seedVerificationWakes(): void {
    const waits = this.receipts.openVerificationWaits()
    waits.forEach((wait) => this.watchVerification(wait.requestKey, wait.revisionDigest, true))
  }

  /**
   * Parks this request on the shared checklist wake: the wait identity and revision are
   * persisted before the pending verdict returns, so a crash before registration still
   * rebinds on the next start and reconciles from the first checklist publish.
   */
  private watchVerification(
    requestKey: string,
    revisionDigest: string | null,
    reconcile = false
  ): void {
    const existing = this.verificationWakes.get(requestKey)
    if (existing && existing.revisionDigest === revisionDigest && !reconcile) {
      return
    }
    existing?.unwatch()
    this.verificationWakes.delete(requestKey)
    this.receipts.recordVerificationWait(requestKey, revisionDigest)
    const scope = `${this.deps.hostId}:${this.deps.sessionId}:${this.wakeScopeKey}`
    const unwatch = watchDurableVerification(this.deps.sessionId, scope, () =>
      this.wakeWorker(requestKey)
    )
    this.verificationWakes.set(requestKey, { revisionDigest, unwatch })
    // Reconcile every fresh registration, not just seeded ones: a checklist publish that
    // raced the verdict read is signalled now, and the worker signal stores it for its park.
    this.wakeWorker(requestKey)
  }

  private clearVerificationWake(requestKey: string): void {
    const existing = this.verificationWakes.get(requestKey)
    existing?.unwatch()
    this.verificationWakes.delete(requestKey)
    this.receipts.clearVerificationWait(requestKey)
  }

  private wakeWorker(requestKey: string): void {
    // A failed wake is reported but never silences later publishes: a restarted worker
    // reconciles from the next one, and publishes are evidence events, not a timer.
    void this.deps.request('verification-wake', { requestKey }).catch((error: unknown) => {
      this.deps.onDeliveryFailure?.('Verification wake was not delivered', error)
    })
  }

  /** Opens the owner card for a write the worker parked, bound to the scope it was asked under. */
  private async needAsync(frame: PiDurableApprovalNeeded): Promise<void> {
    const resolver = this.resolver
    const scopeKey = await resolver
      .resolve()
      .then(durableScopeKey)
      .catch(() => '')
    const projectKey =
      (await Promise.resolve()
        .then(() => this.deps.tools.projectKey?.(this.deps.workspaceId))
        .catch(() => null)) ?? ''
    this.approvals.need({
      sessionId: this.deps.sessionId,
      taskId: frame.taskId,
      tool: 'write_file',
      path: frame.path,
      digest: frame.digest,
      bytes: frame.bytes,
      expiresAt: frame.expiresAt,
      scopeKey,
      projectKey
    })
  }

  /**
   * The verdict for one proposed answer, with one correction reserved against the shared host
   * budget when the checks failed and the budget positively allows it. Unknown budget, a spent
   * budget, or a withheld decision never authorize another turn.
   */
  private async verified(request: PiDurableToolRequest): Promise<PiDurableVerificationVerdict> {
    const verdict = await durableSessionVerification({
      tools: this.deps.tools,
      sessionId: this.deps.sessionId,
      note: this.deps.noteVerification
    })
    const key = request.requestKey ?? ''
    const continued = key ? this.pendingCorrections.get(key) : undefined
    const taken = typeof request.correctionsSpent === 'number' && request.correctionsSpent > 0
    if (continued) {
      // The worker reports its persisted correction count: taken means spent is positive.
      this.settle(key, continued, taken ? 'started' : 'not-continued')
      this.pendingCorrections.delete(key)
    }
    if (key) {
      if (verdict.status === 'pending') {
        this.watchVerification(key, verdict.revisionDigest)
      } else {
        this.clearVerificationWake(key)
      }
    }
    if (
      verdict.status !== 'failed' ||
      typeof verdict.correctionsLeft !== 'number' ||
      verdict.correctionsLeft <= 0 ||
      !key ||
      this.pendingCorrections.has(key) ||
      taken ||
      this.receipts.correctionReservation(key) !== null
    ) {
      return verdict
    }
    const plan = this.deps.tools.readCheckPlan?.(this.deps.sessionId) ?? null
    const messageWaiting = await durablePersonWaiting(
      this.deps.tools.personMessageWaiting,
      this.deps.sessionId
    )
    const run: CorrectionRun = {
      source: 'pi-durable-onYield',
      turnId: this.deps.turnId?.() ?? this.deps.lane.openTurnId,
      calls: [],
      stop: this.stopController.signal,
      messageTakenAt: null,
      messageWaiting: () => messageWaiting() ?? true
    }
    if (!plan?.decideCorrection) {
      return verdict
    }
    const decision = await plan.decideCorrection(run).catch(() => null)
    if (!decision || decision.action !== 'correct') {
      return decision ? { ...verdict, correctionsLeft: decision.remaining } : verdict
    }
    this.pendingCorrections.set(key, decision.operationId)
    try {
      this.receipts.recordCorrectionReservation(key, decision.operationId)
    } catch (error) {
      this.deps.onReceiptFailed?.(error)
    }
    const allowed = durableCorrectionAllowed(
      messageWaiting,
      this.stopped || this.stopController.signal.aborted,
      await plan.files().catch(() => null),
      verdict.revisionDigest
    )
    if (!allowed) {
      this.settle(key, decision.operationId, 'not-continued')
      this.pendingCorrections.delete(key)
      return { ...verdict, correctionsLeft: decision.remaining }
    }
    return {
      ...verdict,
      correctionsLeft: decision.remaining,
      correctionAllowed: true,
      correctionOperationId: decision.operationId
    }
  }

  private settle(requestKey: string, operationId: string, state: CorrectionProgress): void {
    if (this.receipts.correctionSettlement(requestKey) !== null) {
      return
    }
    const tools = this.deps.tools
    try {
      tools.readCheckPlan?.(this.deps.sessionId)?.settleCorrection?.(operationId, state)
    } catch (error) {
      this.deps.onReceiptFailed?.(error)
    }
    try {
      this.receipts.recordCorrectionSettlement(requestKey, operationId, state)
    } catch (error) {
      this.deps.onReceiptFailed?.(error)
    }
  }

  /** Settles a reserved correction the worker never took, so its allowance stays spent honestly. */
  settlePendingCorrections(): void {
    for (const [requestKey, operationId] of this.pendingCorrections) {
      this.settle(requestKey, operationId, 'not-continued')
    }
    this.pendingCorrections.clear()
  }

  /** A stopped chat withdraws its pending decisions and settles its reserved correction. */
  stop(): void {
    this.stopped = true
    this.stopController.abort()
    try {
      this.deps.tools.cancelChildren?.(this.deps.sessionId, this.receipts.childRoots())
    } catch (error) {
      this.deps.onToolFailure(error)
    }
    this.verificationWakes.keys().forEach((requestKey) => this.clearVerificationWake(requestKey))
    this.settlePendingCorrections()
    this.approvals.withdrawAll()
  }

  /** A new dispatch after a Stop re-arms tools and their correction stop signal. */
  revive(): void {
    this.stopped = false
    this.stopController = this.stopController.signal.aborted
      ? new AbortController()
      : this.stopController
    this.seedVerificationWakes()
  }

  /** At run end, dismissed cards are asked again and an untaken correction settles. */
  runEnded(): void {
    this.approvals.ask()
    this.settlePendingCorrections()
    try {
      this.deps.tools.deliverChildren?.(this.deps.sessionId, this.receipts.childRoots())
    } catch (error) {
      this.deps.onToolFailure(error)
    }
  }

  /** Handles the frames scoped tools own; false for frames the session itself answers. */
  handle(frame: PiDurableFrame): boolean {
    switch (frame.type) {
      case 'approval-needed':
        void this.needAsync(frame).catch(() => undefined)
        return true
      case 'child-state': {
        this.deps.noteChild(frame.child, frame.state, frame.detached)
        try {
          const { child, parent, state, detached } = frame
          const recorded = this.deps.tools.recordChild?.(
            this.deps.sessionId,
            { child, parent, state, detached },
            this.receipts.childRoots()
          )
          void Promise.resolve(recorded)
            .then((rootId) =>
              rootId ? this.receipts.recordChildRoot(frame.parent, rootId) : undefined
            )
            .catch((error: unknown) => this.deps.onToolFailure(error))
        } catch (error) {
          this.deps.onToolFailure(error)
        }
        return true
      }
      case 'tool-request':
        this.answer(frame).catch((error: unknown) => this.deps.onToolFailure(error))
        return true
      default:
        return false
    }
  }

  /**
   * Declares scoped tools to the worker before resume; an older worker simply stays dormant. What
   * happened while no worker ran reaches it here: answers to its writes, and news of its checks.
   */
  async declareTools(): Promise<void> {
    await declarePiDurableTools(this.deps.request)
    this.approvals.poll()
    this.seedVerificationWakes()
  }

  async answer(request: PiDurableToolRequest): Promise<void> {
    const reply = await this.run(request).catch((error: unknown): PiDurableToolReply =>
      error instanceof PiDurableToolRefusal
        ? { call: request.call, ok: false, code: error.code, message: error.message }
        : {
            call: request.call,
            ok: false,
            code: 'failed',
            message: error instanceof Error ? error.message : String(error)
          }
    )
    await this.deps.request('tool-answer', reply)
  }

  private async run(request: PiDurableToolRequest): Promise<PiDurableToolReply> {
    const { call, kind } = request
    if (kind === 'verify') {
      return { call, ok: true, result: await this.verified(request) }
    }
    if (kind === 'admit-child') {
      if (!this.deps.tools.admitChild) {
        return {
          call,
          ok: false,
          code: 'child-refused',
          message: 'This host cannot admit child work, so no child was started.'
        }
      }
      try {
        const rootId = await this.deps.tools.admitChild(
          this.deps.sessionId,
          request.taskId ?? '',
          request.detached === true,
          this.receipts.childRoots()
        )
        try {
          this.receipts.recordChildRoot(request.taskId ?? '', rootId)
        } catch (error) {
          this.deps.onReceiptFailed?.(error)
        }
        return { call, ok: true, result: { admitted: true } }
      } catch (error) {
        return {
          call,
          ok: false,
          code: 'child-refused',
          message: error instanceof Error ? error.message : String(error)
        }
      }
    }
    if (kind === 'read') {
      if (!request.path) {
        return { call, ok: false, code: 'failed', message: 'read_file needs a path.' }
      }
      return { call, ok: true, result: await this.executor.readFile(request.path) }
    }
    if (kind === 'receipt') {
      return {
        call,
        ok: true,
        result: {
          state: request.taskId ? await this.executor.receiptState(request.taskId) : 'unknown'
        }
      }
    }
    if (!request.path || request.content === undefined || !request.inputDigest) {
      return { call, ok: false, code: 'failed', message: 'write_file needs a path and content.' }
    }
    const result = await this.executor.writeFile({
      operationId: request.operationId ?? request.taskId ?? request.call,
      taskId: request.taskId ?? request.call,
      path: request.path,
      content: request.content,
      expectedDigest: request.expectedDigest ?? null,
      inputDigest: request.inputDigest
    })
    return { call, ok: true, result }
  }
}

/** What the host's checks say about the current files, noted in the chat unless they passed. */
export async function durableSessionVerification(deps: {
  tools?: PiDurableSessionToolDeps
  sessionId: string
  note: (text: string) => void
}): Promise<PiDurableVerificationVerdict> {
  const plan = deps.tools?.readCheckPlan?.(deps.sessionId) ?? null
  if (!plan) {
    return durableVerificationVerdict(null, null, null)
  }
  const [checklist, revisionDigest] = await Promise.all([
    plan.current().catch(() => null),
    plan.files().catch(() => null)
  ])
  const verdict = durableVerificationVerdict(
    checklist,
    revisionDigest,
    deps.tools?.correctionsLeft?.(deps.sessionId) ?? null
  )
  if (verdict.status === 'failed') {
    deps.note(
      `Checks failed on the current files (${verdict.failures.map((failure) => failure.title).join(', ')}). The answer is not verified.`
    )
  } else if (verdict.status === 'pending') {
    deps.note('Checks are still running on the current files.')
  } else if (verdict.status === 'unavailable' && checklist) {
    // No checklist at all is an ordinary chat: its answer stands without a status row.
    deps.note('No check has verified the current files.')
  }
  return verdict
}

/**
 * Declares scoped tools to the worker, the way `use-models` is offered: a worker too old to
 * know the command answers with a protocol error and stays dormant, while any other failure
 * still fails the start. Resume proceeds either way.
 */
export async function declarePiDurableTools(
  request: ((command: string, payload: Record<string, unknown>) => Promise<unknown>) | null
): Promise<boolean> {
  if (!request) {
    return false
  }
  try {
    await request('tools-ready', {})
    return true
  } catch (error) {
    if (error instanceof JsonlRpcResponseError) {
      return false
    }
    throw error
  }
}
