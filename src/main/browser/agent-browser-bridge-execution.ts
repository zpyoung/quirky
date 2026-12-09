import { execFile } from 'node:child_process'
import type { WebContents } from 'electron'
import { BrowserError } from './cdp-bridge'
import {
  isCdpProxyRejectedError,
  isTabClosedTransportError,
  pageUnavailableMessageForSession
} from './agent-browser-bridge-process'
import { translateResult } from './agent-browser-bridge-result'
import {
  AGENT_BROWSER_BATCH_ARGS,
  agentBrowserBatchInput,
  agentBrowserResultMintsRefs
} from './agent-browser-batch-command'
import { AgentBrowserBridgeTabs } from './agent-browser-bridge-tabs'
import { assertRemoteCliBrowserAccess } from '../runtime/desktop-browser-bridge/remote-cli-browser-scope'
import { assertExpectedPageUrlForStep } from './browser-expected-page-url'
import { QUIRKY_TAB_SESSION_PREFIX } from './agent-browser-orphan-sweep'
import { canSkipAgentBrowserSessionReset } from './agent-browser-session-reset'
import {
  AGENT_BROWSER_CLEANUP_TIMEOUT_MS,
  STALE_SESSION_CLOSE_TIMEOUT_MS,
  type AgentBrowserCleanupOptions,
  type AgentBrowserExecOptions,
  type SessionState,
  type ResolvedBrowserCommandTarget
} from './agent-browser-bridge-types'

// These act on an element with no pointer input, so the agent cursor is shown on it first.
const ELEMENT_COMMANDS_WITHOUT_POINTER = new Set(['check', 'uncheck', 'select', 'focus'])

export abstract class AgentBrowserBridgeExecution extends AgentBrowserBridgeTabs {
  protected abstract destroySession(
    sessionName: string,
    options?: AgentBrowserCleanupOptions
  ): Promise<void>

  protected abstract runAgentBrowserRaw(
    sessionName: string,
    args: string[],
    execOptions?: AgentBrowserExecOptions
  ): Promise<string>

  protected requireTargetWebContents(target: ResolvedBrowserCommandTarget): WebContents {
    const wc = this.getWebContents(target.webContentsId)
    if (!wc || wc.isDestroyed()) {
      throw this.createPageUnavailableError(`${QUIRKY_TAB_SESSION_PREFIX}${target.browserPageId}`)
    }
    return wc
  }

  /** The committed URL, then the target of a main-frame navigation that will replace its document. */
  protected livePageUrls(target: ResolvedBrowserCommandTarget): string[] {
    const wc = this.requireTargetWebContents(target)
    const inFlightUrl = this.browserManager.getInFlightNavigationUrl(wc)
    return inFlightUrl === null ? [wc.getURL()] : [wc.getURL(), inFlightUrl]
  }

  /**
   * Notice that the daemon retired itself between two commands.
   *
   * A replacement daemon still serves the page (every call reasserts `--cdp`)
   * but carries none of the session's network routes, so without this the
   * interception the caller configured is silently gone (#16367).
   */
  protected reinitializeIfDaemonIdledOut(sessionName: string, session: SessionState): void {
    if (!this.isDaemonIdledOut(session)) {
      return
    }
    session.initialized = false
    session.hasDeltaBaseline = false
    if (session.activeInterceptPatterns.length > 0) {
      this.pendingInterceptRestore.set(sessionName, [...session.activeInterceptPatterns])
    }
  }

  protected assertCommandAdmission(): void {
    if (this.shutdownStarted) {
      throw new BrowserError('browser_owner_unavailable', 'Browser runtime is shutting down')
    }
  }

  protected async execAgentBrowser(
    sessionName: string,
    commandArgs: string[],
    execOptions?: AgentBrowserExecOptions
  ): Promise<unknown> {
    const session = this.sessions.get(sessionName)
    if (!session) {
      // Why: a queued command can run after a concurrent close deleted the session — surface a tab-lifecycle error, not an opaque failure.
      throw this.createPageUnavailableError(sessionName)
    }

    // Why: the webContents can be destroyed during queue delay — check here to avoid cryptic Electron debugger errors.
    if (!this.getWebContents(session.webContentsId)) {
      await this.destroySession(sessionName)
      throw this.createPageUnavailableError(sessionName)
    }

    // Why: a command can spawn several helpers in turn; none may start after a host's revocation.
    assertRemoteCliBrowserAccess(session.webContentsId)
    assertExpectedPageUrlForStep()
    this.reinitializeIfDaemonIdledOut(sessionName, session)
    session.lastCommandAt = Date.now()

    const managesInterceptRoutes =
      commandArgs[0] === 'network' && (commandArgs[1] === 'route' || commandArgs[1] === 'unroute')

    const needsInit = !session.initialized

    const pointAtTarget = ELEMENT_COMMANDS_WITHOUT_POINTER.has(commandArgs[0] ?? '')
    if (pointAtTarget) {
      session.proxy.pointAtNextNode(true)
    }
    let stdout: string
    try {
      stdout = await this.runAgentBrowserCommand(sessionName, session, commandArgs, execOptions)
    } finally {
      if (pointAtTarget) {
        session.proxy.pointAtNextNode(false)
      }
    }
    const translated = translateResult(stdout, execOptions)

    if (!translated.ok) {
      throw this.createCommandError(
        sessionName,
        translated.error.message,
        translated.error.code,
        session.webContentsId
      )
    }

    if (agentBrowserResultMintsRefs(translated.result)) {
      const browserPageId = this.resolveTabIdSafe(session.webContentsId)
      if (browserPageId) {
        this.recordRefPage(browserPageId)
      }
    }

    // Why: mark initialized only after success, so a failed first --cdp connection retries with --cdp.
    if (needsInit) {
      session.initialized = true

      // Why: a process swap loses intercept patterns — restore them now unless the caller's first command reconfigured routing.
      const pendingPatterns = managesInterceptRoutes
        ? undefined
        : this.pendingInterceptRestore.get(sessionName)
      if (pendingPatterns && pendingPatterns.length > 0) {
        this.pendingInterceptRestore.delete(sessionName)
        try {
          const urlPattern = pendingPatterns[0] ?? '**/*'
          await this.runAgentBrowserCommand(sessionName, session, ['network', 'route', urlPattern])
          session.activeInterceptPatterns = pendingPatterns
        } catch {
          // Why: intercept restore is best-effort — don't fail the user's command if the new page can't support it.
        }
      }
    }

    return translated.result
  }

