import type { Socket } from 'node:net'
import { ptyForegroundExitWatchSchema } from '../../shared/pty-foreground-exit-watch'
import { DaemonForegroundExitWatches } from './daemon-foreground-exit-watches'
import { handleDaemonTerminalKill } from './daemon-terminal-kill'
import { handleDaemonFencedTermination } from './daemon-fenced-termination'
import { performance } from 'node:perf_hooks'
import { setPtyOwnerHostColors } from '../../shared/pty-owner-color-query-colors'
import type { ConnectedDaemonClient, DaemonClientConnections } from './daemon-client-connections'
import type { DaemonFileLog } from './daemon-file-log'
import type { DaemonPtySpawnPreparations } from './daemon-pty-spawn-preparations'
import type { DaemonServerLifecycle } from './daemon-server-lifecycle'
import type { DaemonSessionAttachments } from './daemon-session-attachments'
import type { DaemonSessionBackgroundRouting } from './daemon-session-background-routing'
import { recordDaemonStreamBacklogEvent } from './daemon-stream-backlog-probe'
import type { DaemonStreamDataBatcher } from './daemon-stream-data-batcher'
import type { DaemonTerminalAdmission } from './daemon-terminal-admission'
import { DaemonHealthRequests } from './daemon-health-requests'
import type { TerminalHistorySeedTransferRegistry } from './terminal-history-seed-transfer-registry'
import type { TerminalHost } from './terminal-host'
import type { ProviderRelayHost } from './provider-relay/provider-relay-host'
import { NOTIFY_PREFIX, SessionNotFoundError, type DaemonRequest } from './types'
import { isSettledWrite } from '../../shared/pty-write-settlement'

type DaemonRequestRouterOptions = {
  host: TerminalHost
  connections: DaemonClientConnections
  lifecycle: DaemonServerLifecycle
  admission: DaemonTerminalAdmission
  preparations: DaemonPtySpawnPreparations
  attachments: DaemonSessionAttachments
  historySeedTransfers: TerminalHistorySeedTransferRegistry
  sessionBackgroundRouting: DaemonSessionBackgroundRouting
  streamDataBatcher: DaemonStreamDataBatcher
  ptySpawnHealthCheck: () => Promise<void>
  log: DaemonFileLog
  relays: ProviderRelayHost
  reportRelayInventory: boolean
  disposeSessionOwners: () => Promise<void>
}

export class DaemonRequestRouter {
  private readonly health: DaemonHealthRequests
  private readonly foregroundExitWatches = new DaemonForegroundExitWatches()

  constructor(private readonly options: DaemonRequestRouterOptions) {
    this.health = new DaemonHealthRequests(options.ptySpawnHealthCheck, options.log)
  }

