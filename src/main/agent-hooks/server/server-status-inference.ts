import type { RemoteAgentInterruptDispatch } from '../../../shared/agent-hook-interrupt-reconciliation'
import type { AgentStatusIpcPayload } from '../../../shared/agent-status-ipc-payload'
import {
  markClaudeLeadTurnInterrupted,
  clearClaudeAnsweredQuestionWait
} from '../../../shared/agent-hook-listener/providers/claude-roster-state'
import {
  isAgentInterruptInputIntent,
  isNavigationEscapeIntent,
  requiresDoubleEscapeInterrupt,
  shouldIgnoreInterruptIntent,
  type AgentInterruptInferenceRequest
} from '../../../shared/agent-interrupt-intent'
import {
  isAskUserQuestionTool,
  type AgentQuestionAnsweredInferenceRequest
} from '../../../shared/agent-question-answered-intent'
import { AGENT_STATUS_STALE_AFTER_MS, type AgentType } from '../../../shared/agent-status-types'
import type { EnrichedAgentHookEventPayload } from './server-types'
import { equivalentInterruptAgentType, isValidPaneKey } from './server-status-identity'
import { AgentHookServerRowOwnership } from './server-row-ownership'
import { foldMainAgentWithRowChildWork } from './server-row-child-work-fold'
import {
  ClaudeTerminalInterruptTracker,
  type ClaudeInterruptTrackerDecision,
  type ClaudeTerminalEvidence
} from '../../../shared/claude-terminal-interrupt'
import { startSpan } from '../../observability/tracer'
import { CODEX_ASYNC_QUESTION_TOOL } from '../../../shared/codex-async-question-input'
import { codexRowAfterQuestionSkip } from '../../../shared/agent-hook-listener/providers/codex-question-skip'
import { waitForClaudeTranscriptInterrupt } from './claude-transcript-interrupt'
import type { AgentHookEventPayload } from '../../../shared/agent-hook-listener/listener-event'
import {
  claudePermissionDialogVisible,
  claudePermissionWorkResumed
} from '../../../shared/claude-terminal-permission'

function traceClaudeInterrupt(
  paneKey: string,
  decision: ClaudeInterruptTrackerDecision | { decision: 'inference'; refusal: string | null }
): void {
  const attributes: Record<string, unknown> = { kind: 'agent-status', 'pane.key': paneKey }
  for (const [key, value] of Object.entries(decision)) {
    attributes[`claude_interrupt.${key}`] = value
  }
  startSpan('agent.claude-interrupt', { attributes }).end()
}

function hasStatusTiming(row: AgentHookEventPayload): row is EnrichedAgentHookEventPayload {
  return (
    'receivedAt' in row &&
    typeof row.receivedAt === 'number' &&
    'stateStartedAt' in row &&
    typeof row.stateStartedAt === 'number'
  )
}

export abstract class AgentHookServerStatusInference extends AgentHookServerRowOwnership {
  private remoteInterruptListeners = new Set<(command: RemoteAgentInterruptDispatch) => void>()

  subscribeRemoteInterruptRequests(
    listener: (command: RemoteAgentInterruptDispatch) => void
  ): () => void {
    this.remoteInterruptListeners.add(listener)
    return () => this.remoteInterruptListeners.delete(listener)
  }

  private readonly claudeTerminalInterrupts = new ClaudeTerminalInterruptTracker(
    (paneKey) => {
      const row = this.state.lastStatusByPaneKey.get(paneKey)
      // Remote evidence is adjudicated by the relay that owns its input and live output.
      return row?.connectionId ? undefined : row
    },
    (row) => {
      if (
        !('receivedAt' in row) ||
        typeof row.receivedAt !== 'number' ||
        !('stateStartedAt' in row) ||
        typeof row.stateStartedAt !== 'number'
      ) {
        return
      }
      this.applyInterruptInference(
        {
          paneKey: row.paneKey,
          intent: 'plain-escape',
          baselineUpdatedAt: row.receivedAt,
          baselineStateStartedAt: row.stateStartedAt,
          baselinePrompt: row.payload.prompt,
          baselineAgentType: 'claude'
        },
        true
      )
    },
    { trace: traceClaudeInterrupt, confirmFromTranscript: waitForClaudeTranscriptInterrupt }
  )

