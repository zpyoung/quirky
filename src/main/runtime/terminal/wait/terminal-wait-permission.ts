import { QuirkyRuntimeWithAgentPromptRequestCorrelation } from '../../quirky-runtime-agent-prompt-request-correlation'
import type { RuntimeTerminalAgentStatusSnapshot } from '../../runtime-terminal-agent-status-query'
import type { AgentStatus } from '../../../../shared/agent-detection'
import type { RuntimeTerminalWaitBlockedReason } from '../../../../shared/runtime-terminal-contracts'
import {
  detectExplicitIdleStatusFromTitle,
  detectTerminalWaitBlockedReason
} from '../../terminal-wait-detection'
import { isOpenCodeNativeTitle } from '../../../../shared/agent-detection'
import type { AgentStatusEntry, AgentStatusIpcPayload } from '../../../../shared/agent-status-types'
import type {
  RuntimePtyWorktreeRecord,
  RuntimeVisibleTerminalState
} from '../../runtime-terminal-state-records'
import { renewRuntimeMobileAgentStatusFromPtyTitle } from '../../runtime-mobile-agent-status-projection'
import { getDisplayPromptLifecycle } from '../../runtime-worktree-status-projection'
import type { RuntimeTerminalWriteOptions } from '../../runtime-terminal-writer'
import type { WriteSettlement } from '../../../../shared/pty-write-settlement'
import type { TuiAgent } from '../../../../shared/tui-agent'
import type { TerminalAgent } from '../../../../shared/terminal-agent'
import type { AgentPromptActivity } from '../../agent-prompt-submission-verification'
import { hasExplicitIdleTitle } from '../../tui-idle-evidence'
import {
  readTuiIdleHookTurn,
  retainedTailIncludes,
  type TuiIdleHookTurn
} from '../../tui-idle-hook-lane'
import { selectFreshExplicitAgentStatusRow } from '../../runtime-hook-agent-row-selection'
import { isClaudeComposerShowing, isClaudeDialogHoldingPane } from '../../claude-open-dialog-hold'
import { isShellProcess } from '../../../../shared/shell-process-detection'
import { isDrivingInputKind } from '../../../../shared/terminal-input-kind'

import type { QuirkyRuntimeWithStopExactTerminalsForWorktree } from '../stop/worktree-terminal-stop-targets'

export type TerminalWaitPermissionInputs = ReturnType<
  QuirkyRuntimeWithResolveAuthoritativeTerminalWaitPermission['getTerminalWaitPermissionInputs']
>

export type TerminalWaitStatusEvidence = Parameters<
  QuirkyRuntimeWithResolveAuthoritativeTerminalWaitPermission['resolveAuthoritativeTerminalWaitPermission']
>[1]

export type TerminalInteractiveWaitEvidence = {
  terminal: RuntimeTerminalAgentStatusSnapshot
  explicitStatus: TerminalWaitStatusEvidence
  promptReason: RuntimeTerminalWaitBlockedReason | null
  unconfirmed: boolean
}

export abstract class QuirkyRuntimeWithResolveAuthoritativeTerminalWaitPermission extends QuirkyRuntimeWithAgentPromptRequestCorrelation {
  protected abstract getExistingTerminalHandlesForPtyId(
    ...args: Parameters<
      QuirkyRuntimeWithStopExactTerminalsForWorktree['getExistingTerminalHandlesForPtyId']
    >
  ): ReturnType<
    QuirkyRuntimeWithStopExactTerminalsForWorktree['getExistingTerminalHandlesForPtyId']
  >

  readOpenCodeStartupPromptOwner(ptyId: string, incarnationId: string, launchToken: string) {
    const pty = this.ptysById.get(ptyId)
    if (!pty || pty.incarnationId !== incarnationId) {
      return null
    }
    // The runtime launch route admits identity immediately after low-level spawn returns.
    if (pty.launchToken === null && pty.launchAgent === null && pty.launchIncarnationId === null) {
      return 'pending' as const
    }
    if (
      pty.launchIncarnationId !== incarnationId ||
      pty.launchToken !== launchToken ||
      (pty.launchAgent !== 'opencode' && pty.launchAgent !== 'opencode2')
    ) {
      return null
    }
    return this.terminalRunFacts.read(ptyId, incarnationId)
  }

  /** Undefined when the pane changed or exited during a screen read; the caller then has no answer. */
  protected readTerminalInteractiveWaitEvidence(
    handle: string,
    ptyId: string,
    paneAgent: TerminalAgent | null = this.getPaneAgentForTuiIdle(ptyId)
  ): TerminalInteractiveWaitEvidence | Promise<TerminalInteractiveWaitEvidence | undefined> {
    if (paneAgent !== 'claude' || !this.headlessTerminals.has(ptyId)) {
      return this.buildTerminalInteractiveWaitEvidence(handle, ptyId, 'not-read')
    }
    return this.readCurrentTerminalWaitScreen(ptyId).then((screen) =>
      this.getTerminalAgentStatusPtyId(handle) !== ptyId || screen === undefined
        ? undefined
        : this.buildTerminalInteractiveWaitEvidence(handle, ptyId, screen)
    )
  }

