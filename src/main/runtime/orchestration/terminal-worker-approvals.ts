import { createHash, randomUUID } from 'node:crypto'
import { env } from 'node:process'
import type { AgentHookEventPayload } from '../../../shared/agent-hook-listener/listener-event'
import {
  isSameAgentProcess,
  type AgentProcessIdentity
} from '../../../shared/agent-process-presence'
import { probeAgentProcessPresence } from '../../../shared/agent-process-presence-probe'
import type { RuntimeTerminalRead } from '../../../shared/runtime-terminal-contracts'
import type {
  ClaudePermissionDecision,
  ClaudePermissionHookChannel,
  ClaudePermissionHolds
} from '../../agent-hooks/server/claude-permission-hook-hold'
import type { OrchestrationCompatibilityTerminalAuthority } from '../runtime-terminal-contracts'
import type { DispatchContextRow, OrchestrationDb } from './db'
import { CURRENT_CONTRACT_VERSION } from './db/contract-constants'
import { replaceDispatchCapabilities } from './worker-terminal-redaction'
import { escapeTerminalControlCharacters } from '../../../shared/terminal-control-character-escape'
import type { WorkerApprovalPreview } from '../../../shared/orchestration-worker-approval'

export const CLAUDE_TERMINAL_APPROVAL_PREFIX = 'terminal-approval:'
const SCREEN_POLL_MS = 500
const SCREEN_START_BUDGET_MS = 5_000
const PREVIEW_LIMIT = 1_000

type TerminalWorkerApprovalsDeps = {
  getDb: () => OrchestrationDb | null
  getHandle: (paneKey: string) => string | null
  getAuthority: (handle: string) => OrchestrationCompatibilityTerminalAuthority | null
  isEnabled: () => boolean
  hasCoordinator: (db: OrchestrationDb, dispatch: DispatchContextRow) => boolean
  readScreen: (handle: string) => Promise<RuntimeTerminalRead>
  onApproval: (
    db: OrchestrationDb,
    dispatch: DispatchContextRow,
    approval: ApprovalPreview,
    handle: string
  ) => void
}

type ApprovalPreview = { id: string; title: string; detail?: string }

type Approval = {
  id: string
  paneKey: string
  handle: string
  launchTokenHash: string
  process: AgentProcessIdentity
  toolUseId: string
  promptId: string
  sessionId: string
  dispatch: DispatchContextRow
  channel: ClaudePermissionHookChannel
  shown: boolean
  answering: boolean
  allowAvailable: boolean
  preview: ApprovalPreview
  deadline: number
  timer?: NodeJS.Timeout
}

export class TerminalWorkerApprovals implements ClaudePermissionHolds {
  private readonly byPane = new Map<string, Approval>()
  private readonly byId = new Map<string, Approval>()
  private readonly ambiguousPromptByPane = new Map<
    string,
    { promptId: string; dispatchId: string }
  >()

  constructor(private readonly deps: TerminalWorkerApprovalsDeps) {}

  canHold(): boolean {
    return this.deps.isEnabled()
  }