  private readonly claudePermissionScreens = new Map<string, AgentHookEventPayload>()
  private readonly claudePermissionReadings = new Map<
    string,
    { row: AgentHookEventPayload; lines: readonly string[] }
  >()
  private readonly claudePermissionScreenListeners = new Set<(paneKey: string) => void>()

  /** Reads only a screen observed under the current hook row's permission request. */
  readClaudePermissionScreen(paneKey: string): readonly string[] | null {
    const reading = this.claudePermissionReadings.get(paneKey)
    return reading && reading.row === this.state.lastStatusByPaneKey.get(paneKey)
      ? reading.lines
      : null
  }

  /** Refreshes permission cards when Claude paints or clears its live dialog. */
  subscribeClaudePermissionScreens(listener: (paneKey: string) => void): () => void {
    this.claudePermissionScreenListeners.add(listener)
    return () => this.claudePermissionScreenListeners.delete(listener)
  }

  /** Caches display evidence without treating an on-demand read as a dialog-settlement event. */
  cacheClaudePermissionScreen(
    paneKey: string,
    baseline: Pick<AgentStatusIpcPayload, 'receivedAt' | 'stateStartedAt' | 'observation'>,
    lines: readonly string[]
  ): void {
    const current = this.getStatusSnapshotForPane(paneKey)[0]
    const row = this.state.lastStatusByPaneKey.get(paneKey)
    if (
      !row ||
      !current ||
      current.receivedAt !== baseline.receivedAt ||
      current.stateStartedAt !== baseline.stateStartedAt ||
      current.observation?.authorityId !== baseline.observation?.authorityId ||
      current.observation?.revision !== baseline.observation?.revision
    ) {
      return
    }
    const previous = this.claudePermissionReadings.get(paneKey)
    const changed =
      previous?.row !== row ||
      previous?.lines.length !== lines.length ||
      lines.some((line, index) => line !== previous?.lines[index])
    this.claudePermissionReadings.set(paneKey, { row, lines: [...lines] })
    if (changed) {
      for (const listener of this.claudePermissionScreenListeners) {
        listener(paneKey)
      }
    }
  }

  observeClaudeTerminalEvidence(paneKey: string, evidence: ClaudeTerminalEvidence): void {
    if (evidence.kind === 'screen') {
      const current = this.getStatusSnapshotForPane(paneKey)[0]
      if (
        current?.receivedAt === evidence.baseline.receivedAt &&
        current.stateStartedAt === evidence.baseline.stateStartedAt &&
        current.observation?.authorityId === evidence.baseline.observation?.authorityId &&
        current.observation?.revision === evidence.baseline.observation?.revision
      ) {
        this.cacheClaudePermissionScreen(paneKey, evidence.baseline, evidence.lines)
        this.observeClaudePermissionScreen(paneKey, evidence.lines)
      }
      return
    }
    if (evidence.kind === 'reset') {
      this.claudePermissionScreens.delete(paneKey)
      this.claudePermissionReadings.delete(paneKey)
      for (const listener of this.claudePermissionScreenListeners) {
        listener(paneKey)
      }
    }
    this.claudeTerminalInterrupts.observe(paneKey, evidence)
  }

  /** Only a sole local request can be bound to the terminal's visible permission dialog. */
  canAnswerClaudePermission(
    paneKey: string,
    stateStartedAt: number,
    prompt: string | undefined
  ): boolean {
    const row = this.state.lastStatusByPaneKey.get(paneKey)
    const pending = this.state.claudeOpenToolUsesByPaneKey
      .get(paneKey)
      ?.filter((entry) => entry.kind !== 'tool' || entry.awaitingUser)
    const request = pending?.length === 1 ? pending[0] : undefined
    return Boolean(
      row &&
      row.connectionId === null &&
      row.payload.agentType === 'claude' &&
      row.payload.state === 'waiting' &&
      row.hookEventName === 'PermissionRequest' &&
      !row.providerSessionOnly &&
      !row.isReplay &&
      !row.structuredHost &&
      !('restoredUnconfirmed' in row && row.restoredUnconfirmed) &&
      hasStatusTiming(row) &&
      row.stateStartedAt === stateStartedAt &&
      row.payload.interactivePrompt === prompt &&
      row.toolAgentId === undefined &&
      row.toolAgentType === undefined &&
      !isAskUserQuestionTool(row.payload.toolName) &&
      !row.payload.subagents?.some((child) => child.state !== 'idle') &&
      request?.kind === 'tool' &&
      request.toolAgentId === undefined &&
      request.toolAgentType === undefined &&
      request.toolUseId === row.toolUseId
    )
  }

