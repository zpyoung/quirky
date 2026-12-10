import type { PipedProcessSpawner } from '@quirky/process-host/process-spec'
import { spawnProcess } from '@quirky/process-host'
import type { ProviderProcessLaunch } from '../provider-process/provider-process-launch'
import { buildCodexAppServerExitError } from './codex-app-server-exit-error'
import { withMissingProviderExecutable } from '../provider-process/provider-executable-missing'
import { initializeCodexAppServerConnection } from './codex-app-server-handshake'
import { CodexAppServerHandshakeExitUnprovenError } from './codex-app-server-handshake-exit-proof'
import {
  CodexAppServerTimeoutError,
  CodexAppServerUnsupportedError
} from './codex-app-server-session'
import { createCodexAppServerRecordDispatcher } from './codex-app-server-record-dispatch'
import { isProviderRecord } from '../provider-process/provider-json-record'
import { AgentSessionRelayAdoptionError } from '../native-chat/agent-session-wire/structured-agent-session-acquisition-errors'
import {
  spawnCodexStdioTransport,
  type CodexAppServerTransport
} from './codex-app-server-transport'
import { createCodexRelayTransport } from './codex-app-server-relay'
import type { StructuredProviderRelayPlacement } from '../runtime/structured-provider-relay'
import { withProviderRequestTimeout } from '../provider-process/provider-request-timeout'
import type {
  CodexAppServerConnection,
  CodexAppServerConnectionHandlers
} from './codex-app-server-connection-types'

export type {
  CodexAppServerConnection,
  CodexAppServerConnectionHandlers,
  CodexAppServerServerRequest
} from './codex-app-server-connection-types'
export {
  CodexAppServerRequestError,
  isCodexAppServerRequestError
} from './codex-app-server-request-error'
export { CodexAppServerFrameSizeError } from './codex-app-server-frame-size-error'
export { ROOT_ONLY_GRACEFUL_EXIT_MS as GRACEFUL_EXIT_MS } from '../provider-process/provider-process-close'

// Structured chat needs a persistent bidirectional child and per-request deadlines;
// the request-scoped app-server runner cannot carry approvals or streamed turns.

export type CodexAppServerLaunch = ProviderProcessLaunch

// Why: calls made after the start run in the session's queue, which a Stop or a close waits behind,
// so their deadline is what frees it from a Codex that never answers. Temporary: it goes once a
// Stop or close can end the child without queueing behind its request.
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000