  admit(
    event: AgentHookEventPayload,
    open: () => ClaudePermissionHookChannel,
    toolInput?: unknown
  ): boolean {
    const { paneKey, launchToken, toolUseId, providerPromptId, toolAgentId, toolAgentType } = event
    const sessionId = event.providerSession?.id
    const process = event.agentPresence?.process
    const tool = event.payload.toolName?.trim()
    const probe = env.QUIRKY_DARWIN_ADMISSION_PROBE === '1'
    if (probe) {
      console.log(
        `[darwin-admission] event enabled=${this.deps.isEnabled()} tool-name=${!!tool} interactive=${!!event.payload.interactivePrompt} child=${toolAgentId !== undefined || toolAgentType !== undefined} launch=${!!launchToken} tool=${!!toolUseId} prompt=${!!providerPromptId} session=${!!sessionId} darwin=${process?.platform === 'darwin'} ambiguous=${this.ambiguousPromptByPane.get(paneKey)?.promptId === providerPromptId}`
      )
    }
    if (
      !this.deps.isEnabled() ||
      event.hookEventName !== 'PermissionRequest' ||
      !tool ||
      event.payload.interactivePrompt ||
      /^(askuserquestion|enterplanmode|exitplanmode)$/i.test(tool.replace(/[^a-z]/gi, '')) ||
      toolAgentId !== undefined ||
      toolAgentType !== undefined ||
      !launchToken ||
      !toolUseId ||
      !providerPromptId ||
      !sessionId ||
      process?.platform !== 'darwin' ||
      event.isReplay ||
      event.connectionId !== null ||
      this.ambiguousPromptByPane.get(paneKey)?.promptId === providerPromptId
    ) {
      return false
    }
    const db = this.deps.getDb()
    const handle = this.deps.getHandle(paneKey)
    if (probe) {
      console.log(`[darwin-admission] binding db=${!!db} handle=${!!handle}`)
    }
    if (!db || !handle) {
      return false
    }
    const authority = this.deps.getAuthority(handle)
    const launchTokenHash = createHash('sha256').update(launchToken).digest('hex')
    const dispatch = db.getActiveDispatchForTerminal(handle, paneKey)
    if (probe) {
      console.log(
        `[darwin-admission] dispatch active=${dispatch?.status === 'dispatched'} contract=${dispatch?.contract_version === CURRENT_CONTRACT_VERSION} local=${authority?.hostScope.kind === 'local'} pty=${!!authority?.ptyId} authority-owner=${authority?.terminalHandle === handle && authority.paneKey === paneKey} authority-launch=${authority?.launchTokenHash === launchTokenHash} incarnation=${!!authority?.processIncarnation && dispatch?.process_incarnation === authority.processIncarnation} dispatch-launch=${dispatch?.launch_token_hash === launchTokenHash} dispatch-owner=${dispatch?.assignee_handle === handle && dispatch.assignee_pane_key === paneKey} generation=${typeof dispatch?.consumer_generation === 'number'} ready=${!!dispatch && db.getWorkerDispatch(dispatch.id)?.state === 'ready'} federated=${!!dispatch && !!db.getFederatedDispatch(dispatch.id)} coordinator=${!!dispatch && this.deps.hasCoordinator(db, dispatch)} already-open=${this.byPane.has(paneKey)}`
      )
    }
    if (
      dispatch?.status !== 'dispatched' ||
      dispatch.contract_version !== CURRENT_CONTRACT_VERSION ||
      authority?.hostScope.kind !== 'local' ||
      !authority.ptyId ||
      authority.terminalHandle !== handle ||
      authority.paneKey !== paneKey ||
      authority.launchTokenHash !== launchTokenHash ||
      !authority.processIncarnation ||
      dispatch.process_incarnation !== authority.processIncarnation ||
      dispatch.launch_token_hash !== launchTokenHash ||
      dispatch.assignee_handle !== handle ||
      dispatch.assignee_pane_key !== paneKey ||
      db.getWorkerDispatch(dispatch.id)?.state !== 'ready' ||
      db.getFederatedDispatch(dispatch.id) ||
      !this.deps.hasCoordinator(db, dispatch)
    ) {
      return false
    }
    if (this.byPane.has(paneKey)) {
      this.observe(event)
      return false
    }
    // The status row has only a 160-character summary, not the input the permission covers.
    const rawDetail =
      toolInput && typeof toolInput === 'object' && !Array.isArray(toolInput)
        ? JSON.stringify(toolInput)
        : undefined
    const redacted =
      rawDetail === undefined ? undefined : replaceDispatchCapabilities(rawDetail).value
    const detail = redacted === undefined ? undefined : escapeTerminalControlCharacters(redacted)
    const allowAvailable =
      detail !== undefined && detail.length <= PREVIEW_LIMIT && redacted === rawDetail
    const id = `${CLAUDE_TERMINAL_APPROVAL_PREFIX}${randomUUID()}`
    const preview: ApprovalPreview = {
      id,
      title: allowAvailable
        ? `Allow ${escapeTerminalControlCharacters(replaceDispatchCapabilities(tool).value)}?`
        : `${escapeTerminalControlCharacters(replaceDispatchCapabilities(tool).value)} permission request (preview incomplete; deny only)`,
      detail:
        detail && !allowAvailable
          ? `${detail.slice(0, PREVIEW_LIMIT)}\n[Preview incomplete. Review the worker's terminal to allow.]`
          : detail
    }
    const hold: Approval = {
      id,
      paneKey,
      handle,
      launchTokenHash,
      process,
      toolUseId,
      promptId: providerPromptId,
      sessionId,
      dispatch,
      channel: open(),
      shown: false,
      answering: false,
      allowAvailable,
      preview,
      deadline: Date.now() + SCREEN_START_BUDGET_MS
    }
    this.byPane.set(paneKey, hold)
    this.byId.set(hold.id, hold)
    this.scheduleScreen(hold, preview)
    if (probe) {
      console.log('[darwin-admission] hold opened=true')
    }
    return true
  }