  private observeClaudePermissionScreen(paneKey: string, lines: readonly string[]): void {
    const row = this.state.lastStatusByPaneKey.get(paneKey)
    const pending = this.state.claudeOpenToolUsesByPaneKey
      .get(paneKey)
      ?.filter((entry) => entry.kind !== 'tool' || entry.awaitingUser)
    const request = pending?.length === 1 ? pending[0] : undefined
    if (
      !row ||
      !hasStatusTiming(row) ||
      !this.canAnswerClaudePermission(paneKey, row.stateStartedAt, row.payload.interactivePrompt) ||
      request?.kind !== 'tool'
    ) {
      this.claudePermissionScreens.delete(paneKey)
      return
    }
    if (claudePermissionDialogVisible(lines)) {
      this.claudePermissionScreens.set(paneKey, row)
      return
    }
    if (this.claudePermissionScreens.get(paneKey) !== row || !claudePermissionWorkResumed(lines)) {
      return
    }
    this.claudePermissionScreens.delete(paneKey)
    delete request.awaitingUser
    this.restoreClaudeAnsweredWait(row, true)
  }

  inferInterrupt(request: AgentInterruptInferenceRequest): boolean {
    return this.applyInterruptInference(request, false)
  }

  private applyInterruptInference(
    request: AgentInterruptInferenceRequest,
    claudeNativeTitleConfirmed: boolean
  ): boolean {
    const refusal = this.inferInterruptOrRefuse(request, claudeNativeTitleConfirmed)
    if (claudeNativeTitleConfirmed) {
      traceClaudeInterrupt(request.paneKey, { decision: 'inference', refusal })
    }
    return refusal === null
  }