  private buildTerminalInteractiveWaitEvidence(
    handle: string,
    ptyId: string,
    screen: RuntimeVisibleTerminalState | null | 'not-read'
  ): TerminalInteractiveWaitEvidence {
    const observed = screen !== null && screen !== 'not-read'
    // Why the rendered screen: Claude parks the cursor inside its dialog, and the line tail drops rows below it.
    const { terminal, lifecycle } = this.getTerminalWaitPermissionInputs(
      handle,
      ptyId,
      observed ? screen.lines.join('\n') : undefined
    )
    const explicitStatus = this.getFreshExplicitAgentStatusForHandle(handle)
    return {
      terminal,
      explicitStatus,
      promptReason: this.resolveAuthoritativeTerminalWaitPermission(
        terminal,
        explicitStatus,
        lifecycle,
        observed
      ),
      // A Claude dialog could not be ruled out: no screen, no hook status, no live working/idle title.
      unconfirmed:
        screen === null && !explicitStatus && !this.hasConfirmedNonPermissionTitle(terminal)
    }
  }

  private hasConfirmedNonPermissionTitle(terminal: RuntimeTerminalAgentStatusSnapshot): boolean {
    return (
      terminal.titleStatusIsLive &&
      (terminal.titleStatus === 'working' ||
        detectExplicitIdleStatusFromTitle(terminal.title ?? '') === 'idle')
    )
  }

  protected resolveAuthoritativeTerminalWaitPermission(
    terminal: RuntimeTerminalAgentStatusSnapshot,
    explicitStatus: { status: AgentStatus; updatedAt: number } | null,
    lifecycle: { status: AgentStatus | null; updatedAt: number } | null | undefined,
    observedOnScreen = false
  ): RuntimeTerminalWaitBlockedReason | null {
    const blockedByWaitText = detectTerminalWaitBlockedReason(terminal.waitText)
    if (!blockedByWaitText) {
      return null
    }
    const liveTitleClearsBlockedText =
      terminal.titleStatusIsLive &&
      terminal.titleStatus !== null &&
      terminal.titleStatus !== 'permission' &&
      (!observedOnScreen ||
        terminal.titleStatus !== 'idle' ||
        detectExplicitIdleStatusFromTitle(terminal.title ?? '') === 'idle') &&
      !isOpenCodeNativeTitle(terminal.title) &&
      blockedByWaitText !== 'agent-approval-prompt'
    if (liveTitleClearsBlockedText && lifecycle?.status !== terminal.titleStatus) {
      return null
    }
    if (blockedByWaitText === 'agent-approval-prompt') {
      return blockedByWaitText
    }
    const newestPermissionAt = Math.max(
      explicitStatus?.status === 'permission' ? explicitStatus.updatedAt : -1,
      lifecycle?.status === 'permission' ? lifecycle.updatedAt : -1,
      terminal.waitBlockedAt ?? -1
    )
    const newestClearAt = Math.max(
      explicitStatus && explicitStatus.status !== 'permission' ? explicitStatus.updatedAt : -1,
      lifecycle?.status && lifecycle.status !== 'permission' ? lifecycle.updatedAt : -1
    )
    return (observedOnScreen && newestClearAt < 0) ||
      (newestPermissionAt >= 0 && newestPermissionAt >= newestClearAt)
      ? blockedByWaitText
      : null
  }

  /**
   * The title snapshot and prompt lifecycle the blocked-dialog check compares, both as display
   * shows them, so the check reaches main's verdict: main compared the pair a stale-working clear
   * left, and comparing a renderer's echoed clear with the native lifecycle hid a later dialog.
   */
  protected getTerminalWaitPermissionInputs(
    handle: string,
    ptyId: string,
    waitTextOverride?: string
  ): {
    terminal: RuntimeTerminalAgentStatusSnapshot
    lifecycle: { status: AgentStatus | null; updatedAt: number } | null | undefined
  } {
    const clear = this.getPtyTitleDisplayClear(ptyId)
    const snapshot = this.terminalAgentStatus.getSnapshot(handle, ptyId, clear)
    return {
      terminal:
        waitTextOverride === undefined ? snapshot : { ...snapshot, waitText: waitTextOverride },
      lifecycle: getDisplayPromptLifecycle(this.agentPromptLifecycleByPtyId.get(ptyId), clear)
    }
  }

