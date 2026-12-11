import { AgentHookStartup, listenForAgentHooks } from '../../../shared/agent-hook-startup'
import { checkHookOwnerPresence } from '../../../shared/agent-hook-owner-presence'
import { sameAgentStatusTerminalOwner } from '../../../shared/agent-status-terminal-owner'
import { isSameAgentProcess } from '../../../shared/agent-process-presence'
import type { AgentHookEventPayload } from '../../../shared/agent-hook-listener/listener-event'
import type { ConfirmClaudeHookProcess } from '../local-claude-hook-process'
import { parsePaneKey } from '../../../shared/stable-pane-id'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { randomUUID } from 'node:crypto'
import { reserveQuirkyListenerWhileOpen } from '../../browser/browser-network-tunnel-destination-policy'

import {
  CLAUDE_STATUSLINE_PATHNAME,
  parseClaudeStatusLineBody
} from '../../../shared/claude-statusline-rate-limits'
import { mergeAgentHookRequestHeaders } from '../../../shared/agent-hook-listener/hook-envelope'
import { readRequestBody } from '../../../shared/agent-hook-listener/request-body'
import { resolveHookSource } from '../../../shared/agent-hook-listener/source-routing'
import { HOOK_REQUEST_SLOWLORIS_MS } from '../../../shared/agent-hook-listener/listener-limits'
import { isHookRequestTruncatedError } from '../../../shared/agent-hook-transport-interference'
import { clearAllListenerCaches } from '../../../shared/agent-hook-listener/listener-state'
import { sessionInfoService } from '../../fork-session-info/session-info-service'
import { AgentHookServerStatusHookLifecycle } from './server-status-hook-lifecycle'
import type { AgentHookSource } from '../../../shared/agent-hook-relay'
import type { NormalizedLocalHook } from './server-types'
import { OPENCODE_STARTUP_PROMPT_CLAIM_PATH } from '../../../shared/opencode-startup-prompt'
import {
  CLAUDE_PERMISSION_HOOK_HEADER,
  CLAUDE_PERMISSION_HOOK_VERSION,
  CLAUDE_PERMISSION_PREFLIGHT_PATH,
  ClaudePermissionHookTransport,
  type ClaudePermissionHolds
} from './claude-permission-hook-hold'

type HookServerStartOptions = {
  env?: string
  userDataPath?: string
  endpointNamespace?: string
  statusHooksEnabled?: boolean
}

export abstract class AgentHookServerLifecycle extends AgentHookServerStatusHookLifecycle {
  private readonly startup = new AgentHookStartup()
  private readonly claudePermissionHooks = new ClaudePermissionHookTransport()
  private confirmClaudeHookProcess: ConfirmClaudeHookProcess | undefined

  setClaudeHookProcessConfirmer(confirm: ConfirmClaudeHookProcess): void {
    this.confirmClaudeHookProcess = confirm
  }

  private async admitClaudeHookIdentity(
    event: AgentHookEventPayload
  ): Promise<AgentHookEventPayload | undefined> {
    const previous = this.state.lastStatusByPaneKey.get(event.paneKey)
    const owner = previous?.agentPresence
    if (
      !this.confirmClaudeHookProcess ||
      !previous ||
      previous.providerSessionOnly ||
      owner?.agent !== 'claude' ||
      owner.ended ||
      event.connectionId !== null ||
      event.payload.agentType !== 'claude' ||
      event.providerSessionOnly ||
      event.isReplay
    ) {
      return event
    }
    if (previous.connectionId !== null || !sameAgentStatusTerminalOwner(previous, event)) {
      return undefined
    }
    const sender = event.agentPresence?.process
    const bound = owner.process && this.localClaudeProcessProofs.get(owner.process)
    if (owner.process && !bound) {
      return event
    }
    if (owner.process && bound?.isCurrent()) {
      if (sender && !isSameAgentProcess(sender, owner.process)) {
        return undefined
      }
      return sender && !event.toolAgentId && event.providerSession
        ? event
        : { ...event, providerSession: previous.providerSession }
    }
    if (sender && !event.toolAgentId && !event.agentPresence?.ended) {
      const proof = await this.confirmClaudeHookProcess(event)
      const current = this.state.lastStatusByPaneKey.get(event.paneKey)
      if (
        proof === 'different-owner' ||
        !current ||
        current.agentPresence !== owner ||
        !sameAgentStatusTerminalOwner(current, event) ||
        current.terminalHandle !== previous.terminalHandle
      ) {
        return undefined
      }
      if (proof !== 'unverifiable' && proof.isCurrent()) {
        this.localClaudeProcessProofs.set(sender, proof)
        this.provenClaudeHookSenders.add(event)
        return event
      }
    }
    // An old host can still report status; it cannot attest which process or conversation owns it.
    return bound ? undefined : { ...event, agentPresence: undefined, providerSession: undefined }
  }

