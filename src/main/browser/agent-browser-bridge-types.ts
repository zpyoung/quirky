import type { ChildProcess } from 'node:child_process'
import type { CdpWsProxy } from './cdp-ws-proxy'
import type { BrowserError } from './cdp-bridge'

// Why: must exceed agent-browser's internal timeouts (goto 30s, wait 60s) so the bridge never kills a command before its own timeout fires.
export const EXEC_TIMEOUT_MS = 90_000
export const CONSECUTIVE_TIMEOUT_LIMIT = 3
export const STALE_SESSION_CLOSE_TIMEOUT_MS = 3_000
export const AGENT_BROWSER_EXIT_DRAIN_MS = 500
// Why separate from EXEC_TIMEOUT_MS: a close is a member of the 20s will-quit barrier and must finish well inside it.
export const AGENT_BROWSER_CLEANUP_TIMEOUT_MS = 5_000
export const AGENT_BROWSER_CLEANUP_CONCURRENCY = 4
export const EMBEDDED_NAVIGATION_TIMEOUT_MS = 30_000
export const AGENT_BROWSER_TEXT_ARGUMENT_MAX_BYTES = 8 * 1024
export const AGENT_BROWSER_CLIPBOARD_WRITE_MAX_BYTES = AGENT_BROWSER_TEXT_ARGUMENT_MAX_BYTES

export type SessionState = {
  proxy: CdpWsProxy
  cdpEndpoint: string
  initialized: boolean
  consecutiveTimeouts: number
  // Why: track active interception patterns so they can be re-enabled after session restart
  activeInterceptPatterns: string[]
  activeCapture: boolean
  // Why: the daemon retires itself once idle; the gap since the last command is how the bridge notices.
  lastCommandAt: number
  // Why: verify the tab is alive at execution time, not just enqueue time — queue delay can destroy it in between.
  webContentsId: number
  activeProcess: ChildProcess | null
  // agent-browser keeps the `snapshot --delta` baseline in this session's daemon.
  hasDeltaBaseline?: boolean
  clearChildFrameNavListener?: () => void
}

export type QueuedCommand = {
  execute: () => Promise<unknown>
  resolve: (value: unknown) => void
  reject: (reason: unknown) => void
}

export type ResolvedBrowserCommandTarget = {
  browserPageId: string
  webContentsId: number
}

/** A route that left a page because its guest went away, which a profile switch also does. */
export type DisplacedRoute = {
  browserPageId: string
  /** An agent was using the page, so its return outranks a person's pick. */
  agentDriven: boolean
  heldPersonSelection: number | undefined
}

export type AgentBrowserCleanupOptions = {
  closeTimeoutMs?: number
  /** Retire only the helper and proxy; commands waiting on the page still run, on a fresh session. */
  keepQueuedCommands?: boolean
}

export type BrowserMouseModifier = 'cmd' | 'ctrl' | 'alt' | 'shift'

export type AgentBrowserExecOptions = {
  envOverrides?: NodeJS.ProcessEnv
  timeoutMs?: number
  timeoutError?: BrowserError
  /** The caller owns stdin, so the command goes as argv; only for Quirky-authored tokens. */
  stdinText?: string
  /** Send tokens as argv so global options apply; only for Quirky-authored or raw CLI tokens. */
  cliArgv?: boolean
}

export type EnqueueTargetedCommandOptions = {
  ensureSession?: boolean
  /** Page actions report what they caused when an agent runs them. */
  reportEffects?: boolean
  // Agent or remote input must not raise the OS file picker. Upload catches the picker itself, and
  // actions without user activation cannot open one.
  blockFileChooser?: boolean
  // Why: text-mutating commands must never fall back to the global tab (may be a worktree the user is viewing).
  requireScopedTarget?: boolean
  // Element arguments that may be snapshot refs.
  elements?: readonly (string | undefined)[]
  rawPassthrough?: boolean
}

export type AgentBrowserBridgeOptions = {
  onTabsChanged?: (worktreeId?: string) => void
}