  /** The pane's main-agent turn from the hook server's store, for tui-idle's hook lane. */
  protected readTuiIdleHookTurnForPty(ptyId: string, agent: TuiAgent): TuiIdleHookTurn | null {
    const pty = this.ptysById.get(ptyId)
    const join = this.readHookRowJoinForPty(ptyId)
    if (!pty || !join) {
      return null
    }
    const { handles, paneKeys, hookRows } = join
    return readTuiIdleHookTurn({
      agent,
      handles,
      paneKeys,
      hookRows,
      connectionId: pty.connectionId,
      launchToken: pty.launchToken,
      titleObservedAtEpochMs: pty.lastOscTitleEpochMs,
      hasExplicitIdleTitle: hasExplicitIdleTitle(pty),
      respawnedAt: this.agentPromptExplicitStatusFloorByPtyId.get(ptyId),
      lastInputAt: this.terminalRunFacts.readLastInputAt(ptyId),
      tailIncludes: (text) => retainedTailIncludes(pty.tailBuffer, pty.tailPartialLine, text),
      resolveBlockedText: (state, row) =>
        this.resolveTuiIdleHookBlockedText(ptyId, handles, state, row)
    })
  }

  protected isPtyAwaitingUserInput(ptyId: string): boolean {
    const join = this.readHookRowJoinForPty(ptyId)
    return isClaudeDialogHoldingPane({
      row: join ? selectFreshExplicitAgentStatusRow(join) : null,
      respawnedAt: this.agentPromptExplicitStatusFloorByPtyId.get(ptyId),
      readScreenLines: () => this.readLiveTerminalScreenLines(ptyId)
    })
  }

  /**
   * Stops `row` blocking agent prompts once the screen shows Claude's composer again, because
   * Claude posts no hook for a declined dialog; false while the dialog may be open. The caller must
   * know the user typed after `row` arrived: the hook precedes the dialog's first paint.
   */
  releaseDismissedClaudeDialog(
    ptyId: string,
    row: Pick<AgentStatusIpcPayload, 'agentType' | 'receivedAt'>
  ): boolean {
    const lines = row.agentType === 'claude' ? this.readLiveTerminalScreenLines(ptyId) : null
    if (lines === null || !isClaudeComposerShowing(lines)) {
      return false
    }
    const floor = this.agentPromptExplicitStatusFloorByPtyId.get(ptyId) ?? row.receivedAt
    this.agentPromptExplicitStatusFloorByPtyId.set(ptyId, Math.max(floor, row.receivedAt))
    return true
  }

  private readHookRowJoinForPty(ptyId: string): {
    handles: string[]
    paneKeys: Set<string>
    hookRows: readonly AgentStatusIpcPayload[]
  } | null {
    const pty = this.ptysById.get(ptyId)
    if (!pty) {
      return null
    }
    const paneKeys = this.collectPaneKeysForPty(ptyId)
    if (pty.paneKey) {
      paneKeys.add(pty.paneKey)
    }
    const readPane = this.getAgentStatusSnapshotForPaneFn
    const hookRows = readPane
      ? [...new Set([...paneKeys].flatMap((key) => readPane(key)))]
      : this.getAgentStatusSnapshotFn?.()
    return hookRows
      ? { handles: this.getExistingTerminalHandlesForPtyId(ptyId), paneKeys, hookRows }
      : null
  }

  private resolveTuiIdleHookBlockedText(
    ptyId: string,
    handles: readonly string[],
    state: 'done' | 'working' | 'permission',
    row: AgentStatusIpcPayload
  ): RuntimeTerminalWaitBlockedReason | null {
    const handle = this.handleByPtyId.get(ptyId) ?? handles[0]
    if (!handle) {
      return null
    }
    try {
      return this.resolveAuthoritativeTerminalWaitPermission(
        this.getTerminalAgentStatusSnapshot(handle, ptyId),
        { status: state === 'done' ? 'idle' : state, updatedAt: row.receivedAt },
        this.agentPromptLifecycleByPtyId.get(ptyId)
      )
    } catch {
      // A handle that no longer targets this PTY has no text to judge.
      return null
    }
  }

  renewMobileAgentStatusFromPtyTitle(
    status: AgentStatusEntry | null,
    pty: RuntimePtyWorktreeRecord | null,
    options: { preserveQuestionUnderShellTitle?: boolean } = {}
  ): AgentStatusEntry | null {
    return renewRuntimeMobileAgentStatusFromPtyTitle(status, pty, options)
  }