  setClaudePermissionHolds(holds: ClaudePermissionHolds | null): void {
    this.claudePermissionHooks.set(holds)
  }

  protected applyLiveHookStatus(
    source: AgentHookSource,
    body: unknown,
    event: AgentHookEventPayload,
    normalized: NormalizedLocalHook
  ) {
    this.recordCurrentAuthorityObservation(event)
    this.workerTerminalToolCalls.observe(event)
    const enriched = this.applyNormalizedStatus(event, normalized.onAccepted)
    if (enriched) {
      this.checkAgentPresenceAfterHook(event, enriched)
      if (source === 'copilot') {
        if (normalized.copilotStopTranscript) {
          this.scheduleCopilotReplyRetry(enriched, normalized.copilotStopTranscript)
        }
      } else {
        this.scheduleAssistantMessageRetry(source, body, enriched)
      }
      this.scheduleTranscriptPoll(source, body, enriched)
    }
    return enriched
  }

  override setStatusHooksEnabled(enabled: boolean): void {
    if (!enabled) {
      this.claudePermissionHooks.drain()
    }
    super.setStatusHooksEnabled(enabled)
  }

  /** Start the loopback listener after hydration and spool replay have settled. */
  start(options?: HookServerStartOptions): Promise<void> {
    return this.startup.start((isCurrent) => this.startListener(options, isCurrent))
  }

