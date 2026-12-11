import { withTimeout } from '../../shared/promise-timeout-fallback'
import { isExpectedAgentProcess } from '../../shared/agent-process-recognition'
import {
  createDraftPasteReadyScanner,
  resolvePasteReadySignal
} from '../../shared/draft-paste-ready-scanner'
import { resolveDraftPasteReadyTimeoutMs } from '../../shared/draft-paste-ready-timeout'
import { TUI_AGENT_CONFIG } from '../../shared/tui-agent-config'
import type { TuiAgent } from '../../shared/tui-agent'
import type { TerminalInputKind } from '../../shared/terminal-input-kind'
import type {
  WorktreeStartupDraftPaste,
  WorktreeStartupFollowup
} from './runtime-worktree-agent-startup'

const BRACKETED_PASTE_BEGIN = '\x1b[200~'
const BRACKETED_PASTE_END = '\x1b[201~'
const BRACKETED_PASTE_QUIET_MS = 1500
// Why: an interactive shell turns bracketed paste on at its prompt and off when it runs the typed
// command (`zsh-prompt-runs-command.txt`), so a 2004 before the last `?2004l` is the shell's.
const DECRST_BRACKETED_PASTE = '\x1b[?2004l'
// Why: the deadline's last settle check is one foreground read, which over SSH could otherwise hold
// a past-due wait for the channel's 30 s timeout.
const DEADLINE_SETTLE_CHECK_MS = 2_000
const FOLLOWUP_FOREGROUND_WAIT_MS = 4500
const FOLLOWUP_FOREGROUND_POLL_MS = 150

export type WorktreeStartupReadinessHost = {
  getPtyId: (handle: string) => string | null
  getPtyGeneration: (ptyId: string) => number
  getForegroundProcess: (ptyId: string) => Promise<string | null>
  subscribeToData: (ptyId: string, listener: (data: string) => void) => () => void
  readRecentOutput: (ptyId: string) => string | undefined
  write: (ptyId: string, data: string, inputKind: TerminalInputKind) => boolean
}

function captureStartupTarget(host: WorktreeStartupReadinessHost, handle: string) {
  const ptyId = host.getPtyId(handle)
  return ptyId ? { ptyId, generation: host.getPtyGeneration(ptyId) } : null
}

function stillOwnsStartupTarget(
  host: WorktreeStartupReadinessHost,
  handle: string,
  target: NonNullable<ReturnType<typeof captureStartupTarget>>
): boolean {
  return (
    host.getPtyId(handle) === target.ptyId &&
    host.getPtyGeneration(target.ptyId) === target.generation
  )
}

export function pasteWorktreeStartupDraftWhenReady(
  host: WorktreeStartupReadinessHost,
  handle: string,
  draft: WorktreeStartupDraftPaste
): void {
  const target = captureStartupTarget(host, handle)
  if (!target) {
    return
  }
  void waitForWorktreeStartupDraft(host, handle, draft.agent)
    .then((ptyId) => {
      if (!ptyId || ptyId !== target.ptyId || !stillOwnsStartupTarget(host, handle, target)) {
        console.warn('[worktree-create] agent did not become ready for draft paste')
        return
      }
      host.write(ptyId, `${BRACKETED_PASTE_BEGIN}${draft.content}${BRACKETED_PASTE_END}`, 'launch')
    })
    .catch((error) => console.warn('[worktree-create] failed to paste startup draft:', error))
}

export function sendWorktreeStartupFollowupWhenReady(
  host: WorktreeStartupReadinessHost,
  handle: string,
  followup: WorktreeStartupFollowup
): void {
  void deliverWorktreeStartupFollowup(host, handle, followup)
}