  /** Applies the inferred interrupt, or names the check that refused it. */
  private inferInterruptOrRefuse(
    request: AgentInterruptInferenceRequest,
    claudeNativeTitleConfirmed: boolean
  ): string | null {
    if (!isValidPaneKey(request.paneKey)) {
      return 'invalid-pane-key'
    }
    if (!isAgentInterruptInputIntent(request.intent)) {
      return 'not-interrupt-intent'
    }
    const existing = this.state.lastStatusByPaneKey.get(request.paneKey) as
      | EnrichedAgentHookEventPayload
      | undefined
    if (!existing) {
      return 'no-row'
    }
    if (existing.providerSessionOnly) {
      return 'provider-session-only'
    }
    // Why: inference must not fabricate a `done` onto a row whose `working` was never confirmed this runtime.
    if (existing.restoredUnconfirmed) {
      return 'restored-unconfirmed'
    }
    const payload = existing.payload
    const agentType: AgentType | undefined = payload.agentType
    if (shouldIgnoreInterruptIntent(agentType, request.intent)) {
      return 'intent-ignored'
    }
    // Why: these agents use the first Escape as a TUI cancel that can leave the turn running; only a double Escape infers an interrupt.
    if (requiresDoubleEscapeInterrupt(agentType, request.intent) && request.inputCount !== 2) {
      return 'needs-double-escape'
    }
    const dismissesClaudeQuestion =
      agentType === 'claude' &&
      request.intent === 'plain-escape' &&
      payload.state === 'waiting' &&
      isAskUserQuestionTool(payload.toolName)
    if (dismissesClaudeQuestion) {
      return this.inferQuestionAnswered(request) ? null : 'question-not-answered'
    }
    // Why: inference is a fallback for a missing final hook; a strict baseline match keeps a delayed timer from clobbering any newer hook.
    if (payload.state !== 'working') {
      return 'row-not-working'
    }
    if (
      !equivalentInterruptAgentType(agentType, request.baselineAgentType) ||
      payload.prompt !== request.baselinePrompt ||
      existing.receivedAt !== request.baselineUpdatedAt ||
      existing.stateStartedAt !== request.baselineStateStartedAt
    ) {
      return 'baseline-mismatch'
    }
    if (Date.now() - existing.receivedAt > AGENT_STATUS_STALE_AFTER_MS) {
      return 'row-stale'
    }
    // Why: re-checked here, not only in the renderer, so a stale or direct inference request
    // cannot route around the renderer's skip and synthesize a false stopped row.
    if (
      isNavigationEscapeIntent(agentType, request.intent) &&
      !(agentType === 'claude' && claudeNativeTitleConfirmed)
    ) {
      return 'navigation-escape'
    }
    const childWorkEvidenced =
      payload.subagents?.some((subagent) => subagent.state !== 'idle') === true ||
      (agentType === 'claude' &&
        (this.state.claudeRunningNonAgentTaskPaneKeys.has(existing.paneKey) ||
          this.state.claudeActiveSessionCronPaneKeys.has(existing.paneKey)))
    // Why: a 'working' pane can be child-driven, and Ctrl+C at the idle prompt of a main agent that
    // child work holds open cancels nothing, so the main agent fact decides. A row from a host too
    // old to publish `mainAgent` keeps the evidence guard.
    if (payload.mainAgent ? payload.mainAgent.state !== 'working' : childWorkEvidenced) {
      return 'main-agent-not-working'
    }
    // Why: whoever owns the provider records folds the cancel with the child work the turn left
    // running. A local pane's listener record must learn it too, or a later child event re-emits the
    // stale 'working' state; a relayed pane's records live on the relay, so only its row is evidence.
    const local =
      agentType === 'claude' && !existing.connectionId
        ? markClaudeLeadTurnInterrupted(this.state, existing.paneKey)
        : undefined
    const relayed =
      agentType === 'claude' && existing.connectionId
        ? foldMainAgentWithRowChildWork('done', existing)
        : undefined
    const state = local?.state ?? relayed?.stateName ?? 'done'
    const workingMode = local?.workingMode ?? relayed?.workingMode
    const inferred = this.applyNormalizedStatus({
      paneKey: existing.paneKey,
      tabId: existing.tabId,
      worktreeId: existing.worktreeId,
      connectionId: existing.connectionId,
      providerSession: existing.providerSession,
      launchToken: existing.launchToken,
      hostTurnRevision: existing.hostTurnRevision,
      source: existing.source,
      // Why: a cancel leaves the shell fact as it was; dropping it would stop restart from seeding
      // the cancelled main agent, so a child's later drain could never settle the row.
      ...(existing.claudeRunningNonAgentTask !== undefined
        ? { claudeRunningNonAgentTask: existing.claudeRunningNonAgentTask }
        : {}),
      payload: {
        state,
        claudeTaskWakeupPending:
          state !== 'done'
            ? local
              ? local.claudeTaskWakeupPending
              : payload.claudeTaskWakeupPending
            : undefined,
        ...(workingMode ? { workingMode } : {}),
        prompt: payload.prompt,
        agentType,
        ...(payload.model ? { model: payload.model } : {}),
        // Why: `interrupted` is the settled row's restatement of the verdict for readers that
        // predate `mainAgent`; a row the cancel left monitoring carries it on `mainAgent.outcome` only.
        ...(state === 'done' ? { interrupted: true } : {}),
        // Why: idle children are display state; dropping them on an inferred interrupt blanks rows a later hook would restore.
        ...(payload.subagents ? { subagents: payload.subagents } : {}),
        mainAgent: local?.mainAgent ?? {
          state: 'done',
          outcome: 'cancellation',
          stateStartedAt: Date.now()
        }
      }
    })
    if (!inferred) {
      return 'not-applied'
    }
    if (
      agentType === 'claude' &&
      request.intent === 'ctrl-c' &&
      existing.connectionId &&
      existing.hostTurnRevision &&
      existing.providerSession
    ) {
      const command: RemoteAgentInterruptDispatch = {
        connectionId: existing.connectionId,
        request: {
          paneKey: existing.paneKey,
          hostTurnRevision: existing.hostTurnRevision,
          launchToken: existing.launchToken,
          providerSession: existing.providerSession,
          intent: 'ctrl-c'
        }
      }
      for (const listener of this.remoteInterruptListeners) {
        try {
          listener(command)
        } catch (error) {
          console.warn('[agent-hooks] remote interrupt dispatch failed', error)
        }
      }
    }
    console.debug('[agent-hooks] inferred interrupted agent status', {
      paneKey: inferred.paneKey,
      agentType,
      intent: request.intent
    })
    return null
  }