  private async startListener(
    options: HookServerStartOptions | undefined,
    isCurrent: () => boolean
  ): Promise<void> {
    if (this.server) {
      if (options?.statusHooksEnabled !== undefined) {
        this.setStatusHooksEnabled(options.statusHooksEnabled)
      }
      return
    }
    this.statusHooksEnabled = options?.statusHooksEnabled !== false

    if (options?.env) {
      this.env = options.env
    }
    if (options?.userDataPath) {
      // Why: dev builds share one userData path; namespace per instance while packaged keeps the stable path for PTY reconnect.
      this.configureEndpointPaths(options.userDataPath, options.endpointNamespace)
    }
    this.token = randomUUID()
    this.endpointFileWritten = false
    this.closeStatusSnapshotWriter()
    if (this.statusHooksEnabled) {
      await this.initializeStatusHookOwner()
    }
    if (!isCurrent()) {
      return
    }
    const handleRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
      if (req.method !== 'POST') {
        res.writeHead(404)
        res.end()
        return
      }
      // Why: authenticate before spending work reading an untrusted body.
      if (req.headers['x-quirky-agent-hook-token'] !== this.token) {
        res.writeHead(403)
        res.end()
        return
      }
      const statusHookGeneration = this.statusHookGeneration
      const isStatusCurrent = () =>
        isCurrent() && this.statusHooksEnabled && this.statusHookGeneration === statusHookGeneration
      // Why: bound request time so a stalled client can't hold a socket open (slowloris).
      // Why: track our own destroy so the slowloris cap can't be misread as outside interference.
      let destroyedBySlowlorisCap = false
      req.setTimeout(HOOK_REQUEST_SLOWLORIS_MS, () => {
        destroyedBySlowlorisCap = true
        req.destroy()
      })
      const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname
      try {
        const body = await readRequestBody(req)
        if (pathname === CLAUDE_PERMISSION_PREFLIGHT_PATH) {
          res.writeHead(isStatusCurrent() && this.claudePermissionHooks.canHold() ? 204 : 404)
          res.end()
          return
        }
        if (!isCurrent()) {
          res.writeHead(204)
          res.end()
          return
        }
        if (pathname === OPENCODE_STARTUP_PROMPT_CLAIM_PATH) {
          res.writeHead(200, { 'content-type': 'application/json' })
          const claim = this.onStartupPromptClaim?.(body)
          res.end(
            JSON.stringify({
              allowed: claim === true,
              ...(claim === 'pending' ? { pending: true } : {})
            })
          )
          return
        }
        if (!isStatusCurrent()) {
          res.writeHead(404)
          res.end()
          return
        }
        await this.initializeStatusHookOwner()
        if (!isStatusCurrent()) {
          res.writeHead(404)
          res.end()
          return
        }
        if (pathname === CLAUDE_STATUSLINE_PATHNAME) {
          sessionInfoService.ingestStatusLineBody(body)
          const statusLineEvent = parseClaudeStatusLineBody(body)
          if (statusLineEvent) {
            this.onClaudeStatusLine?.(statusLineEvent)
          }
          res.writeHead(204)
          res.end()
          return
        }
        const source = resolveHookSource(pathname)
        if (!source) {
          res.writeHead(404)
          res.end()
          return
        }
        // Why: merge transport headers before normalization so relay-compatible fields have one canonical path.
        const hookBody = mergeAgentHookRequestHeaders(body, req.headers)
        const aliasedBody = this.normalizeHookBodyPaneKeyAlias(hookBody)
        if (await this.ingestTmuxHook(source, aliasedBody)) {
          res.writeHead(204)
          res.end()
          return
        }
        await checkHookOwnerPresence(this.state, source, aliasedBody, this.env, (paneKey) =>
          this.checkAgentPresence(paneKey)
        )
        if (!isStatusCurrent()) {
          res.writeHead(204)
          res.end()
          return
        }
        const normalized = this.normalizeLocalHookPayload(source, aliasedBody)
        if (source === 'claude' && normalized.event) {
          normalized.event = (await this.admitClaudeHookIdentity(normalized.event)) ?? null
          if (!isStatusCurrent()) {
            res.writeHead(204)
            res.end()
            return
          }
        }
        if (source === 'muse' && !normalized.event) {
          this.rearmIgnoredMuseHook(aliasedBody)
        }
        const statusDisposition = normalized.event
          ? this.getAgentStatusDisposition(normalized.event.paneKey, {
              source,
              hookEventName: normalized.event.hookEventName,
              isReplay: normalized.event.isReplay,
              hasExplicitPrompt: normalized.event.hasExplicitPrompt,
              launchToken: normalized.event.launchToken
            })
          : 'suppress'
        if (normalized.event && statusDisposition !== 'suppress') {
          const restartedAuthority =
            statusDisposition === 'restart' && source === 'omp'
              ? this.restoreRetiredStatusRestart(normalized.event.paneKey)
              : undefined
          const event =
            statusDisposition === 'restart'
              ? {
                  ...normalized.event,
                  launchToken: undefined,
                  ...(restartedAuthority
                    ? {
                        ...restartedAuthority,
                        tabId: parsePaneKey(restartedAuthority.paneKey)?.tabId
                      }
                    : {})
                }
              : normalized.event
          if (statusDisposition === 'restart') {
            if (this.provenClaudeHookSenders.delete(normalized.event)) {
              this.provenClaudeHookSenders.add(event)
            }
            // Why: a retired pane accepting a new turn is a different agent session behind the
            // same key — later observations must not be ordered against the retired one.
            this.observations.rebind(event.paneKey)
          }
          const decisionHook =
            req.headers[CLAUDE_PERMISSION_HOOK_HEADER] === CLAUDE_PERMISSION_HOOK_VERSION
          const mayHoldClaudePermission =
            source === 'claude' && !this.claudePermissionHooks.observe(event, decisionHook)
          const enriched = this.applyLiveHookStatus(source, aliasedBody, event, normalized)
          if (
            enriched &&
            mayHoldClaudePermission &&
            this.claudePermissionHooks.accept(req, res, event, enriched, body)
          ) {
            return
          }
        }
        res.writeHead(204)
        res.end()
      } catch (error) {
        const interrupted = isHookRequestTruncatedError(error) && !destroyedBySlowlorisCap
        const source = resolveHookSource(pathname)
        // A TCP reset can destroy the response before the body reader rejects.
        if (interrupted && source) {
          this.transportInterference.record({ source, error })
        }
        if (res.destroyed || res.writableEnded) {
          return
        }
        if (pathname === CLAUDE_PERMISSION_PREFLIGHT_PATH) {
          res.writeHead(404)
          res.end()
          return
        }
        if (pathname === OPENCODE_STARTUP_PROMPT_CLAIM_PATH) {
          if (interrupted) {
            res.writeHead(503)
            res.end()
            return
          }
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end('{"allowed":false}')
          return
        }
        // Why: fail open — return success on malformed payloads so a broken hook never blocks the agent.
        res.writeHead(204)
        res.end()
      }
    }
    // Why: node ignores a returned promise, so the handler must settle it itself; handleRequest never rejects.
    this.server = createServer((req, res) => {
      void handleRequest(req, res)
    })
    const server = this.server
    try {
      reserveQuirkyListenerWhileOpen(server)
      await listenForAgentHooks(
        server,
        0,
        isCurrent,
        () => {
          const address = server.address()
          if (address && typeof address === 'object') {
            this.port = address.port
          }
          this.maybeWriteEndpointFile()
        },
        (error) => console.error('[agent-hooks] server error', error)
      )
    } catch (error) {
      this.rollbackTransportStart()
      throw error
    }
    if (isCurrent() && this.statusHooksEnabled) {
      this.startOpenCodeBinderLoop()
    }
  }

  private rollbackTransportStart(): void {
    this.server?.close()
    this.server = null
    this.port = 0
    this.token = ''
    this.endpointFileWritten = false
  }

  /** `keepStatus`: quit only. The chat teardown after it still reads each chat's subagents and
   *  background tasks from the status store to decide what to offer to resume; exit frees it. */
  stop(options?: { keepStatus?: boolean }): void {
    this.startup.stop()
    this.claudePermissionHooks.set(null)
    // Terminal status may still have a pending write while hook ingress is disabled.
    if (this.statusHooksEnabled || this.statusPersistTimer) {
      this.flushStatusPersistSync()
    }
    this.stopOpenCodeBinderLoop()
    this.stopTmuxStatus()
    this.rollbackTransportStart()
    this.env = 'production'
    this.onAgentStatus = null
    this.onClaudeStatusLine = null
    this.clearStartupPromptClaims?.()
    this.clearStartupPromptClaims = null
    this.onStartupPromptClaim = null
    this.onPaneStatusCleared = null
    this.transportInterference.reset()
    this.clearAllAssistantMessageRetries()
    this.hookSilenceRechecks.clear()
    this.programStatusFacetRepublishes.clear()
    this.clearAllTranscriptPolls()
    this.claudeOwedNotificationExpiry.clearAll()
    this.endpointDir = null
    this.endpointFilePathCache = null
    this.endpointFileWritten = false
    this.lastStatusFilePath = null
    this.closeStatusSnapshotWriter()
    this.runtimeObservedStatusPaneKeys.clear()
    this.paneKeyByTerminalHandle.clear()
    this.hydratedAuthorityCommitments = Object.freeze([])
    this.hydratedLaunchTokenHashByPaneKey.clear()
    this.persistedAuthorityCommitmentsByPaneKey.clear()
    this.revokedHydratedAuthorityCommitments = new WeakSet()
    this.currentAuthorityObservations.clear()
    this.promptSentDedupeByPaneKey.clear()
    this.closedAgentStatusTabIds.clear()
    this.closedAgentStatusPaneKeys.clear()
    this.restartedStatusLaunchTokenHashByPaneKey.clear()
    this.retiredPaneFencesByKey.clear()
    this.connectionTimestampWatermarkById.clear()
    this.evidenceObservedAtByPaneKey.clear()
    this.programStatusFacets.clear()
    this.workerTerminalToolCalls.clear()
    this.activeHookTurnCompletedAtByPaneKey.clear()
    this.legacyPaneKeyAliases.clear()
    this.paneKeyAliasPersistenceListener = null
    this.ownerStateInitialized = false
    // Why: don't unlink the endpoint file — a stale file matches fail-open and avoids a TOCTOU race with a concurrent Quirky.
    clearAllListenerCaches(this.state)
    if (!options?.keepStatus) {
      this.resetCanonicalStatus()
      this.notifyStatusChangeListeners()
    }
    this.paneStatusClearListeners.clear()
    this.statusDropListeners.clear()
    this.statusChangeListeners.clear()
    this.statusFreshnessListeners.clear()
    this.providerSessionChangeListeners.clear()
    this.enrichedStatusListeners.clear()
    this.statusRowMutationListeners.clear()
  }
}