  async route(clientId: string, request: DaemonRequest, socket?: Socket): Promise<unknown> {
    const client = this.options.connections.get(clientId)
    switch (request.type) {
      case 'relaySpawn':
      case 'relayAttach':
      case 'relayWrite':
      case 'relayAck':
      case 'relayClose':
      case 'relayList':
      case 'relayDetach':
        throw new Error('Relay requests must be handled on the authenticated connection')
      case 'startHistorySeedTransfer': {
        if (!client?.authenticatedPairEstablished || client.streamSocket === null) {
          throw new Error('Daemon client connection is incomplete; reconnect')
        }
        return {
          transferId: this.options.historySeedTransfers.start(clientId, request.payload)
        }
      }
      case 'appendHistorySeedTransfer':
        this.options.historySeedTransfers.append(
          clientId,
          request.payload.transferId,
          request.payload.index,
          request.payload.data
        )
        return {}
      case 'finishHistorySeedTransfer':
        this.options.historySeedTransfers.finish(clientId, request.payload.transferId)
        return {}
      case 'abortHistorySeedTransfer':
        this.options.historySeedTransfers.abort(clientId, request.payload.transferId)
        return {}
      case 'createOrAttach':
        return this.options.admission.createOrAttach(clientId, request)
      case 'cancelCreateOrAttach':
        return {
          canceled: this.options.preparations.cancel(request.payload.sessionId, {
            clientId,
            ...(typeof request.payload.requestId === 'string'
              ? { requestId: request.payload.requestId }
              : {})
          })
        }
      case 'closeStartupQueryAuthority':
        return {
          appliedSeq: this.options.host.closeStartupQueryAuthority(request.payload.sessionId)
        }
      case 'setColorQueryReplyColors':
        setPtyOwnerHostColors(request.payload.colors)
        return {}
      case 'write':
        return this.write(
          client,
          request.payload.sessionId,
          request.payload.data,
          request.payload.settleWrite === true && !request.id.startsWith(NOTIFY_PREFIX)
        )
      case 'resize':
        return this.resize(
          client,
          request.payload.sessionId,
          request.payload.cols,
          request.payload.rows
        )
      case 'pausePty':
        this.options.host.pauseProducer(request.payload.sessionId)
        return {}
      case 'resumePty':
        this.options.host.resumeProducer(request.payload.sessionId)
        return {}
      case 'setSessionBackground':
        return this.options.sessionBackgroundRouting.setBackground(
          request.payload.sessionId,
          request.payload.background === true
        )
      case 'kill':
        if (
          request.payload.expectedIncarnationId !== undefined ||
          request.payload.requireNoAgentOwner !== undefined ||
          request.payload.requireUnattached !== undefined
        ) {
          return handleDaemonFencedTermination(request.payload, this.options)
        }
        return handleDaemonTerminalKill(clientId, request.payload, this.options)
      case 'signal':
        this.options.host.signal(request.payload.sessionId, request.payload.signal)
        return {}
      case 'detach':
        this.options.attachments.detachSessionForClient(request.payload.sessionId, clientId)
        this.options.log.log('session-detached', { sessionId: request.payload.sessionId })
        return {}
      case 'getCwd':
        return { cwd: await this.options.host.getCwd(request.payload.sessionId) }
      case 'getForegroundProcess':
        return {
          foregroundProcess: this.options.host.getForegroundProcess(request.payload.sessionId)
        }
      case 'inspectProcess': {
        const options = {
          ...(request.payload.expectedIncarnationId
            ? { expectedIncarnationId: request.payload.expectedIncarnationId }
            : {}),
          ...(request.payload.steadyState === true ? { steadyState: true } : {}),
          ...(request.payload.ignoreDetached === true ? { ignoreDetached: true } : {})
        }
        return Object.keys(options).length > 0
          ? this.options.host.inspectProcess(request.payload.sessionId, options)
          : this.options.host.inspectProcess(request.payload.sessionId)
      }
      case 'foregroundExitWatch': {
        const parsed = ptyForegroundExitWatchSchema.safeParse(request.payload)
        if (
          !parsed.success ||
          !socket ||
          socket !== client?.controlSocket ||
          !client.authenticatedPairEstablished ||
          !client.streamSocket
        ) {
          return null
        }
        const { id, incarnationId } = parsed.data
        const stream = client.streamSocket
        const attachment = this.options.attachments.attachmentTokenForSession(id)
        return this.foregroundExitWatches.route(
          socket,
          parsed.data,
          () =>
            !socket.destroyed &&
            !stream.destroyed &&
            this.options.connections.get(clientId) === client &&
            client.streamSocket === stream &&
            attachment !== undefined &&
            this.options.attachments.attachmentTokenForSession(id) === attachment &&
            this.options.attachments.clientIdForSession(id) === clientId &&
            this.options.host.sessionIncarnation(id) === incarnationId,
          (agent, signal) => this.options.host.watchForegroundExit(id, incarnationId, agent, signal)
        )
      }
      case 'confirmForegroundProcess':
        return {
          foregroundProcess: await this.options.host.confirmForegroundProcess(
            request.payload.sessionId
          )
        }
      case 'confirmShellForeground':
        return {
          confirmed: await this.options.host.confirmShellForeground(request.payload.sessionId)
        }
      case 'clearScrollback':
        this.options.host.clearScrollback(request.payload.sessionId)
        return {}
      case 'resetInputModes':
        this.options.host.resetInputModes(request.payload.sessionId)
        return {}
      case 'listSessions':
        return {
          sessions: this.options.host.listSessions(),
          ...(this.options.reportRelayInventory
            ? {
                liveRelays: this.options.relays.liveCount,
                runningRelays: this.options.relays.runningCount
              }
            : {})
        }
      case 'shutdownIfIdle':
        return this.shutdownIfIdle(clientId, request.id)
      case 'getSnapshot':
        return this.getSnapshot(request.payload)
      case 'getSize':
        return { size: this.options.host.getAppliedSize(request.payload.sessionId) }
      case 'takePendingOutput':
        return this.options.host.takePendingOutput(
          request.payload.sessionId,
          request.payload.includeSnapshot === true,
          { teardownSnapshot: request.payload.teardownSnapshot === true }
        )
      case 'ping':
      case 'systemResolverHealth':
      case 'fullDiskAccessStatus':
      case 'ptySpawnHealth':
      case 'asyncIoHealth':
        return this.health.handle(request)
      case 'shutdown':
        if (request.payload.killChatRelays !== true && this.options.relays.liveCount > 0) {
          return { relaysKept: true }
        }
        return this.shutdown(clientId, request.id, request.payload.killSessions)
    }
    throw new Error(`Unknown request type: ${(request as { type: string }).type}`)
  }

