import type { CorrectionDecision, CorrectionRun } from '../native-chat/check-plan/check-corrections'
import type { CorrectionProgress } from '../native-chat/check-plan/check-plan-records'
import type { VerificationChecklist } from '../../shared/verification-checklist'
import { JsonlRpcResponseError } from '../jsonl-rpc/peer'
import type { JsonlRpcTimelineLane } from '../jsonl-rpc/timeline-lane'
import { PiDurableToolApprovals } from './durable-tool-approvals'
import { PiDurableToolExecutor } from './durable-tool-executor'
import { PiDurableToolReceipts } from './durable-tool-receipts'
import {
  PiDurableToolRefusal,
  PiDurableToolScopeResolver,
  durableScopeKey
} from './durable-tool-scope'
import {
  durableVerificationVerdict,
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

/** The host ports scoped tools need; absent, every scoped tool refuses. */
export type PiDurableSessionToolDeps = {
  resolveWorkspacePath: (workspaceId: string) => Promise<string>
  pinnedPath: (sessionId: string) => string | null
  projectKey?: (workspaceId: string) => string | null | Promise<string | null>
  readCheckPlan?: (sessionId: string) => PiDurableCheckPlanReader | null
  correctionsLeft?: (sessionId: string) => number | null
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
  private readonly pendingCorrections = new Map()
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
    }
  ) {
    const { tools, lane } = deps
    const receipts = new PiDurableToolReceipts(deps.directory)
    this.receipts = receipts
    this.approvals = new PiDurableToolApprovals(lane, receipts, async (need, allow) => {
      await deps.request('tool-approval', {
        taskId: need.taskId,
        digest: need.digest,
        allow,
        expiresAt: need.expiresAt
      })
    })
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
      receipts,
      isActive: () => !this.stopped && deps.isActive(),
      toolBuild: deps.toolBuild,
      consumeApproval: (request, scopeKey) =>
        this.approvals.consume(request.taskId, request.inputDigest, scopeKey),
      onReceiptFailed: deps.onReceiptFailed
    })
  }

  /** Opens the owner card for a write the worker parked, bound to the scope it was asked under. */
  need(frame: PiDurableApprovalNeeded): void {
    void this.needAsync(frame).catch(() => undefined)
  }

  private async needAsync(frame: PiDurableApprovalNeeded): Promise<void> {
    const scopeKey = await this.resolver
      .resolve()
      .then(durableScopeKey)
      .catch(() => '')
    this.approvals.need({
      taskId: frame.taskId,
      tool: 'write_file',
      path: frame.path,
      digest: frame.digest,
      bytes: frame.bytes,
      expiresAt: frame.expiresAt,
      scopeKey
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
    if (continued) {
      this.settle(continued, 'started')
      this.pendingCorrections.delete(key)
    }
    if (
      verdict.status !== 'failed' ||
      typeof verdict.correctionsLeft !== 'number' ||
      verdict.correctionsLeft <= 0 ||
      !key ||
      this.pendingCorrections.has(key) ||
      (typeof request.correctionsSpent === 'number' && request.correctionsSpent > 0) ||
      this.receipts.correctionReservation(key) !== null
    ) {
      return verdict
    }
    const plan = this.deps.tools.readCheckPlan?.(this.deps.sessionId) ?? null
    const run: CorrectionRun = {
      source: 'pi-durable-onYield',
      turnId: this.deps.turnId?.() ?? this.deps.lane.openTurnId,
      calls: [],
      stop: this.stopController.signal,
      messageTakenAt: null,
      messageWaiting: () => false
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
    return {
      ...verdict,
      correctionsLeft: decision.remaining,
      correctionAllowed: true,
      correctionOperationId: decision.operationId
    }
  }

  private settle(operationId: string, state: CorrectionProgress): void {
    try {
      const plan = this.deps.tools.readCheckPlan?.(this.deps.sessionId) ?? null
      plan?.settleCorrection?.(operationId, state)
    } catch (error) {
      this.deps.onReceiptFailed?.(error)
    }
  }

  /** Settles a reserved correction the worker never took, so its allowance stays spent honestly. */
  settlePendingCorrections(): void {
    for (const operationId of this.pendingCorrections.values()) {
      this.settle(operationId, 'not-continued')
    }
    this.pendingCorrections.clear()
  }

  /** A stopped chat withdraws its pending decisions and settles its reserved correction. */
  stop(): void {
    this.stopped = true
    this.stopController.abort()
    this.settlePendingCorrections()
    this.approvals.withdrawAll()
  }

  /** A new dispatch after a Stop re-arms tools and their correction stop signal. */
  revive(): void {
    this.stopped = false
    if (this.stopController.signal.aborted) {
      this.stopController = new AbortController()
    }
  }

  /** At run end, dismissed cards are asked again and an untaken correction settles. */
  runEnded(): void {
    this.approvals.ask()
    this.settlePendingCorrections()
  }

  /** Handles the frames scoped tools own; false for frames the session itself answers. */
  handle(frame: PiDurableFrame): boolean {
    switch (frame.type) {
      case 'approval-needed':
        this.need(frame)
        return true
      case 'child-state':
        this.deps.noteChild(frame.child, frame.state, frame.detached)
        return true
      case 'tool-request':
        this.answer(frame).catch((error: unknown) => this.deps.onToolFailure(error))
        return true
      default:
        return false
    }
  }

  /** Declares scoped tools to the worker before resume; an older worker simply stays dormant. */
  async declareTools(): Promise<void> {
    await declarePiDurableTools(this.deps.request)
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

/** Opens the owner card for a parked write the worker announced. */
export function durableSessionVerification(deps: {
  tools?: PiDurableSessionToolDeps
  sessionId: string
  note: (text: string) => void
}): Promise<PiDurableVerificationVerdict> {
  return runVerification(deps)
}

async function runVerification(deps: {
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