  private prepareInterruptedAgentPresence(ptyId: string): ((accepted: boolean) => void) | null {
    const check = this.checkHookAgentPresenceFn
    const observe = this.readHookCliWriterObservationFn
    if (!check || !observe) {
      return null
    }
    const candidates = [...this.collectAgentStatusPaneKeysForPty(ptyId)].flatMap((paneKey) =>
      (this.getAgentStatusSnapshotForPaneFn?.(paneKey) ?? []).flatMap((row) => {
        const observation = row.connectionId === null ? observe(row) : null
        return observation ? [{ paneKey, observation }] : []
      })
    )
    if (candidates.length === 0) {
      return null
    }
    const generation = this.getPtyLifecycleGeneration(ptyId)
    const pty = this.ptysById.get(ptyId)
    const incarnation = pty?.incarnationId
    const controller = this.ptyController
    let cancelled = false
    const current = (): boolean =>
      !cancelled &&
      this.getPtyLifecycleGeneration(ptyId) === generation &&
      this.ptysById.get(ptyId) === pty &&
      pty?.incarnationId === incarnation &&
      this.ptyController === controller
    const recheck = async (candidate: (typeof candidates)[number]): Promise<void> => {
      const verdict = await check(candidate.paneKey)
      if (
        verdict !== null ||
        !current() ||
        !candidate.observation.current() ||
        candidate.observation.topology !== 'pane-owned' ||
        !pty?.connected ||
        pty.connectionId !== null ||
        !controller?.inspectProcess
      ) {
        return
      }
      // codex hooks have no owner pid; only a host-proven bare shell can retire their row.
      const inspection = await controller.inspectProcess(ptyId, {
        expectedIncarnationId: incarnation ?? undefined,
        scanChildProcesses: true
      })
      if (
        current() &&
        pty.connected &&
        candidate.observation.current() &&
        inspection.childProcessEvidence === 'no-children' &&
        !inspection.hasChildProcesses &&
        typeof inspection.foregroundProcess === 'string' &&
        isShellProcess(inspection.foregroundProcess.replace(/^-/, ''))
      ) {
        this.reconcileAgentStatusForEndedProcessFn?.([candidate.paneKey], {
          preserveResumeIdentity: true
        })
      }
    }
    const timers: ReturnType<typeof setTimeout>[] = []
    const cancel = (): void => {
      cancelled = true
      for (const timer of timers) {
        clearTimeout(timer)
      }
      unsubscribe()
    }
    let started = false
    let inputs = 0
    const unsubscribe = this.terminalRunFacts.onInput((id) => {
      if (id === ptyId) {
        inputs += 1
        // the interrupt's own input precedes settlement; any other input supersedes this watch.
        if (started || inputs > 1) {
          cancel()
        }
      }
    })
    const deadline = setTimeout(cancel, 15_000)
    deadline.unref?.()
    timers.push(deadline)
    return (accepted) => {
      if (!accepted || !current() || inputs !== 1) {
        cancel()
        return
      }
      started = true
      // the interrupt can return during shutdown, with no final hook or title to trigger another check.
      for (const delay of [250, 1_000, 3_000, 10_000]) {
        const timer = setTimeout(() => {
          if (!current()) {
            cancel()
            return
          }
          void Promise.all(
            candidates.map((candidate) =>
              candidate.observation.current() ? recheck(candidate).catch(() => null) : undefined
            )
          ).finally(() => {
            if (delay === 10_000 || candidates.every(({ observation }) => !observation.current())) {
              cancel()
            }
          })
        }, delay)
        timer.unref?.()
        timers.push(timer)
      }
    }
  }

  protected async writeTerminalAction(
    ptyId: string,
    action: { text?: string; enter?: boolean; interrupt?: boolean },
    payload: string,
    options: RuntimeTerminalWriteOptions
  ): Promise<WriteSettlement | undefined> {
    const finish =
      action.interrupt && !action.text && !action.enter && isDrivingInputKind(options.inputKind)
        ? this.prepareInterruptedAgentPresence(ptyId)
        : null
    let accepted = false
    try {
      const settlement = await this.terminalWriter.writeAction(ptyId, action, payload, options)
      accepted = !settlement || settlement.outcome === 'accepted'
      return settlement
    } finally {
      finish?.(accepted)
    }
  }

  protected writeTerminalInputChunks(
    ptyId: string,
    text: string,
    options: RuntimeTerminalWriteOptions
  ): Promise<WriteSettlement | undefined> {
    return this.terminalWriter.writeChunks(ptyId, text, options)
  }

  protected getPtyAgent(ptyId: string): TerminalAgent | null {
    const pty = this.ptysById.get(ptyId)
    return pty?.launchAgent ?? pty?.launchedAgent ?? pty?.foregroundAgent ?? null
  }

  protected assertAgentPromptPermissionSafe(
    baseline: AgentPromptActivity,
    current: AgentPromptActivity
  ): void {
    if (
      current.status === 'permission' ||
      current.permissionSequence > baseline.permissionSequence
    ) {
      throw new Error('agent_prompt_blocked')
    }
  }

  protected assertAgentPromptGeneration(ptyId: string, expected: number): void {
    if (this.getPtyLifecycleGeneration(ptyId) !== expected) {
      throw new Error('terminal_handle_stale')
    }
  }
}