/** Builds the transport so an owner can record its process before initialization. */
async function connectCodexAppServer(
  transport: CodexAppServerTransport,
  handlers: CodexAppServerConnectionHandlers,
  initialize: boolean
): Promise<CodexAppServerConnection> {
  let nextRequestId = 1
  let closing = false
  let exitReported = false
  /** First terminal cause, or null while the transport is still usable. Set once:
   *  a child that dies reaches us through several listeners, and the specific
   *  first cause is the one worth reporting. */
  let terminalError: Error | null = null

  function buildExitError(cause?: Error): Error {
    const error = buildCodexAppServerExitError(transport.stderrTail(), cause)
    return transport.executableMissing ? withMissingProviderExecutable(error) : error
  }

  const dispatcher = createCodexAppServerRecordDispatcher({
    handlers,
    writeResponse,
    previousRequestId: () => transport.previousRequestId ?? -1,
    onProtocolFailure: (error) => {
      handleUnexpectedEnd(error)
      void transport.close()
    }
  })

  /** A death nobody asked for kills every in-flight call AND tells the owner,
   *  which is the only signal the session has that its lease is now worthless.
   *  Once only: a fatal handler failure kills the child before `close` arrives,
   *  and a spawn failure arrives as both `error` and `close`. */
  function handleUnexpectedEnd(cause?: Error): void {
    if (!terminalError) {
      terminalError = buildExitError(cause)
      dispatcher.failPending(terminalError)
    }
    // Transport/protocol failures make the connection unusable immediately so
    // callers do not hang, but recovery must not treat that as a child exit
    // until the execution host has observed `exit`/`close`.
    if (transport.exited && !exitReported) {
      exitReported = true
      handlers.onExit?.(terminalError, { expected: closing })
    }
  }

  transport.listen({
    failed: (error, closeTransport) => {
      if (closing) {
        dispatcher.failPending(error)
        return
      }
      handleUnexpectedEnd(error)
      if (closeTransport) {
        void transport.close()
      }
    },
    exited: () => handleUnexpectedEnd(),
    record: (parsed, line, replayed) => {
      if (!isProviderRecord(parsed)) {
        handlers.onUnhandledFrame?.('frame:invalid-json', line)
        return
      }
      dispatcher.dispatch(parsed, replayed)
    },
    rejected: (rejected) => {
      if (rejected.kind === 'invalid-json') {
        handlers.onUnhandledFrame?.('frame:invalid-json', rejected.line)
      } else {
        dispatcher.rejectOversized(rejected)
      }
    }
  })

  function sendLine(payload: Record<string, unknown>): undefined | Promise<void> {
    return transport.write(`${JSON.stringify(payload)}\n`)
  }

  function notify(method: string, params?: Record<string, unknown>): void {
    if (transport.exited || transport.relay?.exited || terminalError || closing) {
      return
    }
    if (method === 'initialized' && transport.initializeResponse !== undefined) {
      return
    }
    try {
      const write = sendLine(params === undefined ? { method } : { method, params })
      void write?.catch(handleUnexpectedEnd)
    } catch {
      // Fire-and-forget; the next request surfaces a dead child.
    }
  }

  function request(
    method: string,
    params?: Record<string, unknown>,
    options: { timeoutMs?: number | null; onReply?: () => void } = {}
  ): Promise<unknown> {
    if (closing) {
      return Promise.reject(new Error(`codex app-server connection is closed (${method})`))
    }
    if (terminalError) {
      return Promise.reject(terminalError)
    }
    if (transport.exited || transport.relay?.exited) {
      return Promise.reject(buildExitError())
    }
    const cached = method === 'initialize' ? transport.initializeResponse : undefined
    const id = cached ? nextRequestId : nextRequestId++
    const timeoutMs =
      options.timeoutMs === undefined ? DEFAULT_REQUEST_TIMEOUT_MS : options.timeoutMs
    return new Promise<unknown>((resolve, reject) => {
      // Null requests are bounded by their caller; timed requests belong to this call.
      const timer =
        timeoutMs === null
          ? undefined
          : setTimeout(() => {
              dispatcher.timeOutPending(id)
              reject(
                withProviderRequestTimeout(
                  new CodexAppServerTimeoutError(
                    `codex app-server ${method} exceeded ${timeoutMs}ms`
                  ),
                  { method, timeoutMs }
                )
              )
            }, timeoutMs)
      dispatcher.addPending(id, { method, resolve, reject, timer, onReply: options.onReply })
      const failWrite = (error: unknown): void => {
        dispatcher.deletePending(id)
        clearTimeout(timer)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
      if (cached) {
        dispatcher.dispatch({ ...cached, id })
        return
      }
      try {
        const write = sendLine(params === undefined ? { method, id } : { method, id, params })
        void write?.catch(failWrite)
      } catch (error) {
        failWrite(error)
      }
    })
  }

  function writeResponse(payload: Record<string, unknown>): void {
    if (transport.exited || terminalError || closing || !transport.writable) {
      return
    }
    try {
      void sendLine(payload)?.catch(handleUnexpectedEnd)
    } catch {
      // The turn that asked is already gone with the child.
    }
  }

  function close(): Promise<boolean> {
    closing ||= !transport.exited && !transport.relay?.exited
    return transport.close().then((exited) => {
      dispatcher.failPending(new Error('codex app-server connection closed'))
      return exited
    })
  }

  const connection: CodexAppServerConnection = {
    get pid() {
      return transport.pid
    },
    get closed() {
      return closing || transport.exited || terminalError !== null
    },
    get processTreeUnproven() {
      return transport.processTreeUnproven
    },
    request,
    notify,
    respond: (id, result) => writeResponse({ id, result }),
    respondWithError: (id, code, message) => writeResponse({ id, error: { code, message } }),
    pauseReading: transport.pause,
    resumeReading: transport.resume,
    close,
    ...(transport.relay ? { relay: transport.relay } : {})
  }

  let handshaking = false
  try {
    // A spawn that failed has no pid; the handshake below reports why.
    if (transport.pid !== undefined) {
      await handlers.onSpawned?.(transport.pid)
    }
    if (transport.attach) {
      await transport.attach()
      nextRequestId = Math.max(nextRequestId, (transport.previousRequestId ?? 0) + 1)
    }
    if (initialize) {
      handshaking = true
      // Direct opens cannot expose the connection for cancellation until initialization finishes.
      await initializeCodexAppServerConnection(connection, 15_000)
    }
  } catch (error) {
    if (transport.relay?.reattaching && !transport.relay.exited) {
      await transport.relay.detach(true)
      throw new AgentSessionRelayAdoptionError(error)
    }
    if ((await close()) !== true) {
      throw new CodexAppServerHandshakeExitUnprovenError(connection, error)
    }
    throw !handshaking ||
      error instanceof CodexAppServerUnsupportedError ||
      error instanceof CodexAppServerTimeoutError
      ? error
      : buildExitError(error instanceof Error ? error : new Error(String(error)))
  }
  return connection
}

/** Publishes the transport after its process identity is recorded, before initialization. */
export async function spawnCodexAppServerConnection(
  launch: CodexAppServerLaunch,
  handlers: CodexAppServerConnectionHandlers = {},
  spawnImpl: PipedProcessSpawner = spawnProcess
): Promise<CodexAppServerConnection> {
  return connectCodexAppServer(spawnCodexStdioTransport(launch, spawnImpl), handlers, false)
}

export async function openCodexAppServerConnection(
  launch: CodexAppServerLaunch,
  handlers: CodexAppServerConnectionHandlers = {},
  spawnImpl: PipedProcessSpawner = spawnProcess
): Promise<CodexAppServerConnection> {
  return connectCodexAppServer(spawnCodexStdioTransport(launch, spawnImpl), handlers, true)
}

export function attachCodexAppServerConnection(
  placement: StructuredProviderRelayPlacement,
  handlers: CodexAppServerConnectionHandlers
): Promise<CodexAppServerConnection> {
  return connectCodexAppServer(createCodexRelayTransport(placement), handlers, false)
}