  private write(
    client: ConnectedDaemonClient | undefined,
    sessionId: string,
    data: string,
    settle: boolean
  ) {
    try {
      if (settle) {
        const result = this.options.host.writeWithSettlement(sessionId, data)
        if (!isSettledWrite(result) || result.outcome !== 'refused') {
          this.options.attachments.recordInput(sessionId)
        }
        return result
      }
      this.options.attachments.recordInput(sessionId)
      this.options.host.write(sessionId, data)
    } catch (error) {
      this.options.attachments.clearInput(sessionId)
      if (error instanceof SessionNotFoundError) {
        this.sendExitEvent(client, sessionId, -1)
      }
      throw error
    }
    return {}
  }

  private resize(
    client: ConnectedDaemonClient | undefined,
    sessionId: string,
    cols: number,
    rows: number
  ): Record<string, never> {
    try {
      this.options.host.resize(sessionId, cols, rows)
    } catch (error) {
      if (error instanceof SessionNotFoundError) {
        this.sendExitEvent(client, sessionId, -1)
      }
      throw error
    }
    return {}
  }

  private shutdownIfIdle(clientId: string, requestId: string): { retiring: boolean } {
    const client = this.options.connections.get(clientId)
    const retiring =
      client !== undefined &&
      client.streamSocket !== null &&
      this.options.connections.size === 1 &&
      this.options.admission.inFlight === 0 &&
      this.options.host.listSessions().length === 0 &&
      this.options.relays.liveCount === 0 &&
      this.options.connections.hasOnlyTransportsFor(client)
    if (retiring) {
      this.options.lifecycle.retireAfterIdleReply(clientId, requestId, client.controlSocket)
    }
    return { retiring }
  }

  private async getSnapshot({
    sessionId,
    scrollbackRows: requestedRows,
    visibleProjection
  }: Extract<DaemonRequest, { type: 'getSnapshot' }>['payload']): Promise<unknown> {
    const startedAt = performance.now()
    const scrollbackRows =
      typeof requestedRows === 'number' && Number.isFinite(requestedRows)
        ? Math.max(0, Math.min(50_000, Math.floor(requestedRows)))
        : undefined
    const snapshot = await this.options.host.getSettledSnapshot(sessionId, {
      scrollbackRows,
      ...(visibleProjection === true ? { visibleProjection } : {})
    })
    const snapshotMs = performance.now() - startedAt
    if (snapshotMs >= 25) {
      recordDaemonStreamBacklogEvent('slowGetSnapshot', {
        sessionIdSuffix: sessionId.slice(-10),
        snapshotMs: Math.round(snapshotMs)
      })
    }
    return { snapshot }
  }

  private async shutdown(
    clientId: string,
    requestId: string,
    killSessions: boolean
  ): Promise<Record<string, never>> {
    this.options.log.log('shutdown', {
      reason: 'rpc',
      killSessions: killSessions === true
    })
    const serverClose = this.options.lifecycle.beginOrdinaryShutdownFence()
    if (killSessions) {
      await this.options.disposeSessionOwners()
    }
    const controlSocket = this.options.connections.get(clientId)?.controlSocket
    if (controlSocket) {
      this.options.lifecycle.deferRpcShutdownUntilReply(
        clientId,
        requestId,
        controlSocket,
        serverClose
      )
    } else {
      this.options.lifecycle.finishRpcShutdownWithoutReply(serverClose)
    }
    return {}
  }

  private sendExitEvent(
    client: ConnectedDaemonClient | undefined,
    sessionId: string,
    code: number
  ): void {
    if (!client?.streamSocket) {
      return
    }
    this.options.streamDataBatcher.enqueueControlEvent(client.clientId, sessionId, {
      type: 'event',
      event: 'exit',
      sessionId,
      payload: { code }
    })
    this.options.streamDataBatcher.flush(client.clientId)
  }
}