/** Types the follow-up once the agent process is in front; true when it was written. */
export async function deliverWorktreeStartupFollowup(
  host: WorktreeStartupReadinessHost,
  handle: string,
  followup: WorktreeStartupFollowup
): Promise<boolean> {
  try {
    const target = captureStartupTarget(host, handle)
    if (
      !target ||
      !(await waitForWorktreeStartupFollowup(host, handle, target, followup.expectedProcess))
    ) {
      console.warn('[worktree-create] agent did not become ready for follow-up prompt')
      return false
    }
    const foreground = await withTimeout(
      host.getForegroundProcess(target.ptyId),
      DEADLINE_SETTLE_CHECK_MS,
      null
    )
    return (
      isExpectedAgentProcess(foreground, followup.expectedProcess) &&
      stillOwnsStartupTarget(host, handle, target) &&
      host.write(target.ptyId, `${followup.prompt}\r`, 'launch')
    )
  } catch (error) {
    console.warn('[worktree-create] failed to send startup follow-up prompt:', error)
    return false
  }
}

async function waitForWorktreeStartupFollowup(
  host: WorktreeStartupReadinessHost,
  handle: string,
  target: NonNullable<ReturnType<typeof captureStartupTarget>>,
  expectedProcess: string
): Promise<boolean> {
  const deadline = Date.now() + FOLLOWUP_FOREGROUND_WAIT_MS
  while (stillOwnsStartupTarget(host, handle, target)) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) {
      return false
    }
    const foreground = await withTimeout(host.getForegroundProcess(target.ptyId), remaining, null)
    if (isExpectedAgentProcess(foreground, expectedProcess)) {
      return stillOwnsStartupTarget(host, handle, target)
    }
    const delay = Math.min(FOLLOWUP_FOREGROUND_POLL_MS, deadline - Date.now())
    if (delay <= 0) {
      return false
    }
    await new Promise((resolve) => setTimeout(resolve, delay))
  }
  return false
}

export type StartupDraftReadinessOptions = {
  timeoutMs?: number
  requireComposerMarker?: boolean
  signal?: AbortSignal
  /** Vetoes a ready signal whose screen still holds something the input must not answer; the
   *  scan continues, so the agent's next marker or quiet window asks again. */
  accept?: (ptyId: string) => boolean | Promise<boolean>
  /**
   * For a launched agent. With it, only output after the shell's last `?2004l` counts, since the
   * shell's own prompt enables bracketed paste too, and a ready signal is dropped while a shell is
   * proven in front: the launch line has not run yet, or the agent exited.
   */
  isShellInFront?: (ptyId: string) => Promise<boolean>
  /** Enter follows the paste, so the agent's submit signal is waited for instead of its draft one. */
  submit?: boolean
}