  observe(event: AgentHookEventPayload, decisionHook = true): boolean {
    if (
      event.hookEventName === 'UserPromptSubmit' &&
      event.toolAgentId === undefined &&
      event.providerPromptId &&
      this.ambiguousPromptByPane.get(event.paneKey)?.promptId !== event.providerPromptId
    ) {
      this.ambiguousPromptByPane.delete(event.paneKey)
    }
    const hold = this.byPane.get(event.paneKey)
    const sender = event.agentPresence?.process
    if (
      !hold ||
      !sender ||
      !event.launchToken ||
      createHash('sha256').update(event.launchToken).digest('hex') !== hold.launchTokenHash
    ) {
      return false
    }
    if (!isSameAgentProcess(sender, hold.process)) {
      if (event.hookEventName === 'SessionStart') {
        this.retire(hold.paneKey)
      }
      return true
    }
    if (event.hookEventName === 'PermissionRequest' || event.hookEventName === 'Elicitation') {
      // The ordinary status script and the separate decision hook see the same tool call.
      if (
        !decisionHook &&
        event.toolUseId === hold.toolUseId &&
        event.providerPromptId === hold.promptId &&
        event.hookEventName === 'PermissionRequest'
      ) {
        return false
      }
      // One screen cannot distinguish overlapping prompts; let Claude show them in this turn.
      if (this.ambiguousPromptByPane.size >= 256) {
        const oldest = this.ambiguousPromptByPane.keys().next().value
        if (oldest !== undefined) {
          this.ambiguousPromptByPane.delete(oldest)
        }
      }
      this.ambiguousPromptByPane.set(event.paneKey, {
        promptId: event.providerPromptId ?? hold.promptId,
        dispatchId: hold.dispatch.id
      })
      this.retire(hold.paneKey)
      return true
    }
    const leadBoundary =
      event.toolAgentId === undefined &&
      (event.hookEventName === 'SessionEnd' ||
        event.hookEventName === 'SessionStart' ||
        event.hookEventName === 'Stop' ||
        event.hookEventName === 'StopFailure' ||
        event.hookEventName === 'UserPromptSubmit')
    if (
      (event.providerSession?.id && event.providerSession.id !== hold.sessionId) ||
      (event.providerPromptId && event.providerPromptId !== hold.promptId) ||
      leadBoundary ||
      ((event.hookEventName === 'PostToolUse' || event.hookEventName === 'PostToolUseFailure') &&
        event.toolAgentId === undefined &&
        event.toolUseId === hold.toolUseId) ||
      event.claudeSettledRequests?.some(
        (item) => item.toolAgentId === undefined && item.toolUseId === hold.toolUseId
      )
    ) {
      this.retire(hold.paneKey)
    }
    return false
  }

  hasOpenForPane(paneKey: string, dispatchId: string): boolean {
    const hold = this.byPane.get(paneKey)
    return hold?.dispatch.id === dispatchId && hold.shown
  }

  readPreview(paneKey: string, dispatchId: string): WorkerApprovalPreview | null {
    const hold = this.byPane.get(paneKey)
    if (!hold?.shown || hold.answering || hold.dispatch.id !== dispatchId || !this.current(hold)) {
      return null
    }
    return {
      dispatchId,
      consumerGeneration: hold.dispatch.consumer_generation,
      promptId: hold.id,
      title: hold.preview.title,
      detail: hold.preview.detail,
      canAllow: hold.allowAvailable,
      canDeny: true
    }
  }

  hasHeldForPane(paneKey: string, dispatchId: string): boolean {
    return (
      this.byPane.get(paneKey)?.dispatch.id === dispatchId ||
      this.ambiguousPromptByPane.get(paneKey)?.dispatchId === dispatchId
    )
  }

  retire(paneKey: string): void {
    const hold = this.byPane.get(paneKey)
    if (hold) {
      this.remove(hold)
      hold.channel.release()
    }
  }