  /** Codex's skip key drops an async question in its TUI and reports nothing, so the renderer
   *  forwards the keystroke as a `codexSkip` question inference for a waiting Codex row. */
  private inferCodexQuestionSkipped(request: AgentQuestionAnsweredInferenceRequest): boolean {
    const existing = this.state.lastStatusByPaneKey.get(request.paneKey) as
      | EnrichedAgentHookEventPayload
      | undefined
    const payload = existing?.payload
    // Codex keeps emitting hooks behind an open question and a skip may follow a skip, so the
    // row's clock is no baseline; the prompt still fences a keystroke from a later turn.
    if (
      !existing ||
      existing.providerSessionOnly ||
      existing.restoredUnconfirmed ||
      payload?.agentType !== 'codex' ||
      payload.toolName !== CODEX_ASYNC_QUESTION_TOOL ||
      payload.state !== 'waiting' ||
      payload.prompt !== request.baselinePrompt ||
      Date.now() - existing.receivedAt > AGENT_STATUS_STALE_AFTER_MS
    ) {
      return false
    }
    const row = codexRowAfterQuestionSkip(this.state, existing)
    return row !== null && this.applyNormalizedStatus(row) !== undefined
  }

  /** Guarded fallback for the hook Claude omits after answering or dismissing AskUserQuestion. */
  inferQuestionAnswered(request: AgentQuestionAnsweredInferenceRequest): boolean {
    if (!isValidPaneKey(request.paneKey)) {
      return false
    }
    if (request.codexSkip) {
      return this.inferCodexQuestionSkipped(request)
    }
    const existing = this.state.lastStatusByPaneKey.get(request.paneKey) as
      | EnrichedAgentHookEventPayload
      | undefined
    if (!existing) {
      return false
    }
    // Why: inference must not fabricate a transition onto a row whose state was never confirmed this runtime.
    if (existing.restoredUnconfirmed) {
      return false
    }
    const payload = existing.payload
    // Why: only Claude's interactive question clears on typed input — tool name (not hook event) discriminates; real permission waits stay sticky.
    if (
      payload.agentType !== 'claude' ||
      payload.state !== 'waiting' ||
      !isAskUserQuestionTool(payload.toolName)
    ) {
      return false
    }
    if (
      payload.agentType !== request.baselineAgentType ||
      payload.prompt !== request.baselinePrompt ||
      existing.receivedAt !== request.baselineUpdatedAt ||
      existing.stateStartedAt !== request.baselineStateStartedAt ||
      Date.now() - existing.receivedAt > AGENT_STATUS_STALE_AFTER_MS
    ) {
      return false
    }
    return this.restoreClaudeAnsweredWait(existing)
  }

  private restoreClaudeAnsweredWait(
    existing: EnrichedAgentHookEventPayload,
    permissionResumed = false
  ): boolean {
    const payload = existing.payload
    // sync the listener too, or a later child event resurrects the answered wait
    const restored = clearClaudeAnsweredQuestionWait(this.state, existing.paneKey)
    const inferred = this.applyNormalizedStatus(
      {
        paneKey: existing.paneKey,
        tabId: existing.tabId,
        worktreeId: existing.worktreeId,
        connectionId: existing.connectionId,
        providerSession: existing.providerSession,
        launchToken: existing.launchToken,
        hostTurnRevision: existing.hostTurnRevision,
        source: existing.source,
        payload: {
          state: restored.state,
          ...(permissionResumed
            ? { toolName: payload.toolName, toolInput: payload.toolInput }
            : {}),
          claudeTaskWakeupPending:
            restored.state !== 'done'
              ? existing.connectionId
                ? payload.claudeTaskWakeupPending
                : restored.claudeTaskWakeupPending
              : undefined,
          ...(restored.workingMode ? { workingMode: restored.workingMode } : {}),
          prompt: payload.prompt,
          agentType: payload.agentType,
          ...(restored.state === 'done' && restored.interrupted ? { interrupted: true } : {}),
          ...(restored.turnCompletedAt !== undefined
            ? { turnCompletedAt: restored.turnCompletedAt }
            : {}),
          ...(payload.subagents ? { subagents: payload.subagents } : {}),
          mainAgent: restored.mainAgent
        }
      },
      undefined,
      permissionResumed ? 'process' : 'hook',
      undefined,
      undefined,
      false,
      permissionResumed ? existing : undefined
    )
    if (!inferred) {
      return false
    }
    console.debug('[agent-hooks] inferred resolved question status', {
      paneKey: inferred.paneKey,
      state: inferred.payload.state
    })
    return true
  }
}