export function waitForWorktreeStartupDraft(
  host: WorktreeStartupReadinessHost,
  handle: string,
  agent: TuiAgent,
  options: StartupDraftReadinessOptions = {}
): Promise<string | null> {
  const ptyId = host.getPtyId(handle)
  if (!ptyId || options.signal?.aborted) {
    return Promise.resolve(null)
  }
  const signal = resolvePasteReadySignal(TUI_AGENT_CONFIG[agent], options.submit === true)
  const isShellInFront = options.isShellInFront
  return new Promise((resolve) => {
    let settled = false
    let scanner = createDraftPasteReadyScanner(signal)
    let quietTimer: NodeJS.Timeout | null = null
    // A submit signal's fallback: once its grace elapses, every read that still asks for it is a
    // ready signal, settled like any other.
    let graceTimer: NodeJS.Timeout | null = null
    let graceElapsed = false
    let hardTimer: NodeJS.Timeout | null = null
    let deadlineCheckTimer: NodeJS.Timeout | null = null
    let unsubscribe: (() => void) | null = null
    // Bumped at each shell hand-off: a check begun before one must not settle the wait after it.
    let handoffs = 0
    let handoffCarry = ''
    let checking = false
    /** The hand-off count at a signal that fired while a check ran. */
    let recheckAt: number | null = null
    const onAbort = (): void => finish(null)
    const finish = (value: string | null): void => {
      if (settled) {
        return
      }
      settled = true
      if (quietTimer) {
        clearTimeout(quietTimer)
      }
      clearGrace()
      if (hardTimer) {
        clearTimeout(hardTimer)
      }
      if (deadlineCheckTimer) {
        clearTimeout(deadlineCheckTimer)
      }
      unsubscribe?.()
      options.signal?.removeEventListener('abort', onAbort)
      resolve(value)
    }
    const clearGrace = (): void => {
      if (graceTimer) {
        clearTimeout(graceTimer)
        graceTimer = null
      }
      graceElapsed = false
    }
    /** The screen holds nothing the input must not answer and no shell is proven in front. */
    const passesSettleChecks = async (): Promise<boolean> =>
      (!options.accept || (await options.accept(ptyId))) &&
      !(isShellInFront && (await isShellInFront(ptyId)))
    /** Settles a fired signal once its screen is clear and no shell is proven in front. */
    const settleSignal = async (signalHandoffs: number): Promise<void> => {
      checking = true
      try {
        if (!(await passesSettleChecks())) {
          return
        }
        if (signalHandoffs === handoffs) {
          finish(ptyId)
        }
      } catch {
        // A check that failed is no settle; the agent's next signal asks again.
      } finally {
        checking = false
        const next = recheckAt
        recheckAt = null
        if (next === handoffs && !settled) {
          void settleSignal(next)
        }
      }
    }
    const onSignal = (): void => {
      if (checking) {
        recheckAt = handoffs
        return
      }
      void settleSignal(handoffs)
    }
    /** The part of a chunk after the shell's last hand-off in it, resetting the scan at one. */
    const sinceShellHandoff = (chunk: string): string => {
      const window = handoffCarry + chunk
      // Why 7: one short of the sequence, so a split one is rejoined and never counted twice.
      handoffCarry = window.slice(-(DECRST_BRACKETED_PASTE.length - 1))
      const handoff = window.lastIndexOf(DECRST_BRACKETED_PASTE)
      if (handoff === -1) {
        return chunk
      }
      handoffs += 1
      scanner = createDraftPasteReadyScanner(signal)
      if (quietTimer) {
        clearTimeout(quietTimer)
        quietTimer = null
      }
      clearGrace()
      return window.slice(handoff + DECRST_BRACKETED_PASTE.length)
    }
    const observe = (chunk: string): void => {
      if (settled) {
        return
      }
      const data = isShellInFront ? sinceShellHandoff(chunk) : chunk
      const result = scanner.observe(data)
      if (result.ready) {
        return onSignal()
      }
      if (result.readyAfterMs === null) {
        clearGrace()
      } else if (typeof result.readyAfterMs === 'number') {
        if (graceElapsed) {
          onSignal()
        } else if (!graceTimer) {
          graceTimer = setTimeout(() => {
            graceTimer = null
            graceElapsed = true
            onSignal()
          }, result.readyAfterMs)
        }
      }
      if (result.armQuietTimer && !options.requireComposerMarker) {
        if (quietTimer) {
          clearTimeout(quietTimer)
        }
        quietTimer = setTimeout(onSignal, BRACKETED_PASTE_QUIET_MS)
      }
    }
    options.signal?.addEventListener('abort', onAbort)
    unsubscribe = host.subscribeToData(ptyId, observe)
    // A deadline inside a pending grace is the box rule's verdict, so it gets one last settle check.
    const onDeadline = (): void => {
      if (!graceTimer && !graceElapsed) {
        return finish(null)
      }
      const deadlineHandoffs = handoffs
      deadlineCheckTimer = setTimeout(() => finish(null), DEADLINE_SETTLE_CHECK_MS)
      void passesSettleChecks().then(
        (passes) => finish(passes && deadlineHandoffs === handoffs ? ptyId : null),
        () => finish(null)
      )
    }
    hardTimer = setTimeout(onDeadline, options.timeoutMs ?? resolveDraftPasteReadyTimeoutMs(agent))
    const replay = host.readRecentOutput(ptyId)
    if (replay) {
      observe(replay)
    }
  })
}