  async answer(input: {
    dispatchId: string
    approvalId: string
    decision: ClaudePermissionDecision
    revalidate?: () => boolean
  }): Promise<boolean> {
    const hold = this.byId.get(input.approvalId)
    if (
      !hold ||
      hold.dispatch.id !== input.dispatchId ||
      !hold.shown ||
      hold.answering ||
      (input.decision === 'allow' && !hold.allowAvailable) ||
      (input.decision !== 'allow' && input.decision !== 'deny')
    ) {
      return false
    }
    hold.answering = true
    try {
      if (
        !this.current(hold) ||
        (await probeAgentProcessPresence(hold.process)) !== 'live' ||
        !(await this.readPermissionDialog(hold)) ||
        !this.current(hold) ||
        input.revalidate?.() === false
      ) {
        return false
      }
      // No await between the final authority check and the single hook write.
      return await hold.channel.answer(input.decision)
    } finally {
      if (this.byId.get(hold.id) === hold) {
        this.retire(hold.paneKey)
      }
    }
  }

  private current(hold: Approval): { db: OrchestrationDb; dispatch: DispatchContextRow } | null {
    if (
      this.byId.get(hold.id) !== hold ||
      !hold.channel.isOpen() ||
      !this.deps.isEnabled() ||
      this.deps.getHandle(hold.paneKey) !== hold.handle
    ) {
      return null
    }
    const db = this.deps.getDb()
    const authority = this.deps.getAuthority(hold.handle)
    const dispatch = db?.getActiveDispatchForTerminal(hold.handle, hold.paneKey)
    return db &&
      dispatch?.id === hold.dispatch.id &&
      dispatch.status === 'dispatched' &&
      dispatch.consumer_generation === hold.dispatch.consumer_generation &&
      dispatch.assignee_handle === hold.handle &&
      dispatch.assignee_pane_key === hold.paneKey &&
      dispatch.launch_token_hash === hold.launchTokenHash &&
      dispatch.process_incarnation === hold.dispatch.process_incarnation &&
      !db.getFederatedDispatch(dispatch.id) &&
      db.getWorkerDispatch(dispatch.id)?.state === 'ready' &&
      authority?.hostScope.kind === 'local' &&
      authority.paneKey === hold.paneKey &&
      authority.processIncarnation === hold.dispatch.process_incarnation &&
      authority.launchTokenHash === hold.launchTokenHash &&
      this.deps.hasCoordinator(db, dispatch)
      ? { db, dispatch }
      : null
  }

  private scheduleScreen(hold: Approval, preview: ApprovalPreview): void {
    hold.timer = setTimeout(() => {
      void this.pollScreen(hold, preview).catch(() => {
        if (this.byId.get(hold.id) === hold) {
          this.retire(hold.paneKey)
        }
      })
    }, SCREEN_POLL_MS)
    hold.timer.unref()
  }

  private async pollScreen(hold: Approval, preview: ApprovalPreview): Promise<void> {
    if (hold.answering || this.byId.get(hold.id) !== hold) {
      return
    }
    const shown = await this.readPermissionDialog(hold)
    if (hold.answering || this.byId.get(hold.id) !== hold) {
      return
    }
    const current = this.current(hold)
    if (
      env.QUIRKY_DARWIN_ADMISSION_PROBE === '1' &&
      (!current || (shown && !hold.shown) || Date.now() >= hold.deadline)
    ) {
      console.log(`[darwin-admission] screen current=${!!current} shown=${shown}`)
    }
    if (!current || (!shown && (hold.shown || Date.now() >= hold.deadline))) {
      this.retire(hold.paneKey)
      return
    }
    if (shown && !hold.shown) {
      hold.shown = true
      this.deps.onApproval(current.db, current.dispatch, preview, hold.handle)
    }
    this.scheduleScreen(hold, preview)
  }

  private async readPermissionDialog(hold: Approval): Promise<boolean> {
    const screen = await this.deps.readScreen(hold.handle).catch(() => null)
    if (
      screen?.status !== 'running' ||
      screen.source !== 'screen' ||
      screen.handle !== hold.handle
    ) {
      return false
    }
    const lines = screen.tail.filter((line) => line.trim()).slice(-14)
    // A plan or question can show a selection list too; neither has this Yes/No permission pair.
    return (
      lines.some((line) => /^\s*(?:❯\s*)?1\. Yes\s*$/.test(line)) &&
      lines.some((line) => /^\s*(?:❯\s*)?[23]\. No\s*$/.test(line)) &&
      lines.some((line) =>
        /Esc to cancel|Enter to select|automatically block this request/.test(line)
      )
    )
  }

  private remove(hold: Approval): void {
    this.byPane.delete(hold.paneKey)
    this.byId.delete(hold.id)
    clearTimeout(hold.timer)
  }
}