  private runAgentBrowserCommand(
    sessionName: string,
    session: SessionState,
    commandArgs: string[],
    execOptions?: AgentBrowserExecOptions
  ): Promise<string> {
    // Why: a restarted named daemon auto-launches Chrome unless every invocation reasserts Quirky's CDP owner.
    const args = ['--session', sessionName, '--cdp', session.cdpEndpoint]
    // Why: a caller's own stdin (eval --stdin) cannot share the pipe with batch input.
    if (!execOptions?.cliArgv && execOptions?.stdinText === undefined) {
      return this.runAgentBrowserRaw(sessionName, [...args, ...AGENT_BROWSER_BATCH_ARGS], {
        ...execOptions,
        stdinText: agentBrowserBatchInput(commandArgs)
      })
    }
    // Why: exec passthrough can produce a large argv; spreading into push risks V8 argument limits.
    for (const commandArg of commandArgs) {
      args.push(commandArg)
    }
    args.push('--json')
    return this.runAgentBrowserRaw(sessionName, args, execOptions)
  }

  protected createPageUnavailableError(sessionName: string): BrowserError {
    return new BrowserError('browser_tab_not_found', pageUnavailableMessageForSession(sessionName))
  }

  protected closeStaleAgentBrowserSession(sessionName: string): Promise<void> {
    if (
      canSkipAgentBrowserSessionReset({
        ownsSocketDirectory: this.ownsAgentBrowserSocketDirectory,
        socketDirectory: this.agentBrowserEnv.AGENT_BROWSER_SOCKET_DIR,
        sessionName
      })
    ) {
      return Promise.resolve()
    }
    return new Promise((resolve, reject) => {
      let child: ReturnType<typeof execFile> | null = null
      let settled = false

      const finish = (error?: Error): void => {
        if (settled) {
          return
        }
        settled = true
        clearTimeout(timeout)
        if (error) {
          reject(error)
        } else {
          resolve()
        }
      }

      // Why: proceeding after an unverified close can reuse a daemon that owns an unrelated browser.
      const timeout = setTimeout(() => {
        child?.kill()
        finish(
          new BrowserError(
            'browser_owner_unavailable',
            `Could not reset stale helper session ${sessionName}; retry after agent-browser exits`
          )
        )
      }, STALE_SESSION_CLOSE_TIMEOUT_MS)

      try {
        child = execFile(
          this.agentBrowserBin,
          ['--session', sessionName, 'close'],
          // Why windowsHide: agent-browser is console-subsystem and Quirky's main
          // process owns no console, so each spawn gets a fresh visible conhost
          // that takes foreground -- keystrokes typed into a terminal at that
          // moment land in the black box (#14543).
          {
            env: this.agentBrowserEnv,
            timeout: STALE_SESSION_CLOSE_TIMEOUT_MS,
            windowsHide: true
          },
          (error) =>
            finish(
              error
                ? new BrowserError(
                    'browser_owner_unavailable',
                    `Could not reset stale helper session ${sessionName}: ${error.message}`
                  )
                : undefined
            )
        )
      } catch (error) {
        finish(
          new BrowserError(
            'browser_owner_unavailable',
            `Could not reset stale helper session ${sessionName}: ${error instanceof Error ? error.message : String(error)}`
          )
        )
      }
    })
  }

  protected createCommandError(
    sessionName: string,
    message: string,
    fallbackCode: string,
    webContentsId?: number
  ): BrowserError {
    // Why: CDP "connection refused" can also mean a real proxy failure — only map to closed-page when the target is confirmed gone.
    if (
      fallbackCode === 'browser_error' &&
      isTabClosedTransportError(message) &&
      this.isSessionTargetClosed(sessionName, webContentsId)
    ) {
      return this.createPageUnavailableError(sessionName)
    }
    if (isCdpProxyRejectedError(message)) {
      // The helper named a proxy endpoint this session no longer serves; start the next command fresh.
      void this.destroySession(sessionName, {
        closeTimeoutMs: AGENT_BROWSER_CLEANUP_TIMEOUT_MS,
        keepQueuedCommands: true
      })
      return new BrowserError(
        'browser_error',
        `The agent-browser helper was refused by Quirky's browser proxy (${message}). The helper session was reset; retry the command.`
      )
    }
    return new BrowserError(fallbackCode, message)
  }

  protected isSessionTargetClosed(sessionName: string, webContentsId?: number): boolean {
    const session = this.sessions.get(sessionName)
    if (!session) {
      return true
    }
    const targetWebContentsId = webContentsId ?? session.webContentsId
    return !this.getWebContents(targetWebContentsId)
  }
}
